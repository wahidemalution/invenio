import { useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type DeviceType } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { SelectField, TextAreaField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { errorText } from '@/features/auth/messages'
import { categoryLabel } from './elevation'
import { interfaceKinds, validateDeviceType, type DeviceTypeFormValues, type FieldErrors } from './forms'
import { QueryState, useDeviceTypes, usePermission } from './shared'

const kindLabel: Record<string, string> = {
  rj45: 'RJ45', sfp: 'SFP', sfp_plus: 'SFP+', sfp28: 'SFP28', qsfp_plus: 'QSFP+', qsfp28: 'QSFP28', bmc: 'BMC', console: 'Konsol', other: 'Lainnya'
}

function TypeDialog({ type, onClose }: { type?: DeviceType; onClose: () => void }) {
  const client = useQueryClient()
  const [form, setForm] = useState<DeviceTypeFormValues>({
    manufacturer: type?.manufacturer_name ?? '', model: type?.model ?? '', category: type?.category ?? 'server', height_u: String(type?.height_u ?? 1),
    depth: type?.depth ?? 'full', notes: type?.notes ?? '',
    templates: (type?.interface_templates ?? []).map(t => ({ name: t.name, kind: t.kind, speed_mbps: t.speed_mbps?.toString() ?? '' }))
  })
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
  const lockedHint = type && type.device_count > 0 ? `Dipakai ${type.device_count} perangkat aktif, jadi tinggi dan kedalaman terkunci.` : undefined

  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay overlay-wide">
      <DialogHeader>
        <DialogTitle>{type ? `Ubah tipe ${type.model}` : 'Tambah tipe perangkat'}</DialogTitle>
        <DialogDescription>{type ? 'Produsen tidak dapat diubah. Template baru tidak mengubah antarmuka perangkat yang sudah ada.' : 'Produsen baru dibuat otomatis jika namanya belum ada.'}</DialogDescription>
      </DialogHeader>
      <form className="auth-form" onSubmit={submit} noValidate>
        {!type && <Field label="Produsen" value={form.manufacturer} onChange={set('manufacturer')} error={errors.manufacturer} autoFocus maxLength={100} />}
        <Field label="Model" value={form.model} onChange={set('model')} error={errors.model} maxLength={200} autoFocus={!!type} />
        <div className="field-row">
          <SelectField label="Kategori" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })} options={Object.entries(categoryLabel).map(([value, label]) => ({ value, label }))} />
          <Field label="Tinggi (U)" inputMode="numeric" value={form.height_u} onChange={set('height_u')} error={errors.height_u} hint={lockedHint ?? 'Isi 0 untuk perangkat 0U atau non-rack.'} />
          <SelectField label="Kedalaman" value={form.depth} onChange={e => setForm({ ...form, depth: e.target.value })} options={[{ value: 'full', label: 'Penuh' }, { value: 'half', label: 'Setengah' }]} />
        </div>
        <TextAreaField label="Catatan" value={form.notes} onChange={set('notes')} error={errors.notes} maxLength={1000} />
        <fieldset className="template-editor">
          <legend>Template antarmuka</legend>
          {errors.templates && <p className="field-error">{errors.templates}</p>}
          {!form.templates.length && <p className="muted">Belum ada template. Tambahkan untuk membuat antarmuka otomatis pada perangkat baru.</p>}
          {form.templates.map((t, i) => <div key={i} className="template-row" role="group" aria-label={`Template antarmuka ${i + 1}`}>
            <Field label="Nama antarmuka" value={t.name} onChange={e => setTemplate(i, { name: e.target.value })} maxLength={64} />
            <SelectField label="Jenis" value={t.kind} onChange={e => setTemplate(i, { kind: e.target.value })} options={interfaceKinds.map(k => ({ value: k, label: kindLabel[k] as string }))} />
            <Field label="Kecepatan (Mbps)" inputMode="numeric" value={t.speed_mbps} onChange={e => setTemplate(i, { speed_mbps: e.target.value })} />
            <Button type="button" variant="ghost" size="sm" aria-label={`Hapus template ${i + 1}`} onClick={() => setForm({ ...form, templates: form.templates.filter((_, n) => n !== i) })}>Hapus</Button>
            {errors[`template_${i}`] && <p className="field-error template-error">{errors[`template_${i}`]}</p>}
          </div>)}
          <Button type="button" variant="outline" size="sm" onClick={() => setForm({ ...form, templates: [...form.templates, { name: '', kind: 'rj45', speed_mbps: '' }] })}>Tambah template</Button>
        </fieldset>
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Menyimpan…' : type ? 'Simpan perubahan' : 'Buat tipe'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Batal</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

/** Loads the detail (templates are empty in list rows) before showing the edit form. */
function EditLoader({ id, onClose }: { id: string; onClose: () => void }) {
  const detail = useQuery({ queryKey: ['device-type', id], queryFn: () => api.deviceType(id), gcTime: 0 })
  if (detail.isError) return <Dialog open onOpenChange={open => { if (!open) onClose() }}><DialogContent className="overlay">
    <DialogHeader><DialogTitle>Tipe tidak dapat dimuat</DialogTitle><DialogDescription>{errorText(detail.error)}</DialogDescription></DialogHeader>
    <Button variant="outline" onClick={onClose}>Tutup</Button>
  </DialogContent></Dialog>
  if (!detail.data) return null
  return <TypeDialog type={detail.data} onClose={onClose} />
}

export function DeviceTypesPage() {
  const perm = usePermission()
  const types = useDeviceTypes()
  const [dialog, setDialog] = useState<{ edit?: string } | null>(null)
  const writable = perm.global('inventory.write')
  const rows = types.data ?? []
  return <>
    <div className="page-header">
      <div><h1>Tipe Perangkat</h1><p><span>Vendor, model, tinggi U, kedalaman, dan template antarmuka.</span></p></div>
      {writable && <Button onClick={() => setDialog({})}>Tambah tipe</Button>}
    </div>
    <Section title="Semua tipe perangkat">
      <QueryState query={types} what="tipe perangkat" isEmpty={!rows.length} emptyText="Belum ada tipe perangkat.">
        <Table aria-label="Daftar tipe perangkat">
          <TableHeader><TableRow>
            <TableHead>Produsen</TableHead><TableHead>Model</TableHead><TableHead>Kategori</TableHead><TableHead>Tinggi</TableHead><TableHead>Kedalaman</TableHead>
            <TableHead>Perangkat</TableHead><TableHead>Template</TableHead>{writable && <TableHead className="cell-action">Aksi</TableHead>}
          </TableRow></TableHeader>
          <TableBody>{rows.map(t => <TableRow key={t.id}>
            <TableCell>{t.manufacturer_name}</TableCell>
            <TableCell><strong>{t.model}</strong></TableCell>
            <TableCell>{categoryLabel[t.category] ?? t.category}</TableCell>
            <TableCell>{t.height_u === 0 ? '0U' : `${t.height_u} U`}</TableCell>
            <TableCell>{t.depth === 'full' ? 'Penuh' : 'Setengah'}</TableCell>
            <TableCell>{t.device_count}</TableCell>
            <TableCell>{t.template_count}</TableCell>
            {writable && <TableCell className="cell-action"><Button size="sm" variant="ghost" aria-label={`Ubah tipe ${t.manufacturer_name} ${t.model}`} onClick={() => setDialog({ edit: t.id })}>Ubah</Button></TableCell>}
          </TableRow>)}</TableBody>
        </Table>
      </QueryState>
    </Section>
    {dialog && !dialog.edit && <TypeDialog onClose={() => setDialog(null)} />}
    {dialog?.edit && <EditLoader id={dialog.edit} onClose={() => setDialog(null)} />}
  </>
}
