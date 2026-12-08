import React, { Component } from 'react';
import PropTypes from 'prop-types';
import { TableItem, TableRow } from '../Table';
import { deserializeRecord, validate } from '../../utils/recordHelpers';
import { DROPDOWN_TYPES } from '../../ducks/names';
import Dropdown from '../Dropdown';
import { I18nContext } from '../../utils/i18n';

class CreateRecord extends Component {
  static contextType = I18nContext;

  static propTypes = {
    onCreate: PropTypes.func.isRequired,
    disabled: PropTypes.bool,
    // Typed-but-not-added input is invisible to the parent, so it registers how to finish
    // here. Submitting can then offer to include it rather than quietly discarding it.
    pendingId: PropTypes.string,
    registerPending: PropTypes.func,
  };

  state = {
    isCreating: false,
    currentTypeIndex: 0,
    value: '',
    errorMessage: '',
  };

  componentDidMount() {
    this.syncPending();
  }

  componentWillUnmount() {
    if (this.props.registerPending) {
      this.props.registerPending(this.props.pendingId, null);
    }
  }

  componentDidUpdate(prevProps, prevState) {
    if (
      this.state.isCreating !== prevState.isCreating
      || Boolean(this.state.value.trim()) !== Boolean(prevState.value.trim())
    ) {
      this.syncPending();
    }
  }

  // An open form with nothing typed is not a pending change; an open form with text is.
  syncPending = () => {
    const {pendingId, registerPending} = this.props;

    if (!registerPending) {
      return;
    }

    registerPending(pendingId, this.state.isCreating && this.state.value.trim()
      ? {kind: 'create', index: null, commit: this.commit}
      : null);
  };

  // Validates the form and returns the record, resetting the form. Shared by the tick and by
  // "submit everything" so both agree on what is valid.
  commit = () => {
    const {value, currentTypeIndex} = this.state;
    const {label: type} = DROPDOWN_TYPES[currentTypeIndex];

    let record;
    try {
      record = deserializeRecord({ type, value }, this.context.t);
    } catch (e) {
      this.setState({ errorMessage: e.message });
      throw e;
    }

    const errorMessage = validate(record, this.context.t);
    if (errorMessage) {
      this.setState({errorMessage});
      throw new Error(errorMessage);
    }

    this.setState({
      isCreating: false,
      currentTypeIndex: 0,
      value: '',
      errorMessage: '',
    });
    return record;
  };

  cancel = () => {
    this.setState({
      isCreating: false,
      value: '',
      errorMessage: '',
      currentTypeIndex: 0,
    });
  };

  createRecord = () => {
    if (this.props.disabled) {
      return;
    }

    let record;
    try {
      record = this.commit();
    } catch (e) {
      return;
    }

    this.props.onCreate(record).catch(e => this.setState({
      errorMessage: e.message,
    }));
  };

  render() {
    return this.state.isCreating
      ? this.renderCreationRow()
      : this.renderCreateButton();
  }

  renderTypeDropdown() {
    return (
      <TableItem className="records-table__create-record__record-type-dropdown">
        <Dropdown
          currentIndex={this.state.currentTypeIndex}
          onChange={i => this.setState({currentTypeIndex: i, errorMessage: ''})}
          items={DROPDOWN_TYPES}
          disabled={this.props.disabled}
        />
      </TableItem>
    );
  }

  renderInput(name) {
    return (
      <TableItem>
        <input
          type="text"
          value={this.state[name]}
          onChange={e => this.setState({
            [name]: e.target.value,
            errorMessage: '',
          })}
          disabled={this.props.disabled}
        />
      </TableItem>
    );
  }

  renderCreationRow() {
    return (
      <TableRow className="records-table__create-record">
        <div className="records-table__create-record__error-message">
          {this.state.errorMessage}
        </div>
        <div className="records-table__create-record__inputs">
          {this.renderTypeDropdown()}
          {this.renderInput('value')}
          <TableItem>
            <div className="records-table__actions">
              <button
                type="button"
                className="records-table__actions__accept"
                aria-label={this.context.t('save')}
                title={this.context.t('save')}
                disabled={Boolean(this.state.errorMessage)}
                onClick={this.createRecord}
              />
              <button
                type="button"
                className="records-table__actions__cancel"
                aria-label={this.context.t('cancel')}
                title={this.context.t('cancel')}
                onClick={this.cancel}
              />
            </div>
          </TableItem>
        </div>
      </TableRow>
    );
  }

  renderCreateButton() {
    return !this.props.disabled && (
      <TableRow className="records-table__create-record">
        <button
          type="button"
          className="records-table__create-record__create-btn"
          onClick={() => this.setState({isCreating: true})}
        >
          {this.context.t('recordsAddRecord')}
        </button>
      </TableRow>
    );
  }
}

export default CreateRecord;
