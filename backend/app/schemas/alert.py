from datetime import datetime

from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_serializer, field_validator, model_validator

from app.utils.utc_timestamps import utc_isoformat


class AlertCreate(BaseModel):
    title: str = Field(min_length=1, max_length=160)
    message: str = Field(min_length=1, max_length=4000)
    severity: str = Field(pattern="^(low|moderate|high|critical)$")
    disaster_type: str = Field(min_length=1, max_length=40)
    latitude: float | None = Field(default=None, ge=-90, le=90)
    longitude: float | None = Field(default=None, ge=-180, le=180)

    @field_validator("title", "message", "disaster_type")
    @classmethod
    def strip_required_text(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("Alert text cannot be blank.")
        return normalized


class InformationalAlertCreate(BaseModel):
    model_config = ConfigDict(extra="forbid")

    title: str = Field(min_length=1, max_length=160)
    message: str = Field(min_length=1, max_length=4000)
    latitude: float | None = Field(default=None, ge=-90, le=90, allow_inf_nan=False)
    longitude: float | None = Field(default=None, ge=-180, le=180, allow_inf_nan=False)

    @field_validator("title", "message")
    @classmethod
    def strip_required_text(cls, value: str) -> str:
        normalized = value.strip()
        if not normalized:
            raise ValueError("Alert text cannot be blank.")
        return normalized

    @model_validator(mode="after")
    def require_coordinate_pair(self) -> "InformationalAlertCreate":
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError("Provide both latitude and longitude, or neither.")
        return self


class AlertStatusUpdate(BaseModel):
    status: Literal["acknowledged", "resolved"]


class AlertRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    title: str
    message: str
    severity: str
    disaster_type: str
    latitude: float | None
    longitude: float | None
    source: str
    status: str
    created_at: datetime
    updated_at: datetime
    acknowledged_at: datetime | None
    resolved_at: datetime | None

    @field_serializer(
        "created_at",
        "updated_at",
        "acknowledged_at",
        "resolved_at",
        when_used="json",
    )
    def serialize_timestamp(self, value: datetime | None) -> str | None:
        return utc_isoformat(value)