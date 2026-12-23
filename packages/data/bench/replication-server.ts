// Serves replicationSync() over plain HTTP with Electric's request format (`table`, `where`, `params[n]`), so
// shapeline's load generator (github.com/dispbd/shapeline, bench/) can measure it the same way as Electric and
// shapeline. Run: `PORT=3200 node --conditions=bolide-source --import tsx packages/data/bench/replication-server.ts`.
import { createServer } from 'node:http'
import postgres from 'postgres'
import { replicationSync } from '../src/server/index.ts'

const url = process.env.DATABASE_URL ?? 'postgres://postgres:postgres@localhost:54321/bolide'
const port = Number(process.env.PORT ?? 3200)
const sql = postgres(url, { onnotice: () => {}, max: Number(process.env.POOL_SIZE ?? 16) })
const sync = replicationSync(sql, { url, slot: process.env.SLOT ?? 'bolide_bench', log: (m, e) => console.warn(m, e ?? '') })
await sync.start?.([])

const columns = new Map<string, Promise<string[]>>()
const columnsOf = (table: string) => {
  let c = columns.get(table)
  if (!c) {
    c = sql<{ name: string }[]>`select attname as name from pg_attribute where attrelid = ${table}::regclass and attnum > 0 and not attisdropped order by attnum`.then((r) => r.map((x) => x.name))
    columns.set(table, c)
  }
  return c
}
const PROTOCOL = ['offset', 'handle', 'live', 'cursor']

const server = createServer(async (req, res) => {
  const u = new URL(req.url!, 'http://x')
  if (u.pathname.endsWith('/health')) return res.writeHead(200, { 'content-type': 'application/json' }).end('{"status":"active"}')
  const table = u.searchParams.get('table')
  if (u.pathname !== '/v1/shape' || !table) return res.writeHead(404).end()
  const params: string[] = []
  for (const [k, v] of u.searchParams) {
    const m = /^params\[(\d+)\]$/.exec(k)
    if (m) params[Number(m[1]) - 1] = v
  }
  const protocol = new URLSearchParams()
  for (const k of PROTOCOL) if (u.searchParams.has(k)) protocol.set(k, u.searchParams.get(k)!)
  const abort = new AbortController()
  res.on('close', () => abort.abort())
  try {
    const r = await sync.fetchShape({ table, columns: await columnsOf(table), where: { sql: u.searchParams.get('where') ?? '', params }, protocol, signal: abort.signal })
    const headers: Record<string, string> = {}
    r.headers.forEach((v, k) => (headers[k] = v))
    res.writeHead(r.status, headers)
    res.end(Buffer.from(await r.arrayBuffer()))
  } catch (e) {
    if (!res.headersSent) res.writeHead(500).end(String(e))
  }
})
// Clients reuse connections between long polls; Node's default 5 s would close them under them.
server.keepAliveTimeout = 65_000
// It runs the request's `where` as SQL, so it listens on loopback unless HOST says otherwise.
server.listen(port, process.env.HOST ?? '127.0.0.1', () => console.log(`replicationSync on :${port}`))
