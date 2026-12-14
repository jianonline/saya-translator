/**
 * 零依赖纯 JS PDF 文本提取器（兼容 Chrome MV3 与 Node 18+）。
 *
 * 支持：
 *  - 间接对象解析、增量更新与 PDF 1.5+ /ObjStm 压缩对象流
 *  - /FlateDecode（基于 Web 标准 DecompressionStream，含 PNG/TIFF Predictor 还原）、
 *    /ASCIIHexDecode、/ASCII85Decode
 *  - /Pages 页面树递归与继承 /Resources，以及 Form XObject (/Do) 内嵌文本
 *  - /ToUnicode CMap（bfchar / bfrange，含 1/2/4 字节编码与 UTF-16BE 代理对）、
 *    /WinAnsiEncoding、/MacRomanEncoding 与 /Differences 字形名映射
 *  - 内容流文本算子（BT/ET/Tf/Tm/Td/TD/T* /TL/Tj/TJ/'/"）与按基线/行距的段落重组
 */

/* ------------------------------------------------------------------ */
/* URL 识别                                                            */
/* ------------------------------------------------------------------ */

/** 判断 URL 是否指向 PDF 文档（排除扩展自身的 PDF 阅读器页） */
export function isPdfUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return false;
  try {
    const u = new URL(rawUrl);
    if (u.protocol === 'chrome-extension:' && /\/src\/pdf\/pdf\.html$/i.test(u.pathname)) {
      return false;
    }
    if (!/^(https?|file):$/i.test(u.protocol)) return false;
    const path = u.pathname || '';
    if (/\.pdf$/i.test(path)) return true;
    // arXiv 等常见学术站点 PDF 链接不带 .pdf 后缀
    if (/(^|\.)arxiv\.org$/i.test(u.hostname) && /^\/pdf\/[^/]+/i.test(path)) return true;
    return false;
  } catch {
    return false;
  }
}

/* ------------------------------------------------------------------ */
/* 字符编码与字形名表                                                   */
/* ------------------------------------------------------------------ */

// WinAnsi (Windows-1252) 0x80..0x9F 映射
const WIN_ANSI_EXT = {
  0x80: '\u20AC', 0x82: '\u201A', 0x83: '\u0192', 0x84: '\u201E',
  0x85: '\u2026', 0x86: '\u2020', 0x87: '\u2021', 0x88: '\u02C6',
  0x89: '\u2030', 0x8A: '\u0160', 0x8B: '\u2039', 0x8C: '\u0152',
  0x8E: '\u017D', 0x91: '\u2018', 0x92: '\u2019', 0x93: '\u201C',
  0x94: '\u201D', 0x95: '\u2022', 0x96: '\u2013', 0x97: '\u2014',
  0x98: '\u02DC', 0x99: '\u2122', 0x9A: '\u0161', 0x9B: '\u203A',
  0x9C: '\u0153', 0x9E: '\u017E', 0x9F: '\u0178',
};

// 常见 PostScript 字形名 -> Unicode（用于 /Differences 覆盖）
const GLYPH_MAP = {
  space: ' ', nbspace: ' ', exclam: '!', quotedbl: '"', numbersign: '#',
  dollar: '$', percent: '%', ampersand: '&', quotesingle: "'", quoteright: '\u2019',
  quoteleft: '\u2018', quotedblleft: '\u201C', quotedblright: '\u201D',
  quotedblbase: '\u201E', quotesinglbase: '\u201A', guillemotleft: '\u00AB',
  guillemotright: '\u00BB', guilsinglleft: '\u2039', guilsinglright: '\u203A',
  parenleft: '(', parenright: ')', asterisk: '*', plus: '+', comma: ',',
  hyphen: '-', minus: '\u2212', endash: '\u2013', emdash: '\u2014',
  period: '.', slash: '/', colon: ':', semicolon: ';', less: '<', equal: '=',
  greater: '>', question: '?', at: '@', bracketleft: '[', backslash: '\\',
  bracketright: ']', asciicircum: '^', underscore: '_', grave: '`',
  braceleft: '{', bar: '|', braceright: '}', asciitilde: '~',
  bullet: '\u2022', ellipsis: '\u2026', dagger: '\u2020', daggerdbl: '\u2021',
  trademark: '\u2122', copyright: '\u00A9', registered: '\u00AE',
  degree: '\u00B0', plusminus: '\u00B1', multiply: '\u00D7', divide: '\u00F7',
  section: '\u00A7', paragraph: '\u00B6', Euro: '\u20AC', sterling: '\u00A3',
  yen: '\u00A5', cent: '\u00A2',
  fi: 'fi', fl: 'fl', ff: 'ff', ffi: 'ffi', ffl: 'ffl',
  zero: '0', one: '1', two: '2', three: '3', four: '4',
  five: '5', six: '6', seven: '7', eight: '8', nine: '9',
  Agrave: '\u00C0', Aacute: '\u00C1', Acircumflex: '\u00C2', Atilde: '\u00C3', Adieresis: '\u00C4', Aring: '\u00C5', AE: '\u00C6',
  Ccedilla: '\u00C7', Egrave: '\u00C8', Eacute: '\u00C9', Ecircumflex: '\u00CA', Edieresis: '\u00CB',
  Igrave: '\u00CC', Iacute: '\u00CD', Icircumflex: '\u00CE', Idieresis: '\u00CF', Ntilde: '\u00D1',
  Ograve: '\u00D2', Oacute: '\u00D3', Ocircumflex: '\u00D4', Otilde: '\u00D5', Odieresis: '\u00D6', OE: '\u0152',
  Ugrave: '\u00D9', Uacute: '\u00DA', Ucircumflex: '\u00DB', Udieresis: '\u00DC', Yacute: '\u00DD',
  agrave: '\u00E0', aacute: '\u00E1', acircumflex: '\u00E2', atilde: '\u00E3', adieresis: '\u00E4', aring: '\u00E5', ae: '\u00E6',
  ccedilla: '\u00E7', egrave: '\u00E8', eacute: '\u00E9', ecircumflex: '\u00EA', edieresis: '\u00EB',
  igrave: '\u00EC', iacute: '\u00ED', icircumflex: '\u00EE', idieresis: '\u00EF', ntilde: '\u00F1',
  ograve: '\u00F2', oacute: '\u00F3', ocircumflex: '\u00F4', otilde: '\u00F5', odieresis: '\u00F6', oe: '\u0153',
  ugrave: '\u00F9', uacute: '\u00FA', ucircumflex: '\u00FB', udieresis: '\u00FC', yacute: '\u00FD', ydieresis: '\u00FF',
  germandbls: '\u00DF',
};

function bytesToLatin1(bytes) {
  let out = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
  }
  return out;
}

function glyphNameToUnicode(name) {
  if (!name) return '';
  if (Object.prototype.hasOwnProperty.call(GLYPH_MAP, name)) return GLYPH_MAP[name];
  if (name.length === 1) return name;
  // uniXXXX 或 uXXXX
  const uni = name.match(/^uni([0-9A-Fa-f]{4,})$/);
  if (uni) {
    let out = '';
    for (let i = 0; i + 4 <= uni[1].length; i += 4) {
      out += String.fromCharCode(parseInt(uni[1].slice(i, i + 4), 16));
    }
    return out;
  }
  const uHex = name.match(/^u([0-9A-Fa-f]{4,6})$/);
  if (uHex) {
    const cp = parseInt(uHex[1], 16);
    if (cp > 0 && cp <= 0x10FFFF) return String.fromCodePoint(cp);
  }
  return '';
}

/* ------------------------------------------------------------------ */
/* 流解压缩与 Predictor 还原                                            */
/* ------------------------------------------------------------------ */

async function inflateStream(bytes, format) {
  const ds = new DecompressionStream(format);
  const writer = ds.writable.getWriter();
  writer.write(bytes).catch(() => {});
  writer.close().catch(() => {});
  const reader = ds.readable.getReader();
  const chunks = [];
  let total = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (value) {
        chunks.push(value);
        total += value.length;
      }
    }
  } catch (err) {
    // 部分 PDF 在 zlib 流尾部多出 1~2 字节校验填充，已解出内容时仍可接受
    if (total === 0) throw err;
  }
  const out = new Uint8Array(total);
  let offset = 0;
  for (const c of chunks) {
    out.set(c, offset);
    offset += c.length;
  }
  return out;
}

async function flateDecode(bytes) {
  // 去掉流头部偶发空白（部分非规范 PDF 会在 stream 换行后带额外字符）
  let start = 0;
  while (start < bytes.length && start < 4 && (bytes[start] === 0x0A || bytes[start] === 0x0D)) {
    start++;
  }
  const view = start ? bytes.subarray(start) : bytes;
  try {
    return await inflateStream(view, 'deflate');
  } catch {
    // 回退到 raw deflate（无 zlib 2 字节头）
    try {
      return await inflateStream(view, 'deflate-raw');
    } catch {
      if (view.length > 2) {
        return await inflateStream(view.subarray(2), 'deflate-raw');
      }
      throw new Error('FlateDecode 解压失败');
    }
  }
}

function asciiHexDecode(bytes) {
  const hex = bytesToLatin1(bytes).replace(/>[\s\S]*$/, '').replace(/[^0-9A-Fa-f]/g, '');
  const padded = hex.length % 2 === 1 ? `${hex}0` : hex;
  const out = new Uint8Array(padded.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  return out;
}

function ascii85Decode(bytes) {
  const str = bytesToLatin1(bytes);
  const out = [];
  const tuple = [];
  for (let i = 0; i < str.length; i++) {
    const ch = str[i];
    if (ch === '~' && str[i + 1] === '>') break;
    if (/\s/.test(ch)) continue;
    if (ch === 'z' && tuple.length === 0) {
      out.push(0, 0, 0, 0);
      continue;
    }
    const code = ch.charCodeAt(0) - 33;
    if (code < 0 || code > 84) continue;
    tuple.push(code);
    if (tuple.length === 5) {
      let val = 0;
      for (let k = 0; k < 5; k++) val = val * 85 + tuple[k];
      out.push((val >>> 24) & 0xFF, (val >>> 16) & 0xFF, (val >>> 8) & 0xFF, val & 0xFF);
      tuple.length = 0;
    }
  }
  if (tuple.length > 1) {
    const n = tuple.length;
    while (tuple.length < 5) tuple.push(84);
    let val = 0;
    for (let k = 0; k < 5; k++) val = val * 85 + tuple[k];
    const tmp = [(val >>> 24) & 0xFF, (val >>> 16) & 0xFF, (val >>> 8) & 0xFF, val & 0xFF];
    for (let k = 0; k < n - 1; k++) out.push(tmp[k]);
  }
  return new Uint8Array(out);
}

function paethPredictor(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function applyPredictor(data, parmsText) {
  if (!parmsText) return data;
  const predMatch = parmsText.match(/\/Predictor\s+(\d+)/);
  const predictor = predMatch ? Number(predMatch[1]) : 1;
  if (predictor <= 1) return data;

  const colsMatch = parmsText.match(/\/Columns\s+(\d+)/);
  const colorsMatch = parmsText.match(/\/Colors\s+(\d+)/);
  const bpcMatch = parmsText.match(/\/BitsPerComponent\s+(\d+)/);
  const columns = colsMatch ? Number(colsMatch[1]) : 1;
  const colors = colorsMatch ? Number(colorsMatch[1]) : 1;
  const bpc = bpcMatch ? Number(bpcMatch[1]) : 8;
  const bpp = Math.max(1, Math.ceil((colors * bpc) / 8));
  const rowBytes = Math.max(1, Math.ceil((columns * colors * bpc) / 8));

  if (predictor === 2) {
    // TIFF Predictor 2（水平差分）
    const out = new Uint8Array(data);
    for (let row = 0; row < out.length; row += rowBytes) {
      for (let i = bpp; i < rowBytes && row + i < out.length; i++) {
        out[row + i] = (out[row + i] + out[row + i - bpp]) & 0xFF;
      }
    }
    return out;
  }

  if (predictor >= 10 && predictor <= 15) {
    // PNG Predictor：每行首字节为滤波类型（0..4）
    const stride = rowBytes + 1;
    const rows = Math.floor(data.length / stride);
    const out = new Uint8Array(rows * rowBytes);
    for (let r = 0; r < rows; r++) {
      const filter = data[r * stride];
      const srcOff = r * stride + 1;
      const dstOff = r * rowBytes;
      const prevOff = (r - 1) * rowBytes;
      for (let i = 0; i < rowBytes; i++) {
        const raw = data[srcOff + i];
        const left = i >= bpp ? out[dstOff + i - bpp] : 0;
        const up = r > 0 ? out[prevOff + i] : 0;
        const upLeft = (r > 0 && i >= bpp) ? out[prevOff + i - bpp] : 0;
        let val = raw;
        if (filter === 1) val = (raw + left) & 0xFF;
        else if (filter === 2) val = (raw + up) & 0xFF;
        else if (filter === 3) val = (raw + ((left + up) >> 1)) & 0xFF;
        else if (filter === 4) val = (raw + paethPredictor(left, up, upLeft)) & 0xFF;
        out[dstOff + i] = val;
      }
    }
    return out;
  }

  return data;
}

function parseFilters(dictText, objects = null) {
  if (!dictText) return [];
  let raw = extractDictValue(dictText, 'Filter');
  if (!raw) return [];
  const ref = objects ? parseRef(raw) : null;
  if (ref && objects.has(ref)) raw = objects.get(ref).bodyText || '';
  if (raw.startsWith('[')) {
    return [...raw.matchAll(/\/([A-Za-z0-9]+)/g)].map((m) => m[1]);
  }
  const singleMatch = raw.match(/^\/([A-Za-z0-9]+)/);
  return singleMatch ? [singleMatch[1]] : [];
}

function resolveDecodeParms(dictText, filterIndex, objects) {
  let raw = extractDictValue(dictText, 'DecodeParms');
  if (!raw) return '';
  const rawRef = objects ? parseRef(raw) : null;
  if (rawRef && objects.has(rawRef)) raw = objects.get(rawRef).bodyText || '';
  let target = raw;
  if (raw.startsWith('[')) {
    // /DecodeParms 数组与 /Filter 数组按位置一一对应
    let pos = 1;
    let idx = 0;
    while (pos < raw.length) {
      pos = skipWsAndComments(raw, pos);
      if (pos >= raw.length || raw[pos] === ']') break;
      const end = skipPdfValue(raw, pos);
      if (idx === filterIndex) {
        target = raw.slice(pos, end).trim();
        break;
      }
      idx++;
      pos = end;
    }
    if (idx !== filterIndex) return '';
  }
  if (!target || target === 'null') return '';
  return objects ? resolveDict(target, objects) : target;
}

async function decodeStream(obj, objects = null) {
  if (!obj?.streamBytes) return new Uint8Array(0);
  const filters = parseFilters(obj.dictText, objects);
  let data = obj.streamBytes;
  for (let i = 0; i < filters.length; i++) {
    const filter = filters[i];
    if (filter === 'FlateDecode' || filter === 'Fl') {
      data = await flateDecode(data);
      const parms = resolveDecodeParms(obj.dictText, i, objects);
      if (parms) data = applyPredictor(data, parms);
    } else if (filter === 'ASCIIHexDecode' || filter === 'AHx') {
      data = asciiHexDecode(data);
    } else if (filter === 'ASCII85Decode' || filter === 'A85') {
      data = ascii85Decode(data);
    }
  }
  return data;
}

/* ------------------------------------------------------------------ */
/* PDF 词法与字典辅助                                                   */
/* ------------------------------------------------------------------ */

function isDelimiter(ch) {
  return ch === '(' || ch === ')' || ch === '<' || ch === '>' ||
    ch === '[' || ch === ']' || ch === '{' || ch === '}' ||
    ch === '/' || ch === '%';
}

function isWhitespace(ch) {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n' || ch === '\f' || ch === '\0';
}

function skipWsAndComments(str, pos) {
  const len = str.length;
  while (pos < len) {
    const ch = str[pos];
    if (isWhitespace(ch)) {
      pos++;
    } else if (ch === '%') {
      while (pos < len && str[pos] !== '\n' && str[pos] !== '\r') pos++;
    } else {
      break;
    }
  }
  return pos;
}

/** 跳过一个完整 PDF 值（字典/数组/字符串/十六进制串/引用/原子），返回结束下标 */
function skipPdfValue(str, pos) {
  pos = skipWsAndComments(str, pos);
  if (pos >= str.length) return pos;
  const ch = str[pos];

  if (ch === '<' && str[pos + 1] === '<') {
    let depth = 1;
    pos += 2;
    while (pos < str.length && depth > 0) {
      if (str[pos] === '(') {
        pos = skipPdfValue(str, pos);
      } else if (str[pos] === '%') {
        pos = skipWsAndComments(str, pos);
      } else if (str[pos] === '<' && str[pos + 1] === '<') {
        depth++;
        pos += 2;
      } else if (str[pos] === '>' && str[pos + 1] === '>') {
        depth--;
        pos += 2;
      } else {
        pos++;
      }
    }
    return pos;
  }

  if (ch === '[') {
    let depth = 1;
    pos++;
    while (pos < str.length && depth > 0) {
      if (str[pos] === '(') pos = skipPdfValue(str, pos);
      else if (str[pos] === '%') pos = skipWsAndComments(str, pos);
      else if (str[pos] === '[') { depth++; pos++; }
      else if (str[pos] === ']') { depth--; pos++; }
      else pos++;
    }
    return pos;
  }

  if (ch === '(') {
    let depth = 1;
    pos++;
    while (pos < str.length && depth > 0) {
      if (str[pos] === '\\') { pos += 2; continue; }
      if (str[pos] === '(') depth++;
      else if (str[pos] === ')') depth--;
      pos++;
    }
    return pos;
  }

  if (ch === '<') {
    const end = str.indexOf('>', pos + 1);
    return end === -1 ? str.length : end + 1;
  }

  if (ch === '/') {
    pos++;
    while (pos < str.length && !isWhitespace(str[pos]) && !isDelimiter(str[pos])) pos++;
    return pos;
  }

  // 普通 token（可能是 "12 0 R" 间接引用）
  const start = pos;
  while (pos < str.length && !isWhitespace(str[pos]) && !isDelimiter(str[pos])) pos++;
  const token1 = str.slice(start, pos);
  if (/^\d+$/.test(token1)) {
    const p2 = skipWsAndComments(str, pos);
    let e2 = p2;
    while (e2 < str.length && !isWhitespace(str[e2]) && !isDelimiter(str[e2])) e2++;
    const token2 = str.slice(p2, e2);
    if (/^\d+$/.test(token2)) {
      const p3 = skipWsAndComments(str, e2);
      if (str[p3] === 'R' && (p3 + 1 >= str.length || isWhitespace(str[p3 + 1]) || isDelimiter(str[p3 + 1]))) {
        return p3 + 1;
      }
    }
  }
  return pos;
}

/** 从顶层 PDF 字典文本中按 key 提取原始值文本（仅匹配深度 1 的键） */
function extractDictValue(dictText, key) {
  if (!dictText) return null;
  let pos = dictText.indexOf('<<');
  if (pos === -1) return null;
  pos += 2;
  const len = dictText.length;

  while (pos < len) {
    pos = skipWsAndComments(dictText, pos);
    if (pos >= len) break;
    if (dictText[pos] === '>' && dictText[pos + 1] === '>') break;
    if (dictText[pos] !== '/') {
      pos = skipPdfValue(dictText, pos);
      continue;
    }
    const keyStart = pos + 1;
    let keyEnd = keyStart;
    while (keyEnd < len && !isWhitespace(dictText[keyEnd]) && !isDelimiter(dictText[keyEnd])) keyEnd++;
    const name = dictText.slice(keyStart, keyEnd);
    const valStart = skipWsAndComments(dictText, keyEnd);
    const valEnd = skipPdfValue(dictText, valStart);
    if (name === key) {
      return dictText.slice(valStart, valEnd).trim();
    }
    pos = valEnd;
  }
  return null;
}

/** 提取顶层字典的全部 key -> rawValue 映射 */
function parseDictEntries(dictText) {
  const map = new Map();
  if (!dictText) return map;
  let pos = dictText.indexOf('<<');
  if (pos === -1) return map;
  pos += 2;
  const len = dictText.length;

  while (pos < len) {
    pos = skipWsAndComments(dictText, pos);
    if (pos >= len) break;
    if (dictText[pos] === '>' && dictText[pos + 1] === '>') break;
    if (dictText[pos] !== '/') {
      pos = skipPdfValue(dictText, pos);
      continue;
    }
    const keyStart = pos + 1;
    let keyEnd = keyStart;
    while (keyEnd < len && !isWhitespace(dictText[keyEnd]) && !isDelimiter(dictText[keyEnd])) keyEnd++;
    const name = dictText.slice(keyStart, keyEnd);
    const valStart = skipWsAndComments(dictText, keyEnd);
    const valEnd = skipPdfValue(dictText, valStart);
    map.set(name, dictText.slice(valStart, valEnd).trim());
    pos = valEnd;
  }
  return map;
}

function parseRef(val) {
  if (!val) return null;
  const m = val.match(/^(\d+)\s+\d+\s+R$/);
  return m ? Number(m[1]) : null;
}

function parseRefList(val) {
  if (!val) return [];
  const refs = [];
  for (const m of val.matchAll(/(\d+)\s+\d+\s+R/g)) {
    refs.push(Number(m[1]));
  }
  return refs;
}

/* ------------------------------------------------------------------ */
/* 间接对象与 ObjStm 解析                                               */
/* ------------------------------------------------------------------ */

function parseObjects(rawText, rawBytes) {
  const objects = new Map();
  const objHeaderRe = /(?:^|[\r\n\s])(\d+)\s+(\d+)\s+obj(?:\s|<<|\[|\(|\/|%|$)/g;
  const len = rawText.length;

  let m;
  while ((m = objHeaderRe.exec(rawText)) !== null) {
    const id = Number(m[1]);
    const headerEnd = m.index + m[0].indexOf('obj') + 3;
    let pos = skipWsAndComments(rawText, headerEnd);

    // 解析对象主体：先跳过首个 PDF 值（常见为字典、数组、数字或字符串）
    const valStart = pos;
    const valEnd = skipPdfValue(rawText, pos);
    const bodyText = rawText.slice(valStart, valEnd).trim();
    const dictText = bodyText.startsWith('<<') ? bodyText : '';

    let afterVal = skipWsAndComments(rawText, valEnd);
    let streamBytes = null;

    if (rawText.startsWith('stream', afterVal) && (rawText[afterVal + 6] === '\r' || rawText[afterVal + 6] === '\n')) {
      let sStart = afterVal + 6;
      if (rawText[sStart] === '\r' && rawText[sStart + 1] === '\n') sStart += 2;
      else if (rawText[sStart] === '\n' || rawText[sStart] === '\r') sStart += 1;

      let sEnd = -1;
      const lenVal = extractDictValue(dictText, 'Length');
      if (lenVal && /^\d+$/.test(lenVal)) {
        const declared = Number(lenVal);
        if (sStart + declared <= len) {
          const probe = skipWsAndComments(rawText, sStart + declared);
          if (rawText.startsWith('endstream', probe)) {
            sEnd = sStart + declared;
          }
        }
      }
      if (sEnd === -1) {
        sEnd = rawText.indexOf('endstream', sStart);
        if (sEnd === -1) sEnd = len;
        // 去掉紧贴 endstream 前的单个换行
        if (sEnd > sStart && rawText[sEnd - 1] === '\n') sEnd--;
        if (sEnd > sStart && rawText[sEnd - 1] === '\r') sEnd--;
      }
      streamBytes = rawBytes.subarray(sStart, Math.max(sStart, sEnd));
      const endObjIdx = rawText.indexOf('endobj', sEnd);
      objHeaderRe.lastIndex = endObjIdx !== -1 ? endObjIdx + 6 : Math.min(len, sEnd + 9);
    } else {
      const endObjIdx = rawText.indexOf('endobj', afterVal);
      if (endObjIdx !== -1 && endObjIdx - afterVal < 2048) {
        objHeaderRe.lastIndex = endObjIdx + 6;
      } else {
        objHeaderRe.lastIndex = afterVal;
      }
    }

    objects.set(id, { id, pos: m.index, dictText, bodyText, streamBytes });
  }

  return objects;
}

/** 解开 PDF 1.5+ /Type /ObjStm 压缩对象流，把内部对象并入 objects 表 */
async function unpackObjectStreams(objects) {
  const streams = [];
  for (const obj of objects.values()) {
    if (obj.streamBytes && /\/Type\s*\/ObjStm\b/.test(obj.dictText)) {
      streams.push(obj);
    }
  }
  for (const stm of streams) {
    try {
      const nVal = Number(extractDictValue(stm.dictText, 'N') || 0);
      const firstVal = Number(extractDictValue(stm.dictText, 'First') || 0);
      if (!nVal || firstVal <= 0) continue;

      const decoded = await decodeStream(stm, objects);
      const text = bytesToLatin1(decoded);
      if (firstVal > text.length) continue;

      const header = text.slice(0, firstVal).trim().split(/\s+/).map(Number);
      const pairs = [];
      for (let i = 0; i + 1 < header.length && pairs.length < nVal; i += 2) {
        if (Number.isFinite(header[i]) && Number.isFinite(header[i + 1])) {
          pairs.push({ id: header[i], offset: header[i + 1] });
        }
      }
      for (let i = 0; i < pairs.length; i++) {
        const start = firstVal + pairs[i].offset;
        const end = i + 1 < pairs.length ? firstVal + pairs[i + 1].offset : text.length;
        if (start < 0 || start >= text.length) continue;
        const slice = text.slice(start, Math.max(start, end)).trim();
        const existing = objects.get(pairs[i].id);
        if (!existing || stm.pos > existing.pos) {
          objects.set(pairs[i].id, {
            id: pairs[i].id,
            pos: stm.pos,
            dictText: slice.startsWith('<<') ? slice : '',
            bodyText: slice,
            streamBytes: null,
          });
        }
      }
    } catch {
      /* 单个 ObjStm 损坏不影响其余对象 */
    }
  }
}

/* ------------------------------------------------------------------ */
/* ToUnicode CMap 与字体解码器                                          */
/* ------------------------------------------------------------------ */

function decodeUtf16BeHex(hex) {
  const clean = hex.replace(/[^0-9A-Fa-f]/g, '');
  if (!clean) return '';
  const padded = clean.length % 2 === 1 ? `0${clean}` : clean;
  if (padded.length === 2) {
    return String.fromCharCode(parseInt(padded, 16));
  }
  let out = '';
  for (let i = 0; i + 4 <= padded.length; i += 4) {
    out += String.fromCharCode(parseInt(padded.slice(i, i + 4), 16));
  }
  return out;
}

function parseToUnicodeCMap(cmapText) {
  const map = new Map(); // hexKey (uppercase, exact byte width) -> unicode string
  const lengths = new Set();

  // 1. beginbfchar ... endbfchar
  for (const block of cmapText.matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
    for (const pair of block[1].matchAll(/<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>/g)) {
      const src = pair[1].toUpperCase();
      const dst = decodeUtf16BeHex(pair[2]);
      if (src && dst) {
        map.set(src, dst);
        lengths.add(Math.ceil(src.length / 2));
      }
    }
  }

  // 2. beginbfrange ... endbfrange
  for (const block of cmapText.matchAll(/beginbfrange([\s\S]*?)endbfrange/g)) {
    const body = block[1];
    // 形式 A: <start> <end> <dstStart>
    // 形式 B: <start> <end> [<dst1> <dst2> ...]
    const re = /<([0-9A-Fa-f]+)>\s*<([0-9A-Fa-f]+)>\s*(?:<([0-9A-Fa-f]+)>|\[([^\]]*)\])/g;
    for (const m of body.matchAll(re)) {
      const startHex = m[1];
      const endHex = m[2];
      const hexLen = startHex.length;
      const byteLen = Math.ceil(hexLen / 2);
      const startCode = parseInt(startHex, 16);
      const endCode = parseInt(endHex, 16);
      if (!Number.isFinite(startCode) || !Number.isFinite(endCode) || endCode < startCode) continue;
      // 防止畸形超大 range 耗尽内存
      const span = Math.min(endCode - startCode, 4096);
      lengths.add(byteLen);

      if (m[3] !== undefined) {
        const dstBaseHex = m[3];
        const dstStr = decodeUtf16BeHex(dstBaseHex);
        if (!dstStr) continue;
        // 按完整 Unicode 码点递增最后一个字符，避免 UTF-16 代理对（如数学斜体/扩展汉字）溢出损坏
        const chars = Array.from(dstStr);
        const prefix = chars.slice(0, -1).join('');
        const lastCp = chars[chars.length - 1].codePointAt(0);
        for (let offset = 0; offset <= span; offset++) {
          const cp = lastCp + offset;
          if (cp > 0x10FFFF || (cp >= 0xD800 && cp <= 0xDFFF)) continue;
          const key = (startCode + offset).toString(16).toUpperCase().padStart(hexLen, '0');
          map.set(key, prefix + String.fromCodePoint(cp));
        }
      } else if (m[4] !== undefined) {
        const arr = [...m[4].matchAll(/<([0-9A-Fa-f]+)>/g)].map((x) => decodeUtf16BeHex(x[1]));
        for (let offset = 0; offset < arr.length && offset <= span; offset++) {
          if (!arr[offset]) continue;
          const key = (startCode + offset).toString(16).toUpperCase().padStart(hexLen, '0');
          map.set(key, arr[offset]);
        }
      }
    }
  }

  return {
    map,
    byteLengths: [...lengths].sort((a, b) => b - a),
  };
}

function parseDifferences(diffText) {
  const overrides = new Map();
  if (!diffText) return overrides;
  const inner = diffText.replace(/^\[/, '').replace(/\]$/, '');
  let code = 0;
  for (const tok of inner.matchAll(/(\d+)|\/([^\s/\[\]()<>]+)/g)) {
    if (tok[1] !== undefined) {
      code = Number(tok[1]);
    } else if (tok[2] !== undefined) {
      const ch = glyphNameToUnicode(tok[2]);
      if (ch) overrides.set(code, ch);
      code++;
    }
  }
  return overrides;
}

async function buildFontDecoder(fontObj, objects, cache) {
  if (!fontObj) return null;
  if (fontObj.id != null && cache.has(fontObj.id)) return cache.get(fontObj.id);

  let cmap = null;
  let differences = null;
  let isIdentityH = false;

  const dict = fontObj.dictText || '';
  const encVal = extractDictValue(dict, 'Encoding');
  if (encVal && /Identity-[HV]/i.test(encVal)) isIdentityH = true;

  // 1. 解析 /ToUnicode
  const toUniRef = parseRef(extractDictValue(dict, 'ToUnicode'));
  if (toUniRef && objects.has(toUniRef)) {
    try {
      const cmapBytes = await decodeStream(objects.get(toUniRef), objects);
      const parsed = parseToUnicodeCMap(bytesToLatin1(cmapBytes));
      if (parsed.map.size > 0) cmap = parsed;
    } catch {
      /* 忽略损坏的 ToUnicode */
    }
  }

  // 2. 解析 /Encoding /Differences（兼容间接引用数组）
  if (encVal) {
    let encDict = encVal;
    const encRef = parseRef(encVal);
    if (encRef && objects.has(encRef)) encDict = objects.get(encRef).dictText || '';
    if (encDict.startsWith('<<')) {
      let diffVal = extractDictValue(encDict, 'Differences');
      const diffRef = parseRef(diffVal);
      if (diffRef && objects.has(diffRef)) diffVal = objects.get(diffRef).bodyText || '';
      if (diffVal) differences = parseDifferences(diffVal);
    }
  }

  const decoder = (rawBytes) => {
    if (!rawBytes || !rawBytes.length) return '';

    // 优先使用 ToUnicode CMap
    if (cmap) {
      let out = '';
      const lens = cmap.byteLengths.length ? cmap.byteLengths : [2, 1];
      let i = 0;
      while (i < rawBytes.length) {
        let matched = false;
        for (const bl of lens) {
          if (i + bl > rawBytes.length) continue;
          let hex = '';
          for (let k = 0; k < bl; k++) {
            hex += rawBytes[i + k].toString(16).toUpperCase().padStart(2, '0');
          }
          const mapped = cmap.map.get(hex);
          if (mapped !== undefined) {
            out += mapped;
            i += bl;
            matched = true;
            break;
          }
        }
        if (!matched) {
          const b = rawBytes[i];
          if (b >= 0x20 && b <= 0x7E) out += String.fromCharCode(b);
          i++;
        }
      }
      return out;
    }

    // Identity-H 但无 ToUnicode：尝试按大端 UTF-16 兜底
    if (isIdentityH && rawBytes.length >= 2 && rawBytes.length % 2 === 0) {
      let out = '';
      for (let i = 0; i + 1 < rawBytes.length; i += 2) {
        const cp = (rawBytes[i] << 8) | rawBytes[i + 1];
        if (cp >= 0x20 && cp !== 0xFFFF) out += String.fromCharCode(cp);
      }
      return out;
    }

    // 单字节编码（WinAnsi + Differences）
    let out = '';
    for (let i = 0; i < rawBytes.length; i++) {
      const b = rawBytes[i];
      if (differences && differences.has(b)) {
        out += differences.get(b);
      } else if (Object.prototype.hasOwnProperty.call(WIN_ANSI_EXT, b)) {
        out += WIN_ANSI_EXT[b];
      } else if (b >= 0x20 || b === 0x09) {
        out += String.fromCharCode(b);
      }
    }
    return out;
  };

  if (fontObj.id != null) cache.set(fontObj.id, decoder);
  return decoder;
}

/* ------------------------------------------------------------------ */
/* 页面树与资源继承                                                     */
/* ------------------------------------------------------------------ */

function resolveDict(rawVal, objects) {
  if (!rawVal) return '';
  if (rawVal.startsWith('<<')) return rawVal;
  const ref = parseRef(rawVal);
  if (ref && objects.has(ref)) return objects.get(ref).dictText || '';
  return '';
}

function mergeResourceMaps(parentRes, childRes, objects) {
  const fonts = new Map(parentRes.fonts);
  const xobjects = new Map(parentRes.xobjects);
  if (childRes) {
    const resDict = resolveDict(childRes, objects);
    if (resDict) {
      const fontDict = resolveDict(extractDictValue(resDict, 'Font'), objects);
      for (const [k, v] of parseDictEntries(fontDict)) fonts.set(k, v);
      const xobjDict = resolveDict(extractDictValue(resDict, 'XObject'), objects);
      for (const [k, v] of parseDictEntries(xobjDict)) xobjects.set(k, v);
    }
  }
  return { fonts, xobjects };
}

function collectPages(objects, rawText) {
  const pages = [];
  const visited = new Set();

  // 找到 Catalog
  let catalogId = null;
  const rootMatches = [...rawText.matchAll(/\/Root\s+(\d+)\s+\d+\s+R/g)];
  if (rootMatches.length) {
    // 取最后一个 trailer / xref stream 的 /Root（支持增量更新）
    catalogId = Number(rootMatches[rootMatches.length - 1][1]);
  }
  if (!catalogId || !objects.has(catalogId)) {
    for (const obj of objects.values()) {
      if (/\/Type\s*\/Catalog\b/.test(obj.dictText)) {
        catalogId = obj.id;
        break;
      }
    }
  }

  const walk = (nodeId, inheritedRes) => {
    if (!nodeId || visited.has(nodeId)) return;
    visited.add(nodeId);
    const obj = objects.get(nodeId);
    if (!obj || !obj.dictText) return;

    const resVal = extractDictValue(obj.dictText, 'Resources');
    const mergedRes = mergeResourceMaps(inheritedRes, resVal, objects);
    const typeVal = extractDictValue(obj.dictText, 'Type');

    if (typeVal === '/Pages') {
      const kidsVal = extractDictValue(obj.dictText, 'Kids');
      for (const kidId of parseRefList(kidsVal)) {
        walk(kidId, mergedRes);
      }
    } else if (typeVal === '/Page') {
      pages.push({ obj, resources: mergedRes });
    }
  };

  if (catalogId && objects.has(catalogId)) {
    const catalog = objects.get(catalogId);
    const pagesRef = parseRef(extractDictValue(catalog.dictText, 'Pages'));
    if (pagesRef) walk(pagesRef, { fonts: new Map(), xobjects: new Map() });
  }

  // 回退：未能从 Catalog 解析出页面时，直接扫描全部 /Type /Page 对象
  if (!pages.length) {
    const fallback = [];
    for (const obj of objects.values()) {
      if (extractDictValue(obj.dictText, 'Type') === '/Page') {
        const res = mergeResourceMaps({ fonts: new Map(), xobjects: new Map() }, extractDictValue(obj.dictText, 'Resources'), objects);
        fallback.push({ obj, resources: res });
      }
    }
    fallback.sort((a, b) => a.obj.id - b.obj.id);
    return fallback;
  }

  return pages;
}

/* ------------------------------------------------------------------ */
/* 内容流词法与文本算子执行                                              */
/* ------------------------------------------------------------------ */

function decodePdfLiteralBytes(str, startPos) {
  const bytes = [];
  let pos = startPos + 1;
  let depth = 1;
  const len = str.length;

  while (pos < len && depth > 0) {
    const ch = str[pos];
    if (ch === '\\') {
      pos++;
      if (pos >= len) break;
      const esc = str[pos];
      if (esc === 'n') { bytes.push(0x0A); pos++; }
      else if (esc === 'r') { bytes.push(0x0D); pos++; }
      else if (esc === 't') { bytes.push(0x09); pos++; }
      else if (esc === 'b') { bytes.push(0x08); pos++; }
      else if (esc === 'f') { bytes.push(0x0C); pos++; }
      else if (esc === '\r') {
        pos++;
        if (str[pos] === '\n') pos++;
      } else if (esc === '\n') {
        pos++;
      } else if (esc >= '0' && esc <= '7') {
        let oct = esc;
        pos++;
        if (pos < len && str[pos] >= '0' && str[pos] <= '7') { oct += str[pos++]; }
        if (pos < len && str[pos] >= '0' && str[pos] <= '7') { oct += str[pos++]; }
        bytes.push(parseInt(oct, 8) & 0xFF);
      } else {
        bytes.push(esc.charCodeAt(0) & 0xFF);
        pos++;
      }
    } else if (ch === '(') {
      depth++;
      bytes.push(0x28);
      pos++;
    } else if (ch === ')') {
      depth--;
      if (depth > 0) bytes.push(0x29);
      pos++;
    } else {
      bytes.push(ch.charCodeAt(0) & 0xFF);
      pos++;
    }
  }
  return { bytes: new Uint8Array(bytes), endPos: pos };
}

function decodePdfHexBytes(str, startPos) {
  const end = str.indexOf('>', startPos + 1);
  const raw = str.slice(startPos + 1, end === -1 ? str.length : end).replace(/[^0-9A-Fa-f]/g, '');
  const padded = raw.length % 2 === 1 ? `${raw}0` : raw;
  const bytes = new Uint8Array(padded.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(padded.slice(i * 2, i * 2 + 2), 16);
  }
  return { bytes, endPos: end === -1 ? str.length : end + 1 };
}

function tokenizeContentStream(text) {
  const tokens = [];
  const len = text.length;
  let pos = 0;

  while (pos < len) {
    pos = skipWsAndComments(text, pos);
    if (pos >= len) break;
    const ch = text[pos];

    if (ch === '(') {
      const { bytes, endPos } = decodePdfLiteralBytes(text, pos);
      tokens.push({ type: 'str', value: bytes });
      pos = endPos;
    } else if (ch === '<' && text[pos + 1] === '<') {
      const endPos = skipPdfValue(text, pos);
      tokens.push({ type: 'dict', value: text.slice(pos, endPos) });
      pos = endPos;
    } else if (ch === '<') {
      const { bytes, endPos } = decodePdfHexBytes(text, pos);
      tokens.push({ type: 'str', value: bytes });
      pos = endPos;
    } else if (ch === '[') {
      tokens.push({ type: 'arr_start' });
      pos++;
    } else if (ch === ']') {
      tokens.push({ type: 'arr_end' });
      pos++;
    } else if (ch === '/') {
      const start = pos + 1;
      pos++;
      while (pos < len && !isWhitespace(text[pos]) && !isDelimiter(text[pos])) pos++;
      tokens.push({ type: 'name', value: text.slice(start, pos) });
    } else {
      const start = pos;
      while (pos < len && !isWhitespace(text[pos]) && !isDelimiter(text[pos])) pos++;
      const word = text.slice(start, pos);
      if (/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(word)) {
        tokens.push({ type: 'num', value: Number(word) });
      } else if (word) {
        tokens.push({ type: 'op', value: word });
        // 跳过内联图像二进制数据（BI ... ID <binary> EI），避免图像字节中的 '(' 或 '<' 吞掉后续文本
        if (word === 'ID') {
          if (pos < len && isWhitespace(text[pos])) pos++;
          let search = pos;
          let foundEnd = -1;
          while (search < len) {
            const ei = text.indexOf('EI', search);
            if (ei === -1) break;
            const beforeOk = ei === pos || isWhitespace(text[ei - 1]);
            const afterCh = text[ei + 2];
            const afterOk = ei + 2 >= len || isWhitespace(afterCh) || isDelimiter(afterCh);
            if (beforeOk && afterOk) {
              foundEnd = ei + 2;
              break;
            }
            search = ei + 2;
          }
          pos = foundEnd !== -1 ? foundEnd : len;
          tokens.push({ type: 'op', value: 'EI' });
        }
      }
    }
  }
  return tokens;
}

const DEFAULT_DECODER = (bytes) => {
  let out = '';
  for (let i = 0; i < bytes.length; i++) {
    const b = bytes[i];
    if (Object.prototype.hasOwnProperty.call(WIN_ANSI_EXT, b)) out += WIN_ANSI_EXT[b];
    else if (b >= 0x20 || b === 0x09) out += String.fromCharCode(b);
  }
  return out;
};

function multiplyMatrix(m1, m2) {
  return [
    m1[0] * m2[0] + m1[1] * m2[2],
    m1[0] * m2[1] + m1[1] * m2[3],
    m1[2] * m2[0] + m1[3] * m2[2],
    m1[2] * m2[1] + m1[3] * m2[3],
    m1[4] * m2[0] + m1[5] * m2[2] + m2[4],
    m1[4] * m2[1] + m1[5] * m2[3] + m2[5],
  ];
}

async function extractRunsFromStream(streamText, resources, objects, fontCache, runs, depth = 0, initCtm = null) {
  if (!streamText || depth > 5) return;

  // 预加载当前资源中用到的字体解码器（兼容间接引用与内联字体字典）
  const decoders = new Map();
  for (const [fontName, rawRef] of resources.fonts.entries()) {
    const ref = parseRef(rawRef);
    const fontObj = ref ? objects.get(ref) : (rawRef.startsWith('<<') ? { id: null, dictText: rawRef } : null);
    if (fontObj) {
      const dec = await buildFontDecoder(fontObj, objects, fontCache);
      if (dec) decoders.set(fontName, dec);
    }
  }

  const tokens = tokenizeContentStream(streamText);
  const stack = [];
  let inArray = false;
  let arrItems = null;

  let ctm = initCtm ? [...initCtm] : [1, 0, 0, 1, 0, 0];
  const ctmStack = [];

  let currentDecoder = DEFAULT_DECODER;
  let fontSize = 12;
  let leading = 0;
  let tlm = [1, 0, 0, 1, 0, 0];

  const pushText = (str) => {
    if (!str) return;
    const gx = ctm[0] * tlm[4] + ctm[2] * tlm[5] + ctm[4];
    const gy = ctm[1] * tlm[4] + ctm[3] * tlm[5] + ctm[5];
    const tlmScaleY = Math.hypot(tlm[2], tlm[3]) || 1;
    const ctmScaleY = Math.hypot(ctm[2], ctm[3]) || 1;
    const effSize = Math.max(4, Math.min(200, Math.abs(fontSize * tlmScaleY * ctmScaleY) || 12));
    runs.push({
      text: str,
      x: gx,
      y: gy,
      fontSize: effSize,
    });
  };

  for (const tok of tokens) {
    if (tok.type === 'arr_start') {
      inArray = true;
      arrItems = [];
      continue;
    }
    if (tok.type === 'arr_end') {
      if (inArray) stack.push({ type: 'arr', value: arrItems });
      inArray = false;
      arrItems = null;
      continue;
    }
    if (inArray) {
      arrItems.push(tok);
      continue;
    }
    if (tok.type !== 'op') {
      stack.push(tok);
      continue;
    }

    const op = tok.value;
    if (op === 'q') {
      ctmStack.push([...ctm]);
    } else if (op === 'Q') {
      if (ctmStack.length) ctm = ctmStack.pop();
    } else if (op === 'cm') {
      if (stack.length >= 6) {
        const m = [
          Number(stack[stack.length - 6]?.value) || 0,
          Number(stack[stack.length - 5]?.value) || 0,
          Number(stack[stack.length - 4]?.value) || 0,
          Number(stack[stack.length - 3]?.value) || 0,
          Number(stack[stack.length - 2]?.value) || 0,
          Number(stack[stack.length - 1]?.value) || 0,
        ];
        ctm = multiplyMatrix(m, ctm);
      }
    } else if (op === 'BT') {
      tlm = [1, 0, 0, 1, 0, 0];
    } else if (op === 'Tf') {
      const sizeTok = stack[stack.length - 1];
      const nameTok = stack[stack.length - 2];
      if (sizeTok?.type === 'num' && sizeTok.value > 0) fontSize = sizeTok.value;
      if (nameTok?.type === 'name') {
        currentDecoder = decoders.get(nameTok.value) || DEFAULT_DECODER;
      }
    } else if (op === 'TL') {
      const v = stack[stack.length - 1];
      if (v?.type === 'num') leading = v.value;
    } else if (op === 'Tm') {
      if (stack.length >= 6) {
        const a = Number(stack[stack.length - 6]?.value);
        const b = Number(stack[stack.length - 5]?.value);
        const c = Number(stack[stack.length - 4]?.value);
        const d = Number(stack[stack.length - 3]?.value);
        const e = Number(stack[stack.length - 2]?.value);
        const f = Number(stack[stack.length - 1]?.value);
        tlm = [
          Number.isFinite(a) ? a : 1,
          Number.isFinite(b) ? b : 0,
          Number.isFinite(c) ? c : 0,
          Number.isFinite(d) ? d : 1,
          Number.isFinite(e) ? e : 0,
          Number.isFinite(f) ? f : 0,
        ];
      }
    } else if (op === 'Td' || op === 'TD') {
      if (stack.length >= 2) {
        const dx = Number(stack[stack.length - 2]?.value) || 0;
        const dy = Number(stack[stack.length - 1]?.value) || 0;
        if (op === 'TD') leading = -dy;
        tlm = multiplyMatrix([1, 0, 0, 1, dx, dy], tlm);
      }
    } else if (op === 'T*') {
      const stepY = leading || (fontSize * 1.2);
      tlm = multiplyMatrix([1, 0, 0, 1, 0, -stepY], tlm);
    } else if (op === 'Tj') {
      const s = stack[stack.length - 1];
      if (s?.type === 'str') pushText(currentDecoder(s.value));
    } else if (op === 'TJ') {
      const arr = stack[stack.length - 1];
      if (arr?.type === 'arr') {
        let joined = '';
        for (const item of arr.value) {
          if (item.type === 'str') {
            joined += currentDecoder(item.value);
          } else if (item.type === 'num' && item.value < -120) {
            if (joined && !/\s$/.test(joined)) joined += ' ';
          }
        }
        pushText(joined);
      }
    } else if (op === "'") {
      const stepY = leading || (fontSize * 1.2);
      tlm = multiplyMatrix([1, 0, 0, 1, 0, -stepY], tlm);
      const s = stack[stack.length - 1];
      if (s?.type === 'str') pushText(currentDecoder(s.value));
    } else if (op === '"') {
      const stepY = leading || (fontSize * 1.2);
      tlm = multiplyMatrix([1, 0, 0, 1, 0, -stepY], tlm);
      const s = stack[stack.length - 1];
      if (s?.type === 'str') pushText(currentDecoder(s.value));
    } else if (op === 'Do') {
      // 递归解析 Form XObject 中的文本，合并 Form 自身的 /Matrix 与当前 CTM
      const nameTok = stack[stack.length - 1];
      if (nameTok?.type === 'name' && resources.xobjects.has(nameTok.value)) {
        const xRef = parseRef(resources.xobjects.get(nameTok.value));
        const xObj = xRef ? objects.get(xRef) : null;
        if (xObj?.streamBytes && /\/Subtype\s*\/Form\b/.test(xObj.dictText)) {
          try {
            const subBytes = await decodeStream(xObj, objects);
            const subRes = mergeResourceMaps(resources, extractDictValue(xObj.dictText, 'Resources'), objects);
            let subCtm = ctm;
            let matVal = extractDictValue(xObj.dictText, 'Matrix');
            const matRef = parseRef(matVal);
            if (matRef && objects.has(matRef)) matVal = objects.get(matRef).bodyText || '';
            if (matVal && matVal.startsWith('[')) {
              const nums = matVal.slice(1, -1).trim().split(/\s+/).map(Number);
              if (nums.length >= 6 && nums.slice(0, 6).every(Number.isFinite)) {
                subCtm = multiplyMatrix(nums.slice(0, 6), ctm);
              }
            }
            await extractRunsFromStream(bytesToLatin1(subBytes), subRes, objects, fontCache, runs, depth + 1, subCtm);
          } catch {
            /* 忽略单个损坏的 XObject */
          }
        }
      }
    }
    stack.length = 0;
  }
}

/* ------------------------------------------------------------------ */
/* 行重组、双栏阅读顺序重排与段落合并                                    */
/* ------------------------------------------------------------------ */

const CJK_CHAR_RE = /[\u3040-\u30FF\u3400-\u9FFF\uAC00-\uD7AF\uF900-\uFAFF]/;

function cleanLineText(text) {
  return String(text || '')
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function joinLines(prev, next) {
  if (!prev) return next;
  if (!next) return prev;
  // 英文断词连字符：word- + next → wordnext
  if (/[A-Za-z]-$/.test(prev) && /^[a-z]/.test(next)) {
    return prev.slice(0, -1) + next;
  }
  const prevEnd = prev[prev.length - 1];
  const nextStart = next[0];
  // 中日韩文本换行直接拼接，不额外插空格
  if (CJK_CHAR_RE.test(prevEnd) || CJK_CHAR_RE.test(nextStart)) {
    return prev + next;
  }
  return `${prev} ${next}`;
}

function estimateTextWidth(text, fontSize) {
  let w = 0;
  for (let i = 0; i < text.length; i++) {
    w += CJK_CHAR_RE.test(text[i]) ? fontSize * 0.95 : fontSize * 0.5;
  }
  return w;
}

function buildParagraphsFromLines(cleanedLines) {
  if (!cleanedLines.length) return [];

  // 取偏低分位（35%）估算常规行距，避免少行数页面上段落间距拉高阈值
  const gaps = [];
  for (let i = 1; i < cleanedLines.length; i++) {
    const dy = Math.abs(cleanedLines[i - 1].y - cleanedLines[i].y);
    if (dy > 1 && dy < 80) gaps.push(dy);
  }
  gaps.sort((a, b) => a - b);
  const normalStep = gaps.length ? gaps[Math.floor((gaps.length - 1) * 0.35)] : 14;

  const paragraphs = [];
  let para = cleanedLines[0].text;
  let prevLine = cleanedLines[0];

  for (let i = 1; i < cleanedLines.length; i++) {
    const line = cleanedLines[i];
    const dy = Math.abs(prevLine.y - line.y);
    const fontRatio = Math.max(prevLine.fontSize, line.fontSize) / Math.max(1, Math.min(prevLine.fontSize, line.fontSize));
    const paraThreshold = Math.min(Math.max(prevLine.fontSize * 1.45, normalStep * 1.35), prevLine.fontSize * 2.2);
    const isLargeGap = dy > paraThreshold;
    const isNewHeading = fontRatio >= 1.22;
    const isListStart = /^([•●◦▪■\-–—*]|\d+[.)]|\([a-zA-Z0-9]+\))\s+/.test(line.text);
    const isReverseJump = (line.y - prevLine.y) > prevLine.fontSize * 2;

    if (isLargeGap || isNewHeading || isListStart || isReverseJump || para.length >= 900) {
      paragraphs.push(para);
      para = line.text;
    } else {
      para = joinLines(para, line.text);
    }
    prevLine = line;
  }
  if (para) paragraphs.push(para);

  return paragraphs.filter((p) => p.length > 0);
}

/**
 * 启发式检测双栏学术排版（如 IEEE/ACM/arXiv）：
 * 若左右两栏在中线两侧各有足够行且跨中线行占比很低，则按
 * 「顶部通栏（标题/摘要）→ 左栏自上而下 → 右栏自上而下 → 底部通栏（页脚）」重排。
 */
function splitTwoColumnZones(lines) {
  if (lines.length < 8) return null;

  let minX = Infinity;
  let maxEndX = -Infinity;
  for (const l of lines) {
    if (l.x < minX) minX = l.x;
    if (l.endX > maxEndX) maxEndX = l.endX;
  }
  const pageSpan = maxEndX - minX;
  if (pageSpan < 220) return null;

  const midX = minX + pageSpan * 0.5;
  const left = [];
  const right = [];
  const spanning = [];

  for (const l of lines) {
    const pad = Math.max(8, l.fontSize * 0.8);
    if (l.endX <= midX + pad) left.push(l);
    else if (l.x >= midX - pad) right.push(l);
    else spanning.push(l);
  }

  // 两栏各自至少有 4 行，且跨中线行不超过总数的 35%（允许标题/摘要/页脚通栏）
  if (left.length < 4 || right.length < 4) return null;
  if (spanning.length / lines.length > 0.35) return null;

  // 确认左右栏在垂直区间上确实存在并排重叠（排除单栏窄行）
  const leftMaxY = Math.max(...left.map((l) => l.y));
  const leftMinY = Math.min(...left.map((l) => l.y));
  const rightMaxY = Math.max(...right.map((l) => l.y));
  const rightMinY = Math.min(...right.map((l) => l.y));
  const colTop = Math.min(leftMaxY, rightMaxY);
  const colBottom = Math.max(leftMinY, rightMinY);
  if (colTop <= colBottom + 20) return null;

  const byYDesc = (a, b) => (b.y - a.y) || (a.x - b.x);
  const topHeader = spanning.filter((l) => l.y > colTop).sort(byYDesc);
  const bottomFooter = spanning.filter((l) => l.y < colBottom).sort(byYDesc);
  const midSpanning = spanning.filter((l) => l.y <= colTop && l.y >= colBottom);
  // 若双栏重叠区内还有过多跨栏行（可能是宽表格），放弃双栏重排
  if (midSpanning.length > Math.max(2, (left.length + right.length) * 0.15)) return null;

  const zones = [];
  if (topHeader.length) zones.push(topHeader);
  zones.push(left.sort(byYDesc));
  zones.push(right.sort(byYDesc));
  if (bottomFooter.length) zones.push(bottomFooter);
  return zones;
}

function groupRunsIntoParagraphs(runs) {
  if (!runs.length) return [];

  // 1. 按基线 Y 合并成行片段；同一基线上若存在大水平跳变（如双栏横向写流），拆成独立片段
  const lines = [];
  let cur = null;

  for (const run of runs) {
    const piece = run.text.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '');
    if (!piece) continue;
    const tol = Math.max(2, (cur?.fontSize || run.fontSize) * 0.45);
    const sameBaseline = cur && Math.abs(run.y - cur.y) <= tol;
    // 检测同基线大水平跳跃（超过 ~3.5 个字宽且至少 36pt），防止把左右两栏拼成同一行
    const bigHorizJump = sameBaseline && (
      run.x - cur.endX > Math.max(36, cur.fontSize * 3.5)
      || cur.x - run.x > Math.max(36, cur.fontSize * 3.5)
    );

    if (!sameBaseline || bigHorizJump) {
      if (cur) lines.push(cur);
      cur = {
        x: run.x,
        endX: run.x + estimateTextWidth(piece, run.fontSize),
        y: run.y,
        fontSize: run.fontSize,
        text: piece,
      };
    } else {
      if (cur.text && !/\s$/.test(cur.text) && !/^\s/.test(piece)) {
        const lastCh = cur.text[cur.text.length - 1];
        const firstCh = piece[0];
        if (!CJK_CHAR_RE.test(lastCh) && !CJK_CHAR_RE.test(firstCh) && (run.x - cur.endX > run.fontSize * 0.25 || Math.abs(run.y - cur.y) > 0.5)) {
          cur.text += ' ';
        }
      }
      cur.text += piece;
      cur.endX = Math.max(cur.endX, run.x + estimateTextWidth(piece, run.fontSize));
      cur.fontSize = Math.max(cur.fontSize, run.fontSize);
    }
  }
  if (cur) lines.push(cur);

  const cleanedLines = lines
    .map((l) => ({ ...l, text: cleanLineText(l.text) }))
    .filter((l) => l.text.length > 0);
  if (!cleanedLines.length) return [];

  // 2. 双栏学术论文检测与阅读顺序重排
  const zones = splitTwoColumnZones(cleanedLines);
  if (zones) {
    return zones.flatMap((zone) => buildParagraphsFromLines(zone));
  }

  return buildParagraphsFromLines(cleanedLines);
}

/** 将页眉/页脚候选归一化（数字替为 #），便于跨页识别如 "Journal · 1" / "Journal · 2" 等重复模式 */
function normalizeEdgePattern(text) {
  return String(text || '')
    .trim()
    .replace(/\d+/g, '#')
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

const STANDALONE_PAGE_NUM_RE = /^(?:[-–—]\s*)?(?:page\s*)?\d+(?:\s*[/／]\s*\d+)?(?:\s*[-–—])?$|^第\s*\d+\s*页$/i;

/**
 * 识别多页 PDF 中重复出现的页眉、页脚与孤立页码：
 *  - 首尾短段（<= 140 字）在 >= max(3, ceil(40% 页数)) 页重复出现
 *  - 或孤立页码在多页 PDF 的首尾出现
 * 为每页附加 noiseIndices: number[]，同时保留 paragraphs: string[] 兼容既有调用方。
 */
function markRepeatedEdgeNoise(pages) {
  const totalPages = pages.length;
  if (totalPages < 2) {
    return pages.map((p) => ({ ...p, noiseIndices: [] }));
  }

  const topCounts = new Map();
  const bottomCounts = new Map();

  for (const p of pages) {
    const list = p.paragraphs;
    if (!list.length) continue;
    const first = list[0];
    if (first.length <= 140) {
      const k = normalizeEdgePattern(first);
      if (k) topCounts.set(k, (topCounts.get(k) || 0) + 1);
    }
    if (list.length > 1) {
      const last = list[list.length - 1];
      if (last.length <= 140) {
        const k = normalizeEdgePattern(last);
        if (k) bottomCounts.set(k, (bottomCounts.get(k) || 0) + 1);
      }
    }
  }

  const repeatThreshold = Math.max(3, Math.ceil(totalPages * 0.4));

  return pages.map((p) => {
    const list = p.paragraphs;
    const noiseSet = new Set();
    if (list.length) {
      const first = list[0];
      if (
        STANDALONE_PAGE_NUM_RE.test(first)
        || (first.length <= 140 && (topCounts.get(normalizeEdgePattern(first)) || 0) >= repeatThreshold)
      ) {
        noiseSet.add(0);
      }
    }
    if (list.length > 1) {
      const lastIdx = list.length - 1;
      const last = list[lastIdx];
      if (
        STANDALONE_PAGE_NUM_RE.test(last)
        || (last.length <= 140 && (bottomCounts.get(normalizeEdgePattern(last)) || 0) >= repeatThreshold)
      ) {
        noiseSet.add(lastIdx);
      }
    }
    return { ...p, noiseIndices: [...noiseSet].sort((a, b) => a - b) };
  });
}

/* ------------------------------------------------------------------ */
/* 主入口                                                              */
/* ------------------------------------------------------------------ */

/**
 * 从 PDF 二进制数据中提取按页组织的段落列表。
 * @param {ArrayBuffer|Uint8Array} input
 * @returns {Promise<{pageCount: number, pages: Array<{page: number, paragraphs: string[]}>, hasText: boolean, encrypted: boolean}>}
 */
export async function extractPdfText(input) {
  const rawBytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!rawBytes.length) {
    throw new Error('PDF 文件为空');
  }

  // 验证 PDF 魔数（规范允许前 1024 字节存在前置字节）
  const head = bytesToLatin1(rawBytes.subarray(0, Math.min(1024, rawBytes.length)));
  if (!head.includes('%PDF-')) {
    throw new Error('不是有效的 PDF 文件');
  }

  const rawText = bytesToLatin1(rawBytes);

  // 检查是否加密
  if (/\/Encrypt\s+(\d+\s+\d+\s+R|<<)/.test(rawText)) {
    return { pageCount: 0, pages: [], hasText: false, encrypted: true };
  }

  const objects = parseObjects(rawText, rawBytes);
  await unpackObjectStreams(objects);

  const pageEntries = collectPages(objects, rawText);
  const fontCache = new Map();
  const pages = [];
  let hasText = false;

  for (let i = 0; i < pageEntries.length; i++) {
    const { obj, resources } = pageEntries[i];
    const contentsVal = extractDictValue(obj.dictText, 'Contents');
    const rawRefs = parseRefList(contentsVal);
    const contentRefs = [];
    for (const refId of rawRefs) {
      const cObj = objects.get(refId);
      if (cObj && !cObj.streamBytes && cObj.bodyText?.startsWith('[')) {
        contentRefs.push(...parseRefList(cObj.bodyText));
      } else {
        contentRefs.push(refId);
      }
    }

    const streamParts = [];
    for (const refId of contentRefs) {
      const cObj = objects.get(refId);
      if (!cObj?.streamBytes) continue;
      try {
        const decoded = await decodeStream(cObj, objects);
        streamParts.push(bytesToLatin1(decoded));
      } catch {
        /* 单段流损坏不中断整页 */
      }
    }

    const runs = [];
    if (streamParts.length) {
      await extractRunsFromStream(streamParts.join('\n'), resources, objects, fontCache, runs, 0);
    }

    const paragraphs = groupRunsIntoParagraphs(runs);
    if (paragraphs.length) hasText = true;
    pages.push({ page: i + 1, paragraphs });
  }

  const markedPages = markRepeatedEdgeNoise(pages);
  const noiseCount = markedPages.reduce((sum, p) => sum + p.noiseIndices.length, 0);

  return {
    pageCount: pageEntries.length,
    pages: markedPages,
    hasText,
    noiseCount,
    encrypted: false,
  };
}
