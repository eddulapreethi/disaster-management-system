from types import SimpleNamespace

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api import river_forecast
from app.services import river_discharge_service as service
from app.utils.authentication import get_current_user

URL = "/api/river-forecast?latitude=16&longitude=80"


def client(authenticated=True):
    application = FastAPI()
    application.include_router(river_forecast.router, prefix="/api")
    if authenticated:
        application.dependency_overrides[get_current_user] = lambda: SimpleNamespace(id=7)
    return TestClient(application)


def test_requires_authentication():
    assert client(authenticated=False).get(URL).status_code == 401


def test_validates_query():
    assert client().get("/api/river-forecast?latitude=91&longitude=0").status_code == 422
    assert client().get(URL + "&forecast_days=31").status_code == 422
    assert client().get(URL + "&forecast_days=1.5").status_code == 422


def test_passes_authenticated_user_to_service(monkeypatch):
    captured = {}

    def fake_fetch(*args, **kwargs):
        captured.update(kwargs)
        return {"status": "NO_DATA"}

    monkeypatch.setattr(river_forecast, "fetch_river_forecast", fake_fetch)
    response = client().get(URL)
    assert response.status_code == 200
    assert response.json() == {"status": "NO_DATA"}
    assert captured["user_id"] == 7


@pytest.mark.parametrize(("error", "status_code"), [
    (service.RiverForecastTimeoutError("slow"), 504),
    (service.RiverForecastUnavailableError("down"), 503),
    (service.RiverForecastResponseError("bad"), 502),
    (service.RiverForecastRateLimitError(90), 503),
])
def test_maps_provider_errors(monkeypatch, error, status_code):
    def fail(*_, **__):
        raise error

    monkeypatch.setattr(river_forecast, "fetch_river_forecast", fail)
    response = client().get(URL)
    assert response.status_code == status_code
    if isinstance(error, service.RiverForecastRateLimitError):
        assert response.headers["Retry-After"] == "90"
