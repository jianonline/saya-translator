/**
 * 翻译编排层：
 *  - translateOne  单段（支持流式，开启按长度路由失败时自动回退默认模型）
 *  - translateNodes 多段（先按长度路由分桶，再合并成批次并行请求，失败自动降级）
 * 缓存、重试、并发、路由都在这一层处理，对外暴露简洁入口。
 */

import { chatCompletion } from './llm.js';
import { buildSystemPrompt, buildBatchPrompt } from './prompt.js';
import { resolveApiConfig, resolveRoutedApiConfig } from '../shared/model-config.js';
import * as cache from './cache.js';

/**
 * 把「多模型设置」压平成调用层认识的形状（apiBaseUrl/apiKey/model…）。
 * 每层入口都过一遍是幂等的：已经压平过的设置再压一次结果不变。
 */
function withApi(settings, overrides = {}, apiConfig = null) {
  const { skipRouting: _skip, ...restOverrides } = overrides || {};
  const config = apiConfig || resolveApiConfig(settings);
  // overrides 必须最后展开：调用方显式指定的 stream/timeoutMs 不能被模型默认值盖掉
  return config ? { ...settings, ...config, ...restOverrides } : { ...settings, ...restOverrides };
}

const QUOTE_PAIRS = [
  ['「', '」'],
  ['“', '”'],
  ['"', '"'],
  ['『', '』'],
];

/** 仅当整段文本被唯一一对首尾引号完整包裹时返回 true，避免把「“甲”，他说，“乙”」这类多段引用截断 */
function isQuoteWrapped(text) {
  if (!text || text.length < 2) return false;
  const first = text[0];
  const last = text[text.length - 1];
  for (const [open, close] of QUOTE_PAIRS) {
    if (first !== open || last !== close) continue;
    if (open === close) {
      return text.indexOf(close, 1) === text.length - 1;
    }
    let depth = 0;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === open) depth++;
      else if (text[i] === close) {
        depth--;
        if (depth === 0) return i === text.length - 1;
      }
    }
  }
  return false;
}

/** 剥离推理模型输出的思考块：兼容成对 <think>...</think>（含多段）及模板前置导致的裸闭合 ...</think> */
function stripThink(text) {
  let out = String(text ?? '');
  while (/^\s*<think>[\s\S]*?<\/think>/i.test(out)) {
    out = out.replace(/^\s*<think>[\s\S]*?<\/think>\s*/i, '');
  }
  if (!/<think>/i.test(out) && /<\/think>/i.test(out)) {
    out = out.replace(/^[\s\S]*?<\/think>\s*/i, '');
  }
  return out;
}

/** 仅当整段输出被单一外层 Markdown 代码围栏包裹且原文不含围栏时剥离，避免末段残留 ``` */
function stripOuterCodeFence(text, sourceText = '') {
  const trimmed = String(text ?? '').trim();
  if (!trimmed.startsWith('```') || String(sourceText ?? '').includes('```')) return trimmed;
  const match = trimmed.match(/^```[^\r\n]*\r?\n([\s\S]*?)\r?\n```$/);
  if (!match) return trimmed;
  // 若内部还包含闭合围栏，说明存在多个代码块，不强行剥离外层
  if (match[1].includes('\n```')) return trimmed;
  return match[1].trim();
}

/** 去掉模型偶尔加上的 <think> 块、外层代码围栏、「译文：」前缀与多余包裹引号（若原文自带引号则保留） */
export function cleanupOutput(text, sourceText = '') {
  let out = stripOuterCodeFence(stripThink(text), sourceText).trim();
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

/** 非流式单段请求并发去重表：按 cacheKey 共享进行中请求，并用引用计数保证全部调用方取消时立即中止底层 fetch */
const inflightSingles = new Map(); // key -> { promise, controller, refs }

function awaitSharedInflight(key, entry, signal) {
  if (signal?.aborted) return Promise.reject(new DOMException('已取消', 'AbortError'));
  entry.refs += 1;
  return new Promise((resolve, reject) => {
    let settled = false;
    const release = () => {
      if (settled) return;
      settled = true;
      signal?.removeEventListener('abort', onAbort);
      entry.refs -= 1;
      if (entry.refs <= 0) {
        if (inflightSingles.get(key) === entry) inflightSingles.delete(key);
        entry.controller.abort(new DOMException('已取消', 'AbortError'));
      }
    };
    const onAbort = () => {
      release();
      reject(new DOMException('已取消', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    entry.promise.then(
      (v) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        entry.refs -= 1;
        resolve(v);
      },
      (e) => {
        if (settled) return;
        settled = true;
        signal?.removeEventListener('abort', onAbort);
        entry.refs -= 1;
        reject(e);
      },
    );
  });
}

async function runTranslateOneRequest(source, effectiveSettings, { onDelta, onProgress, signal, flushCache = true } = {}) {
  const key = cache.cacheKey(source, effectiveSettings);
  const bypassCache = effectiveSettings.bypassCache === true;
  if (effectiveSettings.cacheEnabled !== false && !bypassCache) {
    const hit = await cache.get(key);
    if (hit != null) {
      onDelta?.(hit);
      return hit;
    }
  }

  const canDedupe = !onDelta && effectiveSettings.cacheEnabled !== false && !bypassCache;
  if (canDedupe && inflightSingles.has(key)) {
    return awaitSharedInflight(key, inflightSingles.get(key), signal);
  }

  const messages = [
    { role: 'system', content: buildSystemPrompt(effectiveSettings) },
    { role: 'user', content: source },
  ];

  if (!canDedupe) {
    const raw = await chatCompletion({ settings: effectiveSettings, messages, onDelta, onProgress, signal });
    const out = cleanupOutput(raw, source);
    if (effectiveSettings.cacheEnabled !== false && out) {
      await cache.put(key, out, effectiveSettings.maxCacheEntries).catch(() => {});
      if (flushCache) await cache.flush().catch(() => {});
    }
    return out;
  }

  const sharedController = new AbortController();
  const promise = (async () => {
    const raw = await chatCompletion({
      settings: effectiveSettings,
      messages,
      onProgress,
      signal: sharedController.signal,
    });
    const out = cleanupOutput(raw, source);

    if (effectiveSettings.cacheEnabled !== false && out) {
      await cache.put(key, out, effectiveSettings.maxCacheEntries).catch(() => {});
      if (flushCache) await cache.flush().catch(() => {});
    }
    return out;
  })();

  const entry = { promise, controller: sharedController, refs: 0 };
  inflightSingles.set(key, entry);
  promise.finally(() => {
    if (inflightSingles.get(key) === entry) inflightSingles.delete(key);
  }).catch(() => {});
  return awaitSharedInflight(key, entry, signal);
}

/** 单段翻译；命中缓存时直接回调全文并返回。开启按长度路由失败且尚未流式输出时自动回退默认模型 */
export async function translateOne(text, settings, { onDelta, onProgress, signal, overrides } = {}) {
  const source = normalizeSource(text);
  if (!source) return '';

  const skipRouting = overrides?.skipRouting === true;
  const activeConfig = resolveApiConfig(settings);
  const routedConfig = skipRouting ? activeConfig : resolveRoutedApiConfig(source, settings);
  const effectiveSettings = withApi(settings, overrides, routedConfig);

  let emittedDelta = false;
  const trackedOnDelta = onDelta
    ? (delta) => {
        emittedDelta = true;
        onDelta(delta);
      }
    : undefined;

  try {
    return await runTranslateOneRequest(source, effectiveSettings, {
      onDelta: trackedOnDelta,
      onProgress,
      signal,
    });
  } catch (err) {
    const canFallback =
      !skipRouting &&
      routedConfig?.routed &&
      activeConfig &&
      routedConfig.modelId !== activeConfig.modelId &&
      !emittedDelta &&
      err?.name !== 'AbortError';

    if (!canFallback) throw err;
    const fallbackSettings = withApi(settings, overrides, activeConfig);
    return await runTranslateOneRequest(source, fallbackSettings, {
      onDelta,
      onProgress,
      signal,
    });
  }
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

/**
 * 先按段落长度路由分桶，再在每个模型桶内按字符预算切批。
 * 避免同批里混入不同目标模型的段落导致路由失效或跨模型错配。
 * 返回 Array<{ indices: number[], apiConfig: object|null, routed: boolean }>
 */
export function planRoutedBatches(texts, settings, { skipRouting = false } = {}) {
  const activeConfig = resolveApiConfig(settings);
  const buckets = new Map();

  for (let i = 0; i < texts.length; i++) {
    const source = normalizeSource(texts[i]);
    if (!source) continue;
    const cfg = skipRouting ? activeConfig : resolveRoutedApiConfig(source, settings);
    const key = cfg?.modelId || '__default__';
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = { indices: [], apiConfig: cfg, routed: Boolean(cfg?.routed) };
      buckets.set(key, bucket);
    }
    bucket.indices.push(i);
  }

  const maxChars = settings.chunkSize || 1200;
  const tasks = [];
  for (const bucket of buckets.values()) {
    const bucketTexts = bucket.indices.map((idx) => texts[idx]);
    const localBatches = splitIntoBatches(bucketTexts, maxChars);
    for (const localBatch of localBatches) {
      tasks.push({
        indices: localBatch.map((pos) => bucket.indices[pos]),
        apiConfig: bucket.apiConfig,
        routed: bucket.routed,
      });
    }
  }
  return tasks;
}

/** 解析模型返回的 <<<n>>>（兼容带空格或加粗）或 [n] 分段结果 */
export function parseBatchOutput(raw, expected, sources = []) {
  const map = new Map();
  // 剥离思考块及外层 Markdown 代码围栏，避免最后一段译文末尾残留 ```
  const source = stripOuterCodeFence(stripThink(raw));

  // 优先解析抗冲突的 <<<n>>> 格式（兼容 <<< 1 >>> / **<<<1>>>**）；若模型未遵守，再兼容 [n] 格式
  const useAngle = /(?:\*\*)?<<<\s*\d+\s*>>>(?:\*\*)?/.test(source);
  const parts = useAngle
    ? source.split(/(?=(?:\*\*)?<<<\s*\d+\s*>>>(?:\*\*)?)/)
    : source.split(/(?<=^|[\s。，、；：！？,.;:!?])(?=\[\d+\]\s)/);

  const itemRe = useAngle
    ? /^\s*(?:\*\*)?<<<\s*(\d+)\s*>>>(?:\*\*)?\s*([\s\S]*)$/
    : /^\s*\[(\d+)\]\s*([\s\S]*)$/;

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
  if (parsed.size < items.length) {
    console.warn(`[saya] 批量响应覆盖不足：${parsed.size}/${items.length} 段，其余将逐段补齐`);
  }

  const out = new Map();
  items.forEach((item, i) => {
    const value = parsed.get(i + 1);
    if (value) out.set(item.index, value);
  });
  return out;
}

/** 不可恢复的配置/鉴权错误：立刻中止，避免白发一堆必败请求 */
function isFatalError(err) {
  if (!err) return false;
  if (err.status === 400 || err.status === 401 || err.status === 403 || err.status === 404) return true;
  if (err.name === 'LlmError' && err.status === 0 && /API 地址|base URL/i.test(err.message || '')) return true;
  return false;
}

/** 限流或服务端临时故障：退避重试一次，而不是拆成逐段狂轰滥炸 */
function isRetryableError(err) {
  return Boolean(err && (err.status === 429 || (err.status >= 500 && err.status <= 599)));
}

function sleep(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(new DOMException('已取消', 'AbortError'));
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException('已取消', 'AbortError'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

/** 逐段兜底：批量失败或某段缺失时使用，严格沿用当前批次已解析的模型配置（不逐段刷盘，由外层统一 flush） */
async function fillIndividually(indices, texts, settings, out, signal, { throwIfAllFailed = false } = {}) {
  let consecutiveFails = 0;
  let attempted = 0;
  let succeeded = 0;
  let lastError = null;
  const singleSettings = { ...settings, stream: false };

  for (const index of indices) {
    if (signal?.aborted) throw new DOMException('已取消', 'AbortError');
    if (out.has(index)) continue;
    const source = normalizeSource(texts[index]);
    if (!source) continue;
    attempted++;
    try {
      const value = await runTranslateOneRequest(source, singleSettings, { signal, flushCache: false });
      if (value) out.set(index, value);
      succeeded++;
      consecutiveFails = 0;
    } catch (err) {
      if (err?.name === 'AbortError' || isFatalError(err)) throw err;
      lastError = err;
      // 连续失败多半是服务整体不可用，继续逐段重试只会让整页卡更久
      if (++consecutiveFails >= 3) throw err;
      // 偶发单段失败不阻断整页，留空由上层显示原文
    }
  }

  // 1~2 段小批次全部请求报错时抛出最后错误，确保上层路由熔断回退与错误提示正常触发
  if (throwIfAllFailed && attempted > 0 && succeeded === 0 && lastError) {
    throw lastError;
  }
}

async function translateBatchSafe(indices, texts, settings, signal, onWarning) {
  const out = new Map();
  const cachedSet = new Set();
  const missing = [];
  const bypassCache = settings.bypassCache === true;

  for (const index of indices) {
    const source = normalizeSource(texts[index]);
    if (!source) continue;
    if (settings.cacheEnabled !== false && !bypassCache) {
      const hit = await cache.get(cache.cacheKey(source, settings));
      if (hit != null) {
        out.set(index, hit);
        cachedSet.add(index);
        continue;
      }
    }
    missing.push(index);
  }

  if (!missing.length) return toResults(out, cachedSet);
  if (missing.length === 1) {
    await fillIndividually(missing, texts, settings, out, signal, { throwIfAllFailed: true });
    if (!out.has(missing[0])) {
      onWarning?.('low-coverage', '[saya] 单段翻译重试后仍未返回有效译文');
    }
    return toResults(out, cachedSet);
  }

  const newlyTranslated = new Map();
  const remainingMissing = () => missing.filter((idx) => !out.has(idx));
  const runBatch = async () => {
    const todo = remainingMissing();
    if (!todo.length) return;
    if (todo.length === 1) {
      await fillIndividually(todo, texts, settings, out, signal, { throwIfAllFailed: newlyTranslated.size === 0 });
      return;
    }
    const parsed = await requestBatch(todo, texts, settings, signal);
    const leftovers = [];
    for (const index of todo) {
      const value = parsed.get(index);
      if (value) {
        out.set(index, value);
        newlyTranslated.set(index, value);
      } else {
        leftovers.push(index);
      }
    }
    if (leftovers.length) {
      await fillIndividually(leftovers, texts, settings, out, signal, { throwIfAllFailed: newlyTranslated.size === 0 });
    }
  };

  try {
    try {
      await runBatch();
    } catch (err) {
      if (err?.name === 'AbortError' || isFatalError(err)) throw err;
      const todo = remainingMissing();
      if (todo.length) {
        if (isRetryableError(err)) {
          // 429 / 5xx 退避重试一次，仅重试尚未译出的段落，避免重复扣费
          await sleep(err.status === 429 ? 1500 : 800, signal);
          await runBatch();
        } else {
          // 整批失败（例如模型不认格式）→ 仅对剩余段落逐段重来
          await fillIndividually(todo, texts, settings, out, signal, { throwIfAllFailed: newlyTranslated.size === 0 });
        }
      }
    }

    // 只有在逐段补齐后仍存在缺失段落时才上报低覆盖告警，避免补齐成功却误报
    const unresolvedCount = remainingMissing().length;
    if (unresolvedCount > 0) {
      const msg = `[saya] 部分段落逐段补齐后仍未完成：缺失 ${unresolvedCount}/${missing.length} 段`;
      console.warn(msg);
      onWarning?.('low-coverage', msg);
    }
  } finally {
    // 即使中途取消或后续逐段补齐失败，也把本批已付费译出的结果保底写入缓存
    if (settings.cacheEnabled !== false && newlyTranslated.size) {
      await Promise.all(
        [...newlyTranslated.entries()].map(([index, text]) => {
          const source = normalizeSource(texts[index]);
          if (!source || !text) return Promise.resolve();
          return cache.put(cache.cacheKey(source, settings), text, settings.maxCacheEntries).catch(() => {});
        })
      );
    }
  }

  return toResults(out, cachedSet);
}

function toResults(map, cachedSet = null) {
  return [...map.entries()].map(([index, text]) => ({ index, text, cached: Boolean(cachedSet?.has(index)) }));
}

/**
 * 整页翻译入口。
 * 发送前按归一化原文去重，只翻译唯一文本再扇出回所有下标，避免重复扣费。
 * 开启按段落长度路由时，会先按目标模型分桶再切批；路由模型异常时自动回退默认模型。
 * @param {string[]} texts 待翻译文本，索引与调用方对齐
 * @param {object} settings
 * @param {{onResults?:(results:Array<{index:number,text:string}>)=>void, signal?:AbortSignal}} opts
 */
export async function translateNodes(texts, settings, { onResults, signal, overrides, onWarning } = {}) {
  const skipRouting = overrides?.skipRouting === true;
  const activeConfig = resolveApiConfig(settings);
  const fallbackSettings = withApi(settings, overrides, activeConfig);

  const uniqueTexts = [];
  const groups = [];
  const seen = new Map();
  for (let i = 0; i < texts.length; i++) {
    const source = normalizeSource(texts[i]);
    if (!source) continue;
    let uid = seen.get(source);
    if (uid === undefined) {
      uid = uniqueTexts.length;
      seen.set(source, uid);
      uniqueTexts.push(source);
      groups.push([i]);
    } else {
      groups[uid].push(i);
    }
  }

  const planned = planRoutedBatches(uniqueTexts, settings, { skipRouting });
  if (!planned.length) return;

  const limit = Math.max(1, Math.min(8, Number(settings.concurrency) || 3));
  let cursor = 0;
  // 单次整页翻译只提示一次覆盖不足，避免逐批洗版式弹窗
  let warnedLowCoverage = false;
  const emitWarning = (reason, msg) => {
    if (warnedLowCoverage || !onWarning) return;
    warnedLowCoverage = true;
    onWarning(reason, msg);
  };
  // 单次整页翻译内的路由熔断表：某个路由模型失败回退后，本轮剩余同模型批次直接走默认模型
  const failedModelIds = new Set();

  // 某个 worker 遇到致命错误时立刻中止其余并发 worker，避免继续浪费额度
  const groupController = new AbortController();
  const onOuterAbort = () => groupController.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) groupController.abort(signal.reason);
    else signal.addEventListener('abort', onOuterAbort, { once: true });
  }

  const worker = async () => {
    while (cursor < planned.length) {
      if (groupController.signal.aborted) throw new DOMException('已取消', 'AbortError');
      const task = planned[cursor++];
      const routedModelId = task.apiConfig?.modelId;
      const canFallback =
        !skipRouting &&
        task.routed &&
        activeConfig &&
        routedModelId &&
        routedModelId !== activeConfig.modelId;

      const circuitOpen = canFallback && failedModelIds.has(routedModelId);
      let usedSettings = circuitOpen ? fallbackSettings : withApi(settings, overrides, task.apiConfig);

      try {
        let results;
        try {
          results = await translateBatchSafe(task.indices, uniqueTexts, usedSettings, groupController.signal, emitWarning);
        } catch (err) {
          if (circuitOpen || !canFallback || err?.name === 'AbortError' || groupController.signal.aborted) throw err;
          // 路由命中的模型不可用时，记录熔断并回退到默认主模型重试当前批次
          failedModelIds.add(routedModelId);
          usedSettings = fallbackSettings;
          results = await translateBatchSafe(task.indices, uniqueTexts, fallbackSettings, groupController.signal, emitWarning);
        }
        if (results.length) {
          const usedModel = usedSettings.model || '';
          const expanded = [];
          for (const { index: uid, text, cached } of results) {
            for (const origIdx of groups[uid]) {
              expanded.push({ index: origIdx, text, model: usedModel, cached: Boolean(cached) });
            }
          }
          onResults?.(expanded);
        }
      } catch (err) {
        if (!groupController.signal.aborted) groupController.abort(err);
        throw err;
      }
    }
  };

  try {
    await Promise.all(Array.from({ length: Math.min(limit, planned.length) }, worker));
  } finally {
    if (signal) signal.removeEventListener('abort', onOuterAbort);
    await cache.flush().catch(() => {});
  }
}
