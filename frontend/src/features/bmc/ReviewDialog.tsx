import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type BmcEndpoint, type Device } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { FormError } from '@/components/form/Field'
import { errorText } from '@/features/auth/messages'
import { matchLabel, NONE } from './bmc'

type Action = 'confirm_inventory' | 'adopt_discovered'

/**
 * Operator decision for a test whose identity did not match on its own:
 * pick the system this device is, and whether inventory or the BMC holds
 * the right serial.
 */
export function ReviewDialog({ device, endpoint, onClose }: { device: Device; endpoint: BmcEndpoint; onClose: () => void }) {
  const client = useQueryClient()
  const job = endpoint.last_job
  const result = job?.result
  const systems = result?.discovery?.systems ?? []
  const check = result?.identity_check
  const [uri, setUri] = useState(systems.length === 1 ? systems[0]!.uri : '')
  const [action, setAction] = useState<Action | ''>('')
  const [error, setError] = useState('')
  const review = useMutation({
    mutationFn: () => api.reviewBmcEndpoint(endpoint.id, { job_id: job!.id, system_uri: uri, serial_action: action as Action }),
    onSuccess: () => {
      for (const k of [['device-bmc', device.id], ['device', device.id], ['bmc-endpoints']]) void client.invalidateQueries({ queryKey: k })
      onClose()
    },
    onError: err => setError(errorText(err))
  })
  function submit(e: FormEvent) {
    e.preventDefault()
    if (!uri) { setError('Pilih sistem yang merupakan perangkat ini.'); return }
    if (!action) { setError('Pilih nomor seri mana yang benar.'); return }
    setError('')
    review.mutate()
  }
  const inventorySerial = device.serial_number
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay overlay-wide">
      <DialogHeader>
        <DialogTitle>Tinjau identitas BMC {endpoint.host}</DialogTitle>
        <DialogDescription>{check ? matchLabel[check.match] : 'Hasil uji tidak memuat pemeriksaan identitas.'}. Pemantauan baru bisa diaktifkan setelah tinjauan ini.</DialogDescription>
      </DialogHeader>
      {!job || !result || systems.length === 0
        ? <p className="empty">Belum ada hasil uji yang bisa ditinjau. Jalankan uji koneksi dulu.</p>
        : <form className="auth-form" onSubmit={submit} noValidate>
          <dl className="facts" aria-label="Perbandingan nomor seri">
            <div><dt>Nomor seri di inventaris</dt><dd>{inventorySerial ?? NONE}</dd></div>
            <div><dt>Nomor seri dari BMC</dt><dd>{check?.discovered_serial ?? NONE}</dd></div>
            <div><dt>Service tag dari BMC</dt><dd>{check?.discovered_service_tag ?? NONE}</dd></div>
          </dl>
          <fieldset className="choice-group">
            <legend>Sistem yang merupakan {device.name}</legend>
            {systems.map(s => <label key={s.uri} className="choice">
              <input type="radio" name="bmc-system" value={s.uri} checked={uri === s.uri} onChange={() => setUri(s.uri)} />
              <span><code>{s.uri}</code><small className="block muted">Seri {s.serial ?? NONE} · service tag {s.service_tag ?? NONE} · {s.model ?? 'model tidak diketahui'}</small></span>
            </label>)}
          </fieldset>
          <fieldset className="choice-group">
            <legend>Nomor seri yang benar</legend>
            <label className="choice">
              <input type="radio" name="bmc-serial" checked={action === 'confirm_inventory'} disabled={!inventorySerial} onChange={() => setAction('confirm_inventory')} />
              <span>Inventaris benar ({inventorySerial ?? 'belum diisi'})<small className="block muted">BMC tetap dipakai; nomor seri inventaris tidak berubah.</small></span>
            </label>
            <label className="choice">
              <input type="radio" name="bmc-serial" checked={action === 'adopt_discovered'} onChange={() => setAction('adopt_discovered')} />
              <span>Pakai identitas dari BMC<small className="block muted">Nomor seri perangkat diganti dengan service tag atau nomor seri dari BMC dan ditandai terverifikasi.</small></span>
            </label>
          </fieldset>
          <FormError>{error}</FormError>
          <div className="form-actions">
            <Button type="submit" disabled={review.isPending}>{review.isPending ? 'Menyimpan…' : 'Simpan tinjauan'}</Button>
            <Button type="button" variant="ghost" onClick={onClose}>Batal</Button>
          </div>
        </form>}
    </DialogContent>
  </Dialog>
}
