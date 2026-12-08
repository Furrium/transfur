// What a domain is doing right now, as far as the list is concerned.
//
// This is deliberately about the domain and not about any marketplace. The list used to
// carry three ShakeDEX columns, which made every row read as a sale; a name that is simply
// owned had no status of its own to show.
export const DOMAIN_STATUS = {
  EXPIRED: 'expired',
  TRANSFERRING: 'transferring',
  EXPIRING: 'expiring',
  OWNED: 'owned',
};

// A name is flagged ahead of time once less than this share of the renewal window is left.
// Renewal is what an owner actually has to act on, so the warning has to arrive while there
// is still time to act.
const EXPIRING_SHARE = 8;

export const domainExpiresAt = (name, renewalWindow) => {
  if (!name || typeof name.renewal !== 'number' || typeof renewalWindow !== 'number') {
    return null;
  }

  return name.renewal + renewalWindow;
};

export const domainStatus = (name, height, renewalWindow) => {
  const expiresAt = domainExpiresAt(name, renewalWindow);

  if (expiresAt === null || typeof height !== 'number') {
    return null;
  }

  // Expiry outranks everything: an expired name cannot be transferred, and telling someone
  // it is "transferring" while it is lapsing would hide the thing that needs attention.
  if (height >= expiresAt) {
    return DOMAIN_STATUS.EXPIRED;
  }

  // `transfer` is the height the name was transferred at, so a non-zero value means a
  // transfer is in flight.
  if (name.transfer) {
    return DOMAIN_STATUS.TRANSFERRING;
  }

  if (expiresAt - height < renewalWindow / EXPIRING_SHARE) {
    return DOMAIN_STATUS.EXPIRING;
  }

  return DOMAIN_STATUS.OWNED;
};
