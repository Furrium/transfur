import React, { Component } from 'react';
import PropTypes from 'prop-types';
import deepEqual from 'deep-equal';
import { deserializeRecord, serializeRecord, validate } from '../../utils/recordHelpers';
import { DROPDOWN_TYPES } from '../../ducks/names';
import { I18nContext } from '../../utils/i18n';
import RecordFieldInputs from './RecordFieldInputs';
import { valueFromFields, valuesFromRecord } from './recordFields';
import { recordTypeModifier } from './recordType';

// One record. The row is a real table row in both states, so the columns line up whether it
// is being read or edited.
//
// The type is a native select rather than the app's dropdown: this table scrolls, and an
// absolutely positioned menu inside a scroll container is clipped by it. A native select
// opens above the page and cannot be trapped.
//
// Editing shows one input per part of the record - a DS record is four numbers and a digest,
// not one string with three spaces in it - and the parts are joined back into the same string
// the add form produces before they are parsed.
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
    // Selection is owned by the page, not by the row: a row cannot know whether the others
    // are selected, and the batch actions act on the set.
    selected: PropTypes.bool,
    onSelect: PropTypes.func,
    // Set by the page when the selected rows are put into edit mode together. The row still
    // owns its own editing state so a single pencil click keeps working.
    forceEditing: PropTypes.bool,
  };

  constructor(props) {
    super(props);
    const {type} = props.record || {};
    const currentTypeIndex = DROPDOWN_TYPES.findIndex(d => d.label === type);
    this.state = {
      isEditing: false,
      values: valuesFromRecord(props.record),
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

    // The page can put a whole selection into edit mode, and take it back out again. Only the
    // edges are acted on, so a row the user opened by hand is not closed by an unrelated
    // re-render while forceEditing is already false.
    if (this.props.forceEditing && !this.state.isEditing) {
      this.setState({
        isEditing: true,
        values: valuesFromRecord(this.props.record),
        errorMessage: '',
      });
      return;
    }

    if (!this.props.forceEditing && prevProps.forceEditing && this.state.isEditing) {
      this.cancel();
      return;
    }

    // This has to come before the record check. Committing a row changes the record and closes
    // the row in the same update, so the record branch used to return first and the pending
    // registration was never released - which left the card believing a row was still unsaved,
    // long after everything had been applied.
    if (this.state.isEditing !== prevState.isEditing) {
      this.syncPending();
    }

    if (!deepEqual(this.props.record, prevProps.record)) {
      this.setState({
        isEditing: false,
        values: valuesFromRecord(this.props.record),
        errorMessage: '',
        currentTypeIndex: Math.max(currentTypeIndex, 0),
      });
    }
  }

  // Validates what is in the inputs and returns the record, leaving the row in view-once
  // state. Every caller that wants the record goes through here, so the tick and "submit
  // everything" cannot disagree about what is valid.
  commit = () => {
    const {label: type} = DROPDOWN_TYPES[this.state.currentTypeIndex];

    let record;
    try {
      const value = valueFromFields(type, this.state.values, this.context.t);
      record = deserializeRecord({type, value}, this.context.t);
    } catch (e) {
      this.setState({errorMessage: e.message});
      throw e;
    }

    const errorMessage = validate(record, this.context.t);
    if (errorMessage) {
      this.setState({errorMessage});
      throw new Error(errorMessage);
    }

    this.leaveBatchIfHeld();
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

  leaveBatchIfHeld = () => {
    if (this.props.forceEditing && this.props.onSelect) {
      this.props.onSelect(this.props.index, false);
    }
  };

  cancel = () => {
    this.leaveBatchIfHeld();
    const {type} = this.props.record || {};
    const currentTypeIndex = DROPDOWN_TYPES.findIndex(d => d.label === type);
    this.setState({
      isEditing: false,
      values: valuesFromRecord(this.props.record),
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

  onFieldChange = (key, value) => this.setState(state => ({
    values: {...state.values, [key]: value},
    errorMessage: '',
  }));

  onTypeChange = index => this.setState({
    currentTypeIndex: Number(index),
    // The parts of one type do not apply to another, so switching starts the row over rather
    // than carrying a nameserver into a TXT record.
    values: {},
    errorMessage: '',
  });

  render() {
    return this.state.isEditing
      ? this.renderEditableRow()
      : this.renderRow();
  }

  renderSelectCell() {
    const {type} = this.props.record || {};
    const value = serializeRecord(this.props.record);

    return (
      <td className="records__cell records__cell--select">
        <input
          type="checkbox"
          className="records__checkbox"
          checked={Boolean(this.props.selected)}
          disabled={this.props.disabled}
          // A checkbox per row needs a name you can tell apart from its neighbours.
          aria-label={`${type} ${value}`}
          onChange={e => this.props.onSelect(this.props.index, e.target.checked)}
        />
      </td>
    );
  }

  renderTypeSelect() {
    return (
      <select
        className="records__select"
        value={this.state.currentTypeIndex}
        disabled={this.props.disabled}
        onChange={e => this.onTypeChange(e.target.value)}
      >
        {DROPDOWN_TYPES.map((item, i) => (
          <option key={item.label} value={i}>{item.label}</option>
        ))}
      </select>
    );
  }

  renderEditableRow() {
    const {t} = this.context;
    const {label: type} = DROPDOWN_TYPES[this.state.currentTypeIndex];

    return (
      <tr className="records__row records__row--editing">
        {this.renderSelectCell()}
        <td className="records__cell records__cell--type">
          {this.renderTypeSelect()}
        </td>
        <td className="records__cell records__cell--value">
          <RecordFieldInputs
            type={type}
            values={this.state.values}
            onChange={this.onFieldChange}
            disabled={this.props.disabled}
            compact
            t={t}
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
    const value = serializeRecord(this.props.record);
    // The parent marks a row it has changed - staged but not yet submitted - so the draft is
    // visible in the list rather than only in the button state.
    const isEdited = className.indexOf('edited-record') !== -1;

    return (
      <tr className={`records__row${isEdited ? ' records__row--edited' : ''}`}>
        {this.renderSelectCell()}
        <td className="records__cell records__cell--type">
          <span className={`records__type records__type--${recordTypeModifier(type)}`}>
            {type}
          </span>
        </td>
        <td className="records__cell records__cell--value">
          <span className="record__value records__value" title={value}>{value}</span>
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
