import test from 'node:test'
import assert from 'node:assert/strict'

import { environmentalEvidenceForLocation } from '../src/services/environmentalEvidenceService.js'

test('location changes hide prior weather, GloFAS, and satellite evidence until current results arrive', () => {
  const previous = {
    weather: {
      status: 'READY',
      data: { requestedLatitude: 9.93, requestedLongitude: 76.27 },
    },
    river: {
      status: 'AVAILABLE',
      data: { requested_latitude: 9.93, requested_longitude: 76.27 },
    },
    satellite: {
      status: 'AVAILABLE',
      data: { selected_coordinates: { latitude: 9.93, longitude: 76.27 } },
    },
  }

  const next = environmentalEvidenceForLocation(previous, { latitude: 12.97, longitude: 77.59 })

  for (const source of ['weather', 'river', 'satellite']) {
    assert.equal(next[source].status, 'LOADING')
    assert.equal(next[source].data, undefined)
  }
})

test('current-location evidence remains visible and clearing location resets every source', () => {
  const current = {
    weather: { status: 'STALE', selected_coordinates: { latitude: 12, longitude: 77 }, data: { value: 1 } },
    river: { status: 'NO_DATA', selected_coordinates: { latitude: 12, longitude: 77 }, data: { value: 2 } },
    satellite: { status: 'NO_SUITABLE_SCENE', selected_coordinates: { latitude: 12, longitude: 77 }, data: { value: 3 } },
  }
  assert.equal(environmentalEvidenceForLocation(current, { latitude: 12, longitude: 77 }).weather.data.value, 1)
  assert.deepEqual(environmentalEvidenceForLocation(current, null), {
    weather: { status: 'NOT_REQUESTED' },
    river: { status: 'NOT_REQUESTED' },
    satellite: { status: 'NOT_REQUESTED' },
  })
})
