import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { migrate, readMigrations } from '@bolide/data/server'
import { testClient } from '@bolide/testing'
import { testDatabase, type TestDatabase } from '@bolide/testing/postgres'
import { buildApp } from '../src/app.ts'

// Needs Postgres: DATABASE_URL=postgres://... npm test. Each run uses its own schema and drops it after.
const url = process.env.DATABASE_URL

describe('server', { skip: !url && 'set DATABASE_URL to run against Postgres' }, () => {
  let db: TestDatabase
  let app: Awaited<ReturnType<typeof buildApp>>

  before(async () => {
    db = await testDatabase({ url })
    await migrate(db.sql, await readMigrations(fileURLToPath(new URL('../migrations', import.meta.url))))
    app = await buildApp({ sql: db.sql }, { env: { LOG_LEVEL: 'warn' } })
  })
  after(async () => {
    await app?.close()
    await db?.close()
  })

  test('the readiness route checks the database', async () => {
    const res = await testClient(app).get('/health/ready')
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { status: 'ok', checks: { 'data database': 'ok' } })
  })

  test('a new browser gets a user, which it keeps', async () => {
    const browser = testClient(app)
    const first = await browser.get('/api/me')
    assert.equal(first.status, 200)
    assert.match(first.headers.get('set-cookie') ?? '', /^uid=[0-9a-f-]{36}; Path=\/; HttpOnly; SameSite=Lax/)
    const { userId } = (await first.json()) as { userId: string }
    const again = await browser.get('/api/me')
    assert.deepEqual(await again.json(), { userId })
    assert.equal(again.headers.get('set-cookie'), null)
  })

  test('a shared list reaches whoever joins it, and no one else', async () => {
    const as = (uid: string) => {
      const browser = testClient(app)
      browser.setCookie(`uid=${uid}`)
      return {
        mutate: (name: string, input: unknown) => browser.post('/api/data/mutate', { id: crypto.randomUUID(), name, input }),
        rows: async (shape: string) => {
          const res = await browser.get(`/api/data/shape/${shape}?offset=-1`)
          return ((await res.json()) as { value?: Record<string, unknown> }[]).flatMap((m) => (m.value ? [m.value] : []))
        },
      }
    }
    const [ann, bob, cat] = [as(crypto.randomUUID()), as(crypto.randomUUID()), as(crypto.randomUUID())]
    const listId = crypto.randomUUID()
    const id = crypto.randomUUID()
    assert.equal((await ann.mutate('lists.create', { id: listId, name: 'Trip' })).status, 200)
    assert.equal((await ann.mutate('todos.add', { id, listId, title: 'Tickets' })).status, 200)
    assert.equal((await cat.mutate('todos.add', { id: crypto.randomUUID(), listId, title: 'Spam' })).status, 404, 'not a member')
    assert.equal((await cat.mutate('todos.toggle', { id })).status, 404, "cat can't touch ann's todo")
    const anon = await testClient(app).get('/api/data/shape/todos.mine?offset=-1')
    assert.equal(anon.status, 401, 'no user, no shape')
    assert.deepEqual(await bob.rows('todos.mine'), [])

    assert.equal((await bob.mutate('lists.join', { listId })).status, 200)
    assert.deepEqual((await bob.rows('todos.mine')).map((t) => t.title), ['Tickets'])
    assert.deepEqual((await bob.rows('lists.mine')).map((l) => l.name), ['Trip'])
    assert.deepEqual(await cat.rows('todos.mine'), [])

    assert.equal((await bob.mutate('lists.leave', { listId })).status, 200)
    assert.deepEqual(await bob.rows('todos.mine'), [])
  })
})
