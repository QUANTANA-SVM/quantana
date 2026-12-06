# Quantana verification

The original development runs were recorded on December 5, 2026 on an Apple M5 Pro, macOS arm64, Rust 1.98.1, and Node.js 24.10.0. Validator binaries used the Cargo dev profile without debug symbols. The sBPF fixtures used platform-tools v1.54. The two-chain demo used separate genesis and ledger directories.

## Authorization and program compatibility

| Check | Recorded result |
| --- | --- |
| Rust SDK | Five tests passed. They cover wallet export and import, wire limits, two Falcon signers, mixed signatures, Ed25519 substitution, changed blockhashes, and a corrupted proof with a recomputed slot commitment. |
| TypeScript SDK | The initial run covered the v1 envelope and mismatched or duplicate keys. The later nine-test suite also covers deterministic recovery, bridge deposit validation, curve quotes, and transaction retries. |
| Wallet interoperability | The Rust CLI imported a TypeScript wallet, and the TypeScript SDK imported a Rust wallet. |
| Agave entry verification | 53 tests passed in the documented run, including valid and damaged Falcon proofs on ledger replay. |
| Agave TPU and RPC | 25 upstream TPU signature verification tests passed. The RPC send preflight regression test passed. |
| CLI and Docker | Verified wallet generation, faucet, native transfer, arbitrary instruction submission, and balance reads. Linux arm64 Compose passed health checks and preserved the recipient balance after container restart. |
| Network enforcement | Signature-checked RPC simulation rejected a damaged frame and a classical signature for a Falcon address. After submission with `skipPreflight`, the invalid transactions never landed and the recipient balance stayed unchanged. |
| Replay identity | A new randomized proof produced a different signature-slot commitment. The same canonical message returned `AlreadyProcessed`. |
| Single-node replay | Restarted without a snapshot archive. `getTransaction` returned the original Falcon v1 transaction in slot 40 with `meta.err=null`. |
| SPL Token and Token-2022 | Created both types of mint and ATA for Falcon owners and transferred 10,000 atoms of each token. |
| Anchor, PDA, and CPI | Initialized an Anchor counter on a PDA and incremented it to 1 with a Falcon signer. The SPL and Raydium paths exercised CPI. |
| Raydium CP-Swap | Deposited 1,000,000,000 atoms of each asset into a pool. An input of 1,000,000 atoms returned 996,006 atoms of the second asset. |
| Mock bridge | Burned 100,000 atoms on the source ledger and minted 100,000 on the destination. A second mint from the same receipt was rejected. |

## Wire sizes and single-node measurements

| Operation | Serialized bytes |
| --- | ---: |
| Falcon native transfer, one signer | 1,832 |
| Create mint, two Falcon signers | 3,572 |
| Create recipient ATA and transfer SPL or Token-2022 | 2,002 |
| Initialize and increment the Anchor counter | 1,875 |
| Create CP-Swap pool | 2,414 |
| CP-Swap exchange | 2,207 |
| Mock bridge burn / mint | 2,040 / 2,033 |

A single-threaded benchmark of 10,000 full Falcon frame checks averaged **197.04 µs per transaction**, or **5,075 checks per second**. It measured authorization separately from message construction and SVM execution. The native transfer consumed 150 SVM compute units.

A short local RPC run confirmed **96 of 96** transfers in **0.458 s**, about **209 TPS**. It used four funded account pairs, pre-signed transfers, up to 24 concurrent requests, and `confirmed` commitment. The measurement includes HTTP, TPU ingress, execution, and confirmation.

```sh
cargo test --locked -p quantana-sdk
cargo test --locked -p solana-entry --lib
npm test --prefix quantana/ts
target/debug/quantana bench 10000
node quantana/ts/bench.mjs 96
```

## Shared-genesis validator cluster

All three validators reported the same genesis, `5p7oDTfwB8E1cftjGCreLysVW9rsj9Hj3CirtNW42VkN`, and identical SHA-256 checksums for `genesis.bin`. Active stake was split about 40%, 35%, and 25%.

| Check | Recorded result |
| --- | --- |
| Finalize and replay | Two v1 Falcon transfers were produced by different leaders in slots 70 and 103. All three RPCs returned identical wire bytes and block hashes with `meta.err=null`. |
| Operate with one validator offline | Validator 3 stopped at finalized slot 103. The other two finalized a Falcon transfer in slot 137 and reached finalized slot 149 before restart. |
| Catch up without a snapshot | Validator 3 replayed the missed block byte for byte and resumed voting. After 20.21 s, all three RPCs reported finalized slot 196 and the same recipient balance of 1,006,000,003 atoms. |

The checker writes `verification.json` under `QTA_CLUSTER_DIR`. [Three-validator setup](README.md#three-validators)

## Load tests with Falcon-512 and Ed25519

Each signature scheme used v1 native transfers with one signer, 64 funded senders, and the same 64 recipients. The request allowed 2,000 compute units and 16 KiB of loaded account data. Simulation measured 150 CU per transfer for each scheme. The Falcon wire was 1,832 bytes and the Ed25519 wire was 228 bytes. Balances and signatures were prepared in advance. The runner submitted through node 1 with up to 64 concurrent requests and observed finality through node 2.

Latency is measured from the start of the HTTP submission to the first observation of `finalized`. Status polls were 125 ms apart plus request time. End-to-end TPS spans the first submission through the last observed successful finalization.

### Batches of 4,096

Three runs per configuration. The TPS column shows the median and range across runs. p50 and p95 combine finalized transactions for each configuration.

| Validators | Signature | Finalized | Batch TPS, median (range) | p50 / p95 |
| ---: | --- | ---: | ---: | ---: |
| 3 | Falcon-512 | 12,288 / 12,288 | 225.83 (210.09–235.07) | 16.82 / 17.75 s |
| 3 | Ed25519 | 12,288 / 12,288 | 240.15 (239.56–242.97) | 16.49 / 16.70 s |
| 2 | Falcon-512 | 12,288 / 12,288 | 160.80 (119.08–217.46) | 25.26 / 33.03 s |
| 2 | Ed25519 | 12,288 / 12,288 | 155.21 (153.24–244.86) | 26.00 / 26.63 s |

### Offered load of 2,000 TPS

One run of 12,288 transfers per configuration. Observed submission ranged from 1,999 to 2,000 TPS. Inclusion TPS counts successfully finalized transfers over the interval from the first submission to the last first-observed inclusion among those transfers. Finality percentiles use successful finalized transfers.

| Validators | Signature | Finalized | Inclusion TPS | End-to-end TPS | p50 / p95 |
| ---: | --- | ---: | ---: | ---: | ---: |
| 3 | Falcon-512 | 12,288 / 12,288 | 927.34 | 429.33 | 19.94 / 21.04 s |
| 3 | Ed25519 | 12,288 / 12,288 | 1,702.15 | 545.74 | 16.28 / 16.57 s |
| 2 | Falcon-512 | 11,612 / 12,288 | 588.32 | 236.40 | 46.07 / 48.29 s |
| 2 | Ed25519 | 12,288 / 12,288 | 1,776.86 | 333.87 | 26.54 / 30.57 s |

The two-validator Falcon run returned RPC signatures for 676 transfers that were absent from the ledger. A history lookup on all three nodes after blockhash expiry and recovery returned no record for those signatures. Two had shown an intermediate status during the run. The finalized transfers had no execution errors. Across this and the batch series, 97,628 of 98,304 transfers finalized.

### Retry queue investigation

`sendTransaction` returns an ID after accepting the request for delivery. `SendTransactionService` performs a first TPU send before adding the transaction to its retry table. At capacity, subsequent entries increment the `retry-queue-overflow` counter and receive only the first send.

The original 12,288 requests arrived in 6.15 seconds. The retry table was limited to 10,000 entries. Of the 676 absent transfers, 673 were submitted during the last 0.65 seconds. Slots 1636–1643 were skipped in that window, and validator 2 observed a fork switch. A control run reproduced 2,288 queue overflows. All 10,000 admitted retry entries finalized. The 276 missing signatures in that run recorded zero retries.

Quantana's cluster launcher now sets a 16,384-entry retry table on node 1. The control and repeat kept two online validators, 64 payers, 12,288 transfers, 2,000 offered TPS, and a budget of five retries.

| Run with two validators | Queue cap | Finalized | Queue overflow | Inclusion TPS | End-to-end TPS | p50 / p95 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Falcon-512, original | 10,000 | 11,612 / 12,288 | 2,288 | 588.32 | 236.40 | 46.07 / 48.29 s |
| Falcon-512, control | 10,000 | 12,012 / 12,288 | 2,288 | 1,321.87 | 232.62 | 36.61 / 38.77 s |
| Falcon-512, raised cap | 16,384 | 12,288 / 12,288 | 0 | 922.38 | 343.70 | 31.37 / 33.29 s |
| Ed25519, raised cap | 16,384 | 12,288 / 12,288 | 0 | 1,824.99 | 491.41 | 19.37 / 22.50 s |

At the new cap, the queue held all 12,288 Falcon entries during the run. Of those, 1,519 required at least one retry. All finalized within the retry budget. The control had higher inclusion TPS than the original and the fixed Falcon run, while leaving 276 transfers unfinalized. Latency and inclusion vary across leader windows. The repeat establishes the result for this batch size, offered load, and topology.

Reproduce the control by starting node 1 with `QTA_RPC_RETRY_POOL_SIZE=10000` and running `node quantana/ts/bench-cluster.mjs 12288 1 2000 offline-falcon`. Use the default 16,384 and `node quantana/ts/bench-cluster.mjs 12288 1 2000 offline` to repeat both schemes with the larger queue. Reports and the optional signature-history audit are local files in `quantana-state/three-validators`.

## Custodial bridge fee-payer check

The separate localnet run created a one-time deposit address, exchanged **1.26 Solana fixture tokens for 1.25 native QUANTANA**, routed **0.01 fixture tokens** to the configured wallet, and returned **1.25 fixture tokens** to a different Solana recipient. Both Quantana legs finalized with Falcon‑512. The dedicated Solana fee payer was the first signer on both backend SPL transactions and paid **10,000 lamports** per transaction plus **2,074,080 lamports** each for new token accounts. The deposit wallet kept a zero SOL balance. A signer whose public address differed from the configured fee payer was rejected. [Bridge setup](BRIDGE.md#per-order-deposit-addresses)
