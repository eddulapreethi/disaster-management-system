import os
import asyncio
import unittest
from datetime import datetime, timedelta, timezone
from types import SimpleNamespace
from unittest.mock import patch
from unittest.mock import AsyncMock

from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.database.connection import Base
from app.database.database import _upgrade_sqlite_weather_schema
from app.models.user import User
from app.models.weather_observation import WeatherObservation
from app.api.weather import WeatherObservationRead, current_weather
from app.services import weather_service as service
from app.api import weather as weather_api
from app.utils.authentication import get_current_user


class WeatherServiceTests(unittest.TestCase):
    def setUp(self) -> None:
        self.engine = create_engine("sqlite:///:memory:")
        Base.metadata.create_all(self.engine)
        self.session_factory = sessionmaker(bind=self.engine, autoflush=False, expire_on_commit=False)
        self.session_patch = patch.object(service, "SessionLocal", self.session_factory)
        self.session_patch.start()
        self.addCleanup(self.session_patch.stop)
        self.addCleanup(self.engine.dispose)

    def test_collect_weather_cycle_skips_duplicate_station_observation_and_persists_source(self) -> None:
        timestamp = datetime.now(timezone.utc)
        duplicate = {
            "station_id": "kochi",
            "station_name": "Kochi",
            "latitude": 9.9312,
            "longitude": 76.2673,
            "provider_latitude": 9.947276,
            "provider_longitude": 76.29921,
            "requested_latitude": 9.9312,
            "requested_longitude": 76.2673,
            "temperature_c": 30.0,
            "humidity_percent": 70.0,
            "precipitation_mm": 2.5,
            "rain_mm": 2.5,
            "wind_speed_kmh": 12.5,
            "pressure_hpa": 1008.2,
            "observation_time": timestamp,
            "fetched_at": timestamp,
            "source": "open-meteo",
            "provider_metadata": {"timezone": "Etc/UTC", "provider_custom": "preserved"},
        }

        with patch.object(service, "configured_locations", return_value=[{"name": "Kochi", "latitude": 9.9312, "longitude": 76.2673}]), patch.object(service, "_fetch_batch", return_value=[duplicate, duplicate]):
            first_result = service.collect_weather_cycle()
            second_result = service.collect_weather_cycle()

        with self.session_factory() as db:
            rows = list(db.scalars(select(WeatherObservation)).all())
        self.assertEqual(len(rows), 1)
        self.assertEqual(rows[0].source, "open-meteo")
        self.assertEqual((rows[0].latitude, rows[0].longitude), (9.9312, 76.2673))
        self.assertEqual(rows[0].provider_metadata, {"timezone": "Etc/UTC", "provider_custom": "preserved"})
        self.assertIsNotNone(rows[0].created_at)
        self.assertEqual(first_result["stored_observations"], 1)
        self.assertEqual(first_result["duplicates_skipped"], 1)
        self.assertEqual(second_result["stored_observations"], 0)
        self.assertEqual(second_result["duplicates_skipped"], 2)
        self.assertEqual(service.get_latest_observations()[0].source, "open-meteo")
        status = service.get_weather_status()
        self.assertEqual(status["collection_status"], "SUCCESS_NO_NEW_DATA")
        self.assertEqual(status["freshness_status"], "READY")

    def test_parse_location_response_normalizes_open_meteo_fields_and_timestamps(self) -> None:
        payload = {
            "latitude": 9.947276,
            "longitude": 76.29921,
            "timezone": "Europe/Paris",
            "utc_offset_seconds": 3600,
            "model_metadata": {"model": "provider-specific"},
            "current_units": {
                "temperature_2m": "°C",
                "relative_humidity_2m": "%",
                "precipitation": "mm",
                "rain": "mm",
                "wind_speed_10m": "km/h",
                "surface_pressure": "hPa",
            },
            "current": {
                "time": "2026-10-06T12:00",
                "temperature_2m": 28.5,
                "relative_humidity_2m": 75,
                "precipitation": 1.2,
                "rain": 1.2,
                "wind_speed_10m": 10,
                "surface_pressure": 1008,
            }
        }

        record = service._parse_location_response(
            {"name": "Kochi", "latitude": 9.9312, "longitude": 76.2673}, payload
        )

        self.assertEqual(record["temperature_c"], 28.5)
        self.assertEqual(record["source"], "open-meteo")
        self.assertEqual(record["latitude"], 9.9312)
        self.assertEqual(record["provider_latitude"], 9.947276)
        self.assertEqual(record["requested_latitude"], 9.9312)
        self.assertEqual(record["observation_time"].tzinfo, timezone.utc)
        self.assertEqual(record["observation_time"], datetime(2026, 10, 6, 10, 0, tzinfo=timezone.utc))
        self.assertNotEqual(record["observation_time"], record["fetched_at"])
        self.assertEqual(record["provider_metadata"]["timezone"], "Europe/Paris")
        self.assertEqual(record["provider_metadata"]["model_metadata"], {"model": "provider-specific"})
        self.assertEqual(record["provider_metadata"]["source_timestamp_raw"], "2026-10-06T12:00")
        self.assertEqual(record["provider_metadata"]["source_timezone"], "Europe/Paris")
        self.assertEqual(record["provider_metadata"]["source_current"]["temperature_2m"], 28.5)

    def test_parse_location_response_rejects_missing_requested_fields(self) -> None:
        with self.assertRaisesRegex(RuntimeError, "missing requested fields"):
            service._parse_location_response(
                {"name": "Kochi", "latitude": 9.9312, "longitude": 76.2673},
                {"current": {"time": "2026-10-06T12:00", "temperature_2m": 28}},
            )

    def test_daily_forecast_validates_real_ordered_unique_dates_and_preserves_missing_values(self) -> None:
        location = {"name": "Kochi", "latitude": 9.9312, "longitude": 76.2673}
        payload = {
            "latitude": 9.9,
            "longitude": 76.2,
            "timezone": "UTC",
            "utc_offset_seconds": 0,
            "current_units": {
                "temperature_2m": "°C",
                "relative_humidity_2m": "%",
                "precipitation": "mm",
                "rain": "mm",
                "wind_speed_10m": "km/h",
                "surface_pressure": "hPa",
            },
            "current": {
                "time": "2026-10-06T12:00",
                "temperature_2m": 28.5,
                "relative_humidity_2m": 75,
                "precipitation": 1.2,
                "rain": 1.2,
                "wind_speed_10m": 10,
                "surface_pressure": 1008,
            },
            "daily_units": {
                "temperature_2m_max": "°C",
                "temperature_2m_min": "°C",
                "precipitation_sum": "mm",
                "precipitation_probability_max": "%",
            },
            "daily": {
                "time": ["2026-10-06", "2026-10-07"],
                "temperature_2m_max": [30, None],
                "temperature_2m_min": [22, 21],
                "precipitation_sum": [None, 0],
                "precipitation_probability_max": [40, 0],
            },
        }
        record = service._parse_location_response(location, payload, include_daily_forecast=True)
        self.assertEqual(record["daily_forecast"][0]["precipitation_sum"], None)
        self.assertIsNone(record["daily_forecast"][1]["temperature_2m_max"])

        for dates in (
            ["2026-02-30", "2026-03-01"],
            ["2026-10-06", "2026-10-06"],
            ["2026-10-07", "2026-10-06"],
        ):
            payload["daily"]["time"] = dates
            with self.assertRaisesRegex(RuntimeError, "date"):
                service._parse_location_response(location, payload, include_daily_forecast=True)

    def test_parse_location_response_rejects_invalid_timestamp_and_units(self) -> None:
        payload = {
            "latitude": 9.9,
            "longitude": 76.2,
            "current_units": {
                "temperature_2m": "°F",
                "relative_humidity_2m": "%",
                "precipitation": "mm",
                "rain": "mm",
                "wind_speed_10m": "km/h",
                "surface_pressure": "hPa",
            },
            "current": {
                "time": "not-a-timestamp",
                "temperature_2m": 28,
                "relative_humidity_2m": 70,
                "precipitation": 1,
                "rain": 1,
                "wind_speed_10m": 10,
                "surface_pressure": 1008,
            },
        }
        with self.assertRaisesRegex(RuntimeError, "units"):
            service._parse_location_response(
                {"name": "Kochi", "latitude": 9.9, "longitude": 76.2}, payload
            )
        payload["current_units"]["temperature_2m"] = "°C"
        with self.assertRaisesRegex(RuntimeError, "invalid or ambiguous observation timestamp"):
            service._parse_location_response(
                {"name": "Kochi", "latitude": 9.9, "longitude": 76.2}, payload
            )

    def test_on_demand_weather_fetches_selected_coordinates_and_checks_freshness(self) -> None:
        observation_time = datetime.now(timezone.utc)
        record = {
            "station_id": "selected-location",
            "station_name": "Selected location",
            "source": "open-meteo",
            "latitude": 51.5072,
            "longitude": -0.1276,
            "temperature_c": 14.0,
            "humidity_percent": 70.0,
            "precipitation_mm": 0.0,
            "rain_mm": 0.0,
            "wind_speed_kmh": 8.0,
            "pressure_hpa": 1012.0,
            "observation_time": observation_time,
            "fetched_at": observation_time,
        }
        with patch.object(service, "_fetch_batch", return_value=[record]) as fetch_batch:
            result = service.fetch_location_weather(51.5072, -0.1276)

        self.assertEqual(result["latitude"], 51.5072)
        self.assertEqual(result["longitude"], -0.1276)
        self.assertEqual(result["coverage_status"], "SUPPORTED")
        self.assertEqual(result["provenance"]["provider"], "Open-Meteo")
        self.assertIsNone(result["provenance"]["source_record_id"])
        self.assertEqual(result["provenance"]["observation_time"], observation_time.isoformat().replace("+00:00", "Z"))
        self.assertEqual(result["provenance"]["units"]["temperature_c"], "°C")
        self.assertTrue(result["provenance"]["location"]["station_id_is_internal"])
        self.assertEqual(result["canonical_record"]["record_type"], "observation")
        self.assertEqual(result["canonical_record"]["payload"]["measurement_basis"], "model_derived")
        self.assertEqual(
            result["canonical_record"]["timestamps"]["observation_time_utc"],
            observation_time.isoformat().replace("+00:00", "Z"),
        )
        fetch_batch.assert_called_once_with(
            [{"name": "Selected location (51.50720, -0.12760)", "latitude": 51.5072, "longitude": -0.1276}]
        )

    def test_on_demand_weather_rejects_invalid_coordinates_and_stale_observations(self) -> None:
        with self.assertRaisesRegex(ValueError, "Latitude"):
            service.fetch_location_weather(float("nan"), 0)
        with self.assertRaisesRegex(ValueError, "Longitude"):
            service.fetch_location_weather(0, 180.1)
        with self.assertRaisesRegex(ValueError, "booleans"):
            service.fetch_location_weather(True, 0)

        stale = {
            "temperature_c": 14.0,
            "precipitation_mm": 0.0,
            "wind_speed_kmh": 8.0,
            "observation_time": datetime.now(timezone.utc) - timedelta(hours=3),
            "fetched_at": datetime.now(timezone.utc),
        }
        with patch.object(service, "_fetch_batch", return_value=[stale]):
            result = service.fetch_location_weather(0, 0)
        self.assertEqual(result["freshness_status"], "STALE")
        self.assertEqual(result["status"], "STALE")
        self.assertIn("freshness window", result["freshness_message"])

    def test_on_demand_weather_rejects_missing_required_measurements(self) -> None:
        reading = {
            "temperature_c": None,
            "precipitation_mm": 1.0,
            "wind_speed_kmh": 8.0,
            "observation_time": datetime.now(timezone.utc),
            "fetched_at": datetime.now(timezone.utc),
        }
        with patch.object(service, "_fetch_batch", return_value=[reading]):
            with self.assertRaisesRegex(RuntimeError, "required measurements: temperature_c"):
                service.fetch_location_weather(0, 0)

    def test_on_demand_weather_endpoint_returns_selected_location_or_provider_error(self) -> None:
        from fastapi import HTTPException

        user = User(name="Weather test", email="weather@example.test", hashed_password="unused")
        reading = {
            "latitude": 51.5072,
            "longitude": -0.1276,
            "source": "open-meteo",
            "observation_time": datetime.now(timezone.utc),
            "fetched_at": datetime.now(timezone.utc),
            "temperature_c": 14.0,
            "precipitation_mm": 0.0,
            "wind_speed_kmh": 8.0,
            "freshness_status": "READY",
            "measurement_units": service.WEATHER_MEASUREMENT_UNITS,
        }
        with patch("app.api.weather.fetch_location_weather", return_value=reading):
            self.assertEqual(current_weather(51.5072, -0.1276, user), reading)

        with patch(
            "app.api.weather.fetch_location_weather",
            side_effect=RuntimeError("provider unavailable"),
        ):
            with self.assertRaises(HTTPException) as raised:
                current_weather(51.5072, -0.1276, user)
        self.assertEqual(raised.exception.status_code, 502)
        self.assertEqual(raised.exception.detail, "provider unavailable")

    def test_location_weather_assessment_requires_auth_and_returns_separate_forecast(self) -> None:
        application = FastAPI()
        application.include_router(weather_api.router, prefix="/api")
        unauthenticated = TestClient(application).get(
            "/api/weather/assessment?latitude=9.9&longitude=76.2"
        )
        self.assertEqual(unauthenticated.status_code, 401)

        application.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=7)
        expected = {
            "status": "READY",
            "forecast_model_status": "PROVIDER_MODEL_FORECAST",
            "daily_forecast": [{"date": "2026-10-06", "precipitation_sum": None}],
        }
        with patch.object(weather_api, "fetch_location_weather", return_value=expected) as fetch:
            response = TestClient(application).get(
                "/api/weather/assessment?latitude=9.9&longitude=76.2"
            )
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json(), expected)
        fetch.assert_called_once_with(9.9, 76.2, include_daily_forecast=True)

    def test_configured_locations_uses_environment_coordinates(self) -> None:
        with patch.dict(
            os.environ,
            {
                "WEATHER_LOCATIONS_JSON": "",
                "WEATHER_LOCATION_NAME": "Test Site",
                "WEATHER_LATITUDE": "12.5",
                "WEATHER_LONGITUDE": "77.6",
            },
        ):
            self.assertEqual(
                service.configured_locations(),
                [{"name": "Test Site", "latitude": 12.5, "longitude": 77.6}],
            )

    def test_poll_interval_is_configurable_and_validated(self) -> None:
        with patch.dict(os.environ, {"WEATHER_POLL_INTERVAL_SECONDS": "45"}):
            self.assertEqual(service.get_poll_interval_seconds(), 45)
        with patch.dict(os.environ, {"WEATHER_POLL_INTERVAL_SECONDS": "0"}):
            with self.assertRaisesRegex(RuntimeError, "positive integer"):
                service.get_poll_interval_seconds()

    def test_failed_source_fetch_sets_error_without_database_insert(self) -> None:
        with patch.object(service, "configured_locations", return_value=[{"name": "Kochi", "latitude": 9.9, "longitude": 76.2}]), patch.object(
            service, "_fetch_batch", side_effect=RuntimeError("network unavailable")
        ):
            result = service.collect_weather_cycle()

        with self.session_factory() as db:
            rows = list(db.scalars(select(WeatherObservation)).all())
        self.assertEqual(rows, [])
        self.assertTrue(result["failed_locations"])
        self.assertEqual(result["stored_observations"], 0)
        self.assertEqual(service.get_weather_status()["collection_status"], "ERROR")

    def test_weather_timeout_is_distinct_from_unavailable_observations(self) -> None:
        with patch.object(
            service,
            "configured_locations",
            return_value=[{"name": "Kochi", "latitude": 9.9, "longitude": 76.2}],
        ), patch.object(
            service, "_fetch_batch", side_effect=RuntimeError("Open-Meteo request timed out.")
        ):
            service.collect_weather_cycle()

        status = service.get_weather_status()
        self.assertEqual(status["status"], "TIMEOUT")
        self.assertEqual(status["freshness_status"], "UNAVAILABLE")
        self.assertEqual(status["collection_status"], "TIMEOUT")
        self.assertEqual(status["latest_error"], "Weather source request timed out.")

    def test_weather_status_uses_stored_observation_freshness(self) -> None:
        observation = WeatherObservation(
            station_id="kochi",
            station_name="Kochi",
            source="open-meteo",
            latitude=9.9312,
            longitude=76.2673,
            observation_time=datetime.now(timezone.utc) - timedelta(hours=3),
            fetched_at=datetime.now(timezone.utc),
        )
        with patch.object(service, "get_latest_observations", return_value=[observation]), patch.object(
            service, "get_collector_status", return_value={"failed_locations": [], "last_cycle_finished_at": "checked"}
        ), patch.dict(os.environ, {"WEATHER_MAX_AGE_SECONDS": "7200"}):
            status = service.get_weather_status()

        self.assertEqual(status["status"], "STALE")
        self.assertIsNone(status["last_checked"])
        self.assertIsNotNone(status["last_observation"])

    def test_weather_status_ready_requires_recent_stored_observation(self) -> None:
        observation = WeatherObservation(
            station_id="kochi",
            station_name="Kochi",
            source="open-meteo",
            latitude=9.9312,
            longitude=76.2673,
            temperature_c=28.5,
            precipitation_mm=0.1,
            wind_speed_kmh=9.0,
            observation_time=datetime.now(timezone.utc),
            fetched_at=datetime.now(timezone.utc),
        )
        with patch.object(service, "get_latest_observations", return_value=[observation]), patch.object(
            service, "get_collector_status", return_value={"failed_locations": []}
        ):
            status = service.get_weather_status()
        self.assertEqual(status["status"], "READY")
        self.assertEqual(status["freshness_status"], "READY")
        self.assertEqual(status["collection_status"], "NOT_RUN")
        self.assertTrue(status["last_observation"].endswith("Z"))
        self.assertNotEqual(status["observation_fetched_at"], status["last_observation"])
        self.assertEqual(status["latitude"], 9.9312)
        self.assertEqual(status["measurement_units"]["precipitation_mm"], "mm")

    def test_weather_status_rejects_observation_too_far_in_future(self) -> None:
        observation = WeatherObservation(
            station_id="kochi",
            station_name="Kochi",
            source="open-meteo",
            latitude=9.9312,
            longitude=76.2673,
            observation_time=datetime.now(timezone.utc) + timedelta(minutes=10),
            fetched_at=datetime.now(timezone.utc),
        )
        with patch.object(service, "get_latest_observations", return_value=[observation]), patch.object(
            service, "get_collector_status", return_value={"failed_locations": []}
        ):
            status = service.get_weather_status()
        self.assertEqual(status["freshness_status"], "ERROR")
        self.assertIn("future", status["message"])

    def test_weather_api_marks_sqlite_naive_utc_timestamps_as_utc(self) -> None:
        timestamp = datetime(2026, 10, 10, 17, 45)
        response = WeatherObservationRead(
            id=1,
            station_id="kochi",
            station_name="Kochi",
            source="open-meteo",
            latitude=9.9312,
            longitude=76.2673,
            temperature_c=29,
            humidity_percent=70,
            precipitation_mm=0,
            rain_mm=0,
            wind_speed_kmh=10,
            pressure_hpa=1008,
            observation_time=timestamp,
            fetched_at=timestamp,
            created_at=timestamp,
        )
        serialized = response.model_dump(mode="json")
        self.assertEqual(serialized["observation_time"], "2026-10-10T17:45:00Z")
        self.assertEqual(serialized["fetched_at"], "2026-10-10T17:45:00Z")
        self.assertIn(serialized["freshness_status"], {"READY", "STALE"})
        self.assertEqual(serialized["measurement_units"]["wind_speed_kmh"], "km/h")
        self.assertIn(serialized["coverage_status"], {"SUPPORTED", "STALE"})
        self.assertEqual(serialized["provenance"]["provider"], "Open-Meteo")
        self.assertEqual(serialized["provenance"]["product"], "Stored current weather point observation")
        self.assertEqual(serialized["provenance"]["observation_time"], "2026-10-10T17:45:00Z")
        self.assertFalse(serialized["provenance"]["provider_metadata"]["provider_specific_metadata_persisted"])
        self.assertEqual(serialized["canonical_record"]["record_type"], "observation")
        expected_quality = (
            "STALE"
            if serialized["freshness_status"] == "STALE"
            else "INCOMPLETE_METADATA"
        )
        self.assertEqual(serialized["canonical_record"]["quality_status"], expected_quality)

    def test_weather_status_distinguishes_unavailable_from_error(self) -> None:
        with patch.object(service, "get_latest_observations", return_value=[]), patch.object(
            service, "get_collector_status", return_value={"failed_locations": []}
        ):
            self.assertEqual(service.get_weather_status()["status"], "UNAVAILABLE")

        with patch.object(service, "get_latest_observations", return_value=[]), patch.object(
            service, "get_collector_status", return_value={"failed_locations": [{"location": "collector"}]}
        ):
            status = service.get_weather_status()
            self.assertEqual(status["status"], "UNAVAILABLE")
            self.assertEqual(status["collection_status"], "ERROR")

        with patch.object(service, "get_latest_observations", return_value=[]), patch.object(
            service,
            "get_collector_status",
            return_value={"failed_locations": [{"location": "collector", "error": "Weather source request timed out."}]},
        ):
            status = service.get_weather_status()
            self.assertEqual(status["status"], "TIMEOUT")
            self.assertEqual(status["collection_status"], "TIMEOUT")

    def test_weather_freshness_is_independent_of_collection_failure(self) -> None:
        observation = WeatherObservation(
            station_id="kochi",
            station_name="Kochi",
            source="open-meteo",
            latitude=9.9312,
            longitude=76.2673,
            temperature_c=28.5,
            precipitation_mm=0.1,
            wind_speed_kmh=9.0,
            observation_time=datetime.now(timezone.utc),
            fetched_at=datetime.now(timezone.utc),
        )
        with patch.object(service, "get_latest_observations", return_value=[observation]), patch.object(
            service, "get_collector_status", return_value={"failed_locations": [{"location": "Kochi"}]}
        ):
            status = service.get_weather_status()
        self.assertEqual(status["freshness_status"], "READY")
        self.assertEqual(status["collection_status"], "ERROR")

    def test_recent_weather_with_missing_required_values_is_unavailable_not_ready(self) -> None:
        observation = WeatherObservation(
            station_id="kochi",
            station_name="Kochi",
            source="open-meteo",
            latitude=9.9312,
            longitude=76.2673,
            temperature_c=None,
            precipitation_mm=0.1,
            wind_speed_kmh=9.0,
            observation_time=datetime.now(timezone.utc),
            fetched_at=datetime.now(timezone.utc),
        )
        with patch.object(service, "get_latest_observations", return_value=[observation]), patch.object(
            service, "get_collector_status", return_value={"last_successful_fetch_at": "fetched"}
        ):
            status = service.get_weather_status()
        self.assertEqual(status["freshness_status"], "READY")
        self.assertEqual(status["measurement_status"], "UNAVAILABLE")
        self.assertEqual(status["status"], "UNAVAILABLE")

    def test_sqlite_upgrade_preserves_legacy_duplicates_without_unique_index(self) -> None:
        legacy_engine = create_engine("sqlite:///:memory:")
        try:
            with legacy_engine.begin() as connection:
                connection.exec_driver_sql(
                    "CREATE TABLE weather_observations ("
                    "id INTEGER PRIMARY KEY, station_id VARCHAR(100), station_name VARCHAR(160), "
                    "latitude FLOAT, longitude FLOAT, temperature_c FLOAT, humidity_percent FLOAT, "
                    "precipitation_mm FLOAT, rain_mm FLOAT, wind_speed_kmh FLOAT, pressure_hpa FLOAT, "
                    "observation_time DATETIME, fetched_at DATETIME)"
                )
                connection.exec_driver_sql(
                    "INSERT INTO weather_observations (station_id, station_name, latitude, longitude, observation_time, fetched_at) "
                    "VALUES ('kochi', 'Kochi', 9.9, 76.2, '2026-10-06 12:00:00', '2026-10-06 12:01:00'), "
                    "('kochi', 'Kochi', 9.9, 76.2, '2026-10-06 12:00:00', '2026-10-06 12:02:00')"
                )

            _upgrade_sqlite_weather_schema(legacy_engine)

            with legacy_engine.connect() as connection:
                self.assertEqual(connection.exec_driver_sql("SELECT COUNT(*) FROM weather_observations").scalar_one(), 2)
                self.assertEqual(
                    connection.exec_driver_sql("SELECT COUNT(*) FROM weather_observations WHERE source = 'open-meteo' AND created_at IS NOT NULL").scalar_one(),
                    2,
                )
                unique_indexes = [index for index in connection.exec_driver_sql("PRAGMA index_list('weather_observations')") if index[2]]
                self.assertEqual(unique_indexes, [])
        finally:
            legacy_engine.dispose()

    def test_collector_recovers_from_cycle_failure_and_cancels_cleanly(self) -> None:
        with patch.object(service.asyncio, "to_thread", new=AsyncMock(side_effect=RuntimeError("temporary source failure"))), patch.object(
            service.asyncio, "sleep", new=AsyncMock(side_effect=asyncio.CancelledError)
        ), patch.object(service, "get_poll_interval_seconds", return_value=1):
            with self.assertRaises(asyncio.CancelledError):
                asyncio.run(service.run_weather_collector())

        status = service.get_collector_status()
        self.assertFalse(status["enabled"])
        self.assertEqual(status["failed_locations"][0]["location"], "collector")


if __name__ == "__main__":
    unittest.main()
