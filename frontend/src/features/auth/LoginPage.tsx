import { useEffect, useState, type FormEvent } from 'react'
import { Navigate, useLocation, useNavigate, useSearchParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { api, setCsrfToken } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'
import { Field, FormError } from '@/components/form/Field'
import mark from '@/assets/mark.svg'
import { errorText, PASSWORD_HINT } from './messages'
import { meKey, useClearSession, useSession } from './session'

/** Only same-app paths are accepted as a post-login destination. */
export function safeNext(raw: string | null) {
  if (!raw || !raw.startsWith('/') || raw.startsWith('//') || raw.startsWith('/\\') || raw.startsWith('/login')) return '/overview'
  return raw
}

export function AuthFrame({ title, lead, children, footer }: { title: string; lead: string; children: React.ReactNode; footer?: React.ReactNode }) {
  useEffect(() => { document.title = `${title} · Invenio - DCIM For Good People` }, [title])
  return <main className="login" id="main">
    <div className="login-box">
      <span className="brand"><img src={mark} alt="" /><span>Invenio<small>DCIM For Good People</small></span></span>
      <Card className="login-card">
        <CardContent>
          <h1>{title}</h1>
          <p>{lead}</p>
          {children}
        </CardContent>
      </Card>
      {footer}
    </div>
  </main>
}

function CredentialsStep({ onDone }: { onDone: (mfa: boolean, mustChange: boolean) => void }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!username.trim() || !password) {
      setError('Enter your username and password.')
      return
    }
    setBusy(true)
    setError('')
    try {
      const res = await api.login(username, password)
      setCsrfToken(res.csrf_token)
      setPassword('')
      onDone(res.mfa_required, res.must_change_password)
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return <form className="auth-form" onSubmit={submit} noValidate>
    <Field label="Username" name="username" autoComplete="username" autoCapitalize="none" spellCheck={false}
      value={username} onChange={e => setUsername(e.target.value)} autoFocus required />
    <Field label="Password" name="password" type="password" autoComplete="current-password"
      value={password} onChange={e => setPassword(e.target.value)} required />
    <FormError>{error}</FormError>
    <Button type="submit" className="auth-submit" disabled={busy}>{busy ? 'Signing in…' : 'Sign in'}</Button>
  </form>
}

export function MfaStep({ onDone, onCancel }: { onDone: () => void; onCancel: () => void }) {
  const [code, setCode] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  async function submit(e: FormEvent) {
    e.preventDefault()
    const value = code.replace(/\s+/g, '')
    if (!value) {
      setError('Enter an authenticator or recovery code.')
      return
    }
    setBusy(true)
    setError('')
    try {
      await api.verifyMfa(value)
      onDone()
    } catch (err) {
      setError(errorText(err))
      setCode('')
    } finally {
      setBusy(false)
    }
  }

  return <form className="auth-form" onSubmit={submit} noValidate>
    <Field label="Verification code" name="code" inputMode="text" autoComplete="one-time-code" autoCapitalize="characters"
      spellCheck={false} maxLength={32} value={code} onChange={e => setCode(e.target.value)} autoFocus
      hint="Enter the 6-digit code from your authenticator app, or a recovery code (XXXXX-XXXXX)." />
    <FormError>{error}</FormError>
    <Button type="submit" className="auth-submit" disabled={busy}>{busy ? 'Verifying…' : 'Verify'}</Button>
    <Button type="button" variant="link" className="demo-link" onClick={onCancel}>Cancel and sign in with another account</Button>
  </form>
}

export function LoginPage() {
  const { data: me, isPending } = useSession()
  const [params] = useSearchParams()
  const location = useLocation()
  const loggedOut = (location.state as { loggedOut?: boolean } | null)?.loggedOut === true
  const navigate = useNavigate()
  const client = useQueryClient()
  const clear = useClearSession()
  const next = safeNext(params.get('next'))
  const [step, setStep] = useState<'credentials' | 'mfa'>('credentials')

  const mfaPending = step === 'mfa' || (!loggedOut && !!me?.session.mfa_pending)
  // Right after logout the cached session is cleared a moment later; do not
  // bounce back into the workspace meanwhile.
  if (!isPending && me && !me.session.mfa_pending && !loggedOut) {
    return <Navigate to={me.user.must_change_password ? '/ganti-password' : next} replace />
  }

  // Explicit navigation also drops the post-logout marker from history state.
  async function finish(to = next) {
    await client.invalidateQueries({ queryKey: meKey })
    navigate(to, { replace: true })
  }

  async function cancel() {
    await api.logout().catch(() => undefined)
    clear()
    setStep('credentials')
  }

  if (mfaPending) {
    return <AuthFrame title="Two-step verification" lead="This account uses codes from an authenticator app.">
      <MfaStep onDone={() => void finish()} onCancel={() => void cancel()} />
    </AuthFrame>
  }

  return <AuthFrame title="Sign in to your workspace" lead="Use the local Invenio account created by your administrator."
    footer={<p className="login-note">Forgot your password? Contact your security administrator for a temporary password.</p>}>
    <CredentialsStep onDone={(mfa, mustChange) => {
      if (mfa) setStep('mfa')
      else void finish(mustChange ? '/ganti-password' : next)
    }} />
  </AuthFrame>
}

/** Forced first-login (or post-reset) password change, outside the shell. */
export function ForcedPasswordPage() {
  const { data: me, isPending } = useSession()
  const client = useQueryClient()
  const clear = useClearSession()
  if (isPending) return null
  if (!me || me.session.mfa_pending) return <Navigate to="/login" replace />
  if (!me.user.must_change_password) return <Navigate to="/overview" replace />
  return <AuthFrame title="Set a new password" lead={`Hello ${me.user.display_name}. Change your temporary password before continuing.`}
    footer={<Button variant="link" className="demo-link" onClick={() => { void api.logout().finally(clear) }}>Sign out</Button>}>
    <PasswordForm submitLabel="Save password" onDone={() => void client.invalidateQueries({ queryKey: meKey })} />
  </AuthFrame>
}

export function PasswordForm({ submitLabel, onDone }: { submitLabel: string; onDone: () => void }) {
  const [current, setCurrent] = useState('')
  const [next, setNext] = useState('')
  const [confirm, setConfirm] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const tooShort = next.length > 0 && [...next].length < 12
  const mismatch = confirm.length > 0 && confirm !== next

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (!current || [...next].length < 12 || next !== confirm) {
      setError('Complete all fields. Your new password must be at least 12 characters and match the confirmation.')
      return
    }
    setBusy(true)
    setError('')
    try {
      await api.changePassword(current, next)
      setCurrent(''); setNext(''); setConfirm('')
      onDone()
    } catch (err) {
      setError(errorText(err))
    } finally {
      setBusy(false)
    }
  }

  return <form className="auth-form" onSubmit={submit} noValidate>
    <Field label="Current password" type="password" autoComplete="current-password" value={current} onChange={e => setCurrent(e.target.value)} required />
    <Field label="New password" type="password" autoComplete="new-password" value={next} onChange={e => setNext(e.target.value)}
      hint={PASSWORD_HINT} error={tooShort ? 'Must be at least 12 characters.' : undefined} required />
    <Field label="Confirm new password" type="password" autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)}
      error={mismatch ? 'Does not match the new password.' : undefined} required />
    <FormError>{error}</FormError>
    <Button type="submit" className="auth-submit" disabled={busy}>{busy ? 'Saving…' : submitLabel}</Button>
  </form>
}
