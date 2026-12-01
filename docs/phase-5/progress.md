# Phase 5 progress

| # | Step | Status |
|---|---|---|
| 1 | Svelte and Solid | Done |
| 2 | Vite plugin | Not started |
| 3 | Starters | Not started |
| 4 | Deployment | Not started |
| 5 | Docs | Not started |

## Notes

- Phase 4 merged into `main` (PR #6). Before merging, Electric ran live in Docker: the client's end-to-end test passes on it and `bench:sync` measures it.
- Step 1: `@bolide/svelte` is plain `svelte/store` stores, so it needs no compiler and works in Svelte 4 and 5; a test compiles a Svelte 5 component that reads them with `$store` and renders it on the server. `@bolide/solid` is signals; its tests run on the browser build of solid-js (`--conditions=browser`, in `packages/*/test/browser/`), since the server build tracks nothing. It was also checked by hand on Solid 1.9. Both are made with `bolide(client)` instead of a provider: one client per tab, created next to the app's entry.
