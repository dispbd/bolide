import { useClientStatus, useMutation, useShape } from '@bolide/react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { boardsShape, createBoard } from '../shared/schema.ts'
import { api, go, readRoute, type Me, type Route } from './api.ts'
import { Board } from './Board.tsx'

export function App({ me, signOut }: { me: Me; signOut: () => void }) {
  const route = useRoute()
  const boards = useShape(boardsShape)
  const sync = useClientStatus()
  const sorted = useMemo(() => [...boards.rows].sort((a, b) => a.name.localeCompare(b.name)), [boards.rows])
  const current = route.page === 'board' ? boards.rows.find((b) => b.id === route.id) : undefined

  return (
    <div className="layout">
      <aside>
        <h1>
          <a href="/" onClick={(e) => (e.preventDefault(), go('/'))}>
            Board
          </a>
        </h1>
        <nav>
          {sorted.map((b) => (
            <a key={b.id} href={`/b/${b.id}`} className={b.id === current?.id ? 'current' : undefined} onClick={(e) => (e.preventDefault(), go(`/b/${b.id}`))}>
              {b.name}
            </a>
          ))}
        </nav>
        <NewBoard />
        <footer>
          <span title={me.email}>{me.name}</span>
          <button className="link" onClick={signOut}>
            Sign out
          </button>
        </footer>
      </aside>
      <main>
        {route.page === 'invite' ? (
          <Accept token={route.token} />
        ) : boards.status === 'loading' ? (
          <p className="muted">Loading…</p>
        ) : current ? (
          <Board board={current} me={me} />
        ) : route.page === 'board' ? (
          <p className="muted">This board isn't here: it was deleted, or you were removed from it.</p>
        ) : (
          <Welcome count={boards.rows.length} />
        )}
        {!sync.online && (
          <p className="status">Offline{sync.pending ? `: ${sync.pending} change${sync.pending > 1 ? 's' : ''} will be sent when the server is back` : ''}.</p>
        )}
      </main>
    </div>
  )
}

function useRoute(): Route {
  const [route, setRoute] = useState(readRoute)
  useEffect(() => {
    const update = () => setRoute(readRoute())
    addEventListener('popstate', update)
    return () => removeEventListener('popstate', update)
  }, [])
  return route
}

function NewBoard() {
  const create = useMutation(createBoard)
  const [name, setName] = useState('')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    const id = crypto.randomUUID()
    // The board, its owner and three lanes appear at once; the server confirms them a moment later.
    create.mutate({ id, name, lanes: ['To do', 'Doing', 'Done'].map((n) => ({ id: crypto.randomUUID(), name: n })) })
    setName('')
    go(`/b/${id}`)
  }
  return (
    <form onSubmit={submit}>
      <input value={name} onChange={(e) => setName(e.target.value)} placeholder="+ New board" aria-label="New board" />
    </form>
  )
}

function Welcome({ count }: { count: number }) {
  return (
    <div className="welcome">
      <h2>{count ? 'Pick a board' : 'Make your first board'}</h2>
      <p className="muted">
        Boards have lanes and cards. Invite people by email from a board's <b>Members</b>: whatever anyone changes shows for everyone at once, and keeps
        working offline.
      </p>
    </div>
  )
}

/** One request per link, even when React runs the effect twice. */
const accepting = new Map<string, Promise<{ boardId: string }>>()

/** Opened from an invite mail while signed in: join, then open the board; it shows once it has synced. */
function Accept({ token }: { token: string }) {
  const [error, setError] = useState<string>()
  useEffect(() => {
    if (!accepting.has(token)) accepting.set(token, api(`/api/invites/${token}/accept`, { method: 'POST' }))
    accepting.get(token)!.then(
      ({ boardId }) => go(`/b/${boardId}`),
      (e: Error) => setError(e.message),
    )
  }, [token])
  return error ? <p className="error">{error}</p> : <p className="muted">Joining…</p>
}
