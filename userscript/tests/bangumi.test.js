import test from "node:test";
import assert from "node:assert/strict";
import { normalizeCoverUrl } from "../src/core/cover-url.js";
import {
  extractBangumiCoverUrl,
  extractBangumiTotalEpisodes,
} from "../src/recognizers/bangumi.js";
import { createEpisodeCountResolver } from "../src/core/episode-cache.js";

test("prefers a large Bangumi subject cover", () => {
  const cover = extractBangumiCoverUrl({
    images: {
      large: "https://lain.bgm.tv/pic/cover/l/example.jpg",
      common: "https://lain.bgm.tv/pic/cover/c/example.jpg",
    },
  });

  assert.equal(cover, "https://lain.bgm.tv/pic/cover/l/example.jpg");
});

test("rejects unsupported cover URL schemes", () => {
  const cover = extractBangumiCoverUrl({
    images: {
      large: "javascript:alert(1)",
      common: "https://lain.bgm.tv/pic/cover/c/example.jpg",
    },
  });

  assert.equal(cover, "https://lain.bgm.tv/pic/cover/c/example.jpg");
});

test("normalizes protocol-relative cover URLs", () => {
  assert.equal(
    normalizeCoverUrl("//i0.hdslb.com/bfs/bangumi/example.jpg"),
    "https://i0.hdslb.com/bfs/bangumi/example.jpg",
  );
  assert.equal(normalizeCoverUrl("javascript:alert(1)"), null);
});

test("extracts total episode count from Bangumi subject payload", () => {
  assert.equal(extractBangumiTotalEpisodes({ total_episodes: 12, eps: 10 }), 12);
  assert.equal(extractBangumiTotalEpisodes({ total_episodes: 0, eps: 24 }), 24);
  assert.equal(extractBangumiTotalEpisodes({ total_episodes: 0, eps: 0 }), null);
  assert.equal(extractBangumiTotalEpisodes({ total_episodes: "12.5" }), null);
});

test("resolves and caches episode counts preferring index metadata over API", async () => {
  const store = new Map();
  let calls = 0;
  let clock = 1_700_000_000_000;
  const resolve = createEpisodeCountResolver({
    fetcher: async () => {
      calls += 1;
      return { coverUrl: null, totalEpisodes: 12, eps: 12 };
    },
    storageGet: (key, fallback) => store.get(key) ?? fallback,
    storageSet: (key, value) => store.set(key, value),
    now: () => clock,
  });

  const fromIndex = await resolve({ totalEpisodes: 26, sites: { bangumi: "100" } });
  assert.equal(fromIndex.totalEpisodes, 26);
  assert.equal(fromIndex.source, "index");
  assert.equal(calls, 0);

  const first = await resolve({ sites: { bangumi: "200" } });
  assert.equal(first.totalEpisodes, 12);
  assert.equal(first.source, "bangumi");
  assert.equal(calls, 1);

  const cached = await resolve({ sites: { bangumi: "200" } });
  assert.equal(cached.totalEpisodes, 12);
  assert.equal(cached.cached, true);
  assert.equal(calls, 1);

  clock += 25 * 60 * 60 * 1000;
  await resolve({ sites: { bangumi: "200" } });
  assert.equal(calls, 2);
});
