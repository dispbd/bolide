// Needs Postgres: `npm run db:up`, then `npm run test:int`.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import postgres from 'postgres'
import { createCache, postgresStore } from '../../src/index.ts'

const sql = postgres(process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:54321/bolide', { onnotice: () => {} })
const table = `bolide_cache_test_${process.pid}`

describe('postgresStore', () => {
  after(async () => {
    await sql.unsafe(`drop table if exists ${table}`)
    await sql.end()
  })

  test('stores, expires and counts; concurrent increments lose nothing', async () => {
    const cache = createCache(postgresStore(sql, { table }))
    await cache.set('a', { n: 1 })
    assert.deepEqual(await cache.get('a'), { n: 1 })
    await cache.set('short', 1, { ttl: 1 })
    await new Promise((r) => setTimeout(r, 5))
    assert.equal(await cache.get('short'), undefined)
    await cache.delete('a')
    assert.equal(await cache.get('a'), undefined)

    const counts = await Promise.all(Array.from({ length: 20 }, () => cache.increment('hits', { ttl: '1m' })))
    assert.deepEqual([...counts].sort((x, y) => x - y), Array.from({ length: 20 }, (_, i) => i + 1))
    await cache.increment('brief', { ttl: 1 })
    await new Promise((r) => setTimeout(r, 5))
    assert.equal(await cache.increment('brief', { ttl: 1 }), 1, 'an expired count starts over')
    assert.throws(() => postgresStore(sql, { table: 'a b' }), /plain identifier/)
  })
})
