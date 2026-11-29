/**
 * Minimal Keycloak-compatible OpenID Connect provider for offline testing of
 * the Keycloak auth plugin: authorize (PKCE S256 + state + nonce echo), token
 * (authorization_code + client_secret), JWKS, and logout endpoints.
 */
import { createHash, generateKeyPairSync, sign as cryptoSign } from 'node:crypto'
import { createServer } from 'node:http'

function b64url(value) {
  return Buffer.from(value).toString('base64').replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/u, '')
}

export function startMockIdp({ expectedClientId, expectedClientSecret, expectedRedirectUri, roles }) {
  const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const key = privateKey
  const publicJwk = publicKey.export({ format: 'jwk' })
  const kid = 'kc-test-kid'
  const issued = new Map() // code -> { challenge, nonce, redirectUri, expiresAt }

  function signJwt(payload) {
    const header = { alg: 'RS256', kid, typ: 'JWT' }
    const head = b64url(Buffer.from(JSON.stringify(header)))
    const body = b64url(Buffer.from(JSON.stringify(payload)))
    const signature = cryptoSign('RSA-SHA256', Buffer.from(`${head}.${body}`), key)
    return `${head}.${body}.${b64url(signature)}`
  }

  const server = createServer((request, response) => {
    const url = new URL(request.url ?? '/', 'http://127.0.0.1')
    const path = url.pathname
    const fail = (status, error, description) => {
      response.writeHead(status, { 'content-type': 'application/json' })
      response.end(JSON.stringify({ error, error_description: description }))
    }
    if (path.endsWith('/protocol/openid-connect/auth') && request.method === 'GET') {
      if (url.searchParams.get('client_id') !== expectedClientId) return fail(400, 'invalid_request', 'client_id')
      if (url.searchParams.get('redirect_uri') !== expectedRedirectUri) return fail(400, 'invalid_request', 'redirect_uri')
      if (url.searchParams.get('response_type') !== 'code') return fail(400, 'invalid_request', 'response_type')
      if (url.searchParams.get('code_challenge_method') !== 'S256') return fail(400, 'invalid_request', 'pkce method')
      const challenge = url.searchParams.get('code_challenge')
      const nonce = url.searchParams.get('nonce')
      if (challenge === null || challenge.length < 40 || nonce === null) return fail(400, 'invalid_request', 'challenge/nonce')
      const code = `code-${Math.random().toString(36).slice(2)}`
      issued.set(code, { challenge, nonce, redirectUri: url.searchParams.get('redirect_uri'), expiresAt: Date.now() + 60_000 })
      const redirect = new URL(url.searchParams.get('redirect_uri'))
      redirect.searchParams.set('code', code)
      redirect.searchParams.set('state', url.searchParams.get('state') ?? '')
      response.writeHead(302, { location: redirect.href })
      return response.end()
    }
    if (path.endsWith('/protocol/openid-connect/token') && request.method === 'POST') {
      let raw = ''
      request.on('data', chunk => { raw += chunk })
      request.on('end', () => {
        const form = new URLSearchParams(raw)
        if (form.get('grant_type') !== 'authorization_code') return fail(400, 'unsupported_grant_type', 'grant')
        if (form.get('client_id') !== expectedClientId) return fail(400, 'invalid_client', 'client_id')
        if (form.get('client_secret') !== expectedClientSecret) return fail(401, 'invalid_client', 'secret')
        const entry = issued.get(form.get('code'))
        issued.delete(form.get('code'))
        if (entry === undefined || Date.now() > entry.expiresAt) return fail(400, 'invalid_grant', 'code')
        if (form.get('redirect_uri') !== entry.redirectUri) return fail(400, 'invalid_grant', 'redirect_uri')
        const verifier = form.get('code_verifier')
        const computed = b64url(createHash('sha256').update(verifier ?? '').digest())
        if (verifier === null || computed !== entry.challenge) return fail(400, 'invalid_grant', 'pkce')
        const now = Math.floor(Date.now() / 1000)
        const idToken = signJwt({
          iss: issuerOf(request),
          aud: expectedClientId,
          sub: 'user-1234',
          azp: expectedClientId,
          nonce: entry.nonce,
          preferred_username: 'alice',
          name: 'Alice Example',
          given_name: 'Ally',
          exp: now + 300,
          iat: now,
        })
        const accessToken = signJwt({
          iss: issuerOf(request),
          aud: expectedClientId,
          sub: 'user-1234',
          exp: now + 300,
          iat: now,
          realm_access: { roles },
          resource_access: { [expectedClientId]: { roles: ['bims-spa-client-role'] } },
        })
        response.writeHead(200, { 'content-type': 'application/json', 'cache-control': 'no-store' })
        response.end(JSON.stringify({ access_token: accessToken, id_token: idToken, token_type: 'Bearer', expires_in: 300 }))
      })
      return undefined
    }
    if (path.endsWith('/protocol/openid-connect/certs') && request.method === 'GET') {
      response.writeHead(200, { 'content-type': 'application/json' })
      return response.end(JSON.stringify({ keys: [{ ...publicJwk, kid, use: 'sig', alg: 'RS256' }] }))
    }
    if (path.endsWith('/protocol/openid-connect/logout') && request.method === 'GET') {
      response.writeHead(200, { 'content-type': 'text/plain' })
      return response.end('signed out')
    }
    response.writeHead(404)
    response.end('not found')
    return undefined
  })

  function issuerOf(request) {
    return `http://${request.headers.host}/auth/realms/test`
  }

  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      resolve({
        issuer: `http://127.0.0.1:${address.port}/auth/realms/test`,
        close: () => new Promise(done => server.close(done)),
      })
    })
  })
}
