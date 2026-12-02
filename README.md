# Saya 翻译 · AI Translator

> 一个开箱即用的 Chrome 扩展框架：**划词翻译 + 整页双语对照**，后端接入任意 **OpenAI 兼容**的大模型接口。
> 无构建、无依赖、无遥测，克隆下来就能加载运行。

---

## 特性

- **划词即译**：选中文字后出现「译」气泡，点击就地弹出面板，译文逐字流式出现。
- **整页翻译**：一键把整页变成双语对照（原文保留、译文用虚线下划线标出），也可以切换成直接替换。
- **批量合并请求**：整页文本按字符预算切批、多批并发，比逐段请求省一大截 token 和时间。
- **失败自动降级**：某批解析失败或超时，会退回逐段翻译，不会因为一段文本拖垮整页。
- **译文缓存**：同一段文本第二次翻译直接命中本地缓存（换模型/换语言自动失效）。
- **任意兼容接口**：DeepSeek、OpenAI、硅基流动、OpenRouter、本地 llama.cpp / Ollama / LM Studio 都行。
- **UI 隔离**：气泡、面板、提示都在 Shadow DOM 里，站点 CSS 污染不到它。
- **隐私**：API Key 只存在 `chrome.storage.local`，请求从浏览器直连你填的地址，没有中转服务器。

## 快速开始

不需要 Node、不需要 npm、不需要打包。

1. 打开 Chrome，地址栏输入 `chrome://extensions`
2. 右上角打开 **开发者模式**
3. 点 **加载已解压的扩展程序**，选择本仓库根目录（含 `manifest.json` 的那一层）
4. 点扩展图标 → 右上角 ⚙ → 填接口地址、API Key、模型名 → **测试连接**
5. 回到任意网页，选中文字，点「译」

快捷键（可在 `chrome://extensions/shortcuts` 改）：

| 快捷键 | 作用 |
| --- | --- |
| `Alt + T` | 翻译当前选中文本 |
| `Alt + Shift + T` | 翻译 / 还原整页 |
| `Esc` | 关闭气泡与面板 |

右键菜单同样提供「翻译选中」「翻译整页」「还原整页」。

## 接口配置示例

| 服务 | Base URL | 模型名 |
| --- | --- | --- |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| 硅基流动 | `https://api.siliconflow.cn/v1` | `Qwen/Qwen2.5-7B-Instruct` |
| 本地 llama.cpp | `http://127.0.0.1:8092/v1` | 启动时 `-a` 指定的别名，或模型文件名 |
| Ollama | `http://127.0.0.1:11434/v1` | `qwen2.5:7b` |
| LM Studio | `http://127.0.0.1:1234/v1` | 加载的模型标识 |

> 本地地址（localhost / 127.0.0.1 / 192.168.x.x）允许不填 API Key。
> Base URL 填到 `/v1` 或直接填完整 `/chat/completions` 都能识别。

## 目录结构

```text
saya-translator/
├── manifest.json              # MV3 清单
├── icons/                     # 16/32/48/128 图标（tools/make-icons.ps1 生成）
├── src/
│   ├── background/            # Service Worker：唯一的大脑
│   │   ├── service-worker.js  #   消息路由、右键菜单、快捷键
│   │   ├── translator.js      #   切批、并发、缓存、降级
│   │   ├── llm.js             #   OpenAI 兼容客户端（SSE 流式）
│   │   ├── prompt.js          #   提示词模板（改风格只动这里）
│   │   ├── cache.js           #   storage 缓存（防抖落盘 + LRU 裁剪）
│   │   └── settings.js        #   设置读写（默认值见 src/shared）
│   ├── shared/
│   │   └── defaults.js        # 唯一的默认设置来源（background / popup / options 共用）
│   ├── content/               # 内容脚本：住在网页里
│   │   ├── content.js         #   划词气泡 / 整页收集 / 双语渲染 / 还原
│   │   └── content.css        #   译文样式
│   ├── popup/                 # 工具栏弹窗（type="module"）
│   └── options/               # 设置页（type="module"）
└── tools/
    ├── make-icons.ps1         # 重新生成图标
    ├── verify.mjs             # 自检：语法 + manifest 引用 + 纯函数用例
    └── pack.ps1               # 打包成可上传商店的 zip
```

## 数据流

```text
选中文字 / 点击「翻译本页」
        │
        ▼
 content.js  ──长连接 port──▶  service-worker.js
        ▲                          │
        │  delta / chunk / done    ├─ translator.js  切批 · 并发 · 缓存
        └──────────────────────────┤                  │
                                   └─ llm.js  ──fetch──▶ 你的大模型接口
```

- 内容脚本与后台用 `chrome.runtime.connect` 长连接通信，后台可以持续推 `delta`（流式）和 `chunk`（分批结果）。
- 页面关闭或刷新时 port 断开，后台自动 `AbortController.abort()`，不会留下挂起的请求。

### 批量翻译协议

整页模式下，后台把若干段文本合并成一次请求：

```text
[1] First paragraph.
[2] Second paragraph.
```

模型被要求按 `[n] 译文` 的格式逐行返回，后台用正则解析并按序号回填。解析不全的段落会单独重试，避免整页出现空洞。

## 设置项说明

| 设置 | 说明 |
| --- | --- |
| 每批最大字符数 | 单次请求合并多少字符，默认 1200；小模型可调低 |
| 并发请求数 | 同时发几个批次，默认 3；接口限流就调低 |
| 整页显示方式 | 双语对照 / 直接替换 |
| 术语表 | 每行 `原文=译文`，会拼进 system prompt 强制统一 |
| 追加提示词 | 例如「译文口语化，保留 Markdown」 |
| 译文缓存 | 关闭后每次都重新请求；缓存条数上限默认 2000 |

## 开发

纯原生 ES Module，改完文件在 `chrome://extensions` 点扩展卡片上的刷新按钮即可，**不需要构建步骤**。

```powershell
# 自检：语法 + manifest 引用 + 纯函数用例（零依赖，Node 18+）
node tools\verify.mjs

# 重新生成图标（需要 Windows PowerShell + System.Drawing）
powershell -ExecutionPolicy Bypass -File tools\make-icons.ps1

# 打包成 dist/saya-translator.zip
powershell -ExecutionPolicy Bypass -File tools\pack.ps1
```

> 为什么自检要自己实现一遍：`src/background/*.js` 是 ESM，但仓库刻意不放 `package.json`，
> Node 会按 CJS 处理它们，而 **Node 24 对「含 `import` 的 `.js`」执行 `node --check` 会返回 0 却不做任何解析**。
> `tools/verify.mjs` 把 ESM 源码复制成 `.mjs` 再校验，顺带统一跑纯函数回归用例，避免"以为测过了"。

调试：

- Service Worker 日志：`chrome://extensions` → 本扩展 → 「检查视图 service worker」
- 内容脚本日志：网页上 F12 直接看
- 提示词与请求体都在 `src/background/prompt.js` / `llm.js` 里，改完刷新扩展即可

### 想上构建工具？

当前刻意保持零依赖，方便随时加载调试。要迁到 TypeScript / React / 热更新，推荐：

- [WXT](https://wxt.dev/) —— 目录约定和本仓库结构几乎一致，迁移成本最低
- [Plasmo](https://docs.plasmo.com/) —— React 生态成熟
- 手搓 Vite + `vite-plugin-web-extension`

## 已知限制

- 只翻译**静态文本节点**；动态加载的内容需要等页面渲染完再点一次「翻译本页」（后续可加 MutationObserver）。
- 不做语言检测的跳过逻辑：整页里已经是目标语言的段落也会被送出去，靠缓存和 prompt 尽量减少浪费。
- 单段超过 `chunkSize` 的文本会独占一次请求，超长文章建议分段。
- 译文以 `span` 插入 DOM，复杂布局（如 `display: flex` 的文本容器）可能出现换行错位，可切换到「直接替换」模式。
- Service Worker 可能被浏览器回收，缓存写入做了防抖，极端情况下最近几百毫秒的缓存会丢失（不影响翻译结果）。

## Roadmap

- [ ] MutationObserver 自动翻译动态内容
- [ ] 输入框 / 评论框内 `Alt+Enter` 翻译
- [ ] 悬浮原文对照（鼠标悬停显示原文）
- [ ] 多模型配置切换（一档日常、一档高质量）
- [ ] PDF / 字幕（YouTube）翻译
- [ ] i18n：英文界面

## 安全说明

- API Key 保存在 `chrome.storage.local`，同浏览器内其他扩展读不到，但本机拥有管理员权限的程序可以读取。若要发布给他人使用，建议改成自建后端代理，前端不落 key。
- `host_permissions` 为 `<all_urls>`，因为接口地址由用户自定义，无法预先声明。若只用自己的固定接口，可以改成具体域名以减小权限面。
- 扩展不收集任何数据，不含分析脚本和远程代码。

## License

[MIT](LICENSE)
