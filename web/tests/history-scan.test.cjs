'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {test} = require('node:test');
const {HistoryScan, ScanError, createJournal, journalPath} = require('../spv/history-scan.cjs');

function makeTx(id) {
  const hash = Buffer.from(id.toString(16).padStart(2, '0').repeat(32), 'hex');
  return {hash: () => hash};
}

function makeBlock(txs) {
  return {
    verify: () => true,
    verifyPOW: () => true,
    getTree: () => ({matches: txs.map(tx => tx.hash())})
  };
}

function makeChain(tip) {
  return {
    hashAt: async height => height.toString(16).padStart(64, '0'),
    headerAt: async height => ({height, hash: Buffer.alloc(32)})
  };
}

test('history scan applies blocks in ascending order even when fetches finish out of order', async () => {
  const applied = [];
  const order = [];
  const tip = 5;
  const scan = new HistoryScan({
    ...makeChain(tip),
    tip,
    concurrency: 4,
    requestBlock: async hash => {
      const height = parseInt(hash, 16);
      order.push(height);
      if (height === 3) await new Promise(resolve => setTimeout(resolve, 20));
      return {block: makeBlock([makeTx(height)]), txs: [makeTx(height)]};
    },
    applyBlock: async (header, txs) => {
      applied.push({height: header.height, txs: txs.length});
    }
  });

  const result = await scan.run();
  assert.deepEqual(result, {done: tip + 1, target: tip});
  assert.deepEqual(applied.map(row => row.height), [0, 1, 2, 3, 4, 5]);
  assert.ok(order.length === tip + 1);
});

test('history scan never exceeds its concurrency window', async () => {
  let inflight = 0;
  let peak = 0;
  const tip = 12;
  const scan = new HistoryScan({
    ...makeChain(tip),
    tip,
    concurrency: 3,
    requestBlock: async () => {
      inflight++;
      peak = Math.max(peak, inflight);
      await new Promise(resolve => setTimeout(resolve, 5));
      inflight--;
      return {block: makeBlock([]), txs: []};
    },
    applyBlock: async () => {}
  });

  await scan.run();
  assert.ok(peak <= 3, `peak ${peak} exceeded the window`);
});

test('history scan retries a flaky peer request and then fails hard', async () => {
  let calls = 0;
  const tip = 1;
  const flaky = new HistoryScan({
    ...makeChain(tip),
    tip,
    concurrency: 1,
    requestBlock: async () => {
      calls++;
      if (calls === 1) throw new Error('peer reset');
      return {block: makeBlock([]), txs: []};
    },
    applyBlock: async () => {}
  });
  assert.deepEqual(await flaky.run(), {done: 2, target: 1});
  assert.equal(calls, 3);

  const broken = new HistoryScan({
    ...makeChain(tip),
    tip,
    concurrency: 1,
    maxRetries: 2,
    requestBlock: async () => { throw new Error('peer down'); },
    applyBlock: async () => {}
  });
  await assert.rejects(broken.run(), error => error instanceof ScanError && /height 0/.test(error.message));
});

test('a rejected merkle proof never reaches the wallet', async () => {
  const tip = 0;
  let applied = 0;
  const scan = new HistoryScan({
    ...makeChain(tip),
    tip,
    concurrency: 1,
    maxRetries: 1,
    requestBlock: async () => {
      const tx = makeTx(1);
      const block = {verify: () => true, getTree: () => ({matches: [Buffer.alloc(32)]})};
      return {block, txs: [tx]};
    },
    applyBlock: async () => { applied++; }
  });
  await assert.rejects(scan.run(), error => {
    assert.match(error.message, /failed at height 0/);
    assert.match(error.cause.message, /outside the merkle proof/);
    return true;
  });
  assert.equal(applied, 0);
});

test('an interrupted scan resumes from its journal instead of starting over', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transfur-scan-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const journal = createJournal(journalPath(dir));
  journal.write({next: 3, target: 5});

  const seen = [];
  const tip = 5;
  const scan = new HistoryScan({
    ...makeChain(tip),
    tip,
    concurrency: 2,
    journal,
    requestBlock: async hash => {
      const height = parseInt(hash, 16);
      seen.push(height);
      return {block: makeBlock([]), txs: []};
    },
    applyBlock: async () => {}
  });

  assert.equal(scan.resumeFrom(), 3);
  assert.deepEqual(await scan.run(), {done: tip + 1, target: tip});
  assert.deepEqual(seen, [3, 4, 5]);
  assert.equal(fs.existsSync(journalPath(dir)), false);
});

test('a journal for a taller chain is ignored', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transfur-scan-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  const journal = createJournal(journalPath(dir));
  journal.write({next: 9, target: 50});
  const scan = new HistoryScan({
    ...makeChain(4),
    tip: 4,
    journal,
    requestBlock: async () => ({block: makeBlock([]), txs: []}),
    applyBlock: async () => {}
  });
  assert.equal(scan.resumeFrom(), 0);
});

test('history scan validates its dependencies and options', () => {
  assert.throws(() => new HistoryScan({tip: 1}), TypeError);
  assert.throws(() => new HistoryScan({...makeChain(1), tip: 1, concurrency: 0,
    requestBlock: async () => {}, applyBlock: async () => {}}), TypeError);
  assert.throws(() => new HistoryScan({...makeChain(1), tip: -1,
    requestBlock: async () => {}, applyBlock: async () => {}}), TypeError);
});
