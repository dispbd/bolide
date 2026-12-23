import type { ColumnDef } from '../columns.ts'
import { isQuery, type AnyShape, type Where } from '../shape.ts'
import type { AnyTable } from '../table.ts'

type Def = ColumnDef & { sqlName: string }
const q = (id: string) => `"${id.replaceAll('"', '""')}"`

export interface WhereSql {
  /** SQL with `$1`, `$2`... placeholders, or `''` for every row. */
  sql: string
  params: string[]
  /**
   * The other tables a `query(...)` reads, each with its own conditions. A change to one of their rows that
   * matches may change which rows the shape has, so sync sources make its clients load it again.
   */
  deps?: { table: string; where: WhereSql }[]
}

const ops = { ne: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' } as const

// Electric takes params as text; the column type decides how Postgres reads them.
const text = (v: unknown) => String(v)

/**
 * Builds the SQL for a shape's where object. Column names come from the table, never from the request,
 * and every value is a parameter.
 */
export function whereSql(table: AnyTable, where: Where<AnyTable>): WhereSql {
  const params: string[] = []
  const deps: NonNullable<WhereSql['deps']> = []
  const sql = build(table, where, params, deps, '', 0)
  return deps.length ? { sql, params, deps } : { sql, params }
}

function build(table: AnyTable, where: Where<AnyTable>, params: string[], deps: NonNullable<WhereSql['deps']>, alias: string, depth: number): string {
  const parts: string[] = []
  const param = (def: Def, v: unknown) => {
    if (v === undefined) throw new TypeError(`where on ${table.name}: a value is undefined; leave the key out instead.`)
    params.push(text(v))
    return `$${params.length}`
  }
  for (const [key, cond] of Object.entries(where)) {
    // Fail closed: `{ ownerId: userId }` with no user must not mean "every row".
    if (cond === undefined) throw new TypeError(`where on ${table.name}.${key} is undefined. Return false from the rule to give no rows, or leave the key out on purpose.`)
    const def = Object.hasOwn(table.columns, key) ? (table.columns[key] as Def) : undefined
    if (!def) throw new TypeError(`where on ${table.name}: no column "${key}".`)
    // Sync engines filter on scalar columns; JSON filters belong in a column of their own.
    if (def.kind === 'json') throw new TypeError(`where on ${table.name}.${key}: json columns can't be filtered on.`)
    const col = alias + q(def.sqlName)
    if (cond === null) parts.push(`${col} is null`)
    else if (typeof cond === 'object') {
      const entries = Object.entries(cond as Record<string, unknown>)
      if (entries.length !== 1) throw new TypeError(`where on ${table.name}.${key}: use one of in, ne, gt, gte, lt, lte per column.`)
      const [op, v] = entries[0]!
      if (op === 'in' && isQuery(v)) {
        if (depth >= 3) throw new TypeError(`where on ${table.name}.${key}: query() nests at most 3 deep.`)
        const sub = `_q${depth + 1}`
        const subDef = v.table.columns[v.column] as Def
        const inner = build(v.table, v.where, params, [], `${sub}.`, depth + 1)
        parts.push(`${col} in (select ${sub}.${q(subDef.sqlName)} from ${q(v.table.name)} ${sub}${inner ? ` where ${inner}` : ''})`)
        // Standalone, with its own parameters: sources run it on the other table's changed rows.
        const own = whereSql(v.table, v.where)
        deps.push({ table: v.table.name, where: { sql: own.sql, params: own.params } }, ...(own.deps ?? []))
      } else if (op === 'in') {
        const list = v as unknown[]
        if (!Array.isArray(list)) throw new TypeError(`where on ${table.name}.${key}: "in" takes an array or a query().`)
        parts.push(list.length ? `${col} in (${list.map((x) => param(def, x)).join(', ')})` : 'false')
      } else if (op === 'ne' && v === null) parts.push(`${col} is not null`)
      else if (op in ops) parts.push(`${col} ${ops[op as keyof typeof ops]} ${param(def, v)}`)
      else throw new TypeError(`where on ${table.name}.${key}: unknown operator "${op}".`)
    } else parts.push(`${col} = ${param(def, cond)}`)
  }
  return parts.join(' and ')
}

/** Where shapes come from. Electric is the production source; tests can pass their own. */
export interface SyncSource {
  /** Answers a shape request: `table`, `columns` and `where` are already decided by the server. */
  fetchShape(request: { table: string; columns: string[]; where: WhereSql; protocol: URLSearchParams; signal: AbortSignal }): Promise<Response>
  /** Called at boot with the tables of every shape, so a setup mistake fails there and not at the first request. */
  start?(tables: string[]): Promise<void>
  /** Whether it follows rules that read other tables (`query(...)`); `dataModule` refuses such shapes at boot otherwise. */
  readonly subqueries?: boolean
  /** Called on shutdown. */
  close?(): Promise<void>
}

// The Electric client's protocol params; anything else from the browser is dropped.
const PROTOCOL = ['offset', 'handle', 'live', 'cursor', 'live_sse', 'log', 'replica', 'experimental_live_sse']

export interface ElectricOptions {
  /** Electric's base URL, e.g. `http://localhost:3000`. */
  url: string
  /** The Postgres schema of the tables, when it isn't `public` (Electric doesn't follow the app's search_path). */
  schema?: string
  /** Electric Cloud's source id and secret, sent as query params; keep them on the server. */
  sourceId?: string
  secret?: string
  /** Swappable for tests. */
  fetch?: typeof fetch
}

/** Shapes from an Electric sync service, proxied through the app so read rules always apply. */
export function electric(options: ElectricOptions): SyncSource {
  return shapeProxy(options, false)
}

export interface ShapelineOptions {
  /** shapeline's base URL, e.g. `http://localhost:3100`. */
  url: string
  /** The Postgres schema of the tables, when it isn't `public`. */
  schema?: string
  /** shapeline's `SECRET`, sent as `Authorization: Bearer`; keep it on the server. */
  secret?: string
  /** Swappable for tests. */
  fetch?: typeof fetch
}

/**
 * Shapes from [shapeline](https://github.com/dispbd/shapeline), a sync service in Rust that speaks Electric's
 * protocol from Postgres logical replication, and also follows rules that read other tables (`query()`): it is
 * told which rows of those tables the rule reads, and sends the rows a change to them moves in or out of the shape.
 * Proxied through the app like `electric()`.
 */
export function shapeline(options: ShapelineOptions): SyncSource {
  return { ...shapeProxy({ url: options.url, schema: options.schema, fetch: options.fetch }, true, options.secret), subqueries: true }
}

function shapeProxy(options: ElectricOptions, deps: boolean, bearer?: string): SyncSource {
  const doFetch = options.fetch ?? fetch
  const name = (table: string) => (options.schema ? `${q(options.schema)}.${q(table)}` : table)
  return {
    async fetchShape({ table, columns, where, protocol, signal }) {
      // Electric wouldn't notice when the other table changes, so the shape would silently go stale.
      if (!deps && where.deps?.length) throw new Error(`electric(): the rule for ${table} reads other tables with query(), which Electric doesn't follow. Use shapeline(), replicationSync() or postgresSync().`)
      const url = new URL('/v1/shape', options.url)
      for (const p of PROTOCOL) {
        const v = protocol.get(p)
        if (v !== null) url.searchParams.set(p, v)
      }
      url.searchParams.set('table', name(table))
      url.searchParams.set('columns', columns.map(q).join(','))
      if (where.sql) {
        url.searchParams.set('where', where.sql)
        where.params.forEach((v, i) => url.searchParams.set(`params[${i + 1}]`, v))
      }
      // The subquery inside `where` names its table without the schema; shapeline looks an unqualified table up in the
      // shape table's schema first (docs/protocol.md, "Extension: deps"), and `deps` names it in full.
      if (deps && where.deps?.length) url.searchParams.set('deps', JSON.stringify(where.deps.map((d) => ({ table: name(d.table), where: d.where.sql, params: d.where.params }))))
      if (options.sourceId) url.searchParams.set('source_id', options.sourceId)
      if (options.secret) url.searchParams.set('secret', options.secret)
      // A header rather than a query param, so the secret stays out of access logs.
      const res = await doFetch(url, { signal, ...(bearer ? { headers: { authorization: `Bearer ${bearer}` } } : {}) })
      const headers = new Headers(res.headers)
      // fetch already decoded the body.
      headers.delete('content-encoding')
      headers.delete('content-length')
      // Rows depend on who asks, so no shared cache may keep them.
      const cc = headers.get('cache-control')
      if (cc) headers.set('cache-control', cc.replace(/\bpublic\b/, 'private'))
      headers.append('vary', 'cookie, authorization')
      return new Response(res.body, { status: res.status, headers })
    },
  }
}

/** The SQL names Electric is asked for. */
export function shapeColumns(shape: AnyShape): string[] {
  return (shape.columns as string[]).map((k) => (shape.table.columns[k] as Def).sqlName)
}
