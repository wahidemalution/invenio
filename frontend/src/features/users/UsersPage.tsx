import { useState, type FormEvent } from 'react'
import { Link, useParams } from 'react-router'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { api, type User } from '@/api/client'
import { Button } from '@/components/ui/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table'
import { Field, FormError } from '@/components/form/Field'
import { Section } from '@/components/layout/Section'
import { Status } from '@/components/status/Status'
import { errorText } from '@/features/auth/messages'
import { useSession } from '@/features/auth/session'
import { formatTime, useDisplayTimezone } from '@/lib/time'

function UserStatus({ user }: { user: User }) {
  if (user.disabled_at) return <Status tone="critical">Nonaktif</Status>
  if (user.must_change_password) return <Status tone="warning">Menunggu ganti password</Status>
  return <Status tone="healthy">Aktif</Status>
}

function CreateUserDialog({ onClose }: { onClose: () => void }) {
  const client = useQueryClient()
  const [form, setForm] = useState({ username: '', display_name: '', temporary_password: '' })
  const [error, setError] = useState('')
  const create = useMutation({
    mutationFn: () => api.createUser({ ...form, username: form.username.trim().toLowerCase() }),
    onSuccess: () => { void client.invalidateQueries({ queryKey: ['users'] }); onClose() },
    onError: err => setError(errorText(err))
  })

  function submit(e: FormEvent) {
    e.preventDefault()
    if (!form.username.trim() || !form.display_name.trim() || [...form.temporary_password].length < 12) {
      setError('Isi semua kolom. Password sementara minimal 12 karakter.')
      return
    }
    setError('')
    create.mutate()
  }

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement>) => setForm({ ...form, [k]: e.target.value })
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="overlay">
      <DialogHeader>
        <DialogTitle>Tambah pengguna</DialogTitle>
        <DialogDescription>Pengguna wajib mengganti password sementara saat pertama masuk. Peran diberikan setelah akun dibuat.</DialogDescription>
      </DialogHeader>
      <form className="auth-form" onSubmit={submit} noValidate>
        <Field label="Username" autoCapitalize="none" spellCheck={false} value={form.username} onChange={set('username')} autoFocus
          hint="Huruf kecil, angka, titik, garis bawah, atau tanda hubung." />
        <Field label="Nama tampilan" value={form.display_name} onChange={set('display_name')} />
        <Field label="Password sementara" type="password" autoComplete="new-password" value={form.temporary_password} onChange={set('temporary_password')}
          hint="Minimal 12 karakter. Sampaikan lewat jalur terpisah, jangan lewat chat grup." />
        <FormError>{error}</FormError>
        <div className="form-actions">
          <Button type="submit" disabled={create.isPending}>{create.isPending ? 'Menyimpan…' : 'Buat pengguna'}</Button>
          <Button type="button" variant="ghost" onClick={onClose}>Batal</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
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
  if (users.isPending) body = <p className="empty" role="status">Memuat pengguna…</p>
  else if (users.isError) body = <div className="empty" role="alert">{errorText(users.error)} <Button variant="link" onClick={() => void users.refetch()}>Coba lagi</Button></div>
  else if (!rows.length) body = <p className="empty">Belum ada pengguna.</p>
  else body = <>
    <Table aria-label="Daftar pengguna">
      <TableHeader><TableRow>
        <TableHead>Pengguna</TableHead><TableHead>Status</TableHead><TableHead>Verifikasi 2 langkah</TableHead><TableHead>Login terakhir</TableHead>
      </TableRow></TableHeader>
      <TableBody>{rows.map(u => <TableRow key={u.id}>
        <TableCell><Link className="row-link" to={`/settings/users/${u.id}`}><strong>{u.display_name}</strong><small>{u.username}</small></Link></TableCell>
        <TableCell><UserStatus user={u} /></TableCell>
        <TableCell>{u.mfa_enabled ? 'Aktif' : 'Belum'}</TableCell>
        <TableCell>{formatTime(u.last_login_at, tz)}</TableCell>
      </TableRow>)}</TableBody>
    </Table>
    {users.hasNextPage && <div className="load-more"><Button variant="outline" onClick={() => void users.fetchNextPage()} disabled={users.isFetchingNextPage}>
      {users.isFetchingNextPage ? 'Memuat…' : 'Muat lebih banyak'}</Button></div>}
  </>

  return <>
    <div className="page-header">
      <div><h1>Pengguna</h1><p><span>Akun lokal, peran, dan cakupan site.</span></p></div>
      <Button onClick={() => setCreating(true)}>Tambah pengguna</Button>
    </div>
    <Section title="Semua pengguna">{body}</Section>
    {creating && <CreateUserDialog onClose={() => setCreating(false)} />}
  </>
}

function GrantForm({ userId }: { userId: string }) {
  const client = useQueryClient()
  const roles = useQuery({ queryKey: ['roles'], queryFn: api.roles })
  const sites = useQuery({ queryKey: ['sites', 'all'], queryFn: () => api.sites() })
  const [role, setRole] = useState('')
  const [site, setSite] = useState('')
  const [error, setError] = useState('')
  const grant = useMutation({
    mutationFn: () => api.grantRole(userId, role, site || null),
    onSuccess: () => { setRole(''); setSite(''); setError(''); void client.invalidateQueries({ queryKey: ['user', userId] }) },
    onError: err => setError(errorText(err))
  })

  if (roles.isError || sites.isError) return <p className="form-error" role="alert">{errorText(roles.error ?? sites.error)}</p>
  return <form className="grant-form" onSubmit={e => { e.preventDefault(); if (!role) { setError('Pilih peran.'); return } grant.mutate() }}>
    <label>Peran
      <select className="native-select" value={role} onChange={e => setRole(e.target.value)} disabled={roles.isPending}>
        <option value="">{roles.isPending ? 'Memuat…' : 'Pilih peran'}</option>
        {roles.data?.items.map(r => <option key={r.key} value={r.key}>{r.name}</option>)}
      </select>
    </label>
    <label>Cakupan
      <select className="native-select" value={site} onChange={e => setSite(e.target.value)} disabled={sites.isPending}>
        <option value="">Semua site (global)</option>
        {sites.data?.items.map(s => <option key={s.id} value={s.id}>{s.code} · {s.name}</option>)}
      </select>
    </label>
    <Button type="submit" disabled={grant.isPending}>{grant.isPending ? 'Menyimpan…' : 'Berikan peran'}</Button>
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
        <DialogTitle>Atur password sementara</DialogTitle>
        <DialogDescription>Semua sesi pengguna ini akan diakhiri dan ia wajib mengganti password saat masuk.</DialogDescription>
      </DialogHeader>
      {done ? <div className="form-actions"><p className="form-success" role="status">Password sementara disimpan.</p><Button onClick={onClose}>Tutup</Button></div> :
        <form className="auth-form" onSubmit={e => { e.preventDefault(); if ([...pw].length < 12) { setError('Minimal 12 karakter.'); return } reset.mutate() }} noValidate>
          <Field label="Password sementara" type="password" autoComplete="new-password" value={pw} onChange={e => setPw(e.target.value)} autoFocus />
          <FormError>{error}</FormError>
          <div className="form-actions">
            <Button type="submit" disabled={reset.isPending}>Simpan</Button>
            <Button type="button" variant="ghost" onClick={onClose}>Batal</Button>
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

  if (user.isPending) return <p className="empty" role="status">Memuat pengguna…</p>
  if (user.isError) return <div className="empty" role="alert">{errorText(user.error)} <Link to="/settings/users">Kembali ke daftar pengguna</Link></div>
  const u = user.data
  const self = me?.user.id === u.id

  return <>
    <div className="page-header">
      <div>
        <h1>{u.display_name}</h1>
        <p><span>{u.username}</span><UserStatus user={u} /></p>
      </div>
      <div className="form-actions">
        <Button variant="outline" onClick={() => setResetting(true)}>Atur password sementara</Button>
        {u.disabled_at
          ? <Button variant="outline" onClick={() => toggle.mutate(false)} disabled={toggle.isPending}>Aktifkan akun</Button>
          : !self && <Button variant="destructive" onClick={() => toggle.mutate(true)} disabled={toggle.isPending}>Nonaktifkan akun</Button>}
      </div>
    </div>
    <FormError>{actionError}</FormError>
    <div className="account-grid">
      <Section title="Peran dan cakupan" detail="Izin dihitung dari semua peran. Peran per site hanya berlaku di site tersebut.">
        {u.grants.length ? <Table aria-label="Peran pengguna">
          <TableHeader><TableRow><TableHead>Peran</TableHead><TableHead>Cakupan</TableHead><TableHead>Diberikan</TableHead><TableHead><span className="sr-only">Aksi</span></TableHead></TableRow></TableHeader>
          <TableBody>{u.grants.map(g => <TableRow key={g.id}>
            <TableCell>{g.role_name}</TableCell>
            <TableCell>{g.site_code ?? 'Semua site'}</TableCell>
            <TableCell>{formatTime(g.created_at, tz)}</TableCell>
            <TableCell className="cell-action"><Button variant="outline" size="sm" onClick={() => revoke.mutate(g.id)} disabled={revoke.isPending}
              aria-label={`Cabut peran ${g.role_name} (${g.site_code ?? 'semua site'})`}>Cabut</Button></TableCell>
          </TableRow>)}</TableBody>
        </Table> : <p className="empty">Belum ada peran. Pengguna ini bisa masuk tetapi tidak dapat melihat data apa pun.</p>}
        <div className="section-body"><GrantForm userId={u.id} /></div>
      </Section>
      <Section title="Ringkasan">
        <dl className="facts section-body">
          <div><dt>Verifikasi 2 langkah</dt><dd>{u.mfa_enabled ? 'Aktif' : 'Belum aktif'}</dd></div>
          <div><dt>Login terakhir</dt><dd>{formatTime(u.last_login_at, tz)}</dd></div>
          <div><dt>Dinonaktifkan</dt><dd>{formatTime(u.disabled_at, tz)}</dd></div>
        </dl>
      </Section>
    </div>
    {resetting && <ResetPasswordDialog userId={u.id} onClose={() => setResetting(false)} />}
  </>
}
