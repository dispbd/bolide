import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { after, before, describe, test } from 'node:test'
import { mkdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright'
import postgres from 'postgres'

// The built app (`vite build` in examples/board) in a real browser: two people on one board, live sync, offline
// changes. Needs Postgres (DATABASE_URL) and Playwright's Chromium. Each run gets its own database.
const url = process.env.DATABASE_URL
const root = fileURLToPath(new URL('..', import.meta.url))

describe('board in a browser', { skip: !url && 'set DATABASE_URL to run against Postgres' }, () => {
  const database = `board_e2e_${process.pid}`
  const admin = postgres(url!, { onnotice: () => {}, max: 1 })
  let server: ChildProcess
  let log = ''
  let origin: string
  let browser: Browser

  before(async () => {
    await admin.unsafe(`create database ${database}`)
    const port = await freePort()
    origin = `http://localhost:${port}`
    const dbUrl = new URL(url!)
    dbUrl.pathname = `/${database}`
    server = spawn(process.execPath, ['dist/server/index.js'], {
      cwd: root,
      env: { ...process.env, NODE_ENV: 'production', MIGRATE: 'true', PORT: String(port), DATABASE_URL: dbUrl.href, APP_URL: origin, UPLOAD_DIR: `/tmp/${database}` },
      stdio: ['ignore', 'pipe', 'pipe'],
    })
    server.stdout!.on('data', (d) => (log += d))
    server.stderr!.on('data', (d) => (log += d))
    await until(async () => (await fetch(`${origin}/health/ready`).catch(() => undefined))?.ok === true, 20_000, () => `the server didn't start:\n${log}`)
    browser = await chromium.launch()
  })

  // On a failure, each open page's screenshot and the server's log go to e2e/results (CI keeps them).
  const pages = new Map<string, Page>()
  const it = (name: string, fn: () => Promise<void>) =>
    test(name, async () => {
      try {
        await fn()
      } catch (e) {
        const dir = fileURLToPath(new URL('results/', import.meta.url))
        await mkdir(dir, { recursive: true })
        const slug = name.replace(/\W+/g, '-').slice(0, 40)
        for (const [who, page] of pages) await page.screenshot({ path: `${dir}${slug}-${who}.png`, fullPage: true }).catch(() => {})
        await writeFile(`${dir}server.log`, log)
        throw e
      }
    })
  after(async () => {
    await browser?.close()
    if (server && server.exitCode === null) {
      server.kill()
      await new Promise((resolve) => server.once('exit', resolve))
    }
    await admin.unsafe(`drop database if exists ${database} with (force)`)
    await admin.end()
  })

  async function person(name: string, path = '/') {
    const context = await browser.newContext({ baseURL: origin })
    const page = await context.newPage()
    page.on('pageerror', (e) => console.error(`${name}'s page:`, e))
    pages.set(name, page)
    await page.goto(path)
    return { context, page }
  }

  async function signUp(page: Page, name: string, email?: string) {
    if (await page.getByLabel('Your name').count() === 0) await page.getByRole('button', { name: 'Create one' }).click()
    await page.getByLabel('Your name').fill(name)
    if (email) await page.getByLabel('Email').fill(email)
    await page.getByLabel('Password').fill('correct horse')
    await page.getByRole('button', { name: 'Create account' }).click()
  }

  const lane = (page: Page, name: string) => page.locator('.lane').filter({ has: page.locator(`input[aria-label="Lane name"][value="${name}"]`) })
  const cardsIn = (page: Page, name: string) => lane(page, name).locator('li.card')

  let ann: { context: BrowserContext; page: Page }
  let bob: { context: BrowserContext; page: Page }

  it('a new account makes a board, adds a card and drags it to another lane', async () => {
    ann = await person('Ann')
    await signUp(ann.page, 'Ann', 'ann@example.com')
    await ann.page.getByLabel('New board').fill('Launch')
    await ann.page.getByLabel('New board').press('Enter')
    await ann.page.getByLabel('New card in To do').fill('Write the post')
    await ann.page.getByLabel('New card in To do').press('Enter')
    await ann.page.getByLabel('New card in To do').fill('Pick a date')
    await ann.page.getByLabel('New card in To do').press('Enter')
    await expectTexts(cardsIn(ann.page, 'To do'), ['Write the post', 'Pick a date'])

    await cardsIn(ann.page, 'To do').filter({ hasText: 'Write the post' }).dragTo(lane(ann.page, 'Doing'))
    await expectTexts(cardsIn(ann.page, 'Doing'), ['Write the post'])
    await expectTexts(cardsIn(ann.page, 'To do'), ['Pick a date'])

    // Everything was confirmed by the server: a reload shows the same board.
    await ann.page.reload()
    await expectTexts(cardsIn(ann.page, 'Doing'), ['Write the post'])
  })

  it('an invite by mail brings someone else onto the board', async () => {
    await ann.page.getByRole('button', { name: 'Members' }).click()
    await ann.page.getByLabel('Invite by email').fill('bob@example.com')
    await ann.page.getByRole('button', { name: 'Send an invite' }).click()
    await ann.page.getByText('Sent to bob@example.com').waitFor()
    // Mail goes to the server's log without a mail service; the link is in it.
    let link = ''
    await until(() => !!(link = /\/invite\/[\w-]{43}/.exec(log)?.[0] ?? ''), 10_000, () => `no invite in the log:\n${log}`)

    bob = await person('Bob', link)
    await bob.page.getByText('Ann invited you to Launch').waitFor()
    await signUp(bob.page, 'Bob')
    await expectTexts(cardsIn(bob.page, 'Doing'), ['Write the post'])
  })

  it("one person's change shows for the other at once", async () => {
    await bob.page.getByLabel('New card in Done').fill('Book the room')
    await bob.page.getByLabel('New card in Done').press('Enter')
    await expectTexts(cardsIn(ann.page, 'Done'), ['Book the room'])

    await cardsIn(ann.page, 'To do').filter({ hasText: 'Pick a date' }).dragTo(cardsIn(ann.page, 'Done').first())
    await expectTexts(cardsIn(bob.page, 'Done'), ['Pick a date', 'Book the room'])
  })

  it('changes made offline go out when the connection is back', async () => {
    await bob.context.setOffline(true)
    await bob.page.getByText(/^Offline/).waitFor()
    await bob.page.getByLabel('New card in To do').fill('Written on a train')
    await bob.page.getByLabel('New card in To do').press('Enter')
    await expectTexts(cardsIn(bob.page, 'To do'), ['Written on a train'])
    await ann.page.waitForTimeout(500)
    assert.equal(await cardsIn(ann.page, 'To do').count(), 0, 'not sent while offline')

    await bob.context.setOffline(false)
    await expectTexts(cardsIn(ann.page, 'To do'), ['Written on a train'])
  })
})

/** Waits until `locator`'s elements have these texts, in order. */
async function expectTexts(locator: ReturnType<Page['locator']>, texts: string[], ms = 10_000) {
  let last: string[] = []
  await until(
    async () => {
      last = (await locator.allInnerTexts()).map((t) => t.split('\n')[0]!.trim())
      return JSON.stringify(last) === JSON.stringify(texts)
    },
    ms,
    () => `expected ${JSON.stringify(texts)}, got ${JSON.stringify(last)}`,
  )
}

/** Polls `check`; a page that reloads (signing in does) throws meanwhile, which counts as not yet. */
async function until(check: () => boolean | Promise<boolean>, ms: number, why: () => string) {
  const end = Date.now() + ms
  while (!(await Promise.resolve().then(check).catch(() => false))) {
    if (Date.now() > end) throw new Error(why())
    await new Promise((r) => setTimeout(r, 100))
  }
}

function freePort() {
  return new Promise<number>((resolve, reject) => {
    const s = createServer().listen(0, () => {
      const { port } = s.address() as { port: number }
      s.close(() => resolve(port))
    })
    s.on('error', reject)
  })
}
