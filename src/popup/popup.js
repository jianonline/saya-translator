/**
 * Popup：当前标签页的快捷操作 + 常用设置。
 * 模型切换和设置一样写进 chrome.storage.local 的 settings，
 * 内容脚本 / 后台通过 storage 变化立刻感知，不需要额外消息。
 */

import {
  migrateSettings,
  resolveApiConfig,
  resolveVisionApiConfig,
  isConfigReady,
  describeActiveModel,
} from '../shared/model-config.js';
import { isRoutingActive } from '../shared/routing.js';
import { matchAnySite, normalizeRules, normalizePattern } from '../shared/rules.js';
import { isPdfUrl } from '../shared/pdf-extract.js';
import { t, localizeDom } from '../shared/i18n.js';

const $ = (id) => document.getElementById(id);

let settings = null;
let activeTab = null;
let activeHost = '';
let pageStatus = null;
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
    opt.textContent = t('pNoModelsOption');
    select.append(opt);
    select.disabled = true;
    return;
  }

  select.disabled = false;
  for (const model of settings.models) {
    const provider = settings.providers.find((p) => p.id === model.providerId);
    const opt = document.createElement('option');
    opt.value = model.id;
    opt.textContent = `${model.label || model.model || t('pUnnamedModel')} · ${provider?.label || t('pUnknownProvider')}`;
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
    node.textContent = t('pNoModel');
    return;
  }
  if (!isConfigReady(config)) {
    node.className = 'status warn';
    node.textContent = t('pMissingKey');
    return;
  }
  const translateLabel = $('translatePage')?.querySelector('[data-i18n]');
  const restoreBtn = $('restorePage');
  if (isPdfUrl(activeTab?.url)) {
    node.className = 'status';
    node.textContent = t('pStatusPdf');
    if (translateLabel) translateLabel.textContent = t('pTranslatePdf');
    if (restoreBtn) restoreBtn.disabled = true;
    return;
  }
  if (restoreBtn) restoreBtn.disabled = false;

  const siteBlocked = Boolean(
    pageStatus?.blocked
    || (activeTab?.url && /^https?:/i.test(activeTab.url) && matchAnySite(settings.rules?.blockSites, activeTab.url))
  );
  if (siteBlocked) {
    if (translateLabel) translateLabel.textContent = t('pTranslatePage');
    node.className = 'status warn';
    node.textContent = t('pStatusBlocked');
    return;
  }
  if (pageStatus?.busy) {
    node.className = 'status';
    node.textContent = t('pStatusBusy');
    return;
  }
  const routeSuffix = isRoutingActive(settings.modelRouting, config.modelId)
    ? ` · ${t('pAutoRouteBadge')}`
    : '';

  if (pageStatus?.translated > 0) {
    node.className = 'status';
    const cacheSuffix = pageStatus.cacheHits > 0
      ? ` · ${t('pCacheHitSuffix', [String(pageStatus.cacheHits)])}`
      : '';
    node.textContent = t('pStatusTranslated', [String(pageStatus.translated), settings.targetLang]) + cacheSuffix + routeSuffix;
    if (translateLabel) translateLabel.textContent = t('pRetranslatePage');
    return;
  }

  if (translateLabel) translateLabel.textContent = t('pTranslatePage');
  node.className = 'status';
  node.textContent = t('pReady', [settings.targetLang]) + routeSuffix;
}

function renderImageHint() {
  const config = resolveVisionApiConfig(settings);
  $('imageHint').textContent = config && !config.vision ? t('pNoVision') : '';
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

async function sendToTab(type, extra = {}) {
  if (!activeTab?.id) throw new Error(t('pNoActiveTab'));
  const payload = { type, ...extra };
  try {
    return await chrome.tabs.sendMessage(activeTab.id, payload, { frameId: 0 });
  } catch (err) {
    // 安装前已打开的普通网页尚未注入内容脚本时，自动补注入一次
    if (!/^https?:/i.test(activeTab.url || '')) throw err;
    const target = { tabId: activeTab.id, frameIds: [0] };
    await chrome.scripting.insertCSS({ target, files: ['src/content/content.css'] });
    await chrome.scripting.executeScript({ target, files: ['src/content/content-core.js', 'src/content/content-ui.js', 'src/content/content-images.js', 'src/content/content-page.js', 'src/content/content-subtitles.js'] });
    return chrome.tabs.sendMessage(activeTab.id, payload, { frameId: 0 });
  }
}

function flash(button, text) {
  // 优先只改按钮内的文字节点，避免破坏 <span class="ico"> 与 [data-i18n] 结构
  const target = button.querySelector('[data-i18n]') || button;
  if (target.__sayaFlashOrig === undefined) target.__sayaFlashOrig = target.textContent;
  clearTimeout(target.__sayaFlashTimer);
  target.textContent = text;
  target.__sayaFlashTimer = setTimeout(() => {
    target.textContent = target.__sayaFlashOrig;
    delete target.__sayaFlashOrig;
    target.__sayaFlashTimer = null;
  }, 1200);
}

/* ------------------------------------------------------------------ */
/* 启动                                                                */
/* ------------------------------------------------------------------ */

function renderSiteRules() {
  const bar = $('siteRules');
  if (!bar) return;
  if (!activeHost || !/^https?:/i.test(activeTab?.url || '') || isPdfUrl(activeTab?.url)) {
    bar.hidden = true;
    return;
  }
  bar.hidden = false;
  const rules = settings.rules || {};
  const isBlocked = matchAnySite(rules.blockSites, activeTab.url);
  const isAuto = matchAnySite(rules.autoSites, activeTab.url);

  const autoBtn = $('toggleAutoSite');
  const blockBtn = $('toggleBlockSite');
  if (autoBtn) {
    autoBtn.classList.toggle('active', isAuto);
    autoBtn.textContent = isAuto ? t('pSiteAutoOn') : t('pSiteAuto');
  }
  if (blockBtn) {
    blockBtn.classList.toggle('active', isBlocked);
    blockBtn.textContent = isBlocked ? t('pSiteBlockOn') : t('pSiteBlock');
  }
}

async function toggleSiteRule(kind) {
  if (!activeHost || !activeTab?.url) return;
  const current = await loadSettings();
  const rules = normalizeRules(current.rules);
  const hostLower = activeHost.toLowerCase();
  const removeMatch = (list) => list.filter((p) => {
    const norm = normalizePattern(p);
    return norm !== hostLower && !matchAnySite([p], activeTab.url);
  });

  if (kind === 'block') {
    const wasBlocked = matchAnySite(rules.blockSites, activeTab.url);
    rules.blockSites = wasBlocked ? removeMatch(rules.blockSites) : [...rules.blockSites, hostLower];
    if (!wasBlocked) rules.autoSites = removeMatch(rules.autoSites);
    await patchSettings({ rules });
    pageStatus = { ...(pageStatus || {}), blocked: !wasBlocked };
    if (!wasBlocked) pageStatus.translated = 0;
    showToast(wasBlocked ? t('pSiteBlockRemoved', [hostLower]) : t('pSiteBlockAdded', [hostLower]));
  } else {
    const wasAuto = matchAnySite(rules.autoSites, activeTab.url);
    rules.autoSites = wasAuto ? removeMatch(rules.autoSites) : [...rules.autoSites, hostLower];
    if (!wasAuto) {
      rules.blockSites = removeMatch(rules.blockSites);
      if (pageStatus?.blocked) pageStatus.blocked = false;
    }
    await patchSettings({ rules });
    showToast(wasAuto ? t('pSiteAutoRemoved', [hostLower]) : t('pSiteAutoAdded', [hostLower]));
  }

  renderSiteRules();
  renderStatus();
}

async function init() {
  settings = await loadSettings();

  renderModelSelect();
  renderStatus();
  renderImageHint();

  $('autoBubble').checked = settings.autoBubble !== false;
  $('displayMode').value = settings.displayMode === 'replace' ? 'replace' : 'bilingual';
  $('imageTranslate').checked = settings.imageTranslate === true;
  if ($('subtitleTranslate')) $('subtitleTranslate').checked = settings.subtitleTranslate !== false;
  if ($('subtitleMode')) $('subtitleMode').value = settings.subtitleMode === 'replace' ? 'replace' : 'bilingual';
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
      activeHost = new URL(tab.url).hostname;
      $('host').textContent = activeHost;
    } catch {
      $('host').textContent = tab.url.slice(0, 40);
    }
  }
  const isYouTube = /(^|\.)youtube(?:-nocookie)?\.com$/i.test(activeHost);
  if ($('subtitleRow')) $('subtitleRow').hidden = !isYouTube;
  if ($('subtitleModeRow')) $('subtitleModeRow').hidden = !isYouTube || settings.subtitleTranslate === false;
  if (tab?.id && /^https?:/i.test(tab.url || '')) {
    try {
      pageStatus = await chrome.tabs.sendMessage(tab.id, { type: 'page:status' }, { frameId: 0 });
      renderStatus();
    } catch {
      /* 页面未注入或不支持，保持默认就绪状态 */
    }
  }
  renderSiteRules();

  // —— 模型快速切换 ——
  $('modelSelect').addEventListener('change', async (event) => {
    const model = settings.models.find((m) => m.id === event.target.value);
    if (!model) return;
    await patchSettings({ activeModelId: model.id });
    renderStatus();
    renderImageHint();
    showToast(t('pSwitchedTo', [describeActiveModel(settings)]));
  });

  const openPdfReader = (pdfUrl = '') => {
    const base = chrome.runtime.getURL('src/pdf/pdf.html');
    const url = pdfUrl ? `${base}?url=${encodeURIComponent(pdfUrl)}` : base;
    chrome.tabs.create({ url });
    window.close();
  };

  $('translatePage').addEventListener('click', async () => {
    if (isPdfUrl(activeTab?.url)) {
      openPdfReader(activeTab.url);
      return;
    }
    const btn = $('translatePage');
    btn.disabled = true;
    try {
      await sendToTab('translate-page', { retranslate: Boolean(pageStatus?.translated > 0) });
      window.close();
    } catch {
      btn.disabled = false;
      flash(btn, t('pUnsupported'));
    }
  });

  $('openPdfReader')?.addEventListener('click', () => {
    openPdfReader(isPdfUrl(activeTab?.url) ? activeTab.url : '');
  });

  $('restorePage').addEventListener('click', async () => {
    try {
      await sendToTab('restore-page');
      flash($('restorePage'), t('pRestored'));
      setTimeout(() => window.close(), 500);
    } catch {
      flash($('restorePage'), t('pUnsupported'));
    }
  });

  $('toggleAutoSite')?.addEventListener('click', () => {
    toggleSiteRule('auto').catch((err) => console.warn('[popup] 更新站点规则失败', err));
  });

  $('toggleBlockSite')?.addEventListener('click', () => {
    toggleSiteRule('block').catch((err) => console.warn('[popup] 更新站点规则失败', err));
  });

  $('autoBubble').addEventListener('change', (event) => {
    save({ autoBubble: event.target.checked });
  });

  $('displayMode').addEventListener('change', (event) => {
    save({ displayMode: event.target.value });
  });

  $('targetLang').addEventListener('change', async (event) => {
    try {
      await patchSettings({ targetLang: event.target.value });
      renderStatus();
    } catch (err) {
      console.warn('[popup] 保存设置失败', err);
    }
  });

  $('imageTranslate').addEventListener('change', (event) => {
    save({ imageTranslate: event.target.checked });
  });

  $('subtitleTranslate')?.addEventListener('change', (event) => {
    const on = event.target.checked;
    if ($('subtitleModeRow')) $('subtitleModeRow').hidden = !on;
    save({ subtitleTranslate: on });
  });

  $('subtitleMode')?.addEventListener('change', (event) => {
    save({ subtitleMode: event.target.value });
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
      flash($('clearCache'), t('pCacheCleared'));
    } catch {
      flash($('clearCache'), t('pCacheClearFailed'));
    }
  });

  // 静态文案本地化后，把动态区域再渲染一次，避免被 data-i18n 的占位文案盖住
  localizeDom();
  renderModelSelect();
  renderSiteRules();
  renderStatus();
  renderImageHint();
}

document.addEventListener('DOMContentLoaded', init);
