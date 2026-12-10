import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import { ApiError, type Device, type Interface } from '@/api/client'
import { errorText } from '@/features/auth/messages'
import { formatSpeed, pickerOption, validateCable, validateInterface } from './cables'
import { EndPicker } from './ConnectionsPage'
import { InterfacesTab } from './InterfacesTab'

const iface = (over: Partial<Interface> = {}): Interface => ({
  id: 'i1', device_id: 'd1', name: 'eth0', kind: 'rj45', enabled: true, mac_address: null, speed_mbps: 1000, description: null, row_version: 1, cable: null, addresses: [], vlans: [], ...over
})
const device = { id: 'd1', name: 'srv-01' } as Device

const wrap = (ui: React.ReactNode) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>)
}
function stub(handler: (path: string, init: RequestInit) => { status: number; body?: unknown }) {
  const fn = vi.fn(async (input: string, init: RequestInit = {}) => {
    const r = handler(input.split('?')[0] as string, init)
    return r.status === 204 ? new Response(null, { status: 204 }) : new Response(JSON.stringify(r.body ?? null), { status: r.status, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fn)
  return fn
}
beforeEach(() => { vi.unstubAllGlobals() })

describe('pure interface logic', () => {
  it('formats speed and keeps null as a dash', () => {
    expect(formatSpeed(null)).toBe('—')
    expect(formatSpeed(1000)).toBe('1 Gbps')
    expect(formatSpeed(2500)).toBe('2500 Mbps')
    expect(formatSpeed(100)).toBe('100 Mbps')
  })
  it('disables a connected interface and names its peer', () => {
    const o = pickerOption(iface({ cable: { id: 'c1', label: null, status: 'connected', peer: { interface_id: 'i9', interface_name: 'Gi1/0/1', device_id: 'd9', device_name: 'sw-01' } } }))
    expect(o.disabled).toBe(true)
    expect(o.label).toContain('sw-01:Gi1/0/1')
    expect(pickerOption(iface()).disabled).toBe(false)
  })
  it('disables the interface already picked at the other end', () => {
    expect(pickerOption(iface(), 'i1').disabled).toBe(true)
    expect(pickerOption(iface(), 'other').disabled).toBe(false)
  })
  it('validates interfaces: blank MAC and speed become null', () => {
    const r = validateInterface({ name: ' eth1 ', kind: 'rj45', speed_mbps: '', mac_address: '', description: '', enabled: true })
    expect(r.ok && r.value).toMatchObject({ name: 'eth1', mac_address: null, speed_mbps: null, description: null })
    expect(validateInterface({ name: '', kind: 'rj45', speed_mbps: '0', mac_address: '', description: '', enabled: true }).ok).toBe(false)
  })
  it('validates cables: both ends, not the same interface', () => {
    expect(validateCable({ a: '', b: '', label: '' }).ok).toBe(false)
    const same = validateCable({ a: 'x', b: 'x', label: '' })
    expect(same.ok).toBe(false)
    expect(validateCable({ a: 'x', b: 'y', label: ' L1 ' })).toEqual({ ok: true, value: { a_interface_id: 'x', b_interface_id: 'y', label: 'L1' } })
  })
})

describe('W11 error codes', () => {
  it.each(['interface_connected', 'cable_cross_site', 'cable_label_taken', 'interface_name_taken', 'device_has_cables', 'device_archived', 'stale_version'])('%s is Indonesian', code => {
    const text = errorText(new ApiError(409, code, 'English', 'r'))
    expect(text).not.toContain(code)
    expect(text).not.toBe('English')
  })
  it('device_has_cables tells the user to disconnect first', () => {
    expect(errorText(new ApiError(409, 'device_has_cables', 'x'))).toMatch(/Lepas semua kabel/)
  })
  it('maps MAC validation by field', () => {
    expect(errorText(new ApiError(422, 'validation_failed', 'x', 'r', 'mac_address'))).toMatch(/MAC/)
  })
})

describe('InterfacesTab', () => {
  it('shows loading, then the table with dash for missing MAC and a peer link', async () => {
    stub(() => ({ status: 200, body: { items: [iface({ cable: { id: 'c1', label: 'K-1', status: 'connected', peer: { interface_id: 'i9', interface_name: 'Gi1', device_id: 'd9', device_name: 'sw-01' } } }), iface({ id: 'i2', name: 'eth1', enabled: false, mac_address: 'aa:bb:cc:dd:ee:ff' })], next_cursor: null } }))
    wrap(<InterfacesTab device={device} writable />)
    expect(screen.getByRole('status')).toHaveTextContent('Memuat antarmuka')
    const table = await screen.findByRole('table', { name: 'Antarmuka perangkat' })
    expect(within(table).getByRole('link', { name: 'sw-01:Gi1' })).toHaveAttribute('href', '/infrastructure/devices/d9')
    expect(within(table).getByText('aa:bb:cc:dd:ee:ff')).toHaveClass('mono')
    expect(within(table).getByText('Nonaktif')).toBeInTheDocument()
    expect(within(table).getByRole('button', { name: 'Hapus antarmuka eth0' })).toBeDisabled()
    expect(within(table).getByRole('button', { name: 'Hapus antarmuka eth1' })).toBeEnabled()
  })
  it('shows the empty state and hides actions for a read-only user', async () => {
    stub(() => ({ status: 200, body: { items: [], next_cursor: null } }))
    wrap(<InterfacesTab device={device} writable={false} />)
    expect(await screen.findByText('Perangkat ini belum punya antarmuka.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Tambah antarmuka' })).not.toBeInTheDocument()
  })
  it('shows an error state with retry', async () => {
    stub(() => ({ status: 500, body: { error: { code: 'internal_error', message: 'x', request_id: 'r' } } }))
    wrap(<InterfacesTab device={device} writable />)
    const alert = await screen.findByRole('alert')
    expect(within(alert).getByRole('button', { name: 'Coba lagi' })).toBeInTheDocument()
  })
  it('reports how many interfaces the template created', async () => {
    stub(path => path.endsWith('apply-template') ? { status: 200, body: { created: 2 } } : { status: 200, body: { items: [], next_cursor: null } })
    wrap(<InterfacesTab device={device} writable />)
    await userEvent.click(await screen.findByRole('button', { name: 'Terapkan template tipe' }))
    expect(await screen.findByText('2 antarmuka dibuat dari template tipe.')).toBeInTheDocument()
  })
  it('keeps the dialog open and shows the Indonesian message on stale_version', async () => {
    stub((_path, init) => init.method === 'PATCH'
      ? { status: 409, body: { error: { code: 'stale_version', message: 'x', request_id: 'r' } } }
      : { status: 200, body: { items: [iface()], next_cursor: null } })
    wrap(<InterfacesTab device={device} writable />)
    await userEvent.click(await screen.findByRole('button', { name: 'Ubah antarmuka eth0' }))
    const dialog = await screen.findByRole('dialog')
    await userEvent.click(within(dialog).getByRole('button', { name: 'Simpan perubahan' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Muat ulang')
    expect(within(dialog).getByLabelText('Nama antarmuka')).toHaveValue('eth0')
  })
})

describe('EndPicker', () => {
  it('lists a connected interface as disabled with its peer', async () => {
    stub(path => {
      if (path === '/api/v1/devices') return { status: 200, body: { items: [{ id: 'd1', name: 'srv-01' }], next_cursor: null } }
      return { status: 200, body: { items: [iface(), iface({ id: 'i2', name: 'eth1', cable: { id: 'c', label: null, status: 'connected', peer: { interface_id: 'p', interface_name: 'Gi1', device_id: 'd9', device_name: 'sw-01' } } })], next_cursor: null } }
    })
    wrap(<EndPicker end="A" siteId="s1" interfaceId="" takenElsewhere="" onChange={() => {}} />)
    await screen.findByRole('option', { name: 'srv-01' })
    await userEvent.selectOptions(screen.getByLabelText('Perangkat A'), 'd1')
    const connected = await screen.findByRole('option', { name: /eth1.*sw-01:Gi1/ })
    expect(connected).toBeDisabled()
    expect(screen.getByRole('option', { name: 'eth0 (RJ45)' })).toBeEnabled()
  })
})
