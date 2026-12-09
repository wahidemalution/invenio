import { useEffect, useLayoutEffect, useState } from 'react'
import { createRoot } from 'react-dom/client'
import {
  ArrowRight, Bell, Box, Building2, Cable, ChevronDown, ChevronRight, HeartPulse, Layers3,
  LayoutDashboard, LogOut, MapPin, Menu, Moon, Network, PanelsTopLeft, Power, RefreshCw,
  ScrollText, Search, Server, Settings, Sun, Waypoints, Wrench, Zap
} from 'lucide-react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { AlertTable, DataTable, Overview, Status } from './dashboard'
import { WorkspaceSection } from './sections'
import { activity, alerts, nav, pages, sites as demoSites } from './data'
import { DeviceDetail } from './device-detail'
import { RackDetail } from './rack-detail'
import { rackLocation, rackReturnLocation, racksPath, rackSide } from './racks'
import { devicesPath, devicePath } from './devices'
import { inventoryView, readInventory, writeInventory } from './inventory'
import { InventoryPanel, isInventoryPage } from './inventory-panel'
import mark from './mark.svg'
import './styles.css'

const icons = {
  bell: Bell, box: Box, 'building-2': Building2, cable: Cable, 'heart-pulse': HeartPulse, 'layers-3': Layers3,
  'layout-dashboard': LayoutDashboard, network: Network, 'panels-top-left': PanelsTopLeft,
  power: Power, 'scroll-text': ScrollText, server: Server, settings: Settings, waypoints: Waypoints, wrench: Wrench, zap: Zap
}
const path = location.pathname.replace(/\/$/, '') || '/overview'
const isLogin = path === '/login'
const deviceId = path.startsWith(devicesPath + '/') ? path.slice(devicesPath.length + 1) :
  path === devicesPath ? new URLSearchParams(location.search).get('device') : null
const page = pages.find(([, to]) => to === path)
const initialFilter = sessionStorage.getItem('site')
const linkParams = new URLSearchParams(location.hash.slice(1))
function readRackOverlay(params, racks) {
  const id = params.get('rack')
  if (![racksPath, '/overview'].includes(path) || !racks.some(rack => rack[0] === id)) return null
  return { kind: 'rack', id, side: rackSide(params.get('side')), returnDevice: params.get('device') }
}
const linkedAlert = alerts.find(([id]) => id === linkParams.get('alert'))


function Brand({ to = '/overview' }) {
  return <a className="brand" href={to}><img src={mark} alt="" /><span>Invenio<small>DCIM For Good People</small></span></a>
}

function SidebarLinks() {
  return <nav aria-label="Navigasi utama" className="nav">
    {nav.map(([group, items]) => <section className="nav-group" key={group}>
      {group !== 'Workspace' && <h2>{group}</h2>}
      {items.map(([label, to, symbol]) => {
        const Icon = icons[symbol]
        return <Button asChild variant="ghost" key={to} className="nav-item">
          <a href={to} aria-current={path === to ? 'page' : deviceId && to === devicesPath ? 'location' : undefined}><Icon />{label}</a>
        </Button>
      })}
    </section>)}
  </nav>
}

function SidebarAccount() {
  const [open, setOpen] = useState(false)
  return <div className="sidebar-account">
    <Button variant="ghost" className="account" aria-expanded={open} onClick={() => setOpen(!open)}>
      <span className="avatar">NO</span><span><strong>Operator Demo</strong><small>NOC Operator</small></span><ChevronDown />
    </Button>
    {open && <Button variant="outline" asChild className="account-link"><a href="/login"><LogOut />Halaman login</a></Button>}
  </div>
}

function SiteSelect({ sites, scope, onSelect }) {
  return <Select value={scope} onValueChange={onSelect}>
    <SelectTrigger aria-label="Filter site" className="site-select"><MapPin /><SelectValue /></SelectTrigger>
    <SelectContent><SelectItem value="all">Semua site</SelectItem>
      {sites.map(site => <SelectItem key={site.id} value={site.id}>{site.name}</SelectItem>)}
    </SelectContent>
  </Select>
}

function SearchContent({ scope, view }) {
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  const inScope = id => scope === 'all' || scope === id
  const matches = [
    ...pages.map(([label, to]) => [label, to, 'Menu']),
    ...view.racks.filter(([, site]) => inScope(site)).map(([id, , , , , name]) => [name, rackLocation(id), 'Rack']),
    ...view.devices.filter(item => inScope(item.site.id)).map(item => [item.name, devicePath(item.id), 'Perangkat'])
  ].filter(([label, to]) => label.toLowerCase().includes(needle) || to.includes(needle)).slice(0, 8)
  return <><Input type="search" value={query} onChange={event => setQuery(event.target.value)} placeholder="Menu, rack, atau perangkat…" aria-label="Cari menu, rack, atau perangkat" autoFocus />
    <ul className="search-results">{matches.map(([label, to, type]) =>
      <li key={to}><a href={to}><span>{label}</span><small>{type}</small></a></li>)}</ul>
    {!matches.length && <p className="empty">Hasil pencarian tidak ditemukan.</p>}
  </>
}

function Overlay({ overlay, close, setOverlay, scope, alertItems, view, sites }) {
  if (!overlay) return null
  const { kind, id } = overlay
  let title, description, content
  if (kind === 'navigation') {
    title = 'Navigasi'
    content = <div className="mobile-nav"><SidebarLinks /><SidebarAccount /></div>
  } else if (kind === 'search') {
    title = 'Cari di workspace'
    content = <SearchContent scope={scope} view={view} />
  } else if (kind === 'notifications') {
    title = 'Notifikasi'
    content = <AlertTable items={alertItems.slice(0, 3)} onAlert={alertId => setOverlay({ kind:'alert', id:alertId })} />
  } else if (kind === 'alert') {
    const [, level, label, device, site, time, state, source] = alerts.find(alert => alert[0] === id)
    title = label
    description = 'Detail insiden Redfish'
    content = <><div className="alert-status"><Status tone={level === 'Kritis' ? 'critical' : 'warning'}>{level}</Status><Badge variant="outline">{state}</Badge></div>
      <DataTable headers={['Atribut','Nilai']} rows={[[ 'Perangkat', <a className="text-link device-link mono" href={devicePath(device)}>{device}</a>],
      ['Site',(sites.find(item => item.id === site) ?? demoSites.find(item => item.id === site)).code], ['Sumber',source], ['Diamati pada',`9 Des 2026 · ${time} WIB`]]} /></>
  } else if (kind === 'rack') {
    const rack = view.racks.find(item => item[0] === id)
    if (!rack) return null
    title = rack[5]
    description = sites.find(site => site.id === rack[1]).name + ' · ' + rack[2] + ' · Data demo'
    content = <RackDetail key={id + overlay.side} rack={rack} initialSide={overlay.side} returnDevice={overlay.returnDevice} />
  } else {
    title = 'Masuk dengan Google'
    description = 'Google OAuth belum terhubung pada mockup ini.'
    content = <Button asChild><a href="/overview">Buka dashboard demo<ArrowRight /></a></Button>
  }
  return <Dialog open onOpenChange={open => { if (!open) close() }}>
    <DialogContent className={'overlay overlay-' + kind} {...(!description && { 'aria-describedby': undefined })}>
      <DialogHeader><DialogTitle>{title}</DialogTitle>{description && <DialogDescription>{description}</DialogDescription>}</DialogHeader>
      {content}
    </DialogContent>
  </Dialog>
}

function GoogleIcon() {
  return <svg viewBox="0 0 48 48" aria-hidden="true">
    <path fill="#4285f4" d="M43.6 24.5c0-1.4-.1-2.8-.4-4.1H24v7.8h11a9.4 9.4 0 0 1-4.1 6.1v5.1h6.6c3.9-3.6 6.1-8.8 6.1-14.9z" />
    <path fill="#34a853" d="M24 44c5.5 0 10.1-1.8 13.5-4.9l-6.6-5.1c-1.8 1.2-4.2 2-6.9 2-5.3 0-9.9-3.6-11.5-8.5H5.7v5.2A20.4 20.4 0 0 0 24 44z" />
    <path fill="#fbbc05" d="M12.5 27.5a12.2 12.2 0 0 1 0-7V15.3H5.7a20.2 20.2 0 0 0 0 17.4z" />
    <path fill="#ea4335" d="M24 12c3 0 5.6 1 7.7 3l5.8-5.8A19.4 19.4 0 0 0 24 4C16 4 9 8.6 5.7 15.3l6.8 5.2C14.1 15.6 18.7 12 24 12z" />
  </svg>
}

function Login({ onGoogle }) {
  return <main className="login">
    <div className="login-box">
      <Brand to="/login" />
      <Card className="login-card">
        <CardContent>
          <h1>Masuk ke workspace</h1>
          <p>Gunakan akun Google organisasi Anda.</p>
          <Button variant="outline" className="google-button" onClick={onGoogle}><GoogleIcon />Lanjutkan dengan Google</Button>
        </CardContent>
      </Card>
      <Button asChild variant="link" className="demo-link"><a href="/overview">Buka dashboard demo<ArrowRight /></a></Button>
    </div>
  </main>
}

function App() {
  const [data, setData] = useState(readInventory)
  const view = inventoryView(data)
  const { sites } = data
  const device = view.devices.find(item => item.id === deviceId)
  const returnToRack = device && rackReturnLocation(location.search, device.id, view.racks)
  const [siteFilter, setScope] = useState(initialFilter)
  const scope = sites.some(site => site.id === siteFilter) ? siteFilter : 'all'
  useEffect(() => {
    document.title = (isLogin ? 'Masuk' : device?.name ?? page?.[0] ?? 'Halaman tidak tersedia') + ' · Invenio - DCIM For Good People'
  }, [device?.name])
  const [theme, setTheme] = useState(sessionStorage.getItem('theme') === 'dark' ? 'dark' : 'light')
  const [overlay, setOverlay] = useState(() => readRackOverlay(linkParams, view.racks) ??
    (path === devicesPath && linkedAlert ? { kind: 'alert', id: linkedAlert[0] } : null))
  const [notice, setNotice] = useState('')
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    sessionStorage.setItem('theme', theme)
  }, [theme])
  useEffect(() => {
    if (isLogin) return
    const listen = event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setOverlay({ kind: 'search' })
      }
    }
    document.addEventListener('keydown', listen)
    return () => document.removeEventListener('keydown', listen)
  }, [])
  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(() => setNotice(''), 2500)
    return () => clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    const followDetail = () => {
      const params = new URLSearchParams(location.hash.slice(1))
      const rack = readRackOverlay(params, view.racks)
      const alert = params.get('alert')
      if (rack) setOverlay(rack)
      else if ([racksPath, '/overview'].includes(path)) setOverlay(current => current?.kind === 'rack' ? null : current)
      if (path === '/infrastructure/devices' && alerts.some(([id]) => id === alert)) setOverlay({kind:'alert', id:alert})
    }
    window.addEventListener('hashchange', followDetail)
    return () => window.removeEventListener('hashchange', followDetail)
  }, [data])

  const inScope = id => scope === 'all' || scope === id
  const selected = sites.filter(site => inScope(site.id))
  const sum = key => selected.reduce((total, site) => total + site[key], 0)
  const alertItems = alerts.filter(alert => inScope(alert[4]))
  const rackItems = view.racks.filter(rack => inScope(rack[1])).sort((a, b) => b[3] - a[3])
  const eventItems = activity.filter(event => inScope(event[5]))
  const pageProps = { siteOptions: sites, selected, sum, alertItems, rackItems, eventItems, theme,
    onAlert: id => setOverlay({kind:'alert', id}), onRack: id => {
      history.replaceState(null, '', rackLocation(id, 'front', path))
      setOverlay({kind:'rack', id, side:'front'})
    } }
  const overview = path === '/overview'

  function save(next, message) {
    try {
      writeInventory(next)
    } catch {
      return 'Inventaris tidak dapat disimpan. Periksa penyimpanan browser.'
    }
    setData(next)
    setNotice(message)
    return ''
  }

  const closeOverlay = () => {
    if (location.hash.startsWith('#rack=') || location.hash.startsWith('#alert=')) {
      history.replaceState(null, '', location.pathname + location.search)
    }
    setOverlay(null)
  }

  return <>
    {isLogin ? <Login onGoogle={() => setOverlay({ kind: 'google' })} /> : <>
      <a href="#main" className="skip">Langsung ke konten</a>
      <div className="workspace">
        <aside className="sidebar">
          <div className="sidebar-brand"><Brand /></div>
          <SidebarLinks />
          <SidebarAccount />
        </aside>
        <div className="workspace-body">
          <header className="topbar">
            <div className="breadcrumbs">
              <Button variant="ghost" size="icon-sm" className="mobile-menu" aria-label="Buka navigasi" onClick={() => setOverlay({kind:'navigation'})}><Menu /></Button>
              <span>Workspace</span><ChevronRight />{device && <><a className="text-link" href={devicesPath}>Perangkat</a><ChevronRight /></>}<strong>{device?.name ?? page?.[0] ?? 'Halaman tidak tersedia'}</strong>
            </div>
            <div className="top-actions">
              <Button variant="outline" className="search-button" aria-label="Cari menu, rack, atau perangkat" onClick={() => setOverlay({kind:'search'})}>
                <Search /><span>Cari di workspace</span><kbd>Ctrl K</kbd>
              </Button>
              <Button variant="ghost" size="icon-sm" aria-label="Ganti tema" onClick={() => setTheme(theme === 'light' ? 'dark' : 'light')}>{theme === 'dark' ? <Sun /> : <Moon />}</Button>
              <Button variant="ghost" size="icon-sm" aria-label="Notifikasi" onClick={() => setOverlay({kind:'notifications'})}><Bell /></Button>
            </div>
          </header>
          <main id="main" tabIndex={-1}>
            <div className="page-header">
              <div>
                <h1>{overview ? 'Ikhtisar infrastruktur' : device?.name ?? page?.[0] ?? 'Halaman tidak tersedia'}</h1>
                <p><Badge variant="secondary">Data demo</Badge><span>{device ? device.model : isInventoryPage(path) ? 'Inventaris tersimpan di browser ini' : 'Snapshot 9 Des 2026, 09.42 WIB'}</span></p>
              </div>
              <div className="filters">
                <div hidden={!!device}><SiteSelect sites={sites} scope={scope} onSelect={value => { sessionStorage.setItem('site', value); setScope(value) }} /></div>
                {overview && <Button variant="outline" size="icon" aria-label="Muat ulang snapshot" title="Muat ulang snapshot" onClick={() => setNotice('Snapshot demo dimuat ulang.')}><RefreshCw /></Button>}
              </div>
            </div>
            {deviceId && !device ? <p>Perangkat tidak ditemukan di inventaris browser ini.</p> :
              device ? <DeviceDetail device={device} returnToRack={returnToRack} /> : overview ? <Overview {...pageProps} /> :
              isInventoryPage(path) ? <InventoryPanel {...{ path, data, view, scope, save }} onRack={pageProps.onRack} /> : page ?
              <WorkspaceSection path={path} page={page[0]} {...pageProps} /> :
              <Button variant="outline" asChild><a href="/overview">Buka ikhtisar<ArrowRight /></a></Button>}
          </main>
        </div>
      </div>
    </>}
    {notice && <div className="toast" role="status">{notice}</div>}
    <Overlay overlay={overlay} close={closeOverlay} setOverlay={setOverlay} scope={scope} alertItems={alertItems} view={view} sites={sites} />
  </>
}

createRoot(document.querySelector('#app')).render(<App />)
