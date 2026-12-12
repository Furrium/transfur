import test from 'tape';
import * as namesActions from '../../../ducks/names';
import walletClient from '../../../utils/walletClient';

// This is the test that was missing. BidHighest dispatched namesActions.getAuctionInfo, which
// is not an action - it is a dependency injected into submitBidManyLifecycle - so dispatch
// received undefined, threw from componentDidMount, and took the whole tree down with it. The
// window went black on the auctions page and the unit suite was green, because nothing
// asserted that the names the component dispatches exist on the module.

test('the auction lookup the bids table dispatches is a real action', t => {
  t.equal(
    typeof namesActions.fetchAuctionInfo,
    'function',
    'fetchAuctionInfo is exported',
  );
  t.end();
});

test('dispatching it asks the wallet for that auction', async t => {
  let asked = null;
  const original = walletClient.getAuctionInfo;

  walletClient.getAuctionInfo = async name => {
    asked = name;
    return {bids: [{value: 7}]};
  };

  try {
    const info = await namesActions.fetchAuctionInfo('alpha')();
    t.equal(asked, 'alpha', 'the name reaches the client');
    t.equal(info.bids[0].value, 7, 'and the auction comes back');
  } finally {
    walletClient.getAuctionInfo = original;
  }

  t.end();
});
