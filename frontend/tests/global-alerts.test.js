import test from 'node:test'
import assert from 'node:assert/strict'

import {
  classifyLocationScope,
  fetchGlobalAlerts,
  filterGlobalAlerts,
  filterGlobalAlertsByScope,
  haversineDistanceKm,
} from '../src/services/globalAlertService.js'
import { shouldAttachRegionalContext } from '../src/services/assistantContext.js'
import { normalizeLocation } from '../src/services/location.js'

const records = [
  {
    id: 'GDACS:EQ:1',
    source: 'GDACS',
    hazard_type: 'EQ',
    country: 'France',
    region: null,
    latitude: 48.8566,
    longitude: 2.3522,
    event_time: '2024-01-01T12:00:00Z',
    source_alert_level: 'Orange',
    title: 'Earthquake notice',
  },
  {
    id: 'USGS:us1',
    source: 'USGS',
    hazard_type: 'earthquake',
    country: null,
    latitude: 48.9,
    longitude: 2.4,
    event_time: '2024-01-01T13:00:00Z',
    source_alert_level: null,
    title: 'M 2.1 event',
  },
  {
    id: 'GDACS:TC:2',
    source: 'GDACS',
    hazard_type: 'TC',
    country: 'Japan',
    latitude: 35.6762,
    longitude: 139.6503,
    event_time: '2024-01-01T13:00:00Z',
    source_alert_level: 'Green',
    title: 'Cyclone notice',
  },
]

test('location scope uses geocoder feature codes and preserves metadata through normalization', () => {
  const country = normalizeLocation({
    name: 'France',
    country: 'France',
    country_code: 'FR',
    feature_code: 'PCLI',
    latitude: 46,
    longitude: 2,
  })
  assert.equal(country.feature_code, 'PCLI')
  assert.equal(country.country_code, 'FR')
  assert.equal(classifyLocationScope(country).type, 'country')
  assert.equal(classifyLocationScope({ feature_code: 'ADM1', latitude: 1, longitude: 1 }).type, 'administrative_area')
  assert.equal(classifyLocationScope({ feature_code: 'PPL', latitude: 1, longitude: 1 }).type, 'city')
})

test('global and country scope preserve source geography without implying unsupported USGS country coverage', () => {
  assert.equal(filterGlobalAlertsByScope(records, null).records.length, 3)
  const scoped = filterGlobalAlertsByScope(records, {
    feature_code: 'PCLI',
    country: 'France',
    latitude: 46,
    longitude: 2,
  })
  assert.equal(scoped.supported, true)
  assert.deepEqual(scoped.records.map(record => record.id), ['GDACS:EQ:1'])
  assert.match(scoped.description, /USGS country polygons are not supplied/)
})

test('administrative-area scope is explicitly unsupported rather than approximated from its centroid', () => {
  const scoped = filterGlobalAlertsByScope(records, {
    feature_code: 'ADM1',
    latitude: 48,
    longitude: 2,
  })
  assert.equal(scoped.supported, false)
  assert.deepEqual(scoped.records, [])
})

test('point and city scopes use actual source coordinates within a labeled 25 km radius', () => {
  const scoped = filterGlobalAlertsByScope(records, {
    feature_code: 'PPL',
    latitude: 48.8566,
    longitude: 2.3522,
  })
  assert.equal(scoped.supported, true)
  assert.deepEqual(scoped.records.map(record => record.id), ['GDACS:EQ:1', 'USGS:us1'])
  assert.match(scoped.description, /within 25 km/)
  assert.ok(haversineDistanceKm(
    { latitude: 0, longitude: 0 },
    { latitude: 0, longitude: 1 },
  ) > 100)
})

test('alert filters use structured country, region, source severity, hazard and event time fields', () => {
  const filtered = filterGlobalAlerts(records, {
    country: 'France',
    region: 'Île-de-France',
    severity: 'Orange',
    hazard: 'earthquake',
    timeRange: '7d',
  }, new Date('2024-01-02T00:00:00Z'))
  assert.deepEqual(filtered, [])
  const exact = filterGlobalAlerts(
    [{ ...records[0], region: 'Île-de-France' }],
    { country: 'France', region: 'Île-de-France', severity: 'orange', hazard: 'earthquake', timeRange: '7d' },
    new Date('2024-01-02T00:00:00Z'),
  )
  assert.equal(exact.length, 1)
})

test('assistant context is optional and attached only to relevant questions about its own location', () => {
  const location = { name: 'Paris', country: 'France' }
  assert.equal(shouldAttachRegionalContext('What is a flood?', location), false)
  assert.equal(shouldAttachRegionalContext('What is the latest weather?', location), true)
  assert.equal(shouldAttachRegionalContext('Any river level near here?', location), true)
  assert.equal(shouldAttachRegionalContext('What is the latest weather in Tokyo?', location), false)
  assert.equal(shouldAttachRegionalContext('What is the latest weather?', null), false)
})

test('global feed client uses the authenticated endpoint and rejects incomplete response shapes', async () => {
  const originalFetch = globalThis.fetch
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  let requestUrl = ''
  let requestHeaders
  globalThis.localStorage = { getItem: key => key === 'disasterguard_access_token' ? 'test-token' : null }
  globalThis.fetch = async (url, options) => {
    requestUrl = String(url)
    requestHeaders = options.headers
    return new Response(JSON.stringify({
      status: 'READY',
      records: [],
      providers: [],
      fetched_at: '2024-01-01T00:00:00Z',
    }), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }
  try {
    const response = await fetchGlobalAlerts()
    assert.equal(response.status, 'READY')
    assert.match(requestUrl, /\/api\/alerts\/global$/)
    assert.equal(requestHeaders.get('Authorization'), 'Bearer test-token')
    globalThis.fetch = async () => new Response(JSON.stringify({ records: [] }), { status: 200 })
    await assert.rejects(fetchGlobalAlerts(), /incomplete response/)
  } finally {
    globalThis.fetch = originalFetch
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
    else delete globalThis.localStorage
  }
})
