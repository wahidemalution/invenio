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
      setError('Enter the 6-digit code shown in your authenticator app.')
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
      <p><strong>Two-step verification is enabled.</strong> Store these 10 recovery codes somewhere safe. Each code can be used once and will not be shown again.</p>
      <ol className="recovery-codes" aria-label="Recovery codes">{codes.map(c => <li key={c}><code>{c}</code></li>)}</ol>
      <Button onClick={() => { setCodes(null); onEnabled() }}>I have saved my codes</Button>
    </div>
  }

  if (setup) {
    return <form className="totp-step" onSubmit={confirm} noValidate>
      <p>Add an account in your authenticator app (for example, a TOTP app on your phone) by entering this key manually:</p>
      <p className="totp-secret"><code aria-label="TOTP key">{groupSecret(setup.secret)}</code></p>
      <details className="totp-uri">
        <summary>Show otpauth URI</summary>
        <code>{setup.otpauth_uri}</code>
      </details>
      <Field label="6-digit code from the app" inputMode="numeric" autoComplete="one-time-code" maxLength={6}
        value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} autoFocus />
      <FormError>{error}</FormError>
      <div className="form-actions">
        <Button type="submit" disabled={busy}>{busy ? 'Verifying…' : 'Enable verification'}</Button>
        <Button type="button" variant="ghost" onClick={() => { setSetup(null); setCode(''); setError('') }}>Cancel</Button>
      </div>
    </form>
  }

  return <div className="totp-step">
    <p>Enter a code from an authenticator app each time you sign in. Recommended for all accounts, especially administrators.</p>
    <FormError>{error}</FormError>
    <Button onClick={() => void start()} disabled={busy}>{busy ? 'Setting up…' : 'Set up two-step verification'}</Button>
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
        <h1>My Account</h1>
        <p><span>{me.user.display_name}</span><span>·</span><span>{me.user.username}</span></p>
      </div>
    </div>
    <div className="account-grid">
      <Section title="Password" detail="Changing your password ends all other sessions for this account.">
        <div className="section-body">
          {saved && <p className="form-success" role="status">Password changed. All other sessions have been ended.</p>}
          <PasswordForm submitLabel="Change password" onDone={() => setSaved(true)} />
        </div>
      </Section>
      <div className="account-side">
        <Section title="Two-step verification">
          <div className="section-body">
            <p className="account-status">
              {me.user.mfa_enabled ? <Status tone="healthy">Enabled</Status> : <Status tone="warning">Not enabled</Status>}
            </p>
            {!me.user.mfa_enabled && <TotpEnrollment onEnabled={() => void refresh()} />}
          </div>
        </Section>
        <Section title="Current session">
          <dl className="facts section-body">
            <div><dt>Idle expiry</dt><dd>{formatTime(me.session.idle_expires_at, tz)}</dd></div>
            <div><dt>Absolute expiry</dt><dd>{formatTime(me.session.absolute_expires_at, tz)}</dd></div>
            <div><dt>Last identity confirmation</dt><dd>{formatTime(me.session.reauth_at, tz)}</dd></div>
          </dl>
        </Section>
      </div>
    </div>
  </>
}
