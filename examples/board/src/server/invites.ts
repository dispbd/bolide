import { authenticated, CurrentSession } from '@bolide/auth'
import { defineRoute, HttpError } from '@bolide/core'
import { SendMail } from '@bolide/mail/queue'
import { Queue } from '@bolide/queue'
import { createHash, randomBytes } from 'node:crypto'
import * as v from 'valibot'
import { membership } from '../shared/schema.ts'
import { Users } from './accounts.ts'
import { Db, Settings } from './db.ts'
import { countUse } from './limits.ts'
import { T } from './i18n.ts'

const DAYS = 7
const INVITES_PER_DAY = 20
/** Tokens are 256 random bits; the database keeps their SHA-256, so a leaked table can't be used to join boards. */
const hash = (token: string) => createHash('sha256').update(token).digest('base64url')
const uuid = v.pipe(v.string(), v.uuid())
const token = v.object({ token: v.pipe(v.string(), v.regex(/^[\w-]{43}$/, 'not an invite link')) })

export const invite = defineRoute({
  method: 'POST',
  path: '/api/boards/:boardId/invites',
  summary: 'Invite someone to a board by email',
  use: [authenticated],
  params: v.object({ boardId: uuid }),
  body: v.object({ email: v.pipe(v.string(), v.trim(), v.toLowerCase(), v.email('that is not an email address'), v.maxLength(200)) }),
  response: v.object({ id: v.string() }),
  status: 201,
  inject: { sql: Db, session: CurrentSession, users: Users, queue: Queue, settings: Settings, t: T },
  handler: async ({ params, body }, { sql, session, users, queue, settings, t }) => {
    const userId = session.userId!
    const [board] = await sql<{ name: string }[]>`select b.name from boards b join members m on m.board_id = b.id where b.id = ${params.boardId} and m.user_id = ${userId}`
    if (!board) throw new HttpError(404, 'no such board')
    // Invites send mail to any address with the board's and the sender's names in it, so they are limited.
    // Counted per mail sent, whatever happens to the invite after, and before anything else, so parallel requests count too.
    const sent = await countUse(sql, `invites:${userId}`, '1 day')
    if (sent > INVITES_PER_DAY) throw new HttpError(429, `at most ${INVITES_PER_DAY} invites a day`)
    const [already] = await sql`select 1 from members m join users u on u.id = m.user_id where m.board_id = ${params.boardId} and u.email = ${body.email}`
    if (already) throw new HttpError(409, 'they are already on this board')
    const inviter = (await users.find(userId))!
    const secret = randomBytes(32).toString('base64url')
    const id = crypto.randomUUID()
    // The row reaches the board's members through the invites shape, so everyone sees who was invited.
    await sql`insert into invites (id, board_id, email, token_hash, invited_by, expires_at)
      values (${id}, ${params.boardId}, ${body.email}, ${hash(secret)}, ${userId}, now() + ${`${DAYS} days`}::interval)`
    // Sent by the queue's worker with retries, so a slow mail provider doesn't hold up the request.
    // The invitee has no locale yet; the inviter's is the best guess.
    const args = { name: inviter.name, board: board.name }
    await queue.enqueue(SendMail, {
      to: body.email,
      subject: t.t('invite.subject', args),
      text: t.t('invite.body', { ...args, link: `${settings.appUrl}/invite/${secret}` }),
    })
    return { id }
  },
})

/** For the invite page: what the link is for, before the visitor signs in. */
export const showInvite = defineRoute({
  method: 'GET',
  path: '/api/invites/:token',
  summary: 'What an invite link is for',
  params: token,
  response: v.object({ board: v.string(), invitedBy: v.string(), email: v.string() }),
  inject: { sql: Db },
  handler: async ({ params }, { sql }) => {
    const [row] = await sql<{ board: string; invitedBy: string; email: string }[]>`
      select b.name as board, u.name as "invitedBy", i.email from invites i
      join boards b on b.id = i.board_id join users u on u.id = i.invited_by
      where i.token_hash = ${hash(params.token)} and i.expires_at > now()`
    if (!row) throw new HttpError(404, 'this invite has expired or was cancelled')
    return row
  },
})

/** Whoever opens the link while signed in joins the board; the invite is used up. */
export const acceptInvite = defineRoute({
  method: 'POST',
  path: '/api/invites/:token/accept',
  summary: 'Join a board with an invite',
  use: [authenticated],
  params: token,
  response: v.object({ boardId: v.string() }),
  inject: { sql: Db, session: CurrentSession },
  handler: async ({ params }, { sql, session }) => {
    const userId = session.userId!
    const boardId = await sql.begin(async (tx) => {
      const [invite] = await tx<{ boardId: string }[]>`delete from invites where token_hash = ${hash(params.token)} and expires_at > now() returning board_id as "boardId"`
      if (!invite) return undefined
      await tx`insert into members (id, board_id, user_id) values (${membership(invite.boardId, userId)}, ${invite.boardId}, ${userId}) on conflict (id) do nothing`
      return invite.boardId
    })
    if (!boardId) throw new HttpError(404, 'this invite has expired or was cancelled')
    return { boardId }
  },
})
