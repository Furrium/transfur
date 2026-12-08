import test from 'tape';
import {ImportSeedFlow} from '../index';

// The restore wizard used to stop on a "Multisig wallet" screen that explained
// multi-signature wallets and offered only a Next button. Nothing on it could be changed -
// the build creates single-signature wallets - so the step asked a question the user could
// not answer and made restoring a wallet look like it was about to become something else.
//
// These numbers are the flow's own contract, not arbitrary: the progress bar prints
// `currentStep / totalSteps`, so renumbering one without the others moves a screen and
// changes the count next to it.
const WARNING_STEP = 0;
const SET_NAME = 1;
const CREATE_PASSWORD = 3;
const ENTRY_STEP = 4;
const OPT_IN_ANALYTICS = 5;
const SELECT_NODE_MODE = 6;
const SELECT_RESCAN_STRATEGY = 7;

const makeFlow = () => {
  const flow = new ImportSeedFlow({
    history: {push: () => {}},
    match: {params: {type: 'mnemonic'}},
    completeInitialization: async () => {},
    network: 'main',
    startWalletSync: () => {},
    waitForWalletSync: async () => {},
    showError: () => {},
    fetchWallet: async () => {},
    fetchTransactions: async () => {},
  });
  // Not mounted: the switch reads `this.state.currentStep` and nothing else.
  flow.setState = change => {
    flow.state = {...flow.state, ...change};
  };
  return flow;
};

test('restoring a wallet goes from the name straight to the password', t => {
  const flow = makeFlow();
  flow.state.currentStep = SET_NAME;

  const screen = flow.render();
  t.ok(screen, 'the name step renders');
  screen.props.onNext('restored-wallet');

  t.equal(
    flow.state.currentStep,
    CREATE_PASSWORD,
    'the password step follows with no wallet-type screen in between',
  );
  t.equal(flow.state.m, 1, 'the threshold is fixed at 1 rather than collected');
  t.equal(flow.state.n, 1, 'of 1 signer');
  t.equal(flow.state.name, 'restored-wallet', 'and the name is carried through');
  t.end();
});

test('going back from the password returns to the name', t => {
  const flow = makeFlow();
  flow.state.currentStep = CREATE_PASSWORD;

  flow.render().props.onBack();
  t.equal(flow.state.currentStep, SET_NAME, 'the step it replaced is skipped, not re-entered');
  t.end();
});

test('every step the flow can reach renders a screen', t => {
  const flow = makeFlow();
  const reachable = [
    WARNING_STEP,
    SET_NAME,
    CREATE_PASSWORD,
    ENTRY_STEP,
    OPT_IN_ANALYTICS,
    SELECT_NODE_MODE,
    SELECT_RESCAN_STRATEGY,
  ];

  for (const step of reachable) {
    flow.state.currentStep = step;
    t.ok(flow.render(), `step ${step} renders`);
  }

  // 2 held the wallet-type step. If someone renumbers the constants without moving the
  // cases, a step that is navigated to but has no branch would render nothing at all.
  flow.state.currentStep = 2;
  t.equal(flow.render(), undefined, 'the retired number is unclaimed, so nothing routes to it');
  t.end();
});
