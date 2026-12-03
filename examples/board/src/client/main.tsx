import { createClient } from '@bolide/client'
import { electricTransport } from '@bolide/client/electric'
import { indexedDbStorage } from '@bolide/client/idb'
import { BolideProvider } from '@bolide/react'
import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { mutators } from '../shared/schema.ts'
import { api, ApiError, type Me } from './api.ts'
import { App } from './App.tsx'
import { SignIn } from './SignIn.tsx'

const root = createRoot(document.getElementById('root')!)

// Who is signed in decides everything else: the sign-in page, or the boards. Offline, the last user seen will do,
// so a reload without a connection still shows the saved boards.
let me: Me | undefined
try {
  me = await api<Me>('/api/me')
  localStorage.setItem('me', JSON.stringify(me))
} catch (e) {
  if (e instanceof ApiError && e.status === 401) localStorage.removeItem('me')
  else me = JSON.parse(localStorage.getItem('me') ?? 'null') ?? undefined
}

if (!me) {
  root.render(
    <StrictMode>
      <SignIn />
    </StrictMode>,
  )
} else {
  const user = me
  const client = createClient({
    transport: electricTransport(),
    mutators,
    userId: () => user.id,
    // Rows and unsent changes are kept per user in IndexedDB: a reload shows the board at once, offline too.
    storage: indexedDbStorage(),
    onRejected: (m, e) => console.warn(`${m.name} was refused: ${e.message}`),
  })
  const signOut = async () => {
    await api('/api/logout', { method: 'POST' })
    await client.clearStorage()
    localStorage.removeItem('me')
    location.assign('/')
  }
  root.render(
    <StrictMode>
      <BolideProvider client={client}>
        <App me={user} signOut={signOut} />
      </BolideProvider>
    </StrictMode>,
  )
}
