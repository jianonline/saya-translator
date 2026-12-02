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
import { migrateSettings } from '../shared/model-config.js';
import { decidePage } from '../shared/rules.js';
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
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_SELECTION,
      title: t('menuSelection'),
      contexts: ['selection'],
    });
    chrome.contextMenus.create({
      id: MENU_PAGE,
      title: t('menuPage'),
      contexts: ['page'],
    });
    chrome.contextMenus.create({
      id: MENU_IMAGES,
      title: t('menuImages'),
      contexts: ['page'],
    });
    chrome.contextMenus.create({
      id: MENU_RESTORE,
      title: t('menuRestore'),
      contexts: ['page'],
    });
  });
}

chrome.runtime.onInstalled.addListener(async (details) => {
  const stored = await chrome.storage.local.get('settings');
  if (!stored?.settings) {
    // 首次安装：目标语言跟随浏览器 UI 语言（中文浏览器翻成中文，英文浏览器翻成英文）
    await chrome.storage.local.set({
      settings: { ...DEFAULT_SETTINGS, targetLang: detectTargetLang() },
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
      await chrome.scripting.executeScript({ target, files: ['src/content/content.js'] });
      return await chrome.tabs.sendMessage(tabId, message, sendOpts);
    } catch {
      return undefined;
    }
  }
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  const frameId = typeof info.frameId === 'number' ? info.frameId : 0;

  if (info.menuItemId === MENU_SELECTION) {
    sendToTabWithInject(tab.id, { type: 'translate-selection', text: info.selectionText }, { frameId });
  } else if (info.menuItemId === MENU_PAGE) {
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

    try {
      // 读设置也可能失败（配额 / 并发写），放进 try 里，
      // 否则这个监听器会未处理 rejection，内容脚本的 Promise 永远挂着。
      const settings = await getSettings();

      if (msg.type === 'translate-text') {
        const text = await translateOne(msg.text, settings, {
          signal: controller.signal,
          onDelta: (delta) => post({ type: 'delta', delta }),
          onProgress: (stage) => post({ type: 'progress', stage }),
        });
        post({ type: 'result', text });
        post({ type: 'done' });
      } else if (msg.type === 'translate-nodes') {
        const texts = Array.isArray(msg.texts) ? msg.texts : [];
        await translateNodes(texts, settings, {
          signal: controller.signal,
          onResults: (results) => post({ type: 'chunk', results }),
        });
        post({ type: 'done' });
      } else if (msg.type === 'translate-images') {
        const maxImages = Math.max(1, Math.min(Number(settings.imageMaxPerPage) || 12, 100));
        const images = Array.isArray(msg.images) ? msg.images.slice(0, maxImages) : [];
        const config = resolveApiConfig(settings);
        if (!config) throw new Error('还没有选择模型，先去设置页配置');
        if (!config.vision) throw new Error('当前模型没有勾选「支持视觉」，图片已跳过');
        if (!settings.imageTranslate && msg.force !== true) throw new Error('图片翻译开关是关着的');

        let cursor = 0;
        // 视觉请求比文本贵，2 并发足够；再多容易触发限流
        const worker = async () => {
          while (cursor < images.length) {
            if (controller.signal.aborted) return;
            const index = cursor++;
            try {
              const result = await translateImage({
                config,
                imageUrl: images[index],
                options: {
                  targetLang: settings.targetLang,
                  sourceLang: settings.sourceLang,
                  glossary: settings.glossary,
                  extraPrompt: settings.extraPrompt,
                },
                signal: controller.signal,
              });
              post({
                type: 'image',
                index,
                ok: true,
                items: result.items,
                image: { width: result.image?.width, height: result.image?.height },
              });
            } catch (err) {
              if (controller.signal.aborted) return;
              post({ type: 'image', index, ok: false, error: err?.message || String(err) });
            }
          }
        };
        await Promise.all([worker(), worker()]);
        post({ type: 'done' });
      }
    } catch (err) {
      post({ type: 'error', message: err?.message || String(err) });
    } finally {
      portController.signal.removeEventListener('abort', onPortAbort);
      inflight.delete(requestId);
    }
  });
});

/* ------------------------------------------------------------------ */
/* 供应商的模型列表 / 页面规则决策                                       */
/* ------------------------------------------------------------------ */

function modelsEndpoint(baseUrl) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new Error('还没有填写 API 地址');
  return base.replace(/\/chat\/completions$/i, '') + '/models';
}

async function handleModelsList(msg) {
  const settings = await getSettings();
  const providers = Array.isArray(settings.providers) ? settings.providers : [];
  const active = resolveApiConfig(settings);
  const provider = msg.providerId
    ? providers.find((p) => p.id === msg.providerId)
    : providers.find((p) => p.id === active?.providerId) || providers[0];
  if (!provider) return { ok: false, error: '找不到这个供应商，先在上面新建一个' };

  const url = modelsEndpoint(provider.apiBaseUrl);
  const headers = { Accept: 'application/json' };
  if (provider.apiKey) headers.Authorization = `Bearer ${provider.apiKey}`;

  let res;
  try {
    res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
  } catch (err) {
    return { ok: false, error: `连不上 ${url}：${err?.message || err}` };
  }

  if (!res.ok) {
    const body = await res.text().catch(() => '');
    const hint = res.status === 401 || res.status === 403
      ? '密钥无效或没有权限'
      : res.status === 404
        ? '这个地址没有 /models 接口，直接手填模型名'
        : body.slice(0, 120);
    return { ok: false, error: `获取失败（${res.status}）：${hint}` };
  }

  let data;
  try {
    data = await res.json();
  } catch {
    return { ok: false, error: '返回的不是 JSON，直接手填模型名' };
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
    : { ok: false, error: '接口没返回任何模型，直接手填模型名' };
}

/* ------------------------------------------------------------------ */
/* 一次性消息：popup / options                                          */
/* ------------------------------------------------------------------ */

async function handleTest(settings) {
  const started = Date.now();
  try {
    const sample = await translateOne('Hello, world. This is a connection test.', settings, {
      overrides: { cacheEnabled: false, stream: false, timeoutMs: 30000 },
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
    ready.then(handleTest).then(sendResponse);
    return true;
  }

  if (msg.type === 'cache:clear') {
    cache.clear().then(() => sendResponse({ ok: true }));
    return true;
  }

  if (msg.type === 'cache:size') {
    cache.size().then((size) => sendResponse({ ok: true, size }));
    return true;
  }

  if (msg.type === 'settings:get') {
    getSettings().then(sendResponse);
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

  return undefined;
});
