# @bolide/solid

Solid primitives for [`@bolide/client`](../client/README.md): live rows from shapes and optimistic mutations as signals, typed from the same definitions the server uses.

```tsx
// src/db.ts
import { createClient } from '@bolide/client'
import { electricTransport } from '@bolide/client/electric'
import { bolide } from '@bolide/solid'
import { create, toggle } from './shared/schema'

export const { createShape, createMutation, createClientStatus } = bolide(createClient({ transport: electricTransport(), mutators: [create, toggle] }))
```

```tsx
import { For, Show } from 'solid-js'
import { createMutation, createShape } from './db'
import { myTodos, toggle } from './shared/schema'

function Todos() {
  const { rows, status } = createShape(myTodos)   // typed rows, live
  const toggling = createMutation(toggle)
  return (
    <>
      <Show when={status() === 'loading'}><p>Loading…</p></Show>
      <For each={rows()}>{(t) => <label><input type="checkbox" checked={t.done} onChange={() => toggling.mutate({ id: t.id })} />{t.title}</label>}</For>
    </>
  )
}
```

- `createShape(shape)` returns `{ rows, status, dispose }` accessors. In a component (any owner) the stream runs until the owner is disposed; outside one, until you call `dispose()`. On the server it stays `loading` and starts nothing.
- `createRow(shape, id)` is an accessor of one row by primary key, or `undefined`. `id` can be a value or an accessor.
- `createMutation(mutator)` returns `{ mutate, status, error, reset }`. `mutate(input)` changes the local rows at once and returns the client's `Mutation`. `status()` is the latest call's: `idle`, `pending`, then `confirmed`, or `rejected` with a `MutationRejected` in `error()`. A rejected change is already rolled back in every shape.
- `createClientStatus()` is an accessor of `{ online, pending }`: whether the server answers and how many changes wait for it. See [offline mode](../client/README.md#offline).
- `bolide(client).client` is the client, for anything else.

Solid 1.8 and 2 are supported (a peer dependency).
