import type { ShapeRow } from '@bolide/data'
import { useMutation, useShape } from '@bolide/react'
import { useMemo, useState, type DragEvent, type FormEvent } from 'react'
import { addCard, addLane, boardsShape, cardsShape, deleteBoard, deleteLane, lanesShape, membersShape, moveCard, peopleShape, renameBoard, renameLane } from '../shared/schema.ts'
import { between, byPosition, go, type Me } from './api.ts'
import { CardDialog } from './CardDialog.tsx'
import { Members } from './Members.tsx'

type Card = ShapeRow<typeof cardsShape>
type Lane = ShapeRow<typeof lanesShape>

export function Board({ board, me }: { board: ShapeRow<typeof boardsShape>; me: Me }) {
  const lanes = useShape(lanesShape)
  const cards = useShape(cardsShape)
  const members = useShape(membersShape)
  const people = useShape(peopleShape)
  const rename = useMutation(renameBoard)
  const remove = useMutation(deleteBoard)
  const add = useMutation(addLane)
  const [open, setOpen] = useState<string>()
  const [showMembers, setShowMembers] = useState(false)

  const mine = useMemo(() => byPosition(lanes.rows.filter((l) => l.boardId === board.id)), [lanes.rows, board.id])
  const boardCards = useMemo(() => cards.rows.filter((c) => c.boardId === board.id), [cards.rows, board.id])
  const boardMembers = members.rows.filter((m) => m.boardId === board.id)
  const owner = boardMembers.some((m) => m.userId === me.id && m.role === 'owner')
  const names = useMemo(() => new Map(people.rows.map((p) => [p.id, p.name])), [people.rows])
  const openCard = boardCards.find((c) => c.id === open)

  const newLane = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault()
    const input = e.currentTarget.elements.namedItem('lane') as HTMLInputElement
    if (!input.value.trim()) return
    add.mutate({ id: crypto.randomUUID(), boardId: board.id, name: input.value, position: between(mine.at(-1)?.position, undefined) })
    input.value = ''
  }

  return (
    <section className="board">
      <header>
        {owner ? (
          <input className="title" defaultValue={board.name} key={board.name} aria-label="Board name" onBlur={(e) => e.target.value.trim() && e.target.value !== board.name && rename.mutate({ id: board.id, name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
        ) : (
          <h2>{board.name}</h2>
        )}
        <span className="spacer" />
        <span className="avatars">
          {boardMembers.map((m) => (
            <span key={m.id} className="avatar" title={names.get(m.userId)}>
              {initials(names.get(m.userId))}
            </span>
          ))}
        </span>
        <button onClick={() => setShowMembers(!showMembers)}>Members</button>
        {owner && (
          <button
            className="danger"
            onClick={() => {
              if (!confirm(`Delete "${board.name}" with all its cards, for everyone?`)) return
              remove.mutate({ id: board.id })
              go('/')
            }}
          >
            Delete
          </button>
        )}
      </header>
      {rename.status === 'rejected' && <p className="error">{rename.error.message}</p>}
      <div className="lanes">
        {mine.map((lane) => (
          <LaneView key={lane.id} lane={lane} cards={byPosition(boardCards.filter((c) => c.laneId === lane.id))} names={names} onOpen={setOpen} />
        ))}
        <form className="new-lane" onSubmit={newLane}>
          <input name="lane" placeholder="+ Add a lane" aria-label="New lane" />
        </form>
      </div>
      {openCard && <CardDialog card={openCard} members={boardMembers} names={names} me={me} onClose={() => setOpen(undefined)} />}
      {showMembers && <Members board={board} members={boardMembers} names={names} me={me} owner={owner} onClose={() => setShowMembers(false)} />}
    </section>
  )
}

function LaneView({ lane, cards, names, onOpen }: { lane: Lane; cards: Card[]; names: Map<string, string>; onOpen: (id: string) => void }) {
  const add = useMutation(addCard)
  const move = useMutation(moveCard)
  const rename = useMutation(renameLane)
  const remove = useMutation(deleteLane)
  const [title, setTitle] = useState('')
  const [over, setOver] = useState<number>()

  const submit = (e: FormEvent) => {
    e.preventDefault()
    add.mutate({ id: crypto.randomUUID(), laneId: lane.id, title, position: between(cards.at(-1)?.position, undefined) })
    setTitle('')
  }

  // Dropping a card before the card at `index` (or at the end) gives it the position between its new neighbours.
  const drop = (e: DragEvent, index: number) => {
    e.preventDefault()
    setOver(undefined)
    const id = e.dataTransfer.getData('text/card')
    if (!id) return
    const rest = cards.filter((c) => c.id !== id)
    const at = Math.min(index, rest.length)
    if (cards[index]?.id === id) return
    move.mutate({ id, laneId: lane.id, position: between(rest[at - 1]?.position, rest[at]?.position) })
  }
  const dragOver = (e: DragEvent, index: number) => {
    if (!e.dataTransfer.types.includes('text/card')) return
    e.preventDefault()
    e.stopPropagation()
    setOver(index)
  }

  return (
    <div className="lane" onDragOver={(e) => dragOver(e, cards.length)} onDragLeave={() => setOver(undefined)} onDrop={(e) => drop(e, cards.length)}>
      <div className="lane-head">
        <input defaultValue={lane.name} key={lane.name} aria-label="Lane name" onBlur={(e) => e.target.value.trim() && e.target.value !== lane.name && rename.mutate({ id: lane.id, name: e.target.value })} onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()} />
        <span className="count">{cards.length}</span>
        <button
          className="icon"
          aria-label={`Delete lane ${lane.name}`}
          onClick={() => (!cards.length || confirm(`Delete "${lane.name}" and its ${cards.length} cards?`)) && remove.mutate({ id: lane.id })}
        >
          ✕
        </button>
      </div>
      <ol>
        {cards.map((card, i) => (
          <li
            key={card.id}
            className={`card${card.done ? ' done' : ''}${over === i ? ' drop-before' : ''}`}
            draggable
            onDragStart={(e) => (e.dataTransfer.setData('text/card', card.id), (e.dataTransfer.effectAllowed = 'move'))}
            onDragOver={(e) => dragOver(e, i)}
            onDrop={(e) => (e.stopPropagation(), drop(e, i))}
            onClick={() => onOpen(card.id)}
          >
            <span>{card.title}</span>
            <CardBadges card={card} names={names} />
          </li>
        ))}
        {over === cards.length && <li className="drop-end" />}
      </ol>
      <form onSubmit={submit}>
        <input value={title} onChange={(e) => setTitle(e.target.value)} placeholder="+ Add a card" aria-label={`New card in ${lane.name}`} />
      </form>
      {(add.status === 'rejected' || move.status === 'rejected') && <p className="error">{(add.error ?? move.error)?.message}</p>}
    </div>
  )
}

function CardBadges({ card, names }: { card: Card; names: Map<string, string> }) {
  const today = new Date().toISOString().slice(0, 10)
  if (!card.dueDate && !card.assigneeId && !card.description) return null
  return (
    <small className="badges">
      {card.dueDate && <span className={!card.done && card.dueDate <= today ? 'due late' : 'due'}>{new Date(`${card.dueDate}T00:00:00`).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })}</span>}
      {card.description && <span title="Has a description">≡</span>}
      {card.assigneeId && (
        <span className="avatar small" title={names.get(card.assigneeId)}>
          {initials(names.get(card.assigneeId))}
        </span>
      )}
    </small>
  )
}

export const initials = (name = '?') =>
  name
    .split(/\s+/)
    .slice(0, 2)
    .map((w) => w[0]?.toUpperCase())
    .join('')
