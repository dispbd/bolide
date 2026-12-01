import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import postgres from 'postgres'
import { z } from 'zod'
import { createApp, createLogger, defineModule, defineService, type App } from '@bolide/core'
import { defineMutator, defineTable, MutatorError, t } from '../../src/index.ts'
import { dataModule, onServer, schemaSql } from '../../src/server/index.ts'

const url = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:54321/bolide'
const schema = `bolide_mutate_${process.pid}`
const admin = postgres(url, { onnotice: () => {} })
const sql = postgres(url, { onnotice: () => {}, connection: { search_path: schema } })

const todos = defineTable('todos', {
  id: t.uuid().primaryKey(),
  title: t.text(),
  done: t.boolean().default(false),
  ownerId: t.uuid(),
  meta: t.json<{ tags: string[] }>().default({ tags: [] }),
  dueAt: t.timestamp().nullable(),
})

const create = defineMutator({
  name: 'todos.create',
  input: z.object({ id: z.uuid(), title: z.string().min(1) }),
  async run({ tx, input, userId }) {
    if (!userId) throw new MutatorError('forbidden', 'sign in first')
    await tx.insert(todos, { id: input.id, title: input.title, ownerId: userId, meta: { tags: ['new'] }, dueAt: '2026-11-12T10:00:00+03:00' })
  },
})
const toggle = defineMutator({
  name: 'todos.toggle',
  input: z.object({ id: z.uuid() }),
  async run({ tx, input, side, userId }) {
    const todo = await tx.get(todos, input.id)
    if (!todo) throw new MutatorError('not_found', 'no such todo')
    if (side === 'server' && todo.ownerId !== userId) throw new MutatorError('forbidden', 'not your todo')
    await tx.update(todos, input.id, { done: !todo.done })
  },
})
const broken = defineMutator({
  name: 'todos.broken',
  input: z.object({ id: z.uuid() }),
  async run({ tx, input }) {
    await tx.insert(todos, { id: input.id, title: 'half', ownerId: input.id })
    await tx.update(todos, input.id, { title: 42 as never })
  },
})
const finishAll = defineMutator({
  name: 'todos.finishAll',
  input: z.object({}),
  async run({ tx, userId }) {
    for (const todo of await tx.find(todos, { ownerId: userId!, done: false })) await tx.update(todos, todo.id, { done: true })
  },
})
const Audit = defineService({ name: 'Audit', factory: () => [] as string[] })
const Effects = defineService({ name: 'Effects', factory: () => [] as string[] })
const remove = defineMutator({ name: 'todos.remove', input: z.object({ id: z.uuid(), fail: z.boolean() }), run: () => {} })
const removeOnServer = onServer(remove, {
  inject: { effects: Effects },
  async run({ tx, input, transaction }, { effects }) {
    await tx.delete(todos, input.id)
    const [{ n }] = (await transaction.sql.unsafe(`select count(*)::int as n from todos where id = $1`, [input.id])) as [{ n: number }]
    transaction.afterCommit(() => void effects.push(`removed ${input.id}, ${n} left in the transaction`))
    transaction.afterCommit(() => {
      throw new Error('a failing effect is logged, the mutation still succeeds')
    })
    if (input.fail) throw new MutatorError('forbidden', 'no')
  },
})
const rename = defineMutator({ name: 'todos.rename', input: z.object({ id: z.uuid(), title: z.string() }), run: () => {} })
const renameOnServer = onServer(rename, {
  inject: { audit: Audit },
  async run({ tx, input }, { audit }) {
    await tx.update(todos, input.id, { title: input.title.trim() })
    audit.push(`renamed ${input.id}`)
  },
})

const ann = crypto.randomUUID()
const bob = crypto.randomUUID()
const CurrentUser = defineService({ name: 'CurrentUser', scope: 'request', inject: {}, factory: (): string | undefined => current })
let current: string | undefined = ann

describe('mutations on Postgres', () => {
  let app: App
  before(async () => {
    await admin.unsafe(`create schema ${schema}`)
    await sql.unsafe(schemaSql([todos]))
    app = await createApp({
      modules: [
        defineModule({ name: 'app', global: true, providers: [CurrentUser, Audit, Effects], exports: [CurrentUser, Audit, Effects] }),
        dataModule({ sql, tables: [todos], mutators: [create, toggle, broken, renameOnServer, finishAll, removeOnServer], userId: CurrentUser }),
      ],
      logger: createLogger({ write: () => {} }),
    })
  })
  after(async () => {
    await app?.close()
    await sql.end()
    await admin.unsafe(`drop schema if exists ${schema} cascade`)
    await admin.end()
  })

  const send = async (name: string, input: unknown, id: string = crypto.randomUUID()) => {
    const res = await app.fetch(new Request('http://x/api/data/mutate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id, name, input }) }))
    return { status: res.status, body: (await res.json()) as { txid?: string; error?: string; message?: string } }
  }
  const row = async (id: string) => (await sql.unsafe(`select * from todos where id = $1`, [id]))[0]

  test('a mutation runs in a transaction and answers its txid', async () => {
    const id = crypto.randomUUID()
    const res = await send('todos.create', { id, title: 'Buy milk' })
    assert.equal(res.status, 200)
    assert.match(res.body.txid!, /^\d+$/)
    const r = await row(id)
    assert.deepEqual([r!.title, r!.done, r!.owner_id, r!.meta], ['Buy milk', false, ann, { tags: ['new'] }])
    assert.equal((r!.due_at as Date).toISOString(), '2026-11-12T07:00:00.000Z')
    assert.equal((await send('todos.toggle', { id })).status, 200)
    assert.equal((await row(id))!.done, true)
  })

  test('the same mutation id applies once', async () => {
    const id = crypto.randomUUID()
    await send('todos.create', { id, title: 'x' })
    const mid = crypto.randomUUID()
    const [a, b] = await Promise.all([send('todos.toggle', { id }, mid), send('todos.toggle', { id }, mid)])
    assert.deepEqual([a.status, b.status, a.body.txid], [200, 200, b.body.txid])
    assert.equal((await row(id))!.done, true, 'toggled once, not twice')
    assert.equal((await send('todos.create', { id: crypto.randomUUID(), title: 'y' }, mid)).body.error, 'conflict', 'an id belongs to one mutator')
  })

  test('rejections map to statuses and roll everything back', async () => {
    const id = crypto.randomUUID()
    await send('todos.create', { id, title: 'Ann’s' })
    current = bob
    assert.deepEqual(await send('todos.toggle', { id }).then((r) => [r.status, r.body.error]), [403, 'forbidden'])
    current = undefined
    assert.deepEqual(await send('todos.create', { id: crypto.randomUUID(), title: 'x' }).then((r) => [r.status, r.body.message]), [403, 'sign in first'])
    current = ann
    assert.deepEqual(await send('todos.toggle', { id: crypto.randomUUID() }).then((r) => [r.status, r.body.error]), [404, 'not_found'])
    assert.deepEqual(await send('todos.create', { id: 'nope', title: '' }).then((r) => [r.status, r.body.error]), [400, 'invalid_input'])
    assert.equal((await send('todos.nope', {})).body.error, 'unknown_mutator')
    const half = crypto.randomUUID()
    const res = await send('todos.broken', { id: half })
    assert.deepEqual([res.status, res.body.message], [400, 'todos.title: expected a string'])
    assert.equal(await row(half), undefined, 'the insert before the failure was rolled back')
  })

  test('find reads the rows that match, typed like get', async () => {
    current = bob
    const ids = [crypto.randomUUID(), crypto.randomUUID()]
    for (const id of ids) await send('todos.create', { id, title: 'b' })
    await send('todos.toggle', { id: ids[0] })
    assert.equal((await send('todos.finishAll', {})).status, 200)
    assert.deepEqual(await sql.unsafe(`select done from todos where owner_id = $1`, [bob]).then((r) => r.map((x) => x.done)), [true, true])
    current = ann
    let found: unknown[] = []
    const peek = defineMutator({ name: 'todos.peek', input: z.object({}), run: async ({ tx }) => void (found = await tx.find(todos, { ownerId: bob, dueAt: { lt: '2026-11-13T00:00:00Z' } })) })
    const other = await createApp({
      modules: [dataModule({ sql, tables: [todos], mutators: [peek] })],
      logger: createLogger({ write: () => {} }),
    })
    try {
      const res = await other.fetch(new Request('http://x/api/data/mutate', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: crypto.randomUUID(), name: 'todos.peek', input: {} }) }))
      assert.equal(res.status, 200)
    } finally {
      await other.close()
    }
    assert.equal(found.length, 2)
    const first = found[0] as { ownerId: string; meta: unknown; dueAt: unknown }
    assert.deepEqual([first.ownerId, first.meta, typeof first.dueAt], [bob, { tags: ['new'] }, 'string'])
  })

  test('afterCommit runs once the mutation commits, never when it is rejected', async () => {
    const a = crypto.randomUUID()
    const b = crypto.randomUUID()
    await send('todos.create', { id: a, title: 'a' })
    await send('todos.create', { id: b, title: 'b' })
    assert.equal((await send('todos.remove', { id: a, fail: true })).status, 403)
    assert.ok(await row(a), 'rolled back')
    assert.equal((await send('todos.remove', { id: b, fail: false })).status, 200)
    assert.equal(await row(b), undefined)
    assert.deepEqual(app.get(Effects), [`removed ${b}, 0 left in the transaction`])
  })

  test('onServer bodies get injected services', async () => {
    const id = crypto.randomUUID()
    await send('todos.create', { id, title: 'x' })
    assert.equal((await send('todos.rename', { id, title: '  Tidy  ' })).status, 200)
    assert.equal((await row(id))!.title, 'Tidy')
    assert.deepEqual(app.get(Audit), [`renamed ${id}`])
  })
})

describe('dataModule checks', () => {
  test('mistakes fail at definition', () => {
    assert.throws(() => dataModule({ sql, tables: [todos], mutators: [toggle, toggle] }), /two mutators are named "todos.toggle"/)
    assert.throws(() => dataModule({ sql, tables: [todos], mutators: [rename, renameOnServer] }), /two mutators are named "todos.rename"/)
    assert.throws(() => dataModule({ sql, tables: [todos, todos], mutators: [] }), /two tables are named "todos"/)
    assert.throws(() => defineMutator({ name: 'bad name', input: z.object({}), run: () => {} }), /dotted words/)
  })
})
