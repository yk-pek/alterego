// Applications to join the register. Anyone with an EVM wallet can apply;
// people with access to the Identity Office vouch for them and approve.
// Approving opens an ordinary admission request (no inviter): the Office
// signs the admission and the applicant signs their acceptance.
import { randomBytes } from 'node:crypto';

export const SCHEMA = `
CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  address TEXT NOT NULL,
  name TEXT NOT NULL,
  about TEXT NOT NULL,
  work TEXT,
  contact TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  vouches JSONB NOT NULL DEFAULT '[]',
  notes JSONB NOT NULL DEFAULT '[]',
  standing INTEGER,
  request_id TEXT,
  member INTEGER,
  decided_by TEXT,
  decided_at TIMESTAMPTZ,
  decision_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS applications_address ON applications (address, created_at DESC);
CREATE INDEX IF NOT EXISTS applications_status ON applications (status, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS applications_one_open ON applications (address) WHERE status IN ('pending', 'approved');
`;

// pending → approved (admission request open) → admitted
//         → declined | withdrawn
export const OPEN = ['pending', 'approved'];

export class ApplicationError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

const clean = (v, max, { required = false, label = 'This field' } = {}) => {
  const s = String(v ?? '')
    .replace(/\r\n/g, '\n')
    .replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, '')
    .trim();
  if (required && !s) throw new ApplicationError(400, `${label} is needed.`);
  if (s.length > max) throw new ApplicationError(400, `${label} is too long (up to ${max} characters).`);
  return s;
};

/** Who is acting, as stored on vouches and notes: their member number if they have one. */
export const voucherOf = (user) => ({ key: user.member ? `member:${user.member.id}` : user.address, member: user.member?.id ?? null, address: user.address ?? null });

export function makeApplications({ db, requests }) {
  async function load(id) {
    const { rows } = await db.query('SELECT * FROM applications WHERE id = $1', [id]);
    return rows[0] ? sync(rows[0]) : null;
  }

  /** Bring an approved application up to date with its admission request. */
  async function sync(a) {
    if (a.status !== 'approved' || !a.request_id) return a;
    const r = await requests.load(a.request_id);
    if (!r) return a;
    const expired = r.status === 'open' && BigInt(r.data.deadline) < BigInt(Math.floor(Date.now() / 1000));
    if (r.status === 'done') {
      const { rows } = await db.query(
        `UPDATE applications SET status = 'admitted', member = $2, updated_at = now() WHERE id = $1 AND status = 'approved' RETURNING *`,
        [a.id, r.data.result?.member ?? null],
      );
      return rows[0] || a;
    }
    if (expired || r.status === 'cancelled' || r.status === 'failed') {
      // The admission didn't go through: back to the Office to approve again.
      const why = expired ? 'expired before it was fully signed' : r.status === 'cancelled' ? 'was cancelled' : `failed (${r.error || 'see the request'})`;
      const { rows } = await db.query(
        `UPDATE applications SET status = 'pending', request_id = NULL, standing = NULL, updated_at = now(),
           notes = notes || $2::jsonb WHERE id = $1 AND status = 'approved' RETURNING *`,
        [a.id, JSON.stringify([{ by: 'system', at: new Date().toISOString(), text: `The admission request ${why}. Approve again to start a new one.` }])],
      );
      return rows[0] || a;
    }
    return a;
  }

  /** The newest application from this wallet, if any. */
  async function latestFor(address) {
    const { rows } = await db.query('SELECT * FROM applications WHERE address = $1 ORDER BY created_at DESC LIMIT 1', [address]);
    return rows[0] ? sync(rows[0]) : null;
  }

  async function submit(address, fields) {
    const name = clean(fields.name, 80, { required: true, label: 'Your name' });
    const about = clean(fields.about, 1500, { required: true, label: 'Why you want to join' });
    const work = clean(fields.work, 1000, { label: 'What you build or bring' });
    const contact = clean(fields.contact, 200, { required: true, label: 'A way to reach you' });
    const id = randomBytes(9).toString('base64url');
    try {
      await db.query('INSERT INTO applications (id, address, name, about, work, contact) VALUES ($1, $2, $3, $4, $5, $6)', [id, address, name, about, work || null, contact]);
    } catch (err) {
      if (err.code === '23505') throw new ApplicationError(409, 'You already have an application in progress.');
      throw err;
    }
    return load(id);
  }

  async function update(address, fields) {
    const a = await latestFor(address);
    if (!a || a.status !== 'pending') throw new ApplicationError(409, 'There is no application waiting for review to change.');
    const name = clean(fields.name, 80, { required: true, label: 'Your name' });
    const about = clean(fields.about, 1500, { required: true, label: 'Why you want to join' });
    const work = clean(fields.work, 1000, { label: 'What you build or bring' });
    const contact = clean(fields.contact, 200, { required: true, label: 'A way to reach you' });
    await db.query(`UPDATE applications SET name = $2, about = $3, work = $4, contact = $5, updated_at = now() WHERE id = $1 AND status = 'pending'`, [a.id, name, about, work || null, contact]);
    return load(a.id);
  }

  async function withdraw(address) {
    const { rows } = await db.query(
      `UPDATE applications SET status = 'withdrawn', updated_at = now() WHERE address = $1 AND status = 'pending' RETURNING id`,
      [address],
    );
    if (!rows[0]) throw new ApplicationError(409, 'Only an application still waiting for review can be withdrawn.');
  }

  async function list(statuses) {
    const { rows } = await db.query('SELECT * FROM applications WHERE status = ANY($1) ORDER BY created_at ASC LIMIT 200', [statuses]);
    const out = [];
    for (const a of rows) out.push(await sync(a));
    return out.filter((a) => statuses.includes(a.status));
  }

  async function recent(limit = 20) {
    const { rows } = await db.query(`SELECT * FROM applications WHERE status IN ('admitted', 'declined', 'withdrawn') ORDER BY updated_at DESC LIMIT $1`, [limit]);
    return rows;
  }

  async function vouch(id, user, note) {
    const a = await load(id);
    if (!a || a.status !== 'pending') throw new ApplicationError(409, 'This application is not waiting for review.');
    const v = voucherOf(user);
    if (a.vouches.some((x) => x.key === v.key)) throw new ApplicationError(409, 'You have already vouched for this person.');
    const entry = { ...v, at: new Date().toISOString(), note: clean(note, 300, { label: 'The note' }) || null };
    await db.query(`UPDATE applications SET vouches = vouches || $2::jsonb, updated_at = now() WHERE id = $1 AND status = 'pending'`, [id, JSON.stringify([entry])]);
    return load(id);
  }

  async function unvouch(id, user) {
    const v = voucherOf(user);
    const a = await load(id);
    if (!a || a.status !== 'pending') throw new ApplicationError(409, 'This application is not waiting for review.');
    const left = a.vouches.filter((x) => x.key !== v.key);
    await db.query(`UPDATE applications SET vouches = $2::jsonb, updated_at = now() WHERE id = $1`, [id, JSON.stringify(left)]);
  }

  async function note(id, user, text) {
    const t = clean(text, 1000, { required: true, label: 'The note' });
    const entry = { ...voucherOf(user), by: voucherOf(user).key, at: new Date().toISOString(), text: t };
    const { rows } = await db.query(`UPDATE applications SET notes = notes || $2::jsonb, updated_at = now() WHERE id = $1 RETURNING id`, [id, JSON.stringify([entry])]);
    if (!rows[0]) throw new ApplicationError(404, 'No such application.');
  }

  /**
   * Approve: the approver's vouch counts, and the application needs `needed`
   * vouches in all. Opens the admission request and links it.
   */
  async function approve(id, user, { standing, needed, isMember }) {
    let a = await load(id);
    if (!a || a.status !== 'pending') throw new ApplicationError(409, 'This application is not waiting for review.');
    if (await isMember(a.address)) throw new ApplicationError(409, 'That wallet is already in the register.');
    const v = voucherOf(user);
    if (!a.vouches.some((x) => x.key === v.key)) a = await vouch(id, user, null);
    if (a.vouches.length < needed) {
      throw new ApplicationError(409, `This needs ${needed} vouches from the Office before it can be approved; it has ${a.vouches.length}. Your vouch is recorded.`);
    }
    const r = await requests.create('admit', { inviter: 0, invitee: a.address, standing }, user.actor);
    const { rows } = await db.query(
      `UPDATE applications SET status = 'approved', standing = $2, request_id = $3, decided_by = $4, decided_at = now(), updated_at = now()
       WHERE id = $1 AND status = 'pending' RETURNING *`,
      [id, standing, r.id, v.key],
    );
    if (!rows[0]) {
      await requests.cancel(r.id);
      throw new ApplicationError(409, 'Someone else decided on this application just now.');
    }
    return { application: rows[0], request: r };
  }

  async function decline(id, user, message) {
    const text = clean(message, 600, { label: 'The message' });
    const { rows } = await db.query(
      `UPDATE applications SET status = 'declined', decision_note = $2, decided_by = $3, decided_at = now(), updated_at = now()
       WHERE id = $1 AND status = 'pending' RETURNING id`,
      [id, text || null, voucherOf(user).key],
    );
    if (!rows[0]) throw new ApplicationError(409, 'This application is not waiting for review.');
  }

  /** Personal details of closed applications aren't kept for long. */
  async function tidy() {
    await db.query(
      `DELETE FROM applications WHERE status IN ('declined', 'withdrawn') AND updated_at < now() - interval '90 days'`,
    );
    await db.query(
      `UPDATE applications SET about = '', work = NULL, contact = '', notes = '[]' WHERE status = 'admitted' AND updated_at < now() - interval '90 days' AND contact <> ''`,
    );
  }

  return { load, latestFor, submit, update, withdraw, list, recent, vouch, unvouch, note, approve, decline, tidy };
}
