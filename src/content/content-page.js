/**
 * 内容脚本 · 整页翻译模块：收集文本单元、渲染、动态内容续翻、还原、消息入口与启动。
 * 依赖 window.__saya（content-core.js / content-ui.js / content-images.js 先加载）。
 */
(() => {
  'use strict';
  const S = window.__saya;
  if (!S) return;
  const { state, t, IS_TOP, MAX_NODES, SKIP_TAGS, loadSettings, request, abortRequest, toast, hideBubble, onMouseUp, onMouseDown, findEditableTarget, translateEditable, translateSelection, translateImages, clearImageOverlays } = S;

  // 重复注入时不重复启动（防止事件监听叠加）
  if (window.__sayaBooted) return;
  window.__sayaBooted = true;

  const BLOCK_TAGS = new Set([
    'P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
    'BLOCKQUOTE', 'DT', 'DD', 'FIGCAPTION', 'CAPTION', 'TD', 'TH', 'SUMMARY',
    'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'ASIDE', 'NAV',
    'UL', 'OL', 'DL', 'TABLE', 'THEAD', 'TBODY', 'TFOOT', 'TR', 'FIGURE',
    'FORM', 'FIELDSET', 'DETAILS', 'ADDRESS',
  ]);

  const INLINE_CODE_TAGS = new Set(['CODE', 'KBD', 'SAMP', 'VAR']);

  const LINK_SELECTOR = 'a, [role="link"]';
  const NON_TEXT_INLINE_SELECTOR = 'img, svg, button, input, select, textarea, video, audio, canvas, iframe, object, embed';

  const SKIP_ELEMENT_SELECTOR = '[contenteditable="true"], [translate="no"], [aria-hidden="true"], .notranslate, .saya-translation, #saya-translator-root';

  function isMeaningfulText(text) {
    if (!text) return false;
    const trimmed = text.trim();
    if (trimmed.length < 2) return false;
    if (/^[\s\d\p{P}\p{S}]+$/u.test(trimmed)) return false;
    return true;
  }

  /** 轻量目标语言启发式判断：避免在双语站或评论区把本身已是目标语言的段落重复送去翻译 */
  function isAlreadyTargetLang(text, targetLang) {
    if (!text || !targetLang) return false;
    const han = (text.match(/[\u4e00-\u9fff]/g) || []).length;
    const kana = (text.match(/[\u3040-\u30ff]/g) || []).length;
    const hangul = (text.match(/[\uac00-\ud7af]/g) || []).length;
    const latin = (text.match(/[A-Za-z]/g) || []).length;
    const total = han + kana + hangul + latin;
    if (total < 4) return false;

    const docLang = String(document.documentElement?.lang || '').toLowerCase();
    if (targetLang === '简体中文') {
      // 繁体中文站点允许繁转简，不跳过
      if (/^zh-(tw|hk|mo|hant)/i.test(docLang)) return false;
      return kana === 0 && hangul === 0 && han / total >= 0.8;
    }
    if (targetLang === '繁體中文') {
      if (/^zh-(cn|sg|hans)/i.test(docLang)) return false;
      return kana === 0 && hangul === 0 && han / total >= 0.8;
    }
    if (targetLang === '日本語') {
      return kana >= 2 && hangul === 0 && (han + kana) / total >= 0.75;
    }
    if (targetLang === '한국어') {
      return hangul / total >= 0.7;
    }
    // 不对 English 使用纯拉丁字母占比跳过：法/德/西/意/葡/印尼语均以 ASCII 拉丁为主，按占比会误跳过
    return false;
  }

  /** 按块级段落收集可翻译单元：[{ kind: 'block', el, text } | { kind: 'text', node, text }] */
  function collectTranslationUnits(roots = null, maxCount = MAX_NODES) {
    if (!document.body) return [];
    const units = [];
    const visibilityCache = new WeakMap();

    const isElementVisible = (el) => {
      if (visibilityCache.has(el)) return visibilityCache.get(el);
      const style = getComputedStyle(el);
      // `display: contents` 没有自己的布局盒，getClientRects() 会是空数组，
      // 但它的子节点仍正常显示（GitHub Releases 的 rails-partial 就使用该布局）。
      const rects = el.getClientRects();
      const hasLayoutBox = rects.length > 0;
      const isDisplayContents = style.display === 'contents';
      // 跳过 .sr-only / .visually-hidden 等屏幕阅读器隐藏文案
      const isScreenReaderOnly = !isDisplayContents && (
        style.clip === 'rect(0px, 0px, 0px, 0px)'
        || style.clipPath === 'inset(50%)'
        || (
          (style.overflow === 'hidden' || style.overflow === 'clip')
          && hasLayoutBox
          && rects[0].width <= 1
          && rects[0].height <= 1
        )
      );
      const ok = style.display !== 'none'
        && style.visibility !== 'hidden'
        && style.opacity !== '0'
        && !isScreenReaderOnly
        && (hasLayoutBox || isDisplayContents);
      visibilityCache.set(el, ok);
      return ok;
    };

    const isSkippedElement = (el) => {
      if (!el || el.nodeType !== Node.ELEMENT_NODE) return true;
      if (SKIP_TAGS.has(el.tagName)) return true;
      if (el.isContentEditable) return true;
      if (el.matches?.(SKIP_ELEMENT_SELECTOR)) return true;
      return false;
    };

    /** 动态局部扫描时校验祖先链，防止把 <pre><code> / contenteditable / .notranslate 内的新增节点误当普通文本 */
    const hasSkippedAncestor = (el) => {
      let cur = el?.parentElement;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        if (isSkippedElement(cur)) return true;
        cur = cur.parentElement;
      }
      return false;
    };

    /** 判断子树里是否存在任何非跳过的块级子元素（WeakMap 记忆化，避免深层嵌套 DOM 上 O(depth×N) 重复扫描） */
    const blockDescCache = new WeakMap();
    const hasBlockDescendant = (el) => {
      if (blockDescCache.has(el)) return blockDescCache.get(el);
      let found = false;
      for (const child of el.children) {
        if (isSkippedElement(child)) continue;
        if (BLOCK_TAGS.has(child.tagName) || hasBlockDescendant(child)) {
          found = true;
          break;
        }
      }
      blockDescCache.set(el, found);
      return found;
    };

    /**
     * 提取叶子块级元素的完整可读文本：
     *  - 保留行内 <a>/<strong>/<em>/<code>，让整句作为一个语义单元翻译
     *  - 但如果块内所有文字都在 <code>/<kbd>/<samp>/<var> 里（纯代码块），返回空串跳过
     */
    const extractBlockText = (root) => {
      let full = '';
      let nonCode = '';

      const walk = (node, insideCode) => {
        if (node.nodeType === Node.TEXT_NODE) {
          const val = node.nodeValue || '';
          full += val;
          if (!insideCode) nonCode += val;
          return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        const tag = node.tagName;
        const isInlineCode = INLINE_CODE_TAGS.has(tag);
        if (!isInlineCode && isSkippedElement(node)) return;
        if (!isElementVisible(node)) return;
        if (tag === 'BR') {
          full += '\n';
          if (!insideCode) nonCode += '\n';
          return;
        }
        for (const child of node.childNodes) {
          walk(child, insideCode || isInlineCode);
        }
      };

      walk(root, false);
      if (!isMeaningfulText(nonCode)) return '';
      return full.replace(/[ \t\r\n]+/g, ' ').trim();
    };

    const LAYOUT_DISPLAYS = new Set(['flex', 'inline-flex', 'grid', 'inline-grid']);

    const isLayoutContainer = (el) => {
      if (el.children.length <= 1) return false;
      if (el.tagName === 'NAV' || el.tagName === 'HEADER') return true;
      return LAYOUT_DISPLAYS.has(getComputedStyle(el).display);
    };

    /** 判断块内是否仅包含单个链接（且链接外没有实质文本），如 <h3><a href="...">标题</a></h3> */
    const findSoleLink = (el) => {
      const links = el.querySelectorAll(LINK_SELECTOR);
      if (links.length !== 1) return null;
      const link = links[0];
      if (isSkippedElement(link) || !isElementVisible(link)) return null;
      let outside = '';
      const walk = (node) => {
        if (node === link) return;
        if (node.nodeType === Node.TEXT_NODE) {
          outside += node.nodeValue || '';
          return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        if (isSkippedElement(node) || !isElementVisible(node)) return;
        for (const child of node.childNodes) walk(child);
      };
      walk(el);
      return isMeaningfulText(outside) ? null : link;
    };

    const visit = (el, shadowDepth = 0) => {
      if (units.length >= maxCount) return;
      if (isSkippedElement(el)) return;
      if (el !== document.body && !isElementVisible(el)) return;

      // 穿透开放的 Shadow DOM（Web Components 站点如 Reddit/YouTube/Lit 文档），受控深度防无限递归
      if (el.shadowRoot && shadowDepth < 4 && el.id !== 'saya-translator-root') {
        for (const sChild of el.shadowRoot.childNodes) {
          if (units.length >= maxCount) return;
          if (sChild.nodeType === Node.ELEMENT_NODE) visit(sChild, shadowDepth + 1);
        }
      }

      // 叶子块级元素（内部没有嵌套块级子元素，且不是多子项 flex/grid/nav 布局栏）：整块作为一个翻译单元
      if (
        el !== document.body
        && BLOCK_TAGS.has(el.tagName)
        && !hasBlockDescendant(el)
        && !isLayoutContainer(el)
      ) {
        const hasLinks = Boolean(el.querySelector(LINK_SELECTOR));
        const hasNonTextInline = Boolean(el.querySelector(NON_TEXT_INLINE_SELECTOR));
        // 直接替换模式下，含链接或图片/按钮/表单等交互媒体元素的块不能整体替换成纯文本 span，
        // 改为向下递归到各 TextNode 原位替换 nodeValue，无损保留交互元素与事件监听。
        if ((hasLinks || hasNonTextInline) && state.settings.displayMode === 'replace') {
          // 落入下方子节点遍历
        } else {
          // 双语模式下，若整个块只是包裹单个链接，则把译文挂到该 <a> 内部，让译文行同样可点击
          const targetEl = hasLinks ? (findSoleLink(el) || el) : el;
          // SPA 复用 DOM 节点时正文可能已切换，若已译块内容改变则移除陈旧译文并重新入队
          if (targetEl.__sayaApplied && targetEl.__sayaSourceText && !targetEl.__sayaPending) {
            const currentText = extractBlockText(targetEl);
            if (currentText && currentText !== targetEl.__sayaSourceText) {
              if (targetEl.__sayaSpan?.isConnected) targetEl.__sayaSpan.remove();
              delete targetEl.__sayaApplied;
              delete targetEl.__sayaSourceText;
              delete targetEl.__sayaSpan;
            }
          }
          if (!targetEl.__sayaApplied && !targetEl.__sayaPending && !targetEl.__sayaObserved) {
            const text = extractBlockText(targetEl);
            if (isMeaningfulText(text) && !isAlreadyTargetLang(text, state.settings.targetLang)) {
              units.push({ kind: 'block', el: targetEl, text });
            }
          }
          return;
        }
      }

      // 混合容器（如 <li>标题 <ul>...</ul></li> 或 <div>散落文本 <p>...</p></div>）：
      // 子元素继续递归，直接挂在容器下的散落文本节点降级为 text 单元，不漏翻
      for (const child of el.childNodes) {
        if (units.length >= maxCount) return;
        if (child.nodeType === Node.TEXT_NODE) {
          if (child.__sayaApplied || child.__sayaPending || child.__sayaObserved) continue;
          const text = (child.nodeValue || '').replace(/\s+/g, ' ').trim();
          if (isMeaningfulText(text) && !isAlreadyTargetLang(text, state.settings.targetLang) && isElementVisible(el)) {
            units.push({ kind: 'text', node: child, text });
          }
        } else if (child.nodeType === Node.ELEMENT_NODE) {
          visit(child, shadowDepth);
        }
      }
    };

    const startRoots = Array.isArray(roots) && roots.length ? roots : [document.body];
    for (const root of startRoots) {
      if (units.length >= maxCount) break;
      if (!root?.isConnected) continue;
      if (root !== document.body && hasSkippedAncestor(root)) continue;
      visit(root, 0);
    }

    // 视口优先排序：当前屏幕内可见的段落最先翻译，其次下方临近段落，最后上方已滚过的段落
    const vh = window.innerHeight || 800;
    const ranked = units.map((unit, order) => {
      const target = unit.kind === 'block' ? unit.el : unit.node.parentElement;
      let dist = vh * 10;
      if (target) {
        const rect = target.getBoundingClientRect();
        if (rect.bottom >= 0 && rect.top <= vh) dist = 0;
        else if (rect.top > vh) dist = rect.top - vh;
        else dist = -rect.bottom + vh * 2;
      }
      return { unit, dist, order };
    });
    ranked.sort((a, b) => (a.dist - b.dist) || (a.order - b.order));
    return ranked.map((r) => r.unit);
  }

  function unitTargetNode(unit) {
    return unit.kind === 'block' ? unit.el : unit.node;
  }

  /** 页面 CSS 无法穿透 Shadow DOM，在 ShadowRoot 内插入译文时补齐极简内联样式 */
  function styleIfInShadow(span, anchor, isBlock) {
    if (typeof ShadowRoot !== 'function' || !(anchor?.getRootNode?.() instanceof ShadowRoot)) return;
    if (isBlock) {
      span.style.cssText = 'display:block;margin-top:0.35em;padding-left:0.65em;border-left:2px solid rgba(124,92,255,0.55);opacity:0.92;line-height:1.6;white-space:pre-wrap;word-break:break-word;';
    } else {
      span.style.cssText = 'border-bottom:1px dashed rgba(124,92,255,0.55);';
    }
  }

  function applyResults(units, results) {
    for (const { index, text, model } of results) {
      const unit = units[index];
      if (!unit || !text) continue;

      try {
        if (unit.kind === 'block') {
          const el = unit.el;
          if (!el || !el.isConnected || el.__sayaApplied) continue;
          delete el.__sayaPending;

          if (state.settings.displayMode === 'replace') {
            // 仅含单个 TextNode 的块直接原地改写 nodeValue，避免搬移节点导致 React/Vue 卸载时报 removeChild 错
            if (el.childNodes.length === 1 && el.firstChild?.nodeType === Node.TEXT_NODE) {
              const textNode = el.firstChild;
              const original = textNode.nodeValue || '';
              const lead = /^\s/.test(original) ? ' ' : '';
              const trail = /\s$/.test(original) ? ' ' : '';
              textNode.nodeValue = lead + text + trail;
              el.__sayaApplied = true;
              el.__sayaOriginalText = unit.text;
              state.applied.push({ kind: 'block-text', mode: 'replace', el, node: textNode, original });
            } else {
              // 含多个行内子元素时用 DocumentFragment 暂存原始子节点，还原时可无损保留事件监听
              const originalFragment = document.createDocumentFragment();
              while (el.firstChild) originalFragment.appendChild(el.firstChild);
              const span = document.createElement('span');
              span.className = 'saya-translation-replace';
              span.setAttribute('translate', 'no');
              if (model) span.dataset.sayaModel = model;
              span.textContent = text;
              span.__sayaOriginalText = unit.text;
              el.appendChild(span);
              el.__sayaApplied = true;
              state.applied.push({ kind: 'block', mode: 'replace', el, span, originalFragment });
            }
          } else {
            // 追加为最后一个子节点，避免修改原有 TextNode 导致 React/Vue 水合或卸载报错
            const span = document.createElement('span');
            span.className = 'saya-translation saya-translation-block';
            span.setAttribute('translate', 'no');
            if (model) span.dataset.sayaModel = model;
            span.textContent = text;
            styleIfInShadow(span, el, true);
            // 横向 flex 容器（如单子项 flex 卡片或 flex 导航链接）需允许换行并占满整行，避免译文横向挤压原文
            const cs = getComputedStyle(el);
            if ((cs.display === 'flex' || cs.display === 'inline-flex') && !cs.flexDirection.startsWith('column')) {
              span.style.flexBasis = '100%';
              if (cs.flexWrap === 'nowrap') {
                if (el.__sayaPrevFlexWrap === undefined) el.__sayaPrevFlexWrap = el.style.flexWrap;
                el.style.flexWrap = 'wrap';
              }
            }
            el.appendChild(span);
            el.__sayaApplied = true;
            el.__sayaSourceText = unit.text;
            el.__sayaSpan = span;
            state.applied.push({ kind: 'block', mode: 'bilingual', el, span });
          }
        } else {
          const node = unit.node;
          if (!node || !node.isConnected || node.__sayaApplied) continue;
          delete node.__sayaPending;

          if (state.settings.displayMode === 'replace') {
            const original = node.nodeValue || '';
            const lead = /^\s/.test(original) ? ' ' : '';
            const trail = /\s$/.test(original) ? ' ' : '';
            node.nodeValue = lead + text + trail;
            node.__sayaApplied = true;
            node.__sayaOriginalText = unit.text;
            state.applied.push({ kind: 'text', mode: 'replace', node, original });
          } else {
            if (!node.parentNode) continue;
            const span = document.createElement('span');
            span.className = 'saya-translation';
            span.setAttribute('translate', 'no');
            if (model) span.dataset.sayaModel = model;
            span.textContent = ' ' + text;
            styleIfInShadow(span, node.parentNode, false);
            node.parentNode.insertBefore(span, node.nextSibling);
            node.__sayaApplied = true;
            state.applied.push({ kind: 'text', mode: 'bilingual', node, span });
          }
        }
      } catch {
        // SPA 框架在异步翻译期间可能已经卸载了节点，忽略即可
      }
    }
  }

  /* ================================================================== */
  /* 动态内容自动续翻（MutationObserver + IntersectionObserver 两级联动） */
  /* ================================================================== */

  const MAX_DYNAMIC_NODES = 3000;
  const OWN_NODE_SELECTOR = '.saya-translation, .saya-translation-replace, #saya-translator-root, .saya-image-layer';

  const dynamic = {
    mutationObserver: null,
    intersectionObserver: null,
    pendingRoots: new Set(),
    observedTargets: new Map(), // Element -> Set<unit>
    queuedUnits: [],
    mutationTimer: null,
    queueTimer: null,
    translatedCount: 0,
    consecutiveFails: 0,
    lastHref: location.href,
    visibilityBound: false,
  };

  /** SPA 站内切页后重置动态续翻计数，避免长驻单页应用触顶停摆 */
  function syncDynamicHref() {
    if (dynamic.lastHref === location.href) return;
    dynamic.lastHref = location.href;
    dynamic.translatedCount = 0;
    dynamic.consecutiveFails = 0;
    state.cacheHits = 0;
  }

  function isOwnNode(node) {
    if (!node) return false;
    const el = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    return Boolean(el && (el.matches?.(OWN_NODE_SELECTOR) || el.closest?.(OWN_NODE_SELECTOR)));
  }

  /** 剔除已被其他候选节点包含的后代，避免重复扫描同一棵子树 */
  function pruneNestedRoots(rootSet) {
    const list = [...rootSet].filter((el) => el?.isConnected && !isOwnNode(el));
    if (list.length <= 1) return list;
    return list.filter((el) => !list.some((other) => other !== el && other.contains(el)));
  }

  /** 清理虚拟滚动场景下已脱离文档的观察项，防止 observedTargets 持续增长 */
  function pruneDetachedObserved() {
    if (!dynamic.observedTargets.size) return;
    for (const [el, set] of dynamic.observedTargets) {
      if (el.isConnected) continue;
      dynamic.intersectionObserver?.unobserve(el);
      for (const unit of set) {
        const target = unitTargetNode(unit);
        if (target) delete target.__sayaObserved;
      }
      dynamic.observedTargets.delete(el);
    }
  }

  function isNearViewport(el, margin = 400) {
    if (!el?.isConnected) return false;
    const rect = el.getBoundingClientRect();
    const vh = window.innerHeight || 800;
    return rect.bottom >= -margin && rect.top <= vh + margin;
  }

  function enqueueDynamicUnit(unit) {
    const target = unitTargetNode(unit);
    if (!target) return;
    delete target.__sayaObserved;
    if (!target.isConnected || target.__sayaApplied || target.__sayaPending) return;
    target.__sayaPending = true;
    dynamic.queuedUnits.push(unit);
    scheduleDrainDynamicQueue();
  }

  function scheduleDrainDynamicQueue() {
    if (dynamic.queueTimer || !state.pageActive) return;
    dynamic.queueTimer = setTimeout(() => {
      dynamic.queueTimer = null;
      drainDynamicQueue();
    }, 180);
  }

  async function drainDynamicQueue() {
    if (!state.pageActive || state.blocked || !state.settings.dynamicTranslate) return;
    if (state.busy || document.hidden) return;
    if (!dynamic.queuedUnits.length) return;
    syncDynamicHref();
    if (dynamic.translatedCount >= MAX_DYNAMIC_NODES) {
      stopDynamicObserver();
      return;
    }

    const budget = Math.min(200, MAX_DYNAMIC_NODES - dynamic.translatedCount);
    const batch = [];
    while (dynamic.queuedUnits.length && batch.length < budget) {
      const unit = dynamic.queuedUnits.shift();
      const target = unitTargetNode(unit);
      if (!target || !target.isConnected || target.__sayaApplied) {
        if (target) delete target.__sayaPending;
        continue;
      }
      batch.push(unit);
    }
    if (!batch.length) return;

    dynamic.translatedCount += batch.length;
    const result = await runTranslationBatch(batch, { silent: true, epoch: state.pageEpoch });
    if (result.ok) {
      dynamic.consecutiveFails = 0;
    } else if (!result.aborted) {
      dynamic.consecutiveFails += 1;
      if (dynamic.consecutiveFails >= 2) {
        stopDynamicObserver();
        if (result.error) toast(t('cErrTranslate', [result.error]), true);
      }
    }
  }

  function flushPendingRoots() {
    dynamic.mutationTimer = null;
    if (!state.pageActive || state.blocked || !state.settings.dynamicTranslate) {
      dynamic.pendingRoots.clear();
      return;
    }
    syncDynamicHref();
    if (dynamic.translatedCount >= MAX_DYNAMIC_NODES) {
      stopDynamicObserver();
      return;
    }

    pruneDetachedObserved();

    const roots = pruneNestedRoots(dynamic.pendingRoots);
    dynamic.pendingRoots.clear();
    if (!roots.length) return;

    const remaining = Math.max(0, MAX_DYNAMIC_NODES - dynamic.translatedCount);
    if (!remaining) return;

    const units = collectTranslationUnits(roots, Math.min(300, remaining));
    if (!units.length) return;

    for (const unit of units) {
      const observeEl = unit.kind === 'block' ? unit.el : unit.node.parentElement;
      const target = unitTargetNode(unit);
      if (!observeEl || !observeEl.isConnected || !target) continue;

      if (!dynamic.intersectionObserver || isNearViewport(observeEl, 400)) {
        enqueueDynamicUnit(unit);
      } else {
        target.__sayaObserved = true;
        let set = dynamic.observedTargets.get(observeEl);
        if (!set) {
          set = new Set();
          dynamic.observedTargets.set(observeEl, set);
          dynamic.intersectionObserver.observe(observeEl);
        }
        set.add(unit);
      }
    }
  }

  function onDynamicVisibilityChange() {
    if (!document.hidden && state.pageActive) {
      if (dynamic.pendingRoots.size) flushPendingRoots();
      if (dynamic.queuedUnits.length) drainDynamicQueue();
    }
  }

  function scheduleDynamicScan(root) {
    if (!state.pageActive || state.blocked || !state.settings.dynamicTranslate) return;
    if (!root || !root.isConnected || isOwnNode(root)) return;
    dynamic.pendingRoots.add(root);
    if (!dynamic.mutationTimer) {
      dynamic.mutationTimer = setTimeout(flushPendingRoots, 450);
    }
  }

  /** <details> 展开或 Tab/折叠面板点击切显时，低频补扫新露出区域（已有 __sayaApplied 自动跳过） */
  function onDynamicToggle(event) {
    const target = event.target;
    if (target?.tagName === 'DETAILS' && target.open) {
      scheduleDynamicScan(target);
    }
  }

  function onDynamicRevealClick(event) {
    if (!state.pageActive || state.blocked || !state.settings.dynamicTranslate) return;
    const target = event.target;
    if (isOwnNode(target)) return;
    // 只响应明确控制显隐的 Tab/折叠控件，避免任意普通按钮点击触发全页重扫
    const trigger = target?.closest?.('[role="tab"], [aria-expanded], [aria-controls]');
    if (!trigger) return;
    const controlsId = trigger.getAttribute?.('aria-controls');
    const controlled = controlsId ? document.getElementById(controlsId) : null;
    const fallbackContainer = trigger.closest?.('[role="tabpanel"], section, article, main') || trigger.parentElement;
    if (controlled || fallbackContainer) scheduleDynamicScan(controlled || fallbackContainer);
  }

  function startDynamicObserver() {
    if (!IS_TOP || !document.body || state.blocked || !state.settings.dynamicTranslate) return;
    if (dynamic.mutationObserver) return;
    dynamic.lastHref = location.href;

    if (typeof IntersectionObserver === 'function') {
      dynamic.intersectionObserver = new IntersectionObserver(
        (entries) => {
          for (const entry of entries) {
            if (!entry.isIntersecting) continue;
            const el = entry.target;
            dynamic.intersectionObserver?.unobserve(el);
            const set = dynamic.observedTargets.get(el);
            dynamic.observedTargets.delete(el);
            if (!set) continue;
            for (const unit of set) enqueueDynamicUnit(unit);
          }
        },
        { rootMargin: '400px 0px', threshold: 0 }
      );
    }

    dynamic.mutationObserver = new MutationObserver((mutations) => {
      if (!state.pageActive || state.blocked || !state.settings.dynamicTranslate) return;
      let added = false;
      for (const m of mutations) {
        if (m.type !== 'childList' || !m.addedNodes.length) continue;
        if (isOwnNode(m.target)) continue;
        for (const node of m.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE) {
            if (isOwnNode(node) || SKIP_TAGS.has(node.tagName)) continue;
            dynamic.pendingRoots.add(node);
            added = true;
          } else if (node.nodeType === Node.TEXT_NODE && m.target?.nodeType === Node.ELEMENT_NODE) {
            if (SKIP_TAGS.has(m.target.tagName)) continue;
            if (isMeaningfulText(node.nodeValue)) {
              dynamic.pendingRoots.add(m.target);
              added = true;
            }
          }
        }
      }
      if (added && !dynamic.mutationTimer) {
        dynamic.mutationTimer = setTimeout(flushPendingRoots, 600);
      }
    });

    dynamic.mutationObserver.observe(document.body, { childList: true, subtree: true });

    if (!dynamic.visibilityBound) {
      dynamic.visibilityBound = true;
      document.addEventListener('visibilitychange', onDynamicVisibilityChange);
      document.addEventListener('toggle', onDynamicToggle, true);
      document.addEventListener('click', onDynamicRevealClick, true);
    }
  }

  function stopDynamicObserver() {
    if (dynamic.mutationObserver) {
      dynamic.mutationObserver.disconnect();
      dynamic.mutationObserver = null;
    }
    if (dynamic.intersectionObserver) {
      dynamic.intersectionObserver.disconnect();
      dynamic.intersectionObserver = null;
    }
    clearTimeout(dynamic.mutationTimer);
    dynamic.mutationTimer = null;
    clearTimeout(dynamic.queueTimer);
    dynamic.queueTimer = null;
    dynamic.pendingRoots.clear();
    for (const set of dynamic.observedTargets.values()) {
      for (const unit of set) {
        const target = unitTargetNode(unit);
        if (target) {
          delete target.__sayaPending;
          delete target.__sayaObserved;
        }
      }
    }
    dynamic.observedTargets.clear();
    for (const unit of dynamic.queuedUnits) {
      const target = unitTargetNode(unit);
      if (target) delete target.__sayaPending;
    }
    dynamic.queuedUnits = [];
    dynamic.translatedCount = 0;
    dynamic.consecutiveFails = 0;
    if (dynamic.visibilityBound) {
      dynamic.visibilityBound = false;
      document.removeEventListener('visibilitychange', onDynamicVisibilityChange);
      document.removeEventListener('toggle', onDynamicToggle, true);
      document.removeEventListener('click', onDynamicRevealClick, true);
    }
  }

  function restorePage() {
    // 作废进行中的整页任务：之后到达的 chunk 会被世代号丢掉
    state.pageEpoch++;
    state.pageActive = false;
    stopDynamicObserver();
    if (state.pageRequestId != null) abortRequest(state.pageRequestId);
    if (state.imageRequestId != null) abortRequest(state.imageRequestId);
    clearImageOverlays();
    S.hideOrigTip?.();
    state.busy = false;
    state.imageBusy = false;

    for (const unit of state.nodes) {
      const target = unitTargetNode(unit);
      if (target) delete target.__sayaPending;
    }

    for (const item of state.applied) {
      try {
        if (item.kind === 'block-text') {
          if (item.node?.isConnected) item.node.nodeValue = item.original;
          if (item.el) {
            delete item.el.__sayaApplied;
            delete item.el.__sayaOriginalText;
          }
        } else if (item.kind === 'block') {
          if (item.mode === 'replace') {
            // 仅当译文节点仍在原位时才还原 originalFragment，避免 SPA 已重绘节点时把旧内容重复追加回去
            if (item.el?.isConnected && item.span?.isConnected && item.span.parentNode === item.el) {
              item.el.removeChild(item.span);
              item.el.appendChild(item.originalFragment);
            }
          } else if (item.span?.isConnected && item.span.parentNode) {
            item.span.parentNode.removeChild(item.span);
          }
          if (item.el) {
            if (item.el.__sayaPrevFlexWrap !== undefined) {
              item.el.style.flexWrap = item.el.__sayaPrevFlexWrap;
              delete item.el.__sayaPrevFlexWrap;
            }
            delete item.el.__sayaApplied;
            delete item.el.__sayaSourceText;
            delete item.el.__sayaSpan;
            delete item.el.__sayaOriginalText;
          }
        } else {
          if (item.mode === 'replace') {
            if (item.node?.isConnected) item.node.nodeValue = item.original;
          } else if (item.span?.isConnected && item.span.parentNode) {
            item.span.parentNode.removeChild(item.span);
          }
          if (item.node) {
            delete item.node.__sayaApplied;
            delete item.node.__sayaOriginalText;
          }
        }
      } catch {
        /* 节点已被页面框架移除 */
      }
    }
    state.applied = [];
    state.nodes = [];
    state.cacheHits = 0;
  }

  async function runTranslationBatch(units, { silent = false, epoch, bypassCache = false } = {}) {
    state.busy = true;
    state.nodes = units;
    for (const unit of units) {
      const target = unitTargetNode(unit);
      if (target) target.__sayaPending = true;
    }

    const texts = units.map((u) => u.text);
    let done = 0;
    let hadLowCoverage = false;
    if (!silent) toast(t('cToastStart', [String(texts.length)]));

    try {
      const payload = bypassCache ? { texts, bypassCache: true } : { texts };
      await request('translate-nodes', payload, {
        onStart: (requestId) => {
          state.pageRequestId = requestId;
        },
        onChunk: (results) => {
          if (epoch !== state.pageEpoch) return; // 已被「还原」废弃
          done += results.length;
          for (const r of results) if (r.cached) state.cacheHits = (state.cacheHits || 0) + 1;
          applyResults(units, results);
          if (!silent) toast(t('cToastProgress', [String(done), String(texts.length)]));
        },
        onWarning: () => {
          if (epoch !== state.pageEpoch) return;
          // 先记账，待本轮结束合并展示，避免被紧随其后的进度 Toast 瞬间覆盖
          hadLowCoverage = true;
        },
      });
      if (epoch === state.pageEpoch) {
        if (!silent) {
          const doneMsg = t('cToastDone', [String(done), String(texts.length)]);
          toast(hadLowCoverage ? `${doneMsg} · ${t('cToastLowCoverage')}` : doneMsg, hadLowCoverage);
        } else if (hadLowCoverage) {
          toast(t('cToastLowCoverage'), true);
        }
      }
      return { ok: true };
    } catch (err) {
      if (epoch !== state.pageEpoch || err?.name === 'AbortError') {
        return { ok: false, aborted: true };
      }
      const message = String(err?.message || err);
      if (!silent) toast(t('cErrTranslate', [message]), true);
      return { ok: false, error: message };
    } finally {
      for (const unit of units) {
        const target = unitTargetNode(unit);
        if (target) delete target.__sayaPending;
      }
      if (epoch === state.pageEpoch) {
        state.busy = false;
        state.pageRequestId = null;
        state.nodes = [];
        if (state.pageActive && dynamic.queuedUnits.length && !document.hidden) {
          scheduleDrainDynamicQueue();
        }
      }
    }
  }

  async function translatePage({ retranslate = false } = {}) {
    if (!IS_TOP) return;
    await ensureReady();
    if (state.blocked) {
      toast(t('cToastBlocked'), true);
      return;
    }
    if (state.busy) {
      toast(t('cToastBusy'));
      return;
    }
    if (retranslate && countConnectedApplied() > 0) {
      restorePage();
    }

    // 已经插入译文的块/节点不再送一次，否则第二次点会重复请求、还显示假的完成数
    const units = collectTranslationUnits();
    if (!units.length) {
      toast(countConnectedApplied() > 0 ? t('cToastAlready') : t('cToastEmptyPage'));
      return;
    }

    const epoch = ++state.pageEpoch;
    state.pageActive = true;
    const result = await runTranslationBatch(units, { silent: false, epoch, bypassCache: retranslate });
    if (epoch === state.pageEpoch) {
      if (result.ok) {
        if (state.settings.dynamicTranslate) startDynamicObserver();
        // 文本先落地，图片慢一点；开关关着就完全不动
        if (state.settings.imageTranslate) translateImages().catch(() => {});
      } else if (countConnectedApplied() === 0) {
        state.pageActive = false;
      }
    }
  }

  /** 清理 SPA 切页后已脱离文档的旧记录，返回当前页仍存活的已翻译条目数 */
  function countConnectedApplied() {
    if (!state.applied.length) return 0;
    const alive = state.applied.filter((item) => (
      item.kind === 'block'
        ? Boolean(item.span?.isConnected || (item.mode === 'replace' && item.el?.isConnected))
        : Boolean(item.span?.isConnected || (item.mode === 'replace' && item.node?.isConnected))
    ));
    if (alive.length !== state.applied.length) state.applied = alive;
    return alive.length;
  }

  async function togglePage() {
    if (state.busy || countConnectedApplied() > 0) {
      restorePage();
      toast(t('cToastRestored'));
    } else {
      await translatePage();
    }
  }

  /* ================================================================== */
  /* 消息入口                                                            */
  /* ================================================================== */

  chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
    if (!msg || typeof msg.type !== 'string') return undefined;

    if (msg.type === 'ping') {
      sendResponse({ ok: true, top: IS_TOP, blocked: state.blocked });
      return undefined;
    }

    if (state.blocked) {
      // 站点在禁用名单里：所有操作静默拒绝，只在顶层提示一次
      if (IS_TOP && msg.type !== 'page:status') toast(t('cToastBlocked'), true);
      sendResponse({ ok: false, blocked: true });
      return undefined;
    }

    if (msg.type === 'translate-selection') {
      // 快捷键会被广播到所有 frame：没有选区的 frame 一律安静退出，
      // 否则每个 iframe 都会弹一次「先选中文字」并建一份无用的 Shadow DOM。
      // 优先取页面内实时选区（保留多段换行），仅当选区已清空时回退使用 Chrome 右键菜单展平后的 msg.text。
      const liveSel = window.getSelection()?.toString().trim() || '';
      const text = (liveSel || msg.text || '').trim();
      if (!text) {
        if (IS_TOP && window.length === 0) toast(t('cToastSelectText'), true);
        sendResponse({ ok: false });
        return undefined;
      }
      translateSelection(text).catch(() => {});
      sendResponse({ ok: true });
      return undefined;
    }

    if (msg.type === 'translate-page') {
      if (!IS_TOP) {
        sendResponse({ ok: false });
        return undefined;
      }
      // 立即回包，popup 不用干等整页翻完
      translatePage({ retranslate: msg.retranslate === true }).catch(() => {});
      sendResponse({ ok: true });
      return undefined;
    }

    if (msg.type === 'restore-page') {
      if (IS_TOP) restorePage();
      sendResponse({ ok: true });
      return undefined;
    }

    if (msg.type === 'translate-images') {
      if (!IS_TOP) {
        sendResponse({ ok: false });
        return undefined;
      }
      ensureReady().then(() => {
        if (state.blocked) {
          toast(t('cToastBlocked'), true);
          return;
        }
        return translateImages({ force: true });
      }).catch(() => {});
      sendResponse({ ok: true });
      return undefined;
    }

    if (msg.type === 'toggle-page') {
      if (!IS_TOP) {
        sendResponse({ ok: false });
        return undefined;
      }
      togglePage().catch(() => {});
      sendResponse({ ok: true });
      return undefined;
    }

    if (msg.type === 'page:status') {
      const translated = countConnectedApplied();
      sendResponse({ ok: true, translated, cacheHits: Math.min(state.cacheHits || 0, translated), busy: state.busy });
      return undefined;
    }

    return undefined;
  });

  /* ================================================================== */
  /* 启动                                                                */
  /* ================================================================== */

  const settingsReady = loadSettings();

  let listenersBound = false;
  function bindPageListeners() {
    if (listenersBound) return;
    listenersBound = true;
    document.addEventListener('mouseup', onMouseUp, true);
    document.addEventListener('mousedown', (e) => {
      S.hideOrigTip?.();
      onMouseDown(e);
    }, true);
    document.addEventListener('mouseover', (e) => S.onHoverMouseOver?.(e), true);
    document.addEventListener('mouseout', (e) => S.onHoverMouseOut?.(e), true);
    document.addEventListener('keydown', (e) => {
      if (state.blocked) return;
      if (e.key === 'Escape') {
        hideBubble();
        S.hideOrigTip?.();
        if (state.ui && !state.ui.panel.hidden) {
          state.ui.panel.hidden = true;
          abortRequest(state.selectionRequestId);
        }
        if (state.inputRequestId != null) {
          abortRequest(state.inputRequestId);
        }
        return;
      }
      if (
        state.settings.inputTranslate
        && e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey
        && e.key === 'Enter' && !e.isComposing
      ) {
        const target = e.composedPath?.()[0] || e.target;
        const editable = findEditableTarget(target);
        if (editable) {
          e.preventDefault();
          e.stopPropagation();
          translateEditable(editable).catch(() => {});
        }
      }
    }, true);
    window.addEventListener('scroll', () => {
      hideBubble();
      S.hideOrigTip?.();
    }, true);
  }

  /** 设置页或 Popup 修改站点规则后，已打开标签页即时响应禁用/解除禁用与自动翻译状态 */
  async function syncPageRules() {
    let decision = null;
    try {
      decision = await chrome.runtime.sendMessage({
        type: 'rules:decide',
        url: location.href,
        lang: document.documentElement.lang || '',
      });
    } catch {
      return;
    }
    if (!decision) return;
    const nextBlocked = decision.blocked === true;
    const nextAuto = decision.autoTranslate === true;
    const wasAuto = state.autoTranslate;
    state.autoTranslate = nextAuto;

    if (nextBlocked !== state.blocked) {
      state.blocked = nextBlocked;
      if (nextBlocked) {
        hideBubble();
        S.hideOrigTip?.();
        if (state.ui && !state.ui.panel.hidden) state.ui.panel.hidden = true;
        if (state.selectionRequestId != null) abortRequest(state.selectionRequestId);
        if (state.inputRequestId != null) abortRequest(state.inputRequestId);
        if (IS_TOP) restorePage();
      } else {
        bindPageListeners();
      }
      S.syncSubtitles?.();
    }

    if (!state.blocked && nextAuto && !wasAuto && IS_TOP && !state.busy && countConnectedApplied() === 0) {
      translatePage().catch(() => {});
    }
  }

  async function boot() {
    let decision = { blocked: false, autoTranslate: false };
    try {
      decision = await chrome.runtime.sendMessage({
        type: 'rules:decide',
        url: location.href,
        lang: document.documentElement.lang || '',
      }) || decision;
    } catch {
      /* 后台还没醒或扩展刚更新，按「不拦、不自动」处理 */
    }

    state.blocked = decision.blocked === true;
    state.autoTranslate = decision.autoTranslate === true;

    // 禁用站点：连 UI 都不建，用户不会被打扰
    if (state.blocked) return;

    bindPageListeners();

    // 命中「自动翻译」规则：等页面稍微稳一点再动手，别和站点自己的渲染抢
    if (state.autoTranslate && IS_TOP) {
      setTimeout(() => {
        if (!state.blocked && state.autoTranslate && !state.applied.length && !state.busy) translatePage().catch(() => {});
      }, 800);
    }
  }

  const bootReady = boot();

  async function ensureReady() {
    await Promise.all([settingsReady, bootReady]);
  }
  // 暴露给其他模块调用的生命周期接口
  S.ensureReady = ensureReady;
  S.startDynamicObserver = startDynamicObserver;
  S.stopDynamicObserver = stopDynamicObserver;
  S.restorePage = restorePage;
  S.syncPageRules = syncPageRules;
})();
