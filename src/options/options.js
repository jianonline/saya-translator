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
  resolveVisionApiConfig,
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
import { normalizeModelRouting } from '../shared/routing.js';
import {
  SYNC_KEYS,
  DEFAULT_WEBDAV_FILENAME,
  sanitizeSettingsForExport,
  parseImportedSettings,
  packForChromeSync,
  unpackFromChromeSync,
} from '../shared/sync.js';
import { DEFAULT_SETTINGS } from '../shared/defaults.js';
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
const SIMPLE_NUMBER_IDS = ['temperature', 'timeoutMs', 'chunkSize', 'concurrency', 'maxCacheEntries', 'imageMaxPerPage', 'imageMinSide', 'imageOverlayOpacity'];
const SIMPLE_SELECT_IDS = ['sourceLang', 'targetLang', 'displayMode', 'inputTargetLang', 'subtitleMode'];
const SIMPLE_CHECK_IDS = ['stream', 'autoBubble', 'hoverOriginal', 'subtitleTranslate', 'dynamicTranslate', 'inputTranslate', 'cacheEnabled', 'imageTranslate'];

/** 整个设置对象（已迁移）；页面里所有渲染都从它读 */
let settings = null;

let editingProviderId = null; // null = 正在新增
let editingModelId = null;

let saveTimer = null;
let rulesTimer = null;
let routingTimer = null;
let persistChain = Promise.resolve();

/* ------------------------------------------------------------------ */
/* 存取                                                                */
/* ------------------------------------------------------------------ */

async function loadSettings() {
  const stored = await chrome.storage.local.get('settings');
  return migrateSettings(stored?.settings || {});
}

/** 合并补丁、落盘、顺手修正当前模型指向（串行化写前重读，避免并发保存互相覆盖） */
/** 规则/路由表单的全部控件 ID；只要缺一个就不从 DOM 补齐，避免导入/同步时误覆盖为空 */
const RULES_CONTROLS = ['rules-block', 'rules-auto', 'rules-always', 'rules-never'];
const ROUTING_CONTROLS = ['routingEnabled', 'routingShortMax', 'routingLongMin', 'routingMetric', 'routingShortModel', 'routingLongModel'];

function persist(patch) {
  const run = async () => {
    const current = await loadSettings();
    const next = { ...current, ...patch };
    // 规则/路由表单在页面上时，仅当 patch 未显式提供对应字段才从 DOM 补齐，避免导入/同步时覆盖新规则
    if ($('section-rules') && !Object.prototype.hasOwnProperty.call(patch, 'rules') && RULES_CONTROLS.every((id) => $(id))) {
      next.rules = collectRules();
    }
    if ($('section-routing') && !Object.prototype.hasOwnProperty.call(patch, 'modelRouting') && ROUTING_CONTROLS.every((id) => $(id))) {
      next.modelRouting = collectRouting(next.models);
    }
    if (next.models.length && !next.models.some((m) => m.id === next.activeModelId)) {
      next.activeModelId = next.models[0].id;
    }
    next.rules = normalizeRules(next.rules);
    next.modelRouting = normalizeModelRouting(next.modelRouting, next.models.map((m) => m.id));
    next.imageModelId = next.models.some((m) => m.id === next.imageModelId && m.vision)
      ? next.imageModelId
      : '';
    settings = next;
    await chrome.storage.local.set({ settings });
  };
  persistChain = persistChain.then(run, run);
  return persistChain;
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

  // 图片翻译区域：当前生效的视觉模型没有视觉能力时给一条黄条
  const visionConfig = resolveVisionApiConfig(settings);
  $('visionWarn').classList.toggle('hidden', Boolean(visionConfig?.vision));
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
  if (!/^https?:\/\/.+/i.test(apiBaseUrl)) return setFormMsg('providerFormMsg', t('oErrBaseUrlProtocol'));
  try {
    new URL(apiBaseUrl);
  } catch {
    return setFormMsg('providerFormMsg', t('oErrBaseUrlProtocol'));
  }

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
  renderRouting();
  renderVisionModelSelect();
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
  renderRouting();
  renderVisionModelSelect();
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
  renderRouting();
  renderVisionModelSelect();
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
  renderRouting();
  renderVisionModelSelect();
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

/** 规则统一走 persist 串行队列落盘，避免与模型/路由保存发生并发覆盖 */
async function saveRules() {
  if (!$('section-rules')) return;
  await persist({ rules: collectRules() });
}

function queueRulesSave() {
  clearTimeout(rulesTimer);
  rulesTimer = setTimeout(() => {
    rulesTimer = null;
    saveRules();
  }, 400);
}

/* ------------------------------------------------------------------ */
/* 按段落长度自动路由                                                   */
/* ------------------------------------------------------------------ */

function modelDisplayName(modelId) {
  if (!modelId) return describeActiveModel(settings);
  const model = settings.models.find((m) => m.id === modelId);
  if (!model) return describeActiveModel(settings);
  const provider = settings.providers.find((p) => p.id === model.providerId);
  return `${model.label || model.model || t('oUnnamedModel')} · ${provider?.label || t('oUnnamedProvider')}`;
}

function fillRoutingSelect(selectId, selectedId) {
  const select = $(selectId);
  if (!select) return;
  select.textContent = '';

  const followOpt = el('option', '', t('oRoutingFollowActive'));
  followOpt.value = '';
  select.append(followOpt);

  for (const model of settings.models) {
    const provider = settings.providers.find((p) => p.id === model.providerId);
    const opt = el('option', '', `${model.label || model.model || t('oUnnamedModel')} · ${provider?.label || t('oUnnamedProvider')}`);
    opt.value = model.id;
    select.append(opt);
  }

  select.value = selectedId && settings.models.some((m) => m.id === selectedId) ? selectedId : '';
}

function updateRoutingSummary(routing) {
  const node = $('routingSummary');
  if (!node) return;
  const shortName = modelDisplayName(routing.shortModelId);
  const activeName = describeActiveModel(settings);
  const longName = modelDisplayName(routing.longModelId);

  if (routing.shortMaxLength + 1 >= routing.longMinLength) {
    node.textContent = t('oRoutingSummaryTwoTier', [
      String(routing.shortMaxLength),
      shortName,
      String(routing.longMinLength),
      longName,
    ]);
  } else {
    node.textContent = t('oRoutingSummary', [
      String(routing.shortMaxLength),
      shortName,
      String(routing.shortMaxLength + 1),
      String(routing.longMinLength - 1),
      activeName,
      String(routing.longMinLength),
      longName,
    ]);
  }
}

function renderRouting() {
  if (!$('section-routing')) return;
  const routing = normalizeModelRouting(settings.modelRouting, settings.models.map((m) => m.id));
  $('routingEnabled').checked = routing.enabled;
  $('routingPanel').classList.toggle('hidden', !routing.enabled);
  $('routingMetric').value = routing.metric;
  $('routingShortMax').value = routing.shortMaxLength;
  $('routingLongMin').value = routing.longMinLength;
  fillRoutingSelect('routingShortModel', routing.shortModelId);
  fillRoutingSelect('routingLongModel', routing.longModelId);
  updateRoutingSummary(routing);
}

function collectRouting(models = settings.models) {
  const base = normalizeModelRouting(settings.modelRouting, models.map((m) => m.id));
  const shortMaxLength = readNumber('routingShortMax', base.shortMaxLength);
  const longMinLength = readNumber('routingLongMin', base.longMinLength);
  return normalizeModelRouting(
    {
      enabled: Boolean($('routingEnabled')?.checked),
      metric: $('routingMetric')?.value || base.metric,
      shortMaxLength,
      longMinLength,
      shortModelId: $('routingShortModel')?.value || '',
      longModelId: $('routingLongModel')?.value || '',
    },
    models.map((m) => m.id)
  );
}

async function saveRouting() {
  if (!$('section-routing')) return;
  const modelRouting = collectRouting();
  await persist({ modelRouting });
  updateRoutingSummary(modelRouting);
}

function queueRoutingSave() {
  if (!$('section-routing')) return;
  const preview = collectRouting();
  $('routingPanel').classList.toggle('hidden', !preview.enabled);
  updateRoutingSummary(preview);
  clearTimeout(routingTimer);
  routingTimer = setTimeout(() => {
    routingTimer = null;
    saveRouting();
  }, 300);
}

/** 图片翻译独立视觉模型下拉框：仅列出支持视觉的模型 */
function renderVisionModelSelect() {
  const select = $('imageModelId');
  if (!select) return;
  select.textContent = '';

  const followOpt = el('option', '', t('oRoutingFollowActive'));
  followOpt.value = '';
  select.append(followOpt);

  const visionModels = settings.models.filter((m) => m.vision === true);
  for (const model of visionModels) {
    const provider = settings.providers.find((p) => p.id === model.providerId);
    const opt = el('option', '', `${model.label || model.model || t('oUnnamedModel')} · ${provider?.label || t('oUnnamedProvider')}`);
    opt.value = model.id;
    select.append(opt);
  }

  select.value = settings.imageModelId && visionModels.some((m) => m.id === settings.imageModelId)
    ? settings.imageModelId
    : '';
}

/* ------------------------------------------------------------------ */
/* 普通设置项                                                          */
/* ------------------------------------------------------------------ */

/** 拆分单条术语行：严格按 = > ->/→ > :/： 优先级，避免含冒号原文（如 std::vector -> ...、URL）被误拆 */
function splitGlossaryLine(line) {
  const eq = line.indexOf('=');
  if (eq > 0) {
    const left = line.slice(0, eq).trim();
    const right = line.slice(eq + 1).trim();
    return left && right ? [left, right] : null;
  }
  const arrow = line.search(/->|→/);
  if (arrow > 0) {
    const step = line.slice(arrow, arrow + 2) === '->' ? 2 : 1;
    const left = line.slice(0, arrow).trim();
    const right = line.slice(arrow + step).trim();
    return left && right ? [left, right] : null;
  }
  const colon = line.search(/[:：]/);
  if (colon > 0) {
    const left = line.slice(0, colon).trim();
    const right = line.slice(colon + 1).trim();
    return left && right ? [left, right] : null;
  }
  return null;
}

function updateGlossaryStats() {
  const out = $('glossaryStats');
  const input = $('glossary');
  if (!out || !input) return;
  const lines = String(input.value || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) {
    out.textContent = '';
    return;
  }
  let valid = 0;
  let invalid = 0;
  let dupes = 0;
  const seen = new Set();
  for (const line of lines) {
    const pair = splitGlossaryLine(line);
    if (!pair) {
      invalid++;
      continue;
    }
    const key = pair[0].toLowerCase();
    if (seen.has(key)) dupes++;
    else seen.add(key);
    valid++;
  }
  const parts = [t('oGlossaryValid', [String(valid)])];
  if (dupes > 0) parts.push(t('oGlossaryDupes', [String(dupes)]));
  if (invalid > 0) parts.push(t('oGlossaryInvalid', [String(invalid)]));
  out.textContent = parts.join(' · ');
}

/** 统一分隔符为 = 并按原文大小写不敏感去重（保留最后一条定义），无法识别的行原样保留在末尾防误删 */
function cleanGlossary() {
  const input = $('glossary');
  if (!input) return;
  const lines = String(input.value || '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  if (!lines.length) return;
  const orderedKeys = [];
  const byKey = new Map();
  const keptRaw = [];
  for (const line of lines) {
    const pair = splitGlossaryLine(line);
    if (!pair) {
      keptRaw.push(line);
      continue;
    }
    const [left, right] = pair;
    const key = left.toLowerCase();
    if (!byKey.has(key)) orderedKeys.push(key);
    byKey.set(key, `${left}=${right}`);
  }
  const normalized = [...orderedKeys.map((k) => byKey.get(k)), ...keptRaw].join('\n');
  if (normalized !== input.value) {
    input.value = normalized;
    updateGlossaryStats();
    queueSave();
    flashSaved();
  }
}

function fillSimpleFields() {
  for (const id of SIMPLE_TEXT_IDS) {
    const node = $(id);
    if (node) node.value = settings[id] ?? '';
  }
  updateGlossaryStats();
  for (const id of SIMPLE_NUMBER_IDS) {
    const node = $(id);
    if (node) node.value = settings[id] ?? '';
  }
  for (const id of SIMPLE_SELECT_IDS) {
    const node = $(id);
    if (!node) continue;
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
  clearTimeout(routingTimer);
  routingTimer = null;
  await persist(collectSimpleFields());
}

let savedTipTimer = null;
function flashSaved(text = t('oSaved'), ms = 1600) {
  const tip = $('savedTip');
  if (!tip) return;
  tip.textContent = text;
  tip.classList.add('show');
  clearTimeout(savedTipTimer);
  savedTipTimer = setTimeout(() => tip.classList.remove('show'), ms);
}

/** 只关心供应商 / 模型 / 路由 / 视觉模型是否变了，避免自己存普通字段时也重绘列表 */
function profileSignature(value) {
  return JSON.stringify([value.activeModelId, value.providers, value.models, value.modelRouting, value.imageModelId]);
}

/** 跨页同步：别的标签页或 Popup 改了普通设置时，同步未聚焦的控件避免反向覆盖 */
function syncSimpleFieldsFromStorage() {
  const active = document.activeElement;
  for (const id of SIMPLE_TEXT_IDS) {
    const node = $(id);
    if (node && node !== active) node.value = settings[id] ?? '';
  }
  updateGlossaryStats();
  for (const id of SIMPLE_NUMBER_IDS) {
    const node = $(id);
    if (node && node !== active) node.value = settings[id] ?? '';
  }
  for (const id of SIMPLE_SELECT_IDS) {
    const node = $(id);
    if (!node || node === active) continue;
    if (![...node.options].some((o) => o.value === settings[id])) {
      const opt = el('option', '', String(settings[id] ?? ''));
      opt.value = String(settings[id] ?? '');
      node.append(opt);
    }
    node.value = settings[id];
  }
  for (const id of SIMPLE_CHECK_IDS) {
    const node = $(id);
    if (node && node !== active) {
      node.checked = id === 'imageTranslate' ? settings[id] === true : settings[id] !== false;
    }
  }
}

function formatBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(n >= 10 * 1024 * 1024 ? 0 : 1)} MB`;
}

function renderCacheStats(res) {
  if (!res?.ok) {
    $('cacheInfo').textContent = '';
    return;
  }
  $('cacheInfo').textContent = typeof res.bytes === 'number'
    ? t('oCacheCountBytes', [String(res.size), formatBytes(res.bytes), formatBytes(res.maxBytes || 4 * 1024 * 1024)])
    : t('oCacheCount', [String(res.size)]);
}

async function refreshCacheInfo() {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'cache:size' });
    renderCacheStats(res);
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
  $('maxCacheEntries')?.addEventListener('change', async () => {
    await flushSave();
    try {
      const res = await chrome.runtime.sendMessage({ type: 'cache:trim', maxEntries: settings.maxCacheEntries });
      renderCacheStats(res);
    } catch {
      /* ignore */
    }
  });
  $('glossary')?.addEventListener('input', updateGlossaryStats);
  $('glossaryClean')?.addEventListener('click', cleanGlossary);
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
  $('providerForm').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeProviderForm();
    else if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
      e.preventDefault();
      saveProvider();
    }
  });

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
    renderRouting();
    renderVisionModelSelect();
    renderActive();
    flashSaved();
  });

  $('imageModelId')?.addEventListener('change', async (event) => {
    await persist({ imageModelId: event.target.value || '' });
    renderActive();
    flashSaved();
  });

  $('addModel').addEventListener('click', () => openModelForm(null));
  $('modelSave').addEventListener('click', saveModel);
  $('modelCancel').addEventListener('click', closeModelForm);
  $('modelForm').addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeModelForm();
    else if (e.key === 'Enter' && e.target.tagName === 'INPUT') {
      e.preventDefault();
      saveModel();
    }
  });
  $('model-fetch').addEventListener('click', fetchModelList);

  // —— 按段落长度自动路由 ——
  for (const id of ['routingEnabled', 'routingMetric', 'routingShortModel', 'routingLongModel']) {
    const node = $(id);
    if (node) node.addEventListener('change', queueRoutingSave);
  }
  for (const id of ['routingShortMax', 'routingLongMin']) {
    const node = $(id);
    if (node) {
      node.addEventListener('input', queueRoutingSave);
      node.addEventListener('change', () => {
        // 失焦/提交时把被自动校正后的阈值回填到输入框（例如 longMin <= shortMax 时）
        const normalized = collectRouting();
        $('routingShortMax').value = normalized.shortMaxLength;
        $('routingLongMin').value = normalized.longMinLength;
        queueRoutingSave();
      });
    }
  }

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

  // —— 配置导入 / 导出（JSON）、Chrome 账号同步与 WebDAV ——
  $('exportSettings')?.addEventListener('click', exportSettingsJson);
  $('importSettings')?.addEventListener('click', () => $('importFile')?.click());
  $('importFile')?.addEventListener('change', handleImportFile);
  $('syncPush')?.addEventListener('click', pushToChromeSync);
  $('syncPull')?.addEventListener('click', pullFromChromeSync);

  for (const id of ['webdavUrl', 'webdavFilename', 'webdavUser', 'webdavPass']) {
    $(id)?.addEventListener('input', queueWebdavSave);
  }
  $('toggleWebdavPass')?.addEventListener('click', () => {
    const input = $('webdavPass');
    if (!input) return;
    const showing = input.type === 'text';
    input.type = showing ? 'password' : 'text';
    $('toggleWebdavPass').textContent = showing ? t('oShowKey') : t('oHideKey');
  });
  $('webdavTest')?.addEventListener('click', testWebdav);
  $('webdavPush')?.addEventListener('click', pushToWebdav);
  $('webdavPull')?.addEventListener('click', pullFromWebdav);

  $('saveBtn').addEventListener('click', async () => {
    await flushSave();
    flashSaved();
  });

  $('resetDefaultsBtn')?.addEventListener('click', async () => {
    if (!window.confirm(t('oConfirmResetDefaults'))) return;
    await flushSave();
    const { providers, models, activeModelId, imageModelId } = settings;
    const { providers: _p, models: _m, activeModelId: _a, ...behaviorDefaults } = DEFAULT_SETTINGS;
    await persist({
      ...behaviorDefaults,
      providers,
      models,
      activeModelId,
      imageModelId: models.some((m) => m.id === imageModelId && m.vision) ? imageModelId : '',
    });
    rerenderAll();
    if ($('testResult')) {
      $('testResult').textContent = '';
      $('testResult').className = 'result';
    }
    if ($('cacheResult')) {
      $('cacheResult').textContent = '';
      $('cacheResult').className = 'result';
    }
    refreshCacheInfo();
    flashSaved(t('oResetDefaultsDone'), 1800);
  });

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') {
      if (saveTimer || rulesTimer || routingTimer) flushSave().catch(() => {});
      if (webdavTimer) saveWebdavConfig().catch(() => {});
    }
  });
  window.addEventListener('beforeunload', () => {
    if (saveTimer || rulesTimer || routingTimer) {
      clearTimeout(saveTimer);
      clearTimeout(rulesTimer);
      clearTimeout(routingTimer);
      saveTimer = null;
      rulesTimer = null;
      routingTimer = null;
      const next = {
        ...settings,
        ...collectSimpleFields(),
      };
      if ($('section-rules') && RULES_CONTROLS.every((id) => $(id))) {
        next.rules = collectRules();
      }
      if ($('section-routing') && ROUTING_CONTROLS.every((id) => $(id))) {
        next.modelRouting = collectRouting();
      }
      chrome.storage.local.set({ settings: next });
    }
    if (webdavTimer) {
      clearTimeout(webdavTimer);
      webdavTimer = null;
      chrome.storage.local.set({
        [WEBDAV_KEY]: { ...webdavCache, ...collectWebdavConfig() },
      });
    }
  });

  // 别的页面（popup / 另一个设置页）改了设置时跟着同步：
  // 普通字段和规则只同步未聚焦的控件；模型/路由/视觉模型变化时重绘对应列表。
  chrome.storage.onChanged?.addListener((changes, area) => {
    if (area !== 'local' || !changes.settings) return;
    const next = migrateSettings(changes.settings.newValue || {});
    const profileChanged = profileSignature(next) !== profileSignature(settings);
    const rulesChanged = JSON.stringify(next.rules) !== JSON.stringify(settings.rules);
    settings = next;
    syncSimpleFieldsFromStorage();
    if (rulesChanged && !RULES_CONTROLS.some((id) => $(id) === document.activeElement)) {
      fillRules();
    }
    if (!profileChanged) return;

    if (editingProviderId && !settings.providers.some((p) => p.id === editingProviderId)) closeProviderForm();
    if (editingModelId && !settings.models.some((m) => m.id === editingModelId)) closeModelForm();
    renderProviders();
    renderModels();
    if (!ROUTING_CONTROLS.some((id) => $(id) === document.activeElement)) {
      renderRouting();
    }
    renderVisionModelSelect();
    renderActive();
  });
}

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* 备份与多设备同步（JSON / Chrome Sync）                               */
/* ------------------------------------------------------------------ */

function setSyncResult(text, kind = '') {
  const node = $('syncResult');
  if (!node) return;
  node.textContent = text;
  node.className = `result${kind ? ` ${kind}` : ''}`;
}

function formatSyncTime(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function rerenderAll() {
  fillSimpleFields();
  fillRules();
  renderProviders();
  renderModels();
  renderRouting();
  renderVisionModelSelect();
  renderActive();
}

async function refreshSyncInfo() {
  if (!chrome.storage?.sync) return;
  try {
    const data = await chrome.storage.sync.get('sayaSyncMeta');
    const updatedAt = data?.sayaSyncMeta?.updatedAt;
    if (updatedAt) setSyncResult(t('oSyncLastTime', [formatSyncTime(updatedAt)]), '');
  } catch {
    /* 忽略云端读取失败 */
  }
}

async function exportSettingsJson() {
  await flushSave();
  const includeKeys = Boolean($('syncIncludeKeys')?.checked);
  const pkg = sanitizeSettingsForExport(settings, { includeKeys });
  const json = JSON.stringify(pkg, null, 2);
  const blob = new Blob([json], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const date = new Date().toISOString().slice(0, 10);
  const a = document.createElement('a');
  a.href = url;
  a.download = `saya-translator-settings-${date}.json`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  setSyncResult(includeKeys ? t('oExportOkWithKeys') : t('oExportOk'), 'ok');
}

async function handleImportFile(event) {
  const input = event.target;
  const file = input?.files?.[0];
  if (!file) return;
  input.value = '';

  if (file.size > 2 * 1024 * 1024) {
    setSyncResult(t('oImportErrTooLarge'), 'err');
    return;
  }

  try {
    const text = await file.text();
    await flushSave();
    const parsed = parseImportedSettings(text, settings);
    if (!window.confirm(t('oImportConfirm'))) return;

    await persist(parsed.settings);
    rerenderAll();
    const msg = parsed.preservedKeysCount > 0
      ? t('oImportOkKeptKeys', [String(parsed.preservedKeysCount)])
      : t('oImportOk');
    setSyncResult(msg, 'ok');
    flashSaved();
  } catch (err) {
    if (err?.code === 'INVALID_JSON') setSyncResult(t('oImportErrJson'), 'err');
    else if (err?.code === 'INVALID_FORMAT') setSyncResult(t('oImportErrFormat'), 'err');
    else setSyncResult(t('oSyncFailedPrefix') + (err?.message || err), 'err');
  }
}

async function pushToChromeSync() {
  if (!chrome.storage?.sync) {
    setSyncResult(t('oSyncUnavailable'), 'err');
    return;
  }
  const btn = $('syncPush');
  btn.disabled = true;
  try {
    await flushSave();
    const includeKeys = Boolean($('syncIncludeKeys')?.checked);
    const shards = packForChromeSync(settings, { includeKeys });
    await chrome.storage.sync.set(shards);
    setSyncResult(t('oSyncPushOk', [formatSyncTime(shards.sayaSyncMeta.updatedAt)]), 'ok');
  } catch (err) {
    if (err?.code === 'SYNC_QUOTA_EXCEEDED') setSyncResult(t('oSyncQuotaExceeded'), 'err');
    else setSyncResult(t('oSyncFailedPrefix') + (err?.message || err), 'err');
  } finally {
    btn.disabled = false;
  }
}

async function pullFromChromeSync() {
  if (!chrome.storage?.sync) {
    setSyncResult(t('oSyncUnavailable'), 'err');
    return;
  }
  const btn = $('syncPull');
  btn.disabled = true;
  try {
    await flushSave();
    const stored = await chrome.storage.sync.get(SYNC_KEYS);
    const unpacked = unpackFromChromeSync(stored, settings);
    if (!unpacked) {
      setSyncResult(t('oSyncEmpty'), 'err');
      return;
    }
    if (!window.confirm(t('oSyncPullConfirm'))) return;

    await persist(unpacked.settings);
    rerenderAll();
    const msg = unpacked.preservedKeysCount > 0
      ? t('oSyncPullOkKeptKeys', [String(unpacked.preservedKeysCount)])
      : t('oSyncPullOk', [formatSyncTime(unpacked.updatedAt)]);
    setSyncResult(msg, 'ok');
    flashSaved();
  } catch (err) {
    setSyncResult(t('oSyncFailedPrefix') + (err?.message || err), 'err');
  } finally {
    btn.disabled = false;
  }
}

/* ------------------------------------------------------------------ */
/* WebDAV 同步（凭据单独存 chrome.storage.local.webdavConfig）          */
/* ------------------------------------------------------------------ */

const WEBDAV_KEY = 'webdavConfig';
let webdavTimer = null;
let webdavCache = {};

function setWebdavResult(text, kind = '') {
  const node = $('webdavResult');
  if (!node) return;
  node.textContent = text;
  node.className = `result${kind ? ` ${kind}` : ''}`;
}

function collectWebdavConfig() {
  return {
    url: ($('webdavUrl')?.value || '').trim(),
    filename: ($('webdavFilename')?.value || '').trim() || DEFAULT_WEBDAV_FILENAME,
    username: ($('webdavUser')?.value || '').trim(),
    password: $('webdavPass')?.value || '',
  };
}

async function loadWebdavConfig() {
  try {
    const data = await chrome.storage.local.get(WEBDAV_KEY);
    const cfg = data?.[WEBDAV_KEY] || {};
    webdavCache = { ...cfg };
    if ($('webdavUrl')) $('webdavUrl').value = cfg.url || '';
    if ($('webdavFilename')) $('webdavFilename').value = cfg.filename || DEFAULT_WEBDAV_FILENAME;
    if ($('webdavUser')) $('webdavUser').value = cfg.username || '';
    if ($('webdavPass')) $('webdavPass').value = cfg.password || '';
    if (cfg.lastSyncAt) setWebdavResult(t('oWebdavLastTime', [formatSyncTime(cfg.lastSyncAt)]), '');
  } catch {
    /* ignore */
  }
}

async function saveWebdavConfig(extra = {}) {
  clearTimeout(webdavTimer);
  webdavTimer = null;
  const prev = (await chrome.storage.local.get(WEBDAV_KEY).catch(() => ({})))?.[WEBDAV_KEY] || webdavCache;
  const next = { ...prev, ...collectWebdavConfig(), ...extra };
  webdavCache = next;
  await chrome.storage.local.set({ [WEBDAV_KEY]: next });
  return next;
}

function queueWebdavSave() {
  clearTimeout(webdavTimer);
  webdavTimer = setTimeout(() => {
    saveWebdavConfig().catch(() => {});
  }, 300);
}

async function testWebdav() {
  const btn = $('webdavTest');
  btn.disabled = true;
  setWebdavResult(t('oWebdavTesting'), '');
  try {
    const cfg = await saveWebdavConfig();
    const res = await chrome.runtime.sendMessage({
      type: 'webdav:test',
      ...cfg,
    });
    if (res?.ok) {
      setWebdavResult(res.exists ? t('oWebdavTestOkExists') : t('oWebdavTestOkReady'), 'ok');
    } else {
      setWebdavResult(t('oSyncFailedPrefix') + (res?.error || t('oTestNoResult')), 'err');
    }
  } catch (err) {
    setWebdavResult(t('oSyncFailedPrefix') + (err?.message || err), 'err');
  } finally {
    btn.disabled = false;
  }
}

async function pushToWebdav() {
  const btn = $('webdavPush');
  btn.disabled = true;
  setWebdavResult(t('oWebdavPushing'), '');
  try {
    await flushSave();
    const cfg = await saveWebdavConfig();
    const includeKeys = Boolean($('syncIncludeKeys')?.checked);
    const res = await chrome.runtime.sendMessage({
      type: 'webdav:push',
      ...cfg,
      includeKeys,
    });
    if (res?.ok) {
      await saveWebdavConfig({ lastSyncAt: res.updatedAt });
      setWebdavResult(t('oWebdavPushOk', [formatSyncTime(res.updatedAt)]), 'ok');
    } else {
      setWebdavResult(t('oSyncFailedPrefix') + (res?.error || t('oTestNoResult')), 'err');
    }
  } catch (err) {
    setWebdavResult(t('oSyncFailedPrefix') + (err?.message || err), 'err');
  } finally {
    btn.disabled = false;
  }
}

async function pullFromWebdav() {
  const btn = $('webdavPull');
  btn.disabled = true;
  setWebdavResult(t('oWebdavPulling'), '');
  try {
    await flushSave();
    const cfg = await saveWebdavConfig();
    const res = await chrome.runtime.sendMessage({
      type: 'webdav:pull',
      ...cfg,
    });
    if (!res?.ok) {
      setWebdavResult(t('oSyncFailedPrefix') + (res?.error || t('oTestNoResult')), 'err');
      return;
    }
    const parsed = parseImportedSettings(res.content, settings);
    if (!window.confirm(t('oWebdavPullConfirm'))) {
      setWebdavResult('', '');
      return;
    }
    await persist(parsed.settings);
    rerenderAll();
    await saveWebdavConfig({ lastSyncAt: new Date().toISOString() });
    const msg = parsed.preservedKeysCount > 0
      ? t('oWebdavPullOkKeptKeys', [String(parsed.preservedKeysCount)])
      : t('oWebdavPullOk');
    setWebdavResult(msg, 'ok');
    flashSaved();
  } catch (err) {
    if (err?.code === 'INVALID_JSON') setWebdavResult(t('oImportErrJson'), 'err');
    else if (err?.code === 'INVALID_FORMAT') setWebdavResult(t('oImportErrFormat'), 'err');
    else setWebdavResult(t('oSyncFailedPrefix') + (err?.message || err), 'err');
  } finally {
    btn.disabled = false;
  }
}

async function init() {
  settings = await loadSettings();
  seedModelSuggestions();
  fillSimpleFields();
  fillRules();
  renderProviders();
  renderModels();
  renderRouting();
  renderVisionModelSelect();
  renderActive();
  bind();
  // 静态文案先本地化；动态区域再渲染一次，避免被 data-i18n 的占位文案盖住
  localizeDom();
  renderProviders();
  renderModels();
  renderRouting();
  renderVisionModelSelect();
  renderActive();
  refreshCacheInfo();
  refreshSyncInfo();
  loadWebdavConfig();
}

document.addEventListener('DOMContentLoaded', init);
