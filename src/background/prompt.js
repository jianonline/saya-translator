/**
 * 提示词模板。所有「怎么翻译」的规则都集中在这里，
 * 想换风格（例如更口语、保留 Markdown、日式轻小说腔）只改这个文件。
 */

function formatGlossary(glossary) {
  const lines = String(glossary || '')
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) return '';
  return lines.map((line) => {
    // 优先按 "=" 与 "->/→" 拆分，避免误把原文中的冒号（如 std::vector、URL）当成分隔符
    let formatted;
    if (line.includes('=')) {
      formatted = line.replace(/\s*=\s*/, ' → ');
    } else if (/\s*(?:->|→)\s*/.test(line)) {
      formatted = line.replace(/\s*(?:->|→)\s*/, ' → ');
    } else {
      formatted = line.replace(/\s*[:：]\s*/, ' → ');
    }
    return '- ' + formatted;
  }).join('\n');
}

/** 单段翻译的 system prompt */
export function buildSystemPrompt(settings) {
  const target = settings.targetLang || '简体中文';
  const source = settings.sourceLang && settings.sourceLang !== '自动识别'
    ? `源语言可能是 ${settings.sourceLang}，若判断不符请以实际内容为准。`
    : '源语言请自动判断。';
  const glossary = formatGlossary(settings.glossary);
  const extra = String(settings.extraPrompt || '').trim();

  return [
    `你是一名专业翻译。把用户给出的内容翻译成${target}。${source}`,
    '',
    '规则：',
    '1. 只输出译文本身：不要解释、不要加引号、不要写「译文：」。',
    '2. 保留原文的段落与换行；代码、命令、URL、邮箱、变量名、文件路径原样保留。',
    '3. 忠实于原意，语气贴近原文，既不逐字硬译，也不过度发挥。',
    '4. 原文中的人名、品牌名、专有名词按通行译法处理；没有通行译法就保留原文。',
    glossary ? `5. 术语必须按下面的对照表统一：\n${glossary}` : '',
    extra ? `补充要求：${extra}` : '',
  ]
    .filter(Boolean)
    .join('\n');
}

/** 批量翻译的 system prompt：约定 <<<序号>>> 输出格式，避免与正文中的 [1] 脚注冲突 */
export function buildBatchPrompt(settings, count) {
  return [
    buildSystemPrompt(settings),
    '',
    `这次是批量翻译，共 ${count} 段，每段以 <<<序号>>> 开头。请严格按同样格式输出：`,
    '<<<1>>> 第一段译文',
    '<<<2>>> 第二段译文',
    '',
    '要求：序号必须与输入一一对应；不要合并、拆分或跳过任何一段；不要输出原文；不要添加说明或空行。',
  ].join('\n');
}
