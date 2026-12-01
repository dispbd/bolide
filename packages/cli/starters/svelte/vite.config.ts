import { bolide } from '@bolide/vite'
import { svelte } from '@sveltejs/vite-plugin-svelte'
import { defineConfig } from 'vite'

// `npm run dev`: the page and the browser code from Vite (with hot reload), the API from the app in src/server.ts.
// `npm run build`: the browser build in dist/client and a server in dist/server that serves both.
export default defineConfig({
  plugins: [svelte(), bolide({ server: 'src/server.ts' })],
  server: { port: 3000 },
})
