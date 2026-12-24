'use strict';

// Shared WebAssembly worker across tabs with priority scheduling (selection preempts page batches)
// and automatic idle memory release.
const pair = { from: 'en', to: 'zh' };
let worker;
let ready;
let sequence = 0;
let idle;
let draining = false;
const pending = new Map();
const highQueue = [];
const normalQueue = [];

function release(reason) {
  worker?.terminate();
  worker = ready = undefined;
  for (const request of pending.values()) {
    clearTimeout(request.timer);
    request.reject(reason || Error('离线翻译引擎已重置'));
  }
  pending.clear();
  while (highQueue.length) highQueue.shift().reject(reason || Error('离线翻译任务已取消'));
  while (normalQueue.length) normalQueue.shift().reject(reason || Error('离线翻译任务已取消'));
}

function call(name, ...args) {
  const id = ++sequence;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => release(Error('离线翻译等待超时，请重新点击翻译。')), 90000);
    pending.set(id, { resolve, reject, timer });
    worker.postMessage({ id, name, args });
  });
}

async function load() {
  worker = new Worker('translator-worker.js');
  worker.onmessage = ({ data: { id, result, error } }) => {
    const request = pending.get(id);
    if (!request) return;
    clearTimeout(request.timer);
    pending.delete(id);
    if (error) request.reject(Error(error.message));
    else request.resolve(result);
  };
  worker.onerror = (event) => release(Error(event.message || '离线翻译引擎启动失败'));
  // Enable Bergamot's internal translation cache (2^14 slots) for repeated phrases/headings.
  await call('initialize', { cacheSize: 16384 });
  const files = [
    'model.enzh.intgemm.alphas.bin',
    'lex.50.50.enzh.s2t.bin',
    'srcvocab.enzh.spm',
    'trgvocab.enzh.spm'
  ];
  const [model, shortlist, ...vocabs] = await Promise.all(
    files.map(async (name) => {
      const response = await fetch('model/' + name);
      if (!response.ok) throw Error('安装包缺少模型文件，请重新解压安装。');
      return response.arrayBuffer();
    })
  );
  await call('loadTranslationModel', pair, { model, shortlist, vocabs });
}

async function ensureReady() {
  ready ??= load().catch((error) => {
    release(error);
    throw error;
  });
  return ready;
}

async function drainQueue() {
  if (draining) return;
  draining = true;
  clearTimeout(idle);
  try {
    while (highQueue.length || normalQueue.length) {
      const task = highQueue.length ? highQueue.shift() : normalQueue.shift();
      try {
        await ensureReady();
        const texts = task.items.map((it) => ({
          text: String(it.text || ''),
          html: Boolean(it.html),
          qualityScores: false
        }));
        const rows = await call('translate', { models: [pair], texts });
        if (!Array.isArray(rows) || rows.length !== texts.length) {
          throw Error('离线模型返回数量不匹配。');
        }
        task.resolve(rows.map((r) => r?.target?.text ?? ''));
      } catch (err) {
        task.reject(err);
      }
    }
  } finally {
    draining = false;
    if (!highQueue.length && !normalQueue.length) {
      idle = setTimeout(() => release(), 120000);
    }
  }
}

function enqueueBatch(items, priority = 'normal') {
  return new Promise((resolve, reject) => {
    const queue = priority === 'high' ? highQueue : normalQueue;
    queue.push({ items, resolve, reject });
    drainQueue();
  });
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (sender.id !== chrome.runtime.id || sender.tab) return;

  if (message?.type === 'runBundledModel') {
    enqueueBatch(
      [{ text: message.text, html: Boolean(message.html) }],
      message.priority || 'high'
    )
      .then(([text]) => {
        if (!text) throw Error('离线模型未返回译文。');
        reply({ text });
      })
      .catch((error) => reply({ error: error.message || String(error) }));
    return true;
  }

  if (message?.type === 'runBundledBatch') {
    const items = Array.isArray(message.items) ? message.items : [];
    if (!items.length) {
      reply({ texts: [] });
      return;
    }
    enqueueBatch(items, message.priority || 'normal')
      .then((texts) => reply({ texts }))
      .catch((error) => reply({ error: error.message || String(error) }));
    return true;
  }
});
