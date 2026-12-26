import { useEffect, useRef, useState } from 'react'
import { createWeatherRequestSequence, fetchOnDemandWeather } from '../services/weatherService'
import Loading from './Loading'

const NOOP = () => {}

function formatTimestamp(value) {
  if (!value) return 'Unavailable'
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? 'Invalid provider timestamp' : parsed.toLocaleString()
}

function providerGridDistanceKm(latitude1, longitude1, latitude2, longitude2) {
  if (![latitude1, longitude1, latitude2, longitude2].every(Number.isFinite)) return null
  const toRadians = value => (value * Math.PI) / 180
  const latitudeDelta = toRadians(latitude2 - latitude1)
  const longitudeDelta = toRadians(longitude2 - longitude1)
  const haversine = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(toRadians(latitude1)) * Math.cos(toRadians(latitude2)) * Math.sin(longitudeDelta / 2) ** 2
  return 2 * 6371.0088 * Math.asin(Math.min(1, Math.sqrt(haversine)))
}

export default function WeatherCard({ location, includeForecast = false, onEvidenceChange = NOOP }) {
  const [weather, setWeather] = useState(null)
  const [error, setError] = useState(null)
  const [loading, setLoading] = useState(true)
  const [responseLocationKey, setResponseLocationKey] = useState(null)
  const requestSequence = useRef(null)
  const weatherRef = useRef(null)
  if (!requestSequence.current) requestSequence.current = createWeatherRequestSequence()
  const locationKey = location ? `${location.latitude}:${location.longitude}` : null

  useEffect(() => {
    let cancelled = false
    const controller = new AbortController()
    setResponseLocationKey(locationKey)
    onEvidenceChange({
      status: 'LOADING',
      data: null,
      selected_coordinates: location ? { latitude: location.latitude, longitude: location.longitude } : null,
    })
    weatherRef.current = null
    setWeather(null)
    setLoading(true)
    async function refresh() {
      const requestId = requestSequence.current.next()
      setError(null)
      try {
        const reading = await fetchOnDemandWeather(location, {
          signal: controller.signal,
          includeForecast,
        })
        if (!cancelled && requestSequence.current.isCurrent(requestId)) {
          weatherRef.current = reading
          setWeather(reading)
          onEvidenceChange({
            status: reading.freshnessStatus,
            data: reading,
            selected_coordinates: { latitude: location.latitude, longitude: location.longitude },
          })
        }
      } catch (requestError) {
        if (!cancelled && requestSequence.current.isCurrent(requestId)) {
          setError(requestError.message || 'Open-Meteo weather is unavailable.')
          const retainedReading = weatherRef.current
            && weatherRef.current.requestedLatitude === location?.latitude
            && weatherRef.current.requestedLongitude === location?.longitude
            ? weatherRef.current
            : null
          onEvidenceChange({
            status: retainedReading ? 'STALE' : 'UNAVAILABLE',
            data: retainedReading,
            selected_coordinates: { latitude: location?.latitude, longitude: location?.longitude },
            error: requestError.message || 'Open-Meteo weather is unavailable.',
          })
        }
      } finally {
        if (!cancelled && requestSequence.current.isCurrent(requestId)) setLoading(false)
      }
    }
    refresh()
    const interval = setInterval(refresh, includeForecast ? 15 * 60_000 : 5 * 60_000)
    return () => {
      cancelled = true
      controller.abort()
      requestSequence.current.invalidate()
      clearInterval(interval)
    }
  }, [includeForecast, location?.latitude, location?.longitude, onEvidenceChange])

  const responseMatchesLocation = locationKey !== null && responseLocationKey === locationKey
  const visibleWeather = responseMatchesLocation
    && weather?.requestedLatitude === location?.latitude
    && weather?.requestedLongitude === location?.longitude
    ? weather
    : null
  const visibleError = responseMatchesLocation ? error : null
  const visibleLoading = loading || (locationKey !== null && !responseMatchesLocation)
  const units = visibleWeather?.measurementUnits || {}
  const freshnessStatus = visibleWeather?.freshnessStatus || 'UNAVAILABLE'
  const shownFreshnessStatus = visibleError && visibleWeather ? 'STALE' : freshnessStatus
  const freshnessClass = shownFreshnessStatus === 'READY' ? 'low' : shownFreshnessStatus === 'STALE' ? 'med' : 'high'
  const gridDistance = visibleWeather
    ? providerGridDistanceKm(visibleWeather.requestedLatitude, visibleWeather.requestedLongitude, visibleWeather.latitude, visibleWeather.longitude)
    : null

  return (
    <div className="card weather-card">
      <div className="sectitle">Open-Meteo weather — {location?.display_name || location?.name}</div>
      {visibleLoading && <Loading label="Requesting provider weather…" />}
      {visibleError && <div className="error" role="alert">Weather unavailable: {visibleError}</div>}
      {visibleError && !visibleWeather && <div className="kv"><span>Weather source coverage for this point</span><span className="pill high">UNAVAILABLE</span></div>}
      {visibleError && visibleWeather && <p className="error" role="status">NOT CURRENT: refresh failed. Retained values below are from the earlier provider response.</p>}
      {visibleWeather && !visibleLoading && (
        <>
          <div className="sectitle">Current weather evidence</div>
          <div className="kv">
            <span>Weather source coverage for this point</span>
            <span className={`pill ${visibleWeather.coverageStatus === 'SUPPORTED' ? 'low' : visibleWeather.coverageStatus === 'STALE' ? 'med' : 'high'}`}>{visibleWeather.coverageStatus}</span>
          </div>
          <div className="kv">
            <span>Observation freshness</span>
            <span className={`pill ${freshnessClass}`}>{shownFreshnessStatus}</span>
          </div>
          {freshnessStatus === 'STALE' && (
            <p className="error" role="status">{visibleWeather.freshnessMessage || 'The provider timestamp is outside the configured freshness window. Values below are stale, not current.'}</p>
          )}
          <div className="formgrid">
            <div className="kv"><span>Temperature</span><span>{visibleWeather.temperatureC ?? '—'} {units.temperature_c || '°C'}</span></div>
            <div className="kv"><span>Precipitation</span><span>{visibleWeather.precipitationMm ?? '—'} {units.precipitation_mm || 'mm'}</span></div>
            <div className="kv"><span>Rain</span><span>{visibleWeather.rainMm ?? '—'} {units.rain_mm || 'mm'}</span></div>
            <div className="kv"><span>Humidity</span><span>{visibleWeather.humidityPercent ?? '—'} {units.humidity_percent || '%'}</span></div>
            <div className="kv"><span>Wind speed</span><span>{visibleWeather.windKmh ?? '—'} {units.wind_speed_kmh || 'km/h'}</span></div>
            <div className="kv"><span>Pressure</span><span>{visibleWeather.pressureHpa ?? '—'} {units.pressure_hpa || 'hPa'}</span></div>
          </div>
          <p className="explain">Source: {visibleWeather.source || 'Open-Meteo'}.</p>
          <p className="explain">Provider observation time: {formatTimestamp(visibleWeather.observationTime)} · Backend fetch time: {formatTimestamp(visibleWeather.fetchedAt)}.</p>
          <p className="explain">
            Selected coordinates: {visibleWeather.requestedLatitude?.toFixed(5)}, {visibleWeather.requestedLongitude?.toFixed(5)}.
            {' '}Provider grid coordinates: {visibleWeather.latitude?.toFixed(5)}, {visibleWeather.longitude?.toFixed(5)}.
          </p>
          <p className="explain">
            Provider grid offset: {gridDistance === null ? 'Unavailable' : `${gridDistance.toFixed(2)} km (calculated)`}.
            {' '}This does not establish local measurement coverage or catchment relevance.
          </p>
          <p className="explain">Fetched on demand from a weather provider; this is not a local sensor reading. Weather alone does not establish river levels or flood conditions.</p>
          {includeForecast && (
            <div className="detailbox" aria-label="Open-Meteo seven-day weather forecast">
              <div className="sectitle">Provider-modelled seven-day weather forecast</div>
              <p className="explain">These are weather-model forecast values, not observed rainfall or a flood probability.</p>
              <table>
                <thead>
                  <tr>
                    <th>Date (UTC)</th>
                    <th>Temperature min/max (°C)</th>
                    <th>Precipitation (mm)</th>
                    <th>Weather precipitation chance (%)</th>
                  </tr>
                </thead>
                <tbody>
                  {(visibleWeather.dailyForecast || []).map(day => (
                    <tr key={day.date}>
                      <td>{day.date}</td>
                      <td>
                        {day.temperature_2m_min ?? '—'} / {day.temperature_2m_max ?? '—'}
                      </td>
                      <td>{day.precipitation_sum ?? '—'}</td>
                      <td>{day.precipitation_probability_max ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="explain">
            Attribution: <a href="https://open-meteo.com/" target="_blank" rel="noreferrer">Open-Meteo</a>.
            {' '}Review <a href="https://open-meteo.com/en/terms" target="_blank" rel="noreferrer">provider terms</a>
            {' '}for the intended deployment and use.
          </p>
        </>
      )}
    </div>
  )
}
