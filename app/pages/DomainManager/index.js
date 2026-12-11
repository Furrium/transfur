import React, { Component } from 'react';
import { withRouter } from 'react-router';
import { connect } from 'react-redux';
import PropTypes from 'prop-types';
import moment from 'moment';
import * as myDomainsActions from '../../ducks/myDomains';
import { formatName } from '../../utils/nameHelpers';
import './domain-manager.scss';
import { clientStub as aClientStub } from '../../background/analytics/client';
import fs from 'fs';
import ClaimNameForPayment from './ClaimNameForPayment';
import Blocktime from "../../components/Blocktime";
import BidSearchInput from "../../components/BidSearchInput";
import {getPageIndices} from "../../utils/pageable";
import c from "classnames";
import Dropdown from "../../components/Dropdown";
import BulkTransfer from "./BulkTransfer";
import * as networks from "hsd/lib/protocol/networks";
import {finalizeAll} from "../../ducks/names";
import {showError, showSuccess} from "../../ducks/notifications";
import dbClient from "../../utils/dbClient";
import BulkFinalizeWarningModal from "./BulkFinalizeWarningModal";
import {I18nContext} from "../../utils/i18n";
import {formatAtomicBatchFailure} from '../../utils/transactionNotifications';
import {DOMAIN_STATUS, domainExpiresAt, domainStatus} from '../../utils/domainStatus';

const {dialog} = require('electron');

const analytics = aClientStub(() => require('electron').ipcRenderer);

const ITEM_PER_DROPDOWN = [
  {label: '5', value: 5},
  {label: '10', value: 10},
  {label: '20', value: 20},
  {label: '50', value: 50},
  {label: '100', value: 100},
  {label: '250', value: 250},
  {label: '500', value: 500},
];

const DM_ITEMS_PER_PAGE_KEY = 'domain-manager-items-per-page';
const DM_SORT_BY_KEY = 'domain-manager-sort-by';
const AVERAGE_BLOCK_TIME = 10 * 60 * 1000;

const SORT_DROPDOWN = [
  {labelKey: 'sortName', value: 'name-asc'},
  {labelKey: 'sortNameDesc', value: 'name-desc'},
  {labelKey: 'sortExpirationSoonest', value: 'expiration-asc'},
  {labelKey: 'sortExpirationLatest', value: 'expiration-desc'},
];

class DomainManager extends Component {
  static propTypes = {
    isFetching: PropTypes.bool.isRequired,
    getMyNames: PropTypes.func.isRequired,
    namesList: PropTypes.array.isRequired,
    names: PropTypes.object.isRequired,
  };

  static contextType = I18nContext;

  state = {
    query: '',
    isShowingNameClaimForPayment: false,
    isShowingBulkTransfer: false,
    isConfirmingBulkFinalize: false,
    currentPageIndex: 0,
    itemsPerPage: 10,
    sortBy: 'name-asc',
  };

  shouldComponentUpdate(nextProps, nextState) {
    return this.props.namesList.join('') !== nextProps.namesList.join('')
      || this.props.isFetching !== nextProps.isFetching
      || this.state.query !== nextState.query
      || this.state.isShowingNameClaimForPayment !== nextState.isShowingNameClaimForPayment
      || this.state.isShowingBulkTransfer !== nextState.isShowingBulkTransfer
      || this.state.isConfirmingBulkFinalize !== nextState.isConfirmingBulkFinalize
      || this.state.currentPageIndex !== nextState.currentPageIndex
      || this.state.itemsPerPage !== nextState.itemsPerPage
      || this.state.sortBy !== nextState.sortBy;
  }

  async componentDidMount() {
    this.props.getMyNames();
    const itemsPerPage = await dbClient.get(DM_ITEMS_PER_PAGE_KEY);
    const sortBy = await dbClient.get(DM_SORT_BY_KEY);

    this.setState({
      itemsPerPage: itemsPerPage || 10,
      sortBy: SORT_DROPDOWN.some(({ value }) => value === sortBy) ? sortBy : 'name-asc',
    });

    analytics.screenView('Domain Manager');
  }

  onChange = (name) => (e) => {
    this.setState({
      [name]: e.target.value,
    });
  };

  getNamesList() {
    let namesList = Array.from(this.props.namesList);
    let { query, sortBy } = this.state;

    if (query) {
      query = query.toLowerCase();
      namesList = namesList.filter(name => name.includes(query));
    }

    namesList.sort((a, b) => {
      const nameCompare = a.localeCompare(b);

      if (sortBy === 'name-desc') {
        return -nameCompare;
      }

      if (sortBy === 'expiration-asc' || sortBy === 'expiration-desc') {
        const aExpiration = this.getExpirationHeight(a);
        const bExpiration = this.getExpirationHeight(b);
        const expirationCompare = aExpiration - bExpiration;

        if (expirationCompare !== 0) {
          return sortBy === 'expiration-asc' ? expirationCompare : -expirationCompare;
        }
      }

      return nameCompare;
    });
    return namesList;
  }

  getExpirationHeight(name) {
    const domain = this.props.names[name];
    const network = networks[this.props.network];

    if (!domain?.renewal || !network?.names?.renewalWindow) {
      return Number.MAX_SAFE_INTEGER;
    }

    return domain.renewal + network.names.renewalWindow;
  }

  getSortDropdownItems() {
    const { t } = this.context;
    return SORT_DROPDOWN.map(({ labelKey, value }) => ({
      label: t(labelKey),
      value,
    }));
  }

  handleExportClick() {
    const {
      height,
      names,
      namesList,
      network,
    } = this.props;
    const renewalWindow = networks[network].names.renewalWindow;
    const headers = [
      'name',
      'expiration_height',
      'estimated_expiration_date',
      'renewal_height',
      'hns_paid',
      'transfer_height',
      'owner_hash',
      'owner_index',
    ];
    const rows = [...namesList].sort().map((name) => {
      const domain = names[name] || {};
      const expirationHeight = domain.renewal + renewalWindow;
      const expirationDate = height && expirationHeight
        ? moment().add((expirationHeight - height) * AVERAGE_BLOCK_TIME).format('YYYY-MM-DD')
        : '';

      return [
        formatName(name),
        expirationHeight || '',
        expirationDate,
        domain.renewal || '',
        typeof domain.highest === 'number' ? domain.highest / 1e6 : '',
        domain.transfer || '',
        domain.owner?.hash || '',
        typeof domain.owner?.index === 'number' ? domain.owner.index : '',
      ];
    });
    const data = [
      headers,
      ...rows,
    ].map(row => row.map(escapeCSVValue).join(',')).join('\n');

    let savePath = dialog.showSaveDialogSync({
      filters: [{name: 'spreadsheet', extensions: ['csv']}],
    });

    if (savePath) {
      fs.writeFile(savePath, data, (err) => {
        if (err) {
          throw err;
        }
      });
    }
  }

  handleFinalizeAll = async () => {
    const {
      finalizeAll,
      showError,
      showSuccess,
    } = this.props;

    const { t } = this.context;
    const finalizableNames = this.getFinalizableNames();

    if (!this.state.isConfirmingBulkFinalize) {
      return this.setState({ isConfirmingBulkFinalize: true });
    }

    try {
      const res = await finalizeAll();
      if (res !== null) {
        showSuccess(t('finalizeSuccess'));
      }
      await this.props.getMyNames();
      this.setState({ isConfirmingBulkFinalize: false });
    } catch (e) {
      showError(formatAtomicBatchFailure(e, finalizableNames, t('finalize'), {t}));
      await this.props.getMyNames();
      this.setState({ isConfirmingBulkFinalize: false });
    }
  };

  getFinalizableNames() {
    const {names, namesList} = this.props;

    return namesList.filter(name => {
      const domain = names[name];
      const remainingBlocks = (domain.transfer + networks[this.props.network].names.transferLockup) - this.props.height;
      return domain.transfer && remainingBlocks <= 0;
    });
  }

  renderGoTo(namesList) {
    const {currentPageIndex, itemsPerPage} = this.state;
    const { t } = this.context;

    const totalPages = Math.ceil(namesList.length / itemsPerPage);
    return (
      <div className="domain-manager__page-control__dropdowns">
        <div className="domain-manager__go-to">
          <div className="domain-manager__go-to__text">{`${t('itemsPerPage')}:`}</div>
          <Dropdown
            className="domain-manager__go-to__dropdown transactions__items-per__dropdown"
            items={ITEM_PER_DROPDOWN}
            onChange={async itemsPerPage => {
              await dbClient.put(DM_ITEMS_PER_PAGE_KEY, itemsPerPage);
              this.setState({
                itemsPerPage,
                currentPageIndex: 0,
              })
            }}
            currentIndex={ITEM_PER_DROPDOWN.findIndex(({ value }) => value === this.state.itemsPerPage)}
          />
        </div>
        <div className="domain-manager__go-to">
          <div className="domain-manager__go-to__text">{t('page')}</div>
          <Dropdown
            className="domain-manager__go-to__dropdown"
            items={Array(totalPages).fill(0).map((_, i) => ({label: `${i + 1}`}))}
            onChange={currentPageIndex => this.setState({currentPageIndex})}
            currentIndex={currentPageIndex}
          />
          <div className="domain-manager__go-to__total">{t('paginationOf', String(totalPages))}</div>
        </div>
      </div>
    );
  }

  renderControls(namesList) {
    const {
      currentPageIndex,
      itemsPerPage,
    } = this.state;

    const totalPages = Math.ceil(namesList.length / itemsPerPage);
    const pageIndices = getPageIndices(namesList, itemsPerPage, currentPageIndex);

    return (
      <div className="domain-manager__page-control">
        <div className="domain-manager__page-control__numbers">
          <div
            className="domain-manager__page-control__start"
            onClick={() => this.setState({
              currentPageIndex: Math.max(currentPageIndex - 1, 0),
            })}
          />
          {pageIndices.map((pageIndex, i) => {
            if (pageIndex === '...') {
              return (
                <div key={`${pageIndex}-${i}`} className="domain-manager__page-control__ellipsis">...</div>
              );
            }

            return (
              <div
                key={`${pageIndex}-${i}`}
                className={c('domain-manager__page-control__page', {
                  'domain-manager__page-control__page--active': currentPageIndex === pageIndex,
                })}
                onClick={() => this.setState({currentPageIndex: pageIndex})}
              >
                {pageIndex + 1}
              </div>
            );
          })}
          <div
            className="domain-manager__page-control__end"
            onClick={() => this.setState({
              currentPageIndex: Math.min(currentPageIndex + 1, totalPages - 1),
            })}
          />
        </div>
        {this.renderGoTo(namesList)}
      </div>
    );
  }

  renderBulkFinalize() {
    const finalizables = this.getFinalizableNames();

    return !!finalizables.length && (
      <button
        className="extension_cta_button domain-manager__export-btn"
        onClick={this.handleFinalizeAll}
      >
        {`${this.context.t('bulkFinalize')} (${finalizables.length})`}
      </button>
    )
  }

  renderList(namesList) {
    const {history} = this.props;
    const {t} = this.context;
    const {
      query,
      sortBy,
      currentPageIndex: i,
      itemsPerPage: n,
    } = this.state;

    const start = i * n;
    const end = start + n;
    const sortItems = this.getSortDropdownItems();

    return (
      <div className="domain-manager">
        <div className="domain-manager__buttons">
          <button
            className="extension_cta_button domain-manager__export-btn"
            onClick={this.handleExportClick.bind(this)}
          >
            {t('export')}
          </button>
          <button
            className="extension_cta_button domain-manager__export-btn"
            onClick={() => this.setState({
              isShowingNameClaimForPayment: true,
            })}
          >
            {t('claimPaidTransfer')}
          </button>
          <button
            className="extension_cta_button domain-manager__export-btn"
            onClick={() => this.setState({
              isShowingBulkTransfer: true,
            })}
          >
            {t('bulkTransfer')}
          </button>
          {this.renderBulkFinalize()}
        </div>
        <div className="domain-manager__filters">
          <BidSearchInput
            className="domain-manager__search"
            placeholder={t('domainSearchPlaceholder')}
            onChange={this.onChange('query')}
            value={query}
          />
          <div className="domain-manager__sort">
            <div className="domain-manager__sort__label">{`${t('sortBy')}:`}</div>
            <Dropdown
              className="domain-manager__sort__dropdown"
              items={sortItems}
              onChange={async nextSortBy => {
                await dbClient.put(DM_SORT_BY_KEY, nextSortBy);
                this.setState({
                  sortBy: nextSortBy,
                  currentPageIndex: 0,
                });
              }}
              currentIndex={SORT_DROPDOWN.findIndex(({ value }) => value === sortBy)}
            />
          </div>
        </div>
        <div className="domain-manager__list">
          {namesList.length ? namesList.slice(start, end).map(name => (
            <DomainCard
              key={name}
              name={name}
              t={t}
              height={this.props.height}
              onClick={() => history.push(`/domain_manager/${name}`)}
            />
          )) : (
            <div className="domain-manager__empty-row">{t('domainManagerEmpty')}</div>
          )}
        </div>
      </div>
    );
  }

  renderEmpty() {
    const { t } = this.context;
    return (
      <div className="domain-manager">
        <div className="domain-manager__buttons">
          <button
            className="extension_cta_button domain-manager__export-btn"
            onClick={() => this.setState({
              isShowingNameClaimForPayment: true,
            })}
          >
            {t('claimNamePaymentTitle')}
          </button>
        </div>
        <div className="domain-manager__empty-text">
          {t('domainManagerEmpty')}
        </div>
      </div>
    );
  }

  renderBody(namesList) {
    const {isFetching} = this.props;
    const { t } = this.context;

    if (isFetching) {
      return (
        <div className="domain-manager">
          <div className="domain-manager__loading">
            {t('loadingNDomains', namesList.length)}
          </div>
        </div>
      );
    }

    return this.renderList(namesList);
  }

  renderConfirmFinalizeModal() {
    if (this.state.isConfirmingBulkFinalize) {
      return (
        <BulkFinalizeWarningModal
          onClose={() => this.setState({ isConfirmingBulkFinalize: false })}
          onClick={this.handleFinalizeAll}
        />
      );
    }
  }

  // /domain_manager/<name> never read <name>. A name from outside the wallet therefore
  // rendered the wallet's own list: a management screen for a name it knows nothing about,
  // where every control is either absent or inapplicable. It says so instead, and offers the
  // one page that can actually show a name this wallet does not own.
  renderNotYours(name) {
    const {t} = this.context;

    return (
      <div className="domain-manager">
        <div className="domain-manager__not-yours">
          <h2>{t('domainNotYoursTitle')}</h2>
          <p>{t('domainNotYoursBody', formatName(name))}</p>
          <div className="domain-manager__not-yours-actions">
            <button
              type="button"
              className="domain-manager__not-yours-btn domain-manager__not-yours-btn--primary"
              onClick={() => this.props.history.push(`/domain/${name}`)}
            >
              {t('domainNotYoursOpen')}
            </button>
            <button
              type="button"
              className="domain-manager__not-yours-btn"
              onClick={() => this.props.history.push('/domain_manager')}
            >
              {t('domainNotYoursBack')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  render() {
    const namesList = this.getNamesList();
    const routeName = this.props.match?.params?.name;

    if (isForeignName(routeName, this.props.names, this.props.isFetching)) {
      return this.renderNotYours(routeName);
    }


    return (
      <>
        {this.renderBody(namesList)}
        {this.renderControls(namesList)}
        {this.renderConfirmFinalizeModal()}
        {this.state.isShowingBulkTransfer && (
          <BulkTransfer
            onClose={() => this.setState({
              isShowingBulkTransfer: false,
            })}
          />
        )}
        {this.state.isShowingNameClaimForPayment && (
          <ClaimNameForPayment
            onClose={() => this.setState({
              isShowingNameClaimForPayment: false,
            })}
          />
        )}
      </>
    );
  }
}

function escapeCSVValue(value) {
  const stringValue = String(value ?? '');
  return `"${stringValue.replace(/"/g, '""')}"`;
}

export default withRouter(
  connect(
    state => ({
      names: state.myDomains.names,
      isFetching: state.myDomains.isFetching,
      namesList: Object.keys(state.myDomains.names),
      height: state.node.chain.height,
      network: state.wallet.network,
    }),
    dispatch => ({
      getMyNames: () => dispatch(myDomainsActions.getMyNames()),
      finalizeAll: () => dispatch(finalizeAll()),
      showSuccess: (message) => dispatch(showSuccess(message)),
      showError: (message) => dispatch(showError(message)),
    }),
  )(DomainManager),
);


// One domain, one row. The list stopped being a table because a table gives every column
// the same weight, and three of the five columns were about a marketplace listing rather
// than about the name. What is left is what an owner has to act on: the name itself, where
// it stands, and when it lapses.
// A name in the address that the wallet does not hold. Not while the names are still loading:
// an empty list would read as "not yours" for a name that is.
export const isForeignName = (routeName, names, isFetching) => (
  !!routeName && !isFetching && !(names || {})[routeName]
);

const STATUS_LABEL = {
  [DOMAIN_STATUS.OWNED]: 'domainStatusOwned',
  [DOMAIN_STATUS.EXPIRING]: 'domainStatusExpiring',
  [DOMAIN_STATUS.EXPIRED]: 'expired',
  [DOMAIN_STATUS.TRANSFERRING]: 'transferring',
};

const DomainCard = connect(
  state => ({
    names: state.myDomains.names,
    network: state.wallet.network,
  }),
)(_DomainCard);

function _DomainCard(props) {
  const {name, names, network, height, onClick, t} = props;
  const domain = names[name] || {};
  const renewalWindow = networks[network] && networks[network].names
    ? networks[network].names.renewalWindow
    : undefined;
  const status = domainStatus(domain, height, renewalWindow);
  const expiresAt = domainExpiresAt(domain, renewalWindow);

  return (
    <button
      type="button"
      className={c('domain-card', status ? `domain-card--${status}` : null)}
      onClick={onClick}
      title={formatName(name)}
    >
      <span className="domain-card__name">{formatName(name)}</span>
      {status ? (
        <span className={`domain-card__status domain-card__status--${status}`}>
          {t(STATUS_LABEL[status])}
        </span>
      ) : null}
      <span className="domain-card__meta">
        <span className="domain-card__meta-label">{t('expiresOn')}</span>
        <span className="domain-card__meta-value">
          {expiresAt === null ? '\u2014' : <Blocktime height={expiresAt} format="ll" fromNow />}
        </span>
      </span>
      <span className="domain-card__chevron" aria-hidden="true" />
    </button>
  );
}
