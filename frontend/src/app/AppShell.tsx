import { useEffect, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import { ChevronDown, ChevronRight, LogOut, Menu, Moon, Search, Sun, UserRound } from 'lucide-react'
import { api, type MeResponse } from '@/api/client'
import { can, initials, useClearSession, useSession } from '@/features/auth/session'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { useTheme } from '@/theme/useTheme'
import mark from '@/assets/mark.svg'
import { useLiveEvents } from './useLiveEvents'
import { findNavItem, navigation, type NavItem } from './navigation'

function visible(me: MeResponse | null | undefined) {
  return (item: NavItem) => !item.anyPermission || item.anyPermission.some(p => can(me, p))
}

function Brand() {
  return <Link className="brand" to="/overview">
    <img src={mark} alt="" /><span>Invenio<small>DCIM For Good People</small></span>
  </Link>
}

function SidebarLinks({ onNavigate }: { onNavigate?: () => void }) {
  const { data: me } = useSession()
  const show = visible(me)
  return <nav aria-label="Main navigation" className="nav">
    {navigation.map(group => ({ ...group, items: group.items.filter(i => !i.hidden && show(i)) })).filter(g => g.items.length > 0).map(group => <section className="nav-group" key={group.label}>
      {group.label !== 'Workspace' && <h2>{group.label}</h2>}
      {group.items.map(({ label, to, icon: Icon }) =>
        <Button asChild variant="ghost" key={to} className="nav-item">
          <NavLink to={to} onClick={onNavigate}><Icon />{label}</NavLink>
        </Button>)}
    </section>)}
  </nav>
}

function SidebarAccount({ onNavigate }: { onNavigate?: () => void }) {
  const { data: me } = useSession()
  const clear = useClearSession()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  if (!me) return null

  async function logout() {
    setBusy(true)
    onNavigate?.()
    // Leave the guarded workspace first. If the session query refetched
    // while the guard was still mounted, it would redirect with ?next=.
    navigate('/login', { replace: true, state: { loggedOut: true } })
    // Clear local state even if the server is unreachable; the cookie is
    // HttpOnly and expires server-side.
    await api.logout().catch(() => undefined)
    clear()
  }

  return <div className="sidebar-account" onKeyDown={e => { if (e.key === 'Escape') setOpen(false) }}>
    {open && <div className="account-menu" id="account-menu">
      <Button variant="ghost" asChild className="account-link"><Link to="/settings/account" onClick={() => { setOpen(false); onNavigate?.() }}><UserRound />My Account</Link></Button>
      <Button variant="ghost" className="account-link" onClick={() => void logout()} disabled={busy}><LogOut />{busy ? 'Signing out…' : 'Sign out'}</Button>
    </div>}
    <Button variant="ghost" className="account" aria-expanded={open} aria-controls="account-menu" onClick={() => setOpen(!open)}>
      <span className="avatar" aria-hidden="true">{initials(me.user.display_name)}</span>
      <span><strong>{me.user.display_name}</strong><small>{me.user.username}</small></span><ChevronDown />
    </Button>
  </div>
}

function SearchDialog({ onClose }: { onClose: () => void }) {
  const { data: me } = useSession()
  const show = visible(me)
  const navItems = navigation.flatMap(g => g.items).filter(i => !i.hidden && show(i))
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  // M0 searches menus only; racks and devices join the index in M2.
  const matches = navItems.filter(item => item.label.toLowerCase().includes(needle) || item.to.includes(needle)).slice(0, 8)
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay overlay-search" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>Search workspace</DialogTitle></DialogHeader>
      <Input type="search" value={query} onChange={e => setQuery(e.target.value)}
        placeholder="Search menus…" aria-label="Search menus" autoFocus />
      <ul className="search-results">{matches.map(item =>
        <li key={item.to}><Link to={item.to} onClick={onClose}><span>{item.label}</span><small>Menu</small></Link></li>)}</ul>
      {!matches.length && <p className="empty">No matching menu items.</p>}
    </DialogContent>
  </Dialog>
}

function MobileNavDialog({ onClose }: { onClose: () => void }) {
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay overlay-navigation" aria-describedby={undefined}>
      <DialogHeader><DialogTitle>Navigation</DialogTitle></DialogHeader>
      <div className="mobile-nav"><SidebarLinks onNavigate={onClose} /><SidebarAccount onNavigate={onClose} /></div>
    </DialogContent>
  </Dialog>
}

export function AppShell() {
  const { theme, toggle } = useTheme()
  const { pathname } = useLocation()
  const { data: me } = useSession()
  useLiveEvents(can(me, 'monitoring.read'))
  const [overlay, setOverlay] = useState<null | 'search' | 'navigation'>(null)
  const current = findNavItem(pathname)
  const title = current?.label ?? 'Page unavailable'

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
    <a href="#main" className="skip">Skip to content</a>
    <div className="workspace">
      <aside className="sidebar">
        <div className="sidebar-brand"><Brand /></div>
        <SidebarLinks />
        <SidebarAccount />
      </aside>
      <div className="workspace-body">
        <header className="topbar">
          <div className="breadcrumbs">
            <Button variant="ghost" size="icon-sm" className="mobile-menu" aria-label="Open navigation" onClick={() => setOverlay('navigation')}><Menu /></Button>
            <span>Workspace</span><ChevronRight /><strong>{title}</strong>
          </div>
          <div className="top-actions">
            <Button variant="outline" className="search-button" aria-label="Search menus" onClick={() => setOverlay('search')}>
              <Search /><span>Search workspace</span><kbd>Ctrl K</kbd>
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'} onClick={toggle}>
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
