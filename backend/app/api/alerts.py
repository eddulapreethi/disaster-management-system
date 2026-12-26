from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy.orm import Session

from app.database.database import get_db
from app.models.user import User
from app.schemas.alert import AlertRead, AlertStatusUpdate, InformationalAlertCreate
from app.services.alert_service import (
    create_informational_alert,
    list_alerts,
    update_alert_status,
)
from app.services.global_alert_feed import fetch_global_alert_feed
from app.services.provider_cache import AsyncFeedCache
from app.utils.authentication import get_current_user

router = APIRouter(prefix="/alerts", tags=["alerts"])
# Callers in this process share a fetch; other workers have independent caches.
global_feed_cache = AsyncFeedCache(ttl_seconds=240, degraded_ttl_seconds=60)


@router.get(
    "/global",
    summary="Read global provider event feeds",
    description=(
        "Returns GDACS public notifications and USGS past-day catalog events. "
        "These records are informational provider data, not local authority warnings."
    ),
)
async def get_global_alerts(
    _user: User = Depends(get_current_user),
):
    return await global_feed_cache.get(fetch_global_alert_feed)


@router.post("/informational", response_model=AlertRead, status_code=status.HTTP_201_CREATED)
def post_informational_alert(
    data: InformationalAlertCreate,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    alert = create_informational_alert(db, user, data)
    if alert is None:
        raise HTTPException(
            status_code=409,
            detail="An identical informational update was created recently.",
        )
    return alert


@router.get("", response_model=list[AlertRead])
def get_alerts(
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return list_alerts(db, user)


@router.patch("/{alert_id}", response_model=AlertRead)
def patch_alert_status(
    alert_id: int,
    data: AlertStatusUpdate,
    db: Session = Depends(get_db),
    user: User = Depends(get_current_user),
):
    return update_alert_status(db, user, alert_id, data)
