import { useEffect, useState } from 'react'
import { Link } from 'react-router-dom'
import LocationSearchField from '../components/LocationSearchField'
import { apiPost } from '../services/api'
import { useSelectedLocation } from '../services/LocationContext'
import { fetchRegionalContext } from '../services/regionalContextService'

function displayTime(value) {
  if (!value) return 'Unavailable'
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? 'Unavailable' : parsed.toLocaleString()
}

function formatMeasurements(items = []) {
  const available = items.filter(item => item.value !== null && item.value !== undefined)
  return available.length
    ? available.map(item => `${item.name}: ${item.value}${item.unit ? ` ${item.unit}` : ''}`).join(' · ')
    : 'No measurements available'
}

export default function Recommendations() {
  const { selectedLocation, setSelectedLocation } = useSelectedLocation()
  const [regionalContext, setRegionalContext] = useState(null)
  const [recommendation, setRecommendation] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    const controller = new AbortController()
    setRegionalContext(null)
    setRecommendation(null)
    setError('')
    setLoading(true)

    fetchRegionalContext(selectedLocation, { signal: controller.signal })
      .then(context => {
        if (controller.signal.aborted) return null
        setRegionalContext(context)
        return apiPost(
          '/recommendations',
          { regional_context: context },
          { signal: controller.signal },
        )
      })
      .then(result => {
        if (!controller.signal.aborted && result) setRecommendation(result)
      })
      .catch(requestError => {
        if (!controller.signal.aborted) {
          setError(requestError.message || 'Preparedness information could not be loaded.')
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })

    return () => controller.abort()
  }, [selectedLocation?.latitude, selectedLocation?.longitude])

  const weather = regionalContext?.weather_current
  const hydrology = regionalContext?.hydrology
  const historical = regionalContext?.historical_event_aggregate
  const earthquakes = regionalContext?.earthquake_events

  return (
    <div>
      <h2 className="title">Preparedness and regional information</h2>
      <p className="sub">
        Guidance is general preparedness only. Environmental observations and catalog records are shown with their
        source and freshness; they are not converted into a risk score or emergency warning.
      </p>

      <section className="card" aria-label="Recommendation location">
        <div className="sectitle">Selected location</div>
        <LocationSearchField
          value={selectedLocation}
          onChange={setSelectedLocation}
          label="Search globally or enter coordinates"
          showMap={false}
        />
        {selectedLocation && (
          <p className="explain">
            {selectedLocation.display_name} · OGC:CRS84 {selectedLocation.latitude.toFixed(5)}, {selectedLocation.longitude.toFixed(5)}
          </p>
        )}
      </section>

      {loading && <div className="card" role="status">Checking regional sources independently…</div>}
      {error && <div className="card" role="alert">{error}</div>}

      {regionalContext && (
        <section className="card" aria-label="Regional information used for guidance">
          <div className="sectitle">Available information and freshness</div>
          <p className="explain">
            Location selection is global, but source coverage varies. Missing or stale data is not substituted from
            another place.
          </p>

          <div className="detailbox">
            <strong>Current weather estimate · {weather?.status || 'NOT_CHECKED'}</strong>
            <p className="explain">
              Source: {weather?.source || 'Open-Meteo'}; model-derived provider estimate, not a local station reading.
            </p>
            <p>{formatMeasurements(weather?.measurements)}</p>
            <p className="explain">
              Observation: {displayTime(weather?.observation_time)} · fetched: {displayTime(weather?.fetched_at)}
              {weather?.data_age_seconds != null && ` · age: ${Math.max(0, Math.floor(weather.data_age_seconds / 60))} min`}
            </p>
          </div>

          <div className="detailbox">
            <strong>Stored hydrology · {hydrology?.status || 'NOT_CHECKED'}</strong>
            <p className="explain">Source: {hydrology?.source || 'NWDP/NWIC CWC'}; only location-matched stored observations are included.</p>
            {hydrology?.records?.length
              ? hydrology.records.map((record, index) => (
                <div className="kv" key={`${record.source_identifier || record.station_identifier || 'record'}-${index}`}>
                  <span>
                    {record.station_name || 'Station name unavailable'}
                    {record.station_identifier ? ` · ${record.station_identifier}` : ''}
                    <small className="explain" style={{ display: 'block' }}>
                      Observed {displayTime(record.observation_time)} · {record.freshness_status || 'freshness unavailable'} · quality {record.quality_status || 'unverified'}
                    </small>
                  </span>
                  <span>{formatMeasurements(record.measurements)}</span>
                </div>
              ))
              : <p className="explain">No matching stored hydrology observation. No substitute station was used.</p>}
          </div>

          <div className="detailbox">
            <strong>Historical disaster information · {historical?.status || 'NOT_CHECKED'}</strong>
            <p className="explain">
              {historical?.event_count != null
                ? `${historical.event_count} historical records for ${historical.country}; country aggregate only, not selected-location events.`
                : 'No exact-country aggregate is available. Historical extracts are not a current warning source.'}
            </p>
            <small className="explain">Source: {historical?.source || 'Validated EM-DAT extracts'}</small>
          </div>

          <div className="detailbox">
            <strong>USGS earthquake catalog · {earthquakes?.status || 'NOT_CHECKED'}</strong>
            <p className="explain">
              Source: {earthquakes?.source || 'USGS ComCat'} · retrieved {displayTime(earthquakes?.retrieved_at)}.
              Catalog results do not confirm local impact or imply another hazard.
            </p>
            {earthquakes?.records?.length
              ? <ul>{earthquakes.records.slice(0, 10).map(event => (
                <li key={event.id}>
                  {event.place || 'Place unavailable'} · magnitude {event.magnitude ?? 'unavailable'} · event time {displayTime(event.event_time)}
                  {event.source_url && <> · <a href={event.source_url} target="_blank" rel="noreferrer">USGS source</a></>}
                </li>
              ))}</ul>
              : <p className="explain">No events were returned for the bounded recent query. This does not establish that no hazard exists.</p>}
          </div>
        </section>
      )}

      {recommendation && (
        <section className="card" aria-label="Preparedness recommendations">
          <div className="sectitle">{recommendation.summary}</div>
          <p className="explain">{recommendation.reasoning}</p>
          {recommendation.missing_information?.length > 0 && (
            <>
              <strong>Information unavailable, stale, or not location-specific</strong>
              <ul>{recommendation.missing_information.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul>
            </>
          )}
          <strong>General preparedness</strong>
          <ul>{recommendation.recommendations.map((item, index) => <li key={`${index}-${item}`}>{item}</li>)}</ul>
          <p className="explain">{recommendation.disclaimer}</p>
          <p className="explain">
            <Link to="/risk-prediction">View prediction readiness</Link>
            {' · '}
            <Link to="/risk-map">Inspect regional map layers</Link>
          </p>
        </section>
      )}
    </div>
  )
}
