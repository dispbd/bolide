/** The plain routes (accounts, invites, files). Board changes go through mutators instead. */
export interface Me {
  id: string
  email: string
  name: string
}

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

export async function api<T>(path: string, init: { method?: string; body?: unknown; form?: FormData } = {}): Promise<T> {
  const res = await fetch(path, {
    method: init.method ?? (init.body || init.form ? 'POST' : 'GET'),
    headers: init.body === undefined ? undefined : { 'content-type': 'application/json' },
    body: init.form ?? (init.body === undefined ? undefined : JSON.stringify(init.body)),
  })
  if (res.status === 204) return undefined as T
  const json = (await res.json().catch(() => ({}))) as { message?: string; issues?: { message: string }[] }
  if (!res.ok) throw new ApiError(res.status, json.issues?.[0]?.message ?? json.message ?? `the server answered ${res.status}`)
  return json as T
}

/** Paths in the address bar: `/`, `/b/<board id>` and `/invite/<token>`. */
export type Route = { page: 'home' } | { page: 'board'; id: string } | { page: 'invite'; token: string }

export function readRoute(path = location.pathname): Route {
  const board = /^\/b\/([0-9a-f-]{36})$/.exec(path)
  if (board) return { page: 'board', id: board[1]! }
  const invite = /^\/invite\/([\w-]+)$/.exec(path)
  if (invite) return { page: 'invite', token: invite[1]! }
  return { page: 'home' }
}

export function go(path: string) {
  history.pushState(null, '', path)
  dispatchEvent(new PopStateEvent('popstate'))
}

/** Where a row goes between two neighbours: the midpoint, or one step past the end. */
export function between(before: number | undefined, after: number | undefined) {
  if (before === undefined && after === undefined) return 1
  if (before === undefined) return after! - 1
  if (after === undefined) return before + 1
  return (before + after) / 2
}

export const byPosition = <T extends { position: number }>(rows: readonly T[]) => [...rows].sort((a, b) => a.position - b.position)
