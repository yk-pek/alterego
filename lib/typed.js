// EIP-712 types for the AlterEgo registry. Shared by the server, the browser
// (sent as JSON) and the tests, so every signature matches the contract.
import { randomBytes } from 'node:crypto';

export const TYPES = {
  Invite: [
    { name: 'inviter', type: 'uint32' },
    { name: 'invitee', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
  Accept: [
    { name: 'invitee', type: 'address' },
    { name: 'inviter', type: 'uint32' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
  Admit: [
    { name: 'invitee', type: 'address' },
    { name: 'inviter', type: 'uint32' },
    { name: 'standing', type: 'uint8' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
  AddWallet: [
    { name: 'member', type: 'uint32' },
    { name: 'wallet', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
  RemoveWallet: [
    { name: 'member', type: 'uint32' },
    { name: 'wallet', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
  LinkSolana: [
    { name: 'member', type: 'uint32' },
    { name: 'solana', type: 'bytes32' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
  UnlinkSolana: [
    { name: 'member', type: 'uint32' },
    { name: 'solana', type: 'bytes32' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
  SetStanding: [
    { name: 'member', type: 'uint32' },
    { name: 'standing', type: 'uint8' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
  SetState: [
    { name: 'member', type: 'uint32' },
    { name: 'state', type: 'uint8' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
  SetLevel: [
    { name: 'member', type: 'uint32' },
    { name: 'level', type: 'uint8' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
  Recover: [
    { name: 'member', type: 'uint32' },
    { name: 'wallet', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
  SetOffice: [
    { name: 'account', type: 'address' },
    { name: 'enabled', type: 'bool' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
  TransferOwner: [
    { name: 'newOwner', type: 'address' },
    { name: 'nonce', type: 'uint256' },
    { name: 'deadline', type: 'uint256' },
  ],
};

export const EIP712_DOMAIN_TYPE = [
  { name: 'name', type: 'string' },
  { name: 'version', type: 'string' },
  { name: 'chainId', type: 'uint256' },
  { name: 'verifyingContract', type: 'address' },
];

export function domain(chainId, verifyingContract) {
  return { name: 'AlterEgo', version: '1', chainId: Number(chainId), verifyingContract };
}

export function newNonce() {
  return BigInt('0x' + randomBytes(31).toString('hex'));
}

export function deadlineIn(seconds) {
  return BigInt(Math.floor(Date.now() / 1000) + seconds);
}

/** Typed data in the shape viem's signTypedData / verifyTypedData take. */
export function typedData(chainId, contract, primaryType, message) {
  return { domain: domain(chainId, contract), types: { [primaryType]: TYPES[primaryType] }, primaryType, message };
}

/** The same typed data as JSON for eth_signTypedData_v4 in a browser wallet. */
export function typedDataJson(chainId, contract, primaryType, message) {
  const msg = {};
  for (const [k, v] of Object.entries(message)) msg[k] = typeof v === 'bigint' ? v.toString() : v;
  return {
    domain: domain(chainId, contract),
    types: { EIP712Domain: EIP712_DOMAIN_TYPE, [primaryType]: TYPES[primaryType] },
    primaryType,
    message: msg,
  };
}

/** Text a Solana wallet signs to link itself to a member. */
export function solanaLinkMessage({ chainId, contract, member, solanaAddress }) {
  return [
    'AlterEgo: link this Solana wallet to an Alternet member.',
    '',
    `Solana wallet: ${solanaAddress}`,
    `Member: #${member}`,
    `Registry: ${contract}`,
    `Chain ID: ${chainId}`,
  ].join('\n');
}

export const STANDINGS = { 1: 'Builder', 2: 'Citizen', 3: 'Founder' };
export const STATES = { 1: 'Active', 2: 'Suspended', 3: 'Revoked' };
export const LEVELS = { 1: 'Invited', 2: 'Verified' };
