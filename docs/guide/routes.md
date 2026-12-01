# Routes

A route is a definition like a service: method, path, input schemas, the services it needs and a handler. Modules list their routes, and the module's `prefix` goes in front of each path.

```ts
import { createApp, defineModule, defineRoute, defineService, HttpError, json } from '@bolide/core'
import { z } from 'zod'

const Book = z.object({ id: z.uuid(), title: z.string(), year: z.number().int() })
type Book = z.infer<typeof Book>

const Books = defineService({
  name: 'Books',
  factory: () => {
    const rows = new Map<string, Book>()
    return {
      search: (q: string, limit: number) => [...rows.values()].filter((b) => b.title.includes(q)).slice(0, limit),
      find: (id: string) => rows.get(id),
      add: (book: Omit<Book, 'id'>) => {
        const row = { id: crypto.randomUUID(), ...book }
        rows.set(row.id, row)
        return row
      },
      remove: (id: string) => rows.delete(id),
    }
  },
})

const search = defineRoute({
  method: 'GET',
  path: '/',
  summary: 'Search books',
  query: z.object({ q: z.string().default(''), limit: z.coerce.number().int().min(1).max(100).default(20) }),
  response: z.array(Book),
  inject: { books: Books },
  handler: ({ query }, { books }) => books.search(query.q, query.limit),
})

const get = defineRoute({
  method: 'GET',
  path: '/:id',
  params: z.object({ id: z.uuid() }),
  response: Book,
  inject: { books: Books },
  handler: ({ params }, { books }) => {
    const book = books.find(params.id)
    if (!book) throw new HttpError(404, 'no such book')
    return book
  },
})

const add = defineRoute({
  method: 'POST',
  path: '/',
  body: Book.omit({ id: true }),
  response: Book,
  status: 201,
  inject: { books: Books },
  handler: ({ body }, { books }) => books.add(body),
})

const remove = defineRoute({
  method: 'DELETE',
  path: '/:id',
  params: z.object({ id: z.uuid() }),
  inject: { books: Books },
  handler: ({ params }, { books }) => {
    if (!books.remove(params.id)) throw new HttpError(404, 'no such book')
  },
})

export const BooksModule = defineModule({ name: 'books', prefix: '/books', providers: [Books], routes: [search, get, add, remove] })
```

## Input

`params`, `query` and `body` are validated before the handler runs, and the handler's `ctx` is typed from them. A failure is a 400 with every problem: `{ "error": "validation_failed", "where": "body", "issues": [{ "path": "year", "message": "..." }] }`. Query values arrive as strings, hence `z.coerce` for numbers.

A route with a `body` schema reads JSON only: another content type gets 415, which also keeps plain HTML forms on other sites from posting to it. Bodies over 1 MiB get 413 (`createApp({ bodyLimit })` changes it). A route without a `body` schema doesn't read the body, and `ctx.request` is the raw `Request`, for uploads or webhooks.

## Output

- A value is sent as JSON with `status` (default 200). With a `response` schema, TypeScript checks the value against it, and the schema goes into the OpenAPI document.
- `undefined` sends 204, as `remove` does.
- A `Response` is sent as it is, for headers, redirects or streams: `return json(book, { status: 202, headers: { location: '/books/1' } })`.
- `throw new HttpError(status, message)` sends `{ "error": "not_found", "message": "no such book" }`. Anything else that is thrown is a 500 with no details, and is logged.

## Middleware and guards

```ts
import { defineGuard, defineMiddleware } from '@bolide/core'

const timing = defineMiddleware({
  name: 'timing',
  handle: async (_ctx, next) => {
    const start = performance.now()
    const res = await next()
    res.headers.set('server-timing', `app;dur=${(performance.now() - start).toFixed(1)}`)
    return res
  },
})

const apiKey = defineGuard({
  name: 'api key',
  check: ({ request }) => {
    if (!request.headers.get('x-api-key')) throw new HttpError(401, 'an API key is needed')
    return request.headers.get('x-api-key') === process.env.API_KEY // false sends 403
  },
})

const AdminModule = defineModule({ name: 'admin', prefix: '/admin', use: [apiKey], routes: [] })

const app = await createApp({ modules: [BooksModule, AdminModule], use: [timing], openapi: { info: { title: 'Books', version: '1.0.0' } } })
```

`use` goes on the app (every request), a module (its routes) or a route, and runs in that order, outermost first, before the input is read. Middleware and guards can inject services; the request-scoped ones are made for each request. For sessions, the `authenticated` guard and CSRF protection, see [@bolide/auth](batteries.md#auth).

## OpenAPI

`openapi: { info }` serves an OpenAPI 3.1 document at `/openapi.json`, built from the routes: paths, parameters, bodies, responses and the error shapes. `summary`, `description` and `tags` on a route fill in the rest. Schemas become JSON Schema through the Standard JSON Schema extension, which zod 4.2 and later and ArkType implement.

```ts
const res = await app.fetch(new Request('http://localhost/books?q=dune&limit=5'))
console.log(res.status, await res.json()) // 200 []
await app.close()
```

Next: [batteries](batteries.md).
