import { AppEnv, processEnv, type Env } from './config.ts'
import { toMs, type Duration } from './duration.ts'
import { Container, type Override } from './container.ts'
import { buildHttp, CurrentRequest, type ErrorReporter, type RouteInfo } from './http.ts'
import { BolideError } from './errors.ts'
import { createLogger, isLogLevel, Log, RequestId, RequestLog, type Logger } from './log.ts'
import type { Use } from './middleware.ts'
import type { Module } from './module.ts'
import { openApiDocument, type OpenApiOptions } from './openapi.ts'
import { noopTracer, Tracer } from './trace.ts'
import type { AnyService, InstanceOf } from './service.ts'

export interface AppOptions {
  modules: readonly Module[]
  /** Replace services, typically in tests. */
  overrides?: readonly Override[]
  /** Environment for `AppEnv` and configs. Defaults to `process.env` where it exists. */
  env?: Env
  /** Called for unexpected errors (the client gets a plain 500). Defaults to logging them at `error` level. */
  onError?: ErrorReporter
  /**
   * The app's logger, injectable as `Log` (and `RequestLog` with the request id).
   * Defaults to `LOG_LEVEL` (default `info`) and `LOG_FORMAT` (`json` in production, otherwise `pretty`) from the env.
   */
  logger?: Logger
  /** Log one line per request (method, path, status, duration, request id). Default true. */
  accessLog?: boolean
  /** Spans for requests (and jobs, in batteries), injectable as `Tracer`. Default: no tracing. See `otelTracer`. */
  tracer?: Tracer
  /** Max request body size in bytes; larger bodies get 413. Default 1 MiB. */
  bodyLimit?: number
  /** Serve an OpenAPI 3.1 document built from the routes (at `/openapi.json` by default). */
  openapi?: OpenApiOptions
  /** App-wide middleware and guards, outermost first. They run for every request, including 404s. */
  use?: readonly Use[]
  /**
   * Health routes for load balancers and orchestrators: `GET /health` answers 200 while the process serves
   * (liveness), `GET /health/ready` runs every service's `healthCheck` and answers 503 if one fails or the app is
   * closing (readiness). They skip middleware and the access log, and say which checks failed but not why (that
   * goes to the log). `true` for the defaults.
   */
  health?: boolean | HealthOptions
}

export interface HealthOptions {
  /** Default `/health`; readiness is at `${path}/ready`. */
  path?: string
  /** A check that takes longer fails. Default `2s`. */
  timeout?: Duration
}

export interface App {
  /** Standard fetch handler: works with Node (via `@bolide/core/node`), Bun, Deno and edge runtimes. */
  fetch(request: Request): Promise<Response>
  /** A singleton service instance. */
  get<S extends AnyService>(service: S): InstanceOf<S>
  /** Every route with its full path, for docs and tooling. */
  readonly routes: readonly RouteInfo[]
  /** GET paths the app answers besides its routes: the OpenAPI document and the health routes, when they are on. */
  readonly otherPaths: readonly string[]
  /** Runs onDestroy hooks. Call it on shutdown. */
  close(): Promise<void>
}

/** Validates the module graph, starts every singleton and returns a ready app. */
export async function createApp(options: AppOptions): Promise<App> {
  const env = options.env ?? processEnv()
  const logger = options.logger ?? defaultLogger(env)
  const container = new Container({
    modules: options.modules,
    builtins: [CurrentRequest, AppEnv, Log, RequestId, RequestLog, Tracer],
    // Later overrides win, so a user override of AppEnv or Log beats `env` and `logger`.
    overrides: [
      { provide: AppEnv, useValue: env },
      { provide: Log, useValue: logger },
      { provide: Tracer, useValue: options.tracer ?? noopTracer },
      ...(options.overrides ?? []),
    ],
  })
  // Through the container, so an override of Log in `overrides` is honored too.
  const log = () => container.get(Log)
  const onError: ErrorReporter =
    options.onError ??
    ((e, req, { requestId }) => log().error('unhandled error', { err: e, reqId: requestId, method: req.method, url: req.url }))
  const bodyLimit = options.bodyLimit ?? 1024 * 1024
  if (!(bodyLimit === Infinity || (Number.isInteger(bodyLimit) && bodyLimit >= 0))) {
    throw new BolideError(`bodyLimit must be a non-negative integer (bytes) or Infinity, got ${bodyLimit}.`)
  }
  const use = options.use ?? []
  for (const u of use) container.checkRootDeps(u)
  const openapi = options.openapi
  const http = buildHttp(container, container.modules, onError, {
    bodyLimit,
    use,
    prelude: openapi && ((routes) => serveOpenApi(routes, openapi)),
    accessLog: (options.accessLog ?? true) ? log : undefined,
    // Without a tracer, requests skip the span wrapper entirely.
    tracer: options.tracer || options.overrides?.some((o) => o.provide === Tracer) ? () => container.get(Tracer) : undefined,
  })
  const health = options.health ? serveHealth(http.routes, options.health === true ? {} : options.health, container, log) : undefined
  await container.start()
  return {
    fetch: health ? (request) => health(request) ?? http.fetch(request) : (request) => http.fetch(request),
    get: (service) => container.get(service),
    routes: http.routes,
    otherPaths: [...(openapi ? [openapi.path ?? '/openapi.json'] : []), ...(health ? healthPaths(options.health) : [])],
    close: () => container.stop(),
  }
}

function healthPaths(health: AppOptions['health']) {
  const live = (health === true || !health ? undefined : health.path) ?? '/health'
  return [live, `${live}/ready`]
}

function serveHealth(routes: readonly RouteInfo[], options: HealthOptions, container: Container, log: () => Logger) {
  const live = options.path ?? '/health'
  const ready = `${live}/ready`
  if (!live.startsWith('/') || live.endsWith('/')) throw new BolideError(`health.path must start with "/" and not end with one, got "${live}".`)
  for (const path of [live, ready]) {
    const taken = routes.find((r) => r.method === 'GET' && r.path === path)
    if (taken) throw new BolideError(`the health route "${path}" is also a route in module "${taken.module}". Set health.path to another path.`)
  }
  const timeout = toMs(options.timeout ?? '2s')
  const failing = new Set<string>()
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers: { 'cache-control': 'no-store' } })
  return (request: Request): Promise<Response> | undefined => {
    if (request.method !== 'GET' && request.method !== 'HEAD') return undefined
    const path = new URL(request.url).pathname
    if (path === live) return Promise.resolve(json({ status: 'ok' }))
    if (path !== ready) return undefined
    return container.check(timeout).then((results) => {
      const checks: Record<string, 'ok' | 'failed'> = {}
      for (const { name, error } of results) {
        checks[name] = error === undefined ? 'ok' : 'failed'
        // Once per change, not on every probe.
        if (error !== undefined && !failing.has(name)) {
          failing.add(name)
          if (name !== 'app') log().warn(`health check failed: ${name}`, { err: error })
        } else if (error === undefined && failing.delete(name)) log().info(`health check passes again: ${name}`)
      }
      const ok = results.every((r) => r.error === undefined)
      return json({ status: ok ? 'ok' : 'unavailable', checks }, ok ? 200 : 503)
    })
  }
}

function defaultLogger(env: Env) {
  const level = env.LOG_LEVEL || 'info'
  if (!isLogLevel(level)) throw new BolideError(`LOG_LEVEL must be debug, info, warn or error, got "${level}".`)
  const format = env.LOG_FORMAT || (env.NODE_ENV === 'production' ? 'json' : 'pretty')
  if (format !== 'json' && format !== 'pretty') throw new BolideError(`LOG_FORMAT must be json or pretty, got "${format}".`)
  return createLogger({ level, format })
}

/**
 * Answers GET requests for the document before the router runs, so the document path
 * wins over a param route that would also match it (e.g. `GET /:slug`).
 */
function serveOpenApi(routes: readonly RouteInfo[], options: OpenApiOptions) {
  const path = options.path ?? '/openapi.json'
  if (!path.startsWith('/')) throw new BolideError(`openapi.path must start with "/", got "${path}".`)
  const taken = routes.find((r) => r.method === 'GET' && r.path === path)
  if (taken) throw new BolideError(`openapi.path "${path}" is also a route in module "${taken.module}". Pick another path.`)
  // Built once at boot: routes can't change after createApp.
  const body = JSON.stringify(openApiDocument(routes, options))
  return (request: Request) => {
    if (request.method !== 'GET' || new URL(request.url).pathname !== path) return undefined
    return new Response(body, { headers: { 'content-type': 'application/json' } })
  }
}
