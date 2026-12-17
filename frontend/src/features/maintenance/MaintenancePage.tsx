import { useId, useState, type FormEvent } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type MaintenanceWindow } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EditorNotice, EditorPreview, EditorSection, PreviewCard, SplitEditor } from '@/components/editor/SplitEditor'
import { changed } from '@/components/editor/changed'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { CheckField, SelectField, TextAreaField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { Section } from '@/components/layout/Section'
import { Status, type Tone } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { fetchAll, QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { MONITOR_REFRESH_MS } from '@/features/monitoring/monitoring'
import { formatTime, isoToZoned, useDisplayTimezone, zonedToISO } from '@/lib/time'

function stateOf(w: MaintenanceWindow): { tone: Tone; label: string } {
  if (w.ended_early_at) return { tone: 'unknown', label: 'Ended early' }
  if (w.active) return { tone: 'warning', label: 'Active' }
  return Date.parse(w.starts_at) > Date.now() ? { tone: 'unknown', label: 'Scheduled' } : { tone: 'unknown', label: 'Ended' }
}
const canEnd = (w: MaintenanceWindow) => !w.ended_early_at && Date.parse(w.ends_at) > Date.now()
const MAX_MS = 14 * 24 * 3600_000
const NONE = '—'

/** Whole minutes as "1 d 2 h 30 min"; parts that are zero are left out. */
function duration(ms: number) {
  const m = Math.round(ms / 60_000)
  const parts = [[Math.floor(m / 1440), 'd'], [Math.floor(m % 1440 / 60), 'h'], [m % 60, 'min']] as const
  return parts.filter(([n]) => n > 0).map(([n, u]) => `${n} ${u}`).join(' ') || '0 min'
}
const listNames = (names: string[]) => names.length <= 5 ? names.join(', ') : `${names.slice(0, 5).join(', ')} and ${names.length - 5} more`

function CreateDialog({ onClose }: { onClose: () => void }) {
  const tz = useDisplayTimezone()
  const client = useQueryClient()
  const perm = usePermission()
  const sites = useSites()
  const options = (sites.data ?? []).filter(s => perm.can('alerts.ack', s.id)).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))
  const formId = useId()
  const [initial] = useState(() => ({
    siteId: '', some: false, picked: [] as string[],
    start: isoToZoned(new Date(), tz), end: isoToZoned(new Date(Date.now() + 2 * 3600_000), tz), reason: ''
  }))
  const [siteId, setSite] = useState(initial.siteId)
  const [some, setSome] = useState(initial.some)
  const [picked, setPicked] = useState<string[]>(initial.picked)
  const [find, setFind] = useState('')
  const [start, setStart] = useState(initial.start)
  const [end, setEnd] = useState(initial.end)
  const [reason, setReason] = useState(initial.reason)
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
    const fail = !siteId ? 'Select a site.'
      : some && picked.length === 0 ? 'Select at least one device, or turn off Selected devices only.'
        : !from || !to ? 'Enter a start and end time.'
          : to <= from ? 'End time must be after start time.'
            : Date.parse(to) <= Date.now() ? 'End time is in the past.'
              : Date.parse(to) - Date.parse(from) > MAX_MS ? 'Maintenance cannot exceed 14 days.'
                : reason.trim().length < 3 ? 'Enter a reason of at least 3 characters.' : ''
    setError(fail)
    if (fail || !from || !to) return
    save.mutate({ site_id: siteId, ...(some ? { device_ids: picked } : {}), starts_at: from, ends_at: to, reason: reason.trim() })
  }
  const shown = (devices.data ?? []).filter(d => d.name.toLowerCase().includes(find.trim().toLowerCase()))
  const from = zonedToISO(start, tz)
  const to = zonedToISO(end, tz)
  const span = from && to && to > from ? Date.parse(to) - Date.parse(from) : null
  const siteLabel = options.find(o => o.value === siteId)?.label
  const pickedNames = (devices.data ?? []).filter(d => picked.includes(d.id)).map(d => d.name)
  const preview = <EditorPreview>
    <PreviewCard title={reason.trim() || <span className="preview-empty">No reason yet</span>} subtitle={siteLabel ?? 'No site selected'}>
      <Facts label="Maintenance preview">
        <Fact label="Site" wide>{siteLabel ?? NONE}</Fact>
        <Fact label="Scope" wide>{!some ? 'Entire site'
          : <>{picked.length} selected {picked.length === 1 ? 'device' : 'devices'}{pickedNames.length > 0 && <small className="block muted">{listNames(pickedNames)}</small>}</>}</Fact>
        <Fact label="Starts">{formatTime(from, tz)}</Fact>
        <Fact label="Ends">{formatTime(to, tz)}</Fact>
        <Fact label="Duration">{span === null ? NONE : duration(span)}</Fact>
        <Fact label="Time zone">{tz}</Fact>
      </Facts>
    </PreviewCard>
    <EditorNotice title="Alerts are suppressed; monitoring continues." />
  </EditorPreview>
  return <SplitEditor
    title="Schedule maintenance"
    description="Alerts are still recorded during this window but marked Suppressed by maintenance. Monitoring continues."
    formId={formId} busy={save.isPending} onClose={onClose} submitLabel="Save schedule"
    dirty={changed(initial, { siteId, some, picked, start, end, reason })}
    footerNote="Nothing is saved until you select the button."
    preview={preview}>
    <form id={formId} onSubmit={submit} noValidate>
      <EditorSection title="Scope">
        <SelectField label="Site" value={siteId} placeholder="Select site" options={options} onChange={e => { setSite(e.target.value); setPicked([]) }} />
        <CheckField label="Selected devices only" checked={some} onChange={e => setSome(e.target.checked)} hint="Otherwise, the window applies to the entire site." />
        {some && siteId && <fieldset className="device-picker">
          <legend>Devices ({picked.length} selected)</legend>
          <QueryState query={devices} what="devices" isEmpty={devices.data?.length === 0} emptyText="This site has no devices yet.">
            <Field label="Search devices" type="search" value={find} onChange={e => setFind(e.target.value)} />
            <div className="device-picker-list">
              {shown.map(d => <CheckField key={d.id} label={d.name} checked={picked.includes(d.id)}
                onChange={e => setPicked(e.target.checked ? [...picked, d.id] : picked.filter(x => x !== d.id))} />)}
              {shown.length === 0 && <p className="field-hint">No devices with that name.</p>}
            </div>
          </QueryState>
        </fieldset>}
      </EditorSection>
      <EditorSection title="Time">
        <div className="field-row">
          <Field label="Starts" type="datetime-local" value={start} onChange={e => setStart(e.target.value)} />
          <Field label="Ends" type="datetime-local" value={end} onChange={e => setEnd(e.target.value)} hint={`Time zone: ${tz}. Maximum 14 days.`} />
        </div>
      </EditorSection>
      <EditorSection title="Reason">
        <TextAreaField label="Reason" value={reason} maxLength={500} rows={2} onChange={e => setReason(e.target.value)} />
      </EditorSection>
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
}

function EndDialog({ w, onClose }: { w: MaintenanceWindow; onClose: () => void }) {
  const client = useQueryClient()
  const [error, setError] = useState('')
  const refresh = () => { for (const key of ['maintenance', 'alerts', 'overview']) void client.invalidateQueries({ queryKey: [key] }) }
  const end = useMutation({ mutationFn: () => api.endMaintenanceWindow(w.id), onSuccess: () => { refresh(); onClose() }, onError: err => { setError(errorText(err)); refresh() } })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>End maintenance for {w.site_name}?</DialogTitle>
        <DialogDescription>{w.active ? 'Active alerts will no longer be suppressed from the next evaluation.' : 'This schedule will be cancelled before it starts.'} This action cannot be undone.</DialogDescription>
      </DialogHeader>
      <FormError>{error}</FormError>
      <div className="form-actions">
        <Button disabled={end.isPending} onClick={() => { setError(''); end.mutate() }}>{end.isPending ? 'Ending…' : 'End now'}</Button>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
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
      <div><h1>Maintenance Windows</h1><p><span>Time windows in which alerts are marked as suppressed. Monitoring keeps running.</span></p></div>
      {perm.can('alerts.ack') && <Button onClick={() => setCreating(true)}>Schedule maintenance</Button>}
    </div>
    <Section title="Maintenance windows">
      <div>
        <div className="filter-bar"><CheckField label="Show past windows" checked={past} onChange={e => setPast(e.target.checked)} /></div>
        <QueryState query={q} what="maintenance windows" isEmpty={items.length === 0} emptyText={past ? 'No maintenance windows yet.' : 'No active or scheduled maintenance.'}>
          <div className="table-scroll"><Table aria-label="Maintenance windows">
            <TableHeader><TableRow><TableHead>Reason</TableHead><TableHead>Status</TableHead><TableHead>Site</TableHead><TableHead>Scope</TableHead><TableHead>Starts</TableHead><TableHead>Ends</TableHead><TableHead>Suppressed alerts</TableHead><TableHead><span className="sr-only">Actions</span></TableHead></TableRow></TableHeader>
            <TableBody>{items.map(w => {
              const s = stateOf(w)
              return <TableRow key={w.id}>
                <TableCell className="wrap">{w.reason}<small className="block muted">by {w.created_by}</small></TableCell>
                <TableCell><Status tone={s.tone}>{s.label}</Status></TableCell>
                <TableCell>{w.site_name}</TableCell>
                <TableCell>{w.device_ids ? `${w.device_ids.length} ${w.device_ids.length === 1 ? 'device' : 'devices'}` : 'Entire site'}</TableCell>
                <TableCell>{formatTime(w.starts_at, tz)}</TableCell>
                <TableCell>{formatTime(w.ended_early_at ?? w.ends_at, tz)}</TableCell>
                <TableCell className="mono">{w.suppressed_alerts}</TableCell>
                <TableCell>{canEnd(w) && perm.can('alerts.ack', w.site_id) && <Button variant="outline" size="sm" aria-label={`End ${w.reason}`} onClick={() => setEnding(w)}>{w.active ? 'End' : 'Cancel'}</Button>}</TableCell>
              </TableRow>
            })}</TableBody>
          </Table></div>
          {q.hasNextPage && <div className="form-actions"><Button variant="outline" disabled={q.isFetchingNextPage} onClick={() => void q.fetchNextPage()}>
            {q.isFetchingNextPage ? 'Loading…' : 'Load more'}</Button></div>}
        </QueryState>
      </div>
    </Section>
    {creating && <CreateDialog onClose={() => setCreating(false)} />}
    {ending && <EndDialog w={ending} onClose={() => setEnding(null)} />}
  </>
}
