import { getRequestListener, serve } from '@hono/node-server'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { App } from './app.ts'
import { Log } from './log.ts'

export interface ListenOptions {
  port?: number
  hostname?: string
  /** Close the server and the app on SIGINT/SIGTERM. Default true. */
  handleSignals?: boolean
}

/** Serves an app on Node.js. Other runtimes use `app.fetch` directly. */
export function listen(app: App, options: ListenOptions = {}) {
  return new Promise<{ port: number; close(): Promise<void> }>((resolve, reject) => {
    const server = serve({ fetch: app.fetch, port: options.port ?? 3000, hostname: options.hostname }, (info) => {
      server.off('error', reject)
      // Taken now: after app.close() the container no longer hands out services.
      const log = app.get(Log)
      const signals = ['SIGINT', 'SIGTERM'] as const
      const onSignal = () => {
        close().catch((e) => {
          log.error('shutdown failed', { err: e })
          process.exitCode = 1
        })
      }
      let closing: Promise<void> | undefined
      const close = () =>
        (closing ??= (async () => {
          for (const signal of signals) process.off(signal, onSignal)
          await new Promise<void>((done) => server.close(() => done()))
          await app.close()
        })())
      if (options.handleSignals ?? true) {
        for (const signal of signals) process.once(signal, onSignal)
      }
      log.info(`listening on http://${options.hostname ?? 'localhost'}:${info.port}`, { port: info.port })
      resolve({ port: info.port, close })
    })
    // e.g. EADDRINUSE: fail the startup instead of leaving the promise pending forever
    server.once('error', reject)
  })
}

/**
 * A Node.js `(req, res)` handler for a fetch handler, to mount an app in another Node server (Vite's dev server,
 * Express, a test harness). `listen()` is the usual way to serve an app.
 */
export function nodeHandler(fetch: (request: Request) => Response | Promise<Response>): (req: IncomingMessage, res: ServerResponse) => Promise<void> {
  const listener = getRequestListener(fetch)
  return async (req, res) => void (await listener(req, res))
}
