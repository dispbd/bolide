# Getting started

You need Node.js 22 (or 20.19 and later). For the apps with live data, Postgres 16 as well, which `docker compose` can start for you.

## Two kinds of project

```bash
npx @bolide/cli create my-api                    # an API: one module, config, a test, OpenAPI
npx @bolide/cli create my-app --template react   # shared todo lists with live data; or vue, svelte, solid
```

Until the packages are published, make projects from a checkout of this repository with `--local`, which links them to its packages: `node path/to/bolide/packages/cli/bin/bolide.mjs create my-api --local path/to/bolide`.

## The API project

```bash
cd my-api
npm install
npm run dev        # restarts on changes; the OpenAPI document is at http://localhost:3000/openapi.json
npm test
```

```text
src/
  app.ts                 the modules, and buildApp() for main.ts and the tests
  config.ts              typed settings from the environment
  main.ts                starts the server
  users/
    users.service.ts     a service: the users, in memory for now
    users.module.ts      the users module: its routes and what it provides
test/users.test.ts       calls the app with fetch, no server needed
```

A route is a plain object with its method, path, input schemas and handler. Here is one more for `users.module.ts`, renaming a user:

```ts
import { defineModule, defineRoute, defineService, HttpError } from '@bolide/core'
import { z } from 'zod'

export const Users = defineService({
  name: 'Users',
  factory: () => {
    const rows = new Map<string, { id: string; name: string }>()
    return {
      find: (id: string) => rows.get(id),
      rename: (id: string, name: string) => {
        const user = rows.get(id)
        if (user) user.name = name
        return user
      },
    }
  },
})

const rename = defineRoute({
  method: 'PATCH',
  path: '/:id',
  summary: 'Rename a user',
  params: z.object({ id: z.uuid() }),
  body: z.object({ name: z.string().min(1) }),
  inject: { users: Users },
  handler: ({ params, body }, { users }) => users.rename(params.id, body.name) ?? Promise.reject(new HttpError(404, 'user not found')),
})

export const UsersModule = defineModule({ name: 'users', prefix: '/users', providers: [Users], routes: [rename] })
```

`params` and `body` are typed from their schemas, and `users` from the service's `factory`. A request with a bad id or an empty name gets a 400 that says which field is wrong, before the handler runs. Any [Standard Schema](https://standardschema.dev) library works: zod here, Valibot in the todos app.

Tests build the app and call `app.fetch` with a `Request`, so they need no port and no server:

```ts
import { createApp } from '@bolide/core'
import assert from 'node:assert/strict'
import { test } from 'node:test'

test('renaming someone who is not there is a 404', async () => {
  const app = await createApp({ modules: [UsersModule], env: { LOG_LEVEL: 'warn' } })
  try {
    const res = await app.fetch(
      new Request('http://test/users/00000000-0000-4000-8000-000000000000', {
        method: 'PATCH',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Ann' }),
      }),
    )
    assert.equal(res.status, 404)
  } finally {
    await app.close()
  }
})
```

Next: [modules and services](modules.md), then [routes](routes.md).

## The todos app

```bash
cd my-app
npm install
docker compose up -d postgres   # or set DATABASE_URL to a Postgres of your own
npm run dev                     # http://localhost:3000, with hot reload for the page and the server
```

Open it in two tabs and add a todo: the first tab shows it at once, the second a moment later. A private window is another user; **Share** gives it a link to the list.

```text
src/
  shared/schema.ts   tables, shapes (who may read what) and mutators (every change), for the server and the browser
  client/            the UI (React, Vue, Svelte or Solid), served by Vite
  app.ts             the app: the data module and who the user is
  server.ts          the server entry for Vite and for the production build
  user.ts            an anonymous user per browser, in a cookie
migrations/          plain SQL, applied in order
index.html, vite.config.ts
Dockerfile, docker-compose.yml
```

The same server runs under all four UIs. [Live data](live-data.md) explains the schema, the mutators and the client; [deployment](deployment.md) covers `npm run build` and the Docker image.
