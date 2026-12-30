import { useState, type FormEvent, type ReactNode } from 'react'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type Device, type Part } from '@/api/client'
import { SelectField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { Status } from '@/components/status/Status'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { errorText } from '@/features/auth/messages'
import { orNone, useSites } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'
import { checkPart, ModelFields, partForm, partValues, type PartErrors } from './PartFields'
import { DevicePicker, SparePicker } from './PartPickers'
import { describePart, formatDate, historyFrom, historyText, partError, partKindLabel, partName, partStatusLabel, partStatusTone, refreshParts, removedTo } from './parts'

type Done = { onDone: (text: string) => void; onClose: () => void }

/** A small dialog around one form that asks for a reason and saves one change. */
function MoveForm({ title, description, submitLabel, reasonHint, ready, blocked, run, done, onDone, onClose, children }: Done & {
  title: string; description: ReactNode; submitLabel: string; reasonHint?: string
  /** Checked on submit; a text says what is missing. */
  ready: () => string | null; blocked?: boolean
  run: (reason: string) => Promise<unknown>; done: string; children?: ReactNode
}) {
  const client = useQueryClient()
  const [reason, setReason] = useState('')
  const [missing, setMissing] = useState<{ form?: string; reason?: string }>({})
  const save = useMutation({ mutationFn: () => run(reason.trim()), onSuccess: () => { refreshParts(client); onDone(done) } })
  function submit(e: FormEvent) {
    e.preventDefault()
    const m = { form: ready() ?? undefined, reason: reason.trim() ? undefined : 'Reason is required.' }
    setMissing(m)
    if (!m.form && !m.reason) save.mutate()
  }
  return <Dialog open onOpenChange={open => { if (!open && !save.isPending) onClose() }}>
    <DialogContent className="overlay part-overlay">
      <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
      <form className="reserve-form" noValidate onSubmit={submit}>
        {children}
        <Field label="Reason" value={reason} onChange={e => setReason(e.target.value)} maxLength={500} hint={reasonHint} error={missing.reason} />
        <FormError>{missing.form ?? (save.isError ? partError(save.error) : '')}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={save.isPending || blocked}>{save.isPending ? 'Saving…' : submitLabel}</Button>
          <Button type="button" variant="ghost" disabled={save.isPending} onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}

/** Takes a part out of its device, or changes the status or site of one that is not installed. */
export function RemovePartDialog({ part, ...rest }: { part: Part } & Done) {
  const sites = useSites()
  const installed = part.status === 'installed'
  const [status, setStatus] = useState(installed ? 'spare' : part.status)
  const [siteId, setSiteId] = useState(part.site_id)
  const same = status === part.status && siteId === part.site_id
  return <MoveForm {...rest} title={`${installed ? 'Remove' : 'Change status of'} ${partName(part)}`}
    description={installed ? `Takes the part out of ${part.device_name}${part.slot ? `, ${part.slot}` : ''}. Its history is kept.` : `Now: ${partStatusLabel[part.status].toLowerCase()} at ${part.site_code}.`}
    submitLabel={installed ? 'Remove part' : 'Save status'} done={`${partName(part)}: ${partStatusLabel[status].toLowerCase()}.`}
    ready={() => same ? 'Select another status or site.' : null}
    run={reason => api.movePart(part.id, { row_version: part.row_version, status, site_id: siteId, reason })}>
    <SelectField label={installed ? 'Removed part goes to' : 'Status'} value={status} options={removedTo} onChange={e => setStatus(e.target.value as Part['status'])} />
    <SelectField label="Site" value={siteId} options={(sites.data ?? [{ id: part.site_id, code: part.site_code, name: '' }]).map(s => ({ value: s.id, label: [s.code, s.name].filter(Boolean).join(' · ') }))} onChange={e => setSiteId(e.target.value)} />
  </MoveForm>
}

/** Installs a known part in a device the user picks, or a spare the user picks in a known device. */
export function InstallPartDialog({ part, device, ...rest }: { part?: Part; device?: Device } & Done) {
  const [chosenPart, setPart] = useState(part)
  const [target, setTarget] = useState<Pick<Device, 'id' | 'name'> | undefined>(device)
  const [slot, setSlot] = useState('')
  return <MoveForm {...rest} title={part ? `Install ${partName(part)}` : `Install a spare in ${device?.name}`}
    description={part ? `${partKindLabel[part.kind]} · ${describePart(part)}` : 'Lists the parts recorded as spare, at every site you can see.'}
    submitLabel="Install part" done={chosenPart && target ? `${partName(chosenPart)} is installed in ${target.name}.` : ''}
    ready={() => !chosenPart ? 'Select a spare part.' : !target ? 'Select a device.' : null}
    run={reason => api.movePart(chosenPart!.id, { row_version: chosenPart!.row_version, status: 'installed', device_id: target!.id, slot: slot.trim() || null, reason })}>
    {part ? <DevicePicker chosen={target?.id ?? ''} onPick={setTarget} /> : <SparePicker siteId={device?.site_id} chosen={chosenPart?.id ?? ''} onPick={setPart} />}
    <Field label="Slot (optional)" value={slot} onChange={e => setSlot(e.target.value)} maxLength={100} spellCheck={false} hint="For example DIMM_A1, Bay 0 or PSU 1." />
  </MoveForm>
}

/** Old part out, new part in, in one step. The new part takes the same slot. */
export function ReplacePartDialog({ part, ...rest }: { part: Part } & Done) {
  const [source, setSource] = useState<'spare' | 'new'>('spare')
  const [spare, setSpare] = useState<Part>()
  const [serial, setSerial] = useState('')
  const [form, setForm] = useState(() => ({ ...partForm(part), vendor: '', purchased_on: '', warranty_until: '', notes: '' }))
  const [errors, setErrors] = useState<PartErrors>({})
  const [oldStatus, setOldStatus] = useState<'spare' | 'repair' | 'retired'>('spare')
  function ready() {
    if (source === 'spare') return spare ? null : 'Select a spare part, or enter a new one.'
    const found = checkPart(part.kind, form)
    setErrors(found)
    return Object.keys(found).length ? 'Check the marked fields.' : null
  }
  return <MoveForm {...rest} title={`Replace ${partName(part)}`} description={`${partKindLabel[part.kind]} in ${part.device_name}${part.slot ? `, ${part.slot}` : ''}. The new part takes its place.`}
    submitLabel="Replace part" done={`${partName(part)} is replaced.`} ready={ready}
    run={reason => api.replacePart(part.id, { row_version: part.row_version, old_status: oldStatus, reason,
      ...(source === 'spare' ? { part_id: spare!.id, part_row_version: spare!.row_version } : { new_part: { serial_number: serial.trim() || null, ...partValues(part.kind, form) } }) })}>
    <fieldset className="part-source"><legend>Replace with</legend>
      {([['spare', 'Spare part'], ['new', 'New part']] as const).map(([v, label]) => <label key={v}><input type="radio" name="source" checked={source === v} onChange={() => setSource(v)} />{label}</label>)}
    </fieldset>
    {source === 'spare' ? <SparePicker kind={part.kind} siteId={part.site_id} chosen={spare?.id ?? ''} onPick={setSpare} /> : <>
      <Field label="Serial number" value={serial} onChange={e => setSerial(e.target.value)} maxLength={128} spellCheck={false} />
      <ModelFields kind={part.kind} form={form} errors={errors} onChange={setForm} />
    </>}
    <SelectField label="Removed part goes to" value={oldStatus} options={removedTo} onChange={e => setOldStatus(e.target.value as typeof oldStatus)} />
  </MoveForm>
}

export function PartDetailsDialog({ part, onClose }: { part: Part; onClose: () => void }) {
  const tz = useDisplayTimezone()
  const history = useInfiniteQuery({ queryKey: ['part-history', part.id], queryFn: ({ pageParam }) => api.partHistory(part.id, pageParam),
    initialPageParam: undefined as string | undefined, getNextPageParam: last => last.next_cursor ?? undefined })
  const rows = history.data?.pages.flatMap(p => p.items) ?? []
  const date = (v: string | null) => v ? formatDate(v) : orNone(null)
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay part-overlay">
      <DialogHeader><DialogTitle>{partName(part)}</DialogTitle><DialogDescription>{partKindLabel[part.kind]} · {describePart(part)}</DialogDescription></DialogHeader>
      <Facts label="Part details">
        <Fact label="Status"><Status tone={partStatusTone[part.status]}>{partStatusLabel[part.status]}</Status></Fact>
        <Fact label="Location">{[part.device_name, part.slot, part.site_code].filter(Boolean).join(', ')}</Fact>
        <Fact label="Part number">{orNone(part.part_number)}</Fact>
        <Fact label="Vendor">{orNone(part.vendor)}</Fact>
        <Fact label="Purchased on">{date(part.purchased_on)}</Fact>
        <Fact label="Warranty until">{date(part.warranty_until)}</Fact>
        {part.notes && <Fact label="Notes">{part.notes}</Fact>}
      </Facts>
      <section className="part-history"><h3>History</h3>
        {history.isPending ? <p className="muted" role="status">Loading history…</p>
          : history.isError ? <p role="alert">{errorText(history.error)} <Button variant="link" onClick={() => void history.refetch()}>Try again</Button></p>
            : <ol aria-label="History">{rows.map(e => <li key={e.id}>
              <strong>{historyText(e)}</strong>
              {historyFrom(e) && <span>From: {historyFrom(e)}</span>}
              {e.reason && <span>{e.reason}</span>}
              <small>{formatTime(e.occurred_at, tz)}{e.actor_username && ` · ${e.actor_username}`}</small>
            </li>)}</ol>}
        {history.hasNextPage && <Button variant="outline" size="sm" disabled={history.isFetchingNextPage} onClick={() => void history.fetchNextPage()}>{history.isFetchingNextPage ? 'Loading…' : 'Load older history'}</Button>}
      </section>
    </DialogContent>
  </Dialog>
}
