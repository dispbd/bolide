import { readFile, stat } from 'node:fs/promises'
import { extname, join, normalize, resolve, sep } from 'node:path'
import type { App } from '@bolide/core'
import { routeMatcher } from './routes.ts'

export interface ServeOptions {
  /** The browser build, `dist/client` by default (what `vite build` writes with the plugin). */
  dir?: string
  /** Paths that belong to the app although they aren't routes (the OpenAPI document and health routes are found by themselves). */
  paths?: readonly (string | RegExp)[]
}

const types: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.map': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
}

/**
 * The app with the browser build in front of it, for production: the app's routes go to the app, files from
 * `dir` are served (hashed ones under `/assets/` cached for a year), and any other page a browser asks for gets
 * `index.html`, so client-side routing works on reload. Everything else is the app's (and its 404).
 *
 * ```ts
 * await listen(serve(await createServer()))
 * ```
 */
export function serve(app: App, options: ServeOptions = {}): App {
  const root = resolve(options.dir ?? 'dist/client')
  const isRoute = routeMatcher(app, options.paths)

  async function file(path: string, request: Request, status = 200): Promise<Response | undefined> {
    let full: string
    try {
      full = normalize(join(root, decodeURIComponent(path)))
    } catch {
      return undefined
    }
    if (full !== root && !full.startsWith(root + sep)) return undefined
    const info = await stat(full).catch(() => undefined)
    if (!info?.isFile()) return undefined
    const hashed = path.startsWith('/assets/')
    const headers = new Headers({
      'content-type': types[extname(full).toLowerCase()] ?? 'application/octet-stream',
      'content-length': String(info.size),
      'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
      'last-modified': info.mtime.toUTCString(),
    })
    if (!hashed && request.headers.get('if-modified-since') === headers.get('last-modified')) return new Response(null, { status: 304, headers })
    return new Response(request.method === 'HEAD' ? null : await readFile(full), { status, headers })
  }

  return {
    ...app,
    get: app.get,
    routes: app.routes,
    close: app.close,
    async fetch(request) {
      const { pathname } = new URL(request.url)
      if ((request.method !== 'GET' && request.method !== 'HEAD') || isRoute(pathname)) return app.fetch(request)
      const found = await file(pathname === '/' ? '/index.html' : pathname, request)
      if (found) return found
      // A page of the client-side router: the browser asked for HTML at a path with no file.
      if (!extname(pathname) && request.headers.get('accept')?.includes('text/html')) {
        const page = await file('/index.html', request)
        if (page) return page
      }
      return app.fetch(request)
    },
  }
}

