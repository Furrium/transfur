import React, {Component} from 'react';
import PropTypes from 'prop-types';
import {connect} from 'react-redux';
import throttle from 'lodash.throttle';
import {isBidding} from '../../utils/nameHelpers';
import {displayBalance} from '../../utils/balances';
import * as namesActions from '../../ducks/names';
import {I18nContext} from '../../utils/i18n';

// How a bid stands against the highest revealed bid. Exported because the comparison rule is
// the part worth testing; the markup around it is three lines.
export const bidStanding = (highest, myBid) => {
  const top = Number(highest) || 0;
  const mine = Number(myBid) || 0;

  if (!top) {
    return 'none';
  }

  if (mine > top) {
    return 'leading';
  }

  if (mine === top) {
    return 'tied';
  }

  return 'outbid';
};

// During bidding the winner is unknown but the money is not: each BID covenant locks its
// amount in an output, so the highest locked amount is public as soon as the bid is mined.
export const highestLocked = bids => {
  let top = 0;

  for (const bid of bids || []) {
    const value = Number(bid && bid.value) || 0;

    if (value > top) {
      top = value;
    }
  }

  return top;
};

// What the name is worth right now, next to what this wallet put in.
//
// The bids table only ever showed your own amount, so the one question the page exists to
// answer - am I still winning - could not be answered from it. The value comes from the name's
// own state, which is refreshed on every new block, because a bid is only outbid when a block
// counts it.
class BidHighest extends Component {
  static propTypes = {
    name: PropTypes.string.isRequired,
    myBid: PropTypes.oneOfType([PropTypes.string, PropTypes.number]),
    domain: PropTypes.object,
    height: PropTypes.number,
    fetchName: PropTypes.func.isRequired,
    fetchAuctionInfo: PropTypes.func.isRequired,
  };

  static contextType = I18nContext;

  state = {locked: null};

  componentDidMount() {
    this.mounted = true;
    this.refresh();
  }

  componentWillUnmount() {
    this.mounted = false;
    this.refresh.cancel();
  }

  componentDidUpdate(prevProps) {
    if (this.props.height !== prevProps.height) {
      this.refresh();
    }
  }

  // Throttled like the status dot: a reorg or a burst of blocks should not fan out into a
  // request per row per block.
  // Everything here is best-effort. This runs from componentDidMount, so anything that throws
  // synchronously takes the whole React tree down with it and leaves a black window: a
  // missing action did exactly that once.
  refresh = throttle(() => {
    const {name, fetchName, fetchAuctionInfo} = this.props;

    if (!name) {
      return;
    }

    try {
      fetchName();

      // The name state has no bids on it; the auction does. One extra call per name, throttled
      // with everything else to one per ten seconds.
      Promise.resolve(fetchAuctionInfo(name))
        .then(info => this.alive() && this.setState({locked: highestLocked(info && info.bids)}))
        .catch(() => this.alive() && this.setState({locked: null}));
    } catch (error) {
      this.setState({locked: null});
    }
  }, 10 * 1000, {leading: true, trailing: true});

  alive = () => !!this.mounted;

  render() {
    const {t} = this.context;
    const {domain, myBid} = this.props;
    const info = (domain && domain.info) || {};

    // The winner is sealed until reveal, but the locked amount is not: it is the sum of money
    // already committed, and the closest honest answer to "what does this name cost now".
    if (isBidding(domain)) {
      if (this.state.locked == null) {
        return (
          <span className="bid-highest bid-highest--sealed" title={t('bidSealedHint')}>
            {t('bidSealed')}
          </span>
        );
      }

      return (
        <span className="bid-highest" title={t('lockedBidHint')}>
          <span className="bid-highest__amount">{`${+displayBalance(this.state.locked)} HNS`}</span>
          <em className="bid-highest__note bid-highest__note--locked">{t('bidLocked')}</em>
        </span>
      );
    }

    const highest = Number(info.highest) || 0;

    if (!highest) {
      return <span className="bid-highest">—</span>;
    }

    const standing = bidStanding(highest, myBid);

    return (
      <span className={`bid-highest bid-highest--${standing}`}>
        <span className="bid-highest__amount">{`${+displayBalance(highest)} HNS`}</span>
        {standing === 'leading' && <em className="bid-highest__note">{t('bidLeading')}</em>}
        {standing === 'outbid' && <em className="bid-highest__note">{t('bidOutbid')}</em>}
      </span>
    );
  }
}

export default connect(
  (state, ownProps) => ({
    domain: state.names[ownProps.name],
    height: state.node.chain.height,
  }),
  (dispatch, ownProps) => ({
    fetchName: () => dispatch(namesActions.fetchName(ownProps.name, true)),
    fetchAuctionInfo: (name) => dispatch(namesActions.fetchAuctionInfo(name)),
  }),
)(BidHighest);
