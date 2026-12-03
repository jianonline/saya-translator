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
import { normalizeRules } from '../shared/rules.js';
import { t, localizeDom } from '../shared/i18n.js';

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
const SIMPLE_CHECK_IDS = ['autoBubble', 'dynamicTranslate', 'cacheEnabled', 'imageTranslate'];

/** 整个设置对象（已迁移）；页面里所有渲染都从它读 */
let settings = null;

let editingProviderId = null; // null = 正在新增
let editingModelId = null;

let saveTimer = null;
let rulesTimer = null;

/* ------------------------------------------------------------------ */
/* 存取                                                                */
/* ------------------------------------------------------------------ */

async function loadSettings() {
  const stored = await chrome.storage.local.get('settings');
  return migrateSettings(stored?.settings || {});
}

/** 合并补丁、落盘、顺手修正当前模型指向（写前重读，避免盖掉 popup 的并发修改） */
async function persist(patch) {
  const current = await loadSettings();
  const next = { ...current, ...patch };
  // 规则表单在页面上时，整份落盘也带最新规则，免得别的字段先存一次把刚存的规则盖回旧值
  if ($('section-rules')) next.rules = collectRules();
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
  if (!text) return t('oNoKey');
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
  const config = resolveApiConfig(settings);
  $('activeSummary').textContent = config ? describeActiveModel(settings) : t('oNoModel');

  const detail = $('activeDetail');
  if (!config) {
    detail.textContent = t('oNoModelDetail');
    detail.classList.add('warn-text');
  } else {
    const ready = isConfigReady(config);
    detail.textContent = `${config.apiBaseUrl} · ${config.model}${ready ? '' : ` · ${t('oMissingKey')}`}`;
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
    list.append(emptyNote(t('oNoProviders')));
    return;
  }

  for (const provider of settings.providers) {
    const row = el('div', 'profile-row');

    const main = el('div', 'profile-main');

    const title = el('div', 'profile-title', provider.label || t('oUnnamedProvider'));
    const modelCount = countModelsOf(settings, provider.id);
    if (modelCount > 0) title.append(el('span', 'profile-badge', t('oModelCount', [String(modelCount)])));

    const meta = el('div', 'profile-meta');
    meta.append(el('span', '', provider.apiBaseUrl || t('oNoBaseUrl')));
    meta.append(el('span', 'masked', maskKey(provider.apiKey)));

    main.append(title, meta);

    const actions = el('div', 'profile-actions');
    actions.append(
      actionButton(t('oEdit'), 'edit-provider', provider.id),
      actionButton(t('oDelete'), 'remove-provider', provider.id, 'danger'),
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
    list.append(emptyNote(t('oNoModels')));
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
    radio.title = t('oSetActive');

    const main = el('div', 'profile-main');

    const title = el('div', 'profile-title', model.label || model.model || t('oUnnamedModel'));
    if (model.vision) title.append(el('span', 'profile-badge on', t('oVisionBadge')));
    if (isActive) title.append(el('span', 'profile-badge', t('oActiveBadge')));

    const provider = settings.providers.find((p) => p.id === model.providerId);
    const meta = el('div', 'profile-meta');
    meta.append(el('span', '', provider ? provider.label || t('oUnnamedProvider') : t('oProviderDeleted')));
    meta.append(el('span', '', model.model || t('oNoModelName')));

    main.append(title, meta);

    const actions = el('div', 'profile-actions');
    actions.append(
      actionButton(t('oEdit'), 'edit-model', model.id),
      actionButton(t('oDelete'), 'remove-model', model.id, 'danger'),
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
  $('providerFormTitle').textContent = provider ? t('oProviderFormEdit') : t('oProviderFormAdd');
  $('providerLabel').value = provider?.label || '';
  $('providerBaseUrl').value = provider?.apiBaseUrl || '';
  $('providerApiKey').value = provider?.apiKey || '';
  $('providerApiKey').type = 'password';
  $('toggleProviderKey').textContent = t('oShowKey');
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
  if (!node) return;
  node.textContent = '';
  node.className = 'result';
}

async function saveProvider() {
  const label = $('providerLabel').value.trim();
  const apiBaseUrl = $('providerBaseUrl').value.trim();
  const apiKey = $('providerApiKey').value.trim();

  if (!label) return setFormMsg('providerFormMsg', t('oErrProviderName'));
  if (!apiBaseUrl) return setFormMsg('providerFormMsg', t('oErrBaseUrl'));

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
    $('providerNote').textContent = t('oKeepOneProvider');
    return;
  }
  $('providerNote').textContent = '';

  const modelCount = countModelsOf(settings, providerId);
  const providerName = provider.label || t('oUnnamedProvider');
  const message = modelCount > 0
    ? t('oConfirmDeleteProviderWithModels', [providerName, String(modelCount)])
    : t('oConfirmDeleteProvider', [providerName]);
  if (!window.confirm(message)) return;

  await persist(removeProvider(settings, providerId));
  if (editingProviderId === providerId) closeProviderForm();
  renderProviders();
  renderModels();
  renderActive();
}

function setFormMsg(id, text) {
  const node = $(id);
  if (!node) return;
  node.textContent = text;
  node.className = 'result err';
}

/* ------------------------------------------------------------------ */
/* 模型表单                                                            */
/* ------------------------------------------------------------------ */

function fillProviderSelect(selectedId) {
  const select = $('modelProviderId');
  select.textContent = '';

  if (!settings.providers.length) {
    const opt = el('option', '', t('oAddProviderFirstOption'));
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
  $('modelFormTitle').textContent = model ? t('oModelFormEdit') : t('oModelFormAdd');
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

  if (!providerId) return setFormMsg('modelFormMsg', t('oErrNoProvider'));
  if (!modelName) return setFormMsg('modelFormMsg', t('oErrModelName'));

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
    $('modelNote').textContent = t('oKeepOneModel');
    return;
  }
  $('modelNote').textContent = '';

  if (!window.confirm(t('oConfirmDeleteModel', [model.label || model.model || t('oUnnamedModel')]))) return;

  await persist(removeModel(settings, modelId));
  if (editingModelId === modelId) closeModelForm();
  renderProviders();
  renderModels();
  renderActive();
}

/* ------------------------------------------------------------------ */
/* 模型列表：向后要候选，再回填 datalist                               */
/* ------------------------------------------------------------------ */

/** 输入框的候选列表：静态种子 + 从接口拿到的真实模型名 */
function seedModelSuggestions() {
  const hints = $('modelHints');
  const target = $('model-suggestions');
  if (!hints || !target || target.children.length) return;
  for (const opt of hints.options) {
    const item = document.createElement('option');
    item.value = opt.value;
    target.append(item);
  }
}

function fillModelSuggestions(models) {
  const target = $('model-suggestions');
  if (!target) return;
  target.textContent = '';
  for (const name of models) {
    const item = document.createElement('option');
    item.value = name;
    target.append(item);
  }
}

/** 模型表单的消息位：沿用 #modelFormMsg，只切换颜色 */
function setModelMsg(text, kind) {
  const node = $('modelFormMsg');
  if (!node) return;
  node.textContent = text;
  node.className = `result${kind ? ` ${kind}` : ''}`;
}

async function fetchModelList() {
  const btn = $('model-fetch');
  const providerId = $('modelProviderId').value;
  if (!providerId) return setModelMsg(t('oErrFetchNoProvider'), 'err');

  btn.disabled = true;
  btn.textContent = t('oFetching');
  setModelMsg(t('oFetchingList'), '');

  try {
    const res = await chrome.runtime.sendMessage({ type: 'models:list', providerId });

    if (res?.ok) {
      const models = Array.isArray(res.models)
        ? res.models.filter((name) => typeof name === 'string' && name.trim())
        : [];
      if (!models.length) {
        setModelMsg(t('oErrFetchEmpty'), 'err');
        return;
      }
      fillModelSuggestions(models);
      // 只填候选，不锁输入框：想手填别的模型名照样可以
      setModelMsg(t('oFetchOk', [String(models.length)]), 'ok');
    } else {
      setModelMsg(res?.error || t('oErrFetchGeneric'), 'err');
    }
  } catch (err) {
    // 后台还没接 models:list 时 sendMessage 会直接 reject
    setModelMsg(t('oFetchFailedPrefix') + (err?.message || err), 'err');
  } finally {
    btn.disabled = false;
    btn.textContent = t('oFetchModels');
  }
}

/* ------------------------------------------------------------------ */
/* 使用规则                                                            */
/* ------------------------------------------------------------------ */

/** 去空白、去空项、去重（不区分大小写，保留第一次出现的写法） */
function uniqueTrimmed(items) {
  const seen = new Set();
  const result = [];
  for (const raw of items) {
    const item = String(raw).trim();
    if (!item) continue;
    const key = item.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    result.push(item);
  }
  return result;
}

/** 网址规则：一行一条 */
function parseSiteLines(text) {
  return uniqueTrimmed(String(text ?? '').split(/\r?\n/));
}

/** 语言代码：逗号 / 空格分隔，顺带认中文逗号、顿号、分号 */
function parseLangList(text) {
  return uniqueTrimmed(String(text ?? '').split(/[\s,，、;；]+/));
}

function fillRules() {
  const rules = settings.rules || {};
  const fill = (id, text) => {
    const node = $(id);
    if (node) node.value = text;
  };
  fill('rules-block', (rules.blockSites || []).join('\n'));
  fill('rules-auto', (rules.autoSites || []).join('\n'));
  fill('rules-always', (rules.alwaysLangs || []).join(', '));
  fill('rules-never', (rules.neverLangs || []).join(', '));
}

/** 表单 → 落盘用的规则对象（四个键、已 trim、去空、去重由 shared 负责） */
function collectRules() {
  return normalizeRules({
    blockSites: parseSiteLines($('rules-block')?.value),
    autoSites: parseSiteLines($('rules-auto')?.value),
    alwaysLangs: parseLangList($('rules-always')?.value),
    neverLangs: parseLangList($('rules-never')?.value),
  });
}

/**
 * 规则单独走「读 → 只改 rules → 写回」：这样别的地方刚改过的字段不会被一份旧
 * settings 冲掉。写完顺手把内存里的那份对齐，后续整份落盘不会写回旧规则。
 */
async function saveRules() {
  // 规则分区不在页面上时别动已有规则，免得把存储里的清空
  if (!$('section-rules')) return;

  const rules = collectRules();
  const stored = await chrome.storage.local.get('settings');
  const base = stored?.settings && typeof stored.settings === 'object' ? stored.settings : {};
  await chrome.storage.local.set({ settings: { ...base, rules } });
  settings = { ...settings, rules };
}

function queueRulesSave() {
  clearTimeout(rulesTimer);
  rulesTimer = setTimeout(() => {
    rulesTimer = null;
    saveRules();
  }, 400);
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
  clearTimeout(rulesTimer);
  rulesTimer = null;
  await persist(collectSimpleFields());
  // 规则再单独落一次：按「读改写」写，顺便兜住没被 input 事件记下的编辑
  await saveRules();
}

function flashSaved() {
  const tip = $('savedTip');
  tip.textContent = t('oSaved');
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
    $('cacheInfo').textContent = res?.ok ? t('oCacheCount', [String(res.size)]) : '';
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
  out.textContent = t('oTesting');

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
      out.textContent = `${t('oTestOk')}${res.ms ? ` · ${res.ms}ms` : ''}${sample ? `\n${t('oTestSample')}${sample}` : ''}`;
    } else {
      out.className = 'result err';
      out.textContent = `${t('oTestFailedPrefix')}${res?.error || res?.message || t('oTestNoResult')}`;
    }
  } catch (err) {
    out.className = 'result err';
    out.textContent = t('oTestFailedPrefix') + (err?.message || err);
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
    $('toggleProviderKey').textContent = showing ? t('oShowKey') : t('oHideKey');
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
  $('model-fetch').addEventListener('click', fetchModelList);

  // —— 使用规则 ——
  for (const id of ['rules-block', 'rules-auto', 'rules-always', 'rules-never']) {
    const node = $(id);
    if (node) node.addEventListener('input', queueRulesSave);
  }

  $('testBtn').addEventListener('click', testConnection);

  $('clearCache').addEventListener('click', async () => {
    try {
      await chrome.runtime.sendMessage({ type: 'cache:clear' });
      $('cacheResult').className = 'result ok';
      $('cacheResult').textContent = t('oCacheCleared');
    } catch {
      $('cacheResult').className = 'result err';
      $('cacheResult').textContent = t('oCacheClearFailed');
    }
    refreshCacheInfo();
  });

  $('saveBtn').addEventListener('click', async () => {
    await flushSave();
    flashSaved();
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden' && (saveTimer || rulesTimer)) {
      flushSave().catch(() => {});
    }
  });
  window.addEventListener('beforeunload', () => {
    if (saveTimer || rulesTimer) {
      clearTimeout(saveTimer);
      clearTimeout(rulesTimer);
      saveTimer = null;
      rulesTimer = null;
      chrome.storage.local.set({
        settings: { ...settings, ...collectSimpleFields(), rules: collectRules() },
      });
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
  seedModelSuggestions();
  fillSimpleFields();
  fillRules();
  renderProviders();
  renderModels();
  renderActive();
  bind();
  // 静态文案先本地化；动态区域再渲染一次，避免被 data-i18n 的占位文案盖住
  localizeDom();
  renderProviders();
  renderModels();
  renderActive();
  refreshCacheInfo();
}

document.addEventListener('DOMContentLoaded', init);
