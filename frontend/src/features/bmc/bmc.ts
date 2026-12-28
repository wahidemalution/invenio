import { ApiError, type BmcConnectivity, type BmcEndpoint, type BmcImportRow, type BmcJob, type BmcTestResult } from '@/api/client'
import type { Tone } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'

export const NONE = '—'
/** Rows per page of the BMC Connections lists. */
export const PAGE_SIZE = 15

const statusMap: Record<BmcEndpoint['status'], { tone: Tone; label: string }> = {
  pending: { tone: 'unknown', label: 'Pending test' },
  testing: { tone: 'warning', label: 'Testing' },
  failed: { tone: 'critical', label: 'Failed' },
  needs_review: { tone: 'warning', label: 'Needs review' },
  ready: { tone: 'healthy', label: 'Ready' }
}

export const isJobActive = (job?: BmcJob | null) => job?.status === 'queued' || job?.status === 'running'

/** Endpoint status as colour plus text. A queued or running job reads as "Testing". */
export function statusView(e: Pick<BmcEndpoint, 'status' | 'last_job'>): { tone: Tone; label: string } {
  if (isJobActive(e.last_job)) return { tone: 'warning', label: 'Testing' }
  return statusMap[e.status]
}

const connectivityMap: Record<BmcConnectivity, { tone: Tone; label: string }> = {
  reachable: { tone: 'healthy', label: 'Reachable' },
  unreachable: { tone: 'critical', label: 'Unreachable' },
  auth_failed: { tone: 'critical', label: 'Authentication failed' },
  tls_failed: { tone: 'critical', label: 'TLS failed' },
  unknown: { tone: 'unknown', label: 'Unknown' }
}
export function connectivityView(c: BmcConnectivity | null | undefined): { tone: Tone; label: string } {
  return c ? connectivityMap[c] : { tone: 'unknown', label: NONE }
}

/** Filter choices; the last one finds endpoints that show "—". */
export const connectivityOptions = [...Object.entries(connectivityMap).map(([value, v]) => ({ value, label: v.label })), { value: 'not_checked', label: 'Not checked yet' }]

/** React Query refetchInterval: every 2 s while a test job is queued or running. */
export const jobPollInterval = (status?: BmcJob['status']): number | false =>
  status === 'queued' || status === 'running' ? 2000 : false

export const jobStatusLabel: Record<BmcJob['status'], string> = {
  queued: 'Queued', running: 'Running', succeeded: 'Succeeded', failed: 'Failed', canceled: 'Cancelled'
}

const tlsReason: Record<string, string> = {
  pin_mismatch: 'certificate fingerprint does not match the registered fingerprint',
  unknown_authority: 'certificate is not signed by the registered CA',
  hostname_mismatch: 'certificate name does not match',
  expired: 'certificate expired or not yet valid',
  invalid_certificate: 'invalid certificate',
  handshake: 'TLS handshake failed'
}

const jobError: Record<string, string> = {
  auth_failed: 'BMC username or password rejected. Rotate credentials; there is no automatic retry.',
  permission_denied: 'BMC account cannot read Redfish.',
  unreachable: 'BMC did not respond within the time limit.',
  out_of_scope: 'Address is outside the approved management networks for this site.',
  forbidden_address: 'This address class is never allowed for BMC traffic.',
  credential_unreadable: 'Stored credentials could not be opened. Re-enter the credentials.',
  vault_unavailable: 'The credential vault did not answer, so no login was attempted.',
  release_limited: 'The vault refused another login: the hourly limit for this credential was reached. Test again later.',
  target_mismatch: 'The vault holds this password for another address or certificate, so no login was sent. An administrator must check the vault.',
  redirect_refused: 'BMC redirected the request; the redirect was refused.',
  response_too_large: 'BMC response exceeds the size limit.',
  result_invalid: 'BMC response contains invalid or oversized values; the result was not saved.',
  protocol_error: 'BMC response is not recognized as Redfish.',
  invalid_tls: 'Invalid TLS settings.',
  stale: 'Test skipped because the endpoint changed after it was queued.',
  lease_expired: 'The collector did not finish the test. Run the test again.',
  internal_error: 'Server error while testing.'
}

/** One-line explanation of a failed or skipped test; null when it succeeded. */
export function jobErrorText(r: BmcTestResult | null | undefined): string | null {
  if (!r?.error_code) return null
  if (r.error_code === 'tls_failed') return `TLS failed: ${tlsReason[r.tls_reason ?? ''] ?? 'unknown reason'}. Check the certificate; the connection was not continued.`
  return jobError[r.error_code] ?? `Test failed (${r.error_code}).`
}

export const matchLabel: Record<string, string> = {
  match: 'Matches inventory',
  mismatch: 'Serial number differs from inventory',
  no_inventory_serial: 'Inventory has no serial number',
  multiple_systems: 'BMC reports multiple systems'
}

export const outcomeView: Record<BmcImportRow['outcome'], { tone: Tone; label: string }> = {
  accepted: { tone: 'healthy', label: 'Accepted' },
  committed: { tone: 'healthy', label: 'Created' },
  already_imported: { tone: 'unknown', label: 'Already registered' },
  invalid: { tone: 'critical', label: 'Invalid' },
  identity_mismatch: { tone: 'warning', label: 'Identity mismatch' },
  credential_required: { tone: 'warning', label: 'Credentials required' }
}

const rowMessage: Record<string, string> = {
  device_not_found: 'Device not found at this site.',
  device_required: 'Enter asset_tag or hostname.',
  ambiguous_device: 'More than one device matches.',
  tag_hostname_differ: 'Asset tag and hostname identify different devices.',
  site_mismatch: 'site_code differs from the selected site.',
  invalid_host: 'bmc_ip is not a valid IP address.',
  invalid_port: 'bmc_port must be 1 to 65535.',
  invalid_username: 'Username is empty or invalid.',
  out_of_scope: 'Address is outside the approved management networks.',
  forbidden_address: 'This address class is not allowed.',
  endpoint_exists: 'The device already has a BMC with another address. Edit it from the device BMC tab.',
  host_port_in_use: 'Address and port are already used by another device.',
  duplicate_in_file: 'Address or device appears more than once in the file.',
  pin_required: 'pin_sha256 is required in fingerprint mode.',
  invalid_pin: 'pin_sha256 must be 64 hexadecimal digits.',
  pin_not_allowed: 'pin_sha256 is not used in CA mode.',
  password_too_long: 'Password exceeds 256 characters.',
  bad_columns: 'Row column count does not match the header.',
  device_archived: 'Device is archived.'
}
export function rowMessageText(r: Pick<BmcImportRow, 'outcome' | 'message_code'>): string {
  if (r.outcome === 'credential_required') return 'Password is empty. Enter a unique password for this BMC; no automatic guessing.'
  if (r.outcome === 'already_imported') return 'An endpoint with this address already exists; it will not be recreated.'
  return r.message_code ? rowMessage[r.message_code] ?? r.message_code : NONE
}

const bmcErrors: Record<string, string> = {
  body_too_large: 'File exceeds the 10 MB limit.',
  too_many_rows: 'File exceeds 5,000 rows. Split it into smaller files.',
  invalid_header: 'The first row must contain the columns asset_tag, site_code, rack_code, hostname, bmc_ip, bmc_port, username, password (pin_sha256 optional).',
  invalid_csv: 'The file is not valid CSV.'
}
/** Error text with BMC-specific wording for upload limits. */
export function bmcErrorText(err: unknown): string {
  if (err instanceof ApiError && bmcErrors[err.code]) return bmcErrors[err.code]!
  return errorText(err)
}

const ipv4 = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/
/** Loose client check; the server validates scope and address class. */
export const looksLikeIP = (s: string) => ipv4.test(s) || (s.includes(':') && /^[0-9a-fA-F:.]+$/.test(s))

/** Strips colons and spaces; returns 64 lowercase hex digits or null. */
export function normalizePin(s: string): string | null {
  const v = s.replace(/[:\s]/g, '').toLowerCase()
  return /^[0-9a-f]{64}$/.test(v) && !/^0+$/.test(v) ? v : null
}

export function shortPin(pin: string | null | undefined): string {
  if (!pin) return NONE
  return pin.match(/.{2}/g)!.slice(0, 8).join(':') + '…'
}
