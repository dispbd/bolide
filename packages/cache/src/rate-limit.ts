import { BolideError, defineGuard, HttpError, toMs, type Deps, type Duration, type Guard, type MiddlewareContext, type Resolved } from '@bolide/core'
import { Cache } from './cache.ts'

export interface RateLimitOptions<D extends Deps> {
  /** Names the limit in its keys and errors: `'login'`, `'invites'`. */
  name: string
  /** Requests allowed per `window` for one key. */
  limit: number
  window: Duration
  /** Services `key` needs, such as the session. */
  inject?: D
  /**
   * Whom the limit counts: a user id, an address from a header your proxy sets. Return undefined to let the
   * request through uncounted (no user yet, say).
   */
  key: (ctx: MiddlewareContext, deps: Resolved<D>) => string | undefined | Promise<string | undefined>
}

/**
 * A guard that answers 429 `rate_limited` once a key has made `limit` requests in a `window`. Counts live in
 * `Cache`, so give it a shared store (Redis or Postgres) when the app runs as several instances.
 *
 * ```ts
 * const invites = rateLimit({ name: 'invites', limit: 20, window: '1d', inject: { session: CurrentSession }, key: (_c, { session }) => session.userId })
 * defineRoute({ method: 'POST', path: '/invites', use: [authenticated, invites], ... })
 * ```
 */
export function rateLimit<D extends Deps = {}>(options: RateLimitOptions<D>): Guard<D & { cache: typeof Cache }> {
  const { name, limit } = options
  if (!/^[\w.-]+$/.test(name)) throw new BolideError(`rateLimit name must be a word like "login", got "${name}".`)
  if (!Number.isInteger(limit) || limit < 1) throw new BolideError(`rateLimit "${name}": limit must be a positive integer, got ${limit}.`)
  const window = toMs(options.window, `rateLimit "${name}" window`)
  return defineGuard({
    name: `rateLimit(${name})`,
    inject: { ...(options.inject ?? ({} as D)), cache: Cache },
    check: async (ctx, deps) => {
      const key = await options.key(ctx, deps as Resolved<D>)
      if (key === undefined) return true
      const count = await (deps as { cache: Cache }).cache.increment(`ratelimit:${name}:${key}`, { ttl: window })
      if (count > limit) throw new HttpError(429, `too many requests (${name}); try again later`, undefined, 'rate_limited')
      return true
    },
  }) as never
}
