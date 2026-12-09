import { useEffect, useRef, useState } from 'react'
import { ArrowRight, ChevronRight, Radio, Server, Bell, PanelsTopLeft, Zap } from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { cn } from '@/lib/utils'
import { healthInfo, number, sites } from './data'
import { setupChart } from './power-chart'

const siteCode = id => sites.find(site => site.id === id)?.code

export function Status({ children, tone }) {
  return <Badge variant="outline" className={cn('status', tone && 'status-' + tone)}>
    <span className="status-dot" aria-hidden="true" />{children}
  </Badge>
}

export function Section({ title, detail, to, action, headerAction, children, className }) {
  return <Card className={cn('section', className)}>
    <CardHeader className="section-head">
      <div>
        <CardTitle><h2>{title}</h2></CardTitle>
        {detail && <p>{detail}</p>}
      </div>
      {headerAction}
      {to && <Button variant="ghost" size="sm" className="section-link" asChild>
        <a href={to}>{action}<ArrowRight /></a>
      </Button>}
    </CardHeader>
    {children}
  </Card>
}

export function DataTable({ headers, rows, label, empty = 'Tidak ada data demo untuk site ini.' }) {
  if (!rows.length) return <div className="empty">{empty}</div>
  return <Table aria-label={label}>
    <TableHeader><TableRow>{headers.map(header => <TableHead key={header} scope="col">{header}</TableHead>)}</TableRow></TableHeader>
    <TableBody>{rows.map((row, index) =>
      <TableRow key={index}>{row.map((value, column) => <TableCell key={column}>{value}</TableCell>)}</TableRow>)}</TableBody>
  </Table>
}

export function AlertTable({ items, onAlert }) {
  return <DataTable label="Daftar alert" headers={['Alert', 'Severitas', 'Site', 'Waktu', '']} rows={items.map(([id, level, title, device, site, time]) => [
    <div><button className="text-link row-title" onClick={() => onAlert(id)}>{title}</button>
      <span className="row-note mono">{device}</span><span className="row-note mobile-alert-meta">{siteCode(site)} · {time} WIB</span></div>,
    <Status tone={level === 'Kritis' ? 'critical' : 'warning'}>{level}</Status>,
    <span className="mono">{siteCode(site)}</span>,
    <span className="mono text-muted-foreground">{time} WIB</span>,
    <Button variant="ghost" size="icon-sm" aria-label={'Detail ' + title} onClick={() => onAlert(id)}><ChevronRight /></Button>
  ])} />
}

export function HealthPanel({ selected, showLink = true }) {
  const totals = healthInfo.map((_, index) => selected.reduce((count, site) => count + site.health[index], 0))
  const total = totals.reduce((a, b) => a + b, 0)
  const tones = ['healthy', 'warning', 'critical', 'unknown']
  return <Section title="Kesehatan perangkat" to={showLink ? '/monitoring/health' : undefined} action="Detail">
    <CardContent className="health-content">
      <div className="health-meter" aria-hidden="true">{totals.map((value, index) =>
        <span key={tones[index]} className={tones[index]} style={{ flexGrow: value }} />)}</div>
      <ul className="health-rows">{healthInfo.map(([label], index) =>
        <li key={label}><span><i className={tones[index]} />{label}</span><strong>{totals[index]}</strong></li>)}</ul>
      <p className="health-note">{total} perangkat dalam cakupan</p>
    </CardContent>
  </Section>
}

export function RackPanel({ items, onRack, siteOptions = sites }) {
  return <Section title="Kapasitas rack" to="/infrastructure/racks" action="Semua rack">
    <CardContent className="rack-content">
      {items.slice(0, 3).map(([id, site, room, used, capacity = 42, name = id]) => <button className="rack-row" key={id} onClick={() => onRack(id)}>
        <span className="rack-name"><strong className="mono">{name}</strong><small>{siteOptions.find(item => item.id === site)?.name} · {room}</small></span>
        <span className="rack-usage"><span className="mono">{used} / {capacity} U</span><span className="rack-meter" aria-hidden="true">
          <i className={used / capacity >= 0.9 ? 'warning' : ''} style={{ width: used / capacity * 100 + '%' }} />
        </span></span>
      </button>)}
    </CardContent>
  </Section>
}

export function PowerPanel({ sum, theme }) {
  const [range, setRange] = useState('24j')
  const [announcement, announce] = useState('')
  const canvas = useRef(null)
  const tooltip = useRef(null)
  const power = sum('power')
  useEffect(() => setupChart(canvas.current, tooltip.current, range, power, announce), [range, power, theme])
  return <Section title="Daya server" detail="Riwayat pembacaan Redfish" className="power-section">
    <CardContent className="power-content">
      <div className="power-toolbar">
        <div><strong>{number(power, 2)} <small>kW</small></strong><span>Pembacaan terakhir</span></div>
        <Tabs value={range} onValueChange={setRange}>
          <TabsList aria-label="Rentang grafik">{[['1j','1 jam'],['6j','6 jam'],['24j','24 jam'],['7h','7 hari'],['30h','30 hari']].map(([id, label]) =>
            <TabsTrigger value={id} key={id}>{label}</TabsTrigger>)}</TabsList>
        </Tabs>
      </div>
      <div className="chart">
        <canvas ref={canvas} id="power-chart" tabIndex={0} role="img" aria-label={'Grafik daya server demo, pembacaan terakhir ' + number(power, 2) + ' kilowatt. Gunakan tombol panah untuk melihat sampel.'} />
        <div ref={tooltip} className="chart-tooltip" hidden aria-hidden="true" />
      </div>
      <p className="chart-coverage"><Radio />{sum('fresh')} dari {sum('servers')} server melapor · {Math.round(sum('fresh') / sum('servers') * 100)}% cakupan</p>
      <span className="sr-only" role="status">{announcement}</span>
    </CardContent>
  </Section>
}

export function ActivityPanel({ items }) {
  return <Section title="Aktivitas terbaru" to="/monitoring/events" action="Event log">
    <DataTable label="Aktivitas terbaru" headers={['Aktivitas', 'Waktu']} rows={items.map(([, , title, detail, time]) =>
      [<div><strong>{title}</strong><span className="row-note">{detail}</span></div>, <span className="mono text-muted-foreground">{time} WIB</span>])} />
  </Section>
}

export function IpamPanel({ selected, showLink = true }) {
  return <Section title="Utilisasi IPAM" detail="Alokasi IPv4 pada prefix utama" to={showLink ? '/ipam/prefixes' : undefined} action="Lihat prefix">
    <DataTable label="Alokasi prefix" headers={['Prefix', 'Site', 'Terpakai']} rows={selected.map(site => {
      const index = sites.indexOf(site)
      const used = [164, 123, 87][index]
      return [<span className="mono">10.{10 + index}.0.0/24</span>, <span className="mono">{site.code}</span>, `${used} / 254 · ${Math.round(used / 254 * 100)}%`]
    })} />
  </Section>
}

export function Overview({ siteOptions, selected, sum, alertItems, rackItems, eventItems, onAlert, onRack, theme }) {
  const critical = alertItems.filter(item => item[1] === 'Kritis').length
  const capacity = sum('racks') * 42
  const stats = [
    ['Perangkat', number(sum('devices')), '', `${sum('servers')} server · ${selected.length} site`, Server, '/infrastructure/devices'],
    ['Alert aktif', number(alertItems.length), '', `${critical} kritis · ${alertItems.length - critical} peringatan`, Bell, '/monitoring/alerts'],
    ['Okupansi rack', number(Math.round(sum('used') / capacity * 100)), '%', `${sum('used')} / ${capacity} U · ${sum('racks')} rack`, PanelsTopLeft, '/infrastructure/racks'],
    ['Daya terpantau', number(sum('power'), 2), 'kW', `${sum('fresh')} / ${sum('servers')} server`, Zap, '/monitoring/power']
  ]
  return <>
    <Card className="stats" aria-label="Ringkasan metrik">
      {stats.map(([label, value, unit, foot, Icon, to]) => <a key={label} className="stat" href={to}>
        <span className="stat-label"><Icon />{label}</span>
        <strong>{value}{unit && <small>{unit}</small>}</strong>
        <span className="stat-foot">{foot}</span>
      </a>)}
    </Card>
    <div className="dashboard-grid">
      <div className="dashboard-stack">
        <Section title="Alert aktif" detail="Insiden terbuka dan yang sudah diakui" to="/monitoring/alerts" action="Semua alert">
          <AlertTable items={alertItems.slice(0, 5)} onAlert={onAlert} />
        </Section>
        <PowerPanel sum={sum} theme={theme} />
      </div>
      <div className="dashboard-stack">
        <HealthPanel selected={selected} />
        <RackPanel items={rackItems} onRack={onRack} siteOptions={siteOptions} />
        <IpamPanel selected={selected} />
      </div>
    </div>
    <ActivityPanel items={eventItems} />
  </>
}
