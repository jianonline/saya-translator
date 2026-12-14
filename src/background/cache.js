/**
 * 译文缓存：原文 + 模型 + 目标语言 的哈希 -> 译文。
 * 按哈希首字符分 16 个桶存 chrome.storage.local，仅落盘脏桶并带防抖，
 * 避免整页翻译时每次把 4MB 缓存全量序列化刷爆磁盘。
 * 兼容旧版单键 translationCache：首次加载自动合并迁移，落盘时清理旧键。
 */

const LEGACY_STORE_KEY = 'translationCache';
const BUCKET_PREFIX = 'translationCache_';
const BUCKET_COUNT = 16;
const BUCKET_KEYS = Array.from({ length: BUCKET_COUNT }, (_, i) => `${BUCKET_PREFIX}${i.toString(16)}`);
const ALL_LOAD_KEYS = [LEGACY_STORE_KEY, ...BUCKET_KEYS];

const FLUSH_DELAY = 1000;
const FLUSH_EVERY = 50;
/** 缓存总字节上限（UTF-16 近似），chrome.storage.local 配额大约 10MB，留足余量 */
const MAX_CACHE_BYTES = 4 * 1024 * 1024;

let memory = null;                  // Map<string, {v: string, t: number}>
let loadPromise = null;             // 防止并发冷启动互相覆盖 memory
let flushTimer = null;
let flushChain = Promise.resolve(); // 串行落盘队列，防止并发 flush 旧快照覆盖新写入
let dirtyCount = 0;
let dirtyBuckets = new Set();       // 仅落盘本次改动过的分片桶
let hasLegacyKey = false;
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

/** 根据键名确定所属分片桶（0~f） */
function bucketKeyOf(key) {
  let code = 0;
  for (let i = 0; i < Math.min(key.length, 4); i++) {
    code = (code * 31 + key.charCodeAt(i)) & 0xff;
  }
  return BUCKET_KEYS[code & 0x0f];
}

/**
 * 缓存键：只纳入真正影响译文结果的字段（模型 / 目标语言 / 源语言 / 接口 / 术语表 / 追加提示词 / 温度）。
 * 不纳入 stream / timeoutMs / modelRouting / apiKey，避免流式划词与非流式批处理/兜底逐段翻译
 * 互相击穿缓存，也避免调整超时或路由阈值导致已有译文全部失效。
 */
export function cacheKey(text, settings) {
  return hash([
    settings.model || '',
    settings.targetLang || '',
    settings.sourceLang || '',
    settings.apiBaseUrl || '',
    settings.glossary || '',
    settings.extraPrompt || '',
    settings.temperature ?? '',
    text,
  ].join('\u0001'));
}

/** UTF-16 近似字节数（每字符 2 字节），用于按字节上限清理 */
function estimateBytes(map) {
  let bytes = 0;
  for (const [key, entry] of map) bytes += (key.length + String(entry?.v ?? '').length) * 2;
  return bytes;
}

/** 按最近访问/写入时间从旧到新淘汰（LRU），直到总量低于上限 */
function pruneBytes(map, maxBytes) {
  let total = estimateBytes(map);
  if (total <= maxBytes) return;
  const entries = [...map.entries()].sort((a, b) => (a[1]?.t || 0) - (b[1]?.t || 0));
  for (let i = 0; i < entries.length && total > maxBytes; i++) {
    const [key, entry] = entries[i];
    map.delete(key);
    dirtyBuckets.add(bucketKeyOf(key));
    total -= (key.length + String(entry?.v ?? '').length) * 2;
  }
}

async function load() {
  if (memory) return memory;
  if (!loadPromise) {
    loadPromise = chrome.storage.local
      .get(ALL_LOAD_KEYS)
      .then((data) => {
        if (!memory) {
          const map = new Map();
          const legacy = data?.[LEGACY_STORE_KEY];
          if (legacy && typeof legacy === 'object') {
            hasLegacyKey = true;
            for (const [k, v] of Object.entries(legacy)) {
              if (!v || typeof v !== 'object' || typeof v.v !== 'string') continue;
              map.set(k, v);
              dirtyBuckets.add(bucketKeyOf(k));
            }
          }
          for (const bKey of BUCKET_KEYS) {
            const bucket = data?.[bKey];
            if (!bucket || typeof bucket !== 'object') continue;
            for (const [k, v] of Object.entries(bucket)) {
              if (!v || typeof v !== 'object' || typeof v.v !== 'string') continue;
              map.set(k, v);
            }
          }
          memory = map;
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
  const entries = [...map.entries()].sort((a, b) => (a[1]?.t || 0) - (b[1]?.t || 0));
  for (let i = 0; i < entries.length - keep; i++) {
    const key = entries[i][0];
    map.delete(key);
    dirtyBuckets.add(bucketKeyOf(key));
  }
}

function scheduleFlush() {
  dirtyCount++;
  if (dirtyCount >= FLUSH_EVERY) {
    void flushNow();
    return;
  }
  if (flushTimer) return;
  flushTimer = setTimeout(() => {
    void flushNow();
  }, FLUSH_DELAY);
}

function flushNow() {
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  const run = async () => {
    const bucketsToWrite = new Set(dirtyBuckets);
    const shouldRemoveLegacy = hasLegacyKey;
    dirtyBuckets.clear();
    dirtyCount = 0;
    if (!memory || (!bucketsToWrite.size && !shouldRemoveLegacy)) return;

    const payload = {};
    for (const bKey of bucketsToWrite) payload[bKey] = {};
    for (const [key, entry] of memory) {
      const bKey = bucketKeyOf(key);
      if (bucketsToWrite.has(bKey)) payload[bKey][key] = entry;
    }

    try {
      if (bucketsToWrite.size) {
        await chrome.storage.local.set(payload);
      }
      if (shouldRemoveLegacy) {
        hasLegacyKey = false;
        await chrome.storage.local.remove(LEGACY_STORE_KEY).catch(() => {});
      }
    } catch (err) {
      // 配额满时丢掉缓存而不是让翻译失败
      console.warn('[saya] 缓存写入失败，已清空缓存：', err);
      memory = new Map();
      cachedBytes = 0;
      dirtyBuckets.clear();
      hasLegacyKey = false;
      await chrome.storage.local.remove(ALL_LOAD_KEYS).catch(() => {});
    }
  };
  flushChain = flushChain.then(run, run);
  return flushChain;
}

/** 主动落盘，避免 MV3 Service Worker 在防抖计时器触发前被回收 */
export async function flush() {
  if (dirtyCount > 0 || dirtyBuckets.size > 0 || hasLegacyKey || flushTimer) {
    await flushNow();
  } else {
    await flushChain;
  }
}

/** 命中返回译文并刷新最近访问时间（真 LRU），未命中返回 null */
export async function get(key) {
  const map = await load();
  const hit = map.get(key);
  if (!hit || typeof hit !== 'object' || typeof hit.v !== 'string') return null;
  hit.t = Date.now();
  return hit.v;
}

export async function put(key, value, maxEntries = 2000, maxBytes = MAX_CACHE_BYTES) {
  if (!key || !value) return;
  const map = await load();
  // 覆盖已有旧键时先扣掉旧条目字节
  const prev = map.get(key);
  if (prev) cachedBytes -= (key.length + String(prev.v ?? '').length) * 2;
  map.set(key, { v: value, t: Date.now() });
  cachedBytes += (key.length + String(value).length) * 2;
  dirtyBuckets.add(bucketKeyOf(key));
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
  dirtyBuckets.clear();
  hasLegacyKey = false;
  cachedBytes = 0;
  if (flushTimer) {
    clearTimeout(flushTimer);
    flushTimer = null;
  }
  const run = () => chrome.storage.local.remove(ALL_LOAD_KEYS).catch(() => {});
  flushChain = flushChain.then(run, run);
  await flushChain;
}

export async function size() {
  const map = await load();
  return map.size;
}

export async function stats() {
  const map = await load();
  return { size: map.size, bytes: cachedBytes, maxBytes: MAX_CACHE_BYTES };
}

/** 主动按新条目上限裁剪超额旧缓存并立即落盘 */
export async function trim(maxEntries = 2000, maxBytes = MAX_CACHE_BYTES) {
  const map = await load();
  const limit = Math.max(1, Number(maxEntries) || 2000);
  if (map.size > limit || cachedBytes > maxBytes) {
    prune(map, limit);
    pruneBytes(map, maxBytes);
    cachedBytes = estimateBytes(map);
    await flushNow();
  }
  return { size: map.size, bytes: cachedBytes, maxBytes };
}
