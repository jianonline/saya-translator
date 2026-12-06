/**
 * 译文缓存：原文 + 模型 + 目标语言 的哈希 -> 译文。
 * 存 chrome.storage.local，写入做了防抖，避免整页翻译时刷爆磁盘。
 */

const STORE_KEY = 'translationCache';
const FLUSH_DELAY = 1000;
const FLUSH_EVERY = 50;
/** 缓存总字节上限（UTF-16 近似），chrome.storage.local 配额大约 10MB，留足余量 */
const MAX_CACHE_BYTES = 4 * 1024 * 1024;

let memory = null;          // Map<string, {v: string, t: number}>
let loadPromise = null;     // 防止并发冷启动互相覆盖 memory
let flushTimer = null;
let dirtyCount = 0;
// 增量估算总字节数，让 put 在未超阈值时零开销（跳过全量 sort）
let cachedBytes = 0;

/** 双 32 位哈希（djb2 + FNV-1a）拼接长度，大幅降低碰撞概率 */
function hash(str) {
  let h1 = 5381;
  let h2 = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    const ch = str.charCodeAt(i);
    h1 = ((h1 << 5) + h1 + ch) | 0;
    h2 ^= ch;
    h2 = Math.imul(h2, 0x01000193);
  }
  return `${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}_${str.length.toString(36)}`;
}

/** 缓存键：换模型 / Key / 目标语言 / 源语言 / 接口 / 术语表 / 追加提示词 / 采样与路由配置都会自然失效 */
export function cacheKey(text, settings) {
  return hash([
    settings.model || '',
    settings.apiKey || '',
    settings.targetLang || '',
    settings.sourceLang || '',
    settings.apiBaseUrl || '',
    settings.glossary || '',
    settings.extraPrompt || '',
    settings.temperature ?? '',
    settings.timeoutMs ?? '',
    settings.stream !== false ? '1' : '0',
    settings.modelRouting ? JSON.stringify(settings.modelRouting) : '',
    text,
  ].join('\u0001'));
}

/** UTF-16 近似字节数（每字符 2 字节），用于按字节上限清理 */
function estimateBytes(map) {
  let bytes = 0;
  for (const [key, entry] of map) bytes += (key.length + String(entry?.v ?? '').length) * 2;
  return bytes;
}

/** 按时间从旧到新淘汰，直到总量低于上限 */
function pruneBytes(map, maxBytes) {
  let total = estimateBytes(map);
  if (total <= maxBytes) return;
  const entries = [...map.entries()].sort((a, b) => (a[1]?.t || 0) - (b[1]?.t || 0));
  for (let i = 0; i < entries.length && total > maxBytes; i++) {
    const [key, entry] = entries[i];
    map.delete(key);
    total -= (key.length + String(entry?.v ?? '').length) * 2;
  }
}

async function load() {
  if (memory) return memory;
  if (!loadPromise) {
    loadPromise = chrome.storage.local
      .get(STORE_KEY)
      .then((data) => {
        if (!memory) {
          memory = new Map(Object.entries(data[STORE_KEY] || {}));
          cachedBytes = estimateBytes(memory);
        }
        return memory;
      })
      .finally(() => {
        loadPromise = null;
      });
  }
  return loadPromise;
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
  const hadDirty = dirtyCount > 0;
  dirtyCount = 0;
  if (!memory || !hadDirty) return;
  try {
    await chrome.storage.local.set({ [STORE_KEY]: Object.fromEntries(memory) });
  } catch (err) {
    // 配额满时丢掉缓存而不是让翻译失败
    console.warn('[saya] 缓存写入失败，已清空缓存：', err);
    memory = new Map();
    cachedBytes = 0;
    await chrome.storage.local.remove(STORE_KEY).catch(() => {});
  }
}

/** 主动落盘，避免 MV3 Service Worker 在防抖计时器触发前被回收 */
export async function flush() {
  if (dirtyCount > 0 || flushTimer) {
    await flushNow();
  }
}

/** 命中返回译文，未命中返回 null */
export async function get(key) {
  const map = await load();
  const hit = map.get(key);
  return hit ? hit.v : null;
}

export async function put(key, value, maxEntries = 2000, maxBytes = MAX_CACHE_BYTES) {
  if (!key || !value) return;
  const map = await load();
  // 覆盖已有旧键时先扣掉旧条目字节
  const prev = map.get(key);
  if (prev) cachedBytes -= (key.length + String(prev.v ?? '').length) * 2;
  map.set(key, { v: value, t: Date.now() });
  cachedBytes += (key.length + String(value).length) * 2;
  // 未超过条数与字节上限时完全跳过全量淘汰，省一次 sort
  if (map.size <= maxEntries && cachedBytes <= maxBytes) {
    scheduleFlush();
    return;
  }
  prune(map, maxEntries);
  pruneBytes(map, maxBytes);
  cachedBytes = estimateBytes(map);
  scheduleFlush();
}

export async function clear() {
  memory = new Map();
  loadPromise = null;
  dirtyCount = 0;
  cachedBytes = 0;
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
