from datetime import datetime, timedelta, timezone
import os

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.models.alert import Alert
from app.models.user import User
from app.schemas.alert import AlertCreate, AlertStatusUpdate, InformationalAlertCreate


def _deduplication_cutoff() -> datetime:
    try:
        cooldown_seconds = int(os.getenv("ALERT_DEDUPLICATION_SECONDS", "1800"))
    except ValueError as error:
        raise RuntimeError("ALERT_DEDUPLICATION_SECONDS must be a positive integer.") from error
    if cooldown_seconds < 1:
        raise RuntimeError("ALERT_DEDUPLICATION_SECONDS must be a positive integer.")
    return datetime.now(timezone.utc) - timedelta(seconds=cooldown_seconds)


def create_alert(db: Session, user: User, data: AlertCreate) -> Alert | None:
    duplicate_query = select(Alert.id).where(
        Alert.user_id == user.id,
        Alert.disaster_type == data.disaster_type,
        Alert.severity == data.severity,
        Alert.latitude == data.latitude if data.latitude is not None else Alert.latitude.is_(None),
        Alert.longitude == data.longitude if data.longitude is not None else Alert.longitude.is_(None),
        Alert.created_at >= _deduplication_cutoff(),
    )
    if db.scalar(duplicate_query) is not None:
        return None

    alert = Alert(user_id=user.id, **data.model_dump())
    db.add(alert)
    db.commit()
    db.refresh(alert)
    return alert


def create_informational_alert(
    db: Session,
    user: User,
    data: InformationalAlertCreate,
) -> Alert | None:
    cutoff = _deduplication_cutoff()
    duplicate_query = select(Alert.id).where(
        Alert.user_id == user.id,
        Alert.title == data.title,
        Alert.message == data.message,
        Alert.source == "User-created informational update",
        Alert.latitude == data.latitude if data.latitude is not None else Alert.latitude.is_(None),
        Alert.longitude == data.longitude if data.longitude is not None else Alert.longitude.is_(None),
        Alert.created_at >= cutoff,
    )
    if db.scalar(duplicate_query) is not None:
        return None

    alert = Alert(
        user_id=user.id,
        title=data.title,
        message=data.message,
        severity="low",
        disaster_type="information",
        latitude=data.latitude,
        longitude=data.longitude,
        source="User-created informational update",
    )
    db.add(alert)
    db.commit()
    db.refresh(alert)
    return alert


def list_alerts(db: Session, user: User) -> list[Alert]:
    return list(
        db.scalars(
            select(Alert).where(Alert.user_id == user.id).order_by(Alert.created_at.desc())
        ).all()
    )


def update_alert_status(
    db: Session,
    user: User,
    alert_id: int,
    data: AlertStatusUpdate,
) -> Alert:
    from fastapi import HTTPException

    alert = db.scalar(
        select(Alert).where(Alert.id == alert_id, Alert.user_id == user.id)
    )
    if alert is None:
        raise HTTPException(status_code=404, detail="Alert not found.")
    if alert.status == "resolved":
        if data.status != "resolved":
            raise HTTPException(status_code=409, detail="Resolved alerts cannot be reopened.")
        return alert

    now = datetime.now(timezone.utc)
    if data.status == "acknowledged":
        if alert.status == "active":
            alert.acknowledged_at = now
        alert.status = "acknowledged"
    else:
        alert.resolved_at = now
        alert.status = "resolved"
    alert.updated_at = now
    db.commit()
    db.refresh(alert)
    return alert