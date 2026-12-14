/**
 * 供应商 / 模型的纯函数工具：迁移旧设置、解析当前模型、增删改。
 * 这里不碰 chrome.* API，popup / options / background / 自检脚本都能直接 import。
 */

import { DEFAULT_PROVIDERS, DEFAULT_MODELS, DEFAULT_SETTINGS } from './defaults.js';
import { normalizeRules } from './rules.js';
import { normalizeModelRouting, pickRouteTarget } from './routing.js';

let counter = 0;

/** 生成一个稳定的本地 id（不需要全局唯一，只要同一份设置里不重名） */
export function newId(prefix) {
  counter += 1;
  return `${prefix}-${Date.now().toString(36)}${counter.toString(36)}`;
}

/**
 * 把任意历史设置补全成新结构。
 * 老版本只有 apiBaseUrl / apiKey / model 三个平铺字段，这里会迁移成
 * 「原来的配置」供应商 + 一个模型，并选中它，用户不会丢配置。
 */
export function migrateSettings(saved) {
  const raw = saved && typeof saved === 'object' ? saved : {};
  const settings = { ...DEFAULT_SETTINGS, ...raw };

  const rawProviders = Array.isArray(raw.providers) ? raw.providers.filter((p) => p && p.id) : [];
  const rawModels = Array.isArray(raw.models) ? raw.models.filter((m) => m && m.id) : [];
  // 注意：不能拿合并后的 settings 判断——DEFAULT_SETTINGS 自带 providers/models，
  // 那样任何老设置都会被判成「已经有配置」，用户的地址和密钥就被默认值顶掉了。
  // 反过来也不能要求 models 同时非空：删掉唯一持有模型的供应商时会留下「有供应商、
  // 暂时没有模型」的合法中间态，这时整份密钥都在，绝不能用默认值覆盖。
  const hasProfiles = rawProviders.length > 0;

  if (!hasProfiles) {
    const legacyUrl = typeof raw.apiBaseUrl === 'string' ? raw.apiBaseUrl.trim() : '';
    if (legacyUrl || raw.model) {
      const providerId = 'p-legacy';
      const modelId = 'm-legacy';
      settings.providers = [{
        id: providerId,
        label: '原来的配置',
        apiBaseUrl: legacyUrl || DEFAULT_PROVIDERS[0].apiBaseUrl,
        apiKey: raw.apiKey || '',
      }];
      settings.models = [{
        id: modelId,
        label: raw.model || '默认模型',
        providerId,
        model: raw.model || 'deepseek-chat',
        vision: false,
      }];
      settings.activeModelId = modelId;
    } else {
      settings.providers = DEFAULT_PROVIDERS.map((p) => ({ ...p }));
      settings.models = DEFAULT_MODELS.map((m) => ({ ...m }));
      settings.activeModelId = DEFAULT_SETTINGS.activeModelId;
    }
  } else {
    settings.providers = rawProviders.map((p) => ({ ...p }));
    const providerIds = new Set(settings.providers.map((p) => p.id));
    settings.models = rawModels
      .filter((m) => providerIds.has(m.providerId))
      .map((m) => ({ ...m }));
  }

  if (!settings.models.some((m) => m.id === settings.activeModelId)) {
    settings.activeModelId = settings.models[0]?.id || '';
  }
  // rules 是对象，浅合并会把「只写过 blockSites」的旧数据变成另外三项 undefined
  settings.rules = normalizeRules({ ...DEFAULT_SETTINGS.rules, ...(raw.rules || {}) });
  settings.modelRouting = normalizeModelRouting(raw.modelRouting, settings.models.map((m) => m.id));
  const rawImageModelId = typeof raw.imageModelId === 'string' ? raw.imageModelId.trim() : '';
  settings.imageModelId = settings.models.some((m) => m.id === rawImageModelId && m.vision)
    ? rawImageModelId
    : '';
  const rawOpacity = Number(settings.imageOverlayOpacity);
  settings.imageOverlayOpacity = Number.isFinite(rawOpacity)
    ? Math.min(1, Math.max(0.3, rawOpacity))
    : DEFAULT_SETTINGS.imageOverlayOpacity;
  return settings;
}

function buildApiConfig(settings, model) {
  if (!model) return null;
  const provider = settings.providers.find((p) => p.id === model.providerId);
  if (!provider || !provider.apiBaseUrl || !model.model) return null;
  return {
    providerId: provider.id,
    providerLabel: provider.label || '未命名供应商',
    modelId: model.id,
    modelLabel: model.label || model.model,
    model: model.model,
    apiBaseUrl: provider.apiBaseUrl,
    apiKey: provider.apiKey || '',
    vision: Boolean(model.vision),
    temperature: settings.temperature,
    timeoutMs: settings.timeoutMs,
    stream: settings.stream,
  };
}

/** 按指定 modelId 解析模型与供应商配置；找不到或未配好时返回 null */
export function resolveApiConfigById(saved, modelId) {
  if (!modelId) return null;
  const settings = migrateSettings(saved);
  const model = settings.models.find((m) => m.id === modelId);
  return buildApiConfig(settings, model);
}

/** 当前选中的模型 + 它所属的供应商；没配好时返回 null */
export function resolveApiConfig(saved) {
  const settings = migrateSettings(saved);
  const model = settings.models.find((m) => m.id === settings.activeModelId) || settings.models[0];
  return buildApiConfig(settings, model);
}

/** 解析图片翻译使用的模型配置：优先使用单独指定的视觉模型，未指定则跟随当前模型 */
export function resolveVisionApiConfig(saved) {
  const settings = migrateSettings(saved);
  if (settings.imageModelId) {
    const dedicated = resolveApiConfigById(settings, settings.imageModelId);
    if (dedicated && dedicated.vision) return dedicated;
  }
  return resolveApiConfig(settings);
}

/**
 * 根据段落长度解析本次翻译应使用的模型配置。
 * 若命中规则对应的模型未配好（如缺远程 API Key），自动回落到当前默认模型。
 */
export function resolveRoutedApiConfig(text, saved) {
  const settings = migrateSettings(saved);
  const active = resolveApiConfig(settings);
  if (!active) return null;
  const route = pickRouteTarget(text, settings.modelRouting, active.modelId, settings.models.map((m) => m.id));
  if (route.modelId && route.modelId !== active.modelId) {
    const target = resolveApiConfigById(settings, route.modelId);
    if (target && isConfigReady(target)) {
      return { ...target, routeTier: route.tier, routeLength: route.length, routed: true };
    }
  }
  return { ...active, routeTier: route.tier, routeLength: route.length, routed: false };
}

/** 本地及局域网（含 .local mDNS）地址不强制要求填写 API Key */
export function isLocalEndpoint(apiBaseUrl) {
  let host = '';
  try {
    host = new URL(apiBaseUrl).hostname.toLowerCase();
  } catch {
    return false;
  }
  return /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host)
    || /\.local$/.test(host);
}

export function isConfigReady(config) {
  if (!config?.apiBaseUrl || !config?.model) return false;
  return Boolean(config.apiKey) || isLocalEndpoint(config.apiBaseUrl);
}

/** 新增或更新供应商（按 id 匹配），返回新的 providers 数组 */
export function upsertProvider(providers, provider) {
  const list = Array.isArray(providers) ? providers.slice() : [];
  const index = list.findIndex((p) => p.id === provider.id);
  if (index >= 0) list[index] = { ...list[index], ...provider };
  else list.push({ ...provider, id: provider.id || newId('p') });
  return list;
}

/** 新增或更新模型，返回新的 models 数组 */
export function upsertModel(models, model) {
  const list = Array.isArray(models) ? models.slice() : [];
  const index = list.findIndex((m) => m.id === model.id);
  if (index >= 0) list[index] = { ...list[index], ...model };
  else list.push({ ...model, id: model.id || newId('m') });
  return list;
}

/**
 * 删除一个供应商：连带删掉它下面的模型，并把选中项挪到还能用的模型上。
 * 返回可直接 set 的补丁对象。
 */
export function removeProvider(settings, providerId) {
  const providers = settings.providers.filter((p) => p.id !== providerId);
  const models = settings.models.filter((m) => m.providerId !== providerId);
  const activeModelId = models.some((m) => m.id === settings.activeModelId)
    ? settings.activeModelId
    : models[0]?.id || '';
  const modelRouting = normalizeModelRouting(settings.modelRouting, models.map((m) => m.id));
  const imageModelId = models.some((m) => m.id === settings.imageModelId && m.vision)
    ? settings.imageModelId
    : '';
  return { providers, models, activeModelId, modelRouting, imageModelId };
}

/** 删除一个模型，选中项若被删则顺延 */
export function removeModel(settings, modelId) {
  const models = settings.models.filter((m) => m.id !== modelId);
  const activeModelId = models.some((m) => m.id === settings.activeModelId)
    ? settings.activeModelId
    : models[0]?.id || '';
  const modelRouting = normalizeModelRouting(settings.modelRouting, models.map((m) => m.id));
  const imageModelId = models.some((m) => m.id === settings.imageModelId && m.vision)
    ? settings.imageModelId
    : '';
  return { models, activeModelId, modelRouting, imageModelId };
}

/** 某个供应商下有几个模型（删除前提示用） */
export function countModelsOf(settings, providerId) {
  return settings.models.filter((m) => m.providerId === providerId).length;
}

/** 当前模型的展示文案，如「DeepSeek Chat · DeepSeek」 */
export function describeActiveModel(settings) {
  const config = resolveApiConfig(settings);
  if (!config) {
    const lang = typeof globalThis.chrome?.i18n?.getUILanguage === 'function'
      ? globalThis.chrome.i18n.getUILanguage()
      : (globalThis.navigator?.language || '');
    return !lang || /^zh/i.test(lang) ? '未配置模型' : 'No model configured';
  }
  return `${config.modelLabel} · ${config.providerLabel}`;
}
