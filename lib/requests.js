// Changes to the register that need one or more signatures. Each kind lists
// its parts (who signs what) and how to turn the finished set into a call to
// the contract. The server checks each signature as it arrives, and relays
// the change once every part is signed; the contract checks them all again.
import { randomBytes } from 'node:crypto';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import { getAddress, isAddress } from 'viem';
import { typedData, typedDataJson, newNonce, deadlineIn, solanaLinkMessage, STANDINGS, STATES, LEVELS } from './typed.js';
import { solanaToBytes32, RelayError } from './chain.js';

const EMPTY = { signer: '0x0000000000000000000000000000000000000000', signature: '0x' };
const DAY = 86400;

export class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
    this.expose = true;
  }
}

const n = (data, i) => BigInt(data.nonces[i]);
const dl = (data) => BigInt(data.deadline);
const sig = (data, key) => data.sigs?.[key] ?? null;

/** Each kind: parts(data) → [{ key, type, who, label, message }], call(data) → [fn, args]. */
export const KINDS = {
  admit: {
    title: (d) => (d.inviter ? `Admit ${short(d.invitee)}, invited by #${pad(d.inviter)}` : `Admit ${short(d.invitee)} (by the Office)`),
    lifetime: 14 * DAY,
    nonces: 3,
    parts: (d) => [
      ...(d.inviter
        ? [{ key: 'invite', type: 'Invite', who: { member: d.inviter }, label: `Invitation from member #${pad(d.inviter)}`, message: { inviter: d.inviter, invitee: d.invitee, nonce: n(d, 0), deadline: dl(d) } }]
        : []),
      { key: 'accept', type: 'Accept', who: { address: d.invitee }, label: `Acceptance by ${short(d.invitee)}`, message: { invitee: d.invitee, inviter: d.inviter, nonce: n(d, 1), deadline: dl(d) } },
      {
        key: 'admit',
        type: 'Admit',
        who: { office: true },
        label: d.standing ? `Approval by the Identity Office (as ${STANDINGS[d.standing] || 'standing ' + d.standing})` : 'Approval by the Identity Office',
        needsStanding: !d.standing,
        message: d.standing ? { invitee: d.invitee, inviter: d.inviter, standing: d.standing, nonce: n(d, 2), deadline: dl(d) } : null,
      },
    ],
    call: (d) => ['admit', [d.invitee, d.inviter, d.standing, [n(d, 0), n(d, 1), n(d, 2)], dl(d), sig(d, 'invite') || EMPTY, sig(d, 'accept'), sig(d, 'admit')]],
  },
  add_wallet: {
    title: (d) => `Add wallet ${short(d.wallet)} to member #${pad(d.member)}`,
    lifetime: 2 * DAY,
    nonces: 2,
    parts: (d) => [
      { key: 'existing', type: 'AddWallet', who: { member: d.member }, label: `Signed by a wallet member #${pad(d.member)} already has`, message: { member: d.member, wallet: d.wallet, nonce: n(d, 0), deadline: dl(d) } },
      { key: 'new', type: 'AddWallet', who: { address: d.wallet }, label: `Signed by the new wallet ${short(d.wallet)}`, message: { member: d.member, wallet: d.wallet, nonce: n(d, 1), deadline: dl(d) } },
    ],
    call: (d) => ['addWallet', [d.member, d.wallet, dl(d), [n(d, 0), n(d, 1)], sig(d, 'existing'), sig(d, 'new')]],
  },
  remove_wallet: {
    title: (d) => `Remove wallet ${short(d.wallet)} from member #${pad(d.member)}`,
    lifetime: DAY,
    nonces: 1,
    parts: (d) => [{ key: 'member', type: 'RemoveWallet', who: { member: d.member }, label: `Signed by a wallet of member #${pad(d.member)}`, message: { member: d.member, wallet: d.wallet, nonce: n(d, 0), deadline: dl(d) } }],
    call: (d) => ['removeWallet', [d.member, d.wallet, n(d, 0), dl(d), sig(d, 'member')]],
  },
  link_solana: {
    title: (d) => `Link Solana wallet ${shortSol(d.solana)} to member #${pad(d.member)}`,
    lifetime: DAY,
    nonces: 1,
    parts: (d) => [
      { key: 'solana', type: 'solana', who: { solana: d.solana }, label: `Signed by the Solana wallet ${shortSol(d.solana)}`, text: d.solanaText },
      { key: 'member', type: 'LinkSolana', who: { member: d.member }, label: `Signed by a wallet of member #${pad(d.member)}`, message: { member: d.member, solana: d.solana32, nonce: n(d, 0), deadline: dl(d) } },
    ],
    call: (d) => ['linkSolana', [d.member, d.solana32, d.sigs.solana.signature, n(d, 0), dl(d), sig(d, 'member')]],
  },
  unlink_solana: {
    title: (d) => `Unlink Solana wallet ${shortSol(d.solana)} from member #${pad(d.member)}`,
    lifetime: DAY,
    nonces: 1,
    parts: (d) => [{ key: 'member', type: 'UnlinkSolana', who: { memberOrOffice: d.member }, label: `Signed by member #${pad(d.member)} or the Office`, message: { member: d.member, solana: d.solana32, nonce: n(d, 0), deadline: dl(d) } }],
    call: (d) => ['unlinkSolana', [d.member, d.solana32, n(d, 0), dl(d), sig(d, 'member')]],
  },
  set_standing: officeSetter('SetStanding', 'setStanding', 'standing', STANDINGS, 'Standing'),
  set_state: officeSetter('SetState', 'setState', 'state', STATES, 'State'),
  set_level: officeSetter('SetLevel', 'setLevel', 'level', LEVELS, 'Level'),
  recover: {
    title: (d) => `Recover member #${pad(d.member)} to ${short(d.wallet)}`,
    lifetime: 7 * DAY,
    nonces: 2,
    parts: (d) => [
      { key: 'office', type: 'Recover', who: { office: true }, label: 'Approval by the Identity Office', message: { member: d.member, wallet: d.wallet, nonce: n(d, 0), deadline: dl(d) } },
      { key: 'new', type: 'Recover', who: { address: d.wallet }, label: `Signed by the new wallet ${short(d.wallet)}`, message: { member: d.member, wallet: d.wallet, nonce: n(d, 1), deadline: dl(d) } },
    ],
    call: (d) => ['recover', [d.member, d.wallet, dl(d), [n(d, 0), n(d, 1)], sig(d, 'office'), sig(d, 'new')]],
  },
  set_office: {
    title: (d) => `${d.enabled ? 'Add' : 'Remove'} ${short(d.account)} ${d.enabled ? 'to' : 'from'} the Identity Office`,
    lifetime: DAY,
    nonces: 1,
    parts: (d) => [{ key: 'owner', type: 'SetOffice', who: { owner: true }, label: 'Signed by the registry owner', message: { account: d.account, enabled: d.enabled, nonce: n(d, 0), deadline: dl(d) } }],
    call: (d) => ['setOffice', [d.account, d.enabled, n(d, 0), dl(d), sig(d, 'owner')]],
  },
  transfer_owner: {
    title: (d) => `Hand the registry to ${short(d.newOwner)}`,
    lifetime: 7 * DAY,
    nonces: 2,
    parts: (d) => [
      { key: 'owner', type: 'TransferOwner', who: { owner: true }, label: 'Signed by the current owner', message: { newOwner: d.newOwner, nonce: n(d, 0), deadline: dl(d) } },
      { key: 'new', type: 'TransferOwner', who: { address: d.newOwner }, label: `Signed by the new owner ${short(d.newOwner)}`, message: { newOwner: d.newOwner, nonce: n(d, 1), deadline: dl(d) } },
    ],
    call: (d) => ['transferOwner', [d.newOwner, dl(d), [n(d, 0), n(d, 1)], sig(d, 'owner'), sig(d, 'new')]],
  },
};

function officeSetter(type, fn, field, names, word) {
  return {
    title: (d) => `${word} of member #${pad(d.member)} → ${names[d[field]] || d[field]}`,
    lifetime: DAY,
    nonces: 1,
    parts: (d) => [{ key: 'office', type, who: { office: true }, label: 'Signed by the Identity Office', message: { member: d.member, [field]: d[field], nonce: n(d, 0), deadline: dl(d) } }],
    call: (d) => [fn, [d.member, d[field], n(d, 0), dl(d), sig(d, 'office')]],
  };
}

export const pad = (num) => String(num).padStart(4, '0');
export const short = (a) => (a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '');
export const shortSol = (a) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : '');

export function makeRequests({ db, getRegistry, chainCtx, onChange }) {
  async function load(id, client = db) {
    if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{10,40}$/.test(id)) return null;
    const { rows } = await client.query('SELECT * FROM requests WHERE id = $1', [id]);
    const r = rows[0];
    if (!r) return null;
    if (r.status === 'open' && BigInt(r.data.deadline) < BigInt(Math.floor(Date.now() / 1000))) r.status = 'expired';
    return r;
  }

  function describe(r) {
    const kind = KINDS[r.kind];
    const parts = kind.parts(r.data).map((p) => ({ ...p, signed: Boolean(r.data.sigs?.[p.key]), signer: r.data.sigs?.[p.key]?.signer || null }));
    return { id: r.id, kind: r.kind, title: kind.title(r.data), status: r.status, parts, data: r.data, txHash: r.tx_hash, error: r.error, createdAt: r.created_at, createdBy: r.created_by };
  }

  async function create(kind, fields, createdBy) {
    const k = KINDS[kind];
    if (!k) throw new RequestError(400, 'Unknown change');
    const data = { ...fields, nonces: Array.from({ length: k.nonces }, () => newNonce().toString()), deadline: deadlineIn(k.lifetime).toString(), sigs: {} };
    const id = randomBytes(12).toString('base64url');
    await db.query('INSERT INTO requests (id, kind, data, created_by) VALUES ($1, $2, $3, $4)', [id, kind, data, createdBy]);
    return load(id);
  }

  /** What a browser wallet should sign for one part. */
  async function partToSign(id, key) {
    const r = await load(id);
    if (!r) throw new RequestError(404, 'No such request');
    const part = KINDS[r.kind].parts(r.data).find((p) => p.key === key);
    if (!part) throw new RequestError(404, 'No such part');
    if (r.status !== 'open') throw new RequestError(409, 'This request is no longer open.');
    if (part.type === 'solana') return { kind: 'solana', text: part.text, who: part.who };
    if (!part.message) throw new RequestError(409, 'The Office has to choose a standing first.');
    const reg = await getRegistry();
    return { kind: 'evm', typedData: typedDataJson(chainCtx.chainId, reg.address, part.type, part.message), who: part.who };
  }

  /** Check the signer is entitled to sign this part (against the chain). */
  async function checkWho(who, signer, reg) {
    if (who.address) {
      if (getAddress(who.address) !== signer) throw new RequestError(403, `This part must be signed by ${short(who.address)}. Switch your wallet to that address.`);
      return;
    }
    if (who.office) {
      if (!(await reg.isOffice(signer))) throw new RequestError(403, 'That wallet is not in the Identity Office.');
      return;
    }
    if (who.owner) {
      if ((await reg.owner()) !== signer) throw new RequestError(403, 'That wallet is not the registry owner.');
      return;
    }
    const memberId = who.member ?? who.memberOrOffice;
    if (who.memberOrOffice && (await reg.isOffice(signer))) return;
    const m = await reg.member(memberId);
    if (!m || m.state !== 1) throw new RequestError(403, `Member #${pad(memberId)} is not active.`);
    if (!m.wallets.includes(signer)) throw new RequestError(403, `That wallet does not belong to member #${pad(memberId)}. Switch to one of its wallets.`);
  }

  async function submitSignature(id, key, { signer, signature }) {
    const reg = await getRegistry();
    const r = await load(id);
    if (!r) throw new RequestError(404, 'No such request');
    if (r.status !== 'open') throw new RequestError(409, r.status === 'expired' ? 'This request has expired. Start again.' : 'This request is no longer open.');
    const part = KINDS[r.kind].parts(r.data).find((p) => p.key === key);
    if (!part) throw new RequestError(404, 'No such part');
    if (typeof signature !== 'string' || !/^0x[0-9a-fA-F]{2,20000}$/.test(signature)) throw new RequestError(400, 'Missing signature');

    let stored;
    if (part.type === 'solana') {
      const bytes = Buffer.from(signature.slice(2), 'hex');
      const ok = bytes.length === 64 && nacl.sign.detached.verify(new TextEncoder().encode(part.text), bytes, bs58.decode(r.data.solana));
      if (!ok) throw new RequestError(400, 'The Solana signature does not match.');
      stored = { signer: r.data.solana, signature: signature.toLowerCase() };
    } else {
      if (!part.message) throw new RequestError(409, 'The Office has to choose a standing first.');
      if (typeof signer !== 'string' || !isAddress(signer)) throw new RequestError(400, 'Missing signer');
      signer = getAddress(signer);
      await checkWho(part.who, signer, reg);
      const td = typedData(chainCtx.chainId, reg.address, part.type, part.message);
      let valid = false;
      try {
        valid = await chainCtx.publicClient.verifyTypedData({ address: signer, ...td, signature });
      } catch {
        valid = false;
      }
      if (!valid) throw new RequestError(400, 'That signature does not match. Make sure your wallet is on the right network and try again.');
      stored = { signer, signature };
    }

    const { rows } = await db.query(
      `UPDATE requests SET data = jsonb_set(data, ARRAY['sigs', $2::text], $3::jsonb), updated_at = now()
       WHERE id = $1 AND status = 'open' RETURNING *`,
      [id, key, JSON.stringify(stored)],
    );
    if (!rows[0]) throw new RequestError(409, 'This request is no longer open.');
    return maybeRelay(id);
  }

  /** For admissions: the Office picks a standing before signing. */
  async function setStanding(id, standing) {
    if (!STANDINGS[standing]) throw new RequestError(400, 'Choose a standing');
    const { rows } = await db.query(
      `UPDATE requests SET data = jsonb_set(data #- '{sigs,admit}', '{standing}', $2::jsonb), updated_at = now()
       WHERE id = $1 AND kind = 'admit' AND status = 'open' RETURNING id`,
      [id, JSON.stringify(standing)],
    );
    if (!rows[0]) throw new RequestError(409, 'This request is no longer open.');
  }

  async function maybeRelay(id) {
    const r = await load(id);
    const parts = KINDS[r.kind].parts(r.data);
    if (r.status !== 'open' || !parts.every((p) => r.data.sigs?.[p.key])) return describe(r);
    // Claim it, so two signatures arriving together can't relay twice.
    const claimed = await db.query(`UPDATE requests SET status = 'relaying', updated_at = now() WHERE id = $1 AND status = 'open' RETURNING id`, [id]);
    if (!claimed.rows[0]) return describe(await load(id));
    const reg = await getRegistry();
    const [fn, args] = KINDS[r.kind].call(r.data);
    try {
      const { hash, receipt } = await reg.send(fn, args);
      let member = r.data.member ?? null;
      if (r.kind === 'admit') member = await reg.memberIdOf(r.data.invitee);
      await db.query(
        `UPDATE requests SET status = 'done', tx_hash = $2, error = NULL, updated_at = now(), data = data || $3::jsonb WHERE id = $1`,
        [id, hash, JSON.stringify({ result: { member, block: Number(receipt.blockNumber) } })],
      );
      await db.query('INSERT INTO txlog (kind, member, tx_hash, request_id) VALUES ($1, $2, $3, $4)', [r.kind, member, hash, id]);
      onChange?.();
    } catch (err) {
      const message = err instanceof RelayError ? err.message : 'The change could not be sent.';
      if (!(err instanceof RelayError) || err.cause) console.error('relay failed', id, err.cause || err);
      // A failure the signatures can't recover from closes the request;
      // a network problem leaves it open to retry.
      const fatal = /expired|already been used|did not match|does not belong|not active|already belongs|already linked|not in the Identity Office|not the registry owner|no such member|last wallet|most wallets|not valid/i.test(message);
      await db.query(`UPDATE requests SET status = $2, error = $3, updated_at = now() WHERE id = $1`, [id, fatal ? 'failed' : 'open', message]);
      throw new RequestError(fatal ? 409 : 502, message);
    }
    return describe(await load(id));
  }

  async function cancel(id) {
    await db.query(`UPDATE requests SET status = 'cancelled', updated_at = now() WHERE id = $1 AND status = 'open'`, [id]);
  }

  async function list({ statuses = ['open'], kinds = null, limit = 50 } = {}) {
    const { rows } = await db.query(
      `SELECT * FROM requests WHERE status = ANY($1) AND ($2::text[] IS NULL OR kind = ANY($2)) ORDER BY created_at DESC LIMIT $3`,
      [statuses, kinds, limit],
    );
    return rows
      .map((r) => {
        if (r.status === 'open' && BigInt(r.data.deadline) < BigInt(Math.floor(Date.now() / 1000))) r.status = 'expired';
        return r;
      })
      .filter((r) => statuses.includes(r.status))
      .map(describe);
  }

  return { create, load, describe, partToSign, submitSignature, setStanding, maybeRelay, cancel, list };
}

/** Fields for link_solana: the text the Solana wallet signs and the bytes32. */
export function solanaFields({ chainId, contract, member, solana }) {
  return { member, solana, solana32: solanaToBytes32(bs58, solana), solanaText: solanaLinkMessage({ chainId, contract, member, solanaAddress: solana }) };
}
