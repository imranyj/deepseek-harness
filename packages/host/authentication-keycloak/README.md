# Keycloak sign-in for the DSH Web GUI

A Host-only bundle that adds Keycloak OpenID Connect single sign-on as an
additional authentication provider for the Web GUI, beside the default
launch-token provider (which keeps working as the recovery path).

## What it does

- Unauthenticated browser document visits (`/`, `/index.html` with an HTML
  `Accept` header) are redirected to `/auth/keycloak/login`, which starts an
  authorization-code flow with PKCE (S256), `state`, and a `nonce`.
- `/auth/keycloak/callback` exchanges the code server-side with the
  confidential client secret, verifies the RS256 ID token against the realm
  JWKS (issuer, audience, expiry, nonce), and collects realm roles and the
  client's own roles from the access token.
- A sign-in holding at least one configured required role mints an
  authority-bound, HMAC-signed session cookie whose secret persists in the
  Credentials store; every subsequent page, API, and WebSocket request is
  admitted as an owner Peer through the registered provider.
- `/auth/keycloak/logout` clears the cookie and redirects to the realm's
  end-session endpoint.
- The startup entry list gains a `dsh web (Keycloak sign-in)` URL.

## Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `issuer` | required | Realm issuer URL, e.g. `https://keycloak.example/auth/realms/main` |
| `clientId` | required | OIDC client ID |
| `clientSecretEnv` | `DSH_KEYCLOAK_CLIENT_SECRET` | Credential reference holding the client secret; environment fallback of the same name |
| `redirectUri` | derived | Exact redirect URI registered in Keycloak; empty derives one per request from the Host header |
| `requiredRoles` | `[]` | Realm or client roles at least one of which a sign-in must carry; empty admits any realm user |
| `sessionMaxAgeHours` | `12` | Absolute session-cookie lifetime |

Configure the row by overriding `id: keycloak-auth` in the profile's
`cordis.patch.yml`; an override replaces the complete config, so restate every
field.

## Keycloak client setup

For client `bims-spa` in the realm:

1. **Client authentication: On** (confidential client) and **Standard flow:
   Enabled** (authorization code + PKCE).
2. **Valid redirect URIs**: `https://code.dubaicustoms.ae/auth/keycloak/callback`
   (plus `http://127.0.0.1:<port>/auth/keycloak/callback` for local testing).
3. **Valid post logout redirect URIs**: `https://code.dubaicustoms.ae/`.
4. **PKCE method**: the plugin always sends `S256`; also works with the client
   secret present.
5. Store the client secret under the `DSH_KEYCLOAK_CLIENT_SECRET`
   credential reference. The Credentials store wins: an entry in the `refs:`
   section of `~/.dsh/.credentials.yaml` is hot-reloaded without a restart.
   The environment variable of the same name in the DSH launch process is
   the fallback.
6. Assign users one of the configured `requiredRoles` as a realm role (or a
   client role of `bims-spa`).

## Limitations

- Only RS256 realm tokens are verified (the Keycloak default).
- Roles are read from the access token's `realm_access.roles` and
  `resource_access.<clientId>.roles`; other clients' roles are not honored.
- The `master` realm is Keycloak's administrative realm; prefer a dedicated
  application realm when you can.
- Sign-in state is held in process memory: a DSH restart invalidates pending
  logins (not established sessions' cookies, whose signing secret persists).
- A missing client secret disables the login routes with a clear error page
  but never locks out the launch-token URL.
