// Contract tests against a local chain: `npx hardhat node` on port 8545.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import nacl from 'tweetnacl';
import bs58 from 'bs58';
import { privateKeyToAccount } from 'viem/accounts';
import { makeChain, deployRegistry, registry, solanaToBytes32 } from '../lib/chain.js';
import { typedData, newNonce, deadlineIn, solanaLinkMessage } from '../lib/typed.js';

const KEYS = [
  '0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80',
  '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d',
  '0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3faaa8f60e1c36e5',
  '0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6',
  '0x47e179ec197488593b187f80a00eb0da91f1b9d0b13f8733639f19c30a34926a',
  '0x8b3a350cf5c34c9194ca85829a2df0ec3153be0318b5e2d3348e872092edffba',
];
const [relayerKey] = KEYS;
const [, owner, alice, bob, bob2, stranger] = KEYS.map((k) => privateKeyToAccount(k));
const RPC = process.env.TEST_RPC || 'http://127.0.0.1:8545';

let ctx, reg;
const sign = (acct, type, msg) => acct.signTypedData(typedData(ctx.chainId, reg.address, type, msg));
const S = (acct, signature) => ({ signer: acct.address, signature });
const EMPTY = { signer: '0x0000000000000000000000000000000000000000', signature: '0x' };

async function admit(invitee, inviter, inviterAcct, standing = 1) {
  const deadline = deadlineIn(3600);
  const n = [newNonce(), newNonce(), newNonce()];
  const inv = inviter
    ? S(inviterAcct, await sign(inviterAcct, 'Invite', { inviter, invitee: invitee.address, nonce: n[0], deadline }))
    : EMPTY;
  const acc = S(invitee, await sign(invitee, 'Accept', { invitee: invitee.address, inviter, nonce: n[1], deadline }));
  const off = S(owner, await sign(owner, 'Admit', { invitee: invitee.address, inviter, standing, nonce: n[2], deadline }));
  return reg.send('admit', [invitee.address, inviter, standing, n, deadline, inv, acc, off]);
}

before(async () => {
  ctx = makeChain({ rpcUrl: RPC, chainId: 31337, relayerKey });
  const { address } = await deployRegistry(ctx, owner.address);
  reg = registry(ctx, address);
});

test('owner starts as the only Office member', async () => {
  assert.equal(await reg.owner(), owner.address);
  assert.equal(await reg.isOffice(owner.address), true);
  assert.equal(await reg.isOffice(alice.address), false);
  assert.equal(await reg.memberCount(), 0);
});

test('the Office admits the first member directly', async () => {
  await admit(alice, 0);
  const m = await reg.member(1);
  assert.equal(m.state, 1);
  assert.equal(m.standing, 1);
  assert.equal(m.level, 1);
  assert.equal(m.invitedBy, 0);
  assert.deepEqual(m.wallets, [alice.address]);
  assert.equal(await reg.memberIdOf(alice.address), 1);
});

test('a member invites, the invitee accepts, the Office admits', async () => {
  await admit(bob, 1, alice);
  const m = await reg.member(2);
  assert.equal(m.invitedBy, 1);
  assert.deepEqual(m.wallets, [bob.address]);
});

test('admission without the Office fails', async () => {
  const deadline = deadlineIn(3600);
  const n = [newNonce(), newNonce(), newNonce()];
  const inv = S(alice, await sign(alice, 'Invite', { inviter: 1, invitee: stranger.address, nonce: n[0], deadline }));
  const acc = S(stranger, await sign(stranger, 'Accept', { invitee: stranger.address, inviter: 1, nonce: n[1], deadline }));
  // The inviter tries to approve as if they were the Office.
  const fake = S(alice, await sign(alice, 'Admit', { invitee: stranger.address, inviter: 1, standing: 1, nonce: n[2], deadline }));
  await assert.rejects(reg.send('admit', [stranger.address, 1, 1, n, deadline, inv, acc, fake]), /not in the Identity Office/);
});

test('a non-member cannot invite', async () => {
  const deadline = deadlineIn(3600);
  const n = [newNonce(), newNonce(), newNonce()];
  const inv = S(stranger, await sign(stranger, 'Invite', { inviter: 1, invitee: bob2.address, nonce: n[0], deadline }));
  const acc = S(bob2, await sign(bob2, 'Accept', { invitee: bob2.address, inviter: 1, nonce: n[1], deadline }));
  const off = S(owner, await sign(owner, 'Admit', { invitee: bob2.address, inviter: 1, standing: 1, nonce: n[2], deadline }));
  await assert.rejects(reg.send('admit', [bob2.address, 1, 1, n, deadline, inv, acc, off]), /does not belong to this member/);
});

test('a tampered field breaks the signature', async () => {
  const deadline = deadlineIn(3600);
  const n = [newNonce(), newNonce(), newNonce()];
  const inv = S(alice, await sign(alice, 'Invite', { inviter: 1, invitee: bob2.address, nonce: n[0], deadline }));
  const acc = S(bob2, await sign(bob2, 'Accept', { invitee: bob2.address, inviter: 1, nonce: n[1], deadline }));
  const off = S(owner, await sign(owner, 'Admit', { invitee: bob2.address, inviter: 1, standing: 1, nonce: n[2], deadline }));
  // Relayer swaps in a higher standing than the Office approved.
  await assert.rejects(reg.send('admit', [bob2.address, 1, 3, n, deadline, inv, acc, off]), /signature did not match/);
});

test('a second wallet needs both wallets to sign; signatures cannot be replayed', async () => {
  const deadline = deadlineIn(3600);
  const n = [newNonce(), newNonce()];
  const msg = (nonce) => ({ member: 2, wallet: bob2.address, nonce, deadline });
  const a = S(bob, await sign(bob, 'AddWallet', msg(n[0])));
  const b = S(bob2, await sign(bob2, 'AddWallet', msg(n[1])));
  await reg.send('addWallet', [2, bob2.address, deadline, n, a, b]);
  assert.deepEqual((await reg.member(2)).wallets, [bob.address, bob2.address]);
  assert.equal(await reg.memberIdOf(bob2.address), 2);
  await assert.rejects(reg.send('addWallet', [2, bob2.address, deadline, n, a, b]), /already belongs|already been used/);
});

test('claiming a wallet without its signature fails', async () => {
  const deadline = deadlineIn(3600);
  const n = [newNonce(), newNonce()];
  const a = S(alice, await sign(alice, 'AddWallet', { member: 1, wallet: stranger.address, nonce: n[0], deadline }));
  const b = S(alice, await sign(alice, 'AddWallet', { member: 1, wallet: stranger.address, nonce: n[1], deadline }));
  await assert.rejects(reg.send('addWallet', [1, stranger.address, deadline, n, a, b]), /signature did not match/);
});

test('removing a wallet; the last one stays', async () => {
  const deadline = deadlineIn(3600);
  const n1 = newNonce();
  await reg.send('removeWallet', [2, bob.address, n1, deadline, S(bob2, await sign(bob2, 'RemoveWallet', { member: 2, wallet: bob.address, nonce: n1, deadline }))]);
  assert.deepEqual((await reg.member(2)).wallets, [bob2.address]);
  assert.equal(await reg.memberIdOf(bob.address), 0);
  const n2 = newNonce();
  await assert.rejects(
    reg.send('removeWallet', [2, bob2.address, n2, deadline, S(bob2, await sign(bob2, 'RemoveWallet', { member: 2, wallet: bob2.address, nonce: n2, deadline }))]),
    /last wallet/,
  );
});

test('linking and unlinking a Solana wallet', async () => {
  const kp = nacl.sign.keyPair();
  const solAddr = bs58.encode(kp.publicKey);
  const b32 = solanaToBytes32(bs58, solAddr);
  const text = solanaLinkMessage({ chainId: ctx.chainId, contract: reg.address, member: 1, solanaAddress: solAddr });
  const solSig = '0x' + Buffer.from(nacl.sign.detached(new TextEncoder().encode(text), kp.secretKey)).toString('hex');
  const deadline = deadlineIn(3600);
  const n = newNonce();
  const sig = S(alice, await sign(alice, 'LinkSolana', { member: 1, solana: b32, nonce: n, deadline }));
  await reg.send('linkSolana', [1, b32, solSig, n, deadline, sig]);
  assert.equal(await reg.memberIdOfSolana(b32), 1);
  assert.deepEqual((await reg.member(1)).solana, [b32]);
  // The Office can clear it.
  const n2 = newNonce();
  await reg.send('unlinkSolana', [1, b32, n2, deadline, S(owner, await sign(owner, 'UnlinkSolana', { member: 1, solana: b32, nonce: n2, deadline }))]);
  assert.equal(await reg.memberIdOfSolana(b32), 0);
});

test('Office sets standing, suspends and reinstates', async () => {
  const deadline = deadlineIn(3600);
  let n = newNonce();
  await reg.send('setStanding', [2, 2, n, deadline, S(owner, await sign(owner, 'SetStanding', { member: 2, standing: 2, nonce: n, deadline }))]);
  n = newNonce();
  await reg.send('setState', [2, 2, n, deadline, S(owner, await sign(owner, 'SetState', { member: 2, state: 2, nonce: n, deadline }))]);
  let m = await reg.member(2);
  assert.equal(m.standing, 2);
  assert.equal(m.state, 2);
  // A suspended member can't change wallets.
  const n3 = [newNonce(), newNonce()];
  const a = S(bob2, await sign(bob2, 'AddWallet', { member: 2, wallet: bob.address, nonce: n3[0], deadline }));
  const b = S(bob, await sign(bob, 'AddWallet', { member: 2, wallet: bob.address, nonce: n3[1], deadline }));
  await assert.rejects(reg.send('addWallet', [2, bob.address, deadline, n3, a, b]), /not active/);
  n = newNonce();
  await reg.send('setState', [2, 1, n, deadline, S(owner, await sign(owner, 'SetState', { member: 2, state: 1, nonce: n, deadline }))]);
  m = await reg.member(2);
  assert.equal(m.state, 1);
});

test('a member cannot act as the Office', async () => {
  const deadline = deadlineIn(3600);
  const n = newNonce();
  await assert.rejects(
    reg.send('setStanding', [1, 3, n, deadline, S(alice, await sign(alice, 'SetStanding', { member: 1, standing: 3, nonce: n, deadline }))]),
    /not in the Identity Office/,
  );
});

test('recovery replaces all wallets with the new one', async () => {
  const deadline = deadlineIn(3600);
  const n = [newNonce(), newNonce()];
  const msg = (nonce) => ({ member: 2, wallet: bob.address, nonce, deadline });
  await reg.send('recover', [2, bob.address, deadline, n, S(owner, await sign(owner, 'Recover', msg(n[0]))), S(bob, await sign(bob, 'Recover', msg(n[1])))]);
  assert.deepEqual((await reg.member(2)).wallets, [bob.address]);
  assert.equal(await reg.memberIdOf(bob2.address), 0);
});

test('owner adds an Office member and hands over ownership', async () => {
  const deadline = deadlineIn(3600);
  let n = newNonce();
  await reg.send('setOffice', [alice.address, true, n, deadline, S(owner, await sign(owner, 'SetOffice', { account: alice.address, enabled: true, nonce: n, deadline }))]);
  assert.equal(await reg.isOffice(alice.address), true);
  n = newNonce();
  await assert.rejects(
    reg.send('setOffice', [stranger.address, true, n, deadline, S(alice, await sign(alice, 'SetOffice', { account: stranger.address, enabled: true, nonce: n, deadline }))]),
    /not the registry owner/,
  );
  const n2 = [newNonce(), newNonce()];
  const msg = (nonce) => ({ newOwner: alice.address, nonce, deadline });
  await reg.send('transferOwner', [alice.address, deadline, n2, S(owner, await sign(owner, 'TransferOwner', msg(n2[0]))), S(alice, await sign(alice, 'TransferOwner', msg(n2[1])))]);
  assert.equal(await reg.owner(), alice.address);
});

test('expired signatures are refused', async () => {
  const deadline = BigInt(Math.floor(Date.now() / 1000) - 10);
  const n = newNonce();
  await assert.rejects(
    reg.send('setLevel', [1, 2, n, deadline, S(alice, await sign(alice, 'SetLevel', { member: 1, level: 2, nonce: n, deadline }))]),
    /expired/,
  );
});
