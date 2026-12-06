# Quantana operator and developer guide

See the [repository README](../README.md) for the architecture, Falcon authorization format, and security scope. Run the commands below from the repository root.

## Build prerequisites

The pinned Rust version is 1.98.1. Install Git, a C/C++ toolchain, CMake, libclang, OpenSSL development headers, and `pkg-config`. Node.js 22.18+ builds the TypeScript SDK and web app. Python 3 runs the three-validator checks.

Install the build dependencies on Debian or Ubuntu with `apt-get`.

```sh
sudo apt-get update
sudo apt-get install clang cmake git libclang-dev libssl-dev libudev-dev pkg-config
```

On macOS, install the Xcode Command Line Tools. If RocksDB cannot locate libclang with Homebrew LLVM, set the library paths below.

```sh
export LIBCLANG_PATH="$(brew --prefix llvm)/lib"
export DYLD_FALLBACK_LIBRARY_PATH="$LIBCLANG_PATH"
```

The application demos also need `cargo-build-sbf` and access to their pinned upstream sources. The verification report records the sBPF platform-tools version.

## Single validator

```sh
CARGO_PROFILE_DEV_DEBUG=0 cargo build --locked -p agave-validator -p quantana \
  --bin solana-test-validator --bin quantana
quantana/local/start.sh
```

RPC listens on `http://127.0.0.1:8899` and subscriptions use `ws://127.0.0.1:8900`. The ledger lives in `quantana-state/ledger`. Set `QTA_LEDGER_DIR`, `QTA_RPC_PORT`, `QTA_FAUCET_PORT`, `QTA_GOSSIP_PORT`, and `QTA_DYNAMIC_PORTS` together for a second instance.

Docker Compose provides the same single-node workflow in a container.

```sh
docker compose -f quantana/local/compose.yaml up --build -d
docker compose -f quantana/local/compose.yaml ps
```

The named volume persists the ledger. Host RPC and WebSocket ports can be overridden with `QTA_DOCKER_RPC_PORT` and `QTA_DOCKER_WS_PORT`. Store wallet files in `/state` when using the CLI inside the container.

## Three validators

```sh
CARGO_PROFILE_DEV_DEBUG=0 cargo build --locked \
  -p agave-validator -p solana-genesis -p solana-keygen -p quantana \
  --bin agave-validator --bin solana-genesis --bin solana-keygen --bin quantana
quantana/local/three-validators.sh init
```

Start `quantana/local/three-validators.sh run 1` in its own terminal. Once node 1 is listening on gossip port 18300, start nodes 2 and 3 in their own terminals with the same command and the corresponding number. All validators receive copies of the shared genesis. RPC binds to loopback on ports **28899**, **28901**, and **28903**.

```sh
python3 quantana/local/check-three-validators.py
```

The verifier submits Falcon transfers and checks finalized bytes, block hashes, and balances on the three RPC servers. It stops validator 3, submits another transfer to the remaining cluster, restarts validator 3, and checks replay and voting. The active stake distribution is approximately 40%, 35%, and 25%, so the remaining nodes retain about 75%. Snapshots are disabled in this run.

State and `verification.json` live in `quantana-state/three-validators`. Set `QTA_CLUSTER_DIR` consistently to choose another cluster directory. `stop N` shuts down one validator. The default genesis funds two Falcon demonstration wallets. `QTA_GENESIS_ACCOUNTS` supplies an additional primordial-accounts YAML file before genesis creation.

### Exact slot-zero supply

Set `QTA_GENESIS_TREASURY` to the public address of the treasury to initialize a cluster with exactly **1,000,000,000 QUANTANA at slot zero**. This mode also needs `agave-ledger-tool`.

```sh
CARGO_PROFILE_DEV_DEBUG=0 cargo build --locked -p agave-ledger-tool --bin agave-ledger-tool
```

Use a fresh `QTA_CLUSTER_DIR`. The script computes baseline balances including stake, validator accounts, sysvars and precompile funding, allocates the remainder to the treasury, and verifies that the final ledger sums to `1,000,000,000,000,000,000` atoms. It writes the verified amount to `slot-zero-supply.atoms`. Circulating balances at later slots are reported by RPC.

### Benchmark the cluster

```sh
npm ci --prefix quantana/ts
npm run build --prefix quantana/ts
node quantana/ts/bench-cluster.mjs 4096 3
node quantana/ts/bench-cluster.mjs 12288 1 2000
```

Arguments select the transactions per batch, repetitions per signature scheme, and an optional offered TPS. A fourth argument of `offline` runs both schemes with the third validator stopped. `offline-falcon` runs only Falcon-512 in that configuration. The runner temporarily stops and then restarts node 3. Use a disposable benchmark cluster.

The sender is node 1's RPC and finality is observed through node 2. Reports are written under `QTA_CLUSTER_DIR` in `load-*` directories. The node 1 startup script defaults to a retry queue of 16,384 entries. To reproduce the control, start node 1 with `QTA_RPC_RETRY_POOL_SIZE=10000`. [Results and methodology](VERIFICATION.md)

## Wallets and RPC

`quantana send WALLET INSTRUCTIONS.json [--cosigner WALLET]` takes an array of instructions. Each element contains a base58 `program_id`, an `accounts` array with `address`, `signer`, and `writable` fields, and a `data` byte array. The CLI simulates with signature verification enabled and waits for confirmation.

The Rust and TypeScript SDKs support the same wallet export format. Rust exposes `Wallet::generate` and `sign_transaction`. The signer accepts normal Solana instructions, a fresh blockhash, v1 `TransactionConfig`, Falcon wallets, and optional classical co-signers. Submit the resulting `VersionedTransaction` through the Agave RPC client.

TypeScript exports `Wallet`, `signTransaction`, `Rpc`, and `transactionId`. Build with `npm run build --prefix quantana/ts` after `npm ci`. `Rpc.send` encodes the v1 transaction in base64. Use `maxSupportedTransactionVersion: 1` for RPC reads that return transactions. Standard RPC amounts use the `lamports` field. Quantana also supports `getBalance`, `requestAirdrop` on the local test validator, `simulateTransaction`, `sendTransaction`, and `getTransaction`. The web service exposes a narrower set through its own proxy.

### TypeScript native transfer

Use the running single-node test validator and run this example from the repository root after compiling the SDK.

```sh
(
  cd quantana/ts
  node --input-type=module <<'JS'
import { AccountRole } from '@solana/kit';
import { PublicKey, SystemProgram } from '@solana/web3.js';
import { Rpc, Wallet, signTransaction } from './dist/sdk.js';

const rpc = new Rpc('http://127.0.0.1:8899');
const payer = Wallet.generate();
const receiver = Wallet.generate();
await rpc.airdrop(payer.address, 2_000_000_000);

const transfer = SystemProgram.transfer({
  fromPubkey: new PublicKey(payer.address),
  toPubkey: new PublicKey(receiver.address),
  lamports: 1_000_000_000n,
});
const wire = await signTransaction({
  payer: payer.address,
  wallets: [payer],
  lifetime: await rpc.lifetime(),
  instructions: [{
    programAddress: transfer.programId.toBase58(),
    accounts: [
      { address: payer.address, role: AccountRole.WRITABLE_SIGNER },
      { address: receiver.address, role: AccountRole.WRITABLE },
    ],
    data: transfer.data,
  }],
});

const simulation = await rpc.simulate(wire);
if (simulation.err) throw new Error(JSON.stringify(simulation.err));
const signature = await rpc.send(wire);
await rpc.confirm(signature);
console.log({ signature, receiver: receiver.address });
JS
)
```

## Deploy existing SVM programs

Build the program normally with `cargo build-sbf` or `anchor build`. Retain the program ID to keep derived addresses stable. On a fresh ledger, load an immutable program into genesis with `--bpf-program`.

```sh
QTA_LEDGER_DIR=quantana-state/my-program quantana/local/start.sh \
  --bpf-program PROGRAM_ID path/to/program.so
```

To keep an upgrade authority, use the test validator's `--upgradeable-program PROGRAM_ID PROGRAM.so UPGRADE_AUTHORITY` option. For a running local validator, the standard loader path uses a funded test Ed25519 deployer.

```sh
solana --url http://127.0.0.1:8899 --keypair deployer.json program deploy path/to/program.so
```

For Anchor clients, keep the program ID and IDL, construct instructions with the existing client, then sign and submit them through Quantana. Falcon owners are off-curve. Legacy SPL ATA helpers require `allowOwnerOffCurve: true` for their token accounts. Program audits should include transactions with the final authorization instruction visible through the instructions sysvar.

### End-to-end demo

The [demo builder](demos/build.sh) builds the Anchor fixture and [Raydium CP-Swap](https://github.com/raydium-io/raydium-cp-swap/tree/3d69122790e97cd6aff24e8ba95940793773f58c) with the local configuration. The verification used sBPF platform-tools v1.54.

```sh
quantana/demos/build.sh

# Terminal 1
QTA_DEMO_ASSETS="$PWD/quantana-state/assets" \
QTA_LEDGER_DIR=quantana-state/demo-a quantana/local/start.sh

# Terminal 2
QTA_DEMO_ASSETS="$PWD/quantana-state/assets" \
QTA_LEDGER_DIR=quantana-state/demo-b QTA_RPC_PORT=18999 QTA_FAUCET_PORT=19900 \
QTA_GOSSIP_PORT=8200 QTA_DYNAMIC_PORTS=8200-8250 quantana/local/start.sh

# Terminal 3
QTA_AMM_WALLET="$PWD/quantana-state/assets/amm-admin.json" npm run demo --prefix quantana/ts
```

The demo exercises Falcon transfers, rejecting malformed frames and Ed25519 substitution, duplicate message detection, SPL and Token-2022 mint and transfer operations, Anchor, PDA/CPI, CP-Swap, and a test burn-and-mint relay. The relay reads a finalized burn record and signs a corresponding mint on the second ledger. A PDA receipt makes each record single-use.

## Server deployment

The systemd units expect a checkout in `/opt/quantana`, binaries under `/opt/quantana/bin`, initialized ledgers, and the dedicated `quantana` service account. Keep RPC listeners on loopback. The server units configure snapshots and limited ledger history. An SSH tunnel can forward a private web instance. [Systemd units](local/systemd) · [Reverse proxy and HTTPS setup](WEB.md#https-and-optional-app-subdomains)

```sh
ssh -N -L 127.0.0.1:4173:127.0.0.1:4173 USER@SERVER
```

| Runbook | Contents |
| --- | --- |
| [Launchpad](LAUNCHPAD.md) | Deployment, trading, migration, and fees. |
| [Web](WEB.md) | Browser wallet, Explorer, HTTPS, and metadata. |
| [Bridge](BRIDGE.md) | Localnet custody, per-order deposits, fee sponsorship, and contract demo. |
| [Verification](VERIFICATION.md) | Compatibility, batch throughput, latency, and retry investigation. |
