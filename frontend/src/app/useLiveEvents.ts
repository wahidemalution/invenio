import { useEffect } from 'react'
import { useQueryClient } from '@tanstack/react-query'

const FLUSH_MS = 1000
const RETRY_MS = 30_000
const ALERT_KEYS = [['alerts'], ['alert'], ['overview'], ['maintenance']]

/**
 * Refetches what a server event names. Events carry no data and may be lost,
 * so every page keeps its own polling.
 */
export function useLiveEvents(enabled: boolean) {
  const client = useQueryClient()
  useEffect(() => {
    if (!enabled || typeof EventSource === 'undefined') return
    const pending = new Map<string, string[]>()
    let flush: ReturnType<typeof setTimeout> | undefined
    let retry: ReturnType<typeof setTimeout> | undefined
    let source: EventSource
    const add = (keys: string[][]) => {
      for (const k of keys) pending.set(k.join('/'), k)
      flush ??= setTimeout(() => {
        flush = undefined
        for (const queryKey of pending.values()) void client.invalidateQueries({ queryKey })
        pending.clear()
      }, FLUSH_MS)
    }
    const open = () => {
      source = new EventSource('/api/v1/events/stream')
      source.onmessage = e => {
        let ev: { type?: string; entity_id?: string | null }
        try { ev = JSON.parse(String(e.data)) as typeof ev } catch { return }
        if (ev.type === 'alert.changed') add(ALERT_KEYS)
        else if (ev.type === 'device.snapshot.changed' && ev.entity_id) add([['device-monitoring', ev.entity_id]])
        else if (ev.type === 'resync') add([...ALERT_KEYS, ['device-monitoring']])
      }
      // The browser reconnects after a dropped connection, but gives up after
      // an HTTP error such as a proxy 502 during a restart.
      source.onerror = () => {
        if (source.readyState !== EventSource.CLOSED) return
        clearTimeout(retry)
        retry = setTimeout(open, RETRY_MS)
      }
    }
    open()
    return () => { clearTimeout(flush); clearTimeout(retry); source.close() }
  }, [enabled, client])
}
