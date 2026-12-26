function evidenceCoordinates(item) {
  if (Number.isFinite(item?.selected_coordinates?.latitude)
    && Number.isFinite(item?.selected_coordinates?.longitude)) {
    return item.selected_coordinates
  }
  const data = item?.data
  const latitude = data?.requestedLatitude ?? data?.requested_latitude
  const longitude = data?.requestedLongitude ?? data?.requested_longitude
  if (Number.isFinite(latitude) && Number.isFinite(longitude)) return { latitude, longitude }
  if (Number.isFinite(data?.selected_coordinates?.latitude)
    && Number.isFinite(data?.selected_coordinates?.longitude)) {
    return data.selected_coordinates
  }
  return null
}

export function environmentalEvidenceForLocation(evidence, location) {
  const sources = ['weather', 'river', 'satellite']
  if (!location) {
    return Object.fromEntries(sources.map(source => [source, { status: 'NOT_REQUESTED' }]))
  }

  return Object.fromEntries(sources.map(source => {
    const item = evidence?.[source] || { status: 'NOT_REQUESTED' }
    const coordinates = evidenceCoordinates(item)
    if (
      ['LOADING', 'NOT_REQUESTED'].includes(item.status)
      || (coordinates
        && coordinates.latitude === location.latitude
        && coordinates.longitude === location.longitude)
    ) {
      return [source, item]
    }
    return [source, { status: 'LOADING' }]
  }))
}
