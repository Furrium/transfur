'use strict';

const fs = require('node:fs');
const path = require('node:path');

const JOURNAL_VERSION = 1;
const JOURNAL_FILENAME = 'history-scan.json';

class ScanError extends Error {
  constructor(message, cause) {
    super(message);
    this.name = 'ScanError';
    if (cause) this.cause = cause;
  }
}

// The journal lets an interrupted scan continue instead of starting over.
function createJournal(file) {
  return {
    file,
    read() {
      let text;
      try {
        text = fs.readFileSync(file, 'utf8');
      } catch (error) {
        if (error.code === 'ENOENT') return null;
        throw error;
      }
      let data;
      try {
        data = JSON.parse(text);
      } catch {
        throw new ScanError('History scan journal is unreadable.');
      }
      if (!data || data.version !== JOURNAL_VERSION
          || !Number.isSafeInteger(data.next) || data.next < 0
          || !Number.isSafeInteger(data.target) || data.target < 0) {
        throw new ScanError('History scan journal has an unexpected shape.');
      }
      return data;
    },
    write(data) {
      const temporary = `${file}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify({
        version: JOURNAL_VERSION,
        next: data.next,
        target: data.target,
        updatedAt: new Date().toISOString()
      }), {mode: 0o600});
      fs.renameSync(temporary, file);
    },
    clear() {
      try {
        fs.unlinkSync(file);
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
  };
}

function journalPath(prefix) {
  return path.join(prefix, JOURNAL_FILENAME);
}

// A recovered wallet needs the transactions it already owns, but replaying the
// shared header chain from genesis would take every other wallet offline. This
// walk uses the headers the node already stores, asks peers for one merkle block
// per height, and applies only the blocks whose filter matched. Nothing here
// touches the chain: the node keeps serving and following new blocks.
class HistoryScan {
  constructor({hashAt, headerAt, requestBlock, applyBlock, tip, concurrency = 16,
    journal = null, maxRetries = 3, onProgress = () => {}}) {
    if (typeof hashAt !== 'function' || typeof headerAt !== 'function'
        || typeof requestBlock !== 'function' || typeof applyBlock !== 'function')
      throw new TypeError('HistoryScan requires hashAt, headerAt, requestBlock and applyBlock.');
    if (!Number.isSafeInteger(tip) || tip < 0)
      throw new TypeError('HistoryScan requires a non-negative integer tip.');
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 64)
      throw new TypeError('HistoryScan concurrency must be 1-64.');
    if (!Number.isInteger(maxRetries) || maxRetries < 1 || maxRetries > 10)
      throw new TypeError('HistoryScan maxRetries must be 1-10.');
    this.hashAt = hashAt;
    this.headerAt = headerAt;
    this.requestBlock = requestBlock;
    this.applyBlock = applyBlock;
    this.tip = tip;
    this.concurrency = concurrency;
    this.journal = journal;
    this.maxRetries = maxRetries;
    this.onProgress = onProgress;
    this.aborted = false;
  }

  abort() {
    this.aborted = true;
  }

  resumeFrom() {
    const saved = this.journal ? this.journal.read() : null;
    if (!saved || saved.target > this.tip) return 0;
    return Math.min(saved.next, this.tip + 1);
  }

  // Nothing from a peer reaches the wallet database until it verifies.
  static verify(block, txs) {
    if (!block || typeof block.getTree !== 'function')
      throw new ScanError('Peer returned no merkle block.');
    const tree = block.getTree();
    if (!tree || !Array.isArray(tree.matches))
      throw new ScanError('Peer returned a merkle block without a match tree.');
    if (!Array.isArray(txs))
      throw new ScanError('Peer returned no transaction list.');
    if (tree.matches.length === 0) {
      // Nothing to reconstruct; the caller already bound this answer to the hash
      // taken from our own header chain.
      if (txs.length !== 0)
        throw new ScanError('Peer returned transactions for a block with no matches.');
      return txs;
    }
    if (typeof block.verify !== 'function' || !block.verify())
      throw new ScanError('Peer returned an invalid merkle block.');
    if (tree.matches.length !== txs.length)
      throw new ScanError('Peer returned a merkle block whose matches do not match its transactions.');
    const expected = new Set();
    for (const tx of txs) {
      if (!tx || typeof tx.hash !== 'function')
        throw new ScanError('Peer returned a transaction without a hash.');
      expected.add(tx.hash().toString('hex'));
    }
    for (const hash of tree.matches) {
      if (!expected.has(hash.toString('hex')))
        throw new ScanError('Peer returned a transaction outside the merkle proof.');
    }
    return txs;
  }

  async fetch(height) {
    const hash = await this.hashAt(height);
    if (!hash) throw new ScanError(`No header hash at height ${height}.`);
    let lastError = null;
    for (let attempt = 1; attempt <= this.maxRetries; attempt++) {
      if (this.aborted) throw new ScanError('History scan was aborted.');
      try {
        const answer = await this.requestBlock(hash);
        const txs = HistoryScan.verify(answer && answer.block, answer && answer.txs);
        const header = await this.headerAt(height);
        if (!header) throw new ScanError(`No header at height ${height}.`);
        return {header, txs};
      } catch (error) {
        lastError = error;
      }
    }
    throw new ScanError(`History scan failed at height ${height}.`, lastError);
  }

  async run() {
    const start = this.resumeFrom();
    let nextToLaunch = start;
    let nextToApply = start;
    const ready = new Map();
    const active = new Set();
    let failure = null;

    const applyReady = async () => {
      while (ready.has(nextToApply)) {
        const {header, txs} = ready.get(nextToApply);
        ready.delete(nextToApply);
        await this.applyBlock(header, txs);
        nextToApply++;
        if (this.journal) this.journal.write({next: nextToApply, target: this.tip});
        this.onProgress({done: nextToApply, target: this.tip});
      }
    };

    while (nextToApply <= this.tip) {
      if (this.aborted) throw new ScanError('History scan was aborted.');
      if (failure) throw failure;

      while (active.size < this.concurrency && nextToLaunch <= this.tip) {
        const height = nextToLaunch++;
        const task = this.fetch(height)
          .then(answer => { ready.set(height, answer); })
          .catch(error => { failure = failure || error; });
        const guarded = task.finally(() => active.delete(guarded));
        active.add(guarded);
      }

      if (active.size === 0) break;
      await Promise.race([...active]);
      await applyReady();
    }

    await Promise.allSettled([...active]);
    if (failure) throw failure;
    if (this.aborted) throw new ScanError('History scan was aborted.');
    await applyReady();
    if (nextToApply !== this.tip + 1)
      throw new ScanError(`History scan stopped at ${nextToApply - 1} of ${this.tip}.`);
    if (this.journal) this.journal.clear();
    return {done: nextToApply, target: this.tip};
  }
}

module.exports = {HistoryScan, ScanError, createJournal, journalPath, JOURNAL_VERSION, JOURNAL_FILENAME};
