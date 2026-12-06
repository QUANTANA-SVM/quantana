# Quantana Mainnet web interface

Open `http://127.0.0.1:4173/` on the computer running Quantana, or open [the hosted network](https://quantana.technology/) directly. The home page shows finalized slots and blocks, current vote accounts, and transaction rates derived from the last five RPC performance samples. User TPS excludes votes. The web server coalesces requests and caches each snapshot for eight seconds.

Open `/board` for live coin artwork, King of the Hill, search, and filters. Use `/create` to launch a coin. Existing `/?market=<curve address>` links open their coin pages.

The Network page, Launchpad, Bridge, wallet, and Explorer share a near-black palette with pearl, dusty rose, and lavender accents. The WebGL hero renders a lit object through diagonal ribbed glass. Pointer movement turns the object and scrolling adjusts its depth and refraction. A tinted still image covers reduced-motion and data saver modes, and rendering pauses offscreen. The protocol cards demonstrate Falcon proof sizes, SVM capabilities, and validator voting with 300 ms transitions. Inter and Geist Mono are bundled through Fontsource for the web app.

The board retains the featured-coin and card-grid flow adapted from the MIT-licensed [2024 Pump-style frontend](https://github.com/bharathbabu3017/pump-fun-clone-evm/tree/eb2684db482d28bb9b5d865f316fb6234e642655/frontend). See the [upstream MIT notice](ts/web/BOARD-LICENSE).

## Run locally

After deploying the Quantana launchpad, run these commands from the repository root.

```sh
npm ci --prefix quantana/ts
npm run web:build --prefix quantana/ts
npm run web:start --prefix quantana/ts
```

The server reads `quantana-state/launchpad/config.json`, verifies the RPC genesis and the launchpad and Raydium programs, and forwards a restricted set of RPC methods. Set `QTA_LAUNCHPAD_CONFIG` to choose another deployment and `QTA_WEB_PORT` to choose another port. The ledger stores coin state. The server stores creator-signed coin details, uploaded images, and faucet claims in `quantana-state/web` by default, configurable via `QTA_WEB_STATE`.

For HTTPS access through a reverse proxy, set `QTA_WEB_PUBLIC_ORIGIN` to the exact browser origin, including its port. `QTA_WEB_PUBLIC_ORIGINS` accepts additional comma-separated HTTPS origins. The proxy must preserve the request's Host header. Install [the shared routes](local/nginx/quantana-site.conf) in `/etc/nginx/snippets` and [the IP deployment configuration](local/nginx/quantana-ip.conf) in `/etc/nginx/conf.d`. Quantana and Solana RPC listeners stay private. The site's restricted RPC proxy and the test bridge are served from the same HTTPS origin.

For `quantana.technology`, install the [HTTP virtual host](local/nginx/quantana-domain-http.conf) in `/etc/nginx/conf.d` and create `/var/www/quantana-acme/.well-known/acme-challenge`. Once public DNS resolves to this server or a proxy that forwards the challenge, use `certbot certonly --webroot -w /var/www/quantana-acme -d quantana.technology`. Then install the [HTTPS virtual host](local/nginx/quantana-domain-https.conf) and add `https://quantana.technology` to `QTA_WEB_PUBLIC_ORIGINS`. Install the [renewal service](local/nginx/quantana-domain-renew.service) and [timer](local/nginx/quantana-domain-renew.timer) in `/etc/systemd/system`, then enable `quantana-domain-renew.timer`. The domain and IP have separate browser storage. Use the encrypted wallet backup to move an existing Falcon address between them.

## App subdomains

The apex serves the network overview. Launchpad serves the board at `https://launchpad.quantana.technology/`, with `/create` and `/?market=<curve address>` on that host. Bridge serves its form at `https://bridge.quantana.technology/`. Explorer serves `https://explorer.quantana.technology/explorer` and redirects its root there.

1. Point the `launchpad`, `bridge`, and `explorer` DNS records at the Quantana server. Install [the HTTP virtual host](local/nginx/quantana-apps-http.conf) in `/etc/nginx/conf.d`.
2. With the ACME challenge reachable on all three public hostnames, issue their certificate:

   ```sh
   certbot certonly --webroot -w /var/www/quantana-acme --cert-name quantana-apps \
     -d launchpad.quantana.technology -d bridge.quantana.technology -d explorer.quantana.technology
   ```

3. Install [the TLS snippet](local/nginx/quantana-apps-tls.conf) in `/etc/nginx/snippets` and [the HTTPS virtual hosts](local/nginx/quantana-apps-https.conf) in `/etc/nginx/conf.d`. Validate with `nginx -t` and reload Nginx. Include the three new HTTPS origins in `QTA_WEB_PUBLIC_ORIGINS` along with the apex. Deploy the updated renewal service so the existing timer renews both certificates.
4. Verify all three public routes and their same-origin RPC. Set `QTA_WEB_APP_SUBDOMAINS=1` on `quantana-web` and restart the service to update the apex navigation. Existing apex and direct-IP app URLs still work.

Each HTTPS hostname has its own browser vault. Use **Restore with recovery code** on Launchpad or Bridge to open the same Falcon address. Older wallets can use **Download backup**, then **Restore from file** and their existing password. Pending operations and upload drafts stay on the hostname where they began.

## Explorer

The [hosted explorer](https://quantana.technology/explorer) uses the MIT-licensed [Solana Foundation Explorer](https://github.com/solana-foundation/explorer/tree/acbcdce9694c3664d232cb4fd795639aabe6414b) with Quantana Mainnet selected. The explorer reads blocks, accounts, and transactions directly from the validator. Quantana amounts are displayed in QUANTANA, and the version 1 authorization instruction is labeled Falcon‑512 Authorization. Historical results reflect the validator's ledger retention. Its `/explorer-rpc` endpoint accepts a bounded list of read-only methods.

The Explorer dashboard shows the RPC-reported circulating supply and active stake, a finalized transaction count, and TPS samples that include validator votes. The transaction count changes when the RPC supplies a new value. The dashboard omits Solana-specific release schedules, developer promotions, and confirmation-stat links.

On the server, create `/opt/quantana-explorer` owned by `quantana`. Install the upstream toolchain with `npm install --prefix /opt/quantana-explorer-runtime --save-exact node@24.22.1 pnpm@10.17.1`, prepend `/opt/quantana-explorer-runtime/node_modules/.bin` to `PATH`, and run `quantana/local/explorer/build.sh /opt/quantana-explorer https://144.31.103.70:8443` as `quantana`. Install `quantana/local/explorer/quantana-explorer.service` in `/etc/systemd/system`, then run `systemctl daemon-reload` and `systemctl enable --now quantana-explorer`. Nginx forwards `/explorer` and its subpaths to port 4174 on loopback.

The **Get 5 QUANTANA** button uses a separate funded Falcon wallet named `faucet.json` in that directory. The faucet issues one grant per wallet address while funds last.
If the browser misses the faucet response, use the same button to check the original grant. The server persists the signed transfer before submission.

## Coin details and trading

**Start a new coin** opens a form for the name, ticker, description up to 400 characters, and a PNG, JPEG, or WebP image up to 5 MB. **Show more options** accepts an optional HTTPS website, X profile, and Telegram link. The browser previews a static image up to 512 pixels per edge. It signs the coin name, ticker, description, image hash, and any supplied links. The server verifies that signature against the on-chain coin creator and serves the saved image by its SHA-256 hash. The launchpad charges 1 QUANTANA for creation. Network fees and account rent also apply.

If publication is interrupted, reopen the creation page in the same browser and choose **Publish coin details** or **Resume coin launch**. The browser keeps the image, fields, and on-chain coin address for that attempt. On a coin page, set a QUANTANA buy budget or a token amount to sell. For a curve purchase the budget covers the 1 QUANTANA launchpad fee and the maximum curve payment, including price slippage. Network fees and any account rent are separate. **Remaining** sets the budget for the remaining inventory. The curve chart marks the 1,000-token graduation threshold and uses the QUANTANA target recorded for that market.

New curves fill at 100,000 QUANTANA, then migrate 100,000 QUANTANA and 500 tokens into a Raydium pool when migration is submitted. The older 120-byte accounts retain the 10 QUANTANA curve economics. The new accounts append the target as an eight-byte little-endian value. The native supply is configured separately from this target.

Coin pages retain trading on the bonding curve, graduation to Raydium CP‑Swap, and swaps in the resulting pool. The price chart and trades table read confirmed curve trades and Raydium swaps from the Quantana RPC. The chart plots QUANTANA exchanged per token in execution order. It excludes the separate launchpad charge. The **Bonding curve** tab shows the configured curve. The endpoint reads up to 16 recent transactions mentioning each venue and returns up to 16 successful, individually identifiable trades. Available history depends on what the local RPC retains.

The sample artwork in [coin-art](ts/web/coin-art) was generated with the built-in ImageGen tool and encoded as WebP for the board. The prompts called for original square, text-free art. Atlas is a smiling teal planet in a violet arcade orbit, Meridian an orange comet with a pink trail, Kiln a ceramic fire sprite in a welding visor, and the fallback a mint-green hexagonal token with a four-point star.

## Browser wallet

Use **Create wallet** and **Generate recovery code** to generate 256 bits of randomness in the browser. Download or copy the code before confirming. The code can be used to unlock the wallet or to restore the same Falcon‑512 address on another browser, device, or Quantana hostname. Anyone with the code can access the wallet.

The browser stores the vault encrypted with AES‑256‑GCM and a PBKDF2‑SHA‑256 key. It submits only signed transaction bytes to RPC. **Download backup** exports the encrypted vault. Existing password-based wallets and backup files still open using their original password.

The public IP and loopback are separate browser origins. Use the same recovery code, or import a legacy backup, on the HTTPS site.

If a reviewed transaction loses its response, use **Check pending transaction** in the same tab. It checks the signature and can resend the same bytes. Once the network reports an expired blockhash or a failed transaction, review the action again.

Phantom supports its integrated networks. Quantana runs as a separate network with Falcon‑512 transaction authorization and provides its own browser wallet. [Phantom network support](https://help.phantom.com/articles/46595961428627) · [Solana v1 in Phantom](https://docs.phantom.com/recipes/transactions/send-solana-v1-transaction)

## Bridge

Open [Bridge](http://127.0.0.1:4173/bridge) with the two local chains running. The **Local test mode** route exchanges the configured Solana localnet Token‑2022 mint, shown as TEST, for native QUANTANA and back at a fixed 1:1 rate. The demo Solana wallet pays SOL fees and rent. Quantana fees and account rent are charged to the wallet that signs the QUANTANA lock. The route has a 2 QUANTANA capacity and redemption requires tokens available in escrow.

The browser signs the inbound test request with its Falcon key, binding the mint, amount, wallet, route, nonce, and both genesis hashes. The local demo wallet then signs the TEST lock with Ed25519. The operator waits for source finality and signs the QUANTANA payout with Falcon‑512. When reversing direction, the browser signs the QUANTANA lock with Falcon‑512, and the local Solana operator signs the TEST payout with Ed25519.

The tab saves the source record in the browser so opening it again resumes progress. It shows a destination receipt and both transaction IDs when available from local RPC. The test service uses only the configured loopback RPC URLs. See [Bridge deployment and trust model](BRIDGE.md) for the setup, relay recovery, and mint configuration.

The Chrome round trip locked 0.4 TEST, released 0.4 native QUANTANA, then returned 0.4 TEST and restored both reserves. All three Quantana validators finalized and reproduced both Falcon transactions. The test also covered resuming after reload, replaying an already-settled request, rejecting a modified signed amount, and rejecting a simulated Ed25519 lock on Quantana. The reverse form reserves the network fee and the transfer-record deposit before it enables review.

## Browser verification

Chrome verification covered the English board, wallet creation and encrypted restore, faucet and native transfer, creation form, curve buys and sells, Raydium graduation, swaps in both directions, wQUANTANA unwrapping, and Bridge. It also checked the main pages at 320 pixels. Simulated response loss covered connecting to the network, claiming from the faucet, checking a submitted send after reload, and resuming coin publication without a second launch. The three Quantana validators finalized and reproduced 11 Falcon transactions from the launchpad run and both Falcon transactions from the separate Bridge round trip.

The application and RPC bind to loopback. Deployment to other devices requires HTTPS and a separate network configuration.
