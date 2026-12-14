import { useState, type FormEvent } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type MaintenanceWindow } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { CheckField, SelectField, TextAreaField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { Status, type Tone } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { fetchAll, QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { MONITOR_REFRESH_MS } from '@/features/monitoring/monitoring'
import { formatTime, isoToZoned, useDisplayTimezone, zonedToISO } from '@/lib/time'

function stateOf(w: MaintenanceWindow): { tone: Tone; label: string } {
  if (w.ended_early_at) return { tone: 'unknown', label: 'Diakhiri lebih awal' }
  if (w.active) return { tone: 'warning', label: 'Berlangsung' }
  return Date.parse(w.starts_at) > Date.now() ? { tone: 'unknown', label: 'Terjadwal' } : { tone: 'unknown', label: 'Selesai' }
}
const canEnd = (w: MaintenanceWindow) => !w.ended_early_at && Date.parse(w.ends_at) > Date.now()
const MAX_MS = 14 * 24 * 3600_000

function CreateDialog({ onClose }: { onClose: () => void }) {
  const tz = useDisplayTimezone()
  const client = useQueryClient()
  const perm = usePermission()
  const sites = useSites()
  const options = (sites.data ?? []).filter(s => perm.can('alerts.ack', s.id)).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))
  const [siteId, setSite] = useState('')
  const [some, setSome] = useState(false)
  const [picked, setPicked] = useState<string[]>([])
  const [find, setFind] = useState('')
  const [start, setStart] = useState(() => isoToZoned(new Date(), tz))
  const [end, setEnd] = useState(() => isoToZoned(new Date(Date.now() + 2 * 3600_000), tz))
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const devices = useQuery({ queryKey: ['devices', 'maintenance', siteId], queryFn: () => fetchAll(c => api.devices({ site_id: siteId }, c)), enabled: some && !!siteId })
  const save = useMutation({
    mutationFn: (body: Parameters<typeof api.createMaintenanceWindow>[0]) => api.createMaintenanceWindow(body),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ['maintenance'] }); onClose() },
    onError: err => setError(errorText(err))
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    const from = zonedToISO(start, tz)
    const to = zonedToISO(end, tz)
    const fail = !siteId ? 'Pilih site.'
      : some && picked.length === 0 ? 'Pilih minimal satu perangkat, atau matikan pilihan perangkat tertentu.'
        : !from || !to ? 'Isi waktu mulai dan selesai.'
          : to <= from ? 'Waktu selesai harus setelah waktu mulai.'
            : Date.parse(to) <= Date.now() ? 'Waktu selesai sudah lewat.'
              : Date.parse(to) - Date.parse(from) > MAX_MS ? 'Pemeliharaan paling lama 14 hari.'
                : reason.trim().length < 3 ? 'Isi alasan minimal 3 karakter.' : ''
    setError(fail)
    if (fail || !from || !to) return
    save.mutate({ site_id: siteId, ...(some ? { device_ids: picked } : {}), starts_at: from, ends_at: to, reason: reason.trim() })
  }
  const shown = (devices.data ?? []).filter(d => d.name.toLowerCase().includes(find.trim().toLowerCase()))
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Jadwalkan pemeliharaan</DialogTitle>
        <DialogDescription>Alert tetap tercatat selama jendela ini, tetapi diberi label Ditekan pemeliharaan. Pemantauan tidak berhenti.</DialogDescription>
      </DialogHeader>
      <form className="auth-form" onSubmit={submit} noValidate>
        <SelectField label="Site" value={siteId} placeholder="Pilih site" options={options} onChange={e => { setSite(e.target.value); setPicked([]) }} />
        <CheckField label="Hanya perangkat tertentu" checked={some} onChange={e => setSome(e.target.checked)} hint="Tanpa pilihan ini, jendela berlaku untuk seluruh site." />
        {some && siteId && <fieldset className="device-picker">
          <legend>Perangkat ({picked.length} dipilih)</legend>
          <QueryState query={devices} what="perangkat" isEmpty={devices.data?.length === 0} emptyText="Site ini belum punya perangkat.">
            <Field label="Cari perangkat" type="search" value={find} onChange={e => setFind(e.target.value)} />
            <div className="device-picker-list">
              {shown.map(d => <CheckField key={d.id} label={d.name} checked={picked.includes(d.id)}
                onChange={e => setPicked(e.target.checked ? [...picked, d.id] : picked.filter(x => x !== d.id))} />)}
              {shown.length === 0 && <p className="field-hint">Tidak ada perangkat dengan nama itu.</p>}
            </div>
          </QueryState>
        </fieldset>}
        <Field label="Mulai" type="datetime-local" value={start} onChange={e => setStart(e.target.value)} />
        <Field label="Selesai" type="datetime-local" value={end} onChange={e => setEnd(e.target.value)} hint={`Zona waktu ${tz}. Paling lama 14 hari.`} />
        <TextAreaField label="Alasan" value={reason} maxLength={500} rows={2} onChange={e => setReason(e.target.value)} />
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Menyimpan…' : 'Simpan jadwal'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Batal</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

function EndDialog({ w, onClose }: { w: MaintenanceWindow; onClose: () => void }) {
  const client = useQueryClient()
  const [error, setError] = useState('')
  const refresh = () => { for (const key of ['maintenance', 'alerts', 'overview']) void client.invalidateQueries({ queryKey: [key] }) }
  const end = useMutation({ mutationFn: () => api.endMaintenanceWindow(w.id), onSuccess: () => { refresh(); onClose() }, onError: err => { setError(errorText(err)); refresh() } })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Akhiri pemeliharaan {w.site_name}?</DialogTitle>
        <DialogDescription>{w.active ? 'Alert yang masih aktif tidak lagi ditekan mulai pemeriksaan berikutnya.' : 'Jadwal ini dibatalkan sebelum dimulai.'} Tindakan ini tidak dapat dibatalkan.</DialogDescription>
      </DialogHeader>
      <FormError>{error}</FormError>
      <div className="form-actions">
        <Button disabled={end.isPending} onClick={() => { setError(''); end.mutate() }}>{end.isPending ? 'Mengakhiri…' : 'Akhiri sekarang'}</Button>
        <Button variant="ghost" onClick={onClose}>Batal</Button>
      </div>
    </DialogContent>
  </Dialog>
}

export function MaintenancePage() {
  const tz = useDisplayTimezone()
  const perm = usePermission()
  const [past, setPast] = useState(false)
  const [creating, setCreating] = useState(false)
  const [ending, setEnding] = useState<MaintenanceWindow | null>(null)
  const q = useInfiniteQuery({
    queryKey: ['maintenance', past],
    queryFn: ({ pageParam }) => api.maintenanceWindows({ include_past: past }, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined,
    refetchInterval: MONITOR_REFRESH_MS
  })
  const items = q.data?.pages.flatMap(p => p.items) ?? []
  return <>
    <div className="page-header">
      <div><h1>Pemeliharaan</h1><p><span>Jendela waktu saat alert diberi label ditekan. Pemantauan tetap berjalan.</span></p></div>
      {perm.can('alerts.ack') && <Button onClick={() => setCreating(true)}>Jadwalkan pemeliharaan</Button>}
    </div>
    <Section title="Jendela pemeliharaan">
      <div>
        <div className="filter-bar"><CheckField label="Tampilkan yang sudah lewat" checked={past} onChange={e => setPast(e.target.checked)} /></div>
        <QueryState query={q} what="jadwal" isEmpty={items.length === 0} emptyText={past ? 'Belum pernah ada pemeliharaan.' : 'Tidak ada pemeliharaan yang berlangsung atau terjadwal.'}>
          <div className="table-scroll"><Table aria-label="Jendela pemeliharaan">
            <TableHeader><TableRow><TableHead>Alasan</TableHead><TableHead>Status</TableHead><TableHead>Site</TableHead><TableHead>Cakupan</TableHead><TableHead>Mulai</TableHead><TableHead>Selesai</TableHead><TableHead>Alert ditekan</TableHead><TableHead><span className="sr-only">Tindakan</span></TableHead></TableRow></TableHeader>
            <TableBody>{items.map(w => {
              const s = stateOf(w)
              return <TableRow key={w.id}>
                <TableCell className="wrap">{w.reason}<small className="block muted">oleh {w.created_by}</small></TableCell>
                <TableCell><Status tone={s.tone}>{s.label}</Status></TableCell>
                <TableCell>{w.site_name}</TableCell>
                <TableCell>{w.device_ids ? `${w.device_ids.length} perangkat` : 'Seluruh site'}</TableCell>
                <TableCell>{formatTime(w.starts_at, tz)}</TableCell>
                <TableCell>{formatTime(w.ended_early_at ?? w.ends_at, tz)}</TableCell>
                <TableCell className="mono">{w.suppressed_alerts}</TableCell>
                <TableCell>{canEnd(w) && perm.can('alerts.ack', w.site_id) && <Button variant="outline" size="sm" aria-label={`Akhiri ${w.reason}`} onClick={() => setEnding(w)}>{w.active ? 'Akhiri' : 'Batalkan'}</Button>}</TableCell>
              </TableRow>
            })}</TableBody>
          </Table></div>
          {q.hasNextPage && <div className="form-actions"><Button variant="outline" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {q.isFetchingNextPage ? 'Memuat…' : 'Muat lebih banyak'}</Button></div>}
        </QueryState>
      </div>
    </Section>
    {creating && <CreateDialog onClose={() => setCreating(false)} />}
    {ending && <EndDialog w={ending} onClose={() => setEnding(null)} />}
  </>
}
