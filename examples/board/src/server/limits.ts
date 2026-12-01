import type { Sql } from 'postgres'

/**
 * Counts one use of `key` in a fixed window and returns the count so far, in one statement: parallel requests are
 * all counted. The login limit and the invite limit use it. In Postgres, so every instance shares the counts.
 */
export async function countUse(sql: Sql, key: string, window: string): Promise<number> {
  const [{ count }] = await sql<[{ count: number }]>`
    insert into limits (key, count, until) values (${key}, 1, now() + ${window}::interval)
    on conflict (key) do update set
      count = case when limits.until <= now() then 1 else limits.count + 1 end,
      until = case when limits.until <= now() then excluded.until else limits.until end
    returning count`
  return count
}

export async function resetUses(sql: Sql, key: string) {
  await sql`delete from limits where key = ${key}`
}
