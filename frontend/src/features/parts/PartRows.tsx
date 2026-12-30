import { useState, type ReactNode } from 'react'
import { ArrowRightLeft, Ellipsis, Pencil } from 'lucide-react'
import type { Device, Part } from '@/api/client'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { usePermission } from '@/features/inventory/shared'
import { AddPartsDialog, EditPartDialog } from './PartEditors'
import { InstallPartDialog, PartDetailsDialog, RemovePartDialog, ReplacePartDialog } from './PartMoves'
import { formatDate, modelText, partName, specText, warrantyDays } from './parts'

type Open = { kind: 'add' | 'spare' } | { kind: 'edit' | 'move' | 'install' | 'replace' | 'details'; part: Part }

/** The dialogs of a parts list and the line that says what was done. */
export function usePartDialogs(device?: Device) {
  const [dialog, setDialog] = useState<Open | null>(null)
  const [notice, setNotice] = useState('')
  const open = (d: Open) => { setNotice(''); setDialog(d) }
  const p = { onClose: () => setDialog(null), onDone: (text: string) => { setDialog(null); setNotice(text) } }
  let shown: ReactNode = null
  if (dialog?.kind === 'add') shown = <AddPartsDialog device={device} {...p} />
  else if (dialog?.kind === 'spare') shown = <InstallPartDialog device={device} {...p} />
  else if (dialog?.kind === 'edit') shown = <EditPartDialog part={dialog.part} {...p} />
  else if (dialog?.kind === 'move') shown = <RemovePartDialog part={dialog.part} {...p} />
  else if (dialog?.kind === 'install') shown = <InstallPartDialog part={dialog.part} {...p} />
  else if (dialog?.kind === 'replace') shown = <ReplacePartDialog part={dialog.part} {...p} />
  else if (dialog?.kind === 'details') shown = <PartDetailsDialog part={dialog.part} onClose={p.onClose} />
  return { open, dialogOpen: dialog !== null, notice: <p className="part-notice" role="status">{notice}</p>, dialogs: shown }
}

export function PartActions({ part, onOpen }: { part: Part; onOpen: (d: Open) => void }) {
  const perm = usePermission()
  const name = partName(part)
  const installed = part.status === 'installed'
  return <div className="list-actions">
    <Button size="sm" variant="ghost" aria-label={`Details of ${name}`} onClick={() => onOpen({ kind: 'details', part })}>Details</Button>
    {perm.can('inventory.write', part.site_id) && <>
      {part.status !== 'retired' && <Button size="sm" variant="outline" aria-label={`${installed ? 'Replace' : 'Install'} ${name}`} onClick={() => onOpen({ kind: installed ? 'replace' : 'install', part })}>{installed ? 'Replace' : 'Install'}</Button>}
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${name}`} title="Actions"><Ellipsis /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => onOpen({ kind: 'edit', part })}><Pencil />Edit</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => onOpen({ kind: 'move', part })}><ArrowRightLeft />{installed ? 'Remove' : 'Change status'}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </>}
  </div>
}

export function PartModel({ part }: { part: Part }) {
  const spec = specText(part)
  return <div className="identity"><strong>{modelText(part) || <span className="muted">No model</span>}</strong>{spec && <small>{spec}</small>}</div>
}
export function PartSerial({ part }: { part: Part }) {
  return part.serial_number ? <span className="mono">{part.serial_number}</span> : <span className="muted">No serial number</span>
}
export function Warranty({ until }: { until: string | null }) {
  if (!until) return <span className="muted" title="Not recorded"><span aria-hidden="true">—</span><span className="sr-only">Not recorded</span></span>
  const days = warrantyDays(until)
  return <div className="identity"><span>{formatDate(until)}</span>{days < 0 ? <small className="warranty-over">Expired</small> : days <= 90 ? <small>{days === 0 ? 'Ends today' : `${days} ${days === 1 ? 'day' : 'days'} left`}</small> : null}</div>
}
