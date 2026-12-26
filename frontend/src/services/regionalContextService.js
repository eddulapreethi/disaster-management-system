import { apiGet } from './api.js'
import { fetchEnvironmentalData } from './environmentalDataService.js'
import {
  buildRegionalEarthquakeBounds,
} from './regionalAnalysisService.js'
import { fetchEarthquakeEvents } from './earthquakeEventService.js'
import { normalizeLocation } from './location.js'
import { fetchOnDemandWeather } from './weatherService.js'

function providerErrorStatus(error) {
  if (error?.status === 504 || error?.name === 'TimeoutError') return 'TIMEOUT'
  if ([502, 503].includes(error?.status)) return 'UNAVAILABLE'
  return 'ERROR'
}

function currentEarthquakeFilters() {
  const end = new Date()
  const start = new Date(end.getTime() - 7 * 86400000)
  return {
    startDate: start.toISOString().slice(0, 10),
    endDate: end.toISOString().slice(0, 10),
    minMagnitude: '',
    maxMagnitude: '',
    reviewStatus: '',
    limit: 100,
  }
}

function fulfilled(result) {
  return result.status === 'fulfilled' ? result.value : null
}

function rejected(result) {
  return result.status === 'rejected' ? result.reason : null
}

function matchingCountryAggregate(analytics, country) {
  const rows = analytics?.summary?.events_by_country
  if (!country || !Array.isArray(rows)) return null
  return rows.find(row => (
    typeof row?.country === 'string'
    && row.country.trim().toLocaleLowerCase() === country.trim().toLocaleLowerCase()
    && Number.isFinite(row.count)
  )) || null
}

export function createRegionalContextSnapshot({
  location,
  weather,
  environmental,
  historical,
  earthquakes,
  errors = {},
}) {
  const selectedLocation = location
    ? {
        identifier: location.id == null ? null : String(location.id),
        name: location.display_name || location.name || null,
        country: location.country || null,
        coordinates: {
          latitude: location.latitude,
          longitude: location.longitude,
          coordinate_reference_system: 'OGC:CRS84',
        },
      }
    : null

  const weatherCurrent = weather
    ? {
        status: weather.freshnessStatus || 'UNVERIFIED',
        kind: 'provider_current_estimate',
        measurement_basis: 'model_derived',
        source: weather.source || 'Open-Meteo',
        observation_time: weather.observationTime || null,
        fetched_at: weather.fetchedAt || null,
        data_age_seconds: weather.observationAgeSeconds ?? null,
        measurements: [
          ['temperature', weather.temperatureC, weather.measurementUnits?.temperature_c],
          ['humidity', weather.humidityPercent, weather.measurementUnits?.humidity_percent],
          ['precipitation', weather.precipitationMm, weather.measurementUnits?.precipitation_mm],
          ['rain', weather.rainMm, weather.measurementUnits?.rain_mm],
          ['wind_speed', weather.windKmh, weather.measurementUnits?.wind_speed_kmh],
          ['pressure', weather.pressureHpa, weather.measurementUnits?.pressure_hpa],
        ].map(([name, value, unit]) => ({ name, value: value ?? null, unit: unit || null })),
      }
    : {
        status: errors.weather ? providerErrorStatus(errors.weather) : location ? 'UNAVAILABLE' : 'NOT_SELECTED',
        kind: 'provider_current_estimate',
        measurement_basis: 'model_derived',
        source: 'Open-Meteo',
        observation_time: null,
        fetched_at: null,
        data_age_seconds: null,
        measurements: [],
        error: errors.weather?.message || null,
      }

  const environmentalSources = environmental?.sources || []
  const hydrologySource = environmentalSources.find(source => source.category === 'hydrological_observation')
  const hydrologyRecords = (environmental?.records || [])
    .filter(record => record.category === 'hydrological_observation')
    .map(record => ({
      source: record.provider,
      source_identifier: record.source_record_id ?? null,
      station_identifier: record.geographic_metadata?.station_id ?? null,
      station_name: record.geographic_metadata?.name ?? null,
      observation_time: record.observation_time || null,
      fetched_at: record.fetched_at || null,
      quality_status: record.quality_status,
      freshness_status: record.freshness_status,
      measurements: Object.entries(record.values || {}).map(([name, value]) => ({
        name,
        value: value ?? null,
        unit: record.units?.[name] || null,
      })),
    }))
  const hydrology = {
    status: hydrologySource?.status
      || (errors.environmental ? providerErrorStatus(errors.environmental) : location ? 'UNAVAILABLE' : 'NOT_SELECTED'),
    source: hydrologySource?.provider || 'NWDP/NWIC CWC',
    records: hydrologyRecords,
    missing_data: hydrologyRecords.length
      ? []
      : ['No location-matched stored hydrology observation was returned; no substitute station is used.'],
    error: errors.environmental?.message || null,
  }

  const aggregate = matchingCountryAggregate(historical, location?.country)
  const historicalAggregate = {
    status: aggregate ? 'AVAILABLE_COUNTRY_AGGREGATE' : errors.historical ? providerErrorStatus(errors.historical) : 'NO_EXACT_COUNTRY_MATCH',
    scope: 'COUNTRY',
    source: 'Validated EM-DAT extracts',
    country: aggregate?.country || location?.country || null,
    event_count: aggregate?.count ?? null,
    details: 'Country-level historical count only; it is not a selected-location event feed or an imminent-hazard indicator.',
    error: errors.historical?.message || null,
  }

  const earthquakeData = earthquakes
  const earthquakeEvents = (earthquakeData?.events || []).slice(0, 50).map(event => ({
    id: event.id,
    place: event.place || event.title || null,
    magnitude: event.magnitude ?? null,
    event_time: event.eventTime instanceof Date ? event.eventTime.toISOString() : event.eventTime || null,
    source_url: event.sourceUrl || null,
    review_status: event.reviewStatus || null,
  }))
  const earthquakeStatus = earthquakeData?.dataStatus
    || (errors.earthquakes ? providerErrorStatus(errors.earthquakes) : location ? 'UNAVAILABLE' : 'NOT_SELECTED')
  const earthquakeContext = {
    status: earthquakeStatus,
    source: 'USGS ComCat',
    retrieved_at: earthquakeData?.retrievedAt instanceof Date
      ? earthquakeData.retrievedAt.toISOString()
      : earthquakeData?.retrievedAt || null,
    query_bounds: location ? buildRegionalEarthquakeBounds(location) : null,
    records: earthquakeEvents,
    details: 'Recent catalog events in a bounded query area are not an impact assessment or warning.',
    error: errors.earthquakes?.message || null,
  }

  const missingData = []
  if (!location) missingData.push('No location is selected.')
  if (weatherCurrent.status !== 'READY') missingData.push(`Current weather estimate status is ${weatherCurrent.status}.`)
  if (hydrologyRecords.length === 0) missingData.push('No location-matched stored hydrology observation is available.')
  if (!aggregate) missingData.push('No exact-country historical aggregate is available.')
  if (earthquakeStatus !== 'AVAILABLE') missingData.push(`USGS catalog query status is ${earthquakeStatus}.`)

  return {
    contract_version: '1.0',
    selected_location: selectedLocation,
    weather_current: weatherCurrent,
    hydrology,
    historical_event_aggregate: historicalAggregate,
    earthquake_events: earthquakeContext,
    missing_data: missingData,
    limitation: 'This context reports observations and catalog records only; it does not calculate risk or generate warnings.',
  }
}

export async function fetchRegionalContext(location, { signal } = {}) {
  if (!location) {
    return createRegionalContextSnapshot({ location: null })
  }

  const selectedLocation = normalizeLocation(location)
  const bounds = buildRegionalEarthquakeBounds(selectedLocation)
  const requests = await Promise.allSettled([
    fetchOnDemandWeather(selectedLocation, { signal }),
    fetchEnvironmentalData(selectedLocation, { category: 'hydrological_observation', signal }),
    apiGet('/historical-data/analytics', { timeoutMs: 30000, signal }),
    fetchEarthquakeEvents(currentEarthquakeFilters(), bounds, { signal, timeoutMs: 30000 }),
  ])
  return createRegionalContextSnapshot({
    location: selectedLocation,
    weather: fulfilled(requests[0]),
    environmental: fulfilled(requests[1]),
    historical: fulfilled(requests[2]),
    earthquakes: fulfilled(requests[3]),
    errors: {
      weather: rejected(requests[0]),
      environmental: rejected(requests[1]),
      historical: rejected(requests[2]),
      earthquakes: rejected(requests[3]),
    },
  })
}
