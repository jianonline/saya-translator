/**
 * Popup：当前标签页的快捷操作 + 常用设置。
 * 设置直接读写 chrome.storage.local，内容脚本会通过 onChanged 立刻感知。
 */

const DEFAULT_SETTINGS = {
  apiBaseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-chat',
  targetLang: '简体中文',
  displayMode: 'bilingual',
  autoBubble: true,
  cacheEnabled: true,
};

const $ = (id) => document.getElementById(id);

let activeTab = null;

async function loadSettings() {
  const { settings } = await chrome.storage.local.get('settings');
  return { ...DEFAULT_SETTINGS, ...(settings || {}) };
}

async function patchSettings(patch) {
  const current = await loadSettings();
  await chrome.storage.local.set({ settings: { ...current, ...patch } });
}

function renderStatus(settings) {
  const el = $('status');
  const hasKey = Boolean(settings.apiKey);
  const isLocal = /localhost|127\.0\.0\.1|192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\./.test(settings.apiBaseUrl || '');

  if (!settings.apiBaseUrl || !settings.model) {
    el.className = 'status warn';
    el.textContent = '还没配置接口，点右上角 ⚙ 去设置';
    return;
  }
  if (!hasKey && !isLocal) {
    el.className = 'status warn';
    el.textContent = '缺少 API Key，点 ⚙ 补上（本地模型可忽略）';
    return;
  }
  el.className = 'status';
  el.textContent = `模型 ${settings.model} → ${settings.targetLang}`;
}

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

async function init() {
  const settings = await loadSettings();
  renderStatus(settings);

  $('autoBubble').checked = settings.autoBubble !== false;
  $('displayMode').value = settings.displayMode === 'replace' ? 'replace' : 'bilingual';

  const langSelect = $('targetLang');
  if (![...langSelect.options].some((o) => o.value === settings.targetLang)) {
    const opt = document.createElement('option');
    opt.textContent = settings.targetLang;
    langSelect.appendChild(opt);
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

  $('translatePage').addEventListener('click', async () => {
    const btn = $('translatePage');
    btn.disabled = true;
    try {
      await sendToTab('translate-page');
      window.close();
    } catch (err) {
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

  $('autoBubble').addEventListener('change', (e) => {
    patchSettings({ autoBubble: e.target.checked });
  });

  $('displayMode').addEventListener('change', (e) => {
    patchSettings({ displayMode: e.target.value });
  });

  $('targetLang').addEventListener('change', (e) => {
    patchSettings({ targetLang: e.target.value });
    renderStatus({ ...settings, targetLang: e.target.value });
  });

  $('openOptions').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
    window.close();
  });

  $('clearCache').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'cache:clear' });
    flash($('clearCache'), '已清空');
  });
}

document.addEventListener('DOMContentLoaded', init);
