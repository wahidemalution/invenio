import { useEffect, useRef, useState } from 'react'

/** Measured width of a drawing's container, so text keeps its size on every screen. */
export function useWidth() {
  const wrap = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(640)
  useEffect(() => {
    const el = wrap.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([e]) => { if (e && e.contentRect.width > 0) setWidth(e.contentRect.width) })
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return { wrap, width }
}
