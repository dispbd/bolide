import type { ShapeRow } from '@bolide/data'
import { useMutation, useShape } from '@bolide/react'
import { useState, type FormEvent } from 'react'
import { boardsShape, cancelInvite, invitesShape, membersShape, removeMember } from '../shared/schema.ts'
import { api, go, type Me } from './api.ts'

type Props = { board: ShapeRow<typeof boardsShape>; members: ShapeRow<typeof membersShape>[]; names: Map<string, string>; me: Me; owner: boolean; onClose: () => void }

export function Members({ board, members, names, me, owner, onClose }: Props) {
  const remove = useMutation(removeMember)
  const cancel = useMutation(cancelInvite)
  const invites = useShape(invitesShape)
  const pending = invites.rows.filter((i) => i.boardId === board.id)
  const [email, setEmail] = useState('')
  const [state, setState] = useState<{ sent?: string; error?: string }>({})

  const invite = async (e: FormEvent) => {
    e.preventDefault()
    try {
      await api(`/api/boards/${board.id}/invites`, { body: { email } })
      setState({ sent: email })
      setEmail('')
    } catch (e) {
      setState({ error: (e as Error).message })
    }
  }

  return (
    <aside className="members">
      <div className="row">
        <h3>Members</h3>
        <button className="icon" onClick={onClose} aria-label="Close">
          ✕
        </button>
      </div>
      <ul>
        {members.map((m) => (
          <li key={m.id}>
            {names.get(m.userId) ?? '…'} {m.userId === me.id && <small className="muted">(you)</small>}
            {m.role === 'owner' ? (
              <small className="muted">owner</small>
            ) : m.userId === me.id ? (
              <button
                className="link"
                onClick={() => {
                  remove.mutate({ boardId: board.id, userId: me.id })
                  go('/')
                }}
              >
                Leave
              </button>
            ) : (
              owner && (
                <button className="link" onClick={() => remove.mutate({ boardId: board.id, userId: m.userId })}>
                  Remove
                </button>
              )
            )}
          </li>
        ))}
      </ul>
      {remove.status === 'rejected' && <p className="error">{remove.error.message}</p>}
      <form onSubmit={invite} className="stack">
        <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="name@example.com" aria-label="Invite by email" required />
        <button>Send an invite</button>
      </form>
      {state.sent && <p className="muted">Sent to {state.sent}. The link works for 7 days.</p>}
      {state.error && <p className="error">{state.error}</p>}
      {pending.length > 0 && (
        <>
          <h4>Invited</h4>
          <ul>
            {pending.map((i) => (
              <li key={i.id}>
                {i.email}
                <button className="link" onClick={() => cancel.mutate({ id: i.id })}>
                  Cancel
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </aside>
  )
}
