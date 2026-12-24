'use strict';
/* Real-browser verification: loads the unpacked extension into Edge,
   points it at a local fake model server, translates a fixture page and
   asserts the injected DOM. */

const { chromium } = require('playwright-core');
const http = require('http');
const fs = require('fs');
const path = require('path');

const EXT = process.env.EXT_DIR ? path.resolve(process.env.EXT_DIR) : path.resolve(__dirname, '..');
const PROFILE = process.env.PROFILE_DIR || '';
const FIXTURE = path.join(__dirname, 'fixture.html');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra) => {
  if (cond) {
    pass++;
    console.log('  ok   ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (extra !== undefined ? '  -> ' + extra : ''));
  }
};

const requestLog = [];

function startModelServer() {
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      let payload = {};
      try {
        payload = JSON.parse(body);
      } catch {
        /* ignore */
      }
      const userMsg = (payload.messages || []).find((m) => m.role === 'user') || { content: '' };
      const segs = [];
      const re = /<seg id="([^"]+)">([\s\S]*?)<\/seg>/g;
      let m;
      while ((m = re.exec(userMsg.content))) segs.push({ id: m[1], text: m[2] });
      requestLog.push({ texts: segs.map(item => item.text), count: segs.length, model: payload.model, hasKey: !!req.headers.authorization });

      const items = segs.map((s) => ({
        id: s.id,
        t: '【译】' + s.text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
      }));

      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(items) } }] }));
      }, 60);
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

function startStaticServer() {
  const html = fs.readFileSync(FIXTURE, 'utf8');
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

(async () => {
  const model = await startModelServer();
  const stat = await startStaticServer();
  const modelPort = model.address().port;
  const pagePort = stat.address().port;

  console.log('[setup] model=' + modelPort + ' page=' + pagePort);

  const ctx = await chromium.launchPersistentContext(PROFILE, {
    channel: process.env.BROWSER_CHANNEL || undefined,
    headless: false,
    viewport: { width: 1280, height: 900 },
    // Playwright injects --disable-extensions by default; that kills extension loading.
    ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check']
  });

  // Chromium 137+ removed --load-extension; the supported path is CDP.
  const browser = ctx.browser();
  const cdp = await browser.newBrowserCDPSession();
  const loaded = await cdp.send('Extensions.loadUnpacked', { path: EXT });
  const extId = loaded.id;
  console.log('[setup] extension id = ' + extId);

  let sw = ctx.serviceWorkers()[0];
  if (!sw) {
    try {
      sw = await ctx.waitForEvent('serviceworker', { timeout: 20000 });
    } catch {
      console.log('  FAIL service worker never started');
      await ctx.close();
      process.exit(1);
    }
  }
  console.log('[setup] worker = ' + sw.url());

  // Configure the extension through its own popup page.
  const cfg = await ctx.newPage();
  await cfg.goto(`chrome-extension://${extId}/src/popup.html`);
  const settings = {
    provider: 'openai',
    baseUrl: `http://127.0.0.1:${modelPort}/v1`,
    apiKey: 'test-key',
    model: 'fake-model',
    targetLang: '简体中文',
    mode: 'bilingual',
    concurrency: 3,
    batchChars: 1600,
    maxSegChars: 1200,
    temperature: 0,
    glossary: '',
    customInstruction: '',
    insertPosition: 'auto',
    showFab: true,
    cacheEnabled: false,
    skipSameLang: false,
    blocklist: '',
    autoDynamic: false
  };
  await cfg.evaluate((s) => new Promise((r) => chrome.storage.local.set({ settings: s }, r)), settings);

  const page = await ctx.newPage();
  const pageErrors = [];
  page.on('pageerror', (e) => pageErrors.push(String(e)));
  await page.goto(`http://127.0.0.1:${pagePort}/`, { waitUntil: 'load' });

  // Content script boots on document_idle.
  await page.waitForSelector('div[data-aiwt-ui]', { timeout: 15000 });
  console.log('\n[1] boot');
  ok('content script injected', true);
  const fabVisible = await page.locator('button.fab').isVisible();
  ok('floating button visible', fabVisible);

  console.log('\n[2] translate');
  await page.locator('button.fab').click();
  await page.waitForFunction(() => document.querySelectorAll('.aiwt-block').length > 0, { timeout: 30000 });
  await page.waitForTimeout(1200);

  const stats = await page.evaluate(() => {
    const blocks = Array.from(document.querySelectorAll('.aiwt-block'));
    return {
      count: blocks.length,
      sample: blocks.slice(0, 4).map((b) => b.textContent),
      inH1: !!document.querySelector('h1 .aiwt-heading, h1 + .aiwt-block'),
      inTable: document.querySelectorAll('td .aiwt-block').length,
      inLi: document.querySelectorAll('li .aiwt-block').length,
      preBlocks: document.querySelectorAll('pre .aiwt-block').length,
      codeBlocks: document.querySelectorAll('code .aiwt-block').length,
      skipped: !!document.querySelector('[data-aiwt-skip] + .aiwt-block'),
      doneMarks: document.querySelectorAll('[data-aiwt-done]').length,
      blockText: blocks.map((b) => b.textContent).join('\n'),
      bodyText: document.body.innerText
    };
  });

  ok('blocks injected', stats.count >= 10, 'count=' + stats.count);
  ok('h1 got a translation', stats.inH1);
  ok('table cells translated', stats.inTable >= 2, 'n=' + stats.inTable);
  ok('list items translated', stats.inLi >= 3, 'n=' + stats.inLi);
  ok('pre content untouched', stats.preBlocks === 0, 'n=' + stats.preBlocks);
  ok('code content untouched', stats.codeBlocks === 0, 'n=' + stats.codeBlocks);
  ok('data-aiwt-skip respected', stats.skipped === false);
  ok('translation marker present', stats.sample.some((t) => t && t.includes('【译】')), JSON.stringify(stats.sample));
  ok('script text not translated', !stats.blockText.includes('this must not be translated') && !stats.blockText.includes('this must not be translated either'), stats.blockText.slice(0, 120));
  ok('original kept in bilingual mode', stats.bodyText.includes('Consensus algorithms'));
  ok('requests hit the model', requestLog.length > 0, 'calls=' + requestLog.length);
  ok('auth header sent', requestLog.every((r) => r.hasKey));
  ok('no page errors', pageErrors.length === 0, pageErrors.join(' | '));

  await page.locator('p').first().dispatchEvent('contextmenu');
  const pageTab = await sw.evaluate(async url => (await chrome.tabs.query({})).find(t => t.url === url)?.id, page.url());
  await sw.evaluate(id => chrome.tabs.sendMessage(id,{type:'refineParagraph'}),pageTab);
  await page.waitForFunction(() => document.querySelector('[data-aiwt-ui]').shadowRoot.querySelector('.bd').textContent.includes('【译】'));
  ok('refinement sends only the clicked paragraph', requestLog.at(-1).count === 1 && requestLog.at(-1).texts[0].startsWith('Consensus algorithms'));

  console.log('\n[3] restore');
  await page.locator('button.fab').click();
  await page.waitForTimeout(600);
  const after = await page.evaluate(() => ({
    blocks: document.querySelectorAll('.aiwt-block').length,
    marks: document.querySelectorAll('[data-aiwt-done]').length
  }));
  ok('all translations removed', after.blocks === 0, 'n=' + after.blocks);
  ok('all markers cleared', after.marks === 0, 'n=' + after.marks);

  console.log('\n[4] selection translation via message');
  const tabId = await cfg.evaluate(async (url) => {
    const tabs = await chrome.tabs.query({});
    const hit = tabs.find((t) => (t.url || '').startsWith(url));
    return hit ? hit.id : null;
  }, `http://127.0.0.1:${pagePort}`);

  if (tabId) {
    await cfg.evaluate((tid) => chrome.tabs.sendMessage(tid, { type: 'translateSelection', text: 'Reliability first.' }), tabId);
    await page.waitForTimeout(1500);
    const cardText = await page.evaluate(() => {
      const host = document.querySelector('div[data-aiwt-ui]');
      if (!host || !host.shadowRoot) return null;
      const bd = host.shadowRoot.querySelector('.card .bd');
      return bd ? bd.textContent : null;
    });
    ok('selection card shows translation', !!cardText && cardText.includes('【译】'), JSON.stringify(cardText));
  } else {
    console.log('  skip (tab not resolved)');
  }

  console.log('\n[5] settings round-trip');
  const persisted = await cfg.evaluate(async () => {
    const { settings: s } = await chrome.storage.local.get('settings');
    return s;
  });
  ok('settings persisted', persisted && persisted.model === 'fake-model');
  ok('api key persisted', persisted && persisted.apiKey === 'test-key');

  console.log('\n[6] online fast translation');
  // Test the production request and UI without a subscription or billable traffic.
  await sw.evaluate(() => {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (url, options) => {
      if (new URL(url).hostname !== 'api.cognitive.microsofttranslator.com') return originalFetch(url, options);
      const headers = new Headers(options.headers);
      if (headers.get('Ocp-Apim-Subscription-Key') !== 'fixture-azure' ||
          headers.get('Ocp-Apim-Subscription-Region') !== 'eastasia' ||
          headers.has('Authorization') || new URL(url).searchParams.get('to') !== 'zh-Hans') {
        return Promise.resolve(new Response(null, {status:401}));
      }
      const rows = JSON.parse(options.body).map(({ Text }) => ({translations:[{text:'快译 ' + Text}]}));
      return Promise.resolve(Response.json(rows));
    };
  });
  await cfg.reload();
  await cfg.selectOption('#engine', 'fast');
  await cfg.fill('#azureKey', 'fixture-azure');
  await cfg.fill('#azureRegion', 'eastasia');
  await cfg.click('#fastTest');
  await cfg.waitForFunction(() => document.querySelector('#fastOut').textContent.includes('快译 Welcome'));
  const safe = await cfg.evaluate(async () => (await chrome.runtime.sendMessage({type:'getSettings'})).settings);
  ok('content settings disclose only key presence', safe.hasFastKey && safe.hasKey && !('azureKey' in safe) && !('apiKey' in safe));
  await page.reload();
  await page.locator('button.fab').click();
  await page.waitForFunction(() => Array.from(document.querySelectorAll('.aiwt-block')).filter(el => el.textContent.includes('快译')).length >= 10);
  ok('fast page translations rendered', true);
  await cfg.evaluate(tid => chrome.tabs.sendMessage(tid, {type:'translateSelection', text:'Selected sentence.'}), tabId);
  await page.waitForFunction(() => document.querySelector('[data-aiwt-ui]').shadowRoot.querySelector('.bd')?.textContent.includes('快译 Selected sentence.'));
  ok('fast selection rendered', true);
  await cfg.fill('#azureKey', 'invalid-fixture-key');
  await cfg.click('#fastTest');
  await cfg.waitForFunction(() => document.querySelector('#fastOut').textContent.includes('401'));
  ok('fast credential failure surfaced', true);

  await ctx.close();
  model.close();
  stat.close();

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
