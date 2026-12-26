from fastapi import APIRouter, Depends, HTTPException, Query

from app.models.user import User
from app.services.river_discharge_service import (
    DEFAULT_FORECAST_DAYS,
    MAX_FORECAST_DAYS,
    RiverForecastRateLimitError,
    RiverForecastResponseError,
    RiverForecastTimeoutError,
    RiverForecastUnavailableError,
    fetch_river_forecast,
)
from app.utils.authentication import get_current_user

router = APIRouter(prefix="/river-forecast", tags=["river discharge forecast"])


@router.get(
    "",
    summary="GloFAS river discharge forecast for a coordinate",
    description=(
        "Relays the GloFAS model forecast through Open-Meteo. It is separate from the flood ML "
        "endpoint, which remains NOT_READY, and is not a flood probability or warning."
    ),
)
def get_river_forecast(
    latitude: float = Query(..., ge=-90, le=90),
    longitude: float = Query(..., ge=-180, le=180),
    forecast_days: int = Query(DEFAULT_FORECAST_DAYS, ge=1, le=MAX_FORECAST_DAYS),
    user: User = Depends(get_current_user),
):
    try:
        return fetch_river_forecast(latitude, longitude, forecast_days, user_id=user.id)
    except ValueError as error:
        raise HTTPException(status_code=422, detail=str(error)) from error
    except RiverForecastRateLimitError as error:
        raise HTTPException(
            status_code=503,
            detail=str(error),
            headers={"Retry-After": str(error.retry_after_seconds)},
        ) from error
    except RiverForecastTimeoutError as error:
        raise HTTPException(status_code=504, detail=str(error)) from error
    except RiverForecastUnavailableError as error:
        raise HTTPException(status_code=503, detail=str(error)) from error
    except RiverForecastResponseError as error:
        raise HTTPException(status_code=502, detail="The river forecast response was invalid.") from error
