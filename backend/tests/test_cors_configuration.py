from fastapi.testclient import TestClient

from app.main import app


client = TestClient(app)


def _preflight(origin: str):
    return client.options(
        "/health",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "GET",
        },
    )


def test_local_frontend_origins_are_allowed():
    for origin in (
        "http://localhost:5173",
        "http://127.0.0.1:5173",
    ):
        response = _preflight(origin)
        assert response.status_code == 200
        assert response.headers["access-control-allow-origin"] == origin


def test_unconfigured_origins_are_rejected():
    response = _preflight("https://untrusted.example")
    assert response.status_code == 400
    assert "access-control-allow-origin" not in response.headers


def test_resource_api_documents_shared_inventory_scope():
    resources_tag = next(
        tag for tag in app.openapi()["tags"] if tag["name"] == "resources"
    )
    assert "Shared application-wide inventory" in resources_tag["description"]
