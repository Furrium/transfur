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
  const historyBody = JSON.parse(history.body);
  assert.deepEqual(historyBody.transactions, []);
  // An empty page must not carry `truncated: false`: the browser rejects it.
  assert.equal(Object.hasOwn(historyBody, 'truncated'), false);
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

test('SPV history rows are normalized to the browser contract', async t => {
  const Output = require('hsd/lib/primitives/output');
  const address = Address.fromHash(Buffer.alloc(20, 9), 0).toString('main');
  const walletId = `watch-${'c'.repeat(34)}`;
  const parsed = Address.fromString(address, 'main');
  const output = new Output({address: parsed, value: 5000});
  const details = [{
    hash: Buffer.from('ab'.repeat(32), 'hex'),
    tx: {isCoinbase: () => true, inputs: []},
    height: 50,
    time: null,
    mtime: 1_700_000_000_000,
    outputs: [output]
  }, {
    hash: Buffer.from('cd'.repeat(32), 'hex'),
    tx: {isCoinbase: () => false, inputs: []},
    height: 101,
    time: 0,
    mtime: 0,
    outputs: [output]
  }, {
    hash: Buffer.from('ef'.repeat(32), 'hex'),
    tx: {isCoinbase: () => false, inputs: []},
    height: 999,
    time: 1_700_000_000_001,
    mtime: 1_700_000_000_001,
    outputs: [output]
  }];
  const node = {
    opened: true,
    spv: true,
    network: Network.get('main'),
    chain: {height: 100, synced: true, locker: {async lock() { return () => {}; }}},
    pool: {connected: true, syncing: true}
  };
  const record = {id: walletId, wallet: {
    txdb: {
      bucket: {async keys() { return []; }},
      async getCredit() { return null; },
      async getSpentCoins() { return []; }
    },
    async getLast() { return details; },
    async toDetails(records) { return records; }
  }};
  const walletService = {
    node,
    wdb: {txLock: {async lock() { return () => {}; }}},
    resolve() { return record; },
    async status() { return {status: 'ready'}; },
    async getAddress() { return {address: parsed}; }
  };
  const service = await startGateway({node, walletService, port: 0, distDir: __dirname});
  t.after(() => service.close());

  const result = await request(service.origin,
    `/api/history?address=${encodeURIComponent(address)}`, {headers: {'X-Wallet-ID': walletId}});
  assert.equal(result.status, 200);
  const body = JSON.parse(result.body);
  assert.equal(body.height, 100);
  // The one-block race is clamped to the reported tip, an impossible height is
  // dropped, and a missing time falls back to the wallet mtime.
  assert.equal(body.transactions.length, 2);
  const byTxid = new Map(body.transactions.map(row => [row.txid, row]));
  assert.deepEqual([...byTxid.keys()].sort(), [('ab'.repeat(32)), ('cd'.repeat(32))].sort());
  assert.equal(byTxid.get('ab'.repeat(32)).height, 50);
  assert.equal(byTxid.get('ab'.repeat(32)).time, 1_700_000_000_000);
  assert.equal(byTxid.get('cd'.repeat(32)).height, 100);
  assert.ok(Number.isSafeInteger(byTxid.get('cd'.repeat(32)).time));
  assert.equal(byTxid.get('ab'.repeat(32)).coinbase, true);
  assert.deepEqual(byTxid.get('ab'.repeat(32)).inputs, []);
  assert.equal(byTxid.get('cd'.repeat(32)).coinbase, false);
  for (const row of body.transactions) assert.equal(row.outputs[0].address, address);
});
