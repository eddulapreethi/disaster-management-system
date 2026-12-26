import { useEffect, useRef, useState } from 'react'
import { CircleMarker, GeoJSON, MapContainer, TileLayer } from 'react-leaflet'
import Loading from './Loading'
import { createSatelliteRequestSequence, fetchSentinel1Observation } from '../services/satelliteService'
import { satelliteObservationPresentation } from '../services/satelliteObservationPresentation'

const NOOP = () => {}

function formatTimestamp(value) {
  if (!value) return 'Unavailable'
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? 'Invalid provider timestamp' : parsed.toLocaleString()
}

function formatCoordinate(value) {
  return Number.isFinite(value) ? value.toFixed(6) : 'Unavailable'
}

export default function SatelliteObservationCard({ location, onEvidenceChange = NOOP }) {
  const [observation, setObservation] = useState(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const requestSequence = useRef(null)
  const observationRef = useRef(null)
  const previousLocationKey = useRef(null)
  if (!requestSequence.current) requestSequence.current = createSatelliteRequestSequence()
  const latitude = location?.latitude
  const longitude = location?.longitude
  const locationKey = latitude == null || longitude == null ? null : `${latitude}:${longitude}`

  useEffect(() => {
    const requestId = requestSequence.current.next()
    const controller = new AbortController()
    if (latitude == null || longitude == null) {
      previousLocationKey.current = null
      observationRef.current = null
      setObservation(null)
      setError('')
      setLoading(false)
      onEvidenceChange({ status: 'NOT_REQUESTED', data: null, selected_coordinates: null })
      return () => {
        controller.abort()
        requestSequence.current.invalidate(requestId)
      }
    }

    if (previousLocationKey.current !== locationKey) {
      previousLocationKey.current = locationKey
      observationRef.current = null
      setObservation(null)
      setError('')
      onEvidenceChange({
        status: 'LOADING',
        data: null,
        selected_coordinates: { latitude, longitude },
      })
    } else if (!observationRef.current) {
      onEvidenceChange({
        status: 'LOADING',
        data: null,
        selected_coordinates: { latitude, longitude },
      })
    }
    setLoading(true)
    setError('')
    fetchSentinel1Observation({ latitude, longitude }, { signal: controller.signal })
      .then(result => {
        if (!controller.signal.aborted && requestSequence.current.isCurrent(requestId)) {
          observationRef.current = result
          setObservation(result)
          onEvidenceChange({
            status: result.status,
            data: result,
            selected_coordinates: result.selected_coordinates,
          })
        }
      })
      .catch(requestError => {
        if (!controller.signal.aborted && requestSequence.current.isCurrent(requestId)) {
          const retained = observationRef.current
          setError(requestError.message || 'Sentinel-1 observation is unavailable.')
          onEvidenceChange({
            status: retained ? 'STALE' : [429, 503].includes(requestError.status) ? 'UNAVAILABLE' : 'ERROR',
            data: retained,
            selected_coordinates: { latitude, longitude },
            error: requestError.message || 'Sentinel-1 observation is unavailable.',
          })
        }
      })
      .finally(() => {
        if (!controller.signal.aborted && requestSequence.current.isCurrent(requestId)) setLoading(false)
      })
    return () => {
      controller.abort()
      requestSequence.current.invalidate(requestId)
    }
  }, [latitude, longitude, locationKey, refreshVersion, onEvidenceChange])

  if (!location) {
    return (
      <section className="card" aria-label="Sentinel-1 satellite observation">
        <div className="sectitle">Current satellite observation (Sentinel-1)</div>
        <p className="explain">Select a location to search for recent Sentinel-1 scenes.</p>
      </section>
    )
  }

  const presentation = satelliteObservationPresentation(observation, { loading, error })

  return (
    <section className="card" aria-label="Sentinel-1 satellite observation">
      <div className="sectitle">Current satellite observation (Sentinel-1)</div>
      <p className="explain">
        Selected coordinates: {formatCoordinate(latitude)}, {formatCoordinate(longitude)}.
        {' '}Searching Copernicus Sentinel-1 GRD scenes from the last 30 days.
      </p>
      {loading && <Loading label={presentation.loadingLabel} />}
      {presentation.unavailableLabel && <p className="error" role="alert">{presentation.unavailableLabel}</p>}
      {observation && (
        <>
          <div className="kv">
            <span>Observation status</span>
            <span className={`pill ${presentation.status === 'AVAILABLE' ? 'low' : 'med'}`}>{presentation.statusLabel}</span>
          </div>
          {presentation.cacheLabel && <p className="pill med" role="status">{presentation.cacheLabel}</p>}
          {presentation.staleLabel && <p className="error" role="status">{presentation.staleLabel}</p>}
          {observation.status === 'NO_SUITABLE_SCENE' && (
            <p className="explain" role="status">No suitable scene was found for this search window. This does not establish that flooding is absent.</p>
          )}
          {observation.scene && (
            <>
              <div className="formgrid">
                <div className="kv"><span>Selected scene</span><span>{observation.scene.scene_id}</span></div>
                <div className="kv"><span>Acquired</span><span>{formatTimestamp(observation.acquisition_time)}</span></div>
                <div className="kv"><span>Catalog fetched</span><span>{formatTimestamp(observation.catalog_fetched_at)}</span></div>
                <div className="kv"><span>Image retrieved</span><span>{formatTimestamp(observation.retrieval_time)}</span></div>
                <div className="kv"><span>Processing completed</span><span>{formatTimestamp(observation.processing_time)}</span></div>
                <div className="kv"><span>Processing status</span><span>{observation.processing_status}</span></div>
                <div className="kv"><span>Platform / instrument / mode</span><span>{observation.scene.platform || 'Unavailable'} / {observation.scene.instruments?.join(', ') || 'Unavailable'} / {observation.scene.instrument_mode || 'Unavailable'}</span></div>
                <div className="kv"><span>Polarizations / orbit</span><span>{observation.scene.polarizations?.join(', ') || 'Unavailable'} / {observation.scene.orbit_state || 'Unavailable'}</span></div>
                <div className="kv"><span>Relative orbit</span><span>{observation.scene.relative_orbit ?? 'Unavailable'}</span></div>
                <div className="kv"><span>Process acquisition check</span><span>{observation.process_source_metadata?.acquisition_time || 'Unavailable'} · {observation.scene_match_status || 'Unverified'}</span></div>
                <div className="kv"><span>Catalog item pinning</span><span>Not supported by the documented Process request; time, mode, polarization, and orbit filters applied.</span></div>
                <div className="kv"><span>Catalog footprint status</span><span>{observation.scene_footprint_status || 'Unavailable'}</span></div>
                <div className="kv"><span>Source CRS / dimensions</span><span>{observation.crs || observation.raster?.crs || 'Unavailable'} / {observation.raster?.width}×{observation.raster?.height}</span></div>
                <div className="kv"><span>Approximate pixel resolution</span><span>{observation.raster?.pixel_size_m_approx?.map(value => `${value.toFixed(1)} m`).join(' × ') || 'Unavailable'}</span></div>
                <div className="kv"><span>Spatial coverage bbox</span><span>{observation.spatial_coverage?.bbox?.map(value => value.toFixed(5)).join(', ') || 'Unavailable'}</span></div>
                <div className="kv"><span>Valid VV pixel fraction</span><span>{Number.isFinite(observation.quality?.valid_vv_pixel_fraction) ? `${(observation.quality.valid_vv_pixel_fraction * 100).toFixed(1)}%` : 'Unavailable'}</span></div>
                <div className="kv"><span>No-data VV pixel fraction</span><span>{Number.isFinite(observation.quality?.no_data_vv_pixel_fraction) ? `${(observation.quality.no_data_vv_pixel_fraction * 100).toFixed(1)}%` : 'Unavailable'}</span></div>
                <div className="kv"><span>Valid / no-data VH pixel fraction</span><span>{Number.isFinite(observation.quality?.valid_vh_pixel_fraction) ? `${(observation.quality.valid_vh_pixel_fraction * 100).toFixed(1)}% / ${(observation.quality.no_data_vh_pixel_fraction * 100).toFixed(1)}%` : 'Unavailable'}</span></div>
                <div className="kv"><span>Invalid VV pixels mapped</span><span>{observation.quality?.invalid_vv_pixel_geometry_status || 'Unavailable'}</span></div>
                <div className="kv"><span>GeoTIFF nodata metadata (VV / VH)</span><span>{observation.raster?.nodata_values?.map(value => value ?? 'Not declared').join(' / ') || 'Unavailable'}</span></div>
              </div>
              {observation.scenes.length > 1 && (
                <details>
                  <summary>Other usable scenes in the search window ({observation.scenes.length - 1})</summary>
                  {observation.scenes.slice(1).map(scene => (
                    <div className="kv" key={scene.scene_id}>
                      <span>{scene.scene_id}<small className="explain" style={{ display: 'block' }}>{formatTimestamp(scene.acquisition_time)}</small></span>
                      <span>{scene.platform || 'Platform unavailable'} · {scene.instrument_mode || 'Mode unavailable'}</span>
                    </div>
                  ))}
                </details>
              )}
              {(observation.scene_footprint_geometry
                || observation.low_backscatter_candidate_geometry
                || observation.invalid_vv_pixel_geometry) && (
                <>
                  <div className="detailbox">
                    <strong>Scene coverage and processing QA map</strong>
                    <p className="explain">The source VV/VH raster is used for processing but is not rendered as a color image on this map.</p>
                    <MapContainer
                      className="leaflet-map"
                      center={[latitude, longitude]}
                      zoom={12}
                      scrollWheelZoom={false}
                      style={{ height: '300px', width: '100%' }}
                    >
                      <TileLayer
                        attribution='&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors'
                        url="https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png"
                      />
                      {observation.scene_footprint_geometry && (
                        <GeoJSON
                          data={observation.scene_footprint_geometry}
                          style={{ color: '#b45309', fillColor: '#fbbf24', fillOpacity: 0.03, weight: 2, dashArray: '6 4' }}
                        />
                      )}
                      {observation.invalid_vv_pixel_geometry && (
                        <GeoJSON
                          data={observation.invalid_vv_pixel_geometry}
                          style={{ color: '#a21caf', fillColor: '#e879f9', fillOpacity: 0.65, weight: 1 }}
                        />
                      )}
                      {observation.low_backscatter_candidate_geometry && (
                        <GeoJSON
                          data={observation.low_backscatter_candidate_geometry}
                          style={{ color: '#15803d', fillColor: '#4ade80', fillOpacity: 0.45, weight: 2 }}
                        />
                      )}
                      <CircleMarker center={[latitude, longitude]} radius={6} pathOptions={{ color: '#1d4ed8' }} />
                    </MapContainer>
                    <div className="explain" aria-label="Satellite observation map legend">
                      <p>Blue marker: selected coordinate.</p>
                      <p>Amber dashed outline: Catalog scene footprint, not a pixel rendering.</p>
                      <p>Magenta areas: invalid or missing VV raster pixels.</p>
                      <p><strong>Experimental low-backscatter candidates — not confirmed water or flood extent.</strong></p>
                    </div>
                  </div>
                </>
              )}
            </>
          )}
          <div className="detailbox">
            <strong>Detection method and limitations</strong>
            <p className="explain">{observation.detection_method}</p>
            {observation.method_limitations.map((limitation, index) => (
              <p className="explain" key={`satellite-limitation-${index}`}>{limitation}</p>
            ))}
            <p className="explain">
              River, catchment, and gauge identities are unverified. No flood extent accuracy is claimed.
              Attribution: {observation.source_attribution}
              {' '}<a href={observation.source_terms_url} target="_blank" rel="noreferrer">Copernicus terms</a>.
              {' '}License/use eligibility: {observation.license_usage_status}.
            </p>
          </div>
        </>
      )}
      {!observation && !loading && !error && <p className="explain" role="status">Satellite observation has not been loaded.</p>}
      <button
        className="btn-outline"
        type="button"
        disabled={loading}
        onClick={() => setRefreshVersion(version => version + 1)}
      >
        {loading ? 'Checking satellite scenes…' : 'Refresh satellite observation'}
      </button>
      <p className="explain">Satellite water detection is a retrospective observation, not a future forecast. Cache and request coalescing are process-local, not shared across backend workers.</p>
    </section>
  )
}
