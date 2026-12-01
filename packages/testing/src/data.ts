import { createClient, type Client, type ClientOptions } from '@bolide/client'
import { electricTransport } from '@bolide/client/electric'
import type { TestClient } from './client.ts'

export type TestBrowserOptions = Omit<ClientOptions, 'transport' | 'fetch'> & {
  /** Default 5000: long enough for a slow CI machine, short enough to see a missing confirmation. */
  confirmTimeout?: number
}

/**
 * A `@bolide/client` data client that talks to the app through a test client: mutations and shape streams go to
 * `app.fetch` with that client's cookies, as from a browser tab of that user. Close it at the end of the test.
 *
 * ```ts
 * const ann = testClient(app)
 * ann.setCookie(await app.get(UserSessions).issue(annId))
 * const tab = testBrowser(ann, { mutators, userId: () => annId })
 * const todos = tab.shape(myTodos)
 * todos.subscribe(() => {})
 * await todos.ready
 * await tab.mutate(createTodo, { id, title: 'Milk' }).done
 * ```
 */
export function testBrowser(client: TestClient, options: TestBrowserOptions): Client {
  const fetch = ((input: RequestInfo | URL, init?: RequestInit) => client.fetch(input instanceof Request ? input : String(input), init)) as typeof globalThis.fetch
  return createClient({
    confirmTimeout: 5000,
    ...options,
    transport: electricTransport({ origin: client.origin, fetch }),
    fetch,
  })
}
