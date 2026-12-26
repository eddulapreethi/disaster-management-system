const STATUS_LABELS = {
  AVAILABLE: 'AVAILABLE',
  NO_SUITABLE_SCENE: 'NO_SUITABLE_SCENE',
  LOADING: 'LOADING',
  UNAVAILABLE: 'UNAVAILABLE',
  ERROR: 'ERROR',
  STALE: 'STALE',
}

export function satelliteObservationPresentation(observation, { loading = false, error = '' } = {}) {
  const stale = Boolean(error && observation)
  const status = stale
    ? 'STALE'
    : observation?.status || (loading ? 'LOADING' : error ? 'ERROR' : 'NOT_REQUESTED')
  return {
    status,
    statusLabel: STATUS_LABELS[status] || status,
    cacheLabel: observation?.cache_status === 'HIT'
      ? 'CACHED RESULT: original provider retrieval time is preserved; this was not freshly retrieved.'
      : observation?.cache_status === 'COALESCED'
        ? 'Coalesced with an identical in-flight request in this backend process.'
        : '',
    staleLabel: stale
      ? 'NOT CURRENT: refresh failed. Retained scene metadata and geometry are from the earlier provider retrieval.'
      : '',
    loadingLabel: 'Searching Sentinel-1 scenes and screening a bounded image…',
    unavailableLabel: !observation && error ? `Satellite observation unavailable: ${error}` : '',
  }
}
