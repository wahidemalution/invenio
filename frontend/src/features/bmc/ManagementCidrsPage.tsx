import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type ManagementCidr } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { orNone, QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { connectivityView, NONE, statusView } from './bmc'

function CidrForm({ siteOptions, onDone }: { siteOptions: { value: string; label: string }[]; onDone: () => void }) {
  const client = useQueryClient()
  const [site, setSite] = useState(siteOptions.length === 1 ? siteOptions[0]!.value : '')
  const [cidr, setCidr] = useState('')
  const [port, setPort] = useState('443')
  const [description, setDescription] = useState('')
  const [error, setError] = useState('')
  const create = useMutation({
    mutationFn: () => api.createManagementCidr({ site_id: site, cidr: cidr.trim(), port: Number(port), description: description.trim() || null }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ['management-cidrs'] }); setCidr(''); setDescription(''); onDone() },
    onError: err => setError(errorText(err))
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    const p = Number(port)
    if (!site || !cidr.includes('/') || !Number.isInteger(p) || p < 1 || p > 65535) { setError('Pilih site, isi jaringan seperti 192.0.2.0/24, dan port 1 sampai 65535.'); return }
    setError('')
    create.mutate()
  }
  return <form className="auth-form" onSubmit={submit} noValidate aria-label="Tambah jaringan manajemen">
    <p className="field-hint">Minimal /8 untuk IPv4 atau /32 untuk IPv6. Alamat loopback, link-local, dan multicast selalu ditolak.</p>
    <SelectField label="Site" value={site} onChange={e => setSite(e.target.value)} options={siteOptions} placeholder="Pilih site" />
    <Field label="Jaringan (CIDR)" value={cidr} onChange={e => setCidr(e.target.value)} spellCheck={false} placeholder="mis. 192.0.2.0/24" />
    <Field label="Port HTTPS BMC" value={port} onChange={e => setPort(e.target.value)} inputMode="numeric" />
    <Field label="Keterangan" value={description} onChange={e => setDescription(e.target.value)} maxLength={200} />
    <FormError>{error}</FormError>
    <div className="form-actions"><Button type="submit" disabled={create.isPending}>{create.isPending ? 'Menyimpan…' : 'Setujui jaringan'}</Button><Button type="button" variant="ghost" onClick={onDone}>Batal</Button></div>
  </form>
}

function CidrTable({ items, manageable }: { items: ManagementCidr[]; manageable: (siteId: string) => boolean }) {
  const client = useQueryClient()
  const [error, setError] = useState('')
  const remove = useMutation({
    mutationFn: (id: string) => api.deleteManagementCidr(id),
    onSuccess: () => void client.invalidateQueries({ queryKey: ['management-cidrs'] }),
    onError: err => setError(errorText(err))
  })
  return <>
    <FormError>{error}</FormError>
    <div className="table-scroll"><Table aria-label="Jaringan manajemen BMC">
      <TableHeader><TableRow><TableHead>Site</TableHead><TableHead>Jaringan</TableHead><TableHead>Port</TableHead><TableHead>Keterangan</TableHead><TableHead><span className="sr-only">Aksi</span></TableHead></TableRow></TableHeader>
      <TableBody>{items.map(c => <TableRow key={c.id}>
        <TableCell>{c.site_code}</TableCell>
        <TableCell><code>{c.cidr}</code></TableCell>
        <TableCell>{c.port}</TableCell>
        <TableCell className="wrap">{orNone(c.description)}</TableCell>
        <TableCell>{manageable(c.site_id) && <Button variant="ghost" size="sm" disabled={remove.isPending}
          onClick={() => { setError(''); remove.mutate(c.id) }} aria-label={`Cabut persetujuan ${c.cidr} port ${c.port}`}>Cabut</Button>}</TableCell>
      </TableRow>)}</TableBody>
    </Table></div>
  </>
}

/** Settings → Collector & Kredensial: approved management networks and every BMC endpoint. */
export function ManagementCidrsPage() {
  const perm = usePermission()
  const sites = useSites()
  const [adding, setAdding] = useState(false)
  const cidrs = useQuery({ queryKey: ['management-cidrs'], queryFn: () => api.managementCidrs() })
  const endpoints = useInfiniteQuery({
    queryKey: ['bmc-endpoints'],
    queryFn: ({ pageParam }) => api.bmcEndpoints({}, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined
  })
  const manageSites = (sites.data ?? []).filter(s => perm.can('credentials.manage', s.id))
  const canManage = manageSites.length > 0
  const rows = endpoints.data?.pages.flatMap(p => p.items) ?? []

  return <>
    <div className="page-header">
      <div><h1>Collector &amp; Kredensial</h1><p><span>Jaringan manajemen yang boleh dihubungi collector dan BMC yang terdaftar. Password BMC tidak pernah ditampilkan.</span></p></div>
      {canManage && <div className="form-actions"><Button asChild variant="outline"><Link to="/settings/collectors/import">Impor BMC dari CSV</Link></Button></div>}
    </div>
    <div className="stack">
      <Section title="Jaringan manajemen BMC" detail="Collector hanya menghubungi alamat di dalam jaringan dan port ini. Tidak ada pemindaian jaringan.">
        <div className="section-body">
          {canManage && !adding && <div className="form-actions panel-actions"><Button onClick={() => setAdding(true)}>Tambah jaringan</Button></div>}
          {adding && <CidrForm siteOptions={manageSites.map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))} onDone={() => setAdding(false)} />}
          <QueryState query={cidrs} what="jaringan manajemen" isEmpty={!cidrs.data?.items.length}
            emptyText={canManage ? 'Belum ada jaringan manajemen yang disetujui. Tambahkan jaringan BMC sebelum mendaftarkan BMC.' : 'Belum ada jaringan manajemen yang disetujui.'}>
            <CidrTable items={cidrs.data?.items ?? []} manageable={id => perm.can('credentials.manage', id)} />
          </QueryState>
        </div>
      </Section>
      <Section title="Endpoint BMC" detail="Daftarkan BMC dari tab BMC di halaman perangkat, atau impor dari CSV.">
        <div className="section-body">
          <QueryState query={endpoints} what="endpoint BMC" isEmpty={rows.length === 0} emptyText="Belum ada BMC terdaftar.">
            <div className="table-scroll"><Table aria-label="Endpoint BMC">
              <TableHeader><TableRow><TableHead>Perangkat</TableHead><TableHead>Alamat</TableHead><TableHead>Status</TableHead><TableHead>Konektivitas</TableHead><TableHead>Pemantauan</TableHead></TableRow></TableHeader>
              <TableBody>{rows.map(e => {
                const st = statusView(e)
                const conn = connectivityView(e.connectivity)
                return <TableRow key={e.id}>
                  <TableCell><Link className="device-link" to={`/infrastructure/devices/${e.device_id}`}>{e.device_name}</Link></TableCell>
                  <TableCell><code>{e.host}:{e.port}</code></TableCell>
                  <TableCell><Status tone={st.tone}>{st.label}</Status></TableCell>
                  <TableCell>{e.connectivity ? <Status tone={conn.tone}>{conn.label}</Status> : NONE}</TableCell>
                  <TableCell>{e.monitoring_enabled ? 'Aktif' : 'Mati'}</TableCell>
                </TableRow>
              })}</TableBody>
            </Table></div>
            {endpoints.hasNextPage && <div className="form-actions"><Button variant="outline" disabled={endpoints.isFetchingNextPage} onClick={() => void endpoints.fetchNextPage()}>
              {endpoints.isFetchingNextPage ? 'Memuat…' : 'Muat lebih banyak'}</Button></div>}
          </QueryState>
        </div>
      </Section>
    </div>
  </>
}
