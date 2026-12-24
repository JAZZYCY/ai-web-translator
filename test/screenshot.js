'use strict';
/* Produce commercial v2.0 store screenshots (1280x800, 440x280 promo tile, and 396x600 popup).
   Uses a deterministic Chinese translation map so all text is crisp, publication-grade Chinese. */

const { chromium } = require('playwright-core');
const http = require('http');
const fs = require('fs');
const path = require('path');

const EXT = path.resolve(__dirname, '..');
const OUT = path.resolve(__dirname, '..', 'docs');

const ZH = {
  'Machine Learning · Deep Dive': '机器学习 · 深度解析',
  'Inside the Attention Mechanism': '深入理解注意力机制',
  'Every capable language model shares one primitive: a way to decide which previous tokens matter right now. That primitive is attention.':
    '每一个强大的语言模型都共享同一个核心原语：判断此前哪些词元在当下真正重要。这个原语就是注意力机制。',
  'By Dana Ellis · 11 min read · Updated November 2026': '作者 Dana Ellis · 阅读约 11 分钟 · 2026 年 11 月更新',
  'Why attention replaced recurrence': '注意力为何取代了循环结构',
  'Recurrent networks compressed history into a single hidden state, and that bottleneck leaked information with every step. Attention throws the compression away. Each token keeps its own representation and queries the representations that came before it.':
    '循环网络把全部历史压缩进单一隐状态，这一瓶颈在每一步都会丢失信息。注意力机制彻底抛弃了这种压缩：每个词元保留各自独立的表示，并直接向前逐位查询。',
  'The key insight is that similarity should be learned, not hard-coded, so the model projects each token into three roles: a query, a key, and a value.':
    '关键洞见在于：相似度应当通过学习获得而非硬编码，因此模型将每个词元投射为三种角色：查询（Query）、键（Key）与值（Value）。',
  'Attention is best understood as a soft dictionary lookup: the query asks, the keys are compared, and the values are returned in proportion to the match.':
    '最贴切的理解是将其视为一次柔性字典检索：查询提出需求，与各个键逐一比对，最终按匹配权重加权返回值。',
  'The three projections': '三种核心投射',
  '{{0}}Query{{1}} encodes what the current token is looking for.': '{{0}}查询（Query）{{1}}编码当前词元正在寻找的信息。',
  '{{0}}Key{{1}} advertises what each stored token contains.': '{{0}}键（Key）{{1}}声明每个已存储词元所包含的特征。',
  '{{0}}Value{{1}} carries the payload that gets mixed into the output.': '{{0}}值（Value）{{1}}承载最终按权重混入输出的实际内容。',
  'Scores are computed with a dot product, scaled by the square root of the head dimension, then normalised with a softmax so they form a probability distribution.':
    '注意力分数通过点积计算，按头维度的平方根进行缩放，再经由 softmax 归一化为概率分布。',
  'Costs and tradeoffs': '计算代价与权衡',
  'Component': '模块组件',
  'Complexity': '复杂度',
  'Dominant cost': '主要开销',
  'Score matrix': '注意力分数矩阵',
  'Quadratic in length': '随序列长度平方增长',
  'Memory for long context': '长上下文显存占用',
  'Projection': '线性投射运算',
  'Linear in length': '随序列长度线性增长',
  'Matrix multiply throughput': '矩阵乘法吞吐量',
  'Softmax': 'Softmax 归一化',
  'Numerical stability': '数值稳定性',
  'Multi-head attention runs several of these lookups in parallel, each with its own projections, then concatenates the results. Different heads reliably specialise: some track syntax, others resolve pronouns.':
    '多头注意力并行执行多组上述检索，每组拥有独立投射矩阵，最后将结果拼接。不同的注意力头会稳定分化出专长：有的追踪句法结构，有的解析代词指代。',
  'Attention Is All You Need': '注意力机制就是你所需要的一切',
  'The dominant sequence transduction models are based on complex recurrent or convolutional neural networks that include an encoder and a decoder. The best performing models also connect the encoder and decoder through an attention mechanism.':
    '主流的序列转导模型通常基于包含编码器与解码器的复杂循环或卷积神经网络。表现最优的模型还会通过注意力机制将编码器与解码器连接起来。',
  'We propose a new simple network architecture, the Transformer, based solely on attention mechanisms, dispensing with recurrence and convolutions entirely. Experiments on two machine translation tasks show these models to be superior in quality while being more parallelizable and requiring significantly less time to train.':
    '本文提出一种全新的简洁网络架构——Transformer，它完全基于注意力机制构建，彻底摒弃了循环与卷积结构。在两项机器翻译任务上的实验表明，该模型不仅译文质量更优，而且并行度更高、训练耗时大幅缩短。'
};

const norm = (s) => String(s).replace(/[\s\u00a0]+/g, ' ').trim();

function modelServer() {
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
      const user = (payload.messages || []).find((m) => m.role === 'user') || { content: '' };
      const items = [];
      const re = /<seg id="([^"]+)">([\s\S]*?)<\/seg>/g;
      let m;
      while ((m = re.exec(user.content))) {
        const src = norm(m[2].replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&'));
        const hit = ZH[src] || ZH[src.replace(/\{\{\d+\}\}/g, '').trim()] || src;
        items.push({ id: m[1], t: hit });
      }
      setTimeout(() => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(items) } }] }));
      }, 25);
    });
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

function staticServer(html) {
  const server = http.createServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(html);
  });
  return new Promise((r) => server.listen(0, '127.0.0.1', () => r(server)));
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const html = fs.readFileSync(path.join(__dirname, 'article.html'), 'utf8');
  const model = await modelServer();
  const site = await staticServer(html);
  const mport = model.address().port;
  const pport = site.address().port;

  const ctx = await chromium.launchPersistentContext('', {
    channel: process.env.BROWSER_CHANNEL || undefined,
    headless: false,
    viewport: { width: 1280, height: 800 },
    deviceScaleFactor: 1,
    ignoreDefaultArgs: ['--disable-extensions'],
    args: ['--enable-unsafe-extension-debugging', '--no-first-run', '--no-default-browser-check']
  });

  const cdp = await ctx.browser().newBrowserCDPSession();
  const { id } = await cdp.send('Extensions.loadUnpacked', { path: EXT });

  // 1. Popup screenshot (v2.0.0 clean open-source 3-tab dark UI)
  const cfg = await ctx.newPage();
  await cfg.setViewportSize({ width: 396, height: 590 });
  await cfg.goto(`chrome-extension://${id}/src/popup.html`);
  await cfg.evaluate(() => chrome.storage.local.set({ aiwt_pin_tip_dismissed: true }));
  await cfg.reload();
  await cfg.locator('#engine').waitFor();
  await cfg.waitForTimeout(200);
  await cfg.screenshot({ path: path.join(OUT, 'popup.png') });

  // Configure demo cloud server with Academic Quote theme for crisp article shots
  await cfg.evaluate(
    (s) => new Promise((r) => chrome.storage.local.set({ settings: s }, r)),
    {
      engine: 'cloud',
      provider: 'openai',
      baseUrl: `http://127.0.0.1:${mport}/v1`,
      apiKey: 'sk-demo',
      model: 'demo-model',
      targetLang: '简体中文',
      mode: 'bilingual',
      themeStyle: 'quote',
      concurrency: 4,
      batchChars: 2400,
      maxSegChars: 1200,
      temperature: 0,
      insertPosition: 'auto',
      showFab: true,
      cacheEnabled: false,
      skipSameLang: false
    }
  );

  // 2. Article before / after (light) / dark
  const page = await ctx.newPage();
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`http://127.0.0.1:${pport}/`, { waitUntil: 'load' });
  await page.waitForSelector('div[data-aiwt-ui]', { timeout: 15000 });
  await page.screenshot({ path: path.join(OUT, 'before.png'), fullPage: false });

  await page.locator('button.fab').click();
  await page.locator('button.fab[data-busy="0"]').waitFor({ timeout: 25000 });
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(OUT, 'after.png'), fullPage: false });

  await page.addStyleTag({
    content:
      'body { background:#0f141c !important; color:#e5ecf4 !important } .lede, blockquote { color:#b2c3d6 !important } .meta { color:#8899ac !important; border-bottom-color:#263244 !important } h1, h2 { color:#f0f6fc !important } .kicker { color:#f6ad55 !important } th, td { border-bottom-color:#263244 !important }'
  });
  await page.waitForTimeout(200);
  await page.screenshot({ path: path.join(OUT, 'dark.png'), fullPage: false });

  // 3. Bilingual Document Studio screenshot (1280x800)
  const studio = await ctx.newPage();
  await studio.setViewportSize({ width: 1280, height: 800 });
  await studio.goto(`chrome-extension://${id}/docs/studio.html`);
  await studio.click('#sampleBtn');
  await studio.click('#translateDocBtn');
  await studio.waitForFunction(() => document.querySelector('#statusText').textContent.includes('已完成'));
  await studio.screenshot({ path: path.join(OUT, 'studio-shot.png'), fullPage: false });

  // 4. Store promotional tile (440x280)
  const tile = await ctx.newPage();
  await tile.setViewportSize({ width: 440, height: 280 });
  await tile.goto(`chrome-extension://${id}/src/popup.html`);
  await tile.setContent(`
    <style>
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body {
        padding: 32px 34px;
        background: radial-gradient(circle at 85% 20%, #1e4e8c 0%, #0f172a 72%);
        color: #fff;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", system-ui, sans-serif;
        display: flex; flex-direction: column; justify-content: space-between; height: 280px;
      }
      .top { display: flex; align-items: center; gap: 14px; }
      img { width: 52px; height: 52px; border-radius: 12px; box-shadow: 0 6px 18px rgba(0,0,0,.35); }
      .tag { font-size: 12px; padding: 3px 10px; border-radius: 999px; background: rgba(96,165,250,.2); color: #93c5fd; border: 1px solid rgba(96,165,250,.35); }
      h1 { font-size: 27px; font-weight: 750; letter-spacing: -.3px; line-height: 1.25; margin-top: 8px; }
      p { font-size: 14.5px; color: #cbd5e1; line-height: 1.55; }
      .pills { display: flex; gap: 8px; font-size: 11.5px; color: #e2e8f0; }
      .pills span { background: rgba(255,255,255,.08); padding: 4px 9px; border-radius: 6px; border: 1px solid rgba(255,255,255,.12); }
    </style>
    <div class="top">
      <img src="chrome-extension://${id}/icons/icon128.png">
      <span class="tag">开源免费 · 离线模型内置</span>
    </div>
    <div>
      <h1>AI Web Translator</h1>
      <p>网页与学术论文双语对照 · 零隐私上传</p>
    </div>
    <div class="pills">
      <span>断网英译中</span>
      <span>论文公式保护</span>
      <span>免费双语导出</span>
    </div>
  `);
  await tile.screenshot({ path: path.join(OUT, 'store-tile.png') });

  await ctx.close();
  model.close();
  site.close();
  console.log('v2.0 store screenshots written to', OUT);
})().catch((e) => {
  console.error('FATAL', e);
  process.exit(1);
});
