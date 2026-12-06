/**
 * 内容脚本 · 图片翻译模块：图片底板、重定位、翻译与渲染。
 * 依赖 window.__saya（content-core.js / content-ui.js 先加载）。
 */
(() => {
  'use strict';
  const S = window.__saya;
  if (!S) return;
  const { state, t, IS_TOP, request, loadSettings } = S;

  function collectImages() {
    if (!document.body) return [];
    const minSide = state.settings.imageMinSide;
    const maxCount = state.settings.imageMaxPerPage;
    const seen = new Set();
    const list = [];

    for (const img of document.images) {
      if (list.length >= maxCount) break;
      if (img.closest('#saya-translator-root, .saya-image-layer')) continue;

      const src = img.currentSrc || img.src;
      if (!src || /^blob:/i.test(src)) continue;      // blob 属于页面源，后台拿不到
      if (!/^(https?:|data:image\/)/i.test(src)) continue;
      if (seen.has(src)) continue;                    // 同一个图床地址只翻一次

      const rect = img.getBoundingClientRect();
      if (rect.width < minSide || rect.height < minSide) continue;

      const style = getComputedStyle(img);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue;
      if (img.naturalWidth && img.naturalWidth < minSide) continue; // 1px 占位图

      seen.add(src);
      // 只记元素，不记 rect：识别要花几十秒，期间用户可能滚动、页面可能 reflow，
      // 渲染时必须现读位置，否则整层会错位。
      list.push({ src, img });
    }
    return list;
  }

  let imageRepositionRaf = 0;
  let imageListenersBound = false;

  function applyBoxPosition(node, box, rect) {
    const left = rect.left + window.scrollX;
    const top = rect.top + window.scrollY;
    node.style.left = `${left + box.x * rect.width}px`;
    node.style.top = `${top + box.y * rect.height}px`;
    node.style.width = `${Math.max(10, box.w * rect.width)}px`;
    node.style.height = `${Math.max(10, box.h * rect.height)}px`;
    node.style.fontSize = `${Math.max(8, Math.min(22, box.h * rect.height * 0.62))}px`;
  }

  function repositionImageOverlays() {
    imageRepositionRaf = 0;
    if (!state.imageOverlays.length) return;
    for (const entry of state.imageOverlays) {
      const visible = entry.img?.isConnected;
      const rect = visible ? entry.img.getBoundingClientRect() : null;
      const valid = Boolean(rect && rect.width > 0 && rect.height > 0);
      for (const { node, box } of entry.items) {
        if (!valid) {
          node.style.display = 'none';
          continue;
        }
        node.style.display = '';
        applyBoxPosition(node, box, rect);
      }
    }
  }

  function scheduleImageReposition() {
    if (imageRepositionRaf || !state.imageOverlays.length) return;
    imageRepositionRaf = requestAnimationFrame(repositionImageOverlays);
  }

  function bindImageReposition() {
    if (imageListenersBound) return;
    imageListenersBound = true;
    window.addEventListener('resize', scheduleImageReposition, { passive: true });
    window.addEventListener('scroll', scheduleImageReposition, { capture: true, passive: true });
  }

  function unbindImageReposition() {
    if (!imageListenersBound) return;
    imageListenersBound = false;
    window.removeEventListener('resize', scheduleImageReposition);
    window.removeEventListener('scroll', scheduleImageReposition, true);
    if (imageRepositionRaf) {
      cancelAnimationFrame(imageRepositionRaf);
      imageRepositionRaf = 0;
    }
  }

  function ensureImageLayer() {
    if (state.imageLayer?.isConnected) return state.imageLayer;
    const layer = document.createElement('div');
    layer.className = 'saya-image-layer';
    (document.documentElement || document.body).appendChild(layer);
    state.imageLayer = layer;
    return layer;
  }

  function clearImageOverlays() {
    unbindImageReposition();
    state.imageOverlays = [];
    state.imageLayer?.remove();
    state.imageLayer = null;
    document.querySelectorAll('.saya-image-layer').forEach((node) => node.remove());
  }

  /** 把归一化坐标乘回图片在页面上的尺寸，盖在原文字上 */
  function renderImageResult(item, msg) {
    const img = item.img;
    if (!img?.isConnected) return; // 图被移出 DOM 了，画了也没意义
    const rect = img.getBoundingClientRect();
    if (!rect.width || !rect.height) return;

    const layer = ensureImageLayer();
    const overlayItems = [];

    for (const entry of msg.items || []) {
      const box = entry.box || { x: 0, y: 0, w: 1, h: 1 };
      const node = document.createElement('div');
      node.className = 'saya-image-box';
      node.setAttribute('translate', 'no');
      node.textContent = entry.translation;
      applyBoxPosition(node, box, rect);
      node.style.opacity = String(state.settings.imageOverlayOpacity);
      layer.appendChild(node);
      overlayItems.push({ node, box });
    }

    if (overlayItems.length) {
      state.imageOverlays.push({ img, items: overlayItems });
      bindImageReposition();
    }
  }

  async function translateImages({ force = false } = {}) {
    if (!IS_TOP) return;
    if (state.imageBusy) {
      S.toast(t('cToastImgBusy'));
      return;
    }

    // 先占位再 await：否则两次快速触发都能穿过上面的检查，同一批图被翻两遍
    state.imageBusy = true;
    let myRequestId = null;
    try {
      await loadSettings();
      if (!state.settings.imageTranslate && !force) {
        S.toast(t('cToastImgOff'), true);
        return;
      }

      const images = collectImages();
      if (!images.length) {
        S.toast(t('cToastImgNone'));
        return;
      }

      // 新一轮开始前清掉上一轮的底板，否则重复跑会一层压一层
      clearImageOverlays();

      let ok = 0;
      let failed = 0;
      let firstError = '';
      S.toast(t('cToastImgStart', [String(images.length)]));

      await request('translate-images', { images: images.map((item) => item.src), force: true }, {
        timeoutMs: 60000 * Math.min(8, images.length),
        onStart: (requestId) => {
          myRequestId = requestId;
          state.imageRequestId = requestId;
        },
        onImage: (msg) => {
          if (state.imageRequestId !== myRequestId) return;
          if (!msg.ok) {
            failed += 1;
            if (!firstError && msg.error) firstError = String(msg.error);
            return;
          }
          const item = images[msg.index];
          if (!item) return;
          renderImageResult(item, msg);
          ok += 1;
        },
      });
      if (state.imageRequestId !== myRequestId) return;
      if (failed) {
        const summary = ok === 0 && firstError
          ? t('cToastImgFailed', [firstError])
          : t('cToastImgDoneFailed', [String(ok), String(failed)]) + (firstError ? ` (${firstError})` : '');
        S.toast(summary, ok === 0);
      } else {
        S.toast(t('cToastImgDone', [String(ok)]));
      }
    } catch (err) {
      if (err?.name === 'AbortError') return; // 用户还原/取消，不用报错
      S.toast(t('cToastImgFailed', [String(err?.message || err)]), true);
    } finally {
      if (myRequestId === null || state.imageRequestId === myRequestId) {
        state.imageBusy = false;
        state.imageRequestId = null;
      }
    }
  }

  // 暴露给其他模块
  S.translateImages = translateImages;
  S.clearImageOverlays = clearImageOverlays;
})();
