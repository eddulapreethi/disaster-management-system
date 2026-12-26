import { useEffect, useRef, useState } from 'react'
import Dashboard from '../components/Dashboard'
import WeatherCard from '../components/WeatherCard'
import { CountryRanking } from '../components/CountryRanking'
import LocationSearchField from '../components/LocationSearchField'
import { apiGet } from '../services/api'
import { useSelectedLocation } from '../services/LocationContext'

function formatTimestamp(value) {
  if (!value) return 'Unavailable'
  const parsed = new Date(value)
  return Number.isNaN(parsed.getTime()) ? 'Invalid source timestamp' : parsed.toLocaleString()
}

function statusClass(status) {
  if (typeof status !== 'string') return 'high'
  if (status === 'READY' || status.startsWith('SUCCESS')) return 'low'
  if (status === 'STALE' || status === 'PARTIAL') return 'med'
  return status === 'CHECKING' ? '' : 'high'
}

function checkingStatus() {
  return { status: 'CHECKING', message: 'Checking this section independently…' }
}

function setReadinessSection(current, section, value) {
  if (['weather', 'hydrology', 'gis'].includes(section)) {
    return {
      ...current,
      sources: { ...current.sources, [section]: value },
    }
  }
  return { ...current, [section]: value }
}

export default function DashboardPage() {
  const { selectedLocation, setSelectedLocation } = useSelectedLocation()
  const [predictions, setPredictions] = useState([])
  const [selected, setSelected] = useState(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [readiness, setReadiness] = useState({
    sources: {
      weather: checkingStatus(),
      hydrology: checkingStatus(),
      gis: checkingStatus(),
    },
    historical_data: checkingStatus(),
    ml_model: checkingStatus(),
    features: checkingStatus(),
    prediction: checkingStatus(),
  })
  const [historicalAnalytics, setHistoricalAnalytics] = useState(null)
  const [historicalAnalyticsError, setHistoricalAnalyticsError] = useState('')

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    apiGet('/predictions', { signal: controller.signal })
      .then(records => {
        if (!active) return
        const rows = records.map(record => ({
          ...record,
          name: `${record.disaster_type} prediction #${record.id}`,
          region: `${record.latitude.toFixed(3)}, ${record.longitude.toFixed(3)}`,
          lat: record.latitude,
          lng: record.longitude,
          risk: record.risk_score,
          rain: record.rainfall_mm,
        }))
        setPredictions(rows)
        setSelected(rows[0] || null)
      })
      .catch(requestError => {
        if (active && !controller.signal.aborted) {
          setError(requestError.message || 'Could not load predictions.')
        }
      })
      .finally(() => { if (active) setLoading(false) })
    return () => {
      active = false
      controller.abort()
    }
  }, [])

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    apiGet('/historical-data/analytics', { timeoutMs: 30000, signal: controller.signal })
      .then(analytics => {
        if (active) {
          setHistoricalAnalytics(analytics)
          setHistoricalAnalyticsError('')
        }
      })
      .catch(requestError => {
        if (active && !controller.signal.aborted) {
          setHistoricalAnalyticsError(requestError.message || 'Could not load historical analytics.')
        }
      })
    return () => {
      active = false
      controller.abort()
    }
  }, [])

  useEffect(() => {
    let active = true
    const controllers = new Map()
    const inFlight = new Set()
    const retryTimers = new Map()
    const sections = [
      { key: 'weather', path: '/data-readiness/weather', refresh: true },
      { key: 'hydrology', path: '/data-readiness/hydrology', refresh: true },
      { key: 'gis', path: '/data-readiness/gis' },
      { key: 'historical_data', path: '/data-readiness/historical', timeoutMs: 30000 },
      { key: 'ml', path: '/data-readiness/ml', timeoutMs: 20000 },
    ]

    async function refreshSection(section) {
      if (inFlight.has(section.key)) return
      const controller = new AbortController()
      controllers.set(section.key, controller)
      inFlight.add(section.key)
      try {
        const result = await apiGet(section.path, {
          signal: controller.signal,
          timeoutMs: section.timeoutMs || 8000,
        })
        if (!active) return
        const retryTimer = retryTimers.get(section.key)
        if (retryTimer) {
          clearTimeout(retryTimer)
          retryTimers.delete(section.key)
        }
        if (section.key === 'ml') {
          setReadiness(current => ({
            ...current,
            ml_model: { ...result.ml_model, checked_at: result.checked_at },
            features: { ...result.features, checked_at: result.checked_at },
            prediction: { ...result.prediction, checked_at: result.checked_at },
          }))
        } else {
          setReadiness(current => setReadinessSection(current, section.key, result))
        }
      } catch (requestError) {
        if (!active || controller.signal.aborted) return
        const status = requestError.name === 'TimeoutError' ? 'TIMEOUT' : 'UNAVAILABLE'
        const failure = {
          status,
          checked_at: new Date().toISOString(),
          message: requestError.message || `This readiness section is ${status.toLowerCase()}.`,
        }
        if (section.key === 'ml') {
          setReadiness(current => ({
            ...current,
            ml_model: failure,
            features: failure,
            prediction: failure,
          }))
        } else {
          setReadiness(current => setReadinessSection(current, section.key, failure))
        }
        if (!section.refresh) {
          const retryTimer = setTimeout(() => {
            retryTimers.delete(section.key)
            refreshSection(section)
          }, 60_000)
          retryTimers.set(section.key, retryTimer)
        }
      } finally {
        if (controllers.get(section.key) === controller) {
          controllers.delete(section.key)
          inFlight.delete(section.key)
        }
      }
    }

    sections.forEach(section => refreshSection(section))
    const interval = setInterval(() => {
      sections.filter(section => section.refresh).forEach(section => refreshSection(section))
    }, 60_000)
    return () => {
      active = false
      controllers.forEach(controller => controller.abort())
      controllers.clear()
      inFlight.clear()
      retryTimers.forEach(clearTimeout)
      retryTimers.clear()
      clearInterval(interval)
    }
  }, [])

  const readinessItems = [
    ['Weather', readiness.sources.weather],
    ['Hydrology', readiness.sources.hydrology],
    ['GIS', readiness.sources.gis],
    ['Historical data', readiness.historical_data],
    ['ML model', readiness.ml_model],
    ['Features', readiness.features],
    ['Prediction', readiness.prediction],
  ]
  const yearAggregation = historicalAnalytics?.summary?.year_aggregation || {}
  const yearlyExcluded = yearAggregation.excluded_events_total || 0

  function selectPredictionLocation(prediction) {
    setSelected(prediction)
    setSelectedLocation({
      name: prediction.name,
      display_name: prediction.name,
      latitude: prediction.latitude,
      longitude: prediction.longitude,
    })
  }

  return (
    <div>
      <h2 className="title">Situation overview</h2>
      <p className="sub">Your saved experimental scores and available source checks. Scores are not live hazard monitoring or validated predictions. Weather uses the shared selected location.</p>
      <section className="card" aria-label="Shared regional location">
        <div className="sectitle">Regional location</div>
        <LocationSearchField
          value={selectedLocation}
          onChange={setSelectedLocation}
          label="Search globally or enter latitude and longitude"
          showMap={false}
        />
        <p className="explain">
          Selected: {selectedLocation?.display_name || 'No location selected'}
          {selectedLocation ? ` · ${selectedLocation.latitude.toFixed(5)}, ${selectedLocation.longitude.toFixed(5)}` : ''}
          . Search coordinates are global; data-provider coverage remains source-specific.
        </p>
      </section>
      <section className="card" aria-label="Data readiness">
        <div className="sectitle">Data readiness</div>
        <p className="explain">Each section is checked independently. A slow or unavailable provider does not hold up other readiness statuses.</p>
        <div className="formgrid">
          {readinessItems.map(([label, item]) => (
            <div key={label}>
              <div className="kv">
                <span>{label}</span>
                <span className={`pill ${statusClass(item.status)}`}>{item.status}</span>
              </div>
              {item.message && <p className={['TIMEOUT', 'UNAVAILABLE', 'ERROR'].includes(item.status) ? 'error' : 'explain'}>{item.message}</p>}
              {item.checked_at && <p className="explain">Checked at {formatTimestamp(item.checked_at)}</p>}
            </div>
          ))}
        </div>
        <p className="explain">CWC Krishna-basin water-level and Andhra Pradesh rainfall readings cover their reported source stations only. They are not matched to the selected place, do not represent Kochi observations, and may be stale or unavailable.</p>
        <div className="detailbox">
            <div className="kv"><span>Weather freshness</span><span className={`pill ${statusClass(readiness.sources.weather.freshness_status || readiness.sources.weather.status)}`}>{readiness.sources.weather.freshness_status || readiness.sources.weather.status}</span></div>
            <div className="kv"><span>Weather measurements</span><span>{readiness.sources.weather.measurement_status || 'Unavailable'}</span></div>
            <div className="kv"><span>Collection status</span><span className={`pill ${statusClass(readiness.sources.weather.collection_status || 'UNAVAILABLE')}`}>{readiness.sources.weather.collection_status || 'Unavailable'}</span></div>
            <div className="kv"><span>Last observation</span><span>{formatTimestamp(readiness.sources.weather.last_observation)}</span></div>
            <div className="kv"><span>Observation age</span><span>{readiness.sources.weather.observation_age_seconds == null ? 'Unavailable' : `${Math.floor(readiness.sources.weather.observation_age_seconds / 60)}m`}</span></div>
            <div className="kv"><span>Observation fetched</span><span>{formatTimestamp(readiness.sources.weather.observation_fetched_at)}</span></div>
            <div className="kv"><span>Stored location</span><span>{readiness.sources.weather.station_name || 'Unavailable'}{readiness.sources.weather.latitude != null && readiness.sources.weather.longitude != null ? ` (${readiness.sources.weather.latitude.toFixed(5)}, ${readiness.sources.weather.longitude.toFixed(5)})` : ''}</span></div>
            <div className="kv"><span>Collection checked</span><span>{formatTimestamp(readiness.sources.weather.last_checked)}</span></div>
            <div className="kv"><span>Last successful fetch</span><span>{formatTimestamp(readiness.sources.weather.last_fetch)}</span></div>
            <div className="kv"><span>Source</span><span>{readiness.sources.weather.source || 'Open-Meteo'}</span></div>
            {readiness.sources.weather.collection_message && <p className="explain">{readiness.sources.weather.collection_message}</p>}
            {readiness.sources.weather.latest_error && <p className="error" role="alert">{readiness.sources.weather.latest_error}</p>}
            <p className="explain">Checks run every {readiness.sources.weather.poll_interval_seconds || 300} seconds; Open-Meteo does not necessarily publish a new observation on every check. Stored weather describes a provider grid, not a local sensor observation.</p>
        </div>
        {(readiness.sources.hydrology.sources || []).map(source => (
            <div className="detailbox" key={source.source}>
              <div className="kv"><span>{source.source}</span><span className={`pill ${statusClass(source.status)}`}>{source.status}</span></div>
              <div className="kv"><span>Latest observation</span><span>{formatTimestamp(source.last_observation)}</span></div>
              {source.latest_station && <div className="kv"><span>Latest station</span><span>{source.latest_station}</span></div>}
              {source.station_id && <div className="kv"><span>Internal station key (not source ID)</span><span className="mono">{source.station_id}</span></div>}
              {(source.river_name || source.state_name || source.district_name) && <div className="kv"><span>Reported location</span><span>{[source.river_name, source.district_name, source.state_name].filter(Boolean).join(', ')}</span></div>}
              {source.latitude != null && source.longitude != null && <div className="kv"><span>Station coordinates</span><span>{source.latitude.toFixed(5)}, {source.longitude.toFixed(5)}</span></div>}
              <div className="kv"><span>Observation age</span><span>{source.observation_age_seconds == null ? 'Unavailable' : `${Math.floor(source.observation_age_seconds / 3600)}h ${Math.floor((source.observation_age_seconds % 3600) / 60)}m`}</span></div>
              <div className="kv"><span>Observation fetched</span><span>{formatTimestamp(source.observation_fetched_at)}</span></div>
              {source.water_level != null && <div className="kv"><span>Water level</span><span>{source.water_level} {source.water_level_unit || 'm'}</span></div>}
              {source.rainfall != null && <div className="kv"><span>Rainfall</span><span>{source.rainfall} {source.rainfall_unit || 'mm'}</span></div>}
              <div className="kv"><span>Collection status</span><span className={`pill ${statusClass(source.collection_status)}`}>{source.collection_status}</span></div>
              <div className="kv"><span>Observation freshness</span><span className={`pill ${statusClass(source.freshness_status)}`}>{source.freshness_status}</span></div>
              <div className="kv"><span>Rows scanned / fetched new / valid new / inserted new</span><span>{source.records_returned} / {source.records_received} / {source.valid_records} / {source.inserted_count}</span></div>
              <div className="kv"><span>Duplicate / parse-error rows</span><span>{source.duplicates_skipped} / {source.parse_errors}</span></div>
              <div className="kv"><span>Newer observation found</span><span>{source.newer_observation_found ? 'Yes' : 'No'}</span></div>
              <div className="kv"><span>Last collection check</span><span>{formatTimestamp(source.last_checked)}</span></div>
              <div className="kv"><span>Last successful fetch</span><span>{formatTimestamp(source.last_fetch)}</span></div>
              <div className="kv"><span>Provider update frequency</span><span>{source.update_frequency}</span></div>
              {source.message && <p className="explain">{source.message}</p>}
              {source.latest_error && <p className="error" role="alert">Latest source error: {source.latest_error}</p>}
              {source.collection_status === 'SUCCESS_EMPTY_RESPONSE' && <p className="explain">The provider returned no records on the last successful request. This is distinct from a successful request that returned only already-seen records.</p>}
              {source.collection_status === 'SUCCESS_NO_NEW_DATA' && <p className="explain">Records were returned, but none had an ID newer than the saved collector cursor. Observation freshness is evaluated separately.</p>}
              {source.collection_status === 'SUCCESS_WITH_NEW_DATA' && <p className="explain">New source records were received. The latest observation can still be stale if publication is delayed.</p>}
              {source.collection_status === 'SUCCESS_DUPLICATES_ONLY' && <p className="explain">Only records already stored for this station and observation time were returned.</p>}
              {source.collection_status === 'PARSE_ERRORS' && <p className="error" role="alert">Some returned rows failed validation and were skipped; see the latest error above.</p>}
            </div>
        ))}
        {!readiness.sources.hydrology.sources?.length && <p className="explain">{readiness.sources.hydrology.message || 'Hydrology source details are not available yet.'}</p>}
        <p className="explain">Weather and hydrology ages are based on source observation timestamps, not the time of a successful collector request. The collector checks on its configured interval; CWC telemetry is labeled hourly and source publication may be delayed. Data collection does not trigger predictions.</p>
      </section>
      <section className="card" aria-label="Historical disaster analytics">
        <div className="sectitle">Historical disaster analytics</div>
        {historicalAnalyticsError && <p className="error" role="alert">{historicalAnalyticsError}</p>}
        {!historicalAnalytics && !historicalAnalyticsError && <p>Validating historical dataset manifests and computing event summaries...</p>}
        {historicalAnalytics && <>
          {historicalAnalytics.status === 'PARTIAL' && <p className="error" role="alert">Some historical datasets failed validation. The figures below include only validated extracts; failed datasets are listed in the quality section.</p>}
          {historicalAnalytics.status === 'ERROR' && <div role="alert">
            <p className="error">No historical dataset passed validation, so aggregate analytics are unavailable.</p>
            {(historicalAnalytics.validation_errors || []).map(item => (
              <p className="error" key={item.dataset}>{item.dataset}: {item.error}</p>
            ))}
          </div>}
          {historicalAnalytics.status !== 'ERROR' && <>
          <p className="explain">Descriptive counts from the verified EM-DAT extracts. They summarize reported past events and impacts; they are not future probabilities, complete surveillance, or flood forecasts.</p>
          <div className="formgrid">
            <div className="detailbox">
              <div className="kv"><span>Validated hazard extracts</span><span>{historicalAnalytics.dataset_inventory.length}</span></div>
              <div className="kv"><span>Rows across extracts</span><span>{historicalAnalytics.summary.source_rows_across_extracts.toLocaleString()}</span></div>
              <div className="kv"><span>Unique event IDs</span><span>{historicalAnalytics.summary.unique_event_ids.toLocaleString()}</span></div>
              <div className="kv"><span>Flood-classified EM-DAT events</span><span>{historicalAnalytics.summary.events_by_disaster_type.Flood || 0}</span></div>
              <p className="explain">Events appearing in multiple extracts: {historicalAnalytics.summary.event_ids_present_in_multiple_extracts}</p>
            </div>
            <div className="detailbox">
              <div className="sectitle">Events by disaster type</div>
              {Object.entries(historicalAnalytics.summary.events_by_disaster_type).length === 0 && <p className="explain">No validated hazard event counts are available.</p>}
              {Object.entries(historicalAnalytics.summary.events_by_disaster_type).map(([type, count]) => (
                <div className="kv" key={type}><span>{type}</span><span>{count.toLocaleString()}</span></div>
              ))}
            </div>
          </div>
          <div className="formgrid">
            <div className="detailbox">
              <div className="sectitle">Event counts by valid start-date year</div>
              {Object.entries(historicalAnalytics.summary.events_by_year).length === 0 && <p className="explain">No events have valid dates eligible for yearly aggregation.</p>}
              {Object.entries(historicalAnalytics.summary.events_by_year).slice(-10).map(([year, count]) => (
                <div className="kv" key={year}><span>{year}</span><span>{count.toLocaleString()}</span></div>
              ))}
              <p className="explain">
                Counts use valid, non-future EM-DAT start dates. Records excluded for missing/invalid/future dates, reversed date ranges, or missing event IDs: {yearlyExcluded.toLocaleString()}.
                Reasons (categories can overlap): missing {yearAggregation.excluded_missing_start_date || 0}, invalid {yearAggregation.excluded_invalid_start_date || 0}, future {yearAggregation.excluded_future_start_date || 0}, end before start {yearAggregation.excluded_end_before_start || 0}, missing IDs {yearAggregation.excluded_missing_event_id || 0}.
              </p>
            </div>
            <div className="detailbox">
              <div className="sectitle">Reported impacts (incomplete coverage)</div>
              {Object.entries(historicalAnalytics.summary.reported_impacts).map(([impact, values]) => (
                <div className="kv" key={impact}>
                  <span>{values.label || impact.replaceAll('_', ' ')}</span>
                  <span>{values.sum_of_reported_values.toLocaleString()} {values.unit} ({values.reported_records.toLocaleString()} / {historicalAnalytics.summary.unique_event_ids.toLocaleString()} events, {values.coverage_percent}% reported)</span>
                </div>
              ))}
            </div>
          </div>
          <div className="sectitle" style={{ marginTop: '1rem' }}>Dataset coverage and quality</div>
          {historicalAnalytics.dataset_inventory.map(dataset => (
            <div className="detailbox" key={dataset.name}>
              <div className="kv"><span>{dataset.name}</span><span>{dataset.rows == null ? 'Row count unavailable' : `${dataset.rows.toLocaleString()} rows`} / {dataset.manifest_validation}</span></div>
              {dataset.error && <p className="error" role="alert">{dataset.error}</p>}
              {dataset.date_coverage && <>
                <div className="kv"><span>Parsed source start-date range</span><span>{dataset.date_coverage.start || 'Unavailable'} – {dataset.date_coverage.end || 'Unavailable'}</span></div>
                <div className="kv"><span>Valid start dates / rows</span><span>{dataset.date_coverage.valid_start_dates} / {dataset.rows}</span></div>
                <div className="kv"><span>Missing / invalid / future start dates; end-before-start</span><span>{dataset.date_coverage.missing_start_dates} / {dataset.date_coverage.invalid_start_dates} / {dataset.date_coverage.future_start_dates}; {dataset.date_coverage.end_before_start}</span></div>
              </>}
              {dataset.geography && <>
                <div className="kv"><span>Countries represented</span><span>{dataset.geography.unique_countries}</span></div>
                <div className="kv"><span>Rows with missing country</span><span>{dataset.geography.missing_country_rows}</span></div>
                <div className="kv"><span>Valid coordinate pairs / rows</span><span>{dataset.geography.rows_with_both_valid_coordinates.toLocaleString()} / {dataset.rows.toLocaleString()} ({dataset.geography.coordinate_coverage_percent}%)</span></div>
                <div className="kv"><span>Missing latitude / longitude; partial / invalid coordinate rows</span><span>{dataset.geography.missing_latitude} / {dataset.geography.missing_longitude}; {dataset.geography.rows_with_partial_coordinates} / {dataset.geography.invalid_coordinate_rows}</span></div>
              </>}
              {dataset.impact_coverage && Object.entries(dataset.impact_coverage).map(([field, values]) => (
                <div className="kv" key={field}>
                  <span>{values.label || field}</span>
                  <span>{values.reported_records} / {dataset.rows} reported ({values.coverage_percent}%); {values.missing_records} missing, {values.invalid_records} invalid, {values.negative_records} negative, {values.explicit_zero_records} explicit zero; {values.unit}</span>
                </div>
              ))}
              {dataset.duplicate_quality && <div className="kv"><span>Duplicate event IDs / exact duplicate rows / missing IDs</span><span>{dataset.duplicate_quality.duplicate_event_id_rows} / {dataset.duplicate_quality.exact_duplicate_rows} / {dataset.missing_event_ids}</span></div>}
              {dataset.warnings?.map(warning => <p className="explain" key={warning}>{warning}</p>)}
              {dataset.license && <div className="kv"><span>Source license</span><span>{dataset.license}</span></div>}
            </div>
          ))}
          <CountryRanking
            eventsByCountry={historicalAnalytics.summary.events_by_country}
            datasets={historicalAnalytics.dataset_inventory}
          />
          <p className="explain">Impact totals include only source records with reported values. Missing coordinates and impacts are retained as missing—not inferred. Historical event records do not supply verified no-flood examples or continuous flood-risk targets.</p>
          </>}
        </>}
      </section>
      {loading && <div className="card">Loading prediction history...</div>}
      {error && <div className="card" role="alert">{error}</div>}
      {!loading && !error && <Dashboard predictions={predictions} selected={selected} onSelect={selectPredictionLocation} />}
      {selectedLocation && <div style={{ marginTop: '1rem' }}><WeatherCard location={selectedLocation} /></div>}
    </div>
  )
}
