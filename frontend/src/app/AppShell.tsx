import { useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useLocation } from 'react-router'
import { ChevronRight, Menu, Moon, Search, Sun } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useTheme } from '@/theme/useTheme'
import mark from '@/assets/mark.svg'
import { findNavItem, navigation, navItems } from './navigation'

function Brand() {
  return <Link className="brand" to="/overview">
    <img src={mark} alt="" /><span>Invenio<small>DCIM For Good People</small></span>
  </Link>
}

function SidebarLinks({ onNavigate }: { onNavigate?: () => void }) {
  return <nav aria-label="Navigasi utama" className="nav">
    {navigation.map(group => <section className="nav-group" key={group.label}>
      {group.label !== 'Workspace' && <h2>{group.label}</h2>}
      {group.items.map(({ label, to, icon: Icon }) =>
        <Button asChild variant="ghost" key={to} className="nav-item">
          <NavLink to={to} onClick={onNavigate}><Icon />{label}</NavLink>
        </Button>)}
    </section>)}
  </nav>
}

function SearchDialog({ onClose }: { onClose: () => void }) {
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  // M0 searches menus only; racks and devices join the index in M2.
  const matches = navItems.filter(item => item.label.toLowerCase().includes(needle) || item.to.includes(needle)).slice(0, 8)
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay overlay-search" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>Cari di workspace</DialogTitle></DialogHeader>
      <Input type="search" value={query} onChange={e => setQuery(e.target.value)}
        placeholder="Cari menu…" aria-label="Cari menu" autoFocus />
      <ul className="search-results">{matches.map(item =>
        <li key={item.to}><Link to={item.to} onClick={onClose}><span>{item.label}</span><small>Menu</small></Link></li>)}</ul>
      {!matches.length && <p className="empty">Tidak ada menu yang cocok.</p>}
    </DialogContent>
  </Dialog>
}

function MobileNavDialog({ onClose }: { onClose: () => void }) {
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay overlay-navigation" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>Navigasi</DialogTitle></DialogHeader>
      <div className="mobile-nav"><SidebarLinks onNavigate={onClose} /></div>
    </DialogContent>
  </Dialog>
}

export function AppShell() {
  const { theme, toggle } = useTheme()
  const { pathname } = useLocation()
  const [overlay, setOverlay] = useState<null | 'search' | 'navigation'>(null)
  const current = findNavItem(pathname)
  const title = current?.label ?? 'Halaman tidak tersedia'

  useEffect(() => {
    document.title = `${title} · Invenio - DCIM For Good People`
  }, [title])

  useEffect(() => {
    const listen = (event: KeyboardEvent) => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
        event.preventDefault()
        setOverlay('search')
      }
    }
    document.addEventListener('keydown', listen)
    return () => document.removeEventListener('keydown', listen)
  }, [])

  return <>
    <a href="#main" className="skip">Langsung ke konten</a>
    <div className="workspace">
      <aside className="sidebar">
        <div className="sidebar-brand"><Brand /></div>
        <SidebarLinks />
      </aside>
      <div className="workspace-body">
        <header className="topbar">
          <div className="breadcrumbs">
            <Button variant="ghost" size="icon-sm" className="mobile-menu" aria-label="Buka navigasi" onClick={() => setOverlay('navigation')}><Menu /></Button>
            <span>Workspace</span><ChevronRight /><strong>{title}</strong>
          </div>
          <div className="top-actions">
            <Button variant="outline" className="search-button" aria-label="Cari menu" onClick={() => setOverlay('search')}>
              <Search /><span>Cari di workspace</span><kbd>Ctrl K</kbd>
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label={theme === 'dark' ? 'Gunakan tema terang' : 'Gunakan tema gelap'} onClick={toggle}>
              {theme === 'dark' ? <Sun /> : <Moon />}
            </Button>
          </div>
        </header>
        <main id="main" tabIndex={-1}>
          <Outlet />
        </main>
      </div>
    </div>
    {overlay === 'search' && <SearchDialog onClose={() => setOverlay(null)} />}
    {overlay === 'navigation' && <MobileNavDialog onClose={() => setOverlay(null)} />}
  </>
}
