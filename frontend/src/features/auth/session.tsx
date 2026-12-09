import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Navigate, Outlet, useLocation } from 'react-router'
import { api, ApiError, setCsrfToken, type MeResponse } from '@/api/client'

export const meKey = ['auth', 'me'] as const

/** Current session, or null when signed out. Other errors propagate. */
export function useSession() {
  return useQuery({
    queryKey: meKey,
    queryFn: async ({ signal }) => {
      try {
        const me = await api.me(signal)
        setCsrfToken(me.csrf_token)
        return me
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          setCsrfToken('')
          return null
        }
        throw err
      }
    },
    staleTime: 60_000,
    retry: false
  })
}

export function useRefreshSession() {
  const client = useQueryClient()
  return () => client.invalidateQueries({ queryKey: meKey })
}

/** Ends the local view of the session after logout or expiry. */
export function useClearSession() {
  const client = useQueryClient()
  return () => {
    setCsrfToken('')
    client.setQueryData(meKey, null)
    client.removeQueries({ predicate: q => q.queryKey[0] !== 'auth' })
  }
}

export function can(me: MeResponse | null | undefined, permission: string, siteId?: string) {
  const p = me?.permissions.find(x => x.permission === permission)
  if (!p) return false
  return siteId === undefined ? p.all_sites || p.site_ids.length > 0 : p.all_sites || p.site_ids.includes(siteId)
}

/** Initials for the account button; no generated avatar images. */
export function initials(name: string) {
  const parts = name.trim().split(/\s+/).filter(Boolean)
  return ((parts[0]?.[0] ?? '?') + (parts.length > 1 ? parts[parts.length - 1]?.[0] ?? '' : '')).toUpperCase()
}

function SessionState({ children }: { children: React.ReactNode }) {
  return <main className="login"><div className="login-box"><p className="session-state" role="status">{children}</p></div></main>
}

/**
 * Route guard. Sends signed-out users to /login, sessions with a pending
 * second factor back to the MFA step, and users with a forced password
 * change to /ganti-password.
 */
export function RequireSession() {
  const { data: me, isPending, isError, refetch } = useSession()
  const location = useLocation()
  if (isPending) return <SessionState>Memeriksa sesi…</SessionState>
  if (isError) return <SessionState>
    Server tidak dapat dihubungi. <button type="button" className="inline-link" onClick={() => void refetch()}>Coba lagi</button>
  </SessionState>
  if (!me) {
    const next = location.pathname + location.search
    return <Navigate to={`/login${next !== '/' ? `?next=${encodeURIComponent(next)}` : ''}`} replace />
  }
  if (me.session.mfa_pending) return <Navigate to="/login" replace />
  if (me.user.must_change_password) return <Navigate to="/ganti-password" replace />
  return <Outlet />
}
