# Experiment: shapeline (Rust sync service)

[shapeline](https://github.com/dispbd/shapeline) is a standalone Rust service that serves the Electric shape protocol straight from Postgres logical replication. It lives in its own repository and does not depend on Bolide.

This branch (`experiment-rust-sync`) only adds the Bolide side:

- `shapeline({ url, schema?, secret? })` in `@bolide/data/server`: a sync source like `electric()`, but it also sends the rows of other tables that a `query()` rule reads (`deps`), so rules with subqueries work.
- `SHAPELINE_URL` in `packages/data/test/int/rules.test.ts` and `packages/client/test/int/e2e.test.ts` runs the integration tests against a running shapeline.
- `SHAPELINE_URL` and `SOURCES` in `packages/data/bench/sync.ts`.

Benchmark results and caveats: [shapeline/docs/benchmark.md](https://github.com/dispbd/shapeline/blob/main/docs/benchmark.md).
