export function alertLocation(alert) {
  if (!Number.isFinite(alert.latitude) || !Number.isFinite(alert.longitude)) {
    return 'Location unavailable'
  }
  return `${alert.latitude.toFixed(4)}, ${alert.longitude.toFixed(4)}`
}

export function alertTimestamp(alert, field = 'created_at') {
  const raw = alert?.[field]
  if (typeof raw !== 'string') return 'Timestamp unavailable'
  const date = new Date(raw)
  return Number.isNaN(date.getTime()) ? 'Timestamp unavailable' : date.toLocaleString()
}
