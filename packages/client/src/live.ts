import type { SyncChange, SyncPosition, SyncSink, SyncTransport } from './transport.ts'

export interface BolideTransportOptions {
  /** The page's origin is used for relative URLs; set it outside a browser (tests, React Native). */
  origin?: string
  fetch?: typeof fetch
}

interface Sub {
  name: string
  url: string
  args: string | null
  headers: () => Record<string, string>
  sink: SyncSink
  offset: string
  handle?: string
  cursor?: string
  live: boolean
  /** Per-shape 5xx answers in a row from the long-poll, for its backoff. */
  liveFailures: number
  stopped: boolean
  abort: AbortController
}

interface Message {
  key?: string
  value?: Record<string, unknown>
  headers?: { operation?: SyncChange['type']; txids?: (string | number)[]; control?: string; xmin?: unknown; xmax?: unknown; xip_list?: unknown[] }
}

const MAX_WAIT = 10_000

/**
 * Syncs shapes through the app's own routes with one connection for all of them. Each shape loads with
 * `GET {prefix}/shape/:name` (the Electric protocol); once it is up to date, it waits for changes together with the
 * others in a single `POST {prefix}/live` long-poll. A browser gives a site six HTTP/1.1 connections, so a long-poll
 * per shape (as `electricTransport` does) leaves none for mutations once a page syncs six shapes. No dependencies.
 */
export function bolideTransport(options: BolideTransportOptions = {}): SyncTransport {
  const doFetch = options.fetch ?? ((input: RequestInfo | URL, init?: RequestInit) => fetch(input, init))
  const subs = new Set<Sub>()
  const absolute = (url: string) => {
    const origin = options.origin ?? (typeof location === 'undefined' ? undefined : location.origin)
    return origin ? new URL(url, origin) : new URL(url)
  }

  // The shared long-poll. `generation` drops answers to a request that was restarted (a shape joined or left).
  let generation = 0
  let current: AbortController | undefined
  let scheduled = false
  let failures = 0
  const restart = () => {
    current?.abort()
    current = undefined
    if (scheduled) return
    scheduled = true
    queueMicrotask(() => {
      scheduled = false
      void poll()
    })
  }

  async function poll() {
    const live = [...subs].filter((s) => s.live && !s.stopped)
    if (!live.length || current) return
    const gen = ++generation
    const abort = (current = new AbortController())
    const url = absolute(live[0]!.url)
    url.pathname = url.pathname.replace(/\/shape\/[^/]*$/, '/live')
    url.search = ''
    try {
      const res = await doFetch(url, {
        method: 'POST',
        signal: abort.signal,
        headers: { ...live[0]!.headers(), 'content-type': 'application/json' },
        body: JSON.stringify({ shapes: live.map((s) => ({ name: s.name, query: query(s, true).toString() })) }),
      })
      if (!res.ok) throw new HttpStatus(res.status, await res.text())
      const answers = (await res.json()) as ({ status: number; headers: Record<string, string>; messages?: Message[]; error?: string } | null)[]
      if (gen !== generation) return
      failures = 0
      for (const [i, a] of answers.entries()) {
        const sub = live[i]
        if (!a || !sub || sub.stopped) continue
        if (a.status === 200 || a.status === 409) {
          sub.liveFailures = 0
          const reset = take(sub, a.headers, a.messages ?? [])
          if (reset) {
            sub.live = false
            void load(sub)
          }
        } else if (a.status >= 500) {
          // A shape's source is down for now (Electric starting, say): load it again after a backoff. A load can
          // succeed while live requests keep failing, so the count is the shape's own, not load()'s.
          sub.live = false
          sub.sink.offline?.()
          void wait(backoff(sub.liveFailures++)).then(() => load(sub))
        } else fail(sub, new HttpStatus(a.status, a.error ?? ''))
      }
    } catch (e) {
      if (gen !== generation) return
      if (e instanceof HttpStatus && e.status < 500) {
        for (const sub of live) fail(sub, e)
      } else {
        for (const sub of live) sub.sink.offline?.()
        await wait(backoff(failures++))
      }
    } finally {
      if (current === abort) current = undefined
    }
    if (gen === generation) restart()
  }

  // A shape's own requests until it is up to date: the first load, a resume, or a load again after must-refetch.
  async function load(sub: Sub) {
    let tries = 0
    while (!sub.stopped && !sub.live) {
      try {
        const res = await doFetch(absolute(`${sub.url.split('?')[0]}?${query(sub, false)}`), { headers: sub.headers(), signal: sub.abort.signal })
        if (!res.ok && res.status !== 409) throw new HttpStatus(res.status, await res.text())
        const messages = (await res.json()) as Message[]
        if (sub.stopped) return
        tries = 0
        const reset = take(sub, headersOf(res), messages)
        if (!reset && res.headers.has('electric-up-to-date')) sub.live = true
        if (!reset && messages.some((m) => m.headers?.control === 'up-to-date')) sub.live = true
      } catch (e) {
        if (sub.stopped) return
        if (e instanceof HttpStatus && e.status < 500) return fail(sub, e)
        sub.sink.offline?.()
        await wait(backoff(tries++))
      }
    }
    if (sub.live) restart()
  }

  /** Hands a response's messages to the sink. True when the server said to start over. */
  function take(sub: Sub, headers: Record<string, string>, messages: Message[]) {
    if (headers['electric-handle']) sub.handle = headers['electric-handle']
    if (headers['electric-offset']) sub.offset = headers['electric-offset']
    if (headers['electric-cursor']) sub.cursor = headers['electric-cursor']
    const changes: SyncChange[] = []
    const txids = new Set<string>()
    const flush = () => changes.length && sub.sink.changes(changes.splice(0), [...txids])
    let upToDate = false
    for (const m of messages) {
      const h = m.headers ?? {}
      if (h.operation) {
        changes.push({ type: h.operation, row: m.value ?? {} })
        for (const t of h.txids ?? []) txids.add(String(t))
      } else if (h.control === 'must-refetch') {
        flush()
        sub.offset = '-1'
        sub.handle = headers['electric-handle']
        sub.cursor = undefined
        sub.sink.reset()
        return true
      } else if (h.control === 'snapshot-end') {
        flush()
        sub.sink.snapshot?.({ xmin: String(h.xmin), xmax: String(h.xmax), xip: (h.xip_list ?? []).map(String) })
      } else if (h.control === 'up-to-date') {
        flush()
        upToDate = true
        sub.sink.upToDate()
      }
    }
    flush()
    if (upToDate && sub.handle) sub.sink.position?.({ offset: sub.offset, handle: sub.handle } satisfies SyncPosition)
    return false
  }

  function fail(sub: Sub, e: unknown) {
    sub.stopped = true
    subs.delete(sub)
    sub.sink.error(e)
    restart()
  }

  return {
    subscribe({ url, headers, resume }, sink) {
      const path = url.split('?')[0]!
      const sub: Sub = {
        name: decodeURIComponent(path.slice(path.lastIndexOf('/') + 1)),
        url,
        args: new URLSearchParams(url.split('?')[1] ?? '').get('args'),
        headers,
        sink,
        offset: resume?.offset ?? '-1',
        ...(resume ? { handle: resume.handle } : {}),
        live: false,
        liveFailures: 0,
        stopped: false,
        abort: new AbortController(),
      }
      subs.add(sub)
      void load(sub)
      return () => {
        sub.stopped = true
        sub.abort.abort()
        if (subs.delete(sub) && sub.live) restart()
      }
    },
  }
}

function query(sub: Sub, live: boolean) {
  const q = new URLSearchParams()
  if (sub.args !== null) q.set('args', sub.args)
  q.set('offset', sub.offset)
  if (sub.handle && sub.offset !== '-1') q.set('handle', sub.handle)
  if (live) {
    q.set('live', 'true')
    if (sub.cursor) q.set('cursor', sub.cursor)
  }
  return q
}

function headersOf(res: Response) {
  const out: Record<string, string> = {}
  res.headers.forEach((v, k) => (out[k] = v))
  return out
}

class HttpStatus extends Error {
  constructor(
    readonly status: number,
    body: string,
  ) {
    super(`sync request failed with ${status}${body ? `: ${body.slice(0, 200)}` : ''}`)
  }
}

const backoff = (n: number) => Math.min(MAX_WAIT, 100 * 2 ** n) * (0.5 + Math.random() / 2)
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms))
