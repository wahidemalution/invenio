import { useEffect, useId, useRef, useState } from 'react'
import { Link, NavLink, Outlet, useLocation, useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ChevronRight, ChevronsUpDown, LogOut, Menu, Moon, Search, Sun } from 'lucide-react'
import { api, type MeResponse } from '@/api/client'
import { can, initials, useClearSession, useSession } from '@/features/auth/session'
import { MONITOR_REFRESH_MS } from '@/features/monitoring/monitoring'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Input } from '@/components/ui/input'
import { useTheme } from '@/theme/useTheme'
import mark from '@/assets/mark.svg'
import { useLiveEvents } from './useLiveEvents'
import { useNavGroups } from './useNavGroups'
import { accountItem, findNavItem, navigation, navItems, type NavItem } from './navigation'

function visible(me: MeResponse | null | undefined) {
  return (item: NavItem) => !item.anyPermission || item.anyPermission.some(p => can(me, p))
}

function Brand() {
  return <Link className="brand" to="/overview">
    <img src={mark} alt="" /><span>Invenio<small>DCIM For Good People</small></span>
  </Link>
}

/** Active alerts as on the Overview, from the same cached request; nothing when there are none or the number is unknown (ADR-0019). */
function AlertCount() {
  const { data: me } = useSession()
  const { data } = useQuery({ queryKey: ['overview'], queryFn: () => api.overview(), enabled: can(me, 'monitoring.read'), refetchInterval: MONITOR_REFRESH_MS })
  if (!data) return null
  const { critical, warning } = data.alerts
  const total = critical + warning
  if (!total) return null
  const text = `${total} active${critical ? `, ${critical} critical` : ''}`
  return <>
    <Badge variant="outline" className={`nav-count status-${critical ? 'critical' : 'warning'}`} aria-hidden="true" title={text}>{total > 99 ? '99+' : total}</Badge>
    <span className="sr-only">, {text}</span>
  </>
}

function SidebarLinks({ onNavigate }: { onNavigate?: () => void }) {
  const { data: me } = useSession()
  const show = visible(me)
  const { pathname } = useLocation()
  const current = findNavItem(pathname)
  const { isOpen, toggle } = useNavGroups(navigation.find(g => current && g.items.includes(current))?.id, current?.to)
  const id = useId()
  const nav = useRef<HTMLElement>(null)
  // On a short screen the current page can be below the fold of the menu.
  useEffect(() => { nav.current?.querySelector('[aria-current="page"]')?.scrollIntoView?.({ block: 'nearest' }) }, [current?.to])
  return <nav aria-label="Main navigation" className="nav" ref={nav}>
    {navigation.map(group => ({ group, items: group.items.filter(i => !i.hidden && show(i)) })).filter(g => g.items.length > 0).map(({ group, items }) => {
      const open = isOpen(group)
      const listId = `${id}-${group.id}`
      return <div className="nav-group" key={group.id}>
        {group.label && <h2><button type="button" className="nav-heading" aria-expanded={open} aria-controls={listId} onClick={() => toggle(group)}>
          {group.label}<ChevronRight aria-hidden="true" /></button></h2>}
        <ul id={listId} hidden={!!group.label && !open}>
          {items.map(({ label, to, icon: Icon }) => <li key={to}>
            <Button asChild variant="ghost" className="nav-item">
              <NavLink to={to} onClick={onNavigate}><Icon />{label}{to === '/monitoring/alerts' && <AlertCount />}</NavLink>
            </Button></li>)}
        </ul>
      </div>
    })}
  </nav>
}

function SidebarAccount({ onNavigate }: { onNavigate?: () => void }) {
  const { data: me } = useSession()
  const clear = useClearSession()
  const navigate = useNavigate()
  if (!me) return null

  async function logout() {
    onNavigate?.()
    // Leave the guarded workspace first. If the session query refetched
    // while the guard was still mounted, it would redirect with ?next=.
    navigate('/login', { replace: true, state: { loggedOut: true } })
    // Clear local state even if the server is unreachable; the cookie is
    // HttpOnly and expires server-side.
    await api.logout().catch(() => undefined)
    clear()
  }

  const Icon = accountItem.icon
  return <div className="sidebar-account">
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" className="account">
          <span className="avatar" aria-hidden="true">{initials(me.user.display_name)}</span>
          <span className="account-name"><strong>{me.user.display_name}</strong><small>{me.user.username}</small></span><ChevronsUpDown aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="account-menu">
        <DropdownMenuItem asChild><Link to={accountItem.to} onClick={onNavigate}><Icon />{accountItem.label}</Link></DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void logout()}><LogOut />Sign out</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  </div>
}

function SearchDialog({ onClose }: { onClose: () => void }) {
  const { data: me } = useSession()
  const show = visible(me)
  const menus = navItems.filter(i => !i.hidden && show(i))
  const [query, setQuery] = useState('')
  const needle = query.trim().toLowerCase()
  // M0 searches menus only; racks and devices join the index in M2.
  const matches = menus.filter(item => item.label.toLowerCase().includes(needle) || item.to.includes(needle) || item.keywords?.includes(needle)).slice(0, 8)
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
