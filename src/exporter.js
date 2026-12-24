'use strict';

/**
 * AI Web Translator — High-Fidelity Bilingual Document Exporter
 * Preserves headings, links, bold/italic, inline code, fenced code blocks,
 * KaTeX/MathJax LaTeX annotations, lists, and tables into:
 *   1. Markdown (.md)
 *   2. Standalone Interactive Bilingual HTML (.html, stacked & side-by-side column views)
 *   3. Print-ready Academic Bilingual PDF (via clean print view)
 */

globalThis.AiwtExporter = (() => {
  const MATH_SEL =
    'math,.katex,.katex-display,.MathJax,.MathJax_Display,mjx-container,.ltx_Math,.ltx_equation,[role="math"]';

  function norm(s) {
    return String(s || '')
      .replace(/[\s\u00a0]+/g, ' ')
      .trim();
  }

  function escapeHtml(s) {
    return String(s || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function extractLatex(node) {
    const tex =
      node.querySelector?.('annotation[encoding*="tex"], script[type^="math/tex"]')?.textContent ||
      node.getAttribute?.('data-latex') ||
      '';
    if (tex.trim()) return tex.trim();
    return norm(node.textContent);
  }

  // Convert an inline DOM subtree to Markdown while skipping injected .aiwt-block nodes.
  function inlineToMarkdown(root) {
    function walk(node) {
      if (node.nodeType === Node.TEXT_NODE) {
        return node.data.replace(/[\s\u00a0]+/g, ' ');
      }
      if (node.nodeType !== Node.ELEMENT_NODE) return '';
      if (node.classList?.contains('aiwt-block') || node.hasAttribute('data-aiwt-ui')) return '';
      if (node.hidden && !node.hasAttribute('data-aiwt-original')) return '';

      // Unwrap mode="only" hidden original wrapper so exports ALWAYS contain both languages!
      if (node.hasAttribute('data-aiwt-original')) {
        return Array.from(node.childNodes, walk).join('');
      }

      if (node.matches(MATH_SEL)) {
        const tex = extractLatex(node);
        return tex ? `$${tex}$` : '';
      }

      const tag = node.localName;
      if (tag === 'br') return '\n';
      if (tag === 'code' || tag === 'kbd' || tag === 'samp') {
        const c = node.textContent || '';
        return c.includes('`') ? '`` ' + c + ' ``' : '`' + c + '`';
      }
      const inner = Array.from(node.childNodes, walk).join('');
      if (!inner.trim()) return inner;
      if (tag === 'a') {
        const href = node.href || '';
        return /^(https?:|mailto:)/i.test(href) ? `[${inner.trim()}](${href})` : inner;
      }
      if (tag === 'strong' || tag === 'b') return `**${inner.trim()}**`;
      if (tag === 'em' || tag === 'i') return `*${inner.trim()}*`;
      return inner;
    }
    return walk(root).replace(/[ \t]+/g, ' ').trim();
  }

  function findTranslationFor(el) {
    // 1. Inside el (e.g. headings, li, td, blockquote, flex/grid items)
    const inside = Array.from(el.children || []).find((c) => c.classList?.contains('aiwt-block'));
    if (inside && !inside.hasAttribute('data-aiwt-error')) {
      return inlineToMarkdownTranslation(inside);
    }
    // 2. Immediately following sibling
    const next = el.nextElementSibling;
    if (next && next.classList?.contains('aiwt-block') && !next.hasAttribute('data-aiwt-error')) {
      return inlineToMarkdownTranslation(next);
    }
    return '';
  }

  function inlineToMarkdownTranslation(box) {
    function walk(node) {
      if (node.nodeType === Node.TEXT_NODE) return node.data;
      if (node.nodeType !== Node.ELEMENT_NODE) return '';
      if (node.matches(MATH_SEL)) {
        const tex = extractLatex(node);
        return tex ? `$${tex}$` : '';
      }
      const tag = node.localName;
      if (tag === 'code' || tag === 'kbd' || tag === 'samp') return '`' + (node.textContent || '') + '`';
      const inner = Array.from(node.childNodes, walk).join('');
      if (tag === 'a' && /^(https?:|mailto:)/i.test(node.href || '')) return `[${inner.trim()}](${node.href})`;
      if (tag === 'strong' || tag === 'b') return `**${inner.trim()}**`;
      if (tag === 'em' || tag === 'i') return `*${inner.trim()}*`;
      return inner;
    }
    return walk(box).replace(/[ \t]+/g, ' ').trim();
  }

  function findContentRoot(doc = document) {
    const candidates = [
      '.ltx_page_main',
      'article',
      '[role="main"]',
      'main',
      '.post-content',
      '.article-content',
      '.markdown-body',
      '.page'
    ];
    for (const sel of candidates) {
      const el = doc.querySelector(sel);
      if (el && el.querySelectorAll('.aiwt-block, p, h1, h2').length >= 2) return el;
    }
    return doc.body;
  }

  function collectStructuredBlocks(doc = document) {
    const root = findContentRoot(doc);
    const blocks = [];
    const visited = new WeakSet();

    function walk(el) {
      if (!el || visited.has(el)) return;
      if (el.classList?.contains('aiwt-block') || el.hasAttribute('data-aiwt-ui')) return;
      if (/^(SCRIPT|STYLE|NOSCRIPT|NAV|FOOTER|SVG|BUTTON)$/.test(el.tagName)) return;

      const tag = el.tagName;

      // Display Equation
      if (el.matches('.katex-display,.MathJax_Display,mjx-container[display="true"],.ltx_equation')) {
        visited.add(el);
        const tex = extractLatex(el);
        if (tex) blocks.push({ type: 'math', src: tex });
        return;
      }

      // Fenced Code Block
      if (tag === 'PRE') {
        visited.add(el);
        const codeEl = el.querySelector('code') || el;
        const cls = (codeEl.className || '') + ' ' + (el.className || '');
        const langMatch = /language-([a-z0-9_+-]+)/i.exec(cls);
        const code = (codeEl.textContent || '').replace(/\n+$/, '');
        if (code.trim()) {
          blocks.push({ type: 'code', lang: langMatch ? langMatch[1] : '', src: code });
        }
        return;
      }

      // Table
      if (tag === 'TABLE') {
        visited.add(el);
        const rows = [];
        el.querySelectorAll('tr').forEach((tr) => {
          const cells = [];
          tr.querySelectorAll('th,td').forEach((cell) => {
            const src = inlineToMarkdown(cell);
            const trans = findTranslationFor(cell);
            cells.push({ src, trans, isHeader: cell.tagName === 'TH' });
          });
          if (cells.length) rows.push(cells);
        });
        if (rows.length) blocks.push({ type: 'table', rows });
        return;
      }

      // Lists
      if (tag === 'UL' || tag === 'OL') {
        visited.add(el);
        const ordered = tag === 'OL';
        const items = [];
        Array.from(el.children).forEach((li) => {
          if (li.tagName !== 'LI') return;
          const src = inlineToMarkdown(li);
          const trans = findTranslationFor(li);
          if (src || trans) items.push({ src, trans });
        });
        if (items.length) blocks.push({ type: 'list', ordered, items });
        return;
      }

      // Headings
      if (/^H[1-6]$/.test(tag)) {
        visited.add(el);
        const level = Number(tag[1]);
        const src = inlineToMarkdown(el);
        const trans = findTranslationFor(el);
        if (src) blocks.push({ type: 'heading', level, src, trans });
        return;
      }

      // Leaf translated blocks (P, BLOCKQUOTE, leaf DIV, etc.)
      if (el.hasAttribute('data-aiwt-done')) {
        visited.add(el);
        const src = inlineToMarkdown(el);
        const trans = findTranslationFor(el);
        if (src || trans) {
          blocks.push({
            type: tag === 'BLOCKQUOTE' ? 'quote' : 'paragraph',
            src,
            trans
          });
        }
        return;
      }

      for (const child of el.children || []) walk(child);
    }

    walk(root);
    return blocks;
  }

  function buildMarkdown(meta, blocks) {
    const lines = [
      `# ${meta.title}`,
      '',
      `> 原文链接：${meta.url || '本地文档'}  `,
      `> 导出时间：${meta.date} · 由 AI Web Translator 生成双语对照`,
      '',
      '---',
      ''
    ];

    for (const b of blocks) {
      if (b.type === 'heading') {
        const hashes = '#'.repeat(Math.min(6, Math.max(1, b.level)));
        lines.push(`${hashes} ${b.src}`);
        if (b.trans && b.trans !== b.src) {
          lines.push(`**${b.trans}**`);
        }
        lines.push('');
      } else if (b.type === 'paragraph') {
        if (b.src) lines.push(b.src);
        if (b.trans) lines.push('', `> ${b.trans.replace(/\n/g, '\n> ')}`);
        lines.push('');
      } else if (b.type === 'quote') {
        if (b.src) lines.push(`> *${b.src.replace(/\n/g, '\n> ')}*`);
        if (b.trans) lines.push(`> ${b.trans.replace(/\n/g, '\n> ')}`);
        lines.push('');
      } else if (b.type === 'code') {
        lines.push('```' + (b.lang || ''), b.src, '```', '');
      } else if (b.type === 'math') {
        lines.push('$$', b.src, '$$', '');
      } else if (b.type === 'list') {
        b.items.forEach((it, idx) => {
          const prefix = b.ordered ? `${idx + 1}. ` : '- ';
          lines.push(`${prefix}${it.src}`);
          if (it.trans) lines.push(`  - ${it.trans}`);
        });
        lines.push('');
      } else if (b.type === 'table' && b.rows.length) {
        const colCount = Math.max(...b.rows.map((r) => r.length));
        const fmtCell = (c) => {
          if (!c) return '';
          const combined = c.trans && c.trans !== c.src ? `${c.src} <br> ${c.trans}` : c.src;
          return combined.replace(/\|/g, '\\|').replace(/\n/g, ' ');
        };
        const firstRow = Array.from({ length: colCount }, (_, i) => fmtCell(b.rows[0][i]));
        lines.push('| ' + firstRow.join(' | ') + ' |');
        lines.push('| ' + Array.from({ length: colCount }, () => '---').join(' | ') + ' |');
        for (let r = 1; r < b.rows.length; r++) {
          const rowCells = Array.from({ length: colCount }, (_, i) => fmtCell(b.rows[r][i]));
          lines.push('| ' + rowCells.join(' | ') + ' |');
        }
        lines.push('');
      }
    }
    return lines.join('\n');
  }

  function renderMdInlineToHtml(mdText) {
    return escapeHtml(mdText)
      .replace(/`([^`]+)`/g, '<code>$1</code>')
      .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
      .replace(/\*([^*]+)\*/g, '<em>$1</em>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
  }

  function buildStandaloneHtml(meta, blocks, autoPrint = false) {
    const bodyParts = blocks
      .map((b) => {
        if (b.type === 'heading') {
          const tag = 'h' + Math.min(6, Math.max(1, b.level));
          return `<div class="pair heading-pair"><${tag} class="src">${renderMdInlineToHtml(b.src)}</${tag}>${
            b.trans ? `<div class="trans heading-trans">${renderMdInlineToHtml(b.trans)}</div>` : ''
          }</div>`;
        }
        if (b.type === 'paragraph' || b.type === 'quote') {
          const cls = b.type === 'quote' ? 'pair quote-pair' : 'pair';
          return `<div class="${cls}"><div class="src">${renderMdInlineToHtml(b.src)}</div>${
            b.trans ? `<div class="trans">${renderMdInlineToHtml(b.trans)}</div>` : ''
          }</div>`;
        }
        if (b.type === 'code') {
          return `<pre class="code-block"><code>${escapeHtml(b.src)}</code></pre>`;
        }
        if (b.type === 'math') {
          return `<div class="math-block">${escapeHtml(b.src)}</div>`;
        }
        if (b.type === 'list') {
          const tag = b.ordered ? 'ol' : 'ul';
          const lis = b.items
            .map(
              (it) =>
                `<li><div class="src">${renderMdInlineToHtml(it.src)}</div>${
                  it.trans ? `<div class="trans">${renderMdInlineToHtml(it.trans)}</div>` : ''
                }</li>`
            )
            .join('');
          return `<${tag} class="bilingual-list">${lis}</${tag}>`;
        }
        if (b.type === 'table') {
          const trs = b.rows
            .map(
              (row) =>
                '<tr>' +
                row
                  .map((c) => {
                    const cellTag = c.isHeader ? 'th' : 'td';
                    return `<${cellTag}><div class="src">${renderMdInlineToHtml(c.src)}</div>${
                      c.trans ? `<div class="trans">${renderMdInlineToHtml(c.trans)}</div>` : ''
                    }</${cellTag}>`;
                  })
                  .join('') +
                '</tr>'
            )
            .join('');
          return `<div class="table-wrap"><table>${trs}</table></div>`;
        }
        return '';
      })
      .join('\n');

    return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(meta.title)} · 双语对照文稿</title>
<style>
  :root {
    --bg: #faf9f6; --card: #ffffff; --text: #1c2430; --sub: #334155;
    --accent: #2563eb; --line: #e2e8f0; --code-bg: #1e293b; --code-fg: #e2e8f0;
  }
  [data-dark="1"] {
    --bg: #0f141c; --card: #161d27; --text: #e2e8f0; --sub: #94a3b8;
    --accent: #60a5fa; --line: #263244; --code-bg: #0b0f15; --code-fg: #cbd5e1;
  }
  * { box-sizing: border-box; }
  body {
    margin: 0; background: var(--bg); color: var(--text);
    font: 16px/1.75 -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Georgia", serif;
  }
  .toolbar {
    position: sticky; top: 0; z-index: 10;
    display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 10px;
    padding: 10px 24px; background: var(--card); border-bottom: 1px solid var(--line);
    font-family: system-ui, sans-serif; font-size: 13px;
  }
  .toolbar .btns { display: flex; flex-wrap: wrap; gap: 8px; }
  .toolbar button {
    background: transparent; color: var(--text); border: 1px solid var(--line);
    padding: 5px 12px; border-radius: 7px; cursor: pointer; font-size: 12.5px;
  }
  .toolbar button.active, .toolbar button:hover {
    border-color: var(--accent); color: var(--accent);
  }
  main { max-width: 880px; margin: 36px auto 96px; padding: 0 24px; }
  body[data-layout="columns"] main { max-width: 1180px; }
  header.doc-hd { border-bottom: 1px solid var(--line); padding-bottom: 18px; margin-bottom: 28px; }
  header.doc-hd h1 { margin: 0 0 10px; font-size: 30px; line-height: 1.28; }
  header.doc-hd .meta { font-family: system-ui, sans-serif; font-size: 12.5px; color: var(--sub); }
  header.doc-hd .meta a { color: var(--accent); text-decoration: none; }

  .pair { margin-bottom: 20px; }
  .pair .src { color: var(--text); }
  .pair .trans {
    margin-top: 6px; padding-left: 12px;
    border-left: 2.5px solid rgba(37, 99, 235, 0.48);
    color: var(--sub);
  }
  .heading-pair { margin: 32px 0 14px; }
  .heading-pair h1, .heading-pair h2, .heading-pair h3 { margin: 0; line-height: 1.3; }
  .heading-trans { font-weight: 600; color: var(--accent) !important; margin-top: 4px !important; }
  .quote-pair {
    padding: 10px 16px; background: rgba(37,99,235,.04); border-radius: 8px;
  }

  body[data-layout="columns"] .pair {
    display: grid; grid-template-columns: 1fr 1fr; gap: 24px; align-items: start;
  }
  body[data-layout="columns"] .pair .trans { margin-top: 0; }
  body[data-view="trans"] .src { display: none; }
  body[data-view="trans"] .pair { display: block; }
  body[data-view="src"] .trans { display: none; }
  body[data-view="src"] .pair { display: block; }

  pre.code-block {
    background: var(--code-bg); color: var(--code-fg);
    padding: 14px 18px; border-radius: 8px; overflow-x: auto;
    font: 13px/1.6 ui-monospace, "Cascadia Code", Consolas, monospace;
  }
  code {
    font-family: ui-monospace, Consolas, monospace; font-size: 0.9em;
    background: rgba(100,116,139,.14); padding: 1px 5px; border-radius: 4px;
  }
  pre code { background: transparent; padding: 0; }
  .math-block {
    margin: 18px 0; padding: 12px; text-align: center;
    font-family: "Cambria Math", Georgia, serif; background: rgba(100,116,139,.07); border-radius: 6px;
  }
  .bilingual-list { margin: 0 0 20px; padding-left: 22px; }
  .bilingual-list li { margin-bottom: 10px; }
  .bilingual-list li .trans {
    margin-top: 3px; color: var(--sub); font-size: 0.95em;
  }
  .table-wrap { overflow-x: auto; margin: 22px 0; }
  table { width: 100%; border-collapse: collapse; font-size: 14px; font-family: system-ui, sans-serif; }
  th, td { border: 1px solid var(--line); padding: 8px 12px; text-align: left; vertical-align: top; }
  th { background: rgba(100,116,139,.08); }
  td .trans, th .trans { margin-top: 4px; color: var(--sub); font-size: 13px; }

  @media print {
    .toolbar { display: none !important; }
    body { background: #fff; color: #111; font-size: 11.5pt; }
    main { max-width: 100%; margin: 0; padding: 0; }
    .pair, pre, table { break-inside: avoid; }
  }
</style>
</head>
<body data-layout="stacked" data-view="bilingual">
  <div class="toolbar">
    <strong>AI Web Translator · 双语导出文稿</strong>
    <div class="btns">
      <button onclick="document.body.dataset.layout = document.body.dataset.layout === 'columns' ? 'stacked' : 'columns'">切换上下 / 左右双栏</button>
      <button onclick="document.body.dataset.view = 'bilingual'">双语对照</button>
      <button onclick="document.body.dataset.view = 'trans'">仅看译文</button>
      <button onclick="document.body.dataset.view = 'src'">仅看原文</button>
      <button onclick="document.documentElement.dataset.dark = document.documentElement.dataset.dark === '1' ? '0' : '1'">明暗主题</button>
      <button onclick="window.print()">🖨️ 打印 / 存为 PDF</button>
    </div>
  </div>
  <main>
    <header class="doc-hd">
      <h1>${escapeHtml(meta.title)}</h1>
      <div class="meta">
        来源：<a href="${escapeHtml(meta.url)}" target="_blank" rel="noopener">${escapeHtml(meta.url || '本地文稿')}</a>
        · 导出于 ${escapeHtml(meta.date)}
      </div>
    </header>
    ${bodyParts}
  </main>
  ${autoPrint ? '<script>window.addEventListener("load", () => setTimeout(() => window.print(), 250));</script>' : ''}
</body>
</html>`;
  }

  function sanitizeFilename(title) {
    return (
      String(title || 'bilingual-article')
        .replace(/[\\/:*?"<>|]+/g, '-')
        .replace(/\s+/g, '-')
        .slice(0, 68)
        .replace(/^-+|-+$/g, '') || 'bilingual-article'
    );
  }

  function triggerDownload(content, filename, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 15000);
  }

  function exportBlocks(blocks, meta, format = 'md') {
    const slug = sanitizeFilename(meta.title);
    if (format === 'md') {
      const md = buildMarkdown(meta, blocks);
      triggerDownload(md, `${slug}-双语.md`, 'text/markdown;charset=utf-8');
      return { ok: true, label: 'Markdown (.md)', count: blocks.length, content: md };
    }
    if (format === 'html') {
      const html = buildStandaloneHtml(meta, blocks, false);
      triggerDownload(html, `${slug}-双语.html`, 'text/html;charset=utf-8');
      return { ok: true, label: '独立双语网页 (.html)', count: blocks.length, content: html };
    }
    if (format === 'pdf') {
      const html = buildStandaloneHtml(meta, blocks, true);
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const win = window.open(url, '_blank');
      if (!win) {
        triggerDownload(html, `${slug}-打印双语PDF.html`, 'text/html;charset=utf-8');
      }
      setTimeout(() => URL.revokeObjectURL(url), 60000);
      return { ok: true, label: '打印级双语 PDF', count: blocks.length };
    }
    throw new Error('不支持的导出格式: ' + format);
  }

  function exportCurrentPage(format = 'md', doc = document) {
    const blocks = collectStructuredBlocks(doc);
    if (!blocks.length) throw new Error('当前页面没有可导出的双语段落');
    const meta = {
      title: doc.title || '双语阅读文稿',
      url: doc.location?.href || '',
      date: new Date().toLocaleString('zh-CN', { hour12: false })
    };
    return exportBlocks(blocks, meta, format);
  }

  return {
    collectStructuredBlocks,
    buildMarkdown,
    buildStandaloneHtml,
    exportBlocks,
    exportCurrentPage
  };
})();
