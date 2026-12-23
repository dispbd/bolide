# ADR 0002: The sync sources, and which to use

Status: accepted (phase 4). Date: 2026-11-16.

## Context

Shapes reach the browser through the app's own route (`GET /api/data/shape/:name`), in Electric's shape protocol, so the browser code is the same whatever produces them. After phase 4 there are three producers:

- `electric({ url })`: proxies [Electric](https://electric-sql.com), a separate service that reads the WAL.
- `replicationSync(sql, { url })`: reads the WAL in the app itself, through a logical replication slot and our own `pgoutput` decoder, and keeps recent changes in memory.
- `postgresSync(sql)`: a trigger writes each change to a `bolide_changes` table and `NOTIFY` wakes the long-polls.

## Measurements

`npm run bench:sync` on one 4-core machine, Postgres 16 and the app on the same host, 8 writers inserting one row per transaction, 100 live clients on 10 shapes. Electric (latest image, in Docker on the same host, `ELECTRIC_URL` set) was measured through `electric()`, so its numbers include the app's proxy hop. Runs vary by about 10–20 %, the baseline most of all.

| Source | Commit → client (p50 / p95) | Commit → all 10 clients of a shape (p50 / p95) | Inserts/s, 1 client | Inserts/s, 100 clients |
|---|---|---|---|---|
| postgresSync | 0.4 ms / 0.9 ms | 15.1 ms / 26.6 ms | 2903 | 1198 |
| replicationSync | 0.6 ms / 0.9 ms | 2.4 ms / 5.0 ms | 6606 | 1929 |
| electric | 1.3 ms / 2.8 ms | 6.6 ms / 12.4 ms | 9968 | 1747 |
| (no sync) | | | 8284 | |

- All three are fast enough that the network decides latency. Electric is a little slower here because every request goes through the app to Electric and back.
- Electric costs writers nothing beyond the WAL (it runs in its own process), so with one client it matches the baseline; with 100 clients it and the app share the same cores, like `replicationSync`.
- `postgresSync` costs writers the most: its trigger takes a lock that serialises writes to synced tables, so it stays at a quarter of the baseline. `replicationSync` costs writers only the WAL decoding and `REPLICA IDENTITY FULL`.
- With many clients the app process becomes the limit for both: with 100 clients, `replicationSync` answers about 16 000 long-polls a second (each insert reaches 10 clients) while Postgres takes the writes on the same cores. Clients of the same shape share one evaluation of the shape's rule, which keeps fan-out cheap.

## Decision

1. **Default to `replicationSync`** when Postgres has `wal_level=logical`: no extra service, writers keep most of their speed, offsets survive restarts, and rules can read other tables (`query()`).
2. **`postgresSync` for development and tests** where `wal_level` can't be changed (some managed databases, a shared dev server). The todos example picks between the two at boot.
3. **`electric()` when Electric is already there**, or for many thousands of clients per instance: Electric serves shape logs from its own cache and CDN-friendly URLs, which our sources don't. It can't follow rules that read other tables, so `dataModule` refuses those shapes with it.

## Consequences

- Each app instance needs its own replication slot; a slot left behind keeps WAL until it is dropped. The README says so, and setting `max_slot_wal_keep_size` in Postgres caps the damage.
- `replicationSync` keeps changes in memory (10 minutes by default). Clients that were away longer, and every client after a lost slot, load their shapes again.
- A change to a row that a `query()` rule reads makes every client of the affected shapes load them again. That's simple and correct, but a user who joins many lists in a row reloads each time. If it matters, a later version can send only the rows that entered or left.
- Rules run in Postgres for every batch of changes, so they mean exactly what the first load meant. The cost is one query per distinct shape and batch.

## Update (2026-12-22): shapeline

A fourth source, `shapeline({ url, secret })`, proxies [shapeline](https://github.com/dispbd/shapeline), a separate sync service in Rust that reads the WAL with one slot for every app instance and speaks the same protocol. Unlike Electric it follows rules that read other tables: the app sends it the condition of each table a rule reads (`deps`), and a change to one of those rows makes it send the rows that entered or left the shape, with the transaction's txids, instead of a reload.

The same `npm run bench:sync` on the same kind of machine (Postgres 16, the app and shapeline on one 4-core host; the bench now gives each request its own abort signal, which raised every source's numbers a little):

| Source | Commit → client (p50 / p95) | Commit → all 10 clients of a shape (p50 / p95) | Inserts/s, 1 client | Inserts/s, 100 clients |
|---|---|---|---|---|
| postgresSync | 0.4 ms / 0.8 ms | 12.3 ms / 18.4 ms | 3761 | 1788 |
| replicationSync | 0.6 ms / 1.3 ms | 2.6 ms / 4.6 ms | 8044 | 1772 |
| shapeline | 0.3 ms / 0.5 ms | 2.8 ms / 5.3 ms | 12838 | 797 |
| (no sync) | | | 13609 | |

- Latency is the same as `replicationSync`, and with one client writers barely notice it: it runs in its own process.
- With 100 clients on this one box writers get less than with `replicationSync`: every change leaves shapeline as its own HTTP response, goes through the app's proxy, and both compete with Postgres and the writers for the same four cores. shapeline's own benchmark, with clients on a separate load generator, is where its scale shows (thousands of clients per instance).
- The board demo (`examples/board/test/shapeline.test.ts`) runs the same story on shapeline and `replicationSync`: changes reach the other person in 10-20 ms on both, and joining or leaving a board moves its rows in or out in about 15 ms.

So: **`shapeline()` when several app instances should share one replication slot**, or many clients must follow rules that read other tables without reloading. `replicationSync` stays the default: no extra service.

