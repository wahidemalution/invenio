import { useState, type FormEvent } from 'react'
import { Link } from 'react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Eye, KeyRound, Pencil, Trash2 } from 'lucide-react'
import { api, type VaultCredential } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Field, FormError } from '@/components/form/Field'
import { errorText } from '@/features/auth/messages'
import { labelError, labelHint } from '@/features/bmc/BmcFields'
import { CredentialDialog } from './CredentialDialog'

export type CredentialAction = 'rename' | 'replace' | 'retire'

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

/** The popup of one action, the same in the list and on the credential's page. */
export function CredentialActionDialog({ c, action, onClose }: { c: VaultCredential; action: CredentialAction; onClose: () => void }) {
  if (action === 'rename') return <RenameDialog c={c} onClose={onClose} />
  if (action === 'retire') return <RetireDialog c={c} onClose={onClose} />
  return <CredentialDialog credential={c} siteOptions={[{ value: c.site_id, label: c.site_code }]} onClose={onClose} />
}

/** Icon buttons of one row. An action that the status does not allow is left out. */
export function RowActions({ c, onAction }: { c: VaultCredential; onAction: (a: CredentialAction) => void }) {
  const icon = { variant: 'ghost', size: 'icon-sm' } as const
  return <div className="row-actions" role="group" aria-label={`Actions for ${c.label}`}>
    <Button asChild {...icon}><Link to={`/settings/vault/${c.id}`} aria-label={`View ${c.label}`} title="View details and log"><Eye /></Link></Button>
    {c.status !== 'retired' && <Button {...icon} aria-label={`Rename ${c.label}`} title="Rename" onClick={() => onAction('rename')}><Pencil /></Button>}
    {c.status === 'available' && <Button {...icon} aria-label={`Replace password or address of ${c.label}`} title="Replace password or address" onClick={() => onAction('replace')}><KeyRound /></Button>}
    {c.status === 'in_use' && c.device_id && <Button asChild {...icon}><Link to={`/infrastructure/devices/${c.device_id}?tab=bmc`} aria-label={`Change password of ${c.label} on its device`} title="Change password on the device"><KeyRound /></Link></Button>}
    {c.status === 'available' && <Button {...icon} className="danger-text" aria-label={`Retire ${c.label}`} title="Retire" onClick={() => onAction('retire')}><Trash2 /></Button>}
  </div>
}
