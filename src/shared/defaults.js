/**
 * 唯一的默认设置来源。
 * background / popup / options 都从这里取，避免三份默认值各自漂移
 * （以前 popup 和 options 各复制了一份，加字段时很容易漏掉）。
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
