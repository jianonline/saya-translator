# Changelog · 更新日志

中英文双语。每一条都对应一次发布的完整内容。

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
