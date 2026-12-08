import test from 'tape';
import {
  DOMAIN_STATUS,
  domainExpiresAt,
  domainStatus,
} from '../domainStatus';

// A renewal window of 800 blocks keeps the eighth-of-the-window threshold at 100 blocks,
// so every case below lands on a round number.
const WINDOW = 800;
const RENEWAL = 1000;
const EXPIRES_AT = RENEWAL + WINDOW;

const name = (over = {}) => ({...{renewal: RENEWAL, transfer: 0}, ...over});

test('a name with most of its renewal window left is simply owned', t => {
  t.equal(domainExpiresAt(name(), WINDOW), EXPIRES_AT, 'expiry is the renewal height plus the window');
  t.equal(domainStatus(name(), EXPIRES_AT - 400, WINDOW), DOMAIN_STATUS.OWNED);
  t.end();
});

test('a name inside the last eighth of its window is flagged before it lapses', t => {
  t.equal(
    domainStatus(name(), EXPIRES_AT - 99, WINDOW),
    DOMAIN_STATUS.EXPIRING,
    'just inside the threshold is flagged',
  );
  t.equal(
    domainStatus(name(), EXPIRES_AT - 101, WINDOW),
    DOMAIN_STATUS.OWNED,
    'just outside it is not, so the warning means something',
  );
  t.end();
});

test('expiry outranks a transfer in flight', t => {
  // Reporting "transferring" here would hide the state that actually needs the owner.
  t.equal(
    domainStatus(name({transfer: 500}), EXPIRES_AT, WINDOW),
    DOMAIN_STATUS.EXPIRED,
    'a name past its expiry reads as expired even mid-transfer',
  );
  t.equal(
    domainStatus(name({transfer: 500}), EXPIRES_AT - 1, WINDOW),
    DOMAIN_STATUS.TRANSFERRING,
    'one block earlier the transfer is what matters',
  );
  t.end();
});

test('unknown data produces no status rather than a wrong one', t => {
  t.equal(domainStatus(null, 100, WINDOW), null, 'no record');
  t.equal(domainStatus({transfer: 0}, 100, WINDOW), null, 'no renewal height');
  t.equal(domainStatus(name(), undefined, WINDOW), null, 'no chain height');
  t.equal(domainStatus(name(), 100, undefined), null, 'no renewal window');
  t.equal(domainExpiresAt(null, WINDOW), null);
  t.equal(domainExpiresAt(name(), undefined), null);
  t.end();
});
