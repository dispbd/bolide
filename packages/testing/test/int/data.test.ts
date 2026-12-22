// Needs Postgres: `npm run db:up`, then `npm run test:int`.
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { createApp, createLogger, defineModule, defineService, type App } from '@bolide/core'
import { authModule, CurrentSession, Sessions, UserSessions } from '@bolide/auth'
import { defineMutator, defineShape, defineTable, t } from '@bolide/data'
import { dataModule, postgresSync, schemaSql } from '@bolide/data/server'
import { testClient, waitFor } from '../../src/index.ts'
import { testBrowser } from '../../src/data.ts'
import { testDatabase, type TestDatabase } from '../../src/postgres.ts'

const notes = defineTable('notes', { id: t.uuid().primaryKey(), text: t.text(), ownerId: t.text() })
const mine = defineShape('notes.mine', notes, { where: ({ userId }) => (userId ? { ownerId: userId } : false) })
const add = defineMutator({ name: 'notes.add', input: z.object({ id: z.uuid(), text: z.string() }), run: async ({ tx, input, userId }) => void (await tx.insert(notes, { ...input, ownerId: userId! })) })
const UserId = defineService({ name: 'UserId', scope: 'request', inject: { session: CurrentSession }, factory: ({ session }) => session.userId })

describe('testDatabase and testBrowser', () => {
  let db: TestDatabase
  let app: App
  before(async () => {
    db = await testDatabase({ url: process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:54321/bolide' })
    await db.sql.unsafe(schemaSql([notes]))
    app = await createApp({
      modules: [authModule(), defineModule({ name: 'users', global: true, providers: [UserId], exports: [UserId] }), dataModule({ sql: db.sql, tables: [notes], mutators: [add], shapes: [mine], sync: postgresSync(db.sql, { longPoll: 500 }), userId: UserId })],
      use: [Sessions],
      logger: createLogger({ write: () => {} }),
    })
  })
  after(async () => {
    await app?.close()
    await db?.close()
  })

  test('a signed-in tab mutates and syncs through the app', async () => {
    const ann = testClient(app)
    ann.setCookie(await app.get(UserSessions).issue('ann'))
    const other = testClient(app)
    other.setCookie(await app.get(UserSessions).issue('bob'))
    const tab = testBrowser(ann, { mutators: [add], userId: () => 'ann' })
    const bobTab = testBrowser(other, { mutators: [add], userId: () => 'bob' })
    try {
      const view = tab.shape(mine)
      view.subscribe(() => {})
      const bobs = bobTab.shape(mine)
      bobs.subscribe(() => {})
      await Promise.all([view.ready, bobs.ready])
      const id = crypto.randomUUID()
      const m = tab.mutate(add, { id, text: 'hello' })
      await m.done
      assert.equal(m.status, 'confirmed')
      await waitFor(() => view.rows().length === 1, { message: 'the note in the shape' })
      assert.deepEqual(bobs.rows(), [])
      const [row] = await db.sql`select owner_id from notes where id = ${id}`
      assert.equal(row!.owner_id, 'ann', 'the server used the session, not the tab’s claim')
      assert.match(db.schema, /^test_\d+_/)
    } finally {
      tab.close()
      bobTab.close()
      await new Promise((r) => setTimeout(r, 50))
    }
  })
})
