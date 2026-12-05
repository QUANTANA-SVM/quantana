# Quantana Coin Board

Open `http://127.0.0.1:4173/` on the computer running Quantana. The board shows live coins, a curve leader, search, market-stage filters, and individual coin pages. From a coin page, users can trade on the bonding curve, migrate a completed curve to Raydium CP‑Swap, and swap in the resulting pool.

The board adapts the launch, featured coin, search, and card-grid flow from the MIT-licensed [2024 Pump-style frontend](https://github.com/bharathbabu3017/pump-fun-clone-evm/tree/eb2684db482d28bb9b5d865f316fb6234e642655/frontend). Quantana supplies its own identity, coin artwork, RPC integration, and Falcon wallet. See the [upstream MIT notice](ts/web/BOARD-LICENSE).

## Run locally

After deploying the Quantana launchpad, run these commands from the repository root.

```sh
npm ci --prefix quantana/ts
npm run web:build --prefix quantana/ts
npm run web:start --prefix quantana/ts
```

The server reads `quantana-state/launchpad/config.json`, verifies the RPC genesis and the launchpad and Raydium programs, and forwards a restricted set of RPC methods. Set `QTA_LAUNCHPAD_CONFIG` to choose another deployment and `QTA_WEB_PORT` to choose another port. The ledger stores coin state. The server stores creator-signed display names and faucet claims in `quantana-state/web` by default, configurable via `QTA_WEB_STATE`.

The **Get 5 QTA** button uses a separate funded Falcon wallet named `faucet.json` in that directory. The faucet issues one grant per wallet address while funds last.

## Browser wallet

Use **Create wallet** to create and encrypt a Falcon‑512 wallet on this device. **Download backup** exports the encrypted wallet. Restore it in another browser with **Restore from file** and the same password. Wallet keys are encrypted with AES‑256‑GCM using a key derived through PBKDF2‑SHA‑256. The browser signs transactions locally and submits the signed bytes to RPC.

Phantom supports its integrated networks. Quantana runs as a separate network with Falcon‑512 transaction authorization and provides its own browser wallet. [Phantom network support](https://help.phantom.com/articles/46595961428627) · [Solana v1 in Phantom](https://docs.phantom.com/recipes/transactions/send-solana-v1-transaction)

## Browser verification

Chrome verification covers the English board, search and filters, coin routing, wallet creation and faucet, live coin issuance, trade review and Falcon‑512 submission, and the mobile layout. The application and RPC bind to loopback. Deployment to other devices requires HTTPS and a separate network configuration.
