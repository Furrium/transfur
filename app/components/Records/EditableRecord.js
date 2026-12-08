import React, { Component } from 'react';
import PropTypes from 'prop-types';
import deepEqual from 'deep-equal';
import { TableItem, TableRow } from '../Table';
import { DROPDOWN_TYPES } from '../../ducks/names';
import { deserializeRecord, serializeRecord, validate } from '../../utils/recordHelpers';
import Dropdown from '../Dropdown';
import { I18nContext } from '../../utils/i18n';

class EditableRecord extends Component {
  static contextType = I18nContext;

  static propTypes = {
    className: PropTypes.string,
    record: PropTypes.object.isRequired,
    onEdit: PropTypes.func.isRequired,
    onRemove: PropTypes.func.isRequired,
    disabled: PropTypes.bool,
    // A row that is mid-edit holds text the parent cannot see. It registers a way to finish
    // that edit here, so submitting can offer to include it instead of silently leaving the
    // typed value behind.
    pendingId: PropTypes.string,
    index: PropTypes.number,
    registerPending: PropTypes.func,
  };

  componentDidMount() {
    this.syncPending();
  }

  componentWillUnmount() {
    if (this.props.registerPending) {
      this.props.registerPending(this.props.pendingId, null);
    }
  }

  // Validates what is in the inputs and returns the record, leaving the row in view-once
  // state. Every caller that wants the record goes through here, so the tick and "submit
  // everything" cannot disagree about what is valid.
  commit = () => {
    const {label: type} = DROPDOWN_TYPES[this.state.currentTypeIndex];

    let record;
    try {
      record = deserializeRecord({type, value: this.state.value}, this.context.t);
    } catch (e) {
      this.setState({errorMessage: e.message});
      throw e;
    }

    const errorMessage = validate(record, this.context.t);
    if (errorMessage) {
      this.setState({errorMessage});
      throw new Error(errorMessage);
    }

    this.setState({isEditing: false, errorMessage: ''});
    return record;
  };

  syncPending = () => {
    const {pendingId, index, registerPending} = this.props;

    if (!registerPending) {
      return;
    }

    registerPending(pendingId, this.state.isEditing
      ? {kind: 'edit', index, commit: this.commit}
      : null);
  };

  constructor(props) {
    super(props);
    const {type} = props.record || {};
    const currentTypeIndex = DROPDOWN_TYPES.findIndex(d => d.label === type);
    this.state = {
      isEditing: false,
      value: serializeRecord(props.record),
      errorMessage: '',
      currentTypeIndex: Math.max(currentTypeIndex, 0),
    };
  }

  componentDidUpdate(prevProps, prevState) {
    const {type} = this.props.record || {};
    const currentTypeIndex = DROPDOWN_TYPES.findIndex(d => d.label === type);

    if (!deepEqual(this.props.record, prevProps.record)) {
      this.setState({
        isEditing: false,
        value: serializeRecord(this.props.record),
        errorMessage: '',
        currentTypeIndex: Math.max(currentTypeIndex, 0),
      });
      return;
    }

    if (this.state.isEditing !== prevState.isEditing) {
      this.syncPending();
    }
  }

  cancel = () => {
    const {type} = this.props.record || {};
    const currentTypeIndex = DROPDOWN_TYPES.findIndex(d => d.label === type);
    this.setState({
      isEditing: false,
      value: serializeRecord(this.props.record),
      errorMessage: '',
      currentTypeIndex: Math.max(currentTypeIndex, 0),
    });
  };

  editRecord = () => {
    if (this.props.disabled) {
      return;
    }

    let record;
    try {
      record = this.commit();
    } catch (e) {
      return;
    }

    this.props.onEdit(record).catch(e => this.setState({
      errorMessage: e.message,
    }));
  };

  render() {
    return this.state.isEditing
      ? this.renderEditableRow()
      : this.renderRow();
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

  renderEditableRow() {
    const {className = ''} = this.props;
    const {t} = this.context;
    return (
      <TableRow className={`records-table__create-record ${className}`}>
        <div className="records-table__create-record__error-message">
          {this.state.errorMessage}
        </div>
        <div className="records-table__create-record__inputs">
          {this.renderTypeDropdown()}
          {this.renderInput('value')}
          <TableItem>
            <div className="records-table__actions">
              {
                !this.props.disabled && (
                  <>
                    <button
                      type="button"
                      className="records-table__actions__accept"
                      aria-label={t('save')}
                      title={t('save')}
                      disabled={Boolean(this.state.errorMessage)}
                      onClick={this.editRecord}
                    />
                    <button
                      type="button"
                      className="records-table__actions__cancel"
                      aria-label={t('cancel')}
                      title={t('cancel')}
                      onClick={this.cancel}
                    />
                  </>
                )
              }
            </div>
          </TableItem>
        </div>
      </TableRow>
    );
  }

  renderRow() {
    const {className = ''} = this.props;
    const {t} = this.context;

    // These were divs with an onClick, so the only way to edit or delete a record was to
    // hit a pair of 16px icons with the pointer - they could not be tabbed to, announced,
    // or triggered from the keyboard at all.
    return (
      <TableRow className={className}>
        <TableItem className="record__type">{DROPDOWN_TYPES[this.state.currentTypeIndex].label}</TableItem>
        <TableItem className="record__value">{this.state.value}</TableItem>
        <TableItem>
          <div className="records-table__actions">
            {
              !this.props.disabled && (
                <>
                  <button
                    type="button"
                    className="records-table__actions__edit"
                    aria-label={t('edit')}
                    title={t('edit')}
                    onClick={() => this.setState({isEditing: true})}
                  />
                  <button
                    type="button"
                    className="records-table__actions__remove"
                    aria-label={t('remove')}
                    title={t('remove')}
                    onClick={this.props.onRemove}
                  />
                </>
              )
            }
          </div>
        </TableItem>
      </TableRow>
    );
  }
}

export default EditableRecord;
