import { BolideError, defineModule, defineRoute, defineService, defineValue, HttpError, Log, type AnyService, type Deps, type Logger, type Module, type Resolved, type Service } from '@bolide/core'
import type { StandardSchemaV1 } from '@standard-schema/spec'
import { checkInput, MutatorError, type AnyMutator, type MutatorContext, type Transaction } from '../mutator.ts'
import type { AnyShapeDefinition } from '../shape.ts'
import type { AnyTable } from '../table.ts'
import type { SqlClient } from './migrate.ts'
import { postgresTx } from './pg-tx.ts'
import { shapeColumns, whereSql, type SyncSource } from './shapes.ts'

/** A mutator whose server run is replaced by one with injected services (mail, payments, secrets). */
export interface ServerMutator<M extends AnyMutator = AnyMutator, D extends Deps = Deps> {
  readonly kind: 'server-mutator'
  readonly mutator: M
  readonly inject: D
  run(ctx: ServerMutatorContext<StandardSchemaV1.InferOutput<M['input']>>, deps: Resolved<D>): Promise<void> | void
}

/**
 * Gives a shared mutator a server-only body with injected services. The browser keeps running the shared one
 * optimistically; this file stays on the server, so its imports never reach the bundle.
 *
 * ```ts
 * export const placeOrderOnServer = onServer(placeOrder, {
 *   inject: { payments: Payments },
 *   async run({ tx, input, userId }, { payments }) { ... },
 * })
 * ```
 */
export function onServer<M extends AnyMutator, D extends Deps = {}>(
  mutator: M,
  options: { inject?: D; run: (ctx: ServerMutatorContext<StandardSchemaV1.InferOutput<M['input']>>, deps: Resolved<D>) => Promise<void> | void },
): ServerMutator<M, D> {
  return Object.freeze({ kind: 'server-mutator', mutator, inject: options.inject ?? ({} as D), run: options.run })
}

/** What an `onServer` body gets: the mutator's context, always with the transaction. */
export type ServerMutatorContext<I> = MutatorContext<I> & { side: 'server'; transaction: Transaction }

export interface DataModuleOptions {
  /** A postgres.js client (or anything with `unsafe` and `begin`). A token works too, to share the app's client. */
  sql: SqlClient | Service<SqlClient, any>
  tables: readonly AnyTable[]
  mutators: readonly (AnyMutator | ServerMutator)[]
  /**
   * A request-scoped service that gives the signed-in user's id, or undefined. Mutators get it as `userId`.
   * Without it, every mutation runs with `userId: undefined`.
   */
  userId?: Service<string | undefined, any>
  /** Shapes the browser may sync. Each is served at `GET {prefix}/shape/{name}` with its read rule applied. */
  shapes?: readonly AnyShapeDefinition[]
  /** Where shapes come from: `electric({ url })`. Needed when there are shapes. */
  sync?: SyncSource
  /** Where the routes live. Default `/api/data`: `POST /api/data/mutate`. */
  prefix?: string
}

const status: Record<MutatorError['code'], number> = { invalid_input: 400, forbidden: 403, not_found: 404, conflict: 409 }
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface MutationRequest {
  /** A uuid the browser picks; sending it again doesn't apply the change twice. */
  id: string
  name: string
  input?: unknown
}

const mutationRequest: StandardSchemaV1<MutationRequest> = {
  '~standard': {
    version: 1,
    vendor: 'bolide',
    validate: (v) => {
      const o = v as Partial<MutationRequest> | null
      if (typeof o !== 'object' || o === null || Array.isArray(o)) return { issues: [{ message: 'expected { id, name, input }' }] }
      const issues: StandardSchemaV1.Issue[] = []
      if (typeof o.id !== 'string' || !uuid.test(o.id)) issues.push({ message: 'expected a uuid', path: ['id'] })
      if (typeof o.name !== 'string') issues.push({ message: 'expected a mutator name', path: ['name'] })
      return issues.length ? { issues } : { value: { id: o.id!, name: o.name!, input: o.input } }
    },
  },
}

/** `POST {prefix}/live`: shape requests to wait on together. `query` is a shape request's query string. */
export interface LiveRequest {
  shapes: { name: string; query: string }[]
}

/** One shape's answer in a live response, or null when another shape answered first and this one had nothing. */
export interface LiveAnswer {
  status: number
  /** The Electric protocol headers (`electric-handle`, `electric-offset`, `electric-cursor`...). */
  headers: Record<string, string>
  messages?: unknown[]
  error?: string
}

const MAX_LIVE = 100
const liveRequest: StandardSchemaV1<LiveRequest> = {
  '~standard': {
    version: 1,
    vendor: 'bolide',
    validate: (v) => {
      const list = (v as { shapes?: unknown } | null)?.shapes
      if (!Array.isArray(list) || list.length === 0 || list.length > MAX_LIVE) return { issues: [{ message: `expected { shapes: [{ name, query }] } with 1 to ${MAX_LIVE} shapes`, path: ['shapes'] }] }
      for (const [i, e] of list.entries())
        if (typeof e?.name !== 'string' || typeof e?.query !== 'string') return { issues: [{ message: 'expected { name, query }', path: ['shapes', i] }] }
      return { value: { shapes: list.map((e: { name: string; query: string }) => ({ name: e.name, query: e.query })) } }
    },
  },
}

const isUpToDate = (m: unknown) => (m as { headers?: { control?: unknown } } | null)?.headers?.control === 'up-to-date'
const liveHeaders = (h: Headers) => {
  const out: Record<string, string> = {}
  h.forEach((v, k) => {
    if (k.startsWith('electric-') || k === 'bolide-refetch') out[k] = v
  })
  return out
}

const NoUser = defineService({ name: 'no user', factory: (): string | undefined => undefined })

/**
 * The server half of the data layer: `POST {prefix}/mutate` runs a mutator in a Postgres transaction and
 * answers `{ txid }`, which the browser waits for on the sync stream before it drops its optimistic copy.
 */
export function dataModule(options: DataModuleOptions): Module {
  const tables = new Set(options.tables)
  const byTableName = new Map<string, AnyTable>()
  for (const t of options.tables) {
    if (byTableName.has(t.name)) throw new BolideError(`dataModule: two tables are named "${t.name}".`)
    byTableName.set(t.name, t)
  }
  const entries = new Map<string, { mutator: AnyMutator; server?: ServerMutator }>()
  for (const m of options.mutators) {
    const mutator = m.kind === 'server-mutator' ? m.mutator : m
    if (entries.has(mutator.name)) throw new BolideError(`dataModule: two mutators are named "${mutator.name}". Pass either the mutator or its onServer() version, once.`)
    entries.set(mutator.name, m.kind === 'server-mutator' ? { mutator, server: m } : { mutator })
  }
  const shapes = new Map<string, AnyShapeDefinition>()
  for (const sh of options.shapes ?? []) {
    if (shapes.has(sh.name)) throw new BolideError(`dataModule: two shapes are named "${sh.name}".`)
    if (!tables.has(sh.table)) throw new BolideError(`dataModule: shape "${sh.name}" reads table "${sh.table.name}", which is not in dataModule({ tables }).`)
    shapes.set(sh.name, sh)
  }
  if (shapes.size && !options.sync) throw new BolideError('dataModule: shapes need a sync source. Pass sync: replicationSync(sql, { url }), postgresSync(sql) or electric({ url }).')
  // Try each rule with and without a user, to learn the other tables it reads before the first request.
  const syncTables = new Set([...shapes.values()].map((sh) => sh.table.name))
  // A rule with params is learned at its first request instead.
  for (const sh of shapes.values())
    for (const userId of sh.params ? [] : [undefined, '00000000-0000-4000-8000-000000000000']) {
      let deps: { table: string }[] = []
      try {
        const where = sh.where({ userId, params: undefined })
        if (where !== false) deps = whereSql(sh.table, where).deps ?? []
      } catch {
        continue // the request will report it
      }
      if (deps.length && !options.sync?.subqueries)
        throw new BolideError(`dataModule: shape "${sh.name}" reads ${deps[0]!.table} through query(), which this sync source doesn't follow. Use replicationSync(), postgresSync() or shapeline().`)
      for (const d of deps) syncTables.add(d.table)
    }
  const prefix = (options.prefix ?? '/api/data').replace(/\/$/, '')
  if (!prefix.startsWith('/')) throw new BolideError(`dataModule prefix must start with "/", got "${options.prefix}".`)

  const given = (options.sql as { kind?: unknown }).kind === 'service'
  const sqlToken: Service<SqlClient, any> = given ? (options.sql as Service<SqlClient, any>) : defineValue('data sql', options.sql as SqlClient)
  // One service per server mutator gathers its deps, so the container checks them at boot.
  const serverDeps: Record<string, AnyService> = {}
  for (const [name, e] of entries) if (e.server) serverDeps[name] = defineService({ name: `mutator "${name}"`, inject: e.server.inject, factory: (d) => d })
  const allDeps = defineService({ name: 'data mutators', inject: serverDeps, factory: (d) => d as Record<string, Record<string, unknown>> })

  const Setup = defineService({
    name: 'data database',
    inject: { sql: sqlToken },
    factory: ({ sql }) => sql,
    // Idempotency records: one row per applied mutation id, with its txid.
    onInit: async (sql) => {
      await sql.unsafe(`create table if not exists bolide_mutations (id uuid primary key, name text not null, txid text, created_at timestamptz not null default now())`)
    },
    // For the app's readiness route (`health` in createApp).
    healthCheck: async (sql) => void (await sql.unsafe('select 1')),
  })

  // The sync source starts with the app, so a database that can't serve shapes fails at boot.
  const sync = options.sync
  const Sync = defineService({
    name: 'data sync',
    factory: () => sync,
    onInit: async () => {
      if (shapes.size) await sync?.start?.([...syncTables])
    },
    onDestroy: async () => {
      if (shapes.size) await sync?.close?.()
    },
  })

  const mutate = defineRoute({
    method: 'POST',
    path: `${prefix}/mutate`,
    body: mutationRequest,
    inject: { sql: Setup, userId: options.userId ?? NoUser, deps: allDeps, log: Log },
    handler: async ({ body }, { sql, userId, deps, log }) => {
      const entry = entries.get(body.name)
      if (!entry) throw new HttpError(404, `no mutator "${body.name}"`, undefined, 'unknown_mutator')
      try {
        const input = await checkInput(entry.mutator, body.input)
        const effects: (() => unknown)[] = []
        const txid = await sql.begin(async (tx) => {
          // A repeat of an applied mutation waits here for the first one to commit, then gets its txid.
          const fresh = await tx.unsafe(`insert into bolide_mutations (id, name) values ($1, $2) on conflict (id) do nothing returning id`, [body.id, body.name])
          if (!fresh.length) {
            const [done] = await tx.unsafe(`select name, txid from bolide_mutations where id = $1`, [body.id])
            if (done?.name !== body.name) throw new MutatorError('conflict', `mutation id ${body.id} was already used by "${String(done?.name)}".`)
            return String(done.txid)
          }
          const transaction = { afterCommit: (fn: () => unknown) => void effects.push(fn), sql: tx }
          const ctx = { tx: postgresTx(tx, tables), input, side: 'server' as const, userId, transaction }
          if (entry.server) await entry.server.run(ctx, deps[body.name] as never)
          else await entry.mutator.run(ctx)
          const [{ txid }] = (await tx.unsafe(`select pg_current_xact_id()::xid::text as txid`)) as [{ txid: string }]
          await tx.unsafe(`update bolide_mutations set txid = $2 where id = $1`, [body.id, txid])
          return txid
        })
        for (const fn of effects) {
          try {
            await fn()
          } catch (e) {
            log.error('afterCommit failed', { mutator: body.name, err: e })
          }
        }
        return { txid }
      } catch (e) {
        if (e instanceof MutatorError) {
          log.debug('mutation rejected', { mutator: body.name, code: e.code, message: e.message })
          throw new HttpError(status[e.code], e.message, undefined, e.code)
        }
        throw e
      }
    },
  })

  const warned = new Set<string>()
  /** Answers one shape request: the shape's rule for this user, then the sync source. Errors are HttpErrors. */
  async function serveShape(name: string, query: URLSearchParams, signal: AbortSignal, userId: string | undefined, log: Logger, sync: SyncSource) {
    const sh = shapes.get(name)
    if (!sh) throw new HttpError(404, `no shape "${name}"`, undefined, 'unknown_shape')
    const args = query.get('args')
    let shapeParams: unknown
    if (sh.params) {
      let value: unknown
      try {
        value = JSON.parse(args ?? 'null')
      } catch {
        throw new HttpError(400, `shape "${sh.name}": args must be JSON`, undefined, 'invalid_params')
      }
      const checked = await sh.params['~standard'].validate(value)
      if (checked.issues) throw new HttpError(400, `shape "${sh.name}": ${checked.issues.map((i) => i.message).join('; ')}`, undefined, 'invalid_params')
      shapeParams = checked.value
    } else if (args !== null) throw new HttpError(400, `shape "${sh.name}" takes no params`, undefined, 'invalid_params')
    let where = sh.where({ userId, params: shapeParams })
    // `{ ownerId: userId }` with no user: refuse like `false` (a 500 would make the browser retry), and tell the developer once.
    const missing = where === false ? undefined : Object.keys(where).find((k) => (where as Record<string, unknown>)[k] === undefined)
    if (missing !== undefined) {
      if (!warned.has(sh.name)) log.warn(`shape "${sh.name}": its rule gave ${missing}: undefined, so the request was refused. Return false for no rows.`)
      warned.add(sh.name)
      where = false
    }
    if (where === false) throw new HttpError(userId === undefined ? 401 : 403, `shape "${sh.name}" is not readable here`)
    const compiled = whereSql(sh.table, where)
    if (compiled.deps?.length && !sync.subqueries)
      throw new Error(`shape "${sh.name}" reads ${compiled.deps[0]!.table} through query(), which this sync source doesn't follow. Use replicationSync(), postgresSync() or shapeline().`)
    const res = await sync.fetchShape({ table: sh.table.name, columns: shapeColumns(sh), where: compiled, protocol: query, signal })
    // Each must-refetch makes the browser load the whole shape again: worth seeing when tuning rules.
    if (res.status === 409) log.debug('shape must refetch', { shape: sh.name, userId, reason: res.headers.get('bolide-refetch') ?? 'source' })
    return res
  }

  const shape = defineRoute({
    method: 'GET',
    path: `${prefix}/shape/:name`,
    inject: { userId: options.userId ?? NoUser, log: Log, sync: Sync },
    handler: ({ request, params }, { userId, log, sync }) => serveShape(params.name, new URL(request.url).searchParams, request.signal, userId, log, sync!),
  })

  /**
   * Waits for changes on several shapes in one request. A browser allows a site six HTTP/1.1 connections, so one
   * live long-poll per shape would leave none for mutations once a page syncs six shapes. Each entry is a shape
   * request as `GET shape/:name` takes it (`live=true`, its handle and offset); the answer comes as soon as one of
   * them has something, with what each of them has by then.
   */
  const live = defineRoute({
    method: 'POST',
    path: `${prefix}/live`,
    body: liveRequest,
    inject: { userId: options.userId ?? NoUser, log: Log, sync: Sync },
    handler: async ({ body, request }, { userId, log, sync }) => {
      const first = new AbortController()
      const stop = () => first.abort()
      request.signal.addEventListener('abort', stop)
      try {
        const answers = await Promise.all(
          body.shapes.map(async ({ name, query }): Promise<LiveAnswer | undefined> => {
            try {
              const q = new URLSearchParams(query)
              // The answers are read here as JSON, so a shape can't ask for an event stream through this route.
              q.delete('live_sse')
              q.delete('experimental_live_sse')
              const res = await serveShape(name, q, first.signal, userId, log, sync!)
              const messages = res.ok || res.status === 409 ? ((await res.json()) as unknown[]) : undefined
              // The first shape with news ends the wait for all; one that is merely still up to date doesn't.
              if (res.status !== 200 || (messages && messages.some((m) => !isUpToDate(m)))) stop()
              return { status: res.status, headers: liveHeaders(res.headers), ...(messages ? { messages } : { error: await res.text() }) }
            } catch (e) {
              stop()
              if (e instanceof HttpError) return { status: e.status, headers: {}, error: e.message }
              if (first.signal.aborted && (e as Error)?.name === 'AbortError') return undefined
              throw e
            }
          }),
        )
        return Response.json(answers.map((a) => a ?? null), { headers: { 'cache-control': 'no-store' } })
      } finally {
        request.signal.removeEventListener('abort', stop)
      }
    },
  })

  const providers: AnyService[] = [Setup, Sync, allDeps, ...Object.values(serverDeps), ...(given ? [] : [sqlToken]), ...(options.userId ? [] : [NoUser])]
  return defineModule({ name: 'data', providers, routes: shapes.size ? [mutate, shape, live] : [mutate] })
}
