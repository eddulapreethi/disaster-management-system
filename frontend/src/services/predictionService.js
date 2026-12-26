import { apiGet } from './api.js'

const READINESS_TIMEOUT_MS = 20000

export async function fetchPredictionReadiness(options = {}) {
  const readiness = await apiGet('/data-readiness/ml', {
    timeoutMs: READINESS_TIMEOUT_MS,
    ...options,
  })

  if (
    !readiness
    || !readiness.prediction
    || !readiness.ml_model
    || !readiness.features
    || !readiness.flood_training_data
  ) {
    throw new Error('The backend returned an incomplete flood-prediction readiness response.')
  }

  return readiness
}
