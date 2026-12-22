# Phase 6: ready for real apps

Goal: the pieces a real app needs that the roadmap did not name, and a first public release.

Building [examples/board](../../examples/board) (accounts, boards shared by invitation, cards with drag and drop, comments, attachments, a daily digest) used most of the packages together and showed where an app has to work around the framework: a mutation that changes who can see a shape stays pending until it times out, server-side effects of a mutation (mail, file cleanup) can't be tied to its transaction, a job can't enqueue another job, and sessions, rate limits, email verification and sign-in with GitHub or Google are left to the app. This phase moves those into the framework, adds a testing package, and publishes the packages.

## Steps

| # | Step | Branch | What |
|---|---|---|---|
| 1 | Data | `phase-6-data` | A mutation is confirmed after a must-refetch (the reloaded snapshot carries the txids it includes), so a change of membership no longer waits for `confirmTimeout`. `tx.query` in server mutators for reads beyond `get`. Shape parameters. `onDelete: 'cascade'` in `defineTable` references, so the client drops children with their parent. `between()` for fractional positions in `@bolide/data/client`. |
| 2 | Effects | `phase-6-effects` | `afterCommit` in server mutators and routes, and a transactional enqueue for `postgresQueue` (the job exists only if the transaction commits). A job can enqueue other jobs (no dependency cycle through `Queue`). |
| 3 | Accounts | `phase-6-accounts` | A Postgres session store in `@bolide/auth`, `cache.increment` and a `rateLimit` guard, email verification and password reset, signing out everywhere, and OAuth sign-in with GitHub and Google. |
| 4 | Testing | `phase-6-testing` | `@bolide/testing`: an app with in-memory batteries, a test database per test file, sign-in helpers, waiting for sync. The board example gets a Playwright end-to-end test that runs in CI. |
| 5 | Polish | `phase-6-polish` | A log line for each must-refetch and why, presets for common mail APIs, `.nullable().default(null)` in `defineTable`, i18n in the browser, an `AbortSignal` for `Mailer.send` (the README already promises it). |
| 6 | Release | `phase-6-release` | Package names and versions, changesets, `npm publish` from CI with provenance, and the guide as a site on GitHub Pages at `dispbd.github.io/bolide`. Waits for the decision on the npm names. |

Each step has tests, a README update, an entry in `pack:check` for a new package, and a line in [progress.md](progress.md). The board example moves to each new piece as it lands, so it keeps showing the intended way.

## Out of scope

Kept for later phases:

- More OAuth providers, passkeys, two-factor sign-in.
- Server rendering, file-based routing.
- Multiple app instances sharing one replication slot, read replicas.
- A hosted admin panel, metrics dashboards.
