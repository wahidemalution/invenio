import { useId, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type VaultCredential } from '@/api/client'
import { EditorNotice, EditorPreview, EditorSection, PreviewCard, SplitEditor } from '@/components/editor/SplitEditor'
import { SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { AddressFields, addressText, emptyTarget, labelError, labelHint, LoginFields, loginErrors, passwordCleared, targetErrors, tlsBody, TlsFields, tlsWords, type FieldErrors } from '@/features/bmc/BmcFields'
import { NONE } from '@/features/inventory/shared'
import { credentialStatus } from './vault'

/**
 * Add or edit a credential in one form. Editing starts from what is stored;
 * the password itself is never sent here, so its field stays empty. The vault
 * seals the password together with address, certificate and username, so a new
 * label alone needs no password and everything else does. One in use is
 * changed through its device, whose connection is then tested again.
 * The password is in this component's state only, never in the preview or the
 * dirty snapshot, and is cleared when the request is sent.
 */
export function CredentialDialog({ credential, siteOptions, onClose }: { credential?: VaultCredential; siteOptions: { value: string; label: string }[]; onClose: () => void }) {
  const client = useQueryClient()
  const formId = useId()
  const [initial] = useState(() => ({
    label: credential?.label ?? '', site: credential?.site_id ?? (siteOptions.length === 1 ? siteOptions[0]!.value : ''), username: credential?.username ?? '',
    target: { ...emptyTarget, host: credential?.host ?? '', port: String(credential?.port ?? 443), tlsMode: credential?.tls?.mode ?? 'pin', pin: credential?.tls?.pin_sha256 ?? '', serverName: credential?.tls?.server_name ?? '' }
  }))
  // Moves on when the label was saved and the rest was refused.
  const [saved, setSaved] = useState({ label: initial.label, version: credential?.row_version ?? 0 })
  const [label, setLabel] = useState(initial.label)
  const [site, setSite] = useState(initial.site)
  const [target, setTarget] = useState(initial.target)
  const [login, setLogin] = useState({ username: initial.username, password: '' })
  const [errors, setErrors] = useState<FieldErrors>({})
  const [error, setError] = useState('')
  const inUse = credential?.status === 'in_use'
  const device = credential?.device_name ?? 'the device'
  const endpoint = useQuery({ queryKey: ['device-bmc', credential?.device_id], queryFn: () => api.deviceBmc(credential!.device_id!), enabled: inUse && !!credential?.device_id })

  const tlsChanged = target.tlsMode !== initial.target.tlsMode || target.pin !== initial.target.pin || target.caPem !== '' || target.serverName !== initial.target.serverName
  const sealedChanged = tlsChanged || target.host.trim() !== initial.target.host || target.port !== initial.target.port || login.username.trim() !== initial.username
  const secretChanged = sealedChanged || login.password !== ''
  const labelChanged = label.trim() !== saved.label
  // The CA text is not shown again; an endpoint keeps it when TLS is untouched.
  const sendTls = !(inUse && target.tlsMode === 'ca' && !tlsChanged)

  const save = useMutation({
    mutationFn: async (v: { password: string; rename: boolean; secret: boolean }) => {
      const address = { host: target.host.trim(), port: Number(target.port) }
      const secret = { username: login.username.trim(), password: v.password }
      if (!credential) return api.createVaultCredential({ site_id: site, ...address, tls: tlsBody(target), credential: { label: label.trim(), ...secret } })
      let version = saved.version
      if (v.rename) {
        const renamed = await api.renameVaultCredential(credential.id, { row_version: version, label: label.trim() })
        version = renamed.row_version
        setSaved({ label: renamed.label, version })
      }
      if (!v.secret) return
      try {
        if (inUse) await api.updateBmcEndpoint(endpoint.data!.id, { row_version: endpoint.data!.row_version, ...address, ...(sendTls ? { tls: tlsBody(target) } : {}), credential: secret })
        else await api.replaceVaultCredential(credential.id, { row_version: version, ...address, tls: tlsBody(target), credential: secret })
      } catch (err) {
        if (v.rename) throw new Error(`The new label was saved, the rest was not. ${errorText(err)}`, { cause: err })
        throw err
      }
    },
    onSuccess: () => onClose(),
    onError: (err, v) => {
      setError(err.cause ? err.message : errorText(err))
      if (v.secret) setErrors(passwordCleared)
    },
    onSettled: () => { for (const k of ['credentials', 'credential', 'credential-access', 'device-bmc', 'bmc-endpoints']) void client.invalidateQueries({ queryKey: [k] }) }
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    const secret = !credential || secretChanged
    const loginBad = secret ? loginErrors(login) : {}
    if (credential && loginBad.password) loginBad.password = 'Enter the password to change the address, certificate or username.'
    const fe = { ...labelError(label), ...(site ? {} : { site: 'Select a site.' }), ...(secret ? targetErrors(target, sendTls) : {}), ...loginBad }
    setErrors(fe)
    setError('')
    if (Object.keys(fe).length) return
    if (credential && !secret && !labelChanged) { setError('Nothing has changed yet.'); return }
    if (secret && inUse && !endpoint.data) { setError(endpoint.isError ? errorText(endpoint.error) : `The BMC of ${device} is still loading. Try again in a moment.`); return }
    const password = login.password
    setLogin({ ...login, password: '' })
    save.mutate({ password, rename: !!credential && labelChanged, secret })
  }
  // Whether the password field has text, never the text itself.
  const dirty = labelChanged || site !== initial.site || secretChanged
  const siteLabel = siteOptions.find(o => o.value === site)?.label
  const st = credentialStatus[credential?.status ?? 'available']
  return <SplitEditor
    title={credential ? `Edit ${credential.label}` : 'Add credential'}
    description={credential ? 'Change the label, address, certificate or login. The stored password is never shown.' : 'One credential belongs to one BMC. The password is encrypted for the vault and is never shown again.'}
    formId={formId} busy={save.isPending} dirty={dirty} onClose={onClose}
    submitLabel={credential ? 'Save changes' : 'Store credential'}
    footerNote="Nothing is saved until you select the button."
    preview={<EditorPreview>
      <PreviewCard title={label.trim() || <span className="preview-empty">No label yet</span>} subtitle="BMC credential" status={<Status tone={st.tone}>{st.label}</Status>}>
        <Facts label="Credential preview">
          <Fact label="Site">{siteLabel ?? NONE}</Fact>
          <Fact label="BMC address">{addressText(target) ?? NONE}</Fact>
          {credential?.device_name && <Fact label="Device">{credential.device_name}<small className="block muted">Serial {credential.device_serial ?? NONE}</small></Fact>}
          <Fact label="TLS trust" wide>{tlsWords[target.tlsMode]}</Fact>
          {credential ? <Fact label="Password" wide>{login.password ? 'Replaced by the new one' : sealedChanged ? 'Not entered yet' : 'Unchanged'}</Fact>
            : <Fact label="Login entered" wide>{login.username.trim() && login.password ? 'Yes' : 'No'}</Fact>}
        </Facts>
      </PreviewCard>
      {!credential ? <EditorNotice title="Not used until you choose it.">Choose it when you add a device or register its BMC. The collector tests the login then.</EditorNotice>
        : inUse && secretChanged ? <EditorNotice title="Saving tests the connection again.">Monitoring of {device} is turned off. Turn it on again on its BMC tab when the test has succeeded.</EditorNotice>
          : inUse && <EditorNotice title="A new label changes nothing else.">{device} stays monitored with the same password.</EditorNotice>}
    </EditorPreview>}>
    <form id={formId} onSubmit={submit} noValidate>
      <EditorSection title="Identity">
        <Field label="Label" value={label} onChange={e => setLabel(e.target.value)} error={errors.label} hint={labelHint} placeholder="e.g. DL-RW121" spellCheck={false} autoComplete="off" autoFocus />
        <SelectField label="Site" value={site} onChange={e => setSite(e.target.value)} options={siteOptions} placeholder="Select site" error={errors.site} disabled={!!credential}
          hint={credential ? 'Cannot be changed after storing.' : 'Only devices at this site can use it.'} />
      </EditorSection>
      <EditorSection title="BMC address"><AddressFields value={target} onChange={setTarget} errors={errors} /></EditorSection>
      <EditorSection title="Certificate" description={credential?.tls?.mode === 'ca' && !inUse ? 'The stored CA certificate is not shown. Paste it again when you change the address or login.' : undefined}>
        <TlsFields value={target} onChange={setTarget} errors={errors} /></EditorSection>
      <EditorSection title="Login"><LoginFields value={login} onChange={setLogin} errors={errors} passwordHint={!credential ? undefined : sealedChanged ? 'Needed because the address, certificate or username changes.' : 'Leave blank to keep the current password.'} /></EditorSection>
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
}
