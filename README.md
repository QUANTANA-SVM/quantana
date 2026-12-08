GjbAHfxzbpCTGF2ZQPKY8mkAxAi2L89DUG8ZEobHpump

# Quantana

![Quantana wordmark and orbital emblem above a luminous horizon](quantana/media/quantana-banner.webp)

**An Agave-based SVM network with Falcon-512 authorization for user accounts.**

Quantana verifies post-quantum user signatures in the validator. Existing SVM programs receive the original 32-byte account address and the standard `is_signer` and `is_writable` flags. The fork uses its own genesis and native asset, **QUANTANA**, with nine decimal places.

[Network](https://quantana.technology/) · [Wallet](https://quantana.technology/wallet) · [Explorer](https://quantana.technology/explorer) · [Launchpad](https://quantana.technology/board) · [Bridge (Mainnet)](https://quantana.technology/bridge)

> [!IMPORTANT]
> Quantana is an experimental network with a live custodial Mainnet Bridge. Falcon-512 covers Quantana user transaction authorization. Consensus, validator communication, and the Solana side of the bridge use classical cryptography.

## Contents

[Quick start](#quick-start) · [Architecture](#architecture) · [Transaction format](#falcon-authorization) · [Developer tools](#developer-tools) · [Applications](#applications) · [Wallet Messaging](#on-chain-wallet-messaging) · [Verification](#verification-and-performance) · [Scope](#security-scope-and-limits)

## Quick start

Run commands from this repository's root. The Docker and source workflows start an independent single-validator chain with a persistent ledger.

### Docker

```sh
docker compose -f quantana/local/compose.yaml up --build -d
docker compose -f quantana/local/compose.yaml ps
```

RPC and WebSocket listen on host loopback at `127.0.0.1:8899` and `127.0.0.1:8900`. The image includes the Quantana CLI. A named volume keeps wallets and ledger data under `/state`. The demonstration container uses `seccomp=unconfined` so Linux can run Agave's `io_uring` calls.

```sh
docker compose -f quantana/local/compose.yaml exec quantana quantana --help
```

### Build from source

Install the native build dependencies listed in the [operator guide](quantana/README.md#build-prerequisites). Rust is pinned to 1.98.1. The TypeScript tools require Node.js 22.18 or later.

```sh
CARGO_PROFILE_DEV_DEBUG=0 cargo build --locked -p agave-validator -p quantana \
  --bin solana-test-validator --bin quantana
quantana/local/start.sh
```

In a second terminal, generate two Falcon wallets and send one native coin. CLI amounts are integer atoms. One QUANTANA equals 1,000,000,000 atoms.

```sh
mkdir -p quantana-state/readme-wallets
cli=target/debug/quantana
alice=$("$cli" new-wallet quantana-state/readme-wallets/alice.json)
bob=$("$cli" new-wallet quantana-state/readme-wallets/bob.json)

"$cli" airdrop "$alice" 5000000000
"$cli" transfer quantana-state/readme-wallets/alice.json "$bob" 1000000000
"$cli" balance "$bob"
# 1000000000
```

The CLI creates wallet files with mode `0600` and refuses to overwrite an existing file. These files contain unencrypted key material. The browser has its own encrypted vault.

### Three validators

The [three-validator runbook](quantana/README.md#three-validators) creates one genesis and boots three validators with approximately 40%, 35%, and 25% of active stake. Run `python3 quantana/local/check-three-validators.py` against that cluster to verify finality, byte-for-byte replay across validators, and catch-up after stopping a validator. The optional genesis treasury configuration targets exactly one billion QUANTANA at slot zero.

## Architecture

![Exploded technical illustration of three transparent and metallic layers](quantana/media/authorization-stack.webp)

Quantana is based on [Agave 4.4.2](https://github.com/anza-xyz/agave/releases/tag/v4.4.2), upstream commit [`1def29ed73e3`](https://github.com/anza-xyz/agave/commit/1def29ed73e3b6ab84dae0a0df02658b412ae67a). The validator adds a shared authorization verifier to Agave's existing transaction paths. Agave continues to provide execution, consensus, transport, block production, and the ledger.

```mermaid
flowchart TD
    Wallet["Falcon-512 wallet · Rust, TypeScript, or browser"]
    Tx["Agave v1 message · application instructions + QF01"]
    RPC["JSON-RPC · preflight and simulation"]
    TPU["TPU · packet signature verification"]
    Bank["Bank · authorization and canonical message hash"]
    SVM["SVM · standard accounts, signer flags, and sBPF"]
    Ledger["Agave entries and blocks"]
    Replay["Peer replay · verifies authorization again"]

    Wallet --> Tx
    Tx --> RPC
    Tx --> TPU
    RPC --> TPU
    TPU --> Bank
    Bank --> SVM
    SVM --> Ledger
    Ledger --> Replay
```

### Agave changes

| Component | Quantana change |
| --- | --- |
| [`perf`](perf/src/sigverify.rs) | Routes Falcon frames through the shared verifier during TPU signature verification. |
| [`entry`](entry/src/entry.rs) | Checks Falcon proofs when validators replay entries. |
| [`runtime`](runtime/src/bank.rs) | Uses the shared verifier in Bank's full transaction verification path. |
| [`runtime-transaction`](runtime-transaction/src/runtime_transaction) | Uses the canonical message hash in runtime transaction construction. |
| [`rpc`](rpc/src/rpc.rs) | Verifies supported wire messages for send preflight and signature-checked simulation. |
| [`precompiles`](precompiles/src/lib.rs) and [reserved account keys](reserved-account-keys/src/lib.rs) | Register the reserved authorization instruction and check the shape of its payload at execution. |
| [`test-validator`](test-validator/src/lib.rs) | Enables verification during startup replay. |
| [Validator blockstore options](validator/src/commands/run/args/blockstore_options.rs) | Allows a smaller ledger-retention limit for loopback development validators that produce snapshots. |

## Falcon authorization

Quantana uses padded Falcon-512 through PQClean's `pqcrypto-falcon` in Rust and `@noble/post-quantum` in TypeScript. The v1 transaction format provides a 4,096-byte wire limit. A Falcon-512 public key and signature occupy **897** and **666** bytes. ML-DSA-44 uses **1,312** and **2,420** bytes, so two witnesses would exceed this transaction envelope before application instructions. [SIMD-0385](https://github.com/solana-foundation/solana-improvement-documents/blob/main/proposals/0385-transaction-v1.md) · [FIPS 204](https://csrc.nist.gov/pubs/fips/204/final)

| Part | Encoding and validation |
| --- | --- |
| Account address | `SHA-256("quantana:falcon512:address:v1" \|\| public_key)`. Key generation selects an off-curve digest. Verification recomputes it and matches the result to the signer slot. |
| Authorization instruction | Final instruction in v1, with zero account indices. Its program ID is `37TdofTMe74PjN2oqd1oUTh1uYc48pcRN4H9S8fnSLum`. |
| Instruction data | ASCII `QF01` followed by one or two records in strictly increasing signer-index order. Each record is `index: u8 \| public_key: [u8; 897] \| proof: [u8; 666]`. |
| Canonical message | Full serialized v1 message with only the Falcon proof bytes zeroed. The blockhash, account flags, application instructions, and Falcon public keys remain bound to the signature. |
| Signature digest | `SHA-256("quantana:falcon512:transaction:v1" \|\| canonical_message)`. Each Falcon signer signs this digest. |
| Falcon signature slot | `SHA-512("quantana:falcon512:proof:v1" \|\| signing_digest \|\| signer_record)` fills the existing 64-byte slot. RPC and PoH retain the existing transaction-ID shape. |
| Replay identity | Agave hashes the canonical message for its status cache. A new randomized proof for the same message may change the transaction ID. It does not create another executable message. |
| Classical co-signing | An explicit Ed25519 signer signs the full message after Falcon proofs are filled in. Standard Ed25519 verification applies to its slot. |

A Falcon address is off the Ed25519 curve, so a valid classical signature cannot authorize that address. Legacy, v0, and v1 transactions without the Quantana marker retain Agave's classical authorization path. The current Falcon format uses static account keys. It reserves one instruction and one static program address.

The SVM receives ordinary program instructions. The authorization instruction is visible through the instructions sysvar. Programs that inspect exact instruction layouts should allow for the final marker. Falcon verification runs outside application compute-unit metering. [Verifier](quantana/auth/src/lib.rs) · [Rust signer](quantana/sdk/src/lib.rs) · [TypeScript signer](quantana/ts/sdk.ts)

## Developer tools

| Tool | Purpose |
| --- | --- |
| [Rust CLI](quantana/cli/src/main.rs) | Generate and inspect wallets, request local funds, send native transfers or arbitrary instruction arrays, and benchmark authorization. |
| [Rust SDK](quantana/sdk) | Build and sign standard `solana_instruction::Instruction` values. Use as a path dependency. |
| [TypeScript SDK](quantana/ts/sdk.ts) | Generate or restore Falcon wallets, sign Solana Kit instructions, submit v1 wire bytes, and track signature status. |
| [Browser wallet](quantana/ts/web/vault.mjs) | Create an extension-free Falcon wallet with a generated recovery code. An encrypted vault stays in the browser, and signing happens locally. |
| [Explorer](quantana/local/explorer) | A branded Solana Foundation Explorer build that reads the local ledger through a bounded, read-only RPC proxy. |
| [Local deployment](quantana/local) | Docker, single-node and three-validator scripts, plus systemd and Nginx examples. |

Build the TypeScript SDK with `npm ci --prefix quantana/ts` and `npm run build --prefix quantana/ts`. The Rust and TypeScript SDKs share a wallet export format. Use `maxSupportedTransactionVersion: 1` when requesting v1 transactions or blocks. If a classic SPL helper derives an ATA for a Falcon address, pass `allowOwnerOffCurve: true`.

To port an existing program, build it with `cargo build-sbf` or `anchor build` and keep its program ID, IDL, and instruction constructors. Deploy through the existing Agave loader flow, then send Falcon transactions through the Quantana SDK. Standard account ownership, PDAs, CPI, account locks, and SVM compute limits still apply. [Deployment and RPC guide](quantana/README.md#deploy-existing-svm-programs)

## Applications

### On-chain wallet messaging

**Wallet messaging is live on Quantana Mainnet.** Open **Wallet → Messages** and paste the recipient's Quantana address. The browser automatically registers the public encryption key when a wallet is created, restored, or unlocked. Registration is free. Once their key is registered, recipients can receive messages while offline. Each message supports up to **400 UTF-8 bytes** and uses one v1 transaction with the standard network fee. [Open Quantana Wallet](https://quantana.technology/wallet)

1. The sender's browser verifies the recipient's Falcon-512 key certificate, which binds the encryption key to the wallet address and network genesis.
2. The browser uses ML-KEM-768 to establish a shared secret and AES-256-GCM to encrypt the message. A separate AES-256-GCM wrap lets the sender decrypt their sent history. Both participants can restore access to their own history with their existing wallet backup or recovery code.
3. The sender signs a Quantana v1 transaction containing the encrypted payload in an SPL Memo instruction. The backend archives and relays the signed bytes. After finality, the recipient's browser verifies the Falcon proof and decrypts the message locally.

The sender and recipient addresses, transaction timing, and ciphertext length are public. The web service maintains the key directory and encrypted inbox history, which keeps messages accessible after validators prune old ledger data. The design has no forward secrecy, so a later wallet-key compromise can expose past messages. [Web app and archive setup](quantana/WEB.md#encrypted-wallet-messages)

Two browser wallets exchanged messages in both directions on Mainnet. Both transactions finalized, and the Explorer displayed the encrypted Memo payload. A third wallet could not decrypt either message during verification. The 52-byte message used a 3,486-byte transaction, and the 400-byte reply used a 3,950-byte transaction. [A → B transaction](https://quantana.technology/explorer/tx/64DZWrYZPMHkGBnKpb8v7ByxYUkSaVADdbcvraQxnRPVQPNyTgQNKd3pZAbjbePwTQLZARQ59BrA61ew7cviGkTo) · [B → A transaction](https://quantana.technology/explorer/tx/3BWmy5S66vqcRvvgapT6Ca8E8ToA1zBTWFnttPjNYETUMEAdyM7Pq22M18Ey271CNtHYdCp7BQaoNdBmJRGVYs2y)

### Launchpad and Raydium

The Launchpad creates a fixed-supply SPL mint with six decimals. A new curve sells 1,000 of the 1,500 issued tokens and fills at 100,000 QUANTANA. Graduation pairs the remaining 500 tokens with the curve reserve in a local Raydium CP-Swap pool and burns the resulting LP tokens. The older 120-byte curve accounts retain their 10 QUANTANA target.

The browser provides creator-signed metadata and image uploads, a coin board, execution history, slippage limits, migration and swaps. Curve operations charge 1 QUANTANA per successful launch, buy, sell, or migration. The local Raydium swap configuration charges 0.30%. [Launchpad runbook](quantana/LAUNCHPAD.md) · [Web app setup](quantana/WEB.md)

### Solana ↔ Quantana Bridge

The [Mainnet Bridge](https://quantana.technology/bridge) exchanges the Pump.fun QUANTANA token on Solana Mainnet and native QUANTANA on Quantana Mainnet at a fixed **1:1** rate. The Solana asset is a six-decimal Token-2022 mint, `GjbAHfxzbpCTGF2ZQPKY8mkAxAi2L89DUG8ZEobHpump`. The bridge supports both directions and the Quantana side uses Falcon-512.

For Solana deposits, the backend issues a per-order address with a 15-minute window to observe the finalized deposit. It polls pending addresses every five seconds and pays native QUANTANA from its funded reserve after collecting the tokens. For returns, it waits for the Falcon-signed native transfer to finalize and releases the Solana token from custody.

The route ceiling is **1,000,000,000 QUANTANA**. Live availability depends on funded reserves and pending payouts. Completed Solana deposits build the inventory available for returns. [Live route status](https://quantana.technology/api/bridge)

```mermaid
sequenceDiagram
    participant S as Solana Mainnet
    participant R as Backend and SQLite journal
    participant Q as Quantana Mainnet
    Note over R: Each signed wire is recorded before broadcast
    S->>R: Solana token deposit finalizes and is collected
    R->>Q: Send native QUANTANA using Falcon-512
    Q-->>R: Payout finalizes
    Q->>R: Falcon-signed QUANTANA return finalizes
    R->>S: Release tokens from the Solana reserve
    S-->>R: Payout finalizes
```

The backend holds both reserves and uses a dedicated SOL fee payer for collection and payout. SQLite stores signed transactions and their signatures before broadcast so settlement can resume after a restart.

A Mainnet round trip completed in both directions. [Native payout on Quantana](https://quantana.technology/explorer/tx/5K4wrAm3go7gHGk5ZxTMPKsLR4XYXM9a7y6BbZwF4XE6dVdqxzooVUw31LZnPLPjTCz2ConAvoYcR1YiRc7rNwiG) · [Native return deposit on Quantana](https://quantana.technology/explorer/tx/GR8inhY5RNnCaDJNyhGvaqfhumKsZfQyLCGV6UJ5RoPK4H9mMXgQ3ZzanNCvKFMT4sGanj5cnKpXUeHuXEz7Mz7) · [Token payout on Solana](https://explorer.solana.com/tx/4bEybuaHyyxJ7Lj4ir6yVqvczvgEBFZdhdkNpUawj88Qjt29MX1uVWZZimAY17CQcjSLA7JaHMn7uwEvZtFQvWMz)

For local development, the repository includes a custody demo with a 2 QUANTANA default capacity, a contract-based escrow demo, and a burn-and-mint mock relay. [Bridge modes, reserves, and operator guide](quantana/BRIDGE.md)

## Verification and performance

The local demo suite exercised native transfers, SPL Token and Token-2022 mints and transfers, an Anchor counter, PDA/CPI behavior, Raydium pool creation and swaps, and the mock bridge. Verification includes rejecting malformed signatures, Ed25519 substitution at a Falcon address, and re-signing a processed message.

| Measured transaction | Bytes on wire |
| --- | ---: |
| Ed25519 native transfer, one signer | 228 |
| Falcon-512 native transfer, one signer | 1,832 |
| Create mint, two Falcon signers | 3,572 |
| Create recipient ATA and transfer SPL or Token-2022 | 2,002 |
| Raydium CP-Swap pool creation / swap | 2,414 / 2,207 |

On the documented macOS arm64 host, 10,000 single-threaded checks of a full Falcon frame averaged **197.04 µs**, or **5,075 checks/s**. This measures the verifier alone. The following cluster test measured actual finality for batches of 12,288 pre-signed transfers offered at 2,000 TPS.

| Validators and run | Signature | Finalized | End-to-end TPS | Finality p50 / p95 |
| --- | --- | ---: | ---: | ---: |
| 3, original | Falcon-512 | 12,288 / 12,288 | 429.33 | 19.94 / 21.04 s |
| 3, original | Ed25519 | 12,288 / 12,288 | 545.74 | 16.28 / 16.57 s |
| 2, original | Falcon-512 | 11,612 / 12,288 | 236.40 | 46.07 / 48.29 s |
| 2, original | Ed25519 | 12,288 / 12,288 | 333.87 | 26.54 / 30.57 s |
| 2, retry queue raised to 16,384 | Falcon-512 | 12,288 / 12,288 | 343.70 | 31.37 / 33.29 s |
| 2, retry queue raised to 16,384 | Ed25519 | 12,288 / 12,288 | 491.41 | 19.37 / 22.50 s |

The missing Falcon transfers were traced to the sending RPC's retry queue. At its 10,000-entry limit, requests admitted after saturation received their first TPU send without a retained retry entry. A controlled rerun reproduced the missing retries. At 16,384 entries no requests overflowed in the repeated two-validator test. These are batch results on a local cluster. Finality varies with validator scheduling, network conditions, and workload. [Full test report and reproduction commands](quantana/VERIFICATION.md)

```sh
cargo test --locked -p quantana-sdk
cargo test --locked -p solana-entry --lib
npm test --prefix quantana/ts
```

## Security scope and limits

| Surface | Protection and current scope |
| --- | --- |
| User signing | Falcon-512 for Quantana wallets, their native transfers and application calls, plus Quantana bridge and launchpad authorities that use Falcon wallets. |
| Validator infrastructure | Agave's existing consensus and classical cryptography for identities, votes, gossip, shreds, and transport. |
| Programs and keys | Standard programs can require a valid SVM signer. Some Quantana demo programs also require the top-level Falcon marker. Classic deployment paths use Ed25519. |
| Browser | Local key derivation and signing. Vault data uses AES-256-GCM and PBKDF2-SHA-256. A session depends on the integrity of the browser and the served JavaScript. |
| Wallet messaging | ML-KEM-768 and AES-256-GCM protect message contents. Falcon-512 authenticates key certificates and transactions. The ledger exposes message metadata and ciphertext. |
| Bridge | A custodial Mainnet route. The operator controls both reserves and settles finalized transfers. Quantana uses Falcon-512 and Solana uses Ed25519. |
| Validation | One- and three-validator local setups, browser flows, and separate Docker smoke tests. Sustained WAN operation and rolling upgrades across mixed validator versions remain unverified. |

Falcon account addresses are bound to their public keys. Recover with the original wallet file, backup, or recovery code. A new key changes the address. Quantana ships its own browser wallet and SDKs for this network.

## Further reading

- [Build, local operations, and program deployment](quantana/README.md)
- [Falcon, cluster, and performance verification](quantana/VERIFICATION.md)
- [Launchpad and Raydium runbook](quantana/LAUNCHPAD.md)
- [Browser, Explorer, RPC, and HTTPS setup](quantana/WEB.md)
- [Custody and contract bridge modes](quantana/BRIDGE.md)

## License and credits

The repository is based on [Agave](https://github.com/anza-xyz/agave) and distributed under [Apache-2.0](LICENSE). The demo pins [Raydium CP-Swap](https://github.com/raydium-io/raydium-cp-swap/tree/3d69122790e97cd6aff24e8ba95940793773f58c). The Explorer build uses the MIT-licensed [Solana Foundation Explorer](https://github.com/solana-foundation/explorer/tree/acbcdce9694c3664d232cb4fd795639aabe6414b), and the coin board retains its [MIT attribution](quantana/ts/web/BOARD-LICENSE). Related work includes [Anza's post-quantum research](https://solana.com/news/solana-is-going-post-quantum), [Blueshift Vector](https://github.com/blueshift-gg/vector), and [PQClean](https://github.com/PQClean/PQClean).
