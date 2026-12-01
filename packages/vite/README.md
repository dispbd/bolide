# @bolide/vite

A [Vite](https://vite.dev) plugin for Bolide apps with a browser UI: one dev server for the page and the API, and a production build that serves both.

```ts
// vite.config.ts
import { bolide } from '@bolide/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({ plugins: [react(), bolide({ server: 'src/server.ts' })] })
```

```ts
// src/server.ts: the app, or a function that makes it
import { createApp } from '@bolide/core'
export default () => createApp({ modules: [AppModule] })
```

**`vite` (development).** Requests for the app's routes (any method, so a wrong one gets the app's 405) go to the app; everything else is Vite's: `index.html`, the browser code with hot reload, assets. When a file the server imports changes, the app is closed (`onDestroy` hooks run) and made again on the next request; the browser keeps its state. An error while making the app shows in Vite's overlay. The OpenAPI document and the health routes go to the app too (`app.otherPaths`); other paths that belong to the app without being routes (a handler of your own in front of `app.fetch`) go in `paths: ['/webhooks']`.

**`vite build`.** Builds the browser into `dist/client` and a server into `dist/server/index.js`. `node dist/server/index.js` makes the app and serves it on `PORT` (default 3000) and `HOST`, with the browser build in front:

- the app's routes go to the app;
- files from `dist/client` are served, the hashed ones under `/assets/` with a year of caching, the rest with `no-cache`;
- a browser asking for a page with no file (a client-side route like `/lists/42`) gets `index.html`;
- anything else is the app's, including its 404.

Dependencies stay in `node_modules` (Vite's default for the server build), so deploy them with the build. The server closes the app on `SIGTERM` and `SIGINT`.

**Your own server.** `serve(app, { dir })` from `@bolide/vite/serve` is that same front for any app; it doesn't import Vite, so it's safe in production code:

```ts
import { listen } from '@bolide/core/node'
import { serve } from '@bolide/vite/serve'
await listen(serve(await createServer(), { dir: 'dist/client' }))
```

Vite 7 and 8 are supported (a peer dependency). Vite needs Node ^20.19 or >=22.12, so an app built with it does too; the rest of Bolide runs on Node 20.6.
