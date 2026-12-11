import React, {Component} from 'react';
import {connect} from 'react-redux';
import {withRouter} from 'react-router-dom';
import PropTypes from 'prop-types';
import Blocktime from '../../components/Blocktime';
import * as names from '../../ducks/names';
import {normalizeAuctionDomain} from '../../utils/auctionDomain';
import {displayBalance} from '../../utils/balances';
import {formatNameOnly} from '../../utils/nameHelpers';
import {I18nContext} from '../../utils/i18n';
import './name-info.scss';

// Which label a name state gets. The same vocabulary the auction page uses, so a name reads the
// same wherever it is looked at.
export const STATE_LABEL = {
  AVAILABLE: 'available',
  OPENING: 'opening',
  BIDDING: 'biddingNow',
  REVEAL: 'revealing',
  CLOSED: 'sold',
  UNAVAILABLE: 'unavailable',
};

// An outpoint, not an address: hsd names the owner by the coin that holds them, and printing
// the whole hash turns one line of a table into a wall of hex.
export const ownerOutpoint = owner => {
  if (!owner || !owner.hash) {
    return null;
  }

  const hash = String(owner.hash);

  return `${hash.slice(0, 8)}…${hash.slice(-4)}:${owner.index}`;
};

@withRouter
@connect(
  (state, ownProps) => ({
    domain: normalizeAuctionDomain(state.names[ownProps.match.params.name]),
    network: state.wallet.network,
    chain: state.node.chain,
  }),
  dispatch => ({
    getNameInfo: (name, options) => dispatch(names.getNameInfo(name, options)),
  }),
)
class NameInfo extends Component {
  static propTypes = {
    match: PropTypes.shape({
      params: PropTypes.shape({
        name: PropTypes.string.isRequired,
      }),
    }).isRequired,
    history: PropTypes.shape({
      push: PropTypes.func.isRequired,
    }).isRequired,
    domain: PropTypes.object,
    network: PropTypes.string,
    chain: PropTypes.object,
    getNameInfo: PropTypes.func.isRequired,
  };

  static contextType = I18nContext;

  componentDidMount() {
    this.load(this.props.match.params.name);
  }

  componentDidUpdate(prevProps) {
    if (prevProps.match.params.name !== this.props.match.params.name) {
      this.load(this.props.match.params.name);
    }
  }

  componentWillUnmount() {
    if (this.controller) {
      this.controller.abort();
    }
  }

  load(name) {
    this.controller?.abort();
    this.controller = new AbortController();
    this.props.getNameInfo(name, {signal: this.controller.signal}).catch(() => {});
  }

  renderFacts(domain) {
    const {t} = this.context;
    const {info = {}} = domain || {};
    const {stats = {}} = info;
    const owner = ownerOutpoint(info.owner);

    const facts = [
      [t('nameInfoOwner'), owner || t('nameInfoOwnerNone'), !!owner],
      [t('nameInfoHighestBid'), `${displayBalance(info.highest || 0, true)} HNS`, false],
      [t('nameInfoExpiry'), stats.renewalPeriodEnd ?? t('nameInfoNoValue'), true],
      [t('nameInfoRenewals'), t('nameInfoRenewalsCount', String(stats.renewals || 0)), false],
      [t('nameInfoTransfer'), info.transfer ? t('nameInfoYes') : t('nameInfoNo'), false],
    ];

    return (
      <dl className="name-info__facts">
        {facts.map(([label, value, needsBlocktime]) => (
          <div className="name-info__fact" key={label}>
            <dt>{label}</dt>
            <dd>
              {needsBlocktime && stats.renewalPeriodEnd
                ? <Blocktime height={stats.renewalPeriodEnd} format="ll" />
                : value}
            </dd>
          </div>
        ))}
      </dl>
    );
  }

  render() {
    const {t} = this.context;
    const {domain, history, match} = this.props;
    const name = match.params.name;
    const {info = {}, isOwner} = domain || {};
    const stateLabel = STATE_LABEL[info.state] || 'unavailable';

    return (
      <div className="name-info">
        <header className="name-info__header">
          <div className="name-info__title">
            <h1>{formatNameOnly(name)}</h1>
            <span className={`name-info__state name-info__state--${stateLabel}`}>
              {t(stateLabel)}
            </span>
          </div>
          <p className="name-info__ownership">
            {isOwner ? t('nameInfoOwned') : t('nameInfoNotOwned')}
          </p>
        </header>

        {this.renderFacts(domain)}

        <div className="name-info__actions">
          {isOwner && (
            <button
              type="button"
              className="name-info__btn name-info__btn--primary"
              onClick={() => history.push(`/domain_manager/${name}`)}
            >
              {t('nameInfoManage')}
            </button>
          )}
          <button
            type="button"
            className="name-info__btn"
            onClick={() => history.push(`/domain/${name}`)}
          >
            {t('nameInfoOpenAuction')}
          </button>
        </div>
      </div>
    );
  }
}

export default NameInfo;
