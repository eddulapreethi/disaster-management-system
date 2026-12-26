import importlib


recommendations = importlib.import_module("ai-assistant.recommendation_engine")
response_generator = importlib.import_module("ai-assistant.response_generator")
emergency_guidance = importlib.import_module("ai-assistant.emergency_guidance")


def test_unvalidated_prediction_scores_do_not_change_preparedness_guidance() -> None:
    low = recommendations.generate_recommendations(
        {"disaster_type": "flood", "risk_score": 5, "risk_band": "low"}
    )
    high = recommendations.generate_recommendations(
        {"disaster_type": "flood", "risk_score": 99, "risk_band": "critical"}
    )

    assert low["risk_score"] is None
    assert low["risk_band"] == "unknown"
    assert low["recommendations"] == high["recommendations"]
    assert not any("evacuate" in item.lower() for item in high["recommendations"])
    assert "no validated location-specific prediction" in high["summary"]


def test_illustrative_scenario_scores_are_not_returned_as_recommendations_or_warnings() -> None:
    result = response_generator.generate_scenario_response({
        "disaster_type": "flood",
        "scenario_name": "Heavy rainfall what-if",
        "scenario_risk_score": 99,
        "scenario_risk_level": "critical",
    })

    assert result["risk_score"] is None
    assert result["risk_band"] == "unknown"
    assert "hypothetical" in result["simulation_summary"]
    assert "risk is critical" not in result["response"].lower()
    assert not any("evacuate" in item.lower() for item in result["recommendations"])


def test_emergency_guidance_is_general_even_when_legacy_critical_level_is_supplied() -> None:
    low = emergency_guidance.get_emergency_guidance("flood", "low")
    critical = emergency_guidance.get_emergency_guidance("flood", "critical")

    assert low["actions"] == critical["actions"]
    assert critical["risk_level"] == "unknown"
    assert not any("evacuate" in item.lower() for item in critical["actions"])
