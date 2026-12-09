import React, { Component } from 'react';
import PropTypes from 'prop-types';
import { deserializeRecord, validate } from '../../utils/recordHelpers';
import { DROPDOWN_TYPES } from '../../ducks/names';
import { I18nContext } from '../../utils/i18n';

// Adding a record used to be a special row inside the table that appeared when you pressed a
// button, and it competed with the rows above it for the same columns. It is a form under
// the table now, which is what it is: a separate action with its own fields, not a record.
//
// The type is a native select, so the field is a real form control that the browser draws
// above everything and that keyboard users can drive without a custom widget.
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
    // Only the presence of text matters, not every keystroke: the parent needs to know
    // whether there is something unsaved, not what it says.
    if (Boolean(this.state.value.trim()) !== Boolean(prevState.value.trim())) {
      this.syncPending();
    }
  }

  syncPending = () => {
    const {pendingId, registerPending} = this.props;

    if (!registerPending) {
      return;
    }

    registerPending(pendingId, this.state.value.trim()
      ? {kind: 'create', index: null, commit: this.commit}
      : null);
  };

  // Validates the form and returns the record, clearing the form. Shared by the add button
  // and by "submit everything" so both agree on what is valid.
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

    this.setState({currentTypeIndex: 0, value: '', errorMessage: ''});
    return record;
  };

  createRecord = () => {
    if (this.props.disabled || !this.state.value.trim()) {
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
    const {t} = this.context;
    const {disabled} = this.props;

    return (
      <form
        className="records__add"
        noValidate
        onSubmit={e => {
          e.preventDefault();
          this.createRecord();
        }}
      >
        <div className="records__add-title">{t('recordsAddRecord')}</div>
        <div className="records__add-row">
          <label className="records__field records__field--type">
            <span className="records__label">{t('recordsType')}</span>
            <select
              className="records__select"
              value={this.state.currentTypeIndex}
              disabled={disabled}
              onChange={e => this.setState({
                currentTypeIndex: Number(e.target.value),
                errorMessage: '',
              })}
            >
              {DROPDOWN_TYPES.map((item, i) => (
                <option key={item.label} value={i}>{item.label}</option>
              ))}
            </select>
          </label>
          <label className="records__field records__field--value">
            <span className="records__label">{t('recordsValue')}</span>
            <input
              type="text"
              className="records__input"
              value={this.state.value}
              disabled={disabled}
              spellCheck={false}
              autoComplete="off"
              onChange={e => this.setState({ value: e.target.value, errorMessage: '' })}
            />
          </label>
          <button
            type="submit"
            className="records__add-submit"
            disabled={disabled || !this.state.value.trim()}
          >
            {t('add')}
          </button>
        </div>
        {this.state.errorMessage
          ? <div className="records__error">{this.state.errorMessage}</div>
          : null}
      </form>
    );
  }
}

export default CreateRecord;
