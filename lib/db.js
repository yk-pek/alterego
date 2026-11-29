import pg from 'pg';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Wallet sign-in challenges (EVM or Solana), each usable once.
CREATE TABLE IF NOT EXISTS nonces (
  nonce      TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,
  address    TEXT NOT NULL,
  message    TEXT NOT NULL,
  used       BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,
  address    TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL
);

-- A change to the register that is waiting for signatures. When every part
-- is signed the server relays it to the contract.
CREATE TABLE IF NOT EXISTS requests (
  id          TEXT PRIMARY KEY,
  kind        TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open',
  data        JSONB NOT NULL,
  created_by  TEXT NOT NULL,
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  tx_hash     TEXT,
  error       TEXT
);
CREATE INDEX IF NOT EXISTS requests_status ON requests (status, created_at DESC);

-- What the relayer sent, for the Office's log.
CREATE TABLE IF NOT EXISTS txlog (
  id         SERIAL PRIMARY KEY,
  kind       TEXT NOT NULL,
  member     INTEGER,
  tx_hash    TEXT NOT NULL,
  request_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Apps that use "Log in with AlterEgo".
CREATE TABLE IF NOT EXISTS oidc_clients (
  client_id  TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  metadata   JSONB NOT NULL,
  created_by TEXT NOT NULL,
  disabled   BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Everything else the OpenID provider keeps (codes, tokens, grants...).
CREATE TABLE IF NOT EXISTS oidc_payloads (
  id          TEXT NOT NULL,
  type        TEXT NOT NULL,
  payload     JSONB NOT NULL,
  grant_id    TEXT,
  user_code   TEXT,
  uid         TEXT,
  expires_at  TIMESTAMPTZ,
  consumed_at TIMESTAMPTZ,
  PRIMARY KEY (id, type)
);
CREATE INDEX IF NOT EXISTS oidc_payloads_grant ON oidc_payloads (grant_id);
CREATE INDEX IF NOT EXISTS oidc_payloads_uid ON oidc_payloads (uid);
CREATE INDEX IF NOT EXISTS oidc_payloads_expires ON oidc_payloads (expires_at);
`;

export function makeDb(connectionString) {
  const pool = new pg.Pool({ connectionString, max: 10 });
  return {
    pool,
    query: (text, params) => pool.query(text, params),
    async init() {
      await pool.query(SCHEMA);
    },
    async getMeta(key) {
      const { rows } = await pool.query('SELECT value FROM meta WHERE key = $1', [key]);
      return rows[0]?.value ?? null;
    },
    async setMeta(key, value) {
      await pool.query(
        'INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value',
        [key, value],
      );
    },
    /** Read a value, creating it once if missing (safe if two start at once). */
    async metaOnce(key, make) {
      const existing = await this.getMeta(key);
      if (existing !== null) return existing;
      await pool.query('INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT (key) DO NOTHING', [key, make()]);
      return this.getMeta(key);
    },
    end: () => pool.end(),
  };
}
