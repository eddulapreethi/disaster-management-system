from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, ConfigDict

from app.models.user import User
from app.services.recommendation_service import build_preparedness_response
from app.utils.authentication import get_current_user

router = APIRouter(prefix="/recommendations", tags=["recommendations"])


class RecommendationRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    regional_context: dict[str, Any] | None = None


@router.post("")
def create_recommendations(
    data: RecommendationRequest,
    _user: User = Depends(get_current_user),
):
    try:
        return build_preparedness_response(data.regional_context)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
