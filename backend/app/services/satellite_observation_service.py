from __future__ import annotations

from concurrent.futures import Future
from copy import deepcopy
from datetime import date, datetime, timedelta, timezone
import json
import logging
import math
import threading
from typing import Any

import numpy as np
import rasterio
from rasterio.features import shapes
from rasterio.io import MemoryFile
from rasterio.warp import transform_bounds
from shapely.errors import GEOSException
from shapely.geometry import Point, mapping, shape
from shapely.ops import unary_union

from app.services import copernicus_service
from app.services.copernicus_service import CopernicusAPIError
from app.services.provider_cache import CallBudget, TtlCache

logger = logging.getLogger(__name__)

OBSERVATION_METHOD = "sar-low-backscatter-otsu-v2"
OBSERVATION_WIDTH = 256
OBSERVATION_HEIGHT = 256
OBSERVATION_HALF_SIZE_DEGREES = 0.01
DEFAULT_LOOKBACK_DAYS = 30
MAX_LOOKBACK_DAYS = 90
MAX_CACHE_ITEMS = 32
MAX_INFLIGHT_REQUESTS = 8
CACHE_TTL_SECONDS = 30 * 60
OBSERVATION_BUDGET_PER_HOUR = 100
OBSERVATION_USER_BUDGET_PER_HOUR = 20
MAX_GEOMETRY_BYTES = 1_000_000
MAX_SCENE_FOOTPRINT_BYTES = 500_000

_cache_lock = threading.RLock()
_cache = TtlCache(ttl_seconds=CACHE_TTL_SECONDS, max_entries=MAX_CACHE_ITEMS)
call_budget = CallBudget(
    limit=OBSERVATION_BUDGET_PER_HOUR,
    window_seconds=60 * 60,
    user_limit=OBSERVATION_USER_BUDGET_PER_HOUR,
)
_inflight: dict[tuple[Any, ...], Future[dict[str, Any]]] = {}


class SatelliteProcessingError(RuntimeError):
    """A provider image could not be validated or safely screened."""


class SatelliteObservationBusyError(RuntimeError):
    """The process-local bound for unique satellite requests was reached."""


class SatelliteObservationRateLimitError(RuntimeError):
    def __init__(self, retry_after_seconds: int):
        super().__init__("The satellite observation request limit was reached. Try again later.")
        self.retry_after_seconds = retry_after_seconds


def _validate_coordinates(latitude: float, longitude: float) -> tuple[float, float]:
    if isinstance(latitude, bool) or isinstance(longitude, bool):
        raise ValueError("Latitude and longitude must be numeric coordinates.")
    try:
        latitude = float(latitude)
        longitude = float(longitude)
    except (TypeError, ValueError) as error:
        raise ValueError("Latitude and longitude must be numeric coordinates.") from error
    if not math.isfinite(latitude) or not -90 <= latitude <= 90:
        raise ValueError("Latitude must be between -90 and 90.")
    if not math.isfinite(longitude) or not -180 <= longitude <= 180:
        raise ValueError("Longitude must be between -180 and 180.")
    return latitude, longitude


def _point_bbox(latitude: float, longitude: float) -> list[float]:
    return [
        max(-180.0, longitude - OBSERVATION_HALF_SIZE_DEGREES),
        max(-90.0, latitude - OBSERVATION_HALF_SIZE_DEGREES),
        min(180.0, longitude + OBSERVATION_HALF_SIZE_DEGREES),
        min(90.0, latitude + OBSERVATION_HALF_SIZE_DEGREES),
    ]


def _parse_acquisition_time(value: Any) -> datetime | None:
    if not isinstance(value, str) or not value.strip():
        return None
    try:
        parsed = datetime.fromisoformat(value.strip().replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None or parsed.utcoffset() is None:
        return None
    return parsed.astimezone(timezone.utc)


def _has_vv_polarization(value: Any) -> bool:
    if isinstance(value, list):
        return any(
            isinstance(polarization, str)
            and "VV" in polarization.upper().replace("+", " ").replace("/", " ").split()
            for polarization in value
        )
    if isinstance(value, str):
        return "VV" in value.upper().replace("+", " ").replace("/", " ").replace(",", " ").split()
    return False


def _valid_scene_candidates(
    features: Any,
    *,
    latitude: float,
    longitude: float,
    start_time: datetime,
    end_time: datetime,
) -> list[tuple[dict[str, Any], datetime]]:
    if not isinstance(features, list):
        raise CopernicusAPIError("Copernicus Catalog returned an invalid Sentinel-1 feature list.")

    selected_point = Point(longitude, latitude)
    candidates: list[tuple[dict[str, Any], datetime]] = []
    for feature in features:
        if not isinstance(feature, dict):
            continue
        item_id = feature.get("id")
        collection = feature.get("collection")
        acquisition_time = _parse_acquisition_time(
            feature.get("acquisition_time") or feature.get("sensing_time")
        )
        if (
            not isinstance(item_id, str)
            or not item_id.strip()
            or collection != "sentinel-1-grd"
            or not _has_vv_polarization(feature.get("polarizations"))
            or acquisition_time is None
            or acquisition_time < start_time
            or acquisition_time > end_time
        ):
            continue
        geometry = feature.get("geometry")
        try:
            footprint = shape(geometry)
        except (GEOSException, TypeError, ValueError):
            continue
        if footprint.is_empty or not footprint.is_valid or not footprint.covers(selected_point):
            continue
        candidates.append((feature, acquisition_time))

    candidates.sort(key=lambda item: (item[1], str(item[0]["id"])), reverse=True)
    return candidates


def _scene_summary(feature: dict[str, Any], acquisition_time: datetime) -> dict[str, Any]:
    return {
        "scene_id": feature["id"],
        "collection": feature.get("collection"),
        "acquisition_time": acquisition_time.isoformat().replace("+00:00", "Z"),
        "platform": feature.get("platform"),
        "instruments": feature.get("instruments"),
        "instrument_mode": feature.get("instrument_mode"),
        "polarizations": feature.get("polarizations"),
        "orbit_state": feature.get("orbit_state"),
        "relative_orbit": feature.get("relative_orbit"),
        "bbox": feature.get("bbox"),
    }


def _mask_geometry(mask: np.ndarray, transform: Any, classification: str) -> tuple[dict[str, Any] | None, str]:
    polygons = [
        shape(geometry)
        for geometry, value in shapes(
            mask.astype(np.uint8),
            mask=mask,
            transform=transform,
            connectivity=8,
        )
        if value == 1
    ]
    if not polygons:
        return None, "NO_GEOMETRY"
    combined = unary_union(polygons)
    if combined.is_empty or not combined.is_valid:
        return None, "OMITTED_INVALID_GEOMETRY"
    serialized_geometry = mapping(combined)
    try:
        encoded = json.dumps(serialized_geometry, separators=(",", ":"), allow_nan=False)
    except (TypeError, ValueError):
        return None, "OMITTED_INVALID_GEOMETRY"
    if len(encoded) > MAX_GEOMETRY_BYTES:
        return None, "OMITTED_GEOMETRY_SIZE_LIMIT"
    return {
        "type": "FeatureCollection",
        "features": [{
            "type": "Feature",
            "geometry": serialized_geometry,
            "properties": {"classification": classification, "method": OBSERVATION_METHOD},
        }],
    }, "GEOMETRY_AVAILABLE"


def _scene_footprint(feature: dict[str, Any]) -> tuple[dict[str, Any] | None, str]:
    try:
        footprint = shape(feature.get("geometry"))
        if footprint.is_empty or not footprint.is_valid:
            return None, "OMITTED_INVALID_FOOTPRINT"
        geometry = mapping(footprint)
        encoded = json.dumps(geometry, separators=(",", ":"), allow_nan=False)
    except (GEOSException, TypeError, ValueError):
        return None, "OMITTED_INVALID_FOOTPRINT"
    if len(encoded) > MAX_SCENE_FOOTPRINT_BYTES:
        return None, "OMITTED_SIZE_LIMIT"
    return {
        "type": "Feature",
        "geometry": geometry,
        "properties": {"classification": "CATALOG_SCENE_FOOTPRINT"},
    }, "AVAILABLE"


def _otsu_threshold(values: np.ndarray) -> float | None:
    if values.size == 0:
        return None
    minimum = float(np.min(values))
    maximum = float(np.max(values))
    if not math.isfinite(minimum) or not math.isfinite(maximum) or minimum == maximum:
        return None
    histogram, edges = np.histogram(values, bins=256, range=(minimum, maximum))
    probabilities = histogram.astype(np.float64) / float(histogram.sum())
    centers = (edges[:-1] + edges[1:]) / 2
    cumulative_weight = np.cumsum(probabilities)
    cumulative_mean = np.cumsum(probabilities * centers)
    total_mean = cumulative_mean[-1]
    denominator = cumulative_weight * (1.0 - cumulative_weight)
    between_class_variance = np.zeros_like(denominator)
    valid = denominator > 0
    between_class_variance[valid] = (
        (total_mean * cumulative_weight[valid] - cumulative_mean[valid]) ** 2
        / denominator[valid]
    )
    if not np.isfinite(between_class_variance).any():
        return None
    return float(centers[int(np.argmax(between_class_variance))])


def _process_geotiff(
    image_bytes: bytes,
    *,
    latitude: float,
    longitude: float,
) -> dict[str, Any]:
    if not image_bytes or len(image_bytes) > 16 * 1024 * 1024:
        raise SatelliteProcessingError("Sentinel-1 image is empty or exceeds the configured size limit.")

    try:
        with MemoryFile(image_bytes) as memory_file:
            with memory_file.open() as dataset:
                if dataset.driver != "GTiff":
                    raise SatelliteProcessingError("Copernicus did not return a GeoTIFF.")
                if (dataset.width, dataset.height) != (OBSERVATION_WIDTH, OBSERVATION_HEIGHT):
                    raise SatelliteProcessingError("Sentinel-1 TIFF dimensions did not match the bounded request.")
                if dataset.count != 2 or tuple(dataset.dtypes) != ("float32", "float32"):
                    raise SatelliteProcessingError(
                        "Sentinel-1 TIFF must contain two Float32 bands in the requested VV/VH order."
                    )
                if dataset.crs is None or dataset.crs.to_epsg() != 4326:
                    raise SatelliteProcessingError(
                        "Sentinel-1 TIFF CRS is missing or unsupported; expected WGS 84 (EPSG:4326)."
                    )
                if not all(math.isfinite(value) for value in dataset.transform[:6]):
                    raise SatelliteProcessingError("Sentinel-1 TIFF geotransform is invalid.")
                determinant = dataset.transform.a * dataset.transform.e - dataset.transform.b * dataset.transform.d
                if not math.isfinite(determinant) or determinant == 0:
                    raise SatelliteProcessingError("Sentinel-1 TIFF pixel resolution is invalid.")

                try:
                    west, south, east, north = transform_bounds(
                        dataset.crs,
                        "EPSG:4326",
                        *dataset.bounds,
                        densify_pts=21,
                    )
                except (rasterio.errors.RasterioError, TypeError, ValueError) as error:
                    raise SatelliteProcessingError("Sentinel-1 TIFF spatial bounds could not be transformed.") from error
                if not all(math.isfinite(value) for value in (west, south, east, north)):
                    raise SatelliteProcessingError("Sentinel-1 TIFF has non-finite spatial bounds.")
                if not (-180 <= west < east <= 180 and -90 <= south < north <= 90):
                    raise SatelliteProcessingError("Sentinel-1 TIFF bounds fall outside WGS 84.")
                row, column = dataset.index(longitude, latitude)
                if not (0 <= row < dataset.height and 0 <= column < dataset.width):
                    raise SatelliteProcessingError(
                        "The returned Sentinel-1 raster does not cover the requested coordinate."
                    )

                vv = dataset.read(1, masked=True)
                vh = dataset.read(2, masked=True)
                vv_values = np.asarray(vv.data, dtype=np.float64)
                vh_values = np.asarray(vh.data, dtype=np.float64)
                vv_valid = ~np.ma.getmaskarray(vv) & np.isfinite(vv_values) & (vv_values > 0)
                vh_valid = ~np.ma.getmaskarray(vh) & np.isfinite(vh_values) & (vh_values > 0)
                valid_count = int(vv_valid.sum())
                pixel_count = int(dataset.width * dataset.height)
                if valid_count == 0:
                    raise SatelliteProcessingError("Sentinel-1 VV band contains no valid positive linear-power pixels.")

                vv_db = np.full(vv_values.shape, np.nan, dtype=np.float64)
                vv_db[vv_valid] = 10.0 * np.log10(vv_values[vv_valid])
                threshold = _otsu_threshold(vv_db[vv_valid])
                candidate_mask = vv_valid & (vv_db <= threshold) if threshold is not None else np.zeros_like(vv_valid)

                candidate_geometry = None
                geometry_status = "NO_SEPARABLE_LOW_BACKSCATTER_CLASS"
                candidate_pixel_count = int(candidate_mask.sum())
                if candidate_pixel_count:
                    candidate_geometry, geometry_status = _mask_geometry(
                        candidate_mask,
                        dataset.transform,
                        "LOW_BACKSCATTER_CANDIDATE_NOT_CONFIRMED_WATER",
                    )
                    if geometry_status == "GEOMETRY_AVAILABLE":
                        geometry_status = "CANDIDATE_GEOMETRY_AVAILABLE"

                invalid_vv_mask = ~vv_valid
                invalid_vv_count = int(invalid_vv_mask.sum())
                invalid_vv_geometry = None
                invalid_vv_geometry_status = "NO_INVALID_VV_PIXELS"
                if invalid_vv_count:
                    invalid_vv_geometry, invalid_vv_geometry_status = _mask_geometry(
                        invalid_vv_mask,
                        dataset.transform,
                        "INVALID_OR_MISSING_VV_PIXEL",
                    )

                latitude_radians = math.radians(latitude)
                meters_per_degree_latitude = math.pi * 6_371_008.8 / 180.0
                meters_per_degree_longitude = meters_per_degree_latitude * abs(math.cos(latitude_radians))
                x_resolution_degrees = math.hypot(dataset.transform.a, dataset.transform.d)
                y_resolution_degrees = math.hypot(dataset.transform.b, dataset.transform.e)
                vv_min = float(np.min(vv_db[vv_valid]))
                vv_max = float(np.max(vv_db[vv_valid]))
                return {
                    "crs": "EPSG:4326",
                    "spatial_coverage": {
                        "crs": "OGC:CRS84",
                        "bbox": [west, south, east, north],
                        "requested_coordinate_covered": True,
                    },
                    "raster": {
                        "width": dataset.width,
                        "height": dataset.height,
                        "bands": ["VV", "VH"],
                        "dtype": list(dataset.dtypes),
                        "nodata_values": [
                            value if value is not None and math.isfinite(value) else None
                            for value in dataset.nodatavals
                        ],
                        "pixel_size_degrees": [x_resolution_degrees, y_resolution_degrees],
                        "pixel_size_m_approx": [
                            x_resolution_degrees * meters_per_degree_longitude,
                            y_resolution_degrees * meters_per_degree_latitude,
                        ],
                    },
                    "quality": {
                        "raster_valid": True,
                        "valid_vv_pixel_count": valid_count,
                        "valid_vv_pixel_fraction": valid_count / pixel_count,
                        "no_data_vv_pixel_fraction": 1.0 - valid_count / pixel_count,
                        "valid_vh_pixel_fraction": int(vh_valid.sum()) / pixel_count,
                        "no_data_vh_pixel_fraction": 1.0 - int(vh_valid.sum()) / pixel_count,
                        "invalid_vv_pixel_count": invalid_vv_count,
                        "invalid_vv_pixel_geometry_status": invalid_vv_geometry_status,
                        "vv_backscatter_db_range": [vv_min, vv_max],
                        "scene_derived_otsu_threshold_db": threshold,
                        "candidate_pixel_count": candidate_pixel_count,
                        "candidate_pixel_fraction": candidate_pixel_count / pixel_count,
                        "candidate_geometry_status": geometry_status,
                    },
                    "low_backscatter_candidate_geometry": candidate_geometry,
                    "invalid_vv_pixel_geometry": invalid_vv_geometry,
                }
    except SatelliteProcessingError:
        raise
    except (
        GEOSException,
        rasterio.errors.RasterioError,
        OSError,
        ValueError,
        TypeError,
        OverflowError,
    ) as error:
        logger.warning("Sentinel-1 raster validation or processing failed (%s).", type(error).__name__)
        raise SatelliteProcessingError("Sentinel-1 TIFF could not be decoded or processed safely.") from None


def _no_scene_response(
    *,
    latitude: float,
    longitude: float,
    start_date: date,
    end_date: date,
    retrieved_at: str | None,
) -> dict[str, Any]:
    return {
        "status": "NO_SUITABLE_SCENE",
        "selected_coordinates": {"latitude": latitude, "longitude": longitude},
        "scenes": [],
        "scene": None,
        "acquisition_time": None,
        "retrieval_time": retrieved_at,
        "processing_time": None,
        "processing_status": "NOT_STARTED",
        "detection_method": OBSERVATION_METHOD,
        "low_backscatter_candidate_geometry": None,
        "possible_inundation_geometry": None,
        "spatial_coverage": None,
        "quality": None,
        "method_limitations": [
            "No usable Sentinel-1 scene footprint and acquisition time matched this coordinate and date range.",
            "No scene result does not establish that flooding is absent.",
        ],
        "source_attribution": "Copernicus Sentinel-1 via Copernicus Data Space Ecosystem.",
        "license_usage_status": "REVIEW_REQUIRED_FOR_INTENDED_DEPLOYMENT",
        "validation_status": "NOT_VALIDATED_AGAINST_REFERENCE_OBSERVATIONS",
        "requested_date_range_utc": {
            "start": start_date.isoformat(),
            "end": end_date.isoformat(),
        },
        "cache_status": "MISS",
    }


def _fetch_observation(
    *,
    latitude: float,
    longitude: float,
    lookback_days: int,
    start_date: date,
    end_date: date,
) -> dict[str, Any]:
    start_time = datetime.combine(start_date, datetime.min.time(), timezone.utc)
    end_time = datetime.combine(end_date, datetime.max.time(), timezone.utc)
    requested_bbox = _point_bbox(latitude, longitude)
    catalog_result = copernicus_service.search_sentinel1(
        start_date=start_date,
        end_date=end_date,
        latitude=latitude,
        longitude=longitude,
        limit=20,
    )
    catalog_fetched_at = catalog_result.get("fetched_at")
    candidates = _valid_scene_candidates(
        catalog_result.get("features"),
        latitude=latitude,
        longitude=longitude,
        start_time=start_time,
        end_time=end_time,
    )
    if not candidates:
        return _no_scene_response(
            latitude=latitude,
            longitude=longitude,
            start_date=start_date,
            end_date=end_date,
            retrieved_at=catalog_fetched_at if isinstance(catalog_fetched_at, str) else None,
        )

    selected_feature, acquisition_time = candidates[0]
    scene_features = [_scene_summary(feature, scene_time) for feature, scene_time in candidates]
    process_request_started_at = datetime.now(timezone.utc)
    image, process_scene = copernicus_service.get_sentinel1_scene_image(
        acquisition_time=acquisition_time,
        catalog_item_id=selected_feature["id"],
        instrument_mode=selected_feature.get("instrument_mode"),
        polarizations=selected_feature.get("polarizations"),
        orbit_state=selected_feature.get("orbit_state"),
        bbox=requested_bbox,
        width=OBSERVATION_WIDTH,
        height=OBSERVATION_HEIGHT,
    )
    retrieved_at = datetime.now(timezone.utc)
    processed = _process_geotiff(image, latitude=latitude, longitude=longitude)
    raster_bbox = processed["spatial_coverage"]["bbox"]
    raster_tolerance = max(processed["raster"]["pixel_size_degrees"]) * 1.5
    if any(
        abs(actual - requested) > raster_tolerance
        for actual, requested in zip(raster_bbox, requested_bbox)
    ):
        raise SatelliteProcessingError(
            "Sentinel-1 TIFF spatial bounds did not match the requested Process API area."
        )
    processing_finished_at = datetime.now(timezone.utc)

    limitations = [
        "River, catchment, and gauge identities are unverified.",
        "The displayed geometry is a scene-derived low-backscatter candidate, not a confirmed water or flood extent.",
        "A single SAR acquisition cannot distinguish floodwater from permanent water; no suitable permanent-water reference is configured.",
        "The per-scene Otsu histogram split assumes separable backscatter classes and has not been validated for this location or against reference observations.",
        "Radar shadow, smooth non-water surfaces, terrain effects, vegetation, and speckle can produce similar low-return pixels.",
        "No independent flood-extent accuracy or flood classification is claimed.",
        "The Process API does not expose a documented Catalog item-ID selector. Acquisition time, AOI, mode, polarization, and orbit direction are filtered, returned tile time is checked, and a recognizable returned dataPath product ID must match the Catalog item; item pinning remains unsupported and unrecognized dataPath values remain unverified.",
        "The application does not explicitly request speckle filtering or radiometric terrain correction; provider-side processing settings are not independently verified here.",
    ]
    scene_footprint_geometry, scene_footprint_status = _scene_footprint(selected_feature)
    return {
        "status": "AVAILABLE",
        "selected_coordinates": {"latitude": latitude, "longitude": longitude},
        "scenes": scene_features,
        "scene": scene_features[0],
        "scene_footprint_geometry": scene_footprint_geometry,
        "scene_footprint_status": scene_footprint_status,
        "acquisition_time": acquisition_time.isoformat().replace("+00:00", "Z"),
        "catalog_fetched_at": catalog_fetched_at,
        "retrieval_time": retrieved_at.isoformat().replace("+00:00", "Z"),
        "processing_time": processing_finished_at.isoformat().replace("+00:00", "Z"),
        "processing_status": "CANDIDATE_SCREENING_COMPLETE_NOT_FLOOD_VALIDATED",
        "detection_method": (
            "Per-scene Otsu split of Sentinel-1 VV linear-power backscatter converted to dB; "
            "low-return pixels are candidate surfaces only."
        ),
        "method_version": OBSERVATION_METHOD,
        "low_backscatter_candidate_geometry": processed["low_backscatter_candidate_geometry"],
        "invalid_vv_pixel_geometry": processed["invalid_vv_pixel_geometry"],
        "possible_inundation_geometry": None,
        "crs": processed["crs"],
        "permanent_water_reference": {
            "status": "UNAVAILABLE",
            "dataset": None,
            "details": "No reviewed, licensed permanent-water reference is configured.",
        },
        "spatial_coverage": processed["spatial_coverage"],
        "raster": processed["raster"],
        "quality": processed["quality"],
        "method_limitations": limitations,
        "scene_match_status": (
            "ACQUISITION_TIME_AND_CATALOG_ITEM_ID_PATH_MATCHED"
            if process_scene.get("catalog_item_id_match_status") == "MATCHED"
            else "ACQUISITION_TIME_VERIFIED_FILTERS_REQUESTED_CATALOG_ITEM_ID_UNVERIFIED"
        ),
        "process_source_metadata": process_scene,
        "source_attribution": (
            f"Contains modified Copernicus Sentinel-1 data from {acquisition_time.year}, "
            "processed by Copernicus Data Space Ecosystem."
        ),
        "source_terms_url": "https://dataspace.copernicus.eu/terms-and-conditions",
        "sentinel_data_legal_notice_url": (
            "https://sentinels.copernicus.eu/documents/247904/690755/Sentinel_Data_Legal_Notice"
        ),
        "license_usage_status": "REVIEW_REQUIRED_FOR_INTENDED_DEPLOYMENT",
        "validation_status": "NOT_VALIDATED_AGAINST_REFERENCE_OBSERVATIONS",
        "requested_date_range_utc": {
            "start": start_date.isoformat(),
            "end": end_date.isoformat(),
        },
        "process_request_started_at": process_request_started_at.isoformat().replace("+00:00", "Z"),
        "cache_status": "MISS",
    }


def _cache_key(
    latitude: float,
    longitude: float,
    lookback_days: int,
    start_date: date,
    end_date: date,
) -> tuple[Any, ...]:
    return (
        latitude.hex(),
        longitude.hex(),
        lookback_days,
        start_date.isoformat(),
        end_date.isoformat(),
        OBSERVATION_METHOD,
        OBSERVATION_WIDTH,
        OBSERVATION_HEIGHT,
    )


def get_current_satellite_observation(
    latitude: float,
    longitude: float,
    *,
    lookback_days: int = DEFAULT_LOOKBACK_DAYS,
    user_id: Any = None,
) -> dict[str, Any]:
    latitude, longitude = _validate_coordinates(latitude, longitude)
    if isinstance(lookback_days, bool) or not isinstance(lookback_days, int):
        raise ValueError("lookback_days must be an integer.")
    if not 1 <= lookback_days <= MAX_LOOKBACK_DAYS:
        raise ValueError(f"lookback_days must be between 1 and {MAX_LOOKBACK_DAYS}.")

    today = datetime.now(timezone.utc).date()
    start_date = today - timedelta(days=lookback_days)
    end_date = today
    key = _cache_key(latitude, longitude, lookback_days, start_date, end_date)
    owner = False
    with _cache_lock:
        cached = _cache.get(key)
        if cached is not None:
            result = deepcopy(cached)
            result["cache_status"] = "HIT"
            return result
        future = _inflight.get(key)
        if future is None:
            if len(_inflight) >= MAX_INFLIGHT_REQUESTS:
                raise SatelliteObservationBusyError("Satellite observation capacity is temporarily full.")
            future = Future()
            _inflight[key] = future
            owner = True

    if not owner:
        result = deepcopy(future.result(timeout=120))
        result["cache_status"] = "COALESCED"
        return result

    try:
        wait_seconds = call_budget.acquire(user_id)
        if wait_seconds:
            raise SatelliteObservationRateLimitError(wait_seconds)
        result = _fetch_observation(
            latitude=latitude,
            longitude=longitude,
            lookback_days=lookback_days,
            start_date=start_date,
            end_date=end_date,
        )
    except Exception as error:
        with _cache_lock:
            if _inflight.get(key) is future:
                _inflight.pop(key, None)
        future.set_exception(error)
        raise

    with _cache_lock:
        _cache.put(key, deepcopy(result))
        if _inflight.get(key) is future:
            _inflight.pop(key, None)
    future.set_result(result)
    result["cache_status"] = "MISS"
    return result


def clear_satellite_observation_cache() -> None:
    """Clear process-local observation cache; intended for isolated tests."""
    with _cache_lock:
        _cache.clear()
        _inflight.clear()
    call_budget.reset()
