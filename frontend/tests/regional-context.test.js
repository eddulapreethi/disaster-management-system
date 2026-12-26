import test from 'node:test'
import assert from 'node:assert/strict'

import { createRegionalContextSnapshot } from '../src/services/regionalContextService.js'

const location = {
  id: 'geo-1',
  display_name: 'Sydney, Australia',
  country: 'Australia',
  latitude: -33.8688,
  longitude: 151.2093,
}

test('regional context keeps observations, historical aggregates, and catalogs distinct', () => {
  const context = createRegionalContextSnapshot({
    location,
    weather: {
      freshnessStatus: 'STALE',
      source: 'Open-Meteo',
      observationTime: '2026-12-22T00:00:00Z',
      fetchedAt: '2026-12-23T00:00:00Z',
      observationAgeSeconds: 86400,
      temperatureC: 22,
      measurementUnits: { temperature_c: '°C' },
    },
    environmental: {
      sources: [{ category: 'hydrological_observation', status: 'STALE', provider: 'NWDP/NWIC CWC' }],
      records: [{
        category: 'hydrological_observation',
        source_record_id: 'station-1',
        geographic_metadata: { station_id: 'station-1', name: 'Gauge 1' },
        observation_time: '2026-12-20T00:00:00Z',
        fetched_at: '2026-12-23T00:00:00Z',
        quality_status: 'PARTIAL',
        freshness_status: 'STALE',
        values: { water_level: 3.2 },
        units: { water_level: 'm' },
      }],
    },
    historical: { summary: { events_by_country: [{ country: 'Australia', count: 12 }] } },
    earthquakes: {
      dataStatus: 'AVAILABLE',
      retrievedAt: new Date('2026-12-23T01:00:00Z'),
      events: [{
        id: 'usgs-1',
        place: 'Regional catalog event',
        magnitude: 4.1,
        eventTime: new Date('2026-12-22T01:00:00Z'),
      }],
    },
  })

  assert.equal(context.selected_location.coordinates.latitude, -33.8688)
  assert.equal(context.weather_current.status, 'STALE')
  assert.equal(context.weather_current.measurement_basis, 'model_derived')
  assert.equal(context.hydrology.records[0].freshness_status, 'STALE')
  assert.equal(context.hydrology.records[0].measurements[0].unit, 'm')
  assert.equal(context.historical_event_aggregate.event_count, 12)
  assert.equal(context.historical_event_aggregate.scope, 'COUNTRY')
  assert.equal(context.earthquake_events.records[0].source_url, null)
  assert.match(context.limitation, /does not calculate risk/)
})

test('regional context reports unavailable and missing sources without substitute observations', () => {
  const context = createRegionalContextSnapshot({
    location,
    errors: {
      weather: Object.assign(new Error('provider timeout'), { status: 504 }),
      environmental: Object.assign(new Error('backend unavailable'), { status: 503 }),
    },
    historical: { summary: { events_by_country: [] } },
    earthquakes: { dataStatus: 'NO_MATCHING_EVENTS', events: [] },
  })

  assert.equal(context.weather_current.status, 'TIMEOUT')
  assert.equal(context.weather_current.measurements.length, 0)
  assert.equal(context.hydrology.status, 'UNAVAILABLE')
  assert.deepEqual(context.hydrology.records, [])
  assert.match(context.hydrology.missing_data[0], /no substitute station/)
  assert.equal(context.earthquake_events.status, 'NO_MATCHING_EVENTS')
  assert.ok(context.missing_data.length > 0)
})
