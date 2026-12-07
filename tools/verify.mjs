#!/usr/bin/env node
/**
 * 零依赖自检：`node tools/verify.mjs`
 *
 * 为什么需要它：
 *  1. background/*.js、src/shared/*.js 是 ESM，但目录里没有 package.json，Node 会按 CJS 处理；
 *     而 Node 24 对「含 import 的 .js」执行 `node --check` 会静默返回 0、根本不做解析。
 *     所以这里把 ESM 源文件复制成 .mjs 再校验，并同步改写相对 import 的后缀。
 *  2. popup.js / options.js 由 HTML 以 type="module" 加载，同样是 ESM，一起校验。
 *  3. 另外校验 manifest.json 里引用的每个文件是否真实存在。
 *  4. 顺带跑几个纯函数用例，防止改提示词/切批/解析逻辑时悄悄回归。
 *
 * 注意：必须用真正的 Node（不是 DSH 的 node.cmd shim），例如
 *   "C:\Users\HERMIT\AppData\Local\Programs\Strata\node\node.exe" tools\verify.mjs
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const CLASSIC = ['src/content/content-core.js', 'src/content/content-ui.js', 'src/content/content-images.js', 'src/content/content-page.js', 'src/content/content-subtitles.js'];
const ESM_DIRS = ['src/background', 'src/shared'];
const ESM_PAGES = ['src/popup/popup.js', 'src/options/options.js', 'src/options/about.js', 'src/pdf/pdf.js']
  .filter((rel) => fs.existsSync(path.join(root, rel)));

let failed = 0;
const ok = (msg) => console.log('  \u2713 ' + msg);
const bad = (msg, detail) => {
  failed++;
  console.log('  \u2717 ' + msg + (detail ? '\n      ' + String(detail).trim().split('\n').slice(0, 6).join('\n      ') : ''));
};
function check(cond, msg, actual) {
  if (cond) ok(msg);
  else bad(msg + '  (实际: ' + JSON.stringify(actual) + ')');
}

// ---------------------------------------------------------------- 1. 语法
console.log('\n[1/4] 语法校验');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'saya-verify-'));

const esmFiles = [...ESM_DIRS.flatMap((dir) => {
  const abs = path.join(root, dir);
  if (!fs.existsSync(abs)) return [];
  return fs.readdirSync(abs).filter((f) => f.endsWith('.js')).map((f) => `${dir}/${f}`);
}), ...ESM_PAGES];

const copied = {}; // 原相对路径 -> 临时 .mjs 路径
for (const rel of esmFiles) {
  const src = fs.readFileSync(path.join(root, rel), 'utf8')
    // 只改相对 import：'./llm.js' -> './llm.mjs'，'../shared/defaults.js' -> '.../defaults.mjs'
    .replace(/(['"])(\.{1,2}\/[^'"]*)\.js\1/g, (_m, q, p) => `${q}${p}.mjs${q}`);
  const dst = path.join(tmp, rel.replace(/\.js$/, '.mjs'));
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, src);
  copied[rel] = dst;
}

function syntaxCheck(file, kind) {
  const res = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
  const label = path.relative(root, file).replace(/\\/g, '/');
  if (res.status === 0) ok(`${kind} ${label}`);
  else bad(`${kind} ${label}`, res.stderr || res.stdout);
}

for (const rel of esmFiles) syntaxCheck(copied[rel], 'esm');
for (const rel of CLASSIC) syntaxCheck(path.join(root, rel), 'classic');

// 经典脚本用 vm 再解析一遍，并在最小浏览器沙箱里按 manifest 顺序执行，捕获跨 IIFE 未定义符号
for (const rel of CLASSIC) {
  try {
    new vm.Script(fs.readFileSync(path.join(root, rel), 'utf8'), { filename: rel });
  } catch (err) {
    bad(`vm 解析失败 ${rel}`, err.message);
  }
}

try {
  const storageListeners = [];
  const noop = () => {};
  const sandbox = {
    console,
    setTimeout,
    clearTimeout,
    Promise,
    Map,
    Set,
    WeakMap,
    DOMException,
    URL,
    Node: { ELEMENT_NODE: 1, TEXT_NODE: 3 },
    navigator: { language: 'zh-CN' },
    location: { href: 'https://example.com/' },
    document: {
      documentElement: { lang: 'en', appendChild: noop },
      body: null,
      hidden: false,
      addEventListener: noop,
      removeEventListener: noop,
      querySelectorAll: () => [],
      images: [],
    },
    chrome: {
      i18n: { getMessage: (k) => k, getUILanguage: () => 'zh-CN' },
      storage: {
        local: { get: async () => ({}) },
        onChanged: { addListener: (fn) => storageListeners.push(fn) },
      },
      runtime: {
        onMessage: { addListener: noop },
        sendMessage: async () => ({ blocked: false, autoTranslate: false }),
        connect: () => ({ onMessage: { addListener: noop }, onDisconnect: { addListener: noop }, postMessage: noop }),
      },
    },
    addEventListener: noop,
    removeEventListener: noop,
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  sandbox.top = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  for (const rel of CLASSIC) {
    new vm.Script(fs.readFileSync(path.join(root, rel), 'utf8'), { filename: rel }).runInContext(ctx);
  }
  check(typeof sandbox.__saya?.stopDynamicObserver === 'function', 'content 脚本沙箱：window.__saya.stopDynamicObserver 已导出');
  for (const fn of storageListeners) {
    fn({ settings: { newValue: { dynamicTranslate: false } } }, 'local');
  }
  ok('content 脚本沙箱：关闭 dynamicTranslate 跨模块调用无异常');
} catch (err) {
  bad('content 脚本沙箱运行失败', err?.stack || err);
}

// ---------------------------------------------------------------- 2. manifest
console.log('\n[2/4] manifest 与引用文件');
let manifest = null;
try {
  manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
  ok('manifest.json 可解析');
} catch (err) {
  bad('manifest.json 解析失败', err.message);
}

if (manifest) {
  const refs = new Set();
  const addIcon = (v) => {
    if (typeof v === 'string') refs.add(v);
    else if (v && typeof v === 'object') Object.values(v).forEach(addIcon);
  };
  addIcon(manifest.icons);
  addIcon(manifest.action?.default_icon);
  if (manifest.action?.default_popup) refs.add(manifest.action.default_popup);
  if (manifest.options_ui?.page) refs.add(manifest.options_ui.page);
  if (manifest.background?.service_worker) refs.add(manifest.background.service_worker);
  for (const cs of manifest.content_scripts || []) {
    (cs.js || []).forEach((p) => refs.add(p));
    (cs.css || []).forEach((p) => refs.add(p));
  }
  const missing = [...refs].filter((p) => !fs.existsSync(path.join(root, p)));
  check(missing.length === 0, `manifest 引用的 ${refs.size} 个文件全部存在`, missing);

  check(manifest.manifest_version === 3, 'manifest_version = 3', manifest.manifest_version);
  check(manifest.background?.type === 'module', 'background.type = module', manifest.background?.type);

  // HTML 里的本地 css/js，并检查 module 脚本声明是否和文件类型一致
  for (const page of ['src/popup/popup.html', 'src/options/options.html', 'src/options/about.html', 'src/pdf/pdf.html']
    .filter((rel) => fs.existsSync(path.join(root, rel)))) {
    const html = fs.readFileSync(path.join(root, page), 'utf8');
    const refsInHtml = [...html.matchAll(/(?:src|href)="([^"#:]+)"/g)].map((m) => m[1]);
    const miss = refsInHtml.filter((p) => !fs.existsSync(path.join(root, path.dirname(page), p)));
    check(miss.length === 0, `${page} 引用 ${refsInHtml.length} 个资源`, miss);
  }

  for (const page of ['src/popup/popup.html', 'src/options/options.html', 'src/pdf/pdf.html']) {
    const html = fs.readFileSync(path.join(root, page), 'utf8');
    const mod = html.match(/<script[^>]*type="module"[^>]*>/);
    check(Boolean(mod), `${page} 的脚本声明了 type="module"（它 import 了共享默认值）`, mod?.[0]);
  }
}

// ---------------------------------------------------------------- 3. 纯函数
console.log('\n[3/4] 纯函数用例');

const load = (rel) => import(pathToFileURL(copied[rel]).href);

let translator = null;
try {
  translator = await load('src/background/translator.js');
} catch (err) {
  bad('import translator.mjs', err.message);
}

if (translator) {
  const { splitIntoBatches, parseBatchOutput, cleanupOutput } = translator;

  const batches = splitIntoBatches(['a'.repeat(3000), 'b', 'c'], 1200);
  check(batches.length === 2, 'splitIntoBatches: 超长段独占一批', batches.map((b) => b.length));
  check(JSON.stringify(batches[0]) === '[0]', 'splitIntoBatches: 第 1 批只有下标 0', batches[0]);
  check(JSON.stringify(batches[1]) === '[1,2]', 'splitIntoBatches: 第 2 批是 1,2', batches[1]);

  let parsed = parseBatchOutput('[1] 你好\n[2] 世界\n[3] 第三段', 3);
  check(parsed.size === 3, 'parseBatchOutput: 解析 3 段', parsed.size);
  check(parsed.get(1) === '你好', 'parseBatchOutput: get(1)', parsed.get(1));
  check(parsed.get(3) === '第三段', 'parseBatchOutput: get(3)', parsed.get(3));

  parsed = parseBatchOutput('前言\n[1] 第一行\n第二行\n[2] 别的', 2);
  check(parsed.get(1) === '第一行\n第二行', 'parseBatchOutput: 续行并入上一段', parsed.get(1));

  parsed = parseBatchOutput('[1] 只有一段', 2);
  check(parsed.size === 1 && parsed.get(2) === undefined, 'parseBatchOutput: 缺号不补', [...parsed.keys()]);

  parsed = parseBatchOutput('[1] 甲 [2] 乙 [3] 丙', 3);
  check(parsed.size === 3, 'parseBatchOutput: 一行多条目也能拆开', [...parsed.entries()]);

  parsed = parseBatchOutput('[7] 越界\n[1] 正常', 3);
  check(!parsed.has(7) && parsed.get(1) === '正常', 'parseBatchOutput: 越界编号丢弃', [...parsed.keys()]);

  parsed = parseBatchOutput('<<<1>>> 参见 [1] 文献\n<<<2>>> 第二段', 2);
  check(parsed.get(1) === '参见 [1] 文献' && parsed.get(2) === '第二段', 'parseBatchOutput: <<<n>>> 格式不被正文 [1] 误切', [...parsed.entries()]);

  check(cleanupOutput('译文：你好') === '你好', 'cleanupOutput: 去掉「译文：」前缀', cleanupOutput('译文：你好'));
  check(cleanupOutput('“引用”') === '引用', 'cleanupOutput: 去掉包裹引号', cleanupOutput('“引用”'));
  check(cleanupOutput('“你好”', '"Hello"') === '“你好”', 'cleanupOutput: 原文自带引号时保留译文引号', cleanupOutput('“你好”', '"Hello"'));
  check(cleanupOutput('<think>思考中</think>\n你好') === '你好', 'cleanupOutput: 去掉 <think> 块', cleanupOutput('<think>思考中</think>\n你好'));
}

try {
  const { normalizeEndpoint } = await load('src/background/llm.js');
  check(
    normalizeEndpoint('https://api.deepseek.com/v1') === 'https://api.deepseek.com/v1/chat/completions',
    'normalizeEndpoint: /v1 补全',
    normalizeEndpoint('https://api.deepseek.com/v1')
  );
  check(
    normalizeEndpoint('https://x.com/chat/completions') === 'https://x.com/chat/completions',
    'normalizeEndpoint: 完整地址原样保留',
    normalizeEndpoint('https://x.com/chat/completions')
  );
  check(
    normalizeEndpoint('https://api.deepseek.com/v1///') === 'https://api.deepseek.com/v1/chat/completions',
    'normalizeEndpoint: 去掉多余斜杠',
    normalizeEndpoint('https://api.deepseek.com/v1///')
  );
} catch (err) {
  bad('import llm.mjs / normalizeEndpoint', err.message);
}

try {
  const { cacheKey } = await load('src/background/cache.js');
  const base = { model: 'm', targetLang: '简体中文', apiBaseUrl: 'u', glossary: '', extraPrompt: '' };
  check(cacheKey('hello', base) === cacheKey('hello', base), 'cacheKey: 相同输入稳定');
  check(cacheKey('hello', base) !== cacheKey('hellp', base), 'cacheKey: 文本变化即变 key');
  check(cacheKey('hello', base) !== cacheKey('hello', { ...base, model: 'm2' }), 'cacheKey: 换模型即失效');
  check(cacheKey('hello', base) !== cacheKey('hello', { ...base, targetLang: 'English' }), 'cacheKey: 换语言即失效');
  check(cacheKey('hello', base) !== cacheKey('hello', { ...base, glossary: 'a=b' }), 'cacheKey: 改术语表即失效');
  check(cacheKey('hello', base) !== cacheKey('hello', { ...base, extraPrompt: '口语化' }), 'cacheKey: 改追加提示词即失效');
} catch (err) {
  bad('import cache.mjs / cacheKey', err.message);
}

try {
  const { migrateSettings, resolveApiConfig, removeProvider, removeModel, upsertModel } =
    await load('src/shared/model-config.js');

  const legacy = migrateSettings({ apiBaseUrl: 'https://x.test/v1', apiKey: 'k1', model: 'foo' });
  check(legacy.providers.length === 1 && legacy.models.length === 1,
    'migrate: 老平铺配置迁成 1 供应商 1 模型', legacy.providers.length);
  check(legacy.activeModelId === 'm-legacy' && legacy.providers[0].apiKey === 'k1',
    'migrate: 老地址与密钥原样保留并选中', legacy.activeModelId);

  const blank = migrateSettings({});
  check(blank.providers.length >= 1 && blank.models.length >= 1, 'migrate: 空设置用内置供应商/模型', blank.providers.length);

  const cfg = resolveApiConfig(legacy);
  check(cfg?.apiBaseUrl === 'https://x.test/v1' && cfg?.model === 'foo', 'resolveApiConfig: 解析出地址与模型名', cfg);

  // 多供应商场景：删其中一个要连带删模型并把选中项重选到剩余模型（不依赖默认值数量）。
  const multi = migrateSettings({
    providers: [
      { id: 'p-a', label: 'A', apiBaseUrl: 'https://a.test/v1', apiKey: '' },
      { id: 'p-b', label: 'B', apiBaseUrl: 'https://b.test/v1', apiKey: '' },
    ],
    models: [
      { id: 'm-a', label: 'A 模型', providerId: 'p-a', model: 'a', vision: false },
      { id: 'm-b', label: 'B 模型', providerId: 'p-b', model: 'b', vision: false },
    ],
    activeModelId: 'm-a',
  });
  const dropped = removeProvider(multi, 'p-a');
  check(dropped.providers.length === multi.providers.length - 1, 'removeProvider: 供应商被删掉', dropped.providers.length);
  check(dropped.activeModelId === 'm-b' && dropped.models.every((m) => m.providerId !== 'p-a'),
    'removeProvider: 连带删模型并重选当前模型', dropped.activeModelId);

  // 回归：删掉唯一带模型的供应商会留下「有供应商、没有模型」的中间态，
  // 这时绝不能把整份配置（含密钥）重置成内置默认值。
  const orphan = migrateSettings({
    providers: [{ id: 'p-keep', label: '我的中转', apiBaseUrl: 'https://keep.test/v1', apiKey: 'secret' }],
    models: [],
    activeModelId: 'm-gone',
  });
  check(orphan.providers.length === 1 && orphan.providers[0].apiKey === 'secret',
    'migrate: 有供应商但模型为空时保留密钥', orphan.providers[0]?.apiKey);
  check(orphan.models.length === 0, 'migrate: 模型为空时不塞回默认模型', orphan.models.length);

  const afterDel = removeModel(blank, blank.activeModelId);
  check(afterDel.models.length === blank.models.length - 1 && afterDel.activeModelId !== blank.activeModelId,
    'removeModel: 顺延当前模型', afterDel.activeModelId);

  const added = upsertModel(blank.models, { label: '新', providerId: blank.providers[0].id, model: 'x' });
  check(added.length === blank.models.length + 1 && Boolean(added.at(-1).id), 'upsertModel: 无 id 时自动生成', added.at(-1));
} catch (err) {
  bad('import model-config.mjs', err.message);
}

try {
  const { matchSite, langMatches, decidePage, normalizePattern } = await load('src/shared/rules.js');

  check(normalizePattern('  HTTPS://Example.COM/docs/  ') === 'example.com/docs', 'normalizePattern: 去协议/空白/尾斜杠', normalizePattern('  HTTPS://Example.COM/docs/  '));

  check(matchSite('example.com', 'https://example.com/a') === true, 'matchSite: 精确主机');
  check(matchSite('example.com', 'https://news.example.com/a') === true, 'matchSite: 顺带匹配子域');
  check(matchSite('*.example.com', 'https://news.example.com/a') === true, 'matchSite: 通配子域命中');
  check(matchSite('*.example.com', 'https://example.com/a') === false, 'matchSite: *. 不匹配裸域');
  check(matchSite('example.com/docs/*', 'https://example.com/docs/x') === true, 'matchSite: 路径通配命中');
  check(matchSite('example.com/docs/*', 'https://example.com/blog/x') === false, 'matchSite: 路径不符则不命中');
  check(matchSite('http://127.0.0.1:8092', 'http://127.0.0.1:8092/chat') === true, 'matchSite: 本地带端口');
  check(matchSite('example.com', 'not a url') === false, 'matchSite: 非法网址不命中');

  check(langMatches(['en'], 'en-US') === true, 'langMatches: en 命中 en-US');
  check(langMatches(['en'], 'ja') === false, 'langMatches: en 不命中 ja');
  check(langMatches(['英语'], 'en-GB') === true, 'langMatches: 中文名「英语」等同 en');
  check(langMatches(['zh-CN'], 'zh') === false, 'langMatches: zh-CN 不反向命中 zh');

  const rules = {
    blockSites: ['bank.example.com'],
    autoSites: ['news.example.com'],
    alwaysLangs: ['en'],
    neverLangs: ['ja'],
  };
  check(decidePage(rules, { url: 'https://bank.example.com/x', lang: 'en' }).blocked === true,
    'decidePage: 禁用站点优先于语言自动');
  const neverOnAuto = decidePage(rules, { url: 'https://news.example.com/', lang: 'ja' });
  check(neverOnAuto.blocked === false && neverOnAuto.autoTranslate === false && neverOnAuto.reason === 'lang-never',
    'decidePage: 永不翻译的语言压过自动站点，但不禁用手动翻译', neverOnAuto);
  check(decidePage(rules, { url: 'https://blog.example.com/zh', lang: 'en' }).autoTranslate === true,
    'decidePage: 语言自动翻译命中');
  check(decidePage(rules, { url: 'https://blog.example.com/', lang: 'ja' }).autoTranslate === false,
    'decidePage: 永不翻译的语言不自动翻');
  const none = decidePage({}, { url: 'https://x.test/', lang: 'en' });
  check(none.blocked === false && none.autoTranslate === false, 'decidePage: 空规则什么都不做', none);
} catch (err) {
  bad('import rules.mjs', err.message);
}

try {
  const { measureParagraphLength, normalizeModelRouting, pickRouteTarget, isRoutingActive } =
    await load('src/shared/routing.js');
  const { resolveRoutedApiConfig, removeModel, removeProvider } =
    await load('src/shared/model-config.js');

  check(measureParagraphLength('  <b>Hello</b>  {{0}} world  ', 'chars') === 11,
    'measureParagraphLength: 剥离 HTML/占位符并折叠空白', measureParagraphLength('  <b>Hello</b>  {{0}} world  ', 'chars'));
  check(measureParagraphLength('你好ab', 'weighted_chars') === 6,
    'measureParagraphLength: CJK 字符按 2 加权', measureParagraphLength('你好ab', 'weighted_chars'));
  check(measureParagraphLength('你好ab', 'chars') === 4,
    'measureParagraphLength: chars 模式按纯字符数计', measureParagraphLength('你好ab', 'chars'));

  const norm = normalizeModelRouting(
    { enabled: true, shortMaxLength: 300, longMinLength: 200, shortModelId: 'm-gone', longModelId: 'm-long' },
    ['m-mid', 'm-long']
  );
  check(norm.longMinLength === 301, 'normalizeModelRouting: 保证 longMinLength > shortMaxLength', norm.longMinLength);
  check(norm.shortModelId === '' && norm.longModelId === 'm-long',
    'normalizeModelRouting: 清理已删除的模型引用', norm);

  const routingCfg = {
    enabled: true,
    metric: 'chars',
    shortMaxLength: 20,
    longMinLength: 50,
    shortModelId: 'm-short',
    longModelId: 'm-long',
  };
  check(pickRouteTarget('short text', routingCfg, 'm-mid').modelId === 'm-short', 'pickRouteTarget: 短段落命中短模型');
  check(pickRouteTarget('a'.repeat(30), routingCfg, 'm-mid').modelId === 'm-mid', 'pickRouteTarget: 中段落走当前模型');
  check(pickRouteTarget('a'.repeat(60), routingCfg, 'm-mid').modelId === 'm-long', 'pickRouteTarget: 长段落命中长模型');
  check(pickRouteTarget('short', { ...routingCfg, enabled: false }, 'm-mid').modelId === 'm-mid',
    'pickRouteTarget: 关闭开关时走当前模型');
  check(isRoutingActive(routingCfg, 'm-mid') === true, 'isRoutingActive: 路由开启且配置了不同模型');
  check(isRoutingActive({ ...routingCfg, shortModelId: 'm-mid', longModelId: '' }, 'm-mid') === false,
    'isRoutingActive: 目标与当前模型相同时不标为生效');

  const routedSettings = {
    providers: [
      { id: 'p-local', label: 'Local', apiBaseUrl: 'http://127.0.0.1:8092/v1', apiKey: '' },
      { id: 'p-cloud', label: 'Cloud', apiBaseUrl: 'https://cloud.test/v1', apiKey: 'sk-ok' },
      { id: 'p-nokey', label: 'NoKey', apiBaseUrl: 'https://nokey.test/v1', apiKey: '' },
    ],
    models: [
      { id: 'm-short', label: 'Fast', providerId: 'p-local', model: 'qwen-fast', vision: false },
      { id: 'm-mid', label: 'Balanced', providerId: 'p-cloud', model: 'mid-model', vision: false },
      { id: 'm-long', label: 'Strong', providerId: 'p-cloud', model: 'strong-model', vision: false },
      { id: 'm-unready', label: 'Unready', providerId: 'p-nokey', model: 'unready-model', vision: false },
    ],
    activeModelId: 'm-mid',
    chunkSize: 1200,
    modelRouting: routingCfg,
  };
  check(resolveRoutedApiConfig('hi', routedSettings)?.model === 'qwen-fast',
    'resolveRoutedApiConfig: 短段落切到本地快模型');
  check(resolveRoutedApiConfig('a'.repeat(30), routedSettings)?.model === 'mid-model',
    'resolveRoutedApiConfig: 中段落走当前模型');
  check(resolveRoutedApiConfig('a'.repeat(60), routedSettings)?.model === 'strong-model',
    'resolveRoutedApiConfig: 长段落切到高质量模型');
  check(
    resolveRoutedApiConfig('hi', { ...routedSettings, modelRouting: { ...routingCfg, shortModelId: 'm-unready' } })?.model === 'mid-model',
    'resolveRoutedApiConfig: 路由目标缺少远程 Key 时自动回退当前模型'
  );

  const afterDelModel = removeModel(routedSettings, 'm-short');
  check(afterDelModel.modelRouting.shortModelId === '', 'removeModel: 同步清理路由中的已删模型');
  const afterDelProv = removeProvider(routedSettings, 'p-local');
  check(afterDelProv.modelRouting.shortModelId === '', 'removeProvider: 同步清理路由中的已删供应商模型');

  const { resolveVisionApiConfig } = await load('src/shared/model-config.js');
  const visionSettings = {
    providers: [{ id: 'p-1', label: 'P', apiBaseUrl: 'https://p.test/v1', apiKey: 'sk-1' }],
    models: [
      { id: 'm-text', label: 'Text', providerId: 'p-1', model: 'text-only', vision: false },
      { id: 'm-vis', label: 'Vision', providerId: 'p-1', model: 'vision-pro', vision: true },
    ],
    activeModelId: 'm-text',
    imageModelId: 'm-vis',
  };
  check(resolveVisionApiConfig(visionSettings)?.model === 'vision-pro',
    'resolveVisionApiConfig: 优先使用独立指定的视觉模型');
  check(resolveVisionApiConfig({ ...visionSettings, imageModelId: '' })?.model === 'text-only',
    'resolveVisionApiConfig: 未指定时跟随当前模型');
  check(removeModel(visionSettings, 'm-vis').imageModelId === '',
    'removeModel: 删除独立视觉模型时自动清空 imageModelId');

  if (translator?.planRoutedBatches) {
    const tasks = translator.planRoutedBatches(
      ['hi', 'a'.repeat(30), 'ok', 'a'.repeat(60)],
      routedSettings
    );
    check(tasks.length === 3, 'planRoutedBatches: 按目标模型分成 3 个桶', tasks.length);
    const byModel = new Map(tasks.map((task) => [task.apiConfig?.model, task.indices]));
    check(JSON.stringify(byModel.get('qwen-fast')) === '[0,2]', 'planRoutedBatches: 短段落聚成同批', byModel.get('qwen-fast'));
    check(JSON.stringify(byModel.get('mid-model')) === '[1]', 'planRoutedBatches: 中段落独立分桶', byModel.get('mid-model'));
    check(JSON.stringify(byModel.get('strong-model')) === '[3]', 'planRoutedBatches: 长段落独立分桶', byModel.get('strong-model'));
    const skipped = translator.planRoutedBatches(['hi', 'a'.repeat(60)], routedSettings, { skipRouting: true });
    check(skipped.length === 1 && skipped[0].apiConfig?.model === 'mid-model', 'planRoutedBatches: skipRouting 跳过分桶');
  }
} catch (err) {
  bad('import routing.mjs / routed batching', err.message);
}

try {
  const { sanitizeSettingsForExport, parseImportedSettings, packForChromeSync, unpackFromChromeSync } =
    await load('src/shared/sync.js');

  const localCfg = {
    providers: [
      { id: 'p-ds', label: 'DeepSeek', apiBaseUrl: 'https://api.deepseek.com/v1', apiKey: 'sk-local-secret' },
    ],
    models: [
      { id: 'm-ds', label: 'DeepSeek', providerId: 'p-ds', model: 'deepseek-chat', vision: false },
    ],
    activeModelId: 'm-ds',
    glossary: 'prompt=提示词',
  };

  const stripped = sanitizeSettingsForExport(localCfg, { includeKeys: false });
  check(stripped.settings.providers[0].apiKey === '', 'sanitizeSettingsForExport: 默认剥离 API Key');
  const withKey = sanitizeSettingsForExport(localCfg, { includeKeys: true });
  check(withKey.settings.providers[0].apiKey === 'sk-local-secret', 'sanitizeSettingsForExport: 勾选时保留 API Key');

  const imported = parseImportedSettings(JSON.stringify(stripped), localCfg);
  check(imported.settings.providers[0].apiKey === 'sk-local-secret' && imported.preservedKeysCount === 1,
    'parseImportedSettings: 导入无密钥配置时自动保留本机 Key', imported.preservedKeysCount);

  let badJsonThrew = false;
  try { parseImportedSettings('{bad json', localCfg); } catch (e) { badJsonThrew = e?.code === 'INVALID_JSON'; }
  check(badJsonThrew, 'parseImportedSettings: 非法 JSON 抛 INVALID_JSON');

  const shards = packForChromeSync(localCfg, { includeKeys: false });
  const unpacked = unpackFromChromeSync(shards, localCfg);
  check(unpacked?.settings?.glossary === 'prompt=提示词' && unpacked.preservedKeysCount === 1,
    'pack/unpackForChromeSync: 分片往返一致并保留本机 Key');

  let quotaThrew = false;
  try { packForChromeSync({ ...localCfg, glossary: 'a=b\n'.repeat(3000) }); } catch (e) { quotaThrew = e?.code === 'SYNC_QUOTA_EXCEEDED'; }
  check(quotaThrew, 'packForChromeSync: 超单键配额抛 SYNC_QUOTA_EXCEEDED');
} catch (err) {
  bad('import sync.mjs', err.message);
}

// ---------------------------------------------------------------- 4. 一致性
console.log('\n[4/5] 其他一致性');
try {
  const { DEFAULT_SETTINGS } = await import(pathToFileURL(path.join(tmp, 'src/shared/defaults.mjs')).href);
  check(Array.isArray(DEFAULT_SETTINGS?.providers) && DEFAULT_SETTINGS.providers.length > 0,
    'shared/defaults.js 导出默认供应商', DEFAULT_SETTINGS?.providers?.length);
  check(Array.isArray(DEFAULT_SETTINGS?.models) && DEFAULT_SETTINGS.models.length > 0,
    'shared/defaults.js 导出默认模型', DEFAULT_SETTINGS?.models?.length);
  check(Number.isFinite(DEFAULT_SETTINGS?.maxCacheEntries), '默认设置包含 maxCacheEntries', DEFAULT_SETTINGS?.maxCacheEntries);
  check(DEFAULT_SETTINGS?.imageTranslate === false, '默认不翻译图片', DEFAULT_SETTINGS?.imageTranslate);
  check(DEFAULT_SETTINGS?.dynamicTranslate === true, '默认开启整页动态续翻', DEFAULT_SETTINGS?.dynamicTranslate);
  check(DEFAULT_SETTINGS?.inputTranslate === true && DEFAULT_SETTINGS?.inputTargetLang === 'English',
    '默认开启输入框 Alt+Enter 翻译且默认目标语言为 English', [DEFAULT_SETTINGS?.inputTranslate, DEFAULT_SETTINGS?.inputTargetLang]);
  check(Array.isArray(DEFAULT_SETTINGS?.rules?.blockSites) && Array.isArray(DEFAULT_SETTINGS?.rules?.neverLangs),
    '默认设置包含四类规则', Object.keys(DEFAULT_SETTINGS?.rules || {}));
  check(DEFAULT_SETTINGS?.modelRouting?.enabled === false && DEFAULT_SETTINGS?.modelRouting?.shortMaxLength === 120,
    '默认设置包含 modelRouting 且默认关闭', DEFAULT_SETTINGS?.modelRouting);

  const css = fs.readFileSync(path.join(root, 'src/content/content.css'), 'utf8');
  check(/\.saya-translation/.test(css), 'content.css 定义了 .saya-translation 样式');

  const content = CLASSIC.map((rel) => fs.readFileSync(path.join(root, rel), 'utf8')).join('\n');
  check(/saya-translation/.test(content), 'content.js 使用 .saya-translation 类名');
  check(/__sayaTranslatorLoaded/.test(content), 'content.js 具备重复注入保护');
  check(/pageEpoch/.test(content), 'content.js 有整页任务世代号（还原能作废旧任务）');
  check(/style\.display === 'contents'/.test(content), '整页翻译会继续遍历 display:contents 容器');
  check(/LINK_SELECTOR/.test(content) && /findSoleLink/.test(content), 'content.js 保护含链接段落不被替换成纯文本');
  check(/function translateEditable/.test(content) && /e\.key === 'Enter'/.test(content), 'content.js 支持输入框 Alt+Enter 翻译');
  check(/sayaModel/.test(content), 'content.js 在译文节点写入 data-saya-model 标记');
  check(/syncDynamicHref/.test(content), 'content.js 支持 SPA 切页重置动态续翻计数');
  const trCode = fs.readFileSync(path.join(root, 'src/background/translator.js'), 'utf8');
  check(/failedModelIds/.test(trCode), 'translator.js 支持整页路由熔断降级');
  check(/new MutationObserver/.test(content), 'content.js 支持 MutationObserver 动态内容续翻');
  check(/type: 'abort'/.test(content), 'content.js 会主动取消请求');

  const sw = fs.readFileSync(path.join(root, 'src/background/service-worker.js'), 'utf8');
  check(/msg\.type === 'abort'/.test(sw), 'service-worker.js 处理 abort 消息');
  check(/models:list/.test(sw), 'service-worker.js 提供模型列表接口');
  check(/rules:decide/.test(sw), 'service-worker.js 提供页面规则决策');
  check(/translate-images/.test(sw), 'service-worker.js 处理图片翻译请求');
  check(/resolveApiConfig/.test(sw), 'service-worker.js 按当前选中的模型取配置');
  check(/\.saya-image-box/.test(css), 'content.css 定义了图片译文底板样式');
  check(/function translateImages/.test(content), 'content.js 有图片翻译入口');
  check(/imageTranslate/.test(content), 'content.js 读取图片翻译开关');
} catch (err) {
  bad('一致性检查', err.message);
}

// ---------------------------------------------------------------- 5. 多语言
console.log('\n[5/5] 多语言（_locales）');
try {
  const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'));
  const zh = readJson('_locales/zh_CN/messages.json');
  const en = readJson('_locales/en/messages.json');

  const zhKeys = Object.keys(zh).sort();
  const enKeys = Object.keys(en).sort();
  check(zhKeys.length > 0, 'zh_CN 有文案条目', zhKeys.length);
  check(JSON.stringify(zhKeys) === JSON.stringify(enKeys),
    'zh_CN 与 en 的 key 完全一致',
    `zh=${zhKeys.length} en=${enKeys.length} 差集=${zhKeys.filter((k) => !enKeys.includes(k)).concat(enKeys.filter((k) => !zhKeys.includes(k))).join(',')}`);

  const manifest = readJson('manifest.json');
  check(manifest.default_locale === 'zh_CN', 'manifest 声明 default_locale=zh_CN', manifest.default_locale);
  check(manifest.name === '__MSG_extName__', 'manifest name 走 _locales', manifest.name);
  check(manifest.description === '__MSG_extDesc__', 'manifest description 走 _locales', manifest.description);

  // 每条 message 里用到的 $TOKEN$ 都必须在 placeholders 里定义，否则 Chrome 会拒绝加载
  const badPlaceholders = [];
  for (const [file, table] of [['zh_CN', zh], ['en', en]]) {
    for (const [key, entry] of Object.entries(table)) {
      const tokens = [...String(entry.message || '').matchAll(/\$([A-Za-z0-9_]+)\$/g)].map((m) => m[1].toLowerCase());
      const declared = Object.keys(entry.placeholders || {}).map((p) => p.toLowerCase());
      for (const token of tokens) {
        if (!declared.includes(token)) badPlaceholders.push(`${file}:${key}:${token}`);
      }
    }
  }
  check(badPlaceholders.length === 0, '所有 $TOKEN$ 都有 placeholders 定义', badPlaceholders.join(' ') || '—');

  // 代码与页面里引用的 key 必须两种语言都有
  const files = [];
  const walk = (dir) => {
    for (const name of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = `${dir}/${name.name}`;
      if (name.isDirectory()) walk(rel);
      else if (/\.(js|html)$/.test(name.name)) files.push(rel);
    }
  };
  walk('src');

  const used = new Set();
  for (const rel of files) {
    const text = fs.readFileSync(path.join(root, rel), 'utf8');
    for (const m of text.matchAll(/\bt\(\s*'([A-Za-z0-9_]+)'/g)) used.add(m[1]);
    for (const m of text.matchAll(/data-i18n(?:-title|-placeholder|-aria)?="([A-Za-z0-9_]+)"/g)) used.add(m[1]);
  }
  const missing = [...used].filter((k) => !zh[k] || !en[k]);
  check(used.size > 0, '代码/页面里引用了 i18n key', used.size);
  check(missing.length === 0, '引用的 key 在两种语言里都存在', missing.join(',') || '—');
} catch (err) {
  bad('多语言检查', err.message);
}

fs.rmSync(tmp, { recursive: true, force: true });

console.log(failed === 0 ? '\n全部通过 \u2713\n' : `\n${failed} 项失败 \u2717\n`);
process.exit(failed === 0 ? 0 : 1);
