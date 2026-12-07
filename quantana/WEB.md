# Quantana web application

The web app combines the [network overview](https://quantana.technology/), [Launchpad](https://quantana.technology/board), [Mainnet Bridge](https://quantana.technology/bridge), and a browser Falcon wallet. A separately built [Explorer](https://quantana.technology/explorer) reads chain data. The interface uses Inter and Geist Mono and an interactive WebGL scene. Rendering pauses offscreen and a still image covers reduced-motion and data-saving modes.

The coin board retains the featured-coin and card-grid flow adapted from the MIT-licensed [2024 Pump-style frontend](https://github.com/bharathbabu3017/pump-fun-clone-evm/tree/eb2684db482d28bb9b5d865f316fb6234e642655/frontend). [Upstream MIT notice](ts/web/BOARD-LICENSE)

The [Ecosystem section](https://quantana.technology/#ecosystem) links the [Wallet](https://quantana.technology/wallet), [Launchpad](https://quantana.technology/board), [DEX](https://quantana.technology/dex), Explorer, and Bridge. The wallet and trading pages use the same origin-scoped Falcon wallet. The DEX lists graduated pools from the live ledger and opens their existing quote and trade forms. The landing shows finalized native supply and the operating fee policy.

## Run locally

Deploy the [Launchpad and Raydium](LAUNCHPAD.md#deploy-and-verify) first. Then run the following from the repository root, using Node.js 22.18 or later.

```sh
npm ci --prefix quantana/ts
npm run web:build --prefix quantana/ts
npm run web:start --prefix quantana/ts
```

Open `http://127.0.0.1:4173/`. The Node service reads the deployment configuration, verifies the RPC genesis and executable program accounts, and forwards a restricted set of RPC methods.

| Setting | Default or purpose |
| --- | --- |
| `QTA_LAUNCHPAD_CONFIG` | `quantana-state/launchpad/config.json`. Includes the loopback RPC, genesis, Launchpad and Raydium program IDs, and admin and fee accounts. |
| `QTA_WEB_STATE` | `quantana-state/web`. Stores creator-signed metadata and images. |
| `QTA_CUSTODY_BRIDGE_DIR` | `quantana-state/custody-bridge`. See the [Bridge guide](BRIDGE.md#local-setup) for required test fixtures. |
| `QTA_BRIDGE_PENDING_CAPACITY_ATOMS` | Enables the public prelaunch state and sets its displayed capacity in six-decimal route units. Transfer endpoints are closed in this state. |
| `QTA_WEB_PORT` | `4173` on loopback. |
| `QTA_WEB_PUBLIC_ORIGIN` and `QTA_WEB_PUBLIC_ORIGINS` | One HTTPS origin and an optional comma-separated list. Include a port if the browser origin has one. Preserve the request's Host header through the proxy. |
| `QTA_WEB_APP_SUBDOMAINS` | Set to `1` after validating the optional subdomain setup. |

## Browser wallet

The [wallet dashboard](https://quantana.technology/wallet) shows native QUANTANA, wrapped QUANTANA, SPL Token and Token-2022 balances, and recent transactions for the wallet address. Select **Receive** to copy the Quantana address or use **Send** next to a balance to review a transfer. Token sends use the recipient's associated token account and can create it at the sender's expense. The network enforces mint extensions during transaction simulation and execution.

The balance list and per-asset send entry adapt [Project Serum's Sollet balance list](https://github.com/project-serum/spl-token-wallet/blob/125d59f12b19db1a8df0d3894643756c1b62f0bf/src/components/BalancesList.js). [Apache 2.0 license](ts/web/SOLLET-LICENSE)

Open **Create wallet**, then **Generate recovery code**. The browser generates 256 bits of randomness through Web Crypto. A `QTA1-` code encodes a 32-byte seed and a three-byte SHA-256 checksum in base64url. The SDK hashes the seed with a recovery domain and an attempt counter, derives a candidate padded Falcon keypair, and uses the first off-curve address. Save the code before confirming. It can unlock the same address locally or restore it in another browser profile, device, or Quantana origin.

The vault uses AES-256-GCM with a PBKDF2-SHA-256 key derived using 600,000 iterations. The vault is stored in origin-scoped browser storage. **Download backup** exports the encrypted record. Existing password-based vaults continue to use their original password. A new wallet can be added from the unlock screen while the original encrypted entry remains available for later unlock. The service receives signed transaction bytes or scoped Falcon proofs. The recovery code and signing key stay in the wallet.

**Keep unlocked in this browser** is selected by default. The browser stores a non-extractable decryption key in IndexedDB and a session identifier in local storage, so a reload or reopening the site can restore the unlocked wallet. **Lock wallet** revokes that session. Uncheck the option to require the password or recovery code next time. Use the recovery code or encrypted backup if site data has been cleared or you switch browsers or origins.

**Check pending transaction** recovers from a lost response by looking up the submitted signature and retrying the same bytes while valid. An expired or failed transaction returns to review. The standalone wallet works without browser extensions. Standard Solana wallet integrations do not provide Quantana Falcon signing.

Copy the wallet address to receive native QUANTANA from another Quantana account. The public web app has no faucet. The local test validator supports airdrops for development.

## Coin details and trading

The English creation form accepts a name, ticker, description up to 400 characters, and a PNG, JPEG, or WebP up to 5 MB. Optional links support an HTTPS website, an X profile, and Telegram. The browser prepares a static image up to 512 pixels per edge. A Falcon proof binds metadata to the curve and image digest. The server checks it against the on-chain creator and serves media by SHA-256 hash.

Interrupted publication can resume in the same browser with **Publish coin details** or **Resume coin launch**. The draft keeps the image, fields, and on-chain address for the attempt. The board and market views read curve state on chain. Coin artwork assets include display fallbacks for tokens without creator-uploaded media.

The trade form accepts a QUANTANA buy budget or a token amount to sell. The curve buy budget covers the 1 QUANTANA launchpad fee and the quote limit including slippage. Transaction fees and any account rent are separate. **Remaining** quotes the cost of the available curve inventory. The chart marks when 1,000 tokens have been sold at the reserve target stored in the account. The price chart and trades table read confirmed curve trades and Raydium swaps. They show execution prices excluding the separate launchpad charge. Recent history depends on retained ledger data.

## Encrypted wallet messages

Quantana automatically publishes a wallet's Falcon-signed public messaging key when the wallet is created, restored, or unlocked for the first time on the network. Open **Wallet → Messages** and paste the recipient's address. The recipient can receive messages while offline once their public key has been registered. Each message supports up to 400 UTF-8 bytes and uses one Falcon v1 transaction with the normal network fee. Receiving messages and registering a key are free.

The browser uses ML-KEM-768 to establish a secret for the recipient and AES-256-GCM to encrypt the text. A separate AES-256-GCM wrap lets the sender read their sent history. Both keys derive from domain-separated wallet material through HKDF-SHA-512, so a wallet restored from its original recovery code or backup can read its history on another device. The recipient key certificate binds the encryption key to the wallet address and network genesis. Clients verify the Falcon proof inside each archived transaction before displaying its text.

The transaction records the ciphertext in an SPL Memo instruction. The public can see the participating addresses, timing, and ciphertext length. The web service stores signed key certificates and encrypted transactions in `messages.sqlite` under `QTA_WEB_STATE`. It broadcasts from a persistent queue, retries the same signed bytes while valid, and exposes messages to the recipient after finality. Back up this database with the web state for inbox recovery after validators prune old ledger data. The browser decrypts in memory after unlocking the wallet. A compromised wallet or browser can expose its messages, and a later wallet-key compromise can expose past messages.

## Bridge

The hosted Bridge exchanges Solana Mainnet QUANTANA and native Quantana Mainnet QUANTANA at 1:1. The page reports current liquidity for each direction. The browser stores the transfer ID and can resume progress after reload.

The backend assigns a per-order Solana deposit address and uses a dedicated SOL fee payer. On Quantana, a Falcon signature binds the native transfer to the order. The service waits for source finality and returns both transaction IDs when available. For local development, open `/bridge` with both local chains running to use the separate custody demo with a default limit of 2 QUANTANA. [Custody, setup, and limits](BRIDGE.md)

## HTTPS and optional app subdomains

Use Nginx's [shared routes](local/nginx/quantana-site.conf) and [apex HTTPS virtual host](local/nginx/quantana-domain-https.conf). The apex paths are `/board`, `/bridge`, and `/explorer`. Keep Quantana and Solana RPC listeners private. Expose the web and read-only Explorer proxies through the same HTTPS origin as each application.

For an apex certificate, install the [HTTP virtual host](local/nginx/quantana-domain-http.conf) and create the ACME challenge directory under `/var/www/quantana-acme`. With DNS pointing to the server or a proxy that forwards challenges, issue an apex certificate with `certbot certonly --webroot -w /var/www/quantana-acme -d quantana.technology`. Then install the HTTPS virtual host. See the [renewal service](local/nginx/quantana-domain-renew.service) and [timer](local/nginx/quantana-domain-renew.timer).

The optional subdomain setup serves Launchpad and Bridge at their respective roots and Explorer at `/explorer` on its host.

1. Point `launchpad`, `bridge`, and `explorer` DNS records at the Quantana server. Install the [HTTP virtual hosts](local/nginx/quantana-apps-http.conf).
2. Issue the additional certificate after each ACME challenge is reachable.

   ```sh
   certbot certonly --webroot -w /var/www/quantana-acme --cert-name quantana-apps \
     -d launchpad.quantana.technology -d bridge.quantana.technology -d explorer.quantana.technology
   ```

3. Install the [TLS snippet](local/nginx/quantana-apps-tls.conf) and [HTTPS virtual hosts](local/nginx/quantana-apps-https.conf). Run `nginx -t` and reload Nginx. Include the HTTPS origins in `QTA_WEB_PUBLIC_ORIGINS`.
4. Verify each app and its same-origin RPC. Set `QTA_WEB_APP_SUBDOMAINS=1` on the web service to switch the apex navigation.

Each origin has a separate browser vault and local drafts. Restore the same address using the recovery code or an encrypted legacy backup. Resume pending transfers from their original origin.

## Explorer

The hosted Explorer builds from [Solana Foundation Explorer](https://github.com/solana-foundation/explorer/tree/acbcdce9694c3664d232cb4fd795639aabe6414b) at commit `acbcdce9694c3664d232cb4fd795639aabe6414b`. Its patch set applies Quantana branding, the native QUANTANA unit, the Quantana cluster selection, and a readable label for Falcon-512 authorization. The dashboard reads finalized transaction counts, circulating supply, active stake, and TPS samples including votes. Historical queries reflect ledger retention.

Create `/opt/quantana-explorer` owned by the Explorer service account. Install the pinned toolchain, add its bin directory to `PATH`, and build as that user.

```sh
npm install --prefix /opt/quantana-explorer-runtime --save-exact node@24.22.1 pnpm@10.17.1
export PATH="/opt/quantana-explorer-runtime/node_modules/.bin:$PATH"
quantana/local/explorer/build.sh /opt/quantana-explorer https://quantana.technology
```

The [Explorer systemd unit](local/explorer/quantana-explorer.service) starts the Next.js build at `127.0.0.1:4174`. The proxy maps `/explorer` and its subpaths to the Explorer and forwards `/explorer-rpc` to the web service's read-only allowlist.

## Browser verification

The project recorded Chrome coverage for wallet creation and encrypted restore, faucet and native transfer, creation form and media, curve trades, Raydium graduation, swaps in both directions, unwrapping wQUANTANA, and the test Bridge. Browser checks included layouts at 320 pixels and simulated response loss during connection, faucet claims, native transfer, and publishing coin details. The validator cluster reproduced 11 Falcon transactions from the Launchpad flow and both Falcon transactions from the separate Bridge round trip. [Verification methodology](VERIFICATION.md)
