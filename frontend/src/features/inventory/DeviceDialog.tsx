import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type Device } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CheckField, SelectField, TextAreaField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { errorText } from '@/features/auth/messages'
import { categoryLabel, lifecycleLabel } from './elevation'
import { emptyDeviceForm, validateDevice, type DeviceFormValues, type FieldErrors } from './forms'
import { useDeviceTypes, useSites } from './shared'

const lifecycleOptions = ['planned', 'active', 'maintenance'].map(value => ({ value, label: lifecycleLabel[value] as string }))

/** Create (no `device`) or edit one device. Site, type and placement are fixed after creation. */
export function DeviceDialog({ device, onClose, onSaved }: { device?: Device; onClose: () => void; onSaved?: (d: Device) => void }) {
  const client = useQueryClient()
  const sites = useSites()
  const types = useDeviceTypes()
  const [form, setForm] = useState<DeviceFormValues>(device ? {
    site_id: device.site_id, type_id: device.type_id, name: device.name, asset_tag: device.asset_tag ?? '', serial_number: device.serial_number ?? '',
    serial_verified: device.serial_verified, lifecycle: device.lifecycle, owner_label: device.owner_label ?? '', mounting_note: device.mounting_note ?? '', notes: device.notes ?? ''
  } : emptyDeviceForm)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: (v: NonNullable<ReturnType<typeof read>>) => device
      ? api.updateDevice(device.id, {
        row_version: device.row_version, name: v.name, asset_tag: v.asset_tag, serial_number: v.serial_number, serial_verified: v.serial_verified,
        lifecycle: v.lifecycle, owner_label: v.owner_label, mounting_note: v.mounting_note, notes: v.notes
      })
      : api.createDevice(v),
    onSuccess: saved => {
      for (const k of ['devices', 'device', 'elevation', 'racks']) void client.invalidateQueries({ queryKey: [k] })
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

  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>{device ? `Edit ${device.name}` : 'Add device'}</DialogTitle>
        <DialogDescription>{device ? 'Site, type, and rack location cannot be changed here. Use Move device to change its location.' : 'New devices are not assigned to a rack. Install the device in a rack after creating it.'}</DialogDescription>
      </DialogHeader>
      <form className="auth-form" onSubmit={submit} noValidate>
        {!device && <SelectField label="Site" value={form.site_id} onChange={e => setForm({ ...form, site_id: e.target.value })}
          placeholder={sites.isPending ? 'Loading sites…' : 'Select site'} error={errors.site_id} options={(sites.data ?? []).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))} />}
        {!device && <SelectField label="Device type" value={form.type_id} onChange={e => setForm({ ...form, type_id: e.target.value })}
          placeholder={types.isPending ? 'Loading device types…' : 'Select device type'} error={errors.type_id} options={typeOptions}
          hint={types.data && !types.data.length ? 'No device types yet. Create one on the Device Types page.' : undefined} />}
        <Field label="Device name" value={form.name} onChange={set('name')} error={errors.name} autoFocus />
        <div className="field-row">
          <Field label="Asset tag" value={form.asset_tag} onChange={set('asset_tag')} error={errors.asset_tag} spellCheck={false} />
          <Field label="Serial number" value={form.serial_number} onChange={set('serial_number')} error={errors.serial_number} spellCheck={false} />
        </div>
        <CheckField label="Serial number verified" checked={form.serial_verified} onChange={e => setForm({ ...form, serial_verified: e.target.checked })}
          hint="Select only if the serial number has been checked against the physical label or purchase documentation." />
        <SelectField label="Lifecycle" value={form.lifecycle} onChange={e => setForm({ ...form, lifecycle: e.target.value })} options={lifecycleOptions} error={errors.lifecycle} />
        <Field label="Owner" value={form.owner_label} onChange={set('owner_label')} error={errors.owner_label} />
        <Field label="Mounting notes" value={form.mounting_note} onChange={set('mounting_note')} error={errors.mounting_note} hint="For 0U or non-rack devices, for example &quot;Vertical PDU, left side&quot;." />
        <TextAreaField label="Notes" value={form.notes} onChange={set('notes')} error={errors.notes} />
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : device ? 'Save changes' : 'Create device'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
