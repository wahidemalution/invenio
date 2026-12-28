import type { Cable, Interface } from '@/api/client'
import { wholeNumber, type FieldErrors, type Validation } from './forms'

export const interfaceKindLabel: Record<string, string> = {
  rj45: 'RJ45', sfp: 'SFP', sfp_plus: 'SFP+', sfp28: 'SFP28', qsfp_plus: 'QSFP+', qsfp28: 'QSFP28', bmc: 'BMC', console: 'Console', other: 'Other'
}
export const cableStatusLabel: Record<Cable['status'], string> = { planned: 'Planned', connected: 'Connected' }

export function formatSpeed(mbps: number | null): string {
  if (mbps === null) return '—'
  return mbps >= 1000 && mbps % 1000 === 0 ? `${mbps / 1000} Gbps` : `${mbps} Mbps`
}

/** "device:interface" of the far end, or null when the cable has no readable peer. */
export function peerText(i: Pick<Interface, 'cable'>): string | null {
  const peer = i.cable?.peer
  return peer ? `${peer.device_name}:${peer.interface_name}` : null
}

export interface PickerOption { value: string; label: string; disabled: boolean }

/** Picker entry for one interface. A connected one stays visible but cannot be chosen. */
export function pickerOption(i: Interface, takenElsewhere?: string): PickerOption {
  const base = `${i.name} (${interfaceKindLabel[i.kind] ?? i.kind})`
  if (i.cable) {
    const peer = peerText(i)
    return { value: i.id, label: `${base}, already connected${peer ? ` to ${peer}` : ''}`, disabled: true }
  }
  if (takenElsewhere === i.id) return { value: i.id, label: `${base}, selected at the other end`, disabled: true }
  return { value: i.id, label: base, disabled: false }
}

export interface InterfaceFormValues { name: string; kind: string; speed_mbps: string; mac_address: string; description: string; enabled: boolean }

export function validateInterface(v: InterfaceFormValues): Validation<{
  name: string; kind: 'rj45'; enabled: boolean; mac_address: string | null; speed_mbps: number | null; description: string | null
}> {
  const errors: FieldErrors = {}
  const name = v.name.trim()
  if (!name) errors.name = 'Interface name is required.'
  else if ([...name].length > 64) errors.name = 'Name must be at most 64 characters.'
  const speed = wholeNumber(v.speed_mbps)
  if (speed !== null && (Number.isNaN(speed) || speed < 1)) errors.speed_mbps = 'Speed must be a positive whole number in Mbps, or empty.'
  if ([...v.description.trim()].length > 200) errors.description = 'Description must be at most 200 characters.'
  if (Object.keys(errors).length) return { ok: false, errors }
  const mac = v.mac_address.trim()
  const desc = v.description.trim()
  return { ok: true, value: { name, kind: v.kind as 'rj45', enabled: v.enabled, mac_address: mac === '' ? null : mac, speed_mbps: speed, description: desc === '' ? null : desc } }
}

export function validateCable(v: { a: string; b: string; label: string }): Validation<{ a_interface_id: string; b_interface_id: string; label: string | null }> {
  const errors: FieldErrors = {}
  if (!v.a) errors.a = 'Select an interface at end A.'
  if (!v.b) errors.b = 'Select an interface at end B.'
  if (v.a && v.a === v.b) errors.b = 'Ends A and B must use different interfaces.'
  if ([...v.label.trim()].length > 100) errors.label = 'Label must be at most 100 characters.'
  if (Object.keys(errors).length) return { ok: false, errors }
  const label = v.label.trim()
  return { ok: true, value: { a_interface_id: v.a, b_interface_id: v.b, label: label === '' ? null : label } }
}

export const cableEndText = (e: { device_name: string; interface_name: string }) => `${e.device_name}:${e.interface_name}`
