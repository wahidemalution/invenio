import type { Freshness, HardwareComponent, Health, PowerState } from '@/api/client'
import type { Tone } from '@/components/status/Status'

export const NONE = '—'
type View = { tone: Tone; label: string }

const health: Record<Health, View> = {
  ok: { tone: 'healthy', label: 'Healthy' },
  warning: { tone: 'warning', label: 'Warning' },
  critical: { tone: 'critical', label: 'Critical' },
  unknown: { tone: 'unknown', label: 'Unknown' }
}
export const healthView = (h: Health | null | undefined): View => h ? health[h] : { tone: 'unknown', label: NONE }

const power: Record<PowerState, View> = {
  on: { tone: 'healthy', label: 'On' },
  off: { tone: 'unknown', label: 'Off' },
  powering_on: { tone: 'warning', label: 'Powering on' },
  powering_off: { tone: 'warning', label: 'Powering off' },
  unknown: { tone: 'unknown', label: 'Unknown' }
}
/** Host power is its own axis: "Off" is not a fault, so it is neutral. */
export const powerView = (p: PowerState | null | undefined): View => p ? power[p] : { tone: 'unknown', label: NONE }

const freshness: Record<Freshness, View> = {
  fresh: { tone: 'healthy', label: 'Fresh' },
  stale: { tone: 'warning', label: 'Stale' },
  never_observed: { tone: 'unknown', label: 'Never observed' }
}
export const freshnessView = (f: Freshness): View => freshness[f]

/** A part the BMC reports as faulty, or that stopped appearing. */
export const needsAttention = (c: HardwareComponent) => c.health === 'critical' || c.health === 'warning' || c.suspected_missing

export const presenceLabel: Record<string, string> = { present: 'Present', absent: 'Absent', not_observed: 'Not observed' }

export const categoryLabel: Record<string, string> = {
  memory: 'RAM', processor: 'Processor', psu: 'Power supply (PSU)', fan: 'Fan', drive: 'Disk', volume: 'RAID volume'
}

export const groupLabel: Record<string, string> = { state: 'Host status', telemetry: 'Telemetry', components: 'Components', events: 'Event log' }

export const completenessLabel: Record<string, string> = { complete: 'Complete', partial: 'Partial', failed: 'Failed', unsupported: 'Unsupported' }

export const readingLabel: Record<string, string> = {
  power_consumed_w: 'Power consumption', current_a: 'Input current', temperature_c: 'Temperature', fan_rpm: 'Fan speed (RPM)', fan_percent: 'Fan speed (%)'
}

export const roleLabel: Record<string, string> = { inlet: 'Inlet', exhaust: 'Exhaust', cpu: 'CPU', other: 'Other' }

export const changeLabel: Record<string, string> = {
  appeared: 'Detected', health_changed: 'Health changed', replaced: 'Replaced', suspected_missing: 'Suspected missing', returned: 'Observed again', retired: 'Removed'
}

export const pollErrorText: Record<string, string> = {
  unreachable: 'BMC did not respond.',
  auth_failed: 'Credentials rejected; monitoring paused for 15 minutes.',
  tls_failed: 'BMC certificate does not match TLS settings.',
  out_of_scope: 'Address outside approved management networks.',
  forbidden_address: 'Address class not allowed.',
  vault_unavailable: 'Credential vault did not answer.',
  release_limited: 'Vault refused the login: hourly limit reached.',
  target_mismatch: 'Vault holds this password for another address.',
  credential_unreadable: 'Stored credentials could not be opened.',
  protocol_error: 'BMC response could not be read.',
  no_system: 'No Redfish system selected.'
}

const unitSuffix: Record<string, string> = { W: ' W', A: ' A', Cel: ' °C', RPM: ' RPM', '%': ' %' }
const num = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 })

/** A reading with its unit. A missing or invalid value is "—", never 0. */
export function formatReading(value: number | null | undefined, unit: string): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return NONE
  return num.format(value) + (unitSuffix[unit] ?? ' ' + unit)
}

export function formatCapacity(mib: number | null | undefined): string {
  if (mib === null || mib === undefined) return NONE
  return mib >= 1024 * 1024 ? num.format(mib / 1024 / 1024) + ' TiB' : num.format(mib / 1024) + ' GiB'
}

/** Refresh while the page is visible; the collector polls state every 30 s. */
export const MONITOR_REFRESH_MS = 15_000
