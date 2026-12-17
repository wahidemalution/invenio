import { useState, type FormEvent } from 'react'
import { Link, useParams, useSearchParams } from 'react-router'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type Rack, type RackElevation, type Reservation } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { SelectField, TextAreaField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { faceLabel, lifecycleLabel, unitRange } from './elevation'
import { Conflicts } from './MoveDialog'
import { HistoryTable } from './HistoryTable'
import { RackDialog } from './RackDialog'
import { PlaceDeviceDialog } from './PlaceDeviceDialog'
import { RackExplorer } from './RackExplorer'
import { EnergyUsage } from '@/features/power/EnergyUsage'
import { PowerHistory } from '@/features/power/PowerHistory'
import { ampsCoverage, ampsText, coverageText, wattsText } from '@/features/power/power'
import { useRackPower } from '@/features/power/useRackPower'
import { LimitNote } from '@/features/power/LimitNote'
import { usePermission } from './shared'
import { validateReservation, type FieldErrors, type ReservationFormValues } from './forms'

function ReservationDialog({ rack, onClose }: { rack: Rack; onClose: () => void }) {
  const client = useQueryClient()
  const [form, setForm] = useState<ReservationFormValues>({ start_u: '', height_u: '1', face: 'full', reason: '', expires_at: '' })
  const [errors, setErrors] = useState<FieldErrors>({})
  const [error, setError] = useState('')
  const [failure, setFailure] = useState<unknown>(null)
  const create = useMutation({
    mutationFn: (body: Parameters<typeof api.createReservation>[1]) => api.createReservation(rack.id, body),
    onSuccess: () => { for (const k of ['elevation', 'racks', 'rack']) void client.invalidateQueries({ queryKey: [k] }); onClose() },
    onError: err => { setFailure(err); setError(errorText(err)) }
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    setError(''); setFailure(null)
    const v = validateReservation(form, rack.height_u)
    setErrors(v.ok ? {} : v.errors)
    if (v.ok) create.mutate(v.value)
  }
  const set = (k: keyof ReservationFormValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Reserve units in rack {rack.code}</DialogTitle>
        <DialogDescription>Reserve rack units so other devices cannot occupy them, for example for planned purchases.</DialogDescription>
      </DialogHeader>
      <form className="auth-form" onSubmit={submit} noValidate>
        <div className="field-row">
          <Field label="Start U (lowest U)" inputMode="numeric" value={form.start_u} onChange={set('start_u')} error={errors.start_u} autoFocus />
          <Field label="Height (U)" inputMode="numeric" value={form.height_u} onChange={set('height_u')} error={errors.height_u} />
        </div>
        <SelectField label="Face" value={form.face} onChange={e => setForm({ ...form, face: e.target.value as ReservationFormValues['face'] })}
          options={[{ value: 'full', label: 'Full (front and rear)' }, { value: 'front', label: 'Front only' }, { value: 'rear', label: 'Rear only' }]} />
        <TextAreaField label="Reason" value={form.reason} onChange={set('reason')} error={errors.reason} maxLength={500} />
        <Field label="Expires (optional)" type="datetime-local" value={form.expires_at} onChange={set('expires_at')} error={errors.expires_at}
          hint="Your browser's local time. Leave blank for a reservation without an expiry." />
        <FormError>{error}</FormError>
        <Conflicts error={failure} />
        <div className="form-actions">
          <Button type="submit" disabled={create.isPending}>{create.isPending ? 'Saving…' : 'Create reservation'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

function ReservationsPanel({ rackId, items, canWrite, onCreate }: { rackId: string; items: Reservation[]; canWrite: boolean; onCreate: () => void }) {
  const client = useQueryClient()
  const tz = useDisplayTimezone()
  const [error, setError] = useState('')
  const release = useMutation({
    mutationFn: (id: string) => api.releaseReservation(rackId, id),
    onSuccess: () => { setError(''); for (const k of ['elevation', 'racks', 'rack']) void client.invalidateQueries({ queryKey: [k] }) },
    onError: err => setError(errorText(err))
  })
  const active = items.filter(r => r.status === 'active')
  return <Section title="Reservations" detail="Units held back and not yet occupied by a device.">
    <div className="section-body">
      {canWrite && <div className="form-actions panel-actions"><Button variant="outline" size="sm" onClick={onCreate}>Add reservation</Button></div>}
      <FormError>{error}</FormError>
      {!active.length ? <p className="empty">No active reservations.</p> : <Table aria-label="Active reservations">
        <TableHeader><TableRow><TableHead>Units</TableHead><TableHead>Reason</TableHead><TableHead>Expires</TableHead>{canWrite && <TableHead className="cell-action">Actions</TableHead>}</TableRow></TableHeader>
        <TableBody>{active.map(r => <TableRow key={r.id}>
          <TableCell>{unitRange(r.start_u, r.height_u)}, {faceLabel[r.face]?.split(' ')[0]}</TableCell>
          <TableCell className="wrap">{r.reason}</TableCell>
          <TableCell>{r.expires_at ? formatTime(r.expires_at, tz) : 'No expiry'}</TableCell>
          {canWrite && <TableCell className="cell-action"><Button size="sm" variant="ghost" aria-label={`Release reservation ${unitRange(r.start_u, r.height_u)}`}
            disabled={release.isPending} onClick={() => release.mutate(r.id)}>Release reservation</Button></TableCell>}
        </TableRow>)}</TableBody>
      </Table>}
    </div>
  </Section>
}

/** Why the power value is what it is: coverage, or the reason there is none. */
function powerNote(allowed: boolean, q: ReturnType<typeof useRackPower>): string {
  if (!allowed) return 'You do not have permission to view monitoring at this site.'
  if (q.isPending) return 'Loading power…'
  if (q.isError) return 'Power could not be loaded.'
  return q.data.group ? coverageText(q.data.group) : 'No active servers in this rack yet.'
}

function RackPowerTab({ rack, allowed }: { rack: Rack; allowed: boolean }) {
  const power = useRackPower(rack, allowed)
  const group = power.data?.group ?? undefined
  return <div className="stack">
    <Section title="Power" detail="Monitored power totals servers only; switches and PDUs are excluded.">
      <dl className="facts section-body">
        <div><dt>Monitored current</dt><dd>{ampsText(group?.amps)}</dd></div>
        <div><dt>Current limit (manual)</dt><dd>{ampsText(rack.rated_current_a)}{group?.amps != null && <LimitNote amps={group.amps} limit={rack.rated_current_a} />}</dd></div>
        <div><dt>Monitored power</dt><dd>{wattsText(group?.watts)}</dd></div>
        {rack.rated_power_w !== null && <div><dt>Rating (manual)</dt><dd>{`${rack.rated_power_w} W`}</dd></div>}
      </dl>
      <p className="field-hint section-body">{powerNote(allowed, power)}{allowed && power.isSuccess ? '.' : ''} {group && `${ampsCoverage(group)}.`} Current is measured by the BMC, not calculated from watts. The current limit is entered manually, not measured.</p>
    </Section>
    {allowed && <>
      <PowerHistory rackId={rack.id} current={group} title="Rack power history" link={false} />
      <EnergyUsage rack={rack} />
    </>}
  </div>
}

const percent = new Intl.NumberFormat('en-GB', { maximumFractionDigits: 1 })

function RackMetrics({ data, allowed }: { data: RackElevation; allowed: boolean }) {
  const { rack, placements, free_u } = data
  const power = useRackPower(rack, allowed)
  const group = power.data?.group
  const measured = group != null && group.amps !== null
  const share = rack.used_u / rack.height_u * 100
  const byState = Object.entries(lifecycleLabel).map(([k, label]) => [placements.filter(p => p.lifecycle === k).length, label.toLowerCase()] as const).filter(([n]) => n > 0)
  return <Card className="stats" role="group" aria-label="Rack summary">
    <div className="stat"><span className="stat-label">Rack occupancy</span><strong>{percent.format(share)}%</strong>
      <span className="rack-meter" aria-hidden="true"><i className={share >= 90 ? 'warning' : undefined} style={{ width: `${Math.min(100, share)}%` }} /></span>
      <span className="stat-foot">{rack.used_u} of {rack.height_u} U occupied</span></div>
    <div className="stat"><span className="stat-label">Available space</span><strong>{free_u} U</strong><span className="stat-foot">Free on both faces</span><span className="stat-foot">{rack.reserved_u} U reserved</span></div>
    <div className="stat"><span className="stat-label">Devices</span><strong>{placements.length}</strong><span className="stat-foot">{byState.map(([n, l]) => `${n} ${l}`).join(' · ') || 'No devices yet'}</span></div>
    <div className="stat"><span className="stat-label">{measured ? 'Monitored current' : 'Monitored power'}</span><strong>{measured ? ampsText(group.amps) : wattsText(group?.watts)}</strong>
      <span className="stat-foot">{measured && `${wattsText(group.watts)} · `}{powerNote(allowed, power)}</span>
      {measured && <LimitNote amps={group.amps} limit={rack.rated_current_a} />}{group && group.fresh > 0 && <span className="stat-foot">{ampsCoverage(group)}</span>}</div>
  </Card>
}

const tabs = ['overview', 'reservations', 'history', 'power']

export function RackDetailPage() {
  const { rackId = '' } = useParams()
  const perm = usePermission()
  const [params, setParams] = useSearchParams()
  const tab = tabs.includes(params.get('tab') ?? '') ? params.get('tab')! : 'overview'
  const [editing, setEditing] = useState(false)
  const [placing, setPlacing] = useState(false)
  const [reserving, setReserving] = useState(false)
  const elevation = useQuery({ queryKey: ['elevation', rackId], queryFn: () => api.elevation(rackId) })
  const history = useInfiniteQuery({
    queryKey: ['rack-history', rackId],
    queryFn: ({ pageParam }) => api.rackHistory(rackId, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined,
    enabled: tab === 'history'
  })

  if (elevation.isPending) return <p className="empty" role="status">Loading rack…</p>
  if (elevation.isError) return <div className="empty" role="alert">{errorText(elevation.error)} <Link to="/infrastructure/racks">Back to racks</Link></div>
  const data = elevation.data
  const rack = data.rack
  const writable = perm.can('inventory.write', rack.site_id)
  const usable = writable && rack.status === 'active'
  const monitor = perm.can('monitoring.read', rack.site_id)
  const reserved = data.reservations.filter(r => r.status === 'active').length

  return <>
    <div className="page-header">
      <div>
        <h1>Rack {rack.code}</h1>
        <p><span>{rack.name} · Room {rack.room_code} · {rack.height_u} U</span>{rack.status === 'archived' && <Status tone="unknown">Archived</Status>}</p>
      </div>
      {writable && <div className="form-actions">
        <Button variant="outline" onClick={() => setEditing(true)}>Edit rack</Button>
        {usable && <Button onClick={() => setPlacing(true)}>Install device</Button>}
      </div>}
    </div>
    <RackMetrics data={data} allowed={monitor} />
    <Tabs value={tab} onValueChange={v => setParams(v === 'overview' ? {} : { tab: v }, { replace: true })}>
      <TabsList variant="line" className="tabs-line" aria-label="Rack sections">
        <TabsTrigger value="overview">Summary</TabsTrigger>
        <TabsTrigger value="reservations">Reservations{reserved > 0 && ` (${reserved})`}</TabsTrigger>
        <TabsTrigger value="history">Placement history</TabsTrigger>
        <TabsTrigger value="power">Power & energy</TabsTrigger>
      </TabsList>
      <TabsContent value="overview"><RackExplorer key={rack.id} data={data} canWrite={usable} /></TabsContent>
      <TabsContent value="reservations"><ReservationsPanel rackId={rack.id} items={data.reservations} canWrite={usable} onCreate={() => setReserving(true)} /></TabsContent>
      <TabsContent value="history"><Section title="Placement history" detail="Installations, moves, and releases involving this rack, newest first.">
        <HistoryTable query={history} label="Rack placement history" showDevice />
      </Section></TabsContent>
      <TabsContent value="power"><RackPowerTab rack={rack} allowed={monitor} /></TabsContent>
    </Tabs>
    {editing && <RackDialog rack={rack} onClose={() => setEditing(false)} />}
    {placing && <PlaceDeviceDialog rack={rack} onClose={() => setPlacing(false)} />}
    {reserving && <ReservationDialog rack={rack} onClose={() => setReserving(false)} />}
  </>
}
