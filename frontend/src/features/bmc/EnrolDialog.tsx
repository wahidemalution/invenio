import { useId, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type BmcEndpoint, type Device } from '@/api/client'
import { EditorNotice, EditorPreview, EditorSection, PreviewCard, SplitEditor } from '@/components/editor/SplitEditor'
import { changed } from '@/components/editor/changed'
import { SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { credentialAddress, credentialOption, useAvailableCredentials } from '@/features/vault/vault'
import { NONE } from './bmc'
import { AddressFields, addressText, emptyTarget, labelError, labelHint, LoginFields, loginErrors, passwordCleared, targetErrors, tlsBody, TlsFields, tlsWords, type FieldErrors } from './BmcFields'

export type EnrolMode = 'create' | 'edit' | 'credential'

const titles: Record<EnrolMode, string> = { create: 'Register BMC', edit: 'Edit BMC address or TLS', credential: 'Rotate BMC credentials' }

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
 * Enrol a BMC, change its address or TLS trust, or replace its credential.
 * Every change queues a new test. The password lives only in this component's
 * state and is cleared as soon as the request is sent. The dirty check and
 * the preview see only non-secret fields and whether a secret field has text.
 */
export function EnrolDialog({ device, endpoint, mode, onClose }: { device: Device; endpoint?: BmcEndpoint; mode: EnrolMode; onClose: () => void }) {
  const client = useQueryClient()
  const formId = useId()
  const initialUsername = endpoint?.credential.username ?? ''
  const [initial] = useState(() => ({
    target: { ...emptyTarget, host: endpoint?.host ?? '', port: String(endpoint?.port ?? 443), tlsMode: endpoint?.tls.mode ?? 'pin' as const, serverName: endpoint?.tls.server_name ?? '' },
    changeTls: mode === 'create'
  }))
  const stored = useAvailableCredentials(device.site_id, mode === 'create')
  const [storedId, setStoredId] = useState('')
  const chosen = stored.data?.find(c => c.id === storedId)
  const [label, setLabel] = useState('')
  const [target, setTarget] = useState(initial.target)
  const [login, setLogin] = useState({ username: initialUsername, password: '' })
  const [changeTls, setChangeTls] = useState(initial.changeTls)
  const [error, setError] = useState('')
  const [fieldErr, setFieldErr] = useState<FieldErrors>({})

  const save = useMutation({
    mutationFn: (password: string) => {
      const username = login.username.trim()
      const address = { host: target.host.trim(), port: Number(target.port) }
      if (mode === 'create') return api.createDeviceBmc(device.id, chosen ? { credential_id: chosen.id }
        : { ...address, tls: tlsBody(target), credential: { ...(label.trim() ? { label: label.trim() } : {}), username, password } })
      if (mode === 'credential') return api.replaceBmcCredential(endpoint!.id, { row_version: endpoint!.row_version, username, password })
      return api.updateBmcEndpoint(endpoint!.id, { row_version: endpoint!.row_version, ...address, ...(changeTls ? { tls: tlsBody(target) } : {}), credential: { username, password } })
    },
    onSuccess: () => {
      for (const k of [['device-bmc', device.id], ['bmc-endpoints'], ['credentials'], ['credential']]) void client.invalidateQueries({ queryKey: k })
      onClose()
    },
    onError: err => { setError(errorText(err)); if (!chosen) setFieldErr(passwordCleared) }
  })

  function submit(e: FormEvent) {
    e.preventDefault()
    const fe = chosen ? {} : {
      ...(mode === 'create' && label.trim() ? labelError(label) : {}),
      ...(mode === 'credential' ? {} : targetErrors(target, changeTls)),
      ...loginErrors(login)
    }
    setFieldErr(fe)
    setError('')
    if (Object.keys(fe).length) return
    const password = login.password
    setLogin({ ...login, password: '' })
    save.mutate(password)
  }

  // Booleans only: no secret value is copied into the snapshot.
  const secretTyped = login.password !== '' || target.pin !== '' || target.caPem !== '' || login.username !== initialUsername
  const shown = (t: typeof target, tls: boolean) => ({ host: t.host, port: t.port, tlsMode: t.tlsMode, serverName: t.serverName, changeTls: tls })
  const dirty = changed(shown(initial.target, initial.changeTls), shown(target, changeTls)) || secretTyped || label !== '' || storedId !== ''

  const address = chosen ? credentialAddress(chosen) : mode === 'credential' ? `${endpoint!.host}:${endpoint!.port}` : addressText(target)
  const tlsText = chosen ? (chosen.tls ? tlsWords[chosen.tls.mode] : NONE) : changeTls ? tlsWords[target.tlsMode] : endpoint ? tlsWords[endpoint.tls.mode] : NONE
  const tlsNote = mode === 'create' ? null : changeTls ? 'Replaces the current trust' : 'Unchanged'
  const credentials = chosen ? `Stored as ${chosen.label}` : login.username.trim() && login.password ? 'Yes' : 'No'

  return <SplitEditor
    title={titles[mode]}
    description={mode === 'credential'
      ? 'New credentials replace the old ones and are tested immediately. Monitoring is disabled until identity is verified again.'
      : mode === 'edit'
        ? 'Changing the address or TLS restarts verification: status returns to Pending test and monitoring is disabled. The vault keeps a password for one address and one certificate only, so enter it again.'
        : `BMC for ${device.name}. Every BMC uses its own credentials. The password is encrypted for the vault and never shown again.`}
    formId={formId} busy={save.isPending} dirty={dirty} onClose={onClose}
    submitLabel={mode === 'create' ? 'Register and test' : 'Save and retest'}
    footerNote="Passwords are never shown again after saving."
    preview={<EnrolPreview device={device} address={address ?? NONE} tls={tlsText} tlsNote={tlsNote} credentials={credentials} mode={mode} />}>
    <form id={formId} onSubmit={submit} noValidate>
      {mode === 'create' && <EditorSection title="Credential">
        <SelectField label="Stored credential" value={storedId} onChange={e => { setStoredId(e.target.value); setFieldErr({}) }} disabled={!stored.data?.length}
          placeholder={stored.isPending ? 'Loading credentials…' : 'None, enter a new one below'} options={(stored.data ?? []).map(credentialOption)}
          hint={stored.isError ? errorText(stored.error)
            : stored.data && !stored.data.length ? 'No available credentials at this site.'
              : chosen ? 'It brings its own address and TLS trust. After the first login it stays with this device.'
                : 'Unused credentials of this site from the Credential Vault.'} />
        {!chosen && <Field label="Label for the new credential" value={label} onChange={e => setLabel(e.target.value)} error={fieldErr.label} spellCheck={false} autoComplete="off"
          placeholder={`${device.name}-idrac`} hint={`${labelHint} Leave blank to use ${device.name}-idrac.`} />}
      </EditorSection>}
      {mode !== 'credential' && !chosen && <>
        <EditorSection title="Endpoint"><AddressFields value={target} onChange={setTarget} errors={fieldErr} autoFocus={mode === 'edit'} /></EditorSection>
        <EditorSection title="Certificate">
          {mode === 'edit' && <div className="field field-check">
            <input id="bmc-change-tls" type="checkbox" checked={changeTls} onChange={e => setChangeTls(e.target.checked)} />
            <label htmlFor="bmc-change-tls">Change TLS trust</label>
          </div>}
          {changeTls && <TlsFields value={target} onChange={setTarget} errors={fieldErr} />}
        </EditorSection>
      </>}
      {!chosen && <EditorSection title="Login"><LoginFields value={login} onChange={setLogin} errors={fieldErr} autoFocus={mode === 'credential'} /></EditorSection>}
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
}
