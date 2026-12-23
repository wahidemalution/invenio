import { useState } from 'react'
import { Link } from 'react-router'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Eye, Pencil, Trash2 } from 'lucide-react'
import { api, type VaultCredential } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FormError } from '@/components/form/Field'
import { errorText } from '@/features/auth/messages'
import { CredentialDialog } from './CredentialDialog'

export type CredentialAction = 'edit' | 'retire'

function useSaved(onClose: () => void) {
  const client = useQueryClient()
  return () => {
    for (const k of ['credentials', 'credential', 'credential-access', 'device-bmc']) void client.invalidateQueries({ queryKey: [k] })
    onClose()
  }
}

function RetireDialog({ c, onClose }: { c: VaultCredential; onClose: () => void }) {
  const [error, setError] = useState('')
  const retire = useMutation({ mutationFn: () => api.retireVaultCredential(c.id, { row_version: c.row_version }), onSuccess: useSaved(onClose), onError: err => setError(errorText(err)) })
  if (c.status === 'in_use') return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader><DialogTitle>{c.label} is in use</DialogTitle><DialogDescription>{c.device_name ?? 'A device'} is monitored with this password. Remove the BMC from the device first; the vault then erases the password by itself.</DialogDescription></DialogHeader>
      <div className="form-actions">
        {c.device_id && <Button asChild><Link to={`/infrastructure/devices/${c.device_id}?tab=bmc`}>Open BMC of {c.device_name ?? 'the device'}</Link></Button>}
        <Button variant="ghost" onClick={onClose}>Cancel</Button>
      </div>
    </DialogContent>
  </Dialog>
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
  return action === 'retire' ? <RetireDialog c={c} onClose={onClose} />
    : <CredentialDialog credential={c} siteOptions={[{ value: c.site_id, label: c.site_code }]} onClose={onClose} />
}

/** The same three icons on every row, so the column stays even. */
export function RowActions({ c, onAction }: { c: VaultCredential; onAction: (a: CredentialAction) => void }) {
  const icon = { variant: 'ghost', size: 'icon-sm' } as const
  const gone = c.status === 'retired'
  return <div className="row-actions" role="group" aria-label={`Actions for ${c.label}`}>
    <Button asChild {...icon}><Link to={`/settings/vault/${c.id}`} aria-label={`View ${c.label}`} title="View details and log"><Eye /></Link></Button>
    <Button {...icon} aria-label={`Edit ${c.label}`} title={gone ? 'Retired: cannot be edited' : 'Edit'} disabled={gone} onClick={() => onAction('edit')}><Pencil /></Button>
    <Button {...icon} className="danger-text" aria-label={`Retire ${c.label}`} title={gone ? 'Already retired' : 'Retire'} disabled={gone} onClick={() => onAction('retire')}><Trash2 /></Button>
  </div>
}
