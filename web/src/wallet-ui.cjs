const {formatAmount} = require('./units.cjs');
const {isSpendable, validateCoins} = require('./coins.cjs');
const {mergeActivity} = require('./activity.cjs');
const {drawReceiveQR} = require('./receive-qr.cjs');
const {t, i18nError, translateError, getLanguage, setLanguage, applyTranslations} = require('./i18n.cjs');

const $ = id => document.getElementById(id);
let dbName = 'transfur-regtest-wallet';
let network = null;
const unlockMs = 5 * 60 * 1000;
let db;
let vault;
let pendingVault;
let addresses;
let receiveAddresses = [];
let selectedReceive = 0;
let activity = null;
let walletId = null;
let mainnetReady = false;
let scanRetryTimer = null;
let worker;
let generation = 0;
let seq = 0;
let busy = false;
let mode = 'create';
let plan;
let lockTimer;
let lockAt;
const requests = new Map();
const localizedNodes = new Map([
  ['setup-submit', {key: 'setup.createSubmit'}],
  ['chain-state', {key: 'balance.unchecked'}],
  ['receipt-title', {key: 'receipt.submitted'}],
  ['receipt-detail', {key: 'receipt.submittedHint'}],
]);
let notice;
let validationTarget;

function renderMessage() {
  const text = notice ? (notice.error ? translateError(notice.error) : t(notice.key, notice.params)) : '';
  const node = $('message');
  node.textContent = text;
  node.hidden = !text;
  node.classList.toggle('error', Boolean(notice?.error || validationTarget));
}

function message(key, params) {
  validationTarget = null;
  notice = key ? {key, params} : null;
  renderMessage();
}

function showError(error) {
  validationTarget = null;
  notice = {error: error || i18nError('error.operationFailed')};
  renderMessage();
}

function setCopy(id, key, params) {
  if (key) localizedNodes.set(id, {key, params});
  else localizedNodes.delete(id);
  $(id).textContent = key ? t(key, params) : '';
}

function renderLanguage() {
  applyTranslations();
  const languageLabel = t(getLanguage() === 'zh-CN'
    ? 'language.englishTitle' : 'language.chineseTitle');
  $('language-toggle').setAttribute('aria-label', languageLabel);
  $('language-toggle').setAttribute('title', languageLabel);
  for (const [id, {key, params}] of localizedNodes) $(id).textContent = t(key, params);
  renderMessage();
  renderNetwork();
  if (addresses?.length) {
    renderReceive();
    renderActivity();
  }
}

function renderNetwork() {
  if (!network) return;
  setCopy('network-label', network.name === 'main' ? 'network.main' : 'network.regtest');
  $('network-notice').hidden = network.name === 'main';
  setCopy('notice-title', 'app.testFunds');
  setCopy('notice-text', 'app.mainnetWarning');
  setCopy('recovery-phrase-label', network.name === 'main'
    ? 'setup.recoveryPhraseMain' : 'setup.recoveryPhrase');
  $('recipient').placeholder = t(network.name === 'main'
    ? 'send.recipientPlaceholderMain' : 'send.recipientPlaceholderRegtest');
}

async function loadNetwork() {
  const status = await api('/api/status');
  const expectedMaturity = {regtest: 2, main: 100};
  if (!Object.hasOwn(expectedMaturity, status.network)
      || (status.coinbaseMaturity !== undefined && status.coinbaseMaturity !== expectedMaturity[status.network])) {
    throw i18nError('error.nodeNetwork');
  }
  network = {name: status.network, maturity: expectedMaturity[status.network]};
  $('recovery-scope').hidden = network.name !== 'regtest';
  dbName = `transfur-${network.name === 'main' ? 'mainnet' : network.name}-wallet`;
  renderNetwork();
}

function attachLanguageToggle() {
  const toggle = $('language-toggle');
  toggle.addEventListener('click', () => {
    const next = getLanguage() === 'zh-CN' ? 'en' : 'zh-CN';
    if (setLanguage(next)) renderLanguage();
  });
  renderLanguage();
  toggle.hidden = false;
}

function showValidation(event) {
  const input = event.target;
  if (!input.form || !input.validity) return;
  // Native bubbles use the browser's locale, not necessarily the wallet's selected language.
  event.preventDefault();
  const first = Array.from(input.form.elements).find(control => control.willValidate && !control.validity.valid);
  if (first !== input) return;
  const validity = input.validity;
  notice = validity.valueMissing ? {key: 'validation.required'}
    : validity.tooShort ? {key: 'validation.tooShort', params: {min: input.minLength}}
    : validity.tooLong ? {key: 'validation.tooLong', params: {max: input.maxLength}}
    : {key: 'validation.invalid'};
  validationTarget = input;
  renderMessage();
  input.focus();
}

function screen(name) {
  for (const id of ['nodes', 'setup', 'backup', 'unlock', 'wallet']) $(id).hidden = id !== name;
  $('lock').hidden = name !== 'wallet' && name !== 'backup';
}

function openDb() {
  return new Promise((resolve, reject) => {
    const request = indexedDB.open(dbName, 1);
    request.onupgradeneeded = () => request.result.createObjectStore('vault');
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(i18nError('error.openStorage'));
  });
}

function storage(record) {
  return new Promise((resolve, reject) => {
    const tx = db.transaction('vault', record ? 'readwrite' : 'readonly');
    const store = tx.objectStore('vault');
    const request = record ? store.add(record, 'default') : store.get('default');
    tx.oncomplete = () => resolve(request.result);
    tx.onabort = () => reject(i18nError('error.storageUnavailable'));
  });
}

function stopSigner() {
  worker?.terminate();
  worker = null;
  for (const request of requests.values()) request.reject(i18nError('error.walletLocked'));
  requests.clear();
}

function signerError(detail) {
  const message = typeof detail === 'string'
    ? detail : (detail && typeof detail.message === 'string' ? detail.message : '');
  const error = new Error(message || 'The local signer could not complete this operation.');
  if (detail && typeof detail === 'object') {
    if (typeof detail.code === 'string') error.code = detail.code;
    if (detail.params && typeof detail.params === 'object') error.params = detail.params;
  }
  return error;
}

function signer(type, payload = {}) {
  if (!worker) {
    worker = new Worker('/signer.js', {name: 'transfur-local-signer'});
    worker.onmessage = ({data}) => {
      const request = requests.get(data.id);
      if (!request) return;
      requests.delete(data.id);
      if (data.error) request.reject(signerError(data.error));
      else request.resolve(data.value);
    };
    worker.onerror = () => {
      for (const request of requests.values()) request.reject(i18nError('error.signerStart'));
      stopSigner();
    };
  }
  return new Promise((resolve, reject) => {
    const id = ++seq;
    requests.set(id, {resolve, reject});
    worker.postMessage({id, type, payload});
  });
}

function workState(value) {
  busy = value;
  for (const id of ['setup-submit', 'unlock-submit', 'refresh', 'prepare', 'broadcast', 'cancel', 'choose-create', 'choose-restore', 'receive-select']) $(id).disabled = busy;
  $('backup-done').disabled = busy || !$('backup-saved').checked;
}

function operate(callback) {
  return async event => {
    event?.preventDefault();
    if (busy) return;
    if (addresses && lockAt && Date.now() >= lockAt) { lock(); return; }
    const active = generation;
    const current = () => active === generation;
    workState(true);
    message();
    try { await callback(current); }
    catch (error) { if (current()) showError(error); }
    finally { if (current()) workState(false); }
  };
}

function clearReview() {
  plan = null;
  if ($('review').open) $('review').close();
}

function lock(noticeKey = 'vault.locked') {
  generation++;
  stopSigner();
  clearTimeout(lockTimer);
  lockAt = null;
  clearTimeout(scanRetryTimer);
  scanRetryTimer = null;
  walletId = null;
  mainnetReady = false;
  pendingVault = null;
  addresses = null;
  receiveAddresses = [];
  selectedReceive = 0;
  activity = null;
  clearReview();
  $('receipt').hidden = true;
  $('txid').textContent = '';
  $('receive-address').textContent = '';
  $('receive-select').replaceChildren();
  $('receive-qr').replaceChildren();
  $('activity-list').replaceChildren();
  $('activity-empty').hidden = true;
  $('activity-note').hidden = true;
  $('backup-words').replaceChildren();
  $('backup-saved').checked = false;
  $('setup-form').reset();
  $('unlock-form').reset();
  $('send-form').reset();
  workState(false);
  screen(vault ? 'unlock' : 'setup');
  message(noticeKey);
}

function resetLockTimer() {
  if (!addresses || ($('wallet').hidden && $('backup').hidden)) return;
  if (lockAt && Date.now() >= lockAt) { lock('vault.inactive'); return; }
  clearTimeout(lockTimer);
  lockAt = Date.now() + unlockMs;
  lockTimer = setTimeout(() => lock('vault.inactive'), unlockMs);
}

let nodeId = 'self';
let nodeMode = 'auto';

function rememberNode(id) {
  nodeId = id;
  try { localStorage.setItem('transfur-node', id); } catch { /* private mode */ }
}

function storedNode() {
  try { return localStorage.getItem('transfur-node') || 'self'; } catch { return 'self'; }
}

// The picker runs before the wallet opens; the chosen id travels with every API
// call so the gateway can route it to that sibling node.
async function nodeGate() {
  const list = $('node-list');
  let measured = null;
  const setMode = value => {
    nodeMode = value;
    $('node-auto').setAttribute('aria-pressed', String(value === 'auto'));
    $('node-manual').setAttribute('aria-pressed', String(value === 'manual'));
    render();
  };
  const render = () => {
    if (!measured) return;
    const {nodes} = measured;
    list.replaceChildren(...nodes.map(node => {
      const li = document.createElement('li');
      li.dataset.selected = String(node.id === nodeId);
      const radio = document.createElement('input');
      radio.type = 'radio';
      radio.name = 'node';
      radio.checked = node.id === nodeId;
      radio.disabled = nodeMode === 'auto' || !node.ok;
      radio.onchange = () => { if (node.ok) { rememberNode(node.id); render(); } };
      const label = document.createElement('span');
      label.className = 'node-label';
      label.textContent = node.label || node.id;
      if (!node.ok) label.classList.add('node-bad');
      const meta = document.createElement('span');
      meta.className = 'node-meta';
      meta.textContent = node.ok
        ? `${node.latencyMs} ${t('nodes.ms')} · ${t('nodes.block')} ${node.height}${node.syncing ? ` · ${t('nodes.syncing')}` : ''}`
        : t('nodes.unreachable');
      li.append(radio, label, meta);
      return li;
    }));
  };
  const autoPick = nodes => {
    // Fastest node whose height is within five blocks of the best, so a stale
    // but quick node cannot win the race.
    const usable = nodes.filter(node => node.ok && !node.syncing);
    if (!usable.length) return 'self';
    const bestHeight = Math.max(...usable.map(node => node.height ?? 0));
    const fresh = usable.filter(node => (node.height ?? 0) >= bestHeight - 5);
    fresh.sort((a, b) => (a.latencyMs ?? 1e9) - (b.latencyMs ?? 1e9));
    return fresh[0]?.id || 'self';
  };
  // Latency is measured here, in the browser, around a real request: the number
  // the page shows is the round trip this user actually waits for, not a
  // server-to-server figure.
  const measureOne = async id => {
    const samples = [];
    let status = null;
    for (let attempt = 0; attempt < 3; attempt++) {
      const started = performance.now();
      try {
        const response = await fetch('/api/status', {
          cache: 'no-store',
          credentials: 'omit',
          redirect: 'error',
          signal: AbortSignal.timeout(8_000),
          headers: id && id !== 'self' ? {'X-Node': id} : {}
        });
        if (!response.ok) return {id, ok: false, latencyMs: null, height: null, syncing: null};
        status = await response.json();
        samples.push(performance.now() - started);
      } catch {
        return {id, ok: false, latencyMs: null, height: null, syncing: null};
      }
    }
    samples.sort((a, b) => a - b);
    return {
      id,
      ok: true,
      latencyMs: Math.round(samples[Math.floor(samples.length / 2)]),
      height: Number.isSafeInteger(status?.height) ? status.height : null,
      syncing: status?.syncing === true
    };
  };
  const measure = async () => {
    list.replaceChildren();
    setCopy('node-message', 'nodes.testing');
    try {
      const response = await fetch('/api/nodes', {cache: 'no-store', credentials: 'omit',
        redirect: 'error', signal: AbortSignal.timeout(8_000)});
      if (!response.ok) throw new Error('no registry');
      const registry = await response.json();
      const entries = Array.isArray(registry.nodes) ? registry.nodes : [];
      if (!entries.length) throw new Error('no nodes');
      const results = await Promise.all(entries.map(entry => measureOne(entry.id)));
      const byId = new Map(entries.map(entry => [entry.id, entry]));
      const nodes = results.map(result => ({...result, label: byId.get(result.id)?.label || result.id}));
      nodes.sort((a, b) => (Number(b.ok) - Number(a.ok))
        || (Number(a.syncing === true) - Number(b.syncing === true))
        || ((a.latencyMs ?? Number.MAX_SAFE_INTEGER) - (b.latencyMs ?? Number.MAX_SAFE_INTEGER)));
      measured = {nodes};
      if (nodeMode === 'auto') rememberNode(autoPick(nodes));
      else if (!nodes.some(node => node.id === nodeId && node.ok)) rememberNode('self');
      setCopy('node-message', '');
      render();
    } catch {
      setCopy('node-message', 'error.serviceUnreachable');
    }
  };
  $('node-auto').onclick = () => { setMode('auto'); void measure(); };
  $('node-manual').onclick = () => setMode('manual');
  $('node-retest').onclick = () => void measure();
  const done = new Promise(resolve => { $('node-continue').onclick = () => resolve(true); });
  rememberNode(storedNode());
  if (nodeId !== 'self') setMode('manual');
  // Servers without the node registry (the regtest preview) skip the picker.
  let supported = false;
  try {
    const response = await fetch('/api/nodes', {cache: 'no-store', credentials: 'omit',
      redirect: 'error', signal: AbortSignal.timeout(8_000)});
    supported = response.ok;
  } catch { supported = false; }
  if (!supported) return false;
  screen('nodes');
  await measure();
  await done;
  return true;
}

async function api(path, payload, options = {}) {
  let response;
  const headers = {};
  if (nodeId && nodeId !== 'self') headers['X-Node'] = nodeId;
  if (payload) headers['Content-Type'] = 'application/json';
  if (options.walletId) headers['X-Wallet-ID'] = options.walletId;
  else if (network?.name === 'main' && walletId && path !== '/api/watch') headers['X-Wallet-ID'] = walletId;
  try {
    response = await fetch(path, {cache: 'no-store', credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(12_000),
      ...(payload ? {method: 'POST', headers, body: JSON.stringify(payload)} : (Object.keys(headers).length ? {headers} : {}))});
  } catch { throw i18nError('error.serviceUnreachable'); }
  if (!response.ok) throw i18nError(payload ? 'error.nodeRejected' : 'error.nodeRead');
  return response.json();
}

async function readAddressPages(endpoint, owned, current) {
  const pages = [];
  // Avoid flooding the service when restoring a wider window of addresses.
  for (let offset = 0; offset < owned.length && current(); offset += 8) {
    pages.push(...await Promise.all(owned.slice(offset, offset + 8).map(address => (
      api(`${endpoint}?address=${encodeURIComponent(address)}`)
    ))));
  }
  return current() ? pages : null;
}

function clearWalletData() {
  for (const id of ['available', 'pending', 'immature']) $(id).textContent = '—';
  activity = null;
  renderActivity();
}

function scheduleMainnetRetry(current) {
  clearTimeout(scanRetryTimer);
  scanRetryTimer = setTimeout(async () => {
    if (!current() || !addresses || network.name !== 'main') return;
    try {
      await beginMainnetScan(current);
      if (mainnetReady && current()) {
        await refresh(current);
        await refreshActivity(current);
      }
    } catch { /* Retry gently; the concise scan state remains visible. */ }
    if (!mainnetReady && current()) scheduleMainnetRetry(current);
  }, 8000);
}

async function beginMainnetScan(current) {
  if (network.name !== 'main') return true;
  // The backend receives only the supported five receive and one change addresses.
  if (!Array.isArray(addresses) || addresses.length !== 6 || receiveAddresses.length !== 5) {
    throw i18nError('error.nodeNetwork');
  }
  const result = await api('/api/watch', {addresses: addresses.slice(), history: walletHistory});
  if (!current()) return false;
  if (result.network !== 'main' || typeof result.walletId !== 'string' || !result.walletId
      || !['waiting', 'scanning', 'ready'].includes(result.status)
      || !Number.isSafeInteger(result.height)
      || !(result.target === null || Number.isSafeInteger(result.target))) {
    throw i18nError('error.nodeNetwork');
  }
  walletId = result.walletId;
  mainnetReady = result.status === 'ready';
  if (!mainnetReady) {
    clearWalletData();
    setCopy('chain-state', 'balance.scanIncomplete');
    scheduleMainnetRetry(current);
  } else {
    clearTimeout(scanRetryTimer);
    scanRetryTimer = null;
  }
  return mainnetReady;
}

async function readFunds(current) {
  if (network.name === 'main' && !mainnetReady) return null;
  const owned = addresses;
  const pages = await readAddressPages('/api/coins', owned, current);
  if (!pages) return null;
  const height = pages[0].height;
  if (pages.some(page => page.network !== network.name || page.height !== height || !Array.isArray(page.coins))) {
    throw i18nError('error.nodeNetwork');
  }
  const coins = pages.flatMap((page, i) => validateCoins(page.coins, [owned[i]], height));
  return {height, coins: validateCoins(coins, owned, height)};
}

async function refresh(current) {
  try {
    const snapshot = await readFunds(current);
    if (!snapshot) return null;
    let available = 0, pending = 0, immature = 0;
    for (const coin of snapshot.coins) {
      if (coin.height < 0) pending += coin.value;
      else if (isSpendable(coin, snapshot.height, network.maturity)) available += coin.value;
      else immature += coin.value;
    }
    $('available').textContent = formatAmount(available);
    $('pending').textContent = formatAmount(pending);
    $('immature').textContent = formatAmount(immature);
    setCopy('chain-state', network.name === 'main' ? 'balance.blockMain' : 'balance.block', {height: snapshot.height});
    return snapshot;
  } catch (error) {
    if (current()) {
      for (const id of ['available', 'pending', 'immature']) $(id).textContent = '—';
      setCopy('chain-state', 'balance.unavailable');
    }
    throw error;
  }
}

function receiveAddress() {
  return receiveAddresses[selectedReceive] || '';
}

function renderReceive() {
  if (!addresses.length) return;
  const address = receiveAddress();
  $('receive-address').textContent = address;
  const select = $('receive-select');
  if (select.options.length !== receiveAddresses.length) {
    select.replaceChildren(...receiveAddresses.map((_, index) => {
      const option = document.createElement('option');
      option.value = String(index);
      option.textContent = t('receive.addressOption', {index: index + 1, total: receiveAddresses.length});
      return option;
    }));
  } else {
    for (const option of select.options) {
      option.textContent = t('receive.addressOption', {index: Number(option.value) + 1, total: receiveAddresses.length});
    }
  }
  select.value = String(selectedReceive);
  drawReceiveQR($('receive-qr'), address);
}

function activityKind(row) {
  if (row.kind === 'reward' || row.kind === 'received' || row.kind === 'sent'
      || row.kind === 'self' || row.kind === 'unknown') return `activity.${row.kind}`;
  return 'activity.unknown';
}

function renderActivity() {
  const list = $('activity-list');
  const empty = $('activity-empty');
  const note = $('activity-note');
  list.replaceChildren();
  if (!activity) {
    empty.hidden = true;
    note.hidden = true;
    return;
  }
  empty.hidden = activity.rows.length !== 0;
  note.hidden = !activity.truncated;
  if (activity.truncated) setCopy('activity-note', 'activity.truncated');
  const formatter = new Intl.DateTimeFormat(getLanguage(), {dateStyle: 'medium'});
  for (const row of activity.rows) {
    const item = document.createElement('li');
    item.className = 'activity-row';
    const kind = document.createElement('span');
    kind.className = 'activity-kind';
    kind.textContent = t(activityKind(row));
    const amount = document.createElement('span');
    amount.className = 'activity-amount';
    if (row.value === null) {
      amount.textContent = '—';
    } else {
      const magnitude = formatAmount(Math.abs(row.value));
      amount.classList.add(row.value >= 0 ? 'positive' : 'negative');
      amount.textContent = `${row.value > 0 ? '+' : row.value < 0 ? '−' : ''}${magnitude} ${t('units.hns')}`;
    }
    const state = document.createElement('span');
    state.className = `activity-state ${row.state}`;
    state.textContent = row.state === 'pending' ? t('activity.pending')
      : row.state === 'immature' ? t('activity.immature')
      : t(row.confirmations === 1 ? 'activity.confirmedOne' : 'activity.confirmed', {count: row.confirmations});
    const meta = document.createElement('span');
    meta.className = 'activity-meta';
    const when = row.time ? formatter.format(new Date(row.time * 1000)) : '';
    meta.textContent = [when, row.height < 0 ? t('activity.pendingBlock') : t('activity.block', {height: row.height})]
      .filter(Boolean).join(' · ');
    const txid = document.createElement('code');
    txid.className = 'activity-txid';
    txid.textContent = row.txid;
    txid.title = t('activity.txid');
    item.append(kind, state, amount, meta, txid);
    list.append(item);
  }
}

async function loadActivity(current) {
  if (network.name === 'main' && !mainnetReady) return null;
  const owned = addresses;
  const pages = await readAddressPages('/api/history', owned, current);
  if (!pages) return null;
  const height = pages[0]?.height;
  if (!Number.isSafeInteger(height) || pages.some(page => page.network !== network.name || page.height !== height
      || !Array.isArray(page.transactions))) {
    throw i18nError('error.nodeNetwork');
  }
  activity = mergeActivity(pages, owned, height, network.maturity, network.name);
  renderActivity();
  return activity;
}

async function refreshActivity(current) {
  try {
    await loadActivity(current);
  } catch (error) {
    if (current()) showError(error);
  }
}

async function enterWallet(current) {
  screen('wallet');
  renderReceive();
  resetLockTimer();
  if (network.name === 'main' && !(await beginMainnetScan(current))) return;
  await refresh(current);
  await refreshActivity(current);
}

let walletHistory = 'none';

function setMode(value) {
  mode = value;
  const restore = mode === 'restore';
  $('choose-create').setAttribute('aria-pressed', String(!restore));
  $('choose-restore').setAttribute('aria-pressed', String(restore));
  $('restore-field').hidden = !restore;
  $('restore-phrase').required = restore;
  if (!restore) {
    if (validationTarget === $('restore-phrase')) message();
    $('restore-phrase').value = '';
  }
  setCopy('setup-submit', restore ? 'setup.restoreSubmit' : 'setup.createSubmit');
}

function attach() {
  document.addEventListener('invalid', showValidation, true);
  document.addEventListener('input', event => {
    if (event.target === validationTarget) message();
  });
  $('choose-create').onclick = () => setMode('create');
  $('choose-restore').onclick = () => setMode('restore');
  $('setup-form').onsubmit = operate(async current => {
    walletHistory = mode === 'restore' ? 'full' : 'none';
    const password = $('new-password').value;
    if (password !== $('repeat-password').value) throw i18nError('error.passwordMismatch');
    const phrase = $('restore-phrase').value;
    $('setup-form').reset();
    try {
      const created = await signer(mode, {password, phrase, network: network.name});
      if (!current()) return;
      addresses = created.addresses;
      receiveAddresses = created.receiveAddresses;
      selectedReceive = 0;
      if (created.backup) {
        pendingVault = created.vault;
        $('backup-words').replaceChildren(...created.backup.split(' ').map(word => {
          const li = document.createElement('li'); li.textContent = word; return li;
        }));
        screen('backup');
        resetLockTimer();
      } else {
        await storage(created.vault);
        vault = created.vault;
        if (!current()) { screen('unlock'); return; }
        await enterWallet(current);
      }
    } catch (error) {
      if (current() && !vault) { stopSigner(); addresses = null; }
      throw error;
    }
  });
  $('backup-saved').onchange = () => { $('backup-done').disabled = busy || !$('backup-saved').checked; };
  $('backup-done').onclick = operate(async current => {
    if (!pendingVault || !$('backup-saved').checked) return;
    const record = pendingVault;
    await storage(record);
    vault = record;
    if (!current()) { screen('unlock'); return; }
    pendingVault = null;
    $('backup-words').replaceChildren();
    $('backup-saved').checked = false;
    await enterWallet(current);
  });
  $('unlock-form').onsubmit = operate(async current => {
    const password = $('password').value;
    $('unlock-form').reset();
    const opened = await signer('unlock', {vault, password, network: network.name});
    if (!current()) return;
    addresses = opened.addresses;
    receiveAddresses = opened.receiveAddresses;
    selectedReceive = 0;
    await enterWallet(current);
  });
  $('lock').onclick = () => lock();
  $('receive-select').onchange = event => {
    const index = Number(event.target.value);
    if (Number.isInteger(index) && index >= 0 && index < receiveAddresses.length) {
      selectedReceive = index;
      renderReceive();
    }
  };
  $('refresh').onclick = operate(async current => {
    await refresh(current);
    await refreshActivity(current);
  });
  $('copy').onclick = async () => {
    try { await navigator.clipboard.writeText(receiveAddress()); message('receive.copied'); }
    catch { showError(i18nError('error.copyUnavailable')); }
  };
  $('send-form').onsubmit = operate(async current => {
    const recipient = $('recipient').value;
    const amount = $('amount').value.trim();
    const snapshot = await refresh(current);
    if (!snapshot || !current()) return;
    const review = await signer('prepare', {...snapshot, recipient, amount});
    if (!current()) return;
    plan = review;
    $('review-address').textContent = review.recipient;
    setCopy('review-amount', 'units.hnsAmount', {amount: formatAmount(review.value)});
    setCopy('review-fee', 'units.hnsAmount', {amount: formatAmount(review.fee)});
    setCopy('review-total', 'units.hnsAmount', {amount: formatAmount(review.value + review.fee)});
    $('receipt').hidden = true;
    // The native dialog makes the background inert and gives Cancel initial focus.
    workState(false);
    $('review').showModal();
  });
  $('cancel').onclick = () => $('review').close();
  $('review').addEventListener('close', () => {
    if (!$('review').open && plan) {
      plan = null;
      void signer('discard').catch(() => {});
    }
  });
  $('broadcast').onclick = operate(async current => {
    if (!plan) return;
    const id = plan.id;
    clearReview();
    const signed = await signer('approve', {id});
    if (!current()) return;
    $('txid').textContent = signed.txid;
    setCopy('receipt-title', 'receipt.sending');
    setCopy('receipt-detail', 'receipt.sendingHint');
    $('receipt').hidden = false;
    try {
      const receipt = await api('/api/transactions', {hex: signed.hex});
      if (!current()) return;
      if (receipt.txid !== signed.txid) throw i18nError('error.txidMismatch');
    } catch {
      if (!current()) return;
      setCopy('receipt-title', 'receipt.unverified');
      setCopy('receipt-detail', 'receipt.unverifiedHint');
      throw i18nError('error.broadcastUnverified');
    }
    if (receipt.status === 'broadcast_attempted') {
      setCopy('receipt-title', 'receipt.relayAttempted');
      setCopy('receipt-detail', 'receipt.relayAttemptedHint');
    } else {
      setCopy('receipt-title', 'receipt.submitted');
      setCopy('receipt-detail', 'receipt.submittedHint');
    }
    $('send-form').reset();
    await refresh(current);
    await refreshActivity(current);
  });
  document.addEventListener('pointerdown', resetLockTimer, {passive: true});
  document.addEventListener('keydown', resetLockTimer);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && lockAt && Date.now() >= lockAt) lock('vault.inactive');
  });
  // Also drop secrets if the page enters the browser back/forward cache.
  window.addEventListener('pagehide', () => lock());
}

async function main() {
  screen('setup');
  attachLanguageToggle();
  if (!globalThis.isSecureContext || !globalThis.crypto?.subtle || !globalThis.indexedDB || !globalThis.Worker
      || typeof $('review').showModal !== 'function' || typeof globalThis.AbortSignal?.timeout !== 'function') {
    throw i18nError('error.unsupportedBrowser');
  }
  await loadNetwork();
  db = await openDb();
  vault = await storage();
  attach();
  // The picker reveals itself only when the backend actually has a registry,
  // so a flash of an empty node list never appears.
  await nodeGate();
  screen(vault ? 'unlock' : 'setup');
}

main().catch(showError);
