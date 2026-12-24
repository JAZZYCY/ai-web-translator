'use strict';
// Browser regression and repeatable timing harness. The default fixtures never call a paid API.
const { chromium } = require('playwright-core');
const http = require('node:http');
const path = require('node:path');
const assert = require('node:assert/strict');
const root = path.resolve(process.env.EXT_DIR || path.join(__dirname, '..'));
const old = require(path.join(root, 'manifest.json')).version === '1.0.0';
const live = process.env.AIWT_BENCH_LIVE === '1';
const base = Array.from({length: 48}, (_, i) => '<p>Paragraph ' + i + ' contains <b>important text</b>, a <a href="/docs">reference</a> and <code>select()</code>.</p>').join('');
const article = '<html lang="en"><meta charset="utf-8"><style>body{max-width:800px;margin:40px auto;font:18px/1.6 system-ui}p{min-height:70px}</style><h1>Overview</h1>' + base + '</html>';
let cloudCalls = 0;
let delayTail = false;
const site = http.createServer(async (req, res) => {
  if (req.method === 'GET') { res.setHeader('Content-Type','text/html'); res.end(article); return; }
  let body = '';
  for await (const chunk of req) body += chunk;
  const user = JSON.parse(body).messages.find(m => m.role === 'user');
  const parts = [...user.content.matchAll(/<seg id="([^"]+)">([\s\S]*?)<\/seg>/g)];
  cloudCalls++;
  await new Promise(resolve => setTimeout(resolve, delayTail && user.content.includes('Paragraph 0 ') ? 700 : 24 + 8 * parts.length));
  res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(parts.map(m => ({id:m[1],t:'翻译 ' + m[2]})))}}]}));
});
async function isolatedWorld(ctx, page) {
  const cdp = await ctx.newCDPSession(page);
  const ids = [];
  cdp.on('Runtime.executionContextCreated', ({context}) => ids.push(context.id));
  await cdp.send('Runtime.enable');
  for (const contextId of ids) {
    const evaluate = async expression => {
      const {result, exceptionDetails} = await cdp.send('Runtime.evaluate', {contextId, expression, returnByValue:true, awaitPromise:true});
      if (exceptionDetails) throw Error(result.description || exceptionDetails.text);
      return result.value;
    };
    if (await evaluate('!!globalThis.AiwtReader')) return evaluate;
  }
  throw Error('Reader world missing');
}
function installTranslatorDouble() {
  globalThis.testTranslation = {status:'available', calls:0, fail:false, delay:3};
  globalThis.Translator = {
    async availability() { return testTranslation.status; },
    async create({monitor}) {
      if (testTranslation.status === 'downloadable') {
        const events = new EventTarget();
        monitor(events);
        events.dispatchEvent(Object.assign(new Event('downloadprogress'), {loaded:0.5}));
        await new Promise(r => setTimeout(r, 120));
      }
      if (testTranslation.fail) throw Error('Download failed');
      return {
        async translate(text) {
          testTranslation.calls++;
          await new Promise(r => setTimeout(r, testTranslation.delay));
          return '本机译文 ' + text;
        },
        destroy() {}
      };
    }
  };
}
(async () => {
  if (live && !process.env.DEEPSEEK_KEY) throw Error('Live benchmark needs DEEPSEEK_KEY');
  await new Promise(resolve => site.listen(0, '127.0.0.1', resolve));
  let ctx;
  try {
    ctx = await chromium.launchPersistentContext(process.env.PROFILE_DIR || '', {
      headless:false, channel:process.env.BROWSER_CHANNEL || undefined,
      viewport:{width:1280,height:800}, ignoreDefaultArgs:['--disable-extensions','--disable-component-update','--disable-background-networking'], args:['--enable-unsafe-extension-debugging']
    });
    const cdp = await ctx.browser().newBrowserCDPSession();
    const { id } = await cdp.send('Extensions.loadUnpacked',{path:root});
    const settingsPage = await ctx.newPage();
    await settingsPage.goto('chrome-extension://' + id + '/src/popup.html');
    const origin = 'http://127.0.0.1:' + site.address().port;
    const configure = async settings => settingsPage.evaluate(async s => {
      await chrome.storage.local.set({settings:s});
      await chrome.runtime.sendMessage({type:'clearCache'});
    }, settings);
    const page = await ctx.newPage();
    const setupPage = async () => {
      await page.goto(origin);
      await page.locator('.fab').waitFor();
    };
    const cloud = {engine:'cloud', apiKey:live ? process.env.DEEPSEEK_KEY : 'fixture', model:live?'deepseek-flash':'fixture',
      baseUrl:live?'https://api.deepseek.com/v1':origin, cacheEnabled:false};
    const local = {engine:'local',autoDynamic:true,cacheEnabled:false};
    const benchmark = async label => {
      const samples = [];
      for (let i = 0; i < 10; i++) {
        const measured = page.evaluate(async () => {
          const fab = document.querySelector('[data-aiwt-ui]').shadowRoot.querySelector('.fab');
          const sources = [...document.querySelectorAll('p,h1')];
          const visible = sources.filter(el => el.getBoundingClientRect().top < innerHeight);
          const done = el => el.hasAttribute('data-aiwt-done');
          return new Promise((resolve, reject) => {
            let start;
            fab.addEventListener('click', () => { start = performance.now(); }, {capture:true,once:true});
            const result = [];
            const timeout = setTimeout(() => {observer.disconnect(); reject(Error('Timing timeout'));}, 120000);
            const observer = new MutationObserver(() => {
              if (start === undefined) return;
              const elapsed = Math.round(performance.now() - start);
              if (result[0] == null && sources.some(done)) result[0] = elapsed;
              if (result[1] == null && visible.every(done)) result[1] = elapsed;
              if (!sources.every(done) || fab.dataset.busy === '1') return;
              result[2] = elapsed;
              clearTimeout(timeout);
              observer.disconnect();
              fab.click();
              resolve(result);
            });
            observer.observe(document.documentElement,{childList:true,attributes:true,subtree:true});
            observer.observe(fab,{attributes:true});
            document.documentElement.dataset.aiwtBenchmarkReady = '1';
          });
        });
        await page.locator('[data-aiwt-benchmark-ready]').waitFor({state:'attached'});
        await page.evaluate(() => delete document.documentElement.dataset.aiwtBenchmarkReady);
        await page.locator('.fab').click();
        samples.push(await measured);
      }
      const medians = [0,1,2].map(k => {
        const values = samples.map(row => row[k]).sort((a,b) => a-b);
        return (values[4] + values[5])/2;
      });
      console.log(label, 'n=10 median ms first/viewport/full:', medians);
    };
    if (process.env.AIWT_NATIVE_BENCH !== '1') {
      await configure(cloud);
      await setupPage();
      await benchmark(live ? 'DeepSeek Flash' : 'Cloud transport fixture');
    }
    if (old) return;
    if (!live && process.env.AIWT_NATIVE_BENCH !== '1') {
      const callsBeforeSelecting = cloudCalls;
      const text = await page.locator('p').first().evaluate(el => {
        const range = document.createRange();
        range.setStart(el.firstChild, 2);
        range.setEnd(el.firstChild, 8);
        window.getSelection().removeAllRanges();
        window.getSelection().addRange(range);
        return window.getSelection().toString();
      });
      const dot = page.getByRole('button', {name:'翻译选中文字'});
      await dot.waitFor();
      assert.equal(cloudCalls,callsBeforeSelecting);
      await dot.click();
      await page.waitForFunction(expected => document.querySelector('[data-aiwt-ui]').shadowRoot.querySelector('.bd').textContent === '翻译 ' + expected, text);
      assert.equal(await page.locator('.card .src').innerText(),text);
      assert.equal(await page.locator('.aiwt-block').count(),0);
      await page.locator('.card .cl').click();
      await page.evaluate(() => window.getSelection().removeAllRanges());
      await dot.waitFor({state:'hidden'});
      delayTail = true;
      await page.locator('.fab').click();
      await page.locator('h1 .aiwt-heading').waitFor();
      assert.equal(await page.locator('p').first().getAttribute('data-aiwt-done'),null);
      await page.locator('.fab').click();
      await page.waitForTimeout(800);
      assert.equal(await page.locator('.aiwt-block').count(),0);
      delayTail = false;
      const config = await settingsPage.evaluate(() => chrome.runtime.sendMessage({type:'getSettings'}));
      assert.equal(config.settings.apiKey,undefined);
      assert.equal(config.settings.hasKey,true);
    }
    await configure(local); await setupPage();
    if (process.env.AIWT_NATIVE_BENCH === '1') {
      const fab = page.locator('.fab');
      await page.bringToFront();
      console.log('Native availability:', await page.evaluate(() => globalThis.Translator?.availability({sourceLanguage:'en',targetLanguage:'zh'})));
      const start = Date.now();
      await fab.click();
      await page.locator('.aiwt-block, .card:not([hidden])').first().waitFor({timeout:160000});
      if (!await page.locator('.aiwt-block').count()) throw Error(await page.locator('.card .bd').innerText());
      console.log('Fresh profile first real translation including setup/download (ms):',Date.now()-start);
      await page.locator('.fab[data-busy="0"]').waitFor({timeout:120000});
      await fab.click();
      await benchmark('Native model ready');
      await configure({...local,cacheEnabled:true});
      await page.waitForTimeout(150);
      await fab.click();
      await page.locator('.fab[data-busy="0"]').waitFor({timeout:120000});
      await fab.click();
      await benchmark('Native warm cache');
      return;
    }
    const evaluate = await isolatedWorld(ctx, page);
    await evaluate('(' + installTranslatorDouble + ')()');
    const requestCount = cloudCalls;
    await benchmark('On-device API double, cold cache');
    await configure({...local,cacheEnabled:true});
    await page.waitForTimeout(150);
    const fab = page.locator('.fab');
    await fab.click();
    await page.locator('.fab[data-busy="0"]').waitFor();
    assert.equal(await page.locator('.aiwt-block a').count(),48);
    assert.equal(await page.locator('.aiwt-block b').count(),48);
    assert.equal(await page.locator('.aiwt-block code').first().innerText(),'select()');
    assert.equal(await page.locator('.aiwt-block a').first().getAttribute('href'),origin + '/docs');
    await fab.click();
    const calls = await evaluate('testTranslation.calls');
    await benchmark('On-device cache hit');
    assert.equal(await evaluate('testTranslation.calls'),calls);
    await configure(local);
    await page.waitForTimeout(100);
    await evaluate("testTranslation.status = 'downloadable'");
    await fab.click();
    await page.waitForFunction(() => document.querySelector('[data-aiwt-ui]').shadowRoot.querySelector('.msg').textContent.includes('50%'));
    assert.equal(await page.locator('.track i').evaluate(el => el.style.width),'50%');
    await fab.click();
    await page.waitForTimeout(220);
    assert.equal(await page.locator('.aiwt-block').count(),0);
    await evaluate('testTranslation.fail = true');
    await fab.click();
    await page.getByText('翻译未完成',{exact:true}).waitFor();
    assert.match(await page.locator('.card .bd').innerText(),/语言包/);
    await evaluate("testTranslation.status = 'unavailable'");
    await fab.click();
    await page.waitForFunction(() => document.querySelector('[data-aiwt-ui]').shadowRoot.querySelector('.bd').textContent.includes('语言组合'));
    await evaluate("testTranslation.fail = false; testTranslation.status = 'available'");
    await page.evaluate(() => document.documentElement.lang='');
    await fab.click();
    await page.waitForFunction(() => document.querySelector('[data-aiwt-ui]').shadowRoot.querySelector('.bd').textContent.includes('源语言'));
    await page.evaluate(() => document.documentElement.lang='en');
    await fab.click();
    await page.locator('.fab[data-busy="0"]').waitFor();
    await page.evaluate(() => document.body.insertAdjacentHTML('beforeend','<p id="later">New paragraph</p>'));
    await page.locator('#later + .aiwt-block').waitFor();
    assert.equal(cloudCalls,requestCount);
    console.log('Passed rich text, cache isolation, download progress, cancellation, failure, unsupported pair, unknown source, dynamic content and zero cloud fallback.');
  } finally { await ctx?.close(); site.close(); }
})().catch(error => { console.error(error); process.exitCode=1; });
