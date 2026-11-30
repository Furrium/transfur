'use strict';

// Isolated read-only mainnet full node. No wallet, no HTTP management
// listener, no inbound P2P, no DNS responder. It exists to keep the indexed
// address/transaction history that the browser wallet's SPV service cannot
// derive on its own.
process.env.NODE_BACKEND = 'js';

const fs = require('node:fs');
const path = require('node:path');
const FullNode = require('hsd/lib/node/fullnode');

const prefix = process.env.TRANSFUR_MAINNET_PREFIX;
if (!prefix) {
  console.error('Set TRANSFUR_MAINNET_PREFIX to a dedicated full-node data directory.');
  process.exit(1);
}

for (const dir of ['blocks/index', 'chain', 'tree']) {
  fs.mkdirSync(path.join(prefix, dir), {recursive: true, mode: 0o700});
}

const node = new FullNode({
  network: 'main',
  prefix,
  memory: false,
  indexTX: true,
  indexAddress: true,
  listen: false,
  noDNS: true,
  maxOutbound: Number(process.env.TRANSFUR_FULLNODE_PEERS || 24),
  workers: process.env.TRANSFUR_FULLNODE_WORKERS !== 'false',
  checkpoints: true,
  compact: false,
  cacheSize: Number(process.env.TRANSFUR_FULLNODE_CACHE_MB || 1024)
});

// Keep the node's HTTP management endpoint completely closed.
node.http.open = async () => {};
node.http.close = async () => {};

let stopping = false;
const timer = setInterval(status, 30_000);

function status() {
  const chain = node.chain;
  if (!chain) return;
  const {inbound, outbound} = node.pool ? node.pool.peers : {inbound: 0, outbound: 0};
  console.log(JSON.stringify({
    height: chain.height,
    progress: chain.getProgress(),
    peers: node.pool ? node.pool.peers.size() : 0,
    inbound,
    outbound,
    connected: node.pool ? node.pool.connected : false,
    tip: chain.tip ? chain.tip.hash.toString('hex') : null,
    at: new Date().toISOString()
  }));
}

async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(JSON.stringify({shutdown: signal}));
  clearInterval(timer);
  try {
    await node.close();
  } catch (error) {
    console.error(error.stack || error.message);
    process.exitCode = 1;
  }
  process.exit(process.exitCode || 0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
node.on('error', error => console.error(JSON.stringify({nodeError: error.message})));
node.on('abort', error => console.error(JSON.stringify({nodeAbort: error?.message || String(error)})));

(async () => {
  await node.open();
  await node.connect();
  node.startSync();
  console.log(JSON.stringify({opened: true, network: node.network.type, prefix}));
  status();
  setInterval(() => {}, 60_000);
})().catch(async error => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
  try { await node.close(); } catch {}
  process.exit(1);
});
