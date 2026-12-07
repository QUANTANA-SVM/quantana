# Solana ↔ Quantana Bridge

The public [Bridge](https://quantana.technology/bridge) settles between Solana Mainnet and Quantana Mainnet via backend custody. Both directions use a fixed 1:1 exchange rate. Order admission depends on available reserves. Local scripts can exercise backend custody, contract escrow, and a burn-and-mint mock relay. [Live route status](https://quantana.technology/api/bridge)

| Mode | Custody and settlement | Entry point |
| --- | --- | --- |
| Backend custody | Backend controls both reserves. A journal records signed transactions for recovery. | [Mainnet route](#mainnet-route) · [Local setup](#local-setup) |
| Contract escrow | Programs control PDA reserves. A trusted relayer authorizes delivery after source finality. | `quantana/demos/native-bridge.sh` |
| Burn-and-mint mock | Burns and mints fixture tokens on two isolated Quantana ledgers. A PDA receipt prevents duplicate minting. | [End-to-end demo](README.md#end-to-end-demo) |

## Backend custody

The local demo exchanges a fixed-supply, six-decimal Token-2022 fixture on Solana localnet for native QUANTANA at 1:1. Both RPCs are loopback-only from the backend's perspective. The service verifies the actual genesis of each ledger and binds the journal to the route and reserve accounts. The fixture has mint and freeze authorities disabled and an empty extension payload.

- **Solana → Quantana.** A browser Falcon proof binds the route, genesis hashes, mint, reserves, user, amount, and nonce. The backend locks the Solana tokens from the demo wallet or collects them from a generated deposit address. After Solana finality it pays native QUANTANA from its reserve with a Falcon signature.
- **Quantana → Solana.** The browser signs a native transfer to the reserve and includes the order ID in a Memo instruction. The backend checks the recipient, amount, memo, and authorization through signature-checked simulation. It releases the Solana tokens after Quantana finality. In deposit-address mode, the Falcon proof also binds the destination Solana wallet.

Route capacity caps outstanding issuance and pending deposits. The local default is 2 QUANTANA. Set `capacityAtoms` in the custody configuration as a decimal string in six-decimal route units, up to `"1000000000000000"` for one billion QUANTANA. The service checks available reserve balances, pending orders, and the next payout's Quantana network fee when admitting new orders. Reverse capacity depends on completed inbound orders and uncommitted tokens in the Solana vault. Quantana wire transfers use nine-decimal native atoms.

The service records signed transaction bytes, blockhash validity information, and IDs in SQLite before broadcast. A retry or restart checks the original signatures and can re-send the same signed bytes. Requests with the same order ID return the existing receipt. Expired or ambiguous signed transfers can move to manual review with the reserve held. Both reserve accounts remain under operator control.

### Local setup

Run the [web application](WEB.md#run-locally) against a deployed local Launchpad. The Quantana ledger must include Memo. For a fresh three-validator bridge cluster, append the following to `three-validators.sh init` before deployment.

```sh
quantana/local/three-validators.sh init --bpf-program \
  MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr \
  program-binaries/src/programs/spl_memo-3.0.0.so
```

In a fresh test custody state directory, create test-only `solana-operator-keypair.json`, `solana-user-keypair.json`, and `mint-keypair.json` with Solana CLI. Create `qta-operator.json` and `qta-test-user.json` with `quantana new-wallet` so the test clients use Falcon on Quantana. Fund the operator reserve on Quantana with more than 2 QUANTANA plus network fees. Fund the test user separately for the verification script. Start a distinct Solana Test Validator with the Solana operator's public address as `--mint`, a separate ledger directory, and RPC on `127.0.0.1:38999`.

```sh
state="$PWD/quantana-state/custody-bridge"
npm ci --prefix quantana/ts
npm run web:build --prefix quantana/ts

node quantana/ts/prepare-custody-bridge.mjs "$state" \
  http://127.0.0.1:38999 http://127.0.0.1:28899

QTA_CUSTODY_BRIDGE_DIR="$state" npm run web:start --prefix quantana/ts
```

From another terminal, pass the state directory, Launchpad config, web origin, and any Quantana peer RPC endpoints to the verification script.

```sh
node quantana/ts/verify-custody-bridge.mjs \
  quantana-state/custody-bridge quantana-state/launchpad/config.json \
  http://127.0.0.1:4173 http://127.0.0.1:28901 http://127.0.0.1:28903
```

### Per-order deposit addresses

Enable the following fields in the test route's `config.json`. `addressDeposits` enables separate addresses and a user-selected return wallet. `solanaFeePayer` is optional and applies to backend-built Solana transactions.

```json
{
  "addressDeposits": {
    "feeAtoms": "10000",
    "feeWallet": "SOLANA_PUBLIC_FEE_RECIPIENT"
  },
  "solanaFeePayer": "SOLANA_PUBLIC_FEE_PAYER"
}
```

The illustrative fee is 0.01 of the Solana fixture token. Omit `feeWallet` when `feeAtoms` is zero. At first setup, create a 32-byte derivation seed in the same private state directory. Keep the seed with a consistent backup of the order database.

```sh
(
  umask 077
  set -C
  openssl rand 32 > "$state/solana-deposit-seed"
)
```

The backend derives a distinct Solana signer per order from its seed and the order ID. It returns the wallet address, token-account address, exact gross amount, and expiry. A new order has 15 minutes for the backend to observe its exact finalized balance. The backend checks pending addresses in batches on a five-second schedule and continues settlement after that window for accepted deposits. It sends the principal to its reserve and the optional token fee to `feeWallet` in the same transaction. An excess amount moves to review. Late or incomplete deposits require operator reconciliation. Automatic refunds are outside the current flow.

The deposit signer authorizes the SPL collection. The reserve operator authorizes SPL payouts. The configured fee payer pays SOL network charges and any account creation costs for those backend transactions. The user's external funding transfer uses their own Solana wallet. A generated deposit wallet can keep a zero SOL balance.

For a separate payer, provision a test signer as `solana-fee-payer-keypair.json` in the custody directory and fund its SOL balance. The service checks that the signer matches the public address in `solanaFeePayer`. The same wallet may receive the token fee if its public address is also set as `feeWallet`. Keep all key files outside version control.

## Contract escrow demo

Prerequisites are a running [three-validator cluster](README.md#three-validators), a built Quantana CLI, Solana CLI, and `cargo-build-sbf`. On macOS, the script runs the installed Solana Test Validator with its loopback shim. The Linux path uses a Docker image on x86-64 hosts with AVX.

```sh
quantana/demos/native-bridge.sh deploy
quantana/demos/native-bridge.sh verify
quantana/demos/native-bridge.sh status
```

The fixture uses Solana RPC at `http://127.0.0.1:38999` and Quantana RPC at `http://127.0.0.1:28899`. It writes state and `verification.json` to `quantana-state/native-bridge`. A repeated deploy checks genesis and reuses deployed programs. Start a repeat verification with zero route obligations or finish the pending delivery.

Manual operations take six-decimal route atoms and a destination address. `1250000` corresponds to 1.25 units on either side of the route. Wait for finalized source state and use the returned `record` in the relay command.

```sh
node quantana/ts/native-bridge.mjs lock-spl 1250000 QUANTANA_WALLET
node quantana/ts/native-bridge.mjs relay solana SOLANA_RECORD
node quantana/ts/native-bridge.mjs lock-qta 1250000 SOLANA_WALLET
node quantana/ts/native-bridge.mjs relay quantana QUANTANA_RECORD
```

The fixture uses a prefunded reserve and a 2 QUANTANA issuance limit. The Solana program accepts six-decimal SPL Token and Token-2022 mints with no mint or freeze authority. Supported Token-2022 extensions in this contract demo are `MetadataPointer` and `TokenMetadata`. The destination program trusts the relayer and uses a PDA receipt for one-time delivery. Quantana user and relay authorizations use Falcon-512. Solana authorization uses Ed25519.

## Mainnet route

The live Solana asset is the Pump.fun QUANTANA Token-2022 mint `GjbAHfxzbpCTGF2ZQPKY8mkAxAi2L89DUG8ZEobHpump`. The Quantana asset is native QUANTANA. Solana uses Ed25519 and Quantana uses Falcon-512. Per-order Solana deposits have a 15-minute window and five-second polling. The configured ceiling is one billion QUANTANA. The live route reports the available amount in each direction.

Use a dedicated custody directory and journal for a Mainnet route. Set `solanaNetwork` to `mainnet`, provide the `mint` and Solana Mainnet genesis hash, and point `solana` to the private loopback RPC gateway. Enable `addressDeposits` and provide a funded `solanaFeePayer`. The service checks the mint owner, six decimals, disabled mint and freeze authorities, and any Token-2022 extensions. It accepts Token-2022 `MetadataPointer` and `TokenMetadata` extensions. It also checks the configured Quantana genesis before using the reserve. [Pump.fun coin creation reference](https://github.com/pump-fun/pump-public-docs/blob/main/docs/instructions/COIN_CREATION.md)

The [Helius gateway](local/nginx/quantana-helius-rpc.conf) listens on `127.0.0.1:39109`. Install its API-key header in a root-readable `/etc/nginx/quantana-secrets/helius-rpc-key.conf` outside the repository. Verify the gateway genesis from the host, fund the Quantana reserve and the SOL fee payer, and reconcile an authorized small transfer in each direction before opening the public route. The Solana reserve starts empty. The first collection creates its token account if needed, and finalized inbound transfers build the inventory for later redemptions. The rate stays 1:1 in both directions. The configured ceiling is independent of reserve liquidity and outstanding deposits.

For a separate staged deployment, `QTA_BRIDGE_PENDING_CAPACITY_ATOMS=1000000000000000` displays the planned ceiling while deposit, lock, and settlement endpoints return HTTP 503. Reconcile outstanding orders before pausing an existing route.
