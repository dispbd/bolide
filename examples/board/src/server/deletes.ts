import { query, type MutatorTx } from '@bolide/data'
import { onServer } from '@bolide/data/server'
import { Queue } from '@bolide/queue'
import { attachments, cards, deleteAttachment, deleteBoard, deleteCard, deleteLane } from '../shared/schema.ts'
import { DeleteFiles } from './files.ts'

/**
 * The server side of the deletes. The shared body checks and deletes the row, and the database cascades to what
 * hangs off it. The files of the attachments that go with it are removed by a job stored in the same transaction,
 * so it runs only if the delete commits.
 */
function withFiles<M extends typeof deleteBoard | typeof deleteLane | typeof deleteCard | typeof deleteAttachment>(
  mutator: M,
  attachmentIds: (tx: MutatorTx, id: string) => Promise<string[]>,
) {
  return onServer(mutator, {
    inject: { queue: Queue },
    async run(ctx, { queue }) {
      // Listed before the delete, while the rows are still there.
      const ids = await attachmentIds(ctx.tx, ctx.input.id)
      await mutator.run(ctx)
      if (ids.length) await queue.enqueue(DeleteFiles, { ids }, { tx: ctx.transaction })
    },
  })
}

const ids = (rows: { id: string }[]) => rows.map((r) => r.id)

export const serverMutators = [
  withFiles(deleteBoard, async (tx, id) => ids(await tx.find(attachments, { boardId: id }))),
  withFiles(deleteLane, async (tx, id) => ids(await tx.find(attachments, { cardId: { in: query(cards, 'id', { laneId: id }) } }))),
  withFiles(deleteCard, async (tx, id) => ids(await tx.find(attachments, { cardId: id }))),
  withFiles(deleteAttachment, async (_tx, id) => [id]),
]
