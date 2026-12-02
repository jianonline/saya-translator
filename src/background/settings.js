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

  // 只有「从来没有存过 settings」才写回默认值；老结构只在内存里迁移，
  // 等用户在设置页保存时自然落盘。这样不会把用户刚删空的配置又填回去。
  if (!stored?.[SETTINGS_KEY]) {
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
