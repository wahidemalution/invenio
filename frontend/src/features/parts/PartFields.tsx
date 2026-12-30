import type { Part, PartKind } from '@/api/client'
import { EditorSection } from '@/components/editor/SplitEditor'
import { SelectField, TextAreaField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { hasCapacity, mediaLabel, options } from './parts'

export interface PartForm {
  manufacturer: string; model: string; part_number: string; capacity_gb: string; media: string; speed_mts: string; power_w: string
  vendor: string; purchased_on: string; warranty_until: string; notes: string
}
export const emptyPart: PartForm = { manufacturer: '', model: '', part_number: '', capacity_gb: '', media: '', speed_mts: '', power_w: '', vendor: '', purchased_on: '', warranty_until: '', notes: '' }
export const partForm = (p: Part): PartForm => Object.fromEntries(Object.keys(emptyPart).map(k => [k, String(p[k as keyof PartForm] ?? '')])) as unknown as PartForm

export type PartErrors = Partial<Record<keyof PartForm, string>>
const numberError = (v: string, max: number) => v.trim() && (!/^\d+$/.test(v.trim()) || Number(v) < 1 || Number(v) > max) ? `Enter a whole number from 1 to ${max.toLocaleString('en-GB')}.` : undefined
export function checkPart(kind: PartKind, f: PartForm): PartErrors {
  const e: PartErrors = {}
  const add = (k: keyof PartForm, text?: string) => { if (text) e[k] = text }
  if (hasCapacity(kind)) add('capacity_gb', numberError(f.capacity_gb, 1_000_000))
  if (kind === 'memory') add('speed_mts', numberError(f.speed_mts, 100_000))
  if (kind === 'psu') add('power_w', numberError(f.power_w, 100_000))
  return e
}
/** The request fields; values of another kind of part are left out. */
export function partValues(kind: PartKind, f: PartForm) {
  const text = (v: string) => v.trim() || null
  const num = (v: string, on: boolean) => on && v.trim() ? Number(v) : null
  return {
    manufacturer: text(f.manufacturer), model: text(f.model), part_number: text(f.part_number), capacity_gb: num(f.capacity_gb, hasCapacity(kind)),
    media: kind === 'disk' ? (f.media || null) as Part['media'] : null, speed_mts: num(f.speed_mts, kind === 'memory'), power_w: num(f.power_w, kind === 'psu'),
    vendor: text(f.vendor), purchased_on: f.purchased_on || null, warranty_until: f.warranty_until || null, notes: text(f.notes)
  }
}

type Props = { kind: PartKind; form: PartForm; errors: PartErrors; onChange: (f: PartForm) => void }
export function ModelFields({ kind, form, errors, onChange }: Props) {
  const bind = (k: keyof PartForm) => ({ value: form[k], error: errors[k], onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => onChange({ ...form, [k]: e.target.value }) })
  return <>
    <div className="field-row">
      <Field label="Manufacturer" {...bind('manufacturer')} maxLength={100} />
      <Field label="Model" {...bind('model')} maxLength={200} />
    </div>
    <div className="field-row">
      <Field label="Part number" {...bind('part_number')} maxLength={128} spellCheck={false} />
      {hasCapacity(kind) && <Field label="Capacity (GB)" inputMode="numeric" {...bind('capacity_gb')} />}
      {kind === 'psu' && <Field label="Power (W)" inputMode="numeric" {...bind('power_w')} />}
    </div>
    {kind === 'disk' && <SelectField label="Disk type" placeholder="Not recorded" options={options(mediaLabel)} {...bind('media')} />}
    {kind === 'memory' && <Field label="Speed (MT/s)" inputMode="numeric" {...bind('speed_mts')} />}
  </>
}
export function PurchaseFields({ form, onChange, open }: { form: PartForm; onChange: (f: PartForm) => void; open?: boolean }) {
  const bind = (k: keyof PartForm) => ({ value: form[k], onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => onChange({ ...form, [k]: e.target.value }) })
  return <EditorSection title="Purchase and notes" description="Vendor, purchase date, warranty and notes." optional open={open}>
    <Field label="Vendor" {...bind('vendor')} maxLength={200} />
    <div className="field-row">
      <Field label="Purchased on" type="date" {...bind('purchased_on')} />
      <Field label="Warranty until" type="date" {...bind('warranty_until')} />
    </div>
    <TextAreaField label="Notes" {...bind('notes')} maxLength={2000} />
  </EditorSection>
}
