import { after, before, describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createServer as createNetServer, type AddressInfo } from 'node:net'
import { cp, readFile, rm, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import type { InlineConfig, ViteDevServer } from 'vite'

// Vite 8 itself needs Node 20.19 or 22.12 (it doesn't even load on older ones); the rest of Bolide runs on 20.6.
const [major, minor] = process.versions.node.split('.').map(Number) as [number, number]
const viteRuns = major > 22 || (major === 22 && minor >= 12) || (major === 20 && minor >= 19)
const { createBuilder, createServer } = viteRuns ? await import('vite') : ({} as typeof import('vite'))
const { bolide } = viteRuns ? await import('../src/index.ts') : ({} as typeof import('../src/index.ts'))

// A copy of the fixture next to it, so packages resolve from the repo's node_modules.
const dir = fileURLToPath(new URL(`./.tmp-${process.pid}/`, import.meta.url))
const config = (): InlineConfig => ({
  root: dir,
  configFile: false,
  logLevel: 'silent',
  plugins: [bolide()],
  // The repo's packages are TypeScript sources under the bolide-source condition.
  environments: { ssr: { resolve: { conditions: ['bolide-source', 'node', 'import'], externalConditions: ['bolide-source'] } } },
  server: { port: 0, strictPort: false, hmr: false },
})

/** The health routes and the OpenAPI document aren't routes, but they are the app's, whatever the client accepts. */
async function appAnswersItsOtherPaths(base: string) {
  const html = { headers: { accept: 'text/html,*/*' } }
  for (const path of ['/health', '/health/ready']) {
    const res = await fetch(`${base}${path}`, html)
    assert.equal(res.status, 200, path)
    assert.equal((await res.json()).status, 'ok', path)
  }
  assert.equal((await (await fetch(`${base}/openapi.json`, html)).json()).openapi, '3.1.0')
}

describe('@bolide/vite', { skip: !viteRuns && `Vite needs Node ^20.19 || >=22.12, this is ${process.versions.node}` }, () => {
  before(() => cp(fileURLToPath(new URL('./fixture/', import.meta.url)), dir, { recursive: true }))
  after(() => rm(dir, { recursive: true, force: true }))

  describe('dev server', () => {
    let server: ViteDevServer
    let base: string
    before(async () => {
      server = await createServer(config())
      await server.listen()
      base = server.resolvedUrls!.local[0]!.replace(/\/$/, '')
    })
    after(() => server?.close())

    test('the app answers its routes, and Vite serves the page and the browser code', async () => {
      assert.equal(await (await fetch(`${base}/api/hello`)).text(), 'hello')
      assert.deepEqual(await (await fetch(`${base}/api/items/7`)).json(), { id: '7' })
      const page = await (await fetch(`${base}/`)).text()
      assert.match(page, /<title>Fixture<\/title>/)
      assert.match(page, /@vite\/client/, 'Vite transformed the page')
      const code = await (await fetch(`${base}/src/main.ts`)).text()
      assert.match(code, /fetch\("\/api\/hello"\)/, 'TypeScript compiled by Vite')
      assert.match(await (await fetch(`${base}/api/nope`)).text(), /<title>Fixture/, 'not a route: Vite answers, with its page')
      await appAnswersItsOtherPaths(base)
    })

    test('a change to server code makes the app again', async () => {
      const file = `${dir}src/message.ts`
      const before = await readFile(file, 'utf8')
      await writeFile(file, `export const message = 'changed'\n`)
      try {
        let text = ''
        for (let i = 0; i < 100 && text !== 'changed'; i++) {
          await new Promise((r) => setTimeout(r, 50))
          text = await (await fetch(`${base}/api/hello`)).text()
        }
        assert.equal(text, 'changed')
      } finally {
        await writeFile(file, before)
      }
    })
  })

  test('vite build makes a server that serves the app and the browser build', { timeout: 120_000 }, async () => {
    const builder = await createBuilder(config())
    await builder.buildApp()
    const html = await readFile(`${dir}dist/client/index.html`, 'utf8')
    const script = /src="(\/assets\/[^"]+\.js)"/.exec(html)?.[1]
    assert.ok(script, 'the page points at a hashed bundle')

    const port = await new Promise<number>((resolve) => {
      const s = createNetServer().listen(0, () => {
        const { port } = s.address() as AddressInfo
        s.close(() => resolve(port))
      })
    })
    const child = spawn(process.execPath, ['--conditions=bolide-source', '--import', 'tsx', `${dir}dist/server/index.js`], {
      env: { ...process.env, PORT: String(port) },
      stdio: 'inherit',
    })
    try {
      let up = false
      for (let i = 0; i < 100 && !up; i++) {
        await new Promise((r) => setTimeout(r, 100))
        up = await fetch(`http://localhost:${port}/api/hello`).then((r) => r.ok, () => false)
      }
      assert.ok(up, 'the built server started')
      const url = `http://localhost:${port}`
      assert.equal(await (await fetch(`${url}/api/hello`)).text(), 'hello')
      const page = await fetch(`${url}/`)
      assert.match(await page.text(), /<title>Fixture<\/title>/)
      assert.equal(page.headers.get('cache-control'), 'no-cache')
      const asset = await fetch(`${url}${script}`)
      assert.equal(asset.status, 200)
      assert.match(asset.headers.get('cache-control') ?? '', /immutable/)
      const deep = await fetch(`${url}/lists/42`, { headers: { accept: 'text/html' } })
      assert.match(await deep.text(), /<title>Fixture<\/title>/, 'a client-side route gets the page')
      assert.equal((await fetch(`${url}/api/nope`)).status, 404)
      await appAnswersItsOtherPaths(url)
      assert.equal((await fetch(`${url}/../package.json`)).status, 404)
    } finally {
      child.kill('SIGTERM')
    }
  })
})
