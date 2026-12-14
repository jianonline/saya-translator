/**
 * 内容脚本 · 图片翻译模块：图片底板、重定位、翻译与渲染。
 * 依赖 window.__saya（content-core.js / content-ui.js 先加载）。
 */
(() => {
  'use strict';
  const S = window.__saya;
  if (!S) return;
  const { state, t, IS_TOP, request, loadSettings } = S;

  const BLOB_MAX_SIDE = 1280;

  /** 将同源 blob: 图片在页面侧转为 data:image/jpeg，供后台多模态模型读取 */
  function blobImageToDataUrl(img) {
    try {
      const nw = img.naturalWidth;
      const nh = img.naturalHeight;
      if (!nw || !nh) return '';
      const scale = Math.min(1, BLOB_MAX_SIDE / Math.max(nw, nh));
      const w = Math.max(1, Math.round(nw * scale));
      const h = Math.max(1, Math.round(nh * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      if (!ctx) return '';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);
      return canvas.toDataURL('image/jpeg', 0.85);
    } catch {
      // 跨域污染的画布无法导出，安全跳过
      return '';
    }
  }

  function collectImages() {
    if (!document.body) return [];
    const minSide = state.settings.imageMinSide;
    const maxCount = state.settings.imageMaxPerPage;
    const byKey = new Map();
    const list = [];

    for (const img of document.images) {
      if (img.closest('#saya-translator-root, .saya-image-layer')) continue;

      const rawSrc = img.currentSrc || img.src;
      if (!rawSrc) continue;
      const isBlob = /^blob:/i.test(rawSrc);
      if (!isBlob && !/^(https?:|data:image\/)/i.test(rawSrc)) continue;

      const rect = img.getBoundingClientRect();
      if (rect.width < minSide || rect.height < minSide) continue;

      const style = getComputedStyle(img);
      if (style.display === 'none' || style.visibility === 'hidden' || style.opacity === '0') continue;
      if ((img.naturalWidth && img.naturalWidth < minSide) || (img.naturalHeight && img.naturalHeight < minSide)) continue; // 1px 占位图或细分隔线

      // 相同 URL 的多张图共用一次翻译请求，结果复用贴到所有元素上
      const existing = byKey.get(rawSrc);
      if (existing) {
        existing.imgs.push(img);
        continue;
      }

      if (list.length >= maxCount) continue;

      let sendSrc = rawSrc;
      if (isBlob) {
        sendSrc = blobImageToDataUrl(img);
        if (!sendSrc) continue;
      }

      // 只记元素，不记 rect：识别要花几十秒，期间用户可能滚动、页面可能 reflow，
      // 渲染时必须现读位置，否则整层会错位。
      const entry = { src: sendSrc, imgs: [img] };
      byKey.set(rawSrc, entry);
      list.push(entry);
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
      const clipX = CLIP_OVERFLOWS.has(style.overflowX);
      const clipY = CLIP_OVERFLOWS.has(style.overflowY);
      if (clipX || clipY) {
        const pr = parent.getBoundingClientRect();
        if (clipX) {
          left = Math.max(left, pr.left);
          right = Math.min(right, pr.right);
        }
        if (clipY && !(parent === document.body && style.overflowY === 'clip')) {
          top = Math.max(top, pr.top);
          bottom = Math.min(bottom, pr.bottom);
        }
        if (right <= left || bottom <= top) return null;
      }
      parent = parent.parentElement;
    }
    return { left, top, right, bottom };
  }

  /** 根据底板尺寸与译文长度估算初始字号，并按实际溢出情况做小步收缩防截断 */
  function fitBoxFontSize(node, bw, bh) {
    const text = node.textContent || '';
    const cjk = (text.match(/[\u4e00-\u9fff\u3040-\u30ff\uac00-\ud7af]/g) || []).length;
    const weightedLen = Math.max(1, text.length + cjk * 0.8);
    // 估算面积容字量，避免多行段落或长译文按 bh*0.62 渲染时被截断
    const areaEstimate = Math.sqrt((bw * bh) / (weightedLen * 0.72));
    let size = Math.max(8, Math.min(22, bh * 0.62, areaEstimate));
    node.style.fontSize = `${size.toFixed(1)}px`;

    if (node.isConnected && node.clientHeight > 0 && node.clientWidth > 0) {
      let guard = 0;
      while (size > 8 && guard < 6 && (node.scrollHeight > node.clientHeight + 1 || node.scrollWidth > node.clientWidth + 1)) {
        size = Math.max(8, size * 0.84);
        node.style.fontSize = `${size.toFixed(1)}px`;
        guard++;
      }
    }
  }

  function applyBoxPosition(node, box, contentRect, clipRect) {
    const bx = contentRect.left + box.x * contentRect.width;
    const by = contentRect.top + box.y * contentRect.height;
    const bw = Math.max(10, box.w * contentRect.width);
    const bh = Math.max(10, box.h * contentRect.height);

    if (clipRect) {
      if (bx + bw <= clipRect.left || bx >= clipRect.right || by + bh <= clipRect.top || by >= clipRect.bottom) {
        node.classList.add('saya-hidden');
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

    node.classList.remove('saya-hidden');
    node.style.left = `${bx + window.scrollX}px`;
    node.style.top = `${by + window.scrollY}px`;
    node.style.width = `${bw}px`;
    node.style.height = `${bh}px`;
    const fitKey = `${Math.round(bw)}x${Math.round(bh)}`;
    if (node.__sayaFitKey !== fitKey) {
      node.__sayaFitKey = fitKey;
      fitBoxFontSize(node, bw, bh);
    }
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
          node.classList.add('saya-hidden');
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

  /** 把归一化坐标乘回图片在页面上的尺寸，盖在原文字上（同一 URL 的所有元素复用同一结果） */
  function renderImageResult(item, msg) {
    const imgs = Array.isArray(item.imgs) ? item.imgs : (item.img ? [item.img] : []);
    const layer = ensureImageLayer();

    for (const img of imgs) {
      if (!img?.isConnected) continue; // 图被移出 DOM 了，画了也没意义
      const rect = img.getBoundingClientRect();
      if (!rect.width || !rect.height) continue;

      const contentRect = getRenderedImageRect(img, rect);
      const clipRect = getVisibleClipRect(img, rect);
      const overlayItems = [];

      for (const entry of msg.items || []) {
        const box = entry.box || { x: 0, y: 0, w: 1, h: 1 };
        const node = document.createElement('div');
        node.className = 'saya-image-box';
        node.setAttribute('translate', 'no');
        node.textContent = entry.translation;
        node.style.opacity = String(state.settings.imageOverlayOpacity);
        layer.appendChild(node);
        if (clipRect) applyBoxPosition(node, box, contentRect, clipRect);
        else node.classList.add('saya-hidden');
        overlayItems.push({ node, box });
      }

      if (overlayItems.length) {
        state.imageOverlays.push({ img, items: overlayItems });
        bindImageReposition();
      }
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
      if (myRequestId === null || state.imageRequestId === myRequestId || state.imageRequestId === null) {
        state.imageBusy = false;
        state.imageRequestId = null;
      }
    }
  }

  function updateImageOverlayOpacity() {
    const val = String(state.settings.imageOverlayOpacity);
    for (const entry of state.imageOverlays) {
      for (const { node } of entry.items) {
        if (node?.isConnected) node.style.opacity = val;
      }
    }
  }

  // 暴露给其他模块
  S.translateImages = translateImages;
  S.clearImageOverlays = clearImageOverlays;
  S.updateImageOverlayOpacity = updateImageOverlayOpacity;
})();
