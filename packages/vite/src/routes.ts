import type { App } from '@bolide/core'

/**
 * Whether a request is for one of the app's routes (any method, so a wrong one still gets the app's 405), for a
 * path the app answers outside its routes (the OpenAPI document, the health routes), or for one of `extra` (path
 * prefixes or patterns).
 */
export function routeMatcher(app: Pick<App, 'routes'> & Partial<Pick<App, 'otherPaths'>>, extra: readonly (string | RegExp)[] = []) {
  const patterns = app.routes.map((r) => new RegExp(`^${r.path.split('/').map(part).join('/')}/?$`))
  const own = new Set(app.otherPaths ?? [])
  return (path: string) =>
    patterns.some((p) => p.test(path)) || own.has(path) || extra.some((e) => (typeof e === 'string' ? path === e || path.startsWith(e.endsWith('/') ? e : `${e}/`) : e.test(path)))
}

function part(segment: string) {
  if (segment === '*') return '.*'
  if (segment.startsWith(':')) return segment.endsWith('?') ? '[^/]*' : '[^/]+'
  return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}
