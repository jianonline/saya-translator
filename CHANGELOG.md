# Changelog · 更新日志

中英文双语。每一条都对应一次发布的完整内容。

## v1.0.36 · 2026-12-13

### 中文（Chinese）

- **后台流式多段思考块与图片错误边界修复**（`src/background/llm.js`、`src/background/service-worker.js`）：
  - `readSseStream` 在闭合 `</think>` 后回退至 `start` 状态循环处理，兼容推理模型流式输出多段连续前置 `<think>...</think>` 思考块。
  - `translate-images` 仅在捕获 `LlmError`（401/403/404）时中止本页其余图片请求，避免非 LLM 异常误伤剩余图片。
- **内容脚本气泡收起、DOM 异常标记与自动翻译延迟竞态修复**（`src/content/content-core.js`、`src/content/content-page.js`）：
  - `applySharedSettings` 在关闭 `autoBubble` 时立即调用 `S.hideBubble?.()`，避免已显示的划词气泡滞留页面。
  - `applyResults` 将 `__sayaApplied = true` 移至 DOM 写入成功之后，防止 SPA 节点变更抛错后节点被永久标记已译却无译文。
  - `boot()` 的 800ms 自动翻译延迟回调增加 `!state.blocked && state.autoTranslate` 复检，避免延迟窗口内禁用站点后误弹禁用提示。
- **YouTube 字幕按钮隐藏、取消竞态与 SPA 重挂载修复**（`src/content/content.css`、`src/content/content-subtitles.js`）：
  - 新增 `.saya-yt-btn[hidden] { display: none !important; }`，修复禁用 YouTube 站点时播放器「译」按钮无法隐藏的问题。
  - `translateCue` 改为严格校验 `activeReqId !== myReqId`，防止已取消的旧字幕请求并发返回后闪烁渲染；`yt-navigate-finish` 挂载失败时自动重启 `mountObserver`（跳过 Shorts 路由）。
- **PDF 提取器间接引用解析补全**（`src/shared/pdf-extract.js`）：
  - 支持解析间接引用形式的 `/Filter`、`/DecodeParms`、`/Encoding /Differences` 与 Form XObject `/Matrix` 数组对象。
- **PDF 阅读器隐藏状态与左右对照筛选样式修复**（`src/pdf/pdf.css`）：
  - 将 `.doc[hidden]`、`.para-row[hidden]`、`.page-card[hidden]` 统一提升为 `display: none !important;`，修复空态 `.doc { display: flex }` 与左右对照模式 `.doc.mode-side .para-row { display: grid }` 覆盖 `[hidden]` 导致筛选/搜索无法隐藏不匹配段落的问题。

### English

- **Streaming multi-`<think>` stripping & image fatal-error guard** (`src/background/llm.js`, `src/background/service-worker.js`):
  - Updated `readSseStream` to loop back to `'start'` after closing `</think>`, stripping multiple consecutive leading `<think>...</think>` blocks in streaming mode.
  - Restricted the `401/403/404` fatal abort in `translate-images` to `LlmError` instances so non-LLM errors do not abort remaining images.
- **Auto-bubble hide, DOM mutation guard & boot auto-translate race fixes** (`src/content/content-core.js`, `src/content/content-page.js`):
  - Called `S.hideBubble?.()` in `applySharedSettings` when `autoBubble` is disabled.
  - Moved `__sayaApplied = true` after successful DOM mutations in `applyResults` so SPA mutation errors never leave nodes permanently marked as translated without content.
  - Re-checked `!state.blocked && state.autoTranslate` inside the 800ms `boot()` auto-translate timer.
- **YouTube subtitle button hide, cancel race & SPA remount fixes** (`src/content/content.css`, `src/content/content-subtitles.js`):
  - Added `.saya-yt-btn[hidden] { display: none !important; }` so the player toggle button hides properly when YouTube is blocked.
  - Tightened `translateCue` staleness check to `activeReqId !== myReqId` and extracted `startMountObserver()` to re-attach on slow `yt-navigate-finish` player mounts (skipping Shorts).
- **PDF extractor indirect reference resolution** (`src/shared/pdf-extract.js`):
  - Resolved indirect object references for `/Filter`, `/DecodeParms`, `/Encoding /Differences`, and Form XObject `/Matrix` arrays.
- **PDF Reader `[hidden]` override fix in side-by-side mode** (`src/pdf/pdf.css`):
  - Added `.doc[hidden]` and upgraded `.doc[hidden], .para-row[hidden], .page-card[hidden]` to `display: none !important;` so `display: flex` and `.doc.mode-side .para-row { display: grid }` no longer override `[hidden]` during search/filtering.

## v1.0.35 · 2026-12-13

### 中文（Chinese）

- **规则与同步工具边界修复**（`src/shared/rules.js`、`src/shared/sync.js`）：
  - `normalizePattern` 剥离粘贴 URL 末尾的 `#fragment` 锚点，避免带锚点的网址规则无法匹配页面。
  - `parseImportedSettings` 拒绝数组形式的 `settings` 载荷；`buildWebdavFileUrl` 按路径段编码文件名特殊字符。
- **缓存冷加载损坏条目过滤**（`src/background/cache.js`）：
  - `load()` 在读取旧版单键与 16 分片桶时跳过空值或非字符串译文条目，保证 `size()` 与 `stats()` 准确。
- **图片采集与划词气泡竞态修复**（`src/content/content-images.js`、`src/content/content-ui.js`）：
  - `collectImages` 跳过尚未加载完成或损坏的图片，避免将懒加载占位图或破图发送给视觉模型。
  - `onMouseUp` 在延迟回调内重新校验站点禁用状态与自动气泡开关。
- **PDF 阅读器加载竞态、按页翻译与出错进度条修复**（`src/pdf/pdf.js`）：
  - 引入递增 `docLoadSeq` 序号校验，防止慢速远程 PDF 晚到覆写新打开的文档。
  - 按页翻译按钮改用 `allDone` 逻辑，仅翻译未译段落而不再整页绕过缓存重译；批量出错时同步复位隐藏进度条。
- **设置页 URL 校验与 Popup 屏蔽态文案修复**（`src/options/options.js`、`src/popup/popup.js`）：
  - 供应商保存增加 `new URL(apiBaseUrl)` 合法性校验；屏蔽已翻译站点后同步将 Popup 主按钮文案复位为「翻译当前页面」。

### English

- **Site rules & sync edge-case fixes** (`src/shared/rules.js`, `src/shared/sync.js`):
  - Stripped URL `#fragment` hashes in `normalizePattern` so anchored URLs match pages properly.
  - Rejected array `settings` payloads in `parseImportedSettings` and segment-encoded filenames in `buildWebdavFileUrl`.
- **Corrupted cache-entry filtering on cold load** (`src/background/cache.js`):
  - Skipped null or non-string entries in `load()` across legacy and sharded storage buckets.
- **Image collection & selection-bubble race fixes** (`src/content/content-images.js`, `src/content/content-ui.js`):
  - Skipped unloaded or broken images in `collectImages` before sending to the vision API.
  - Re-checked blocked-site and auto-bubble flags inside the `onMouseUp` timeout callback.
- **PDF Reader load race, per-page cache reuse & error progress reset** (`src/pdf/pdf.js`):
  - Added a `docLoadSeq` sequence guard so slow remote PDF downloads cannot overwrite newly opened files.
  - Aligned per-page translation with `translateAll` (`allDone` check) and reset the progress bar on batch errors.
- **Options URL validation & Popup blocked-site label reset** (`src/options/options.js`, `src/popup/popup.js`):
  - Added `new URL()` validation in `saveProvider` and reset the Popup primary button label when `siteBlocked` is true.

## v1.0.34 · 2026-12-13

### 中文（Chinese）

- **共享配置、路由与国际化边界修复**（`src/shared/routing.js`、`src/shared/model-config.js`、`src/shared/i18n.js`）：
  - `measureParagraphLength` 仅剥离合法 HTML 标签（`</?[a-zA-Z][^>]*>`），不再把数学或代码比较表达式（如 `a < b && c > d`）误判为标签剥离。
  - `migrateSettings` 过滤掉 `providerId` 缺失的孤立模型并钳制 `imageOverlayOpacity` 至 `[0.3, 1]`，防止异常导入数据残留失效项或越界不透明度。
  - `localizeDom` 统一对 `data-i18n-title`、`data-i18n-placeholder` 与 `data-i18n-aria` 校验 `text !== key`，避免未命中翻译时用原始 key 覆写默认文案。
- **视觉坐标几何裁剪与多段思考块剥离**（`src/background/vision.js`、`src/background/translator.js`）：
  - `normalizeBox` 对负起始坐标按真实右/下边界裁剪并丢弃完全位于画布外的框，修复负坐标导致译文底板整体右移或出现幽灵框的问题。
  - `stripThink` 支持剥离多段连续前置 `<think>...</think>` 思考块。
- **PDF 文本提取器深度兼容修复**（`src/shared/pdf-extract.js`、`tools/verify-unit.mjs`）：
  - `tokenizeContentStream` 识别并跳过内联图像二进制段（`BI ... ID <binary> EI`），防止图像字节中的未闭合 `(` 或 `<` 吞掉整页后续文本。
  - `decodeStream` 支持间接引用及数组形式的 `/DecodeParms`（按 `/Filter` 索引一一对应）；`parseToUnicodeCMap` 按完整 Unicode 码点递增 `bfrange`，避免非 BMP 代理对（如数学斜体/扩展汉字）溢出损坏；支持解析内联字体字典。
- **Popup 隐藏行失效与 PDF 打印留白修复**（`src/popup/popup.css`、`src/pdf/pdf.css`）：
  - 修复 `.row { display: flex }` 覆盖 `[hidden]` 导致非 YouTube 站点 Popup 中视频字幕设置行始终无法隐藏的问题，并优化深色模式下状态栏链接对比度。
  - 修复 PDF 阅读器在「仅看译文」与「左右对照」模式下打印/导出 PDF 时译文右侧残留 64px 空白边距的问题。
- **整页状态复位与 YouTube 禁用站点按钮防护**（`src/content/content-page.js`、`src/content/content-subtitles.js`）：
  - 首轮整页翻译失败且页面未落任何译文时自动复位 `state.pageActive = false`。
  - 禁用 YouTube 站点时同步隐藏播放器内「译」字幕开关按钮并拦截点击/右键事件，防止禁用态下误操作改写设置。

### English

- **Shared routing, config migration & i18n fixes** (`src/shared/routing.js`, `src/shared/model-config.js`, `src/shared/i18n.js`):
  - Restricted `measureParagraphLength` tag stripping to valid HTML tags (`</?[a-zA-Z][^>]*>`) so math/code expressions like `a < b && c > d` are not stripped.
  - Filtered orphaned models with missing `providerId` and clamped `imageOverlayOpacity` to `[0.3, 1]` inside `migrateSettings`.
  - Added `text !== key` guards for `data-i18n-title`, `data-i18n-placeholder`, and `data-i18n-aria` in `localizeDom`.
- **Vision box geometry & multi-block `<think>` stripping** (`src/background/vision.js`, `src/background/translator.js`):
  - Fixed `normalizeBox` to clamp right/bottom edges (`x2`/`y2`) on negative origins and discard completely off-screen boxes instead of shifting them on-screen.
  - Updated `stripThink` to strip multiple consecutive leading `<think>...</think>` blocks.
- **PDF extractor parser hardening** (`src/shared/pdf-extract.js`, `tools/verify-unit.mjs`):
  - Handled inline images (`BI ... ID <binary> EI`) in `tokenizeContentStream` so binary bytes containing `(` or `<` never swallow subsequent page text.
  - Added indirect and array `/DecodeParms` resolution in `decodeStream`, code-point-safe `bfrange` incrementing for non-BMP surrogate pairs in `parseToUnicodeCMap`, and inline font dictionary support.
- **Popup hidden-row & PDF print margin CSS fixes** (`src/popup/popup.css`, `src/pdf/pdf.css`):
  - Added `.row[hidden] { display: none; }` so YouTube subtitle rows actually hide on non-YouTube tabs, and improved dark-mode `.status a` contrast.
  - Reset right padding on `.para-dst` in `mode-translation` and `mode-side` under `@media print`.
- **Page active-state reset & YouTube blocked-site button guard** (`src/content/content-page.js`, `src/content/content-subtitles.js`):
  - Reset `state.pageActive = false` when an initial page translation fails with zero applied segments.
  - Hid the YouTube player subtitle toggle button and blocked its click/contextmenu handlers when the site is disabled.

## v1.0.33 · 2026-12-13

### 中文（Chinese）

- **后台管线与缓存健壮性加固**（`src/background/service-worker.js`、`src/background/cache.js`、`src/background/prompt.js`）：
  - `handleWebdavTest` 在目录 `OPTIONS` 探测时保留原始 URL 查询参数（如 `?token=...`），避免带鉴权参数的 WebDAV 探测误报 401/403。
  - `cache.js` 的 `prune()` 与 `get()` 增加损坏条目防护，避免本地存储中异常空值导致淘汰或读取抛异常。
  - `prompt.js` 术语表格式化新增 `->` / `→` 优先级（高于 `:` / `：`），防止 `std::vector -> 动态数组` 或 URL 术语被误拆。
- **整页还原、划词取消与禁用站点边界修复**（`src/content/content-page.js`、`src/content/content-ui.js`）：
  - 直接替换模式还原整页时校验译文节点仍在原位，避免 SPA 已重绘节点后把旧 `originalFragment` 重复追加回去。
  - 修复在禁用站点（Popup 一键禁用后）选中文本仍弹出划词气泡的问题；修复取消划词流式请求时 `AbortError` 清理分支因 `selectionRequestId` 已清零而跳过的问题，以及连续点击复制导致的提示计时器竞态。
- **图片裁剪与 YouTube 字幕生命周期修复**（`src/content/content-images.js`、`src/content/content-core.js`、`src/content/content-subtitles.js`）：
  - `getVisibleClipRect` 改为按 X/Y 轴独立裁剪，避免 `body { overflow-x: hidden }` 误裁纵向图片底板；`collectImages` 同步过滤高度不足阈值的 1px 细分隔线占位图。
  - YouTube 广告播放（`.ad-showing`）期间主动清防抖、中止在途字幕请求并重置 `lastCaption`；切换模型/术语表/追加提示词时自动清空会话字幕缓存并触发重译。
- **PDF 表单矩阵解析与阅读器交互竞态修复**（`src/shared/pdf-extract.js`、`src/pdf/pdf.js`、`tools/verify-unit.mjs`）：
  - `Do` 算子解析 Form XObject 时合并其 `/Matrix` 变换矩阵到当前 CTM，修复嵌套表单文本坐标与字号偏移。
  - PDF 阅读器新增 `cacheLookupSeq` 防止快速切语言/自动翻译与缓存预热竞态覆写；`Esc` 快捷键同时清空状态筛选；`storage.onChanged` 同步自定义目标语言下拉项。
- **设置页与 Popup 交互修复**（`src/options/options.js`、`src/popup/popup.js`）：
  - 统一设置页术语表统计与「整理去重」的分隔符优先级（`=` > `->`/`→` > `:`/`：`），不再破坏含冒号的原文词条。
  - 修复 Popup 按钮连续点击导致 `flash()` 文案永久卡死在临时态、以及设置页 `flashSaved()` 计时器互相覆盖的问题。

### English

- **Background pipeline & cache resilience** (`src/background/service-worker.js`, `src/background/cache.js`, `src/background/prompt.js`):
  - Preserved query parameters (e.g. `?token=...`) on `dirUrl` during WebDAV `OPTIONS` directory probing in `handleWebdavTest`.
  - Guarded `cache.js` `prune()` and `get()` against corrupted/null storage entries.
  - Prioritized `->` / `→` ahead of `:` / `：` in `prompt.js` `formatGlossary` so terms like `std::vector -> ...` or URLs are never split on colons.
- **Page restore, selection abort & blocked-site bubble fixes** (`src/content/content-page.js`, `src/content/content-ui.js`):
  - Checked that the replace-mode translation span is still attached before appending `originalFragment` in `restorePage()`, preventing duplicate content after SPA re-renders.
  - Blocked `onMouseUp` from popping the selection bubble on newly blocked sites; fixed `translateSelection` `AbortError` cleanup being skipped after `abortRequest()` cleared `selectionRequestId`; fixed rapid Copy hint timer races.
- **Image clipping & YouTube subtitle lifecycle fixes** (`src/content/content-images.js`, `src/content/content-core.js`, `src/content/content-subtitles.js`):
  - Separated horizontal and vertical overflow clipping in `getVisibleClipRect` so `body { overflow-x: hidden }` never clips vertical overlays; filtered out thin `naturalHeight < minSide` spacer images.
  - Cancelled pending subtitle debounces/requests and reset `lastCaption` during YouTube ads (`.ad-showing`); invalidated session `cueCache` when active model, glossary, or extra prompt changes.
- **PDF Form XObject `/Matrix` & Reader race fixes** (`src/shared/pdf-extract.js`, `src/pdf/pdf.js`, `tools/verify-unit.mjs`):
  - Composed Form XObject `/Matrix` into CTM on `Do` operators so embedded form text preserves coordinates and font sizes.
  - Added `cacheLookupSeq` in PDF Reader to prevent cache-restore races with rapid language switches or auto-translate; made `Esc` clear status filters as well; synced custom target languages in `storage.onChanged`.
- **Options & Popup UX fixes** (`src/options/options.js`, `src/popup/popup.js`):
  - Unified glossary delimiter precedence (`=` > `->`/`→` > `:`/`：`) in Settings stats and cleanup.
  - Fixed Popup `flash()` permanently sticking to temporary labels on rapid clicks and cleared overlapping `flashSaved()` timers in Settings.

## v1.0.32 · 2026-12-13

### 中文（Chinese）

- **修复图片翻译中途还原整页导致的 `imageBusy` 永久死锁**（`src/content/content-images.js`、`src/content/content-page.js`）：
  - 在图片翻译进行中执行「还原整页」时，`abortRequest()` 会同步清空 `state.imageRequestId`，导致 `finally` 中的复位条件不满足、`state.imageBusy` 永久卡死为 `true`、后续无法再触发图片翻译。现已修正 `finally` 复位判断并在 `restorePage()` 中显式复位。
- **修复 YouTube 字幕并发竞态与挂载观察器泄漏**（`src/content/content-subtitles.js`）：
  - `translateCue()` 改为按局部 `myReqId` 校验请求归属，避免并发字幕回调互相覆盖或误清最新请求的 `activeReqId`；`ensurePlayerUi()` 成功挂载播放器按钮后立即断开 `mountObserver`，消除长驻全页 DOM 监听开销。
- **修复小批次路由降级失效与错误静默吞没**（`src/background/translator.js`）：
  - `fillIndividually()` 此前仅在连续失败达到 3 次时抛错，导致 1–2 段路由批次在全部失败时静默返回成功，无法触发 `translateNodes()` 的主模型自动回落与错误上报。现新增 `throwIfAllFailed` 语义，确保整批全失败时正确抛出最后错误。
- **修复图片响应体读取超时抛出原始异常**（`src/background/vision.js`）：
  - `loadImageForVision()` 为 `response.blob()` 补充 `try/catch` 包装，读取响应体阶段触发超时或中止时统一抛出结构化 `ImageLoadError`。
- **修复 PDF 阅读器取消翻译残留加载占位与单段并发重译竞态**（`src/pdf/pdf.js`）：
  - 停止翻译或切换文档时自动清理未译段落残留的 `…` 与 `.loading` 状态并复位进度条；单段点击重译新增 `item.activeReqId` 跟踪并在重复点击时中止旧请求。
- **修复 PDF 文本提取器的缩放矩阵换行折叠与间接 `/Contents` 数组丢页**（`src/shared/pdf-extract.js`、`tools/verify-unit.mjs`）：
  - 完整维护 6 元素文本行矩阵 `tlm`，使 `Td`/`TD`/`T*`/`'`/`"` 偏移正确受 `Tm` 缩放影响，解决缩放矩阵 PDF 换行折叠到同一基线的问题；支持展开 `/Contents` 指向的间接数组对象，避免整页内容被跳过，并补充单元测试回归覆盖。

### English

- **Fix permanent `imageBusy` deadlock when restoring a page during image translation** (`src/content/content-images.js`, `src/content/content-page.js`):
  - Calling `restorePage()` while an image translation was in flight cleared `state.imageRequestId` synchronously, preventing `finally` from resetting `state.imageBusy` and permanently blocking subsequent image translations. Fixed the `finally` guard and explicitly reset `state.imageBusy` in `restorePage()`.
- **Fix YouTube subtitle concurrency race & lingering `mountObserver`** (`src/content/content-subtitles.js`):
  - Scoped `translateCue()` callbacks with a local `myReqId` so stale completions never overwrite newer cues or clear the active request ID; disconnected `mountObserver` once `ensurePlayerUi()` succeeds.
- **Fix silent error swallowing on 1–2 segment routed batches** (`src/background/translator.js`):
  - `fillIndividually()` previously only threw after 3 consecutive failures, silently hiding total failures on 1–2 item batches and preventing routed-model fallback to the primary model. Added `throwIfAllFailed` so completely failed batches propagate the error properly.
- **Wrap `response.blob()` aborts/timeouts as `ImageLoadError`** (`src/background/vision.js`):
  - Wrapped `await response.blob()` in `loadImageForVision()` so body-read timeouts and cancellations produce consistent `ImageLoadError` messages instead of raw `DOMException`.
- **Clear stuck PDF loading placeholders on cancel & guard concurrent single-paragraph retries** (`src/pdf/pdf.js`):
  - Cancelling active or pending PDF translations now restores `.loading` / `…` cells cleanly and resets progress; single-paragraph retries track and abort stale `item.activeReqId` requests on rapid re-clicks.
- **Fix PDF scaled `Tm` line-matrix math & indirect `/Contents` array pages** (`src/shared/pdf-extract.js`, `tools/verify-unit.mjs`):
  - Replaced scalar text coordinates with a full 6-element text line matrix (`tlm`) so `Td`/`TD`/`T*`/`'`/`"` honor `Tm` scaling instead of collapsing lines; expanded indirect `/Contents` array objects so multi-stream pages are no longer dropped, with unit-test coverage.

## v1.0.31 · 2026-12-07

### 中文（Chinese）

- **PDF 打印自动跳过被折叠的页眉/页脚并联动按钮状态**（`src/pdf/pdf.css`、`src/pdf/pdf.js`）：
  - 在 `@media print` 下增加 `.doc.skip-noise .para-row.is-noise` 隐藏规则，勾选「跳过页眉/页脚」后打印或另存为 PDF 同样自动剔除重复页眉页脚；筛选命中 0 条时同步禁用打印按钮。
- **划词面板支持 `Alt+点击` 复制双语对照**（`src/content/content-ui.js`、`_locales`）：
  - 左键点击「复制」保持仅复制译文，按住 `Alt+点击` 可一键复制「原文 + 译文」双语内容。
- **全屏模式下悬浮原文对照挂载同步**（`src/content/content-ui.js`）：
  - `showOrigTip()` 同步调用 `syncHostMount(ui)`，确保全屏态直接替换模式下鼠标悬停原文提示同样不被全屏层遮挡。

### English

- **Omit skipped headers/footers in PDF print & sync print button state** (`src/pdf/pdf.css`, `src/pdf/pdf.js`):
  - Added `.doc.skip-noise .para-row.is-noise { display: none !important; }` inside `@media print` so printing or saving as PDF omits skipped headers/footers cleanly, and disables the print button when filters match zero rows.
- **`Alt+click` Copy in selection panel for bilingual text** (`src/content/content-ui.js`, `_locales`):
  - Normal click copies the translation as before; `Alt+click` copies both original text and translation (`original\n\ntranslation`).
- **Fullscreen mount sync for hover-to-peek original tooltip** (`src/content/content-ui.js`):
  - `showOrigTip()` now calls `syncHostMount(ui)` so hover-original tooltips remain visible above `document.fullscreenElement` in Replace mode.

## v1.0.30 · 2026-12-07

### 中文（Chinese）

- **PDF 阅读器支持按筛选结果导出 Markdown**（`src/pdf/pdf.js`、`_locales`）：
  - 当关键词搜索或「仅看已译 / 仅看未译」筛选激活时，「导出 Markdown」按钮自动切换为「导出筛选结果（N）」，仅导出当前筛选命中的有效段落，长论文分阶段导出不再夹杂未译段落。
- **设置页「恢复默认设置」联动刷新缓存与状态提示**（`src/options/options.js`）：
  - 恢复默认设置后自动清理旧连接测试与缓存操作提示，并重新查询刷新当前缓存占用统计。
- **全屏模式下划词气泡与面板自愈与滚动复位**（`src/content/content-ui.js`）：
  - 抽离 `syncHostMount()`，让划词气泡与译文面板在全屏态下同样自动挂载到 `document.fullscreenElement` 之上；重新发起划词或重译时自动将面板正文滚动条归零。

### English

- **Export filtered results in PDF Reader** (`src/pdf/pdf.js`, `_locales`):
  - When keyword search or status filters ("Translated" / "Untranslated") are active, "Export Markdown" switches to "Export filtered (N)" and exports only matching eligible paragraphs.
- **Refresh cache stats & clear stale results on "Reset defaults"** (`src/options/options.js`):
  - Clears stale connection-test and cache status messages and refreshes live cache usage stats after resetting defaults.
- **Fullscreen mount sync & scroll reset for selection bubble/panel** (`src/content/content-ui.js`):
  - Extracted `syncHostMount()` so selection bubbles and panels mount cleanly above `document.fullscreenElement`, and resets panel body scroll position on new loading requests.

## v1.0.29 · 2026-12-07

### 中文（Chinese）

- **PDF 导出 Markdown 补充译文进度元数据**（`src/pdf/pdf.js`、`_locales`）：
  - 全文与单页导出的 Markdown 文件头自动附带目标语言与已译段落统计（如 `目标语言：简体中文 · 已译 42/42 段`），便于归档与检索。
- **YouTube 字幕切页提前清场与全屏重建自愈**（`src/content/content-subtitles.js`）：
  - 监听 `yt-navigate-start` 在切视频启动瞬间即刻清空旧字幕浮层并中止在途请求，消除切换残影；全屏状态切换后自动重检播放器按钮与浮层定位。
- **设置页新增「恢复默认设置」（保留供应商与 API Key）**（`src/options/options.html`、`options.js`、`_locales`）：
  - 底栏新增带确认弹窗的「恢复默认设置」按钮，可将翻译行为、长度路由、图片设置、站点规则与性能参数一键恢复出厂默认，同时完整保留已配置的供应商、模型与本地 API Key。

### English

- **Metadata header in exported PDF Markdown** (`src/pdf/pdf.js`, `_locales`):
  - Prepends target language and translated paragraph count (e.g., `Target: English · Translated 42/42`) right beneath the Markdown heading for both full-document and per-page exports.
- **Early YouTube subtitle clear on `yt-navigate-start` & fullscreen UI re-sync** (`src/content/content-subtitles.js`):
  - Clears pending debounces, aborts in-flight cues, and hides the overlay immediately on `yt-navigate-start` to prevent transition flicker; re-ensures player controls and overlay positioning after `fullscreenchange`.
- **"Reset defaults" in Settings (preserves providers & API keys)** (`src/options/options.html`, `options.js`, `_locales`):
  - Added a confirmed "Reset defaults" button in the Settings footer to restore behavior, routing, image, rule, and performance defaults while keeping configured providers, models, and local API keys intact.

## v1.0.28 · 2026-12-07

### 中文（Chinese）

- **修复全屏观影/阅读时 Toast 提示被全屏层遮挡的问题**（`src/content/content-ui.js`）：
  - 当页面处于全屏态（如 YouTube 全屏播放器右键切换「双语 / 仅译文」模式）时，自动将 Shadow DOM 宿主动态挂载至 `document.fullscreenElement` 并在退出全屏后归位，确保全屏下所有提示稳定可见。
- **YouTube SPA 切视频时中止残留字幕请求**（`src/content/content-subtitles.js`）：
  - `yt-navigate-finish` 触发时同步清理未执行的防抖定时器并中止在途字幕翻译请求，防止切入新视频或 Shorts 短视频时旧请求串台。
- **PDF 阅读器「跳过页眉/页脚」开关持久化**（`src/pdf/pdf.js`）：
  - 将 `#skipNoise` 开关状态持久化到 `localStorage`（`sayaPdfSkipNoise`），刷新或新开 PDF 时自动沿用上次偏好。

### English

- **Fix extension toasts hidden behind fullscreen elements** (`src/content/content-ui.js`):
  - Dynamically mounts the Shadow DOM host onto `document.fullscreenElement` while fullscreen is active (such as right-clicking the YouTube player button to switch subtitle modes in fullscreen) and restores it on exit.
- **Abort pending subtitle requests on YouTube SPA navigation** (`src/content/content-subtitles.js`):
  - Clears pending debounces and aborts in-flight caption requests on `yt-navigate-finish` so stale requests never bleed into the next video or Shorts.
- **Persist PDF Reader "Skip headers/footers" preference** (`src/pdf/pdf.js`):
  - Saves the `#skipNoise` toggle state in `localStorage` (`sayaPdfSkipNoise`) across reloads and newly opened PDFs.

## v1.0.27 · 2026-12-07

### 中文（Chinese）

- **调整缓存条目上限后即时裁剪并刷新统计**（`src/background/cache.js`、`service-worker.js`、`src/options/options.js`）：
  - 新增 `cache.trim()` 与 `cache:trim` 接口，在设置页调低 `maxCacheEntries` 后立即按 LRU 淘汰超额旧缓存并落盘，同时实时更新占用条目与体积显示。
- **YouTube 播放器「仅看译文」按钮视觉区分**（`src/content/content-subtitles.js`、`content.css`）：
  - 在「仅看译文」模式下为播放器「译」按钮添加 `.saya-yt-replace` 青色双下划线样式，无需悬停即可一眼区分「双语对照」与「仅看译文」。
- **更新关于页缓存说明与中英文 README**（`src/options/about.html`、`_locales`、`README.md`、`README.zh-CN.md`）：
  - 修正关于页缓存说明为「默认上限 2000 条（可在设置页自定义，总体积上限 4 MB）」；同步完善中英文 README 中的 YouTube 字幕、PDF 双语阅读器与 WebDAV 测试连接特性说明。

### English

- **Immediate cache trimming & stats refresh when lowering `maxCacheEntries`** (`src/background/cache.js`, `service-worker.js`, `src/options/options.js`):
  - Added `cache.trim()` and `cache:trim` so reducing `maxCacheEntries` in Settings immediately prunes excess LRU entries, flushes to storage, and updates the usage display.
- **Visual distinction for YouTube "Translation only" mode on player button** (`src/content/content-subtitles.js`, `content.css`):
  - Added `.saya-yt-replace` styling (cyan accent + double underline) on the player "译" button when in Translation-only mode so users can distinguish modes at a glance.
- **Updated About page cache note & bilingual READMEs** (`src/options/about.html`, `_locales`, `README.md`, `README.zh-CN.md`):
  - Updated `aDataCache` to reflect customizable entry limits (default 2,000, up to 4 MB), and updated both `README.md` and `README.zh-CN.md` with the latest YouTube subtitle, PDF Reader, and WebDAV test-connection features.

## v1.0.26 · 2026-12-07

### 中文（Chinese）

- **PDF 搜索支持 `Enter` / `Shift+Enter` 逐条循环跳转**（`src/pdf/pdf.js`、`pdf.css`）：
  - 在 PDF 阅读器搜索框按 `Enter` 依次跳转下一条命中段落、按 `Shift+Enter` 返回上一条，当前定位段落新增高亮边框与背景（`.search-active`），命中计数器同步显示当前序号（如 `3/12`）。
- **设置页 WebDAV 新增只读「测试连接」**（`src/background/service-worker.js`、`src/options/options.html`、`options.js`）：
  - 新增 `webdav:test`（`HEAD` + 目录 `OPTIONS` 探测），无需覆盖云端配置即可提前校验 WebDAV 地址、账号密码与目录权限，并区分「已有云端配置」与「目录可访问、尚未推送」。
- **性能与缓存卡片展示占用体积并开放条目上限配置**（`src/background/cache.js`、`service-worker.js`、`options.html`、`options.js`）：
  - `cache.stats()` 返回条目数、当前占用字节与 4 MB 上限，设置页直观显示「当前 N 条 · XX KB / 4 MB」；同步在性能与缓存卡片开放 `maxCacheEntries`（最大缓存条目数，100–20000）配置。

### English

- **Step through PDF search hits with `Enter` / `Shift+Enter`** (`src/pdf/pdf.js`, `pdf.css`):
  - Pressing `Enter` cycles to the next matched paragraph and `Shift+Enter` steps backward, highlighting the active match (`.search-active`) and updating the match counter (e.g., `3/12`).
- **Read-only WebDAV "Test connection" in Settings** (`src/background/service-worker.js`, `src/options/options.html`, `options.js`):
  - Added `webdav:test` (`HEAD` + directory `OPTIONS` probe) to verify endpoint URL, credentials, and folder reachability without overwriting remote files, distinguishing between an existing backup and an empty reachable folder.
- **Cache byte-usage stats & `maxCacheEntries` control in Settings** (`src/background/cache.js`, `service-worker.js`, `options.html`, `options.js`):
  - `cache.stats()` exposes entry count, estimated bytes used, and the 4 MB cap (displayed as `N entries · XX KB / 4 MB`), and Settings now exposes the `maxCacheEntries` (100–20000) input.

## v1.0.25 · 2026-12-07

### 中文（Chinese）

- **PDF「跳过页眉/页脚」全链路联动**（`src/pdf/pdf.js`）：
  - 切换「跳过页眉/页脚」时实时联动刷新筛选结果、主翻译按钮计数与顶部状态栏统计；`applySearchFilter` 统一按有效正文段落过滤并统计 `matched/eligible`，按 `Enter` 定位首条命中时自动跳过被折叠的噪音行。
- **PDF 初始加载与配置恢复状态栏口径对齐**（`src/pdf/pdf.js`）：
  - 新增 `refreshIdleStatus()`，文档首次加载与跨页补全模型/Key 解除警告态时统一按有效段落数统计并保留已译进度，消除前后段数跳变。
- **YouTube 播放器内一键切换「双语 / 仅译文」**（`src/content/content-subtitles.js`、`_locales`）：
  - 播放器「译」按钮支持右键（`contextmenu`）或 `Alt+点击` 在「双语对照」与「仅看译文」之间即时切换并给出 Toast 反馈，按钮悬停提示同步标注当前模式，全屏观影无需退出即可切换；修复左键关闭字幕后未同步恢复原生字幕显示的问题。

### English

- **Full-pipeline sync for PDF "Skip headers/footers"** (`src/pdf/pdf.js`):
  - Toggling "Skip headers/footers" now immediately refreshes search/status filters, primary button counts, and the top status bar; `applySearchFilter` filters and counts strictly against eligible body paragraphs, and pressing `Enter` skips collapsed noise rows.
- **Consistent eligible-paragraph counts on PDF load & config recovery** (`src/pdf/pdf.js`):
  - Added `refreshIdleStatus()` so initial load and `storage.onChanged` warning recovery both report eligible paragraph totals and preserve translated progress.
- **In-player YouTube "Bilingual / Translation only" toggle** (`src/content/content-subtitles.js`, `_locales`):
  - Right-click (`contextmenu`) or `Alt+click` the YouTube player "译" button to toggle between Bilingual and Translation-only modes with toast feedback and updated tooltip—no need to exit fullscreen; also fixed left-clicking subtitles off not immediately restoring native caption visibility.

## v1.0.24 · 2026-12-07

### 中文（Chinese）

- **Popup 新增 YouTube 字幕显示方式快捷切换**（`src/popup/popup.html`、`popup.js`）：
  - 在 YouTube 标签页且开启「视频双语字幕」时，弹窗自动露出「双语对照 / 仅看译文」快捷下拉框，看视频时无需跳转设置页即可秒切。
- **修复 SPA 切页后缓存命中计数偏高的问题**（`src/content/content-page.js`）：
  - SPA 切页（`syncDynamicHref`）时同步重置 `state.cacheHits = 0`，并在 `page:status` 上报时以当前存活已译段数为上限做 `Math.min` 约束，避免出现缓存命中数大于当前页已译段数。
- **PDF 阅读器状态统计自动排除已跳过页眉/页脚**（`src/pdf/pdf.js`）：
  - 勾选「跳过页眉/页脚」时，翻译完成进度与缓存恢复计数均按有效正文段落统计（如 `42/42`），不再把被跳过的页眉页脚计入分母。

### English

- **Quick YouTube subtitle display mode selector in Popup** (`src/popup/popup.html`, `popup.js`):
  - Shows a "Bilingual / Translation only" dropdown right inside the Popup on YouTube tabs when video subtitles are enabled.
- **Fix SPA cache-hit counter drift** (`src/content/content-page.js`):
  - Resets `state.cacheHits` on SPA navigation (`syncDynamicHref`) and clamps reported `cacheHits` to the live `translated` count in `page:status`.
- **Exclude skipped headers/footers from PDF status totals** (`src/pdf/pdf.js`):
  - When "Skip headers/footers" is checked, completion and cache-restore counts now report against eligible body paragraphs (e.g., `42/42`) instead of counting skipped noise rows in the denominator.

## v1.0.23 · 2026-12-07

### 中文（Chinese）

- **PDF 阅读器切换目标语言或模型时自动秒切本地缓存**（`src/pdf/pdf.js`）：
  - 在已打开 PDF 文档的阅读器内切换目标语言或当前模型时，自动重新查询 `cache:lookup-batch` 并即时回填对应语言/模型的缓存译文（未缓存段落自动复位为待翻态），同一份论文在多语言译文间切换零延迟、零额外 API 消耗。
- **YouTube 字幕支持「双语对照 / 仅看译文」显示方式**（`src/content/content-subtitles.js`、`content.css`、`options.html`、`sync.js`）：
  - 设置页新增 `subtitleMode` 选择（并同步至 JSON / Chrome Sync / WebDAV）：选「仅看译文」时通过 `opacity: 0` 视觉隐藏 YouTube 原生字幕容器（不影响原生字幕轨道监听），仅展示清晰译文条。
- **Popup 整页翻译状态栏新增缓存命中统计**（`src/background/translator.js`、`content-page.js`、`popup.js`）：
  - 批量翻译结果透传 `cached` 标记，Popup 状态栏直观展示本页命中本地缓存的段数（如「本页已翻译 42 段 · 缓存命中 38」）。

### English

- **Live cache reload on PDF target-language or model switch** (`src/pdf/pdf.js`):
  - Switching target language or model in an open PDF Reader automatically re-queries `cache:lookup-batch` to swap in cached translations immediately (and clears uncached rows cleanly), enabling zero-latency switching between cached languages.
- **YouTube subtitle "Bilingual / Translation only" mode** (`src/content/content-subtitles.js`, `content.css`, `options.html`, `sync.js`):
  - Added `subtitleMode` in Settings (synced via JSON / Chrome Sync / WebDAV); "Translation only" visually hides YouTube's native caption container (`opacity: 0`) while keeping caption tracking active.
- **Cache-hit counter in Popup page status** (`src/background/translator.js`, `content-page.js`, `popup.js`):
  - Propagates `cached` flags from batch translations and surfaces how many segments on the active page were served free from local cache.

## v1.0.22 · 2026-12-07

### 中文（Chinese）

- **PDF 阅读器打开即秒恢复本地缓存译文**（`src/background/service-worker.js`、`src/pdf/pdf.js`）：
  - 后台新增零 API 消耗的 `cache:lookup-batch` 批量查缓存接口（完整兼容按段落长度路由）；重新打开或刷新本地/在线 PDF 时自动静默回填 16 分片缓存中已有译文并提示已恢复段数，无需重新点击翻译。
- **YouTube 嵌入式播放器按钮防丢失加固**（`src/content/content-subtitles.js`）：
  - 在嵌入式 iframe 从封面切换至播放态重建 `.ytp-right-controls` 后，字幕变更时自动检测并补挂「译」切换按钮。
- **关于页快捷键表补全**（`src/options/about.html`）：
  - 补充 PDF 阅读器内 `j / k` 上下翻页与 `/` 聚焦搜索快捷键说明。

### English

- **Instant local cache restore when opening PDFs** (`src/background/service-worker.js`, `src/pdf/pdf.js`):
  - Added a zero-API `cache:lookup-batch` endpoint (routing-aware) in the Service Worker; reopening or refreshing a local or online PDF automatically restores previously translated paragraphs from the 16-bucket local cache in milliseconds.
- **Resilient toggle button in embedded YouTube players** (`src/content/content-subtitles.js`):
  - Automatically re-attaches the player subtitle toggle button if YouTube recreates `.ytp-right-controls` when an embedded iframe transitions from poster to playback.
- **Updated About page shortcuts** (`src/options/about.html`):
  - Documented PDF Reader shortcuts (`j / k` page navigation and `/` search focus).

## v1.0.21 · 2026-12-07

### 中文（Chinese）

- **YouTube 双语字幕响应式字号自适应**（`src/content/content.css`）：
  - 将 `.saya-yt-sub` 字号升级为 `clamp(13px, 2.4vw, 18px)`（全屏模式 `clamp(18px, 2.2vw, 26px)`），在第三方网页的窄小嵌入式 iframe（480px–640px）中同样清晰紧凑不溢出。
- **PDF 阅读器设置同步自动解除旧警告态**（`src/pdf/pdf.js`）：
  - 在设置页补全模型或 API Key 后切回已打开的 PDF 阅读器标签页时，`storage.onChanged` 自动检测到配置就绪并恢复正常状态栏提示。
- **设置页术语表一键「整理去重」**（`src/options/options.html`、`options.js`）：
  - 在术语表实时统计栏旁新增「整理去重」按钮：一键将 `:` / `：` / `->` 统一规范为 `=`，按原文大小写不敏感去重并保留最后一条定义（无法识别的行保留在末尾防误删）；跨标签页同步设置时同步刷新术语表统计。

### English

- **Responsive font sizing for embedded YouTube subtitles** (`src/content/content.css`):
  - Updated `.saya-yt-sub` to use `clamp(13px, 2.4vw, 18px)` (`clamp(18px, 2.2vw, 26px)` in fullscreen) so narrow embedded YouTube iframes stay crisp and proportional.
- **Auto-clear stale config warnings in PDF Reader** (`src/pdf/pdf.js`):
  - When a user adds a missing model or API key in Settings and returns to an open PDF Reader tab, `storage.onChanged` now clears the stale warning status automatically.
- **One-click Glossary "Format & deduplicate" in Settings** (`src/options/options.html`, `options.js`):
  - Added a "Format & deduplicate" button that unifies `:` / `：` / `->` delimiters into `=`, deduplicates source terms case-insensitively (keeping the latest definition), and preserves unrecognized lines safely; also refreshes glossary stats on cross-tab sync.

## v1.0.20 · 2026-12-07

### 中文（Chinese）

- **支持全网嵌入式 YouTube iframe 播放器双语字幕**（`src/content/content-subtitles.js`）：
  - 移除顶层窗口限制（`IS_TOP`），只要宿主为 `youtube.com` 或 `youtube-nocookie.com`，博客、文档、Notion 等第三方网页内嵌的 YouTube 视频同样自动支持双语字幕与播放器开关。
- **PDF 在线链接 `Content-Type` 预检**（`src/pdf/pdf.js`）：
  - 在解析前校验响应头 `Content-Type`，当链接实际返回 `text/html`、`application/json` 等非 PDF 内容（例如登录跳转页或接口报错页）时直接给出明确提示，不再报晦涩的二进制解析错。
- **设置页术语表实时校验与条数统计**（`src/options/options.html`、`options.js`）：
  - 在术语表文本框下方实时展示有效词条数、重复词条数及缺少分隔符的无效行数，避免大段粘贴术语表时规则静默失效。

### English

- **Embedded YouTube iframe bilingual subtitles** (`src/content/content-subtitles.js`):
  - Removed the top-frame-only restriction so embedded `youtube.com` / `youtube-nocookie.com` iframes inside blogs, docs, and third-party sites automatically get bilingual subtitles and the player toggle.
- **PDF URL `Content-Type` pre-check** (`src/pdf/pdf.js`):
  - Inspects `Content-Type` before parsing and surfaces a clear message when an online URL returns HTML/JSON/text (such as a login redirect page) instead of a PDF.
- **Live glossary validation & stats in Settings** (`src/options/options.html`, `options.js`):
  - Displays live counts of valid entries, duplicate source terms, and malformed lines directly beneath the glossary textarea.

## v1.0.19 · 2026-12-07

### 中文（Chinese）

- **Popup 新增 YouTube 视频双语字幕快捷开关**（`src/popup/popup.html`、`popup.js`）：
  - 在 YouTube 标签页打开扩展弹窗时，自动露出「视频双语字幕」快捷开关，修改后即时同步到当前播放页，无需跳转设置页。
- **YouTube 字幕切换目标语言即时加载反馈**（`src/content/content-subtitles.js`、`content.css`）：
  - 暂停视频并切换目标语言时，当前译文条立即进入半透明加载态，新译文到达后无缝替换。
- **PDF 阅读器空筛选结果引导与异常状态底栏清理**（`src/pdf/pdf.html`、`pdf.css`、`pdf.js`）：
  - 搜索或状态筛选命中 0 条时展示「没有匹配的段落」与「清空筛选」按钮；打开加密或无文本层 PDF 时同步隐藏快捷键底栏，避免界面残留。

### English

- **Quick YouTube subtitles toggle in Popup** (`src/popup/popup.html`, `popup.js`):
  - Automatically displays a "Video subtitles" toggle in the Popup when the active tab is YouTube, syncing changes live to the player.
- **Instant loading feedback on YouTube target-language switch** (`src/content/content-subtitles.js`, `content.css`):
  - Dims the visible subtitle overlay cleanly while re-translating the paused cue into the newly selected target language.
- **PDF Reader empty filter state & footer cleanup** (`src/pdf/pdf.html`, `pdf.css`, `pdf.js`):
  - Displays a "No matching paragraphs" card with a "Clear filter" button when search/status filters match zero rows; hides the keyboard-hint footer when opening encrypted or image-only PDFs.

## v1.0.18 · 2026-12-07

### 中文（Chinese）

- **YouTube 双语字幕窗口缩放与全屏切换实时重算**（`src/content/content-subtitles.js`）：
  - 为播放器绑定 `ResizeObserver` 与 `fullscreenchange` 监听，切换全屏或拖动浏览器窗口尺寸时实时重算译文条避让位置；隐藏浮层时清除内联 `bottom` 偏移，防止全屏坐标残留。
- **PDF 阅读器打印友好样式（原生另存为双语 PDF）**（`src/pdf/pdf.html`、`pdf.css`、`pdf.js`）：
  - 工具栏新增「打印 / 存PDF」按钮并补充 `@media print` 排版样式：自动隐藏工具栏与操作按钮、采用 `break-inside: avoid` 防止段落被跨页截断，可直接通过浏览器打印导出干净的双语 PDF。
- **PDF 阅读器支持一键翻译筛选结果与快捷键提示**（`src/pdf/pdf.html`、`pdf.js`）：
  - 开启关键词搜索或「仅看未译 / 仅看已译」筛选时，主翻译按钮自动切换为「翻译筛选结果（N）」，仅对当前可见命中段落发起翻译；在空状态与文档底栏补充 `j/k 翻页 · / 搜索 · Esc 清空筛选` 提示。

### English

- **YouTube bilingual subtitles live resize & fullscreen repositioning** (`src/content/content-subtitles.js`):
  - Added a `ResizeObserver` on `#movie_player` and a `fullscreenchange` listener to recalculate subtitle placement live when entering/exiting fullscreen or resizing the window; clears inline `bottom` offsets on hide.
- **PDF Reader print-friendly styling (Save as Bilingual PDF)** (`src/pdf/pdf.html`, `pdf.css`, `pdf.js`):
  - Added a "Print / Save PDF" toolbar button and `@media print` rules that hide toolbars/controls and apply `break-inside: avoid` on paragraphs for clean native bilingual PDF exports.
- **PDF Reader translate-filtered paragraphs & keyboard shortcut hint** (`src/pdf/pdf.html`, `pdf.js`):
  - When keyword search or status filters are active, the primary button switches to "Translate filtered (N)" to translate only visible matched paragraphs; added a concise keyboard shortcut hint (`j/k` page nav, `/` search, `Esc` clear).

## v1.0.17 · 2026-12-07

### 中文（Chinese）

- **YouTube 双语字幕防重叠、Shorts 隔离、SPA 重绑与断连自动恢复**（`src/content/content-subtitles.js`）：
  - 动态测量原生字幕框（`.ytp-caption-window-bottom` / `.caption-window`）高度并将译文条精准定位在其上方，避免多行字幕展开时互相遮挡。
  - 进入 `/shorts/` 路由时自动跳过挂载并清理浮层，不干扰竖屏短视频。
  - 修复 SPA 切换视频后若 `.ytp-caption-window-container` 被重建导致旧 `MutationObserver` 失效的问题（按 `observedTarget` 自动重绑）。
  - MV3 Service Worker 休眠导致首次字幕断连时自动静默重连重试 1 次，减少首句字幕漏翻。
- **PDF 阅读器左右并排对照与字号调节**（`src/pdf/pdf.html`、`pdf.css`、`pdf.js`）：
  - 显示模式新增「左右对照」（大屏 1240px 双栏原文左/译文右，窄屏自动回退上下堆叠）；工具栏新增小/标准/大字号选择器，并将布局与字号偏好持久化至 `localStorage`。

### English

- **YouTube bilingual subtitles overlap avoidance, Shorts guard, SPA observer rebind & reconnect retry** (`src/content/content-subtitles.js`):
  - Measures native caption window height (`.ytp-caption-window-bottom` / `.caption-window`) to position translated subtitles cleanly above multi-line native captions without overlap.
  - Skips `/shorts/` routes cleanly so vertical Shorts players remain untouched.
  - Re-attaches `MutationObserver` automatically when YouTube SPA navigation replaces `.ytp-caption-window-container`.
  - Adds a 1-time silent reconnect retry when MV3 Service Worker sleep drops the first caption request.
- **PDF Reader side-by-side layout & font size controls** (`src/pdf/pdf.html`, `pdf.css`, `pdf.js`):
  - Added a "Side-by-side" view mode (wide 1240px two-column layout collapsing cleanly on narrow viewports) and Small/Medium/Large font size selector, persisted in `localStorage`.

## v1.0.16 · 2026-12-07

### 中文（Chinese）

- **YouTube 双语字幕交互与生命周期加固**（`src/content/content-subtitles.js`、`content.css`、`content-page.js`）：
  - 随 YouTube 播放器 `.ytp-autohide`（控制栏自动隐藏）平滑下移贴底，适配全屏与普通窗口；广告播放（`.ad-showing`）期间自动隐藏浮层并跳过翻译，避免浪费 Token。
  - 启动时等待设置与站点规则就绪（`S.ensureReady`），防止禁用站点或关闭字幕开关时首帧误触发请求；Popup 或设置页切换「禁用本站」时同步调用 `S.syncSubtitles()` 即时隐藏浮层并更新按钮状态。
  - 播放器控制栏延迟渲染时自动补挂「译」切换按钮。
- **PDF 阅读器暗黑模式统一与已译/未译筛选**（`src/pdf/pdf.html`、`pdf.css`、`pdf.js`）：
  - 次栏新增「全部段落 / 仅看未译 / 仅看已译」状态筛选，可与关键词搜索组合使用，方便长论文断点续翻；翻译完成时自动刷新关键词 `<mark>` 高亮与筛选计数。
  - 统一暗黑模式下搜索输入框边框/背景与 `<mark>` 高亮对比度。

### English

- **YouTube bilingual subtitles polish & lifecycle hardening** (`src/content/content-subtitles.js`, `content.css`, `content-page.js`):
  - Smoothly shifts the subtitle overlay lower when YouTube player controls auto-hide (`.ytp-autohide`, both windowed and fullscreen), and automatically hides & skips translation during ads (`.ad-showing`).
  - Awaits `S.ensureReady()` before initial mount so disabled sites or turned-off settings never fire premature requests; `syncPageRules()` now calls `S.syncSubtitles()` for instant hide/restore when toggling "Disable on site"; re-mounts the player toggle button if controls load lazily.
- **PDF Reader dark-mode search polish & translated/untranslated filter** (`src/pdf/pdf.html`, `pdf.css`, `pdf.js`):
  - Added an "All / Untranslated / Translated" status filter next to the search box (combinable with keyword search), auto-refreshing `<mark>` highlights and match counts when translations finish.
  - Unified dark-mode styling for the search input and `<mark>` highlights.

## v1.0.15 · 2026-12-06

### 中文（Chinese）

- **新增 YouTube 视频双语字幕翻译**（`src/content/content-subtitles.js`）：
  - 自动监听 YouTube 播放器原生字幕轨道（`.ytp-caption-segment`），在播放器底部叠加高对比度无闪烁双语译文条（适配全屏与 SPA 切视频）；内置 500 条会话级 LRU 字幕缓存与渐进式自动字幕防抖，回看重播零延迟、不重复扣费。
  - 在 YouTube 播放器右侧控制栏注入一键开关按钮（「译」），同步在设置页「翻译行为」与 JSON / Chrome Sync / WebDAV 同步中新增 `subtitleTranslate` 开关（默认开启）。
- **PDF 跨页重复页眉/页脚与页码自动去噪**（`src/shared/pdf-extract.js`、`src/pdf/pdf.js`）：
  - 自动识别多页 PDF 中重复出现的页眉、页脚（数字归一化匹配）及孤立页码，提供「跳过页眉/页脚」一键开关（默认开启）：折叠弱化噪声行并在全文翻译、按页翻译与 Markdown 导出时自动跳过，显著减少无效 Token 消耗。
- **PDF 阅读器单段复制、搜索关键词高亮与键盘导航**：
  - 每段悬停操作区新增一键复制本段译文按钮（`📋`）；实时搜索框升级为安全 DOM `<mark>` 关键词高亮并支持 `Enter` 快速定位首个命中段落；新增 `j`/`k` 上下翻页、`/` 聚焦搜索框、`Esc` 清空搜索快捷键。

### English

- **YouTube Bilingual Subtitles** (`src/content/content-subtitles.js`):
  - Observes YouTube's native caption track (`.ytp-caption-segment`) and renders a clean, flicker-free bilingual translation overlay above player controls (fullscreen & SPA navigation ready), backed by a 500-entry session LRU cache and progressive-caption debouncing.
  - Adds a one-click toggle button ("译") right inside YouTube's player control bar, plus a `subtitleTranslate` setting (enabled by default) synced across JSON, Chrome Sync, and WebDAV.
- **PDF Repeated Header/Footer & Page-Number Noise Filtering** (`src/shared/pdf-extract.js`, `src/pdf/pdf.js`):
  - Automatically detects repeated top/bottom headers, footers (digit-normalized), and standalone page numbers across multi-page PDFs, adding a "Skip headers/footers" toggle (enabled by default) that dims noise rows and skips them during full-doc/per-page translation and Markdown export.
- **PDF Reader Single-Paragraph Copy, Search Highlighting & Keyboard Navigation**:
  - Added a one-click copy-translation button (`📋`) on every paragraph; upgraded live search with safe DOM `<mark>` highlighting and `Enter` jump-to-first-match; added `j`/`k` page navigation, `/` to focus search, and `Esc` to clear.

## v1.0.14 · 2026-12-06

### 中文（Chinese）

- **修复整页「重新翻译」未绕过缓存的问题**：`content-page.js` 在 Popup 点击「重新翻译」时现将 `bypassCache: true` 透传至后台 `translate-nodes`，避免还原后再次命中本地旧缓存。
- **PDF 双栏学术论文阅读顺序重排与 CTM 矩阵支持**：
  - `src/shared/pdf-extract.js` 新增 `q`/`Q`/`cm` 图形状态矩阵跟踪，精准还原由 Chrome 打印、Safari、Figma、Matplotlib 等通过 `cm` 定位的文本坐标与字号，并透传至 Form XObject。
  - 新增同基线大水平跳变拆分与双栏排版启发式检测：自动按「顶部通栏（标题/摘要）→ 左栏自上而下 → 右栏自上而下 → 底部通栏（页脚）」重排，解决双栏学术论文左右交错问题，同时不影响单栏文档与宽表格。
- **PDF 阅读器新增搜索过滤、单页导出与请求泄漏修复**：
  - 次栏新增实时搜索框（同时匹配原文与译文，实时展示命中计数）；每页标题栏新增「导出本页」Markdown 按钮；切换打开新 PDF 时中止全部进行中的批量与单段请求，防止旧请求继续消耗额度。

### English

- **Fix full-page "Re-translate" hitting stale cache**: `content-page.js` now forwards `bypassCache: true` to background `translate-nodes` when triggered with `retranslate: true` from the Popup.
- **Two-column academic PDF reading-order reordering & CTM matrix support**:
  - `src/shared/pdf-extract.js` now tracks the `q`/`Q`/`cm` graphics-state matrix stack (propagated into Form XObjects), accurately recovering coordinates and font sizes in PDFs positioned via `cm` (Chrome Print-to-PDF, Safari, Figma, Matplotlib, etc.).
  - Added horizontal gap splitting and two-column layout heuristics to reorder academic papers as "top spanning header → left column → right column → bottom footer" without affecting single-column pages or wide tables.
- **PDF Reader search filter, per-page export & leaked-request fix**:
  - Added real-time search/filtering across original and translated paragraphs with live match counts, added per-page "Export page" Markdown buttons, and aborted all pending batch and single-paragraph requests when loading a new PDF.

## v1.0.13 · 2026-12-06

### 中文（Chinese）

- **新增零依赖 PDF 双语翻译与阅读器**：
  - 内置纯 JS PDF 文本提取引擎（`src/shared/pdf-extract.js`），基于 Web 标准 `DecompressionStream` 原生支持 `/FlateDecode`（含 PNG/TIFF Predictor）、`/ASCIIHexDecode`、`/ASCII85Decode`、PDF 1.5+ `/ObjStm` 对象流、`/ToUnicode` CMap（含中日韩 UTF-16BE 编码）、`/Differences` 字形映射与 Form XObject，零外部依赖、100% 本地解析。
  - 新增扩展内 PDF 双语阅读器（`src/pdf/pdf.html`）：支持本地 `.pdf` 拖拽/选择与在线 PDF URL 加载，提供双语对照/仅看译文切换、全文翻译、按页翻译、单段重译、页码跳转、停止中止以及**导出双语 Markdown**，完整复用模型切换、按段落长度路由、术语表与缓存；自动识别加密或纯图片扫描版 PDF 并给出提示。
  - 无缝接入 Popup、右键菜单与快捷键：在浏览器 PDF 标签页（含 `.pdf` 与 `arxiv.org/pdf/...`）点击 Popup「翻译 PDF」、右键「翻译整页」或按 `Alt+Shift+T` 时自动在新标签页打开 PDF 双语阅读器并开始翻译；Popup 底部新增「PDF 翻译」快捷入口。
- **修复批量翻译忽略 `bypassCache` 的问题**：`translateBatchSafe` 与后台 `translate-nodes` 现正确支持 `bypassCache` 与 `targetLang` 覆盖，确保整页/PDF 重新翻译时真正绕过旧缓存重新请求模型。
- **自检扩展**：`tools/verify.mjs` 纳入 `src/pdf/pdf.html`、`src/pdf/pdf.js`、`src/shared/pdf-extract.js` 语法、资源引用与双语 i18n 校验。

### English

- **Zero-dependency PDF Bilingual Translator & Reader**:
  - Added a pure-JS PDF text extraction engine (`src/shared/pdf-extract.js`) using native `DecompressionStream`, supporting `/FlateDecode` (with PNG/TIFF predictors), `/ASCIIHexDecode`, `/ASCII85Decode`, PDF 1.5+ `/ObjStm` object streams, `/ToUnicode` CMaps (including CJK UTF-16BE), `/Differences` glyph mappings, and Form XObjects—100% local with zero external dependencies.
  - Added an integrated Bilingual PDF Reader (`src/pdf/pdf.html`) supporting local `.pdf` drag-and-drop/file picker and online PDF URLs, Bilingual / Translation-only toggle, full-document or per-page translation, single-paragraph retry, page jump, stop/abort, and **Export Bilingual Markdown**, reusing all existing model, routing, glossary, and cache features; gracefully detects encrypted or scanned image-only PDFs.
  - Seamless entry points: on `.pdf` or `arxiv.org/pdf/...` tabs, clicking "Translate PDF" in the Popup, right-clicking "Translate this page", or pressing `Alt+Shift+T` opens the Bilingual PDF Reader automatically; added a "PDF Translate" shortcut in the Popup footer.
- **Fix `bypassCache` ignored in batch translation**: `translateBatchSafe` and background `translate-nodes` now respect `bypassCache` and `targetLang` overrides so re-translating pages or PDFs genuinely fetches fresh results.
- **Expanded verification**: registered `src/pdf/pdf.html`, `src/pdf/pdf.js`, and `src/shared/pdf-extract.js` in `tools/verify.mjs` for syntax, asset reference, and bilingual i18n checks.

## v1.0.12 · 2026-12-06

### 中文（Chinese）

- **修复术语表含冒号条目被误拆**：`formatGlossary` 优先按 `=` 拆分，避免把原文中的冒号（如 `std::vector = 动态数组` 或 URL）误当分隔符破坏术语对照。
- **修复 Popup 未注入标签页的禁用状态展示 & 自动翻译规则即时触发**：Popup 状态栏直接结合 `rules.blockSites` 判定禁用态，未注入内容脚本的旧标签页也能准确提示；新增「自动翻译本站」规则后，当前未翻译标签页会即时开始翻译。
- **修复 Shadow DOM 内移动鼠标导致悬浮原文浮层闪烁**：`onHoverMouseOut` 识别 Shadow DOM 宿主重定向的 `relatedTarget`，避免在组件内部子节点间移动时误关闭浮层。
- **设置页表单快捷键优化**：供应商与模型编辑表单支持按 `Enter` 快速保存、按 `Esc` 取消关闭。

### English

- **Fix glossary splitting when source terms contain colons**: `formatGlossary` now prefers `=` as the delimiter when present, preventing colons in terms like `std::vector = ...` or URLs from being corrupted.
- **Accurate Popup blocked status & live auto-translate trigger**: Popup now checks `rules.blockSites` directly so blocked sites show accurately even before content-script injection; enabling "Auto-translate site" now starts translating the active untranslated tab immediately.
- **Prevent hover-original flicker inside Shadow DOM**: `onHoverMouseOut` handles retargeted Shadow DOM host `relatedTarget` cleanly.
- **Keyboard shortcuts for Settings forms**: Provider and Model inline forms now support `Enter` to save and `Esc` to cancel.

## v1.0.11 · 2026-12-06

### 中文（Chinese）

- **Popup 新增当前站点一键规则开关**：在弹窗操作区下方新增「自动翻译本站」与「禁用本站」快捷切换按钮，点击即自动更新 `autoSites` / `blockSites`（互斥处理）并在当前标签页即时生效，无需跳转设置页手动填写域名。
- **修复悬浮原文对照在 Shadow DOM 中不触发的问题**：`onHoverMouseOver` 改用 `event.composedPath()[0]` 并支持跨 Shadow DOM 宿主向上查找原文；对超过 600 字的超长原文优雅截断省略，避免视觉硬切。
- **修复图片底板不透明度未实时生效与越界问题**：设置页调整 `imageOverlayOpacity` 时实时更新当前页已渲染的译文底板，并对导入配置中的不透明度值做 `[0.3, 1]` 范围约束。

### English

- **One-click site rules in Popup**: added "Auto-translate site" and "Disable on site" toggle pills directly in the Popup (mutually exclusive), updating `autoSites` / `blockSites` and taking effect immediately on the active tab.
- **Fix hover-to-peek original text inside Shadow DOM**: `onHoverMouseOver` now inspects `event.composedPath()[0]` and traverses across Shadow DOM host boundaries; long original paragraphs (>600 chars) truncate cleanly with an ellipsis.
- **Live image overlay opacity updates & clamping**: changing `imageOverlayOpacity` now updates existing image overlays live, and imported values are clamped to `[0.3, 1]`.

## v1.0.10 · 2026-12-06

### 中文（Chinese）

- **新增悬浮原文对照（直接替换模式）**：在直接替换（`replace`）模式下，鼠标悬停在已翻译段落或词句上约 280ms 即可弹出轻量 Shadow DOM 浮层查看原文（自动适配深色模式与视口边界），移动离开、滚动、点击或按 `Esc` 自动收起；还原整页时同步清理所有原文标记。
- **新增设置项与云端同步支持**：设置页「翻译行为」新增「直接替换模式下鼠标悬停显示原文对照」开关（默认开启），并同步纳入 JSON 导入/导出与 Chrome Sync / WebDAV 同步字段。
- **同步中英文 README**：更新特性列表、设置项参考表与 Roadmap（标记悬浮原文对照已完成）。

### English

- **Hover to peek original text (Replace mode)**: in `replace` mode, hovering over any translated block or text node for ~280ms displays a lightweight Shadow DOM tooltip with the original text (dark-mode and viewport-clamped); hides cleanly on mouseout, scroll, click, `Esc`, or page restore.
- **Settings & sync integration**: added the "Show original text on hover in Replace mode" toggle (enabled by default) in Settings and included `hoverOriginal` in JSON export/import and Chrome Sync / WebDAV.
- **Updated READMEs**: documented hover-to-peek original text in features, settings reference, and Roadmap.

## v1.0.9 · 2026-12-06

### 中文（Chinese）

- **修复右键划词多段换行丢失**：`translate-selection` 优先读取页面内实时 `window.getSelection()`（保留段落换行），仅在选区已清空时回退使用 Chrome 右键菜单展平后的 `info.selectionText`。
- **修复深色模式划词语言下拉选项配色**：为 `.panel-lang option` 补充浅色/深色显式背景与文字颜色，解决 Windows/Linux 深色模式下原生下拉菜单文字对比度不足的问题。
- **修复 SPA 刷新横向 Flex 节点后还原丢失 `flexWrap`**：将原始 `flexWrap` 保存在元素自身属性上，避免动态续翻刷新旧译文后还原失效；`isLocalEndpoint` 新增兼容 `.local` 局域网 mDNS 地址（如 `mac-mini.local`、`unraid.local`）免填 API Key。
- **完善中英文 README 文档**：同步更新 v1.0.4–v1.0.9 的全部核心特性、16 分片缓存与 5 分片 Chrome Sync 说明、修正过期的模型路由缓存键描述，并补充 `tools/verify-unit.mjs` 单测命令与新设置项说明。

### English

- **Preserve newlines on context-menu selection translation**: `translate-selection` now prefers live `window.getSelection()` (preserving paragraph breaks) and falls back to Chrome's flattened `info.selectionText` only when selection is empty.
- **Fix dark-mode dropdown contrast in selection panel**: added explicit light/dark colors for `.panel-lang option` so native `<select>` popups stay readable on Windows/Linux dark mode.
- **Preserve original `flexWrap` across SPA refreshes & support `.local` LAN hosts**: stored `__sayaPrevFlexWrap` directly on the element so restore never loses original wrapping after SPA refresh; `isLocalEndpoint` now treats `.local` mDNS hostnames as local endpoints.
- **Updated English & Chinese READMEs**: documented all v1.0.4–v1.0.9 features, 16-bucket sharded cache, 5-shard Chrome Sync, corrected the outdated routing cache-key note, and added `tools/verify-unit.mjs` and newly exposed settings.

## v1.0.8 · 2026-12-06

### 中文（Chinese）

- **划词面板重译、临时切换语言与复制修复**：重译按钮新增 `bypassCache` 真正绕过旧缓存重新请求模型，且保持已拖拽后的面板位置；标题栏目标语言徽章升级为下拉框，支持临时切换目标语言即时重译；加载中自动禁用复制/重译按钮；HTTP 页面复制兜底 `<textarea>` 改为离屏定位，修复点击复制导致页面滚到底部的问题。
- **批量与单段代码围栏清理 & 部分成功保底缓存**：`parseBatchOutput` 与 `cleanupOutput` 自动剥离单一外层 Markdown 代码围栏，避免末段译文残留 ```` ``` ````；`translateBatchSafe` 将 `newlyTranslated` 缓存写入移至 `finally`，即使中途取消或后续逐段补齐失败也不丢失已付费译文。
- **横向 Flex 容器排版保护 & SPA 复用节点自动刷新**：双语模式下对 `display: flex`（横向）容器自动换行并让译文占满整行，还原时无损恢复 `flexWrap`；记录已译块原文，动态续翻检测到 SPA 复用节点正文变化时自动清理陈旧译文并重新翻译。
- **流式与视觉解析加固 & 设置页路由防跳动**：`readSseStream` 增加 `response.body` 空保护并消除 `</think>` 跨分片后的首行空行闪烁；`parseVisionResult` 兼容无开头标签的裸闭合 `</think>`；设置页编辑长度路由阈值时 `storage.onChanged` 不再覆写聚焦中的输入框。

### English

- **Selection panel Retry, quick language switcher & copy fix**: Retry now passes `bypassCache` for a fresh translation while preserving dragged panel position; upgraded the header language pill to a dropdown for one-off target language switching; disabled Copy/Retry while loading; fixed the HTTP fallback copy `<textarea>` scrolling the page to the bottom.
- **Outer code-fence stripping & partial batch cache preservation**: `parseBatchOutput` and `cleanupOutput` now unwrap single outer Markdown code fences to prevent trailing ```` ``` ````; `translateBatchSafe` writes `newlyTranslated` entries in `finally` so already-paid translations are cached even on partial failure or cancellation.
- **Row-flex layout protection & SPA reused-node refresh**: bilingual mode wraps row-flex containers with `flex-basis: 100%` (cleanly restored on restore); dynamic translation detects when SPAs reuse translated DOM nodes with new text and automatically replaces stale translations.
- **Stream/vision hardening & options input stability**: guarded null `response.body` and trimmed post-`</think>` leading newlines in `readSseStream`; stripped bare closing `</think>` in `parseVisionResult`; prevented `storage.onChanged` from overwriting focused routing threshold inputs.

## v1.0.7 · 2026-12-06

### 中文（Chinese）

- **修复英文目标语言误跳过拉丁字母外语**：移除 `isAlreadyTargetLang` 的纯拉丁占比分支，修复目标语言设为 `English` 时法/德/西/意/葡/印尼语页面被误判跳过的问题。
- **修复非流式并发去重取消不中止请求**：`inflightSingles` 改为引用计数 + 共享 `AbortController`，当全部调用方取消或页面还原时立即中断底层 `fetch`，避免后台继续消耗 Token。
- **修复图片滚动回流抖动与 OSS 图片误拒**：`applyBoxPosition` 缓存底板尺寸跳过无变化时的 `fitBoxFontSize` 强制同步回流；`loadImageForVision` 放行 `application/octet-stream` 图片交由解码校验，并增强 `normalizeBox` 兼容 `bbox_2d` 两点式、`{x1,y1,x2,y2}` 与 `0~1000` 坐标系。
- **推理模型、代理与端点兼容加固**：`isReasoningModel` 兼容 Ollama 冒号标签（如 `deepseek-r1:7b`、`qwq:32b`）；`normalizeEndpoint` 与 `modelsEndpoint` 改用 `URL` 解析保留 `?api-version=` 等查询参数；兼容数组形式 `message.content` 及无开头 `<think>` 的裸闭合 `</think>` 思考块。
- **Chrome Sync 分片扩容、设置项补齐与划词面板交互升级**：Chrome Sync 拆出独立 `sayaSyncGlossary` 分片（5 分片，向后兼容旧 4 分片）扩容术语表；设置页开放「划词流式输出」与「图片底板不透明度」控件，并补充供应商地址协议校验；划词面板支持标题栏拖拽与一键重译。

### English

- **Fix Latin-script pages skipped when target is English**: removed the ASCII-Latin ratio branch in `isAlreadyTargetLang` so French/German/Spanish/Indonesian pages are no longer skipped when translating to English.
- **Properly abort deduplicated in-flight requests**: added ref-counted `AbortController` to `inflightSingles` so cancelling all callers immediately aborts the underlying `fetch`.
- **Eliminate image scroll layout thrashing & broaden vision compatibility**: cached fitted box dimensions in `applyBoxPosition`; allowed `application/octet-stream` images in `loadImageForVision`; extended `normalizeBox` to support `bbox_2d` two-point coordinates, `{x1,y1,x2,y2}`, and `0~1000` normalized boxes.
- **Reasoning models, proxy responses & query-string endpoints**: `isReasoningModel` now recognizes Ollama colon tags (`deepseek-r1:7b`, `qwq:32b`); `normalizeEndpoint` and `modelsEndpoint` preserve URL query strings (e.g. Azure `api-version`); added array `message.content` extraction and bare closing `</think>` stripping.
- **Chrome Sync glossary shard, settings controls & draggable panel**: split `sayaSyncGlossary` into a dedicated 5th Chrome Sync shard (backward-compatible with 4-shard backups); exposed `stream` and `imageOverlayOpacity` in Settings with URL protocol validation; made the selection panel draggable with a one-click Retry button.

## v1.0.6 · 2026-12-06

### 中文（Chinese）

- **修复图片译文底板无法隐藏与排版优化**：新增 `.saya-image-box.saya-hidden`（`display: none !important`）解决底板滚出裁剪区或卸载后无法隐藏的问题；按底板面积与译文长度自适应收缩字号防止多行截断；支持同 URL 多张图片复用单次翻译结果，并支持同源 `blob:` 图片在页面侧转码送翻。
- **修复直接替换模式误删块内交互与媒体元素**：`replace` 模式除链接外，对包含 `<img>`/`<svg>`/`<button>`/`<input>`/`<video>` 等非文本行内元素的块也降级为原地 TextNode 替换，不再把按钮或图片替换消失。
- **修复批量 `<think>` 前导空白与局部重试重复请求**：`parseBatchOutput` 允许 `<think>` 前带换行/空白，防止推理思考块污染段落解析；`translateBatchSafe` 重试与降级仅重跑未译段落，避免重复扣费；逐段兜底改为延迟落盘，消除 4MB 缓存连续刷盘风暴；新增非流式单段请求并发去重，并兼容流式 `delta.reasoning` 思考字段。
- **16 分片译文缓存**：`cache.js` 按哈希拆分为 16 个分片桶，落盘时只写脏桶并自动迁移旧版单键缓存，大幅降低磁盘写入开销。
- **修复路径规则尾部斜杠匹配与实时生效**：`matchSite` 兼容带尾部 `/` 与查询参数的 URL（粘贴 `https://example.com/docs/` 进规则不再漏拦）；设置页新增禁用规则后已打开标签页即时还原停用；动态续翻开关支持在已翻译页面热重启。
- **MV3 全局保活与现代站点增强**：20s 保活心跳统一覆盖文本、整页与图片翻译请求；新增目标语言启发式跳过减少双语站重复翻译；支持穿透开放 Shadow DOM（Web Components）；修复 Popup 按钮 `flash()` 覆盖图标与 i18n 子节点的问题。

### English

- **Fix image overlay hiding & typography**: added `.saya-image-box.saya-hidden` (`display: none !important`) so clipped/detached image overlays hide properly; added adaptive font sizing to prevent multi-line clipping; reused results across duplicate image URLs and added client-side canvas conversion for same-origin `blob:` images.
- **Preserve media/interactive elements in replace mode**: `replace` mode now falls back to in-place TextNode updates for blocks containing `<img>`, `<svg>`, `<button>`, `<input>`, `<video>`, etc., preventing icons and controls from disappearing.
- **Fix batch `<think>` whitespace, retry duplication & flush storm**: `parseBatchOutput` strips `<think>` blocks even with leading newlines; `translateBatchSafe` retries/falls back only on untranslated segments; `fillIndividually` defers cache flushes to the batch boundary; added in-flight dedup for non-streaming single requests and support for `delta.reasoning`.
- **16-bucket sharded translation cache**: `cache.js` now shards storage across 16 buckets, flushing only dirty buckets while seamlessly migrating legacy single-key caches.
- **Fix path rule trailing-slash matching & live updates**: `matchSite` now matches URLs with trailing slashes and query strings; newly added `blockSites` take effect immediately on open tabs; toggling `dynamicTranslate` back on restarts the observer on already-translated pages.
- **Global MV3 heartbeat & modern-web support**: extended the 20s heartbeat to text, page, and image translations; added target-language heuristic skipping; added open Shadow DOM traversal; fixed Popup `flash()` wiping button icon and i18n spans.

## v1.0.5 · 2026-12-06

### 中文（Chinese）

- **修复动态续翻误翻代码块与编辑器**：`collectTranslationUnits` 局部扫描前校验祖先链，阻止把 `<pre><code>`（动态语法高亮）、`contenteditable`、`.notranslate`、`[translate="no"]` 内新增的子节点误当普通文本翻译。
- **修复多段引号译文截断**：`cleanupOutput` 仅在整段译文被唯一一对首尾引号完整包裹时才剥离，不再破坏「“你好”，他说，“再见”」或 `"foo" and "bar"` 这类多段引用。
- **性能与流式体验加固**：`hasBlockDescendant` 增加 `WeakMap` 记忆化，深层嵌套 DOM 遍历从 $O(\text{depth} \times N)$ 降为 $O(N)$；收窄动态显隐点击监听，不再因点击普通按钮扫全页；`readSseStream` 流式过滤 `<think>...</think>` 思考过程（兼容 Ollama/llama.cpp/vLLM 等本地推理模型），并及时释放 `reader`、停止多余 `rawText` 拼接。
- **划词定位与替换模式优化**：快捷键（`Alt+T`）或右键划词前实时读取当前选区坐标，修复面板弹在旧位置的问题；直接替换模式对单 TextNode 块原地改写 `nodeValue`，避免搬移节点导致 React/Vue 卸载报错。
- **MV3 保活、批量容错与深色模式**：整页批量翻译增加 20s 后台心跳帧防止慢模型场景下 Service Worker 提前休眠；`parseBatchOutput` 兼容 `<<< 1 >>>` 与 `**<<<1>>>**`；Popup、设置页与关于页全面适配系统深色模式。

### English

- **Prevent dynamic translation inside code blocks & editors**: `collectTranslationUnits` now checks ancestor skip rules (`<pre><code>`, `contenteditable`, `.notranslate`, `[translate="no"]`) before scanning dynamically inserted roots.
- **Fix multi-quote truncation**: `cleanupOutput` only strips outer quotes when a single quote pair wraps the entire string, preserving multi-quote sentences like `"foo" and "bar"`.
- **DOM performance & streaming `<think>` filter**: memoized `hasBlockDescendant` with `WeakMap` ($O(N)$ on deeply nested React/Tailwind DOMs); narrowed reveal-click scanning to explicit tab/disclosure triggers; added streaming `<think>...</think>` filtering in `readSseStream` (for Ollama/llama.cpp/vLLM reasoning models) plus proper reader cleanup.
- **Selection panel positioning & SPA-safe replace mode**: `translateSelection` refreshes selection bounds live for `Alt+T` and context-menu triggers; `replace` mode updates single-TextNode blocks in place to avoid React/Vue `removeChild` errors.
- **MV3 heartbeat, batch tolerance & dark mode**: added 20s heartbeat frames during long batch translations to keep MV3 Service Worker alive; `parseBatchOutput` tolerates spaced/bold `<<<n>>>` markers; added dark mode (`prefers-color-scheme: dark`) across Popup, Options, and About pages.

## v1.0.4 · 2026-12-06

### 中文（Chinese）

- **修复动态续翻跨模块崩溃**：`content-page.js` 导出 `stopDynamicObserver` 到 `window.__saya`，修复在设置页关闭动态续翻时 `content-core.js` 抛出 `ReferenceError` 且观察器无法停止的问题。
- **缓存真 LRU 与去击穿**：`cacheKey` 移除 `stream`/`timeoutMs`/`modelRouting`/`apiKey`，解决批处理兜底逐段翻译与划词/输入框之间的缓存击穿；`cache.get()` 命中刷新访问时间实现真正 LRU，并串行化落盘队列避免并发写入覆盖。
- **低覆盖告警准确化**：仅在逐段补齐后仍存在未译段落时才上报低覆盖告警，并合并到整页完成 Toast 展示，避免补齐成功误报或被进度提示瞬间覆盖。
- **视觉解析与推理模型加固**：`parseVisionResult` 解析前剥离 `<think>` 块且不被前言示例数组提前截断；`isReasoningModel` 兼容带厂商前缀的模型名（如 `openai/o3-mini`、`deepseek-ai/DeepSeek-R1`、`Qwen/QwQ-32B`）。
- **交互与边界优化**：Popup 在页面已翻译时支持一键「重新翻译」；图片译文底板支持 `object-fit` 实际绘制框与祖先滚动容器裁剪；动态续翻补充 `<details>` / Tab 显隐切换低频补扫；修复 WebDAV 带查询参数 URL 拼接以及选项页 `beforeunload` / 跨标签页规则同步。
- **沙箱自检加固**：`tools/verify.mjs` 新增 4 个内容脚本的最小浏览器沙箱运行检查，提前捕获跨 IIFE 未定义引用。

### English

- **Fix dynamic observer cross-module crash**: exported `stopDynamicObserver` onto `window.__saya` from `content-page.js`, fixing an uncaught `ReferenceError` in `content-core.js` when toggling dynamic translation off.
- **True LRU cache & hit consistency**: dropped `stream`, `timeoutMs`, `modelRouting`, and `apiKey` from `cacheKey` to prevent cache misses between batch fallback, selection, and input translation; `cache.get()` now refreshes access timestamps for true LRU, and disk flushes are serialized.
- **Accurate low-coverage alerts**: low-coverage warnings now fire only when segments remain untranslated after individual fallback retries, and are merged into the completion toast so progress toasts no longer overwrite them.
- **Vision parsing & reasoning model detection**: `parseVisionResult` strips `<think>` blocks and ignores stray coordinate arrays in prose before the real JSON; `isReasoningModel` now supports provider-prefixed names (`openai/o3-mini`, `deepseek-ai/DeepSeek-R1`, `Qwen/QwQ-32B`).
- **UX & edge-case improvements**: one-click "Re-translate" in Popup on already-translated pages; `object-fit` box alignment and ancestor scroll-container clipping for image overlays; `<details>` / tab reveal scanning in dynamic translation; fixed WebDAV URLs with query strings and Options `beforeunload` / cross-tab rule sync.
- **Sandbox verification**: `tools/verify.mjs` now executes all 4 split content scripts in a minimal VM sandbox to catch cross-IIFE reference errors in CI.

## v1.0.3 · 2026-12-06

### 中文（Chinese）

- **纯函数单测**：新增 `tools/verify-unit.mjs`（54 项断言），覆盖路由/切批/解析/供应商-模型清理/导入导出/缓存键等纯逻辑；CI 发布自检也会跑它。
- **缓存读写优化**：缓存只在真正超限时才做条数/字节淘汰（按最旧删除），避免每次写入都排序；并在冷加载时重建字节计数。
- **低覆盖告警**：批量响应覆盖不足时，页面会 Toast 提示「部分段落重试后仍未完成」（此前只在控制台警告）。
- **选项页更稳**：持久化时若规则/路由表单的关键控件缺失，则不再从 DOM 补齐，避免导入/同步时覆盖新规则。
- **代码清理**：删除 content-core 里未使用的 `S.applySharedSettings` 导出（仍保留内部用法）。

### English

- **Unit tests**: new `tools/verify-unit.mjs` (54 assertions) covering routing/batch splitting/output parsing/provider-model pruning/import-export/cache keys; CI release checks now run it too.
- **Cache efficiency**: eviction (count + byte LRU) only runs when the cache actually exceeds limits, instead of sorting on every write; byte counter is rebuilt on cold load.
- **Low-coverage toast**: incomplete batch coverage now surfaces a page-level toast ("some segments were skipped") instead of a console-only warning.
- **Options page robustness**: persist() skips the DOM-fill fallback when a rule/routing control is missing, so imports/syncs can't overwrite fresh rules with empty values.
- **Cleanup**: removed the unused `S.applySharedSettings` namespace export (still used internally).

## v1.0.2 · 2026-12-06

### 中文（Chinese）

- **内容脚本拆分**：`content.js`（1849 行）拆成 `content-core.js`（常量/共享状态/设置加载/长连接）、`content-ui.js`（划词气泡/面板 UI/输入框翻译）、`content-images.js`（图片翻译与底板）、`content-page.js`（整页翻译/动态续翻/还原/启动）。零构建，四个 classic script 通过 `window.__saya` 共享运行时。
- **缓存健壮性**：缓存键新增 API Key、temperature、timeoutMs、stream、modelRouting（换模型/路由/采样参数后旧缓存自然失效）；并新增 4MB 字节上限（先按条数再按最旧字节 LRU 淘汰），不再只按条数清理。
- **按长度路由**：路由时校验 short/long 模型 ID 仍存在（删除模型后立即清掉失效引用）。
- **批量翻译**：模型返回覆盖不足时输出警告并逐段补齐（原先静默回退）。
- **发布**：GitHub Release 正文自动附上中英文 changelog（CI 从本文件提取最新版本）。
- **文档**：README 同步目录结构、内容脚本拆分说明与按长度路由示例（中英文）。

### English

- **Content script split**: `content.js` (1,849 lines) split into `content-core.js` (constants/shared state/settings/port), `content-ui.js` (selection bubble/panel UI/input translate), `content-images.js` (image translation & overlays) and `content-page.js` (page translation/dynamic continuation/restore/boot). Zero build: four classic scripts share a runtime via `window.__saya`.
- **Cache robustness**: cache key now includes API key, temperature, timeoutMs, stream and modelRouting (switching model/routing/sampling makes old cache entries invalid); added a 4 MB byte cap (LRU-by-age) in addition to the entry-count cap.
- **Length-based routing**: routing now validates that short/long model IDs still exist (deleted models are dropped immediately).
- **Batch translation**: warns and fills missing segments individually when the model returns incomplete coverage (previously fell back silently).
- **Release**: GitHub Release bodies now embed the bilingual changelog (CI extracts the latest version from this file).
- **Docs**: README structure, split script docs and routing examples (zh/en).

## v1.0.1 · 2026-12-06

### 中文（Chinese）

- **模型路由**：按段落长度（短/中/长三段式，可只配短或长）自动选择不同模型（CJK 加权计数可选）。
- **配置导入导出**：一键导出/导入 JSON 配置（默认剥离 API Key，可选保留）。
- **账号同步**：可选的 WebDAV / Chrome 账号同步，把多模型配置带到其他设备。

### English

- **Model routing**: per-paragraph-length (short/medium/long, two-tier supported) automatic model selection (optional CJK weighted count).
- **Config import/export**: one-click JSON export/import (API keys stripped by default, optional to keep).
- **Account sync**: optional WebDAV / Chrome account sync to carry multi-model config across devices.
