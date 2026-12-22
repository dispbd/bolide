import { BolideError, CurrentRequest, defineModule, defineService, Log, type Service } from '@bolide/core'
import { createI18n, type Catalog, type CatalogOptions, type I18n, type Translator } from './catalog.ts'

export type { ArgNames, Catalog, CatalogOptions, I18n, MessageArgs, MessageKey, Translation, Translator } from './catalog.ts'

export type Detector = 'query' | 'cookie' | 'header'

export interface I18nOptions<C extends Catalog> extends CatalogOptions<C> {
  /** Where the request's locale comes from, in order. Default: query `?lang=`, cookie `lang`, then Accept-Language. */
  detect?: readonly Detector[]
  queryParam?: string
  cookieName?: string
}

/**
 * Defines the app's messages and returns a module plus two typed tokens:
 * `I18n` (singleton) and `T` (request-scoped, in the request's locale).
 *
 * ```ts
 * export const { i18nModule, T } = defineI18n({
 *   defaultLocale: 'en',
 *   messages: { hello: 'Hello, {name}!', cart: { items: '{count, plural, one {# item} other {# items}}' } },
 *   translations: { ru: { hello: 'Привет, {name}!' } },
 * })
 * // in a route that injects { t: T }:  t.t('cart.items', { count: 3 })
 * ```
 */
export function defineI18n<const C extends Catalog>(options: I18nOptions<C>) {
  let made: ReturnType<typeof createI18n<C>>
  try {
    made = createI18n(options)
  } catch (e) {
    throw new BolideError(`defineI18n: ${(e as Error).message}`)
  }
  const { i18n, missing } = made
  const { defaultLocale, match } = i18n
  const translator = (locale: string): Translator<C> => i18n.in(locale)
  const detect = options.detect ?? ['query', 'cookie', 'header']
  const queryParam = options.queryParam ?? 'lang'
  const cookieName = options.cookieName ?? 'lang'

  const I18nToken: Service<I18n<C>, {}> = defineService({ name: 'I18n', factory: () => i18n })
  const CurrentLocale = defineService({
    name: 'CurrentLocale',
    scope: 'request',
    inject: { request: CurrentRequest },
    factory: ({ request }): string => {
      for (const d of detect) {
        let found: string | undefined
        if (d === 'query') {
          const q = new URL(request.url).searchParams.get(queryParam)
          found = q ? match(q) : undefined
        } else if (d === 'cookie') {
          const c = /(?:^|;\s*)([^=;]+)=([^;]*)/g
          for (const m of (request.headers.get('cookie') ?? '').matchAll(c)) if (m[1]!.trim() === cookieName) found = match(safeDecode(m[2]!))
        } else {
          const h = request.headers.get('accept-language')
          found = h ? match(h) : undefined
        }
        if (found) return found
      }
      return defaultLocale
    },
  })
  const T = defineService({
    name: 'T',
    scope: 'request',
    inject: { locale: CurrentLocale },
    factory: ({ locale }): Translator<C> => translator(locale),
  })
  // Untranslated messages are reported once at boot, through the app's logger.
  const report = defineService({
    name: 'I18nMissing',
    inject: { log: Log },
    factory: ({ log }) => {
      for (const [locale, keys] of Object.entries(missing)) log.warn(`i18n: ${locale} is missing ${keys.length} message(s), the ${defaultLocale} ones are used`, { locale, keys })
    },
  })
  return {
    i18nModule: defineModule({ name: 'i18n', global: true, providers: [I18nToken, CurrentLocale, T, report], exports: [I18nToken, CurrentLocale, T] }),
    I18n: I18nToken,
    CurrentLocale,
    T,
    /** The singleton, usable outside the container (scripts, tests). */
    i18n,
    /** Untranslated keys per locale. */
    missing,
  }
}

// A malformed cookie (`lang=%E0`) is ignored, not a 500.
function safeDecode(v: string) {
  try {
    return decodeURIComponent(v)
  } catch {
    return ''
  }
}
