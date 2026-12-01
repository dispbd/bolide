# Board

A team kanban board built with [Bolide](https://github.com/dispbd/bolide), as a real app would be: accounts, boards shared by invitation, lanes and cards that move live for everyone, comments, attached files, due dates and a morning mail with what is due. It uses nearly every package, so it is also the place to see how they fit together.

```bash
npm install
docker compose up -d postgres mailpit   # or set DATABASE_URL to your own Postgres
MAIL_API_URL=http://localhost:8025/api/v1/send npm run dev   # http://localhost:3000; mail at http://localhost:8025
DATABASE_URL=postgres://postgres:postgres@localhost:5432/board npm test
```

Without `MAIL_API_URL`, mail goes to the log, invite links included.

## Try it

1. Create an account and a board. It starts with three lanes; add cards, drag them between lanes and within one, open a card for its description, assignee, due date, comments and files.
2. Under **Members**, invite someone by email. Open the link from the mail in a private window and create a second account: the board appears there, and from now on whatever either of you changes shows for the other at once.
3. Stop the server and keep working: changes wait in the browser (and in IndexedDB across reloads) and go out when it is back.

## How it is put together

| Part | Where | With |
|---|---|---|
| Tables, read rules, and every change to a board | `src/shared/schema.ts`, used by the server and the browser | `@bolide/data` |
| Accounts: sign-up, sign-in, sign-out; five wrong passwords lock an email for 15 minutes | `src/server/accounts.ts` | `@bolide/auth`, `@bolide/cache` |
| Sessions in Postgres, so restarts and several instances keep them | `src/server/sessions.ts` | `@bolide/auth`'s `SessionStore` |
| Invites by mail: a one-time token, only its hash stored | `src/server/invites.ts` | `@bolide/mail`, `@bolide/queue` |
| Files on cards: upload, download for members only, removed with their card | `src/server/files.ts`, `src/server/deletes.ts` | `@bolide/storage`, `onServer` |
| The morning digest, in each person's language | `src/server/jobs.ts`, `src/server/i18n.ts` | `@bolide/queue` (cron), `@bolide/i18n` |
| The app: modules, health routes, OpenAPI at `/openapi.json` | `src/app.ts`, `src/server.ts` | `@bolide/core`, `@bolide/vite` |
| The UI | `src/client/` | React, `@bolide/react`, `@bolide/client` |

Some choices worth a look:

- **Board edits are mutators, the rest are routes.** Moving a card, renaming a lane or adding a comment runs in the browser at once and again on the server, which checks membership. Sign-up, invites and uploads need secrets, mail or files, so they are plain routes; the rows they write still reach every browser through the shapes, like any other change.
- **Read rules follow memberships.** Every shape is `{ boardId: { in: query(members, 'boardId', { userId }) } }`, so joining a board (accepting an invite) or being removed from it reloads the user's shapes, and the board appears or goes. `people` reads two levels deep: the users who share a board with me, with their names and emails only.
- **Deletes cascade in the database.** Deleting a board, lane or card deletes the row; Postgres removes what hangs off it, and the sync stream carries each removed row to the browsers. The files of deleted attachments are removed a minute later by a job, which leaves them alone if the deletion rolled back.
- **Positions are numbers.** A card dropped between two others gets the midpoint of their positions, so a move writes one row.

## Production

```bash
docker compose up -d --build   # the app, Postgres and Mailpit: http://localhost:3000
```

The image applies migrations at start, keeps uploads in `/data/uploads` (a volume) and answers `GET /health/ready` when the database does. Settings:

| Variable | |
|---|---|
| `DATABASE_URL` | Postgres, with `wal_level=logical` for `replicationSync` (a trigger is used otherwise) |
| `APP_URL` | The public address, for links in mail |
| `MAIL_API_URL`, `MAIL_FROM` | Mailpit's send API here; for a real provider, change the body in `src/server.ts` (`httpTransport`) |
| `UPLOAD_DIR` | Where files go. For several instances, use `s3Storage` from `@bolide/storage` instead |
| `REPLICATION_SLOT` | One per running instance (see the [deployment guide](https://github.com/dispbd/bolide/blob/main/docs/guide/deployment.md)) |

Jobs are kept in Postgres (`postgresQueue`), so the digest runs once a day however many instances there are. The login limit counts in memory per instance; with several, give `cacheModule` a `redisStore`.
