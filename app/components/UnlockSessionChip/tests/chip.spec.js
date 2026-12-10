import test from 'tape';
import UnlockSessionChip from '../index';

// The chip is the only thing that tells a user the wallet will stop asking for the passphrase,
// so what it shows and what it hides both matter.

const makeChip = remainingMs => {
  const component = new UnlockSessionChip({className: ''});
  component.context = {t: key => key};
  component.state = {remainingMs};
  return component;
};

const textOf = element => {
  const collect = node => {
    if (node === null || node === undefined || node === false) return '';
    if (Array.isArray(node)) return node.map(collect).join('');
    if (typeof node === 'string' || typeof node === 'number') return String(node);
    return collect(node.props ? node.props.children : '');
  };

  return collect(element);
};

test('nothing is shown while the wallet is not unlocked', t => {
  t.equal(makeChip(0).render(), null, 'no chip at zero');
  t.equal(makeChip(-1).render(), null, 'nor when the countdown has underflowed');
  t.end();
});

test('the chip says it is unlocked and how long is left', t => {
  const chip = makeChip(90000);
  const element = chip.render();

  t.equal(element.type, 'button', 'it is a button, so it can be pressed');
  t.ok(textOf(element).includes('headerUnlocked'), 'it says the wallet is unlocked');
  t.ok(textOf(element).includes('1:30'), 'and shows the remaining time as minutes and seconds');
  t.end();
});

test('the seconds are padded so the width does not jump', t => {
  t.ok(textOf(makeChip(9000).render()).includes('0:09'), 'nine seconds reads 0:09');
  t.ok(textOf(makeChip(60000).render()).includes('1:00'), 'a whole minute reads 1:00');
  t.ok(textOf(makeChip(3600000).render()).includes('60:00'), 'an hour does not roll into hours');
  t.end();
});

test('pressing it locks the wallet straight away', async t => {
  const chip = makeChip(120000);
  let locked = 0;

  const walletClient = require('../../../utils/walletClient').default;
  const original = walletClient.lock;
  walletClient.lock = async () => {
    locked += 1;
  };
  chip.mounted = true;
  chip.setState = change => {
    const value = typeof change === 'function' ? change(chip.state) : change;
    chip.state = {...chip.state, ...value};
  };

  try {
    await chip.lockNow();
    t.equal(locked, 1, 'the wallet is asked to lock');
    t.equal(chip.state.remainingMs, 0, 'and the chip hides itself without waiting for the next poll');
  } finally {
    walletClient.lock = original;
  }

  t.end();
});
