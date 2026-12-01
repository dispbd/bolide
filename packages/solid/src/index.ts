import { createSignal, getOwner, onCleanup, type Accessor } from 'solid-js'
import type { Client, ClientStatus, Mutation, MutationRejected, ShapeStatus } from '@bolide/client'
import type { AnyMutator, AnyShape, MutatorInput, ShapeRow } from '@bolide/data'

export interface ShapeState<R> {
  /** Synced rows with pending changes applied. A new array when something changes. */
  rows: Accessor<readonly R[]>
  status: Accessor<ShapeStatus>
}

export interface MutationState<M extends AnyMutator> {
  /** Applies the change locally at once and sends it. The returned mutation's `done` settles as the server answers. */
  mutate(input: MutatorInput<M>): Mutation
  /** The latest call's state: `pending` until the server confirms (`confirmed`) or refuses it (`rejected`). */
  status: Accessor<'idle' | 'pending' | 'confirmed' | 'rejected'>
  /** Why the latest call was refused. Its change is already rolled back. */
  error: Accessor<MutationRejected | undefined>
  /** Back to `idle`, e.g. after showing an error. */
  reset(): void
}

export interface Bolide {
  /** The client, for anything else (`client.pending()`, for instance). */
  readonly client: Client
  /**
   * The live rows of a shape. In a component (or any owner) the stream runs until the owner is disposed; outside
   * one it runs until the returned `dispose()` is called.
   */
  createShape<S extends AnyShape>(shape: S): ShapeState<ShapeRow<S>> & { dispose(): void }
  /** One row of a shape by its primary key (a value or an accessor), or undefined while it isn't there. */
  createRow<S extends AnyShape>(shape: S, id: string | number | undefined | Accessor<string | number | undefined>): Accessor<ShapeRow<S> | undefined>
  /** Calls a mutator and tracks its latest call. Every shape already shows the change. */
  createMutation<M extends AnyMutator>(mutator: M): MutationState<M>
  /** Whether the server is reachable and how many changes it hasn't confirmed yet, e.g. for an "offline, 3 unsaved" badge. */
  createClientStatus(): Accessor<ClientStatus>
}

// Server rendering runs a component once: it must not start a stream that nothing would stop.
const inBrowser = () => typeof window !== 'undefined'

/** Ends `off` with the current owner, if there is one. */
function tie(off: () => void) {
  if (getOwner()) onCleanup(off)
}

/**
 * Solid primitives bound to `client`, for Solid 1.8 and 2. Make them once, next to the client:
 *
 * ```ts
 * export const { createShape, createMutation } = bolide(createClient({ transport: electricTransport(), mutators }))
 * ```
 */
export function bolide(client: Client): Bolide {
  function createShape<S extends AnyShape>(shape: S) {
    const view = client.shape(shape)
    const browser = inBrowser()
    const [rows, setRows] = createSignal<readonly ShapeRow<S>[]>(browser ? (view.rows() as readonly ShapeRow<S>[]) : [])
    const [status, setStatus] = createSignal<ShapeStatus>(browser ? view.status : 'loading')
    const off = browser
      ? view.subscribe(() => {
          setRows(() => view.rows() as readonly ShapeRow<S>[])
          setStatus(view.status)
        })
      : () => {}
    tie(off)
    return { rows, status, dispose: off }
  }
  return {
    client,
    createShape,
    createRow(shape, id) {
      const { rows } = createShape(shape)
      const pk = shape.table.primaryKey as string
      const want = typeof id === 'function' ? id : () => id
      return () => {
        const key = want()
        return key === undefined ? undefined : rows().find((r) => (r as Record<string, unknown>)[pk] === key)
      }
    },
    createMutation(mutator) {
      const [status, setStatus] = createSignal<'idle' | 'pending' | 'confirmed' | 'rejected'>('idle')
      const [error, setError] = createSignal<MutationRejected>()
      let latest = 0
      return {
        status,
        error,
        mutate(input) {
          const m = client.mutate(mutator, input)
          const n = ++latest
          setStatus('pending')
          setError(undefined)
          m.done.then(
            () => void (latest === n && setStatus('confirmed')),
            (e: MutationRejected) => {
              if (latest !== n) return
              setStatus('rejected')
              setError(() => e)
            },
          )
          return m
        },
        reset() {
          latest++
          setStatus('idle')
          setError(undefined)
        },
      }
    },
    createClientStatus() {
      const [status, setStatus] = createSignal(client.status())
      if (inBrowser()) tie(client.subscribeStatus(() => setStatus(client.status())))
      return status
    },
  }
}
