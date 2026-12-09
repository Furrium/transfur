import React, { Component } from 'react';
import PropTypes from 'prop-types';
import deepEqual from 'deep-equal';
import { DROPDOWN_TYPES } from '../../ducks/names';
import { deserializeRecord, serializeRecord, validate } from '../../utils/recordHelpers';
import { I18nContext } from '../../utils/i18n';
import { recordTypeModifier } from './recordType';

// One record. The row is a real table row in both states, so the columns line up whether it
// is being read or edited; the earlier version swapped in a different structure while
// editing and the fields drifted away from the headers.
//
// The type is a native select rather than the app's dropdown: this table scrolls, and an
// absolutely positioned menu inside a scroll container is clipped by it. A native select
// opens above the page and cannot be trapped.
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

  componentDidMount() {
    this.syncPending();
  }

  componentWillUnmount() {
    if (this.props.registerPending) {
      this.props.registerPending(this.props.pendingId, null);
    }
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

  renderTypeSelect() {
    return (
      <select
        className="records__select"
        value={this.state.currentTypeIndex}
        disabled={this.props.disabled}
        onChange={e => this.setState({currentTypeIndex: Number(e.target.value), errorMessage: ''})}
      >
        {DROPDOWN_TYPES.map((item, i) => (
          <option key={item.label} value={i}>{item.label}</option>
        ))}
      </select>
    );
  }

  renderEditableRow() {
    const {className = ''} = this.props;
    const {t} = this.context;

    return (
      <tr className={`records__row records__row--editing ${className}`}>
        <td className="records__cell records__cell--type">
          {this.renderTypeSelect()}
        </td>
        <td className="records__cell records__cell--value">
          <input
            type="text"
            className="records__input"
            value={this.state.value}
            disabled={this.props.disabled}
            onChange={e => this.setState({value: e.target.value, errorMessage: ''})}
            onKeyDown={e => {
              if (e.key === 'Enter') this.editRecord();
              if (e.key === 'Escape') this.cancel();
            }}
          />
          {this.state.errorMessage
            ? <div className="records__error">{this.state.errorMessage}</div>
            : null}
        </td>
        <td className="records__cell records__cell--actions">
          <div className="records__actions">
            <button
              type="button"
              className="records__icon records__icon--accept"
              aria-label={t('save')}
              title={t('save')}
              disabled={Boolean(this.state.errorMessage)}
              onClick={this.editRecord}
            />
            <button
              type="button"
              className="records__icon records__icon--cancel"
              aria-label={t('cancel')}
              title={t('cancel')}
              onClick={this.cancel}
            />
          </div>
        </td>
      </tr>
    );
  }

  renderRow() {
    const {className = ''} = this.props;
    const {t} = this.context;
    const {type} = this.props.record || {};
    // The parent marks a row it has changed - staged but not yet submitted - so the draft is
    // visible in the list rather than only in the button state.
    const isEdited = className.indexOf('edited-record') !== -1;

    return (
      <tr className={`records__row${isEdited ? ' records__row--edited' : ''}`}>
        <td className="records__cell records__cell--type">
          <span className={`records__type records__type--${recordTypeModifier(type)}`}>
            {type}
          </span>
        </td>
        <td className="records__cell records__cell--value">
          <span className="record__value records__value" title={this.state.value}>
            {this.state.value}
          </span>
        </td>
        <td className="records__cell records__cell--actions">
          <div className="records__actions">
            {
              !this.props.disabled && (
                <>
                  <button
                    type="button"
                    className="records__icon records__icon--edit"
                    aria-label={t('edit')}
                    title={t('edit')}
                    onClick={() => this.setState({isEditing: true})}
                  />
                  <button
                    type="button"
                    className="records__icon records__icon--remove"
                    aria-label={t('remove')}
                    title={t('remove')}
                    onClick={this.props.onRemove}
                  />
                </>
              )
            }
          </div>
        </td>
      </tr>
    );
  }
}

export default EditableRecord;
