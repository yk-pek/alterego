// Ways to sign in to AlterEgo without a wallet: passkeys (the default) and a
// username + password with an authenticator-app code. These only open an
// AlterEgo session; every change to the register still needs a wallet
// signature, which the contract checks.
import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import {
  generateRegistrationOptions,
  verifyRegistrationResponse,
  generateAuthenticationOptions,
  verifyAuthenticationResponse,
} from '@simplewebauthn/server';

const scrypt = promisify(scryptCb);

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS passkeys (
  id           TEXT PRIMARY KEY,
  member_id    INTEGER NOT NULL,
  public_key   BYTEA NOT NULL,
  counter      BIGINT NOT NULL DEFAULT 0,
  transports   TEXT[],
  name         TEXT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_used_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS passkeys_member ON passkeys (member_id);

CREATE TABLE IF NOT EXISTS passwords (
  member_id      INTEGER PRIMARY KEY,
  username       TEXT NOT NULL UNIQUE,
  hash           TEXT NOT NULL,
  totp_secret    TEXT NOT NULL,
  enabled        BOOLEAN NOT NULL DEFAULT false,
  totp_last_step BIGINT NOT NULL DEFAULT 0,
  failures       INTEGER NOT NULL DEFAULT 0,
  locked_until   TIMESTAMPTZ,
  created_at     TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at     TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS challenges (
  id         TEXT PRIMARY KEY,
  kind       TEXT NOT NULL,
  member_id  INTEGER,
  challenge  TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE sessions ALTER COLUMN address DROP NOT NULL;
ALTER TABLE sessions ADD COLUMN IF NOT EXISTS member_id INTEGER;
`;

export class CredentialError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

// ---------- passwords ----------

const SCRYPT = { N: 1 << 15, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };

export async function hashPassword(password) {
  const salt = randomBytes(16);
  const key = await scrypt(password.normalize('NFKC'), salt, 32, SCRYPT);
  return `scrypt$${SCRYPT.N}$${SCRYPT.r}$${SCRYPT.p}$${salt.toString('base64')}$${key.toString('base64')}`;
}

export async function checkPassword(password, stored) {
  const [alg, N, r, p, saltB64, keyB64] = String(stored).split('$');
  if (alg !== 'scrypt') return false;
  const expected = Buffer.from(keyB64, 'base64');
  const key = await scrypt(password.normalize('NFKC'), Buffer.from(saltB64, 'base64'), expected.length, { N: Number(N), r: Number(r), p: Number(p), maxmem: 64 * 1024 * 1024 });
  return timingSafeEqual(key, expected);
}

// A fixed hash to compare against when the username doesn't exist, so a
// wrong username takes as long as a wrong password.
let dummyHash = null;
async function dummy() {
  if (!dummyHash) dummyHash = await hashPassword(randomBytes(12).toString('hex'));
  return dummyHash;
}

export function checkUsername(u) {
  const name = String(u || '').trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9._-]{2,23}$/.test(name)) throw new CredentialError(400, 'Usernames are 3 to 24 letters, numbers, dots, dashes or underscores, starting with a letter or number.');
  return name;
}

export function checkNewPassword(p, username) {
  const pw = String(p || '');
  if (pw.length < 12) throw new CredentialError(400, 'Use at least 12 characters. A few unrelated words works well.');
  if (pw.length > 200) throw new CredentialError(400, 'That password is too long.');
  if (pw.toLowerCase().includes(username)) throw new CredentialError(400, "Your password can't contain your username.");
  if (/^(.)\1+$/.test(pw) || /^(?:0123456789|1234567890|password|qwerty)/i.test(pw)) throw new CredentialError(400, 'That password is too easy to guess.');
  return pw;
}

// ---------- authenticator codes (TOTP, RFC 6238) ----------

const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

export function base32(buf) {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += B32[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += B32[(value << (5 - bits)) & 31];
  return out;
}

function unbase32(s) {
  const clean = s.replace(/=+$/, '').toUpperCase();
  let bits = 0;
  let value = 0;
  const out = [];
  for (const c of clean) {
    const i = B32.indexOf(c);
    if (i < 0) continue;
    value = (value << 5) | i;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

export function totpAt(secretB32, step) {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', unbase32(secretB32)).update(msg).digest();
  const o = h[h.length - 1] & 15;
  const n = ((h[o] & 0x7f) << 24) | (h[o + 1] << 16) | (h[o + 2] << 8) | h[o + 3];
  return String(n % 1_000_000).padStart(6, '0');
}

export const currentStep = (now = Date.now()) => Math.floor(now / 1000 / 30);

/** The step the code matches (allowing one step either side), or 0. */
export function matchTotp(secretB32, code, now = Date.now()) {
  const c = String(code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(c)) return 0;
  const s = currentStep(now);
  for (const step of [s, s - 1, s + 1]) {
    const expected = totpAt(secretB32, step);
    if (timingSafeEqual(Buffer.from(expected), Buffer.from(c))) return step;
  }
  return 0;
}

// ---------- the store ----------

export function makeCredentials({ db, rpID, rpName, origin }) {
  async function newChallenge(kind, memberId, challenge) {
    const id = randomBytes(12).toString('base64url');
    await db.query('INSERT INTO challenges (id, kind, member_id, challenge) VALUES ($1, $2, $3, $4)', [id, kind, memberId ?? null, challenge]);
    return id;
  }
  async function takeChallenge(id, kind) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{10,40}$/.test(id)) return null;
    const { rows } = await db.query(
      `DELETE FROM challenges WHERE id = $1 AND kind = $2 AND created_at > now() - interval '5 minutes' RETURNING member_id, challenge`,
      [id, kind],
    );
    return rows[0] || null;
  }

  return {
    // ----- passkeys -----
    async passkeys(memberId) {
      const { rows } = await db.query('SELECT id, name, created_at, last_used_at FROM passkeys WHERE member_id = $1 ORDER BY created_at', [memberId]);
      return rows;
    },

    async registrationOptions(memberId) {
      const existing = await db.query('SELECT id, transports FROM passkeys WHERE member_id = $1', [memberId]);
      if (existing.rows.length >= 10) throw new CredentialError(400, 'You already have 10 passkeys. Remove one first.');
      const options = await generateRegistrationOptions({
        rpName,
        rpID,
        userName: `AlterEgo No. ${String(memberId).padStart(4, '0')}`,
        userDisplayName: `AlterEgo No. ${String(memberId).padStart(4, '0')}`,
        userID: new TextEncoder().encode(`alterego-member-${memberId}`),
        attestationType: 'none',
        excludeCredentials: existing.rows.map((r) => ({ id: r.id, transports: r.transports || undefined })),
        authenticatorSelection: { residentKey: 'required', userVerification: 'preferred' },
      });
      const challengeId = await newChallenge('reg', memberId, options.challenge);
      return { challengeId, options };
    },

    async register(memberId, challengeId, response, name) {
      const ch = await takeChallenge(challengeId, 'reg');
      if (!ch || ch.member_id !== memberId) throw new CredentialError(400, 'That took too long. Try again.');
      let v;
      try {
        v = await verifyRegistrationResponse({ response, expectedChallenge: ch.challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: false });
      } catch (err) {
        throw new CredentialError(400, 'The passkey could not be checked. Try again.');
      }
      if (!v.verified || !v.registrationInfo) throw new CredentialError(400, 'The passkey could not be checked. Try again.');
      const cred = v.registrationInfo.credential;
      const label = String(name || '').trim().slice(0, 40) || 'Passkey';
      await db.query(
        'INSERT INTO passkeys (id, member_id, public_key, counter, transports, name) VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (id) DO NOTHING',
        [cred.id, memberId, Buffer.from(cred.publicKey), cred.counter, cred.transports || null, label],
      );
    },

    async removePasskey(memberId, id) {
      const { rowCount } = await db.query('DELETE FROM passkeys WHERE id = $1 AND member_id = $2', [id, memberId]);
      if (!rowCount) throw new CredentialError(404, 'No such passkey.');
    },

    async authenticationOptions() {
      const options = await generateAuthenticationOptions({ rpID, userVerification: 'preferred', allowCredentials: [] });
      const challengeId = await newChallenge('auth', null, options.challenge);
      return { challengeId, options };
    },

    /** Returns the member number the passkey belongs to. */
    async authenticate(challengeId, response) {
      const ch = await takeChallenge(challengeId, 'auth');
      if (!ch) throw new CredentialError(400, 'That took too long. Try again.');
      const { rows } = await db.query('SELECT * FROM passkeys WHERE id = $1', [String(response?.id || '')]);
      const pk = rows[0];
      if (!pk) throw new CredentialError(401, "That passkey isn't registered with AlterEgo. Sign in with your wallet and add it from your card.");
      let v;
      try {
        v = await verifyAuthenticationResponse({
          response,
          expectedChallenge: ch.challenge,
          expectedOrigin: origin,
          expectedRPID: rpID,
          requireUserVerification: false,
          credential: { id: pk.id, publicKey: new Uint8Array(pk.public_key), counter: Number(pk.counter), transports: pk.transports || undefined },
        });
      } catch {
        throw new CredentialError(401, 'The passkey could not be checked.');
      }
      if (!v.verified) throw new CredentialError(401, 'The passkey could not be checked.');
      await db.query('UPDATE passkeys SET counter = $2, last_used_at = now() WHERE id = $1', [pk.id, v.authenticationInfo.newCounter]);
      return pk.member_id;
    },

    // ----- passwords -----
    async password(memberId) {
      const { rows } = await db.query('SELECT username, enabled, created_at, updated_at FROM passwords WHERE member_id = $1', [memberId]);
      return rows[0] || null;
    },

    /** Step 1: choose a username and password. Returns the authenticator secret. */
    async startPassword(memberId, usernameRaw, passwordRaw) {
      const username = checkUsername(usernameRaw);
      const password = checkNewPassword(passwordRaw, username);
      const taken = await db.query('SELECT member_id FROM passwords WHERE username = $1', [username]);
      if (taken.rows[0] && taken.rows[0].member_id !== memberId) throw new CredentialError(409, 'That username is taken.');
      const hash = await hashPassword(password);
      const secret = base32(randomBytes(20));
      // Until the code is confirmed, the new password is not usable; an old
      // one (if any) keeps working.
      await db.query(
        `INSERT INTO challenges (id, kind, member_id, challenge) VALUES ($1, 'pw', $2, $3)`,
        [randomBytes(12).toString('base64url'), memberId, JSON.stringify({ username, hash, secret })],
      );
      await db.query(`DELETE FROM challenges WHERE kind = 'pw' AND member_id = $1 AND created_at < (SELECT max(created_at) FROM challenges WHERE kind = 'pw' AND member_id = $1)`, [memberId]);
      return { username, secret, uri: `otpauth://totp/AlterEgo:${encodeURIComponent(username)}?secret=${secret}&issuer=AlterEgo&digits=6&period=30` };
    },

    /** Step 2: confirm with a code from the authenticator app. */
    async confirmPassword(memberId, code) {
      const { rows } = await db.query(
        `SELECT id, challenge FROM challenges WHERE kind = 'pw' AND member_id = $1 AND created_at > now() - interval '15 minutes' ORDER BY created_at DESC LIMIT 1`,
        [memberId],
      );
      if (!rows[0]) throw new CredentialError(400, 'That took too long. Start again.');
      const pending = JSON.parse(rows[0].challenge);
      const step = matchTotp(pending.secret, code);
      if (!step) throw new CredentialError(400, "That code doesn't match. Check the time on your phone and try the newest code.");
      try {
        await db.query(
          `INSERT INTO passwords (member_id, username, hash, totp_secret, enabled, totp_last_step) VALUES ($1, $2, $3, $4, true, $5)
           ON CONFLICT (member_id) DO UPDATE SET username = EXCLUDED.username, hash = EXCLUDED.hash, totp_secret = EXCLUDED.totp_secret,
             enabled = true, totp_last_step = EXCLUDED.totp_last_step, failures = 0, locked_until = NULL, updated_at = now()`,
          [memberId, pending.username, pending.hash, pending.secret, step],
        );
      } catch (err) {
        if (err.code === '23505') throw new CredentialError(409, 'That username was just taken. Start again with another.');
        throw err;
      }
      await db.query(`DELETE FROM challenges WHERE kind = 'pw' AND member_id = $1`, [memberId]);
      return pending.username;
    },

    async removePassword(memberId) {
      await db.query('DELETE FROM passwords WHERE member_id = $1', [memberId]);
    },

    /** Check a username, password and code. Returns the member number. */
    async login(usernameRaw, password, code) {
      const generic = new CredentialError(401, 'That username, password or code is wrong.');
      let username;
      try {
        username = checkUsername(usernameRaw);
      } catch {
        await checkPassword(String(password || ''), await dummy());
        throw generic;
      }
      const { rows } = await db.query('SELECT * FROM passwords WHERE username = $1 AND enabled', [username]);
      const row = rows[0];
      if (!row) {
        await checkPassword(String(password || ''), await dummy());
        throw generic;
      }
      if (row.locked_until && new Date(row.locked_until) > new Date()) {
        throw new CredentialError(429, 'Too many wrong tries. This login is paused for 15 minutes. Passkeys and wallets still work.');
      }
      if (row.locked_until) {
        // The pause is over: start counting again.
        await db.query('UPDATE passwords SET failures = 0, locked_until = NULL WHERE member_id = $1', [row.member_id]);
      }
      const okPassword = await checkPassword(String(password || ''), row.hash);
      const step = okPassword ? matchTotp(row.totp_secret, code) : 0;
      // A code already used can't be used again.
      if (!okPassword || !step || step <= Number(row.totp_last_step)) {
        await db.query(
          `UPDATE passwords SET failures = failures + 1,
             locked_until = CASE WHEN failures + 1 >= 8 THEN now() + interval '15 minutes' ELSE NULL END
           WHERE member_id = $1`,
          [row.member_id],
        );
        throw generic;
      }
      await db.query('UPDATE passwords SET failures = 0, locked_until = NULL, totp_last_step = $2 WHERE member_id = $1', [row.member_id, step]);
      return row.member_id;
    },
  };
}
