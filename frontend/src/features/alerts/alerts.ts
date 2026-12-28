import type { Alert, AlertDetail, Health } from '@/api/client'
import type { Tone } from '@/components/status/Status'
import { categoryLabel, formatReading, healthView, NONE, presenceLabel } from '@/features/monitoring/monitoring'
import { channelLabel, errorCodeText, formatBytes, volumeLabel } from '@/features/system/system'
import { formatTime } from '@/lib/time'

export const severityView: Record<Alert['severity'], { tone: Tone; label: string }> = {
  critical: { tone: 'critical', label: 'Critical' }, warning: { tone: 'warning', label: 'Warning' }
}
export const statusLabel: Record<Alert['status'], string> = { open: 'Open', acknowledged: 'Acknowledged', resolved: 'Resolved' }

export const ruleLabel: Record<Alert['rule'], string> = {
  bmc_unreachable: 'BMC unreachable', bmc_auth_failed: 'BMC credentials rejected', bmc_tls_failed: 'BMC certificate mismatch', data_stale: 'Stale data',
  component_critical: 'Critical component', component_warning: 'Component warning', component_missing: 'Component suspected missing',
  inlet_temperature: 'High inlet temperature', collector_offline: 'Collector offline', poll_lag: 'Polling delayed',
  backup_overdue: 'Backup issue', partition_missing: 'Data partition not ready', retention_stalled: 'Data cleanup delayed', storage_low: 'Low disk space', notify_failed: 'Notification delivery failed',
  vault_unavailable: 'Credential vault unavailable', vault_mismatch: 'Credential vault mismatch', vault_refused: 'Credential release refused', vault_certificate: 'Vault certificate expiring'
}

export const historyLabel: Record<AlertDetail['history'][number]['kind'], string> = {
  opened: 'Opened', acknowledged: 'Acknowledged', resolved: 'Resolved', suppressed: 'Suppressed by maintenance', unsuppressed: 'No longer suppressed', severity_changed: 'Severity changed'
}

const evidenceLabel: Record<string, string> = {
  // Display order: what it is, its state, then where and when it was read.
  category: 'Category', slot: 'Slot', serial: 'Serial number', health: 'Health', presence: 'Presence', state_raw: 'BMC-reported state', uri: 'Redfish source', source: 'Redfish source',
  sensor: 'Sensor', values_c: 'Last readings', warn_c: 'Warning threshold', crit_c: 'Critical threshold', observed_at: 'Observed at', last_success_at: 'Last successful read',
  last_seen_at: 'Last seen', consecutive_failures: 'Consecutive failures', monitored_endpoints: 'Monitored BMCs', lag_seconds: 'Delay',
  last_backup_at: 'Last successful backup', error_code: 'Cause', oldest_day: 'Oldest raw data', volume: 'Disk', free_bytes: 'Free space', total_bytes: 'Disk size', channel: 'Channel',
  last_ok_at: 'Vault last answered', expires_at: 'Expires at', count: 'Count'
}

const order = Object.keys(evidenceLabel)
const rank = (key: string) => order.includes(key) ? order.indexOf(key) : order.length

/** Evidence as label/value rows. Unknown keys stay visible under their raw name;
 * the device has its own linked row. */
export function evidenceRows(e: Record<string, unknown>, tz: string): { key: string; label: string; value: string }[] {
  return Object.entries(e).filter(([key]) => key !== 'device').toSorted(([a], [b]) => rank(a) - rank(b)).map(([key, v]) => ({ key, label: evidenceLabel[key] ?? key, value: evidenceValue(key, v, tz) }))
}

function evidenceValue(key: string, v: unknown, tz: string): string {
  if (v === null || v === undefined || v === '') return NONE
  if (key.endsWith('_at') && typeof v === 'string') return formatTime(v, tz)
  if (key.endsWith('_c')) return (Array.isArray(v) ? v : [v]).map(n => formatReading(Number(n), 'Cel')).join(', ')
  if (key.endsWith('_bytes')) return formatBytes(Number(v))
  if (key === 'error_code') return errorCodeText(String(v))
  if (key === 'volume') return volumeLabel[String(v)] ?? String(v)
  if (key === 'channel') return channelLabel[String(v)] ?? String(v)
  if (key === 'lag_seconds') return `${String(v)} ${Number(v) === 1 ? 'second' : 'seconds'}`
  if (key === 'health') return healthView(v as Health)?.label ?? String(v)
  if (key === 'presence') return presenceLabel[String(v)] ?? String(v)
  if (key === 'category') return categoryLabel[String(v)] ?? String(v)
  return typeof v === 'object' ? JSON.stringify(v) : String(v)
}
