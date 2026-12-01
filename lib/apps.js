// Apps that use "Log in with AlterEgo". Members register their own; the
// Identity Office approves them. The secret is shown to the developer once
// (on approval, or after rotating it).
import { randomBytes } from 'node:crypto';

export const SCHEMA = `
ALTER TABLE oidc_clients ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'approved';
ALTER TABLE oidc_clients ADD COLUMN IF NOT EXISTS owner_member INTEGER;
ALTER TABLE oidc_clients ADD COLUMN IF NOT EXISTS description TEXT;
ALTER TABLE oidc_clients ADD COLUMN IF NOT EXISTS secret_shown BOOLEAN NOT NULL DEFAULT true;
ALTER TABLE oidc_clients ADD COLUMN IF NOT EXISTS reviewed_by TEXT;
ALTER TABLE oidc_clients ADD COLUMN IF NOT EXISTS reviewed_at TIMESTAMPTZ;
ALTER TABLE oidc_clients ADD COLUMN IF NOT EXISTS review_note TEXT;
CREATE INDEX IF NOT EXISTS oidc_clients_owner ON oidc_clients (owner_member);
`;

/** The built-in demo app, for trying Log in with AlterEgo on your own computer. */
export const DEMO = {
  client_id: 'alterego-demo',
  client_secret: 'demo-secret-for-localhost-only',
  client_name: 'AlterEgo demo app (localhost)',
  redirect_uris: ['http://localhost:3000/auth/callback'],
  post_logout_redirect_uris: ['http://localhost:3000/'],
  grant_types: ['authorization_code'],
  response_types: ['code'],
  token_endpoint_auth_method: 'client_secret_basic',
  subject_type: 'pairwise',
};

export class AppError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

export function cleanUris(value, { required, label }) {
  const list = String(value || '')
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  if (required && !list.length) throw new AppError(400, `Give at least one ${label}.`);
  if (list.length > 5) throw new AppError(400, `Up to five ${label}s.`);
  for (const u of list) {
    let url;
    try {
      url = new URL(u);
    } catch {
      throw new AppError(400, `Not a web address: ${u}`);
    }
    const local = url.hostname === 'localhost' || url.hostname === '127.0.0.1';
    if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) throw new AppError(400, `${label[0].toUpperCase() + label.slice(1)}s must start with https:// (http:// is allowed for localhost).`);
    if (url.hash) throw new AppError(400, `${label[0].toUpperCase() + label.slice(1)}s can't contain #.`);
  }
  return list;
}

export function makeApps(db) {
  const newSecret = () => randomBytes(32).toString('base64url');

  async function get(clientId) {
    const { rows } = await db.query('SELECT * FROM oidc_clients WHERE client_id = $1', [clientId]);
    return rows[0] || null;
  }

  return {
    async seedDemo() {
      await db.query(
        `INSERT INTO oidc_clients (client_id, name, metadata, created_by, status, description, secret_shown)
         VALUES ($1, $2, $3, 'system', 'approved', 'Built-in demo app. Only redirects to localhost.', true)
         ON CONFLICT (client_id) DO UPDATE SET metadata = EXCLUDED.metadata, name = EXCLUDED.name, status = 'approved', disabled = false`,
        [DEMO.client_id, DEMO.client_name, DEMO],
      );
    },

    /** A member asks for a new app; it waits for the Office. */
    async request({ memberId, actor, name, description, redirectUris, postLogoutUris }) {
      const { rows: mine } = await db.query(`SELECT count(*)::int AS n FROM oidc_clients WHERE owner_member = $1 AND status IN ('pending', 'approved') AND NOT disabled`, [memberId]);
      if (mine[0].n >= 10) throw new AppError(400, 'You already have 10 apps. Withdraw one first.');
      const n = String(name || '').trim().slice(0, 60);
      if (n.length < 2) throw new AppError(400, 'Give the app a name.');
      const redirects = cleanUris(redirectUris, { required: true, label: 'return address' });
      if (new Set(redirects.map((u) => new URL(u).host)).size > 1) throw new AppError(400, 'All return addresses must be on the same site. Register one app per site.');
      const logout = cleanUris(postLogoutUris, { required: false, label: 'after-log-out address' });
      const clientId = 'ae_' + randomBytes(9).toString('base64url');
      const metadata = {
        client_id: clientId,
        client_secret: newSecret(),
        client_name: n,
        redirect_uris: redirects,
        post_logout_redirect_uris: logout,
        grant_types: ['authorization_code'],
        response_types: ['code'],
        token_endpoint_auth_method: 'client_secret_basic',
        subject_type: 'pairwise',
      };
      await db.query(
        `INSERT INTO oidc_clients (client_id, name, metadata, created_by, status, owner_member, description, secret_shown)
         VALUES ($1, $2, $3, $4, 'pending', $5, $6, false)`,
        [clientId, n, metadata, actor, memberId, String(description || '').trim().slice(0, 300) || null],
      );
      return clientId;
    },

    async listMine(memberId) {
      const { rows } = await db.query(`SELECT * FROM oidc_clients WHERE owner_member = $1 AND status <> 'withdrawn' ORDER BY created_at DESC`, [memberId]);
      return rows;
    },

    async listAll() {
      const { rows } = await db.query(`SELECT * FROM oidc_clients WHERE status <> 'withdrawn' ORDER BY (status = 'pending') DESC, created_at DESC`);
      return rows;
    },

    async review(clientId, approve, actor, note) {
      const { rowCount } = await db.query(
        `UPDATE oidc_clients SET status = $2, reviewed_by = $3, reviewed_at = now(), review_note = $4 WHERE client_id = $1 AND status = 'pending'`,
        [clientId, approve ? 'approved' : 'rejected', actor, note ? String(note).slice(0, 300) : null],
      );
      if (!rowCount) throw new AppError(409, 'That app is not waiting for review.');
    },

    /** Show the secret to its developer, once. */
    async revealSecret(clientId, memberId) {
      const { rows } = await db.query(
        `UPDATE oidc_clients SET secret_shown = true WHERE client_id = $1 AND owner_member = $2 AND status = 'approved' AND NOT disabled AND NOT secret_shown
         RETURNING metadata->>'client_secret' AS secret`,
        [clientId, memberId],
      );
      if (!rows[0]) throw new AppError(409, 'The secret has already been shown. Make a new one if you lost it.');
      return rows[0].secret;
    },

    /** A new secret; the old one stops working at once. */
    async rotateSecret(clientId, memberId) {
      const app = await get(clientId);
      if (!app || app.owner_member !== memberId || app.status !== 'approved' || app.disabled) throw new AppError(404, 'No such app.');
      const secret = newSecret();
      await db.query(
        `UPDATE oidc_clients SET metadata = jsonb_set(metadata, '{client_secret}', to_jsonb($2::text)), secret_shown = true WHERE client_id = $1`,
        [clientId, secret],
      );
      await db.query(`DELETE FROM oidc_payloads WHERE payload->>'clientId' = $1 AND type IN ('AccessToken', 'AuthorizationCode', 'RefreshToken')`, [clientId]);
      return secret;
    },

    async withdraw(clientId, memberId) {
      const { rowCount } = await db.query(`UPDATE oidc_clients SET status = 'withdrawn', disabled = true WHERE client_id = $1 AND owner_member = $2`, [clientId, memberId]);
      if (!rowCount) throw new AppError(404, 'No such app.');
      await db.query(`DELETE FROM oidc_payloads WHERE payload->>'clientId' = $1`, [clientId]);
    },

    async disable(clientId) {
      if (clientId === DEMO.client_id) throw new AppError(400, 'The demo app is built in.');
      await db.query('UPDATE oidc_clients SET disabled = true WHERE client_id = $1', [clientId]);
      await db.query(`DELETE FROM oidc_payloads WHERE payload->>'clientId' = $1`, [clientId]);
    },
  };
}
