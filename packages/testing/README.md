# @bolide/testing

Helpers for testing a Bolide app with `node:test` (or any runner): requests go straight to `app.fetch`, so there is no server or port, and each test file gets its own database schema.

```ts
import { after, before, test } from 'node:test'
import { testClient, waitFor } from '@bolide/testing'
import { testDatabase } from '@bolide/testing/postgres'
import { testBrowser } from '@bolide/testing/data'
```

## `testClient(app, { origin, headers })`

A browser stand-in. `get`, `post`, `put`, `patch` and `delete` send JSON bodies, keep the cookies the app sets (and drop the ones it clears), and send an `Origin` header on unsafe requests the way a browser does, so the `Sessions` CSRF check passes. `fetch` sends any request. `cookies` is a `Map` you can read or change; `setCookie('sid=...')` adds cookies from a header value.

Sign a user in without going through a sign-in form with `UserSessions.issue` from `@bolide/auth`:

```ts
const ann = testClient(app)
ann.setCookie(await app.get(UserSessions).issue(annId))
assert.equal((await ann.get('/api/me')).status, 200)
```

## `testDatabase({ url, prefix })`

A schema of its own in the database at `url` (default `DATABASE_URL`), so test files run in parallel against one Postgres without seeing each other's rows. `sql` is a postgres.js client whose `search_path` is that schema; `close()` drops it. Needs `postgres` installed.

```ts
const db = await testDatabase()
after(() => db.close())
await migrate(db.sql, await readMigrations('migrations'))
const app = await buildApp({ sql: db.sql })
```

## `testBrowser(client, { mutators, userId, ... })`

A `@bolide/client` data client whose mutations and shape streams go through a `testClient`, so they carry its cookies: a browser tab of that user. Takes the options of `createClient` except the transport and `fetch`; `confirmTimeout` defaults to 5 s. Close it at the end of the test. Needs `@bolide/client` and `@electric-sql/client`, which an app with live data already has.

```ts
const tab = testBrowser(ann, { mutators, userId: () => annId })
const todos = tab.shape(myTodos)
todos.subscribe(() => {})
await todos.ready
await tab.mutate(addTodo, { id, title: 'Milk' }).done
```

## `waitFor(check, { timeout, interval, message })`

Resolves with the first truthy value `check` returns (a synced row, a sent mail), retrying every `interval` (10 ms) for up to `timeout` (2 s). A thrown error counts as not yet; when time runs out it rejects with `message` and the last error.
