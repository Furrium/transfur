const Mnemonic = require('hsd/lib/hd/mnemonic');
const HDPrivateKey = require('hsd/lib/hd/private');
const Address = require('hsd/lib/primitives/address');
const Coin = require('hsd/lib/primitives/coin');
const KeyRing = require('hsd/lib/primitives/keyring');
const MTX = require('hsd/lib/primitives/mtx');
const Output = require('hsd/lib/primitives/output');
const TX = require('hsd/lib/primitives/tx');
const Network = require('hsd/lib/protocol/network');
const policy = require('hsd/lib/protocol/policy');
const {parseAmount} = require('./units.cjs');
const {isSpendable, validateCoins} = require('./coins.cjs');
const {i18nError} = require('./i18n.cjs');

const NETWORKS = new Map([['regtest', Network.get('regtest')], ['main', Network.get('main')]]);
function networkFor(name) {
  const network = NETWORKS.get(name);
  if (!network) throw new Error('Unsupported wallet network.');
  return network;
}
const feeRate = 2_000;
const maxFee = 10_000;
// Fixed recovery window; scan past empty addresses instead of guessing a gap limit.
const REGTEST_BRANCH_DEPTH = 20;

// Accept every standard BIP39 phrase length (12, 15, 18, 21 or 24 words).
// All of them derive through the same m/44'/5353'/0' account.
const PHRASE_WORD_COUNTS = new Set([12, 15, 18, 21, 24]);
const PHRASE_BITS = new Set([128, 160, 192, 224, 256]);

function newPhrase() {
  return new Mnemonic({bits: 128, language: 'english'}).getPhrase();
}

function normalizePhrase(phrase) {
  // 24 words plus numbered-list punctuation still fits comfortably in 400.
  if (typeof phrase !== 'string' || phrase.length > 400)
    throw i18nError('error.phraseFormat');

  const clean = phrase.normalize('NFKD').toLowerCase()
    // Remove invisible formatting marks sometimes introduced by rich-text copy/paste.
    .replace(/[\u00ad\u034f\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff]/g, '')
    // Accept common separators and numbered word lists, but never extra words.
    .replace(/[,，、;；:：|•·]+/g, ' ')
    .replace(/(?:^|\s)\d{1,2}[.)、]\s*/g, ' ')
    .trim().replace(/\s+/g, ' ');

  const words = clean ? clean.split(' ') : [];
  if (!PHRASE_WORD_COUNTS.has(words.length))
    throw i18nError('error.phraseWordCount', {count: words.length});
  if (!words.every(word => /^[a-z]+$/.test(word)))
    throw i18nError('error.phraseCharacters');
  return words.join(' ');
}

function parsePhrase(phrase) {
  const clean = normalizePhrase(phrase);
  let mnemonic;
  try { mnemonic = Mnemonic.fromPhrase(clean); } catch {
    throw i18nError('error.phraseChecksum');
  }
  if (mnemonic.language !== 'english' || !PHRASE_BITS.has(mnemonic.bits)) {
    throw i18nError('error.phraseUnsupported');
  }
  return mnemonic;
}

function openWallet(phrase, networkName = 'regtest') {
  const network = networkFor(networkName);
  const mnemonic = parsePhrase(phrase);
  const seed = mnemonic.toSeed();
  let root;
  try { root = HDPrivateKey.fromSeed(seed); } finally { seed.fill(0); }
  const account = root.deriveAccount(44, network.keyPrefix.coinType, 0);
  function deriveBranch(branch, count) {
    const key = account.derive(branch);
    return Array.from({length: count}, (_, index) => KeyRing.fromPrivate(key.derive(index).privateKey));
  }
  const receiveRings = deriveBranch(0, networkName === 'regtest' ? REGTEST_BRANCH_DEPTH : 5);
  const changeRings = deriveBranch(1, networkName === 'regtest' ? REGTEST_BRANCH_DEPTH : 1);
  const rings = [...receiveRings, ...changeRings];
  const addresses = rings.map(ring => ring.getAddress().toString(network));
  const receiveAddresses = addresses.slice(0, receiveRings.length);
  return {rings, addresses, receiveAddresses, changeRing: changeRings[0],
    networkName, maturity: network.coinbaseMaturity, phrase: mnemonic.getPhrase()};
}

function recipientAddress(recipient, network) {
  const mainnet = network.type === 'main';
  if (typeof recipient !== 'string' || recipient.length > 120)
    throw i18nError(mainnet ? 'error.addressFormatMain' : 'error.addressFormatRegtest');
  let address;
  try { address = Address.fromString(recipient.trim(), network); } catch {
    throw i18nError(mainnet ? 'error.addressPrefixMain' : 'error.addressPrefixRegtest');
  }
  if (address.isNull() || !(address.isPubkeyhash() || address.isScripthash())) {
    throw new Error('Unsupported recipient address.');
  }
  return address;
}

async function prepareTransfer({wallet, recipient, amount, height, coins}) {
  const network = networkFor(wallet.networkName);
  const destination = recipientAddress(recipient, network);
  const value = parseAmount(amount);
  const payment = new Output({address: destination, value});
  if (payment.isDust(policy.MIN_RELAY)) throw new Error('This amount is too small for a standard transaction.');
  const changeAddress = wallet.changeRing.getAddress();
  const available = validateCoins(coins, wallet.addresses, height).filter(coin => isSpendable(coin, height, wallet.maturity));
  if (available.length === 0) throw new Error('No confirmed, mature funds to spend.');
  const inputs = available.map(coin => new Coin({...coin, hash: Buffer.from(coin.hash, 'hex'),
    address: recipientAddress(coin.address, network)}));
  const mtx = new MTX();
  mtx.addOutput(payment);
  try {
    await mtx.fund(inputs, {changeAddress, rate: feeRate, maxFee, height, confirmations: 1,
      coinbaseMaturity: wallet.maturity});
  } catch {
    throw new Error('Not enough confirmed, mature HNS for the amount and fee.');
  }
  const fee = mtx.getFee();
  if (!Number.isSafeInteger(fee) || fee <= 0 || fee > maxFee) throw new Error('The fee exceeds the local limit.');
  const review = {recipient: destination.toString(network), value, fee, inputs: mtx.inputs.length};
  return {review, finalize() {
    mtx.sign(wallet.rings);
    const [tx, view] = mtx.commit();
    const minFee = policy.getMinFee(tx.getSigopsSize(tx.getSigops(view)), feeRate);
    const [checkedFee] = tx.checkInputs(view, height + 1, network);
    if (!mtx.isSigned() || !tx.isSane() || !tx.isStandard() || checkedFee !== fee || fee < minFee) {
      throw new Error('Could not sign a standard transaction with the reviewed fee.');
    }
    const raw = tx.encode();
    const decoded = TX.decode(raw);
    if (!decoded.encode().equals(raw) || !decoded.verify(view)) throw new Error('Local signature verification failed.');
    return {hex: raw.toString('hex'), txid: decoded.txid()};
  }};
}

module.exports = {newPhrase, openWallet, prepareTransfer};
