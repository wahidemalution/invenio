import { useRef, useState } from 'react'
import { Plus } from 'lucide-react'
import type { Part, PartKind, PartType } from '@/api/client'
import { EditorSection } from '@/components/editor/SplitEditor'
import { SelectField, TextAreaField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { Button } from '@/components/ui/button'
import { usePermission } from '@/features/inventory/shared'
import { PartTypeDialog, VendorDialog } from './CatalogDialogs'
import { partKindLabel, typeLabel, usePartTypes, useVendors } from './parts'

export interface PurchaseForm { vendor_id: string; purchased_on: string; warranty_until: string; notes: string }
export const emptyPurchase: PurchaseForm = { vendor_id: '', purchased_on: '', warranty_until: '', notes: '' }
export const purchaseForm = (p: Part): PurchaseForm => ({ vendor_id: p.vendor_id ?? '', purchased_on: p.purchased_on ?? '', warranty_until: p.warranty_until ?? '', notes: p.notes ?? '' })
export const purchaseValues = (f: PurchaseForm) => ({ vendor_id: f.vendor_id || null, purchased_on: f.purchased_on || null, warranty_until: f.warranty_until || null, notes: f.notes.trim() || null })

/** The type of a part, with a way to add a missing one. The dialog goes beside the form that holds the field: `dialog` must be rendered outside it. */
export function usePartTypeField({ kind, value, onChange, error, current }: { kind: PartKind; value: string; onChange: (id: string) => void; error?: string; current?: Part }) {
  const perm = usePermission()
  const types = usePartTypes()
  const [adding, setAdding] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const shown = (types.data ?? []).filter(t => t.kind === kind).map(t => ({ value: t.id, label: typeLabel(t) }))
  if (current && !shown.some(o => o.value === current.type_id)) shown.unshift({ value: current.type_id, label: typeLabel(current) })
  const mayAdd = perm.global('inventory.write')
  const field = <>
    <SelectField label="Part type" value={value} error={error} options={shown} onChange={e => onChange(e.target.value)}
      placeholder={types.isPending ? 'Loading part types…' : types.isError ? 'Part types could not be loaded' : 'Select part type'}
      hint={types.data && !shown.length ? `No ${partKindLabel[kind]} types yet. ${mayAdd ? 'Add one with New part type.' : 'An inventory admin for all sites can add them.'}` : undefined} />
    {mayAdd && <div className="new-entry"><Button ref={button} type="button" variant="outline" size="sm" onClick={() => setAdding(true)}><Plus />New part type</Button></div>}
  </>
  const dialog = adding ? <PartTypeDialog kind={kind} returnFocus={button} onClose={() => setAdding(false)} onSaved={t => { setAdding(false); onChange(t.id) }} /> : null
  return { field, dialog, type: types.data?.find((t: PartType) => t.id === value) }
}

/** Vendor, dates and notes; `dialog` must be rendered outside the form. */
export function usePurchaseFields({ form, onChange, open, current }: { form: PurchaseForm; onChange: (f: PurchaseForm) => void; open?: boolean; current?: Part }) {
  const perm = usePermission()
  const vendors = useVendors()
  const [adding, setAdding] = useState(false)
  const button = useRef<HTMLButtonElement>(null)
  const options = (vendors.data ?? []).map(v => ({ value: v.id, label: v.name }))
  if (current?.vendor_id && !options.some(o => o.value === current.vendor_id)) options.unshift({ value: current.vendor_id, label: current.vendor ?? '' })
  const bind = (k: keyof PurchaseForm) => ({ value: form[k], onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => onChange({ ...form, [k]: e.target.value }) })
  const fields = <EditorSection title="Purchase and notes" description="Vendor, purchase date, warranty and notes." optional open={open}>
    <SelectField label="Vendor" options={options} {...bind('vendor_id')} placeholder={vendors.isPending ? 'Loading vendors…' : vendors.isError ? 'Vendors could not be loaded' : 'Not recorded'} />
    {perm.global('inventory.write') && <div className="new-entry"><Button ref={button} type="button" variant="outline" size="sm" onClick={() => setAdding(true)}><Plus />New vendor</Button></div>}
    <div className="field-row">
      <Field label="Purchased on" type="date" {...bind('purchased_on')} />
      <Field label="Warranty until" type="date" {...bind('warranty_until')} />
    </div>
    <TextAreaField label="Notes" {...bind('notes')} maxLength={2000} />
  </EditorSection>
  const dialog = adding ? <VendorDialog returnFocus={button} onClose={() => setAdding(false)} onSaved={v => { setAdding(false); onChange({ ...form, vendor_id: v.id }) }} /> : null
  return { fields, dialog }
}
