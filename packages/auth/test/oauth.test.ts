import { describe, test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { createApp, createLogger, defineModule, defineRoute, defineService, HttpError } from '@bolide/core'
import { authModule, CurrentSession, github, google, oauthModule, Sessions, type OAuthProfile } from '../src/index.ts'

const quiet = createLogger({ write: () => {} })
const me = defineRoute({ method: 'GET', path: '/me', inject: { session: CurrentSession }, handler: (_c, { session }) => ({ userId: session.userId ?? null }) })

/** GitHub's and Google's endpoints, as far as sign-in uses them. */
function fakeProviders(seen: { verifier?: string; redirect?: string }) {
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input)
    if (url === 'https://github.com/login/oauth/access_token' || url === 'https://oauth2.googleapis.com/token') {
      const body = new URLSearchParams(String(init!.body))
      seen.verifier = body.get('code_verifier')!
      seen.redirect = body.get('redirect_uri')!
      if (body.get('code') !== 'good' || body.get('client_secret') !== 'shh') return Response.json({ error: 'bad_verification_code' })
      return Response.json({ access_token: 'tok', token_type: 'bearer' })
    }
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer tok')
    if (url === 'https://api.github.com/user') return Response.json({ id: 42, login: 'octo', name: null, avatar_url: 'https://a/42' })
    if (url === 'https://api.github.com/user/emails') return Response.json([{ email: 'old@x.io', primary: false, verified: true }, { email: 'octo@x.io', primary: true, verified: true }])
    if (url === 'https://openidconnect.googleapis.com/v1/userinfo') return Response.json({ sub: 'g-1', email: 'g@x.io', email_verified: false, name: 'Gee' })
    return new Response('not found', { status: 404 })
  }) as typeof fetch
}

describe('oauthModule', () => {
  test('signs in through a provider and lands on next; the state ties the callback to the browser', async () => {
    const seen: { verifier?: string; redirect?: string } = {}
    const profiles: OAuthProfile[] = []
    const Accounts = defineService({ name: 'Accounts', factory: () => ({ link: (p: OAuthProfile) => `user:${p.provider}:${p.id}` }) })
    const accounts = defineModule({ name: 'accounts', providers: [Accounts], exports: [Accounts] })
    const app = await createApp({
      modules: [
        authModule(),
        accounts,
        oauthModule({
          providers: [github({ clientId: 'gh-id', clientSecret: 'shh' }), google({ clientId: 'g-id', clientSecret: 'shh' })],
          inject: { accounts: Accounts },
          imports: [accounts],
          signIn: (profile, { accounts }) => {
            profiles.push(profile)
            if (!profile.email) throw new HttpError(403, 'no verified email', undefined, 'no_email')
            return accounts.link(profile)
          },
          baseUrl: 'https://app.example.com',
          failureRedirect: '/signin',
          fetch: fakeProviders(seen),
        }),
        defineModule({ name: 'r', routes: [me] }),
      ],
      use: [Sessions],
      logger: quiet,
    })
    const get = (path: string, cookie = '') => app.fetch(new Request(`http://internal${path}`, { headers: cookie ? { cookie } : {} }))
    const cookieOf = (res: Response, name: string) => res.headers.getSetCookie().find((c) => c.startsWith(`${name}=`))?.split(';')[0]

    const started = await get('/auth/github?next=/boards/7')
    assert.equal(started.status, 302)
    const to = new URL(started.headers.get('location')!)
    assert.equal(to.origin + to.pathname, 'https://github.com/login/oauth/authorize')
    assert.equal(to.searchParams.get('client_id'), 'gh-id')
    assert.equal(to.searchParams.get('redirect_uri'), 'https://app.example.com/auth/github/callback')
    assert.equal(to.searchParams.get('code_challenge_method'), 'S256')
    const state = to.searchParams.get('state')!
    const stateCookie = cookieOf(started, 'oauth_github')!
    assert.equal(stateCookie, `oauth_github=${state}`)
    assert.match(started.headers.getSetCookie()[0]!, /Path=\/auth\/github; Max-Age=600; HttpOnly; SameSite=Lax; Secure/)

    // A callback link opened in another browser (no state cookie) is refused.
    assert.equal((await get(`/auth/github/callback?code=good&state=${state}`)).headers.get('location'), '/signin?error=invalid_state')

    const done = await get(`/auth/github/callback?code=good&state=${state}`, stateCookie)
    assert.equal(done.headers.get('location'), '/boards/7')
    assert.equal(createHash('sha256').update(seen.verifier!).digest('base64url'), to.searchParams.get('code_challenge'), 'PKCE')
    assert.equal(seen.redirect, 'https://app.example.com/auth/github/callback')
    assert.deepEqual(profiles[0], { provider: 'github', id: '42', email: 'octo@x.io', name: 'octo', avatarUrl: 'https://a/42' })
    const sid = cookieOf(done, 'sid')!
    assert.match(cookieOf(done, 'oauth_github')!, /^oauth_github=$/, 'the state cookie is cleared')
    assert.deepEqual(await (await get('/me', sid)).json(), { userId: 'user:github:42' })

    // A state works once.
    assert.equal((await get(`/auth/github/callback?code=good&state=${state}`, stateCookie)).headers.get('location'), '/signin?error=invalid_state')

    // Google without a verified email: signIn refuses with its own code. A bad next falls back to /.
    const g = await get('/auth/google?next=//evil.example')
    const gState = new URL(g.headers.get('location')!).searchParams.get('state')!
    const refused = await get(`/auth/google/callback?code=good&state=${gState}`, cookieOf(g, 'oauth_google'))
    assert.equal(refused.headers.get('location'), '/signin?error=no_email')
    assert.deepEqual(profiles[1], { provider: 'google', id: 'g-1', email: undefined, name: 'Gee', avatarUrl: undefined })

    // A next that a browser would read as another site goes to / instead (browsers drop the tab in `/\t/evil`).
    for (const next of ['/%09/evil.example', '/%5Cevil.example', '//evil.example', '/%0A/evil.example', 'https://evil.example', '//%5B', '/.//evil.example', '/..//evil.example', '/a/..//evil.example', '/%2e//evil.example', '/./%5Cevil.example']) {
      const s = await get(`/auth/github?next=${next}`)
      const st = new URL(s.headers.get('location')!).searchParams.get('state')!
      assert.equal((await get(`/auth/github/callback?code=good&state=${st}`, cookieOf(s, 'oauth_github'))).headers.get('location'), '/', next)
    }

    // The user said no at the provider; a bad code.
    for (const [query, error] of [['error=access_denied', 'access_denied'], ['code=bad', 'provider_error']] as const) {
      const s = await get('/auth/github')
      const st = new URL(s.headers.get('location')!).searchParams.get('state')!
      assert.equal((await get(`/auth/github/callback?${query}&state=${st}`, cookieOf(s, 'oauth_github'))).headers.get('location'), `/signin?error=${error}`)
    }
    assert.equal((await get('/auth/gitlab')).status, 404)
    await app.close()
  })

  test('mistakes fail at definition', () => {
    const signIn = () => 'x'
    assert.throws(() => oauthModule({ providers: [github({ clientId: '', clientSecret: 'x' })], signIn }), /needs a clientId and a clientSecret/)
    assert.throws(() => oauthModule({ providers: [github({ clientId: 'a', clientSecret: 'b' }), github({ clientId: 'a', clientSecret: 'b' })], signIn }), /two OAuth providers are named "github"/)
    assert.throws(() => oauthModule({ providers: [], signIn, baseUrl: 'https://app.example.com/path' }), /takes an origin/)
    assert.throws(() => oauthModule({ providers: [], signIn, baseUrl: 'app.example.com' }), /takes an origin/)
    assert.throws(() => oauthModule({ providers: [], signIn, failureRedirect: '//[' }), /a path on this site/)
    assert.throws(() => oauthModule({ providers: [], signIn, failureRedirect: 'https://evil.example' }), /a path on this site/)
  })
})
