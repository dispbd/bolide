# Live data

With `@bolide/data` and `@bolide/client`, the browser keeps a local copy of the rows it may see, a change shows in the UI the moment the user makes it, and the server checks it again before it counts. If the server refuses, the change is rolled back; if it agrees, every other tab that sees those rows gets it within a moment.

It rests on three kinds of definitions, in a file that the server and the browser both import:

- **tables**: columns and their types, from which come row types, validation and SQL;
- **shapes**: which rows of a table a user may read, decided on the server;
- **mutators**: every change the UI can make, written once and run twice, in the browser for the instant answer and on the server for real.

The starters (`bolide create my-app --template react`) are a complete app built this way. This page builds a smaller one: notes that only their author sees.

## The schema

```ts
// src/shared/schema.ts
import { defineMutator, defineShape, defineTable, MutatorError, t } from '@bolide/data'
import * as v from 'valibot'

export const notes = defineTable('notes', {
  id: t.uuid().primaryKey(),
  ownerId: t.uuid(),
  text: t.text(),
  pinned: t.boolean().default(false),
  createdAt: t.timestamp().defaultNow(),
})

// Each user reads their own notes. The browser asks for the shape by name; it can't change the rule.
export const myNotes = defineShape('notes.mine', notes, {
  where: ({ userId }) => (userId ? { ownerId: userId } : false),
})

const id = v.pipe(v.string(), v.uuid())

export const addNote = defineMutator({
  name: 'notes.add',
  // The browser picks the id, so the row has its final key from the start.
  input: v.object({ id, text: v.pipe(v.string(), v.trim(), v.minLength(1, 'write something')) }),
  async run({ tx, input, userId }) {
    if (!userId) throw new MutatorError('forbidden', 'sign in first')
    await tx.insert(notes, { ...input, ownerId: userId })
  },
})

export const pinNote = defineMutator({
  name: 'notes.pin',
  input: v.object({ id }),
  async run({ tx, input, userId }) {
    const note = await tx.get(notes, input.id)
    if (!note || note.ownerId !== userId) throw new MutatorError('not_found', 'no such note')
    await tx.update(notes, note.id, { pinned: !note.pinned })
  },
})

export const mutators = [addNote, pinNote]
```

A mutator's `run` gets a transaction with `get`, `insert`, `update` and `delete`, typed by the table, and `side` (`'client'` or `'server'`) for the checks only the server can make. A `MutatorError` refuses the change: `not_found`, `forbidden`, `invalid_input` and `conflict` become 404, 403, 400 and 409. Rules can also read other tables (a todo is visible to the members of its list): see `query()` in the [data README](../../packages/data/README.md#rules-that-read-other-tables) and the starters' `schema.ts`.

## The server

```ts
// src/app.ts
import { authModule, CurrentSession, Sessions } from '@bolide/auth'
import { createApp, defineModule, defineService } from '@bolide/core'
import { dataModule, replicationSync } from '@bolide/data/server'
import postgres from 'postgres'

/** The signed-in user, for the rules and the mutators. */
const UserId = defineService({ name: 'UserId', scope: 'request', inject: { session: CurrentSession }, factory: ({ session }) => session.userId })
// Global, so the data module can see it.
const UserModule = defineModule({ name: 'user', global: true, providers: [UserId], exports: [UserId] })

export async function buildApp(url: string) {
  const sql = postgres(url, { onnotice: () => {} })
  return createApp({
    modules: [
      authModule(), // and routes to sign up and log in, as in the batteries page
      UserModule,
      dataModule({ sql, tables: [notes], mutators, shapes: [myNotes], sync: replicationSync(sql, { url }), userId: UserId }),
    ],
    use: [Sessions],
    health: true,
  })
}
```

`dataModule` serves `POST /api/data/mutate`, which runs a mutator in a transaction, and `GET /api/data/shape/:name`, which streams a shape's rows and then its changes. It refuses a mutator or shape it wasn't given, and runs the shape's `where` for every request with the user from `userId`.

The `sync` option says where changes come from:

| Source | Needs | |
|---|---|---|
| `replicationSync(sql, { url })` | Postgres with `wal_level=logical` | Reads the write-ahead log in the app. No extra service, and writers don't wait. The default choice. |
| `postgresSync(sql)` | any Postgres | A trigger writes each change to a log table. Fine for development; writes to synced tables wait for each other. |
| `electric({ url })` | an [Electric](https://electric-sql.com) service | For many readers of the same rows. Rules that read other tables aren't supported. |
| `shapeline({ url, secret })` | a [shapeline](https://github.com/dispbd/shapeline) service, Postgres with `wal_level=logical` | A sync service in Rust: one replication slot for every app instance, thousands of live clients per core. Follows rules that read other tables, and sends the rows a change to them moves in or out. |

[ADR 0002](../adr/0002-sync-sources.md) has the measurements. The starters pick `replicationSync` when the database allows it and `postgresSync` otherwise.

`shapeline()` and `electric()` proxy the browser's requests through the app, so the read rules still decide what each user gets; keep the service off the public network and give it a `SECRET` (sent as `Authorization: Bearer`). Run shapeline next to the app on the same database:

```bash
git clone https://github.com/dispbd/shapeline && docker build -t shapeline shapeline
docker run -e DATABASE_URL=postgres://... -e SECRET=... -p 3100:3100 shapeline
```

and pass `sync: shapeline({ url: 'http://shapeline:3100', secret: process.env.SHAPELINE_SECRET })`. Its own docs cover [deployment](https://github.com/dispbd/shapeline/blob/main/docs/deploy.md) and [benchmarks](https://github.com/dispbd/shapeline/blob/main/docs/benchmark.md). It also serves MongoDB, but Bolide's rules compile to SQL, so from Bolide it is Postgres only.

The tables come from migrations: plain SQL files in `migrations/`, applied in order by `migrate(sql, await readMigrations('migrations'))` (the starters do it at start) or `npx bolide db migrate`. `npx bolide db sql` prints `CREATE TABLE` statements for the tables of the schema file (`bolide.schema` in `package.json`), to start a new migration from.

## The browser

```tsx
// src/client/main.tsx
import { bolideTransport, createClient } from '@bolide/client'
import { indexedDbStorage } from '@bolide/client/idb'
import { BolideProvider, useClientStatus, useMutation, useShape } from '@bolide/react'
import { useState, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'

const client = createClient({
  transport: bolideTransport(), // shapes from the app's /api/data/shape/:name, changes for all of them over one /api/data/live
  mutators,
  userId: () => currentUserId, // for the optimistic runs; the server uses its own session
  storage: indexedDbStorage(), // see the offline page
})

function Notes() {
  const { rows, status } = useShape(myNotes)
  const add = useMutation(addNote)
  const pin = useMutation(pinNote)
  const sync = useClientStatus()
  const [text, setText] = useState('')

  const submit = (e: FormEvent) => {
    e.preventDefault()
    add.mutate({ id: crypto.randomUUID(), text }) // in the list at once
    setText('')
  }

  if (status === 'loading') return <p>Loading…</p>
  return (
    <form onSubmit={submit}>
      <input value={text} onChange={(e) => setText(e.target.value)} />
      {add.status === 'rejected' && <p>Not saved: {add.error.message}</p>}
      <ul>
        {rows.map((n) => (
          <li key={n.id} onClick={() => pin.mutate({ id: n.id })}>
            {n.pinned ? '📌 ' : ''}
            {n.text}
          </li>
        ))}
      </ul>
      {!sync.online && <p>Offline: {sync.pending} changes waiting</p>}
    </form>
  )
}

let currentUserId: string | undefined
createRoot(document.getElementById('root')!).render(
  <BolideProvider client={client}>
    <Notes />
  </BolideProvider>,
)
```

What happens on `add.mutate(...)`:

1. The input is checked with the mutator's schema, and `run` executes against the local rows. The new note shows in `rows` at once.
2. The mutation goes to the server with a uuid of its own. A lost connection or a 5xx is retried with backoff, and the uuid makes sure the server applies it once.
3. The server runs the mutator again in a transaction, with its own user, and answers with the transaction id.
4. The browser keeps its optimistic copy until that transaction arrives on the shape's stream, so the row doesn't flicker. If the server refused, the copy is dropped, `add.status` is `rejected` and `add.error` says why.

Rows from the server always win: whenever they arrive, the pending mutations are run again on top of them, like a rebase.

### Other UI libraries

The adapters have the same three pieces, in each library's own form, typed from the same definitions:

| | Rows | Changes | Status |
|---|---|---|---|
| React (`@bolide/react`) | `useShape(myNotes)` | `useMutation(addNote)` | `useClientStatus()` |
| Vue (`@bolide/vue`) | `useShape(myNotes)`, refs | `useMutation(addNote)` | `useClientStatus()` |
| Svelte (`@bolide/svelte`) | `db.shape(myNotes)`, a store | `db.mutation(addNote)` | `db.status` |
| Solid (`@bolide/solid`) | `createShape(myNotes)`, signals | `createMutation(addNote)` | `createClientStatus()` |

```svelte
<script lang="ts">
  import { addNote, myNotes } from '../shared/schema.ts'
  import { db } from './db.ts' // export const db = bolide(createClient({ ... }))

  const notes = db.shape(myNotes)
  const add = db.mutation(addNote)
  let text = $state('')
</script>

<form onsubmit={(e) => { e.preventDefault(); add.mutate({ id: crypto.randomUUID(), text }); text = '' }}>
  <input bind:value={text} />
</form>
{#each $notes.rows as n (n.id)}<p>{n.text}</p>{/each}
```

The starters for [Vue](../../packages/cli/starters/vue), [Svelte](../../packages/cli/starters/svelte) and [Solid](../../packages/cli/starters/solid) are the full app in each one.

Next: [offline](offline.md).
