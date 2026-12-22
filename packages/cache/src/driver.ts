import { defineService } from '@bolide/core'
import { memoryStore } from './memory.ts'

/**
 * Where a cache keeps its entries. Values arrive already encoded as strings,
 * so a driver only stores and expires them.
 */
export interface CacheDriver {
  get(key: string): Promise<string | undefined>
  /** `ttl` in milliseconds; undefined means no expiry. */
  set(key: string, value: string, ttl?: number): Promise<void>
  delete(key: string): Promise<void>
  /**
   * Adds 1 to the count under `key` and returns it. The first increment starts the count with `ttl` (ms);
   * later ones keep that expiry, so a count covers a fixed window. Needed by `cache.increment` and `rateLimit`.
   */
  increment?(key: string, ttl: number): Promise<number>
}

/** The driver `Cache` uses: a memory store unless `cacheModule({ store })` picks another. */
export const CacheDriver = defineService<CacheDriver>({ name: 'CacheDriver', factory: () => memoryStore() })
