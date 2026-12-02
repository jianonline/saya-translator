/**
 * 翻译编排层：
 *  - translateOne  单段（支持流式）
 *  - translateNodes 多段（合并成批次并行请求，失败自动降级为逐段）
 * 缓存、重试、并发都在这一层处理，对外只暴露两个函数。
 */

import { chatCompletion } from './llm.js';
import { buildSystemPrompt, buildBatchPrompt } from './prompt.js';
import { resolveApiConfig } from '../shared/model-config.js';
import * as cache from './cache.js';

/**
 * 把「多模型设置」压平成调用层认识的形状（apiBaseUrl/apiKey/model…）。
 * 每层入口都过一遍是幂等的：已经压平过的设置再压一次结果不变。
 */
function withApi(settings, overrides = {}) {
  const config = resolveApiConfig(settings);
  // overrides 必须最后展开：调用方显式指定的 stream/timeoutMs 不能被模型默认值盖掉
  return config ? { ...settings, ...config, ...overrides } : { ...settings, ...overrides };
}

function isQuoteWrapped(text) {
  if (!text || text.length < 2) return false;
  const first = text[0];
  const last = text[text.length - 1];
  return (first === '「' && last === '」') || (first === '“' && last === '”') || (first === '"' && last === '"') || (first === '『' && last === '』');
}

/** 去掉模型偶尔加上的 <think> 块、「译文：」前缀与多余包裹引号（若原文自带引号则保留） */
export function cleanupOutput(text, sourceText = '') {
  let out = String(text ?? '').trim();
  out = out.replace(/^<think>[\s\S]*?<\/think>\s*/i, '');
  out = out.replace(/^(译文|翻译|translation)\s*[:：]\s*/i, '');
  const source = String(sourceText ?? '').trim();
  if (out.length > 1 && !isQuoteWrapped(source) && isQuoteWrapped(out)) {
    out = out.slice(1, -1).trim();
  }
  return out;
}

function normalizeSource(text) {
  return String(text ?? '').trim();
}

/** 单段翻译；命中缓存时直接回调全文并返回 */
export async function translateOne(text, settings, { onDelta, onProgress, signal, overrides } = {}) {
  settings = withApi(settings, overrides);
  const source = normalizeSource(text);
  if (!source) return '';

  const key = cache.cacheKey(source, settings);
  if (settings.cacheEnabled !== false) {
    const hit = await cache.get(key);
    if (hit != null) {
      onDelta?.(hit);
      return hit;
    }
  }

  const messages = [
    { role: 'system', content: buildSystemPrompt(settings) },
    { role: 'user', content: source },
  ];
  const raw = await chatCompletion({ settings, messages, onDelta, onProgress, signal });
  const out = cleanupOutput(raw, source);

  if (settings.cacheEnabled !== false && out) {
    await cache.put(key, out, settings.maxCacheEntries).catch(() => {});
    await cache.flush().catch(() => {});
  }
  return out;
}

/**
 * 把待翻译文本按字符预算切批。
 * 超过预算的单段会独占一批，避免一段超长文本把整批拖死。
 */
export function splitIntoBatches(texts, maxChars = 1200) {
  const batches = [];
  let current = [];
  let size = 0;

  for (let i = 0; i < texts.length; i++) {
    const text = normalizeSource(texts[i]);
    if (!text) continue;

    if (text.length > maxChars) {
      if (current.length) {
        batches.push(current);
        current = [];
        size = 0;
      }
      batches.push([i]);
      continue;
    }
    if (size + text.length > maxChars && current.length) {
      batches.push(current);
      current = [];
      size = 0;
    }
    current.push(i);
    size += text.length + 12; // 加上 <<<n>>> 标记的余量
  }

  if (current.length) batches.push(current);
  return batches;
}

/** 解析模型返回的 <<<n>>> 或 [n] 分段结果 */
export function parseBatchOutput(raw, expected, sources = []) {
  const map = new Map();
  const source = String(raw ?? '').replace(/^<think>[\s\S]*?<\/think>\s*/i, '');

  // 优先解析抗冲突的 <<<n>>> 格式；若模型未遵守，再兼容 [n] 格式
  const useAngle = /<<<\d+>>>/.test(source);
  const parts = useAngle
    ? source.split(/(?=<<<\d+>>>)/)
    : source.split(/(?<=^|[\s。，、；：！？,.;:!?])(?=\[\d+\]\s)/);

  const itemRe = useAngle ? /^\s*<<<(\d+)>>>\s*([\s\S]*)$/ : /^\s*\[(\d+)\]\s*([\s\S]*)$/;

  for (const part of parts) {
    const match = part.match(itemRe);
    if (!match) continue;

    const label = Number(match[1]);
    if (label < 1 || label > expected) continue;

    const text = cleanupOutput(match[2], sources[label - 1] || '');
    if (text) map.set(label, text);
  }

  return map;
}

/** 请求一个批次，返回 Map<原始索引, 译文> */
async function requestBatch(indices, texts, settings, signal) {
  const items = indices.map((index) => ({ index, text: normalizeSource(texts[index]) }));
  const userContent = items.map((item, i) => `<<<${i + 1}>>> ${item.text}`).join('\n');
  const messages = [
    { role: 'system', content: buildBatchPrompt(settings, items.length) },
    { role: 'user', content: userContent },
  ];

  const raw = await chatCompletion({ settings, messages, signal, stream: false });
  const parsed = parseBatchOutput(raw, items.length, items.map((item) => item.text));

  const out = new Map();
  items.forEach((item, i) => {
    const value = parsed.get(i + 1);
    if (value) out.set(item.index, value);
  });
  return out;
}

/** 逐段兜底：批量失败或某段缺失时使用 */
async function fillIndividually(indices, texts, settings, out, signal) {
  let consecutiveFails = 0;

  for (const index of indices) {
    if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
    try {
      const value = await translateOne(texts[index], settings, { signal });
      if (value) out.set(index, value);
      consecutiveFails = 0;
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      // 连续失败多半是 key / 地址 / 额度整体不可用，继续逐段重试只会让整页卡更久
      if (++consecutiveFails >= 3) throw err;
      // 偶发单段失败不阻断整页，留空由上层显示原文
    }
  }
}

async function translateBatchSafe(indices, texts, settings, signal) {
  const out = new Map();
  const missing = [];

  for (const index of indices) {
    const source = normalizeSource(texts[index]);
    if (!source) continue;
    if (settings.cacheEnabled !== false) {
      const hit = await cache.get(cache.cacheKey(source, settings));
      if (hit != null) {
        out.set(index, hit);
        continue;
      }
    }
    missing.push(index);
  }

  if (!missing.length) return toResults(out);
  if (missing.length === 1) {
    await fillIndividually(missing, texts, settings, out, signal);
    return toResults(out);
  }

  const newlyTranslated = [];
  try {
    const parsed = await requestBatch(missing, texts, settings, signal);
    const leftovers = [];
    for (const index of missing) {
      const value = parsed.get(index);
      if (value) {
        out.set(index, value);
        newlyTranslated.push([index, value]);
      } else {
        leftovers.push(index);
      }
    }
    if (leftovers.length) await fillIndividually(leftovers, texts, settings, out, signal);
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    // 整批失败（例如模型不认格式）→ 逐段重来（fillIndividually 内部已各自写缓存）
    await fillIndividually(missing, texts, settings, out, signal);
  }

  // 只把本批新译出的结果回写缓存，并 await 完成后再返回，确保上层 flush() 不会漏掉最后一批
  if (settings.cacheEnabled !== false && newlyTranslated.length) {
    await Promise.all(
      newlyTranslated.map(([index, text]) => {
        const source = normalizeSource(texts[index]);
        if (!source || !text) return Promise.resolve();
        return cache.put(cache.cacheKey(source, settings), text, settings.maxCacheEntries).catch(() => {});
      })
    );
  }

  return toResults(out);
}

function toResults(map) {
  return [...map.entries()].map(([index, text]) => ({ index, text }));
}

/**
 * 整页翻译入口。
 * @param {string[]} texts 待翻译文本，索引与调用方对齐
 * @param {object} settings
 * @param {{onResults?:(results:Array<{index:number,text:string}>)=>void, signal?:AbortSignal}} opts
 */
export async function translateNodes(texts, settings, { onResults, signal, overrides } = {}) {
  settings = withApi(settings, overrides);
  const batches = splitIntoBatches(texts, settings.chunkSize || 1200);
  if (!batches.length) return;

  const limit = Math.max(1, Math.min(8, Number(settings.concurrency) || 3));
  let cursor = 0;

  const worker = async () => {
    while (cursor < batches.length) {
      if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
      const batch = batches[cursor++];
      const results = await translateBatchSafe(batch, texts, settings, signal);
      if (results.length) onResults?.(results);
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(limit, batches.length) }, worker));
  } finally {
    await cache.flush().catch(() => {});
  }
}
