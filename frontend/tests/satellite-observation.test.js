import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

import {
  createSatelliteRequestSequence,
  fetchSentinel1Observation,
} from '../src/services/satelliteService.js'
import { satelliteObservationPresentation } from '../src/services/satelliteObservationPresentation.js'

const location = { latitude: 12.3, longitude: 77.6 }

function observation(status = 'NO_SUITABLE_SCENE') {
  return {
    status,
    selected_coordinates: location,
    scenes: [],
    method_limitations: ['No scene result does not indicate no flooding.'],
    cache_status: 'MISS',
    possible_inundation_geometry: null,
    validation_status: 'NOT_VALIDATED_AGAINST_REFERENCE_OBSERVATIONS',
    ...(status === 'AVAILABLE' && {
      processing_status: 'CANDIDATE_SCREENING_COMPLETE_NOT_FLOOD_VALIDATED',
      acquisition_time: '2026-01-01T00:00:00Z',
      scene: { scene_id: 'S1-test' },
      scene_match_status: 'ACQUISITION_TIME_VERIFIED_FILTERS_REQUESTED_CATALOG_ITEM_ID_UNVERIFIED',
      process_source_metadata: {
        acquisition_time: '2026-01-01T00:00:00Z',
        source_tile_count: 1,
      },
      spatial_coverage: { bbox: [77.5, 12.2, 77.7, 12.4] },
    }),
  }
}

test('satellite client sends the selected coordinates and validates the no-scene status', async () => {
  const originalFetch = globalThis.fetch
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  let requestUrl = ''
  let requestHeaders
  globalThis.localStorage = { getItem: () => 'test-token', removeItem() {} }
  globalThis.fetch = async (url, options) => {
    requestUrl = String(url)
    requestHeaders = options.headers
    return new Response(JSON.stringify(observation()), { status: 200 })
  }
  try {
    const result = await fetchSentinel1Observation(location)
    assert.equal(result.status, 'NO_SUITABLE_SCENE')
    assert.match(requestUrl, /latitude=12\.3/)
    assert.match(requestUrl, /longitude=77\.6/)
    assert.equal(requestHeaders.get('Authorization'), 'Bearer test-token')
    await assert.rejects(fetchSentinel1Observation({ latitude: 91, longitude: 0 }), /latitude/i)
  } finally {
    globalThis.fetch = originalFetch
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
    else delete globalThis.localStorage
  }
})

test('satellite client keeps unavailable provider failures explicit', async () => {
  const originalFetch = globalThis.fetch
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  globalThis.localStorage = { getItem: () => null, removeItem() {} }
  globalThis.fetch = async () => new Response(
    JSON.stringify({ detail: { status: 'UNAVAILABLE', message: 'Copernicus configuration is unavailable.' } }),
    { status: 503 },
  )
  try {
    await assert.rejects(
      fetchSentinel1Observation(location),
      error => error.status === 503 && /configuration is unavailable/.test(error.message),
    )
  } finally {
    globalThis.fetch = originalFetch
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
    else delete globalThis.localStorage
  }
})

test('satellite observation presentation distinguishes loading, cached, stale, and unavailable states', () => {
  assert.equal(satelliteObservationPresentation(null, { loading: true }).statusLabel, 'LOADING')
  const cached = { ...observation('AVAILABLE'), cache_status: 'HIT', retrieval_time: '2026-01-01T00:00:00Z' }
  const cachedView = satelliteObservationPresentation(cached)
  assert.match(cachedView.cacheLabel, /CACHED RESULT/)
  assert.match(cachedView.cacheLabel, /not freshly retrieved/)
  const staleView = satelliteObservationPresentation(cached, { error: 'refresh failed' })
  assert.equal(staleView.status, 'STALE')
  assert.match(staleView.staleLabel, /NOT CURRENT/)
  assert.equal(
    satelliteObservationPresentation(null, { error: 'provider unavailable' }).status,
    'ERROR',
  )
  assert.equal(satelliteObservationPresentation(observation()).status, 'NO_SUITABLE_SCENE')
})

test('location changes can invalidate prior in-flight satellite requests', () => {
  const sequence = createSatelliteRequestSequence()
  const oldRequest = sequence.next()
  const newRequest = sequence.next()
  assert.equal(sequence.isCurrent(oldRequest), false)
  assert.equal(sequence.isCurrent(newRequest), true)
  sequence.invalidate()
  assert.equal(sequence.isCurrent(newRequest), false)
})

test('satellite client rejects an observation without matched Process tile provenance', async () => {
  const originalFetch = globalThis.fetch
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  globalThis.localStorage = { getItem: () => 'test-token', removeItem() {} }
  globalThis.fetch = async () => new Response(JSON.stringify({
    ...observation('AVAILABLE'),
    scene_match_status: 'TIME_AND_AOI_MATCHED_NOT_ITEM_PINNED',
  }), { status: 200 })
  try {
    await assert.rejects(
      fetchSentinel1Observation(location),
      /incomplete or overstated/,
    )
  } finally {
    globalThis.fetch = originalFetch
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
    else delete globalThis.localStorage
  }
})

test('satellite map legend distinguishes candidates, invalid pixels, selected point, and scene footprint', async () => {
  const component = await readFile(
    new URL('../src/components/SatelliteObservationCard.jsx', import.meta.url),
    'utf8',
  )
  assert.match(component, /Experimental low-backscatter candidates — not confirmed water or flood extent\./)
  assert.match(component, /Magenta areas: invalid or missing VV raster pixels\./)
  assert.match(component, /Blue marker: selected coordinate\./)
  assert.match(component, /Catalog scene footprint, not a pixel rendering\./)
})
