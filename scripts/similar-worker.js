import {
  computeSimilarRecommendationsForRecord,
  expandPersonalRecommendationCache,
} from "../scripts/recommendations.mjs";

const jsonCache = new Map();

async function fetchJson(url, { optional = false } = {}) {
  if (!url) {
    return null;
  }
  if (jsonCache.has(url)) {
    return jsonCache.get(url);
  }
  const pending = (async () => {
    const response = await fetch(url, {
      headers: { Accept: "application/json" },
    });
    if (optional && response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return response.json();
  })();
  jsonCache.set(url, pending);
  try {
    return await pending;
  } catch (error) {
    jsonCache.delete(url);
    throw error;
  }
}

self.addEventListener("message", async (event) => {
  const { type, requestId, record, sources } = event.data ?? {};
  if (type !== "compute") {
    return;
  }
  try {
    const [publicSnapshot, catalogMetadata, personalCache, library] =
      await Promise.all([
        fetchJson(sources?.publicUrl, { optional: true }),
        fetchJson(sources?.catalogUrl, { optional: true }),
        fetchJson(sources?.personalUrl, { optional: true }),
        fetchJson(sources?.libraryUrl, { optional: true }),
      ]);
    const payload = computeSimilarRecommendationsForRecord({
      publicSnapshot: publicSnapshot ?? { subjects: {} },
      catalogMetadata: catalogMetadata ?? { items: {} },
      personalCacheEntries: expandPersonalRecommendationCache(personalCache),
      records: Array.isArray(library?.items) ? library.items : [],
      record,
      generatedAt: library?.generatedAt ?? publicSnapshot?.generatedAt ?? "",
    });
    self.postMessage({ requestId, ok: true, payload });
  } catch (error) {
    self.postMessage({
      requestId,
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    });
  }
});
