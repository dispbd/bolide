import type { App } from '@bolide/core'

/**
 * Whether a request is for one of the app's routes (any method, so a wrong one still gets the app's 405), or
 * for one of `extra` (path prefixes or patterns, e.g. the OpenAPI document).
 */
export function routeMatcher(app: Pick<App, 'routes'>, extra: readonly (string | RegExp)[] = []) {
  const patterns = app.routes.map((r) => new RegExp(`^${r.path.split('/').map(part).join('/')}/?$`))
  return (path: string) =>
    patterns.some((p) => p.test(path)) || extra.some((e) => (typeof e === 'string' ? path === e || path.startsWith(e.endsWith('/') ? e : `${e}/`) : e.test(path)))
}

function part(segment: string) {
  if (segment === '*') return '.*'
  if (segment.startsWith(':')) return segment.endsWith('?') ? '[^/]*' : '[^/]+'
  return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
