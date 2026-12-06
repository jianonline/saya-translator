#!/usr/bin/env node
/**
 * vision.js 自检：`node tools/verify-image.mjs`
 *
 * 和 tools/verify.mjs 同一个套路：src/background/*.js 是 ESM 但目录里没有 package.json，
 * Node 会按 CJS 处理，直接 import 会报错。所以把 vision.js / llm.js 复制到临时目录、
 * 改名 .mjs、同步改写相对 import 的后缀，再从副本 import。
 *
 * 必须用真正的 Node（不是 DSH 的 node.cmd shim）：
 *   "C:\Users\HERMIT\AppData\Local\Programs\Strata\node\node.exe" tools\verify-image.mjs
 *
 * 这里只测纯逻辑，不联网、不调模型：
 *   - loadImageForVision 用 data: URL 验证「非图片 content-type 抛错」这条前置分支；
 *   - 解码 / 缩放依赖 createImageBitmap + OffscreenCanvas，Node 没有，留给浏览器环境。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DEPENDENCIES = ['src/background/vision.js', 'src/background/llm.js'];

let failed = 0;
let passed = 0;
const ok = (msg) => {
  passed++;
  console.log('  \u2713 ' + msg);
};
const bad = (msg, detail) => {
  failed++;
  console.log(
    '  \u2717 ' + msg +
    (detail !== undefined ? '\n      ' + String(detail).trim().split('\n').slice(0, 6).join('\n      ') : '')
  );
};
function check(cond, msg, actual) {
  if (cond) ok(msg);
  else bad(msg + '  (实际: ' + JSON.stringify(actual) + ')');
}
const near = (a, b, eps = 1e-6) => typeof a === 'number' && Math.abs(a - b) <= eps;

// ---------------------------------------------------------------- 准备副本
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'saya-vision-'));

function copyEsm(rel) {
  const src = fs.readFileSync(path.join(root, rel), 'utf8')
    // './llm.js' -> './llm.mjs'
    .replace(/(['"])(\.{1,2}\/[^'"]*)\.js\1/g, (_m, q, p) => `${q}${p}.mjs${q}`);
  const dst = path.join(tmp, rel.replace(/\.js$/, '.mjs'));
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  fs.writeFileSync(dst, src);
  return dst;
}

let vision = null;
try {
  for (const rel of DEPENDENCIES) copyEsm(rel);
  vision = await import(pathToFileURL(path.join(tmp, 'src/background/vision.mjs')).href);
} catch (err) {
  bad('import vision.mjs', err?.stack || err);
}

if (!vision) {
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log('\n1 项失败 \u2717\n');
  process.exit(1);
}

const { loadImageForVision, buildVisionMessages, parseVisionResult, translateImage } = vision;

console.log('\n[1/9] 导出的函数');
check(typeof loadImageForVision === 'function', '导出 loadImageForVision');
check(typeof buildVisionMessages === 'function', '导出 buildVisionMessages');
check(typeof parseVisionResult === 'function', '导出 parseVisionResult');
check(typeof translateImage === 'function', '导出 translateImage');
{
  const source = fs.readFileSync(path.join(root, 'src/background/vision.js'), 'utf8');
  // 注释里提到 "chrome.*" 不算依赖，先去掉注释再查真实代码
  const code = source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  check(!/\bchrome\s*\./.test(code), 'vision.js 不依赖 chrome.* API（可在 Node 里直接跑）');
  check(/from\s+['"]\.\/llm\.js['"]/.test(source), 'vision.js 复用 background/llm.js 的 chatCompletion');
}

// ---------------------------------------------------------------- 解析
console.log('\n[2/9] 代码围栏');
{
  const raw = '```json\n{"texts":[{"text":"Hello","translation":"你好","box":[0.1,0.2,0.3,0.1]}]}\n```';
  const result = parseVisionResult(raw);
  check(result.items.length === 1, '围栏输出解析出 1 条', result.items);
  check(result.items[0]?.translation === '你好', '围栏输出译文正确', result.items[0]);
  check(result.items[0]?.text === 'Hello', '围栏输出原文正确', result.items[0]);
  check(result.items[0] && near(result.items[0].box.x, 0.1) && near(result.items[0].box.w, 0.3), '围栏输出 box 保留归一化值', result.items[0]?.box);
  check(result.repaired === true, '围栏输出标记为已修复', result.repaired);
}

console.log('\n[3/9] 前后夹带解释文字');
{
  const raw = '好的，识别结果如下：\n{"texts":[{"text":"Sign","translation":"招牌","box":[0.2,0.3,0.4,0.1]}]}\n以上，希望对你有帮助。';
  const result = parseVisionResult(raw);
  check(result.items.length === 1, '夹带解释文字仍能抠出 JSON', result.items);
  check(result.items[0]?.translation === '招牌', '抠出的译文正确', result.items[0]);
  check(result.items[0] && near(result.items[0].box.y, 0.3), '抠出的 box 正确', result.items[0]?.box);
  check(result.repaired === true, '夹带解释文字标记为已修复', result.repaired);
}

console.log('\n[4/9] 像素坐标归一化');
{
  const raw = '{"texts":[{"text":"A","translation":"甲","box":[100,50,200,40]}]}';
  const result = parseVisionResult(raw, { imageWidth: 1000, imageHeight: 500 });
  const box = result.items[0]?.box;
  check(result.items.length === 1, '像素 box 保留 1 条', result.items);
  check(box && near(box.x, 0.1) && near(box.y, 0.1), '像素 → 归一化 x/y 正确', box);
  check(box && near(box.w, 0.2) && near(box.h, 0.08), '像素 → 归一化 w/h 正确', box);
  check(result.repaired === true, '像素换算标记为已修复', result.repaired);
}

console.log('\n[5/9] 越界坐标 clamp');
{
  const raw = '{"texts":[' +
    '{"text":"B","translation":"乙","box":[0.8,0.8,0.5,0.5]},' +
    '{"text":"C","translation":"丙","box":[-0.4,-0.4,2,2]}' +
    ']}';
  const result = parseVisionResult(raw);
  check(result.items.length === 2, '越界 box 仍保留 2 条', result.items);
  const first = result.items[0]?.box;
  check(first && near(first.x, 0.8) && near(first.y, 0.8), '越界 x/y 保持原值', first);
  check(first && near(first.w, 0.2) && near(first.h, 0.2), '越界 w/h 收缩到边界内', first);
  const second = result.items[1]?.box;
  check(
    second && ['x', 'y', 'w', 'h'].every((k) => second[k] >= 0 && second[k] <= 1),
    '负坐标 + 超宽高被 clamp 到 [0,1]',
    second
  );
  check(second && near(second.w, 1) && near(second.h, 1), '负坐标框 clamp 后为整图', second);
}

console.log('\n[6/9] 丢弃无效条目');
{
  const raw = '{"texts":[' +
    '{"text":"zero","translation":"零宽","box":[0.1,0.1,0,0.2]},' +
    '{"text":"neg","translation":"负宽","box":[0.1,0.1,-0.2,0.2]},' +
    '{"text":"good","translation":"正常","box":{"x":0.2,"y":0.3,"w":0.3,"h":0.2}}' +
    ']}';
  const result = parseVisionResult(raw);
  check(result.items.length === 1, 'w/h <= 0 的条目被丢弃', result.items);
  check(result.items[0]?.translation === '正常', '只留下合法条目', result.items[0]);
  check(result.items[0] && near(result.items[0].box.w, 0.3), '对象形式 box 也能解析', result.items[0]?.box);

  const missing = '{"texts":[' +
    '{"text":"a","box":[0.1,0.1,0.1,0.1]},' +
    '{"text":"b","translation":"   ","box":[0.2,0.2,0.1,0.1]},' +
    '{"text":"c","translation":"丙","box":[0.3,0.3,0.1,0.1]}' +
    ']}';
  const result2 = parseVisionResult(missing);
  check(result2.items.length === 1, '缺 translation / 空白 translation 的条目被丢弃', result2.items);
  check(result2.items[0]?.translation === '丙', '留下有译文的条目', result2.items[0]);
}

console.log('\n[7/9] 彻底不是 JSON');
{
  let result = null;
  let threw = null;
  try {
    result = parseVisionResult('抱歉，我无法识别这张图片。');
  } catch (err) {
    threw = err;
  }
  check(!threw, '非 JSON 文本不抛异常', threw?.message);
  check(result?.items?.length === 0, '非 JSON 文本返回空数组', result);
  check(result?.repaired === false, '非 JSON 文本 repaired=false', result);
  check(parseVisionResult('').items.length === 0, '空字符串返回空数组');
  check(parseVisionResult(null).items.length === 0, 'null 返回空数组');
  check(parseVisionResult('{"texts": oops}').items.length === 0, '坏 JSON 返回空数组');
}

console.log('\n[8/9] 其他可接受的根结构');
{
  const bare = parseVisionResult('[{"text":"a","translation":"甲","box":[0,0,1,1]}]');
  check(bare.items.length === 1, '根为数组也能解析', bare.items);

  const single = parseVisionResult('{"text":"a","translation":"乙","box":[0.1,0.1,0.2,0.2]}');
  check(single.items.length === 1 && single.items[0].translation === '乙', '单条 {translation} 对象也能解析', single.items);

  const wrapped = parseVisionResult('前言 {"translation":"丙","text":"c","box":{"x":0.1,"y":0.1,"w":0.2,"h":0.2}} 后记');
  check(wrapped.items.length === 1 && wrapped.items[0].translation === '丙', '夹带说明的单条对象也能解析', wrapped.items);

  const thinkWithBox = parseVisionResult(
    '<think>坐标大概在 [0.1, 0.2, 0.3, 0.4] 附近</think>\n{"texts":[{"text":"Exit","translation":"出口","box":[0.1,0.2,0.3,0.4]}]}'
  );
  check(thinkWithBox.items.length === 1 && thinkWithBox.items[0].translation === '出口', '剥离 <think> 内示例数组后正确解析译文', thinkWithBox);

  const proseWithArray = parseVisionResult(
    '按 [0.1, 0.2, 0.3, 0.4] 格式输出：\n{"texts":[{"text":"Open","translation":"营业中","box":[0.2,0.2,0.4,0.1]}]}'
  );
  check(proseWithArray.items.length === 1 && proseWithArray.items[0].translation === '营业中', '前言含示例坐标数组时不截断真正 JSON', proseWithArray);
}

console.log('\n[9/9] 消息体与图片加载');
{
  const dataUrl = 'data:image/jpeg;base64,/9j/AAAA';
  const messages = buildVisionMessages({
    imageDataUrl: dataUrl,
    targetLang: 'English',
    sourceLang: '日语',
    glossary: '苹果=Apple\n香蕉=Banana',
    extraPrompt: '保留语气',
  });

  check(Array.isArray(messages) && messages.length === 2, 'buildVisionMessages 返回 2 条消息', messages.length);
  check(messages[0]?.role === 'system' && typeof messages[0].content === 'string', '第 1 条是 system 字符串');
  check(messages[0]?.content.includes('English'), 'system 包含目标语言', messages[0]?.content?.slice(0, 60));
  check(messages[0]?.content.includes('日语'), 'system 包含源语言提示');
  check(messages[0]?.content.includes('苹果=Apple'), 'system 包含术语表', messages[0]?.content?.slice(-120));
  check(messages[0]?.content.includes('保留语气'), 'system 包含额外要求');

  const user = messages[1];
  check(user?.role === 'user' && Array.isArray(user.content) && user.content.length === 2, 'user.content 是 2 段数组', user?.content?.length);
  check(user?.content?.[0]?.type === 'text' && typeof user.content[0].text === 'string', '第 1 段是 text');
  check(
    user?.content?.[1]?.type === 'image_url' && user.content[1].image_url?.url === dataUrl,
    '第 2 段是 image_url 且 url 就是传入的 dataUrl',
    user?.content?.[1]
  );

  const defaults = buildVisionMessages({ imageDataUrl: dataUrl });
  check(defaults[0].content.includes('简体中文'), '默认目标语言是简体中文');

  let error = null;
  try {
    await loadImageForVision('data:text/plain;base64,aGVsbG8=');
  } catch (err) {
    error = err;
  }
  check(error instanceof Error && /不是图片|not an image/i.test(error.message), '非图片 content-type 抛「不是图片」', error?.message);

  let svgError = null;
  try {
    await loadImageForVision('data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=');
  } catch (err) {
    svgError = err;
  }
  check(svgError instanceof Error && /SVG/i.test(svgError.message), 'SVG 矢量图直接抛「不支持 SVG」', svgError?.message);

  let emptyError = null;
  try {
    await loadImageForVision('   ');
  } catch (err) {
    emptyError = err;
  }
  check(emptyError instanceof Error && /图片地址为空|url is empty/i.test(emptyError.message), '空地址抛「图片地址为空」', emptyError?.message);

  const controller = new AbortController();
  controller.abort();
  let abortError = null;
  try {
    await loadImageForVision('data:image/png;base64,iVBORw0KGgo=', { signal: controller.signal });
  } catch (err) {
    abortError = err;
  }
  check(abortError instanceof Error && /已取消加载图片|cancelled/i.test(abortError.message), '外部 AbortSignal 取消时抛「已取消加载图片」', abortError?.message);
}

fs.rmSync(tmp, { recursive: true, force: true });

console.log(failed === 0 ? `\n全部通过 \u2713  （${passed} 项）\n` : `\n${failed} 项失败 \u2717  （通过 ${passed} 项）\n`);
process.exit(failed === 0 ? 0 : 1);
