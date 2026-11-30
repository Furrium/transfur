'use strict';

const {ScanError} = require('./history-scan.cjs');

// hsd only understands merkle blocks that extend the chain tip: the pool feeds
// every one it receives into chain.addBlock. A historical scan needs the same
// packets for blocks that are already deep in the chain, so this adapter claims
// the ones it asked for and lets hsd handle everything else untouched.
class MerkleRequester {
  constructor({pool, timeoutMs = 20_000, onWarning = () => {}}) {
    if (!pool || typeof pool._handleMerkleBlock !== 'function'
        || typeof pool._handleTX !== 'function')
      throw new TypeError('MerkleRequester requires an hsd peer pool.');
    this.pool = pool;
    this.timeoutMs = timeoutMs;
    this.onWarning = onWarning;
    this.pending = new Map();
    this.installed = false;
    this.originalMerkle = null;
    this.originalTX = null;
  }

  install() {
    if (this.installed) return this;
    const self = this;
    const pool = this.pool;
    this.originalMerkle = pool._handleMerkleBlock;
    this.originalTX = pool._handleTX;
    pool._handleMerkleBlock = async function handleMerkleBlock(peer, packet) {
      if (self.captureMerkle(packet)) return;
      return self.originalMerkle.call(this, peer, packet);
    };
    pool._handleTX = async function handleTX(peer, packet) {
      if (self.captureTX(packet)) return;
      return self.originalTX.call(this, peer, packet);
    };
    this.installed = true;
    return this;
  }

  uninstall() {
    if (!this.installed) return;
    this.pool._handleMerkleBlock = this.originalMerkle;
    this.pool._handleTX = this.originalTX;
    this.installed = false;
    for (const entry of [...this.pending.values()])
      this.fail(entry, new ScanError('Merkle requester was uninstalled.'));
  }

  captureMerkle(packet) {
    const block = packet && packet.block;
    if (!block || typeof block.hash !== 'function') return false;
    const key = block.hash().toString('hex');
    const entry = this.pending.get(key);
    if (!entry) return false;
    const tree = typeof block.getTree === 'function' ? block.getTree() : null;
    const matches = tree && Array.isArray(tree.matches) ? tree.matches.length : 0;
    // A block with no matches carries no reconstructable root. It is still bound
    // to the hash we asked for, so an altered header cannot be substituted here.
    if (matches > 0 && !block.verify()) {
      this.fail(entry, new ScanError('Peer returned an invalid merkle block.'));
      return true;
    }
    entry.block = block;
    entry.need = matches;
    entry.txs = [];
    if (entry.need === 0) this.finish(entry);
    return true;
  }

  captureTX(packet) {
    const tx = packet && packet.tx;
    if (!tx || typeof tx.hash !== 'function') return false;
    const hash = tx.hash();
    for (const entry of this.pending.values()) {
      if (!entry.block || !entry.hash.equals(entry.block.hash())) continue;
      if (!entry.block.hasTX(hash)) continue;
      entry.txs.push(tx);
      if (--entry.need === 0) this.finish(entry);
      return true;
    }
    return false;
  }

  release(entry) {
    clearTimeout(entry.timer);
    this.pending.delete(entry.key);
    const peer = entry.peer;
    if (peer && peer.blockMap && typeof peer.blockMap.delete === 'function')
      peer.blockMap.delete(entry.hash);
  }

  finish(entry) {
    this.release(entry);
    entry.resolve({block: entry.block, txs: entry.txs});
  }

  fail(entry, error) {
    this.release(entry);
    entry.reject(error);
  }

  // Prefer an idle peer, but an SPV node keeps its loader marked as syncing for
  // the life of the connection, so fall back to it rather than failing.
  peerFor() {
    const peers = this.pool.peers;
    let fallback = null;
    for (let peer = peers.head(); peer; peer = peer.next) {
      if (!peer || peer.destroyed) continue;
      if (peer.blockMap && peer.blockMap.size >= 500) continue;
      if (!peer.syncing) return peer;
      fallback = fallback || peer;
    }
    return fallback;
  }

  request(hash) {
    if (!this.installed) return Promise.reject(new ScanError('Merkle requester is not installed.'));
    if (!Buffer.isBuffer(hash) || hash.length !== 32)
      return Promise.reject(new TypeError('MerkleRequester needs a 32-byte block hash.'));
    const key = hash.toString('hex');
    if (this.pending.has(key))
      return Promise.reject(new ScanError(`Already waiting for block ${key}.`));
    const peer = this.peerFor();
    if (!peer) return Promise.reject(new ScanError('No peer is available for a history request.'));
    return new Promise((resolve, reject) => {
      const entry = {key, hash, peer, resolve, reject, block: null, txs: [], need: 0, timer: null};
      entry.timer = setTimeout(() => {
        this.fail(entry, new ScanError(`Timed out waiting for block ${key}.`));
      }, this.timeoutMs);
      entry.timer.unref?.();
      this.pending.set(key, entry);
      try {
        peer.getBlock([hash]);
      } catch (error) {
        this.fail(entry, new ScanError(`Could not request block ${key}.`, error));
      }
    });
  }
}

module.exports = {MerkleRequester};
