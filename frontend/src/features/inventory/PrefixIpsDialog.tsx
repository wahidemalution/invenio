import { useEffect, useId, useRef, useState, type FormEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { X } from 'lucide-react'
import { api, type IpAddress, type IpamStatus, type Prefix, type PrefixUtilization } from '@/api/client'
import { EditorSection, SplitEditor } from '@/components/editor/SplitEditor'
import { Field, FormError } from '@/components/form/Field'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { errorText } from '@/features/auth/messages'
import { AddressDialog, DeleteAddressDialog, refreshAddresses } from './AddressesPage'
import { InterfaceBinder, type BinderPick } from './InterfaceBinder'
import { formatBig, formatPercent, ipamStatusLabel, networkTypeLabel } from './ipam'
import { AddressPreview } from './networkPreviews'
import { orNone } from './shared'
import { useDebounced } from './useDebounced'

function Big({ value }: { value: string }) {
  const b = formatBig(value)
  return <>{b.exact}{b.compact && <small className="muted"> ({b.compact})</small>}</>
}

/** Counts are decimal strings, because IPv6 sizes exceed what a number holds exactly. */
const whole = (v: string | null | undefined) => v && /^\d+$/.test(v) ? BigInt(v) : null

/** Shares of the usable addresses in percent; null unless the counts add up to them. */
function shares(d: PrefixUtilization) {
  const used = whole(d.used), reserved = whole(d.reserved), available = whole(d.available), usable = whole(d.usable)
  if (used === null || reserved === null || available === null || !usable || used + reserved + available !== usable) return null
  const pct = (n: bigint) => Number(n * 10_000_000n / usable) / 100_000
  return { used: pct(used), reserved: pct(reserved) }
}

function Headline({ data }: { data: PrefixUtilization }) {
  const used = whole(data.used), reserved = whole(data.reserved), usable = whole(data.usable)
  if (used === null || reserved === null || usable === null) return <p>Utilization unavailable</p>
  if (usable === 0n) return <p>No usable addresses</p>
  return <p><Big value={String(used + reserved)} /> of <Big value={data.usable} /> usable addresses</p>
}

/** What is occupied in one prefix. The legend can be left out where something else names the colours. */
export function AddressUtilization({ data, legend = true }: { data: PrefixUtilization; legend?: boolean }) {
  const bar = shares(data)
  const usable = whole(data.usable)
  const text = (v: string) => formatBig(v).exact
  return <div className="util-summary">
    <div className="util-head">
      <div><h3>Address utilization</h3><Headline data={data} /></div>
      {data.used_percent !== null && <p title="Occupied includes used and reserved addresses."><strong>{formatPercent(data.used_percent)}</strong> <span className="muted">occupied</span></p>}
    </div>
    {bar && <div className="util-bar" role="img" aria-label={`${text(data.used)} used, ${text(data.reserved)} reserved, ${text(data.available)} available of ${text(data.usable)} usable addresses`}>
      <i className="used" style={{ width: `${bar.used}%` }} /><i className="reserved" style={{ width: `${bar.reserved}%` }} />
    </div>}
    {!bar && !!usable && <p className="muted">The reported counts do not add up to the usable addresses, so no bar is shown.</p>}
    {legend && <dl className="util-legend">
      {([['used', 'Used', data.used], ['reserved', 'Reserved', data.reserved], ['available', 'Available', data.available]] as const).map(([key, label, v]) =>
        <div key={key}><i className={key} aria-hidden="true" /><dt>{label}</dt><dd><Big value={v} /></dd></div>)}
    </dl>}
    <dl className="util-meta">
      {([['Prefix size', data.size], ['Usable', data.usable], ['Excluded', data.excluded]] as const).map(([label, v]) => <div key={label}><dt>{label}</dt><dd><Big value={v} /></dd></div>)}
    </dl>
    {!data.leaf && <p className="field-hint">Parent prefix: its address space is represented by {data.child_count} {data.child_count === 1 ? 'child prefix' : 'child prefixes'} covering <Big value={data.child_covered} /> addresses. This count is not deducted again, and addresses are allocated from child prefixes.</p>}
  </div>
}

function Failed({ query }: { query: { error: unknown; refetch: () => unknown } }) {
  return <div className="empty" role="alert">{errorText(query.error)} <Button variant="link" onClick={() => void query.refetch()}>Try again</Button></div>
}

type Tab = 'available' | IpamStatus
type Editor = { kind: 'assign'; address: string; record?: IpAddress } | { kind: 'reserve'; address: string } | { kind: 'edit' | 'delete'; record: IpAddress }

/** Gives one address to a device: a new record, or the reserved one it already has. */
function AssignDialog({ prefix, address, record, onDone, onClose }: { prefix: Prefix; address: string; record?: IpAddress; onDone: (text: string) => void; onClose: () => void }) {
  const client = useQueryClient()
  const formId = useId()
  const [description, setDescription] = useState(record?.description ?? '')
  const [deviceId, setDeviceId] = useState('')
  const [interfaceId, setInterfaceId] = useState('')
  const [pick, setPick] = useState<BinderPick>({ device: null, iface: null })
  const save = useMutation({
    mutationFn: () => {
      const body = { status: 'active' as const, description: description.trim() || null, device_id: deviceId, interface_id: interfaceId || null }
      return record ? api.updateAddress(record.id, { row_version: record.row_version, ...body }) : api.createAddress({ vrf_id: prefix.vrf_id, address, ...body })
    },
    onSuccess: a => onDone(`${a.address} is assigned to ${a.device_name}.`),
    // Somebody else may have taken it: the list behind this dialog is then out of date too.
    onSettled: () => refreshAddresses(client)
  })
  const target = pick.device ? `${pick.device}${interfaceId && pick.iface ? ` : ${pick.iface}` : ''}` : 'No device selected'
  return <SplitEditor
    title={`Assign ${address}`} description={`${prefix.site_code ?? 'Global'} · ${prefix.network}. DNS, DHCP and routing are not changed.`}
    formId={formId} busy={save.isPending} busyLabel="Assigning…" dirty={description !== (record?.description ?? '') || deviceId !== ''} onClose={onClose}
    submitLabel="Assign address" focusForm canSubmit={deviceId !== ''} footerNote={deviceId ? 'Nothing is saved until you select the button.' : 'Select a device to assign this address.'}
    preview={<AddressPreview address={address} vrf={prefix.vrf_name} prefix={prefix.network} status="active" description={description} binding={target} editing={!!record} />}>
    <form id={formId} noValidate onSubmit={(e: FormEvent) => { e.preventDefault(); if (deviceId) save.mutate() }}>
      <EditorSection title="Assign to">
        <InterfaceBinder required siteId={prefix.site_id ?? undefined} interfaceId={interfaceId} onChange={setInterfaceId} onDeviceChange={setDeviceId} onPick={setPick} idPrefix="assign" />
      </EditorSection>
      <EditorSection title="Details">
        <Field label="Description (optional)" value={description} onChange={e => setDescription(e.target.value)} maxLength={200} />
      </EditorSection>
      <FormError>{save.isError ? errorText(save.error) : ''}</FormError>
    </form>
  </SplitEditor>
}

function ReserveDialog({ prefix, address, onDone, onClose }: { prefix: Prefix; address: string; onDone: (text: string) => void; onClose: () => void }) {
  const client = useQueryClient()
  const [description, setDescription] = useState('')
  const save = useMutation({
    mutationFn: () => api.createAddress({ vrf_id: prefix.vrf_id, address, status: 'reserved', description: description.trim() || null, device_id: null, interface_id: null }),
    onSuccess: a => onDone(`${a.address} is reserved.`),
    onSettled: () => refreshAddresses(client)
  })
  return <Dialog open onOpenChange={open => { if (!open && !save.isPending) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader><DialogTitle>Reserve {address}</DialogTitle><DialogDescription>Keeps the address out of the available list until you assign or delete it.</DialogDescription></DialogHeader>
      <form className="reserve-form" noValidate onSubmit={(e: FormEvent) => { e.preventDefault(); save.mutate() }}>
        <Field label="Reserved for (optional)" value={description} onChange={e => setDescription(e.target.value)} maxLength={200} autoFocus />
        <FormError>{save.isError ? errorText(save.error) : ''}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Reserving…' : 'Reserve address'}</Button>
          <Button type="button" variant="ghost" disabled={save.isPending} onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

/** One page after another of a tab, with its loading, error and empty states and a fixed foot. */
function IpList<T>({ query, label, columns, noun, emptyText, row }: {
  query: { data?: { pages: { items: T[] }[] }; isPending: boolean; isError: boolean; error: unknown; hasNextPage: boolean; isFetchingNextPage: boolean; isFetchNextPageError: boolean; fetchNextPage: () => unknown; refetch: () => unknown }
  label: string; columns: string[]; noun: string; emptyText: string; row: (item: T) => ReactNode
}) {
  const items = query.data?.pages.flatMap(p => p.items) ?? []
  if (query.isError && !items.length) return <Failed query={query} />
  if (query.data && !items.length) return <p className="empty" role="status">{emptyText}</p>
  return <>
    {query.isPending && <p className="sr-only" role="status">Loading addresses…</p>}
    <div className="ips-scroll">
      <Table className={`ips-table ips-cols-${columns.length}`} aria-label={query.isPending ? undefined : label} aria-hidden={query.isPending || undefined}>
        <TableHeader><TableRow>{columns.map(c => <TableHead key={c} scope="col" className={c === 'Actions' ? 'cell-action' : undefined}>{c}</TableHead>)}</TableRow></TableHeader>
        <TableBody>{query.isPending
          ? [1, 2, 3, 4, 5].map(n => <TableRow key={n}>{columns.map(c => <TableCell key={c}><span className="skeleton" /></TableCell>)}</TableRow>)
          : items.map(row)}</TableBody>
      </Table>
    </div>
    {items.length > 0 && <div className="ips-foot">
      <p role="status">{query.hasNextPage ? 'Showing the first ' : ''}{items.length} {noun} {items.length === 1 ? 'address' : 'addresses'}</p>
      {query.isFetchNextPageError && <p className="form-error" role="alert">{errorText(query.error)}</p>}
      {query.hasNextPage && <Button size="sm" variant="outline" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>{query.isFetchingNextPage ? 'Loading…' : 'Load more'}</Button>}
    </div>}
  </>
}

const completeIp = (s: string) => /^\d+(\.\d+){3}$/.test(s) || (/^[\da-f:.]+$/i.test(s) && (s.includes('::') || s.split(':').length === 8))
const next = (last: { next_cursor?: string | null }) => last.next_cursor ?? undefined
const first = undefined as string | undefined

function AvailableList({ prefix, q, writable, onEditor }: { prefix: Prefix; q: string; writable: boolean; onEditor: (e: Editor) => void }) {
  // Matching part of an address means testing every one, which the server does for IPv4 up to a /16 only (ADR-0025).
  const large = prefix.family === 6 || Number(prefix.network.split('/')[1]) < 16
  const incomplete = large && q !== '' && !completeIp(q)
  const list = useInfiniteQuery({ queryKey: ['available', prefix.id, q], enabled: !incomplete, queryFn: ({ pageParam }) => api.availableAddresses(prefix.id, { q: q || undefined }, pageParam), initialPageParam: first, getNextPageParam: next })
  if (incomplete) return <p className="empty" role="status">Enter a complete address to search a network of this size.</p>
  return <>
    <p className="ips-hint">{prefix.status === 'active' ? 'Available means not recorded here. The network itself is not scanned.' : `This network is ${ipamStatusLabel[prefix.status].toLowerCase()}, so its addresses cannot be assigned.`}</p>
    <IpList query={list} label={`Available addresses in ${prefix.network}`} noun={q ? 'matching' : 'available'} columns={['IP address', ...(writable ? ['Actions'] : [])]}
      emptyText={q ? 'No available address matches your search.' : 'No available addresses. Every usable address is recorded.'}
      row={ip => <TableRow key={ip}>
        <TableCell className="mono wrap">{ip}</TableCell>
        {writable && <TableCell className="cell-action"><div className="list-actions">
          <Button size="sm" variant="ghost" aria-label={`Reserve ${ip}`} onClick={() => onEditor({ kind: 'reserve', address: ip })}>Reserve</Button>
          <Button size="sm" variant="outline" aria-label={`Assign ${ip}`} onClick={() => onEditor({ kind: 'assign', address: ip })}>Assign</Button>
        </div></TableCell>}
      </TableRow>} />
  </>
}

function RecordedList({ prefix, status, q, writable, onEditor }: { prefix: Prefix; status: IpamStatus; q: string; writable: boolean; onEditor: (e: Editor) => void }) {
  const list = useInfiniteQuery({ queryKey: ['addresses', 'prefix', prefix.id, status, q], queryFn: ({ pageParam }) => api.addresses({ prefix_id: prefix.id, status, q: q || undefined }, pageParam), initialPageParam: first, getNextPageParam: next })
  const label = ipamStatusLabel[status]
  return <IpList query={list} label={`${label} addresses in ${prefix.network}`} noun={q ? 'matching' : label.toLowerCase()} columns={['IP address', 'Device', 'Description', ...(writable ? ['Actions'] : [])]}
    emptyText={q ? `No ${label.toLowerCase()} address matches your search.` : `No ${label.toLowerCase()} addresses.`}
    row={a => <TableRow key={a.id}>
      <TableCell className="mono wrap">{a.address}</TableCell>
      <TableCell className="wrap">{a.device_id
        ? <><Link className="device-link" to={`/infrastructure/devices/${a.device_id}`}>{a.device_name}</Link>{a.interface_name && <small className="block muted">{a.interface_name}</small>}</>
        : <span className="muted">No device</span>}</TableCell>
      <TableCell className="wrap">{orNone(a.description)}</TableCell>
      {writable && <TableCell className="cell-action"><div className="list-actions">
        <Button size="sm" variant="ghost" aria-label={`Delete ${a.address}`} onClick={() => onEditor({ kind: 'delete', record: a })}>Delete</Button>
        <Button size="sm" variant={status === 'reserved' ? 'ghost' : 'outline'} aria-label={`Edit ${a.address}`} onClick={() => onEditor({ kind: 'edit', record: a })}>Edit</Button>
        {status === 'reserved' && !a.device_id && prefix.status === 'active' && <Button size="sm" variant="outline" aria-label={`Assign ${a.address}`} onClick={() => onEditor({ kind: 'assign', address: a.address, record: a })}>Assign</Button>}
      </div></TableCell>}
    </TableRow>} />
}

/** Every address of one network by state; an available one is given to a device from here (ADR-0025). */
export function PrefixIpsDialog({ prefix, writable, onClose }: { prefix: Prefix; writable: boolean; onClose: () => void }) {
  const leaf = prefix.child_count === 0
  const [tab, setTab] = useState<Tab>(leaf ? 'available' : 'active')
  const [text, setText] = useState('')
  const [editor, setEditor] = useState<Editor | null>(null)
  const [notice, setNotice] = useState('')
  const q = useDebounced(text.trim())
  const util = useQuery({ queryKey: ['prefix-util', prefix.id], queryFn: () => api.utilization(prefix.id) })
  const u = util.data
  const used = whole(u?.used), old = whole(u?.deprecated)
  // The counts of a parent include its child networks, while its lists hold only its own addresses.
  const counts: Partial<Record<Tab, string>> = !u || !leaf ? {} : { available: u.available, active: used !== null && old !== null ? String(used - old) : undefined, reserved: u.reserved, deprecated: u.deprecated }
  const tabs: Tab[] = [...(leaf ? ['available' as const] : []), 'active', 'reserved', ...(old || tab === 'deprecated' ? ['deprecated' as const] : [])]
  const swatch: Record<Tab, string> = { available: 'available', active: 'used', reserved: 'reserved', deprecated: 'used' }
  const open = (e: Editor) => { opener.current = document.activeElement as HTMLElement | null; setNotice(''); setEditor(e) }
  const close = () => setEditor(null)
  // These dialogs have no trigger of their own. Cancelled: back to the button. Saved: its row is leaving the list, so to the list.
  const opener = useRef<HTMLElement | null>(null)
  const panel = useRef<HTMLDivElement>(null)
  const editing = editor !== null
  useEffect(() => {
    if (editing || !opener.current) return
    ;(notice ? panel.current : opener.current)?.focus()
    opener.current = null
  }, [editing, notice])
  const done = (message: string) => { setNotice(message); setEditor(null) }

  return <Dialog open onOpenChange={o => { if (!o) onClose() }}>
    <DialogContent className="ips-dialog" showCloseButton={false}>
      <header className="split-editor-head">
        <div className="split-editor-titles">
          <DialogTitle>IP addresses in {prefix.network}</DialogTitle>
          <DialogDescription>{[prefix.site_code ?? 'Global', prefix.role && networkTypeLabel(prefix.role), `VRF ${prefix.vrf_name}`, prefix.description].filter(Boolean).join(' · ')}</DialogDescription>
        </div>
        <DialogClose asChild><Button type="button" variant="ghost" size="icon" aria-label="Close"><X /></Button></DialogClose>
      </header>
      {util.isError ? <Failed query={util} /> : u ? <AddressUtilization data={u} legend={!leaf} />
        : <div className="util-summary"><p className="sr-only" role="status">Loading utilization…</p>{[1, 2, 3].map(n => <span key={n} className="skeleton" />)}</div>}
      <Tabs value={tab} onValueChange={v => { setTab(v as Tab); setNotice('') }} className="ips-tabs">
        <div className="ips-bar">
          <TabsList variant="line" aria-label="Addresses by status">{tabs.map(t => {
            const n = counts[t] === undefined ? null : formatBig(counts[t])
            return <TabsTrigger key={t} value={t}>{leaf && <i className={`ips-swatch ${swatch[t]}`} aria-hidden="true" />}{t === 'available' ? 'Available' : ipamStatusLabel[t]}{n && <span className="ips-count" title={n.exact}>{n.compact ?? n.exact}</span>}</TabsTrigger>
          })}</TabsList>
          <Input type="search" className="ips-search" value={text} onChange={e => setText(e.target.value)} maxLength={100} spellCheck={false}
            aria-label="Search addresses" placeholder={tab === 'available' ? 'Search address' : 'Search address or device'} />
        </div>
        <p className="ips-notice" role="status">{notice}</p>
        {tabs.map(t => <TabsContent key={t} ref={t === tab ? panel : undefined} value={t} className="ips-panel">{t === 'available'
          ? <AvailableList prefix={prefix} q={q} writable={writable && prefix.status === 'active'} onEditor={open} />
          : <RecordedList prefix={prefix} status={t} q={q} writable={writable} onEditor={open} />}</TabsContent>)}
      </Tabs>
      {editor?.kind === 'assign' && <AssignDialog prefix={prefix} address={editor.address} record={editor.record} onDone={done} onClose={close} />}
      {editor?.kind === 'reserve' && <ReserveDialog prefix={prefix} address={editor.address} onDone={done} onClose={close} />}
      {editor?.kind === 'edit' && <AddressDialog address={editor.record} onSaved={() => done(`${editor.record.address} is updated.`)} onClose={close} />}
      {editor?.kind === 'delete' && <DeleteAddressDialog address={editor.record} onDeleted={() => done(`${editor.record.address} is available again.`)} onClose={close} />}
    </DialogContent>
  </Dialog>
}
