import React, {Component} from 'react';
import {connect} from 'react-redux';
import {withRouter} from 'react-router-dom';
import PropTypes from 'prop-types';
import {HeaderItem, HeaderRow, Table, TableItem, TableRow} from '../../components/Table';
import * as myDomainsActions from '../../ducks/myDomains';
import {addNamesToBasket} from '../../ducks/auctionBasket';
import {showError, showSuccess} from '../../ducks/notifications';
import {formatNameOnly} from '../../utils/nameHelpers';
import {displayBalance} from '../../utils/balances';
import {I18nContext} from '../../utils/i18n';
import throttle from 'lodash.throttle';
import './my-auctions.scss';

// Where an in-auction name belongs: the auction page, which carries the bid panel and the
// countdown, not the management page. This wallet has two name routes and only this one can
// show a name it does not own yet.
export const auctionPath = name => `/domain/${name}`;

// Only a name in its bidding period can take a bid. The basket enforces the same rule, so
// offering the checkbox on a name it will refuse is just a way to generate an error.
export const isBidable = auction => !!auction && auction.state === 'BIDDING';

export const toggleSelected = (selected, name) => (
  selected.includes(name)
    ? selected.filter(item => item !== name)
    : [...selected, name]
);

// One definition for the header and the rows.
//
// TableItem defaults to flex: 1 1 auto, so a column that is given a width in the header and
// not in the row does not line up with it - which is exactly what happened when the two lists
// were written out separately. The name column takes the remaining space; the rest are fixed
// and must not shrink, or a long name steals their width.
export const AUCTION_COLUMNS = [
  {key: 'select', label: '', width: '2.6rem', grow: 0, shrink: 0},
  {key: 'name', label: 'domain', width: undefined, grow: 1, shrink: 1},
  {key: 'phase', label: 'myAuctionsPhase', width: '9rem', grow: 0, shrink: 0},
  {key: 'highest', label: 'myAuctionsHighestBid', width: '10rem', grow: 0, shrink: 0},
  {key: 'remaining', label: 'myAuctionsRemaining', width: '13rem', grow: 0, shrink: 0},
];

const columnProps = column => ({
  width: column.width,
  grow: column.grow,
  shrink: column.shrink,
});

// Auctions this wallet opened and that have not finished.
//
// The wallet already knew this and had nowhere to show it: getMyNames deliberately skips any
// name whose auction window is still open, and Your Bids only covers names this wallet bid on,
// so an auction you opened was invisible unless you also bid in it.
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
    // The page draws the current highest bid, which only changes when a block counts it, so
    // the chain height is the refresh signal - not a timer.
    height: state.node.chain.height,
  }),
  (dispatch) => ({
    getMyAuctions: () => dispatch(myDomainsActions.getMyAuctions()),
    addNamesToBasket: (names) => dispatch(addNamesToBasket(names)),
    showSuccess: (message) => dispatch(showSuccess(message)),
    showError: (message) => dispatch(showError(message)),
  }),
)
class MyAuctions extends Component {
  static propTypes = {
    auctions: PropTypes.array.isRequired,
    isFetching: PropTypes.bool.isRequired,
    error: PropTypes.string.isRequired,
    height: PropTypes.number,
    getMyAuctions: PropTypes.func.isRequired,
    addNamesToBasket: PropTypes.func.isRequired,
    showSuccess: PropTypes.func.isRequired,
    showError: PropTypes.func.isRequired,
    history: PropTypes.shape({
      push: PropTypes.func.isRequired,
    }).isRequired,
  };

  static contextType = I18nContext;

  state = {selected: []};

  selectAllRef = null;

  componentDidMount() {
    this.props.getMyAuctions();
    window.addEventListener('focus', this.refreshNow);
  }

  componentDidUpdate(prevProps) {
    if (this.props.height !== prevProps.height) {
      this.refreshNow();
    }
  }

  componentWillUnmount() {
    window.removeEventListener('focus', this.refreshNow);
    this.refreshNow.cancel();
  }

  // Once per block, and once more whenever the window is brought back: a wallet left open
  // overnight should not show yesterday's bids until something else happens.
  refreshNow = throttle(() => {
    if (!this.props.isFetching) {
      this.props.getMyAuctions();
    }
  }, 10 * 1000, {leading: true, trailing: true});

  componentDidUpdate() {
    // Partial selection is not expressible with an attribute, only with the property.
    if (this.selectAllRef) {
      const selectable = this.selectableNames();
      this.selectAllRef.indeterminate =
        this.state.selected.length > 0 && this.state.selected.length < selectable.length;
    }
  }

  componentWillUnmount() {
    this.mounted = false;
  }

  openAuction(name) {
    this.props.history.push(auctionPath(name));
  }

  selectableNames() {
    return this.props.auctions.filter(isBidable).map(auction => auction.name);
  }

  toggleSelect(name) {
    this.setState(state => ({selected: toggleSelected(state.selected, name)}));
  }

  toggleSelectAll() {
    const selectable = this.selectableNames();
    const allSelected = selectable.length > 0 && this.state.selected.length === selectable.length;

    this.setState({selected: allSelected ? [] : selectable});
  }

  clearSelection() {
    this.setState({selected: []});
  }

  addSelectedToBasket() {
    const {t} = this.context;
    const {selected} = this.state;

    if (!selected.length) {
      return;
    }

    // The basket de-duplicates and enforces its own limit, so what it reports is what
    // happened - reporting the request instead would be a guess.
    const result = this.props.addNamesToBasket(selected) || {added: 0, skipped: 0, limited: false};
    const {added = 0, skipped = 0, limited = false} = result;

    if (added && skipped) {
      this.props.showSuccess(t('myAuctionsBasketAddedPartial', String(added), String(skipped)));
    } else if (added) {
      this.props.showSuccess(t('myAuctionsBasketAdded', String(added)));
    } else if (limited) {
      this.props.showError(t('myAuctionsBasketLimit'));
    } else {
      this.props.showError(t('myAuctionsBasketNothingAdded', String(skipped)));
    }

    this.clearSelection();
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

  renderSelectCell(auction) {
    const {t} = this.context;
    const bidable = isBidable(auction);

    return (
      <input
        type="checkbox"
        className="my-auctions__checkbox"
        checked={this.state.selected.includes(auction.name)}
        disabled={!bidable}
        title={bidable ? undefined : t('myAuctionsNotBidding')}
        aria-label={t('myAuctionsSelectRow', formatNameOnly(auction.name))}
        // The row opens the auction; ticking the box must not do both.
        onClick={event => event.stopPropagation()}
        onChange={() => this.toggleSelect(auction.name)}
      />
    );
  }

  renderCells(auction) {
    const {t} = this.context;
    const phase = PHASES[auction.state] || PHASES.OPENING;

    return [
      <TableItem key="select" {...columnProps(AUCTION_COLUMNS[0])}>
        {this.renderSelectCell(auction)}
      </TableItem>,
      <TableItem key="name" {...columnProps(AUCTION_COLUMNS[1])}>
        <span className="my-auctions__name">{formatNameOnly(auction.name)}</span>
      </TableItem>,
      <TableItem key="phase" {...columnProps(AUCTION_COLUMNS[2])}>
        <span className={`my-auctions__phase my-auctions__phase--${phase.className}`}>
          {t(phase.label)}
        </span>
      </TableItem>,
      <TableItem key="highest" {...columnProps(AUCTION_COLUMNS[3])}>
        {auction.state === 'BIDDING' ? (
          auction.highestLocked == null ? (
            <span
              className="my-auctions__sealed"
              title={t('bidSealedHint')}
            >
              {t('bidSealed')}
            </span>
          ) : (
            <span className="my-auctions__amount" title={t('lockedBidHint')}>
              {`${+displayBalance(auction.highestLocked)} HNS`}
            </span>
          )
        ) : (
          <span className="my-auctions__amount">
            {`${+displayBalance(auction.highest || 0)} HNS`}
          </span>
        )}
      </TableItem>,
      <TableItem key="remaining" {...columnProps(AUCTION_COLUMNS[4])}>
        <span className="my-auctions__remaining">{this.remainingLabel(auction)}</span>
      </TableItem>,
    ];
  }

  renderRows() {
    const {t} = this.context;

    return this.props.auctions.map((auction) => (
      <TableRow
        key={auction.name}
        className="my-auctions__row"
        role="link"
        tabIndex={0}
        aria-label={t('myAuctionsOpen', formatNameOnly(auction.name))}
        onClick={() => this.openAuction(auction.name)}
        onKeyDown={event => {
          // The whole row is the target now, so it has to answer to the keyboard itself:
          // there is no inner link left to tab to.
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            this.openAuction(auction.name);
          }
        }}
      >
        {this.renderCells(auction)}
      </TableRow>
    ));
  }

  renderSelectionBar() {
    const {t} = this.context;
    const {selected} = this.state;

    if (!selected.length) {
      return null;
    }

    return (
      <div className="my-auctions__selection" role="status">
        <span className="my-auctions__selection-count">
          {t('myAuctionsSelected', String(selected.length))}
        </span>
        <div className="my-auctions__selection-actions">
          <button
            type="button"
            className="my-auctions__button my-auctions__button--primary"
            onClick={() => this.addSelectedToBasket()}
          >
            {t('myAuctionsAddToBasket')}
          </button>
          <button
            type="button"
            className="my-auctions__button"
            onClick={() => this.clearSelection()}
          >
            {t('myAuctionsClearSelection')}
          </button>
        </div>
      </div>
    );
  }

  renderHeader() {
    const {t} = this.context;
    const selectable = this.selectableNames();
    const allSelected = selectable.length > 0 && this.state.selected.length === selectable.length;

    return (
      <HeaderRow>
        <HeaderItem {...columnProps(AUCTION_COLUMNS[0])}>
          <input
            type="checkbox"
            className="my-auctions__checkbox"
            ref={element => {
              this.selectAllRef = element;
            }}
            checked={allSelected}
            disabled={!selectable.length}
            aria-label={t('myAuctionsSelectAll')}
            onChange={() => this.toggleSelectAll()}
          />
        </HeaderItem>
        {AUCTION_COLUMNS.slice(1).map(column => (
          <HeaderItem key={column.key} {...columnProps(column)}>
            {t(column.label)}
          </HeaderItem>
        ))}
      </HeaderRow>
    );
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
          <>
            {this.renderSelectionBar()}
            <Table className="my-auctions__table">
              {this.renderHeader()}
              {isFetching
                ? (
                  <div className="my-auctions__loading">{t('myAuctionsLoading')}</div>
                )
                : this.renderRows()}
            </Table>
          </>
        )}
      </div>
    );
  }
}

export default MyAuctions;
