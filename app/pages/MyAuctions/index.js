import React, {Component} from 'react';
import {connect} from 'react-redux';
import {withRouter} from 'react-router-dom';
import PropTypes from 'prop-types';
import {HeaderItem, HeaderRow, Table, TableItem, TableRow} from '../../components/Table';
import * as myDomainsActions from '../../ducks/myDomains';
import {formatName} from '../../utils/nameHelpers';
import {displayBalance} from '../../utils/balances';
import {I18nContext} from '../../utils/i18n';
import './my-auctions.scss';

// Auctions this wallet opened and that have not finished.
//
// The wallet already knew this and had nowhere to show it: getMyNames deliberately skips any
// name whose auction window is still open, and Your Bids only covers names this wallet bid on,
// so an auction you opened was invisible unless you also bid in it.
// Where an in-auction name belongs: the auction page, which carries the bid panel and the
// countdown, not the management page. This wallet has two name routes and only this one can
// show a name it does not own yet.
export const auctionPath = name => `/domain/${name}`;

const PHASES = {
  OPENING: {className: 'opening', label: 'myAuctionsPhaseOpening'},
  BIDDING: {className: 'bidding', label: 'myAuctionsPhaseBidding'},
  REVEAL: {className: 'reveal', label: 'myAuctionsPhaseReveal'},
};

@withRouter
@connect(
  (state) => ({
    auctions: state.myDomains.auctions,
    isFetching: state.myDomains.isFetchingAuctions,
    error: state.myDomains.auctionsError,
  }),
  (dispatch) => ({
    getMyAuctions: () => dispatch(myDomainsActions.getMyAuctions()),
  }),
)
class MyAuctions extends Component {
  static propTypes = {
    auctions: PropTypes.array.isRequired,
    isFetching: PropTypes.bool.isRequired,
    error: PropTypes.string.isRequired,
    getMyAuctions: PropTypes.func.isRequired,
    history: PropTypes.shape({
      push: PropTypes.func.isRequired,
    }).isRequired,
  };

  static contextType = I18nContext;

  componentDidMount() {
    this.props.getMyAuctions();
  }

  formatDuration(hours) {
    const {t} = this.context;

    if (hours == null) {
      return '';
    }

    if (hours >= 24) {
      return t('myAuctionsDays', Math.round(hours / 24));
    }

    if (hours >= 1) {
      return t('myAuctionsHours', Math.round(hours));
    }

    return t('myAuctionsMinutes', Math.max(1, Math.round(hours * 60)));
  }

  // Which countdown matters depends on where the auction is: each phase ends somewhere
  // different, and "ends in" is not the useful number while it is still opening.
  remainingLabel(auction) {
    const {t} = this.context;
    const stats = auction.stats || {};

    if (stats.hoursUntilBidding != null) {
      return t('myAuctionsUntilBidding', this.formatDuration(stats.hoursUntilBidding));
    }

    if (stats.hoursUntilReveal != null) {
      return t('myAuctionsUntilReveal', this.formatDuration(stats.hoursUntilReveal));
    }

    if (stats.hoursUntilClose != null) {
      return t('myAuctionsUntilClose', this.formatDuration(stats.hoursUntilClose));
    }

    return '';
  }

  renderRows() {
    const {t} = this.context;

    return this.props.auctions.map((auction) => {
      const phase = PHASES[auction.state] || PHASES.OPENING;

      return (
        <TableRow key={auction.name}>
          <TableItem>
            <button
              type="button"
              className="my-auctions__name"
              onClick={() => this.props.history.push(auctionPath(auction.name))}
            >
              {formatName(auction.name)}
            </button>
          </TableItem>
          <TableItem>
            <span className={`my-auctions__phase my-auctions__phase--${phase.className}`}>
              {t(phase.label)}
            </span>
          </TableItem>
          <TableItem>
            <span className="my-auctions__amount">
              {`${+displayBalance(auction.highest || 0)} HNS`}
            </span>
          </TableItem>
          <TableItem>
            <span className="my-auctions__remaining">{this.remainingLabel(auction)}</span>
          </TableItem>
        </TableRow>
      );
    });
  }

  render() {
    const {t} = this.context;
    const {auctions, isFetching, error} = this.props;

    return (
      <div className="my-auctions">
        <div className="my-auctions__intro">
          <h2>{t('headingMyAuctions')}</h2>
          <p>{t('myAuctionsIntro')}</p>
        </div>
        {!isFetching && error ? (
          <div className="my-auctions__empty my-auctions__empty--error">
            {t('myAuctionsError', error)}
          </div>
        ) : !isFetching && !auctions.length ? (
          <div className="my-auctions__empty">{t('myAuctionsEmpty')}</div>
        ) : (
          <Table className="my-auctions__table">
            <HeaderRow>
              <HeaderItem>{t('domain')}</HeaderItem>
              <HeaderItem width="9rem" grow={0} shrink={0}>{t('myAuctionsPhase')}</HeaderItem>
              <HeaderItem width="10rem" grow={0} shrink={0}>{t('myAuctionsHighestBid')}</HeaderItem>
              <HeaderItem width="13rem" grow={0} shrink={0}>{t('myAuctionsRemaining')}</HeaderItem>
            </HeaderRow>
            {isFetching
              ? (
                <div className="my-auctions__loading">{t('myAuctionsLoading')}</div>
              )
              : this.renderRows()}
          </Table>
        )}
      </div>
    );
  }
}

export default MyAuctions;
