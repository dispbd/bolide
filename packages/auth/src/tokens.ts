import { createHash, randomBytes } from 'node:crypto'
import { BolideError, defineService, toMs, type Duration } from '@bolide/core'
import { SessionStore } from './store.ts'

/**
 * Tokens for links sent by mail: "confirm your address", "reset your password". A token names a subject (a user id,
 * an address) for one purpose, lives for a while, and works once. The store keeps a hash of it, never the token.
 */
export interface OneTimeTokens {
  /** A new 256-bit token for `subject`, to put in a link. */
  issue(purpose: string, subject: string, options: { ttl: Duration }): Promise<string>
  /** The subject of a live token, which is used up; undefined for an unknown, expired or used one. */
  consume(purpose: string, token: string): Promise<string | undefined>
}

const purposeName = /^[\w.-]+$/
const key = (purpose: string, token: string) => `token:${purpose}:${createHash('sha256').update(token).digest('base64url')}`

export const OneTimeTokens = defineService({
  name: 'OneTimeTokens',
  inject: { store: SessionStore },
  factory: ({ store }): OneTimeTokens => ({
    async issue(purpose, subject, options) {
      if (!purposeName.test(purpose)) throw new BolideError(`token purpose must be a word like "reset-password", got "${purpose}".`)
      const token = randomBytes(32).toString('base64url')
      await store.set(key(purpose, token), subject, toMs(options.ttl, 'token ttl'))
      return token
    },
    async consume(purpose, token) {
      if (!purposeName.test(purpose) || !/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined
      const k = key(purpose, token)
      const subject = await store.get(k)
      if (subject === undefined) return undefined
      await store.delete(k)
      return subject
    },
  }),
})
