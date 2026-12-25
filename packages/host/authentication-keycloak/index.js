/**
 * Keycloak OpenID Connect single sign-on for the DSH Web GUI.
 *
 * Registers one additional ConnectionAuthentication provider beside the default
 * launch-token provider, which keeps working as the recovery path:
 *
 * - A `webserver/request` listener redirects unauthenticated browser document
 *   navigations to the anonymous `/auth/keycloak/login` route.
 * - That route starts an authorization-code flow with PKCE, `state`, and a
 *   `nonce`; the browser lands on Keycloak's login page.
 * - `/auth/keycloak/callback` exchanges the code server-side using the client
 *   secret from a credential reference, verifies the RS256 ID token against the
 *   realm JWKS (issuer, audience, expiry, nonce), collects realm and client
 *   roles from the access token, and refuses users holding none of the
 *   configured roles.
 * - A verified sign-in mints an authority-bound, HMAC-signed session cookie
 *   whose secret persists in the Credentials store, and the provider admits an
 *   owner Peer for that cookie on every page, API, and WebSocket request.
 * - `/auth/keycloak/logout` clears the cookie and redirects to the realm's
 *   end-session endpoint.
 * - A `webserver/index-inject` subscriber contributes the signed-in identity
 *   to the served document as a `globalThis.__DSH_KEYCLOAK_USER__` row plus a
 *   self-contained identity row (avatar and <displayName>) with a Sign out
 *   link; launch-token peers receive no rows.
 *
 * The launch-token provider is untouched: its printed URL still signs a browser
 * in, and requests carrying a `token` query never see the redirect.
 */

import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify as verifySignature } from 'node:crypto'
import z from '@deepseek-ai/schemastery'

/** Stable plugin name; also the Credentials scope owning this plugin's records. */
export const name = 'keycloak-auth'
/** Services required before the provider and routes can be prepared. */
export const inject = ['connection', 'connection.authentication', 'credentials']

/** Plugin configuration validated by the Loader before `apply` runs. */
export const Config = z.object({
  /** Realm issuer URL, for example `https://keycloak.example/realms/main`. */
  issuer: z.string().required(),
  /** OIDC client ID this deployment presents to the realm. */
  clientId: z.string().required(),
  /** Credential reference holding the confidential client secret; environment fallback of the same name. */
  clientSecretEnv: z.string().default('DSH_KEYCLOAK_CLIENT_SECRET'),
  /** Exact redirect URI registered in Keycloak; empty derives one from each request. */
  redirectUri: z.string().default(''),
  /** Roles (realm or this client's) at least one of which a sign-in must carry; empty admits any user. */
  requiredRoles: z.array(z.string().min(1)).default([]),
  /** Absolute session-cookie lifetime in hours. */
  sessionMaxAgeHours: z.natural().min(1).default(12),
})

const HOUR_MILLISECONDS = 60 * 60 * 1000
const STATE_TTL_MILLISECONDS = 10 * 60 * 1000
const STATE_MAX_ENTRIES = 512
const SESSION_SWEEP_THRESHOLD = 500
const JWKS_TTL_MILLISECONDS = 12 * HOUR_MILLISECONDS
const CLOCK_SKEW_SECONDS = 60
const HTTP_TIMEOUT_MILLISECONDS = 15_000
const COOKIE_PREFIX = 'dsh-kc-'
const SESSION_VERSION = 1
const STORED_SECRET_VERSION = 1
const SECRET_BYTES = 32
const SECRET_RECORD_KEY = 'keycloak-auth/session-secret'
const LOGIN_PATH = '/auth/keycloak/login'
const CALLBACK_PATH = '/auth/keycloak/callback'
const LOGOUT_PATH = '/auth/keycloak/logout'
const CALLBACK_SUFFIX = '/auth/keycloak/callback'
const DOCUMENT_PATHS = new Set(['/', '/index.html'])
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]*$/u
const GREETING_GLOBAL_NAME = '__DSH_KEYCLOAK_USER__'

/**
 * Greeting chip stylesheet, rendered as a head `style` row. The chip is a
 * child of the sidebar foot (`data-sidebar-foot`), so it takes its own row
 * below the workspace list and is hidden whenever the sidebar is. Its left edge
 * is the sidebar row paint inset (3px) and its avatar starts on the row content
 * edge (9px row padding), so it aligns with the panel rows above it. In the
 * collapsed rail the chip shows the avatar alone. Pressing the chip opens a
 * one-row menu above it holding Sign out; the script positions that menu
 * against the window so the sidebar never clips it.
 */
const GREETING_STYLE = `
#dsh-keycloak-greeting{flex:none;display:flex;margin:0 3px 2px;min-width:0;font:13px/1.4 system-ui,-apple-system,"Segoe UI",sans-serif;color:#1f2937}
[data-sidebar-foot="rail"] #dsh-keycloak-greeting{margin-inline:0;justify-content:center}
[data-sidebar-foot="rail"] #dsh-keycloak-greeting .dsh-kc-chip{padding:6px}
[data-sidebar-foot="rail"] #dsh-keycloak-greeting .dsh-kc-label,[data-sidebar-foot="rail"] #dsh-keycloak-greeting .dsh-kc-chevron{display:none}
body[data-ds-dark-theme] #dsh-keycloak-greeting{color:#e5e7eb}
#dsh-keycloak-greeting .dsh-kc-chip{display:flex;align-items:center;gap:8px;min-width:0;max-width:100%;margin:0;padding:6px 9px;border:0;border-radius:12px;background:transparent;color:inherit;font:inherit;cursor:pointer}
#dsh-keycloak-greeting .dsh-kc-chip:hover,#dsh-keycloak-greeting .dsh-kc-chip[aria-expanded="true"]{background:rgba(15,23,42,.06)}
body[data-ds-dark-theme] #dsh-keycloak-greeting .dsh-kc-chip:hover,body[data-ds-dark-theme] #dsh-keycloak-greeting .dsh-kc-chip[aria-expanded="true"]{background:rgba(255,255,255,.08)}
#dsh-keycloak-greeting .dsh-kc-chip:focus-visible,#dsh-keycloak-greeting .dsh-kc-signout:focus-visible{outline:2px solid #3650DE;outline-offset:-2px}
#dsh-keycloak-greeting .dsh-kc-avatar{flex:none;width:22px;height:22px;border-radius:50%;display:flex;align-items:center;justify-content:center;font-size:10px;font-weight:600;color:#fff;background:linear-gradient(135deg,#6DB9FB,#3650DE)}
#dsh-keycloak-greeting .dsh-kc-chevron{flex:none;width:6px;height:6px;margin-left:2px;border-right:1.5px solid currentColor;border-top:1.5px solid currentColor;transform:translateY(2px) rotate(-45deg);opacity:.6}
#dsh-keycloak-greeting .dsh-kc-label{white-space:nowrap;overflow:hidden;text-overflow:ellipsis;min-width:0}
#dsh-keycloak-greeting .dsh-kc-menu{position:fixed;z-index:2147483000;min-width:140px;margin:0;padding:4px;border-radius:10px;background:#fff;border:1px solid rgba(15,23,42,.10);box-shadow:0 4px 16px rgba(15,23,42,.14)}
#dsh-keycloak-greeting .dsh-kc-menu[hidden]{display:none}
body[data-ds-dark-theme] #dsh-keycloak-greeting .dsh-kc-menu{background:#1f2430;border-color:rgba(255,255,255,.10);box-shadow:0 4px 16px rgba(0,0,0,.4)}
#dsh-keycloak-greeting .dsh-kc-signout{display:block;padding:6px 10px;border-radius:6px;color:inherit;text-decoration:none;white-space:nowrap}
#dsh-keycloak-greeting .dsh-kc-signout:hover{background:rgba(15,23,42,.06)}
body[data-ds-dark-theme] #dsh-keycloak-greeting .dsh-kc-signout:hover{background:rgba(255,255,255,.08)}
`.trim()

/**
 * Greeting chip script, rendered as a body row after the global row sets
 * {@link GREETING_GLOBAL_NAME}. It keeps the chip as the last child of the
 * sidebar foot, re-attaching it when the client re-creates the foot and
 * detaching it while no foot exists. Every user-controlled string flows
 * through `textContent`, so realm-controlled claims cannot inject markup, and
 * the text contains no `</script` sequence.
 */
const GREETING_SCRIPT = `
(function () {
  'use strict'
  var user = globalThis.${GREETING_GLOBAL_NAME}
  if (user === null || typeof user !== 'object') return
  var display = typeof user.displayName === 'string' && user.displayName !== '' ? user.displayName
    : typeof user.username === 'string' && user.username !== '' ? user.username : ''
  if (display === '') return
  var mount = function () {
    if (document.getElementById('dsh-keycloak-greeting') !== null) return
    var host = document.createElement('div')
    host.id = 'dsh-keycloak-greeting'
    var chip = document.createElement('button')
    chip.type = 'button'
    chip.className = 'dsh-kc-chip'
    chip.setAttribute('aria-haspopup', 'menu')
    chip.setAttribute('aria-expanded', 'false')
    var avatar = document.createElement('span')
    avatar.className = 'dsh-kc-avatar'
    var parts = display.split(/\\s+/).filter(Boolean)
    var initials = (parts[0] !== undefined ? parts[0].charAt(0) : '') + (parts[1] !== undefined ? parts[1].charAt(0) : '')
    avatar.textContent = initials.toUpperCase()
    var label = document.createElement('span')
    label.className = 'dsh-kc-label'
    label.textContent = display
    var menu = document.createElement('div')
    menu.className = 'dsh-kc-menu'
    menu.setAttribute('role', 'menu')
    menu.hidden = true
    var signOut = document.createElement('a')
    signOut.className = 'dsh-kc-signout'
    signOut.setAttribute('role', 'menuitem')
    signOut.href = '/auth/keycloak/logout'
    signOut.textContent = 'Sign out'
    menu.append(signOut)
    var setOpen = function (open) {
      if (open) {
        var box = chip.getBoundingClientRect()
        menu.style.left = box.left + 'px'
        menu.style.bottom = (window.innerHeight - box.top + 4) + 'px'
      }
      menu.hidden = !open
      chip.setAttribute('aria-expanded', open ? 'true' : 'false')
    }
    chip.addEventListener('click', function () {
      setOpen(menu.hidden)
      if (!menu.hidden) signOut.focus()
    })
    document.addEventListener('pointerdown', function (event) {
      if (!menu.hidden && !host.contains(event.target)) setOpen(false)
    })
    host.addEventListener('keydown', function (event) {
      if (event.key !== 'Escape' || menu.hidden) return
      setOpen(false)
      chip.focus()
    })
    var chevron = document.createElement('span')
    chevron.className = 'dsh-kc-chevron'
    chevron.setAttribute('aria-hidden', 'true')
    chip.append(avatar, label, chevron)
    host.append(menu, chip)
    var attach = function () {
      var foot = document.querySelector('[data-sidebar-foot]')
      if (foot === null) {
        if (host.parentNode !== null) { setOpen(false); host.remove() }
      } else if (host.parentNode !== foot || foot.lastElementChild !== host) {
        foot.append(host)
      }
    }
    attach()
    new MutationObserver(attach).observe(document.body, { childList: true, subtree: true })
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mount)
  else mount()
})()
`.trim()

/** Display name for the greeting: given name, else the first word of the full name, else the username. */
function displayNameOf(session) {
  const given = typeof session.givenName === 'string' ? session.givenName.trim() : ''
  if (given !== '') return given
  const full = typeof session.name === 'string' ? session.name.trim() : ''
  if (full !== '') return full.split(/\s+/)[0]
  return typeof session.username === 'string' ? session.username : ''
}

function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function encodeBase64Url(value) {
  return Buffer.from(value).toString('base64')
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replace(/=+$/u, '')
}

function decodeBase64Url(value) {
  if (!BASE64URL_PATTERN.test(value) || value.length % 4 === 1) return undefined
  const padding = '='.repeat((4 - value.length % 4) % 4)
  const decoded = Buffer.from(value.replaceAll('-', '+').replaceAll('_', '/') + padding, 'base64')
  return encodeBase64Url(decoded) === value ? decoded : undefined
}

function parseJson(buffer) {
  try { return JSON.parse(buffer.toString('utf8')) } catch { return undefined }
}

function header(headers, name) {
  if (headers instanceof Headers) return headers.get(name) ?? undefined
  const value = headers[name]
  return typeof value === 'string' ? value : undefined
}

/** Authority a session cookie is bound to; protocol-scoped under TLS like the default provider's. */
function requestAudience(headers, secure) {
  const host = header(headers, 'host')
  if (host === undefined) return undefined
  try {
    const url = new URL(`${secure ? 'https:' : 'http:'}//${host}`)
    return secure ? url.origin : url.host
  } catch {
    return undefined
  }
}

function cookiePairs(headerValue) {
  const pairs = []
  for (const segment of headerValue.split(';')) {
    const at = segment.indexOf('=')
    if (at !== -1) pairs.push([segment.slice(0, at).trim(), segment.slice(at + 1).trim()])
  }
  return pairs
}

function cookieValue(headerValue, name) {
  if (headerValue === undefined) return undefined
  return cookiePairs(headerValue).find(([candidate]) => candidate === name)?.[1]
}

/** Cookie name unique to one audience, so sign-ins on other ports of a hostname cannot overwrite it. */
function sessionCookieName(audience) {
  return COOKIE_PREFIX + encodeBase64Url(createHash('sha256').update(audience).digest())
}

function sessionCookieString(name, value, maxAgeSeconds, secure) {
  return `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSeconds}${secure ? '; Secure' : ''}`
}

function escapeHtml(value) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
}

function errorPage(response, status, title, detail) {
  if (response.destroyed) return
  response.writeHead(status, {
    'content-type': 'text/html; charset=utf-8',
    'cache-control': 'no-store',
  })
  response.end(`<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head>`
    + `<body style="font-family:system-ui,sans-serif;max-width:36rem;margin:4rem auto;padding:0 1rem;color:#1f2937">`
    + `<h1 style="font-size:1.25rem">${escapeHtml(title)}</h1><p>${escapeHtml(detail)}</p></body></html>`)
}

function message(error) {
  return error instanceof Error ? error.message : String(error)
}

/** Read or create this home's persistent cookie-signing secret. */
async function initializeSecret(credentials) {
  const generated = { version: STORED_SECRET_VERSION, secret: encodeBase64Url(randomBytes(SECRET_BYTES)) }
  const record = await credentials.modifyRecord(SECRET_RECORD_KEY, (current) => {
    if (current !== undefined) {
      if (current.kind !== 'grant' || !isRecord(current.payload) || current.payload.version !== STORED_SECRET_VERSION) {
        throw new Error('keycloak-auth: session-secret credential record has an unsupported format')
      }
      return undefined
    }
    return { kind: 'grant', payload: generated }
  })
  if (record === undefined || record.kind !== 'grant' || !isRecord(record.payload)) {
    throw new Error('keycloak-auth: session-secret credential record was not created')
  }
  const secret = typeof record.payload.secret === 'string' ? decodeBase64Url(record.payload.secret) : undefined
  if (secret === undefined || secret.byteLength !== SECRET_BYTES) {
    throw new Error('keycloak-auth: session-secret credential record has an invalid secret')
  }
  return secret
}

/** Realm endpoints and RS256 verification against the realm's JWKS. */
function createOidc(issuer) {
  const endpoints = {
    authorize: `${issuer}/protocol/openid-connect/auth`,
    token: `${issuer}/protocol/openid-connect/token`,
    logout: `${issuer}/protocol/openid-connect/logout`,
    jwks: `${issuer}/protocol/openid-connect/certs`,
  }
  let cache = { keys: new Map(), fetchedAt: 0 }

  async function loadJwks() {
    const response = await fetch(endpoints.jwks, {
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(HTTP_TIMEOUT_MILLISECONDS),
    })
    if (!response.ok) throw new Error(`realm JWKS endpoint answered ${response.status}`)
    const data = await response.json()
    if (!isRecord(data) || !Array.isArray(data.keys)) throw new Error('realm JWKS response has no keys array')
    const keys = new Map()
    for (const jwk of data.keys) {
      if (!isRecord(jwk) || jwk.kty !== 'RSA') continue
      if (typeof jwk.use === 'string' && jwk.use !== 'sig') continue
      if (typeof jwk.kid !== 'string' || jwk.kid === '') continue
      try { keys.set(jwk.kid, createPublicKey({ key: jwk, format: 'jwk' })) } catch { /* skip unusable keys */ }
    }
    cache = { keys, fetchedAt: Date.now() }
  }

  async function signingKey(kid) {
    if (cache.keys.get(kid) === undefined || Date.now() - cache.fetchedAt > JWKS_TTL_MILLISECONDS) {
      try {
        await loadJwks()
      } catch (error) {
        if (cache.keys.get(kid) === undefined) throw error
      }
    }
    const key = cache.keys.get(kid)
    if (key === undefined) throw new Error(`realm JWKS has no key for kid ${kid}`)
    return key
  }

  /**
   * Verify one RS256 JWT's signature and return its payload.
   * @param {string} token - JWT as received from the realm.
   * @returns {Promise<Record<string, unknown>>} decoded payload object.
   * @throws {Error} when the token is malformed, uses another algorithm, or fails verification.
   */
  async function verifyRs256(token) {
    const firstDot = token.indexOf('.')
    const secondDot = firstDot === -1 ? -1 : token.indexOf('.', firstDot + 1)
    if (firstDot === -1 || secondDot === -1) throw new Error('malformed JWT')
    const headerJson = parseJson(decodeBase64Url(token.slice(0, firstDot)) ?? Buffer.alloc(0))
    if (!isRecord(headerJson) || headerJson.alg !== 'RS256' || typeof headerJson.kid !== 'string') {
      throw new Error('only RS256 tokens with a kid are accepted')
    }
    const payload = parseJson(decodeBase64Url(token.slice(firstDot + 1, secondDot)) ?? Buffer.alloc(0))
    if (!isRecord(payload)) throw new Error('malformed JWT payload')
    const signature = decodeBase64Url(token.slice(secondDot + 1))
    if (signature === undefined) throw new Error('malformed JWT signature')
    const key = await signingKey(headerJson.kid)
    const signed = Buffer.from(token.slice(0, secondDot), 'utf8')
    if (!verifySignature('RSA-SHA256', signed, key, signature)) throw new Error('JWT signature verification failed')
    return payload
  }

  return { endpoints, verifyRs256 }
}

/** Realm roles and this client's roles carried by a Keycloak access token. */
function collectRoles(claims, clientId) {
  const roles = new Set()
  if (isRecord(claims)) {
    const realm = claims.realm_access
    if (isRecord(realm) && Array.isArray(realm.roles)) {
      for (const role of realm.roles) if (typeof role === 'string') roles.add(role)
    }
    const resource = claims.resource_access
    if (isRecord(resource)) {
      const own = resource[clientId]
      if (isRecord(own) && Array.isArray(own.roles)) {
        for (const role of own.roles) if (typeof role === 'string') roles.add(role)
      }
    }
  }
  return roles
}

function audienceIncludes(audience, clientId) {
  return audience === clientId
    || (Array.isArray(audience) && audience.includes(clientId))
}

/**
 * Register the Keycloak provider, its HTTP routes, and the document redirect.
 * @param {import('@deepseek-ai/cordis').Context} ctx - plugin scope owning the registrations.
 * @param {Config} config - validated plugin configuration.
 */
export async function apply(ctx, config) {
  const issuer = config.issuer.trim().replace(/\/+$/u, '')
  if (!/^https?:\/\/[^/]+\//u.test(`${issuer}/`)) throw new Error('keycloak-auth: issuer must be an http(s) realm URL')
  const clientId = config.clientId.trim()
  if (clientId === '') throw new Error('keycloak-auth: clientId must not be empty')
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(config.clientSecretEnv)) {
    throw new Error(`keycloak-auth: clientSecretEnv "${config.clientSecretEnv}" is not a credential reference name`)
  }
  if (config.sessionMaxAgeHours > 24 * 30) throw new Error('keycloak-auth: sessionMaxAgeHours exceeds 720')
  const redirectUriConfigured = config.redirectUri.trim()
  const requiredRoles = [...new Set(config.requiredRoles.map(role => role.trim()).filter(role => role !== ''))]
  const sessionMaxAgeMilliseconds = config.sessionMaxAgeHours * HOUR_MILLISECONDS

  const secret = await initializeSecret(ctx.credentials)
  const oidc = createOidc(issuer)
  const sessions = new Map()
  /** Reverse index, Peer id to session entry, so the index-inject emit can resolve a page Peer. */
  const peerSessions = new Map()
  const pending = new Map()

  /** The confidential client secret: stored credential first, environment second. */
  async function resolveClientSecret() {
    try {
      const resolved = await ctx.credentials.resolve(config.clientSecretEnv)
      if (resolved !== undefined && typeof resolved.value === 'string' && resolved.value !== '') return resolved.value
    } catch (error) {
      ctx.logger.warn('keycloak-auth: credential resolution failed', error)
    }
    const fromEnvironment = process.env[config.clientSecretEnv]
    return typeof fromEnvironment === 'string' && fromEnvironment !== '' ? fromEnvironment : undefined
  }

  function sweepPending(now) {
    for (const [state, entry] of pending) if (entry.expiresAt < now) pending.delete(state)
    while (pending.size > STATE_MAX_ENTRIES) pending.delete(pending.keys().next().value)
  }

  function sweepSessions(now) {
    for (const [sid, entry] of sessions) {
      if (entry.expiresAt + HOUR_MILLISECONDS < now) {
        sessions.delete(sid)
        peerSessions.delete(entry.peer.id)
        void entry.peer.dispose().catch((error) => {
          ctx.logger.warn('keycloak-auth: session Peer release failed', error)
        })
      }
    }
  }

  function mintSessionValue(audience, session) {
    const body = encodeBase64Url(Buffer.from(JSON.stringify(session), 'utf8'))
    const mac = encodeBase64Url(createHmac('sha256', secret).update(`${audience}.${body}`).digest())
    return `${body}.${mac}`
  }

  function verifySessionValue(audience, value) {
    const dot = value.indexOf('.')
    if (dot === -1) return undefined
    const body = value.slice(0, dot)
    const mac = value.slice(dot + 1)
    if (!BASE64URL_PATTERN.test(body) || !BASE64URL_PATTERN.test(mac)) return undefined
    const actual = decodeBase64Url(mac)
    const expected = createHmac('sha256', secret).update(`${audience}.${body}`).digest()
    if (actual === undefined || actual.byteLength !== expected.byteLength || !timingSafeEqual(actual, expected)) return undefined
    const decoded = parseJson(decodeBase64Url(body) ?? Buffer.alloc(0))
    if (!isRecord(decoded)
      || decoded.v !== SESSION_VERSION
      || typeof decoded.sid !== 'string' || decoded.sid === ''
      || decoded.aud !== audience
      || typeof decoded.exp !== 'number' || !Number.isSafeInteger(decoded.exp)
      || decoded.exp < Date.now()) return undefined
    return decoded
  }

  function listenerSecure() {
    return ctx.get('webServer')?.protocol === 'https:'
  }

  function resolveRedirectUri(request) {
    if (redirectUriConfigured !== '') return redirectUriConfigured
    const host = header(request.headers, 'host')
    if (host === undefined) return undefined
    try {
      return new URL(CALLBACK_PATH, `${listenerSecure() ? 'https:' : 'http:'}//${host}`).href
    } catch {
      return undefined
    }
  }

  /** Where the browser lands after a completed sign-in: the redirect URI minus the callback path. */
  function postLoginTarget(redirectUri) {
    if (redirectUri.endsWith(CALLBACK_SUFFIX)) return `${redirectUri.slice(0, redirectUri.length - CALLBACK_SUFFIX.length)}/`
    try { return new URL('/', redirectUri).href } catch { return '/' }
  }

  ctx.connection.authentication.register({
    authenticate(request) {
      const secure = listenerSecure()
      const audience = requestAudience(request.headers, secure)
      if (audience === undefined) return undefined
      const value = cookieValue(header(request.headers, 'cookie'), sessionCookieName(audience))
      if (value === undefined) return undefined
      const session = verifySessionValue(audience, value)
      if (session === undefined) return undefined
      let entry = sessions.get(session.sid)
      if (entry === undefined || entry.peer.signal.aborted) {
        if (sessions.size >= SESSION_SWEEP_THRESHOLD) sweepSessions(Date.now())
        if (entry !== undefined) peerSessions.delete(entry.peer.id)
        const peer = ctx.connection.createPeer({ principal: { kind: 'owner' } })
        entry = { peer, expiresAt: session.exp, session }
        sessions.set(session.sid, entry)
        peerSessions.set(peer.id, entry)
      }
      return entry.peer
    },
  })

  ctx.inject(['webServer'], (webCtx) => {
    // Redirect unauthenticated browser document navigations to the sign-in route.
    // Requests carrying a launch `token` query keep the default provider's exchange.
    webCtx.on('webserver/request', async (request, response, next) => {
      try {
        if (request.method !== 'GET' && request.method !== 'HEAD') return await next()
        if (response.destroyed || request.socket?.destroyed === true || request.signal?.aborted === true) return await next()
        const url = new URL(request.url ?? '/', 'http://dsh.invalid')
        if (url.searchParams.has('token')) return await next()
        if (!DOCUMENT_PATHS.has(url.pathname)) return await next()
        const accept = header(request.headers, 'accept')
        if (typeof accept !== 'string' || !accept.includes('text/html')) return await next()
        const admission = webCtx.connection.admit(request)
        if (admission === undefined || admission.rejection !== 401) return await next()
        if (response.destroyed) return await next()
        response.writeHead(303, { location: 'auth/keycloak/login', 'cache-control': 'no-store' })
        response.end()
      } catch {
        await next()
      }
    })

    // Contribute the signed-in identity to the served document: the greeting
    // chip renders only for a Peer this provider admitted, never for a
    // launch-token Peer.
    webCtx.on('webserver/index-inject', (table, peer) => {
      try {
        const entry = peerSessions.get(peer.id)
        if (entry === undefined) return
        table.push({ kind: 'global', name: GREETING_GLOBAL_NAME, value: {
          username: typeof entry.session.username === 'string' ? entry.session.username : '',
          displayName: displayNameOf(entry.session),
          name: typeof entry.session.name === 'string' ? entry.session.name : '',
          roles: Array.isArray(entry.session.roles) ? entry.session.roles : [],
          expiresAt: entry.session.exp,
        } })
        table.push({ kind: 'style', text: GREETING_STYLE })
        table.push({ kind: 'script', placement: 'body', text: GREETING_SCRIPT })
      } catch (error) {
        ctx.logger.warn('keycloak-auth: greeting injection failed', error)
      }
    })

    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact', path: LOGIN_PATH, auth: 'anonymous',
      async handler(request, response) {
        try {
          const redirectUri = resolveRedirectUri(request)
          if (redirectUri === undefined) {
            return errorPage(response, 400, 'Sign-in unavailable', 'The request carries no usable Host header.')
          }
          const clientSecret = await resolveClientSecret()
          if (clientSecret === undefined) {
            return errorPage(response, 503, 'Sign-in unavailable',
              `The client secret is not configured: set the ${config.clientSecretEnv} credential reference in the environment that launches DSH, or store it under that reference.`)
          }
          sweepPending(Date.now())
          const state = encodeBase64Url(randomBytes(24))
          const nonce = encodeBase64Url(randomBytes(24))
          const verifier = encodeBase64Url(randomBytes(48))
          const challenge = encodeBase64Url(createHash('sha256').update(verifier).digest())
          pending.set(state, { verifier, nonce, expiresAt: Date.now() + STATE_TTL_MILLISECONDS, redirectUri })
          const authorize = new URL(oidc.endpoints.authorize)
          authorize.searchParams.set('response_type', 'code')
          authorize.searchParams.set('client_id', clientId)
          authorize.searchParams.set('redirect_uri', redirectUri)
          authorize.searchParams.set('scope', 'openid profile email')
          authorize.searchParams.set('state', state)
          authorize.searchParams.set('nonce', nonce)
          authorize.searchParams.set('code_challenge', challenge)
          authorize.searchParams.set('code_challenge_method', 'S256')
          response.writeHead(303, { location: authorize.href, 'cache-control': 'no-store' })
          response.end()
        } catch (error) {
          errorPage(response, 500, 'Sign-in failed', message(error))
        }
      },
    }), 'keycloak-auth: login route')

    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact', path: CALLBACK_PATH, auth: 'anonymous',
      async handler(request, response) {
        try {
          const url = new URL(request.url ?? '/', 'http://dsh.invalid')
          const oauthError = url.searchParams.get('error')
          if (oauthError !== null) {
            const described = url.searchParams.get('error_description')
            return errorPage(response, 401, 'Keycloak refused the sign-in',
              described === null ? `The realm answered: ${oauthError}.` : `${oauthError}: ${described}`)
          }
          const code = url.searchParams.get('code')
          const state = url.searchParams.get('state')
          const entry = state === null ? undefined : pending.get(state)
          if (state !== null) pending.delete(state)
          if (code === null || state === null || entry === undefined || Date.now() > entry.expiresAt) {
            return errorPage(response, 400, 'Sign-in expired',
              'This sign-in attempt is unknown, already used, or older than ten minutes. Open the application address to start again.')
          }
          const clientSecret = await resolveClientSecret()
          if (clientSecret === undefined) {
            return errorPage(response, 503, 'Sign-in unavailable',
              `The client secret is not configured: set the ${config.clientSecretEnv} credential reference in the environment that launches DSH, or store it under that reference.`)
          }
          const exchange = new URLSearchParams({
            grant_type: 'authorization_code',
            code,
            redirect_uri: entry.redirectUri,
            client_id: clientId,
            client_secret: clientSecret,
            code_verifier: entry.verifier,
          })
          const tokenResponse = await fetch(oidc.endpoints.token, {
            method: 'POST',
            headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' },
            body: exchange,
            signal: AbortSignal.timeout(HTTP_TIMEOUT_MILLISECONDS),
          })
          if (!tokenResponse.ok) throw new Error(`realm token endpoint answered ${tokenResponse.status}`)
          const tokens = await tokenResponse.json()
          if (!isRecord(tokens) || typeof tokens.id_token !== 'string') throw new Error('realm token endpoint returned no id_token')
          let idClaims
          try { idClaims = await oidc.verifyRs256(tokens.id_token) } catch (error) {
            return errorPage(response, 502, 'ID token verification failed', message(error))
          }
          const nowSeconds = Math.floor(Date.now() / 1000)
          if (idClaims.iss !== issuer) return errorPage(response, 502, 'ID token verification failed', 'issuer does not match the configured realm')
          if (!audienceIncludes(idClaims.aud, clientId)) return errorPage(response, 502, 'ID token verification failed', 'token audience does not include the configured client')
          if (typeof idClaims.exp !== 'number' || idClaims.exp + CLOCK_SKEW_SECONDS < nowSeconds) return errorPage(response, 502, 'ID token verification failed', 'token has expired')
          if (idClaims.nonce !== entry.nonce) return errorPage(response, 502, 'ID token verification failed', 'nonce does not match this sign-in')
          let accessClaims = undefined
          if (typeof tokens.access_token === 'string') {
            try { accessClaims = await oidc.verifyRs256(tokens.access_token) } catch (error) {
              return errorPage(response, 502, 'Access token verification failed', message(error))
            }
          }
          const roles = collectRoles(accessClaims, clientId)
          if (requiredRoles.length > 0 && !requiredRoles.some(role => roles.has(role))) {
            return errorPage(response, 403, 'Access denied',
              'This account holds none of the roles the deployment requires. Ask the realm administrator for access.')
          }
          const secure = listenerSecure()
          const audience = requestAudience(request.headers, secure)
          if (audience === undefined) return errorPage(response, 400, 'Sign-in failed', 'The request carries no usable Host header.')
          const issuedAt = Date.now()
          const expiresAt = issuedAt + sessionMaxAgeMilliseconds
          const session = {
            v: SESSION_VERSION,
            sid: encodeBase64Url(randomBytes(18)),
            aud: audience,
            sub: typeof idClaims.sub === 'string' ? idClaims.sub : '',
            username: typeof idClaims.preferred_username === 'string' ? idClaims.preferred_username : '',
            name: typeof idClaims.name === 'string' ? idClaims.name : '',
            givenName: typeof idClaims.given_name === 'string' ? idClaims.given_name : '',
            roles: [...roles].slice(0, 32),
            iat: issuedAt,
            exp: expiresAt,
          }
          const cookie = sessionCookieString(
            sessionCookieName(audience), mintSessionValue(audience, session),
            Math.floor((expiresAt - issuedAt) / 1000), secure,
          )
          response.writeHead(303, {
            'cache-control': 'no-store',
            'set-cookie': cookie,
            'location': postLoginTarget(entry.redirectUri),
          })
          response.end()
        } catch (error) {
          errorPage(response, 500, 'Sign-in failed', message(error))
        }
      },
    }), 'keycloak-auth: callback route')

    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact', path: LOGOUT_PATH, auth: 'anonymous',
      handler(request, response) {
        const secure = listenerSecure()
        const audience = requestAudience(request.headers, secure)
        const redirectUri = resolveRedirectUri(request)
        const target = redirectUri === undefined ? '/' : postLoginTarget(redirectUri)
        const endSession = new URL(oidc.endpoints.logout)
        endSession.searchParams.set('client_id', clientId)
        endSession.searchParams.set('post_logout_redirect_uri', target)
        const headers = { location: endSession.href, 'cache-control': 'no-store' }
        if (audience !== undefined) {
          headers['set-cookie'] = sessionCookieString(sessionCookieName(audience), '', 0, secure)
        }
        response.writeHead(303, headers)
        response.end()
      },
    }), 'keycloak-auth: logout route')
  })

  ctx.on('webserver/entry-url', (baseUrl, entries) => {
    try {
      entries.push({ label: 'dsh web (Keycloak sign-in)', url: new URL('auth/keycloak/login', baseUrl).href, open: false })
    } catch { /* an unparseable base URL leaves the other entries untouched */ }
  })
}
