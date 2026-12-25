/**
 * Offline integration test for the Keycloak auth plugin: drives the actual
 * package entry (`../../index.js`) through a stubbed Cordis context against
 * the mock OIDC provider, covering the whole flow:
 *
 *   document redirect -> login -> authorize -> callback (PKCE + nonce +
 *   RS256 + roles) -> session cookie -> provider admission -> logout,
 *   plus negative cases (wrong audience, tampered cookie, missing role,
 *   bad state, token-query bypass, entry-url contribution).
 *
 * Run standalone with `node tests/offline/run-test.mjs` from anywhere: the
 * bootstrap below links the vendored `@deepseek-ai/schemastery` peer for the
 * package, which a repository `pnpm install` would otherwise provide.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, symlinkSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { startMockIdp } from './mock-idp.mjs'

const packageRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..')
const vendoredSchemastery = resolve(packageRoot, '../../../vendor/schemastery')
const peerLinkDirectory = resolve(packageRoot, 'node_modules/@deepseek-ai')
const peerLink = resolve(peerLinkDirectory, 'schemastery')
if (!existsSync(peerLink)) {
  if (!existsSync(vendoredSchemastery)) throw new Error(`vendored schemastery not found at ${vendoredSchemastery}`)
  mkdirSync(peerLinkDirectory, { recursive: true })
  symlinkSync(relative(peerLinkDirectory, vendoredSchemastery), peerLink, 'dir')
}
const plugin = await import('../../index.js')

process.env.DSH_KEYCLOAK_CLIENT_SECRET = 'test-secret'

function makeStub() {
  const providers = []
  const routes = []
  const requestListeners = []
  const entryListeners = []
  const credentialsStore = new Map()
  const peers = []
  let nextId = 0
  const connection = {
    createPeer(options) {
      const peer = {
        id: `peer-${++nextId}`,
        principal: options.principal,
        interactions: options.interactions ?? 'answer',
        signal: { aborted: false },
        disposed: false,
        async dispose() { this.disposed = true; this.signal.aborted = true },
      }
      peers.push(peer)
      return peer
    },
    admit(request) {
      for (const provider of providers) {
        const peer = provider.authenticate(request)
        if (peer !== undefined) return { peer }
      }
      return { rejection: 401 }
    },
  }
  connection.authentication = { register(provider) { providers.push(provider) } }
  const webServer = {
    protocol: 'http:',
    register(route) { routes.push(route); return () => {} },
  }
  const webCtx = {
    webServer,
    connection,
    on(event, listener) { requestListeners.push(listener) },
    effect(fn) { const dispose = fn(); return () => (typeof dispose === 'function' ? dispose() : undefined) },
  }
  const ctx = {
    logger: { warn: (...args) => console.error('[stub warn]', ...args) },
    effect(fn) { const dispose = fn(); return () => (typeof dispose === 'function' ? dispose() : undefined) },
    on(event, listener) { entryListeners.push(listener) },
    get(name) { return name === 'webServer' ? webServer : undefined },
    inject(_deps, callback) { return callback(webCtx) },
    connection,
    credentials: {
      async modifyRecord(key, mutation) {
        const result = await mutation(credentialsStore.get(key))
        if (result !== undefined) credentialsStore.set(key, result)
        return credentialsStore.get(key)
      },
      async resolve() { return undefined },
    },
  }
  return { ctx, providers, routes, requestListeners, entryListeners, credentialsStore, peers }
}

function makeRequest({ method = 'GET', url = '/', headers = {} }) {
  return { method, url, headers, socket: { destroyed: false }, signal: { aborted: false } }
}

function makeResponse() {
  return {
    destroyed: false,
    status: 0,
    headers: {},
    body: '',
    ended: false,
    writeHead(status, headers) { this.status = status; this.headers = headers },
    end(chunk) { if (chunk !== undefined) this.body += chunk; this.ended = true },
  }
}

async function applyPlugin(stub, config) {
  await plugin.apply(stub.ctx, config)
}

const HOST = '127.0.0.1:3080'
const LOGIN_PATH = '/auth/keycloak/login'
const CALLBACK_PATH = '/auth/keycloak/callback'
const LOGOUT_PATH = '/auth/keycloak/logout'

async function runLoginFlow(stub, idp, { requiredRoles }) {
  await applyPlugin(stub, {
    issuer: idp.issuer,
    clientId: 'bims-spa',
    clientSecretEnv: 'DSH_KEYCLOAK_CLIENT_SECRET',
    redirectUri: '',
    requiredRoles,
    sessionMaxAgeHours: 1,
  })
  const login = stub.routes.find(route => route.path === LOGIN_PATH)
  const callback = stub.routes.find(route => route.path === CALLBACK_PATH)

  // 1. Login route: 303 to the realm authorize endpoint with a full PKCE request.
  const loginResponse = makeResponse()
  await login.handler(makeRequest({ url: LOGIN_PATH, headers: { host: HOST } }), loginResponse)
  assert.equal(loginResponse.status, 303, 'login route must redirect')
  const authorizeUrl = new URL(loginResponse.headers.location)
  assert.equal(authorizeUrl.origin + authorizeUrl.pathname, `${idp.issuer}/protocol/openid-connect/auth`)
  assert.equal(authorizeUrl.searchParams.get('client_id'), 'bims-spa')
  assert.equal(authorizeUrl.searchParams.get('response_type'), 'code')
  assert.equal(authorizeUrl.searchParams.get('code_challenge_method'), 'S256')
  assert.equal(authorizeUrl.searchParams.get('scope'), 'openid profile email')
  assert.ok(authorizeUrl.searchParams.get('code_challenge')?.length >= 40)
  assert.ok(authorizeUrl.searchParams.get('state'))
  assert.ok(authorizeUrl.searchParams.get('nonce'))
  const expectedRedirect = `http://${HOST}/auth/keycloak/callback`
  assert.equal(authorizeUrl.searchParams.get('redirect_uri'), expectedRedirect)

  // 2. The IdP answers the authorize request with code + state echo.
  const authorization = await fetch(authorizeUrl.href, { redirect: 'manual' })
  assert.equal(authorization.status, 302, 'mock IdP must redirect back')
  const back = new URL(authorization.headers.get('location'))
  assert.equal(back.origin + back.pathname, expectedRedirect)
  assert.equal(back.searchParams.get('state'), authorizeUrl.searchParams.get('state'))

  // 3. Callback route: exchange, verify, mint the session cookie.
  const callbackResponse = makeResponse()
  await callback.handler(
    makeRequest({ url: `${CALLBACK_PATH}?${back.searchParams.toString()}`, headers: { host: HOST } }),
    callbackResponse,
  )
  return { callbackResponse, authorizeUrl }
}

const idp = await startMockIdp({
  expectedClientId: 'bims-spa',
  expectedClientSecret: 'test-secret',
  expectedRedirectUri: `http://${HOST}/auth/keycloak/callback`,
  roles: ['dsh-user', 'default-roles-test'],
})

let failures = 0
function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => console.log(`ok - ${name}`))
    .catch(error => { failures += 1; console.error(`FAIL - ${name}:`, error.message) })
}

// --- happy path -------------------------------------------------------------
const happy = makeStub()
await applyPlugin(happy, {
  issuer: idp.issuer,
  clientId: 'bims-spa',
  clientSecretEnv: 'DSH_KEYCLOAK_CLIENT_SECRET',
  redirectUri: '',
  requiredRoles: ['dsh-user'],
  sessionMaxAgeHours: 1,
})
const loginRoute = happy.routes.find(route => route.path === LOGIN_PATH)
const callbackRoute = happy.routes.find(route => route.path === CALLBACK_PATH)
const logoutRoute = happy.routes.find(route => route.path === LOGOUT_PATH)
const provider = happy.providers.at(-1)

await check('document middleware redirects unauthenticated html navigations', async () => {
  let passed = false
  await happy.requestListeners[0](makeRequest({ url: '/', headers: { host: HOST, accept: 'text/html' } }), makeResponse(), async () => { passed = true })
  assert.equal(passed, false, 'must not fall through')
})

await check('document middleware keeps token-query requests on the launch-token path', async () => {
  const response = makeResponse()
  let passed = false
  await happy.requestListeners[0](makeRequest({ url: '/?token=abc', headers: { host: HOST, accept: 'text/html' } }), response, async () => { passed = true })
  assert.equal(passed, true, 'must fall through to the launch-token provider')
  assert.equal(response.status, 0)
})

await check('document middleware leaves non-html clients alone', async () => {
  let passed = false
  await happy.requestListeners[0](makeRequest({ url: '/', headers: { host: HOST, accept: '*/*' } }), makeResponse(), async () => { passed = true })
  assert.equal(passed, true)
})

const { callbackResponse } = await runLoginFlow(happy, idp, { requiredRoles: ['dsh-user'] })
await check('callback mints a session cookie and redirects to the root', async () => {
  assert.equal(callbackResponse.status, 303)
  assert.equal(callbackResponse.headers.location, `http://${HOST}/`)
  const setCookie = callbackResponse.headers['set-cookie']
  assert.match(setCookie, /^dsh-kc-[A-Za-z0-9_-]{43}=/)
  assert.match(setCookie, /Path=\/; HttpOnly; SameSite=Lax/)
  assert.match(setCookie, /Max-Age=3600/)
})

const sessionCookie = callbackResponse.headers['set-cookie'].split(';')[0]
await check('provider admits the session cookie for its audience', async () => {
  const peer = provider.authenticate(makeRequest({ headers: { host: HOST, cookie: sessionCookie } }))
  assert.ok(peer, 'must admit')
  assert.equal(peer.principal.kind, 'owner')
})

await check('provider reuses one Peer per session', async () => {
  const first = provider.authenticate(makeRequest({ headers: { host: HOST, cookie: sessionCookie } }))
  const second = provider.authenticate(makeRequest({ headers: { host: HOST, cookie: sessionCookie } }))
  assert.equal(first, second)
})

await check('provider rejects the cookie for another audience', async () => {
  const peer = provider.authenticate(makeRequest({ headers: { host: '127.0.0.1:9999', cookie: sessionCookie } }))
  assert.equal(peer, undefined)
})

await check('provider rejects a tampered cookie', async () => {
  const [name, value] = sessionCookie.split('=')
  const tampered = `${name}=${value.slice(0, -2)}${value.slice(-2) === 'AA' ? 'BB' : 'AA'}`
  assert.equal(provider.authenticate(makeRequest({ headers: { host: HOST, cookie: tampered } })), undefined)
})

await check('provider ignores requests without a cookie', async () => {
  assert.equal(provider.authenticate(makeRequest({ headers: { host: HOST } })), undefined)
})

await check('stub admit integrates: document middleware passes an authenticated session', async () => {
  let passed = false
  await happy.requestListeners[0](makeRequest({ url: '/', headers: { host: HOST, accept: 'text/html', cookie: sessionCookie } }), makeResponse(), async () => { passed = true })
  assert.equal(passed, true)
})

await check('index injection contributes greeting rows for a session Peer', async () => {
  const peer = provider.authenticate(makeRequest({ headers: { host: HOST, cookie: sessionCookie } }))
  const table = []
  happy.requestListeners[1](table, peer)
  assert.equal(table.length, 3)
  assert.equal(table[0].kind, 'global')
  assert.equal(table[0].name, '__DSH_KEYCLOAK_USER__')
  assert.equal(table[0].value.username, 'alice')
  assert.equal(table[0].value.displayName, 'Ally', 'given_name must win over the full-name fallback')
  assert.ok(Array.isArray(table[0].value.roles))
  assert.equal(table[0].value.roles.includes('dsh-user'), true)
  assert.equal(table[1].kind, 'style')
  assert.equal(table[2].kind, 'script')
  assert.equal(table[2].placement, 'body')
  assert.ok(!table[2].text.includes('</script'), 'script row must not close its element early')
  assert.ok(table[1].text.includes('#dsh-keycloak-greeting'))
  assert.ok(!table[1].text.includes('#dsh-keycloak-greeting{position:fixed'), 'the chip must not float over the page')
  assert.ok(table[2].text.includes("document.querySelector('[data-sidebar-foot]')"), 'the chip must mount in the sidebar foot')
})

await check('index injection stays silent for a foreign Peer', async () => {
  const table = []
  happy.requestListeners[1](table, { id: 'peer-from-another-provider' })
  assert.equal(table.length, 0)
})

await check('logout clears the cookie and redirects to the realm end-session endpoint', async () => {
  const response = makeResponse()
  await logoutRoute.handler(makeRequest({ url: LOGOUT_PATH, headers: { host: HOST, cookie: sessionCookie } }), response)
  assert.equal(response.status, 303)
  const end = new URL(response.headers.location)
  assert.equal(end.origin + end.pathname, `${idp.issuer}/protocol/openid-connect/logout`)
  assert.equal(end.searchParams.get('client_id'), 'bims-spa')
  assert.equal(end.searchParams.get('post_logout_redirect_uri'), `http://${HOST}/`)
  assert.match(response.headers['set-cookie'], /Max-Age=0/)
})

await check('callback refuses an unknown state', async () => {
  const response = makeResponse()
  await callbackRoute.handler(makeRequest({ url: `${CALLBACK_PATH}?code=x&state=nope`, headers: { host: HOST } }), response)
  assert.equal(response.status, 400)
  assert.match(response.body, /Sign-in expired/)
})

await check('callback refuses a reused state', async () => {
  const response = makeResponse()
  const login = makeResponse()
  await loginRoute.handler(makeRequest({ url: LOGIN_PATH, headers: { host: HOST } }), login)
  const authorizeUrl = new URL(login.headers.location)
  const authorization = await fetch(authorizeUrl.href, { redirect: 'manual' })
  const back = new URL(authorization.headers.get('location'))
  const first = makeResponse()
  await callbackRoute.handler(makeRequest({ url: `${CALLBACK_PATH}?${back.searchParams.toString()}`, headers: { host: HOST } }), first)
  assert.equal(first.status, 303)
  const replay = makeResponse()
  await callbackRoute.handler(makeRequest({ url: `${CALLBACK_PATH}?${back.searchParams.toString()}`, headers: { host: HOST } }), replay)
  assert.equal(replay.status, 400)
})

await check('entry-url contributes the sign-in entry', async () => {
  const entries = []
  happy.entryListeners[0]('http://127.0.0.1:3080/', entries)
  assert.equal(entries.length, 1)
  assert.equal(entries[0].label, 'dsh web (Keycloak sign-in)')
  assert.equal(entries[0].url, 'http://127.0.0.1:3080/auth/keycloak/login')
  assert.equal(entries[0].open, false)
})

await check('session secret persists in the credentials store', async () => {
  const record = happy.credentialsStore.get('keycloak-auth/session-secret')
  assert.equal(record.kind, 'grant')
  assert.equal(record.payload.version, 1)
})

// --- role denial --------------------------------------------------------------
const denied = makeStub()
const denial = await runLoginFlow(denied, idp, { requiredRoles: ['admin-role'] })
await check('callback denies a sign-in without the required role', async () => {
  assert.equal(denial.callbackResponse.status, 403)
  assert.match(denial.callbackResponse.body, /Access denied/)
})

// --- explicit redirectUri ----------------------------------------------------
const fixed = makeStub()
await applyPlugin(fixed, {
  issuer: idp.issuer,
  clientId: 'bims-spa',
  clientSecretEnv: 'DSH_KEYCLOAK_CLIENT_SECRET',
  redirectUri: `http://${HOST}/auth/keycloak/callback`,
  requiredRoles: [],
  sessionMaxAgeHours: 1,
})
await check('configured redirectUri is honored and post-login targets its root', async () => {
  const login = fixed.routes.find(route => route.path === LOGIN_PATH)
  const response = makeResponse()
  await login.handler(makeRequest({ url: LOGIN_PATH, headers: { host: HOST } }), response)
  assert.equal(new URL(response.headers.location).searchParams.get('redirect_uri'), `http://${HOST}/auth/keycloak/callback`)
})

await check('empty requiredRoles admits any realm user', async () => {
  const login = fixed.routes.find(route => route.path === LOGIN_PATH)
  const callback = fixed.routes.find(route => route.path === CALLBACK_PATH)
  const loginResponse = makeResponse()
  await login.handler(makeRequest({ url: LOGIN_PATH, headers: { host: HOST } }), loginResponse)
  const authorization = await fetch(loginResponse.headers.location, { redirect: 'manual' })
  const back = new URL(authorization.headers.get('location'))
  const callbackResponse = makeResponse()
  await callback.handler(makeRequest({ url: `${CALLBACK_PATH}?${back.searchParams.toString()}`, headers: { host: HOST } }), callbackResponse)
  assert.equal(callbackResponse.status, 303)
  assert.ok(callbackResponse.headers['set-cookie'])
})

await idp.close()
console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`)
process.exit(failures === 0 ? 0 : 1)
