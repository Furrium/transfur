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
  };

  static contextType = I18nContext;

  componentDidMount() {
    this.refresh();
  }

  componentDidUpdate(prevProps) {
    if (this.props.height !== prevProps.height) {
      this.refresh();
    }
  }

  // Throttled like the status dot: a reorg or a burst of blocks should not fan out into a
  // request per row per block.
  refresh = throttle(() => {
    if (this.props.name) {
      this.props.fetchName();
    }
  }, 10 * 1000, {leading: true, trailing: true});

  render() {
    const {t} = this.context;
    const {domain, myBid} = this.props;
    const info = (domain && domain.info) || {};

    // Bids are sealed until the reveal period opens. A zero here would state that nobody has
    // bid, which is not the same thing as nobody having shown their hand.
    if (isBidding(domain)) {
      return (
        <span className="bid-highest bid-highest--sealed" title={t('bidSealedHint')}>
          {t('bidSealed')}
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
  }),
)(BidHighest);
