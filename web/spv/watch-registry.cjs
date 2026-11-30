'use strict';

const crypto = require('node:crypto');
const Address = require('hsd/lib/primitives/address');
const Network = require('hsd/lib/protocol/network');
const HDPrivateKey = require('hsd/lib/hd/private');
const HDPublicKey = require('hsd/lib/hd/public');

const NETWORK = Network.get('main');
const MAX_ADDRESSES = 6;
const MAX_WALLETS = 8;

class WatchError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function parseWatchAddresses(value) {
  if (!Array.isArray(value) || value.length !== MAX_ADDRESSES
      || value.some(address => typeof address !== 'string' || address.length > 90)) {
    throw new WatchError(400, 'Expected exactly six watch-only payment addresses.');
  }
  let parsed;
  try {
    parsed = value.map(text => Address.fromString(text, NETWORK));
  } catch {
    throw new WatchError(400, 'Invalid mainnet payment address.');
  }
  if (parsed.some((address, i) => (!address.isPubkeyhash() && !address.isScripthash())
      || value[i] !== address.toString(NETWORK))
      || new Set(value).size !== MAX_ADDRESSES) {
    throw new WatchError(400, 'Watch addresses must be unique canonical mainnet payment addresses.');
  }
  return parsed;
}

function addressSetID(addresses) {
  const canonical = addresses.map(address => address.toString(NETWORK)).sort();
  return `watch-${crypto.createHash('sha256').update(canonical.join('\n')).digest('hex').slice(0, 34)}`;
}

function createEphemeralAccountKey() {
  const seed = crypto.randomBytes(32);
  let master;
  let account;
  try {
    master = HDPrivateKey.fromSeed(seed, NETWORK);
    account = master.deriveAccount(44, NETWORK.keyPrefix.coinType, 0);
    // toPublic() shares key buffers with the private object; round-trip a public
    // serialization before cleansing the ephemeral private derivation.
    return HDPublicKey.fromBase58(account.toPublic().xpubkey(NETWORK), NETWORK);
  } finally {
    seed.fill(0);
    account?.destroy();
    master?.destroy();
  }
}

class WatchRegistry {
  constructor({node, wdb, maxWallets = MAX_WALLETS, scanner = null}) {
    if (!node?.spv || !wdb || !Number.isInteger(maxWallets) || maxWallets < 1 || maxWallets > 64)
      throw new TypeError('WatchRegistry requires an embedded SPV node and bounded wallet database.');
    this.node = node;
    this.wdb = wdb;
    this.maxWallets = maxWallets;
    // Optional rewind-free history scanner. When absent the registry falls back
    // to WalletDB's genesis replay, which rewinds the shared SPV header chain.
    this.scanner = scanner;
    this.wallets = new Map();
    this.enrollment = Promise.resolve();
    // One wallet at a time may replay history; everyone else keeps serving the
    // balance they had when the replay started instead of a shared "syncing".
    this.activeScan = null;
  }

  async enroll(body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)
        || !Object.hasOwn(body, 'addresses')
        || Object.keys(body).some(key => key !== 'addresses' && key !== 'history')) {
      throw new WatchError(400, 'Expected a six-address watch list and an optional history mode.');
    }
    const history = body.history === undefined ? 'full' : body.history;
    if (history !== 'full' && history !== 'none') {
      throw new WatchError(400, 'History mode must be full or none.');
    }
    const addresses = parseWatchAddresses(body.addresses);
    const id = addressSetID(addresses);
    const canonical = addresses.map(address => address.toString(NETWORK)).sort();

    // Serialize creation/imports so overlapping requests cannot partially enroll
    // the same wallet or exceed the configured disk/scan bound.
    const operation = this.enrollment.then(() => this._enroll(id, canonical, addresses, history));
    this.enrollment = operation.catch(() => {});
    return operation;
  }

  async _enroll(id, canonical, addresses, history = 'full') {
    let record = this.wallets.get(id);
    if (record) {
      if (record.addresses.join('\n') !== canonical.join('\n'))
        throw new WatchError(409, 'Wallet identifier does not match its watch addresses.');
      if (record.scanError || this.wdb.bobRescanState?.status === 'failed') {
        record.scanError = null;
        void this.wdb.rescan(0, {requestId: crypto.randomBytes(16).toString('hex')}).catch(error => {
          record.scanError = error;
          console.error('SPV watch-only rescan retry failed:', error.message);
        });
      }
      return this.status(record);
    }

    // A replay owns WalletDB's height; creating a wallet now would start it at
    // an unusable height, so only already-enrolled wallets may be served.
    if (this.activeScan)
      throw new WatchError(503, 'A history replay is running; try again shortly.');
    const wallet = await this.wdb.get(id);
    let created = false;
    let instance = wallet;
    if (!instance) {
      const saved = await this.wdb.getWallets();
      const count = saved.filter(walletID => walletID.startsWith('watch-')).length;
      if (count >= this.maxWallets)
        throw new WatchError(429, 'The watch-only wallet limit has been reached.');
      instance = await this.wdb.create({id, watchOnly: true, accountKey: createEphemeralAccountKey()});
      created = true;
    }

    try {
      for (const address of addresses) {
        if (await instance.getPath(address)) continue;
        await instance.importAddress(0, address);
      }
      // An SPV rescan rewinds the shared header chain to genesis and replays it,
      // so it must never run for a wallet that cannot have past history. A
      // freshly created wallet only ever sees future blocks, and a wallet that
      // already exists on disk keeps the history its WalletDB indexed earlier.
      const skipScan = !created || history === 'none';
      record = {
        id,
        addresses: canonical,
        wallet: instance,
        scanError: null,
        scanSkipped: skipScan
      };
      this.wallets.set(id, record);
      if (!skipScan && this.scanner) {
        // Everything enrolled so far is at the current tip, so each of those
        // wallets can keep answering with the height it already reached.
        const frozenHeight = Number.isSafeInteger(this.wdb.height) && this.wdb.height >= 0
          ? this.wdb.height : 0;
        for (const other of this.wallets.values()) {
          if (other === record) continue;
          other.servingHeight = frozenHeight;
          other.everReady = true;
        }
        this.activeScan = {id, tip: this.node.chain.height};
        record.historyScan = this.scanner();
        void record.historyScan.run({from: 0, tip: this.node.chain.height})
          .then(() => { record.historyComplete = true; })
          .catch(error => {
            record.scanError = error;
            console.error('SPV rewind-free history scan failed:', error.message);
          })
          .finally(() => {
            this.activeScan = null;
            for (const other of this.wallets.values()) delete other.servingHeight;
          });
      } else if (!skipScan) {
        const requestId = crypto.randomBytes(16).toString('hex');
        void this.wdb.rescan(0, {requestId}).catch(error => {
          record.scanError = error;
          console.error('SPV watch-only rescan failed:', error.message);
        });
      }
      return this.status(record);
    } catch (error) {
      if (created) this.wallets.delete(id);
      throw error;
    }
  }

  resolve(walletId) {
    if (typeof walletId !== 'string' || !/^watch-[a-f0-9]{34}$/.test(walletId))
      throw new WatchError(400, 'A valid wallet identifier is required.');
    const record = this.wallets.get(walletId);
    if (!record) throw new WatchError(404, 'Watch-only wallet is not enrolled.');
    return record;
  }

  async status(record) {
    const active = this.activeScan;
    if (active && active.id !== record.id) {
      const height = Number.isSafeInteger(record.servingHeight)
        ? record.servingHeight : active.tip;
      const ready = this.node.chain.synced === true
        && this.node.pool?.connected === true
        && record.everReady === true
        && !record.scanError;
      return {
        network: 'main',
        walletId: record.id,
        status: ready ? 'ready' : 'waiting',
        height,
        target: null
      };
    }
    const state = this.wdb.bobRescanState || {};
    const tip = Number.isSafeInteger(this.node.chain.height) && this.node.chain.height >= 0
      ? this.node.chain.height : 0;
    const walletTip = Number.isSafeInteger(this.wdb.height) && this.wdb.height >= 0
      ? this.wdb.height : 0;
    // hsd's SPVPool keeps `syncing` true for the life of the process: the chain
    // 'full' event calls pool.sync(), and stopSync() is never invoked. Readiness
    // must therefore come from chain.synced, not from pool.syncing.
    const synchronized = this.node.chain.synced === true
      && this.node.pool?.connected === true
      && walletTip >= tip;
    const scanComplete = record.scanSkipped === true
      || record.historyComplete === true
      || (state.ready === true && state.status === 'complete');
    const ready = !record.scanError && scanComplete && synchronized;
    if (!active) {
      record.everReady = ready;
      if (ready) record.servingHeight = walletTip;
    }
    // A wallet that never requested a replay has no local scan state; report
    // the chain catch-up instead of a scan that is not running.
    const scanning = record.historyScan && record.historyComplete !== true
      && !record.scanError;
    const scanStatus = record.scanSkipped === true ? 'complete'
      : scanning ? 'scanning' : state.status;
    const scanProgress = record.historyScan && record.historyScan.progress;
    return {
      network: 'main',
      walletId: record.id,
      status: ready ? 'ready' : (scanStatus === 'scanning' || scanStatus === 'waiting' ? scanStatus : 'waiting'),
      height: walletTip,
      target: scanProgress && Number.isSafeInteger(scanProgress.target)
        ? scanProgress.target
        : (state.target == null ? null : state.target),
    };
  }

  async getWallet(walletId) {
    return this.resolve(walletId).wallet;
  }

  async getAddress(walletId, text) {
    const record = this.resolve(walletId);
    const address = Address.fromString(text, NETWORK);
    const canonical = address.toString(NETWORK);
    if (!record.addresses.includes(canonical))
      throw new WatchError(403, 'Address is not enrolled for this watch-only wallet.');
    return {record, address, wallet: record.wallet};
  }
}

module.exports = {MAX_ADDRESSES, MAX_WALLETS, WatchError, WatchRegistry, parseWatchAddresses};
