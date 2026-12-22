import type { AnyTable } from '../table.ts'
import type { SqlClient } from './migrate.ts'
import type { SyncSource, WhereSql } from './shapes.ts'
import { hash, PAGE, project, q, shapeHandle, shapeMessage as message, snapshotEnd, upToDate, waiter as wait } from './sync-protocol.ts'

const CHANNEL = 'bolide_changes'

/**
 * SQL that records every change to `tables` in `bolide_changes` and notifies listeners: what `postgresSync()` reads.
 * Writers to these tables take a shared lock for the rest of their transaction, so change ids follow commit order;
 * that serialises writes, which is fine for development and tests and is why production uses Electric.
 */
export function devSyncSql(tables: readonly (AnyTable | string)[]): string {
  const triggers = tables.map((t) => {
    const name = q(typeof t === 'string' ? t : t.name)
    return `drop trigger if exists bolide_changes on ${name};
create trigger bolide_changes after insert or update or delete on ${name} for each row execute function bolide_record_change();`
  })
  return `create table if not exists bolide_changes (
  id bigserial primary key,
  table_name text not null,
  new jsonb,
  old jsonb,
  txid text not null,
  at timestamptz not null default now()
);
create index if not exists bolide_changes_table on bolide_changes (table_name, id);
create or replace function bolide_record_change() returns trigger language plpgsql as $$
begin
  perform pg_advisory_xact_lock(hashtext('bolide_changes'));
  insert into bolide_changes (table_name, new, old, txid) values (
    tg_table_name,
    case when tg_op <> 'DELETE' then to_jsonb(new) end,
    case when tg_op <> 'INSERT' then to_jsonb(old) end,
    pg_current_xact_id()::xid::text
  );
  perform pg_notify('${CHANNEL}', tg_table_name);
  return null;
end $$;
${triggers.join('\n')}
`
}

/** A postgres.js client: `listen` is used to wake long-polls when a change is recorded. */
export interface ListeningSqlClient extends SqlClient {
  listen(channel: string, onNotify: (payload: string) => void): PromiseLike<unknown>
}

export interface PostgresSyncOptions {
  /** How long a live request waits for a change before it answers "still up to date". Default 20s. */
  longPoll?: number
  /** Recorded changes older than this are deleted; clients further behind start over. Default 1 day, in ms. */
  keep?: number
  /** Install the change log and a table's trigger the first time one of its shapes is asked for. Default true. */
  install?: boolean
}

type ChangeRow = { id: string; txid: string; new: Record<string, unknown> | null; old: Record<string, unknown> | null; new_in: boolean; old_in: boolean }

/**
 * A sync source for development and tests that needs only Postgres: it speaks Electric's shape protocol from
 * the `bolide_changes` log that `devSyncSql()` sets up, so the browser uses `electricTransport()` either way.
 */
export function postgresSync(sql: ListeningSqlClient, options: PostgresSyncOptions = {}): SyncSource {
  const longPoll = options.longPoll ?? 20_000
  const keep = options.keep ?? 86_400_000
  const waiters = new Map<string, Set<() => void>>()
  let listening: PromiseLike<unknown> | undefined
  const listen = () =>
    (listening ??= sql.listen(CHANNEL, (table) => {
      for (const wake of waiters.get(table) ?? []) wake()
    }))
  let lastPrune = 0
  const installed = new Map<string, Promise<unknown>>()
  // Concurrent first requests for a table share one install. Installs for different tables take turns: each
  // replaces the shared trigger function, and two transactions doing that at once fail with "tuple concurrently
  // updated" (a page's first shapes all ask at the same moment).
  const install = (table: string) => {
    if (options.install === false) return
    let p = installed.get(table)
    if (!p) {
      p = Promise.resolve(
        sql.begin(async (tx) => {
          await tx.unsafe(`select pg_advisory_xact_lock(hashtext('bolide_changes_install'))`)
          return tx.unsafe(devSyncSql([table]))
        }),
      ).catch((e: unknown) => {
        installed.delete(table)
        throw e
      })
      installed.set(table, p)
    }
    return p
  }

  async function changesAfter(table: string, where: WhereSql, offset: number): Promise<ChangeRow[]> {
    const cond = where.sql || 'true'
    const n = where.params.length
    const matches = (col: string) => `(c.${col} is not null and exists (select 1 from jsonb_populate_record(null::${q(table)}, c.${col}) where ${cond}))`
    return (await sql.unsafe(
      `select c.id::text as id, c.txid, c.new, c.old, ${matches('new')} as new_in, ${matches('old')} as old_in
       from bolide_changes c where c.table_name = $${n + 1} and c.id > $${n + 2} order by c.id limit ${PAGE}`,
      [...where.params, table, offset],
    )) as unknown as ChangeRow[]
  }

  /** Starts listening for a change to `tables` now; `promise` settles on one, on timeout or on abort. */
  function waiter(tables: string[], signal: AbortSignal) {
    const sets = tables.map((table) => {
      const set = waiters.get(table) ?? new Set()
      waiters.set(table, set)
      return set
    })
    return wait(sets, signal, longPoll)
  }

  /**
   * Whether a row that a `query(...)` of the rule reads changed after `offset` (and up to `upTo`, the offset this
   * answer gives back, so a change after it is left for the next request): then the shape's rows may have.
   */
  async function depsChanged(where: WhereSql, offset: number, upTo?: number) {
    for (const dep of where.deps ?? []) {
      const cond = dep.where.sql || 'true'
      const n = dep.where.params.length
      const matches = (col: string) => `(c.${col} is not null and exists (select 1 from jsonb_populate_record(null::${q(dep.table)}, c.${col}) where ${cond}))`
      const [hit] = await sql.unsafe(
        `select 1 from bolide_changes c where c.table_name = $${n + 1} and c.id > $${n + 2}${upTo === undefined ? '' : ` and c.id <= $${n + 3}`} and (${matches('new')} or ${matches('old')}) limit 1`,
        [...dep.where.params, dep.table, offset, ...(upTo === undefined ? [] : [upTo])],
      )
      if (hit) return true
    }
    return false
  }

  return {
    subqueries: true,
    async fetchShape({ table, columns, where, protocol, signal }) {
      const deps = [...new Set((where.deps ?? []).map((d) => d.table))]
      for (const t of [table, ...deps]) await install(t)
      await listen()
      const { json, valid, refetch } = shapeHandle(`dev-${hash(`${table}|${columns.join(',')}|${where.sql}|${where.params.join('\u0000')}`)}`, protocol)
      const offsetParam = protocol.get('offset') ?? '-1'
      const live = protocol.get('live') === 'true'
      // A different handle means the shape (or its rule for this user) changed: start over.
      if (!valid) return refetch('handle')

      if (offsetParam === '-1') {
        if (Date.now() - lastPrune > 60_000) {
          lastPrune = Date.now()
          await sql.unsafe(`delete from bolide_changes where at < now() - make_interval(secs => $1)`, [keep / 1000])
        }
        const { rows, last, snapshot } = await sql.begin(async (tx) => {
          await tx.unsafe('set transaction isolation level repeatable read')
          const [{ last, snapshot }] = (await tx.unsafe(
            `select coalesce(max(id), 0)::text as last, pg_current_snapshot()::text as snapshot from bolide_changes`,
          )) as [{ last: string; snapshot: string }]
          const rows = await tx.unsafe(`select to_jsonb(t) as row from ${q(table)} t${where.sql ? ` where ${where.sql}` : ''}`, where.params)
          return { rows, last, snapshot }
        })
        const body = [...rows.map((r) => message(table, 'insert', project(r.row as Record<string, unknown>, columns))), snapshotEnd(snapshot), upToDate]
        return json(body, { 'electric-offset': `${last}_0`, 'electric-schema': '{}', 'electric-up-to-date': '' })
      }

      const offset = Number(offsetParam.split('_')[0])
      if (!Number.isSafeInteger(offset) || offset < 0) return json({ message: `bad offset "${offsetParam}"` }, {}, 400)
      const [{ first, seq }] = (await sql.unsafe(`select (select min(id) from bolide_changes)::text as first, (select last_value from bolide_changes_id_seq)::text as seq`)) as [{ first: string | null; seq: string }]
      // Changes after this client's offset were pruned: it must load the shape again.
      if (offset < Number(seq) - 1 && (first === null ? offset < Number(seq) : offset < Number(first) - 1)) return refetch('expired')

      // Listen before reading, so a change committed between the read and the wait still wakes this request.
      const woken = live ? waiter([table, ...deps], signal) : undefined
      // A table the rule reads changed in a way that matters: which rows the shape has may differ now. It is
      // checked after the shape's own changes are read, up to the offset this answer gives back, so a change
      // committed in between can't be skipped.
      const depsChangedFor = (changes: ChangeRow[]) => depsChanged(where, offset, changes.length ? Number(changes[changes.length - 1]!.id) : undefined)
      let changes = await changesAfter(table, where, offset)
      let stale = await depsChangedFor(changes)
      if (!stale && !changes.length && woken) {
        await woken.promise
        if (!signal.aborted) {
          changes = await changesAfter(table, where, offset)
          stale = await depsChangedFor(changes)
        }
      }
      woken?.cancel()
      if (stale) return refetch('rule')
      const messages: unknown[] = []
      for (const c of changes) {
        if (c.new_in) messages.push(message(table, c.old_in ? 'update' : 'insert', project(c.new!, columns), c.txid))
        else if (c.old_in) messages.push(message(table, 'delete', project(c.old!, columns), c.txid))
      }
      const next = changes.length ? Number(changes[changes.length - 1]!.id) : offset
      // A full page means more is waiting: no up-to-date yet, so the client asks again at once.
      const caughtUp = changes.length < PAGE
      if (caughtUp) messages.push(upToDate)
      return json(messages, {
        'electric-offset': `${next}_0`,
        ...(caughtUp ? { 'electric-up-to-date': '' } : {}),
        ...(live ? { 'electric-cursor': String(Date.now()) } : { 'electric-schema': '{}' }),
      })
    },
  }
}

