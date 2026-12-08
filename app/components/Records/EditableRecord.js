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

  componentDidUpdate(prevProps) {
    const {type} = this.props.record || {};
    const currentTypeIndex = DROPDOWN_TYPES.findIndex(d => d.label === type);

    if (!deepEqual(this.props.record, prevProps.record)) {
      this.setState({
        isEditing: false,
        value: serializeRecord(this.props.record),
        errorMessage: '',
        currentTypeIndex: Math.max(currentTypeIndex, 0),
      });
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
    const {value, currentTypeIndex} = this.state;
    const {label: type} = DROPDOWN_TYPES[currentTypeIndex];

    if (this.props.disabled) return;

    let record;
    try {
      record = deserializeRecord({type, value}, this.context.t);
    } catch (e) {
      this.setState({errorMessage: e.message});
      return;
    }

    const errorMessage = validate(record, this.context.t);
    if (errorMessage) {
      this.setState({errorMessage});
      return;
    }

    this.props.onEdit(record).then(() => this.setState({
      isEditing: false,
      errorMessage: '',
    })).catch(e => this.setState({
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
