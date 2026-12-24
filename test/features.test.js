'use strict';
/**
 * End-to-end open-source v2.0 feature verification in real Edge / Chrome:
 *   1. Popup dark CSS integrity (zero unstyled white input boxes, zero paid UI)
 *   2. Flex/Grid & bordered-container safe inside-injection (zero layout breakage)
 *   3. Navigation/Footer chrome noise filtering
 *   4. KaTeX / MathJax / inline $LaTeX$ academic formula preservation
 *   5. Dynamic char-budget cloud batching (packs multiple paragraphs efficiently)
 *   6. Unlimited real Bilingual Markdown download & high-fidelity structure
 *   7. Standalone Bilingual Document Studio PDF line-wrap healing
 *   8. Anti-accidental-hide edge ear handle, Undo toast & 1-click Popup recovery
 */

const { chromium } = require('playwright-core');
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const EXT = process.env.EXT_DIR ? path.resolve(process.env.EXT_DIR) : path.resolve(__dirname, '..');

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

const TEST_PAGE = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>Transformer Architecture Paper</title>
<style>
  .top-nav { display: flex; gap: 16px; padding: 10px; }
  .cards-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 16px; }
  .meta-bar { border-bottom: 1px solid #ccc; padding-bottom: 10px; font-size: 12px; color: #666; }
</style>
</head>
<body>
  <nav class="top-nav"><a href="/home">Home Navigation</a><a href="/about">About Team</a></nav>
  <article>
    <h1>Scaled Dot-Product Attention</h1>
    <div class="meta-bar" id="metaBar">Published December 2026 · 8 min read</div>
    <p id="mathPara">Given energy <span class="katex"><annotation encoding="application/x-tex">E = mc^2</annotation><span>E=mc2</span></span> and dimension $d_k = 64$, inspect <a href="https://example.com/spec">the specification</a> and call <code>softmax(Q)</code>.</p>
    <div class="katex-display" id="dispMath"><annotation encoding="application/x-tex">\\text{Attention}(Q,K,V)=\\text{softmax}(QK^T)V</annotation><span>Attention(Q,K,V)</span></div>
    <div class="cards-grid" id="flexGrid">
      <div class="card-cell" id="cellA">Encoder maps an input sequence of symbol representations.</div>
      <div class="card-cell" id="cellB">Decoder generates an output sequence one element at a time.</div>
    </div>
    <p>Paragraph A tests character-budget batching across adjacent blocks.</p>
    <p>Paragraph B packs into the same HTTP request instead of wasting prompt tokens.</p>
    <p>Paragraph C also joins the dynamic batch cleanly.</p>
    <p>Paragraph D rounds out the batch verification set.</p>
    <pre><code class="language-python">def scaled_attention(q, k, v):
    return softmax(q @ k.T) @ v</code></pre>
  </article>
  <footer><p>Copyright 2026 Academic Press. All rights reserved.</p></footer>
</body>
</html>`;

(async () => {
  const batchSizes = [];
  const server = http.createServer((req, res) => {
    if (req.method === 'GET') {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(TEST_PAGE);
      return;
    }
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      const payload = JSON.parse(body);
      const user = (payload.messages || []).find((m) => m.role === 'user') || { content: '' };
      const segs = [...user.content.matchAll(/<seg id="([^"]+)">([\s\S]*?)<\/seg>/g)];
      batchSizes.push(segs.length);
      const items = segs.map((m) => ({
        id: m[1],
        t: '〖译〗' + m[2].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
      }));
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(items) } }] }));
    });
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;

  let ctx;
  try {
    ctx = await chromium.launchPersistentContext('', {
      executablePath: process.env.BROWSER_EXECUTABLE || undefined,
      channel: process.env.BROWSER_EXECUTABLE ? undefined : (process.env.BROWSER_CHANNEL || undefined),
      headless: false,
      viewport: { width: 1280, height: 860 },
      ignoreDefaultArgs: ['--disable-extensions'],
      args: ['--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check']
    });
    const cdp = await ctx.browser().newBrowserCDPSession();
    const { id: extId } = await cdp.send('Extensions.loadUnpacked', { path: EXT });

    console.log('\n[1] Open-source Popup CSS & clean 3-tab UI check');
    const popup = await ctx.newPage();
    await popup.goto(`chrome-extension://${extId}/src/popup.html`);
    await popup.selectOption('#engine', 'local');
    const sourceBg = await popup.locator('#sourceLang').evaluate((el) => getComputedStyle(el).backgroundColor);
    const tabCount = await popup.locator('.tab').count();
    ok('#sourceLang has dark theme background (no white box bug)', sourceBg !== 'rgb(255, 255, 255)', sourceBg);
    ok('Popup has clean 3 open-source tabs (no paywall tab)', tabCount === 3, tabCount);

    await popup.evaluate(
      (s) => new Promise((r) => chrome.storage.local.set({ settings: s }, r)),
      {
        engine: 'cloud',
        provider: 'openai',
        baseUrl: `http://127.0.0.1:${port}/v1`,
        apiKey: 'mock-local-key',
        model: 'test-model',
        targetLang: '简体中文',
        mode: 'bilingual',
        themeStyle: 'quote',
        concurrency: 2,
        batchChars: 2400,
        skipNavChrome: true,
        cacheEnabled: false,
        showFab: true
      }
    );

    console.log('\n[2] Anti-breakage, formula protection, nav filter & dynamic batching');
    const page = await ctx.newPage();
    await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'load' });
    await page.locator('button.fab').waitFor();
    await page.locator('button.fab').click();
    await page.locator('button.fab[data-busy="0"]').waitFor({ timeout: 20000 });

    const domCheck = await page.evaluate(() => {
      const gridChildren = Array.from(document.querySelector('#flexGrid').children);
      return {
        navBlocks: document.querySelectorAll('nav .aiwt-block').length,
        footerBlocks: document.querySelectorAll('footer .aiwt-block').length,
        displayMathBlocks: document.querySelectorAll('#dispMath .aiwt-block, #dispMath + .aiwt-block').length,
        gridChildCount: gridChildren.length,
        cellAInside: !!document.querySelector('#cellA > .aiwt-block.aiwt-inside-block'),
        metaInside: !!document.querySelector('#metaBar > .aiwt-block.aiwt-inside-block'),
        katexClonedInTrans: !!document.querySelector('#mathPara + .aiwt-block .katex'),
        latexSpanInTrans: document.querySelector('#mathPara + .aiwt-block .aiwt-math-tex')?.textContent || '',
        quoteThemeApplied: document.querySelectorAll('.aiwt-block[data-aiwt-theme="quote"]').length > 0
      };
    });

    ok('nav chrome skipped', domCheck.navBlocks === 0, domCheck.navBlocks);
    ok('footer chrome skipped', domCheck.footerBlocks === 0, domCheck.footerBlocks);
    ok('display math block untouched', domCheck.displayMathBlocks === 0, domCheck.displayMathBlocks);
    ok('CSS Grid child count preserved (no sibling breaking grid)', domCheck.gridChildCount === 2, domCheck.gridChildCount);
    ok('Grid item injected safely inside cell', domCheck.cellAInside);
    ok('Bordered meta bar injected inside above border', domCheck.metaInside);
    ok('Inline KaTeX DOM formula preserved inside translation', domCheck.katexClonedInTrans);
    ok('Inline $LaTeX$ preserved untouched inside translation', domCheck.latexSpanInTrans === '$d_k = 64$', domCheck.latexSpanInTrans);
    ok('Academic quote theme applied', domCheck.quoteThemeApplied);
    ok('Dynamic char-budget batching packed multiple paragraphs (>=4 items in batch)', Math.max(...batchSizes) >= 4, JSON.stringify(batchSizes));

    console.log('\n[3] Unlimited Bilingual Markdown download & exporter fidelity');
    const tabId = await popup.evaluate(async (u) => {
      const tabs = await chrome.tabs.query({});
      return tabs.find((t) => (t.url || '').startsWith(u))?.id;
    }, `http://127.0.0.1:${port}`);

    let mdSample = '';
    let lastFilename = '';
    // Export 4 consecutive times to prove zero paywall/trial limit!
    for (let k = 0; k < 4; k++) {
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        popup.evaluate((tid) => chrome.tabs.sendMessage(tid, { type: 'exportPage', format: 'md' }), tabId)
      ]);
      lastFilename = download.suggestedFilename();
      if (k === 0) mdSample = fs.readFileSync(await download.path(), 'utf8');
    }
    ok('4 consecutive exports succeeded with zero paywall', lastFilename.endsWith('-双语.md'), lastFilename);
    ok('Exported MD contains H1 & translation', mdSample.includes('# Scaled Dot-Product Attention') && mdSample.includes('〖译〗Scaled Dot-Product Attention'));
    ok('Exported MD preserves LaTeX annotation $E = mc^2$', mdSample.includes('$E = mc^2$'));
    ok('Exported MD preserves hyperlink & inline code', mdSample.includes('[the specification](https://example.com/spec)') && mdSample.includes('`softmax(Q)`'));
    ok('Exported MD preserves fenced Python code block', mdSample.includes('```python\ndef scaled_attention'));

    console.log('\n[4] Bilingual Document Studio PDF line-wrap healing');
    const studio = await ctx.newPage();
    await studio.goto(`chrome-extension://${extId}/docs/studio.html`);
    await studio.fill(
      '#sourceInput',
      '# Paper Abstract\n\nThe trans-\nformer model relies entirely on atten-\ntion mechanisms.'
    );
    await studio.click('#healPdfBtn');
    const healed = await studio.inputValue('#sourceInput');
    ok('PDF hyphenation & hard line breaks healed cleanly', healed.includes('transformer model relies entirely on attention mechanisms.'));

    console.log('\n[5] Anti-accidental-hide edge ear, Undo toast & 1-click Popup recovery');
    await page.bringToFront();
    await page.evaluate(() => {
      const root = document.querySelector('[data-aiwt-ui]').shadowRoot;
      root.querySelector('[data-act="snooze"]').click();
    });
    const earShown = await page.evaluate(() => !document.querySelector('[data-aiwt-ui]').shadowRoot.querySelector('.fab-ear').hidden);
    ok('Snoozing shrinks FAB to unobtrusive screen-edge ear handle', earShown);
    await page.evaluate(() => document.querySelector('[data-aiwt-ui]').shadowRoot.querySelector('.fab-ear').click());
    const fabRestoredFromEar = await page.locator('button.fab').isVisible();
    ok('Clicking edge ear immediately restores full FAB', fabRestoredFromEar);

    await page.evaluate(() => {
      const root = document.querySelector('[data-aiwt-ui]').shadowRoot;
      root.querySelector('[data-act="mute"]').click();
    });
    await page.waitForTimeout(150);
    const undoVisible = await page.evaluate(() => !!document.querySelector('[data-aiwt-ui]').shadowRoot.querySelector('.toast-act'));
    ok('Muting site shows instant Undo button right in toast', undoVisible);

    await popup.reload();
    await popup.locator('#restoreSiteFabBtn').click();
    await page.waitForTimeout(200);
    const fabRestoredFromPopup = await page.locator('button.fab').isVisible();
    ok('1-click restore banner at top of Popup immediately unblocks site & shows FAB', fabRestoredFromPopup);
  } finally {
    await ctx?.close();
    server.close();
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((err) => {
  console.error('FATAL', err);
  process.exit(1);
});
