import type { components } from './schema.gen'

export type MetaResponse = components['schemas']['MetaResponse']
export type ReadyResponse = components['schemas']['ReadyResponse']
export type ErrorBody = components['schemas']['ErrorBody']

/** Error carrying the stable API error code, never raw server text. */
export class ApiError extends Error {
  readonly status: number
  readonly code: string
  readonly requestId?: string

  constructor(status: number, code: string, message: string, requestId?: string) {
    super(message)
    this.status = status
    this.code = code
    this.requestId = requestId
  }
}

/**
 * Same-origin JSON fetch. Credentials are cookies (M1); no tokens are kept in
 * browser storage.
 */
export async function getJSON<T>(path: string, init?: { signal?: AbortSignal; allowStatus?: number[] }): Promise<T> {
  let res: Response
  try {
    res = await fetch(path, { credentials: 'same-origin', headers: { Accept: 'application/json' }, signal: init?.signal })
  } catch {
    throw new ApiError(0, 'network_error', 'Server tidak dapat dihubungi.')
  }
  const body: unknown = await res.json().catch(() => null)
  if (res.ok || init?.allowStatus?.includes(res.status)) return body as T
  const err = (body as ErrorBody | null)?.error
  throw new ApiError(res.status, err?.code ?? 'http_error', err?.message ?? `Permintaan gagal (HTTP ${res.status}).`, err?.request_id)
}

export const api = {
  meta: (signal?: AbortSignal) => getJSON<MetaResponse>('/api/v1/meta', { signal }),
  // 503 still carries a typed readiness body, so treat it as data.
  ready: (signal?: AbortSignal) => getJSON<ReadyResponse>('/health/ready', { signal, allowStatus: [503] })
}
