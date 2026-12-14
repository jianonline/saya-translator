/**
 * Service Worker：唯一的「大脑」。
 *  - 接收内容脚本的翻译请求（长连接 port，支持流式回传）
 *  - 接收 popup / options 的控制指令
 *  - 注册右键菜单与快捷键
 *  - 读写设置与缓存
 */

import { getSettings, DEFAULT_SETTINGS, resolveApiConfig } from './settings.js';
import { translateOne, translateNodes } from './translator.js';
import { translateImage } from './vision.js';
import { migrateSettings, resolveRoutedApiConfig, resolveVisionApiConfig, isConfigReady } from '../shared/model-config.js';
import { sanitizeSettingsForExport, buildWebdavFileUrl, buildBasicAuthHeader } from '../shared/sync.js';
import { decidePage } from '../shared/rules.js';
import { isPdfUrl } from '../shared/pdf-extract.js';
import { t, detectTargetLang } from '../shared/i18n.js';
import * as cache from './cache.js';

const PORT_NAME = 'saya-translate';

const MENU_SELECTION = 'saya-translate-selection';
const MENU_PAGE = 'saya-translate-page';
const MENU_IMAGES = 'saya-translate-images';
const MENU_RESTORE = 'saya-restore-page';

/* ------------------------------------------------------------------ */
/* 初始化                                                              */
/* ------------------------------------------------------------------ */

function setupMenus() {
  const ignoreErr = () => void chrome.runtime.lastError;
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_SELECTION,
      title: t('menuSelection'),
      contexts: ['selection'],
    }, ignoreErr);
    chrome.contextMenus.create({
      id: MENU_PAGE,
      title: t('menuPage'),
      contexts: ['page'],
    }, ignoreErr);
    chrome.contextMenus.create({
      id: MENU_IMAGES,
      title: t('menuImages'),
      contexts: ['page'],
    }, ignoreErr);
    chrome.contextMenus.create({
      id: MENU_RESTORE,
      title: t('menuRestore'),
      contexts: ['page'],
    }, ignoreErr);
  });
}

chrome.runtime.onInstalled.addListener(async (details) => {
  const stored = await chrome.storage.local.get('settings');
  if (!stored?.settings) {
    // 首次安装：目标语言跟随浏览器 UI 语言；英文浏览器避免输入框默认英译英
    const targetLang = detectTargetLang();
    const inputTargetLang = targetLang === 'English' ? '' : DEFAULT_SETTINGS.inputTargetLang;
    await chrome.storage.local.set({
      settings: { ...DEFAULT_SETTINGS, targetLang, inputTargetLang },
    });
  } else {
    // 老版本升级：迁移成 providers + models，别把老的地址/密钥丢掉
    await chrome.storage.local.set({ settings: migrateSettings(stored.settings) });
  }
  setupMenus();
  console.info('[saya] installed:', details.reason);
});

chrome.runtime.onStartup.addListener(setupMenus);

/* ------------------------------------------------------------------ */
/* 右键菜单 & 快捷键                                                    */
/* ------------------------------------------------------------------ */

/** 向标签页发消息；若内容脚本尚未注入（如安装前已打开的旧标签页），用 scripting 补注入后重试 */
async function sendToTabWithInject(tabId, message, { frameId } = {}) {
  const sendOpts = typeof frameId === 'number' ? { frameId } : undefined;
  try {
    return await chrome.tabs.sendMessage(tabId, message, sendOpts);
  } catch {
    const target = typeof frameId === 'number' ? { tabId, frameIds: [frameId] } : { tabId, allFrames: true };
    try {
      await chrome.scripting.insertCSS({ target, files: ['src/content/content.css'] });
      await chrome.scripting.executeScript({ target, files: ['src/content/content-core.js', 'src/content/content-ui.js', 'src/content/content-images.js', 'src/content/content-page.js', 'src/content/content-subtitles.js'] });
      return await chrome.tabs.sendMessage(tabId, message, sendOpts);
    } catch {
      return undefined;
    }
  }
}

function openPdfReader(pdfUrl) {
  const base = chrome.runtime.getURL('src/pdf/pdf.html');
  const url = pdfUrl ? `${base}?url=${encodeURIComponent(pdfUrl)}` : base;
  chrome.tabs.create({ url });
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  const frameId = typeof info.frameId === 'number' ? info.frameId : 0;

  if (info.menuItemId === MENU_SELECTION) {
    sendToTabWithInject(tab.id, { type: 'translate-selection', text: info.selectionText }, { frameId });
  } else if (info.menuItemId === MENU_PAGE) {
    if (isPdfUrl(tab.url)) {
      openPdfReader(tab.url);
      return;
    }
    sendToTabWithInject(tab.id, { type: 'translate-page' }, { frameId: 0 });
  } else if (info.menuItemId === MENU_IMAGES) {
    sendToTabWithInject(tab.id, { type: 'translate-images' }, { frameId: 0 });
  } else if (info.menuItemId === MENU_RESTORE) {
    sendToTabWithInject(tab.id, { type: 'restore-page' }, { frameId: 0 });
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  if (command === 'translate-selection') {
    sendToTabWithInject(tab.id, { type: 'translate-selection' });
  } else if (command === 'toggle-page-translate') {
    if (isPdfUrl(tab.url)) {
      openPdfReader(tab.url);
      return;
    }
    sendToTabWithInject(tab.id, { type: 'toggle-page' }, { frameId: 0 });
  } else if (command === 'translate-images') {
    sendToTabWithInject(tab.id, { type: 'translate-images' }, { frameId: 0 });
  }
});

/* ------------------------------------------------------------------ */
/* 长连接：内容脚本 <-> 后台                                            */
/* ------------------------------------------------------------------ */

/** port -> AbortController，页面关闭或刷新时中断请求 */
const controllers = new Map();

function safePost(port, payload) {
  try {
    port.postMessage(payload);
  } catch {
    /* 对端已断开 */
  }
}

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== PORT_NAME) return;

  const portController = new AbortController();
  controllers.set(port, portController);

  /** requestId -> AbortController：内容脚本可以只取消某一条请求 */
  const inflight = new Map();

  port.onDisconnect.addListener(() => {
    // 页面进 bfcache 时通道会被关掉；不读一下 lastError 会在控制台刷 Unchecked runtime.lastError
    void chrome.runtime.lastError;
    portController.abort(new DOMException('页面已关闭', 'AbortError'));
    controllers.delete(port);
    inflight.clear();
  });

  port.onMessage.addListener(async (msg) => {
    if (!msg || typeof msg.type !== 'string') return;
    const requestId = msg.requestId;
    const post = (payload) => safePost(port, { requestId, ...payload });

    // 关闭面板 / 还原整页时，内容脚本主动叫停，别让 token 继续烧
    if (msg.type === 'abort') {
      inflight.get(requestId)?.abort(new DOMException('已取消', 'AbortError'));
      inflight.delete(requestId);
      return;
    }

    const controller = new AbortController();
    const onPortAbort = () => controller.abort(portController.signal.reason);
    if (portController.signal.aborted) onPortAbort();
    else portController.signal.addEventListener('abort', onPortAbort, { once: true });
    inflight.set(requestId, controller);

    // 慢模型/视觉模型/非流式长请求耗时较长时定时发送保活帧，避免 MV3 Service Worker 提前休眠断连
    const heartbeat = setInterval(() => post({ type: 'ping' }), 20000);

    try {
      // 读设置也可能失败（配额 / 并发写），放进 try 里，
      // 否则这个监听器会未处理 rejection，内容脚本的 Promise 永远挂着。
      const settings = await getSettings();

      if (msg.type === 'translate-text') {
        const overrides = {};
        if (typeof msg.targetLang === 'string' && msg.targetLang.trim()) {
          overrides.targetLang = msg.targetLang.trim();
        }
        if (msg.stream === false) overrides.stream = false;
        if (msg.bypassCache === true) overrides.bypassCache = true;
        const text = await translateOne(msg.text, settings, {
          signal: controller.signal,
          overrides: Object.keys(overrides).length ? overrides : undefined,
          onDelta: (delta) => post({ type: 'delta', delta }),
          onProgress: (stage) => post({ type: 'progress', stage }),
        });
        post({ type: 'result', text });
        post({ type: 'done' });
      } else if (msg.type === 'translate-nodes') {
        const texts = Array.isArray(msg.texts) ? msg.texts : [];
        const overrides = {};
        if (typeof msg.targetLang === 'string' && msg.targetLang.trim()) {
          overrides.targetLang = msg.targetLang.trim();
        }
        if (msg.bypassCache === true) overrides.bypassCache = true;
        await translateNodes(texts, settings, {
          signal: controller.signal,
          overrides: Object.keys(overrides).length ? overrides : undefined,
          onResults: (results) => post({ type: 'chunk', results }),
          onWarning: (reason) => post({ type: 'warning', reason }),
        });
        post({ type: 'done' });
      } else if (msg.type === 'translate-images') {
        const maxImages = Math.max(1, Math.min(Number(settings.imageMaxPerPage) || 12, 100));
        const images = Array.isArray(msg.images) ? msg.images.slice(0, maxImages) : [];
        const config = resolveVisionApiConfig(settings);
        if (!config) throw new Error(t('bgErrNoModel'));
        if (!config.vision) throw new Error(t('bgErrNoVision'));
        if (!isConfigReady(config)) throw new Error(t('bgErrNoVisionKey'));
        if (!settings.imageTranslate && msg.force !== true) throw new Error(t('bgErrImageOff'));

        const imageController = new AbortController();
        const onOuterImageAbort = () => imageController.abort(controller.signal.reason);
        if (controller.signal.aborted) onOuterImageAbort();
        else controller.signal.addEventListener('abort', onOuterImageAbort, { once: true });

        let cursor = 0;
        let fatalError = null;
        const cacheSettings = { ...settings, ...config };
        // 视觉请求比文本贵，2 并发足够；遇到 401/403/404 立刻中止其余图片避免白烧请求
        const worker = async () => {
          while (cursor < images.length) {
            if (imageController.signal.aborted) return;
            const index = cursor++;
            try {
              const imgKey = cache.cacheKey(`img:${images[index]}`, cacheSettings);
              if (settings.cacheEnabled !== false) {
                const hit = await cache.get(imgKey);
                if (hit) {
                  try {
                    const cached = JSON.parse(hit);
                    if (cached && Array.isArray(cached.items)) {
                      post({
                        type: 'image',
                        index,
                        ok: true,
                        items: cached.items,
                        image: cached.image || {},
                      });
                      continue;
                    }
                  } catch {
                    /* 缓存损坏，忽略重拉 */
                  }
                }
              }

              const result = await translateImage({
                config,
                imageUrl: images[index],
                options: {
                  targetLang: settings.targetLang,
                  sourceLang: settings.sourceLang,
                  glossary: settings.glossary,
                  extraPrompt: settings.extraPrompt,
                },
                signal: imageController.signal,
              });
              const imageMeta = { width: result.image?.width, height: result.image?.height };
              if (settings.cacheEnabled !== false) {
                await cache.put(
                  imgKey,
                  JSON.stringify({ items: result.items, image: imageMeta }),
                  settings.maxCacheEntries
                ).catch(() => {});
              }
              post({
                type: 'image',
                index,
                ok: true,
                items: result.items,
                image: imageMeta,
              });
            } catch (err) {
              if (imageController.signal.aborted || controller.signal.aborted) return;
              if (err?.name === 'LlmError' && (err?.status === 401 || err?.status === 403 || err?.status === 404)) {
                fatalError = err;
                imageController.abort(err);
                return;
              }
              post({ type: 'image', index, ok: false, error: err?.message || String(err) });
            }
          }
        };
        try {
          await Promise.all([worker(), worker()]);
        } finally {
          controller.signal.removeEventListener('abort', onOuterImageAbort);
          await cache.flush().catch(() => {});
        }
        if (fatalError && !controller.signal.aborted) throw fatalError;
        post({ type: 'done' });
      }
    } catch (err) {
      if (err?.name === 'AbortError' || controller.signal.aborted) return;
      post({ type: 'error', message: err?.message || String(err) });
    } finally {
      clearInterval(heartbeat);
      portController.signal.removeEventListener('abort', onPortAbort);
      inflight.delete(requestId);
    }
  });
});

/* ------------------------------------------------------------------ */
/* 供应商的模型列表 / 页面规则决策                                       */
/* ------------------------------------------------------------------ */

function modelsEndpoint(baseUrl) {
  const raw = String(baseUrl || '').trim();
  if (!raw) throw new Error(t('bgErrNoBaseUrl'));
  try {
    const parsed = new URL(raw);
    const cleanPath = parsed.pathname.replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
    parsed.pathname = `${cleanPath}/models`;
    return parsed.toString();
  } catch {
    const base = raw.replace(/\/+$/, '');
    return base.replace(/\/chat\/completions$/i, '') + '/models';
  }
}

async function handleModelsList(msg) {
  const settings = await getSettings();
  const providers = Array.isArray(settings.providers) ? settings.providers : [];
  const active = resolveApiConfig(settings);
  const provider = msg.providerId
    ? providers.find((p) => p.id === msg.providerId)
    : providers.find((p) => p.id === active?.providerId) || providers[0];
  if (!provider) return { ok: false, error: t('bgErrNoProvider') };

  const url = modelsEndpoint(provider.apiBaseUrl);
  const headers = { Accept: 'application/json' };
  if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`;

  let res;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  } catch (err) {
    return { ok: false, error: t('bgErrModelsConnect', [url, String(err?.message || err)]) };
  }

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const hint = res.status === 401 || res.status === 403
      ? t('bgErrModelsAuth')
      : res.status === 404
        ? t('bgErrModelsNotFound')
        : body.slice(0, 120);
    return { ok: false, error: t('bgErrModelsHttp', [String(res.status), hint]) };
  }

  let data;
  try {
    data = await res.json();
  } catch {
    return { ok: false, error: t('bgErrModelsNotJson') };
  }

  const raw = data?.data || data?.models || [];
  const models = [...new Set(
    (Array.isArray(raw) ? raw : [])
      .map((item) => (typeof item === 'string' ? item : item?.id || item?.name))
      .filter((id) => typeof id === 'string' && id.trim())
      .map((id) => id.trim())
  )].sort();

  return models.length
    ? { ok: true, models }
    : { ok: false, error: t('bgErrModelsEmpty') };
}

/* ------------------------------------------------------------------ */
/* 一次性消息：popup / options                                          */
/* ------------------------------------------------------------------ */

async function handleWebdavPush(msg) {
  let fileUrl;
  try {
    fileUrl = buildWebdavFileUrl(msg.url, msg.filename);
  } catch {
    return { ok: false, error: t('bgErrWebdavUrl') };
  }

  const settings = await getSettings();
  const pkg = sanitizeSettingsForExport(settings, { includeKeys: msg.includeKeys === true });
  const headers = { 'Content-Type': 'application/json; charset=utf-8' };
  const auth = buildBasicAuthHeader(msg.username, msg.password);
  if (auth) headers.Authorization = auth;

  let res;
  try {
    res = await fetch(fileUrl, {
      method: 'PUT',
      headers,
      credentials: 'omit',
      body: JSON.stringify(pkg, null, 2),
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    return { ok: false, error: t('bgErrWebdavConnect', [String(err?.message || err)]) };
  }

  if (!res.ok) {
    if (res.status === 401 || res.status === 403) return { ok: false, error: t('bgErrWebdavAuth') };
    if (res.status === 404 || res.status === 409) return { ok: false, error: t('bgErrWebdavDirMissing') };
    return { ok: false, error: t('bgErrWebdavHttp', [String(res.status)]) };
  }
  return { ok: true, updatedAt: pkg.exportedAt };
}

async function handleWebdavPull(msg) {
  let fileUrl;
  try {
    fileUrl = buildWebdavFileUrl(msg.url, msg.filename);
  } catch {
    return { ok: false, error: t('bgErrWebdavUrl') };
  }

  const headers = { Accept: 'application/json' };
  const auth = buildBasicAuthHeader(msg.username, msg.password);
  if (auth) headers.Authorization = auth;

  let res;
  try {
    res = await fetch(fileUrl, {
      method: 'GET',
      headers,
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
    });
  } catch (err) {
    return { ok: false, error: t('bgErrWebdavConnect', [String(err?.message || err)]) };
  }

  if (res.status === 404) return { ok: false, error: t('bgErrWebdavNotFound') };
  if (!res.ok) {
    if (res.status === 401 || res.status === 403) return { ok: false, error: t('bgErrWebdavAuth') };
    return { ok: false, error: t('bgErrWebdavHttp', [String(res.status)]) };
  }
  const content = await res.text();
  return { ok: true, content };
}

async function handleWebdavTest(msg) {
  let fileUrl;
  try {
    fileUrl = buildWebdavFileUrl(msg.url, msg.filename);
  } catch {
    return { ok: false, error: t('bgErrWebdavUrl') };
  }

  const headers = {};
  const auth = buildBasicAuthHeader(msg.username, msg.password);
  if (auth) headers.Authorization = auth;

  let res;
  try {
    res = await fetch(fileUrl, {
      method: 'HEAD',
      headers,
      credentials: 'omit',
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    });
  } catch (err) {
    return { ok: false, error: t('bgErrWebdavConnect', [String(err?.message || err)]) };
  }

  if (res.ok) return { ok: true, exists: true };
  if (res.status === 401 || res.status === 403) return { ok: false, error: t('bgErrWebdavAuth') };
  if (res.status === 404 || res.status === 405) {
    const parsedFileUrl = new URL(fileUrl);
    const dirObj = new URL('./', parsedFileUrl);
    dirObj.search = parsedFileUrl.search;
    const dirUrl = dirObj.toString();
    try {
      const dirRes = await fetch(dirUrl, {
        method: 'OPTIONS',
        headers,
        credentials: 'omit',
        cache: 'no-store',
        signal: AbortSignal.timeout(15000),
      });
      if (dirRes.status === 401 || dirRes.status === 403) return { ok: false, error: t('bgErrWebdavAuth') };
      if (dirRes.status === 404 || dirRes.status === 409) return { ok: false, error: t('bgErrWebdavDirMissing') };
      if (dirRes.ok || dirRes.status === 405) return { ok: true, exists: false };
      return { ok: false, error: t('bgErrWebdavHttp', [String(dirRes.status)]) };
    } catch (err) {
      return { ok: false, error: t('bgErrWebdavConnect', [String(err?.message || err)]) };
    }
  }
  return { ok: false, error: t('bgErrWebdavHttp', [String(res.status)]) };
}

async function handleTest(settings) {
  const started = Date.now();
  try {
    const sample = await translateOne('Hello, world. This is a connection test.', settings, {
      overrides: { cacheEnabled: false, stream: false, timeoutMs: 30000, skipRouting: true },
    });
    return { ok: true, sample, ms: Date.now() - started };
  } catch (err) {
    return { ok: false, error: err?.message || String(err), ms: Date.now() - started };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return;

  if (msg.type === 'options:test' || msg.type === 'test-connection') {
    // 监听器本身不是 async（Chrome 只认同步返回的 true），这里用 Promise 链
    const ready = msg.type === 'options:test' && msg.settings
      ? Promise.resolve(msg.settings)
      : getSettings();
    ready
      .then(handleTest)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err), ms: 0 }));
    return true;
  }

  if (msg.type === 'cache:clear') {
    cache.clear()
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === 'cache:size') {
    cache.stats()
      .then((s) => sendResponse({ ok: true, size: s.size, bytes: s.bytes, maxBytes: s.maxBytes }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === 'cache:trim') {
    const maxEntries = Math.max(100, Math.min(20000, Number(msg.maxEntries) || 2000));
    cache.trim(maxEntries)
      .then((s) => sendResponse({ ok: true, size: s.size, bytes: s.bytes, maxBytes: s.maxBytes }))
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === 'cache:lookup-batch') {
    (async () => {
      const settings = await getSettings();
      if (settings.cacheEnabled === false) return { ok: true, hits: [] };
      const texts = Array.isArray(msg.texts) ? msg.texts : [];
      const targetLang = (typeof msg.targetLang === 'string' && msg.targetLang.trim()) ? msg.targetLang.trim() : settings.targetLang;
      const hits = [];
      for (let i = 0; i < texts.length; i++) {
        const source = String(texts[i] ?? '').trim();
        if (!source) continue;
        const cfg = resolveRoutedApiConfig(source, settings) || resolveApiConfig(settings);
        if (!cfg) continue;
        const key = cache.cacheKey(source, { ...settings, ...cfg, targetLang });
        const val = await cache.get(key);
        if (val != null) hits.push({ index: i, text: val });
      }
      return { ok: true, hits };
    })()
      .then(sendResponse)
      .catch(() => sendResponse({ ok: false, hits: [] }));
    return true;
  }

  if (msg.type === 'settings:get') {
    getSettings()
      .then(sendResponse)
      .catch(() => sendResponse(DEFAULT_SETTINGS));
    return true;
  }

  if (msg.type === 'models:list') {
    handleModelsList(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === 'rules:decide') {
    // 内容脚本在注入早期就来问：这一页该不该出 UI、要不要自动翻
    getSettings()
      .then((settings) => decidePage(settings.rules, { url: msg.url || '', lang: msg.lang || '' }))
      .then(sendResponse)
      .catch(() => sendResponse({ blocked: false, autoTranslate: false, reason: '' }));
    return true;
  }

  if (msg.type === 'webdav:push') {
    handleWebdavPush(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === 'webdav:pull') {
    handleWebdavPull(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  if (msg.type === 'webdav:test') {
    handleWebdavTest(msg)
      .then(sendResponse)
      .catch((err) => sendResponse({ ok: false, error: err?.message || String(err) }));
    return true;
  }

  return undefined;
});
