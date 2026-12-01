import { Mailer } from '@bolide/mail'
import { defineJob, defineSchedule } from '@bolide/queue'
import { Db, Settings } from './db.ts'
import { i18n } from './i18n.ts'
import type { postgresSessionStore } from './sessions.ts'

interface Due {
  userId: string
  email: string
  locale: string
  title: string
  board: string
  boardId: string
  dueDate: string
}

/**
 * Every morning, one mail per person with open cards assigned to them that are due today or overdue, in the
 * person's language, on boards they are still on. Runs once per day however many instances there are (the scheduler
 * enqueues each slot with a key). Each sent mail is recorded in `digests`, so when a send fails and the job is retried,
 * the people already mailed are skipped. (A job can't enqueue other jobs yet, which would make each mail its own.)
 */
export const Digest = defineJob({
  name: 'cards.digest',
  inject: { sql: Db, mailer: Mailer, settings: Settings },
  timeout: '10m',
  handler: async (_payload, { sql, mailer, settings }, { signal }) => {
    const rows = await sql<Due[]>`
      select u.id as "userId", u.email, u.locale, c.title, b.name as board, b.id as "boardId", c.due_date::text as "dueDate"
      from cards c join users u on u.id = c.assignee_id join boards b on b.id = c.board_id
      join members m on m.board_id = c.board_id and m.user_id = c.assignee_id
      where not c.done and c.due_date <= current_date
        and not exists (select 1 from digests d where d.user_id = u.id and d.day = current_date)
      order by u.id, c.due_date, c.title`
    const byUser = new Map<string, Due[]>()
    for (const row of rows) byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), row])
    for (const cards of byUser.values()) {
      const { email, locale } = cards[0]!
      const t = i18n.in(locale)
      const list = cards.map((c) => t.t('digest.line', { title: c.title, board: c.board, due: new Date(`${c.dueDate}T00:00:00`) })).join('\n')
      signal.throwIfAborted()
      await mailer.send({ to: email, subject: t.t('digest.subject', { count: cards.length }), text: t.t('digest.body', { list, link: `${settings.appUrl}/b/${cards[0]!.boardId}` }) })
      await sql`insert into digests (user_id, day) values (${cards[0]!.userId}, current_date) on conflict do nothing`
    }
  },
})

/** Removes expired sessions and expired limit counters (limits.ts), which otherwise pile up. */
export function sessionSweep(store: ReturnType<typeof postgresSessionStore>) {
  return defineJob({
    name: 'sessions.sweep',
    inject: { sql: Db },
    handler: async (_payload, { sql }) => {
      await store.sweep()
      await sql`delete from limits where until <= now()`
    },
  })
}

/** UTC times: the digest at 07:00, the sweep hourly. */
export const schedules = (sweep: ReturnType<typeof sessionSweep>) => [
  defineSchedule({ cron: '0 7 * * *', job: Digest }),
  defineSchedule({ cron: '@hourly', job: sweep }),
]
