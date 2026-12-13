import fs from "node:fs/promises";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import Ajv from "ajv";
import addFormats from "ajv-formats";
import MarkdownIt from "markdown-it";
import nunjucks from "nunjucks";
import {
  ANIME_INDEX_JSONL_PATH,
  ANIME_JSONL_PATH,
  buildAnimeIndex,
  parseJsonl,
  sortRecordsById,
} from "./library-data.mjs";
import {
  BANGUMI_CACHE_JSONL_PATH,
  parseBangumiCacheJsonl,
} from "./bangumi-cache-data.mjs";
import {
  WATCHING_JSONL_PATH,
  calculateWatchingStats,
  formatWatchedEpisode,
  formatWatchedEpisodeShort,
  normalizeWatchedEpisode,
  recordIdentityTokens,
  sortWatchingRecords,
} from "./watching-data.mjs";
import { calculateInsights } from "./insights-data.mjs";
import { classifyBangumiSourceHint } from "./manga-source-data.mjs";
import {
  compactPersonalRecommendationCache,
  normalizePublicCatalogMetadata,
} from "./recommendations.mjs";
import { buildDiscoveryRecommendations } from "./discovery-recommendations.mjs";
import { PROJECT_VERSION } from "./project-version.mjs";
import { normalizeMangaPromptConfig, normalizeShareConfig } from "./site-settings.mjs";

const scriptDirectory = path.dirname(fileURLToPath(import.meta.url));
const defaultRoot = path.resolve(scriptDirectory, "..");
const PUBLIC_BANGUMI_SNAPSHOT_PATH = "admin/bangumi-public.json";
const PUBLIC_BANGUMI_CATALOG_PATH = "admin/bangumi-public-catalog.json";

const MATCH_METHOD_LABELS = {
  "site-id": "站点 ID 精确匹配",
  "title-exact": "标题精确匹配",
  "title-fuzzy": "标题模糊匹配",
  ai: "AI 辅助识别",
  manual: "手动录入",
  import: "批量导入",
};

const MATCH_STATUS_LABELS = {
  matched: "已匹配",
  manual: "手动记录",
  unmatched: "未匹配",
};

const SOURCE_LINK_BUILDERS = {
  bangumi: {
    label: "Bangumi",
    url: (id) => `https://bgm.tv/subject/${id}`,
  },
  bilibiliMedia: {
    label: "Bilibili",
    url: (id) => `https://www.bilibili.com/bangumi/media/md${id}`,
  },
  bilibiliSeason: {
    label: "Bilibili 剧集",
    url: (id) => `https://www.bilibili.com/bangumi/play/ss${id}`,
  },
  anilist: {
    label: "AniList",
    url: (id) => `https://anilist.co/anime/${id}`,
  },
  mal: {
    label: "MyAnimeList",
    url: (id) => `https://myanimelist.net/anime/${id}`,
  },
};

const markdown = new MarkdownIt({
  html: false,
  linkify: true,
  breaks: true,
  typographer: false,
});

const defaultLinkRenderer =
  markdown.renderer.rules.link_open ??
  ((tokens, index, options, env, renderer) =>
    renderer.renderToken(tokens, index, options));

markdown.renderer.rules.link_open = (
  tokens,
  index,
  options,
  env,
  renderer,
) => {
  tokens[index].attrSet("target", "_blank");
  tokens[index].attrSet("rel", "noreferrer noopener");
  return defaultLinkRenderer(tokens, index, options, env, renderer);
};

const dateFormatter = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const dateTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const countFormatter = new Intl.NumberFormat("zh-CN");

async function readJson(filePath) {
  let text;
  try {
    text = await fs.readFile(filePath, "utf8");
  } catch (error) {
    throw new Error(`无法读取 ${filePath}: ${error.message}`);
  }

  try {
    return JSON.parse(text);
  } catch (error) {
    throw new Error(`${filePath} 不是有效的 JSON: ${error.message}`);
  }
}

function resolveInside(root, ...segments) {
  const resolvedRoot = path.resolve(root);
  const target = path.resolve(resolvedRoot, ...segments);
  if (target !== resolvedRoot && !target.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`路径超出仓库范围: ${segments.join("/")}`);
  }
  return target;
}

function assertRelativeDirectory(value, fieldName) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    path.isAbsolute(value) ||
    value.split(/[\\/]/u).includes("..")
  ) {
    throw new Error(`${fieldName} 必须是仓库内的相对路径`);
  }
}

function formatAjvErrors(errors) {
  return (errors ?? [])
    .map((error) => {
      const location = error.instancePath || "/";
      return `${location} ${error.message}`;
    })
    .join("; ");
}

export async function compileRecordValidator(root = defaultRoot) {
  const schemaPath = resolveInside(root, "schemas/anime.schema.json");
  const schema = await readJson(schemaPath);
  const ajv = new Ajv({
    allErrors: true,
    strict: true,
    messages: true,
  });
  addFormats(ajv);
  const validate = ajv.compile(schema);

  return (record, label = "番剧记录") => {
    if (!validate(record)) {
      throw new Error(`${label} 未通过 Schema 校验: ${formatAjvErrors(validate.errors)}`);
    }
    return record;
  };
}

export async function compileIndexValidator(root = defaultRoot) {
  const schemaPath = resolveInside(root, "schemas/anime-index.schema.json");
  const schema = await readJson(schemaPath);
  const ajv = new Ajv({
    allErrors: true,
    strict: true,
    messages: true,
  });
  addFormats(ajv);
  const validate = ajv.compile(schema);

  return (record, label = "番剧索引") => {
    if (!validate(record)) {
      throw new Error(`${label} 未通过 Schema 校验: ${formatAjvErrors(validate.errors)}`);
    }
    return record;
  };
}

export async function compileWatchingValidator(root = defaultRoot) {
  const schemaPath = resolveInside(root, "schemas/watching.schema.json");
  const schema = await readJson(schemaPath);
  const ajv = new Ajv({
    allErrors: true,
    strict: true,
    messages: true,
  });
  addFormats(ajv);
  const validate = ajv.compile(schema);

  return (record, label = "在追番剧记录") => {
    if (!validate(record)) {
      throw new Error(`${label} 未通过 Schema 校验: ${formatAjvErrors(validate.errors)}`);
    }
    return record;
  };
}

export async function loadSiteConfig(root = defaultRoot) {
  const config = await readJson(resolveInside(root, "config/site.json"));
  if (!config || typeof config !== "object") {
    throw new Error("config/site.json 必须是 JSON 对象");
  }
  if (!config.site?.title || !config.site?.description || !config.site?.language) {
    throw new Error("config/site.json 缺少 site.title、site.description 或 site.language");
  }
  if (
    typeof config.template !== "string" ||
    !/^[a-z0-9][a-z0-9-]*$/u.test(config.template)
  ) {
    throw new Error("config/site.json 的 template 名称不合法");
  }
  assertRelativeDirectory(
    config.dataFile ?? ANIME_JSONL_PATH,
    "dataFile",
  );
  assertRelativeDirectory(
    config.indexFile ?? ANIME_INDEX_JSONL_PATH,
    "indexFile",
  );
  assertRelativeDirectory(
    config.watchingFile ?? WATCHING_JSONL_PATH,
    "watchingFile",
  );
  assertRelativeDirectory(
    config.bangumiCacheFile ?? BANGUMI_CACHE_JSONL_PATH,
    "bangumiCacheFile",
  );
  assertRelativeDirectory(config.backupDirectory, "backupDirectory");
  assertRelativeDirectory(config.outputDirectory, "outputDirectory");
  if (
    !Number.isInteger(config.backupLimit) ||
    config.backupLimit < 1 ||
    config.backupLimit > 20
  ) {
    throw new Error("config/site.json 的 backupLimit 必须是 1 到 20 的整数");
  }
  normalizeShareConfig(config.share, config.template);

  return config;
}

export async function loadTemplate(root, templateName) {
  const templateDirectory = resolveInside(root, "templates", templateName);
  const manifest = await readJson(path.join(templateDirectory, "template.json"));

  if (manifest.id !== templateName) {
    throw new Error(`模板声明 id ${manifest.id} 与目录名 ${templateName} 不一致`);
  }
  if (manifest.contractVersion !== 1) {
    throw new Error(
      `模板 ${templateName} 使用 contractVersion ${manifest.contractVersion}，当前仅支持 1`,
    );
  }

  for (const entrypoint of [
    "index",
    "detail",
    "insights",
    "compare",
    "recommendations",
    "notFound",
  ]) {
    const value = manifest.entrypoints?.[entrypoint];
    if (typeof value !== "string" || !value.trim()) {
      throw new Error(`模板 ${templateName} 缺少 entrypoints.${entrypoint}`);
    }
    await fs.access(path.join(templateDirectory, value));
  }

  if (manifest.entrypoints?.watching !== undefined) {
    const watchingEntry = manifest.entrypoints.watching;
    if (typeof watchingEntry !== "string" || !watchingEntry.trim()) {
      throw new Error(`模板 ${templateName} 的 entrypoints.watching 不合法`);
    }
    await fs.access(path.join(templateDirectory, watchingEntry));
  }

  assertRelativeDirectory(manifest.assets, `模板 ${templateName} 的 assets`);
  await fs.access(path.join(templateDirectory, manifest.assets));

  return {
    directory: templateDirectory,
    manifest,
  };
}

function validateRecordCollection(entries, label) {
  const seenIds = new Set();
  const seenExternalIds = new Map();
  const warnings = [];

  for (const [position, record] of entries.entries()) {
    const recordLabel = `${label} 第 ${position + 1} 条`;
    if (record.title !== record.title.trim()) {
      throw new Error(`${recordLabel} 的 title 首尾不能包含空白字符`);
    }
    if (new Date(record.updatedAt).getTime() < new Date(record.createdAt).getTime()) {
      throw new Error(`${recordLabel} 的 updatedAt 不能早于 createdAt`);
    }
    if (record.season) {
      const hasSeasonNumber = record.season.number !== null;
      const hasSeasonLabel = Boolean(record.season.label);
      if (hasSeasonNumber !== hasSeasonLabel) {
        throw new Error(
          `${recordLabel} 的 season.number 与 season.label 必须同时填写或同时为 null`,
        );
      }
    }
    if (seenIds.has(record.id)) {
      throw new Error(`发现重复的番剧 id: ${record.id}`);
    }
    seenIds.add(record.id);

    for (const [source, id] of Object.entries(record.externalIds ?? {})) {
      const externalKey = `${source}:${id}`;
      const existing = seenExternalIds.get(externalKey);
      if (existing) {
        warnings.push(
          `跨站索引重复，已继续构建: ${externalKey} 同时出现在 ${existing} 和 ${record.id}`,
        );
        continue;
      }
      seenExternalIds.set(externalKey, record.id);
    }
  }
  return warnings;
}

function assertIndexMatchesRecords(records, index) {
  const expected = buildAnimeIndex(records);
  const actual = sortRecordsById(index);
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      "anime-index.jsonl 与 anime.jsonl 不一致，请运行本地管理页或重新生成索引",
    );
  }
}

export async function loadLibrary(root = defaultRoot, options = {}) {
  const config = options.config ?? (await loadSiteConfig(root));
  const validateRecord =
    options.validator ?? (await compileRecordValidator(root));
  const validateIndex =
    options.indexValidator ?? (await compileIndexValidator(root));
  const dataFile = resolveInside(
    root,
    config.dataFile ?? ANIME_JSONL_PATH,
  );
  const indexFile = resolveInside(
    root,
    config.indexFile ?? ANIME_INDEX_JSONL_PATH,
  );
  let dataText;
  let indexText;
  try {
    [dataText, indexText] = await Promise.all([
      fs.readFile(dataFile, "utf8"),
      fs.readFile(indexFile, "utf8"),
    ]);
  } catch (error) {
    throw new Error(`无法读取番剧 JSONL 数据: ${error.message}`);
  }

  const records = parseJsonl(dataText, config.dataFile);
  const index = parseJsonl(indexText, config.indexFile);
  for (const [position, record] of records.entries()) {
    validateRecord(record, `${config.dataFile} 第 ${position + 1} 条`);
  }
  for (const [position, entry] of index.entries()) {
    validateIndex(entry, `${config.indexFile} 第 ${position + 1} 条`);
  }
  const warnings = validateRecordCollection(records, config.dataFile);
  assertIndexMatchesRecords(records, index);

  return {
    records,
    index,
    dataText,
    indexText,
    warnings,
  };
}

export async function loadEntries(root = defaultRoot, options = {}) {
  const library = await loadLibrary(root, options);
  return library.records;
}

export async function loadWatchingLibrary(root = defaultRoot, options = {}) {
  const config = options.config ?? (await loadSiteConfig(root));
  const relativePath = config.watchingFile ?? WATCHING_JSONL_PATH;
  const filePath = resolveInside(root, relativePath);
  let text = "";
  try {
    text = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      return {
        records: [],
        text: "",
        warnings: [],
        exists: false,
      };
    }
    throw new Error(`无法读取 ${relativePath}: ${error.message}`);
  }

  const records = parseJsonl(text, relativePath);
  if (!records.length) {
    return {
      records: [],
      text,
      warnings: [],
      exists: true,
    };
  }

  const validateWatching =
    options.watchingValidator ?? (await compileWatchingValidator(root));
  for (const [position, record] of records.entries()) {
    validateWatching(record, `${relativePath} 第 ${position + 1} 条`);
  }
  const warnings = validateRecordCollection(records, relativePath);
  return {
    records,
    text,
    warnings,
    exists: true,
  };
}

function createWatchingViewModel(record, bangumiMetadata = null) {
  const base = createRecordViewModel(record, bangumiMetadata);
  const watchedEpisode = normalizeWatchedEpisode(record.watchedEpisode);
  const watchedEpisodeLabel = formatWatchedEpisode(watchedEpisode);
  const watchedEpisodeShort = formatWatchedEpisodeShort(watchedEpisode);
  const reviewText = markdownToText(record.review);
  const isPlanToWatch = watchedEpisode === 0;
  return {
    ...base,
    isWatching: true,
    isPlanToWatch,
    watchedEpisode,
    watchedEpisodeLabel,
    watchedEpisodeShort,
    detailPath: `watching/${record.id}/`,
    reviewExcerpt: reviewText
      ? truncateText(reviewText, 92)
      : isPlanToWatch
        ? "已加入在追清单，待开看。"
        : "正在追番中。",
    searchText: [
      base.searchText,
      watchedEpisodeLabel,
      watchedEpisodeShort,
      isPlanToWatch ? "待看 尚未开看" : "",
      "正在追",
    ]
      .filter(Boolean)
      .join(" ")
      .replace(/\s+/gu, " ")
      .trim(),
  };
}

async function loadBangumiCache(root, config) {
  const relativePath = config.bangumiCacheFile ?? BANGUMI_CACHE_JSONL_PATH;
  const filePath = resolveInside(root, relativePath);
  let text = "";
  try {
    text = await fs.readFile(filePath, "utf8");
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw new Error(`无法读取 ${relativePath}: ${error.message}`);
    }
  }
  return {
    entries: parseBangumiCacheJsonl(text, relativePath),
    text,
  };
}

async function readOptionalJson(root, relativePath) {
  try {
    const text = await fs.readFile(resolveInside(root, relativePath), "utf8");
    return { text, value: JSON.parse(text) };
  } catch (error) {
    if (error.code === "ENOENT") {
      return { text: "", value: null };
    }
    if (error instanceof SyntaxError) {
      throw new Error(`${relativePath} 不是有效的 JSON: ${error.message}`);
    }
    throw new Error(`无法读取 ${relativePath}: ${error.message}`);
  }
}

async function loadPublicBangumiData(root) {
  const [snapshot, catalog] = await Promise.all([
    readOptionalJson(root, PUBLIC_BANGUMI_SNAPSHOT_PATH),
    readOptionalJson(root, PUBLIC_BANGUMI_CATALOG_PATH),
  ]);
  return {
    snapshot: snapshot.value,
    snapshotText: snapshot.text,
    catalog: catalog.value,
    catalogText: catalog.text,
  };
}

function collectMarkdownText(tokens) {
  const parts = [];
  for (const token of tokens ?? []) {
    if (token.type === "text" || token.type === "code_inline") {
      parts.push(token.content);
    } else if (token.children?.length) {
      parts.push(collectMarkdownText(token.children));
    }
  }
  return parts.join(" ");
}

function markdownToText(value) {
  if (!value) {
    return "";
  }
  const tokens = markdown.parseInline(value, {});
  return collectMarkdownText(tokens).replace(/\s+/gu, " ").trim();
}

function truncateText(value, maximumLength) {
  const characters = [...value];
  if (characters.length <= maximumLength) {
    return value;
  }
  return `${characters.slice(0, maximumLength).join("")}…`;
}

function formatDate(value) {
  return dateFormatter.format(new Date(value));
}

function formatDateTime(value) {
  return dateTimeFormatter.format(new Date(value));
}

function formatRating(value) {
  return value === null ? "未评分" : Number(value).toFixed(1);
}

function normalizeCoverUrl(value) {
  const candidate = String(value ?? "").trim();
  if (!candidate) {
    return null;
  }
  if (candidate.startsWith("//")) {
    return `https:${candidate}`;
  }
  if (/^http:\/\//iu.test(candidate)) {
    return candidate.replace(/^http:\/\//iu, "https://");
  }
  return /^(?:https:\/\/|data:image\/)/iu.test(candidate)
    ? candidate
    : null;
}

function formatSeasonLabel(record) {
  const label = String(record.season?.label ?? "").trim();
  if (label) {
    return label;
  }
  const number = Number(record.season?.number);
  return Number.isInteger(number) && number > 0 ? `第${number}季` : "";
}

function createSourceLinks(externalIds = {}) {
  return Object.entries(externalIds)
    .map(([source, id]) => {
      const builder = SOURCE_LINK_BUILDERS[source];
      if (!builder) {
        return null;
      }
      return {
        source,
        id,
        label: builder.label,
        url: builder.url(id),
      };
    })
    .filter(Boolean);
}

function createRecordViewModel(record, bangumiMetadata = null) {
  const sourceLinks = createSourceLinks(record.externalIds);
  const reviewText = markdownToText(record.review);
  const seasonLabel = formatSeasonLabel(record);
  const year = Number.isInteger(record.season?.year) ? record.season.year : null;
  const yearLabel = year === null ? "" : String(year);
  const releaseLabel = [yearLabel, seasonLabel].filter(Boolean).join(" · ");
  const rawPublicTags = bangumiMetadata?.tags ?? [];
  const publicTags = rawPublicTags.slice(0, 18);
  const mangaSourceHint = classifyBangumiSourceHint(rawPublicTags);
  const canLookupMangaSource = Boolean(
    (record.externalIds?.bangumi ||
      record.externalIds?.anilist ||
      record.externalIds?.mal) &&
      mangaSourceHint !== "non-manga",
  );
  const publicRatingValue =
    bangumiMetadata?.score === null || bangumiMetadata?.score === undefined
      ? null
      : Number(bangumiMetadata.score);
  const publicRatingCount = Number(bangumiMetadata?.ratingCount) || 0;
  const publicRank = Number.isInteger(bangumiMetadata?.rank)
    ? bangumiMetadata.rank
    : null;
  const hasPublicMetadata = Boolean(
    bangumiMetadata &&
      (publicRatingValue !== null ||
        publicRatingCount > 0 ||
        publicRank ||
        publicTags.length ||
        bangumiMetadata.summary),
  );

  return {
    ...record,
    coverUrl: normalizeCoverUrl(record.coverUrl),
    seasonLabel,
    year,
    yearLabel,
    releaseLabel,
    detailPath: `anime/${record.id}/`,
    ratingDisplay: formatRating(record.rating),
    ratingValue: record.rating === null ? "" : String(record.rating),
    hasRating: record.rating !== null,
    reviewHtml: record.review ? markdown.render(record.review) : "",
    noteHtml: record.note ? markdown.render(record.note) : "",
    reviewExcerpt: reviewText
      ? truncateText(reviewText, 92)
      : "还没有写下评价。",
    updatedLabel: formatDate(record.updatedAt),
    createdAtLabel: formatDateTime(record.createdAt),
    matchedAtLabel: record.match.matchedAt
      ? formatDateTime(record.match.matchedAt)
      : "无",
    hasPublicMetadata,
    mangaSourceHint,
    canLookupMangaSource,
    publicRating: publicRatingValue,
    publicRatingDisplay:
      publicRatingValue === null ? "" : publicRatingValue.toFixed(1),
    publicRatingCount,
    publicRatingCountLabel:
      publicRatingCount > 0
        ? `${countFormatter.format(publicRatingCount)} 人评分`
        : "",
    publicRank,
    publicRankLabel: publicRank ? `Bangumi 排名 #${publicRank}` : "",
    publicTags,
    publicTagOverflow: Math.max(
      0,
      (bangumiMetadata?.tags?.length ?? 0) - publicTags.length,
    ),
    publicSummary: bangumiMetadata?.summary ?? "",
    publicFetchedAtLabel: bangumiMetadata?.fetchedAt
      ? formatDateTime(bangumiMetadata.fetchedAt)
      : "",
    matchStatusLabel:
      MATCH_STATUS_LABELS[record.match.status] ?? record.match.status,
    matchMethodLabel:
      MATCH_METHOD_LABELS[record.match.method] ?? record.match.method,
    matchConfidenceLabel: `${Math.round(record.match.confidence * 100)}%`,
    sourceLinks,
    sourceCount: sourceLinks.length,
    searchText: [
      record.title,
      yearLabel,
      seasonLabel,
      record.match.matchedTitle ?? "",
      record.review,
      record.note,
      ...sourceLinks.map((link) => `${link.label} ${link.id}`),
    ]
      .join(" ")
      .replace(/\s+/gu, " ")
      .trim(),
  };
}

export function createRepositoryContext(config, environment = process.env) {
  const slug = String(
    environment.GITHUB_REPOSITORY || config.repository?.slug || "",
  ).trim();
  const branch = String(
    environment.GITHUB_REF_NAME || config.repository?.branch || "main",
  ).trim();

  if (slug && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(slug)) {
    throw new Error(`GitHub repository slug 不合法: ${slug}`);
  }

  return {
    slug,
    branch,
    url: slug ? `https://github.com/${slug}` : "",
  };
}

function createNunjucksEnvironment(templateDirectory) {
  const environment = new nunjucks.Environment(
    new nunjucks.FileSystemLoader(templateDirectory, {
      noCache: true,
      watch: false,
    }),
    {
      autoescape: true,
      throwOnUndefined: false,
    },
  );

  environment.addFilter("formatDate", (value) =>
    value ? formatDate(value) : "",
  );
  environment.addFilter("formatDateTime", (value) =>
    value ? formatDateTime(value) : "",
  );
  environment.addFilter(
    "markdown",
    (value) =>
      new nunjucks.runtime.SafeString(value ? markdown.render(value) : ""),
  );
  environment.addFilter(
    "json",
    (value) => new nunjucks.runtime.SafeString(JSON.stringify(value)),
  );

  return environment;
}

function dataVersion(...texts) {
  const hash = crypto.createHash("sha256");
  for (let index = 0; index < texts.length; index += 1) {
    if (index > 0) {
      hash.update("\n");
    }
    hash.update(String(texts[index] ?? ""));
  }
  return hash.digest("hex").slice(0, 16);
}

async function writeFile(filePath, contents) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  await fs.writeFile(filePath, contents);
}

async function collectFilesSorted(directory, baseDirectory = directory) {
  const entries = await fs.readdir(directory, { withFileTypes: true });
  entries.sort((left, right) => left.name.localeCompare(right.name, "en"));
  const files = [];
  for (const entry of entries) {
    const fullPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFilesSorted(fullPath, baseDirectory)));
    } else if (entry.isFile()) {
      files.push({
        fullPath,
        relativePath: path.relative(baseDirectory, fullPath).split(path.sep).join("/"),
      });
    }
  }
  return files;
}

async function hashDirectories(outputDirectory, relativeDirs, seed = "") {
  const hash = crypto.createHash("sha256");
  hash.update(String(seed));
  for (const relativeDir of relativeDirs) {
    const directory = path.join(outputDirectory, relativeDir);
    const files = await collectFilesSorted(directory, outputDirectory);
    for (const file of files) {
      hash.update("\0");
      hash.update(file.relativePath);
      hash.update("\0");
      hash.update(await fs.readFile(file.fullPath));
    }
  }
  return hash.digest("hex").slice(0, 16);
}

const ADMIN_VERSIONED_EXTENSIONS = new Set([".html", ".css", ".js", ".mjs"]);

function appendVersionQuery(specifier, version) {
  return specifier.includes("?") ? specifier : `${specifier}?v=${version}`;
}

function rewriteAdminModuleSpecifiers(source, version) {
  return source
    .replace(
      /(^[ \t]*(?:import|export)(?:\s+[\w$*,\s{}]+)?\s+from\s*["'])((?:\.\.?\/)[^"']+\.(?:m?js))(["'])/gmu,
      (match, prefix, specifier, suffix) =>
        `${prefix}${appendVersionQuery(specifier, version)}${suffix}`,
    )
    .replace(
      /(new\s+URL\(\s*["'])((?:\.\.?\/)[^"']+\.(?:m?js))(["']\s*,\s*import\.meta\.url\s*\))/gu,
      (match, prefix, specifier, suffix) =>
        `${prefix}${appendVersionQuery(specifier, version)}${suffix}`,
    );
}

async function versionAdminAssets(outputDirectory) {
  const hash = crypto.createHash("sha256");
  const targets = [];
  for (const relativeDir of ["admin", "scripts"]) {
    const directory = path.join(outputDirectory, relativeDir);
    const files = await collectFilesSorted(directory, outputDirectory);
    for (const file of files) {
      if (!ADMIN_VERSIONED_EXTENSIONS.has(path.extname(file.relativePath))) {
        continue;
      }
      const content = await fs.readFile(file.fullPath, "utf8");
      hash.update("\0");
      hash.update(file.relativePath);
      hash.update("\0");
      hash.update(content);
      targets.push({ ...file, content });
    }
  }
  const adminAssetVersion = hash.digest("hex").slice(0, 16);
  await Promise.all(
    targets.map(async (file) => {
      let updated = file.content;
      if (file.relativePath === "admin/index.html") {
        updated = updated
          .replace(
            /(href=["'])(\.\/styles\.css)(["'])/gu,
            (match, prefix, specifier, suffix) =>
              `${prefix}${appendVersionQuery(specifier, adminAssetVersion)}${suffix}`,
          )
          .replace(
            /(src=["'])(\.\/(?:config|app|catalog|duplicates)\.js)(["'])/gu,
            (match, prefix, specifier, suffix) =>
              `${prefix}${appendVersionQuery(specifier, adminAssetVersion)}${suffix}`,
          );
      } else if (file.relativePath.endsWith(".js") || file.relativePath.endsWith(".mjs")) {
        updated = rewriteAdminModuleSpecifiers(updated, adminAssetVersion);
      }
      if (updated !== file.content) {
        await fs.writeFile(file.fullPath, updated, "utf8");
      }
    }),
  );
  return adminAssetVersion;
}

function resolveStableUpdatedAt(candidates, fallbackIso) {
  let latest = Number.NEGATIVE_INFINITY;
  for (const value of candidates) {
    if (!value) {
      continue;
    }
    const parsed = Date.parse(String(value));
    if (Number.isFinite(parsed) && parsed > latest) {
      latest = parsed;
    }
  }
  return Number.isFinite(latest) ? new Date(latest).toISOString() : fallbackIso;
}

async function writePersonalRecommendationCache(outputDirectory, entries) {
  const payload = compactPersonalRecommendationCache(entries);
  const text = `${JSON.stringify(payload)}\n`;
  await writeFile(
    resolveInside(outputDirectory, "data", "similar-personal-cache.json"),
    text,
  );
  return text;
}

export async function buildSite(options = {}) {
  const root = path.resolve(options.root ?? defaultRoot);
  const now = options.now ?? new Date();
  const config = await loadSiteConfig(root);
  const validator = await compileRecordValidator(root);
  const indexValidator = await compileIndexValidator(root);
  const libraryData = await loadLibrary(root, {
    config,
    validator,
    indexValidator,
  });
  const watchingLibrary = await loadWatchingLibrary(root, { config });
  const bangumiCache = await loadBangumiCache(root, config);
  const publicBangumiData = await loadPublicBangumiData(root);
  const bangumiMetadataBySubject = new Map(
    bangumiCache.entries.map((entry) => [entry.subjectId, entry]),
  );
  const allEntries = libraryData.records;
  const publicEntries = allEntries.filter((record) => !record.deletedAt);
  const archivedTokens = new Set(
    publicEntries.flatMap((record) => recordIdentityTokens(record)),
  );
  const buildWarnings = [
    ...(libraryData.warnings ?? []),
    ...(watchingLibrary.warnings ?? []),
  ];
  const publicWatchingEntries = [];
  for (const entry of watchingLibrary.records) {
    if (entry.deletedAt) {
      continue;
    }
    const overlapToken = recordIdentityTokens(entry).find((token) =>
      archivedTokens.has(token),
    );
    if (overlapToken) {
      buildWarnings.push(
        `在追记录与已归档记录重叠，已在展示列表中隐藏: ${overlapToken} (${entry.id})`,
      );
      continue;
    }
    publicWatchingEntries.push(entry);
  }
  const watchingRecords = sortWatchingRecords(publicWatchingEntries).map(
    (record) =>
      createWatchingViewModel(
        record,
        bangumiMetadataBySubject.get(
          String(record.externalIds?.bangumi ?? "").trim(),
        ) ?? null,
      ),
  );
  const watchingStats = calculateWatchingStats(watchingRecords);

  const template = await loadTemplate(root, config.template);
  const repository = createRepositoryContext(config);
  const records = publicEntries
    .map((record) =>
      createRecordViewModel(
        record,
        bangumiMetadataBySubject.get(
          String(record.externalIds?.bangumi ?? "").trim(),
        ) ?? null,
      ),
    )
    .sort((left, right) => {
      const byYear = (right.year ?? -1) - (left.year ?? -1);
      const byUpdatedAt =
        new Date(right.updatedAt).getTime() -
        new Date(left.updatedAt).getTime();
      return byYear || byUpdatedAt || left.title.localeCompare(right.title, "zh-CN");
    });
  const insights = calculateInsights(records, now, config, {
    bangumiCacheEntries: bangumiCache.entries,
  });
  const stats = insights.summary;
  const buildTimestamp = now.toISOString();
  const generatedAt = resolveStableUpdatedAt(
    [
      ...publicEntries.flatMap((entry) => [entry.updatedAt, entry.createdAt]),
      ...publicWatchingEntries.flatMap((entry) => [
        entry.updatedAt,
        entry.createdAt,
      ]),
      ...bangumiCache.entries.map((entry) => entry.fetchedAt),
      publicBangumiData.snapshot?.generatedAt,
      publicBangumiData.catalog?.generatedAt,
    ],
    buildTimestamp,
  );
  const catalogMetadata = normalizePublicCatalogMetadata(
    publicBangumiData.catalog,
  );
  const discoveryRecommendations = buildDiscoveryRecommendations({
    publicSnapshot: publicBangumiData.snapshot,
    catalogMetadata,
    personalCacheEntries: bangumiCache.entries,
    records: publicEntries,
    generatedAt: buildTimestamp,
  });
  const outputDirectory = resolveInside(root, config.outputDirectory);
  const environment = createNunjucksEnvironment(template.directory);
  const generatedAtLabel = formatDateTime(generatedAt);
  const libraryDataVersion = dataVersion(
    libraryData.dataText,
    libraryData.indexText,
    watchingLibrary.text,
    bangumiCache.text,
    publicBangumiData.snapshotText,
    publicBangumiData.catalogText,
  );
  const publicDataVersion = dataVersion(
    publicBangumiData.snapshotText,
    publicBangumiData.catalogText,
  );
  const libraryOnlyVersion = dataVersion(
    libraryData.dataText,
    libraryData.indexText,
  );

  await fs.rm(outputDirectory, { recursive: true, force: true });
  await fs.mkdir(outputDirectory, { recursive: true });
  const personalCacheText = await writePersonalRecommendationCache(
    outputDirectory,
    bangumiCache.entries,
  );
  const personalCacheVersion = dataVersion(personalCacheText);
  await writeFile(
    resolveInside(outputDirectory, "data", "recommendations.json"),
    `${JSON.stringify(discoveryRecommendations)}\n`,
  );
  await fs.cp(
    path.join(template.directory, template.manifest.assets),
    path.join(outputDirectory, "assets"),
    { recursive: true },
  );
  const browserScripts = [
    "library-data.mjs",
    "catalog-data.mjs",
    "duplicate-data.mjs",
    "admin-data.mjs",
    "site-settings.mjs",
    "insights-data.mjs",
    "bangumi-cache-data.mjs",
    "watching-data.mjs",
    "recommendations.mjs",
    "manga-source-data.mjs",
  ];
  await fs.mkdir(path.join(outputDirectory, "scripts"), { recursive: true });
  await Promise.all([
    fs.copyFile(
      path.join(root, "scripts", "share-card.js"),
      path.join(outputDirectory, "assets", "share.js"),
    ),
    fs.copyFile(
      path.join(root, "scripts", "similar.js"),
      path.join(outputDirectory, "assets", "similar.js"),
    ),
    fs.copyFile(
      path.join(root, "scripts", "similar-worker.js"),
      path.join(outputDirectory, "assets", "similar-worker.js"),
    ),
    fs.copyFile(
      path.join(root, "scripts", "similar.css"),
      path.join(outputDirectory, "assets", "similar.css"),
    ),
    fs.copyFile(
      path.join(root, "scripts", "recommendations.js"),
      path.join(outputDirectory, "assets", "recommendations.js"),
    ),
    fs.copyFile(
      path.join(root, "scripts", "recommendations.css"),
      path.join(outputDirectory, "assets", "recommendations.css"),
    ),
    fs.copyFile(
      path.join(root, "scripts", "watching.css"),
      path.join(outputDirectory, "assets", "watching.css"),
    ),
    fs.copyFile(
      path.join(root, "scripts", "manga-source.js"),
      path.join(outputDirectory, "assets", "manga-source.js"),
    ),
    fs.copyFile(
      path.join(root, "scripts", "manga-source.css"),
      path.join(outputDirectory, "assets", "manga-source.css"),
    ),
    ...browserScripts.map((file) =>
      fs.copyFile(
        path.join(root, "scripts", file),
        path.join(outputDirectory, "scripts", file),
      ),
    ),
  ]);
  const assetVersion = await hashDirectories(
    outputDirectory,
    ["assets", "scripts"],
    PROJECT_VERSION,
  );
  const detailSimilarSources = {
    publicEndpoint: "../../admin/bangumi-public.json",
    publicVersion: publicDataVersion,
    catalogEndpoint: "../../admin/bangumi-public-catalog.json",
    personalEndpoint: "../../data/similar-personal-cache.json",
    personalVersion: personalCacheVersion,
    libraryEndpoint: "../../data/library.json",
    libraryVersion: libraryOnlyVersion,
    workerEndpoint: "../../assets/similar-worker.js",
    moduleEndpoint: "../../scripts/recommendations.mjs",
  };

  const common = {
    site: config.site,
    repository,
    generatedAt,
    generatedAtLabel,
    dataVersion: libraryDataVersion,
    projectVersion: PROJECT_VERSION,
    assetVersion,
    share: normalizeShareConfig(config.share, config.template),
    mangaPrompt: normalizeMangaPromptConfig(config.mangaPrompt),
    dataEndpoint: "data/library.json",
    watchingEndpoint: "data/watching.json",
    watchingRecords,
    watchingStats,
  };

  const indexContext = {
    ...common,
    pageTitle: config.site.title,
    pageDescription: config.site.description,
    homeUrl: "./",
    assetRoot: "./assets/",
    records,
    stats,
  };
  const indexHtml = environment.render(
    template.manifest.entrypoints.index,
    indexContext,
  );
  await writeFile(path.join(outputDirectory, "index.html"), indexHtml);

  const insightsContext = {
    ...common,
    pageTitle: `数据洞察 | ${config.site.title}`,
    pageDescription: `${config.site.title}的收录趋势、年代分布与评分习惯。`,
    homeUrl: "../",
    assetRoot: "../assets/",
    insights,
    currentDataUrl: "../data/library.json",
  };
  const insightsHtml = environment.render(
    template.manifest.entrypoints.insights,
    insightsContext,
  );
  await writeFile(
    path.join(outputDirectory, "insights", "index.html"),
    insightsHtml,
  );

  const compareContext = {
    ...common,
    pageTitle: `同好对比 | ${config.site.title}`,
    pageDescription: `比较 ${config.site.title} 与另一位同好的收藏重合、年代偏好、评分习惯和标签口味。`,
    homeUrl: "../",
    assetRoot: "../assets/",
    currentDataUrl: "../data/library.json",
  };
  const compareHtml = environment.render(
    template.manifest.entrypoints.compare,
    compareContext,
  );
  await writeFile(
    path.join(outputDirectory, "compare", "index.html"),
    compareHtml,
  );

  const recommendationsContext = {
    ...common,
    pageTitle: `作品推荐 | ${config.site.title}`,
    pageDescription: `根据 ${config.site.title} 的评分与标签偏好，从 Bangumi 公共索引中整理下一份片单。`,
    homeUrl: "../",
    assetRoot: "../assets/",
    recommendationsEndpoint: "../data/recommendations.json",
  };
  const recommendationsHtml = environment.render(
    template.manifest.entrypoints.recommendations,
    recommendationsContext,
  );
  await writeFile(
    path.join(outputDirectory, "recommendations", "index.html"),
    recommendationsHtml,
  );

  for (const record of records) {
    const detailContext = {
      ...common,
      pageTitle: `${record.title} | ${config.site.title}`,
      pageDescription:
        markdownToText(record.review) || `${record.title} 的私人番剧档案`,
      homeUrl: "../../",
      assetRoot: "../../assets/",
      record,
      similarSources: detailSimilarSources,
      repositoryEditUrl: repository.url
        ? `${repository.url}/edit/${repository.branch}/${config.dataFile}`
        : "",
    };
    const detailHtml = environment.render(
      template.manifest.entrypoints.detail,
      detailContext,
    );
    await writeFile(
      path.join(outputDirectory, "anime", record.id, "index.html"),
      detailHtml,
    );
  }

  const watchingRelativePath = config.watchingFile ?? WATCHING_JSONL_PATH;
  if (template.manifest.entrypoints?.watching) {
    const watchingHtml = environment.render(
      template.manifest.entrypoints.watching,
      {
        ...common,
        pageTitle: `正在追 | ${config.site.title}`,
        pageDescription: `${config.site.title}正在追看的番剧进度与暂评分。`,
        homeUrl: "../",
        assetRoot: "../assets/",
      },
    );
    await writeFile(
      path.join(outputDirectory, "watching", "index.html"),
      watchingHtml,
    );
  }

  for (const record of watchingRecords) {
    const watchingDetailHtml = environment.render(
      template.manifest.entrypoints.detail,
      {
        ...common,
        pageTitle: `${record.title}（${record.watchedEpisodeShort}） | ${config.site.title}`,
        pageDescription:
          markdownToText(record.review) ||
          `${record.title} · ${record.watchedEpisodeLabel}`,
        homeUrl: "../../",
        assetRoot: "../../assets/",
        record,
        similarSources: null,
        repositoryEditUrl: repository.url
          ? `${repository.url}/edit/${repository.branch}/${watchingRelativePath}`
          : "",
      },
    );
    await writeFile(
      path.join(outputDirectory, "watching", record.id, "index.html"),
      watchingDetailHtml,
    );
  }

  const notFoundHtml = environment.render(
    template.manifest.entrypoints.notFound,
    {
      ...common,
      pageTitle: `页面不存在 | ${config.site.title}`,
      pageDescription: "没有找到这个番剧档案页面。",
      homeUrl: "./",
      assetRoot: "./assets/",
    },
  );
  await writeFile(path.join(outputDirectory, "404.html"), notFoundHtml);

  const library = {
    schemaVersion: 1,
    generatedAt,
    dataVersion: libraryDataVersion,
    site: {
      title: config.site.title,
      description: config.site.description,
      language: config.site.language,
    },
    itemCount: records.length,
    items: libraryData.index
      .filter((entry) => !entry.deletedAt)
      .map((entry) => ({
        ...entry,
        coverUrl: normalizeCoverUrl(entry.coverUrl),
        detailPath: `anime/${entry.id}/`,
        sourceLinks: createSourceLinks(entry.externalIds),
      })),
  };
  await writeFile(
    path.join(outputDirectory, "data/library.json"),
    `${JSON.stringify(library)}\n`,
  );
  const watchingPayload = {
    schemaVersion: 1,
    generatedAt,
    dataVersion: libraryDataVersion,
    itemCount: watchingRecords.length,
    stats: watchingStats,
    items: watchingRecords.map((record) => ({
      schemaVersion: 1,
      id: record.id,
      title: record.title,
      rating: record.rating,
      watchedEpisode: record.watchedEpisode,
      watchedEpisodeLabel: record.watchedEpisodeLabel,
      reviewExcerpt: record.reviewExcerpt,
      coverUrl: record.coverUrl,
      externalIds: record.externalIds ?? {},
      season: record.season ?? null,
      detailPath: record.detailPath,
      sourceLinks: record.sourceLinks,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    })),
  };
  await writeFile(
    path.join(outputDirectory, "data/watching.json"),
    `${JSON.stringify(watchingPayload)}\n`,
  );
  await writeFile(path.join(outputDirectory, ".nojekyll"), "");
  await fs.cp(
    path.join(root, "admin"),
    path.join(outputDirectory, "admin"),
    { recursive: true },
  );
  await writeFile(
    path.join(outputDirectory, "admin", "config.js"),
    `window.ANIME_ADMIN_CONFIG = ${JSON.stringify(
      {
        mode: "github",
        repository: repository.slug,
        branch: repository.branch,
        presentation: {
          site: config.site,
          template: config.template,
          share: normalizeShareConfig(config.share, config.template),
          insights: config.insights ?? {},
          mangaPrompt: normalizeMangaPromptConfig(config.mangaPrompt),
        },
      },
      null,
      2,
    )};\n`,
  );

  const adminAssetVersion = await versionAdminAssets(outputDirectory);

  return {
    outputDirectory,
    entryCount: records.length,
    watchingCount: watchingRecords.length,
    generatedAt,
    assetVersion,
    adminAssetVersion,
    template: config.template,
    warnings: buildWarnings,
  };
}

const isDirectRun =
  process.argv[1] &&
  pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;

if (isDirectRun) {
  try {
    const result = await buildSite();
    for (const warning of result.warnings ?? []) {
      console.warn(`构建警告: ${warning}`);
    }
    console.log(
      `已构建 ${result.entryCount} 条记录、${result.watchingCount} 条在追，模板 ${result.template}，输出 ${result.outputDirectory}`,
    );
  } catch (error) {
    console.error(`构建失败: ${error.message}`);
    process.exitCode = 1;
  }
}
