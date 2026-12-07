# Quantana Launchpad

The Quantana launchpad issues a fixed supply of **1,500 SPL tokens** with six decimals. It sells **1,000** tokens on a bonding curve and reserves the remaining **500** for Raydium CP-Swap liquidity. New curves graduate at **100,000 QUANTANA**. Legacy 120-byte accounts retain the **10 QUANTANA** target. Current accounts store the immutable target as an appended eight-byte little-endian value.

The launchpad uses a cumulative reserve function. With `C` the sellable inventory in atoms, `s` the sold amount, and `T` the graduation reserve, the reserve at `s` is `ceil(T × s / (2C - s))`. Buys and sells use the difference between two reserve values and enforce the supplied quote limit. Graduation uses the full curve reserve and the remaining 500 tokens, creates a Raydium pool at the launchpad's PDA, and burns the resulting LP tokens. Native quote liquidity in the AMM uses the Token-2022 native mint and can be unwrapped.

The curve-to-AMM flow follows the older Pump.fun migration model. The launchpad program is implemented for Quantana, and pool trading uses the pinned Raydium CP-Swap source with a local configuration. [Pump.fun program reference](https://github.com/pump-fun/pump-public-docs/blob/main/docs/PUMP_PROGRAM_README.md) · [Raydium CP-Swap source and license](https://github.com/raydium-io/raydium-cp-swap/tree/3d69122790e97cd6aff24e8ba95940793773f58c)

## Deploy and verify

Start the [three-validator cluster](README.md#three-validators). Install Solana CLI, `cargo-build-sbf`, and Node.js. The deploy script builds the Anchor launchpad and Raydium for sBPF v3, validates the configured loopback RPC and genesis, and funds the local program deployer. After deploying it transfers upgrade authority to the Falcon administrator. It reuses already deployed programs at the expected addresses.

```sh
quantana/demos/launchpad.sh deploy
quantana/demos/launchpad.sh verify
```

The default development genesis can cover basic launch and small trades. A full graduation test requires an isolated cluster with enough funds in its test payer. The verification budget is the target plus 2.5% and 8 QUANTANA. For a new 100,000 QUANTANA curve, prepare at least **102,508 QUANTANA plus the funding transaction fee**. The report is written to `quantana-state/launchpad/verification.json`. Override `QTA_CLUSTER_DIR`, `QTA_LAUNCHPAD_DIR`, `QTA_LAUNCHPAD_RPC`, and `QTA_LAUNCHPAD_PEERS` for other local layouts.

## Trade from the CLI

This example launches a token and buys 0.1 token on a fresh curve. The buy amount is in SPL atoms, and the maximum quote is in native atoms.

```sh
state=quantana-state/launchpad
node quantana/ts/launchpad.mjs new-wallet "$state/trader.json"
address=$(target/debug/quantana address "$state/trader.json")

target/debug/quantana --rpc http://127.0.0.1:28899 transfer \
  quantana-state/three-validators/payer.json "$address" 10000000000

node quantana/ts/launchpad.mjs launch "$state/trader.json" 1
# Set CURVE to the curve field returned above.
node quantana/ts/launchpad.mjs buy "$state/trader.json" "$CURVE" 100000 5100000000
node quantana/ts/launchpad.mjs status "$CURVE"
```

A full fill on a fresh curve buys 1,000 tokens with `1000000000` SPL atoms and a quote limit of `100000000000000` native atoms, plus fees. Use `migrate WALLET CURVE` once the curve is entirely sold. Wait for the new pool's open time, then use `swap WALLET CURVE buy|sell INPUT_ATOMS MIN_OUTPUT`. `sell WALLET CURVE BASE_ATOMS MIN_QUOTE_ATOMS` applies before graduation. `unwrap WALLET` closes the wrapped QUANTANA ATA and returns the native balance and rent reserve.

## Fees and authorization

- Successful `launch`, `buy`, `sell`, and `migrate` calls pay **1 QUANTANA** to the Falcon treasury. The transfer rolls back when the operation fails. Network fees and account rent are separate.
- The demo Raydium pool configuration charges **0.30%** on the swap input and zero for pool creation. The zero creation fee accommodates the demo's Token-2022 native quote asset.
- Launchpad instructions require a top-level Falcon signer. Raydium uses standard SVM signer semantics, while the Quantana client signs its swaps with Falcon. The original loader deployment path uses a test Ed25519 key. Falcon protects the subsequent upgrade authority.
- Coin metadata is creator-signed and stored by the web backend. Mint state, curve accounting, trades, and pool balances are read from the ledger. [Web app behavior](WEB.md#coin-details-and-trading)

## Native app fee split

On a fresh isolated deployment, set `QTA_VALIDATOR_REWARDS` to a dedicated Falcon wallet address before running `quantana/demos/launchpad.sh deploy`. This builds the `fee-split` variant and writes the matching public recipient into the client configuration. The program sends 0.5 QUANTANA of the 1 QUANTANA app fee to the native incinerator and 0.5 QUANTANA to the configured validator funding account. This account holds operations funds for the validator operator. The Agave Bank removes incinerator funds from capitalization when the block freezes.

The split applies to launch, curve buys and sells, migration and swaps routed through the Quantana DEX. The on-chain swap instruction checks the graduated pool and calls the fixed Raydium program. The fee and swap execute atomically. Direct calls into Raydium follow its own pool fee rules. The network base fee and the Raydium liquidity fee are additional and remain separately visible in review.

The verification runner checks all seven successful app fees, confirms incineration and the validator funding balance, rejects a substituted fee account, and checks trade history for both DEX directions. Enable the split on an existing network after verifying the program upgrade and matching client config.
