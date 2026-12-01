# AlterEgo

The Alternet's official identity: a register of members on-chain, wallet sign-in, and **Log in with AlterEgo** (OpenID Connect) for apps built for citizens. It is deliberately separate from anything social (that's FrenTek).

Pre-alpha. Runs on Base Sepolia.

## How it works

- **The registry contract** (`contracts/AlterEgoRegistry.sol`) holds numbered members, each with up to 8 EVM wallets and 4 Solana wallets, a standing (builder, citizen, founder), an assurance level (invited, verified), a state (active, suspended, revoked) and who invited them. No names or documents.
- **Every change is signed** by whoever is entitled to make it, using EIP-712:
  - admission: the inviter, the invitee and the Identity Office (or just the invitee and the Office);
  - adding a wallet: an existing wallet of the member and the new wallet;
  - removing a wallet, linking or unlinking Solana: a wallet of the member;
  - standing, state, assurance level, recovery: the Office (recovery also needs the new wallet);
  - who is in the Office, and handing over ownership: the owner (plus the new owner).
  Anyone may submit a signed change. The AlterEgo server only relays it and pays the gas from a relayer key; it cannot change the register by itself.
- **Solana** signatures can't be checked on-chain, so the server checks them and the contract publishes them in the `SolanaLinked` event for anyone to re-check.
- **Nonces are unordered** (random), so several people can sign one change at different times.

## The site

- `/` sign in with an EVM or Solana wallet.
- `/me` your card, wallets, Solana, invitations.
- `/r/:id` a change waiting for signatures; share the link with whoever still has to sign.
- `/office` the Identity Office: deploy the registry, approve admissions, manage members and the Office, register apps.
- `/registry` public counts and the contract address. `/developers` how to integrate.

## Signing in to AlterEgo

- **Passkeys** (the default): face, fingerprint or device PIN, through WebAuthn. Added from the card page after signing in with a wallet.
- **Username and password** with a six-digit code from an authenticator app (TOTP). Passwords are hashed with scrypt; codes can't be reused; 8 wrong tries pause password sign-in for 15 minutes. No email is kept, so a forgotten password is reset by signing in with a passkey or wallet.
- **A wallet** (EVM or Solana), as before.

Passkeys and passwords only open an AlterEgo session (30 days). Every change to the register still needs a wallet signature, checked by the contract. Adding or removing a way to sign in needs a sign-in from the last 15 minutes.

## Log in with AlterEgo

Standard OpenID Connect at the site's root (`/.well-known/openid-configuration`). Authorization code flow with PKCE (required); PAR and DPoP supported. Subjects are pairwise per app. Scopes: `openid`, `alterego` (member, standing, level, state), `alterego.number` (member number). Only active members can log in. Apps are registered on the Office page (one host per app).

`GET /api/lookup?wallet=0x…` (or `?solana=…`) tells a gatekeeper whether a wallet belongs to an active member, without the number.

## Configuration

| Variable | |
|---|---|
| `DATABASE_URL` | Postgres |
| `PUBLIC_URL` | e.g. `https://alterego.silos.alternet.sh` (the OIDC issuer) |
| `RPC_URL`, `CHAIN_ID`, `NETWORK_NAME`, `EXPLORER_URL` | chain settings (default Base Sepolia) |
| `INITIAL_OWNER` | the wallet that may deploy the registry and becomes its owner and first Office member |
| `RELAYER_KEY` | secret: private key that pays gas. Holds only test ETH; has no powers in the contract |
| `REGISTRY_ADDRESS` | optional; otherwise the address saved when deployed from the Office page |

OIDC signing keys, cookie keys and the pairwise salt are generated on first start and kept in the `meta` table.

## Development

`.npmrc` omits dev dependencies so the server install stays small. For development:

```sh
npm install --include=dev
npm run compile            # contracts/AlterEgoRegistry.json
npm run chain              # local chain on :8545 (another terminal)
npm run test:contract
# e2e: a fresh database, the server on :3100 with CHAIN_ID=31337,
# RPC_URL=http://127.0.0.1:8545, INITIAL_OWNER=0x70997970C51812dc3A010C7d01b50e0d17dc79C8
# and RELAYER_KEY = hardhat account #0, then:
npm run test:e2e
```

## Not built yet

KYC and the sealed record; recovery by guardians; credentials beyond standing and level; civic stamps; QR verification; company IDs; the move of the checkpoint and the Library onto AlterEgo.
