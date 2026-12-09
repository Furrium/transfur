import {RECORD_TYPE} from '../../ducks/names';

// A Handshake resource record is one space-separated string on the wire, which is what
// deserializeRecord parses. Asking someone to type that string means knowing the column order
// and the exact number of spaces - a DS record is four numbers and a digest, and one missing
// space turned it into a different record or an error with no location.
//
// Each type is described here as the fields it actually has, so the add form and the inline
// editor can draw one input per part. The parser is untouched: the parts are joined back into
// the same string before deserializeRecord sees it, so the two paths cannot drift.
//
// This module is data only. The component that renders these fields is RecordFieldInputs.
export const RECORD_FIELDS = {
  [RECORD_TYPE.NS]: [
    {key: 'ns', label: 'recordFieldNameserver', placeholder: 'ns1.example.com.'},
  ],
  [RECORD_TYPE.DS]: [
    {key: 'keyTag', label: 'recordFieldKeyTag', placeholder: '12345', numeric: true, size: 'narrow'},
    {key: 'algorithm', label: 'recordFieldAlgorithm', placeholder: '8', numeric: true, size: 'narrow'},
    {key: 'digestType', label: 'recordFieldDigestType', placeholder: '2', numeric: true, size: 'narrow'},
    {key: 'digest', label: 'recordFieldDigest', placeholder: 'a1b2c3…', size: 'wide'},
  ],
  [RECORD_TYPE.GLUE4]: [
    {key: 'ns', label: 'recordFieldNameserver', placeholder: 'ns1.example.com.'},
    {key: 'address', label: 'recordFieldAddress', placeholder: '192.0.2.1', size: 'address'},
  ],
  [RECORD_TYPE.GLUE6]: [
    {key: 'ns', label: 'recordFieldNameserver', placeholder: 'ns1.example.com.'},
    {key: 'address', label: 'recordFieldAddress', placeholder: '2001:db8::1', size: 'address'},
  ],
  [RECORD_TYPE.SYNTH4]: [
    {key: 'address', label: 'recordFieldAddress', placeholder: '192.0.2.1'},
  ],
  [RECORD_TYPE.SYNTH6]: [
    {key: 'address', label: 'recordFieldAddress', placeholder: '2001:db8::1'},
  ],
  [RECORD_TYPE.TXT]: [
    {key: 'txt', label: 'recordFieldText', placeholder: 'v=spf1 -all'},
  ],
};

export const fieldsFor = type => RECORD_FIELDS[type] || [];

// The values an existing record already holds, as strings the inputs can show.
export const valuesFromRecord = record => {
  const type = record && record.type;

  if (!type) {
    return {};
  }

  if (type === RECORD_TYPE.TXT) {
    const [first = ''] = record.txt || [];
    return {txt: first};
  }

  if (type === RECORD_TYPE.DS) {
    return {
      keyTag: record.keyTag === undefined ? '' : String(record.keyTag),
      algorithm: record.algorithm === undefined ? '' : String(record.algorithm),
      digestType: record.digestType === undefined ? '' : String(record.digestType),
      digest: record.digest || '',
    };
  }

  if (type === RECORD_TYPE.NS || type === RECORD_TYPE.GLUE4 || type === RECORD_TYPE.GLUE6) {
    const values = {ns: record.ns || ''};
    return type === RECORD_TYPE.NS ? values : {...values, address: record.address || ''};
  }

  return {address: record.address || ''};
};

export const hasAnyValue = values =>
  Object.keys(values || {}).some(key => String(values[key] || '').trim() !== '');

// Rejoins the parts into the string the parser expects, after naming the first part that is
// empty or not a whole number. An empty numeric part would otherwise reach Number('') === 0 -
// a valid-looking DS record with a key tag of zero.
export const valueFromFields = (type, values, t) => {
  const fields = fieldsFor(type);

  if (!fields.length) {
    return null;
  }

  const parts = fields.map(field => String(values[field.key] || '').trim());

  for (let i = 0; i < fields.length; i++) {
    if (!parts[i]) {
      throw new Error(t('recordFieldRequired', t(fields[i].label)));
    }

    if (fields[i].numeric && !/^\d+$/.test(parts[i])) {
      throw new Error(t('recordFieldWholeNumber', t(fields[i].label)));
    }
  }

  return parts.join(' ');
};
