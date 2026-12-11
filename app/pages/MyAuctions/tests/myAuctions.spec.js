import test from 'tape';
import reducer, {getMyAuctions} from '../../../ducks/myDomains';
import walletClient from '../../../utils/walletClient';
import {auctionPath} from '../index';

// The list exists because the wallet already knew which auctions it opened and had nowhere to
// put them: getMyNames skips names still in their auction window. These tests cover the part
// that can be checked without a chain - the store around it.

const auction = (name, state) => ({
  name,
  state,
  height: 100,
  highest: 1000000,
  stats: {hoursUntilBidding: 12},
});

const run = async (walletResult) => {
  const dispatched = [];
  const original = walletClient.getMyAuctions;
  walletClient.getMyAuctions = async () => walletResult;

  try {
    await getMyAuctions()(
      action => dispatched.push(action),
      () => ({myDomains: {isFetchingAuctions: false}}),
    );
  } finally {
    walletClient.getMyAuctions = original;
  }

  return dispatched;
};

test('a fetch starts, stores and stops', async t => {
  const auctions = [auction('alpha', 'OPENING'), auction('beta', 'BIDDING')];
  const dispatched = await run(auctions);

  t.deepEqual(
    dispatched.map(action => action.type),
    [
      'app/myDomains/fetchMyAuctionsStart',
      'app/myDomains/setMyAuctions',
      'app/myDomains/setMyAuctionsError',
      'app/myDomains/fetchMyAuctionsStop',
    ],
    'the in-flight flag brackets the read',
  );
  t.deepEqual(dispatched[1].payload, auctions, 'and the list is stored as it arrived');

  let state = reducer(undefined, {type: '@@INIT'});
  for (const action of dispatched) {
    state = reducer(state, action);
  }

  t.deepEqual(state.auctions, auctions, 'the reduced state holds the auctions');
  t.equal(state.isFetchingAuctions, false, 'and is no longer fetching');
  t.end();
});

test('an empty result is an empty list, not the previous one', async t => {
  const dispatched = await run([]);

  let state = {...reducer(undefined, {type: '@@INIT'}), auctions: [auction('stale', 'REVEAL')]};
  for (const action of dispatched) {
    state = reducer(state, action);
  }

  t.deepEqual(state.auctions, [], 'the stale list is replaced rather than kept');
  t.end();
});

test('a failed read leaves an empty list instead of a stuck spinner', async t => {
  const dispatched = [];
  const originalFetch = walletClient.getMyAuctions;
  const originalState = walletClient.getMyAuctions;
  walletClient.getMyAuctions = async () => {
    throw new Error('wallet locked');
  };

  try {
    await getMyAuctions()(
      action => dispatched.push(action),
      () => ({myDomains: {isFetchingAuctions: false}}),
    );
  } finally {
    walletClient.getMyAuctions = originalFetch;
    walletClient.getMyAuctions = originalState;
  }

  let state = reducer(undefined, {type: '@@INIT'});
  for (const action of dispatched) {
    state = reducer(state, action);
  }

  t.deepEqual(state.auctions, [], 'no half-filled list is left behind');
  t.equal(state.isFetchingAuctions, false, 'and the flag is cleared in every case');
  t.ok(state.auctionsError.includes('wallet locked'), 'and the reason is kept for the page to show');
  t.end();
});

test('the auctions do not touch the registered-name list', t => {
  const before = reducer(undefined, {type: '@@INIT'});
  const withNames = reducer(before, {
    type: 'app/myDomains/setNames',
    payload: {alpha: {name: 'alpha'}},
  });
  const after = reducer(withNames, {
    type: 'app/myDomains/setMyAuctions',
    payload: [auction('beta', 'OPENING')],
  });

  t.deepEqual(after.names, {alpha: {name: 'alpha'}}, 'registered names survive');
  t.equal(after.auctions.length, 1, 'and the auctions are kept apart');
  t.end();
});

test('a row opens the auction, not the management page', t => {
  // Both name routes exist and only one of them can show a name this wallet does not own yet:
  // /domain carries the bid panel, /domain_manager is for names already registered to it.
  t.equal(auctionPath('furrium'), '/domain/furrium', 'the auction page');

  t.notEqual(auctionPath('furrium'), '/domain_manager/furrium', 'and not the management page');
  t.ok(auctionPath('furrium').startsWith('/domain/'), 'which is the route the auction page is mounted on');
  t.end();
});
