# Modules and services

An app is a set of modules. A module provides services, exposes routes and imports other modules. A service is anything the app needs one of: a database client, a repository, a mailer. Every one of them is a plain object made by a `define*` function, and that object is also how you ask for it: there are no string tokens and no decorators.

## Services

```ts
import { createApp, defineModule, defineService, Log } from '@bolide/core'

interface Note {
  id: string
  text: string
}

export const Notes = defineService({
  name: 'Notes',
  inject: { log: Log },
  factory: ({ log }) => {
    const rows = new Map<string, Note>()
    return {
      list: () => [...rows.values()],
      add(text: string): Note {
        const note = { id: crypto.randomUUID(), text }
        rows.set(note.id, note)
        log.info('note added', { id: note.id })
        return note
      },
    }
  },
})
```

`factory` gets the services named in `inject`, already made, and returns the instance; its type is what everyone who injects `Notes` sees. `Log` is one of the services every app has, with `AppEnv` (the environment), `CurrentRequest` and `RequestLog`.

Services are singletons by default: made once at boot, in dependency order. `onInit` runs when a service and everything it depends on are ready, and `onDestroy` on `app.close()`, in reverse order. `scope: 'request'` makes one per request instead, for things like the signed-in user:

```ts
import { CurrentRequest } from '@bolide/core'

export const Locale = defineService({
  name: 'Locale',
  scope: 'request',
  inject: { request: CurrentRequest },
  factory: ({ request }) => request.headers.get('accept-language')?.split(',')[0] ?? 'en',
})
```

A singleton can't inject a request-scoped service (it would keep the first request's value forever), and the app refuses to start if one tries.

## Modules

```ts
export const NotesModule = defineModule({
  name: 'notes',
  prefix: '/notes',
  providers: [Notes, Locale],
  exports: [Notes],
})

export const ReportsModule = defineModule({
  name: 'reports',
  imports: [NotesModule], // Notes is visible here because NotesModule exports it
  providers: [
    defineService({ name: 'Report', inject: { notes: Notes }, factory: ({ notes }) => ({ count: () => notes.list().length }) }),
  ],
})
```

A module sees its own providers, what the modules it imports export, and what `global: true` modules export (the batteries, such as `cacheModule()`, are global). Everything else is private to its module. `prefix` goes in front of the module's routes.

`createApp` checks the whole graph before anything runs: a service that isn't visible where it is injected, a cycle, a service provided twice, a request-scoped service in a singleton, two routes on one path. Each one stops the app with a message that names the module and says what to change.

```ts
const app = await createApp({ modules: [NotesModule, ReportsModule] })
app.get(Notes).add('first')
await app.close()
```

## Config

Settings are a service too. `defineConfig` reads them from the environment through a schema, so they are typed and checked at boot:

```ts
import { defineConfig } from '@bolide/core'
import { z } from 'zod'

export const MailConfig = defineConfig({
  name: 'MailConfig',
  schema: z.object({
    from: z.email(),
    retries: z.coerce.number().int().min(0).default(3),
  }),
  load: (env) => ({ from: env.MAIL_FROM, retries: env.MAIL_RETRIES }),
})

export const Welcome = defineService({
  name: 'Welcome',
  inject: { config: MailConfig },
  factory: ({ config }) => ({ sender: () => config.from }), // config.retries is a number
})
```

Provide it in a module like any service (`providers: [MailConfig, Welcome]`). A missing or malformed value stops `createApp` with every problem listed, field by field, instead of failing on the first request that needs it. Tests pass their own environment with `createApp({ env: { MAIL_FROM: 'test@example.com' } })`.

## Replacing services

`override` swaps a service for the whole app, which is what tests usually want:

```ts
import { override } from '@bolide/core'

const fake: Note[] = [{ id: '1', text: 'from the test' }]
const testApp = await createApp({
  modules: [NotesModule],
  overrides: [override(Notes, { useValue: { list: () => fake, add: (text: string) => ({ id: '2', text }) } })],
})
await testApp.close()
```

`bind` does the same inside one module, to choose an implementation where it is provided (`providers: [bind(Store, { useService: RedisStore })]`); the batteries use it for their drivers. The value or service must have the same type as the one it replaces.

## Logging and tracing

Inject `Log` in services and `RequestLog` in request-scoped code, which adds the request id to every record. Each request gets one access line (method, path, route, status, time), and unexpected errors are logged with their stack. `LOG_LEVEL` and `LOG_FORMAT` set the level and the format (`json` in production, readable lines otherwise). For tracing with OpenTelemetry, see the [core README](../../packages/core/README.md#tracing).

Next: [routes](routes.md).
