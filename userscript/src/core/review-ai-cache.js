import {
  generateReviewSuggestionsWithDeepSeek,
  hashPromptFingerprint,
  normalizeAiReviewConfig,
  polishReviewWithDeepSeek,
  summarizeReviewAiContext,
} from "./review-ai.js";

export const REVIEW_AI_CACHE_KEY = "bangumi-scout.review-ai-cache.v1";
const CACHE_LIMIT = 100;
const DEFAULT_CACHE_AGE = 7 * 24 * 60 * 60 * 1000;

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
    // AI review cache stays in memory when browser storage is unavailable.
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

function hasValidSuggestData(data) {
  return Boolean(
    data &&
      typeof data === "object" &&
      Array.isArray(data.suggestions) &&
      data.suggestions.length > 0,
  );
}

function normalizeContextMeta(meta) {
  if (!meta || typeof meta !== "object") {
    return null;
  }
  const commentCount = Math.max(0, Math.round(Number(meta.commentCount) || 0));
  const commentChars = Math.max(0, Math.round(Number(meta.commentChars) || 0));
  const pageTextChars = Math.max(0, Math.round(Number(meta.pageTextChars) || 0));
  return {
    commentCount,
    commentChars,
    pageTextChars,
    totalChars: commentChars + pageTextChars,
  };
}

export function buildReviewAiCacheKey(item, settings, snapshot) {
  const sites = item?.sites ?? item?.externalIds ?? {};
  const itemKey = sites.bangumi
    ? `bgm:${sites.bangumi}`
    : item?.id
      ? `id:${item.id}`
      : null;
  if (!itemKey) {
    return null;
  }
  const config = normalizeAiReviewConfig(settings?.aiReview);
  const fingerprint = hashPromptFingerprint(
    JSON.stringify({
      baseUrl: String(settings?.ai?.baseUrl ?? "").trim(),
      model: String(settings?.ai?.model ?? "").trim(),
      mode: snapshot?.mode ?? "archived",
      watchedEpisode: snapshot?.watchedEpisode ?? null,
      rating: snapshot?.rating ?? null,
      showSummary: config.showSummary,
      style: config.style,
      length: config.length,
      suggestionCount: config.suggestionCount,
      includeLexicon: config.includeLexicon,
      includePageComments: config.includePageComments,
      includePageText: config.includePageText,
      maxPageContextChars: config.maxPageContextChars,
      avoidSpoilers: config.avoidSpoilers,
      extraInstruction: config.extraInstruction,
      systemPrompt: config.systemPrompt,
      suggestTemplate: config.suggestTemplate,
    }),
  );
  return `${itemKey}:${fingerprint}`;
}

export function createReviewAiService(options = {}) {
  const suggestFetcher =
    options.suggestFetcher ?? generateReviewSuggestionsWithDeepSeek;
  const polishFetcher = options.polishFetcher ?? polishReviewWithDeepSeek;
  const rawGet = options.storageGet ?? defaultRawGet;
  const rawSet = options.storageSet ?? defaultRawSet;
  const now = options.now ?? (() => Date.now());
  const cacheLimit = Number(options.cacheLimit) || CACHE_LIMIT;
  const cacheAge = Number(options.cacheAge) || DEFAULT_CACHE_AGE;

  function loadCache() {
    const stored = rawGet(REVIEW_AI_CACHE_KEY, "");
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

  function persistCache() {
    cache = trimCache(cache, cacheLimit);
    rawSet(REVIEW_AI_CACHE_KEY, JSON.stringify(cache));
  }

  function readFreshEntry(key) {
    if (!key) {
      return { hit: false, data: null, updatedAt: 0, contextMeta: null };
    }
    const entry = cache[key];
    if (!entry || typeof entry !== "object") {
      return { hit: false, data: null, updatedAt: 0, contextMeta: null };
    }
    const updatedAt = Number(entry.updatedAt);
    if (
      !Number.isFinite(updatedAt) ||
      now() - updatedAt >= cacheAge ||
      !hasValidSuggestData(entry.data)
    ) {
      return { hit: false, data: null, updatedAt: 0, contextMeta: null };
    }
    return {
      hit: true,
      data: entry.data,
      updatedAt,
      contextMeta: normalizeContextMeta(entry.contextMeta),
    };
  }

  function peekSuggestions(item, settings, snapshot) {
    const key = buildReviewAiCacheKey(item, settings, snapshot);
    const fresh = readFreshEntry(key);
    return {
      key,
      hit: fresh.hit,
      data: fresh.data,
      fromCache: fresh.hit,
      updatedAt: fresh.updatedAt,
      contextMeta: fresh.contextMeta,
    };
  }

  async function resolveSuggestions(item, settings, snapshot, callOptions = {}) {
    const force = Boolean(callOptions.force);
    const key = buildReviewAiCacheKey(item, settings, snapshot);
    if (!force && key) {
      const fresh = readFreshEntry(key);
      if (fresh.hit) {
        return {
          key,
          data: fresh.data,
          fromCache: true,
          updatedAt: fresh.updatedAt,
          contextMeta: fresh.contextMeta,
        };
      }
      if (pending.has(key)) {
        return pending.get(key);
      }
    }

    const contextMeta = summarizeReviewAiContext(snapshot);
    const request = Promise.resolve()
      .then(() => suggestFetcher(settings, snapshot, callOptions))
      .then((data) => {
        const updatedAt = now();
        if (key && hasValidSuggestData(data)) {
          cache[key] = { data, updatedAt, contextMeta };
          persistCache();
        }
        return {
          key,
          data,
          fromCache: false,
          updatedAt,
          contextMeta,
        };
      })
      .finally(() => {
        if (key && pending.get(key) === request) {
          pending.delete(key);
        }
      });

    if (key) {
      pending.set(key, request);
    }
    return request;
  }

  async function polish(settings, snapshot, input = {}, callOptions = {}) {
    return polishFetcher(settings, snapshot, input, callOptions);
  }

  function clear() {
    cache = {};
    persistCache();
  }

  return {
    peekSuggestions,
    resolveSuggestions,
    polish,
    clear,
  };
}
