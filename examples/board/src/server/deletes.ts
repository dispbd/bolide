import { onServer } from '@bolide/data/server'
import { Queue } from '@bolide/queue'
import type { Sql } from 'postgres'
import { deleteAttachment, deleteBoard, deleteCard, deleteLane } from '../shared/schema.ts'
import { Db } from './db.ts'
import { DeleteFiles } from './files.ts'

/**
 * The server side of the deletes. The shared body checks and deletes the row, and the database cascades to what
 * hangs off it (migrations/0001_init.sql). The files of deleted attachments are removed a minute later by a job,
 * which leaves them alone if this transaction rolled back.
 */
function withFiles<M extends typeof deleteBoard | typeof deleteLane | typeof deleteCard | typeof deleteAttachment>(
  mutator: M,
  attachmentIds: (sql: Sql, id: string) => Promise<{ id: string }[]>,
) {
  return onServer(mutator, {
    inject: { sql: Db, queue: Queue },
    async run(ctx, { sql, queue }) {
      await mutator.run(ctx)
      // Read before this transaction commits, so the rows are still there.
      const ids = (await attachmentIds(sql, ctx.input.id)).map((r) => r.id)
      if (ids.length) await queue.enqueue(DeleteFiles, { ids }, { delay: '1m' })
    },
  })
}

export const serverMutators = [
  withFiles(deleteBoard, (sql, id) => sql`select id from attachments where board_id = ${id}`),
  withFiles(deleteLane, (sql, id) => sql`select a.id from attachments a join cards c on c.id = a.card_id where c.lane_id = ${id}`),
  withFiles(deleteCard, (sql, id) => sql`select id from attachments where card_id = ${id}`),
  withFiles(deleteAttachment, async (_sql, id) => [{ id }]),
]
