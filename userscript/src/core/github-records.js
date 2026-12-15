import { normalizeCoverUrl } from "./cover-url.js";
import { createSeasonDescriptor } from "./season.js";
import { normalizeTitle } from "./title-normalize.js";
import {
  ANIME_INDEX_JSONL_PATH,
  ANIME_JSONL_PATH,
  BACKUP_DIRECTORY,
  MAX_BACKUP_SNAPSHOTS,
  WATCHING_JSONL_PATH,
  buildAnimeIndex,
  createBackupSnapshot,
  parseJsonl,
  removeRecordsById,
  serializeJsonl,
  upsertRecord,
} from "./record-jsonl.js";
import {
  WATCH_MODES,
  hasNumericRating,
  isActiveRecord,
  parseWatchedEpisodeInput,
  sanitizeWatchedEpisode,
} from "./watching.js";
import {
  requestJson,
  toErrorMessage,
} from "./network.js";

export const TEMPLATE_REPOSITORY = "zjsycwmrbig/MyAnimeLife";
export const TEMPLATE_GENERATE_URL =
  `https://github.com/${TEMPLATE_REPOSITORY}/generate`;
export const TEMPLATE_REPOSITORY_API_URL =
  `https://api.github.com/repos/${TEMPLATE_REPOSITORY}`;
export const FINE_GRAINED_TOKEN_URL =
  "https://github.com/settings/personal-access-tokens/new";
export const GITHUB_PAGES_DOCS_URL =
  "https://docs.github.com/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site";

const API_ROOT = "https://api.github.com";
const MAX_REVIEW_LENGTH = 20000;
const LIBRARY_CACHE_MS = 5 * 60 * 1000;
const DUPLICATE_SCORE_THRESHOLD = 0.72;
const MAX_PUBLISH_ATTEMPTS = 3;
const RETRYABLE_GITHUB_STATUS_CODES = new Set([
  408,
  425,
  429,
  500,
  502,
  503,
  504,
]);

export class DuplicateRecordError extends Error {
  constructor(duplicates, scannedCount = 0, options = {}) {
    super(`发现 ${duplicates.length} 条疑似重复记录，请确认如何处理`);
    this.name = "DuplicateRecordError";
    this.code = "DUPLICATE_RECORDS";
    this.duplicates = duplicates;
    this.scannedCount = scannedCount;
    if (options.archiveFromWatching) {
      this.archiveFromWatching = true;
    }
    if (options.watchingRecordId) {
      this.watchingRecordId = cleanString(options.watchingRecordId) || null;
    }
  }
}

export class AlreadyArchivedError extends Error {
  constructor(existingRecord) {
    const title = cleanString(existingRecord?.title) || "该番剧";
    const scoreHint = hasNumericRating(existingRecord)
      ? `（当前评分 ${existingRecord.rating}/10）`
      : "（已归档）";
    super(`《${title}》已在已评分档案库中${scoreHint}，无法重复加入正在追`);
    this.name = "AlreadyArchivedError";
    this.code = "ALREADY_ARCHIVED";
    this.existingRecord = existingRecord ?? null;
  }
}

function cleanString(value) {
  return String(value ?? "").trim();
}

function commitTitle(value) {
  return cleanString(value).replace(/\s+/gu, " ").slice(0, 48);
}

function commitTitleSummary(records, limit = 5) {
  const titles = [...new Set(
    (records ?? []).map((record) => commitTitle(record?.title)).filter(Boolean),
  )];
  if (!titles.length) {
    return "";
  }
  const visible = titles.slice(0, limit);
  const suffix = titles.length > visible.length ? ` 等 ${titles.length} 部` : "";
  return `${visible.join("、")}${suffix}`;
}

function fnv1a(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function createDuplicateRecordId(baseId, records, now) {
  const occupiedIds = new Set(
    (records ?? []).map((record) => cleanString(record?.id)).filter(Boolean),
  );
  const compactTimestamp =
    cleanString(now)
      .replace(/[^0-9a-z]/giu, "")
      .toLocaleLowerCase()
      .slice(0, 20) || fnv1a(now);
  let counter = 1;

  while (counter < 1000) {
    const suffix = `-copy-${compactTimestamp}${
      counter > 1 ? `-${counter}` : ""
    }`;
    const prefix = (cleanString(baseId) || "anime").slice(
      0,
      Math.max(3, 64 - suffix.length),
    );
    const candidate = `${prefix}${suffix}`;
    if (!occupiedIds.has(candidate)) {
      return candidate;
    }
    counter += 1;
  }
  throw new Error("无法为重复番剧生成新的记录 ID");
}

function itemDisplayTitle(item) {
  const chineseName = item?.names?.find((name) =>
    /[\u3400-\u9fff]/u.test(String(name ?? "")),
  );
  return item?.displayTitle || chineseName || item?.title || "";
}

function manuallyNormalizeItemId(text) {
  return cleanString(text)
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(/[^a-z0-9\u3400-\u9fff]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 46);
}

export function parseGithubRepository(repositoryUrl) {
  const raw = cleanString(repositoryUrl);
  if (!raw) {
    throw new Error("请填写 GitHub 仓库地址");
  }

  let owner;
  let repo;
  if (/^[a-z0-9_.-]+\/[a-z0-9_.-]+(?:\.git)?$/iu.test(raw)) {
    [owner, repo] = raw.split("/");
    repo = repo.replace(/\.git$/iu, "");
  } else {
    let parsed;
    try {
      parsed = new URL(raw);
    } catch {
      throw new Error("GitHub 仓库地址格式不正确");
    }
    if (
      parsed.protocol !== "https:" ||
      !["github.com", "www.github.com"].includes(
        parsed.hostname.toLocaleLowerCase(),
      )
    ) {
      throw new Error("仓库地址必须来自 github.com");
    }
    const parts = parsed.pathname
      .replace(/\.git$/iu, "")
      .split("/")
      .filter(Boolean);
    if (parts.length !== 2) {
      throw new Error("请填写 GitHub 仓库主页地址，例如 owner/repo");
    }
    [owner, repo] = parts;
  }

  if (
    !/^[a-z0-9_.-]+$/iu.test(owner ?? "") ||
    !/^[a-z0-9_.-]+$/iu.test(repo ?? "")
  ) {
    throw new Error("GitHub 仓库地址格式不正确");
  }

  return {
    owner,
    repo: repo.replace(/\.git$/iu, ""),
    fullName: `${owner}/${repo.replace(/\.git$/iu, "")}`,
    webUrl: `https://github.com/${owner}/${repo.replace(/\.git$/iu, "")}`,
  };
}

export function deriveGithubUrls(repositoryUrl, branch = "main") {
  const repository = parseGithubRepository(repositoryUrl);
  const safeBranch = cleanString(branch) || "main";
  const pagesBaseUrl =
    repository.repo.toLocaleLowerCase() ===
    `${repository.owner.toLocaleLowerCase()}.github.io`
      ? `https://${repository.owner}.github.io/`
      : `https://${repository.owner}.github.io/${repository.repo}/`;
  return {
    ...repository,
    branch: safeBranch,
    apiUrl: `${API_ROOT}/repos/${encodeURIComponent(
      repository.owner,
    )}/${encodeURIComponent(repository.repo)}`,
    pagesBaseUrl,
    pagesLibraryUrl: `${pagesBaseUrl}data/library.json`,
    rawLibraryUrl: `https://raw.githubusercontent.com/${repository.owner}/${
      repository.repo
    }/${safeBranch
      .split("/")
      .map(encodeURIComponent)
      .join("/")}/dist/data/library.json`,
    contentsUrl: `${API_ROOT}/repos/${encodeURIComponent(
      repository.owner,
    )}/${encodeURIComponent(repository.repo)}/contents`,
  };
}

export function externalIdsForItem(item, selectedResult = null) {
  const sites = item?.sites ?? {};
  const candidateSites = selectedResult?.item?.sites ?? {};
  const result = {};
  const bangumi = cleanString(sites.bangumi ?? candidateSites.bangumi);
  const bilibiliMedia = cleanString(
    sites.bilibili ?? candidateSites.bilibili,
  );
  const anilist = cleanString(
    sites.aniList ?? sites.anilist ?? candidateSites.aniList ?? candidateSites.anilist,
  );
  const mal = cleanString(sites.mal ?? candidateSites.mal);
  const bilibiliSeason = cleanString(
    selectedResult?.bilibiliMetadata?.seasonId ??
      selectedResult?.seasonId ??
      item?.season?.bilibiliSeason,
  );
  if (bangumi) {
    result.bangumi = bangumi;
  }
  if (bilibiliMedia) {
    result.bilibiliMedia = bilibiliMedia;
  }
  if (bilibiliSeason) {
    result.bilibiliSeason = bilibiliSeason;
  }
  if (anilist) {
    result.anilist = anilist;
  }
  if (mal) {
    result.mal = mal;
  }
  return result;
}

export function recordIdsForItem(item, selectedResult = null) {
  const externalIds = externalIdsForItem(item, selectedResult);
  const ids = [
    externalIds.bilibiliSeason
      ? `bili-ss${externalIds.bilibiliSeason}`
      : null,
    externalIds.bilibiliMedia
      ? `bili-${externalIds.bilibiliMedia}`
      : null,
    externalIds.bangumi ? `bgm-${externalIds.bangumi}` : null,
    externalIds.anilist ? `anilist-${externalIds.anilist}` : null,
    externalIds.mal ? `mal-${externalIds.mal}` : null,
  ].filter(Boolean);
  if (!ids.length) {
    const title = itemDisplayTitle(item) || "untitled";
    const slug = manuallyNormalizeItemId(title) || "untitled";
    ids.push(`manual-${slug}-${fnv1a(title)}`.slice(0, 64));
  }
  return [...new Set(ids)];
}

function recordIdentityTokens(record) {
  const externalIds = record?.externalIds ?? {};
  return [
    cleanString(record?.id),
    cleanString(externalIds.bilibiliSeason)
      ? `bili-ss${cleanString(externalIds.bilibiliSeason)}`
      : "",
    cleanString(externalIds.bilibiliMedia)
      ? `bili-${cleanString(externalIds.bilibiliMedia)}`
      : "",
    cleanString(externalIds.bangumi)
      ? `bgm-${cleanString(externalIds.bangumi)}`
      : "",
    cleanString(externalIds.anilist)
      ? `anilist-${cleanString(externalIds.anilist)}`
      : "",
    cleanString(externalIds.mal) ? `mal-${cleanString(externalIds.mal)}` : "",
  ].filter(Boolean);
}

function findActiveRecordMatches(records, ids, preferredId = null) {
  const active = (records ?? []).filter(isActiveRecord);
  const preferred = cleanString(preferredId);
  const idSet = new Set((ids ?? []).map(cleanString).filter(Boolean));
  const matches = [];
  const seen = new Set();

  const pushMatch = (entry) => {
    const key = cleanString(entry?.id);
    if (!entry || (key && seen.has(key))) {
      return;
    }
    if (key) {
      seen.add(key);
    }
    matches.push(entry);
  };

  if (preferred) {
    for (const entry of active) {
      if (cleanString(entry.id) === preferred) {
        pushMatch(entry);
      }
    }
  }
  for (const entry of active) {
    if (idSet.has(cleanString(entry.id))) {
      pushMatch(entry);
    }
  }
  for (const entry of active) {
    if (recordIdentityTokens(entry).some((token) => idSet.has(token))) {
      pushMatch(entry);
    }
  }
  return matches;
}

function findActiveRecordMatch(records, ids, preferredId = null) {
  return findActiveRecordMatches(records, ids, preferredId)[0] ?? null;
}

function seasonKeyFromExternalIds(externalIds = {}) {
  for (const [source, id] of Object.entries(externalIds)) {
    if (cleanString(id)) {
      return `${source}:${cleanString(id)}`;
    }
  }
  return null;
}

export function seasonForItem(item, selectedResult = null) {
  if (!item) {
    return null;
  }
  const externalIds = externalIdsForItem(item, selectedResult);
  const bilibiliMetadata = selectedResult?.bilibiliMetadata ?? null;
  return createSeasonDescriptor({
    key:
      cleanString(item.season?.key) ||
      cleanString(item.id) ||
      seasonKeyFromExternalIds(externalIds),
    title: itemDisplayTitle(item),
    names: [
      item.title,
      ...(Array.isArray(item.names) ? item.names : []),
      bilibiliMetadata?.seasonTitle,
      bilibiliMetadata?.title,
    ].filter(Boolean),
    begin: item.begin,
    year: item.year,
    season: item.season,
  });
}

export function seasonForRecord(record) {
  if (!record) {
    return null;
  }
  return createSeasonDescriptor({
    key:
      cleanString(record.season?.key) ||
      cleanString(record.id) ||
      seasonKeyFromExternalIds(record.externalIds),
    title: record.title,
    names: [record.match?.matchedTitle].filter(Boolean),
    begin: record.season?.begin ?? record.begin,
    year: record.season?.year,
    season: record.season,
  });
}

function sanitizeRating(value, fallback = null) {
  if (value === null || value === undefined || cleanString(value) === "") {
    return fallback;
  }
  const rating = Number(value);
  return Number.isFinite(rating) && rating >= 0 && rating <= 10
    ? Math.round(rating * 10) / 10
    : fallback;
}

function nextRecordTimestamp(previous, now) {
  const currentTime = new Date(now).getTime();
  const previousTime = new Date(previous).getTime();
  if (
    Number.isFinite(currentTime) &&
    Number.isFinite(previousTime) &&
    currentTime <= previousTime
  ) {
    return new Date(previousTime + 1).toISOString();
  }
  return now;
}

function matchMethod(selectedResult, aiResult) {
  if (selectedResult?.manualSelection) {
    return "manual";
  }
  const matchedBy = Array.isArray(selectedResult?.matchedBy)
    ? selectedResult.matchedBy
    : [];
  if (
    matchedBy.some((method) =>
      ["bilibili-id", "bilibili-api-id", "site-id"].includes(method),
    )
  ) {
    return "site-id";
  }
  if (matchedBy.includes("exact")) {
    return "title-exact";
  }
  if (
    matchedBy.some((method) => ["fuzzy", "substring"].includes(method))
  ) {
    return "title-fuzzy";
  }
  return aiResult ? "ai" : "manual";
}

export function createAnimeRecord({
  item,
  selectedResult = null,
  aiResult = null,
  id,
  rating,
  review,
  now = new Date().toISOString(),
}) {
  const title = itemDisplayTitle(item).slice(0, 200);
  if (!title) {
    throw new Error("无法为没有标题的番剧创建 GitHub 记录");
  }
  const manual = Boolean(selectedResult?.manualSelection);
  const externalIds = externalIdsForItem(item, selectedResult);
  return {
    $schema: "../../schemas/anime.schema.json",
    schemaVersion: 1,
    id,
    title,
    rating: sanitizeRating(rating),
    review: cleanString(review).slice(0, MAX_REVIEW_LENGTH),
    coverUrl: normalizeCoverUrl(item?.coverUrl),
    note: "",
    externalIds,
    season: seasonForItem(item, selectedResult),
    match: {
      status: manual ? "manual" : "matched",
      method: matchMethod(selectedResult, aiResult),
      source: "bangumi-data",
      confidence: Math.max(
        0,
        Math.min(1, Number(selectedResult?.confidence) || (manual ? 1 : 0)),
      ),
      matchedTitle: cleanString(item?.title) || null,
      matchedAt: now,
    },
    createdAt: now,
    updatedAt: now,
  };
}

export function mergeAnimeRecord(
  existingRecord,
  {
    item,
    selectedResult = null,
    aiResult = null,
    id,
    rating,
    review,
    now = new Date().toISOString(),
  },
) {
  if (!existingRecord) {
    return createAnimeRecord({
      item,
      selectedResult,
      aiResult,
      id,
      rating,
      review,
      now,
    });
  }

  const updated = {
    ...existingRecord,
    $schema: "../../schemas/anime.schema.json",
    id: cleanString(existingRecord.id) || id,
    rating: sanitizeRating(rating),
    review: cleanString(review).slice(0, MAX_REVIEW_LENGTH),
    updatedAt: nextRecordTimestamp(existingRecord.updatedAt, now),
  };
  delete updated.watchedEpisode;
  delete updated.deletedAt;
  const season = seasonForItem(item, selectedResult);
  if (season) {
    updated.season = season;
  }
  return updated;
}

export function createWatchingRecord({
  item,
  selectedResult = null,
  aiResult = null,
  id,
  rating,
  review,
  watchedEpisode = null,
  now = new Date().toISOString(),
}) {
  const base = createAnimeRecord({
    item,
    selectedResult,
    aiResult,
    id,
    rating,
    review,
    now,
  });
  return {
    ...base,
    $schema: "../../schemas/watching.schema.json",
    watchedEpisode: sanitizeWatchedEpisode(watchedEpisode, null),
  };
}

export function mergeWatchingRecord(
  existingRecord,
  {
    item,
    selectedResult = null,
    aiResult = null,
    id,
    rating,
    review,
    watchedEpisode = null,
    now = new Date().toISOString(),
  },
) {
  if (!existingRecord) {
    return createWatchingRecord({
      item,
      selectedResult,
      aiResult,
      id,
      rating,
      review,
      watchedEpisode,
      now,
    });
  }
  const incomingExternalIds = externalIdsForItem(item, selectedResult);
  const mergedExternalIds = {
    ...(existingRecord.externalIds ?? {}),
    ...incomingExternalIds,
  };
  const updated = {
    ...existingRecord,
    $schema: "../../schemas/watching.schema.json",
    id: cleanString(existingRecord.id) || id,
    rating: sanitizeRating(rating),
    review: cleanString(review).slice(0, MAX_REVIEW_LENGTH),
    watchedEpisode: sanitizeWatchedEpisode(watchedEpisode, null),
    coverUrl:
      normalizeCoverUrl(existingRecord.coverUrl) ||
      normalizeCoverUrl(item?.coverUrl),
    externalIds: mergedExternalIds,
    updatedAt: nextRecordTimestamp(existingRecord.updatedAt, now),
  };
  delete updated.deletedAt;
  const season = seasonForItem(item, selectedResult);
  if (season) {
    updated.season = season;
  }
  return updated;
}

function normalizeComparable(value) {
  return normalizeTitle(value);
}

function titleSimilarity(left, right) {
  const a = normalizeComparable(left);
  const b = normalizeComparable(right);
  if (!a || !b) {
    return 0;
  }
  if (a === b) {
    return 1;
  }
  const shorter = a.length <= b.length ? a : b;
  const longer = a.length > b.length ? a : b;
  if (shorter.length >= 4 && longer.includes(shorter)) {
    return 0.92;
  }

  const leftPairs = new Map();
  for (let index = 0; index < a.length - 1; index += 1) {
    const pair = a.slice(index, index + 2);
    leftPairs.set(pair, (leftPairs.get(pair) ?? 0) + 1);
  }
  let overlap = 0;
  for (let index = 0; index < b.length - 1; index += 1) {
    const pair = b.slice(index, index + 2);
    const count = leftPairs.get(pair) ?? 0;
    if (count) {
      overlap += 1;
      leftPairs.set(pair, count - 1);
    }
  }
  const total = Math.max(0, a.length - 1) + Math.max(0, b.length - 1);
  return total ? (overlap * 2) / total : 0;
}

function bestTitleSimilarity(incomingTitles, existingTitles) {
  let best = 0;
  for (const incoming of incomingTitles) {
    for (const existing of existingTitles) {
      best = Math.max(best, titleSimilarity(incoming, existing));
    }
  }
  return best;
}

function duplicateCandidate(
  incoming,
  existing,
  score,
  reason,
  titleScore,
  kind = "similar",
) {
  return {
    kind,
    id: cleanString(existing.id) || null,
    title: itemDisplayTitle(existing) || cleanString(existing.title),
    season: seasonForRecord(existing),
    score: Math.round(score * 100) / 100,
    reason,
    titleScore: Math.round(titleScore * 100) / 100,
    updatedAt: cleanString(existing.updatedAt) || null,
  };
}

function compareRecordDuplicate({
  item,
  selectedResult,
  aiResult,
  existing,
}) {
  const incomingIds = recordIdsForItem(item, selectedResult);
  const existingIdentityTokens = new Set(recordIdentityTokens(existing));
  const matchingIds = incomingIds.filter((id) =>
    existingIdentityTokens.has(cleanString(id)),
  );
  if (matchingIds.length) {
    return duplicateCandidate(
      item,
      existing,
      1,
      `个人仓库中已存在同一番剧：${matchingIds.join("、")}`,
      1,
      "existing",
    );
  }

  const incomingSeason = seasonForItem(item, selectedResult);
  const existingSeason = seasonForRecord(existing);
  if (
    incomingSeason?.number &&
    existingSeason?.number &&
    incomingSeason.number !== existingSeason.number
  ) {
    return null;
  }
  if (
    incomingSeason?.year &&
    existingSeason?.year &&
    incomingSeason.year !== existingSeason.year
  ) {
    return null;
  }

  const incomingExternalIds = externalIdsForItem(item, selectedResult);
  const existingExternalIds = existing?.externalIds ?? {};
  const sharedExternalIds = Object.entries(incomingExternalIds).filter(
    ([source, id]) =>
      cleanString(id) &&
      cleanString(existingExternalIds[source]) === cleanString(id),
  );
  if (sharedExternalIds.length) {
    return duplicateCandidate(
      item,
      existing,
      1,
      `相同站点索引：${sharedExternalIds
        .map(([source, id]) => `${source}:${id}`)
        .join("、")}`,
      1,
      "existing",
    );
  }

  const incomingTitles = [
    itemDisplayTitle(item),
    item?.title,
    ...(item?.names ?? []),
    aiResult?.title,
    ...(aiResult?.alternateTitles ?? []),
  ]
    .map(cleanString)
    .filter(Boolean);
  const existingTitles = [
    existing?.title,
    existing?.match?.matchedTitle,
    ...(existing?.aliases ?? []),
  ]
    .map(cleanString)
    .filter(Boolean);
  const titleScore = bestTitleSimilarity(incomingTitles, existingTitles);
  let score = 0;
  let reason = "";

  if (
    incomingSeason?.key &&
    existingSeason?.key &&
    incomingSeason.key === existingSeason.key
  ) {
    score = 0.98;
    reason = "相同季度身份";
  } else if (
    incomingSeason?.number &&
    existingSeason?.number &&
    incomingSeason.number === existingSeason.number &&
    titleScore >= 0.86
  ) {
    score = 0.94;
    reason = `同一季度：第${incomingSeason.number}季`;
  } else if (titleScore === 1) {
    score = 0.86;
    reason = "标题完全一致，季度信息不足以区分";
  } else if (titleScore >= 0.9) {
    score = 0.79;
    reason = "标题高度相似，季度信息不足以区分";
  } else if (titleScore >= 0.82) {
    score = 0.73;
    reason = "标题较相似，建议人工确认";
  }

  return score >= DUPLICATE_SCORE_THRESHOLD
    ? duplicateCandidate(item, existing, score, reason, titleScore)
    : null;
}

function encodeBase64Utf8(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

function decodeBase64Utf8(value) {
  const binary = atob(String(value ?? "").replace(/\s+/gu, ""));
  const bytes = Uint8Array.from(binary, (character) =>
    character.charCodeAt(0),
  );
  return new TextDecoder().decode(bytes);
}

function githubHeaders(token, includeContentType = false) {
  const headers = {
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (includeContentType) {
    headers["Content-Type"] = "application/json; charset=utf-8";
  }
  if (cleanString(token)) {
    headers.Authorization = `Bearer ${cleanString(token)}`;
  }
  return headers;
}

function isNotFound(error) {
  if (Number(error?.status) === 404) {
    return true;
  }
  return /^HTTP 404\b/u.test(toErrorMessage(error));
}

function isConflict(error) {
  return [409, 422].includes(Number(error?.status));
}

function isRetryableGithubError(error) {
  if (!error) {
    return false;
  }
  if (
    Number(error.status) === 0 ||
    RETRYABLE_GITHUB_STATUS_CODES.has(Number(error.status))
  ) {
    return true;
  }
  return (
    Number(error.status) === 403 &&
    (Number(error.retryAfterMs) > 0 ||
      /rate limit|secondary rate|abuse detection/iu.test(
        String(error.body ?? error.message ?? ""),
      ))
  );
}

function encodePath(value) {
  return String(value)
    .split("/")
    .map((segment) => encodeURIComponent(segment))
    .join("/");
}

function reportProgress(options, phase, message, detail = {}) {
  try {
    options?.onProgress?.({
      phase,
      message,
      at: new Date().toISOString(),
      ...detail,
    });
  } catch {
    // Progress reporting must never interrupt a save.
  }
}

function progressRetryHandler(options, phase, label) {
  return (retry) => {
    const seconds = Math.max(1, Math.ceil(Number(retry.delayMs) / 1000));
    reportProgress(
      options,
      "retry",
      `${label}遇到临时网络问题，${seconds} 秒后自动重试（${retry.nextAttempt}/${retry.maxAttempts}）`,
      {
        attempt: retry.attempt,
        nextAttempt: retry.nextAttempt,
        maxAttempts: retry.maxAttempts,
        delayMs: retry.delayMs,
        status: retry.status,
        networkRetry: true,
      },
    );
  };
}

function parseContentResponse(payload, path) {
  if (!payload || typeof payload !== "object") {
    throw new Error("GitHub 返回了无效的文件内容");
  }
  const file =
    payload.content && typeof payload.content === "object"
      ? payload.content
      : payload;
  if (!Object.hasOwn(file, "content")) {
    return {
      text: "",
      sha: cleanString(file.sha),
      htmlUrl: cleanString(file.html_url),
      path: cleanString(file.path) || path,
      exists: false,
    };
  }
  const text =
    file.encoding === "base64"
      ? decodeBase64Utf8(file.content)
      : String(file.content ?? "");
  return {
    text,
    sha: cleanString(file.sha),
    htmlUrl: cleanString(file.html_url),
    path: cleanString(file.path) || path,
    exists: true,
  };
}

export class GitHubRecordsService {
  constructor({
    settingsStore = null,
    requestJsonImpl = requestJson,
    now = () => new Date().toISOString(),
    sleepImpl = (delay) =>
      new Promise((resolve) => setTimeout(resolve, delay)),
    retryBaseDelayMs = 700,
  } = {}) {
    this.settingsStore = settingsStore;
    this.requestJson = requestJsonImpl;
    this.now = now;
    this.sleep = sleepImpl;
    this.retryBaseDelayMs = Math.max(0, Number(retryBaseDelayMs) || 0);
    this.fileCache = new Map();
  }

  getConfig(override = null) {
    const settings = override ?? this.settingsStore?.get?.()?.github ?? {};
    const repositoryUrl = cleanString(settings.repositoryUrl);
    const branch = cleanString(settings.branch) || "main";
    return {
      enabled: Boolean(settings.enabled),
      token: cleanString(settings.token),
      branch,
      repositoryUrl,
      urls: repositoryUrl
        ? deriveGithubUrls(repositoryUrl, branch)
        : null,
    };
  }

  assertConfigured(override = null) {
    const config = this.getConfig(override);
    if (!config.enabled) {
      throw new Error("GitHub 同步尚未启用");
    }
    if (!config.urls) {
      throw new Error("请先填写 GitHub 仓库地址");
    }
    return config;
  }

  fileCacheKey(config, filePath) {
    return `${config.urls.fullName}:${config.branch}:${filePath}`;
  }

  contentUrl(config, filePath) {
    return `${config.urls.contentsUrl}/${filePath
      .split("/")
      .map(encodeURIComponent)
      .join("/")}`;
  }

  async getContentFile(config, filePath, options = {}) {
    const key = this.fileCacheKey(config, filePath);
    const cached = this.fileCache.get(key);
    if (
      !options.force &&
      cached &&
      Date.now() - cached.cachedAt < LIBRARY_CACHE_MS
    ) {
      return cached.file;
    }
    const ref = cleanString(options.ref) || config.branch;
    const url = `${this.contentUrl(config, filePath)}?ref=${encodeURIComponent(
      ref,
    )}`;
    try {
      const payload = await this.requestJson(url, {
        headers: githubHeaders(config.token),
        timeout: 20000,
        onRetry: progressRetryHandler(
          options,
          "load",
          `读取 ${filePath}`,
        ),
      });
      const file = parseContentResponse(payload, filePath);
      this.fileCache.set(key, { file, cachedAt: Date.now() });
      return file;
    } catch (error) {
      if (isNotFound(error)) {
        const file = {
          text: "",
          sha: null,
          htmlUrl: "",
          path: filePath,
          exists: false,
        };
        this.fileCache.set(key, { file, cachedAt: Date.now() });
        return file;
      }
      throw error;
    }
  }

  async getIndexRecords(config, options = {}) {
    const indexFile = await this.getContentFile(
      config,
      ANIME_INDEX_JSONL_PATH,
      options,
    );
    if (indexFile.exists) {
      return parseJsonl(indexFile.text, ANIME_INDEX_JSONL_PATH);
    }
    const library = await this.loadLibrary(config, options);
    return buildAnimeIndex(library.records);
  }

  async loadLibrary(config, options = {}) {
    const [animeFile, indexFile] = await Promise.all([
      this.getContentFile(config, ANIME_JSONL_PATH, options),
      this.getContentFile(config, ANIME_INDEX_JSONL_PATH, options),
    ]);
    const records = parseJsonl(animeFile.text, ANIME_JSONL_PATH);
    const index = indexFile.exists
      ? parseJsonl(indexFile.text, ANIME_INDEX_JSONL_PATH)
      : buildAnimeIndex(records);
    return {
      records,
      index,
      animeFile,
      indexFile,
    };
  }

  async loadWatching(config, options = {}) {
    const watchingFile = await this.getContentFile(
      config,
      WATCHING_JSONL_PATH,
      options,
    );
    const records = watchingFile.exists
      ? parseJsonl(watchingFile.text, WATCHING_JSONL_PATH)
      : [];
    return {
      records,
      watchingFile,
    };
  }

  async listDirectoryFiles(config, directory, options = {}) {
    const ref = cleanString(options.ref) || config.branch;
    const url = `${this.contentUrl(config, directory)}?ref=${encodeURIComponent(
      ref,
    )}`;
    let payload;
    try {
      payload = await this.requestJson(url, {
        headers: githubHeaders(config.token),
        timeout: 20000,
        onRetry: progressRetryHandler(
          options,
          "load",
          `读取目录 ${directory}`,
        ),
      });
    } catch (error) {
      if (isNotFound(error)) {
        return [];
      }
      throw error;
    }
    if (!Array.isArray(payload)) {
      throw new Error(`GitHub 目录 ${directory} 返回了无效内容`);
    }
    return payload
      .filter(
        (entry) =>
          entry?.type === "file" &&
          (!options.extension ||
            String(entry?.name ?? "").toLocaleLowerCase().endsWith(
              options.extension.toLocaleLowerCase(),
            )),
      )
      .map((entry) => ({
        name: String(entry.name),
        path: cleanString(entry.path),
        sha: cleanString(entry.sha),
      }))
      .filter((entry) => entry.name && entry.path);
  }

  async listRecords(config, options = {}) {
    const library = await this.loadLibrary(config, options);
    return library.records;
  }

  inspectDuplicateRecords(records, { item, selectedResult, aiResult, excludeIds }) {
    const excluded = new Set(
      (excludeIds ?? []).map((id) => cleanString(id)).filter(Boolean),
    );
    const activeRecords = (records ?? []).filter(isActiveRecord);
    const duplicates = activeRecords
      .filter(({ id }) => !excluded.has(cleanString(id)))
      .map((record) =>
        compareRecordDuplicate({
          item,
          selectedResult,
          aiResult,
          existing: record,
        }),
      )
      .filter(Boolean)
      .sort((left, right) => right.score - left.score)
      .slice(0, 8);
    return {
      duplicates,
      scannedCount: activeRecords.length,
    };
  }

  async inspectDuplicates({
    item,
    selectedResult = null,
    aiResult = null,
    excludeIds = [],
  }) {
    const config = this.assertConfigured();
    if (!item) {
      return { duplicates: [], scannedCount: 0 };
    }
    const records = await this.getIndexRecords(config);
    return this.inspectDuplicateRecords(records, {
      item,
      selectedResult,
      aiResult,
      excludeIds,
    });
  }

  async findRecord(item, selectedResult = null) {
    const config = this.assertConfigured();
    const ids = recordIdsForItem(item, selectedResult);
    const [library, watching] = await Promise.all([
      this.loadLibrary(config),
      this.loadWatching(config),
    ]);
    const archivedRecord = findActiveRecordMatch(library.records, ids);
    if (archivedRecord) {
      return {
        id: cleanString(archivedRecord.id),
        record: archivedRecord,
        sha: library.animeFile.sha,
        htmlUrl: library.animeFile.htmlUrl,
        path: library.animeFile.path || ANIME_JSONL_PATH,
        source: WATCH_MODES.ARCHIVED,
      };
    }
    const watchingRecord = findActiveRecordMatch(watching.records, ids);
    if (watchingRecord) {
      return {
        id: cleanString(watchingRecord.id),
        record: watchingRecord,
        sha: watching.watchingFile.sha,
        htmlUrl: watching.watchingFile.htmlUrl,
        path: watching.watchingFile.path || WATCHING_JSONL_PATH,
        source: WATCH_MODES.WATCHING,
      };
    }
    return null;
  }

  async loadForItem(item, selectedResult = null) {
    if (!item) {
      return null;
    }
    try {
      return await this.findRecord(item, selectedResult);
    } catch (error) {
      if (Number(error?.status) === 401 || Number(error?.status) === 403) {
        throw new Error(
          "GitHub 读取失败，请检查 Token 是否仍有效以及 Contents 权限",
        );
      }
      throw error;
    }
  }

  async requestGit(config, path, options = {}) {
    const { onProgress, progressLabel, retryUnsafe = false } = options;
    const requestOptions = {
      method: options.method ?? "GET",
      headers: githubHeaders(
        config.token,
        options.body !== undefined,
      ),
      timeout: options.timeout ?? 30000,
      retryUnsafe,
      maxAttempts: options.maxAttempts ?? 3,
      onRetry: progressRetryHandler(
        { onProgress },
        options.phase ?? "request",
        progressLabel ?? "GitHub 请求",
      ),
    };
    if (options.body !== undefined) {
      requestOptions.body = JSON.stringify(options.body);
    }
    return this.requestJson(`${config.urls.apiUrl}${path}`, requestOptions);
  }

  async getBranchHead(config, options = {}) {
    const payload = await this.requestGit(
      config,
      `/git/ref/heads/${encodePath(config.branch)}`,
      {
        ...options,
        progressLabel: "读取远端分支",
      },
    );
    const sha = cleanString(payload?.object?.sha);
    if (!sha) {
      throw new Error(`找不到 GitHub 分支 ${config.branch}`);
    }
    return sha;
  }

  async loadPublishSnapshot(config, options = {}) {
    reportProgress(
      options,
      "load",
      `正在读取个人仓库最新版本（第 ${options.attempt ?? 1} 次尝试）`,
      {
        attempt: options.attempt ?? 1,
        maxAttempts: MAX_PUBLISH_ATTEMPTS,
        percent: 6,
      },
    );
    const headSha = await this.getBranchHead(config, options);
    const commit = await this.requestGit(
      config,
      `/git/commits/${encodeURIComponent(headSha)}`,
      {
        ...options,
        progressLabel: "读取远端提交",
      },
    );
    const baseTreeSha = cleanString(commit?.tree?.sha);
    if (!baseTreeSha) {
      throw new Error("无法读取远端分支的 Git Tree");
    }
    const [library, watching] = await Promise.all([
      this.loadLibrary(config, {
        force: true,
        ref: headSha,
        onProgress: options.onProgress,
      }),
      this.loadWatching(config, {
        force: true,
        ref: headSha,
        onProgress: options.onProgress,
      }),
    ]);
    reportProgress(
      options,
      "loaded",
      `已读取 ${library.records.length} 条个人记录，正在准备提交`,
      {
        attempt: options.attempt ?? 1,
        maxAttempts: MAX_PUBLISH_ATTEMPTS,
        percent: 18,
        recordCount: library.records.length,
        watchingCount: watching.records.length,
      },
    );
    return {
      ...library,
      watchingRecords: watching.records,
      watchingFile: watching.watchingFile,
      headSha,
      baseTreeSha,
    };
  }

  async createGitBlob(config, text, options = {}) {
    const payload = await this.requestGit(config, "/git/blobs", {
      method: "POST",
      body: {
        content: encodeBase64Utf8(text),
        encoding: "base64",
      },
      phase: options.phase ?? "data",
      progressLabel: options.progressLabel ?? "上传 Git Blob",
      retryUnsafe: true,
      onProgress: options.onProgress,
    });
    const sha = cleanString(payload?.sha);
    if (!sha) {
      throw new Error("GitHub 没有返回 Git Blob SHA");
    }
    return sha;
  }

  async publishLibrary(
    config,
    {
      library,
      records = undefined,
      index = undefined,
      watchingRecords = undefined,
      message,
      onProgress = null,
    },
  ) {
    const includeAnime = records !== undefined;
    const animeText = includeAnime ? serializeJsonl(records) : null;
    const indexText = includeAnime
      ? serializeJsonl(index ?? buildAnimeIndex(records))
      : null;
    const prevWatchingText = library.watchingFile?.text ?? "";
    const candidateWatchingText =
      watchingRecords !== undefined ? serializeJsonl(watchingRecords) : null;
    const includeWatching =
      candidateWatchingText !== null &&
      candidateWatchingText !== prevWatchingText;
    const watchingText = includeWatching ? candidateWatchingText : null;
    const prevAnimeText = library.animeFile?.text ?? "";
    const prevIndexText = library.indexFile?.text ?? "";
    const includeWatchingInBackup = Boolean(prevWatchingText) || includeWatching;
    const hasPreviousData = Boolean(
      prevAnimeText || prevIndexText || prevWatchingText,
    );
    let backupPath = null;
    let backupText = null;
    let staleBackups = [];

    if (hasPreviousData) {
      const createdAt = this.now();
      const safeTime = cleanString(createdAt)
        .replace(/[:.]/gu, "-")
        .replace(/[^0-9A-Za-z_-]/gu, "");
      const hashInput = includeWatchingInBackup
        ? `${prevAnimeText}\n${prevIndexText}\n${prevWatchingText}`
        : `${prevAnimeText}\n${prevIndexText}`;
      const suffix = fnv1a(hashInput);
      backupPath = `${BACKUP_DIRECTORY}/library-${safeTime}-${suffix}.json`;
      backupText = `${JSON.stringify(
        createBackupSnapshot({
          animeText: prevAnimeText,
          indexText: prevIndexText,
          watchingText: includeWatchingInBackup ? prevWatchingText : undefined,
          createdAt,
        }),
        null,
        2,
      )}\n`;
      reportProgress(
        { onProgress },
        "backup",
        "正在把当前远端数据加入同一个提交的备份",
        { percent: 24 },
      );
    }

    reportProgress(
      { onProgress },
      includeAnime && includeWatching
        ? "watching"
        : includeAnime
          ? "data"
          : "watching",
      includeAnime && includeWatching
        ? "正在并行上传已看完档案、索引、在追列表与备份"
        : includeAnime
          ? "正在并行上传数据文件、索引与备份"
          : "正在并行上传正在追数据与备份",
      { percent: 38 },
    );

    const [backupsResult, animeBlob, indexBlob, watchingBlob, backupBlob] =
      await Promise.all([
        hasPreviousData
          ? this.listDirectoryFiles(config, BACKUP_DIRECTORY, {
              extension: ".json",
              ref: library.headSha,
              onProgress,
            })
          : Promise.resolve([]),
        includeAnime
          ? this.createGitBlob(config, animeText, {
              onProgress,
              phase: "data",
              progressLabel: "上传 anime.jsonl",
            })
          : Promise.resolve(null),
        includeAnime
          ? this.createGitBlob(config, indexText, {
              onProgress,
              phase: "index",
              progressLabel: "上传 anime-index.jsonl",
            })
          : Promise.resolve(null),
        includeWatching
          ? this.createGitBlob(config, watchingText, {
              onProgress,
              phase: "watching",
              progressLabel: "上传 watching.jsonl",
            })
          : Promise.resolve(null),
        backupText
          ? this.createGitBlob(config, backupText, {
              onProgress,
              phase: "backup",
              progressLabel: "上传备份快照",
            })
          : Promise.resolve(null),
      ]);

    if (hasPreviousData && backupPath) {
      const backups = [...backupsResult].sort((left, right) =>
        right.name.localeCompare(left.name, "en"),
      );
      const backupName = backupPath.split("/").at(-1);
      staleBackups = [
        backupName,
        ...backups
          .map((backup) => backup.name)
          .filter((name) => name !== backupName),
      ]
        .sort((left, right) => right.localeCompare(left, "en"))
        .slice(MAX_BACKUP_SNAPSHOTS)
        .filter((name) => name !== backupName)
        .map((name) => `${BACKUP_DIRECTORY}/${name}`);
    }

    const treeEntries = [];
    if (includeAnime) {
      treeEntries.push(
        {
          path: ANIME_JSONL_PATH,
          mode: "100644",
          type: "blob",
          sha: animeBlob,
        },
        {
          path: ANIME_INDEX_JSONL_PATH,
          mode: "100644",
          type: "blob",
          sha: indexBlob,
        },
      );
    }
    if (includeWatching) {
      treeEntries.push({
        path: WATCHING_JSONL_PATH,
        mode: "100644",
        type: "blob",
        sha: watchingBlob,
      });
    }
    if (backupPath && backupBlob) {
      treeEntries.push({
        path: backupPath,
        mode: "100644",
        type: "blob",
        sha: backupBlob,
      });
    }
    for (const stalePath of staleBackups) {
      treeEntries.push({
        path: stalePath,
        mode: "100644",
        type: "blob",
        sha: null,
      });
    }

    reportProgress(
      { onProgress },
      "tree",
      "正在构建数据、索引与备份的原子文件树",
      { percent: 64 },
    );
    const tree = await this.requestGit(config, "/git/trees", {
      method: "POST",
      body: {
        base_tree: library.baseTreeSha,
        tree: treeEntries,
      },
      phase: "tree",
      progressLabel: "创建 Git Tree",
      retryUnsafe: true,
      onProgress,
    });
    const treeSha = cleanString(tree?.sha);
    if (!treeSha) {
      throw new Error("GitHub 没有返回新的 Git Tree SHA");
    }

    reportProgress(
      { onProgress },
      "commit",
      "正在创建包含数据、索引和备份的单一提交",
      { percent: 76 },
    );
    const commit = await this.requestGit(config, "/git/commits", {
      method: "POST",
      body: {
        message,
        tree: treeSha,
        parents: [library.headSha],
      },
      phase: "commit",
      progressLabel: "创建 Git Commit",
      retryUnsafe: true,
      onProgress,
    });
    const commitSha = cleanString(commit?.sha);
    if (!commitSha) {
      throw new Error("GitHub 没有返回新的提交 SHA");
    }

    reportProgress(
      { onProgress },
      "publish",
      `正在发布提交 ${commitSha.slice(0, 7)} 到 ${config.branch}`,
      {
        percent: 90,
        commit: commitSha,
        branch: config.branch,
      },
    );
    try {
      await this.requestGit(
        config,
        `/git/refs/heads/${encodePath(config.branch)}`,
        {
          method: "PATCH",
          body: { sha: commitSha, force: false },
          phase: "publish",
          progressLabel: "发布远端分支",
          retryUnsafe: false,
          maxAttempts: 1,
          onProgress,
        },
      );
    } catch (error) {
      if (isRetryableGithubError(error)) {
        reportProgress(
          { onProgress },
          "verify",
          "发布响应中断，正在核对远端分支是否已经更新",
          { percent: 94 },
        );
        try {
          const currentHead = await this.getBranchHead(config, {
            onProgress,
          });
          if (currentHead === commitSha) {
            return {
              commitSha,
              animeText,
              indexText,
              watchingText,
              animeBlob,
              indexBlob,
              watchingBlob,
              backupPath,
              backupBlob,
            };
          }
        } catch {
          // Preserve the original publish error for the outer retry.
        }
      }
      throw error;
    }

    return {
      commitSha,
      animeText,
      indexText,
      watchingText,
      animeBlob,
      indexBlob,
      watchingBlob,
      backupPath,
      backupBlob,
    };
  }

  cachePublishedLibrary(config, published) {
    const htmlBase = `${config.urls.webUrl}/blob/${config.branch}`;
    if (published.animeBlob) {
      this.cacheWrittenFile(
        config,
        ANIME_JSONL_PATH,
        published.animeText,
        {
          content: {
            sha: published.animeBlob,
            path: ANIME_JSONL_PATH,
            html_url: `${htmlBase}/${ANIME_JSONL_PATH}`,
          },
        },
      );
    }
    if (published.indexBlob) {
      this.cacheWrittenFile(
        config,
        ANIME_INDEX_JSONL_PATH,
        published.indexText,
        {
          content: {
            sha: published.indexBlob,
            path: ANIME_INDEX_JSONL_PATH,
            html_url: `${htmlBase}/${ANIME_INDEX_JSONL_PATH}`,
          },
        },
      );
    }
    if (published.watchingBlob) {
      this.cacheWrittenFile(
        config,
        WATCHING_JSONL_PATH,
        published.watchingText,
        {
          content: {
            sha: published.watchingBlob,
            path: WATCHING_JSONL_PATH,
            html_url: `${htmlBase}/${WATCHING_JSONL_PATH}`,
          },
        },
      );
    }
  }

  async waitBeforePublishRetry(options, attempt, error, actionLabel = "保存") {
    const delayMs = Math.min(
      6_000,
      Math.max(1, this.retryBaseDelayMs) * 2 ** (attempt - 1),
    );
    const reason = isConflict(error)
      ? `远端在${actionLabel}期间出现了新提交`
      : "GitHub 暂时不可用";
    reportProgress(
      options,
      "retry",
      `${reason}，${Math.max(1, Math.ceil(delayMs / 1000))} 秒后自动重新读取并重试（${attempt + 1}/${MAX_PUBLISH_ATTEMPTS}）`,
      {
        attempt,
        nextAttempt: attempt + 1,
        maxAttempts: MAX_PUBLISH_ATTEMPTS,
        delayMs,
        status: Number(error?.status) || 0,
        percent: 8,
      },
    );
    await this.sleep(delayMs);
  }

  async saveRecord({
    item,
    selectedResult = null,
    aiResult = null,
    rating,
    review,
    allowDuplicates = false,
    replaceExisting = false,
    archiveFromWatching = false,
    watchingRecordId = null,
    onProgress = null,
  }) {
    const config = this.assertConfigured();
    const ids = recordIdsForItem(item, selectedResult);
    const requestedAt = this.now();
    const progressOptions = { onProgress };

    for (let attempt = 1; attempt <= MAX_PUBLISH_ATTEMPTS; attempt += 1) {
      try {
        const library = await this.loadPublishSnapshot(config, {
          ...progressOptions,
          attempt,
        });
        const idSet = new Set(ids);
        let existing =
          library.records.find((record) =>
            idSet.has(cleanString(record.id)),
          ) ?? null;
        let existingId = cleanString(existing?.id) || null;
        const matchedWatching = findActiveRecordMatches(
          library.watchingRecords,
          ids,
          watchingRecordId,
        );
        const primaryWatching = matchedWatching[0] ?? null;
        const removedWatchingIds = matchedWatching
          .map((entry) => cleanString(entry.id))
          .filter(Boolean);
        const removedWatchingSet = new Set(removedWatchingIds);
        const nextWatchingRecords = removedWatchingIds.length
          ? (library.watchingRecords ?? []).filter(
              (entry) => !removedWatchingSet.has(cleanString(entry.id)),
            )
          : undefined;

        if (!allowDuplicates || replaceExisting) {
          reportProgress(
            progressOptions,
            "duplicates",
            `正在检查 ${library.index.length} 条索引中的重复项`,
            { percent: 22 },
          );
          const inspection = this.inspectDuplicateRecords(library.index, {
            item,
            selectedResult,
            aiResult,
          });
          if (replaceExisting) {
            const exactDuplicate = inspection.duplicates.find(
              (duplicate) => duplicate.kind === "existing",
            );
            if (!exactDuplicate?.id) {
              throw new Error(
                "未找到可替换的精确番剧记录，请重新识别后再试",
              );
            }
            existing =
              library.records.find(
                (record) => cleanString(record.id) === exactDuplicate.id,
              ) ?? null;
            existingId = cleanString(existing?.id) || null;
            if (!existing) {
              throw new Error(
                "要替换的番剧记录已发生变化，请重新识别后再试",
              );
            }
          } else if (inspection.duplicates.length) {
            throw new DuplicateRecordError(
              inspection.duplicates,
              inspection.scannedCount,
              {
                archiveFromWatching: Boolean(
                  archiveFromWatching || primaryWatching,
                ),
                watchingRecordId:
                  cleanString(watchingRecordId || primaryWatching?.id) || null,
              },
            );
          }
        }

        const appendedDuplicate = Boolean(
          allowDuplicates && !replaceExisting && existing,
        );
        const replacedExisting = Boolean(replaceExisting && existing);
        const preferredArchivedId =
          archiveFromWatching &&
          primaryWatching &&
          cleanString(primaryWatching.id) &&
          String(ids[0] ?? "").startsWith("manual-")
            ? cleanString(primaryWatching.id)
            : ids[0];
        const id = appendedDuplicate
          ? createDuplicateRecordId(
              existingId ?? preferredArchivedId,
              library.records,
              requestedAt,
            )
          : existingId ?? preferredArchivedId;
        const merged = appendedDuplicate
          ? createAnimeRecord({
              item,
              selectedResult,
              aiResult,
              id,
              rating,
              review,
              now: requestedAt,
            })
          : mergeAnimeRecord(existing, {
              item,
              selectedResult,
              aiResult,
              id,
              rating,
              review,
              now: requestedAt,
            });
        if (archiveFromWatching && primaryWatching && !existing) {
          if (cleanString(primaryWatching.createdAt)) {
            merged.createdAt = primaryWatching.createdAt;
          }
          if (cleanString(primaryWatching.note) && !cleanString(merged.note)) {
            merged.note = primaryWatching.note;
          }
          if (!merged.coverUrl && primaryWatching.coverUrl) {
            merged.coverUrl = normalizeCoverUrl(primaryWatching.coverUrl);
          }
          merged.externalIds = {
            ...(primaryWatching.externalIds ?? {}),
            ...(merged.externalIds ?? {}),
          };
          merged.updatedAt = nextRecordTimestamp(
            primaryWatching.updatedAt,
            requestedAt,
          );
        }
        delete merged.watchedEpisode;
        const archivedFromWatching = Boolean(removedWatchingIds.length);
        const nextRecords = upsertRecord(library.records, merged);
        const nextIndex = buildAnimeIndex(nextRecords);
        const published = await this.publishLibrary(config, {
          library,
          records: nextRecords,
          index: nextIndex,
          watchingRecords: nextWatchingRecords,
          message:
            `chore(data): ${
              replacedExisting
                ? "replace review"
                : appendedDuplicate
                  ? "append duplicate"
                  : archivedFromWatching
                    ? "archive"
                    : "save"
            } ${commitTitle(merged.title)} (${id})\n\n` +
            `Anime: ${commitTitle(merged.title)}\n` +
            `Record-Id: ${id}\n` +
            `Rating: ${merged.rating ?? "unrated"}\n` +
            (archivedFromWatching
              ? `Archived-From: ${WATCHING_JSONL_PATH}\nRemoved-Watching-Ids: ${removedWatchingIds.join(", ")}\n`
              : "") +
            `Source: Tampermonkey userscript`,
          onProgress,
        });
        this.cachePublishedLibrary(config, published);
        reportProgress(
          progressOptions,
          "complete",
          `同步完成：提交 ${published.commitSha.slice(0, 7)} 已发布`,
          {
            percent: 100,
            commit: published.commitSha,
          },
        );
        return {
          id,
          record: merged,
          source: WATCH_MODES.ARCHIVED,
          appendedDuplicate,
          replacedExisting,
          archivedFromWatching,
          removedWatchingIds,
          commit: published.commitSha,
          sha: published.animeBlob,
          htmlUrl: `${config.urls.webUrl}/blob/${config.branch}/${ANIME_JSONL_PATH}`,
          path: ANIME_JSONL_PATH,
        };
      } catch (error) {
        if (
          attempt >= MAX_PUBLISH_ATTEMPTS ||
          (!isConflict(error) && !isRetryableGithubError(error))
        ) {
          throw error;
        }
        await this.waitBeforePublishRetry(
          progressOptions,
          attempt,
          error,
        );
      }
    }
    throw new Error("GitHub 记录写入失败，请稍后重试");
  }

  async saveWatchingRecord({
    item,
    selectedResult = null,
    aiResult = null,
    rating = null,
    review = "",
    watchedEpisode = null,
    onProgress = null,
  }) {
    const config = this.assertConfigured();
    const normalizedEpisode = parseWatchedEpisodeInput(watchedEpisode);
    const ids = recordIdsForItem(item, selectedResult);
    const requestedAt = this.now();
    const progressOptions = { onProgress };

    for (let attempt = 1; attempt <= MAX_PUBLISH_ATTEMPTS; attempt += 1) {
      try {
        const library = await this.loadPublishSnapshot(config, {
          ...progressOptions,
          attempt,
        });
        const archivedConflict = findActiveRecordMatch(library.records, ids);
        if (archivedConflict) {
          throw new AlreadyArchivedError(archivedConflict);
        }
        const existingWatching = findActiveRecordMatch(
          library.watchingRecords,
          ids,
        );
        const id = cleanString(existingWatching?.id) || ids[0];
        const merged = mergeWatchingRecord(existingWatching, {
          item,
          selectedResult,
          aiResult,
          id,
          rating,
          review,
          watchedEpisode: normalizedEpisode,
          now: requestedAt,
        });
        const updatedExisting = Boolean(existingWatching);
        const nextWatchingRecords = upsertRecord(
          library.watchingRecords,
          merged,
        );
        const published = await this.publishLibrary(config, {
          library,
          watchingRecords: nextWatchingRecords,
          message:
            `chore(data): ${
              updatedExisting ? "update watching" : "add watching"
            } ${commitTitle(merged.title)} (${id})\n\n` +
            `Anime: ${commitTitle(merged.title)}\n` +
            `Record-Id: ${id}\n` +
            `Rating: ${merged.rating ?? "unrated"}\n` +
            `Watched-Episode: ${merged.watchedEpisode ?? "unset"}\n` +
            `Source: Tampermonkey userscript`,
          onProgress,
        });
        this.cachePublishedLibrary(config, published);
        reportProgress(
          progressOptions,
          "complete",
          `同步完成：提交 ${published.commitSha.slice(0, 7)} 已发布`,
          {
            percent: 100,
            commit: published.commitSha,
          },
        );
        return {
          id,
          record: merged,
          source: WATCH_MODES.WATCHING,
          updatedExisting,
          commit: published.commitSha,
          sha: published.watchingBlob,
          htmlUrl: `${config.urls.webUrl}/blob/${config.branch}/${WATCHING_JSONL_PATH}`,
          path: WATCHING_JSONL_PATH,
        };
      } catch (error) {
        if (
          attempt >= MAX_PUBLISH_ATTEMPTS ||
          (!isConflict(error) && !isRetryableGithubError(error))
        ) {
          throw error;
        }
        await this.waitBeforePublishRetry(
          progressOptions,
          attempt,
          error,
        );
      }
    }
    throw new Error("GitHub 在追记录写入失败，请稍后重试");
  }

  async archiveWatchingRecord(params) {
    return this.saveRecord({
      ...params,
      archiveFromWatching: true,
    });
  }

  async deleteRecord({
    item = null,
    selectedResult = null,
    recordId = null,
    onProgress = null,
  } = {}) {
    const config = this.assertConfigured();
    if (!config.token) {
      throw new Error("请先在设置中填写具备 Contents 写权限的 GitHub Token");
    }
    const preferredId = cleanString(recordId);
    const ids = item ? recordIdsForItem(item, selectedResult) : [];
    if (!preferredId && !ids.length) {
      throw new Error("缺少要删除的番剧记录标识");
    }
    const progressOptions = { onProgress };
    const htmlBase = `${config.urls.webUrl}/blob/${config.branch}`;

    const resolveNextRemote = (
      animeRecords,
      animeSha,
      watchingRecords,
      watchingSha,
    ) => {
      if (!ids.length) {
        return null;
      }
      const nextArchived = findActiveRecordMatch(animeRecords, ids);
      if (nextArchived) {
        return {
          id: cleanString(nextArchived.id),
          record: nextArchived,
          sha: animeSha ?? null,
          htmlUrl: `${htmlBase}/${ANIME_JSONL_PATH}`,
          path: ANIME_JSONL_PATH,
          source: WATCH_MODES.ARCHIVED,
        };
      }
      const nextWatching = findActiveRecordMatch(watchingRecords, ids);
      if (nextWatching) {
        return {
          id: cleanString(nextWatching.id),
          record: nextWatching,
          sha: watchingSha ?? null,
          htmlUrl: `${htmlBase}/${WATCHING_JSONL_PATH}`,
          path: WATCHING_JSONL_PATH,
          source: WATCH_MODES.WATCHING,
        };
      }
      return null;
    };

    for (let attempt = 1; attempt <= MAX_PUBLISH_ATTEMPTS; attempt += 1) {
      try {
        const library = await this.loadPublishSnapshot(config, {
          ...progressOptions,
          attempt,
        });
        const activeRecords = (library.records ?? []).filter(isActiveRecord);
        const target = preferredId
          ? activeRecords.find(
              (entry) => cleanString(entry?.id) === preferredId,
            ) ?? null
          : findActiveRecordMatch(activeRecords, ids);
        if (!target) {
          const nextRemote = resolveNextRemote(
            library.records,
            library.animeFile?.sha,
            library.watchingRecords,
            library.watchingFile?.sha,
          );
          reportProgress(
            progressOptions,
            "complete",
            "远端已评分档案中已不存在该记录",
            { percent: 100 },
          );
          return {
            deleted: false,
            alreadyDeleted: true,
            id: preferredId || ids[0] || null,
            deletedRecord: null,
            deletedAt: null,
            remainingCount: activeRecords.length,
            nextRemote,
            commit: null,
            sha: library.animeFile?.sha ?? null,
            backupPath: null,
            htmlUrl: `${htmlBase}/${ANIME_JSONL_PATH}`,
            path: ANIME_JSONL_PATH,
          };
        }

        const targetId = cleanString(target.id);
        const targetTitle = commitTitle(
          target.title || item?.displayTitle || item?.title || targetId,
        );
        const { records: nextRecords } = removeRecordsById(library.records, [
          targetId,
        ]);
        const nextIndex = buildAnimeIndex(nextRecords);
        const deletedAt = this.now();
        const published = await this.publishLibrary(config, {
          library,
          records: nextRecords,
          index: nextIndex,
          message:
            `chore(data): delete ${targetTitle} (${targetId})\n\n` +
            `Anime: ${targetTitle}\n` +
            `Record-Id: ${targetId}\n` +
            `Rating: ${target.rating ?? "unrated"}\n` +
            `Action: delete\n` +
            `Source: Tampermonkey userscript`,
          onProgress,
        });
        this.cachePublishedLibrary(config, published);
        const nextRemote = resolveNextRemote(
          nextRecords,
          published.animeBlob,
          library.watchingRecords,
          library.watchingFile?.sha,
        );
        reportProgress(
          progressOptions,
          "complete",
          `删除完成：提交 ${published.commitSha.slice(0, 7)} 已发布`,
          {
            percent: 100,
            commit: published.commitSha,
          },
        );
        return {
          deleted: true,
          alreadyDeleted: false,
          id: targetId,
          deletedRecord: target,
          deletedAt,
          remainingCount: nextRecords.filter(isActiveRecord).length,
          nextRemote,
          commit: published.commitSha,
          sha: published.animeBlob,
          backupPath: published.backupPath,
          htmlUrl: `${htmlBase}/${ANIME_JSONL_PATH}`,
          path: ANIME_JSONL_PATH,
        };
      } catch (error) {
        if (
          attempt >= MAX_PUBLISH_ATTEMPTS ||
          (!isConflict(error) && !isRetryableGithubError(error))
        ) {
          if (Number(error?.status) === 401 || Number(error?.status) === 403) {
            throw new Error(
              "GitHub 删除失败，请检查 Token 是否仍有效以及 Contents 写权限",
            );
          }
          throw error;
        }
        await this.waitBeforePublishRetry(
          progressOptions,
          attempt,
          error,
          "删除",
        );
      }
    }
    throw new Error("GitHub 档案删除失败，请稍后重试");
  }

  async saveRecordsBatch({
    entries = [],
    now = this.now(),
    onProgress = null,
  } = {}) {
    const config = this.assertConfigured();
    const progressOptions = { onProgress };
    const queued = [];
    const queuedIds = new Set();
    let inputDuplicateCount = 0;

    for (const entry of entries) {
      if (!entry?.item) {
        continue;
      }
      const selectedResult = entry.selectedResult ?? null;
      const ids = recordIdsForItem(entry.item, selectedResult);
      if (ids.some((id) => queuedIds.has(id))) {
        inputDuplicateCount += 1;
        continue;
      }
      for (const id of ids) {
        queuedIds.add(id);
      }
      queued.push({
        item: entry.item,
        selectedResult,
        ids,
        id: ids[0],
      });
    }

    if (!queued.length) {
      return {
        imported: [],
        skippedCount: inputDuplicateCount,
        scannedCount: 0,
      };
    }

    for (let attempt = 1; attempt <= MAX_PUBLISH_ATTEMPTS; attempt += 1) {
      try {
        const library = await this.loadPublishSnapshot(config, {
          ...progressOptions,
          attempt,
        });
        const existingTokens = new Set([
          ...library.records
            .filter(isActiveRecord)
            .flatMap((record) => recordIdentityTokens(record)),
          ...(library.watchingRecords ?? [])
            .filter(isActiveRecord)
            .flatMap((record) => recordIdentityTokens(record)),
        ]);
        const added = [];
        let nextRecords = library.records;
        for (const entry of queued) {
          if (entry.ids.some((id) => existingTokens.has(id))) {
            continue;
          }
          const record = createAnimeRecord({
            item: entry.item,
            selectedResult: entry.selectedResult,
            id: entry.id,
            rating: null,
            review: "",
            now,
          });
          nextRecords = upsertRecord(nextRecords, record);
          entry.ids.forEach((id) => existingTokens.add(id));
          added.push(record);
        }

        const nextIndex = buildAnimeIndex(nextRecords);
        const animeText = serializeJsonl(nextRecords);
        const indexText = serializeJsonl(nextIndex);
        const changed =
          animeText !== (library.animeFile.text ?? "") ||
          indexText !== (library.indexFile.text ?? "");

        if (!changed) {
          reportProgress(
            progressOptions,
            "complete",
            "检查完成：选中记录均已存在，没有需要写入的数据",
            { percent: 100 },
          );
          return {
            imported: [],
            skippedCount: queued.length + inputDuplicateCount,
            scannedCount: library.records.length,
            records: nextRecords,
            path: ANIME_JSONL_PATH,
            htmlUrl: library.animeFile.htmlUrl,
            sha: library.animeFile.sha,
          };
        }

        const summary =
          commitTitleSummary(added) || "待处理番剧";
        reportProgress(
          progressOptions,
          "prepare",
          `已识别 ${added.length} 条新增记录，正在准备原子提交`,
          {
            percent: 22,
            addedCount: added.length,
            skippedCount: queued.length - added.length,
          },
        );
        const published = await this.publishLibrary(config, {
          library,
          records: nextRecords,
          index: nextIndex,
          message:
            `chore(data): import ${added.length || queued.length} Bilibili anime\n\n` +
            `Anime: ${summary}\n` +
            `Added-Count: ${added.length}\n` +
            `Source: Bilibili follow page in Tampermonkey`,
          onProgress,
        });
        this.cachePublishedLibrary(config, published);
        const imported = added.map((record) => ({
          id: record.id,
          title: record.title,
          mediaId: cleanString(record.externalIds?.bilibiliMedia),
        }));
        reportProgress(
          progressOptions,
          "complete",
          `同步完成：新增 ${imported.length} 条，跳过 ${queued.length - imported.length} 条`,
          {
            percent: 100,
            commit: published.commitSha,
            importedCount: imported.length,
            skippedCount: queued.length - imported.length,
          },
        );
        return {
          imported,
          skippedCount:
            queued.length - imported.length + inputDuplicateCount,
          scannedCount: nextRecords.length,
          records: nextRecords,
          path: ANIME_JSONL_PATH,
          htmlUrl: `${config.urls.webUrl}/blob/${config.branch}/${ANIME_JSONL_PATH}`,
          sha: published.animeBlob,
          commit: published.commitSha,
        };
      } catch (error) {
        if (
          attempt >= MAX_PUBLISH_ATTEMPTS ||
          (!isConflict(error) && !isRetryableGithubError(error))
        ) {
          throw error;
        }
        await this.waitBeforePublishRetry(
          progressOptions,
          attempt,
          error,
        );
      }
    }
    throw new Error("GitHub 批量记录写入失败，请稍后重试");
  }

  cacheWrittenFile(config, filePath, text, payload) {
    const parsed = parseContentResponse(payload, filePath);
    this.fileCache.set(this.fileCacheKey(config, filePath), {
      file: {
        ...parsed,
        text,
        exists: true,
      },
      cachedAt: Date.now(),
    });
  }

  async checkConnection(override = null) {
    const config = this.getConfig(override);
    if (!config.urls) {
      throw new Error("请先填写 GitHub 仓库地址");
    }
    const repository = await this.requestJson(config.urls.apiUrl, {
      headers: githubHeaders(config.token),
      timeout: 20000,
    });
    const permissions = repository.permissions ?? null;
    const canWrite =
      typeof permissions?.push === "boolean" ? permissions.push : null;
    return {
      fullName: cleanString(repository.full_name) || config.urls.fullName,
      defaultBranch: cleanString(repository.default_branch) || "main",
      private: Boolean(repository.private),
      permissions,
      canWrite,
      hasToken: Boolean(config.token),
      pagesLibraryUrl: config.urls.pagesLibraryUrl,
      pagesSetupUrl: `${config.urls.webUrl}/settings/pages`,
    };
  }

  async checkTemplateRepository() {
    const repository = await this.requestJson(TEMPLATE_REPOSITORY_API_URL, {
      timeout: 20000,
    });
    const fullName = cleanString(repository.full_name);
    const publicRepository = repository.private === false;
    const templateEnabled = repository.is_template === true;
    return {
      fullName: fullName || TEMPLATE_REPOSITORY,
      private: !publicRepository,
      isTemplate: templateEnabled,
      defaultBranch: cleanString(repository.default_branch) || "main",
      ready: publicRepository && templateEnabled,
      webUrl:
        cleanString(repository.html_url) ||
        `https://github.com/${TEMPLATE_REPOSITORY}`,
    };
  }
}

export function createGithubRecordsService(options = {}) {
  return new GitHubRecordsService(options);
}
