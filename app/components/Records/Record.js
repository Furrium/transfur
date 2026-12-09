import React, {Component} from "react";
import PropTypes from "prop-types";
import {serializeRecord} from "../../utils/recordHelpers";
import {recordTypeModifier} from './recordType';

// The read-only row, shown when the wallet is not allowed to change this name.
class Record extends Component {
  static propTypes = {
    className: PropTypes.string,
    record: PropTypes.object.isRequired,
  };

  render() {
    const {type} = this.props.record || {};
    const value = serializeRecord(this.props.record);

    return (
      <tr className="records__row">
        <td className="records__cell records__cell--type">
          <span className={`records__type records__type--${recordTypeModifier(type)}`}>
            {type}
          </span>
        </td>
        <td className="records__cell records__cell--value">
          <span className="record__value records__value" title={value}>{value}</span>
        </td>
        <td className="records__cell records__cell--actions" />
      </tr>
    );
  }
}

export default Record;
