'use strict';

const DEFAULTS = {
  engine: 'bundled',
  azureKey: '',
  azureRegion: '',
  sourceLang: '',
  provider: 'openai',
  baseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-flash',
  targetLang: '简体中文',
  mode: 'bilingual',
  themeStyle: 'classic',
  concurrency: 5,
  batchChars: 2400,
  maxSegChars: 1200,
  temperature: 0,
  glossary: '',
  customInstruction: '',
  insertPosition: 'auto',
  showFab: true,
  fabSide: 'right',
  fabTop: -1,
  cacheEnabled: true,
  skipSameLang: true,
  skipNavChrome: true,
  dictMode: true,
  blocklist: '',
  autoDynamic: false,
  disableThinking: true
};

const PRESETS = [
  { name: 'DeepSeek', provider: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-flash' },
  { name: 'DeepSeek Chat', provider: 'openai', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  { name: '硅基流动', provider: 'openai', baseUrl: 'https://api.siliconflow.cn/v1', model: 'deepseek-ai/DeepSeek-V3' },
  { name: 'OpenRouter', provider: 'openai', baseUrl: 'https://openrouter.ai/api/v1', model: 'deepseek/deepseek-chat' },
  { name: 'OpenAI', provider: 'openai', baseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  { name: 'Anthropic', provider: 'anthropic', baseUrl: 'https://api.anthropic.com', model: 'claude-3-5-haiku-latest' },
  { name: 'Kimi', provider: 'openai', baseUrl: 'https://api.moonshot.cn/v1', model: 'moonshot-v1-8k' },
  { name: '智谱 GLM', provider: 'openai', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4-flash' },
  { name: '火山方舟', provider: 'openai', baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', model: 'ep-xxxxxxxx' },
  { name: 'Ollama 本地', provider: 'openai', baseUrl: 'http://localhost:11434/v1', model: 'qwen2.5:7b' }
];

const TEXT_FIELDS = [
  'azureKey', 'azureRegion', 'sourceLang', 'baseUrl', 'apiKey',
  'model', 'targetLang', 'glossary', 'customInstruction', 'blocklist'
];
const NUM_FIELDS = ['concurrency', 'batchChars', 'maxSegChars', 'temperature'];
const BOOL_FIELDS = ['cacheEnabled', 'skipSameLang', 'skipNavChrome', 'dictMode', 'showFab', 'autoDynamic', 'disableThinking'];
const SELECT_FIELDS = ['engine', 'provider', 'mode', 'themeStyle', 'insertPosition'];

const $ = (id) => document.getElementById(id);

let saveTimer = null;
let hintTimer = null;
let fabLayoutState = { fabSide: 'right', fabTop: -1 };
let currentTabHost = '';
let currentTabId = null;

async function loadSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  const merged = Object.assign({}, DEFAULTS, settings || {});
  if (settings?.apiKey && !settings.engine) merged.engine = 'cloud';
  fabLayoutState = {
    fabSide: merged.fabSide || 'right',
    fabTop: typeof merged.fabTop === 'number' ? merged.fabTop : -1
  };
  return merged;
}

function collect() {
  const s = {};
  for (const k of TEXT_FIELDS) s[k] = $(k).value.trim();
  for (const k of NUM_FIELDS) {
    const v = Number($(k).value);
    s[k] = Number.isFinite(v) ? v : DEFAULTS[k];
  }
  for (const k of BOOL_FIELDS) s[k] = $(k).checked;
  for (const k of SELECT_FIELDS) s[k] = $(k).value;
  return Object.assign({}, DEFAULTS, fabLayoutState, s);
}

function fill(s) {
  for (const k of TEXT_FIELDS) $(k).value = s[k] == null ? '' : String(s[k]);
  for (const k of NUM_FIELDS) $(k).value = s[k] == null ? DEFAULTS[k] : s[k];
  for (const k of BOOL_FIELDS) $(k).checked = s[k] == null ? DEFAULTS[k] : !!s[k];
  for (const k of SELECT_FIELDS) $(k).value = s[k] || DEFAULTS[k];
  paintStatus();
}

function isHostBlocked(hostname, blocklistStr) {
  if (!hostname) return false;
  return String(blocklistStr || '')
    .split(/[\n,]/)
    .map((s) => s.trim())
    .some((d) => d && (hostname === d || hostname.endsWith('.' + d)));
}

function refreshMutedSiteBanner() {
  const banner = $('siteMutedBanner');
  if (!banner) return;
  const fabOff = !$('showFab').checked;
  const siteBlocked = isHostBlocked(currentTabHost, $('blocklist').value);
  if (!fabOff && !siteBlocked) {
    banner.hidden = true;
    return;
  }
  banner.hidden = false;
  $('siteMutedText').textContent = siteBlocked
    ? `🙈 已在 ${currentTabHost} 隐藏悬浮球`
    : '🙈 页面悬浮球开关当前为关闭状态';
}

function paintStatus() {
  const engine = $('engine').value;
  $('fastConfig').hidden = engine !== 'fast';
  $('sourceField').hidden = engine === 'bundled';
  $('targetField').hidden = engine === 'bundled';
  $('bundledConfig').hidden = engine !== 'bundled';
  $('localConfig').hidden = engine !== 'local';

  const ok =
    engine === 'fast'
      ? Boolean($('azureKey').value.trim())
      : ['local', 'bundled'].includes(engine) ||
        Boolean($('apiKey').value.trim() && $('baseUrl').value.trim() && $('model').value.trim());
  $('statusDot').classList.toggle('ok', ok);
  refreshMutedSiteBanner();
}

function flash(text, cls) {
  const el = $('savedHint');
  el.textContent = text;
  el.className = 'hint' + (cls ? ' ' + cls : '');
  clearTimeout(hintTimer);
  hintTimer = setTimeout(() => {
    el.textContent = '自动保存';
    el.className = 'hint';
  }, 2200);
}

async function notifyTab() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab && tab.id != null) {
      await chrome.tabs.sendMessage(tab.id, { type: 'settingsChanged' }).catch(() => {});
    }
  } catch {
    /* no active tab */
  }
}

async function save(now) {
  const settings = collect();
  await chrome.storage.local.set({ settings });
  paintStatus();
  if (now) {
    flash('已保存', 'ok');
    notifyTab();
    return settings;
  }
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    flash('已保存', 'ok');
    notifyTab();
  }, 320);
  return settings;
}

/* ------------------------------- presets ------------------------------ */

function renderPresets() {
  const box = $('presets');
  box.innerHTML = '';
  for (const p of PRESETS) {
    const b = document.createElement('button');
    b.className = 'chip';
    b.textContent = p.name;
    b.addEventListener('click', async () => {
      if ($('baseUrl').value !== p.baseUrl) $('apiKey').value = '';
      $('provider').value = p.provider;
      $('baseUrl').value = p.baseUrl;
      $('model').value = p.model;
      await save(true);
      $('apiKey').focus();
      flash('已填入预设 · 请粘贴 Key', 'ok');
    });
    box.appendChild(b);
  }
}

/* -------------------------------- tabs -------------------------------- */

function switchTab(name) {
  document.querySelectorAll('.tab').forEach((x) => x.classList.toggle('active', x.dataset.tab === name));
  document.querySelectorAll('.pane').forEach((x) => x.classList.toggle('active', x.dataset.pane === name));
}

function initTabs() {
  document.querySelectorAll('.tab').forEach((t) => {
    t.addEventListener('click', () => {
      switchTab(t.dataset.tab);
      if (t.dataset.tab === 'adv') refreshCacheStats();
    });
  });
}

/* ------------------- Pin Tip, Muted Site & PDF Bridge ----------------- */

async function initPinAndSiteRecovery() {
  try {
    const store = await chrome.storage.local.get('aiwt_pin_tip_dismissed');
    if (!store.aiwt_pin_tip_dismissed && window.innerWidth <= 420) {
      $('pinBanner').hidden = false;
    }
    $('closePinTip')?.addEventListener('click', async () => {
      $('pinBanner').hidden = true;
      await chrome.storage.local.set({ aiwt_pin_tip_dismissed: true });
    });

    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (tab?.id != null) {
      currentTabId = tab.id;
      try {
        const u = new URL(tab.url || '');
        if (/^https?:$/i.test(u.protocol)) currentTabHost = u.hostname;
      } catch {
        /* ignore */
      }
    }
    refreshMutedSiteBanner();

    $('restoreSiteFabBtn')?.addEventListener('click', async () => {
      $('showFab').checked = true;
      if (currentTabHost) {
        const cleaned = String($('blocklist').value || '')
          .split(/[\n,]/)
          .map((s) => s.trim())
          .filter((d) => d && !(currentTabHost === d || currentTabHost.endsWith('.' + d)));
        $('blocklist').value = cleaned.join('\n');
      }
      await save(true);
      refreshMutedSiteBanner();
      if (currentTabId != null) {
        chrome.tabs.sendMessage(currentTabId, { type: 'unsnoozeFab' }).catch(() => {});
      }
      flash('✔ 已恢复显示悬浮球', 'ok');
    });
  } catch {
    /* ignore */
  }
}

async function checkActiveTabPdf() {
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const url = tab?.url || '';
    if (!url) return;

    const arxivMatch =
      /arxiv\.org\/(?:pdf|abs)\/([0-9]{4}\.[0-9]{4,5}(?:v\d+)?|[a-z-]+\/[0-9]{7}(?:v\d+)?)/i.exec(url);
    const isPdf = /\.pdf(?:$|[?#])/i.test(url) || /^chrome-extension:\/\/.*\/pdf/i.test(url) || Boolean(arxivMatch);
    if (!isPdf) return;

    const banner = $('pdfBanner');
    banner.hidden = false;
    if (arxivMatch) {
      const id = arxivMatch[1].replace(/\.pdf$/i, '');
      $('pdfBannerText').textContent = `检测到 ArXiv 论文 (${id}) · 推荐切换 HTML 版保留公式图表直接双语阅读`;
      const bridgeBtn = $('arxivBridgeBtn');
      bridgeBtn.hidden = false;
      bridgeBtn.onclick = () => {
        chrome.tabs.update(tab.id, { url: `https://arxiv.org/html/${id}` });
        window.close();
      };
    } else {
      $('pdfBannerText').textContent = '浏览器内置 PDF 查看器限制脚本注入，可在双语工作台中粘贴或导入阅读';
    }
    $('pdfStudioBtn').onclick = () => {
      chrome.tabs.create({ url: chrome.runtime.getURL('docs/studio.html?url=' + encodeURIComponent(url)) });
      window.close();
    };
  } catch {
    /* ignore */
  }
}

async function refreshCacheStats() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'cacheStats' });
    if (res && typeof res.count === 'number') {
      $('cacheOut').className = 'hint';
      $('cacheOut').textContent = `已缓存 ${res.count} 段`;
    }
  } catch {
    /* ignore */
  }
}

/* ------------------------------- actions ------------------------------ */

function initActions() {
  $('checkPack').addEventListener('click', async () => {
    const from = AiwtReader.language($('sourceLang').value || 'en');
    const to = AiwtReader.language($('targetLang').value);
    const label = (from || '?') + ' → ' + (to || '?') + '：';
    try {
      if (!from || !to) throw Error('请检查原文和目标语言。');
      const status = await globalThis.Translator?.availability({ sourceLanguage: from, targetLanguage: to });
      const labels = {
        available: '当前环境已就绪。',
        downloadable: '浏览器报告可下载。请在网页上点击「译」启动或重试。',
        downloading: '浏览器正在下载。',
        unavailable: '当前环境或语言组合不可用。'
      };
      $('packOut').textContent = label + (labels[status] || '此浏览器环境未提供本机翻译接口。');
    } catch (e) {
      $('packOut').textContent = label + e.message;
    }
  });

  $('fastTest').addEventListener('click', async () => {
    const button = $('fastTest');
    button.disabled = true;
    $('fastOut').textContent = '正在翻译示例句…';
    try {
      await save(true);
      const result = await chrome.runtime.sendMessage({
        type: 'fastOne',
        text: 'Welcome to bilingual reading.',
        sourceLang: 'en',
        targetCode: AiwtReader.language($('targetLang').value)
      });
      $('fastOut').textContent = result.error || result.text;
    } catch (e) {
      $('fastOut').textContent = e.message;
    } finally {
      button.disabled = false;
    }
  });

  $('fetchModelsBtn').addEventListener('click', async () => {
    const out = $('testOut');
    const base = $('baseUrl').value.trim().replace(/\/+$/, '');
    const key = $('apiKey').value.trim();
    if (!base) {
      out.className = 'hint err';
      out.textContent = '请先填写 Base URL';
      return;
    }
    out.className = 'hint';
    out.textContent = '正在拉取模型列表…';
    try {
      const modelsUrl = /\/v\d+$/.test(base) ? `${base}/models` : `${base}/v1/models`;
      const headers = key ? { Authorization: `Bearer ${key}` } : {};
      const res = await fetch(modelsUrl, { headers });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      const ids = (data.data || data.models || []).map((m) => m.id || m.name).filter(Boolean);
      if (!ids.length) throw new Error('接口未返回模型清单');
      const dl = $('fetchedModels');
      dl.innerHTML = ids.slice(0, 60).map((id) => `<option value="${id.replace(/"/g, '')}">`).join('');
      if (!$('model').value.trim()) $('model').value = ids[0];
      await save(true);
      out.className = 'hint ok';
      out.textContent = `✔ 已拉取 ${ids.length} 个模型，可在输入框下拉选择`;
    } catch (err) {
      out.className = 'hint err';
      out.textContent = '拉取失败（可直接手动输入模型名）：' + err.message;
    }
  });

  $('testBtn').addEventListener('click', async () => {
    const out = $('testOut');
    out.className = 'hint';
    out.textContent = '测试中…';
    await save(true);
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'translateOne',
        text: 'Hello, world. This is a connection test.'
      });
      if (!res) {
        out.className = 'hint err';
        out.textContent = '后台无响应';
        return;
      }
      if (res.error) {
        out.className = 'hint err';
        out.textContent = res.error === 'NO_API_KEY' ? '请先填 API Key' : String(res.error).slice(0, 120);
        return;
      }
      out.className = 'hint ok';
      out.textContent = '✔ ' + String(res.text || '').slice(0, 60);
    } catch (err) {
      out.className = 'hint err';
      out.textContent = String(err.message || err).slice(0, 120);
    }
  });

  $('runBtn').addEventListener('click', async () => {
    await save(true);
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || tab.id == null) return;
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'toggle', force: 'on' });
      window.close();
    } catch {
      flash('当前页面不支持脚本注入，请使用文档工作台', 'err');
    }
  });

  $('restoreBtn').addEventListener('click', async () => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || tab.id == null) return;
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'restore' });
      window.close();
    } catch {
      flash('当前页面不支持扩展脚本', 'err');
    }
  });

  const triggerTabExport = async (format) => {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab || tab.id == null) return;
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'exportPage', format });
      window.close();
    } catch {
      flash('请刷新网页或使用「文档工作台」导出', 'err');
    }
  };
  $('popExportMd').addEventListener('click', () => triggerTabExport('md'));
  $('popExportHtml').addEventListener('click', () => triggerTabExport('html'));
  $('popExportPdf').addEventListener('click', () => triggerTabExport('pdf'));
  $('openStudioBtn').addEventListener('click', () => {
    chrome.tabs.create({ url: chrome.runtime.getURL('docs/studio.html') });
    window.close();
  });

  $('clearCacheBtn').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'clearCache' });
    $('cacheOut').className = 'hint ok';
    $('cacheOut').textContent = '已清空 (0 段)';
    setTimeout(() => refreshCacheStats(), 1800);
  });

  $('resetBtn').addEventListener('click', async () => {
    await chrome.storage.local.set({ settings: DEFAULTS });
    fill(DEFAULTS);
    flash('已恢复默认设置', 'ok');
    notifyTab();
  });
}

/* -------------------------------- boot -------------------------------- */

(async () => {
  initTabs();
  renderPresets();
  initActions();

  const s = await loadSettings();
  fill(s);
  refreshCacheStats();
  checkActiveTabPdf();
  initPinAndSiteRecovery();

  const origin = (value) => {
    try {
      return new URL(value).origin;
    } catch {
      return '';
    }
  };
  let previousOrigin = origin(s.baseUrl);
  $('baseUrl').addEventListener('focus', () => {
    previousOrigin = origin($('baseUrl').value);
  });
  $('baseUrl').addEventListener('input', () => {
    const currentOrigin = origin($('baseUrl').value);
    if (currentOrigin !== previousOrigin) $('apiKey').value = '';
    previousOrigin = currentOrigin;
  });

  document.querySelectorAll('input, select, textarea').forEach((el) => {
    el.addEventListener('input', () => save(false));
    el.addEventListener('change', () => save(false));
  });

  paintStatus();
})();
