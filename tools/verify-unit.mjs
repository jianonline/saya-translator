#!/usr/bin/env node
/**
 * 纯函数单元自检：`node tools/verify-unit.mjs`
 *
 * 覆盖 routing / translator / model-config / sync 四个纯逻辑模块，
 * 防止改路由档位、切批、解析、供应商/模型清理、导入导出时悄悄回归。
 * 零依赖（仅 node 内置 + 项目源码），需要真正的 Node 运行。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

import { pathToFileURL } from 'node:url';

// ESM 源文件没有 package.json 支撑，按 verify.mjs 的做法复制成 .mjs 再 import
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'saya-unit-'));

// 复制全部 ESM 源文件（import 链闭合）
const ESM_FILES = [];
for (const dir of ['src/shared', 'src/background']) {
  for (const f of fs.readdirSync(path.join(root, dir))) {
    if (f.endsWith('.js')) ESM_FILES.push(dir + '/' + f);
  }
}
for (const rel of ESM_FILES) {
  const dst = path.join(tmp, rel.replace(/\.js$/, '.mjs'));
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  const src = fs.readFileSync(path.join(root, rel), 'utf8')
    .replace(/(['"])(\.{1,2}\/[^'"]*)\.js\1/g, (_m, q, p) => `${q}${p}.mjs${q}`);
  fs.writeFileSync(dst, src);
}

const routing = await import(pathToFileURL(path.join(tmp, 'src/shared/routing.mjs')));
const cache = await import(pathToFileURL(path.join(tmp, 'src/background/cache.mjs')));
const modelConfig = await import(pathToFileURL(path.join(tmp, 'src/shared/model-config.mjs')));
const sync = await import(pathToFileURL(path.join(tmp, 'src/shared/sync.mjs')));
const translator = await import(pathToFileURL(path.join(tmp, 'src/background/translator.mjs')));

let failed = 0;
const ok = (msg) => console.log('  ✓ ' + msg);
const bad = (msg, detail) => {
  failed++;
  console.log('  ✗ ' + msg + (detail !== undefined ? '\n      ' + String(detail).slice(0, 500) : ''));
};
function check(cond, msg, actual) {
  if (cond) ok(msg);
  else bad(msg + '  (实际: ' + JSON.stringify(actual) + ')');
}

console.log('\n[1/5] routing：长度测量与路由档位');
check(routing.measureParagraphLength('') === 0, '空文本长度为 0', routing.measureParagraphLength(''));
check(routing.measureParagraphLength('你好世界') === 8, 'CJK 每字按 2 计', routing.measureParagraphLength('你好世界'));
check(routing.measureParagraphLength('hello') === 5, 'ASCII 按 1 计', routing.measureParagraphLength('hello'));
check(routing.measureParagraphLength('<p>hi {{1}}</p>') === 2, '剥离 HTML 与占位符', routing.measureParagraphLength('<p>hi {{1}}</p>'));
check(routing.measureParagraphLength('你好世界', 'chars') === 4, 'chars 模式只看纯字符数', routing.measureParagraphLength('你好世界', 'chars'));

const norm = routing.normalizeModelRouting({
  enabled: true, metric: 'weighted_chars', shortMaxLength: 500, longMinLength: 100,
  shortModelId: 'm-short', longModelId: 'm-long',
}, ['m-short', 'm-long']);
check(norm.longMinLength > norm.shortMaxLength, 'longMinLength 被抬到 shortMaxLength+1 以上', norm);
check(norm.enabled === true, 'enabled 保留', norm);

const normStale = routing.normalizeModelRouting({
  enabled: true, shortModelId: 'm-deleted', longModelId: 'm-kept',
}, ['m-kept']);
check(normStale.shortModelId === '' && normStale.longModelId === 'm-kept', '传入 validModelIds 时清掉已删模型', normStale);

const target = routing.pickRouteTarget('短文', { enabled: true, shortModelId: 'm-short', longModelId: 'm-long' }, 'm-active', ['m-active', 'm-short', 'm-long']);
check(target.tier === 'short' && target.modelId === 'm-short', '短段走短模型', target);

const longText = '长'.repeat(700);
const longTarget = routing.pickRouteTarget(longText, { enabled: true, shortModelId: 'm-short', longModelId: 'm-long' }, 'm-active', ['m-active', 'm-short', 'm-long']);
check(longTarget.tier === 'long' && longTarget.modelId === 'm-long', '长段走长模型', longTarget);

const midTarget = routing.pickRouteTarget('a'.repeat(300), { enabled: true, shortModelId: 'm-short', longModelId: 'm-long' }, 'm-active', ['m-active', 'm-short', 'm-long']);
check(midTarget.tier === 'medium' && midTarget.modelId === 'm-active', '中段走当前模型', midTarget);

const disabled = routing.pickRouteTarget('短文', { enabled: false, shortModelId: 'm-short' }, 'm-active');
check(disabled.tier === 'default' && disabled.modelId === 'm-active', '路由关闭时跟随当前模型', disabled);

check(routing.isRoutingActive({ enabled: true, shortModelId: 'm-short' }, 'm-active') === true, '实质路由（短≠当前）= true', null);
check(routing.isRoutingActive({ enabled: true, shortModelId: 'm-active' }, 'm-active') === false, '同模型路由 = false', null);
check(routing.isRoutingActive({ enabled: false, shortModelId: 'm-short' }, 'm-active') === false, '关闭路由 = false', null);

console.log('\n[2/5] translator：切批与解析');
const batches = translator.splitIntoBatches(['a'.repeat(3000), 'b', 'c'], 1200);
check(batches.length === 2 && JSON.stringify(batches[0]) === '[0]' && JSON.stringify(batches[1]) === '[1,2]', '超长段独占一批', batches);

const batchesEmpty = translator.splitIntoBatches(['', '   ', 'ok'], 1200);
check(batchesEmpty.length === 1 && JSON.stringify(batchesEmpty[0]) === '[2]', '空段落被跳过', batchesEmpty);

let parsed = translator.parseBatchOutput('<<<1>>> 你好\n<<<2>>> 世界', 2);
check(parsed.size === 2 && parsed.get(1) === '你好' && parsed.get(2) === '世界', 'angle 格式解析', [...parsed.entries()]);

let parsedAngle = translator.parseBatchOutput('前言\n<<<1>>> 甲\n<<<2>>> 乙', 2);
check(parsedAngle.get(1) === '甲' && parsedAngle.get(2) === '乙', 'angle 格式忽略前言', [...parsedAngle.entries()]);

let parsedRelaxed = translator.parseBatchOutput('**<<< 1 >>>** 甲\n<<< 2 >>> 乙', 2);
check(parsedRelaxed.get(1) === '甲' && parsedRelaxed.get(2) === '乙', 'angle 格式兼容空格与加粗标记', [...parsedRelaxed.entries()]);

parsed = translator.parseBatchOutput('[1] 一\n[2] 二\n[9] 越界', 2);
check(parsed.size === 2 && !parsed.has(9), '越界编号丢弃', [...parsed.keys()]);

check(translator.cleanupOutput('<think>分析</think> 译文：你好', '') === '你好', 'think 块与前缀剥离', translator.cleanupOutput('<think>分析</think> 译文：你好', ''));
check(translator.cleanupOutput('“你好世界”', '你好世界') === '你好世界', '源文非引号时剥离译文引号', translator.cleanupOutput('“你好世界”', '你好世界'));
check(translator.cleanupOutput('“你好世界”', '“你好世界”') === '“你好世界”', '源文本身是引号时保留', translator.cleanupOutput('“你好世界”', '“你好世界”'));
check(translator.cleanupOutput('“你好”，他说，“再见”', 'Hello, he said, goodbye') === '“你好”，他说，“再见”', '多段引用句不误剥离首尾引号', translator.cleanupOutput('“你好”，他说，“再见”', 'Hello, he said, goodbye'));
check(translator.cleanupOutput('"foo" and "bar"', 'foo and bar') === '"foo" and "bar"', '英文双段引号不误剥离首尾引号', translator.cleanupOutput('"foo" and "bar"', 'foo and bar'));

const baseSettings = {
  providers: [{ id: 'p1', label: 'P', apiBaseUrl: 'https://api.example.com/v1', apiKey: 'sk-test' }],
  models: [
    { id: 'm1', label: 'M1', providerId: 'p1', model: 'm1', vision: false },
    { id: 'm2', label: 'M2', providerId: 'p1', model: 'm2', vision: false },
  ],
  activeModelId: 'm1',
  temperature: 0.2,
  modelRouting: { enabled: false, metric: 'weighted_chars', shortMaxLength: 120, longMinLength: 600, shortModelId: '', longModelId: '' },
  chunkSize: 1200,
  sourceLang: '自动识别',
  glossary: '',
  extraPrompt: '',
};

const plan = translator.planRoutedBatches(['hello', 'world'], baseSettings);
check(plan.length === 1 && plan[0].indices.join(',') === '0,1', '未路由时单分桶', plan.map((p) => p.indices));

const routedSettings = {
  ...baseSettings,
  modelRouting: { enabled: true, metric: 'weighted_chars', shortMaxLength: 50, longMinLength: 100, shortModelId: 'm2', longModelId: 'm2' },
};
const planRouted = translator.planRoutedBatches(['短段', '长'.repeat(200)], routedSettings);
check(planRouted.length === 1 && planRouted[0].apiConfig?.modelId === 'm2' && planRouted[0].routed === true, '路由启用后短段落走目标模型', planRouted.map((p) => ({ indices: p.indices, modelId: p.apiConfig?.modelId, routed: p.routed })));

console.log('\n[3/5] model-config：迁移与清理');
const legacy = modelConfig.migrateSettings({ apiBaseUrl: 'https://x/v1', apiKey: 'sk-legacy', model: 'gpt-x', targetLang: '中文' });
check(legacy.providers[0].id === 'p-legacy' && legacy.providers[0].apiKey === 'sk-legacy', '遗留单供应商迁移', legacy.providers[0]);
check(legacy.models[0].id === 'm-legacy' && legacy.models[0].model === 'gpt-x' && legacy.activeModelId === 'm-legacy', '遗留模型迁移', { activeModelId: legacy.activeModelId, models: legacy.models });

const pruned = modelConfig.migrateSettings({
  providers: [{ id: 'p1', label: 'P1', apiBaseUrl: 'https://x', apiKey: 'k' }],
  models: [{ id: 'm1', label: 'M1', providerId: 'p1', model: 'm1', vision: false }],
  activeModelId: 'm-gone',
});
check(pruned.activeModelId === 'm1', '失效 activeModelId 落回首个模型', pruned.activeModelId);

const visionDropped = modelConfig.migrateSettings({
  providers: [{ id: 'p1', label: 'P1', apiBaseUrl: 'https://x', apiKey: 'k' }],
  models: [{ id: 'm1', label: 'M1', providerId: 'p1', model: 'm1', vision: false }],
  activeModelId: 'm1',
  imageModelId: 'm1',
});
check(visionDropped.imageModelId === '', '非视觉模型不得当作图片模型', visionDropped.imageModelId);

const removed = modelConfig.removeProvider({
  providers: [
    { id: 'p1', label: 'P1', apiBaseUrl: 'https://x', apiKey: 'k1' },
    { id: 'p2', label: 'P2', apiBaseUrl: 'https://y', apiKey: 'k2' },
  ],
  models: [
    { id: 'm1', label: 'M1', providerId: 'p1', model: 'm1', vision: false },
    { id: 'm2', label: 'M2', providerId: 'p2', model: 'm2', vision: false },
  ],
  activeModelId: 'm1',
  modelRouting: { enabled: true, metric: 'weighted_chars', shortMaxLength: 120, longMinLength: 600, shortModelId: 'm1', longModelId: '' },
}, 'p1');
check(removed.providers.length === 1 && removed.models.length === 1 && removed.models[0].id === 'm2', '删除供应商连带删模型', { providers: removed.providers.length, models: removed.models.map((m) => m.id) });
check(removed.activeModelId === 'm2', '删除激活模型后回落到剩余模型', removed.activeModelId);
check(removed.modelRouting.shortModelId === '', '清空被删模型的路由引用', removed.modelRouting);

check(modelConfig.isLocalEndpoint('http://localhost:11434/v1') === true, 'localhost 识别为本地', true);
check(modelConfig.isLocalEndpoint('http://127.0.0.1:8080/v1') === true, '127.0.0.1 识别为本地', true);
check(modelConfig.isLocalEndpoint('https://api.example.com/v1') === false, '远程地址非本地', false);

const config = modelConfig.resolveApiConfig({
  providers: [{ id: 'p1', label: 'P1', apiBaseUrl: 'https://x', apiKey: 'k' }],
  models: [{ id: 'm1', label: 'M1', providerId: 'p1', model: 'm1', vision: false }],
  activeModelId: 'm1',
});
check(config?.modelId === 'm1' && config?.apiBaseUrl === 'https://x' && config?.apiKey === 'k', 'resolveApiConfig 组装完整配置', config);

const cfgNull = modelConfig.resolveApiConfig({
  providers: [{ id: 'p1', label: 'P1', apiBaseUrl: 'https://x', apiKey: 'k' }],
  models: [{ id: 'm1', label: 'M1', providerId: 'p1', model: 'm1', vision: false }],
  activeModelId: 'm-missing',
});
check(cfgNull?.modelId === 'm1', 'activeModelId 缺失时回落到首个模型', cfgNull?.modelId);
const cfgByIdNull = modelConfig.resolveApiConfigById({
  providers: [{ id: 'p1', label: 'P1', apiBaseUrl: 'https://x', apiKey: 'k' }],
  models: [{ id: 'm1', label: 'M1', providerId: 'p1', model: 'm1', vision: false }],
  activeModelId: 'm1',
}, 'm-missing');
check(cfgByIdNull === null, '按 id 解析缺失模型返回 null', cfgByIdNull);

console.log('\n[4/5] sync：导出导入与分片');
const exportPkg = sync.sanitizeSettingsForExport({
  providers: [{ id: 'p1', label: 'P1', apiBaseUrl: 'https://x', apiKey: 'sk-secret' }],
  models: [{ id: 'm1', label: 'M1', providerId: 'p1', model: 'm1', vision: false }],
  activeModelId: 'm1',
}, { includeKeys: false });
check(exportPkg.settings.providers[0].apiKey === '', '导出默认剔除 API Key', exportPkg.settings.providers[0].apiKey);

const exportWithKeys = sync.sanitizeSettingsForExport({
  providers: [{ id: 'p1', label: 'P1', apiBaseUrl: 'https://x', apiKey: 'sk-secret' }],
  models: [{ id: 'm1', label: 'M1', providerId: 'p1', model: 'm1', vision: false }],
  activeModelId: 'm1',
}, { includeKeys: true });
check(exportWithKeys.settings.providers[0].apiKey === 'sk-secret', 'includeKeys=true 保留 Key', exportWithKeys.settings.providers[0].apiKey);

const imported = sync.parseImportedSettings({
  format: 'saya-translator-settings', version: 1, includeKeys: false,
  settings: {
    providers: [{ id: 'p1', label: 'P1', apiBaseUrl: 'https://x', apiKey: '' }],
    models: [{ id: 'm1', label: 'M1', providerId: 'p1', model: 'm1', vision: false }],
    activeModelId: 'm1',
  },
}, {
  providers: [{ id: 'p1', label: 'P1', apiBaseUrl: 'https://x', apiKey: 'sk-local' }],
  models: [{ id: 'm1', label: 'M1', providerId: 'p1', model: 'm1', vision: false }],
  activeModelId: 'm1',
});
check(imported.settings.providers[0].apiKey === 'sk-local' && imported.preservedKeysCount === 1, '导入时保留本机 Key（按 id 匹配）', { key: imported.settings.providers[0].apiKey, n: imported.preservedKeysCount });

const head = sync.buildBasicAuthHeader('user', 'pass');
check(head === 'Basic ' + Buffer.from('user:pass', 'utf8').toString('base64'), 'Basic 认证头正确', head);

const url = sync.buildWebdavFileUrl('https://dav.example.com/sync/');
check(url === 'https://dav.example.com/sync/saya-translator-settings.json', '目录式地址拼文件名', url);
check(sync.buildWebdavFileUrl('https://dav.example.com/a.json') === 'https://dav.example.com/a.json', '直接 json 地址原样返回', sync.buildWebdavFileUrl('https://dav.example.com/a.json'));

const shards = sync.packForChromeSync({
  providers: [{ id: 'p1', label: 'P1', apiBaseUrl: 'https://x', apiKey: 'sk-secret' }],
  models: [{ id: 'm1', label: 'M1', providerId: 'p1', model: 'm1', vision: false }],
  activeModelId: 'm1',
});
check(Object.keys(shards).length === 5, '分片恰好 5 个（含独立术语表分片）', Object.keys(shards));
check(shards.sayaSyncMeta.includeKeys === false, '默认分片剔除 Key', shards.sayaSyncMeta.includeKeys);

const unpacked = sync.unpackFromChromeSync(shards);
check(unpacked?.settings?.activeModelId === 'm1' && unpacked.settings.providers[0].apiKey === '', '分片往返还原', { activeModelId: unpacked?.settings?.activeModelId, key: unpacked?.settings?.providers?.[0]?.apiKey });

console.log('\n[5/5] cache 与 llm：缓存键稳定性与推理模型识别');
const llm = await import(pathToFileURL(path.join(tmp, 'src/background/llm.mjs')));
check(llm.isReasoningModel('o3-mini') === true, 'o3-mini 识别为推理模型');
check(llm.isReasoningModel('openai/o3-mini') === true, '带前缀 openai/o3-mini 识别为推理模型');
check(llm.isReasoningModel('openai/gpt-5-mini') === true, '带前缀 openai/gpt-5-mini 识别为推理模型');
check(llm.isReasoningModel('deepseek-ai/DeepSeek-R1') === true, 'deepseek-ai/DeepSeek-R1 识别为推理模型');
check(llm.isReasoningModel('Qwen/QwQ-32B') === true, 'Qwen/QwQ-32B 识别为推理模型');
check(llm.isReasoningModel('deepseek-chat') === false, 'deepseek-chat 为普通模型');

const baseCfg = {
  model: 'm1', apiKey: 'k1', targetLang: '简体中文', sourceLang: '自动识别',
  apiBaseUrl: 'https://x', glossary: '', extraPrompt: '', temperature: 0.2,
  timeoutMs: 60000, stream: true, modelRouting: { enabled: false },
};
const k1 = cache.cacheKey('text', baseCfg);
const k1Again = cache.cacheKey('text', baseCfg);
check(k1 === k1Again, '相同输入生成相同键', k1);

const kModel = cache.cacheKey('text', { ...baseCfg, model: 'm2' });
check(kModel !== k1, '换模型键不同', null);
const kTemp = cache.cacheKey('text', { ...baseCfg, temperature: 0.5 });
check(kTemp !== k1, '换 temperature 键不同', null);
const kText = cache.cacheKey('different', baseCfg);
check(kText !== k1, '换原文键不同', null);
check(cache.cacheKey('text', { ...baseCfg, stream: false }) === k1, 'stream 切换不击穿缓存');
check(cache.cacheKey('text', { ...baseCfg, timeoutMs: 30000 }) === k1, 'timeoutMs 改动不击穿缓存');
check(cache.cacheKey('text', { ...baseCfg, apiKey: 'k2' }) === k1, 'apiKey 轮换不击穿缓存');
check(cache.cacheKey('text', { ...baseCfg, modelRouting: { enabled: true, shortModelId: 'm2' } }) === k1, '路由阈值改动不击穿缓存');

// 回归：parseBatchOutput 允许 <think> 前带换行/空白，防止思考块内示例污染结果
const parsedThinkLead = translator.parseBatchOutput('\n  <think>考虑 <<<1>>> 假结果</think>\n<<<1>>> 真甲\n<<<2>>> 真乙', 2);
check(parsedThinkLead.get(1) === '真甲' && parsedThinkLead.get(2) === '真乙', 'batch think 前导换行正确剥离', [...parsedThinkLead.entries()]);

// 回归：rules 路径规则兼容尾部斜杠与查询参数
const rules = await import(pathToFileURL(path.join(tmp, 'src/shared/rules.mjs')));
check(rules.matchSite('https://example.com/docs/', 'https://example.com/docs/') === true, '带尾部斜杠的路径规则匹配自身 URL');
check(rules.matchSite('https://example.com/docs/', 'https://example.com/docs?tab=1') === true, '无 query 路径规则匹配带查询参数的 URL');
check(rules.matchSite('example.com/docs/*', 'https://example.com/docs/guide/intro') === true, '通配路径规则正常匹配');
check(rules.matchSite('example.com/docs', 'https://example.com/blog') === false, '无关路径不误匹配');

// 回归：cache 16 分片桶落盘与旧版单键迁移
const memStore = { translationCache: { legacyKey: { v: '旧译文', t: 1000 } } };
globalThis.chrome = {
  storage: {
    local: {
      async get(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        const out = {};
        for (const k of list) if (Object.prototype.hasOwnProperty.call(memStore, k)) out[k] = memStore[k];
        return out;
      },
      async set(obj) {
        Object.assign(memStore, obj);
      },
      async remove(keys) {
        const list = Array.isArray(keys) ? keys : [keys];
        for (const k of list) delete memStore[k];
      },
    },
  },
};
check(await cache.get('legacyKey') === '旧译文', '分片缓存冷加载自动兼容旧版单键');
await cache.put('newKey', '新译文');
await cache.flush();
check(!('translationCache' in memStore), '分片缓存落盘后自动清理旧版单键');
check(await cache.size() === 2 && await cache.get('newKey') === '新译文', '分片缓存读写与计数正确');
await cache.clear();
check(await cache.size() === 0 && Object.keys(memStore).length === 0, '分片缓存清空所有桶');

// 回归：1 段路由批次失败时不再被 fillIndividually 静默吞掉，正确触发主模型降级
{
  const origFetch = globalThis.fetch;
  const calledModels = [];
  globalThis.fetch = async (_url, init) => {
    const body = JSON.parse(init?.body || '{}');
    calledModels.push(body.model);
    if (body.model === 'm2') {
      return new Response('server error', { status: 500 });
    }
    return new Response(JSON.stringify({
      choices: [{ message: { content: '主模型兜底译文' } }],
    }), { status: 200, headers: { 'Content-Type': 'application/json' } });
  };
  try {
    const resMap = new Map();
    await translator.translateNodes(
      ['Hi'],
      { ...routedSettings, targetLang: '简体中文', concurrency: 1, timeoutMs: 5000 },
      {
        onResults: (items) => {
          for (const it of items) resMap.set(it.index, it.text);
        },
        overrides: { bypassCache: true },
      }
    );
    check(
      calledModels.includes('m2') && calledModels.includes('m1') && resMap.get(0) === '主模型兜底译文',
      '单段路由批次失败时向上抛错并自动回落到主模型',
      { calledModels, translated: resMap.get(0) }
    );
  } finally {
    globalThis.fetch = origFetch;
  }
}

// 回归：pdf-extract.js 间接 /Contents 数组与缩放 Tm + Td 矩阵位移
{
  const pdfExtract = await import(pathToFileURL(path.join(tmp, 'src/shared/pdf-extract.mjs')));

  const makeSimplePdf = (objs) => {
    const body = objs.map((o) => `${o.id} 0 obj\n${o.body}\nendobj`).join('\n');
    return new TextEncoder().encode(`%PDF-1.4\n${body}\ntrailer\n<< /Root 1 0 R >>\n%%EOF`);
  };

  // (a) 间接数组形式的 /Contents（指向数组对象 10 0 R -> [4 0 R 5 0 R]）
  const s1 = 'BT /F1 12 Tf 72 720 Td (Hello from stream one.) Tj ET';
  const s2 = 'BT /F1 12 Tf 72 680 Td (Hello from stream two.) Tj ET';
  const indirectPdf = makeSimplePdf([
    { id: 1, body: '<< /Type /Catalog /Pages 2 0 R >>' },
    { id: 2, body: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
    { id: 3, body: '<< /Type /Page /Parent 2 0 R /Contents 10 0 R >>' },
    { id: 10, body: '[4 0 R 5 0 R]' },
    { id: 4, body: `<< /Length ${s1.length} >>\nstream\n${s1}\nendstream` },
    { id: 5, body: `<< /Length ${s2.length} >>\nstream\n${s2}\nendstream` },
  ]);
  const indirectRes = await pdfExtract.extractPdfText(indirectPdf);
  const indirectParas = indirectRes.pages[0]?.paragraphs || [];
  check(
    indirectRes.hasText && indirectParas.length === 2
      && indirectParas[0].includes('stream one') && indirectParas[1].includes('stream two'),
    'PDF /Contents 指向间接数组对象时完整提取各段流',
    indirectParas
  );

  // (b) 缩放 Tm（12 0 0 12 72 720 Tm）下 Td 位移正确按矩阵缩放，不折叠到同一基线
  const scaledStream = 'BT /F1 1 Tf 12 0 0 12 72 720 Tm (First paragraph line) Tj 0 -3 Td (Second paragraph line) Tj ET';
  const scaledPdf = makeSimplePdf([
    { id: 1, body: '<< /Type /Catalog /Pages 2 0 R >>' },
    { id: 2, body: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
    { id: 3, body: '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>' },
    { id: 4, body: `<< /Length ${scaledStream.length} >>\nstream\n${scaledStream}\nendstream` },
  ]);
  const scaledRes = await pdfExtract.extractPdfText(scaledPdf);
  const scaledParas = scaledRes.pages[0]?.paragraphs || [];
  check(
    scaledParas.length === 2
      && scaledParas[0] === 'First paragraph line'
      && scaledParas[1] === 'Second paragraph line',
    'PDF 缩放 Tm 后 Td 位移按文本行矩阵换算，段落不折叠',
    scaledParas
  );
  // (c) Form XObject 携带 /Matrix 缩放与平移时正确参与坐标换算
  const pageStream = 'q /Fm1 Do Q';
  const formStream = 'BT /F1 12 Tf 0 0 Td (Form top line) Tj 0 -30 Td (Form second line) Tj ET';
  const xobjPdf = makeSimplePdf([
    { id: 1, body: '<< /Type /Catalog /Pages 2 0 R >>' },
    { id: 2, body: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
    { id: 3, body: '<< /Type /Page /Parent 2 0 R /Resources << /XObject << /Fm1 5 0 R >> >> /Contents 4 0 R >>' },
    { id: 4, body: `<< /Length ${pageStream.length} >>\nstream\n${pageStream}\nendstream` },
    { id: 5, body: `<< /Type /XObject /Subtype /Form /Matrix [1 0 0 1 72 720] /Length ${formStream.length} >>\nstream\n${formStream}\nendstream` },
  ]);
  const xobjRes = await pdfExtract.extractPdfText(xobjPdf);
  const xobjParas = xobjRes.pages[0]?.paragraphs || [];
  check(
    xobjParas.length === 2 && xobjParas[0] === 'Form top line' && xobjParas[1] === 'Form second line',
    'PDF Form XObject /Matrix 正确合并到 CTM 并保持段落分离',
    xobjParas
  );
}

// 回归：prompt.js 术语表含箭头与冒号时优先按 -> 拆分，不破坏 std::vector / URL
{
  const promptMod = await import(pathToFileURL(path.join(tmp, 'src/background/prompt.mjs')));
  const sys = promptMod.buildSystemPrompt({
    targetLang: '简体中文',
    glossary: 'std::vector -> 动态数组\nhttps://example.com -> 示例站点',
  });
  check(
    sys.includes('- std::vector → 动态数组') && sys.includes('- https://example.com → 示例站点'),
    'prompt 术语表优先按 -> 拆分，不误拆原文中的冒号',
    sys.slice(-160)
  );
}

// 回归（v1.0.34）：routing 数学比较符不被误当 HTML 标签、model-config 孤立模型过滤与透明度边界、多段 think、vision 负坐标框、PDF 内联图像/内联字体/非 BMP bfrange
{
  check(
    routing.measureParagraphLength('a < b && c > d', 'chars') === 14,
    'routing 保留数学比较表达式，不误当 HTML 标签剥离',
    routing.measureParagraphLength('a < b && c > d', 'chars')
  );

  const cleanedCfg = modelConfig.migrateSettings({
    providers: [{ id: 'p1', label: 'P1', apiBaseUrl: 'https://x', apiKey: 'k' }],
    models: [
      { id: 'm1', label: 'M1', providerId: 'p1', model: 'm1', vision: false },
      { id: 'm-orphan', label: 'Orphan', providerId: 'p-missing', model: 'mx', vision: false },
    ],
    activeModelId: 'm-orphan',
    imageOverlayOpacity: 5,
  });
  check(
    cleanedCfg.models.length === 1 && cleanedCfg.models[0].id === 'm1' && cleanedCfg.activeModelId === 'm1',
    'migrateSettings 过滤无对应供应商的孤立模型并回落 activeModelId',
    { models: cleanedCfg.models.map((m) => m.id), active: cleanedCfg.activeModelId }
  );
  check(
    cleanedCfg.imageOverlayOpacity === 1,
    'migrateSettings 将越界 imageOverlayOpacity 钳制到 [0.3, 1]',
    cleanedCfg.imageOverlayOpacity
  );

  check(
    translator.cleanupOutput('<think>a</think>\n<think>b</think>\n真正译文', '') === '真正译文',
    'cleanupOutput 完整剥离多段连续前置 think 块',
    translator.cleanupOutput('<think>a</think>\n<think>b</think>\n真正译文', '')
  );

  const vision = await import(pathToFileURL(path.join(tmp, 'src/background/vision.mjs')));
  const negPartial = vision.parseVisionResult('{"texts":[{"text":"A","translation":"甲","box":[-0.05,0.1,0.3,0.2]}]}');
  check(
    negPartial.items.length === 1
      && negPartial.items[0].box.x === 0
      && Math.abs(negPartial.items[0].box.w - 0.25) < 1e-6,
    'vision 负起始坐标裁剪后保持右边界不变',
    negPartial.items[0]?.box
  );
  const negOffscreen = vision.parseVisionResult('{"texts":[{"text":"B","translation":"乙","box":[-0.5,0.1,0.2,0.2]}]}');
  check(
    negOffscreen.items.length === 0,
    'vision 完全位于画布左侧外的负坐标框被正确丢弃',
    negOffscreen.items
  );

  const pdfExtract = await import(pathToFileURL(path.join(tmp, 'src/shared/pdf-extract.mjs')));
  const makeSimplePdf = (objs) => {
    const body = objs.map((o) => `${o.id} 0 obj\n${o.body}\nendobj`).join('\n');
    return new TextEncoder().encode(`%PDF-1.4\n${body}\ntrailer\n<< /Root 1 0 R >>\n%%EOF`);
  };
  const inlineImgStream = 'BT /F1 12 Tf 72 720 Td (Before image) Tj ET\nBI /W 2 /H 2 /CS /G /BPC 8 ID (unclosed_paren<<\x00\x01 EI\nBT /F1 12 Tf 72 680 Td (After image) Tj ET';
  const inlineImgPdf = makeSimplePdf([
    { id: 1, body: '<< /Type /Catalog /Pages 2 0 R >>' },
    { id: 2, body: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
    { id: 3, body: '<< /Type /Page /Parent 2 0 R /Contents 4 0 R >>' },
    { id: 4, body: `<< /Length ${inlineImgStream.length} >>\nstream\n${inlineImgStream}\nendstream` },
  ]);
  const inlineImgRes = await pdfExtract.extractPdfText(inlineImgPdf);
  const inlineImgParas = inlineImgRes.pages[0]?.paragraphs || [];
  check(
    inlineImgParas.length === 2 && inlineImgParas[0] === 'Before image' && inlineImgParas[1] === 'After image',
    'PDF 内联图像 BI..ID..EI 中的未闭合括号不吞掉后续文本',
    inlineImgParas
  );

  const cmapStream = '1 beginbfrange\n<0001> <0002> <D835DC4E>\nendbfrange';
  const surrogateStream = 'BT /F1 12 Tf 72 720 Td <00010002> Tj ET';
  const surrogatePdf = makeSimplePdf([
    { id: 1, body: '<< /Type /Catalog /Pages 2 0 R >>' },
    { id: 2, body: '<< /Type /Pages /Kids [3 0 R] /Count 1 >>' },
    { id: 3, body: '<< /Type /Page /Parent 2 0 R /Resources << /Font << /F1 << /Type /Font /ToUnicode 5 0 R >> >> >> /Contents 4 0 R >>' },
    { id: 4, body: `<< /Length ${surrogateStream.length} >>\nstream\n${surrogateStream}\nendstream` },
    { id: 5, body: `<< /Length ${cmapStream.length} >>\nstream\n${cmapStream}\nendstream` },
  ]);
  const surrogateRes = await pdfExtract.extractPdfText(surrogatePdf);
  const surrogateText = surrogateRes.pages[0]?.paragraphs?.[0] || '';
  check(
    surrogateText === '\u{1D44E}\u{1D44F}',
    'PDF 内联字体字典与非 BMP UTF-16 代理对 bfrange 正确解码',
    surrogateText
  );
}

console.log(failed === 0 ? '\n全部通过 ✓' : `\n${failed} 项失败 ✗`);
process.exit(failed === 0 ? 0 : 1);
