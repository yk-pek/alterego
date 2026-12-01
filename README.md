# alterego-express

"Log in with AlterEgo" for Node apps: one file, no dependencies. Works with Express 4 and 5, Connect, or plain `node:http`.

AlterEgo is the Alternet's official identity. Members log in to your app with AlterEgo, and you learn that they are an active member and their standing (builder, citizen or founder), under an ID made for your app only. You never see their wallets.

Coding with an AI agent? Point it at [`AGENTS.md`](AGENTS.md): it has the whole integration, step by step.

## Install

```sh
npm install github:yk-pek/alterego#sdk
```

Or download [`alterego-express.js`](https://alterego.silos.alternet.sh/sdk/alterego-express.js) into your app and import it from there.

## Use

Register your app at https://alterego.silos.alternet.sh/developers/apps (return address: your app's address + `/auth/callback`). Once the Identity Office approves it, you get a client ID and secret.

```js
import express from 'express';
import { alterego } from 'alterego-express';

const app = express();
const ae = alterego({
  clientId: process.env.ALTEREGO_CLIENT_ID,
  clientSecret: process.env.ALTEREGO_CLIENT_SECRET,
  baseUrl: 'https://yourapp.silos.alternet.sh',
  internalUrl: 'http://alterego:3000', // on SILOS
});
app.use(ae); // /auth/login, /auth/callback, /auth/logout

app.get('/', (req, res) => res.send(req.alterego ? `Hello, ${req.alterego.standing}` : '<a href="/auth/login">Log in with AlterEgo</a>'));
app.get('/vote', ae.require({ standing: ['citizen', 'founder'] }), (req, res) => res.send('Ballot'));
```

`req.alterego` is `{ id, standing, level, state, number }` or `null`.

| Option | Default | |
|---|---|---|
| `clientId`, `clientSecret` | | Required. |
| `baseUrl` | | Your app's public address. Required. |
| `issuer` | `https://alterego.silos.alternet.sh` | |
| `internalUrl` | none | Where your server reaches AlterEgo directly. On SILOS: `http://alterego:3000`. |
| `scope` | `openid alterego` | Add `alterego.number` to ask for the member number. |
| `paths` | `/auth/login`, `/auth/callback`, `/auth/logout` | |
| `cookieName` | `alterego` | `__Host-` is added on https. |
| `secret` | the client secret | Key for signing the session cookie. |
| `sessionDays` | 7 | |
| `afterLogin`, `afterLogout` | `/` | `/auth/login?returnTo=/path` also works (same-site paths only). |
| `onLogin(member, req)` | none | Called after each log-in. |

Also: `ae.require({ standing })`, `ae.loginUrl(returnTo)`, `ae.logoutUrl(returnTo)`.

## What it checks

Authorization code flow with PKCE (S256), `state` and `nonce`; the ID token's ES256 signature against AlterEgo's keys, its issuer, audience, expiry and nonce. The session is a signed, HttpOnly, SameSite=Lax cookie (Secure on https). Suspended or revoked members can't log in, but a session already open lasts until it expires (`sessionDays`).
