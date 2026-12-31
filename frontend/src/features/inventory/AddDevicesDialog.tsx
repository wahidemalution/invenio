import { useId, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, ApiError } from '@/api/client'
import { changed } from '@/components/editor/changed'
import { EditorNotice, EditorPreview, EditorSection, PreviewCard, SplitEditor } from '@/components/editor/SplitEditor'
import { CheckField, SelectField, TextAreaField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { repeatedSerial } from '@/components/form/rows'
import { RowsEditor, RowsPreview } from '@/components/form/RowsEditor'
import { Fact, Facts } from '@/components/layout/Facts'
import { errorText } from '@/features/auth/messages'
import { categoryLabel } from './elevation'
import { nameSeries } from './forms'
import { HardwareSchematic } from './previews'
import { LifecycleStatus, orNone, useDeviceTypes, useSites } from './shared'

const MAX_ROWS = 64
const emptyRow = { name: '', serial: '', tag: '' }
type DeviceRow = typeof emptyRow
const columns = [{ key: 'name', label: 'Device name', maxLength: 200 }, { key: 'serial', label: 'Serial number', maxLength: 128 }, { key: 'tag', label: 'Asset tag', maxLength: 64 }]
const start = { siteId: '', typeId: '', first: '', owner: '', notes: '', verified: false }

function saveError(err: unknown): string {
  const row = err instanceof ApiError ? err.details?.row : undefined
  return typeof row === 'number' ? `Row ${row}: ${errorText(err)}` : errorText(err)
}

/** Creates several devices of one type at one site, all or none (ADR-0027). */
export function AddDevicesDialog({ onDone, onClose }: { onDone: (text: string) => void; onClose: () => void }) {
  const client = useQueryClient()
  const formId = useId()
  const sites = useSites()
  const types = useDeviceTypes()
  const [form, setForm] = useState(start)
  const [rows, setRows] = useState<DeviceRow[]>([emptyRow])
  const [errors, setErrors] = useState<{ site?: string; type?: string; rows?: string }>({})
  const save = useMutation({
    mutationFn: () => api.createDevices({ site_id: form.siteId, type_id: form.typeId, owner_label: form.owner.trim() || null, notes: form.notes.trim() || null, serial_verified: form.verified,
      items: rows.map(r => ({ name: r.name.trim(), serial_number: r.serial.trim() || null, asset_tag: r.tag.trim() || null })) }),
    onSuccess: r => {
      void client.invalidateQueries({ queryKey: ['devices'] })
      void client.invalidateQueries({ queryKey: ['device-types'] })
      onDone(`${r.items.length} ${r.items.length === 1 ? 'device' : 'devices'} created.`)
    }
  })
  /** Names follow the first one until the user writes another. */
  function rename(first: string) {
    const old = nameSeries(form.first, rows.length)
    const names = nameSeries(first, rows.length)
    setForm({ ...form, first })
    setRows(rows.map((r, i) => !r.name || r.name === old[i] ? { ...r, name: names[i]! } : r))
  }
  function changeRows(next: DeviceRow[]) {
    const names = nameSeries(form.first, next.length)
    setRows(next.map((r, i) => i >= rows.length && !r.name ? { ...r, name: names[i]! } : r))
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    const unnamed = rows.findIndex(r => !r.name.trim())
    const found = {
      site: form.siteId ? undefined : 'Select a site.', type: form.typeId ? undefined : 'Select a device type.',
      rows: unnamed >= 0 ? `Row ${unnamed + 1}: device name is required.` : repeatedSerial(rows.map(r => r.serial)) ?? undefined
    }
    setErrors(found)
    if (!Object.values(found).some(Boolean)) save.mutate()
  }
  const site = sites.data?.find(s => s.id === form.siteId)
  const type = types.data?.find(t => t.id === form.typeId)
  return <SplitEditor title="Add several devices" description="For devices of the same type at one site. New devices start as Planned and are not assigned to a rack." formId={formId} busy={save.isPending}
    dirty={changed({ form: start, rows: [emptyRow] }, { form, rows })} onClose={onClose} submitLabel={`Create ${rows.length} ${rows.length === 1 ? 'device' : 'devices'}`} footerNote="Nothing is saved until you select the button."
    preview={<EditorPreview>
      <PreviewCard visual={type ? <HardwareSchematic heightU={type.height_u} category={type.category} /> : <p className="hw-caption">Select a device type to draw the device.</p>}
        title={type ? `${type.manufacturer_name} ${type.model}` : 'No device type selected'} subtitle={type ? categoryLabel[type.category] ?? type.category : undefined} status={<LifecycleStatus value="planned" />}>
        <Facts label="Devices preview">
          <Fact label="Site">{site ? `${site.code} · ${site.name}` : 'Not selected'}</Fact>
          <Fact label="Owner">{orNone(form.owner.trim())}</Fact>
        </Facts>
        <RowsPreview label="Devices" rows={rows.map(r => ({ main: r.name, missing: 'No name', note: r.serial }))} />
      </PreviewCard>
      <EditorNotice>Register the BMC of each device afterwards. Every BMC has its own credential.</EditorNotice>
    </EditorPreview>}>
    <form id={formId} onSubmit={submit} noValidate>
      <EditorSection title="The same for all">
        <SelectField label="Site" value={form.siteId} error={errors.site} placeholder={sites.isPending ? 'Loading sites…' : 'Select site'} options={(sites.data ?? []).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))} onChange={e => setForm({ ...form, siteId: e.target.value })} />
        <SelectField label="Device type" value={form.typeId} error={errors.type} placeholder={types.isPending ? 'Loading device types…' : 'Select device type'} onChange={e => setForm({ ...form, typeId: e.target.value })}
          options={(types.data ?? []).map(t => ({ value: t.id, label: `${t.manufacturer_name} ${t.model} (${categoryLabel[t.category] ?? t.category}, ${t.height_u} U)` }))}
          hint={types.data && !types.data.length ? 'No device types yet. Create one on the Device Types page.' : undefined} />
        <Field label="First device name" value={form.first} onChange={e => rename(e.target.value)} maxLength={190} spellCheck={false} autoComplete="off" hint="The next names count on from it: srv-01, srv-02, srv-03." />
      </EditorSection>
      <EditorSection title="Devices" description="Set the quantity, then type, scan or paste what differs. A list copied from a spreadsheet fills the columns in this order.">
        <RowsEditor columns={columns} rows={rows} empty={emptyRow} max={MAX_ROWS} onChange={next => changeRows(next as DeviceRow[])}
          isEmpty={(r, i) => !r.serial?.trim() && !r.tag?.trim() && (!r.name?.trim() || r.name === nameSeries(form.first, rows.length)[i])} />
        <CheckField label="Serial numbers verified" checked={form.verified} onChange={e => setForm({ ...form, verified: e.target.checked })} hint="Select only if they have been checked against the physical labels or purchase documentation." />
      </EditorSection>
      <EditorSection title="Additional information" description="Owner and notes, the same for all devices." optional>
        <Field label="Owner" value={form.owner} onChange={e => setForm({ ...form, owner: e.target.value })} maxLength={200} />
        <TextAreaField label="Notes" value={form.notes} onChange={e => setForm({ ...form, notes: e.target.value })} maxLength={2000} />
      </EditorSection>
      <FormError>{errors.rows ?? (save.isError ? saveError(save.error) : '')}</FormError>
    </form>
  </SplitEditor>
}
