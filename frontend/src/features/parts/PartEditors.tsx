import { useId, useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type Device, type Part, type PartKind, type PartStatus, type PartType } from '@/api/client'
import { changed } from '@/components/editor/changed'
import { EditorPreview, EditorSection, PreviewCard, SplitEditor } from '@/components/editor/SplitEditor'
import { SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { repeatedSerial } from '@/components/form/rows'
import { RowsEditor, RowsPreview } from '@/components/form/RowsEditor'
import { Fact, Facts } from '@/components/layout/Facts'
import { Status } from '@/components/status/Status'
import { orNone, useSites } from '@/features/inventory/shared'
import { emptyPurchase, purchaseForm, purchaseValues, usePartTypeField, usePurchaseFields, type PurchaseForm } from './PartFields'
import { DevicePicker } from './PartPickers'
import { formatDate, modelText, options, partError, partKindLabel, partName, partStatusLabel, partStatusTone, refreshParts, specText } from './parts'

const MAX_ROWS = 200
const emptyRow = { serial: '', slot: '' }
const serialColumn = { key: 'serial', label: 'Serial number', maxLength: 128 }
const slotColumn = { key: 'slot', label: 'Slot', maxLength: 100 }

function PartPreview({ kind, type, form, status, place, rows }: { kind: PartKind; type?: Pick<PartType, 'manufacturer' | 'model' | 'part_number' | 'capacity_gb' | 'media' | 'speed_mts' | 'power_w'>
  form: PurchaseForm; status: PartStatus; place: string | null; rows: { serial: string; slot: string }[] }) {
  return <EditorPreview>
    <PreviewCard title={type ? modelText(type) : 'No part type selected'} subtitle={partKindLabel[kind]} status={<Status tone={partStatusTone[status]}>{partStatusLabel[status]}</Status>}>
      <Facts label="Part preview">
        <Fact label="Specification">{orNone(type && specText(type))}</Fact>
        <Fact label="Part number">{orNone(type?.part_number)}</Fact>
        <Fact label={status === 'installed' ? 'Device' : 'Site'}>{place ?? 'Not selected'}</Fact>
        <Fact label="Warranty until">{form.warranty_until ? formatDate(form.warranty_until) : orNone(null)}</Fact>
      </Facts>
      <RowsPreview label="Serial numbers" rows={rows.map(r => ({ main: r.serial, missing: 'No serial number', note: r.slot }))} />
    </PreviewCard>
  </EditorPreview>
}

/** Records one or more parts of the same type, in a given device or wherever the user says. */
export function AddPartsDialog({ device, onDone, onClose }: { device?: Device; onDone: (text: string) => void; onClose: () => void }) {
  const client = useQueryClient()
  const formId = useId()
  const sites = useSites()
  const [kind, setKind] = useState<PartKind>('disk')
  const [typeId, setTypeId] = useState('')
  const [form, setForm] = useState(emptyPurchase)
  const [rows, setRows] = useState([emptyRow])
  const [status, setStatus] = useState<PartStatus>(device ? 'installed' : 'spare')
  const [siteId, setSiteId] = useState('')
  const [target, setTarget] = useState<Pick<Device, 'id' | 'name' | 'site_code'> | undefined>(device)
  const [errors, setErrors] = useState<{ type?: string; place?: string; rows?: string }>({})
  const installed = status === 'installed'
  const { field, dialog, type } = usePartTypeField({ kind, value: typeId, onChange: setTypeId, error: errors.type })
  const purchase = usePurchaseFields({ form, onChange: setForm })
  const save = useMutation({
    mutationFn: () => api.createParts({ type_id: typeId, ...purchaseValues(form), status, ...(installed ? { device_id: target!.id } : { site_id: siteId }),
      items: rows.map(r => ({ serial_number: r.serial.trim() || null, slot: installed ? r.slot.trim() || null : null })) }),
    onSuccess: r => { refreshParts(client); onDone(`${r.items.length} ${r.items.length === 1 ? 'part' : 'parts'} added.`) }
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    const found = {
      type: typeId ? undefined : 'Select a part type.',
      place: installed ? target ? undefined : 'Select a device.' : siteId ? undefined : 'Select a site.',
      rows: repeatedSerial(rows.map(r => r.serial)) ?? undefined
    }
    setErrors(found)
    if (!Object.values(found).some(Boolean)) save.mutate()
  }
  const site = sites.data?.find(s => s.id === siteId)
  return <>
    <SplitEditor title={device ? `Add parts to ${device.name}` : 'Add parts'} description="One form for parts of the same type. Only the serial numbers differ."
      formId={formId} busy={save.isPending} dirty={changed({ typeId: '', form: emptyPurchase, rows: [emptyRow], siteId: '', target: device?.id }, { typeId, form, rows, siteId, target: target?.id })}
      onClose={onClose} submitLabel={`Add ${rows.length} ${rows.length === 1 ? 'part' : 'parts'}`} footerNote="Nothing is saved until you select the button."
      preview={<PartPreview kind={kind} type={type} form={form} status={status} place={installed ? target ? `${target.name} (${target.site_code})` : null : site ? `${site.code} · ${site.name}` : null} rows={installed ? rows : rows.map(r => ({ ...r, slot: '' }))} />}>
      <form id={formId} onSubmit={submit} noValidate>
        <EditorSection title="Part">
          <SelectField label="Kind" value={kind} options={options(partKindLabel)} onChange={e => { setKind(e.target.value as PartKind); setTypeId('') }} />
          {field}
        </EditorSection>
        {!device && <EditorSection title="Location">
          <SelectField label="Status" value={status} options={options(partStatusLabel)} onChange={e => setStatus(e.target.value as PartStatus)} />
          {installed ? <><DevicePicker chosen={target?.id ?? ''} onPick={setTarget} />{errors.place && <p className="field-error" role="alert">{errors.place}</p>}</>
            : <SelectField label="Site" value={siteId} error={errors.place} placeholder={sites.isPending ? 'Loading sites…' : 'Select site'} options={(sites.data ?? []).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))} onChange={e => setSiteId(e.target.value)} />}
        </EditorSection>}
        <EditorSection title="Serial numbers" description="Set the quantity, then type, scan or paste the serial numbers. Leave one empty when it is not known.">
          <RowsEditor columns={installed ? [serialColumn, slotColumn] : [serialColumn]} rows={rows} empty={emptyRow} max={MAX_ROWS} onChange={next => setRows(next as typeof rows)} />
        </EditorSection>
        {purchase.fields}
        <FormError>{errors.rows ?? (save.isError ? partError(save.error) : '')}</FormError>
      </form>
    </SplitEditor>
    {dialog}{purchase.dialog}
  </>
}

/** Corrects what is recorded for a part. Its place changes with Install, Replace and Remove. */
export function EditPartDialog({ part, onDone, onClose }: { part: Part; onDone: (text: string) => void; onClose: () => void }) {
  const client = useQueryClient()
  const formId = useId()
  const [initial] = useState(() => ({ serial: part.serial_number ?? '', typeId: part.type_id, form: purchaseForm(part) }))
  const [serial, setSerial] = useState(initial.serial)
  const [typeId, setTypeId] = useState(initial.typeId)
  const [form, setForm] = useState(initial.form)
  const { field, dialog, type } = usePartTypeField({ kind: part.kind, value: typeId, onChange: setTypeId, error: typeId ? undefined : 'Select a part type.', current: part })
  const purchase = usePurchaseFields({ form, onChange: setForm, open: !!(part.vendor_id || part.purchased_on || part.warranty_until || part.notes), current: part })
  const save = useMutation({
    mutationFn: () => api.updatePart(part.id, { row_version: part.row_version, type_id: typeId, serial_number: serial.trim() || null, ...purchaseValues(form) }),
    onSuccess: p => { refreshParts(client); onDone(`${partName(p)} is updated.`) }
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    if (typeId) save.mutate()
  }
  return <>
    <SplitEditor title={`Edit ${partName(part)}`} description="Status, device and slot are changed with Install, Replace or Remove." formId={formId} busy={save.isPending} dirty={changed(initial, { serial, typeId, form })}
      onClose={onClose} submitLabel="Save changes" footerNote="Nothing is saved until you select the button."
      preview={<PartPreview kind={part.kind} type={type ?? (typeId === part.type_id ? part : undefined)} form={form} status={part.status} place={part.device_name ?? part.site_code} rows={[{ serial, slot: part.slot ?? '' }]} />}>
      <form id={formId} onSubmit={submit} noValidate>
        <EditorSection title={partKindLabel[part.kind]}>
          <Field label="Serial number" value={serial} onChange={e => setSerial(e.target.value)} maxLength={128} spellCheck={false} autoFocus />
          {field}
        </EditorSection>
        {purchase.fields}
        <FormError>{save.isError ? partError(save.error) : ''}</FormError>
      </form>
    </SplitEditor>
    {dialog}{purchase.dialog}
  </>
}
