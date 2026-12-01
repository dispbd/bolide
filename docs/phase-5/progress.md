# Phase 5 progress

| # | Step | Status |
|---|---|---|
| 1 | Svelte and Solid | Done |
| 2 | Vite plugin | Done |
| 3 | Starters | Not started |
| 4 | Deployment | Not started |
| 5 | Docs | Not started |

## Notes

- Phase 4 merged into `main` (PR #6). Before merging, Electric ran live in Docker: the client's end-to-end test passes on it and `bench:sync` measures it.
- Step 1: `@bolide/svelte` is plain `svelte/store` stores, so it needs no compiler and works in Svelte 4 and 5; a test compiles a Svelte 5 component that reads them with `$store` and renders it on the server. `@bolide/solid` is signals; its tests run on the browser build of solid-js (`--conditions=browser`, in `packages/*/test/browser/`), since the server build tracks nothing. It was also checked by hand on Solid 1.9. Both are made with `bolide(client)` instead of a provider: one client per tab, created next to the app's entry.
- Step 2: `@bolide/vite` runs the app inside Vite's dev server: requests that match the app's routes (plus `paths` such as `/openapi.json`) go to the app, the rest to Vite with HMR. The app is loaded through Vite's SSR module runner, and a change to a server module closes it and makes it again on the next request. `vite build` builds the browser and a server (`dist/server/index.js`) that serves the app with the browser build in front: hashed assets are cached forever, the page is revalidated, and an HTML request with no file extension gets the page, for client-side routes. `@bolide/core/node` gained `nodeHandler()` to mount an app in another Node server. The todos example moved to Vite (one process in development; the browser gets its user from `GET /api/me`) and was checked in Chromium in dev and in production. `pack:check` builds it from the tarballs: 91 KB of JS gzipped, React included.
