/**
 * 内容脚本：住在网页里。
 *  - 划词 → 浮动「译」气泡 → 面板里流式显示译文
 *  - 整页翻译 → 收集文本节点 → 分批交给后台 → 双语/替换渲染
 *  - 还原 → 把动过的 DOM 全部恢复
 *
 * 所有 UI 都放在 Shadow DOM 里，避免被站点样式污染，
 * 也和页面的 CSS / JS 完全隔离。
 */

(() => {
  'use strict';

  // 防止重复注入（SPA 重新执行脚本时）
  if (window.__sayaTranslatorLoaded) return;
  window.__sayaTranslatorLoaded = true;

  const IS_TOP = window.top === window.self;
  const MAX_SELECTION = 8000;
  const MAX_NODES = 1500;
  const PORT_NAME = 'saya-translate';

  const SKIP_TAGS = new Set([
    'SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'CODE', 'PRE', 'KBD', 'SAMP', 'VAR',
    'TEXTAREA', 'INPUT', 'SELECT', 'OPTION', 'BUTTON',
    'SVG', 'MATH', 'CANVAS', 'IFRAME', 'OBJECT', 'EMBED', 'VIDEO', 'AUDIO',
    'HEAD', 'TITLE', 'META', 'LINK',
  ]);

  const state = {
    port: null,
    seq: 0,
    pending: new Map(),
    nodes: [],
    applied: [],
    busy: false,
    ui: null,
    lastRect: null,
    settings: {
      autoBubble: true,
      displayMode: 'bilingual',
      targetLang: '简体中文',
    },
  };

  /* ================================================================== */
  /* 设置                                                                */
  /* ================================================================== */

  async function loadSettings() {
    try {
      const { settings } = await chrome.storage.local.get('settings');
      if (settings) {
        state.settings.autoBubble = settings.autoBubble !== false;
        state.settings.displayMode = settings.displayMode === 'replace' ? 'replace' : 'bilingual';
        state.settings.targetLang = settings.targetLang || '简体中文';
      }
    } catch {
      /* 扩展刚更新时可能读不到，用默认值 */
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings?.newValue) {
      const s = changes.settings.newValue;
      state.settings.autoBubble = s.autoBubble !== false;
      state.settings.displayMode = s.displayMode === 'replace' ? 'replace' : 'bilingual';
      state.settings.targetLang = s.targetLang || '简体中文';
    }
  });

  /* ================================================================== */
  /* 与后台的长连接                                                       */
  /* ================================================================== */

  function ensurePort() {
    if (state.port) return state.port;

    const port = chrome.runtime.connect({ name: PORT_NAME });
    port.onMessage.addListener((msg) => {
      const pending = state.pending.get(msg?.requestId);
      if (!pending) return;

      if (msg.type === 'delta') {
        pending.onDelta?.(msg.delta);
      } else if (msg.type === 'chunk') {
        pending.onChunk?.(msg.results || []);
      } else if (msg.type === 'result') {
        pending.result = msg.text || '';
      } else if (msg.type === 'done') {
        state.pending.delete(msg.requestId);
        pending.resolve(pending.result ?? '');
      } else if (msg.type === 'error') {
        state.pending.delete(msg.requestId);
        pending.reject(new Error(msg.message || '翻译失败'));
      }
    });

    port.onDisconnect.addListener(() => {
      state.port = null;
      for (const [, pending] of state.pending) {
        pending.reject(new Error('与后台的连接已断开，刷新页面后再试'));
      }
      state.pending.clear();
    });

    state.port = port;
    return port;
  }

  function request(type, payload, handlers = {}) {
    return new Promise((resolve, reject) => {
      const port = ensurePort();
      const requestId = ++state.seq;
      state.pending.set(requestId, { ...handlers, resolve, reject, result: '' });
      try {
        port.postMessage({ type, requestId, ...payload });
      } catch (err) {
        state.pending.delete(requestId);
        reject(new Error('无法与后台通信：' + (err?.message || err)));
      }
    });
  }

  /* ================================================================== */
  /* UI（Shadow DOM）                                                     */
  /* ================================================================== */

  function ensureUI() {
    if (state.ui) return state.ui;

    const host = document.createElement('div');
    host.id = 'saya-translator-root';
    host.style.cssText = [
      'all: initial',
      'position: fixed',
      'inset: 0',
      'width: 100%',
      'height: 100%',
      'z-index: 2147483647',
      'pointer-events: none',
      'display: block',
    ].join(' !important;') + ' !important;';

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; margin: 0; padding: 0; }
        [hidden] { display: none !important; }

        .bubble {
          position: fixed;
          width: 38px;
          height: 38px;
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          background: linear-gradient(135deg, #7c5cff 0%, #38aaff 100%);
          color: #fff;
          font: 700 18px/1 "Segoe UI", "Microsoft YaHei", sans-serif;
          box-shadow: 0 6px 18px rgba(80, 70, 200, .35);
          cursor: pointer;
          pointer-events: auto;
          user-select: none;
          transition: transform .12s ease;
        }
        .bubble:hover { transform: scale(1.08); }
        .bubble:active { transform: scale(.94); }

        .panel {
          position: fixed;
          width: 400px;
          max-width: calc(100vw - 24px);
          background: #ffffff;
          color: #1f2336;
          border: 1px solid rgba(0, 0, 0, .08);
          border-radius: 14px;
          box-shadow: 0 18px 48px rgba(20, 20, 60, .18);
          font: 400 14px/1.72 "Segoe UI", "Microsoft YaHei", system-ui, sans-serif;
          pointer-events: auto;
          overflow: hidden;
          display: flex;
          flex-direction: column;
          max-height: 60vh;
        }
        .panel-head {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 10px 12px;
          border-bottom: 1px solid rgba(0, 0, 0, .06);
          background: linear-gradient(180deg, #faf9ff, #ffffff);
        }
        .panel-title {
          font-weight: 700;
          font-size: 13px;
          letter-spacing: .02em;
          color: #5b47d6;
        }
        .panel-lang {
          font-size: 11px;
          color: #8a8fa8;
          padding: 1px 7px;
          border-radius: 999px;
          background: #f1eefe;
        }
        .spacer { flex: 1; }
        .icon-btn {
          width: 24px;
          height: 24px;
          border: 0;
          border-radius: 7px;
          background: transparent;
          color: #6b7089;
          font: 400 16px/1 sans-serif;
          cursor: pointer;
        }
        .icon-btn:hover { background: #f0eefc; color: #4a3fc0; }

        .panel-body {
          padding: 12px 14px;
          overflow-y: auto;
          white-space: pre-wrap;
          word-break: break-word;
        }
        .panel-body.loading { color: #9aa0b5; }
        .panel-body.error { color: #d14343; }

        .panel-foot {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 8px 12px;
          border-top: 1px solid rgba(0, 0, 0, .06);
          background: #fcfcff;
          font-size: 11px;
          color: #9aa0b5;
        }
        .link-btn {
          border: 0;
          background: transparent;
          color: #5b47d6;
          font: 500 12px/1 inherit;
          cursor: pointer;
          padding: 4px 6px;
          border-radius: 6px;
        }
        .link-btn:hover { background: #f0eefc; }

        .toast {
          position: fixed;
          right: 18px;
          bottom: 18px;
          max-width: 320px;
          padding: 9px 14px;
          border-radius: 10px;
          background: rgba(30, 32, 48, .92);
          color: #fff;
          font: 400 12.5px/1.5 "Segoe UI", "Microsoft YaHei", sans-serif;
          box-shadow: 0 10px 28px rgba(0, 0, 0, .25);
          pointer-events: none;
        }
        .toast.error { background: rgba(180, 40, 40, .95); }

        @media (prefers-color-scheme: dark) {
          .panel { background: #1d1f2b; color: #e8eaf2; border-color: rgba(255,255,255,.08); }
          .panel-head { background: linear-gradient(180deg, #242636, #1d1f2b); border-bottom-color: rgba(255,255,255,.07); }
          .panel-foot { background: #20222f; border-top-color: rgba(255,255,255,.07); }
          .panel-lang { background: #2f2a52; color: #b9b2ff; }
          .panel-title { color: #a99cff; }
          .icon-btn:hover, .link-btn:hover { background: #2a2c3d; }
        }
      </style>

      <div class="bubble" hidden title="翻译选中文本">译</div>

      <div class="panel" hidden>
        <div class="panel-head">
          <span class="panel-title">Saya 翻译</span>
          <span class="panel-lang"></span>
          <span class="spacer"></span>
          <button class="icon-btn js-close" title="关闭">×</button>
        </div>
        <div class="panel-body"></div>
        <div class="panel-foot">
          <button class="link-btn js-copy">复制</button>
          <span class="spacer"></span>
          <span class="js-hint"></span>
        </div>
      </div>

      <div class="toast" hidden></div>
    `;

    const ui = {
      host,
      shadow,
      bubble: shadow.querySelector('.bubble'),
      panel: shadow.querySelector('.panel'),
      panelBody: shadow.querySelector('.panel-body'),
      panelLang: shadow.querySelector('.panel-lang'),
      hint: shadow.querySelector('.js-hint'),
      toast: shadow.querySelector('.toast'),
    };

    ui.bubble.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const text = window.getSelection()?.toString().trim();
      hideBubble();
      if (text) translateSelection(text);
    });

    ui.shadow.querySelector('.js-close').addEventListener('click', () => {
      ui.panel.hidden = true;
    });

    ui.shadow.querySelector('.js-copy').addEventListener('click', async () => {
      const text = ui.panelBody.textContent || '';
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        setHint('已复制');
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        setHint('已复制');
      }
      setTimeout(() => setHint(''), 1500);
    });

    document.documentElement.appendChild(host);
    state.ui = ui;
    return ui;
  }

  function setHint(text) {
    if (state.ui) state.ui.hint.textContent = text;
  }

  function showBubble(rect) {
    const ui = ensureUI();
    ui.bubble.hidden = false;
    const top = rect.top > 52 ? rect.top - 44 : rect.bottom + 8;
    const left = Math.min(Math.max(8, rect.left + rect.width / 2 - 19), window.innerWidth - 48);
    ui.bubble.style.top = `${Math.max(6, top)}px`;
    ui.bubble.style.left = `${left}px`;
  }

  function hideBubble() {
    if (state.ui) state.ui.bubble.hidden = true;
  }

  function positionPanel(rect) {
    const ui = ensureUI();
    const width = Math.min(400, window.innerWidth - 24);
    const left = Math.min(Math.max(12, rect?.left ?? 20), window.innerWidth - width - 12);
    const preferredTop = rect ? (rect.top > 300 ? rect.top - 60 : rect.bottom + 10) : 40;
    const top = Math.min(Math.max(12, preferredTop), Math.max(12, window.innerHeight - 240));
    ui.panel.style.width = `${width}px`;
    ui.panel.style.left = `${left}px`;
    ui.panel.style.top = `${top}px`;
  }

  function openPanel({ loading = false, text = '', error = '' } = {}) {
    const ui = ensureUI();
    ui.panel.hidden = false;
    ui.panelLang.textContent = state.settings.targetLang;
    ui.panelBody.className = 'panel-body' + (loading ? ' loading' : error ? ' error' : '');
    ui.panelBody.textContent = error || text || (loading ? '翻译中…' : '');
    positionPanel(state.lastRect);
  }

  let toastTimer = null;
  function toast(message, isError = false) {
    const ui = ensureUI();
    ui.toast.hidden = false;
    ui.toast.className = 'toast' + (isError ? ' error' : '');
    ui.toast.textContent = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      ui.toast.hidden = true;
    }, isError ? 5000 : 2200);
  }

  /* ================================================================== */
  /* 划词翻译                                                            */
  /* ================================================================== */

  async function translateSelection(rawText) {
    const text = String(rawText || '').trim();
    if (!text) {
      toast('先选中要翻译的文字', true);
      return;
    }
    if (text.length > MAX_SELECTION) {
      toast(`选中的内容太长（${text.length} 字），请分段翻译`, true);
      return;
    }

    openPanel({ loading: true });
    let acc = '';

    try {
      const result = await request('translate-text', { text }, {
        onDelta: (delta) => {
          acc += delta;
          const ui = ensureUI();
          ui.panelBody.className = 'panel-body';
          ui.panelBody.textContent = acc;
        },
      });
      const finalText = result || acc;
      const ui = ensureUI();
      ui.panelBody.className = 'panel-body';
      ui.panelBody.textContent = finalText || '（没有返回内容）';
    } catch (err) {
      const ui = ensureUI();
      ui.panelBody.className = 'panel-body error';
      ui.panelBody.textContent = err?.message || '翻译失败';
    }
  }

  function onMouseUp(event) {
    if (!state.settings.autoBubble) return;
    if (state.ui && event.target === state.ui.host) return;

    setTimeout(() => {
      const selection = window.getSelection();
      const text = selection?.toString().trim();
      if (!text || !selection.rangeCount) {
        hideBubble();
        return;
      }
      const range = selection.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (!rect || (!rect.width && !rect.height)) return;
      state.lastRect = rect;
      showBubble(rect);
    }, 10);
  }

  function onMouseDown(event) {
    if (state.ui && event.target === state.ui.host) return;
    hideBubble();
  }

  /* ================================================================== */
  /* 整页翻译                                                            */
  /* ================================================================== */

  function collectTextNodes() {
    if (!document.body) return [];
    const nodes = [];

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const raw = node.nodeValue;
        if (!raw || !raw.trim() || raw.trim().length < 2) return NodeFilter.FILTER_REJECT;
        if (/^[\s\d\p{P}\p{S}]+$/u.test(raw)) return NodeFilter.FILTER_REJECT;

        const el = node.parentElement;
        if (!el) return NodeFilter.FILTER_REJECT;
        if (SKIP_TAGS.has(el.tagName)) return NodeFilter.FILTER_REJECT;
        if (el.isContentEditable) return NodeFilter.FILTER_REJECT;
        if (el.closest('[contenteditable="true"], .saya-translation, #saya-translator-root')) {
          return NodeFilter.FILTER_REJECT;
        }

        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') {
          return NodeFilter.FILTER_REJECT;
        }
        if (el.getClientRects().length === 0) return NodeFilter.FILTER_REJECT;

        return NodeFilter.FILTER_ACCEPT;
      },
    });

    let current;
    while ((current = walker.nextNode())) {
      nodes.push(current);
      if (nodes.length >= MAX_NODES) break;
    }
    return nodes;
  }

  function applyResults(results) {
    for (const { index, text } of results) {
      const node = state.nodes[index];
      if (!node || !node.isConnected || !text) continue;
      if (node.__sayaApplied) continue;
      node.__sayaApplied = true;

      if (state.settings.displayMode === 'replace') {
        state.applied.push({ node, mode: 'replace', original: node.nodeValue });
        node.nodeValue = text;
      } else {
        const span = document.createElement('span');
        span.className = 'saya-translation';
        span.textContent = ' ' + text;
        node.parentNode?.insertBefore(span, node.nextSibling);
        state.applied.push({ node, mode: 'bilingual', span });
      }
    }
  }

  function restorePage() {
    for (const item of state.applied) {
      if (item.mode === 'replace') {
        if (item.node.isConnected) item.node.nodeValue = item.original;
      } else if (item.span?.parentNode) {
        item.span.parentNode.removeChild(item.span);
      }
      if (item.node) delete item.node.__sayaApplied;
    }
    state.applied = [];
    state.nodes = [];
  }

  async function translatePage() {
    if (!IS_TOP) return;
    if (state.busy) {
      toast('正在翻译中，等这一轮结束');
      return;
    }

    const nodes = collectTextNodes();
    if (!nodes.length) {
      toast('这个页面没有找到可翻译的文本');
      return;
    }

    state.busy = true;
    state.nodes = nodes;
    const texts = nodes.map((node) => node.nodeValue.replace(/\s+/g, ' ').trim());
    let done = 0;

    toast(`开始翻译 · 共 ${texts.length} 段`);

    try {
      await request('translate-nodes', { texts }, {
        onChunk: (results) => {
          done += results.length;
          applyResults(results);
          toast(`翻译中 ${done}/${texts.length}`);
        },
      });
      toast(`翻译完成 · ${done}/${texts.length} 段`);
    } catch (err) {
      toast(`翻译失败：${err?.message || err}`, true);
    } finally {
      state.busy = false;
    }
  }

  async function togglePage() {
    if (state.applied.length) {
      restorePage();
      toast('已还原原文');
    } else {
      await translatePage();
    }
  }

  /* ================================================================== */
  /* 消息入口                                                            */
  /* ================================================================== */

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg.type !== 'string') return undefined;

    if (msg.type === 'ping') {
      sendResponse({ ok: true, top: IS_TOP });
      return undefined;
    }

    if (msg.type === 'translate-selection') {
      const text = msg.text || window.getSelection()?.toString() || '';
      translateSelection(text);
      sendResponse({ ok: true });
      return undefined;
    }

    if (msg.type === 'translate-page') {
      if (!IS_TOP) {
        sendResponse({ ok: false });
        return undefined;
      }
      translatePage().then(() => sendResponse({ ok: true }));
      return true;
    }

    if (msg.type === 'restore-page') {
      if (IS_TOP) restorePage();
      sendResponse({ ok: true });
      return undefined;
    }

    if (msg.type === 'toggle-page') {
      if (!IS_TOP) {
        sendResponse({ ok: false });
        return undefined;
      }
      togglePage().then(() => sendResponse({ ok: true }));
      return true;
    }

    if (msg.type === 'page:status') {
      sendResponse({ ok: true, translated: state.applied.length, busy: state.busy });
      return undefined;
    }

    return undefined;
  });

  /* ================================================================== */
  /* 启动                                                                */
  /* ================================================================== */

  loadSettings();

  document.addEventListener('mouseup', onMouseUp, true);
  document.addEventListener('mousedown', onMouseDown, true);
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      hideBubble();
      if (state.ui) state.ui.panel.hidden = true;
    }
  }, true);
  window.addEventListener('scroll', hideBubble, true);
})();
