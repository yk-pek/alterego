// The package must send the browser to AlterEgo's public address even when it reads
// AlterEgo's settings over a private address that answers with private addresses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { alterego } from '../sdk/node/index.js';

test('login redirect uses the public issuer when settings come from internalUrl', async () => {
  const seen = [];
  const fakeFetch = async (u) => {
    seen.push(String(u));
    const base = 'http://alterego:3000';
    return new Response(JSON.stringify({
      issuer: 'https://alterego.silos.alternet.sh',
      authorization_endpoint: `${base}/oidc/auth`,
      token_endpoint: `${base}/oidc/token`,
      userinfo_endpoint: `${base}/oidc/me`,
      jwks_uri: `${base}/oidc/jwks`,
    }), { headers: { 'content-type': 'application/json' } });
  };
  const ae = alterego({
    clientId: 'x', clientSecret: 'y', baseUrl: 'https://app.example',
    issuer: 'https://alterego.silos.alternet.sh', internalUrl: 'http://alterego:3000',
    secret: 'z'.repeat(32), fetch: fakeFetch,
  });
  const headers = {};
  const res = {
    statusCode: 200,
    setHeader(k, v) { headers[k.toLowerCase()] = v; },
    getHeader(k) { return headers[k.toLowerCase()]; },
    end() { this.ended = true; }, writeHead(c, h) { this.statusCode = c; Object.assign(headers, h || {}); },
  };
  const req = { method: 'GET', url: '/auth/login', headers: { host: 'app.example' }, protocol: 'https', get: () => 'app.example' };
  await new Promise((resolve, reject) => {
    const done = () => resolve();
    const r = ae(req, Object.assign(res, { end() { done(); } }), (e) => (e ? reject(e) : resolve()));
    if (r && r.then) r.catch(reject);
  });
  const loc = headers.location;
  assert.ok(loc, 'a redirect was sent');
  assert.ok(loc.startsWith('https://alterego.silos.alternet.sh/oidc/auth?'), loc);
  assert.ok(seen.every((u) => u.startsWith('http://alterego:3000/')), 'server calls stay internal');
});
