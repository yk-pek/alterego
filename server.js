// AlterEgo: the Alternet's official identity. Server-rendered Express app in
// front of the on-chain registry, plus an OpenID Connect provider.
import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { getAddress, isAddress, formatEther, verifyMessage } from 'viem';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import { makeDb } from './lib/db.js';
import { makeChain, registry, deployRegistry, ABI, bytes32ToSolana, solanaToBytes32 } from './lib/chain.js';
import { makeRequests, solanaFields, RequestError, pad } from './lib/requests.js';
import { makeProvider, registerClient } from './lib/oidc.js';
import { makeCredentials, SCHEMA as CRED_SCHEMA, CredentialError } from './lib/credentials.js';
import QRCode from 'qrcode';
import { makeApps, SCHEMA as APPS_SCHEMA, AppError, DEMO } from './lib/apps.js';
import { makeApplications, SCHEMA as APPLICATIONS_SCHEMA, ApplicationError } from './lib/applications.js';
import { alterego } from './sdk/node/index.js';
import { Agent, fetch as undiciFetch } from 'undici';
import { STANDINGS, STATES, LEVELS } from './lib/typed.js';
import * as pages from './lib/pages.js';

// ---------- config ----------

const env = process.env;
if (env.HTTPS_PROXY || env.https_proxy) {
  // SILOS apps reach the internet through a proxy; Node's fetch needs telling.
  const { EnvHttpProxyAgent, setGlobalDispatcher } = await import('undici');
  setGlobalDispatcher(new EnvHttpProxyAgent());
}
if (!env.DATABASE_URL) {
  console.error('DATABASE_URL is not set');
  process.exit(1);
}
const PORT = Number(env.PORT || 3000);
const cfg = {
  publicUrl: (env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/+$/, ''),
  chainId: Number(env.CHAIN_ID || 84532),
  rpcUrl: env.RPC_URL || 'https://sepolia.base.org',
  networkName: env.NETWORK_NAME || 'Base Sepolia',
  explorerUrl: (env.EXPLORER_URL || 'https://sepolia.basescan.org').replace(/\/+$/, ''),
  initialOwner: env.INITIAL_OWNER && isAddress(env.INITIAL_OWNER) ? getAddress(env.INITIAL_OWNER) : null,
  registryAddress: null,
  relayer: null,
};
const host = new URL(cfg.publicUrl).host;
const COOKIE = cfg.publicUrl.startsWith('https://') ? '__Host-alterego' : 'alterego';
const SESSION_DAYS = 30;

const db = makeDb(env.DATABASE_URL);
await db.init();
await db.query(CRED_SCHEMA);
await db.query(APPS_SCHEMA);
await db.query(APPLICATIONS_SCHEMA);

const chainCtx = makeChain({ rpcUrl: cfg.rpcUrl, chainId: cfg.chainId, networkName: cfg.networkName, relayerKey: env.RELAYER_KEY || undefined });
cfg.relayer = chainCtx.relayer;
cfg.registryAddress = env.REGISTRY_ADDRESS && isAddress(env.REGISTRY_ADDRESS) ? getAddress(env.REGISTRY_ADDRESS) : await db.getMeta('registry_address');

let reg = cfg.registryAddress ? registry(chainCtx, cfg.registryAddress) : null;
async function getRegistry() {
  if (!reg) throw new RequestError(503, 'The registry is not deployed yet.');
  return reg;
}

// ---------- reading the register (with a short cache) ----------

const cache = new Map();
function cached(key, ms, fn) {
  const hit = cache.get(key);
  if (hit && hit.until > Date.now()) return hit.value;
  const value = fn().catch((err) => {
    cache.delete(key);
    throw err;
  });
  cache.set(key, { until: Date.now() + ms, value });
  return value;
}
const clearCache = () => cache.clear();

function withSolana(m) {
  return m ? { ...m, solanaAddresses: m.solana.map((b) => bytes32ToSolana(bs58, b)) } : m;
}
const getMember = (id) => (reg && id ? cached(`m:${id}`, 15_000, async () => withSolana(await reg.member(id))) : Promise.resolve(null));

async function resolveUser(session) {
  if (!session) return null;
  // Signed in with a passkey or password: the session names the member.
  if (session.member_id) {
    const member = reg ? await getMember(session.member_id) : null;
    const user = { address: null, kind: session.kind, member, office: false, owner: false, actor: `member:${session.member_id}`, since: session.created_at };
    if (member) {
      const owner = await cached('owner', 15_000, () => reg.owner());
      user.owner = member.wallets.includes(owner);
      for (const w of member.wallets) if (await cached(`o:${w}`, 15_000, () => reg.isOffice(w))) user.office = true;
    }
    return user;
  }
  const user = { address: session.address, kind: session.kind, member: null, office: false, owner: false, actor: session.address, since: session.created_at };
  if (!reg) {
    user.office = session.kind === 'evm' && session.address === cfg.initialOwner;
    return user;
  }
  const id = await cached(`w:${session.kind}:${session.address}`, 15_000, () =>
    session.kind === 'sol' ? reg.memberIdOfSolana(solanaToBytes32(bs58, session.address)) : reg.memberIdOf(session.address),
  );
  user.member = id ? await getMember(id) : null;
  if (session.kind === 'evm') {
    user.office = await cached(`o:${session.address}`, 15_000, () => reg.isOffice(session.address));
    user.owner = (await cached('owner', 15_000, () => reg.owner())) === session.address;
  }
  return user;
}

const requests = makeRequests({ db, getRegistry, chainCtx, onChange: clearCache });
const applications = makeApplications({ db, requests });
// How many people in the Office must vouch before an application can be
// approved (never more than there are Office wallets).
const VOUCHES = Math.max(1, Number(process.env.APPLICATION_VOUCHES) || 2);

// ---------- app ----------

const app = express();
app.disable('x-powered-by');
app.set('trust proxy', true);

const CSP = "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'";
app.use((req, res, next) => {
  // Log-in pages end in a redirect to the app, so they can't restrict form-action.
  res.setHeader('Content-Security-Policy', req.path.startsWith('/interaction/') || req.path.startsWith('/oidc/') ? CSP : CSP + "; form-action 'self'");
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'same-origin');
  if (cfg.publicUrl.startsWith('https://')) res.setHeader('Strict-Transport-Security', 'max-age=31536000');
  next();
});

const sha256 = (s) => createHash('sha256').update(s).digest('hex');
function readCookie(req, name) {
  for (const part of (req.get('cookie') || '').split(';')) {
    const i = part.indexOf('=');
    if (i > -1 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}
function setSessionCookie(res, token, maxAge) {
  const secure = COOKIE.startsWith('__Host-') ? '; Secure' : '';
  res.append('Set-Cookie', `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`);
}

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

const buckets = new Map();
function rateLimit(key, max, windowMs) {
  const now = Date.now();
  const hits = (buckets.get(key) || []).filter((t) => now - t < windowMs);
  if (hits.length >= max) throw new HttpError(429, 'Slow down a little and try again shortly.');
  hits.push(now);
  buckets.set(key, hits);
}
setInterval(() => {
  const now = Date.now();
  for (const [k, hits] of buckets) if (hits.every((t) => now - t > 3600_000)) buckets.delete(k);
}, 600_000).unref();

// Static files (fonts, styles, the wallet script).
app.use('/static', express.static(path.join(path.dirname(fileURLToPath(import.meta.url)), 'public'), { maxAge: '1d', index: false }));
app.get('/registry.abi.json', (req, res) => res.json(ABI));
const SDK_FILE = path.join(path.dirname(fileURLToPath(import.meta.url)), 'sdk', 'node', 'index.js');
const HERE = path.dirname(fileURLToPath(import.meta.url));
// The coding-agent instructions and the Claude skill, for the Developers page.
app.get('/developers/AGENTS.md', (req, res) => {
  res.type('text/markdown; charset=utf-8');
  res.sendFile(path.join(HERE, 'sdk', 'node', 'AGENTS.md'));
});
app.get('/developers/SKILL.md', (req, res) => {
  res.type('text/markdown; charset=utf-8');
  res.sendFile(path.join(HERE, 'skills', 'integrate-alterego', 'SKILL.md'));
});
app.get('/sdk/alterego-express.js', (req, res) => {
  res.type('text/javascript');
  res.setHeader('Content-Disposition', 'attachment; filename="alterego-express.js"');
  res.sendFile(SDK_FILE);
});

// The OpenID provider handles its own routes; mounted before body parsers.
const provider = await makeProvider({ db, issuer: cfg.publicUrl, getMember });
const oidcCallback = provider.callback();
const apps = makeApps(db);
await apps.seedDemo();

// First-party apps set up by whoever runs AlterEgo (e.g. the Library), so no
// one has to copy a secret by hand. SEED_CLIENTS is a JSON list of
// { id, name, redirects: [...], logout: [...], secretEnv }, and the secret
// itself sits in the named (secret) environment variable.
try {
  for (const c of JSON.parse(env.SEED_CLIENTS || '[]')) {
    const secret = env[c.secretEnv];
    if (!c.id || !secret || !Array.isArray(c.redirects)) {
      console.error(`SEED_CLIENTS: skipping ${c.id || '(no id)'}: missing id, redirects or secret`);
      continue;
    }
    const metadata = {
      client_id: c.id, client_secret: secret, client_name: c.name || c.id,
      redirect_uris: c.redirects, post_logout_redirect_uris: c.logout || [],
      grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'client_secret_basic', subject_type: 'pairwise',
    };
    await db.query(
      `INSERT INTO oidc_clients (client_id, name, metadata, created_by, status, description)
       VALUES ($1, $2, $3, 'system', 'approved', 'Set up with AlterEgo (SEED_CLIENTS).')
       ON CONFLICT (client_id) DO UPDATE SET name = EXCLUDED.name, metadata = EXCLUDED.metadata, status = 'approved', disabled = false`,
      [c.id, metadata.client_name, metadata],
    );
  }
} catch (err) {
  console.error('SEED_CLIENTS is not valid JSON:', err.message);
}

// "Try it" on the Developers page: AlterEgo logs in to itself with the same
// package other apps use, as a built-in app.
const TRY_ID = 'alterego-try';
const trySecret = await db.metaOnce('try_client_secret', () => randomBytes(32).toString('base64url'));
await db.query(
  `INSERT INTO oidc_clients (client_id, name, metadata, created_by, status, description)
   VALUES ($1, 'AlterEgo: try it', $2, 'system', 'approved', 'Built-in: the Try it page on Developers.')
   ON CONFLICT (client_id) DO UPDATE SET metadata = EXCLUDED.metadata, status = 'approved', disabled = false`,
  [TRY_ID, {
    client_id: TRY_ID, client_secret: trySecret, client_name: 'AlterEgo: try it',
    redirect_uris: [`${cfg.publicUrl}/developers/try/callback`], post_logout_redirect_uris: [`${cfg.publicUrl}/developers/try`],
    grant_types: ['authorization_code'], response_types: ['code'], token_endpoint_auth_method: 'client_secret_basic', subject_type: 'pairwise',
  }],
);
const direct = new Agent();
const tryLogin = alterego({
  clientId: TRY_ID,
  clientSecret: trySecret,
  baseUrl: cfg.publicUrl,
  issuer: cfg.publicUrl,
  internalUrl: `http://127.0.0.1:${PORT}`,
  scope: 'openid alterego alterego.number',
  paths: { login: '/developers/try/login', callback: '/developers/try/callback', logout: '/developers/try/logout' },
  cookieName: 'ae_try',
  sessionDays: 1,
  afterLogin: '/developers/try',
  afterLogout: '/developers/try',
  // Talk to ourselves directly, not through the outbound proxy.
  fetch: (url, opts) => undiciFetch(url, { ...opts, dispatcher: direct }),
});
app.use((req, res, next) => {
  if (req.path.startsWith('/oidc/') || req.path === '/.well-known/openid-configuration') return oidcCallback(req, res);
  next();
});

app.use((req, res, next) => (req.path.startsWith('/developers/try') ? tryLogin(req, res, next) : next()));

app.use(express.json({ limit: '64kb' }));
app.use(express.urlencoded({ extended: false, limit: '16kb' }));

// Session.
app.use(
  wrap(async (req, res, next) => {
    const token = readCookie(req, COOKIE);
    req.session = null;
    if (token && /^[A-Za-z0-9_-]{20,64}$/.test(token)) {
      const { rows } = await db.query('SELECT kind, address, member_id, created_at FROM sessions WHERE token_hash = $1 AND expires_at > now()', [sha256(token)]);
      req.session = rows[0] || null;
    }
    try {
      req.user = await resolveUser(req.session);
    } catch (err) {
      console.error('could not read the register', err.shortMessage || err.message);
      req.user = req.session ? { address: req.session.address, kind: req.session.kind, member: null, office: false, owner: false, actor: req.session.address || `member:${req.session.member_id}`, since: req.session.created_at, chainDown: true } : null;
    }
    next();
  }),
);

// JSON calls that change things must come from our own pages.
app.use('/api', (req, res, next) => {
  if (req.method === 'GET') return next();
  const origin = req.get('origin');
  if (origin && origin !== cfg.publicUrl) return next(new HttpError(403, 'Requests must come from AlterEgo itself.'));
  if (!req.is('application/json')) return next(new HttpError(415, 'Send JSON.'));
  next();
});

function requireMember(req) {
  if (!req.user) throw new HttpError(401, 'Sign in first.');
  if (!req.user.member) throw new HttpError(403, 'This wallet is not in the register.');
  if (req.user.member.state !== 1) throw new HttpError(403, 'Your entry is not active.');
  return req.user.member;
}
function requireOffice(req) {
  if (!req.user?.office) throw new HttpError(404, 'Not found');
}
function requireOwner(req) {
  if (!req.user?.owner) throw new HttpError(403, 'Only the registry owner can do that.');
}
function evmAddress(v, field = 'wallet') {
  if (typeof v !== 'string' || !isAddress(v.trim())) throw new HttpError(400, `That ${field} address is not valid.`);
  return getAddress(v.trim());
}
function solAddress(v) {
  let bytes;
  try {
    bytes = bs58.decode(String(v).trim());
  } catch {
    bytes = null;
  }
  if (!bytes || bytes.length !== 32) throw new HttpError(400, 'That Solana address is not valid.');
  return bs58.encode(bytes);
}
const intIn = (v, allowed, word) => {
  const n = Number(v);
  if (!Number.isInteger(n) || !allowed[n]) throw new HttpError(400, `Choose a ${word}.`);
  return n;
};
const memberIdParam = (v) => {
  if (!/^[0-9]{1,6}$/.test(String(v))) throw new HttpError(404, 'Not found');
  return Number(v);
};
const reqUrl = (id) => `/r/${id}`;
const send = (res, page) => res.type('html').send(String(page));

// ---------- sign-in ----------

app.post(
  '/api/auth/nonce',
  wrap(async (req, res) => {
    rateLimit(`nonce:${req.ip}`, 30, 600_000);
    const kind = req.body?.kind === 'sol' ? 'sol' : 'evm';
    const address = kind === 'sol' ? solAddress(req.body?.address) : evmAddress(req.body?.address);
    const nonce = randomBytes(16).toString('hex');
    const issued = new Date().toISOString();
    const message =
      kind === 'evm'
        ? `${host} wants you to sign in with your Ethereum account:\n${address}\n\nSign in to AlterEgo. This proves you hold this wallet; it costs nothing and sends no transaction.\n\nURI: ${cfg.publicUrl}\nVersion: 1\nChain ID: ${cfg.chainId}\nNonce: ${nonce}\nIssued At: ${issued}`
        : `${host} wants you to sign in with your Solana account:\n${address}\n\nSign in to AlterEgo. This proves you hold this wallet; it costs nothing and sends no transaction.\n\nURI: ${cfg.publicUrl}\nNonce: ${nonce}\nIssued At: ${issued}`;
    await db.query('INSERT INTO nonces (nonce, kind, address, message) VALUES ($1, $2, $3, $4)', [nonce, kind, address, message]);
    res.json({ nonce, message });
  }),
);

app.post(
  '/api/auth/verify',
  wrap(async (req, res) => {
    rateLimit(`verify:${req.ip}`, 30, 600_000);
    const { nonce, signature } = req.body || {};
    if (typeof nonce !== 'string' || typeof signature !== 'string') throw new HttpError(400, 'Missing nonce or signature.');
    const { rows } = await db.query(
      `UPDATE nonces SET used = true WHERE nonce = $1 AND used = false AND created_at > now() - interval '10 minutes' RETURNING kind, address, message`,
      [nonce],
    );
    const ch = rows[0];
    if (!ch) throw new HttpError(400, 'That sign-in request expired. Try again.');
    let ok = false;
    try {
      if (ch.kind === 'evm') {
        // Plain wallets locally; smart-contract wallets through the chain.
        ok = await verifyMessage({ address: ch.address, message: ch.message, signature });
        if (!ok && reg) ok = await chainCtx.publicClient.verifyMessage({ address: ch.address, message: ch.message, signature });
      } else {
        const sig = signature.startsWith('0x') ? Buffer.from(signature.slice(2), 'hex') : bs58.decode(signature);
        ok = sig.length === 64 && nacl.sign.detached.verify(new TextEncoder().encode(ch.message), sig, bs58.decode(ch.address));
      }
    } catch {
      ok = false;
    }
    if (!ok) throw new HttpError(401, 'That signature does not match the wallet.');
    await startSession(res, { kind: ch.kind, address: ch.address });
    res.json({ ok: true });
  }),
);

app.post(
  '/api/auth/logout',
  wrap(async (req, res) => {
    const token = readCookie(req, COOKIE);
    if (token) await db.query('DELETE FROM sessions WHERE token_hash = $1', [sha256(token)]);
    setSessionCookie(res, '', 0);
    res.json({ ok: true });
  }),
);

// ---------- passkeys and passwords ----------

const creds = makeCredentials({ db, rpID: new URL(cfg.publicUrl).hostname, rpName: 'AlterEgo', origin: cfg.publicUrl });

async function startSession(res, { kind, address = null, memberId = null }) {
  const token = randomBytes(32).toString('base64url');
  await db.query(
    `INSERT INTO sessions (token_hash, kind, address, member_id, expires_at) VALUES ($1, $2, $3, $4, now() + make_interval(days => $5))`,
    [sha256(token), kind, address, memberId, SESSION_DAYS],
  );
  setSessionCookie(res, token, SESSION_DAYS * 86400);
}

/** Changing how you sign in needs a recent sign-in, so a session left open
 * somewhere can't quietly add its own passkey or password. */
function requireFresh(req) {
  const m = requireMember(req);
  if (!req.user.since || Date.now() - new Date(req.user.since).getTime() > 15 * 60_000) {
    throw new HttpError(403, 'For your safety, sign out and sign in again (in the last 15 minutes) before changing how you sign in.');
  }
  return m;
}

const memberActive = async (id) => {
  const m = await getMember(id);
  if (!m) throw new HttpError(403, 'That sign-in belongs to an entry that no longer exists.');
  return m;
};

app.post(
  '/api/auth/passkey/options',
  wrap(async (req, res) => {
    rateLimit(`pk:${req.ip}`, 30, 600_000);
    res.json(await creds.authenticationOptions());
  }),
);

app.post(
  '/api/auth/passkey/verify',
  wrap(async (req, res) => {
    rateLimit(`pkv:${req.ip}`, 30, 600_000);
    const memberId = await creds.authenticate(req.body?.challengeId, req.body?.response);
    await memberActive(memberId);
    await startSession(res, { kind: 'passkey', memberId });
    res.json({ ok: true });
  }),
);

app.post(
  '/api/auth/password',
  wrap(async (req, res) => {
    rateLimit(`pw:${req.ip}`, 20, 600_000);
    const { username, password, code } = req.body || {};
    const memberId = await creds.login(username, password, code);
    await memberActive(memberId);
    await startSession(res, { kind: 'password', memberId });
    res.json({ ok: true });
  }),
);

app.post(
  '/api/passkeys/options',
  wrap(async (req, res) => {
    const m = requireFresh(req);
    res.json(await creds.registrationOptions(m.id));
  }),
);

app.post(
  '/api/passkeys/register',
  wrap(async (req, res) => {
    const m = requireFresh(req);
    await creds.register(m.id, req.body?.challengeId, req.body?.response, req.body?.name);
    res.json({ ok: true, reload: true });
  }),
);

app.post(
  '/api/passkeys/:id/remove',
  wrap(async (req, res) => {
    const m = requireFresh(req);
    await creds.removePasskey(m.id, req.params.id);
    res.json({ ok: true, reload: true });
  }),
);

app.post(
  '/api/password/start',
  wrap(async (req, res) => {
    const m = requireFresh(req);
    rateLimit(`pws:${m.id}`, 10, 3600_000);
    const out = await creds.startPassword(m.id, req.body?.username, req.body?.password);
    const qr = await QRCode.toString(out.uri, { type: 'svg', margin: 1, color: { dark: '#14213d', light: '#ffffff' } });
    res.json({ username: out.username, secret: out.secret.replace(/(.{4})/g, '$1 ').trim(), qr });
  }),
);

app.post(
  '/api/password/confirm',
  wrap(async (req, res) => {
    const m = requireFresh(req);
    rateLimit(`pwc:${m.id}`, 10, 600_000);
    await creds.confirmPassword(m.id, req.body?.code);
    res.json({ ok: true, reload: true });
  }),
);

app.post(
  '/api/password/remove',
  wrap(async (req, res) => {
    const m = requireFresh(req);
    await creds.removePassword(m.id);
    res.json({ ok: true, reload: true });
  }),
);

// ---------- pages ----------

app.get('/', (req, res) => send(res, pages.home({ user: req.user, cfg })));

app.get('/privacy', (req, res) => send(res, pages.privacyPage({ user: req.user })));

app.get(
  '/me',
  wrap(async (req, res) => {
    if (!req.user?.member) return res.redirect('/');
    const m = req.user.member;
    const open = await requests.list({ statuses: ['open'], limit: 100 });
    const mine = open.filter((r) => r.createdBy === req.user.actor || r.data.member === m.id || r.data.inviter === m.id);
    const signIn = { passkeys: await creds.passkeys(m.id), password: await creds.password(m.id), fresh: Boolean(req.user.since && Date.now() - new Date(req.user.since).getTime() < 15 * 60_000) };
    send(res, pages.me({ user: req.user, cfg, requests: mine, inviter: m.invitedBy, signIn }));
  }),
);

app.get(
  '/r/:id',
  wrap(async (req, res) => {
    const row = await requests.load(req.params.id);
    if (!row) throw new HttpError(404, 'There is no such request. It may have been mistyped.');
    send(res, pages.requestPage({ user: req.user, cfg, r: requests.describe(row) }));
  }),
);

async function registryInfo() {
  if (!reg) return { address: null };
  return cached('info', 30_000, async () => {
    const all = await reg.allMembers();
    const byStanding = {};
    const byState = {};
    for (const m of all) {
      if (m.state === 1) byStanding[m.standing] = (byStanding[m.standing] || 0) + 1;
      byState[m.state] = (byState[m.state] || 0) + 1;
    }
    return { address: reg.address, owner: await reg.owner(), total: all.length, byStanding, byState, members: all.map(withSolana) };
  });
}

app.get(
  '/registry',
  wrap(async (req, res) => {
    send(res, pages.registryPage({ user: req.user, cfg, info: await registryInfo() }));
  }),
);

const safeNext = (n) => (typeof n === 'string' && /^\/(interaction\/[A-Za-z0-9_-]+|me|office|apply|developers\/apps|r\/[A-Za-z0-9_-]+)?$/.test(n) ? n : '/me');

app.get('/login', (req, res) => {
  const next = safeNext(req.query.next);
  if (req.user?.member) return res.redirect(next);
  // Signed in but not a member (yet): the home page explains what to do next,
  // including setting up the registry for the initial owner.
  if (req.user) return res.redirect('/');
  send(res, pages.loginPage({ user: req.user, cfg, next }));
});

app.get('/developers', (req, res) => send(res, pages.developersPage({ user: req.user, cfg, demo: DEMO })));

app.get('/developers/try', (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  send(res, pages.tryPage({ user: req.user, cfg, result: req.alterego, error: typeof req.query.alterego_error === 'string' ? req.query.alterego_error : null }));
});

app.get(
  '/developers/apps',
  wrap(async (req, res) => {
    if (!req.user?.member) return res.redirect('/login?next=/developers/apps');
    send(res, pages.appsPage({ user: req.user, cfg, apps: await apps.listMine(req.user.member.id) }));
  }),
);

app.post(
  '/api/apps',
  wrap(async (req, res) => {
    const m = requireMember(req);
    rateLimit(`apps:${m.id}`, 10, 3600_000);
    const b = req.body || {};
    await apps.request({ memberId: m.id, actor: req.user.actor, name: b.name, description: b.description, redirectUris: b.redirect_uris, postLogoutUris: b.post_logout_redirect_uris });
    res.json({ ok: true, url: '/developers/apps' });
  }),
);

app.post(
  '/api/apps/:id/secret',
  wrap(async (req, res) => {
    const m = requireMember(req);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ secret: await apps.revealSecret(req.params.id, m.id) });
  }),
);

app.post(
  '/api/apps/:id/rotate',
  wrap(async (req, res) => {
    const m = requireMember(req);
    rateLimit(`rotate:${m.id}`, 10, 3600_000);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ secret: await apps.rotateSecret(req.params.id, m.id) });
  }),
);

app.post(
  '/api/apps/:id/withdraw',
  wrap(async (req, res) => {
    const m = requireMember(req);
    await apps.withdraw(req.params.id, m.id);
    res.json({ ok: true, reload: true });
  }),
);

app.post(
  '/api/office/apps/:id/review',
  wrap(async (req, res) => {
    requireOffice(req);
    await apps.review(req.params.id, req.body?.decision === 'approve', req.user.actor, req.body?.note);
    res.json({ ok: true, reload: true });
  }),
);

app.get(
  '/office',
  wrap(async (req, res) => {
    requireOffice(req);
    const info = { ...(await registryInfo()) };
    if (cfg.relayer) {
      info.relayerBalance = await chainCtx.publicClient
        .getBalance({ address: cfg.relayer })
        .then((b) => Number(formatEther(b)).toFixed(5))
        .catch(() => null);
    }
    const waiting = reg ? await requests.list({ statuses: ['open'], limit: 100 }) : [];
    const clients = await apps.listAll();
    const { rows: log } = await db.query('SELECT * FROM txlog ORDER BY id DESC LIMIT 30');
    const offices = reg ? await officeList() : [];
    let newClient = null;
    if (typeof req.query.client === 'string') {
      const { rows } = await db.query(`SELECT value FROM meta WHERE key = $1`, ['newclient:' + req.query.client]);
      if (rows[0]) {
        newClient = JSON.parse(rows[0].value);
        await db.query('DELETE FROM meta WHERE key = $1', ['newclient:' + req.query.client]);
      }
    }
    const apply = {
      open: await applications.list(['pending', 'approved']),
      recent: await applications.recent(15),
      needed: Math.min(VOUCHES, Math.max(1, offices.length)),
      me: voucherKey(req.user),
    };
    send(res, pages.officePage({ user: req.user, cfg, info, waiting, members: info.members || [], clients, log, offices, newClient, apply }));
  }),
);

/** Office members: those we have seen added (plus the owner), checked live. */
async function officeList() {
  const seen = JSON.parse((await db.getMeta('office_seen')) || '[]');
  const owner = await reg.owner();
  const all = [...new Set([owner, ...seen])];
  const live = [];
  for (const a of all) if (await reg.isOffice(a)) live.push(a);
  return live;
}

// ---------- changes to the register ----------

/** Create a request; the browser then signs `sign` (if any) straight away. */
async function start(res, kind, fields, by, signNow) {
  const r = await requests.create(kind, fields, by);
  res.json({ id: r.id, url: reqUrl(r.id), sign: signNow });
}

app.post(
  '/api/invite',
  wrap(async (req, res) => {
    const m = requireMember(req);
    rateLimit(`invite:${m.id}`, 20, 3600_000);
    const invitee = evmAddress(req.body?.invitee);
    if (await (await getRegistry()).memberIdOf(invitee)) throw new HttpError(409, 'That wallet already belongs to a member.');
    await start(res, 'admit', { inviter: m.id, invitee, standing: null }, req.user.actor, 'invite');
  }),
);

app.post(
  '/api/wallets/add',
  wrap(async (req, res) => {
    const m = requireMember(req);
    const wallet = evmAddress(req.body?.wallet);
    if (await (await getRegistry()).memberIdOf(wallet)) throw new HttpError(409, 'That wallet already belongs to a member.');
    await start(res, 'add_wallet', { member: m.id, wallet }, req.user.actor, 'existing');
  }),
);

app.post(
  '/api/wallets/remove',
  wrap(async (req, res) => {
    const m = requireMember(req);
    const wallet = evmAddress(req.body?.wallet);
    if (!m.wallets.includes(wallet)) throw new HttpError(400, 'That wallet is not on your entry.');
    if (m.wallets.length < 2) throw new HttpError(400, "Your last wallet can't be removed.");
    await start(res, 'remove_wallet', { member: m.id, wallet }, req.user.actor, 'member');
  }),
);

app.post(
  '/api/solana/link',
  wrap(async (req, res) => {
    const m = requireMember(req);
    const solana = solAddress(req.body?.solana);
    const r = await getRegistry();
    if (await r.memberIdOfSolana(solanaToBytes32(bs58, solana))) throw new HttpError(409, 'That Solana wallet is already linked to a member.');
    const created = await requests.create('link_solana', solanaFields({ chainId: cfg.chainId, contract: r.address, member: m.id, solana }), req.user.actor);
    res.json({ id: created.id, url: reqUrl(created.id), sign: 'member', solanaText: created.data.solanaText });
  }),
);

app.post(
  '/api/solana/unlink',
  wrap(async (req, res) => {
    const solana = solAddress(req.body?.solana);
    const r = await getRegistry();
    const owner = await r.memberIdOfSolana(solanaToBytes32(bs58, solana));
    if (!owner) throw new HttpError(404, 'That Solana wallet is not linked.');
    if (!req.user?.office) {
      const m = requireMember(req);
      if (m.id !== owner) throw new HttpError(403, 'That Solana wallet is not on your entry.');
    }
    await start(res, 'unlink_solana', { member: owner, solana, solana32: solanaToBytes32(bs58, solana) }, req.user.actor, 'member');
  }),
);

app.get(
  '/api/requests/:id/parts/:key',
  wrap(async (req, res) => {
    res.json(await requests.partToSign(req.params.id, req.params.key));
  }),
);

app.post(
  '/api/requests/:id/parts/:key',
  wrap(async (req, res) => {
    rateLimit(`sign:${req.ip}`, 60, 600_000);
    const out = await requests.submitSignature(req.params.id, req.params.key, { signer: req.body?.signer, signature: req.body?.signature });
    res.json({ status: out.status, url: reqUrl(out.id), result: out.data.result || null });
  }),
);

app.post(
  '/api/requests/:id/cancel',
  wrap(async (req, res) => {
    const row = await requests.load(req.params.id);
    if (!row) throw new HttpError(404, 'No such request.');
    if (!req.user || !(req.user.office || req.user.actor === row.created_by)) throw new HttpError(403, 'Only the person who started it, or the Office, can cancel this.');
    await requests.cancel(row.id);
    res.json({ ok: true, url: reqUrl(row.id) });
  }),
);

// ---------- applying to join ----------

const voucherKey = (user) => (user?.member ? `member:${user.member.id}` : user?.address || null);

/** The applicant: signed in with an EVM wallet that isn't in the register. */
function requireApplicant(req) {
  if (!req.user) throw new HttpError(401, 'Sign in with your wallet first.');
  if (req.user.member) throw new HttpError(409, 'You are already a member.');
  if (req.user.kind !== 'evm' || !req.user.address) throw new HttpError(400, 'Apply with an EVM wallet (such as MetaMask or Rabby). Your acceptance is signed with it.');
  return req.user.address;
}

app.get(
  '/apply',
  wrap(async (req, res) => {
    const u = req.user;
    const application = u?.address && u.kind === 'evm' && !u.member ? await applications.latestFor(u.address) : null;
    res.setHeader('Cache-Control', 'no-store');
    send(res, pages.applyPage({ user: u, cfg, application, edit: req.query.edit === '1' }));
  }),
);

app.post(
  '/api/apply',
  wrap(async (req, res) => {
    const address = requireApplicant(req);
    rateLimit(`apply:${req.ip}`, 10, 3600_000);
    if (!reg) throw new HttpError(503, 'The register is not open yet.');
    await applications.submit(address, req.body || {});
    res.json({ ok: true, url: '/apply' });
  }),
);

app.post(
  '/api/apply/update',
  wrap(async (req, res) => {
    const address = requireApplicant(req);
    rateLimit(`apply:${req.ip}`, 20, 3600_000);
    await applications.update(address, req.body || {});
    res.json({ ok: true, url: '/apply' });
  }),
);

app.post(
  '/api/apply/withdraw',
  wrap(async (req, res) => {
    await applications.withdraw(requireApplicant(req));
    res.json({ ok: true, url: '/apply' });
  }),
);

app.post(
  '/api/office/applications/:id/vouch',
  wrap(async (req, res) => {
    requireOffice(req);
    await applications.vouch(req.params.id, req.user, req.body?.note);
    res.json({ ok: true, url: `/office#application-${req.params.id}` });
  }),
);

app.post(
  '/api/office/applications/:id/unvouch',
  wrap(async (req, res) => {
    requireOffice(req);
    await applications.unvouch(req.params.id, req.user);
    res.json({ ok: true, url: `/office#application-${req.params.id}` });
  }),
);

app.post(
  '/api/office/applications/:id/note',
  wrap(async (req, res) => {
    requireOffice(req);
    await applications.note(req.params.id, req.user, req.body?.text);
    res.json({ ok: true, url: `/office#application-${req.params.id}` });
  }),
);

app.post(
  '/api/office/applications/:id/approve',
  wrap(async (req, res) => {
    requireOffice(req);
    const r = await getRegistry();
    const standing = intIn(req.body?.standing ?? 2, STANDINGS, 'standing');
    const needed = Math.min(VOUCHES, Math.max(1, (await officeList()).length));
    const { request } = await applications.approve(req.params.id, req.user, {
      standing,
      needed,
      isMember: async (a) => Boolean(await r.memberIdOf(a)),
    });
    // The browser signs the Office's part straight away.
    res.json({ id: request.id, url: reqUrl(request.id), sign: 'admit' });
  }),
);

app.post(
  '/api/office/applications/:id/decline',
  wrap(async (req, res) => {
    requireOffice(req);
    await applications.decline(req.params.id, req.user, req.body?.message);
    res.json({ ok: true, url: '/office#applications' });
  }),
);

// ---------- the Identity Office ----------

app.post(
  '/api/office/deploy',
  wrap(async (req, res) => {
    requireOffice(req);
    if (reg) throw new HttpError(409, 'The registry is already deployed.');
    if (!cfg.initialOwner || req.user.address !== cfg.initialOwner) throw new HttpError(403, 'Only the initial owner can deploy.');
    rateLimit('deploy', 3, 3600_000);
    const { address, hash } = await deployRegistry(chainCtx, cfg.initialOwner).catch((err) => {
      console.error('deploy failed', err);
      throw new HttpError(502, /insufficient funds/i.test(String(err?.message)) ? 'The relayer has no test ETH for gas yet. Send some to it first.' : 'Deployment failed. See the logs.');
    });
    await db.setMeta('registry_address', address);
    await db.query('INSERT INTO txlog (kind, tx_hash) VALUES ($1, $2)', ['deploy', hash]);
    cfg.registryAddress = address;
    reg = registry(chainCtx, address);
    clearCache();
    res.json({ ok: true, address, reload: true });
  }),
);

app.post(
  '/api/office/admit',
  wrap(async (req, res) => {
    requireOffice(req);
    const invitee = evmAddress(req.body?.invitee);
    const standing = intIn(req.body?.standing ?? 1, STANDINGS, 'standing');
    if (await (await getRegistry()).memberIdOf(invitee)) throw new HttpError(409, 'That wallet already belongs to a member.');
    await start(res, 'admit', { inviter: 0, invitee, standing }, req.user.actor, 'admit');
  }),
);

app.post(
  '/api/office/requests/:id/standing',
  wrap(async (req, res) => {
    requireOffice(req);
    await requests.setStanding(req.params.id, intIn(req.body?.standing, STANDINGS, 'standing'));
    res.json({ ok: true });
  }),
);

for (const [field, kind, names, word] of [
  ['standing', 'set_standing', STANDINGS, 'standing'],
  ['state', 'set_state', STATES, 'state'],
  ['level', 'set_level', LEVELS, 'assurance level'],
]) {
  app.post(
    `/api/office/member/:id/${field}`,
    wrap(async (req, res) => {
      requireOffice(req);
      const member = memberIdParam(req.params.id);
      if (!(await getMember(member))) throw new HttpError(404, 'No such member.');
      await start(res, kind, { member, [field]: intIn(req.body?.[field], names, word) }, req.user.actor, 'office');
    }),
  );
}

app.post(
  '/api/office/member/:id/recover',
  wrap(async (req, res) => {
    requireOffice(req);
    const member = memberIdParam(req.params.id);
    if (!(await getMember(member))) throw new HttpError(404, 'No such member.');
    const wallet = evmAddress(req.body?.wallet);
    const other = await (await getRegistry()).memberIdOf(wallet);
    if (other && other !== member) throw new HttpError(409, 'That wallet belongs to another member.');
    await start(res, 'recover', { member, wallet }, req.user.actor, 'office');
  }),
);

app.post(
  '/api/office/office',
  wrap(async (req, res) => {
    requireOffice(req);
    requireOwner(req);
    const account = evmAddress(req.body?.account);
    const enabled = req.body?.enabled === true || req.body?.enabled === 'true';
    if (enabled) {
      const seen = JSON.parse((await db.getMeta('office_seen')) || '[]');
      if (!seen.includes(account)) await db.setMeta('office_seen', JSON.stringify([...seen, account]));
    }
    await start(res, 'set_office', { account, enabled }, req.user.actor, 'owner');
  }),
);

app.post(
  '/api/office/transfer',
  wrap(async (req, res) => {
    requireOffice(req);
    requireOwner(req);
    const newOwner = evmAddress(req.body?.newOwner, 'owner');
    await start(res, 'transfer_owner', { newOwner }, req.user.actor, 'owner');
  }),
);

function cleanUris(value, { required }) {
  const list = String(value || '')
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (required && !list.length) throw new HttpError(400, 'Give at least one redirect URI.');
  if (list.length > 5) throw new HttpError(400, 'Up to five URIs.');
  for (const u of list) {
    let url;
    try {
      url = new URL(u);
    } catch {
      throw new HttpError(400, `Not a URL: ${u}`);
    }
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new HttpError(400, 'Redirect URIs must use https.');
    if (url.hash) throw new HttpError(400, 'Redirect URIs cannot contain #.');
  }
  return list;
}

app.post(
  '/api/office/clients',
  wrap(async (req, res) => {
    requireOffice(req);
    const name = String(req.body?.name || '').trim().slice(0, 60);
    if (!name) throw new HttpError(400, 'Give the app a name.');
    const redirectUris = cleanUris(req.body?.redirect_uris, { required: true });
    // Pairwise subjects are worked out per host, so one app = one host.
    if (new Set(redirectUris.map((u) => new URL(u).host)).size > 1) throw new HttpError(400, 'All redirect URIs must be on the same host. Register one app per site.');
    const postLogout = cleanUris(req.body?.post_logout_redirect_uris, { required: false });
    const meta = await registerClient(db, { name, redirectUris, postLogoutRedirectUris: postLogout, createdBy: req.user.actor });
    const ticket = randomBytes(9).toString('base64url');
    await db.setMeta('newclient:' + ticket, JSON.stringify({ client_id: meta.client_id, client_secret: meta.client_secret }));
    res.json({ ok: true, url: `/office?client=${ticket}` });
  }),
);

app.post(
  '/api/office/clients/:id/disable',
  wrap(async (req, res) => {
    requireOffice(req);
    await apps.disable(req.params.id);
    res.json({ ok: true, reload: true });
  }),
);

// ---------- public lookups ----------

app.get(
  '/api/lookup',
  wrap(async (req, res) => {
    rateLimit(`lookup:${req.ip}`, 120, 60_000);
    res.setHeader('Access-Control-Allow-Origin', '*');
    const r = await getRegistry();
    let id = 0;
    if (typeof req.query.wallet === 'string') id = await cached(`w:evm:${evmAddress(req.query.wallet)}`, 15_000, () => r.memberIdOf(evmAddress(req.query.wallet)));
    else if (typeof req.query.solana === 'string') {
      const s = solAddress(req.query.solana);
      id = await cached(`w:sol:${s}`, 15_000, () => r.memberIdOfSolana(solanaToBytes32(bs58, s)));
    } else throw new HttpError(400, 'Give ?wallet= or ?solana=');
    const m = id ? await getMember(id) : null;
    if (!m) return res.json({ member: false });
    res.json({ member: true, active: m.state === 1, standing: (STANDINGS[m.standing] || '').toLowerCase(), level: (LEVELS[m.level] || '').toLowerCase(), state: (STATES[m.state] || '').toLowerCase() });
  }),
);

app.get('/.well-known/alterego.json', (req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.json({ issuer: cfg.publicUrl, chainId: cfg.chainId, network: cfg.networkName, registry: cfg.registryAddress, abi: `${cfg.publicUrl}/registry.abi.json` });
});

// Settings the wallet script needs (switching to the right network).
app.get('/api/config', (req, res) => {
  res.json({ chainId: cfg.chainId, chainName: cfg.networkName, rpcUrl: cfg.rpcUrl, explorerUrl: cfg.explorerUrl });
});

app.get('/health', (req, res) => res.json({ ok: true }));

// ---------- Log in with AlterEgo: the interaction pages ----------

app.get(
  '/interaction/:uid',
  wrap(async (req, res) => {
    const details = await provider.interactionDetails(req, res);
    const client = await provider.Client.find(details.params.client_id);
    if (!client) throw new HttpError(400, 'Unknown app.');
    const needsLogin = details.prompt.name === 'login';
    const scopes = String(details.params.scope || 'openid').split(' ').filter((s) => ['openid', 'alterego', 'alterego.number'].includes(s));
    res.setHeader('Cache-Control', 'no-store');
    send(res, pages.interactionPage({ user: req.user, client, details, scopes, needsLogin }));
  }),
);

app.post(
  '/interaction/:uid/login',
  wrap(async (req, res) => {
    const details = await provider.interactionDetails(req, res);
    if (details.prompt.name !== 'login') throw new HttpError(400, 'Unexpected step.');
    const m = req.user?.member;
    if (!m || m.state !== 1) return res.redirect(303, `/interaction/${details.uid}`);
    await provider.interactionFinished(req, res, { login: { accountId: String(m.id) } }, { mergeWithLastSubmission: false });
  }),
);

app.post(
  '/interaction/:uid/consent',
  wrap(async (req, res) => {
    const details = await provider.interactionDetails(req, res);
    if (details.prompt.name !== 'consent') throw new HttpError(400, 'Unexpected step.');
    const { prompt, params, session } = details;
    let grant = details.grantId ? await provider.Grant.find(details.grantId) : null;
    if (!grant) grant = new provider.Grant({ accountId: session.accountId, clientId: params.client_id });
    if (prompt.details.missingOIDCScope) grant.addOIDCScope(prompt.details.missingOIDCScope.join(' '));
    if (prompt.details.missingOIDCClaims) grant.addOIDCClaims(prompt.details.missingOIDCClaims);
    if (prompt.details.missingResourceScopes) {
      for (const [indicator, scope] of Object.entries(prompt.details.missingResourceScopes)) grant.addResourceScope(indicator, scope.join(' '));
    }
    const grantId = await grant.save();
    await provider.interactionFinished(req, res, { consent: { grantId } }, { mergeWithLastSubmission: true });
  }),
);

app.post(
  '/interaction/:uid/abort',
  wrap(async (req, res) => {
    await provider.interactionFinished(req, res, { error: 'access_denied', error_description: 'The member cancelled.' }, { mergeWithLastSubmission: false });
  }),
);

// ---------- errors ----------

app.use((req, res) => {
  res.status(404);
  send(res, pages.errorPage({ user: req.user, status: 404, message: 'There is nothing at this address.' }));
});

app.use((err, req, res, next) => {
  const status = err.status || err.statusCode || 500;
  const expose = err.expose || err instanceof HttpError || err instanceof RequestError || err instanceof ApplicationError;
  const message = expose && status < 500 ? err.message : status === 502 || status === 503 ? err.message : 'Something went wrong on our side.';
  if (!expose || status >= 500) console.error(req.method, req.path, err);
  if (res.headersSent) return next(err);
  res.status(status);
  if (req.path.startsWith('/api/')) return res.json({ error: message });
  // oidc-provider's own errors (e.g. an interaction that expired).
  const msg = err.name === 'SessionNotFound' || err.name === 'InvalidRequest' ? 'This log-in has expired. Go back to the app and start again.' : message;
  send(res, pages.errorPage({ user: req.user, status, message: msg }));
});

// Tidy up every hour.
setInterval(() => {
  db.query(`DELETE FROM nonces WHERE created_at < now() - interval '1 day'`).catch(() => {});
  db.query(`DELETE FROM sessions WHERE expires_at < now()`).catch(() => {});
  db.query(`DELETE FROM oidc_payloads WHERE expires_at < now() - interval '1 day'`).catch(() => {});
  db.query(`DELETE FROM meta WHERE key LIKE 'newclient:%'`).catch(() => {});
  applications.tidy().catch(() => {});
}, 3600_000).unref();

app.listen(PORT, () => console.log(`AlterEgo on ${cfg.publicUrl} (port ${PORT}); registry ${cfg.registryAddress || 'not deployed'}; relayer ${cfg.relayer || 'not set'}`));

// Say in the log whether the chain can be reached, and what the relayer holds.
(async () => {
  try {
    const id = await chainCtx.publicClient.getChainId();
    const bal = cfg.relayer ? formatEther(await chainCtx.publicClient.getBalance({ address: cfg.relayer })) : null;
    console.log(`chain reachable: id ${id}${id !== cfg.chainId ? ` (EXPECTED ${cfg.chainId})` : ''}${bal !== null ? `; relayer balance ${bal} ETH` : ''}`);
  } catch (err) {
    console.error('chain NOT reachable:', err.shortMessage || err.message);
  }
  // Can apps reach AlterEgo server-to-server? Check the public address (which
  // may sit behind the Alternet checkpoint) and the private silo network.
  for (const url of [`${cfg.publicUrl}/.well-known/openid-configuration`, 'http://alterego:3000/health', 'http://library:3000/']) {
    try {
      const r = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(8000) });
      const body = (await r.text()).slice(0, 90).replace(/\s+/g, ' ');
      console.log(`reach ${url}: ${r.status} ${r.headers.get('content-type') || ''} ${r.headers.get('location') || ''} | ${body}`);
    } catch (err) {
      console.log(`reach ${url}: failed (${err.cause?.code || err.name}: ${err.cause?.message || err.message})`);
    }
  }
})();

export { app };
