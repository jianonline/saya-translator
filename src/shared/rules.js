/**
 * 站点规则与语言规则。
 *
 *   blockSites  —— 这些网站完全不运行（连 UI 都不建）
 *   autoSites   —— 进入这些网站自动翻译整页
 *   alwaysLangs —— 页面语言命中这些时自动翻译
 *   neverLangs  —— 页面语言命中这些时永不自动翻译（也能压过 alwaysLangs）
 *
 * 规则写法（一行一条）：
 *   example.com            精确主机（同时匹配它的子域，如 news.example.com）
 *   *.example.com          所有子域（不含 example.com 本身）
 *   example.com/docs/*     主机 + 路径通配
 *   127.0.0.1:8092         带端口的本地地址也能写（端口会被忽略）
 *
 * 语言写法：en、ja、zh-CN；也认「英语 / 日语 / 中文」这类中文名。
 */

const LANG_ALIASES = {
  英语: 'en', 英文: 'en', 日语: 'ja', 日文: 'ja', 韩语: 'ko', 韩文: 'ko',
  中文: 'zh', 简体中文: 'zh', 繁体中文: 'zh-tw', 法语: 'fr', 法文: 'fr',
  德语: 'de', 德文: 'de', 西班牙语: 'es', 俄语: 'ru', 葡萄牙语: 'pt',
  意大利语: 'it', 阿拉伯语: 'ar', 泰语: 'th', 越南语: 'vi',
};

export const EMPTY_RULES = {
  blockSites: [],
  autoSites: [],
  alwaysLangs: [],
  neverLangs: [],
};

/** 去掉协议、锚点、首尾空格、结尾斜杠，转小写 */
export function normalizePattern(pattern) {
  return String(pattern || '')
    .trim()
    .toLowerCase()
    .replace(/^[a-z]+:\/\//, '')
    .replace(/#[\s\S]*$/, '')
    .replace(/\/+$/, '');
}

export function normalizeLang(value) {
  const v = String(value || '').trim().toLowerCase().replace(/_/g, '-');
  return LANG_ALIASES[v] || v;
}

/** 把一行规则拆成 { host, path }，path 为空表示不限路径 */
export function parsePattern(pattern) {
  const pat = normalizePattern(pattern);
  if (!pat) return null;
  const slash = pat.indexOf('/');
  if (slash === -1) return { host: pat.replace(/:\d+$/, ''), path: '' };
  return { host: pat.slice(0, slash).replace(/:\d+$/, ''), path: pat.slice(slash) };
}

function globToRegExp(glob) {
  const escaped = glob
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*/g, '.*')
    .replace(/\?/g, '.');
  return new RegExp('^' + escaped + '$');
}

function matchHost(hostPart, hostname) {
  if (!hostPart) return false;
  if (hostPart.startsWith('*.')) {
    const base = hostPart.slice(2);
    return hostname !== base && hostname.endsWith('.' + base);
  }
  if (hostPart.includes('*')) return globToRegExp(hostPart).test(hostname);
  // 精确主机：顺带匹配子域，符合「填 example.com 就是整站」的直觉
  return hostname === hostPart || hostname.endsWith('.' + hostPart);
}

/** 一条规则是否命中该网址 */
export function matchSite(pattern, url) {
  const parsed = parsePattern(pattern);
  if (!parsed) return false;

  let hostname = '';
  let pathname = '';
  let pathAndQuery = '';
  try {
    const u = new URL(String(url));
    hostname = u.hostname.toLowerCase();
    pathname = u.pathname.toLowerCase();
    pathAndQuery = (u.pathname + u.search).toLowerCase();
  } catch {
    return false;
  }

  if (!matchHost(parsed.host, hostname)) return false;
  if (!parsed.path) return true;
  const re = globToRegExp(parsed.path);
  if (re.test(pathAndQuery)) return true;
  // 规则未写查询参数时，同时兼容忽略 query 与规范化末尾斜杠（避免 example.com/docs/ 粘贴后无法匹配自身）
  if (!parsed.path.includes('?')) {
    const cleanPath = pathname.length > 1 ? pathname.replace(/\/+$/, '') : pathname;
    if (re.test(pathname) || re.test(cleanPath)) return true;
  }
  return false;
}

export function matchAnySite(patterns, url) {
  if (!Array.isArray(patterns)) return false;
  return patterns.some((p) => matchSite(p, url));
}

/** 语言代码是否命中列表：en 命中 en、en-US、en-GB */
export function langMatches(list, lang) {
  const target = normalizeLang(lang);
  if (!target || !Array.isArray(list)) return false;
  const base = target.split('-')[0];
  return list.some((item) => {
    const p = normalizeLang(item);
    if (!p) return false;
    return p === target || p === base || target.startsWith(p + '-');
  });
}

/**
 * 页面级决策。blocked 优先于 autoTranslate；
 * neverLangs 压过 alwaysLangs（用户明确说「永不翻译」，就该赢）。
 */
export function decidePage(rules, { url = '', lang = '' } = {}) {
  const r = { ...EMPTY_RULES, ...(rules || {}) };

  if (matchAnySite(r.blockSites, url)) {
    return { blocked: true, autoTranslate: false, reason: 'site-block' };
  }
  if (langMatches(r.neverLangs, lang)) {
    // 永不自动翻译：压过 autoSites / alwaysLangs，但不禁用手动划词与手动整页翻译
    return { blocked: false, autoTranslate: false, reason: 'lang-never' };
  }
  if (matchAnySite(r.autoSites, url)) {
    return { blocked: false, autoTranslate: true, reason: 'site-auto' };
  }
  if (langMatches(r.alwaysLangs, lang)) {
    return { blocked: false, autoTranslate: true, reason: 'lang-always' };
  }
  return { blocked: false, autoTranslate: false, reason: '' };
}

/** 把规则对象规整成四个字符串数组，设置页写回前用 */
export function normalizeRules(input) {
  const clean = (value) => {
    if (Array.isArray(value)) return value.map((v) => String(v).trim()).filter(Boolean);
    if (typeof value === 'string') {
      return value.split(/[\n,，、;；\s]+/).map((v) => v.trim()).filter(Boolean);
    }
    return [];
  };
  const src = input && typeof input === 'object' ? input : {};
  return {
    blockSites: [...new Set(clean(src.blockSites))],
    autoSites: [...new Set(clean(src.autoSites))],
    alwaysLangs: [...new Set(clean(src.alwaysLangs))],
    neverLangs: [...new Set(clean(src.neverLangs))],
  };
}
