/**
 * 图片翻译：下载图片 → 压成 base64 JPEG → 交给多模态模型 → 解析出文字与坐标。
 *
 * 刻意不依赖任何 chrome.* API，方便 tools/verify-image.mjs 直接在 Node 里跑；
 * 用到的浏览器能力只有 fetch / createImageBitmap / OffscreenCanvas（MV3 service worker 都支持）。
 *
 * 分工：
 *  - loadImageForVision：只管把图片变成模型能吃的 data URL，并顺手压缩。
 *  - buildVisionMessages：只管提示词与消息体，不碰网络。
 *  - parseVisionResult：只管容错解析，解析失败返回空结果，不抛。
 *  - translateImage：把上面三步串起来；缓存、统计、重试都留给上层。
 */

import { chatCompletion } from './llm.js';

/** 超过这个大小直接拒绝，避免把显存/上下文撑爆（base64 还会再涨 1/3） */
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const DEFAULT_MAX_SIDE = 1280;
const JPEG_QUALITY = 0.85;
/** 分块拼 base64，避免 String.fromCharCode(...arr) 在大图上爆栈 */
const BASE64_CHUNK = 0x8000;

/** 图片加载阶段的预期错误（用类型区分，避免把网络异常也当成「不是图片」） */
class ImageLoadError extends Error {
  constructor(message) {
    super(message);
    this.name = 'ImageLoadError';
  }
}

function withTimeout(signal, timeoutMs) {
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(
    () => controller.abort(),
    Math.max(1000, Number(timeoutMs) || 20000)
  );
  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    },
  };
}

/** Uint8Array → base64（分块，绝不展开整个数组） */
function bytesToBase64(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + BASE64_CHUNK));
  }
  return btoa(binary);
}

/** Node 环境下无 navigator.language 时默认中文，保持 verify-image.mjs 稳定 */
function isZhLocale() {
  const lang = typeof globalThis.navigator?.language === 'string' ? globalThis.navigator.language : '';
  return !lang || /^zh/i.test(lang);
}

function msg(zh, en) {
  return isZhLocale() ? zh : en;
}

/**
 * 下载一张图片并规整成 base64 JPEG。
 *
 * @param {string} url 图片地址（http/https/data: 都可以）
 * @param {object} [opts]
 * @param {number} [opts.maxSide=1280] 长边上限，超过就等比缩小
 * @param {number} [opts.timeoutMs=20000] 下载超时
 * @param {AbortSignal} [opts.signal] 外部取消信号
 * @returns {Promise<{dataUrl:string,width:number,height:number,bytes:number,originalWidth:number,originalHeight:number}>}
 */
export async function loadImageForVision(url, { maxSide = DEFAULT_MAX_SIDE, timeoutMs = 20000, signal } = {}) {
  const src = typeof url === 'string' ? url.trim() : '';
  if (!src) throw new ImageLoadError(msg('图片地址为空', 'Image URL is empty'));

  const guard = withTimeout(signal, timeoutMs);
  let blob;
  try {
    const fetchOnce = async (credentials) => {
      try {
        return await fetch(src, { signal: guard.signal, credentials });
      } catch (err) {
        if (err?.name === 'AbortError' || guard.signal.aborted) {
          throw new ImageLoadError(
            signal?.aborted
              ? msg('已取消加载图片', 'Image loading cancelled')
              : msg('加载图片超时', 'Timed out loading image')
          );
        }
        throw new ImageLoadError(msg(`下载图片失败：${err?.message || err}`, `Failed to download image: ${err?.message || err}`));
      }
    };

    const isImageLikeType = (ct) => ct.startsWith('image/') || ct.includes('octet-stream');

    // 默认不带 cookie，避免把登录态发给无关图床；
    // 但若遇到 401/403 或重定向到登录页 HTML，自动带凭据重试一次，兼容需要登录态的图片。
    let response = await fetchOnce('omit');
    const firstType = (response.headers.get('content-type') || '').toLowerCase();
    const isHttp = /^https?:/i.test(src);
    if (
      isHttp &&
      (response.status === 401 || response.status === 403 || (response.ok && !isImageLikeType(firstType)))
    ) {
      response.body?.cancel?.().catch(() => {});
      response = await fetchOnce('include');
    }

    if (!response.ok) {
      throw new ImageLoadError(msg(`图片下载失败（HTTP ${response.status}）`, `Image download failed (HTTP ${response.status})`));
    }

    const type = (response.headers.get('content-type') || '').toLowerCase();
    if (!isImageLikeType(type)) {
      throw new ImageLoadError(msg(`不是图片：${type || '未知 content-type'}`, `Not an image: ${type || 'unknown content-type'}`));
    }
    if (type.startsWith('image/svg')) {
      throw new ImageLoadError(msg('不支持 SVG 矢量图', 'SVG images are not supported'));
    }

    const declared = Number(response.headers.get('content-length') || 0);
    if (declared > MAX_IMAGE_BYTES) {
      const mb = (declared / 1024 / 1024).toFixed(1);
      throw new ImageLoadError(msg(`图片太大：${mb}MB，上限 8MB`, `Image too large: ${mb}MB (max 8MB)`));
    }

    try {
      blob = await response.blob();
    } catch (err) {
      if (err?.name === 'AbortError' || guard.signal.aborted) {
        throw new ImageLoadError(
          signal?.aborted
            ? msg('已取消加载图片', 'Image loading cancelled')
            : msg('加载图片超时', 'Timed out loading image')
        );
      }
      throw new ImageLoadError(msg(`读取图片失败：${err?.message || err}`, `Failed to read image: ${err?.message || err}`));
    }
  } finally {
    guard.cleanup();
  }

  if (!blob || blob.size === 0) throw new ImageLoadError(msg('图片下载失败：文件为空', 'Image download failed: empty file'));
  if (blob.size > MAX_IMAGE_BYTES) {
    const mb = (blob.size / 1024 / 1024).toFixed(1);
    throw new ImageLoadError(msg(`图片太大：${mb}MB，上限 8MB`, `Image too large: ${mb}MB (max 8MB)`));
  }

  if (typeof createImageBitmap !== 'function') {
    throw new ImageLoadError(msg('当前环境不支持 createImageBitmap，无法读取图片', 'createImageBitmap is not supported in this environment'));
  }

  let bitmap;
  try {
    bitmap = await createImageBitmap(blob);
  } catch (err) {
    throw new ImageLoadError(msg(`无法解码图片：${err?.message || err}`, `Failed to decode image: ${err?.message || err}`));
  }

  try {
    const originalWidth = bitmap.width;
    const originalHeight = bitmap.height;
    if (!originalWidth || !originalHeight) throw new ImageLoadError(msg('图片宽高无效', 'Invalid image dimensions'));

    const limit = Number(maxSide) > 0 ? Number(maxSide) : DEFAULT_MAX_SIDE;
    const scale = Math.min(1, limit / Math.max(originalWidth, originalHeight));
    const width = Math.max(1, Math.round(originalWidth * scale));
    const height = Math.max(1, Math.round(originalHeight * scale));

    if (typeof OffscreenCanvas !== 'function') {
      throw new ImageLoadError(msg('当前环境不支持 OffscreenCanvas，无法压缩图片', 'OffscreenCanvas is not supported in this environment'));
    }

    const canvas = new OffscreenCanvas(width, height);
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new ImageLoadError(msg('无法创建 2D 画布，图片压缩失败', 'Failed to create 2D canvas for image compression'));
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';
    // JPEG 没有透明通道，先铺白底，避免 PNG 的透明区域变成黑块
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(bitmap, 0, 0, width, height);

    const outBlob = await canvas.convertToBlob({ type: 'image/jpeg', quality: JPEG_QUALITY });
    const bytes = new Uint8Array(await outBlob.arrayBuffer());

    return {
      dataUrl: `data:image/jpeg;base64,${bytesToBase64(bytes)}`,
      width,
      height,
      bytes: outBlob.size,
      originalWidth,
      originalHeight,
    };
  } finally {
    bitmap.close?.();
  }
}

/** 把术语表（每行「原文=译文」）整理成提示词里的一段；原样保留，避免误伤 URL 里的冒号 */
function formatGlossary(glossary) {
  return String(glossary || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => '- ' + line)
    .join('\n');
}

/**
 * 构造多模态消息：system 定规则，user 是一段文字 + 一张图。
 * 模型必须只回 JSON，解析才能稳定。
 *
 * @param {object} opts
 * @param {string} opts.imageDataUrl data:image/jpeg;base64,... （loadImageForVision 的产物）
 * @param {string} [opts.targetLang='简体中文']
 * @param {string} [opts.sourceLang='自动识别']
 * @param {string} [opts.glossary=''] 每行「原文=译文」
 * @param {string} [opts.extraPrompt='']
 * @returns {Array<{role:string, content:string|Array<object>}>}
 */
export function buildVisionMessages({
  imageDataUrl,
  targetLang = '简体中文',
  sourceLang = '自动识别',
  glossary = '',
  extraPrompt = '',
} = {}) {
  const target = String(targetLang || '').trim() || '简体中文';
  const source = String(sourceLang || '').trim();
  const sourceLine = !source || source === '自动识别'
    ? '源语言请自动判断。'
    : `源语言可能是 ${source}，若判断不符请以实际内容为准。`;

  const glossaryBlock = formatGlossary(glossary);
  const extra = String(extraPrompt || '').trim();

  const system = [
    '你是一名专业的图像翻译助手。',
    `请识别图片中所有可读文字，按视觉顺序（从上到下、从左到右）翻译成${target}。${sourceLine}`,
    '',
    '输出规则：',
    '1. 只输出一个 JSON 对象，不要 Markdown 代码围栏，不要任何解释或前后缀。',
    '2. 格式严格为：{"texts":[{"text":"原文","translation":"译文","box":[x,y,w,h]}]}',
    '3. box 是文字区域的归一化坐标：[左上角 x, 左上角 y, 宽, 高]，取值 0~1，原点在图片左上角。',
    '4. 按视觉顺序排列；同一句话被排版拆成多行时合并成一条，不要逐行拆碎。',
    '5. 没有把握辨认的文字不要输出。',
    '6. 纯装饰文字、Logo 和图标里的品牌字样不翻译、也不输出。',
    '7. 图中没有可翻译文字时，输出 {"texts":[]}。',
    '8. translation 只写译文本身，不要「译文：」前缀、不要引号、不要重复原文。',
    glossaryBlock ? `9. 术语必须按下面的对照表统一（每行「原文 = 译文」）：\n${glossaryBlock}` : '',
    extra ? `补充要求：${extra}` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return [
    { role: 'system', content: system },
    {
      role: 'user',
      content: [
        { type: 'text', text: `请识别这张图片里的文字，并翻译成${target}。只返回约定的 JSON。` },
        { type: 'image_url', image_url: { url: String(imageDataUrl || '') } },
      ],
    },
  ];
}

/** 从文本里按括号配对抠出 JSON 片段（字符串内的括号不计数） */
function balancedSlice(text, start) {
  const open = text[start];
  const close = open === '{' ? '}' : ']';
  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = start; i < text.length; i++) {
    const ch = text[i];
    if (inString) {
      if (escaped) escaped = false;
      else if (ch === '\\') escaped = true;
      else if (ch === '"') inString = false;
      continue;
    }
    if (ch === '"') {
      inString = true;
      continue;
    }
    if (ch === open) depth++;
    else if (ch === close) {
      depth--;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return '';
}

/** 收集候选 JSON 文本：原文、代码围栏内容、以及各处括号配对出来的片段 */
function collectJsonCandidates(raw) {
  const list = [];
  const seen = new Set();
  const push = (value) => {
    const v = String(value ?? '').trim();
    if (!v || seen.has(v)) return;
    seen.add(v);
    list.push(v);
  };

  push(raw);

  const fenced = [];
  const fenceRe = /```[ \t]*(?:json|JSON)?[ \t]*\r?\n?([\s\S]*?)```/g;
  let match;
  while ((match = fenceRe.exec(raw))) fenced.push(match[1]);
  for (const body of fenced) push(body);

  // 对原文和围栏内容都做一次括号扫描；模型爱在 JSON 前后写「结果如下：」「希望对你有帮助」。
  for (const source of list.slice()) {
    let tried = 0;
    for (let i = 0; i < source.length && tried < 40; i++) {
      const ch = source[i];
      if (ch !== '{' && ch !== '[') continue;
      const slice = balancedSlice(source, i);
      if (!slice) continue;
      push(slice);
      tried++;
    }
  }

  return list;
}

/** 宽容的数字读取：支持 12、"12"、"12px" */
function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string') {
    const n = Number(value.trim().replace(/px$/i, ''));
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}

function clamp01(value) {
  return Math.min(1, Math.max(0, value));
}

/**
 * 归一化一个 box。支持 [x,y,w,h]、{x,y,w,h}/{x,y,width,height}、{x1,y1,x2,y2}
 * 以及显式两点式 bbox_2d: [x1,y1,x2,y2]。
 * 给了图片宽高且数值明显大于 1 时按像素处理；未给宽高且数值在 (1.5, 1000] 时按 0~1000 归一化坐标处理。
 * 坐标一律 clamp 到 [0,1]，宽高必须 > 0，否则返回 null（调用方丢弃该条）。
 */
function normalizeBox(box, imageWidth, imageHeight, { isTwoPoint = false } = {}) {
  let x;
  let y;
  let w;
  let h;
  let adjusted = false;

  if (Array.isArray(box) && box.length >= 4) {
    const [a, b, c, d] = [toNumber(box[0]), toNumber(box[1]), toNumber(box[2]), toNumber(box[3])];
    if (isTwoPoint) {
      x = a;
      y = b;
      w = c - a;
      h = d - b;
      adjusted = true;
    } else {
      [x, y, w, h] = [a, b, c, d];
    }
  } else if (box && typeof box === 'object') {
    if (box.x1 !== undefined && box.y1 !== undefined && box.x2 !== undefined && box.y2 !== undefined) {
      x = toNumber(box.x1);
      y = toNumber(box.y1);
      w = toNumber(box.x2) - x;
      h = toNumber(box.y2) - y;
      adjusted = true;
    } else {
      x = toNumber(box.x);
      y = toNumber(box.y);
      w = toNumber(box.w ?? box.width);
      h = toNumber(box.h ?? box.height);
    }
  } else {
    return null;
  }

  if (![x, y, w, h].every(Number.isFinite)) return null;

  const iw = Number(imageWidth);
  const ih = Number(imageHeight);
  const hasSize = Number.isFinite(iw) && iw > 0 && Number.isFinite(ih) && ih > 0;

  const magnitude = Math.max(Math.abs(x), Math.abs(y), Math.abs(w), Math.abs(h));
  // 1.5 而不是 1：既接住像素/千分比坐标，又不把「0~1 但略微越界」的框误判。
  if (magnitude > 1.5) {
    if (hasSize) {
      x /= iw;
      y /= ih;
      w /= iw;
      h /= ih;
      adjusted = true;
    } else if (magnitude > 10 && magnitude <= 1000) {
      // 未提供图片尺寸时，兼容 Qwen-VL / Gemini 常用的 0~1000 归一化坐标系（>10 避免把越界的 0~1 坐标如 2 误判为千分比）
      x /= 1000;
      y /= 1000;
      w /= 1000;
      h /= 1000;
      adjusted = true;
    }
  }

  const before = [x, y, w, h];
  const x2 = x + w;
  const y2 = y + h;
  x = clamp01(x);
  y = clamp01(y);
  w = clamp01(x2) - x;
  h = clamp01(y2) - y;
  if (!(w > 0) || !(h > 0)) return null;

  if (before.some((value, index) => Math.abs(value - [x, y, w, h][index]) > 1e-9)) {
    adjusted = true;
  }

  return { box: { x, y, w, h }, adjusted };
}

function extractVisionEntries(root) {
  if (Array.isArray(root)) return { entries: root, shapeRepaired: true, explicitEmpty: false };
  if (Array.isArray(root.texts)) return { entries: root.texts, shapeRepaired: false, explicitEmpty: root.texts.length === 0 };
  if (Array.isArray(root.items)) return { entries: root.items, shapeRepaired: true, explicitEmpty: root.items.length === 0 };
  if (Array.isArray(root.results)) return { entries: root.results, shapeRepaired: true, explicitEmpty: root.results.length === 0 };
  if (Array.isArray(root.translations)) return { entries: root.translations, shapeRepaired: true, explicitEmpty: root.translations.length === 0 };
  if (typeof root.translation === 'string' || typeof root.text === 'string') {
    return { entries: [root], shapeRepaired: true, explicitEmpty: false };
  }
  return { entries: [], shapeRepaired: false, explicitEmpty: false };
}

/**
 * 容错解析模型输出。
 *
 * @param {string} text 模型原始输出
 * @param {{imageWidth?:number, imageHeight?:number}} [opts] 给了宽高才能把像素坐标归一化
 * @returns {{items:Array<{text:string,translation:string,box:{x:number,y:number,w:number,h:number}}>, repaired:boolean}}
 *   repaired 表示原文经过清理（去围栏/抠 JSON/坐标换算/clamp），便于上层观测模型是否听话。
 */
export function parseVisionResult(text, { imageWidth, imageHeight } = {}) {
  const raw = typeof text === 'string' ? text : '';
  if (!raw.trim()) return { items: [], repaired: false };

  // 先剥离推理模型的 <think>...</think>（及无开头标签的裸闭合 ...</think>），避免块内示例坐标干扰 JSON 提取
  let cleanedRaw = raw.replace(/<think>[\s\S]*?<\/think>/gi, '');
  if (!/<think>/i.test(cleanedRaw) && /<\/think>/i.test(cleanedRaw)) {
    cleanedRaw = cleanedRaw.replace(/^[\s\S]*?<\/think>\s*/i, '');
  }
  cleanedRaw = cleanedRaw.trim();
  if (!cleanedRaw) return { items: [], repaired: false };

  let emptyFallback = null;

  for (const candidate of collectJsonCandidates(cleanedRaw)) {
    let root;
    try {
      const value = JSON.parse(candidate);
      if (!value || typeof value !== 'object') continue;
      root = value;
    } catch {
      continue;
    }

    const { entries, shapeRepaired, explicitEmpty } = extractVisionEntries(root);
    const items = [];
    let boxRepaired = false;

    for (const entry of entries) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;

      const translation = typeof entry.translation === 'string' ? entry.translation.trim() : '';
      if (!translation) continue; // 缺译文或空串：丢弃

      const sourceText = entry.text == null ? '' : String(entry.text).trim();
      const rawBox = entry.box ?? entry.bbox ?? entry.rect ?? entry.region ?? entry.bbox_2d;
      const isTwoPoint = rawBox === entry.bbox_2d && entry.box == null && entry.bbox == null && entry.rect == null && entry.region == null;
      const normalized = normalizeBox(rawBox, imageWidth, imageHeight, { isTwoPoint });
      if (!normalized) continue; // 没有可用 box，或宽高 <= 0：丢弃

      if (normalized.adjusted) boxRepaired = true;
      items.push({ text: sourceText, translation, box: normalized.box });
    }

    const repaired = candidate !== raw.trim() || shapeRepaired || boxRepaired;
    if (items.length > 0) {
      return { items, repaired };
    }
    // 记录显式空结果（如 {"texts":[]}），但继续尝试后续候选，防止前言里的 [0.1,0.2,0.3,0.4] 提前截断
    if (explicitEmpty && !emptyFallback) {
      emptyFallback = { items: [], repaired };
    }
  }

  return emptyFallback || { items: [], repaired: false };
}

/**
 * 一步到位：下载图片 → 构造消息 → 调模型 → 解析结果。
 * 不缓存、不统计、不重试，全部留给上层决定。
 *
 * @param {object} opts
 * @param {object} opts.config resolveApiConfig 的返回值（或任意含 apiBaseUrl/apiKey/model 的对象）
 * @param {string} opts.imageUrl
 * @param {object} [opts.options] targetLang/sourceLang/glossary/extraPrompt + maxSide/timeoutMs
 * @param {AbortSignal} [opts.signal]
 * @returns {Promise<{items:Array<object>, repaired:boolean, image:object}>}
 */
export async function translateImage({ config, imageUrl, options = {}, signal } = {}) {
  const { maxSide, timeoutMs, ...promptOptions } = options || {};
  const image = await loadImageForVision(imageUrl, { maxSide, timeoutMs, signal });
  const messages = buildVisionMessages({ imageDataUrl: image.dataUrl, ...promptOptions });
  const raw = await chatCompletion({ settings: config, messages, stream: false, signal });
  return {
    ...parseVisionResult(raw, { imageWidth: image.width, imageHeight: image.height }),
    image,
  };
}
