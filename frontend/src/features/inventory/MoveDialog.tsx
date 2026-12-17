import { useEffect, useId, useState, type FormEvent } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, ApiError, type Device } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SelectField, TextAreaField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { errorText } from '@/features/auth/messages'
import { EditorNotice, EditorPreview, PreviewCard, SplitEditor } from '@/components/editor/SplitEditor'
import { changed } from '@/components/editor/changed'
import { Fact, Facts } from '@/components/layout/Facts'
import { conflictText, parseConflicts } from './conflicts'
import { faceWords, unitRange, type Numbering } from './elevation'
import { placementSummary, RackFace } from './previews'
import { validatePlacement, type FieldErrors, type PlacementFormValues } from './forms'
import { fetchAll } from './shared'

const faceOptions = [
  { value: 'full', label: 'Full (front and rear)' },
  { value: 'front', label: 'Front only' },
  { value: 'rear', label: 'Rear only' }
]

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value)
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}

export function Conflicts({ error }: { error: unknown }) {
  const list = error instanceof ApiError ? parseConflicts(error.details) : []
  if (!list.length) return null
  return <ul className="conflict-list" aria-label="Position conflicts">{list.map((c, i) => <li key={i}>{conflictText(c)}</li>)}</ul>
}

function invalidateAll(client: ReturnType<typeof useQueryClient>) {
  for (const key of ['device', 'devices', 'elevation', 'racks', 'rack', 'device-history', 'rack-history']) void client.invalidateQueries({ queryKey: [key] })
}

/**
 * Place or move one device. Typing in the form runs a dry run (nothing is
 * saved); the move happens only when the user presses the confirm button.
 */
export function MoveDialog({ device, rackId = '', onClose }: { device: Device; rackId?: string; onClose: () => void }) {
  const client = useQueryClient()
  const moving = device.placement !== null
  const formId = useId()
  const [initial] = useState<PlacementFormValues>(() => ({
    rack_id: device.placement?.rack_id ?? rackId, start_u: '', face: device.type_depth === 'full' ? 'full' : (device.placement?.face ?? 'full'), reason: ''
  }))
  const [form, setForm] = useState<PlacementFormValues>(initial)
  const elevation = useQuery({ queryKey: ['elevation', form.rack_id], queryFn: () => api.elevation(form.rack_id), enabled: !!form.rack_id })
  const [error, setError] = useState('')
  const racks = useQuery({
    queryKey: ['racks', 'site', device.site_id],
    queryFn: () => fetchAll(c => api.racks({ site_id: device.site_id }, c))
  })

  const check = validatePlacement({ ...form, reason: 'Preview' })
  const debounced = useDebounced(check.ok ? check.value : null, 400)
  const preview = useQuery({
    queryKey: ['placement-preview', device.id, device.row_version, debounced],
    enabled: debounced !== null,
    retry: false,
    gcTime: 0,
    queryFn: () => api.placeDevice(device.id, { ...debounced!, row_version: device.row_version, dry_run: true })
  })
  const settled = debounced !== null && check.ok && JSON.stringify(debounced) === JSON.stringify(check.value)
  const previewOk = settled && preview.isSuccess && !preview.isFetching

  const commit = useMutation({
    mutationFn: (v: NonNullable<typeof debounced>) => api.placeDevice(device.id, { ...v, reason: form.reason.trim(), row_version: device.row_version, dry_run: false }),
    onSuccess: () => { invalidateAll(client); onClose() },
    onError: err => setError(errorText(err))
  })
  const [errors, setErrors] = useState<FieldErrors>({})

  function submit(e: FormEvent) {
    e.preventDefault()
    setError('')
    const v = validatePlacement(form)
    setErrors(v.ok ? {} : v.errors)
    if (v.ok && previewOk) commit.mutate(v.value)
  }
  const set = (k: 'start_u' | 'reason') => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setForm({ ...form, [k]: e.target.value })
  const title = moving ? `Move ${device.name}` : `Install ${device.name} in rack`

  let notice
  if (!check.ok) notice = <EditorNotice title="Choose a rack and enter the start U to check placement." />
  else if (!settled || preview.isPending || preview.isFetching) notice = <EditorNotice title="Checking placement…" />
  else if (preview.isError) notice = <EditorNotice tone="error" title={errorText(preview.error)}><Conflicts error={preview.error} /></EditorNotice>
  else notice = <EditorNotice tone="ok" title={`Preview: no conflicts. ${moving ? 'The device will be moved' : 'The device will be installed'} at ${unitRange(debounced!.start_u, device.type_height_u)}.`}>
    The server checked this position. No changes have been saved.
  </EditorNotice>

  const startU = check.ok ? check.value.start_u : null
  const state = !check.ok ? null : previewOk ? 'ok' as const : settled && preview.isError ? 'conflict' as const : 'checking' as const
  const lane = form.face === 'rear' ? 'rear' as const : 'front' as const
  const target = elevation.data?.rack
  let drawing
  if (!form.rack_id) drawing = <p className="hw-caption">Select a destination rack to see its units.</p>
  else if (elevation.isPending) drawing = <p className="hw-caption">Loading the rack…</p>
  else if (elevation.isError || !target) drawing = <p className="hw-caption">The rack drawing could not be loaded. The placement check below still comes from the server.</p>
  else drawing = <>
    <RackFace rack={{ height_u: target.height_u, numbering: target.numbering as Numbering, code: target.code }}
      placements={elevation.data.placements.filter(p => p.device_id !== device.id)} reservations={elevation.data.reservations} lane={lane}
      proposal={startU !== null && state ? { startU, heightU: device.type_height_u, face: form.face, state, label: state === 'conflict' ? 'Conflict' : 'Proposed' } : null}
      label={`Rack ${target.code}, ${lane} face${startU !== null ? `, proposed ${unitRange(startU, device.type_height_u)}` : ''}`} />
    <p className="hw-caption">{lane === 'front' ? 'Front' : 'Rear'} face. Dashed outline: the requested position, not yet saved.</p>
  </>

  return <SplitEditor
    title={title}
    description={`Device height: ${device.type_height_u} U, depth: ${device.type_depth === 'full' ? 'full' : 'half'}.${moving && device.placement ? ` Current position: rack ${device.placement.rack_code}, ${unitRange(device.placement.start_u, device.placement.height_u)}.` : ''}`}
    formId={formId} busy={commit.isPending} canSubmit={previewOk} dirty={changed(initial, form)} onClose={onClose}
    submitLabel={moving ? 'Confirm move' : 'Confirm installation'}
    footerNote="The server checks the position again when you confirm."
    preview={<EditorPreview state="Proposed placement, not saved">
      <PreviewCard visual={drawing} title={device.name} subtitle={`${device.manufacturer_name} ${device.type_model}`}>
        <Facts label="Placement preview">
          <Fact label="Current position">{device.placement ? placementSummary(device.placement) : 'Not installed'}</Fact>
          <Fact label="Proposed position">{target && startU !== null ? `${target.code}, ${unitRange(startU, device.type_height_u)}, ${faceWords(form.face)}` : '—'}</Fact>
        </Facts>
        {notice}
      </PreviewCard>
    </EditorPreview>}>
    <form id={formId} onSubmit={submit} noValidate>
      <div className="editor-fields">
        <SelectField label="Destination rack" value={form.rack_id} onChange={e => setForm({ ...form, rack_id: e.target.value })}
          placeholder={racks.isPending ? 'Loading racks…' : 'Select rack'} error={errors.rack_id}
          options={(racks.data ?? []).map(r => ({ value: r.id, label: `${r.code} · ${r.name} (${r.height_u} U)` }))} />
        {racks.isError && <p className="form-error" role="alert">{errorText(racks.error)}</p>}
        <div className="field-row">
          <Field label="Start U (lowest U)" inputMode="numeric" value={form.start_u} onChange={set('start_u')} error={errors.start_u} />
          <SelectField label="Face" value={form.face} onChange={e => setForm({ ...form, face: e.target.value as PlacementFormValues['face'] })} options={faceOptions}
            hint="Full-depth devices occupy both rack faces." />
        </div>
        <TextAreaField label="Reason" value={form.reason} onChange={set('reason')} error={errors.reason} hint="Saved in the placement history." />
        <FormError>{error}</FormError>
      </div>
    </form>
  </SplitEditor>
}

export function ReleaseDialog({ device, onClose }: { device: Device; onClose: () => void }) {
  const client = useQueryClient()
  const [reason, setReason] = useState('')
  const [error, setError] = useState('')
  const release = useMutation({
    mutationFn: () => api.releasePlacement(device.id, { row_version: device.row_version, reason: reason.trim() }),
    onSuccess: () => { invalidateAll(client); onClose() },
    onError: err => setError(errorText(err))
  })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Release {device.name} from rack</DialogTitle>
        <DialogDescription>The device remains in inventory and its rack units become available.</DialogDescription>
      </DialogHeader>
      <form className="auth-form" noValidate onSubmit={e => { e.preventDefault(); if (!reason.trim()) { setError('Reason is required.'); return } setError(''); release.mutate() }}>
        <TextAreaField label="Reason" value={reason} onChange={e => setReason(e.target.value)} maxLength={500} />
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" variant="destructive" disabled={release.isPending}>{release.isPending ? 'Saving…' : 'Release from rack'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
