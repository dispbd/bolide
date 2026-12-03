import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { migrate, readMigrations } from '@bolide/data/server'
import { memoryTransport } from '@bolide/mail'
import { memoryQueue, Queue } from '@bolide/queue'
import { memoryStorage } from '@bolide/storage'
import postgres from 'postgres'
import { buildApp } from '../src/app.ts'

// Needs Postgres: DATABASE_URL=postgres://... npm test. Each run uses its own schema and drops it after.
const url = process.env.DATABASE_URL

describe('server', { skip: !url && 'set DATABASE_URL to run against Postgres' }, () => {
  const schema = `board_test_${process.pid}`
  const admin = postgres(url!, { onnotice: () => {} })
  const sql = postgres(url!, { onnotice: () => {}, connection: { search_path: schema } })
  const mail = memoryTransport()
  const storage = memoryStorage()
  const queue = memoryQueue()
  let app: Awaited<ReturnType<typeof buildApp>>

  before(async () => {
    await admin.unsafe(`create schema ${schema}`)
    await migrate(sql, await readMigrations(new URL('../migrations', import.meta.url).pathname))
    app = await buildApp({ sql, mail, storage, queue }, { env: { LOG_LEVEL: 'warn', APP_URL: 'https://board.example' } })
  })
  after(async () => {
    await app?.close()
    await sql.end()
    await admin.unsafe(`drop schema if exists ${schema} cascade`)
    await admin.end()
  })

  /** A browser: keeps the session cookie between requests. */
  function browser() {
    let cookie = ''
    const call = async (path: string, init: RequestInit = {}) => {
      const headers = new Headers(init.headers)
      if (cookie) headers.set('cookie', cookie)
      if (typeof init.body === 'string') headers.set('content-type', 'application/json')
      const res = await app.fetch(new Request(`http://test${path}`, { ...init, headers }))
      const set = res.headers.get('set-cookie')
      if (set) cookie = set.split(';')[0]!
      return res
    }
    const post = (path: string, body?: unknown) => call(path, { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) })
    return {
      call,
      post,
      async signUp(name: string) {
        const res = await post('/api/signup', { name, email: `${name.toLowerCase()}@example.com`, password: 'correct horse' })
        assert.equal(res.status, 201)
        return ((await res.json()) as { id: string }).id
      },
      mutate: (name: string, input: unknown) => post('/api/data/mutate', { id: crypto.randomUUID(), name, input }),
      async rows(shape: string) {
        const res = await call(`/api/data/shape/${shape}?offset=-1`)
        assert.equal(res.status, 200, `${shape}: ${res.status}`)
        // The log since the start, with SQL column names: inserts, then updates and deletes. Fold it into the rows as they are now.
        const rows = new Map<string, Record<string, unknown>>()
        for (const m of (await res.json()) as { key?: string; value?: Record<string, unknown>; headers: { operation?: string } }[]) {
          if (!m.key) continue
          if (m.headers.operation === 'delete') rows.delete(m.key)
          else rows.set(m.key, { ...rows.get(m.key), ...m.value })
        }
        return [...rows.values()]
      },
    }
  }

  async function newBoard(as: ReturnType<typeof browser>, name = 'Launch') {
    const id = crypto.randomUUID()
    const lanes = ['To do', 'Doing', 'Done'].map((n) => ({ id: crypto.randomUUID(), name: n }))
    assert.equal((await as.mutate('boards.create', { id, name, lanes })).status, 200)
    return { id, lanes: lanes.map((l) => l.id) }
  }

  test('the readiness route checks the database; the API is in the OpenAPI document', async () => {
    const res = await app.fetch(new Request('http://test/health/ready'))
    assert.deepEqual(await res.json(), { status: 'ok', checks: { 'data database': 'ok' } })
    const doc = (await (await app.fetch(new Request('http://test/openapi.json'))).json()) as { paths: Record<string, unknown> }
    assert.ok(doc.paths['/api/boards/{boardId}/invites'])
  })

  test('accounts: sign up, sign out, sign in; wrong passwords are limited', async () => {
    const ann = browser()
    assert.equal((await ann.call('/api/me')).status, 401)
    const id = await ann.signUp('Ann')
    assert.deepEqual(await (await ann.call('/api/me')).json(), { id, email: 'ann@example.com', name: 'Ann' })
    assert.equal((await ann.post('/api/signup', { name: 'Ann 2', email: 'ANN@example.com', password: 'something else' })).status, 409, 'emails are case-insensitive')

    assert.equal((await ann.post('/api/logout')).status, 204)
    assert.equal((await ann.call('/api/me')).status, 401)
    const [stored] = await sql`select count(*)::int as n from sessions`
    assert.equal(stored!.n, 0, 'signing out deletes the session')

    for (let i = 0; i < 5; i++) assert.equal((await ann.post('/api/login', { email: 'ann@example.com', password: 'wrong' })).status, 401)
    assert.equal((await ann.post('/api/login', { email: 'ann@example.com', password: 'correct horse' })).status, 429, 'locked after five failures')
    const other = browser()
    await other.signUp('Dan')
    await other.post('/api/logout')
    assert.equal((await other.post('/api/login', { email: 'dan@example.com', password: 'correct horse' })).status, 200, 'other accounts are not locked')
    assert.equal((await other.call('/api/me')).status, 200)

    // A burst of parallel guesses is counted too: at most five get to try a password.
    const burst = await Promise.all(Array.from({ length: 12 }, () => browser().post('/api/login', { email: 'dan@example.com', password: 'wrong' })))
    assert.deepEqual(burst.map((r) => r.status).sort(), [...Array(5).fill(401), ...Array(7).fill(429)])
  })

  test('a board, its lanes and cards reach its members only', async () => {
    const [bob, eve] = [browser(), browser()]
    await bob.signUp('Bob')
    await eve.signUp('Eve')
    const board = await newBoard(bob)
    const card = crypto.randomUUID()
    assert.equal((await bob.mutate('cards.add', { id: card, laneId: board.lanes[0], title: 'Write the post', position: 1 })).status, 200)
    assert.deepEqual((await bob.rows('lanes.mine')).map((l) => l.name).sort(), ['Doing', 'Done', 'To do'])
    assert.deepEqual((await bob.rows('cards.mine')).map((c) => c.title), ['Write the post'])
    assert.deepEqual((await bob.rows('members.mine')).map((m) => m.role), ['owner'])

    assert.deepEqual(await eve.rows('cards.mine'), [])
    assert.deepEqual(await eve.rows('boards.mine'), [])
    assert.equal((await eve.mutate('cards.update', { id: card, title: 'Mine now' })).status, 404)
    assert.equal((await eve.mutate('cards.add', { id: crypto.randomUUID(), laneId: board.lanes[0], title: 'Spam', position: 2 })).status, 404)
    assert.equal((await browser().call('/api/data/shape/cards.mine?offset=-1')).status, 401, 'signed out: no shape')

    assert.equal((await bob.mutate('cards.move', { id: card, laneId: board.lanes[1], position: 0.5 })).status, 200)
    assert.equal((await bob.mutate('cards.update', { id: card, assigneeId: (await eve.call('/api/me').then((r) => r.json()) as { id: string }).id })).status, 400, 'only members can be assigned')
    const [moved] = await bob.rows("cards.mine")
    assert.equal(moved!.lane_id, board.lanes[1])
  })

  test('an invite by mail adds whoever opens the link, and lets them see the board', async () => {
    const [cat, dan] = [browser(), browser()]
    await cat.signUp('Cat')
    const danId = await dan.signUp('Dina')
    const board = await newBoard(cat, 'Roadmap')

    const res = await cat.post(`/api/boards/${board.id}/invites`, { email: 'dina@example.com' })
    assert.equal(res.status, 201)
    assert.equal((await dan.post(`/api/boards/${board.id}/invites`, { email: 'x@example.com' })).status, 404, 'only members invite')
    await app.get(Queue).idle()
    const sent = mail.lastTo('dina@example.com')!
    assert.equal(sent.subject, 'Cat invited you to "Roadmap"')
    const link = /https:\/\/board\.example\/invite\/([\w-]{43})/.exec(sent.text!)![1]!
    assert.deepEqual((await cat.rows('invites.mine')).map((i) => i.email), ['dina@example.com'])
    assert.ok(!('token_hash' in (await cat.rows('invites.mine'))[0]!), 'the browser never gets the token hash')

    assert.deepEqual(await (await browser().call(`/api/invites/${link}`)).json(), { board: 'Roadmap', invitedBy: 'Cat', email: 'dina@example.com' })
    assert.equal((await browser().post(`/api/invites/${link}/accept`)).status, 401, 'sign in first')
    assert.deepEqual(await (await dan.post(`/api/invites/${link}/accept`)).json(), { boardId: board.id })
    assert.equal((await dan.post(`/api/invites/${link}/accept`)).status, 404, 'used up')

    assert.deepEqual((await dan.rows('boards.mine')).map((b) => b.name), ['Roadmap'])
    assert.deepEqual((await dan.rows('people')).map((p) => p.name).sort(), ['Cat', 'Dina'])
    assert.ok(!('password_hash' in (await dan.rows('people'))[0]!))
    assert.deepEqual(await cat.rows('invites.mine'), [])

    // Now Dina can be assigned, and the owner can remove her again.
    const card = crypto.randomUUID()
    await cat.mutate('cards.add', { id: card, laneId: board.lanes[0], title: 'Plan', position: 1 })
    assert.equal((await cat.mutate('cards.update', { id: card, assigneeId: danId })).status, 200)
    assert.equal((await dan.mutate('members.remove', { boardId: board.id, userId: (await cat.call('/api/me').then((r) => r.json()) as { id: string }).id })).status, 403)
    assert.equal((await cat.mutate('members.remove', { boardId: board.id, userId: danId })).status, 200)
    assert.deepEqual(await dan.rows('boards.mine'), [])
  })

  test('files: uploaded by members, downloaded by members, removed with their card', async () => {
    const [fay, gus] = [browser(), browser()]
    await fay.signUp('Fay')
    await gus.signUp('Gus')
    const board = await newBoard(fay)
    const card = crypto.randomUUID()
    await fay.mutate('cards.add', { id: card, laneId: board.lanes[0], title: 'Logo', position: 1 })

    const form = () => {
      const f = new FormData()
      f.set('file', new File(['<svg/>'], 'logo.svg', { type: 'image/svg+xml' }))
      return f
    }
    assert.equal((await gus.call(`/api/cards/${card}/attachments`, { method: 'POST', body: form() })).status, 404, 'not a member')
    const res = await fay.call(`/api/cards/${card}/attachments`, { method: 'POST', body: form() })
    assert.equal(res.status, 201)
    const { id } = (await res.json()) as { id: string }
    assert.deepEqual((await fay.rows('attachments.mine')).map((a) => [a.name, a.size]), [['logo.svg', 6]])

    const file = await fay.call(`/api/attachments/${id}`)
    assert.equal(await file.text(), '<svg/>')
    assert.match(file.headers.get('content-disposition') ?? '', /attachment; filename="logo.svg"/, 'an SVG is never shown inline')
    assert.equal((await gus.call(`/api/attachments/${id}`)).status, 404)

    // Deleting the card removes the row through the database and the file a minute later.
    assert.equal((await fay.mutate('cards.delete', { id: card })).status, 200)
    assert.deepEqual(await fay.rows('attachments.mine'), [])
    const job = queue.messages('files.delete').at(-1)!
    assert.deepEqual(job.payload, { ids: [id] })
    assert.ok(new Date(job.runAt).getTime() > Date.now() + 30_000, 'after the transaction has surely committed')
    assert.deepEqual(storage.keys(), [`files/${id}`])
  })

  test('the morning digest mails each assignee their due cards, in their language', async () => {
    const ru = browser()
    const res = await ru.call('/api/signup', { method: 'POST', headers: { 'accept-language': 'ru' }, body: JSON.stringify({ name: 'Ива', email: 'iva@example.com', password: 'correct horse' }) })
    const ivaId = ((await res.json()) as { id: string }).id
    const board = await newBoard(ru, 'Релиз')
    const today = new Date().toISOString().slice(0, 10)
    for (const [title, dueDate, done] of [['Тесты', today, false], ['Готово', today, true], ['Потом', '2999-01-01', false]] as const) {
      const id = crypto.randomUUID()
      await ru.mutate('cards.add', { id, laneId: board.lanes[0], title, position: 1 })
      assert.equal((await ru.mutate('cards.update', { id, assigneeId: ivaId, dueDate, done })).status, 200)
    }
    // Someone removed from a board gets nothing more from it, even with cards still assigned.
    const gone = browser()
    const goneId = await gone.signUp('Gone')
    await sql`insert into members (id, board_id, user_id) values (${`${board.id}:${goneId}`}, ${board.id}, ${goneId})`
    const kept = crypto.randomUUID()
    await ru.mutate('cards.add', { id: kept, laneId: board.lanes[0], title: 'Секрет', position: 2 })
    assert.equal((await ru.mutate('cards.update', { id: kept, assigneeId: goneId, dueDate: today })).status, 200)
    assert.equal((await ru.mutate('members.remove', { boardId: board.id, userId: goneId })).status, 200)

    const { Digest } = await import('../src/server/jobs.ts')
    await app.get(Queue).enqueue(Digest, undefined)
    await app.get(Queue).idle()
    assert.equal(mail.lastTo('gone@example.com'), undefined)
    // Who was mailed today is recorded in `digests`, so running the digest again doesn't send it twice.
    const before = mail.sent.length
    await app.get(Queue).enqueue(Digest, undefined)
    await app.get(Queue).idle()
    assert.equal(mail.sent.length, before)
    const sent = mail.lastTo('iva@example.com')!
    assert.equal(sent.subject, '1 карточка ждёт вас сегодня')
    assert.match(sent.text!, /- Тесты \(Релиз\), срок/)
    assert.doesNotMatch(sent.text!, /Готово|Потом/)
    assert.match(sent.text!, new RegExp(`https://board.example/b/${board.id}`))
  })

  test('the server refuses what the rules forbid', async () => {
    const [own, mem] = [browser(), browser()]
    await own.signUp('Owen')
    const memId = await mem.signUp('Mia')
    const board = await newBoard(own, 'Rules')
    await sql`insert into members (id, board_id, user_id) values (${`${board.id}:${memId}`}, ${board.id}, ${memId})`
    assert.equal((await mem.mutate('boards.rename', { id: board.id, name: 'Mine' })).status, 403, 'only the owner renames')
    assert.equal((await mem.mutate('boards.delete', { id: board.id })).status, 403, 'only the owner deletes')
    assert.equal((await mem.mutate('lanes.add', { id: crypto.randomUUID(), boardId: board.id, name: 'Later', position: 9 })).status, 200, 'members edit the board')

    // An expired invite is refused, and so is one that was cancelled.
    const res = await own.post(`/api/boards/${board.id}/invites`, { email: 'late@example.com' })
    const { id } = (await res.json()) as { id: string }
    await app.get(Queue).idle()
    const token = /invite\/([\w-]{43})/.exec(mail.lastTo('late@example.com')!.text!)![1]!
    await sql`update invites set expires_at = now() - interval '1 second' where id = ${id}`
    assert.equal((await browser().call(`/api/invites/${token}`)).status, 404)
    assert.equal((await mem.post(`/api/invites/${token}/accept`)).status, 404)
    await sql`update invites set expires_at = now() + interval '1 day' where id = ${id}`
    assert.equal((await own.mutate('invites.cancel', { id })).status, 200)
    assert.equal((await mem.post(`/api/invites/${token}/accept`)).status, 404)

    // Invites are limited per sender, counted per mail: cancelling one doesn't give it back.
    await sql`insert into limits (key, count, until) values (${`invites:${memId}`}, 19, now() + interval '1 day')`
    const last = await mem.post(`/api/boards/${board.id}/invites`, { email: 'twentieth@example.com' })
    assert.equal(last.status, 201)
    assert.equal((await mem.mutate('invites.cancel', { id: ((await last.json()) as { id: string }).id })).status, 200)
    assert.equal((await mem.post(`/api/boards/${board.id}/invites`, { email: 'one-more@example.com' })).status, 429)
  })

  test('deleting a board takes everything on it, for every member', async () => {
    const hal = browser()
    await hal.signUp('Hal')
    const board = await newBoard(hal)
    await hal.mutate('cards.add', { id: crypto.randomUUID(), laneId: board.lanes[0], title: 'Gone soon', position: 1 })
    assert.equal((await hal.mutate('members.remove', { boardId: board.id, userId: (await hal.call('/api/me').then((r) => r.json()) as { id: string }).id })).status, 409, 'the owner cannot leave')
    assert.equal((await hal.mutate('boards.delete', { id: board.id })).status, 200)
    assert.deepEqual(await hal.rows('cards.mine'), [])
    assert.deepEqual(await hal.rows('lanes.mine'), [])
    assert.deepEqual(await hal.rows('boards.mine'), [])
  })
})
