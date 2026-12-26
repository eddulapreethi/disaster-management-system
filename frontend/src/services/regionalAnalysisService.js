const REGIONAL_EVENT_HALF_SPAN_DEGREES = 0.5

const WEATHER_MEASUREMENTS = [
  ['temperature_c', 'temperatureC'],
  ['humidity_percent', 'humidityPercent'],
  ['precipitation_mm', 'precipitationMm'],
  ['rain_mm', 'rainMm'],
  ['wind_speed_kmh', 'windKmh'],
  ['pressure_hpa', 'pressureHpa'],
]

export function regionalLayerControlState(layer, requestedVisibility) {
  const available = Boolean(layer?.available)
  const loading = Boolean(layer?.loading)
  return {
    checked: available && !loading && Boolean(requestedVisibility),
    disabled: !available || loading,
  }
}

function isCoordinate(value, minimum, maximum) {
  return typeof value === 'number' && Number.isFinite(value) && value >= minimum && value <= maximum
}

function wrapLongitude(value) {
  return ((value + 180) % 360 + 360) % 360 - 180
}

function roundedCoordinate(value) {
  return Number(value.toFixed(6))
}

export function buildRegionalEarthquakeBounds(location) {
  const latitude = location?.latitude
  const longitude = location?.longitude
  if (!isCoordinate(latitude, -90, 90) || !isCoordinate(longitude, -180, 180)) {
    throw new Error('Regional earthquake queries require valid WGS 84 coordinates.')
  }

  return {
    west: roundedCoordinate(wrapLongitude(longitude - REGIONAL_EVENT_HALF_SPAN_DEGREES)),
    south: roundedCoordinate(Math.max(-90, latitude - REGIONAL_EVENT_HALF_SPAN_DEGREES)),
    east: roundedCoordinate(wrapLongitude(longitude + REGIONAL_EVENT_HALF_SPAN_DEGREES)),
    north: roundedCoordinate(Math.min(90, latitude + REGIONAL_EVENT_HALF_SPAN_DEGREES)),
  }
}

function buildWeatherObservation(weatherState) {
  const reading = weatherState?.data
  if (!reading) {
    return {
      status: weatherState?.status || 'UNAVAILABLE',
      kind: 'provider_current_estimate',
      source: 'Open-Meteo',
      observation_time: null,
      fetched_at: null,
      measurements: [],
      missing_fields: WEATHER_MEASUREMENTS.map(([name]) => name),
      provenance: null,
    }
  }

  const measurements = WEATHER_MEASUREMENTS.map(([name, key]) => ({
    name,
    value: reading[key] ?? null,
    unit: reading.measurementUnits?.[name] ?? null,
  }))
  return {
    status: weatherState.status || reading.freshnessStatus || 'UNVERIFIED',
    kind: 'provider_current_estimate',
    record_type: 'observation',
    measurement_basis: 'model_derived',
    source: reading.provenance?.provider || reading.source || 'Open-Meteo',
    source_identifier: reading.canonicalRecord?.source?.source_record_id
      ?? reading.provenance?.source_record_id
      ?? null,
    coordinates: {
      latitude: reading.latitude,
      longitude: reading.longitude,
      requested_latitude: reading.requestedLatitude,
      requested_longitude: reading.requestedLongitude,
      coordinate_reference_system: 'OGC:CRS84',
    },
    observation_time: reading.observationTime || null,
    fetched_at: reading.fetchedAt || null,
    data_age_seconds: reading.observationAgeSeconds ?? null,
    quality_status: reading.canonicalRecord?.quality_status
      || reading.provenance?.quality_status
      || 'UNVERIFIED',
    measurements,
    missing_fields: measurements.filter(item => item.value == null).map(item => item.name),
    provenance: reading.canonicalRecord || reading.provenance || null,
  }
}

function buildHydrologyObservations(environmentalState) {
  const page = environmentalState?.data
  const source = page?.sources?.find(item => item.category === 'hydrological_observation')
  const records = (page?.records || [])
    .filter(record => record.category === 'hydrological_observation')
    .map(record => ({
      source: record.provider,
      source_identifier: record.source_record_id ?? null,
      station_identifier: record.geographic_metadata?.station_id ?? null,
      station_identifier_is_internal: record.geographic_metadata?.station_id_is_internal ?? null,
      station_name: record.geographic_metadata?.name ?? null,
      coordinates: {
        latitude: record.latitude,
        longitude: record.longitude,
        coordinate_reference_system: 'OGC:CRS84',
      },
      observation_time: record.observation_time || null,
      fetched_at: record.fetched_at || null,
      quality_status: record.quality_status,
      freshness_status: record.freshness_status,
      measurements: Object.entries(record.values || {}).map(([name, value]) => ({
        name,
        value: value ?? null,
        unit: record.units?.[name] ?? null,
      })),
      missing_fields: Object.entries(record.values || {})
        .filter(([, value]) => value == null)
        .map(([name]) => name),
      validation_findings: record.validation_findings || [],
      provenance: record.canonical_record || null,
    }))

  return {
    status: environmentalState?.status || source?.status || 'UNAVAILABLE',
    checked_at: page?.checked_at || null,
    query_radius_km: page?.filters?.radius_km ?? null,
    source: source?.provider || 'NWDP/NWIC CWC',
    source_details: source?.details || environmentalState?.error || 'No stored regional hydrology response is available.',
    records,
    missing_data: records.length
      ? []
      : ['No matching stored hydrological observation was returned; no substitute station or source is used.'],
  }
}

function findCountryAggregate(analytics, country) {
  if (!country || !Array.isArray(analytics?.summary?.events_by_country)) return null
  const matched = analytics.summary.events_by_country.find(item => (
    typeof item?.country === 'string'
    && item.country.trim().toLocaleLowerCase() === country.trim().toLocaleLowerCase()
    && Number.isFinite(item.count)
  ))
  return matched ? { country: matched.country, count: matched.count } : null
}

export function createRegionalAnalysisSnapshot({
  location,
  weatherState,
  environmentalState,
  earthquakeState,
  historicalAnalytics,
  satelliteCatalog,
  satelliteStatus,
  predictionReadiness,
}) {
  const selectedLocation = location
    ? {
        identifier: location.id == null ? null : String(location.id),
        identifier_source: location.id == null
          ? 'NOT_PROVIDED'
          : location.metadata_provider || location.provider || 'LOCATION_SEARCH_PROVIDER',
        name: location.display_name || location.name || null,
        country: location.country || null,
        coordinates: {
          latitude: location.latitude,
          longitude: location.longitude,
          coordinate_reference_system: 'OGC:CRS84',
        },
      }
    : null
  const weather = buildWeatherObservation(weatherState)
  const hydrology = buildHydrologyObservations(environmentalState)
  const historicalAggregate = findCountryAggregate(historicalAnalytics, location?.country)

  return {
    contract_version: '1.0',
    selected_location: selectedLocation,
    observations: {
      weather_current: weather,
      hydrology,
    },
    forecasts: {
      status: 'NOT_REQUESTED',
      records: [],
      details: 'Current weather estimates and stored observations are kept separate from forecasts.',
    },
    historical_event_aggregate: {
      status: historicalAggregate ? 'AVAILABLE_COUNTRY_AGGREGATE' : 'NO_EXACT_COUNTRY_MATCH',
      scope: 'COUNTRY',
      source: 'Supplied EM-DAT extracts',
      country: historicalAggregate?.country || location?.country || null,
      event_count: historicalAggregate?.count ?? null,
      spatial_event_records: [],
      details: 'Country-level descriptive counts only; no selected-location event query or point layer is available.',
    },
    earthquake_events: {
      status: earthquakeState?.status || 'NOT_CHECKED',
      source: 'USGS ComCat',
      retrieved_at: earthquakeState?.data?.retrievedAt?.toISOString?.() || null,
      query_bounds: earthquakeState?.bounds || null,
      records: earthquakeState?.data?.events || [],
      error: earthquakeState?.error || null,
    },
    satellite_catalog: {
      status: satelliteStatus?.status || satelliteCatalog?.catalog_results_status || 'NOT_CHECKED',
      source: 'Copernicus Data Space',
      fetched_at: satelliteCatalog?.fetched_at || null,
      records: satelliteCatalog?.features || [],
      imagery_status: satelliteCatalog?.imagery_status || 'NOT_REQUESTED',
      error: satelliteStatus?.error || null,
    },
    prediction_readiness: predictionReadiness
      ? {
          status: predictionReadiness.prediction?.status || 'UNAVAILABLE',
          model_status: predictionReadiness.ml_model?.status || 'UNAVAILABLE',
          feature_status: predictionReadiness.features?.status || 'UNAVAILABLE',
        }
      : { status: 'NOT_CHECKED' },
    missing_data: {
      weather: weather.missing_fields,
      hydrology: hydrology.missing_data,
      historical_event_locations: [
        'The available EM-DAT integration supplies aggregate analytics, not a verified regional event-record query.',
      ],
    },
    limitations: [
      'This structured regional snapshot is not a validated machine-learning feature pipeline.',
      'Provider-current weather estimates, stored hydrology observations, forecasts, and historical event aggregates remain distinct.',
      'Missing or stale observations are not replaced with data from another location or source.',
    ],
  }
}
