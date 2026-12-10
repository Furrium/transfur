import test from 'tape';
import {
  forgetUnlockPassphrase,
  recallUnlockPassphrase,
  rememberUnlockPassphrase,
  unlockStatus,
} from '../unlockSession';
import {DEFAULT_UNLOCK_MINUTES, normalizeUnlockMinutes} from '../../../constants/unlockSession';

// The remembered passphrase is the whole point of the setting, so its boundaries get tested
// directly: a window that never ends, or one that ends early, are both worse than no window.

const withClock = (start, body) => {
  const realNow = Date.now;
  let clock = start;
  Date.now = () => clock;

  try {
    return body({
      advance: ms => {
        clock += ms;
      },
    });
  } finally {
    Date.now = realNow;
    forgetUnlockPassphrase();
  }
};

test('"every time" remembers nothing at all', t => {
  forgetUnlockPassphrase();
  rememberUnlockPassphrase('correct horse battery staple', 0);

  t.equal(recallUnlockPassphrase(), '', 'nothing is kept');
  t.equal(unlockStatus().active, false, 'and no session is reported');
  t.end();
});

test('a remembered passphrase comes back with its remaining time', t => {
  withClock(1000000, ({advance}) => {
    rememberUnlockPassphrase('pass', 5);

    t.equal(recallUnlockPassphrase(), 'pass', 'it is returned');
    t.equal(unlockStatus().remainingMs, 5 * 60000, 'and the whole window is left');

    advance(60000);
    t.equal(unlockStatus().remainingMs, 4 * 60000, 'which counts down');
    t.equal(recallUnlockPassphrase(), 'pass', 'while still answering');
  });

  t.end();
});

test('the window closes exactly when it should', t => {
  withClock(2000000, ({advance}) => {
    rememberUnlockPassphrase('pass', 5);
    advance(5 * 60000);

    t.equal(recallUnlockPassphrase(), '', 'the passphrase is no longer returned');
    t.equal(unlockStatus().active, false, 'and the session is over');

    advance(1);
    t.equal(recallUnlockPassphrase(), '', 'and it does not come back');
  });

  t.end();
});

test('recalling after expiry clears the stored value', t => {
  withClock(3000000, ({advance}) => {
    rememberUnlockPassphrase('pass', 5);
    advance(5 * 60000 + 1);
    recallUnlockPassphrase();

    // Re-arming has to start a fresh window rather than resurrect the old expiry.
    rememberUnlockPassphrase('second', 5);
    t.equal(recallUnlockPassphrase(), 'second', 'a later unlock is remembered again');
    t.equal(unlockStatus().remainingMs, 5 * 60000, 'with a full window');
  });

  t.end();
});

test('forgetting ends the session', t => {
  withClock(4000000, () => {
    rememberUnlockPassphrase('pass', 15);
    t.equal(unlockStatus().active, true, 'starts active');

    forgetUnlockPassphrase();
    t.equal(recallUnlockPassphrase(), '', 'nothing is returned');
    t.equal(unlockStatus().active, false, 'and the session is over');
  });

  t.end();
});

test('only the offered durations are accepted', t => {
  t.equal(normalizeUnlockMinutes(0), 0, 'zero means every time');
  t.equal(normalizeUnlockMinutes(5), 5);
  t.equal(normalizeUnlockMinutes(15), 15);
  t.equal(normalizeUnlockMinutes(60), 60);
  t.equal(normalizeUnlockMinutes('15'), 15, 'a stored string is accepted');

  for (const rejected of [undefined, null, '', 'nonsense', -1, 7, 999]) {
    t.equal(normalizeUnlockMinutes(rejected), DEFAULT_UNLOCK_MINUTES, `"${rejected}" falls back to the default`);
  }

  t.end();
});
