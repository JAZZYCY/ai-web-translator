'use strict';

/* ------------------------------------------------------------------ *
 * AI Web Translator — service worker
 * All model I/O happens here: content scripts never touch the network,
 * so page CSP / CORS never gets in the way.
 * ------------------------------------------------------------------ */

const DEFAULTS = {
  engine: 'bundled',
  azureKey: '',
  azureRegion: '',
  sourceLang: '',
  provider: 'openai',              // 'openai' | 'anthropic'
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-flash',
  targetLang: '简体中文',
  mode: 'bilingual',               // 'bilingual' | 'only'
  themeStyle: 'classic',           // 'classic' | 'quote' | 'underline' | 'learning'
  concurrency: 5,
  batchChars: 2400,
  maxSegChars: 1200,
  temperature: 0,
  glossary: '',
  customInstruction: '',
  insertPosition: 'auto',          // 'auto' | 'after' | 'inside'
  showFab: true,
  fabSide: 'right',                // 'right' | 'left'
  fabTop: -1,                      // -1 means default bottom-right corner
  cacheEnabled: true,
  skipSameLang: true,
  skipNavChrome: true,
  dictMode: true,
  blocklist: '',
  autoDynamic: false,
  disableThinking: true            // DeepSeek: thinking is on by default, which slows batch translation
};

const CACHE_KEY = 'aiwt_cache';
const MIGRATION_KEY = 'aiwt_migrated_speed';
const CACHE_MAX = 8000;
const MAX_TOKENS = 8192;

/**
 * DeepSeek ships with thinking mode ON and effort=high. For batch translation
 * that means every segment burns reasoning tokens before emitting JSON, which
 * is both slow and expensive. Turn it off explicitly.
 */
function isDeepSeek(settings) {
  return /deepseek/i.test(settings.baseUrl || '');
}

function applyThinkingSwitch(settings, payload, anthropic) {
  if (settings.disableThinking === false) return;
  if (!isDeepSeek(settings)) return;
  if (anthropic) payload.reasoning = { effort: 'none' };
  else payload.thinking = { type: 'disabled' };
}

/* ------------------------------ storage ------------------------------ */

async function getSettings() {
  const store = await chrome.storage.local.get(['settings', MIGRATION_KEY]);
  const settings = store.settings;
  const s = Object.assign({}, DEFAULTS, settings || {});

  if (settings && !settings.engine && settings.apiKey) s.engine = 'cloud';

  // One-time tune-up: values still equal to the old defaults means the user
  // never touched them, so adopt the faster ones instead of asking them to edit.
  if (settings && !store[MIGRATION_KEY]) {
    if (Number(s.concurrency) === 3) s.concurrency = DEFAULTS.concurrency;
    if (Number(s.batchChars) === 1600) s.batchChars = DEFAULTS.batchChars;
    await chrome.storage.local.set({ settings: s, [MIGRATION_KEY]: true });
  }
  return s;
}

function hash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + '_' + str.length.toString(36);
}

function cacheId(text, settings) {
  if (settings.engine === 'fast') return hash(JSON.stringify(['fast', settings.sourceLang, settings.targetCode, text]));
  return hash(JSON.stringify([
    settings.engine,
    settings.sourceLang,
    settings.targetLang,
    settings.provider,
    settings.baseUrl,
    settings.model,
    settings.glossary,
    settings.customInstruction,
    text
  ]));
}

// Serialise cache writes: chrome.storage is read-modify-write and we must not lose entries.
let cacheQueue = Promise.resolve();
function withCacheLock(fn) {
  const next = cacheQueue.then(fn, fn);
  cacheQueue = next.catch(() => {});
  return next;
}

async function cacheRead(ids) {
  const store = await chrome.storage.local.get(CACHE_KEY);
  const cache = store[CACHE_KEY] || {};
  const hit = {};
  for (const id of ids) if (cache[id] != null) hit[id] = cache[id];
  return hit;
}

async function cacheWrite(entries) {
  if (!Object.keys(entries).length) return;
  return withCacheLock(async () => {
    const store = await chrome.storage.local.get(CACHE_KEY);
    const cache = store[CACHE_KEY] || {};
    Object.assign(cache, entries);
    const keys = Object.keys(cache);
    if (keys.length > CACHE_MAX) {
      const drop = keys.length - CACHE_MAX;
      for (let i = 0; i < drop; i++) delete cache[keys[i]];
    }
    await chrome.storage.local.set({ [CACHE_KEY]: cache });
  });
}

/* ------------------------------- prompt ------------------------------ */

function buildSystemPrompt(settings) {
  const to = settings.targetLang;
  const lines = [
    `You are a translation engine. Translate the source text into ${to}.`,
    '',
    'Output contract:',
    '- Return ONLY a JSON array. No markdown fence, no preamble, no commentary.',
    '- Every element looks like {"id":"<id>","t":"<translation>"}.',
    '- Return each input id exactly once, copied byte-for-byte, in any order.',
    '- One output element per input item. Never merge or split items.',
    '',
    'Translation rules:',
    '- Treat each item as a complete unit (a word, a heading, a label or a whole paragraph). Never ask for more context.',
    '- Preserve meaning, tone and sentence structure with natural academic/technical fluency.',
    '- Keep inline placeholders such as {{0}}, HTML tags, LaTeX formulas ($...$), code spans, URLs, numbers, version strings and file paths untouched.',
    '- Do not translate product names, API names, function names or identifiers.',
    '- Preserve the original line breaks inside an item.',
    `- If an item is already in ${to}, or must stay untranslated, return it unchanged.`
  ];

  const glossary = (settings.glossary || '').trim();
  if (glossary) {
    lines.push('', 'Glossary (source => target, always follow it):', glossary);
  }
  const extra = (settings.customInstruction || '').trim();
  if (extra) {
    lines.push('', 'Extra instructions from the user (highest priority):', extra);
  }
  return lines.join('\n');
}

function isWordLookup(text, settings) {
  if (settings.dictMode === false) return false;
  const clean = String(text || '').trim();
  if (!clean || clean.length > 38) return false;
  if (!/^[A-Za-z][A-Za-z'-]*(?:\s+[A-Za-z][A-Za-z'-]*)?$/.test(clean)) return false;
  return true;
}

function buildStreamSystemPrompt(settings, text) {
  const to = settings.targetLang || '简体中文';
  if (isWordLookup(text, settings)) {
    return [
      `You are a concise bilingual dictionary and academic reading assistant (${to}).`,
      'Output plain text ONLY (no markdown fences) in this compact layout:',
      '1. Headword + phonetic IPA (if English)',
      `2. Core meanings grouped by part of speech in ${to} (concise, max 3 lines)`,
      '3. Common technical/academic sense & 1 short bilingual example phrase.'
    ].join('\n');
  }
  const lines = [
    `You are an expert translator. Translate the user text accurately and naturally into ${to}.`,
    'Return ONLY the translated text itself — no quotes, no preamble, no explanations.',
    'Keep code identifiers, formulas, URLs and technical acronyms intact.'
  ];
  const glossary = (settings.glossary || '').trim();
  if (glossary) lines.push('Glossary:', glossary);
  const extra = (settings.customInstruction || '').trim();
  if (extra) lines.push('Extra instructions:', extra);
  return lines.join('\n');
}

function escapeXml(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function buildUserPrompt(items) {
  const body = items
    .map((it) => `<seg id="${it.id}">${escapeXml(it.text)}</seg>`)
    .join('\n');
  return `<segments>\n${body}\n</segments>`;
}

/* -------------------------------- HTTP ------------------------------- */

function resolveEndpoint(settings) {
  const raw = String(settings.baseUrl || '').trim().replace(/\/+$/, '');
  if (!raw) throw new Error('API base URL is empty.');
  const anthropic = settings.provider === 'anthropic';

  if (anthropic || /\/messages$/.test(raw)) {
    if (/\/messages$/.test(raw)) return raw;
    if (/\/v\d+$/.test(raw)) return raw + '/messages';
    if (/^https?:\/\/[^/]+$/.test(raw)) return raw + '/v1/messages';
    return raw + '/messages';
  }
  if (/\/chat\/completions$/.test(raw)) return raw;
  if (/\/v\d+$/.test(raw)) return raw + '/chat/completions';
  if (/^https?:\/\/[^/]+$/.test(raw)) return raw + '/v1/chat/completions';
  return raw + '/chat/completions';
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function buildPayload(settings, system, user, anthropic, stream = false) {
  if (anthropic) {
    const p = {
      model: settings.model,
      max_tokens: MAX_TOKENS,
      system,
      messages: [{ role: 'user', content: user }]
    };
    if (stream) p.stream = true;
    if (settings.temperature !== '' && settings.temperature != null) {
      p.temperature = Number(settings.temperature);
    }
    applyThinkingSwitch(settings, p, true);
    return p;
  }
  const p = {
    model: settings.model,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user }
    ],
    max_tokens: MAX_TOKENS,
    stream: Boolean(stream)
  };
  if (settings.temperature !== '' && settings.temperature != null) {
    p.temperature = Number(settings.temperature);
  }
  applyThinkingSwitch(settings, p, false);
  return p;
}

function buildHeaders(settings, anthropic) {
  const h = { 'Content-Type': 'application/json' };
  if (anthropic) {
    h['x-api-key'] = settings.apiKey;
    h['anthropic-version'] = '2023-06-01';
    h['anthropic-dangerous-direct-browser-access'] = 'true';
  } else {
    h['Authorization'] = 'Bearer ' + settings.apiKey;
  }
  return h;
}

function extractResponseContent(data, url, raw) {
  if (data.error) {
    const msg = data.error.message || JSON.stringify(data.error).slice(0, 300);
    throw new Error('API error: ' + msg);
  }
  const anthropic = /\/messages$/.test(url);
  if (anthropic) {
    const parts = Array.isArray(data.content) ? data.content : [];
    return parts.map((c) => (typeof c.text === 'string' ? c.text : '')).join('');
  }
  const choice = data.choices && data.choices[0];
  if (!choice) throw new Error('Response has no choices: ' + String(raw || '').slice(0, 200));
  const content = choice.message ? choice.message.content : choice.text;
  if (Array.isArray(content)) {
    return content.map((c) => (typeof c.text === 'string' ? c.text : '')).join('');
  }
  return typeof content === 'string' ? content : '';
}

async function postJson(url, headers, payload, attempt = 0, patched = false, signal) {
  signal?.throwIfAborted();
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify(payload)
    });
  } catch (err) {
    signal?.throwIfAborted();
    if (attempt < 1) {
      await sleep(600);
      return postJson(url, headers, payload, attempt + 1, patched, signal);
    }
    throw new Error('Network error: ' + err.message);
  }

  const raw = await res.text();

  if (!res.ok) {
    const retryable = res.status === 429 || res.status >= 500;
    if (retryable && attempt < 2) {
      await sleep(700 * Math.pow(2, attempt));
      return postJson(url, headers, payload, attempt + 1, patched, signal);
    }
    if (res.status === 400 && !patched) {
      const p = JSON.parse(JSON.stringify(payload));
      if (/temperature/i.test(raw)) {
        delete p.temperature;
        return postJson(url, headers, p, attempt, true, signal);
      }
      if (/max_tokens|max output/i.test(raw)) {
        delete p.max_tokens;
        return postJson(url, headers, p, attempt, true, signal);
      }
      if (/thinking|reasoning/i.test(raw)) {
        delete p.thinking;
        delete p.reasoning;
        return postJson(url, headers, p, attempt, true, signal);
      }
    }
    throw new Error(`HTTP ${res.status}: ${raw.slice(0, 400)}`);
  }

  let data;
  try {
    data = JSON.parse(raw);
  } catch {
    throw new Error('Model returned non-JSON response: ' + raw.slice(0, 200));
  }

  return extractResponseContent(data, url, raw);
}

/**
 * Streaming single-segment translation with seamless fallback when an endpoint
 * (or local mock server) replies with standard non-SSE application/json.
 */
async function streamSingleText(text, settings, onDelta, signal) {
  if (!settings.apiKey) throw new Error('NO_API_KEY');
  const url = resolveEndpoint(settings);
  const anthropic = /\/messages$/.test(url);
  const system = buildStreamSystemPrompt(settings, text);
  const payload = buildPayload(settings, system, text, anthropic, true);
  const headers = buildHeaders(settings, anthropic);

  let res = await fetch(url, {
    method: 'POST',
    headers,
    signal,
    body: JSON.stringify(payload)
  });

  if (!res.ok && res.status === 400) {
    const errBody = await res.text();
    const retryPayload = JSON.parse(JSON.stringify(payload));
    if (/thinking|reasoning/i.test(errBody)) {
      delete retryPayload.thinking;
      delete retryPayload.reasoning;
    } else if (/temperature/i.test(errBody)) {
      delete retryPayload.temperature;
    } else if (/stream/i.test(errBody)) {
      retryPayload.stream = false;
    }
    res = await fetch(url, {
      method: 'POST',
      headers,
      signal,
      body: JSON.stringify(retryPayload)
    });
  }

  if (!res.ok) {
    const raw = await res.text();
    throw new Error(`HTTP ${res.status}: ${raw.slice(0, 300)}`);
  }

  const ctype = (res.headers.get('content-type') || '').toLowerCase();
  if (!ctype.includes('event-stream') || !res.body) {
    const raw = await res.text();
    const data = JSON.parse(raw);
    const content = extractResponseContent(data, url, raw);
    if (content.trim() === '[]') {
      const fallback = await translateItems([{ id: 'x1', text }], settings, signal);
      const out = fallback.x1 || '';
      onDelta(out, true);
      return out;
    }
    const parsed = parseBatch(content, ['x1', 's1']);
    const firstMapped = Object.values(parsed)[0];
    const finalOut = typeof firstMapped === 'string' && content.trim().startsWith('[') ? firstMapped : content;
    onDelta(finalOut, true);
    return finalOut;
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';

  while (true) {
    const { value, done } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) continue;
      const dataStr = trimmed.slice(5).trim();
      if (!dataStr || dataStr === '[DONE]') continue;
      try {
        const evt = JSON.parse(dataStr);
        let piece = '';
        if (anthropic) {
          if (evt.type === 'content_block_delta' && evt.delta?.text) piece = evt.delta.text;
        } else {
          const delta = evt.choices?.[0]?.delta;
          if (typeof delta?.content === 'string') piece = delta.content;
        }
        if (piece) {
          full += piece;
          onDelta(full, false);
        }
      } catch {
        /* ignore partial non-json event lines */
      }
    }
  }
  onDelta(full, true);
  return full;
}

/* ------------------------------- parsing ----------------------------- */

function stripFence(s) {
  return s.replace(/^\s*```(?:json|JSON)?\s*/i, '').replace(/```\s*$/i, '').trim();
}

function parseBatch(raw, ids) {
  const map = {};
  let s = stripFence(String(raw || ''));

  const pushObj = (o) => {
    if (!o || typeof o !== 'object') return;
    const id = String(o.id ?? o.i ?? o.key ?? '');
    const t = o.t ?? o.text ?? o.translation ?? o.translated ?? o.result;
    if (id && typeof t === 'string') map[id] = t;
  };

  let data = null;
  try {
    data = JSON.parse(s);
  } catch {
    const a = s.indexOf('[');
    const b = s.lastIndexOf(']');
    if (a >= 0 && b > a) {
      try {
        data = JSON.parse(s.slice(a, b + 1));
      } catch {
        data = null;
      }
    }
  }

  if (Array.isArray(data)) {
    data.forEach(pushObj);
  } else if (data && typeof data === 'object') {
    const list = data.items || data.segments || data.translations || data.results;
    if (Array.isArray(list)) list.forEach(pushObj);
    else {
      for (const [k, v] of Object.entries(data)) {
        if (typeof v === 'string' && ids.includes(k)) map[k] = v;
      }
    }
  }

  if (!Object.keys(map).length) {
    const re = /"id"\s*:\s*"([^"]+)"\s*,\s*"t"\s*:\s*"((?:[^"\\]|\\.)*)"/g;
    let m;
    while ((m = re.exec(s))) {
      let v = m[2];
      try {
        v = JSON.parse('"' + m[2] + '"');
      } catch {
        /* keep raw */
      }
      map[m[1]] = v;
    }
  }
  return map;
}

/* ------------------------------ translation -------------------------- */

async function translateItems(items, settings, signal) {
  if (!items.length) return {};
  const url = resolveEndpoint(settings);
  const anthropic = /\/messages$/.test(url);
  const system = buildSystemPrompt(settings);
  const user = buildUserPrompt(items);

  const raw = await postJson(url, buildHeaders(settings, anthropic), buildPayload(settings, system, user, anthropic), 0, false, signal);
  const ids = items.map((i) => i.id);
  return parseBatch(raw, ids);
}

// Protect {{k}} inline tokens in Azure Translator by wrapping them in notranslate spans when present.
function encodeAzureText(text) {
  if (!/\{\{\d+\}\}/.test(text)) return { text, hasTokens: false };
  const html = String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/\{\{(\d+)\}\}/g, '<span class="notranslate" data-i="$1"></span>');
  return { text: html, hasTokens: true };
}

function decodeAzureText(text, hasTokens) {
  if (!hasTokens) return text;
  return String(text)
    .replace(/<span\b[^>]*data-i="(\d+)"[^>]*><\/span>/gi, '{{$1}}')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

// Azure Translator v3 returns translations in the order of the input array.
async function fastTranslate(items, settings, signal) {
  if (!settings.azureKey) throw Error('请在在线快译设置中填写 Azure Translator 密钥。');
  const target = settings.targetCode;
  if (!target) throw Error('在线快译需要有效的目标语言，例如简体中文或 en。');
  const prepared = items.map((it) => encodeAzureText(it.text));
  const useHtml = prepared.some((p) => p.hasTokens);
  const url = new URL('https://api.cognitive.microsofttranslator.com/translate');
  url.searchParams.set('api-version', '3.0');
  url.searchParams.set('to', target === 'zh' ? 'zh-Hans' : target);
  if (useHtml) url.searchParams.set('textType', 'html');
  if (settings.sourceLang) url.searchParams.set('from', settings.sourceLang);
  const headers = { 'Content-Type': 'application/json', 'Ocp-Apim-Subscription-Key': settings.azureKey };
  if (settings.azureRegion) headers['Ocp-Apim-Subscription-Region'] = settings.azureRegion;
  const timeout = AbortSignal.timeout(30000);
  const response = await fetch(url, {
    method: 'POST',
    headers,
    redirect: 'error',
    credentials: 'omit',
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    body: JSON.stringify(
      items.map((item, idx) => ({
        Text: useHtml
          ? prepared[idx].hasTokens
            ? prepared[idx].text
            : encodeAzureText(item.text + ' ').text.trim()
          : item.text
      }))
    )
  });
  if (!response.ok) {
    const tips = {
      400: '请检查语言代码及 Azure 资源配置。',
      401: '请核对 Azure 密钥和区域。',
      403: '请检查权限、区域和资源额度。',
      429: '请求受限，请稍后重试或降低并发。'
    };
    throw Error('微软在线快译 HTTP ' + response.status + '。' + (tips[response.status] || '请稍后重试。'));
  }
  const rows = await response.json();
  if (!Array.isArray(rows) || rows.length !== items.length) throw Error('微软返回的译文数量不匹配。');
  return Object.fromEntries(
    items.map((item, i) => {
      const value = rows[i]?.translations?.[0]?.text;
      if (typeof value !== 'string' || !value.trim()) throw Error('微软返回了空译文。');
      return [item.id, decodeAzureText(value, useHtml)];
    })
  );
}

function makeBatches(items, maxChars) {
  const batches = [];
  let cur = [];
  let len = 0;
  for (const it of items) {
    const add = it.text.length;
    if (cur.length && (len + add > maxChars || cur.length >= 20)) {
      batches.push(cur);
      cur = [];
      len = 0;
    }
    cur.push(it);
    len += add;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

async function runPool(taskFns, limit) {
  let idx = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, taskFns.length)) }, async () => {
    while (idx < taskFns.length) {
      const i = idx++;
      try {
        await taskFns[i]();
      } catch {
        /* per-task failures are recorded by the task itself */
      }
    }
  });
  await Promise.all(workers);
}

async function translateBatchCore(items, settings, emit = () => {}, signal) {
  const map = {};
  const failed = [];
  if (!items.length) return { map, failed };

  let pending = items;

  if (settings.cacheEnabled) {
    const ids = items.map((it) => cacheId(it.text, settings));
    const hit = await cacheRead(ids);
    pending = [];
    items.forEach((it, i) => {
      const v = hit[ids[i]];
      if (typeof v === 'string') map[it.id] = v;
      else pending.push(it);
    });
  }

  if (Object.keys(map).length) emit({ ...map });
  if (!pending.length) return { map, failed };

  const fresh = {};
  const record = (it, text) => {
    map[it.id] = text;
    fresh[cacheId(it.text, settings)] = text;
  };

  const batches = makeBatches(pending, Number(settings.batchChars) || 2400);

  if (settings.engine === 'fast') {
    await runPool(
      batches.map((batch) => async () => {
        const translated = await fastTranslate(batch, settings, signal);
        for (const item of batch) record(item, translated[item.id]);
        emit(translated);
      }),
      Math.min(3, Number(settings.concurrency) || 3)
    );
    if (settings.cacheEnabled) await cacheWrite(fresh).catch(() => {});
    return { map, failed };
  }

  await runPool(
    batches.map((batch) => async () => {
      try {
        const got = await translateItems(batch, settings, signal);
        for (const it of batch) {
          if (typeof got[it.id] === 'string' && got[it.id].length) record(it, got[it.id]);
          else failed.push(it);
        }
        emit(Object.fromEntries(batch.filter((it) => map[it.id]).map((it) => [it.id, map[it.id]])));
      } catch {
        for (const it of batch) failed.push(it);
      }
    }),
    Number(settings.concurrency) || 3
  );

  if (failed.length && !signal?.aborted) {
    const retry = failed.splice(0, failed.length);
    await runPool(
      retry.map((it) => async () => {
        try {
          const got = await translateItems([it], settings, signal);
          if (typeof got[it.id] === 'string' && got[it.id].length) {
            record(it, got[it.id]);
            emit({ [it.id]: got[it.id] });
          } else failed.push(it);
        } catch {
          failed.push(it);
        }
      }),
      Math.min(2, Number(settings.concurrency) || 3)
    );
  }

  if (settings.cacheEnabled && Object.keys(fresh).length) {
    await cacheWrite(fresh).catch(() => {});
  }

  return { map, failed };
}

/* ------------------------------- messages ---------------------------- */

// A page owns its port. Closing it cancels queued and in-flight cloud work.
chrome.runtime?.onConnect?.addListener((port) => {
  if (port.name === 'aiwt-page') {
    const controller = new AbortController();
    port.onDisconnect.addListener(() => controller.abort());
    const send = (message) => {
      if (!controller.signal.aborted) port.postMessage(message);
    };
    const config = getSettings();
    port.onMessage.addListener(async ({ id, items, sourceLang, targetCode, engine }) => {
      try {
        const base = await config;
        const settings = { ...base, sourceLang, targetCode };
        if (settings.engine !== engine) throw Error('翻译方式已改变，请重新点击翻译。');
        if (settings.engine !== 'fast' && (settings.engine !== 'cloud' || !settings.apiKey)) {
          throw new Error('请在云端设置中填写你的 API Key，或切换为免费的内置离线翻译');
        }
        const result = await translateBatchCore(items, settings, (map) => send({ id, map }), controller.signal);
        send({ id, done: true, failed: result.failed.map((item) => item.id) });
      } catch (error) {
        send({ id, done: true, error: error.message });
      }
    });
    return;
  }

  if (port.name === 'aiwt-stream') {
    const controller = new AbortController();
    port.onDisconnect.addListener(() => controller.abort());
    const send = (message) => {
      if (!controller.signal.aborted) port.postMessage(message);
    };
    port.onMessage.addListener(async ({ id, text, targetLang }) => {
      try {
        const settings = await getSettings();
        if (targetLang) settings.targetLang = targetLang;
        if (!settings.apiKey) throw new Error('NO_API_KEY');
        const trimmed = String(text || '').slice(0, 6000);
        await streamSingleText(
          trimmed,
          settings,
          (partial, done) => send({ id, text: partial, done }),
          controller.signal
        );
      } catch (error) {
        send({ id, done: true, error: error.message || String(error) });
      }
    });
  }
});

chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' });

let creatingOfflineHost;
async function prepareOfflineHost() {
  if (await chrome.offscreen.hasDocument()) return;
  creatingOfflineHost ??= chrome.offscreen
    .createDocument({
      url: 'offline/host.html',
      reasons: ['WORKERS'],
      justification: '在本机运行随扩展安装的英译简中开源离线模型'
    })
    .finally(() => {
      creatingOfflineHost = undefined;
    });
  await creatingOfflineHost;
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'runBundledModel' || msg?.type === 'runBundledBatch') return;
  (async () => {
    try {
      switch (msg && msg.type) {
        case 'getSettings': {
          const full = await getSettings();
          const {
            apiKey,
            azureKey,
            azureRegion,
            baseUrl,
            glossary,
            customInstruction,
            ...settings
          } = full;
          if (settings.engine === 'bundled') {
            settings.targetLang = '简体中文';
            settings.sourceLang = '';
          }
          settings.hasKey = Boolean(apiKey);
          settings.hasFastKey = Boolean(azureKey);
          try {
            settings.cloudName = new URL(baseUrl).hostname;
          } catch {
            settings.cloudName = '自定义端点';
          }
          sendResponse({ settings });
          break;
        }

        case 'savePartialSettings': {
          const current = await getSettings();
          const allowed = ['mode', 'themeStyle', 'fabSide', 'fabTop', 'blocklist', 'showFab'];
          const patch = {};
          for (const k of allowed) {
            if (msg.patch && k in msg.patch) patch[k] = msg.patch[k];
          }
          const updated = Object.assign({}, current, patch);
          await chrome.storage.local.set({ settings: updated });
          sendResponse({ ok: true });
          break;
        }

        case 'localCache': {
          const settings = {
            engine: msg.bundled ? 'bundled-enzh-2.1' : 'local',
            sourceLang: msg.sourceLang,
            targetLang: msg.targetLang
          };
          const keys = msg.items.map((item) => cacheId(item.text, settings));
          if (msg.write) {
            await cacheWrite(Object.fromEntries(msg.items.map((item, i) => [keys[i], item.value])));
            sendResponse({ ok: true });
          } else {
            const hits = await cacheRead(keys);
            sendResponse({
              map: Object.fromEntries(
                msg.items.flatMap((item, i) => (typeof hits[keys[i]] === 'string' ? [[item.id, hits[keys[i]]]] : []))
              )
            });
          }
          break;
        }

        case 'cacheStats': {
          const store = await chrome.storage.local.get(CACHE_KEY);
          const count = Object.keys(store[CACHE_KEY] || {}).length;
          sendResponse({ count, max: CACHE_MAX });
          break;
        }

        case 'translateBatch': {
          const settings = await getSettings();
          if (!['cloud', 'fast'].includes(settings.engine)) throw Error('请先选择云端翻译。');
          if (settings.engine === 'fast') {
            Object.assign(settings, { sourceLang: msg.sourceLang, targetCode: msg.targetCode });
          } else if (!settings.apiKey) {
            throw new Error('NO_API_KEY');
          }
          const result = await translateBatchCore(msg.items || [], settings);
          sendResponse({
            map: result.map,
            failed: result.failed.map((f) => f.id),
            error: result.failed.length
              ? `Failed on ${result.failed.length} of ${(msg.items || []).length} segments.`
              : undefined
          });
          break;
        }

        case 'bundledText': {
          if (typeof msg.text !== 'string' || !msg.text || msg.text.length > 16000) {
            throw Error('请缩短单段文字后重试。');
          }
          await prepareOfflineHost();
          sendResponse(
            await chrome.runtime.sendMessage({
              type: 'runBundledModel',
              text: msg.text,
              html: Boolean(msg.html),
              priority: msg.priority || 'high'
            })
          );
          break;
        }

        case 'bundledBatch': {
          const items = Array.isArray(msg.items) ? msg.items : [];
          if (!items.length) {
            sendResponse({ texts: [] });
            break;
          }
          if (items.some((it) => typeof it?.text !== 'string' || it.text.length > 16000)) {
            throw Error('批量段落超出长度限制。');
          }
          await prepareOfflineHost();
          sendResponse(
            await chrome.runtime.sendMessage({
              type: 'runBundledBatch',
              items,
              priority: msg.priority || 'normal'
            })
          );
          break;
        }

        case 'fastOne': {
          const settings = await getSettings();
          if (!settings.azureKey) throw Error('请先填写 Azure Translator 密钥。');
          const item = { id: 'selected', text: String(msg.text || '').slice(0, 6000) };
          const result = await fastTranslate([item], {
            ...settings,
            sourceLang: msg.sourceLang,
            targetCode: msg.targetCode
          });
          sendResponse({ text: result.selected });
          break;
        }

        case 'translateOne': {
          const settings = await getSettings();
          if (msg.targetLang) settings.targetLang = msg.targetLang;
          if (!settings.apiKey) throw new Error('NO_API_KEY');
          const got = await translateItems([{ id: 'x1', text: String(msg.text || '').slice(0, 6000) }], settings);
          sendResponse({ text: got.x1 || '' });
          break;
        }

        case 'clearCache':
          await withCacheLock(() => chrome.storage.local.remove(CACHE_KEY));
          sendResponse({ ok: true });
          break;

        case 'openOptions':
          await chrome.runtime.openOptionsPage();
          sendResponse({ ok: true });
          break;

        case 'openStudio':
          await chrome.tabs.create({ url: chrome.runtime.getURL('docs/studio.html') });
          sendResponse({ ok: true });
          break;

        default:
          sendResponse({ error: 'Unknown message type' });
      }
    } catch (err) {
      sendResponse({ error: err && err.message ? err.message : String(err) });
    }
  })();
  return true;
});

/* ---------------------------- menus & keys --------------------------- */

function buildMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'aiwt-selection',
      title: chrome.i18n?.getMessage('menuSelection') || '翻译选中内容',
      contexts: ['selection']
    });
    chrome.contextMenus.create({
      id: 'aiwt-refine',
      title: chrome.i18n?.getMessage('menuRefine') || '用云端 AI 原地精译此段',
      contexts: ['all']
    });
    chrome.contextMenus.create({
      id: 'aiwt-page',
      title: chrome.i18n?.getMessage('menuPage') || '整页双语翻译',
      contexts: ['page']
    });
    chrome.contextMenus.create({
      id: 'aiwt-export-md',
      title: chrome.i18n?.getMessage('menuExportMd') || '导出当前页为双语 Markdown',
      contexts: ['page']
    });
    chrome.contextMenus.create({
      id: 'aiwt-restore',
      title: chrome.i18n?.getMessage('menuRestore') || '还原原文',
      contexts: ['page']
    });
  });
}

chrome.storage.onChanged?.addListener((changes, area) => {
  if (area !== 'local' || !changes.settings) return;
  chrome.tabs.query({}).then((tabs) =>
    Promise.all(
      tabs
        .filter((tab) => tab.id != null)
        .map((tab) => chrome.tabs.sendMessage(tab.id, { type: 'settingsChanged' }).catch(() => {}))
    )
  );
});

chrome.runtime.onInstalled.addListener(async (details) => {
  const { settings } = await chrome.storage.local.get('settings');
  if (!settings) await chrome.storage.local.set({ settings: DEFAULTS });
  await getSettings().catch(() => {});
  buildMenus();
  if (details?.reason === 'install') {
    await chrome.tabs.create({ url: chrome.runtime.getURL('docs/start.html') });
  }
});

chrome.runtime.onStartup?.addListener(() => {
  getSettings().catch(() => {});
  buildMenus();
});

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
  if (!tab || tab.id == null) return;
  const send = (payload) => chrome.tabs.sendMessage(tab.id, payload).catch(() => {});

  if (info.menuItemId === 'aiwt-selection' && info.selectionText) {
    send({ type: 'translateSelection', text: info.selectionText.slice(0, 4000) });
  } else if (info.menuItemId === 'aiwt-refine') {
    send({ type: 'refineParagraph' });
  } else if (info.menuItemId === 'aiwt-page') {
    send({ type: 'toggle', force: 'on' });
  } else if (info.menuItemId === 'aiwt-export-md') {
    send({ type: 'exportPage', format: 'md' });
  } else if (info.menuItemId === 'aiwt-restore') {
    send({ type: 'restore' });
  }
});

chrome.commands.onCommand.addListener(async (cmd) => {
  if (cmd !== 'toggle-translate') return;
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab && tab.id != null) chrome.tabs.sendMessage(tab.id, { type: 'toggle' }).catch(() => {});
});
