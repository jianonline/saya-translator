/**
 * Service Worker：唯一的「大脑」。
 *  - 接收内容脚本的翻译请求（长连接 port，支持流式回传）
 *  - 接收 popup / options 的控制指令
 *  - 注册右键菜单与快捷键
 *  - 读写设置与缓存
 */

import { getSettings, DEFAULT_SETTINGS } from './settings.js';
import { translateOne, translateNodes } from './translator.js';
import * as cache from './cache.js';

const PORT_NAME = 'saya-translate';

const MENU_SELECTION = 'saya-translate-selection';
const MENU_PAGE = 'saya-translate-page';
const MENU_RESTORE = 'saya-restore-page';

/* ------------------------------------------------------------------ */
/* 初始化                                                              */
/* ------------------------------------------------------------------ */

function setupMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: MENU_SELECTION,
      title: '用 Saya 翻译「%s」',
      contexts: ['selection'],
    });
    chrome.contextMenus.create({
      id: MENU_PAGE,
      title: 'Saya：翻译整页',
      contexts: ['page'],
    });
    chrome.contextMenus.create({
      id: MENU_RESTORE,
      title: 'Saya：还原整页',
      contexts: ['page'],
    });
  });
}

chrome.runtime.onInstalled.addListener(async (details) => {
  const stored = await chrome.storage.local.get('settings');
  if (!stored?.settings) {
    await chrome.storage.local.set({ settings: DEFAULT_SETTINGS });
  } else {
    // 老版本升级：补齐新增字段
    await chrome.storage.local.set({ settings: { ...DEFAULT_SETTINGS, ...stored.settings } });
  }
  setupMenus();
  console.info('[saya] installed:', details.reason);
});

chrome.runtime.onStartup.addListener(setupMenus);

/* ------------------------------------------------------------------ */
/* 右键菜单 & 快捷键                                                    */
/* ------------------------------------------------------------------ */

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (!tab?.id) return;
  const frameId = typeof info.frameId === 'number' ? info.frameId : 0;

  if (info.menuItemId === MENU_SELECTION) {
    chrome.tabs.sendMessage(tab.id, { type: 'translate-selection', text: info.selectionText }, { frameId }).catch(() => {});
  } else if (info.menuItemId === MENU_PAGE) {
    chrome.tabs.sendMessage(tab.id, { type: 'translate-page' }, { frameId: 0 }).catch(() => {});
  } else if (info.menuItemId === MENU_RESTORE) {
    chrome.tabs.sendMessage(tab.id, { type: 'restore-page' }, { frameId: 0 }).catch(() => {});
  }
});

chrome.commands.onCommand.addListener(async (command) => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab?.id) return;
  if (command === 'translate-selection') {
    chrome.tabs.sendMessage(tab.id, { type: 'translate-selection' }).catch(() => {});
  } else if (command === 'toggle-page-translate') {
    chrome.tabs.sendMessage(tab.id, { type: 'toggle-page' }, { frameId: 0 }).catch(() => {});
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
/* 一次性消息：popup / options                                          */
/* ------------------------------------------------------------------ */

async function handleTest(settings) {
  const started = Date.now();
  try {
    const sample = await translateOne('Hello, world. This is a connection test.', {
      ...settings,
      cacheEnabled: false,
      stream: false,
      timeoutMs: 30000,
    });
    return { ok: true, sample, ms: Date.now() - started };
  } catch (err) {
    return { ok: false, error: err?.message || String(err), ms: Date.now() - started };
  }
}

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || typeof msg.type !== 'string') return;

  if (msg.type === 'options:test') {
    handleTest(msg.settings).then(sendResponse);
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

  return undefined;
});
