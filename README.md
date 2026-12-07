# Saya Translate · AI Translator

**English** | [简体中文](README.zh-CN.md)

> A zero-build, zero-dependency Chrome MV3 extension for **selection translation, bilingual full-page translation, and image text translation**, powered by any **OpenAI-compatible** LLM API with **multi-provider / multi-model switching**.
> No build step, no telemetry, no relay server — clone and load directly into Chrome.

---

## Features

- **Selection Translation**: Highlight text to show a floating translate bubble; click to open a draggable panel with streaming output, in-panel target language switching, and one-click **Retry** (bypasses cache for a fresh translation).
- **Input / Comment Box Translation (`Alt+Enter`)**: Press `Alt+Enter` inside any `<input>`, `<textarea>`, or `contenteditable` editor (GitHub, X, Reddit, Gmail, Slack, etc.) to translate the selected text or full input in place with an independent target language (default `English`) and native `Ctrl/⌘+Z` undo support.
- **Block-Level Full-Page & Dynamic Translation**: Translates whole paragraphs/blocks (`<p>`, `<li>`, headings, table cells, etc.) while preserving inline `<a>`/`<strong>`/`<code>` context and traversing open Shadow DOM (Web Components). Bilingual mode appends a clean accent-bar block (SPA-safe for React/Vue, wraps row-flex containers automatically, keeps single-link headings clickable, and refreshes stale translations when SPAs reuse DOM nodes); replace mode preserves links and media/interactive elements (`<img>`, `<svg>`, `<button>`, `<input>`, `<video>`) via in-place `TextNode` updates and restores multi-node blocks via `DocumentFragment`. Includes CJK target-language heuristic skipping to avoid redundant translation on bilingual sites.
- **Smart Batching, Dedup & MV3 Keepalive**: Merges page segments by character budget and runs batches concurrently, with ref-counted in-flight dedup for non-streaming single requests (cancelling all callers aborts the underlying `fetch` immediately) and a global 20s MV3 Service Worker heartbeat across text, page, and image translations.
- **Automatic Fallback & Partial Cache Preservation**: Missing or failed batch segments fall back individually without re-translating already-succeeded items; already-paid segments are written to cache even if a batch is cancelled mid-way; strips outer Markdown code fences automatically.
- **16-Bucket Sharded Local Cache**: Shards up to 2,000 entries / 4 MB (true LRU) across 16 buckets in `chrome.storage.local`, flushing only dirty buckets; invalidates on model, endpoint, language, glossary, or extra-prompt changes without thrashing when toggling streaming, timeout, or routing thresholds.
- **Any OpenAI-Compatible API**: Works with DeepSeek, OpenAI, Azure OpenAI (preserves query strings like `?api-version=`), SiliconFlow, OpenRouter, or local servers like llama.cpp, Ollama, and LM Studio (including `.local` mDNS LAN hosts without requiring an API key).
- **Reasoning Model Friendly**: Automatically omits `temperature` for reasoning models (`o1`/`o3`/`o4`/`gpt-5`/`deepseek-reasoner`/`deepseek-r1`/`qwq`, including provider prefixes and Ollama colon tags like `deepseek-r1:7b`), keeps connections alive with a thinking indicator during `reasoning_content` / `reasoning`, and strips streaming `<think>` blocks as well as bare closing `</think>` tags.
- **Multi-Provider & Multi-Model**: Manage providers (base URL + API key) and models separately; switch active models anytime from the toolbar popup.
- **Automatic Model Routing by Paragraph Length**: Route short paragraphs to a fast/lightweight model, medium paragraphs to the active model, and long paragraphs to a stronger model (supports CJK-weighted or plain character length, per-model batch bucketing, and automatic fallback to the active model on error).
- **Auto-Fetch Model List**: Click **Fetch models** after entering a provider URL/key to pull available IDs from `/models`, or type any model name manually.
- **Site & Language Rules**: Configure blocked sites (completely disabled, applied immediately to open tabs when updated), auto-translate sites, always-translate languages, and never-auto-translate languages (suppresses auto-translation while keeping manual translation available); path rules match URLs with trailing slashes and query strings.
- **YouTube Bilingual Subtitles**: Observes YouTube's native caption track (`.ytp-caption-segment`) across both `youtube.com` and embedded iframes with responsive font sizing, overlap avoidance, ad/Shorts guards, a 500-entry session LRU cache, and an in-player toggle button (left-click to toggle on/off; right-click or `Alt+click` to switch between **Bilingual** and **Translation only**).
- **Bilingual PDF Translation & Reader**: Zero-dependency, 100% local PDF text extractor (`DecompressionStream` FlateDecode, `/ObjStm`, `/ToUnicode` CMap, Form XObjects, two-column academic reading-order reordering) with an integrated bilingual reader supporting local `.pdf` drag-and-drop, online PDF URLs, automatic header/footer/page-number skipping, instant local cache restore (on open or language/model switch), side-by-side / bilingual / translation-only views, `Enter`/`Shift+Enter` search stepping, print/save-PDF, and **Export Bilingual Markdown**.
- **Image Text Translation** *(optional)*: Detects text inside `<img>` elements (including same-origin `blob:` images and `octet-stream` CDNs) via a vision-capable model, reusing results across duplicate image URLs, aligning overlays to `object-fit` bounds with scroll-container clipping and adaptive font sizing, and supporting `bbox_2d` two-point and `0~1000` normalized coordinates.
- **Code-Safe & Shadow DOM Isolated**: Extension UI lives inside a Shadow DOM with full dark-mode support across Popup, Options, and About; page and dynamic traversal skip `<pre>`, `<code>`, `contenteditable`, `<svg>`, `<math>`, `[translate="no"]`, and `.notranslate`.
- **Instant Fallback Injection**: Triggering via popup, context menu, or shortcuts automatically injects the content script into already-open tabs via `chrome.scripting` — no page reload required after install.
- **Multi-Language UI**: Follows the browser UI language (`zh_CN` and `en` bundled; other locales fall back to English), and picks a sensible default target language on first install.
- **Backup & Multi-Device Sync**: Export/import settings as JSON, push/pull via 5-shard Chrome Sync (`chrome.storage.sync`, with a dedicated glossary shard), or sync directly to any WebDAV server (Jianguoyun, Nextcloud, Synology, Unraid, etc., with read-only **Test connection**), with an optional toggle to include/exclude API keys (local keys are automatically preserved when importing or pulling key-stripped configs).
- **Privacy First**: API keys stay in `chrome.storage.local` (and are excluded from exports/sync by default); requests go directly from your browser to the endpoint you configure.

## Quick Start

No Node.js, npm, or build step required.

1. Open Chrome and navigate to `chrome://extensions`
2. Enable **Developer mode** (top right)
3. Click **Load unpacked** and select the repository root (the folder containing `manifest.json`)
4. Click the extension icon → ⚙ **Settings** → add a **Provider** (base URL + API key) → add/select a **Model** (check **Vision** if it supports images) → click **Test connection**
5. Select text on any webpage and click the floating translate bubble

Use the model dropdown at the top of the popup to switch models anytime; changes take effect on the next translation.

### Keyboard Shortcuts

Customize anytime at `chrome://extensions/shortcuts`:

| Shortcut | Action |
| --- | --- |
| `Alt + T` | Translate selected text |
| `Alt + Shift + T` | Translate / restore whole page |
| `Alt + Shift + I` | Translate text in page images |
| `Alt + Enter` | Translate active input / comment box in place |
| `Esc` | Close bubble/panel and cancel in-flight selection or input request |

Context menu entries are also provided for **Translate selection**, **Translate page**, **Translate images**, and **Restore original**.

## Endpoint Examples

> On first install only **DeepSeek** is built in (API key empty — fill in your own). Every other service below is an optional example; add it manually in Settings → Providers.

| Service | Base URL | Example Model |
| --- | --- | --- |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` |
| OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` |
| SiliconFlow | `https://api.siliconflow.cn/v1` | `Qwen/Qwen2.5-7B-Instruct` |
| Local llama.cpp | `http://127.0.0.1:8092/v1` | Alias set via `-a` or model filename |
| Ollama | `http://127.0.0.1:11434/v1` | `qwen2.5:7b`, `deepseek-r1:7b` |
| LM Studio | `http://127.0.0.1:1234/v1` | Loaded model identifier |

> Local & LAN endpoints (`localhost`, `127.0.0.1`, `192.168.x.x`, `10.x.x.x`, `172.16-31.x.x`, `*.local`) do not require an API key.
> Base URLs ending in `/v1`, full `/chat/completions` paths, and URLs with query strings (e.g. `?api-version=...`) are all supported.

### How Providers & Models Are Structured

```text
provider { label, apiBaseUrl, apiKey }
    └── model { label, providerId, model, vision }
                                 ▲
                           activeModelId
```

- One provider can host multiple models (shared key, different model IDs), or each model can use its own provider.
- Translations always resolve from `activeModelId`; switching models updates both the endpoint and model ID.
- `vision` marks multimodal capability — models without it will not receive image translation requests.
- Deleting a provider removes its child models and automatically falls back `activeModelId` to an available model.

### Model Routing (By Paragraph Length)

Optional two/three-tier routing: short paragraphs go to a cheap model, long
paragraphs to a stronger one, everything else to the active model. Enable it in
Settings → Auto model routing by length.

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

- `metric`: `weighted_chars` (CJK chars count as 2) or `chars`.
- `shortModelId` / `longModelId` left empty = follow the active model.
- IDs are re-validated on every load; deleted models are dropped automatically.
- Cache keys use the resolved `model` + `apiBaseUrl`: routing to a different model naturally uses its own cache entry, while tuning length thresholds does not invalidate existing cached translations.

## Project Structure

```text
saya-translator/
├── manifest.json              # MV3 manifest (localized via _locales)
├── icons/                     # 16/32/48/128 icons (generated by tools/make-icons.ps1)
├── _locales/                  # UI strings: zh_CN (default) / en (key-parity verified)
├── docs/                      # Landing page & privacy policy for GitHub Pages
├── store/                     # Chrome Web Store assets, listings & review justifications
├── src/
│   ├── background/            # Service Worker
│   │   ├── service-worker.js  #   Port routing, context menus, shortcuts, injection, 20s keepalive
│   │   ├── translator.js      #   Length-routed bucketing, batching, concurrency, dedup, fallback
│   │   ├── llm.js             #   OpenAI-compatible client (SSE, think filter & reasoning support)
│   │   ├── vision.js          #   Image pipeline: fetch → resize → vision LLM → box parsing
│   │   ├── prompt.js          #   Prompt templates
│   │   ├── cache.js           #   16-bucket sharded local cache (dirty-bucket flush & true LRU)
│   │   └── settings.js        #   Settings storage wrapper
│   ├── shared/
│   │   ├── defaults.js        # Single source of truth for default settings
│   │   ├── i18n.js            # t(), localizeDom(), browser language → default target lang
│   │   ├── rules.js           # Site & language rules engine
│   │   ├── routing.js         # Paragraph-length measurement & model routing rules
│   │   ├── sync.js            # JSON export/import, 5-shard Chrome Sync & WebDAV helpers
│   │   └── model-config.js    # Pure helpers for migration, resolution, and CRUD
│   ├── content/               # Content script
│   │   ├── content-core.js    #   Constants, shared state, settings, port plumbing
│   │   ├── content-ui.js      #   Bubble/draggable panel (Shadow DOM), selection & input translate
│   │   ├── content-images.js  #   Image translation, blob conversion, adaptive font & clipped overlays
│   │   ├── content-page.js    #   Block-level page translation, Shadow DOM, dynamic continuation, restore
│   │   └── content.css        #   Bilingual & image overlay styles
│   ├── popup/                 # Toolbar popup (ES module)
│   └── options/               # Options & About pages (ES module)
└── tools/
    ├── make-icons.ps1         # Regenerate extension icons
    ├── make-store-assets.ps1  # Regenerate Chrome Web Store promo assets
    ├── verify.mjs             # Zero-dep checks: syntax, sandbox, manifest refs, pure tests & i18n
    ├── verify-unit.mjs        # Pure-function unit tests (routing, batching, sharded cache, rules, sync)
    ├── verify-image.mjs       # Vision parser, box clamp & image loader tests
    └── pack.ps1               # Package store-ready zip
```

## Architecture & Data Flow

```text
Select text / Click "Translate page"
        │
        ▼
 content-*.js  ── long-lived port ──▶  service-worker.js
        ▲                                 │
        │  delta / progress / chunk       ├─ translator.js  (batch · concurrency · cache)
        └─────────────────────────────────┤                  │
                                          └─ llm.js  ──fetch──▶ Your LLM endpoint
```

- Content scripts communicate with the Service Worker over `chrome.runtime.connect`, supporting streaming `delta`, `progress`, and batched `chunk` updates.
- Closing a tab, refreshing, closing the panel, or pressing `Esc` triggers `AbortController.abort()` in the background so requests stop immediately.

### Image Translation Pipeline

```text
content-images.js  collects visible <img> (minSide filter, deduplicated, capped)
     │  sends URLs only
     ▼
service-worker.js  ── 2 workers ──▶ vision.js
                                     ├─ fetch image (omits cookies first; retries with credentials on 401/403)
                                     ├─ createImageBitmap + OffscreenCanvas (max side 1280px)
                                     ├─ JPEG base64 → vision LLM
                                     └─ parse {"texts":[{text,translation,box}]}
     ▲
     │  { type:'image', index, items, image }
content-images.js  overlays translated boxes at normalized coordinates (repositioned on scroll/resize)
```

- `box` uses normalized `0..1` coordinates relative to image dimensions; out-of-range values are clamped and zero-area boxes are discarded.
- SVG images are skipped cleanly; restoring the page removes all image overlays and scroll/resize listeners.

### Batch Protocol

In full-page mode, multiple segments are combined into a single prompt using collision-resistant markers:

```text
<<<1>>> First paragraph.
<<<2>>> Second paragraph.
```

The parser matches `<<<n>>>` (with `[n]` fallback if a model ignores the format), avoiding false splits on footnotes like `[1]` in articles or Wikipedia. Any missing segments automatically retry individually.

## Settings Reference

| Setting | Description |
| --- | --- |
| Active Model | The provider + model pair used for requests (also switchable in the popup) |
| Stream Output | Stream selection translations as tokens arrive (default on) |
| Auto Model Routing | Optional length-based routing (short `≤ N` / medium / long `≥ N`, CJK-weighted or plain chars) with automatic fallback to the active model |
| Max Chars per Batch | Character budget per batch request (default `1200`; lower for smaller models) |
| Concurrency | Number of parallel batch requests (default `3`; lower if rate-limited) |
| Display Mode | Bilingual (original + translation) or Replace |
| Dynamic Continuation | Auto-translate dynamically loaded feeds, comments, `<details>`, and tab panels after full-page translation (default on) |
| Input Box Translation | Enable `Alt+Enter` in-place translation inside input/comment boxes (default on) |
| Input Target Language | Target language for `Alt+Enter` input translation (default `English`, or follow page target language) |
| Glossary | One `source=target` entry per line, injected into the system prompt |
| Extra Prompt | Custom style/tone instructions appended to the system prompt |
| Translation Cache | 16-bucket sharded local cache (up to `2000` entries / `4 MB` true LRU); auto-invalidates on model/language/prompt changes |
| Image Translation | Translate text in `<img>` elements during full-page translation (supports a dedicated Vision model or following the active model) |
| Max Images / Page | Default `12` to control cost and rate limits |
| Min Image Side | Default `80px` to skip small icons |
| Overlay Opacity | Default `0.92` (`0.3`–`1.0`) for translated text boxes over images |
| Blocked Sites | One rule per line; extension stays completely off (applied live to open tabs) |
| Auto-Translate Sites | One rule per line; automatically translates full page on load |
| Always-Translate Languages | Auto-translate pages matching `<html lang>` (e.g. `en`, `ja`) |
| Never-Auto-Translate Languages | Suppresses auto-translation (overrides Auto-Translate Sites / Always-Translate), while keeping manual translation enabled |

## Rules Syntax

Rules are evaluated in priority order on page load:

1. **Blocked sites** → extension disabled completely (no UI or listeners)
2. **Never-auto-translate languages** → skips auto-translation (manual translation still works)
3. **Auto-translate sites** → automatically translates full page
4. **Always-translate languages** → automatically translates full page

| Pattern | Matches |
| --- | --- |
| `example.com` | Root domain and all subdomains (e.g. `news.example.com`) |
| `*.example.com` | Subdomains only (excludes `example.com`) |
| `example.com/docs/*` | Host + path glob (non-glob paths also match trailing `/` and query strings) |
| `127.0.0.1:8092` | Localhost / IP (port is ignored) |

Language codes accept `en`, `ja`, `zh-CN`, as well as Chinese names (e.g. `英语`, `日语`, `中文`), matched against `<html lang>`.

## Localization (i18n)

UI language follows the browser's locale automatically via `chrome.i18n` (`zh_CN` and `en` included; other locales fall back to `en`).

- Message catalogs live in `_locales/<lang>/messages.json` and are checked for key parity and placeholder validity by `tools/verify.mjs`.
- To add a new language, copy `_locales/en/messages.json` to `_locales/<locale>/messages.json` and translate the `message` values — no manifest edits needed.

## Development

Pure native ES modules — edit files and click the reload icon on `chrome://extensions`, **no build step required**.

```bash
# Self-check: ESM/classic syntax, sandbox load, manifest refs, pure-function & i18n checks (Node 18+)
node tools/verify.mjs

# Pure-function unit tests (routing, batching, sharded cache, rules, sync)
node tools/verify-unit.mjs

# Vision pipeline tests: JSON repair, box clamping, SVG/error handling
node tools/verify-image.mjs
```

Windows PowerShell helpers:

```powershell
# Regenerate icons
powershell -ExecutionPolicy Bypass -File tools\make-icons.ps1

# Build store-ready zip at dist/saya-translator.zip
powershell -ExecutionPolicy Bypass -File tools\pack.ps1
```

## Release (GitHub Actions)

Pushing a `v*` tag triggers [`.github/workflows/release.yml`](.github/workflows/release.yml):

```bash
git tag v1.0.0
git push origin v1.0.0
```

The workflow verifies that the tag matches `manifest.json`, runs both verification scripts, packages `saya-translator.zip` (and `saya-translator.crx` if `CRX_PRIVATE_KEY` is configured), generates `SHA256SUMS.txt`, and publishes a GitHub Release.

## Known Limitations

- Single paragraphs exceeding `chunkSize` are sent in their own request.
- In bilingual mode, appending a block element inside tightly constrained flex/grid containers may occasionally affect alignment; switch to **Replace** mode if needed.
- Image translation covers `<img>` (including `srcset`) only, not CSS background images or `<canvas>`, and uses an opaque overlay rather than inpainting.

## Roadmap

- [x] Multi-provider / multi-model switching
- [x] Image text translation
- [x] i18n: English & Simplified Chinese UI
- [x] MutationObserver + IntersectionObserver for dynamically loaded content
- [x] `Alt+Enter` translation inside input/comment boxes
- [x] Hover to peek original text (Replace mode)
- [x] Automatic model routing by paragraph length
- [x] Zero-dependency local PDF bilingual translation & Markdown export
- [x] Video subtitle (YouTube) bilingual translation

## Security & Privacy

- API keys are stored only in `chrome.storage.local` and sent directly to your configured endpoints.
- `host_permissions` uses `<all_urls>` because both target websites and user-configured LLM endpoints cannot be known in advance.
- No analytics, tracking, ads, or remote code. See [`docs/privacy.html`](docs/privacy.html) / [`store/privacy-policy.md`](store/privacy-policy.md).

## License

[MIT](LICENSE)
