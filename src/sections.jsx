import { sites } from './data'
import { ActivityPanel, AlertTable, DataTable, HealthPanel, IpamPanel, PowerPanel, Section, Status } from './dashboard'

const mono = value => <span className="mono">{value}</span>

export function WorkspaceSection({ path, page, selected, sum, alertItems, eventItems, onAlert, theme }) {
  if (path === '/monitoring/alerts') return <Section title="Antrean alert"><AlertTable items={alertItems} onAlert={onAlert} /></Section>
  if (path === '/monitoring/power') return <PowerPanel sum={sum} theme={theme} />
  if (path === '/monitoring/health') return <div className="dashboard-grid health-detail">
    <HealthPanel selected={selected} showLink={false} />
    <Section title="Alert perangkat"><AlertTable items={alertItems.slice(0, 3)} onAlert={onAlert} /></Section>
  </div>
  if (path === '/ipam/prefixes') return <IpamPanel selected={selected} showLink={false} />
  if (path === '/monitoring/events') return <ActivityPanel items={eventItems} />
  const demoSelected = selected.filter(item => sites.some(site => site.id === item.id))
  const entries = {
    '/infrastructure/connections': [['Kabel','Site','Endpoint A','Endpoint B','Status'],
      demoSelected.map(site => [`CBL-${site.code}`, site.code, `${site.id}-srv-009 / eth0`, `${site.id}-sw-001 / port 01`, <Status tone="healthy">Terpasang</Status>])],
    '/ipam/addresses': [['Alamat','Site','Perangkat','Antarmuka','Status'],
      demoSelected.map(site => [mono(`192.0.2.${10 + sites.findIndex(item => item.id === site.id)}`), site.code, `${site.id}-srv-009`, 'eth0', <Status>Dialokasikan</Status>])],
    '/ipam/vlans': [['VLAN','Nama','VRF','Site'], demoSelected.map(site => [100 + sites.findIndex(item => item.id === site.id), 'Management', 'MGMT', site.code])],
    '/operations/power-actions': [['Referensi','Perangkat','Site','Tindakan','Status'],
      selected.some(site => site.id === 'sby') ? [['OP-2041', 'sby-srv-009', 'SBY-01', 'Restart graceful', <Status tone="healthy">Terverifikasi</Status>]] : []],
    '/operations/maintenance': [['Referensi','Site','Pekerjaan','Jadwal','Status'],
      selected.some(site => site.id === 'btm') ? [['CHG-0042', 'BTM-01', 'Servis switch akses', '12 Des 2026, 23.00 WIB', <Status>Dijadwalkan</Status>]] : []],
    '/settings/collectors': [['Collector','Cakupan','Status','Interval','Heartbeat terakhir'],
      [['collector-demo-01', demoSelected.map(site => site.code).join(', '), <Status tone="healthy">Terhubung</Status>, '60 detik', '09.42 WIB']]]
  }
  const [headers, rows] = entries[path]
  return <Section title={page}><DataTable headers={headers} rows={rows} label={page} /></Section>
}
