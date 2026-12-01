import { authenticated, CurrentSession, hashPassword, verifyPassword } from '@bolide/auth'
import { defineRoute, defineService, HttpError } from '@bolide/core'
import * as v from 'valibot'
import { Db } from './db.ts'
import { T } from './i18n.ts'

export interface User {
  id: string
  email: string
  name: string
  locale: string
}

export const Users = defineService({
  name: 'Users',
  inject: { sql: Db },
  factory: ({ sql }) => ({
    async find(id: string): Promise<User | undefined> {
      const [user] = await sql<User[]>`select id, email, name, locale from users where id = ${id}`
      return user
    },
    async byEmail(email: string) {
      const [user] = await sql<(User & { passwordHash: string })[]>`select id, email, name, locale, password_hash as "passwordHash" from users where email = ${email}`
      return user
    },
    /** The new user, or undefined when the email is taken. */
    async create(user: User & { passwordHash: string }) {
      const rows = await sql`insert into users (id, email, name, password_hash, locale)
        values (${user.id}, ${user.email}, ${user.name}, ${user.passwordHash}, ${user.locale}) on conflict (email) do nothing returning id`
      return rows.length ? user : undefined
    },
  }),
})

/** The signed-in user's id, for the data module's rules and mutators. */
export const UserId = defineService({
  name: 'UserId',
  scope: 'request',
  inject: { session: CurrentSession },
  factory: ({ session }) => session.userId,
})

const email = v.pipe(v.string(), v.trim(), v.toLowerCase(), v.email('that is not an email address'), v.maxLength(200))
const password = v.pipe(v.string(), v.minLength(8, 'a password has at least 8 characters'), v.maxLength(200))
const publicUser = ({ id, email, name }: User) => ({ id, email, name })
const UserBody = v.object({ id: v.string(), email: v.string(), name: v.string() })

export const signUp = defineRoute({
  method: 'POST',
  path: '/api/signup',
  summary: 'Create an account and sign in',
  body: v.object({ name: v.pipe(v.string(), v.trim(), v.minLength(1, 'say what to call you'), v.maxLength(100)), email, password }),
  response: UserBody,
  status: 201,
  inject: { users: Users, session: CurrentSession, t: T },
  handler: async ({ body }, { users, session, t }) => {
    const user = await users.create({ id: crypto.randomUUID(), name: body.name, email: body.email, passwordHash: await hashPassword(body.password), locale: t.locale })
    if (!user) throw new HttpError(409, 'there is already an account with that email')
    await session.login(user.id)
    return publicUser(user)
  },
})

/**
 * Five failed sign-ins for an email lock it for 15 minutes. Each attempt is counted before the password is checked,
 * in one statement, so parallel guesses are counted too; a success clears the count. In Postgres, so every
 * instance shares it.
 */
const MAX_ATTEMPTS = 5
const dummyHash = hashPassword(crypto.randomUUID())

export const logIn = defineRoute({
  method: 'POST',
  path: '/api/login',
  summary: 'Sign in',
  body: v.object({ email, password: v.string() }),
  response: UserBody,
  inject: { users: Users, session: CurrentSession, sql: Db },
  handler: async ({ body }, { users, session, sql }) => {
    const [{ count }] = await sql<[{ count: number }]>`
      insert into login_failures (email, count, until) values (${body.email}, 1, now() + interval '15 minutes')
      on conflict (email) do update set
        count = case when login_failures.until <= now() then 1 else login_failures.count + 1 end,
        until = case when login_failures.until <= now() then excluded.until else login_failures.until end
      returning count`
    if (count > MAX_ATTEMPTS) throw new HttpError(429, 'too many wrong passwords; try again in 15 minutes')
    const user = await users.byEmail(body.email)
    // Hash anyway when there is no such user, so the answer takes as long either way.
    const ok = await verifyPassword(body.password, user?.passwordHash ?? (await dummyHash))
    if (!user || !ok) throw new HttpError(401, 'wrong email or password')
    await sql`delete from login_failures where email = ${body.email}`
    await session.login(user.id)
    return publicUser(user)
  },
})

export const logOut = defineRoute({
  method: 'POST',
  path: '/api/logout',
  summary: 'Sign out',
  inject: { session: CurrentSession },
  handler: async (_ctx, { session }) => {
    await session.logout()
  },
})

export const me = defineRoute({
  method: 'GET',
  path: '/api/me',
  summary: 'The signed-in user',
  use: [authenticated],
  response: UserBody,
  inject: { session: CurrentSession, users: Users },
  handler: async (_ctx, { session, users }) => {
    const user = await users.find(session.userId!)
    if (!user) throw new HttpError(401, 'not signed in')
    return publicUser(user)
  },
})
