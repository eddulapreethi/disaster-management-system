import asyncio
import json
from unittest.mock import patch

import pytest
import requests
from fastapi import FastAPI
from fastapi.testclient import TestClient

from app.api.alerts import router
from app.services import global_alert_feed
from app.utils.authentication import get_current_user


GDACS_RSS = b"""<?xml version="1.0"?>
<rss version="2.0" xmlns:geo="http://www.w3.org/2003/01/geo/wgs84_pos#"
     xmlns:gdacs="http://www.gdacs.org">
  <channel><item>
    <title>Green tropical cyclone notice</title>
    <description>Provider description.</description>
    <link>https://www.gdacs.org/report.aspx?eventtype=TC&amp;eventid=12</link>
    <guid>TC12</guid>
    <gdacs:iscurrent>true</gdacs:iscurrent>
    <gdacs:fromdate>Mon, 01 Jan 2024 12:00:00 GMT</gdacs:fromdate>
    <gdacs:datemodified>Mon, 01 Jan 2024 13:00:00 GMT</gdacs:datemodified>
    <geo:Point><geo:lat>-10</geo:lat><geo:long>150</geo:long></geo:Point>
    <gdacs:eventtype>TC</gdacs:eventtype><gdacs:eventid>12</gdacs:eventid>
    <gdacs:alertlevel>Green</gdacs:alertlevel><gdacs:country>Example Country</gdacs:country>
    <gdacs:iso3>EXC</gdacs:iso3>
    <gdacs:severity unit="km/h" value="90">Tropical storm</gdacs:severity>
  </item></channel>
</rss>"""


USGS_GEOJSON = json.dumps({
    "type": "FeatureCollection",
    "features": [{
        "type": "Feature",
        "id": "us123",
        "geometry": {"type": "Point", "coordinates": [151.2, -33.8, 8.5]},
        "properties": {
            "title": "M 3.2 - test",
            "place": "20 km from Sydney",
            "mag": 3.2,
            "magType": "ml",
            "time": 1704110400000,
            "updated": 1704110500000,
            "alert": None,
            "url": "https://earthquake.usgs.gov/earthquakes/eventpage/us123",
        },
    }],
}).encode()


def test_gdacs_parser_keeps_source_scope_and_deduplicates_provider_event() -> None:
    records = global_alert_feed.parse_gdacs_rss(GDACS_RSS, "2024-01-01T14:00:00Z")
    assert len(records) == 1
    event = records[0]
    assert event["source"] == "GDACS"
    assert event["source_record_id"] == "TC:12"
    assert event["country"] == "Example Country"
    assert event["country_code"] == "EXC"
    assert event["latitude"] == -10
    assert event["longitude"] == 150
    assert event["source_alert_level"] == "Green"
    assert event["event_time"] == "2024-01-01T12:00:00Z"
    assert event["fetched_at"] == "2024-01-01T14:00:00Z"
    assert event["source_url"].startswith("https://www.gdacs.org/")


def test_gdacs_parser_skips_noncurrent_and_invalid_coordinates() -> None:
    rss = GDACS_RSS.replace(b"<gdacs:iscurrent>true", b"<gdacs:iscurrent>false")
    assert global_alert_feed.parse_gdacs_rss(rss) == []
    duplicate_item = GDACS_RSS.split(b"<item>", 1)[1].split(b"</item>", 1)[0]
    duplicate_rss = GDACS_RSS.replace(b"</channel>", b"<item>" + duplicate_item + b"</item></channel>")
    assert len(global_alert_feed.parse_gdacs_rss(duplicate_rss)) == 1
    assert global_alert_feed.parse_gdacs_rss(b"<rss><channel><item /></channel></rss>") == []
    with pytest.raises(global_alert_feed.ET.ParseError):
        global_alert_feed.parse_gdacs_rss(b"not xml")


def test_usgs_parser_validates_source_identity_and_separates_event_and_fetch_times() -> None:
    document = json.loads(USGS_GEOJSON)
    document["features"].append(document["features"][0])
    records = global_alert_feed.parse_usgs_geojson(
        json.dumps(document).encode(),
        "2024-01-01T14:00:00Z",
    )
    assert len(records) == 1
    event = records[0]
    assert event["source"] == "USGS"
    assert event["source_record_id"] == "us123"
    assert event["latitude"] == -33.8
    assert event["longitude"] == 151.2
    assert event["magnitude"] == 3.2
    assert event["event_time"] == "2024-01-01T12:00:00Z"
    assert event["fetched_at"] == "2024-01-01T14:00:00Z"
    assert event["country"] is None
    assert event["source_url"].startswith("https://earthquake.usgs.gov/")
    with pytest.raises(ValueError, match="FeatureCollection"):
        global_alert_feed.parse_usgs_geojson(b'{"type":"Feature"}')


@pytest.mark.parametrize(
    ("gdacs_status", "usgs_status", "records_count", "expected"),
    [
        ("READY", "READY", 2, "READY"),
        ("SUCCESS_NO_NEW_DATA", "SUCCESS_NO_NEW_DATA", 0, "SUCCESS_NO_NEW_DATA"),
        ("TIMEOUT", "READY", 1, "PARTIAL"),
        ("UNAVAILABLE", "TIMEOUT", 0, "UNAVAILABLE"),
    ],
)
def test_global_feed_reports_provider_outcomes_without_losing_partial_data(
    monkeypatch, gdacs_status, usgs_status, records_count, expected
) -> None:
    def provider(name, status, records):
        return {
            "provider": name,
            "status": status,
            "fetched_at": "2024-01-01T14:00:00Z" if status in {"READY", "SUCCESS_NO_NEW_DATA"} else None,
            "records_returned": len(records),
            "records": records,
            "message": None,
        }

    monkeypatch.setattr(
        global_alert_feed,
        "_fetch_gdacs",
        lambda: provider("GDACS", gdacs_status, [{"id": "a"}] if gdacs_status == "READY" else []),
    )
    monkeypatch.setattr(
        global_alert_feed,
        "_fetch_usgs",
        lambda: provider("USGS ComCat", usgs_status, [{"id": "b"}] if usgs_status == "READY" else []),
    )
    result = asyncio.run(global_alert_feed.fetch_global_alert_feed())
    assert result["status"] == expected
    assert len(result["records"]) == records_count
    assert [item["status"] for item in result["providers"]] == [gdacs_status, usgs_status]


def test_provider_timeout_and_http_failure_have_explicit_statuses(monkeypatch) -> None:
    monkeypatch.setattr(
        global_alert_feed,
        "_read_provider_payload",
        lambda _url: (_ for _ in ()).throw(requests.Timeout("slow")),
    )
    assert global_alert_feed._fetch_gdacs()["status"] == "TIMEOUT"

    monkeypatch.setattr(
        global_alert_feed,
        "_read_provider_payload",
        lambda _url: (_ for _ in ()).throw(requests.ConnectionError("offline")),
    )
    assert global_alert_feed._fetch_usgs()["status"] == "UNAVAILABLE"


def test_global_alert_endpoint_requires_authentication_and_returns_feed(monkeypatch) -> None:
    application = FastAPI()
    application.include_router(router, prefix="/api")
    unauthenticated = TestClient(application).get("/api/alerts/global")
    assert unauthenticated.status_code == 401

    application.dependency_overrides[get_current_user] = lambda: object()
    client = TestClient(application)
    monkeypatch.setattr(
        "app.api.alerts.fetch_global_alert_feed",
        lambda: asyncio.sleep(0, result={
            "contract_version": "1.0",
            "status": "SUCCESS_NO_NEW_DATA",
            "fetched_at": "2024-01-01T14:00:00Z",
            "records": [],
            "providers": [],
            "coverage": "Provider feed scope.",
            "attribution": [],
        }),
    )
    response = client.get("/api/alerts/global")
    assert response.status_code == 200
    assert response.json()["status"] == "SUCCESS_NO_NEW_DATA"


def test_partial_provider_failure_keeps_other_provider_records(monkeypatch) -> None:
    good = {
        "provider": "GDACS",
        "status": "READY",
        "fetched_at": "2026-01-01T00:00:00Z",
        "records_returned": 1,
        "records": [{"id": "gdacs-1", "event_time": "2026-01-01T00:00:00Z"}],
        "message": None,
    }
    failed = {
        "provider": "USGS ComCat",
        "status": "TIMEOUT",
        "fetched_at": None,
        "records_returned": 0,
        "records": [],
        "message": "USGS did not respond before the request timed out.",
    }
    monkeypatch.setattr(global_alert_feed, "_fetch_gdacs", lambda: good)
    monkeypatch.setattr(global_alert_feed, "_fetch_usgs", lambda: failed)
    result = asyncio.run(global_alert_feed.fetch_global_alert_feed())
    assert result["status"] == "PARTIAL"
    assert [item["id"] for item in result["records"]] == ["gdacs-1"]
    assert [item["status"] for item in result["providers"]] == ["READY", "TIMEOUT"]
