import type { ErrorCode } from './types'

const CSRF_HEADER = { 'X-Requested-With': 'line-chat-web' }

const KNOWN_CODES: ReadonlySet<string> = new Set<ErrorCode>([
  'bad_request',
  'unauthenticated',
  'invalid_credentials',
  'not_allowed',
  'forbidden',
  'csrf',
  'not_found',
  'already_claimed',
  'conflict',
  'throttled',
  'ad_unavailable',
  'not_ready',
])

export class ApiError extends Error {
  readonly status: number
  readonly code: ErrorCode
  /** Thai text from the server, if it sent one */
  readonly serverMessage: string | null
  /** seconds, from Retry-After (429) */
  readonly retryAfter: number | null

  constructor(status: number, code: ErrorCode, serverMessage: string | null, retryAfter: number | null = null) {
    super(serverMessage ?? code)
    this.name = 'ApiError'
    this.status = status
    this.code = code
    this.serverMessage = serverMessage
    this.retryAfter = retryAfter
  }
}

export function isApiError(e: unknown, code?: ErrorCode): e is ApiError {
  return e instanceof ApiError && (code === undefined || e.code === code)
}

// The auth layer registers this; any 401 `unauthenticated` sends the user to the login page.
let onUnauthenticated: (() => void) | null = null
export function setUnauthenticatedHandler(fn: (() => void) | null): void {
  onUnauthenticated = fn
}

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null
}

async function toApiError(res: Response): Promise<ApiError> {
  let code: ErrorCode = 'unknown'
  let message: string | null = null
  try {
    const body: unknown = await res.json()
    if (isRecord(body)) {
      if (typeof body.error === 'string' && KNOWN_CODES.has(body.error)) code = body.error as ErrorCode
      if (typeof body.message === 'string' && body.message) message = body.message
    }
  } catch {
    // no JSON body (proxy error page, backend down…)
    if (res.status === 502 || res.status === 504) code = 'network'
  }
  const ra = Number(res.headers.get('Retry-After'))
  return new ApiError(res.status, code, message, Number.isFinite(ra) && ra > 0 ? ra : null)
}

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

async function request<T>(method: Method, path: string, body?: unknown): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (method !== 'GET') Object.assign(headers, CSRF_HEADER)
  if (body !== undefined) headers['Content-Type'] = 'application/json'

  let res: Response
  try {
    res = await fetch(path, {
      method,
      headers,
      credentials: 'same-origin',
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  } catch {
    throw new ApiError(0, 'network', null)
  }

  if (!res.ok) {
    const err = await toApiError(res)
    if (err.code === 'unauthenticated') onUnauthenticated?.()
    throw err
  }
  if (res.status === 204) return undefined as T
  const text = await res.text()
  const data: unknown = text ? JSON.parse(text) : undefined
  return data as T
}

export function get<T>(path: string, query?: Record<string, string | number | null | undefined>): Promise<T> {
  let url = path
  if (query) {
    const params = new URLSearchParams()
    for (const [k, v] of Object.entries(query)) {
      if (v !== null && v !== undefined && v !== '') params.set(k, String(v))
    }
    const qs = params.toString()
    if (qs) url += `?${qs}`
  }
  return request<T>('GET', url)
}

export function post<T>(path: string, body?: unknown): Promise<T> {
  return request<T>('POST', path, body)
}

export function put<T>(path: string, body?: unknown): Promise<T> {
  return request<T>('PUT', path, body)
}

export function patch<T>(path: string, body?: unknown): Promise<T> {
  return request<T>('PATCH', path, body)
}

export function del<T>(path: string): Promise<T> {
  return request<T>('DELETE', path)
}
