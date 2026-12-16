# Experiment: shapeline (Rust sync service)

[shapeline](https://github.com/dispbd/shapeline) is a standalone Rust service that serves the Electric shape protocol straight from Postgres logical replication. It lives in its own repository and does not depend on Bolide.

This branch (`experiment-rust-sync`) only adds the Bolide side:

- `shapeline({ url, schema?, secret? })` in `@bolide/data/server`: a sync source like `electric()`, but it also sends the rows of other tables that a `query()` rule reads (`deps`), so rules with subqueries work.
- `SHAPELINE_URL` in `packages/data/test/int/rules.test.ts` and `packages/client/test/int/e2e.test.ts` runs the integration tests against a running shapeline.
- `SHAPELINE_URL` and `SOURCES` in `packages/data/bench/sync.ts`.

Benchmark results and caveats: [shapeline/docs/benchmark.md](https://github.com/dispbd/shapeline/blob/main/docs/benchmark.md).

## Demo: the board on shapeline

`examples/board` takes a `sync` option (and `SHAPELINE_URL` in `src/server.ts`), and
`examples/board/test/shapeline.test.ts` runs the board with two real clients on shapeline and on `replicationSync`:

```bash
DATABASE_URL=postgres://postgres:postgres@localhost:5432/bolide SHAPELINE_URL=http://localhost:3100 DEMO_LOG=1 \
  npx tsx --conditions=bolide-source --test --test-force-exit examples/board/test/shapeline.test.ts
```

On one machine with a local Postgres (2026-12-15), a change reaches the other person in 5-15 ms on both sources,
and joining or leaving a board (a `members` row, read by every board shape in a subquery) reloads the shapes in
about 10 ms. Creating a board takes 5 s to confirm on both: the creator's own membership makes their shapes load
again, and a reload carries no txids, so the client waits for `confirmTimeout` (5 s in the test, 10 s by default). Moving rows in and out without a
reload (shapeline roadmap step 2), or confirming a mutation by a reload that started after its response, fixes it.
