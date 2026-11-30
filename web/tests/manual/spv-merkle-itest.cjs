'use strict';

// Manual integration check: proves the merkle requester can pull a historical
// block out of a real BIP37 peer without the pool feeding it to the chain.
// Run it directly: node web/tests/manual/spv-merkle-itest.cjs
// It stays out of the default test glob because it mines a regtest chain.

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const KeyRing = require('hsd/lib/primitives/keyring');
const {MerkleRequester} = require('../../spv/peer-merkle.cjs');

process.env.NODE_BACKEND = 'js';

const FullNode = require('hsd/lib/node/fullnode');
const SPVNode = require('hsd/lib/node/spvnode');
const Network = require('hsd/lib/protocol/network');

const network = Network.get('regtest');
const port = Number(process.env.SPV_ITEST_PORT || 18555);

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function waitFor(check, label, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await sleep(250);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transfur-merkle-'));
  const fullPrefix = path.join(dir, 'full');
  const spvPrefix = path.join(dir, 'spv');
  fs.mkdirSync(fullPrefix, {recursive: true});
  fs.mkdirSync(spvPrefix, {recursive: true});

  const minerRing = KeyRing.generate();
  const minerAddress = minerRing.getAddress();

  const full = new FullNode({
    network: 'regtest',
    prefix: fullPrefix,
    listen: true,
    port,
    // Serve BIP37 filters so an SPV peer can request historical merkle blocks.
    bip37: true,
    noDNS: true,
    workers: false,
    logLevel: 'none',
    maxOutbound: 1
  });
  const spv = new SPVNode({
    network: 'regtest',
    prefix: spvPrefix,
    listen: false,
    noDNS: true,
    workers: false,
    seeds: [`127.0.0.1:${port}`],
    checkpoints: false,
    compactTreeOnInit: false,
    logLevel: 'none',
    maxOutbound: 4
  });
  // Both nodes default to the same regtest RPC port; the check needs no RPC.
  for (const node of [full, spv]) {
    node.http.open = async () => {};
    node.http.close = async () => {};
  }
  const requester = new MerkleRequester({pool: spv.pool, timeoutMs: 20_000});

  try {
    await full.open();
    await full.connect();
    full.pool.on('error', error => console.log('full pool error:', error.message));
    spv.pool.on('error', error => console.log('spv pool error:', error.message));
    full.on('error', error => console.log('full node error:', error.message));
    spv.on('error', error => console.log('spv node error:', error.message));
    console.log(JSON.stringify({phase: 'listening', server: full.pool.server ? full.pool.server.address() : null}));
    for (let i = 0; i < 101; i++) {
      const block = await full.miner.mineBlock(null, minerAddress);
      if (!await full.chain.add(block)) throw new Error(`Failed to add regtest block ${i}.`);
    }
    const tip = full.chain.height;
    console.log(JSON.stringify({phase: 'mined', height: tip}));

    await spv.open();
    await spv.connect();
    await waitFor(() => spv.pool.connected, 'spv peer connection', 30_000);
    spv.startSync();
    const debugTimer = setInterval(() => {
      console.log(JSON.stringify({phase: 'waiting', spvHeight: spv.chain.height,
        peers: spv.pool.peers.size(), fullPeers: full.pool.peers.size(),
        spvConnected: spv.pool.connected}));
    }, 2000);
    debugTimer.unref?.();
    try {
      await waitFor(() => spv.chain.height >= 100, 'spv header sync', 20_000);
    } finally {
      clearInterval(debugTimer);
    }
    console.log(JSON.stringify({phase: 'spv-synced', height: spv.chain.height}));

    // The coinbase of every mined block pays this address, so the filter matches
    // those historical blocks without needing any spendable coin.
    spv.pool.watch(minerAddress.getHash());
    await sleep(1500);
    requester.install();

    const before = spv.chain.height;
    const paymentEntry = await spv.chain.db.getEntryByHeight(5);
    const answer = await requester.request(paymentEntry.hash);
    if (!answer.block.verify()) throw new Error('Captured merkle block failed verification.');
    if (answer.txs.length !== 1)
      throw new Error(`Expected one matching coinbase, received ${answer.txs.length}.`);
    if (!answer.block.hasTX(answer.txs[0].hash()))
      throw new Error('Captured transaction is not in the merkle proof.');

    await sleep(300);
    if (spv.chain.height !== before)
      throw new Error('The requester moved the chain tip, which it must never do.');
    console.log(JSON.stringify({
      phase: 'captured',
      height: 5,
      block: paymentEntry.hash.toString('hex'),
      txs: answer.txs.length,
      chainHeapUnchanged: true
    }));

    // An unrelated block still round-trips, proving the pool keeps its packets.
    const genesis = await spv.chain.db.getEntryByHeight(0);
    const empty = await requester.request(genesis.hash);
    console.log(JSON.stringify({phase: 'empty-block', height: 0, txs: empty.txs.length}));
    requester.uninstall();
    console.log('OK');
  } finally {
    try { requester.uninstall(); } catch {}
    if (spv.opened) await spv.close().catch(() => {});
    if (full.opened) await full.close().catch(() => {});
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

main().catch(error => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
});
