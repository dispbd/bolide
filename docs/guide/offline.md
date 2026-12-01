# Offline

<!-- check after: live-data.md -->

Give the client a `storage` and the app keeps working through a lost connection and a reload: the rows the user saw are still there, changes made offline show at once, and they are sent, in order, when the server is back.

```ts
import { createClient } from '@bolide/client'
import { electricTransport } from '@bolide/client/electric'
import { indexedDbStorage } from '@bolide/client/idb'

export function startClient(userId: string | undefined) {
  const client = createClient({
    transport: electricTransport(),
    mutators,
    userId: () => userId,
    storage: indexedDbStorage(),
  })
  client.subscribeStatus(() => {
    const { online, pending } = client.status()
    document.title = online ? 'Notes' : `Notes (offline, ${pending} unsent)`
  })
  return client
}
```

`mutators` is the list from [the schema on the live data page](live-data.md#the-schema). The adapters show the same status: `useClientStatus()` in React and Vue, `db.status` in Svelte, `createClientStatus()` in Solid.

## What is kept

- **Rows**, per shape, with the stream position they were at. After a reload a shape is `ready` with them at once, and the stream continues from that position instead of loading everything again.
- **Unsent changes**, in order, until the server confirms or refuses each one. A reload shows them again and sends them with the same ids, so a change whose first request did get through isn't applied twice.

Nothing else changes in the UI code: a change made offline goes through the same `mutate`, shows at once, and is confirmed or rolled back when the server answers.

## Users and shared devices

What is kept belongs to the user the client was made for (`userId()` at creation). Another user in the same browser starts empty and sends nothing of the first one's. When the user changes, make a new client. On sign-out, delete everything kept on the device:

```ts
export async function signOut(client: ReturnType<typeof startClient>) {
  await fetch('/api/logout', { method: 'POST' })
  await client.clearStorage() // every user's rows and unsent changes, on this device
  client.close()
}
```

## Limits

- The page itself still comes from the server. To open the app with no connection at all, cache it with a service worker; Bolide doesn't include one.
- A shape is saved whole each time it changes (at most every 200 ms). That suits the few thousand rows a screen usually shows; for much larger shapes, narrow the rule.
- A change the server refuses when it finally gets it is rolled back then, possibly long after the user made it. `onRejected` in `createClient` hears about every refusal, to tell the user.
- Changes made by others while a device was offline arrive when it reconnects, if they are still in the server's memory (10 minutes by default with `replicationSync`); otherwise the shape loads again.

The [client README](../../packages/client/README.md#offline) has the details.
