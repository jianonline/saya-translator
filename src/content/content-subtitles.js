/**
 * 内容脚本 · YouTube 视频双语字幕模块。
 * 监听 YouTube 播放器原生字幕轨道（.ytp-caption-segment），
 * 在播放器底部叠加无闪烁双语译文条，并在右侧控制栏提供一键开关。
 * 依赖 window.__saya（content-core.js 先加载）。
 */
(() => {
  'use strict';
  const S = window.__saya;
  if (!S) return;
  if (!/(^|\.)youtube(?:-nocookie)?\.com$/i.test(location.hostname)) return;
  if (window.__sayaSubtitlesLoaded) return;
  window.__sayaSubtitlesLoaded = true;

  const { state, t, request, abortRequest } = S;

  const MAX_CUE_CACHE = 500;
  const cueCache = new Map(); // `${targetLang}\0${source}` -> translation

  let playerEl = null;
  let overlayEl = null;
  let toggleBtn = null;
  let captionObserver = null;
  let observedTarget = null;
  let resizeObserver = null;
  let resizeTarget = null;
  let mountObserver = null;
  let debounceTimer = null;
  let hideTimer = null;
  let lastCaption = '';
  let lastTargetLang = '';
  let lastCacheSig = '';
  let activeReqId = null;

  function isShortsRoute() {
    return /^\/shorts(\/|$)/i.test(location.pathname || '');
  }

  function isLikelyTargetLang(text, targetLang) {
    if (!text || !targetLang) return false;
    const han = (text.match(/[\u4e00-\u9fff]/g) || []).length;
    const kana = (text.match(/[\u3040-\u30ff]/g) || []).length;
    const hangul = (text.match(/[\uac00-\ud7af]/g) || []).length;
    const latin = (text.match(/[A-Za-z]/g) || []).length;
    const total = han + kana + hangul + latin;
    if (total < 4) return false;
    if (targetLang === '简体中文' || targetLang === '繁體中文') return kana === 0 && hangul === 0 && han / total >= 0.8;
    if (targetLang === '日本語') return kana >= 2 && hangul === 0 && (han + kana) / total >= 0.75;
    if (targetLang === '한국어') return hangul / total >= 0.7;
    return false;
  }

  function cacheGet(key) {
    if (!cueCache.has(key)) return null;
    const val = cueCache.get(key);
    cueCache.delete(key);
    cueCache.set(key, val);
    return val;
  }

  function cacheSet(key, val) {
    if (cueCache.has(key)) cueCache.delete(key);
    cueCache.set(key, val);
    if (cueCache.size > MAX_CUE_CACHE) {
      const oldest = cueCache.keys().next().value;
      if (oldest !== undefined) cueCache.delete(oldest);
    }
  }

  function hideOverlay() {
    clearTimeout(hideTimer);
    if (overlayEl) {
      overlayEl.textContent = '';
      overlayEl.classList.remove('visible', 'loading');
      overlayEl.style.removeProperty('bottom');
    }
  }

  /** 动态避让 YouTube 原生多行字幕框，防止译文条与原生字幕重叠 */
  function applyNativeVisibility() {
    if (!playerEl) return;
    const hideNative = Boolean(
      state.settings.subtitleTranslate
      && !state.blocked
      && !isShortsRoute()
      && state.settings.subtitleMode === 'replace'
    );
    playerEl.classList.toggle('saya-yt-hide-native', hideNative);
  }

  function positionOverlayAboveNative() {
    if (!overlayEl || !playerEl) return;
    if (playerEl.classList.contains('saya-yt-hide-native')) {
      overlayEl.style.removeProperty('bottom');
      return;
    }
    const nativeWin = playerEl.querySelector('.ytp-caption-window-bottom, .caption-window');
    if (!nativeWin) {
      overlayEl.style.removeProperty('bottom');
      return;
    }
    const pRect = playerEl.getBoundingClientRect();
    const cRect = nativeWin.getBoundingClientRect();
    if (pRect.height > 120 && cRect.height > 0 && cRect.top > pRect.top && cRect.bottom <= pRect.bottom + 8) {
      const desired = Math.round(pRect.bottom - cRect.top + 8);
      const maxBottom = Math.round(pRect.height * 0.48);
      if (desired >= 24 && desired <= maxBottom) {
        overlayEl.style.setProperty('bottom', `${desired}px`, 'important');
        return;
      }
    }
    overlayEl.style.removeProperty('bottom');
  }

  function showOverlay(text) {
    if (!overlayEl || !text) return;
    clearTimeout(hideTimer);
    overlayEl.textContent = text;
    positionOverlayAboveNative();
    overlayEl.classList.remove('loading');
    overlayEl.classList.add('visible');
  }

  function readCaptionText() {
    if (!playerEl) return '';
    const segments = playerEl.querySelectorAll('.ytp-caption-segment');
    if (!segments.length) return '';
    const parts = [];
    for (const seg of segments) {
      const txt = (seg.textContent || '').replace(/\s+/g, ' ').trim();
      if (txt) parts.push(txt);
    }
    return parts.join(' ').trim();
  }

  function cancelPendingCue() {
    if (activeReqId != null) {
      abortRequest(activeReqId);
      activeReqId = null;
    }
  }

  async function translateCue(caption, retried = false) {
    if (!caption || state.blocked || !state.settings.subtitleTranslate || isShortsRoute()) {
      hideOverlay();
      return;
    }
    const targetLang = state.settings.targetLang || '简体中文';
    if (isLikelyTargetLang(caption, targetLang)) {
      hideOverlay();
      return;
    }

    const key = `${targetLang}\0${caption}`;
    const hit = cacheGet(key);
    if (hit) {
      showOverlay(hit);
      return;
    }

    cancelPendingCue();
    let myReqId = null;
    try {
      const translated = await request('translate-text', { text: caption, stream: false }, {
        onStart: (id) => {
          myReqId = id;
          activeReqId = id;
        },
      });
      if (activeReqId !== myReqId) return;
      activeReqId = null;
      const out = String(translated || '').trim();
      if (out) {
        cacheSet(key, out);
        // 仅当字幕仍停留在当前句（或为其扩展前缀）时展示，防止过期译文闪烁
        const cur = readCaptionText();
        if (cur && (cur === caption || cur.startsWith(caption))) {
          showOverlay(out);
        }
      }
    } catch (err) {
      if (activeReqId === myReqId) activeReqId = null;
      // MV3 Service Worker 休眠导致首次字幕断连时静默重连重试 1 次
      const isDisconnect = err?.name !== 'AbortError' && /断开|disconnect|connection|port/i.test(String(err?.message || ''));
      if (!retried && isDisconnect && readCaptionText() === caption) {
        translateCue(caption, true);
      }
    }
  }

  function onCaptionMutation() {
    if (state.blocked || !state.settings.subtitleTranslate || isShortsRoute() || playerEl?.classList?.contains('ad-showing')) {
      clearTimeout(debounceTimer);
      cancelPendingCue();
      lastCaption = '';
      hideOverlay();
      return;
    }
    if (playerEl && (!toggleBtn || !toggleBtn.isConnected)) {
      ensurePlayerUi();
    }
    const caption = readCaptionText();
    if (!caption) {
      lastCaption = '';
      clearTimeout(debounceTimer);
      cancelPendingCue();
      // 短暂延迟隐藏，避免相邻两句字幕切换瞬间闪烁
      clearTimeout(hideTimer);
      hideTimer = setTimeout(() => {
        if (!readCaptionText()) hideOverlay();
      }, 260);
      return;
    }
    if (caption === lastCaption) return;
    const prev = lastCaption;
    lastCaption = caption;

    const targetLang = state.settings.targetLang || '简体中文';
    const hit = cacheGet(`${targetLang}\0${caption}`);
    if (hit) {
      clearTimeout(debounceTimer);
      showOverlay(hit);
      return;
    }

    // 渐进式自动字幕逐词追加时防抖 180ms；新句子或句末标点时更快触发
    const isProgressive = prev && caption.startsWith(prev);
    const endsSentence = /[.!?。！？]$/.test(caption);
    const delay = isProgressive && !endsSentence ? 180 : 60;

    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      translateCue(caption);
    }, delay);
  }

  function updateToggleButton() {
    if (!toggleBtn) return;
    toggleBtn.hidden = Boolean(state.blocked);
    const on = Boolean(state.settings.subtitleTranslate) && !state.blocked;
    const isReplace = on && state.settings.subtitleMode === 'replace';
    const modeLabel = isReplace ? t('pdfOnlyTranslation') : t('pBilingual');
    toggleBtn.classList.toggle('saya-yt-active', on);
    toggleBtn.classList.toggle('saya-yt-replace', isReplace);
    toggleBtn.setAttribute('aria-pressed', String(on));
    toggleBtn.title = on ? t('ytSubOnTitle', [modeLabel]) : t('ytSubOffTitle');
  }

  async function toggleSubtitleMode() {
    if (state.blocked) return;
    const nextMode = state.settings.subtitleMode === 'replace' ? 'bilingual' : 'replace';
    state.settings.subtitleMode = nextMode;
    const shouldEnable = !state.settings.subtitleTranslate;
    if (shouldEnable) state.settings.subtitleTranslate = true;
    applyNativeVisibility();
    positionOverlayAboveNative();
    updateToggleButton();
    if (shouldEnable) {
      lastCaption = '';
      onCaptionMutation();
    }
    const modeLabel = nextMode === 'replace' ? t('pdfOnlyTranslation') : t('pBilingual');
    S.toast?.(`${t('oSubtitleMode')}：${modeLabel}`);
    try {
      const stored = await chrome.storage.local.get('settings');
      const cur = stored?.settings || {};
      await chrome.storage.local.set({ settings: { ...cur, subtitleTranslate: true, subtitleMode: nextMode } });
    } catch {
      /* ignore */
    }
  }

  function attachCaptionObserver(player) {
    const target = player.querySelector('.ytp-caption-window-container') || player;
    if (!captionObserver || observedTarget !== target || !target.isConnected) {
      if (captionObserver) captionObserver.disconnect();
      observedTarget = target;
      captionObserver = new MutationObserver(onCaptionMutation);
      captionObserver.observe(target, { childList: true, subtree: true, characterData: true });
    }
    if (typeof ResizeObserver === 'function' && (!resizeObserver || resizeTarget !== player)) {
      if (resizeObserver) resizeObserver.disconnect();
      resizeTarget = player;
      resizeObserver = new ResizeObserver(() => {
        if (overlayEl?.classList.contains('visible')) positionOverlayAboveNative();
      });
      resizeObserver.observe(player);
    }
  }

  function ensurePlayerUi() {
    if (isShortsRoute()) {
      applyNativeVisibility();
      hideOverlay();
      return false;
    }
    const player = document.getElementById('movie_player');
    if (!player) return false;
    if (playerEl === player && overlayEl?.isConnected && toggleBtn?.isConnected) {
      attachCaptionObserver(player);
      applyNativeVisibility();
      updateToggleButton();
      return true;
    }

    playerEl = player;
    if (overlayEl?.isConnected) overlayEl.remove();
    overlayEl = document.createElement('div');
    overlayEl.className = 'saya-yt-sub';
    overlayEl.setAttribute('translate', 'no');
    player.appendChild(overlayEl);

    const controls = player.querySelector('.ytp-right-controls');
    if (controls && !controls.querySelector('.saya-yt-btn')) {
      toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'ytp-button saya-yt-btn';
      toggleBtn.textContent = t('cBubbleLabel');
      toggleBtn.addEventListener('click', async (e) => {
        if (state.blocked) return;
        if (e.altKey) {
          e.preventDefault();
          e.stopPropagation();
          await toggleSubtitleMode();
          return;
        }
        const nextVal = !state.settings.subtitleTranslate;
        state.settings.subtitleTranslate = nextVal;
        applyNativeVisibility();
        updateToggleButton();
        if (!nextVal) {
          clearTimeout(debounceTimer);
          cancelPendingCue();
          hideOverlay();
        } else {
          lastCaption = '';
          onCaptionMutation();
        }
        try {
          const stored = await chrome.storage.local.get('settings');
          const cur = stored?.settings || {};
          await chrome.storage.local.set({ settings: { ...cur, subtitleTranslate: nextVal } });
        } catch {
          /* ignore */
        }
      });
      toggleBtn.addEventListener('contextmenu', async (e) => {
        e.preventDefault();
        e.stopPropagation();
        await toggleSubtitleMode();
      });
      controls.insertBefore(toggleBtn, controls.firstChild);
    } else {
      toggleBtn = controls?.querySelector('.saya-yt-btn') || null;
    }

    applyNativeVisibility();
    updateToggleButton();
    attachCaptionObserver(player);
    if (mountObserver) {
      mountObserver.disconnect();
      mountObserver = null;
    }
    onCaptionMutation();
    return true;
  }

  function syncSubtitles() {
    applyNativeVisibility();
    updateToggleButton();
    if (state.blocked || !state.settings.subtitleTranslate || isShortsRoute()) {
      clearTimeout(debounceTimer);
      cancelPendingCue();
      hideOverlay();
      return;
    }
    if (!ensurePlayerUi()) return;
    const curLang = state.settings.targetLang || '简体中文';
    const curSig = state.settings.subtitleCacheSig || '';
    const sigChanged = Boolean(lastCacheSig && lastCacheSig !== curSig);
    if (sigChanged) cueCache.clear();
    lastCacheSig = curSig;
    const langChanged = Boolean(lastTargetLang && lastTargetLang !== curLang);
    lastTargetLang = curLang;
    if ((langChanged || sigChanged) && overlayEl?.classList.contains('visible')) {
      overlayEl.classList.add('loading');
    }
    lastCaption = '';
    onCaptionMutation();
  }

  function startMountObserver() {
    if (mountObserver || isShortsRoute() || !document.body) return;
    mountObserver = new MutationObserver(() => {
      if (ensurePlayerUi()) {
        mountObserver?.disconnect();
        mountObserver = null;
      }
    });
    mountObserver.observe(document.body, { childList: true, subtree: true });
  }

  async function boot() {
    // 等待设置与站点规则就绪后再挂载，避免禁用站点或关闭字幕开关时首帧误触发请求
    await S.ensureReady?.();
    if (!ensurePlayerUi()) startMountObserver();
    document.addEventListener('fullscreenchange', () => {
      setTimeout(() => {
        ensurePlayerUi();
        if (overlayEl?.classList.contains('visible')) positionOverlayAboveNative();
      }, 120);
    });
    window.addEventListener('yt-navigate-start', () => {
      clearTimeout(debounceTimer);
      cancelPendingCue();
      lastCaption = '';
      hideOverlay();
    });
    window.addEventListener('yt-navigate-finish', () => {
      clearTimeout(debounceTimer);
      cancelPendingCue();
      lastCaption = '';
      hideOverlay();
      setTimeout(() => {
        if (!ensurePlayerUi()) startMountObserver();
      }, 300);
    });
  }

  S.syncSubtitles = syncSubtitles;
  boot();
})();
