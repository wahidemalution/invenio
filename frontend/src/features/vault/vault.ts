import { useQuery } from '@tanstack/react-query'
import { api, type VaultAccess, type VaultCredential, type VaultStatus } from '@/api/client'
import type { Tone } from '@/components/status/Status'
import { fetchAll } from '@/features/inventory/shared'

export const credentialStatus: Record<VaultCredential['status'], { tone: Tone; label: string }> = {
  available: { tone: 'healthy', label: 'Available' },
  in_use: { tone: 'unknown', label: 'In use' },
  retired: { tone: 'unknown', label: 'Retired' }
}

export const loginResult: Record<string, { tone: Tone; label: string }> = {
  ok: { tone: 'healthy', label: 'Login succeeded' },
  auth_failed: { tone: 'critical', label: 'Login rejected' },
  permission_denied: { tone: 'warning', label: 'Permission denied' },
  unreadable: { tone: 'critical', label: 'Could not be opened' }
}

export const credentialAddress = (c: Pick<VaultCredential, 'host' | 'port'>) => c.host === null ? null : `${c.host}:${c.port ?? 443}`

/** Available credentials of one site, for the device and BMC forms. */
export function useAvailableCredentials(siteId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['credentials', 'available', siteId],
    queryFn: () => fetchAll(c => api.vaultCredentials({ site_id: siteId, status: 'available' }, c)),
    enabled: enabled && siteId !== ''
  })
}

export const credentialOption = (c: VaultCredential) => ({ value: c.id, label: `${c.label} (${credentialAddress(c) ?? 'no address'})` })

export const callerLabel: Record<string, string> = { api: 'This application', collector: 'Collector', operator: 'Administrator on the server' }

const actions: Record<string, string> = {
  create: 'Credential stored', replace: 'Password or address replaced', rename: 'Label changed', bind: 'Assigned to a device', detach: 'Released from the device before first use',
  retire: 'Retired; the password was erased', import: 'Imported from the previous storage'
}
const refusals: Record<string, string> = {
  release_limited: 'hourly limit reached', credential_retired: 'the credential is retired', credential_not_active: 'no device uses the credential',
  version_conflict: 'an older version was requested', unreadable: 'the stored password could not be opened', not_found: 'unknown credential'
}

/** One log entry in words; unknown codes stay visible as they are. */
export function accessText(a: Pick<VaultAccess, 'action' | 'result' | 'purpose'>): { tone: Tone; text: string } {
  if (a.action !== 'release') return { tone: 'unknown', text: actions[a.action] ?? a.action }
  if (a.result === 'released') return { tone: 'healthy', text: a.purpose === 'test' ? 'Password released for a connection test' : 'Password released for monitoring' }
  return { tone: 'critical', text: `Refused: ${refusals[a.result] ?? a.result}` }
}

const DAY = 86_400_000

/** "In 364 days"; the exact date belongs beside it. */
export function certificateLeft(s: VaultStatus, now: number): string {
  if (s.cert_expires_at === null) return '—'
  const days = Math.floor((Date.parse(s.cert_expires_at) - now) / DAY)
  return days < 0 ? 'Expired' : days === 0 ? 'Today' : `In ${days} ${days === 1 ? 'day' : 'days'}`
}

export function certificateView(s: VaultStatus, now: number): { tone: Tone; label: string } {
  if (s.cert_expires_at === null) return { tone: 'unknown', label: 'Unknown' }
  const left = Date.parse(s.cert_expires_at) - now
  return left <= 0 ? { tone: 'critical', label: 'Expired' } : left < 30 * DAY ? { tone: 'warning', label: 'Expires soon' } : { tone: 'healthy', label: 'Valid' }
}

/** Same limit as the alert rule backup_overdue: 26 hours. */
export function vaultBackupView(s: VaultStatus, now: number): { tone: Tone; label: string } {
  if (s.last_backup_at !== null && now - Date.parse(s.last_backup_at) > 26 * 3_600_000) return { tone: 'critical', label: 'Overdue' }
  if (s.backup_failed) return { tone: 'warning', label: 'Last backup failed' }
  return s.last_backup_at === null ? { tone: 'unknown', label: 'No backup yet' } : { tone: 'healthy', label: 'Succeeded' }
}
