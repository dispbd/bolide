# Phase 5: ecosystem

Goal (from the [roadmap](../roadmap.md)): docs, starters, Svelte and Solid adapters, a Vite plugin, deployment recipes.

After phase 4 the framework does what it set out to do, but only a React or Vue developer who reads the package READMEs and copies the todos example can use it. The example bundles its browser code with esbuild on each request, there is no production build of the browser side, and nothing says how to run an app in production. This phase makes Bolide something a developer can start, build and ship with the tools they already use.

## Steps

| # | Step | Branch | What |
|---|---|---|---|
| 1 | Svelte and Solid | `phase-5-adapters` | `@bolide/svelte`: stores for shapes, rows, mutations and client status, which work in Svelte 4 and 5 without the compiler. `@bolide/solid`: the same as signals. Both with the API of `@bolide/react` and `@bolide/vue`, tests, type checks and READMEs. |
| 2 | Vite plugin | `phase-5-vite` | `@bolide/vite`: in development the Bolide app runs inside Vite's dev server (API routes go to the app, which reloads when server code changes; the browser code gets Vite's HMR); `vite build` builds the browser bundle and the server entry. The todos example moves to it, so esbuild-on-request goes. |
| 3 | Starters | `phase-5-starters` | `bolide create --template react|vue|svelte|solid`: the shared-lists todos app on Vite with each UI library, plus the current API-only default. Each template is built and tested in `pack:check`. |
| 4 | Deployment | `phase-5-deploy` | A production build that runs with `node dist/server.js`, a Dockerfile and a compose file (app, Postgres with `wal_level=logical`) in the starters, health and readiness routes, and recipes for a VPS, Fly.io and Render. The Docker image is built and started in CI. |
| 5 | Docs | `phase-5-docs` | A guide in `docs/guide`: getting started, modules and DI, routes, config, batteries, data and sync, offline, deployment. Written from the starters, so every code block is one that runs. |

Each step has tests, a README, an entry in `pack:check` for a new package, and a line in [progress.md](progress.md).

## Out of scope

- A hosted docs website: the guide is Markdown in the repository; a site can render it later.
- Publishing to npm: the packages stay at `0.0.0` until the user decides to publish.
