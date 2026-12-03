import type { StandardSchemaV1 } from '@standard-schema/spec'
import type { AnyTable, Row } from './table.ts'

/** A comparison on one column. A plain value means equality; `null` means IS NULL. */
export type Condition<V> = V | null | { in: readonly V[] | Query<V> } | { ne: V | null } | { gt: V } | { gte: V } | { lt: V } | { lte: V }

/** One column of the rows of another table that match `where`: the list for `{ in: query(...) }`. */
export interface Query<V = unknown> {
  readonly kind: 'query'
  readonly table: AnyTable
  readonly column: string
  readonly where: Where<AnyTable>
  /** Type carrier for the column's values; undefined at run time. */
  readonly $value?: V
}

/**
 * Rows of another table, for a rule like "todos of the lists I'm a member of":
 *
 * ```ts
 * defineShape('todos.shared', todos, {
 *   where: ({ userId }) => (userId ? { listId: { in: query(members, 'listId', { userId }) } } : false),
 * })
 * ```
 *
 * When a `members` row of that user changes, clients of the shape load it again, so todos appear and vanish
 * as the user joins and leaves lists. Needs `replicationSync()` or `postgresSync()`.
 */
export function query<T extends AnyTable, K extends keyof Row<T> & string>(table: T, column: K, where: Where<T> = {}): Query<Exclude<Row<T>[K], null>> {
  if (!Object.hasOwn(table.columns, column)) throw new TypeError(`query(${table.name}): no column "${column}".`)
  return Object.freeze({ kind: 'query', table, column, where: where as Where<AnyTable> })
}

/** Whether `v` is a `query(...)`. */
export const isQuery = (v: unknown): v is Query => typeof v === 'object' && v !== null && (v as { kind?: unknown }).kind === 'query'

/** Conditions on columns, joined with AND: `{ ownerId: userId, done: false }`. */
export type Where<T extends AnyTable> = { [K in keyof Row<T>]?: Condition<Exclude<Row<T>[K], null>> }

export type ShapeContext<P = undefined> = {
  /** The signed-in user's id from `dataModule({ userId })`, or undefined. */
  userId: string | undefined
} & (0 extends 1 & P // any: a shape of any kind
  ? { params: any }
  : [P] extends [undefined]
  ? { params?: undefined }
  : {
      /** The shape's `params`, checked by its schema: which board, which list. */
      params: P
    })

export interface Shape<N extends string = string, T extends AnyTable = AnyTable, K extends keyof Row<T> = keyof Row<T>, P = undefined> {
  readonly kind: 'shape'
  readonly name: N
  readonly table: T
  /** The columns the browser gets; always includes the primary key. */
  readonly columns: readonly K[]
  /**
   * Which rows a request may read. Runs on the server for every request. Return `false` to refuse (403),
   * for example when nobody is signed in.
   */
  readonly where: (ctx: ShapeContext<P>) => Where<T> | false
  /** The schema of the shape's params, when it takes any. */
  readonly params: StandardSchemaV1 | undefined
  /** On a shape made by `with(params)`: the params it was given, and the shape it came from. */
  readonly args?: unknown
  readonly of?: AnyShapeDefinition
  /** Type carrier for the rows the browser holds; undefined at run time. */
  readonly $row: Pick<Row<T>, K | T['primaryKey']>
}

/**
 * A shape that takes params, such as the cards of one board. The browser syncs `cards.with({ boardId })`;
 * the server checks the params with the schema and passes them to the rule.
 */
export interface ParamShape<N extends string, T extends AnyTable, K extends keyof Row<T>, In, Out> extends Shape<N, T, K, Out> {
  readonly params: StandardSchemaV1<In, Out>
  /** This shape for these params. The same params give the same object, so it can be passed to hooks as is. */
  with(params: In): Shape<N, T, K>
}

/** A shape the browser can sync: one without params, or one made by `with(params)`. */
export type AnyShape = Shape<string, AnyTable, any>
/** Any shape as defined, with params or without: what `dataModule({ shapes })` takes. */
export type AnyShapeDefinition = Shape<string, AnyTable, any, any>
export type ShapeRow<S extends AnyShape> = S['$row']

export interface ShapeOptions<T extends AnyTable, K extends keyof Row<T>, P = undefined> {
  /** Rows a request may read. Default: every row, to everyone. */
  where?: (ctx: ShapeContext<P>) => Where<T> | false
  /** Columns to send. Default: all. Leave out what the browser must not see (password hashes, internal notes). */
  columns?: readonly K[]
}

const shapeName = /^[A-Za-z][\w-]*(\.[A-Za-z][\w-]*)*$/

/**
 * A set of rows the browser keeps in sync. The browser asks for a shape by name; it never sends a table or a filter,
 * so read rules live on the server, next to the data.
 *
 * ```ts
 * export const myTodos = defineShape('todos.mine', todos, {
 *   where: ({ userId }) => (userId ? { ownerId: userId } : false),
 * })
 *
 * // With params: the browser syncs `boardCards.with({ boardId })`.
 * export const boardCards = defineShape('cards.ofBoard', cards, {
 *   params: v.object({ boardId: v.string() }),
 *   where: ({ userId, params }) => (userId ? { boardId: params.boardId, ...memberOf(userId) } : false),
 * })
 * ```
 */
export function defineShape<const N extends string, T extends AnyTable, PS extends StandardSchemaV1, K extends keyof Row<T> = keyof Row<T>>(
  name: N,
  table: T,
  options: ShapeOptions<T, K, StandardSchemaV1.InferOutput<PS>> & { params: PS },
): ParamShape<N, T, K, StandardSchemaV1.InferInput<PS>, StandardSchemaV1.InferOutput<PS>>
export function defineShape<const N extends string, T extends AnyTable, K extends keyof Row<T> = keyof Row<T>>(name: N, table: T, options?: ShapeOptions<T, K>): Shape<N, T, K>
export function defineShape(name: string, table: AnyTable, options: ShapeOptions<AnyTable, string, any> & { params?: StandardSchemaV1 } = {}): AnyShapeDefinition {
  if (!shapeName.test(name)) throw new TypeError(`shape name "${name}" must be dotted words like "todos.mine".`)
  const keys = Object.keys(table.columns)
  const columns = (options.columns ?? keys) as readonly string[]
  for (const c of columns) if (!keys.includes(c)) throw new TypeError(`shape "${name}": ${table.name} has no column "${c}".`)
  const params = options.params
  if (params !== undefined && typeof params['~standard']?.validate !== 'function') throw new TypeError(`shape "${name}": params must be a schema (any Standard Schema, e.g. from zod or valibot).`)
  const withKey = columns.includes(table.primaryKey) ? columns : [table.primaryKey, ...columns]
  const where = options.where ?? (() => ({}))
  const shape = { kind: 'shape', name, table, columns: withKey, where, params } as Record<string, unknown>
  if (params) {
    const made = new Map<string, AnyShape>()
    shape.with = (args: unknown) => {
      const key = stableJson(args)
      let bound = made.get(key)
      if (!bound) {
        // The browser runs the rule only to place its own pending rows; the server checks the params for real.
        const checked = params['~standard'].validate(args)
        if (!(checked instanceof Promise) && checked.issues) throw new TypeError(`shape "${name}": bad params: ${checked.issues.map((i) => i.message).join('; ')}`)
        const value = checked instanceof Promise ? args : checked.value
        bound = Object.freeze({ kind: 'shape', name, table, columns: withKey, params: undefined, args, of: shape, where: (ctx: ShapeContext) => where({ ...ctx, params: value as never }) }) as unknown as AnyShape
        made.set(key, bound)
      }
      return bound
    }
  }
  return Object.freeze(shape) as unknown as AnyShapeDefinition
}

/** JSON with object keys sorted, so the same params always give the same text. */
export function stableJson(value: unknown): string {
  return JSON.stringify(value, (_k, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : v,
  )
}
