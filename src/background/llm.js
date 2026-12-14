/**
 * OpenAI 兼容的 Chat Completions 客户端。
 * 支持流式（SSE）与非流式，错误统一抛 LlmError，便于上层给出人话提示。
 */

/** 根据浏览器语言选择中文或英文报错（Node 环境下无语言信息默认中文，保持自检稳定） */
function isZhLocale() {
  try {
    const lang = globalThis.chrome?.i18n?.getUILanguage?.() || globalThis.navigator?.language || '';
    return !lang || /^zh/i.test(lang);
  } catch {
    return true;
  }
}

function msg(zh, en) {
  return isZhLocale() ? zh : en;
}

export class LlmError extends Error {
  constructor(message, status = 0, body = '') {
    super(message);
    this.name = 'LlmError';
    this.status = status;
    this.body = body;
  }
}

/**
 * 把用户填的 base URL 归一化成 /chat/completions 端点。
 * 支持四种写法：
 *   https://api.deepseek.com                         -> https://api.deepseek.com/chat/completions
 *   https://api.openai.com/v1                        -> https://api.openai.com/v1/chat/completions
 *   https://xxx/v1/chat/completions                  -> 原样使用
 *   https://xxx/chat/completions?api-version=2024-06 -> 保留查询参数
 */
export function normalizeEndpoint(baseUrl) {
  const raw = String(baseUrl || '').trim();
  if (!raw) throw new LlmError(msg('还没有填写 API 地址，先去设置页配置', 'API base URL is not set. Configure it in Settings first.'));
  try {
    const parsed = new URL(raw);
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if (/\/chat\/completions$/i.test(cleanPath)) {
      parsed.pathname = cleanPath;
      return parsed.toString();
    }
    parsed.pathname = `${cleanPath}/chat/completions`;
    return parsed.toString();
  } catch {
    const base = raw.replace(/\/+$/, '');
    if (/\/chat\/completions$/i.test(base)) return base;
    return base + '/chat/completions';
  }
}

/** 兼容部分代理返回的数组形式 message.content（[{ type: 'text', text }]） */
function extractContentText(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (typeof part === 'string' ? part : (part?.type === 'text' || typeof part?.text === 'string' ? part.text : '')))
      .filter(Boolean)
      .join('');
  }
  return '';
}

function httpErrorMessage(status, bodyText) {
  const snippet = (bodyText || '').slice(0, 200).replace(/\s+/g, ' ');
  switch (status) {
    case 400:
      return msg(
        `请求被拒绝（400）：${snippet || '参数不合法，检查模型名'}`,
        `Bad request (400): ${snippet || 'invalid parameters or model name'}`
      );
    case 401:
      return msg('API Key 无效或已过期（401）', 'Invalid or expired API key (401)');
    case 403:
      return msg(
        `没有权限（403）：${snippet || '检查账号额度或模型权限'}`,
        `Forbidden (403): ${snippet || 'check account quota or model access'}`
      );
    case 404:
      return msg(
        `接口或模型不存在（404）：${snippet || '检查 API 地址与模型名'}`,
        `Endpoint or model not found (404): ${snippet || 'check base URL and model name'}`
      );
    case 429:
      return msg('请求太频繁或额度用完（429），稍后再试', 'Rate limited or quota exceeded (429). Try again later.');
    case 500:
    case 502:
    case 503:
    case 504:
      return msg(
        `服务端错误（${status}），模型可能正在加载或过载`,
        `Server error (${status}). The provider may be overloaded or starting up.`
      );
    default:
      return msg(`请求失败（${status}）：${snippet}`, `Request failed (${status}): ${snippet}`);
  }
}

/** 用 AbortController 组合外部 signal 与可续期超时（流式收到分片时调用 touch 续期） */
function withTimeout(signal, timeoutMs) {
  const controller = new AbortController();
  const budget = Math.max(5000, timeoutMs || 60000);
  const onAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  let timer = null;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(new DOMException('请求超时', 'TimeoutError')), budget);
  };
  arm();
  return {
    signal: controller.signal,
    touch() {
      if (!controller.signal.aborted) arm();
    },
    cleanup() {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    },
  };
}

/** 推理类模型通常不支持自定义 temperature，传了会返回 400（兼容带厂商前缀与 Ollama 冒号标签） */
export function isReasoningModel(model) {
  const name = String(model || '').trim();
  const base = name.includes('/') ? name.slice(name.lastIndexOf('/') + 1) : name;
  return /^(o[134](?=[-:]|$)|gpt-5(?=[-:]|$))/i.test(base)
    || /(?:reasoner|deepseek-r1(?=[-:]|$)|qwq(?=[-:]|$))/i.test(base);
}

async function readSseStream(response, onDelta, onProgress, onActivity) {
  if (!response.body) return '';
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  let rawText = '';
  let sawData = false;
  let streamDone = false;

  // 流式 <think>...</think> 过滤状态机：兼容 Ollama / llama.cpp / vLLM 等将思考内容写入 delta.content 的模型
  let thinkState = 'start'; // 'start' | 'in_think' | 'body'
  let thinkBuf = '';
  let trimBodyLead = false;

  const emitDelta = (text) => {
    if (!text) return;
    if (trimBodyLead) {
      text = text.replace(/^\s+/, '');
      if (!text) return;
      trimBodyLead = false;
    }
    full += text;
    try {
      onDelta?.(text);
    } catch {
      /* 回调异常不影响读取 */
    }
  };

  const emitThinking = () => {
    try {
      onProgress?.('thinking');
    } catch {
      /* 回调异常不影响读取 */
    }
  };

  const handleContentDelta = (delta) => {
    if (thinkState === 'body') {
      emitDelta(delta);
      return;
    }
    thinkBuf += delta;
    while (thinkBuf) {
      if (thinkState === 'start') {
        const trimmed = thinkBuf.trimStart();
        if (!trimmed) return;
        if (/^<think>/i.test(trimmed)) {
          thinkState = 'in_think';
          thinkBuf = trimmed.slice(7);
          emitThinking();
          continue;
        }
        if ('<think>'.startsWith(trimmed.toLowerCase())) {
          // 可能是被拆分的 "<thi" 前缀，暂存等下一个分片
          return;
        }
        thinkState = 'body';
        const out = thinkBuf;
        thinkBuf = '';
        emitDelta(out);
        return;
      }
      if (thinkState === 'in_think') {
        const closeMatch = thinkBuf.match(/<\/think>\s*/i);
        if (closeMatch) {
          // 回到 start 状态以兼容连续多个前导 <think>...</think> 块
          thinkState = 'start';
          trimBodyLead = true;
          thinkBuf = thinkBuf.slice(closeMatch.index + closeMatch[0].length);
          continue;
        }
        // 仅保留末尾可能跨越分片边界的 "</think>" 片段，避免思考文本无限占用内存
        if (thinkBuf.length > 16) thinkBuf = thinkBuf.slice(-16);
        emitThinking();
        return;
      }
      return;
    }
  };

  const flushThinkBuffer = () => {
    if (thinkState === 'start' && thinkBuf) {
      const out = thinkBuf;
      thinkBuf = '';
      thinkState = 'body';
      emitDelta(out);
    }
  };

  const processLine = (raw) => {
    const line = raw.trim();
    if (!line || !line.startsWith('data:')) return false;
    if (!sawData) {
      sawData = true;
      rawText = '';
    }
    const payload = line.slice(5).trim();
    if (payload === '[DONE]') return true;
    let json;
    try {
      json = JSON.parse(payload);
    } catch {
      return false; // 不完整或非 JSON 行，跳过
    }
    if (json?.error) {
      const errText = typeof json.error === 'string'
        ? json.error
        : json.error.message || JSON.stringify(json.error);
      throw new LlmError(msg(`服务端返回错误：${errText}`, `Provider error: ${errText}`));
    }
    const choice = json?.choices?.[0];
    const delta = extractContentText(choice?.delta?.content ?? choice?.message?.content ?? '');
    if (delta) {
      handleContentDelta(delta);
    } else if (choice?.delta?.reasoning_content || choice?.delta?.reasoning) {
      // 推理模型思考阶段：通知上层续期超时并提示「思考中」，但不混入最终译文（兼容 reasoning_content 与 reasoning）
      emitThinking();
    }
    return false;
  };

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        streamDone = true;
        break;
      }
      onActivity?.();
      const chunk = decoder.decode(value, { stream: true });
      buffer += chunk;
      if (!sawData) rawText += chunk;

      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() || '';

      for (const raw of lines) {
        if (processLine(raw)) {
          flushThinkBuffer();
          return full;
        }
      }
    }

    // 冲刷残留多字节字符与最后一行（部分网关末尾不带换行符）
    const tail = decoder.decode();
    if (tail) {
      buffer += tail;
      if (!sawData) rawText += tail;
    }
    if (buffer.trim()) {
      for (const raw of buffer.split(/\r?\n/)) {
        if (processLine(raw)) {
          flushThinkBuffer();
          return full;
        }
      }
    }
    flushThinkBuffer();

    // 有些网关 / 本地服务无视 stream:true，直接回一个普通 JSON。
    // 兜底解析一次，否则界面只会显示「没有返回内容」，用户根本不知道哪里错了。
    if (!sawData && !full) {
      let directJson = null;
      try {
        directJson = JSON.parse(rawText);
      } catch {
        /* 不是 JSON，保持空结果让上层提示 */
      }
      if (directJson?.error) {
        const errText = typeof directJson.error === 'string'
          ? directJson.error
          : directJson.error.message || JSON.stringify(directJson.error);
        throw new LlmError(msg(`服务端返回错误：${errText}`, `Provider error: ${errText}`));
      }
      const direct = extractContentText(directJson?.choices?.[0]?.message?.content ?? '');
      if (direct) {
        handleContentDelta(direct);
        flushThinkBuffer();
        return full;
      }
    }

    return full;
  } finally {
    if (!streamDone) reader.cancel().catch(() => {});
    try {
      reader.releaseLock();
    } catch {
      /* ignore */
    }
  }
}

/**
 * 发起一次对话补全。
 * @param {object} opts
 * @param {object} opts.settings 设置（apiBaseUrl/apiKey/model/temperature/timeoutMs）
 * @param {Array<{role:string,content:string}>} opts.messages
 * @param {(delta:string)=>void} [opts.onDelta] 流式增量
 * @param {(stage:string)=>void} [opts.onProgress] 思考阶段等进度回调
 * @param {AbortSignal} [opts.signal]
 * @param {boolean} [opts.stream] 覆盖 settings.stream
 * @returns {Promise<string>} 完整文本
 */
export async function chatCompletion({ settings, messages, onDelta, onProgress, signal, stream }) {
  const url = normalizeEndpoint(settings.apiBaseUrl);
  const useStream = stream ?? settings.stream !== false;
  const timeout = withTimeout(signal, settings.timeoutMs);

  const headers = { 'Content-Type': 'application/json' };
  if (settings.apiKey) headers.Authorization = `Bearer ${settings.apiKey}`;
  if (useStream) headers.Accept = 'text/event-stream';

  const body = {
    model: settings.model,
    messages,
    stream: useStream,
  };
  if (!isReasoningModel(settings.model)) {
    body.temperature = Number.isFinite(Number(settings.temperature)) ? Number(settings.temperature) : 0.2;
  }

  let response;
  try {
    response = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: timeout.signal,
    });
  } catch (err) {
    timeout.cleanup();
    if (signal?.aborted) {
      throw new DOMException(msg('已取消', 'Cancelled'), 'AbortError');
    }
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError' || timeout.signal.aborted) {
      throw new LlmError(msg('请求超时，模型没有响应', 'Request timed out; the model did not respond'));
    }
    throw new LlmError(
      msg(
        `无法连接接口：${err?.message || err}（检查地址、网络或代理）`,
        `Cannot connect to endpoint: ${err?.message || err} (check URL, network, or proxy)`
      )
    );
  }

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    timeout.cleanup();
    throw new LlmError(httpErrorMessage(response.status, text), response.status, text.slice(0, 500));
  }

  try {
    if (!useStream) {
      const data = await response.json();
      if (data?.error) {
        const errText = typeof data.error === 'string'
          ? data.error
          : data.error.message || JSON.stringify(data.error);
        throw new LlmError(msg(`服务端返回错误：${errText}`, `Provider error: ${errText}`));
      }
      return extractContentText(data?.choices?.[0]?.message?.content ?? '');
    }
    timeout.touch();
    return await readSseStream(response, onDelta, onProgress, () => timeout.touch());
  } catch (err) {
    if (signal?.aborted) {
      throw new DOMException(msg('已取消', 'Cancelled'), 'AbortError');
    }
    if (err?.name === 'TimeoutError' || err?.name === 'AbortError' || timeout.signal.aborted) {
      throw new LlmError(msg('读取响应超时', 'Timed out while reading response'));
    }
    throw err instanceof LlmError
      ? err
      : new LlmError(msg(`解析响应失败：${err?.message || err}`, `Failed to parse response: ${err?.message || err}`));
  } finally {
    timeout.cleanup();
  }
}
