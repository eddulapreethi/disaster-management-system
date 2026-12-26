import { apiGet } from './api.js'

const DISCHARGE_FIELDS = [
  'river_discharge',
  'river_discharge_median',
  'river_discharge_min',
  'river_discharge_max',
]
const CACHE_STATES = ['MISS', 'HIT', 'COALESCED']

function validValue(value) {
  return value === null || (Number.isFinite(value) && value >= 0)
}

export async function fetchRiverForecast(location, options = {}) {
  const { forecastDays = 30, ...requestOptions } = options
  const query = new URLSearchParams({
    latitude: String(location.latitude),
    longitude: String(location.longitude),
    forecast_days: String(forecastDays),
  })
  const response = await apiGet(`/river-forecast?${query}`, { timeoutMs: 25000, ...requestOptions })
  const valid = response
    && Array.isArray(response.days)
    && ['AVAILABLE', 'NO_DATA'].includes(response.status)
    && response.location_match_status === 'UNVERIFIED'
    && Number.isFinite(response.requested_latitude)
    && Number.isFinite(response.requested_longitude)
    && Number.isFinite(response.grid_latitude)
    && Number.isFinite(response.grid_longitude)
    && Number.isFinite(response.grid_distance_km)
    && response.grid_distance_km >= 0
    && response.unit === 'm³/s'
    && Number.isFinite(Date.parse(response.fetched_at))
    && CACHE_STATES.includes(response.cache_status)
    && response.days.every(day => day
      && /^\d{4}-\d{2}-\d{2}$/.test(day.date)
      && ['past', 'forecast'].includes(day.period)
      && DISCHARGE_FIELDS.every(field => validValue(day[field])))
    && (response.status !== 'AVAILABLE'
      || (Number.isFinite(response.peak?.river_discharge) && response.peak.river_discharge >= 0))
  if (!valid) throw new Error('The river forecast returned an incomplete response.')
  return response
}

export function dischargeChart(days, width, height) {
  const values = days.map(day => day.river_discharge).filter(Number.isFinite)
  const maximum = values.length ? Math.max(...values) : 0
  const scale = maximum || 1
  const step = days.length > 1 ? width / (days.length - 1) : 0
  const lines = []
  let current = null
  days.forEach((day, index) => {
    if (!Number.isFinite(day.river_discharge)) {
      current = null
      return
    }
    const point = `${(index * step).toFixed(1)},${(height - (day.river_discharge / scale) * height).toFixed(1)}`
    if (current?.period === day.period) current.points.push(point)
    else {
      current = { period: day.period, points: [point] }
      lines.push(current)
    }
  })
  const first = days.findIndex(day => day.period === 'forecast')
  return {
    maximum,
    forecastStartX: first < 0 ? null : first * step,
    lines: lines.map(line => ({ period: line.period, points: line.points.join(' ') })),
  }
}

export function riverForecastPresentation(forecast, error = '') {
  const fetchedAt = forecast?.fetched_at && Number.isFinite(Date.parse(forecast.fetched_at))
    ? new Date(forecast.fetched_at).toLocaleString()
    : 'time unavailable'
  const cacheLabel = forecast?.cache_status === 'HIT'
    ? `Cached response; provider data was fetched ${fetchedAt}.`
    : forecast?.cache_status === 'COALESCED'
      ? `Shared in-flight response; provider data was fetched ${fetchedAt}.`
      : forecast
        ? `Fetched from provider ${fetchedAt}.`
        : ''
  return {
    cacheLabel,
    staleLabel: error && forecast
      ? `NOT CURRENT: refresh failed. Showing the earlier result fetched ${fetchedAt}.`
      : '',
    locationMatchLabel: 'Location match: UNVERIFIED. River, catchment, and gauge identities are not supplied or verified; distance is not proof of identity.',
    noDataLabel: forecast?.status === 'NO_DATA'
      ? 'No forecast values were returned for this provider grid cell. This does not mean there is no flood risk.'
      : '',
  }
}
