// The browser side of @bolide/i18n: no @bolide/core, so it bundles small. Share the catalog file with the server.
import type { Catalog, I18n } from './catalog.ts'

export { createI18n, type ArgNames, type Catalog, type CatalogOptions, type I18n, type MessageArgs, type MessageKey, type Translation, type Translator } from './catalog.ts'

export interface BrowserLocaleOptions {
  /** Default `lang`, as on the server. */
  queryParam?: string
  /** Default `lang`, as on the server. */
  cookieName?: string
}

/**
 * The locale for this page, found the way the server finds a request's: `?lang=`, then the `lang` cookie, then the
 * browser's languages. Falls back to the default locale.
 */
export function browserLocale<C extends Catalog>(i18n: I18n<C>, options: BrowserLocaleOptions = {}): string {
  const g = globalThis as { location?: { search: string }; document?: { cookie: string }; navigator?: { languages?: readonly string[]; language?: string } }
  const fromQuery = g.location ? new URLSearchParams(g.location.search).get(options.queryParam ?? 'lang') : null
  const cookie = g.document?.cookie.split(';').map((c) => c.trim().split('=')).find(([k]) => k === (options.cookieName ?? 'lang'))?.[1]
  const languages = g.navigator?.languages?.length ? g.navigator.languages.join(',') : g.navigator?.language
  for (const tag of [fromQuery, cookie && safeDecode(cookie), languages]) {
    const found = tag ? i18n.match(tag) : undefined
    if (found) return found
  }
  return i18n.defaultLocale
}

/** Remembers a chosen locale in the `lang` cookie for a year, so the server answers in it too. */
export function rememberLocale(locale: string, options: BrowserLocaleOptions = {}): void {
  const doc = (globalThis as { document?: { cookie: string } }).document
  if (doc) doc.cookie = `${options.cookieName ?? 'lang'}=${encodeURIComponent(locale)}; Path=/; Max-Age=31536000; SameSite=Lax`
}

function safeDecode(v: string) {
  try {
    return decodeURIComponent(v)
  } catch {
    return ''
  }
}
