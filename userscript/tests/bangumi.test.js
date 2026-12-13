import test from "node:test";
import assert from "node:assert/strict";
import { normalizeCoverUrl } from "../src/core/cover-url.js";
import {
  extractBangumiCoverUrl,
  extractBangumiEpisodeProgress,
  extractBangumiTotalEpisodes,
  formatLocalDateKey,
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

test("extracts aired main-episode progress from Bangumi episodes", () => {
  const ongoing = extractBangumiEpisodeProgress(
    { total_episodes: 12 },
    [
      { type: 0, airdate: "2026-10-04" },
      { type: 0, airdate: "2026-10-11" },
      { type: 1, airdate: "2026-10-12" },
      { type: 0, airdate: "2026-10-25" },
      { type: 0, airdate: "" },
    ],
    "2026-10-18",
  );
  assert.equal(ongoing.totalEpisodes, 12);
  assert.equal(ongoing.airedEpisodes, 2);
  assert.equal(ongoing.isCompleted, false);

  const singleEp = extractBangumiEpisodeProgress(
    { total_episodes: 1, date: "2026-10-01" },
    [],
    "2026-10-18",
  );
  assert.equal(singleEp.airedEpisodes, 1);
  assert.equal(singleEp.isCompleted, true);

  const upcoming = extractBangumiEpisodeProgress(
    { total_episodes: 12, date: "2027-01-05" },
    [],
    "2026-10-18",
  );
  assert.equal(upcoming.airedEpisodes, 0);
  assert.equal(upcoming.isCompleted, false);

  const endedNoDates = extractBangumiEpisodeProgress(
    { total_episodes: 12 },
    [{ type: 0, airdate: "" }],
    "2026-10-18",
    { ended: true },
  );
  assert.equal(endedNoDates.airedEpisodes, 12);
  assert.equal(endedNoDates.isCompleted, true);

  const ongoingNoDates = extractBangumiEpisodeProgress(
    { total_episodes: 12 },
    [{ type: 0, airdate: "" }],
    "2026-10-18",
  );
  assert.equal(ongoingNoDates.airedEpisodes, null);
  assert.match(formatLocalDateKey(new Date(2026, 9, 5)), /^2026-10-05$/u);
});

test("caches aired progress with short ongoing TTL, date rollover invalidation, and ended bypass", async () => {
  const store = new Map();
  let calls = 0;
  let clock = new Date(2026, 11, 13, 23, 45, 0).getTime();
  let nextPayload = {
    totalEpisodes: 12,
    airedEpisodes: 8,
    isCompleted: false,
    airedError: false,
  };
  const resolve = createEpisodeCountResolver({
    progressFetcher: async () => {
      calls += 1;
      return { ...nextPayload, dateKey: formatLocalDateKey(clock) };
    },
    storageGet: (key, fallback) => store.get(key) ?? fallback,
    storageSet: (key, value) => store.set(key, value),
    now: () => clock,
  });

  // Ended item with index total skips network calls
  const ended = await resolve({
    totalEpisodes: 24,
    end: "2025-03-30T00:00:00Z",
    sites: { bangumi: "99" },
  });
  assert.equal(ended.airedEpisodes, 24);
  assert.equal(ended.airedSource, "index-ended");
  assert.equal(calls, 0);

  // Ongoing item still queries aired progress even when index has totalEpisodes
  const partialPeek = resolve.peek({ totalEpisodes: 12, sites: { bangumi: "300" } });
  assert.equal(partialPeek.totalEpisodes, 12);
  assert.equal(partialPeek.airedSource, "idle");

  const first = await resolve({ totalEpisodes: 12, sites: { bangumi: "300" } });
  assert.equal(first.totalEpisodes, 12);
  assert.equal(first.airedEpisodes, 8);
  assert.equal(first.airedSource, "bangumi");
  assert.equal(calls, 1);

  // Within 30 minutes on the same day -> cached
  clock += 10 * 60 * 1000; // 23:55
  const cached = await resolve({ totalEpisodes: 12, sites: { bangumi: "300" } });
  assert.equal(cached.cached, true);
  assert.equal(calls, 1);

  // Crossing local midnight invalidates ongoing cache even within 30 minutes
  clock += 10 * 60 * 1000; // 00:05 next day
  nextPayload = {
    totalEpisodes: 12,
    airedEpisodes: 9,
    isCompleted: false,
    airedError: false,
  };
  const nextDay = await resolve({ totalEpisodes: 12, sites: { bangumi: "300" } });
  assert.equal(nextDay.airedEpisodes, 9);
  assert.equal(calls, 2);

  // After 31 minutes -> refreshes; completed status sticks across days
  clock += 31 * 60 * 1000;
  nextPayload = {
    totalEpisodes: 12,
    airedEpisodes: 12,
    isCompleted: true,
    airedError: false,
  };
  const finished = await resolve({ totalEpisodes: 12, sites: { bangumi: "300" } });
  assert.equal(finished.airedEpisodes, 12);
  assert.equal(finished.isCompleted, true);
  assert.equal(calls, 3);

  clock += 10 * 24 * 60 * 60 * 1000;
  const stillCached = await resolve({ totalEpisodes: 12, sites: { bangumi: "300" } });
  assert.equal(stillCached.cached, true);
  assert.equal(calls, 3);

  // airedError preserves totalEpisodes without persisting into cache
  nextPayload = {
    totalEpisodes: 24,
    airedEpisodes: null,
    isCompleted: false,
    airedError: true,
  };
  const errored = await resolve({ sites: { bangumi: "400" } });
  assert.equal(errored.totalEpisodes, 24);
  assert.equal(errored.airedEpisodes, null);
  assert.equal(errored.airedSource, "error");
  assert.equal(resolve.peek({ sites: { bangumi: "400" } }), null);
});
