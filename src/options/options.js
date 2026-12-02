/**
 * 设置页：表单 <-> chrome.storage.local。
 * 每次修改自动保存（防抖 300ms），也可以点「保存设置」手动触发。
 */

const DEFAULT_SETTINGS = {
  apiBaseUrl: 'https://api.deepseek.com/v1',
  apiKey: '',
  model: 'deepseek-chat',
  temperature: 0.2,
  timeoutMs: 60000,
  targetLang: '简体中文',
  sourceLang: '自动识别',
  displayMode: 'bilingual',
  autoBubble: true,
  glossary: '',
  extraPrompt: '',
  chunkSize: 1200,
  concurrency: 3,
  cacheEnabled: true,
  maxCacheEntries: 2000,
};

const PRESETS = {
  deepseek: { apiBaseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat' },
  openai: { apiBaseUrl: 'https://api.openai.com/v1', model: 'gpt-4o-mini' },
  siliconflow: { apiBaseUrl: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen2.5-7B-Instruct' },
  local: { apiBaseUrl: 'http://127.0.0.1:8092/v1', model: 'local-model' },
  ollama: { apiBaseUrl: 'http://127.0.0.1:11434/v1', model: 'qwen2.5:7b' },
};

const $ = (id) => document.getElementById(id);

const TEXT_FIELDS = ['apiBaseUrl', 'apiKey', 'model', 'temperature', 'timeoutMs', 'glossary', 'extraPrompt', 'chunkSize', 'concurrency'];
const SELECT_FIELDS = ['sourceLang', 'targetLang', 'displayMode'];
const CHECK_FIELDS = ['autoBubble', 'cacheEnabled'];

let saveTimer = null;

function collect() {
  const settings = {};
  for (const id of TEXT_FIELDS) {
    const el = $(id);
    settings[id] = el.type === 'number' ? Number(el.value) : el.value.trim();
  }
  for (const id of SELECT_FIELDS) settings[id] = $(id).value;
  for (const id of CHECK_FIELDS) settings[id] = $(id).checked;
  return settings;
}

function fill(settings) {
  for (const id of TEXT_FIELDS) {
    const el = $(id);
    if (el) el.value = settings[id] ?? DEFAULT_SETTINGS[id] ?? '';
  }
  for (const id of SELECT_FIELDS) {
    const el = $(id);
    if (![...el.options].some((o) => o.value === settings[id])) {
      const opt = document.createElement('option');
      opt.value = settings[id];
      opt.textContent = settings[id];
      el.appendChild(opt);
    }
    el.value = settings[id];
  }
  for (const id of CHECK_FIELDS) $(id).checked = settings[id] !== false;
}

async function loadAll() {
  const { settings } = await chrome.storage.local.get('settings');
  const merged = { ...DEFAULT_SETTINGS, ...(settings || {}) };
  fill(merged);
  refreshCacheInfo();
}

async function save({ silent = true } = {}) {
  const current = (await chrome.storage.local.get('settings')).settings || DEFAULT_SETTINGS;
  const next = { ...DEFAULT_SETTINGS, ...current, ...collect() };
  await chrome.storage.local.set({ settings: next });
  if (!silent) {
    const tip = $('savedTip');
    tip.textContent = '已保存';
    tip.classList.add('show');
    setTimeout(() => tip.classList.remove('show'), 1600);
  }
}

function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => save({ silent: true }), 300);
}

async function refreshCacheInfo() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'cache:size' });
    $('cacheInfo').textContent = res?.ok ? `当前 ${res.size} 条` : '';
  } catch {
    $('cacheInfo').textContent = '';
  }
}

async function testConnection() {
  const btn = $('testBtn');
  const out = $('testResult');
  btn.disabled = true;
  out.className = 'result';
  out.textContent = '正在请求模型…';

  try {
    const settings = { ...DEFAULT_SETTINGS, ...collect(), stream: false };
    const res = await chrome.runtime.sendMessage({ type: 'options:test', settings });
    if (res?.ok) {
      out.className = 'result ok';
      out.textContent = `连接正常 · ${res.ms}ms\n示例译文：${res.sample || '(空)'}`;
    } else {
      out.className = 'result err';
      out.textContent = `失败：${res?.error || '未知错误'}`;
    }
  } catch (err) {
    out.className = 'result err';
    out.textContent = '失败：' + (err?.message || err);
  } finally {
    btn.disabled = false;
  }
}

function bind() {
  for (const id of [...TEXT_FIELDS, ...SELECT_FIELDS, ...CHECK_FIELDS]) {
    const el = $(id);
    if (!el) continue;
    el.addEventListener(el.type === 'checkbox' ? 'change' : 'input', scheduleSave);
    if (el.tagName === 'SELECT' || el.type === 'checkbox') el.addEventListener('change', scheduleSave);
  }

  document.querySelectorAll('[data-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = PRESETS[btn.dataset.preset];
      if (!preset) return;
      $('apiBaseUrl').value = preset.apiBaseUrl;
      $('model').value = preset.model;
      scheduleSave();
      $('testResult').className = 'result';
      $('testResult').textContent = '已填入预设，记得补 API Key 后点「测试连接」。';
    });
  });

  $('toggleKey').addEventListener('click', () => {
    const input = $('apiKey');
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    $('toggleKey').textContent = showing ? '显示' : '隐藏';
  });

  $('testBtn').addEventListener('click', testConnection);

  $('clearCache').addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'cache:clear' });
    $('cacheResult').className = 'result ok';
    $('cacheResult').textContent = '缓存已清空';
    refreshCacheInfo();
  });

  $('saveBtn').addEventListener('click', () => save({ silent: false }));

  window.addEventListener('beforeunload', () => {
    // 关页面前尽量落盘（同步写不保证，但比丢掉好）
    save({ silent: true });
  });
}

document.addEventListener('DOMContentLoaded', async () => {
  await loadAll();
  bind();
});
