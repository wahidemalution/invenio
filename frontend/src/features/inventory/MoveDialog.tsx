import { useEffect, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError, type Device } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SelectField, TextAreaField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { errorText } from '@/features/auth/messages'
import { conflictText, parseConflicts } from './conflicts'
import { unitRange } from './elevation'
import { validatePlacement, type FieldErrors, type PlacementFormValues } from './forms'
import { fetchAll } from './shared'

const faceOptions = [
  { value: 'full', label: 'Penuh (depan dan belakang)' },
  { value: 'front', label: 'Depan saja' },
  { value: 'rear', label: 'Belakang saja' }
]

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

export function Conflicts({ error }: { error: unknown }) {
  const list = error instanceof ApiError ? parseConflicts(error.details) : []
  if (!list.length) return null
  return <ul className="conflict-list" aria-label="Konflik posisi">{list.map((c, i) => <li key={i}>{conflictText(c)}</li>)}</ul>
}

function invalidateAll(client: ReturnType<typeof useQueryClient>) {
  for (const key of ['device', 'devices', 'elevation', 'racks', 'rack', 'device-history', 'rack-history']) void client.invalidateQueries({ queryKey: [key] })
}

/**
 * Place or move one device. Typing in the form runs a dry run (nothing is
 * saved); the move happens only when the user presses the confirm button.
 */
export function MoveDialog({ device, rackId = '', onClose }: { device: Device; rackId?: string; onClose: () => void }) {
  const client = useQueryClient()
  const moving = device.placement !== null
  const [form, setForm] = useState<PlacementFormValues>({
    rack_id: device.placement?.rack_id ?? rackId, start_u: '', face: device.type_depth === 'full' ? 'full' : (device.placement?.face ?? 'full'), reason: ''
  })
  const [error, setError] = useState('')
  const racks = useQuery({
    queryKey: ['racks', 'site', device.site_id],
    queryFn: () => fetchAll(c => api.racks({ site_id: device.site_id }, c))
  })

  const check = validatePlacement({ ...form, reason: 'Pratinjau' })
  const debounced = useDebounced(check.ok ? check.value : null, 400)
  const preview = useQuery({
    queryKey: ['placement-preview', device.id, device.row_version, debounced],
    enabled: debounced !== null,
    retry: false,
    gcTime: 0,
    queryFn: () => api.placeDevice(device.id, { ...debounced!, row_version: device.row_version, dry_run: true })
  })
  const settled = debounced !== null && check.ok && JSON.stringify(debounced) === JSON.stringify(check.value)
  const previewOk = settled && preview.isSuccess && !preview.isFetching

  const commit = useMutation({
    mutationFn: (v: NonNullable<typeof debounced>) => api.placeDevice(device.id, { ...v, reason: form.reason.trim(), row_version: device.row_version, dry_run: false }),
    onSuccess: () => { invalidateAll(client); onClose() },
    onError: err => setError(errorText(err))
  })
  const [errors, setErrors] = useState<FieldErrors>({})

  function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    const v = validatePlacement(form)
    setErrors(v.ok ? {} : v.errors)
    if (v.ok && previewOk) commit.mutate(v.value)
  }
  const set = (k: 'start_u' | 'reason') => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value })
  const title = moving ? `Pindahkan ${device.name}` : `Pasang ${device.name} di rack`

  let previewBlock
  if (!check.ok) previewBlock = <p className="preview-note" role="status">Pilih rack dan isi U awal untuk melihat pratinjau konflik.</p>
  else if (!settled || preview.isPending || preview.isFetching) previewBlock = <p className="preview-note" role="status">Memeriksa posisi…</p>
  else if (preview.isError) previewBlock = <div className="preview-note preview-bad" role="alert">
    <strong>{errorText(preview.error)}</strong>
    <Conflicts error={preview.error} />
  </div>
  else previewBlock = <p className="preview-note preview-ok" role="status">
    Pratinjau: tidak ada konflik. {moving ? 'Perangkat akan dipindahkan' : 'Perangkat akan dipasang'} di {unitRange(debounced!.start_u, device.type_height_u)}. Belum ada yang disimpan.
  </p>

  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        <DialogDescription>
          Tinggi perangkat {device.type_height_u} U, kedalaman {device.type_depth === 'full' ? 'penuh' : 'setengah'}.
          {moving && device.placement && ` Posisi sekarang: rack ${device.placement.rack_code}, ${unitRange(device.placement.start_u, device.placement.height_u)}.`}
        </DialogDescription>
      </DialogHeader>
      <form className="auth-form" onSubmit={submit} noValidate>
        <SelectField label="Rack tujuan" value={form.rack_id} onChange={e => setForm({ ...form, rack_id: e.target.value })}
          placeholder={racks.isPending ? 'Memuat rack…' : 'Pilih rack'} error={errors.rack_id}
          options={(racks.data ?? []).map(r => ({ value: r.id, label: `${r.code} · ${r.name} (${r.height_u} U)` }))} />
        {racks.isError && <p className="form-error" role="alert">{errorText(racks.error)}</p>}
        <div className="field-row">
          <Field label="U awal (U terendah)" inputMode="numeric" value={form.start_u} onChange={set('start_u')} error={errors.start_u} />
          <SelectField label="Sisi" value={form.face} onChange={e => setForm({ ...form, face: e.target.value as PlacementFormValues['face'] })} options={faceOptions}
            hint="Perangkat berkedalaman penuh memakai sisi penuh." />
        </div>
        <TextAreaField label="Alasan" value={form.reason} onChange={set('reason')} error={errors.reason} hint="Tersimpan di riwayat penempatan." />
        {previewBlock}
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={commit.isPending || !previewOk}>{commit.isPending ? 'Menyimpan…' : moving ? 'Konfirmasi pemindahan' : 'Konfirmasi pemasangan'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Batal</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

export function ReleaseDialog({ device, onClose }: { device: Device; onClose: () => void }) {
  const client = useQueryClient()
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const release = useMutation({
    mutationFn: () => api.releasePlacement(device.id, { row_version: device.row_version, reason: reason.trim() }),
    onSuccess: () => { invalidateAll(client); onClose() },
    onError: err => setError(errorText(err))
  })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Lepaskan {device.name} dari rack</DialogTitle>
        <DialogDescription>Perangkat tetap ada di inventaris dan unit rack yang dipakainya menjadi kosong.</DialogDescription>
      </DialogHeader>
      <form className="auth-form" noValidate onSubmit={e => { e.preventDefault(); if (!reason.trim()) { setError('Alasan wajib diisi.'); return } setError(''); release.mutate() }}>
        <TextAreaField label="Alasan" value={reason} onChange={e => setReason(e.target.value)} maxLength={500} />
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" variant="destructive" disabled={release.isPending}>{release.isPending ? 'Menyimpan…' : 'Lepaskan dari rack'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Batal</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
