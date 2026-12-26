from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import threading

import numpy as np
import pytest
import rasterio
from rasterio.io import MemoryFile
from rasterio.transform import from_origin
from shapely.geometry import shape

from app.services import satellite_observation_service as service
from app.services.copernicus_service import CopernicusAPIError, CopernicusSceneMismatchError
from app.services.provider_cache import CallBudget


@pytest.fixture(autouse=True)
def clear_observation_cache():
    service.clear_satellite_observation_cache()
    service.call_budget.reset()
    yield
    service.clear_satellite_observation_cache()


def geotiff_bytes(
    *,
    crs="EPSG:4326",
    count=2,
    dtype="float32",
    width=256,
    height=256,
    nodata=-9999,
    values=None,
    transform=None,
):
    transform = transform or from_origin(-0.01, 0.01, 0.02 / width, 0.02 / height)
    effective_nodata = nodata if dtype == "float32" else None
    with MemoryFile() as memory_file:
        with memory_file.open(
            driver="GTiff",
            width=width,
            height=height,
            count=count,
            dtype=dtype,
            crs=crs,
            transform=transform,
            nodata=effective_nodata,
        ) as dataset:
            for band in range(1, count + 1):
                if values is None:
                    data = np.ones((height, width), dtype=dtype)
                    data[:, : width // 2] = 0.01
                    if effective_nodata is not None:
                        data[0, 0] = effective_nodata
                else:
                    data = np.asarray(values[band - 1], dtype=dtype)
                dataset.write(data, band)
        return memory_file.read()


def valid_scene(latitude=0.0, longitude=0.0, *, acquired_at=None, scene_id="S1-test"):
    acquired_at = acquired_at or datetime.now(timezone.utc) - timedelta(hours=2)
    return {
        "id": scene_id,
        "collection": "sentinel-1-grd",
        "acquisition_time": acquired_at.isoformat().replace("+00:00", "Z"),
        "platform": "sentinel-1a",
        "instruments": ["c-sar"],
        "instrument_mode": "IW",
        "polarizations": ["VV", "VH"],
        "orbit_state": "ascending",
        "relative_orbit": 1,
        "bbox": [-1, -1, 1, 1],
        "geometry": {
            "type": "Polygon",
            "coordinates": [[
                [longitude - 1, latitude - 1],
                [longitude + 1, latitude - 1],
                [longitude + 1, latitude + 1],
                [longitude - 1, latitude + 1],
                [longitude - 1, latitude - 1],
            ]],
        },
    }


def test_coordinate_validation_rejects_invalid_ranges_nonfinite_and_booleans():
    for latitude, longitude in ((91, 0), (0, 181), (float("nan"), 0), (0, float("inf")), (True, 0)):
        with pytest.raises(ValueError):
            service.get_current_satellite_observation(latitude, longitude)


def test_candidate_selection_requires_supported_collection_footprint_and_valid_acquisition():
    now = datetime.now(timezone.utc)
    features = [
        valid_scene(acquired_at=now - timedelta(days=1), scene_id="valid"),
        valid_scene(latitude=5, acquired_at=now - timedelta(days=1), scene_id="wrong-footprint"),
        {**valid_scene(acquired_at=now - timedelta(days=1)), "collection": "sentinel-2-l2a"},
        {**valid_scene(acquired_at=now - timedelta(days=1)), "acquisition_time": "not-a-date"},
        valid_scene(acquired_at=now + timedelta(days=2), scene_id="future"),
    ]
    selected = service._valid_scene_candidates(
        features,
        latitude=0,
        longitude=0,
        start_time=now - timedelta(days=30),
        end_time=now,
    )
    assert [feature["id"] for feature, _ in selected] == ["valid"]
    no_vv = {**valid_scene(acquired_at=now - timedelta(days=1)), "polarizations": ["VH"]}
    assert service._valid_scene_candidates(
        [no_vv],
        latitude=0,
        longitude=0,
        start_time=now - timedelta(days=30),
        end_time=now,
    ) == []


def test_no_matching_scenes_returns_no_suitable_scene_without_claiming_no_flood(monkeypatch):
    monkeypatch.setattr(
        service.copernicus_service,
        "search_sentinel1",
        lambda **_: {"fetched_at": "2026-01-01T00:00:00Z", "features": []},
    )
    result = service.get_current_satellite_observation(0, 0)
    assert result["status"] == "NO_SUITABLE_SCENE"
    assert result["possible_inundation_geometry"] is None
    assert "does not establish" in result["method_limitations"][1]


def test_valid_geotiff_produces_aligned_unvalidated_candidate_geometry():
    processed = service._process_geotiff(geotiff_bytes(), latitude=0, longitude=0)
    assert processed["crs"] == "EPSG:4326"
    assert processed["raster"]["bands"] == ["VV", "VH"]
    assert processed["quality"]["no_data_vv_pixel_fraction"] > 0
    feature = processed["low_backscatter_candidate_geometry"]["features"][0]
    candidate = shape(feature["geometry"])
    assert candidate.is_valid
    assert candidate.bounds[0] >= -0.01
    assert candidate.bounds[2] <= 0
    assert feature["properties"]["classification"] == "LOW_BACKSCATTER_CANDIDATE_NOT_CONFIRMED_WATER"
    invalid_pixels = processed["invalid_vv_pixel_geometry"]["features"][0]
    invalid_geometry = shape(invalid_pixels["geometry"])
    assert invalid_geometry.is_valid
    assert invalid_geometry.bounds[0] == pytest.approx(-0.01)
    assert invalid_pixels["properties"]["classification"] == "INVALID_OR_MISSING_VV_PIXEL"


@pytest.mark.parametrize(
    "image_kind, message",
    [
        ("not_tiff", "could not be decoded"),
        ("crs", "CRS is missing or unsupported"),
        ("one_band", "two Float32 bands"),
        ("wrong_dtype", "two Float32 bands"),
        ("wrong_dimensions", "dimensions did not match"),
        ("all_nodata", "no valid positive linear-power pixels"),
    ],
)
def test_invalid_tiff_crs_bands_dimensions_and_all_nodata_are_rejected(image_kind, message):
    images = {
        "not_tiff": b"not a TIFF",
        "crs": lambda: geotiff_bytes(crs="EPSG:3857"),
        "one_band": lambda: geotiff_bytes(count=1),
        "wrong_dtype": lambda: geotiff_bytes(dtype="uint16"),
        "wrong_dimensions": lambda: geotiff_bytes(width=64, height=64),
        "all_nodata": lambda: geotiff_bytes(values=[
            np.zeros((256, 256)), np.zeros((256, 256)),
        ]),
    }
    image = images[image_kind]
    if callable(image):
        image = image()
    with pytest.raises(service.SatelliteProcessingError, match=message):
        service._process_geotiff(image, latitude=0, longitude=0)


def test_uncovered_selected_coordinate_is_rejected():
    image = geotiff_bytes()
    with pytest.raises(service.SatelliteProcessingError, match="does not cover"):
        service._process_geotiff(image, latitude=0.1, longitude=0)


def test_successful_observation_records_scene_times_provenance_and_reference_limitation(monkeypatch):
    scene = valid_scene()
    monkeypatch.setattr(
        service.copernicus_service,
        "search_sentinel1",
        lambda **_: {"fetched_at": "2026-01-01T00:00:00Z", "features": [scene]},
    )
    image_calls = []

    def get_image(**kwargs):
        image_calls.append(kwargs)
        return geotiff_bytes(), {
            "acquisition_time": scene["acquisition_time"],
            "source_tile_count": 1,
            "source_tile_id": "provider-tile",
            "source_data_path": "sentinel-source-path",
            "catalog_item_id_match_status": "UNVERIFIABLE",
        }

    monkeypatch.setattr(service.copernicus_service, "get_sentinel1_scene_image", get_image)
    result = service.get_current_satellite_observation(0, 0)

    assert result["status"] == "AVAILABLE"
    assert result["scene"]["scene_id"] == "S1-test"
    assert result["scene"]["polarizations"] == ["VV", "VH"]
    assert result["scene"]["instruments"] == ["c-sar"]
    assert result["scene_footprint_geometry"]["properties"]["classification"] == "CATALOG_SCENE_FOOTPRINT"
    assert result["acquisition_time"] == scene["acquisition_time"]
    assert result["scene_match_status"] == "ACQUISITION_TIME_VERIFIED_FILTERS_REQUESTED_CATALOG_ITEM_ID_UNVERIFIED"
    assert result["process_source_metadata"]["source_tile_id"] == "provider-tile"
    assert result["catalog_fetched_at"] == "2026-01-01T00:00:00Z"
    assert result["retrieval_time"] < result["processing_time"]
    assert result["possible_inundation_geometry"] is None
    assert result["permanent_water_reference"]["status"] == "UNAVAILABLE"
    assert "river, catchment, and gauge identities are unverified" in " ".join(result["method_limitations"]).lower()
    assert result["license_usage_status"] == "REVIEW_REQUIRED_FOR_INTENDED_DEPLOYMENT"
    assert image_calls[0]["acquisition_time"] == datetime.fromisoformat(scene["acquisition_time"].replace("Z", "+00:00"))
    assert image_calls[0]["catalog_item_id"] == scene["id"]
    assert image_calls[0]["instrument_mode"] == "IW"
    assert image_calls[0]["polarizations"] == ["VV", "VH"]
    assert image_calls[0]["orbit_state"] == "ascending"
    assert image_calls[0]["width"] == service.OBSERVATION_WIDTH
    assert image_calls[0]["height"] == service.OBSERVATION_HEIGHT
    assert image_calls[0]["bbox"] == [-0.01, -0.01, 0.01, 0.01]


def test_process_scene_mismatch_is_rejected_without_available_observation(monkeypatch):
    scene = valid_scene()
    monkeypatch.setattr(
        service.copernicus_service,
        "search_sentinel1",
        lambda **_: {"fetched_at": "2026-01-01T00:00:00Z", "features": [scene]},
    )
    monkeypatch.setattr(
        service.copernicus_service,
        "get_sentinel1_scene_image",
        lambda **_: (_ for _ in ()).throw(
            CopernicusSceneMismatchError("Copernicus Process output acquisition time did not match the selected Catalog scene.")
        ),
    )
    with pytest.raises(CopernicusSceneMismatchError, match="did not match"):
        service.get_current_satellite_observation(0, 0)


def test_process_raster_spatial_extent_must_match_requested_area(monkeypatch):
    scene = valid_scene()
    monkeypatch.setattr(
        service.copernicus_service,
        "search_sentinel1",
        lambda **_: {"fetched_at": "2026-01-01T00:00:00Z", "features": [scene]},
    )
    shifted_image = geotiff_bytes(transform=from_origin(-0.009, 0.01, 0.02 / 256, 0.02 / 256))
    monkeypatch.setattr(
        service.copernicus_service,
        "get_sentinel1_scene_image",
        lambda **_: (shifted_image, {"acquisition_time": scene["acquisition_time"], "source_tile_count": 1}),
    )

    with pytest.raises(service.SatelliteProcessingError, match="spatial bounds did not match"):
        service.get_current_satellite_observation(0, 0)


def test_exact_coordinates_and_lookback_parameters_do_not_share_cached_responses(monkeypatch):
    calls = []

    def fake_fetch(**kwargs):
        calls.append(kwargs)
        return {"status": "NO_SUITABLE_SCENE", "selected_coordinates": {
            "latitude": kwargs["latitude"], "longitude": kwargs["longitude"],
        }}

    monkeypatch.setattr(service, "_fetch_observation", fake_fetch)
    first = service.get_current_satellite_observation(12.12341, 77.12341, lookback_days=20)
    nearby = service.get_current_satellite_observation(12.12349, 77.12349, lookback_days=20)
    different_horizon = service.get_current_satellite_observation(12.12341, 77.12341, lookback_days=21)
    assert len(calls) == 3
    assert first["cache_status"] == "MISS"
    assert nearby["selected_coordinates"]["latitude"] != first["selected_coordinates"]["latitude"]
    assert different_horizon["cache_status"] == "MISS"


def test_concurrent_identical_requests_are_coalesced(monkeypatch):
    started = threading.Event()
    follower_waiting = threading.Event()
    release = threading.Event()
    calls = []
    future_type = service.Future

    class ObservableFuture(future_type):
        def result(self, *args, **kwargs):
            follower_waiting.set()
            return super().result(*args, **kwargs)

    def slow_fetch(**kwargs):
        calls.append(kwargs)
        started.set()
        assert release.wait(timeout=5)
        return {"status": "NO_SUITABLE_SCENE", "selected_coordinates": {
            "latitude": kwargs["latitude"], "longitude": kwargs["longitude"],
        }}

    monkeypatch.setattr(service, "_fetch_observation", slow_fetch)
    monkeypatch.setattr(service, "Future", ObservableFuture)
    with ThreadPoolExecutor(max_workers=2) as executor:
        owner = executor.submit(service.get_current_satellite_observation, 10, 20)
        assert started.wait(timeout=5)
        follower = executor.submit(service.get_current_satellite_observation, 10, 20)
        assert follower_waiting.wait(timeout=5)
        release.set()
        first, second = owner.result(timeout=5), follower.result(timeout=5)

    assert len(calls) == 1
    assert {first["cache_status"], second["cache_status"]} == {"MISS", "COALESCED"}


def test_failed_inflight_request_is_removed_and_a_later_request_can_succeed(monkeypatch):
    calls = []

    def fail_once(**kwargs):
        calls.append(kwargs)
        if len(calls) == 1:
            raise CopernicusAPIError("temporary upstream failure")
        return {"status": "NO_SUITABLE_SCENE"}

    monkeypatch.setattr(service, "_fetch_observation", fail_once)
    with pytest.raises(CopernicusAPIError):
        service.get_current_satellite_observation(1, 2)
    assert not service._inflight
    assert service.get_current_satellite_observation(1, 2)["status"] == "NO_SUITABLE_SCENE"
    assert len(calls) == 2


def test_process_local_user_budget_limits_unique_requests_but_not_cache_hits(monkeypatch):
    monkeypatch.setattr(service, "call_budget", CallBudget(limit=10, window_seconds=3600, user_limit=1))
    monkeypatch.setattr(service, "_fetch_observation", lambda **_: {"status": "NO_SUITABLE_SCENE"})
    service.get_current_satellite_observation(1, 2, user_id=7)
    assert service.get_current_satellite_observation(1, 2, user_id=7)["cache_status"] == "HIT"
    with pytest.raises(service.SatelliteObservationRateLimitError) as raised:
        service.get_current_satellite_observation(1, 3, user_id=7)
    assert raised.value.retry_after_seconds > 0
    assert not service._inflight
