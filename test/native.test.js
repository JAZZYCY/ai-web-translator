'use strict';
// Probe the real Translator API from an installed extension in a fresh profile.
const { chromium } = require('playwright-core');
const path = require('node:path');
const http = require('node:http');

(async () => {
  const site = http.createServer((req, res) => {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<html lang="en"><p>Reading on the web should be easy.</p></html>');
  });
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  let ctx;
  try {
    ctx = await chromium.launchPersistentContext('', {
      channel: process.env.BROWSER_CHANNEL || undefined,
      headless: false, ignoreDefaultArgs: ['--disable-extensions', '--disable-component-update', '--disable-background-networking'],
      args: ['--enable-unsafe-extension-debugging']
    });
    const cdp = await ctx.browser().newBrowserCDPSession();
    await cdp.send('Extensions.loadUnpacked', { path: path.resolve(process.env.EXT_DIR || path.join(__dirname, '..')) });
    const page = await ctx.newPage();
    await page.goto('http://127.0.0.1:' + site.address().port);
    console.log('Browser',ctx.browser().version(), await page.evaluate(async () => Object.fromEntries(await Promise.all(['zh', 'zh-Hans','zh-CN','fr'].map(async targetLanguage => [targetLanguage, await globalThis.Translator?.availability({sourceLanguage:'en',targetLanguage})])))));
    await page.locator('.fab').click();
    await page.waitForFunction(() => {
      const ui = document.querySelector('[data-aiwt-ui]').shadowRoot;
      return document.querySelector('.aiwt-block') || !ui.querySelector('.card').hidden;
    }, null, { timeout: 150000 });
    const translated = await page.locator('.aiwt-block').allTextContents();
    console.log(translated.length ? 'Native output: ' + translated.join(' ') : 'Availability: ' + await page.locator('.card .bd').innerText());
    if (translated.length && !/[\u3400-\u9fff]/.test(translated.join(''))) throw Error('Expected Chinese translation');
  } finally { await ctx?.close(); site.close(); }
})().catch(e => {console.error(e.message); process.exitCode = 1;});
