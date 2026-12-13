import { requestDeepSeekJson } from "../recognizers/deepseek.js";
import {
  cleanCommentText,
  cleanPageText,
  sliceByCodePoints,
} from "../recognizers/page-context.js";
import { normalizeTitle } from "./title-normalize.js";
import { hasNumericRating, WATCH_MODES } from "./watching.js";

export const MIN_AI_REVIEW_PAGE_CONTEXT_CHARS = 200;
export const MAX_AI_REVIEW_PAGE_CONTEXT_CHARS = 12000;
export const DEFAULT_AI_REVIEW_PAGE_CONTEXT_CHARS = 2000;
const MAX_AI_REVIEW_COMMENTS = 40;
const COMMENT_BUDGET_SHARE_WHEN_COMBINED = 0.6;
const MIN_TRUNCATED_COMMENT_CHARS = 18;

export const REVIEW_AI_MODES = Object.freeze({
  SUGGEST: "suggest",
  POLISH: "polish",
});

export const REVIEW_AI_STYLES = Object.freeze({
  NATURAL: "natural",
  CONCISE: "concise",
  LITERARY: "literary",
  CRITICAL: "critical",
});

export const REVIEW_AI_LENGTHS = Object.freeze({
  SHORT: "short",
  MEDIUM: "medium",
  LONG: "long",
});

export const REVIEW_AI_STYLE_OPTIONS = Object.freeze([
  Object.freeze({
    id: REVIEW_AI_STYLES.NATURAL,
    label: "自然口语",
    guidance: "语气自然口语，像真实观众看完随手记下的短评，不端着、不客套",
  }),
  Object.freeze({
    id: REVIEW_AI_STYLES.CONCISE,
    label: "简短直白",
    guidance: "表达直白利落，少形容词、直奔核心感受",
  }),
  Object.freeze({
    id: REVIEW_AI_STYLES.LITERARY,
    label: "细腻书面",
    guidance: "用词偏细腻书面、有一点情绪余韵，但保持克制不矫情",
  }),
  Object.freeze({
    id: REVIEW_AI_STYLES.CRITICAL,
    label: "理性锐评",
    guidance: "偏重叙事、演出或节奏判断，观点明确克制，不情绪化吹捧",
  }),
]);

export const REVIEW_AI_LENGTH_OPTIONS = Object.freeze([
  Object.freeze({
    id: REVIEW_AI_LENGTHS.SHORT,
    label: "短句精简（约 15–40 字）",
    shortLabel: "短句精简",
    guidance: "严格控制字数，每条约 15–40 个汉字，一句话点透即可，不要写成多句段落",
    polishGuidance: "严格保持简短，尽量贴近或短于原句字数（优先约 15–50 字），不要扩写成小作文",
  }),
  Object.freeze({
    id: REVIEW_AI_LENGTHS.MEDIUM,
    label: "适中短评（约 40–80 字）",
    shortLabel: "适中短评",
    guidance: "每条控制在约 40–80 个汉字，1–2 句话说清印象，不要啰嗦铺垫",
    polishGuidance: "保持紧凑短评篇幅（约 40–80 字），理顺衔接即可，不要大幅拉长",
  }),
  Object.freeze({
    id: REVIEW_AI_LENGTHS.LONG,
    label: "稍作展开（约 80–130 字）",
    shortLabel: "稍作展开",
    guidance: "每条控制在约 80–130 个汉字，2–3 句话兼顾亮点与保留点，避免空话",
    polishGuidance: "可在忠实原意前提下顺滑补足过渡，整体控制在约 80–130 字，避免空洞堆砌",
  }),
]);

export const POLISH_QUICK_TWEAKS = Object.freeze([
  "更简短",
  "更口语",
  "更有文采",
  "更客观",
]);

export const AI_REVIEW_PLACEHOLDERS = Object.freeze([
  "{title}",
  "{season}",
  "{aliases}",
  "{progress}",
  "{rating}",
  "{summary}",
  "{characters}",
  "{actors}",
  "{staff}",
  "{tags}",
  "{comments}",
  "{pageText}",
  "{draft}",
  "{tweak}",
  "{style}",
  "{length}",
  "{count}",
  "{requirements}",
  "{extraInstruction}",
]);

export const DEFAULT_AI_REVIEW_SYSTEM_PROMPT =
  "你是克制的个人番剧短评助手。请用简短、自然、具体的中文协助用户起草或润色番剧短评。字数务必精简、不要啰嗦，也不要擅自扩写成小作文；少用“神作/天花板/视觉盛宴/扣人心弦/不容错过”等空洞套话，不使用 Markdown、序号或表情符号。涉及角色、声优或制作人员时须严格以提供的资料为准，未提供的不要编造。只输出合法 JSON。";

export const DEFAULT_AI_REVIEW_CONFIG = Object.freeze({
  enabled: true,
  autoSummarize: false,
  autoGenerateOnOpen: true,
  showSummary: true,
  style: REVIEW_AI_STYLES.NATURAL,
  length: REVIEW_AI_LENGTHS.SHORT,
  suggestionCount: 3,
  includeLexicon: true,
  includePageComments: true,
  includePageText: false,
  maxPageContextChars: DEFAULT_AI_REVIEW_PAGE_CONTEXT_CHARS,
  avoidSpoilers: true,
  extraInstruction: "",
  systemPrompt: "",
  suggestTemplate: "",
  polishTemplate: "",
});

const SUGGEST_JSON_CONTRACT =
  '仅输出合法 JSON，格式：{"summary":"一句话看点总结（不超过35字，无需总结时留空字符串）","suggestions":[{"angle":"2到6字角度标签","text":"简短评价正文"}]}';

const POLISH_JSON_CONTRACT =
  '仅输出合法 JSON，格式：{"revisions":[{"label":"2到6字版本标签","text":"润色后的短评正文","note":"不超过14字的改动说明"}]}';

function normalizePromptText(value, maxLength) {
  const normalized = String(value ?? "")
    .replace(/\r\n?/gu, "\n")
    .trim();
  if (!normalized) {
    return "";
  }
  const chars = [...normalized];
  return chars.length > maxLength
    ? chars.slice(0, maxLength).join("").trim()
    : normalized;
}

function cleanSingleLine(value, maxLength = 120) {
  const normalized = String(value ?? "")
    .replace(/\s+/gu, " ")
    .trim();
  if (!normalized) {
    return "";
  }
  const chars = [...normalized];
  return chars.length > maxLength
    ? `${chars.slice(0, maxLength).join("").trim()}…`
    : normalized;
}

function clampSuggestionCount(value) {
  const number = Number(value);
  if (!Number.isFinite(number)) {
    return DEFAULT_AI_REVIEW_CONFIG.suggestionCount;
  }
  return Math.min(5, Math.max(2, Math.round(number)));
}

export function clampPageContextChars(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number <= 0) {
    return DEFAULT_AI_REVIEW_PAGE_CONTEXT_CHARS;
  }
  return Math.min(
    MAX_AI_REVIEW_PAGE_CONTEXT_CHARS,
    Math.max(MIN_AI_REVIEW_PAGE_CONTEXT_CHARS, Math.round(number)),
  );
}

function codePointLength(value) {
  return [...String(value ?? "")].length;
}

function contextDedupeKey(value) {
  const text = String(value ?? "").trim();
  return normalizeTitle(text) || text.toLocaleLowerCase();
}

function packCommentsToBudget(rawComments, budget, maxCount = MAX_AI_REVIEW_COMMENTS) {
  if (budget <= 0 || maxCount <= 0) {
    return { comments: [], chars: 0 };
  }
  const seen = new Set();
  const comments = [];
  let usedChars = 0;
  for (const raw of Array.isArray(rawComments) ? rawComments : []) {
    const cleaned = cleanCommentText(raw, 240);
    const key = contextDedupeKey(cleaned);
    if (!cleaned || !key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    const length = codePointLength(cleaned);
    if (usedChars + length <= budget) {
      comments.push(cleaned);
      usedChars += length;
    } else {
      const remaining = budget - usedChars;
      if (remaining >= MIN_TRUNCATED_COMMENT_CHARS) {
        const clipped = sliceByCodePoints(cleaned, remaining, { ellipsis: true });
        if (clipped) {
          comments.push(clipped);
          usedChars += codePointLength(clipped);
        }
      }
      break;
    }
    if (comments.length >= maxCount) {
      break;
    }
  }
  return { comments, chars: usedChars };
}

function deduplicatePageTextAgainstComments(cleanedPageText, comments, budget) {
  if (!cleanedPageText || budget <= 0) {
    return { pageText: "", chars: 0 };
  }
  const commentKeySet = new Set();
  const commentKeyList = [];
  for (const comment of comments) {
    const key = contextDedupeKey(comment.replace(/…$/u, ""));
    if (key && !commentKeySet.has(key)) {
      commentKeySet.add(key);
      commentKeyList.push(key);
    }
  }
  const keptLines = [];
  for (const line of cleanedPageText.split("\n")) {
    const key = contextDedupeKey(line);
    if (!key) {
      continue;
    }
    if (commentKeySet.has(key)) {
      continue;
    }
    const overlapsComment = commentKeyList.some(
      (commentKey) =>
        (key.length >= 8 && commentKey.includes(key)) ||
        (commentKey.length >= 10 &&
          key.includes(commentKey) &&
          key.length <= commentKey.length + 24),
    );
    if (overlapsComment) {
      continue;
    }
    keptLines.push(line);
  }
  if (keptLines.length === 0) {
    return { pageText: "", chars: 0 };
  }
  const pageText = sliceByCodePoints(keptLines.join("\n"), budget, { ellipsis: true });
  return { pageText, chars: codePointLength(pageText) };
}

export function summarizeReviewAiContext(snapshot) {
  const commentCount = Array.isArray(snapshot?.comments) ? snapshot.comments.length : 0;
  const commentChars = Number.isFinite(Number(snapshot?.commentChars))
    ? Math.max(0, Math.round(Number(snapshot.commentChars)))
    : (Array.isArray(snapshot?.comments)
        ? snapshot.comments.reduce((sum, entry) => sum + codePointLength(entry), 0)
        : 0);
  const pageTextChars = Number.isFinite(Number(snapshot?.pageTextChars))
    ? Math.max(0, Math.round(Number(snapshot.pageTextChars)))
    : codePointLength(snapshot?.pageText ?? "");
  return {
    commentCount,
    commentChars,
    pageTextChars,
    totalChars: commentChars + pageTextChars,
  };
}

export function normalizeAiReviewConfig(value) {
  const input = value && typeof value === "object" ? value : {};
  const boolOrDefault = (key) =>
    input[key] === undefined ? DEFAULT_AI_REVIEW_CONFIG[key] : Boolean(input[key]);

  const style = Object.values(REVIEW_AI_STYLES).includes(input.style)
    ? input.style
    : DEFAULT_AI_REVIEW_CONFIG.style;
  const length = Object.values(REVIEW_AI_LENGTHS).includes(input.length)
    ? input.length
    : DEFAULT_AI_REVIEW_CONFIG.length;

  return {
    enabled: boolOrDefault("enabled"),
    autoSummarize: boolOrDefault("autoSummarize"),
    autoGenerateOnOpen: boolOrDefault("autoGenerateOnOpen"),
    showSummary: boolOrDefault("showSummary"),
    style,
    length,
    suggestionCount: clampSuggestionCount(input.suggestionCount),
    includeLexicon: boolOrDefault("includeLexicon"),
    includePageComments: boolOrDefault("includePageComments"),
    includePageText: boolOrDefault("includePageText"),
    maxPageContextChars: clampPageContextChars(input.maxPageContextChars),
    avoidSpoilers: boolOrDefault("avoidSpoilers"),
    extraInstruction: normalizePromptText(input.extraInstruction, 400),
    systemPrompt: normalizePromptText(input.systemPrompt, 1600),
    suggestTemplate: normalizePromptText(input.suggestTemplate, 2000),
    polishTemplate: normalizePromptText(input.polishTemplate, 2000),
  };
}

export function getStyleOption(styleId) {
  return (
    REVIEW_AI_STYLE_OPTIONS.find((option) => option.id === styleId) ??
    REVIEW_AI_STYLE_OPTIONS[0]
  );
}

export function getLengthOption(lengthId) {
  return (
    REVIEW_AI_LENGTH_OPTIONS.find((option) => option.id === lengthId) ??
    REVIEW_AI_LENGTH_OPTIONS[0]
  );
}

export function hasAiReviewApiKey(settings) {
  return Boolean(String(settings?.ai?.apiKey ?? "").trim());
}

export function isAiReviewReady(settings) {
  return Boolean(settings?.aiReview?.enabled && hasAiReviewApiKey(settings));
}

function uniqueTexts(values, limit, maxLength = 40) {
  const seen = new Set();
  const output = [];
  for (const raw of Array.isArray(values) ? values : []) {
    const text = cleanSingleLine(raw, maxLength);
    if (!text) {
      continue;
    }
    const key = text.toLocaleLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    output.push(text);
    if (output.length >= limit) {
      break;
    }
  }
  return output;
}

export function formatReviewProgressLabel({
  mode = WATCH_MODES.ARCHIVED,
  watchedEpisode = null,
  totalEpisodes = null,
} = {}) {
  const ep =
    Number.isInteger(watchedEpisode) && watchedEpisode >= 0
      ? watchedEpisode
      : null;
  const total =
    Number.isInteger(totalEpisodes) && totalEpisodes > 0 ? totalEpisodes : null;
  if (mode === WATCH_MODES.WATCHING) {
    if (ep === 0) {
      return "待看（第 0 集，尚未开播或未开始看）";
    }
    if (ep !== null) {
      return total !== null
        ? `正在追（已看到第 ${ep} / ${total} 集）`
        : `正在追（已看到第 ${ep} 集）`;
    }
    return "正在追";
  }
  return total !== null ? `已看完（共 ${total} 集）` : "已看完";
}

export function buildReviewAiContextSnapshot(item, options = {}) {
  const title = cleanSingleLine(
    options.displayTitle || item?.titleZh || item?.title || "",
    100,
  );
  const season = cleanSingleLine(options.season || "", 32);
  const aliases = uniqueTexts(
    [
      item?.title,
      item?.titleZh,
      ...(Array.isArray(item?.aliases) ? item.aliases : []),
      ...(Array.isArray(options.extraTitles) ? options.extraTitles : []),
    ].filter((entry) => cleanSingleLine(entry, 100) !== title),
    4,
    60,
  );
  const mode =
    options.mode === WATCH_MODES.WATCHING
      ? WATCH_MODES.WATCHING
      : WATCH_MODES.ARCHIVED;
  const watchedEpisode =
    Number.isInteger(options.watchedEpisode) && options.watchedEpisode >= 0
      ? options.watchedEpisode
      : null;
  const totalEpisodes =
    Number.isInteger(options.totalEpisodes) && options.totalEpisodes > 0
      ? options.totalEpisodes
      : null;
  const rating = hasNumericRating({ rating: options.rating }) ? Number(options.rating) : null;
  const lexicon = options.lexicon && typeof options.lexicon === "object"
    ? options.lexicon
    : null;

  const summary = cleanSingleLine(
    options.summary || lexicon?.summary || "",
    320,
  );
  const characters = uniqueTexts(
    (lexicon?.characters ?? []).map((entry) => entry?.text ?? entry),
    8,
    30,
  );
  const actors = uniqueTexts(
    (lexicon?.actors ?? []).map((entry) => entry?.text ?? entry),
    6,
    30,
  );
  const staff = uniqueTexts(
    (lexicon?.staff ?? []).map((entry) => {
      const name = cleanSingleLine(entry?.text ?? entry, 26);
      const role = cleanSingleLine(entry?.role ?? "", 18);
      return name && role ? `${role}:${name}` : name;
    }),
    6,
    46,
  );
  const tags = uniqueTexts(
    (lexicon?.tags ?? []).map((entry) => entry?.text ?? entry),
    10,
    24,
  );
  const includePageComments =
    options.includePageComments === undefined
      ? true
      : Boolean(options.includePageComments);
  const includePageText =
    options.includePageText === undefined
      ? Boolean(options.pageText)
      : Boolean(options.includePageText);
  const maxPageContextChars = clampPageContextChars(options.maxPageContextChars);
  const preCleanedPageText = includePageText
    ? cleanPageText(options.pageText ?? "", maxPageContextChars * 2)
    : "";
  const commentBudget = !includePageComments
    ? 0
    : preCleanedPageText
      ? Math.round(maxPageContextChars * COMMENT_BUDGET_SHARE_WHEN_COMBINED)
      : maxPageContextChars;
  const packedComments = packCommentsToBudget(options.comments, commentBudget);
  const pageTextBudget = includePageText
    ? Math.max(0, maxPageContextChars - packedComments.chars)
    : 0;
  const packedPageText = deduplicatePageTextAgainstComments(
    preCleanedPageText,
    packedComments.comments,
    pageTextBudget,
  );

  return {
    title,
    season,
    aliases,
    mode,
    watchedEpisode,
    totalEpisodes,
    progressLabel: formatReviewProgressLabel({
      mode,
      watchedEpisode,
      totalEpisodes,
    }),
    rating,
    ratingLabel: rating !== null ? `${rating} / 10` : "暂未评分",
    summary,
    characters,
    actors,
    staff,
    tags,
    comments: packedComments.comments,
    pageText: packedPageText.pageText,
    commentCount: packedComments.comments.length,
    commentChars: packedComments.chars,
    pageTextChars: packedPageText.chars,
    pageContextChars: packedComments.chars + packedPageText.chars,
    maxPageContextChars,
  };
}

function renderTemplate(template, tokens) {
  return String(template ?? "")
    .replace(/\{([a-zA-Z]+)\}/gu, (match, key) =>
      Object.prototype.hasOwnProperty.call(tokens, key) ? tokens[key] : match,
    )
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

function buildContextLines(snapshot, config) {
  const lines = [];
  const titleLine = snapshot.season
    ? `${snapshot.title || "未命名作品"}（${snapshot.season}）`
    : snapshot.title || "未命名作品";
  lines.push(`作品：${titleLine}`);
  if (snapshot.aliases.length > 0) {
    lines.push(`别名：${snapshot.aliases.join(" / ")}`);
  }
  lines.push(`进度：${snapshot.progressLabel}`);
  lines.push(`我的评分：${snapshot.ratingLabel}`);
  if (config.includeLexicon) {
    if (snapshot.summary) {
      lines.push(`简介：${snapshot.summary}`);
    }
    if (snapshot.characters.length > 0) {
      lines.push(`主要角色：${snapshot.characters.join("、")}`);
    }
    if (snapshot.actors.length > 0) {
      lines.push(`声优：${snapshot.actors.join("、")}`);
    }
    if (snapshot.staff.length > 0) {
      lines.push(`核心制作：${snapshot.staff.join("、")}`);
    }
    if (snapshot.tags.length > 0) {
      lines.push(`标签：${snapshot.tags.join("、")}`);
    }
  } else if (snapshot.summary) {
    lines.push(`简介：${snapshot.summary}`);
  }
  if (config.includePageComments && snapshot.comments.length > 0) {
    lines.push(
      `页面短评氛围参考（仅供把握讨论点，勿照搬）：\n${snapshot.comments
        .map((comment) => `- ${comment}`)
        .join("\n")}`,
    );
  }
  if (config.includePageText && snapshot.pageText) {
    lines.push(
      `页面正文与讨论摘录（已清洗，仅供把握语境，勿照搬）：\n${snapshot.pageText}`,
    );
  }
  return lines;
}

function buildTemplateTokens(snapshot, config, extra = {}) {
  const styleOption = getStyleOption(config.style);
  const lengthOption = getLengthOption(config.length);
  return {
    title: snapshot.title,
    season: snapshot.season,
    aliases: snapshot.aliases.join(" / "),
    progress: snapshot.progressLabel,
    rating: snapshot.ratingLabel,
    summary: snapshot.summary,
    characters: config.includeLexicon ? snapshot.characters.join("、") : "",
    actors: config.includeLexicon ? snapshot.actors.join("、") : "",
    staff: config.includeLexicon ? snapshot.staff.join("、") : "",
    tags: config.includeLexicon ? snapshot.tags.join("、") : "",
    comments:
      config.includePageComments && snapshot.comments.length > 0
        ? snapshot.comments.join("；")
        : "",
    pageText:
      config.includePageText && snapshot.pageText ? snapshot.pageText : "",
    draft: String(extra.draft ?? ""),
    tweak: String(extra.tweak ?? ""),
    style: `${styleOption.label}（${styleOption.guidance}）`,
    length: `${lengthOption.label}（${extra.forPolish ? lengthOption.polishGuidance : lengthOption.guidance}）`,
    count: String(config.suggestionCount),
    requirements: String(extra.requirements ?? ""),
    extraInstruction: config.extraInstruction,
  };
}

function ratingToneRule(rating, mode) {
  if (mode === WATCH_MODES.WATCHING && rating === null) {
    return "尚未评分且未看完，候选短评请偏向阶段性观感、初印象或观望期待，不要假装已经看完结局。";
  }
  if (rating === null) {
    return "尚未评分，候选短评请覆盖不同角度（例如整体印象、制作/角色亮点、克制的保留意见），方便我按真实感受选用。";
  }
  if (rating >= 8.5) {
    return `评分偏高（${rating}/10），语气整体肯定但保持具体、克制，避免浮夸吹捧。`;
  }
  if (rating >= 6.5) {
    return `评分中上（${rating}/10），突出喜欢的点，也可以顺带保留一点小遗憾或挑人之处。`;
  }
  if (rating >= 4.5) {
    return `评分中等偏保守（${rating}/10），客观平衡地写清亮点与不足。`;
  }
  return `评分偏低（${rating}/10），克制、直接地说出劝退点或不及预期之处，避免人身攻击。`;
}

export function buildSuggestPrompt(settings, contextSnapshot) {
  const config = normalizeAiReviewConfig(settings?.aiReview);
  const styleOption = getStyleOption(config.style);
  const lengthOption = getLengthOption(config.length);
  const requirements = [
    config.showSummary
      ? "先用 summary 给出 1 句不超过 35 字的极简看点/印象总结。"
      : 'summary 字段请直接返回空字符串 ""。',
    `给出 ${config.suggestionCount} 条彼此角度不同的候选短评，适合直接填入个人番剧记录。`,
    `字数要求：${lengthOption.guidance}。宁短勿长，绝不凑字数。`,
    `表达风格：${styleOption.label}，${styleOption.guidance}。`,
    ratingToneRule(contextSnapshot.rating, contextSnapshot.mode),
    config.avoidSpoilers
      ? contextSnapshot.mode === WATCH_MODES.WATCHING
        ? "严格防剧透：绝对不要提及当前观看进度之后的剧情、反转或结局。"
        : "尽量避免剧透核心反转与结局细节。"
      : "",
    config.extraInstruction ? `补充偏好：${config.extraInstruction}` : "",
  ].filter(Boolean);

  const numberedRequirements = requirements
    .map((line, index) => `${index + 1}. ${line}`)
    .join("\n");

  const system = config.systemPrompt || DEFAULT_AI_REVIEW_SYSTEM_PROMPT;
  const user = config.suggestTemplate
    ? `${renderTemplate(
        config.suggestTemplate,
        buildTemplateTokens(contextSnapshot, config, {
          requirements: numberedRequirements,
        }),
      )}\n\n${SUGGEST_JSON_CONTRACT}`
    : `${buildContextLines(contextSnapshot, config).join("\n")}\n\n请帮我生成初始化参考短评：\n${numberedRequirements}\n\n${SUGGEST_JSON_CONTRACT}`;

  return { system, user };
}

export function buildPolishPrompt(settings, contextSnapshot, options = {}) {
  const draft = normalizePromptText(options.draft, 2000);
  if (!draft) {
    throw new Error("请先输入一点评价内容再润色");
  }
  const tweak = normalizePromptText(options.tweak, 200);
  const config = normalizeAiReviewConfig(settings?.aiReview);
  const styleOption = getStyleOption(config.style);
  const lengthOption = getLengthOption(config.length);
  const wantsExpand =
    config.length === REVIEW_AI_LENGTHS.LONG ||
    /展开|丰富|详细|扩写|多写/u.test(tweak);
  const variantRule = wantsExpand
    ? "给出 2 个润色版本：第 1 个标签为「贴近原意」（只修顺语病与停顿，忠实保留语气和篇幅），第 2 个标签为「略作丰满」（在绝不编造新剧情或相反立场的前提下补顺表达）。"
    : "给出 2 个润色版本：第 1 个标签为「贴近原意」（尽量保留我的措辞与语气，仅修顺语病、错别字与标点，不要拉长字数），第 2 个标签为「更精炼」（进一步压缩冗词，更短更利落）。";

  const requirements = [
    "严格忠实于我的原始立场、情绪与事实，不要编造我没提到的剧情、角色或评价态度。",
    variantRule,
    `字数要求：${lengthOption.polishGuidance}。默认不要把短句拉长。`,
    `表达风格：${styleOption.label}，${styleOption.guidance}。`,
    "若我把已知作品、角色、声优或制作人员名字写错/简写，可在不改变语气的前提下顺手修正。",
    config.avoidSpoilers ? "不要额外补充剧透性的后续剧情细节。" : "",
    tweak ? `本次额外微调要求（优先满足）：${tweak}` : "",
    config.extraInstruction ? `补充偏好：${config.extraInstruction}` : "",
  ].filter(Boolean);

  const numberedRequirements = requirements
    .map((line, index) => `${index + 1}. ${line}`)
    .join("\n");

  const system = config.systemPrompt || DEFAULT_AI_REVIEW_SYSTEM_PROMPT;
  const user = config.polishTemplate
    ? `${renderTemplate(
        config.polishTemplate,
        buildTemplateTokens(contextSnapshot, config, {
          draft,
          tweak,
          forPolish: true,
          requirements: numberedRequirements,
        }),
      )}\n\n${POLISH_JSON_CONTRACT}`
    : `${buildContextLines(contextSnapshot, config).join("\n")}\n\n我的原始评价：\n${draft}\n\n润色要求：\n${numberedRequirements}\n\n${POLISH_JSON_CONTRACT}`;

  return { system, user };
}

function cleanReviewBody(value) {
  return String(value ?? "")
    .replace(/\r\n?/gu, "\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

export function parseSuggestResponse(parsed, maxCount = 5) {
  const limit = clampSuggestionCount(maxCount);
  const summary = cleanSingleLine(parsed?.summary ?? "", 80);
  const rawList = Array.isArray(parsed?.suggestions)
    ? parsed.suggestions
    : Array.isArray(parsed?.items)
      ? parsed.items
      : [];
  const seen = new Set();
  const suggestions = [];
  for (const entry of rawList) {
    const text = cleanReviewBody(
      typeof entry === "string" ? entry : entry?.text ?? entry?.review ?? "",
    );
    if (!text) {
      continue;
    }
    const key = text.toLocaleLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const angle =
      cleanSingleLine(
        typeof entry === "string" ? "" : entry?.angle ?? entry?.label ?? "",
        14,
      ) || `角度 ${suggestions.length + 1}`;
    suggestions.push({ angle, text });
    if (suggestions.length >= limit) {
      break;
    }
  }
  if (suggestions.length === 0) {
    throw new Error("DeepSeek 未返回可用的参考评价");
  }
  return { summary, suggestions };
}

export function parsePolishResponse(parsed) {
  const rawList = Array.isArray(parsed?.revisions)
    ? parsed.revisions
    : Array.isArray(parsed?.versions)
      ? parsed.versions
      : [];
  const seen = new Set();
  const revisions = [];
  for (const entry of rawList) {
    const text = cleanReviewBody(
      typeof entry === "string" ? entry : entry?.text ?? entry?.review ?? "",
    );
    if (!text) {
      continue;
    }
    const key = text.toLocaleLowerCase();
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    const label =
      cleanSingleLine(
        typeof entry === "string" ? "" : entry?.label ?? entry?.style ?? "",
        14,
      ) || (revisions.length === 0 ? "贴近原意" : `版本 ${revisions.length + 1}`);
    const note = cleanSingleLine(
      typeof entry === "string" ? "" : entry?.note ?? entry?.reason ?? "",
      32,
    );
    revisions.push({ label, text, note });
    if (revisions.length >= 3) {
      break;
    }
  }
  if (revisions.length === 0 && typeof parsed?.text === "string") {
    const text = cleanReviewBody(parsed.text);
    if (text) {
      revisions.push({ label: "润色结果", text, note: "" });
    }
  }
  if (revisions.length === 0) {
    throw new Error("DeepSeek 未返回可用的润色结果");
  }
  return { revisions };
}

export function applyAiReviewText(currentText, candidateText, mode = "replace") {
  const previousValue = String(currentText ?? "");
  const insertion = cleanReviewBody(candidateText);
  if (!insertion) {
    return {
      value: previousValue,
      cursor: previousValue.length,
      previousValue,
    };
  }
  if (mode !== "append") {
    return {
      value: insertion,
      cursor: insertion.length,
      previousValue,
    };
  }
  const base = previousValue.replace(/\s+$/u, "");
  if (!base) {
    return {
      value: insertion,
      cursor: insertion.length,
      previousValue,
    };
  }
  const separator = base.includes("\n")
    ? "\n"
    : /[。！？!?…；;，,、]$/u.test(base)
      ? ""
      : "。";
  const value = `${base}${separator}${insertion}`;
  return {
    value,
    cursor: value.length,
    previousValue,
  };
}

export function hashPromptFingerprint(value) {
  const text = String(value ?? "");
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

export async function generateReviewSuggestionsWithDeepSeek(
  settings,
  contextSnapshot,
  options = {},
) {
  const config = normalizeAiReviewConfig(settings?.aiReview);
  if (!config.enabled) {
    throw new Error("AI 评价尚未启用");
  }
  const prompt = buildSuggestPrompt({ ...settings, aiReview: config }, contextSnapshot);
  const parsed = await requestDeepSeekJson(settings, {
    requestJsonImpl: options.requestJsonImpl,
    temperature: 0.65,
    maxTokens: 520,
    timeout: 30000,
    messages: [
      { role: "system", content: prompt.system },
      { role: "user", content: prompt.user },
    ],
  });
  return parseSuggestResponse(parsed, config.suggestionCount);
}

export async function polishReviewWithDeepSeek(
  settings,
  contextSnapshot,
  input = {},
  options = {},
) {
  const config = normalizeAiReviewConfig(settings?.aiReview);
  if (!config.enabled) {
    throw new Error("AI 评价尚未启用");
  }
  const prompt = buildPolishPrompt(
    { ...settings, aiReview: config },
    contextSnapshot,
    input,
  );
  const parsed = await requestDeepSeekJson(settings, {
    requestJsonImpl: options.requestJsonImpl,
    temperature: 0.45,
    maxTokens: 480,
    timeout: 30000,
    messages: [
      { role: "system", content: prompt.system },
      { role: "user", content: prompt.user },
    ],
  });
  return parsePolishResponse(parsed);
}
