// Talking to the registry contract: reads, deployment and relaying signed
// changes. The relayer key only pays gas; the contract checks every signature.
import { readFileSync } from 'node:fs';
import {
  createPublicClient,
  createWalletClient,
  defineChain,
  http,
  getAddress,
  BaseError,
  ContractFunctionRevertedError,
} from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

const artifact = JSON.parse(readFileSync(new URL('../contracts/AlterEgoRegistry.json', import.meta.url), 'utf8'));
export const ABI = artifact.abi;
export const BYTECODE = artifact.bytecode;

export function makeChain({ rpcUrl, chainId, networkName = 'testnet', relayerKey }) {
  const chain = defineChain({
    id: Number(chainId),
    name: networkName,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
  const transport = http(rpcUrl, { timeout: 20_000, retryCount: 2 });
  const publicClient = createPublicClient({ chain, transport });
  const account = relayerKey ? privateKeyToAccount(relayerKey) : null;
  const walletClient = account ? createWalletClient({ chain, transport, account }) : null;
  return { chain, chainId: Number(chainId), publicClient, walletClient, relayer: account?.address ?? null };
}

export async function deployRegistry(ctx, owner) {
  if (!ctx.walletClient) throw new Error('No relayer key is set.');
  const hash = await ctx.walletClient.deployContract({ abi: ABI, bytecode: BYTECODE, args: [getAddress(owner)] });
  const receipt = await ctx.publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== 'success' || !receipt.contractAddress) throw new Error('Deployment failed: ' + hash);
  return { address: getAddress(receipt.contractAddress), hash };
}

export function registry(ctx, address) {
  const addr = getAddress(address);
  const read = (functionName, args = []) => ctx.publicClient.readContract({ address: addr, abi: ABI, functionName, args });

  async function member(id) {
    const [info, wallets, solana] = await read('getMember', [Number(id)]);
    if (!info.state) return null;
    return {
      id: Number(id),
      state: Number(info.state),
      standing: Number(info.standing),
      level: Number(info.level),
      invitedBy: Number(info.invitedBy),
      admittedAt: Number(info.admittedAt),
      updatedAt: Number(info.updatedAt),
      wallets: wallets.map((w) => getAddress(w)),
      solana: [...solana],
    };
  }

  return {
    address: addr,
    read,
    member,
    async memberCount() {
      return Number(await read('memberCount'));
    },
    async memberIdOf(wallet) {
      return Number(await read('memberOf', [getAddress(wallet)]));
    },
    async memberIdOfSolana(bytes32) {
      return Number(await read('memberOfSolana', [bytes32]));
    },
    async isOffice(wallet) {
      return Boolean(await read('isOffice', [getAddress(wallet)]));
    },
    async owner() {
      return getAddress(await read('owner'));
    },
    async nonceUsed(wallet, nonce) {
      return Boolean(await read('nonceUsed', [getAddress(wallet), BigInt(nonce)]));
    },
    async allMembers() {
      const n = await this.memberCount();
      const out = [];
      for (let i = 1; i <= n; i++) out.push(await member(i));
      return out;
    },
    /** Simulate first (so a bad signature fails with a clear reason and no
     * gas is spent), then send and wait for the receipt. */
    async send(functionName, args) {
      if (!ctx.walletClient) throw new RelayError('No relayer key is set.');
      try {
        const { request } = await ctx.publicClient.simulateContract({
          address: addr,
          abi: ABI,
          functionName,
          args,
          account: ctx.walletClient.account,
        });
        const hash = await ctx.walletClient.writeContract(request);
        const receipt = await ctx.publicClient.waitForTransactionReceipt({ hash, timeout: 120_000 });
        if (receipt.status !== 'success') throw new RelayError('The transaction failed on-chain.', hash);
        return { hash, receipt };
      } catch (err) {
        throw toRelayError(err);
      }
    },
  };
}

export class RelayError extends Error {
  constructor(message, hash) {
    super(message);
    this.hash = hash;
    this.expose = true;
  }
}

const REASONS = {
  Expired: 'The signatures have expired. Start again.',
  NonceAlreadyUsed: 'One of these signatures has already been used.',
  BadSignature: 'A signature did not match.',
  NotOffice: 'That wallet is not in the Identity Office.',
  NotOwner: 'That wallet is not the registry owner.',
  NotMemberWallet: 'That wallet does not belong to this member.',
  NotActive: 'This member is not active.',
  NoSuchMember: 'There is no such member.',
  WalletTaken: 'That wallet already belongs to a member.',
  SolanaTaken: 'That Solana wallet is already linked to a member.',
  TooMany: 'This member already has the most wallets allowed.',
  LastWallet: "A member's last wallet can't be removed.",
  BadValue: 'Something in the request was not valid.',
};

export function toRelayError(err) {
  if (err instanceof RelayError) return err;
  if (err instanceof BaseError) {
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError);
    const name = revert?.data?.errorName;
    if (name && REASONS[name]) return new RelayError(REASONS[name]);
    const insufficient = err.walk((e) => /insufficient funds/i.test(e?.message || ''));
    if (insufficient) return new RelayError('The relayer has run out of test ETH for gas. Ask the Office to top it up.');
  }
  const e = new RelayError('The chain could not be reached or refused the change. Try again in a minute.');
  e.cause = err;
  return e;
}

/** Turn a base58 Solana address into the bytes32 the contract stores. */
export function solanaToBytes32(bs58, address) {
  const bytes = bs58.decode(address);
  if (bytes.length !== 32) throw new Error('Not a Solana address');
  return '0x' + Buffer.from(bytes).toString('hex');
}

export function bytes32ToSolana(bs58, hex) {
  return bs58.encode(Buffer.from(hex.slice(2), 'hex'));
}
