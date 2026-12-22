# @bolide/cache

A cache for Bolide apps: one `Cache` service, a memory driver for development and tests, and a Redis driver for caches shared between instances.

```ts
import { createApp, defineService } from '@bolide/core'
import { Cache, cacheModule } from '@bolide/cache'

const Rates = defineService({
  name: 'Rates',
  inject: { cache: Cache },
  factory: ({ cache }) => ({
    // Concurrent misses share one fetch; the result is kept for 10 minutes.
    get: (code: string) => cache.wrap(`rate:${code}`, () => fetchRate(code), { ttl: '10m' }),
  }),
})

const app = await createApp({ modules: [cacheModule({ prefix: 'shop', ttl: '5m' }), rates] })
```

`cacheModule()` is global: every module can inject `Cache` without importing it. Without it, injecting `Cache` fails at boot.

## API

- `get<T>(key)`, `set(key, value, { ttl })`, `delete(key)`.
- `wrap(key, load, { ttl })`: the cached value, or `load()`'s result, cached. Concurrent misses on one key run `load` once. Errors and `undefined` are not cached. If the driver fails (Redis down), `load` still answers and the failure is logged as a warning.
- `namespace(prefix)`: the same cache with `prefix:` before every key.
- `increment(key, { ttl })`: adds 1 to a count and returns it. The first call starts the count, which lives for `ttl` from then (a fixed window). Atomic in all three stores, so concurrent requests can't slip past a limit.
- TTLs are a `Duration`: milliseconds or `'250ms'`, `'30s'`, `'5m'`, `'1h'`, `'7d'`. A malformed one fails when the module is defined.

Values go through JSON, so what you get back is a copy; a `Date` comes back as its ISO string. `undefined` can't be stored (use `delete`).

## Drivers

| Driver | Use |
|---|---|
| `memoryStore({ maxEntries })` (default) | One instance, development, tests. LRU, 10 000 entries by default. |
| `redisStore(client)` | Several instances. Pass an ioredis client (or anything with `get`, `set(key, value, 'PX', ms)` and `del`; `incr` and `pexpire` for `increment`); the app owns and closes it. |
| `postgresStore(sql, { table })` | Several instances of an app that runs on Postgres alone. Takes a postgres.js client (anything with `unsafe`); creates its table (`bolide_cache`) on first use and deletes expired rows now and then. |

A driver built from config is a service:

```ts
const RedisStore = defineService({
  name: 'RedisStore',
  inject: { config: RedisConfig },
  factory: ({ config }) => redisStore(new Redis(config.url)),
})
cacheModule({ store: RedisStore, imports: [configModule] })
```

## Rate limits

`rateLimit({ name, limit, window, inject, key })` is a guard that answers 429 `rate_limited` once a key has made `limit` requests in `window`. `key` decides whom it counts (a user id, an address your proxy puts in a header); returning undefined lets a request through uncounted.

```ts
import { rateLimit } from '@bolide/cache'

const invites = rateLimit({ name: 'invites', limit: 20, window: '1d', inject: { session: CurrentSession }, key: (_ctx, { session }) => session.userId })
defineRoute({ method: 'POST', path: '/invites', use: [authenticated, invites], handler })
```

Guards run before the body is read. To limit by something in the body, such as the email of a sign-in, count in the handler: `if ((await cache.increment(`login:${email}`, { ttl: '15m' })) > 10) throw new HttpError(429, ...)`. Counts live in `Cache`, so give it a shared store when the app runs as several instances.

In tests, `override(CacheDriver, { useValue: memoryStore() })` swaps the driver, and `app.get(CacheDriver)` lets you look inside.
