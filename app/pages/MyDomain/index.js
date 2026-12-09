import React, { Component } from 'react';
import { withRouter } from 'react-router';
import { connect } from 'react-redux';
import { shell } from 'electron';
import PropTypes from 'prop-types';
import moment from 'moment';
import * as names from '../../ducks/names';
import './my-domain.scss';
import Tabs from '../../components/Tabs';
import DomainDetails from './DomainDetails';
import Records from '../../components/Records';
import BidHistory from '../Auction/BidHistory';
import { formatName } from '../../utils/nameHelpers';
import { showError, showSuccess } from '../../ducks/notifications';
import { fetchPendingTransactions } from '../../ducks/walletActions';
import { clientStub as aClientStub } from '../../background/analytics/client';
import TransferDetails from './TransferDetails';
import {I18nContext} from "../../utils/i18n";

const analytics = aClientStub(() => require('electron').ipcRenderer);

export class MyDomain extends Component {
  static propTypes = {
    domain: PropTypes.object,
    chain: PropTypes.object,
    name: PropTypes.string.isRequired,
    history: PropTypes.shape({
      push: PropTypes.func,
    }).isRequired,
    showError: PropTypes.func.isRequired,
    showSuccess: PropTypes.func.isRequired,
    sendRenewal: PropTypes.func.isRequired,
    getNameInfo: PropTypes.func.isRequired,
    fetchPendingTransactions: PropTypes.func.isRequired,
    explorer: PropTypes.object.isRequired,
  };

  static contextType = I18nContext;

  panelRef = React.createRef();

  state = {
    canonicalLoading: true,
    canonicalError: '',
    // The records are what a domain page is opened for, and they were the one section that
    // was always expanded before, so they stay the destination.
    activeTab: 'records',
  };

  selectTab = activeTab => {
    if (activeTab === this.state.activeTab) {
      return;
    }

    this.setState({activeTab});
  };

  componentDidUpdate(prevProps, prevState) {
    if (prevState.activeTab === this.state.activeTab) {
      return;
    }

    const panel = this.panelRef.current;

    if (!panel) {
      return;
    }

    // Restart the entrance on an element that must not be remounted: recreating the panel
    // would recreate the records inside it and discard an unsaved draft. Dropping the class,
    // reading a layout property to flush it, then re-adding it is what makes the animation
    // replay on a node that is already in the document.
    panel.classList.remove('my-domain__panel--enter');
    panel.getBoundingClientRect();
    panel.classList.add('my-domain__panel--enter');
  }

  async componentDidMount() {
    await this.refreshNameInfo();
    await this.props.fetchPendingTransactions();
    analytics.screenView('My Domains');
  }

  refreshNameInfo = async () => {
    const {t} = this.context;
    this.setState({canonicalLoading: true, canonicalError: ''});
    try {
      await this.props.getNameInfo();
      this.setState({canonicalLoading: false});
    } catch (error) {
      this.setState({
        canonicalLoading: false,
        canonicalError: t('myDomainCanonicalLoadErr'),
      });
    }
  };

  handleRegister = async () => {
    try {
      const res = await this.props.sendRegister(this.props.name);
      if (res !== null) {
        this.props.showSuccess(this.context.t('registerSuccess'));
        analytics.track('registered domain');
      }
    } catch (e) {
      this.props.showError(e.message);
    }
  };

  handleRenew = async () => {
    try {
      const res = await this.props.sendRenewal(this.props.name);
      if (res !== null) {
        this.props.showSuccess(this.context.t('renewSuccess'));
        analytics.track('renewed domain');
      }
    } catch (e) {
      this.props.showError(e.message);
    }
  };

  renderRegisterOrRenewal() {
    const {chain} = this.props;
    const {t} = this.context;
    const domain = this.props.domain || {};
    const info = domain.info || {};
    const stats = info.stats || {};

    if (!domain.isOwner) return;

    if (!stats.renewalPeriodStart) {
      return;
    }

    if (chain && (chain.height < stats.renewalPeriodStart)) {
      return;
    }

    // If registered, show renew
    if (info.registered) {
      if (domain.pendingOperation === 'RENEW') {
        return (
          <button type="button" className="my-domain__action my-domain__action--pending" disabled>
            {t('renewing')}...
          </button>
        );
      }

      return (
        <button type="button" className="my-domain__action" onClick={this.handleRenew}>
          {t('renew')}
        </button>
      );

    // Else, show register
    } else {
      if (domain.pendingOperation === 'REGISTER') {
        return (
          <button type="button" className="my-domain__action my-domain__action--pending" disabled>
            {t('registering')}...
          </button>
        );
      }

      return (
        <button type="button" className="my-domain__action" onClick={this.handleRegister}>
          {t('register')}
        </button>
      );
    }
  }

  render() {
    const {name, history, domain = {}} = this.props;
    const {t} = this.context;

    const tabs = [
      {id: 'details', label: t('domainDetails')},
      {id: 'records', label: t('records')},
      {id: 'selling', label: t('sellNameTitle')},
      {id: 'bids', label: t('bidsTitle')},
      ...(domain.isOwner ? [{id: 'transfer', label: t('transfer')}] : []),
    ];
    // A name can stop being owned while its page is open, which drops the transfer tab. Fall
    // back to the records rather than leaving a selected tab that no longer exists.
    const activeTab = tabs.some(tab => tab.id === this.state.activeTab)
      ? this.state.activeTab
      : 'records';

    const viewOnExplorer = () => {
      shell.openExternal(this.props.explorer.name.replace('%s', this.props.domain.name))
    }

    return (
      <div className="my-domain">
        <div
          className="my-domain__back-arrow"
          onClick={() => history.push('/domain_manager')}
        >
          {t('back')}
        </div>
        <div className="my-domain__header">
          <div className="my-domain__header__main">
            <div className="my-domain__header__title">
              {formatName(name)}
              <div
                className="my-domain__header__title__explorer-open-icon"
                onClick={viewOnExplorer} />
            </div>
            <div className="my-domain__header__expires-text">
              {this.renderExpireText()}
            </div>
          </div>
          {this.renderRegisterOrRenewal()}
        </div>
        <Tabs
          idPrefix="my-domain"
          label={formatName(name)}
          tabs={tabs}
          active={activeTab}
          onChange={this.selectTab}
        />
        <div
          ref={this.panelRef}
          className="my-domain__panel my-domain__panel--enter"
          role="tabpanel"
          aria-labelledby={`my-domain-tab-${activeTab}`}
        >
          {activeTab === 'details' ? <DomainDetails name={name} /> : null}
          {activeTab === 'bids' ? (
            this.props.domain
              ? (
                <BidHistory
                  bids={domain.bids || []}
                  reveals={domain.reveals || []}
                />
              )
              : <div className="my-domain__panel-empty">{t('loading')}</div>
          ) : null}
          {activeTab === 'transfer' && domain.isOwner ? <TransferDetails name={name} /> : null}
          {/* Records stays mounted whichever tab is showing: the selling panel reads its
              unsaved draft, so both halves have to be one instance and one state. */}
          <Records
            name={name}
            transferring={!!domain.info && domain.info.transfer !== 0}
            canonicalLoading={this.state.canonicalLoading}
            canonicalError={this.state.canonicalError}
            refreshCanonicalNameInfo={this.refreshNameInfo}
            editable
            visibleSection={
              activeTab === 'records' ? 'records'
                : activeTab === 'selling' ? 'selling'
                  : 'none'
            }
          />
        </div>
      </div>
    );
  }

  renderExpireText() {
    const {domain} = this.props;

    if (!domain || !domain.info || !domain.info.stats) {
      return;
    }

    const expired = moment().add(domain.info.stats.daysUntilExpire, 'd').format('YYYY-MM-DD');

    return `${this.context.t('expiresOn')} ${expired}`;
  }
}

export default withRouter(
  connect(
    ((state, ownProps) => ({
      name: ownProps.match.params.name,
      domain: state.names[ownProps.match.params.name],
      chain: state.node.chain,
      explorer: state.node.explorer,
    })),
    (dispatch, ownProps) => ({
      getNameInfo: () => dispatch(names.getNameInfo(ownProps.match.params.name)),
      sendRenewal: tld => dispatch(names.sendRenewal(tld)),
      sendRegister: tld => dispatch(names.sendRegister(tld)),
      showSuccess: (message) => dispatch(showSuccess(message)),
      showError: (message) => dispatch(showError(message)),
      fetchPendingTransactions: () => dispatch(fetchPendingTransactions()),
    }),
  )(MyDomain),
);
