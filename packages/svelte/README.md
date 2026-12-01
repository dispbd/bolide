# @bolide/svelte

Svelte stores for [`@bolide/client`](../client/README.md): live rows from shapes and optimistic mutations, typed from the same definitions the server uses. They are plain `svelte/store` stores, so they work in Svelte 4 and 5 and need nothing from the compiler.

```ts
// src/lib/db.ts
import { createClient } from '@bolide/client'
import { electricTransport } from '@bolide/client/electric'
import { bolide } from '@bolide/svelte'
import { create, toggle } from '../shared/schema'

export const db = bolide(createClient({ transport: electricTransport(), mutators: [create, toggle] }))
```

```svelte
<script>
  import { db } from '$lib/db'
  import { myTodos, toggle } from '../shared/schema'

  const todos = db.shape(myTodos)        // typed rows, live
  const toggling = db.mutation(toggle)
</script>

{#if $todos.status === 'loading'}<p>Loading…</p>{/if}
{#each $todos.rows as t (t.id)}
  <label><input type="checkbox" checked={t.done} onchange={() => toggling.mutate({ id: t.id })} />{t.title}</label>
{/each}
{#if $toggling.error}<p>{$toggling.error.message}</p>{/if}
```

- `db.shape(shape)` is a store of `{ rows, status }`. The stream starts with the first subscriber (`$todos` in a component) and stops with the last. On the server it stays `{ rows: [], status: 'loading' }` and starts nothing.
- `db.row(shape, id)` is one row by primary key, or `undefined`. `id` can be a value or a store.
- `db.mutation(mutator)` is a store of `{ status, error }` with `mutate(input)` and `reset()`. `mutate` changes the local rows at once and returns the client's `Mutation`. `status` is the latest call's: `idle`, `pending`, then `confirmed`, or `rejected` with a `MutationRejected` in `error`. A rejected change is already rolled back in every shape.
- `db.status` is a store of `{ online, pending }`: whether the server answers and how many changes wait for it. See [offline mode](../client/README.md#offline).
- `db.client` is the client, for anything else.

The methods don't use `this`, so `export const { shape, mutation } = db` works too.

With SvelteKit's server rendering, make the client in the browser only (`browser` from `$app/environment`) or keep `db` in a module that only the browser imports: one client per browser tab is the model.

Svelte 4 and 5 are supported (a peer dependency).
