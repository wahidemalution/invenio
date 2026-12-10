import { useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type ImportRow, type InventoryImport } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { FormError } from '@/components/form/Field'
import { Status, type Tone } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { orNone } from './shared'

export const MAX_CSV_BYTES = 1024 * 1024

export const actionLabel: Record<ImportRow['action'], { label: string; tone: Tone }> = {
  create: { label: 'Buat baru', tone: 'healthy' },
  update: { label: 'Perbarui', tone: 'warning' },
  unchanged: { label: 'Tidak berubah', tone: 'unknown' },
  invalid: { label: 'Tidak valid', tone: 'critical' }
}

export const outcomeLabel: Record<string, string> = {
  created: 'Dibuat', updated: 'Diperbarui', unchanged: 'Tidak berubah', skipped: 'Dilewati', failed: 'Gagal'
}

const issueByCode: Record<string, string> = {
  unknown_site: 'Site tidak ditemukan atau di luar cakupan Anda.',
  unknown_device_type: 'Tipe perangkat belum ada. Buat dulu di halaman Tipe Perangkat.',
  identity_conflict: 'Identitas (asset tag, nomor seri, atau nama) bentrok dengan perangkat lain.',
  ambiguous_match: 'Asset tag, nomor seri, dan nama menunjuk ke perangkat yang berbeda.',
  device_archived: 'Perangkat ini sudah diarsipkan.',
  unknown_rack: 'Rack tidak ditemukan.',
  already_placed: 'Perangkat sudah terpasang di rack. Kolom rack hanya berlaku untuk perangkat yang belum terpasang.',
  placement_incomplete: 'Kolom rack, ruangan, U awal, dan sisi harus diisi bersama.',
  device_not_rackable: 'Perangkat 0U atau non-rack tidak dapat dipasang di rack.',
  rack_occupied: 'Unit rack yang diminta sudah terisi.',
  internal_error: 'Baris ini tidak dapat diperiksa karena kesalahan di server.',
  validation_failed: 'Nilai tidak valid atau melebihi batas panjang.'
}

const fieldLabel: Record<string, string> = {
  site_code: 'site_code', name: 'name', model: 'model', asset_tag: 'asset_tag', serial_number: 'serial_number', serial_verified: 'serial_verified',
  lifecycle: 'lifecycle', rack_code: 'rack_code', start_u: 'start_u', face: 'face', room_code: 'room_code', manufacturer: 'manufacturer'
}

export function issueText(i: ImportRow['issues'][number]): string {
  const f = fieldLabel[i.field] ?? i.field
  return `Kolom ${f}: ${issueByCode[i.code] ?? `masalah ${i.code}`}`
}

export const isSelectable = (r: ImportRow) => r.action === 'create' || r.action === 'update'

export function PreviewTable({ rows, selected, onToggle, outcomes }: {
  rows: ImportRow[]; selected?: Set<number>; onToggle?: (row: number) => void; outcomes?: boolean
}) {
  return <div className="table-scroll"><Table aria-label={outcomes ? 'Hasil impor' : 'Pratinjau impor'}>
    <TableHeader><TableRow>
      {!outcomes && <TableHead>Terapkan</TableHead>}<TableHead>Baris</TableHead><TableHead>Aksi</TableHead><TableHead>Nama</TableHead><TableHead>Site</TableHead>
      <TableHead>{outcomes ? 'Hasil' : 'Masalah'}</TableHead>
    </TableRow></TableHeader>
    <TableBody>{rows.map(r => {
      const a = actionLabel[r.action]
      return <TableRow key={r.row}>
        {!outcomes && <TableCell>{isSelectable(r)
          ? <input type="checkbox" aria-label={`Terapkan baris ${r.row}`} checked={selected?.has(r.row) ?? false} onChange={() => onToggle?.(r.row)} />
          : <span className="muted">{orNone(null)}</span>}</TableCell>}
        <TableCell>{r.row}</TableCell>
        <TableCell><Status tone={a.tone}>{a.label}</Status></TableCell>
        <TableCell>{orNone(r.name)}{r.asset_tag && <small className="block muted">{r.asset_tag}</small>}</TableCell>
        <TableCell>{orNone(r.site_code)}</TableCell>
        <TableCell className="wrap">{outcomes
          ? (r.outcome ? outcomeLabel[r.outcome] ?? r.outcome : orNone(null))
          : r.issues.length ? <ul className="issue-list">{r.issues.map((i, n) => <li key={n}>{issueText(i)}</li>)}</ul>
            : r.changed_fields.length ? `Mengubah: ${r.changed_fields.join(', ')}` : orNone(null)}</TableCell>
      </TableRow>
    })}</TableBody>
  </Table></div>
}

/** Stage a CSV, review the preview, then apply the rows the user picked. The file text lives in memory only. */
export function ImportDialog({ onClose }: { onClose: () => void }) {
  const client = useQueryClient()
  const [staged, setStaged] = useState<InventoryImport | null>(null)
  const [selected, setSelected] = useState<Set<number>>(new Set())
  const [result, setResult] = useState<InventoryImport | null>(null)
  const [error, setError] = useState('')
  // One key per staged import: a retry after a dropped response returns the stored result.
  const key = useRef<string | null>(null)

  const stage = useMutation({
    mutationFn: (csv: string) => api.stageImport(csv),
    onSuccess: data => {
      setStaged(data); setResult(null); key.current = null
      setSelected(new Set(data.rows.filter(isSelectable).map(r => r.row)))
    },
    onError: err => setError(errorText(err))
  })
  const commit = useMutation({
    mutationFn: () => {
      key.current ??= crypto.randomUUID()
      return api.commitImport(staged!.id, { idempotency_key: key.current, rows: [...selected].sort((a, b) => a - b) })
    },
    onSuccess: data => {
      setResult(data)
      for (const k of ['devices', 'device', 'elevation', 'racks']) void client.invalidateQueries({ queryKey: [k] })
    },
    onError: err => setError(errorText(err))
  })

  async function pick(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    setError(''); setStaged(null); setResult(null)
    if (!file) return
    if (file.size > MAX_CSV_BYTES) { setError('Berkas terlalu besar. Batasnya 1 MiB.'); return }
    if (!/\.csv$/i.test(file.name) && file.type !== 'text/csv') { setError('Pilih berkas dengan ekstensi .csv.'); return }
    stage.mutate(await file.text())
    e.target.value = ''
  }
  const toggle = (row: number) => setSelected(prev => { const n = new Set(prev); if (n.has(row)) n.delete(row); else n.add(row); return n })
  const selectable = staged?.rows.filter(isSelectable) ?? []

  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay overlay-wide">
      <DialogHeader>
        <DialogTitle>Impor perangkat dari CSV</DialogTitle>
        <DialogDescription>Berkas diperiksa dulu dan tidak ada yang berubah sebelum Anda menerapkannya. Berkas tidak disimpan. Maksimal 1 MiB dan 500 baris.</DialogDescription>
      </DialogHeader>
      {!result && <div className="field">
        <label htmlFor="csv-file">Berkas CSV</label>
        <input id="csv-file" type="file" accept=".csv,text/csv" onChange={e => void pick(e)} disabled={stage.isPending || commit.isPending} />
        <p className="field-hint">Kolom: site_code, name, manufacturer, model, asset_tag, serial_number, serial_verified, lifecycle, owner_label, mounting_note, notes, room_code, rack_code, start_u, face.</p>
      </div>}
      {stage.isPending && <p className="empty" role="status">Memeriksa berkas…</p>}
      <FormError>{error}</FormError>
      {staged && !result && <>
        <p role="status" className="import-summary">
          {staged.summary.total} baris: {staged.summary.create} baru, {staged.summary.update} diperbarui, {staged.summary.unchanged} tidak berubah, {staged.summary.invalid} tidak valid.
        </p>
        <PreviewTable rows={staged.rows} selected={selected} onToggle={toggle} />
        <div className="form-actions">
          <Button disabled={commit.isPending || selected.size === 0} onClick={() => { setError(''); commit.mutate() }}>
            {commit.isPending ? 'Menerapkan…' : `Terapkan ${selected.size} baris terpilih`}</Button>
          {selectable.length > 0 && <Button variant="outline" onClick={() => setSelected(selected.size === selectable.length ? new Set() : new Set(selectable.map(r => r.row)))}>
            {selected.size === selectable.length ? 'Kosongkan pilihan' : 'Pilih semua baris valid'}</Button>}
          <Button variant="ghost" onClick={onClose}>Batal</Button>
        </div>
      </>}
      {result && <>
        <p className="form-success" role="status">Impor diterapkan. Periksa hasil tiap baris di bawah.</p>
        <PreviewTable rows={result.rows} outcomes />
        <div className="form-actions"><Button onClick={onClose}>Tutup</Button></div>
      </>}
    </DialogContent>
  </Dialog>
}
