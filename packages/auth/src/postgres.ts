import { BolideError } from '@bolide/core'
import type { SessionStore } from './store.ts'

/** The one method the store needs. postgres.js clients have it (`sql.unsafe`); wrap other clients to match. */
export interface SqlClient {
  unsafe(query: string, params?: unknown[]): PromiseLike<readonly Record<string, unknown>[]>
}

/**
 * Sessions in a Postgres table, so they survive restarts and every instance sees them. The table
 * (`bolide_sessions` by default) is created at boot. Keys are hashes of the session tokens.
 * Expired rows are never returned, and are deleted now and then as sessions are written.
 */
export function postgresSessionStore(sql: SqlClient, options: { table?: string } = {}): SessionStore {
  const table = options.table ?? 'bolide_sessions'
  if (!/^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/.test(table)) throw new BolideError(`postgresSessionStore table must be a plain identifier like "bolide_sessions", got "${table}".`)
  let writes = 0
  return {
    async setup() {
      await sql.unsafe(`create table if not exists ${table} (key text primary key, value text not null, expires_at timestamptz)`)
      await sql.unsafe(`create index if not exists ${table.replace('.', '_')}_expires on ${table} (expires_at)`)
    },
    async get(key) {
      const [row] = await sql.unsafe(`select value from ${table} where key = $1 and (expires_at is null or expires_at > now())`, [key])
      return row?.value as string | undefined
    },
    async set(key, value, ttl) {
      if (++writes % 1000 === 0) await sql.unsafe(`delete from ${table} where expires_at <= now()`)
      await sql.unsafe(
        `insert into ${table} (key, value, expires_at) values ($1, $2, $3)
         on conflict (key) do update set value = excluded.value, expires_at = excluded.expires_at`,
        [key, value, ttl === undefined ? null : new Date(Date.now() + ttl).toISOString()],
      )
    },
    async delete(key) {
      await sql.unsafe(`delete from ${table} where key = $1`, [key])
    },
  }
}
