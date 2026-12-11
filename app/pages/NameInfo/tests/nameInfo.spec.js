import test from 'tape';
import {ownerOutpoint, STATE_LABEL} from '../index';

// The read-only page exists because "view details" used to lead to the management screen. The
// two things worth asserting are the ones a reader will judge it on: that a name state maps to
// a word, and that an owner outpoint stays one line.

test('an outpoint is shortened, not printed', t => {
  const hash = 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90';

  t.equal(
    ownerOutpoint({hash, index: 0}),
    'a1b2c3d4…8f90:0',
    'eight leading characters, four trailing, then the output index',
  );
  t.ok(ownerOutpoint({hash, index: 3}).endsWith(':3'), 'the index is the outpoint, not decoration');
  t.end();
});

test('no owner is null, not an empty string', t => {
  // A name nobody has registered has no owner output at all; the page has to say so rather
  // than print a zero address.
  t.equal(ownerOutpoint(null), null);
  t.equal(ownerOutpoint(undefined), null);
  t.equal(ownerOutpoint({}), null);
  t.equal(ownerOutpoint({index: 0}), null, 'an index without a hash is not an owner');
  t.end();
});

test('every name state the page can meet has a label', t => {
  const states = ['AVAILABLE', 'OPENING', 'BIDDING', 'REVEAL', 'CLOSED', 'UNAVAILABLE'];

  for (const state of states) {
    t.ok(STATE_LABEL[state], state + ' maps to a label key');
  }

  t.equal(STATE_LABEL.OPENING, 'opening');
  t.equal(STATE_LABEL.BIDDING, 'biddingNow');
  t.equal(STATE_LABEL.CLOSED, 'sold');
  t.end();
});
