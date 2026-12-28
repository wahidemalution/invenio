import { useEffect, useRef, useState } from 'react'
import { Link } from 'react-router'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { ArrowDown, ArrowUp, ChevronRight, RefreshCw } from 'lucide-react'
import { api, type HardwareEvent, type Health } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { SelectField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { Pager } from '@/components/layout/Pager'
import { Status } from '@/components/status/Status'
import { fetchAll, QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { useListParams, useSearchText } from '@/lib/listParams'
import { formatTime, isoToZoned, useDisplayTimezone } from '@/lib/time'
import { EventSheet } from './EventSheet'
import { healthView, MONITOR_REFRESH_MS, NONE } from './monitoring'

const PAGE_SIZE = 15
const severities: Health[] = ['critical', 'warning', 'ok', 'unknown']
const ranges = [
  { value: 'today', label: 'Today' }, { value: '24', label: 'Last 24 hours' }, { value: '168', label: 'Last 7 days' }, { value: '720', label: 'Last 30 days' }, { value: 'custom', label: 'Custom range' }
]
const sorts = [
  { value: 'event_desc', label: 'Event time, newest' }, { value: 'event_asc', label: 'Event time, oldest' },
  { value: 'received_desc', label: 'Received, newest' }, { value: 'received_asc', label: 'Received, oldest' }
]
const columns = 7

/** Date above time, so two timestamps fit side by side. */
function Moment({ iso, tz }: { iso: string | null; tz: string }) {
  const [date, time] = formatTime(iso, tz).split(', ')
  return <>{date}{time && <small className="block muted">{time}</small>}</>
}

function TimeHead({ label, sorted }: { label: string; sorted?: 'asc' | 'desc' }) {
  return <TableHead aria-sort={sorted && (sorted === 'asc' ? 'ascending' : 'descending')}>
    <span className="sorted-head">{label}{sorted && (sorted === 'asc' ? <ArrowUp aria-hidden="true" /> : <ArrowDown aria-hidden="true" />)}</span></TableHead>
}

/** Monitoring → Event Log: hardware event-log entries from every BMC the user may monitor. */
export function EventsPage() {
  const tz = useDisplayTimezone()
  const perm = usePermission()
  const sites = useSites()
  const { get, page, set, goTo } = useListParams()
  const [search, setSearch] = useSearchText(get('q'), v => set({ q: v }))
  const [open, setOpen] = useState<HardwareEvent | null>(null)
  // The panel has no Radix trigger, so the focus is put back here.
  const opener = useRef<HTMLElement | null>(null)
  useEffect(() => { if (!open) opener.current?.focus() }, [open])
  const top = useRef<HTMLDivElement>(null)

  const site = get('site'), device = get('device'), severity = get('severity'), range = get('range'), from = get('from'), to = get('to')
  const by = get('by') === 'received' ? 'received' : 'event'
  const sort = sorts.some(s => s.value === get('sort')) ? get('sort') : 'event_desc'
  const custom = range === 'custom'
  const badRange = custom && !!from && !!to && to < from
  const today = isoToZoned(new Date(), tz).slice(0, 10)
  const dates = range === 'today' ? { from: today, to: today } : custom ? { from: from || undefined, to: to || undefined } : { last_hours: range || undefined }
  const filters = { q: get('q') || undefined, site_id: site || undefined, device_id: device || undefined, severity: severity || undefined, time: by, sort, ...dates, limit: String(PAGE_SIZE), page: String(page) }
  const events = useQuery({
    queryKey: ['monitoring-events', 'log', filters],
    // The page travels with its rows, so row numbers never belong to another page.
    queryFn: async () => ({ ...await api.searchEvents(filters), page }),
    placeholderData: keepPreviousData,
    enabled: !badRange,
    // Later pages stand still while someone reads them; new events would shift every row.
    refetchInterval: page === 1 && !open ? MONITOR_REFRESH_MS : false
  })
  const devices = useQuery({ queryKey: ['monitoring-health', 'names', site], queryFn: () => fetchAll(c => api.monitoringHealth({ site_id: site || undefined }, c)), staleTime: 60_000 })

  const mine = (sites.data ?? []).filter(s => perm.can('monitoring.read', s.id))
  const codes = new Map(mine.map(s => [s.id, s.code]))
  const list = events.data
  const total = list?.total ?? 0
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE))
  const beyond = !!list && !events.isPlaceholderData && page > lastPage
  useEffect(() => { if (beyond) goTo(lastPage, true) }, [beyond, lastPage, goTo])

  const deviceOptions = (devices.data ?? []).map(d => ({ value: d.device_id, label: d.device_name }))
  // A link can name a device that is no longer monitored; its events are still here.
  if (device && devices.data && !deviceOptions.some(d => d.value === device)) deviceOptions.unshift({ value: device, label: list?.items[0]?.device_name ?? 'Selected device' })
  const filtered = !!(search || site || device || severity || range || by !== 'event' || sort !== 'event_desc')
  const reset = () => { setSearch(''); set({ q: '', site: '', device: '', severity: '', range: '', from: '', to: '', by: '', sort: '' }) }
  const show = (e: HardwareEvent) => { opener.current = document.activeElement as HTMLElement | null; setOpen(e) }
  const refresh = () => { if (page === 1) void events.refetch(); else goTo(1) }
  const sorted = (clock: string) => sort.startsWith(clock) ? sort.endsWith('asc') ? 'asc' as const : 'desc' as const : undefined
  const counts = list?.counts
  const all = counts && severities.reduce((n, s) => n + counts[s], 0)

  const table = <Table aria-label="Hardware events" aria-busy={!list || events.isPlaceholderData} className="event-table">
    <TableHeader><TableRow>
      <TableHead className="row-no">No.</TableHead><TimeHead label="Event time" sorted={sorted('event')} /><TableHead>Device</TableHead><TableHead>Severity</TableHead><TableHead>Event</TableHead><TimeHead label="Received" sorted={sorted('received')} /><TableHead><span className="sr-only">Details</span></TableHead>
    </TableRow></TableHeader>
    <TableBody className={list && events.isPlaceholderData ? 'stale-rows' : undefined}>
      {!list && Array.from({ length: PAGE_SIZE }, (_, i) => <TableRow key={i} aria-hidden="true">{Array.from({ length: columns }, (_, c) => <TableCell key={c}><span className="skeleton" /></TableCell>)}</TableRow>)}
      {list?.items.map((e, i) => {
        const s = healthView(e.severity)
        return <TableRow key={e.id}>
          <TableCell className="row-no">{(list.page - 1) * PAGE_SIZE + i + 1}</TableCell>
          <TableCell><Moment iso={e.occurred_at} tz={tz} /></TableCell>
          <TableCell><Link className="row-link" to={`/infrastructure/devices/${e.device_id}`}><strong>{e.device_name}</strong></Link><small className="block muted">{codes.get(e.site_id) ?? NONE}</small></TableCell>
          <TableCell><Status tone={s.tone}>{s.label}</Status></TableCell>
          <TableCell className="wrap"><button type="button" className="event-message" onClick={() => show(e)}>{e.message}</button>{e.message_id && <small className="block muted mono">{e.message_id}</small>}</TableCell>
          <TableCell className="muted"><Moment iso={e.received_at} tz={tz} /></TableCell>
          <TableCell className="actions-cell"><div className="row-actions"><Button variant="ghost" size="icon-sm" title="View details" aria-label={`View event details: ${e.device_name} ${e.message_id ?? e.entry_id}`} onClick={() => show(e)}><ChevronRight /></Button></div></TableCell>
        </TableRow>
      })}
    </TableBody>
  </Table>

  return <>
    <div className="page-header">
      <div><h1>Event Log</h1><p><span>Hardware events from the BMC logs. History only: an old event does not mean the fault is still there.</span></p></div>
      <div className="form-actions"><Button variant="outline" onClick={refresh} disabled={events.isFetching || badRange}><RefreshCw />Refresh</Button></div>
    </div>
    <div ref={top} className="scroll-anchor">
      <div className="quick-filters" role="group" aria-label="Severity">
        <Button variant="outline" aria-pressed={!severity} onClick={() => set({ severity: '' })}>All events{all !== undefined && <>{' '}<span className="quick-count">{all}</span></>}</Button>
        {severities.filter(s => s !== 'unknown' || severity === s || !!counts?.unknown).map(s => {
          const v = healthView(s)
          return <Button key={s} variant="outline" aria-pressed={severity === s} onClick={() => set({ severity: s })}>
            <span className={`quick-dot tone-${v.tone}`} aria-hidden="true" />{v.label}{counts && <>{' '}<span className="quick-count">{counts[s]}</span></>}</Button>
        })}
      </div>
      <form role="search" aria-label="Search and filter events" onSubmit={e => e.preventDefault()}>
        <div className="table-toolbar">
          <Field label="Search events" placeholder="Search device, message or code..." type="search" value={search} onChange={e => setSearch(e.target.value)} maxLength={100} />
          <SelectField label="Site" value={site} onChange={e => set({ site: e.target.value, ...(e.target.value ? { device: devices.data?.some(d => d.device_id === device && d.site_id === e.target.value) ? device : '' } : {}) })}
            placeholder="All sites" options={mine.map(s => ({ value: s.id, label: s.code }))} />
          <SelectField label="Device" value={device} onChange={e => set({ device: e.target.value })} placeholder="All devices" options={deviceOptions} />
          <SelectField label="Date range" value={range} onChange={e => set({ range: e.target.value, from: '', to: '' })} placeholder="All time" options={ranges} />
          {filtered && <Button type="button" variant="ghost" onClick={reset}>Reset filters</Button>}
        </div>
        <div className="toolbar-more">
          <SelectField label="Filter dates by" value={by} onChange={e => set({ by: e.target.value === 'event' ? '' : e.target.value })} options={[{ value: 'event', label: 'Event time' }, { value: 'received', label: 'Received time' }]} />
          <SelectField label="Sort by" value={sort} onChange={e => set({ sort: e.target.value === 'event_desc' ? '' : e.target.value })} options={sorts} />
          {custom && <>
            <Field label="From" type="date" value={from} max={to || undefined} onChange={e => set({ from: e.target.value })} />
            <Field label="To" type="date" value={to} min={from || undefined} onChange={e => set({ to: e.target.value })} />
          </>}
        </div>
      </form>
      <Card className="section">
        {badRange ? <p className="empty" role="alert">End date is before the start date.</p>
          : events.isPending ? <><p className="sr-only" role="status">Loading events…</p>{table}</>
            : <QueryState query={events} what="events" isEmpty={!!list && total === 0} emptyText={filtered ? 'No events match your filters.' : 'No hardware events recorded. They appear here after the collector reads the log of a monitored BMC.'}>
              {table}
              <Pager label="Pages of hardware events" noun={['event', 'events']} page={Math.min(list?.page ?? 1, lastPage)} size={PAGE_SIZE} total={total}
                onPage={n => { goTo(n); if ((top.current?.getBoundingClientRect().top ?? 0) < 0) top.current?.scrollIntoView?.({ block: 'start' }) }} />
            </QueryState>}
      </Card>
    </div>
    {open && <EventSheet event={open} siteCode={codes.get(open.site_id) ?? NONE} tz={tz} onClose={() => setOpen(null)} />}
  </>
}
