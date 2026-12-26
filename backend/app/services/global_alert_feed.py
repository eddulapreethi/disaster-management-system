import asyncio
from datetime import datetime, timezone
from email.utils import parsedate_to_datetime
import json
import logging
import math
from typing import Any
from urllib.parse import urlparse
import xml.etree.ElementTree as ET

import requests

logger = logging.getLogger(__name__)

GDACS_URL = "https://www.gdacs.org/xml/rss.xml"
USGS_URL = "https://earthquake.usgs.gov/earthquakes/feed/v1.0/summary/all_day.geojson"
PROVIDER_TIMEOUT = (3, 5)
MAX_PROVIDER_RESPONSE_BYTES = 3_000_000
MAX_RECORDS_PER_PROVIDER = 500


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


def _as_text(value: Any) -> str | None:
    if value is None:
        return None
    text = str(value).strip()
    return text or None


def _as_number(value: Any) -> float | None:
    if isinstance(value, bool):
        return None
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _parse_rss_time(value: str | None) -> str | None:
    if not value:
        return None
    try:
        parsed = parsedate_to_datetime(value)
    except (TypeError, ValueError, OverflowError):
        return None
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return parsed.astimezone(timezone.utc).isoformat().replace("+00:00", "Z")


def _xml_value(item: ET.Element, local_name: str) -> str | None:
    for element in item.iter():
        if element.tag.rsplit("}", 1)[-1] == local_name:
            return _as_text(element.text)
    return None


def _provider_url(value: str | None, allowed_host: str) -> str | None:
    if not value:
        return None
    parsed = urlparse(value)
    if (
        parsed.scheme not in {"http", "https"}
        or not parsed.hostname
        or not (
            parsed.hostname == allowed_host
            or parsed.hostname.endswith(f".{allowed_host}")
        )
    ):
        return None
    return value


def _epoch_ms_iso(value: Any) -> str | None:
    milliseconds = _as_number(value)
    if milliseconds is None:
        return None
    try:
        return datetime.fromtimestamp(milliseconds / 1000, timezone.utc).isoformat().replace("+00:00", "Z")
    except (OverflowError, OSError, ValueError):
        return None


def parse_gdacs_rss(payload: bytes, fetched_at: str | None = None) -> list[dict[str, Any]]:
    root = ET.fromstring(payload)
    if root.tag.rsplit("}", 1)[-1] != "rss":
        raise ValueError("GDACS response is not an RSS document.")
    records: dict[str, dict[str, Any]] = {}
    retrieved_at = fetched_at or _utc_now()

    for item in root.findall(".//item"):
        if (_xml_value(item, "iscurrent") or "").casefold() == "false":
            continue
        event_type = _xml_value(item, "eventtype")
        event_id = _xml_value(item, "eventid")
        if not event_type or not event_id:
            continue

        latitude = _as_number(_xml_value(item, "lat"))
        longitude = _as_number(_xml_value(item, "long"))
        if latitude is None or longitude is None or not -90 <= latitude <= 90 or not -180 <= longitude <= 180:
            continue

        event_key = f"{event_type}:{event_id}"
        severity = next(
            (
                _as_text(element.text)
                for element in item.iter()
                if element.tag.rsplit("}", 1)[-1] == "severity"
            ),
            None,
        )
        severity_element = next(
            (element for element in item.iter() if element.tag.rsplit("}", 1)[-1] == "severity"),
            None,
        )
        record = {
            "id": f"GDACS:{event_key}",
            "source": "GDACS",
            "source_record_id": event_key,
            "source_type": "provider_informational_event",
            "hazard_type": _xml_value(item, "eventtype"),
            "title": _xml_value(item, "title") or "GDACS event",
            "description": _xml_value(item, "description"),
            "location": _xml_value(item, "eventname") or _xml_value(item, "country"),
            "country": _xml_value(item, "country"),
            "country_code": _xml_value(item, "iso3"),
            "latitude": latitude,
            "longitude": longitude,
            "source_severity": severity,
            "source_severity_value": _as_number(
                severity_element.attrib.get("value") if severity_element is not None else None
            ),
            "source_severity_unit": (
                _as_text(severity_element.attrib.get("unit"))
                if severity_element is not None
                else None
            ),
            "source_alert_level": _xml_value(item, "alertlevel"),
            "event_time": _parse_rss_time(_xml_value(item, "fromdate")),
            "source_updated_at": _parse_rss_time(_xml_value(item, "datemodified")),
            "fetched_at": retrieved_at,
            "source_url": _provider_url(_xml_value(item, "link"), "gdacs.org"),
            "attribution": "GDACS / European Commission Joint Research Centre",
        }
        existing = records.get(event_key)
        if (
            existing is None
            or (record.get("source_updated_at") or "") >= (existing.get("source_updated_at") or "")
        ):
            records[event_key] = record

    return sorted(
        records.values(),
        key=lambda record: record.get("source_updated_at") or record.get("event_time") or "",
        reverse=True,
    )[:MAX_RECORDS_PER_PROVIDER]


def parse_usgs_geojson(payload: bytes, fetched_at: str | None = None) -> list[dict[str, Any]]:
    document = json.loads(payload)
    if not isinstance(document, dict) or document.get("type") != "FeatureCollection":
        raise ValueError("USGS response is not a GeoJSON FeatureCollection.")
    features = document.get("features")
    if not isinstance(features, list):
        raise ValueError("USGS response does not contain a feature list.")

    retrieved_at = fetched_at or _utc_now()
    records = []
    seen_ids = set()
    for feature in features:
        if not isinstance(feature, dict) or not isinstance(feature.get("properties"), dict):
            continue
        properties = feature["properties"]
        geometry = feature.get("geometry")
        coordinates = geometry.get("coordinates") if isinstance(geometry, dict) else None
        if not isinstance(coordinates, list) or len(coordinates) < 2:
            continue
        longitude = _as_number(coordinates[0])
        latitude = _as_number(coordinates[1])
        if (
            latitude is None
            or longitude is None
            or not -90 <= latitude <= 90
            or not -180 <= longitude <= 180
        ):
            continue
        event_id = _as_text(feature.get("id"))
        if not event_id or event_id in seen_ids:
            continue
        seen_ids.add(event_id)

        magnitude = _as_number(properties.get("mag"))
        event_ms = _as_number(properties.get("time"))
        updated_ms = _as_number(properties.get("updated"))
        records.append({
            "id": f"USGS:{event_id}",
            "source": "USGS",
            "source_record_id": event_id,
            "source_type": "provider_catalog_event",
            "hazard_type": "earthquake",
            "title": _as_text(properties.get("title")) or "USGS earthquake event",
            "description": _as_text(properties.get("place")),
            "location": _as_text(properties.get("place")),
            "country": None,
            "country_code": None,
            "latitude": latitude,
            "longitude": longitude,
            "magnitude": magnitude,
            "magnitude_type": _as_text(properties.get("magType")),
            "depth_km": _as_number(coordinates[2]) if len(coordinates) > 2 else None,
            "source_alert_level": _as_text(properties.get("alert")),
            "source_severity": f"Magnitude {magnitude:g}" if magnitude is not None else None,
            "event_time": _epoch_ms_iso(event_ms),
            "source_updated_at": _epoch_ms_iso(updated_ms),
            "fetched_at": retrieved_at,
            "source_url": _provider_url(_as_text(properties.get("url")), "usgs.gov"),
            "attribution": "U.S. Geological Survey (USGS) ComCat",
        })

    return sorted(
        records,
        key=lambda record: record.get("event_time") or "",
        reverse=True,
    )[:MAX_RECORDS_PER_PROVIDER]


def _read_provider_payload(url: str) -> bytes:
    response = requests.get(url, timeout=PROVIDER_TIMEOUT, stream=True)
    try:
        response.raise_for_status()
        chunks = []
        size = 0
        for chunk in response.iter_content(chunk_size=65536):
            if not chunk:
                continue
            size += len(chunk)
            if size > MAX_PROVIDER_RESPONSE_BYTES:
                raise ValueError("Provider response exceeded the configured size limit.")
            chunks.append(chunk)
        return b"".join(chunks)
    finally:
        response.close()


def _failed_provider(provider: str, error: Exception) -> dict[str, Any]:
    status = "TIMEOUT" if isinstance(error, requests.Timeout) else "UNAVAILABLE"
    logger.warning("%s global feed request failed (%s).", provider, type(error).__name__)
    return {
        "provider": provider,
        "status": status,
        "fetched_at": None,
        "records_returned": 0,
        "records": [],
        "message": (
            f"{provider} did not respond before the request timed out."
            if status == "TIMEOUT"
            else f"{provider} is unavailable or returned an invalid response."
        ),
    }


def _fetch_gdacs() -> dict[str, Any]:
    try:
        payload = _read_provider_payload(GDACS_URL)
        fetched_at = _utc_now()
        records = parse_gdacs_rss(payload, fetched_at)
    except (requests.RequestException, TimeoutError, ValueError, ET.ParseError, OSError) as error:
        return _failed_provider("GDACS", error)
    return {
        "provider": "GDACS",
        "status": "READY" if records else "SUCCESS_NO_NEW_DATA",
        "fetched_at": fetched_at,
        "records_returned": len(records),
        "records": records,
        "message": None,
    }


def _fetch_usgs() -> dict[str, Any]:
    try:
        payload = _read_provider_payload(USGS_URL)
        fetched_at = _utc_now()
        records = parse_usgs_geojson(payload, fetched_at)
    except (requests.RequestException, TimeoutError, ValueError, json.JSONDecodeError, OSError) as error:
        return _failed_provider("USGS", error)
    return {
        "provider": "USGS ComCat",
        "status": "READY" if records else "SUCCESS_NO_NEW_DATA",
        "fetched_at": fetched_at,
        "records_returned": len(records),
        "records": records,
        "message": None,
    }


def _overall_status(providers: list[dict[str, Any]], records: list[dict[str, Any]]) -> str:
    successes = [provider for provider in providers if provider["status"] in {"READY", "SUCCESS_NO_NEW_DATA"}]
    if not successes:
        return "UNAVAILABLE"
    if len(successes) != len(providers):
        return "PARTIAL"
    return "READY" if records else "SUCCESS_NO_NEW_DATA"


async def fetch_global_alert_feed() -> dict[str, Any]:
    gdacs, usgs = await asyncio.gather(
        asyncio.to_thread(_fetch_gdacs),
        asyncio.to_thread(_fetch_usgs),
    )
    providers = [gdacs, usgs]
    records = [record for provider in providers for record in provider["records"]]
    records.sort(key=lambda record: record.get("event_time") or "", reverse=True)

    return {
        "contract_version": "1.0",
        "status": _overall_status(providers, records),
        "fetched_at": _utc_now(),
        "records": records,
        "providers": [
            {key: value for key, value in provider.items() if key != "records"}
            for provider in providers
        ],
        "coverage": (
            "GDACS public RSS current notifications and the USGS past-day earthquake catalog. "
            "These feeds are not complete local authority warnings or proof of hazard absence."
        ),
        "attribution": [
            {
                "provider": "GDACS",
                "url": "https://www.gdacs.org/",
                "license": "The RSS declares public domain; embedded event-resource metadata states EU CC BY 4.0 with GDACS credit.",
            },
            {
                "provider": "USGS ComCat",
                "url": "https://earthquake.usgs.gov/data/comcat/",
                "license": "USGS earthquake catalog; source event links are included.",
            },
        ],
    }
