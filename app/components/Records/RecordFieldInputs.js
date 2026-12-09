import React from 'react';
import PropTypes from 'prop-types';
import {fieldsFor} from './recordFields';

// One input per part of the record, with the label above it and an example in the
// placeholder. The same control is used by the add form and by the inline editor; only the
// density differs, so a record cannot be typed two different ways in two places.
const RecordFieldInputs = ({type, values, onChange, disabled, compact, t}) => {
  const fields = fieldsFor(type);

  return (
    <div className={`records__fields${compact ? ' records__fields--compact' : ''}`}>
      {fields.map(field => (
        <label
          key={field.key}
          className={`records__field records__field--${field.size || 'value'}`}
        >
          <span className="records__label">{t(field.label)}</span>
          <input
            type="text"
            className="records__input"
            value={values[field.key] || ''}
            placeholder={field.placeholder}
            disabled={disabled}
            inputMode={field.numeric ? 'numeric' : 'text'}
            spellCheck={false}
            autoComplete="off"
            onChange={e => onChange(field.key, e.target.value)}
          />
        </label>
      ))}
    </div>
  );
};

RecordFieldInputs.propTypes = {
  type: PropTypes.string,
  values: PropTypes.object,
  onChange: PropTypes.func.isRequired,
  disabled: PropTypes.bool,
  compact: PropTypes.bool,
  t: PropTypes.func.isRequired,
};

RecordFieldInputs.defaultProps = {
  values: {},
};

export default RecordFieldInputs;
