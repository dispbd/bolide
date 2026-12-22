// Needs Postgres: `npm run db:up`, then `npm run test:int`.
import { after, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import postgres from 'postgres'
import { createApp, createLogger, defineModule, defineRoute } from '@bolide/core'
import { authModule, CurrentSession, postgresSessionStore, Sessions } from '../../src/index.ts'

const sql = postgres(process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:54321/bolide', { onnotice: () => {} })
const table = `bolide_sessions_test_${process.pid}`

describe('postgresSessionStore', () => {
  after(async () => {
    await sql.unsafe(`drop table if exists ${table}`)
    await sql.end()
  })

  test('creates its table at boot and keeps sessions across apps', async () => {
    const login = defineRoute({ method: 'POST', path: '/login', inject: { session: CurrentSession }, handler: async (_c, { session }) => void (await session.login('ann')) })
    const me = defineRoute({ method: 'GET', path: '/me', inject: { session: CurrentSession }, handler: (_c, { session }) => ({ userId: session.userId ?? null }) })
    const make = () => createApp({ modules: [authModule({ store: postgresSessionStore(sql, { table }) }), defineModule({ name: 'r', routes: [login, me] })], use: [Sessions], logger: createLogger({ write: () => {} }) })
    const first = await make()
    const res = await first.fetch(new Request('http://app.test/login', { method: 'POST' }))
    const cookie = res.headers.get('set-cookie')!.split(';')[0]!
    await first.close()
    const second = await make() // a restart, or another instance
    const who = await (await second.fetch(new Request('http://app.test/me', { headers: { cookie } }))).json()
    assert.deepEqual(who, { userId: 'ann' })
    await second.close()

    const store = postgresSessionStore(sql, { table })
    await store.set('k', 'v', 1)
    await new Promise((r) => setTimeout(r, 5))
    assert.equal(await store.get('k'), undefined, 'expired')
    await store.set('k', 'w')
    assert.equal(await store.get('k'), 'w', 'no ttl: kept')
    await store.delete('k')
    assert.equal(await store.get('k'), undefined)
    assert.throws(() => postgresSessionStore(sql, { table: 'x; drop' }), /plain identifier/)
  })
})
