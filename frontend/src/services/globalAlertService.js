import { apiGet } from './api.js'

export const POINT_EVENT_RADIUS_KM = 25

function isCoordinate(value, minimum, maximum) {
  return typeof value === 'number'
    && Number.isFinite(value)
    && value >= minimum
    && value <= maximum
}

function normalizedText(value) {
  return typeof value === 'string' ? value.trim().toLocaleLowerCase() : ''
}

export async function fetchGlobalAlerts(options = {}) {
  const response = await apiGet('/alerts/global', { timeoutMs: 12000, ...options })
  if (
    !response
    || !Array.isArray(response.records)
    || !Array.isArray(response.providers)
    || typeof response.status !== 'string'
  ) {
    throw new Error('The global event feed returned an incomplete response.')
  }
  return response
}

export function classifyLocationScope(location) {
  if (!location) {
    return { type: 'global', label: 'Global overview' }
  }
  const featureCode = String(location.feature_code || location.provider_metadata?.feature_code || '')
    .toUpperCase()
  if (featureCode === 'PCLI' || featureCode === 'PCLD') {
    return { type: 'country', label: 'Country', country: location.country || location.name }
  }
  if (/^ADM[1-5]/.test(featureCode)) {
    return { type: 'administrative_area', label: 'Administrative area' }
  }
  if (/^PPL/.test(featureCode)) {
    return { type: 'city', label: 'City or populated place' }
  }
  return { type: 'point', label: 'Selected point' }
}

export function haversineDistanceKm(first, second) {
  if (
    !isCoordinate(first?.latitude, -90, 90)
    || !isCoordinate(first?.longitude, -180, 180)
    || !isCoordinate(second?.latitude, -90, 90)
    || !isCoordinate(second?.longitude, -180, 180)
  ) {
    return Infinity
  }
  const radians = value => value * (Math.PI / 180)
  const latitudeDelta = radians(second.latitude - first.latitude)
  const longitudeDelta = radians(second.longitude - first.longitude)
  const haversine = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(radians(first.latitude))
    * Math.cos(radians(second.latitude))
    * Math.sin(longitudeDelta / 2) ** 2
  return 6371 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine))
}

export function filterGlobalAlertsByScope(records, location) {
  const scope = classifyLocationScope(location)
  if (scope.type === 'global') {
    return {
      ...scope,
      supported: true,
      records,
      description: 'Showing source events with valid coordinates from the configured global feeds.',
    }
  }
  if (scope.type === 'country') {
    const country = normalizedText(scope.country)
    return {
      ...scope,
      supported: true,
      records: records.filter(record => normalizedText(record.country) === country),
      description: 'GDACS records are matched by the provider country name. USGS country polygons are not supplied and are omitted.',
    }
  }
  if (scope.type === 'administrative_area') {
    return {
      ...scope,
      supported: false,
      records: [],
      description: 'Administrative boundaries are not available for this source query; subnational events are not inferred from a center point.',
    }
  }
  return {
    ...scope,
    supported: true,
    records: records.filter(record => (
      Number.isFinite(record.latitude)
      && Number.isFinite(record.longitude)
      && haversineDistanceKm(location, record) <= POINT_EVENT_RADIUS_KM
    )),
    description: `Showing source event coordinates within ${POINT_EVENT_RADIUS_KM} km of the selected point. This is a point-radius view, not a city or impact boundary.`,
  }
}

function matchesHazard(record, hazard) {
  if (!hazard || hazard === 'all') return true
  const type = normalizedText(record.hazard_type)
  if (hazard === 'earthquake') return type === 'eq' || type.includes('earthquake')
  if (hazard === 'flood') return ['fl', 'ff', 'flood'].includes(type)
  if (hazard === 'storm') return ['tc', 'storm', 'tropical cyclone'].includes(type)
  if (hazard === 'wildfire') return ['wf', 'wildfire', 'fire'].includes(type)
  return type === normalizedText(hazard)
}

function matchesTimeRange(record, range, now) {
  if (!range || range === 'all') return true
  const durations = { '24h': 86400000, '7d': 7 * 86400000, '30d': 30 * 86400000 }
  const duration = durations[range]
  if (!duration) return true
  const eventTime = Date.parse(record.event_time || '')
  return Number.isFinite(eventTime) && eventTime >= now.getTime() - duration && eventTime <= now.getTime()
}

export function filterGlobalAlerts(records, filters = {}, now = new Date()) {
  const search = normalizedText(filters.search)
  const country = normalizedText(filters.country)
  const region = normalizedText(filters.region)
  const severity = normalizedText(filters.severity)
  return records.filter(record => {
    const structuredRegion = normalizedText(record.region || record.admin1)
    const searchable = [
      record.title,
      record.description,
      record.location,
      record.country,
      record.source,
    ].map(normalizedText).join(' ')
    return (
      (!search || searchable.includes(search))
      && (!country || normalizedText(record.country) === country || normalizedText(record.country_code) === country)
      && (!region || structuredRegion === region)
      && (!severity || normalizedText(record.source_alert_level) === severity)
      && matchesHazard(record, filters.hazard)
      && matchesTimeRange(record, filters.timeRange, now)
    )
  })
}
