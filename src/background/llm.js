/**
 * OpenAI 兼容的 Chat Completions 客户端。
 * 支持流式（SSE）与非流式，错误统一抛 LlmError，便于上层给出人话提示。
 */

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
 * 支持三种写法：
 *   https://api.deepseek.com            -> https://api.deepseek.com/chat/completions
 *   https://api.openai.com/v1           -> https://api.openai.com/v1/chat/completions
 *   https://xxx/v1/chat/completions     -> 原样使用
 */
export function normalizeEndpoint(baseUrl) {
  const base = String(baseUrl || '').trim().replace(/\/+$/, '');
  if (!base) throw new LlmError('还没有填写 API 地址，先去设置页配置');
  if (/\/chat\/completions$/i.test(base)) return base;
  return base + '/chat/completions';
}

function httpErrorMessage(status, bodyText) {
  const snippet = (bodyText || '').slice(0, 200).replace(/\s+/g, ' ');
  switch (status) {
    case 400: return `请求被拒绝（400）：${snippet || '参数不合法，检查模型名'}`;
    case 401: return 'API Key 无效或已过期（401）';
    case 403: return `没有权限（403）：${snippet || '检查账号额度或模型权限'}`;
    case 404: return `接口或模型不存在（404）：${snippet || '检查 API 地址与模型名'}`;
    case 429: return '请求太频繁或额度用完（429），稍后再试';
    case 500:
    case 502:
    case 503:
    case 504: return `服务端错误（${status}），模型可能正在加载或过载`;
    default: return `请求失败（${status}）：${snippet}`;
  }
}

/** 用 AbortController 组合外部 signal 与超时 */
function withTimeout(signal, timeoutMs) {
  const controller = new AbortController();
  const onAbort = () => controller.abort(signal?.reason);
  if (signal) {
    if (signal.aborted) controller.abort(signal.reason);
    else signal.addEventListener('abort', onAbort, { once: true });
  }
  const timer = setTimeout(() => controller.abort(new DOMException('请求超时', 'TimeoutError')), Math.max(5000, timeoutMs || 60000));
  return {
    signal: controller.signal,
    cleanup() {
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', onAbort);
    },
  };
}

async function readSseStream(response, onDelta) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  let full = '';
  let rawText = '';
  let sawData = false;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    const chunk = decoder.decode(value, { stream: true });
    buffer += chunk;
    rawText += chunk;

    const lines = buffer.split(/\r?\n/);
    buffer = lines.pop() || '';

    for (const raw of lines) {
      const line = raw.trim();
      if (!line || !line.startsWith('data:')) continue;
      sawData = true;
      const payload = line.slice(5).trim();
      if (payload === '[DONE]') return full;
      let json;
      try {
        json = JSON.parse(payload);
      } catch {
        continue; // 不完整的一行，等下一块
      }
      const choice = json?.choices?.[0];
      const delta = choice?.delta?.content ?? choice?.message?.content ?? '';
      if (delta) {
        full += delta;
        try {
          onDelta?.(delta);
        } catch {
          /* 回调异常不影响读取 */
        }
      }
    }
  }

  // 有些网关 / 本地服务无视 stream:true，直接回一个普通 JSON。
  // 兜底解析一次，否则界面只会显示「没有返回内容」，用户根本不知道哪里错了。
  if (!sawData && !full) {
    try {
      const direct = JSON.parse(rawText)?.choices?.[0]?.message?.content ?? '';
      if (direct) {
        onDelta?.(direct);
        return direct;
      }
    } catch {
      /* 不是 JSON，保持空结果让上层提示 */
    }
  }

  return full;
}

/**
 * 发起一次对话补全。
 * @param {object} opts
 * @param {object} opts.settings 设置（apiBaseUrl/apiKey/model/temperature/timeoutMs）
 * @param {Array<{role:string,content:string}>} opts.messages
 * @param {(delta:string)=>void} [opts.onDelta] 流式增量
 * @param {AbortSignal} [opts.signal]
 * @param {boolean} [opts.stream] 覆盖 settings.stream
 * @returns {Promise<string>} 完整文本
 */
export async function chatCompletion({ settings, messages, onDelta, signal, stream }) {
  const url = normalizeEndpoint(settings.apiBaseUrl);
  const useStream = stream ?? settings.stream !== false;
  const timeout = withTimeout(signal, settings.timeoutMs);

  const headers = { 'Content-Type': 'application/json' };
  if (settings.apiKey) headers.Authorization = `Bearer ${settings.apiKey}`;
  if (useStream) headers.Accept = 'text/event-stream';

  const body = {
    model: settings.model,
    messages,
    temperature: Number.isFinite(Number(settings.temperature)) ? Number(settings.temperature) : 0.2,
    stream: useStream,
  };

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
    if (err?.name === 'AbortError') {
      throw new LlmError(signal?.aborted ? '已取消' : '请求超时，模型没有响应');
    }
    throw new LlmError(`无法连接接口：${err?.message || err}（检查地址、网络或代理）`);
  }

  if (!response.ok) {
    const text = await response.text().catch(() => '');
    timeout.cleanup();
    throw new LlmError(httpErrorMessage(response.status, text), response.status, text.slice(0, 500));
  }

  try {
    if (!useStream) {
      const data = await response.json();
      return data?.choices?.[0]?.message?.content ?? '';
    }
    return await readSseStream(response, onDelta);
  } catch (err) {
    if (err?.name === 'AbortError') {
      throw new LlmError(signal?.aborted ? '已取消' : '读取响应超时');
    }
    throw err instanceof LlmError ? err : new LlmError(`解析响应失败：${err?.message || err}`);
  } finally {
    timeout.cleanup();
  }
}
