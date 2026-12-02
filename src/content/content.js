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

  // 目标语言兜底：浏览器是中文就翻成中文，否则跟随浏览器语言（'en' → 'English'）。
  const defaultTargetLang = () => {
    const l = String(chrome.i18n.getUILanguage?.() || navigator.language || 'zh').toLowerCase();
    if (l === 'zh-tw' || l === 'zh-hk' || l.startsWith('zh-hant')) return '繁體中文';
    if (l.startsWith('zh')) return '简体中文';
    const map = { en: 'English', ja: '日本語', ko: '한국어', fr: 'Français', de: 'Deutsch', es: 'Español', ru: 'Русский', pt: 'Português', it: 'Italiano', ar: 'العربية', th: 'ไทย', vi: 'Tiếng Việt' };
    return map[l.split('-')[0]] || 'English';
  };

  // 文案走 _locales（语言由浏览器 UI 决定）；取不到就退回 key，绝不抛错。
  // 内容脚本是经典脚本、不能 import 共享模块，所以这里留一份极小的实现。
  const t = (key, subs) => {
    try {
      return chrome.i18n.getMessage(key, subs) || key;
    } catch {
      return key;
    }
  };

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
    pageEpoch: 0,          // 整页任务世代号：还原时 +1，旧任务的结果全部作废
    pageRequestId: null,
    selectionRequestId: null,
    imageRequestId: null,
    imageBusy: false,
    imageLayer: null,
    imageOverlays: [],     // [{ img, items: [{ node, box }] }]，用于滚动/缩放时重算位置
    blocked: false,        // 命中「不使用插件的网址」：不建 UI、不接快捷键
    autoTranslate: false,  // 命中「按网址 / 按语言自动翻译」
    settings: {
      autoBubble: true,
      displayMode: 'bilingual',
      targetLang: defaultTargetLang(),
      imageTranslate: false,
      imageMaxPerPage: 12,
      imageMinSide: 80,
      imageOverlayOpacity: 0.92,
    },
  };

  /* ================================================================== */
  /* 设置                                                                */
  /* ================================================================== */

  function applySharedSettings(settings) {
    state.settings.autoBubble = settings.autoBubble !== false;
    state.settings.displayMode = settings.displayMode === 'replace' ? 'replace' : 'bilingual';
    state.settings.targetLang = settings.targetLang || defaultTargetLang();
    state.settings.imageTranslate = settings.imageTranslate === true;
    state.settings.imageMaxPerPage = Math.max(1, Number(settings.imageMaxPerPage) || 12);
    state.settings.imageMinSide = Math.max(16, Number(settings.imageMinSide) || 80);
    const opacity = Number(settings.imageOverlayOpacity);
    state.settings.imageOverlayOpacity = Number.isFinite(opacity) ? opacity : 0.92;
  }

  async function loadSettings() {
    try {
      const { settings } = await chrome.storage.local.get('settings');
      if (settings) applySharedSettings(settings);
    } catch {
      /* 扩展刚更新时可能读不到，用默认值 */
    }
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.settings?.newValue) {
      applySharedSettings(changes.settings.newValue);
    }
  });

  /* ================================================================== */
  /* 与后台的长连接                                                       */
  /* ================================================================== */

  function ensurePort() {
    if (state.port) return state.port;

    let port;
    try {
      port = chrome.runtime.connect({ name: PORT_NAME });
    } catch (err) {
      const msg = String(err?.message || err);
      if (/context invalidated/i.test(msg)) {
        throw new Error(t('cErrReloaded'));
      }
      throw new Error(t('cErrNoPort', [msg]));
    }

    port.onMessage.addListener((msg) => {
      const pending = state.pending.get(msg?.requestId);
      if (!pending) return;

      pending.touch?.(); // 有进度就说明后台还活着，把超时窗口往后推

      if (msg.type === 'delta') {
        pending.onDelta?.(msg.delta);
      } else if (msg.type === 'progress') {
        pending.onProgress?.(msg.stage);
      } else if (msg.type === 'chunk') {
        pending.onChunk?.(msg.results || []);
      } else if (msg.type === 'image') {
        pending.onImage?.(msg);
      } else if (msg.type === 'result') {
        pending.result = msg.text || '';
      } else if (msg.type === 'done') {
        state.pending.delete(msg.requestId);
        pending.resolve(pending.result ?? '');
      } else if (msg.type === 'error') {
        state.pending.delete(msg.requestId);
        pending.reject(new Error(msg.message || t('cErrorGeneric')));
      }
    });

    port.onDisconnect.addListener(() => {
      void chrome.runtime.lastError; // 同上：读掉 bfcache 关闭通道产生的 lastError
      state.port = null;
      for (const [, pending] of state.pending) {
        pending.reject(new Error(t('cErrConnect')));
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

      // 后台彻底失联时（SW 被杀、消息丢失），不能让界面永远停在「翻译中」
      // 图片一次要跑好几张，给更宽的窗口
      // 注意：只要还在持续收 chunk / delta，就说明后台还活着，计时器要续期，
      // 否则长文整页翻译（几十批）必然在默认 120s 处被误判超时。
      const budget = Number(handlers.timeoutMs) || 120000;
      let timer = null;
      const arm = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          if (!state.pending.delete(requestId)) return;
          // 通知后台真的停下，别让它在后台跑完所有批次继续计费
          try {
            state.port?.postMessage({ type: 'abort', requestId });
          } catch {
            /* port 已断开 */
          }
          reject(new Error(t('cErrTimeout')));
        }, budget);
      };
      arm();

      const finish = (fn) => (value) => {
        clearTimeout(timer);
        fn(value);
      };

      state.pending.set(requestId, {
        ...handlers,
        resolve: finish(resolve),
        reject: finish(reject),
        result: '',
        touch: arm,
      });
      handlers.onStart?.(requestId);

      try {
        port.postMessage({ type, requestId, ...payload });
      } catch (err) {
        clearTimeout(timer);
        state.pending.delete(requestId);
        reject(new Error(t('cErrNoPort', [String(err?.message || err)])));
      }
    });
  }

  /** 主动取消一条请求：通知后台中断 fetch，并让本地 Promise 立刻结束 */
  function abortRequest(requestId) {
    if (requestId == null) return;

    if (state.selectionRequestId === requestId) state.selectionRequestId = null;
    if (state.pageRequestId === requestId) state.pageRequestId = null;

    try {
      state.port?.postMessage({ type: 'abort', requestId });
    } catch {
      /* port 已断开 */
    }

    const pending = state.pending.get(requestId);
    if (pending) {
      state.pending.delete(requestId);
      pending.reject(new DOMException('已取消', 'AbortError'));
    }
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

      <div class="bubble" hidden title="${t('cBubbleTitle')}">${t('cBubbleLabel')}</div>

      <div class="panel" hidden>
        <div class="panel-head">
          <span class="panel-title">${t('cPanelTitle')}</span>
          <span class="panel-lang"></span>
          <span class="spacer"></span>
          <button class="icon-btn js-close" title="${t('cPanelClose')}">×</button>
        </div>
        <div class="panel-body"></div>
        <div class="panel-foot">
          <button class="link-btn js-copy">${t('cPanelCopy')}</button>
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
      // 关面板就停掉还在跑的请求，别让 token 继续烧
      abortRequest(state.selectionRequestId);
    });

    ui.shadow.querySelector('.js-copy').addEventListener('click', async () => {
      const text = ui.panelBody.textContent || '';
      if (!text) return;
      try {
        await navigator.clipboard.writeText(text);
        setHint(t('cCopied'));
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        setHint(t('cCopied'));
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
    ui.panelBody.textContent = error || text || (loading ? t('cLoading') : '');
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
      toast(t('cToastSelectText'), true);
      return;
    }
    if (text.length > MAX_SELECTION) {
      toast(t('cToastTooLong', [String(text.length)]), true);
      return;
    }

    // 取消上一条还在跑的划词请求，避免两个流交替覆盖面板
    if (state.selectionRequestId != null) {
      abortRequest(state.selectionRequestId);
    }

    openPanel({ loading: true });
    let acc = '';
    let myRequestId = null;

    try {
      const result = await request('translate-text', { text }, {
        onStart: (requestId) => {
          myRequestId = requestId;
          state.selectionRequestId = requestId;
        },
        onProgress: (stage) => {
          if (state.selectionRequestId !== myRequestId || acc) return;
          if (stage === 'thinking') {
            const ui = ensureUI();
            ui.panelBody.className = 'panel-body loading';
            ui.panelBody.textContent = t('cThinking');
          }
        },
        onDelta: (delta) => {
          if (state.selectionRequestId !== myRequestId) return;
          acc += delta;
          const ui = ensureUI();
          ui.panelBody.className = 'panel-body';
          ui.panelBody.textContent = acc;
        },
      });
      if (state.selectionRequestId !== myRequestId) return;
      const finalText = result || acc;
      const ui = ensureUI();
      ui.panelBody.className = 'panel-body';
      ui.panelBody.textContent = finalText || t('cEmptyReply');
    } catch (err) {
      if (state.selectionRequestId !== myRequestId) return;
      const ui = ensureUI();
      if (err?.name === 'AbortError') {
        // 用户自己关掉面板：保留已经流出来的部分，不弹错误
        ui.panelBody.className = 'panel-body';
        ui.panelBody.textContent = acc;
        return;
      }
      ui.panelBody.className = 'panel-body error';
      ui.panelBody.textContent = err?.message || t('cErrorGeneric');
    } finally {
      // 连着划两次时，旧的 finally 不能把新请求的 id 抹掉
      if (state.selectionRequestId === myRequestId) state.selectionRequestId = null;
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
  /* 图片翻译                                                            */
  /* ================================================================== */

  function collectImages() {
    if (!document.body) return [];
    const minSide = state.settings.imageMinSide;
    const maxCount = state.settings.imageMaxPerPage;
    const seen = new Set();
    const list = [];

    for (const img of document.images) {
      if (list.length >= maxCount) break;
      if (img.closest('#saya-translator-root, .saya-image-layer')) continue;

      const src = img.currentSrc || img.src;
      if (!src || /^blob:/i.test(src)) continue;      // blob 属于页面源，后台拿不到
      if (!/^(https?:|data:image\/)/i.test(src)) continue;
      if (seen.has(src)) continue;                    // 同一个图床地址只翻一次

      const rect = img.getBoundingClientRect();
      if (rect.width < minSide || rect.height < minSide) continue;

      const style = getComputedStyle(img);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue;
      if (img.naturalWidth && img.naturalWidth < minSide) continue; // 1px 占位图

      seen.add(src);
      // 只记元素，不记 rect：识别要花几十秒，期间用户可能滚动、页面可能 reflow，
      // 渲染时必须现读位置，否则整层会错位。
      list.push({ src, img });
    }
    return list;
  }

  let imageRepositionRaf = 0;
  let imageListenersBound = false;

  function applyBoxPosition(node, box, rect) {
    const left = rect.left + window.scrollX;
    const top = rect.top + window.scrollY;
    node.style.left = `${left + box.x * rect.width}px`;
    node.style.top = `${top + box.y * rect.height}px`;
    node.style.width = `${Math.max(10, box.w * rect.width)}px`;
    node.style.height = `${Math.max(10, box.h * rect.height)}px`;
    node.style.fontSize = `${Math.max(8, Math.min(22, box.h * rect.height * 0.62))}px`;
  }

  function repositionImageOverlays() {
    imageRepositionRaf = 0;
    if (!state.imageOverlays.length) return;
    for (const entry of state.imageOverlays) {
      const visible = entry.img?.isConnected;
      const rect = visible ? entry.img.getBoundingClientRect() : null;
      const valid = Boolean(rect && rect.width > 0 && rect.height > 0);
      for (const { node, box } of entry.items) {
        if (!valid) {
          node.style.display = 'none';
          continue;
        }
        node.style.display = '';
        applyBoxPosition(node, box, rect);
      }
    }
  }

  function scheduleImageReposition() {
    if (imageRepositionRaf || !state.imageOverlays.length) return;
    imageRepositionRaf = requestAnimationFrame(repositionImageOverlays);
  }

  function bindImageReposition() {
    if (imageListenersBound) return;
    imageListenersBound = true;
    window.addEventListener('resize', scheduleImageReposition, { passive: true });
    window.addEventListener('scroll', scheduleImageReposition, { capture: true, passive: true });
  }

  function unbindImageReposition() {
    if (!imageListenersBound) return;
    imageListenersBound = false;
    window.removeEventListener('resize', scheduleImageReposition);
    window.removeEventListener('scroll', scheduleImageReposition, true);
    if (imageRepositionRaf) {
      cancelAnimationFrame(imageRepositionRaf);
      imageRepositionRaf = 0;
    }
  }

  function ensureImageLayer() {
    if (state.imageLayer?.isConnected) return state.imageLayer;
    const layer = document.createElement('div');
    layer.className = 'saya-image-layer';
    (document.documentElement || document.body).appendChild(layer);
    state.imageLayer = layer;
    return layer;
  }

  function clearImageOverlays() {
    unbindImageReposition();
    state.imageOverlays = [];
    state.imageLayer?.remove();
    state.imageLayer = null;
    document.querySelectorAll('.saya-image-layer').forEach((node) => node.remove());
  }

  /** 把归一化坐标乘回图片在页面上的尺寸，盖在原文字上 */
  function renderImageResult(item, msg) {
    const img = item.img;
    if (!img?.isConnected) return; // 图被移出 DOM 了，画了也没意义
    const rect = img.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const layer = ensureImageLayer();
    const overlayItems = [];

    for (const entry of msg.items || []) {
      const box = entry.box || { x: 0, y: 0, w: 1, h: 1 };
      const node = document.createElement('div');
      node.className = 'saya-image-box';
      node.setAttribute('translate', 'no');
      node.textContent = entry.translation;
      applyBoxPosition(node, box, rect);
      node.style.opacity = String(state.settings.imageOverlayOpacity);
      layer.appendChild(node);
      overlayItems.push({ node, box });
    }

    if (overlayItems.length) {
      state.imageOverlays.push({ img, items: overlayItems });
      bindImageReposition();
    }
  }

  async function translateImages({ force = false } = {}) {
    if (!IS_TOP) return;
    if (state.imageBusy) {
      toast(t('cToastImgBusy'));
      return;
    }

    // 先占位再 await：否则两次快速触发都能穿过上面的检查，同一批图被翻两遍
    state.imageBusy = true;
    try {
      await loadSettings();
      if (!state.settings.imageTranslate && !force) {
        toast(t('cToastImgOff'), true);
        return;
      }

      const images = collectImages();
      if (!images.length) {
        toast(t('cToastImgNone'));
        return;
      }

      // 新一轮开始前清掉上一轮的底板，否则重复跑会一层压一层
      clearImageOverlays();

      let ok = 0;
      let failed = 0;
      toast(t('cToastImgStart', [String(images.length)]));

      await request('translate-images', { images: images.map((item) => item.src), force: true }, {
        timeoutMs: 60000 * Math.min(8, images.length),
        onStart: (requestId) => {
          state.imageRequestId = requestId;
        },
        onImage: (msg) => {
          if (!msg.ok) {
            failed += 1;
            return;
          }
          const item = images[msg.index];
          if (!item) return;
          renderImageResult(item, msg);
          ok += 1;
        },
      });
      toast(failed ? t('cToastImgDoneFailed', [String(ok), String(failed)]) : t('cToastImgDone', [String(ok)]));
    } catch (err) {
      if (err?.name === 'AbortError') return; // 用户还原/取消，不用报错
      toast(t('cToastImgFailed', [String(err?.message || err)]), true);
    } finally {
      state.imageBusy = false;
      state.imageRequestId = null;
    }
  }

  /* ================================================================== */
  /* 整页翻译                                                            */
  /* ================================================================== */

  const SKIP_ANCESTOR_SELECTOR = [
    'code', 'pre', 'kbd', 'samp', 'var', 'svg', 'math',
    '[contenteditable="true"]', '[translate="no"]', '.notranslate',
    '.saya-translation', '#saya-translator-root',
  ].join(', ');

  function collectTextNodes() {
    if (!document.body) return [];
    const nodes = [];
    // 按父元素缓存可见性检查，避免对同一容器下的多个文本节点重复触发布局计算
    const visibilityCache = new WeakMap();

    const isElementVisible = (el) => {
      if (visibilityCache.has(el)) return visibilityCache.get(el);
      const style = getComputedStyle(el);
      const ok = style.display !== 'none'
        && style.visibility !== 'hidden'
        && style.opacity !== '0'
        && el.getClientRects().length > 0;
      visibilityCache.set(el, ok);
      return ok;
    };

    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const raw = node.nodeValue;
        if (!raw || !raw.trim() || raw.trim().length < 2) return NodeFilter.FILTER_REJECT;
        if (/^[\s\d\p{P}\p{S}]+$/u.test(raw)) return NodeFilter.FILTER_REJECT;

        const el = node.parentElement;
        if (!el) return NodeFilter.FILTER_REJECT;
        if (SKIP_TAGS.has(el.tagName)) return NodeFilter.FILTER_REJECT;
        if (el.isContentEditable) return NodeFilter.FILTER_REJECT;
        if (el.closest(SKIP_ANCESTOR_SELECTOR)) return NodeFilter.FILTER_REJECT;
        if (!isElementVisible(el)) return NodeFilter.FILTER_REJECT;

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

      try {
        if (state.settings.displayMode === 'replace') {
          state.applied.push({ node, mode: 'replace', original: node.nodeValue });
          node.nodeValue = text;
        } else {
          const span = document.createElement('span');
          span.className = 'saya-translation';
          span.setAttribute('translate', 'no');
          span.textContent = ' ' + text;
          node.parentNode?.insertBefore(span, node.nextSibling);
          state.applied.push({ node, mode: 'bilingual', span });
        }
      } catch {
        // SPA 框架在异步翻译期间可能已经卸载了节点，忽略即可
      }
    }
  }

  function restorePage() {
    // 作废进行中的整页任务：之后到达的 chunk 会被世代号丢掉
    state.pageEpoch++;
    if (state.pageRequestId != null) abortRequest(state.pageRequestId);
    if (state.imageRequestId != null) abortRequest(state.imageRequestId);
    clearImageOverlays();
    state.busy = false;

    for (const item of state.applied) {
      try {
        if (item.mode === 'replace') {
          if (item.node?.isConnected) item.node.nodeValue = item.original;
        } else if (item.span?.isConnected && item.span.parentNode) {
          item.span.parentNode.removeChild(item.span);
        }
      } catch {
        /* 节点已被页面框架移除 */
      }
      if (item.node) delete item.node.__sayaApplied;
    }
    state.applied = [];
    state.nodes = [];
  }

  async function translatePage() {
    if (!IS_TOP) return;
    if (state.busy) {
      toast(t('cToastBusy'));
      return;
    }

    // 已经插入译文的节点不再送一次，否则第二次点会重复请求、还显示假的完成数
    const nodes = collectTextNodes().filter((node) => !node.__sayaApplied);
    if (!nodes.length) {
      toast(state.applied.length ? t('cToastAlready') : t('cToastEmptyPage'));
      return;
    }

    const epoch = ++state.pageEpoch;
    state.busy = true;
    state.nodes = nodes;
    const texts = nodes.map((node) => node.nodeValue.replace(/\s+/g, ' ').trim());
    let done = 0;

    toast(t('cToastStart', [String(texts.length)]));

    try {
      await request('translate-nodes', { texts }, {
        onStart: (requestId) => {
          state.pageRequestId = requestId;
        },
        onChunk: (results) => {
          if (epoch !== state.pageEpoch) return; // 已被「还原」废弃
          done += results.length;
          applyResults(results);
          toast(t('cToastProgress', [String(done), String(texts.length)]));
        },
      });
      if (epoch === state.pageEpoch) {
        toast(t('cToastDone', [String(done), String(texts.length)]));
        // 文本先落地，图片慢一点；开关关着就完全不动
        if (state.settings.imageTranslate) translateImages().catch(() => {});
      }
    } catch (err) {
      if (epoch !== state.pageEpoch) return; // 用户点了还原，静默收场
      toast(t('cErrTranslate', [String(err?.message || err)]), true);
    } finally {
      if (epoch === state.pageEpoch) {
        state.busy = false;
        state.pageRequestId = null;
      }
    }
  }

  async function togglePage() {
    if (state.applied.length) {
      restorePage();
      toast(t('cToastRestored'));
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
      sendResponse({ ok: true, top: IS_TOP, blocked: state.blocked });
      return undefined;
    }

    if (state.blocked) {
      // 站点在禁用名单里：所有操作静默拒绝，只在顶层提示一次
      if (IS_TOP && msg.type !== 'page:status') toast(t('cToastBlocked'), true);
      sendResponse({ ok: false, blocked: true });
      return undefined;
    }

    if (msg.type === 'translate-selection') {
      // 快捷键会被广播到所有 frame：没有选区的 frame 一律安静退出，
      // 否则每个 iframe 都会弹一次「先选中文字」并建一份无用的 Shadow DOM。
      const text = (msg.text || window.getSelection()?.toString() || '').trim();
      if (!text) {
        if (IS_TOP && window.length === 0) toast(t('cToastSelectText'), true);
        sendResponse({ ok: false });
        return undefined;
      }
      translateSelection(text).catch(() => {});
      sendResponse({ ok: true });
      return undefined;
    }

    if (msg.type === 'translate-page') {
      if (!IS_TOP) {
        sendResponse({ ok: false });
        return undefined;
      }
      // 立即回包，popup 不用干等整页翻完
      translatePage().catch(() => {});
      sendResponse({ ok: true });
      return undefined;
    }

    if (msg.type === 'restore-page') {
      if (IS_TOP) restorePage();
      sendResponse({ ok: true });
      return undefined;
    }

    if (msg.type === 'translate-images') {
      if (!IS_TOP) {
        sendResponse({ ok: false });
        return undefined;
      }
      translateImages({ force: true }).catch(() => {});
      sendResponse({ ok: true });
      return undefined;
    }

    if (msg.type === 'toggle-page') {
      if (!IS_TOP) {
        sendResponse({ ok: false });
        return undefined;
      }
      togglePage().catch(() => {});
      sendResponse({ ok: true });
      return undefined;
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

  async function boot() {
    let decision = { blocked: false, autoTranslate: false };
    try {
      decision = await chrome.runtime.sendMessage({
        type: 'rules:decide',
        url: location.href,
        lang: document.documentElement.lang || '',
      }) || decision;
    } catch {
      /* 后台还没醒或扩展刚更新，按「不拦、不自动」处理 */
    }

    state.blocked = decision.blocked === true;
    state.autoTranslate = decision.autoTranslate === true;

    // 禁用站点：连 UI 都不建，用户不会被打扰
    if (state.blocked) return;

    document.addEventListener('mouseup', onMouseUp, true);
    document.addEventListener('mousedown', onMouseDown, true);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        hideBubble();
        if (state.ui && !state.ui.panel.hidden) {
          state.ui.panel.hidden = true;
          abortRequest(state.selectionRequestId);
        }
      }
    }, true);
    window.addEventListener('scroll', hideBubble, true);

    // 命中「自动翻译」规则：等页面稍微稳一点再动手，别和站点自己的渲染抢
    if (state.autoTranslate && IS_TOP) {
      setTimeout(() => {
        if (!state.applied.length && !state.busy) translatePage().catch(() => {});
      }, 800);
    }
  }

  boot();
})();
