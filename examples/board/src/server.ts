import type { App } from '@bolide/core'
import { migrate, readMigrations, shapeline } from '@bolide/data/server'
import { consoleTransport, httpTransport } from '@bolide/mail'
import { postgresQueue } from '@bolide/queue'
import { diskStorage } from '@bolide/storage'
import postgres from 'postgres'
import { buildApp } from './app.ts'

/**
 * The server, for `vite` in development and `dist/server` in production. New migrations are applied at start in
 * development, and in production with `MIGRATE=true` (as in the Docker image).
 *
 * - DATABASE_URL: Postgres (docker-compose.yml starts one).
 * - UPLOAD_DIR: where attached files go. Default `.uploads`.
 * - MAIL_API_URL: Mailpit's send API (docker-compose.yml), or swap `httpTransport` for your provider. Without it, mail is logged.
 * - APP_URL: the public address, for links in mail. MAIL_FROM: the sender.
 * - SHAPELINE_URL: serve shapes from a running shapeline (github.com/dispbd/shapeline) instead of the app's own
 *   replication; SHAPELINE_SECRET is its `SECRET`.
 */
export default async function createServer(): Promise<App> {
  const url = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/board'
  const sql = postgres(url, { onnotice: () => {} })
  if (process.env.NODE_ENV !== 'production' || process.env.MIGRATE === 'true') {
    const { applied } = await migrate(sql, await readMigrations('migrations'))
    if (applied.length) console.log(`applied ${applied.join(', ')}`)
  }
  const mailApi = process.env.MAIL_API_URL
  const app = await buildApp({
    sql,
    url,
    slot: process.env.REPLICATION_SLOT || undefined,
    sync: process.env.SHAPELINE_URL ? shapeline({ url: process.env.SHAPELINE_URL, secret: process.env.SHAPELINE_SECRET || undefined }) : undefined,
    storage: diskStorage(process.env.UPLOAD_DIR || '.uploads'),
    // Jobs live in Postgres, so a restart doesn't lose them and every instance shares them.
    queue: postgresQueue(sql),
    mailFrom: process.env.MAIL_FROM || undefined,
    mail: mailApi ? httpTransport({ url: mailApi, body: mailpitBody }) : consoleTransport(),
  })
  // The connection pool would otherwise outlive the app (and keep the process alive).
  return { ...app, close: async () => (await app.close(), await sql.end({ timeout: 5 })) }
}

/** Mailpit's `POST /api/v1/send` body. Other providers take a similar one. */
function mailpitBody(mail: { from: string; to: readonly string[]; subject: string; text?: string; html?: string }) {
  const address = (a: string) => {
    const m = /^(.*)<(.+)>$/.exec(a)
    return m ? { Name: m[1]!.trim(), Email: m[2]! } : { Email: a }
  }
  return { From: address(mail.from), To: mail.to.map(address), Subject: mail.subject, Text: mail.text, HTML: mail.html }
}
