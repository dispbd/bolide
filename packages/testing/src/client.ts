/** Anything that answers requests: a Bolide app, or a handler. */
export interface Fetchable {
  fetch(request: Request): Promise<Response>
}

export interface TestClientOptions {
  /** The origin requests appear to come from and go to. Default `http://app.test`. */
  origin?: string
  /** Sent with every request. */
  headers?: Record<string, string>
}

export interface TestClient {
  /** The origin requests go to (`http://app.test`). */
  readonly origin: string
  /** Sends a request to the app, with the client's cookies, and keeps the cookies it sets. */
  fetch(input: string | URL | Request, init?: RequestInit): Promise<Response>
  get(path: string, init?: RequestInit): Promise<Response>
  /** JSON body; `Origin` is set like a browser's, so CSRF checks pass. */
  post(path: string, body?: unknown, init?: RequestInit): Promise<Response>
  put(path: string, body?: unknown, init?: RequestInit): Promise<Response>
  patch(path: string, body?: unknown, init?: RequestInit): Promise<Response>
  delete(path: string, init?: RequestInit): Promise<Response>
  /** The cookies the client holds, by name. Set one to act as a signed-in user (`UserSessions.issue`). */
  readonly cookies: Map<string, string>
  /** Adds cookies from a `Cookie` header value: `sid=...; theme=dark`. */
  setCookie(header: string): void
}

/**
 * A browser stand-in for tests: requests go straight to `app.fetch` (no server, no port) and cookies are kept
 * between them, so sign-in flows work as they do in a browser.
 *
 * ```ts
 * const ann = testClient(app)
 * await ann.post('/api/signup', { email: 'ann@x.io', password: 'secret123' })
 * assert.equal((await ann.get('/api/me')).status, 200)
 * ```
 */
export function testClient(app: Fetchable, options: TestClientOptions = {}): TestClient {
  const origin = new URL(options.origin ?? 'http://app.test').origin
  const cookies = new Map<string, string>()
  const keep = (res: Response) => {
    for (const line of res.headers.getSetCookie()) {
      const [pair, ...attrs] = line.split(';')
      const i = pair!.indexOf('=')
      if (i < 1) continue
      const name = pair!.slice(0, i).trim()
      const value = pair!.slice(i + 1).trim()
      const gone = attrs.some((a) => /^\s*max-age\s*=\s*(0|-\d+)\s*$/i.test(a)) || attrs.some((a) => /^\s*expires\s*=/i.test(a) && Date.parse(a.split('=')[1]!) <= Date.now())
      if (gone || value === '') cookies.delete(name)
      else cookies.set(name, value)
    }
  }
  const send = async (input: string | URL | Request, init: RequestInit = {}) => {
    const request = input instanceof Request ? input : new Request(new URL(String(input), origin), init)
    const headers = new Headers(request.headers)
    for (const [k, v] of Object.entries(options.headers ?? {})) if (!headers.has(k)) headers.set(k, v)
    if (cookies.size && !headers.has('cookie')) headers.set('cookie', [...cookies].map(([k, v]) => `${k}=${v}`).join('; '))
    if (!['GET', 'HEAD'].includes(request.method) && !headers.has('origin')) headers.set('origin', origin)
    const res = await app.fetch(new Request(request, { headers }))
    keep(res)
    return res
  }
  const withBody = (method: string) => (path: string, body?: unknown, init: RequestInit = {}) =>
    send(path, {
      ...init,
      method,
      ...(body === undefined ? {} : { body: JSON.stringify(body), headers: { 'content-type': 'application/json', ...(init.headers as Record<string, string> | undefined) } }),
    })
  return {
    origin,
    fetch: send,
    get: (path, init) => send(path, { ...init, method: 'GET' }),
    post: withBody('POST'),
    put: withBody('PUT'),
    patch: withBody('PATCH'),
    delete: (path, init) => send(path, { ...init, method: 'DELETE' }),
    cookies,
    setCookie(header) {
      for (const part of header.split(';')) {
        const i = part.indexOf('=')
        if (i > 0) cookies.set(part.slice(0, i).trim(), part.slice(i + 1).trim())
      }
    },
  }
}
