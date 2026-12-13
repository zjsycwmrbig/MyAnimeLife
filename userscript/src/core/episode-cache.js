import {
  fetchBangumiEpisodeProgress,
  fetchBangumiSubjectInfo,
  formatLocalDateKey,
} from "../recognizers/bangumi.js";
import {
  extractItemTotalEpisodes,
  sanitizeTotalEpisodes,
  sanitizeWatchedEpisode,
} from "./watching.js";

const EPISODE_CACHE_KEY = "bangumi-scout.episode-cache.v2";
const CACHE_LIMIT = 600;
const ENDED_CACHE_AGE = 30 * 24 * 60 * 60 * 1000;
const ONGOING_CACHE_AGE = 30 * 60 * 1000;

function defaultRawGet(key, fallback) {
  if (typeof GM_getValue === "function") {
    return GM_getValue(key, fallback);
  }
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function defaultRawSet(key, value) {
  if (typeof GM_setValue === "function") {
    GM_setValue(key, value);
    return;
  }
  try {
    localStorage.setItem(key, value);
  } catch {
    // Episode metadata remains available in memory when storage is blocked.
  }
}

function isEndedItem(item, nowMs) {
  const raw = String(item?.end ?? item?.season?.end ?? "").trim();
  if (!raw) {
    return false;
  }
  const endMs = Date.parse(raw);
  return Number.isFinite(endMs) && endMs < nowMs;
}

function isUpcomingItem(item, nowMs) {
  const raw = String(item?.begin ?? item?.season?.begin ?? "").trim();
  if (!raw) {
    return false;
  }
  const beginMs = Date.parse(raw);
  return Number.isFinite(beginMs) && beginMs > nowMs;
}

function trimCache(cache) {
  return Object.fromEntries(
    Object.entries(cache)
      .sort(
        (left, right) =>
          Number(right[1]?.updatedAt ?? 0) - Number(left[1]?.updatedAt ?? 0),
      )
      .slice(0, CACHE_LIMIT),
  );
}

export function createEpisodeCountResolver(options = {}) {
  const usingLegacyFetcher = Boolean(options.fetcher && !options.progressFetcher);
  const fetcher = options.fetcher ?? fetchBangumiSubjectInfo;
  const progressFetcher = options.progressFetcher ?? fetchBangumiEpisodeProgress;
  const rawGet = options.storageGet ?? defaultRawGet;
  const rawSet = options.storageSet ?? defaultRawSet;
  const now = options.now ?? (() => Date.now());

  function loadCache() {
    const stored = rawGet(EPISODE_CACHE_KEY, "");
    if (!stored) {
      return {};
    }
    try {
      const parsed = typeof stored === "string" ? JSON.parse(stored) : stored;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  let cache = loadCache();
  const pending = new Map();

  function buildEndedIndexResult(direct) {
    return {
      totalEpisodes: direct,
      airedEpisodes: direct,
      isCompleted: true,
      source: "index",
      airedSource: "index-ended",
      cached: true,
    };
  }

  function readFreshEntry(subjectId, item, directTotal) {
    const entry = cache[subjectId];
    if (!entry || typeof entry !== "object") {
      return null;
    }
    const updatedAt = Number(entry.updatedAt);
    if (!Number.isFinite(updatedAt)) {
      return null;
    }
    const nowMs = now();
    const todayDateKey = formatLocalDateKey(nowMs);
    const totalEpisodes = directTotal ?? sanitizeTotalEpisodes(entry.totalEpisodes);
    const airedEpisodes = sanitizeWatchedEpisode(entry.airedEpisodes, null);
    const ended = isEndedItem(item, nowMs);
    const isCompleted = Boolean(
      entry.isCompleted ||
        (totalEpisodes !== null &&
          airedEpisodes !== null &&
          airedEpisodes >= totalEpisodes) ||
        (usingLegacyFetcher && totalEpisodes !== null && ended),
    );
    if (isCompleted) {
      if (nowMs - updatedAt >= ENDED_CACHE_AGE) {
        return null;
      }
    } else {
      if (
        !usingLegacyFetcher &&
        entry.dateKey &&
        entry.dateKey !== todayDateKey
      ) {
        return null;
      }
      if (nowMs - updatedAt >= ONGOING_CACHE_AGE) {
        return null;
      }
    }
    return {
      totalEpisodes,
      airedEpisodes: airedEpisodes ?? (ended && totalEpisodes !== null ? totalEpisodes : null),
      isCompleted,
      source:
        directTotal !== null
          ? "index"
          : totalEpisodes !== null
            ? "bangumi"
            : "empty",
      airedSource:
        airedEpisodes !== null
          ? "bangumi"
          : ended && totalEpisodes !== null
            ? "index-ended"
            : "empty",
      cached: true,
    };
  }

  function peek(item) {
    const nowMs = now();
    const direct = extractItemTotalEpisodes(item);
    const ended = isEndedItem(item, nowMs);
    if (direct !== null && ended) {
      return buildEndedIndexResult(direct);
    }
    if (usingLegacyFetcher && direct !== null) {
      return {
        totalEpisodes: direct,
        airedEpisodes: null,
        isCompleted: false,
        source: "index",
        airedSource: "none",
        cached: true,
      };
    }
    const subjectId = String(item?.sites?.bangumi ?? "").trim();
    if (!subjectId) {
      return {
        totalEpisodes: direct,
        airedEpisodes: isUpcomingItem(item, nowMs) ? 0 : null,
        isCompleted: false,
        source: direct !== null ? "index" : "none",
        airedSource: "none",
        cached: true,
      };
    }
    const fresh = readFreshEntry(subjectId, item, direct);
    if (fresh) {
      return fresh;
    }
    if (direct !== null) {
      return {
        totalEpisodes: direct,
        airedEpisodes: null,
        isCompleted: false,
        source: "index",
        airedSource: "idle",
        cached: false,
      };
    }
    return null;
  }

  async function persistEpisodeProgress(subjectId, item, directTotal) {
    const nowMs = now();
    const todayDateKey = formatLocalDateKey(nowMs);
    const ended = isEndedItem(item, nowMs);
    const upcoming = isUpcomingItem(item, nowMs);
    try {
      const info = usingLegacyFetcher
        ? await fetcher(subjectId)
        : await progressFetcher(subjectId, {
            now: nowMs,
            fallbackTotalEpisodes: directTotal,
            ended,
            upcoming,
          });
      const fetchedTotal = sanitizeTotalEpisodes(info?.totalEpisodes ?? info?.eps);
      const totalEpisodes = directTotal ?? fetchedTotal;
      const airedError = Boolean(info?.airedError);
      const airedEpisodes = airedError
        ? null
        : sanitizeWatchedEpisode(info?.airedEpisodes, null);
      const isCompleted = Boolean(
        !airedError &&
          (info?.isCompleted ||
            (totalEpisodes !== null &&
              airedEpisodes !== null &&
              airedEpisodes >= totalEpisodes)),
      );
      if (!airedError) {
        cache = trimCache({
          ...cache,
          [subjectId]: {
            totalEpisodes: fetchedTotal ?? totalEpisodes,
            airedEpisodes,
            isCompleted,
            dateKey: info?.dateKey || todayDateKey,
            updatedAt: nowMs,
          },
        });
        rawSet(EPISODE_CACHE_KEY, JSON.stringify(cache));
      }
      return {
        totalEpisodes,
        airedEpisodes:
          airedEpisodes ??
          (!airedError && ended && totalEpisodes !== null ? totalEpisodes : null),
        isCompleted,
        source:
          directTotal !== null
            ? "index"
            : totalEpisodes !== null
              ? "bangumi"
              : "empty",
        airedSource: airedError
          ? "error"
          : airedEpisodes !== null
            ? "bangumi"
            : ended && totalEpisodes !== null
              ? "index-ended"
              : "empty",
        cached: false,
      };
    } catch {
      return {
        totalEpisodes: directTotal,
        airedEpisodes: null,
        isCompleted: false,
        source: directTotal !== null ? "index" : "error",
        airedSource: "error",
        cached: false,
      };
    }
  }

  function resolveEpisodeCount(item, resolveOptions = {}) {
    const nowMs = now();
    const direct = extractItemTotalEpisodes(item);
    const ended = isEndedItem(item, nowMs);
    if (direct !== null && ended) {
      return Promise.resolve(buildEndedIndexResult(direct));
    }
    if (usingLegacyFetcher && direct !== null) {
      return Promise.resolve({
        totalEpisodes: direct,
        airedEpisodes: null,
        isCompleted: false,
        source: "index",
        airedSource: "none",
        cached: true,
      });
    }
    const subjectId = String(item?.sites?.bangumi ?? "").trim();
    if (!subjectId) {
      return Promise.resolve({
        totalEpisodes: direct,
        airedEpisodes: isUpcomingItem(item, nowMs) ? 0 : null,
        isCompleted: false,
        source: direct !== null ? "index" : "none",
        airedSource: "none",
        cached: true,
      });
    }
    if (!resolveOptions.force) {
      const cached = readFreshEntry(subjectId, item, direct);
      if (cached) {
        return Promise.resolve(cached);
      }
    }
    const pendingKey = resolveOptions.force ? `${subjectId}:force` : subjectId;
    if (!pending.has(pendingKey)) {
      pending.set(
        pendingKey,
        persistEpisodeProgress(subjectId, item, direct).finally(() =>
          pending.delete(pendingKey),
        ),
      );
    }
    return pending.get(pendingKey);
  }

  resolveEpisodeCount.peek = peek;
  return resolveEpisodeCount;
}
