# Todos

A [Bolide](https://github.com/dispbd/bolide) app with live data: a change shows at once, is checked again on the server, and reaches your other tabs. Made with `bolide create my-app --template react`; the `vue`, `svelte` and `solid` templates are the same app with another UI.

```bash
npm install
docker compose up -d postgres   # or set DATABASE_URL to your own Postgres
npm run dev                     # Vite with the app inside: applies migrations, then http://localhost:3000
npm test                        # DATABASE_URL=... npm test also runs the server tests
```

Open the page in two tabs and add a todo: it shows in the first at once and in the second a moment later. A private window is another user and sees nothing of yours, until you press **Share** and open the link there: the list appears, and changes from either side show live. **Leave** takes it away again.

## Where things are

- `src/shared/schema.ts`: the tables, the shapes (who may read what) and the mutators (every change the UI can make). The server and the browser import the same file. A user reads the lists they are a member of and their todos: `{ listId: { in: query(members, 'listId', { userId }) } }`.
- `index.html` and `src/client/`: the page and the React UI, served by Vite with hot reload. The UI reads live rows from shapes (`myTodos`) and changes them with mutators (`toggleTodo`), through `@bolide/react`. The client keeps rows and unsent changes in IndexedDB, so a reload shows them at once.
- `src/server.ts`: the server entry for `@bolide/vite` (see `vite.config.ts`). In development the app runs inside Vite's dev server and is made again when server code changes.
- `src/app.ts`: the app. `dataModule` serves `POST /api/data/mutate` and `GET /api/data/shape/:name`.
- `src/user.ts`: who is asking. Each browser is an anonymous user with an id in a cookie, set by `GET /api/me`; swap in sessions from `@bolide/auth` for real accounts.
- `migrations/`: plain SQL, applied in order. Start a new one with `npm run db:sql`, which prints the tables as SQL.

## Sync

Shapes are served from Postgres alone. With `wal_level=logical` (as in `docker-compose.yml`), the app reads changes from the write-ahead log (`replicationSync`), which doesn't slow writers down. Without it, a trigger records each change (`postgresSync`): fine for development, but it serialises writes to synced tables. `src/app.ts` picks one at boot.

[Electric](https://electric-sql.com) would work for rules on one table, but these rules read `members` as well, which Electric doesn't follow, so `dataModule` refuses it at boot.

## Production

```bash
docker compose up -d --build   # the app's image and Postgres: http://localhost:3000
```

Or without Docker:

```bash
npm run build                                # dist/client (the page) and dist/server (serves the app and the page)
DATABASE_URL=... MIGRATE=true PORT=3000 npm start
```

`GET /health` and `GET /health/ready` are there for load balancers. The [deployment guide](https://github.com/dispbd/bolide/blob/main/docs/guide/deployment.md) covers the settings, Postgres and its replication slots, a VPS, Fly.io and Render.
