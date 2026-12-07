/**
 * 唯一的默认设置来源。
 * background / popup / options 都从这里取，避免多份默认值各自漂移。
 *
 * 2026-12-02 起设置分成两层：
 *   providers（供应商：地址 + 密钥）
 *   models   （模型：供应商 + 模型名 + 是否支持视觉）
 * 翻译时用的永远是「当前选中的模型」，它的供应商信息由此推出。
 */

export const SETTINGS_KEY = 'settings';

/** 内置供应商，用户可改可删 */
export const DEFAULT_PROVIDERS = [
  {
    id: 'p-deepseek',
    label: 'DeepSeek',
    apiBaseUrl: 'https://api.deepseek.com/v1',
    apiKey: '',
  },
];

/** 内置模型，用户可改可删 */
export const DEFAULT_MODELS = [
  {
    id: 'm-deepseek-chat',
    label: 'DeepSeek Chat',
    providerId: 'p-deepseek',
    model: 'deepseek-chat',
    vision: false,
  },
];

export const DEFAULT_SETTINGS = {
  // —— 模型配置 ——
  providers: DEFAULT_PROVIDERS,
  models: DEFAULT_MODELS,
  activeModelId: 'm-deepseek-chat',
  temperature: 0.2,
  timeoutMs: 60000,
  stream: true,

  // —— 按段落长度自动路由 ——
  modelRouting: {
    enabled: false,
    metric: 'weighted_chars', // weighted_chars=CJK加权字符数 | chars=纯字符数
    shortMaxLength: 120,      // <= 此长度走短段落模型
    longMinLength: 600,       // >= 此长度走长段落模型；中间走当前模型
    shortModelId: '',         // 空表示跟随当前模型
    longModelId: '',          // 空表示跟随当前模型
  },

  // —— 翻译行为 ——
  targetLang: '简体中文',
  sourceLang: '自动识别',
  displayMode: 'bilingual', // bilingual=双语对照 | replace=直接替换
  hoverOriginal: true,      // 直接替换模式下鼠标悬停显示原文对照
  subtitleTranslate: true,  // YouTube 视频双语字幕翻译
  subtitleMode: 'bilingual',// bilingual=双语对照 | replace=隐藏原生字幕仅看译文
  autoBubble: true,         // 划词后自动出现「译」气泡
  inputTranslate: true,     // 输入框 / 评论框内按 Alt+Enter 翻译
  inputTargetLang: 'English', // 输入框翻译目标语言（空字符串表示跟随目标语言）
  glossary: '',             // 每行一条：原文=译文
  extraPrompt: '',          // 追加到 system prompt 的自定义要求

  // —— 图片翻译 ——
  imageTranslate: false,    // 整页翻译时是否顺带翻译图片里的文字
  imageModelId: '',         // 独立视觉模型 id（空字符串表示跟随当前模型）
  imageMaxPerPage: 12,      // 每次最多处理多少张图
  imageMinSide: 80,         // 小于这个像素的图（图标）直接跳过
  imageOverlayOpacity: 0.92,// 覆盖译文底板的不透明度

  // —— 整页翻译 ——
  dynamicTranslate: true,   // 整页翻译后自动翻译动态加载的新内容
  chunkSize: 1200,          // 每次请求合并的最大字符数
  concurrency: 3,           // 并发请求数

  // —— 站点与语言规则 ——
  rules: {
    blockSites: [],         // 完全不运行
    autoSites: [],          // 进入即自动翻译整页
    alwaysLangs: [],        // 页面语言命中则自动翻译
    neverLangs: [],         // 页面语言命中则永不自动翻译
  },

  // —— 缓存 ——
  cacheEnabled: true,
  maxCacheEntries: 2000,
};
