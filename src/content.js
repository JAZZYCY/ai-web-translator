'use strict';

/* ------------------------------------------------------------------ *
 * AI Web Translator — content script (Open Source v2.0)
 * Anti-breakage DOM walker, academic math & link preservation,
 * dynamic char-budget batching, draggable FAB quick-dock, in-place
 * paragraph AI refinement, streaming selection card & bilingual export.
 * ------------------------------------------------------------------ */

(() => {
  if (window.__AIWT__) return;
  window.__AIWT__ = true;

  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'LINK', 'META', 'HEAD', 'TEMPLATE',
    'CODE', 'PRE', 'KBD', 'SAMP', 'VAR', 'TEXTAREA', 'INPUT', 'SELECT',
    'OPTION', 'OPTGROUP', 'BUTTON', 'SVG', 'MATH', 'CANVAS', 'IFRAME',
    'VIDEO', 'AUDIO', 'OBJECT', 'EMBED', 'MAP', 'AREA', 'TRACK', 'SOURCE'
  ]);

  const BLOCK_TAGS = new Set([
    'P', 'DIV', 'ARTICLE', 'SECTION', 'ASIDE', 'HEADER', 'FOOTER', 'MAIN',
    'NAV', 'UL', 'OL', 'DL', 'DT', 'DD', 'TABLE', 'THEAD', 'TBODY', 'TFOOT',
    'TR', 'TD', 'TH', 'CAPTION', 'BLOCKQUOTE', 'FIGURE', 'FIGCAPTION',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'ADDRESS', 'FORM', 'FIELDSET',
    'LEGEND', 'DETAILS', 'SUMMARY', 'DIALOG', 'CENTER'
  ]);

  // Blocks where inserting a sibling breaks table/list semantics or visual quote boxes.
  const INSIDE_TAGS = new Set([
    'TD', 'TH', 'LI', 'DT', 'DD', 'CAPTION', 'SUMMARY', 'LEGEND', 'BLOCKQUOTE', 'FIGCAPTION'
  ]);

  const DISPLAY_MATH_SELECTOR = [
    '.katex-display',
    '.MathJax_Display',
    'mjx-container[display="true"]',
    '.ltx_equation',
    '.ltx_equationgroup',
    '.math-display',
    'div.math'
  ].join(',');

  const CHROME_SKIP_SELECTOR = [
    'nav',
    'footer',
    '[role="navigation"]',
    '[role="menubar"]',
    '[role="toolbar"]',
    '[role="contentinfo"]',
    '.breadcrumb',
    '.breadcrumbs',
    '.pagination',
    '[aria-label*="breadcrumb" i]',
    '[id*="cookie" i][class*="banner" i]',
    '[class*="cookie-banner" i]'
  ].join(',');

  const THEMES = ['classic', 'quote', 'underline', 'learning'];
  const THEME_LABELS = {
    classic: '经典柔和',
    quote: '学术左线',
    underline: '虚线批注',
    learning: '学习模糊'
  };

  const state = {
    settings: null,
    units: [],
    boxToUnit: new WeakMap(),
    result: new Map(),
    failed: new Set(),
    total: 0,
    settled: 0,
    running: false,
    active: false,
    ui: null,
    observer: null,
    dynTimer: null
  };

  /* ----------------------------- utilities ---------------------------- */

  const normWs = (t) => String(t).replace(/[\s\u00a0]+/g, ' ').trim();
  const hasLetter = (t) => /\p{L}/u.test(t);

  function looksLikeTarget(text, target) {
    if (!/^(简体中文|繁体中文|繁體中文|中文|zh|zh-CN|zh-TW|zh-Hans|zh-Hant|Chinese|chinese)$/i.test(String(target || ''))) {
      return false;
    }
    const cjk = (text.match(/[\u4e00-\u9fff]/g) || []).length;
    const latin = (text.match(/[A-Za-z]/g) || []).length;
    return cjk > 0 && cjk >= latin * 2;
  }

  function isNoiseText(cleanWithoutTokens) {
    if (cleanWithoutTokens.length < 2 || !hasLetter(cleanWithoutTokens)) return true;
    // Skip standalone URLs, emails, or pure semantic version tags like v1.3.1
    if (/^(https?:\/\/\S+|mailto:\S+|v?\d+(?:\.\d+){1,3}(?:-[\w.]+)?)$/i.test(cleanWithoutTokens)) return true;
    return false;
  }

  // Never slice inside a {{12}} placeholder token when splitting long paragraphs.
  function safeSlicePoint(str, max) {
    if (str.length <= max) return str.length;
    const windowStart = Math.max(0, max - 10);
    const windowEnd = Math.min(str.length, max + 10);
    const snippet = str.slice(windowStart, windowEnd);
    const re = /\{\{\d+\}\}/g;
    let m;
    while ((m = re.exec(snippet))) {
      const absStart = windowStart + m.index;
      const absEnd = absStart + m[0].length;
      if (absStart < max && absEnd > max) {
        return absStart > 0 ? absStart : absEnd;
      }
    }
    return max;
  }

  function splitLong(text, max) {
    if (text.length <= max) return [text];
    let pieces;
    try {
      const seg = new Intl.Segmenter(undefined, { granularity: 'sentence' });
      pieces = Array.from(seg.segment(text), (s) => s.segment);
    } catch {
      pieces = text.split(/(?<=[.!?。！？；;])\s+/);
    }
    const out = [];
    let buf = '';
    for (const p of pieces) {
      if (buf && buf.length + p.length > max) {
        out.push(buf);
        buf = '';
      }
      buf += p;
      while (buf.length > max) {
        const cut = safeSlicePoint(buf, max);
        out.push(buf.slice(0, cut));
        buf = buf.slice(cut);
      }
    }
    if (buf.trim()) out.push(buf);
    return out.length ? out : [text];
  }

  const CJK_END_RE = /[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]$/;
  const CJK_START_RE = /^[\u3000-\u303f\u4e00-\u9fff\uff00-\uffef]/;

  function joinTranslatedParts(parts) {
    let out = '';
    for (const raw of parts) {
      const s = String(raw ?? '');
      if (!s) continue;
      if (!out) {
        out = s;
        continue;
      }
      if (CJK_END_RE.test(out) || CJK_START_RE.test(s) || /\s$/.test(out) || /^\s/.test(s)) {
        out += s;
      } else {
        out += ' ' + s;
      }
    }
    return out;
  }

  function isHidden(el) {
    const cs = getComputedStyle(el);
    return cs.display === 'none' || cs.visibility === 'hidden';
  }

  const reader = globalThis.AiwtReader;
  const engineLabel = {
    bundled: '离线翻译',
    local: '浏览器本机翻译',
    fast: '微软在线快译',
    cloud: '云端 AI 翻译'
  };
  let activeJob;
  let contextElement;
  let sequence = 0;

  function directText(el) {
    let out = '';
    for (const n of el.childNodes) {
      if (n.nodeType === 3) out += n.nodeValue;
    }
    return normWs(out);
  }

  function shouldSkipChrome(el, settings) {
    if (!settings || settings.skipNavChrome === false) return false;
    if (el.hasAttribute('data-aiwt-include')) return false;
    if (el.matches(CHROME_SKIP_SELECTOR)) {
      // Do not skip a footer that sits inside an <article> (e.g. paper footnotes/citations).
      if (el.tagName === 'FOOTER' && el.closest('article')) return false;
      return true;
    }
    return false;
  }

  /* ---------------------------- DOM walking --------------------------- */

  function buildUnits(settings) {
    const units = [];

    const push = (el, text, pos, tokens = []) => {
      const clean = normWs(text);
      const stripped = clean.replace(/\{\{\d+\}\}/g, '').trim();
      if (isNoiseText(stripped)) return;
      if (
        settings.skipSameLang &&
        looksLikeTarget(stripped, settings.targetLang) &&
        !/^(ja|ko)(-|$)/i.test(settings.sourceLang || el.closest('[lang]')?.lang || '')
      ) {
        return;
      }
      const maxLen = Math.max(200, Math.min(6000, Number(settings.maxSegChars) || 1200));
      const parts = splitLong(clean, maxLen)
        .map((p) => ({ id: 's' + ++sequence, text: p }))
        .filter((p) => p.text.trim().length);
      if (!parts.length) return;
      units.push({ el, tokens, text: clean, parts, pos, done: false, failed: false, refined: false });
    };

    const visit = (el) => {
      const tag = el.tagName;
      if (SKIP_TAGS.has(tag)) return false;
      if (
        el.matches(
          '[data-aiwt-skip],[hidden],[contenteditable]:not([contenteditable=false]),[data-aiwt-ui]'
        )
      ) {
        return false;
      }
      if (el.matches(DISPLAY_MATH_SELECTOR)) return false;
      if (shouldSkipChrome(el, settings)) return false;
      if (el.hasAttribute('data-aiwt-done')) return true;
      if (el.classList && el.classList.contains('aiwt-block')) return false;

      let hasBlock = false;
      for (const c of el.children) {
        if (visit(c)) hasBlock = true;
      }

      const isBlock = BLOCK_TAGS.has(tag);

      if (isBlock && !hasBlock) {
        if (!isHidden(el) && el.getClientRects().length) {
          const { text, tokens } = reader.capture(el, SKIP_TAGS);
          push(el, text, 'after', tokens);
        }
        return true;
      }
      if (isBlock && !el.hasAttribute('data-aiwt-done')) {
        const own = directText(el);
        if (own) push(el, own, 'prepend');
        return true;
      }
      return hasBlock;
    };

    if (!document.body) return units;
    for (const c of document.body.children) visit(c);

    if (
      !units.length &&
      !document.body.querySelector('[data-aiwt-done]') &&
      !Array.from(document.body.children).some((el) => BLOCK_TAGS.has(el.tagName))
    ) {
      const { text, tokens } = reader.capture(document.body, SKIP_TAGS);
      push(document.body, text, 'prepend', tokens);
    }
    return units;
  }

  /* ------------------------------ injecting --------------------------- */

  function isTransparentColor(c) {
    return !c || c === 'transparent' || c === 'rgba(0, 0, 0, 0)';
  }

  function needsInsideInjection(el) {
    const parent = el.parentElement;
    if (parent) {
      const pDisp = getComputedStyle(parent).display || '';
      if (/^(flex|inline-flex|grid|inline-grid|table|table-row|ruby)$/i.test(pDisp)) {
        return true;
      }
    }
    const cs = getComputedStyle(el);
    if (parseFloat(cs.borderBottomWidth) > 0 || parseFloat(cs.borderTopWidth) > 0) return true;
    if (!isTransparentColor(cs.backgroundColor) && (parseFloat(cs.paddingTop) > 2 || parseFloat(cs.paddingLeft) > 2)) {
      return true;
    }
    return false;
  }

  function syncSiblingTypography(el, box) {
    const parent = el.parentElement;
    if (!parent) return;
    const cs = getComputedStyle(el);
    const pcs = getComputedStyle(parent);
    if (cs.fontSize && cs.fontSize !== pcs.fontSize) box.style.fontSize = cs.fontSize;
    if (cs.color && cs.color !== pcs.color) box.style.color = cs.color;
    if (cs.fontFamily && cs.fontFamily !== pcs.fontFamily) box.style.fontFamily = cs.fontFamily;
  }

  function makeBlock(text) {
    const box = document.createElement('span');
    box.className = 'aiwt-block';
    box.setAttribute('data-aiwt', '1');
    box.setAttribute('data-aiwt-theme', state.settings?.themeStyle || 'classic');
    box.setAttribute('dir', 'auto');
    box.textContent = text;
    return box;
  }

  function applyVisibilityMode(unit, pos) {
    const el = unit.el;
    const box = unit.box;
    if (!el || !box) return;
    if (state.settings?.mode === 'only') {
      if (pos === 'after') {
        el.classList.add('aiwt-src-hidden');
      } else {
        for (const child of Array.from(el.childNodes)) {
          if (child === box || (unit.pos === 'prepend' && child.nodeType !== Node.TEXT_NODE)) continue;
          if (child.nodeType === 1 && child.dataset?.aiwtOriginal === '1') {
            child.hidden = true;
            continue;
          }
          const wrapper = document.createElement('span');
          wrapper.hidden = true;
          wrapper.dataset.aiwtOriginal = '1';
          el.insertBefore(wrapper, child);
          wrapper.append(child);
        }
      }
    } else {
      el.classList.remove('aiwt-src-hidden');
      el.querySelectorAll(':scope > [data-aiwt-original]').forEach((n) => n.replaceWith(...n.childNodes));
    }
  }

  function injectUnit(unit, text) {
    const el = unit.el;
    if (!el || !el.isConnected) {
      unit.done = true;
      return;
    }
    const box = makeBlock(text);
    reader.render(box, text, unit.tokens);
    unit.box = box;
    unit.translatedText = text;
    state.boxToUnit.set(box, unit);
    const tag = el.tagName;

    const settingPos = state.settings?.insertPosition || 'auto';
    let pos = unit.pos;
    if (pos === 'after' && INSIDE_TAGS.has(tag)) pos = 'inside';
    if (settingPos === 'inside') pos = 'inside';
    if (settingPos === 'after') pos = 'after';

    if (
      /^H[1-6]$/.test(tag) &&
      unit.text.length + text.length < 100 &&
      state.settings?.mode === 'bilingual' &&
      settingPos === 'auto'
    ) {
      pos = 'inside';
      box.classList.add('aiwt-heading');
    } else if (settingPos === 'auto' && pos === 'after' && needsInsideInjection(el)) {
      pos = 'inside';
    }
    if (INSIDE_TAGS.has(tag)) pos = 'inside';

    unit.injectedPos = pos;

    if (pos === 'inside') {
      if (!box.classList.contains('aiwt-heading')) box.classList.add('aiwt-inside-block');
      el.appendChild(box);
    } else if (pos === 'prepend') {
      el.insertBefore(box, el.firstChild);
    } else {
      syncSiblingTypography(el, box);
      el.insertAdjacentElement('afterend', box);
    }

    el.setAttribute('data-aiwt-done', '1');
    applyVisibilityMode(unit, pos);
  }

  function injectError(unit, message) {
    const el = unit.el;
    if (!el || !el.isConnected) return;
    const box = makeBlock(message || '翻译失败');
    unit.box = box;
    box.setAttribute('data-aiwt-error', '1');
    const tag = el.tagName;
    if (INSIDE_TAGS.has(tag) || needsInsideInjection(el)) {
      box.classList.add('aiwt-inside-block');
      el.appendChild(box);
    } else {
      el.insertAdjacentElement('afterend', box);
    }
    el.setAttribute('data-aiwt-done', '1');
  }

  function restore() {
    document.querySelectorAll('.aiwt-block').forEach((n) => n.remove());
    document.querySelectorAll('[data-aiwt-done]').forEach((n) => n.removeAttribute('data-aiwt-done'));
    document.querySelectorAll('[data-aiwt-original]').forEach((n) => n.replaceWith(...n.childNodes));
    document.querySelectorAll('.aiwt-src-hidden').forEach((n) => n.classList.remove('aiwt-src-hidden'));
    cardGeneration++;
    activeJob?.controller.abort();
    activeJob = null;
    clearTimeout(state.dynTimer);
    state.running = false;
    state.ui?.setBusy(false);
    state.ui?.hideHud(0);
    state.ui?.hideCard();
    state.ui?.hideRefinePill();
    state.units = [];
    state.result.clear();
    state.failed.clear();
    state.total = 0;
    state.settled = 0;
    state.active = false;
  }

  /* -------------------------------- UI -------------------------------- */

  const UI_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif; }

    .fab-wrap {
      position: fixed; right: 18px; bottom: 18px;
      display: flex; flex-direction: column; align-items: flex-end; gap: 8px;
      pointer-events: auto; user-select: none; z-index: 2147483646;
    }
    .fab-wrap[data-side="left"] { right: auto; left: 18px; align-items: flex-start; }
    .fab-wrap[hidden] { display: none !important; }

    .fab-menu {
      display: flex; flex-direction: column; gap: 5px;
      background: rgba(16, 21, 30, 0.95);
      border: 1px solid rgba(255, 255, 255, 0.12);
      border-radius: 11px; padding: 6px;
      box-shadow: 0 10px 28px rgba(0, 0, 0, 0.42);
      opacity: 0; transform: translateY(6px) scale(0.96);
      pointer-events: none;
      transition: opacity .16s ease, transform .16s ease;
    }
    .fab-wrap:hover .fab-menu,
    .fab-wrap[data-menu-open="1"] .fab-menu {
      opacity: 1; transform: translateY(0) scale(1); pointer-events: auto;
    }
    .fab-item {
      background: transparent; border: 0; color: #dbe7f5;
      font-size: 12px; padding: 5px 10px; border-radius: 7px;
      cursor: pointer; text-align: left; white-space: nowrap;
      display: flex; align-items: center; justify-content: space-between; gap: 10px;
      transition: background .12s ease, color .12s ease;
    }
    .fab-item:hover { background: rgba(74, 144, 226, 0.2); color: #fff; }
    .fab-item .sub { font-size: 10.5px; color: #8ba0b8; }
    .fab-item.danger:hover { background: rgba(224, 108, 108, 0.18); color: #ffb3b3; }

    .export-pop {
      display: flex; flex-direction: column; gap: 4px;
      border-top: 1px solid rgba(255,255,255,.08); margin-top: 2px; padding-top: 5px;
    }
    .export-pop[hidden] { display: none; }

    .fab {
      width: 46px; height: 46px;
      border-radius: 50%; border: 1.5px solid rgba(147, 197, 253, 0.48);
      background: linear-gradient(145deg, #2563eb, #1a4971);
      color: #fff; font-size: 18px; font-weight: 600; letter-spacing: .5px;
      cursor: grab; box-shadow: 0 6px 22px rgba(0, 0, 0, .52), 0 0 0 3px rgba(59, 130, 246, .18);
      transition: transform .16s ease, box-shadow .16s ease, background .16s ease;
      display: flex; align-items: center; justify-content: center;
      touch-action: none;
    }
    .fab:active { cursor: grabbing; }
    .fab:hover { transform: translateY(-2px); box-shadow: 0 10px 26px rgba(10,30,60,.46); }
    .fab[data-busy="1"] { background: linear-gradient(145deg, #c07d1e, #8a5a12); animation: pulse 1.4s ease-in-out infinite; }
    .fab[data-active="1"] { background: linear-gradient(145deg, #25855a, #19593b); }
    @keyframes pulse { 0%,100% { opacity: 1 } 50% { opacity: .72 } }

    .fab-ear {
      position: fixed; right: 0; bottom: 28px;
      padding: 7px 4px 7px 7px; border-radius: 14px 0 0 14px;
      background: rgba(30, 58, 95, 0.55); color: rgba(255,255,255,0.85);
      border: 1px solid rgba(147,197,253,0.3); border-right: 0;
      font-size: 11px; font-weight: 600; cursor: pointer;
      pointer-events: auto; z-index: 2147483646;
      opacity: 0.45; transform: translateX(4px);
      transition: opacity .16s ease, transform .16s ease, padding .16s ease, background .16s ease;
    }
    .fab-ear[data-side="left"] {
      right: auto; left: 0; padding: 7px 7px 7px 4px;
      border-radius: 0 14px 14px 0; border-right: 1px solid rgba(147,197,253,0.3); border-left: 0;
      transform: translateX(-4px);
    }
    .fab-ear:hover {
      opacity: 1; transform: translateX(0); padding-inline: 10px;
      background: linear-gradient(145deg, #2563eb, #1a4971);
    }
    .fab-ear[hidden] { display: none !important; }

    .selection-dot {
      position: fixed; width: 28px; height: 28px; padding: 0; border-radius: 50%;
      background: linear-gradient(145deg, #2b6cb0, #1d4e80); color: white;
      border: 1px solid rgba(190,225,255,.55); cursor: pointer;
      box-shadow: 0 3px 10px rgba(0,0,0,.36); font-size: 13px; font-weight: 600;
      pointer-events: auto; transition: transform .12s ease;
    }
    .selection-dot:hover { transform: scale(1.08); }
    .selection-dot[hidden] { display: none; }

    .refine-pill {
      position: fixed; padding: 2px 8px; border-radius: 999px;
      background: rgba(18, 24, 34, 0.92); color: #9ad0ff;
      border: 1px solid rgba(99, 179, 237, 0.35);
      font-size: 11px; line-height: 1.5; cursor: pointer;
      box-shadow: 0 4px 12px rgba(0,0,0,.28);
      pointer-events: auto; z-index: 2147483645;
      transition: background .14s ease, color .14s ease;
    }
    .refine-pill:hover { background: #1e3a5f; color: #fff; }
    .refine-pill[hidden] { display: none; }

    .hud {
      position: fixed; left: 50%; bottom: 22px; transform: translateX(-50%);
      min-width: 248px; max-width: 460px; padding: 10px 14px;
      background: rgba(16, 21, 30, .95); color: #e8eef7; border-radius: 11px;
      border: 1px solid rgba(255,255,255,.11); box-shadow: 0 8px 28px rgba(0,0,0,.42);
      font-size: 12.5px; line-height: 1.5; pointer-events: auto;
    }
    .hud[hidden] { display: none; }
    .hud .row { display: flex; align-items: center; gap: 10px; }
    .hud .msg { flex: 1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .hud .stop {
      cursor: pointer; color: #ff9d9d; border: 1px solid rgba(255,157,157,.4);
      border-radius: 6px; padding: 1px 8px; font-size: 11.5px; background: transparent;
    }
    .track { height: 3px; margin-top: 8px; border-radius: 2px; background: rgba(255,255,255,.13); overflow: hidden; }
    .track i { display: block; height: 100%; width: 0; background: linear-gradient(90deg, #4a90e2, #63b3ed); transition: width .22s ease; }

    .card {
      position: fixed; right: 18px; top: 78px; width: min(430px, calc(100vw - 32px));
      max-height: 56vh; display: flex; flex-direction: column;
      background: rgba(16, 21, 30, .97); color: #e8eef7; border-radius: 12px;
      border: 1px solid rgba(255,255,255,.12); box-shadow: 0 14px 40px rgba(0,0,0,.48);
      overflow: hidden; z-index: 2147483647; pointer-events: auto;
    }
    .card[hidden] { display: none; }
    .card .hd {
      display: flex; align-items: center; gap: 6px; padding: 9px 12px;
      font-size: 12px; color: #9fb3c8; border-bottom: 1px solid rgba(255,255,255,.08);
      letter-spacing: .2px;
    }
    .card .hd .ttl { font-weight: 600; color: #d8e6f5; }
    .card .hd .sp { flex: 1 }
    .card .hd select,
    .card .hd button {
      background: rgba(255,255,255,.04); border: 1px solid rgba(255,255,255,.15); color: #cfdbe8;
      border-radius: 6px; font-size: 11.5px; padding: 2px 7px; cursor: pointer; outline: none;
    }
    .card .hd select option { background: #141a24; color: #dfe7f0; }
    .card .hd button:hover, .card .hd select:hover { background: rgba(255,255,255,.11) }
    .card .hd button[data-pinned="1"] { border-color: #63b3ed; color: #90cdf4; background: rgba(74,144,226,.2); }
    .card .bd {
      padding: 12px 14px; overflow-y: auto; font-size: 14px; line-height: 1.72;
      white-space: pre-wrap; word-break: break-word; user-select: text;
    }
    .card .src {
      padding: 8px 14px 10px; font-size: 12px; line-height: 1.55; color: #8b9bae;
      max-height: 92px; overflow-y: auto;
      border-top: 1px dashed rgba(255,255,255,.08);
    }
    .card .src[hidden] { display: none }

    .toast {
      position: fixed; left: 50%; bottom: 84px; transform: translateX(-50%);
      background: rgba(16, 21, 30, .97); color: #e8eef7; padding: 9px 16px;
      border-radius: 9px; font-size: 12.5px; border: 1px solid rgba(255,255,255,.14);
      box-shadow: 0 8px 26px rgba(0,0,0,.46); max-width: 78vw; pointer-events: auto;
      display: flex; align-items: center; gap: 10px;
    }
    .toast[hidden] { display: none !important; }
    .toast-act {
      background: rgba(74, 144, 226, 0.25); color: #93c5fd;
      border: 1px solid rgba(147, 197, 253, 0.45); border-radius: 6px;
      padding: 2px 9px; font-size: 12px; font-weight: 600; cursor: pointer; white-space: nowrap;
    }
    .toast-act:hover { background: rgba(74, 144, 226, 0.42); color: #fff; }
  `;

  function ensureUI() {
    if (state.ui) return state.ui;

    const host = document.createElement('div');
    host.setAttribute('data-aiwt-ui', '1');
    host.style.cssText = 'all:initial;position:fixed;inset:0;pointer-events:none;z-index:2147483647;';
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = [
      '<style>' + UI_CSS + '</style>',
      '<div class="fab-wrap">',
      '  <div class="fab-menu">',
      '    <button class="fab-item" data-act="mode"><span>显示模式</span><span class="sub" id="fabModeSub">双语</span></button>',
      '    <button class="fab-item" data-act="theme"><span>译文样式</span><span class="sub" id="fabThemeSub">经典柔和</span></button>',
      '    <button class="fab-item" data-act="export-toggle"><span>导出双语文档</span><span class="sub">MD / PDF ▾</span></button>',
      '    <div class="export-pop" hidden>',
      '      <button class="fab-item" data-export="md"><span>📄 双语 Markdown (.md)</span></button>',
      '      <button class="fab-item" data-export="html"><span>🌐 独立双语网页 (.html)</span></button>',
      '      <button class="fab-item" data-export="pdf"><span>🖨️ 打印 / 存为双语 PDF</span></button>',
      '    </div>',
      '    <button class="fab-item" data-act="snooze"><span>本次暂时收起</span><span class="sub">刷新恢复</span></button>',
      '    <button class="fab-item danger" data-act="mute"><span>此网站停用悬浮球</span><span class="sub">×</span></button>',
      '  </div>',
      '  <button class="fab" title="双语翻译 (Alt+T)">译</button>',
      '</div>',
      '<button class="fab-ear" hidden title="点击重新展开翻译悬浮球">译</button>',
      '<button class="selection-dot" hidden aria-label="翻译选中文字" title="翻译选中文字">译</button>',
      '<button class="refine-pill" hidden title="用云端 AI 原地升级此段译文">✨ AI 精译</button>',
      '<div class="hud" hidden><div class="row"><span class="msg"></span>',
      '<button class="stop">停止</button></div><div class="track"><i></i></div></div>',
      '<div class="card" hidden><div class="hd"><span class="ttl">翻译</span><span class="sp"></span>',
      '<select class="card-lang" title="切换划词目标语言">',
      '<option value="简体中文">简中</option><option value="繁體中文">繁中</option><option value="English">EN</option><option value="日本語">日本語</option>',
      '</select>',
      '<button class="pin" title="固定卡片">📌</button>',
      '<button class="settings">设置</button><button class="cp">复制</button><button class="cl">关闭</button></div>',
      '<div class="bd"></div><div class="src" hidden></div></div>',
      '<div class="toast" hidden></div>'
    ].join('');

    const $ = (sel) => root.querySelector(sel);
    const fabWrap = $('.fab-wrap');
    const fab = $('.fab');
    const fabEar = $('.fab-ear');
    const hud = $('.hud');
    const card = $('.card');
    const toastEl = $('.toast');
    const dot = $('.selection-dot');
    const refinePill = $('.refine-pill');
    const exportPop = $('.export-pop');
    const pinBtn = $('.pin');
    const cardLang = $('.card-lang');

    let selectedText = '';
    let lastCardQuery = '';
    let lastCardRefine = false;
    let pinned = false;
    let sessionSnoozed = false;
    let frame;
    let anchor;
    let hoveredUnit = null;
    let pillHideTimer = null;

    function syncMenuLabels() {
      const s = state.settings;
      if (!s) return;
      $('#fabModeSub').textContent = s.mode === 'only' ? '仅译文' : '双语';
      $('#fabThemeSub').textContent = THEME_LABELS[s.themeStyle] || '经典柔和';
      if ([...cardLang.options].some((o) => o.value === s.targetLang)) {
        cardLang.value = s.targetLang;
      }
    }

    function applyFabPosition() {
      const s = state.settings;
      if (!s) return;
      const side = s.fabSide === 'left' ? 'left' : 'right';
      fabWrap.dataset.side = side;
      fabEar.dataset.side = side;
      if (typeof s.fabTop === 'number' && s.fabTop >= 12) {
        const clamped = Math.max(12, Math.min(window.innerHeight - 64, s.fabTop));
        fabWrap.style.bottom = 'auto';
        fabWrap.style.top = clamped + 'px';
        fabEar.style.bottom = 'auto';
        fabEar.style.top = (clamped + 8) + 'px';
      } else {
        fabWrap.style.top = '';
        fabWrap.style.bottom = '18px';
        fabEar.style.top = '';
        fabEar.style.bottom = '26px';
      }
    }

    // Draggable FAB with click vs drag disambiguation
    let dragState = null;
    fab.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const rect = fabWrap.getBoundingClientRect();
      dragState = {
        id: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
        origTop: rect.top,
        moved: false
      };
    });
    fab.addEventListener('pointermove', (e) => {
      if (!dragState || e.pointerId !== dragState.id) return;
      const dx = e.clientX - dragState.startX;
      const dy = e.clientY - dragState.startY;
      if (!dragState.moved && Math.hypot(dx, dy) > 6) {
        dragState.moved = true;
        fab.setPointerCapture?.(e.pointerId);
      }
      if (!dragState.moved) return;
      const nextTop = Math.max(12, Math.min(window.innerHeight - 64, dragState.origTop + dy));
      const side = e.clientX < window.innerWidth / 2 ? 'left' : 'right';
      fabWrap.dataset.side = side;
      fabWrap.style.bottom = 'auto';
      fabWrap.style.top = nextTop + 'px';
    });
    const finishDrag = (e) => {
      if (!dragState || e.pointerId !== dragState.id) return;
      const wasMoved = dragState.moved;
      if (wasMoved) {
        fab.releasePointerCapture?.(e.pointerId);
        const top = Math.round(fabWrap.getBoundingClientRect().top);
        const side = fabWrap.dataset.side || 'right';
        if (state.settings) {
          state.settings.fabTop = top;
          state.settings.fabSide = side;
        }
        chrome.runtime.sendMessage({ type: 'savePartialSettings', patch: { fabTop: top, fabSide: side } }).catch(() => {});
        // Suppress the trailing click event after a drag
        dragState = { suppressClick: true };
        setTimeout(() => {
          if (dragState?.suppressClick) dragState = null;
        }, 80);
      } else {
        dragState = null;
      }
    };
    fab.addEventListener('pointerup', finishDrag);
    fab.addEventListener('pointercancel', () => {
      dragState = null;
    });
    fab.addEventListener('click', (e) => {
      if (dragState?.suppressClick) {
        e.preventDefault();
        e.stopPropagation();
        dragState = null;
        return;
      }
      toggle();
    });

    // Quick dock actions
    root.querySelectorAll('.fab-item[data-act]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const act = btn.dataset.act;
        if (!state.settings) return;
        if (act === 'mode') {
          state.settings.mode = state.settings.mode === 'only' ? 'bilingual' : 'only';
          syncMenuLabels();
          for (const u of state.units) {
            if (u.done && u.box) applyVisibilityMode(u, u.injectedPos || u.pos);
          }
          chrome.runtime.sendMessage({ type: 'savePartialSettings', patch: { mode: state.settings.mode } }).catch(() => {});
          ui.toast('已切换为：' + (state.settings.mode === 'only' ? '仅译文' : '双语对照'));
        } else if (act === 'theme') {
          const idx = THEMES.indexOf(state.settings.themeStyle || 'classic');
          const next = THEMES[(idx + 1) % THEMES.length];
          state.settings.themeStyle = next;
          syncMenuLabels();
          document.querySelectorAll('.aiwt-block').forEach((b) => b.setAttribute('data-aiwt-theme', next));
          chrome.runtime.sendMessage({ type: 'savePartialSettings', patch: { themeStyle: next } }).catch(() => {});
          ui.toast('译文样式：' + THEME_LABELS[next]);
        } else if (act === 'export-toggle') {
          exportPop.hidden = !exportPop.hidden;
        } else if (act === 'snooze') {
          sessionSnoozed = true;
          ui.showFab(true);
          ui.toast('已收起至屏幕边缘小标签，点击边缘「译」即可随时展开', 3600);
        } else if (act === 'mute') {
          const hostName = location.hostname;
          if (!hostName) {
            state.settings.showFab = false;
            ui.showFab(false);
            chrome.runtime.sendMessage({ type: 'savePartialSettings', patch: { showFab: false } }).catch(() => {});
            ui.toast('已隐藏页面悬浮球（点右上角扩展图标可一键恢复）', 6500, '撤回', () => {
              state.settings.showFab = true;
              ui.showFab(true);
              chrome.runtime.sendMessage({ type: 'savePartialSettings', patch: { showFab: true } }).catch(() => {});
            });
          } else {
            const prevBlocklist = state.settings.blocklist || '';
            const list = prevBlocklist
              .split(/[\n,]/)
              .map((s) => s.trim())
              .filter(Boolean);
            if (!list.includes(hostName)) list.push(hostName);
            state.settings.blocklist = list.join('\n');
            ui.showFab(false);
            chrome.runtime
              .sendMessage({ type: 'savePartialSettings', patch: { blocklist: state.settings.blocklist } })
              .catch(() => {});
            ui.toast(`已在 ${hostName} 停用悬浮球（点右上角扩展图标可一键开启）`, 7000, '撤回恢复', () => {
              state.settings.blocklist = prevBlocklist;
              ui.showFab(true);
              chrome.runtime
                .sendMessage({ type: 'savePartialSettings', patch: { blocklist: prevBlocklist } })
                .catch(() => {});
            });
          }
        }
      });
    });

    root.querySelectorAll('.fab-item[data-export]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        exportPop.hidden = true;
        handleExport(btn.dataset.export);
      });
    });

    function positionCard() {
      if (!anchor || card.hidden) return;
      card.style.right = 'auto';
      card.style.left = Math.max(6, Math.min(anchor.right, innerWidth - card.offsetWidth - 6)) + 'px';
      const below = anchor.bottom + 6;
      card.style.top =
        (below + card.offsetHeight < innerHeight ? below : Math.max(6, anchor.top - card.offsetHeight - 6)) + 'px';
    }
    new ResizeObserver(positionCard).observe(card);

    function updateDot() {
      frame = 0;
      const selection = window.getSelection();
      dot.hidden = true;
      selectedText = '';
      if (
        !state.settings ||
        blocked(state.settings) ||
        !selection?.rangeCount ||
        selection.isCollapsed ||
        document.activeElement?.matches('input,textarea,select,[contenteditable]:not([contenteditable=false])')
      ) {
        return;
      }
      const range = selection.getRangeAt(0);
      const endpoint = (node) => (node.nodeType === 1 ? node : node.parentElement);
      if (
        [range.startContainer, range.endContainer].some((node) => {
          const el = endpoint(node);
          return !el || el.getRootNode() !== document || el.isContentEditable || el.closest('[data-aiwt-ui],input,textarea,select');
        })
      ) {
        return;
      }
      const text = selection.toString();
      if (!text.trim()) return;
      const rect = Array.from(range.getClientRects()).filter((r) => r.width && r.height).at(-1);
      if (!rect || rect.bottom < 0 || rect.top > innerHeight || rect.right < 0 || rect.left > innerWidth) return;
      selectedText = text;
      dot.style.left = Math.max(4, Math.min(rect.right + 3, innerWidth - 32)) + 'px';
      dot.style.top = (rect.bottom + 32 <= innerHeight ? rect.bottom + 3 : Math.max(4, rect.top - 31)) + 'px';
      dot.hidden = false;
    }

    function scheduleDot() {
      if (!frame) frame = requestAnimationFrame(updateDot);
    }

    document.addEventListener('selectionchange', scheduleDot);
    document.addEventListener(
      'scroll',
      () => {
        scheduleDot();
        if (!refinePill.hidden) refinePill.hidden = true;
      },
      { capture: true, passive: true }
    );
    window.addEventListener('resize', () => {
      scheduleDot();
      positionCard();
      applyFabPosition();
    });

    dot.addEventListener('mousedown', (event) => event.preventDefault());
    dot.addEventListener('click', () => {
      if (!selectedText) return;
      const rect = dot.getBoundingClientRect();
      dot.hidden = true;
      translateSelection(selectedText, false, rect);
    });

    // Hover in-place AI Refine Pill for translated paragraphs
    document.addEventListener(
      'mouseover',
      (e) => {
        if (!state.active || !state.settings) return;
        const block = e.target?.closest?.('.aiwt-block');
        if (!block || block.hasAttribute('data-aiwt-error')) return;
        const unit = state.boxToUnit.get(block);
        if (!unit) return;
        clearTimeout(pillHideTimer);
        hoveredUnit = unit;
        const r = block.getBoundingClientRect();
        if (r.width < 40 || r.top < 8 || r.top > innerHeight - 20) return;
        refinePill.textContent = unit.refined ? '✨ 已精译 · 重译' : '✨ AI 精译';
        refinePill.style.top = Math.max(6, r.top - 22) + 'px';
        refinePill.style.left = Math.max(6, Math.min(r.right - 78, innerWidth - 96)) + 'px';
        refinePill.hidden = false;
      },
      { passive: true }
    );

    document.addEventListener(
      'mouseout',
      (e) => {
        if (refinePill.hidden) return;
        if (e.target?.closest?.('.aiwt-block')) {
          clearTimeout(pillHideTimer);
          pillHideTimer = setTimeout(() => {
            refinePill.hidden = true;
          }, 420);
        }
      },
      { passive: true }
    );

    refinePill.addEventListener('mouseenter', () => clearTimeout(pillHideTimer));
    refinePill.addEventListener('mouseleave', () => {
      pillHideTimer = setTimeout(() => {
        refinePill.hidden = true;
      }, 250);
    });
    refinePill.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      refinePill.hidden = true;
      if (hoveredUnit) refineUnitInPlace(hoveredUnit, false);
    });

    // Click-outside & Esc to dismiss unpinned card
    document.addEventListener(
      'mousedown',
      (e) => {
        if (card.hidden || pinned) return;
        const path = e.composedPath?.() || [];
        if (path.includes(card) || path.includes(dot)) return;
        ui.hideCard();
      },
      true
    );
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && !card.hidden) {
        pinned = false;
        pinBtn.dataset.pinned = '0';
        ui.hideCard();
      }
    });

    pinBtn.addEventListener('click', () => {
      pinned = !pinned;
      pinBtn.dataset.pinned = pinned ? '1' : '0';
    });

    cardLang.addEventListener('change', () => {
      if (lastCardQuery && !card.hidden) {
        translateSelection(lastCardQuery, lastCardRefine, anchor, cardLang.value);
      }
    });

    let toastTimer = null;
    let progressAt = 0;

    fabEar.addEventListener('click', () => {
      sessionSnoozed = false;
      ui.showFab(true);
    });

    $('.stop').addEventListener('click', () => {
      toggle('off');
      hud.hidden = true;
    });

    $('.settings').addEventListener('click', () => chrome.runtime.sendMessage({ type: 'openOptions' }));
    $('.cl').addEventListener('click', () => {
      pinned = false;
      pinBtn.dataset.pinned = '0';
      ui.hideCard();
    });
    $('.cp').addEventListener('click', async () => {
      const text = $('.bd').textContent || '';
      try {
        await navigator.clipboard.writeText(text);
        ui.toast('已复制到剪贴板');
      } catch {
        ui.toast('复制失败，请手动选择');
      }
    });

    document.documentElement.appendChild(host);

    const ui = {
      setBusy(on) {
        fab.dataset.busy = on ? '1' : '0';
      },
      setActive(on) {
        fab.dataset.active = on ? '1' : '0';
        fab.title = on ? '还原原文 (Alt+T)' : '双语翻译 (Alt+T)';
      },
      showFab(on) {
        const allowed = Boolean(on && (!state.settings || !blocked(state.settings)));
        const visible = Boolean(!sessionSnoozed && allowed);
        fabWrap.hidden = !visible;
        fab.style.display = visible ? 'flex' : 'none';
        fabEar.hidden = !(allowed && sessionSnoozed);
        syncMenuLabels();
        applyFabPosition();
      },
      syncSettings() {
        syncMenuLabels();
        applyFabPosition();
        const theme = state.settings?.themeStyle || 'classic';
        document.querySelectorAll('.aiwt-block').forEach((b) => b.setAttribute('data-aiwt-theme', theme));
      },
      progress(engine) {
        const now = Date.now();
        if (now - progressAt < 90 && state.settled < state.total) return;
        progressAt = now;
        hud.hidden = false;
        const pct = state.total ? Math.round((state.settled / state.total) * 100) : 0;
        $('.msg').textContent = `${engineLabel[engine] || '翻译'}中 ${state.settled}/${state.total} · ${pct}%`;
        $('.track i').style.width = pct + '%';
      },
      message(text, percent = 100) {
        hud.hidden = false;
        $('.msg').textContent = text;
        $('.track i').style.width = percent + '%';
      },
      hideHud(delay) {
        setTimeout(() => {
          if (!state.running) hud.hidden = true;
        }, delay == null ? 900 : delay);
      },
      toast(text, ms, actionLabel = '', onAction = null) {
        toastEl.hidden = false;
        toastEl.replaceChildren();
        const span = document.createElement('span');
        span.textContent = text;
        toastEl.appendChild(span);
        if (actionLabel && typeof onAction === 'function') {
          const btn = document.createElement('button');
          btn.className = 'toast-act';
          btn.textContent = actionLabel;
          btn.addEventListener('click', () => {
            clearTimeout(toastTimer);
            toastEl.hidden = true;
            onAction();
          });
          toastEl.appendChild(btn);
        }
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => {
          toastEl.hidden = true;
        }, ms || 2600);
      },
      showCard(title, body, source, rect = null, queryMeta = null) {
        anchor = rect;
        if (queryMeta) {
          lastCardQuery = queryMeta.query || '';
          lastCardRefine = Boolean(queryMeta.refine);
        }
        if (!anchor) {
          card.style.left = '';
          card.style.top = '';
          card.style.right = '';
        }
        card.hidden = false;
        $('.ttl').textContent = title || '翻译';
        $('.bd').textContent = body || '';
        const src = $('.src');
        if (source) {
          src.hidden = false;
          src.textContent = source;
        } else {
          src.hidden = true;
        }
        positionCard();
      },
      hideCard() {
        cardGeneration++;
        selectionJob?.controller.abort();
        streamPortCleanup?.();
        anchor = null;
        card.hidden = true;
      },
      hideRefinePill() {
        refinePill.hidden = true;
        hoveredUnit = null;
      }
    };
    state.ui = ui;
    return ui;
  }

  /* --------------------------- translation flow ----------------------- */

  async function loadSettings() {
    const res = await chrome.runtime.sendMessage({ type: 'getSettings' });
    return (res && res.settings) || null;
  }

  function makeJob(settings, report = (text, percent) => ensureUI().message(text, percent), sourceHint) {
    const controller = new AbortController();
    const source = sourceHint || settings.sourceLang || document.documentElement.lang || '';
    const pair = {
      sourceLanguage: reader.language(source),
      targetLanguage: reader.language(settings.targetLang)
    };
    let session;
    const job = {
      settings,
      controller,
      pair,
      session() {
        if (!session && settings.engine === 'bundled') {
          report('正在加载内置英中模型…');
          session = Promise.resolve(reader.bundledSession(pair, controller.signal));
        }
        session ??= reader.localSession(pair, controller.signal, report);
        return session;
      }
    };
    controller.signal.addEventListener('abort', () => session?.then((s) => s.destroy(), () => {}), { once: true });
    return job;
  }

  function priority(unit) {
    const rect = unit.el.getBoundingClientRect();
    if (rect.bottom < 0) return innerHeight - rect.bottom;
    return Math.max(0, rect.top);
  }

  // Pull a batch of units from pending: 1st unit goes solo for instant first-paint, rest pack to char budget.
  function pullCloudGroup(pending, first, maxChars) {
    if (first) return pending.splice(0, 1);
    const maxUnits = 18;
    const group = [];
    let chars = 0;
    while (pending.length && group.length < maxUnits) {
      const nextLen = pending[0].parts.reduce((sum, p) => sum + p.text.length, 0);
      if (group.length && chars + nextLen > maxChars) break;
      group.push(pending.shift());
      chars += nextLen;
    }
    return group;
  }

  async function translateUnits(units, job) {
    const ui = ensureUI();
    const {
      settings,
      controller: { signal },
      pair
    } = job;
    const portLife = new AbortController();
    const isCloud = ['fast', 'cloud'].includes(settings.engine);
    const cloud = isCloud
      ? reader.cloudConnection(AbortSignal.any([signal, portLife.signal]), settings.engine)
      : null;
    const pending = units.slice();
    let scroll = NaN;
    let first = true;
    const batchChars = Math.max(400, Number(settings.batchChars) || 2400);

    const owners = new Map();
    const partTokens = new Map();
    for (const unit of units) {
      for (const part of unit.parts) {
        owners.set(part.id, unit);
        partTokens.set(part.id, unit.tokens);
      }
    }

    const paint = (map) => {
      if (signal.aborted) return;
      const changed = new Set();
      for (const [id, value] of Object.entries(map)) {
        state.result.set(id, value);
        changed.add(owners.get(id));
      }
      for (const u of changed) {
        if (!u || u.done || !u.parts.every((p) => state.result.has(p.id))) continue;
        injectUnit(u, joinTranslatedParts(u.parts.map((p) => state.result.get(p.id))));
        u.done = true;
        state.settled++;
      }
      ui.progress(settings.engine);
    };

    async function worker() {
      while (pending.length && !signal.aborted) {
        if (scroll !== window.scrollY) {
          scroll = window.scrollY;
          const rank = new Map(pending.map((u) => [u, priority(u)]));
          pending.sort((a, b) => rank.get(a) - rank.get(b));
        }

        const isFirstBurst = first;
        first = false;

        if (cloud) {
          const group = pullCloudGroup(pending, isFirstBurst, batchChars);
          if (!group.length) break;
          const items = group.flatMap((u) => u.parts);
          const failures = await cloud(items, pair.sourceLanguage, paint, pair.targetLanguage);
          if (signal.aborted) return;
          for (const unit of group) {
            if (unit.parts.some((p) => failures.includes(p.id))) {
              injectError(unit, '此段翻译失败，点击重试');
              unit.done = true;
              state.settled++;
              const errorBox = unit.box;
              errorBox.onclick = () => {
                if (signal.aborted || !unit.done) return;
                errorBox.remove();
                unit.done = false;
                state.settled--;
                translateUnits([unit], job).catch((e) => ui.toast(e.message));
              };
            }
          }
        } else if (settings.engine === 'bundled') {
          // Batched WASM SIMD inference: small first viewport batch (2 units, high priority), then 5-unit batches.
          const group = pending.splice(0, isFirstBurst ? 2 : 5);
          const items = group.flatMap((u) => u.parts);
          const cache = {
            type: 'localCache',
            bundled: true,
            sourceLang: pair.sourceLanguage,
            targetLang: pair.targetLanguage
          };
          const hits = settings.cacheEnabled
            ? (await chrome.runtime.sendMessage({ ...cache, items })).map || {}
            : {};
          paint(hits);

          const misses = items.filter((it) => !hits[it.id]);
          if (misses.length) {
            signal.throwIfAborted();
            const session = await job.session();
            const entries = misses.map((it) => ({ text: it.text, tokens: partTokens.get(it.id) || [] }));
            const outputs = await session.translateBatch(entries, {
              priority: isFirstBurst ? 'high' : 'normal'
            });
            const freshMap = {};
            const freshCache = [];
            misses.forEach((it, idx) => {
              const val = outputs[idx] || '';
              freshMap[it.id] = val;
              freshCache.push({ ...it, value: val });
            });
            paint(freshMap);
            if (freshCache.length && settings.cacheEnabled && !signal.aborted) {
              chrome.runtime.sendMessage({ ...cache, write: true, items: freshCache }).catch(() => {});
            }
          }
        } else {
          // Browser native Translator API
          const group = pending.splice(0, 1);
          const items = group.flatMap((u) => u.parts);
          const cache = {
            type: 'localCache',
            bundled: false,
            sourceLang: pair.sourceLanguage,
            targetLang: pair.targetLanguage
          };
          const hits = settings.cacheEnabled
            ? (await chrome.runtime.sendMessage({ ...cache, items })).map || {}
            : {};
          paint(hits);
          const fresh = [];
          for (const item of items) {
            if (hits[item.id]) continue;
            signal.throwIfAborted();
            const session = await job.session();
            const value = await session.translate(item.text, { signal });
            paint({ [item.id]: value });
            fresh.push({ ...item, value });
          }
          if (fresh.length && settings.cacheEnabled && !signal.aborted) {
            chrome.runtime.sendMessage({ ...cache, write: true, items: fresh }).catch(() => {});
          }
        }
      }
    }

    const limit = cloud ? Math.max(1, Math.min(8, Number(settings.concurrency) || 5)) : 1;
    try {
      await Promise.all(Array.from({ length: Math.min(units.length, limit) }, worker));
    } finally {
      portLife.abort();
    }
  }

  async function runPage(job, units) {
    state.units.push(...units);
    state.total += units.length;
    state.running = true;
    const ui = ensureUI();
    ui.setBusy(true);
    try {
      await translateUnits(units, job);
      if (job !== activeJob) return;
      ui.message((engineLabel[job.settings.engine] || '翻译') + ' · 已处理 ' + state.settled + '/' + state.total + ' 段');
    } catch (error) {
      if (job !== activeJob) return;
      restore();
      ui.setActive(false);
      ui.showCard('翻译未完成', error.message, '');
    } finally {
      if (job === activeJob) {
        state.running = false;
        ui.setBusy(false);
        ui.hideHud(900);
        if (job.dirty) {
          job.dirty = false;
          scheduleDynamic(job);
        }
      }
    }
  }

  async function toggle(force, manualTrigger = false) {
    const ui = ensureUI();
    if (force === 'off' || (state.active && force !== 'on')) {
      restore();
      ui.setActive(false);
      return;
    }
    if (state.active) return;
    const settings = state.settings;
    if (!settings) return;
    if (manualTrigger && sessionSnoozed) {
      sessionSnoozed = false;
      ui.showFab(settings.showFab);
    }
    if (!manualTrigger && blocked(settings)) {
      ui.toast('当前网站已停用悬浮球（可在右上角扩展弹窗顶部一键恢复）');
      return;
    }
    if (settings.engine === 'fast' && !settings.hasFastKey) {
      ui.showCard('设置在线快译', '打开设置，在「翻译 → 在线快译」填写 Azure Translator 密钥及资源区域。', '');
      return;
    }
    if (settings.engine === 'cloud' && !settings.hasKey) {
      ui.showCard('设置云端翻译', '请在「云端设置」中填写自己的 API Key，或切换为免费内置离线翻译。', '');
      return;
    }
    ui.hideCard();
    const units = buildUnits(settings);
    if (!units.length) {
      ui.toast('没有找到可翻译的文本');
      return;
    }
    activeJob = makeJob(settings);
    state.active = true;
    ui.setActive(true);
    await runPage(activeJob, units);
  }

  function blocked(settings) {
    return settings.blocklist
      ?.split(/[\n,]/)
      .map((s) => s.trim())
      .some((d) => d && (location.hostname === d || location.hostname.endsWith('.' + d)));
  }

  /* --------------- In-place paragraph refinement & Selection ---------- */

  async function refineUnitInPlace(unit, alsoShowCard = false) {
    const ui = ensureUI();
    const settings = state.settings;
    if (!settings) return;
    if (!settings.hasKey) {
      ui.showCard('设置云端精译', '在「云端设置」中填写你的 DeepSeek / OpenAI / Ollama 等模型 API Key 后，即可对重点段落一键原地精译。日常阅读可直接免费使用内置离线翻译。', '');
      return;
    }
    const plainPreview = unit.text.replace(/\{\{(\d+)\}\}/g, (_, i) => unit.tokens[i]?.code || '');
    if (unit.box) unit.box.dataset.aiwtRefining = '1';
    if (alsoShowCard) {
      ui.showCard('段落精译 · ' + settings.cloudName, '精译中…', plainPreview, null, {
        query: plainPreview,
        refine: true
      });
    } else {
      ui.toast('✨ 正在调用云端 AI 原地精译…', 2000);
    }

    try {
      const res = await chrome.runtime.sendMessage({
        type: 'translateOne',
        text: unit.text
      });
      if (res?.error) throw Error(res.error);
      const refined = res?.text || '';
      if (unit.box && unit.box.isConnected) {
        reader.render(unit.box, refined, unit.tokens);
        unit.box.dataset.aiwtRefined = '1';
        delete unit.box.dataset.aiwtRefining;
        unit.refined = true;
        unit.translatedText = refined;
      }
      if (alsoShowCard) {
        const cleanOut = unit.box ? unit.box.textContent : refined.replace(/\{\{(\d+)\}\}/g, '');
        ui.showCard('段落精译 · ' + settings.cloudName, cleanOut, plainPreview, null, {
          query: plainPreview,
          refine: true
        });
      } else {
        ui.toast('✨ 已完成云端 AI 原地精译');
      }
    } catch (err) {
      if (unit.box) delete unit.box.dataset.aiwtRefining;
      if (alsoShowCard) {
        ui.showCard('精译未完成', err.message, plainPreview);
      } else {
        ui.toast('精译失败：' + err.message, 3200);
      }
    }
  }

  let selectionJob;
  let streamPortCleanup = null;

  function streamTranslateViaPort(text, targetLang, onUpdate) {
    return new Promise((resolve, reject) => {
      const port = chrome.runtime.connect({ name: 'aiwt-stream' });
      let finished = false;
      const cleanup = () => {
        if (finished) return;
        finished = true;
        try {
          port.disconnect();
        } catch {
          /* ignore */
        }
      };
      streamPortCleanup = () => {
        cleanup();
        reject(Error('已取消'));
      };
      port.onMessage.addListener((msg) => {
        if (msg.text !== undefined) onUpdate(msg.text);
        if (msg.done) {
          streamPortCleanup = null;
          cleanup();
          if (msg.error) reject(Error(msg.error));
          else resolve(msg.text || '');
        }
      });
      port.onDisconnect.addListener(() => {
        if (!finished) {
          finished = true;
          streamPortCleanup = null;
          reject(Error('连接已断开'));
        }
      });
      port.postMessage({ id: 1, text, targetLang });
    });
  }

  async function translateSelection(text, refine = false, rect = null, overrideTargetLang = '') {
    const ui = ensureUI();
    const settings = state.settings;
    if (!settings || blocked(settings) || !text?.trim()) return;
    selectionJob?.controller.abort();
    streamPortCleanup?.();
    const generation = ++cardGeneration;
    const effectiveTarget = overrideTargetLang || settings.targetLang || '简体中文';

    if (!refine && settings.engine === 'fast' && !settings.hasFastKey) {
      ui.showCard('设置在线快译', '请在「翻译 → 在线快译」中配置自己的 Azure Translator 资源。', '', rect);
      return;
    }
    if ((refine || settings.engine === 'cloud') && !settings.hasKey) {
      ui.showCard('设置云端翻译', '请在「云端设置」中填写自己的 API Key，再使用云端划词翻译或段落精译。', '', rect);
      return;
    }

    const isSingleWord =
      (refine || settings.engine === 'cloud') &&
      settings.dictMode !== false &&
      /^[A-Za-z][A-Za-z'-]*(?:\s+[A-Za-z][A-Za-z'-]*)?$/.test(text.trim()) &&
      text.trim().length <= 38;
    const title = refine
      ? '段落精译 · ' + settings.cloudName
      : isSingleWord
        ? '词典与语境释义'
        : '划词翻译';

    const display = (body) => {
      if (generation === cardGeneration) {
        ui.showCard(title, body, text, rect, { query: text, refine });
      }
    };
    display('翻译中…');
    let local;
    try {
      let value;
      if (!refine && settings.engine === 'fast') {
        const segments = splitLong(text, 5000);
        const output = [];
        for (const segment of segments) {
          if (generation !== cardGeneration) return;
          const res = await chrome.runtime.sendMessage({
            type: 'fastOne',
            text: segment,
            sourceLang: reader.language(settings.sourceLang || document.documentElement.lang),
            targetCode: reader.language(effectiveTarget)
          });
          if (res.error) throw Error(res.error);
          output.push(res.text);
        }
        value = joinTranslatedParts(output);
        display(value);
      } else if (refine || settings.engine === 'cloud') {
        // For short/medium selections, stream tokens live; if multi-chunk (>5000 chars), run chunked.
        if (text.length <= 4800) {
          value = await streamTranslateViaPort(text, effectiveTarget, (partial) => {
            if (partial) display(partial);
          });
          if (value) display(value);
        } else {
          const segments = splitLong(text, 4800);
          const output = [];
          for (const segment of segments) {
            if (generation !== cardGeneration) return;
            const res = await chrome.runtime.sendMessage({
              type: 'translateOne',
              text: segment,
              targetLang: effectiveTarget
            });
            if (res.error) throw Error(res.error);
            output.push(res.text);
          }
          value = joinTranslatedParts(output);
          display(value);
        }
      } else {
        const customSettings = overrideTargetLang ? { ...settings, targetLang: overrideTargetLang } : settings;
        local = makeJob(customSettings, display, customSettings.engine === 'bundled' ? 'en' : undefined);
        selectionJob = local;
        const translator = await local.session();
        const output = [];
        for (const part of splitLong(text, 5000)) {
          local.controller.signal.throwIfAborted();
          output.push(await translator.translate(part, { signal: local.controller.signal, priority: 'high' }));
        }
        value = joinTranslatedParts(output);
        display(value);
      }
    } catch (e) {
      if (generation === cardGeneration && e.message !== '已取消') {
        ui.showCard('翻译未完成', e.message, text, rect, { query: text, refine });
      }
    } finally {
      local?.controller.abort();
      if (selectionJob === local) selectionJob = null;
    }
  }

  /* --------------------------- Bilingual Export ----------------------- */

  async function handleExport(format = 'md') {
    const ui = ensureUI();
    const exporter = globalThis.AiwtExporter;
    if (!exporter) {
      ui.toast('导出模块未加载，请刷新网页后重试');
      return;
    }
    if (!state.active || !document.querySelector('.aiwt-block')) {
      ui.toast('正在先为当前页生成双语译文，完成后将自动导出…', 3200);
      await toggle('on');
      if (!document.querySelector('.aiwt-block')) return;
    }
    try {
      const res = exporter.exportCurrentPage(format);
      ui.toast(`已导出 ${res.label}`, 2800);
    } catch (err) {
      ui.toast('导出失败：' + err.message, 3200);
    }
  }

  /* --------------------------- Dynamic & Wiring ----------------------- */

  function scheduleDynamic(job) {
    clearTimeout(state.dynTimer);
    state.dynTimer = setTimeout(() => {
      if (activeJob !== job) return;
      if (state.running) {
        job.dirty = true;
        return;
      }
      const known = new Set(state.units.map((u) => u.el));
      const fresh = buildUnits(job.settings).filter((u) => !known.has(u.el));
      if (fresh.length) runPage(job, fresh);
    }, 350);
  }

  function watchDynamic() {
    if (!document.body) return;
    state.observer = new MutationObserver((records) => {
      if (!activeJob?.settings.autoDynamic) return;
      if (
        records.some((r) =>
          Array.from(r.addedNodes).some((n) => n.nodeType === 1 && !n.closest('[data-aiwt],[data-aiwt-ui]'))
        )
      ) {
        scheduleDynamic(activeJob);
      }
    });
    state.observer.observe(document.body, { childList: true, subtree: true });
  }

  let cardGeneration = 0;
  document.addEventListener(
    'contextmenu',
    (e) => {
      contextElement = e.target;
    },
    true
  );

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || !msg.type) return;
    if (msg.type === 'toggle') {
      toggle(msg.force, true);
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'unsnoozeFab') {
      sessionSnoozed = false;
      loadSettings().then((s) => {
        if (!s) return;
        state.settings = s;
        ensureUI().showFab(s.showFab);
      });
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'restore') {
      restore();
      ensureUI().setActive(false);
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'refineParagraph') {
      const el = contextElement?.closest('p,li,td,th,h1,h2,h3,h4,h5,h6,blockquote,div');
      const unit = state.units.find((u) => u.el === el || u.box === contextElement || u.box?.contains(contextElement));
      if (unit && unit.box?.isConnected) {
        refineUnitInPlace(unit, true);
      } else {
        const text = unit
          ? unit.text.replace(/\{\{(\d+)\}\}/g, (_, i) => unit.tokens[i]?.code || '')
          : el?.innerText;
        translateSelection(text, true);
      }
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'translateSelection') {
      translateSelection(msg.text);
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'exportPage') {
      handleExport(msg.format || 'md');
      sendResponse({ ok: true });
      return;
    }
    if (msg.type === 'settingsChanged') {
      loadSettings().then((s) => {
        if (!s) return;
        state.settings = s;
        const ui = ensureUI();
        ui.showFab(s.showFab);
        ui.syncSettings();
      });
      sendResponse({ ok: true });
    }
  });

  document.addEventListener(
    'keydown',
    (e) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (e.key !== 't' && e.key !== 'T') return;
      const t = e.target;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      e.preventDefault();
      toggle();
    },
    true
  );

  (async () => {
    const settings = await loadSettings().catch(() => null);
    if (!settings) return;
    state.settings = settings;
    const ui = ensureUI();
    ui.showFab(!!settings.showFab);
    ui.setActive(false);
    watchDynamic();
  })();
})();
