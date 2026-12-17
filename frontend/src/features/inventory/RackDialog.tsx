import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type Rack } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { CheckField, SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { errorText } from '@/features/auth/messages'
import { validateRack, type FieldErrors, type RackFormValues } from './forms'
import { useRooms, useSites } from './shared'

const numberingOptions = [
  { value: 'bottom_up', label: 'Bottom-up (U1 at the bottom)' },
  { value: 'top_down', label: 'Top-down (U1 at the top)' }
]

/** Create (no `rack`) or edit one rack. Edits send row_version and keep the form open on any error. */
export function RackDialog({ rack, onClose, onSaved }: { rack?: Rack; onClose: () => void; onSaved?: (rack: Rack) => void }) {
  const client = useQueryClient()
  const sites = useSites()
  const rooms = useRooms()
  const [form, setForm] = useState<RackFormValues>({
    room_id: rack?.room_id ?? '', code: rack?.code ?? '', name: rack?.name ?? '', height_u: String(rack?.height_u ?? 42),
    rated_current_a: rack?.rated_current_a?.toString() ?? '', width_mm: rack?.width_mm?.toString() ?? '', depth_mm: rack?.depth_mm?.toString() ?? '',
    numbering: (rack?.numbering as RackFormValues['numbering'] | undefined) ?? 'bottom_up'
  })
  const [archive, setArchive] = useState(false)
  const [errors, setErrors] = useState<FieldErrors>({})
  const [error, setError] = useState('')
  const mode = rack ? 'edit' : 'create'

  const save = useMutation({
    mutationFn: (v: NonNullable<ReturnType<typeof read>>) => rack
      ? api.updateRack(rack.id, {
        row_version: rack.row_version, name: v.name, height_u: v.height_u, rated_current_a: v.rated_current_a, width_mm: v.width_mm,
        depth_mm: v.depth_mm, numbering: v.numbering, ...(archive ? { status: 'archived' as const } : {})
      })
      : api.createRack({ room_id: v.room_id, code: v.code, name: v.name, height_u: v.height_u, rated_current_a: v.rated_current_a, width_mm: v.width_mm, depth_mm: v.depth_mm, numbering: v.numbering }),
    onSuccess: saved => {
      void client.invalidateQueries({ queryKey: ['racks'] })
      void client.invalidateQueries({ queryKey: ['rack'] })
      void client.invalidateQueries({ queryKey: ['elevation'] })
      onSaved?.(saved)
      onClose()
    },
    onError: err => setError(errorText(err))
  })

  function read() {
    const r = validateRack(form, mode)
    setErrors(r.ok ? {} : r.errors)
    return r.ok ? r.value : null
  }
  function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    const v = read()
    if (v) save.mutate(v)
  }
  const set = (k: keyof RackFormValues) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value })
  const siteCode = (id: string) => sites.data?.find(s => s.id === id)?.code ?? ''
  const roomOptions = (rooms.data ?? []).map(r => ({ value: r.id, label: `${siteCode(r.site_id)} · ${r.code} · ${r.name}` }))

  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>{rack ? `Edit rack ${rack.code}` : 'Add rack'}</DialogTitle>
        <DialogDescription>{rack ? 'Code and room cannot be changed.' : "Each rack belongs to one room. Enter the current limit manually based on the data center's power allocation."}</DialogDescription>
      </DialogHeader>
      <form className="auth-form" onSubmit={submit} noValidate>
        {!rack && <SelectField label="Room" value={form.room_id} onChange={e => setForm({ ...form, room_id: e.target.value })}
          options={roomOptions} placeholder={rooms.isPending ? 'Loading rooms…' : 'Select room'} error={errors.room_id} />}
        {rooms.isError && <p className="form-error" role="alert">{errorText(rooms.error)}</p>}
        {!rack && <Field label="Rack code" value={form.code} onChange={set('code')} error={errors.code} autoCapitalize="characters" spellCheck={false} />}
        <Field label="Rack name" value={form.name} onChange={set('name')} error={errors.name} />
        <div className="field-row">
          <Field label="Height (U)" inputMode="numeric" value={form.height_u} onChange={set('height_u')} error={errors.height_u} />
          <Field label="Current limit (A)" inputMode="decimal" value={form.rated_current_a} onChange={set('rated_current_a')} error={errors.rated_current_a} hint="The rack's ampere allocation from the data center, for example 16. Optional." />
        </div>
        <div className="field-row">
          <Field label="Width (mm)" inputMode="numeric" value={form.width_mm} onChange={set('width_mm')} error={errors.width_mm} />
          <Field label="Depth (mm)" inputMode="numeric" value={form.depth_mm} onChange={set('depth_mm')} error={errors.depth_mm} />
        </div>
        <SelectField label="Rack unit numbering" value={form.numbering} onChange={e => setForm({ ...form, numbering: e.target.value as RackFormValues['numbering'] })} options={numberingOptions} />
        {rack && rack.status === 'active' && <CheckField label="Archive this rack" checked={archive} onChange={e => setArchive(e.target.checked)}
          hint="Archive the rack only after all devices and reservations have been released." />}
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Saving…' : rack ? (archive ? 'Archive rack' : 'Save changes') : 'Create rack'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
