import { useId, useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type User } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { EditorNotice, EditorPreview, EditorSection, PreviewCard, SplitEditor } from '@/components/editor/SplitEditor'
import { changed } from '@/components/editor/changed'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Field, FormError } from '@/components/form/Field'
import { Fact, Facts } from '@/components/layout/Facts'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { useSession } from '@/features/auth/session'
import { useSites } from '@/features/inventory/shared'
import { formatTime, useDisplayTimezone } from '@/lib/time'

function UserStatus({ user }: { user: User }) {
  if (user.disabled_at) return <Status tone="critical">Disabled</Status>
  if (user.must_change_password) return <Status tone="warning">Password change required</Status>
  return <Status tone="healthy">Active</Status>
}

function CreateUserDialog({ onClose }: { onClose: () => void }) {
  const client = useQueryClient()
  const formId = useId()
  // The temporary password is kept apart so it never enters the dirty snapshot or the preview.
  const [initial] = useState({ username: '', display_name: '' })
  const [form, setForm] = useState(initial)
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const create = useMutation({
    mutationFn: () => api.createUser({ username: form.username.trim().toLowerCase(), display_name: form.display_name, temporary_password: password }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ['users'] }); onClose() },
    onError: err => setError(errorText(err))
  })

  function submit(e: FormEvent) {
    e.preventDefault()
    if (!form.username.trim() || !form.display_name.trim() || [...password].length < 12) {
      setError('Complete all fields. The temporary password must be at least 12 characters.')
      return
    }
    setError('')
    create.mutate()
  }

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value })
  const username = form.username.trim().toLowerCase()
  return <SplitEditor
    title="Add user"
    description="The user must change their temporary password on first sign-in. Assign roles after creating the account."
    formId={formId} busy={create.isPending} dirty={changed(initial, form) || password !== ''} onClose={onClose}
    submitLabel="Create user"
    footerNote="Nothing is saved until you select the button."
    preview={<EditorPreview>
      <PreviewCard title={form.display_name.trim() || <span className="preview-empty">No display name yet</span>}
        subtitle={username || 'No username yet'} status={<Status tone="warning">Password change required</Status>}>
        <Facts label="User preview">
          <Fact label="Display name">{form.display_name.trim() || '—'}</Fact>
          <Fact label="Username">{username || '—'}</Fact>
          <Fact label="Roles" wide>None yet</Fact>
        </Facts>
      </PreviewCard>
      <EditorNotice title="Roles are granted after the account is created." />
    </EditorPreview>}>
    <form id={formId} onSubmit={submit} noValidate>
      <EditorSection title="Account">
        <Field label="Username" autoCapitalize="none" spellCheck={false} value={form.username} onChange={set('username')} autoFocus
          hint="Lowercase letters, numbers, dots, underscores, or hyphens." />
        <Field label="Display name" value={form.display_name} onChange={set('display_name')} />
      </EditorSection>
      <EditorSection title="Temporary password">
        <Field label="Temporary password" type="password" autoComplete="new-password" value={password} onChange={e => setPassword(e.target.value)}
          hint="At least 12 characters. Share it through a separate channel, not a group chat." />
      </EditorSection>
      <FormError>{error}</FormError>
    </form>
  </SplitEditor>
}

export function UsersPage() {
  const tz = useDisplayTimezone()
  const [creating, setCreating] = useState(false)
  const users = useInfiniteQuery({
    queryKey: ['users'],
    queryFn: ({ pageParam }) => api.users(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: last => last.next_cursor ?? undefined
  })
  const rows = users.data?.pages.flatMap(p => p.items) ?? []

  let body
  if (users.isPending) body = <p className="empty" role="status">Loading users…</p>
  else if (users.isError) body = <div className="empty" role="alert">{errorText(users.error)} <Button variant="link" onClick={() => void users.refetch()}>Try again</Button></div>
  else if (!rows.length) body = <p className="empty">No users yet.</p>
  else body = <>
    <Table aria-label="User list">
      <TableHeader><TableRow>
        <TableHead>User</TableHead><TableHead>Status</TableHead><TableHead>Two-step verification</TableHead><TableHead>Last sign-in</TableHead>
      </TableRow></TableHeader>
      <TableBody>{rows.map(u => <TableRow key={u.id}>
        <TableCell><Link className="row-link" to={`/settings/users/${u.id}`}><strong>{u.display_name}</strong><small>{u.username}</small></Link></TableCell>
        <TableCell><UserStatus user={u} /></TableCell>
        <TableCell>{u.mfa_enabled ? 'Enabled' : 'Not enabled'}</TableCell>
        <TableCell>{formatTime(u.last_login_at, tz)}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
    {users.hasNextPage && <div className="load-more"><Button variant="outline" onClick={() => void users.fetchNextPage()} disabled={users.isFetchingNextPage}>
      {users.isFetchingNextPage ? 'Loading…' : 'Load more'}</Button></div>}
  </>

  return <>
    <div className="page-header">
      <div><h1>Users</h1><p><span>Local accounts, roles, and site scope.</span></p></div>
      <Button onClick={() => setCreating(true)}>Add user</Button>
    </div>
    <Section title="All users">{body}</Section>
    {creating && <CreateUserDialog onClose={() => setCreating(false)} />}
  </>
}

function GrantForm({ userId }: { userId: string }) {
  const client = useQueryClient()
  const roles = useQuery({ queryKey: ['roles'], queryFn: api.roles })
  const sites = useSites()
  const [role, setRole] = useState('')
  const [site, setSite] = useState('')
  const [error, setError] = useState('')
  const grant = useMutation({
    mutationFn: () => api.grantRole(userId, role, site || null),
    onSuccess: () => { setRole(''); setSite(''); setError(''); void client.invalidateQueries({ queryKey: ['user', userId] }) },
    onError: err => setError(errorText(err))
  })

  if (roles.isError || sites.isError) return <p className="form-error" role="alert">{errorText(roles.error ?? sites.error)}</p>
  return <form className="grant-form" onSubmit={e => { e.preventDefault(); if (!role) { setError('Select a role.'); return } grant.mutate() }}>
    <label>Role
      <select className="native-select" value={role} onChange={e => setRole(e.target.value)} disabled={roles.isPending}>
        <option value="">{roles.isPending ? 'Loading…' : 'Select a role'}</option>
        {roles.data?.items.map(r => <option key={r.key} value={r.key}>{r.name}</option>)}
      </select>
    </label>
    <label>Scope
      <select className="native-select" value={site} onChange={e => setSite(e.target.value)} disabled={sites.isPending}>
        <option value="">All sites (global)</option>
        {sites.data?.map(s => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
      </select>
    </label>
    <Button type="submit" disabled={grant.isPending}>{grant.isPending ? 'Saving…' : 'Grant role'}</Button>
    <FormError>{error}</FormError>
  </form>
}

function ResetPasswordDialog({ userId, onClose }: { userId: string; onClose: () => void }) {
  const [pw, setPw] = useState('')
  const [error, setError] = useState('')
  const [done, setDone] = useState(false)
  const reset = useMutation({
    mutationFn: () => api.resetPassword(userId, pw),
    onSuccess: () => { setPw(''); setDone(true) },
    onError: err => setError(errorText(err))
  })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Reset password</DialogTitle>
        <DialogDescription>All sessions for this user will end, and they must change their password on next sign-in.</DialogDescription>
      </DialogHeader>
      {done ? <div className="form-actions"><p className="form-success" role="status">Temporary password saved.</p><Button onClick={onClose}>Close</Button></div> :
        <form className="auth-form" onSubmit={e => { e.preventDefault(); if ([...pw].length < 12) { setError('Must be at least 12 characters.'); return } reset.mutate() }} noValidate>
          <Field label="Temporary password" type="password" autoComplete="new-password" value={pw} onChange={e => setPw(e.target.value)} autoFocus />
          <FormError>{error}</FormError>
          <div className="form-actions">
            <Button type="submit" disabled={reset.isPending}>{reset.isPending ? 'Saving…' : 'Save'}</Button>
            <Button type="button" variant="ghost" onClick={onClose}>Cancel</Button>
          </div>
        </form>}
    </DialogContent>
  </Dialog>
}

export function UserDetailPage() {
  const { userId = '' } = useParams()
  const { data: me } = useSession()
  const tz = useDisplayTimezone()
  const client = useQueryClient()
  const [resetting, setResetting] = useState(false)
  const [actionError, setActionError] = useState('')
  const user = useQuery({ queryKey: ['user', userId], queryFn: () => api.user(userId) })
  const refresh = () => { void client.invalidateQueries({ queryKey: ['user', userId] }); void client.invalidateQueries({ queryKey: ['users'] }) }
  const toggle = useMutation({
    mutationFn: (disabled: boolean) => api.setDisabled(userId, disabled),
    onSuccess: () => { setActionError(''); refresh() },
    onError: err => setActionError(errorText(err))
  })
  const revoke = useMutation({
    mutationFn: (grantId: string) => api.revokeRole(userId, grantId),
    onSuccess: () => { setActionError(''); refresh() },
    onError: err => setActionError(errorText(err))
  })

  if (user.isPending) return <p className="empty" role="status">Loading users…</p>
  if (user.isError) return <div className="empty" role="alert">{errorText(user.error)} <Link to="/settings/users">Back to users</Link></div>
  const u = user.data
  const self = me?.user.id === u.id

  return <>
    <div className="page-header">
      <div>
        <h1>{u.display_name}</h1>
        <p><span>{u.username}</span><UserStatus user={u} /></p>
      </div>
      <div className="form-actions">
        <Button variant="outline" onClick={() => setResetting(true)}>Reset password</Button>
        {u.disabled_at
          ? <Button variant="outline" onClick={() => toggle.mutate(false)} disabled={toggle.isPending}>Enable account</Button>
          : !self && <Button variant="destructive" onClick={() => toggle.mutate(true)} disabled={toggle.isPending}>Disable account</Button>}
      </div>
    </div>
    <FormError>{actionError}</FormError>
    <div className="account-grid">
      <Section title="Roles and scope" detail="Permissions are combined across all roles. Site-scoped roles apply only to that site.">
        {u.grants.length ? <Table aria-label="User roles">
          <TableHeader><TableRow><TableHead>Role</TableHead><TableHead>Scope</TableHead><TableHead>Granted</TableHead><TableHead><span className="sr-only">Actions</span></TableHead></TableRow></TableHeader>
          <TableBody>{u.grants.map(g => <TableRow key={g.id}>
            <TableCell>{g.role_name}</TableCell>
            <TableCell>{g.site_code ?? 'All sites'}</TableCell>
            <TableCell>{formatTime(g.created_at, tz)}</TableCell>
            <TableCell className="cell-action"><Button variant="outline" size="sm" onClick={() => revoke.mutate(g.id)} disabled={revoke.isPending}
              aria-label={`Revoke role ${g.role_name} (${g.site_code ?? 'all sites'})`}>Revoke</Button></TableCell>
          </TableRow>)}</TableBody>
        </Table> : <p className="empty">No roles assigned. This user can sign in but cannot view any data.</p>}
        <div className="section-body"><GrantForm userId={u.id} /></div>
      </Section>
      <Section title="Summary">
        <dl className="facts section-body">
          <div><dt>Two-step verification</dt><dd>{u.mfa_enabled ? 'Enabled' : 'Not enabled'}</dd></div>
          <div><dt>Last sign-in</dt><dd>{formatTime(u.last_login_at, tz)}</dd></div>
          <div><dt>Disabled</dt><dd>{formatTime(u.disabled_at, tz)}</dd></div>
        </dl>
      </Section>
    </div>
    {resetting && <ResetPasswordDialog userId={u.id} onClose={() => setResetting(false)} />}
  </>
}
