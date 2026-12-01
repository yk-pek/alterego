// "Log in with AlterEgo": an OpenID Connect provider (node-oidc-provider)
// backed by Postgres. Accounts are members of the on-chain register; the
// subject each app sees is pairwise, so apps can't match people.
import { createHmac, generateKeyPairSync, randomBytes } from 'node:crypto';
import Provider from 'oidc-provider';
import { STANDINGS, STATES, LEVELS } from './typed.js';

const MODELS_WITH_GRANT = new Set(['AccessToken', 'AuthorizationCode', 'RefreshToken', 'DeviceCode', 'BackchannelAuthenticationRequest']);

function makeAdapter(db) {
  return class PgAdapter {
    constructor(name) {
      this.name = name;
    }
    async upsert(id, payload, expiresIn) {
      const expires = expiresIn ? new Date(Date.now() + expiresIn * 1000) : null;
      await db.query(
        `INSERT INTO oidc_payloads (id, type, payload, grant_id, user_code, uid, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         ON CONFLICT (id, type) DO UPDATE SET payload = EXCLUDED.payload, grant_id = EXCLUDED.grant_id,
           user_code = EXCLUDED.user_code, uid = EXCLUDED.uid, expires_at = EXCLUDED.expires_at`,
        [id, this.name, payload, MODELS_WITH_GRANT.has(this.name) ? payload.grantId : null, payload.userCode ?? null, payload.uid ?? null, expires],
      );
    }
    async find(id) {
      if (this.name === 'Client') {
        const { rows } = await db.query(`SELECT metadata FROM oidc_clients WHERE client_id = $1 AND NOT disabled AND status = 'approved'`, [id]);
        return rows[0]?.metadata;
      }
      const { rows } = await db.query(
        `SELECT payload, consumed_at FROM oidc_payloads WHERE id = $1 AND type = $2 AND (expires_at IS NULL OR expires_at > now())`,
        [id, this.name],
      );
      if (!rows[0]) return undefined;
      return { ...rows[0].payload, ...(rows[0].consumed_at ? { consumed: true } : {}) };
    }
    async findByUserCode(userCode) {
      const { rows } = await db.query(`SELECT payload FROM oidc_payloads WHERE user_code = $1 AND type = $2 AND (expires_at IS NULL OR expires_at > now())`, [userCode, this.name]);
      return rows[0]?.payload;
    }
    async findByUid(uid) {
      const { rows } = await db.query(`SELECT payload FROM oidc_payloads WHERE uid = $1 AND type = $2 AND (expires_at IS NULL OR expires_at > now())`, [uid, this.name]);
      return rows[0]?.payload;
    }
    async consume(id) {
      await db.query('UPDATE oidc_payloads SET consumed_at = now() WHERE id = $1 AND type = $2', [id, this.name]);
    }
    async destroy(id) {
      await db.query('DELETE FROM oidc_payloads WHERE id = $1 AND type = $2', [id, this.name]);
    }
    async revokeByGrantId(grantId) {
      await db.query('DELETE FROM oidc_payloads WHERE grant_id = $1', [grantId]);
    }
  };
}

export async function makeProvider({ db, issuer, getMember }) {
  const jwks = JSON.parse(
    await db.metaOnce('oidc_jwks', () => {
      const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
      const jwk = privateKey.export({ format: 'jwk' });
      return JSON.stringify({ keys: [{ ...jwk, kid: randomBytes(8).toString('hex'), use: 'sig', alg: 'ES256' }] });
    }),
  );
  const cookieKeys = JSON.parse(await db.metaOnce('oidc_cookie_keys', () => JSON.stringify([randomBytes(32).toString('base64url')])));
  const pairwiseSalt = await db.metaOnce('oidc_pairwise_salt', () => randomBytes(32).toString('base64url'));

  const provider = new Provider(issuer, {
    adapter: makeAdapter(db),
    jwks,
    cookies: { keys: cookieKeys, long: { signed: true }, short: { signed: true } },
    clientDefaults: {
      grant_types: ['authorization_code'],
      response_types: ['code'],
      token_endpoint_auth_method: 'client_secret_basic',
      id_token_signed_response_alg: 'ES256',
      subject_type: 'pairwise',
    },
    responseTypes: ['code'],
    subjectTypes: ['pairwise'],
    pairwiseIdentifier: async (ctx, accountId, client) =>
      createHmac('sha256', pairwiseSalt).update(`${client.sectorIdentifier}|${accountId}`).digest('base64url'),
    pkce: { required: () => true },
    scopes: ['openid', 'alterego', 'alterego.number'],
    claims: {
      openid: ['sub'],
      alterego: ['alterego_member', 'alterego_standing', 'alterego_level', 'alterego_state'],
      'alterego.number': ['alterego_number'],
    },
    conformIdTokenClaims: false,
    enabledJWA: { idTokenSigningAlgValues: ['ES256'] },
    features: {
      devInteractions: { enabled: false },
      pushedAuthorizationRequests: { enabled: true },
      dPoP: { enabled: true },
      introspection: { enabled: true },
      revocation: { enabled: true },
      rpInitiatedLogout: { enabled: true },
    },
    ttl: {
      AccessToken: 600,
      AuthorizationCode: 60,
      IdToken: 600,
      Interaction: 600,
      Session: 14 * 86400,
      Grant: 365 * 86400,
      PushedAuthorizationRequest: 60,
    },
    routes: {
      authorization: '/oidc/auth',
      token: '/oidc/token',
      userinfo: '/oidc/userinfo',
      jwks: '/oidc/jwks',
      end_session: '/oidc/session/end',
      introspection: '/oidc/token/introspection',
      revocation: '/oidc/token/revocation',
      pushed_authorization_request: '/oidc/request',
      registration: '/oidc/reg',
      code_verification: '/oidc/device',
      device_authorization: '/oidc/device/auth',
      backchannel_authentication: '/oidc/backchannel',
      challenge: '/oidc/challenge',
      credential: '/oidc/credential',
    },
    interactions: { url: (ctx, interaction) => `/interaction/${interaction.uid}` },
    loadExistingGrant: async (ctx) => {
      const grantId = ctx.oidc.result?.consent?.grantId || ctx.oidc.session.grantIdFor(ctx.oidc.client.clientId);
      if (grantId) return ctx.oidc.provider.Grant.find(grantId);
      return undefined;
    },
    findAccount: async (ctx, accountId) => {
      const m = await getMember(Number(accountId));
      if (!m || m.state !== 1) return undefined; // suspended or revoked members can't log in
      return {
        accountId,
        async claims(use, scope) {
          const out = { sub: accountId };
          const scopes = new Set(String(scope || '').split(' '));
          if (scopes.has('alterego') || use === 'userinfo') {
            out.alterego_member = true;
            out.alterego_standing = (STANDINGS[m.standing] || String(m.standing)).toLowerCase();
            out.alterego_level = (LEVELS[m.level] || String(m.level)).toLowerCase();
            out.alterego_state = (STATES[m.state] || String(m.state)).toLowerCase();
          }
          if (scopes.has('alterego.number')) out.alterego_number = m.id;
          return out;
        },
      };
    },
    renderError: async (ctx, out) => {
      ctx.type = 'html';
      const safe = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
      ctx.body = `<!doctype html><meta charset="utf-8"><title>AlterEgo</title><link rel="stylesheet" href="/static/style.css"><main><section class="panel narrow"><h1 class="h2">Log in with AlterEgo could not continue</h1><p>${safe(out.error_description || out.error)}</p><p><a href="/">Back to AlterEgo</a></p></section></main>`;
    },
  });
  provider.proxy = true;
  return provider;
}

/** Register an app. Returns the metadata, including the secret (shown once). */
export async function registerClient(db, { name, redirectUris, postLogoutRedirectUris, createdBy }) {
  const clientId = 'ae_' + randomBytes(9).toString('base64url');
  const metadata = {
    client_id: clientId,
    client_secret: randomBytes(32).toString('base64url'),
    client_name: name,
    redirect_uris: redirectUris,
    post_logout_redirect_uris: postLogoutRedirectUris,
    grant_types: ['authorization_code'],
    response_types: ['code'],
    token_endpoint_auth_method: 'client_secret_basic',
    subject_type: 'pairwise',
  };
  await db.query('INSERT INTO oidc_clients (client_id, name, metadata, created_by) VALUES ($1, $2, $3, $4)', [clientId, name, metadata, createdBy]);
  return metadata;
}
