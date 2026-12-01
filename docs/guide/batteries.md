# Batteries

The batteries are separate packages that plug into an app as modules: sessions, a cache, background jobs, mail, files and translations. Each one is global (every module can inject what it provides), starts with an in-memory driver for development and tests, and takes a production driver when you are ready. This page puts them together in one small sign-up flow; each package's README has the full reference.

```bash
npm i @bolide/auth @bolide/cache @bolide/queue @bolide/mail @bolide/storage @bolide/i18n
```

## Translations

[`@bolide/i18n`](../../packages/i18n/README.md) types messages from the default catalog, so a wrong key or a missing argument is a compile error. `T` translates into the request's locale (from `?lang=`, a `lang` cookie or `Accept-Language`); `i18n.in(locale)` works outside requests, in jobs:

```ts
import { defineI18n } from '@bolide/i18n'

export const { i18nModule, T, i18n } = defineI18n({
  defaultLocale: 'en',
  messages: { welcome: { subject: 'Welcome, {email}!', body: 'You signed up on {date, date}.' } },
  translations: { ru: { welcome: { subject: 'Добро пожаловать, {email}!', body: 'Вы зарегистрировались {date, date}.' } } },
})
```

## Auth

[`@bolide/auth`](../../packages/auth/README.md) keeps a session in a cookie, hashes passwords with scrypt, checks `Origin` against CSRF and has an `authenticated` guard. Users stay in your own code:

```ts
import { authenticated, authModule, CurrentSession, hashPassword, Sessions, verifyPassword } from '@bolide/auth'
import { createApp, defineModule, defineRoute, defineService, HttpError } from '@bolide/core'
import { z } from 'zod'

interface User {
  id: string
  email: string
  passwordHash: string
  locale: string
}

const Users = defineService({
  name: 'Users',
  factory: () => {
    const rows = new Map<string, User>()
    return {
      byEmail: (email: string) => [...rows.values()].find((u) => u.email === email),
      find: (id: string) => rows.get(id),
      add: (user: User) => void rows.set(user.id, user),
      count: () => rows.size,
    }
  },
})

const credentials = z.object({ email: z.email(), password: z.string().min(8) })

const signUp = defineRoute({
  method: 'POST',
  path: '/signup',
  body: credentials,
  status: 201,
  inject: { users: Users, session: CurrentSession, queue: Queue, t: T },
  handler: async ({ body }, { users, session, queue, t }) => {
    if (users.byEmail(body.email)) throw new HttpError(409, 'that email is taken')
    const user = { id: crypto.randomUUID(), email: body.email, passwordHash: await hashPassword(body.password), locale: t.locale }
    users.add(user)
    await session.login(user.id)
    await queue.enqueue(Welcome, { userId: user.id })
    return { id: user.id }
  },
})

const logIn = defineRoute({
  method: 'POST',
  path: '/login',
  body: credentials,
  inject: { users: Users, session: CurrentSession },
  handler: async ({ body }, { users, session }) => {
    const user = users.byEmail(body.email)
    if (!user || !(await verifyPassword(body.password, user.passwordHash))) throw new HttpError(401, 'wrong email or password')
    await session.login(user.id)
  },
})

const me = defineRoute({
  method: 'GET',
  path: '/me',
  use: [authenticated], // 401 when nobody is signed in
  inject: { session: CurrentSession, users: Users },
  handler: (_ctx, { session, users }) => ({ email: users.find(session.userId!)?.email }),
})
```

`authModule()` provides `CurrentSession`, and the `Sessions` middleware, added app-wide, writes the cookie and refuses cross-site writes (see the app at the end). Sessions are kept in memory by default; `redisStore(client)` from `@bolide/cache` keeps them in Redis.

## Jobs and mail

[`@bolide/queue`](../../packages/queue/README.md) runs background jobs inside the app, with typed payloads, retries, timeouts and cron schedules. [`@bolide/mail`](../../packages/mail/README.md) sends mail through SMTP or an HTTP API, and checks each message before it does. A job that sends the welcome mail:

```ts
import { Mailer, mailModule, memoryTransport } from '@bolide/mail'
import { defineJob, defineSchedule, Queue, queueModule } from '@bolide/queue'

const Welcome = defineJob({
  name: 'welcome',
  schema: z.object({ userId: z.uuid() }),
  inject: { users: Users, mailer: Mailer },
  retries: 5,
  handler: async ({ userId }, { users, mailer }) => {
    const user = users.find(userId)
    if (!user) return
    const t = i18n.in(user.locale)
    await mailer.send({ to: user.email, subject: t.t('welcome.subject', { email: user.email }), text: t.t('welcome.body', { date: new Date() }) })
  },
})

const Cleanup = defineJob({ name: 'cleanup', handler: () => {} })
```

The job's services must be visible to the queue's module, so `Users` lives in a module that exports it. Jobs run at least once (a process that dies mid-job runs it again later), so make them safe to repeat. With `postgresQueue(sql)` the messages live in Postgres and any number of instances share them. In development, `consoleTransport()` prints mail instead of sending it; `memoryTransport()` keeps it for tests.

## Cache and files

[`@bolide/cache`](../../packages/cache/README.md) has `get`, `set` and, most useful, `wrap`: the cached value, or the loader's result, with concurrent misses sharing one load. [`@bolide/storage`](../../packages/storage/README.md) stores files in memory, on disk or in S3-compatible services, reads uploads and serves them safely:

```ts
import { Cache, cacheModule } from '@bolide/cache'
import { readUpload, Storage, storageModule } from '@bolide/storage'

const stats = defineRoute({
  method: 'GET',
  path: '/stats',
  inject: { cache: Cache, users: Users },
  // Counted at most once a minute, however many ask.
  handler: (_ctx, { cache, users }) => cache.wrap('stats', async () => ({ users: users.count() }), { ttl: '1m' }),
})

const avatar = defineRoute({
  method: 'PUT',
  path: '/me/avatar',
  use: [authenticated],
  inject: { storage: Storage, session: CurrentSession },
  handler: async ({ request }, { storage, session }) => {
    const file = await readUpload(request, { maxSize: 2_000_000, types: ['image/png', 'image/jpeg'] })
    await storage.put(`avatars/${session.userId}`, file)
  },
})

const showAvatar = defineRoute({
  method: 'GET',
  path: '/avatars/:id',
  params: z.object({ id: z.uuid() }),
  inject: { storage: Storage },
  handler: ({ params }, { storage }) => storage.response(`avatars/${params.id}`), // 404 when missing
})
```

## The app

```ts
const transport = memoryTransport()

const UsersModule = defineModule({ name: 'users', providers: [Users], exports: [Users] })
const AccountModule = defineModule({ name: 'account', imports: [UsersModule], routes: [signUp, logIn, me, stats, avatar, showAvatar] })

const app = await createApp({
  modules: [
    authModule(),
    cacheModule({ ttl: '5m' }),
    storageModule(), // memory; diskStorage(dir) or s3Storage({ ... }) in production
    mailModule({ transport, from: 'Books <noreply@books.example>' }),
    queueModule({ jobs: [Welcome, Cleanup], schedules: [defineSchedule({ cron: '@daily', job: Cleanup })], imports: [UsersModule] }),
    i18nModule,
    UsersModule,
    AccountModule,
  ],
  use: [Sessions],
})

const res = await app.fetch(
  new Request('http://localhost/signup', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'accept-language': 'ru' },
    body: JSON.stringify({ email: 'ann@example.com', password: 'correct horse' }),
  }),
)
await app.get(Queue).idle()
console.log(res.status, transport.sent[0]?.subject) // 201 Добро пожаловать, ann@example.com!
await app.close()
```

Next: [live data](live-data.md).
