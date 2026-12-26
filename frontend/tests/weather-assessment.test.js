import test from 'node:test'
import assert from 'node:assert/strict'

import { fetchOnDemandWeather } from '../src/services/weatherService.js'

const reading = overrides => ({
  temperature_c: 10,
  precipitation_mm: 0,
  wind_speed_kmh: 4,
  observation_time: new Date().toISOString(),
  fetched_at: new Date().toISOString(),
  freshness_status: 'READY',
  forecast_model_status: 'PROVIDER_MODEL_FORECAST',
  daily_forecast: [
    {
      date: '2026-10-06',
      temperature_2m_min: null,
      temperature_2m_max: 15,
      precipitation_sum: null,
      precipitation_probability_max: 20,
    },
    {
      date: '2026-10-07',
      temperature_2m_min: 7,
      temperature_2m_max: 15,
      precipitation_sum: 0,
      precipitation_probability_max: 0,
    },
  ],
  ...overrides,
})

async function withFetch(response, callback) {
  const originalFetch = globalThis.fetch
  const originalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  let url = ''
  globalThis.localStorage = { getItem: () => 'test-token', removeItem() {} }
  globalThis.fetch = async requestUrl => {
    url = String(requestUrl)
    return new Response(JSON.stringify(response), { status: 200 })
  }
  try {
    await callback(() => url)
  } finally {
    globalThis.fetch = originalFetch
    if (originalStorage) Object.defineProperty(globalThis, 'localStorage', originalStorage)
    else delete globalThis.localStorage
  }
}

test('weather assessment requests the selected coordinate and preserves missing forecast values', async () => {
  await withFetch(reading(), async getUrl => {
    const result = await fetchOnDemandWeather({ latitude: 9.9, longitude: 76.2 }, { includeForecast: true })
    assert.match(getUrl(), /\/api\/weather\/assessment\?/)
    assert.match(getUrl(), /latitude=9\.9/)
    assert.equal(result.dailyForecast[0].precipitation_sum, null)
    assert.equal(result.dailyForecast[0].temperature_2m_min, null)
    assert.equal(result.forecastModelStatus, 'PROVIDER_MODEL_FORECAST')
  })
})

test('weather assessment rejects missing, duplicate, unordered, and impossible forecast dates', async t => {
  for (const dates of [
    [],
    ['2026-10-06', '2026-10-06'],
    ['2026-10-07', '2026-10-06'],
    ['2026-02-30', '2026-03-01'],
  ]) {
    await t.test(JSON.stringify(dates), async () => {
      await withFetch(reading({
        daily_forecast: reading().daily_forecast.map((day, index) => ({ ...day, date: dates[index] })),
      }), async () => {
        await assert.rejects(
          fetchOnDemandWeather({ latitude: 9.9, longitude: 76.2 }, { includeForecast: true }),
          /invalid or incomplete daily forecast/,
        )
      })
    })
  }
})
