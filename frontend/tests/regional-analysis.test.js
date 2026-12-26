import test from 'node:test'
import assert from 'node:assert/strict'

import {
  buildRegionalEarthquakeBounds,
  createRegionalAnalysisSnapshot,
} from '../src/services/regionalAnalysisService.js'

test('regional earthquake bounds support both hemispheres and cross the dateline safely', () => {
  assert.deepEqual(buildRegionalEarthquakeBounds({ latitude: -33.8, longitude: 151.2 }), {
    west: 150.7,
    south: -34.3,
    east: 151.7,
    north: -33.3,
  })
  assert.deepEqual(buildRegionalEarthquakeBounds({ latitude: 10, longitude: 179.9 }), {
    west: 179.4,
    south: 9.5,
    east: -179.6,
    north: 10.5,
  })
  assert.deepEqual(buildRegionalEarthquakeBounds({ latitude: 90, longitude: -180 }), {
    west: 179.5,
    south: 89.5,
    east: -179.5,
    north: 90,
  })
})

test('regional earthquake bounds reject invalid selected coordinates', () => {
  assert.throws(
    () => buildRegionalEarthquakeBounds({ latitude: 91, longitude: 0 }),
    /valid WGS 84 coordinates/,
  )
  assert.throws(
    () => buildRegionalEarthquakeBounds({ latitude: 0, longitude: Number.NaN }),
    /valid WGS 84 coordinates/,
  )
})

test('regional snapshot keeps stale and missing observations explicit and excludes forecasts', () => {
  const snapshot = createRegionalAnalysisSnapshot({
    location: {
      id: 'place-1',
      display_name: 'Sydney, Australia',
      country: 'Australia',
      latitude: -33.8688,
      longitude: 151.2093,
    },
    weatherState: {
      status: 'STALE',
      data: {
        temperatureC: 18.2,
        humidityPercent: null,
        precipitationMm: 0,
        rainMm: null,
        windKmh: 10,
        pressureHpa: null,
        observationTime: '2026-03-01T10:00:00Z',
        fetchedAt: '2026-03-01T10:10:00Z',
        observationAgeSeconds: 600,
        latitude: -33.87,
        longitude: 151.21,
        requestedLatitude: -33.8688,
        requestedLongitude: 151.2093,
        measurementUnits: { temperature_c: '°C', precipitation_mm: 'mm', wind_speed_kmh: 'km/h' },
        provenance: { provider: 'Open-Meteo' },
      },
    },
    environmentalState: {
      status: 'AVAILABLE',
      data: {
        checked_at: '2026-03-01T10:10:00Z',
        filters: { radius_km: 25 },
        sources: [{
          category: 'hydrological_observation',
          provider: 'NWDP/NWIC CWC',
          status: 'STALE',
          details: 'Stored observations are stale.',
        }],
        records: [{
          category: 'hydrological_observation',
          provider: 'NWDP/NWIC CWC',
          source_record_id: 17,
          geographic_metadata: { station_id: 'internal-17', station_id_is_internal: true },
          latitude: -33.9,
          longitude: 151.2,
          observation_time: '2026-02-28T08:00:00Z',
          fetched_at: '2026-03-01T10:00:00Z',
          quality_status: 'UNVERIFIED',
          freshness_status: 'STALE',
          values: { water_level: 2.4, discharge: null },
          units: { water_level: 'm', discharge: 'm3/s' },
          validation_findings: ['Station datum is unverified.'],
          canonical_record: { contract_version: '1.0' },
        }],
      },
    },
    earthquakeState: { status: 'NO_MATCHING_EVENTS', data: { events: [] }, bounds: { west: 150, east: 152 } },
    historicalAnalytics: {
      summary: { events_by_country: [{ country: 'Australia', count: 12 }] },
    },
  })

  assert.equal(snapshot.contract_version, '1.0')
  assert.equal(snapshot.selected_location.identifier, 'place-1')
  assert.equal(snapshot.selected_location.coordinates.coordinate_reference_system, 'OGC:CRS84')
  assert.equal(snapshot.observations.weather_current.status, 'STALE')
  assert.equal(snapshot.observations.weather_current.measurement_basis, 'model_derived')
  assert.deepEqual(snapshot.observations.weather_current.missing_fields, ['humidity_percent', 'rain_mm', 'pressure_hpa'])
  assert.equal(snapshot.observations.hydrology.records[0].freshness_status, 'STALE')
  assert.deepEqual(snapshot.observations.hydrology.records[0].missing_fields, ['discharge'])
  assert.equal(snapshot.historical_event_aggregate.event_count, 12)
  assert.deepEqual(snapshot.forecasts.records, [])
  assert.equal(snapshot.forecasts.status, 'NOT_REQUESTED')
  assert.equal(snapshot.prediction_readiness.status, 'NOT_CHECKED')
})

test('regional snapshot distinguishes unmatched stored data and country aggregates', () => {
  const snapshot = createRegionalAnalysisSnapshot({
    location: { latitude: 40.7, longitude: -74, country: 'United States' },
    environmentalState: {
      status: 'NO_MATCHING_STORED_RECORDS',
      data: {
        sources: [{
          category: 'hydrological_observation',
          status: 'NO_MATCHING_STORED_RECORDS',
          details: 'No matching stored records.',
        }],
        records: [],
      },
    },
    historicalAnalytics: {
      summary: { events_by_country: [{ country: 'United States of America', count: 20 }] },
    },
  })

  assert.equal(snapshot.observations.hydrology.status, 'NO_MATCHING_STORED_RECORDS')
  assert.equal(snapshot.observations.hydrology.records.length, 0)
  assert.equal(snapshot.historical_event_aggregate.status, 'NO_EXACT_COUNTRY_MATCH')
  assert.equal(snapshot.historical_event_aggregate.event_count, null)
  assert.equal(snapshot.observations.weather_current.status, 'UNAVAILABLE')
  assert.ok(snapshot.missing_data.hydrology[0].includes('no substitute'))
})
