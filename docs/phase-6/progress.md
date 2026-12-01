# Phase 6 progress

| # | Step | Status |
|---|---|---|
| 1 | Data | Done |
| 2 | Effects | Done |
| 3 | Accounts | Not started |
| 4 | Testing | Not started |
| 5 | Polish | Not started |
| 6 | Release | Not started |

## Notes

- Step 1: a mutation that changes which rows a shape has (joining a board) is confirmed as soon as the reloaded shape shows it: loads end with Electric's `snapshot-end` message (`xmin`, `xmax`, `xip_list` of the snapshot the rows were read in), and the client confirms a txid that the snapshot shows, placing the server's 32-bit xid in the snapshot's epoch. Before, it waited for `confirmTimeout` (10 s); the client end-to-end test covers it on `postgresSync` and `replicationSync`. `tx.find(table, where)` reads the rows that match in mutators; in the browser it resolves `query(...)` from local rows. Shapes take params (`defineShape({ params })`, synced as `shape.with(params)`, checked by the server and given to the rule). `.references(() => t, { onDelete: 'cascade' | 'set null' })` goes into the DDL and the browser's local deletes. `between()` places rows in a user's order. The board example moves to these once it is merged (PR #8).
- Step 2: server mutators get `transaction` (`afterCommit(fn)`, `sql`); effects run after the commit, never after a rejection, and a failing one is logged. `queue.enqueue(job, payload, { tx })` makes a job exist only if the transaction commits: `postgresQueue` stores it in the transaction (new optional driver method `pushIn`), other drivers after the commit. Jobs enqueue other jobs with `ctx.enqueue`. The type is defined in `@bolide/data` and matched structurally by the queue, so neither package depends on the other.
