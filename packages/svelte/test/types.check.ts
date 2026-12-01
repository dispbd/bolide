// Compile-time checks, run by `npm run typecheck`.
import { get } from 'svelte/store'
import { z } from 'zod'
import { defineMutator, defineShape, defineTable, t } from '@bolide/data'
import type { Client } from '@bolide/client'
import { bolide } from '../src/index.ts'

const notes = defineTable('notes', { id: t.uuid().primaryKey(), body: t.text(), secret: t.text() })
const pub = defineShape('notes.public', notes, { columns: ['body'] })
const add = defineMutator({ name: 'notes.add', input: z.object({ body: z.string() }), run: () => {} })

export function check(client: Client) {
  const db = bolide(client)
  const { rows } = get(db.shape(pub))
  const body: string = rows[0]!.body
  // @ts-expect-error the shape leaves out secret
  rows[0]!.secret
  // @ts-expect-error the shape store is read-only
  db.shape(pub).set
  const id: string | undefined = get(db.row(pub, 'x'))?.id
  const m = db.mutation(add)
  m.mutate({ body: 'x' })
  // @ts-expect-error body is a string
  m.mutate({ body: 1 })
  get(db.status).pending satisfies number
  return [body, id]
}
