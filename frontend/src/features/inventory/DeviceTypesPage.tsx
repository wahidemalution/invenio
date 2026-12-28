import { useId, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type DeviceType } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EditorNotice, EditorPreview, EditorSection, PreviewCard, SplitEditor } from '@/components/editor/SplitEditor'
import { changed } from '@/components/editor/changed'
import { Card } from '@/components/ui/card'
import { TableBody, TableCell, TableRow } from '@/components/ui/table'
import { SelectField, TextAreaField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { errorText } from '@/features/auth/messages'
import { categoryLabel } from './elevation'
import { formatSpeed } from './cables'
import { HardwareSchematic } from './previews'
import { interfaceKinds, validateDeviceType, wholeNumber, type DeviceTypeFormValues, type FieldErrors } from './forms'
import { countText, ListPage, ListTable, ListToolbar } from './ListPage'
import { NONE, useDeviceTypes, usePermission } from './shared'

const kindLabel: Record<string, string> = {
  rj45: 'RJ45', sfp: 'SFP', sfp_plus: 'SFP+', sfp28: 'SFP28', qsfp_plus: 'QSFP+', qsfp28: 'QSFP28', bmc: 'BMC', console: 'Console', other: 'Other'
}

const MAX_LISTED_TEMPLATES = 12

/** Read-only picture of the draft type: schematic from the draft height and category, then its templates as entered. */
function TypePreview({ form, manufacturer, locked, editing }: { form: DeviceTypeFormValues; manufacturer: string; locked?: string; editing: boolean }) {
  const h = wholeNumber(form.height_u)
  const height = h !== null && !Number.isNaN(h) && h <= 100 ? h : null
  const speed = (raw: string) => {
    const n = wholeNumber(raw)
    return n === null || Number.isNaN(n) || n < 1 ? NONE : formatSpeed(n)
  }
  const listed = form.templates.slice(0, MAX_LISTED_TEMPLATES)
  const count = form.templates.length
  return <EditorPreview state={editing ? 'Proposed changes, not saved' : 'Draft, not saved'}>
    <PreviewCard
      visual={height !== null ? <HardwareSchematic heightU={height} category={form.category} />
        : <p className="hw-caption">Enter a height from 0 to 100 U to draw the device.</p>}
      title={form.model.trim() || <span className="preview-empty">Unnamed model</span>}
      subtitle={manufacturer.trim() || 'No manufacturer yet'}>
      <Facts label="Device type preview">
        <Fact label="Category">{categoryLabel[form.category] ?? form.category}</Fact>
        <Fact label="Height">{height === null ? NONE : height === 0 ? '0U (non-rack)' : `${height} U`}</Fact>
        <Fact label="Depth">{form.depth === 'half' ? 'Half depth' : 'Full depth'}</Fact>
        <Fact label="Interface templates" wide>{count
          ? <>{count} {count === 1 ? 'template' : 'templates'}
            <ul className="plain-list" aria-label="Interface templates as entered">
              {listed.map((t, i) => <li key={i}><span>
                {t.name.trim() || <span className="preview-empty">Unnamed</span>} · {kindLabel[t.kind] ?? t.kind} · {speed(t.speed_mbps)}
              </span></li>)}
              {count > listed.length && <li className="muted">and {count - listed.length} more</li>}
            </ul></>
          : 'None. New devices of this type start without interfaces.'}</Fact>
      </Facts>
    </PreviewCard>
    {locked && <EditorNotice title={locked} />}
    {editing && <EditorNotice>Saving does not change interfaces on existing devices.</EditorNotice>}
  </EditorPreview>
}

function TypeDialog({ type, onClose }: { type?: DeviceType; onClose: () => void }) {
  const client = useQueryClient()
  const formId = useId()
  const [initial] = useState<DeviceTypeFormValues>(() => ({
    manufacturer: type?.manufacturer_name ?? '', model: type?.model ?? '', category: type?.category ?? 'server', height_u: String(type?.height_u ?? 1),
    depth: type?.depth ?? 'full', notes: type?.notes ?? '',
    templates: (type?.interface_templates ?? []).map(t => ({ name: t.name, kind: t.kind, speed_mbps: t.speed_mbps?.toString() ?? '' }))
  }))
  const [form, setForm] = useState<DeviceTypeFormValues>(initial)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: (v: NonNullable<ReturnType<typeof read>>) => type
      ? api.updateDeviceType(type.id, {
        row_version: type.row_version, model: v.model, category: v.category as DeviceType['category'], notes: v.notes, interface_templates: v.interface_templates,
        // Locked fields are sent only when the user changed them, so an unchanged form never trips device_type_in_use.
        ...(v.height_u !== type.height_u ? { height_u: v.height_u } : {}),
        ...(v.depth !== type.depth ? { depth: v.depth } : {})
      })
      : api.createDeviceType({ ...v, category: v.category as DeviceType['category'] }),
    onSuccess: () => {
      for (const k of ['device-types', 'device-type', 'devices']) void client.invalidateQueries({ queryKey: [k] })
      onClose()
    },
    onError: err => setError(errorText(err))
  })
  function read() {
    const r = validateDeviceType(form, type ? 'edit' : 'create')
    setErrors(r.ok ? {} : r.errors)
    return r.ok ? r.value : null
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    const v = read()
    if (v) save.mutate(v)
  }
  const set = (k: 'manufacturer' | 'model' | 'height_u' | 'notes') => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value })
  const setTemplate = (i: number, patch: Partial<DeviceTypeFormValues['templates'][number]>) =>
    setForm({ ...form, templates: form.templates.map((t, n) => n === i ? { ...t, ...patch } : t) })
  const lockedHint = type && type.device_count > 0 ? `Used by ${type.device_count} active ${type.device_count === 1 ? 'device' : 'devices'}, so height and depth are locked.` : undefined

  const notesOpen = !!(errors.notes || initial.notes)

  return <SplitEditor
    title={type ? `Edit type ${type.model}` : 'Add device type'}
    description={type ? 'Manufacturer cannot be changed. New templates do not modify existing device interfaces.' : 'A new manufacturer is created automatically if its name does not exist.'}
    formId={formId} busy={save.isPending} dirty={changed(initial, form)} onClose={onClose}
    submitLabel={type ? 'Save changes' : 'Create device type'}
    footerNote="Nothing is saved until you select the button."
    preview={<TypePreview form={form} manufacturer={type ? type.manufacturer_name : form.manufacturer} locked={lockedHint} editing={!!type} />}>
    <form id={formId} onSubmit={submit} noValidate>
      <EditorSection title="Identity">
        {!type && <Field label="Manufacturer" value={form.manufacturer} onChange={set('manufacturer')} error={errors.manufacturer} autoFocus maxLength={100} />}
        <Field label="Model" value={form.model} onChange={set('model')} error={errors.model} maxLength={200} autoFocus={!!type} />
        <SelectField label="Category" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })} options={Object.entries(categoryLabel).map(([value, label]) => ({ value, label }))} />
      </EditorSection>
      <EditorSection title="Size">
        <div className="field-row">
          <Field label="Height (U)" inputMode="numeric" value={form.height_u} onChange={set('height_u')} error={errors.height_u} hint={lockedHint ?? 'Enter 0 for 0U or non-rack devices.'} />
          <SelectField label="Depth" value={form.depth} onChange={e => setForm({ ...form, depth: e.target.value })} options={[{ value: 'full', label: 'Full' }, { value: 'half', label: 'Half' }]} />
        </div>
      </EditorSection>
      <EditorSection title="Interface templates" description="Interfaces created automatically on new devices of this type.">
        {errors.templates && <p className="field-error">{errors.templates}</p>}
        {!form.templates.length && <p className="muted">No templates yet. Add one to create interfaces automatically on new devices.</p>}
        {form.templates.map((t, i) => <div key={i} className="template-row" role="group" aria-label={`Interface template ${i + 1}`}>
          <Field label="Interface name" value={t.name} onChange={e => setTemplate(i, { name: e.target.value })} maxLength={64} />
          <SelectField label="Type" value={t.kind} onChange={e => setTemplate(i, { kind: e.target.value })} options={interfaceKinds.map(k => ({ value: k, label: kindLabel[k] as string }))} />
          <Field label="Speed (Mbps)" inputMode="numeric" value={t.speed_mbps} onChange={e => setTemplate(i, { speed_mbps: e.target.value })} />
          <Button type="button" variant="ghost" size="sm" aria-label={`Remove template ${i + 1}`} onClick={() => setForm({ ...form, templates: form.templates.filter((_, n) => n !== i) })}>Remove</Button>
          {errors[`template_${i}`] && <p className="field-error template-error">{errors[`template_${i}`]}</p>}
        </div>)}
        <div><Button type="button" variant="outline" size="sm" onClick={() => setForm({ ...form, templates: [...form.templates, { name: '', kind: 'rj45', speed_mbps: '' }] })}>Add template</Button></div>
      </EditorSection>
      <EditorSection title="Notes" optional open={notesOpen}>
        <TextAreaField label="Notes" value={form.notes} onChange={set('notes')} error={errors.notes} maxLength={1000} />
      </EditorSection>
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
}

/** Loads the detail (templates are empty in list rows) before showing the edit form. */
function EditLoader({ id, onClose }: { id: string; onClose: () => void }) {
  const detail = useQuery({ queryKey: ['device-type', id], queryFn: () => api.deviceType(id), gcTime: 0 })
  if (detail.isError) return <Dialog open onOpenChange={open => { if (!open) onClose() }}><DialogContent className="overlay">
    <DialogHeader><DialogTitle>Device type could not be loaded</DialogTitle><DialogDescription>{errorText(detail.error)}</DialogDescription></DialogHeader>
    <Button variant="outline" onClick={onClose}>Close</Button>
  </DialogContent></Dialog>
  if (!detail.data) return null
  return <TypeDialog type={detail.data} onClose={onClose} />
}

export function DeviceTypesPage() {
  const perm = usePermission()
  const types = useDeviceTypes()
  const [dialog, setDialog] = useState<{ edit?: string } | null>(null)
  const [search, setSearch] = useState('')
  const [category, setCategory] = useState('')
  const [manufacturer, setManufacturer] = useState('')
  const writable = perm.global('inventory.write')
  const all = types.data ?? []
  const text = search.trim().toLowerCase()
  const rows = all.filter(t => (!category || t.category === category) && (!manufacturer || t.manufacturer_id === manufacturer) && (!text || `${t.manufacturer_name} ${t.model}`.toLowerCase().includes(text)))
  const manufacturers = [...new Map(all.map(t => [t.manufacturer_id, t.manufacturer_name]))].map(([value, label]) => ({ value, label }))
  const filtered = !!(text || category || manufacturer)
  const clear = () => { setSearch(''); setCategory(''); setManufacturer('') }
  const columns = [{ label: 'Model' }, { label: 'Manufacturer' }, { label: 'Category' }, { label: 'Height' }, { label: 'Depth' }, { label: 'Devices', className: 'cell-num' }, { label: 'Templates', className: 'cell-num' },
    ...(writable ? [{ label: 'Actions', className: 'cell-action' }] : [])]
  return <ListPage dialogOpen={dialog !== null}>
    <div className="page-header">
      <div><h1>Device Types</h1><p>Manage hardware models and interface templates.</p></div>
      {writable && <Button onClick={() => setDialog({})}>Add device type</Button>}
    </div>
    <Card className="section">
      <ListToolbar label="Search and filter device types" filtered={filtered} onClear={clear} count={types.isSuccess ? countText(rows.length, all.length, 'device type', 'device types') : ''}>
        <Field label="Search manufacturer or model" placeholder="Search manufacturer or model" type="search" value={search} onChange={e => setSearch(e.target.value)} maxLength={100} />
        <SelectField label="Category" value={category} onChange={e => setCategory(e.target.value)} placeholder="All categories" options={Object.entries(categoryLabel).map(([value, label]) => ({ value, label }))} />
        <SelectField label="Manufacturer" value={manufacturer} onChange={e => setManufacturer(e.target.value)} placeholder="All manufacturers" options={manufacturers} />
      </ListToolbar>
      <ListTable label="Device types" what="device types" className="types-table" columns={columns} query={types} isEmpty={!rows.length} filtered={filtered} onClear={clear}
        emptyText="No device types yet." noMatchText="No device types match your filters.">
        <TableBody>{rows.map(t => <TableRow key={t.id}>
          <TableCell className="wrap"><div className="identity"><strong>{t.model}</strong></div></TableCell>
          <TableCell>{t.manufacturer_name}</TableCell>
          <TableCell>{categoryLabel[t.category] ?? t.category}</TableCell>
          <TableCell>{t.height_u} U</TableCell>
          <TableCell>{t.depth === 'full' ? 'Full' : 'Half'}</TableCell>
          <TableCell className="cell-num">{t.device_count}</TableCell>
          <TableCell className="cell-num">{t.template_count}</TableCell>
          {writable && <TableCell className="cell-action"><Button size="sm" variant="ghost" aria-label={`Edit type ${t.manufacturer_name} ${t.model}`} onClick={() => setDialog({ edit: t.id })}>Edit</Button></TableCell>}
        </TableRow>)}</TableBody>
      </ListTable>
    </Card>
    {dialog && !dialog.edit && <TypeDialog onClose={() => setDialog(null)} />}
    {dialog?.edit && <EditLoader id={dialog.edit} onClose={() => setDialog(null)} />}
  </ListPage>
}
