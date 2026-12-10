import test from 'tape';
import SuccessModal from '../../SuccessModal';
import ProofModal from '../../ProofModal';

// Both of these drew their own X and handed it the owner's onClose directly. The owner unmounts
// the dialog on the same tick, so the exit never ran and the close looked like a cut no matter
// what the stylesheet said. They route through the shell's requestClose now, the way MiniModal
// already did. ProofModal takes the same path but is exported through @connect, so it cannot be
// constructed here; the shell's own handshake tests cover the mechanism it uses.

const makeShell = () => {
  const calls = {requestClose: 0, onClose: 0};

  return {
    calls,
    ref: {
      requestClose: () => {
        calls.requestClose += 1;
      },
    },
  };
};

test('the bid confirmation asks the shell to close rather than removing itself', t => {
  const {calls, ref} = makeShell();
  const modal = new SuccessModal({
    ...SuccessModal.defaultProps,
    onClose: () => {
      calls.onClose += 1;
    },
  });
  modal.modal = ref;

  modal.requestClose();

  t.equal(calls.requestClose, 1, 'the shell is asked to run the exit');
  t.equal(calls.onClose, 0, 'and the owner is not told before the exit has finished');
  t.end();
});

test('its X button goes through that same path', t => {
  const {calls, ref} = makeShell();
  const modal = new SuccessModal({
    ...SuccessModal.defaultProps,
    onClose: () => {
      calls.onClose += 1;
    },
  });
  modal.modal = ref;
  modal.context = {t: key => key};

  const closeButton = modal.render().props.children[0];
  t.equal(closeButton.type, 'button', 'the X is a real button');
  closeButton.props.onClick();

  t.equal(calls.requestClose, 1, 'clicking it runs the exit');
  t.equal(calls.onClose, 0, 'and does not remove the dialog directly');
  t.end();
});

test('with no shell to ask, the dialog still closes', t => {
  // A dialog rendered outside the shell - a test harness, or a story - must not be left with a
  // dead X just because the handshake is unavailable.
  let closed = 0;
  const modal = new SuccessModal({
    ...SuccessModal.defaultProps,
    onClose: () => {
      closed += 1;
    },
  });

  modal.requestClose();

  t.equal(closed, 1, 'the owner is asked directly');
  t.end();
});
