// End-to-end: the AlterEgo server against a local chain and Postgres, driven
// over HTTP with test wallets. Expects a fresh database, `npx hardhat node`
// on 8545 and the server on AE_URL with INITIAL_OWNER = hardhat account #1.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import { privateKeyToAccount } from 'viem/accounts';

const BASE = process.env.AE_URL || 'http://localhost:3100';
const owner = privateKeyToAccount('0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d');
const alice = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3faaa8f60e1c36e5');
const alice2 = privateKeyToAccount('0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6');
const stranger = privateKeyToAccount('0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba');

class Browser {
  constructor() {
    this.jar = new Map();
  }
  cookieHeader() {
    return [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
  }
  store(res) {
    for (const c of res.headers.getSetCookie?.() || []) {
      const [pair, ...attrs] = c.split(';');
      const i = pair.indexOf('=');
      const name = pair.slice(0, i).trim();
      const value = pair.slice(i + 1).trim();
      const gone = attrs.some((a) => /max-age=0/i.test(a) || (/expires=/i.test(a) && new Date(a.split('=')[1]) < new Date()));
      if (!value || gone) this.jar.delete(name);
      else this.jar.set(name, value);
    }
  }
  async req(method, path, { json, form, headers = {} } = {}) {
    const h = { cookie: this.cookieHeader(), ...headers };
    let body;
    if (json) {
      h['content-type'] = 'application/json';
      body = JSON.stringify(json);
    } else if (form) {
      h['content-type'] = 'application/x-www-form-urlencoded';
      body = new URLSearchParams(form).toString();
    }
    const res = await fetch(path.startsWith('http') ? path : BASE + path, { method, headers: h, body, redirect: 'manual' });
    this.store(res);
    return res;
  }
  async api(method, path, json) {
    const res = await this.req(method, path, { json });
    const data = await res.json();
    if (!res.ok) throw new Error(`${method} ${path} → ${res.status}: ${data.error}`);
    return data;
  }
  async signIn(acct) {
    const ch = await this.api('POST', '/api/auth/nonce', { kind: 'evm', address: acct.address });
    const signature = await acct.signMessage({ message: ch.message });
    await this.api('POST', '/api/auth/verify', { nonce: ch.nonce, signature });
  }
  async page(path) {
    const res = await this.req('GET', path);
    return { status: res.status, text: await res.text() };
  }
}

async function signPart(b, acct, id, key) {
  const part = await b.api('GET', `/api/requests/${id}/parts/${key}`);
  const { EIP712Domain, ...types } = part.typedData.types;
  const signature = await acct.signTypedData({ domain: part.typedData.domain, types, primaryType: part.typedData.primaryType, message: part.typedData.message });
  return b.api('POST', `/api/requests/${id}/parts/${key}`, { signer: acct.address, signature });
}

const ob = new Browser(); // the owner / Office
const ab = new Browser(); // alice
let clientId, clientSecret;

test('before deployment only the initial owner sees the Office', async () => {
  const anon = new Browser();
  assert.equal((await anon.page('/office')).status, 404);
  await ob.signIn(owner);
  const p = await ob.page('/office');
  assert.equal(p.status, 200);
  assert.match(p.text, /Deploy the registry/);
});

test('the owner deploys the registry', async () => {
  const out = await ob.api('POST', '/api/office/deploy', {});
  assert.match(out.address, /^0x[0-9a-fA-F]{40}$/);
  const reg = await (await fetch(BASE + '/registry')).text();
  assert.match(reg, new RegExp(out.address));
});

test('the Office admits the owner as No. 0001', async () => {
  const r = await ob.api('POST', '/api/office/admit', { invitee: owner.address, standing: '3' });
  assert.equal(r.sign, 'admit');
  await signPart(ob, owner, r.id, 'admit');
  const done = await signPart(ob, owner, r.id, 'accept');
  assert.equal(done.status, 'done');
  assert.equal(done.result.member, 1);
  const me = await ob.page('/me');
  assert.match(me.text, /0001/);
  assert.match(me.text, /Founder/);
});

test('a member invites alice; she accepts without signing in; the Office approves', async () => {
  const r = await ob.api('POST', '/api/invite', { invitee: alice.address });
  await signPart(ob, owner, r.id, 'invite');
  // The Office can't sign before choosing a standing.
  await assert.rejects(ob.api('GET', `/api/requests/${r.id}/parts/admit`), /choose a standing/);
  // A stranger can't accept for her.
  const sb = new Browser();
  const part = await sb.api('GET', `/api/requests/${r.id}/parts/accept`);
  const { EIP712Domain, ...types } = part.typedData.types;
  const bad = await stranger.signTypedData({ ...part.typedData, types });
  await assert.rejects(sb.api('POST', `/api/requests/${r.id}/parts/accept`, { signer: stranger.address, signature: bad }), /must be signed by/);
  await signPart(new Browser(), alice, r.id, 'accept');
  await ob.api('POST', `/api/office/requests/${r.id}/standing`, { standing: 1 });
  const done = await signPart(ob, owner, r.id, 'admit');
  assert.equal(done.status, 'done');
  assert.equal(done.result.member, 2);
  const page = await ob.page(`/r/${r.id}`);
  assert.match(page.text, /Admitted as member No. 0002/);
});

test('alice signs in and sees her card; she is not in the Office', async () => {
  await ab.signIn(alice);
  const me = await ab.page('/me');
  assert.equal(me.status, 200);
  assert.match(me.text, /0002/);
  assert.match(me.text, /Builder/);
  assert.equal((await ab.page('/office')).status, 404);
  await assert.rejects(ab.api('POST', '/api/office/member/2/standing', { standing: 3 }), /404/);
});

test('alice adds a second wallet (both sign)', async () => {
  const r = await ab.api('POST', '/api/wallets/add', { wallet: alice2.address });
  await signPart(ab, alice, r.id, 'existing');
  const done = await signPart(new Browser(), alice2, r.id, 'new');
  assert.equal(done.status, 'done');
  const b2 = new Browser();
  await b2.signIn(alice2);
  assert.match((await b2.page('/me')).text, /0002/);
});

test('alice links a Solana wallet and can sign in with it', async () => {
  const kp = nacl.sign.keyPair();
  const sol = bs58.encode(kp.publicKey);
  const r = await ab.api('POST', '/api/solana/link', { solana: sol });
  const sig = '0x' + Buffer.from(nacl.sign.detached(new TextEncoder().encode(r.solanaText), kp.secretKey)).toString('hex');
  // A wrong Solana signature is refused.
  await assert.rejects(ab.api('POST', `/api/requests/${r.id}/parts/solana`, { signer: sol, signature: '0x' + '11'.repeat(64) }), /does not match/);
  await ab.api('POST', `/api/requests/${r.id}/parts/solana`, { signer: sol, signature: sig });
  const done = await signPart(ab, alice, r.id, 'member');
  assert.equal(done.status, 'done');

  const sb = new Browser();
  const ch = await sb.api('POST', '/api/auth/nonce', { kind: 'sol', address: sol });
  const s = Buffer.from(nacl.sign.detached(new TextEncoder().encode(ch.message), kp.secretKey)).toString('hex');
  await sb.api('POST', '/api/auth/verify', { nonce: ch.nonce, signature: '0x' + s });
  assert.match((await sb.page('/me')).text, /0002/);
  const look = await (await fetch(`${BASE}/api/lookup?solana=${sol}`)).json();
  assert.deepEqual(look, { member: true, active: true, standing: 'builder', level: 'invited', state: 'active' });
});

test('the Office suspends and reinstates alice; lookups follow', async () => {
  let r = await ob.api('POST', '/api/office/member/2/state', { state: 2 });
  assert.equal((await signPart(ob, owner, r.id, 'office')).status, 'done');
  let look = await (await fetch(`${BASE}/api/lookup?wallet=${alice.address}`)).json();
  assert.equal(look.active, false);
  await assert.rejects(ab.api('POST', '/api/invite', { invitee: stranger.address }), /not active/);
  r = await ob.api('POST', '/api/office/member/2/state', { state: 1 });
  await signPart(ob, owner, r.id, 'office');
  look = await (await fetch(`${BASE}/api/lookup?wallet=${alice.address}`)).json();
  assert.equal(look.active, true);
  assert.deepEqual(await (await fetch(`${BASE}/api/lookup?wallet=${stranger.address}`)).json(), { member: false });
});

test('the Office registers an app', async () => {
  const out = await ob.api('POST', '/api/office/clients', { name: 'Test Library', redirect_uris: 'http://localhost:9999/cb', post_logout_redirect_uris: '' });
  const page = await ob.page(out.url);
  clientId = page.text.match(/Client ID<\/dt><dd><code>([^<]+)</)[1];
  clientSecret = page.text.match(/Client secret<\/dt><dd><code>([^<]+)</)[1];
  assert.match(clientId, /^ae_/);
  // The secret is shown once only.
  assert.doesNotMatch((await ob.page(out.url)).text, /Client secret/);
});

async function follow(b, res) {
  let loc = res.headers.get('location');
  while (loc && !loc.startsWith('http://localhost:9999') && !loc.startsWith('http://localhost:4100')) {
    res = await b.req('GET', loc);
    if (res.status >= 300 && res.status < 400) loc = res.headers.get('location');
    else return { res, loc: null };
  }
  return { res, loc };
}

test('Log in with AlterEgo: code flow with PKCE, consent, pairwise sub, claims', async () => {
  const verifier = randomBytes(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: 'http://localhost:9999/cb', response_type: 'code', scope: 'openid alterego', state: 'xyz', nonce: 'n1', code_challenge: challenge, code_challenge_method: 'S256' });
  let { res } = await follow(ab, await ab.req('GET', `/oidc/auth?${q}`));
  let text = await res.text();
  assert.match(text, /Test Library wants to know you are a member/);
  assert.match(text, /Continue as No. 0002/);
  const uid = text.match(/\/interaction\/([^/"]+)\/login/)[1];
  ({ res } = await follow(ab, await ab.req('POST', `/interaction/${uid}/login`, { form: {} })));
  text = await res.text();
  assert.match(text, /See your standing and assurance level/);
  const uid2 = text.match(/\/interaction\/([^/"]+)\/consent/)[1];
  const fin = await follow(ab, await ab.req('POST', `/interaction/${uid2}/consent`, { form: {} }));
  assert.ok(fin.loc, 'should redirect back to the app');
  const back = new URL(fin.loc);
  assert.equal(back.searchParams.get('state'), 'xyz');
  const code = back.searchParams.get('code');
  assert.ok(code);

  const tokRes = await fetch(BASE + '/oidc/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', authorization: 'Basic ' + Buffer.from(`${clientId}:${clientSecret}`).toString('base64') },
    body: new URLSearchParams({ grant_type: 'authorization_code', code, redirect_uri: 'http://localhost:9999/cb', code_verifier: verifier }),
  });
  const tok = await tokRes.json();
  assert.equal(tokRes.status, 200, JSON.stringify(tok));
  assert.ok(tok.id_token && tok.access_token);
  const idClaims = JSON.parse(Buffer.from(tok.id_token.split('.')[1], 'base64url').toString());
  assert.equal(idClaims.nonce, 'n1');
  assert.notEqual(idClaims.sub, '2', 'sub must be pairwise, not the member number');
  const ui = await (await fetch(BASE + '/oidc/userinfo', { headers: { authorization: 'Bearer ' + tok.access_token } })).json();
  assert.equal(ui.sub, idClaims.sub);
  assert.equal(ui.alterego_member, true);
  assert.equal(ui.alterego_standing, 'builder');
  assert.equal(ui.alterego_state, 'active');
  assert.equal(ui.alterego_number, undefined, 'number only with its own scope');

  // A second log-in skips consent.
  const again = await follow(ab, await ab.req('GET', `/oidc/auth?${new URLSearchParams({ ...Object.fromEntries(q), state: 's2' })}`));
  assert.ok(again.loc && new URL(again.loc).searchParams.get('code'), 'second login should go straight back');
});

test('PKCE is required', async () => {
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: 'http://localhost:9999/cb', response_type: 'code', scope: 'openid', state: 'a' });
  const res = await ab.req('GET', `/oidc/auth?${q}`);
  const loc = res.headers.get('location') || '';
  assert.match(loc, /error=invalid_request/);
});

test('a suspended member cannot log in to apps', async () => {
  let r = await ob.api('POST', '/api/office/member/2/state', { state: 2 });
  await signPart(ob, owner, r.id, 'office');
  const verifier = randomBytes(32).toString('base64url');
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: 'http://localhost:9999/cb', response_type: 'code', scope: 'openid alterego', state: 'z', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', prompt: 'login' });
  const { res } = await follow(ab, await ab.req('GET', `/oidc/auth?${q}`));
  const text = await res.text();
  assert.doesNotMatch(text, /Continue as No. 0002/);
  assert.match(text, /not an active AlterEgo member/);
  r = await ob.api('POST', '/api/office/member/2/state', { state: 1 });
  await signPart(ob, owner, r.id, 'office');
});

test('the owner adds alice to the Office', async () => {
  const r = await ob.api('POST', '/api/office/office', { account: alice.address, enabled: 'true' });
  assert.equal((await signPart(ob, owner, r.id, 'owner')).status, 'done');
  const p = await ab.page('/office');
  assert.equal(p.status, 200);
  assert.match(p.text, new RegExp(alice.address));
});

test('JSON calls from another origin are refused', async () => {
  const res = await ab.req('POST', '/api/invite', { json: { invitee: stranger.address }, headers: { origin: 'https://evil.example' } });
  assert.equal(res.status, 403);
});

// ---------- passwords with an authenticator code ----------
import pg from 'pg';
import { totpAt, currentStep } from '../lib/credentials.js';

let pwSecret;
let lastStep = 0;
test('alice sets a username and password, confirmed with an authenticator code', async () => {
  await assert.rejects(ab.api('POST', '/api/password/start', { username: 'alice', password: 'short' }), /at least 12/);
  const out = await ab.api('POST', '/api/password/start', { username: 'Alice', password: 'violet harbour lantern 42' });
  assert.equal(out.username, 'alice');
  assert.match(out.qr, /<svg/);
  pwSecret = out.secret.replace(/\s+/g, '');
  await assert.rejects(ab.api('POST', '/api/password/confirm', { code: '000000' }), /doesn't match/);
  await ab.api('POST', '/api/password/confirm', { code: totpAt(pwSecret, currentStep()) });
  const me = await ab.page('/me');
  assert.match(me.text, /Username <code>alice<\/code>/);
});

test('signing in with username, password and code; codes cannot be replayed; wrong tries fail the same way', async () => {
  const b = new Browser();
  const used = totpAt(pwSecret, currentStep());
  await assert.rejects(b.api('POST', '/api/auth/password', { username: 'alice', password: 'violet harbour lantern 42', code: used }), /username, password or code is wrong/);
  await assert.rejects(b.api('POST', '/api/auth/password', { username: 'alice', password: 'wrong password here', code: totpAt(pwSecret, currentStep() + 1) }), /username, password or code is wrong/);
  await assert.rejects(b.api('POST', '/api/auth/password', { username: 'nobody', password: 'violet harbour lantern 42', code: '123456' }), /username, password or code is wrong/);
  lastStep = currentStep() + 1;
  await b.api('POST', '/api/auth/password', { username: 'ALICE', password: 'violet harbour lantern 42', code: totpAt(pwSecret, lastStep) });
  const me = await b.page('/me');
  assert.match(me.text, /0002/);
  // A password session can still start changes; the wallet signs them.
  const r = await b.api('POST', '/api/invite', { invitee: stranger.address });
  assert.equal(r.sign, 'invite');
  await b.api('POST', `/api/requests/${r.id}/cancel`, {});
});

test('changing sign-in methods needs a recent sign-in', async () => {
  const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await db.connect();
  const b = new Browser();
  await b.signIn(alice);
  await db.query(`UPDATE sessions SET created_at = now() - interval '1 hour' WHERE address = $1`, [alice.address]);
  await assert.rejects(b.api('POST', '/api/passkeys/options', {}), /sign in again/);
  await assert.rejects(b.api('POST', '/api/password/remove', {}), /sign in again/);
  assert.doesNotMatch((await b.page('/me')).text, /Add a passkey/);
  await db.end();
});

test('a password session can log in to an app', async () => {
  const b = new Browser();
  // The next unused code becomes valid once the clock reaches the last used step.
  while (currentStep() < lastStep) await new Promise((r) => setTimeout(r, 1000));
  await b.api('POST', '/api/auth/password', { username: 'alice', password: 'violet harbour lantern 42', code: totpAt(pwSecret, lastStep + 1) });
  const verifier = randomBytes(32).toString('base64url');
  const q = new URLSearchParams({ client_id: clientId, redirect_uri: 'http://localhost:9999/cb', response_type: 'code', scope: 'openid alterego', state: 'p', code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256' });
  const { res } = await follow(b, await b.req('GET', `/oidc/auth?${q}`));
  assert.match(await res.text(), /Continue as No. 0002/);
});

test('the sign-in page offers passkey first, then password, then wallets', async () => {
  const p = await new Browser().page('/login');
  const i = (s) => p.text.indexOf(s);
  assert.ok(i('Sign in with a passkey') > 0 && i('Sign in with a passkey') < i('Username and password') && i('Username and password') < i('EVM wallet'));
});

// ---------- apps registered by members, the package, Try it ----------
import http from 'node:http';
import expressLib from 'express';
import { alterego as aeMiddleware } from '../sdk/node/index.js';

let appId, appSecret, appServer;
test('a member registers an app; it waits for the Office; the secret is shown once', async () => {
  await ab.api('POST', '/api/apps', { name: 'Test Forum', description: 'For testing', redirect_uris: 'http://localhost:4100/auth/callback' });
  let page = await ab.page('/developers/apps');
  assert.match(page.text, /Waiting for the Office/);
  appId = (await ob.page('/office')).text.match(/\/api\/office\/apps\/(ae_[A-Za-z0-9_-]+)\/review/)[1];
  // Not usable before approval.
  const q = new URLSearchParams({ client_id: appId, redirect_uri: 'http://localhost:4100/auth/callback', response_type: 'code', scope: 'openid', code_challenge: 'x'.repeat(43), code_challenge_method: 'S256' });
  const res = await ab.req('GET', `/oidc/auth?${q}`);
  assert.ok(res.status >= 400 || /error/.test(res.headers.get('location') || ''), 'pending app must not work');
  await assert.rejects(new Browser().api('POST', `/api/office/apps/${appId}/review`, { decision: 'approve' }), /404|Not found/);
  await ob.api('POST', `/api/office/apps/${appId}/review`, { decision: 'approve', note: 'ok' });
  appSecret = (await ab.api('POST', `/api/apps/${appId}/secret`, {})).secret;
  assert.ok(appSecret.length > 30);
  await assert.rejects(ab.api('POST', `/api/apps/${appId}/secret`, {}), /already been shown/);
  // Someone else can't read it.
  await assert.rejects(ob.api('POST', `/api/apps/${appId}/rotate`, {}), /No such app/);
  const rotated = (await ab.api('POST', `/api/apps/${appId}/rotate`, {})).secret;
  assert.notEqual(rotated, appSecret);
  appSecret = rotated;
  page = await ab.page('/developers/apps');
  assert.match(page.text, /Approved/);
});

test('the package logs a member in to an app and enforces standing', async () => {
  const app = expressLib();
  const ae = aeMiddleware({ clientId: appId, clientSecret: appSecret, baseUrl: 'http://localhost:4100', issuer: BASE, cookieName: 'forum' });
  app.use(ae);
  app.get('/whoami', (req, res) => res.json(req.alterego));
  app.get('/members', ae.require(), (req, res) => res.send('members only'));
  app.get('/vote', ae.require({ standing: ['citizen', 'founder'] }), (req, res) => res.send('ballot'));
  appServer = http.createServer(app).listen(4100);
  await new Promise((r) => appServer.once('listening', r));

  // Not logged in: /members sends you to log in.
  let r = await ab.req('GET', 'http://localhost:4100/members');
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/auth/login?returnTo=%2Fmembers');

  // Log in: app → AlterEgo → consent → back to the app.
  r = await ab.req('GET', 'http://localhost:4100/auth/login?returnTo=/members');
  let loc = r.headers.get('location');
  assert.ok(loc.startsWith(BASE + '/oidc/auth?'));
  r = await ab.req('GET', loc);
  loc = r.headers.get('location');
  r = await ab.req('GET', loc);
  const text = await r.text();
  assert.match(text, /Test Forum wants to know you are a member/);
  // Alice already has an AlterEgo session, so she may go straight to consent.
  let step = text.match(/\/interaction\/([^/"]+)\/(login|consent)/);
  let consentText = text;
  if (step[2] === 'login') {
    const { res: p2 } = await follow(ab, await ab.req('POST', `/interaction/${step[1]}/login`, { form: {} }));
    consentText = await p2.text();
  }
  const uid2 = consentText.match(/\/interaction\/([^/"]+)\/consent/)[1];
  const fin = await follow(ab, await ab.req('POST', `/interaction/${uid2}/consent`, { form: {} }));
  assert.ok(fin.loc && fin.loc.startsWith('http://localhost:4100/auth/callback?'), 'back to the app: ' + fin.loc);
  r = await ab.req('GET', fin.loc);
  assert.equal(r.status, 302);
  assert.equal(r.headers.get('location'), '/members');

  const me = await (await ab.req('GET', 'http://localhost:4100/whoami')).json();
  assert.equal(me.standing, 'builder');
  assert.equal(me.state, 'active');
  assert.equal(me.number, null);
  assert.ok(me.id && me.id !== '2');
  assert.equal(await (await ab.req('GET', 'http://localhost:4100/members')).text(), 'members only');
  assert.equal((await ab.req('GET', 'http://localhost:4100/vote')).status, 403);

  // A forged cookie is ignored.
  const fake = new Browser();
  fake.jar.set('forum', Buffer.from(JSON.stringify({ id: 'x', standing: 'founder' })).toString('base64url') + '.AAAA');
  assert.equal(await (await fake.req('GET', 'http://localhost:4100/whoami')).text(), 'null');

  // Log out of the app.
  r = await ab.req('GET', 'http://localhost:4100/auth/logout');
  assert.equal(r.status, 302);
  assert.equal(await (await ab.req('GET', 'http://localhost:4100/whoami')).text(), 'null');
});

test('a callback with a wrong state is refused', async () => {
  const b = new Browser();
  const r = await b.req('GET', 'http://localhost:4100/auth/callback?code=abc&state=nope');
  assert.equal(r.status, 400);
});

test('withdrawn apps stop working', async () => {
  await ab.api('POST', `/api/apps/${appId}/withdraw`, {});
  const r = await ab.req('GET', 'http://localhost:4100/auth/login');
  const loc = r.headers.get('location');
  const r2 = await ab.req('GET', loc);
  assert.ok(r2.status >= 400 || /error=/.test(r2.headers.get('location') || ''));
  appServer.close();
});

test('Try it: AlterEgo logs in to itself with the package and shows the result', async () => {
  let r = await ab.req('GET', '/developers/try/login');
  let { res, loc } = await follow(ab, r);
  let text = await res.text();
  const uid = text.match(/\/interaction\/([^/"]+)\/(login|consent)/);
  if (uid[2] === 'login') {
    ({ res } = await follow(ab, await ab.req('POST', `/interaction/${uid[1]}/login`, { form: {} })));
    text = await res.text();
  }
  const uid2 = text.match(/\/interaction\/([^/"]+)\/consent/)[1];
  r = await ab.req('POST', `/interaction/${uid2}/consent`, { form: {} });
  ({ res } = await follow(ab, r));
  const page = await ab.page('/developers/try');
  assert.match(page.text, /&quot;standing&quot;: &quot;builder&quot;/);
  assert.match(page.text, /&quot;number&quot;: 2/);
});

test('the developer guide and the package file are public', async () => {
  const b = new Browser();
  const g = await b.page('/developers');
  assert.match(g.text, /npm install github:yk-pek\/alterego#sdk/);
  assert.match(g.text, /alterego-demo/);
  const f = await b.req('GET', '/sdk/alterego-express.js');
  assert.equal(f.status, 200);
  assert.match(await f.text(), /export function alterego/);
});

// ---------- applying to join ----------

import { generatePrivateKey } from 'viem/accounts';
const applicant = privateKeyToAccount(generatePrivateKey());
const applicant2 = privateKeyToAccount(generatePrivateKey());
const pb = new Browser(); // the applicant
const FORM = { name: 'Pat Example', about: 'I want to build a ballot app.', work: 'https://github.com/example', contact: 'pat@example.com' };

test('anyone can see how to apply; applying needs a wallet sign-in', async () => {
  const p = await new Browser().page('/apply');
  assert.equal(p.status, 200);
  assert.match(p.text, /Sign in with your wallet to apply/);
  await assert.rejects(new Browser().api('POST', '/api/apply', FORM), /401/);
});

test('an applicant applies, can change it, and can only have one open application', async () => {
  await pb.signIn(applicant);
  assert.match((await pb.page('/apply')).text, /Send my application/);
  await assert.rejects(pb.api('POST', '/api/apply', { ...FORM, contact: '' }), /reach you is needed/);
  await pb.api('POST', '/api/apply', FORM);
  await assert.rejects(pb.api('POST', '/api/apply', FORM), /already have an application/);
  await pb.api('POST', '/api/apply/update', { ...FORM, about: 'I want to build a ballot app, and help with the Library.' });
  const p = await pb.page('/apply');
  assert.match(p.text, /with the Identity Office/);
  assert.match(p.text, /help with the Library/);
  // The applicant isn't shown who vouched, and can't reach the Office.
  assert.equal((await pb.page('/office')).status, 404);
});

test('approval needs two vouches from the Office; the approver signs the admission', async () => {
  const office = await ob.page('/office');
  assert.match(office.text, /1 to review/);
  const id = office.text.match(/id="application-([A-Za-z0-9_-]+)"/)[1];
  assert.match(office.text, /0\/2 vouches/);
  await assert.rejects(pb.api('POST', `/api/office/applications/${id}/vouch`, {}), /404/);
  // The owner tries to approve alone: their vouch is kept, but two are needed.
  await assert.rejects(ob.api('POST', `/api/office/applications/${id}/approve`, { standing: 2 }), /needs 2 vouches/);
  assert.match((await ob.page('/office')).text, /1\/2 vouches/);
  await assert.rejects(ob.api('POST', `/api/office/applications/${id}/vouch`, {}), /already vouched/);
  // Alice (also in the Office) vouches; now the owner approves as Citizen.
  const alicesBrowser = new Browser();
  await alicesBrowser.signIn(alice);
  await alicesBrowser.api('POST', `/api/office/applications/${id}/vouch`, { note: 'Met at the meetup' });
  const r = await ob.api('POST', `/api/office/applications/${id}/approve`, { standing: 2 });
  assert.equal(r.sign, 'admit');
  await signPart(ob, owner, r.id, 'admit');
  // The applicant sees the approval and accepts.
  const p = await pb.page('/apply');
  assert.match(p.text, /been approved/);
  assert.match(p.text, new RegExp(`/r/${r.id}`));
  const done = await signPart(pb, applicant, r.id, 'accept');
  assert.equal(done.status, 'done');
  await new Promise((ok) => setTimeout(ok, 16_000)); // let the membership cache expire
  const me = await pb.page('/me');
  assert.equal(me.status, 200);
  assert.match(me.text, /Citizen/);
  const closed = await ob.page('/office');
  assert.match(closed.text, /Admitted · No\. /);
});

test('a declined applicant sees the message and can apply again; withdrawing works', async () => {
  const b = new Browser();
  await b.signIn(applicant2);
  await b.api('POST', '/api/apply', { ...FORM, name: 'Second Person' });
  const office = await ob.page('/office');
  const id = [...office.text.matchAll(/id="application-([A-Za-z0-9_-]+)"/g)].map((m) => m[1]).pop();
  await ob.api('POST', `/api/office/applications/${id}/note`, { text: 'Nobody knows them yet' });
  assert.match((await ob.page('/office')).text, /Nobody knows them yet/);
  await ob.api('POST', `/api/office/applications/${id}/decline`, { message: 'Come to a meetup first.' });
  const p = await b.page('/apply');
  assert.match(p.text, /not approved/);
  assert.match(p.text, /Come to a meetup first/);
  assert.doesNotMatch(p.text, /Nobody knows them yet/);
  await b.api('POST', '/api/apply', { ...FORM, name: 'Second Person' });
  await b.api('POST', '/api/apply/withdraw', {});
  assert.match((await b.page('/apply')).text, /Send my application/);
});
