import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { ReactNode } from 'react'
import type { Rack } from '@/api/client'
import { DeviceDialog } from './DeviceDialog'
import { RackDialog } from './RackDialog'
import { MoveDialog } from './MoveDialog'
import type { Device } from '@/api/client'

const site = { id: 's1', code: 'DC1', name: 'Data Center One', timezone: 'Asia/Jakarta', address: null, status: 'active', allow_half_depth: true, row_version: 1, created_at: '2026-12-01T00:00:00Z' }
const type = (id: string, model: string, height_u: number, category = 'server', depth = 'full') => ({
  id, manufacturer_id: 'm1', manufacturer_name: 'Dell', model, category, height_u, depth, notes: null, row_version: 1, device_count: 0, template_count: 0, interface_templates: []
})
const page = <T,>(items: T[]) => ({ items, next_cursor: null })

function stub(routes: Record<string, unknown>, posts: { path: string; body: unknown }[] = []) {
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const path = String(input).split('?')[0] as string
    if (init?.method === 'POST' || init?.method === 'PATCH') {
      posts.push({ path, body: JSON.parse(String(init.body)) })
      return new Response(JSON.stringify({ id: 'new', name: 'x' }), { status: 201 })
    }
    if (path in routes) return new Response(JSON.stringify(routes[path]), { status: 200 })
    return new Response(JSON.stringify({ error: { code: 'internal_error', message: 'x', request_id: 'r' } }), { status: 500 })
  }))
}
const wrap = (ui: ReactNode) => render(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>{ui}</QueryClientProvider>)

afterEach(() => vi.unstubAllGlobals())

describe('device editor', () => {
  it('previews the chosen type from its real height, and sends the same create payload', async () => {
    const posts: { path: string; body: unknown }[] = []
    stub({ '/api/v1/sites': page([site]), '/api/v1/device-types': page([type('t1', 'PowerEdge R640', 1), type('t2', 'Vertical PDU', 0, 'pdu', 'half')]) }, posts)
    wrap(<DeviceDialog onClose={() => {}} />)
    const user = userEvent.setup()
    const preview = screen.getByRole('region', { name: 'Preview' })
    expect(preview).toHaveTextContent('Unnamed device')
    expect(await within(preview).findByText('Select a device type to see its size.')).toBeInTheDocument()
    await user.type(screen.getByLabelText('Device name'), 'srv-01')
    await user.selectOptions(await screen.findByLabelText('Site'), 's1')
    await user.selectOptions(screen.getByLabelText('Device type'), 't1')
    expect(preview).toHaveTextContent('srv-01')
    expect(preview).toHaveTextContent('Dell PowerEdge R640')
    expect(within(preview).getByRole('list', { name: 'Device preview' })).toHaveTextContent('Height1 U')
    expect(preview).toHaveTextContent('Not installed yet')
    expect(within(preview).getByText('Planned')).toBeInTheDocument()
    expect(within(preview).getByRole('list', { name: 'Device preview' })).toHaveTextContent('Hostname—')
    expect(screen.queryByLabelText('Lifecycle')).toBeNull()
    await user.selectOptions(screen.getByLabelText('Device type'), 't2')
    expect(preview).toHaveTextContent('0U: mounted outside the rack units')
    expect(preview).toHaveTextContent('No rack units needed')
    await user.click(screen.getByRole('button', { name: 'Create device' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]).toEqual({ path: '/api/v1/devices', body: {
      site_id: 's1', type_id: 't2', name: 'srv-01', asset_tag: null, serial_number: null, serial_verified: false, owner_label: null, mounting_note: null, notes: null
    } })
  })

  it('a verified serial without a number is refused inline', async () => {
    stub({ '/api/v1/sites': page([site]), '/api/v1/device-types': page([type('t1', 'R640', 1)]) })
    wrap(<DeviceDialog onClose={() => {}} />)
    const user = userEvent.setup()
    await user.click(screen.getByLabelText('Serial number verified'))
    await user.click(screen.getByRole('button', { name: 'Create device' }))
    expect(screen.getByLabelText('Serial number')).toHaveAccessibleDescription(/Serial number is required/)
  })

  it('shows no invented placement or readings while the type list fails', async () => {
    stub({ '/api/v1/sites': page([site]) })
    wrap(<DeviceDialog onClose={() => {}} />)
    expect(await screen.findByText('Device type could not be loaded.')).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Preview' })).not.toHaveTextContent(/ W|°C| A\b/)
  })
})

const rack: Rack = {
  id: 'k1', site_id: 's1', room_id: 'r1', room_code: 'R1', room_name: 'Server Room', code: 'A01', name: 'Rack A01', height_u: 42, rated_power_w: null, rated_current_a: 16,
  width_mm: null, depth_mm: null, numbering: 'bottom_up', status: 'active', row_version: 3, used_u: 2, reserved_u: 0, device_count: 1, created_at: '2026-12-01T00:00:00Z'
} as Rack
const placement = { placement_id: 'p1', device_id: 'd1', device_name: 'srv-40', lifecycle: 'active', asset_tag: null, manufacturer_name: 'Dell', type_model: 'R640', category: 'server', start_u: 40, height_u: 2, face: 'full' }

describe('rack editor', () => {
  it('draws a new empty rack from the draft and flips U1 with the numbering', async () => {
    stub({ '/api/v1/sites': page([site]), '/api/v1/rooms': page([{ id: 'r1', site_id: 's1', code: 'R1', name: 'Server Room', row_version: 1, created_at: '2026-12-01T00:00:00Z' }]) })
    wrap(<RackDialog onClose={() => {}} />)
    const user = userEvent.setup()
    const preview = screen.getByRole('region', { name: 'Preview' })
    expect(within(preview).getByRole('img')).toHaveAccessibleName('Rack draft, 42 U, U1 at the bottom')
    expect(preview).toHaveTextContent('No limit set')
    await user.clear(screen.getByLabelText('Height (U)'))
    await user.type(screen.getByLabelText('Height (U)'), '48')
    await user.selectOptions(screen.getByLabelText('Rack unit numbering'), 'top_down')
    await user.type(screen.getByLabelText('Current limit (A)'), '20,5')
    expect(within(preview).getByRole('img')).toHaveAccessibleName('Rack draft, 48 U, U1 at the top')
    expect(preview).toHaveTextContent('20.5 A')
    await user.clear(screen.getByLabelText('Height (U)'))
    await user.type(screen.getByLabelText('Height (U)'), '0')
    expect(within(preview).queryByRole('img')).not.toBeInTheDocument()
    expect(preview).toHaveTextContent('Enter a height from 1 to 100 U')
  })

  it('on edit, warns when a smaller height would cut off units in use, and still sends row_version', async () => {
    const posts: { path: string; body: unknown }[] = []
    stub({ '/api/v1/sites': page([site]), '/api/v1/rooms': page([]), '/api/v1/racks/k1/elevation': { rack, placements: [placement], reservations: [], non_rack_devices: [], free_u: 40 } }, posts)
    wrap(<RackDialog rack={rack} onClose={() => {}} />)
    const user = userEvent.setup()
    const preview = screen.getByRole('region', { name: 'Preview' })
    expect(await within(preview).findByRole('img')).toBeInTheDocument()
    expect(preview).toHaveTextContent('Proposed changes, not saved')
    await user.clear(screen.getByLabelText('Height (U)'))
    await user.type(screen.getByLabelText('Height (U)'), '40')
    expect(within(preview).getByRole('alert')).toHaveTextContent('Units up to U41 are in use')
    expect(within(preview).getByRole('img')).toHaveAccessibleName('Rack A01, 42 U, U1 at the bottom')
    expect(preview).toHaveTextContent('saved height 42 U with its current contents')
    await user.click(screen.getByRole('button', { name: 'Save changes' }))
    await waitFor(() => expect(posts).toHaveLength(1))
    expect(posts[0]!.body).toMatchObject({ row_version: 3, height_u: 40 })
  })

  it('does not draw an empty rack when the current contents fail to load', async () => {
    stub({ '/api/v1/sites': page([site]), '/api/v1/rooms': page([]) })
    wrap(<RackDialog rack={rack} onClose={() => {}} />)
    expect(await screen.findByText(/current contents could not be loaded/)).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: 'Preview' })).queryByRole('img')).not.toBeInTheDocument()
  })
})

describe('placement editor', () => {
  const device = {
    id: 'd9', name: 'srv-09', site_id: 's1', site_code: 'DC1', type_id: 't1', manufacturer_name: 'Dell', type_model: 'R640', category: 'server', type_height_u: 2, type_depth: 'full',
    lifecycle: 'planned', asset_tag: null, serial_number: null, serial_verified: false, owner_label: null, mounting_note: null, notes: null, archived_at: null, row_version: 7, placement: null,
    created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z'
  } as unknown as Device

  it('draws the requested position on the real rack and enables confirm only after the server check', async () => {
    const posts: { path: string; body: unknown }[] = []
    stub({ '/api/v1/racks': page([rack]), '/api/v1/racks/k1/elevation': { rack, placements: [placement], reservations: [], non_rack_devices: [], free_u: 40 } }, posts)
    wrap(<MoveDialog device={device} rackId="k1" onClose={() => {}} />)
    const user = userEvent.setup()
    const preview = screen.getByRole('region', { name: 'Preview' })
    expect(await within(preview).findByText('Choose a rack and enter the start U to check placement.')).toBeInTheDocument()
    const confirm = screen.getByRole('button', { name: 'Confirm installation' })
    expect(confirm).toBeDisabled()
    await user.type(screen.getByLabelText('Start U (lowest U)'), '5')
    expect(await within(preview).findByText(/Preview: no conflicts/, undefined, { timeout: 3000 })).toBeInTheDocument()
    expect(within(preview).getByRole('img')).toHaveAccessibleName('Rack A01, front face, proposed U5 to U6')
    expect(posts.at(-1)).toMatchObject({ path: '/api/v1/devices/d9/placements', body: { start_u: 5, dry_run: true, row_version: 7 } })
    expect(confirm).toBeEnabled()
    await user.type(screen.getByLabelText('Start U (lowest U)'), '0')
    expect(confirm).toBeDisabled()
    expect(within(preview).getByText('Checking placement…')).toBeInTheDocument()
  })
})
