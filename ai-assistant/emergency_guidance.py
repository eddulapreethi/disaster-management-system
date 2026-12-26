from collections.abc import Mapping
from typing import Any

from .prompt_templates import GENERAL_PREPAREDNESS_DISCLAIMER

GENERAL_ACTIONS = (
    "Follow official local emergency alerts and instructions.",
    "Keep essential medicines, water, identification, and a charged phone accessible.",
    "Know how to contact local emergency services and identify official shelters in your area.",
    "Do not enter floodwater, fire, or unsafe structures.",
)


def get_emergency_guidance(
    disaster_type: str,
    risk_level: str,
    *,
    simulation: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Return general safety guidance without turning a score into a warning."""
    _ = disaster_type, risk_level
    scenario_context = None
    if simulation:
        scenario_name = simulation.get("scenario_name")
        if isinstance(scenario_name, str) and scenario_name.strip():
            scenario_context = (
                f"Illustrative scenario considered: {scenario_name[:120]}. "
                "Its outputs are hypothetical, not a physical forecast or emergency warning."
            )
    return {
        "disaster_type": None,
        "risk_level": "unknown",
        "actions": list(GENERAL_ACTIONS),
        "scenario_context": scenario_context,
        "disclaimer": GENERAL_PREPAREDNESS_DISCLAIMER,
    }
