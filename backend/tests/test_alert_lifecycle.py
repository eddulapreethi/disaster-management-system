import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from alerts.alert_rules import get_minimum_alert_score
from app.database.connection import Base
from app.models.alert import Alert
from app.models.user import User
from app.schemas.alert import (
    AlertCreate,
    AlertRead,
    AlertStatusUpdate,
    InformationalAlertCreate,
)
from app.services.alert_service import (
    create_alert,
    create_informational_alert,
    list_alerts,
    update_alert_status,
)


def test_configured_alert_threshold_is_validated(monkeypatch) -> None:
    monkeypatch.setenv("ALERT_MINIMUM_SCORE", "55.5")
    assert get_minimum_alert_score() == 55.5

    monkeypatch.setenv("ALERT_MINIMUM_SCORE", "nan")
    with pytest.raises(RuntimeError, match="between 0 and 100"):
        get_minimum_alert_score()


def test_alert_lifecycle_persists_once_and_suppresses_same_event_duplicates(monkeypatch) -> None:
    monkeypatch.setenv("ALERT_DEDUPLICATION_SECONDS", "1800")
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    try:
        with Session(engine) as db:
            user = User(name="Alert test", email="alerts@example.test", hashed_password="unused")
            db.add(user)
            db.commit()
            db.refresh(user)
            data = AlertCreate(
                title="Moderate storm risk alert",
                message="Automated estimate; not an official warning.",
                severity="moderate",
                disaster_type="storm",
                latitude=9.9,
                longitude=76.2,
            )

            first = create_alert(db, user, data)
            duplicate = create_alert(db, user, data)

            assert first is not None
            assert duplicate is None
            assert first.created_at is not None
            serialized = AlertRead.model_validate(first).model_dump(mode="json")
            assert serialized["created_at"].endswith("Z")
            assert serialized["status"] == "active"
            assert serialized["source"] == "DisasterGuard saved application estimate"
            assert [alert.id for alert in list_alerts(db, user)] == [first.id]
            assert len(db.scalars(select(Alert)).all()) == 1

            acknowledged = update_alert_status(
                db,
                user,
                first.id,
                AlertStatusUpdate(status="acknowledged"),
            )
            assert acknowledged.status == "acknowledged"
            assert acknowledged.acknowledged_at is not None
            assert acknowledged.updated_at >= acknowledged.created_at

            resolved = update_alert_status(
                db,
                user,
                first.id,
                AlertStatusUpdate(status="resolved"),
            )
            assert resolved.status == "resolved"
            assert resolved.resolved_at is not None

            with pytest.raises(HTTPException, match="Resolved alerts cannot be reopened") as reopened:
                update_alert_status(
                    db,
                    user,
                    first.id,
                    AlertStatusUpdate(status="acknowledged"),
                )
            assert reopened.value.status_code == 409
    finally:
        engine.dispose()


def test_user_created_alert_is_information_only_private_and_deduplicated(monkeypatch) -> None:
    monkeypatch.setenv("ALERT_DEDUPLICATION_SECONDS", "1800")
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    try:
        with Session(engine) as db:
            owner = User(name="Owner", email="owner@example.test", hashed_password="unused")
            other_user = User(name="Other", email="other@example.test", hashed_password="unused")
            db.add_all([owner, other_user])
            db.commit()
            db.refresh(owner)
            db.refresh(other_user)
            data = InformationalAlertCreate(
                title="Check local preparedness kit",
                message="User-authored planning note only.",
                latitude=-33.8688,
                longitude=151.2093,
            )

            alert = create_informational_alert(db, owner, data)
            duplicate = create_informational_alert(db, owner, data)

            assert alert is not None
            assert alert.severity == "low"
            assert alert.disaster_type == "information"
            assert alert.source == "User-created informational update"
            assert alert.status == "active"
            assert duplicate is None
            assert [item.id for item in list_alerts(db, owner)] == [alert.id]
            assert list_alerts(db, other_user) == []

            with pytest.raises(HTTPException) as foreign_update:
                update_alert_status(
                    db,
                    other_user,
                    alert.id,
                    AlertStatusUpdate(status="acknowledged"),
                )
            assert foreign_update.value.status_code == 404
    finally:
        engine.dispose()


def test_informational_alert_rejects_warning_fields_and_partial_coordinates() -> None:
    from pydantic import ValidationError

    with pytest.raises(ValidationError):
        InformationalAlertCreate(
            title="Claimed warning",
            message="Not accepted as an informational record",
            severity="critical",
        )
    with pytest.raises(ValidationError, match="both latitude and longitude"):
        InformationalAlertCreate(
            title="Coordinate note",
            message="Incomplete coordinates",
            latitude=10,
        )
