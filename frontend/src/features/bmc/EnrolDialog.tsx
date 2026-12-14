import { useState, type FormEvent } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { api, type BmcEndpoint, type Device } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { SelectField, TextAreaField } from '@/components/form/Controls'
import { Field, FormError } from '@/components/form/Field'
import { errorText } from '@/features/auth/messages'
import { looksLikeIP, normalizePin } from './bmc'

export type EnrolMode = 'create' | 'edit' | 'credential'

const titles: Record<EnrolMode, string> = { create: 'Daftarkan BMC', edit: 'Ubah alamat atau TLS BMC', credential: 'Ganti kredensial BMC' }

/**
 * Enrol a BMC, change its address/TLS, or replace its credential. Every
 * change queues a new test. The password lives only in this component's
 * state and is cleared as soon as the request is sent.
 */
export function EnrolDialog({ device, endpoint, mode, onClose }: { device: Device; endpoint?: BmcEndpoint; mode: EnrolMode; onClose: () => void }) {
  const client = useQueryClient()
  const [host, setHost] = useState(endpoint?.host ?? '')
  const [port, setPort] = useState(String(endpoint?.port ?? 443))
  const [tlsMode, setTlsMode] = useState<'pin' | 'ca'>(endpoint?.tls.mode ?? 'pin')
  const [pin, setPin] = useState('')
  const [caPem, setCaPem] = useState('')
  const [serverName, setServerName] = useState(endpoint?.tls.server_name ?? '')
  const [username, setUsername] = useState(endpoint?.credential.username ?? '')
  const [password, setPassword] = useState('')
  const [changeTls, setChangeTls] = useState(mode === 'create')
  const [error, setError] = useState('')
  const [fieldErr, setFieldErr] = useState<Record<string, string>>({})

  // A stored password never follows to another address, so it is asked again.
  const moved = mode === 'edit' && (host.trim() !== endpoint!.host || Number(port) !== endpoint!.port)
  const needsCredential = mode !== 'edit' || moved

  const tls = () => tlsMode === 'pin'
    ? { mode: 'pin' as const, pin_sha256: normalizePin(pin)! }
    : { mode: 'ca' as const, ca_pem: caPem, server_name: serverName.trim() || null }

  const save = useMutation({
    mutationFn: (pw: string) => {
      if (mode === 'create') return api.createDeviceBmc(device.id, { host: host.trim(), port: Number(port), tls: tls(), credential: { username: username.trim(), password: pw } })
      if (mode === 'credential') return api.replaceBmcCredential(endpoint!.id, { row_version: endpoint!.row_version, username: username.trim(), password: pw })
      return api.updateBmcEndpoint(endpoint!.id, { row_version: endpoint!.row_version, host: host.trim(), port: Number(port), ...(changeTls ? { tls: tls() } : {}), ...(moved ? { credential: { username: username.trim(), password: pw } } : {}) })
    },
    onSuccess: () => {
      void client.invalidateQueries({ queryKey: ['device-bmc', device.id] })
      void client.invalidateQueries({ queryKey: ['bmc-endpoints'] })
      onClose()
    },
    onError: err => setError(errorText(err))
  })

  function submit(e: FormEvent) {
    e.preventDefault()
    const fe: Record<string, string> = {}
    if (mode !== 'credential') {
      if (!looksLikeIP(host.trim())) fe.host = 'Masukkan alamat IP BMC, misalnya 192.0.2.11.'
      const p = Number(port)
      if (!Number.isInteger(p) || p < 1 || p > 65535) fe.port = 'Port 1 sampai 65535.'
      if (changeTls && tlsMode === 'pin' && !normalizePin(pin)) fe.pin = 'Sidik jari harus 64 digit heksadesimal (boleh dengan titik dua).'
      if (changeTls && tlsMode === 'ca' && !caPem.includes('BEGIN CERTIFICATE')) fe.ca = 'Tempel sertifikat CA dalam format PEM.'
    }
    if (needsCredential) {
      if (!username.trim()) fe.username = 'Isi username BMC.'
      if (!password) fe.password = 'Isi password unik untuk BMC ini.'
    }
    setFieldErr(fe)
    if (Object.keys(fe).length) { setError(''); return }
    setError('')
    const pw = password
    setPassword('')
    save.mutate(pw)
  }

  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>{titles[mode]}</DialogTitle>
        <DialogDescription>
          {mode === 'credential'
            ? 'Kredensial baru menggantikan yang lama dan langsung diuji. Pemantauan dimatikan sampai identitas terverifikasi lagi.'
            : mode === 'edit'
              ? 'Mengubah alamat atau TLS mengulang verifikasi: status kembali ke Menunggu uji dan pemantauan dimatikan. Jika alamat atau port berubah, password BMC harus diisi lagi.'
              : `BMC untuk ${device.name}. Setiap BMC memakai kredensialnya sendiri. Password dienkripsi untuk collector dan tidak pernah ditampilkan lagi.`}
        </DialogDescription>
      </DialogHeader>
      <form className="auth-form" onSubmit={submit} noValidate>
        {mode !== 'credential' && <>
          <Field label="Alamat IP BMC" value={host} onChange={e => setHost(e.target.value)} error={fieldErr.host} spellCheck={false} autoFocus inputMode="decimal"
            hint="Hanya alamat IP di jaringan manajemen yang disetujui. Nama host tidak dipakai." />
          <Field label="Port" value={port} onChange={e => setPort(e.target.value)} error={fieldErr.port} inputMode="numeric" />
          {mode === 'edit' && <div className="field field-check">
            <input id="bmc-change-tls" type="checkbox" checked={changeTls} onChange={e => setChangeTls(e.target.checked)} />
            <label htmlFor="bmc-change-tls">Ganti kepercayaan TLS</label>
          </div>}
          {changeTls && <>
            <SelectField label="Kepercayaan TLS" value={tlsMode} onChange={e => setTlsMode(e.target.value as 'pin' | 'ca')}
              options={[{ value: 'pin', label: 'Sidik jari sertifikat (SHA-256 kunci publik)' }, { value: 'ca', label: 'Sertifikat CA' }]}
              hint="Sertifikat yang tidak cocok selalu ditolak. Tidak ada mode lewati verifikasi." />
            {tlsMode === 'pin'
              ? <Field label="Sidik jari SHA-256" value={pin} onChange={e => setPin(e.target.value)} error={fieldErr.pin} spellCheck={false} autoComplete="off"
                hint="SHA-256 dari kunci publik sertifikat BMC, 64 digit heksadesimal." />
              : <>
                <TextAreaField label="Sertifikat CA (PEM)" value={caPem} onChange={e => setCaPem(e.target.value)} error={fieldErr.ca} rows={5} spellCheck={false} />
                <Field label="Nama server di sertifikat" value={serverName} onChange={e => setServerName(e.target.value)} spellCheck={false}
                  hint="Kosongkan bila sertifikat memuat alamat IP BMC." />
              </>}
          </>}
        </>}
        {needsCredential && <>
          <Field label="Username BMC" value={username} onChange={e => setUsername(e.target.value)} error={fieldErr.username} autoComplete="off" spellCheck={false}
            autoFocus={mode === 'credential'} />
          <Field label="Password BMC" type="password" value={password} onChange={e => setPassword(e.target.value)} error={fieldErr.password} autoComplete="new-password"
            hint="Password khusus BMC ini. Jangan memakai password bersama." />
        </>}
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={save.isPending}>{save.isPending ? 'Menyimpan…' : mode === 'create' ? 'Daftarkan dan uji' : 'Simpan dan uji ulang'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Batal</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
