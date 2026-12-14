/**
 * Saya PDF 双语阅读器与翻译器。
 * 复用后台 saya-translate 长连接（translate-nodes / translate-text），
 * 完整继承模型配置、按段落长度路由、术语表、缓存与中止机制。
 */

import { extractPdfText } from '../shared/pdf-extract.js';
import {
  migrateSettings,
  resolveApiConfig,
  isConfigReady,
  describeActiveModel,
} from '../shared/model-config.js';
import { t, localizeDom } from '../shared/i18n.js';

const PORT_NAME = 'saya-translate';
const $ = (id) => document.getElementById(id);

let settings = null;
let port = null;
let reqSeq = 0;
let activeRequestId = null;
let isTranslating = false;
let toastTimer = null;

/** 当前加载的 PDF 状态 */
let docState = null;
let searchHitRows = [];
let searchHitIdx = -1;

/* ------------------------------------------------------------------ */
/* 设置与 UI 辅助                                                       */
/* ------------------------------------------------------------------ */

async function loadSettings() {
  const stored = await chrome.storage.local.get('settings');
  return migrateSettings(stored?.settings || {});
}

async function patchSettings(patch) {
  const current = await loadSettings();
  const next = { ...current, ...patch };
  if (next.models.length && !next.models.some((m) => m.id === next.activeModelId)) {
    next.activeModelId = next.models[0].id;
  }
  settings = next;
  await chrome.storage.local.set({ settings });
}

function showToast(text) {
  const node = $('toast');
  node.textContent = text;
  node.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove('show'), 2000);
}

function setStatus(text, kind = '') {
  const el = $('statusText');
  el.textContent = text;
  el.className = kind ? `status-text ${kind}` : 'status-text';
}

function updateProgress(done, total) {
  const track = $('progressTrack');
  const fill = $('progressFill');
  if (!total || done <= 0) {
    track.hidden = true;
    fill.style.width = '0%';
    return;
  }
  track.hidden = false;
  const pct = Math.min(100, Math.round((done / total) * 100));
  fill.style.width = `${pct}%`;
  if (done >= total) {
    setTimeout(() => {
      if (!isTranslating) track.hidden = true;
    }, 600);
  }
}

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

function isFilterActive() {
  return Boolean(($('searchInput')?.value || '').trim()) || ($('statusFilter')?.value || 'all') !== 'all';
}

function getVisibleEligibleItems() {
  if (!docState?.paragraphs?.length) return [];
  const eligible = filterEligibleItems(docState.paragraphs);
  if (!isFilterActive()) return eligible;
  return eligible.filter((item) => !item.elRow.hidden);
}

function updateButtons() {
  const hasParas = Boolean(docState && docState.paragraphs.length > 0);
  const translateBtn = $('translateAll');
  const exportBtn = $('exportMd');
  const printBtn = $('printPdf');
  const filtering = hasParas && isFilterActive();
  const visible = filtering ? getVisibleEligibleItems() : null;

  if (isTranslating) {
    translateBtn.disabled = false;
    translateBtn.classList.add('danger');
    translateBtn.textContent = t('pdfStop');
  } else if (filtering) {
    translateBtn.disabled = visible.length === 0;
    translateBtn.classList.remove('danger');
    translateBtn.textContent = t('pdfTranslateFiltered', [String(visible.length)]);
  } else {
    translateBtn.disabled = !hasParas;
    translateBtn.classList.remove('danger');
    const eligible = docState ? filterEligibleItems(docState.paragraphs) : [];
    const translated = eligible.filter((p) => p.translation).length;
    translateBtn.textContent = translated > 0 ? t('pdfRetranslateAll') : t('pdfTranslateAll');
  }
  if (filtering) {
    exportBtn.disabled = visible.length === 0;
    exportBtn.textContent = t('pdfExportFiltered', [String(visible.length)]);
  } else {
    exportBtn.disabled = !hasParas;
    exportBtn.textContent = t('pdfExportMd');
  }
  if (printBtn) printBtn.disabled = filtering ? visible.length === 0 : !hasParas;
}

/* ------------------------------------------------------------------ */
/* 长连接通信                                                          */
/* ------------------------------------------------------------------ */

const pending = new Map();

function ensurePort() {
  if (port) return port;
  port = chrome.runtime.connect({ name: PORT_NAME });
  port.onMessage.addListener((msg) => {
    const handler = pending.get(msg?.requestId);
    if (handler) handler(msg);
  });
  port.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    port = null;
    for (const [id, handler] of pending.entries()) {
      handler({ type: 'error', requestId: id, message: t('pdfDisconnected') });
    }
    pending.clear();
  });
  return port;
}

function clearLoadingPlaceholders() {
  if (docState?.paragraphs) {
    for (const item of docState.paragraphs) {
      if (item.elDst?.classList.contains('loading')) {
        item.elDst.className = 'para-dst';
        item.elDst.textContent = item.translation || '';
      }
    }
  }
  updateProgress(0, 0);
}

function cancelActiveTranslation() {
  if (!activeRequestId) return;
  const reqId = activeRequestId;
  activeRequestId = null;
  pending.delete(reqId);
  try {
    port?.postMessage({ type: 'abort', requestId: reqId });
  } catch {
    /* ignore */
  }
  isTranslating = false;
  clearLoadingPlaceholders();
  updateButtons();
}

/** 切换 PDF 时中止全部进行中的批量与单段请求，避免旧请求继续消耗额度 */
function cancelAllPending() {
  activeRequestId = null;
  for (const reqId of pending.keys()) {
    try {
      port?.postMessage({ type: 'abort', requestId: reqId });
    } catch {
      /* ignore */
    }
  }
  pending.clear();
  if (docState?.paragraphs) {
    for (const item of docState.paragraphs) item.activeReqId = null;
  }
  isTranslating = false;
  clearLoadingPlaceholders();
  updateButtons();
}

function runNodesTranslation(items, { bypassCache = false } = {}) {
  const config = resolveApiConfig(settings);
  if (!config) {
    setStatus(t('pNoModel'), 'warn');
    showToast(t('pNoModel'));
    return;
  }
  if (!isConfigReady(config)) {
    setStatus(t('pMissingKey'), 'warn');
    showToast(t('pMissingKey'));
    return;
  }
  if (!items.length) return;

  cancelActiveTranslation();
  isTranslating = true;
  const requestId = `pdf-${Date.now()}-${++reqSeq}`;
  activeRequestId = requestId;
  updateButtons();

  let doneCount = 0;
  const total = items.length;
  updateProgress(0, total);
  setStatus(t('pdfTranslating', ['0', String(total)]));

  for (const item of items) {
    if (!item.translation || bypassCache) {
      item.elDst.className = 'para-dst loading';
      item.elDst.textContent = '…';
    }
  }

  const p = ensurePort();
  pending.set(requestId, (msg) => {
    if (msg.type === 'ping') return;
    if (msg.type === 'chunk' && Array.isArray(msg.results)) {
      for (const r of msg.results) {
        const target = items[r.index];
        if (!target) continue;
        target.translation = r.text;
        target.model = r.model || '';
        target.elDst.className = 'para-dst';
        target.elDst.textContent = r.text;
        target.elRow.classList.add('has-translation');
        doneCount++;
      }
      updateProgress(doneCount, total);
      setStatus(t('pdfTranslating', [String(doneCount), String(total)]));
      return;
    }
    if (msg.type === 'warning') {
      showToast(t('cToastLowCoverage'));
      return;
    }
    if (msg.type === 'done') {
      pending.delete(requestId);
      if (activeRequestId === requestId) activeRequestId = null;
      isTranslating = false;
      for (const item of items) {
        if (item.elDst.classList.contains('loading')) {
          item.elDst.className = 'para-dst';
          item.elDst.textContent = item.translation || '';
        }
      }
      updateProgress(total, total);
      const eligible = docState ? filterEligibleItems(docState.paragraphs) : [];
      const totalDone = eligible.length ? eligible.filter((x) => x.translation).length : doneCount;
      const totalAll = eligible.length || total;
      setStatus(t('pdfStatusDone', [String(totalDone), String(totalAll), settings.targetLang]));
      updateButtons();
      if ($('searchInput')?.value || $('statusFilter')?.value !== 'all') applySearchFilter();
      return;
    }
    if (msg.type === 'error') {
      pending.delete(requestId);
      if (activeRequestId === requestId) activeRequestId = null;
      isTranslating = false;
      for (const item of items) {
        if (item.elDst.classList.contains('loading')) {
          item.elDst.className = 'para-dst error';
          item.elDst.textContent = msg.message || t('cErrorGeneric');
        }
      }
      updateProgress(0, 0);
      setStatus(msg.message || t('cErrorGeneric'), 'error');
      showToast(msg.message || t('cErrorGeneric'));
      updateButtons();
    }
  });

  p.postMessage({
    type: 'translate-nodes',
    requestId,
    texts: items.map((x) => x.text),
    bypassCache,
    targetLang: settings.targetLang,
  });
}

function translateSingleParagraph(item) {
  const config = resolveApiConfig(settings);
  if (!config || !isConfigReady(config)) {
    showToast(!config ? t('pNoModel') : t('pMissingKey'));
    return;
  }
  if (item.activeReqId) {
    pending.delete(item.activeReqId);
    try {
      port?.postMessage({ type: 'abort', requestId: item.activeReqId });
    } catch {
      /* ignore */
    }
  }
  const requestId = `pdf-one-${Date.now()}-${++reqSeq}`;
  item.activeReqId = requestId;
  item.elDst.className = 'para-dst loading';
  item.elDst.textContent = '…';
  let streamed = '';

  const p = ensurePort();
  pending.set(requestId, (msg) => {
    if (msg.type === 'ping') return;
    if (item.activeReqId !== requestId) return;
    if (msg.type === 'delta') {
      streamed += msg.delta || '';
      item.elDst.className = 'para-dst';
      item.elDst.textContent = streamed;
      item.elRow.classList.add('has-translation');
      return;
    }
    if (msg.type === 'result') {
      item.translation = msg.text || streamed;
      item.elDst.className = 'para-dst';
      item.elDst.textContent = item.translation;
      item.elRow.classList.add('has-translation');
      return;
    }
    if (msg.type === 'done') {
      pending.delete(requestId);
      if (item.activeReqId === requestId) item.activeReqId = null;
      updateButtons();
      if ($('searchInput')?.value || $('statusFilter')?.value !== 'all') applySearchFilter();
      return;
    }
    if (msg.type === 'error') {
      pending.delete(requestId);
      if (item.activeReqId === requestId) item.activeReqId = null;
      item.elDst.className = 'para-dst error';
      item.elDst.textContent = msg.message || t('cErrorGeneric');
    }
  });

  p.postMessage({
    type: 'translate-text',
    requestId,
    text: item.text,
    bypassCache: Boolean(item.translation),
    targetLang: settings.targetLang,
  });
}

/* ------------------------------------------------------------------ */
/* PDF 加载与渲染                                                       */
/* ------------------------------------------------------------------ */

function extractFilenameFromUrl(url) {
  try {
    const u = new URL(url);
    const seg = u.pathname.split('/').filter(Boolean).pop() || u.hostname;
    return decodeURIComponent(seg);
  } catch {
    return 'document.pdf';
  }
}

function filterEligibleItems(items) {
  if (!Array.isArray(items)) return [];
  const skipNoise = Boolean($('skipNoise')?.checked);
  if (!skipNoise) return items;
  const kept = items.filter((item) => !item.isNoise);
  return kept.length ? kept : items;
}

async function copyParagraph(item) {
  const text = item.translation || item.text;
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    showToast(t('cCopied'));
  } catch {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.cssText = 'position:fixed;top:-9999px;left:-9999px;opacity:0;';
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand('copy'); } catch { /* ignore */ }
    ta.remove();
    showToast(t('cCopied'));
  }
}

function renderDocument(title, parsed) {
  cancelAllPending();

  const docEl = $('doc');
  const dropEl = $('dropzone');
  const jumpEl = $('pageJump');
  const searchWrap = $('searchWrap');
  const searchInput = $('searchInput');
  const searchCount = $('searchCount');
  const statusFilter = $('statusFilter');
  const noiseWrap = $('noiseToggleWrap');
  const noiseLabel = $('noiseToggleLabel');
  docEl.textContent = '';
  jumpEl.textContent = '';
  if (searchInput) searchInput.value = '';
  if (searchCount) searchCount.textContent = '';
  if (statusFilter) statusFilter.value = 'all';

  if ($('emptyFilter')) $('emptyFilter').hidden = true;

  if (parsed.encrypted) {
    docState = null;
    docEl.hidden = true;
    if ($('docFoot')) $('docFoot').hidden = true;
    dropEl.hidden = false;
    jumpEl.hidden = true;
    if (searchWrap) searchWrap.hidden = true;
    if (statusFilter) statusFilter.hidden = true;
    if (noiseWrap) noiseWrap.hidden = true;
    setStatus(t('pdfErrEncrypted'), 'warn');
    showToast(t('pdfErrEncrypted'));
    updateButtons();
    return;
  }

  if (!parsed.hasText) {
    docState = null;
    docEl.hidden = true;
    if ($('docFoot')) $('docFoot').hidden = true;
    dropEl.hidden = false;
    jumpEl.hidden = true;
    if (searchWrap) searchWrap.hidden = true;
    if (statusFilter) statusFilter.hidden = true;
    if (noiseWrap) noiseWrap.hidden = true;
    setStatus(t('pdfErrNoText'), 'warn');
    showToast(t('pdfErrNoText'));
    updateButtons();
    return;
  }

  const allParagraphs = [];
  const pageCards = [];
  const frag = document.createDocumentFragment();

  for (const pageObj of parsed.pages) {
    const opt = document.createElement('option');
    opt.value = `pdf-page-${pageObj.page}`;
    opt.textContent = t('pdfPageNum', [String(pageObj.page)]);
    jumpEl.append(opt);

    const card = document.createElement('article');
    card.className = 'page-card';
    card.id = `pdf-page-${pageObj.page}`;

    const head = document.createElement('div');
    head.className = 'page-head';

    const pageTitle = document.createElement('span');
    pageTitle.className = 'page-title';
    pageTitle.textContent = `${t('pdfPageNum', [String(pageObj.page)])} · ${t('pdfParaCount', [String(pageObj.paragraphs.length)])}`;

    const pageActions = document.createElement('div');
    pageActions.className = 'page-actions';

    const pageBtn = document.createElement('button');
    pageBtn.className = 'btn ghost sm';
    pageBtn.type = 'button';
    pageBtn.textContent = t('pdfTranslatePage');
    pageBtn.disabled = pageObj.paragraphs.length === 0;

    const pageExportBtn = document.createElement('button');
    pageExportBtn.className = 'btn ghost sm';
    pageExportBtn.type = 'button';
    pageExportBtn.textContent = t('pdfExportPage');
    pageExportBtn.disabled = pageObj.paragraphs.length === 0;

    pageActions.append(pageBtn, pageExportBtn);
    head.append(pageTitle, pageActions);

    const body = document.createElement('div');
    body.className = 'page-body';

    const noiseSet = new Set(pageObj.noiseIndices || []);
    const pageItems = [];
    if (!pageObj.paragraphs.length) {
      const empty = document.createElement('p');
      empty.className = 'page-empty';
      empty.textContent = t('pdfPageEmpty');
      body.append(empty);
    } else {
      pageObj.paragraphs.forEach((text, pIdx) => {
        const isNoise = noiseSet.has(pIdx);
        const row = document.createElement('div');
        row.className = isNoise ? 'para-row is-noise' : 'para-row';

        const src = document.createElement('div');
        src.className = 'para-src';
        src.textContent = text;

        const dst = document.createElement('div');
        dst.className = 'para-dst';

        const actions = document.createElement('div');
        actions.className = 'para-actions';

        const copyBtn = document.createElement('button');
        copyBtn.className = 'para-action';
        copyBtn.type = 'button';
        copyBtn.title = t('pdfCopyPara');
        copyBtn.textContent = '📋';

        const retryBtn = document.createElement('button');
        retryBtn.className = 'para-action';
        retryBtn.type = 'button';
        retryBtn.title = t('pdfRetryPara');
        retryBtn.textContent = '↻';

        const item = {
          id: allParagraphs.length,
          page: pageObj.page,
          text,
          translation: '',
          model: '',
          isNoise,
          elRow: row,
          elSrc: src,
          elDst: dst,
        };
        copyBtn.addEventListener('click', () => copyParagraph(item));
        retryBtn.addEventListener('click', () => translateSingleParagraph(item));

        actions.append(copyBtn, retryBtn);
        row.append(src, dst, actions);
        body.append(row);
        allParagraphs.push(item);
        pageItems.push(item);
      });
    }

    pageBtn.addEventListener('click', () => {
      const eligible = filterEligibleItems(pageItems);
      if (!eligible.length) return;
      const allDone = eligible.every((x) => Boolean(x.translation));
      const todo = allDone ? eligible : eligible.filter((x) => !x.translation);
      runNodesTranslation(todo, { bypassCache: allDone });
    });

    pageExportBtn.addEventListener('click', () => {
      const baseName = title.replace(/\.pdf$/i, '') || 'document';
      downloadMarkdown(
        filterEligibleItems(pageItems),
        `${title} · ${t('pdfPageNum', [String(pageObj.page)])}`,
        `${baseName}.p${pageObj.page}.saya.md`
      );
    });

    card.append(head, body);
    frag.append(card);
    pageCards.push({ card, items: pageItems });
  }

  docEl.append(frag);
  docEl.hidden = false;
  if ($('docFoot')) $('docFoot').hidden = false;
  dropEl.hidden = true;
  jumpEl.hidden = parsed.pages.length <= 1;
  if (searchWrap) searchWrap.hidden = allParagraphs.length === 0;
  if (statusFilter) statusFilter.hidden = allParagraphs.length === 0;
  const noiseTotal = parsed.noiseCount || 0;
  if (noiseWrap) {
    noiseWrap.hidden = noiseTotal === 0;
    if (noiseLabel) {
      noiseLabel.textContent = noiseTotal > 0 ? t('pdfSkipNoiseCount', [String(noiseTotal)]) : t('pdfSkipNoise');
    }
  }
  docEl.classList.toggle('skip-noise', Boolean($('skipNoise')?.checked));

  docState = {
    title,
    pageCount: parsed.pageCount,
    pages: parsed.pages,
    pageCards,
    paragraphs: allParagraphs,
  };
  document.title = `${title} · ${t('pdfPageTitle')}`;
  refreshIdleStatus();
  updateButtons();
}

/** 空闲状态下按当前有效段落口径刷新顶部状态栏 */
function refreshIdleStatus() {
  if (!docState || isTranslating) return;
  const eligible = filterEligibleItems(docState.paragraphs);
  const total = eligible.length || docState.paragraphs.length;
  const done = eligible.filter((x) => x.translation).length;
  if (done > 0) {
    setStatus(t('pdfStatusDone', [String(done), String(total), settings.targetLang]));
  } else {
    setStatus(t('pdfStatusLoaded', [docState.title, String(docState.pageCount), String(total)]));
  }
}

let cacheLookupSeq = 0;

/** 打开 PDF 或切换目标语言/模型时，静默回填 16 分片缓存中已有译文（零 API 消耗） */
async function restoreCachedTranslations(snapshot, { overwrite = false } = {}) {
  if (!snapshot?.paragraphs?.length) return;
  const mySeq = ++cacheLookupSeq;
  try {
    const res = await chrome.runtime.sendMessage({
      type: 'cache:lookup-batch',
      texts: snapshot.paragraphs.map((p) => p.text),
      targetLang: settings?.targetLang,
    });
    if (!res?.ok || !Array.isArray(res.hits)) return;
    if (mySeq !== cacheLookupSeq || docState !== snapshot || isTranslating) return;
    const hitMap = new Map(res.hits.map((h) => [h.index, h.text]));
    let restored = 0;
    snapshot.paragraphs.forEach((item, idx) => {
      const hit = hitMap.get(idx);
      if (hit !== undefined) {
        if (overwrite || !item.translation) {
          item.translation = hit;
          item.elDst.className = 'para-dst';
          item.elDst.textContent = hit;
          item.elRow.classList.add('has-translation');
          restored++;
        }
      } else if (overwrite && item.translation) {
        item.translation = '';
        item.elDst.className = 'para-dst';
        item.elDst.textContent = '';
        item.elRow.classList.remove('has-translation');
      }
    });
    if (!isTranslating) {
      const eligible = filterEligibleItems(snapshot.paragraphs);
      const restoredEligible = eligible.filter((x) => x.translation).length;
      if (restored > 0) {
        setStatus(t('pdfCacheRestored', [snapshot.title, String(restoredEligible || restored), String(eligible.length || snapshot.paragraphs.length)]));
      } else if (overwrite) {
        setStatus(t('pdfStatusLoaded', [snapshot.title, String(snapshot.pageCount), String(eligible.length || snapshot.paragraphs.length)]));
      }
      updateButtons();
      if (isFilterActive()) applySearchFilter();
    }
  } catch {
    /* 忽略缓存预热失败 */
  }
}

let docLoadSeq = 0;

async function loadPdfBuffer(buffer, title, { autoTranslate = false, loadSeq = ++docLoadSeq } = {}) {
  if (loadSeq !== docLoadSeq) return;
  setStatus(t('pdfParsing'));
  try {
    const parsed = await extractPdfText(buffer);
    if (loadSeq !== docLoadSeq) return;
    renderDocument(title, parsed);
    if (autoTranslate && docState?.paragraphs?.length) {
      runNodesTranslation(filterEligibleItems(docState.paragraphs));
    } else if (docState?.paragraphs?.length) {
      restoreCachedTranslations(docState);
    }
  } catch (err) {
    if (loadSeq !== docLoadSeq) return;
    setStatus(t('pdfErrParse', [err?.message || String(err)]), 'error');
    showToast(err?.message || String(err));
  }
}

async function loadPdfFromFile(file) {
  if (!file) return;
  const loadSeq = ++docLoadSeq;
  const buf = await file.arrayBuffer();
  if (loadSeq !== docLoadSeq) return;
  await loadPdfBuffer(buf, file.name || 'document.pdf', { autoTranslate: false, loadSeq });
}

async function loadPdfFromUrl(url, { autoTranslate = false } = {}) {
  const cleanUrl = String(url || '').trim();
  if (!cleanUrl) return;
  const loadSeq = ++docLoadSeq;
  $('urlInput').value = cleanUrl;
  setStatus(t('pdfDownloading'));

  let res;
  try {
    res = await fetch(cleanUrl, { credentials: 'include' });
  } catch {
    if (loadSeq !== docLoadSeq) return;
    try {
      res = await fetch(cleanUrl, { credentials: 'omit' });
    } catch (err) {
      if (loadSeq !== docLoadSeq) return;
      const hint = /^file:/i.test(cleanUrl) ? t('pdfErrFileUrl') : (err?.message || String(err));
      setStatus(t('pdfErrFetch', [hint]), 'error');
      showToast(hint);
      return;
    }
  }
  if (loadSeq !== docLoadSeq) return;

  if (!res.ok) {
    const msg = t('pdfErrHttp', [String(res.status)]);
    setStatus(msg, 'error');
    showToast(msg);
    return;
  }

  const ct = (res.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  if (ct && /^(text\/html|application\/json|text\/plain|image\/)/i.test(ct)) {
    const msg = t('pdfErrNotPdf', [ct]);
    setStatus(msg, 'warn');
    showToast(msg);
    return;
  }

  const buf = await res.arrayBuffer();
  if (loadSeq !== docLoadSeq) return;
  await loadPdfBuffer(buf, extractFilenameFromUrl(cleanUrl), { autoTranslate, loadSeq });
}

/* ------------------------------------------------------------------ */
/* 导出 Markdown 与搜索高亮                                             */
/* ------------------------------------------------------------------ */

function downloadMarkdown(items, heading, filename) {
  if (!items?.length) return;
  const onlyTranslation = $('viewMode').value === 'translation';
  const doneCount = items.filter((x) => Boolean(x.translation)).length;
  const lines = [
    `# ${heading}`,
    '',
    `> ${t('pdfExportMeta', [settings?.targetLang || '', String(doneCount), String(items.length)])}`,
    '',
  ];

  let currentPage = -1;
  for (const item of items) {
    if (item.page !== currentPage) {
      currentPage = item.page;
      lines.push(`## ${t('pdfPageNum', [String(currentPage)])}`, '');
    }
    if (onlyTranslation) {
      lines.push(item.translation || item.text, '');
    } else {
      lines.push(item.text, '');
      if (item.translation) {
        lines.push(`> ${item.translation.replace(/\n/g, '\n> ')}`, '');
      }
    }
  }

  const blob = new Blob([lines.join('\n')], { type: 'text/markdown;charset=utf-8' });
  const blobUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = blobUrl;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 2000);
  showToast(t('pdfExported'));
}

function exportMarkdown() {
  if (!docState?.paragraphs?.length) return;
  const baseName = docState.title.replace(/\.pdf$/i, '') || 'document';
  const items = isFilterActive() ? getVisibleEligibleItems() : filterEligibleItems(docState.paragraphs);
  downloadMarkdown(items, docState.title, `${baseName}.saya.md`);
}

/** 安全高亮关键词（纯 DOM 文本节点拼接，避免 innerHTML 风险） */
function renderHighlighted(el, text, queryLower) {
  if (!el) return;
  if (!queryLower || !text) {
    el.textContent = text || '';
    return;
  }
  const lower = text.toLowerCase();
  let idx = lower.indexOf(queryLower);
  if (idx === -1) {
    el.textContent = text;
    return;
  }
  el.textContent = '';
  let pos = 0;
  const qLen = queryLower.length;
  while (idx !== -1) {
    if (idx > pos) el.append(document.createTextNode(text.slice(pos, idx)));
    const mark = document.createElement('mark');
    mark.className = 'pdf-mark';
    mark.textContent = text.slice(idx, idx + qLen);
    el.append(mark);
    pos = idx + qLen;
    idx = lower.indexOf(queryLower, pos);
  }
  if (pos < text.length) el.append(document.createTextNode(text.slice(pos)));
}

function clearSearchActive() {
  for (const row of searchHitRows) row.classList.remove('search-active');
}

function applySearchFilter() {
  const countEl = $('searchCount');
  clearSearchActive();
  searchHitRows = [];
  searchHitIdx = -1;
  if (!docState?.paragraphs?.length) {
    if (countEl) countEl.textContent = '';
    return;
  }
  const q = ($('searchInput')?.value || '').trim().toLowerCase();
  const filter = $('statusFilter')?.value || 'all';
  if (!q && filter === 'all') {
    for (const p of docState.paragraphs) {
      p.elRow.hidden = false;
      p.elSrc.textContent = p.text;
      if (p.translation) p.elDst.textContent = p.translation;
    }
    for (const { card } of docState.pageCards || []) card.hidden = false;
    if (countEl) countEl.textContent = '';
    if ($('emptyFilter')) $('emptyFilter').hidden = true;
    updateButtons();
    return;
  }
  const eligibleSet = new Set(filterEligibleItems(docState.paragraphs));
  let matched = 0;
  for (const { card, items } of docState.pageCards || []) {
    let pageHits = 0;
    for (const item of items) {
      if (!eligibleSet.has(item)) {
        item.elRow.hidden = true;
        continue;
      }
      const statusOk = filter === 'all'
        || (filter === 'translated' && Boolean(item.translation))
        || (filter === 'untranslated' && !item.translation);
      const textOk = !q || item.text.toLowerCase().includes(q) || (item.translation || '').toLowerCase().includes(q);
      const hit = statusOk && textOk;
      item.elRow.hidden = !hit;
      if (hit) {
        pageHits++;
        matched++;
        searchHitRows.push(item.elRow);
        if (q) {
          renderHighlighted(item.elSrc, item.text, q);
          if (item.translation) renderHighlighted(item.elDst, item.translation, q);
        } else {
          item.elSrc.textContent = item.text;
          if (item.translation) item.elDst.textContent = item.translation;
        }
      }
    }
    card.hidden = pageHits === 0;
  }
  if (countEl) countEl.textContent = `${matched}/${eligibleSet.size || docState.paragraphs.length}`;
  if ($('emptyFilter')) $('emptyFilter').hidden = matched > 0;
  updateButtons();
}

/* ------------------------------------------------------------------ */
/* 初始化                                                              */
/* ------------------------------------------------------------------ */

async function init() {
  settings = await loadSettings();
  localizeDom();

  renderModelSelect();

  const langSelect = $('targetLang');
  if (![...langSelect.options].some((o) => o.value === settings.targetLang)) {
    const opt = document.createElement('option');
    opt.textContent = settings.targetLang;
    langSelect.append(opt);
  }
  langSelect.value = settings.targetLang;

  const applyViewMode = (mode) => {
    const valid = mode === 'translation' || mode === 'side' ? mode : 'bilingual';
    $('viewMode').value = valid;
    $('doc').classList.toggle('mode-translation', valid === 'translation');
    $('doc').classList.toggle('mode-side', valid === 'side');
    document.body.classList.toggle('layout-side', valid === 'side');
    try { localStorage.setItem('sayaPdfViewMode', valid); } catch { /* ignore */ }
  };

  const applyFontSize = (size) => {
    const valid = size === 'sm' || size === 'lg' ? size : 'md';
    if ($('fontSize')) $('fontSize').value = valid;
    $('doc').classList.remove('font-sm', 'font-md', 'font-lg');
    $('doc').classList.add(`font-${valid}`);
    try { localStorage.setItem('sayaPdfFontSize', valid); } catch { /* ignore */ }
  };

  let savedView = '';
  let savedFont = '';
  let savedSkipNoise = null;
  try {
    savedView = localStorage.getItem('sayaPdfViewMode') || '';
    savedFont = localStorage.getItem('sayaPdfFontSize') || '';
    savedSkipNoise = localStorage.getItem('sayaPdfSkipNoise');
  } catch { /* ignore */ }
  applyViewMode(savedView || (settings.displayMode === 'replace' ? 'translation' : 'bilingual'));
  applyFontSize(savedFont || 'md');
  if ($('skipNoise') && savedSkipNoise !== null) {
    $('skipNoise').checked = savedSkipNoise === '1';
  }

  const triggerFilePick = () => $('fileInput').click();
  $('openFile').addEventListener('click', triggerFilePick);
  $('dropPickBtn').addEventListener('click', triggerFilePick);
  $('fileInput').addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) loadPdfFromFile(file);
    e.target.value = '';
  });

  $('urlForm').addEventListener('submit', (e) => {
    e.preventDefault();
    loadPdfFromUrl($('urlInput').value, { autoTranslate: false });
  });

  $('modelSelect').addEventListener('change', async (e) => {
    const model = settings.models.find((m) => m.id === e.target.value);
    if (!model) return;
    await patchSettings({ activeModelId: model.id });
    showToast(t('pSwitchedTo', [describeActiveModel(settings)]));
    if (docState && !isTranslating) restoreCachedTranslations(docState, { overwrite: true });
  });

  $('targetLang').addEventListener('change', async (e) => {
    await patchSettings({ targetLang: e.target.value });
    if (docState && !isTranslating) restoreCachedTranslations(docState, { overwrite: true });
  });

  $('viewMode').addEventListener('change', (e) => applyViewMode(e.target.value));
  $('fontSize')?.addEventListener('change', (e) => applyFontSize(e.target.value));

  $('translateAll').addEventListener('click', () => {
    if (isTranslating) {
      cancelActiveTranslation();
      setStatus(t('pdfStopped'));
      return;
    }
    if (!docState?.paragraphs?.length) return;
    const scope = getVisibleEligibleItems();
    if (!scope.length) return;
    const allDone = scope.every((p) => Boolean(p.translation));
    const todo = allDone ? scope : scope.filter((p) => !p.translation);
    runNodesTranslation(todo, { bypassCache: allDone });
  });

  $('exportMd').addEventListener('click', exportMarkdown);
  $('printPdf')?.addEventListener('click', () => window.print());

  $('skipNoise')?.addEventListener('change', (e) => {
    $('doc').classList.toggle('skip-noise', e.target.checked);
    try { localStorage.setItem('sayaPdfSkipNoise', e.target.checked ? '1' : '0'); } catch { /* ignore */ }
    applySearchFilter();
    refreshIdleStatus();
  });

  $('statusFilter')?.addEventListener('change', applySearchFilter);
  $('searchInput')?.addEventListener('input', applySearchFilter);
  $('clearFilterBtn')?.addEventListener('click', () => {
    if ($('searchInput')) $('searchInput').value = '';
    if ($('statusFilter')) $('statusFilter').value = 'all';
    applySearchFilter();
  });
  $('searchInput')?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      if (!searchHitRows.length) return;
      clearSearchActive();
      searchHitIdx = e.shiftKey
        ? (searchHitIdx <= 0 ? searchHitRows.length - 1 : searchHitIdx - 1)
        : (searchHitIdx + 1) % searchHitRows.length;
      const target = searchHitRows[searchHitIdx];
      target.classList.add('search-active');
      target.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if ($('searchCount')) $('searchCount').textContent = `${searchHitIdx + 1}/${searchHitRows.length}`;
    } else if (e.key === 'Escape') {
      e.target.value = '';
      applySearchFilter();
      e.target.blur();
    }
  });

  $('pageJump').addEventListener('change', (e) => {
    const target = document.getElementById(e.target.value);
    target?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  });

  // 键盘导航：j / k 翻页，/ 聚焦搜索框，Esc 清空搜索
  document.addEventListener('keydown', (e) => {
    const tag = e.target?.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === '/' && docState?.paragraphs?.length) {
      e.preventDefault();
      $('searchInput')?.focus();
      return;
    }
    if (e.key === 'Escape' && isFilterActive()) {
      if ($('searchInput')) $('searchInput').value = '';
      if ($('statusFilter')) $('statusFilter').value = 'all';
      applySearchFilter();
      return;
    }
    if ((e.key === 'j' || e.key === 'k') && docState?.pageCards?.length) {
      const visibleCards = docState.pageCards.map((x) => x.card).filter((c) => !c.hidden);
      if (!visibleCards.length) return;
      const curIdx = visibleCards.findIndex((c) => c.getBoundingClientRect().top >= -40);
      const base = curIdx === -1 ? visibleCards.length - 1 : curIdx;
      const nextIdx = e.key === 'j'
        ? Math.min(visibleCards.length - 1, base + 1)
        : Math.max(0, base - 1);
      visibleCards[nextIdx]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
      if ($('pageJump') && visibleCards[nextIdx]?.id) $('pageJump').value = visibleCards[nextIdx].id;
    }
  });

  $('openOptions').addEventListener('click', () => {
    chrome.runtime.openOptionsPage();
  });

  let dragDepth = 0;
  window.addEventListener('dragenter', (e) => {
    e.preventDefault();
    dragDepth++;
    $('dragOverlay').hidden = false;
  });
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
  });
  window.addEventListener('dragleave', () => {
    dragDepth = Math.max(0, dragDepth - 1);
    if (dragDepth === 0) $('dragOverlay').hidden = true;
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    $('dragOverlay').hidden = true;
    const file = e.dataTransfer?.files?.[0];
    if (file) loadPdfFromFile(file);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local' || !changes.settings) return;
    settings = migrateSettings(changes.settings.newValue || {});
    renderModelSelect();
    if (settings.targetLang && ![...langSelect.options].some((o) => o.value === settings.targetLang)) {
      const opt = document.createElement('option');
      opt.value = settings.targetLang;
      opt.textContent = settings.targetLang;
      langSelect.append(opt);
    }
    if (settings.targetLang) langSelect.value = settings.targetLang;
    const statusEl = $('statusText');
    const cfg = resolveApiConfig(settings);
    if (statusEl?.classList.contains('warn') && cfg && isConfigReady(cfg)) {
      if (docState) {
        refreshIdleStatus();
      } else {
        setStatus(t('pdfStatusIdle'));
      }
    }
  });

  const params = new URLSearchParams(location.search);
  const initialUrl = params.get('url');
  const autoStart = params.get('auto') !== '0';
  if (initialUrl) {
    loadPdfFromUrl(initialUrl, { autoTranslate: autoStart });
  }
}

document.addEventListener('DOMContentLoaded', init);
