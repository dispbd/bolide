import { BolideError } from '@bolide/core'
import type { CacheDriver } from './driver.ts'

/** The one method the store needs. postgres.js clients have it (`sql.unsafe`); wrap other clients to match. */
export interface SqlClient {
  unsafe(query: string, params?: unknown[]): PromiseLike<readonly Record<string, unknown>[]>
}

/**
 * A store in a Postgres table, for apps that run on Postgres alone: entries and rate-limit counts are shared
 * by every instance and survive restarts. The table (`bolide_cache` by default) is created on first use;
 * expired rows are never returned and are deleted now and then as entries are written.
 */
export function postgresStore(sql: SqlClient, options: { table?: string } = {}): CacheDriver {
  const table = options.table ?? 'bolide_cache'
  if (!/^[a-z_][a-z0-9_]*(\.[a-z_][a-z0-9_]*)?$/.test(table)) throw new BolideError(`postgresStore table must be a plain identifier like "bolide_cache", got "${table}".`)
  let ready: Promise<unknown> | undefined
  const setup = () =>
    (ready ??= Promise.resolve(sql.unsafe(`create table if not exists ${table} (key text primary key, value text not null, expires_at timestamptz)`)).catch((e) => {
      ready = undefined
      throw e
    }))
  let writes = 0
  const sweep = async () => {
    if (++writes % 1000 === 0) await sql.unsafe(`delete from ${table} where expires_at <= now()`)
  }
  const expiry = (ttl: number | undefined) => (ttl === undefined ? null : new Date(Date.now() + ttl).toISOString())
  return {
    async get(key) {
      await setup()
      const [row] = await sql.unsafe(`select value from ${table} where key = $1 and (expires_at is null or expires_at > now())`, [key])
      return row?.value as string | undefined
    },
    async set(key, value, ttl) {
      await setup()
      await sweep()
      await sql.unsafe(
        `insert into ${table} (key, value, expires_at) values ($1, $2, $3) on conflict (key) do update set value = excluded.value, expires_at = excluded.expires_at`,
        [key, value, expiry(ttl)],
      )
    },
    async delete(key) {
      await setup()
      await sql.unsafe(`delete from ${table} where key = $1`, [key])
    },
    async increment(key, ttl) {
      await setup()
      await sweep()
      // One statement: concurrent increments queue on the row, so none is lost. An expired count starts over.
      const [row] = await sql.unsafe(
        `insert into ${table} as c (key, value, expires_at) values ($1, '1', $2)
         on conflict (key) do update set
           value = case when c.expires_at <= now() then '1' else (c.value::bigint + 1)::text end,
           expires_at = case when c.expires_at <= now() then excluded.expires_at else c.expires_at end
         returning value`,
        [key, expiry(ttl)],
      )
      return Number(row!.value)
    },
  }
}
