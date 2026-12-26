from collections.abc import Mapping, Sequence
from typing import Any

from .prompt_templates import GENERAL_PREPAREDNESS_DISCLAIMER, PREDICTION_DISCLAIMER
from .recommendation_engine import generate_recommendations


def generate_response(
    prediction: Mapping[str, Any],
    *,
    shap_contributions: Sequence[Mapping[str, Any]] | None = None,
    simulation: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Create a user-facing response and machine-readable recommendation payload."""
    result = generate_recommendations(
        prediction,
        shap_contributions=shap_contributions,
        simulation=simulation,
    )
    paragraphs = [result["summary"]]
    if result["simulation_summary"]:
        paragraphs.append(result["simulation_summary"])
    if result["top_factors"]:
        factors = ", ".join(factor["label"] for factor in result["top_factors"][:3])
        paragraphs.append(f"Main model factors: {factors}.")
    paragraphs.append("Recommended next steps: " + " ".join(result["recommendations"]))
    paragraphs.append(PREDICTION_DISCLAIMER)
    result["response"] = " ".join(paragraphs)
    return result


def generate_scenario_response(
    simulation: Mapping[str, Any],
    *,
    disaster_type: str | None = None,
) -> dict[str, Any]:
    """Describe a hypothetical scenario without interpreting a risk score."""
    _ = disaster_type
    result = generate_recommendations(simulation=simulation)
    summary = result["summary"]
    scenario_summary = result["simulation_summary"]
    response = (
        f"{summary} {scenario_summary or ''} Recommended general preparedness: "
        f"{' '.join(result['recommendations'])} {GENERAL_PREPAREDNESS_DISCLAIMER}"
    )
    return {
        "disaster_type": None,
        "risk_score": None,
        "risk_band": "unknown",
        "summary": summary,
        "simulation_summary": scenario_summary,
        "top_factors": [],
        "recommendations": result["recommendations"],
        "disclaimer": GENERAL_PREPAREDNESS_DISCLAIMER,
        "response": response,
    }


def generate_general_preparedness_response() -> dict[str, Any]:
    """Provide preparedness guidance without implying a location-specific prediction."""
    recommendations = [
        "Follow official local emergency alerts and instructions.",
        "Keep essential medicines, water, identification, and a charged phone accessible.",
        "Know how to contact local emergency services and where official shelters are located.",
        "Do not enter floodwater, fire, or unsafe structures; leave danger areas when authorities advise.",
    ]
    summary = "General preparedness guidance — no validated location-specific prediction is available."
    return {
        "disaster_type": None,
        "risk_score": None,
        "risk_band": "unknown",
        "summary": summary,
        "simulation_summary": None,
        "top_factors": [],
        "recommendations": recommendations,
        "disclaimer": (
            "General preparedness information only; not a forecast, official warning, or guidance based on a confirmed local hazard."
        ),
        "response": " ".join([summary, *recommendations]),
    }
