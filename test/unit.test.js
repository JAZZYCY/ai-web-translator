'use strict';
/* Unit tests for the pure logic inside background.js.
   Loads the file up to the message-router section so no chrome.* call runs. */

const fs = require('fs');
const path = require('path');
const vm = require('vm');

const SRC = path.join(__dirname, '..', 'src', 'background.js');
const raw = fs.readFileSync(SRC, 'utf8');
const cut = raw.indexOf('/* ------------------------------- messages');
if (cut < 0) throw new Error('anchor not found');
const code =
  raw.slice(0, cut) +
  '\nmodule.exports = { resolveEndpoint, buildSystemPrompt, buildUserPrompt, parseBatch, makeBatches, hash, cacheId, postJson, buildPayload, buildHeaders, translateItems, escapeXml, getSettings };';

const __store = { settings: { concurrency: 3, batchChars: 1600, model: 'deepseek-chat' } };

const sandbox = {
  module: { exports: {} },
  console,
  fetch,
  setTimeout,
  clearTimeout,
  chrome: {
    storage: {
      local: {
        get: async (keys) => {
          const ks = Array.isArray(keys) ? keys : [keys];
          const out = {};
          for (const k of ks) if (__store[k] !== undefined) out[k] = __store[k];
          return out;
        },
        set: async (obj) => {
          Object.assign(__store, obj);
        },
        remove: async () => {}
      }
    }
  }
};
vm.createContext(sandbox);
vm.runInContext(code, sandbox, { filename: 'background.js' });
const M = sandbox.module.exports;

let pass = 0;
let fail = 0;

function eq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a === e) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}\n       got: ${a}\n       want: ${e}`);
  }
}

function ok(name, cond) {
  if (cond) {
    pass++;
    console.log(`  ok   ${name}`);
  } else {
    fail++;
    console.log(`  FAIL ${name}`);
  }
}

console.log('\n[resolveEndpoint]');
const S = (o) => Object.assign({ provider: 'openai', baseUrl: '', apiKey: 'k', model: 'm' }, o);
eq('bare host openai', M.resolveEndpoint(S({ baseUrl: 'https://api.deepseek.com' })), 'https://api.deepseek.com/v1/chat/completions');
eq('with /v1', M.resolveEndpoint(S({ baseUrl: 'https://api.deepseek.com/v1' })), 'https://api.deepseek.com/v1/chat/completions');
eq('with trailing slash', M.resolveEndpoint(S({ baseUrl: 'https://api.deepseek.com/v1/' })), 'https://api.deepseek.com/v1/chat/completions');
eq('full path kept', M.resolveEndpoint(S({ baseUrl: 'https://x.com/v1/chat/completions' })), 'https://x.com/v1/chat/completions');
eq('azure style', M.resolveEndpoint(S({ baseUrl: 'https://r.openai.azure.com/openai/deployments/d/chat/completions' })), 'https://r.openai.azure.com/openai/deployments/d/chat/completions');
eq('anthropic bare', M.resolveEndpoint(S({ provider: 'anthropic', baseUrl: 'https://api.anthropic.com' })), 'https://api.anthropic.com/v1/messages');
eq('anthropic /v1', M.resolveEndpoint(S({ provider: 'anthropic', baseUrl: 'https://api.anthropic.com/v1' })), 'https://api.anthropic.com/v1/messages');
eq('ark /api/v3', M.resolveEndpoint(S({ baseUrl: 'https://ark.cn-beijing.volces.com/api/v3' })), 'https://ark.cn-beijing.volces.com/api/v3/chat/completions');
eq('ollama', M.resolveEndpoint(S({ baseUrl: 'http://localhost:11434/v1' })), 'http://localhost:11434/v1/chat/completions');

console.log('\n[buildUserPrompt]');
eq(
  'escapes xml',
  M.buildUserPrompt([{ id: 'a1', text: 'a<b & c>d' }]),
  '<segments>\n<seg id="a1">a&lt;b &amp; c&gt;d</seg>\n</segments>'
);

console.log('\n[parseBatch]');
const ids = ['s1', 's2', 's3'];
eq(
  'plain array',
  M.parseBatch('[{"id":"s1","t":"一"},{"id":"s2","t":"二"}]', ids),
  { s1: '一', s2: '二' }
);
eq(
  'markdown fence',
  M.parseBatch('```json\n[{"id":"s1","t":"一"}]\n```', ids),
  { s1: '一' }
);
eq(
  'preamble chatter',
  M.parseBatch('Sure! Here you go:\n[{"id":"s1","t":"一"}]\nHope it helps.', ids),
  { s1: '一' }
);
eq(
  'wrapped in object',
  M.parseBatch('{"items":[{"id":"s1","t":"一"}]}', ids),
  { s1: '一' }
);
eq(
  'alternate key names',
  M.parseBatch('[{"id":"s1","translation":"一"},{"id":"s2","text":"二"}]', ids),
  { s1: '一', s2: '二' }
);
eq(
  'truncated json salvaged',
  M.parseBatch('[{"id":"s1","t":"一"},{"id":"s2","t":"二"},{"id":"s3","t":"三', ids),
  { s1: '一', s2: '二' }
);
eq(
  'escaped quotes inside text',
  M.parseBatch('[{"id":"s1","t":"他说\\"你好\\""}]', ids),
  { s1: '他说"你好"' }
);
eq(
  'flat id->text map',
  M.parseBatch('{"s1":"一","s2":"二"}', ids),
  { s1: '一', s2: '二' }
);
eq('empty input', M.parseBatch('', ids), {});
ok('garbage does not throw', (() => {
  try {
    M.parseBatch('<html>502</html>', ids);
    return true;
  } catch {
    return false;
  }
})());

console.log('\n[makeBatches]');
const items = [];
for (let i = 0; i < 20; i++) items.push({ id: 'i' + i, text: 'x'.repeat(300) });
const b = M.makeBatches(items, 1600);
ok('covers every item', b.reduce((n, x) => n + x.length, 0) === 20);
ok('respects char budget', b.every((x) => x.reduce((n, i2) => n + i2.text.length, 0) <= 1600));
ok('respects per-batch count', b.every((x) => x.length <= 20));
eq('single item stays one batch', M.makeBatches([{ id: 'a', text: 'hi' }], 1600).length, 1);

console.log('\n[payload]');
const p = M.buildPayload(S({ temperature: 0 }), 'SYS', 'USER', false);
eq('system+user messages', p.messages.length, 2);
eq('temperature', p.temperature, 0);
ok('no stream', p.stream === false);
const pa = M.buildPayload(S({ provider: 'anthropic', temperature: 0.2 }), 'SYS', 'USER', true);
eq('anthropic system separate', pa.system, 'SYS');
ok('anthropic has no messages.system', !pa.messages.some((m) => m.role === 'system'));
ok('anthropic max_tokens', pa.max_tokens > 0);
eq('bearer header', M.buildHeaders(S({ apiKey: 'abc' }), false).Authorization, 'Bearer abc');
eq('anthropic key header', M.buildHeaders(S({ apiKey: 'abc' }), true)['x-api-key'], 'abc');

console.log('\n[thinking switch]');
const dsOn = M.buildPayload(S({ baseUrl: 'https://api.deepseek.com/v1', disableThinking: true }), 'SYS', 'USER', false);
eq('deepseek thinking disabled', dsOn.thinking, { type: 'disabled' });
const dsKept = M.buildPayload(S({ baseUrl: 'https://api.deepseek.com/v1', disableThinking: false }), 'SYS', 'USER', false);
ok('thinking untouched when switch off', dsKept.thinking === undefined);
const notDs = M.buildPayload(S({ baseUrl: 'https://api.openai.com/v1', disableThinking: true }), 'SYS', 'USER', false);
ok('no thinking field on other vendors', notDs.thinking === undefined);
const dsAnth = M.buildPayload(S({ baseUrl: 'https://api.deepseek.com/anthropic', disableThinking: true }), 'SYS', 'USER', true);
eq('deepseek anthropic uses reasoning none', dsAnth.reasoning, { effort: 'none' });

console.log('\n[hash]');
ok('stable', M.hash('hello') === M.hash('hello'));
ok('differs', M.hash('hello') !== M.hash('hellp'));
ok('cacheId includes model', M.cacheId('x', { targetLang: 'zh', model: 'a' }) !== M.cacheId('x', { targetLang: 'zh', model: 'b' }));

for (const field of ['engine','sourceLang','targetLang','provider','baseUrl','glossary','customInstruction']) {
  ok('cache isolates ' + field, M.cacheId('same', {[field]:'a'}) !== M.cacheId('same', {[field]:'b'}));
}

console.log('\n[settings migration]');
(async () => {
  const s1 = await M.getSettings();
  eq('old concurrency upgraded', Number(s1.concurrency), 5);
  eq('old batchChars upgraded', Number(s1.batchChars), 2400);
  ok('migration flag written', __store.aiwt_migrated_speed === true);
  eq('model untouched', s1.model, 'deepseek-chat');

  // Second call must not re-run (and must not clobber a deliberate user value).
  __store.settings.concurrency = 2;
  const s2 = await M.getSettings();
  eq('deliberate value respected after migration', Number(s2.concurrency), 2);

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
