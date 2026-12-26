import { useEffect, useRef, useState } from 'react'
import {
  dischargeChart,
  fetchRiverForecast,
  riverForecastPresentation,
} from '../services/riverForecastService'

const show = value => (Number.isFinite(value) ? value.toFixed(1) : '—')
const coordinates = (latitude, longitude) => `${latitude.toFixed(3)}, ${longitude.toFixed(3)}`
const NOOP = () => {}

function Chart({ days, unit }) {
  const chart = dischargeChart(days, 300, 100)
  const start = days.find(day => day.period === 'forecast')
  return (
    <figure style={{ margin: 0 }}>
      <figcaption className="explain">
        Dashed: past model estimate. Solid: forecast. Top of chart: {show(chart.maximum)} {unit}.
      </figcaption>
      <svg viewBox="-2 -2 304 104" role="img" aria-label="Daily modelled river discharge" style={{ width: '100%' }}>
        <line x1="0" y1="100" x2="300" y2="100" stroke="currentColor" opacity="0.3" />
        {chart.forecastStartX != null && (
          <line x1={chart.forecastStartX} y1="0" x2={chart.forecastStartX} y2="100" stroke="currentColor" opacity="0.3" />
        )}
        {chart.lines.map(line => (
          <polyline
            key={`${line.period}:${line.points}`}
            points={line.points}
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeDasharray={line.period === 'past' ? '4 3' : undefined}
          />
        ))}
      </svg>
      <div className="explain" style={{ display: 'flex', justifyContent: 'space-between' }}>
        <span>{days[0]?.date}</span>
        <span>{start ? `Forecast from ${start.date}` : ''}</span>
        <span>{days[days.length - 1]?.date}</span>
      </div>
    </figure>
  )
}

export default function RiverForecastCard({ location, onEvidenceChange = NOOP }) {
  const [forecast, setForecast] = useState(null)
  const [error, setError] = useState('')
  const [refreshing, setRefreshing] = useState(false)
  const [refreshVersion, setRefreshVersion] = useState(0)
  const [responseLocationKey, setResponseLocationKey] = useState(null)
  const forecastRef = useRef(null)
  const latitude = location?.latitude
  const longitude = location?.longitude
  const locationKey = latitude == null || longitude == null ? null : `${latitude}:${longitude}`
  const responseMatchesLocation = locationKey !== null && responseLocationKey === locationKey
  const visibleForecast = responseMatchesLocation ? forecast : null
  const visibleError = responseMatchesLocation ? error : ''
  const visibleRefreshing = refreshing || (locationKey !== null && !responseMatchesLocation)
  const presentation = riverForecastPresentation(visibleForecast, visibleError)

  useEffect(() => {
    forecastRef.current = null
    setForecast(null)
    setError('')
    setResponseLocationKey(locationKey)
    onEvidenceChange({
      status: latitude == null || longitude == null ? 'NOT_REQUESTED' : 'LOADING',
      data: null,
      selected_coordinates: locationKey === null ? null : { latitude, longitude },
    })
  }, [latitude, longitude, onEvidenceChange])

  useEffect(() => {
    if (latitude == null || longitude == null) return undefined
    const controller = new AbortController()
    const load = () => {
      setRefreshing(true)
      setResponseLocationKey(locationKey)
      fetchRiverForecast({ latitude, longitude }, { signal: controller.signal })
        .then(data => {
          if (!controller.signal.aborted) {
            forecastRef.current = data
            setForecast(data)
            setError('')
            onEvidenceChange({
              status: data.status,
              data,
              selected_coordinates: { latitude, longitude },
            })
          }
        })
        .catch(requestError => {
          if (!controller.signal.aborted) {
            setError(requestError.message || 'Could not load the river forecast.')
            onEvidenceChange({
              status: forecastRef.current ? 'STALE' : 'UNAVAILABLE',
              data: forecastRef.current,
              selected_coordinates: { latitude, longitude },
              error: requestError.message || 'Could not load the river forecast.',
            })
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setRefreshing(false)
        })
    }
    load()
    const timer = window.setInterval(load, 3 * 60 * 60_000)
    return () => { window.clearInterval(timer); controller.abort() }
  }, [latitude, longitude, locationKey, refreshVersion, onEvidenceChange])

  return (
    <section className="card" aria-label="External GloFAS river discharge forecast">
      <div className="sectitle">External river discharge forecast (GloFAS)</div>
      {!location && <p className="explain">Select a place to load a grid forecast. Its coordinates are sent to Open-Meteo.</p>}
      {location && !visibleForecast && !visibleError && <p role="status">Loading external river forecast…</p>}
      {visibleError && <p className="error" role="alert">{visibleError}</p>}
      {presentation.staleLabel && <p className="pill med" role="status">{presentation.staleLabel}</p>}
      {visibleForecast && (
        <>
          <p className="explain" role="status">{presentation.cacheLabel}</p>
          <p className="explain">{presentation.locationMatchLabel}</p>
          <div className="formgrid">
            <div className="kv"><span>Forecast data status</span><span>{visibleForecast.status}</span></div>
            <div className="kv"><span>Selected point (lat, lon)</span><span>{coordinates(visibleForecast.requested_latitude, visibleForecast.requested_longitude)}</span></div>
            <div className="kv"><span>Provider grid cell (lat, lon)</span><span>{coordinates(visibleForecast.grid_latitude, visibleForecast.grid_longitude)}</span></div>
            <div className="kv"><span>Grid offset</span><span>{show(visibleForecast.grid_distance_km)} km (calculated; not proof of river identity)</span></div>
          </div>
        </>
      )}
      {presentation.noDataLabel && <p className="explain" role="status">{presentation.noDataLabel}</p>}
      {visibleForecast?.status === 'AVAILABLE' && (
        <>
          <p>Highest external discharge value: <strong>{show(visibleForecast.peak.river_discharge)} {visibleForecast.unit}</strong> on {visibleForecast.peak.date}. This is not a flood-risk score.</p>
          <Chart days={visibleForecast.days} unit={visibleForecast.unit} />
          <details>
            <summary>Daily model values ({visibleForecast.unit})</summary>
            <table>
              <thead><tr><th>Date (GMT)</th><th>Type</th><th>Value</th><th>Ensemble min</th><th>Ensemble max</th></tr></thead>
              <tbody>
                {visibleForecast.days.map(day => (
                  <tr key={day.date}>
                    <td>{day.date}</td>
                    <td>{day.period === 'past' ? 'Past model estimate' : 'Forecast'}</td>
                    <td>{show(day.river_discharge)}</td>
                    <td>{show(day.river_discharge_min)}</td>
                    <td>{show(day.river_discharge_max)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </details>
        </>
      )}
      {visibleForecast && (
        <p className="explain">
          Data: <a href={visibleForecast.attribution_url} target="_blank" rel="noreferrer">{visibleForecast.source}</a>,{' '}
          <a href={visibleForecast.license_url} target="_blank" rel="noreferrer">{visibleForecast.license}</a>.
          Peak value and grid offset are calculated by DisasterGuard. Provider fetch time: {new Date(visibleForecast.fetched_at).toLocaleString()} (your local time).
        </p>
      )}
      {location && (
        <button className="btn-outline" type="button" disabled={visibleRefreshing} onClick={() => setRefreshVersion(version => version + 1)}>
          {visibleRefreshing ? 'Refreshing…' : 'Refresh forecast'}
        </button>
      )}
    </section>
  )
}
