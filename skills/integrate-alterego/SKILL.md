---
name: integrate-alterego
description: Add "Log in with AlterEgo" (the Alternet's official identity) to an app: package, setup on SILOS, member-only pages by standing, and the steps a person must do.
---

# Integrate AlterEgo

AlterEgo (https://alterego.silos.alternet.sh) is the Alternet's official identity. Apps let members log in with it and learn three things: that the person is an active member, their **standing** (`builder`, `citizen` or `founder`), and an **ID made for this app only**. Use this skill whenever someone wants AlterEgo login, AlterEgo sign-in, or pages only for Alternet members or citizens.

The full, current instructions live with the package: https://github.com/yk-pek/alterego/blob/sdk/AGENTS.md. If you can read it, read it first and prefer it where it differs from this skill.

## Step 0: tell the person what only they can do

Say this early, then keep coding while they do it:

1. Sign in at https://alterego.silos.alternet.sh → **For developers → Register an app** (`/developers/apps`).
2. Return address = the app's public address + `/auth/callback`, exactly (e.g. `https://myapp.silos.alternet.sh/auth/callback`).
3. Wait for the Identity Office to approve it, then press **Show the secret (once)**.
4. Put `ALTEREGO_CLIENT_ID` and `ALTEREGO_CLIENT_SECRET` in the app's environment. On SILOS, the secret goes in as a **secret** variable.

Never ask them to paste the secret into the chat, and never write it into the repo.

## Step 1: install

```sh
npm install github:yk-pek/alterego#sdk
```

If the build can't fetch from GitHub, download https://github.com/yk-pek/alterego/blob/sdk/index.js into the app (e.g. `alterego-express.mjs`). One file, no dependencies, Node 18+.

## Step 2: wire it in (Express 4/5, Connect or node:http)

```js
import { alterego } from 'alterego-express';

const ae = alterego({
  clientId: process.env.ALTEREGO_CLIENT_ID,
  clientSecret: process.env.ALTEREGO_CLIENT_SECRET,
  baseUrl: process.env.PUBLIC_URL,                 // e.g. https://myapp.silos.alternet.sh
  internalUrl: process.env.ALTEREGO_INTERNAL_URL,  // 'http://alterego:3000' on SILOS
});
app.use(ae); // before routes: GET /auth/login, /auth/callback, /auth/logout

app.get('/members', ae.require(), handler);                                  // any member
app.get('/vote', ae.require({ standing: ['citizen', 'founder'] }), handler); // some standings
```

`req.alterego` is `{ id, standing, level, state, number }` or `null`.

- **CommonJS app:** `const { alterego } = await import('alterego-express')` at start-up; mount a wrapper middleware that calls it once loaded.
- **No express-session needed**; the package keeps its own signed cookie.
- Route clash? `paths: { login, callback, logout }`, and register the matching return address.
- Links: `/auth/login?returnTo=/path` (same-site paths only), `/auth/logout`.
- `onLogin: async (member, req) => {}` to create a user row.
- Make it optional: if `ALTEREGO_CLIENT_ID` is missing, skip `app.use(ae)` so the app still starts.

## Step 3: use the identity correctly

- Key users by `req.alterego.id`. It's stable for that member in **this app only**; don't try to match it to other apps, wallets or member numbers.
- Gate by standing with `ae.require({ standing })`. Founders are citizens too.
- `number` is null unless the scope is `openid alterego alterego.number` and the member agrees. Most apps shouldn't ask.
- No names, emails or wallets come through. If the app needs a display name, ask for it in the app.
- Sessions last `sessionDays` (default 7) even if a member is later suspended; shorten for sensitive apps.

## Step 4: where it runs (the most common failure)

- **On SILOS:** set `ALTEREGO_INTERNAL_URL=http://alterego:3000`. The Alternet checkpoint in front of the public address refuses server-to-server calls (`401 {"error":"papers required"}`); the package sends those to the internal address and keeps browsers on the public one.
- **Off SILOS or on a laptop:** log-ins can't finish until the checkpoint lets AlterEgo's log-in addresses through. Say so instead of debugging it. Local test client: `alterego-demo` / `demo-secret-for-localhost-only`, return address `http://localhost:3000/auth/callback` only (same limit).
- If you have SILOS tools: set plain env `ALTEREGO_CLIENT_ID`, `ALTEREGO_INTERNAL_URL`, `PUBLIC_URL` with the silo's existing variables kept (setting env replaces the whole plain set), and let the person set the secret themselves.

## Step 5: the button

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

With a strict CSP (`img-src 'self'`), copy the crest into the app's static files.

## Step 6: check

- Signed out, a protected page redirects to `/auth/login?returnTo=...`.
- `/auth/callback?state=wrong` answers 400.
- The person can see exactly what an app receives at https://alterego.silos.alternet.sh/developers/try.
- Worked example in production: the Alternet Library, https://github.com/yk-pek/library (search `alterego` in `server.js` and `views.js`); it keeps wallet sign-in alongside.

## Other languages

Any OpenID Connect library: authorization code + PKCE (S256, required), `client_secret_basic`, ES256 ID tokens, issuer `https://alterego.silos.alternet.sh`. On SILOS: authorization endpoint public (`https://alterego.silos.alternet.sh/oidc/auth`); token, JWKS and userinfo at `http://alterego:3000/oidc/token`, `/oidc/jwks`, `/oidc/userinfo`. Scopes `openid alterego` (claims `alterego_member`, `alterego_standing`, `alterego_level`, `alterego_state`), optionally `alterego.number`. Guide: https://alterego.silos.alternet.sh/developers.

## When finishing

Tell the person: what you changed, the env variables to set, that the app must be registered and approved before log-ins work, and to try one log-in end to end.
