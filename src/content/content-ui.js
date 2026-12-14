/**
 * 内容脚本 · UI 模块：Shadow DOM 面板/气泡/提示、划词翻译、输入框 Alt+Enter。
 * 依赖 window.__saya（content-core.js 先加载）。
 */
(() => {
  'use strict';
  const S = window.__saya;
  if (!S) return;
  const { state, t, IS_TOP, MAX_SELECTION, request, abortRequest } = S;

  function ensureUI() {
    if (state.ui) return state.ui;

    const host = document.createElement('div');
    host.id = 'saya-translator-root';
    host.style.cssText = [
      'all: initial',
      'position: fixed',
      'inset: 0',
      'width: 100%',
      'height: 100%',
      'z-index: 2147483647',
      'pointer-events: none',
      'display: block',
    ].join(' !important;') + ' !important;';

    const shadow = host.attachShadow({ mode: 'open' });
    shadow.innerHTML = `
      <style>
        :host { all: initial; }
        * { box-sizing: border-box; margin: 0; padding: 0; }
        [hidden] { display: none !important; }

        .bubble {
          position: fixed;
          width: 38px;
          height: 38px;
          border-radius: 50%;
          display: flex;
          align-items: center;
          justify-content: center;
          background: linear-gradient(135deg, #7c5cff 0%, #38aaff 100%);
          color: #fff;
          font: 700 18px/1 "Segoe UI", "Microsoft YaHei", sans-serif;
          box-shadow: 0 6px 18px rgba(80, 70, 200, .35);
          cursor: pointer;
          pointer-events: auto;
          user-select: none;
          transition: transform .12s ease;
        }
        .bubble:hover { transform: scale(1.08); }
        .bubble:active { transform: scale(.94); }

        .panel {
          position: fixed;
          width: 400px;
          max-width: calc(100vw - 24px);
          background: #ffffff;
          color: #1f2336;
          border: 1px solid rgba(0, 0, 0, .08);
          border-radius: 14px;
          box-shadow: 0 18px 48px rgba(20, 20, 60, .18);
          font: 400 14px/1.72 "Segoe UI", "Microsoft YaHei", system-ui, sans-serif;
          pointer-events: auto;
          overflow: hidden;
          display: flex;
          flex-direction: column;
          max-height: 60vh;
        }
        .panel-head {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 10px 12px;
          border-bottom: 1px solid rgba(0, 0, 0, .06);
          background: linear-gradient(180deg, #faf9ff, #ffffff);
          cursor: move;
          user-select: none;
        }
        .panel-title {
          font-weight: 700;
          font-size: 13px;
          letter-spacing: .02em;
          color: #5b47d6;
        }
        .panel-lang {
          font: 500 11px/1.2 inherit;
          color: #5b47d6;
          padding: 2px 6px;
          border: 0;
          border-radius: 999px;
          background: #f1eefe;
          cursor: pointer;
          outline: none;
        }
        .panel-lang:hover { background: #e6e0fd; }
        .panel-lang option { background: #ffffff; color: #1f2336; }
        .spacer { flex: 1; }
        .icon-btn {
          width: 24px;
          height: 24px;
          border: 0;
          border-radius: 7px;
          background: transparent;
          color: #6b7089;
          font: 400 16px/1 sans-serif;
          cursor: pointer;
        }
        .icon-btn:hover { background: #f0eefc; color: #4a3fc0; }

        .panel-body {
          padding: 12px 14px;
          overflow-y: auto;
          white-space: pre-wrap;
          word-break: break-word;
        }
        .panel-body.loading { color: #9aa0b5; }
        .panel-body.error { color: #d14343; }

        .panel-foot {
          display: flex;
          align-items: center;
          gap: 8px;
          padding: 8px 12px;
          border-top: 1px solid rgba(0, 0, 0, .06);
          background: #fcfcff;
          font-size: 11px;
          color: #9aa0b5;
        }
        .link-btn {
          border: 0;
          background: transparent;
          color: #5b47d6;
          font: 500 12px/1 inherit;
          cursor: pointer;
          padding: 4px 6px;
          border-radius: 6px;
        }
        .link-btn:hover:not(:disabled) { background: #f0eefc; }
        .link-btn:disabled { opacity: 0.45; cursor: default; }

        .toast {
          position: fixed;
          right: 18px;
          bottom: 18px;
          max-width: 320px;
          padding: 9px 14px;
          border-radius: 10px;
          background: rgba(30, 32, 48, .92);
          color: #fff;
          font: 400 12.5px/1.5 "Segoe UI", "Microsoft YaHei", sans-serif;
          box-shadow: 0 10px 28px rgba(0, 0, 0, .25);
          pointer-events: none;
        }
        .toast.error { background: rgba(180, 40, 40, .95); }

        .orig-tip {
          position: fixed;
          max-width: min(420px, calc(100vw - 24px));
          max-height: 220px;
          overflow: hidden;
          padding: 8px 11px;
          border-radius: 10px;
          background: rgba(255, 255, 255, .97);
          color: #1f2336;
          border: 1px solid rgba(91, 71, 214, .22);
          box-shadow: 0 12px 30px rgba(20, 20, 60, .18);
          font: 400 12.5px/1.55 "Segoe UI", "Microsoft YaHei", system-ui, sans-serif;
          pointer-events: none;
          white-space: pre-wrap;
          word-break: break-word;
        }
        .orig-tip-label {
          display: inline-block;
          margin-right: 6px;
          padding: 0 5px;
          border-radius: 4px;
          background: #f1eefe;
          color: #5b47d6;
          font-size: 10.5px;
          font-weight: 600;
          vertical-align: 1px;
        }

        @media (prefers-color-scheme: dark) {
          .panel { background: #1d1f2b; color: #e8eaf2; border-color: rgba(255,255,255,.08); }
          .panel-head { background: linear-gradient(180deg, #242636, #1d1f2b); border-bottom-color: rgba(255,255,255,.07); }
          .panel-foot { background: #20222f; border-top-color: rgba(255,255,255,.07); }
          .panel-lang { background: #2f2a52; color: #b9b2ff; }
          .panel-lang:hover { background: #3b3466; }
          .panel-lang option { background: #242636; color: #e8eaf2; }
          .panel-title { color: #a99cff; }
          .icon-btn:hover, .link-btn:hover:not(:disabled) { background: #2a2c3d; }
          .orig-tip { background: rgba(29, 31, 43, .97); color: #e8eaf2; border-color: rgba(169, 156, 255, .28); }
          .orig-tip-label { background: #2f2a52; color: #b9b2ff; }
        }
      </style>

      <div class="bubble" hidden title="${t('cBubbleTitle')}">${t('cBubbleLabel')}</div>

      <div class="panel" hidden>
        <div class="panel-head">
          <span class="panel-title">${t('cPanelTitle')}</span>
          <select class="panel-lang"></select>
          <span class="spacer"></span>
          <button class="icon-btn js-close" title="${t('cPanelClose')}">×</button>
        </div>
        <div class="panel-body"></div>
        <div class="panel-foot">
          <button class="link-btn js-copy" title="${t('cPanelCopyTitle')}">${t('cPanelCopy')}</button>
          <button class="link-btn js-retry">${t('cPanelRetry')}</button>
          <span class="spacer"></span>
          <span class="js-hint"></span>
        </div>
      </div>

      <div class="orig-tip" hidden><span class="orig-tip-label">${t('cOrigLabel')}</span><span class="js-orig-text"></span></div>

      <div class="toast" hidden></div>
    `;

    const PANEL_LANGS = ['简体中文', '繁體中文', 'English', '日本語', '한국어', 'Français', 'Deutsch', 'Español', 'Русский'];
    const ui = {
      host,
      shadow,
      bubble: shadow.querySelector('.bubble'),
      panel: shadow.querySelector('.panel'),
      panelHead: shadow.querySelector('.panel-head'),
      panelBody: shadow.querySelector('.panel-body'),
      panelLang: shadow.querySelector('.panel-lang'),
      copyBtn: shadow.querySelector('.js-copy'),
      retryBtn: shadow.querySelector('.js-retry'),
      hint: shadow.querySelector('.js-hint'),
      origTip: shadow.querySelector('.orig-tip'),
      origText: shadow.querySelector('.js-orig-text'),
      toast: shadow.querySelector('.toast'),
    };

    for (const lang of PANEL_LANGS) {
      const opt = document.createElement('option');
      opt.value = lang;
      opt.textContent = lang;
      ui.panelLang.append(opt);
    }

    ui.bubble.addEventListener('mousedown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const text = window.getSelection()?.toString().trim();
      hideBubble();
      if (text) translateSelection(text);
    });

    // 标题栏拖拽移动划词面板，避免遮挡原文
    ui.panelHead.addEventListener('mousedown', (e) => {
      if (e.button !== 0 || e.target.closest('button, select')) return;
      e.preventDefault();
      const rect = ui.panel.getBoundingClientRect();
      const offsetX = e.clientX - rect.left;
      const offsetY = e.clientY - rect.top;
      const onMove = (ev) => {
        const maxLeft = Math.max(8, window.innerWidth - rect.width - 8);
        const maxTop = Math.max(8, window.innerHeight - 48);
        const left = Math.min(Math.max(8, ev.clientX - offsetX), maxLeft);
        const top = Math.min(Math.max(8, ev.clientY - offsetY), maxTop);
        ui.panel.style.left = `${left}px`;
        ui.panel.style.top = `${top}px`;
      };
      const onUp = () => {
        window.removeEventListener('mousemove', onMove, true);
        window.removeEventListener('mouseup', onUp, true);
      };
      window.addEventListener('mousemove', onMove, true);
      window.addEventListener('mouseup', onUp, true);
    });

    ui.panelLang.addEventListener('change', () => {
      panelTargetLang = ui.panelLang.value;
      if (lastSelectionText) {
        translateSelection(lastSelectionText, { preservePosition: true, targetLang: panelTargetLang });
      }
    });

    ui.shadow.querySelector('.js-close').addEventListener('click', () => {
      ui.panel.hidden = true;
      // 关面板就停掉还在跑的请求，别让 token 继续烧
      abortRequest(state.selectionRequestId);
    });

    ui.retryBtn.addEventListener('click', () => {
      if (lastSelectionText) {
        translateSelection(lastSelectionText, { bypassCache: true, preservePosition: true, targetLang: panelTargetLang });
      }
    });

    ui.copyBtn.addEventListener('click', async (e) => {
      if (ui.panelBody.classList.contains('loading') || ui.panelBody.classList.contains('error')) return;
      const dst = ui.panelBody.textContent || '';
      if (!dst) return;
      const text = e.altKey && lastSelectionText ? `${lastSelectionText}\n\n${dst}` : dst;
      try {
        await navigator.clipboard.writeText(text);
        setHint(t('cCopied'));
      } catch {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.cssText = 'position:fixed;top:0;left:0;opacity:0;pointer-events:none;';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        setHint(t('cCopied'));
      }
      clearTimeout(hintTimer);
      hintTimer = setTimeout(() => setHint(''), 1500);
    });

    (document.fullscreenElement || document.documentElement).appendChild(host);
    document.addEventListener('fullscreenchange', () => {
      const target = document.fullscreenElement || document.documentElement;
      if (target && host.parentNode !== target) target.appendChild(host);
    });
    state.ui = ui;
    return ui;
  }

  let hintTimer = null;
  function setHint(text) {
    if (state.ui) state.ui.hint.textContent = text;
  }

  function syncHostMount(ui) {
    const mountTarget = document.fullscreenElement || document.documentElement;
    if (mountTarget && ui.host.parentNode !== mountTarget) {
      mountTarget.appendChild(ui.host);
    }
  }

  function showBubble(rect) {
    const ui = ensureUI();
    syncHostMount(ui);
    ui.bubble.hidden = false;
    const top = rect.top > 52 ? rect.top - 44 : rect.bottom + 8;
    const left = Math.min(Math.max(8, rect.left + rect.width / 2 - 19), window.innerWidth - 48);
    ui.bubble.style.top = `${Math.max(6, top)}px`;
    ui.bubble.style.left = `${left}px`;
  }

  function hideBubble() {
    if (state.ui) state.ui.bubble.hidden = true;
  }

  function positionPanel(rect) {
    const ui = ensureUI();
    const width = Math.min(400, window.innerWidth - 24);
    const left = Math.min(Math.max(12, rect?.left ?? 20), window.innerWidth - width - 12);
    const preferredTop = rect ? (rect.top > 300 ? rect.top - 60 : rect.bottom + 10) : 40;
    const top = Math.min(Math.max(12, preferredTop), Math.max(12, window.innerHeight - 240));
    ui.panel.style.width = `${width}px`;
    ui.panel.style.left = `${left}px`;
    ui.panel.style.top = `${top}px`;
  }

  function syncPanelLangSelect(lang) {
    const ui = ensureUI();
    const value = lang || state.settings.targetLang;
    if (value && ![...ui.panelLang.options].some((o) => o.value === value)) {
      const opt = document.createElement('option');
      opt.value = value;
      opt.textContent = value;
      ui.panelLang.append(opt);
    }
    ui.panelLang.value = value;
  }

  function setPanelActionsDisabled(disabled) {
    if (!state.ui) return;
    state.ui.copyBtn.disabled = disabled;
    state.ui.retryBtn.disabled = disabled;
  }

  function openPanel({ loading = false, text = '', error = '', preservePosition = false, targetLang = '' } = {}) {
    const ui = ensureUI();
    syncHostMount(ui);
    const wasVisible = !ui.panel.hidden;
    ui.panel.hidden = false;
    syncPanelLangSelect(targetLang || state.settings.targetLang);
    ui.panelBody.className = 'panel-body' + (loading ? ' loading' : error ? ' error' : '');
    ui.panelBody.textContent = error || text || (loading ? t('cLoading') : '');
    if (loading) ui.panelBody.scrollTop = 0;
    setPanelActionsDisabled(loading);
    if (!preservePosition || !wasVisible) positionPanel(state.lastRect);
  }

  let toastTimer = null;
  function toast(message, isError = false) {
    const ui = ensureUI();
    syncHostMount(ui);
    ui.toast.hidden = false;
    ui.toast.className = 'toast' + (isError ? ' error' : '');
    ui.toast.textContent = message;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      ui.toast.hidden = true;
    }, isError ? 5000 : 2200);
  }

  /* ================================================================== */
  /* 划词翻译                                                            */
  /* ================================================================== */

  let lastSelectionText = '';
  let panelTargetLang = '';

  async function translateSelection(rawText, { bypassCache = false, preservePosition = false, targetLang = null } = {}) {
    await S.ensureReady();
    if (state.blocked) {
      if (IS_TOP) toast(t('cToastBlocked'), true);
      return;
    }
    const text = String(rawText || '').trim();
    if (!text) {
      toast(t('cToastSelectText'), true);
      return;
    }
    if (text.length > MAX_SELECTION) {
      toast(t('cToastTooLong', [String(text.length)]), true);
      return;
    }
    lastSelectionText = text;
    panelTargetLang = targetLang || state.settings.targetLang;

    // 快捷键（Alt+T）或右键菜单触发时可能未经过 mouseup，实时读取当前选区位置避免面板弹在旧坐标
    if (!preservePosition) {
      try {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0 && sel.toString().trim()) {
          const rect = sel.getRangeAt(0).getBoundingClientRect();
          if (rect && (rect.width || rect.height)) state.lastRect = rect;
        }
      } catch {
        /* 选区不可读时沿用已有 lastRect */
      }
    }

    // 取消上一条还在跑的划词请求，避免两个流交替覆盖面板
    if (state.selectionRequestId != null) {
      abortRequest(state.selectionRequestId);
    }

    openPanel({ loading: true, preservePosition, targetLang: panelTargetLang });
    let acc = '';
    let myRequestId = null;

    const payload = { text };
    if (bypassCache) payload.bypassCache = true;
    if (panelTargetLang && panelTargetLang !== state.settings.targetLang) {
      payload.targetLang = panelTargetLang;
    }

    try {
      const result = await request('translate-text', payload, {
        onStart: (requestId) => {
          myRequestId = requestId;
          state.selectionRequestId = requestId;
        },
        onProgress: (stage) => {
          if (state.selectionRequestId !== myRequestId || acc) return;
          if (stage === 'thinking') {
            const ui = ensureUI();
            ui.panelBody.className = 'panel-body loading';
            ui.panelBody.textContent = t('cThinking');
          }
        },
        onDelta: (delta) => {
          if (state.selectionRequestId !== myRequestId) return;
          acc += delta;
          const ui = ensureUI();
          ui.panelBody.className = 'panel-body';
          ui.panelBody.textContent = acc;
        },
      });
      if (state.selectionRequestId !== myRequestId) return;
      const finalText = result || acc;
      const ui = ensureUI();
      ui.panelBody.className = 'panel-body';
      ui.panelBody.textContent = finalText || t('cEmptyReply');
      ui.copyBtn.disabled = !finalText;
      ui.retryBtn.disabled = false;
    } catch (err) {
      const isSelfAbort = err?.name === 'AbortError' && state.selectionRequestId === null;
      if (state.selectionRequestId !== myRequestId && !isSelfAbort) return;
      const ui = ensureUI();
      if (err?.name === 'AbortError') {
        // 用户自己关掉面板：保留已经流出来的部分，不弹错误
        ui.panelBody.className = 'panel-body';
        ui.panelBody.textContent = acc;
        ui.copyBtn.disabled = !acc;
        ui.retryBtn.disabled = false;
        return;
      }
      ui.panelBody.className = 'panel-body error';
      ui.panelBody.textContent = err?.message || t('cErrorGeneric');
      ui.copyBtn.disabled = true;
      ui.retryBtn.disabled = false;
    } finally {
      // 连着划两次时，旧的 finally 不能把新请求的 id 抹掉
      if (state.selectionRequestId === myRequestId) state.selectionRequestId = null;
    }
  }

  function onMouseUp(event) {
    if (state.blocked || !state.settings.autoBubble) return;
    if (state.ui && event.target === state.ui.host) return;

    setTimeout(() => {
      if (state.blocked || !state.settings.autoBubble) {
        hideBubble();
        return;
      }
      const selection = window.getSelection();
      const text = selection?.toString().trim();
      if (!text || !selection.rangeCount) {
        hideBubble();
        return;
      }
      const range = selection.getRangeAt(0);
      const rect = range.getBoundingClientRect();
      if (!rect || (!rect.width && !rect.height)) return;
      state.lastRect = rect;
      showBubble(rect);
    }, 10);
  }

  function onMouseDown(event) {
    if (state.ui && event.target === state.ui.host) return;
    hideBubble();
  }

  /* ================================================================== */
  /* 输入框 / 评论框内 Alt+Enter 翻译                                     */
  /* ================================================================== */

  const TEXT_INPUT_TYPES = new Set(['', 'text', 'search']);

  function findEditableTarget(rawNode) {
    if (!rawNode) return null;
    let el = rawNode.nodeType === Node.ELEMENT_NODE ? rawNode : rawNode.parentElement;
    if (!el) return null;
    if (state.ui && (el === state.ui.host || el.closest?.('#saya-translator-root'))) return null;

    if (el.tagName === 'TEXTAREA') {
      return el.disabled || el.readOnly ? null : el;
    }
    if (el.tagName === 'INPUT') {
      const type = String(el.getAttribute('type') || '').toLowerCase();
      if (!TEXT_INPUT_TYPES.has(type) || el.disabled || el.readOnly) return null;
      return el;
    }
    if (el.isContentEditable) {
      while (el.parentElement && el.parentElement.isContentEditable) {
        el = el.parentElement;
      }
      return el;
    }
    return null;
  }

  function readEditableText(el) {
    return (el.innerText || el.textContent || '').replace(/\r\n/g, '\n');
  }

  function readEditableSnapshot(el) {
    if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') {
      const value = String(el.value ?? '');
      const start = typeof el.selectionStart === 'number' ? el.selectionStart : 0;
      const end = typeof el.selectionEnd === 'number' ? el.selectionEnd : value.length;
      const hasSelection = end > start && value.slice(start, end).trim().length > 0;
      return hasSelection
        ? { kind: 'input', el, text: value.slice(start, end), beforeValue: value, start, end, full: false }
        : { kind: 'input', el, text: value, beforeValue: value, start: 0, end: value.length, full: true };
    }

    const fullText = readEditableText(el);
    const sel = window.getSelection();
    if (sel && sel.rangeCount > 0) {
      const range = sel.getRangeAt(0);
      const selected = sel.toString();
      if (selected.trim() && el.contains(range.commonAncestorContainer)) {
        return { kind: 'contenteditable', el, text: selected, beforeValue: fullText, range: range.cloneRange(), full: false };
      }
    }
    return { kind: 'contenteditable', el, text: fullText, beforeValue: fullText, range: null, full: true };
  }

  function writeEditableTranslation(snapshot, translated) {
    const el = snapshot.el;
    if (!el || !el.isConnected) return 'failed';

    if (snapshot.kind === 'input') {
      if (el.disabled || el.readOnly) return 'failed';
      const before = String(el.value ?? '');
      // 翻译期间用户已手动改动输入框内容时，不强行按旧位置覆盖
      if (before !== snapshot.beforeValue) return 'stale';

      const lead = /^\s/.test(snapshot.text) ? ' ' : '';
      const trail = /\s$/.test(snapshot.text) ? ' ' : '';
      const replacement = snapshot.full ? translated : lead + translated + trail;

      el.focus();
      const start = Math.min(snapshot.start, before.length);
      const end = Math.min(snapshot.end, before.length);
      try {
        el.setSelectionRange(start, end);
      } catch {
        /* 部分 input 类型不支持 setSelectionRange */
      }

      // 优先走 execCommand('insertText')，原生保留 Ctrl/⌘+Z 撤销栈并触发 React/Vue input 事件
      let inserted = false;
      try {
        inserted = document.execCommand('insertText', false, replacement);
      } catch {
        inserted = false;
      }

      if (!inserted || el.value === before) {
        const nextValue = before.slice(0, start) + replacement + before.slice(end);
        const proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) setter.call(el, nextValue);
        else el.value = nextValue;
        const caret = start + replacement.length;
        try {
          el.setSelectionRange(caret, caret);
        } catch {
          /* ignore */
        }
        el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: replacement }));
        el.dispatchEvent(new Event('change', { bubbles: true }));
      }
      return 'ok';
    }

    // contenteditable（X / Reddit / Gmail / Slack / Notion 等富文本评论框）
    if (readEditableText(el) !== snapshot.beforeValue) return 'stale';

    const lead = /^\s/.test(snapshot.text) ? ' ' : '';
    const trail = /\s$/.test(snapshot.text) ? ' ' : '';
    const replacement = snapshot.full ? translated : lead + translated + trail;

    el.focus();
    const sel = window.getSelection();
    if (!sel) return 'failed';
    const range = document.createRange();
    if (!snapshot.full && snapshot.range && el.contains(snapshot.range.commonAncestorContainer)) {
      range.setStart(snapshot.range.startContainer, snapshot.range.startOffset);
      range.setEnd(snapshot.range.endContainer, snapshot.range.endOffset);
    } else {
      range.selectNodeContents(el);
    }
    sel.removeAllRanges();
    sel.addRange(range);

    let inserted = false;
    try {
      inserted = document.execCommand('insertText', false, replacement);
    } catch {
      inserted = false;
    }
    if (!inserted) {
      range.deleteContents();
      const frag = document.createDocumentFragment();
      const lines = replacement.split('\n');
      let lastNode = null;
      lines.forEach((line, idx) => {
        if (idx > 0) lastNode = frag.appendChild(document.createElement('br'));
        lastNode = frag.appendChild(document.createTextNode(line));
      });
      range.insertNode(frag);
      if (lastNode) {
        range.setStartAfter(lastNode);
        range.collapse(true);
        sel.removeAllRanges();
        sel.addRange(range);
      }
      el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertReplacementText', data: replacement }));
    }
    return 'ok';
  }

  async function translateEditable(el) {
    await S.ensureReady();
    if (state.blocked || !state.settings.inputTranslate) return;

    const snapshot = readEditableSnapshot(el);
    const source = String(snapshot.text || '').trim();
    if (!source) {
      toast(t('cToastInputEmpty'));
      return;
    }
    if (source.length > MAX_SELECTION) {
      toast(t('cToastTooLong', [String(source.length)]), true);
      return;
    }

    if (state.inputRequestId != null) {
      abortRequest(state.inputRequestId);
    }

    const targetLang = state.settings.inputTargetLang || state.settings.targetLang;
    toast(t('cToastInputTranslating', [targetLang]));
    let myRequestId = null;

    try {
      const translated = await request('translate-text', { text: source, targetLang, stream: false }, {
        onStart: (requestId) => {
          myRequestId = requestId;
          state.inputRequestId = requestId;
        },
      });
      if (state.inputRequestId !== myRequestId) return;
      const out = String(translated || '').trim();
      if (!out) {
        toast(t('cEmptyReply'), true);
        return;
      }
      const status = writeEditableTranslation(snapshot, out);
      if (status === 'ok') toast(t('cToastInputDone'));
      else if (status === 'stale') toast(t('cToastInputChanged'));
    } catch (err) {
      if (state.inputRequestId !== myRequestId) return;
      if (err?.name === 'AbortError') return;
      toast(t('cErrTranslate', [String(err?.message || err)]), true);
    } finally {
      if (state.inputRequestId === myRequestId) state.inputRequestId = null;
    }
  }

  /* ================================================================== */
  /* 直接替换模式：鼠标悬停显示原文对照                                   */
  /* ================================================================== */

  let hoverTimer = null;
  let hoverTarget = null;

  function hideOrigTip() {
    clearTimeout(hoverTimer);
    hoverTimer = null;
    hoverTarget = null;
    if (state.ui?.origTip) state.ui.origTip.hidden = true;
  }

  /** 从命中元素向上查找带 __sayaOriginalText 的替换块（支持穿透开放 Shadow DOM），或聚合直接替换文本节点的原文 */
  function findOriginalForTarget(raw) {
    let el = raw?.nodeType === Node.ELEMENT_NODE ? raw : raw?.parentElement;
    let steps = 0;
    while (el && el !== document.body && el !== document.documentElement && steps < 6) {
      if (el.__sayaOriginalText) return { el, text: el.__sayaOriginalText };
      let parts = null;
      for (const child of el.childNodes) {
        if (child.nodeType === Node.TEXT_NODE && child.__sayaOriginalText) {
          if (!parts) parts = [];
          parts.push(child.__sayaOriginalText);
        }
      }
      if (parts?.length) return { el, text: parts.join(' ') };
      el = el.parentElement || el.getRootNode?.()?.host || null;
      steps++;
    }
    return null;
  }

  function showOrigTip(el, text) {
    if (!el?.isConnected || !text) return;
    const ui = ensureUI();
    syncHostMount(ui);
    ui.origText.textContent = text.length > 600 ? `${text.slice(0, 600)}…` : text;
    ui.origTip.hidden = false;

    const rect = el.getBoundingClientRect();
    const tipRect = ui.origTip.getBoundingClientRect();
    const width = tipRect.width || Math.min(420, window.innerWidth - 24);
    const height = tipRect.height || 64;

    const left = Math.min(Math.max(12, rect.left), Math.max(12, window.innerWidth - width - 12));
    const above = rect.top - height - 8;
    const top = above >= 10
      ? above
      : Math.min(rect.bottom + 8, Math.max(10, window.innerHeight - height - 10));

    ui.origTip.style.left = `${left}px`;
    ui.origTip.style.top = `${top}px`;
  }

  function onHoverMouseOver(event) {
    if (!state.settings.hoverOriginal || !state.applied.length || state.blocked) return;
    const rawTarget = event.composedPath?.()[0] || event.target;
    if (state.ui && (rawTarget === state.ui.host || event.target === state.ui.host)) return;
    if (state.ui && !state.ui.panel.hidden) return; // 划词面板打开时不叠原文浮层

    const found = findOriginalForTarget(rawTarget);
    if (!found) {
      if (hoverTarget) hideOrigTip();
      return;
    }
    if (found.el === hoverTarget) return;

    clearTimeout(hoverTimer);
    hoverTarget = found.el;
    const { el, text } = found;
    hoverTimer = setTimeout(() => {
      hoverTimer = null;
      if (hoverTarget === el && state.settings.hoverOriginal && !state.blocked) {
        showOrigTip(el, text);
      }
    }, 280);
  }

  function onHoverMouseOut(event) {
    if (!hoverTarget) return;
    const related = event.relatedTarget;
    if (related && hoverTarget.contains?.(related)) return;
    // 在 Shadow DOM 内部子节点间移动时 relatedTarget 会被重定向到宿主，交由紧随其后的 mouseover 判断防闪烁
    const root = hoverTarget.getRootNode?.();
    if (typeof ShadowRoot === 'function' && root instanceof ShadowRoot && related === root.host) return;
    hideOrigTip();
  }

  // 暴露给其他模块
  S.ensureUI = ensureUI;
  S.hideBubble = hideBubble;
  S.hideOrigTip = hideOrigTip;
  S.onHoverMouseOver = onHoverMouseOver;
  S.onHoverMouseOut = onHoverMouseOut;
  S.toast = toast;
  S.translateSelection = translateSelection;
  S.onMouseUp = onMouseUp;
  S.onMouseDown = onMouseDown;
  S.findEditableTarget = findEditableTarget;
  S.translateEditable = translateEditable;
})();
