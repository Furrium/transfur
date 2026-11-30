'use strict';

// Isolated browser-wallet SPV service. This deliberately does not import or
// launch the indexed FullNode entry point in web/mainnet.cjs.
process.env.TRANSFUR_WEB_NETWORK = 'main';
process.env.NODE_BACKEND = 'js';

const fs = require('node:fs');
const path = require('node:path');
const SPVNode = require('hsd/lib/node/spvnode');
const walletPlugin = require('hsd/lib/wallet/plugin');
const {installLocalRescan} = require('./spv/local-rescan.cjs');
const {MerkleRequester} = require('./spv/peer-merkle.cjs');
const {ScanRunner} = require('./spv/scan-runner.cjs');
const {WatchRegistry} = require('./spv/watch-registry.cjs');
const {startGateway} = require('./gateway.cjs');

function overlaps(a, b) {
  const relative = path.relative(a, b);
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative));
}

function canonicalPath(value) {
  let current = path.resolve(value);
  const missing = [];
  for (;;) {
    try {
      // realpath resolves both existing symlink components and the nearest
      // existing ancestor for a not-yet-created suffix. Dangling links fail closed.
      const real = fs.realpathSync.native(current);
      return path.join(real, ...missing);
    } catch (error) {
      if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
      const parent = path.dirname(current);
      if (parent === current) throw error;
      missing.unshift(path.basename(current));
      current = parent;
    }
  }
}

function assertIsolatedPrefix(prefix) {
  const resolved = canonicalPath(prefix);
  const fullNodePrefixes = [process.env.TRANSFUR_MAINNET_PREFIX, process.env.TRANSFUR_MAINNET_FULLNODE_PREFIX]
    .filter(Boolean).map(canonicalPath);
  for (const fullNodePrefix of fullNodePrefixes) {
    if (overlaps(resolved, fullNodePrefix) || overlaps(fullNodePrefix, resolved)) {
      throw new Error('SPV and full-node data directories must be separate and non-overlapping.');
    }
  }
  return resolved;
}

async function cleanupFailedStartup(node, openAttempted, opened) {
  if (!opened && !openAttempted && !node.opened) return;
  try {
    await node.close();
  } catch (closeError) {
    console.error('SPV node cleanup after startup failure:', closeError.message);
  }
}

function prepareSPVPrefix(prefix) {
  const marker = path.join(prefix, '.transfur-mainnet-spv');
  fs.mkdirSync(prefix, {recursive: true, mode: 0o700});
  if (fs.existsSync(marker)) {
    const stat = fs.lstatSync(marker);
    if (!stat.isFile() || stat.isSymbolicLink()
        || fs.readFileSync(marker, 'utf8') !== 'transfur-mainnet-spv-v1\n')
      throw new Error('Invalid SPV data-directory marker.');
    return prefix;
  }
  if (fs.readdirSync(prefix).length !== 0) {
    throw new Error('Refusing to use a non-empty, unmarked directory for SPV data. Choose a new dedicated prefix.');
  }
  fs.writeFileSync(marker, 'transfur-mainnet-spv-v1\n', {flag: 'wx', mode: 0o600});
  return prefix;
}

async function startMainnetSPV({prefix, port = 18446,
  host = process.env.TRANSFUR_MAINNET_SPV_HOST || '127.0.0.1', distDir} = {}) {
  if (!prefix) throw new Error('Set TRANSFUR_MAINNET_SPV_PREFIX to a dedicated SPV data directory.');
  prefix = prepareSPVPrefix(assertIsolatedPrefix(prefix));

  const node = new SPVNode({
    network: 'main',
    prefix,
    memory: false,
    listen: false,
    noDNS: false,
    workers: false,
    maxOutbound: 4,
    checkpoints: true,
    compactTreeOnInit: false
  });
  node.on('error', error => console.error('SPV node:', error.message));
  node.on('abort', error => console.error('SPV node aborted:', error?.message || String(error)));

  node.use(walletPlugin);
  // No HSD management or wallet HTTP/RPC listener is exposed. The only web
  // surface is the browser gateway, loopback-only unless a Tailnet IP is configured.
  node.http.open = async () => {};
  node.http.close = async () => {};
  const walletNode = node.get('walletdb');
  walletNode.http.open = async () => {};
  walletNode.http.close = async () => {};
  const wdb = walletNode.wdb;
  installLocalRescan(wdb, node);

  let gateway;
  let wallets;
  let opened = false;
  let openAttempted = false;
  let closing;
  try {
    await node.ensure();
    openAttempted = true;
    await node.open();
    opened = true;
    await node.connect();
    if (node.pool.connected !== true) throw new Error('SPV peer pool did not connect.');
    // WalletDB may have deferred sync while its pool was disconnected. Resume
    // only after connect; startSync is intentionally separate from connect.
    await wdb.resumeLocalSync?.();
    await node.startSync();

    // A restored wallet needs its past transactions. The default path replays
    // the shared header chain from genesis, which stalls every wallet; this
    // opt-in path walks the headers we already have instead.
    let scanner = null;
    let requester = null;
    if (process.env.TRANSFUR_SPV_REWIND_FREE === '1' && node.pool) {
      requester = new MerkleRequester({pool: node.pool}).install();
      scanner = () => new ScanRunner({
        wdb,
        hashAt: height => node.chain.db.getHash(height),
        headerAt: height => node.chain.db.getEntryByHeight(height),
        requestBlock: hash => requester.request(hash),
        journalFile: path.join(prefix, 'history-scan.json')
      });
    }
    wallets = new WatchRegistry({node, wdb, scanner});
    gateway = await startGateway({
      node,
      walletService: wallets,
      port,
      host,
      publicOrigin: process.env.TRANSFUR_WEB_PUBLIC_ORIGIN || null,
      distDir: distDir || path.join(__dirname, 'dist')
    });
  } catch (error) {
    await cleanupFailedStartup(node, openAttempted, opened);
    throw error;
  }

  async function close() {
    if (closing) return closing;
    closing = (async () => {
      try {
        if (requester) requester.uninstall();
        await gateway.close();
      } finally {
        await node.close();
      }
    })();
    return closing;
  }
  return {origin: gateway.origin, node, wallets, close};
}

async function main() {
  const portText = process.env.TRANSFUR_MAINNET_SPV_PORT;
  if (portText !== undefined && (!/^\d{4,5}$/.test(portText) || Number(portText) > 65535))
    throw new Error('TRANSFUR_MAINNET_SPV_PORT must be an integer from 1000 to 65535.');
  const service = await startMainnetSPV({
    prefix: process.env.TRANSFUR_MAINNET_SPV_PREFIX,
    port: portText === undefined ? 18446 : Number(portText),
    distDir: process.env.TRANSFUR_MAINNET_SPV_DIST
  });
  console.log(JSON.stringify({origin: service.origin, network: 'main', mode: 'spv', height: service.node.chain.height}));
  await new Promise(resolve => {
    const shutdown = () => {
      void service.close().catch(error => {
        console.error(error.message);
        process.exitCode = 1;
      }).finally(resolve);
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  });
}

if (require.main === module) {
  main().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
  });
}

module.exports = {assertIsolatedPrefix, cleanupFailedStartup, prepareSPVPrefix, startMainnetSPV};
