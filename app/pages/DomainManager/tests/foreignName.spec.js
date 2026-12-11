import test from 'tape';
import {isForeignName} from '../index';

// /domain_manager/<name> used to ignore the name entirely and render the wallet's own list.
// A name from outside the wallet therefore landed on a management screen that had nothing to
// do with it, where no control applied - which is worse than an error, because it looks like
// the controls are there and simply not working.

test('a name the wallet does not hold is foreign', t => {
  t.equal(isForeignName('alpha', {beta: {}}, false), true, 'not in the list');
  t.end();
});

test('a name the wallet holds is not foreign', t => {
  t.equal(isForeignName('alpha', {alpha: {}}, false), false, 'it is in the list');
  t.end();
});

test('nothing in the address is not a foreign name', t => {
  t.equal(isForeignName(undefined, {}, false), false, 'the list page itself');
  t.equal(isForeignName('', {}, false), false, 'and an empty segment');
  t.end();
});

test('loading is not evidence that the name is foreign', t => {
  // An empty store while the names are still arriving would otherwise read as "not yours"
  // for a name that is, which is the one wrong answer that costs the user trust.
  t.equal(isForeignName('alpha', {}, true), false, 'loading wins over an empty list');
  t.equal(isForeignName('alpha', undefined, true), false, 'even with nothing loaded at all');
  t.end();
});

test('a missing names map is treated as empty, not as a crash', t => {
  t.equal(isForeignName('alpha', undefined, false), true);
  t.equal(isForeignName('alpha', null, false), true);
  t.end();
});
