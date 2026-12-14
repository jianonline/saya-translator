/**
 * 按段落长度自动路由模型的纯函数工具。
 *
 * 三段式区间（短 / 中 / 长）：
 *   - 短段落（length <= shortMaxLength）：优先使用 shortModelId（空则跟随当前模型）
 *   - 中段落（介于两者之间）：使用当前选中的模型（activeModelId）
 *   - 长段落（length >= longMinLength）：优先使用 longModelId（空则跟随当前模型）
 *
 * 只配短模型或只配长模型时自然退化为二段式路由；不碰 chrome.* API，
 * background / options / popup / 自检脚本都能直接 import。
 */

const CJK_REGEX = /[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g;

export const DEFAULT_MODEL_ROUTING = {
  enabled: false,
  metric: 'weighted_chars', // 'weighted_chars' | 'chars'
  shortMaxLength: 120,
  longMinLength: 600,
  shortModelId: '',
  longModelId: '',
};

function clampInt(value, min, max, fallback) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(max, Math.max(min, Math.round(num)));
}

/**
 * 规整路由配置：修正非法阈值、保证 longMinLength > shortMaxLength，
 * 并在传入 validModelIds 时清掉已删除的模型引用。
 */
export function normalizeModelRouting(input, validModelIds) {
  const src = input && typeof input === 'object' ? input : {};
  const metric = src.metric === 'chars' ? 'chars' : 'weighted_chars';
  const shortMaxLength = clampInt(src.shortMaxLength, 10, 10000, DEFAULT_MODEL_ROUTING.shortMaxLength);
  const rawLong = clampInt(src.longMinLength, 20, 50000, DEFAULT_MODEL_ROUTING.longMinLength);
  const longMinLength = Math.max(shortMaxLength + 1, rawLong);

  const validSet = Array.isArray(validModelIds) ? new Set(validModelIds) : null;
  const cleanId = (id) => {
    const str = typeof id === 'string' ? id.trim() : '';
    if (!str) return '';
    return validSet && !validSet.has(str) ? '' : str;
  };

  return {
    enabled: src.enabled === true,
    metric,
    shortMaxLength,
    longMinLength,
    shortModelId: cleanId(src.shortModelId),
    longModelId: cleanId(src.longModelId),
  };
}

/**
 * 测量段落长度。
 * 先剥离内联 HTML 标签、占位符并折叠空白，避免标记把短句误判成长段。
 * weighted_chars 模式下每个 CJK 字符按 2 计、其余按 1 计。
 */
export function measureParagraphLength(text, metric = 'weighted_chars') {
  const cleaned = String(text ?? '')
    .replace(/<\/?[a-zA-Z][^>]*>/g, '')
    .replace(/\{\{\d+\}\}/g, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleaned) return 0;
  if (metric === 'chars') return cleaned.length;

  const cjkMatches = cleaned.match(CJK_REGEX);
  return cleaned.length + (cjkMatches ? cjkMatches.length : 0);
}

/**
 * 根据段落长度决定命中的档位与目标 modelId。
 * 返回 { tier: 'default' | 'short' | 'medium' | 'long', modelId, length }。
 */
export function pickRouteTarget(text, routing, activeModelId = '', validModelIds) {
  const cfg = normalizeModelRouting(routing, validModelIds);
  const length = measureParagraphLength(text, cfg.metric);
  const fallbackId = typeof activeModelId === 'string' ? activeModelId : '';

  if (!cfg.enabled) {
    return { tier: 'default', modelId: fallbackId, length };
  }
  if (length <= cfg.shortMaxLength && cfg.shortModelId) {
    return { tier: 'short', modelId: cfg.shortModelId, length };
  }
  if (length >= cfg.longMinLength && cfg.longModelId) {
    return { tier: 'long', modelId: cfg.longModelId, length };
  }
  return { tier: 'medium', modelId: fallbackId, length };
}

/** 当前路由是否实质上会切到其他模型（用于状态展示） */
export function isRoutingActive(routing, activeModelId = '') {
  const cfg = normalizeModelRouting(routing);
  if (!cfg.enabled) return false;
  const shortDiff = Boolean(cfg.shortModelId && cfg.shortModelId !== activeModelId);
  const longDiff = Boolean(cfg.longModelId && cfg.longModelId !== activeModelId);
  return shortDiff || longDiff;
}
