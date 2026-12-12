import test from 'tape';
import {collectOpenedAuctions, highestLocked, openedThisAuction} from '../openedAuctions';

const rules = require('hsd/lib/covenants/rules');

// The name's owner output cannot answer "did I open this": hsd leaves it null until the first
// bid and moves it to the highest bidder afterwards. The OPEN transaction is the only record,
// so the scan that finds it is worth testing on its own.

const covenant = (type, name) => ({
  type,
  get: () => Buffer.from(name, 'utf8'),
});

const txWith = (name, {height = 100, type = rules.types.OPEN} = {}) => ({
  height,
  outputs: [{covenant: covenant(type, name)}],
});

test('history records wrap the transaction, and the wrapper is what arrives', t => {
  // txdb.getTX returns a TXRecord: the transaction lives in .tx and the block height is on the
  // record. Reading .outputs straight off the record matched nothing, silently, for every name.
  const openedAt = collectOpenedAuctions([
    {height: 55, tx: {outputs: [{covenant: covenant(rules.types.OPEN, 'alpha')}]}},
  ]);

  t.equal(openedAt.size, 1, 'a wrapped transaction is scanned');
  t.equal(openedAt.get(rules.hashName('alpha').toString('hex')), 55, 'and the record height is used');
  t.end();
});

test('the record height wins over a height on the transaction itself', t => {
  const openedAt = collectOpenedAuctions([
    {height: 10, tx: {height: 99, outputs: [{covenant: covenant(rules.types.OPEN, 'alpha')}]}},
  ]);

  t.equal(openedAt.get(rules.hashName('alpha').toString('hex')), 10, 'the record is authoritative');
  t.end();
});

test('an OPEN records the height that started the auction', t => {
  const openedAt = collectOpenedAuctions([txWith('alpha', {height: 42})]);

  t.equal(openedAt.size, 1, 'one name is recorded');
  t.equal(openedAt.get(rules.hashName('alpha').toString('hex')), 42, 'with its open height');
  t.end();
});

test('only OPEN counts, not the covenants that follow it', t => {
  const openedAt = collectOpenedAuctions([
    txWith('alpha', {type: rules.types.BID}),
    txWith('beta', {type: rules.types.REGISTER}),
    txWith('gamma', {type: rules.types.UPDATE}),
  ]);

  t.equal(openedAt.size, 0, 'bidding on or registering a name is not opening it');
  t.end();
});

test('a pending open is kept as the newest attempt', t => {
  const openedAt = collectOpenedAuctions([
    txWith('alpha', {height: 100}),
    txWith('alpha', {height: -1}),
  ]);

  t.equal(openedAt.get(rules.hashName('alpha').toString('hex')), -1, 'unmined beats mined');
  t.end();
});

test('a mined open does not replace a pending one', t => {
  const openedAt = collectOpenedAuctions([
    txWith('alpha', {height: -1}),
    txWith('alpha', {height: 200}),
  ]);

  t.equal(openedAt.get(rules.hashName('alpha').toString('hex')), -1, 'order in history does not matter');
  t.end();
});

test('a later open replaces an earlier one', t => {
  const openedAt = collectOpenedAuctions([
    txWith('alpha', {height: 100}),
    txWith('alpha', {height: 300}),
    txWith('alpha', {height: 200}),
  ]);

  t.equal(openedAt.get(rules.hashName('alpha').toString('hex')), 300, 'the most recent height wins');
  t.end();
});

test('transactions without outputs or covenants are ignored', t => {
  const openedAt = collectOpenedAuctions([
    null,
    {},
    {height: 1},
    {height: 1, outputs: []},
    {height: 1, outputs: [{}]},
    {height: 1, outputs: [{covenant: null}]},
    txWith('alpha', {height: 7}),
  ]);

  t.equal(openedAt.size, 1, 'only the usable transaction contributes');
  t.equal(openedAt.get(rules.hashName('alpha').toString('hex')), 7);
  t.end();
});

test('an empty history is an empty map', t => {
  t.equal(collectOpenedAuctions([]).size, 0);
  t.equal(collectOpenedAuctions(undefined).size, 0);
  t.end();
});

test('the open has to belong to the auction that is running now', t => {
  t.equal(openedThisAuction(100, 100), true, 'the same open, the same auction');
  t.equal(openedThisAuction(100, 200), false, 'a reopened name is not mine any more');
  t.equal(openedThisAuction(-1, 200), true, 'an unmined open is the current attempt');
  t.equal(openedThisAuction(undefined, 100), false, 'never opened, never listed');
  t.equal(openedThisAuction(null, 100), false, 'and null is not a height');
  t.end();
});

test('the highest locked amount is public while the winner is not', t => {
  // Bids are sealed only in the sense that the winner is undecided: every BID covenant locks
  // its amount in an output, so the money on the table is visible from the first mined bid.
  t.equal(highestLocked([{value: 100}, {value: 250}, {value: 75}]), 250, 'the largest lockup');
  t.equal(highestLocked([{value: '400'}]), 400, 'amounts arrive as strings');
  t.equal(highestLocked([]), 0, 'no bids, no money');
  t.equal(highestLocked(undefined), 0, 'and no auction is not a crash');
  t.equal(highestLocked([{}, {value: null}, {value: 50}]), 50, 'malformed entries are skipped');
  t.end();
});
