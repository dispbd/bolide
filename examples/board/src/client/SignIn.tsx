import { useEffect, useState, type FormEvent } from 'react'
import { api, readRoute } from './api.ts'

/** Sign in or create an account. An invite link shows what it is for first. */
export function SignIn() {
  const [mode, setMode] = useState<'in' | 'up'>('in')
  const [form, setForm] = useState({ name: '', email: '', password: '' })
  const [error, setError] = useState<string>()
  const [busy, setBusy] = useState(false)
  const [invite, setInvite] = useState<{ board: string; invitedBy: string; email: string }>()
  const route = readRoute()

  useEffect(() => {
    if (route.page !== 'invite') return
    api<{ board: string; invitedBy: string; email: string }>(`/api/invites/${route.token}`)
      .then((i) => {
        setInvite(i)
        setMode('up')
        setForm((f) => ({ ...f, email: i.email }))
      })
      .catch((e: Error) => setError(e.message))
  }, [])

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    setBusy(true)
    setError(undefined)
    try {
      await api(mode === 'in' ? '/api/login' : '/api/signup', { body: mode === 'in' ? { email: form.email, password: form.password } : form })
      // Signed in: start again, now with the boards (and the invite accepted, if there is one).
      location.reload()
    } catch (e) {
      setError((e as Error).message)
      setBusy(false)
    }
  }
  const field = (key: keyof typeof form) => ({ value: form[key], onChange: (e: { target: { value: string } }) => setForm({ ...form, [key]: e.target.value }) })

  return (
    <main className="auth">
      <h1>Board</h1>
      {invite && (
        <p className="invite">
          <b>{invite.invitedBy}</b> invited you to <b>{invite.board}</b>. {mode === 'up' ? 'Create an account' : 'Sign in'} to join.
        </p>
      )}
      <form onSubmit={submit} className="stack">
        {mode === 'up' && <input {...field('name')} placeholder="Your name" aria-label="Your name" autoComplete="name" required />}
        <input {...field('email')} type="email" placeholder="Email" aria-label="Email" autoComplete="email" required />
        <input
          {...field('password')}
          type="password"
          placeholder={mode === 'up' ? 'Password (8 characters or more)' : 'Password'}
          aria-label="Password"
          autoComplete={mode === 'up' ? 'new-password' : 'current-password'}
          required
        />
        <button disabled={busy}>{mode === 'in' ? 'Sign in' : 'Create account'}</button>
        {error && <p className="error">{error}</p>}
      </form>
      <p className="muted">
        {mode === 'in' ? 'No account yet? ' : 'Have an account? '}
        <button className="link" onClick={() => (setMode(mode === 'in' ? 'up' : 'in'), setError(undefined))}>
          {mode === 'in' ? 'Create one' : 'Sign in'}
        </button>
      </p>
    </main>
  )
}
