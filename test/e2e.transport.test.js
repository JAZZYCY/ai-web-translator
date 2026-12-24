'use strict';
/* End-to-end transport test: a local fake model server, the real request
   building, real fetch, real response parsing. No network, no API key. */

const fs = require('fs');
const path = require('path');
const vm = require('vm');
const http = require('http');

const SRC = path.join(__dirname, '..', 'src', 'background.js');
const raw = fs.readFileSync(SRC, 'utf8');
const cut = raw.indexOf('/* ------------------------------- messages');
const code =
  raw.slice(0, cut) +
  '\nmodule.exports = { translateItems, translateBatchCore, buildSystemPrompt, resolveEndpoint };';

const sandbox = {
  module: { exports: {} },
  console,
  fetch,
  setTimeout,
  clearTimeout,
  chrome: { storage: { local: { get: async () => ({}), set: async () => {}, remove: async () => {} } } }
};
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: 'background.js' });
const M = sandbox.module.exports;

let pass = 0;
let fail = 0;
const ok = (name, cond, extra) => {
  if (cond) {
    pass++;
    console.log('  ok   ' + name);
  } else {
    fail++;
    console.log('  FAIL ' + name + (extra ? '  -> ' + extra : ''));
  }
};

const seen = [];
let failBatchOnce = false;
let degradeTemperatureOnce = false;

function extractSegs(userContent) {
  const out = [];
  const re = /<seg id="([^"]+)">([\s\S]*?)<\/seg>/g;
  let m;
  while ((m = re.exec(userContent))) out.push({ id: m[1], text: m[2] });
  return out;
}

function unescapeXml(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
}

const server = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    seen.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(body) });

    const payload = JSON.parse(body);

    if (degradeTemperatureOnce && payload.temperature !== undefined) {
      degradeTemperatureOnce = false;
      res.writeHead(400, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'temperature is not supported for this model' } }));
      return;
    }

    const userMsg = payload.messages.find((m) => m.role === 'user');
    const segs = extractSegs(userMsg.content || '');

    if (failBatchOnce && segs.length > 1) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ error: { message: 'upstream exploded' } }));
      return;
    }

    const items = segs.map((s) => {
      const t = unescapeXml(s.text);
      // Deterministic fake translation so assertions can check mapping.
      return { id: s.id, t: '[' + t.split('').reverse().join('') + ']' };
    });

    // Deliberately messy output: fence + chatter, to exercise the parser.
    const content = 'Here you go:\n```json\n' + JSON.stringify(items, null, 0) + '\n```\nDone.';
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content } }] }));
  });
});

const settings = (port, extra) => Object.assign({
  provider: 'openai',
  baseUrl: 'http://127.0.0.1:' + port + '/v1',
  apiKey: 'test-key',
  model: 'fake-model',
  targetLang: '简体中文',
  temperature: 0,
  glossary: '',
  customInstruction: '',
  cacheEnabled: false,
  concurrency: 3,
  batchChars: 1600,
  maxSegChars: 1200
}, extra || {});

(async () => {
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  console.log('[server] listening on ' + port);

  /* -------- 1. happy path -------- */
  console.log('\n[1] happy path');
  const got = await M.translateItems(
    [
      { id: 's1', text: 'Hello world' },
      { id: 's2', text: 'a < b & c' }
    ],
    settings(port)
  );
  ok('endpoint reached /v1/chat/completions', seen[0].url === '/v1/chat/completions', seen[0].url);
  ok('bearer auth sent', seen[0].auth === 'Bearer test-key');
  ok('model forwarded', seen[0].body.model === 'fake-model');
  ok('two messages', seen[0].body.messages.length === 2);
  ok('system prompt mentions target lang', /简体中文/.test(seen[0].body.messages[0].content));
  ok('first id mapped', got.s1 === '[dlrow olleH]', JSON.stringify(got));
  ok('xml escaped then restored', got.s2 === '[c & b < a]', JSON.stringify(got));

  /* -------- 2. glossary + custom instruction injected -------- */
  console.log('\n[2] prompt injection of glossary');
  seen.length = 0;
  await M.translateItems(
    [{ id: 's1', text: 'transformer' }],
    settings(port, { glossary: 'transformer=变换器', customInstruction: '保留英文缩写' })
  );
  const sys = seen[0].body.messages[0].content;
  ok('glossary present', sys.includes('transformer=变换器'));
  ok('custom instruction present', sys.includes('保留英文缩写'));

  /* -------- 3. retry-after-500 with item fallback -------- */
  console.log('\n[3] batch 500 -> per-item recovery');
  seen.length = 0;
  failBatchOnce = true;
  const res3 = await M.translateBatchCore(
    [
      { id: 'a', text: 'one' },
      { id: 'b', text: 'two' },
      { id: 'c', text: 'three' }
    ],
    settings(port)
  );
  ok('all three recovered', Object.keys(res3.map).length === 3, JSON.stringify(res3.map));
  ok('at least one multi-item attempt failed first', seen.some((s) => extractSegs(s.body.messages.find((m) => m.role === 'user').content).length === 3));
  ok('no leftovers', res3.failed.length === 0);
  failBatchOnce = false;

  /* -------- 4. 400 temperature -> drop and retry -------- */
  console.log('\n[4] 400 on temperature -> auto retry without it');
  seen.length = 0;
  degradeTemperatureOnce = true;
  const got4 = await M.translateItems([{ id: 's1', text: 'ping' }], settings(port));
  ok('retried without temperature', seen.length === 2 && seen[1].body.temperature === undefined, 'calls=' + seen.length);
  ok('translation still returned', got4.s1 === '[gnip]', JSON.stringify(got4));

  /* -------- 5. anthropic shape -------- */
  console.log('\n[5] anthropic protocol shape');
  seen.length = 0;
  const anth = settings(port, { provider: 'anthropic', baseUrl: 'http://127.0.0.1:' + port, temperature: undefined });
  delete anth.temperature;
  try {
    await M.translateItems([{ id: 's1', text: 'x' }], anth);
  } catch {
    /* fake server answers in openai shape, so this may throw; we only inspect the request */
  }
  const req5 = seen[seen.length - 1];
  ok('hits /v1/messages', req5.url === '/v1/messages', req5.url);
  ok('system is top level', typeof req5.body.system === 'string' && req5.body.system.length > 20);
  ok('no system role in messages', !req5.body.messages.some((m) => m.role === 'system'));
  ok('max_tokens present', typeof req5.body.max_tokens === 'number');

  server.close();
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})().catch((e) => {
  console.error('FATAL', e);
  server.close();
  process.exit(1);
});
