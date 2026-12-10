// How long an answered passphrase prompt stays answered.
//
// Zero means "ask every time", which is what every operation did before there was a setting.
// The other values are the ones the Settings page offers; anything else in storage is
// normalised rather than rejected, so a hand-edited database cannot leave the app with an
// unlock window nobody chose.
export const UNLOCK_DURATIONS = [0, 5, 15, 60];
export const DEFAULT_UNLOCK_MINUTES = 5;

export function normalizeUnlockMinutes(value) {
  // Number(null) and Number('') are both 0, and 0 is a meaningful setting ("ask every time").
  // "Never stored" has to be told apart from it, or a fresh install would silently opt out of
  // the session instead of using the default.
  if (value === null || value === undefined || value === '') {
    return DEFAULT_UNLOCK_MINUTES;
  }

  const minutes = Number(value);
  return UNLOCK_DURATIONS.includes(minutes) ? minutes : DEFAULT_UNLOCK_MINUTES;
}
