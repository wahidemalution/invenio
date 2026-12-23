import { useId, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type VaultCredential } from '@/api/client'
import { EditorNotice, EditorPreview, EditorSection, PreviewCard, SplitEditor } from '@/components/editor/SplitEditor'
import { changed } from '@/components/editor/changed'
import { SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { AddressFields, addressText, emptyTarget, labelError, labelHint, LoginFields, loginErrors, passwordCleared, targetErrors, tlsBody, TlsFields, tlsWords, type FieldErrors } from '@/features/bmc/BmcFields'
import { NONE } from '@/features/inventory/shared'

/**
 * Store a credential, or replace what an available one holds. The password is
 * in this component's state only, never in the preview or the dirty snapshot,
 * and is cleared when the request is sent.
 */
export function CredentialDialog({ credential, siteOptions, onClose }: { credential?: VaultCredential; siteOptions: { value: string; label: string }[]; onClose: () => void }) {
  const client = useQueryClient()
  const formId = useId()
  const [initial] = useState(() => ({
    label: credential?.label ?? '', site: credential?.site_id ?? (siteOptions.length === 1 ? siteOptions[0]!.value : ''),
    target: { ...emptyTarget, host: credential?.host ?? '', port: String(credential?.port ?? 443), tlsMode: credential?.tls?.mode ?? 'pin', serverName: credential?.tls?.server_name ?? '' }
  }))
  const [label, setLabel] = useState(initial.label)
  const [site, setSite] = useState(initial.site)
  const [target, setTarget] = useState(initial.target)
  const [login, setLogin] = useState({ username: credential?.username ?? '', password: '' })
  const [errors, setErrors] = useState<FieldErrors>({})
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: (password: string) => {
      const address = { host: target.host.trim(), port: Number(target.port), tls: tlsBody(target) }
      const username = login.username.trim()
      return credential
        ? api.replaceVaultCredential(credential.id, { row_version: credential.row_version, ...address, credential: { username, password } })
        : api.createVaultCredential({ site_id: site, ...address, credential: { label: label.trim(), username, password } })
    },
    onSuccess: () => {
      for (const k of ['credentials', 'credential', 'credential-access']) void client.invalidateQueries({ queryKey: [k] })
      onClose()
    },
    onError: err => { setError(errorText(err)); setErrors(passwordCleared) }
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    const fe = { ...(credential ? {} : labelError(label)), ...(site ? {} : { site: 'Select a site.' }), ...targetErrors(target), ...loginErrors(login) }
    setErrors(fe)
    setError('')
    if (Object.keys(fe).length) return
    const password = login.password
    setLogin({ ...login, password: '' })
    save.mutate(password)
  }
  // Whether a secret field has text, never the text itself.
  const typed = login.password !== '' || target.pin !== '' || target.caPem !== '' || login.username !== (credential?.username ?? '')
  const plain = (l: string, s: string, t: typeof target) => ({ label: l, site: s, host: t.host, port: t.port, tlsMode: t.tlsMode, serverName: t.serverName })
  const dirty = changed(plain(initial.label, initial.site, initial.target), plain(label, site, target)) || typed
  const siteLabel = credential ? credential.site_code : siteOptions.find(o => o.value === site)?.label
  return <SplitEditor
    title={credential ? `Replace password or address of ${credential.label}` : 'Add credential'}
    description="One credential belongs to one BMC. The password is encrypted for the vault and is never shown again."
    formId={formId} busy={save.isPending} dirty={dirty} onClose={onClose}
    submitLabel={credential ? 'Replace' : 'Store credential'}
    footerNote="Nothing is saved until you select the button."
    preview={<EditorPreview>
      <PreviewCard title={label.trim() || <span className="preview-empty">No label yet</span>} subtitle="BMC credential" status={<Status tone="healthy">Available</Status>}>
        <Facts label="Credential preview">
          <Fact label="Site">{siteLabel ?? NONE}</Fact>
          <Fact label="BMC address">{addressText(target) ?? NONE}</Fact>
          <Fact label="TLS trust" wide>{tlsWords[target.tlsMode]}</Fact>
          <Fact label="Login entered" wide>{login.username.trim() && login.password ? 'Yes' : 'No'}</Fact>
        </Facts>
      </PreviewCard>
      <EditorNotice title="Not used until you choose it.">Choose it when you add a device or register its BMC. The collector tests the login then.</EditorNotice>
    </EditorPreview>}>
    <form id={formId} onSubmit={submit} noValidate>
      {!credential && <EditorSection title="Identity">
        <Field label="Label" value={label} onChange={e => setLabel(e.target.value)} error={errors.label} hint={labelHint} placeholder="e.g. DL-RW121" spellCheck={false} autoComplete="off" autoFocus />
        <SelectField label="Site" value={site} onChange={e => setSite(e.target.value)} options={siteOptions} placeholder="Select site" error={errors.site} hint="Only devices at this site can use it." />
      </EditorSection>}
      <EditorSection title="BMC address"><AddressFields value={target} onChange={setTarget} errors={errors} /></EditorSection>
      <EditorSection title="Certificate"><TlsFields value={target} onChange={setTarget} errors={errors} /></EditorSection>
      <EditorSection title="Login"><LoginFields value={login} onChange={setLogin} errors={errors} /></EditorSection>
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
}
