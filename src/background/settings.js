/**
 * 设置项的默认值与读写。
 * 所有设置统一存在 chrome.storage.local 的 settings 键下，
 * 内容脚本 / popup / options 都读同一份，避免多份真相。
 */

export const SETTINGS_KEY = 'settings';

export const DEFAULT_SETTINGS = {
  // —— 接口 ——
  apiBaseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-chat',
  temperature: 0.2,
  timeoutMs: 60000,
  stream: true,

  // —— 翻译行为 ——
  targetLang: '简体中文',
  sourceLang: '自动识别',
  displayMode: 'bilingual', // bilingual=双语对照 | replace=直接替换
  autoBubble: true,         // 划词后自动出现「译」气泡
  glossary: '',             // 每行一条：原文=译文
  extraPrompt: '',          // 追加到 system prompt 的自定义要求

  // —— 整页翻译 ——
  chunkSize: 1200,          // 每次请求合并的最大字符数
  concurrency: 3,           // 并发请求数

  // —— 缓存 ——
  cacheEnabled: true,
  maxCacheEntries: 2000,
};

/** 读取设置（缺失字段用默认值补齐） */
export async function getSettings() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  const saved = stored?.[SETTINGS_KEY] || {};
  return { ...DEFAULT_SETTINGS, ...saved };
}

/** 局部更新设置，返回合并后的完整设置 */
export async function saveSettings(patch) {
  const current = await getSettings();
  const next = { ...current, ...patch };
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

/**
 * 是否已具备可用的配置。
 * 本地推理服务（localhost / 127.0.0.1 / 局域网）通常不需要 API Key，因此只在
 * 远程地址上强制要求 key。
 */
export function isConfigured(settings) {
  if (!settings?.apiBaseUrl || !settings?.model) return false;
  let host = '';
  try {
    host = new URL(settings.apiBaseUrl).hostname;
  } catch {
    return false;
  }
  const isLocal = /^(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(host);
  return Boolean(settings.apiKey) || isLocal;
}
