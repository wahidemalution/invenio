import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type AlertDetail } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { TextAreaField } from '@/components/form/Controls'
import { FormError } from '@/components/form/Field'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { QueryState, usePermission } from '@/features/inventory/shared'
import { MONITOR_REFRESH_MS } from '@/features/monitoring/monitoring'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { evidenceRows, historyLabel, ruleLabel, severityView, statusLabel } from './alerts'

function useAlertChange(id: string) {
  const client = useQueryClient()
  const [error, setError] = useState('')
  const refresh = () => {
    for (const key of ['alerts', 'overview']) void client.invalidateQueries({ queryKey: [key] })
  }
  return {
    error, setError,
    onSuccess: (next: AlertDetail) => { client.setQueryData(['alert', id], next); refresh() },
    // A conflict means the stored state moved on, so show the current one.
    onError: (err: unknown) => { setError(errorText(err)); void client.invalidateQueries({ queryKey: ['alert', id] }); refresh() }
  }
}

function Acknowledge({ a }: { a: AlertDetail }) {
  const { error, setError, ...on } = useAlertChange(a.id)
  const ack = useMutation({ mutationFn: () => api.ackAlert(a.id), ...on })
  if (a.status !== 'open' && !error) return null
  return <div className="dialog-section">
    <FormError>{error}</FormError>
    {a.status === 'open' && <Button disabled={ack.isPending} onClick={() => { setError(''); ack.mutate() }}>{ack.isPending ? 'Saving…' : 'Acknowledge alert'}</Button>}
  </div>
}

function Resolve({ id }: { id: string }) {
  const { error, setError, ...on } = useAlertChange(id)
  const [reason, setReason] = useState('')
  const resolve = useMutation({ mutationFn: () => api.resolveAlert(id, reason.trim()), ...on })
  function submit(e: FormEvent) {
    e.preventDefault()
    if (reason.trim().length < 3) { setError('Enter a reason of at least 3 characters.'); return }
    setError('')
    resolve.mutate()
  }
  return <form className="auth-form" onSubmit={submit} noValidate>
    <TextAreaField label="Resolution reason" value={reason} maxLength={500} rows={2} onChange={e => setReason(e.target.value)}
      hint="The alert reopens if the condition is still detected on the next check." />
    <FormError>{error}</FormError>
    <div className="form-actions"><Button type="submit" variant="outline" disabled={resolve.isPending}>{resolve.isPending ? 'Saving…' : 'Resolve alert'}</Button></div>
  </form>
}

export function AlertDialog({ id, onClose }: { id: string; onClose: () => void }) {
  const tz = useDisplayTimezone()
  const perm = usePermission()
  const q = useQuery({ queryKey: ['alert', id], queryFn: () => api.alert(id), refetchInterval: MONITOR_REFRESH_MS })
  const a = q.data
  const mayAct = !!a && perm.can('alerts.ack', a.site_id ?? undefined)
  const evidence = a ? evidenceRows(a.evidence, tz) : []
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>{a?.title ?? 'Alert details'}</DialogTitle>
        <DialogDescription>{a ? ruleLabel[a.rule] ?? a.rule : 'Loading evidence and history.'}</DialogDescription>
      </DialogHeader>
      <QueryState query={q} what="alert" isEmpty={false} emptyText="">
        {a && <>
          <dl className="facts" aria-label="Alert status">
            <div><dt>Severity</dt><dd><Status tone={severityView[a.severity].tone}>{severityView[a.severity].label}</Status></dd></div>
            <div><dt>Status</dt><dd>{statusLabel[a.status]}{a.suppressed_by && ' · Suppressed by maintenance'}</dd></div>
            {a.device_id && <div><dt>Device</dt><dd><Link className="device-link" to={`/infrastructure/devices/${a.device_id}`}>{a.device_name ?? a.device_id}</Link></dd></div>}
            <div><dt>Opened</dt><dd>{formatTime(a.opened_at, tz)}</dd></div>
            <div><dt>Last detected</dt><dd>{formatTime(a.last_seen_at, tz)}</dd></div>
            {a.acknowledged_at && <div><dt>Acknowledged</dt><dd>{formatTime(a.acknowledged_at, tz)}{a.acknowledged_by && ` by ${a.acknowledged_by}`}</dd></div>}
            {a.resolved_at && <div><dt>Resolved</dt><dd>{formatTime(a.resolved_at, tz)}{a.resolution === 'auto' ? ', automatically' : a.resolved_by && ` by ${a.resolved_by}`}</dd></div>}
            {a.resolve_reason && <div><dt>Reason</dt><dd className="wrap">{a.resolve_reason}</dd></div>}
          </dl>
          {/* Acknowledging is the first thing an operator does, so it needs no scrolling. It stays mounted so a conflict message survives the refresh. */}
          {mayAct && <Acknowledge a={a} />}
          <section className="dialog-section"><h3>Evidence</h3>
            {evidence.length === 0 ? <p className="field-hint">No additional evidence.</p>
              : <dl className="facts" aria-label="Evidence">{evidence.map(r => <div key={r.key}><dt>{r.label}</dt><dd className="wrap">{r.value}</dd></div>)}</dl>}
          </section>
          <section className="dialog-section"><h3>History</h3>
            <ul className="plain-list" aria-label="Alert history">{a.history.map((h, i) => <li key={`${h.at}-${i}`}>
              <span>{historyLabel[h.kind] ?? h.kind}{h.actor && ` by ${h.actor}`}</span>
              {h.note && <span className="wrap">{h.note}</span>}
              <small className="muted">{formatTime(h.at, tz)}</small>
            </li>)}</ul>
          </section>
          {mayAct && a.status !== 'resolved' && <Resolve id={a.id} />}
        </>}
      </QueryState>
    </DialogContent>
  </Dialog>
}
