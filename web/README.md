# TRANSFUR browser wallet — Regtest preview

This is a separate browser-only client. It does not start or need Electron. It
defaults to regtest; an optional local mainnet preview is documented below, but
nothing in this repository has been audited for real funds. **Never paste a real
wallet's recovery phrase into the regtest preview.**

## Run locally

Use Node.js 22 and a modern browser. Install the project's pinned JavaScript
packages without desktop native build scripts:

```sh
npm ci --ignore-scripts
npm run build:web-wallet
npm run start:web-wallet
```

Open `http://127.0.0.1:8080`. Create a wallet and save its disposable recovery
phrase. Copy the `rs1…` receive address and type the following **in the running
server's terminal**, not in the web address bar:

```text
fund <your-rs1-address>
```

Refresh the wallet, enter another regtest address and an amount, check the
recipient and fee, then confirm. Type `mine` in the terminal to confirm the
transaction. Press Ctrl+C to stop. The test chain is **in memory** and resets
when stopped; the encrypted browser wallet survives reloads and restarts at
exactly the same origin. `TRANSFUR_WEB_PORT` changes the port, which also
changes the browser's storage origin. Never open the preview on a public bind.

If public Git URLs resolve via SSH and you cannot reach GitHub SSH, run the
install with a per-command HTTPS rewrite (POSIX shell):

```sh
GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=url.https://github.com/.insteadOf \
  GIT_CONFIG_VALUE_0=ssh://git@github.com/ npm ci --ignore-scripts
```

## Serverless integration (not deployed)

Serve the generated static files in `web/dist/` over HTTPS. Route exactly
`/api/status`, `/api/coins`, `/api/history` and `/api/transactions` to the
same-origin **Node.js** serverless function. This repo ships a Fetch `Request`
→ `Response` adapter, not a deployment for a specific provider:

```js
// Set NODE_BACKEND=js in the function environment before importing hsd.
const {createHandler} = require('./web/serverless/handler.cjs');
const handle = createHandler({env: process.env});
// In your platform's request callback:
// return handle(request);
```

| Server-only variable | Meaning |
| --- | --- |
| `NODE_BACKEND` | Set to `js`; no native addons required. |
| `TRANSFUR_WEB_ORIGIN` | Exact HTTPS origin serving the wallet, without a path. |
| `TRANSFUR_HSD_URL` | Separate fixed HTTPS origin of the regtest hsd full node. |
| `TRANSFUR_HSD_API_KEY` | The upstream hsd Basic Auth password; put in function secrets only. |

A **long-running** hsd full node with `index-address=true` and `index-tx=true`
is still required; history requests fail closed when either index is missing.
Serverless replaces the HTTP application process, not the chain or index. Run
hsd behind an authenticated/private HTTPS ingress and give only the functions
network access. Endpoint input is bounded; there is no generic RPC proxy, wallet
API, miner, faucet, CORS allowance, or API-key delivery to the frontend. The
adapter only reports success after observing the exact signed transaction in
the upstream node. If the response is lost or acceptance cannot be verified,
check the transaction ID before resubmitting.

The generated `_headers` is an example for hosts that support that syntax.
On other hosts, apply equivalent headers yourself: same-origin assets and API,
no framing, no caching for this preview, and `connect-src 'none'` on the signer
worker. Use HTTPS with standard certificate validation and add platform rate
limits before hosting for anyone else. This version has not been deployed.

## Wallet scope and limits

- Browser-generated 12-word English BIP39 recovery phrase; one local vault per
  browser origin, using PBKDF2-SHA-256 (600,000 iterations) and AES-256-GCM.
  IndexedDB stores encrypted bytes and the salt/IV, not the cleartext phrase.
- Signing and key derivation are in a network-disabled Web Worker. A transfer
  is signed only after confirming the reviewed recipient, amount and fee. Locking
  terminates the worker; this does not guarantee memory zeroization in JavaScript.
  Anyone controlling the app origin or browser can still compromise its wallet.
- The default regtest preview supports plain payments (`NONE` outputs) with
  confirmed/mature inputs. Recovery, unlock, and refresh check BIP44 account 0,
  indexes 0–19 on both receive and change branches, even across unused gaps.
  It can spend from outputs on either branch, but new change still goes to index
  0. This is a fixed window, not a full desktop rescan: other accounts, imported
  keys, multisig, and higher indexes are not discovered. The optional mainnet
  preview retains its original five receive addresses and one change address.
  No Ledger or auctions. The English/Simplified Chinese interface follows the
  browser language by default and remembers the user's choice.
- Recent activity comes from a capped, indexed history view. Pending rows,
  confirmations and immature rewards are displayed; incomplete input data is
  never guessed into a direction, and a capped result is labelled as truncated.
- Balances and history are based on the selected node mode. In FullNode mode,
  the service uses locally indexed chain data. In SPV mode, it uses HSD's
  `SPVNode` plus a watch-only WalletDB; SPV does not perform the FullNode's full
  consensus/UTXO validation. Treat peer-derived data as less authoritative than a
  fully validated local FullNode and compare after the FullNode catches up. The
  server sees only the six public watched addresses and signed transactions, not
  the phrase, private key, password, or account xpub. Clearing browser data can
  remove the local vault; the phrase is the only recovery method.

## Mainnet Web wallet

The mainnet browser wallet uses `hs1…` addresses, mainnet maturity rules, a
separate browser vault (`transfur-mainnet-wallet`) and the `MAINNET` label. It
keeps the existing five receive plus one change address scope. To start the
separate SPV service locally, build the browser assets and choose a brand-new,
private persistent prefix. Never point it at the syncing FullNode directory:

```sh
npm run build:web-wallet
TRANSFUR_MAINNET_SPV_PREFIX=/private/path/transfur-mainnet-spv \
TRANSFUR_WEB_PUBLIC_ORIGIN=https://wallet.example \
  npm run start:web-mainnet-spv
# The gateway listens on http://127.0.0.1:18446 by default.
```

For a minimal Linux production install made with
`npm ci --omit=dev --ignore-scripts`, build HSD's required LevelDB native
binding explicitly with `npm rebuild bdb --foreground-scripts`. This needs
Node.js 22 headers, Python, make and a C++ compiler. `NODE_BACKEND=js` keeps
bcrypto on its JavaScript backend; the LevelDB binding is still required by
WalletDB.

### Synology NAS SPV deployment

`Dockerfile.mainnet-spv` and `compose.mainnet-spv.nas.yml` provide a Node.js 22
container for DSM Container Manager. Set `NAS_SPV_DATA_DIR` to a **NAS-local**
directory (not an SMB-mounted database). DSM's Tailscale package runs
`tailscaled --tun=userspace-networking`, so the NAS never gets a `tailscale0`
address: binding the tailnet IPv4 fails with `EADDRNOTAVAIL`. Bind the gateway to
loopback instead — userspace netstack forwards inbound tailnet TCP to loopback,
which keeps the port unreachable from the NAS LAN address. HSD management and
wallet RPC listeners remain disabled. If DSM cannot reach the container
registry, build the image on a connected Linux x86_64 machine, transfer it to the
NAS, and load it with `docker load` before starting Compose with `--no-build`.
Keep the existing VPS SPV and public proxy unchanged until the NAS SPV has
caught up and passed end-to-end verification.

The SPV prefix is marked and must not overlap either configured FullNode prefix.
Keep it persistent across restarts, restrict filesystem permissions, and do not
expose HSD management RPC or wallet HTTP interfaces. The gateway binds to
loopback. For a public deployment, set `TRANSFUR_WEB_PUBLIC_ORIGIN` to the exact
HTTPS origin and have the reverse proxy preserve the browser `Origin` while
forwarding the matching public `Host`; the gateway accepts no forwarded-origin
or forwarded-host trust headers. Serve the wallet site and `/api/*` through the
same origin. `web/package.json` and its lockfile provide a small production
runtime containing only HSD, separate from the desktop application's
`node_modules`. SPV coin queries scan at most 4,096 account credit records per
request and fail explicitly above that bound rather than allocating an unbounded UTXO list. The
SPV route validates locally constructed signed payments against individually
looked-up tracked unspent wallet coins, but `SPVNode.sendTX()` is only a relay
attempt; it is not evidence that peers accepted or confirmed a transaction.
Persisted wallets are re-enrolled from the browser and request a fresh historical
scan after a process restart; until the scan completes, balances/history remain
unavailable.

When the existing FullNode completes sync, verify its height and indexes first.
Then switch the reverse-proxy/API data source deliberately and retain the SPV
prefix until the switch is verified. No mainnet node was started as part of
local tests; use regtest or synthetic fixtures for development. This wallet is
not audited for real funds.

### Cutover and rollback

Enrolling a new watch-only set rewinds the SPV header chain to genesis and
replays it, so verify readiness before touching the proxy: `/api/status` must
report `syncing:false`, and `POST /api/watch` for the same address set must
report `status:"ready"`. Then switch only the proxy upstream and keep the old
SPV service running:

```sh
conf=/www/server/panel/vhost/nginx/hns.568131.xyz.conf
cp -p "$conf" "$conf.bak.$(date +%Y%m%d-%H%M%S)"
sed -i 's#proxy_pass http://127.0.0.1:18446;#proxy_pass http://100.74.87.2:18446;#' "$conf"
/www/server/nginx/sbin/nginx -t && /www/server/nginx/sbin/nginx -s reload
curl -sS --resolve hns.568131.xyz:443:127.0.0.1 https://hns.568131.xyz/api/status
```

Restart the container with `docker stop -t 60 transfur-mainnet-spv` before replacing
it. `docker rm -f` sends SIGKILL, and a kill during a leveldb flush truncates the
SPV header chain back to its last durable checkpoint (observed: ~200k headers,
roughly six hours of re-sync).

Roll back by restoring the newest `$conf.bak.*` file and reloading nginx. The
retired `transfur-mainnet-spv.service` on the VPS stays running for that
purpose; it predates the `chain.synced` readiness fix, so a rollback also
restores the older "never ready" wallet state.


## Verify

```sh
npm run test:web-wallet
npm run build:web-wallet
npm run test:web-wallet:browser
```

The browser test uses Playwright and Chromium, both test-only. Install
Playwright in a separate test-tools directory and set `TRANSFUR_PLAYWRIGHT_MODULE`
to its absolute `node_modules/playwright` path, or make it resolvable from
this checkout. Install Playwright's Chromium for the default launch, or set
`TRANSFUR_BROWSER_CHANNEL=chrome` to use an existing Google Chrome. The test
starts its own regtest with a random port, blocks non-local requests, checks the
320px layout, shared desktop theme, receive QR and 20 address choices, recovery
against hsd wallet-derived addresses on both branches, the native confirmation
dialog's keyboard behavior, the English/Chinese switch, pending and confirmed
activity, a browser-signed payment, and vault persistence and recovery. A second
isolated check mocks a mainnet API and verifies the `MAINNET` label, `hs1`
address, mainnet confirmation maturity, and `transfur-mainnet-wallet` vault name
without any real funds.

## Web platform guidance

The transaction confirmation uses the native [`<dialog>` pattern](https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/ui-components/dialog.md)
for Escape, native focus containment and no background interaction. The wallet
layout follows [form-factor adaptation](https://github.com/GoogleChrome/modern-web-guidance/blob/main/skills/modern-web-guidance/guides/user-experience/form-factor-adaptation.md):
container queries, visible keyboard focus, wrapping addresses and 44px coarse
pointer controls. The signer loads on demand; the initial page does not load
hsd or a crypto library in the main thread.
