import test from 'tape';
import Notification from '../index';

// The default export is a connected component, so the class under test is reached through it.
// Everything below is about the two things the old version got wrong: the retraction, and when
// the auto-dismiss clock starts.
const Inner = Notification.WrappedComponent;

// Must match LEAVE_MS in the component.
const LEAVE_WAIT = 320;

const makeNotification = (props = {}) => {
  const cleared = [];
  const component = new Inner({
    message: 'Record updated',
    type: 'success',
    explorer: {},
    clear: () => cleared.push(1),
    ...props,
  });

  component.context = {t: key => key};
  component.setState = change => {
    component.state = {...component.state, ...change};
  };

  return {component, cleared};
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

test('nothing is drawn without a message', t => {
  const {component} = makeNotification({message: ''});
  t.equal(component.render(), null, 'no empty box is left in the corner');
  t.end();
});

test('a result is announced as status, an error as an alert', t => {
  const success = makeNotification({type: 'success'}).component.render();
  t.equal(success.props.role, 'status');
  t.equal(success.props['aria-live'], 'polite');
  t.ok(textOf(success).includes('Record updated'), 'and it carries the message');

  const error = makeNotification({type: 'error', message: 'Bid failed'}).component.render();
  t.equal(error.props.role, 'alert', 'errors interrupt');
  t.equal(error.props['aria-live'], 'assertive');
  t.end();
});

test('closing retracts first, then asks the store to clear', async t => {
  const {component, cleared} = makeNotification();

  component.beginLeave();

  t.equal(component.state.leaving, true, 'the retraction starts now');
  t.equal(cleared.length, 0, 'and the element is still there to be animated');

  await new Promise(resolve => setTimeout(resolve, LEAVE_WAIT));

  t.equal(cleared.length, 1, 'the store is asked to remove it once the retraction ends');
  t.end();
});

test('a second close during the retraction does not clear twice', async t => {
  const {component, cleared} = makeNotification();

  component.beginLeave();
  component.beginLeave();
  component.beginLeave();

  await new Promise(resolve => setTimeout(resolve, LEAVE_WAIT));

  t.equal(cleared.length, 1, 'impatient clicking still clears once');
  t.end();
});

test('the leave class is on the element while it retracts', t => {
  const {component} = makeNotification();

  component.setState({leaving: true});
  const element = component.render();

  t.ok(String(element.props.className).includes('notification--leaving'), 'the exit animation is selected by a class');
  t.end();
});

test('the auto-dismiss clock restarts on a new message, and only then', t => {
  // It used to re-arm on every update, so any re-render of the app around it kept the
  // notification on screen indefinitely.
  let arms = 0;
  const {component} = makeNotification();

  component.arm = () => {
    arms += 1;
  };
  component.disarm = () => {};

  component.componentDidMount();
  t.equal(arms, 1, 'a message at mount starts the clock');

  component.componentDidUpdate({message: 'Record updated'});
  t.equal(arms, 1, 'a re-render of the same message does not restart it');

  component.componentDidUpdate({message: 'Something else'});
  t.equal(arms, 2, 'a different message does');

  t.end();
});
