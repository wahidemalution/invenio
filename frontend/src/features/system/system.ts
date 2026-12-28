import type { SystemStatus } from '@/api/client'
import type { Tone } from '@/components/status/Status'

export const volumeLabel: Record<string, string> = { database: 'Database disk', backup: 'Backup disk' }
export const channelLabel: Record<string, string> = { webhook: 'Webhook', email: 'Email' }
export const roleLabel: Record<string, string> = { collector: 'Collector', worker: 'Worker' }

const units = ['B', 'KB', 'MB', 'GB', 'TB']
const number = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 })
/** Binary sizes with the unit names people know. */
export function formatBytes(n: number): string {
  let i = 0
  while (n >= 1024 && i < units.length - 1) { n /= 1024; i++ }
  return `${number.format(n)} ${units[i]}`
}

const codes: Record<string, string> = {
  dump_failed: 'Database dump did not complete', verify_failed: 'Backup failed verification', write_failed: 'Could not write file; check disk space',
  empty_file: 'Backup file is empty', recipient_missing: 'Backup encryption key missing', interrupted: 'Interrupted before completion', restored_from_backup: 'Interrupted by database restore',
  timeout: 'No response', unreachable: 'Destination server unreachable', tls_failed: 'Destination certificate not trusted',
  starttls_missing: 'Email server does not support encryption', smtp_auth_failed: 'Email server login rejected'
}
/** English text for a stable error code; an unknown code stays visible. */
export function errorCodeText(code: string): string {
  const http = /^(http|smtp)_(\d{3})$/.exec(code)
  if (http) return `Rejected by destination (code ${http[2]})`
  return codes[code] ?? code
}

const HOUR = 3600_000
const MAX_AGE_H = 26

/** Same limits as the backup_overdue alert rule. */
export function backupView(s: Pick<SystemStatus, 'last_good_backup_at' | 'backups'>, now: number): { tone: Tone; label: string; age: string } {
  const last = s.last_good_backup_at ? Date.parse(s.last_good_backup_at) : null
  const age = last === null ? 'Never' : ageText(now - last)
  if (last !== null && now - last > MAX_AGE_H * HOUR) return { tone: 'critical', label: 'Overdue', age }
  const newest = s.backups.find(b => b.status !== 'running')
  if (newest?.status === 'failed') return { tone: last === null ? 'critical' : 'warning', label: 'Last attempt failed', age }
  if (last === null) return { tone: 'unknown', label: 'No backup yet', age }
  return { tone: 'healthy', label: 'Healthy', age }
}

export function ageText(ms: number): string {
  const min = Math.max(0, Math.floor(ms / 60_000))
  const ago = (n: number, unit: string) => `${n} ${unit}${n === 1 ? '' : 's'} ago`
  if (min < 1) return 'Just now'
  if (min < 60) return ago(min, 'minute')
  if (min < 48 * 60) return ago(Math.floor(min / 60), 'hour')
  return ago(Math.floor(min / 1440), 'day')
}

const STALE_MS = 10 * 60_000
/** Same limits as the storage_low alert rule. An old measurement proves nothing. */
export function storageView(v: SystemStatus['storage'][number], now: number): { tone: Tone; label: string; freePct: number } {
  const free = v.free_bytes / v.total_bytes
  const freePct = Math.floor(free * 100)
  if (now - Date.parse(v.checked_at) > STALE_MS) return { tone: 'unknown', label: 'Stale data', freePct }
  if (free < .07) return { tone: 'critical', label: 'Critically low', freePct }
  if (free < .15) return { tone: 'warning', label: 'Low', freePct }
  return { tone: 'healthy', label: 'Sufficient', freePct }
}

export function channelView(c: SystemStatus['channels'][number]): { tone: Tone; label: string } {
  if (!c.enabled) return { tone: 'unknown', label: 'Disabled' }
  if (c.last_failure_at && (!c.last_success_at || c.last_failure_at > c.last_success_at)) return { tone: 'critical', label: 'Delivery failed' }
  return c.last_success_at ? { tone: 'healthy', label: 'Enabled' } : { tone: 'unknown', label: 'Enabled, never sent' }
}

const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' })
/** A calendar day such as 2026-12-01, without a time. */
export function dayText(d: string): string { return day.format(new Date(d + 'T00:00:00Z')) }
