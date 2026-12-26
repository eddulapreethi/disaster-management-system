import { apiGet, apiPatch, apiPost } from './api.js'

export async function getAlerts(options = {}) {
  const alerts = await apiGet('/alerts', options)
  if (!Array.isArray(alerts)) throw new Error('The alerts response was not a list.')
  return alerts
}

export async function updateAlertStatus(alertId, status) {
  if (!Number.isInteger(alertId) || alertId < 1) {
    throw new Error('Choose a valid alert before changing its status.')
  }
  if (!['acknowledged', 'resolved'].includes(status)) {
    throw new Error('Choose acknowledged or resolved status.')
  }
  return apiPatch(`/alerts/${alertId}`, { status })
}

export async function createInformationalAlert(data) {
  if (!data || typeof data.title !== 'string' || typeof data.message !== 'string') {
    throw new Error('Enter a title and message for the informational update.')
  }
  if (!data.title.trim() || !data.message.trim()) {
    throw new Error('Enter a title and message for the informational update.')
  }
  return apiPost('/alerts/informational', data)
}
