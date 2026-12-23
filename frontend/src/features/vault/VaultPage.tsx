import { useCallback, useEffect, useRef, useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api, type VaultCredential, type VaultStatus } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { SelectField } from '@/components/form/Controls'
import { Field } from '@/components/form/Field'
import { Pager } from '@/components/layout/Pager'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { NONE, orNone, QueryState, usePermission, useSites } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { CredentialActionDialog, RowActions, type CredentialAction } from './CredentialActions'
import { CredentialDialog } from './CredentialDialog'
import { ageText } from '@/features/system/system'
import { certificateLeft, certificateView, credentialAddress, credentialStatus, loginResult, vaultBackupView } from './vault'

const REFRESH_MS = 30_000
const PAGE_SIZE = 20

function Summary({ s, counts, now }: { s: VaultStatus; counts?: Record<VaultCredential['status'], number>; now: number }) {
  const tz = useDisplayTimezone()
  const cert = certificateView(s, now)
  const backup = vaultBackupView(s, now)
  return <Card className="stats" role="group" aria-label="Vault summary">
    <div className="stat"><span className="stat-label">Vault</span><strong className="stat-text">{s.available ? 'Answering' : 'Not answering'}</strong>
      {!s.available ? <Status tone="critical">Unavailable</Status>
        : s.differences > 0 ? <Status tone="critical">{s.differences} {s.differences === 1 ? 'difference' : 'differences'} with this application</Status>
          : s.refused_last_hour > 0 ? <Status tone="warning">{s.refused_last_hour} refused in the last hour</Status>
            : s.checked_at ? <Status tone="healthy">Matches this application</Status> : <Status>Not compared yet</Status>}</div>
    <div className="stat"><span className="stat-label">Available credentials</span><strong>{counts?.available ?? NONE}</strong>
      <span className="stat-foot">{counts ? `${counts.in_use} in use, ${counts.retired} retired` : NONE}</span></div>
    <div className="stat"><span className="stat-label">Certificates expire</span><strong className="stat-text">{certificateLeft(s, now)}</strong><Status tone={cert.tone}>{cert.label}</Status><span className="stat-foot">{formatTime(s.cert_expires_at, tz)}</span></div>
    <div className="stat"><span className="stat-label">Latest vault backup</span><strong className="stat-text">{s.last_backup_at ? ageText(now - Date.parse(s.last_backup_at)) : 'Never'}</strong><Status tone={backup.tone}>{backup.label}</Status><span className="stat-foot">{formatTime(s.last_backup_at, tz)}</span></div>
  </Card>
}

function CredentialTable({ rows }: { rows: VaultCredential[] }) {
  const [open, setOpen] = useState<{ c: VaultCredential; action: CredentialAction } | null>(null)
  // These popups have no Radix trigger, so the keyboard focus is put back here.
  const opener = useRef<HTMLElement | null>(null)
  useEffect(() => { if (!open) opener.current?.focus() }, [open])
  return <><Table aria-label="Stored credentials">
    <TableHeader><TableRow>
      <TableHead>Label</TableHead><TableHead>Status</TableHead><TableHead>Device</TableHead><TableHead>BMC address</TableHead><TableHead>Username</TableHead><TableHead>Last login</TableHead><TableHead>Site</TableHead><TableHead className="actions-cell">Actions</TableHead>
    </TableRow></TableHeader>
    <TableBody>{rows.map(c => {
      const st = credentialStatus[c.status]
      // The last login of an erased password says nothing about now.
      const last = c.status !== 'retired' && c.last_result ? loginResult[c.last_result] : undefined
      return <TableRow key={c.id} className={c.status === 'retired' ? 'muted' : undefined}>
        <TableCell><Link className="row-link" to={`/settings/vault/${c.id}`}><strong>{c.label}</strong></Link></TableCell>
        <TableCell><Status tone={st.tone}>{st.label}</Status></TableCell>
        <TableCell>{c.device_id && c.device_name ? <Link className="row-link" to={`/infrastructure/devices/${c.device_id}`}><strong>{c.device_name}</strong><small>Serial {c.device_serial ?? NONE}</small></Link> : NONE}</TableCell>
        <TableCell className="mono">{orNone(credentialAddress(c))}</TableCell>
        <TableCell className="mono">{c.username}</TableCell>
        <TableCell>{last ? <Status tone={last.tone}>{last.label}</Status> : NONE}</TableCell>
        <TableCell>{c.site_code}</TableCell>
        <TableCell className="actions-cell"><RowActions c={c} onAction={action => { opener.current = document.activeElement as HTMLElement | null; setOpen({ c, action }) }} /></TableCell>
      </TableRow>
    })}</TableBody>
  </Table>
  {open && <CredentialActionDialog c={open.c} action={open.action} onClose={() => setOpen(null)} />}</>
}

/** Settings → Credential Vault: BMC credentials by label (ADR-0018). No password is ever sent to this page. */
export function VaultPage() {
  const perm = usePermission()
  const sites = useSites()
  // Filters and page live in the address, so Back from a credential returns here.
  const [params, setParams] = useSearchParams()
  const q = params.get('q') ?? ''
  const f = { site_id: params.get('site') || undefined, status: params.get('status') || undefined }
  const page = /^[1-9]\d{0,4}$/.test(params.get('page') ?? '') ? Number(params.get('page')) : 1
  const [search, setSearch] = useState(q)
  const [adding, setAdding] = useState(false)
  const top = useRef<HTMLDivElement>(null)
  const setFilter = useCallback((key: 'q' | 'site' | 'status', value: string) => setParams(prev => {
    const next = new URLSearchParams(prev)
    if (value) next.set(key, value); else next.delete(key)
    next.delete('page')
    return next
  }, { replace: true }), [setParams])
  const goTo = useCallback((n: number, replace = false) => setParams(prev => {
    const next = new URLSearchParams(prev)
    if (n > 1) next.set('page', String(n)); else next.delete('page')
    return next
  }, { replace }), [setParams])
  useEffect(() => {
    if (search.trim() === q) return
    const t = setTimeout(() => setFilter('q', search.trim()), 300)
    return () => clearTimeout(t)
  }, [search, q, setFilter])
  const status = useQuery({ queryKey: ['vault-status'], queryFn: () => api.vaultStatus(), refetchInterval: REFRESH_MS })
  const filters = { ...f, q: q || undefined, limit: String(PAGE_SIZE), page: String(page) }
  const list = useQuery({ queryKey: ['credentials', filters], queryFn: () => api.vaultCredentials(filters), placeholderData: keepPreviousData })
  const rows = list.data?.items ?? []
  const total = list.data?.total ?? 0
  const lastPage = Math.max(1, Math.ceil(total / PAGE_SIZE))
  // The last row of the last page was removed, or the address is old.
  const beyond = !!list.data && !list.isPlaceholderData && page > lastPage
  useEffect(() => { if (beyond) goTo(lastPage, true) }, [beyond, lastPage, goTo])
  const mine = (sites.data ?? []).filter(s => perm.can('credentials.manage', s.id))
  const filtered = !!(q || f.site_id || f.status)

  return <>
    <div className="page-header">
      <div><h1>Credential Vault</h1><p><span>BMC passwords by label. Each belongs to one server and is never shown again.</span></p></div>
      <div className="form-actions"><Button disabled={!status.data?.available || mine.length === 0} onClick={() => setAdding(true)}>Add credential</Button></div>
    </div>
    {status.isError && <p className="form-error" role="alert">{errorText(status.error)}</p>}
    {status.data && !status.data.available && <p className="form-error" role="alert">The credential vault does not answer. Running BMC sessions continue, new logins wait, and nothing can be added or changed here until it is back.</p>}
    {status.data && <Summary s={status.data} counts={list.data?.counts} now={status.dataUpdatedAt} />}
    <div ref={top} className="scroll-anchor"><Section title="Stored credentials">
      <form className="filter-bar" role="search" aria-label="Search and filter credentials" onSubmit={e => e.preventDefault()}>
        <Field label="Search credentials" placeholder="Label, device, serial number, or address" type="search" value={search} onChange={e => setSearch(e.target.value)} maxLength={100} />
        <SelectField label="Site" value={f.site_id ?? ''} onChange={e => setFilter('site', e.target.value)} placeholder="All sites" options={mine.map(s => ({ value: s.id, label: s.code }))} />
        <SelectField label="Status" value={f.status ?? ''} onChange={e => setFilter('status', e.target.value)} placeholder="All statuses"
          options={Object.entries(credentialStatus).map(([value, v]) => ({ value, label: v.label }))} />
      </form>
      <QueryState query={list} what="credentials" isEmpty={rows.length === 0 && !beyond}
        emptyText={filtered ? 'No credentials match your search or filters.' : 'No stored credentials yet. Add one here, or register a BMC from a device page.'}>
        <CredentialTable rows={rows} />
        <Pager label="Pages of stored credentials" page={Math.min(page, lastPage)} size={PAGE_SIZE} total={total} onPage={n => { goTo(n); top.current?.scrollIntoView?.({ block: 'start' }) }} />
      </QueryState>
    </Section></div>
    {adding && <CredentialDialog siteOptions={mine.map(s => ({ value: s.id, label: `${s.code} · ${s.name}` }))} onClose={() => setAdding(false)} />}
  </>
}
