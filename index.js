// alterego-express: "Log in with AlterEgo" for Node apps, in one file with
// no dependencies. Works with Express 4 and 5, Connect, or plain node:http.
//
//   import { alterego } from 'alterego-express';
//   const ae = alterego({ clientId, clientSecret, baseUrl: 'https://myapp.silos.alternet.sh' });
//   app.use(ae);                                   // adds /auth/login, /auth/callback, /auth/logout
//   app.get('/', (req, res) => res.send(req.alterego ? 'Hello, member' : 'Hello'));
//   app.get('/vote', ae.require({ standing: ['citizen', 'founder'] }), handler);
//
// What it does: the OpenID Connect authorization code flow with PKCE, state
// and nonce; checks the ID token's signature (ES256) and claims; keeps the
// member in a signed, HttpOnly cookie. req.alterego is then
// { id, standing, level, state, number } or null. `id` is the member's ID for
// your app only: each app sees a different one.
import { createHash, createHmac, createPublicKey, randomBytes, timingSafeEqual, verify as cryptoVerify } from 'node:crypto';

const DEFAULT_ISSUER = 'https://alterego.silos.alternet.sh';

const b64url = (buf) => Buffer.from(buf).toString('base64url');

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function appendCookie(res, value) {
  const prev = res.getHeader('Set-Cookie');
  res.setHeader('Set-Cookie', prev ? [].concat(prev, value) : [value]);
}

function redirect(res, location) {
  res.statusCode = 302;
  res.setHeader('Location', location);
  res.setHeader('Cache-Control', 'no-store');
  res.end();
}

function plain(res, status, text) {
  res.statusCode = status;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.end(text);
}

/** Only same-site paths, so login can't be used to bounce people elsewhere. */
function safePath(p, fallback) {
  return typeof p === 'string' && p.startsWith('/') && !p.startsWith('//') && !p.startsWith('/\\') ? p : fallback;
}

export class AlterEgoError extends Error {}

export function alterego(options = {}) {
  const {
    clientId,
    clientSecret,
    baseUrl,
    issuer = DEFAULT_ISSUER,
    internalUrl = null,
    scope = 'openid alterego',
    paths = {},
    cookieName = 'alterego',
    secret = null,
    sessionDays = 7,
    afterLogin = '/',
    afterLogout = '/',
    onLogin = null,
    fetch: fetchImpl = globalThis.fetch,
  } = options;
  if (!clientId || !clientSecret) throw new AlterEgoError('alterego: clientId and clientSecret are required.');
  if (!baseUrl) throw new AlterEgoError('alterego: baseUrl is required (your app’s public address, e.g. https://myapp.silos.alternet.sh).');

  const P = { login: '/auth/login', callback: '/auth/callback', logout: '/auth/logout', ...paths };
  const app = new URL(baseUrl);
  const redirectUri = new URL(P.callback, app).href;
  const secure = app.protocol === 'https:';
  const iss = issuer.replace(/\/+$/, '');
  const back = (internalUrl || iss).replace(/\/+$/, '');
  const key = createHash('sha256').update(`alterego-express|${secret || clientSecret}`).digest();
  const sessionCookie = `${secure ? '__Host-' : ''}${cookieName}`;
  const txCookie = `${secure ? '__Host-' : ''}${cookieName}_tx`;

  // ----- signed cookies -----
  const sign = (obj) => {
    const body = b64url(JSON.stringify(obj));
    return `${body}.${b64url(createHmac('sha256', key).update(body).digest())}`;
  };
  const unsign = (value) => {
    if (typeof value !== 'string') return null;
    const [body, sig] = value.split('.');
    if (!body || !sig) return null;
    const expected = createHmac('sha256', key).update(body).digest();
    const given = Buffer.from(sig, 'base64url');
    if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;
    try {
      const obj = JSON.parse(Buffer.from(body, 'base64url').toString());
      return obj.exp && obj.exp < Date.now() / 1000 ? null : obj;
    } catch {
      return null;
    }
  };
  const cookie = (name, value, maxAge) =>
    `${name}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;

  // ----- AlterEgo's settings and keys (cached) -----
  // The browser goes to AlterEgo's public address; server-to-server calls can
  // use internalUrl (e.g. http://alterego:3000 between silos on one account).
  const toBack = (u) => (internalUrl ? back + new URL(u).pathname : u);
  // When the settings are read over internalUrl, AlterEgo may describe its own addresses
  // with that internal name. Anything the browser is sent to must use the public address.
  const toFront = (u) => { const at = new URL(u); return iss + at.pathname + at.search; };
  let discovery = null;
  let discoveredAt = 0;
  async function config() {
    if (discovery && Date.now() - discoveredAt < 3600_000) return discovery;
    const r = await fetchImpl(`${back}/.well-known/openid-configuration`, { headers: { accept: 'application/json' } });
    if (!r.ok) throw new AlterEgoError(`alterego: could not read AlterEgo's settings (${r.status}).`);
    const d = await r.json().catch(() => {
      throw new AlterEgoError('alterego: AlterEgo’s settings were not JSON. If your app is on SILOS, set internalUrl.');
    });
    if (d.issuer !== iss) throw new AlterEgoError(`alterego: expected issuer ${iss}, got ${d.issuer}.`);
    discovery = d;
    discoveredAt = Date.now();
    return d;
  }
  let keys = null;
  let keysAt = 0;
  async function keyFor(kid) {
    if (!keys || Date.now() - keysAt > 3600_000 || !keys.has(kid)) {
      const d = await config();
      const r = await fetchImpl(toBack(d.jwks_uri), { headers: { accept: 'application/json' } });
      if (!r.ok) throw new AlterEgoError(`alterego: could not read AlterEgo's keys (${r.status}).`);
      const { keys: list } = await r.json();
      keys = new Map(list.filter((k) => k.use !== 'enc').map((k) => [k.kid, createPublicKey({ key: k, format: 'jwk' })]));
      keysAt = Date.now();
    }
    const k = keys.get(kid);
    if (!k) throw new AlterEgoError('alterego: the ID token was signed with an unknown key.');
    return k;
  }

  async function checkIdToken(token, nonce) {
    const [h, p, s] = String(token).split('.');
    if (!h || !p || !s) throw new AlterEgoError('alterego: malformed ID token.');
    const header = JSON.parse(Buffer.from(h, 'base64url').toString());
    if (header.alg !== 'ES256') throw new AlterEgoError(`alterego: unexpected ID token algorithm ${header.alg}.`);
    const ok = cryptoVerify('sha256', Buffer.from(`${h}.${p}`), { key: await keyFor(header.kid), dsaEncoding: 'ieee-p1363' }, Buffer.from(s, 'base64url'));
    if (!ok) throw new AlterEgoError('alterego: the ID token signature does not match.');
    const c = JSON.parse(Buffer.from(p, 'base64url').toString());
    const now = Date.now() / 1000;
    if (c.iss !== iss) throw new AlterEgoError('alterego: the ID token is from the wrong issuer.');
    if (![].concat(c.aud).includes(clientId)) throw new AlterEgoError('alterego: the ID token is for another app.');
    if (typeof c.exp !== 'number' || c.exp < now - 60) throw new AlterEgoError('alterego: the ID token has expired.');
    if (c.nonce !== nonce) throw new AlterEgoError('alterego: the ID token does not match this log-in.');
    return c;
  }

  // ----- the three routes -----
  async function login(req, res, url) {
    const d = await config();
    const verifier = b64url(randomBytes(32));
    const tx = {
      v: verifier,
      s: b64url(randomBytes(16)),
      n: b64url(randomBytes(16)),
      r: safePath(url.searchParams.get('returnTo'), afterLogin),
      exp: Math.floor(Date.now() / 1000) + 600,
    };
    appendCookie(res, cookie(txCookie, sign(tx), 600));
    const q = new URLSearchParams({
      client_id: clientId,
      response_type: 'code',
      redirect_uri: redirectUri,
      scope,
      state: tx.s,
      nonce: tx.n,
      code_challenge: b64url(createHash('sha256').update(verifier).digest()),
      code_challenge_method: 'S256',
    });
    redirect(res, `${toFront(d.authorization_endpoint)}?${q}`);
  }

  async function callback(req, res, url) {
    const tx = unsign(parseCookies(req.headers.cookie)[txCookie]);
    appendCookie(res, cookie(txCookie, '', 0));
    if (!tx) return plain(res, 400, 'This log-in took too long or was started in another browser. Please try again.');
    if (url.searchParams.get('state') !== tx.s) return plain(res, 400, 'This log-in does not match. Please try again.');
    const error = url.searchParams.get('error');
    if (error) {
      const back = new URL(tx.r, app);
      back.searchParams.set('alterego_error', error === 'access_denied' ? 'cancelled' : error);
      return redirect(res, back.pathname + back.search);
    }
    const code = url.searchParams.get('code');
    if (!code) return plain(res, 400, 'No log-in code was returned.');
    const d = await config();
    const r = await fetchImpl(toBack(d.token_endpoint), {
      method: 'POST',
      headers: {
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json',
        authorization: 'Basic ' + Buffer.from(`${encodeURIComponent(clientId)}:${encodeURIComponent(clientSecret)}`).toString('base64'),
      },
      body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: redirectUri, code_verifier: tx.v }),
    });
    const tokens = await r.json().catch(() => ({}));
    if (!r.ok || !tokens.id_token) throw new AlterEgoError(`alterego: the code could not be exchanged (${r.status} ${tokens.error || ''} ${tokens.error_description || ''}).`.trim());
    let claims = await checkIdToken(tokens.id_token, tx.n);
    if (!claims.alterego_state && tokens.access_token) {
      const u = await fetchImpl(toBack(d.userinfo_endpoint), { headers: { authorization: `Bearer ${tokens.access_token}` } });
      if (u.ok) {
        const info = await u.json();
        if (info.sub === claims.sub) claims = { ...claims, ...info };
      }
    }
    if (claims.alterego_state && claims.alterego_state !== 'active') return plain(res, 403, 'Your AlterEgo entry is not active.');
    const member = {
      id: claims.sub,
      standing: claims.alterego_standing ?? null,
      level: claims.alterego_level ?? null,
      state: claims.alterego_state ?? null,
      number: claims.alterego_number ?? null,
    };
    if (onLogin) await onLogin(member, req);
    const exp = Math.floor(Date.now() / 1000) + sessionDays * 86400;
    appendCookie(res, cookie(sessionCookie, sign({ ...member, exp }), sessionDays * 86400));
    redirect(res, tx.r);
  }

  function logout(req, res, url) {
    appendCookie(res, cookie(sessionCookie, '', 0));
    redirect(res, safePath(url.searchParams.get('returnTo'), afterLogout));
  }

  // ----- the middleware -----
  function middleware(req, res, next) {
    const s = unsign(parseCookies(req.headers.cookie)[sessionCookie]);
    req.alterego = s ? { id: s.id, standing: s.standing, level: s.level, state: s.state, number: s.number } : null;
    const url = new URL(req.originalUrl || req.url, app);
    const handler = req.method === 'GET' && { [P.login]: login, [P.callback]: callback, [P.logout]: logout }[url.pathname];
    if (!handler) return next();
    Promise.resolve(handler(req, res, url)).catch((err) => {
      console.error(err);
      if (!res.headersSent) plain(res, 502, err instanceof AlterEgoError ? 'Log in with AlterEgo did not work. Please try again in a minute.' : 'Something went wrong.');
    });
  }

  /** Only let members (optionally of some standings) through. */
  middleware.require = ({ standing = null } = {}) => (req, res, next) => {
    if (!req.alterego) {
      if (req.method === 'GET') return redirect(res, `${P.login}?returnTo=${encodeURIComponent(req.originalUrl || req.url)}`);
      return plain(res, 401, 'Log in with AlterEgo first.');
    }
    if (standing && !standing.includes(req.alterego.standing)) return plain(res, 403, `This is for ${standing.join(' and ')} members only.`);
    next();
  };
  middleware.loginUrl = (returnTo) => `${P.login}${returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ''}`;
  middleware.logoutUrl = (returnTo) => `${P.logout}${returnTo ? `?returnTo=${encodeURIComponent(returnTo)}` : ''}`;
  return middleware;
}

export default alterego;
