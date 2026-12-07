# Saya 翻译 · AI Translator

[English](README.md) | **简体中文**

> 一个开箱即用的 Chrome MV3 扩展：**划词翻译 + 整页双语对照 + 图片文字翻译**，后端接入任意 **OpenAI 兼容**的大模型接口，支持**多供应商多模型随时切换**。
> 无构建、无依赖、无遥测、无中转服务器，克隆下来就能加载运行。

---

## 特性

- **划词即译**：选中文字后出现「译」气泡，点击就地弹出可拖拽面板，译文逐字流式出现；支持面板内临时切换目标语言与一键「重译」（绕过缓存重新请求）。
- **输入框 / 评论框 `Alt+Enter` 翻译**：在任意 `<input>`、`<textarea>` 或 `contenteditable` 富文本评论框（GitHub、X、Reddit、Gmail 等）内按 `Alt+Enter`，原位翻译选中部分或全部内容（独立目标语言默认 `English`，支持 `Ctrl/⌘+Z` 撤销）。
- **块级整页翻译与动态续翻**：以段落/块级元素（`<p>`、`<li>`、标题、表格单元格等）为单位整句翻译，保留句内 `<a>`/`<strong>`/`<code>` 上下文，支持穿透开放 Shadow DOM（Web Components）；双语模式以左侧细竖线独立块追加（兼容 React/Vue 等 SPA，自动处理横向 Flex 换行，单链接挂入 `<a>` 内部，SPA 复用节点正文变更时自动刷新陈旧译文），替换模式对含链接及图片/按钮/表单元素的块采用原位 `TextNode` 替换，纯文本块用 `DocumentFragment` 无损还原；内置中/日/韩目标语言启发式跳过，避免双语站重复翻译。
- **批量合并请求与并发去重**：整页文本按字符预算切批、多批并发，非流式单段请求支持引用计数并发去重（取消时立即止损）；长连接统一内置 20s MV3 保活心跳，慢模型不断连。
- **失败自动降级与保底缓存**：某批解析失败或覆盖不足时仅对未译段落重试/逐段补齐，已付费译出的段落即使中途取消也会保底落入缓存；自动剥离外层 Markdown 代码围栏，避免末段残留 ```` ``` ````。
- **16 分片本地译文缓存**：按哈希拆分为 16 个分片桶（4MB + 2000 条真 LRU），仅落盘脏桶大幅降低磁盘写入；换模型、换接口、换源/目标语言、改术语表或追加提示词后自动失效，调整超时/流式/路由阈值不击穿缓存。
- **任意兼容接口**：DeepSeek、OpenAI、Azure OpenAI（保留 `?api-version=` 等查询参数）、硅基流动、OpenRouter、本地 llama.cpp / Ollama / LM Studio 都行，支持 `.local` 局域网 mDNS 地址免填密钥。
- **推理模型兼容**：对 `o1`/`o3`/`o4`/`gpt-5`/`deepseek-reasoner`/`deepseek-r1`/`qwq`（含厂商前缀与 Ollama 冒号标签如 `deepseek-r1:7b`）自动省略 `temperature`，思考阶段（`reasoning_content` / `reasoning`）保持连接续期并提示「模型思考中…」，并自动流式过滤 `<think>` 及裸闭合 `</think>` 思考块。
- **多供应商 / 多模型**：供应商（地址 + 密钥）和模型分开管理，可以配好几套（日常用便宜的、长文用贵的），弹窗里下拉即切。
- **按段落长度自动路由模型**：可为短段落（`≤ N`）指定轻量快模型、长段落（`≥ N`）指定高质量模型，中间区间使用当前默认模型；支持 CJK 加权字符数或纯字符数度量、整页按目标模型分桶切批，路由模型异常时自动回退当前默认模型。
- **模型名自动获取**：填好地址和密钥后点「获取列表」，直接拉 `/models` 里的模型名挑；接口不给列表时照样手填。
- **站点 / 语言规则**：可配置禁用站点（完全不运行，修改规则后已打开标签页即时生效）、自动翻译站点、总是翻译的语言，以及永不自动翻译的语言（压过自动翻译规则，但不妨碍手动划词/翻页）；路径规则兼容带尾部 `/` 与查询参数的 URL。
- **YouTube 视频双语字幕翻译**：同时支持 `youtube.com` 主站与第三方网页嵌入式 iframe 播放器，自动监听原生字幕轨道（`.ytp-caption-segment`）并提供防重叠避让、响应式字号、广告/Shorts 隔离与 500 条会话级 LRU 缓存；播放器控制栏内置一键开关（左键开关，右键或 `Alt+点击` 切换**双语对照 / 仅看译文**）。
- **PDF 双语翻译与阅读器**：内置零依赖纯 JS PDF 文本提取引擎（原生支持 `FlateDecode`、`/ObjStm`、`/ToUnicode` 中日韩 CMap、Form XObject 与双栏学术论文阅读顺序重排，100% 本地解析），支持拖拽打开本地 `.pdf` 或在线 PDF 链接，提供跨页重复页眉/页脚自动跳过、打开或切语言/模型秒恢复缓存、双语/左右对照/仅看译文、搜索 `Enter`/`Shift+Enter` 逐条跳转、打印/存 PDF 与**导出双语 Markdown**。
- **图片文字翻译**（可选）：整页翻译时可顺带识别 `<img>`（含同源 `blob:` 图片与 `octet-stream` 图床）里的文字，同 URL 多图复用结果；按 `object-fit` 实际绘制框与祖先滚动容器精准裁剪覆盖，自适应字号防截断，兼容 `bbox_2d` 两点式与 `0~1000` 坐标系。
- **代码块保护与 UI 隔离**：气泡、面板、提示都在 Shadow DOM 里，Popup / 设置页 / 关于页全面适配深色模式；整页与动态续翻自动跳过 `<pre>`、`<code>`、`contenteditable`、`<svg>`、`<math>`、`[translate="no"]`、`.notranslate`。
- **旧标签页自动补注入**：安装后无需刷新已打开的网页，通过弹窗、右键菜单或快捷键触发时自动用 `chrome.scripting` 补注入。
- **界面多语言**：跟随浏览器 UI 语言（内置 `zh_CN` 与 `en`，其它语言回落英文），首次安装时目标语言也按浏览器语言自动挑选。
- **配置备份与多设备同步**：支持 JSON 文件导出/导入、Chrome 账号 5 分片同步（`chrome.storage.sync`，含独立术语表分片）以及 WebDAV 同步（坚果云、Nextcloud、群晖、Unraid 等，支持只读「测试连接」），可勾选是否包含 API Key（默认不含密钥；导入或拉取不含密钥的配置时自动保留本机已有 API Key）。
- **隐私**：API Key 默认只存在 `chrome.storage.local`，导出与同步均默认剥离密钥；请求从浏览器直连你填的地址，没有中转服务器。

## 快速开始

不需要 Node、不需要 npm、不需要打包。

1. 打开 Chrome，地址栏输入 `chrome://extensions`
2. 右上角打开 **开发者模式**
3. 点 **加载已解压的扩展程序**，选择本仓库根目录（含 `manifest.json` 的那一层）
4. 点扩展图标 → 右上角 ⚙ → **供应商**里填地址 + 密钥 → **模型**里填模型名、勾选「设为当前」（模型支持看图就把「视觉」也勾上）→ **测试连接**
5. 回到任意网页，选中文字，点「译」

弹窗顶部有模型下拉，随时切换；切换后下一次翻译立刻生效。

### 快捷键

可在 `chrome://extensions/shortcuts` 自定义：

| 快捷键 | 作用 |
| --- | --- |
| `Alt + T` | 翻译当前选中文本 |
| `Alt + Shift + T` | 翻译 / 还原整页 |
| `Alt + Shift + I` | 翻译本页图片里的文字 |
| `Alt + Enter` | 原位翻译当前输入框 / 评论框内容 |
| `Esc` | 关闭气泡与面板，并中止进行中的划词或输入框请求 |

右键菜单同样提供「翻译选中」「翻译整页」「翻译本页图片」「还原整页」。

## 接口配置示例

> 首次安装默认只内置 **DeepSeek** 一个供应商（API Key 留空，需自己填入）。下表其余服务是可选示例，在设置页「供应商」里手动添加。

| 服务 | Base URL | 模型名示例 |
| --- | --- | --- |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| 硅基流动 | `https://api.siliconflow.cn/v1` | `Qwen/Qwen2.5-7B-Instruct` |
| 本地 llama.cpp | `http://127.0.0.1:8092/v1` | 启动时 `-a` 指定的别名，或模型文件名 |
| Ollama | `http://127.0.0.1:11434/v1` | `qwen2.5:7b`、`deepseek-r1:7b` |
| LM Studio | `http://127.0.0.1:1234/v1` | 加载的模型标识 |

> 本地与局域网地址（`localhost` / `127.0.0.1` / `192.168.x.x` / `10.x.x.x` / `172.16-31.x.x` / `*.local`）允许不填 API Key。
> Base URL 填到 `/v1`、填完整 `/chat/completions` 或带查询参数（如 `?api-version=...`）都能识别。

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
- 删除供应商会连带删除它下面的模型，并自动把「当前模型」挪到还能用的那个上。

### 按段落长度自动路由模型

可选的两段/三段式路由：短段落走便宜模型、长段落走能力更强的模型，中间段落走当前选中模型。
在设置页「按段落长度自动路由」里开启。

```json
{
  "modelRouting": {
    "enabled": true,
    "metric": "weighted_chars",
    "shortMaxLength": 120,
    "longMinLength": 600,
    "shortModelId": "m_cheap",
    "longModelId": "m_strong"
  }
}
```

- `metric`：`weighted_chars`（CJK 字符按 2 计）或 `chars`。
- `shortModelId` / `longModelId` 留空 = 跟随当前模型。
- 配置会在每次加载时重新校验，已删除的模型引用会自动清掉。
- 缓存键按实际命中的 `model` + `apiBaseUrl` 计算：路由切到不同模型会自然区分缓存，仅微调长度阈值不会导致已有缓存大面积失效。

## 目录结构

```text
saya-translator/
├── manifest.json              # MV3 清单（文案全部走 _locales）
├── icons/                     # 16/32/48/128 图标（tools/make-icons.ps1 生成）
├── _locales/                  # 界面文案：zh_CN（默认）/ en，键集合必须一致
├── docs/                      # GitHub Pages 落地页与隐私政策
├── store/                     # Chrome Web Store 上架文案、素材与审核理由
├── src/
│   ├── background/            # Service Worker：唯一的大脑
│   │   ├── service-worker.js  #   消息路由、右键菜单、快捷键、脚本补注入、20s 保活
│   │   ├── translator.js      #   按长度路由分桶、切批、并发、去重、缓存、降级
│   │   ├── llm.js             #   OpenAI 兼容客户端（SSE 流式、思考过滤、推理模型兼容）
│   │   ├── vision.js          #   图片翻译：下载 → 缩放 → 视觉模型 → 解析坐标
│   │   ├── prompt.js          #   提示词模板（改风格只动这里）
│   │   ├── cache.js           #   16 分片 storage 缓存（脏桶落盘 + 真 LRU 裁剪）
│   │   └── settings.js        #   设置读写（默认值见 src/shared）
│   ├── shared/
│   │   ├── defaults.js        # 唯一的默认设置来源（background / popup / options 共用）
│   │   ├── i18n.js            # t() / localizeDom() / 浏览器语言 → 目标语言
│   │   ├── rules.js           # 站点与语言规则（禁用 / 自动 / 总是 / 永不）
│   │   ├── routing.js         # 按段落长度路由模型的纯函数（长度度量与分档）
│   │   ├── sync.js            # JSON 导入/导出、Chrome Sync 5 分片与 WebDAV 工具
│   │   └── model-config.js    # 供应商/模型的纯函数：迁移、解析当前模型、增删
│   ├── content/               # 内容脚本：住在网页里
│   │   ├── content-core.js    #   常量、共享状态、设置加载、长连接
│   │   ├── content-ui.js      #   划词气泡 / 可拖拽面板（Shadow DOM）、划词与输入框翻译
│   │   ├── content-images.js  #   图片翻译、blob 转码、自适应字号与裁剪底板
│   │   ├── content-page.js    #   块级整页翻译、Shadow DOM 穿透、动态续翻、还原
│   │   └── content.css        #   译文与图片底板样式
│   ├── popup/                 # 工具栏弹窗（type="module"）
│   └── options/               # 设置页与关于页（type="module"）
└── tools/
    ├── make-icons.ps1         # 重新生成图标
    ├── make-store-assets.ps1  # 重新生成商店图标与宣传图
    ├── verify.mjs             # 自检：语法 + 沙箱加载 + manifest 引用 + 纯函数 + i18n
    ├── verify-unit.mjs        # 纯函数单元测试（路由 / 切批 / 缓存分片 / 规则 / 同步）
    ├── verify-image.mjs       # 自检：视觉结果解析 / 坐标 clamp / 图片加载校验
    └── pack.ps1               # 打包成可上传商店的 zip
```

## 数据流

```text
选中文字 / 点击「翻译本页」
        │
        ▼
 content-*.js  ──长连接 port──▶  service-worker.js
        ▲                          │
        │ delta / progress / chunk ├─ translator.js  切批 · 并发 · 缓存
        └──────────────────────────┤                  │
                                   └─ llm.js  ──fetch──▶ 你的大模型接口
```

- 内容脚本与后台用 `chrome.runtime.connect` 长连接通信，后台可以持续推 `delta`（流式）、`progress`（推理思考阶段）和 `chunk`（分批结果）。
- 页面关闭、刷新、关面板或按 `Esc` 时，后台自动 `AbortController.abort()`，立即停止扣费。

### 图片翻译链路

```text
content-images.js  收集可见 <img>（按 minSide 过滤、同地址去重、限量）
     │  只发 URL，不发像素
     ▼
service-worker.js  ── 2 并发 ──▶ vision.js
                                   ├─ fetch 图片（默认不带 cookie，401/403 自动带凭据重试）
                                   ├─ createImageBitmap + OffscreenCanvas 缩到长边 1280
                                   ├─ 转 base64 JPEG，问模型「哪里有什么字」
                                   └─ 解析 {"texts":[{text,translation,box}]}
     ▲
     │  { type:'image', index, items, image }
content-images.js  按 box（归一化坐标）覆盖译文，并随滚动/缩放动态重算位置
```

- `box` 是相对图片宽高的 `0~1` 坐标，由模型给出，扩展做 clamp（越界裁回、宽高为 0 丢弃）。
- SVG 矢量图会自动跳过；还原整页时会一并清除译文底板与滚动/缩放监听。

### 批量翻译协议

整页模式下，后台用抗冲突的 `<<<序号>>>` 标记合并多段文本：

```text
<<<1>>> First paragraph.
<<<2>>> Second paragraph.
```

解析器优先按 `<<<n>>>` 拆分（若模型未遵守则兼容 `[n]` 回落），避免正文中 `[1]` 学术脚注被误切；解析不全的段落会自动逐段重试。

## 设置项说明

| 设置 | 说明 |
| --- | --- |
| 当前模型 | 翻译请求走哪一套「供应商 + 模型」，弹窗顶部的下拉改的就是它 |
| 划词流式输出 | 默认开启，边生成边显示；关闭后等整段生成完毕一次显示 |
| 按段落长度自动路由 | 可选开启，按短（`≤ N`）/ 中 / 长（`≥ N`）区间自动切换模型，支持 CJK 加权字符数与失败自动回退当前模型 |
| 每批最大字符数 | 单次请求合并多少字符，默认 1200；小模型可调低 |
| 并发请求数 | 同时发几个批次，默认 3；接口限流就调低 |
| 整页显示方式 | 双语对照 / 直接替换 |
| 动态内容自动续翻 | 整页翻译后自动翻译滚动加载、评论区、`<details>` / Tab 新露出的内容（默认开启） |
| 输入框 `Alt+Enter` 翻译 | 在输入框 / 评论框内按 `Alt+Enter` 原位翻译（默认开启） |
| 输入框翻译目标语言 | 输入框翻译的独立目标语言（默认 `English`，也可选择「跟随目标语言」） |
| 术语表 | 每行 `原文=译文`，会拼进 system prompt 强制统一 |
| 追加提示词 | 例如「译文口语化，保留 Markdown」 |
| 译文缓存 | 16 分片桶本地缓存（上限 2000 条 / 4MB 真 LRU），关闭后每次都重新请求 |
| 翻译图片文字 | 整页翻译时顺带识别 `<img>` 里的文字，可单独指定视觉模型或跟随当前模型 |
| 每页最多图片数 | 默认 12，太多会明显变慢、也更容易被限流 |
| 图片最小边长 | 默认 80px，太小的图标不送模型 |
| 译文底板不透明度 | 默认 0.92（可调 0.3–1.0），盖住原字又不至于完全看不见底图 |
| 禁用站点 | 一行一条，这些网站完全不运行（连气泡都不建，修改后即时生效） |
| 自动翻译站点 | 一行一条，进入这些网站即自动翻译整页 |
| 总是翻译的语言 | 页面语言命中就自动翻译，如 `en`、`ja` |
| 永不翻译的语言 | 页面语言命中就不自动翻译（压过自动翻译规则），但仍可手动划词/翻页 |

## 使用规则

规则在内容脚本注入早期向后台查询一次，判定顺序是「先命中先算」：

1. **禁用站点**：完全不运行，连 UI 都不建；
2. **永不翻译的语言**：不自动翻译（压过自动站点与总是翻译），但手动操作不受影响；
3. **自动翻译站点**：进入即自动整页翻译；
4. **总是翻译的语言**：页面语言命中就自动整页翻译。

| 写法 | 含义 |
| --- | --- |
| `example.com` | 整个站点，含子域（`news.example.com` 也算） |
| `*.example.com` | 只匹配子域，不含 `example.com` 本身 |
| `example.com/docs/*` | 主机 + 路径通配（无通配路径也兼容尾部 `/` 与查询参数） |
| `127.0.0.1:8092` | 本地地址，端口忽略 |

语言写 `en`、`ja`、`zh-CN`，也认「英语 / 日语 / 中文」。页面语言取 `<html lang>`，没写就当未知——未知语言不会命中语言规则，只能靠站点规则。

## 多语言

界面语言直接用 Chrome 的 `chrome.i18n`：**跟随浏览器 UI 语言**（`chrome.i18n.getUILanguage()`），内置 `zh_CN`（默认）和 `en` 两套文案，没有匹配的语言自动回落英文。

- 文案表：`_locales/<lang>/messages.json`，键名必须与两种语言一一对应（`tools/verify.mjs` 会校验键集合、`$TOKEN$` 占位符声明以及代码引用）。
- 新增一种语言：复制 `_locales/en/messages.json` 到 `_locales/<新语言>/`，键不改、只翻文案即可，manifest 不用动。

## 开发

纯原生 ES Module，改完文件在 `chrome://extensions` 点刷新即可，**不需要构建步骤**。

```bash
# 自检：语法 + 沙箱加载 + manifest 引用 + 纯函数 + 多语言用例（零依赖，Node 18+）
node tools/verify.mjs

# 纯函数单元测试（路由 / 切批 / 解析 / 分片缓存 / 规则 / 同步）
node tools/verify-unit.mjs

# 图片链路自检：视觉结果解析 / 坐标 clamp / 图片加载校验
node tools/verify-image.mjs
```

Windows PowerShell 脚本：

```powershell
# 重新生成图标
powershell -ExecutionPolicy Bypass -File tools\make-icons.ps1

# 打包成 dist/saya-translator.zip
powershell -ExecutionPolicy Bypass -File tools\pack.ps1
```

## 发布（GitHub Actions）

推送 `v` 开头的 tag 会自动触发 [`.github/workflows/release.yml`](.github/workflows/release.yml) 编译并发布 Release：

```bash
git tag v1.0.0
git push origin v1.0.0
```

流水线会自动校验 tag 与 `manifest.json` 版本一致、运行全部自检、打包 `saya-translator.zip`（如配置了 `CRX_PRIVATE_KEY` 也会签出 `crx`）、生成 `SHA256SUMS.txt` 并发布 Release。

## 上架 Chrome Web Store

商店页材料位于 `store/` 与 `docs/`：

- `store/listing-zh.md` / `store/listing-en.md`：中英文商店详情文案
- `store/icon-128.png` / `store/promo-440x280.png` / `store/screenshots/`：图标、宣传图与截图
- `store/privacy-policy.md` & `docs/privacy.html`：隐私政策（可通过 GitHub Pages 托管）
- `store/permissions-justification.md`：权限与数据用途审核说明
- `store/checklist.md`：上架检查清单

## 已知限制

- 单段超过 `chunkSize` 的文本会独占一次请求，超长文章建议分段。
- 双语模式下在极少数紧凑 flex/grid 容器里追加译文块可能影响排版，可切换到「直接替换」模式。
- 图片翻译只处理 `<img>`（含 `srcset`），不含 CSS 背景图和 `<canvas>`，且以不透明底板覆盖原文而非图像重绘。

## Roadmap

- [x] 多供应商 / 多模型配置切换
- [x] 图片文字翻译
- [x] i18n：中英文界面
- [x] MutationObserver + IntersectionObserver 自动翻译动态加载内容
- [x] 输入框 / 评论框内 `Alt+Enter` 翻译
- [x] 悬浮原文对照（直接替换模式下鼠标悬停显示原文）
- [x] 按段落长度自动路由模型（短段落用轻量快模型、长段落用高质量模型）
- [x] 零依赖本地 PDF 双语翻译与 Markdown 导出
- [x] 视频字幕（YouTube）双语翻译

## 安全与隐私

- API Key 仅保存在 `chrome.storage.local`，请求直连你配置的接口地址。
- `host_permissions` 为 `<all_urls>`，因为目标网页与用户自定义接口地址均无法预先限定。
- 不收集任何用户数据，不含分析脚本和远程代码。详见 [`docs/privacy.html`](docs/privacy.html) / [`store/privacy-policy.md`](store/privacy-policy.md)。

## License

[MIT](LICENSE)
