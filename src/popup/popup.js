/**
 * Popup：当前标签页的快捷操作 + 常用设置。
 * 模型切换和设置一样写进 chrome.storage.local 的 settings，
 * 内容脚本 / 后台通过 storage 变化立刻感知，不需要额外消息。
 */

import {
  migrateSettings,
  resolveApiConfig,
  isConfigReady,
  describeActiveModel,
} from '../shared/model-config.js';

const $ = (id) => document.getElementById(id);

let settings = null;
let activeTab = null;
let toastTimer = null;

/* ------------------------------------------------------------------ */
/* 存取                                                                */
/* ------------------------------------------------------------------ */

async function loadSettings() {
  const stored = await chrome.storage.local.get('settings');
  return migrateSettings(stored?.settings || {});
}

async function patchSettings(patch) {
  // 写前重读：弹窗开着的时候用户可能刚在设置页改了模型，用旧快照整体覆盖会把改动抹掉
  const current = await loadSettings();
  const next = { ...current, ...patch };
  if (next.models.length && !next.models.some((m) => m.id === next.activeModelId)) {
    next.activeModelId = next.models[0].id;
  }
  settings = next;
  await chrome.storage.local.set({ settings });
}

/** 不想等结果的地方用它，失败也不弹未处理的 rejection */
function save(patch) {
  patchSettings(patch).catch((err) => console.warn('[popup] 保存设置失败', err));
}

/* ------------------------------------------------------------------ */
/* 渲染                                                                */
/* ------------------------------------------------------------------ */

function renderModelSelect() {
  const select = $('modelSelect');
  select.textContent = '';

  if (!settings.models.length) {
    const opt = document.createElement('option');
    opt.value = '';
    opt.textContent = '（还没有配置模型）';
    select.append(opt);
    select.disabled = true;
    return;
  }

  select.disabled = false;
  for (const model of settings.models) {
    const provider = settings.providers.find((p) => p.id === model.providerId);
    const opt = document.createElement('option');
    opt.value = model.id;
    opt.textContent = `${model.label || model.model || '未命名模型'} · ${provider?.label || '未知供应商'}`;
    select.append(opt);
  }

  const config = resolveApiConfig(settings);
  select.value = config?.modelId || settings.models[0].id;
}

function renderStatus() {
  const node = $('status');
  const config = resolveApiConfig(settings);

  if (!config) {
    node.className = 'status warn';
    node.textContent = '还没配置模型，点右上角 ⚙ 去设置';
    return;
  }
  if (!isConfigReady(config)) {
    node.className = 'status warn';
    node.textContent = '缺少 API Key，点 ⚙ 补上（本地地址可忽略）';
    return;
  }

  node.className = 'status';
  node.textContent = `已就绪 · 目标语言 ${settings.targetLang}`;
}

function renderImageHint() {
  const config = resolveApiConfig(settings);
  $('imageHint').textContent = config && !config.vision ? '当前模型未勾选视觉' : '';
}

function showToast(text) {
  const node = $('toast');
  node.textContent = text;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 1600);
}

/* ------------------------------------------------------------------ */
/* 页面动作                                                            */
/* ------------------------------------------------------------------ */

async function sendToTab(type) {
  if (!activeTab?.id) throw new Error('找不到当前标签页');
  return chrome.tabs.sendMessage(activeTab.id, { type }, { frameId: 0 });
}

function flash(button, text) {
  const original = button.textContent;
  button.textContent = text;
  setTimeout(() => {
    button.textContent = original;
  }, 1200);
}

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

async function init() {
  settings = await loadSettings();

  renderModelSelect();
  renderStatus();
  renderImageHint();

  $('autoBubble').checked = settings.autoBubble !== false;
  $('displayMode').value = settings.displayMode === 'replace' ? 'replace' : 'bilingual';
  $('imageTranslate').checked = settings.imageTranslate === true;
  $('cacheEnabled').checked = settings.cacheEnabled !== false;

  const langSelect = $('targetLang');
  if (![...langSelect.options].some((o) => o.value === settings.targetLang)) {
    const opt = document.createElement('option');
    opt.textContent = settings.targetLang;
    langSelect.append(opt);
  }
  langSelect.value = settings.targetLang;

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  activeTab = tab;
  if (tab?.url) {
    try {
      $('host').textContent = new URL(tab.url).hostname;
    } catch {
      $('host').textContent = tab.url.slice(0, 40);
    }
  }

  // —— 模型快速切换 ——
  $('modelSelect').addEventListener('change', async (event) => {
    const model = settings.models.find((m) => m.id === event.target.value);
    if (!model) return;
    await patchSettings({ activeModelId: model.id });
    renderStatus();
    renderImageHint();
    showToast(`已切换到 ${describeActiveModel(settings)}`);
  });

  $('translatePage').addEventListener('click', async () => {
    const btn = $('translatePage');
    btn.disabled = true;
    try {
      await sendToTab('translate-page');
      window.close();
    } catch {
      btn.disabled = false;
      flash(btn, '此页面不支持');
    }
  });

  $('restorePage').addEventListener('click', async () => {
    try {
      await sendToTab('restore-page');
      flash($('restorePage'), '已还原');
      setTimeout(() => window.close(), 500);
    } catch {
      flash($('restorePage'), '此页面不支持');
    }
  });

  $('autoBubble').addEventListener('change', (event) => {
    save({ autoBubble: event.target.checked });
  });

  $('displayMode').addEventListener('change', (event) => {
    save({ displayMode: event.target.value });
  });

  $('targetLang').addEventListener('change', (event) => {
    save({ targetLang: event.target.value });
    renderStatus();
  });

  $('imageTranslate').addEventListener('change', (event) => {
    save({ imageTranslate: event.target.checked });
  });

  $('cacheEnabled').addEventListener('change', (event) => {
    save({ cacheEnabled: event.target.checked });
  });

  $('openOptions').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });

  $('clearCache').addEventListener('click', async () => {
    try {
      await chrome.runtime.sendMessage({ type: 'cache:clear' });
      flash($('clearCache'), '已清空');
    } catch {
      flash($('clearCache'), '清空失败');
    }
  });
}

document.addEventListener('DOMContentLoaded', init);
