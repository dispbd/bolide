import { describe, test } from 'node:test'
import { z } from 'zod'
import assert from 'node:assert/strict'
import { createApp, createLogger, defineModule, defineService } from '@bolide/core'
import { defineShape, defineTable, query, t, type ShapeRow } from '../src/index.ts'
import { dataModule, electric, shapeline, whereSql, type SqlClient } from '../src/server/index.ts'

const users = defineTable('users', { id: t.uuid().primaryKey(), email: t.text(), passwordHash: t.text() })
const todos = defineTable('todos', {
  id: t.uuid().primaryKey(),
  title: t.text(),
  done: t.boolean(),
  ownerId: t.uuid(),
  priority: t.integer().nullable(),
  meta: t.json<{ tags: string[] }>(),
})
const mine = defineShape('todos.mine', todos, { where: ({ userId }) => (userId ? { ownerId: userId } : false) })
const people = defineShape('users.public', users, { columns: ['email'] })
// The careless form: no guard for a missing user.
const careless = defineShape('todos.careless', todos, { where: ({ userId }) => ({ ownerId: userId }) })

describe('shapes', () => {
  test('defineShape fixes the columns and checks them', () => {
    assert.deepEqual(people.columns, ['id', 'email'], 'the primary key is always sent')
    assert.equal(mine.columns.length, 6)
    assert.throws(() => defineShape('x', users, { columns: ['nope' as never] }), /users has no column "nope"/)
    assert.throws(() => defineShape('no spaces', users), /dotted words/)
  })

  test('whereSql uses table columns and parameters only', () => {
    assert.deepEqual(whereSql(todos, {}), { sql: '', params: [] })
    assert.deepEqual(whereSql(todos, { ownerId: 'u1', done: false, priority: null }), { sql: '"owner_id" = $1 and "done" = $2 and "priority" is null', params: ['u1', 'false'] })
    assert.deepEqual(whereSql(todos, { priority: { gte: 2 }, title: { in: ['a', "b'); drop"] } }), { sql: '"priority" >= $1 and "title" in ($2, $3)', params: ['2', 'a', "b'); drop"] })
    assert.deepEqual(whereSql(todos, { priority: { ne: null }, ownerId: { in: [] } }), { sql: '"priority" is not null and false', params: [] })
    assert.throws(() => whereSql(todos, { meta: { tags: ['x'] } } as never), /json columns can't be filtered on/)
    assert.throws(() => whereSql(todos, { nope: 1 } as never), /no column "nope"/)
    assert.throws(() => whereSql(todos, { priority: { gt: 1, lt: 5 } as never }), /one of in, ne/)
    assert.throws(() => whereSql(todos, { priority: { like: 1 } as never }), /unknown operator "like"/)
    // Fail closed: a rule like { ownerId: userId } without a user must not stream the whole table.
    assert.throws(() => whereSql(todos, { ownerId: undefined }), /todos.ownerId is undefined. Return false/)
    assert.throws(() => whereSql(todos, { constructor: 'x' } as never), /no column "constructor"/)
  })

  test('query() reads another table in a subquery and names it as a dependency', () => {
    const lists = defineTable('lists', { id: t.uuid().primaryKey(), teamId: t.uuid(), archived: t.boolean() })
    const members = defineTable('members', { id: t.uuid().primaryKey(), listId: t.uuid(), userId: t.uuid() })
    const shared = defineTable('shared', { id: t.uuid().primaryKey(), listId: t.uuid(), done: t.boolean() })
    assert.deepEqual(whereSql(shared, { done: false, listId: { in: query(members, 'listId', { userId: 'u1' }) } }), {
      sql: '"done" = $1 and "list_id" in (select _q1."list_id" from "members" _q1 where _q1."user_id" = $2)',
      params: ['false', 'u1'],
      deps: [{ table: 'members', where: { sql: '"user_id" = $1', params: ['u1'] } }],
    })
    // Nested: lists of my teams that aren't archived.
    const nested = whereSql(shared, { listId: { in: query(lists, 'id', { archived: false, teamId: { in: query(members, 'listId', { userId: 'u1' }) } }) } })
    assert.equal(nested.sql, '"list_id" in (select _q1."id" from "lists" _q1 where _q1."archived" = $1 and _q1."team_id" in (select _q2."list_id" from "members" _q2 where _q2."user_id" = $2))')
    assert.deepEqual(nested.params, ['false', 'u1'])
    assert.deepEqual(
      nested.deps!.map((d) => [d.table, d.where.sql]),
      [
        ['lists', '"archived" = $1 and "team_id" in (select _q1."list_id" from "members" _q1 where _q1."user_id" = $2)'],
        ['members', '"user_id" = $1'],
      ],
    )
    assert.throws(() => query(members, 'nope' as never), /query\(members\): no column "nope"/)
    assert.throws(() => whereSql(shared, { listId: { in: query(members, 'listId', { userId: undefined }) } }), /members.userId is undefined/)
  })

  test('electric() asks for the shape the server decided, with the browser\'s protocol params only', async () => {
    let asked: URL | undefined
    const source = electric({
      url: 'http://electric:3000',
      secret: 's3',
      fetch: async (u) => {
        asked = new URL(String(u))
        return new Response('[]', { headers: { 'cache-control': 'public, max-age=60', 'content-length': '2', 'electric-handle': 'h1' } })
      },
    })
    const protocol = new URLSearchParams('offset=-1&live=true&table=users&where=true&columns=password_hash')
    const res = await source.fetchShape({ table: 'todos', columns: ['id', 'owner_id'], where: whereSql(todos, { ownerId: 'u1' }), protocol, signal: AbortSignal.timeout(1000) })
    assert.deepEqual(Object.fromEntries(asked!.searchParams), { offset: '-1', live: 'true', table: 'todos', columns: '"id","owner_id"', where: '"owner_id" = $1', 'params[1]': 'u1', secret: 's3' })
    assert.equal(res.headers.get('cache-control'), 'private, max-age=60')
    assert.equal(res.headers.get('electric-handle'), 'h1')
    assert.equal(res.headers.get('content-length'), null)

    const inSchema = electric({ url: 'http://electric:3000', schema: 'app', fetch: async (u) => ((asked = new URL(String(u))), Response.json([])) })
    await inSchema.fetchShape({ table: 'todos', columns: ['id'], where: whereSql(todos, {}), protocol: new URLSearchParams('offset=-1'), signal: AbortSignal.timeout(1000) })
    assert.equal(asked!.searchParams.get('table'), '"app"."todos"', 'a table outside public is named with its schema')
  })

  test('shapeline() also sends the rows of other tables that a rule reads', async () => {
    let asked: URL | undefined
    let auth: string | null = null
    const source = shapeline({
      url: 'http://shapeline:3100',
      schema: 'app',
      secret: 's3cret',
      fetch: async (u, init) => ((asked = new URL(String(u))), (auth = new Headers(init?.headers).get('authorization')), Response.json([])),
    })
    assert.equal(source.subqueries, true)
    const where = whereSql(users, { id: { in: query(todos, 'ownerId', { done: false }) } })
    await source.fetchShape({ table: 'users', columns: ['id'], where, protocol: new URLSearchParams('offset=-1'), signal: AbortSignal.timeout(1000) })
    assert.equal(asked!.searchParams.get('table'), '"app"."users"')
    assert.equal(asked!.searchParams.get('where'), where.sql)
    assert.deepEqual(JSON.parse(asked!.searchParams.get('deps')!), [{ table: '"app"."todos"', where: '"done" = $1', params: ['false'] }])
    assert.equal(auth, 'Bearer s3cret', 'the secret goes in a header')
    assert.equal(asked!.searchParams.get('secret'), null, 'and not in the URL')
    await assert.rejects(electric({ url: 'http://e', fetch: async () => Response.json([]) }).fetchShape({ table: 'users', columns: ['id'], where, protocol: new URLSearchParams(), signal: AbortSignal.timeout(1000) }), /shapeline\(\)/)
  })

  test('the shape route applies the read rule for the current user', async () => {
    const seen: { table: string; columns: string[]; where: { sql: string; params: string[] } }[] = []
    const sync = { fetchShape: async (r: (typeof seen)[number]) => (seen.push({ table: r.table, columns: r.columns, where: r.where }), Response.json([])) }
    let current: string | undefined
    const logs: string[] = []
    const CurrentUser = defineService({ name: 'CurrentUser', scope: 'request', factory: () => current })
    const sql: SqlClient = { unsafe: async () => [], begin: (fn) => fn(sql) }
    const app = await createApp({
      modules: [
        defineModule({ name: 'auth', global: true, providers: [CurrentUser], exports: [CurrentUser] }),
        dataModule({ sql, tables: [todos, users], mutators: [], shapes: [mine, people, careless], sync: sync as never, userId: CurrentUser }),
      ],
      logger: createLogger({ write: (r) => void logs.push(r.msg) }),
    })
    const get = (path: string) => app.fetch(new Request(`http://x/api/data/shape/${path}`))
    assert.equal((await get('todos.mine?offset=-1')).status, 401)
    assert.equal((await get('todos.careless?offset=-1')).status, 401, 'an undefined value refuses, it never means every row')
    assert.equal((await get('todos.careless?offset=-1')).status, 401)
    assert.equal(logs.filter((m) => m.includes('ownerId: undefined')).length, 1, 'the developer is told once')
    current = 'u1'
    assert.equal((await get('todos.mine?offset=-1')).status, 200)
    assert.equal((await get('users.public?offset=-1')).status, 200)
    assert.equal((await get('users.all')).status, 404)
    assert.deepEqual(seen, [
      { table: 'todos', columns: ['id', 'title', 'done', 'owner_id', 'priority', 'meta'], where: { sql: '"owner_id" = $1', params: ['u1'] } },
      { table: 'users', columns: ['id', 'email'], where: { sql: '', params: [] } },
    ])
    await app.close()
  })

  test('a shape with params checks them and gives them to the rule', async () => {
    const seen: string[][] = []
    const sync = { fetchShape: async (r: { where: { params: string[] } }) => (seen.push(r.where.params), Response.json([])) }
    const byTitle = defineShape('todos.titled', todos, {
      params: z.object({ title: z.string().min(1), done: z.boolean().default(false) }),
      where: ({ userId, params }) => (userId ? { ownerId: userId, title: params.title, done: params.done } : false),
    })
    const sql: SqlClient = { unsafe: async () => [], begin: (fn) => fn(sql) }
    const CurrentUser = defineService({ name: 'CurrentUser', scope: 'request', factory: () => 'u1' })
    const app = await createApp({
      modules: [
        defineModule({ name: 'auth', global: true, providers: [CurrentUser], exports: [CurrentUser] }),
        dataModule({ sql, tables: [todos], mutators: [], shapes: [byTitle, mine], sync: sync as never, userId: CurrentUser }),
      ],
      logger: createLogger({ write: () => {} }),
    })
    const get = (path: string) => app.fetch(new Request(`http://x/api/data/shape/${path}`))
    const args = (v: unknown) => encodeURIComponent(JSON.stringify(v))
    assert.equal((await get(`todos.titled?offset=-1&args=${args({ title: 'milk' })}`)).status, 200)
    const bad = await get(`todos.titled?offset=-1&args=${args({ title: '' })}`)
    assert.equal(bad.status, 400)
    assert.equal(((await bad.json()) as { error: string }).error, 'invalid_params')
    assert.equal((await get('todos.titled?offset=-1')).status, 400, 'params are required')
    assert.equal((await get('todos.titled?offset=-1&args=%7Bnope')).status, 400)
    assert.equal((await get(`todos.mine?offset=-1&args=${args({})}`)).status, 400, 'a shape without params takes none')
    assert.deepEqual(seen, [['u1', 'milk', 'false']])
    await app.close()

    // with(): the same params give the same shape, and the rule sees them in the browser too.
    const a = byTitle.with({ title: 'milk' })
    assert.equal(byTitle.with({ title: 'milk' }), a)
    assert.notEqual(byTitle.with({ title: 'eggs' }), a)
    assert.deepEqual(a.where({ userId: 'u1' }), { ownerId: 'u1', title: 'milk', done: false })
    assert.deepEqual([a.args, a.of], [{ title: 'milk' }, byTitle])
    assert.throws(() => byTitle.with({ title: '' }), /bad params/)
  })

  test('the live route waits on several shapes and answers when the first has a change', async () => {
    // todos.mine has a change after 20 ms; users.public has none and waits until it is told to stop.
    const stopped: string[] = []
    const sync = {
      fetchShape: ({ table, protocol, signal }: { table: string; protocol: URLSearchParams; signal: AbortSignal }) =>
        new Promise<Response>((resolve) => {
          let answered = false
          const done = (body: unknown[]) => {
            answered = true
            resolve(Response.json(body, { headers: { 'electric-handle': `h-${table}`, 'electric-offset': `${protocol.get('offset')}+1` } }))
          }
          if (table === 'todos') setTimeout(() => done([{ key: '1', value: { id: '1' }, headers: { operation: 'insert' } }, { headers: { control: 'up-to-date' } }]), 20)
          signal.addEventListener('abort', () => answered || (stopped.push(table), done([{ headers: { control: 'up-to-date' } }])))
        }),
    }
    const sql: SqlClient = { unsafe: async () => [], begin: (fn) => fn(sql) }
    const CurrentUser = defineService({ name: 'CurrentUser', scope: 'request', factory: () => 'u1' })
    const app = await createApp({
      modules: [
        defineModule({ name: 'auth', global: true, providers: [CurrentUser], exports: [CurrentUser] }),
        dataModule({ sql, tables: [todos, users], mutators: [], shapes: [mine, people], sync: sync as never, userId: CurrentUser }),
      ],
      logger: createLogger({ write: () => {} }),
    })
    const live = (body: unknown) => app.fetch(new Request('http://x/api/data/live', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }))
    const res = await live({ shapes: [{ name: 'users.public', query: 'offset=5&handle=a&live=true' }, { name: 'todos.mine', query: 'offset=7&handle=b&live=true' }] })
    assert.equal(res.status, 200)
    const [people_, todos_] = (await res.json()) as { status: number; headers: Record<string, string>; messages?: unknown[] }[]
    assert.deepEqual(todos_, { status: 200, headers: { 'electric-handle': 'h-todos', 'electric-offset': '7+1' }, messages: [{ key: '1', value: { id: '1' }, headers: { operation: 'insert' } }, { headers: { control: 'up-to-date' } }] })
    assert.deepEqual(people_!.messages, [{ headers: { control: 'up-to-date' } }])
    assert.deepEqual(stopped, ['users'], 'the shape still waiting was stopped')
    // An entry the server refuses answers at once, for itself, so the browser hears of it.
    const [waiting, missing] = (await (await live({ shapes: [{ name: 'users.public', query: 'offset=5&live=true' }, { name: 'nope', query: '' }] })).json()) as { status: number }[]
    assert.deepEqual([waiting!.status, missing!.status], [200, 404])
    assert.equal((await live({ shapes: [] })).status, 400)
    assert.equal((await live({ shapes: [{ name: 'todos.mine' }] })).status, 400)
    await app.close()
  })

  test('mistakes fail at boot', () => {
    const sql: SqlClient = { unsafe: async () => [], begin: (fn) => fn(sql) }
    const sync = electric({ url: 'http://e' })
    assert.throws(() => dataModule({ sql, tables: [todos], mutators: [], shapes: [mine] }), /shapes need a sync source/)
    assert.throws(() => dataModule({ sql, tables: [todos], mutators: [], shapes: [people], sync }), /reads table "users", which is not in/)
    assert.throws(() => dataModule({ sql, tables: [todos], mutators: [], shapes: [mine, mine], sync }), /two shapes are named "todos.mine"/)
    // A rule that reads another table needs a source that follows it.
    const ofMine = defineShape('users.ofmine', users, { where: ({ userId }) => (userId ? { id: { in: query(todos, 'ownerId', { ownerId: userId }) } } : false) })
    assert.throws(() => dataModule({ sql, tables: [todos, users], mutators: [], shapes: [ofMine], sync }), /"users.ofmine" reads todos through query\(\), which this sync source doesn't follow/)
    assert.ok(dataModule({ sql, tables: [todos, users], mutators: [], shapes: [ofMine], sync: { subqueries: true, fetchShape: async () => new Response() } }))
  })
})

// Compile-time: the browser's row type holds only the shape's columns.
type Eq<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false
const rowCheck: Eq<ShapeRow<typeof people>, { id: string; email: string }> = true
void rowCheck
// @ts-expect-error ownerId is a string, not a number
defineShape('x', todos, { where: () => ({ ownerId: 1 }) })
// @ts-expect-error no such column
defineShape('y', todos, { where: () => ({ owner: 'u' }) })
