import { fetchBangumiSubjectInfo } from "../recognizers/bangumi.js";
import {
  extractItemTotalEpisodes,
  sanitizeTotalEpisodes,
} from "./watching.js";

const EPISODE_CACHE_KEY = "bangumi-scout.episode-cache.v1";
const CACHE_LIMIT = 600;
const ENDED_CACHE_AGE = 30 * 24 * 60 * 60 * 1000;
const ONGOING_CACHE_AGE = 24 * 60 * 60 * 1000;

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
  const fetcher = options.fetcher ?? fetchBangumiSubjectInfo;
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

  function readFreshEntry(subjectId, item) {
    const entry = cache[subjectId];
    if (!entry || typeof entry !== "object") {
      return null;
    }
    const updatedAt = Number(entry.updatedAt);
    if (!Number.isFinite(updatedAt)) {
      return null;
    }
    const totalEpisodes = sanitizeTotalEpisodes(entry.totalEpisodes);
    const maxAge =
      totalEpisodes !== null && isEndedItem(item, now())
        ? ENDED_CACHE_AGE
        : ONGOING_CACHE_AGE;
    if (now() - updatedAt >= maxAge) {
      return null;
    }
    return {
      totalEpisodes,
      source: totalEpisodes !== null ? "bangumi" : "empty",
      cached: true,
    };
  }

  function peek(item) {
    const direct = extractItemTotalEpisodes(item);
    if (direct !== null) {
      return { totalEpisodes: direct, source: "index", cached: true };
    }
    const subjectId = String(item?.sites?.bangumi ?? "").trim();
    if (!subjectId) {
      return { totalEpisodes: null, source: "none", cached: true };
    }
    return readFreshEntry(subjectId, item);
  }

  async function persistTotalEpisodes(subjectId) {
    try {
      const info = await fetcher(subjectId);
      const totalEpisodes = sanitizeTotalEpisodes(
        info?.totalEpisodes ?? info?.eps,
      );
      cache = trimCache({
        ...cache,
        [subjectId]: {
          totalEpisodes,
          updatedAt: now(),
        },
      });
      rawSet(EPISODE_CACHE_KEY, JSON.stringify(cache));
      return {
        totalEpisodes,
        source: totalEpisodes !== null ? "bangumi" : "empty",
        cached: false,
      };
    } catch {
      return {
        totalEpisodes: null,
        source: "error",
        cached: false,
      };
    }
  }

  function resolveEpisodeCount(item) {
    const direct = extractItemTotalEpisodes(item);
    if (direct !== null) {
      return Promise.resolve({
        totalEpisodes: direct,
        source: "index",
        cached: true,
      });
    }
    const subjectId = String(item?.sites?.bangumi ?? "").trim();
    if (!subjectId) {
      return Promise.resolve({
        totalEpisodes: null,
        source: "none",
        cached: true,
      });
    }
    const cached = readFreshEntry(subjectId, item);
    if (cached) {
      return Promise.resolve(cached);
    }
    if (!pending.has(subjectId)) {
      pending.set(
        subjectId,
        persistTotalEpisodes(subjectId).finally(() => pending.delete(subjectId)),
      );
    }
    return pending.get(subjectId);
  }

  resolveEpisodeCount.peek = peek;
  return resolveEpisodeCount;
}
