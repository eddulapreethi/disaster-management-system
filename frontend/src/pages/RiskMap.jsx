import { useCallback, useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import RiskMapView from '../maps/RiskMap'
import { apiGet } from '../services/api'
import { fetchOnDemandWeather } from '../services/weatherService'
import { fetchEnvironmentalData } from '../services/environmentalDataService'
import { fetchPredictionReadiness } from '../services/predictionService'
import { locationFromCoordinates } from '../services/location'
import { riskBand } from '../services/stationData'
import LocationSearchField from '../components/LocationSearchField'
import LocationCoverage from '../components/LocationCoverage'
import SatelliteSceneCard from '../components/SatelliteSceneCard'
import {
  classifyLocationScope,
  fetchGlobalAlerts,
  filterGlobalAlertsByScope,
  haversineDistanceKm,
  POINT_EVENT_RADIUS_KM,
} from '../services/globalAlertService'
import {
  createRegionalAnalysisSnapshot,
} from '../services/regionalAnalysisService'

function providerErrorStatus(error) {
  if (error?.status === 504 || error?.name === 'TimeoutError') return 'TIMEOUT'
  if ([502, 503].includes(error?.status)) return 'UNAVAILABLE'
  return 'ERROR'
}

function formatTime(value) {
  if (!value) return 'Unavailable'
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? 'Unavailable' : parsed.toLocaleString()
}

function coordinatePair(latitude, longitude) {
  return Number.isFinite(latitude)
    && latitude >= -90
    && latitude <= 90
    && Number.isFinite(longitude)
    && longitude >= -180
    && longitude <= 180
}

function validGeometry(geometry) {
  const supportedTypes = new Set([
    'Point',
    'MultiPoint',
    'LineString',
    'MultiLineString',
    'Polygon',
    'MultiPolygon',
  ])
  if (!geometry || !supportedTypes.has(geometry.type)) return false

  function validPositions(value) {
    if (!Array.isArray(value) || value.length === 0) return false
    if (typeof value[0] === 'number' && typeof value[1] === 'number') {
      return coordinatePair(value[1], value[0])
    }
    return value.every(validPositions)
  }

  return validPositions(geometry.coordinates)
}

export default function RiskMapPage() {
  const [selectedLocation, setSelectedLocation] = useState(null)
  const selectedLocationKey = selectedLocation
    ? `${selectedLocation.latitude}:${selectedLocation.longitude}`
    : null
  const locationScope = useMemo(
    () => classifyLocationScope(selectedLocation),
    [
      selectedLocation?.feature_code,
      selectedLocation?.name,
      selectedLocation?.country,
      selectedLocation?.latitude,
      selectedLocation?.longitude,
    ],
  )
  const [points, setPoints] = useState([])
  const [selected, setSelected] = useState(null)
  const [selectedGlobalEvent, setSelectedGlobalEvent] = useState(null)
  const [savedPointsLoading, setSavedPointsLoading] = useState(true)
  const [savedPointsError, setSavedPointsError] = useState('')
  const [weatherState, setWeatherState] = useState({ status: 'NOT_SELECTED', loading: false })
  const [environmentalState, setEnvironmentalState] = useState({ status: 'NOT_SELECTED', loading: false })
  const [globalFeedState, setGlobalFeedState] = useState({
    status: 'LOADING',
    loading: true,
    data: null,
    error: '',
  })
  const [historicalAnalytics, setHistoricalAnalytics] = useState(null)
  const [historicalError, setHistoricalError] = useState('')
  const [predictionReadiness, setPredictionReadiness] = useState(null)
  const [predictionReadinessError, setPredictionReadinessError] = useState('')
  const [satelliteCatalogState, setSatelliteCatalogState] = useState(null)
  const [satelliteStatusState, setSatelliteStatusState] = useState(null)

  const pointContextAvailable = Boolean(
    selectedLocation && ['city', 'point'].includes(locationScope.type),
  )

  const handleMapLocationSelect = useCallback(({ latitude, longitude }) => {
    setSelectedLocation(locationFromCoordinates(latitude, longitude, 'Selected map point'))
    setSelected(null)
    setSelectedGlobalEvent(null)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    setSavedPointsLoading(true)
    setSavedPointsError('')
    apiGet('/gis/risk-points', { signal: controller.signal })
      .then(collection => {
        if (controller.signal.aborted) return
        const mapped = (collection.features || []).map(feature => {
          const [longitude, latitude] = feature.geometry.coordinates
          const properties = feature.properties || {}
          return {
            id: properties.prediction_id,
            name: properties.location_name || `Prediction ${properties.prediction_id}`,
            disasterType: properties.disaster_type,
            lat: latitude,
            lng: longitude,
            risk: properties.risk_score,
            verificationStatus: properties.verification_status,
            createdAt: properties.created_at,
          }
        })
        setPoints(mapped)
        setSelected(null)
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setSavedPointsError(error.message || 'Could not load saved risk locations.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setSavedPointsLoading(false)
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    if (!pointContextAvailable) {
      setWeatherState({
        locationKey: selectedLocationKey,
        status: selectedLocation ? 'UNSUPPORTED' : 'NOT_REQUESTED',
        loading: false,
        error: selectedLocation
          ? 'Current weather is a point-level provider estimate; this administrative area is not queried by its centroid.'
          : null,
      })
      return undefined
    }
    const controller = new AbortController()
    const locationKey = `${selectedLocation.latitude}:${selectedLocation.longitude}`
    setWeatherState({ locationKey, status: 'LOADING', loading: true })
    fetchOnDemandWeather(selectedLocation, { signal: controller.signal })
      .then(data => {
        if (!controller.signal.aborted) {
          setWeatherState({ locationKey, status: data.freshnessStatus, data, loading: false })
        }
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setWeatherState({
            locationKey,
            status: providerErrorStatus(error),
            error: error.message || 'Current weather could not be loaded.',
            loading: false,
          })
        }
      })
    return () => controller.abort()
  }, [selectedLocation?.latitude, selectedLocation?.longitude, pointContextAvailable])

  useEffect(() => {
    if (!pointContextAvailable) {
      setEnvironmentalState({
        locationKey: selectedLocationKey,
        status: selectedLocation ? 'UNSUPPORTED' : 'NOT_REQUESTED',
        loading: false,
        error: selectedLocation
          ? 'Stored hydrology queries use a 25 km point radius and cannot represent a country or administrative boundary.'
          : null,
      })
      return undefined
    }
    const controller = new AbortController()
    const locationKey = `${selectedLocation.latitude}:${selectedLocation.longitude}`
    setEnvironmentalState({ locationKey, status: 'LOADING', loading: true })
    fetchEnvironmentalData(selectedLocation, { signal: controller.signal })
      .then(data => {
        if (controller.signal.aborted) return
        const hydrologySource = data.sources.find(source => source.category === 'hydrological_observation')
        setEnvironmentalState({
          locationKey,
          status: hydrologySource?.status || 'UNAVAILABLE',
          data,
          loading: false,
        })
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setEnvironmentalState({
            locationKey,
            status: providerErrorStatus(error),
            error: error.message || 'Stored regional observations could not be queried.',
            loading: false,
          })
        }
      })
    return () => controller.abort()
  }, [selectedLocation?.latitude, selectedLocation?.longitude, pointContextAvailable])

  useEffect(() => {
    const controller = new AbortController()
    setGlobalFeedState({ status: 'LOADING', loading: true, data: null, error: '' })
    fetchGlobalAlerts({ signal: controller.signal })
      .then(data => {
        if (!controller.signal.aborted) {
          setGlobalFeedState({ status: data.status, loading: false, data, error: '' })
        }
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setGlobalFeedState({
            status: providerErrorStatus(error),
            loading: false,
            data: null,
            error: error.message || 'Global provider event feeds could not be loaded.',
          })
        }
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    apiGet('/historical-data/analytics', { timeoutMs: 30000, signal: controller.signal })
      .then(data => {
        if (!controller.signal.aborted) setHistoricalAnalytics(data)
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setHistoricalError(error.message || 'Historical dataset analytics could not be loaded.')
        }
      })
    fetchPredictionReadiness({ signal: controller.signal })
      .then(data => {
        if (!controller.signal.aborted) setPredictionReadiness(data)
      })
      .catch(error => {
        if (!controller.signal.aborted) {
          setPredictionReadinessError(error.message || 'Prediction readiness could not be loaded.')
        }
      })
    return () => controller.abort()
  }, [])

  useEffect(() => {
    setSatelliteCatalogState(current => (
      current?.locationKey === selectedLocationKey ? current : null
    ))
    setSatelliteStatusState(current => (
      current?.locationKey === selectedLocationKey ? current : null
    ))
  }, [selectedLocationKey])

  const handleSatelliteCatalog = useCallback(result => {
    setSatelliteCatalogState({ locationKey: selectedLocationKey, result })
  }, [selectedLocationKey])
  const handleSatelliteStatus = useCallback(result => {
    setSatelliteStatusState({ locationKey: selectedLocationKey, ...result })
  }, [selectedLocationKey])

  const weatherForLocation = weatherState.locationKey === selectedLocationKey
    ? weatherState
    : { status: selectedLocation ? 'LOADING' : 'NOT_SELECTED', loading: Boolean(selectedLocation) }
  const environmentalForLocation = environmentalState.locationKey === selectedLocationKey
    ? environmentalState
    : { status: selectedLocation ? 'LOADING' : 'NOT_SELECTED', loading: Boolean(selectedLocation) }
  const globalFeedRecords = globalFeedState.data?.records || []
  const scopedGlobalFeed = useMemo(
    () => filterGlobalAlertsByScope(globalFeedRecords, selectedLocation),
    [globalFeedRecords, selectedLocation?.feature_code, selectedLocation?.country, selectedLocation?.latitude, selectedLocation?.longitude],
  )
  const usgsProvider = globalFeedState.data?.providers?.find(provider => provider.provider === 'USGS ComCat')
  const scopedEarthquakes = scopedGlobalFeed.records.filter(event => event.source === 'USGS')
  const earthquakesForLocation = {
    locationKey: selectedLocationKey,
    status: selectedLocation && !['city', 'point'].includes(locationScope.type)
      ? 'UNSUPPORTED'
      : usgsProvider?.status || (globalFeedState.loading ? 'LOADING' : globalFeedState.status),
    loading: globalFeedState.loading,
    error: globalFeedState.error || usgsProvider?.message || null,
    data: {
      dataStatus: scopedEarthquakes.length ? 'AVAILABLE' : 'NO_MATCHING_EVENTS',
      retrievedAt: usgsProvider?.fetched_at ? new Date(usgsProvider.fetched_at) : null,
      events: scopedEarthquakes.map(event => ({
        id: event.source_record_id,
        title: event.title,
        place: event.location,
        latitude: event.latitude,
        longitude: event.longitude,
        magnitude: event.magnitude,
        eventTime: event.event_time ? new Date(event.event_time) : null,
        retrievalTime: event.fetched_at ? new Date(event.fetched_at) : null,
        sourceUrl: event.source_url,
        attribution: event.attribution,
      })),
    },
    bounds: null,
  }
  const satelliteCatalog = satelliteCatalogState?.locationKey === selectedLocationKey
    ? satelliteCatalogState.result
    : null
  const satelliteStatus = satelliteStatusState?.locationKey === selectedLocationKey
    ? satelliteStatusState
    : { status: 'NOT_CHECKED', error: null }

  const environmentalRecords = environmentalForLocation.data?.records || []
  const storedWeatherRecords = environmentalRecords.filter(record => record.category === 'weather_observation')
  const hydrologyRecords = environmentalRecords.filter(record => record.category === 'hydrological_observation')
  const storedWeatherStatus = environmentalForLocation.data?.sources
    ?.find(source => source.category === 'weather_observation')?.status
    || environmentalForLocation.status
  const satelliteFeatures = (satelliteCatalog?.features || [])
    .filter(feature => validGeometry(feature?.geometry))
    .map(feature => ({
      type: 'Feature',
      id: feature.id,
      geometry: feature.geometry,
      properties: {
        datetime: feature.acquisition_time || feature.sensing_time || null,
      },
    }))
  const scopedSavedPoints = !selectedLocation
    ? points
    : pointContextAvailable
      ? points.filter(point => haversineDistanceKm(
          selectedLocation,
          { latitude: point.lat, longitude: point.lng },
        ) <= POINT_EVENT_RADIUS_KM)
      : []
  const visibleGlobalEvents = scopedGlobalFeed.records
  useEffect(() => {
    if (selected && !scopedSavedPoints.some(point => point.id === selected.id)) {
      setSelected(null)
    }
    if (selectedGlobalEvent && !visibleGlobalEvents.some(event => event.id === selectedGlobalEvent.id)) {
      setSelectedGlobalEvent(null)
    }
  }, [selected, selectedGlobalEvent, scopedSavedPoints, visibleGlobalEvents])
  const globalFeedLayerStatus = selectedLocation && locationScope.type === 'administrative_area'
    ? 'UNSUPPORTED'
    : selectedLocation && locationScope.type === 'country'
      ? 'PARTIAL_SCOPE'
      : globalFeedState.status

  const regionalLayers = {
    global_alerts: {
      key: 'global_alerts',
      label: 'GDACS and USGS provider events',
      legendColor: '#fb923c',
      status: globalFeedLayerStatus,
      loading: globalFeedState.loading,
      available: visibleGlobalEvents.length > 0,
      observedAt: globalFeedState.data?.fetched_at || null,
      error: globalFeedState.error || null,
      attribution: 'GDACS current notifications and the USGS past-day earthquake catalog. Provider records are informational, not local authority warnings.',
      records: visibleGlobalEvents,
    },
    weather: {
      key: 'weather',
      label: 'Open-Meteo current point estimate',
      legendColor: '#60a5fa',
      status: weatherForLocation.status,
      loading: weatherForLocation.loading,
      available: Boolean(weatherForLocation.data && coordinatePair(weatherForLocation.data.latitude, weatherForLocation.data.longitude)),
      observedAt: weatherForLocation.data?.observationTime || null,
      error: weatherForLocation.error || null,
      attribution: 'Source: Open-Meteo current weather point API; model-derived provider estimate, not a local station reading.',
      record: weatherForLocation.data,
    },
    stored_weather: {
      key: 'stored_weather',
      label: 'Stored weather records',
      legendColor: '#93c5fd',
      status: storedWeatherStatus,
      loading: environmentalForLocation.loading,
      available: storedWeatherRecords.length > 0,
      observedAt: storedWeatherRecords[0]?.observation_time || null,
      error: environmentalForLocation.error || null,
      attribution: 'Source: stored Open-Meteo model-derived records within 25 km; freshness and provenance vary per record.',
      records: storedWeatherRecords,
    },
    hydrology: {
      key: 'hydrology',
      label: 'Stored hydrology observations',
      legendColor: '#2dd4bf',
      status: environmentalForLocation.status,
      loading: environmentalForLocation.loading,
      available: hydrologyRecords.some(record => coordinatePair(record.latitude, record.longitude)),
      observedAt: hydrologyRecords[0]?.observation_time || null,
      error: environmentalForLocation.error || null,
      attribution: 'Source: stored NWDP/NWIC CWC records within 25 km; station identity and measurement metadata may be unverified.',
      records: hydrologyRecords,
    },
    earthquakes: {
      key: 'earthquakes',
      label: 'USGS ComCat earthquake events',
      legendColor: '#f97316',
      status: earthquakesForLocation.status,
      loading: earthquakesForLocation.loading,
      available: Boolean(earthquakesForLocation.data?.events?.length),
      observedAt: earthquakesForLocation.data?.retrievedAt?.toISOString?.() || null,
      error: earthquakesForLocation.error || null,
      attribution: selectedLocation
        ? `Source: USGS ComCat past-day catalog; event coordinates within ${POINT_EVENT_RADIUS_KM} km of the selected point.`
        : 'Source: USGS ComCat past-day global earthquake feed; not a complete hazard inventory.',
      events: earthquakesForLocation.data?.events || [],
      bounds: null,
    },
    satellite: {
      key: 'satellite',
      label: 'Copernicus Catalog footprints',
      legendColor: '#a78bfa',
      status: satelliteStatus.status,
      loading: ['CHECKING', 'SEARCHING'].includes(satelliteStatus.status),
      available: satelliteFeatures.length > 0,
      observedAt: satelliteCatalog?.fetched_at || null,
      error: satelliteStatus.error,
      attribution: 'Source: Copernicus Data Space Sentinel-2 Catalog; footprint geometry shown only when supplied.',
      features: satelliteFeatures,
    },
    historical_events: {
      key: 'historical_events',
      label: 'Historical disaster event points',
      status: 'NOT_AVAILABLE',
      loading: false,
      available: false,
      attribution: 'EM-DAT integration provides country-level aggregates only; event-point records are not exposed.',
    },
  }

  const snapshot = createRegionalAnalysisSnapshot({
    location: selectedLocation,
    weatherState: weatherForLocation,
    environmentalState: environmentalForLocation,
    earthquakeState: earthquakesForLocation,
    historicalAnalytics,
    satelliteCatalog,
    satelliteStatus,
    predictionReadiness,
  })
  const nationalAggregate = snapshot.historical_event_aggregate
  const providerStatuses = globalFeedState.data?.providers || []
  const scopeDescription = selectedLocation
    ? scopedGlobalFeed.description
    : 'This starts as a global overview and is not tied to the dashboard location.'

  return (
    <div>
      <h2 className="title">Regional information map</h2>
      <p className="sub">
        Global map by default, with source-linked GDACS notifications and USGS earthquake catalog events. Search or click to scope the map; source coverage and geographic limits are shown explicitly. This page does not calculate flood risk.
      </p>

      <section className="card" aria-label="Regional location selection">
        <div className="sectitle">Map area · optional</div>
        <p className="explain">This map selection is local to this page. It does not inherit or change the dashboard, weather, or assistant location.</p>
        <LocationSearchField
          value={selectedLocation}
          onChange={setSelectedLocation}
          label="Search a country, city, or place, or enter coordinates"
          showMap={false}
        />
        <div className="formgrid" style={{ marginTop: '.8rem' }}>
          <div className="kv"><span>Place</span><span>{selectedLocation?.display_name || 'Global overview'}</span></div>
          <div className="kv"><span>Coordinates · OGC:CRS84</span><span>{selectedLocation ? `${selectedLocation.latitude.toFixed(5)}, ${selectedLocation.longitude.toFixed(5)}` : 'Unavailable'}</span></div>
          <div className="kv"><span>Geographic resolution</span><span>{locationScope.label}</span></div>
          <div className="kv"><span>Location identifier</span><span>{selectedLocation?.id ?? 'Coordinate selection; no provider ID'}</span></div>
        </div>
        <LocationCoverage location={selectedLocation} />
      </section>

      <section className="card" aria-label="Geographic data availability">
        <div className="sectitle">{selectedLocation ? `Available sources · ${locationScope.label}` : 'Global feed and geographic coverage'}</div>
        <p className="explain">{scopeDescription}</p>
        <div className="formgrid">
          {globalFeedState.loading && (
            <div className="kv" role="status"><span>GDACS and USGS feeds</span><span>LOADING</span></div>
          )}
          {providerStatuses.map(provider => {
            const supported = !selectedLocation
              || (locationScope.type === 'country' && provider.provider === 'GDACS')
              || (['city', 'point'].includes(locationScope.type))
            return (
              <div className="kv" key={provider.provider}>
                <span>{provider.provider}{provider.fetched_at ? ` · fetched ${formatTime(provider.fetched_at)}` : ''}</span>
                <span>{supported ? provider.status : 'UNSUPPORTED_AT_THIS_SCOPE'}</span>
              </div>
            )
          })}
          <div className="kv">
            <span>Current weather</span>
            <span>{selectedLocation ? (pointContextAvailable ? weatherForLocation.status : 'UNSUPPORTED_AT_THIS_SCOPE') : 'NOT_REQUESTED'}</span>
          </div>
          <div className="kv">
            <span>Stored hydrology</span>
            <span>{selectedLocation ? (pointContextAvailable ? environmentalForLocation.status : 'UNSUPPORTED_AT_THIS_SCOPE') : 'NOT_REQUESTED'}</span>
          </div>
          <div className="kv">
            <span>EM-DAT historical data</span>
            <span>{selectedLocation ? (nationalAggregate.event_count == null ? 'NO_EXACT_COUNTRY_MATCH' : 'COUNTRY_AGGREGATE_ONLY') : 'COUNTRY_AGGREGATES_ONLY'}</span>
          </div>
          <div className="kv"><span>Kochi reference GIS</span><span>KOCHI_STUDY_AREA_ONLY</span></div>
        </div>
        {globalFeedState.error && <p className="error" role="alert">{globalFeedState.status}: {globalFeedState.error}</p>}
        <p className="explain">
          GDACS country matching uses provider country names. USGS source records have no structured country boundary here. State/province selections require boundary geometry not available in this app; no centroid approximation is used.
        </p>
      </section>

      {savedPointsLoading && <div className="card" role="status">Loading saved legacy score markers…</div>}
      {savedPointsError && <div className="card error" role="alert">Saved legacy scores are unavailable: {savedPointsError}. Provider event feeds remain independent.</div>}
      <RiskMapView
        points={scopedSavedPoints}
        selected={selected}
        onSelect={setSelected}
        location={selectedLocation}
        onLocationSelect={handleMapLocationSelect}
        regionalLayers={regionalLayers}
        locationScope={locationScope}
        compactLayers
        onAlertSelect={setSelectedGlobalEvent}
      />

      {selectedGlobalEvent && (
        <section className="card" aria-label="Selected global provider event">
          <div className="sectitle">{selectedGlobalEvent.title}</div>
          <div className="kv"><span>Source / hazard</span><span>{selectedGlobalEvent.source} · {selectedGlobalEvent.hazard_type || 'event'}</span></div>
          <div className="kv"><span>Event location</span><span>{selectedGlobalEvent.location || selectedGlobalEvent.country || 'Unavailable'}</span></div>
          <div className="kv"><span>Source event time</span><span>{formatTime(selectedGlobalEvent.event_time)}</span></div>
          <div className="kv"><span>Source updated / fetched</span><span>{formatTime(selectedGlobalEvent.source_updated_at)} / {formatTime(selectedGlobalEvent.fetched_at)}</span></div>
          <div className="kv"><span>Source severity / alert level</span><span>{selectedGlobalEvent.source_severity || 'Not supplied'} / {selectedGlobalEvent.source_alert_level || 'Not supplied'}</span></div>
          <p className="explain">{selectedGlobalEvent.attribution}. This provider record is informational and is not presented as a local authority warning.</p>
          {selectedGlobalEvent.source_url && <a href={selectedGlobalEvent.source_url} target="_blank" rel="noreferrer">Open original provider record</a>}
        </section>
      )}

      <details className="card" aria-label="Regional environmental details">
        <summary>Selected-area environmental, historical, prediction and source details</summary>
        <section aria-label="Regional environmental analysis">
        <div className="sectitle">Regional observations and source status</div>
        {!selectedLocation && <p className="explain">Choose a point or city to request point-level weather and stored regional observations. The global USGS feed is shown separately above.</p>}
        <div className="formgrid">
          <div className="detailbox">
            <strong>Current weather · provider estimate</strong>
            <div className="kv"><span>Status</span><span>{weatherForLocation.status}</span></div>
            <div className="kv"><span>Source</span><span>Open-Meteo</span></div>
            <div className="kv"><span>Observation / fetch time</span><span>{formatTime(weatherForLocation.data?.observationTime)} / {formatTime(weatherForLocation.data?.fetchedAt)}</span></div>
            {weatherForLocation.data && (
              <>
                <div className="kv"><span>Temperature</span><span>{weatherForLocation.data.temperatureC ?? 'Unavailable'} {weatherForLocation.data.measurementUnits?.temperature_c || ''}</span></div>
                <div className="kv"><span>Precipitation</span><span>{weatherForLocation.data.precipitationMm ?? 'Unavailable'} {weatherForLocation.data.measurementUnits?.precipitation_mm || ''}</span></div>
                <div className="kv"><span>Wind speed</span><span>{weatherForLocation.data.windKmh ?? 'Unavailable'} {weatherForLocation.data.measurementUnits?.wind_speed_kmh || ''}</span></div>
                <div className="kv"><span>Provider grid coordinates</span><span>{weatherForLocation.data.latitude.toFixed(5)}, {weatherForLocation.data.longitude.toFixed(5)}</span></div>
                <div className="kv"><span>Data age</span><span>{weatherForLocation.data.observationAgeSeconds} seconds · {weatherForLocation.status}</span></div>
              </>
            )}
            {weatherForLocation.error && <p className="error" role="alert">{weatherForLocation.status}: {weatherForLocation.error}</p>}
            <p className="explain">Current model-derived estimate only; no forecast or local sensor reading is substituted.</p>
          </div>
          <div className="detailbox">
            <strong>Hydrology · stored regional records</strong>
            <div className="kv"><span>Status</span><span>{environmentalForLocation.status}</span></div>
            <div className="kv"><span>Query area</span><span>{pointContextAvailable ? '25 km around selected point' : 'Not queried; this geographic scope is unsupported'}</span></div>
            <div className="kv"><span>Matching observations</span><span>{hydrologyRecords.length}</span></div>
            {hydrologyRecords.slice(0, 5).map(record => (
              <div className="detailbox" key={`regional-hydrology-${record.record_id}`}>
                <div className="kv"><span>Station</span><span>{record.geographic_metadata?.name || 'Name unavailable'} · {record.geographic_metadata?.station_id_is_internal ? 'internal key' : 'source ID unverified'}</span></div>
                <div className="kv"><span>Observed / fetched</span><span>{formatTime(record.observation_time)} / {formatTime(record.fetched_at)}</span></div>
                <div className="kv"><span>Freshness / quality</span><span>{record.freshness_status} / {record.quality_status}</span></div>
                {Object.entries(record.values || {}).map(([name, value]) => (
                  <div className="kv" key={name}><span>{name}</span><span>{value == null ? 'Unavailable' : `${value} ${record.units?.[name] || ''}`}</span></div>
                ))}
              </div>
            ))}
            {environmentalForLocation.error && <p className="error" role="alert">{environmentalForLocation.status}: {environmentalForLocation.error}</p>}
            {!environmentalForLocation.loading && !environmentalForLocation.error && !hydrologyRecords.length && (
              <p className="explain">No matching stored station observation was returned. No alternate station or location is substituted.</p>
            )}
          </div>
          <div className="detailbox">
            <strong>USGS ComCat · past-day earthquake catalog</strong>
            <div className="kv"><span>Status</span><span>{earthquakesForLocation.status}</span></div>
            <div className="kv"><span>Event count</span><span>{earthquakesForLocation.data?.events?.length ?? 'Unavailable'}</span></div>
            <div className="kv"><span>Catalog retrieval time</span><span>{formatTime(earthquakesForLocation.data?.retrievedAt)}</span></div>
            <div className="kv"><span>Scope</span><span>
              {locationScope.type === 'country'
                ? 'USGS country boundary unavailable; country-filtered events are not shown'
                : locationScope.type === 'administrative_area'
                  ? 'USGS administrative boundary unavailable'
                  : selectedLocation
                    ? `Source event coordinates within ${POINT_EVENT_RADIUS_KM} km · past day`
                    : 'Global feed · past day'}
            </span></div>
            {earthquakesForLocation.error && <p className="error" role="alert">{earthquakesForLocation.status}: {earthquakesForLocation.error}</p>}
            {earthquakesForLocation.data?.dataStatus === 'NO_MATCHING_EVENTS' && (
              <p className="explain">No matching catalog events were returned; this does not prove that no earthquake occurred.</p>
            )}
            <p className="explain">Attribution: USGS ComCat. Event time is shown on map markers separately from catalog retrieval time.</p>
            <p className="explain">
              <Link to="/earthquake-events">Open the bounded USGS map-area view</Link> to query its rectangular map viewport.
            </p>
          </div>
          <div className="detailbox">
            <strong>Historical disaster information · EM-DAT extracts</strong>
            {historicalError && <p className="error" role="alert">{historicalError}</p>}
            {historicalAnalytics && (
              <>
                <div className="kv"><span>Dataset status</span><span>{historicalAnalytics.status}</span></div>
                <div className="kv"><span>Selected-country aggregate</span><span>{nationalAggregate.event_count == null ? 'No exact country-name match' : `${nationalAggregate.country}: ${nationalAggregate.event_count} reported events`}</span></div>
                <p className="explain">Country-level descriptive count from supplied extracts only, not a local event count, complete coverage, or live surveillance. The event-point map layer is unavailable.</p>
              </>
            )}
          </div>
          <div className="detailbox">
            <strong>Flood prediction readiness</strong>
            {predictionReadinessError && <p className="error" role="alert">{predictionReadinessError}</p>}
            {predictionReadiness && (
              <>
                <div className="kv"><span>Prediction</span><span>{predictionReadiness.prediction.status}</span></div>
                <div className="kv"><span>Model / features</span><span>{predictionReadiness.ml_model.status} / {predictionReadiness.features.status}</span></div>
                <p className="explain">{predictionReadiness.prediction.message}</p>
              </>
            )}
            <p className="explain">No flood probability, risk category, or alert is generated.</p>
          </div>
        </div>
      </section>
      </details>

      <details className="card">
        <summary>Copernicus satellite catalog and imagery</summary>
        {pointContextAvailable ? (
          <SatelliteSceneCard
            key={selectedLocation ? `${selectedLocation.latitude}:${selectedLocation.longitude}` : 'no-location'}
            location={selectedLocation}
            onCatalogResult={handleSatelliteCatalog}
            onCatalogStatus={handleSatelliteStatus}
          />
        ) : (
          <p className="explain">Choose a city or point to search the Copernicus catalog. This module does not treat an administrative-area centroid as an area of interest.</p>
        )}
      </details>

      {selected && (
        <section className="detailbox" aria-label="Selected saved legacy score">
          <h4>{selected.name}</h4>
          <div style={{ color: 'var(--ink2)', fontSize: '.8rem', marginBottom: '.5rem' }}>{selected.disasterType}</div>
          <div className="kv"><span>Legacy score (unverified)</span><span className={`pill ${riskBand(selected.risk) === 'medium' ? 'med' : riskBand(selected.risk)}`}>{selected.risk}/100</span></div>
          <div className="kv"><span>Coordinates</span><span>{selected.lat.toFixed(4)}, {selected.lng.toFixed(4)}</span></div>
          <div className="kv"><span>Prediction time</span><span>{formatTime(selected.createdAt)}</span></div>
          <p className="explain">Saved historical application record only; not a current hazard observation or validated prediction.</p>
        </section>
      )}

      <details className="detailbox">
        <summary>Regional data contract v{snapshot.contract_version} · not an ML feature pipeline</summary>
        <p className="explain">The snapshot keeps coordinates, source identifiers, measurement units, observation/fetch times, freshness, quality, provenance, and missing-data indicators explicit. Forecasts and historical events remain separate from observations.</p>
        <pre style={{ overflowX: 'auto', whiteSpace: 'pre-wrap' }}>{JSON.stringify(snapshot, null, 2)}</pre>
      </details>
    </div>
  )
}
