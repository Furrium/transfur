'use strict';

const {HistoryScan, ScanError, createJournal} = require('./history-scan.cjs');

// Bridges a rewind-free history scan onto WalletDB. WalletDB applies blocks in
// height order and treats any gap as "rescan from here", which on an SPV node
// rewinds the shared header chain. The scan therefore replays history from
// `from` while live block connects are queued, then drains that queue in order.
class ScanRunner {
  constructor({wdb, hashAt, headerAt, requestBlock, journalFile = null,
    concurrency = 12, log = console}) {
    if (!wdb || !wdb.state || typeof wdb.rescanBlock !== 'function'
        || typeof wdb.txLock?.lock !== 'function')
      throw new TypeError('ScanRunner requires an open WalletDB.');
    this.wdb = wdb;
    this.hashAt = hashAt;
    this.headerAt = headerAt;
    this.requestBlock = requestBlock;
    this.journal = journalFile ? createJournal(journalFile) : null;
    this.concurrency = concurrency;
    this.log = log;
    this.frozen = false;
    this.queue = [];
    this.progress = {done: 0, target: 0, phase: 'idle'};
    this.failure = null;
  }

  freeze() {
    if (this.frozen) return;
    this.originalAddBlock = this.wdb.addBlock.bind(this.wdb);
    const self = this;
    this.wdb.addBlock = async function addBlock(entry, txs) {
      if (self.frozen) {
        self.queue.push({entry, txs});
        return;
      }
      return self.originalAddBlock(entry, txs);
    };
    this.frozen = true;
  }

  unfreeze() {
    if (!this.frozen) return;
    this.frozen = false;
    if (this.originalAddBlock) {
      this.wdb.addBlock = this.originalAddBlock;
      this.originalAddBlock = null;
    }
  }

  async applyBlock(header, txs) {
    const unlock = await this.wdb.txLock.lock();
    try {
      await this.wdb.rescanBlock(header, txs);
    } finally {
      unlock();
    }
  }

  // Applies queued live blocks that continue the wallet's height. A gap means
  // the wallet would ask for a chain rescan, so it is reported instead of
  // silently triggering a rewind.
  async drain() {
    const queued = this.queue.splice(0).sort((a, b) => a.entry.height - b.entry.height);
    for (const {entry, txs} of queued) {
      if (entry.height <= this.wdb.state.height) continue;
      if (entry.height !== this.wdb.state.height + 1) {
        throw new ScanError(`Cannot replay block ${entry.height} over state ${this.wdb.state.height}.`);
      }
      // Live blocks go through the normal addBlock path: rescanBlock refuses to
      // run outside rescanning mode.
      await this.originalAddBlock(entry, txs);
    }
    return queued.length;
  }

  async run({from = 0, tip}) {
    this.freeze();
    const savedRescanning = this.wdb.rescanning;
    const savedHeight = this.wdb.state.height;
    this.wdb.rescanning = true;
    this.wdb.state.height = from - 1;
    this.wdb.height = from - 1;
    this.progress = {done: from, target: tip, phase: 'scanning'};
    const scan = new HistoryScan({
      hashAt: this.hashAt,
      headerAt: this.headerAt,
      requestBlock: this.requestBlock,
      applyBlock: (header, txs) => this.applyBlock(header, txs, tip),
      tip,
      concurrency: this.concurrency,
      journal: this.journal,
      onProgress: progress => {
        this.progress = {done: progress.done, target: progress.target, phase: 'scanning'};
      }
    });
    try {
      const result = await scan.run();
      this.wdb.rescanning = false;
      this.progress = {done: result.done, target: result.target, phase: 'catching-up'};
      await this.drain();
      this.progress = {done: result.done, target: result.target, phase: 'complete'};
      this.unfreeze();
      return result;
    } catch (error) {
      this.failure = error;
      this.wdb.rescanning = savedRescanning;
      this.progress = {done: this.wdb.state.height, target: tip, phase: 'failed'};
      this.unfreeze();
      // Leave the wallet at the height it reached; the owner decides how to
      // recover rather than silently rewinding the chain here.
      this.log.error('Rewind-free history scan failed:', error.message);
      this.log.error('WalletDB state was left at height', savedHeight, '->', this.wdb.state.height);
      throw error;
    }
  }
}

module.exports = {ScanRunner};
