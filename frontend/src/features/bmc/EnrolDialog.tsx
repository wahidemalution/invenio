import { useId, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type BmcEndpoint, type Device } from '@/api/client'
import { EditorNotice, EditorPreview, EditorSection, PreviewCard, SplitEditor } from '@/components/editor/SplitEditor'
import { changed } from '@/components/editor/changed'
import { SelectField, TextAreaField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { looksLikeIP, NONE, normalizePin } from './bmc'

export type EnrolMode = 'create' | 'edit' | 'credential'

const titles: Record<EnrolMode, string> = { create: 'Register BMC', edit: 'Edit BMC address or TLS', credential: 'Rotate BMC credentials' }
const tlsWords = { pin: 'Public-key fingerprint (SHA-256)', ca: 'CA certificate' }

/** Address, TLS and credential state the preview may show. Never a password, username, fingerprint or PEM. */
interface EnrolPreviewProps {
  device: Device
  address: string
  tls: string
  tlsNote: string | null
  credentials: string
  mode: EnrolMode
}

function EnrolPreview({ device, address, tls, tlsNote, credentials, mode }: EnrolPreviewProps) {
  return <EditorPreview>
    <PreviewCard title={device.name} subtitle={`${device.manufacturer_name} ${device.type_model}`} status={<Status tone="unknown">Not tested</Status>}>
      <Facts label="BMC preview">
        <Fact label="Site">{device.site_code || NONE}</Fact>
        <Fact label="Asset tag">{device.asset_tag ?? NONE}</Fact>
        <Fact label="BMC address" wide>{address === NONE ? NONE : <code>{address}</code>}</Fact>
        <Fact label="TLS trust" wide>{tls}{tlsNote && <small className="block muted">{tlsNote}</small>}</Fact>
        <Fact label="Credentials entered" wide>{credentials}</Fact>
      </Facts>
    </PreviewCard>
    <EditorNotice title={mode === 'create' ? 'Not tested yet.' : 'Saving restarts verification.'}>
      {mode === 'create'
        ? 'Registering queues a connection test. The result appears on the BMC tab.'
        : 'Status returns to Pending test and monitoring stays disabled until identity is verified again.'}
    </EditorNotice>
  </EditorPreview>
}

/**
 * Enrol a BMC, change its address/TLS, or replace its credential. Every
 * change queues a new test. The password lives only in this component's
 * state and is cleared as soon as the request is sent. The dirty check and
 * the preview see only non-secret fields and whether a secret field has text.
 */
export function EnrolDialog({ device, endpoint, mode, onClose }: { device: Device; endpoint?: BmcEndpoint; mode: EnrolMode; onClose: () => void }) {
  const client = useQueryClient()
  const formId = useId()
  const initialUsername = endpoint?.credential.username ?? ''
  const [initial] = useState(() => ({
    host: endpoint?.host ?? '', port: String(endpoint?.port ?? 443), tlsMode: (endpoint?.tls.mode ?? 'pin') as 'pin' | 'ca',
    serverName: endpoint?.tls.server_name ?? '', changeTls: mode === 'create'
  }))
  const [host, setHost] = useState(initial.host)
  const [port, setPort] = useState(initial.port)
  const [tlsMode, setTlsMode] = useState<'pin' | 'ca'>(initial.tlsMode)
  const [pin, setPin] = useState('')
  const [caPem, setCaPem] = useState('')
  const [serverName, setServerName] = useState(initial.serverName)
  const [username, setUsername] = useState(initialUsername)
  const [password, setPassword] = useState('')
  const [changeTls, setChangeTls] = useState(initial.changeTls)
  const [error, setError] = useState('')
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({})

  // A stored password never follows to another address, so it is asked again.
  const moved = mode === 'edit' && (host.trim() !== endpoint!.host || Number(port) !== endpoint!.port)
  const needsCredential = mode !== 'edit' || moved

  const tls = () => tlsMode === 'pin'
    ? { mode: 'pin' as const, pin_sha256: normalizePin(pin)! }
    : { mode: 'ca' as const, ca_pem: caPem, server_name: serverName.trim() || null }

  const save = useMutation({
    mutationFn: (pw: string) => {
      if (mode === 'create') return api.createDeviceBmc(device.id, { host: host.trim(), port: Number(port), tls: tls(), credential: { username: username.trim(), password: pw } })
      if (mode === 'credential') return api.replaceBmcCredential(endpoint!.id, { row_version: endpoint!.row_version, username: username.trim(), password: pw })
      return api.updateBmcEndpoint(endpoint!.id, { row_version: endpoint!.row_version, host: host.trim(), port: Number(port), ...(changeTls ? { tls: tls() } : {}), ...(moved ? { credential: { username: username.trim(), password: pw } } : {}) })
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['device-bmc', device.id] })
      void client.invalidateQueries({ queryKey: ['bmc-endpoints'] })
      onClose()
    },
    onError: err => setError(errorText(err))
  })

  function submit(e: FormEvent) {
    e.preventDefault()
    const fe: Record<string, string> = {}
    if (mode !== 'credential') {
      if (!looksLikeIP(host.trim())) fe.host = 'Enter the BMC IP address, for example 192.0.2.11.'
      const p = Number(port)
      if (!Number.isInteger(p) || p < 1 || p > 65535) fe.port = 'Port must be 1 to 65535.'
      if (changeTls && tlsMode === 'pin' && !normalizePin(pin)) fe.pin = 'The fingerprint must be 64 hexadecimal digits (colons allowed).'
      if (changeTls && tlsMode === 'ca' && !caPem.includes('BEGIN CERTIFICATE')) fe.ca = 'Paste the CA certificate in PEM format.'
    }
    if (needsCredential) {
      if (!username.trim()) fe.username = 'Enter the BMC username.'
      if (!password) fe.password = 'Enter a unique password for this BMC.'
    }
    setFieldErr(fe)
    if (Object.keys(fe).length) { setError(''); return }
    setError('')
    const pw = password
    setPassword('')
    save.mutate(pw)
  }

  // Booleans only: no secret value is copied into the snapshot.
  const secretTyped = password !== '' || pin !== '' || caPem !== '' || username !== initialUsername
  const dirty = changed(initial, { host, port, tlsMode, serverName, changeTls }) || secretTyped

  const p = Number(port)
  const portText = Number.isInteger(p) && p >= 1 && p <= 65535 ? String(p) : NONE
  const address = mode === 'credential' ? `${endpoint!.host}:${endpoint!.port}` : host.trim() ? `${host.trim()}:${portText}` : NONE
  const tlsText = changeTls ? tlsWords[tlsMode] : endpoint ? tlsWords[endpoint.tls.mode] : NONE
  const tlsNote = mode === 'create' ? null : changeTls ? 'Replaces the current trust' : 'Unchanged'
  const credentials = !needsCredential ? 'Not needed. The stored credentials stay.'
    : username.trim() && password ? 'Yes' : 'No'

  return <SplitEditor
    title={titles[mode]}
    description={mode === 'credential'
      ? 'New credentials replace the old ones and are tested immediately. Monitoring is disabled until identity is verified again.'
      : mode === 'edit'
        ? 'Changing the address or TLS restarts verification: status returns to Pending test and monitoring is disabled. Enter the BMC password again if the address or port changes.'
        : `BMC for ${device.name}. Every BMC uses its own credentials. The password is encrypted for the collector and never shown again.`}
    formId={formId} busy={save.isPending} dirty={dirty} onClose={onClose}
    submitLabel={mode === 'create' ? 'Register and test' : 'Save and retest'}
    footerNote="Passwords are never shown again after saving."
    preview={<EnrolPreview device={device} address={address} tls={tlsText} tlsNote={tlsNote} credentials={credentials} mode={mode} />}>
    <form id={formId} onSubmit={submit} noValidate>
      {mode !== 'credential' && <EditorSection title="Endpoint">
        <div className="field-row">
          <Field label="BMC IP address" value={host} onChange={e => setHost(e.target.value)} error={fieldErr.host} spellCheck={false} autoFocus inputMode="decimal"
            hint="Only IP addresses in approved management networks. Hostnames are not used." />
          <Field label="Port" value={port} onChange={e => setPort(e.target.value)} error={fieldErr.port} inputMode="numeric" />
        </div>
      </EditorSection>}
      {mode !== 'credential' && <EditorSection title="TLS trust">
        {mode === 'edit' && <div className="field field-check">
          <input id="bmc-change-tls" type="checkbox" checked={changeTls} onChange={e => setChangeTls(e.target.checked)} />
          <label htmlFor="bmc-change-tls">Change TLS trust</label>
        </div>}
        {changeTls && <>
          <SelectField label="TLS trust" value={tlsMode} onChange={e => setTlsMode(e.target.value as 'pin' | 'ca')}
            options={[{ value: 'pin', label: 'Certificate public-key fingerprint (SHA-256)' }, { value: 'ca', label: 'CA certificate' }]}
            hint="Mismatched certificates are always rejected. Verification cannot be bypassed." />
          {tlsMode === 'pin'
            ? <Field label="SHA-256 fingerprint" value={pin} onChange={e => setPin(e.target.value)} error={fieldErr.pin} spellCheck={false} autoComplete="off"
              hint="SHA-256 of the BMC certificate public key, 64 hexadecimal digits." />
            : <>
              <TextAreaField label="CA certificate (PEM)" value={caPem} onChange={e => setCaPem(e.target.value)} error={fieldErr.ca} rows={5} spellCheck={false} />
              <Field label="Server name on certificate" value={serverName} onChange={e => setServerName(e.target.value)} spellCheck={false}
                hint="Leave blank if the certificate contains the BMC IP address." />
            </>}
        </>}
      </EditorSection>}
      {needsCredential && <EditorSection title="Credentials">
        <Field label="BMC username" value={username} onChange={e => setUsername(e.target.value)} error={fieldErr.username} autoComplete="off" spellCheck={false}
          autoFocus={mode === 'credential'} />
        <Field label="BMC password" type="password" value={password} onChange={e => setPassword(e.target.value)} error={fieldErr.password} autoComplete="new-password"
          hint="A password for this BMC only. Do not use a shared password." />
      </EditorSection>}
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
}
