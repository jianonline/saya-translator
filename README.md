# Saya 翻译 · AI Translator

> 一个开箱即用的 Chrome 扩展框架：**划词翻译 + 整页双语对照 + 图片文字翻译**，后端接入任意 **OpenAI 兼容**的大模型接口，支持**多供应商多模型随时切换**。
> 无构建、无依赖、无遥测，克隆下来就能加载运行。

---

## 特性

- **划词即译**：选中文字后出现「译」气泡，点击就地弹出面板，译文逐字流式出现。
- **整页翻译**：一键把整页变成双语对照（原文保留、译文用虚线下划线标出），也可以切换成直接替换。
- **批量合并请求**：整页文本按字符预算切批、多批并发，比逐段请求省一大截 token 和时间。
- **失败自动降级**：某批解析失败或超时，会退回逐段翻译，不会因为一段文本拖垮整页。
- **译文缓存**：同一段文本第二次翻译直接命中本地缓存（换模型/换语言自动失效）。
- **任意兼容接口**：DeepSeek、OpenAI、硅基流动、OpenRouter、本地 llama.cpp / Ollama / LM Studio 都行。
- **多供应商 / 多模型**：供应商（地址 + 密钥）和模型分开管理，可以配好几套（日常用便宜的、长文用贵的），弹窗里下拉即切，当前模型跟着走。
- **模型名自动获取**：填好地址和密钥后点「获取列表」，直接拉 `/models` 里的模型名挑；接口不给列表时照样手填。
- **站点 / 语言规则**：可以指定哪些网站完全不运行、哪些网站进去就自动翻，也可以按页面语言「总是翻译」或「永不翻译」。
- **图片文字翻译**（可选）：整页翻译时可顺带识别图片里的文字，把译文按原位置盖在原字上；需要当前模型支持视觉。
- **旧配置自动迁移**：从老版本升级时，原来的地址 / 密钥 / 模型会变成「原来的配置」供应商，不需要重填。
- **UI 隔离**：气泡、面板、提示都在 Shadow DOM 里，站点 CSS 污染不到它。
- **界面多语言**：界面文案跟随浏览器 UI 语言（中文浏览器显示中文，其它语言回落到英文），首次安装时目标语言也按浏览器语言挑。
- **隐私**：API Key 只存在 `chrome.storage.local`，请求从浏览器直连你填的地址，没有中转服务器。

## 快速开始

不需要 Node、不需要 npm、不需要打包。

1. 打开 Chrome，地址栏输入 `chrome://extensions`
2. 右上角打开 **开发者模式**
3. 点 **加载已解压的扩展程序**，选择本仓库根目录（含 `manifest.json` 的那一层）
4. 点扩展图标 → 右上角 ⚙ → **供应商**里填地址 + 密钥 → **模型**里填模型名、勾选「设为当前」（模型支持看图就把「视觉」也勾上）→ **测试连接**
5. 回到任意网页，选中文字，点「译」

弹窗顶部有模型下拉，随时切换；切换后下一次翻译立刻生效。

快捷键（可在 `chrome://extensions/shortcuts` 改）：

| 快捷键 | 作用 |
| --- | --- |
| `Alt + T` | 翻译当前选中文本 |
| `Alt + Shift + T` | 翻译 / 还原整页 |
| `Alt + Shift + I` | 翻译本页图片里的文字 |
| `Esc` | 关闭气泡与面板 |

右键菜单同样提供「翻译选中」「翻译整页」「翻译本页图片」「还原整页」。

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

### 多模型是怎么组织的

```text
供应商 provider { label, apiBaseUrl, apiKey }
        └── 模型 model { label, providerId, model, vision }
                                     ▲
                              activeModelId 指向这里
```

- 一个供应商可以挂多个模型（同一个 key，不同模型名），也可以一个模型一个供应商（不同中转站）。
- 翻译时只认「当前选中模型」，它的地址与密钥从所属供应商取；换模型 = 换地址 + 换模型名。
- `vision` 是给图片翻译用的能力标记：没勾选的模型不会收到图片请求。
- 缓存 key 里包含模型名与接口地址，切换模型后不会误用另一家的缓存。
- 删除供应商会连带删除它下面的模型，并自动把「当前模型」挪到还能用的那个上。

## 目录结构

```text
saya-translator/
├── manifest.json              # MV3 清单（name/description 走 _locales）
├── icons/                     # 16/32/48/128 图标（tools/make-icons.ps1 生成）
├── _locales/                  # 界面文案：zh_CN（默认）/ en，键集合必须一致
├── src/
│   ├── background/            # Service Worker：唯一的大脑
│   │   ├── service-worker.js  #   消息路由、右键菜单、快捷键
│   │   ├── translator.js      #   切批、并发、缓存、降级
│   │   ├── llm.js             #   OpenAI 兼容客户端（SSE 流式）
│   │   ├── vision.js          #   图片翻译：下载 → 缩放 → 视觉模型 → 解析坐标
│   │   ├── prompt.js          #   提示词模板（改风格只动这里）
│   │   ├── cache.js           #   storage 缓存（防抖落盘 + LRU 裁剪）
│   │   └── settings.js        #   设置读写（默认值见 src/shared）
│   ├── shared/
│   │   ├── defaults.js        # 唯一的默认设置来源（background / popup / options 共用）
│   │   ├── i18n.js            # t() / localizeDom() / 浏览器语言 → 目标语言
│   │   ├── rules.js           # 站点与语言规则（禁用 / 自动 / 总是 / 永不）
│   │   └── model-config.js    # 供应商/模型的纯函数：迁移、解析当前模型、增删
│   ├── content/               # 内容脚本：住在网页里
│   │   ├── content.js         #   划词气泡 / 整页收集 / 双语渲染 / 还原
│   │   └── content.css        #   译文样式
│   ├── popup/                 # 工具栏弹窗（type="module"）
│   └── options/               # 设置页（type="module"）
└── tools/
    ├── make-icons.ps1         # 重新生成图标
    ├── verify.mjs             # 自检：语法 + manifest 引用 + 纯函数用例
    ├── verify-image.mjs       # 自检：视觉结果解析 / 坐标 clamp / 消息结构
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

### 图片翻译链路

```text
content.js  收集可见 <img>（按 minSide 过滤、同地址去重、限量）
     │  只发 URL，不发像素
     ▼
service-worker.js  ── 2 并发 ──▶ vision.js
                                   ├─ fetch 图片（扩展权限，绕开页面 CORS）
                                   ├─ createImageBitmap + OffscreenCanvas 缩到长边 1280
                                   ├─ 转 base64 JPEG，问模型「哪里有什么字」
                                   └─ 解析 {"texts":[{text,translation,box}]}
     ▲
     │  { type:'image', index, items, image }
content.js  按 box（归一化坐标）把译文绝对定位盖在原字上
```

- `box` 是相对图片宽高的 0~1 坐标，由模型给出，扩展只做 clamp（越界裁回、宽高为 0 丢弃）。
- 还原整页时会一起清掉译文底板；切换模型不影响已经画上去的图层。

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
| 当前模型 | 翻译请求走哪一套「供应商 + 模型」，弹窗顶部的下拉改的就是它 |
| 每批最大字符数 | 单次请求合并多少字符，默认 1200；小模型可调低 |
| 并发请求数 | 同时发几个批次，默认 3；接口限流就调低 |
| 整页显示方式 | 双语对照 / 直接替换 |
| 术语表 | 每行 `原文=译文`，会拼进 system prompt 强制统一 |
| 追加提示词 | 例如「译文口语化，保留 Markdown」 |
| 译文缓存 | 关闭后每次都重新请求；缓存条数上限默认 2000 |
| 翻译图片文字 | 整页翻译时顺带识别 `<img>` 里的文字，需要当前模型勾选「视觉」 |
| 每页最多图片数 | 默认 12，太多会明显变慢、也更容易被限流 |
| 图片最小边长 | 默认 80px，太小的图标不送模型 |
| 译文底板不透明度 | 默认 0.92，盖住原字又不至于完全看不见底图 |
| 禁用站点 | 一行一条，这些网站完全不运行（连气泡都不建） |
| 自动翻译站点 | 一行一条，进入这些网站即自动翻译整页 |
| 总是翻译的语言 | 页面语言命中就自动翻译，如 `en`、`ja` |
| 永不翻译的语言 | 页面语言命中就不自动翻译，优先级高于「总是翻译」 |

## 使用规则

规则在内容脚本注入早期就问一次后台，判定顺序是「先命中先算」：

1. **禁用站点**：完全不运行，连 UI 都不建；
2. **永不翻译的语言**：页面语言命中，同样不运行；
3. **自动翻译站点**：进入即自动整页翻译；
4. **总是翻译的语言**：页面语言命中就自动整页翻译。

| 写法 | 含义 |
| --- | --- |
| `example.com` | 整个站点，含子域（`news.example.com` 也算） |
| `*.example.com` | 只匹配子域，不含 `example.com` 本身 |
| `example.com/docs/*` | 主机 + 路径通配 |
| `127.0.0.1:8092` | 本地地址，端口忽略 |

语言写 `en`、`ja`、`zh-CN`，也认「英语 / 日语 / 中文」。页面语言取 `<html lang>`，没写就当未知——未知语言不会命中语言规则，只能靠站点规则。

关于页在设置页底部「关于 Saya 翻译」，里面有版本号、仓库、隐私政策和快捷键表。

## 多语言

界面语言不单独做开关，直接用 Chrome 的 `chrome.i18n`：**跟随浏览器 UI 语言**（`chrome.i18n.getUILanguage()`），扩展自己在 `_locales/` 里带 `zh_CN`（默认）和 `en` 两套文案，没有匹配的语言自动回落英文。

- 文案表：`_locales/<lang>/messages.json`，键名统一，两种语言必须一一对应（`tools/verify.mjs` 的第 5 组检查会核对键集合、`$TOKEN$` 占位符声明、以及代码里引用的 key 是否都存在）。
- 静态 HTML 用 `data-i18n` / `data-i18n-title` / `data-i18n-placeholder` / `data-i18n-aria` 标记，加载时 `localizeDom()` 就地替换；动态文案统一走 `t('key', [subs])`。
- 新增一种语言：复制 `_locales/en/messages.json` 到 `_locales/<新语言>/`，键不改、只翻文案即可，manifest 不用动。
- 首次安装时目标语言按浏览器语言挑（中文 → 简体中文、`zh-TW/zh-HK` → 繁體中文、其它 → 对应语言名），之后以设置页里的选择为准，不会再被覆盖。

## 开发

纯原生 ES Module，改完文件在 `chrome://extensions` 点扩展卡片上的刷新按钮即可，**不需要构建步骤**。

```powershell
# 自检：语法 + manifest 引用 + 纯函数用例（零依赖，Node 18+）
node tools\verify.mjs

# 图片链路自检：视觉结果解析 / 坐标 clamp / 消息结构
node tools\verify-image.mjs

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

## 发布（GitHub Actions）

推送 `v` 开头的 tag 就会自动编译并发布 Release：

```bash
git tag v0.2.0
git push origin v0.2.0
```

也可以在 Actions → **Release** → Run workflow 手动填 tag（不存在会自动建）。

流水线做五件事：

1. 校验 tag 与 `manifest.json` 的 `version` 一致，不一致直接失败，防止发错包；
2. 跑 `tools/verify.mjs` 与 `tools/verify-image.mjs`，自检不过不发布；
3. 打出 `saya-translator.zip`（商店可直接上传，根目录就是 `manifest.json`）；
4. 用仓库密钥 `CRX_PRIVATE_KEY` 签出 `saya-translator.crx`（没配就跳过，只发 zip）；
5. 生成 `SHA256SUMS.txt`，一并挂到 Release，自动附上提交记录。

crx 签名密钥在本地 `.keys/crx-key.pem`（已被 gitignore），上传方式：

```powershell
[Convert]::ToBase64String([IO.File]::ReadAllBytes('.keys\crx-key.pem')) | gh secret set CRX_PRIVATE_KEY --repo jianonline/saya-translator
```

> **别丢这份 pem**：签名密钥决定扩展 ID，换了密钥 ID 就变，已安装的用户得重新加载。
> Chrome 对「拖 crx 安装」有来源限制，普通用户建议走 zip 解压加载。

## 上架 Chrome Web Store

商店页要用的材料都在 `store/`：

- `listing-zh.md` / `listing-en.md`：名称、简短说明（≤132 字符）、详细说明，含「它做什么 / 为什么值得装 / 三步开始」；
- `icon-128.png`：商店图标；`promo-440x280.png`：小型宣传图块；
- `privacy-policy.md`：隐私政策正文；`site/privacy.html`：可直接托管的 HTML 版；
- `permissions-justification.md`：权限与数据用途说明，审核发信时直接引用；
- `checklist.md`：从注册开发者控制台到提交审核的完整步骤；
- `site/`：落地页 + 隐私政策页，丢到 GitHub Pages 即可得到商店要求的公网 URL。

重新生成图标与宣传图：`powershell -File tools\make-store-assets.ps1`

## 已知限制

- 只翻译**静态文本节点**；动态加载的内容需要等页面渲染完再点一次「翻译本页」（后续可加 MutationObserver）。
- 不做语言检测的跳过逻辑：整页里已经是目标语言的段落也会被送出去，靠缓存和 prompt 尽量减少浪费。
- 单段超过 `chunkSize` 的文本会独占一次请求，超长文章建议分段。
- 译文以 `span` 插入 DOM，复杂布局（如 `display: flex` 的文本容器）可能出现换行错位，可切换到「直接替换」模式。
- Service Worker 可能被浏览器回收，缓存写入做了防抖，极端情况下最近几百毫秒的缓存会丢失（不影响翻译结果）。
- 图片翻译：只处理 `<img>`（含 `srcset`），不含 CSS 背景图和 canvas；下载图片走扩展权限但**不带网站的 cookie**，需要登录才能看的图会 403 跳过；坐标由模型给，密集小字可能对不齐，只能盖一个近似框。
- 图片里的文字是「覆盖」而不是「抹掉原字」，原图是被底板挡住的，放大仍然能看到。

## Roadmap

- [x] 多模型配置切换（一档日常、一档高质量）
- [x] 图片文字翻译
- [ ] MutationObserver 自动翻译动态内容
- [ ] 输入框 / 评论框内 `Alt+Enter` 翻译
- [ ] 悬浮原文对照（鼠标悬停显示原文）
- [ ] 按模型能力自动选择：普通文本用便宜的、超长段落用贵的
- [ ] PDF / 字幕（YouTube）翻译
- [ ] i18n：英文界面

## 安全说明

- API Key 保存在 `chrome.storage.local`，同浏览器内其他扩展读不到，但本机拥有管理员权限的程序可以读取。若要发布给他人使用，建议改成自建后端代理，前端不落 key。
- `host_permissions` 为 `<all_urls>`，因为接口地址由用户自定义，无法预先声明。若只用自己的固定接口，可以改成具体域名以减小权限面。
- 扩展不收集任何数据，不含分析脚本和远程代码。

## License

[MIT](LICENSE)
