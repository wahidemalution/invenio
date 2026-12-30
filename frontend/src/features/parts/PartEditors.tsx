import { useId, useState, type ClipboardEvent, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Plus, X } from 'lucide-react'
import { api, type Device, type Part, type PartKind, type PartStatus } from '@/api/client'
import { changed } from '@/components/editor/changed'
import { EditorPreview, EditorSection, PreviewCard, SplitEditor } from '@/components/editor/SplitEditor'
import { SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { Status } from '@/components/status/Status'
import { Button } from '@/components/ui/button'
import { orNone, useSites } from '@/features/inventory/shared'
import { checkPart, emptyPart, ModelFields, partForm, partValues, PurchaseFields, type PartErrors, type PartForm } from './PartFields'
import { DevicePicker } from './PartPickers'
import { formatDate, modelText, options, partError, partKindLabel, partName, partStatusLabel, partStatusTone, refreshParts, specText, splitSerials } from './parts'

const MAX_ROWS = 64
const emptyRow = { serial: '', slot: '' }

function PartPreview({ kind, form, status, place, rows }: { kind: PartKind; form: PartForm; status: PartStatus; place: string | null; rows: { serial: string; slot: string }[] }) {
  const v = partValues(kind, form)
  const spec = Object.keys(checkPart(kind, form)).length ? '' : specText(v)
  return <EditorPreview>
    <PreviewCard title={modelText(v) || 'No model entered'} subtitle={partKindLabel[kind]} status={<Status tone={partStatusTone[status]}>{partStatusLabel[status]}</Status>}>
      <Facts label="Part preview">
        <Fact label="Specification">{orNone(spec)}</Fact>
        <Fact label="Part number">{orNone(v.part_number)}</Fact>
        <Fact label={status === 'installed' ? 'Device' : 'Site'}>{place ?? 'Not selected'}</Fact>
        <Fact label="Warranty until">{v.warranty_until ? formatDate(v.warranty_until) : orNone(null)}</Fact>
      </Facts>
      <ol className="part-preview-list" aria-label="Serial numbers">{rows.map((r, i) => <li key={i}><span className={r.serial.trim() ? 'mono' : 'muted'}>{r.serial.trim() || 'No serial number'}</span>{r.slot.trim() && <small>{r.slot.trim()}</small>}</li>)}</ol>
    </PreviewCard>
  </EditorPreview>
}

/** Records one or more parts of the same model, in a given device or wherever the user says. */
export function AddPartsDialog({ device, onDone, onClose }: { device?: Device; onDone: (text: string) => void; onClose: () => void }) {
  const client = useQueryClient()
  const formId = useId()
  const sites = useSites()
  const [kind, setKind] = useState<PartKind>('disk')
  const [form, setForm] = useState<PartForm>(emptyPart)
  const [rows, setRows] = useState([emptyRow])
  const [status, setStatus] = useState<PartStatus>(device ? 'installed' : 'spare')
  const [siteId, setSiteId] = useState('')
  const [target, setTarget] = useState<Pick<Device, 'id' | 'name' | 'site_code'> | undefined>(device)
  const [errors, setErrors] = useState<PartErrors & { place?: string }>({})
  const installed = status === 'installed'
  const save = useMutation({
    mutationFn: () => api.createParts({ kind, ...partValues(kind, form), status, ...(installed ? { device_id: target!.id } : { site_id: siteId }),
      items: rows.map(r => ({ serial_number: r.serial.trim() || null, slot: installed ? r.slot.trim() || null : null })) }),
    onSuccess: r => { refreshParts(client); onDone(`${r.items.length} ${r.items.length === 1 ? 'part' : 'parts'} added.`) }
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    const found = { ...checkPart(kind, form), ...(installed ? !target && { place: 'Select a device.' } : !siteId && { place: 'Select a site.' }) }
    setErrors(found)
    if (!Object.keys(found).length) save.mutate()
  }
  const setRow = (i: number, v: Partial<typeof emptyRow>) => setRows(rows.map((r, n) => n === i ? { ...r, ...v } : r))
  function paste(i: number, e: ClipboardEvent) {
    const serials = splitSerials(e.clipboardData.getData('text'))
    if (serials.length < 2) return
    e.preventDefault()
    const next = [...rows]
    serials.forEach((serial, n) => { next[i + n] = { slot: '', ...next[i + n], serial } })
    setRows(next.slice(0, MAX_ROWS))
  }
  const count = `${rows.length} ${rows.length === 1 ? 'part' : 'parts'}`
  const site = sites.data?.find(s => s.id === siteId)
  return <SplitEditor title={device ? `Add parts to ${device.name}` : 'Add parts'} description="One form for parts of the same model. Each gets its own serial number."
    formId={formId} busy={save.isPending} dirty={changed({ kind: 'disk', form: emptyPart, rows: [emptyRow], siteId: '', target: device?.id }, { kind, form, rows, siteId, target: target?.id })}
    onClose={onClose} submitLabel={`Add ${count}`} footerNote="Nothing is saved until you select the button."
    preview={<PartPreview kind={kind} form={form} status={status} place={installed ? target ? `${target.name} (${target.site_code})` : null : site ? `${site.code} · ${site.name}` : null} rows={installed ? rows : rows.map(r => ({ ...r, slot: '' }))} />}>
    <form id={formId} onSubmit={submit} noValidate>
      <EditorSection title="Part">
        <SelectField label="Kind" value={kind} options={options(partKindLabel)} onChange={e => setKind(e.target.value as PartKind)} />
        <ModelFields kind={kind} form={form} errors={errors} onChange={setForm} />
      </EditorSection>
      {!device && <EditorSection title="Location">
        <SelectField label="Status" value={status} options={options(partStatusLabel)} onChange={e => setStatus(e.target.value as PartStatus)} />
        {installed ? <><DevicePicker chosen={target?.id ?? ''} onPick={setTarget} />{errors.place && <p className="field-error" role="alert">{errors.place}</p>}</>
          : <SelectField label="Site" value={siteId} error={errors.place} placeholder={sites.isPending ? 'Loading sites…' : 'Select site'} options={(sites.data ?? []).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))} onChange={e => setSiteId(e.target.value)} />}
      </EditorSection>}
      <EditorSection title="Serial numbers" description="Paste a list to fill one row for each line. Leave a serial number empty when it is not known.">
        <div className={installed ? 'serial-rows with-slot' : 'serial-rows'}>
          {rows.map((r, i) => <div key={i} className="serial-row">
            <Field label={`Serial number ${i + 1}`} value={r.serial} maxLength={128} spellCheck={false} autoComplete="off" onPaste={e => paste(i, e)} onChange={e => setRow(i, { serial: e.target.value })} />
            {installed && <Field label={`Slot ${i + 1}`} value={r.slot} maxLength={100} spellCheck={false} autoComplete="off" onChange={e => setRow(i, { slot: e.target.value })} />}
            <Button type="button" variant="ghost" size="icon" aria-label={`Remove row ${i + 1}`} title="Remove row" disabled={rows.length === 1} onClick={() => setRows(rows.filter((_, n) => n !== i))}><X /></Button>
          </div>)}
        </div>
        <div><Button type="button" variant="outline" size="sm" disabled={rows.length >= MAX_ROWS} onClick={() => setRows([...rows, emptyRow])}><Plus />Add row</Button></div>
      </EditorSection>
      <PurchaseFields form={form} onChange={setForm} />
      <FormError>{save.isError ? partError(save.error) : ''}</FormError>
    </form>
  </SplitEditor>
}

/** Corrects what describes a part. Its place changes with Install, Replace and Remove. */
export function EditPartDialog({ part, onDone, onClose }: { part: Part; onDone: (text: string) => void; onClose: () => void }) {
  const client = useQueryClient()
  const formId = useId()
  const [initial] = useState(() => ({ serial: part.serial_number ?? '', form: partForm(part) }))
  const [serial, setSerial] = useState(initial.serial)
  const [form, setForm] = useState(initial.form)
  const [errors, setErrors] = useState<PartErrors>({})
  const save = useMutation({
    mutationFn: () => api.updatePart(part.id, { row_version: part.row_version, serial_number: serial.trim() || null, ...partValues(part.kind, form) }),
    onSuccess: p => { refreshParts(client); onDone(`${partName(p)} is updated.`) }
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    const found = checkPart(part.kind, form)
    setErrors(found)
    if (!Object.keys(found).length) save.mutate()
  }
  return <SplitEditor title={`Edit ${partName(part)}`} description="Status, device and slot are changed with Install, Replace or Remove." formId={formId} busy={save.isPending} dirty={changed(initial, { serial, form })}
    onClose={onClose} submitLabel="Save changes" footerNote="Nothing is saved until you select the button."
    preview={<PartPreview kind={part.kind} form={form} status={part.status} place={part.device_name ?? part.site_code} rows={[{ serial, slot: part.slot ?? '' }]} />}>
    <form id={formId} onSubmit={submit} noValidate>
      <EditorSection title={partKindLabel[part.kind]}>
        <Field label="Serial number" value={serial} onChange={e => setSerial(e.target.value)} maxLength={128} spellCheck={false} autoFocus />
        <ModelFields kind={part.kind} form={form} errors={errors} onChange={setForm} />
      </EditorSection>
      <PurchaseFields form={form} onChange={setForm} open={!!(part.vendor || part.purchased_on || part.warranty_until || part.notes)} />
      <FormError>{save.isError ? partError(save.error) : ''}</FormError>
    </form>
  </SplitEditor>
}
