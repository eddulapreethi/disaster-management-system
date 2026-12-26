import test from 'node:test'
import assert from 'node:assert/strict'

import {
  dischargeChart,
  fetchRiverForecast,
  riverForecastPresentation,
} from '../src/services/riverForecastService.js'

const day = (river_discharge, period = 'forecast', date = '2026-01-01') => ({
  river_discharge,
  river_discharge_median: river_discharge,
  river_discharge_min: river_discharge,
  river_discharge_max: river_discharge,
  period,
  date,
})

test('chart keeps periods separate, labels forecast boundary, and preserves gaps', () => {
  const chart = dischargeChart([
    day(1, 'past', '2025-12-31'),
    day(2, 'forecast', '2026-01-01'),
    day(null, 'forecast', '2026-01-02'),
    day(4, 'forecast', '2026-01-03'),
  ], 30, 100)
  assert.deepEqual(chart.lines, [
    { period: 'past', points: '0.0,75.0' },
    { period: 'forecast', points: '10.0,50.0' },
    { period: 'forecast', points: '30.0,0.0' },
  ])
  assert.equal(chart.forecastStartX, 10)
  assert.deepEqual(dischargeChart([day(null)], 30, 100).lines, [])
})

test('presentation identifies cached, stale, and unverified data', () => {
  const forecast = { cache_status: 'HIT', fetched_at: '2026-01-01T00:00:00Z', status: 'AVAILABLE' }
  const labels = riverForecastPresentation(forecast, 'offline')
  assert.match(labels.cacheLabel, /Cached response/)
  assert.match(labels.staleLabel, /NOT CURRENT/)
  assert.match(labels.locationMatchLabel, /river, catchment, and gauge identities are not supplied or verified/i)
})

test('mocked service sends bearer auth and rejects missing grid/match metadata', async () => {
  const originalFetch = globalThis.fetch
  const originalStorage = globalThis.localStorage
  globalThis.localStorage = { getItem: () => 'token', removeItem() {} }
  let body = {
    status: 'NO_DATA', location_match_status: 'UNVERIFIED', days: [],
    requested_latitude: 16, requested_longitude: 80, grid_latitude: 16,
    grid_longitude: 80, grid_distance_km: 0, unit: 'm³/s',
    fetched_at: '2026-01-01T00:00:00Z', cache_status: 'HIT', peak: null,
  }
  let request
  globalThis.fetch = async (url, options) => {
    request = { url, options }
    return new Response(JSON.stringify(body), { status: 200 })
  }
  try {
    const location = { latitude: 16, longitude: 80 }
    assert.equal((await fetchRiverForecast(location)).status, 'NO_DATA')
    assert.match(request.url, /forecast_days=30/)
    assert.equal(request.options.headers.get('Authorization'), 'Bearer token')
    body = { status: 'NO_DATA', days: [] }
    await assert.rejects(fetchRiverForecast(location), /incomplete/)
  } finally {
    globalThis.fetch = originalFetch
    globalThis.localStorage = originalStorage
  }
})
