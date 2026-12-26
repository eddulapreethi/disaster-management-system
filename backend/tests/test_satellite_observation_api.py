from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import satellite
from app.services.copernicus_service import (
    CopernicusAPIError,
    CopernicusConfigurationError,
    CopernicusRateLimitError,
)
from app.services.satellite_observation_service import SatelliteProcessingError
from app.utils.authentication import get_current_user


URL = "/api/satellite/observation/sentinel-1"


def client(authenticated=True):
    application = FastAPI()
    application.include_router(satellite.router, prefix="/api")
    if authenticated:
        application.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=7)
    return TestClient(application)


def test_observation_route_requires_authentication():
    assert client(authenticated=False).get(f"{URL}?latitude=10&longitude=20").status_code == 401


@pytest.mark.parametrize(
    "query",
    [
        "latitude=91&longitude=0",
        "latitude=0&longitude=181",
        "latitude=NaN&longitude=0",
        "latitude=0&longitude=0&lookback_days=0",
        "latitude=0&longitude=0&lookback_days=91",
    ],
)
def test_observation_route_validates_location_and_search_window(query):
    response = client().get(f"{URL}?{query}")
    assert response.status_code == 422


def test_observation_route_returns_location_specific_success(monkeypatch):
    expected = {
        "status": "NO_SUITABLE_SCENE",
        "selected_coordinates": {"latitude": 10, "longitude": 20},
        "scenes": [],
        "method_limitations": ["No scene was available."],
    }
    captured = {}

    def fake_observation(latitude, longitude, *, lookback_days, user_id):
        captured.update(latitude=latitude, longitude=longitude, lookback_days=lookback_days, user_id=user_id)
        return expected

    monkeypatch.setattr(satellite, "get_current_satellite_observation", fake_observation)
    response = client().get(f"{URL}?latitude=10&longitude=20&lookback_days=15")
    assert response.status_code == 200
    assert response.json() == expected
    assert captured == {"latitude": 10, "longitude": 20, "lookback_days": 15, "user_id": 7}


@pytest.mark.parametrize(
    ("error", "status_code", "status"),
    [
        (CopernicusConfigurationError("configuration missing"), 503, "UNAVAILABLE"),
        (CopernicusAPIError("provider failed"), 502, "ERROR"),
        (SatelliteProcessingError("invalid raster"), 502, "ERROR"),
    ],
)
def test_observation_route_exposes_provider_and_processing_status(monkeypatch, error, status_code, status):
    def fail(*_, **__):
        raise error

    monkeypatch.setattr(satellite, "get_current_satellite_observation", fail)
    response = client().get(f"{URL}?latitude=10&longitude=20")
    assert response.status_code == status_code
    assert response.json()["detail"]["status"] == status


def test_observation_route_preserves_retry_after_for_process_budget(monkeypatch):
    from app.services.satellite_observation_service import SatelliteObservationRateLimitError

    def fail(*_, **__):
        raise SatelliteObservationRateLimitError(45)

    monkeypatch.setattr(satellite, "get_current_satellite_observation", fail)
    response = client().get(f"{URL}?latitude=10&longitude=20")
    assert response.status_code == 429
    assert response.headers["Retry-After"] == "45"
    assert response.json()["detail"]["processing_status"] == "RATE_LIMITED"


def test_observation_route_preserves_provider_retry_after(monkeypatch):
    def fail(*_, **__):
        raise CopernicusRateLimitError(90)

    monkeypatch.setattr(satellite, "get_current_satellite_observation", fail)
    response = client().get(f"{URL}?latitude=10&longitude=20")
    assert response.status_code == 429
    assert response.headers["Retry-After"] == "90"
    assert response.json()["detail"]["processing_status"] == "RATE_LIMITED"
