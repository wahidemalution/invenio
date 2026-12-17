import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type BmcEndpoint, type Device } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SelectField, TextAreaField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { errorText } from '@/features/auth/messages'
import { looksLikeIP, normalizePin } from './bmc'

export type EnrolMode = 'create' | 'edit' | 'credential'

const titles: Record<EnrolMode, string> = { create: 'Register BMC', edit: 'Edit BMC address or TLS', credential: 'Rotate BMC credentials' }

/**
 * Enrol a BMC, change its address/TLS, or replace its credential. Every
 * change queues a new test. The password lives only in this component's
 * state and is cleared as soon as the request is sent.
 */
export function EnrolDialog({ device, endpoint, mode, onClose }: { device: Device; endpoint?: BmcEndpoint; mode: EnrolMode; onClose: () => void }) {
  const client = useQueryClient()
  const [host, setHost] = useState(endpoint?.host ?? '')
  const [port, setPort] = useState(String(endpoint?.port ?? 443))
  const [tlsMode, setTlsMode] = useState<'pin' | 'ca'>(endpoint?.tls.mode ?? 'pin')
  const [pin, setPin] = useState('')
  const [caPem, setCaPem] = useState('')
  const [serverName, setServerName] = useState(endpoint?.tls.server_name ?? '')
  const [username, setUsername] = useState(endpoint?.credential.username ?? '')
  const [password, setPassword] = useState('')
  const [changeTls, setChangeTls] = useState(mode === 'create')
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

  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>{titles[mode]}</DialogTitle>
        <DialogDescription>
          {mode === 'credential'
            ? 'New credentials replace the old ones and are tested immediately. Monitoring is disabled until identity is verified again.'
            : mode === 'edit'
              ? 'Changing the address or TLS restarts verification: status returns to Pending test and monitoring is disabled. Enter the BMC password again if the address or port changes.'
              : `BMC for ${device.name}. Every BMC uses its own credentials. The password is encrypted for the collector and never shown again.`}
        </DialogDescription>
      </DialogHeader>
      <form className="auth-form" onSubmit={submit} noValidate>
        {mode !== 'credential' && <>
          <Field label="BMC IP address" value={host} onChange={e => setHost(e.target.value)} error={fieldErr.host} spellCheck={false} autoFocus inputMode="decimal"
            hint="Only IP addresses in approved management networks. Hostnames are not used." />
          <Field label="Port" value={port} onChange={e => setPort(e.target.value)} error={fieldErr.port} inputMode="numeric" />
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
        </>}
        {needsCredential && <>
          <Field label="BMC username" value={username} onChange={e => setUsername(e.target.value)} error={fieldErr.username} autoComplete="off" spellCheck={false}
            autoFocus={mode === 'credential'} />
          <Field label="BMC password" type="password" value={password} onChange={e => setPassword(e.target.value)} error={fieldErr.password} autoComplete="new-password"
            hint="A password for this BMC only. Do not use a shared password." />
        </>}
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : mode === 'create' ? 'Register and test' : 'Save and retest'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
