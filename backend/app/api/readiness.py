from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.database.database import get_db
from app.models.user import User
from app.services.data_readiness_service import (
    _weather_status,
    get_data_readiness,
    get_hydrology_status,
    get_ml_readiness,
)
from app.services.gis_readiness_service import get_gis_data_readiness
from app.services.historical_data_readiness import get_historical_data_readiness
from app.utils.authentication import get_current_user

router = APIRouter(prefix="/data-readiness", tags=["data readiness"])
PROJECT_ROOT = Path(__file__).resolve().parents[3]


def _checked(payload: dict[str, Any]) -> dict[str, Any]:
    return {**payload, "checked_at": datetime.now(timezone.utc).isoformat()}


@router.get("/weather")
def weather_readiness(_user: User = Depends(get_current_user)):
    return _checked(_weather_status())


@router.get("/hydrology")
def hydrology_readiness(
    db: Session = Depends(get_db),
    _user: User = Depends(get_current_user),
):
    return _checked(get_hydrology_status(db))


@router.get("/gis")
def gis_readiness(_user: User = Depends(get_current_user)):
    return _checked(get_gis_data_readiness(PROJECT_ROOT))


@router.get("/historical")
def historical_readiness(_user: User = Depends(get_current_user)):
    return _checked(get_historical_data_readiness(PROJECT_ROOT))


@router.get("/ml")
def ml_readiness(_user: User = Depends(get_current_user)):
    return _checked(get_ml_readiness(PROJECT_ROOT))


@router.get("")
def data_readiness(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return get_data_readiness(db, user)
