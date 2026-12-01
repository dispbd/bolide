// Runs with the browser build of solid-js (`--conditions=browser`, see the root test script): the server build
// doesn't track anything.
import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createEffect, createRoot, createSignal, flush } from 'solid-js'
import { z } from 'zod'
import { defineMutator, defineShape, defineTable, t } from '@bolide/data'
import { createClient, type SyncSink } from '@bolide/client'
import { bolide } from '../../src/index.ts'

const todos = defineTable('todos', { id: t.uuid().primaryKey(), title: t.text() })
const all = defineShape('todos.all', todos)
const add = defineMutator({
  name: 'todos.add',
  input: z.object({ id: z.uuid(), title: z.string() }),
  run: async ({ tx, input }) => void (await tx.insert(todos, input)),
})
// Solid 2 applies writes on the next flush.
const wait = async (ms = 0) => (await new Promise((r) => setTimeout(r, ms)), flush())

function setup(answer: () => Response | Promise<Response> = () => Response.json({ txid: '1' })) {
  const sinks = new Map<string, SyncSink>()
  const client = createClient({
    retry: { initial: 1, max: 2 },
    transport: { subscribe: ({ shape }, sink) => (sinks.set(shape.name, sink), () => void sinks.delete(shape.name)) },
    mutators: [add],
    confirmTimeout: 20,
    fetch: async () => answer(),
  })
  return { client, sinks, db: bolide(client) }
}

describe('solid primitives', () => {
  before(() => Object.assign(globalThis, { window: globalThis }))
  after(() => delete (globalThis as { window?: unknown }).window)

  test('a shape streams while its owner lives, and effects see its rows', async () => {
    const { sinks, db } = setup()
    const seen: string[] = []
    const dispose = createRoot((dispose) => {
      const { rows, status } = db.createShape(all)
      createEffect(
        () => `${status()}: ${rows().map((r) => r.title).join(',')}`,
        (text) => void seen.push(text),
      )
      return dispose
    })
    await wait()
    assert.equal(seen.at(-1), 'loading: ')
    sinks.get('todos.all')!.changes([{ type: 'insert', row: { id: crypto.randomUUID(), title: 'a' } }], [])
    sinks.get('todos.all')!.upToDate()
    await wait()
    assert.equal(seen.at(-1), 'ready: a')
    dispose()
    await wait(5)
    assert.equal(sinks.size, 0, 'the stream stopped with the owner')
  })

  test('a mutation is pending, then rejected with the error, and the row is rolled back', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { db } = setup(async () => (await gate, Response.json({ error: 'forbidden', message: 'no' }, { status: 403 })))
    const id = crypto.randomUUID()
    await createRoot(async (dispose) => {
      const [which, setWhich] = createSignal<string>()
      const row = db.createRow(all, which)
      const m = db.createMutation(add)
      m.mutate({ id, title: 'x' })
      setWhich(id)
      await wait()
      assert.equal(row()?.title, 'x', 'optimistic, found by an id from a signal')
      assert.equal(m.status(), 'pending')
      release()
      await wait(5)
      assert.equal(row(), undefined, 'rolled back')
      assert.equal(m.status(), 'rejected')
      assert.equal(m.error()?.code, 'forbidden')
      m.reset()
      await wait()
      assert.equal(m.status(), 'idle')
      dispose()
    })
  })

  test('client status shows a lost connection and the changes waiting for it', async () => {
    let online = false
    const { client, db } = setup(() => {
      if (!online) throw new TypeError('fetch failed')
      return Response.json({})
    })
    await createRoot(async (dispose) => {
      const status = db.createClientStatus()
      client.mutate(add, { id: crypto.randomUUID(), title: 'x' })
      await wait(5)
      assert.deepEqual(status(), { online: false, pending: 1 })
      online = true
      await wait(10)
      assert.deepEqual(status(), { online: true, pending: 0 })
      dispose()
    })
    client.close()
  })

  test('outside an owner the stream runs until dispose(), and on the server there is none', async () => {
    const { sinks, db } = setup()
    const { createShape } = db
    const shape = createShape(all)
    assert.ok(sinks.has('todos.all'))
    shape.dispose()
    await wait(5)
    assert.equal(sinks.size, 0)
    delete (globalThis as { window?: unknown }).window
    try {
      const ssr = createShape(all)
      assert.equal(ssr.status(), 'loading')
      assert.equal(sinks.size, 0, 'no stream on the server')
    } finally {
      Object.assign(globalThis, { window: globalThis })
    }
  })
})
