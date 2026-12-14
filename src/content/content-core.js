/**
 * 内容脚本 · 核心模块：常量、共享状态、设置加载、与后台的长连接。
 * 由 src/content/content.js 拆分而来（零构建：多个 classic scripts 共享运行时全局词法环境，
 * 共享状态通过 window.__saya 传递，加载顺序见 manifest.json）。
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
    pageActive: false,     // 用户是否处于「整页已翻译」状态（用于控制动态内容自动续翻）
    pageRequestId: null,
    selectionRequestId: null,
    inputRequestId: null,
    imageRequestId: null,
    imageBusy: false,
    imageLayer: null,
    imageOverlays: [],     // [{ img, items: [{ node, box }] }]，用于滚动/缩放时重算位置
    blocked: false,        // 命中「不使用插件的网址」：不建 UI、不接快捷键
    autoTranslate: false,  // 命中「按网址 / 按语言自动翻译」
    settings: {
      autoBubble: true,
      dynamicTranslate: true,
      hoverOriginal: true,
      subtitleTranslate: true,
      subtitleMode: 'bilingual',
      inputTranslate: true,
      inputTargetLang: 'English',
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

  // 提前初始化共享命名空间，确保 applySharedSettings 等回调能安全访问其他模块导出的钩子
  const S = (window.__saya = window.__saya || {});

  function applySharedSettings(settings) {
    state.settings.autoBubble = settings.autoBubble !== false;
    state.settings.dynamicTranslate = settings.dynamicTranslate !== false;
    state.settings.hoverOriginal = settings.hoverOriginal !== false;
    state.settings.subtitleTranslate = settings.subtitleTranslate !== false;
    state.settings.subtitleMode = settings.subtitleMode === 'replace' ? 'replace' : 'bilingual';
    state.settings.inputTranslate = settings.inputTranslate !== false;
    state.settings.inputTargetLang = typeof settings.inputTargetLang === 'string' ? settings.inputTargetLang : 'English';
    state.settings.displayMode = settings.displayMode === 'replace' ? 'replace' : 'bilingual';
    state.settings.targetLang = settings.targetLang || defaultTargetLang();
    state.settings.imageTranslate = settings.imageTranslate === true;
    state.settings.imageMaxPerPage = Math.max(1, Number(settings.imageMaxPerPage) || 12);
    state.settings.imageMinSide = Math.max(16, Number(settings.imageMinSide) || 80);
    const opacity = Number(settings.imageOverlayOpacity);
    state.settings.imageOverlayOpacity = Number.isFinite(opacity) ? Math.min(1, Math.max(0.3, opacity)) : 0.92;
    state.settings.subtitleCacheSig = [
      settings.activeModelId || '',
      settings.sourceLang || '',
      settings.glossary || '',
      settings.extraPrompt || '',
    ].join('\0');
    S.updateImageOverlayOpacity?.();
    if (!state.settings.autoBubble) S.hideBubble?.();
    if (!state.settings.hoverOriginal) S.hideOrigTip?.();
    S.syncSubtitles?.();
    if (!state.settings.dynamicTranslate) {
      S.stopDynamicObserver?.();
    } else if (state.pageActive && !state.blocked) {
      S.startDynamicObserver?.();
    }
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
      S.syncPageRules?.();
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

      if (msg.type === 'warning') {
        pending.onWarning?.(msg.reason);
      } else if (msg.type === 'delta') {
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
    if (state.inputRequestId === requestId) state.inputRequestId = null;
    if (state.pageRequestId === requestId) state.pageRequestId = null;
    if (state.imageRequestId === requestId) state.imageRequestId = null;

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

  // 暴露给其他 content scripts 的共享运行时
  S.state = state;
  S.t = t;
  S.IS_TOP = IS_TOP;
  S.MAX_SELECTION = MAX_SELECTION;
  S.MAX_NODES = MAX_NODES;
  S.SKIP_TAGS = SKIP_TAGS;
  S.PORT_NAME = PORT_NAME;
  S.defaultTargetLang = defaultTargetLang;
  S.loadSettings = loadSettings;
  S.ensurePort = ensurePort;
  S.request = request;
  S.abortRequest = abortRequest;
})();
