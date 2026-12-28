import { SelectField, TextAreaField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { looksLikeIP, normalizePin } from './bmc'

export type FieldErrors = Record<string, string>

/** Address and TLS trust as typed. */
export interface TargetValues { host: string; port: string; tlsMode: 'pin' | 'ca'; pin: string; caPem: string; serverName: string }
export interface LoginValues { username: string; password: string }

export const emptyTarget: TargetValues = { host: '', port: '443', tlsMode: 'pin', pin: '', caPem: '', serverName: '' }
export const tlsWords = { pin: 'Public-key fingerprint (SHA-256)', ca: 'CA certificate' }
export const labelHint = 'Shown in lists and logs. Do not put an address or a password hint in it.'

export function targetErrors(v: TargetValues, withTls = true): FieldErrors {
  const e: FieldErrors = {}
  if (!looksLikeIP(v.host.trim())) e.host = 'Enter the BMC IP address, for example 192.0.2.11.'
  if (portOf(v.port) === null) e.port = 'Port must be 1 to 65535.'
  if (withTls && v.tlsMode === 'pin' && !normalizePin(v.pin)) e.pin = 'The fingerprint must be 64 hexadecimal digits (colons allowed).'
  if (withTls && v.tlsMode === 'ca' && !v.caPem.includes('BEGIN CERTIFICATE')) e.ca = 'Paste the CA certificate in PEM format.'
  return e
}

export function loginErrors(v: LoginValues): FieldErrors {
  return {
    ...(v.username.trim() ? {} : { username: 'Enter the BMC username.' }),
    ...(v.password ? {} : { password: 'Enter a unique password for this BMC.' })
  }
}

/** A sent password is not kept, so a refused form needs it once more. */
export const passwordCleared: FieldErrors = { password: 'Not kept after sending. Enter it again.' }

export function labelError(label: string): FieldErrors {
  const n = [...label.trim()].length
  return n === 0 ? { label: 'Enter a label, for example DL-RW121.' } : n > 100 ? { label: 'The label must not exceed 100 characters.' } : {}
}

export function portOf(raw: string): number | null {
  const p = Number(raw)
  return Number.isInteger(p) && p >= 1 && p <= 65535 ? p : null
}

export const tlsBody = (v: TargetValues) => v.tlsMode === 'pin'
  ? { mode: 'pin' as const, pin_sha256: normalizePin(v.pin)! }
  : { mode: 'ca' as const, ca_pem: v.caPem, server_name: v.serverName.trim() || null }

/** "192.0.2.11:443" for a preview, or null while no address is entered. */
export const addressText = (v: Pick<TargetValues, 'host' | 'port'>) => v.host.trim() ? `${v.host.trim()}:${portOf(v.port) ?? '—'}` : null

interface TargetProps { value: TargetValues; onChange: (v: TargetValues) => void; errors: FieldErrors }

export function AddressFields({ value, onChange, errors, autoFocus }: TargetProps & { autoFocus?: boolean }) {
  return <div className="field-row">
    <Field label="BMC IP address" value={value.host} onChange={e => onChange({ ...value, host: e.target.value })} error={errors.host} spellCheck={false} autoFocus={autoFocus} inputMode="decimal"
      hint="Only IP addresses in approved management networks. Hostnames are not used." />
    <Field label="Port" value={value.port} onChange={e => onChange({ ...value, port: e.target.value })} error={errors.port} inputMode="numeric" />
  </div>
}

export function TlsFields({ value, onChange, errors }: TargetProps) {
  return <>
    <SelectField label="TLS trust" value={value.tlsMode} onChange={e => onChange({ ...value, tlsMode: e.target.value as 'pin' | 'ca' })}
      options={[{ value: 'pin', label: 'Certificate public-key fingerprint (SHA-256)' }, { value: 'ca', label: 'CA certificate' }]}
      hint="Mismatched certificates are always rejected. Verification cannot be bypassed." />
    {value.tlsMode === 'pin'
      ? <Field label="SHA-256 fingerprint" value={value.pin} onChange={e => onChange({ ...value, pin: e.target.value })} error={errors.pin} spellCheck={false} autoComplete="off"
        hint="SHA-256 of the BMC certificate public key, 64 hexadecimal digits." />
      : <>
        <TextAreaField label="CA certificate (PEM)" value={value.caPem} onChange={e => onChange({ ...value, caPem: e.target.value })} error={errors.ca} rows={5} spellCheck={false} />
        <Field label="Server name on certificate" value={value.serverName} onChange={e => onChange({ ...value, serverName: e.target.value })} spellCheck={false}
          hint="Leave blank if the certificate contains the BMC IP address." />
      </>}
  </>
}

export function LoginFields({ value, onChange, errors, autoFocus, passwordHint = 'A password for this BMC only. Do not use a shared password.' }: { value: LoginValues; onChange: (v: LoginValues) => void; errors: FieldErrors; autoFocus?: boolean; passwordHint?: string }) {
  return <>
    <Field label="BMC username" value={value.username} onChange={e => onChange({ ...value, username: e.target.value })} error={errors.username} autoComplete="off" spellCheck={false} autoFocus={autoFocus} />
    <Field label="BMC password" type="password" value={value.password} onChange={e => onChange({ ...value, password: e.target.value })} error={errors.password} autoComplete="new-password"
      hint={passwordHint} />
  </>
}
