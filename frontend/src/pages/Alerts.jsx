import { useEffect, useState } from 'react'
import {
  createInformationalAlert,
  getAlerts,
  updateAlertStatus,
} from '../services/alertService'
import { fetchGlobalAlerts, filterGlobalAlerts } from '../services/globalAlertService'
import AlertCard from '../components/AlertCard'

export default function Alerts() {
  const [alerts, setAlerts] = useState([])
  const [globalFeed, setGlobalFeed] = useState(null)
  const [draft, setDraft] = useState({ title: '', message: '', latitude: '', longitude: '' })
  const [statusFilter, setStatusFilter] = useState('all')
  const [loading, setLoading] = useState(true)
  const [globalLoading, setGlobalLoading] = useState(true)
  const [creating, setCreating] = useState(false)
  const [updatingAlertId, setUpdatingAlertId] = useState(null)
  const [error, setError] = useState('')
  const [globalError, setGlobalError] = useState('')
  const [feedFilters, setFeedFilters] = useState({
    search: '',
    hazard: 'all',
    country: '',
    region: '',
    severity: '',
    timeRange: '7d',
  })

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    getAlerts({ signal: controller.signal })
      .then(data => { if (active) setAlerts(data) })
      .catch(requestError => {
        if (active && !controller.signal.aborted) setError(requestError.message || 'Could not load alerts.')
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false; controller.abort() }
  }, [])

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    const load = () => fetchGlobalAlerts({ signal: controller.signal })
      .then(data => {
        if (active) {
          setGlobalFeed(data)
          setGlobalError('')
        }
      })
      .catch(requestError => {
        if (active && !controller.signal.aborted) {
          // Earlier records stay on screen with their original fetch times.
          setGlobalError(requestError.message || 'Global provider feeds could not be loaded.')
        }
      })
      .finally(() => { if (active) setGlobalLoading(false) })
    load()
    const timer = window.setInterval(load, 5 * 60_000)
    return () => { active = false; window.clearInterval(timer); controller.abort() }
  }, [])

  async function changeStatus(alert, status) {
    setError('')
    setUpdatingAlertId(alert.id)
    try {
      const updated = await updateAlertStatus(alert.id, status)
      setAlerts(current => current.map(item => item.id === updated.id ? updated : item))
    } catch (requestError) {
      setError(requestError.message || 'Could not update alert status.')
    } finally {
      setUpdatingAlertId(null)
    }
  }

  async function submitInformationalAlert(event) {
    event.preventDefault()
    setError('')
    if ((draft.latitude === '') !== (draft.longitude === '')) {
      setError('Provide both coordinates or leave both blank.')
      return
    }

    const payload = { title: draft.title, message: draft.message }
    if (draft.latitude !== '') {
      payload.latitude = Number(draft.latitude)
      payload.longitude = Number(draft.longitude)
      if (
        !Number.isFinite(payload.latitude)
        || payload.latitude < -90
        || payload.latitude > 90
        || !Number.isFinite(payload.longitude)
        || payload.longitude < -180
        || payload.longitude > 180
      ) {
        setError('Enter valid latitude and longitude values.')
        return
      }
    }

    setCreating(true)
    try {
      const created = await createInformationalAlert(payload)
      setAlerts(current => [created, ...current])
      setStatusFilter('all')
      setDraft({ title: '', message: '', latitude: '', longitude: '' })
    } catch (requestError) {
      setError(requestError.message || 'Could not create the informational update.')
    } finally {
      setCreating(false)
    }
  }

  const visibleAlerts = statusFilter === 'all'
    ? alerts
    : alerts.filter(alert => alert.status === statusFilter)
  const globalRecords = globalFeed?.records || []
  const visibleGlobalRecords = filterGlobalAlerts(globalRecords, feedFilters)
  const sourceSeverities = [...new Set(
    globalRecords.map(record => record.source_alert_level).filter(value => typeof value === 'string' && value.trim()),
  )].sort()

  return (
    <div>
      <h2 className="title">Alerts and information</h2>
      <p className="sub">Global source records are shown separately from private in-app notes. GDACS notifications and USGS catalog events are not local authority warnings. No SMS, email, push notification, or authority dispatch is configured.</p>
      <section className="card" aria-label="Global provider event feed">
        <h3 className="sectitle">Global provider feed</h3>
        <p className="explain">
          GDACS public RSS notifications and USGS ComCat past-day earthquake records, fetched {globalFeed?.fetched_at ? new Date(globalFeed.fetched_at).toLocaleString() : 'time unavailable'}.
          Feeds have their own coverage and do not establish that no hazard exists when empty.
        </p>
        <p className="explain">Subnational region metadata is not structured in these feed responses; the region filter only matches a provider-supplied region field. USGS place text is not parsed into an administrative boundary.</p>
        {globalLoading && <p role="status">Loading GDACS and USGS independently…</p>}
        {globalError && <p className="error" role="alert">{globalError}</p>}
        {globalFeed?.cache_status === "HIT" && <p className="explain" role="status">Cached feed; provider fetch timestamps below are unchanged.</p>}
        {globalError && globalFeed && <p className="pill med" role="status">Not current: refresh failed. Showing earlier provider fetch times.</p>}
        {globalFeed && (
          <>
            <div className="formgrid" aria-label="Global feed provider status">
              <div className="kv"><span>Combined feed status</span><span>{globalFeed.status}</span></div>
              {globalFeed.providers.map(provider => (
                <div className="kv" key={provider.provider}>
                  <span>{provider.provider} · fetched {provider.fetched_at ? new Date(provider.fetched_at).toLocaleString() : 'unavailable'}</span>
                  <span>{provider.status} · {provider.records_returned} records</span>
                </div>
              ))}
            </div>
            <p className="explain">{globalFeed.coverage}</p>
          </>
        )}
        <div className="resource-form-grid">
          <label>
            Search events
            <input
              value={feedFilters.search}
              onChange={event => setFeedFilters(current => ({ ...current, search: event.target.value }))}
              placeholder="Title, source, location or country"
            />
          </label>
          <label>
            Hazard type
            <select value={feedFilters.hazard} onChange={event => setFeedFilters(current => ({ ...current, hazard: event.target.value }))}>
              <option value="all">All source event types</option>
              <option value="earthquake">Earthquake</option>
              <option value="flood">Flood</option>
              <option value="storm">Storm / tropical cyclone</option>
              <option value="wildfire">Wildfire</option>
            </select>
          </label>
          <label>
            Country (exact source country)
            <select value={feedFilters.country} onChange={event => setFeedFilters(current => ({ ...current, country: event.target.value }))}>
              <option value="">All countries</option>
              {[...new Set(globalRecords.map(record => record.country).filter(Boolean))].sort().map(country => (
                <option key={country} value={country}>{country}</option>
              ))}
            </select>
          </label>
          <label>
            Region / province (structured source field only)
            <input
              value={feedFilters.region}
              onChange={event => setFeedFilters(current => ({ ...current, region: event.target.value }))}
              placeholder="Only matches source-provided region metadata"
            />
          </label>
          <label>
            Source alert level
            <select value={feedFilters.severity} onChange={event => setFeedFilters(current => ({ ...current, severity: event.target.value }))}>
              <option value="">All source levels</option>
              {sourceSeverities.map(severity => <option key={severity} value={severity}>{severity}</option>)}
            </select>
          </label>
          <label>
            Event time range
            <select value={feedFilters.timeRange} onChange={event => setFeedFilters(current => ({ ...current, timeRange: event.target.value }))}>
              <option value="24h">Past 24 hours</option>
              <option value="7d">Past 7 days</option>
              <option value="30d">Past 30 days</option>
              <option value="all">All feed records</option>
            </select>
          </label>
        </div>
        {globalFeed && visibleGlobalRecords.length === 0 && !globalLoading && (
          <p className="explain" role="status">
            {globalRecords.length
              ? 'No provider records match these filters.'
              : 'No records were returned by the configured feeds. This is not evidence that no hazard exists.'}
          </p>
        )}
        <div className="alerts-grid">
          {visibleGlobalRecords.map(record => (
            <article className="alert-card medium" key={record.id}>
              <div className="alert-card-top">
                <span className="pill">Provider event · not a local authority warning</span>
                <span className="pill">{record.source} · {record.hazard_type || 'event'}</span>
              </div>
              <h3>{record.title}</h3>
              <p className="alert-card-msg">{record.description || record.location || 'Provider description unavailable.'}</p>
              <div className="alert-card-region">
                {record.country || record.location || 'Country/region not structured by source'}
                {record.source_severity ? ` · ${record.source_severity}` : ''}
                {record.source_alert_level ? ` · source level ${record.source_alert_level}` : ''}
              </div>
              <div className="alert-card-time">
                Event {record.event_time ? new Date(record.event_time).toLocaleString() : 'time unavailable'}
                {' · '}Updated {record.source_updated_at ? new Date(record.source_updated_at).toLocaleString() : 'time unavailable'}
                {' · '}Fetched {record.fetched_at ? new Date(record.fetched_at).toLocaleString() : 'time unavailable'}
              </div>
              <p className="explain">Source: {record.attribution}. This feed record has no application acknowledgement or resolution state.</p>
              {record.source_url && <a href={record.source_url} target="_blank" rel="noreferrer">Open original source record</a>}
            </article>
          ))}
        </div>
        {globalFeed?.attribution?.map(source => (
          <p className="explain" key={source.provider}>
            Attribution: <a href={source.url} target="_blank" rel="noreferrer">{source.provider}</a> — {source.license}
          </p>
        ))}
      </section>

      <h3 className="sectitle">Private in-app informational updates</h3>
      <p className="sub">These user-authored notes and saved application records have their own acknowledgement/resolution lifecycle. They are not live hazard monitoring, official warnings, or external notifications.</p>
      <form className="card" onSubmit={submitInformationalAlert}>
        <h3 className="sectitle">Create an informational update</h3>
        <p className="explain">
          This creates a private, user-authored in-app note. It does not assess risk, generate a warning, or notify anyone.
        </p>
        <label htmlFor="informational-alert-title">Title</label>
        <input
          id="informational-alert-title"
          value={draft.title}
          maxLength={160}
          required
          onChange={event => setDraft(current => ({ ...current, title: event.target.value }))}
        />
        <label htmlFor="informational-alert-message">Message</label>
        <textarea
          id="informational-alert-message"
          value={draft.message}
          maxLength={4000}
          required
          rows={3}
          onChange={event => setDraft(current => ({ ...current, message: event.target.value }))}
        />
        <div className="resource-form-grid">
          <label>
            Latitude (optional)
            <input
              type="number"
              min="-90"
              max="90"
              step="any"
              value={draft.latitude}
              onChange={event => setDraft(current => ({ ...current, latitude: event.target.value }))}
            />
          </label>
          <label>
            Longitude (optional)
            <input
              type="number"
              min="-180"
              max="180"
              step="any"
              value={draft.longitude}
              onChange={event => setDraft(current => ({ ...current, longitude: event.target.value }))}
            />
          </label>
        </div>
        <button type="submit" disabled={creating}>{creating ? 'Saving…' : 'Save informational update'}</button>
      </form>
      <div className="card">
        <label htmlFor="alert-status-filter">Filter by status</label>
        <select id="alert-status-filter" value={statusFilter} onChange={event => setStatusFilter(event.target.value)}>
          <option value="all">All statuses</option>
          <option value="active">Active</option>
          <option value="acknowledged">Acknowledged</option>
          <option value="resolved">Resolved</option>
        </select>
      </div>
      {loading && <div className="card">Loading alerts...</div>}
      {error && <div className="card" role="alert">{error}</div>}
      {!loading && !error && visibleAlerts.length === 0 && (
        <div className="card">
          {alerts.length === 0
            ? 'No informational updates are recorded. A missing update is not evidence that no hazard exists.'
            : `No updates with status “${statusFilter}”.`}
        </div>
      )}
      <div className="alerts-grid">
        {visibleAlerts.map(alert => (
          <AlertCard
            key={alert.id}
            alert={alert}
            disabled={updatingAlertId === alert.id}
            onAcknowledge={item => changeStatus(item, 'acknowledged')}
            onResolve={item => changeStatus(item, 'resolved')}
          />
        ))}
      </div>
    </div>
  )
}
