import { useCallback, useEffect, useRef, useState } from 'react'
import { useSearchParams } from 'react-router'

/** Search, filters and page of one list, kept in the address; the prefix keeps two lists apart. */
export function useListParams(prefix = '') {
  const [params, setParams] = useSearchParams()
  const get = (key: string) => params.get(prefix + key) ?? ''
  const raw = get('page')
  const page = /^[1-9]\d{0,4}$/.test(raw) ? Number(raw) : 1
  /** Changes filters; the list starts at page 1 again. */
  const set = useCallback((values: Record<string, string>) => setParams(prev => {
    const next = new URLSearchParams(prev)
    for (const [k, v] of Object.entries(values)) if (v) next.set(prefix + k, v); else next.delete(prefix + k)
    next.delete(prefix + 'page')
    return next
  }, { replace: true }), [setParams, prefix])
  const goTo = useCallback((n: number, replace = false) => setParams(prev => {
    const next = new URLSearchParams(prev)
    if (n > 1) next.set(prefix + 'page', String(n)); else next.delete(prefix + 'page')
    return next
  }, { replace }), [setParams, prefix])
  return { get, page, set, goTo }
}

/** Which of two page tabs is open, kept in the address as ?tab=<other>; the first tab has no parameter. */
export function usePageTab<F extends string, O extends string>(first: F, other: O) {
  const [params, setParams] = useSearchParams()
  const tab = params.get('tab') === other ? other : first
  // One click reports the tab twice (press, then focus); only the first may add a step to the history.
  const shown = useRef<string>(tab)
  useEffect(() => { shown.current = tab }, [tab])
  const show = (v: string) => {
    if (v === shown.current) return
    shown.current = v
    setParams(prev => {
      const next = new URLSearchParams(prev)
      if (v === other) next.set('tab', v); else next.delete('tab')
      return next
    })
  }
  return [tab, show] as const
}

/** Text of a search box that is applied 300 ms after the last key. */
export function useSearchText(applied: string, apply: (v: string) => void) {
  const [text, setText] = useState(applied)
  const latest = useRef(apply)
  useEffect(() => { latest.current = apply })
  useEffect(() => {
    if (text.trim() === applied) return
    const t = setTimeout(() => latest.current(text.trim()), 300)
    return () => clearTimeout(t)
  }, [text, applied])
  return [text, setText] as const
}
