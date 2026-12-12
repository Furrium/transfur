const rules = require('hsd/lib/covenants/rules');

// Which OPEN transaction started each auction this wallet opened.
//
// hsd does not record the opener on the name state. The OPEN branch in txdb sets the name and
// its height and nothing else, `owner` stays null until the first bid, and every later BID
// moves `owner` to the highest bidder. So the name's owner output answers "who is winning",
// never "who started", and it cannot be used for this: a name opened and left alone has no
// owner at all, and a name opened and then outbid belongs to the other bidder.
//
// The one place the opener is recorded is the OPEN transaction itself, and a transaction that
// spends this wallet's coins is in this wallet's history. Scanning it gives the answer for
// names with no bids, for names somebody else is winning, and for names that were reopened.
//
// The block height matters: a name that lapsed and was opened again by someone else still has
// this wallet's old OPEN in its history, and only the open that started the *current* auction
// should count. Callers compare the returned height with the name state's own height.
//
// A pending open is recorded as -1, which is not a real height; it means "the newest attempt,
// not yet mined" and callers treat it as current.
export function collectOpenedAuctions(txs) {
  const openedAt = new Map();

  for (const record of txs || []) {
    // The wallet's history yields TXRecord objects, which wrap the transaction in .tx and
    // carry the block height themselves; a bare TX only appears in tests and when a caller
    // has already unwrapped one. Reading .outputs off the record silently matched nothing.
    const tx = record && record.tx ? record.tx : record;

    if (!tx || !Array.isArray(tx.outputs)) {
      continue;
    }

    const height = typeof record.height === 'number'
      ? record.height
      : (typeof tx.height === 'number' ? tx.height : -1);

    for (const output of tx.outputs) {
      const covenant = output && output.covenant;

      if (!covenant || rules.typesByVal[covenant.type] !== 'OPEN') {
        continue;
      }

      // OPEN carries the name as a raw ASCII buffer. hsd's util.toString is a generic
      // object-to-string helper and turns a Buffer into "[object Object]", which hashes to a
      // name that can never exist - so the bytes are decoded here, not through it.
      const name = covenant.get(2).toString('ascii');

      if (!name) {
        continue;
      }

      const nameHash = rules.hashName(name).toString('hex');
      const previous = openedAt.get(nameHash);

      if (previous === undefined) {
        openedAt.set(nameHash, height);
        continue;
      }

      // A pending open is the newest attempt there is, so nothing mined can displace it.
      if (previous === -1) {
        continue;
      }

      if (height === -1 || height > previous) {
        openedAt.set(nameHash, height);
      }
    }
  }

  return openedAt;
}

// True when the open recorded for this name is the one that started its current auction.
export function openedThisAuction(openHeight, nameHeight) {
  if (openHeight === undefined || openHeight === null) {
    return false;
  }

  return openHeight === -1 || openHeight === nameHeight;
}

// During bidding the winner is unknown but the money is not: every BID covenant locks its
// amount in an output, so the highest locked amount is public the moment the bid is mined.
// It is the closest honest answer to "what does this name cost right now" before reveal.
export const highestLocked = (bids) => {
  let top = 0;

  for (const bid of bids || []) {
    const value = Number(bid && bid.value) || 0;

    if (value > top) {
      top = value;
    }
  }

  return top;
};
