import { Fragment, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type Prefix, type PrefixUtilization } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { InterfaceBinder } from './InterfaceBinder'
import { formatBig, formatPercent, groupByVrf, ipamStatusLabel, ipamStatusOptions, ipamStatusTone, networkTypeLabel, networkTypes, validatePrefix, type PrefixFormValues } from './ipam'
import { PrefixAddresses } from './PrefixAddresses'
import type { FieldErrors } from './forms'
import { fetchAll, QueryState, usePermission, useSites } from './shared'
import { useVrfs } from './VlansPage'

function Big({ value }: { value: string }) {
  const b = formatBig(value)
  return <>{b.exact}{b.compact && <small className="block muted">{b.compact}</small>}</>
}

/** Exact counts for one prefix. Loaded only when the user opens it, never for the whole list. */
export function UtilizationPanel({ data }: { data: PrefixUtilization }) {
  const rows: [string, string][] = [['Terpakai', data.used], ['Dipesan', data.reserved], ['Tersedia', data.available], ['Dapat dipakai', data.usable], ['Ukuran prefix', data.size], ['Dikecualikan', data.excluded]]
  return <div className="util-panel">
    <p className="util-lead"><strong>{formatPercent(data.used_percent)}</strong> terisi (terpakai + dipesan) dari <Big value={data.usable} /> alamat yang dapat dipakai.</p>
    <dl className="facts">
      {rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd><Big value={v} /></dd></div>)}
    </dl>
    {!data.leaf && <p className="field-hint">Prefix induk: ruangnya diwakili oleh {data.child_count} prefix anak yang mencakup <Big value={data.child_covered} /> alamat. Angka itu tidak dikurangkan lagi, dan alamat dialokasikan dari prefix anak.</p>}
  </div>
}

function UtilizationBar({ percent }: { percent: number | null }) {
  if (percent === null) return <span className="muted">—</span>
  return <span className="usage-bar rack-meter" aria-hidden="true"><i className="used" style={{ width: `${Math.min(100, percent)}%` }} /></span>
}

function Utilization({ prefix }: { prefix: Prefix }) {
  const u = useQuery({ queryKey: ['prefix-util', prefix.id], queryFn: () => api.utilization(prefix.id) })
  return <QueryState query={u} what="utilisasi" isEmpty={!u.data} emptyText="Tidak ada data utilisasi.">
    {u.data && <><UtilizationBar percent={u.data.used_percent} /><UtilizationPanel data={u.data} /></>}
  </QueryState>
}

function refresh(client: ReturnType<typeof useQueryClient>) {
  for (const k of ['prefixes', 'prefix-util', 'addresses', 'vrfs']) void client.invalidateQueries({ queryKey: [k] })
}

function PrefixDialog({ prefix, onClose }: { prefix?: Prefix; onClose: () => void }) {
  const client = useQueryClient()
  const perm = usePermission()
  const vrfs = useVrfs()
  const sites = useSites()
  const defaultVrf = vrfs.data?.find(v => v.is_default)
  const [form, setForm] = useState<PrefixFormValues>({
    vrf_id: prefix?.vrf_id ?? '', network: prefix?.network ?? '', site_id: prefix?.site_id ?? '',
    status: prefix?.status ?? 'active', role: prefix?.role ?? '', description: prefix?.description ?? ''
  })
  const [errors, setErrors] = useState<FieldErrors>({})
  const [error, setError] = useState('')
  const save = useMutation({
    mutationFn: (v: NonNullable<ReturnType<typeof read>>) => prefix
      ? api.updatePrefix(prefix.id, { row_version: prefix.row_version, status: v.status, role: v.role, description: v.description })
      : api.createPrefix({ vrf_id: v.vrf_id, network: v.network, site_id: v.site_id, status: v.status, role: v.role, description: v.description }),
    onSuccess: () => { refresh(client); onClose() },
    onError: err => setError(errorText(err))
  })
  function read() {
    const r = validatePrefix(form, prefix ? 'edit' : 'create')
    setErrors(r.ok ? {} : r.errors)
    return r.ok ? r.value : null
  }
  function submit(e: FormEvent) {
    e.preventDefault(); setError('')
    const v = read()
    if (v) save.mutate(v)
  }
  const siteOptions = (sites.data ?? []).filter(s => perm.can('inventory.write', s.id)).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>{prefix ? `Ubah prefix ${prefix.network}` : 'Tambah prefix'}</DialogTitle>
        <DialogDescription>{prefix ? 'Prefix, VRF, dan site tidak dapat diubah setelah dibuat. Hapus lalu buat ulang jika salah.' : 'Prefix induk dipilih otomatis dari prefix terkecil yang memuatnya di VRF yang sama.'}</DialogDescription>
      </DialogHeader>
      <form className="auth-form" onSubmit={submit} noValidate>
        {prefix
          ? <dl className="facts"><div><dt>Prefix</dt><dd className="mono">{prefix.network}</dd></div><div><dt>VRF</dt><dd>{prefix.vrf_name}</dd></div><div><dt>Site</dt><dd>{prefix.site_code ?? 'Global'}</dd></div></dl>
          : <>
            <SelectField label="VRF" value={form.vrf_id} onChange={e => setForm({ ...form, vrf_id: e.target.value })}
              placeholder={defaultVrf ? `${defaultVrf.name} (bawaan)` : 'VRF bawaan'} options={(vrfs.data ?? []).filter(v => !v.is_default).map(v => ({ value: v.id, label: v.name }))} />
            <Field label="Prefix (CIDR)" value={form.network} onChange={e => setForm({ ...form, network: e.target.value })} error={errors.network} autoFocus spellCheck={false} className="mono"
              hint="Contoh: 192.0.2.0/24 atau 2001:db8::/32." />
            <SelectField label="Site" value={form.site_id} onChange={e => setForm({ ...form, site_id: e.target.value })}
              placeholder={perm.global('inventory.write') ? 'Global (tanpa site)' : 'Pilih site'} options={siteOptions} />
          </>}
        <SelectField label="Status" value={form.status} onChange={e => setForm({ ...form, status: e.target.value as PrefixFormValues['status'] })} options={ipamStatusOptions} />
        <SelectField label="Jenis jaringan" value={form.role} onChange={e => setForm({ ...form, role: e.target.value })} error={errors.role} placeholder="Tidak ditentukan"
          options={networkTypes.some(t => t.value === form.role) || !form.role ? networkTypes : [...networkTypes, { value: form.role, label: form.role }]} />
        <Field label="Deskripsi" value={form.description} onChange={e => setForm({ ...form, description: e.target.value })} error={errors.description} maxLength={200} />
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Menyimpan…' : prefix ? 'Simpan perubahan' : 'Buat prefix'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Batal</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

function DeletePrefixDialog({ prefix, onClose }: { prefix: Prefix; onClose: () => void }) {
  const client = useQueryClient()
  const [error, setError] = useState('')
  const del = useMutation({ mutationFn: () => api.deletePrefix(prefix.id), onSuccess: () => { refresh(client); onClose() }, onError: err => setError(errorText(err)) })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Hapus prefix {prefix.network}</DialogTitle>
        <DialogDescription>Prefix hanya dapat dihapus jika tidak punya prefix anak dan alamat. Tindakan ini tercatat di audit dan tidak dapat dibatalkan.</DialogDescription>
      </DialogHeader>
      <FormError>{error}</FormError>
      <div className="form-actions">
        <Button variant="destructive" disabled={del.isPending} onClick={() => { setError(''); del.mutate() }}>{del.isPending ? 'Menghapus…' : 'Hapus prefix'}</Button>
        <Button variant="ghost" onClick={onClose}>Batal</Button>
      </div>
    </DialogContent>
  </Dialog>
}

function AllocateDialog({ prefix, onClose }: { prefix: Prefix; onClose: () => void }) {
  const client = useQueryClient()
  const [description, setDescription] = useState('')
  const [interfaceId, setInterfaceId] = useState('')
  const [error, setError] = useState('')
  const [result, setResult] = useState('')
  const alloc = useMutation({
    mutationFn: () => api.allocate(prefix.id, { status: 'active', description: description.trim() === '' ? null : description.trim(), interface_id: interfaceId || null }),
    onSuccess: a => { setResult(a.address); refresh(client) },
    onError: err => setError(errorText(err))
  })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Alokasikan alamat dari {prefix.network}</DialogTitle>
        <DialogDescription>Mengambil alamat bebas terendah yang dapat dipakai. Tidak ada perubahan DNS, DHCP, atau routing.</DialogDescription>
      </DialogHeader>
      {result ? <>
        <p className="form-success" role="status">Alamat dialokasikan: <strong className="mono">{result}</strong></p>
        <div className="form-actions"><Button onClick={onClose}>Tutup</Button></div>
      </> : <form className="auth-form" noValidate onSubmit={e => { e.preventDefault(); setError(''); alloc.mutate() }}>
        <Field label="Deskripsi" value={description} onChange={e => setDescription(e.target.value)} maxLength={200} autoFocus />
        <InterfaceBinder siteId={prefix.site_id ?? undefined} interfaceId={interfaceId} onChange={setInterfaceId} idPrefix="alloc" />
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={alloc.isPending}>{alloc.isPending ? 'Mengalokasikan…' : 'Alokasikan alamat'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Batal</Button>
        </div>
      </form>}
    </DialogContent>
  </Dialog>
}

type Dlg = { kind: 'create' } | { kind: 'edit' | 'delete' | 'allocate'; prefix: Prefix }

export function PrefixesPage() {
  const perm = usePermission()
  const sites = useSites()
  const vrfs = useVrfs()
  const [vrfId, setVrfId] = useState('')
  const [family, setFamily] = useState('')
  const [status, setStatus] = useState('')
  const [text, setText] = useState('')
  const [contains, setContains] = useState('')
  const [dialog, setDialog] = useState<Dlg | null>(null)
  const [open, setOpen] = useState<string | null>(null)
  const filters = { vrf_id: vrfId || undefined, family: family || undefined, status: status || undefined, q: text.trim() || undefined, contains: contains.trim() || undefined }
  const list = useQuery({ queryKey: ['prefixes', filters], queryFn: () => fetchAll(c => api.prefixes(filters, c)) })
  const groups = groupByVrf(list.data ?? [], vrfs.data?.find(v => v.is_default)?.id)
  const writable = (p: Prefix) => p.site_id ? perm.can('inventory.write', p.site_id) : perm.global('inventory.write')

  return <>
    <div className="page-header">
      <div><h1>Jaringan IP</h1><p><span>Jaringan IPMI, Internet dan Lokal per site, dengan IP yang dipakai tiap perangkat.</span></p></div>
      {perm.can('inventory.write') && <Button onClick={() => setDialog({ kind: 'create' })}>Tambah prefix</Button>}
    </div>
    <Section title="Semua prefix" detail="Dikelompokkan per VRF. Prefix anak menjorok di bawah induknya.">
      <form className="filter-bar" role="search" aria-label="Filter prefix" onSubmit={e => e.preventDefault()}>
        <SelectField label="VRF" value={vrfId} onChange={e => setVrfId(e.target.value)} placeholder="Semua VRF" options={(vrfs.data ?? []).map(v => ({ value: v.id, label: v.name }))} />
        <SelectField label="Keluarga IP" value={family} onChange={e => setFamily(e.target.value)} placeholder="IPv4 dan IPv6" options={[{ value: '4', label: 'IPv4' }, { value: '6', label: 'IPv6' }]} />
        <SelectField label="Status" value={status} onChange={e => setStatus(e.target.value)} placeholder="Semua status" options={ipamStatusOptions} />
        <Field label="Cari prefix atau deskripsi" type="search" value={text} onChange={e => setText(e.target.value)} maxLength={100} />
        <Field label="Mengandung alamat IP" value={contains} onChange={e => setContains(e.target.value)} spellCheck={false} className="mono" placeholder="mis. 192.0.2.10" />
      </form>
      <QueryState query={list} what="prefix" isEmpty={!list.data?.length} emptyText="Tidak ada prefix yang cocok dengan filter ini.">
        {groups.map(g => <div key={g.vrfId} className="vrf-group">
          <h3 className="vrf-title">VRF {g.vrfName}</h3>
          <Table aria-label={`Prefix di VRF ${g.vrfName}`}>
            <TableHeader><TableRow>
              <TableHead>Prefix</TableHead><TableHead>VRF</TableHead><TableHead>Site</TableHead><TableHead>Status</TableHead><TableHead>Jenis</TableHead>
              <TableHead>Alamat</TableHead><TableHead>IP</TableHead><TableHead className="cell-action">Aksi</TableHead>
            </TableRow></TableHeader>
            <TableBody>{g.rows.map(({ prefix: p, depth }) => <Fragment key={p.id}>
              <TableRow>
                <TableCell><span className="tree-cell" style={{ paddingLeft: `${depth * 18}px` }} data-depth={depth}>
                  <strong className="mono">{p.network}</strong>{p.description && <small className="block muted">{p.description}</small>}</span></TableCell>
                <TableCell>{p.vrf_name}</TableCell>
                <TableCell>{p.site_code ?? 'Global'}</TableCell>
                <TableCell><Status tone={ipamStatusTone[p.status]}>{ipamStatusLabel[p.status]}</Status></TableCell>
                <TableCell>{networkTypeLabel(p.role)}</TableCell>
                <TableCell>{p.address_count}</TableCell>
                <TableCell><Button size="sm" variant="ghost" aria-expanded={open === p.id} aria-label={`Lihat IP ${p.network}`} onClick={() => setOpen(open === p.id ? null : p.id)}>
                  {open === p.id ? 'Sembunyikan' : 'Lihat IP'}</Button></TableCell>
                <TableCell className="cell-action nowrap">{writable(p) && <>
                  {p.child_count === 0 && p.status === 'active' && <Button size="sm" variant="outline" aria-label={`Alokasikan alamat dari ${p.network}`} onClick={() => setDialog({ kind: 'allocate', prefix: p })}>Alokasikan alamat</Button>}
                  <Button size="sm" variant="ghost" aria-label={`Ubah prefix ${p.network}`} onClick={() => setDialog({ kind: 'edit', prefix: p })}>Ubah</Button>
                  <Button size="sm" variant="ghost" aria-label={`Hapus prefix ${p.network}`} onClick={() => setDialog({ kind: 'delete', prefix: p })}>Hapus</Button>
                </>}</TableCell>
              </TableRow>
              {open === p.id && <TableRow><TableCell colSpan={8} className="wrap util-cell"><Utilization prefix={p} /><PrefixAddresses prefix={p} writable={writable(p)} /></TableCell></TableRow>}
            </Fragment>)}</TableBody>
          </Table>
        </div>)}
      </QueryState>
    </Section>
    {sites.isError && <p className="form-error" role="alert">{errorText(sites.error)}</p>}
    {dialog?.kind === 'create' && <PrefixDialog onClose={() => setDialog(null)} />}
    {dialog?.kind === 'edit' && <PrefixDialog prefix={dialog.prefix} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'delete' && <DeletePrefixDialog prefix={dialog.prefix} onClose={() => setDialog(null)} />}
    {dialog?.kind === 'allocate' && <AllocateDialog prefix={dialog.prefix} onClose={() => setDialog(null)} />}
  </>
}
