# Adding "Log in with AlterEgo" to an app (for coding agents)

AlterEgo is the Alternet's official identity (https://alterego.silos.alternet.sh). This package, `alterego-express`, lets an app's users log in with AlterEgo. Follow these steps when someone asks to add AlterEgo login, AlterEgo sign-in, or member-only pages to their app.

## 1. What the person must do themselves

Only a person can register the app, and the AlterEgo Identity Office has to approve it. Tell them, early:

1. Sign in at https://alterego.silos.alternet.sh and open **For developers → Register an app** (`/developers/apps`).
2. Name: what members will see. Return address: the app's public address + `/auth/callback`, exactly (for example `https://myapp.silos.alternet.sh/auth/callback`). One site per app.
3. Wait for the Office to approve it, then press **Show the secret (once)** and copy the client ID and secret.
4. Put them in the app's environment as `ALTEREGO_CLIENT_ID` and `ALTEREGO_CLIENT_SECRET`. On SILOS the secret goes in as a **secret** variable.

Don't ask them to paste the secret into the chat or commit it. Don't write it into a file in the repo. You can keep coding while they wait for approval.

## 2. Install

```sh
npm install github:yk-pek/alterego#sdk
```

If the build can't fetch from GitHub, copy `index.js` from this package into the app (for example as `alterego-express.mjs`) and import it from there. It has no dependencies. Node 18 or later.

## 3. Add it (Express 4 or 5, Connect, or node:http)

```js
import { alterego } from 'alterego-express';

const ae = alterego({
  clientId: process.env.ALTEREGO_CLIENT_ID,
  clientSecret: process.env.ALTEREGO_CLIENT_SECRET,
  baseUrl: process.env.PUBLIC_URL,           // e.g. https://myapp.silos.alternet.sh, no trailing path
  internalUrl: process.env.ALTEREGO_INTERNAL_URL, // 'http://alterego:3000' on SILOS
});
app.use(ae); // before your routes: adds GET /auth/login, /auth/callback, /auth/logout

// req.alterego is { id, standing, level, state, number } or null
app.get('/members', ae.require(), handler);                                  // any member
app.get('/vote', ae.require({ standing: ['citizen', 'founder'] }), handler); // some standings
```

- **CommonJS apps** (`require`): load it with `const { alterego } = await import('alterego-express')` during start-up, and mount a small wrapper middleware that calls it once it's loaded.
- **Don't add express-session for this.** The package keeps its own signed cookie.
- If `/auth/*` clashes with existing routes, pass `paths: { login, callback, logout }`, and register the matching return address.
- Log-in link: `ae.loginUrl('/where/to/return')` or `/auth/login?returnTo=/path` (same-site paths only). Log-out: `/auth/logout`.
- `onLogin: async (member, req) => {...}` runs after each log-in, e.g. to create a user row.

## 4. Use the identity correctly

- Key users by `req.alterego.id`. It is stable for that member **in this app only**: each app sees a different ID for the same person. Don't try to match it with other apps, wallets or member numbers.
- `standing` is `builder`, `citizen` or `founder` (founders are citizens too). Check it with `ae.require({ standing })` instead of hand-written comparisons where you can.
- `number` is `null` unless you add the `alterego.number` scope (`scope: 'openid alterego alterego.number'`) and the member agrees. Most apps don't need it.
- The app never gets wallets, names or emails. If the app needs a display name, ask the user for one in the app.
- Suspended members can't log in, but an open session lasts `sessionDays` (default 7). Shorten it for sensitive apps.

## 5. Where the app runs

- **On SILOS** (same account as AlterEgo): set `ALTEREGO_INTERNAL_URL=http://alterego:3000`. Server-to-server calls must go there, because the Alternet checkpoint in front of the public address refuses them (`401 {"error":"papers required"}`). Browsers still use the public address; the package handles both.
- **Not on SILOS, or on a developer's computer:** log-ins can't finish until the checkpoint lets AlterEgo's log-in addresses through. Say so rather than debugging it. For a local try-out, the built-in test app is client ID `alterego-demo`, secret `demo-secret-for-localhost-only`, return address `http://localhost:3000/auth/callback` only (same checkpoint limit).

## 6. Button

```html
<a class="alterego-button" href="/auth/login">
  <img src="https://alterego.silos.alternet.sh/static/crest.svg" alt="" width="22" height="22">
  Log in with AlterEgo
</a>
```

```css
.alterego-button { display: inline-flex; align-items: center; gap: 10px; background: #14213d; color: #fff;
  text-decoration: none; font: 600 15px/1 system-ui, sans-serif; padding: 12px 18px 12px 14px; border-radius: 6px; }
.alterego-button:hover { background: #24365e; }
```

If the app has a strict Content-Security-Policy (`img-src 'self'`), copy the crest into the app's own static files instead of hot-linking it.

## 7. Check your work

- Without the env variables the app should still start; consider making AlterEgo optional (skip `app.use(ae)` when the client ID is missing).
- Visiting a protected page signed out should redirect to `/auth/login?returnTo=...`.
- `/auth/callback?state=wrong` should answer 400.
- To see what an app receives, the person can use https://alterego.silos.alternet.sh/developers/try.
- A worked example in production: the Alternet Library, https://github.com/yk-pek/library (search `alterego` in `server.js` and `views.js`). It keeps wallet sign-in alongside AlterEgo.

## Other languages

Any OpenID Connect library works: authorization code flow with PKCE (S256, required), `client_secret_basic`, ES256 ID tokens. Issuer `https://alterego.silos.alternet.sh`. On SILOS, point the token, JWKS and userinfo endpoints at `http://alterego:3000/oidc/token`, `/oidc/jwks`, `/oidc/userinfo`, and keep the authorization endpoint public: `https://alterego.silos.alternet.sh/oidc/auth`. Scopes: `openid alterego` (claims `alterego_member`, `alterego_standing`, `alterego_level`, `alterego_state`), optionally `alterego.number`. Full guide: https://alterego.silos.alternet.sh/developers.
