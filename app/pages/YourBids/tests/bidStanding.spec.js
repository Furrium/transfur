import test from 'tape';
import {bidStanding, highestLocked} from '../BidHighest';

// The bids table only ever showed this wallet's own amount, so "am I still winning" could not
// be answered from it. These are the four answers the new column can give.

test('no revealed bid is not the same as losing', t => {
  // A name with no revealed bid, or a name still in its sealed bidding period, must not read
  // as "somebody beat you".
  t.equal(bidStanding(0, 1000), 'none');
  t.equal(bidStanding(undefined, 1000), 'none');
  t.equal(bidStanding(null, 1000), 'none');
  t.end();
});

test('the higher bid leads', t => {
  t.equal(bidStanding(1000, 2000), 'leading');
  t.equal(bidStanding(2000, 1000), 'outbid');
  t.end();
});

test('equal bids tie rather than one of them winning', t => {
  t.equal(bidStanding(1500, 1500), 'tied');
  t.equal(bidStanding('1500', '1500'), 'tied', 'string amounts compare as numbers');
  t.end();
});

test('amounts are compared as numbers, not as text', t => {
  // Ten thousand must beat nine thousand even though "10000" sorts before "9000".
  t.equal(bidStanding(9000, 10000), 'leading');
  t.equal(bidStanding('9000', '10000'), 'leading');
  t.end();
});

test('a bid of zero never claims the lead over a real one', t => {
  t.equal(bidStanding(500, 0), 'outbid');
  t.equal(bidStanding(500, undefined), 'outbid');
  t.end();
});

test('the bids table reads the same locked amount out of the auction', t => {
  // Two copies of this exist - one where the list is built in the main process, one where the
  // bids table reads an auction directly - so both are pinned to the same rule.
  t.equal(highestLocked([{value: 10}, {value: 30}]), 30);
  t.equal(highestLocked([]), 0);
  t.equal(highestLocked(null), 0);
  t.end();
});
