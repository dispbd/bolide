// Compile-time checks for @bolide/data, run by `npm run typecheck`.
import { z } from 'zod'
import { defineService } from '@bolide/core'
import { defineMutator, defineShape, defineTable, query, t, type AnyShape, type Insert, type Patch, type Row, type ShapeRow, type Where } from '../src/index.ts'
import { onServer } from '../src/server/index.ts'

const todos = defineTable('todos', {
  id: t.uuid().primaryKey().defaultRandom(),
  title: t.text(),
  done: t.boolean().default(false),
  note: t.text().nullable(),
  priority: t.integer(),
})

export const row: Row<typeof todos> = { id: '', title: '', done: false, note: null, priority: 1 }
// @ts-expect-error note is string or null, never missing in a row
export const noNote: Row<typeof todos> = { id: '', title: '', done: false, priority: 1 }

export const insert: Insert<typeof todos> = { title: 'x', priority: 1 } // id, done and note are optional
// @ts-expect-error title is required on insert
export const noTitle: Insert<typeof todos> = { priority: 1 }

export const patch: Patch<typeof todos> = { done: true }
// @ts-expect-error the primary key can't be patched
export const patchId: Patch<typeof todos> = { id: 'x' }

export const where: Where<typeof todos> = { priority: { gte: 2 }, note: null, title: { in: ['a'] } }
// @ts-expect-error priority is a number
export const badWhere: Where<typeof todos> = { priority: 'high' }
// @ts-expect-error no such column
export const noColumn: Where<typeof todos> = { owner: 'x' }
const tags = defineTable('tags', { id: t.uuid().primaryKey(), todoId: t.uuid(), rank: t.integer(), label: t.text() })
export const viaQuery: Where<typeof todos> = { id: { in: query(tags, 'todoId', { label: 'x' }) } }
// @ts-expect-error rank is a number, title a string
export const wrongQuery: Where<typeof todos> = { title: { in: query(tags, 'rank') } }
// @ts-expect-error tags has no column nope
query(tags, 'nope')

const titles = defineShape('todos.titles', todos, { columns: ['title'] })
export const shaped: ShapeRow<typeof titles> = { id: '', title: '' }
// @ts-expect-error done isn't in the shape
export const shapedDone: ShapeRow<typeof titles> = { id: '', title: '', done: true }
// @ts-expect-error no such column
defineShape('todos.bad', todos, { columns: ['nope'] })

const rename = defineMutator({ name: 'todos.rename', input: z.object({ id: z.string(), title: z.string() }), run: () => {} })
const Mailer = defineService({ name: 'Mailer', factory: () => ({ send: (to: string) => to }) })
onServer(rename, {
  inject: { mail: Mailer },
  run: ({ input }, { mail }) => {
    mail.send(input.title)
    // @ts-expect-error input has no body
    input.body
    // @ts-expect-error send takes a string
    mail.send(1)
  },
})

// tx.find takes the table's where and gives its rows.
defineMutator({
  name: 'todos.find',
  input: z.object({}),
  async run({ tx }) {
    const found: Row<typeof todos>[] = await tx.find(todos, { priority: { gte: 2 }, id: { in: query(tags, 'todoId') } })
    void found
    // @ts-expect-error priority is a number
    await tx.find(todos, { priority: 'high' })
  },
})

// Shape params are typed from the schema, in the rule and in with().
const ofPriority = defineShape('todos.ofPriority', todos, {
  params: z.object({ priority: z.number() }),
  where: ({ params }) => ({ priority: params.priority }),
})
export const bound: AnyShape = ofPriority.with({ priority: 2 })
// @ts-expect-error priority is a number
ofPriority.with({ priority: 'high' })
// @ts-expect-error a shape with params syncs only through with()
export const unbound: AnyShape = ofPriority
defineShape('todos.badParams', todos, {
  params: z.object({ priority: z.number() }),
  // @ts-expect-error params.priority is a number, title a string
  where: ({ params }) => ({ title: params.priority }),
})

// onServer bodies always have the transaction; shared mutators may not (the browser has none).
onServer(defineMutator({ name: 'todos.effects', input: z.object({}), run: () => {} }), {
  run: ({ transaction }) => transaction.afterCommit(() => {}),
})
defineMutator({
  name: 'todos.shared',
  input: z.object({}),
  run: ({ transaction }) => {
    // @ts-expect-error undefined in the browser
    transaction.afterCommit(() => {})
  },
})

// A nullable column may default to null; another may not.
defineTable('withNullDefault', { id: t.uuid().primaryKey(), dueAt: t.timestamp().nullable().default(null) })
// @ts-expect-error not nullable
t.text().default(null)
