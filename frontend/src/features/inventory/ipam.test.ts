import { describe, expect, it } from 'vitest'
import { ApiError, type Prefix } from '@/api/client'
import { errorText } from '@/features/auth/messages'
import {
  buildTree, formatBig, formatPercent, groupByVrf, membershipPayload, networkTypeLabel, validateAddress, validateMembership, validatePrefix, validateVlan, validateVrf
} from './ipam'

const prefix = (id: string, network: string, parent: string | null, over: Partial<Prefix> = {}): Prefix => ({
  id, vrf_id: 'v1', vrf_name: 'Global', network, family: 4, site_id: null, site_code: null, parent_id: parent, status: 'active', role: null, description: null,
  child_count: 0, address_count: 0, row_version: 1, created_at: '2026-12-10T00:00:00Z', ...over
})

describe('formatBig', () => {
  it('keeps every digit of an IPv6 /32 size and never rounds', () => {
    const b = formatBig('79228162514264337593543950336')
    expect(b.exact.replace(/\D/g, '')).toBe('79228162514264337593543950336')
    expect(b.compact).toBe('about 7.92 × 10^28')
  })
  it('groups small values without a compact form', () => {
    expect(formatBig('254').exact).toBe('254')
    expect(formatBig('1048576').exact).toBe('1,048,576')
    expect(formatBig('1048576').compact).toBeNull()
    expect(formatBig('999999999999999').compact).toBeNull()
    expect(formatBig('1000000000000000').compact).not.toBeNull()
  })
  it('shows a dash for missing and returns odd input unchanged', () => {
    expect(formatBig(null).exact).toBe('—')
    expect(formatBig('').exact).toBe('—')
    expect(formatBig('12x').exact).toBe('12x')
  })
  it('keeps zero as 0 because it is a real count', () => {
    expect(formatBig('0').exact).toBe('0')
  })
  it('formats percent and null', () => {
    expect(formatPercent(null)).toBe('—')
    expect(formatPercent(12.5)).toBe('12.5%')
  })
})

describe('buildTree', () => {
  const items = [prefix('a', '10.0.0.0/8', null), prefix('b', '10.1.0.0/16', 'a'), prefix('c', '10.1.2.0/24', 'b'), prefix('d', '10.2.0.0/16', 'a'), prefix('e', '192.0.2.0/24', null)]
  it('puts children after their parent with increasing depth', () => {
    expect(buildTree(items).map(r => [r.prefix.id, r.depth])).toEqual([['a', 0], ['b', 1], ['c', 2], ['d', 1], ['e', 0]])
  })
  it('shows a prefix as a root when its parent is filtered out', () => {
    expect(buildTree(items.filter(p => p.id !== 'a')).map(r => [r.prefix.id, r.depth])).toEqual([['b', 0], ['c', 1], ['d', 0], ['e', 0]])
  })
  it('does not loop on bad parent data', () => {
    const rows = buildTree([prefix('x', '10.0.0.0/8', 'y'), prefix('y', '10.1.0.0/16', 'x')])
    expect(rows.length).toBeLessThanOrEqual(2)
  })
  it('groups per VRF with the default first', () => {
    const g = groupByVrf([prefix('a', '10.0.0.0/8', null, { vrf_id: 'v2', vrf_name: 'Alpha' }), prefix('b', '10.0.0.0/8', null)], 'v1')
    expect(g.map(x => x.vrfName)).toEqual(['Global', 'Alpha'])
  })
})

describe('validation', () => {
  it('prefix needs a CIDR on create only', () => {
    const base = { vrf_id: '', network: '', site_id: '', status: 'active' as const, role: '', description: '' }
    expect(validatePrefix(base, 'create').ok).toBe(false)
    expect(validatePrefix({ ...base, network: '192.0.2.0' }, 'create').ok).toBe(false)
    const ok = validatePrefix({ ...base, network: ' 2001:db8::/32 ' }, 'create')
    expect(ok.ok && ok.value).toMatchObject({ network: '2001:db8::/32', vrf_id: null, site_id: null, role: null })
    expect(validatePrefix(base, 'edit').ok).toBe(true)
  })
  it('address must be a bare IP', () => {
    const base = { vrf_id: '', address: '', status: 'active' as const, description: '' }
    expect(validateAddress(base, 'create').ok).toBe(false)
    expect(validateAddress({ ...base, address: '192.0.2.10/24' }, 'create').ok).toBe(false)
    expect(validateAddress({ ...base, address: '192.0.2.10' }, 'create').ok).toBe(true)
  })
  it('vlan id is 1..4094 on create', () => {
    for (const vid of ['0', '4095', 'x', '']) expect(validateVlan({ vid, name: 'n', description: '' }, 'create').ok).toBe(false)
    expect(validateVlan({ vid: '4094', name: 'n', description: '' }, 'create').ok).toBe(true)
    expect(validateVlan({ vid: '', name: 'n', description: '' }, 'edit').ok).toBe(true)
  })
  it('vrf needs a name', () => {
    expect(validateVrf({ name: ' ', description: '' }).ok).toBe(false)
  })
  it('allows at most one untagged VLAN', () => {
    expect(validateMembership({ a: 'untagged', b: 'tagged', c: 'tagged' })).toBeNull()
    expect(validateMembership({ a: 'untagged', b: 'untagged' })).toMatch(/at most one untagged VLAN/)
    expect(membershipPayload({ a: 'tagged' })).toEqual([{ vlan_id: 'a', mode: 'tagged' }])
  })
})

describe('IPAM error codes', () => {
  const codes = ['prefix_exists', 'address_taken', 'address_no_prefix', 'address_unusable', 'address_site_mismatch', 'prefix_conflicts_addresses', 'prefix_site_conflict',
    'prefix_has_children', 'prefix_has_addresses', 'prefix_not_active', 'prefix_not_leaf', 'prefix_full', 'allocation_contended', 'vrf_name_taken', 'vrf_not_empty',
    'vrf_default_protected', 'vlan_vid_taken', 'vlan_in_use', 'vlan_site_mismatch', 'vlan_not_found', 'interface_has_addresses', 'interface_changed', 'device_has_addresses', 'site_decommissioned']
  it.each(codes)('%s maps to curated English text', code => {
    const t = errorText(new ApiError(409, code, 'English text', 'r'))
    expect(t).not.toContain(code)
    expect(t).not.toBe('English text')
  })
  it('maps validation field errors', () => {
    expect(errorText(new ApiError(422, 'validation_failed', 'x', 'r', 'network'))).toMatch(/CIDR/)
    expect(errorText(new ApiError(422, 'validation_failed', 'x', 'r', 'vid'))).toMatch(/4094/)
  })
})

describe('networkTypeLabel (ADR-0014)', () => {
  it('names the three known network types and keeps older free text', () => {
    expect(networkTypeLabel('ipmi')).toBe('IPMI')
    expect(networkTypeLabel('internet')).toBe('Internet')
    expect(networkTypeLabel('local')).toBe('Local')
    expect(networkTypeLabel('produksi')).toBe('produksi')
    expect(networkTypeLabel(null)).toBe('—')
  })
})
