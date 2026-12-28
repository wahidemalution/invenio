import { useId, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type Device } from '@/api/client'
import { EditorSection, SplitEditor } from '@/components/editor/SplitEditor'
import { changed } from '@/components/editor/changed'
import { CheckField, SelectField, TextAreaField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { errorText } from '@/features/auth/messages'
import { categoryLabel } from './elevation'
import { emptyDeviceForm, validateDevice, type DeviceFormValues, type FieldErrors } from './forms'
import { DevicePreview, placementSummary } from './previews'
import { NONE, useDeviceTypes, usePermission, useSites } from './shared'
import { credentialAddress, credentialOption, useAvailableCredentials } from '@/features/vault/vault'

/** Create (no `device`) or edit one device. Site, type and placement are fixed after creation. */
export function DeviceDialog({ device, onClose, onSaved }: { device?: Device; onClose: () => void; onSaved?: (d: Device) => void }) {
  const client = useQueryClient()
  const sites = useSites()
  const types = useDeviceTypes()
  const formId = useId()
  const perm = usePermission()
  const [initial] = useState<DeviceFormValues>(() => device ? {
    site_id: device.site_id, type_id: device.type_id, name: device.name, asset_tag: device.asset_tag ?? '', serial_number: device.serial_number ?? '',
    serial_verified: device.serial_verified, owner_label: device.owner_label ?? '', mounting_note: device.mounting_note ?? '', notes: device.notes ?? ''
  } : emptyDeviceForm)
  const [form, setForm] = useState<DeviceFormValues>(initial)
  const [credentialId, setCredentialId] = useState('')
  const offerBmc = !device && form.site_id !== '' && perm.can('credentials.manage', form.site_id)
  const credentials = useAvailableCredentials(form.site_id, offerBmc)
  const chosen = credentials.data?.find(c => c.id === credentialId)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: (v: NonNullable<ReturnType<typeof read>>) => device
      ? api.updateDevice(device.id, {
        row_version: device.row_version, name: v.name, asset_tag: v.asset_tag, serial_number: v.serial_number, serial_verified: v.serial_verified,
        owner_label: v.owner_label, mounting_note: v.mounting_note, notes: v.notes
      })
      : api.createDevice({ ...v, ...(offerBmc && chosen ? { bmc_credential_id: chosen.id } : {}) }),
    onSuccess: saved => {
      for (const k of ['devices', 'device', 'elevation', 'racks', 'credentials', 'credential']) void client.invalidateQueries({ queryKey: [k] })
      onSaved?.(saved)
      onClose()
    },
    onError: err => setError(errorText(err))
  })
  function read() {
    const r = validateDevice(form, device ? 'edit' : 'create')
    setErrors(r.ok ? {} : r.errors)
    return r.ok ? r.value : null
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    const v = read()
    if (v) save.mutate(v)
  }
  const set = (k: keyof DeviceFormValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value })
  const typeOptions = (types.data ?? []).map(t => ({
    value: t.id,
    label: `${t.manufacturer_name} ${t.model} (${categoryLabel[t.category] ?? t.category}, ${t.height_u === 0 ? '0U' : `${t.height_u} U`})`
  }))

  const type = device
    ? { manufacturer_name: device.manufacturer_name, model: device.type_model, category: device.category, height_u: device.type_height_u, depth: device.type_depth }
    : types.data?.find(t => t.id === form.type_id) ?? null
  const site = device ? device.site_code : sites.data?.find(s => s.id === form.site_id)
  const siteLabel = typeof site === 'string' ? site : site ? `${site.code} · ${site.name}` : null
  const placement = device?.placement ? placementSummary(device.placement)
    : type?.height_u === 0 ? 'No rack units needed' : device ? 'Not installed in a rack' : 'Not installed yet. Install it in a rack after creating it.'
  const extraOpen = !!(errors.owner_label || errors.mounting_note || errors.notes)

  return <SplitEditor
    title={device ? `Edit ${device.name}` : 'Add device'}
    description={device
      ? 'Site, type, rack location and status cannot be changed here. Use Change site or Move device instead; status follows installation and hostname.'
      : 'New devices start as Planned and are not assigned to a rack. Install the device in a rack after creating it.'}
    formId={formId} busy={save.isPending} dirty={changed(initial, form) || credentialId !== ''} onClose={onClose}
    submitLabel={device ? 'Save changes' : 'Create device'}
    footerNote="Nothing is saved until you select the button."
    preview={<DevicePreview name={form.name} siteLabel={siteLabel} type={type} typeState={device ? 'ready' : types.isPending ? 'loading' : types.isError ? 'error' : 'none'}
      lifecycle={device?.lifecycle ?? 'planned'} hostname={device?.hostname ?? null} assetTag={form.asset_tag} serial={form.serial_number} serialVerified={form.serial_verified} owner={form.owner_label} placement={placement}
      {...(offerBmc ? { bmc: chosen?.label ?? NONE } : {})} />}>
    <form id={formId} onSubmit={submit} noValidate>
      <EditorSection title="Identity">
        <Field label="Device name" value={form.name} onChange={set('name')} error={errors.name} autoFocus />
        {!device && <div className="field-row">
          <SelectField label="Site" value={form.site_id} onChange={e => { setForm({ ...form, site_id: e.target.value }); setCredentialId('') }}
            placeholder={sites.isPending ? 'Loading sites…' : 'Select site'} error={errors.site_id} options={(sites.data ?? []).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))} />
          <SelectField label="Device type" value={form.type_id} onChange={e => setForm({ ...form, type_id: e.target.value })}
            placeholder={types.isPending ? 'Loading device types…' : 'Select device type'} error={errors.type_id} options={typeOptions}
            hint={types.data && !types.data.length ? 'No device types yet. Create one on the Device Types page.' : undefined} />
        </div>}
      </EditorSection>
      <EditorSection title="Asset identification">
        <div className="field-row">
          <Field label="Asset tag" value={form.asset_tag} onChange={set('asset_tag')} error={errors.asset_tag} spellCheck={false} />
          <Field label="Serial number" value={form.serial_number} onChange={set('serial_number')} error={errors.serial_number} spellCheck={false} />
        </div>
        <CheckField label="Serial number verified" checked={form.serial_verified} onChange={e => setForm({ ...form, serial_verified: e.target.checked })}
          hint="Select only if the serial number has been checked against the physical label or purchase documentation." />
      </EditorSection>
      {offerBmc && <EditorSection title="BMC" description="Optional. You can also register the BMC later from the device page.">
        <SelectField label="BMC credential" value={credentialId} onChange={e => setCredentialId(e.target.value)} disabled={!credentials.data?.length}
          placeholder={credentials.isPending ? 'Loading credentials…' : 'None'} options={(credentials.data ?? []).map(credentialOption)}
          hint={credentials.isError ? errorText(credentials.error)
            : credentials.data && !credentials.data.length ? 'No available credentials at this site. Add one on the Credential Vault page.'
              : chosen ? `Registers the BMC at ${credentialAddress(chosen) ?? NONE} and tests its login. After that login the credential stays with this device.`
                : 'Only unused credentials of this site are listed.'} />
      </EditorSection>}
      <EditorSection title="Additional information" description="Owner, mounting notes and notes." optional
        open={extraOpen || !!(device && (form.owner_label || form.mounting_note || form.notes))}>
        <Field label="Owner" value={form.owner_label} onChange={set('owner_label')} error={errors.owner_label} />
        <Field label="Mounting notes" value={form.mounting_note} onChange={set('mounting_note')} error={errors.mounting_note} hint="For 0U or non-rack devices, for example &quot;Vertical PDU, left side&quot;." />
        <TextAreaField label="Notes" value={form.notes} onChange={set('notes')} error={errors.notes} />
      </EditorSection>
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
}
