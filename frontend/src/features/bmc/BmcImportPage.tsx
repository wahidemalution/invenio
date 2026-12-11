import { useRef, useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type BmcImportBatch } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { SelectField, TextAreaField } from '@/components/form/Controls'
import { FormError } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { usePermission, useSites } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { bmcErrorText, NONE, outcomeView, rowMessageText } from './bmc'

export const MAX_BMC_CSV_BYTES = 10 * 1024 * 1024

function PreviewTable({ batch }: { batch: BmcImportBatch }) {
  const done = batch.status === 'committed'
  return <div className="table-scroll"><Table aria-label={done ? 'Hasil impor BMC' : 'Pratinjau impor BMC'}>
    <TableHeader><TableRow>
      <TableHead>Baris</TableHead><TableHead>Hasil</TableHead><TableHead>Perangkat</TableHead><TableHead>Alamat BMC</TableHead><TableHead>Username</TableHead><TableHead>Keterangan</TableHead>
    </TableRow></TableHeader>
    <TableBody>{batch.rows.map(r => {
      const o = outcomeView[r.outcome]
      return <TableRow key={r.row_no}>
        <TableCell>{r.row_no}</TableCell>
        <TableCell><Status tone={o.tone}>{o.label}</Status></TableCell>
        <TableCell>{r.device_id ? <Link className="device-link" to={`/infrastructure/devices/${r.device_id}`}>{r.hostname ?? r.asset_tag}</Link> : (r.hostname ?? NONE)}
          {r.asset_tag && <small className="block muted">{r.asset_tag}</small>}</TableCell>
        <TableCell>{r.bmc_ip ? <code>{r.bmc_ip}:{r.bmc_port ?? 443}</code> : NONE}</TableCell>
        <TableCell>{r.username ?? NONE}</TableCell>
        <TableCell className="wrap">{rowMessageText(r)}</TableCell>
      </TableRow>
    })}</TableBody>
  </Table></div>
}

/**
 * Bulk enrolment from CSV. The file goes straight to the server in the
 * request body; passwords are sealed there at once and never come back.
 * Nothing is created until the operator commits the preview.
 */
export function BmcImportPage() {
  const client = useQueryClient()
  const perm = usePermission()
  const tz = useDisplayTimezone()
  const sites = useSites()
  const fileRef = useRef<HTMLInputElement>(null)
  const [site, setSite] = useState('')
  const [tlsMode, setTlsMode] = useState<'pin' | 'ca'>('pin')
  const [caPem, setCaPem] = useState('')
  const [file, setFile] = useState<File | null>(null)
  const [batch, setBatch] = useState<BmcImportBatch | null>(null)
  const [error, setError] = useState('')
  const options = (sites.data ?? []).filter(s => perm.can('credentials.manage', s.id)).map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))

  const clearFile = () => { setFile(null); if (fileRef.current) fileRef.current.value = '' }
  const upload = useMutation({
    mutationFn: () => {
      const form = new FormData()
      form.append('site_id', site)
      form.append('tls_mode', tlsMode)
      if (tlsMode === 'ca') form.append('ca_pem', caPem)
      form.append('file', file!)
      return api.createBmcImport(form)
    },
    onSuccess: data => { setBatch(data); clearFile() },
    onError: err => { setError(bmcErrorText(err)); clearFile() }
  })
  const commit = useMutation({
    mutationFn: () => api.commitBmcImport(batch!.batch_id),
    onSuccess: data => { setBatch(data); void client.invalidateQueries({ queryKey: ['bmc-endpoints'] }); void client.invalidateQueries({ queryKey: ['device-bmc'] }) },
    onError: err => setError(bmcErrorText(err))
  })
  const cancel = useMutation({
    mutationFn: () => api.cancelBmcImport(batch!.batch_id),
    onSuccess: () => setBatch(null),
    onError: err => setError(bmcErrorText(err))
  })

  function submit(e: FormEvent) {
    e.preventDefault()
    if (!site) { setError('Pilih site.'); return }
    if (!file) { setError('Pilih berkas CSV.'); return }
    if (file.size > MAX_BMC_CSV_BYTES) { setError('Berkas terlalu besar. Batasnya 10 MB.'); clearFile(); return }
    if (tlsMode === 'ca' && !caPem.includes('BEGIN CERTIFICATE')) { setError('Tempel sertifikat CA dalam format PEM.'); return }
    setError('')
    upload.mutate()
  }
  const accepted = batch?.counts.accepted ?? 0

  return <>
    <div className="page-header">
      <div><h1>Impor BMC dari CSV</h1><p><span>Satu kredensial unik per BMC. Berkas diperiksa dulu; endpoint baru dibuat setelah Anda menyetujui pratinjau.</span></p></div>
      <div className="form-actions"><Button asChild variant="outline"><Link to="/settings/collectors">Kembali ke Collector &amp; Kredensial</Link></Button></div>
    </div>
    <div className="stack">
      {!batch && <Section title="Berkas">
        <form className="auth-form section-body" onSubmit={submit} noValidate>
          {sites.isError && <p className="form-error" role="alert">Daftar site tidak dapat dimuat.</p>}
          <SelectField label="Site" value={site} onChange={e => setSite(e.target.value)} options={options} placeholder={sites.isPending ? 'Memuat site…' : 'Pilih site'}
            hint="Hanya site tempat Anda boleh mengelola kredensial." />
          <SelectField label="Kepercayaan TLS" value={tlsMode} onChange={e => setTlsMode(e.target.value as 'pin' | 'ca')}
            options={[{ value: 'pin', label: 'Sidik jari per baris (kolom pin_sha256)' }, { value: 'ca', label: 'Satu sertifikat CA untuk semua baris' }]} />
          {tlsMode === 'ca' && <TextAreaField label="Sertifikat CA (PEM)" value={caPem} onChange={e => setCaPem(e.target.value)} rows={5} spellCheck={false} />}
          <div className="field">
            <label htmlFor="bmc-csv">Berkas CSV</label>
            <input id="bmc-csv" ref={fileRef} type="file" accept=".csv,text/csv" onChange={e => setFile(e.target.files?.[0] ?? null)} disabled={upload.isPending} />
            <p className="field-hint">Kolom: asset_tag, site_code, rack_code, hostname, bmc_ip, bmc_port, username, password, dan pin_sha256 untuk mode sidik jari. Maksimal 10 MB dan 5.000 baris. Jangan menempel isi berkas ke chat atau tiket.</p>
          </div>
          <FormError>{error}</FormError>
          <div className="form-actions"><Button type="submit" disabled={upload.isPending}>{upload.isPending ? 'Memeriksa…' : 'Periksa berkas'}</Button></div>
        </form>
      </Section>}
      {batch && <Section title={batch.status === 'committed' ? 'Hasil impor' : 'Pratinjau'}
        detail={batch.status === 'preview' ? `Berlaku sampai ${formatTime(batch.expires_at, tz)}. Setelah itu kredensial yang tertahan dicabut otomatis.` : 'Uji koneksi tiap BMC berjalan di latar belakang; lihat statusnya di daftar endpoint.'}>
        <div className="section-body">
          <p role="status" className="import-summary">
            {batch.rows.length} baris: {Object.entries(batch.counts).map(([k, n]) => `${n} ${outcomeView[k as keyof typeof outcomeView]?.label.toLowerCase() ?? k}`).join(', ')}.
          </p>
          <PreviewTable batch={batch} />
          <FormError>{error}</FormError>
          <div className="form-actions">
            {batch.status === 'preview' && <>
              <Button disabled={accepted === 0 || commit.isPending} onClick={() => { setError(''); commit.mutate() }}>
                {commit.isPending ? 'Membuat endpoint…' : `Buat ${accepted} endpoint dan uji`}</Button>
              <Button variant="ghost" disabled={cancel.isPending} onClick={() => { setError(''); cancel.mutate() }}>Batalkan impor</Button>
            </>}
            {batch.status !== 'preview' && <Button variant="outline" onClick={() => { setBatch(null); setError('') }}>Impor berkas lain</Button>}
          </div>
        </div>
      </Section>}
    </div>
  </>
}
