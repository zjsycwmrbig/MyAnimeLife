import {
  cleanDisplayTitle,
  extractBilibiliIds,
  extractTitleVariants,
  normalizeTitle,
  uniqueByTitle,
} from "../core/title-normalize.js";

const MAX_TITLE_CANDIDATES = 24;
const MENTION_PATTERNS = [
  /《([^》\n]{2,80})》/gu,
  /(?:番名|番剧名|作品名|动画名)[：:\s]*(?:是|叫|为)?\s*[「“"]([^」”"\n]{2,80})[」”"]/giu,
  /(?:番名|番剧名|作品名|动画名)[：:\s]*(?:是|叫|为)?\s*([^\s，。！？,；;]{2,50})/giu,
  /(?:这部|该部|本)(?:番|番剧|动画|作品)(?:就是|是|叫|名为)\s*[「“"]?([^」”"\n，。！？,；;]{2,50})/giu,
];
const GENERIC_MENTIONS = new Set([
  "动画",
  "番剧",
  "本作",
  "作品",
  "这部番",
  "这个番",
]);
const SCOUT_HOST_ID = "bangumi-scout-host";
const ZERO_WIDTH_PATTERN = /[\u200B-\u200D\u2060\uFEFF]/gu;
const REPLY_PREFIX_PATTERN = /^(?:回复\s*@[^\s:：@]{1,40}(?:\s*[:：]|\s+))+/u;
const BRACKET_EMOJI_PATTERN = /\[[^\[\]\n]{1,20}\]/gu;
const COMMENT_FLUFF_PATTERN =
  /^(?:打卡|前排|第一|第二|第三|沙发|板凳|地板|来了|来啦|签到|蹲|蹲一个|mark|插眼|好耶|awsl|yyds|nb|6+|233+|w+|哈+|呵+|嘿+|嘻+|草+|笑死|确实|赞|顶|up加油|支持|求更|催更|催更了|占楼|火前留名|留名|到此一游|先赞后看|三连|已三连|一键三连|冲|冲冲冲|泪目|好家伙|离谱|绝了|爱了|爱了爱了|期待|期待期待|完结撒花|撒花)$/iu;
const PAGE_TEXT_BOILERPLATE_EXACT = new Set([
  "回复",
  "点赞",
  "赞",
  "踩",
  "举报",
  "展开",
  "收起",
  "展开更多",
  "展开更多回复",
  "查看更多回复",
  "查看全部",
  "收起回复",
  "置顶",
  "热评",
  "按热度",
  "按时间",
  "最热",
  "最新",
  "评论",
  "全部评论",
  "UP主觉得很赞",
  "弹幕",
  "投币",
  "收藏",
  "转发",
  "分享",
  "关注",
  "已关注",
  "取消关注",
  "充电",
  "笔记",
  "听视频",
  "稍后再看",
  "相关推荐",
  "接下来播放",
  "自动连播",
  "弹幕列表",
  "选集",
  "正片",
  "预告",
  "发一条友善的评论",
  "发一条友善的弹幕见证当下",
  "发送",
  "发布",
  "登录",
  "注册",
  "立即登录",
  "登录后查看更多评论",
  "没有更多评论",
  "到底啦",
  "加载中",
  "加载中…",
  "加载中...",
  "未经作者授权，禁止转载",
  "更多",
  "详情",
  "简介",
]);
const PAGE_TEXT_BOILERPLATE_PATTERNS = [
  /^共\s*\d+\s*条回复$/u,
  /^展开\s*\d+\s*条回复$/u,
  /^回复\s*\d+$/u,
  /^IP属地[：:].*$/iu,
  /^刚刚$/u,
  /^\d+\s*(?:秒|分钟|小时|天|周|个月|年)前$/u,
  /^\d{2,4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/u,
  /^\d{1,2}:\d{2}(?::\d{2})?$/u,
  /^\d+(?:\.\d+)?\s*[万亿wWkK]?\+?$/u,
  /^\d+(?:\.\d+)?\s*[万亿]?(?:次?播放|弹幕|点赞|投币|收藏|转发|评论|人正在看|追番|追剧|系列追番)$/u,
];
const LIGHT_DOM_COMMENT_SELECTORS = [
  ".reply-item .reply-content",
  ".comment-item .comment-content",
  ".bb-comment .con",
  "#comment .reply-content",
  "[class*='short-review'] [class*='content']",
  "[class*='review-item'] [class*='content']",
  ".commentList .comment",
  ".reply_content",
  ".short-content",
];
const MAIN_TEXT_CONTAINER_SELECTORS = [
  "#mirror-vdcon",
  ".left-container",
  ".main-container",
  "main",
  "article",
];
const SKIP_TEXT_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "SVG",
  "CANVAS",
  "IFRAME",
  "VIDEO",
  "AUDIO",
  "NAV",
  "HEADER",
  "FOOTER",
  "ASIDE",
  "BUTTON",
  "INPUT",
  "TEXTAREA",
  "SELECT",
  "OPTION",
  "FORM",
  "IMG",
]);
const BLOCK_LEVEL_TAGS = new Set([
  "ADDRESS",
  "ARTICLE",
  "ASIDE",
  "BLOCKQUOTE",
  "BR",
  "DD",
  "DIV",
  "DL",
  "DT",
  "FIELDSET",
  "FIGCAPTION",
  "FIGURE",
  "H1",
  "H2",
  "H3",
  "H4",
  "H5",
  "H6",
  "HR",
  "LI",
  "MAIN",
  "OL",
  "P",
  "PRE",
  "SECTION",
  "TABLE",
  "TR",
  "UL",
  "BILI-COMMENT-RENDERER",
  "BILI-COMMENT-REPLY-RENDERER",
  "BILI-COMMENT-THREAD-RENDERER",
  "BILI-RICH-TEXT",
]);
const NOISY_CONTAINER_IDS = new Set(["reco_list", "danmukuBox", "biliMainHeader"]);
const NOISY_CONTAINER_CLASSES = new Set([
  "right-container",
  "right-container-inner",
  "recommend-list-v1",
  "reco_list",
  "danmaku-box",
  "bpx-player-container",
  "bili-header",
  "video-toolbar-container",
  "arc_toolbar_report",
  "ad-report",
]);
const NOISY_CONTAINER_SELECTOR = [
  ".right-container",
  ".right-container-inner",
  ".recommend-list-v1",
  ".reco_list",
  "#reco_list",
  "#danmukuBox",
  ".danmaku-box",
  ".bpx-player-container",
  ".bili-header",
  "#biliMainHeader",
  ".video-toolbar-container",
  ".arc_toolbar_report",
  ".ad-report",
  "[class*='recommend']",
  "[class*='toolbar']",
].join(",");
const BILIBILI_COMMENT_ROOT_IDS = new Set(["commentapp", "comment-module", "comment"]);

export function sliceByCodePoints(text, maxChars, options = {}) {
  const value = String(text ?? "");
  const limit = Math.max(0, Math.round(Number(maxChars) || 0));
  if (!value || limit <= 0) {
    return "";
  }
  const chars = [...value];
  if (chars.length <= limit) {
    return value;
  }
  if (options.ellipsis) {
    if (limit === 1) {
      return "…";
    }
    return `${chars.slice(0, limit - 1).join("").trimEnd()}…`;
  }
  return chars.slice(0, limit).join("");
}

function getTagName(node) {
  return typeof node?.tagName === "string" ? node.tagName.toUpperCase() : "";
}

function getChildList(node) {
  if (!node) {
    return [];
  }
  if (node.childNodes && node.childNodes.length > 0) {
    return Array.from(node.childNodes);
  }
  if (node.children && node.children.length > 0) {
    return Array.from(node.children);
  }
  return [];
}

function isHiddenOrScoutNode(node) {
  if (!node || typeof node !== "object") {
    return true;
  }
  if (node.id === SCOUT_HOST_ID) {
    return true;
  }
  if (node.hidden === true) {
    return true;
  }
  if (typeof node.getAttribute === "function") {
    const hiddenAttr = node.getAttribute("hidden");
    if (hiddenAttr !== null && hiddenAttr !== undefined) {
      return true;
    }
    if (node.getAttribute("aria-hidden") === "true") {
      return true;
    }
  }
  return false;
}

function isInsideScoutHost(node) {
  let current = node;
  let guard = 0;
  while (current && guard < 120) {
    if (current.id === SCOUT_HOST_ID) {
      return true;
    }
    current = current.parentElement ?? current.parentNode ?? current.host ?? null;
    guard += 1;
  }
  return false;
}

function isNoisyContainer(node) {
  if (!node || node.nodeType !== 1) {
    return false;
  }
  if (typeof node.id === "string" && NOISY_CONTAINER_IDS.has(node.id)) {
    return true;
  }
  const classText = typeof node.className === "string" ? node.className : "";
  if (classText) {
    const tokens = classText.split(/\s+/u).filter(Boolean);
    for (const token of tokens) {
      const lower = token.toLowerCase();
      if (
        NOISY_CONTAINER_CLASSES.has(token) ||
        lower.includes("recommend") ||
        lower.includes("toolbar")
      ) {
        return true;
      }
    }
  }
  if (typeof node.matches === "function") {
    try {
      return Boolean(node.matches(NOISY_CONTAINER_SELECTOR));
    } catch {
      return false;
    }
  }
  return false;
}

function dedupeKey(text) {
  return normalizeTitle(text) || String(text ?? "").toLocaleLowerCase();
}

function hasSubstantiveChars(text, minCount = 2) {
  const substantive = String(text ?? "").replace(/[\p{P}\p{S}\p{Z}\d_]+/gu, "");
  return [...substantive].length >= minCount;
}

export function cleanCommentText(rawText, maxLength = 240) {
  const collapsed = String(rawText ?? "")
    .replace(ZERO_WIDTH_PATTERN, "")
    .replace(/\s+/gu, " ")
    .trim()
    .replace(REPLY_PREFIX_PATTERN, "")
    .trim();
  if (!collapsed) {
    return "";
  }
  const withoutEmoji = collapsed
    .replace(BRACKET_EMOJI_PATTERN, " ")
    .replace(/\s+/gu, " ")
    .trim();
  if (!withoutEmoji) {
    return "";
  }
  const compactProbe = withoutEmoji.replace(/[!！?？。，,、.~～…]+$/gu, "").trim();
  if (!compactProbe || COMMENT_FLUFF_PATTERN.test(compactProbe)) {
    return "";
  }
  if (!hasSubstantiveChars(compactProbe, 2)) {
    return "";
  }
  return sliceByCodePoints(collapsed, maxLength, { ellipsis: true });
}

function isBoilerplatePageLine(line) {
  if (PAGE_TEXT_BOILERPLATE_EXACT.has(line)) {
    return true;
  }
  for (const pattern of PAGE_TEXT_BOILERPLATE_PATTERNS) {
    if (pattern.test(line)) {
      return true;
    }
  }
  return !hasSubstantiveChars(line, 2);
}

export function cleanPageText(rawText, maxChars = 2000) {
  const budget = Math.max(0, Math.round(Number(maxChars) || 0));
  if (budget <= 0) {
    return "";
  }
  const normalized = String(rawText ?? "")
    .replace(/\r\n?/gu, "\n")
    .replace(ZERO_WIDTH_PATTERN, "");
  const seen = new Set();
  const lines = [];
  for (const rawLine of normalized.split("\n")) {
    const line = rawLine.replace(/[ \t\f\v]+/gu, " ").trim();
    if (!line || isBoilerplatePageLine(line)) {
      continue;
    }
    const key = dedupeKey(line);
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    lines.push(line);
  }
  if (lines.length === 0) {
    return "";
  }
  return sliceByCodePoints(lines.join("\n"), budget, { ellipsis: true });
}

function extractRichText(element) {
  if (!element || isHiddenOrScoutNode(element)) {
    return "";
  }
  const root = element.shadowRoot?.querySelector?.("#contents") ?? element.shadowRoot ?? element;
  const parts = [];
  const visited = new WeakSet();
  const walk = (node) => {
    if (!node || typeof node !== "object") {
      return;
    }
    if (node.nodeType === 3) {
      if (node.nodeValue) {
        parts.push(node.nodeValue);
      }
      return;
    }
    if (visited.has(node)) {
      return;
    }
    visited.add(node);
    if (node.nodeType === 1) {
      if (isHiddenOrScoutNode(node)) {
        return;
      }
      const tag = getTagName(node);
      if (tag === "BR") {
        parts.push(" ");
        return;
      }
      if (SKIP_TEXT_TAGS.has(tag)) {
        return;
      }
    }
    if (node.shadowRoot) {
      walk(node.shadowRoot);
    }
    for (const child of getChildList(node)) {
      walk(child);
    }
  };
  walk(root);
  if (parts.length === 0 && typeof root.textContent === "string") {
    return root.textContent;
  }
  return parts.join("");
}

function findDirectBilibiliRichText(renderer, visitedRichTexts) {
  const queue = [];
  if (renderer.shadowRoot) {
    queue.push(renderer.shadowRoot);
  }
  queue.push(...getChildList(renderer));
  const seen = new WeakSet([renderer]);

  while (queue.length > 0) {
    const node = queue.shift();
    if (!node || typeof node !== "object" || seen.has(node)) {
      continue;
    }
    seen.add(node);
    if (node.nodeType === 1) {
      if (isHiddenOrScoutNode(node)) {
        continue;
      }
      const tag = getTagName(node);
      if (
        tag === "BILI-COMMENT-REPLIES-RENDERER" ||
        tag === "BILI-COMMENT-REPLY-RENDERER" ||
        tag === "BILI-COMMENT-RENDERER"
      ) {
        continue;
      }
      if (tag === "BILI-RICH-TEXT" && !visitedRichTexts.has(node)) {
        visitedRichTexts.add(node);
        return node;
      }
      if (SKIP_TEXT_TAGS.has(tag)) {
        continue;
      }
    }
    if (node.shadowRoot) {
      queue.push(node.shadowRoot);
    }
    for (const child of getChildList(node)) {
      queue.push(child);
    }
  }
  return null;
}

function isBilibiliCommentRoot(node) {
  if (!node || node.nodeType !== 1) {
    return false;
  }
  return getTagName(node) === "BILI-COMMENTS" || BILIBILI_COMMENT_ROOT_IDS.has(node.id);
}

export function collectBilibiliShadowComments(
  root = typeof document !== "undefined" ? document : null,
  limit = 40,
) {
  const cap = Math.max(0, Math.round(Number(limit) || 0));
  if (!root || cap <= 0 || isInsideScoutHost(root)) {
    return [];
  }
  const containers = [];
  const seenContainers = new WeakSet();
  const findVisited = new WeakSet();

  const pushContainer = (node) => {
    if (!node || typeof node !== "object" || seenContainers.has(node) || isHiddenOrScoutNode(node)) {
      return;
    }
    seenContainers.add(node);
    containers.push(node);
  };

  const locateContainers = (node) => {
    if (!node || typeof node !== "object" || findVisited.has(node)) {
      return;
    }
    findVisited.add(node);
    if (node.nodeType === 1) {
      if (isHiddenOrScoutNode(node) || SKIP_TEXT_TAGS.has(getTagName(node))) {
        return;
      }
      if (isBilibiliCommentRoot(node)) {
        pushContainer(node);
        return;
      }
    }
    if (node.shadowRoot) {
      locateContainers(node.shadowRoot);
    }
    for (const child of getChildList(node)) {
      locateContainers(child);
    }
  };

  if (isBilibiliCommentRoot(root)) {
    pushContainer(root);
  } else {
    if (typeof root.querySelectorAll === "function") {
      for (const el of root.querySelectorAll("bili-comments, #commentapp, #comment-module, #comment")) {
        if (!isInsideScoutHost(el)) {
          pushContainer(el);
        }
      }
    }
    if (containers.length === 0) {
      locateContainers(root);
    }
  }

  if (containers.length === 0) {
    return [];
  }

  const primary = [];
  const replies = [];
  const visited = new WeakSet();
  const visitedRichTexts = new WeakSet();
  const maxRawCollect = cap * 3;

  const walk = (node, inReply) => {
    if (!node || typeof node !== "object" || visited.has(node)) {
      return;
    }
    if (primary.length >= cap && replies.length >= cap) {
      return;
    }
    if (primary.length + replies.length >= maxRawCollect) {
      return;
    }
    visited.add(node);
    let nextInReply = inReply;
    if (node.nodeType === 1) {
      if (isHiddenOrScoutNode(node) || SKIP_TEXT_TAGS.has(getTagName(node))) {
        return;
      }
      const tag = getTagName(node);
      if (tag === "BILI-COMMENT-REPLY-RENDERER" || tag === "BILI-COMMENT-REPLIES-RENDERER") {
        nextInReply = true;
      }
      if (tag === "BILI-COMMENT-RENDERER" || tag === "BILI-COMMENT-REPLY-RENDERER") {
        const richText = findDirectBilibiliRichText(node, visitedRichTexts);
        if (richText) {
          const cleaned = cleanCommentText(extractRichText(richText), 240);
          if (cleaned) {
            if (nextInReply) {
              if ([...cleaned].length >= 6) {
                replies.push(cleaned);
              }
            } else {
              primary.push(cleaned);
            }
          }
        }
      }
    }
    if (node.shadowRoot) {
      walk(node.shadowRoot, nextInReply);
    }
    for (const child of getChildList(node)) {
      walk(child, nextInReply);
    }
  };

  for (const container of containers) {
    walk(container, false);
  }

  const seen = new Set();
  const output = [];
  for (const entry of [...primary, ...replies]) {
    const key = dedupeKey(entry);
    if (!key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    output.push(entry);
    if (output.length >= cap) {
      break;
    }
  }
  return output;
}

function collectLightDomComments(root, limit) {
  if (!root || typeof root.querySelectorAll !== "function" || limit <= 0) {
    return [];
  }
  const seen = new Set();
  const output = [];
  for (const element of root.querySelectorAll(LIGHT_DOM_COMMENT_SELECTORS.join(","))) {
    if (isInsideScoutHost(element) || isHiddenOrScoutNode(element)) {
      continue;
    }
    const cleaned = cleanCommentText(textOf(element), 240);
    const key = dedupeKey(cleaned);
    if (!cleaned || !key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    output.push(cleaned);
    if (output.length >= limit) {
      break;
    }
  }
  return output;
}

export function collectLivePageComments({
  root = typeof document !== "undefined" ? document : null,
  limit = 40,
} = {}) {
  const cap = Math.max(0, Math.round(Number(limit) || 0));
  if (!root || cap <= 0) {
    return [];
  }
  const merged = [
    ...collectBilibiliShadowComments(root, cap),
    ...collectLightDomComments(root, cap),
  ];
  const seen = new Set();
  const output = [];
  for (const comment of merged) {
    const key = dedupeKey(comment);
    if (!comment || !key || seen.has(key)) {
      continue;
    }
    seen.add(key);
    output.push(comment);
    if (output.length >= cap) {
      break;
    }
  }
  return output;
}

function resolveMainTextRoot(explicitRoot) {
  if (explicitRoot) {
    return explicitRoot;
  }
  if (typeof document === "undefined") {
    return null;
  }
  for (const selector of MAIN_TEXT_CONTAINER_SELECTORS) {
    const matched = document.querySelector(selector);
    if (matched && !isInsideScoutHost(matched)) {
      return matched;
    }
  }
  return document.body ?? null;
}

export function collectCleanedPageText(maxChars = 2000, root = null) {
  const budget = Math.max(0, Math.round(Number(maxChars) || 0));
  if (budget <= 0) {
    return "";
  }
  const target = resolveMainTextRoot(root);
  if (!target || isInsideScoutHost(target)) {
    return "";
  }
  const rawLimit = Math.max(budget * 3, 1800);
  const chunks = [];
  let rawLength = 0;
  const visited = new WeakSet();

  const pushChunk = (value) => {
    if (!value || rawLength >= rawLimit) {
      return;
    }
    chunks.push(value);
    rawLength += value.length;
  };

  const walk = (node) => {
    if (!node || typeof node !== "object" || rawLength >= rawLimit) {
      return;
    }
    if (node.nodeType === 3) {
      pushChunk(node.nodeValue ?? "");
      return;
    }
    if (visited.has(node)) {
      return;
    }
    visited.add(node);
    let isBlock = false;
    if (node.nodeType === 1) {
      if (isHiddenOrScoutNode(node) || isNoisyContainer(node)) {
        return;
      }
      const tag = getTagName(node);
      if (tag === "BR") {
        pushChunk("\n");
        return;
      }
      if (SKIP_TEXT_TAGS.has(tag)) {
        return;
      }
      isBlock = BLOCK_LEVEL_TAGS.has(tag);
      if (isBlock) {
        pushChunk("\n");
      }
    }
    if (node.shadowRoot) {
      walk(node.shadowRoot);
    }
    for (const child of getChildList(node)) {
      walk(child);
      if (rawLength >= rawLimit) {
        break;
      }
    }
    if (isBlock) {
      pushChunk("\n");
    }
  };

  walk(target);
  return cleanPageText(chunks.join(""), budget);
}

function textOf(element) {
  return element?.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

function metaContent(...selectors) {
  for (const selector of selectors) {
    const element = document.querySelector(selector);
    const content = element?.getAttribute("content")?.trim();
    if (content) {
      return content;
    }
  }
  return "";
}

function collectJsonLdValues() {
  const titles = [];
  const names = new Set();

  for (const script of document.querySelectorAll(
    'script[type="application/ld+json"]',
  )) {
    try {
      const parsed = JSON.parse(script.textContent ?? "");
      const queue = Array.isArray(parsed)
        ? [...parsed]
        : Array.isArray(parsed?.["@graph"])
          ? [...parsed["@graph"]]
          : [parsed];

      for (const node of queue) {
        if (!node || typeof node !== "object") {
          continue;
        }
        const types = Array.isArray(node["@type"])
          ? node["@type"]
          : [node["@type"]];
        if (
          !types.some((type) =>
            /^(?:TVSeries|TVSeason|CreativeWork|Movie|VideoObject)$/u.test(
              String(type ?? ""),
            ),
          )
        ) {
          continue;
        }

        for (const value of [
          node.name,
          node.alternateName,
          ...(Array.isArray(node.alternateName) ? node.alternateName : []),
        ]) {
          if (typeof value === "string") {
            const cleaned = cleanDisplayTitle(value);
            if (cleaned && !names.has(cleaned)) {
              names.add(cleaned);
              titles.push(cleaned);
            }
          }
        }
      }
    } catch {
      // Ignore malformed structured data.
    }
  }
  return titles.slice(0, 8);
}

function collectHeadingTitles() {
  return [...document.querySelectorAll("h1")]
    .map((element) => cleanDisplayTitle(textOf(element)))
    .filter(Boolean)
    .slice(0, 4);
}

function collectSiteTitleSelectors() {
  const selectors = [
    ".media-title",
    ".bangumi-title",
    "[class*='media-title']",
    "[class*='bangumi-title']",
    "[class*='season-title']",
  ];
  return [...new Set(selectors)]
    .flatMap((selector) => [...document.querySelectorAll(selector)])
    .map((element) => cleanDisplayTitle(textOf(element)))
    .filter(Boolean)
    .slice(0, 8);
}

function collectBreadcrumbText() {
  const element =
    document.querySelector("[class*='breadcrumb']") ??
    document.querySelector("nav[aria-label*='breadcrumb' i]");
  return textOf(element).slice(0, 300);
}

function collectPageExcerpt(maxChars) {
  const main =
    document.querySelector("main") ??
    document.querySelector("article") ??
    document.body;
  return textOf(main).slice(0, maxChars);
}

function collectTextBlocks(selectors, options = {}) {
  const minLength = options.minLength ?? 4;
  const maxLength = options.maxLength ?? 800;
  const limit = options.limit ?? 20;
  const seen = new Set();
  const blocks = [];

  for (const element of document.querySelectorAll(selectors.join(","))) {
    const text = textOf(element).slice(0, maxLength);
    const key = normalizeTitle(text);
    if (text.length < minLength || seen.has(key)) {
      continue;
    }
    seen.add(key);
    blocks.push(text);
    if (blocks.length >= limit) {
      break;
    }
  }
  return blocks;
}

function collectDocumentDescription() {
  return metaContent(
    'meta[name="description"]',
    'meta[property="og:description"]',
    'meta[name="twitter:description"]',
    '[itemprop="description"]',
  );
}

function collectSummary() {
  const siteSummary = collectTextBlocks(
    [
      "#v_desc",
      ".desc-info-text",
      ".basic-desc-info",
      ".video-desc",
      ".media-summary",
      ".bangumi-summary",
      ".summary-content",
      "[class*='media-intro']",
      "[class*='bangumi-intro']",
    ],
    { minLength: 8, maxLength: 1600, limit: 4 },
  );
  const description = collectDocumentDescription();
  return [...new Set([...siteSummary, description].filter(Boolean))]
    .join("\n")
    .slice(0, 2400);
}

function collectComments() {
  return collectLivePageComments({ limit: 24 });
}

export function extractTitleMentions(texts) {
  const seen = new Set();
  const mentions = [];

  for (const text of texts ?? []) {
    const value = String(text ?? "");
    for (const pattern of MENTION_PATTERNS) {
      pattern.lastIndex = 0;
      for (const match of value.matchAll(pattern)) {
        const title = cleanDisplayTitle(match[1]).replace(
          /^[《「“"']+|[》」”"']+$/gu,
          "",
        );
        const key = normalizeTitle(title);
        if (
          title.length < 2 ||
          title.length > 80 ||
          key.length < 2 ||
          GENERIC_MENTIONS.has(title) ||
          seen.has(key)
        ) {
          continue;
        }
        seen.add(key);
        mentions.push(title);
      }
    }
  }
  return mentions.slice(0, 16);
}

function isBilibiliHost(hostname) {
  const host = String(hostname ?? "").toLocaleLowerCase();
  return host === "bilibili.com" || host.endsWith(".bilibili.com");
}

function numericId(value) {
  const id = String(value ?? "").trim();
  return /^\d+$/u.test(id) ? id : null;
}

function cookieUserId(cookie) {
  return (
    String(cookie ?? "").match(/(?:^|;\s*)DedeUserID=(\d+)(?:;|$)/u)?.[1] ??
    null
  );
}

function stateUserId(state) {
  return [
    state?.mid,
    state?.user?.mid,
    state?.userInfo?.mid,
    state?.profile?.mid,
    state?.space?.mid,
  ]
    .map(numericId)
    .find(Boolean) ?? null;
}

export function extractBilibiliFollowUid(input, options = {}) {
  let url;
  try {
    url = new URL(
      typeof input === "string"
        ? input
        : String(input?.url ?? globalThis.location?.href ?? ""),
      "https://www.bilibili.com",
    );
  } catch {
    return null;
  }
  if (!isBilibiliHost(url.hostname)) {
    return null;
  }
  const pathUid = url.pathname.match(/^\/(\d+)\/bangumi(?:\/|$)/u)?.[1];
  if (pathUid) {
    return pathUid;
  }
  if (!/^\/bangumi\/mine\/(?:follow|bangumi)(?:\/|$)/u.test(url.pathname)) {
    return null;
  }
  return (
    cookieUserId(
      options.cookie ??
        (typeof document === "undefined" ? "" : document.cookie),
    ) ??
    stateUserId(
      options.initialState ??
        (typeof globalThis === "undefined"
          ? null
          : globalThis.__INITIAL_STATE__),
    )
  );
}

export function detectPageKind(url) {
  if (isBilibiliHost(url.hostname)) {
    if (
      /^\/(?:\d+\/bangumi|bangumi\/mine\/(?:follow|bangumi))(?:\/|$)/iu.test(
        url.pathname,
      )
    ) {
      return "bilibili-follow";
    }
    if (/\/bangumi\/media\/md\d+/iu.test(url.pathname)) {
      return "bilibili-media";
    }
    if (/\/bangumi\/play\/(?:ep|ss)\d+/iu.test(url.pathname)) {
      return "bilibili-play";
    }
  }
  return "generic";
}

export function createPageContext(options = {}) {
  const url = new URL(location.href);
  const maxExcerptChars = options.maxExcerptChars ?? 6000;
  const summary = collectSummary();
  const comments = collectComments();
  const summaryMentions = extractTitleMentions([summary]);
  const commentMentions = extractTitleMentions(comments);
  return {
    url: location.href,
    host: url.hostname,
    path: url.pathname,
    pageKind: detectPageKind(url),
    documentTitle: cleanDisplayTitle(document.title),
    openGraphTitle: cleanDisplayTitle(
      metaContent(
        'meta[property="og:title"]',
        'meta[name="twitter:title"]',
        "title",
      ),
    ),
    headings: collectHeadingTitles(),
    siteTitles: collectSiteTitleSelectors(),
    jsonLdTitles: collectJsonLdValues(),
    breadcrumb: collectBreadcrumbText(),
    excerpt: collectPageExcerpt(maxExcerptChars),
    summary,
    comments,
    summaryMentions,
    commentMentions,
    titleMentions: [...new Set([...summaryMentions, ...commentMentions])],
    bilibiliIds: extractBilibiliIds(location.href),
    bilibiliFollowUid: extractBilibiliFollowUid(location.href),
  };
}

export function extractTitleCandidates(context) {
  const sources = [
    {
      titles: context.jsonLdTitles,
      source: "regex:json-ld",
      confidence: 0.97,
    },
    {
      titles: context.siteTitles,
      source: "regex:site-title",
      confidence: 0.93,
    },
    {
      titles: [context.openGraphTitle],
      source: "regex:open-graph",
      confidence: 0.86,
    },
    {
      titles: context.headings,
      source: "regex:heading",
      confidence: 0.82,
    },
    {
      titles: [context.documentTitle],
      source: "regex:document-title",
      confidence: 0.74,
    },
    {
      titles: context.summaryMentions,
      source: "regex:summary-mention",
      confidence: 0.7,
    },
    {
      titles: context.commentMentions,
      source: "regex:comment-mention",
      confidence: 0.6,
    },
    {
      titles: [...new Set(context.titleMentions)].filter(
        (title) =>
          !context.summaryMentions.includes(title) &&
          !context.commentMentions.includes(title),
      ),
      source: "regex:page-mention",
      confidence: 0.64,
    },
    {
      titles: [context.breadcrumb],
      source: "regex:breadcrumb",
      confidence: 0.58,
    },
    {
      titles: context.siteTitles.length
        ? []
        : context.headings.length
          ? []
          : [context.documentTitle],
      source: "regex:fallback",
      confidence: 0.5,
    },
  ];

  const candidates = [];
  for (const source of sources) {
    for (const rawTitle of source.titles) {
      extractTitleVariants(rawTitle).forEach((title, variantIndex) => {
        candidates.push({
          title,
          source: source.source,
          rawTitle,
          confidence: Math.max(0.35, source.confidence - variantIndex * 0.07),
        });
      });
    }
  }

  return uniqueByTitle(candidates)
    .sort((left, right) => right.confidence - left.confidence)
    .slice(0, MAX_TITLE_CANDIDATES);
}

export function collectBilibiliCards(limit = 100) {
  const cards = new Map();
  const links = document.querySelectorAll(
    'a[href*="/bangumi/media/md"], a[href*="bangumi/media/md"]',
  );

  for (const link of links) {
    const match = link.getAttribute("href")?.match(/\/bangumi\/media\/md(\d+)/iu);
    const mediaId = match?.[1];
    if (!mediaId) {
      continue;
    }

    const container = link.closest(
      "li, article, [class*='card'], [class*='item'], [class*='cover']",
    );
    const titleNode = container?.querySelector(
      "h1, h2, h3, h4, [class*='title'], [title]",
    );
    const imageAlt = container?.querySelector("img[alt]")?.getAttribute("alt");
    const image = container?.querySelector("img");
    const title =
      cleanDisplayTitle(
        textOf(titleNode) ||
          link.getAttribute("title") ||
          imageAlt ||
          textOf(link),
      ) || `Bilibili media ${mediaId}`;
    const existing = cards.get(mediaId);
    if (!existing || existing.title.startsWith("Bilibili media")) {
      cards.set(mediaId, {
        mediaId,
        title,
        coverUrl:
          image?.currentSrc ||
          image?.getAttribute("src") ||
          image?.getAttribute("data-src") ||
          null,
        source: "bilibili-dom",
      });
    }
    if (cards.size >= limit) {
      break;
    }
  }

  return [...cards.values()];
}
