'use strict';

(() => {
  const $ = (id) => document.getElementById(id);
  let docBlocks = [];

  // Pre-fill ArXiv input if opened from a PDF tab with ?url=...
  const params = new URLSearchParams(location.search);
  const fromUrl = params.get('url') || '';
  if (fromUrl) {
    $('arxivInput').value = fromUrl;
  }

  function extractArxivId(input) {
    const raw = String(input || '').trim();
    const m =
      /arxiv\.org\/(?:pdf|abs|html)\/([0-9]{4}\.[0-9]{4,5}(?:v\d+)?|[a-z-]+\/[0-9]{7}(?:v\d+)?)/i.exec(raw) ||
      /^([0-9]{4}\.[0-9]{4,5}(?:v\d+)?)$/.exec(raw);
    return m ? m[1].replace(/\.pdf$/i, '') : '';
  }

  $('openArxivHtml').addEventListener('click', () => {
    const id = extractArxivId($('arxivInput').value);
    if (!id) {
      $('statusText').textContent = '请输入有效的 ArXiv 链接或编号（例如 1706.03762）';
      return;
    }
    chrome.tabs.create({ url: `https://arxiv.org/html/${id}` });
  });

  /**
   * Heal hard line wraps and hyphenated word breaks copied from two-column academic PDFs
   * while keeping real paragraph breaks, headings, bullet lists, and equations intact.
   */
  function healPdfText(raw) {
    const lines = String(raw || '').replace(/\r\n/g, '\n').split('\n');
    const paragraphs = [];
    let cur = '';

    const isStructuralLine = (line) =>
      /^(\s*#{1,6}\s+|\s*[-*•]\s+|\s*\d+[.)]\s+|\s*(?:Abstract|Introduction|Conclusion|References|Figure\s+\d+|Table\s+\d+)\b)/i.test(
        line
      );

    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line) {
        if (cur) {
          paragraphs.push(cur);
          cur = '';
        }
        continue;
      }
      if (isStructuralLine(line)) {
        if (cur) paragraphs.push(cur);
        cur = line;
        continue;
      }
      if (!cur) {
        cur = line;
      } else if (/[a-zA-Z]-$/.test(cur) && /^[a-z]/.test(line)) {
        // Hyphenated word wrap across lines: "atten-" + "tion" -> "attention"
        cur = cur.slice(0, -1) + line;
      } else if (/[.!?。！？:]$/.test(cur) && /^[A-Z0-9"“(\[]/.test(line) && cur.length < 68) {
        // Short line ending with period that looks like a section title
        paragraphs.push(cur);
        cur = line;
      } else {
        cur += ' ' + line;
      }
    }
    if (cur) paragraphs.push(cur);
    return paragraphs.join('\n\n');
  }

  $('healPdfBtn').addEventListener('click', () => {
    $('sourceInput').value = healPdfText($('sourceInput').value);
    $('statusText').textContent = '已修复 PDF 跨行断词与硬换行';
  });

  $('sampleBtn').addEventListener('click', () => {
    $('docTitle').value = 'Attention Is All You Need (节选)';
    $('sourceInput').value = [
      '# Attention Is All You Need',
      '',
      'The dominant sequence transduction models are based on complex recurrent or convolutional neural networks that include an encoder and a decoder. The best performing models also connect the encoder and decoder through an attention mechanism.',
      '',
      'We propose a new simple network architecture, the Transformer, based solely on attention mechanisms, dispensing with recurrence and convolutions entirely. Experiments on two machine translation tasks show these models to be superior in quality while being more parallelizable and requiring significantly less time to train.'
    ].join('\n');
  });

  // File drop & file picker
  const dropzone = $('dropzone');
  const fileInput = $('fileInput');
  dropzone.addEventListener('click', () => fileInput.click());
  dropzone.addEventListener('dragover', (e) => {
    e.preventDefault();
    dropzone.classList.add('drag');
  });
  dropzone.addEventListener('dragleave', () => dropzone.classList.remove('drag'));
  dropzone.addEventListener('drop', (e) => {
    e.preventDefault();
    dropzone.classList.remove('drag');
    const file = e.dataTransfer?.files?.[0];
    if (file) readLocalFile(file);
  });
  fileInput.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (file) readLocalFile(file);
  });

  async function readLocalFile(file) {
    const text = await file.text();
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    $('docTitle').value = file.name.replace(/\.[^.]+$/, '');
    if (ext === 'srt' || ext === 'vtt') {
      // Strip subtitle cue timestamps into clean paragraphs
      const cleaned = text
        .replace(/^WEBVTT.*$/gim, '')
        .replace(/^\d+\s*$/gm, '')
        .replace(/^\d{2}:\d{2}:\d{2}[.,]\d{3}\s*-->\s*\d{2}:\d{2}:\d{2}[.,]\d{3}.*$/gm, '')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      $('sourceInput').value = cleaned;
    } else if (ext === 'html' || ext === 'htm') {
      const doc = new DOMParser().parseFromString(text, 'text/html');
      const paras = Array.from(doc.querySelectorAll('h1,h2,h3,p,li,blockquote'))
        .map((el) => (/^H[1-3]$/.test(el.tagName) ? '# ' + el.textContent.trim() : el.textContent.trim()))
        .filter(Boolean);
      $('sourceInput').value = paras.join('\n\n');
    } else {
      $('sourceInput').value = text;
    }
    $('statusText').textContent = `已载入 ${file.name}`;
  }

  function parseInputSegments(raw) {
    const text = $('autoHealPdf').checked ? healPdfText(raw) : String(raw || '').trim();
    const chunks = text
      .split(/\n{2,}/)
      .map((s) => s.trim())
      .filter(Boolean);
    return chunks.map((chunk) => {
      const hm = /^(#{1,6})\s+([\s\S]+)$/.exec(chunk);
      if (hm) {
        return { type: 'heading', level: hm[1].length, src: hm[2].trim(), trans: '' };
      }
      return { type: 'paragraph', src: chunk, trans: '' };
    });
  }

  function renderBlocks() {
    const out = $('readerOut');
    $('segCount').textContent = `${docBlocks.length} 段`;
    const hasDone = docBlocks.some((b) => b.trans);
    $('exportMdBtn').disabled = !hasDone;
    $('exportHtmlBtn').disabled = !hasDone;
    $('exportPdfBtn').disabled = !hasDone;

    if (!docBlocks.length) return;
    out.innerHTML = '';
    docBlocks.forEach((b, idx) => {
      const row = document.createElement('div');
      row.className = 'seg-pair' + (b.type === 'heading' ? ' heading' : '');
      const srcEl = document.createElement('div');
      srcEl.className = 'src';
      srcEl.textContent = b.src;
      const transEl = document.createElement('div');
      transEl.className = 'trans';
      transEl.textContent = b.trans || '等待翻译…';

      const bar = document.createElement('div');
      bar.className = 'seg-bar';
      const refineBtn = document.createElement('button');
      refineBtn.className = 'mini-btn';
      refineBtn.textContent = '✨ 云端 AI 精译此段';
      refineBtn.addEventListener('click', async () => {
        refineBtn.disabled = true;
        refineBtn.textContent = '精译中…';
        try {
          const res = await chrome.runtime.sendMessage({ type: 'translateOne', text: b.src });
          if (res?.error) throw new Error(res.error === 'NO_API_KEY' ? '请先在扩展「云端设置」中填写自己的 API Key' : res.error);
          b.trans = res.text || b.trans;
          transEl.textContent = b.trans;
          refineBtn.textContent = '✨ 已精译';
        } catch (err) {
          $('statusText').textContent = err.message;
          refineBtn.textContent = '✨ 云端 AI 精译此段';
        } finally {
          refineBtn.disabled = false;
        }
      });
      bar.appendChild(refineBtn);

      row.append(srcEl, transEl, bar);
      out.appendChild(row);
    });
  }

  $('translateDocBtn').addEventListener('click', async () => {
    const raw = $('sourceInput').value.trim();
    if (!raw) {
      $('statusText').textContent = '请先粘贴或导入需要翻译的英文内容';
      return;
    }
    docBlocks = parseInputSegments(raw);
    renderBlocks();

    const btn = $('translateDocBtn');
    btn.disabled = true;
    try {
      const resSettings = await chrome.runtime.sendMessage({ type: 'getSettings' });
      const settings = resSettings?.settings || { engine: 'bundled', targetLang: '简体中文' };

      if (settings.engine === 'cloud' && settings.hasKey) {
        $('statusText').textContent = '正在通过云端 AI 批量翻译…';
        const items = docBlocks.map((b, i) => ({ id: 'd' + i, text: b.src }));
        const res = await chrome.runtime.sendMessage({ type: 'translateBatch', items });
        if (res?.error && !res?.map) throw new Error(res.error);
        docBlocks.forEach((b, i) => {
          b.trans = res.map?.['d' + i] || '（翻译失败）';
        });
        renderBlocks();
      } else if (settings.engine === 'fast' && settings.hasFastKey) {
        $('statusText').textContent = '正在通过在线快译批量翻译…';
        const items = docBlocks.map((b, i) => ({ id: 'd' + i, text: b.src }));
        const res = await chrome.runtime.sendMessage({
          type: 'translateBatch',
          items,
          sourceLang: 'en',
          targetCode: AiwtReader.language(settings.targetLang || '简体中文')
        });
        if (res?.error && !res?.map) throw new Error(res.error);
        docBlocks.forEach((b, i) => {
          b.trans = res.map?.['d' + i] || '';
        });
        renderBlocks();
      } else {
        // Default: Built-in Offline Bergamot WASM batched translation
        $('statusText').textContent = '正在使用内置离线模型批量翻译…';
        for (let i = 0; i < docBlocks.length; i += 4) {
          const slice = docBlocks.slice(i, i + 4);
          const batchRes = await chrome.runtime.sendMessage({
            type: 'bundledBatch',
            items: slice.map((b) => ({ text: b.src, html: false })),
            priority: 'high'
          });
          if (batchRes?.error) throw new Error(batchRes.error);
          (batchRes.texts || []).forEach((t, k) => {
            docBlocks[i + k].trans = t;
          });
          $('statusText').textContent = `离线翻译中 ${Math.min(docBlocks.length, i + slice.length)}/${docBlocks.length}…`;
          renderBlocks();
        }
      }
      $('statusText').textContent = `✔ 已完成全部 ${docBlocks.length} 段双语翻译`;
    } catch (err) {
      $('statusText').textContent = '翻译出错：' + err.message;
    } finally {
      btn.disabled = false;
    }
  });

  async function doStudioExport(format) {
    const meta = {
      title: $('docTitle').value.trim() || '双语阅读文稿',
      url: $('arxivInput').value.trim() || '双语文档工作台',
      date: new Date().toLocaleString('zh-CN', { hour12: false })
    };
    const res = AiwtExporter.exportBlocks(docBlocks, meta, format);
    $('statusText').textContent = `✔ 已导出 ${res.label}`;
  }

  $('exportMdBtn').addEventListener('click', () => doStudioExport('md'));
  $('exportHtmlBtn').addEventListener('click', () => doStudioExport('html'));
  $('exportPdfBtn').addEventListener('click', () => doStudioExport('pdf'));
})();
