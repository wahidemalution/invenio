import { useId, useState, type ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, type Device, type Part, type PartKind } from '@/api/client'
import { Field } from '@/components/form/Field'
import { errorText } from '@/features/auth/messages'
import { useDebounced } from '@/features/inventory/useDebounced'
import { describePart, partKindLabel, partName } from './parts'

/** A search box above an openly listed single choice. */
function Picker<T extends { id: string }>({ label, search, onSearch, query, chosen, onPick, row, empty, note }: {
  label: string; search: string; onSearch: (v: string) => void
  query: { data?: T[]; isPending: boolean; isError: boolean; error: unknown }
  chosen: string; onPick: (item: T) => void; row: (item: T) => ReactNode; empty: string; note?: string
}) {
  const name = useId()
  return <div className="reserve-form">
    <Field label={`Search ${label.toLowerCase()}`} type="search" value={search} onChange={e => onSearch(e.target.value)} maxLength={100} />
    <div className="device-options" role="radiogroup" aria-label={label}>
      {(query.data ?? []).map(i => <label key={i.id}><input type="radio" name={name} checked={chosen === i.id} onChange={() => onPick(i)} />{row(i)}</label>)}
      {query.isPending ? <p role="status">Loading…</p> : query.data && !query.data.length ? <p role="status">{empty}</p> : null}
    </div>
    {query.isError && <p className="form-error" role="alert">{errorText(query.error)}</p>}
    {note && <p className="field-hint">{note}</p>}
  </div>
}

const SHOWN = 50
/** Spare parts, those at the device's own site first. */
export function SparePicker({ kind, siteId, chosen, onPick }: { kind?: PartKind; siteId?: string; chosen: string; onPick: (p: Part) => void }) {
  const [search, setSearch] = useState('')
  const q = useDebounced(search.trim())
  const parts = useQuery({ queryKey: ['parts', 'spares', kind ?? '', q], queryFn: () => api.parts({ status: 'spare', kind, q: q || undefined }, 1, SHOWN) })
  const total = parts.data?.total ?? 0
  return <Picker label="Spare parts" search={search} onSearch={setSearch} query={{ ...parts, data: parts.data && [...parts.data.items].sort((a, b) => Number(b.site_id === siteId) - Number(a.site_id === siteId)) }} chosen={chosen} onPick={onPick}
    empty={q ? 'No spare part matches your search.' : kind ? `No spare of this kind: ${partKindLabel[kind]}.` : 'No spare parts recorded.'}
    note={total > SHOWN ? `Showing ${SHOWN} of ${total}. Search to find the others.` : undefined}
    row={p => <><span className="part-option"><b>{partName(p)}</b><small>{kind ? '' : `${partKindLabel[p.kind]} · `}{describePart(p)}</small></span><small>{p.site_code}</small></>} />
}

export function DevicePicker({ chosen, onPick }: { chosen: string; onPick: (d: Device) => void }) {
  const [search, setSearch] = useState('')
  const q = useDebounced(search.trim())
  const devices = useQuery({ queryKey: ['devices', 'picker', q], queryFn: () => api.devices({ q: q || undefined }), select: p => p.items })
  return <Picker label="Devices" search={search} onSearch={setSearch} query={devices} chosen={chosen} onPick={onPick} empty="No device matches your search."
    row={d => <>{d.name}<small>{d.site_code}</small></>} />
}
