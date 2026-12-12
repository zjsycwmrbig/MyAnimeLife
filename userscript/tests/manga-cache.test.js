import assert from "node:assert/strict";
import test from "node:test";
import { createMangaSourceResolver } from "../src/core/manga-cache.js";

test("deduplicates concurrent lookups and respects finished vs default cache TTL", async () => {
  const store = new Map();
  let currentTime = 1_000_000;
  let calls = 0;

  const resolver = createMangaSourceResolver({
    storageGet: (key, fallback) => (store.has(key) ? store.get(key) : fallback),
    storageSet: (key, value) => store.set(key, value),
    now: () => currentTime,
    fetcher: async (item) => {
      calls += 1;
      await Promise.resolve();
      if (item.sites.bangumi === "1428") {
        return {
          conclusive: true,
          info: {
            title: "钢之炼金术师",
            status: "FINISHED",
            chapters: 108,
            latestChapter: null,
            volumes: 27,
            animeStart: null,
            animeEnd: null,
            sources: ["bangumi"],
            links: { bangumi: "https://bgm.tv/subject/4923", anilist: null, mangaupdates: null },
          },
        };
      }
      return {
        conclusive: true,
        info: null,
      };
    },
  });

  const fmab = { id: "a1", sites: { bangumi: "1428" } };
  assert.deepEqual(resolver.peek(fmab), { hit: false, info: null });

  const [first, second] = await Promise.all([resolver(fmab), resolver(fmab)]);
  assert.equal(calls, 1);
  assert.equal(first.chapters, 108);
  assert.equal(second.chapters, 108);
  assert.equal(resolver.peek(fmab).hit, true);
  assert.equal(resolver.peek(fmab).info.volumes, 27);

  // After 3 days, finished manga with chapters is still fresh (14d TTL).
  currentTime += 3 * 24 * 60 * 60 * 1000;
  assert.equal(resolver.peek(fmab).hit, true);

  // Conclusive negative hit caches for 24 hours.
  const original = { id: "a2", sites: { bangumi: "364450" } };
  assert.equal(await resolver(original), null);
  assert.equal(calls, 2);
  assert.deepEqual(resolver.peek(original), { hit: true, info: null });

  currentTime += 25 * 60 * 60 * 1000;
  assert.equal(resolver.peek(original).hit, false);
});

test("does not persist inconclusive outage into storage", async () => {
  const store = new Map();
  let currentTime = 5_000_000;
  let calls = 0;

  const resolver = createMangaSourceResolver({
    storageGet: (key, fallback) => (store.has(key) ? store.get(key) : fallback),
    storageSet: (key, value) => store.set(key, value),
    now: () => currentTime,
    fetcher: async () => {
      calls += 1;
      return { info: null, conclusive: false };
    },
  });

  const item = { id: "a3", sites: { bangumi: "400602" } };
  assert.equal(await resolver(item), null);
  assert.equal(store.size, 0);
  assert.equal(resolver.peek(item).hit, true);

  // Short in-memory cooldown (10 min) expires so next open retries.
  currentTime += 11 * 60 * 1000;
  assert.equal(resolver.peek(item).hit, false);
  await resolver(item);
  assert.equal(calls, 2);
});
