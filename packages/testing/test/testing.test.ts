import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createApp, createLogger, defineModule, defineRoute } from '@bolide/core'
import { testClient, waitFor } from '../src/index.ts'

const quiet = createLogger({ write: () => {} })

describe('testClient', () => {
  test('keeps cookies, drops cleared ones, and sends Origin on unsafe requests', async () => {
    const seen: (string | null)[] = []
    const routes = defineModule({
      name: 'r',
      routes: [
        defineRoute({ method: 'POST', path: '/in', handler: ({ request }) => (seen.push(request.headers.get('origin')), new Response('ok', { headers: [['set-cookie', 'sid=abc; Path=/; HttpOnly'], ['set-cookie', 'theme=dark']] })) }),
        defineRoute({ method: 'GET', path: '/echo', handler: ({ request }) => ({ cookie: request.headers.get('cookie'), origin: request.headers.get('origin') }) }),
        defineRoute({ method: 'POST', path: '/out', handler: () => new Response(null, { status: 204, headers: { 'set-cookie': 'sid=; Path=/; Max-Age=0' } }) }),
        defineRoute({ method: 'POST', path: '/json', handler: async ({ request }) => ({ got: await request.json(), type: request.headers.get('content-type') }) }),
      ],
    })
    const app = await createApp({ modules: [routes], logger: quiet })
    const c = testClient(app, { headers: { 'accept-language': 'ru' } })
    await c.post('/in')
    assert.deepEqual(seen, ['http://app.test'])
    assert.deepEqual(await (await c.get('/echo')).json(), { cookie: 'sid=abc; theme=dark', origin: null })
    await c.post('/out')
    assert.deepEqual([...c.cookies.keys()], ['theme'])
    c.setCookie('sid=xyz; lang=ru')
    assert.equal(c.cookies.get('sid'), 'xyz')
    assert.deepEqual(await (await c.post('/json', { a: 1 })).json(), { got: { a: 1 }, type: 'application/json' })
    await app.close()
  })
})

describe('waitFor', () => {
  test('waits for a truthy value, or says what it waited for', async () => {
    let n = 0
    assert.equal(await waitFor(() => (++n >= 3 ? 'done' : undefined), { interval: 1 }), 'done')
    await assert.rejects(waitFor(() => false, { timeout: 20, message: 'the welcome mail' }), /the welcome mail did not hold within 20 ms/)
    await assert.rejects(
      waitFor(
        () => {
          throw new Error('not yet')
        },
        { timeout: 20 },
      ),
      /last error: not yet/,
    )
  })
})
