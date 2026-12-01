import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { get, writable } from 'svelte/store'
import { z } from 'zod'
import { defineMutator, defineShape, defineTable, t } from '@bolide/data'
import { createClient, type SyncSink } from '@bolide/client'
import { bolide } from '../src/index.ts'

const todos = defineTable('todos', { id: t.uuid().primaryKey(), title: t.text() })
const all = defineShape('todos.all', todos)
const add = defineMutator({
  name: 'todos.add',
  input: z.object({ id: z.uuid(), title: z.string() }),
  run: async ({ tx, input }) => void (await tx.insert(todos, input)),
})
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms))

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

describe('svelte stores', () => {
  // The stores stream only in a browser; most tests pretend to be one.
  before(() => Object.assign(globalThis, { window: globalThis }))
  after(() => delete (globalThis as { window?: unknown }).window)

  test('a shape streams while subscribed', async () => {
    const { sinks, db } = setup()
    const todosStore = db.shape(all)
    const seen: string[] = []
    const off = todosStore.subscribe((s) => seen.push(`${s.status}: ${s.rows.map((r) => r.title).join(',')}`))
    assert.ok(sinks.has('todos.all'))
    sinks.get('todos.all')!.changes([{ type: 'insert', row: { id: crypto.randomUUID(), title: 'a' } }], [])
    sinks.get('todos.all')!.upToDate()
    await wait()
    assert.equal(seen.at(-1), 'ready: a')
    off()
    await wait(5)
    assert.equal(sinks.size, 0, 'the stream stopped with the last subscriber')
  })

  test('a mutation is pending, then rejected with the error, and the row is rolled back', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { db } = setup(async () => (await gate, Response.json({ error: 'forbidden', message: 'no' }, { status: 403 })))
    const id = crypto.randomUUID()
    const ids = writable<string | undefined>(undefined)
    const row = db.row(all, ids)
    const m = db.mutation(add)
    const offRow = row.subscribe(() => {})
    m.mutate({ id, title: 'x' })
    ids.set(id)
    await wait()
    assert.equal(get(row)?.title, 'x', 'optimistic, found by an id from a store')
    assert.equal(get(m).status, 'pending')
    release()
    await wait(5)
    assert.equal(get(row), undefined, 'rolled back')
    assert.equal(get(m).status, 'rejected')
    assert.equal(get(m).error?.code, 'forbidden')
    m.reset()
    assert.deepEqual(get(m), { status: 'idle', error: undefined })
    offRow()
  })

  test('status shows a lost connection and the changes waiting for it', async () => {
    let online = false
    const { client, db } = setup(() => {
      if (!online) throw new TypeError('fetch failed')
      return Response.json({})
    })
    const seen: string[] = []
    const off = db.status.subscribe((s) => seen.push(`${s.online ? 'online' : 'offline'} ${s.pending}`))
    client.mutate(add, { id: crypto.randomUUID(), title: 'x' })
    await wait(5)
    assert.equal(seen.at(-1), 'offline 1')
    online = true
    await wait(10)
    assert.equal(seen.at(-1), 'online 0')
    off()
    client.close()
  })

  test('the methods work destructured, and on the server a shape stays loading without a stream', async () => {
    const { sinks, db } = setup()
    const { shape } = db
    delete (globalThis as { window?: unknown }).window
    try {
      assert.deepEqual(get(shape(all)), { rows: [], status: 'loading' })
      assert.equal(sinks.size, 0, 'no stream on the server')
    } finally {
      Object.assign(globalThis, { window: globalThis })
    }
  })
})

describe('svelte stores in a compiled component', () => {
  test('a Svelte 5 component reads them with $store syntax, and server rendering shows loading', async () => {
    const { compile } = await import('svelte/compiler')
    const { render } = await import('svelte/server')
    const { writeFile, rm } = await import('node:fs/promises')
    const source = `<script>
  let { db, shape } = $props()
  const todos = db.shape(shape)
</script>
<p>{$todos.status}: {$todos.rows.length}</p>`
    const { js } = compile(source, { generate: 'server', filename: 'List.svelte' })
    const file = new URL(`./.list-${process.pid}.js`, import.meta.url)
    await writeFile(file, js.code)
    try {
      const { default: List } = await import(file.href)
      const { sinks, db } = setup()
      const { body } = render(List, { props: { db, shape: all } })
      assert.match(body, /<p>loading: 0<\/p>/)
      assert.equal(sinks.size, 0)
    } finally {
      await rm(file)
    }
  })
})
