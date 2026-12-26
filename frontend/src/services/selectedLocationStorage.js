import { normalizeLocation } from './location.js'

const STORAGE_KEY = 'disasterguard_selected_location'

function getStorage(storage) {
  if (storage !== undefined) return storage
  try {
    return typeof window === 'undefined' ? null : window.localStorage
  } catch {
    return null
  }
}

function storedLocation(location) {
  return {
    id: typeof location.id === 'string' || typeof location.id === 'number'
      ? location.id
      : null,
    name: location.name,
    admin1: location.admin1,
    admin2: location.admin2,
    country: location.country,
    country_code: location.country_code,
    feature_code: location.feature_code,
    timezone: location.timezone,
    display_name: location.display_name,
    latitude: location.latitude,
    longitude: location.longitude,
    metadata_provider: location.metadata_provider,
  }
}

export function loadSelectedLocation(storage) {
  const target = getStorage(storage)
  if (!target) return null

  let serialized
  try {
    serialized = target.getItem(STORAGE_KEY)
  } catch {
    return null
  }
  if (serialized == null) return null

  try {
    return normalizeLocation(JSON.parse(serialized))
  } catch {
    try {
      target.removeItem(STORAGE_KEY)
    } catch {
      return null
    }
    return null
  }
}

export function saveSelectedLocation(location, storage) {
  const target = getStorage(storage)
  if (!target) return
  const normalized = location == null ? null : normalizeLocation(location)

  try {
    if (normalized == null) {
      target.removeItem(STORAGE_KEY)
      return
    }
    target.setItem(
      STORAGE_KEY,
      JSON.stringify(storedLocation(normalized)),
    )
  } catch {
    return
  }
}
