// Shared by the server and the browser: the tables, who may read what, and every change the board UI can make.
// Accounts, invites and uploads go through plain routes (src/server), because they need secrets, mail or files.
import { defineMutator, defineShape, defineTable, MutatorError, query, t, type MutatorTx } from '@bolide/data'
import * as v from 'valibot'

/** Written by sign-up only. The browser syncs other people's names through `people`, never the password hash. */
export const users = defineTable('users', {
  id: t.uuid().primaryKey(),
  email: t.text().unique(),
  name: t.text(),
  passwordHash: t.text(),
  /** For mail: the locale the user signed up with. */
  locale: t.text().default('en'),
  createdAt: t.timestamp().defaultNow(),
})

export const boards = defineTable('boards', {
  id: t.uuid().primaryKey(),
  name: t.text(),
  createdAt: t.timestamp().defaultNow(),
})

/** Who may see and change a board. The key is `boardId:userId`, so a membership is one lookup. */
export const members = defineTable('members', {
  id: t.text().primaryKey(),
  boardId: t.uuid().references(() => boards, { onDelete: 'cascade' }),
  userId: t.uuid().references(() => users, { onDelete: 'cascade' }),
  role: t.enum(['owner', 'member']).default('member'),
  createdAt: t.timestamp().defaultNow(),
})

/** A board's columns ("To do", "Doing"...), ordered by `position`. */
export const lanes = defineTable('lanes', {
  id: t.uuid().primaryKey(),
  boardId: t.uuid().references(() => boards, { onDelete: 'cascade' }),
  name: t.text(),
  position: t.real(),
})

export const cards = defineTable('cards', {
  id: t.uuid().primaryKey(),
  boardId: t.uuid().references(() => boards, { onDelete: 'cascade' }),
  laneId: t.uuid().references(() => lanes, { onDelete: 'cascade' }),
  title: t.text(),
  description: t.text().default(''),
  /** Ordered within a lane. A move takes the midpoint of its new neighbours, so it changes one row. */
  position: t.real(),
  done: t.boolean().default(false),
  assigneeId: t.uuid().nullable().references(() => users, { onDelete: 'set null' }),
  dueDate: t.date().nullable(),
  createdBy: t.uuid(),
  createdAt: t.timestamp().defaultNow(),
})

export const comments = defineTable('comments', {
  id: t.uuid().primaryKey(),
  boardId: t.uuid().references(() => boards, { onDelete: 'cascade' }),
  cardId: t.uuid().references(() => cards, { onDelete: 'cascade' }),
  authorId: t.uuid(),
  text: t.text(),
  createdAt: t.timestamp().defaultNow(),
})

/** Files on cards. The row is written by the upload route; the bytes are in @bolide/storage under `files/<id>`. */
export const attachments = defineTable('attachments', {
  id: t.uuid().primaryKey(),
  boardId: t.uuid().references(() => boards, { onDelete: 'cascade' }),
  cardId: t.uuid().references(() => cards, { onDelete: 'cascade' }),
  name: t.text(),
  type: t.text(),
  size: t.integer(),
  uploadedBy: t.uuid(),
  createdAt: t.timestamp().defaultNow(),
})

/** Pending invitations. Only a hash of the token is kept, and the browser never gets it. */
export const invites = defineTable('invites', {
  id: t.uuid().primaryKey(),
  boardId: t.uuid().references(() => boards, { onDelete: 'cascade' }),
  email: t.text(),
  tokenHash: t.text().unique(),
  invitedBy: t.uuid(),
  expiresAt: t.timestamp(),
  createdAt: t.timestamp().defaultNow(),
})

export const tables = [users, boards, members, lanes, cards, comments, attachments, invites]

// Read rules. Each user syncs the boards they belong to and everything on them. The server applies the rules (the
// browser can't widen them) and reloads a shape when one of the user's memberships changes.
const myBoards = (userId: string) => query(members, 'boardId', { userId })
const onMyBoards = (userId: string | undefined) => (userId ? { boardId: { in: myBoards(userId) } } : false)

export const boardsShape = defineShape('boards.mine', boards, { where: ({ userId }) => (userId ? { id: { in: myBoards(userId) } } : false) })
export const membersShape = defineShape('members.mine', members, { where: ({ userId }) => onMyBoards(userId) })
export const lanesShape = defineShape('lanes.mine', lanes, { where: ({ userId }) => onMyBoards(userId) })
export const cardsShape = defineShape('cards.mine', cards, { where: ({ userId }) => onMyBoards(userId) })
export const commentsShape = defineShape('comments.mine', comments, { where: ({ userId }) => onMyBoards(userId) })
export const attachmentsShape = defineShape('attachments.mine', attachments, { where: ({ userId }) => onMyBoards(userId) })
export const invitesShape = defineShape('invites.mine', invites, { columns: ['boardId', 'email', 'invitedBy', 'expiresAt', 'createdAt'], where: ({ userId }) => onMyBoards(userId) })
/** The people the user shares a board with (and the user): names and emails, nothing else. */
export const peopleShape = defineShape('people', users, {
  columns: ['email', 'name'],
  where: ({ userId }) => (userId ? { id: { in: query(members, 'userId', { boardId: { in: myBoards(userId) } }) } } : false),
})

export const shapes = [boardsShape, membersShape, lanesShape, cardsShape, commentsShape, attachmentsShape, invitesShape, peopleShape]

const id = v.pipe(v.string(), v.uuid())
const text = (what: string, max: number) => v.pipe(v.string(), v.trim(), v.minLength(1, `${what} can't be empty`), v.maxLength(max, `${what} is too long`))
const position = v.pipe(v.number(), v.finite())

export const membership = (boardId: string, userId: string) => `${boardId}:${userId}`

/**
 * The user's membership of a board, or a refusal. Someone else's board looks the same as a missing one. Only the
 * server has every membership, so in the browser the change shows and the server's answer decides.
 */
export async function memberOf(tx: MutatorTx, side: 'client' | 'server', boardId: string, userId: string | undefined, role?: 'owner') {
  if (!userId) throw new MutatorError('forbidden', 'sign in first')
  const member = await tx.get(members, membership(boardId, userId))
  if (side === 'client') return member
  if (!member) throw new MutatorError('not_found', 'no such board')
  if (role && member.role !== role) throw new MutatorError('forbidden', 'only the owner can do that')
  return member
}

async function cardOf(tx: MutatorTx, side: 'client' | 'server', cardId: string, userId: string | undefined) {
  const card = await tx.get(cards, cardId)
  if (!card) throw new MutatorError('not_found', 'no such card')
  await memberOf(tx, side, card.boardId, userId)
  return card
}

async function laneOf(tx: MutatorTx, side: 'client' | 'server', laneId: string, userId: string | undefined) {
  const lane = await tx.get(lanes, laneId)
  if (!lane) throw new MutatorError('not_found', 'no such lane')
  await memberOf(tx, side, lane.boardId, userId)
  return lane
}

export const createBoard = defineMutator({
  name: 'boards.create',
  // The browser picks every id, so the board and its lanes have their final keys at once.
  input: v.object({ id, name: text('A board name', 100), lanes: v.pipe(v.array(v.object({ id, name: text('A lane name', 60) })), v.maxLength(10)) }),
  async run({ tx, input, userId }) {
    if (!userId) throw new MutatorError('forbidden', 'sign in first')
    await tx.insert(boards, { id: input.id, name: input.name })
    await tx.insert(members, { id: membership(input.id, userId), boardId: input.id, userId, role: 'owner' })
    for (const [i, lane] of input.lanes.entries()) await tx.insert(lanes, { id: lane.id, boardId: input.id, name: lane.name, position: i + 1 })
  },
})

export const renameBoard = defineMutator({
  name: 'boards.rename',
  input: v.object({ id, name: text('A board name', 100) }),
  async run({ tx, input, userId, side }) {
    await memberOf(tx, side, input.id, userId, 'owner')
    await tx.update(boards, input.id, { name: input.name })
  },
})

/** Removes someone from a board: the owner removes members, anyone may leave. The owner can't leave. */
export const removeMember = defineMutator({
  name: 'members.remove',
  input: v.object({ boardId: id, userId: id }),
  async run({ tx, input, userId, side }) {
    const self = input.userId === userId
    const me = await memberOf(tx, side, input.boardId, userId, self ? undefined : 'owner')
    if (self && me?.role === 'owner') throw new MutatorError('conflict', 'the owner can delete the board but not leave it')
    if (!(await tx.get(members, membership(input.boardId, input.userId)))) {
      if (side === 'server') throw new MutatorError('not_found', 'not a member')
      return
    }
    await tx.delete(members, membership(input.boardId, input.userId))
  },
})

export const addLane = defineMutator({
  name: 'lanes.add',
  input: v.object({ id, boardId: id, name: text('A lane name', 60), position }),
  async run({ tx, input, userId, side }) {
    await memberOf(tx, side, input.boardId, userId)
    await tx.insert(lanes, input)
  },
})

export const renameLane = defineMutator({
  name: 'lanes.rename',
  input: v.object({ id, name: text('A lane name', 60) }),
  async run({ tx, input, userId, side }) {
    await laneOf(tx, side, input.id, userId)
    await tx.update(lanes, input.id, { name: input.name })
  },
})

export const addCard = defineMutator({
  name: 'cards.add',
  input: v.object({ id, laneId: id, title: text('A card title', 200), position }),
  async run({ tx, input, userId, side }) {
    const lane = await laneOf(tx, side, input.laneId, userId)
    await tx.insert(cards, { ...input, boardId: lane.boardId, createdBy: userId! })
  },
})

export const updateCard = defineMutator({
  name: 'cards.update',
  input: v.object({
    id,
    title: v.optional(text('A card title', 200)),
    description: v.optional(v.pipe(v.string(), v.maxLength(10_000, 'the description is too long'))),
    done: v.optional(v.boolean()),
    assigneeId: v.optional(v.nullable(id)),
    dueDate: v.optional(v.nullable(v.pipe(v.string(), v.isoDate('a due date is YYYY-MM-DD')))),
  }),
  async run({ tx, input: { id, ...patch }, userId, side }) {
    const card = await cardOf(tx, side, id, userId)
    // Only members can be assigned; the browser may not know every membership yet, so the server decides.
    if (patch.assigneeId && side === 'server' && !(await tx.get(members, membership(card.boardId, patch.assigneeId)))) {
      throw new MutatorError('invalid_input', 'the assignee is not on this board')
    }
    await tx.update(cards, id, patch)
  },
})

export const moveCard = defineMutator({
  name: 'cards.move',
  input: v.object({ id, laneId: id, position }),
  async run({ tx, input, userId, side }) {
    const card = await cardOf(tx, side, input.id, userId)
    const lane = await laneOf(tx, side, input.laneId, userId)
    if (lane.boardId !== card.boardId) throw new MutatorError('invalid_input', 'a card stays on its board')
    await tx.update(cards, input.id, { laneId: input.laneId, position: input.position })
  },
})

export const addComment = defineMutator({
  name: 'comments.add',
  input: v.object({ id, cardId: id, text: text('A comment', 5000) }),
  async run({ tx, input, userId, side }) {
    const card = await cardOf(tx, side, input.cardId, userId)
    await tx.insert(comments, { ...input, boardId: card.boardId, authorId: userId! })
  },
})

export const deleteComment = defineMutator({
  name: 'comments.delete',
  input: v.object({ id }),
  async run({ tx, input, userId, side }) {
    const comment = await tx.get(comments, input.id)
    if (!comment) throw new MutatorError('not_found', 'no such comment')
    await memberOf(tx, side, comment.boardId, userId)
    if (comment.authorId !== userId) throw new MutatorError('forbidden', 'only its author can delete a comment')
    await tx.delete(comments, input.id)
  },
})

// Deletes. What hangs off a deleted row (lanes, cards, comments, attachments) goes with it, in the database and,
// from the same `onDelete` in the tables above, in the browser at once. The server also removes the attachments'
// files (src/server/deletes.ts).

export const deleteBoard = defineMutator({
  name: 'boards.delete',
  input: v.object({ id }),
  async run({ tx, input, userId, side }) {
    await memberOf(tx, side, input.id, userId, 'owner')
    await tx.delete(boards, input.id)
  },
})

export const deleteLane = defineMutator({
  name: 'lanes.delete',
  input: v.object({ id }),
  async run({ tx, input, userId, side }) {
    await laneOf(tx, side, input.id, userId)
    await tx.delete(lanes, input.id)
  },
})

export const deleteCard = defineMutator({
  name: 'cards.delete',
  input: v.object({ id }),
  async run({ tx, input, userId, side }) {
    await cardOf(tx, side, input.id, userId)
    await tx.delete(cards, input.id)
  },
})

export const deleteAttachment = defineMutator({
  name: 'attachments.delete',
  input: v.object({ id }),
  async run({ tx, input, userId, side }) {
    const file = await tx.get(attachments, input.id)
    if (!file) throw new MutatorError('not_found', 'no such file')
    await memberOf(tx, side, file.boardId, userId)
    await tx.delete(attachments, input.id)
  },
})

export const cancelInvite = defineMutator({
  name: 'invites.cancel',
  input: v.object({ id }),
  async run({ tx, input, userId, side }) {
    const invite = await tx.get(invites, input.id)
    if (!invite) throw new MutatorError('not_found', 'no such invite')
    await memberOf(tx, side, invite.boardId, userId)
    await tx.delete(invites, input.id)
  },
})

export const mutators = [
  createBoard,
  renameBoard,
  removeMember,
  addLane,
  renameLane,
  addCard,
  updateCard,
  moveCard,
  addComment,
  deleteComment,
  deleteBoard,
  deleteLane,
  deleteCard,
  deleteAttachment,
  cancelInvite,
]
