import {getUnlockDurationMinutes} from '../setting/service';
import {normalizeUnlockMinutes} from '../../constants/unlockSession';

// A passphrase kept in main-process memory for a bounded window.
//
// Every signing operation used to ask for it, even though hsd already keeps the decrypted key
// in memory for a while after an unlock and only needs the passphrase to rebuild that key once
// its timer has fired. Asking once and reusing the answer for a configured number of minutes
// removes the repetition without widening who can move funds: the secret now lives in the same
// process, and for the same lifetime, as the key hsd already holds there.
//
// It is never written to disk, is handed back only to the operation that is about to sign, and
// is dropped on lock, on timeout, and on quit.

let secret = '';
let expiresAt = 0;

export function forgetUnlockPassphrase() {
  secret = '';
  expiresAt = 0;
}

export function rememberUnlockPassphrase(passphrase, minutes) {
  const duration = normalizeUnlockMinutes(minutes);

  if (!passphrase || duration === 0) {
    forgetUnlockPassphrase();
    return unlockStatus();
  }

  secret = String(passphrase);
  expiresAt = Date.now() + duration * 60000;
  return unlockStatus();
}

export function recallUnlockPassphrase() {
  if (!secret) {
    return '';
  }

  if (Date.now() >= expiresAt) {
    forgetUnlockPassphrase();
    return '';
  }

  return secret;
}

export function unlockStatus() {
  const remainingMs = secret ? Math.max(0, expiresAt - Date.now()) : 0;
  return {active: remainingMs > 0, remainingMs};
}

// Read at the moment it is needed, so changing the setting applies to the next unlock instead
// of to the next launch.
export async function configuredUnlockMinutes() {
  try {
    return normalizeUnlockMinutes(await getUnlockDurationMinutes());
  } catch (error) {
    return normalizeUnlockMinutes(undefined);
  }
}
