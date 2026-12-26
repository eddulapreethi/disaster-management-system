import sys
from pathlib import Path

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.database.database import get_db
from app.models.prediction import Prediction
from app.models.user import User
from app.schemas.alert import AlertCreate
from app.schemas.prediction import PredictionCreate, PredictionRead, PredictionResult
from app.services.alert_service import create_alert
from app.services.prediction_service import (
    PredictionNotReadyError,
    create_prediction,
    get_recommendations,
)
from app.utils.authentication import get_current_user

router = APIRouter(prefix="/predictions", tags=["predictions"])


@router.post(
    "",
    response_model=PredictionResult,
    summary="Request an experimental hazard estimate",
    description=(
        "Flood requests remain unavailable with HTTP 503 until validated model readiness is established. "
        "Current wildfire and storm responses use unvalidated demonstrator heuristics; they are not "
        "calibrated forecasts, warnings, or operational hazard monitoring. Unvalidated heuristic "
        "results do not generate alerts."
    ),
)
def predict(
    data: PredictionCreate,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    try:
        prediction, details = create_prediction(db, user, data)
    except PredictionNotReadyError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    saved_alert = None
    if details.get("model_source") == "trained_model":
        project_root = str(Path(__file__).resolve().parents[3])
        if project_root not in sys.path:
            sys.path.insert(0, project_root)
        from alerts.alert_rules import get_minimum_alert_score
        from alerts.alert_generator import generate_alert

        alert, _decision = generate_alert(
            {
                "disaster_type": prediction.disaster_type,
                "risk_score": prediction.risk_score,
                "latitude": prediction.latitude,
                "longitude": prediction.longitude,
            },
            minimum_alert_score=get_minimum_alert_score(),
        )
        if alert is not None:
            saved_alert = create_alert(db, user, AlertCreate(**alert.to_backend_payload()))
    return {
        "prediction": prediction,
        "recommendations": get_recommendations(data.disaster_type, prediction.risk_level),
        "alert_generated": saved_alert is not None,
        **details,
    }


@router.get(
    "",
    response_model=list[PredictionRead],
    summary="List saved estimates",
    description=(
        "Returns the authenticated user's saved estimate records. They are historical application data, "
        "not live hazard monitoring; earlier records may predate current readiness gates."
    ),
)
def prediction_history(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return list(
        db.scalars(
            select(Prediction)
            .where(Prediction.user_id == user.id)
            .order_by(Prediction.created_at.desc())
        ).all()
    )