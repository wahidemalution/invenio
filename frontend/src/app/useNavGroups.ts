import { useState } from 'react'
import { useSession } from '@/features/auth/session'
import type { NavGroup } from './navigation'

type Prefs = Record<string, boolean>

function read(key: string): Prefs {
  try {
    const v: unknown = JSON.parse(sessionStorage.getItem(key) ?? '{}')
    return v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).filter(([, open]) => typeof open === 'boolean')) as Prefs : {}
  } catch {
    return {}
  }
}

/**
 * Which menu groups are open. The user's choice is kept per user for the
 * browser session, like the theme. The group of the current page opens by
 * itself, without changing that choice; closing it lasts until the next page.
 */
export function useNavGroups(currentGroup: string | undefined, currentItem: string | undefined) {
  const { data: me } = useSession()
  const key = `invenio.nav.v1.${me?.user.id ?? ''}`
  const [stored, setStored] = useState(() => ({ key, prefs: read(key) }))
  if (stored.key !== key) setStored({ key, prefs: read(key) })
  const [page, setPage] = useState({ item: currentItem, closed: false })
  if (page.item !== currentItem) setPage({ item: currentItem, closed: false })

  const isOpen = (g: NavGroup) => g.id === currentGroup ? !page.closed : stored.prefs[g.id] ?? g.open
  function toggle(g: NavGroup) {
    const open = !isOpen(g)
    if (g.id === currentGroup) setPage({ item: currentItem, closed: !open })
    const prefs = { ...stored.prefs, [g.id]: open }
    setStored({ key, prefs })
    sessionStorage.setItem(key, JSON.stringify(prefs))
  }
  return { isOpen, toggle }
}
