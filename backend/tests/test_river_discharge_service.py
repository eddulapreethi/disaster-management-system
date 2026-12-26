from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone
from threading import Barrier
from time import sleep
from unittest.mock import Mock, patch

import pytest
import requests

from app.services import river_discharge_service as service


@pytest.fixture(autouse=True)
def fresh_limits():
    service.forecast_cache.clear()
    service.call_budget.reset()
    with service._inflight_lock:
        service._inflight.clear()


def payload(values, times=None):
    if times is None:
        today = datetime.now(timezone.utc).date()
        times = [(today + timedelta(days=offset)).isoformat() for offset in range(3)]
    return {
        "latitude": 16.0,
        "longitude": 80.0,
        "daily_units": {name: "m³/s" for name in service.VARIABLES},
        "daily": {"time": times, **{name: list(values) for name in service.VARIABLES}},
    }


def provider_response(status_code=200, headers=None, document=None):
    response = Mock(status_code=status_code, headers=headers or {})
    response.json.return_value = document or payload([1, 2, 3])
    return response


def test_peak_uses_forecast_days_only():
    result = service.parse_river_forecast(
        payload([900, 10, 25], ["2026-01-01", "2026-01-02", "2026-01-03"]),
        date(2026, 1, 2),
    )
    assert result["status"] == "AVAILABLE"
    assert result["peak"] == {"date": "2026-01-03", "river_discharge": 25.0}
    assert [item["period"] for item in result["days"]] == ["past", "forecast", "forecast"]
    assert result["location_match_status"] == "UNVERIFIED"


def test_missing_values_stay_missing():
    result = service.parse_river_forecast(payload([None, None, None]), date(2026, 1, 1))
    assert result["status"] == "NO_DATA"
    assert result["peak"] is None
    assert result["days"][0]["river_discharge"] is None


@pytest.mark.parametrize("times", [
    ["2026-01-01", "2026-01-01", "2026-01-03"],
    ["2026-01-02", "2026-01-01", "2026-01-03"],
    ["not-a-date", "2026-01-02", "2026-01-03"],
])
def test_duplicate_unordered_and_invalid_dates_are_rejected(times):
    with pytest.raises(service.RiverForecastResponseError):
        service.parse_river_forecast(payload([1, 2, 3], times), date(2026, 1, 1))


@pytest.mark.parametrize("bad", [-1, float("nan"), "5", True])
def test_invalid_discharge_values_are_rejected(bad):
    with pytest.raises(service.RiverForecastResponseError):
        service.parse_river_forecast(payload([bad, 1, 1]), date(2026, 1, 1))


def test_unexpected_unit_is_rejected():
    document = payload([1, 2, 3])
    document["daily_units"]["river_discharge"] = "ft³/s"
    with pytest.raises(service.RiverForecastResponseError):
        service.parse_river_forecast(document, date(2026, 1, 1))


@pytest.mark.parametrize(("raised", "expected"), [
    (requests.Timeout(), service.RiverForecastTimeoutError),
    (requests.ConnectionError(), service.RiverForecastUnavailableError),
])
def test_provider_failures(raised, expected):
    with patch.object(service.requests, "get", side_effect=raised), pytest.raises(expected):
        service.fetch_river_forecast(16.0, 80.0, user_id=1)


def test_request_parameters_distance_and_unverified_identity():
    with patch.object(service.requests, "get", return_value=provider_response()) as get:
        result = service.fetch_river_forecast(16.0, 80.01, user_id=1)
    params = get.call_args.kwargs["params"]
    assert (params["forecast_days"], params["past_days"], params["timezone"]) == (30, 7, "GMT")
    assert params["daily"].split(",") == list(service.VARIABLES)
    assert result["requested_longitude"] == 80.01
    assert result["grid_distance_km"] == 1.1
    assert result["location_match_status"] == "UNVERIFIED"
    assert result["license"] == "CC BY 4.0"


def test_cache_distinguishes_nearby_coordinates_and_forecast_days():
    with patch.object(service.requests, "get", return_value=provider_response()) as get:
        service.fetch_river_forecast(16.0, 80.0, 30, user_id=1)
        service.fetch_river_forecast(16.0001, 80.0, 30, user_id=1)
        service.fetch_river_forecast(16.0, 80.0, 29, user_id=1)
    assert get.call_count == 3


def test_cache_hit_preserves_provider_fetch_time():
    with patch.object(service.requests, "get", return_value=provider_response()) as get:
        first = service.fetch_river_forecast(16.0, 80.0, user_id=1)
        second = service.fetch_river_forecast(16.0, 80.0, user_id=1)
    assert get.call_count == 1
    assert first["cache_status"] == "MISS"
    assert second["cache_status"] == "HIT"
    assert second["fetched_at"] == first["fetched_at"]


def test_simultaneous_identical_requests_share_one_provider_call():
    barrier = Barrier(4)
    response = provider_response()

    def delayed_get(*args, **kwargs):
        sleep(0.1)
        return response

    def fetch_one(_):
        barrier.wait()
        return service.fetch_river_forecast(16.0, 80.0, user_id=7)

    with patch.object(service.requests, "get", side_effect=delayed_get) as get:
        with ThreadPoolExecutor(max_workers=4) as pool:
            results = list(pool.map(fetch_one, range(4)))
    assert get.call_count == 1
    assert sorted(item["cache_status"] for item in results) == [
        "COALESCED", "COALESCED", "COALESCED", "MISS"
    ]


def test_failed_inflight_request_is_removed_for_later_retry():
    with patch.object(
        service.requests,
        "get",
        side_effect=[requests.ConnectionError("offline"), provider_response()],
    ) as get:
        with pytest.raises(service.RiverForecastUnavailableError):
            service.fetch_river_forecast(16.0, 80.0, user_id=1)
        result = service.fetch_river_forecast(16.0, 80.0, user_id=1)
    assert get.call_count == 2
    assert result["status"] == "AVAILABLE"


def test_provider_429_pauses_without_retry():
    limited = provider_response(429, {"Retry-After": "120"})
    with patch.object(service.requests, "get", return_value=limited) as get:
        for latitude in (16.0, 17.0):
            with pytest.raises(service.RiverForecastRateLimitError):
                service.fetch_river_forecast(latitude, 80.0, user_id=1)
    assert get.call_count == 1


def test_provider_400_and_malformed_json_are_response_errors():
    bad_json = provider_response()
    bad_json.json.side_effect = ValueError("not json")
    for response in (provider_response(400), bad_json):
        with patch.object(service.requests, "get", return_value=response):
            with pytest.raises(service.RiverForecastResponseError):
                service.fetch_river_forecast(16.0, 80.0, user_id=1)


@pytest.mark.parametrize(("field", "value"), [
    ("latitude", None), ("latitude", 120), ("latitude", "16"),
    ("longitude", None), ("longitude", 181), ("longitude", float("nan")),
])
def test_invalid_grid_coordinates_are_rejected(field, value):
    document = payload([1, 2, 3])
    document[field] = value
    with pytest.raises(service.RiverForecastResponseError):
        service.parse_river_forecast(document, date(2026, 1, 1))


def test_distant_grid_is_available_but_match_remains_unverified():
    response = provider_response(document={
        **payload([1, 2, 3]), "latitude": 20.0, "longitude": 80.0,
    })
    with patch.object(service.requests, "get", return_value=response):
        result = service.fetch_river_forecast(16.0, 80.0, user_id=1)
    assert result["status"] == "AVAILABLE"
    assert result["location_match_status"] == "UNVERIFIED"
    assert result["grid_distance_km"] > 400


@pytest.mark.parametrize("arguments", [
    (91, 0), (0, 181), (True, 0), (0, 0, 31), (0, 0, 1.5),
])
def test_invalid_requests(arguments):
    with pytest.raises(ValueError):
        service.fetch_river_forecast(*arguments, user_id=1)
