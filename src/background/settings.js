/**
 * 设置项的读写。
 * 所有设置统一存在 chrome.storage.local 的 settings 键下。
 * 结构迁移（老的平铺 apiBaseUrl/model → providers + models）在
 * src/shared/model-config.js 里做，这里只负责存取。
 */

import { DEFAULT_SETTINGS, SETTINGS_KEY } from '../shared/defaults.js';
import { migrateSettings, resolveApiConfig, isConfigReady } from '../shared/model-config.js';

export { DEFAULT_SETTINGS, SETTINGS_KEY, resolveApiConfig };

/** 读取设置（缺失字段用默认值补齐，并迁移老结构） */
export async function getSettings() {
  const stored = await chrome.storage.local.get(SETTINGS_KEY);
  const raw = stored?.[SETTINGS_KEY] || {};
  const settings = migrateSettings(raw);

  // 老结构只在内存里迁移的话，用户下次打开设置页又会看到迁移前的样子，
  // 这里顺手写回一次（没有变化时不写，避免无谓的 storage 事件）。
  if (!Array.isArray(raw.providers) || !raw.providers.length) {
    try {
      await chrome.storage.local.set({ [SETTINGS_KEY]: settings });
    } catch {
      /* 写失败不影响本次读取 */
    }
  }
  return settings;
}

/** 局部更新设置，返回合并后的完整设置 */
export async function saveSettings(patch) {
  const current = await getSettings();
  const next = { ...current, ...patch };
  await chrome.storage.local.set({ [SETTINGS_KEY]: next });
  return next;
}

/** 当前选中模型是否可用（远程地址必须有 key，本地地址放行） */
export function isConfigured(settings) {
  return isConfigReady(resolveApiConfig(settings));
}
