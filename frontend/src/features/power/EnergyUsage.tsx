import { useState } from 'react'
import { Link } from 'react-router'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { Download } from 'lucide-react'
import { api, type EnergyFilters, type EnergyRow } from '@/api/client'
import { Field } from '@/components/form/Field'
import { SelectField } from '@/components/form/Controls'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { fetchAll, QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { dayText, finishedAverage, groupName, groups, kwhText, percentText, periods, periodText, placeText, total, totalsByGroup, totalsByPeriod, type EnergyGroup, type EnergyPeriod } from './energy'
import { EnergyChart, FULL_COVERAGE } from './EnergyChart'
import { wattsText } from './power'

const PAGE = 100

function Name({ row, group, inventory }: { row: Pick<EnergyRow, 'id' | 'name'>; group: EnergyGroup; inventory: boolean }) {
  const to = !inventory || row.id === null ? null : group === 'rack' ? `/infrastructure/racks/${row.id}` : group === 'device' ? `/infrastructure/devices/${row.id}` : null
  return to ? <Link className="device-link" to={to}>{groupName(row)}</Link> : <strong>{groupName(row)}</strong>
}

/** Recorded energy with chart, totals, detail per period and the Excel file. With rack set it covers that rack only. */
export function EnergyUsage({ rack }: { rack?: { id: string; site_id: string } }) {
  const tz = useDisplayTimezone()
  const perm = usePermission()
  const inventory = perm.can('inventory.read')
  const sites = useSites()
  const [group, setGroup] = useState<EnergyGroup>('rack')
  const [period, setPeriod] = useState<EnergyPeriod>('day')
  const [site, setSite] = useState('')
  const [rackId, setRackId] = useState('')
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const [shown, setShown] = useState(PAGE)
  const racks = useQuery({ queryKey: ['racks', 'energy', site], queryFn: () => fetchAll(c => api.racks({ site_id: site || undefined, include_archived: true }, c)), enabled: inventory && !rack })
  const filters: EnergyFilters = { group, period, from: from || undefined, to: to || undefined, site_id: site || undefined, rack_id: rack?.id ?? (rackId || undefined) }
  const badRange = from !== '' && to !== '' && to < from
  const q = useQuery({ queryKey: ['energy', filters], queryFn: () => api.energyReport(filters), enabled: !badRange, placeholderData: keepPreviousData, refetchInterval: 300_000 })
  const siteOptions = (sites.data ?? []).filter(s => perm.can('monitoring.read', s.id)).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))
  const data = q.data
  const rows = data?.rows ?? []
  const sum = total(rows)
  const byPeriod = totalsByPeriod(rows)
  const byGroup = totalsByGroup(rows)
  const read = byPeriod.filter(p => p.kwh !== null)
  const top = read.reduce<typeof read[number] | undefined>((a, b) => !a || (b.kwh ?? 0) > (a.kwh ?? 0) ? b : a, undefined)
  const noun = periods.find(p => p.value === data?.period)?.noun ?? ''
  const head = groups.find(g => g.value === data?.group)?.head ?? ''
  const change = (fn: () => void) => { fn(); setShown(PAGE) }
  // Newest period first; within a period the server's order (site, name).
  const detail = rows.toSorted((a, b) => b.period_start.localeCompare(a.period_start))

  return <div className="stack">
    <div className="metric-controls energy-controls">
      <Tabs value={period} onValueChange={v => change(() => { setPeriod(v as EnergyPeriod); setFrom(''); setTo('') })}>
        <TabsList aria-label="Periode laporan">{periods.map(p => <TabsTrigger key={p.value} value={p.value}>{p.label}</TabsTrigger>)}</TabsList>
      </Tabs>
      {data && rows.length > 0 && !badRange && !q.isError && !q.isPlaceholderData && <Button variant="outline" asChild><a href={api.energyReportFile(filters)} download><Download />Unduh Excel</a></Button>}
    </div>
    <div className="filter-bar filter-bar-plain energy-filters">
      <SelectField label="Kelompok" value={group} onChange={e => change(() => { const g = e.target.value as EnergyGroup; setGroup(g); if (g === 'site') setRackId('') })}
        options={rack ? [{ value: 'rack', label: 'Seluruh rack' }, { value: 'device', label: 'Per server' }] : groups} />
      {!rack && siteOptions.length > 1 && <SelectField label="Site" value={site} onChange={e => change(() => { setSite(e.target.value); setRackId('') })} options={siteOptions} placeholder="Semua site" />}
      {!rack && inventory && <SelectField label="Rack" value={rackId} onChange={e => change(() => { setRackId(e.target.value); if (e.target.value && group === 'site') setGroup('rack') })} placeholder="Semua rack"
        options={(racks.data ?? []).map(r => ({ value: r.id, label: `${r.code} · ${r.room_code} · ${r.name}` }))} />}
      <Field label="Dari" type="date" value={from || (data?.from ?? '')} onChange={e => change(() => setFrom(e.target.value))} />
      <Field label="Sampai" type="date" value={to || (data?.to ?? '')} onChange={e => change(() => setTo(e.target.value))} error={badRange ? 'Tanggal akhir sebelum tanggal awal.' : undefined} />
    </div>
    <QueryState query={q} what="catatan energi" isEmpty={rows.length === 0}
      emptyText="Belum ada catatan energi pada rentang ini. Catatan dimulai sejak server masuk inventaris dan diperbarui setiap 5 menit.">
      {data && <div className={q.isPlaceholderData ? 'stack metric-stale' : 'stack'}>
        <Section title="Pemakaian energi" detail={`${dayText(data.from)} sampai ${dayText(data.to)}`}>
          <div className="section-body">
            <dl className="metric-summary energy-summary">
              <div><dt>Total terbaca</dt><dd>{kwhText(sum.kwh)}</dd></div>
              <div><dt>Cakupan waktu</dt><dd>{percentText(sum.coverage)}</dd></div>
              <div><dt>Rata-rata per {noun}</dt><dd>{kwhText(finishedAverage(byPeriod))}<small className="block muted">Hanya {noun} yang sudah selesai</small></dd></div>
              <div><dt>Tertinggi</dt><dd>{kwhText(top?.kwh ?? null)}{top && <small className="block muted">{periodText(data.period, top)}</small>}</dd></div>
            </dl>
            {read.length > 0 && <EnergyChart data={byPeriod} period={data.period} />}
            {byPeriod.some(p => p.kwh !== null && p.coverage < FULL_COVERAGE) && <p className="field-hint">Batang bergaris: server terbaca kurang dari 95% waktu, jadi pemakaian sebenarnya lebih tinggi.</p>}
            <p className="field-hint">Perkiraan dari pembacaan BMC server. Bukan angka meteran listrik; switch, storage, PDU, dan pendingin tidak termasuk.</p>
          </div>
        </Section>
        {byGroup.length > 1 && <Section title={`Total per ${head.toLowerCase()}`} detail="Seluruh rentang, pemakaian tertinggi di atas.">
          <div className="table-scroll"><Table aria-label={`Total per ${head.toLowerCase()}`}>
            <TableHeader><TableRow><TableHead>{head}</TableHead><TableHead>Lokasi</TableHead><TableHead>Energi</TableHead><TableHead>Puncak</TableHead><TableHead>Cakupan</TableHead></TableRow></TableHeader>
            <TableBody>{byGroup.slice(0, PAGE).map(g => <TableRow key={g.id ?? g.site_id}>
              <TableCell><Name row={g} group={data.group} inventory={inventory} /></TableCell><TableCell className="mono">{placeText(g)}</TableCell>
              <TableCell className="mono">{kwhText(g.kwh)}</TableCell><TableCell className="mono">{wattsText(g.peak_w)}</TableCell><TableCell className="mono">{percentText(g.coverage)}</TableCell>
            </TableRow>)}</TableBody>
          </Table></div>
          {byGroup.length > PAGE && <p className="field-hint section-body">Menampilkan {PAGE} dari {byGroup.length}. Semua baris ada di file Excel.</p>}
        </Section>}
        <Section title="Rincian" detail={`Satu baris per ${head.toLowerCase()} per ${noun}, terbaru di atas.`}>
          <div className="table-scroll"><Table aria-label="Rincian energi">
            <TableHeader><TableRow><TableHead>Periode</TableHead><TableHead>{head}</TableHead><TableHead>Energi</TableHead><TableHead>Puncak</TableHead><TableHead>Server terbaca</TableHead><TableHead>Cakupan</TableHead></TableRow></TableHeader>
            <TableBody>{detail.slice(0, shown).map(r => <TableRow key={`${r.period_start}/${r.id ?? r.site_id}`}>
              <TableCell>{periodText(data.period, r)}{r.in_progress && ' '}{r.in_progress && <Status tone="unknown">Berjalan</Status>}</TableCell>
              <TableCell><Name row={r} group={data.group} inventory={inventory} /><small className="block muted mono">{placeText(r)}</small></TableCell>
              <TableCell className="mono">{kwhText(r.kwh)}</TableCell>
              <TableCell className="mono">{wattsText(r.peak_w)}{r.peak_at && <small className="block muted">{formatTime(r.peak_at, tz)}</small>}</TableCell>
              <TableCell className="mono">{r.servers_read} dari {r.servers}</TableCell>
              <TableCell className="mono">{percentText(r.coverage)}</TableCell>
            </TableRow>)}</TableBody>
          </Table></div>
          {detail.length > shown && <div className="form-actions section-body"><Button variant="outline" onClick={() => setShown(n => n + PAGE)}>Tampilkan {Math.min(PAGE, detail.length - shown)} baris berikutnya</Button></div>}
        </Section>
      </div>}
    </QueryState>
  </div>
}
