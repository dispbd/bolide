# Deployment

A starter (`bolide create my-app --template react`, or `vue`, `svelte`, `solid`) builds to one Node.js server that serves the API and the page. This page covers what it needs, then three ways to run it: a Docker host or VPS, Fly.io and Render.

## What a build is

```bash
npm run build      # vite build: dist/client (the page and its assets) and dist/server/index.js
npm start          # NODE_ENV=production node dist/server/index.js
```

`dist/server/index.js` makes the app from `src/server.ts` and serves it with the browser build in front: hashed files under `/assets/` are cached for a year, the page is revalidated on each visit, and a request for a page that isn't a file (a client-side route) gets `index.html`. It still needs the packages in `dependencies`, so install them where it runs (`npm ci --omit=dev`), next to `dist/` and `migrations/`.

Vite needs Node `^20.19` or `>=22.12` to build. The Docker image uses Node 22.

## Settings

| Variable | |
|---|---|
| `DATABASE_URL` | Postgres. Required in production. |
| `PORT`, `HOST` | Where to listen. Default 3000, every interface. |
| `MIGRATE` | `true` applies new migrations at start (the Docker image sets it). A lock keeps instances that start together from applying one twice. Without it, run `npm run db:migrate` as a deploy step. |
| `REPLICATION_SLOT` | The replication slot of this instance, see below. Default `bolide_` and the database's name. |
| `LOG_LEVEL`, `LOG_FORMAT` | `debug`, `info` (default), `warn`, `error`; `json` (default in production) or `pretty`. |

The server stops cleanly on `SIGTERM`: it stops taking connections, lets requests finish and closes the database pool.

## Health

`createApp({ health: true })` (on in the starters) adds two routes that skip middleware and the access log:

- `GET /health` answers 200 while the process serves. Use it as the liveness check: a failing one means restart the process.
- `GET /health/ready` runs every service's `healthCheck` and answers 503 when one fails or the app is shutting down; the body says which (`{"status":"unavailable","checks":{"data database":"failed"}}`), the log says why. Use it as the readiness check: a failing one means send no traffic here for now.

`@bolide/data` checks its database. Add a check to any service of yours:

```ts
import { defineService } from '@bolide/core'
import postgres from 'postgres'

const Db = defineService({
  name: 'Db',
  factory: () => postgres(process.env.DATABASE_URL!),
  onDestroy: (sql) => sql.end(),
  healthCheck: async (sql) => void (await sql`select 1`), // throw when not ready; keep it cheap
})
```

## Postgres

Live data is read from the write-ahead log when Postgres runs with `wal_level=logical` (`replicationSync`). The starter's `src/app.ts` checks at start and otherwise falls back to a trigger and a change log (`postgresSync`), which works on any Postgres but makes writes to synced tables wait for each other. Managed services differ in whether you can set `wal_level`; look for "logical replication" in their settings.

With logical replication:

- **One slot per running instance.** A slot belongs to the whole Postgres server and remembers how far one reader got. One instance needs nothing: the default name is `bolide_<database>`. Several instances of the app need a stable name each (`REPLICATION_SLOT=bolide_web_1`); a second instance on a slot in use fails at start and says so.
- **A slot left behind keeps WAL.** Postgres keeps the log a slot hasn't read yet, so a slot of an instance that is gone for good makes the disk grow. Drop it (`select pg_drop_replication_slot('bolide_web_2')`) and set `max_slot_wal_keep_size` (say `2GB`) so a forgotten one can't fill the disk. A slot that lost WAL that way is dropped and made again at the next start, and the clients load their data again.
- Instances whose names change on every deploy (some platforms give each new machine a new id) shouldn't name their slot after it, or each deploy leaves a slot behind. Keep one instance, or pick names from a fixed list.

## Docker host or VPS

The starters have a `Dockerfile` and a `docker-compose.yml` with the app and Postgres (`wal_level=logical`):

```bash
docker compose up -d --build        # http://localhost:3000; migrations are applied at start
docker compose logs -f app
```

The image builds the app in one stage and runs it from `node:22-slim` as the `node` user, with only production dependencies. Its `HEALTHCHECK` asks `/health/ready`. For a server of your own, change the Postgres password in `docker-compose.yml` (and in `DATABASE_URL` under `app`), drop the `ports` of `postgres` so it isn't reachable from outside, and put a proxy with TLS in front of port 3000 (Caddy: `reverse_proxy localhost:3000`). Live updates are long-polling HTTP requests, so the proxy needs nothing special, but its read timeout must be longer than 20 seconds (the default of Caddy and nginx is enough).

Without Docker: install Node 22 and Postgres, then `npm ci && npm run build && npm prune --omit=dev`, and run `MIGRATE=true DATABASE_URL=... npm start` under systemd or another supervisor.

## Fly.io

`fly launch` finds the `Dockerfile`. Then:

```bash
fly postgres create                  # or a Postgres of your own
fly postgres attach <pg-app>         # sets DATABASE_URL
fly deploy
```

In `fly.toml`, point the service at port 3000 and check readiness:

```toml
[http_service]
  internal_port = 3000

[[http_service.checks]]
  path = "/health/ready"
  interval = "10s"
  timeout = "3s"
```

Run one machine with logical replication, or set `REPLICATION_SLOT` per machine as above. Without `wal_level=logical` on the database, the trigger-based fallback serves any number of machines.

## Render

Create a Postgres, then a web service from the repository with runtime Docker. Set `DATABASE_URL` to the database's internal URL and the health check path to `/health/ready`; Render sends traffic to the new version once it answers. The same rules about `wal_level` and slots apply.
