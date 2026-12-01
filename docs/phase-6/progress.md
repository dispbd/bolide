# Phase 6 progress

| # | Step | Status |
|---|---|---|
| 1 | Data | Done |
| 2 | Effects | Done |
| 3 | Accounts | Done |
| 4 | Testing | In progress |
| 5 | Polish | Done |
| 6 | Release | Not started |

## Notes

- Step 1: a mutation that changes which rows a shape has (joining a board) is confirmed as soon as the reloaded shape shows it: loads end with Electric's `snapshot-end` message (`xmin`, `xmax`, `xip_list` of the snapshot the rows were read in), and the client confirms a txid that the snapshot shows, placing the server's 32-bit xid in the snapshot's epoch. Before, it waited for `confirmTimeout` (10 s); the client end-to-end test covers it on `postgresSync` and `replicationSync`. `tx.find(table, where)` reads the rows that match in mutators; in the browser it resolves `query(...)` from local rows. Shapes take params (`defineShape({ params })`, synced as `shape.with(params)`, checked by the server and given to the rule). `.references(() => t, { onDelete: 'cascade' | 'set null' })` goes into the DDL and the browser's local deletes. `between()` places rows in a user's order. The board example moves to these once it is merged (PR #8).
- Step 2: server mutators get `transaction` (`afterCommit(fn)`, `sql`); effects run after the commit, never after a rejection, and a failing one is logged. `queue.enqueue(job, payload, { tx })` makes a job exist only if the transaction commits: `postgresQueue` stores it in the transaction (new optional driver method `pushIn`), other drivers after the commit. Jobs enqueue other jobs with `ctx.enqueue`. The type is defined in `@bolide/data` and matched structurally by the queue, so neither package depends on the other.
- Step 3: `@bolide/auth` gained `postgresSessionStore` (stores may have `setup()`, called at boot), `logoutEverywhere()` and `logoutOthers()` on the session and `UserSessions.revoke(userId)` (a per-user revocation time, so it works with any store), `OneTimeTokens` for verification and reset links, and `oauthModule` with `github()` and `google()` (state and PKCE in the store, the state also in a cookie scoped to the callback, profiles carry only verified emails). `@bolide/cache` gained `increment` (atomic in memory, Redis and the new `postgresStore`) and the `rateLimit` guard. The OAuth flow is tested against fake provider endpoints; trying it against the real GitHub and Google needs registered apps.
- Step 4 (part): `@bolide/testing` with `testClient` (cookies kept, `Origin` sent like a browser), `testDatabase` (a schema per test file), `testBrowser` (a data client through a test client's cookies) and `waitFor`; `UserSessions.issue(userId)` in auth signs a test user in. The todos starter's tests use it, and `pack:check` installs it from a tarball. The Playwright end-to-end test of the board example in CI waits for that example to reach `main` (PR #8).
- Step 5: each must-refetch says why (`bolide-refetch` header: `rule`, `expired`, `truncate`, `handle`) and logs it at debug level; mail presets for Resend, Postmark, SendGrid and Mailpit, and `Mailer.send(message, { signal })` (`SendMail` passes the job's signal); `.nullable().default(null)`; `@bolide/i18n/browser` (`createI18n`, `browserLocale`, `rememberLocale`) with no `@bolide/core` in it. Not done: the starters' `start` script still sets `NODE_ENV=production` the POSIX way, so on Windows it runs through Docker or with the variable set by hand.
