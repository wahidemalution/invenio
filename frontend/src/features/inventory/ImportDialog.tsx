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
  create: { label: 'New', tone: 'healthy' },
  update: { label: 'Update', tone: 'warning' },
  unchanged: { label: 'Unchanged', tone: 'unknown' },
  invalid: { label: 'Invalid', tone: 'critical' }
}

export const outcomeLabel: Record<string, string> = {
  created: 'Created', updated: 'Updated', unchanged: 'Unchanged', skipped: 'Skipped', failed: 'Failed'
}

const issueByCode: Record<string, string> = {
  unknown_site: 'Site not found or outside your scope.',
  unknown_device_type: 'Device type does not exist. Create it on the Device Types page first.',
  identity_conflict: 'Asset tag, serial number, or name conflicts with another device.',
  ambiguous_match: 'Asset tag, serial number, and name identify different devices.',
  device_archived: 'This device is already archived.',
  unknown_rack: 'Rack not found.',
  already_placed: 'Device is already installed in a rack. Rack columns apply only to unplaced devices.',
  placement_incomplete: 'Room, rack, start U, and face must be provided together.',
  device_not_rackable: '0U and non-rack devices cannot be installed in a rack.',
  rack_occupied: 'The requested rack units are already occupied.',
  internal_error: 'This row could not be checked due to a server error.',
  validation_failed: 'Invalid value or length limit exceeded.'
}

const fieldLabel: Record<string, string> = {
  site_code: 'site_code', name: 'name', model: 'model', asset_tag: 'asset_tag', serial_number: 'serial_number', serial_verified: 'serial_verified',
  lifecycle: 'lifecycle', rack_code: 'rack_code', start_u: 'start_u', face: 'face', room_code: 'room_code', manufacturer: 'manufacturer'
}

export function issueText(i: ImportRow['issues'][number]): string {
  const f = fieldLabel[i.field] ?? i.field
  // ADR-0017: status follows installation and hostname, so import accepts only an empty or planned lifecycle.
  if (i.field === 'lifecycle' && i.code === 'validation_failed') return 'Column lifecycle: Status is set by installation and hostname. Leave lifecycle empty or planned.'
  return `Column ${f}: ${issueByCode[i.code] ?? `issue ${i.code}`}`
}

export const isSelectable = (r: ImportRow) => r.action === 'create' || r.action === 'update'

export function PreviewTable({ rows, selected, onToggle, outcomes }: {
  rows: ImportRow[]; selected?: Set<number>; onToggle?: (row: number) => void; outcomes?: boolean
}) {
  return <div className="table-scroll"><Table aria-label={outcomes ? 'Import results' : 'Import preview'}>
    <TableHeader><TableRow>
      {!outcomes && <TableHead>Apply</TableHead>}<TableHead>Row</TableHead><TableHead>Action</TableHead><TableHead>Name</TableHead><TableHead>Site</TableHead>
      <TableHead>{outcomes ? 'Result' : 'Issues'}</TableHead>
    </TableRow></TableHeader>
    <TableBody>{rows.map(r => {
      const a = actionLabel[r.action]
      return <TableRow key={r.row}>
        {!outcomes && <TableCell>{isSelectable(r)
          ? <input type="checkbox" aria-label={`Apply row ${r.row}`} checked={selected?.has(r.row) ?? false} onChange={() => onToggle?.(r.row)} />
          : <span className="muted">{orNone(null)}</span>}</TableCell>}
        <TableCell>{r.row}</TableCell>
        <TableCell><Status tone={a.tone}>{a.label}</Status></TableCell>
        <TableCell>{orNone(r.name)}{r.asset_tag && <small className="block muted">{r.asset_tag}</small>}</TableCell>
        <TableCell>{orNone(r.site_code)}</TableCell>
        <TableCell className="wrap">{outcomes
          ? (r.outcome ? outcomeLabel[r.outcome] ?? r.outcome : orNone(null))
          : r.issues.length ? <ul className="issue-list">{r.issues.map((i, n) => <li key={n}>{issueText(i)}</li>)}</ul>
            : r.changed_fields.length ? `Changes: ${r.changed_fields.join(', ')}` : orNone(null)}</TableCell>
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
    if (file.size > MAX_CSV_BYTES) { setError('The file is too large. The limit is 1 MiB.'); return }
    if (!/\.csv$/i.test(file.name) && file.type !== 'text/csv') { setError('Select a file with the .csv extension.'); return }
    stage.mutate(await file.text())
    e.target.value = ''
  }
  const toggle = (row: number) => setSelected(prev => { const n = new Set(prev); if (n.has(row)) n.delete(row); else n.add(row); return n })
  const selectable = staged?.rows.filter(isSelectable) ?? []

  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay overlay-wide">
      <DialogHeader>
        <DialogTitle>Import devices from CSV</DialogTitle>
        <DialogDescription>The file is checked first. No changes are made until you apply the import. The file is not retained. Maximum 1 MiB and 500 rows.</DialogDescription>
      </DialogHeader>
      {!result && <div className="field">
        <label htmlFor="csv-file">CSV file</label>
        <input id="csv-file" type="file" accept=".csv,text/csv" onChange={e => void pick(e)} disabled={stage.isPending || commit.isPending} />
        <p className="field-hint">Columns: site_code, name, manufacturer, model, asset_tag, serial_number, serial_verified, lifecycle, owner_label, mounting_note, notes, room_code, rack_code, start_u, face.
          The lifecycle column may be empty or planned; status follows installation and hostname.</p>
      </div>}
      {stage.isPending && <p className="empty" role="status">Checking file…</p>}
      <FormError>{error}</FormError>
      {staged && !result && <>
        <p role="status" className="import-summary">
          {staged.summary.total} {staged.summary.total === 1 ? 'row' : 'rows'}: {staged.summary.create} new, {staged.summary.update} updated, {staged.summary.unchanged} unchanged, {staged.summary.invalid} invalid.
        </p>
        <PreviewTable rows={staged.rows} selected={selected} onToggle={toggle} />
        <div className="form-actions">
          <Button disabled={commit.isPending || selected.size === 0} onClick={() => { setError(''); commit.mutate() }}>
            {commit.isPending ? 'Applying…' : `Apply ${selected.size} selected ${selected.size === 1 ? 'row' : 'rows'}`}</Button>
          {selectable.length > 0 && <Button variant="outline" onClick={() => setSelected(selected.size === selectable.length ? new Set() : new Set(selectable.map(r => r.row)))}>
            {selected.size === selectable.length ? 'Clear selection' : 'Select all valid rows'}</Button>}
          <Button variant="ghost" onClick={onClose}>Cancel</Button>
        </div>
      </>}
      {result && <>
        <p className="form-success" role="status">Import applied. Review the result of each row below.</p>
        <PreviewTable rows={result.rows} outcomes />
        <div className="form-actions"><Button onClick={onClose}>Close</Button></div>
      </>}
    </DialogContent>
  </Dialog>
}
