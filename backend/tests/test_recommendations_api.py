import pytest
from pydantic import ValidationError

from app.api.recommendations import RecommendationRequest, create_recommendations


def test_recommendations_without_prediction_are_explicitly_general() -> None:
    result = create_recommendations(RecommendationRequest())

    assert result["category"] == "general_preparedness"
    assert result["scope"] == "GENERAL"
    assert "no location-specific recommendation" in result["summary"]
    assert "not a forecast" in result["disclaimer"].casefold()
    assert result["recommendations"]


def test_recommendations_show_source_statuses_without_scoring_or_escalating() -> None:
    result = create_recommendations(RecommendationRequest(regional_context={
        "selected_location": {"name": "Sydney"},
        "weather_current": {"status": "STALE", "source": "Open-Meteo", "observation_time": "2026-01-01T00:00:00Z"},
        "hydrology": {"status": "NO_MATCHING_STORED_RECORDS", "source": "NWDP/NWIC CWC"},
        "historical_event_aggregate": {"status": "AVAILABLE_COUNTRY_AGGREGATE", "scope": "COUNTRY"},
        "earthquake_events": {"status": "NO_MATCHING_EVENTS", "source": "USGS ComCat"},
        "missing_data": ["No local hydrology match."],
    }))

    assert result["scope"] == "GENERAL"
    assert result["evidence"][0]["status"] == "STALE"
    assert result["evidence"][1]["status"] == "NO_MATCHING_STORED_RECORDS"
    assert "No local hydrology match." in result["missing_information"]
    assert "risk_score" not in result
    assert not any("evacuate" in item.lower() for item in result["recommendations"])


def test_recommendation_endpoint_rejects_prediction_score_inputs() -> None:
    with pytest.raises(ValidationError):
        RecommendationRequest(prediction={"disaster_type": "flood", "risk_score": 99})
