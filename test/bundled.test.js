'use strict';
const { chromium } = require('playwright-core');
const http = require('node:http');
const path = require('node:path');
const assert = require('node:assert/strict');

(async () => {
  const server = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<html lang="en"><p>The train leaves the station at nine in the morning.</p><p>Read the <a href="/guide">installation guide</a> before running <code>npm install</code>.</p></html>');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let ctx;
  try {
    ctx = await chromium.launchPersistentContext('', {
      executablePath: process.env.BROWSER_EXECUTABLE || undefined,
      channel: process.env.BROWSER_EXECUTABLE ? undefined : (process.env.BROWSER_CHANNEL || undefined),
      headless: false,
      ignoreDefaultArgs: ['--disable-extensions'], args: ['--enable-unsafe-extension-debugging']
    });
    const cdp = await ctx.browser().newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked', { path: path.resolve(process.env.EXT_DIR || path.join(__dirname, '..')) });
    const page = await ctx.newPage();
    await page.goto('http://127.0.0.1:' + server.address().port);
    const popup = await ctx.newPage();
    await popup.goto('chrome-extension://' + id + '/src/popup.html');
    assert.equal(await popup.locator('#engine').inputValue(), 'bundled');
    await ctx.setOffline(true);
    await page.locator('.msg').evaluate(el => {
      window.progressLabels = [];
      new MutationObserver(records => {
        for (const record of records)
          for (const node of record.addedNodes) window.progressLabels.push(node.textContent);
      }).observe(el, {childList:true});
    });
    await page.locator('.fab').click();
    await page.waitForFunction(() => document.querySelector('.aiwt-block') ||
      document.querySelector('[data-aiwt-ui]').shadowRoot.querySelector('.card:not([hidden])'), null, { timeout: 60000 });
    const translated = await page.locator('.aiwt-block').allTextContents();
    if (!translated.length) throw Error(await page.locator('.card .bd').innerText());
    assert.match(translated.join(''), /车|站/);
    console.log('Offline page:', translated.join(''));
    await page.waitForFunction(() => document.querySelectorAll('.aiwt-block').length === 2);
    const labels = await page.evaluate(() => window.progressLabels);
    assert.ok(labels.some(label => label.startsWith('离线翻译中')), JSON.stringify(labels));
    assert.ok(labels.every(label => !label.includes('AI 翻译')), JSON.stringify(labels));
    assert.equal(await page.locator('.aiwt-block a').getAttribute('href'), 'http://127.0.0.1:' + server.address().port + '/guide');
    assert.equal(await page.locator('.aiwt-block code').innerText(), 'npm install');
    await page.locator('.fab').click();
    assert.equal(await page.locator('.aiwt-block').count(), 0);
    await page.locator('p').first().evaluate(el => {
      document.documentElement.lang = 'zh-CN';
      el.textContent = 'The library is closed on Monday.';
      const range = document.createRange();
      range.selectNodeContents(el);
      getSelection().removeAllRanges();
      getSelection().addRange(range);
      el.dispatchEvent(new MouseEvent('mouseup', {bubbles:true}));
    });
    await page.locator('.selection-dot').click({ timeout: 5000 });
    await page.waitForFunction(() => /图书馆|图书室/.test(document.querySelector('[data-aiwt-ui]').shadowRoot.querySelector('.card .bd').textContent));
    console.log('Offline selection:', await page.locator('.card .bd').innerText());
    const welcome = ctx.pages().find(tab => tab.url().endsWith('/docs/start.html'));
    assert.ok(welcome, 'First install should open the welcome page');
    await welcome.locator('#try').click();
    await welcome.waitForFunction(() => /图书馆/.test(document.querySelector('#result').textContent));
    console.log('Offline welcome:', await welcome.locator('#result').innerText());
  } finally { await ctx?.close(); server.close(); }
})().catch(error => { console.error(error); process.exitCode = 1; });
