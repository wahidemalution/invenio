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
  { value: 'bottom_up', label: 'Dari bawah (U1 di dasar rack)' },
  { value: 'top_down', label: 'Dari atas (U1 di puncak rack)' }
]

/** Create (no `rack`) or edit one rack. Edits send row_version and keep the form open on any error. */
export function RackDialog({ rack, onClose, onSaved }: { rack?: Rack; onClose: () => void; onSaved?: (rack: Rack) => void }) {
  const client = useQueryClient()
  const sites = useSites()
  const rooms = useRooms()
  const [form, setForm] = useState<RackFormValues>({
    room_id: rack?.room_id ?? '', code: rack?.code ?? '', name: rack?.name ?? '', height_u: String(rack?.height_u ?? 42),
    rated_current_a: rack?.rated_current_a?.toString().replace('.', ',') ?? '', width_mm: rack?.width_mm?.toString() ?? '', depth_mm: rack?.depth_mm?.toString() ?? '',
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
        <DialogTitle>{rack ? `Ubah rack ${rack.code}` : 'Tambah rack'}</DialogTitle>
        <DialogDescription>{rack ? 'Kode dan ruangan tidak dapat diubah.' : 'Rack ditempatkan di satu ruangan. Batas arus diisi manual sesuai jatah listrik dari datacenter.'}</DialogDescription>
      </DialogHeader>
      <form className="auth-form" onSubmit={submit} noValidate>
        {!rack && <SelectField label="Ruangan" value={form.room_id} onChange={e => setForm({ ...form, room_id: e.target.value })}
          options={roomOptions} placeholder={rooms.isPending ? 'Memuat ruangan…' : 'Pilih ruangan'} error={errors.room_id} />}
        {rooms.isError && <p className="form-error" role="alert">{errorText(rooms.error)}</p>}
        {!rack && <Field label="Kode rack" value={form.code} onChange={set('code')} error={errors.code} autoCapitalize="characters" spellCheck={false} />}
        <Field label="Nama rack" value={form.name} onChange={set('name')} error={errors.name} />
        <div className="field-row">
          <Field label="Tinggi (U)" inputMode="numeric" value={form.height_u} onChange={set('height_u')} error={errors.height_u} />
          <Field label="Batas arus (A)" inputMode="decimal" value={form.rated_current_a} onChange={set('rated_current_a')} error={errors.rated_current_a} hint="Jatah ampere rack dari datacenter, misalnya 16. Opsional." />
        </div>
        <div className="field-row">
          <Field label="Lebar (mm)" inputMode="numeric" value={form.width_mm} onChange={set('width_mm')} error={errors.width_mm} />
          <Field label="Kedalaman (mm)" inputMode="numeric" value={form.depth_mm} onChange={set('depth_mm')} error={errors.depth_mm} />
        </div>
        <SelectField label="Penomoran U" value={form.numbering} onChange={e => setForm({ ...form, numbering: e.target.value as RackFormValues['numbering'] })} options={numberingOptions} />
        {rack && rack.status === 'active' && <CheckField label="Arsipkan rack ini" checked={archive} onChange={e => setArchive(e.target.checked)}
          hint="Rack hanya bisa diarsipkan setelah semua perangkat dan reservasi dilepas." />}
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Menyimpan…' : rack ? (archive ? 'Arsipkan rack' : 'Simpan perubahan') : 'Buat rack'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Batal</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
