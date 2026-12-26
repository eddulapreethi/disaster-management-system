import test from 'node:test'
import assert from 'node:assert/strict'

import { filterResources } from '../src/services/resourcePresentation.js'

const resources = [
  { id: 1, name: 'North water depot', resource_type: 'water', unit: 'litres', status: 'available' },
  { id: 2, name: 'Medical kit store', resource_type: 'medical', unit: 'kits', status: 'unavailable' },
  { id: 3, name: 'South water depot', resource_type: 'water', unit: 'litres', status: 'depleted' },
]

test('resource filtering combines case-insensitive text, category, and availability', () => {
  assert.deepEqual(
    filterResources(resources, { query: 'WATER', type: 'water', status: 'available' }).map(item => item.id),
    [1],
  )
  assert.deepEqual(
    filterResources(resources, { type: 'water', status: 'depleted' }).map(item => item.id),
    [3],
  )
  assert.deepEqual(
    filterResources(resources, { query: 'kits', status: 'unavailable' }).map(item => item.id),
    [2],
  )
})

test('resource filtering handles empty and malformed collections without inventing matches', () => {
  assert.deepEqual(filterResources([], { query: 'water' }), [])
  assert.deepEqual(filterResources(null), [])
  assert.deepEqual(filterResources(resources, { query: 'no matching resource' }), [])
})
