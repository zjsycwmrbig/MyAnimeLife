import {
  hasReviewLexiconData,
  parsePositiveInt,
  resolveReviewLexicon,
} from "../../../scripts/review-lexicon-data.mjs";
import { requestJson } from "./network.js";

export const REVIEW_LEXICON_CACHE_KEY = "bangumi-scout.review-lexicon-cache.v1";
const CACHE_LIMIT = 250;
const DEFAULT_CACHE_AGE = 30 * 24 * 60 * 60 * 1000;
const SOFT_MEMORY_AGE = 10 * 60 * 1000;
const BANGUMI_USER_AGENT = "anime-index-userscript/0.7.0";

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
    // Lexicon metadata stays cached in memory when storage is unavailable.
  }
}

function trimCache(cache, limit) {
  return Object.fromEntries(
    Object.entries(cache)
      .sort(
        (left, right) =>
          Number(right[1]?.updatedAt ?? 0) - Number(left[1]?.updatedAt ?? 0),
      )
      .slice(0, limit),
  );
}

export function buildReviewLexiconCacheKey(item) {
  const sites = item?.sites ?? item?.externalIds ?? {};
  const bangumiId = parsePositiveInt(sites.bangumi ?? item?.bangumiId);
  return bangumiId !== null ? `bgm:${bangumiId}` : null;
}

function defaultFetcher(item, context = {}) {
  return resolveReviewLexicon(item, {
    requestJson,
    bangumiHeaders: {
      "User-Agent": BANGUMI_USER_AGENT,
    },
    timeout: 9000,
    fallbackSummary: context.fallbackSummary,
    bilibiliActorsText: context.bilibiliActorsText,
    bilibiliStaffText: context.bilibiliStaffText,
    extraTitles: context.extraTitles,
  });
}

export function createReviewLexiconResolver(options = {}) {
  const fetcher = options.fetcher ?? defaultFetcher;
  const rawGet = options.storageGet ?? defaultRawGet;
  const rawSet = options.storageSet ?? defaultRawSet;
  const now = options.now ?? (() => Date.now());
  const cacheLimit = Number(options.cacheLimit) || CACHE_LIMIT;

  function loadCache() {
    const stored = rawGet(REVIEW_LEXICON_CACHE_KEY, "");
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
  const softMemory = new Map();
  const pending = new Map();

  function persistCache() {
    cache = trimCache(cache, cacheLimit);
    rawSet(REVIEW_LEXICON_CACHE_KEY, JSON.stringify(cache));
  }

  function readFreshEntry(key) {
    const nowMs = now();
    const entry = cache[key];
    if (entry && typeof entry === "object") {
      const updatedAt = Number(entry.updatedAt);
      if (Number.isFinite(updatedAt) && nowMs - updatedAt < DEFAULT_CACHE_AGE) {
        return {
          hit: true,
          info: hasReviewLexiconData(entry.info) ? entry.info : null,
          partial: false,
          fromCache: true,
        };
      }
    }
    const transient = softMemory.get(key);
    if (transient && nowMs - transient.updatedAt < SOFT_MEMORY_AGE) {
      return {
        hit: true,
        info: hasReviewLexiconData(transient.info) ? transient.info : null,
        partial: Boolean(transient.partial),
        fromCache: true,
      };
    }
    return { hit: false, info: null, partial: false, fromCache: false };
  }

  async function resolve(item, callOptions = {}) {
    const force = Boolean(callOptions.force);
    const key = buildReviewLexiconCacheKey(item);
    if (!key) {
      try {
        const raw = await fetcher(item, callOptions);
        const info = hasReviewLexiconData(raw?.info ?? raw)
          ? (raw?.info ?? raw)
          : null;
        return { info, partial: false, fromCache: false, failed: false };
      } catch {
        return { info: null, partial: false, fromCache: false, failed: true };
      }
    }

    if (!force) {
      const fresh = readFreshEntry(key);
      if (fresh.hit) {
        return {
          info: fresh.info,
          partial: fresh.partial,
          fromCache: true,
          failed: false,
        };
      }
      if (pending.has(key)) {
        return pending.get(key);
      }
    } else {
      softMemory.delete(key);
      if (pending.has(key)) {
        return pending.get(key);
      }
    }

    const request = Promise.resolve()
      .then(() => fetcher(item, callOptions))
      .then((raw) => {
        const result =
          raw && typeof raw === "object" && "conclusive" in raw
            ? raw
            : { info: raw ?? null, conclusive: true, partial: false };
        const info = hasReviewLexiconData(result.info) ? result.info : null;
        const partial = Boolean(result.partial && info);
        const timestamp = now();
        if (result.conclusive && !partial) {
          softMemory.delete(key);
          cache[key] = { info, updatedAt: timestamp };
          persistCache();
        } else {
          softMemory.set(key, { info, partial, updatedAt: timestamp });
        }
        return {
          info,
          partial,
          fromCache: false,
          failed: !info && !result.conclusive,
        };
      })
      .catch(() => {
        softMemory.set(key, { info: null, partial: false, updatedAt: now() });
        return { info: null, partial: false, fromCache: false, failed: true };
      })
      .finally(() => {
        if (pending.get(key) === request) {
          pending.delete(key);
        }
      });

    pending.set(key, request);
    return request;
  }

  resolve.peek = (item) => {
    const key = buildReviewLexiconCacheKey(item);
    if (!key) {
      return { hit: false, info: null, partial: false, fromCache: false };
    }
    return readFreshEntry(key);
  };

  return resolve;
}
