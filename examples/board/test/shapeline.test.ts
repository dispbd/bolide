import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { createClient, type Client } from '@bolide/client'
import { electricTransport } from '@bolide/client/electric'
import { migrate, readMigrations, shapeline } from '@bolide/data/server'
import { memoryTransport } from '@bolide/mail'
import { memoryQueue, Queue } from '@bolide/queue'
import { memoryStorage } from '@bolide/storage'
import postgres from 'postgres'
import { buildApp } from '../src/app.ts'
import { addCard, boardsShape, cardsShape, createBoard, lanesShape, moveCard, mutators, removeMember, updateCard } from '../src/shared/schema.ts'

// A demo of the board on shapeline (github.com/dispbd/shapeline), the Rust sync service: two people, each with the
// real browser client, share a board. Every shape of the board reads the `members` table in a subquery, which
// shapeline follows. Needs Postgres with wal_level=logical and a running shapeline on the same database:
// DATABASE_URL=postgres://... SHAPELINE_URL=http://localhost:3100 npm test
// The same story runs on the app's own replicationSync, for comparison.
const url = process.env.DATABASE_URL
const shapelineUrl = process.env.SHAPELINE_URL

for (const source of ['shapeline', 'replicationSync'] as const)
describe(`board on ${source}`, { skip: !(url && shapelineUrl) && 'set DATABASE_URL and SHAPELINE_URL to run the shapeline demo' }, () => {
  const schema = `board_${source.toLowerCase()}_${process.pid}`
  const slot = `board_demo_${process.pid}`
  const admin = postgres(url!, { onnotice: () => {} })
  const sql = postgres(url!, { onnotice: () => {}, connection: { search_path: schema } })
  const mail = memoryTransport()
  let app: Awaited<ReturnType<typeof buildApp>>
  const clients: Client[] = []

  before(async () => {
    await admin.unsafe(`create schema ${schema}`)
    await migrate(sql, await readMigrations(new URL('../migrations', import.meta.url).pathname))
    app = await buildApp(
      { sql, mail, storage: memoryStorage(), queue: memoryQueue(), ...(source === 'shapeline' ? { sync: shapeline({ url: shapelineUrl!, schema }) } : { url, slot }) },
      { env: { LOG_LEVEL: 'warn', APP_URL: 'https://board.example' } },
    )
  })
  after(async () => {
    for (const c of clients) c.close()
    // Let aborted long-polls finish before the app and the database close.
    await new Promise((r) => setTimeout(r, 100))
    await app?.close()
    await sql.end()
    await admin.unsafe(`drop schema if exists ${schema} cascade`)
    await admin.unsafe(`select pg_drop_replication_slot($1) from pg_replication_slots where slot_name = $1`, [slot])
    await admin.unsafe(`drop publication if exists ${slot}`)
    await admin.end()
  })

  /** A browser tab of a signed-up person: a cookie jar, and the client the board's page runs. */
  async function person(name: string) {
    let cookie = ''
    const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const req = new Request(new URL(String(input instanceof Request ? input.url : input), 'http://board.test'), init)
      if (cookie) req.headers.set('cookie', cookie)
      const res = await app.fetch(req)
      const set = res.headers.get('set-cookie')
      if (set) cookie = set.split(';')[0]!
      return res
    }) as typeof globalThis.fetch
    const post = (path: string, body?: unknown) =>
      fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) })
    const res = await post('/api/signup', { name, email: `${name.toLowerCase()}@example.com`, password: 'correct horse' })
    assert.equal(res.status, 201)
    const { id } = (await res.json()) as { id: string }
    const client = createClient({ transport: electricTransport({ origin: 'http://board.test', fetch }), mutators, userId: () => id, fetch, confirmTimeout: 5000 })
    clients.push(client)
    const [boards, lanes, cards] = [client.shape(boardsShape), client.shape(lanesShape), client.shape(cardsShape)]
    // A view syncs while something watches it, as a mounted component does.
    for (const view of [boards, lanes, cards]) view.subscribe(() => {})
    await Promise.all([boards.ready, lanes.ready, cards.ready])
    return { id, post, client, boards, lanes, cards }
  }

  /** Waits for `check`, and says how long it took. */
  async function until(check: () => boolean, what: string) {
    const start = performance.now()
    for (let i = 0; i < 500 && !check(); i++) await new Promise((r) => setTimeout(r, 5))
    assert.ok(check(), what)
    return Math.round(performance.now() - start)
  }

  test('two people share a board live; removing one takes the board away from them', async () => {
    const ann = await person('Ann')
    const bob = await person('Bob')
    const timings: Record<string, number> = {}

    // Ann's board shows at once in her tab, and the server confirms it through shapeline (by its txid).
    const board = crypto.randomUUID()
    const lanes = ['To do', 'Doing', 'Done'].map((name) => ({ id: crypto.randomUUID(), name }))
    const created = ann.client.mutate(createBoard, { id: board, name: 'Launch', lanes })
    await created.applied
    assert.deepEqual(ann.boards.rows().map((b) => b.name), ['Launch'], 'optimistic')
    let start = performance.now()
    await created.done
    timings["Ann's board is confirmed"] = Math.round(performance.now() - start)
    assert.equal(created.status, 'confirmed')
    // The server's answer can confirm the board through one shape before the next one brings its lanes.
    await until(() => ann.lanes.rows().length === 3, "Ann's lanes")
    assert.deepEqual(bob.boards.rows(), [], "Bob isn't on the board")

    // Ann invites Bob; once he accepts, his membership row makes shapeline send him the board, its lanes and cards.
    const card = crypto.randomUUID()
    start = performance.now()
    await ann.client.mutate(addCard, { id: card, laneId: lanes[0]!.id, title: 'Write the announcement', position: 1 }).done
    timings["Ann's first card is confirmed"] = Math.round(performance.now() - start)
    assert.equal((await ann.post(`/api/boards/${board}/invites`, { email: 'bob@example.com' })).status, 201)
    await app.get(Queue).idle()
    const token = /invite\/([\w-]{43})/.exec(mail.lastTo('bob@example.com')!.text!)![1]!
    assert.equal((await bob.post(`/api/invites/${token}/accept`)).status, 200)
    timings['Bob gets the board after accepting'] = await until(
      () => bob.boards.rows().length === 1 && bob.lanes.rows().length === 3 && bob.cards.rows().length === 1,
      "Bob's tab loads the board he joined",
    )

    // Live both ways: a change in one tab shows in the other.
    const second = crypto.randomUUID()
    await ann.client.mutate(addCard, { id: second, laneId: lanes[0]!.id, title: 'Book the venue', position: 2 }).applied
    timings["Ann's new card reaches Bob"] = await until(() => bob.cards.rows().some((c) => c.id === second), "Ann's card reaches Bob")
    await bob.client.mutate(moveCard, { id: card, laneId: lanes[1]!.id, position: 1 }).applied
    timings["Bob's move reaches Ann"] = await until(() => ann.cards.rows().find((c) => c.id === card)?.laneId === lanes[1]!.id, "Bob's move reaches Ann")
    await bob.client.mutate(updateCard, { id: second, done: true }).applied
    timings["Bob's update reaches Ann"] = await until(() => ann.cards.rows().find((c) => c.id === second)?.done === true, "Bob's update reaches Ann")

    // Ann removes Bob: the membership row goes, and shapeline makes Bob's tab load his shapes again, now empty.
    start = performance.now()
    const removed = ann.client.mutate(removeMember, { boardId: board, userId: bob.id })
    await removed.applied
    timings['Bob loses the board after removal'] = await until(
      () => bob.boards.rows().length === 0 && bob.lanes.rows().length === 0 && bob.cards.rows().length === 0,
      'Bob no longer sees the board',
    )
    await removed.done
    timings['the removal is confirmed'] = Math.round(performance.now() - start)
    assert.equal(ann.cards.rows().length, 2, 'Ann keeps her board')

    if (process.env.DEMO_LOG) console.log(source), console.table(Object.entries(timings).map(([step, ms]) => ({ step, ms })))
  })
})
