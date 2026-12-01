import type { App } from '@bolide/core'
import { nodeHandler } from '@bolide/core/node'
import { isRunnableDevEnvironment, type Plugin, type ViteDevServer } from 'vite'
import { routeMatcher } from './routes.ts'

export interface BolideViteOptions {
  /**
   * The server entry, relative to Vite's root. Its default export is the app, or a function (async or not) that
   * makes it: `export default () => createApp({ modules })`. Default `src/server.ts`.
   */
  server?: string
  /** Paths that belong to the app although they aren't routes (the OpenAPI document and health routes are found by themselves). */
  paths?: readonly (string | RegExp)[]
}

type Entry = App | (() => App | Promise<App>)

const MAIN = 'virtual:bolide/main'

/**
 * Runs a Bolide app inside Vite. In development (`vite`) the app's routes are served by the app, everything else
 * by Vite with HMR, and the app is made again when server code changes. `vite build` writes the browser build to
 * `dist/client` and a server to `dist/server/index.js`, which serves both: `node dist/server/index.js`.
 */
export function bolide(options: BolideViteOptions = {}): Plugin {
  const entry = `/${(options.server ?? 'src/server.ts').replace(/^\.?\//, '')}`
  return {
    name: 'bolide',

    config() {
      return {
        // `vite build` builds the browser and the server.
        builder: {},
        environments: {
          client: { build: { outDir: 'dist/client' } },
          ssr: { build: { outDir: 'dist/server', rolldownOptions: { input: { index: MAIN } } } },
        },
      }
    },

    resolveId(id) {
      if (id === MAIN) return `\0${MAIN}`
    },

    load(id) {
      if (id !== `\0${MAIN}`) return
      // The production server: the app with the browser build in front of it.
      return `import entry from ${JSON.stringify(entry)}
import { listen } from '@bolide/core/node'
import { serve } from '@bolide/vite/serve'
import { fileURLToPath } from 'node:url'

const app = typeof entry === 'function' ? await entry() : entry
await listen(serve(app, { dir: fileURLToPath(new URL('../client', import.meta.url)), paths: [${(options.paths ?? []).map((p) => (typeof p === 'string' ? JSON.stringify(p) : p.toString())).join(', ')}] }), { port: Number(process.env.PORT ?? 3000), hostname: process.env.HOST })
`
    },

    configureServer(server) {
      return devServer(server, entry, options.paths ?? [])
    },
  }
}

function devServer(server: ViteDevServer, entry: string, paths: readonly (string | RegExp)[]) {
  const ssr = server.environments.ssr
  if (!ssr || !isRunnableDevEnvironment(ssr)) throw new Error('@bolide/vite needs a runnable ssr environment (the default one).')
  const runner = ssr.runner
  let current: Promise<{ app: App; handle: ReturnType<typeof nodeHandler>; isRoute: (path: string) => boolean }> | undefined
  const log = server.config.logger

  async function load() {
    const mod = (await runner.import(entry)) as { default?: Entry }
    if (!mod.default) throw new Error(`${entry} has no default export: export the app, or a function that makes it.`)
    const app = typeof mod.default === 'function' ? await mod.default() : mod.default
    return { app, handle: nodeHandler((r) => app.fetch(r)), isRoute: routeMatcher(app, paths) }
  }

  // The old app's close: the next one starts after it, so they never hold the pool, the slot and so on together.
  let closing: Promise<void> = Promise.resolve()

  // Server code changed: close the app, so the next request makes it again from fresh modules.
  function reset(reason: string) {
    const old = current
    current = undefined
    runner.clearCache()
    closing = closing.then(async () => {
      const app = await old?.then((c) => c.app).catch(() => undefined)
      if (!app) return
      await app.close().catch((e: unknown) => log.error(`bolide: closing the app failed: ${String(e)}`))
      log.info(`bolide: ${reason}, the app restarts on the next request`, { timestamp: true })
    })
    return closing
  }
  server.watcher.on('change', (file) => {
    if (ssr.moduleGraph.getModulesByFile(file)?.size) void reset(`${file.replace(server.config.root + '/', '')} changed`)
  })
  server.httpServer?.once('close', () => void reset('the server stopped'))

  server.middlewares.use(async (req, res, next) => {
    try {
      current ??= closing.then(load)
      const { handle, isRoute } = await current.catch((e: unknown) => {
        current = undefined
        throw e
      })
      const path = (req.url ?? '/').split('?')[0]!
      if (!isRoute(path)) return next()
      await handle(req, res)
    } catch (e) {
      if (e instanceof Error) server.ssrFixStacktrace(e)
      next(e)
    }
  })
}
