import type { App } from '@bolide/core'
import { migrate, readMigrations } from '@bolide/data/server'
import postgres from 'postgres'
import { buildApp } from './app.ts'

/**
 * The server, for `vite` in development and `dist/server` in production. In development new migrations are
 * applied at start; in production run `npm run db:migrate` as a deploy step.
 */
export default async function createServer(): Promise<App> {
  // The URL matches docker-compose.yml.
  const url = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:5432/todos'
  const sql = postgres(url, { onnotice: () => {} })
  if (process.env.NODE_ENV !== 'production') {
    const { applied } = await migrate(sql, await readMigrations('migrations'))
    if (applied.length) console.log(`applied ${applied.join(', ')}`)
  }
  const app = await buildApp({ sql, url })
  // The connection pool would otherwise outlive the app (and keep the process alive).
  return { ...app, close: async () => (await app.close(), await sql.end({ timeout: 5 })) }
}
