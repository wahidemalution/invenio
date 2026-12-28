import { useId, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type Device } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EditorNotice, EditorPreview, PreviewCard, SplitEditor } from '@/components/editor/SplitEditor'
import { changed } from '@/components/editor/changed'
import { CheckField, SelectField, TextAreaField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { errorText } from '@/features/auth/messages'
import { lifecycleLabel } from './elevation'
import type { FieldErrors } from './forms'
import { LifecycleStatus, NONE, usePermission, useSites } from './shared'

export const HOSTNAME_BLOCKED = 'Install the device in a rack first; the hostname is assigned after installation.'
export const SITE_BLOCKED = 'Release the device from its rack first.'

/** A rack-mounted type needs a placement before it can get a hostname; 0U types never occupy units (ADR-0017). */
export const hostnameBlocked = (d: Pick<Device, 'type_height_u' | 'placement'>) => d.type_height_u > 0 && d.placement === null

/** The status installation and hostname imply, ignoring a manual Offline. */
export function derivedStatus(hostname: string | null, installed: boolean): Device['lifecycle'] {
  if (hostname) return 'active'
  return installed ? 'threshold' : 'planned'
}

const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/
/** Lowercase fully qualified name: two labels or more, 253 characters at most (ADR-0017). */
export function validHostname(h: string): boolean {
  const labels = h.split('.')
  return h.length <= 253 && labels.length >= 2 && labels.every(l => LABEL.test(l))
}

function useDeviceSaved(onClose: () => void) {
  const client = useQueryClient()
  return () => {
    // 'device-history' also covers the change history stored under it.
    for (const k of ['device', 'devices', 'elevation', 'racks', 'rack', 'device-history']) void client.invalidateQueries({ queryKey: [k] })
    onClose()
  }
}

interface HostnameForm { hostname: string; remove: boolean; reason: string }

export function HostnameDialog({ device: d, onClose }: { device: Device; onClose: () => void }) {
  const formId = useId()
  const [initial] = useState<HostnameForm>({ hostname: d.hostname ?? '', remove: false, reason: '' })
  const [form, setForm] = useState(initial)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [error, setError] = useState('')
  const saved = useDeviceSaved(onClose)
  const save = useMutation({
    mutationFn: (body: { hostname: string | null; reason?: string }) => api.setDeviceHostname(d.id, { row_version: d.row_version, ...body }),
    onSuccess: saved,
    onError: err => setError(errorText(err))
  })
  const next = form.remove ? null : form.hostname.trim().toLowerCase() || null
  const result = d.lifecycle === 'offline' ? 'offline' : derivedStatus(next, d.placement !== null)
  const differs = next !== (d.hostname ?? null)

  function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    const errs: FieldErrors = {}
    if (!form.remove && !next) errs.hostname = 'Enter the hostname, or close this dialog.'
    else if (next && !validHostname(next)) errs.hostname = 'Use a full hostname such as vm-tvi-01.example.net: letters, digits and hyphens, at least two parts separated by dots.'
    if ([...form.reason.trim()].length > 500) errs.reason = 'Reason must not exceed 500 characters.'
    setErrors(errs)
    if (Object.keys(errs).length || !differs) return
    save.mutate(form.reason.trim() ? { hostname: next, reason: form.reason.trim() } : { hostname: next })
  }

  const title = d.hostname ? `Change hostname of ${d.name}` : `Assign hostname to ${d.name}`
  return <SplitEditor
    title={title}
    description="The hostname is given after the server is installed. Saving it makes the device Active."
    formId={formId} busy={save.isPending} canSubmit={differs} dirty={changed(initial, form)} onClose={onClose}
    submitLabel={form.remove ? 'Remove hostname' : d.hostname ? 'Change hostname' : 'Assign hostname'}
    submitVariant={form.remove ? 'destructive' : 'default'}
    footerNote="The change is recorded in the device history."
    preview={<EditorPreview state="Proposed change, not saved">
      <PreviewCard title={d.name} subtitle={`${d.manufacturer_name} ${d.type_model}`} status={<LifecycleStatus value={result} />}>
        <Facts label="Hostname preview">
          <Fact label="Current hostname">{d.hostname ? <span className="mono">{d.hostname}</span> : NONE}</Fact>
          <Fact label="New hostname">{next ? <span className="mono">{next}</span> : NONE}</Fact>
          <Fact label="Current status"><LifecycleStatus value={d.lifecycle} /></Fact>
          <Fact label="Resulting status"><LifecycleStatus value={result} /></Fact>
        </Facts>
        {d.lifecycle === 'offline' && <EditorNotice title="The device stays Offline until someone brings it back online." />}
      </PreviewCard>
    </EditorPreview>}>
    <form id={formId} onSubmit={submit} noValidate>
      <div className="editor-fields">
        <Field label="Hostname" className="mono" value={form.hostname} onChange={e => setForm({ ...form, hostname: e.target.value })} error={errors.hostname}
          hint="Full hostname, for example vm-tvi-01.example.net" disabled={form.remove} spellCheck={false} autoCapitalize="off" autoComplete="off" maxLength={253} autoFocus />
        {d.hostname && <CheckField label="Remove the hostname" checked={form.remove} onChange={e => setForm({ ...form, remove: e.target.checked })}
          hint={`The device returns to ${lifecycleLabel[d.lifecycle === 'offline' ? 'offline' : derivedStatus(null, d.placement !== null)]}.`} />}
        <TextAreaField label="Reason (optional)" value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })} error={errors.reason}
          hint="Saved in the device history." maxLength={500} />
        <FormError>{error}</FormError>
      </div>
    </form>
  </SplitEditor>
}

/** Offline is the one status an operator sets; it is a confirmation, so it stays a compact dialog (ADR-0016). */
export function OfflineDialog({ device: d, onClose }: { device: Device; onClose: () => void }) {
  const offline = d.lifecycle !== 'offline'
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const saved = useDeviceSaved(onClose)
  const save = useMutation({
    mutationFn: () => api.setDeviceStatus(d.id, { row_version: d.row_version, offline, reason: reason.trim() }),
    onSuccess: saved,
    onError: err => setError(errorText(err))
  })
  const back = lifecycleLabel[derivedStatus(d.hostname, d.placement !== null)]
  const action = offline ? 'Mark offline' : 'Bring back online'
  return <Dialog open onOpenChange={open => { if (!open && !save.isPending) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>{offline ? `Mark ${d.name} offline` : `Bring ${d.name} back online`}</DialogTitle>
        <DialogDescription>{offline
          ? 'The device keeps its rack position and hostname. Its status shows Offline until someone brings it back online.'
          : `The status returns to what installation and hostname imply: ${back}.`}</DialogDescription>
      </DialogHeader>
      <form className="auth-form" noValidate onSubmit={e => {
        e.preventDefault()
        if (!reason.trim()) { setError('Reason is required.'); return }
        setError('')
        save.mutate()
      }}>
        <TextAreaField label="Reason" value={reason} onChange={e => setReason(e.target.value)} maxLength={500} hint="Saved in the device history." />
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" variant={offline ? 'destructive' : 'default'} disabled={save.isPending}>{save.isPending ? 'Saving…' : action}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

interface SiteForm { site_id: string; reason: string }

/** Move an uninstalled device to another site the user can write (ADR-0017). */
export function ChangeSiteDialog({ device: d, onClose }: { device: Device; onClose: () => void }) {
  const perm = usePermission()
  const sites = useSites()
  const formId = useId()
  const [initial] = useState<SiteForm>({ site_id: '', reason: '' })
  const [form, setForm] = useState(initial)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [error, setError] = useState('')
  const saved = useDeviceSaved(onClose)
  const save = useMutation({
    mutationFn: (v: SiteForm) => api.changeDeviceSite(d.id, { row_version: d.row_version, site_id: v.site_id, reason: v.reason }),
    onSuccess: saved,
    onError: err => setError(errorText(err))
  })
  const current = sites.data?.find(s => s.id === d.site_id)
  const targets = (sites.data ?? []).filter(s => s.id !== d.site_id && s.status !== 'decommissioned' && perm.can('inventory.write', s.id))
  const target = targets.find(s => s.id === form.site_id)

  function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    const errs: FieldErrors = {}
    if (!form.site_id) errs.site_id = 'Select the new site.'
    if (!form.reason.trim()) errs.reason = 'Reason is required for the device history.'
    else if ([...form.reason.trim()].length > 500) errs.reason = 'Reason must not exceed 500 characters.'
    setErrors(errs)
    if (!Object.keys(errs).length) save.mutate({ site_id: form.site_id, reason: form.reason.trim() })
  }

  return <SplitEditor
    title={`Change site of ${d.name}`}
    description="Use this when the plan changes before installation, for example a server bought for one data centre is installed in another."
    formId={formId} busy={save.isPending} dirty={changed(initial, form)} onClose={onClose}
    submitLabel="Change site"
    footerNote="The server checks again that nothing ties the device to its current site."
    preview={<EditorPreview state="Proposed change, not saved">
      <PreviewCard title={d.name} subtitle={`${d.manufacturer_name} ${d.type_model}`} status={<LifecycleStatus value={d.lifecycle} />}>
        <Facts label="Site change preview">
          <Fact label="From">{current ? `${current.code} · ${current.name}` : d.site_code}</Fact>
          <Fact label="To">{target ? `${target.code} · ${target.name}` : NONE}</Fact>
          <Fact label="Change" wide>{d.site_code} → {target ? target.code : NONE}</Fact>
        </Facts>
        <EditorNotice title="A device can change site only while it has no rack placement, BMC, connected cable or IP address." />
      </PreviewCard>
    </EditorPreview>}>
    <form id={formId} onSubmit={submit} noValidate>
      <div className="editor-fields">
        <SelectField label="New site" value={form.site_id} onChange={e => setForm({ ...form, site_id: e.target.value })} error={errors.site_id}
          placeholder={sites.isPending ? 'Loading sites…' : 'Select site'} options={targets.map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))}
          hint={sites.isSuccess && !targets.length ? 'You cannot add devices to any other site.' : 'Only sites where you can edit inventory are listed.'} />
        {sites.isError && <p className="form-error" role="alert">{errorText(sites.error)}</p>}
        <TextAreaField label="Reason" value={form.reason} onChange={e => setForm({ ...form, reason: e.target.value })} error={errors.reason}
          hint="Saved in the device history." maxLength={500} />
        <FormError>{error}</FormError>
      </div>
    </form>
  </SplitEditor>
}
