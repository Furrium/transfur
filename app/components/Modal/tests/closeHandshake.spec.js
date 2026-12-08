import test from 'tape';
import Modal from '../index';

// The shell keeps itself mounted for one animation frame after a close so the exit can
// play, then asks the owner to remove it. Three things about that handshake matter and
// none of them are visible in a stylesheet.
const WAIT = 220;

const makeModal = (props = {}) => {
  // Constructing directly does not apply defaultProps - only JSX elements go through that
  // path - so they are merged in here or `dismissible` would read as undefined and the
  // scrim would be inert.
  const instance = new Modal({...Modal.defaultProps, onClose: () => {}, ...props});
  // Not a mounted component, so the real updater and lifecycle are absent; both are
  // replaced with the minimum the handshake touches.
  instance.setState = change => {
    instance.state = {...instance.state, ...change};
  };
  instance.mounted = true;
  return instance;
};

test('a close plays the exit before the owner is asked to unmount', async t => {
  let closed = 0;
  const modal = makeModal({onClose: () => { closed += 1; }});

  modal.requestClose();
  t.equal(modal.state.closing, true, 'the exit starts immediately');
  t.equal(closed, 0, 'and the owner is not told yet, or the dialog would vanish mid-animation');

  await new Promise(resolve => setTimeout(resolve, WAIT));
  t.equal(closed, 1, 'the owner is told once the exit has finished');
  t.end();
});

test('a second close during the exit does not stack up', async t => {
  let closed = 0;
  const modal = makeModal({onClose: () => { closed += 1; }});

  modal.requestClose();
  modal.requestClose();
  modal.requestClose();

  await new Promise(resolve => setTimeout(resolve, WAIT));
  t.equal(closed, 1, 'impatient clicking still asks the owner exactly once');
  t.end();
});

// The reason this exists: some dialogs pass a no-op onClose, and some owners ignore the
// request. A scrim left at opacity 0 still covers the window and swallows every click, so
// the app would be alive but unusable.
test('a dialog whose owner ignores the close becomes usable again', async t => {
  const modal = makeModal({onClose: () => {}});

  modal.requestClose();
  t.equal(modal.state.closing, true, 'the exit starts');

  await new Promise(resolve => setTimeout(resolve, WAIT));
  t.equal(modal.mounted, true, 'the owner never removed it');
  t.equal(modal.state.closing, false, 'so the visual state is restored rather than left invisible');
  t.end();
});

test('a dialog the owner did remove stays closed', async t => {
  const modal = makeModal({onClose: () => { modal.mounted = false; }});

  modal.requestClose();
  await new Promise(resolve => setTimeout(resolve, WAIT));

  t.equal(modal.state.closing, true, 'nothing is reverted once the owner has unmounted');
  t.end();
});

// A dialog the user must resolve - the idle warning is the one - should not react to the
// scrim at all. It used to pass an empty onClose, so the scrim looked clickable and did
// nothing; with the close handshake that would have become a fade out and a fade back in.
test('a non-dismissible dialog ignores the scrim and Escape', async t => {
  let closed = 0;
  const modal = makeModal({dismissible: false, onClose: () => { closed += 1; }});

  modal.onOverlayClick();
  t.equal(modal.state.closing, false, 'the scrim starts no close');

  modal.onOverlayKeyDown({key: 'Escape', stopPropagation: () => {}});
  t.equal(modal.state.closing, false, 'Escape starts no close');

  await new Promise(resolve => setTimeout(resolve, WAIT));
  t.equal(closed, 0, 'and the owner is never asked');
  t.end();
});

test('a text selection inside the dialog does not close it', t => {
  let closed = 0;
  const modal = makeModal({onClose: () => { closed += 1; }});

  const original = window.getSelection;
  window.getSelection = () => ({toString: () => 'selected words'});
  try {
    modal.onOverlayClick();
    t.equal(modal.state.closing, false, 'dragging a selection out of the dialog leaves it open');
  } finally {
    window.getSelection = original;
  }

  window.getSelection = () => ({toString: () => ''});
  try {
    modal.onOverlayClick();
    t.equal(modal.state.closing, true, 'a plain click still closes');
  } finally {
    window.getSelection = original;
  }
  t.end();
});
