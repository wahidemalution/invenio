import type { ReactNode } from 'react'
import type { Cable, IpamStatus, PrefixUtilization } from '@/api/client'
import { EditorNotice, EditorPreview, PreviewCard } from '@/components/editor/SplitEditor'
import { Fact, Facts } from '@/components/layout/Facts'
import { Status } from '@/components/status/Status'
import { cableStatusLabel } from './cables'
import { formatBig, formatPercent, ipamStatusLabel, ipamStatusTone, looksLikeCidr, looksLikeIp, networkTypeLabel } from './ipam'

const NONE = '—'
const text = (v: string) => v.trim() || NONE
const family = (v: string, ok: boolean) => ok ? (v.includes(':') ? 'IPv6' : 'IPv4') : NONE
const empty = (label: string) => <span className="preview-empty">{label}</span>

function IpStatus({ value }: { value: IpamStatus }) {
  return <Status tone={ipamStatusTone[value]}>{ipamStatusLabel[value]}</Status>
}

/** Prefix draft. Counts come only from data the page already loaded for this prefix; nothing is estimated. */
export function PrefixPreview({ network, vrf, site, status, role, description, editing, addressCount, utilization }: {
  network: string; vrf: string | null; site: string | null; status: IpamStatus; role: string; description: string
  editing: boolean; addressCount?: number; utilization?: PrefixUtilization
}) {
  const cidr = network.trim()
  return <EditorPreview state={editing ? 'Proposed changes, not saved' : 'Draft, not saved'}>
    <PreviewCard title={cidr ? <span className="mono">{cidr}</span> : empty('New prefix')} subtitle={`VRF ${vrf ?? NONE}`} status={<IpStatus value={status} />}>
      <Facts label="Prefix preview">
        <Fact label="Site">{site ?? NONE}</Fact>
        <Fact label="IP family">{family(cidr, looksLikeCidr(cidr))}</Fact>
        <Fact label="Network type">{networkTypeLabel(role.trim() || null)}</Fact>
        <Fact label="Parent prefix">{editing ? 'Unchanged' : 'Chosen by the server'}</Fact>
        {addressCount !== undefined && <Fact label="Addresses recorded">{addressCount}</Fact>}
        {utilization && <Fact label="Occupied">{`${formatPercent(utilization.used_percent)} of ${formatBig(utilization.usable).exact} usable`}</Fact>}
        <Fact label="Description" wide>{text(description)}</Fact>
      </Facts>
    </PreviewCard>
  </EditorPreview>
}

/** Allocation request: the target prefix and binding. The address itself is unknown until the server answers. */
export function AllocatePreview({ network, vrf, site, device, iface, description }: {
  network: string; vrf: string; site: string; device: string | null; iface: string | null; description: string
}) {
  return <EditorPreview state="Request, not saved">
    <PreviewCard title={<span className="mono">{network}</span>} subtitle={`VRF ${vrf}`}>
      <Facts label="Allocation preview">
        <Fact label="Site">{site}</Fact>
        <Fact label="Address">Assigned by the server</Fact>
        <Fact label="Device">{device ?? NONE}</Fact>
        <Fact label="Interface">{iface ?? NONE}</Fact>
        <Fact label="Description" wide>{text(description)}</Fact>
      </Facts>
      <EditorNotice title="The server picks the lowest free usable address.">DNS, DHCP and routing are not changed.</EditorNotice>
    </PreviewCard>
  </EditorPreview>
}

/** Address › Prefix › Device / Interface. On create the prefix is found by the server, so it is not guessed here. */
export function AddressPreview({ address, vrf, prefix, status, description, binding, editing }: {
  address: string; vrf: string | null; prefix: string | null; status: IpamStatus; description: string; binding: ReactNode; editing: boolean
}) {
  const ip = address.trim()
  return <EditorPreview state={editing ? 'Proposed changes, not saved' : 'Draft, not saved'}>
    <PreviewCard title={ip ? <span className="mono">{ip}</span> : empty('New IP address')} subtitle={`VRF ${vrf ?? NONE}`} status={<IpStatus value={status} />}>
      <Facts label="Address preview">
        <Fact label="IP family">{family(ip, looksLikeIp(ip) && !ip.includes('/'))}</Fact>
        <Fact label="Prefix">{prefix ? <span className="mono">{prefix}</span> : 'Found by the server from the VRF'}</Fact>
        <Fact label="Device / interface" wide>{binding}</Fact>
        <Fact label="Description" wide>{text(description)}</Fact>
      </Facts>
    </PreviewCard>
  </EditorPreview>
}

export function VrfPreview({ name, description, isDefault, prefixCount, editing }: { name: string; description: string; isDefault?: boolean; prefixCount?: number; editing: boolean }) {
  return <EditorPreview state={editing ? 'Proposed changes, not saved' : 'Draft, not saved'}>
    <PreviewCard title={name.trim() || empty('New VRF')} subtitle="VRF" status={isDefault ? <Status tone="healthy">Default</Status> : undefined}>
      <Facts label="VRF preview">
        {prefixCount !== undefined && <Fact label="Prefixes">{prefixCount}</Fact>}
        <Fact label="Description" wide>{text(description)}</Fact>
      </Facts>
    </PreviewCard>
  </EditorPreview>
}

export function VlanPreview({ vid, name, scope, description, interfaceCount, editing }: {
  vid: string; name: string; scope: string | null; description: string; interfaceCount?: number; editing: boolean
}) {
  const id = /^\d+$/.test(vid.trim()) && Number(vid) >= 1 && Number(vid) <= 4094 ? vid.trim() : null
  return <EditorPreview state={editing ? 'Proposed changes, not saved' : 'Draft, not saved'}>
    <PreviewCard title={id ? `VLAN ${id}` : empty('New VLAN')} subtitle={name.trim() || 'No name yet'}>
      <Facts label="VLAN preview">
        <Fact label="Site">{scope ?? NONE}</Fact>
        {interfaceCount !== undefined && <Fact label="Interfaces">{interfaceCount}</Fact>}
        <Fact label="Description" wide>{text(description)}</Fact>
      </Facts>
    </PreviewCard>
  </EditorPreview>
}

export interface CableEndDraft { device: string | null; iface: string | null }

const endText = (e: CableEndDraft) => e.device ? `${e.device} : ${e.iface ?? NONE}` : NONE

/** Two recorded endpoints. This is the record, not a link check. */
export function CablePreview({ a, b, label, status, site, editing }: {
  a: CableEndDraft; b: CableEndDraft; label: string; status: Cable['status']; site: string | null; editing: boolean
}) {
  return <EditorPreview state={editing ? 'Proposed changes, not saved' : 'Draft, not saved'}>
    <PreviewCard title={label.trim() || empty('Unlabeled cable')} subtitle={site ?? 'No site selected'}
      status={<Status tone={status === 'connected' ? 'healthy' : 'unknown'}>{cableStatusLabel[status]}</Status>}>
      <Facts label="Cable preview">
        <Fact label="Connection" wide>{endText(a)} ↔ {endText(b)}</Fact>
      </Facts>
      <p className="hw-caption">A cable record, not proof of a working link.</p>
    </PreviewCard>
  </EditorPreview>
}
