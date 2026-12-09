import test from 'tape';
import {RECORD_TYPE} from '../../../ducks/names';
import {
  fieldsFor,
  hasAnyValue,
  valueFromFields,
  valuesFromRecord,
} from '../../../components/Records/recordFields';
import {deserializeRecord, serializeRecord} from '../../../utils/recordHelpers';

// The translator is injected everywhere below React; keep what it was asked to name.
const tr = (key, ...values) => `${key}${values.length ? `:${values.join(',')}` : ''}`;

test('a record is typed as its parts and rejoined into the wire string', t => {
  const ds = valueFromFields(RECORD_TYPE.DS, {
    keyTag: '12345',
    algorithm: '8',
    digestType: '2',
    digest: 'a1b2',
  }, tr);
  t.equal(ds, '12345 8 2 a1b2', 'the four parts are space separated in order');

  const parsed = deserializeRecord({type: RECORD_TYPE.DS, value: ds}, tr);
  t.deepEqual(parsed, {
    type: RECORD_TYPE.DS,
    keyTag: 12345,
    algorithm: 8,
    digestType: 2,
    digest: 'a1b2',
  }, 'and parse into the numbers the record needs');

  const glue = valueFromFields(RECORD_TYPE.GLUE4, {ns: 'ns1.example.com.', address: '192.0.2.1'}, tr);
  t.equal(glue, 'ns1.example.com. 192.0.2.1');
  t.deepEqual(deserializeRecord({type: RECORD_TYPE.GLUE4, value: glue}, tr), {
    type: RECORD_TYPE.GLUE4,
    ns: 'ns1.example.com.',
    address: '192.0.2.1',
  });

  t.equal(valueFromFields(RECORD_TYPE.NS, {ns: 'ns1.example.com.'}, tr), 'ns1.example.com.');
  t.equal(valueFromFields(RECORD_TYPE.SYNTH4, {address: '192.0.2.1'}, tr), '192.0.2.1');
  t.end();
});

test('a TXT value keeps its spaces instead of being split into parts', t => {
  const text = 'v=spf1 include:_spf.example.com -all';
  const value = valueFromFields(RECORD_TYPE.TXT, {txt: text}, tr);

  t.equal(value, text, 'one field, so nothing is joined back together');
  t.deepEqual(deserializeRecord({type: RECORD_TYPE.TXT, value}, tr), {
    type: RECORD_TYPE.TXT,
    txt: [text],
  });
  t.end();
});

test('an empty numeric field is rejected rather than becoming zero', t => {
  // Number('') is 0, so a key tag left blank would have produced a valid-looking DS record
  // with a key tag of zero and no error at all.
  try {
    valueFromFields(RECORD_TYPE.DS, {keyTag: '', algorithm: '8', digestType: '2', digest: 'a1b2'}, tr);
    t.fail('an empty key tag should not produce a record');
  } catch (e) {
    t.equal(e.message, 'recordFieldRequired:recordFieldKeyTag', 'the empty field is named');
  }

  try {
    valueFromFields(RECORD_TYPE.GLUE4, {ns: 'ns1.example.com.', address: ''}, tr);
    t.fail('an empty address should not produce a record');
  } catch (e) {
    t.equal(e.message, 'recordFieldRequired:recordFieldAddress');
  }

  t.end();
});

test('a numeric field that is not a whole number is named', t => {
  try {
    valueFromFields(RECORD_TYPE.DS, {keyTag: '12a', algorithm: '8', digestType: '2', digest: 'a1b2'}, tr);
    t.fail('a non-numeric key tag should not produce a record');
  } catch (e) {
    t.equal(e.message, 'recordFieldWholeNumber:recordFieldKeyTag');
  }
  t.end();
});

test('editing starts from the values the record already holds', t => {
  const records = [
    {type: RECORD_TYPE.DS, keyTag: 12345, algorithm: 8, digestType: 2, digest: 'a1b2'},
    {type: RECORD_TYPE.GLUE6, ns: 'ns1.example.com.', address: '2001:db8::1'},
    {type: RECORD_TYPE.TXT, txt: ['hello world']},
    {type: RECORD_TYPE.NS, ns: 'ns2.example.com.'},
    {type: RECORD_TYPE.SYNTH4, address: '192.0.2.9'},
  ];

  for (const record of records) {
    const values = valuesFromRecord(record);
    t.deepEqual(
      deserializeRecord({type: record.type, value: valueFromFields(record.type, values, tr)}, tr),
      record,
      `${record.type} survives the round trip through the inputs`,
    );
  }

  t.deepEqual(valuesFromRecord({type: RECORD_TYPE.DS, keyTag: 0, algorithm: 0, digestType: 0, digest: 'x'}),
    {keyTag: '0', algorithm: '0', digestType: '0', digest: 'x'},
    'a genuine zero is kept as the string "0", not dropped as empty');
  t.end();
});

test('the field list matches what each type is made of', t => {
  t.equal(fieldsFor(RECORD_TYPE.DS).length, 4, 'DS is four parts');
  t.equal(fieldsFor(RECORD_TYPE.GLUE4).length, 2, 'glue is a nameserver and an address');
  t.equal(fieldsFor(RECORD_TYPE.GLUE6).length, 2);
  t.equal(fieldsFor(RECORD_TYPE.NS).length, 1);
  t.equal(fieldsFor(RECORD_TYPE.SYNTH4).length, 1);
  t.equal(fieldsFor(RECORD_TYPE.SYNTH6).length, 1);
  t.equal(fieldsFor(RECORD_TYPE.TXT).length, 1);
  t.deepEqual(fieldsFor('NOT_A_TYPE'), [], 'an unknown type has no fields rather than one guess');
  t.end();
});

test('an untouched form is not a pending change', t => {
  t.equal(hasAnyValue({}), false);
  t.equal(hasAnyValue({keyTag: '', digest: '  '}), false, 'whitespace alone is not a value');
  t.equal(hasAnyValue({digest: 'a1b2'}), true);
  t.end();
});

test('the saved record still reads the way it did before', t => {
  // The list view and the validators share serializeRecord; the fields must not change it.
  t.equal(
    serializeRecord({type: RECORD_TYPE.DS, keyTag: 12345, algorithm: 8, digestType: 2, digest: 'a1b2'}, tr),
    '12345 8 2 a1b2',
  );
  t.end();
});
