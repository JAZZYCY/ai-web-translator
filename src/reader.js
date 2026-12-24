'use strict';

globalThis.AiwtReader = (() => {
  const languages = {
    简体中文: 'zh',
    中文: 'zh',
    繁體中文: 'zh-Hant',
    繁体中文: 'zh-Hant',
    English: 'en',
    日本語: 'ja',
    한국어: 'ko',
    Français: 'fr',
    Deutsch: 'de',
    Español: 'es',
    Русский: 'ru',
    Português: 'pt',
    Italiano: 'it',
    العربية: 'ar'
  };

  const MATH_SELECTOR = [
    'math',
    '.katex',
    '.katex-display',
    '.MathJax',
    '.MathJax_Display',
    '.MathJax_SVG',
    'mjx-container',
    '.ltx_Math',
    '.ltx_equation',
    '.math-inline',
    '.math-display',
    '[role="math"]',
    'span[data-mathml]',
    'span.texhtml'
  ].join(',');

  const FORMAT_TAGS = new Set(['a', 'strong', 'em', 'b', 'i', 'sup', 'sub', 'mark']);

  function language(value) {
    try {
      return Intl.getCanonicalLocales(languages[value] || value)[0];
    } catch {
      return '';
    }
  }

  function extractMathText(node) {
    const tex =
      node.querySelector?.('annotation[encoding*="tex"], script[type^="math/tex"]')?.textContent ||
      node.getAttribute?.('data-latex') ||
      node.getAttribute?.('aria-label') ||
      node.textContent ||
      '';
    return tex.replace(/\s+/g, ' ').trim() || '[formula]';
  }

  function capture(el, skip) {
    const tokens = [];
    const mark = (token) => '{{' + (tokens.push(token) - 1) + '}}';

    // Tokenize inline LaTeX ($...$ or \(...\)) in plain text nodes on academic blogs/papers.
    function tokenizeText(raw) {
      if (!raw || (!raw.includes('$') && !raw.includes('\\('))) return raw;
      return raw.replace(
        /\\\(([^\n]+?)\\\)|(?<![\\$\w])\$(?!\s)([^\n$]{1,120}?)(?<!\s)\$(?!\d)/g,
        (full, parenBody, dollarBody) => {
          const expr = parenBody ?? dollarBody ?? '';
          // Avoid false positives on currency like "$10 and $20": require math syntax or single variable.
          if (dollarBody !== undefined && !/[\\^_{}=<>+\-*/]|[A-Za-z]/.test(expr)) return full;
          if (dollarBody !== undefined && /^\d+(?:[.,]\d+)?\s*[A-Za-z]+/.test(expr)) return full;
          return mark({ code: full, tag: 'span', isLatexText: true });
        }
      );
    }

    function walk(node) {
      if (node.nodeType === Node.TEXT_NODE) return tokenizeText(node.data);
      if (
        node.nodeType !== Node.ELEMENT_NODE ||
        node.matches('[hidden],[data-aiwt-skip],[data-aiwt],[contenteditable]:not([contenteditable=false])')
      ) {
        return '';
      }
      const style = getComputedStyle(node);
      if (style.display === 'none' || style.visibility === 'hidden') return '';

      // Academic formula subtrees (KaTeX, MathJax, ArXiv LaTeXML, MathML) stay atomic & untouched.
      if (node.matches(MATH_SELECTOR)) {
        return mark({
          mathEl: node.cloneNode(true),
          code: extractMathText(node),
          tag: 'span'
        });
      }

      const tag = node.localName;
      if (tag === 'code' || tag === 'kbd' || tag === 'samp' || tag === 'var') {
        return mark({ code: node.textContent, tag });
      }
      if (skip.has(node.tagName)) return '';
      if (tag === 'br') return ' ';

      const format = FORMAT_TAGS.has(tag);
      const start = format
        ? mark({
            tag,
            href: tag === 'a' && /^(https?:|mailto:|\/|#)/i.test(node.getAttribute('href') || '') ? node.href : '',
            target: tag === 'a' ? node.getAttribute('target') || '' : ''
          })
        : '';
      const children = Array.from(node.childNodes, walk).join('');
      return start + children + (format ? mark({ end: tag }) : '');
    }

    return { text: Array.from(el.childNodes, walk).join(''), tokens };
  }

  function escapeHtml(str) {
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function unescapeHtml(str) {
    return String(str)
      .replace(/&quot;/g, '"')
      .replace(/&#39;/g, "'")
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
  }

  /**
   * Convert {{k}} placeholder text into native HTML tags for NMT engines (Bergamot WASM / Azure HTML)
   * that understand HTML tag alignment natively, completely eliminating "{{ 0 }}" placeholder corruption.
   */
  function tokensToHtml(text, tokens = []) {
    const norm = normalizePlaceholders(text);
    if (!tokens.length || !/\{\{\d+\}\}/.test(norm)) {
      return { html: norm, isHtml: false };
    }

    // First pass: match proper nested open..close pairs within this segment.
    const parts = norm.split(/(\{\{\d+\}\})/);
    const openStack = [];
    const pairCloseForOpen = new Map();
    const matchedCloses = new Set();

    for (const piece of parts) {
      const m = /^\{\{(\d+)\}\}$/.exec(piece);
      if (!m) continue;
      const idx = Number(m[1]);
      const tok = tokens[idx];
      if (!tok) continue;
      if (tok.code !== undefined || tok.mathEl) continue;
      if (!tok.end) {
        openStack.push({ idx, tag: tok.tag });
      } else if (openStack.length && openStack.at(-1).tag === tok.end) {
        const opened = openStack.pop();
        pairCloseForOpen.set(opened.idx, idx);
        matchedCloses.add(idx);
      }
    }

    let html = '';
    for (const piece of parts) {
      const m = /^\{\{(\d+)\}\}$/.exec(piece);
      if (!m) {
        html += escapeHtml(piece);
        continue;
      }
      const idx = Number(m[1]);
      const tok = tokens[idx];
      if (!tok) continue;
      if (pairCloseForOpen.has(idx)) {
        const closeIdx = pairCloseForOpen.get(idx);
        const safeTag = tok.tag === 'a' ? 'a' : 'b';
        html += `<${safeTag} data-o="${idx}" data-c="${closeIdx}">`;
      } else if (matchedCloses.has(idx)) {
        const safeTag = tok.end === 'a' ? 'a' : 'b';
        html += `</${safeTag}>`;
      } else {
        html += `<img data-a="${idx}">`;
      }
    }
    return { html, isHtml: true };
  }

  function htmlToTokens(rawHtml) {
    if (!rawHtml || !rawHtml.includes('<')) return unescapeHtml(rawHtml || '');
    const stack = [];
    let out = '';
    const re = /<(\/?)(a|b|span|img)\b([^>]*)>/gi;
    let last = 0;
    let m;
    while ((m = re.exec(rawHtml))) {
      out += unescapeHtml(rawHtml.slice(last, m.index));
      last = re.lastIndex;
      const isClose = m[1] === '/';
      const tag = m[2].toLowerCase();
      const attrs = m[3] || '';
      if (tag === 'img') {
        const a = /data-a="(\d+)"/i.exec(attrs);
        if (a) out += `{{${a[1]}}}`;
        continue;
      }
      if (!isClose) {
        const o = /data-o="(\d+)"/i.exec(attrs);
        const c = /data-c="(\d+)"/i.exec(attrs);
        if (o && c) {
          out += `{{${o[1]}}}`;
          stack.push(c[1]);
        }
      } else if (stack.length) {
        out += `{{${stack.pop()}}}`;
      }
    }
    out += unescapeHtml(rawHtml.slice(last));
    while (stack.length) out += `{{${stack.pop()}}}`;
    return out;
  }

  function normalizePlaceholders(text) {
    return String(text || '')
      .replace(/｛｛\s*(\d+)\s*｝｝/g, '{{$1}}')
      .replace(/\{\s*\{\s*(\d+)\s*\}\s*\}/g, '{{$1}}');
  }

  function render(box, rawText, tokens = []) {
    const text = normalizePlaceholders(rawText);
    if (!tokens.length) {
      box.textContent = text.replace(/\{\{\d+\}\}/g, '');
      return;
    }

    const fragment = document.createDocumentFragment();
    const stack = [fragment];

    for (const piece of text.split(/(\{\{\d+\}\})/)) {
      const m = /^\{\{(\d+)\}\}$/.exec(piece);
      const parent = stack.at(-1);
      if (!m) {
        if (piece) parent.append(piece);
        continue;
      }
      const index = Number(m[1]);
      const token = tokens[index];
      if (!token) continue;

      if (token.end) {
        // Walk up stack if a nested tag closed slightly out of order; ignore stray closes gracefully.
        for (let s = stack.length - 1; s >= 1; s--) {
          if (stack[s].localName === token.end) {
            stack.length = s;
            break;
          }
        }
      } else if (token.mathEl) {
        parent.append(token.mathEl.cloneNode(true));
      } else if (token.isLatexText) {
        const span = document.createElement('span');
        span.className = 'aiwt-math-tex';
        span.textContent = token.code;
        parent.append(span);
      } else if (token.code !== undefined) {
        const child = document.createElement(token.tag || 'code');
        child.textContent = token.code;
        parent.append(child);
      } else {
        const child = document.createElement(token.tag);
        if (token.href) {
          child.href = token.href;
          if (token.target) child.target = token.target;
          if (token.target === '_blank') child.rel = 'noopener noreferrer';
        }
        parent.append(child);
        stack.push(child);
      }
    }

    // Ensure atomic code/math tokens that the model accidentally omitted are not silently lost if critical,
    // while keeping formatted text intact.
    box.replaceChildren(fragment);
  }

  function bundledSession(pair, signal) {
    if (
      (pair.sourceLanguage && !/^en(?:-|$)/i.test(pair.sourceLanguage)) ||
      !/^zh(?:-Hans(?:-.*)?|-CN|-SG)?$/i.test(pair.targetLanguage)
    ) {
      throw Error('内置模型支持英语译简体中文。要读其他语言，请在翻译方式中选择浏览器本机翻译或在线翻译。');
    }
    return {
      async translate(text, opts = {}) {
        signal.throwIfAborted();
        const tokens = opts.tokens || [];
        const { html, isHtml } = tokensToHtml(text, tokens);
        const result = await chrome.runtime.sendMessage({
          type: 'bundledText',
          text: html,
          html: isHtml,
          priority: opts.priority || 'high'
        });
        signal.throwIfAborted();
        if (!result?.text) throw Error(result?.error || '离线模型未能返回译文。');
        return isHtml ? htmlToTokens(result.text) : result.text;
      },
      async translateBatch(entries, opts = {}) {
        signal.throwIfAborted();
        const encoded = entries.map((entry) => {
          const { html, isHtml } = tokensToHtml(entry.text, entry.tokens || []);
          return { text: html, html: isHtml };
        });
        const result = await chrome.runtime.sendMessage({
          type: 'bundledBatch',
          items: encoded,
          priority: opts.priority || 'normal'
        });
        signal.throwIfAborted();
        if (!Array.isArray(result?.texts)) throw Error(result?.error || '离线模型未能返回批量译文。');
        return result.texts.map((out, i) => (encoded[i].html ? htmlToTokens(out) : out));
      },
      destroy() {}
    };
  }

  async function localSession(pair, signal, message) {
    if (!globalThis.Translator) {
      throw Error('此页面的浏览器本机翻译不可用。请使用支持该功能的桌面 Chrome 或 Edge，或在设置里选择内置离线或云端翻译。');
    }
    if (!pair.sourceLanguage) throw Error('页面未声明源语言。请在翻译设置里选择原文语言，再点击悬浮球。');
    if (!pair.targetLanguage) throw Error('请在设置中选择目标语言，或填写语言代码。');
    if (pair.sourceLanguage === pair.targetLanguage) throw Error('原文与目标语言相同。可在设置里更改原文语言。');
    const status = await Translator.availability(pair);
    if (status === 'unavailable') throw Error('本机暂不支持这个语言组合。请调整语言或选择云端翻译。');
    signal.throwIfAborted();
    if (status !== 'available') message('正在准备本机语言包…', 0);
    const stalled = new AbortController();
    let timer;
    let notice;
    let downloaded = -1;
    const resetTimer = () => {
      clearTimeout(timer);
      clearTimeout(notice);
      if (status !== 'available') {
        notice = setTimeout(() => {
          if (!signal.aborted) message('语言包进度暂未更新，可停止后重试', Math.max(0, Math.round(downloaded * 100)));
        }, 20000);
      }
      timer = setTimeout(() => stalled.abort(), 120000);
    };
    resetTimer();
    try {
      const lifetime = AbortSignal.any([signal, stalled.signal]);
      const creating = Translator.create({
        ...pair,
        signal: lifetime,
        monitor(monitor) {
          monitor.addEventListener('downloadprogress', (event) => {
            if (event.loaded > downloaded && !lifetime.aborted) {
              downloaded = Math.min(1, event.loaded);
              resetTimer();
              const percent = Math.round(downloaded * 100);
              message(percent ? '正在下载语言包 ' + percent + '%' : '等待浏览器下载语言包 · 0%', percent);
            }
          });
        }
      });
      return await new Promise((resolve, reject) => {
        const abort = () => reject(lifetime.reason);
        if (lifetime.aborted) abort();
        else lifetime.addEventListener('abort', abort, { once: true });
        creating
          .then((session) => {
            if (lifetime.aborted) session.destroy();
            else resolve(session);
          }, reject)
          .finally(() => lifetime.removeEventListener('abort', abort));
      });
    } catch (error) {
      if (signal.aborted) throw error;
      throw Error(
        '语言包未就绪（' +
          (stalled.signal.aborted ? '下载无进展' : error.name) +
          '）。请打开扩展设置检查语言包；也可切换为内置离线或在线快译。'
      );
    } finally {
      clearTimeout(timer);
      clearTimeout(notice);
    }
  }

  function cloudConnection(signal, engine) {
    const port = chrome.runtime.connect({ name: 'aiwt-page' });
    const pending = new Map();
    let sequence = 0;
    port.onMessage.addListener(({ id, map, done, failed, error }) => {
      const call = pending.get(id);
      if (!call) return;
      if (map) call.paint(map);
      if (!done) return;
      pending.delete(id);
      if (error) call.reject(Error(error));
      else call.resolve(failed || []);
    });
    const close = () => {
      for (const call of pending.values()) call.reject(Error('翻译连接已结束'));
      pending.clear();
    };
    port.onDisconnect.addListener(close);
    signal.addEventListener(
      'abort',
      () => {
        close();
        port.disconnect();
      },
      { once: true }
    );
    return (items, sourceLang, paint, targetCode) =>
      new Promise((resolve, reject) => {
        signal.throwIfAborted();
        const id = ++sequence;
        pending.set(id, { resolve, reject, paint });
        port.postMessage({ id, items, sourceLang, targetCode, engine });
      });
  }

  return {
    language,
    capture,
    render,
    tokensToHtml,
    htmlToTokens,
    normalizePlaceholders,
    bundledSession,
    localSession,
    cloudConnection
  };
})();
