import { createClient } from '@bolide/client'
import { electricTransport } from '@bolide/client/electric'
import { indexedDbStorage } from '@bolide/client/idb'
import { BolideProvider } from '@bolide/react'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { mutators } from '../shared/schema.ts'
import { App } from './App.tsx'

// This browser's anonymous user (the server sets the cookie on the first visit). The client uses the id only for
// optimistic runs. Offline, the last one seen will do.
const userId = await fetch('/api/me')
  .then((r) => r.json() as Promise<{ userId: string }>)
  .then(({ userId }) => (localStorage.setItem('userId', userId), userId))
  .catch(() => localStorage.getItem('userId') ?? undefined)

const client = createClient({
  transport: electricTransport(),
  mutators,
  userId: () => userId,
  // A reload shows the last rows at once, and changes made offline are sent when the server is back.
  storage: indexedDbStorage(),
  onRejected: (m, e) => console.warn(`${m.name} was refused: ${e.message}`),
})

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BolideProvider client={client}>
      <App />
    </BolideProvider>
  </StrictMode>,
)
