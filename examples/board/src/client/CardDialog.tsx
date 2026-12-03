import type { ShapeRow } from '@bolide/data'
import { useMutation, useShape } from '@bolide/react'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { addComment, attachmentsShape, cardsShape, commentsShape, deleteAttachment, deleteCard, deleteComment, membersShape, updateCard } from '../shared/schema.ts'
import { api, type Me } from './api.ts'

type Props = { card: ShapeRow<typeof cardsShape>; members: ShapeRow<typeof membersShape>[]; names: Map<string, string>; me: Me; onClose: () => void }

export function CardDialog({ card, members, names, me, onClose }: Props) {
  const update = useMutation(updateCard)
  const remove = useMutation(deleteCard)
  const comments = useShape(commentsShape)
  const files = useShape(attachmentsShape)
  const thread = useMemo(() => comments.rows.filter((c) => c.cardId === card.id).sort((a, b) => a.createdAt.localeCompare(b.createdAt)), [comments.rows, card.id])
  const attached = files.rows.filter((f) => f.cardId === card.id)

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose()
    addEventListener('keydown', esc)
    return () => removeEventListener('keydown', esc)
  }, [onClose])

  return (
    <div className="backdrop" onClick={onClose}>
      <div className="dialog" role="dialog" aria-label={card.title} onClick={(e) => e.stopPropagation()}>
        <div className="row">
          <input type="checkbox" checked={card.done} aria-label="Done" onChange={() => update.mutate({ id: card.id, done: !card.done })} />
          <input
            className="title"
            defaultValue={card.title}
            key={card.title}
            aria-label="Card title"
            onBlur={(e) => e.target.value.trim() && e.target.value !== card.title && update.mutate({ id: card.id, title: e.target.value })}
            onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
          />
          <button className="icon" onClick={onClose} aria-label="Close">
            ✕
          </button>
        </div>
        <div className="fields">
          <label>
            Assignee
            <select value={card.assigneeId ?? ''} onChange={(e) => update.mutate({ id: card.id, assigneeId: e.target.value || null })}>
              <option value="">Nobody</option>
              {members.map((m) => (
                <option key={m.userId} value={m.userId}>
                  {names.get(m.userId) ?? '…'}
                </option>
              ))}
            </select>
          </label>
          <label>
            Due
            <input type="date" value={card.dueDate ?? ''} onChange={(e) => update.mutate({ id: card.id, dueDate: e.target.value || null })} />
          </label>
        </div>
        <textarea
          defaultValue={card.description}
          key={card.description}
          placeholder="Add a description…"
          aria-label="Description"
          rows={4}
          onBlur={(e) => e.target.value !== card.description && update.mutate({ id: card.id, description: e.target.value })}
        />
        {update.status === 'rejected' && <p className="error">Not saved: {update.error.message}</p>}

        <h3>Files</h3>
        <Files cardId={card.id} files={attached} />

        <h3>Comments</h3>
        <ul className="comments">
          {thread.map((c) => (
            <Comment key={c.id} comment={c} author={names.get(c.authorId)} mine={c.authorId === me.id} />
          ))}
        </ul>
        <NewComment cardId={card.id} />

        <footer className="row">
          <small className="muted">
            Added by {names.get(card.createdBy) ?? 'someone'} on {new Date(card.createdAt).toLocaleDateString()}
          </small>
          <button
            className="danger"
            onClick={() => {
              if (!confirm(`Delete "${card.title}"?`)) return
              remove.mutate({ id: card.id })
              onClose()
            }}
          >
            Delete card
          </button>
        </footer>
      </div>
    </div>
  )
}

function Files({ cardId, files }: { cardId: string; files: ShapeRow<typeof attachmentsShape>[] }) {
  const remove = useMutation(deleteAttachment)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  // Uploads go to a plain route (files need the server); the new row arrives through the shape like any other change.
  const upload = async (file: File) => {
    setBusy(true)
    setError(undefined)
    const form = new FormData()
    form.set('file', file)
    try {
      await api(`/api/cards/${cardId}/attachments`, { form })
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <ul className="files">
        {files.map((f) => (
          <li key={f.id}>
            <a href={`/api/attachments/${f.id}`}>{f.name}</a> <small className="muted">{size(f.size)}</small>
            <button className="icon" aria-label={`Remove ${f.name}`} onClick={() => remove.mutate({ id: f.id })}>
              ✕
            </button>
          </li>
        ))}
      </ul>
      <label className="upload">
        <input type="file" disabled={busy} onChange={(e) => e.target.files?.[0] && (upload(e.target.files[0]), (e.target.value = ''))} />
        {busy ? 'Uploading…' : '+ Attach a file (up to 10 MB)'}
      </label>
      {error && <p className="error">{error}</p>}
    </>
  )
}

function Comment({ comment, author, mine }: { comment: ShapeRow<typeof commentsShape>; author?: string; mine: boolean }) {
  const remove = useMutation(deleteComment)
  return (
    <li>
      <b>{author ?? 'someone'}</b> <small className="muted">{new Date(comment.createdAt).toLocaleString()}</small>
      {mine && (
        <button className="icon" aria-label="Delete comment" onClick={() => remove.mutate({ id: comment.id })}>
          ✕
        </button>
      )}
      <p>{comment.text}</p>
    </li>
  )
}

function NewComment({ cardId }: { cardId: string }) {
  const add = useMutation(addComment)
  const [text, setText] = useState('')
  const submit = (e: FormEvent) => {
    e.preventDefault()
    add.mutate({ id: crypto.randomUUID(), cardId, text })
    setText('')
  }
  return (
    <form onSubmit={submit} className="row">
      <input value={text} onChange={(e) => setText(e.target.value)} placeholder="Write a comment…" aria-label="New comment" />
      <button disabled={!text.trim()}>Send</button>
    </form>
  )
}

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(0)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`)
