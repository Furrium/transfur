'use strict';

const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const {constants, promises: fs} = require('node:fs');

// hsd's JS backends need no native addons, even in a scripts-disabled install.
process.env.NODE_BACKEND = 'js';
const Address = require('hsd/lib/primitives/address');
const TX = require('hsd/lib/primitives/tx');
const policy = require('hsd/lib/protocol/policy');
const CoinView = require('hsd/lib/coins/coinview');
const Network = require('hsd/lib/protocol/network');
const {T: addressTX} = require('hsd/lib/blockchain/layout');
const walletLayout = require('hsd/lib/wallet/layout').txdb;
const {HISTORY_CANDIDATES, collectHistory} = require('./history.cjs');

const NETWORK = process.env.TRANSFUR_WEB_NETWORK || 'regtest';
if (!['regtest', 'main'].includes(NETWORK))
  throw new Error('TRANSFUR_WEB_NETWORK must be regtest or main.');
const network = Network.get(NETWORK);
const HOST = '127.0.0.1';
const DEFAULT_PORT = 8080;
const DIST = path.join(__dirname, 'dist');
const MAX_TX_BYTES = 32 * 1024;
const MAX_BODY_BYTES = 2 * MAX_TX_BYTES + 1024;
const MAX_TX_ITEMS = 4096;
const MAX_SPV_CREDIT_RECORDS = 4096;
const MAX_TARGET_LENGTH = 1024;

const STATIC = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/index.html', ['index.html', 'text/html; charset=utf-8']],
  ['/wallet.js', ['wallet.js', 'text/javascript; charset=utf-8']],
  ['/wallet.css', ['wallet.css', 'text/css; charset=utf-8']],
  ['/signer.js', ['signer.js', 'text/javascript; charset=utf-8']]
]);

const API = new Map([
  ['/api/status', 'GET'],
  ['/api/watch', 'POST'],
  ['/api/coins', 'GET'],
  ['/api/history', 'GET'],
  ['/api/transactions', 'POST'],
  ['/api/nodes', 'GET'],
  ['/api/nodes/probe', 'GET']
]);

class RequestError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function securityHeaders(res, worker = false) {
  res.setHeader('Content-Security-Policy', [
    "default-src 'none'",
    "script-src 'self'",
    "style-src 'self'",
    "img-src 'self'",
    worker ? "connect-src 'none'" : "connect-src 'self'",
    worker ? "worker-src 'none'" : "worker-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'none'",
    "frame-ancestors 'none'"
  ].join('; '));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Referrer-Policy', 'no-referrer');
  res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  res.setHeader('Cache-Control', 'no-store');
}

function sendJSON(res, status, data) {
  const body = JSON.stringify(data);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body)
  });
  res.end(body);
}

function plainAddress(address) {
  return address.isPubkeyhash() || address.isScripthash();
}

function parseAddress(text) {
  try {
    if (typeof text !== 'string' || text.length > 90)
      throw new Error();
    const address = Address.fromString(text, network);
    if (!plainAddress(address) || text.toLowerCase() !== address.toString(network))
      throw new Error();
    return address;
  } catch {
    throw new RequestError(400, `Expected a valid ${NETWORK} payment address.`);
  }
}

function plainOutput(output) {
  return !!output && !!output.covenant && !!output.address
    && output.covenant.isNone() && output.covenant.items.length === 0
    && plainAddress(output.address);
}

async function readJSON(req) {
  if (!/^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?$/i
    .test(req.headers['content-type'] || '')) {
    throw new RequestError(415, 'Expected application/json.');
  }
  if (req.headers['content-encoding'] && req.headers['content-encoding'] !== 'identity')
    throw new RequestError(415, 'Encoded request bodies are not supported.');
  if (Number(req.headers['content-length']) > MAX_BODY_BYTES)
    throw new RequestError(413, 'Request body is too large.');

  const chunks = [];
  let length = 0;
  // Keep the socket alive long enough to deliver 413 if a streamed body exceeds the limit.
  for await (const chunk of req.iterator({destroyOnReturn: false})) {
    length += chunk.length;
    if (length > MAX_BODY_BYTES)
      throw new RequestError(413, 'Request body is too large.');
    chunks.push(chunk);
  }

  try {
    return JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(chunks)));
  } catch {
    throw new RequestError(400, 'Invalid JSON request.');
  }
}

function decodeTransaction(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).length !== 1 || typeof body.hex !== 'string') {
    throw new RequestError(400, 'Expected only a hex transaction.');
  }

  const {hex} = body;
  if (hex.length > 2 * MAX_TX_BYTES)
    throw new RequestError(413, 'Transaction is too large.');
  if (!hex.length || hex.length % 2 || /[^0-9a-f]/i.test(hex))
    throw new RequestError(400, 'Invalid transaction hex.');

  let tx;
  try {
    const raw = Buffer.from(hex, 'hex');
    tx = TX.decode(raw);
    // hsd/bufio decoders accept a valid prefix; do not allow trailing bytes.
    if (tx.getSize() !== raw.length)
      throw new Error();
  } catch {
    throw new RequestError(400, 'Invalid serialized transaction.');
  }

  if (tx.inputs.length > MAX_TX_ITEMS || tx.outputs.length > MAX_TX_ITEMS)
    throw new RequestError(413, 'Too many transaction inputs or outputs.');
  if (tx.isCoinbase() || !tx.isSane() || !tx.outputs.every(plainOutput))
    throw new RequestError(422, 'Only ordinary NONE payment transactions are supported.');
  return tx;
}

async function submitTransaction(node, req) {
  const tx = decodeTransaction(await readJSON(req));
  for (const {prevout} of tx.inputs) {
    const coin = await node.getCoin(prevout.hash, prevout.index);
    if (!coin || !plainOutput(coin))
      throw new RequestError(422, 'Transaction input is missing, spent, or not a plain payment.');
  }
  try {
    // FullNode.sendTX intentionally swallows some verification errors (relay policy).
    // Mempool.addTX enforces consensus and policy and reports missing inputs explicitly.
    const missing = await node.mempool.addTX(tx);
    if (missing !== null)
      throw new RequestError(422, 'Transaction inputs are missing.');
  } catch (err) {
    if (err.type === 'VerifyError')
      throw new RequestError(422, 'Transaction rejected by the regtest node.');
    throw err;
  }
  return {txid: tx.txid()};
}

function queryAddress(query) {
  const params = [...new URLSearchParams(query)];
  if (params.length !== 1 || params[0][0] !== 'address')
    throw new RequestError(400, 'Expected exactly one address parameter.');
  return parseAddress(params[0][1]);
}

async function getCoins(node, query) {
  const address = queryAddress(query);
  // The shared hsd chain/mempool lock gives us a consistent block height and UTXO view.
  const unlock = await node.chain.locker.lock();
  try {
    const coins = (await node.getCoinsByAddress(address))
      .filter(coin => plainOutput(coin) && coin.address.equals(address))
      .map(coin => ({
        hash: coin.hash.toString('hex'),
        index: coin.index,
        height: coin.height,
        value: coin.value,
        coinbase: coin.coinbase,
        address: coin.address.toString(network)
      }));
    return {network: NETWORK, height: node.chain.height, coins};
  } finally {
    unlock();
  }
}

async function getHistory(node, query) {
  const address = queryAddress(query);
  const chain = node.chain.db;
  if (!chain.options.indexAddress || !chain.options.indexTX || !node.mempool.options.indexAddress)
    throw new RequestError(503, 'History requires transaction and address indexes.');

  // One snapshot, with a hard candidate cap before fetching transactions or input views.
  const unlock = await node.chain.locker.lock();
  try {
    const candidates = [];
    let truncated = false;
    const hash = Address.getHash(address);
    const pending = node.mempool.txIndex.index.get(hash);
    if (pending) {
      for (const entry of pending.values()) {
        if (candidates.length === HISTORY_CANDIDATES) {
          truncated = true;
          break;
        }
        candidates.push({tx: entry.tx, height: -1, time: entry.time});
      }
    }

    // hsd's getMetaByAddress materializes the whole address range and has no limit.
    // Read its exact T[addr-hash][txid] range directly, with a one-key lookahead.
    if (!truncated) {
      const remaining = HISTORY_CANDIDATES - candidates.length;
      const hashes = await chain.db.keys({
        gte: addressTX.min(hash),
        lte: addressTX.max(hash),
        limit: remaining + 1,
        parse: key => addressTX.decode(key)[1]
      });
      truncated = hashes.length > remaining;
      for (const txid of hashes.slice(0, remaining)) {
        const meta = await chain.getMeta(txid);
        if (!meta || !meta.tx.hash().equals(txid))
          throw new Error('Invalid regtest history index entry.');
        candidates.push(meta);
      }
    }

    return await collectHistory(node.chain.height, address, candidates, truncated, async ({tx, height}) => {
      // Use the no-lock variants while holding the shared chain/mempool lock.
      const view = height === -1 ? await node.mempool._getSpentView(tx) : await chain.getSpentView(tx);
      return tx.inputs.map(input => view.getOutputFor(input));
    }, NETWORK);
  } finally {
    unlock();
  }
}

function walletRequestID(req) {
  const id = req.headers['x-wallet-id'];
  if (typeof id !== 'string' || !/^watch-[a-f0-9]{34}$/.test(id))
    throw new RequestError(400, 'A valid watch-only wallet identifier is required.');
  return id;
}

async function withSPVWalletLock(walletService, operation) {
  const {node, wdb} = walletService;
  const unlockChain = await node.chain.locker.lock();
  let unlockWallet;
  try {
    // Match the embedded SPV rescan lock order: chain mutex before WalletDB txLock.
    unlockWallet = await wdb.txLock.lock();
    return await operation();
  } finally {
    if (unlockWallet) unlockWallet();
    unlockChain();
  }
}

async function getBoundedSPVCoins(wallet, account = 0) {
  const txdb = wallet.txdb;
  if (!txdb?.bucket?.keys || typeof txdb.getCredit !== 'function')
    throw new RequestError(503, 'The SPV wallet coin index is unavailable.');
  const outpoints = await txdb.bucket.keys({
    gte: walletLayout.C.min(account),
    lte: walletLayout.C.max(account),
    limit: MAX_SPV_CREDIT_RECORDS + 1,
    parse: key => {
      const [, hash, index] = walletLayout.C.decode(key);
      return {hash, index};
    }
  });
  if (outpoints.length > MAX_SPV_CREDIT_RECORDS)
    throw new RequestError(413, 'This watch wallet exceeds the safe SPV coin-history limit.');
  const coins = [];
  for (const outpoint of outpoints) {
    const credit = await txdb.getCredit(outpoint.hash, outpoint.index);
    if (!credit) throw new RequestError(503, 'The SPV wallet coin index is inconsistent.');
    if (!credit.spent && credit.coin) coins.push(credit.coin);
  }
  return coins;
}

async function requireReadySPVWallet(walletService, req) {
  const record = walletService.resolve(walletRequestID(req));
  const status = await walletService.status(record);
  if (status.status !== 'ready')
    throw new RequestError(503, 'SPV headers or wallet history are still syncing.');
  return {record, wallet: record.wallet, status};
}

async function getSPVCoins(walletService, req, query) {
  const address = queryAddress(query);
  const record = walletService.resolve(walletRequestID(req));
  const enrolled = await walletService.getAddress(record.id, address.toString(network));
  return withSPVWalletLock(walletService, async () => {
    const {wallet, status} = await requireReadySPVWallet(walletService, req);
    // While another wallet replays history the chain tip is ahead of this
    // wallet's own height; report what the wallet actually covers.
    const height = Number.isSafeInteger(status?.height) ? status.height : walletService.node.chain.height;
    const coins = (await getBoundedSPVCoins(wallet))
      .filter(coin => plainOutput(coin) && coin.address.equals(enrolled.address))
      .map(coin => ({
        hash: coin.hash.toString('hex'),
        index: coin.index,
        height: coin.height,
        value: coin.value,
        coinbase: coin.coinbase,
        address: coin.address.toString(network)
      }));
    return {network: NETWORK, height, coins};
  });
}

const PAYMENT_ADDRESS = /^(?:rs1|hs1)[023456789acdefghjklmnpqrstuvwxyz]{39,59}$/;
const HISTORY_MAX_ITEMS = 4096;

// Mirrors web/src/activity.cjs so a row the browser would reject never ships.
function historyRowIssue(row, address, tip) {
  if (typeof row.txid !== 'string' || !/^[a-f0-9]{64}$/.test(row.txid))
    return 'txid';
  if (!Number.isSafeInteger(row.height) || row.height < -1 || row.height > tip)
    return 'height';
  if (!Number.isSafeInteger(row.time) || row.time < 0 || row.time > 8_640_000_000_000)
    return 'time';
  if (typeof row.coinbase !== 'boolean')
    return 'coinbase';
  if (!Array.isArray(row.inputs) || row.inputs.length > HISTORY_MAX_ITEMS)
    return 'inputs';
  if (!Array.isArray(row.outputs) || row.outputs.length === 0
      || row.outputs.length > HISTORY_MAX_ITEMS)
    return 'outputs';
  for (const item of [...row.inputs, ...row.outputs]) {
    if (!item || typeof item.address !== 'string' || !PAYMENT_ADDRESS.test(item.address)
        || !Number.isSafeInteger(item.value) || item.value < 0)
      return 'payment';
  }
  if (row.coinbase && row.inputs.length !== 0)
    return 'coinbase inputs';
  if (![...row.inputs, ...row.outputs].some(item => item.address === address))
    return 'own address';
  return null;
}

const HISTORY_TTL_MS = 4_000;
const HISTORY_PAGES = 50;
const historySnapshots = new Map();

// Every history page for a wallet is derived from one snapshot: the browser
// requests six addresses in parallel and rejects the batch if two pages
// disagree, which a wallet that is being rescanned would otherwise do.
async function spvHistorySnapshot(walletService, record, height) {
  const cached = historySnapshots.get(record.id);
  if (cached && cached.height === height && Date.now() - cached.at < HISTORY_TTL_MS)
    return cached;
  const {wallet} = record;
  const recent = await wallet.getLast(0, HISTORY_CANDIDATES + 1);
  const truncated = recent.length > HISTORY_CANDIDATES;
  const records = recent.slice(0, HISTORY_CANDIDATES).sort((a, b) =>
    (a.height < 0 ? 0 : 1) - (b.height < 0 ? 0 : 1)
    || b.height - a.height || b.time - a.time || b.mtime - a.mtime);
  const details = await wallet.toDetails(records);
  const blockTimes = new Map();
  const blockTime = async blockHeight => {
    if (blockTimes.has(blockHeight)) return blockTimes.get(blockHeight);
    let time = 0;
    try {
      const entry = await walletService.node.chain.db.getEntryByHeight(blockHeight);
      if (entry && Number.isSafeInteger(entry.time) && entry.time > 0) time = entry.time;
    } catch { /* fall through to zero */ }
    blockTimes.set(blockHeight, time);
    return time;
  };
  const rows = [];
  for (const detail of details) {
    const outputs = [];
    let validOutputs = true;
    for (const output of detail.outputs) {
      if (!plainOutput(output) || !Number.isSafeInteger(output.value) || output.value < 0) {
        validOutputs = false;
        break;
      }
      outputs.push({address: output.address.toString(network), value: output.value});
    }
    if (!validOutputs || outputs.length === 0) continue;

    const coinbase = detail.tx.isCoinbase();
    const inputs = [];
    let inputsComplete = coinbase;
    if (!coinbase) {
      const spent = await wallet.txdb.getSpentCoins(detail.tx);
      inputsComplete = spent.length === detail.tx.inputs.length
        && spent.every(coin => coin && plainOutput(coin) && Number.isSafeInteger(coin.value) && coin.value >= 0);
      for (const coin of spent) {
        if (!coin || !plainOutput(coin) || !Number.isSafeInteger(coin.value) || coin.value < 0) continue;
        inputs.push({address: coin.address.toString(network), value: coin.value});
      }
    }
    if (coinbase) inputsComplete = true;

    let rowHeight = Number.isSafeInteger(detail.height) ? detail.height : -1;
    if (rowHeight > height && rowHeight - height <= 2) rowHeight = height;
    // hsd leaves time unset on some unconfirmed or freshly indexed records; the
    // browser needs a stable integer, so fall back to the header time and never
    // to the wall clock (which differs between two parallel page requests).
    let time = Number.isSafeInteger(detail.time) && detail.time > 0 ? detail.time : 0;
    if (!time && Number.isSafeInteger(detail.mtime) && detail.mtime > 0) time = detail.mtime;
    if (!time && rowHeight >= 0) time = await blockTime(rowHeight);

    const row = {
      txid: detail.hash.toString('hex'),
      height: rowHeight,
      time,
      coinbase,
      inputsComplete,
      inputs,
      outputs
    };
    const touched = [...inputs, ...outputs].map(item => item.address);
    const issue = historyRowIssue(row, touched[0], height);
    if (issue) {
      console.error('SPV history row skipped:', issue, row.txid, row.height, row.time,
        row.inputs.length, row.outputs.length);
      continue;
    }
    rows.push({row, touched});
  }
  const snapshot = {at: Date.now(), height, truncated, rows};
  historySnapshots.set(record.id, snapshot);
  if (historySnapshots.size > 64) {
    const oldest = [...historySnapshots.entries()].sort((a, b) => a[1].at - b[1].at)[0];
    if (oldest) historySnapshots.delete(oldest[0]);
  }
  return snapshot;
}

async function getSPVHistory(walletService, req, query) {
  const address = queryAddress(query);
  const record = walletService.resolve(walletRequestID(req));
  const enrolled = walletService.getAddress
    ? (await walletService.getAddress(record.id, address.toString(network))).address
    : address;
  return withSPVWalletLock(walletService, async () => {
    const {status} = await requireReadySPVWallet(walletService, req);
    const height = Number.isSafeInteger(status?.height) ? status.height : walletService.node.chain.height;
    const snapshot = await spvHistorySnapshot(walletService, record, height);
    const own = enrolled.toString(network);
    const rows = snapshot.rows
      .filter(entry => entry.touched.includes(own))
      .map(entry => entry.row);
    const page = rows.slice(0, HISTORY_PAGES);
    const truncated = snapshot.truncated || rows.length > page.length;
    // The browser only accepts `truncated: true` or an absent field; sending
    // false made every page invalid, including wallets with no history at all.
    return {
      network: NETWORK,
      height,
      transactions: page,
      ...(truncated ? {truncated: true} : {})
    };
  });
}

async function submitSPVTransaction(walletService, req) {
  const tx = decodeTransaction(await readJSON(req));
  if (tx.isCoinbase() || !tx.isSane() || !tx.isStandard() || !tx.outputs.every(plainOutput))
    throw new RequestError(422, 'Only ordinary standard payment transactions are supported.');

  return withSPVWalletLock(walletService, async () => {
    const {record, wallet} = await requireReadySPVWallet(walletService, req);
    const view = new CoinView();
    const seen = new Set();
    for (const input of tx.inputs) {
      const hash = input.prevout.hash;
      const index = input.prevout.index;
      const key = `${hash.toString('hex')}:${index}`;
      if (seen.has(key))
        throw new RequestError(422, 'Every input must be an unspent tracked wallet coin.');
      const credit = await wallet.txdb.getCredit(hash, index);
      const coin = credit?.coin;
      if (!credit || credit.spent || !plainOutput(coin)
          || !record.addresses.includes(coin.address.toString(network))) {
        throw new RequestError(422, 'Every input must be an unspent tracked wallet coin.');
      }
      seen.add(key);
      view.addCoin(coin);
    }
    try {
      const [fee] = tx.checkInputs(view, walletService.node.chain.height + 1, network);
      const minFee = policy.getMinFee(tx.getSigopsSize(tx.getSigops(view)), 2_000);
      if (!Number.isSafeInteger(fee) || fee <= 0 || fee > 10_000 || fee < minFee
          || !tx.verify(view)) throw new Error('Input verification failed.');
    } catch {
      throw new RequestError(422, 'Transaction inputs, fee, or signatures failed local verification.');
    }
    // SPVNode.sendTX only attempts peer relay; it does not provide a mempool
    // acceptance receipt. The client must not label this as confirmed/accepted.
    await walletService.node.sendTX(tx);
    return {txid: tx.txid(), status: 'broadcast_attempted'};
  });
}


// Optional list of sibling SPV gateways this deployment may route to. Every
// entry is fixed by the operator; the browser can only pick an id, never an
// arbitrary URL, so this cannot be turned into a request forwarder.
// The official node always appears; TRANSFUR_SPV_NODES adds operator-specific
// siblings next to it.
const OFFICIAL_NODE = {
  id: 'official',
  label: '官方节点 hns.568131.xyz',
  url: 'https://hns.568131.xyz',
  authority: 'hns.568131.xyz'
};

function parseNodeList(value) {
  let extra = [];
  if (value) {
    let raw;
    try {
      raw = JSON.parse(value);
    } catch {
      console.error('TRANSFUR_SPV_NODES is not valid JSON; only the official node is listed.');
      raw = [];
    }
    if (Array.isArray(raw)) extra = raw.slice(0, 16);
  }
  const raw = [OFFICIAL_NODE, ...extra];
  const nodes = [];
  const seen = new Set(['self']);
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    if (typeof entry.id !== 'string' || !/^[a-z0-9][a-z0-9-]{0,23}$/.test(entry.id)) continue;
    if (seen.has(entry.id)) continue;
    let url;
    try {
      url = new URL(String(entry.url));
    } catch {
      continue;
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) continue;
    if (url.pathname !== '/' || url.search || url.hash) continue;
    seen.add(entry.id);
    nodes.push({
      id: entry.id,
      label: typeof entry.label === 'string' ? entry.label.slice(0, 40) : entry.id,
      host: url.hostname,
      port: Number(url.port || (url.protocol === 'https:' ? 443 : 80)),
      secure: url.protocol === 'https:',
      authority: typeof entry.authority === 'string' ? entry.authority.slice(0, 255) : null
    });
  }
  return nodes;
}

function remoteRequest(remote, authority, {path = '/api/status', method = 'GET', body = null,
  headers = {}, timeoutMs = 4000}) {
  return new Promise((resolve, reject) => {
    const lib = remote.secure ? https : http;
    const outgoing = {...headers, host: remote.authority || authority};
    if (body) outgoing['content-length'] = body.length;
    const request = lib.request({
      host: remote.host,
      port: remote.port,
      path,
      method,
      headers: outgoing,
      timeout: timeoutMs
    }, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => resolve({status: response.statusCode, headers: response.headers, body: Buffer.concat(chunks)}));
    });
    request.on('timeout', () => request.destroy(new Error('timeout')));
    request.on('error', reject);
    if (body) request.end(body); else request.end();
  });
}

async function readAsset(distDir, filename) {
  try {
    const dir = await fs.lstat(distDir);
    if (!dir.isDirectory())
      throw new RequestError(404, 'Not found.');
    const file = await fs.open(path.join(distDir, filename), constants.O_RDONLY
      | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0));
    try {
      if (!(await file.stat()).isFile())
        throw new RequestError(404, 'Not found.');
      return await file.readFile();
    } finally {
      await file.close();
    }
  } catch (err) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(err.code))
      throw new RequestError(404, 'Not found.');
    throw err;
  }
}

async function handle(req, res, {node, walletService, distDir, authority, origin, nodes}) {
  securityHeaders(res);
  let hostCount = 0;
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    if (req.rawHeaders[i].toLowerCase() === 'host')
      hostCount++;
  }
  if (hostCount !== 1 || req.headers.host !== authority)
    throw new RequestError(403, 'Unexpected Host.');
  if (req.headers.origin !== undefined && req.headers.origin !== origin)
    throw new RequestError(403, 'Cross-origin requests are not allowed.');
  const fetchSite = req.headers['sec-fetch-site'];
  const topLevelNavigation = (fetchSite === 'cross-site' || fetchSite === 'same-site')
    && req.method === 'GET' && (req.url === '/' || req.url === '/index.html')
    && req.headers.origin === undefined && req.headers['sec-fetch-mode'] === 'navigate'
    && req.headers['sec-fetch-dest'] === 'document';
  if (fetchSite !== undefined && fetchSite !== 'same-origin' && fetchSite !== 'none' && !topLevelNavigation)
    throw new RequestError(403, 'Cross-origin requests are not allowed.');

  const target = req.url;
  if (target.length > MAX_TARGET_LENGTH)
    throw new RequestError(414, 'Request target is too long.');
  const split = target.indexOf('?');
  const pathname = split === -1 ? target : target.slice(0, split);
  const query = split === -1 ? null : target.slice(split + 1);
  const asset = STATIC.get(pathname);
  const method = API.get(pathname) || (asset ? 'GET' : undefined);
  if (!method)
    throw new RequestError(404, 'Not found.');
  if (req.method !== method && !(asset && req.method === 'HEAD')) {
    res.setHeader('Allow', asset ? 'GET, HEAD' : method);
    throw new RequestError(405, 'Method not allowed.');
  }
  if (method !== 'POST' && (req.headers['transfer-encoding']
      || Number(req.headers['content-length']) > 0)) {
    throw new RequestError(400, 'A request body is not allowed here.');
  }
  if (pathname !== '/api/coins' && pathname !== '/api/history' && query !== null)
    throw new RequestError(400, 'Query parameters are not allowed here.');

  if (pathname === '/api/nodes') {
    sendJSON(res, 200, nodes.list());
    return;
  }
  if (pathname === '/api/nodes/probe') {
    sendJSON(res, 200, await nodes.probe());
    return;
  }
  const requestedNode = req.headers['x-node'];
  if (typeof requestedNode === 'string' && requestedNode !== 'self') {
    const remote = remoteNodes.find(entry => entry.id === requestedNode);
    if (!remote) throw new RequestError(404, 'Unknown node.');
    const chunks = [];
    for await (const chunk of req) {
      chunks.push(chunk);
      if (chunks.reduce((total, item) => total + item.length, 0) > 1 << 20) {
        throw new RequestError(413, 'Request body is too large.');
      }
    }
    const body = chunks.length ? Buffer.concat(chunks) : null;
    const headers = {};
    if (req.headers['content-type']) headers['content-type'] = req.headers['content-type'];
    const answer = await remoteRequest(remote, authority, {
      path: req.url,
      method: req.method,
      body,
      headers,
      timeoutMs: 20_000
    });
    const passHeaders = {...answer.headers};
    delete passHeaders['content-encoding'];
    delete passHeaders['transfer-encoding'];
    res.writeHead(answer.status, passHeaders);
    res.end(answer.body);
    return;
  }
  if (asset) {
    const [filename, contentType] = asset;
    const body = await readAsset(distDir, filename);
    if (filename === 'signer.js')
      securityHeaders(res, true);
    res.writeHead(200, {'Content-Type': contentType, 'Content-Length': body.length});
    res.end(req.method === 'HEAD' ? undefined : body);
    return;
  }
  if (pathname === '/api/watch') {
    if (!walletService) throw new RequestError(404, 'Not found.');
    sendJSON(res, 200, await walletService.enroll(await readJSON(req)));
    return;
  }
  if (pathname === '/api/status') {
    sendJSON(res, 200, {
      network: NETWORK,
      height: node.chain.height,
      coinbaseMaturity: network.coinbaseMaturity,
      ...(walletService ? {
        syncing: node.chain.synced !== true,
        connected: node.pool?.connected === true
      } : {})
    });
    return;
  }
  if (pathname === '/api/coins') {
    sendJSON(res, 200, walletService
      ? await getSPVCoins(walletService, req, query || '')
      : await getCoins(node, query || ''));
    return;
  }
  if (pathname === '/api/history') {
    sendJSON(res, 200, walletService
      ? await getSPVHistory(walletService, req, query || '')
      : await getHistory(node, query || ''));
    return;
  }
  sendJSON(res, 200, walletService
    ? await submitSPVTransaction(walletService, req)
    : await submitTransaction(node, req));
}

async function startGateway({node, walletService = null, port = DEFAULT_PORT, host = HOST, distDir = DIST,
  publicOrigin = null, onError = console.error}) {
  if (!node || !node.opened || node.network.type !== NETWORK
      || (walletService && (!node.spv || walletService.node !== node)))
    throw new Error(`An open ${NETWORK} node with the required wallet mode is required.`);
  if (!Number.isInteger(port) || port < 0 || port > 65535)
    throw new Error('Web port must be an integer from 0 to 65535.');
  const hostOctets = typeof host === 'string' ? host.split('.').map(Number) : [];
  const isTailnetIPv4 = hostOctets.length === 4 && net.isIP(host) === 4
    && hostOctets[0] === 100 && hostOctets[1] >= 64 && hostOctets[1] <= 127;
  if (host !== HOST && !isTailnetIPv4)
    throw new Error('Web host must be loopback or an IPv4 Tailscale address.');

  let configuredOrigin = null;
  let configuredAuthority = null;
  if (publicOrigin !== null) {
    let parsed;
    try {
      parsed = new URL(publicOrigin);
    } catch {
      throw new Error('Public web origin must be an exact HTTP(S) origin.');
    }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password
        || parsed.pathname !== '/' || parsed.search || parsed.hash
        || publicOrigin !== `${parsed.protocol}//${parsed.host}`)
      throw new Error('Public web origin must be an exact HTTP(S) origin without a path.');
    configuredOrigin = parsed.origin;
    configuredAuthority = parsed.host;
  }

  let authority;
  let origin;
  let listenOrigin;
  const remoteNodes = parseNodeList(process.env.TRANSFUR_SPV_NODES);

  async function probeNode(remote) {
    const started = Date.now();
    try {
      const answer = await remoteRequest(remote, authority, {path: '/api/status', timeoutMs: 3500});
      const status = answer.status === 200 ? JSON.parse(answer.body.toString('utf8')) : null;
      return {
        id: remote.id,
        label: remote.label,
        ok: Boolean(status),
        latencyMs: Date.now() - started,
        height: Number.isSafeInteger(status?.height) ? status.height : null,
        syncing: status?.syncing === true
      };
    } catch {
      return {id: remote.id, label: remote.label, ok: false, latencyMs: null, height: null, syncing: null};
    }
  }

  // When this deployment *is* the official host, listing it twice would only
  // add a Cloudflare round trip to itself.
  function visibleRemotes() {
    if (authority === OFFICIAL_NODE.authority)
      return remoteNodes.filter(entry => entry.id !== OFFICIAL_NODE.id);
    return remoteNodes;
  }

  function selfLabel() {
    return authority === OFFICIAL_NODE.authority ? '官方节点 hns.568131.xyz' : '当前节点';
  }

  async function probeAll() {
    const started = process.hrtime.bigint();
    const height = node.chain.height;
    const localLatency = Math.max(1, Math.round(Number(process.hrtime.bigint() - started) / 1e6));
    const nodes = [{
      id: 'self',
      label: selfLabel(),
      ok: true,
      latencyMs: localLatency,
      height,
      syncing: node.chain.synced !== true
    }];
    nodes.push(...await Promise.all(visibleRemotes().map(probeNode)));
    nodes.sort((a, b) => (Number(b.ok) - Number(a.ok))
      || (Number(a.syncing === true) - Number(b.syncing === true))
      || ((a.latencyMs ?? Number.MAX_SAFE_INTEGER) - (b.latencyMs ?? Number.MAX_SAFE_INTEGER)));
    return {network: NETWORK, nodes};
  }

  const active = new Set();
  const server = http.createServer({
    maxHeaderSize: 8192,
    headersTimeout: 5000,
    requestTimeout: 10000,
    connectionsCheckingInterval: 1000
  }, (req, res) => {
    const task = handle(req, res, {
      node,
      walletService,
      distDir,
      authority,
      origin,
      nodes: {
        list: () => ({
          network: NETWORK,
          self: 'self',
          nodes: [{id: 'self', label: selfLabel()},
            ...visibleRemotes().map(entry => ({id: entry.id, label: entry.label}))]
        }),
        probe: probeAll
      }
    }).catch(err => {
      const requestFailure = err instanceof RequestError
        || (Number.isInteger(err?.status) && err.status >= 400 && err.status <= 599);
      if (!requestFailure && !req.aborted)
        onError(err);
      if (res.destroyed)
        return;
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (!req.complete)
        res.setHeader('Connection', 'close');
      if (requestFailure)
        sendJSON(res, err.status, {error: err.message});
      else
        sendJSON(res, 500, {error: `Internal ${NETWORK} gateway error.`});
    });
    active.add(task);
    void task.finally(() => active.delete(task));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, host, () => {
      listenOrigin = `http://${host}:${server.address().port}`;
      authority = configuredAuthority || `${host}:${server.address().port}`;
      origin = configuredOrigin || `http://${authority}`;
      server.off('error', reject);
      server.on('error', onError);
      resolve();
    });
  });

  let closing;
  function close() {
    if (!closing) {
      closing = new Promise((resolve, reject) => {
        server.close(err => err ? reject(err) : resolve());
        server.closeIdleConnections();
      }).then(() => Promise.allSettled(active)).then(() => undefined);
    }
    return closing;
  }
  return {origin, listenOrigin, close};
}

module.exports = {DEFAULT_PORT, NETWORK, parseAddress, startGateway};
