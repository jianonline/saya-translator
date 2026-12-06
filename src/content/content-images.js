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

  const CLIP_OVERFLOWS = new Set(['hidden', 'scroll', 'auto', 'clip']);

  /** 计算 object-fit 下图片内容在元素盒内的实际绘制区域（视口坐标） */
  function getRenderedImageRect(img, rect) {
    const nw = img.naturalWidth;
    const nh = img.naturalHeight;
    if (!nw || !nh || !rect.width || !rect.height) return rect;

    const style = getComputedStyle(img);
    const fit = style.objectFit || 'fill';
    if (fit === 'fill') return rect;

    let drawW = rect.width;
    let drawH = rect.height;
    const imgRatio = nw / nh;
    const boxRatio = rect.width / rect.height;

    if (fit === 'contain' || (fit === 'scale-down' && (nw > rect.width || nh > rect.height))) {
      if (imgRatio > boxRatio) {
        drawW = rect.width;
        drawH = rect.width / imgRatio;
      } else {
        drawH = rect.height;
        drawW = rect.height * imgRatio;
      }
    } else if (fit === 'cover') {
      if (imgRatio > boxRatio) {
        drawH = rect.height;
        drawW = rect.height * imgRatio;
      } else {
        drawW = rect.width;
        drawH = rect.width / imgRatio;
      }
    } else if (fit === 'none' || fit === 'scale-down') {
      drawW = nw;
      drawH = nh;
    }

    const pos = String(style.objectPosition || '50% 50%').trim().split(/\s+/);
    const parseRatio = (token, axis) => {
      if (!token || token === 'center') return 0.5;
      if (token === 'left' || token === 'top') return 0;
      if (token === 'right' || token === 'bottom') return 1;
      if (token.endsWith('%')) {
        const pct = parseFloat(token);
        return Number.isFinite(pct) ? pct / 100 : 0.5;
      }
      if (token.endsWith('px')) {
        const px = parseFloat(token);
        const span = axis === 'x' ? rect.width - drawW : rect.height - drawH;
        if (Number.isFinite(px) && span !== 0) return px / span;
      }
      return 0.5;
    };

    const rx = parseRatio(pos[0], 'x');
    const ry = parseRatio(pos[1] ?? pos[0], 'y');
    const left = rect.left + (rect.width - drawW) * rx;
    const top = rect.top + (rect.height - drawH) * ry;
    return {
      left,
      top,
      right: left + drawW,
      bottom: top + drawH,
      width: drawW,
      height: drawH,
    };
  }

  /** 计算图片受祖先滚动/裁剪容器限制后的可见视口区域 */
  function getVisibleClipRect(img, baseRect) {
    let left = baseRect.left;
    let top = baseRect.top;
    let right = baseRect.right;
    let bottom = baseRect.bottom;

    let parent = img.parentElement;
    while (parent && parent !== document.documentElement) {
      const style = getComputedStyle(parent);
      if (
        CLIP_OVERFLOWS.has(style.overflow)
        || CLIP_OVERFLOWS.has(style.overflowX)
        || CLIP_OVERFLOWS.has(style.overflowY)
      ) {
        const pr = parent.getBoundingClientRect();
        left = Math.max(left, pr.left);
        top = Math.max(top, pr.top);
        right = Math.min(right, pr.right);
        bottom = Math.min(bottom, pr.bottom);
        if (right <= left || bottom <= top) return null;
      }
      parent = parent.parentElement;
    }
    return { left, top, right, bottom };
  }

  function applyBoxPosition(node, box, contentRect, clipRect) {
    const bx = contentRect.left + box.x * contentRect.width;
    const by = contentRect.top + box.y * contentRect.height;
    const bw = Math.max(10, box.w * contentRect.width);
    const bh = Math.max(10, box.h * contentRect.height);

    if (clipRect) {
      if (bx + bw <= clipRect.left || bx >= clipRect.right || by + bh <= clipRect.top || by >= clipRect.bottom) {
        node.style.display = 'none';
        return;
      }
      const cTop = Math.max(0, clipRect.top - by);
      const cRight = Math.max(0, bx + bw - clipRect.right);
      const cBottom = Math.max(0, by + bh - clipRect.bottom);
      const cLeft = Math.max(0, clipRect.left - bx);
      node.style.clipPath = (cTop || cRight || cBottom || cLeft)
        ? `inset(${cTop}px ${cRight}px ${cBottom}px ${cLeft}px)`
        : '';
    } else {
      node.style.clipPath = '';
    }

    node.style.display = '';
    node.style.left = `${bx + window.scrollX}px`;
    node.style.top = `${by + window.scrollY}px`;
    node.style.width = `${bw}px`;
    node.style.height = `${bh}px`;
    node.style.fontSize = `${Math.max(8, Math.min(22, bh * 0.62))}px`;
  }

  function repositionImageOverlays() {
    imageRepositionRaf = 0;
    if (!state.imageOverlays.length) return;
    for (const entry of state.imageOverlays) {
      const visible = entry.img?.isConnected;
      const rect = visible ? entry.img.getBoundingClientRect() : null;
      const valid = Boolean(rect && rect.width > 0 && rect.height > 0);
      const contentRect = valid ? getRenderedImageRect(entry.img, rect) : null;
      const clipRect = valid ? getVisibleClipRect(entry.img, rect) : null;
      for (const { node, box } of entry.items) {
        if (!valid || !clipRect) {
          node.style.display = 'none';
          continue;
        }
        applyBoxPosition(node, box, contentRect, clipRect);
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

    const contentRect = getRenderedImageRect(img, rect);
    const clipRect = getVisibleClipRect(img, rect);
    const layer = ensureImageLayer();
    const overlayItems = [];

    for (const entry of msg.items || []) {
      const box = entry.box || { x: 0, y: 0, w: 1, h: 1 };
      const node = document.createElement('div');
      node.className = 'saya-image-box';
      node.setAttribute('translate', 'no');
      node.textContent = entry.translation;
      if (clipRect) applyBoxPosition(node, box, contentRect, clipRect);
      else node.style.display = 'none';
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
