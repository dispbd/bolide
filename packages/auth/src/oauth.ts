import { createHash, randomBytes } from 'node:crypto'
import {
  BolideError,
  CurrentRequest,
  defineModule,
  defineRoute,
  defineService,
  HttpError,
  type Deps,
  type Module,
  type Resolved,
  type Service,
} from '@bolide/core'
import { AuthSettings, CurrentSession } from './session.ts'
import { SessionStore } from './store.ts'

/** Who signed in, as the provider says. */
export interface OAuthProfile {
  provider: string
  /** The provider's stable id for the account. Link accounts by this, not by email. */
  id: string
  /** Only an address the provider has verified, or undefined. */
  email: string | undefined
  name: string | undefined
  avatarUrl: string | undefined
}

export interface OAuthProvider {
  /** In the routes: `/auth/github`. */
  readonly name: string
  readonly authorizeUrl: string
  readonly tokenUrl: string
  readonly scope: string
  readonly clientId: string
  readonly clientSecret: string
  /** Reads the profile with the access token. */
  profile(accessToken: string, fetch: typeof globalThis.fetch): Promise<OAuthProfile>
}

export interface ProviderOptions {
  clientId: string
  clientSecret: string
  /** Replaces the default scope. */
  scope?: string
}

const getJson = async (fetch: typeof globalThis.fetch, url: string, token: string) => {
  const res = await fetch(url, { headers: { authorization: `Bearer ${token}`, accept: 'application/json', 'user-agent': 'bolide' } })
  if (!res.ok) throw new Error(`${url} answered ${res.status}`)
  return (await res.json()) as Record<string, unknown>
}
const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)

/** Sign in with GitHub. Create an OAuth app at github.com/settings/developers; its callback is `{baseUrl}/auth/github/callback`. */
export function github(options: ProviderOptions): OAuthProvider {
  return {
    name: 'github',
    authorizeUrl: 'https://github.com/login/oauth/authorize',
    tokenUrl: 'https://github.com/login/oauth/access_token',
    scope: options.scope ?? 'read:user user:email',
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    async profile(token, fetch) {
      const user = await getJson(fetch, 'https://api.github.com/user', token)
      // The public profile email may be unverified; the emails list says which one is.
      const emails = (await getJson(fetch, 'https://api.github.com/user/emails', token).catch(() => [])) as unknown as { email: string; primary: boolean; verified: boolean }[]
      const email = Array.isArray(emails) ? emails.find((e) => e.primary && e.verified)?.email : undefined
      return { provider: 'github', id: String(user.id), email, name: str(user.name) ?? str(user.login), avatarUrl: str(user.avatar_url) }
    },
  }
}

/** Sign in with Google. Create an OAuth client in the Google Cloud console; its redirect URI is `{baseUrl}/auth/google/callback`. */
export function google(options: ProviderOptions): OAuthProvider {
  return {
    name: 'google',
    authorizeUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: 'https://oauth2.googleapis.com/token',
    scope: options.scope ?? 'openid email profile',
    clientId: options.clientId,
    clientSecret: options.clientSecret,
    async profile(token, fetch) {
      const u = await getJson(fetch, 'https://openidconnect.googleapis.com/v1/userinfo', token)
      return { provider: 'google', id: String(u.sub), email: u.email_verified === true ? str(u.email) : undefined, name: str(u.name), avatarUrl: str(u.picture) }
    },
  }
}

export interface OAuthModuleOptions<D extends Deps> {
  /** Providers, or a service that builds them (from config). */
  providers: readonly OAuthProvider[] | Service<readonly OAuthProvider[], any>
  /** Services `signIn` needs. */
  inject?: D
  /**
   * Finds or creates the user for a profile and returns their id, which is signed in. Throw an `HttpError` to
   * refuse (no verified email, say): the browser goes to `failureRedirect` with `?error=`.
   */
  signIn: (profile: OAuthProfile, deps: Resolved<D>) => Promise<string> | string
  /** The app's public origin, for the callback URL: `https://app.example.com`. Default: the request's origin. */
  baseUrl?: string
  /** Default `/auth`: `GET /auth/github` starts, `GET /auth/github/callback` finishes. */
  prefix?: string
  /** Where a failed sign-in lands, with `?error=<code>`. Default `/`. */
  failureRedirect?: string
  /** Modules whose exports `inject` or a `providers` service needs. */
  imports?: readonly Module[]
  /** Replaceable in tests. */
  fetch?: typeof globalThis.fetch
}

const STATE_TTL = 10 * 60_000
/** A path on this site, or undefined. Parsed like a browser would (which drops tabs and newlines), so `/\t/evil.com` is refused. */
const localPath = (p: string | null | undefined) => {
  if (!p || !p.startsWith('/') || !URL.canParse(p, 'http://local.invalid')) return undefined
  const u = new URL(p, 'http://local.invalid')
  const path = u.pathname + u.search + u.hash
  // Dot segments can leave a protocol-relative path behind: `/.//evil.com` becomes `//evil.com`.
  return u.origin === 'http://local.invalid' && !path.startsWith('//') ? path : undefined
}
const b64url = (b: Buffer) => b.toString('base64url')

/**
 * Sign-in with OAuth providers: `GET /auth/github?next=/boards` sends the browser to GitHub, and the callback
 * signs the user in with the id `signIn` returns, then goes to `next`. The state and PKCE verifier stay in the
 * session store, tied to the browser by a short-lived cookie. Needs `authModule()` and the `Sessions` middleware.
 */
export function oauthModule<D extends Deps = {}>(options: OAuthModuleOptions<D>): Module {
  const prefix = (options.prefix ?? '/auth').replace(/\/$/, '')
  if (!prefix.startsWith('/')) throw new BolideError(`oauthModule prefix must start with "/", got "${options.prefix}".`)
  if (options.baseUrl !== undefined && (!URL.canParse(options.baseUrl) || new URL(options.baseUrl).origin !== options.baseUrl.replace(/\/$/, ''))) throw new BolideError(`oauthModule baseUrl takes an origin like "https://app.example.com", got "${options.baseUrl}".`)
  const failure = localPath(options.failureRedirect ?? '/')
  if (!failure) throw new BolideError('oauthModule failureRedirect must be a path on this site, like "/signin".')
  const checkProviders = (list: readonly OAuthProvider[]) => {
    const byName = new Map<string, OAuthProvider>()
    for (const p of list) {
      if (!/^[a-z][a-z0-9-]*$/.test(p.name)) throw new BolideError(`OAuth provider name "${p.name}" must be lowercase letters, digits and dashes.`)
      if (byName.has(p.name)) throw new BolideError(`two OAuth providers are named "${p.name}".`)
      if (!p.clientId || !p.clientSecret) throw new BolideError(`OAuth provider "${p.name}" needs a clientId and a clientSecret.`)
      byName.set(p.name, p)
    }
    return byName
  }
  const given = options.providers
  const isService = !Array.isArray(given)
  const Providers = defineService<ReadonlyMap<string, OAuthProvider>>({
    name: 'OAuthProviders',
    inject: isService ? { list: given as Service<readonly OAuthProvider[], any> } : {},
    factory: (deps: { list?: readonly OAuthProvider[] }) => checkProviders(deps.list ?? (given as readonly OAuthProvider[])),
  })
  if (!isService) checkProviders(given as readonly OAuthProvider[]) // fail at definition when we can
  const SignInDeps = defineService({ name: 'OAuthSignIn', inject: options.inject ?? ({} as D), factory: (d) => d })
  const fetch = options.fetch ?? globalThis.fetch
  const cookieName = (provider: string) => `oauth_${provider}`
  const stateKey = (state: string) => `oauth:${createHash('sha256').update(state).digest('base64url')}`

  const callbackUrl = (request: Request, provider: string) => `${options.baseUrl?.replace(/\/$/, '') ?? new URL(request.url).origin}${prefix}/${provider}/callback`
  const redirect = (location: string, cookie?: string) => new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store', ...(cookie ? { 'set-cookie': cookie } : {}) } })
  const stateCookie = (settings: AuthSettings, provider: string, value: string, maxAge: number) =>
    [`${cookieName(provider)}=${value}`, `Path=${prefix}/${provider}`, `Max-Age=${maxAge}`, 'HttpOnly', 'SameSite=Lax', ...(settings.cookie.secure ? ['Secure'] : [])].join('; ')
  const fail = (code: string, settings: AuthSettings, provider: string) => {
    const to = new URL(failure, 'http://x')
    to.searchParams.set('error', code)
    return redirect(to.pathname + to.search, stateCookie(settings, provider, '', 0))
  }

  const start = defineRoute({
    method: 'GET',
    path: `${prefix}/:provider`,
    inject: { providers: Providers, store: SessionStore, settings: AuthSettings },
    handler: async ({ params, request }, { providers, store, settings }) => {
      const p = providers.get(params.provider)
      if (!p) throw new HttpError(404, `no OAuth provider "${params.provider}"`)
      const state = b64url(randomBytes(32))
      const verifier = b64url(randomBytes(32))
      const next = localPath(new URL(request.url).searchParams.get('next')) ?? '/'
      await store.set(stateKey(state), JSON.stringify({ provider: p.name, verifier, next }), STATE_TTL)
      const url = new URL(p.authorizeUrl)
      url.search = new URLSearchParams({
        response_type: 'code',
        client_id: p.clientId,
        redirect_uri: callbackUrl(request, p.name),
        scope: p.scope,
        state,
        code_challenge: b64url(createHash('sha256').update(verifier).digest()),
        code_challenge_method: 'S256',
      }).toString()
      return redirect(url.toString(), stateCookie(settings, p.name, state, STATE_TTL / 1000))
    },
  })

  const callback = defineRoute({
    method: 'GET',
    path: `${prefix}/:provider/callback`,
    inject: { providers: Providers, store: SessionStore, settings: AuthSettings, session: CurrentSession, deps: SignInDeps, request: CurrentRequest },
    handler: async ({ params }, { providers, store, settings, session, deps, request }) => {
      const p = providers.get(params.provider)
      if (!p) throw new HttpError(404, `no OAuth provider "${params.provider}"`)
      const query = new URL(request.url).searchParams
      const state = query.get('state') ?? ''
      // The state must come back to the browser that started: a link from elsewhere has no such cookie.
      const cookie = request.headers.get('cookie')?.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${cookieName(p.name)}=`))?.slice(cookieName(p.name).length + 1)
      if (!state || cookie !== state) return fail('invalid_state', settings, p.name)
      const text = await store.get(stateKey(state))
      await store.delete(stateKey(state))
      const saved = text ? (JSON.parse(text) as { provider: string; verifier: string; next: string }) : undefined
      if (!saved || saved.provider !== p.name) return fail('invalid_state', settings, p.name)
      if (query.get('error')) return fail(query.get('error') === 'access_denied' ? 'access_denied' : 'provider_error', settings, p.name)
      const code = query.get('code')
      if (!code) return fail('provider_error', settings, p.name)

      let profile: OAuthProfile
      try {
        const res = await fetch(p.tokenUrl, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
          body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: callbackUrl(request, p.name), client_id: p.clientId, client_secret: p.clientSecret, code_verifier: saved.verifier }),
        })
        const body = (await res.json().catch(() => ({}))) as { access_token?: string; error?: string }
        if (!res.ok || !body.access_token) throw new Error(`token exchange failed: ${body.error ?? res.status}`)
        profile = await p.profile(body.access_token, fetch)
      } catch {
        return fail('provider_error', settings, p.name)
      }
      let userId: string
      try {
        userId = await options.signIn(profile, deps as Resolved<D>)
      } catch (e) {
        if (e instanceof HttpError) return fail(e.code, settings, p.name)
        throw e
      }
      await session.login(userId, { provider: p.name })
      return redirect(saved.next, stateCookie(settings, p.name, '', 0))
    },
  })

  return defineModule({
    name: 'oauth',
    imports: options.imports,
    providers: [Providers, SignInDeps],
    routes: [start, callback],
  })
}
