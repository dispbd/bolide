// Pieces of Electric's shape protocol shared by the Postgres-only sync sources.

export const q = (id: string) => `"${id.replaceAll('"', '""')}"`

/** Changes per response; a full page means more are waiting. */
export const PAGE = 1000

export const project = (row: Record<string, unknown>, columns: readonly string[]) => Object.fromEntries(columns.map((c) => [c, row[c]]))

/** One shape log entry. The key only has to be unique per row; the first column is the primary key. */
export const shapeMessage = (table: string, op: 'insert' | 'update' | 'delete', value: Record<string, unknown>, txid?: string | number) => ({
  key: `${q(table)}/${String(value[Object.keys(value)[0]!])}`,
  value,
  headers: { operation: op, ...(txid !== undefined ? { txids: [Number(txid)] } : {}) },
})

export const upToDate = { headers: { control: 'up-to-date' } }
/**
 * Why a client must load a shape again: `handle` (its handle is for another shape, or the rule gives other SQL
 * now), `expired` (its offset is older than the changes kept), `truncate` (the table was truncated), `rule`
 * (a row that a `query(...)` in the rule reads changed in a way that matters).
 */
export type RefetchReason = 'handle' | 'expired' | 'truncate' | 'rule'

export const mustRefetch = [{ headers: { control: 'must-refetch' } }]

/**
 * Ends a load with the Postgres snapshot (`pg_current_snapshot()`, `xmin:xmax:xip,...`) its rows were read in,
 * as Electric does. A client waiting for a txid that never shows up as a change (the load came after a
 * must-refetch) can tell from it that the rows already include that transaction.
 */
export const snapshotEnd = (snapshot: string) => {
  const [xmin, xmax, xip] = snapshot.split(':') as [string, string, string]
  return { headers: { control: 'snapshot-end', xmin, xmax, xip_list: xip ? xip.split(',') : [] } }
}

export function shapeResponse(handle: string) {
  return (body: unknown, headers: Record<string, string> = {}, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', 'electric-handle': handle, ...headers } })
}

let loads = 0

/**
 * The handle side of a shape request. `base` names the shape as this user sees it (a hash of its SQL). Each load
 * (offset -1) gets a new handle under it, because the Electric client marks a handle expired on must-refetch and
 * takes a load that gives it back for a stale cache. Later requests must carry one of this shape's handles.
 */
export function shapeHandle(base: string, protocol: URLSearchParams) {
  const fresh = () => `${base}-${Date.now().toString(36)}${(loads++ % 1296).toString(36).padStart(2, '0')}`
  const given = protocol.get('handle')
  const load = (protocol.get('offset') ?? '-1') === '-1'
  return {
    json: shapeResponse(load ? fresh() : (given ?? '')),
    /** False when the client's handle is for another shape, or for this one under a rule that has changed since. */
    valid: load || (given?.startsWith(`${base}-`) ?? false),
    /** Tells the client to load the shape again, under a new handle; `reason` goes in a header, for the log. */
    refetch: (reason: RefetchReason) => shapeResponse(fresh())(mustRefetch, { 'bolide-refetch': reason }, 409),
  }
}

/** A short stable hash for shape handles. */
export function hash(s: string) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619)
  return (h >>> 0).toString(36)
}

/** Waits on `sets` for a wake-up, a timeout or an abort; register before reading, so nothing slips between. */
export function waiter(sets: Set<() => void>[], signal: AbortSignal, ms: number) {
  let done!: () => void
  const promise = new Promise<void>((resolve) => {
    done = () => {
      clearTimeout(timer)
      for (const set of sets) set.delete(done)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, ms)
    for (const set of sets) set.add(done)
    signal.addEventListener('abort', done)
  })
  return { promise, cancel: () => done() }
}
