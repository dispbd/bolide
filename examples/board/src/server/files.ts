import { authenticated, CurrentSession } from '@bolide/auth'
import { defineRoute, HttpError } from '@bolide/core'
import { defineJob } from '@bolide/queue'
import { readUpload, Storage } from '@bolide/storage'
import * as v from 'valibot'
import { Db } from './db.ts'

const uuid = v.pipe(v.string(), v.uuid())
/** Keys are made from ids, never from file names. */
export const fileKey = (id: string) => `files/${id}`
const MAX_SIZE = 10 * 1024 * 1024

export const upload = defineRoute({
  method: 'POST',
  path: '/api/cards/:cardId/attachments',
  summary: 'Attach a file to a card (multipart/form-data, field "file")',
  use: [authenticated],
  params: v.object({ cardId: uuid }),
  status: 201,
  inject: { sql: Db, session: CurrentSession, storage: Storage },
  handler: async ({ params, request }, { sql, session, storage }) => {
    const [card] = await sql<{ boardId: string }[]>`select c.board_id as "boardId" from cards c join members m on m.board_id = c.board_id
      where c.id = ${params.cardId} and m.user_id = ${session.userId!}`
    if (!card) throw new HttpError(404, 'no such card')
    const file = await readUpload(request, { maxSize: MAX_SIZE })
    const id = crypto.randomUUID()
    await storage.put(fileKey(id), file)
    // The row reaches every member's browser through the attachments shape.
    const name = file.name.slice(0, 200) || 'file'
    try {
      await sql`insert into attachments (id, board_id, card_id, name, type, size, uploaded_by)
        values (${id}, ${card.boardId}, ${params.cardId}, ${name}, ${file.type || 'application/octet-stream'}, ${file.size}, ${session.userId!})`
    } catch (e) {
      // The card was deleted meanwhile (or the database failed): don't leave the file behind.
      await storage.delete(fileKey(id)).catch(() => {})
      throw e
    }
    return { id }
  },
})

export const download = defineRoute({
  method: 'GET',
  path: '/api/attachments/:id',
  summary: 'Download an attached file',
  use: [authenticated],
  params: v.object({ id: uuid }),
  inject: { sql: Db, session: CurrentSession, storage: Storage },
  handler: async ({ params }, { sql, session, storage }) => {
    const [file] = await sql<{ name: string }[]>`select a.name from attachments a join members m on m.board_id = a.board_id
      where a.id = ${params.id} and m.user_id = ${session.userId!}`
    if (!file) throw new HttpError(404, 'no such file')
    return storage.response(fileKey(params.id), { download: file.name, cacheControl: 'private, max-age=3600' })
  },
})

/**
 * Removes the stored files of deleted attachments. It is enqueued, with a delay, by the mutators that delete
 * attachments (deletes.ts), and checks that each row is really gone: if the mutation was rolled back, the file stays.
 */
export const DeleteFiles = defineJob({
  name: 'files.delete',
  schema: v.object({ ids: v.array(uuid) }),
  inject: { sql: Db, storage: Storage },
  handler: async ({ ids }, { sql, storage }) => {
    const kept = new Set((await sql<{ id: string }[]>`select id from attachments where id = any(${ids})`).map((r) => r.id))
    for (const id of ids) if (!kept.has(id)) await storage.delete(fileKey(id))
  },
})
