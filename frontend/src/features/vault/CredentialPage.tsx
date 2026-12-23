import { useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type VaultCredential } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Field, FormError } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { labelError, labelHint, tlsWords } from '@/features/bmc/BmcFields'
import { shortPin } from '@/features/bmc/bmc'
import { NONE, QueryState } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { CredentialDialog } from './CredentialDialog'
import { accessText, callerLabel, credentialAddress, credentialStatus, loginResult } from './vault'

function useSaved(onClose: () => void) {
  const client = useQueryClient()
  return () => {
    for (const k of ['credentials', 'credential', 'credential-access', 'device-bmc']) void client.invalidateQueries({ queryKey: [k] })
    onClose()
  }
}

function RenameDialog({ c, onClose }: { c: VaultCredential; onClose: () => void }) {
  const [label, setLabel] = useState(c.label)
  const [fieldError, setFieldError] = useState('')
  const [error, setError] = useState('')
  const save = useMutation({ mutationFn: () => api.renameVaultCredential(c.id, { row_version: c.row_version, label: label.trim() }), onSuccess: useSaved(onClose), onError: err => setError(errorText(err)) })
  function submit(e: FormEvent) {
    e.preventDefault()
    const bad = labelError(label).label ?? ''
    setFieldError(bad)
    setError('')
    if (!bad) save.mutate()
  }
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader><DialogTitle>Rename {c.label}</DialogTitle><DialogDescription>Only the label changes. The device and the password stay.</DialogDescription></DialogHeader>
      <form onSubmit={submit} noValidate>
        <Field label="Label" value={label} onChange={e => setLabel(e.target.value)} error={fieldError} hint={labelHint} spellCheck={false} autoComplete="off" autoFocus />
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={save.isPending || label.trim() === c.label}>{save.isPending ? 'Saving…' : 'Save label'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

function RetireDialog({ c, onClose }: { c: VaultCredential; onClose: () => void }) {
  const [error, setError] = useState('')
  const retire = useMutation({ mutationFn: () => api.retireVaultCredential(c.id, { row_version: c.row_version }), onSuccess: useSaved(onClose), onError: err => setError(errorText(err)) })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader><DialogTitle>Retire {c.label}</DialogTitle><DialogDescription>The vault erases the password. This cannot be undone. The label and the log stay, and the label can be used again.</DialogDescription></DialogHeader>
      <FormError>{error}</FormError>
      <div className="form-actions">
        <Button variant="destructive" disabled={retire.isPending} onClick={() => { setError(''); retire.mutate() }}>{retire.isPending ? 'Retiring…' : 'Retire credential'}</Button>
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
    </DialogContent>
  </Dialog>
}

function VaultLog({ id }: { id: string }) {
  const tz = useDisplayTimezone()
  const log = useInfiniteQuery({
    queryKey: ['credential-access', id],
    queryFn: ({ pageParam }) => api.vaultCredentialAccess(id, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined
  })
  const rows = log.data?.pages.flatMap(p => p.items) ?? []
  return <Section title="Vault log" detail="Written by the vault itself. Entries cannot be changed or deleted from this application.">
    <QueryState query={log} what="vault log" isEmpty={rows.length === 0} emptyText="No entries yet.">
      <div className="table-scroll"><Table aria-label="Vault log">
        <TableHeader><TableRow><TableHead>Event</TableHead><TableHead>Time</TableHead><TableHead>Requested by</TableHead><TableHead>Password version</TableHead></TableRow></TableHeader>
        <TableBody>{rows.map(a => {
          const v = accessText(a)
          return <TableRow key={a.id}>
            <TableCell><Status tone={v.tone}>{v.text}</Status></TableCell>
            <TableCell>{formatTime(a.at, tz)}</TableCell>
            <TableCell>{callerLabel[a.caller] ?? a.caller}</TableCell>
            <TableCell>{a.version ?? NONE}</TableCell>
          </TableRow>
        })}</TableBody>
      </Table></div>
      {log.hasNextPage && <div className="load-more"><Button variant="outline" disabled={log.isFetchingNextPage} onClick={() => void log.fetchNextPage()}>{log.isFetchingNextPage ? 'Loading…' : 'Load older entries'}</Button></div>}
    </QueryState>
  </Section>
}

export function CredentialPage() {
  const { credentialId = '' } = useParams()
  const tz = useDisplayTimezone()
  const [dialog, setDialog] = useState<'rename' | 'replace' | 'retire' | null>(null)
  const query = useQuery({ queryKey: ['credential', credentialId], queryFn: () => api.vaultCredential(credentialId) })
  const c = query.data
  if (!c) return <>
    <div className="page-header"><div><h1>Credential</h1></div></div>
    <QueryState query={query} what="credential" isEmpty={false} emptyText=""><></></QueryState>
  </>
  const st = credentialStatus[c.status]
  const last = c.last_result ? loginResult[c.last_result] : undefined
  const close = () => setDialog(null)
  return <>
    <div className="page-header">
      <div><h1>{c.label}</h1><p><span><Link className="device-link" to="/settings/vault">Credential Vault</Link> · {c.site_code}</span></p></div>
      {c.status !== 'retired' && <div className="form-actions">
        {c.device_id && c.device_name && <Button asChild variant="outline"><Link to={`/infrastructure/devices/${c.device_id}`}>Open {c.device_name}</Link></Button>}
        <Button variant="outline" onClick={() => setDialog('rename')}>Rename</Button>
        {c.status === 'available' && <>
          <Button variant="outline" onClick={() => setDialog('replace')}>Replace password or address</Button>
          <Button variant="outline" className="danger-text" onClick={() => setDialog('retire')}>Retire</Button>
        </>}
      </div>}
    </div>
    <div className="stack">
      <Section title="Credential" detail={c.status === 'in_use' ? 'To change the password or remove it, use the BMC tab of the device.' : undefined} aside={<Status tone={st.tone}>{st.label}</Status>}>
        <div className="section-body">
          <Facts label="Credential details">
            <Fact label="Device">{c.device_name ?? NONE}<small className="block muted">Serial {c.device_serial ?? NONE}</small></Fact>
            <Fact label="BMC address">{credentialAddress(c) ? <code>{credentialAddress(c)}</code> : NONE}</Fact>
            <Fact label="Username"><code>{c.username}</code></Fact>
            <Fact label="Password version">{c.version}</Fact>
            <Fact label="TLS trust">{c.tls ? <>{tlsWords[c.tls.mode]}<small className="block muted"><code>{shortPin(c.tls.mode === 'pin' ? c.tls.pin_sha256 : c.tls.ca_sha256)}</code></small></> : NONE}</Fact>
            <Fact label="Last login">{last ? <Status tone={last.tone}>{last.label}</Status> : NONE}{c.last_validated_at && <small className="block muted">{formatTime(c.last_validated_at, tz)}</small>}</Fact>
            <Fact label="Stored">{formatTime(c.created_at, tz)}</Fact>
            {c.retired_at && <Fact label="Retired">{formatTime(c.retired_at, tz)}</Fact>}
            <Fact label="ID" wide><code className="wrap">{c.id}</code></Fact>
          </Facts>
          {!c.in_vault && c.status !== 'retired' && <p className="form-error fact-divider" role="alert">This password is still in the previous storage and cannot be used. An administrator must finish the import on the server.</p>}
        </div>
      </Section>
      <VaultLog id={c.id} />
    </div>
    {dialog === 'rename' && <RenameDialog c={c} onClose={close} />}
    {dialog === 'retire' && <RetireDialog c={c} onClose={close} />}
    {dialog === 'replace' && <CredentialDialog credential={c} siteOptions={[{ value: c.site_id, label: c.site_code }]} onClose={close} />}
  </>
}
