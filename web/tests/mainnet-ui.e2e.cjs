const assert = require('node:assert/strict');
const {startRegtest} = require('../regtest.cjs');
const {chromium} = require(process.env.TRANSFUR_PLAYWRIGHT_MODULE || 'playwright');

async function main() {
  const service = await startRegtest({port: 0, distDir: process.env.TRANSFUR_WEB_DIST});
  let browser;
  try {
    browser = await chromium.launch({headless: true, channel: process.env.TRANSFUR_BROWSER_CHANNEL || undefined});
    const context = await browser.newContext({viewport: {width: 390, height: 780}, locale: 'en-US'});
    const watchBodies = [];
    const walletHeaders = [];
    await context.route('**/*', route => {
      const url = new URL(route.request().url());
      if (url.origin !== service.origin) return route.abort();
      if (url.pathname === '/api/status') {
        return route.fulfill({status: 200, contentType: 'application/json',
          body: JSON.stringify({network: 'main', height: 5, coinbaseMaturity: 100})});
      }
      if (url.pathname === '/api/watch') {
        const body = route.request().postDataJSON();
        watchBodies.push(body);
        return route.fulfill({status: 200, contentType: 'application/json',
          body: JSON.stringify({network: 'main', walletId: 'session-token', status: 'ready', height: 5, target: null})});
      }
      if (['/api/coins', '/api/history', '/api/status', '/api/transactions'].includes(url.pathname)) {
        walletHeaders.push({path: url.pathname, id: route.request().headers()['x-wallet-id']});
      }
      if (url.pathname === '/api/coins') {
        return route.fulfill({status: 200, contentType: 'application/json',
          body: JSON.stringify({network: 'main', height: 5, coins: []})});
      }
      if (url.pathname === '/api/history') {
        return route.fulfill({status: 200, contentType: 'application/json',
          body: JSON.stringify({network: 'main', height: 5, transactions: []})});
      }
      return route.continue();
    });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(service.origin);
    await page.waitForFunction(() => document.querySelector('#network-label')?.textContent === 'MAINNET');
    assert.equal((await page.locator('#language-toggle').innerText()).trim(), '');
    assert.equal(await page.locator('#language-toggle svg').count(), 1);
    assert.equal(await page.locator('#language-toggle').getAttribute('aria-label'), 'Switch wallet language to Simplified Chinese');
    assert.equal(await page.locator('#network-notice').isVisible(), false);
    assert.equal(await page.locator('#recipient').getAttribute('placeholder'), 'hs1…');
    assert.equal(await page.locator('#recovery-phrase-label').textContent(), '12-word mainnet recovery phrase');
    await page.locator('#language-toggle').click();
    await page.waitForFunction(() => document.querySelector('#network-label')?.textContent === '主网');
    assert.equal(await page.locator('#recovery-phrase-label').textContent(), '主网钱包的 12 个英文助记词');
    await page.locator('#language-toggle').click();
    await page.waitForFunction(() => document.querySelector('#network-label')?.textContent === 'MAINNET');
    const password = 'mainnet preview password 2026';
    await page.locator('#new-password').fill(password);
    await page.locator('#repeat-password').fill(password);
    await page.locator('#setup-submit').click();
    await page.locator('#backup-saved').check();
    await page.locator('#backup-done').click();
    await page.waitForFunction(() => document.querySelector('#chain-state')?.textContent === 'Mainnet · block 5');
    const address = await page.locator('#receive-address').textContent();
    assert.match(address, /^hs1[0-9a-z]+$/);
    assert.deepEqual(await page.evaluate(() => {
      const input = getComputedStyle(document.querySelector('#recipient'));
      const select = getComputedStyle(document.querySelector('#receive-select'));
      return [input.backgroundColor, input.borderRadius, input.paddingTop, select.backgroundColor];
    }), ['rgb(5, 8, 13)', '8px', '9.28px', 'rgb(5, 8, 13)']);
    assert.equal(await page.locator('#receive-select option').count(), 5);
    assert.equal(await page.locator('#available').textContent(), '0');
    assert.equal(watchBodies.length, 1);
    assert.deepEqual(Object.keys(watchBodies[0]), ['addresses', 'history']);
    // The create flow must never request a genesis replay of the shared chain.
    assert.equal(watchBodies[0].history, 'none');
    assert.equal(watchBodies[0].addresses.length, 6);
    assert.ok(watchBodies[0].addresses.every(value => /^hs1/.test(value)));
    assert.ok(walletHeaders.some(({path, id}) => path === '/api/coins' && id === 'session-token'));
    assert.ok(walletHeaders.some(({path, id}) => path === '/api/history' && id === 'session-token'));
    assert.ok(walletHeaders.every(({id}) => id === undefined || id === 'session-token'));
    const databases = await page.evaluate(() => indexedDB.databases().then(rows => rows.map(row => row.name)));
    assert.ok(databases.includes('transfur-mainnet-wallet'));
    assert.ok(!databases.includes('transfur-regtest-wallet'));
    assert.deepEqual(errors, []);
    console.log(JSON.stringify({network: 'main', label: 'MAINNET', address, database: 'transfur-mainnet-wallet', height: 5}));
  } finally {
    try { await browser?.close(); } finally { await service.close(); }
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
