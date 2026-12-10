import {reviewText} from '../../utils/reviewText';
import React, { Component } from 'react';
import PropTypes from 'prop-types';
import { withRouter } from 'react-router';
import { connect } from 'react-redux';
import cn from 'classnames';
import { Resource } from 'hsd/lib/dns/resource';
import Network from 'hsd/lib/protocol/network';
import CreateRecord from './CreateRecord';
import Record from './Record';
import EditableRecord from './EditableRecord';
import * as nameActions from '../../ducks/names';
import deepEqual from 'deep-equal';
import * as logger from '../../utils/logClient';
import { showSuccess } from '../../ducks/notifications';
import { clientStub as aClientStub } from '../../background/analytics/client';
import './records.scss';
import {clearDeeplinkParams} from "../../ducks/app";
import {deserializeRecord, serializeRecord, validate} from '../../utils/recordHelpers';
import {I18nContext} from "../../utils/i18n";
import fs from 'fs';
import ListingForm from '../../addons/shakex/ListingForm';
import MiniModal from '../Modal/MiniModal';
import {fieldsFor} from './recordFields';
import {LISTING_STATUS} from '../../constants/exchange';
import {buildSaleReview} from '../../addons/shakex/records';
import nodeClient from '../../utils/nodeClient';
import {assertCanonicalStillCurrent, parseActivateProposal} from '../../utils/activateProposal';

const {dialog} = require('electron');

const analytics = aClientStub(() => require('electron').ipcRenderer);

const DEFAULT_RESOURCE = {
  records: [],
};

function cloneResource(resource) {
  return resource ? JSON.parse(JSON.stringify(resource)) : null;
}

function makeDefaultResource() {
  return cloneResource(DEFAULT_RESOURCE);
}

export class Records extends Component {
  static contextType = I18nContext;

  static defaultProps = {
    visibleSection: 'records',
  };

  mounted = false;
  operations = {};

  componentDidMount() {
    this.mounted = true;
  }

  // A partially selected list has to say so, and indeterminate is only settable on the element.
  componentDidUpdate() {
    const input = this.selectAllRef;

    if (!input) {
      return;
    }

    const count = (this.state.updatedResource.records || []).length;
    input.indeterminate = this.state.selected.length > 0 && this.state.selected.length < count;
  }

  componentWillUnmount() {
    this.mounted = false;
    this.operations = {};
  }

  beginOperation = kind => {
    const operation = {
      kind, revision: this.state.contextRevision,
      name: this.props.name, network: this.props.network,
      wallet: this.props.walletId, generation: this.props.walletGeneration,
    };
    this.operations[kind] = operation;
    return operation;
  };

  isCurrentOperation = operation => this.mounted &&
    this.operations[operation.kind] === operation &&
    this.state.contextRevision === operation.revision &&
    this.props.name === operation.name && this.props.network === operation.network &&
    this.props.walletId === operation.wallet && this.props.walletGeneration === operation.generation;

  assertOperation = operation => {
    if (!this.isCurrentOperation(operation)) throw new Error(this.tr('recordsContextChanged'));
  };

  tr = (key, ...values) => reviewText(this.context.t, key, ...values);

  assertCurrent = (review, hex) => {
    try {
      assertCanonicalStillCurrent(review, hex);
    } catch (error) {
      throw new Error(this.tr('recordsStale'));
    }
  };

  static propTypes = {
    name: PropTypes.string.isRequired,
    resource: PropTypes.object,
    pendingData: PropTypes.object,
    deeplinkParams: PropTypes.object.isRequired,
    showSuccess: PropTypes.func.isRequired,
    sendUpdate: PropTypes.func.isRequired,
    clearDeeplinkParams: PropTypes.func.isRequired,
    transferring: PropTypes.bool.isRequired,
    editable: PropTypes.bool,
    // Which half of the records page is on screen: the records themselves, the selling panel,
    // or nothing while another tab is shown. Both halves stay in one instance because the
    // selling panel must be able to see whether the records have an unsaved draft.
    visibleSection: PropTypes.oneOf(['records', 'selling', 'none']),
    network: PropTypes.string.isRequired,
    loadCanonicalNameInfo: PropTypes.func.isRequired,
    refreshCanonicalNameInfo: PropTypes.func.isRequired,
    canonicalLoading: PropTypes.bool,
    canonicalError: PropTypes.string,
    openProposalFile: PropTypes.func.isRequired,
    readProposalFile: PropTypes.func.isRequired,
  };

  shouldComponentUpdate(nextProps, nextState, nextContext) {
    return !deepEqual(this.props, nextProps) || !deepEqual(this.state, nextState);
  }

  constructor(props) {
    super(props);
    const canonicalResource = cloneResource(props.resource);
    this.state = {
      contextRevision: 0,
      isUpdating: false,
      errorMessage: '',
      updatedResource: canonicalResource || makeDefaultResource(),
      canonicalResource,
      resourceName: props.name,
      resourceWallet: props.walletId,
      resourceGeneration: props.walletGeneration,
      resourceNetwork: props.network,
      isDirty: false,
      isRefreshingRecords: false,
      refreshError: '',
      importReview: null,
      isImporting: false,
      saleProvider: null,
      // Rows that are being edited, or a create form with text in it, are changes the
      // submit button has to know about even though they are not staged yet.
      pendingCount: 0,
      isConfirmingSubmit: false,
      // Which records the batch actions act on, by their index in the draft. Indices are the
      // only identity a draft has, so anything that shifts them clears the selection.
      selected: [],
      batchEditing: false,
      replacing: null,
    };
    this.pendingCommits = new Map();
  }

  static getDerivedStateFromProps(props, state) {
    const nameChanged = props.name !== state.resourceName || props.walletId !== state.resourceWallet || props.walletGeneration !== state.resourceGeneration || props.network !== state.resourceNetwork;
    const canonicalChanged = !deepEqual(props.resource || null, state.canonicalResource);
    let nextState = null;

    if (nameChanged) {
      const canonicalResource = cloneResource(props.resource);
      nextState = {
        contextRevision: state.contextRevision + 1,
        isUpdating: false,
        isImporting: false,
        saleProvider: null,
        pendingCount: 0,
        isConfirmingSubmit: false,
        selected: [],
        batchEditing: false,
        replacing: null,
        isRefreshingRecords: false,
        errorMessage: '',
        resourceName: props.name,
        resourceWallet: props.walletId,
        resourceGeneration: props.walletGeneration,
        resourceNetwork: props.network,
        canonicalResource,
        updatedResource: canonicalResource || makeDefaultResource(),
        isDirty: false,
        refreshError: '',
        importReview: null,
      };
    } else if (canonicalChanged) {
      const canonicalResource = cloneResource(props.resource);
      nextState = {
        canonicalResource,
        ...(!state.isDirty ? {
          updatedResource: canonicalResource || makeDefaultResource(),
        } : {}),
      };
    }

    if (!!Object.keys(props.deeplinkParams).length && props.domain && props.domain.isOwner) {
      props.clearDeeplinkParams();
      const baseResource = cloneResource(
        (nextState && nextState.updatedResource) || state.updatedResource || props.resource
      ) || makeDefaultResource();

      const {raw, ...params} = props.deeplinkParams

      if (raw) {
        const { records } = Resource.decode(new Buffer(raw, 'hex')).toJSON();
        baseResource.records.push(...records);
      }

      Object.entries(params)
        .forEach(([type, value]) => {
          const record = deserializeRecord({type: type.toUpperCase(), value});
          baseResource.records.push(record)
        })

      return {
        ...(nextState || {}),
        updatedResource: baseResource,
        isDirty: true,
      };
    }

    return nextState;
  }

  hasChanged = () => {
    const oldResource = this.props.resource;
    const updatedResource = this.state.updatedResource;

    return !deepEqual(oldResource || DEFAULT_RESOURCE, updatedResource || DEFAULT_RESOURCE);
  };

  // Rows register how to finish their own edit. Nothing here reads child state - it holds a
  // callable and nothing else - and a row that stops editing removes itself.
  registerPending = (id, entry) => {
    if (!id) {
      return;
    }

    if (entry) {
      this.pendingCommits.set(id, entry);
    } else {
      this.pendingCommits.delete(id);
    }

    if (this.state.pendingCount !== this.pendingCommits.size) {
      this.setState({pendingCount: this.pendingCommits.size});
    }
  };

  selectable = () => Boolean(this.props.editable);

  toggleSelect = (index, checked) => this.setState(state => {
    const selected = state.selected.filter(i => i !== index);
    return {selected: checked ? [...selected, index].sort((a, b) => a - b) : selected};
  });

  toggleSelectAll = checked => {
    const count = (this.state.updatedResource.records || []).length;
    this.setState({selected: checked ? Array.from({length: count}, (_, i) => i) : []});
  };

  clearSelection = () => this.setState({selected: [], batchEditing: false, replacing: null});

  // One click puts the whole selection into edit mode; each row keeps its own inputs and its
  // own validation, and "apply all" stages them together.
  startBatchEdit = () => {
    if (!this.state.selected.length || this.state.pendingCount) {
      return;
    }

    this.setState({batchEditing: true, errorMessage: ''});
  };

  // Removing rows renumbers the rest, and a row that is being edited registered its commit
  // against the old numbering. Rather than let a stale index write to the wrong record, the
  // batch actions are unavailable while anything is in progress.
  deleteSelected = () => {
    const {selected} = this.state;

    if (!selected.length) {
      return;
    }

    if (this.state.pendingCount) {
      this.setState({errorMessage: this.tr('recordsStructuralWhileEditing')});
      return;
    }

    const remove = new Set(selected);
    const next = JSON.parse(JSON.stringify(this.state.updatedResource));
    next.records = next.records.filter((record, i) => !remove.has(i));

    this.setState({
      updatedResource: next,
      isDirty: true,
      selected: [],
      batchEditing: false,
      errorMessage: '',
    });
  };

  // The fields every selected record has in common. A field only one of them has cannot be
  // set to one value across the set, so it is not offered.
  replaceFieldOptions = () => {
    const records = this.state.updatedResource.records || [];
    const chosen = this.state.selected.map(i => records[i]).filter(Boolean);

    if (!chosen.length) {
      return [];
    }

    return fieldsFor(chosen[0].type)
      .filter(field => chosen.every(record => fieldsFor(record.type).some(f => f.key === field.key)))
      .map(field => ({
        key: field.key,
        label: this.tr(field.label),
        numeric: Boolean(field.numeric),
      }));
  };

  openReplace = () => {
    const options = this.replaceFieldOptions();

    if (!options.length || this.state.pendingCount) {
      return;
    }

    this.setState({replacing: {fieldKey: options[0].key, value: '', errorMessage: ''}});
  };

  cancelReplace = () => this.setState({replacing: null});

  applyReplace = () => {
    const {replacing, selected} = this.state;

    if (!replacing) {
      return;
    }

    const options = this.replaceFieldOptions();
    const option = options.find(entry => entry.key === replacing.fieldKey);
    const raw = String(replacing.value || '').trim();

    if (!option) {
      this.setState({replacing: {...replacing, errorMessage: this.tr('recordsReplaceNoCommon')}});
      return;
    }

    if (!raw) {
      this.setState({replacing: {...replacing, errorMessage: this.tr('recordFieldRequired', option.label)}});
      return;
    }

    if (option.numeric && !/^\d+$/.test(raw)) {
      this.setState({replacing: {...replacing, errorMessage: this.tr('recordFieldWholeNumber', option.label)}});
      return;
    }

    // Every candidate is validated before anything is written: a value that is fine for one
    // record type can be wrong for another, and a half-applied batch would be worse than none.
    const next = JSON.parse(JSON.stringify(this.state.updatedResource));
    const value = option.numeric ? Number(raw) : raw;

    for (const index of selected) {
      const record = next.records[index];

      if (!record) {
        continue;
      }

      const candidate = {...record, [option.key]: value};
      const error = validate(candidate, this.context.t);

      if (error) {
        this.setState({replacing: {...replacing, errorMessage: error}});
        return;
      }

      next.records[index] = candidate;
    }

    this.setState({
      updatedResource: next,
      isDirty: true,
      selected: [],
      batchEditing: false,
      replacing: null,
      errorMessage: '',
    });
  };

  // The submit button used to be disabled until something was staged, so a half-typed row
  // left you with a dead button and no explanation. It is pressable whenever there is either
  // a staged change or something in progress, and the in-progress case asks first.
  onSubmitClick = () => {
    if (this.state.isUpdating || this.state.isImporting) {
      return;
    }

    if (this.pendingCommits.size) {
      return this.setState({isConfirmingSubmit: true});
    }

    return this.sendUpdate();
  };

  cancelSubmit = () => this.setState({isConfirmingSubmit: false});

  // "Saved" means staged. With nothing staged this would buy a transaction that writes the
  // resource back unchanged, so it only closes the dialog.
  submitSavedOnly = () => {
    this.setState({isConfirmingSubmit: false});

    if (!this.hasChanged()) {
      return;
    }

    return this.sendUpdate();
  };

  // Applies every in-progress row, then sends one transaction. A row that fails validation
  // stops the whole thing: sending the rest would leave the user with a partially applied
  // update and no hint about which value was rejected.
  // Applies every in-progress row to the draft and returns the result, or null when one of
  // them was rejected. A row that fails validation stops the whole merge: applying the rest
  // would leave a partially edited resource with no hint about which value was refused.
  mergePending = async () => {
    const merged = JSON.parse(JSON.stringify(this.state.updatedResource));
    const additions = [];
    const failures = [];

    for (const entry of Array.from(this.pendingCommits.values())) {
      let record;
      try {
        record = await entry.commit();
      } catch (e) {
        failures.push(e.message);
        continue;
      }

      if (entry.kind === 'edit') {
        merged.records[entry.index] = record;
      } else {
        additions.push(record);
      }
    }

    if (failures.length) {
      this.setState({errorMessage: failures[0]});
      return null;
    }

    merged.records.push(...additions);
    return merged;
  };

  submitAll = async () => {
    const merged = await this.mergePending();

    if (!merged) {
      this.setState({isConfirmingSubmit: false});
      return;
    }

    // If the rows brought the resource back to what is already on chain, there is nothing to
    // send. Paying for a no-op update would be worse than the two-step this replaces.
    if (deepEqual(this.props.resource || DEFAULT_RESOURCE, merged || DEFAULT_RESOURCE)) {
      this.setState({
        updatedResource: merged,
        isDirty: false,
        isConfirmingSubmit: false,
        selected: [],
        batchEditing: false,
      });
      return;
    }

    this.setState({
      updatedResource: merged,
      isDirty: true,
      isConfirmingSubmit: false,
      selected: [],
      batchEditing: false,
    });
    await this.sendUpdate(merged);
  };

  // Stages every in-progress row without sending anything. The rows were validated by the
  // merge, so this only puts them in the draft and lets the user look at the result before
  // paying for the single transaction that writes it.
  applyAllPending = async () => {
    const merged = await this.mergePending();

    if (!merged) {
      return;
    }

    const unchanged = deepEqual(this.props.resource || DEFAULT_RESOURCE, merged || DEFAULT_RESOURCE);
    this.setState({
      updatedResource: merged,
      isDirty: !unchanged,
      errorMessage: '',
      selected: [],
      batchEditing: false,
    });
  };

  sendUpdate = async (resourceOverride) => {
    if (!this.mounted || this.state.isUpdating) return;
    const operation = this.beginOperation('submit');
    const {importReview: review} = this.state;
    // "Submit everything" has already merged the in-progress edits into a resource of its
    // own, so it hands that over instead of waiting for its own setState to land.
    const updatedResource = resourceOverride || this.state.updatedResource;
    const assertContext = () => this.assertOperation(operation);
    const assertSaleAvailable = () => {
      assertContext();
      if (!this.props.domain?.isOwner || this.props.pendingData || this.props.transferring || this.props.domain.pendingOperation) {
        throw new Error(this.tr('recordsUnavailable'));
      }
    };
    const recheckSale = review?.kind === 'shakex' ? async () => {
      assertSaleAvailable();
      const latest = await this.props.loadCanonicalNameInfo(operation.name);
      assertSaleAvailable();
      if (!latest?.info || latest.info.transfer || latest.info.revoked) throw new Error(this.tr('recordsUnavailable'));
      this.assertCurrent(review, latest.info.data || '00');
    } : undefined;
    this.setState({isUpdating: true, errorMessage: ''});
    try {
      if (review?.kind === 'shakex') assertSaleAvailable();
      if (review) {
        const result = await this.props.loadCanonicalNameInfo(operation.name);
        assertContext();
        if (!result?.info) throw new Error(this.tr('recordsReloadFailed'));
        if (review.kind === 'shakex' && (result.info.transfer || result.info.revoked)) {
          throw new Error(this.tr('recordsTransferring'));
        }
        this.assertCurrent(review, result.info.data || '00');
      }
      assertContext();
      // The synchronous guard also runs immediately before the host wallet call,
      // after its unlock, review and local-storage awaits have completed.
      const res = await this.props.sendUpdate(operation.name, updatedResource, recheckSale,
        review?.kind === 'shakex' ? assertSaleAvailable : assertContext);
      if (!this.isCurrentOperation(operation)) return;
      this.setState({
        isUpdating: false,
        ...(res !== null ? {isDirty: false, importReview: null} : {}),
      });
      if (res !== null) {
        this.props.showSuccess(this.context.t('updateSuccess'));
        analytics.track('updated domain');
      }
    } catch (e) {
      if (!this.isCurrentOperation(operation)) return;
      logger.error(`Error received from Records.js - sendUpdate\n\n${e.message}\n${e.stack}\n`);
      this.setState({isUpdating: false, errorMessage: e.message});
    } finally {
      if (this.operations.submit === operation) delete this.operations.submit;
    }
  };

  onCreate = async (record) => {
    const updatedResource = JSON.parse(JSON.stringify(this.state.updatedResource));
    updatedResource.records.push(record);
    this.setState({
      updatedResource,
      isDirty: true,
      importReview: null,
    });
  };

  onRemove = i => {
    // Removing renumbers the rows after it, and a row that is being edited registered its
    // commit against the old numbering. Refusing is better than letting that commit land on
    // whichever record now holds the index.
    if (this.state.pendingCount) {
      this.setState({errorMessage: this.tr('recordsStructuralWhileEditing')});
      return;
    }

    const updatedResource = JSON.parse(JSON.stringify(this.state.updatedResource));
    updatedResource.records.splice(i, 1);
    this.setState({
      updatedResource,
      isDirty: true,
      importReview: null,
    });
  };

  makeOnEdit = i => async (record) => {
    const updatedResource = JSON.parse(JSON.stringify(this.state.updatedResource));
    updatedResource.records[i] = record;
    this.setState({
      updatedResource,
      isDirty: true,
      importReview: null,
    });
  };

  refreshRecords = async () => {
    if (!this.mounted || this.state.isDirty || this.state.isRefreshingRecords) return;
    const operation = this.beginOperation('refresh');
    this.setState({isRefreshingRecords: true, refreshError: ''});
    try {
      await this.props.refreshCanonicalNameInfo(operation.name);
      if (this.isCurrentOperation(operation)) this.setState({isRefreshingRecords: false});
    } catch (error) {
      if (!this.isCurrentOperation(operation)) return;
      logger.error(`Error received from Records.js - refreshRecords\n\n${error.message}\n${error.stack}\n`);
      this.setState({isRefreshingRecords: false, refreshError: error.message || this.tr('recordsRefreshFailed')});
    } finally {
      if (this.operations.refresh === operation) delete this.operations.refresh;
    }
  };

  onStageSale = async options => {
    if (!this.mounted) return;
    if (!this.props.domain?.isOwner || this.props.pendingData || this.props.transferring ||
        this.props.domain.pendingOperation || this.state.isDirty || this.state.isUpdating || this.state.isImporting) {
      this.setState({errorMessage: this.tr('shakexPendingOrDirty')});
      return;
    }
    const operation = this.beginOperation('draft');
    this.setState({isImporting: true, errorMessage: ''});
    try {
      const result = await this.props.loadCanonicalNameInfo(operation.name);
      if (!this.isCurrentOperation(operation)) return;
      if (!result?.info || !this.props.domain?.isOwner || this.props.domain.pendingOperation || this.props.transferring || this.props.pendingData) {
        throw new Error(this.tr('recordsUpdateUnavailable'));
      }
      if (result.info.transfer || result.info.revoked) throw new Error(this.tr('recordsTransferring'));
      const importReview = buildSaleReview(result.info.data || '00', options, this.context.t);
      this.setState({importReview, updatedResource: importReview.afterResource, isDirty: true});
    } catch (error) {
      if (this.isCurrentOperation(operation)) this.setState({errorMessage: error.message});
    } finally {
      if (this.isCurrentOperation(operation)) this.setState({isImporting: false});
      if (this.operations.draft === operation) delete this.operations.draft;
    }
  };

  onImportProposal = async () => {
    if (!this.mounted || this.state.isImporting || this.state.isUpdating) return;
    if (!this.props.domain || !this.props.domain.isOwner) {
      this.setState({errorMessage: this.tr('recordsImportOwnerOnly')});
      return;
    }
    if (this.props.pendingData) {
      this.setState({errorMessage: this.tr('recordsImportPending')});
      return;
    }
    const operation = this.beginOperation('draft');
    this.setState({isImporting: true, errorMessage: ''});
    try {
      const result = await this.props.openProposalFile({
        properties: ['openFile'],
        filters: [{name: this.tr('recordsProposalFile'), extensions: ['json']}],
      });
      if (!this.isCurrentOperation(operation)) return;
      if (result.canceled || !result.filePaths || !result.filePaths[0]) return;
      const contents = await this.props.readProposalFile(result.filePaths[0]);
      if (!this.isCurrentOperation(operation)) return;
      const nameInfo = await this.props.loadCanonicalNameInfo(operation.name);
      if (!this.isCurrentOperation(operation)) return;
      if (!nameInfo?.info) throw new Error(this.tr('recordsLoadFailed'));
      const importReview = parseActivateProposal(contents, {
        expectedName: operation.name,
        expectedNetwork: operation.network,
        currentResourceHex: nameInfo.info.data || '00',
      });
      this.setState({updatedResource: importReview.afterResource, isDirty: true, importReview, errorMessage: ''});
    } catch (error) {
      if (this.isCurrentOperation(operation)) this.setState({errorMessage: error.message});
    } finally {
      if (this.isCurrentOperation(operation)) this.setState({isImporting: false});
      if (this.operations.draft === operation) delete this.operations.draft;
    }
  };

  renderRows() {
    const resource = this.state.updatedResource;
    const oldResource = this.props.resource;

    if (this.props.editable) {
      return resource.records.map((record, i) => {
        const oldrecord = oldResource && oldResource.records[i];
        return (
          <EditableRecord
            key={`${this.props.name}-${record.type}-${i}`}
            className={deepEqual(oldrecord, record) ? '' : 'edited-record'}
            name={this.props.name}
            record={record}
            onEdit={this.makeOnEdit(i)}
            onRemove={() => this.onRemove(i)}
            pendingId={`${this.props.name}-${i}`}
            index={i}
            registerPending={this.registerPending}
            selected={this.state.selected.includes(i)}
            onSelect={this.toggleSelect}
            forceEditing={this.state.batchEditing && this.state.selected.includes(i)}
            disabled={!this.props.domain || !this.props.domain.isOwner || this.state.isImporting || this.state.importReview?.kind === 'shakex'}
          />
        );
      });

    } else {
      const records = (this.props.resource && this.props.resource.records) || [];
      return records.map((record, i) => {
        return (
          <Record
            key={`${this.props.name}-${record.type}-${i}`}
            className="domain-detail-records"
            name={this.props.name}
            record={record}
          />
        );
      });
    }
  }

  renderCreateRecord() {
    return (
      <CreateRecord
        name={this.props.name}
        onCreate={this.onCreate}
        pendingId={`${this.props.name}-create`}
        registerPending={this.registerPending}
        disabled={!this.props.domain || !this.props.domain.isOwner || this.state.isImporting || this.state.importReview?.kind === 'shakex'}
      />
    );
  }

  renderActionBar() {
    const owner = this.props.domain && this.props.domain.isOwner;

    if (!owner) {
      return null;
    }

    return (
      <div className="records__bar">
        {this.state.errorMessage
          ? <div className="records__bar-note"><div className="records__bar-error">{this.state.errorMessage}</div></div>
          : null}
        <div className="records__bar-actions">
          <button
            type="button"
            className="records__bar-button"
            disabled={this.state.isImporting || this.state.isUpdating || Boolean(this.props.pendingData) || this.state.importReview?.kind === 'shakex'}
            onClick={this.onImportProposal}
          >
            {this.state.isImporting ? this.tr('recordsImporting') : this.tr('recordsImport')}
          </button>
          <button
            type="button"
            className="records__bar-button records__bar-button--primary"
            disabled={(!this.hasChanged() && !this.state.pendingCount) || this.state.isUpdating || this.state.isImporting}
            onClick={this.onSubmitClick}
          >
            {this.tr('recordsSubmit')}
          </button>
          <button
            type="button"
            className="records__bar-button"
            disabled={!this.state.pendingCount || this.state.isUpdating || this.state.isImporting}
            onClick={this.applyAllPending}
          >
            {this.tr('recordsApplyPending')}
          </button>
          <button
            type="button"
            className="records__bar-button records__bar-button--quiet"
            onClick={() => this.setState({
              updatedResource: cloneResource(this.props.resource) || makeDefaultResource(),
              isDirty: false,
              importReview: null,
              errorMessage: '',
            })}
            disabled={!this.hasChanged() || this.state.isUpdating || this.state.isImporting}
          >
            {this.tr('recordsDiscard')}
          </button>
        </div>
      </div>
    );
  }

  renderSelectionBar() {
    const {selected, pendingCount} = this.state;

    if (!selected.length) {
      return null;
    }

    const replaceOptions = this.replaceFieldOptions();
    const busy = Boolean(pendingCount);

    return (
      <div className="records__selection">
        <span className="records__selection-count">
          {this.tr('recordsSelectedCount', selected.length)}
        </span>
        <div className="records__selection-actions">
          <button
            type="button"
            className="records__bar-button"
            disabled={busy}
            onClick={this.startBatchEdit}
          >
            {this.tr('recordsEditSelected')}
          </button>
          <button
            type="button"
            className="records__bar-button"
            disabled={busy || !replaceOptions.length}
            title={replaceOptions.length ? undefined : this.tr('recordsReplaceNoCommon')}
            onClick={this.openReplace}
          >
            {this.tr('recordsReplaceField')}
          </button>
          <button
            type="button"
            className="records__bar-button records__bar-button--danger"
            disabled={busy}
            onClick={this.deleteSelected}
          >
            {this.tr('recordsDeleteSelected', selected.length)}
          </button>
          <button
            type="button"
            className="records__bar-button records__bar-button--quiet"
            onClick={this.clearSelection}
          >
            {this.tr('recordsClearSelection')}
          </button>
        </div>
      </div>
    );
  }

  renderReplaceModal() {
    const {replacing} = this.state;

    if (!replacing) {
      return null;
    }

    const options = this.replaceFieldOptions();
    const option = options.find(entry => entry.key === replacing.fieldKey) || options[0];

    return (
      <MiniModal
        title={this.tr('recordsReplaceTitle')}
        onClose={this.cancelReplace}
        closeRoute={null}
      >
        <p className="records__replace-help">
          {this.tr('recordsReplaceHelp', this.state.selected.length)}
        </p>
        <div className="records__add-row">
          {options.length > 1 ? (
            <label className="records__field records__field--type">
              <span className="records__label">{this.tr('recordsReplaceFieldLabel')}</span>
              <select
                className="records__select"
                value={replacing.fieldKey}
                onChange={e => this.setState({
                  replacing: {...replacing, fieldKey: e.target.value, errorMessage: ''},
                })}
              >
                {options.map(entry => (
                  <option key={entry.key} value={entry.key}>{entry.label}</option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="records__field records__field--value">
            <span className="records__label">{option ? option.label : ''}</span>
            <input
              type="text"
              className="records__input"
              value={replacing.value}
              autoFocus
              spellCheck={false}
              autoComplete="off"
              onChange={e => this.setState({
                replacing: {...replacing, value: e.target.value, errorMessage: ''},
              })}
            />
          </label>
        </div>
        {replacing.errorMessage
          ? <div className="records__error">{replacing.errorMessage}</div>
          : null}
        <div className="records__selection-actions records__selection-actions--end">
          <button
            type="button"
            className="records__bar-button records__bar-button--quiet"
            onClick={this.cancelReplace}
          >
            {this.tr('cancel')}
          </button>
          <button
            type="button"
            className="records__bar-button"
            onClick={this.applyReplace}
          >
            {this.tr('recordsReplaceApply')}
          </button>
        </div>
      </MiniModal>
    );
  }

  renderSubmitConfirmation() {
    if (!this.state.isConfirmingSubmit) {
      return null;
    }

    const count = this.state.pendingCount;
    return (
      <MiniModal
        title={this.tr('recordsUnsavedTitle')}
        onClose={this.cancelSubmit}
        closeRoute={null}
      >
        <p className="records-table__unsaved-message">
          {this.tr('recordsUnsavedBody', count)}
        </p>
        <div className="records-table__unsaved-actions">
          <button
            type="button"
            className="records-table__unsaved-actions__cancel"
            onClick={this.cancelSubmit}
          >
            {this.tr('cancel')}
          </button>
          <button
            type="button"
            className="records-table__unsaved-actions__saved"
            disabled={!this.hasChanged()}
            onClick={this.submitSavedOnly}
          >
            {this.tr('recordsSubmitSavedOnly')}
          </button>
          <button
            type="button"
            className="records-table__unsaved-actions__all"
            onClick={this.submitAll}
          >
            {this.tr('recordsSubmitAll', count)}
          </button>
        </div>
      </MiniModal>
    );
  }

  renderRefreshStatus() {
    if (!this.props.editable) return null;

    const isRefreshing = this.props.canonicalLoading || this.state.isRefreshingRecords;
    const error = this.state.refreshError || this.props.canonicalError;
    return (
      <div className={cn('records-table__refresh-status', {
        'records-table__refresh-status--error': error,
      })}>
        <div className="records-table__refresh-status__message">
          {error
            ? this.tr('recordsRefreshError', error)
            : isRefreshing
              ? this.tr('recordsRefreshingCanonical')
              : this.state.isDirty
                ? this.tr('recordsPreservedDraft')
                : this.tr('recordsCanonicalNotice')}
        </div>
        <button
          className="records-table__refresh-status__button"
          onClick={this.refreshRecords}
          disabled={this.state.isDirty || isRefreshing || this.state.isUpdating || this.state.isImporting}
        >
          {isRefreshing ? this.tr('recordsRefreshing') : this.tr('recordsRefresh')}
        </button>
      </div>
    );
  }

  renderImportReview() {
    const review = this.state.importReview;
    if (!review) return null;

    const renderResource = (resource, label) => (
      <div className="activate-import-review__resource">
        <h4>{label} <span>{this.tr(resource.records.length === 1 ? 'recordsCountOne' : 'recordsCountMany', resource.records.length)}</span></h4>
        {resource.records.length === 0
          ? <div className="activate-import-review__empty">{this.tr('recordsEmpty')}</div>
          : resource.records.map((record, index) => (
            <div className="activate-import-review__record" key={`${label}-${record.type}-${index}`}>
              <b>{record.type}</b>
              <code>{record.type === 'TXT' ? (record.txt || []).map(value => JSON.stringify(value)).join(' ') : serializeRecord(record)}</code>
            </div>
          ))}
      </div>
    );

    return (
      <section className={cn("activate-import-review", {"activate-import-review--shakex": review.kind === "shakex"})} aria-label={review.kind === "shakex" ? this.tr('shakexReviewAriaLabel') : this.tr('recordsReviewAriaLabel')}>
        <div className="activate-import-review__header">
          <div>
            <strong>{review.kind === 'shakex' ? this.tr('shakexReviewTitle') : this.tr('recordsReviewTitle')}</strong>
            <p>{this.tr('recordsReviewHelp')}</p>
          </div>
          <span>{review.kind === 'shakex' ? this.tr('shakexResourceBytes', review.bytes) : `v${review.proposal.version}`}</span>
        </div>
        <div className="activate-import-review__grid">
          {renderResource(review.beforeResource, this.tr('recordsBefore'))}
          {renderResource(review.afterResource, this.tr('recordsAfter'))}
        </div>
      </section>
    );
  }

  renderPendingUpdateOverlay() {
    const {t} = this.context;
    return (
      <div className="records-table__pending-overlay">
        <div className="records-table__pending-overlay__content">{t('updatingRecords')}</div>
      </div>
    );
  }

  renderTransferringOverlay() {
    const {t} = this.context;
    return (
      <div className="records-table__pending-overlay">
        <div className="records-table__pending-overlay__content">{t('updateDuringTransfer')}</div>
      </div>
    );
  }

  // The tree block the current records are committed at. A tree update lands on the first
  // interval boundary at or after the transaction that wrote them, so the block is derived
  // from the name's last UPDATE or REGISTER rather than from the clock.
  getCommitBlock() {
    const {currentHeight, network: networkId} = this.props;

    // The header shows this count in every mode, including places that render the records
    // read-only and do not resolve a network. Without one there is no block to name, and the
    // count is shown on its own.
    if (!networkId || typeof currentHeight !== 'number') {
      return null;
    }

    const {treeInterval} = Network.get(networkId).names;
    const {height, covenant} = this.props.domain?.lastTx || {};
    const wroteRecords = height && (covenant.action === 'UPDATE' || covenant.action === 'REGISTER');

    if (!wroteRecords) {
      // Nothing has written records yet, so there is no committed block to name. Saying
      // "last committed block" here would name a block that never held these records.
      return {
        block: currentHeight + (treeInterval - (currentHeight % treeInterval)),
        state: 'next',
      };
    }

    const block = height + (treeInterval - (height % treeInterval));
    return {block, state: currentHeight < block ? 'pending' : 'committed'};
  }

  // The record count, with the commit block in the same line. It used to be two separate
  // pieces of text - a count on one side and a sentence about the tree update on the other -
  // which read as two unrelated statements and collided in the header.
  renderRecordCount(rowCount) {
    const countKey = rowCount === 1 ? 'recordsCountOne' : 'recordsCountMany';
    const commit = this.getCommitBlock();

    if (!commit || typeof commit.block !== 'number') {
      return this.tr(countKey, rowCount);
    }

    const suffixKey = {
      committed: 'recordsCountSuffixCommitted',
      pending: 'recordsCountSuffixPending',
      next: 'recordsCountSuffixNext',
    }[commit.state];

    return this.tr(countKey, rowCount) + this.tr(suffixKey, commit.block);
  }

  render() {
    const {t} = this.context;

    // The records and the selling panel are two sections of one page, but they share this
    // component's draft state, so the page switches which half is drawn instead of mounting
    // two instances that would each think the draft was empty.
    if (this.props.visibleSection === 'none') {
      return null;
    }

    if (this.props.visibleSection === 'selling') {
      return this.props.domain && this.props.domain.isOwner
        ? <div className="records__selling">{this.renderSellingOptions()}</div>
        : null;
    }
    const {
      editable,
      pendingData,
      transferring,
      domain = {},
      resource
    } = this.props;

    const isCanonicalLoading = editable
      && (this.props.canonicalLoading || this.state.isRefreshingRecords)
      && !this.state.isDirty
      && !this.state.updatedResource.records.length;
    const canonicalError = this.state.refreshError || this.props.canonicalError;

    if (!editable && (!resource || !resource.records.length)) {
      return <div className="auction-panel__header__content">{t('none')}</div>
    }

    if (isCanonicalLoading || (editable && canonicalError && !this.state.updatedResource.records.length && !this.state.isDirty)) {
      return this.renderRefreshStatus();
    }

    const rowCount = (this.state.updatedResource.records || []).length;

    const records = (
      <div className="records">
        {this.renderRefreshStatus()}
        {this.renderImportReview()}
        <div className={cn('records__card', {'records__card--pending': pendingData})}>
          <div className="records__head">
            <h2 className="records__title">{t('records')}</h2>
            <span className="records__count">{this.renderRecordCount(rowCount)}</span>
          </div>
          {this.renderSelectionBar()}
          <div className="records__table-wrap">
            <table className="records__table">
              <thead>
                <tr>
                  {this.selectable() ? (
                    <th scope="col" className="records__th records__th--select">
                      <input
                        type="checkbox"
                        className="records__checkbox"
                        ref={element => {
                          this.selectAllRef = element;
                        }}
                        checked={rowCount > 0 && this.state.selected.length === rowCount}
                        disabled={!rowCount}
                        aria-label={this.tr('recordsSelectAll')}
                        onChange={e => this.toggleSelectAll(e.target.checked)}
                      />
                    </th>
                  ) : null}
                  <th scope="col" className="records__th records__th--type">
                    {this.tr('recordsType')}
                  </th>
                  <th scope="col" className="records__th">
                    {this.tr('recordsValue')}
                  </th>
                  <th scope="col" className="records__th records__th--actions">
                    <span className="records__visually-hidden">{this.tr('recordsActions')}</span>
                  </th>
                </tr>
              </thead>
              <tbody>
                {rowCount
                  ? this.renderRows()
                  : (
                    <tr>
                      <td className="records__empty" colSpan={this.selectable() ? 4 : 3}>
                        {this.tr('recordsEmpty')}
                      </td>
                    </tr>
                  )}
              </tbody>
            </table>
          </div>
          {(!pendingData && editable) ? this.renderActionBar() : null}
          {(!pendingData && editable) ? this.renderCreateRecord() : null}
          {pendingData ? this.renderPendingUpdateOverlay() : null}
          {transferring || domain.pendingOperation === 'TRANSFER' ? this.renderTransferringOverlay() : null}
        </div>
        {this.renderSubmitConfirmation()}
        {this.renderReplaceModal()}
      </div>
    );
    return records;
  }

  saleDisabled = () => !this.props.domain?.isOwner || !this.props.domain?.info?.registered ||
    this.props.domain.info.revoked || this.props.canonicalLoading || !!this.props.canonicalError ||
    this.state.isDirty || this.state.isImporting || this.state.isUpdating ||
    !!this.props.pendingData || this.props.transferring || !!this.props.domain.pendingOperation;

  chooseSale = provider => {
    if (!this.mounted || this.saleDisabled()) return;
    if (provider === 'shakedex') {
      const listing = (this.props.shakedexListings || []).find(item =>
        item.nameLock?.name === this.props.name &&
        ![LISTING_STATUS.FINALIZE_CANCEL_CONFIRMED, LISTING_STATUS.SOLD].includes(item.status));
      this.props.history.push(listing
        ? `/exchange?listing=${encodeURIComponent(this.props.name)}`
        : `/exchange?createListing=1&name=${encodeURIComponent(this.props.name)}`);
    } else if (provider === 'shakex') {
      this.setState({saleProvider: 'shakex'});
    }
  };

  renderSellingOptions() {
    const {t} = this.context;
    const disabled = this.saleDisabled();
    return <section className="name-selling">
      <div className="name-selling__options">
        <div><h3>Shakedex</h3><p>{t('sellNameShakedexHelp')}</p>
          <button type="button" disabled={disabled} onClick={() => this.chooseSale('shakedex')}>{t('sellNameShakedexAction')}</button>
        </div>
        <div><h3>ShakeX</h3><p>{t('sellNameShakexHelp')}</p>
          <button type="button" disabled={disabled} aria-expanded={this.state.saleProvider === 'shakex'} onClick={() => this.chooseSale('shakex')}>{t('sellNameShakexAction')}</button>
        </div>
      </div>
      {disabled && <p>{t('sellNameUnavailable')}</p>}
      {this.state.saleProvider === 'shakex' && <ListingForm key={this.props.name}
        resource={this.props.resource} disabled={disabled} onStage={this.onStageSale} />}
    </section>;
  }
}

export default withRouter(
  connect(
    (state, ownProps) => {
      const domain = state.names[ownProps.name];
      const resource = getDecodedResource(domain);
      const deeplinkParams = state.app.deeplinkParams;

      return {
        domain,
        resource,
        pendingData: getPendingData(domain),
        currentHeight: state.node.chain.height,
        network: state.wallet.network,
        walletId: state.wallet.wid,
        walletGeneration: state.wallet.requestGeneration || 0,
        shakedexListings: state.exchange.listings,
        deeplinkParams,
      };
    },
    (dispatch, ownProps) => ({
      sendUpdate: (name, json, beforeSend, assertReviewContext) => dispatch(nameActions.sendUpdate(name, json, beforeSend, assertReviewContext)),
      showSuccess: (message) => dispatch(showSuccess(message)),
      clearDeeplinkParams: () => dispatch(clearDeeplinkParams()),
      loadCanonicalNameInfo: name => nodeClient.getNameInfo(name),
      refreshCanonicalNameInfo: ownProps.refreshCanonicalNameInfo
        || (name => dispatch(nameActions.getNameInfo(name))),
      openProposalFile: options => dialog.showOpenDialog(options),
      readProposalFile: path => fs.promises.readFile(path),
    }),
  )(Records),
);

function getDecodedResource(domain) {
  const {info} = domain || {};

  if (!info) {
    return;
  }

  const {data} = info;

  if (!data) {
    return;
  }

  return {
    records: [],
    ...Resource.decode(new Buffer(data, 'hex')).toJSON(),
  };
}

function getPendingData(domain) {
  if (!domain) {
    return null;
  }

  if (domain.pendingOperation === 'UPDATE' || domain.pendingOperation === 'REGISTER') {
    return getDecodedResource({
      info: {
        data: domain.pendingOperationMeta.data,
      },
    });
  }

  return null;
}
