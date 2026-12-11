import punycode from 'punycode';
import {displayName} from './nameDisplay';

export const states = {
  OPENING: 'OPENING',
  BIDDING: 'BIDDING',
  REVEAL: 'REVEAL',
  CLOSED: 'CLOSED',
  REVOKED: 'REVOKED',
};

const STATES_TO_OPS = {
  OPENING: 'OPEN',
  BIDDING: 'BID',
  REVEAL: 'REVEAL',
};

export const isComingSoon = (name, currentHeight) => {
  return name && name.start && name.start.start > currentHeight;
};

export const isAvailable = name => {
  const {start, info} = name || {};

  if (!start) {
    return false;
  }

  if (start.reserved || start.locked) {
    return false;
  }

  if (!info) {
    return true;
  }

  if (isBidding(name) || isOpening(name)) {
    return true;
  }

  return false;
};

export const isReserved = name => {
  const {start} = name || {};
  const {info} = name || {};

  // Maybe already claimed
  if (isClosed(name))
    return false;

  // Not available if start is undefined
  if (!start) {
    return false;
  }

  // Reserved names become un-reserved after they are expired or revoked.
  if (info) {
    return !!start.reserved && !info.expired;
  }

  return !!start.reserved;
};

export const isLockedUp = name => {
  const {start} = name || {};
  const {info} = name || {};

  // Maybe already claimed
  if (isClosed(name))
    return false;

  // Not available if start is undefined
  if (!start) {
    return false;
  }

  if (info) {
    return false;
  }

  return !!start.locked;
}

export const isOpening = name => checkState(name, states.OPENING);
export const isBidding = name => checkState(name, states.BIDDING);
export const isReveal = name => checkState(name, states.REVEAL);
export const isRevoked = name => checkState(name, states.REVOKED);
export const isClosed = name => checkState(name, states.CLOSED);

function checkState(name, expectedState) {
  if (!name) {
    return false;
  }

  const {start, info} = name;
  const ops = STATES_TO_OPS[expectedState];

  if (typeof ops !== 'undefined' && name.pendingOperation === ops) {
    return true;
  }

  // Not available if start is undefined
  if (!start || !info) {
    return false;
  }

  // This check is needed for #278:
  // When the current height is 1 less than bidPeriodEnd,
  // no new bids can be added as the last bid block is already being mined.
  if (info.stats.blocksUntilReveal === 1) {
    if (expectedState == 'BIDDING') return false;
    if (expectedState == 'REVEAL') return true;
  }
  return info.state === expectedState;
}


export const decodePunycode = name => {
  try {
    return punycode.toASCII(name);
  } catch(e) {}

  return name;
}

// How a name is written for people. It used to end in a slash (`example/`), which is the
// convention for the root of a name in protocol documentation and reads like a directory
// separator to anyone else; `.example` is how a domain is normally written and says the same
// thing without being decoded first.
//
// The registrable form stays the identity: this only ever adds a dot to what is displayed,
// and nothing feeds the result back into a lookup.
//
// A name that already contains a dot is a subdomain, and is left alone - prefixing it would
// read as a top-level name called `sub.example`.
// The name as a single readable string.
//
// formatName appends the other spelling in parentheses for IDN names - ".xn--bcher-kva
// (bücher)" - which is useful where the ASCII identity matters and is just noise in a table
// cell that already has a column for the name. This returns one form: the Unicode one when it
// decodes cleanly, the ASCII one otherwise, so nothing is hidden and nothing is duplicated.
export const formatNameOnly = name => {
  if (!name)
    return name;

  try {
    const visible = displayName(name) || name;
    return visible.includes('.') ? visible : `.${visible}`;
  } catch (e) {
    return `.${name}`;
  }
};

export const formatName = name => {
  if (!name)
    return name;

  const formatted = name.includes('.') ? name : `.${name}`;

  try {
    const unicode = displayName(name);
    if (unicode !== name) {
      return `${formatted} (${unicode})`;
    }
  } catch(e) {}

  return formatted;
}

export const ensureDot = (string) => {
  if (string[string.length - 1] !== '.')
    return string + '.';

  return string;
};
