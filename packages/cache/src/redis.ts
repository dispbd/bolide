import { BolideError } from '@bolide/core'
import type { CacheDriver } from './driver.ts'

/** The part of an ioredis client the store uses. Any client with the same methods works. */
export interface RedisLike {
  get(key: string): Promise<string | null>
  set(key: string, value: string, ...args: ['PX', number] | []): Promise<unknown>
  del(key: string): Promise<unknown>
  /** For `increment` (rate limits). */
  incr?(key: string): Promise<number>
  pexpire?(key: string, ms: number): Promise<unknown>
}

/**
 * A store on Redis, for caches shared by several instances. Pass your own client
 * (`new Redis(url)` from ioredis); the app owns it and closes it.
 */
export function redisStore(client: RedisLike): CacheDriver {
  return {
    async get(key) {
      return (await client.get(key)) ?? undefined
    },
    async set(key, value, ttl) {
      // Redis rejects PX 0; an entry that expires now is simply not stored.
      if (ttl !== undefined && ttl < 1) return void (await client.del(key))
      await (ttl === undefined ? client.set(key, value) : client.set(key, value, 'PX', Math.ceil(ttl)))
    },
    async delete(key) {
      await client.del(key)
    },
    async increment(key, ttl) {
      if (!client.incr || !client.pexpire) throw new BolideError('redisStore: increment needs a client with incr and pexpire (ioredis has both).')
      const count = await client.incr(key)
      // The first increment starts the window. (Should the process die between the two calls, the key would have
      // no expiry; the limit then holds until someone deletes it, which fails safe.)
      if (count === 1) await client.pexpire(key, Math.max(1, Math.ceil(ttl)))
      return count
    },
  }
}
