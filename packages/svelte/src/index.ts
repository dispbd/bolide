import { derived, readable, writable, type Readable } from 'svelte/store'
import type { Client, ClientStatus, Mutation, MutationRejected, ShapeStatus } from '@bolide/client'
import type { AnyMutator, AnyShape, MutatorInput, ShapeRow } from '@bolide/data'

export interface ShapeState<R> {
  /** Synced rows with pending changes applied. A new array when something changes. */
  readonly rows: readonly R[]
  readonly status: ShapeStatus
}

export interface MutationState {
  /** The latest call's state: `pending` until the server confirms (`confirmed`) or refuses it (`rejected`). */
  readonly status: 'idle' | 'pending' | 'confirmed' | 'rejected'
  /** Why the latest call was refused. Its change is already rolled back. */
  readonly error: MutationRejected | undefined
}

export interface MutationStore<M extends AnyMutator> extends Readable<MutationState> {
  /** Applies the change locally at once and sends it. The returned mutation's `done` settles as the server answers. */
  mutate(input: MutatorInput<M>): Mutation
  /** Back to `idle`, e.g. after showing an error. */
  reset(): void
}

export interface Bolide {
  /** The client, for anything else (`client.pending()`, for instance). */
  readonly client: Client
  /** The live rows of a shape. The stream runs while something subscribes (`$todos` in a component). */
  shape<S extends AnyShape>(shape: S): Readable<ShapeState<ShapeRow<S>>>
  /** One row of a shape by its primary key (a value or a store of one), or undefined while it isn't there. */
  row<S extends AnyShape>(shape: S, id: string | number | undefined | Readable<string | number | undefined>): Readable<ShapeRow<S> | undefined>
  /** Calls a mutator and tracks its latest call. Every shape store already shows the change. */
  mutation<M extends AnyMutator>(mutator: M): MutationStore<M>
  /** Whether the server is reachable and how many changes it hasn't confirmed yet, e.g. for an "offline, 3 unsaved" badge. */
  status: Readable<ClientStatus>
}

// Server rendering subscribes to a store for one render and drops it: it must not start a stream for that.
const inBrowser = () => typeof window !== 'undefined'

/**
 * Svelte stores bound to `client`, for Svelte 4 and 5 alike. Make them once, next to the client:
 *
 * ```ts
 * // src/lib/db.ts
 * export const db = bolide(createClient({ transport: electricTransport(), mutators }))
 * ```
 */
export function bolide(client: Client): Bolide {
  const status = readable(client.status(), (set) => {
    if (!inBrowser()) return
    set(client.status())
    return client.subscribeStatus(() => set(client.status()))
  })
  function shape<S extends AnyShape>(shape: S): Readable<ShapeState<ShapeRow<S>>> {
    const view = client.shape(shape)
    const now = () => ({ rows: view.rows() as readonly ShapeRow<S>[], status: view.status })
    return readable<ShapeState<ShapeRow<S>>>({ rows: [], status: 'loading' }, (set) => {
      if (!inBrowser()) return
      set(now())
      return view.subscribe(() => set(now()))
    })
  }
  // Methods that don't need `this`, so `const { shape, mutation } = db` works.
  return {
    client,
    status,
    shape,
    row(of, id) {
      const rows = shape(of)
      const pk = of.table.primaryKey as string
      const ids: Readable<string | number | undefined> = typeof id === 'object' && id !== null ? id : readable(id)
      return derived([rows, ids], ([{ rows }, want]) => (want === undefined ? undefined : rows.find((r) => (r as Record<string, unknown>)[pk] === want)))
    },
    mutation<M extends AnyMutator>(mutator: M): MutationStore<M> {
      const state = writable<MutationState>({ status: 'idle', error: undefined })
      let latest = 0
      return {
        subscribe: state.subscribe,
        mutate(input) {
          const m = client.mutate(mutator, input)
          const n = ++latest
          state.set({ status: 'pending', error: undefined })
          m.done.then(
            () => void (latest === n && state.set({ status: 'confirmed', error: undefined })),
            (e: MutationRejected) => void (latest === n && state.set({ status: 'rejected', error: e })),
          )
          return m
        },
        reset() {
          latest++
          state.set({ status: 'idle', error: undefined })
        },
      }
    },
  }
}
