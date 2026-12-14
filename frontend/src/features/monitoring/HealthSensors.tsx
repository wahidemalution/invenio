import { useState } from 'react'
import type { DeviceMonitoring } from '@/api/client'
import { SelectField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { MetricHistory } from '@/features/power/MetricHistory'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { formatReading, freshnessView, NONE, readingLabel, roleLabel } from './monitoring'

const kinds: { value: string; label: string; keys: string[] }[] = [
  { value: 'power', label: 'Arus dan daya', keys: ['current_a', 'power_consumed_w'] },
  { value: 'temperature', label: 'Suhu', keys: ['temperature_c'] },
  { value: 'fan', label: 'Kipas', keys: ['fan_rpm', 'fan_percent'] }
]
const order = kinds.flatMap(k => k.keys)
const rank = (key: string) => order.includes(key) ? order.indexOf(key) : order.length

function Readings({ readings }: { readings: DeviceMonitoring['readings'] }) {
  const tz = useDisplayTimezone()
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState('')
  const term = search.trim().toLowerCase()
  const keys = kinds.find(k => k.value === kind)?.keys
  // Measured current first; within a kind the BMC's own order.
  const rows = readings.toSorted((a, b) => rank(a.key) - rank(b.key))
    .filter(r => (!keys || keys.includes(r.key)) && [readingLabel[r.key] ?? r.key, r.scope, r.role ? roleLabel[r.role] : ''].join(' ').toLowerCase().includes(term))
  return <Section title="Pembacaan sensor" detail="Nilai yang tidak dilaporkan BMC ditampilkan sebagai —, bukan 0.">
    {readings.length === 0 ? <p className="empty">Belum ada pembacaan sensor.</p> : <>
      <form className="rack-tools panel-tools" role="search" aria-label="Saring sensor" onSubmit={e => e.preventDefault()}>
        <Field label="Cari sensor" type="search" placeholder="Nama, lokasi, atau peran" value={search} maxLength={100} onChange={e => setSearch(e.target.value)} />
        <SelectField label="Jenis" value={kind} onChange={e => setKind(e.target.value)} placeholder="Semua jenis"
          options={kinds.filter(k => readings.some(r => k.keys.includes(r.key))).map(({ value, label }) => ({ value, label }))} />
      </form>
      <div className="table-scroll"><Table aria-label="Pembacaan sensor" className="dense">
        <TableHeader><TableRow><TableHead>Sensor</TableHead><TableHead>Peran</TableHead><TableHead>Nilai</TableHead><TableHead>Kualitas</TableHead><TableHead>Diamati</TableHead><TableHead>Kesegaran</TableHead></TableRow></TableHeader>
        <TableBody>{rows.map(r => {
          const fr = freshnessView(r.freshness)
          return <TableRow key={r.key + '/' + r.scope}>
            <TableCell>{readingLabel[r.key] ?? r.key}{r.scope && <> · <span className="mono">{r.scope}</span></>}</TableCell>
            <TableCell>{r.role ? roleLabel[r.role] : NONE}</TableCell>
            <TableCell className="mono">{formatReading(r.value, r.unit)}</TableCell>
            <TableCell>{r.quality === 'ok' ? 'Valid' : <Status tone="warning">Tidak valid</Status>}</TableCell>
            <TableCell>{formatTime(r.sample_at, tz)}</TableCell>
            <TableCell><Status tone={fr.tone}>{fr.label}</Status></TableCell>
          </TableRow>
        })}</TableBody>
      </Table></div>
      {rows.length === 0 && <p className="empty">Tidak ada sensor yang cocok dengan pencarian atau jenis ini.</p>}
      <p className="rack-foot">{rows.length} dari {readings.length} sensor ditampilkan</p>
    </>}
  </Section>
}

export function HealthSensors({ deviceId, readings }: { deviceId: string; readings: DeviceMonitoring['readings'] }) {
  return <>
    <MetricHistory deviceId={deviceId} title="Tren daya dan suhu" prefer="current_a" />
    <Readings readings={readings} />
  </>
}
