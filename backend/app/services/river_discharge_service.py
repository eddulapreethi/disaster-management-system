"""On-demand GloFAS river-discharge forecast through the Open-Meteo Flood API.

This relays an external model output. It is not DisasterGuard's flood ML model.
"""

import math
import threading
from concurrent.futures import Future
from datetime import date, datetime, timezone
from typing import Any, Hashable

import requests

from app.services.provider_cache import CallBudget, TtlCache

FLOOD_API_URL = "https://flood-api.open-meteo.com/v1/flood"
TIMEOUT = (5, 15)
PAST_DAYS = 7
DEFAULT_FORECAST_DAYS = 30
MAX_FORECAST_DAYS = 30
UNIT = "m³/s"
VARIABLES = (
    "river_discharge",
    "river_discharge_median",
    "river_discharge_min",
    "river_discharge_max",
)
TIMEZONE = "GMT"
# These budgets and cache are process-local; multiple workers have independent state.
forecast_cache = TtlCache(ttl_seconds=3 * 3600, max_entries=256)
call_budget = CallBudget(limit=100, window_seconds=3600, user_limit=20)
MAX_INFLIGHT_FORECASTS = 32
_inflight_lock = threading.Lock()
_inflight: dict[tuple[Any, ...], Future[dict[str, Any]]] = {}


class RiverForecastTimeoutError(RuntimeError):
    pass


class RiverForecastUnavailableError(RuntimeError):
    pass


class RiverForecastResponseError(RuntimeError):
    pass


class RiverForecastRateLimitError(RuntimeError):
    def __init__(self, retry_after_seconds: int):
        super().__init__("The river forecast request limit was reached. Try again later.")
        self.retry_after_seconds = retry_after_seconds


def _coordinate(value: Any, limit: float, name: str) -> float:
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be numeric.")
    if not math.isfinite(value) or not -limit <= value <= limit:
        raise ValueError(f"{name} must be between {-limit} and {limit}.")
    return float(value)


def _discharge(value: Any) -> float | None:
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise RiverForecastResponseError("River discharge was not numeric.")
    if not math.isfinite(value) or value < 0:
        raise RiverForecastResponseError("River discharge was negative or non-finite.")
    return float(value)


def _distance_km(lat1: float, lon1: float, lat2: float, lon2: float) -> float:
    phi1, phi2 = math.radians(lat1), math.radians(lat2)
    a = (
        math.sin((phi2 - phi1) / 2) ** 2
        + math.cos(phi1) * math.cos(phi2) * math.sin(math.radians(lon2 - lon1) / 2) ** 2
    )
    return 2 * 6371.0088 * math.asin(min(1.0, math.sqrt(a)))


def _retry_after(value: Any) -> int:
    try:
        return min(max(int(value), 1), 86400)
    except (TypeError, ValueError):
        return 3600


def parse_river_forecast(payload: Any, today: date) -> dict[str, Any]:
    """Validate provider arrays and dates without filling missing values."""
    if not isinstance(payload, dict):
        raise RiverForecastResponseError("The response was not an object.")
    daily = payload.get("daily")
    units = payload.get("daily_units")
    if not isinstance(daily, dict) or not isinstance(units, dict):
        raise RiverForecastResponseError("The response has no daily data or units.")
    times = daily.get("time")
    if not isinstance(times, list) or not times:
        raise RiverForecastResponseError("The response has no forecast dates.")
    for name in VARIABLES:
        series = daily.get(name)
        if not isinstance(series, list) or len(series) != len(times):
            raise RiverForecastResponseError(f"{name} does not match the forecast dates.")
        if units.get(name) != UNIT:
            raise RiverForecastResponseError(f"Unexpected unit for {name}.")

    days = []
    previous_day = None
    for index, text in enumerate(times):
        try:
            if not isinstance(text, str):
                raise ValueError("date is not text")
            day = date.fromisoformat(text)
            if day.isoformat() != text or (previous_day is not None and day <= previous_day):
                raise ValueError("dates are not canonical, unique, and increasing")
        except (TypeError, ValueError) as error:
            raise RiverForecastResponseError("Forecast dates must be valid, unique, and ordered.") from error
        previous_day = day
        days.append({
            "date": text,
            "period": "forecast" if day >= today else "past",
            **{name: _discharge(daily[name][index]) for name in VARIABLES},
        })

    try:
        grid_latitude = _coordinate(payload.get("latitude"), 90, "Grid latitude")
        grid_longitude = _coordinate(payload.get("longitude"), 180, "Grid longitude")
    except ValueError as error:
        raise RiverForecastResponseError("The response has no valid grid coordinates.") from error

    ahead = [day for day in days if day["period"] == "forecast" and day["river_discharge"] is not None]
    peak = max(ahead, key=lambda day: day["river_discharge"]) if ahead else None
    return {
        "status": "AVAILABLE" if ahead else "NO_DATA",
        "location_match_status": "UNVERIFIED",
        "unit": UNIT,
        "grid_latitude": grid_latitude,
        "grid_longitude": grid_longitude,
        "days": days,
        "peak": {"date": peak["date"], "river_discharge": peak["river_discharge"]} if peak else None,
    }


def _cache_key(latitude: float, longitude: float, forecast_days: int, today: date) -> tuple[Any, ...]:
    return (
        FLOOD_API_URL, latitude, longitude, tuple(VARIABLES), PAST_DAYS,
        forecast_days, TIMEZONE, today.isoformat(),
    )


def _cached_forecast(key, latitude, longitude, forecast_days, user_id):
    cached = forecast_cache.get(key)
    if cached is not None:
        return cached, "HIT"
    owner = False
    with _inflight_lock:
        cached = forecast_cache.get(key)
        if cached is not None:
            return cached, "HIT"
        future = _inflight.get(key)
        if future is None:
            if len(_inflight) >= MAX_INFLIGHT_FORECASTS:
                raise RiverForecastRateLimitError(60)
            future = Future()
            _inflight[key] = future
            owner = True
    if not owner:
        return future.result(), "COALESCED"
    try:
        result = _request_forecast(latitude, longitude, forecast_days, user_id)
        forecast_cache.put(key, result)
        future.set_result(result)
        return result, "MISS"
    except Exception as error:
        future.set_exception(error)
        raise
    finally:
        with _inflight_lock:
            if _inflight.get(key) is future:
                del _inflight[key]


def fetch_river_forecast(
    latitude: float,
    longitude: float,
    forecast_days: int = DEFAULT_FORECAST_DAYS,
    *,
    user_id: Hashable | None = None,
) -> dict[str, Any]:
    latitude = _coordinate(latitude, 90, "Latitude")
    longitude = _coordinate(longitude, 180, "Longitude")
    if isinstance(forecast_days, bool) or not isinstance(forecast_days, int) or not 1 <= forecast_days <= MAX_FORECAST_DAYS:
        raise ValueError(f"forecast_days must be an integer between 1 and {MAX_FORECAST_DAYS}.")

    today = datetime.now(timezone.utc).date()
    key = _cache_key(latitude, longitude, forecast_days, today)
    forecast, cache_status = _cached_forecast(key, latitude, longitude, forecast_days, user_id)
    distance = _distance_km(latitude, longitude, forecast["grid_latitude"], forecast["grid_longitude"])
    return {
        **forecast,
        "requested_latitude": latitude,
        "requested_longitude": longitude,
        "grid_distance_km": round(distance, 1),
        "cache_status": cache_status,
    }


def _request_forecast(latitude: float, longitude: float, forecast_days: int, user_id) -> dict[str, Any]:
    wait = call_budget.acquire(user_id)
    if wait:
        raise RiverForecastRateLimitError(wait)
    try:
        response = requests.get(
            FLOOD_API_URL,
            params={
                "latitude": latitude,
                "longitude": longitude,
                "daily": ",".join(VARIABLES),
                "past_days": PAST_DAYS,
                "forecast_days": forecast_days,
                "timezone": TIMEZONE,
            },
            timeout=TIMEOUT,
        )
        if response.status_code == 429:
            wait = _retry_after(response.headers.get("Retry-After"))
            call_budget.pause(wait)
            raise RiverForecastRateLimitError(wait)
        if 400 <= response.status_code < 500:
            raise RiverForecastResponseError("The provider rejected the request.")
        response.raise_for_status()
        payload = response.json()
    except requests.Timeout as error:
        raise RiverForecastTimeoutError("The river forecast request timed out.") from error
    except ValueError as error:
        raise RiverForecastResponseError("The response was not valid JSON.") from error
    except requests.RequestException as error:
        raise RiverForecastUnavailableError("The river forecast service is unavailable.") from error

    fetched_at = datetime.now(timezone.utc)
    return {
        **parse_river_forecast(payload, fetched_at.date()),
        "fetched_at": fetched_at.isoformat().replace("+00:00", "Z"),
        "source": "GloFAS via Open-Meteo Flood API",
        "attribution_url": "https://open-meteo.com/en/docs/flood-api",
        "license": "CC BY 4.0",
        "license_url": "https://creativecommons.org/licenses/by/4.0/",
        "limitations": (
            "All values, including past days, are model output on a grid of about 5 km, not gauge "
            "measurements. River, catchment, and gauge identities are not supplied or verified; "
            "grid proximity does not prove a river match. This is not a flood probability, "
            "inundation map, or official warning."
        ),
    }
