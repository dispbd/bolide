import { defineConfig, defineService } from '@bolide/core'
import type { Sql } from 'postgres'
import * as v from 'valibot'

/** The app's postgres.js client. `buildApp` provides the value, so tests can pass their own. */
export const Db = defineService<Sql>({
  name: 'Db',
  factory: () => {
    throw new Error('Db is provided by buildApp')
  },
})

/** Settings from the environment, checked at boot. */
export const Settings = defineConfig({
  name: 'Settings',
  schema: v.object({
    /** Where people open the app, for links in mail. */
    appUrl: v.optional(v.pipe(v.string(), v.url()), 'http://localhost:3000'),
    mailFrom: v.optional(v.string(), 'Board <noreply@board.example>'),
  }),
  load: (env) => ({ appUrl: env.APP_URL || undefined, mailFrom: env.MAIL_FROM || undefined }),
})
