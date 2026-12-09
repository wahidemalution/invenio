import { useCallback, useLayoutEffect, useState } from 'react'

export type Theme = 'light' | 'dark'
const KEY = 'invenio.theme'

function initialTheme(): Theme {
  const saved = sessionStorage.getItem(KEY)
  if (saved === 'light' || saved === 'dark') return saved
  return window.matchMedia?.('(prefers-color-scheme: dark)').matches ? 'dark' : 'light'
}

/** Theme preference is non-sensitive UI state kept for the browser session. */
export function useTheme() {
  const [theme, setTheme] = useState<Theme>(initialTheme)
  useLayoutEffect(() => {
    document.documentElement.classList.toggle('dark', theme === 'dark')
    sessionStorage.setItem(KEY, theme)
  }, [theme])
  const toggle = useCallback(() => setTheme(t => (t === 'dark' ? 'light' : 'dark')), [])
  return { theme, toggle }
}
