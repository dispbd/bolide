import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { defineShape, defineTable, t } from '@bolide/data'
import { bolideTransport, type SyncChange } from '../src/index.ts'

const todos = defineTable('todos', { id: t.uuid().primaryKey(), title: t.text() })
const all = defineShape('todos.all', todos)

const upToDate = { headers: { control: 'up-to-date' } }
const insert = (id: string, title: string) => ({ key: id, value: { id, title }, headers: { operation: 'insert' } })

describe('bolideTransport', () => {
  test('a 5xx for one shape in a live batch loads it again instead of dropping it', async () => {
    const loads: string[] = []
    let polls = 0
    const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input))
      if (init?.method !== 'POST') {
        loads.push(url.searchParams.get('offset')!)
        const messages = loads.length === 1 ? [upToDate] : [insert('a', 'After'), upToDate]
        return Response.json(messages, { headers: { 'electric-handle': 'h1', 'electric-offset': `0_${loads.length}` } })
      }
      // The first long-poll says the shape's source is down; later ones wait until they are aborted.
      if (++polls === 1) return Response.json([{ status: 503, headers: {}, error: 'starting' }])
      return new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
    }
    const transport = bolideTransport({ origin: 'http://app.test', fetch })
    const changes: SyncChange[] = []
    let offline = 0
    let errors = 0
    let ups = 0
    const stop = transport.subscribe(
      { url: '/api/data/shape/todos.all', shape: all, headers: () => ({}) },
      { changes: (c) => changes.push(...c), upToDate: () => void ups++, reset: () => {}, error: () => void errors++, offline: () => void offline++ },
    )
    const deadline = Date.now() + 2000
    while (ups < 2 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 5))
    stop()
    assert.equal(errors, 0, 'the shape is not failed')
    assert.equal(offline, 1)
    assert.deepEqual(loads, ['-1', '0_1'], 'loaded again from where it was')
    assert.deepEqual(changes.map((c) => c.row.title), ['After'])
  })

  test('a shape whose live requests keep failing backs off between loads', async () => {
    let loads = 0
    let polls = 0
    const fetch = async (_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method !== 'POST') {
        loads++
        return Response.json([upToDate], { headers: { 'electric-handle': 'h1', 'electric-offset': '0_1' } })
      }
      if (++polls <= 3) return Response.json([{ status: 503, headers: {}, error: 'overloaded' }])
      return new Promise<Response>((_, reject) => init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))
    }
    const transport = bolideTransport({ origin: 'http://app.test', fetch })
    const started = Date.now()
    const stop = transport.subscribe(
      { url: '/api/data/shape/todos.all', shape: all, headers: () => ({}) },
      { changes: () => {}, upToDate: () => {}, reset: () => {}, error: () => assert.fail('not failed') },
    )
    while (polls < 4 && Date.now() - started < 3000) await new Promise((r) => setTimeout(r, 5))
    stop()
    assert.equal(loads, 4)
    // Backoffs of at least 50, 100 and 200 ms: no tight loop of load, live, 503.
    assert.ok(Date.now() - started >= 340, `took ${Date.now() - started} ms`)
  })
})
