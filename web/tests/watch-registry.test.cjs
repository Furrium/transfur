'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const Address = require('hsd/lib/primitives/address');
const Network = require('hsd/lib/protocol/network');
const HDPublicKey = require('hsd/lib/hd/public');
const {WatchRegistry, WatchError, parseWatchAddresses} = require('../spv/watch-registry.cjs');
const {assertIsolatedPrefix, cleanupFailedStartup, prepareSPVPrefix} = require('../mainnet-spv.cjs');

const NETWORK = Network.get('main');
const addresses = Array.from({length: 6}, (_, i) =>
  Address.fromHash(Buffer.alloc(20, i + 1), 0).toString(NETWORK));

function makeWallet() {
  const paths = new Set();
  return {
    async getPath(address) { return paths.has(address.toString(NETWORK)) ? {} : null; },
    async importAddress(_account, address) { paths.add(address.toString(NETWORK)); },
    async getCoins() { return []; },
    async getHistory() { return []; },
    async toDetails() { return []; }
  };
}

function makeNode() {
  return {
    spv: true,
    chain: {height: 123, synced: false},
    pool: {connected: true, syncing: true}
  };
}

function makeWDB(wallet = makeWallet()) {
  const persisted = new Map();
  let rescanCount = 0;
  const wdb = {
    get rescanCount() { return rescanCount; },
    height: 123,
    bobRescanState: {status: 'scanning', target: 123, ready: false},
    async get(id) { return persisted.get(id) || null; },
    async getWallets() { return [...persisted.keys()]; },
    async create(options) {
      assert.equal(options.watchOnly, true);
      assert.match(options.id, /^watch-[a-f0-9]{34}$/);
      assert.ok(options.accountKey instanceof HDPublicKey);
      assert.match(options.accountKey.xpubkey(NETWORK), /^xpub/);
      persisted.set(options.id, wallet);
      return wallet;
    },
    async rescan(height, options) {
      rescanCount++;
      assert.equal(height, 0);
      assert.match(options.requestId, /^[a-f0-9]{32}$/);
      return true;
    },
    txLock: {async lock() { return () => {}; }}
  };
  return wdb;
}

test('watch registration accepts exactly six unique canonical mainnet payment addresses', () => {
  assert.equal(parseWatchAddresses(addresses).length, 6);
  assert.throws(() => parseWatchAddresses(addresses.slice(0, 5)), WatchError);
  assert.throws(() => parseWatchAddresses([...addresses.slice(0, 5), addresses[0]]), WatchError);
  assert.throws(() => parseWatchAddresses(addresses.map((_, i) =>
    Address.fromHash(Buffer.alloc(20, i + 1), 0).toString('regtest'))), WatchError);
});

test('watch enrollment stores only public watch metadata and stays incomplete until SPV catches up', async () => {
  const node = makeNode();
  const wdb = makeWDB();
  const registry = new WatchRegistry({node, wdb});
  const result = await registry.enroll({addresses});
  assert.equal(result.network, 'main');
  assert.match(result.walletId, /^watch-[a-f0-9]{34}$/);
  assert.equal(result.status, 'scanning');
  assert.equal(result.height, 123);
  assert.equal(Object.hasOwn(result, 'addresses'), false);
  assert.equal(Object.hasOwn(result, 'accountKey'), false);
  assert.equal(registry.resolve(result.walletId).addresses.length, 6);

  wdb.bobRescanState = {status: 'complete', target: 123, ready: true};
  node.chain.synced = true;
  assert.equal((await registry.enroll({addresses})).status, 'ready');
});

test('a freshly created wallet never rewinds the shared SPV chain', async () => {
  const node = makeNode();
  const wdb = makeWDB();
  const registry = new WatchRegistry({node, wdb});
  const result = await registry.enroll({addresses, history: 'none'});
  assert.equal(wdb.rescanCount, 0);
  assert.equal(result.status, 'waiting');

  node.chain.synced = true;
  assert.equal((await registry.enroll({addresses, history: 'none'})).status, 'ready');
});

test('a restored phrase still requests the full historical replay', async () => {
  const node = makeNode();
  const wdb = makeWDB();
  const registry = new WatchRegistry({node, wdb});
  await registry.enroll({addresses, history: 'full'});
  assert.equal(wdb.rescanCount, 1);
});

test('persisted watch wallets resume without replaying the chain again', async () => {
  const node = makeNode();
  const wdb = makeWDB();
  const first = new WatchRegistry({node, wdb});
  await first.enroll({addresses, history: 'full'});
  assert.equal(wdb.rescanCount, 1);

  // Simulate a clean process restart: the persisted WalletDB still holds the
  // history it indexed, so re-enrollment must not rewind the header chain.
  wdb.bobRescanState = {status: 'complete', target: 123, ready: true, generation: 1};
  node.chain.synced = true;
  const restarted = new WatchRegistry({node, wdb});
  const status = await restarted.enroll({addresses, history: 'full'});
  assert.equal(wdb.rescanCount, 1);
  assert.equal(status.status, 'ready');
});

test('enrollment rejects an unknown history mode', async () => {
  const registry = new WatchRegistry({node: makeNode(), wdb: makeWDB()});
  await assert.rejects(registry.enroll({addresses, history: 'partial'}), error => error.status === 400);
  await assert.rejects(registry.enroll({addresses, extra: true}), error => error.status === 400);
});

test('wallet resource cap counts persisted watch wallets across restarts', async () => {
  const node = makeNode();
  const wdb = makeWDB();
  wdb.getWallets = async () => Array.from({length: 8}, (_, i) => `watch-${String(i).padStart(34, '0')}`);
  const registry = new WatchRegistry({node, wdb});
  await assert.rejects(registry.enroll({addresses}), error => error.status === 429);
});

test('SPV prefix overlap detection resolves symlink aliases', t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'transfur-spv-symlink-'));
  t.after(() => fs.rmSync(parent, {recursive: true, force: true}));
  const fullNode = path.join(parent, 'fullnode');
  fs.mkdirSync(fullNode);
  const alias = path.join(parent, 'alias');
  fs.symlinkSync(fullNode, alias, 'dir');
  const previous = process.env.TRANSFUR_MAINNET_FULLNODE_PREFIX;
  process.env.TRANSFUR_MAINNET_FULLNODE_PREFIX = fullNode;
  try {
    assert.throws(() => assertIsolatedPrefix(path.join(alias, 'spv')), /separate/);
  } finally {
    if (previous === undefined) delete process.env.TRANSFUR_MAINNET_FULLNODE_PREFIX;
    else process.env.TRANSFUR_MAINNET_FULLNODE_PREFIX = previous;
  }
});

test('partial SPVNode open failure still closes resources', async () => {
  let closeCount = 0;
  const node = {opened: true, async close() { closeCount++; this.opened = false; }};
  await cleanupFailedStartup(node, true, false);
  assert.equal(closeCount, 1);
});

test('SPV prefixes require a fresh directory or the SPV marker', t => {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'transfur-spv-prefix-'));
  t.after(() => fs.rmSync(parent, {recursive: true, force: true}));
  const fresh = path.join(parent, 'fresh');
  assert.equal(prepareSPVPrefix(fresh), fresh);
  assert.equal(prepareSPVPrefix(fresh), fresh);
  const legacy = path.join(parent, 'legacy');
  fs.mkdirSync(legacy);
  fs.writeFileSync(path.join(legacy, 'chain'), 'existing data');
  assert.throws(() => prepareSPVPrefix(legacy), /non-empty, unmarked/);
});

test('SPV data prefixes reject overlap with the syncing full-node data directory', () => {
  const previous = process.env.TRANSFUR_MAINNET_FULLNODE_PREFIX;
  process.env.TRANSFUR_MAINNET_FULLNODE_PREFIX = '/tmp/transfur-mainnet-fullnode';
  try {
    assert.throws(() => assertIsolatedPrefix('/tmp/transfur-mainnet-fullnode/spv'), /separate/);
    assert.throws(() => assertIsolatedPrefix('/tmp/transfur-mainnet-fullnode'), /separate/);
    assert.equal(assertIsolatedPrefix('/tmp/transfur-wallet-spv'),
      path.join(fs.realpathSync('/tmp'), 'transfur-wallet-spv'));
  } finally {
    if (previous === undefined) delete process.env.TRANSFUR_MAINNET_FULLNODE_PREFIX;
    else process.env.TRANSFUR_MAINNET_FULLNODE_PREFIX = previous;
  }
});

test('readiness does not depend on pool.syncing, which hsd never clears', async () => {
  const node = makeNode();
  const wdb = makeWDB();
  const registry = new WatchRegistry({node, wdb});
  await registry.enroll({addresses});
  wdb.bobRescanState = {status: 'complete', target: 123, ready: true};
  node.chain.synced = true;
  // hsd calls pool.sync() on the chain 'full' event, so this flag stays true.
  assert.equal(node.pool.syncing, true);
  assert.equal((await registry.enroll({addresses})).status, 'ready');
});

test('a running replay keeps the other wallets ready at their frozen height', async () => {
  const node = makeNode();
  const wdb = makeWDB();
  let release = null;
  const scanner = () => ({
    progress: {done: 0, target: 123, phase: 'scanning'},
    run: () => new Promise(resolve => { release = resolve; })
  });
  const registry = new WatchRegistry({node, wdb, scanner});
  node.chain.synced = true;

  const other = [1, 2, 3, 4, 5, 6].map(i =>
    Address.fromHash(Buffer.alloc(20, i + 40), 0).toString('main'));
  const restored = [1, 2, 3, 4, 5, 6].map(i =>
    Address.fromHash(Buffer.alloc(20, i + 80), 0).toString('main'));
  const fresh = [1, 2, 3, 4, 5, 6].map(i =>
    Address.fromHash(Buffer.alloc(20, i + 120), 0).toString('main'));

  assert.equal((await registry.enroll({addresses: other, history: 'none'})).status, 'ready');

  // A restore starts the replay and owns WalletDB's height for its duration.
  assert.equal((await registry.enroll({addresses: restored, history: 'full'})).status, 'scanning');

  const stillReady = await registry.enroll({addresses: other, history: 'none'});
  assert.equal(stillReady.status, 'ready');
  assert.equal(stillReady.height, 123, 'the frozen height must be reported');

  await assert.rejects(registry.enroll({addresses: fresh, history: 'none'}),
    error => error.status === 503);

  release({done: 124, target: 123});
  await registry.enrollment.catch(() => {});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(registry.activeScan, null);
});
