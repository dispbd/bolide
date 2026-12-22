import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { browserLocale, createI18n, rememberLocale } from '../src/browser.ts'

const messages = { hello: 'Hello, {name}!', items: '{count, plural, one {# item} other {# items}}' } as const
const { i18n, missing } = createI18n({ defaultLocale: 'en', messages, translations: { ru: { hello: 'Привет, {name}!' } } })

describe('i18n in the browser', () => {
  test('the same catalog and rules as on the server', () => {
    assert.equal(i18n.in('ru').t('hello', { name: 'Аня' }), 'Привет, Аня!')
    assert.equal(i18n.in('ru').t('items', { count: 2 }), '2 items', 'falls back to the default message')
    assert.deepEqual(missing, { ru: ['items'] })
    assert.throws(() => createI18n({ defaultLocale: 'en', messages: { a: "{x" } }), /expected "," or "}"/)
  })

  test('finds the locale like the server: query, cookie, then the browser languages', () => {
    const g = globalThis as Record<string, unknown>
    const saved = { location: g.location, document: g.document, navigator: Object.getOwnPropertyDescriptor(globalThis, 'navigator') }
    const page = (search: string, cookie: string, languages: string[]) => {
      g.location = { search }
      g.document = { cookie }
      Object.defineProperty(globalThis, 'navigator', { value: { languages }, configurable: true })
    }
    try {
      page('', '', ['ru-RU', 'en'])
      assert.equal(browserLocale(i18n), 'ru')
      page('?lang=en', 'lang=ru', ['ru'])
      assert.equal(browserLocale(i18n), 'en')
      page('', 'theme=dark; lang=ru', ['en'])
      assert.equal(browserLocale(i18n), 'ru')
      page('', '', ['de'])
      assert.equal(browserLocale(i18n), 'en')
      rememberLocale('ru')
      assert.match((g.document as { cookie: string }).cookie, /^lang=ru; Path=\/; Max-Age=31536000; SameSite=Lax$/)
    } finally {
      g.location = saved.location
      g.document = saved.document
      if (saved.navigator) Object.defineProperty(globalThis, 'navigator', saved.navigator)
    }
  })
})
