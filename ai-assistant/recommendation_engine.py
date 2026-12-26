from collections.abc import Mapping, Sequence
from typing import Any

from .emergency_guidance import get_emergency_guidance
from .prompt_templates import GENERAL_PREPAREDNESS_DISCLAIMER


def generate_recommendations(
    prediction: Mapping[str, Any] | None = None,
    *,
    shap_contributions: Sequence[Mapping[str, Any]] | None = None,
    simulation: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Return general preparedness; unvalidated scores never change guidance."""
    _ = prediction, shap_contributions
    guidance = get_emergency_guidance("flood", "low", simulation=simulation)
    return {
        "disaster_type": None,
        "risk_score": None,
        "risk_band": "unknown",
        "summary": "General preparedness guidance — no validated location-specific prediction is available.",
        "simulation_summary": guidance["scenario_context"],
        "top_factors": [],
        "recommendations": guidance["actions"],
        "disclaimer": GENERAL_PREPAREDNESS_DISCLAIMER,
    }
