import {
  hasDisplayableMangaInfo,
  parsePositiveInt,
  resolveMangaSourceResult,
} from "../../../scripts/manga-source-data.mjs";
import { requestJson } from "./network.js";

const MANGA_CACHE_KEY = "bangumi-scout.manga-source-cache.v1";
const CACHE_LIMIT = 400;
const FINISHED_CACHE_AGE = 14 * 24 * 60 * 60 * 1000;
const DEFAULT_CACHE_AGE = 24 * 60 * 60 * 1000;
const INCONCLUSIVE_MEMORY_AGE = 10 * 60 * 1000;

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
    // Source manga metadata stays cached in memory when storage is unavailable.
  }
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

export function buildMangaCacheKey(item) {
  const sites = item?.sites ?? item?.externalIds ?? {};
  const bangumiId = parsePositiveInt(sites.bangumi ?? item?.bangumiId);
  const anilistId = parsePositiveInt(
    sites.anilist ?? sites.aniList ?? item?.anilistId,
  );
  const malId = parsePositiveInt(sites.mal ?? item?.malId);
  if (bangumiId === null && anilistId === null && malId === null) {
    return null;
  }
  return `bgm:${bangumiId ?? ""}|al:${anilistId ?? ""}|mal:${malId ?? ""}`;
}

function defaultResolver(item) {
  return resolveMangaSourceResult(item, {
    requestJson,
    bangumiHeaders: {
      "User-Agent": "anime-index-userscript/0.5",
    },
    timeout: 9000,
  });
}

export function createMangaSourceResolver(options = {}) {
  const fetcher = options.fetcher ?? defaultResolver;
  const rawGet = options.storageGet ?? defaultRawGet;
  const rawSet = options.storageSet ?? defaultRawSet;
  const now = options.now ?? (() => Date.now());

  function loadCache() {
    const stored = rawGet(MANGA_CACHE_KEY, "");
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
  const inconclusiveAt = new Map();
  const pending = new Map();

  function persistCache() {
    cache = trimCache(cache);
    rawSet(MANGA_CACHE_KEY, JSON.stringify(cache));
  }

  function readFreshEntry(key) {
    const nowMs = now();
    const entry = cache[key];
    if (entry && typeof entry === "object") {
      const updatedAt = Number(entry.updatedAt);
      if (Number.isFinite(updatedAt)) {
        const info = hasDisplayableMangaInfo(entry.info) ? entry.info : null;
        const maxAge =
          info && info.status === "FINISHED" && parsePositiveInt(info.chapters) !== null
            ? FINISHED_CACHE_AGE
            : DEFAULT_CACHE_AGE;
        if (nowMs - updatedAt < maxAge) {
          return { hit: true, info };
        }
      }
    }
    const failedAt = inconclusiveAt.get(key);
    if (failedAt !== undefined && nowMs - failedAt < INCONCLUSIVE_MEMORY_AGE) {
      return { hit: true, info: null };
    }
    return { hit: false, info: null };
  }

  async function resolve(item) {
    const key = buildMangaCacheKey(item);
    if (!key) {
      return null;
    }
    const fresh = readFreshEntry(key);
    if (fresh.hit) {
      return fresh.info;
    }
    if (pending.has(key)) {
      return pending.get(key);
    }

    const request = Promise.resolve()
      .then(() => fetcher(item))
      .then((raw) => {
        const result =
          raw && typeof raw === "object" && "conclusive" in raw
            ? raw
            : { info: raw ?? null, conclusive: true };
        const info = hasDisplayableMangaInfo(result.info) ? result.info : null;
        const timestamp = now();
        if (info || result.conclusive) {
          inconclusiveAt.delete(key);
          cache[key] = { info, updatedAt: timestamp };
          persistCache();
        } else {
          inconclusiveAt.set(key, timestamp);
        }
        return info;
      })
      .catch(() => {
        inconclusiveAt.set(key, now());
        return null;
      })
      .finally(() => {
        pending.delete(key);
      });

    pending.set(key, request);
    return request;
  }

  resolve.peek = (item) => {
    const key = buildMangaCacheKey(item);
    if (!key) {
      return { hit: true, info: null };
    }
    return readFreshEntry(key);
  };

  return resolve;
}
