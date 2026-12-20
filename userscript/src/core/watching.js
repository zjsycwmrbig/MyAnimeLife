export const WATCH_MODES = {
  ARCHIVED: "archived",
  WATCHING: "watching",
};

export const MAX_WATCHED_EPISODE = 9999;
export const EPISODE_PAGE_SIZE = 24;
export const WATCHING_SHELF_PAGE_SIZE = 5;
export const WATCHING_SHELF_FILTERS = Object.freeze({
  ALL: "all",
  WATCHING: "watching",
  PLAN: "plan",
});

const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT_AIRING_WINDOW_DAYS = 140;
const ACTIVE_BROADCAST_WINDOW_DAYS = 400;
const UPCOMING_WINDOW_DAYS = 60;

function cleanString(value) {
  return String(value ?? "").trim();
}

function parseDateMs(value) {
  const text = cleanString(value);
  if (!text) {
    return null;
  }
  const timestamp = Date.parse(text);
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function normalizeWatchMode(value, fallback = null) {
  return value === WATCH_MODES.WATCHING || value === WATCH_MODES.ARCHIVED
    ? value
    : fallback;
}

export function isActiveRecord(record) {
  return Boolean(record && !cleanString(record.deletedAt));
}

export function hasNumericRating(record) {
  const rating = record?.rating;
  if (rating === null || rating === undefined || cleanString(rating) === "") {
    return false;
  }
  const numeric = Number(rating);
  return Number.isFinite(numeric) && numeric >= 0 && numeric <= 10;
}

export function sanitizeWatchedEpisode(value, fallback = null) {
  if (value === null || value === undefined || cleanString(value) === "") {
    return fallback;
  }
  const numeric = Number(value);
  if (
    !Number.isInteger(numeric) ||
    numeric < 0 ||
    numeric > MAX_WATCHED_EPISODE
  ) {
    return fallback;
  }
  return numeric;
}

export function sanitizeTotalEpisodes(value) {
  if (value === null || value === undefined || cleanString(value) === "") {
    return null;
  }
  const numeric = Number(value);
  if (
    !Number.isInteger(numeric) ||
    numeric < 1 ||
    numeric > MAX_WATCHED_EPISODE
  ) {
    return null;
  }
  return numeric;
}

export function extractItemTotalEpisodes(item) {
  if (!item || typeof item !== "object") {
    return null;
  }
  return (
    sanitizeTotalEpisodes(item.totalEpisodes) ??
    sanitizeTotalEpisodes(item.total_episodes) ??
    sanitizeTotalEpisodes(item.eps) ??
    sanitizeTotalEpisodes(item.episodes)
  );
}

export function parseWatchedEpisodeInput(value) {
  if (value === null || value === undefined || cleanString(value) === "") {
    return null;
  }
  const raw = cleanString(value);
  if (!/^\d+$/u.test(raw)) {
    throw new Error(`追番集数必须是 0 到 ${MAX_WATCHED_EPISODE} 的整数`);
  }
  const numeric = Number.parseInt(raw, 10);
  if (!Number.isInteger(numeric) || numeric < 0 || numeric > MAX_WATCHED_EPISODE) {
    throw new Error(`追番集数必须是 0 到 ${MAX_WATCHED_EPISODE} 的整数`);
  }
  return numeric;
}

export function formatWatchedEpisode(value) {
  const episode = sanitizeWatchedEpisode(value);
  if (episode === null) {
    return "未记录";
  }
  if (episode === 0) {
    return "待看";
  }
  return `第 ${episode} 集`;
}

export function formatWatchedEpisodeProgress(value, totalEpisodes = null) {
  const episode = sanitizeWatchedEpisode(value);
  const total = sanitizeTotalEpisodes(totalEpisodes);
  if (episode === null) {
    return total ? `未记录 / 共 ${total} 集` : "未记录";
  }
  if (episode === 0) {
    return total ? `待看 · 共 ${total} 集` : "待看";
  }
  return total ? `第 ${episode} / ${total} 集` : `第 ${episode} 集`;
}

export function resolveLatestWatchableEpisode({
  airedEpisodes = null,
  totalEpisodes = null,
  isCompleted = false,
  isEnded = false,
} = {}) {
  const aired = sanitizeWatchedEpisode(airedEpisodes, null);
  const total = sanitizeTotalEpisodes(totalEpisodes);
  const finished = Boolean(isCompleted || isEnded);
  if (aired !== null && aired > 0) {
    return {
      episode: aired,
      status: finished || (total !== null && aired >= total) ? "completed" : "aired",
    };
  }
  if (aired === 0 && !finished) {
    return { episode: null, status: "unreleased" };
  }
  if (finished && total !== null) {
    return { episode: total, status: "completed" };
  }
  return { episode: null, status: "unknown" };
}

export function episodePageForValue(episode, pageSize = EPISODE_PAGE_SIZE) {
  const size = Math.max(
    1,
    Math.min(100, Math.trunc(Number(pageSize) || EPISODE_PAGE_SIZE)),
  );
  const value = sanitizeWatchedEpisode(episode, null);
  if (value === null || value <= 0) {
    return 0;
  }
  return Math.floor((value - 1) / size);
}

export function buildEpisodePageModel({
  totalEpisodes = null,
  selectedEpisode = null,
  page = 0,
  pageSize = EPISODE_PAGE_SIZE,
} = {}) {
  const size = Math.max(
    1,
    Math.min(100, Math.trunc(Number(pageSize) || EPISODE_PAGE_SIZE)),
  );
  const knownTotal = sanitizeTotalEpisodes(totalEpisodes);
  const selected = sanitizeWatchedEpisode(selectedEpisode, null);
  const maxEpisode =
    knownTotal !== null
      ? Math.min(MAX_WATCHED_EPISODE, Math.max(knownTotal, selected ?? 0))
      : MAX_WATCHED_EPISODE;
  const totalPages = Math.max(1, Math.ceil(maxEpisode / size));
  const requestedPage = Math.trunc(Number(page) || 0);
  const currentPage = Math.max(0, Math.min(totalPages - 1, requestedPage));
  const start = currentPage * size + 1;
  const end = Math.min(maxEpisode, start + size - 1);
  const episodes = [];
  for (let number = start; number <= end; number += 1) {
    episodes.push(number);
  }
  const showPagination = knownTotal === null || totalPages > 1;
  const visiblePageCount =
    knownTotal !== null
      ? totalPages
      : Math.min(totalPages, Math.max(currentPage + 5, 8));
  const ranges = [];
  if (showPagination) {
    for (let index = 0; index < visiblePageCount; index += 1) {
      const rangeStart = index * size + 1;
      const rangeEnd = Math.min(maxEpisode, rangeStart + size - 1);
      ranges.push({
        page: index,
        start: rangeStart,
        end: rangeEnd,
        label: `${rangeStart}-${rangeEnd}`,
      });
    }
  }
  return {
    knownTotal,
    maxEpisode,
    pageSize: size,
    currentPage,
    totalPages,
    start,
    end,
    episodes,
    showPagination,
    hasPrev: currentPage > 0,
    hasNext: currentPage < totalPages - 1,
    ranges,
  };
}

export function inferWatchMode(item, options = {}) {
  if (!item || typeof item !== "object") {
    return {
      mode: WATCH_MODES.ARCHIVED,
      reason: "默认按追完归档处理",
    };
  }

  const nowDate =
    options.now instanceof Date
      ? options.now
      : new Date(options.now ?? Date.now());
  const nowMs = Number.isFinite(nowDate.getTime())
    ? nowDate.getTime()
    : Date.now();
  const type = cleanString(item.type).toLocaleLowerCase();
  const beginMs = parseDateMs(item.begin ?? item.season?.begin);
  const endMs = parseDateMs(item.end ?? item.season?.end);
  const hasBroadcast = Boolean(cleanString(item.broadcast));

  if (type === "movie") {
    if (
      beginMs !== null &&
      beginMs > nowMs &&
      (beginMs - nowMs) / DAY_MS <= UPCOMING_WINDOW_DAYS
    ) {
      return {
        mode: WATCH_MODES.WATCHING,
        reason: "即将上映新片",
      };
    }
    return {
      mode: WATCH_MODES.ARCHIVED,
      reason: "剧场版默认按归档处理",
    };
  }

  if (endMs !== null) {
    if (endMs < nowMs) {
      return {
        mode: WATCH_MODES.ARCHIVED,
        reason: "索引显示已完结",
      };
    }
    if (beginMs === null || beginMs <= nowMs) {
      return {
        mode: WATCH_MODES.WATCHING,
        reason: "索引显示正在连载",
      };
    }
    if ((beginMs - nowMs) / DAY_MS <= UPCOMING_WINDOW_DAYS) {
      return {
        mode: WATCH_MODES.WATCHING,
        reason: "即将开播新番",
      };
    }
    return {
      mode: WATCH_MODES.ARCHIVED,
      reason: "尚未进入当季开播窗口",
    };
  }

  if (beginMs !== null) {
    const ageDays = (nowMs - beginMs) / DAY_MS;
    if (ageDays < 0 && Math.abs(ageDays) <= UPCOMING_WINDOW_DAYS) {
      return {
        mode: WATCH_MODES.WATCHING,
        reason: "即将开播新番",
      };
    }
    if (ageDays >= 0 && ageDays <= RECENT_AIRING_WINDOW_DAYS) {
      return {
        mode: WATCH_MODES.WATCHING,
        reason: "近期开播新番",
      };
    }
    if (
      hasBroadcast &&
      ageDays > RECENT_AIRING_WINDOW_DAYS &&
      ageDays <= ACTIVE_BROADCAST_WINDOW_DAYS
    ) {
      return {
        mode: WATCH_MODES.WATCHING,
        reason: "索引显示近期连载中",
      };
    }
    return {
      mode: WATCH_MODES.ARCHIVED,
      reason: "非近期新番，默认归档",
    };
  }

  const year = Number(item.year ?? item.season?.year);
  if (Number.isInteger(year) && year >= 1900 && year <= 2200) {
    const currentYear = new Date(nowMs).getUTCFullYear();
    if (year >= currentYear) {
      return {
        mode: WATCH_MODES.WATCHING,
        reason: "当年作品，默认在追",
      };
    }
    return {
      mode: WATCH_MODES.ARCHIVED,
      reason: "往年作品，默认归档",
    };
  }

  return {
    mode: WATCH_MODES.ARCHIVED,
    reason: "缺少开播日期，默认归档",
  };
}


export function hasDraftContent(record) {
  if (!record || typeof record !== "object") {
    return false;
  }
  return (
    hasNumericRating(record) ||
    Boolean(cleanString(record.review)) ||
    sanitizeWatchedEpisode(record.watchedEpisode, null) !== null
  );
}

export function isDraftAlreadyArchived(draft, storedRecord = null) {
  if (!draft || typeof draft !== "object") {
    return false;
  }
  if (normalizeWatchMode(draft.remoteSource, null) === WATCH_MODES.ARCHIVED) {
    return true;
  }
  if (
    storedRecord &&
    typeof storedRecord === "object" &&
    storedRecord.syncedFromRemote === true &&
    normalizeWatchMode(storedRecord.remoteSource, null) === WATCH_MODES.ARCHIVED
  ) {
    return true;
  }
  return false;
}

export function isPendingUnsyncedDraft(draft, storedRecord = null) {
  if (!draft || typeof draft !== "object") {
    return false;
  }
  if (isDraftAlreadyArchived(draft, storedRecord)) {
    return false;
  }
  if (storedRecord && typeof storedRecord === "object") {
    if (storedRecord.syncedFromRemote === true) {
      return false;
    }
    return hasDraftContent(storedRecord) || hasDraftContent(draft);
  }
  if (draft.syncedFromRemote === true) {
    return false;
  }
  return hasDraftContent(draft);
}

export function isInitialOpenDraft(draft, storedRecord = null) {
  if (!draft || typeof draft !== "object") {
    return false;
  }
  if (isDraftAlreadyArchived(draft, storedRecord)) {
    return false;
  }
  const isWatchingDraft =
    normalizeWatchMode(draft.mode, null) === WATCH_MODES.WATCHING ||
    normalizeWatchMode(draft.remoteSource, null) === WATCH_MODES.WATCHING ||
    normalizeWatchMode(storedRecord?.mode, null) === WATCH_MODES.WATCHING ||
    normalizeWatchMode(storedRecord?.remoteSource, null) === WATCH_MODES.WATCHING;
  if (isWatchingDraft) {
    return true;
  }
  if (storedRecord && typeof storedRecord === "object") {
    return storedRecord.syncedFromRemote !== true;
  }
  return draft.syncedFromRemote !== true;
}

export function filterWatchingShelfRecords(
  records,
  filter = WATCHING_SHELF_FILTERS.ALL,
) {
  if (!Array.isArray(records) || records.length === 0) {
    return [];
  }
  if (filter === WATCHING_SHELF_FILTERS.PLAN) {
    return records.filter((record) => record?.watchedEpisode === 0);
  }
  if (filter === WATCHING_SHELF_FILTERS.WATCHING) {
    return records.filter((record) => record?.watchedEpisode !== 0);
  }
  return records;
}

function buildCompactPageTokens(currentPage, totalPages) {
  if (totalPages <= 5) {
    return Array.from({ length: totalPages }, (_, index) => index);
  }
  const tokens = [0];
  let windowStart = Math.max(1, currentPage - 1);
  let windowEnd = Math.min(totalPages - 2, currentPage + 1);
  if (currentPage <= 2) {
    windowStart = 1;
    windowEnd = 3;
  } else if (currentPage >= totalPages - 3) {
    windowStart = totalPages - 4;
    windowEnd = totalPages - 2;
  }
  if (windowStart > 1) {
    tokens.push("ellipsis");
  }
  for (let pageIndex = windowStart; pageIndex <= windowEnd; pageIndex += 1) {
    tokens.push(pageIndex);
  }
  if (windowEnd < totalPages - 2) {
    tokens.push("ellipsis");
  }
  tokens.push(totalPages - 1);
  return tokens;
}

export function buildWatchingShelfPageModel(
  records,
  { page = 0, pageSize = WATCHING_SHELF_PAGE_SIZE } = {},
) {
  const list = Array.isArray(records) ? records : [];
  const size = Math.max(
    1,
    Math.min(50, Math.trunc(Number(pageSize) || WATCHING_SHELF_PAGE_SIZE)),
  );
  const totalItems = list.length;
  const totalPages = Math.max(1, Math.ceil(totalItems / size));
  const requestedPage = Math.trunc(Number(page) || 0);
  const currentPage = Math.max(0, Math.min(totalPages - 1, requestedPage));
  const offset = currentPage * size;
  const items = list.slice(offset, offset + size);
  const start = totalItems === 0 ? 0 : offset + 1;
  const end = totalItems === 0 ? 0 : offset + items.length;
  return {
    items,
    totalItems,
    pageSize: size,
    currentPage,
    totalPages,
    start,
    end,
    showPagination: totalPages > 1,
    hasPrev: currentPage > 0,
    hasNext: currentPage < totalPages - 1,
    pageTokens: totalPages > 1 ? buildCompactPageTokens(currentPage, totalPages) : [],
  };
}

export function normalizeWatchingShelfRecords(records) {
  if (!Array.isArray(records)) {
    return [];
  }
  const seen = new Set();
  const normalized = [];
  for (const record of records) {
    if (!isActiveRecord(record)) {
      continue;
    }
    const id = cleanString(record.id);
    const matchedTitle = cleanString(record?.match?.matchedTitle);
    const title = cleanString(record.title) || matchedTitle;
    if (!id || !title || seen.has(id)) {
      continue;
    }
    seen.add(id);
    const ext = record.externalIds && typeof record.externalIds === "object"
      ? record.externalIds
      : {};
    const externalIds = {};
    for (const key of ["bangumi", "bilibiliSeason", "bilibiliMedia", "anilist", "mal"]) {
      const value = cleanString(ext[key]);
      if (value) {
        externalIds[key] = value;
      }
    }
    const rating = hasNumericRating(record)
      ? Math.round(Number(record.rating) * 10) / 10
      : null;
    const season =
      record.season && typeof record.season === "object"
        ? {
            ...(cleanString(record.season.key) ? { key: cleanString(record.season.key) } : {}),
            ...(cleanString(record.season.label) ? { label: cleanString(record.season.label) } : {}),
            ...(cleanString(record.season.begin) ? { begin: cleanString(record.season.begin) } : {}),
            ...(cleanString(record.season.end) ? { end: cleanString(record.season.end) } : {}),
            ...(Number.isInteger(Number(record.season.year))
              ? { year: Number(record.season.year) }
              : {}),
          }
        : null;
    normalized.push({
      id,
      title,
      matchedTitle: matchedTitle || null,
      watchedEpisode: sanitizeWatchedEpisode(record.watchedEpisode, null),
      rating,
      review: String(record.review ?? "").slice(0, 20000),
      coverUrl: cleanString(record.coverUrl) || null,
      externalIds,
      season: season && Object.keys(season).length ? season : null,
      updatedAt: cleanString(record.updatedAt || record.createdAt),
    });
  }
  normalized.sort(
    (left, right) =>
      (parseDateMs(right.updatedAt) ?? 0) - (parseDateMs(left.updatedAt) ?? 0),
  );
  return normalized;
}

export function resolveWatchingRepoConfig(config) {
  if (!config || typeof config !== "object" || !config.enabled) {
    return null;
  }
  const fullName = cleanString(config.urls?.fullName);
  const contentsUrl = cleanString(config.urls?.contentsUrl);
  if (!fullName || !contentsUrl) {
    return null;
  }
  const branch = cleanString(config.branch) || "main";
  return {
    config,
    repoKey: `${fullName}@${branch}`,
  };
}

function normalizeComparableRating(value) {
  if (value === null || value === undefined || String(value).trim() === "") {
    return null;
  }
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 0 && numeric <= 10
    ? Math.round(numeric * 10) / 10
    : null;
}

export function matchesRemoteRecordContent(
  localRecord,
  remoteRecord,
  remoteSource = WATCH_MODES.ARCHIVED,
) {
  if (!localRecord || !remoteRecord) {
    return false;
  }
  const sameRating =
    normalizeComparableRating(localRecord.rating) ===
    normalizeComparableRating(remoteRecord.rating);
  const sameReview =
    String(localRecord.review ?? "").trim() ===
    String(remoteRecord.review ?? "").trim();
  if (normalizeWatchMode(remoteSource, WATCH_MODES.ARCHIVED) === WATCH_MODES.ARCHIVED) {
    return sameRating && sameReview;
  }
  const sameEpisode =
    sanitizeWatchedEpisode(localRecord.watchedEpisode, null) ===
    sanitizeWatchedEpisode(remoteRecord.watchedEpisode, null);
  return sameRating && sameReview && sameEpisode;
}
