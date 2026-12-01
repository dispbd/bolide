// Compile-time checks, run by `npm run typecheck`.
import { z } from 'zod'
import { defineMutator, defineShape, defineTable, t } from '@bolide/data'
import type { Client } from '@bolide/client'
import { bolide } from '../src/index.ts'

const notes = defineTable('notes', { id: t.uuid().primaryKey(), body: t.text(), secret: t.text() })
const pub = defineShape('notes.public', notes, { columns: ['body'] })
const add = defineMutator({ name: 'notes.add', input: z.object({ body: z.string() }), run: () => {} })

export function check(client: Client) {
  const { createShape, createRow, createMutation, createClientStatus } = bolide(client)
  const { rows } = createShape(pub)
  const body: string = rows()[0]!.body
  // @ts-expect-error the shape leaves out secret
  rows()[0]!.secret
  const id: string | undefined = createRow(pub, () => 'x')()?.id
  const m = createMutation(add)
  m.mutate({ body: 'x' })
  // @ts-expect-error body is a string
  m.mutate({ body: 1 })
  createClientStatus()().pending satisfies number
  return [body, id]
}
