import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { BolideError, createApp, createLogger, defineMiddleware, defineModule, defineRoute, defineService, type LogRecord } from '../src/index.ts'

const get = (app: { fetch(r: Request): Promise<Response> }, path: string) => app.fetch(new Request(`http://test${path}`))

function setup() {
  const state = { db: true, slow: false }
  const Db = defineService({
    name: 'Db',
    factory: () => state,
    healthCheck: async (s) => {
      if (s.slow) await new Promise((r) => setTimeout(r, 200))
      if (!s.db) throw new Error('connection refused at 10.0.0.5')
    },
  })
  const Cache = defineService({ name: 'Cache', factory: () => ({}), healthCheck: () => {} })
  const logs: LogRecord[] = []
  const guard = defineMiddleware({ name: 'deny all', handle: () => new Response('no', { status: 401 }) })
  return { state, Db, Cache, logs, guard, logger: createLogger({ level: 'info', write: (r) => void logs.push(r) }) }
}

describe('health', () => {
  test('liveness answers while the app serves; readiness runs the checks and says which failed, not why', async () => {
    const { state, Db, Cache, logs, logger } = setup()
    const app = await createApp({ modules: [defineModule({ name: 'm', providers: [Db, Cache] })], health: { timeout: 50 }, logger })
    try {
      assert.deepEqual(await (await get(app, '/health')).json(), { status: 'ok' })
      const ok = await get(app, '/health/ready')
      assert.equal(ok.status, 200)
      assert.equal(ok.headers.get('cache-control'), 'no-store')
      assert.deepEqual(await ok.json(), { status: 'ok', checks: { Db: 'ok', Cache: 'ok' } })

      state.db = false
      for (let i = 0; i < 3; i++) {
        const down = await get(app, '/health/ready')
        assert.equal(down.status, 503)
        const text = await down.text()
        assert.deepEqual(JSON.parse(text), { status: 'unavailable', checks: { Db: 'failed', Cache: 'ok' } })
        assert.doesNotMatch(text, /10\.0\.0\.5/, 'the reason stays in the log')
      }
      assert.equal(logs.filter((l) => /health check failed: Db/.test(l.msg)).length, 1, 'logged once, not on every probe')
      assert.equal((await get(app, '/health')).status, 200, 'a failing dependency does not make the process dead')

      state.db = true
      state.slow = true
      assert.equal((await get(app, '/health/ready')).status, 503, 'a check slower than the timeout fails')
      state.slow = false
      assert.equal((await get(app, '/health/ready')).status, 200)
      assert.ok(logs.some((l) => /health check passes again: Db/.test(l.msg)))
    } finally {
      await app.close()
    }
    assert.equal((await get(app, '/health/ready')).status, 503, 'a closed app is not ready')
  })

  test('health routes skip middleware and the access log; without the option they are not there', async () => {
    const { Db, guard, logs, logger } = setup()
    const app = await createApp({ modules: [defineModule({ name: 'm', providers: [Db] })], health: true, use: [guard], logger })
    assert.equal((await get(app, '/health/ready')).status, 200)
    assert.equal((await get(app, '/other')).status, 401)
    assert.equal(logs.filter((l) => /\/health/.test(l.msg)).length, 0)
    assert.ok(logs.some((l) => /\/other/.test(l.msg)), 'other requests are logged')
    await app.close()
    const plain = await createApp({ modules: [defineModule({ name: 'm', providers: [Db] })], accessLog: false })
    assert.equal((await get(plain, '/health')).status, 404)
    await plain.close()
  })

  test('an overridden service is not checked; a route on a health path fails at boot', async () => {
    const { state, Db, logger } = setup()
    state.db = false
    const app = await createApp({ modules: [defineModule({ name: 'm', providers: [Db] })], health: { path: '/healthz' }, overrides: [{ provide: Db, useValue: state }], logger })
    assert.deepEqual(await (await get(app, '/healthz/ready')).json(), { status: 'ok', checks: {} })
    await app.close()
    const route = defineRoute({ method: 'GET', path: '/health/ready', handler: () => 'mine' })
    await assert.rejects(createApp({ modules: [defineModule({ name: 'm', routes: [route] })], health: true, logger }), (e) => e instanceof BolideError && /health route "\/health\/ready" is also a route in module "m"/.test(e.message))
    await assert.rejects(createApp({ modules: [], health: { path: 'health' }, logger }), /must start with "\/"/)
  })

  test('otherPaths lists the health and OpenAPI paths that are served, for tools that sit in front of the app', async () => {
    const { logger } = setup()
    const info = { title: 't', version: '1' }
    const custom = await createApp({ modules: [], health: { path: '/healthz' }, openapi: { info, path: '/docs.json' }, logger })
    assert.deepEqual(custom.otherPaths, ['/docs.json', '/healthz', '/healthz/ready'])
    await custom.close()
    const defaults = await createApp({ modules: [], health: true, openapi: { info }, logger })
    assert.deepEqual(defaults.otherPaths, ['/openapi.json', '/health', '/health/ready'])
    await defaults.close()
    const none = await createApp({ modules: [], logger })
    assert.deepEqual(none.otherPaths, [])
    await none.close()
  })
})
