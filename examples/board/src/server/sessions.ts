import type { SessionStore } from '@bolide/auth'
import type { Sql } from 'postgres'

/**
 * Sessions for @bolide/auth in the `sessions` table, so they survive restarts and every instance sees them. The
 * keys are hashes of the session tokens (auth hashes them before they get here). Expired rows are never returned;
 * the `sessions.sweep` job (jobs.ts) deletes them.
 */
export function postgresSessionStore(sql: Sql): SessionStore & { sweep(): Promise<number> } {
  return {
    async get(key) {
      const [row] = await sql<{ value: string }[]>`select value from sessions where key = ${key} and (expires_at is null or expires_at > now())`
      return row?.value
    },
    async set(key, value, ttl) {
      const expires = ttl === undefined ? null : new Date(Date.now() + ttl)
      await sql`insert into sessions (key, value, expires_at) values (${key}, ${value}, ${expires})
        on conflict (key) do update set value = excluded.value, expires_at = excluded.expires_at`
    },
    async delete(key) {
      await sql`delete from sessions where key = ${key}`
    },
    async sweep() {
      return (await sql`delete from sessions where expires_at <= now()`).count
    },
  }
}
