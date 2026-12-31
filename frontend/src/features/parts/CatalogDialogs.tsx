import { useId, useState, type FormEvent, type ReactNode, type RefObject } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type PartKind, type PartType, type Vendor } from '@/api/client'
import { SelectField, TextAreaField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { errorText } from '@/features/auth/messages'
import { hasCapacity, mediaLabel, modelText, options, partKindLabel, refreshParts } from './parts'

/** The control that opened a dialog over another one; the list pages return the focus themselves. */
type ReturnFocus = { returnFocus?: RefObject<HTMLElement | null> }

function CatalogForm({ title, description, submitLabel, destructive, busy, error, onSubmit, onClose, returnFocus, children }: ReturnFocus & {
  title: string; description: ReactNode; submitLabel: string; destructive?: boolean; busy: boolean; error: unknown; onSubmit: () => void; onClose: () => void; children?: ReactNode
}) {
  function submit(e: FormEvent) {
    e.preventDefault()
    onSubmit()
  }
  return <Dialog open onOpenChange={open => { if (!open && !busy) onClose() }}>
    <DialogContent className="overlay part-overlay" onCloseAutoFocus={e => { if (returnFocus) { e.preventDefault(); returnFocus.current?.focus() } }}>
      <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
      <form className="reserve-form" noValidate onSubmit={submit}>
        {children}
        <FormError>{error ? errorText(error) : ''}</FormError>
        <div className="form-actions">
          <Button type="submit" variant={destructive ? 'destructive' : 'default'} disabled={busy}>{busy ? 'Saving…' : submitLabel}</Button>
          <Button type="button" variant="ghost" disabled={busy} onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

const text = (v: string) => v.trim() || null
type TypeForm = Record<'manufacturer' | 'model' | 'part_number' | 'capacity_gb' | 'media' | 'speed_mts' | 'power_w' | 'notes', string>
type Errors<F> = Partial<Record<keyof F, string>>

function checkType(kind: PartKind, f: TypeForm, editing: boolean) {
  const e: Errors<TypeForm> = {}
  const number = (k: 'capacity_gb' | 'speed_mts' | 'power_w', on: boolean, max: number) => {
    const v = f[k].trim()
    if (on && v && (!/^\d+$/.test(v) || Number(v) < 1 || Number(v) > max)) e[k] = `Enter a whole number from 1 to ${max.toLocaleString('en-GB')}.`
  }
  if (!editing && !f.manufacturer.trim()) e.manufacturer = 'Manufacturer is required.'
  if (!f.model.trim()) e.model = 'Model is required.'
  number('capacity_gb', hasCapacity(kind), 1_000_000)
  number('speed_mts', kind === 'memory', 100_000)
  number('power_w', kind === 'psu', 100_000)
  return e
}

/** Adds a part type, or corrects one. Kind and manufacturer are fixed once it exists. */
export function PartTypeDialog({ type, kind: startKind = 'disk', onSaved, onClose, returnFocus }: ReturnFocus & { type?: PartType; kind?: PartKind; onSaved: (t: PartType) => void; onClose: () => void }) {
  const client = useQueryClient()
  const listId = useId()
  const manufacturers = useQuery({ queryKey: ['manufacturers'], queryFn: api.manufacturers, enabled: !type })
  const [kind, setKind] = useState<PartKind>(type?.kind ?? startKind)
  const [form, setForm] = useState<TypeForm>(() => ({ manufacturer: type?.manufacturer ?? '', model: type?.model ?? '', part_number: type?.part_number ?? '', capacity_gb: String(type?.capacity_gb ?? ''),
    media: type?.media ?? '', speed_mts: String(type?.speed_mts ?? ''), power_w: String(type?.power_w ?? ''), notes: type?.notes ?? '' }))
  const [errors, setErrors] = useState<Errors<TypeForm>>({})
  const save = useMutation({
    mutationFn: () => {
      const num = (v: string, on: boolean) => on && v.trim() ? Number(v) : null
      const body = { model: form.model.trim(), part_number: text(form.part_number), capacity_gb: num(form.capacity_gb, hasCapacity(kind)), media: kind === 'disk' ? (form.media || null) as PartType['media'] : null,
        speed_mts: num(form.speed_mts, kind === 'memory'), power_w: num(form.power_w, kind === 'psu'), notes: text(form.notes) }
      return type ? api.updatePartType(type.id, { row_version: type.row_version, ...body }) : api.createPartType({ kind, manufacturer: form.manufacturer.trim(), ...body })
    },
    onSuccess: t => {
      // In the list at once, so that a form can select it.
      if (!type) client.setQueryData<PartType[]>(['part-types'], old => old && [...old, t])
      void client.invalidateQueries({ queryKey: ['manufacturers'] })
      refreshParts(client)
      onSaved(t)
    }
  })
  function submit() {
    const found = checkType(kind, form, !!type)
    setErrors(found)
    if (!Object.keys(found).length) save.mutate()
  }
  const bind = (k: keyof TypeForm) => ({ value: form[k], error: errors[k], onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value }) })
  return <CatalogForm title={type ? `Edit ${modelText(type)}` : 'Add part type'} submitLabel={type ? 'Save changes' : 'Add part type'} busy={save.isPending} error={save.error} onSubmit={submit} onClose={onClose} returnFocus={returnFocus}
    description={type ? `${partKindLabel[type.kind]}. Changes show on ${type.part_count === 0 ? 'every part' : type.part_count === 1 ? 'the 1 part' : `all ${type.part_count} parts`} of this type. Kind and manufacturer cannot be changed.`
      : 'Entered once, then selected for every part of this model.'}>
    {!type && <>
      <SelectField label="Kind" value={kind} options={options(partKindLabel)} onChange={e => setKind(e.target.value as PartKind)} />
      <Field label="Manufacturer" {...bind('manufacturer')} list={listId} autoComplete="off" maxLength={100} />
      <datalist id={listId}>{(manufacturers.data?.items ?? []).map(m => <option key={m.id} value={m.name} />)}</datalist>
    </>}
    <Field label="Model" {...bind('model')} maxLength={200} spellCheck={false} />
    <Field label="Part number" {...bind('part_number')} maxLength={128} spellCheck={false} />
    {hasCapacity(kind) && <Field label="Capacity (GB)" inputMode="numeric" {...bind('capacity_gb')} />}
    {kind === 'disk' && <SelectField label="Disk type" placeholder="Not recorded" options={options(mediaLabel)} {...bind('media')} />}
    {kind === 'memory' && <Field label="Speed (MT/s)" inputMode="numeric" {...bind('speed_mts')} />}
    {kind === 'psu' && <Field label="Power (W)" inputMode="numeric" {...bind('power_w')} />}
    <TextAreaField label="Notes" {...bind('notes')} maxLength={1000} />
  </CatalogForm>
}

type VendorForm = Record<'name' | 'contact_name' | 'phone' | 'email' | 'notes', string>
export function VendorDialog({ vendor, onSaved, onClose, returnFocus }: ReturnFocus & { vendor?: Vendor; onSaved: (v: Vendor) => void; onClose: () => void }) {
  const client = useQueryClient()
  const [form, setForm] = useState<VendorForm>(() => ({ name: vendor?.name ?? '', contact_name: vendor?.contact_name ?? '', phone: vendor?.phone ?? '', email: vendor?.email ?? '', notes: vendor?.notes ?? '' }))
  const [errors, setErrors] = useState<Errors<VendorForm>>({})
  const save = useMutation({
    mutationFn: () => {
      const body = { name: form.name.trim(), contact_name: text(form.contact_name), phone: text(form.phone), email: text(form.email), notes: text(form.notes) }
      return vendor ? api.updateVendor(vendor.id, { row_version: vendor.row_version, ...body }) : api.createVendor(body)
    },
    onSuccess: v => {
      if (!vendor) client.setQueryData<Vendor[]>(['vendors'], old => old && [...old, v])
      refreshParts(client)
      onSaved(v)
    }
  })
  function submit() {
    const found: Errors<VendorForm> = {}
    if (!form.name.trim()) found.name = 'Name is required.'
    if (form.email.trim() && !/^\S+@\S+$/.test(form.email.trim())) found.email = 'Enter an email address, such as name@example.net.'
    setErrors(found)
    if (!Object.keys(found).length) save.mutate()
  }
  const bind = (k: keyof VendorForm) => ({ value: form[k], error: errors[k], onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value }) })
  return <CatalogForm title={vendor ? `Edit ${vendor.name}` : 'Add vendor'} description="The company that sold the parts. Only the name is required." submitLabel={vendor ? 'Save changes' : 'Add vendor'}
    busy={save.isPending} error={save.error} onSubmit={submit} onClose={onClose} returnFocus={returnFocus}>
    <Field label="Name" {...bind('name')} maxLength={200} autoComplete="off" />
    <Field label="Contact person" {...bind('contact_name')} maxLength={200} autoComplete="off" />
    <Field label="Phone" type="tel" {...bind('phone')} maxLength={50} autoComplete="off" />
    <Field label="Email" type="email" {...bind('email')} maxLength={254} autoComplete="off" />
    <TextAreaField label="Notes" {...bind('notes')} maxLength={1000} />
  </CatalogForm>
}

/** Offered only for an entry that no part uses. */
export function DeleteCatalogDialog({ name, noun, run, onDone, onClose }: { name: string; noun: 'part type' | 'vendor'; run: () => Promise<unknown>; onDone: () => void; onClose: () => void }) {
  const client = useQueryClient()
  const del = useMutation({ mutationFn: run, onSuccess: () => { refreshParts(client); onDone() } })
  return <CatalogForm title={`Delete ${name}?`} description={`No part uses this ${noun}. It is removed from the list.`} submitLabel={`Delete ${noun}`} destructive
    busy={del.isPending} error={del.error} onSubmit={() => del.mutate()} onClose={onClose} />
}
