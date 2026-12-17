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
  return <div className="table-scroll"><Table aria-label={done ? 'BMC import results' : 'BMC import preview'}>
    <TableHeader><TableRow>
      <TableHead>Row</TableHead><TableHead>Result</TableHead><TableHead>Device</TableHead><TableHead>BMC address</TableHead><TableHead>Username</TableHead><TableHead>Details</TableHead>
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
    if (!site) { setError('Select a site.'); return }
    if (!file) { setError('Select a CSV file.'); return }
    if (file.size > MAX_BMC_CSV_BYTES) { setError('File exceeds the 10 MB limit.'); clearFile(); return }
    if (tlsMode === 'ca' && !caPem.includes('BEGIN CERTIFICATE')) { setError('Paste the CA certificate in PEM format.'); return }
    setError('')
    upload.mutate()
  }
  const accepted = batch?.counts.accepted ?? 0

  return <>
    <div className="page-header">
      <div><h1>Import BMCs from CSV</h1><p><span>One unique credential per BMC. The file is checked first; endpoints are created only after you approve the preview.</span></p></div>
      <div className="form-actions"><Button asChild variant="outline"><Link to="/settings/collectors">Back to Collectors &amp; Credentials</Link></Button></div>
    </div>
    <div className="stack">
      {!batch && <Section title="File">
        <form className="auth-form section-body" onSubmit={submit} noValidate>
          {sites.isError && <p className="form-error" role="alert">The site list could not be loaded.</p>}
          <SelectField label="Site" value={site} onChange={e => setSite(e.target.value)} options={options} placeholder={sites.isPending ? 'Loading sites…' : 'Select site'}
            hint="Only sites where you can manage credentials." />
          <SelectField label="TLS trust" value={tlsMode} onChange={e => setTlsMode(e.target.value as 'pin' | 'ca')}
            options={[{ value: 'pin', label: 'Fingerprint per row (pin_sha256 column)' }, { value: 'ca', label: 'One CA certificate for all rows' }]} />
          {tlsMode === 'ca' && <TextAreaField label="CA certificate (PEM)" value={caPem} onChange={e => setCaPem(e.target.value)} rows={5} spellCheck={false} />}
          <div className="field">
            <label htmlFor="bmc-csv">CSV file</label>
            <input id="bmc-csv" ref={fileRef} type="file" accept=".csv,text/csv" onChange={e => setFile(e.target.files?.[0] ?? null)} disabled={upload.isPending} />
            <p className="field-hint">Columns: asset_tag, site_code, rack_code, hostname, bmc_ip, bmc_port, username, password, and pin_sha256 for fingerprint mode. Maximum 10 MB and 5,000 rows. Do not paste the file contents into chats or tickets.</p>
          </div>
          <FormError>{error}</FormError>
          <div className="form-actions"><Button type="submit" disabled={upload.isPending}>{upload.isPending ? 'Checking…' : 'Check file'}</Button></div>
        </form>
      </Section>}
      {batch && <Section title={batch.status === 'committed' ? 'Import results' : 'Preview'}
        detail={batch.status === 'preview' ? `Valid until ${formatTime(batch.expires_at, tz)}. After expiry, staged credentials are revoked automatically.` : 'Each BMC connection test runs in the background; see its status in the endpoint list.'}>
        <div className="section-body">
          <p role="status" className="import-summary">
            {batch.rows.length} {batch.rows.length === 1 ? 'row' : 'rows'}: {Object.entries(batch.counts).map(([k, n]) => `${n} ${outcomeView[k as keyof typeof outcomeView]?.label.toLowerCase() ?? k}`).join(', ')}.
          </p>
          <PreviewTable batch={batch} />
          <FormError>{error}</FormError>
          <div className="form-actions">
            {batch.status === 'preview' && <>
              <Button disabled={accepted === 0 || commit.isPending} onClick={() => { setError(''); commit.mutate() }}>
                {commit.isPending ? 'Creating endpoints…' : `Create and test ${accepted} ${accepted === 1 ? 'endpoint' : 'endpoints'}`}</Button>
              <Button variant="ghost" disabled={cancel.isPending} onClick={() => { setError(''); cancel.mutate() }}>Cancel import</Button>
            </>}
            {batch.status !== 'preview' && <Button variant="outline" onClick={() => { setBatch(null); setError('') }}>Import another file</Button>}
          </div>
        </div>
      </Section>}
    </div>
  </>
}
