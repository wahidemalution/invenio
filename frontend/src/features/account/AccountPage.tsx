import { useState, type FormEvent } from 'react'
import { api } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Field, FormError } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { PasswordForm } from '@/features/auth/LoginPage'
import { errorText } from '@/features/auth/messages'
import { useRefreshSession, useSession } from '@/features/auth/session'
import { formatTime, useDisplayTimezone } from '@/lib/time'

function groupSecret(secret: string) {
  return secret.match(/.{1,4}/g)?.join(' ') ?? secret
}

function TotpEnrollment({ onEnabled }: { onEnabled: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; otpauth_uri: string } | null>(null)
  const [codes, setCodes] = useState<string[] | null>(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function start() {
    setBusy(true)
    setError('')
    try {
      setSetup(await api.setupTotp())
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  async function confirm(e: FormEvent) {
    e.preventDefault()
    if (!/^\d{6}$/.test(code.trim())) {
      setError('Masukkan 6 digit kode yang tampil di aplikasi autentikator.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const res = await api.confirmTotp(code.trim())
      setCodes(res.recovery_codes)
      setSetup(null)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  if (codes) {
    return <div className="totp-step">
      <p><strong>Verifikasi dua langkah aktif.</strong> Simpan 10 kode pemulihan ini di tempat aman. Setiap kode hanya bisa dipakai sekali dan tidak akan ditampilkan lagi.</p>
      <ol className="recovery-codes" aria-label="Kode pemulihan">{codes.map(c => <li key={c}><code>{c}</code></li>)}</ol>
      <Button onClick={() => { setCodes(null); onEnabled() }}>Kode sudah saya simpan</Button>
    </div>
  }

  if (setup) {
    return <form className="totp-step" onSubmit={confirm} noValidate>
      <p>Tambahkan akun di aplikasi autentikator (misalnya aplikasi TOTP di ponsel) dengan memasukkan kunci ini secara manual:</p>
      <p className="totp-secret"><code aria-label="Kunci TOTP">{groupSecret(setup.secret)}</code></p>
      <details className="totp-uri">
        <summary>Tampilkan URI otpauth</summary>
        <code>{setup.otpauth_uri}</code>
      </details>
      <Field label="Kode 6 digit dari aplikasi" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
        value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} autoFocus />
      <FormError>{error}</FormError>
      <div className="form-actions">
        <Button type="submit" disabled={busy}>{busy ? 'Memeriksa…' : 'Aktifkan verifikasi'}</Button>
        <Button type="button" variant="ghost" onClick={() => { setSetup(null); setCode(''); setError('') }}>Batal</Button>
      </div>
    </form>
  }

  return <div className="totp-step">
    <p>Tambahkan kode dari aplikasi autentikator setiap kali masuk. Disarankan untuk semua akun, terutama administrator.</p>
    <FormError>{error}</FormError>
    <Button onClick={() => void start()} disabled={busy}>{busy ? 'Menyiapkan…' : 'Siapkan verifikasi dua langkah'}</Button>
  </div>
}

export function AccountPage() {
  const { data: me } = useSession()
  const refresh = useRefreshSession()
  const tz = useDisplayTimezone()
  const [saved, setSaved] = useState(false)
  if (!me) return null

  return <>
    <div className="page-header">
      <div>
        <h1>Akun saya</h1>
        <p><span>{me.user.display_name}</span><span>·</span><span>{me.user.username}</span></p>
      </div>
    </div>
    <div className="account-grid">
      <Section title="Password" detail="Mengganti password mengakhiri semua sesi lain milik akun ini.">
        <div className="section-body">
          {saved && <p className="form-success" role="status">Password diganti. Sesi lain sudah diakhiri.</p>}
          <PasswordForm submitLabel="Ganti password" onDone={() => setSaved(true)} />
        </div>
      </Section>
      <div className="account-side">
        <Section title="Verifikasi dua langkah">
          <div className="section-body">
            <p className="account-status">
              {me.user.mfa_enabled ? <Status tone="healthy">Aktif</Status> : <Status tone="warning">Belum aktif</Status>}
            </p>
            {!me.user.mfa_enabled && <TotpEnrollment onEnabled={() => void refresh()} />}
          </div>
        </Section>
        <Section title="Sesi ini">
          <dl className="facts section-body">
            <div><dt>Berakhir jika tidak aktif</dt><dd>{formatTime(me.session.idle_expires_at, tz)}</dd></div>
            <div><dt>Berakhir paling lambat</dt><dd>{formatTime(me.session.absolute_expires_at, tz)}</dd></div>
            <div><dt>Konfirmasi ulang terakhir</dt><dd>{formatTime(me.session.reauth_at, tz)}</dd></div>
          </dl>
        </Section>
      </div>
    </div>
  </>
}
