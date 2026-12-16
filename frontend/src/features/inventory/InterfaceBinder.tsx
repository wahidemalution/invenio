import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api } from '@/api/client'
import { SelectField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { errorText } from '@/features/auth/messages'
import { interfaceKindLabel } from './cables'

/**
 * Optional binding: search a device, then choose one of its interfaces. Empty
 * means no binding. With onDeviceChange the device alone is a binding
 * (ADR-0014) and the interface stays optional.
 */
export function InterfaceBinder({ siteId, interfaceId, onChange, onDeviceChange, idPrefix = 'bind' }: {
  siteId?: string; interfaceId: string; onChange: (id: string) => void; onDeviceChange?: (id: string) => void; idPrefix?: string
}) {
  const [search, setSearch] = useState('')
  const [q, setQ] = useState('')
  const [deviceId, setDeviceId] = useState('')
  useEffect(() => { const t = setTimeout(() => setQ(search.trim()), 300); return () => clearTimeout(t) }, [search])
  const devices = useQuery({ queryKey: ['devices', 'binder', siteId ?? '', q], queryFn: () => api.devices({ site_id: siteId || undefined, q: q || undefined }), select: p => p.items })
  const ifaces = useQuery({ queryKey: ['interfaces', deviceId], enabled: !!deviceId, queryFn: () => api.interfaces(deviceId), select: p => p.items })
  return <fieldset className="end-picker">
    <legend>{onDeviceChange ? 'Perangkat yang memakai IP ini (opsional)' : 'Ikat ke antarmuka (opsional)'}</legend>
    <Field label="Cari perangkat" type="search" value={search} onChange={e => setSearch(e.target.value)} maxLength={100} />
    <SelectField label="Perangkat" value={deviceId} onChange={e => { setDeviceId(e.target.value); onChange(''); onDeviceChange?.(e.target.value) }}
      placeholder={devices.isPending ? 'Memuat perangkat…' : 'Tanpa perangkat'} options={(devices.data ?? []).map(d => ({ value: d.id, label: `${d.name} (${d.site_code})` }))} />
    {devices.isError && <p className="form-error" role="alert">{errorText(devices.error)}</p>}
    <div className="field">
      <label htmlFor={`${idPrefix}-iface`}>Antarmuka</label>
      <select id={`${idPrefix}-iface`} className="native-select" value={interfaceId} disabled={!deviceId || ifaces.isPending} onChange={e => onChange(e.target.value)}>
        <option value="">{!deviceId ? 'Pilih perangkat dulu' : ifaces.isPending ? 'Memuat antarmuka…' : 'Tanpa antarmuka'}</option>
        {(ifaces.data ?? []).map(i => <option key={i.id} value={i.id}>{i.name} ({interfaceKindLabel[i.kind] ?? i.kind})</option>)}
      </select>
      {ifaces.isError && <p className="form-error" role="alert">{errorText(ifaces.error)}</p>}
      {ifaces.data && !ifaces.data.length && <p className="field-hint">Perangkat ini belum punya antarmuka.</p>}
    </div>
  </fieldset>
}
