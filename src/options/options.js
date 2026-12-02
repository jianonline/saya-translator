/**
 * 设置页：供应商 / 模型列表 + 常规设置。
 *
 * 数据只在 chrome.storage.local 的 settings 键下；读取时统一过一遍
 * migrateSettings（老的平铺 apiBaseUrl/model 会迁移成 providers + models），
 * 所以这里的默认值和结构永远来自 shared，不在页面里另写一份。
 */

import {
  migrateSettings,
  resolveApiConfig,
  isConfigReady,
  upsertProvider,
  upsertModel,
  removeProvider,
  removeModel,
  countModelsOf,
  describeActiveModel,
  newId,
} from '../shared/model-config.js';

const $ = (id) => document.getElementById(id);

/** 供应商预设：只用来快速填地址，不是默认值 */
const PROVIDER_PRESETS = {
  deepseek: { label: 'DeepSeek', apiBaseUrl: 'https://api.deepseek.com/v1' },
  openai: { label: 'OpenAI', apiBaseUrl: 'https://api.openai.com/v1' },
  siliconflow: { label: '硅基流动', apiBaseUrl: 'https://api.siliconflow.cn/v1' },
  local: { label: '本地 (8092)', apiBaseUrl: 'http://127.0.0.1:8092/v1' },
  ollama: { label: 'Ollama', apiBaseUrl: 'http://127.0.0.1:11434/v1' },
};

const SIMPLE_TEXT_IDS = ['glossary', 'extraPrompt'];
const SIMPLE_NUMBER_IDS = ['temperature', 'timeoutMs', 'chunkSize', 'concurrency', 'imageMaxPerPage', 'imageMinSide'];
const SIMPLE_SELECT_IDS = ['sourceLang', 'targetLang', 'displayMode'];
const SIMPLE_CHECK_IDS = ['autoBubble', 'cacheEnabled', 'imageTranslate'];

/** 整个设置对象（已迁移）；页面里所有渲染都从它读 */
let settings = null;

let editingProviderId = null; // null = 正在新增
let editingModelId = null;

let saveTimer = null;

/* ------------------------------------------------------------------ */
/* 存取                                                                */
/* ------------------------------------------------------------------ */

async function loadSettings() {
  const stored = await chrome.storage.local.get('settings');
  return migrateSettings(stored?.settings || {});
}

/** 合并补丁、落盘、顺手修正当前模型指向 */
async function persist(patch) {
  const next = { ...settings, ...patch };
  if (next.models.length && !next.models.some((m) => m.id === next.activeModelId)) {
    next.activeModelId = next.models[0].id;
  }
  settings = next;
  await chrome.storage.local.set({ settings });
}

/* ------------------------------------------------------------------ */
/* 小工具                                                              */
/* ------------------------------------------------------------------ */

/** sk-••••abcd */
function maskKey(key) {
  const text = String(key || '');
  if (!text) return '未填密钥';
  if (text.length <= 8) return '••••';
  return `${text.slice(0, 3)}••••${text.slice(-4)}`;
}

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function actionButton(text, act, id, extraClass) {
  const btn = el('button', `mini${extraClass ? ` ${extraClass}` : ''}`, text);
  btn.type = 'button';
  btn.dataset.act = act;
  btn.dataset.id = id;
  return btn;
}

function emptyNote(text) {
  return el('div', 'empty', text);
}

/** 读数字输入：空值 / 非数字 / 超范围都落回 fallback 或边界值 */
function readNumber(id, fallback) {
  const input = $(id);
  if (!input) return fallback; // 输入框被改没了也不能让自动保存整条挂掉
  const raw = input.value.trim();
  if (raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) return fallback;
  const min = input.min !== '' ? Number(input.min) : -Infinity;
  const max = input.max !== '' ? Number(input.max) : Infinity;
  return Math.min(max, Math.max(min, value));
}

/* ------------------------------------------------------------------ */
/* 渲染：当前模型                                                      */
/* ------------------------------------------------------------------ */

function renderActive() {
  $('activeSummary').textContent = describeActiveModel(settings);

  const config = resolveApiConfig(settings);
  const detail = $('activeDetail');
  if (!config) {
    detail.textContent = '还没有可用的模型，先在下面配一个供应商和模型';
    detail.classList.add('warn-text');
  } else {
    const ready = isConfigReady(config);
    detail.textContent = `${config.apiBaseUrl} · ${config.model}${ready ? '' : ' · 缺少 API Key（本地地址可忽略）'}`;
    detail.classList.toggle('warn-text', !ready);
  }

  // 图片翻译区域：当前模型没有视觉能力时给一条黄条
  $('visionWarn').classList.toggle('hidden', Boolean(config?.vision));
}

/* ------------------------------------------------------------------ */
/* 渲染：供应商                                                        */
/* ------------------------------------------------------------------ */

function renderProviders() {
  const list = $('providerList');
  list.textContent = '';

  if (!settings.providers.length) {
    list.append(emptyNote('还没有供应商，点下面「新增供应商」。'));
    return;
  }

  for (const provider of settings.providers) {
    const row = el('div', 'profile-row');

    const main = el('div', 'profile-main');

    const title = el('div', 'profile-title', provider.label || '未命名供应商');
    const modelCount = countModelsOf(settings, provider.id);
    if (modelCount > 0) title.append(el('span', 'profile-badge', `${modelCount} 个模型`));

    const meta = el('div', 'profile-meta');
    meta.append(el('span', '', provider.apiBaseUrl || '未填地址'));
    meta.append(el('span', 'masked', maskKey(provider.apiKey)));

    main.append(title, meta);

    const actions = el('div', 'profile-actions');
    actions.append(
      actionButton('编辑', 'edit-provider', provider.id),
      actionButton('删除', 'remove-provider', provider.id, 'danger'),
    );

    row.append(main, actions);
    list.append(row);
  }
}

/* ------------------------------------------------------------------ */
/* 渲染：模型                                                          */
/* ------------------------------------------------------------------ */

function renderModels() {
  const list = $('modelList');
  list.textContent = '';

  if (!settings.models.length) {
    list.append(emptyNote('还没有模型，点下面「新增模型」。'));
    return;
  }

  const config = resolveApiConfig(settings);
  const activeId = config?.modelId || settings.activeModelId;

  for (const model of settings.models) {
    const isActive = model.id === activeId;
    const row = el('div', `profile-row${isActive ? ' current' : ''}`);

    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.className = 'radio';
    radio.name = 'activeModelId';
    radio.value = model.id;
    radio.checked = isActive;
    radio.title = '设为当前模型';

    const main = el('div', 'profile-main');

    const title = el('div', 'profile-title', model.label || model.model || '未命名模型');
    if (model.vision) title.append(el('span', 'profile-badge on', '视觉'));
    if (isActive) title.append(el('span', 'profile-badge', '当前'));

    const provider = settings.providers.find((p) => p.id === model.providerId);
    const meta = el('div', 'profile-meta');
    meta.append(el('span', '', provider ? provider.label || '未命名供应商' : '供应商已删除'));
    meta.append(el('span', '', model.model || '未填模型名'));

    main.append(title, meta);

    const actions = el('div', 'profile-actions');
    actions.append(
      actionButton('编辑', 'edit-model', model.id),
      actionButton('删除', 'remove-model', model.id, 'danger'),
    );

    row.append(radio, main, actions);
    list.append(row);
  }
}

/* ------------------------------------------------------------------ */
/* 供应商表单                                                          */
/* ------------------------------------------------------------------ */

function openProviderForm(provider) {
  editingProviderId = provider?.id || null;
  $('providerFormTitle').textContent = provider ? '编辑供应商' : '新增供应商';
  $('providerLabel').value = provider?.label || '';
  $('providerBaseUrl').value = provider?.apiBaseUrl || '';
  $('providerApiKey').value = provider?.apiKey || '';
  $('providerApiKey').type = 'password';
  $('toggleProviderKey').textContent = '显示';
  clearFormMsg('providerFormMsg');
  $('providerForm').classList.remove('hidden');
  $('providerLabel').focus();
}

function closeProviderForm() {
  editingProviderId = null;
  $('providerForm').classList.add('hidden');
  clearFormMsg('providerFormMsg');
}

function clearFormMsg(id) {
  const node = $(id);
  if (node) node.textContent = '';
}

async function saveProvider() {
  const label = $('providerLabel').value.trim();
  const apiBaseUrl = $('providerBaseUrl').value.trim();
  const apiKey = $('providerApiKey').value.trim();

  if (!label) return setFormMsg('providerFormMsg', '给供应商起个名字');
  if (!apiBaseUrl) return setFormMsg('providerFormMsg', '填一下接口地址');

  const providers = upsertProvider(settings.providers, {
    id: editingProviderId || newId('p'),
    label,
    apiBaseUrl,
    apiKey,
  });

  await persist({ providers });
  closeProviderForm();
  renderProviders();
  renderModels();
  renderActive();
  flashSaved();
}

async function removeProviderById(providerId) {
  const provider = settings.providers.find((p) => p.id === providerId);
  if (!provider) return;

  // 至少留一个：空 providers 会被 migrateSettings 当成「没配置」而恢复内置项
  if (settings.providers.length <= 1) {
    $('providerNote').textContent = '至少保留一个供应商，先新增一个再删这个';
    return;
  }
  $('providerNote').textContent = '';

  const modelCount = countModelsOf(settings, providerId);
  const message = modelCount > 0
    ? `删除「${provider.label || '未命名供应商'}」时，它下面的 ${modelCount} 个模型会一起删除，确定吗？`
    : `确定删除供应商「${provider.label || '未命名供应商'}」吗？`;
  if (!window.confirm(message)) return;

  await persist(removeProvider(settings, providerId));
  if (editingProviderId === providerId) closeProviderForm();
  renderProviders();
  renderModels();
  renderActive();
}

function setFormMsg(id, text) {
  $(id).textContent = text;
}

/* ------------------------------------------------------------------ */
/* 模型表单                                                            */
/* ------------------------------------------------------------------ */

function fillProviderSelect(selectedId) {
  const select = $('modelProviderId');
  select.textContent = '';

  if (!settings.providers.length) {
    const opt = el('option', '', '（先新增供应商）');
    opt.value = '';
    select.append(opt);
    select.disabled = true;
    return;
  }

  select.disabled = false;
  for (const provider of settings.providers) {
    const opt = el('option', '', provider.label || provider.apiBaseUrl || provider.id);
    opt.value = provider.id;
    select.append(opt);
  }
  select.value = selectedId && settings.providers.some((p) => p.id === selectedId)
    ? selectedId
    : settings.providers[0].id;
}

function openModelForm(model) {
  editingModelId = model?.id || null;
  $('modelFormTitle').textContent = model ? '编辑模型' : '新增模型';
  $('modelLabel').value = model?.label || '';
  $('modelModel').value = model?.model || '';
  $('modelVision').checked = model?.vision === true;
  clearFormMsg('modelFormMsg');
  fillProviderSelect(model?.providerId);
  $('modelForm').classList.remove('hidden');
  $('modelLabel').focus();
}

function closeModelForm() {
  editingModelId = null;
  $('modelForm').classList.add('hidden');
  clearFormMsg('modelFormMsg');
}

async function saveModel() {
  const providerId = $('modelProviderId').value;
  const modelName = $('modelModel').value.trim();
  const label = $('modelLabel').value.trim() || modelName;

  if (!providerId) return setFormMsg('modelFormMsg', '先新增一个供应商');
  if (!modelName) return setFormMsg('modelFormMsg', '填一下模型名');

  const id = editingModelId || newId('m');
  const models = upsertModel(settings.models, {
    id,
    label,
    providerId,
    model: modelName,
    vision: $('modelVision').checked,
  });

  // 第一个模型自动选中，免得保存完还是「未配置模型」
  const patch = { models };
  if (!settings.models.length) patch.activeModelId = id;

  await persist(patch);
  closeModelForm();
  renderProviders();
  renderModels();
  renderActive();
  flashSaved();
}

async function removeModelById(modelId) {
  const model = settings.models.find((m) => m.id === modelId);
  if (!model) return;

  if (settings.models.length <= 1) {
    $('modelNote').textContent = '至少保留一个模型，先新增一个再删这个';
    return;
  }
  $('modelNote').textContent = '';

  if (!window.confirm(`确定删除模型「${model.label || model.model || '未命名模型'}」吗？`)) return;

  await persist(removeModel(settings, modelId));
  if (editingModelId === modelId) closeModelForm();
  renderProviders();
  renderModels();
  renderActive();
}

/* ------------------------------------------------------------------ */
/* 普通设置项                                                          */
/* ------------------------------------------------------------------ */

function fillSimpleFields() {
  for (const id of SIMPLE_TEXT_IDS) {
    const node = $(id);
    if (node) node.value = settings[id] ?? '';
  }
  for (const id of SIMPLE_NUMBER_IDS) {
    const node = $(id);
    if (node) node.value = settings[id] ?? '';
  }
  for (const id of SIMPLE_SELECT_IDS) {
    const node = $(id);
    if (![...node.options].some((o) => o.value === settings[id])) {
      const opt = el('option', '', String(settings[id] ?? ''));
      opt.value = String(settings[id] ?? '');
      node.append(opt);
    }
    node.value = settings[id];
  }
  for (const id of SIMPLE_CHECK_IDS) {
    const node = $(id);
    if (!node) continue;
    // autoBubble / cacheEnabled 默认开，imageTranslate 默认关
    node.checked = id === 'imageTranslate' ? settings[id] === true : settings[id] !== false;
  }
}

function collectSimpleFields() {
  const patch = {};
  for (const id of SIMPLE_TEXT_IDS) {
    const node = $(id);
    if (node) patch[id] = node.value;
  }
  for (const id of SIMPLE_NUMBER_IDS) {
    patch[id] = readNumber(id, settings[id]);
  }
  for (const id of SIMPLE_SELECT_IDS) {
    const node = $(id);
    if (node) patch[id] = node.value;
  }
  for (const id of SIMPLE_CHECK_IDS) {
    const node = $(id);
    if (node) patch[id] = node.checked;
  }
  return patch;
}

function queueSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = null;
    persist(collectSimpleFields());
  }, 300);
}

async function flushSave() {
  clearTimeout(saveTimer);
  saveTimer = null;
  await persist(collectSimpleFields());
}

function flashSaved() {
  const tip = $('savedTip');
  tip.textContent = '已保存';
  tip.classList.add('show');
  setTimeout(() => tip.classList.remove('show'), 1600);
}

/** 只关心供应商 / 模型 / 当前项是否变了，避免自己存普通字段时也重绘列表 */
function profileSignature(value) {
  return JSON.stringify([value.activeModelId, value.providers, value.models]);
}

async function refreshCacheInfo() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'cache:size' });
    $('cacheInfo').textContent = res?.ok ? `当前 ${res.size} 条` : '';
  } catch {
    $('cacheInfo').textContent = '';
  }
}

/* ------------------------------------------------------------------ */
/* 测试连接                                                            */
/* ------------------------------------------------------------------ */

async function testConnection() {
  const btn = $('testBtn');
  const out = $('testResult');

  btn.disabled = true;
  out.className = 'result';
  out.textContent = '正在请求当前模型…';

  try {
    // 先落盘，后台是从 storage 里解析当前模型的
    await flushSave();

    let res = await chrome.runtime.sendMessage({ type: 'test-connection' });
    if (!res) {
      // 后台还没升级到 test-connection 时的兜底（旧接口收整份 settings）
      res = await chrome.runtime.sendMessage({ type: 'options:test', settings });
    }

    if (res?.ok) {
      const sample = res.sample ?? res.reply ?? res.text ?? '';
      out.className = 'result ok';
      out.textContent = `连接正常${res.ms ? ` · ${res.ms}ms` : ''}${sample ? `\n示例译文：${sample}` : ''}`;
    } else {
      out.className = 'result err';
      out.textContent = `失败：${res?.error || res?.message || '后台没有返回结果'}`;
    }
  } catch (err) {
    out.className = 'result err';
    out.textContent = '失败：' + (err?.message || err);
  } finally {
    btn.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* 事件绑定                                                            */
/* ------------------------------------------------------------------ */

function bind() {
  // —— 普通设置项 ——
  for (const id of [...SIMPLE_TEXT_IDS, ...SIMPLE_NUMBER_IDS]) {
    const node = $(id);
    if (node) node.addEventListener('input', queueSave);
  }
  for (const id of [...SIMPLE_SELECT_IDS, ...SIMPLE_CHECK_IDS]) {
    const node = $(id);
    if (node) node.addEventListener('change', queueSave);
  }

  // —— 供应商列表：事件委托 ——
  $('providerList').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-act]');
    if (!btn) return;
    const provider = settings.providers.find((p) => p.id === btn.dataset.id);
    if (!provider) return;
    if (btn.dataset.act === 'edit-provider') openProviderForm(provider);
    else if (btn.dataset.act === 'remove-provider') removeProviderById(provider.id);
  });

  $('addProvider').addEventListener('click', () => openProviderForm(null));
  $('providerSave').addEventListener('click', saveProvider);
  $('providerCancel').addEventListener('click', closeProviderForm);

  document.querySelectorAll('[data-provider-preset]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const preset = PROVIDER_PRESETS[btn.dataset.providerPreset];
      if (!preset) return;
      $('providerLabel').value = preset.label;
      $('providerBaseUrl').value = preset.apiBaseUrl;
    });
  });

  $('toggleProviderKey').addEventListener('click', () => {
    const input = $('providerApiKey');
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    $('toggleProviderKey').textContent = showing ? '显示' : '隐藏';
  });

  // —— 模型列表 ——
  $('modelList').addEventListener('click', (event) => {
    const btn = event.target.closest('[data-act]');
    if (!btn) return;
    const model = settings.models.find((m) => m.id === btn.dataset.id);
    if (!model) return;
    if (btn.dataset.act === 'edit-model') openModelForm(model);
    else if (btn.dataset.act === 'remove-model') removeModelById(model.id);
  });

  $('modelList').addEventListener('change', async (event) => {
    const radio = event.target;
    if (!radio.matches?.('input[name="activeModelId"]')) return;
    await persist({ activeModelId: radio.value });
    renderModels();
    renderActive();
    flashSaved();
  });

  $('addModel').addEventListener('click', () => openModelForm(null));
  $('modelSave').addEventListener('click', saveModel);
  $('modelCancel').addEventListener('click', closeModelForm);

  $('testBtn').addEventListener('click', testConnection);

  $('clearCache').addEventListener('click', async () => {
    try {
      await chrome.runtime.sendMessage({ type: 'cache:clear' });
      $('cacheResult').className = 'result ok';
      $('cacheResult').textContent = '缓存已清空';
    } catch {
      $('cacheResult').className = 'result err';
      $('cacheResult').textContent = '清空失败，后台没响应';
    }
    refreshCacheInfo();
  });

  $('saveBtn').addEventListener('click', async () => {
    await flushSave();
    flashSaved();
  });

  window.addEventListener('beforeunload', () => {
    if (saveTimer) {
      clearTimeout(saveTimer);
      saveTimer = null;
      chrome.storage.local.set({ settings: { ...settings, ...collectSimpleFields() } });
    }
  });

  // 别的页面（popup / 另一个设置页）改了模型配置时跟着刷新，
  // 只比签名，避免自己存普通字段时也重绘列表打断输入。
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== 'local' || !changes.settings) return;
    const next = migrateSettings(changes.settings.newValue || {});
    const changed = profileSignature(next) !== profileSignature(settings);
    settings = next;
    if (!changed) return;

    if (editingProviderId && !settings.providers.some((p) => p.id === editingProviderId)) closeProviderForm();
    if (editingModelId && !settings.models.some((m) => m.id === editingModelId)) closeModelForm();
    renderProviders();
    renderModels();
    renderActive();
  });
}

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

async function init() {
  settings = await loadSettings();
  fillSimpleFields();
  renderProviders();
  renderModels();
  renderActive();
  bind();
  refreshCacheInfo();
}

document.addEventListener('DOMContentLoaded', init);
