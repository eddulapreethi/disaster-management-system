from typing import Any


GENERAL_PREPAREDNESS_ACTIONS = [
    "Follow official local emergency alerts and instructions; this application does not issue or verify emergency warnings.",
    "Keep essential medicines, water, identification, and a charged phone accessible.",
    "Know how to contact local emergency services and identify official shelters in your area.",
    "Do not enter floodwater, fire, or unsafe structures; leave danger areas when authorities advise.",
]


def build_preparedness_response(regional_context: dict[str, Any] | None = None) -> dict[str, Any]:
    """Describe available context without turning observations into a hazard score."""
    context = regional_context if isinstance(regional_context, dict) else {}
    location = context.get("selected_location")
    location_name = (
        location.get("name")
        if isinstance(location, dict) and isinstance(location.get("name"), str)
        else None
    )

    domains = (
        ("Current weather estimate", context.get("weather_current")),
        ("Stored hydrology observations", context.get("hydrology")),
        ("Historical disaster aggregate", context.get("historical_event_aggregate")),
        ("USGS earthquake catalog", context.get("earthquake_events")),
    )
    evidence = []
    missing_information = []
    for label, item in domains:
        item = item if isinstance(item, dict) else {}
        status = item.get("status")
        status = status if isinstance(status, str) and status else "NOT_CHECKED"
        source = item.get("source")
        source = source if isinstance(source, str) and source else "Source unavailable"
        evidence.append({
            "category": label,
            "status": status,
            "source": source,
            "observation_time": item.get("observation_time"),
            "retrieved_at": item.get("retrieved_at"),
            "scope": item.get("scope"),
        })
        if status not in {"READY", "AVAILABLE", "AVAILABLE_COUNTRY_AGGREGATE", "NO_MATCHING_EVENTS"}:
            missing_information.append(f"{label}: {status}.")
        if status in {"STALE", "PARTIAL", "UNVERIFIED"}:
            missing_information.append(f"{label} is not current and should not be treated as fresh evidence.")

    provided_missing = context.get("missing_data")
    if isinstance(provided_missing, list):
        missing_information.extend(
            item.strip()[:300]
            for item in provided_missing
            if isinstance(item, str) and item.strip()
        )

    if not location_name:
        summary = "General preparedness guidance; no location-specific recommendation can be supported."
        missing_information.insert(0, "No selected location was supplied.")
    else:
        summary = (
            f"General preparedness for {location_name}; the supplied observations and catalog records "
            "do not establish an imminent hazard."
        )

    return {
        "category": "general_preparedness",
        "scope": "GENERAL",
        "summary": summary,
        "evidence": evidence,
        "missing_information": list(dict.fromkeys(missing_information)),
        "recommendations": list(GENERAL_PREPAREDNESS_ACTIONS),
        "reasoning": (
            "No validated local warning feed or authoritative, documented thresholds are available to convert "
            "these observations into hazard-specific advice. Weather estimates, stored hydrology readings, "
            "historical country aggregates, and earthquake catalog events remain distinct."
        ),
        "disclaimer": (
            "General preparedness information only. Not a forecast, risk score, official warning, or substitute "
            "for local authorities."
        ),
    }


def recommend_actions(disaster_type: str, risk_level: str) -> list[str]:
    _ = disaster_type, risk_level
    return list(GENERAL_PREPAREDNESS_ACTIONS)