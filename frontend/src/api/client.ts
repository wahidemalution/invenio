import type { components } from './schema.gen'

type S = components['schemas']
export type MetaResponse = S['MetaResponse']
export type ReadyResponse = S['ReadyResponse']
export type ErrorBody = S['ErrorBody']
export type MeResponse = S['MeResponse']
export type LoginResponse = S['LoginResponse']
export type User = S['User']
export type UserDetail = S['UserDetail']
export type Role = S['Role']
export type Site = S['Site']
export type AuditEvent = S['AuditEvent']
export type Page<T> = { items: T[]; next_cursor: string | null }

/** Error carrying the stable API error code, never raw server text. */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly requestId?: string
  readonly field?: string

  constructor(status: number, code: string, message: string, requestId?: string, field?: string) {
    super(message)
    this.status = status
    this.code = code
    this.requestId = requestId
    this.field = field
  }
}

// The CSRF token lives in memory only. It is reloaded from /auth/me after a
// page refresh, so nothing sensitive is kept in browser storage.
let csrfToken = ''
export function setCsrfToken(token: string) { csrfToken = token }

async function send<T>(method: string, path: string, init?: { body?: unknown; signal?: AbortSignal; allowStatus?: number[] }): Promise<T> {
  const headers: Record<string, string> = { Accept: 'application/json' }
  if (init?.body !== undefined) headers['Content-Type'] = 'application/json'
  if (method !== 'GET' && csrfToken) headers['X-CSRF-Token'] = csrfToken
  let res: Response
  try {
    res = await fetch(path, {
      method, credentials: 'same-origin', headers, signal: init?.signal,
      body: init?.body === undefined ? undefined : JSON.stringify(init.body)
    })
  } catch {
    throw new ApiError(0, 'network_error', 'Server tidak dapat dihubungi.')
  }
  if (res.status === 204) return undefined as T
  const body: unknown = await res.json().catch(() => null)
  if (res.ok || init?.allowStatus?.includes(res.status)) return body as T
  const err = (body as ErrorBody | null)?.error
  const field = typeof err?.details?.field === 'string' ? err.details.field : undefined
  throw new ApiError(res.status, err?.code ?? 'http_error', err?.message ?? `Permintaan gagal (HTTP ${res.status}).`, err?.request_id, field)
}

export function getJSON<T>(path: string, init?: { signal?: AbortSignal; allowStatus?: number[] }): Promise<T> {
  return send<T>('GET', path, init)
}

const post = <T>(path: string, body?: unknown) => send<T>('POST', path, { body })
const q = (params: Record<string, string | undefined>) => {
  const s = new URLSearchParams(Object.entries(params).filter((e): e is [string, string] => !!e[1])).toString()
  return s ? `?${s}` : ''
}

export const api = {
  meta: (signal?: AbortSignal) => getJSON<MetaResponse>('/api/v1/meta', { signal }),
  // 503 still carries a typed readiness body, so treat it as data.
  ready: (signal?: AbortSignal) => getJSON<ReadyResponse>('/health/ready', { signal, allowStatus: [503] }),

  me: (signal?: AbortSignal) => getJSON<MeResponse>('/api/v1/auth/me', { signal }),
  login: (username: string, password: string) => post<LoginResponse>('/api/v1/auth/login', { username, password }),
  logout: () => post<void>('/api/v1/auth/logout'),
  verifyMfa: (code: string) => post<{ mfa_verified: boolean }>('/api/v1/auth/mfa/verify', { code }),
  changePassword: (current_password: string, new_password: string) => post<void>('/api/v1/auth/password', { current_password, new_password }),
  setupTotp: () => post<S['TotpSetupResponse']>('/api/v1/auth/mfa/totp/setup'),
  confirmTotp: (code: string) => post<S['RecoveryCodesResponse']>('/api/v1/auth/mfa/totp/confirm', { code }),

  sites: (cursor?: string) => getJSON<Page<Site>>('/api/v1/sites' + q({ limit: '200', cursor })),
  roles: () => getJSON<{ items: Role[] }>('/api/v1/roles'),
  users: (cursor?: string) => getJSON<Page<User>>('/api/v1/users' + q({ limit: '100', cursor })),
  user: (id: string) => getJSON<UserDetail>(`/api/v1/users/${encodeURIComponent(id)}`),
  createUser: (body: S['CreateUserRequest']) => post<User>('/api/v1/users', body),
  resetPassword: (id: string, temporary_password: string) => post<void>(`/api/v1/users/${encodeURIComponent(id)}/password`, { temporary_password }),
  setDisabled: (id: string, disabled: boolean) => post<User>(`/api/v1/users/${encodeURIComponent(id)}/${disabled ? 'disable' : 'enable'}`),
  grantRole: (id: string, role_key: string, site_id: string | null) => post<{ id: string }>(`/api/v1/users/${encodeURIComponent(id)}/grants`, { role_key, site_id }),
  revokeRole: (id: string, grantId: string) => send<void>('DELETE', `/api/v1/users/${encodeURIComponent(id)}/grants/${encodeURIComponent(grantId)}`),
  audit: (cursor?: string) => getJSON<Page<AuditEvent>>('/api/v1/audit' + q({ limit: '50', cursor }))
}
