# Bolide guide

Bolide is a Node.js and TypeScript framework for apps whose data is live: modules and dependency injection on the server, changes that show in the browser at once and are checked again on the server, and the usual parts of a web app (sessions, jobs, mail, files) built in.

1. [Getting started](getting-started.md): make a project, run it, add a route and a test.
2. [Modules and services](modules.md): how an app is put together, config, and replacing services in tests.
3. [Routes](routes.md): input, output, errors, middleware and guards, OpenAPI.
4. [Batteries](batteries.md): sessions and passwords, translations, jobs, mail, cache and files, in one sign-up flow.
5. [Live data](live-data.md): tables, shapes and mutators; the server, the sync sources and the browser client; React, Vue, Svelte and Solid.
6. [Offline](offline.md): what the client keeps, users on shared devices, limits.
7. [Deployment](deployment.md): the build, settings, health routes, Postgres and its replication slots, Docker, Fly.io and Render.

For a complete app that uses most of the packages, see [examples/board](../../examples/board), a team kanban board.

The code on these pages is checked: `npm run typecheck` typechecks each page's blocks together as one module, so the examples change when the packages do. Each package's README is the reference for everything the guide leaves out.
