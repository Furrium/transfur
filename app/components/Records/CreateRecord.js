import React, { Component } from 'react';
import { TableItem, TableRow } from '../Table';
import { deserializeRecord, validate } from '../../utils/recordHelpers';
import { DROPDOWN_TYPES } from '../../ducks/names';
import Dropdown from '../Dropdown';
import { I18nContext } from '../../utils/i18n';

class CreateRecord extends Component {
  static contextType = I18nContext;

  state = {
    isCreating: false,
    currentTypeIndex: 0,
    value: '',
    errorMessage: '',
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
    const {value, currentTypeIndex} = this.state;
    const {label: type} = DROPDOWN_TYPES[currentTypeIndex];

    if (this.props.disabled) return;

    let record;
    try {
      record = deserializeRecord({ type, value }, this.context.t);
    } catch (e) {
      this.setState({ errorMessage: e.message });
      return;
    }

    const errorMessage = validate(record, this.context.t);
    if (errorMessage) {
      this.setState({errorMessage});
      return;
    }

    this.props.onCreate(record).then(() => this.setState({
      isCreating: false,
      currentTypeIndex: 0,
      value: '',
      errorMessage: '',
    })).catch(e => this.setState({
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
