# Bolide

An experimental Node.js/TypeScript framework that combines:

- **the structure of Nest.js**: modules, services and dependency injection, built on plain functions with no mandatory decorators;
- **the built-in features of Meteor.js**: auth, data and reactivity, and above all optimistic UI through isomorphic mutators;
- **the lightness of Total.js**: a small core on Web standards, minimal dependencies and a single typed config.

## Getting started

```bash
npx @bolide/cli create my-app --template react   # or vue, svelte, solid; without --template, an API
```

The [guide](docs/guide/README.md) walks through it: modules and services, routes, the batteries, live data, offline mode and deployment. [examples/board](examples/board) is a complete app built with it: a team kanban board with accounts, invites by mail, files and live updates.

## Branches

| Branch | Contents |
|---|---|
| `main` | Stable state. Each phase is merged here when it is finished. |
| `phase-N` | Work on phase N of the roadmap, one branch per phase. |
| `phase-N-<task>` | Heavy sub-tasks of a phase, merged into the phase branch. They use a dash because git does not allow `phase-N/...` next to a `phase-N` branch. |

## Packages

| Package | Status |
|---|---|
| [`@bolide/core`](packages/core) | Modules, DI, routes, validation, config, OpenAPI, middleware, logging, tracing. |
| [`@bolide/cli`](packages/cli) | `bolide create` (an API, or a live todos app with React, Vue, Svelte or Solid), `bolide dev`, `bolide db`. |
| [`@bolide/cache`](packages/cache) | Cache with memory and Redis drivers. |
| [`@bolide/queue`](packages/queue) | Background jobs and cron, memory and Postgres drivers. |
| [`@bolide/auth`](packages/auth) | Sessions, passwords, guards, CSRF protection. |
| [`@bolide/mail`](packages/mail) | Mailer with memory, console, SMTP and HTTP transports. |
| [`@bolide/storage`](packages/storage) | Files on memory, disk or S3-compatible services; uploads. |
| [`@bolide/i18n`](packages/i18n) | Typed messages, ICU plurals, locale detection. |
| [`@bolide/data`](packages/data) | Tables, mutators and shapes shared by the server and the browser; rules that read other tables; sync from the WAL (`replicationSync`), a change log or Electric. |
| [`@bolide/client`](packages/client) | Browser store synced with shapes; optimistic mutations with rollback; offline mode with IndexedDB. |
| [`@bolide/react`](packages/react) | React hooks: `useShape`, `useRow`, `useMutation`. |
| [`@bolide/vue`](packages/vue) | Vue composables: `useShape`, `useRow`, `useMutation`. |
| [`@bolide/svelte`](packages/svelte) | Svelte stores (Svelte 4 and 5): `db.shape`, `db.row`, `db.mutation`. |
| [`@bolide/solid`](packages/solid) | Solid signals: `createShape`, `createRow`, `createMutation`. |
| [`@bolide/vite`](packages/vite) | Vite plugin: the app and the frontend in one dev server; `vite build` makes a server for both. |

## Roadmap

See [docs/roadmap.md](docs/roadmap.md).

## Running the phase 0 prototype

You need Node 22+, Docker and Postgres 16 (binaries in `/usr/lib/postgresql/16/bin`, or set `PGBIN`).

```bash
npm install
npm run db:up        # Postgres :54321 (wal_level=logical) + Electric :3000
npm test             # mutator unit tests
npm run test:int     # two clients through a real Electric instance
npm run bench        # optimistic / confirmation latency
npm run bundle-size  # bundle sizes
npm run db:down
```

Phase 0 results: [docs/phase-0/results.md](docs/phase-0/results.md). Core decision: [docs/adr/0001-core-on-hono.md](docs/adr/0001-core-on-hono.md).
