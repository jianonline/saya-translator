/**
 * 译文缓存：原文 + 模型 + 目标语言 的哈希 -> 译文。
 * 存 chrome.storage.local，写入做了防抖，避免整页翻译时刷爆磁盘。
 */

const STORE_KEY = 'translationCache';
const FLUSH_DELAY = 400;
const FLUSH_EVERY = 20;

let memory = null;      // Map<string, {v: string, t: number}>
let flushTimer = null;
let dirtyCount = 0;

/** djb2 字符串哈希，冲突概率对本场景足够 */
function hash(str) {
  let h = 5381;
  for (let i = 0; i < str.length; i++) {
    h = ((h << 5) + h + str.charCodeAt(i)) | 0;
  }
  return (h >>> 0).toString(36);
}

/** 缓存键：换模型 / 换目标语言 / 换接口都会自然失效 */
export function cacheKey(text, settings) {
  return hash([settings.model, settings.targetLang, settings.apiBaseUrl, text].join('\u0001'));
}

async function load() {
  if (memory) return memory;
  const data = await chrome.storage.local.get(STORE_KEY);
  memory = new Map(Object.entries(data[STORE_KEY] || {}));
  return memory;
}

function prune(map, max) {
  if (map.size <= max) return;
  const keep = Math.max(1, Math.floor(max * 0.9));
  const entries = [...map.entries()].sort((a, b) => (a[1].t || 0) - (b[1].t || 0));
  for (let i = 0; i < entries.length - keep; i++) map.delete(entries[i][0]);
}

function scheduleFlush() {
  dirtyCount++;
  if (dirtyCount >= FLUSH_EVERY) return flushNow();
  if (flushTimer) return;
  flushTimer = setTimeout(flushNow, FLUSH_DELAY);
}

async function flushNow() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  dirtyCount = 0;
  if (!memory) return;
  try {
    await chrome.storage.local.set({ [STORE_KEY]: Object.fromEntries(memory) });
  } catch (err) {
    // 配额满时丢掉缓存而不是让翻译失败
    console.warn('[saya] 缓存写入失败，已清空缓存：', err);
    memory = new Map();
    await chrome.storage.local.remove(STORE_KEY).catch(() => {});
  }
}

/** 命中返回译文，未命中返回 null */
export async function get(key) {
  const map = await load();
  const hit = map.get(key);
  return hit ? hit.v : null;
}

export async function put(key, value, maxEntries = 2000) {
  if (!key || !value) return;
  const map = await load();
  map.set(key, { v: value, t: Date.now() });
  prune(map, maxEntries);
  scheduleFlush();
}

export async function clear() {
  memory = new Map();
  dirtyCount = 0;
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  await chrome.storage.local.remove(STORE_KEY).catch(() => {});
}

export async function size() {
  const map = await load();
  return map.size;
}
