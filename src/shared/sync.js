/**
 * 配置导入 / 导出（JSON）与 Chrome 账号同步（chrome.storage.sync）的纯函数工具。
 * 不碰 chrome.* API，options / 自检脚本都能直接 import。
 *
 * 设计要点：
 *  1. 导出与推送默认剥离 API Key，降低配置文件外泄风险；用户可显式勾选包含密钥。
 *  2. 导入或拉取时，如果对方配置里某供应商的 apiKey 为空，自动按 id 或 apiBaseUrl
 *     匹配并保留本机已有密钥，避免多设备同步时把本地 Key 清空。
 *  3. Chrome Sync 单键上限 8,192 字节，因此拆成 4 个小分片存储，并在打包前做 UTF-8 字节校验。
 */

import { migrateSettings } from './model-config.js';

export const EXPORT_FORMAT = 'saya-translator-settings';
export const EXPORT_VERSION = 1;

export const SYNC_KEYS = [
  'sayaSyncMeta',
  'sayaSyncProfiles',
  'sayaSyncPrefs',
  'sayaSyncRules',
  'sayaSyncGlossary',
];

/** 给 Chrome Sync 的 8192 字节单键上限留足安全余量 */
export const SYNC_ITEM_LIMIT = 7600;

const KNOWN_SETTING_KEYS = [
  'providers', 'models', 'activeModelId', 'modelRouting', 'rules',
  'targetLang', 'sourceLang', 'displayMode', 'hoverOriginal', 'subtitleTranslate', 'subtitleMode', 'glossary', 'extraPrompt',
  'inputTranslate', 'inputTargetLang', 'imageTranslate', 'imageModelId',
];

function normalizeUrlKey(url) {
  return String(url || '').trim().toLowerCase().replace(/\/+$/, '');
}

function utf8Bytes(str) {
  if (typeof TextEncoder === 'function') {
    return new TextEncoder().encode(str).length;
  }
  return str.length * 3;
}

/** 生成用于 JSON 导出或云端同步的干净配置包 */
export function sanitizeSettingsForExport(saved, { includeKeys = false, exportedAt } = {}) {
  const settings = migrateSettings(saved);
  const providers = settings.providers.map((p) => ({
    ...p,
    apiKey: includeKeys ? (p.apiKey || '') : '',
  }));

  return {
    format: EXPORT_FORMAT,
    version: EXPORT_VERSION,
    exportedAt: exportedAt || new Date().toISOString(),
    includeKeys: Boolean(includeKeys),
    settings: {
      providers,
      models: settings.models.map((m) => ({ ...m })),
      activeModelId: settings.activeModelId,
      temperature: settings.temperature,
      timeoutMs: settings.timeoutMs,
      stream: settings.stream,
      modelRouting: { ...settings.modelRouting },
      targetLang: settings.targetLang,
      sourceLang: settings.sourceLang,
      displayMode: settings.displayMode,
      hoverOriginal: settings.hoverOriginal,
      subtitleTranslate: settings.subtitleTranslate,
      subtitleMode: settings.subtitleMode,
      autoBubble: settings.autoBubble,
      inputTranslate: settings.inputTranslate,
      inputTargetLang: settings.inputTargetLang,
      glossary: settings.glossary,
      extraPrompt: settings.extraPrompt,
      imageTranslate: settings.imageTranslate,
      imageModelId: settings.imageModelId,
      imageMaxPerPage: settings.imageMaxPerPage,
      imageMinSide: settings.imageMinSide,
      imageOverlayOpacity: settings.imageOverlayOpacity,
      dynamicTranslate: settings.dynamicTranslate,
      chunkSize: settings.chunkSize,
      concurrency: settings.concurrency,
      rules: {
        blockSites: [...settings.rules.blockSites],
        autoSites: [...settings.rules.autoSites],
        alwaysLangs: [...settings.rules.alwaysLangs],
        neverLangs: [...settings.rules.neverLangs],
      },
      cacheEnabled: settings.cacheEnabled,
      maxCacheEntries: settings.maxCacheEntries,
    },
  };
}

/**
 * 解析导入的 JSON 文本或对象，并与本机配置合并（自动保留本机已有 API Key）。
 * 兼容标准导出包（{ format, settings }）与直接导出的裸 settings 对象。
 */
export function parseImportedSettings(rawInput, currentSaved = {}) {
  let parsed = rawInput;
  if (typeof rawInput === 'string') {
    try {
      parsed = JSON.parse(rawInput);
    } catch {
      const err = new Error('INVALID_JSON');
      err.code = 'INVALID_JSON';
      throw err;
    }
  }

  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    const err = new Error('INVALID_FORMAT');
    err.code = 'INVALID_FORMAT';
    throw err;
  }

  let candidate = parsed;
  let includeKeys = false;
  if (parsed.format === EXPORT_FORMAT && parsed.settings && typeof parsed.settings === 'object' && !Array.isArray(parsed.settings)) {
    candidate = parsed.settings;
    includeKeys = parsed.includeKeys === true;
  } else if (!KNOWN_SETTING_KEYS.some((key) => Object.prototype.hasOwnProperty.call(parsed, key))) {
    const err = new Error('INVALID_FORMAT');
    err.code = 'INVALID_FORMAT';
    throw err;
  }

  const migrated = migrateSettings(candidate);
  const current = migrateSettings(currentSaved);

  const keyById = new Map();
  const keyByUrl = new Map();
  for (const p of current.providers) {
    if (!p?.apiKey) continue;
    if (p.id) keyById.set(p.id, p.apiKey);
    const urlKey = normalizeUrlKey(p.apiBaseUrl);
    if (urlKey && !keyByUrl.has(urlKey)) keyByUrl.set(urlKey, p.apiKey);
  }

  let preservedKeysCount = 0;
  migrated.providers = migrated.providers.map((p) => {
    if (p.apiKey) return p;
    const matched = keyById.get(p.id) || keyByUrl.get(normalizeUrlKey(p.apiBaseUrl)) || '';
    if (matched) preservedKeysCount += 1;
    return matched ? { ...p, apiKey: matched } : p;
  });

  return {
    settings: migrated,
    includeKeys,
    preservedKeysCount,
  };
}

/** 将设置分片打包为适合 chrome.storage.sync 的 5 个小对象（术语表独立分片），超单键配额时抛 SYNC_QUOTA_EXCEEDED */
export function packForChromeSync(saved, { includeKeys = false, updatedAt } = {}) {
  const pkg = sanitizeSettingsForExport(saved, { includeKeys, exportedAt: updatedAt });
  const s = pkg.settings;

  const shards = {
    sayaSyncMeta: {
      format: EXPORT_FORMAT,
      version: EXPORT_VERSION,
      updatedAt: pkg.exportedAt,
      includeKeys: pkg.includeKeys,
    },
    sayaSyncProfiles: {
      providers: s.providers,
      models: s.models,
      activeModelId: s.activeModelId,
      modelRouting: s.modelRouting,
      imageModelId: s.imageModelId,
    },
    sayaSyncPrefs: {
      temperature: s.temperature,
      timeoutMs: s.timeoutMs,
      stream: s.stream,
      targetLang: s.targetLang,
      sourceLang: s.sourceLang,
      displayMode: s.displayMode,
      hoverOriginal: s.hoverOriginal,
      subtitleTranslate: s.subtitleTranslate,
      subtitleMode: s.subtitleMode,
      autoBubble: s.autoBubble,
      inputTranslate: s.inputTranslate,
      inputTargetLang: s.inputTargetLang,
      imageTranslate: s.imageTranslate,
      imageMaxPerPage: s.imageMaxPerPage,
      imageMinSide: s.imageMinSide,
      imageOverlayOpacity: s.imageOverlayOpacity,
      dynamicTranslate: s.dynamicTranslate,
      chunkSize: s.chunkSize,
      concurrency: s.concurrency,
      cacheEnabled: s.cacheEnabled,
      maxCacheEntries: s.maxCacheEntries,
    },
    sayaSyncRules: {
      rules: s.rules,
    },
    sayaSyncGlossary: {
      glossary: s.glossary,
      extraPrompt: s.extraPrompt,
    },
  };

  for (const [key, value] of Object.entries(shards)) {
    const size = utf8Bytes(key) + utf8Bytes(JSON.stringify(value));
    if (size > SYNC_ITEM_LIMIT) {
      const err = new Error('SYNC_QUOTA_EXCEEDED');
      err.code = 'SYNC_QUOTA_EXCEEDED';
      err.shard = key;
      err.bytes = size;
      throw err;
    }
  }

  return shards;
}

/** 从 chrome.storage.sync 读出的分片还原完整设置（向后兼容旧 4 分片格式）；云端无数据时返回 null */
export function unpackFromChromeSync(stored, currentSaved = {}) {
  const meta = stored?.sayaSyncMeta;
  if (!meta || meta.format !== EXPORT_FORMAT) return null;

  const combined = {
    ...(stored.sayaSyncProfiles || {}),
    ...(stored.sayaSyncPrefs || {}),
    ...(stored.sayaSyncRules || {}),
    ...(stored.sayaSyncGlossary || {}),
  };

  const result = parseImportedSettings(
    { format: EXPORT_FORMAT, version: meta.version || EXPORT_VERSION, includeKeys: meta.includeKeys === true, settings: combined },
    currentSaved
  );

  return {
    ...result,
    updatedAt: typeof meta.updatedAt === 'string' ? meta.updatedAt : '',
  };
}

export const DEFAULT_WEBDAV_FILENAME = 'saya-translator-settings.json';

/**
 * 拼接 WebDAV 配置文件完整地址：
 *  - 若用户直接填了以 .json 结尾的文件地址，原样使用
 *  - 否则视为目录地址，自动拼接文件名
 */
export function buildWebdavFileUrl(baseUrl, filename = DEFAULT_WEBDAV_FILENAME) {
  const raw = String(baseUrl || '').trim();
  if (!/^https?:\/\/.+/i.test(raw)) {
    const err = new Error('INVALID_WEBDAV_URL');
    err.code = 'INVALID_WEBDAV_URL';
    throw err;
  }
  let parsed;
  try {
    parsed = new URL(raw);
  } catch {
    const err = new Error('INVALID_WEBDAV_URL');
    err.code = 'INVALID_WEBDAV_URL';
    throw err;
  }
  if (/\.json$/i.test(parsed.pathname)) return raw;
  const cleanName = String(filename || '').trim().replace(/^\/+/, '') || DEFAULT_WEBDAV_FILENAME;
  const encodedName = cleanName.split('/').filter(Boolean).map(encodeURIComponent).join('/') || DEFAULT_WEBDAV_FILENAME;
  parsed.pathname = `${parsed.pathname.replace(/\/+$/, '')}/${encodedName}`;
  return parsed.toString();
}

/** 构造支持 UTF-8 字符的 HTTP Basic Auth 请求头 */
export function buildBasicAuthHeader(username, password) {
  const user = String(username ?? '');
  const pass = String(password ?? '');
  if (!user && !pass) return '';
  const text = `${user}:${pass}`;
  if (typeof TextEncoder === 'function') {
    const bytes = new TextEncoder().encode(text);
    let binary = '';
    for (let i = 0; i < bytes.length; i++) binary += String.fromCharCode(bytes[i]);
    return `Basic ${btoa(binary)}`;
  }
  return `Basic ${btoa(text)}`;
}
