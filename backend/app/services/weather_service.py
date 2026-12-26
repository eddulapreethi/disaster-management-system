import asyncio
import json
import logging
import math
import os
import re
import threading
from datetime import date, datetime, timedelta, timezone
from typing import Any
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

from sqlalchemy import func, select
from sqlalchemy.dialects.postgresql import insert as postgresql_insert

from app.database.database import SessionLocal
from app.models.weather_observation import WeatherObservation
from app.schemas.provider import (
    ProviderLocation,
    ProviderProvenance,
    coverage_status_from_freshness,
)
from app.services.environmental_normalization_service import (
    normalize_source_timestamp,
    normalize_weather_record,
)
from app.utils.utc_timestamps import utc_isoformat

DEFAULT_POLL_INTERVAL_SECONDS = 300
DEFAULT_MAX_AGE_SECONDS = 7200
RETENTION_DAYS = 30
OPEN_METEO_URL = "https://api.open-meteo.com/v1/forecast"
DEFAULT_LOCATION = {"name": "Kochi", "latitude": 9.9312, "longitude": 76.2673}
WEATHER_MEASUREMENT_UNITS = {
    "temperature_c": "°C",
    "humidity_percent": "%",
    "precipitation_mm": "mm",
    "rain_mm": "mm",
    "wind_speed_kmh": "km/h",
    "pressure_hpa": "hPa",
}
REQUIRED_WEATHER_MEASUREMENTS = ("temperature_c", "precipitation_mm", "wind_speed_kmh")
logger = logging.getLogger(__name__)

_status_lock = threading.Lock()
_collection_lock = threading.Lock()
_status: dict[str, Any] = {
    "enabled": False,
    "running": False,
    "interval_seconds": DEFAULT_POLL_INTERVAL_SECONDS,
    "last_cycle_started_at": None,
    "last_cycle_finished_at": None,
    "last_successful_fetch_at": None,
    "configured_locations": 0,
    "successful_locations": 0,
    "stored_observations": 0,
    "duplicates_skipped": 0,
    "failed_locations": [],
}


def get_poll_interval_seconds() -> int:
    try:
        interval = int(os.getenv("WEATHER_POLL_INTERVAL_SECONDS", str(DEFAULT_POLL_INTERVAL_SECONDS)))
    except ValueError as error:
        raise RuntimeError("WEATHER_POLL_INTERVAL_SECONDS must be a positive integer.") from error
    if interval < 1:
        raise RuntimeError("WEATHER_POLL_INTERVAL_SECONDS must be a positive integer.")
    return interval


def get_max_age_seconds() -> int:
    try:
        max_age = int(os.getenv("WEATHER_MAX_AGE_SECONDS", str(DEFAULT_MAX_AGE_SECONDS)))
    except ValueError as error:
        raise RuntimeError("WEATHER_MAX_AGE_SECONDS must be a positive integer.") from error
    if max_age < 1:
        raise RuntimeError("WEATHER_MAX_AGE_SECONDS must be a positive integer.")
    return max_age


def configured_locations() -> list[dict[str, float | str]]:
    """Read configured locations; use one configurable project location by default."""
    raw = os.getenv("WEATHER_LOCATIONS_JSON", "").strip()
    if not raw:
        location = {
            "name": os.getenv("WEATHER_LOCATION_NAME", DEFAULT_LOCATION["name"]).strip(),
            "latitude": os.getenv("WEATHER_LATITUDE", str(DEFAULT_LOCATION["latitude"])),
            "longitude": os.getenv("WEATHER_LONGITUDE", str(DEFAULT_LOCATION["longitude"])),
        }
        raw = json.dumps([location])
    try:
        locations = json.loads(raw)
    except json.JSONDecodeError as error:
        raise RuntimeError("WEATHER_LOCATIONS_JSON must be a JSON array of locations.") from error
    if not isinstance(locations, list) or not locations:
        raise RuntimeError("WEATHER_LOCATIONS_JSON must contain at least one location.")

    validated = []
    station_ids: set[str] = set()
    for location in locations:
        if not isinstance(location, dict):
            raise RuntimeError("Each weather location must be a JSON object.")
        name = str(location.get("name", "")).strip()
        try:
            latitude = float(location["latitude"])
            longitude = float(location["longitude"])
        except (KeyError, TypeError, ValueError) as error:
            raise RuntimeError("Each weather location needs numeric latitude and longitude.") from error
        if not name or not math.isfinite(latitude) or not -90 <= latitude <= 90:
            raise RuntimeError("Weather location name or latitude is invalid.")
        if not math.isfinite(longitude) or not -180 <= longitude <= 180:
            raise RuntimeError("Weather location longitude is invalid.")
        station_id = _station_id(name)
        if station_id in station_ids:
            raise RuntimeError(f"Weather location names must be unique after normalization: {name!r}.")
        station_ids.add(station_id)
        validated.append({"name": name, "latitude": latitude, "longitude": longitude})
    return validated


def _station_id(name: str) -> str:
    normalized = re.sub(r"[^a-z0-9]+", "-", name.strip().lower()).strip("-")
    return normalized or "location"


def _observation_key(station_id: str, observation_time: datetime, source: str) -> tuple[str, str, str]:
    return station_id, _as_utc(observation_time).isoformat(), source


def _parse_location_response(
    location: dict[str, float | str],
    payload: dict[str, Any],
    *,
    include_daily_forecast: bool = False,
) -> dict[str, Any]:
    if not isinstance(payload, dict):
        raise RuntimeError("Open-Meteo response for a location was not an object.")
    current = payload.get("current")
    if not isinstance(current, dict) or not current.get("time"):
        raise RuntimeError("Open-Meteo response did not include current observations.")

    requested_fields = (
        "temperature_2m",
        "relative_humidity_2m",
        "precipitation",
        "rain",
        "wind_speed_10m",
        "surface_pressure",
    )
    missing_fields = [field for field in requested_fields if field not in current]
    if missing_fields:
        raise RuntimeError(f"Open-Meteo response is missing requested fields: {', '.join(missing_fields)}.")

    current_units = payload.get("current_units")
    expected_units = {
        "temperature_2m": "°C",
        "relative_humidity_2m": "%",
        "precipitation": "mm",
        "rain": "mm",
        "wind_speed_10m": "km/h",
        "surface_pressure": "hPa",
    }
    if not isinstance(current_units, dict):
        raise RuntimeError("Open-Meteo response did not include measurement units.")
    invalid_units = [
        field for field, expected in expected_units.items()
        if current_units.get(field) != expected
    ]
    if invalid_units:
        raise RuntimeError(
            "Open-Meteo returned unexpected or missing units for: "
            + ", ".join(invalid_units)
            + "."
        )

    try:
        timestamp = str(current["time"]).strip()
        if "T" not in timestamp and " " not in timestamp:
            raise ValueError("timestamp has no time component")
        returned_timezone = payload.get("timezone")
        if returned_timezone is not None and not isinstance(returned_timezone, str):
            raise ValueError("provider timezone was not a string")
        timestamp_result = normalize_source_timestamp(
            timestamp,
            source_timezone=returned_timezone,
            timezone_assumption=(
                "UTC because the request explicitly supplied timezone=UTC"
                if not returned_timezone
                else None
            ),
        )
        observation_time = timestamp_result.utc
    except (TypeError, ValueError) as error:
        raise RuntimeError("Open-Meteo returned an invalid or ambiguous observation timestamp.") from error

    try:
        latitude = float(payload["latitude"])
        longitude = float(payload["longitude"])
    except (KeyError, TypeError, ValueError) as error:
        raise RuntimeError("Open-Meteo response did not include valid provider coordinates.") from error
    if (
        not math.isfinite(latitude) or not -90 <= latitude <= 90
        or not math.isfinite(longitude) or not -180 <= longitude <= 180
    ):
        raise RuntimeError("Open-Meteo returned invalid provider coordinates.")

    values = {
        "temperature_c": current.get("temperature_2m"),
        "humidity_percent": current.get("relative_humidity_2m"),
        "precipitation_mm": current.get("precipitation"),
        "rain_mm": current.get("rain"),
        "wind_speed_kmh": current.get("wind_speed_10m"),
        "pressure_hpa": current.get("surface_pressure"),
    }
    for key, value in values.items():
        if value is not None:
            try:
                number = float(value)
            except (TypeError, ValueError) as error:
                raise RuntimeError(f"Open-Meteo returned invalid {key}.") from error
            if not math.isfinite(number):
                raise RuntimeError(f"Open-Meteo returned non-finite {key}.")
            if key == "humidity_percent" and not 0 <= number <= 100:
                raise RuntimeError("Open-Meteo returned humidity outside 0-100 percent.")
            if key in {"precipitation_mm", "rain_mm", "wind_speed_kmh"} and number < 0:
                raise RuntimeError(f"Open-Meteo returned negative {key}.")
            if key == "pressure_hpa" and number <= 0:
                raise RuntimeError("Open-Meteo returned non-positive pressure.")
            values[key] = number

    daily_forecast = None
    if include_daily_forecast:
        daily = payload.get("daily")
        daily_units = payload.get("daily_units")
        expected_daily_units = {
            "temperature_2m_max": "°C",
            "temperature_2m_min": "°C",
            "precipitation_sum": "mm",
            "precipitation_probability_max": "%",
        }
        if not isinstance(daily, dict) or not isinstance(daily_units, dict):
            raise RuntimeError("Open-Meteo response did not include daily forecast data and units.")
        dates = daily.get("time")
        if (
            not isinstance(dates, list)
            or not dates
            or any(not isinstance(value, str) or len(value) != 10 for value in dates)
            or dates != sorted(set(dates))
        ):
            raise RuntimeError("Open-Meteo returned an invalid or unordered daily forecast date axis.")
        try:
            parsed_dates = [date.fromisoformat(value) for value in dates]
        except ValueError as error:
            raise RuntimeError("Open-Meteo returned an invalid daily forecast calendar date.") from error
        if any(value.isoformat() != raw for value, raw in zip(parsed_dates, dates, strict=True)):
            raise RuntimeError("Open-Meteo returned an invalid daily forecast calendar date.")
        if any(daily_units.get(field) != unit for field, unit in expected_daily_units.items()):
            raise RuntimeError("Open-Meteo returned unexpected or missing daily forecast units.")
        for field in expected_daily_units:
            daily_values = daily.get(field)
            if not isinstance(daily_values, list) or len(daily_values) != len(dates):
                raise RuntimeError(f"Open-Meteo daily forecast field {field!r} is not aligned to its date axis.")
        daily_forecast = []
        for index, forecast_date in enumerate(dates):
            item: dict[str, Any] = {"date": forecast_date}
            for field in expected_daily_units:
                value = daily[field][index]
                if value is None:
                    item[field] = None
                    continue
                try:
                    number = float(value)
                except (TypeError, ValueError) as error:
                    raise RuntimeError(f"Open-Meteo returned invalid daily forecast value for {field!r}.") from error
                if not math.isfinite(number):
                    raise RuntimeError(f"Open-Meteo returned non-finite daily forecast value for {field!r}.")
                if field in {"precipitation_sum", "precipitation_probability_max"} and number < 0:
                    raise RuntimeError(f"Open-Meteo returned negative daily forecast value for {field!r}.")
                if field == "precipitation_probability_max" and number > 100:
                    raise RuntimeError("Open-Meteo returned precipitation probability above 100 percent.")
                item[field] = number
            daily_forecast.append(item)

    return {
        "station_id": _station_id(str(location["name"])),
        "station_name": location["name"],
        "source": "open-meteo",
        "latitude": location["latitude"],
        "longitude": location["longitude"],
        "provider_latitude": latitude,
        "provider_longitude": longitude,
        "requested_latitude": location["latitude"],
        "requested_longitude": location["longitude"],
        "provider_metadata": {
            **{key: value for key, value in payload.items() if key != "current"},
            "source_current": current,
            "source_timestamp_raw": timestamp_result.source_timestamp_raw,
            "source_timezone": timestamp_result.source_timezone,
            "timezone_assumption": timestamp_result.timezone_assumption,
        },
        "observation_time": observation_time,
        "fetched_at": datetime.now(timezone.utc),
        "daily_forecast": daily_forecast,
        "daily_forecast_units": expected_daily_units if include_daily_forecast else None,
        **values,
    }


def _fetch_batch(
    locations: list[dict[str, float | str]],
    *,
    include_daily_forecast: bool = False,
) -> list[dict[str, Any]]:
    """Fetch many configured coordinates in one Open-Meteo API request."""
    parameters = {
        "latitude": ",".join(str(location["latitude"]) for location in locations),
        "longitude": ",".join(str(location["longitude"]) for location in locations),
        "current": "temperature_2m,relative_humidity_2m,precipitation,rain,wind_speed_10m,surface_pressure",
        "timezone": "UTC",
        "temperature_unit": "celsius",
        "wind_speed_unit": "kmh",
        "precipitation_unit": "mm",
    }
    if include_daily_forecast:
        parameters["daily"] = (
            "temperature_2m_max,temperature_2m_min,precipitation_sum,"
            "precipitation_probability_max"
        )
        parameters["forecast_days"] = "7"
    query = urlencode(parameters)
    request = Request(
        f"{OPEN_METEO_URL}?{query}",
        headers={"User-Agent": "DisasterGuard-AI/1.0"},
    )
    try:
        with urlopen(request, timeout=15) as response:
            payload = json.loads(response.read().decode("utf-8"))
    except (HTTPError, URLError, TimeoutError, json.JSONDecodeError) as error:
        logger.warning("Weather source unavailable: %s", error)
        raise RuntimeError(f"Open-Meteo request failed: {error}") from error

    if not isinstance(payload, (dict, list)):
        raise RuntimeError("Open-Meteo returned an unexpected response format.")
    response_items = payload if isinstance(payload, list) else [payload]
    if len(response_items) != len(locations):
        raise RuntimeError(
            f"Open-Meteo returned {len(response_items)} locations for {len(locations)} requested coordinates."
        )
    return [
        _parse_location_response(
            location,
            item,
            include_daily_forecast=include_daily_forecast,
        )
        for location, item in zip(locations, response_items, strict=True)
    ]


def fetch_location_weather(
    latitude: float,
    longitude: float,
    *,
    include_daily_forecast: bool = False,
) -> dict[str, Any]:
    """Fetch and validate current weather directly for one selected coordinate."""
    if isinstance(latitude, bool) or isinstance(longitude, bool):
        raise ValueError("Latitude and longitude must be numeric coordinates, not booleans.")
    try:
        latitude = float(latitude)
        longitude = float(longitude)
    except (TypeError, ValueError) as error:
        raise ValueError("Latitude and longitude must be numeric.") from error
    if not math.isfinite(latitude) or not -90 <= latitude <= 90:
        raise ValueError("Latitude must be between -90 and 90.")
    if not math.isfinite(longitude) or not -180 <= longitude <= 180:
        raise ValueError("Longitude must be between -180 and 180.")

    location = {
        "name": f"Selected location ({latitude:.5f}, {longitude:.5f})",
        "latitude": latitude,
        "longitude": longitude,
    }
    if include_daily_forecast:
        record = _fetch_batch([location], include_daily_forecast=True)[0]
    else:
        record = _fetch_batch([location])[0]
    age_seconds = (datetime.now(timezone.utc) - _as_utc(record["observation_time"])).total_seconds()
    if age_seconds < -300:
        raise RuntimeError("Open-Meteo returned an observation more than five minutes in the future.")
    required = ("temperature_c", "precipitation_mm", "wind_speed_kmh")
    missing = [field for field in required if record[field] is None]
    if missing:
        raise RuntimeError(
            "Open-Meteo did not provide required measurements: " + ", ".join(missing) + "."
        )
    max_age_seconds = get_max_age_seconds()
    is_stale = age_seconds > max_age_seconds
    freshness_status = "STALE" if is_stale else "READY"
    provenance = ProviderProvenance(
        provider="Open-Meteo",
        product="Current weather point API",
        source_record_id=None,
        location=ProviderLocation(
            name=record.get("station_name", "Selected location"),
            latitude=record.get("provider_latitude", latitude),
            longitude=record.get("provider_longitude", longitude),
            station_id=record.get("station_id", _station_id(str(location["name"]))),
            station_id_is_internal=True,
        ),
        observation_time=record["observation_time"],
        fetched_at=record["fetched_at"],
        units=WEATHER_MEASUREMENT_UNITS,
        freshness_status=freshness_status,
        provider_metadata={
            **record.get("provider_metadata", {}),
            "requested_latitude": latitude,
            "requested_longitude": longitude,
            "provider_latitude": record.get("provider_latitude", latitude),
            "provider_longitude": record.get("provider_longitude", longitude),
        },
    ).model_dump(mode="json")
    result = {
        **record,
        "status": "STALE" if is_stale else "READY",
        "freshness_status": freshness_status,
        "coverage_status": coverage_status_from_freshness(freshness_status),
        "measurement_status": "READY",
        "freshness_message": (
            f"The provider observation is older than the {max_age_seconds}-second freshness window."
            if is_stale
            else "The provider observation is within the configured freshness window."
        ),
        "observation_age_seconds": max(0, int(age_seconds)),
        "max_age_seconds": max_age_seconds,
        "measurement_units": WEATHER_MEASUREMENT_UNITS,
        "provenance": provenance,
    }
    if include_daily_forecast:
        result["daily_forecast"] = record["daily_forecast"]
        result["daily_forecast_units"] = record["daily_forecast_units"]
        result["forecast_model_status"] = "PROVIDER_MODEL_FORECAST"
    result["canonical_record"] = normalize_weather_record(result).model_dump(mode="json")
    return result


def collect_weather_cycle() -> dict[str, Any]:
    if not _collection_lock.acquire(blocking=False):
        raise RuntimeError("A weather collection cycle is already running.")
    try:
        return _collect_weather_cycle()
    finally:
        _collection_lock.release()


def _collect_weather_cycle() -> dict[str, Any]:
    """Poll Open-Meteo and persist only observations not already stored."""
    locations = configured_locations()
    interval = get_poll_interval_seconds()
    started_at = datetime.now(timezone.utc)
    with _status_lock:
        _status.update(
            running=True,
            interval_seconds=interval,
            last_cycle_started_at=started_at.isoformat(),
            configured_locations=len(locations),
            failed_locations=[],
        )

    records: list[dict[str, Any]] = []
    failures: list[dict[str, str]] = []
    try:
        records = _fetch_batch(locations)
    except Exception as error:
        logger.exception("Weather response validation or fetch failed.")
        timed_out = "timeout" in str(error).lower() or "timed out" in str(error).lower()
        failure_message = (
            "Weather source request timed out."
            if timed_out
            else "Weather source request or response validation failed."
        )
        failures = [
            {"location": str(location["name"]), "error": failure_message}
            for location in locations
        ]

    if failures:
        finished_at = datetime.now(timezone.utc)
        with _status_lock:
            _status.update(
                running=False,
                last_cycle_finished_at=finished_at.isoformat(),
                successful_locations=0,
                stored_observations=0,
                duplicates_skipped=0,
                failed_locations=failures,
            )
        return get_collector_status()

    unique_records: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, str, str]] = set()
    for record in records:
        key = _observation_key(record["station_id"], record["observation_time"], record["source"])
        if key in seen_keys:
            continue
        seen_keys.add(key)
        unique_records.append(record)

    db = SessionLocal()
    inserted_count = 0
    try:
        if unique_records:
            persisted_fields = {
                column.name for column in WeatherObservation.__table__.columns
            } - {"id", "created_at"}
            statement_values = [
                {key: value for key, value in record.items() if key in persisted_fields}
                for record in unique_records
            ]
            dialect_name = db.get_bind().dialect.name
            if dialect_name == "postgresql":
                statement = postgresql_insert(WeatherObservation).values(statement_values)
                statement = statement.on_conflict_do_nothing(
                    index_elements=["station_id", "observation_time", "source"]
                )
                inserted_count = db.execute(statement).rowcount or 0
            else:
                existing = db.execute(
                    select(
                        WeatherObservation.station_id,
                        WeatherObservation.observation_time,
                        WeatherObservation.source,
                    ).where(
                        WeatherObservation.station_id.in_({record["station_id"] for record in unique_records})
                    )
                ).all()
                existing_keys = {
                    _observation_key(row.station_id, row.observation_time, row.source)
                    for row in existing
                }
                pending = [
                    record for record in unique_records
                    if _observation_key(record["station_id"], record["observation_time"], record["source"]) not in existing_keys
                ]
                db.add_all(
                    WeatherObservation(**{key: value for key, value in record.items() if key in persisted_fields})
                    for record in pending
                )
                inserted_count = len(pending)
        cutoff = datetime.now(timezone.utc) - timedelta(days=RETENTION_DAYS)
        db.query(WeatherObservation).filter(WeatherObservation.fetched_at < cutoff).delete(synchronize_session=False)
        db.commit()
    except Exception:
        db.rollback()
        logger.exception("Weather database error while storing observations.")
        finished_at = datetime.now(timezone.utc)
        with _status_lock:
            _status.update(
                running=False,
                last_cycle_finished_at=finished_at.isoformat(),
                failed_locations=[{"location": "database", "error": "Weather database operation failed."}],
            )
        raise
    finally:
        db.close()

    finished_at = datetime.now(timezone.utc)
    with _status_lock:
        _status.update(
            running=False,
            last_cycle_finished_at=finished_at.isoformat(),
            last_successful_fetch_at=finished_at.isoformat(),
            successful_locations=len(unique_records),
            stored_observations=inserted_count,
            duplicates_skipped=len(records) - inserted_count,
            failed_locations=failures,
        )
    logger.info(
        "Weather fetch successful: %s locations, %s new observations stored, %s duplicates skipped.",
        len(locations),
        inserted_count,
        len(records) - inserted_count,
    )
    if len(records) > inserted_count:
        logger.info("Weather observation skipped because it is already stored (%s duplicate(s)).", len(records) - inserted_count)
    return get_collector_status()


async def run_weather_collector() -> None:
    """Poll immediately and repeat at the configured interval until cancelled."""
    loop = asyncio.get_running_loop()
    next_cycle = loop.time()
    logger.info("Weather collector started.")
    with _status_lock:
        _status["enabled"] = True
    try:
        while True:
            try:
                await asyncio.to_thread(collect_weather_cycle)
            except Exception as error:
                logger.exception("Weather collector cycle failed; it will retry after the configured interval.")
                with _status_lock:
                    _status.update(
                        running=False,
                        last_cycle_finished_at=datetime.now(timezone.utc).isoformat(),
                        failed_locations=[{"location": "collector", "error": "Weather collector cycle failed; see backend logs."}],
                    )
            try:
                interval = get_poll_interval_seconds()
            except RuntimeError:
                logger.exception("Invalid weather poll interval; using the default interval until configuration is corrected.")
                interval = DEFAULT_POLL_INTERVAL_SECONDS
            next_cycle += interval
            await asyncio.sleep(max(0.0, next_cycle - loop.time()))
    finally:
        with _status_lock:
            _status["enabled"] = False
        logger.info("Weather collector stopped.")


def get_collector_status() -> dict[str, Any]:
    with _status_lock:
        return dict(_status)


def get_weather_status() -> dict[str, Any]:
    collector = get_collector_status()
    observations = get_latest_observations()
    now = datetime.now(timezone.utc)
    latest = max(observations, key=lambda row: _as_utc(row.observation_time), default=None)
    max_age_seconds = get_max_age_seconds()
    age_seconds = (now - _as_utc(latest.observation_time)).total_seconds() if latest else None
    if latest is None:
        freshness_status = "UNAVAILABLE"
        freshness_message = "No weather observation has been stored yet."
    elif age_seconds is not None and age_seconds < -300:
        freshness_status = "ERROR"
        freshness_message = "The latest stored observation has a timestamp more than five minutes in the future."
    elif age_seconds > max_age_seconds:
        freshness_status = "STALE"
        freshness_message = f"The latest stored observation is older than the {max_age_seconds}-second freshness window."
    else:
        freshness_status = "READY"
        freshness_message = "The latest stored observation is within the configured freshness window."

    missing_measurements = [
        field for field in REQUIRED_WEATHER_MEASUREMENTS
        if latest is not None and getattr(latest, field) is None
    ]
    measurement_status = "UNAVAILABLE" if missing_measurements else ("READY" if latest else "UNAVAILABLE")
    status = (
        freshness_status
        if freshness_status != "READY"
        else measurement_status
    )
    if latest and missing_measurements and freshness_status == "READY":
        message = "The latest observation is recent but is missing required measurements: " + ", ".join(missing_measurements) + "."
    else:
        message = freshness_message

    if collector.get("failed_locations"):
        latest_error = collector["failed_locations"][0].get("error", "")
        collection_status = "TIMEOUT" if "timed out" in latest_error.lower() else "ERROR"
        collection_message = latest_error or "The latest weather collection attempt failed."
    elif collector.get("last_successful_fetch_at"):
        if collector.get("stored_observations", 0):
            collection_status = "SUCCESS_WITH_NEW_DATA"
            collection_message = "The latest weather collection cycle stored new observations."
        else:
            collection_status = "SUCCESS_NO_NEW_DATA"
            collection_message = (
                "The provider request succeeded, but it returned no observation not already stored."
            )
    elif latest:
        collection_status = "NOT_RUN"
        collection_message = (
            "A stored observation is available, but this process has not recorded a collection attempt."
        )
    else:
        collection_status = "UNAVAILABLE"
        collection_message = "No successful weather collection cycle has been recorded."

    if latest is None and collection_status == "TIMEOUT":
        status = "TIMEOUT"

    return {
        "source": latest.source if latest else "open-meteo",
        "status": status,
        "freshness_status": freshness_status,
        "measurement_status": measurement_status,
        "collection_status": collection_status,
        "message": message,
        "collection_message": collection_message,
        "last_observation": utc_isoformat(latest.observation_time) if latest else None,
        "observation_fetched_at": utc_isoformat(latest.fetched_at) if latest else None,
        "observation_age_seconds": max(0, int(age_seconds)) if age_seconds is not None else None,
        "station_id": latest.station_id if latest else None,
        "station_name": latest.station_name if latest else None,
        "latitude": latest.latitude if latest else None,
        "longitude": latest.longitude if latest else None,
        "measurement_units": WEATHER_MEASUREMENT_UNITS,
        "last_checked": _mark_utc_offset(collector.get("last_cycle_finished_at")),
        "last_successful_fetch": _mark_utc_offset(collector.get("last_successful_fetch_at")),
        "latest_error": (
            collector.get("failed_locations", [{}])[0].get("error")
            if collector.get("failed_locations")
            else None
        ),
        "max_age_seconds": max_age_seconds,
        "poll_interval_seconds": collector.get("interval_seconds", DEFAULT_POLL_INTERVAL_SECONDS),
        "collector": collector,
    }


def _as_utc(value: datetime) -> datetime:
    if value.tzinfo is None:
        return value.replace(tzinfo=timezone.utc)
    return value.astimezone(timezone.utc)


def _mark_utc_offset(value: str | None) -> str | None:
    if value is None:
        return None
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    except ValueError:
        return None
    return utc_isoformat(parsed)


def get_latest_observations() -> list[WeatherObservation]:
    """Return one newest source observation for every station and source."""
    db = SessionLocal()
    try:
        ranked_observations = (
            select(
                WeatherObservation.id.label("observation_id"),
                func.row_number()
                .over(
                    partition_by=(WeatherObservation.station_id, WeatherObservation.source),
                    order_by=(WeatherObservation.observation_time.desc(), WeatherObservation.id.desc()),
                )
                .label("row_number"),
            )
            .subquery()
        )
        return list(
            db.scalars(
                select(WeatherObservation)
                .join(ranked_observations, WeatherObservation.id == ranked_observations.c.observation_id)
                .where(ranked_observations.c.row_number == 1)
                .order_by(WeatherObservation.station_name)
            ).all()
        )
    finally:
        db.close()
