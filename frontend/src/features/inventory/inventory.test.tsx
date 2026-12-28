import { beforeEach, describe, expect, it, vi } from 'vitest'
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MemoryRouter } from 'react-router'
import type { Device, ElevationPlacement, InventoryImport } from '@/api/client'
import { RackElevationSvg } from './RackElevationSvg'
import { ImportDialog, issueText, PreviewTable } from './ImportDialog'
import { MoveDialog } from './MoveDialog'
import { archiveConfirmed } from './DeviceDetailPage'
import { DeviceLocation } from './DevicesPage'
import { RackUsage } from './RacksPage'

const wrap = (ui: React.ReactNode) => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(<QueryClientProvider client={client}><MemoryRouter>{ui}</MemoryRouter></QueryClientProvider>)
}

const placement = (over: Partial<ElevationPlacement> = {}): ElevationPlacement => ({
  placement_id: 'p1', device_id: 'd1', device_name: 'srv-01', lifecycle: 'active', asset_tag: null, manufacturer_name: 'Example', type_model: 'M1',
  category: 'server', start_u: 10, height_u: 2, face: 'full', ...over
})
const rack = { code: 'A01', name: 'Rack A01', height_u: 12, numbering: 'bottom_up' as const }

describe('RackElevationSvg', () => {
  it('draws U labels top to bottom and every placement as a named, focusable button', async () => {
    const onSelect = vi.fn()
    const { container } = render(<RackElevationSvg rack={rack} placements={[placement()]} reservations={[]} lane="front" onSelect={onSelect} />)
    const labels = [...container.querySelectorAll('.elev-u')].map(n => n.textContent)
    expect(labels).toEqual(['12', '11', '10', '9', '8', '7', '6', '5', '4', '3', '2', '1'])
    const button = screen.getByRole('button', { name: /srv-01.*Active.*U10 to U11/ })
    expect(button).toHaveAttribute('tabindex', '0')
    button.focus()
    await userEvent.keyboard('{Enter}')
    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ device_id: 'd1' }))
  })
  it('scales through a viewBox and has no fixed pixel width', () => {
    const { container } = render(<RackElevationSvg rack={rack} placements={[]} reservations={[]} lane="rear" onSelect={() => {}} />)
    const svg = container.querySelector('svg')
    expect(svg?.getAttribute('viewBox')).toMatch(/^0 0 360 \d+$/)
    expect(svg?.hasAttribute('width')).toBe(false)
    expect(screen.getByRole('group', { name: 'Rack A01 elevation, rear face' })).toBeInTheDocument()
  })
  it('shows a half-depth rear device on the rear face only, with a faint note on the front', () => {
    const items = [placement({ face: 'rear' })]
    const { rerender } = render(<RackElevationSvg rack={rack} placements={items} reservations={[]} lane="front" onSelect={() => {}} />)
    expect(screen.queryByRole('button', { name: /srv-01/ })).not.toBeInTheDocument()
    expect(screen.getByText(/Rear face: srv-01/)).toBeInTheDocument()
    rerender(<RackElevationSvg rack={rack} placements={items} reservations={[]} lane="rear" onSelect={() => {}} />)
    expect(screen.getByRole('button', { name: /srv-01/ })).toBeInTheDocument()
  })
  it('labels reservations as reserved, distinct from devices', () => {
    render(<RackElevationSvg rack={rack} placements={[]} reservations={[{ id: 'r', rack_id: 'k', start_u: 3, height_u: 2, face: 'full', reason: 'Procurement', expires_at: null, status: 'active', created_at: '2026-12-01T00:00:00Z' }]} lane="front" onSelect={() => {}} />)
    expect(screen.getByRole('img', { name: /Reserved, U3, 2 U high, Procurement/ })).toBeInTheDocument()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })
})

describe('rack usage and device location text', () => {
  it('prints exact used, reserved and free numbers', () => {
    render(<RackUsage rack={{ height_u: 42, used_u: 10, reserved_u: 4 }} />)
    expect(document.body).toHaveTextContent('10 U used / 42 U28 U free4 U reserved')
    expect([...document.querySelectorAll<HTMLElement>('.occupancy-bar i')].map(i => i.className)).toEqual(['used', 'reserved'])
  })
  it('draws no bar when the counters do not fit the rack', () => {
    render(<RackUsage rack={{ height_u: 42, used_u: 40, reserved_u: 4 }} />)
    expect(document.body).toHaveTextContent('40 U used / 42 U')
    expect(document.body).not.toHaveTextContent('free')
    expect(document.querySelector('.occupancy-bar')).toBeNull()
  })
  it('shows rack and U range, the mounting note, or that it is not installed', () => {
    const base = { placement: null, mounting_note: null }
    const deviceLocation = (d: React.ComponentProps<typeof DeviceLocation>['device']) => { const { container, unmount } = render(<DeviceLocation device={d} />); const t = container.textContent; unmount(); return t }
    expect(deviceLocation(base)).toBe('Not installed')
    expect(deviceLocation({ ...base, mounting_note: 'Left PDU' })).toBe('Left PDU')
    expect(deviceLocation({ mounting_note: null, placement: { rack_id: 'k', rack_code: 'A01', rack_name: 'x', room_code: 'R', start_u: 4, height_u: 2, face: 'full' } })).toBe('A01U4 to U5')
  })
  it('requires the exact device name for archive confirmation', () => {
    expect(archiveConfirmed('srv-01', 'srv-01')).toBe(true)
    expect(archiveConfirmed('srv-0', 'srv-01')).toBe(false)
    expect(archiveConfirmed('', 'srv-01')).toBe(false)
  })
})

const staged: InventoryImport = {
  id: 'imp-1', status: 'previewed', created_at: '2026-12-10T00:00:00Z', expires_at: '2026-12-10T01:00:00Z', committed_at: null,
  summary: { total: 3, create: 1, update: 0, unchanged: 0, invalid: 2 },
  rows: [
    { row: 1, action: 'create', name: 'srv-new', site_code: 'DC1', asset_tag: 'AT-1', issues: [], changed_fields: [], applied: false, outcome: null },
    { row: 2, action: 'invalid', name: 'srv-bad', site_code: 'XX', asset_tag: null, issues: [{ field: 'site_code', code: 'unknown_site', message: 'English text' }], changed_fields: [], applied: false, outcome: null },
    { row: 3, action: 'invalid', name: 'srv-odd', site_code: 'DC1', asset_tag: null, issues: [{ field: 'start_u', code: 'brand_new_code', message: 'English text' }], changed_fields: [], applied: false, outcome: null }
  ]
}

describe('import preview', () => {
  it('renders issues in English and only offers valid rows for selection', () => {
    render(<PreviewTable rows={staged.rows} selected={new Set([1])} onToggle={() => {}} />)
    const table = screen.getByRole('table', { name: 'Import preview' })
    expect(within(table).getByText('Column site_code: Site not found or outside your scope.')).toBeInTheDocument()
    expect(within(table).getByText('Column start_u: issue brand_new_code')).toBeInTheDocument()
    expect(within(table).queryByText('English text')).not.toBeInTheDocument()
    expect(within(table).getByRole('checkbox', { name: 'Apply row 1' })).toBeChecked()
    expect(within(table).queryByRole('checkbox', { name: 'Apply row 2' })).not.toBeInTheDocument()
  })
  it('maps issue codes to text', () => {
    expect(issueText({ field: 'model', code: 'unknown_device_type', message: 'x' })).toMatch(/Device type does not exist/)
    expect(issueText({ field: 'lifecycle', code: 'validation_failed', message: 'x' })).toBe('Column lifecycle: Status is set by installation and hostname. Leave lifecycle empty or planned.')
  })
})

function stubFetch(handler: (path: string, init: RequestInit) => { status: number; body?: unknown }) {
  const fn = vi.fn(async (input: string, init: RequestInit = {}) => {
    const r = handler(input, init)
    return new Response(JSON.stringify(r.body ?? null), { status: r.status, headers: { 'Content-Type': 'application/json' } })
  })
  vi.stubGlobal('fetch', fn)
  return fn
}

beforeEach(() => { vi.unstubAllGlobals() })

describe('ImportDialog', () => {
  it('sends the CSV as text/csv, then commits only the selected rows with an idempotency key', async () => {
    const calls: { path: string; init: RequestInit }[] = []
    stubFetch((path, init) => {
      calls.push({ path, init })
      if (path === '/api/v1/imports/inventory') return { status: 201, body: staged }
      if (path === '/api/v1/imports/imp-1/commit') return { status: 200, body: { ...staged, status: 'committed', rows: staged.rows.map(r => ({ ...r, outcome: r.row === 1 ? 'created' : 'skipped' })) } }
      return { status: 404, body: { error: { code: 'not_found', message: 'x', request_id: 'r' } } }
    })
    const user = userEvent.setup()
    wrap(<ImportDialog onClose={() => {}} />)
    const file = new File(['site_code,name\nDC1,srv-new\n'], 'devices.csv', { type: 'text/csv' })
    await user.upload(screen.getByLabelText('CSV file'), file)
    expect(await screen.findByRole('table', { name: 'Import preview' })).toBeInTheDocument()
    const stage = calls.find(c => c.path === '/api/v1/imports/inventory')!
    expect((stage.init.headers as Record<string, string>)['Content-Type']).toBe('text/csv')
    expect(stage.init.body).toBe('site_code,name\nDC1,srv-new\n')
    expect(calls.some(c => c.path.endsWith('/commit'))).toBe(false)

    await user.click(screen.getByRole('button', { name: 'Apply 1 selected row' }))
    const result = await screen.findByRole('table', { name: 'Import results' })
    expect(within(result).getByText('Created')).toBeInTheDocument()
    expect(within(result).getAllByText('Skipped')).toHaveLength(2)
    const body = JSON.parse(calls.find(c => c.path.endsWith('/commit'))!.init.body as string) as { idempotency_key: string; rows: number[] }
    expect(body.rows).toEqual([1])
    expect(body.idempotency_key.length).toBeGreaterThanOrEqual(8)
  })
  it('rejects a non-CSV file before sending anything', async () => {
    const fn = stubFetch(() => ({ status: 500 }))
    const user = userEvent.setup({ applyAccept: false })
    wrap(<ImportDialog onClose={() => {}} />)
    await user.upload(screen.getByLabelText('CSV file'), new File(['x'], 'notes.txt', { type: 'text/plain' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('.csv')
    expect(fn).not.toHaveBeenCalled()
  })
})

const device = (over: Partial<Device> = {}): Device => ({
  id: 'dev-1', name: 'srv-01', hostname: null, asset_tag: null, serial_number: null, serial_verified: false, site_id: 's1', site_code: 'DC1', type_id: 't1',
  manufacturer_name: 'Example', type_model: 'M1', category: 'server', type_height_u: 2, type_depth: 'full', lifecycle: 'active', owner_label: null,
  mounting_note: null, notes: null, archived_at: null, row_version: 4, placement: null, created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z', ...over
})

describe('MoveDialog dry run', () => {
  const racks = { items: [{ id: 'k1', site_id: 's1', room_id: 'r1', room_code: 'R1', room_name: 'Room', code: 'A01', name: 'Rack A01', height_u: 42, status: 'active', row_version: 1, used_u: 0, reserved_u: 0, device_count: 0, rated_power_w: null, width_mm: null, depth_mm: null, numbering: 'bottom_up', created_at: '2026-12-01T00:00:00Z' }], next_cursor: null }

  it('previews conflicts from the 409, never commits on input, and commits only on confirm', async () => {
    const placeCalls: { dry_run: boolean; start_u: number }[] = []
    const occupied = true
    stubFetch((path, init) => {
      if (path.startsWith('/api/v1/racks')) return { status: 200, body: racks }
      if (path === '/api/v1/devices/dev-1/placements') {
        const body = JSON.parse(init.body as string) as { dry_run: boolean; start_u: number }
        placeCalls.push(body)
        if (body.start_u === 10 && occupied) return { status: 409, body: { error: { code: 'rack_occupied', message: 'x', request_id: 'r', details: { conflicts: [{ face: 'full', start_u: 10, end_u: 11, device_id: 'd9', device_name: 'srv-09' }] } } } }
        return { status: 200, body: { dry_run: body.dry_run, kind: null, device: null } }
      }
      return { status: 404, body: { error: { code: 'not_found', message: 'x', request_id: 'r' } } }
    })
    const user = userEvent.setup()
    wrap(<MoveDialog device={device()} onClose={() => {}} />)
    await screen.findByRole('option', { name: /A01/ })
    await user.selectOptions(screen.getByLabelText('Destination rack'), 'k1')
    await user.type(screen.getByLabelText('Start U (lowest U)'), '10')
    const alert = await screen.findByRole('alert', {}, { timeout: 3000 })
    expect(alert).toHaveTextContent('The requested rack units are already occupied.')
    expect(within(alert).getByText(/U10 to U11.*device srv-09/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Confirm installation' })).toBeDisabled()
    expect(placeCalls.every(c => c.dry_run)).toBe(true)

    const start = screen.getByLabelText('Start U (lowest U)')
    await user.clear(start)
    await user.type(start, '20')
    expect(await screen.findByText(/no conflicts/, {}, { timeout: 3000 })).toBeInTheDocument()
    expect(placeCalls.every(c => c.dry_run)).toBe(true)
    await user.type(screen.getByLabelText('Reason'), 'Initial installation')
    await user.click(screen.getByRole('button', { name: 'Confirm installation' }))
    await waitFor(() => expect(placeCalls.some(c => !c.dry_run)).toBe(true))
    expect(placeCalls.filter(c => !c.dry_run)).toHaveLength(1)
  })
})
