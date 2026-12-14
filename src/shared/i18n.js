/**
 * 极简 i18n：唯一入口是 chrome.i18n.getMessage，语言由浏览器 UI 语言决定
 * （扩展的 _locales 只提供 zh_CN 与 en，其它语言自动回落到 en）。
 *
 * 这里只做两件事：
 *   1. t() 取文案，取不到时退回 key，绝不抛错；
 *   2. 根据浏览器语言推荐一个「翻译成什么语言」的默认值，首次安装时用。
 */

export function t(key, substitutions) {
  if (!key) return '';
  try {
    const msg = chrome.i18n.getMessage(key, substitutions);
    return msg || key;
  } catch {
    return key;
  }
}

export function browserLang() {
  try {
    return String(chrome.i18n.getUILanguage() || '').toLowerCase();
  } catch {
    return String(globalThis.navigator?.language || '').toLowerCase();
  }
}

/** 浏览器语言 → 默认目标语言（只用于「还没配置过」的用户） */
const TARGET_BY_LANG = {
  zh: '简体中文',
  'zh-tw': '繁體中文',
  'zh-hk': '繁體中文',
  en: 'English',
  ja: '日本語',
  ko: '한국어',
  fr: 'Français',
  de: 'Deutsch',
  es: 'Español',
  ru: 'Русский',
  pt: 'Português',
  it: 'Italiano',
  ar: 'العربية',
  th: 'ไทย',
  vi: 'Tiếng Việt',
  tr: 'Türkçe',
  nl: 'Nederlands',
  pl: 'Polski',
  id: 'Bahasa Indonesia',
};

export function detectTargetLang() {
  const lang = browserLang();
  if (!lang) return '简体中文';
  if (lang === 'zh-tw' || lang === 'zh-hk' || lang.startsWith('zh-hant')) return '繁體中文';
  if (lang.startsWith('zh')) return '简体中文';
  const base = lang.split('-')[0];
  return TARGET_BY_LANG[base] || 'English';
}

/**
 * 把带 data-i18n 的静态 DOM 就地翻译：
 *   <span 带 data-i18n 属性的元素>默认文案</span>
 *   带 data-i18n-title 属性的元素 → 写 title
 *   带 data-i18n-placeholder 属性的元素 → 写 placeholder
 * 页面上拿不到文案时保留原样，方便调试。
 */
export function localizeDom(root = document) {
  for (const el of root.querySelectorAll('[data-i18n]')) {
    const text = t(el.getAttribute('data-i18n'));
    if (text && text !== el.getAttribute('data-i18n')) el.textContent = text;
  }
  for (const el of root.querySelectorAll('[data-i18n-title]')) {
    const key = el.getAttribute('data-i18n-title');
    const text = t(key);
    if (text && text !== key) el.title = text;
  }
  for (const el of root.querySelectorAll('[data-i18n-placeholder]')) {
    const key = el.getAttribute('data-i18n-placeholder');
    const text = t(key);
    if (text && text !== key) el.placeholder = text;
  }
  for (const el of root.querySelectorAll('[data-i18n-aria]')) {
    const key = el.getAttribute('data-i18n-aria');
    const text = t(key);
    if (text && text !== key) el.setAttribute('aria-label', text);
  }
  try {
    document.documentElement.lang = browserLang().startsWith('zh') ? 'zh-CN' : 'en';
  } catch {
    /* 无所谓 */
  }
}
