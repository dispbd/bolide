import { SendMail } from '@bolide/mail/queue'
import { defineJob, defineSchedule } from '@bolide/queue'
import { Db, Settings } from './db.ts'
import { i18n } from './i18n.ts'

interface Due {
  userId: string
  email: string
  locale: string
  title: string
  board: string
  boardId: string
  dueDate: string
  today: string
}

/**
 * Every morning, one mail per person with open cards assigned to them that are due today or overdue, in the
 * person's language, on boards they are still on. Runs once per day however many instances there are (the scheduler
 * enqueues each slot with a key). Each mail is its own `SendMail` job, keyed by person and day, so a retried digest
 * doesn't mail anyone twice and one failing address doesn't hold up the others.
 */
export const Digest = defineJob({
  name: 'cards.digest',
  inject: { sql: Db, settings: Settings },
  timeout: '10m',
  handler: async (_payload, { sql, settings }, { enqueue }) => {
    const rows = await sql<Due[]>`
      select u.id as "userId", u.email, u.locale, c.title, b.name as board, b.id as "boardId",
        c.due_date::text as "dueDate", current_date::text as today
      from cards c join users u on u.id = c.assignee_id join boards b on b.id = c.board_id
      join members m on m.board_id = c.board_id and m.user_id = c.assignee_id
      where not c.done and c.due_date <= current_date
      order by u.id, c.due_date, c.title`
    const byUser = new Map<string, Due[]>()
    for (const row of rows) byUser.set(row.userId, [...(byUser.get(row.userId) ?? []), row])
    for (const cards of byUser.values()) {
      const { userId, email, locale, today } = cards[0]!
      const t = i18n.in(locale)
      const list = cards.map((c) => t.t('digest.line', { title: c.title, board: c.board, due: new Date(`${c.dueDate}T00:00:00`) })).join('\n')
      await enqueue(
        SendMail,
        { to: email, subject: t.t('digest.subject', { count: cards.length }), text: t.t('digest.body', { list, link: `${settings.appUrl}/b/${cards[0]!.boardId}` }) },
        { key: `digest:${userId}:${today}` },
      )
    }
  },
})

/** At 07:00 UTC. */
export const schedules = [defineSchedule({ cron: '0 7 * * *', job: Digest })]
