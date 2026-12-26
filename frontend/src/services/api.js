// Base fetch wrapper for the FastAPI backend.
export const API_BASE = import.meta.env?.VITE_API_BASE || 'http://localhost:8000'

const TOKEN_KEY = 'disasterguard_access_token'
const USER_KEY = 'disasterguard_user'
const ASSISTANT_HISTORY_KEY = 'disasterguard_assistant_messages'
const ASSISTANT_DRAFT_KEY = 'disasterguard_assistant_draft'

function clearSession() {
  localStorage.removeItem(TOKEN_KEY)
  localStorage.removeItem(USER_KEY)
  sessionStorage.removeItem('disasterguard_latest_prediction')
  sessionStorage.removeItem('disasterguard_last_simulation')
  sessionStorage.removeItem(ASSISTANT_HISTORY_KEY)
  sessionStorage.removeItem(ASSISTANT_DRAFT_KEY)
}

function endpointUrl(path) {
  const normalized = path.startsWith('/') ? path : `/${path}`
  return normalized === '/' ? `${API_BASE}/` : `${API_BASE}/api${normalized}`
}

function formatApiDetail(detail, fallback) {
  if (typeof detail === 'string' && detail.trim()) return detail
  if (detail && typeof detail === 'object' && typeof detail.message === 'string' && detail.message.trim()) {
    return detail.message
  }
  if (Array.isArray(detail)) {
    const messages = detail
      .filter(item => item && typeof item === 'object' && typeof item.msg === 'string')
      .map(item => {
        const location = Array.isArray(item.loc)
          ? item.loc.filter(part => part !== 'body' && typeof part === 'string').join('.')
          : ''
        return location ? `${location}: ${item.msg}` : item.msg
      })
    if (messages.length) return messages.join('; ')
  }
  return fallback
}

async function request(path, options = {}, responseType = 'json') {
  const { timeoutMs = 8000, signal: requestSignal, ...fetchOptions } = options
  const headers = new Headers(options.headers || {})
  const token = localStorage.getItem(TOKEN_KEY)
  if (token) headers.set('Authorization', `Bearer ${token}`)
  if (options.body && !(options.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json')
  }

  const timeoutSignal = AbortSignal.timeout(timeoutMs)
  const signal = requestSignal
    ? AbortSignal.any([requestSignal, timeoutSignal])
    : timeoutSignal
  const response = await fetch(endpointUrl(path), { ...fetchOptions, signal, headers })
  if (!response.ok) {
    const normalizedPath = path.replace(/^\/+/, '')
    if (response.status === 401 && !normalizedPath.startsWith('auth/')) {
      clearSession()
      if (window.location.pathname !== '/login') {
        window.location.replace('/login')
      }
    }

    let detail = `${response.status} ${response.statusText}`
    try {
      const payload = await response.json()
      detail = formatApiDetail(payload?.detail, detail)
    } catch {
      // Keep the HTTP status when the response isn't JSON.
    }
    const error = new Error(detail)
    error.status = response.status
    throw error
  }
  if (response.status === 204) return null
  if (responseType === 'blob') {
    return { blob: await response.blob(), headers: response.headers }
  }
  return response.json()
}

export function apiGet(path, opts = {}) {
  return request(path, opts)
}

export function apiGetBlob(path, opts = {}) {
  return request(path, opts, 'blob')
}

export function apiPost(path, body, opts = {}) {
  return request(path, { ...opts, method: 'POST', body: JSON.stringify(body) })
}

export function apiPatch(path, body, opts = {}) {
  return request(path, { ...opts, method: 'PATCH', body: JSON.stringify(body) })
}

export function apiDelete(path, opts = {}) {
  return request(path, { ...opts, method: 'DELETE' })
}

export async function checkBackend() {
  try {
    await apiGet('/')
    return true
  } catch {
    return false
  }
}
