import { authModule, postgresSessionStore, Sessions } from '@bolide/auth'
import { cacheModule, postgresStore } from '@bolide/cache'
import { bind, createApp, defineModule, type AppOptions } from '@bolide/core'
import { dataModule, postgresSync, replicationSync, type SyncSource } from '@bolide/data/server'
import { consoleTransport, mailModule, type MailTransport } from '@bolide/mail'
import { SendMail } from '@bolide/mail/queue'
import { memoryQueue, queueModule, type QueueDriver } from '@bolide/queue'
import { memoryStorage, storageModule, type StorageDriver } from '@bolide/storage'
import type { Sql } from 'postgres'
import { deleteAttachment, deleteBoard, deleteCard, deleteLane, mutators, shapes, tables } from './shared/schema.ts'
import { logIn, logOut, me, signUp, UserId, Users } from './server/accounts.ts'
import { Db, Settings } from './server/db.ts'
import { serverMutators } from './server/deletes.ts'
import { DeleteFiles, download, upload } from './server/files.ts'
import { i18nModule } from './server/i18n.ts'
import { acceptInvite, invite, showInvite } from './server/invites.ts'
import { Digest, schedules } from './server/jobs.ts'

export interface BoardOptions {
  /** A postgres.js client. */
  sql: Sql
  /**
   * The database URL, for logical replication (`replicationSync`). Without it, or when Postgres doesn't have
   * `wal_level=logical`, shapes come from a trigger and a change log (`postgresSync`), which suits development.
   */
  url?: string
  /** The replication slot; each running instance needs its own. Default `bolide_<database>`. */
  slot?: string
  /** Where shapes come from, instead of picking `replicationSync` or `postgresSync` at boot (e.g. `shapeline()`). */
  sync?: SyncSource
  /** Where mail goes. Default: the log. */
  mail?: MailTransport
  mailFrom?: string
  /** Where uploads go. Default: memory. */
  storage?: StorageDriver
  /** Where jobs wait. Default: memory. */
  queue?: QueueDriver
}

/** Builds the app; src/server.ts picks the production drivers, tests pass their own. */
export function buildApp(o: BoardOptions, options: Partial<AppOptions> = {}) {
  // The database, settings and users, for every module and for the jobs.
  const CoreModule = defineModule({ name: 'core', global: true, providers: [bind(Db, { useValue: o.sql }), Settings, Users, UserId], exports: [Db, Settings, Users, UserId] })
  const replaced = new Set<unknown>([deleteBoard, deleteLane, deleteCard, deleteAttachment])

  return createApp({
    modules: [
      CoreModule,
      // Sessions and the sign-in and invite limits live in Postgres, so they survive restarts and every instance
      // shares them. Both tables are created at boot or on first use.
      authModule({ store: postgresSessionStore(o.sql, { table: 'sessions' }) }),
      cacheModule({ store: postgresStore(o.sql) }),
      storageModule({ driver: o.storage ?? memoryStorage() }),
      mailModule({ transport: o.mail ?? consoleTransport(), from: o.mailFrom ?? 'Board <noreply@board.example>' }),
      queueModule({ jobs: [SendMail, DeleteFiles, Digest], schedules, driver: o.queue ?? memoryQueue() }),
      i18nModule,
      defineModule({ name: 'api', routes: [signUp, logIn, logOut, me, invite, showInvite, acceptInvite, upload, download] }),
      dataModule({
        sql: o.sql,
        tables,
        mutators: [...mutators.filter((m) => !replaced.has(m)), ...serverMutators],
        shapes,
        sync: o.sync ?? pickSync(o.sql, o.url, o.slot),
        userId: UserId,
      }),
    ],
    // Sessions: the cookie, and refusing writes from other sites.
    use: [Sessions],
    health: true,
    openapi: { info: { title: 'Board', version: '1.0.0' } },
    ...options,
  })
}

/** Logical replication when Postgres has it, else the trigger-based source; decided at boot. */
function pickSync(sql: Sql, url: string | undefined, slot: string | undefined): SyncSource {
  let source: SyncSource | undefined
  return {
    subqueries: true,
    async start(tables) {
      const [{ wal_level }] = (await sql.unsafe('show wal_level')) as unknown as [{ wal_level: string }]
      source = url && wal_level === 'logical' ? replicationSync(sql, { url, slot }) : postgresSync(sql)
      await source.start?.(tables)
    },
    fetchShape: (request) => source!.fetchShape(request),
    close: async () => source?.close?.(),
  }
}
