import { createApp, createLogger, defineModule, defineRoute } from '@bolide/core'
import { message } from './message.ts'

const hello = defineRoute({ method: 'GET', path: '/api/hello', handler: () => new Response(message) })
const item = defineRoute({ method: 'GET', path: '/api/items/:id', handler: ({ params }) => Response.json({ id: params.id }) })

export default () => createApp({ modules: [defineModule({ name: 'fixture', routes: [hello, item] })], logger: createLogger({ level: 'error' }) })
