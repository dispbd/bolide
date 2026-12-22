import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { z } from 'zod'
import { defineMutator, defineShape, defineTable, MutatorError, query, t } from '@bolide/data'
import { createClient, MutationRejected, type SyncSink, type SyncTransport } from '../src/index.ts'
import { visibleIn } from '../src/client.ts'

const todos = defineTable('todos', { id: t.uuid().primaryKey(), title: t.text(), done: t.boolean().default(false), ownerId: t.uuid() })
const mine = defineShape('todos.mine', todos, { where: ({ userId }) => (userId ? { ownerId: userId } : false) })

const create = defineMutator({
  name: 'todos.create',
  input: z.object({ id: z.uuid(), title: z.string().min(1) }),
  async run({ tx, input, userId }) {
    await tx.insert(todos, { id: input.id, title: input.title, ownerId: userId! })
  },
})
const toggle = defineMutator({
  name: 'todos.toggle',
  input: z.object({ id: z.uuid() }),
  async run({ tx, input }) {
    const todo = await tx.get(todos, input.id)
    if (!todo) throw new MutatorError('not_found', 'no such todo')
    await tx.update(todos, input.id, { done: !todo.done })
  },
})
const giveAway = defineMutator({
  name: 'todos.give',
  input: z.object({ id: z.uuid(), to: z.uuid() }),
  async run({ tx, input }) {
    await tx.update(todos, input.id, { ownerId: input.to })
  },
})
const archive = defineMutator({ name: 'todos.archive', input: z.object({}), local: false, run: () => {} })

const ann = crypto.randomUUID()
const bob = crypto.randomUUID()
const tick = () => new Promise((r) => setTimeout(r, 0))

/** A fake server: answers mutations with `answer`, and syncs back what it accepted. */
function setup(answer: (name: string, input: Record<string, unknown>) => Response | Promise<Response> | 'offline' = () => Response.json({ txid: '1' }), confirmTimeout = 50) {
  const sinks = new Map<string, SyncSink>()
  let stopped = 0
  const transport: SyncTransport = {
    subscribe: ({ shape }, sink) => {
      sinks.set(shape.name, sink)
      return () => void stopped++
    },
  }
  const sent: string[] = []
  const rejected: string[] = []
  const client = createClient({
    transport,
    mutators: [create, toggle, giveAway, archive],
    userId: () => ann,
    confirmTimeout,
    retry: { initial: 1, max: 4 },
    fetch: async (_url, init) => {
      const body = JSON.parse(String(init!.body)) as { name: string; input: Record<string, unknown> }
      const res = await answer(body.name, body.input)
      if (res === 'offline') throw new TypeError('fetch failed')
      sent.push(body.name)
      return res
    },
    onRejected: (m, e) => rejected.push(`${m.name}: ${e.code}`),
  })
  const view = client.shape(mine)
  view.subscribe(() => {})
  const sync = (changes: Parameters<SyncSink['changes']>[0], txids: string[] = []) => sinks.get('todos.mine')!.changes(changes, txids)
  return { client, view, sync, sinks, sent, rejected, stopped: () => stopped }
}

const row = (id: string, title: string, done = false, ownerId = ann) => ({ id, title, done, owner_id: ownerId })

describe('client', () => {
  test('a mutation shows at once and stays when the server confirms it', async () => {
    const { client, view, sync, sinks } = setup()
    sinks.get('todos.mine')!.upToDate()
    await view.ready
    const id = crypto.randomUUID()
    const m = client.mutate(create, { id, title: 'Buy milk' })
    await m.applied
    assert.deepEqual(view.rows(), [{ id, title: 'Buy milk', done: false, ownerId: ann }])
    await tick()
    assert.equal(m.status, 'sent')
    sync([{ type: 'insert', row: row(id, 'Buy milk') }], ['1'])
    await m.done
    assert.equal(m.status, 'confirmed')
    assert.deepEqual(view.rows(), [{ id, title: 'Buy milk', done: false, ownerId: ann }])
    assert.equal(client.pending().length, 0)
  })

  test('a mutation whose changes come in a load after a must-refetch is confirmed by its snapshot', async () => {
    const { client, view, sinks } = setup(() => Response.json({ txid: '4294967298' /* epoch 1, xid 2 */ }), 60_000)
    const sink = sinks.get('todos.mine')!
    sink.upToDate()
    await view.ready
    const id = crypto.randomUUID()
    const m = client.mutate(create, { id, title: 'Shared' })
    await tick()
    assert.equal(m.status, 'sent')
    // A load in which the transaction was still running doesn't confirm it.
    sink.reset()
    sink.changes([], [])
    sink.snapshot!({ xmin: '4294967297', xmax: '4294967300', xip: ['4294967298'] })
    await tick()
    assert.equal(m.status, 'sent')
    sink.reset()
    sink.changes([{ type: 'insert', row: row(id, 'Shared') }], [])
    sink.snapshot!({ xmin: '4294967299', xmax: '4294967300', xip: [] })
    await m.done
    assert.deepEqual(view.rows().map((r) => r.title), ['Shared'])
  })

  test('a must-refetch keeps the old rows on screen until the new load is in', async () => {
    const { view, sinks } = setup()
    const sink = sinks.get('todos.mine')!
    const a = crypto.randomUUID()
    const b = crypto.randomUUID()
    sink.changes([{ type: 'insert', row: row(a, 'Old') }], [])
    sink.upToDate()
    await view.ready
    sink.reset()
    await tick()
    assert.deepEqual(view.rows().map((r) => r.title), ['Old'])
    // Half a load shows nothing new yet: it would replace the old rows with a partial set.
    sink.changes([{ type: 'insert', row: row(b, 'New') }], [])
    await tick()
    assert.deepEqual(view.rows().map((r) => r.title), ['Old'])
    sink.snapshot!({ xmin: '5', xmax: '5', xip: [] })
    await tick()
    assert.deepEqual(view.rows().map((r) => r.title), ['New'])
    // A load without a snapshot (an older server) ends at up-to-date.
    sink.reset()
    sink.changes([{ type: 'insert', row: row(a, 'Back') }], [])
    await tick()
    assert.deepEqual(view.rows().map((r) => r.title), ['New'])
    sink.upToDate()
    await tick()
    assert.deepEqual(view.rows().map((r) => r.title), ['Back'])
    assert.equal(view.status, 'ready')
  })

  test('a row confirmed by the stream stays through a must-refetch that follows', async () => {
    const { client, view, sinks } = setup(() => Response.json({ txid: '8' }), 60_000)
    const sink = sinks.get('todos.mine')!
    sink.upToDate()
    await view.ready
    const id = crypto.randomUUID()
    const m = client.mutate(create, { id, title: 'Launch' })
    await tick()
    // The stream brings the row, then the server asks for a reload (a table the rule reads changed in the same
    // transaction): the row must not vanish while the reload is on its way.
    sink.changes([{ type: 'insert', row: row(id, 'Launch') }], ['8'])
    await m.done
    sink.reset()
    await tick()
    assert.deepEqual(view.rows().map((r) => r.title), ['Launch'])
    sink.changes([{ type: 'insert', row: row(id, 'Launch') }], [])
    sink.snapshot!({ xmin: '9', xmax: '9', xip: [] })
    await tick()
    assert.deepEqual(view.rows().map((r) => r.title), ['Launch'])
  })

  test('txids in a reload confirm only once its rows are shown', async () => {
    const { client, view, sinks } = setup(() => Response.json({ txid: '12' }), 60_000)
    const sink = sinks.get('todos.mine')!
    sink.upToDate()
    await view.ready
    const id = crypto.randomUUID()
    const m = client.mutate(create, { id, title: 'Mine' })
    await tick()
    sink.reset()
    sink.changes([{ type: 'insert', row: row(id, 'Mine') }], ['12'])
    await tick()
    assert.equal(m.status, 'sent')
    assert.deepEqual(view.rows().map((r) => r.title), ['Mine'])
    sink.upToDate()
    await m.done
    assert.deepEqual(view.rows().map((r) => r.title), ['Mine'])
  })

  test('a must-refetch during a reload drops the half-loaded rows and their txids', async () => {
    const { client, view, sinks } = setup(() => Response.json({ txid: '20' }), 60_000)
    const sink = sinks.get('todos.mine')!
    const a = crypto.randomUUID()
    sink.changes([{ type: 'insert', row: row(a, 'Old') }], [])
    sink.upToDate()
    await view.ready
    const id = crypto.randomUUID()
    const m = client.mutate(create, { id, title: 'Mine' })
    await tick()
    sink.reset()
    sink.changes([{ type: 'insert', row: row(crypto.randomUUID(), 'Half') }], ['20'])
    // The server gives up on that load and starts another: nothing of the first may show or confirm.
    sink.reset()
    await tick()
    assert.deepEqual(view.rows().map((r) => r.title).sort(), ['Mine', 'Old'])
    sink.changes([{ type: 'insert', row: row(a, 'New') }], [])
    sink.snapshot!({ xmin: '19', xmax: '19', xip: [] })
    await tick()
    assert.equal(m.status, 'sent', 'txid 20 came only with the abandoned load')
    assert.deepEqual(view.rows().map((r) => r.title).sort(), ['Mine', 'New'])
    sink.changes([{ type: 'insert', row: row(id, 'Mine') }], ['20'])
    await m.done
    assert.deepEqual(view.rows().map((r) => r.title).sort(), ['Mine', 'New'])
  })

  test('an unsubscribe during a reload forgets it, so a new subscription starts clean', async () => {
    const { client, sinks, stopped } = setup()
    const other = defineShape('todos.all', todos)
    const v = client.shape(other)
    const off = v.subscribe(() => {})
    sinks.get('todos.all')!.changes([{ type: 'insert', row: row(crypto.randomUUID(), 'Old') }], [])
    sinks.get('todos.all')!.upToDate()
    await v.ready
    sinks.get('todos.all')!.reset()
    sinks.get('todos.all')!.changes([{ type: 'insert', row: row(crypto.randomUUID(), 'Half') }], [])
    off()
    await tick()
    assert.equal(stopped(), 1)
    assert.deepEqual(v.rows(), [])
    assert.equal(v.status, 'loading')
    v.subscribe(() => {})
    sinks.get('todos.all')!.changes([{ type: 'insert', row: row(crypto.randomUUID(), 'Fresh') }], [])
    sinks.get('todos.all')!.upToDate()
    await tick()
    assert.deepEqual(v.rows().map((r) => r.title), ['Fresh'])
    client.close()
  })

  test('a txid that a loaded snapshot already shows confirms when the answer comes', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { client, view, sinks } = setup(async () => (await gate, Response.json({ txid: '7' })), 60_000)
    const sink = sinks.get('todos.mine')!
    const id = crypto.randomUUID()
    const m = client.mutate(create, { id, title: 'Early' })
    await m.applied
    sink.changes([{ type: 'insert', row: row(id, 'Early') }], [])
    sink.snapshot!({ xmin: '5', xmax: '9', xip: ['6'] })
    sink.upToDate()
    await view.ready
    release()
    await m.done
    assert.equal(m.status, 'confirmed')
  })

  test('a rejection rolls the change back and every later change that built on it', async () => {
    const { client, view, sync, rejected } = setup((name) => (name === 'todos.toggle' ? Response.json({ error: 'forbidden', message: 'not yours' }, { status: 403 }) : Response.json({ txid: '9' })))
    const id = crypto.randomUUID()
    sync([{ type: 'insert', row: row(id, 'Old') }])
    await tick()
    const m = client.mutate(toggle, { id })
    await m.applied
    assert.equal(view.rows()[0]!.done, true, 'optimistic')
    await assert.rejects(m.done, (e) => e instanceof MutationRejected && e.code === 'forbidden' && e.status === 403 && e.message === 'not yours')
    await tick()
    assert.equal(view.rows()[0]!.done, false, 'rolled back')
    assert.deepEqual(rejected, ['todos.toggle: forbidden'])
  })

  test('pending changes are replayed over new rows from the server', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { client, view, sync } = setup(async () => (await gate, Response.json({ txid: '5' })))
    const id = crypto.randomUUID()
    sync([{ type: 'insert', row: row(id, 'v1') }])
    const m = client.mutate(toggle, { id })
    await m.applied
    assert.deepEqual(view.rows().map((r) => [r.title, r.done]), [['v1', true]])
    // Someone else renames it meanwhile: the toggle is replayed on top.
    sync([{ type: 'update', row: { id, title: 'v2' } }], ['4'])
    await tick()
    assert.deepEqual(view.rows().map((r) => [r.title, r.done]), [['v2', true]])
    release()
    await tick()
    sync([{ type: 'update', row: { id, done: true } }], ['5'])
    await m.done
    assert.deepEqual(view.rows().map((r) => [r.title, r.done]), [['v2', true]])
  })

  test('a rejected insert takes the dependent toggle with it', async () => {
    const { client, view } = setup((name) => (name === 'todos.create' ? Response.json({ error: 'conflict', message: 'taken' }, { status: 409 }) : Response.json({ error: 'not_found', message: 'gone' }, { status: 404 })))
    const id = crypto.randomUUID()
    const a = client.mutate(create, { id, title: 'x' })
    const b = client.mutate(toggle, { id })
    await b.applied
    assert.deepEqual(view.rows().map((r) => r.done), [true])
    await assert.rejects(a.done, /taken/)
    await assert.rejects(b.done, /gone/)
    await tick()
    assert.deepEqual(view.rows(), [])
  })

  test('mutations wait out a lost connection and are sent in order', async () => {
    let failures = 2
    const { client, sent, sync } = setup(() => (failures-- > 0 ? 'offline' : Response.json({ txid: String(10 - failures) })))
    const id = crypto.randomUUID()
    const a = client.mutate(create, { id, title: 'x' })
    const b = client.mutate(toggle, { id })
    await b.applied
    sync([{ type: 'insert', row: row(id, 'x', true) }], ['11', '12'])
    await Promise.all([a.done, b.done])
    assert.deepEqual(sent, ['todos.create', 'todos.toggle'])
  })

  test('a shape shows optimistic rows only if its rule would', async () => {
    const { client, view, sync } = setup()
    const id = crypto.randomUUID()
    sync([{ type: 'insert', row: row(id, 'mine') }])
    await tick()
    const m = client.mutate(giveAway, { id, to: bob })
    await m.applied
    assert.deepEqual(view.rows(), [], 'given away: no longer in "mine"')
    await m.done // no txid arrives: dropped after confirmTimeout
  })

  test('bad input and failing local runs are refused before anything is sent', async () => {
    const { client, sent } = setup()
    await assert.rejects(client.mutate(create, { id: 'nope', title: '' }).done, (e) => e instanceof MutationRejected && e.code === 'invalid_input' && e.status === 0)
    await assert.rejects(client.mutate(toggle, { id: crypto.randomUUID() }).done, (e) => e instanceof MutationRejected && e.code === 'not_found')
    assert.throws(() => client.mutate(defineMutator({ name: 'other', input: z.object({}), run: () => {} }), {}), /not in createClient/)
    await tick()
    assert.deepEqual(sent, [])
  })

  test('server-only mutators skip the local run; servers errors are retried', async () => {
    let calls = 0
    const { client, sent } = setup(() => (++calls === 1 ? new Response('oops', { status: 503 }) : Response.json({ txid: '3' })))
    await client.mutate(archive, {}).done
    assert.deepEqual([calls, sent], [2, ['todos.archive', 'todos.archive']])
  })

  test('the last unsubscribe stops the stream', async () => {
    const { client, stopped } = setup()
    const v = client.shape(mine)
    const off = v.subscribe(() => {})
    assert.equal(stopped(), 0)
    off()
    assert.equal(stopped(), 0, 'another subscriber is still there')
    client.close()
    assert.equal(stopped(), 1)
  })

  test('ready resolves with the first rows already there', async () => {
    const { view, sinks } = setup()
    const id = crypto.randomUUID()
    sinks.get('todos.mine')!.changes([{ type: 'insert', row: row(id, 'first') }], [])
    sinks.get('todos.mine')!.upToDate()
    await view.ready
    assert.equal(view.status, 'ready')
    assert.deepEqual(view.rows().map((r) => r.title), ['first'])
  })

  test('an answer without a txid confirms at once; close() stops retrying', async () => {
    const quiet = setup(() => Response.json({}))
    const m = quiet.client.mutate(create, { id: crypto.randomUUID(), title: 'x' })
    const t0 = Date.now()
    await m.done
    assert.ok(Date.now() - t0 < 40, 'did not wait for confirmTimeout')

    let tries = 0
    const offline = setup(() => (tries++, 'offline'))
    const unsent = offline.client.mutate(archive, {})
    await new Promise((r) => setTimeout(r, 10))
    offline.client.close()
    await assert.rejects(unsent.done, (e) => e instanceof MutationRejected && e.code === 'closed')
    const after = tries
    await new Promise((r) => setTimeout(r, 30))
    assert.equal(tries, after, 'no more attempts after close')

    // Sent but not yet synced back: rejected too, never reported as confirmed.
    const waiting = setup()
    waiting.sinks.get('todos.mine')!.upToDate()
    const sent = waiting.client.mutate(create, { id: crypto.randomUUID(), title: 'y' })
    await new Promise((r) => setTimeout(r, 5))
    assert.equal(sent.status, 'sent')
    waiting.client.close()
    await assert.rejects(sent.done, (e) => e instanceof MutationRejected && e.code === 'closed')
    assert.equal(sent.status, 'rejected')

    // Called and closed in the same tick, or called after close: rejected, never left hanging.
    const quick = setup()
    const now = quick.client.mutate(archive, {})
    quick.client.close()
    const later = quick.client.mutate(archive, {})
    for (const m of [now, later]) await assert.rejects(m.done, (e) => e instanceof MutationRejected && e.code === 'closed')
    assert.deepEqual(quick.rejected, ['todos.archive: closed', 'todos.archive: closed'], 'onRejected hears about it')
    assert.deepEqual(quick.sent, [])

    // In flight when closed: the late answer changes nothing.
    let answer!: (r: Response) => void
    const slow = setup(() => new Promise<Response>((r) => (answer = r)))
    const flying = slow.client.mutate(archive, {})
    await new Promise((r) => setTimeout(r, 5))
    slow.client.close()
    answer(Response.json({ error: 'forbidden', message: 'no' }, { status: 403 }))
    await assert.rejects(flying.done, (e) => e instanceof MutationRejected && e.code === 'closed')
    await new Promise((r) => setTimeout(r, 5))
    assert.equal(flying.status, 'rejected')
    assert.deepEqual(slow.rejected, ['todos.archive: closed'], 'onRejected once')
  })

  test('a stream outlives an unsubscribe that is followed at once by a subscribe', async () => {
    const { client, sinks, stopped } = setup()
    const other = defineShape('todos.all', todos)
    const v = client.shape(other)
    v.subscribe(() => {})()
    const off = v.subscribe(() => {}) // a remount in the same tick
    await tick()
    assert.equal(stopped(), 0, 'kept')
    assert.ok(sinks.has('todos.all'))
    off()
    await tick()
    assert.equal(stopped(), 1, 'stopped once nobody came back')
    client.close()
  })
})

describe('visibleIn', () => {
  const snap = { xmin: '100', xmax: '110', xip: ['105'] }
  test('follows Postgres snapshot rules', () => {
    assert.equal(visibleIn('99', snap), true)
    assert.equal(visibleIn('104', snap), true)
    assert.equal(visibleIn('105', snap), false, 'in progress')
    assert.equal(visibleIn('110', snap), false, 'after the snapshot')
    assert.equal(visibleIn('nope', snap), false)
  })
  test('places a 32-bit xid in the snapshot epoch', () => {
    const e = 2n ** 32n
    const wrapped = { xmin: String(3n * e - 5n), xmax: String(3n * e + 5n), xip: [] }
    assert.equal(visibleIn(String(2 ** 32 - 10), wrapped), true, 'end of the previous epoch')
    assert.equal(visibleIn('3', wrapped), true)
    assert.equal(visibleIn('7', wrapped), false)
    assert.equal(visibleIn(String(3n * e + 3n), wrapped), true, 'a full xid8 works too')
  })
})

describe('a mutation that writes to several shapes', () => {
  const lists = defineTable('lists', { id: t.uuid().primaryKey(), name: t.text() })
  const items = defineTable('items', { id: t.uuid().primaryKey(), listId: t.uuid(), title: t.text() })
  const allLists = defineShape('lists.all', lists)
  const allItems = defineShape('items.all', items)
  const createList = defineMutator({
    name: 'lists.create',
    input: z.object({ id: z.uuid(), item: z.uuid() }),
    async run({ tx, input }) {
      await tx.insert(lists, { id: input.id, name: 'Groceries' })
      await tx.insert(items, { id: input.item, listId: input.id, title: 'Milk' })
    },
  })

  function twoShapes(answer: () => Promise<Response>, confirmTimeout = 60_000) {
    const sinks = new Map<string, SyncSink>()
    const client = createClient({
      transport: { subscribe: ({ shape }, sink) => (sinks.set(shape.name, sink), () => {}) },
      mutators: [createList],
      userId: () => ann,
      confirmTimeout,
      fetch: answer,
    })
    const [listView, itemView] = [client.shape(allLists), client.shape(allItems)]
    listView.subscribe(() => {})
    const unwatchItems = itemView.subscribe(() => {})
    for (const sink of sinks.values()) sink.upToDate()
    return { client, listView, itemView, sinks, unwatchItems }
  }

  test('keeps its rows in a shape until that shape has synced them too', async () => {
    const { client, listView, itemView, sinks } = twoShapes(async () => Response.json({ txid: '8' }))
    await Promise.all([listView.ready, itemView.ready])
    const [list, item] = [crypto.randomUUID(), crypto.randomUUID()]
    const m = client.mutate(createList, { id: list, item })
    await m.applied
    await tick()
    assert.equal(m.status, 'sent')
    // The list's shape brings the transaction first; the item's shape hasn't yet.
    sinks.get('lists.all')!.changes([{ type: 'insert', row: { id: list, name: 'Groceries' } }], ['8'])
    for (let i = 0; i < 5; i++) await tick()
    assert.equal(m.status, 'sent', 'still waiting for the items shape')
    assert.deepEqual(listView.rows().map((r) => r.name), ['Groceries'])
    assert.deepEqual(itemView.rows().map((r) => r.title), ['Milk'], 'the optimistic item stays')
    sinks.get('items.all')!.changes([{ type: 'insert', row: { id: item, list_id: list, title: 'Milk' } }], ['8'])
    await m.done
    assert.deepEqual(itemView.rows().map((r) => r.title), ['Milk'])
    client.close()
  })

  test('shows all its rows while some of them already came from the server', async () => {
    let release!: () => void
    const gate = new Promise<void>((r) => (release = r))
    const { client, listView, itemView, sinks } = twoShapes(async () => (await gate, Response.json({ txid: '9' })))
    const [list, item] = [crypto.randomUUID(), crypto.randomUUID()]
    const m = client.mutate(createList, { id: list, item })
    await m.applied
    // The list syncs before the server's answer: replaying the insert over it must not drop the item.
    sinks.get('lists.all')!.changes([{ type: 'insert', row: { id: list, name: 'Groceries' } }], ['9'])
    for (let i = 0; i < 5; i++) await tick()
    assert.deepEqual(listView.rows().map((r) => r.name), ['Groceries'])
    assert.deepEqual(itemView.rows().map((r) => r.title), ['Milk'])
    release()
    for (let i = 0; i < 5; i++) await tick()
    assert.equal(m.status, 'sent')
    sinks.get('items.all')!.changes([{ type: 'insert', row: { id: item, list_id: list, title: 'Milk' } }], ['9'])
    await m.done
    client.close()
  })

  test('does not wait for a shape its rows are not in', async () => {
    const { client, sinks } = twoShapes(async () => Response.json({ txid: '10' }))
    const other = defineShape('items.other', items, { where: () => ({ listId: crypto.randomUUID() }) })
    client.shape(other).subscribe(() => {})
    const [list, item] = [crypto.randomUUID(), crypto.randomUUID()]
    const m = client.mutate(createList, { id: list, item })
    await tick()
    sinks.get('lists.all')!.changes([{ type: 'insert', row: { id: list, name: 'Groceries' } }], ['10'])
    sinks.get('items.all')!.changes([{ type: 'insert', row: { id: item, list_id: list, title: 'Milk' } }], ['10'])
    await m.done
    client.close()
  })

  test('does not wait for a shape whose query() rule leaves its rows out', async () => {
    const members = defineTable('members', { id: t.text().primaryKey(), listId: t.uuid(), userId: t.uuid() })
    const shared = defineShape('items.shared', items, { where: ({ userId }) => ({ listId: { in: query(members, 'listId', { userId: userId! }) } }) })
    const { client, sinks } = twoShapes(async () => Response.json({ txid: '12' }))
    client.shape(defineShape('members.all', members)).subscribe(() => {})
    client.shape(shared).subscribe(() => {})
    sinks.get('members.all')!.changes([{ type: 'insert', row: { id: 'a', list_id: crypto.randomUUID(), user_id: ann } }], [])
    const [list, item] = [crypto.randomUUID(), crypto.randomUUID()]
    const m = client.mutate(createList, { id: list, item })
    await tick()
    // Ann isn't a member of the new list, so "items.shared" never gets the item.
    sinks.get('lists.all')!.changes([{ type: 'insert', row: { id: list, name: 'Groceries' } }], ['12'])
    sinks.get('items.all')!.changes([{ type: 'insert', row: { id: item, list_id: list, title: 'Milk' } }], ['12'])
    await m.done
    client.close()
  })

  test('a shape that stops no longer holds the confirmation back', async () => {
    const { client, sinks, unwatchItems } = twoShapes(async () => Response.json({ txid: '11' }))
    const [list, item] = [crypto.randomUUID(), crypto.randomUUID()]
    const m = client.mutate(createList, { id: list, item })
    await tick()
    sinks.get('lists.all')!.changes([{ type: 'insert', row: { id: list, name: 'Groceries' } }], ['11'])
    for (let i = 0; i < 5; i++) await tick()
    assert.equal(m.status, 'sent')
    // Nobody watches the items any more (the component unmounted).
    unwatchItems()
    await m.done
    client.close()
  })
})

describe('tx.find in the browser', () => {
  test('reads synced and pending rows, resolving query() from local rows', async () => {
    const members = defineTable('members', { id: t.text().primaryKey(), listId: t.uuid(), userId: t.uuid() })
    const items = defineTable('items', { id: t.uuid().primaryKey(), listId: t.uuid(), title: t.text() })
    const allMembers = defineShape('members.all', members)
    const allItems = defineShape('items.all', items)
    let seen: string[] = []
    const add = defineMutator({ name: 'items.add', input: z.object({ id: z.uuid(), listId: z.uuid() }), run: async ({ tx, input }) => void (await tx.insert(items, { id: input.id, listId: input.listId, title: 'new' })) })
    const look = defineMutator({
      name: 'items.look',
      input: z.object({}),
      async run({ tx, userId }) {
        seen = (await tx.find(items, { listId: { in: query(members, 'listId', { userId: userId! }) } })).map((r) => r.title).sort()
      },
    })
    const sinks = new Map<string, SyncSink>()
    const client = createClient({
      transport: { subscribe: ({ shape }, sink) => (sinks.set(shape.name, sink), () => {}) },
      mutators: [add, look],
      userId: () => ann,
      fetch: async () => new Promise<Response>(() => {}),
    })
    client.shape(allMembers).subscribe(() => {})
    client.shape(allItems).subscribe(() => {})
    const [mine, theirs] = [crypto.randomUUID(), crypto.randomUUID()]
    sinks.get('members.all')!.changes([{ type: 'insert', row: { id: 'a', list_id: mine, user_id: ann } }, { type: 'insert', row: { id: 'b', list_id: theirs, user_id: bob } }], [])
    sinks.get('items.all')!.changes([{ type: 'insert', row: { id: crypto.randomUUID(), list_id: mine, title: 'synced' } }, { type: 'insert', row: { id: crypto.randomUUID(), list_id: theirs, title: 'hidden' } }], [])
    await tick()
    await client.mutate(add, { id: crypto.randomUUID(), listId: mine }).applied
    await client.mutate(look, {}).applied
    assert.deepEqual(seen, ['new', 'synced'])
    client.close()
  })
})

describe('shapes with params', () => {
  test('each params value is its own stream, asked for with its args', async () => {
    const ofOwner = defineShape('todos.ofOwner', todos, { params: z.object({ ownerId: z.uuid() }), where: ({ params }) => ({ ownerId: params.ownerId }) })
    const urls: string[] = []
    const sinks: SyncSink[] = []
    const client = createClient({
      transport: { subscribe: ({ url }, sink) => (urls.push(url), sinks.push(sink), () => {}) },
      mutators: [create],
      userId: () => ann,
      fetch: async () => new Promise<Response>(() => {}),
    })
    const annsView = client.shape(ofOwner.with({ ownerId: ann }))
    const bobsView = client.shape(ofOwner.with({ ownerId: bob }))
    annsView.subscribe(() => {})
    bobsView.subscribe(() => {})
    client.shape(ofOwner.with({ ownerId: ann })).subscribe(() => {})
    assert.deepEqual(urls, [`/api/data/shape/todos.ofOwner?args=${encodeURIComponent(JSON.stringify({ ownerId: ann }))}`, `/api/data/shape/todos.ofOwner?args=${encodeURIComponent(JSON.stringify({ ownerId: bob }))}`])
    sinks[1]!.changes([{ type: 'insert', row: row(crypto.randomUUID(), 'Bob’s', false, bob) }], [])
    await tick()
    assert.deepEqual([annsView.rows().length, bobsView.rows().length], [0, 1])
    // Ann's pending todo shows where the rule (with its params) says it belongs.
    await client.mutate(create, { id: crypto.randomUUID(), title: 'Mine' }).applied
    assert.deepEqual([annsView.rows().length, bobsView.rows().length], [1, 1])
    assert.throws(() => client.shape(ofOwner as never), /takes params: sync todos.ofOwner.with/)
    client.close()
  })
})

describe('foreign keys in the browser', () => {
  test('deleting a row deletes or clears the rows that point at it, as the server will', async () => {
    const lists = defineTable('lists', { id: t.uuid().primaryKey(), name: t.text() })
    const items = defineTable('items', { id: t.uuid().primaryKey(), listId: t.uuid().references(() => lists, { onDelete: 'cascade' }), title: t.text() })
    const notes = defineTable('notes', { id: t.uuid().primaryKey(), itemId: t.uuid().nullable().references(() => items, { onDelete: 'set null' }) })
    const dropList = defineMutator({ name: 'lists.drop', input: z.object({ id: z.uuid() }), run: async ({ tx, input }) => tx.delete(lists, input.id) })
    const sinks = new Map<string, SyncSink>()
    const client = createClient({
      transport: { subscribe: ({ shape }, sink) => (sinks.set(shape.name, sink), () => {}) },
      mutators: [dropList],
      userId: () => ann,
      fetch: async () => new Promise<Response>(() => {}),
    })
    const views = [defineShape('lists.all', lists), defineShape('items.all', items), defineShape('notes.all', notes)].map((sh) => client.shape(sh))
    for (const v of views) v.subscribe(() => {})
    const [l1, l2, i1, i2, n1] = Array.from({ length: 5 }, () => crypto.randomUUID())
    sinks.get('lists.all')!.changes([{ type: 'insert', row: { id: l1, name: 'a' } }, { type: 'insert', row: { id: l2, name: 'b' } }], [])
    sinks.get('items.all')!.changes([{ type: 'insert', row: { id: i1, list_id: l1, title: 'x' } }, { type: 'insert', row: { id: i2, list_id: l2, title: 'y' } }], [])
    sinks.get('notes.all')!.changes([{ type: 'insert', row: { id: n1, item_id: i1 } }], [])
    await tick()
    await client.mutate(dropList, { id: l1 }).applied
    assert.deepEqual(views.map((v) => v.rows()), [[{ id: l2, name: 'b' }], [{ id: i2, listId: l2, title: 'y' }], [{ id: n1, itemId: null }]])
    client.close()
  })
})
