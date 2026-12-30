import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/api/client'
import { SelectField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { errorText } from '@/features/auth/messages'
import { interfaceKindLabel } from './cables'

export interface BinderPick { device: string | null; iface: string | null }

/**
 * Optional binding: search a device, then choose one of its interfaces. Empty
 * means no binding. With onDeviceChange the device alone is a binding
 * (ADR-0014) and the interface stays optional.
 */
export function InterfaceBinder({ siteId, interfaceId, onChange, onDeviceChange, onPick, required = false, idPrefix = 'bind' }: {
  siteId?: string; interfaceId: string; onChange: (id: string) => void; onDeviceChange?: (id: string) => void
  /** Names of the chosen device and interface, for a preview; null when none is chosen. */
  onPick?: (pick: BinderPick) => void
  /** The caller needs a device: the matches are listed openly instead of in a menu. */
  required?: boolean
  idPrefix?: string
}) {
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [deviceId, setDeviceId] = useState('')
  const [deviceName, setDeviceName] = useState<string | null>(null)
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(t) }, [search])
  const devices = useQuery({ queryKey: ['devices', 'binder', siteId ?? '', q], queryFn: () => api.devices({ site_id: siteId || undefined, q: q || undefined }), select: p => p.items })
  const ifaces = useQuery({ queryKey: ['interfaces', deviceId], enabled: !!deviceId, queryFn: () => api.interfaces(deviceId), select: p => p.items })
  function choose(id: string) {
    const name = (devices.data ?? []).find(d => d.id === id)?.name ?? null
    setDeviceId(id); setDeviceName(name); onChange(''); onDeviceChange?.(id)
    onPick?.({ device: name, iface: null })
  }
  return <fieldset className="end-picker">
    <legend>{required ? 'Device using this IP' : onDeviceChange ? 'Device using this IP (optional)' : 'Bind to interface (optional)'}</legend>
    <Field label="Search devices" type="search" value={search} onChange={e => setSearch(e.target.value)} maxLength={100} />
    {required
      ? <div className="device-options" role="radiogroup" aria-label="Device">
        {(devices.data ?? []).map(d => <label key={d.id}><input type="radio" name={`${idPrefix}-device`} value={d.id} checked={deviceId === d.id} onChange={() => choose(d.id)} />{d.name}<small>{d.site_code}</small></label>)}
        {devices.isPending ? <p role="status">Loading devices…</p> : devices.data && !devices.data.length ? <p role="status">No device matches your search.</p> : null}
      </div>
      : <SelectField label="Device" value={deviceId} onChange={e => choose(e.target.value)}
        placeholder={devices.isPending ? 'Loading devices…' : 'No device'} options={(devices.data ?? []).map(d => ({ value: d.id, label: `${d.name} (${d.site_code})` }))} />}
    {devices.isError && <p className="form-error" role="alert">{errorText(devices.error)}</p>}
    <div className="field">
      <label htmlFor={`${idPrefix}-iface`}>{required ? 'Interface (optional)' : 'Interface'}</label>
      <select id={`${idPrefix}-iface`} className="native-select" value={interfaceId} disabled={!deviceId || ifaces.isPending} onChange={e => {
        const id = e.target.value
        onChange(id)
        onPick?.({ device: deviceName, iface: (ifaces.data ?? []).find(i => i.id === id)?.name ?? null })
      }}>
        <option value="">{!deviceId ? 'Select a device first' : ifaces.isPending ? 'Loading interfaces…' : 'No interface'}</option>
        {(ifaces.data ?? []).map(i => <option key={i.id} value={i.id}>{i.name} ({interfaceKindLabel[i.kind] ?? i.kind})</option>)}
      </select>
      {ifaces.isError && <p className="form-error" role="alert">{errorText(ifaces.error)}</p>}
      {ifaces.data && !ifaces.data.length && <p className="field-hint">This device has no interfaces yet.</p>}
    </div>
  </fieldset>
}
