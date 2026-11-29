'use strict';

process.env.TRANSFUR_WEB_NETWORK = 'main';

const assert = require('node:assert/strict');
const http = require('node:http');
const {test} = require('node:test');
const Network = require('hsd/lib/protocol/network');
const Address = require('hsd/lib/primitives/address');
const Coin = require('hsd/lib/primitives/coin');
const KeyRing = require('hsd/lib/primitives/keyring');
const MTX = require('hsd/lib/primitives/mtx');
const {startGateway} = require('../gateway.cjs');

function request(origin, target, {method = 'GET', headers = {}, body} = {}) {
  const requestHeaders = {...headers};
  if (body !== undefined && !requestHeaders['Content-Type'] && !requestHeaders['content-type'])
    requestHeaders['Content-Type'] = 'application/json';
  return new Promise((resolve, reject) => {
    const req = http.request(origin, {path: target, method, headers: requestHeaders}, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('error', reject);
      res.on('end', () => resolve({status: res.statusCode, body: Buffer.concat(chunks).toString('utf8')}));
    });
    req.on('error', reject);
    if (body !== undefined) req.write(JSON.stringify(body));
    req.end();
  });
}

test('SPV gateway exposes watch enrollment and withholds coins/history until scan readiness', async t => {
  const address = Address.fromHash(Buffer.alloc(20, 7), 0).toString('main');
  const walletId = `watch-${'a'.repeat(34)}`;
  let coinIndexLimit = 0;
  let overCoinLimit = false;
  let revokeReadinessOnLock = false;
  let historyReads = 0;
  let historyLimit = 0;
  let ready = false;
  const node = {
    opened: true,
    spv: true,
    network: Network.get('main'),
    chain: {height: 100, synced: false, locker: {async lock() { return () => {}; }}},
    pool: {connected: true, syncing: true}
  };
  const record = {id: walletId, wallet: {
    txdb: {
      bucket: {async keys(options) {
        coinIndexLimit = options.limit;
        return overCoinLimit ? Array.from({length: options.limit}, () => ({})) : [];
      }},
      async getCredit() { return null; }
    },
    async getLast(account, limit) { historyReads++; historyLimit = limit; assert.equal(account, 0); return []; },
    async toDetails(records) { return records; }
  }};
  const walletService = {
    node,
    wdb: {txLock: {async lock() {
      if (revokeReadinessOnLock) {
        ready = false;
        revokeReadinessOnLock = false;
      }
      return () => {};
    }}},
    async enroll(body) {
      assert.deepEqual(Object.keys(body), ['addresses']);
      assert.equal(body.addresses.length, 6);
      return {network: 'main', walletId, status: 'waiting', height: 0, target: null};
    },
    resolve(id) {
      assert.equal(id, walletId);
      return record;
    },
    async status() { return {status: ready ? 'ready' : 'waiting'}; },
    async getAddress(_id, text) { return {address: Address.fromString(text, 'main')}; }
  };
  const service = await startGateway({node, walletService, port: 0, distDir: __dirname});
  t.after(() => service.close());

  const enrolled = await request(service.origin, '/api/watch', {
    method: 'POST', body: {addresses: Array.from({length: 6}, (_, i) =>
      Address.fromHash(Buffer.alloc(20, i + 1), 0).toString('main'))}
  });
  assert.equal(enrolled.status, 200);
  assert.equal(JSON.parse(enrolled.body).status, 'waiting');

  const headers = {'X-Wallet-ID': walletId};
  for (const endpoint of ['/api/coins', '/api/history']) {
    const result = await request(service.origin,
      `${endpoint}?address=${encodeURIComponent(address)}`, {headers});
    assert.equal(result.status, 503);
    assert.match(JSON.parse(result.body).error, /still syncing/);
  }
  assert.equal(coinIndexLimit, 0);
  assert.equal(historyReads, 0);

  ready = true;
  revokeReadinessOnLock = true;
  const racedCoins = await request(service.origin,
    `/api/coins?address=${encodeURIComponent(address)}`, {headers});
  assert.equal(racedCoins.status, 503);
  assert.equal(coinIndexLimit, 0);

  ready = true;
  const coins = await request(service.origin,
    `/api/coins?address=${encodeURIComponent(address)}`, {headers});
  assert.equal(coins.status, 200);
  assert.deepEqual(JSON.parse(coins.body).coins, []);
  assert.equal(coinIndexLimit, 4097);
  overCoinLimit = true;
  const cappedCoins = await request(service.origin,
    `/api/coins?address=${encodeURIComponent(address)}`, {headers});
  assert.equal(cappedCoins.status, 413);
  assert.match(JSON.parse(cappedCoins.body).error, /safe SPV coin-history limit/);
  overCoinLimit = false;

  const history = await request(service.origin,
    `/api/history?address=${encodeURIComponent(address)}`, {headers});
  assert.equal(history.status, 200);
  assert.deepEqual(JSON.parse(history.body).transactions, []);
  assert.equal(historyLimit, 129);
  assert.equal(historyReads, 1);
});

test('gateway refuses wildcard or non-Tailscale network binds', async () => {
  const node = {opened: true, spv: true, network: Network.get('main')};
  await assert.rejects(startGateway({node, host: '0.0.0.0', port: 0}), /IPv4 Tailscale address/);
  await assert.rejects(startGateway({node, host: '192.168.1.20', port: 0}), /IPv4 Tailscale address/);
});

test('SPV transaction route reports only a relay attempt from synthetic data', async t => {
  const walletId = `watch-${'b'.repeat(34)}`;
  const key = KeyRing.generate();
  const recipient = KeyRing.generate().getAddress();
  const address = key.getAddress();
  const coin = Coin.fromJSON({
    version: 0,
    hash: '42'.repeat(32),
    index: 0,
    height: 50,
    value: 1_000_000,
    coinbase: false,
    address: address.toString('main')
  }, 'main');
  const mtx = new MTX();
  mtx.addCoin(coin);
  mtx.addOutput(recipient, 500_000);
  mtx.addOutput(address, 490_000);
  assert.equal(mtx.sign(key), 1);
  const tx = mtx.toTX();
  const relayed = [];
  const node = {
    opened: true,
    spv: true,
    network: Network.get('main'),
    chain: {height: 100, locker: {async lock() { return () => {}; }}},
    pool: {connected: true, syncing: false},
    async sendTX(transaction) { relayed.push(transaction.txid()); }
  };
  const record = {id: walletId, addresses: [address.toString('main')], wallet: {
    txdb: {async getCredit(hash, index) {
      assert.equal(hash.toString('hex'), coin.hash.toString('hex'));
      assert.equal(index, coin.index);
      return {spent: false, coin};
    }}
  }};
  const walletService = {
    node,
    wdb: {txLock: {async lock() { return () => {}; }}},
    resolve(id) { assert.equal(id, walletId); return record; },
    async status() { return {status: 'ready'}; }
  };
  const service = await startGateway({node, walletService, port: 0, distDir: __dirname});
  t.after(() => service.close());

  const reply = await request(service.origin, '/api/transactions', {
    method: 'POST', headers: {'X-Wallet-ID': walletId}, body: {hex: tx.encode().toString('hex')}
  });
  assert.equal(reply.status, 200, reply.body);
  assert.deepEqual(JSON.parse(reply.body), {txid: tx.txid(), status: 'broadcast_attempted'});
  assert.deepEqual(relayed, [tx.txid()]);
});
