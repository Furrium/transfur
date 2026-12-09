// Handshake resource records are a short, fixed set, so each type can carry its own colour
// instead of the type being plain text in a column. The hue groups records by what they do:
// nameservers, the DNSSEC material that secures them, and the addresses they delegate to.
//
// This is presentation only. The value itself is still serialized by recordHelpers, so the
// table and the validators cannot disagree about how a record reads.
const TYPE_MODIFIERS = {
  NS: 'ns',
  DS: 'ds',
  GLUE4: 'glue',
  GLUE6: 'glue',
  SYNTH4: 'synth',
  SYNTH6: 'synth',
  TXT: 'txt',
};

export const recordTypeModifier = type => TYPE_MODIFIERS[type] || 'other';
