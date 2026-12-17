import type { InterfaceVlan, IpamStatus, Prefix } from '@/api/client'
import { type FieldErrors, type Validation } from './forms'

export const ipamStatusLabel: Record<IpamStatus, string> = { active: 'Active', reserved: 'Reserved', deprecated: 'Deprecated' }
export const ipamStatusTone = { active: 'healthy', reserved: 'warning', deprecated: 'unknown' } as const
export const ipamStatusOptions = (Object.keys(ipamStatusLabel) as IpamStatus[]).map(value => ({ value, label: ipamStatusLabel[value] }))

/** Network types the owner records (ADR-0014), stored in the prefix role. */
export const networkTypes = [{ value: 'ipmi', label: 'IPMI' }, { value: 'internet', label: 'Internet' }, { value: 'local', label: 'Local' }]

/** Known type by its label; older free-text roles as written; none as a dash. */
export function networkTypeLabel(role: string | null): string {
  if (!role) return '—'
  return networkTypes.find(t => t.value === role)?.label ?? role
}

const group = new Intl.NumberFormat('en-GB')

export interface BigText {
  /** Exact value, digits grouped. Never rounded. */
  exact: string
  /** Scientific form shown only as secondary text, for values over 15 digits. */
  compact: string | null
}

/**
 * Formats a decimal string without ever passing through Number, so IPv6
 * counts keep every digit. Anything that is not plain digits is returned
 * unchanged rather than guessed at.
 */
export function formatBig(value: string | null | undefined): BigText {
  if (value === null || value === undefined || value === '') return { exact: '—', compact: null }
  if (!/^\d+$/.test(value)) return { exact: value, compact: null }
  const digits = value.replace(/^0+(?=\d)/, '')
  const exact = group.format(BigInt(digits))
  if (digits.length <= 15) return { exact, compact: null }
  const exp = digits.length - 1
  const mantissa = `${digits[0]}.${digits.slice(1, 3)}`
  return { exact, compact: `about ${mantissa} × 10^${exp}` }
}

export function formatPercent(p: number | null): string {
  return p === null ? '—' : `${new Intl.NumberFormat('en-GB', { minimumFractionDigits: 0, maximumFractionDigits: 2 }).format(p)}%`
}

export interface TreeRow { prefix: Prefix; depth: number }

/**
 * Orders prefixes so every child follows its parent, with an indent depth
 * from parent_id. A prefix whose parent is not in the list (filtered out or
 * out of scope) is shown as a root. The API's network order is kept among siblings.
 */
export function buildTree(items: Prefix[]): TreeRow[] {
  const ids = new Set(items.map(p => p.id))
  const children = new Map<string, Prefix[]>()
  const roots: Prefix[] = []
  for (const p of items) {
    if (p.parent_id && ids.has(p.parent_id)) {
      const list = children.get(p.parent_id) ?? []
      list.push(p)
      children.set(p.parent_id, list)
    } else roots.push(p)
  }
  const out: TreeRow[] = []
  const seen = new Set<string>()
  const walk = (p: Prefix, depth: number) => {
    if (seen.has(p.id)) return
    seen.add(p.id)
    out.push({ prefix: p, depth })
    for (const c of children.get(p.id) ?? []) walk(c, depth + 1)
  }
  for (const r of roots) walk(r, 0)
  return out
}

/** Groups tree rows per VRF, default VRF first, then by name. */
export function groupByVrf(items: Prefix[], defaultVrfId?: string): { vrfId: string; vrfName: string; rows: TreeRow[] }[] {
  const byVrf = new Map<string, Prefix[]>()
  for (const p of items) byVrf.set(p.vrf_id, [...(byVrf.get(p.vrf_id) ?? []), p])
  return [...byVrf.entries()]
    .map(([vrfId, list]) => ({ vrfId, vrfName: list[0]?.vrf_name ?? '', rows: buildTree(list) }))
    .sort((a, b) => (a.vrfId === defaultVrfId ? -1 : b.vrfId === defaultVrfId ? 1 : a.vrfName.localeCompare(b.vrfName)))
}

const nullable = (v: string) => v.trim() === '' ? null : v.trim()
const tooLong = (e: FieldErrors, k: string, v: string, max: number, label: string) => { if ([...v.trim()].length > max) e[k] = `${label} must be at most ${max} characters.` }

/** Loose shape check only; the server is the authority on canonical CIDR. */
export const looksLikeCidr = (s: string) => /^[0-9a-fA-F:.]+\/\d{1,3}$/.test(s.trim()) && (s.includes('.') || s.includes(':'))
export const looksLikeIp = (s: string) => /^[0-9a-fA-F:.]+$/.test(s.trim()) && (s.includes('.') || s.includes(':'))

export interface PrefixFormValues { vrf_id: string; network: string; site_id: string; status: IpamStatus; role: string; description: string }

export function validatePrefix(v: PrefixFormValues, mode: 'create' | 'edit'): Validation<{
  vrf_id: string | null; network: string; site_id: string | null; status: IpamStatus; role: string | null; description: string | null
}> {
  const errors: FieldErrors = {}
  if (mode === 'create' && !looksLikeCidr(v.network)) errors.network = 'Prefix must use CIDR notation, for example 192.0.2.0/24 or 2001:db8::/32.'
  tooLong(errors, 'role', v.role, 64, 'Role')
  tooLong(errors, 'description', v.description, 200, 'Description')
  if (Object.keys(errors).length) return { ok: false, errors }
  return { ok: true, value: { vrf_id: v.vrf_id || null, network: v.network.trim(), site_id: v.site_id || null, status: v.status, role: nullable(v.role), description: nullable(v.description) } }
}

export interface AddressFormValues { vrf_id: string; address: string; status: IpamStatus; description: string }

export function validateAddress(v: AddressFormValues, mode: 'create' | 'edit'): Validation<{ vrf_id: string | null; address: string; status: IpamStatus; description: string | null }> {
  const errors: FieldErrors = {}
  if (mode === 'create' && !looksLikeIp(v.address)) errors.address = 'Enter a single IPv4 or IPv6 address without a prefix length, for example 192.0.2.10.'
  if (mode === 'create' && v.address.includes('/')) errors.address = 'Enter the address without a prefix length. The prefix is selected automatically from the VRF.'
  tooLong(errors, 'description', v.description, 200, 'Description')
  if (Object.keys(errors).length) return { ok: false, errors }
  return { ok: true, value: { vrf_id: v.vrf_id || null, address: v.address.trim(), status: v.status, description: nullable(v.description) } }
}

export function validateVrf(v: { name: string; description: string }): Validation<{ name: string; description: string | null }> {
  const errors: FieldErrors = {}
  if (!v.name.trim()) errors.name = 'VRF name is required.'
  tooLong(errors, 'name', v.name, 64, 'Name')
  tooLong(errors, 'description', v.description, 200, 'Description')
  if (Object.keys(errors).length) return { ok: false, errors }
  return { ok: true, value: { name: v.name.trim(), description: nullable(v.description) } }
}

export function validateVlan(v: { vid: string; name: string; description: string }, mode: 'create' | 'edit'): Validation<{ vid: number; name: string; description: string | null }> {
  const errors: FieldErrors = {}
  const vid = /^\d+$/.test(v.vid.trim()) ? Number(v.vid.trim()) : Number.NaN
  if (mode === 'create' && (Number.isNaN(vid) || vid < 1 || vid > 4094)) errors.vid = 'VLAN ID must be a whole number from 1 to 4094.'
  if (!v.name.trim()) errors.name = 'VLAN name is required.'
  tooLong(errors, 'name', v.name, 64, 'Name')
  tooLong(errors, 'description', v.description, 200, 'Description')
  if (Object.keys(errors).length) return { ok: false, errors }
  return { ok: true, value: { vid: mode === 'create' ? vid : 0, name: v.name.trim(), description: nullable(v.description) } }
}

export type VlanMembership = Record<string, 'tagged' | 'untagged'>

/** At most one untagged VLAN per interface (ADR-0006 decision 9). */
export function validateMembership(m: VlanMembership): string | null {
  const untagged = Object.values(m).filter(x => x === 'untagged').length
  return untagged > 1 ? 'An interface may have at most one untagged VLAN.' : null
}

export const membershipOf = (vlans: InterfaceVlan[]): VlanMembership => Object.fromEntries(vlans.map(v => [v.vlan_id, v.mode]))
export const membershipPayload = (m: VlanMembership) => Object.entries(m).map(([vlan_id, mode]) => ({ vlan_id, mode }))
export const vlanText = (v: Pick<InterfaceVlan, 'vid' | 'name' | 'mode'>) => `VLAN ${v.vid} ${v.name} (${v.mode === 'untagged' ? 'untagged' : 'tagged'})`
