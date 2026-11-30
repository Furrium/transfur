'use strict';

// Manual integration check for the rewind-free history replay:
//   1. a real BIP37 peer serves a historical merkle block without moving the tip;
//   2. a watch-only wallet created after the fact gets its missing payment by
//      replaying history through ScanRunner instead of rewinding the chain.
// Run it directly: node web/tests/manual/spv-merkle-itest.cjs

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const KeyRing = require('hsd/lib/primitives/keyring');
const HDPrivateKey = require('hsd/lib/hd/private');
const MTX = require('hsd/lib/primitives/mtx');
const walletPlugin = require('hsd/lib/wallet/plugin');
const {MerkleRequester} = require('../../spv/peer-merkle.cjs');
const {ScanRunner} = require('../../spv/scan-runner.cjs');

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
    await sleep(200);
  }
  throw new Error(`Timed out waiting for ${label}.`);
}

async function mine(full, address) {
  const block = await full.miner.mineBlock(null, address);
  if (!await full.chain.add(block))
    throw new Error(`Failed to connect mined block ${full.chain.height + 1}.`);
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transfur-merkle-'));
  const fullPrefix = path.join(dir, 'full');
  const spvPrefix = path.join(dir, 'spv');
  fs.mkdirSync(fullPrefix, {recursive: true});
  fs.mkdirSync(spvPrefix, {recursive: true});

  const minerRing = KeyRing.generate();
  const minerAddress = minerRing.getAddress();
  const watchedRing = KeyRing.generate();
  const watchedAddress = watchedRing.getAddress();

  const full = new FullNode({
    network: 'regtest', prefix: fullPrefix, listen: true, port, bip37: true,
    noDNS: true, workers: false, logLevel: 'none', maxOutbound: 1,
    indexAddress: true, indexTX: true
  });
  const spv = new SPVNode({
    network: 'regtest', prefix: spvPrefix, listen: false, noDNS: true,
    workers: false, seeds: [`127.0.0.1:${port}`], checkpoints: false,
    compactTreeOnInit: false, logLevel: 'none', maxOutbound: 4
  });
  spv.use(walletPlugin);

  for (const node of [full, spv]) {
    node.http.open = async () => {};
    node.http.close = async () => {};
  }
  const requester = new MerkleRequester({pool: spv.pool, timeoutMs: 20_000});
  let runner = null;

  try {
    await full.open();
    await full.connect();
    for (let i = 0; i < 101; i++) await mine(full, minerAddress);
    console.log(JSON.stringify({phase: 'mined', height: full.chain.height}));

    await spv.open();
    const wdb = spv.get('walletdb').wdb;
    await spv.connect();
    await waitFor(() => spv.pool.connected, 'spv peer connection', 30_000);
    spv.startSync();
    await waitFor(() => spv.chain.height >= 100, 'spv header sync', 60_000);
    console.log(JSON.stringify({phase: 'spv-synced', height: spv.chain.height}));

    spv.pool.watch(minerAddress.getHash());
    await sleep(1000);
    requester.install();

    const tipBefore = spv.chain.height;
    const oldEntry = await spv.chain.db.getEntryByHeight(5);
    const answer = await requester.request(oldEntry.hash);
    if (answer.txs.length !== 1)
      throw new Error(`Expected one matching coinbase, received ${answer.txs.length}.`);
    if (!answer.block.hasTX(answer.txs[0].hash()))
      throw new Error('Captured transaction is not in the merkle proof.');
    await sleep(200);
    if (spv.chain.height !== tipBefore)
      throw new Error('The requester moved the chain tip, which it must never do.');
    console.log(JSON.stringify({phase: 'captured', height: 5, txs: answer.txs.length}));

    const genesis = await spv.chain.db.getEntryByHeight(0);
    const empty = await requester.request(genesis.hash);
    if (empty.txs.length !== 0) throw new Error('Genesis should have no filter matches.');
    console.log(JSON.stringify({phase: 'empty-block', height: 0, txs: 0}));

    const [coin] = await full.getCoinsByAddress(minerAddress);
    if (!coin) throw new Error('No spendable regtest coin.');
    const mtx = new MTX();
    mtx.addCoin(coin);
    mtx.addOutput({address: watchedAddress, value: 5_000_000});
    mtx.addOutput({address: minerAddress, value: coin.value - 5_100_000});
    if (!mtx.sign(minerRing))
      throw new Error('Could not sign the regtest funding transaction.');
    const funded = mtx.toTX();
    try {
      await full.mempool.addTX(funded);
    } catch (error) {
      throw new Error(`Regtest funding transaction was rejected: ${error.message}`);
    }
    await mine(full, minerAddress);
    const tip = full.chain.height;
    await waitFor(() => spv.chain.height >= tip, 'spv header catch-up', 30_000);
    console.log(JSON.stringify({phase: 'funded', height: tip}));

    const walletId = `watch-${'a'.repeat(34)}`;
    const account = HDPrivateKey.fromSeed(crypto.randomBytes(32))
      .deriveAccount(44, network.keyPrefix.coinType, 0);
    const wallet = await wdb.create({id: walletId, watchOnly: true, accountKey: account.toPublic()});
    await wallet.importAddress(0, watchedAddress);
    await wdb.watch();
    await wdb.syncFilter();
    await sleep(500);

    runner = new ScanRunner({
      wdb,
      hashAt: height => spv.chain.db.getHash(height),
      headerAt: height => spv.chain.db.getEntryByHeight(height),
      requestBlock: hash => requester.request(hash),
      journalFile: path.join(dir, 'history-scan.json'),
      concurrency: 4
    });
    await runner.run({from: 0, tip});
    const coins = await wallet.getCoins();
    const found = coins.find(entry => entry.address.equals(watchedAddress));
    if (!found) throw new Error(`History replay missed the payment: ${coins.length} coin(s) tracked.`);
    if (found.value !== 5_000_000) throw new Error(`Replayed coin value ${found.value} is wrong.`);
    if (spv.chain.height !== tip) throw new Error('History replay moved the chain tip.');
    console.log(JSON.stringify({phase: 'replayed', height: tip, coins: coins.length, value: found.value}));
    console.log('OK');
  } finally {
    try { runner?.unfreeze(); } catch {}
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
