'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {ScanError} = require('../spv/history-scan.cjs');
const {MerkleRequester} = require('../spv/peer-merkle.cjs');
const {ScanRunner} = require('../spv/scan-runner.cjs');

function hashFor(height) {
  return Buffer.from(height.toString(16).padStart(64, '0'), 'hex');
}

function merkleBlock(txs) {
  return {
    verify: () => true,
    verifyPOW: () => true,
    hash: () => hashFor(0),
    hasTX: hash => txs.some(tx => tx.hash().equals(hash)),
    getTree: () => ({matches: txs.map(tx => tx.hash())}),
    txs: []
  };
}

function txFor(id) {
  const hash = Buffer.from(id.toString(16).padStart(2, '0').repeat(32), 'hex');
  return {hash: () => hash};
}

class FakeBlockMap extends Map {
  set(key, value) { return super.set(key.toString('hex'), value); }
  get(key) { return super.get(key.toString('hex')); }
  has(key) { return super.has(key.toString('hex')); }
  delete(key) { return super.delete(key.toString('hex')); }
}

function fakePool() {
  const sent = [];
  const peer = {
    destroyed: false,
    syncing: false,
    blockMap: new FakeBlockMap(),
    next: null,
    getBlock(hashes) {
      sent.push(...hashes);
      for (const hash of hashes) this.blockMap.set(hash, true);
    }
  };
  const peers = {head: () => peer, size: () => 1};
  return {
    peers,
    peer,
    sent,
    _handleMerkleBlock: async () => { throw new ScanError('pool should not see captured merkle blocks'); },
    _handleTX: async () => { throw new ScanError('pool should not see captured transactions'); }
  };
}

test('merkle requester captures matching packets and leaves others to hsd', async () => {
  const pool = fakePool();
  const requester = new MerkleRequester({pool, timeoutMs: 1000}).install();
  const tx = txFor(1);
  const block = merkleBlock([tx]);
  const pending = requester.request(hashFor(0));
  assert.equal(pool.sent.length, 1);
  // A block the adapter did not ask for still belongs to hsd.
  const foreign = {block: {...merkleBlock([]), hash: () => hashFor(99)}};
  await pool._handleMerkleBlock(pool.peer, foreign).then(
    () => { throw new Error('expected hsd handler to run'); },
    error => assert.match(error.message, /should not see captured merkle blocks/)
  );

  await pool._handleMerkleBlock(pool.peer, {block});
  await pool._handleTX(pool.peer, {tx});
  const answer = await pending;
  assert.equal(answer.block, block);
  assert.deepEqual(answer.txs, [tx]);
  assert.equal(pool.peer.blockMap.size, 0);
  requester.uninstall();
});

test('merkle requester rejects an invalid block and times out a silent peer', async () => {
  const pool = fakePool();
  const requester = new MerkleRequester({pool, timeoutMs: 30}).install();
  const bad = requester.request(hashFor(1));
  const forged = {
    verify: () => false,
    verifyPOW: () => true,
    hash: () => hashFor(1),
    getTree: () => ({matches: [txFor(9).hash()]})
  };
  await pool._handleMerkleBlock(pool.peer, {block: forged});
  await assert.rejects(bad, /invalid merkle block/);

  await assert.rejects(requester.request(hashFor(2)), /Timed out/);
  requester.uninstall();
});

test('merkle requester reports a missing peer instead of hanging', async () => {
  const pool = fakePool();
  pool.peers = {head: () => null, size: () => 0};
  const requester = new MerkleRequester({pool}).install();
  await assert.rejects(requester.request(hashFor(0)), /No peer is available/);
  requester.uninstall();
});

function fakeWdb(tip) {
  const applied = [];
  const wdb = {
    rescanning: false,
    height: tip,
    state: {height: tip},
    txLock: {async lock() { return () => {}; }},
    addBlock: async (entry, txs) => { applied.push({height: entry.height, live: true, txs}); },
    async rescanBlock(entry, txs) {
      assert.equal(entry.height, wdb.state.height + 1, 'blocks must arrive in order');
      wdb.state.height = entry.height;
      wdb.height = entry.height;
      applied.push({height: entry.height, txs});
    },
    applied
  };
  return wdb;
}

test('scan runner replays history then drains live blocks in order', async () => {
  const wdb = fakeWdb(3);
  const runner = new ScanRunner({
    wdb,
    hashAt: async height => hashFor(height),
    headerAt: async height => ({height}),
    requestBlock: async hash => ({block: merkleBlock([]), txs: []})
  });
  runner.freeze();
  // A block connects while the scan is running: it must be queued, not applied.
  await runner.wdb.addBlock({height: 4, hash: hashFor(4)}, []);
  assert.deepEqual(wdb.applied, []);
  assert.equal(runner.queue.length, 1);

  const result = await runner.run({from: 0, tip: 3});
  assert.deepEqual(result, {done: 4, target: 3});
  assert.deepEqual(wdb.applied.map(row => row.height), [0, 1, 2, 3, 4]);
  assert.equal(runner.progress.phase, 'complete');
  assert.equal(wdb.rescanning, false);
});

test('scan runner refuses to drain across a gap', async () => {
  const wdb = fakeWdb(2);
  const runner = new ScanRunner({
    wdb,
    hashAt: async height => hashFor(height),
    headerAt: async height => ({height}),
    requestBlock: async hash => ({block: merkleBlock([]), txs: []})
  });
  runner.freeze();
  await runner.wdb.addBlock({height: 7, hash: hashFor(7)}, []); // gap: 3..6 are missing
  await assert.rejects(runner.run({from: 0, tip: 2}), /Cannot replay block 7/);
  assert.equal(wdb.rescanning, false, 'rescanning mode must be restored');
  assert.match(runner.progress.phase, /failed/);
});

test('scan runner keeps the journal so an interrupted run resumes', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transfur-runner-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const journalFile = path.join(dir, 'history-scan.json');
  const seen = [];
  const wdb = fakeWdb(4);
  const runner = new ScanRunner({
    wdb,
    hashAt: async height => hashFor(height),
    headerAt: async height => ({height}),
    requestBlock: async hash => {
      const height = parseInt(hash.toString('hex'), 16);
      seen.push(height);
      if (height === 2) throw new Error('peer vanished');
      return {block: merkleBlock([]), txs: []};
    },
    journalFile,
    concurrency: 1
  });
  await assert.rejects(runner.run({from: 0, tip: 4}));
  assert.ok(fs.existsSync(journalFile), 'journal must survive a failure');

  const retrySeen = [];
  const retry = new ScanRunner({
    wdb,
    hashAt: async height => hashFor(height),
    headerAt: async height => ({height}),
    requestBlock: async hash => {
      const height = parseInt(hash.toString('hex'), 16);
      retrySeen.push(height);
      return {block: merkleBlock([]), txs: []};
    },
    journalFile,
    concurrency: 1
  });
  // The failed run restored the wallet height, so the retry starts from it.
  await retry.run({from: wdb.state.height + 1, tip: 4});
  assert.ok(retrySeen.length > 0);
});
