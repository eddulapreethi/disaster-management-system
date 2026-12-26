const LABELS = {
  READY: 'Available',
  AVAILABLE: 'Available',
  STALE: 'Stale',
  NO_SUITABLE_SCENE: 'No suitable scene',
  UNAVAILABLE: 'Unavailable',
  ERROR: 'Error',
  LOADING: 'Loading',
  NOT_REQUESTED: 'Not requested',
  EXCLUDED: 'Excluded from assessment',
  NOT_READY: 'Not ready',
}

function evidenceText(item) {
  if (item.status === 'AVAILABLE' && item.source === 'Open-Meteo') {
    return 'Provider-modelled current weather and daily weather forecast; not local sensor data.'
  }
  if (item.status === 'AVAILABLE' && item.source === 'GloFAS') {
    return 'External grid-based river discharge model forecast; river, catchment, and gauge identity are unverified.'
  }
  if (item.status === 'AVAILABLE' && item.source === 'Sentinel-1') {
    return 'A retrospective satellite scene and experimental low-backscatter candidates; not confirmed floodwater.'
  }
  if (item.source === 'CWC/NWDP') {
    return 'Not included: station identity, measurement units, source timestamps, freshness, and quality are not sufficiently verified.'
  }
  return item.error || 'No current evidence is available from this source.'
}

export default function EnvironmentalEvidenceAssessment({ evidence }) {
  const sources = [
    { source: 'Open-Meteo', status: evidence.weather.status, error: evidence.weather.error },
    { source: 'GloFAS', status: evidence.river.status, error: evidence.river.error },
    { source: 'Sentinel-1', status: evidence.satellite.status, error: evidence.satellite.error },
    { source: 'CWC/NWDP', status: 'EXCLUDED' },
  ]

  return (
    <section className="card" aria-label="Environmental evidence assessment">
      <div className="sectitle">Environmental evidence assessment</div>
      <p className="explain">
        Evidence availability only. Sources are not combined into a flood-risk score, probability, classification, warning, or future DisasterGuard prediction.
      </p>
      {sources.map(item => (
        <div className="kv" key={item.source}>
          <span>{item.source}<small className="explain" style={{ display: 'block' }}>{evidenceText(item)}</small></span>
          <span className={`pill ${['AVAILABLE', 'READY'].includes(item.status) ? 'low' : ['STALE', 'LOADING', 'NO_SUITABLE_SCENE'].includes(item.status) ? 'med' : 'high'}`}>
            {LABELS[item.status] || item.status}
          </span>
        </div>
      ))}
      <p className="explain">
        Weather is provider-modelled, GloFAS is a river-discharge forecast, and Sentinel-1 is a satellite observation.
        Their locations, timestamps, units, and limitations remain source-specific; absence of one source is not inferred from another.
      </p>
    </section>
  )
}
