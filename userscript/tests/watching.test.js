import test from "node:test";
import assert from "node:assert/strict";
import { createGithubRecordsService } from "../src/core/github-records.js";
import {
  EPISODE_PAGE_SIZE,
  MAX_WATCHED_EPISODE,
  WATCH_MODES,
  buildEpisodePageModel,
  episodePageForValue,
  extractItemTotalEpisodes,
  formatWatchedEpisode,
  formatWatchedEpisodeProgress,
  hasNumericRating,
  inferWatchMode,
  isActiveRecord,
  WATCHING_SHELF_FILTERS,
  buildWatchingShelfPageModel,
  filterWatchingShelfRecords,
  hasDraftContent,
  isDraftAlreadyArchived,
  isInitialOpenDraft,
  isPendingUnsyncedDraft,
  matchesRemoteRecordContent,
  normalizeWatchMode,
  normalizeWatchingShelfRecords,
  resolveWatchingRepoConfig,
  parseWatchedEpisodeInput,
  resolveLatestWatchableEpisode,
  sanitizeWatchedEpisode,
} from "../src/core/watching.js";

test("normalizes watch modes and active/rating helpers", () => {
  assert.equal(normalizeWatchMode("watching"), WATCH_MODES.WATCHING);
  assert.equal(normalizeWatchMode("archived"), WATCH_MODES.ARCHIVED);
  assert.equal(normalizeWatchMode("unknown", "archived"), WATCH_MODES.ARCHIVED);
  assert.equal(isActiveRecord({ id: "a" }), true);
  assert.equal(isActiveRecord({ id: "a", deletedAt: null }), true);
  assert.equal(isActiveRecord({ id: "a", deletedAt: "2026-10-01T00:00:00Z" }), false);
  assert.equal(hasNumericRating({ rating: 0 }), true);
  assert.equal(hasNumericRating({ rating: 8.5 }), true);
  assert.equal(hasNumericRating({ rating: null }), false);
  assert.equal(hasNumericRating({ rating: "" }), false);
});

test("sanitizes, parses, and formats watched episode progress", () => {
  assert.equal(sanitizeWatchedEpisode(null), null);
  assert.equal(sanitizeWatchedEpisode(""), null);
  assert.equal(sanitizeWatchedEpisode(0), 0);
  assert.equal(sanitizeWatchedEpisode(12), 12);
  assert.equal(sanitizeWatchedEpisode(-1), null);
  assert.equal(sanitizeWatchedEpisode(1.5), null);
  assert.equal(sanitizeWatchedEpisode(MAX_WATCHED_EPISODE + 1), null);

  assert.equal(parseWatchedEpisodeInput(""), null);
  assert.equal(parseWatchedEpisodeInput("0"), 0);
  assert.equal(parseWatchedEpisodeInput(" 24 "), 24);
  assert.throws(() => parseWatchedEpisodeInput("-2"));
  assert.throws(() => parseWatchedEpisodeInput("3.5"));
  assert.throws(() => parseWatchedEpisodeInput("abc"));
  assert.throws(() => parseWatchedEpisodeInput(String(MAX_WATCHED_EPISODE + 1)));

  assert.equal(formatWatchedEpisode(null), "未记录");
  assert.equal(formatWatchedEpisode(0), "待看");
  assert.equal(formatWatchedEpisodeProgress(0, null), "待看");
  assert.equal(formatWatchedEpisodeProgress(0, 12), "待看 · 共 12 集");
  assert.equal(formatWatchedEpisodeProgress(6, 12), "第 6 / 12 集");
  assert.equal(formatWatchedEpisodeProgress(null, 24), "未记录 / 共 24 集");
  assert.equal(formatWatchedEpisode(7), "第 7 集");
});

test("infers watch mode from bangumi-data schedule metadata", () => {
  const now = new Date("2026-10-20T00:00:00.000Z");

  // Ended series -> archived
  assert.equal(
    inferWatchMode(
      { type: "tv", begin: "2026-07-01T00:00:00.000Z", end: "2026-09-30T00:00:00.000Z" },
      { now },
    ).mode,
    WATCH_MODES.ARCHIVED,
  );

  // Currently airing with explicit end -> watching
  assert.equal(
    inferWatchMode(
      { type: "tv", begin: "2026-10-01T00:00:00.000Z", end: "2026-12-25T00:00:00.000Z" },
      { now },
    ).mode,
    WATCH_MODES.WATCHING,
  );

  // Upcoming within 60 days -> watching
  assert.equal(
    inferWatchMode({ type: "tv", begin: "2026-11-15T00:00:00.000Z" }, { now }).mode,
    WATCH_MODES.WATCHING,
  );

  // Far future (>60 days) -> archived
  assert.equal(
    inferWatchMode({ type: "tv", begin: "2027-04-01T00:00:00.000Z" }, { now }).mode,
    WATCH_MODES.ARCHIVED,
  );

  // Started recently without end (<=140 days) -> watching
  assert.equal(
    inferWatchMode({ type: "tv", begin: "2026-08-01T00:00:00.000Z" }, { now }).mode,
    WATCH_MODES.WATCHING,
  );

  // Started 220 days ago with active broadcast -> watching; without broadcast -> archived
  assert.equal(
    inferWatchMode(
      { type: "tv", begin: "2026-03-10T00:00:00.000Z", broadcast: "R/2026-03-10T15:00:00Z/P7D" },
      { now },
    ).mode,
    WATCH_MODES.WATCHING,
  );
  assert.equal(
    inferWatchMode({ type: "tv", begin: "2026-03-10T00:00:00.000Z" }, { now }).mode,
    WATCH_MODES.ARCHIVED,
  );

  // Movie defaults to archived unless upcoming within 60 days
  assert.equal(
    inferWatchMode({ type: "movie", begin: "2026-10-10T00:00:00.000Z" }, { now }).mode,
    WATCH_MODES.ARCHIVED,
  );
  assert.equal(
    inferWatchMode({ type: "movie", begin: "2026-11-10T00:00:00.000Z" }, { now }).mode,
    WATCH_MODES.WATCHING,
  );

  // Year fallback when no begin/end exists
  assert.equal(inferWatchMode({ type: "tv", year: 2026 }, { now }).mode, WATCH_MODES.WATCHING);
  assert.equal(inferWatchMode({ type: "tv", year: 2022 }, { now }).mode, WATCH_MODES.ARCHIVED);

  // Missing metadata -> archived
  assert.equal(inferWatchMode({}, { now }).mode, WATCH_MODES.ARCHIVED);
  assert.equal(inferWatchMode(null, { now }).mode, WATCH_MODES.ARCHIVED);
});

test("extracts optional total episodes and builds paginated episode windows", () => {
  assert.equal(extractItemTotalEpisodes({ totalEpisodes: 12 }), 12);
  assert.equal(extractItemTotalEpisodes({ eps: 24 }), 24);
  assert.equal(extractItemTotalEpisodes({ totalEpisodes: 0, eps: 13 }), 13);
  assert.equal(extractItemTotalEpisodes({ totalEpisodes: -1 }), null);
  assert.equal(extractItemTotalEpisodes({}), null);

  assert.equal(episodePageForValue(null), 0);
  assert.equal(episodePageForValue(0), 0);
  assert.equal(episodePageForValue(1), 0);
  assert.equal(episodePageForValue(EPISODE_PAGE_SIZE), 0);
  assert.equal(episodePageForValue(EPISODE_PAGE_SIZE + 1), 1);

  const singlePage = buildEpisodePageModel({ totalEpisodes: 12, selectedEpisode: 6 });
  assert.equal(singlePage.showPagination, false);
  assert.equal(singlePage.episodes.length, 12);
  assert.equal(singlePage.episodes[11], 12);

  const longSeries = buildEpisodePageModel({ totalEpisodes: 64, selectedEpisode: 50, page: 2 });
  assert.equal(longSeries.showPagination, true);
  assert.equal(longSeries.totalPages, 3);
  assert.equal(longSeries.start, 49);
  assert.equal(longSeries.end, 64);
  assert.equal(longSeries.hasPrev, true);
  assert.equal(longSeries.hasNext, false);

  const beyondKnown = buildEpisodePageModel({ totalEpisodes: 12, selectedEpisode: 15, page: 0 });
  assert.equal(beyondKnown.end, 15);

  const unknown = buildEpisodePageModel({ totalEpisodes: null, selectedEpisode: 30, page: 1 });
  assert.equal(unknown.knownTotal, null);
  assert.equal(unknown.showPagination, true);
  assert.equal(unknown.start, 25);
  assert.equal(unknown.end, 48);
  assert.equal(unknown.hasNext, true);
});

test("resolves latest watchable episode state for catch-up button", () => {
  assert.deepEqual(
    resolveLatestWatchableEpisode({ airedEpisodes: 7, totalEpisodes: 12 }),
    { episode: 7, status: "aired" },
  );
  assert.deepEqual(
    resolveLatestWatchableEpisode({ airedEpisodes: 12, totalEpisodes: 12 }),
    { episode: 12, status: "completed" },
  );
  assert.deepEqual(
    resolveLatestWatchableEpisode({ airedEpisodes: 0, totalEpisodes: 12 }),
    { episode: null, status: "unreleased" },
  );
  assert.deepEqual(
    resolveLatestWatchableEpisode({ airedEpisodes: null, totalEpisodes: 12, isEnded: true }),
    { episode: 12, status: "completed" },
  );
  assert.deepEqual(
    resolveLatestWatchableEpisode({ airedEpisodes: null, totalEpisodes: 12 }),
    { episode: null, status: "unknown" },
  );
});

test("detects already-archived drafts and normalizes watching shelf records", () => {
  assert.equal(isDraftAlreadyArchived({ remoteSource: "archived" }), true);
  assert.equal(
    isDraftAlreadyArchived(
      { remoteSource: null },
      { remoteSource: "archived", syncedFromRemote: true },
    ),
    true,
  );
  assert.equal(
    isDraftAlreadyArchived(
      { remoteSource: null },
      { remoteSource: "archived", syncedFromRemote: false },
    ),
    false,
  );
  assert.equal(isDraftAlreadyArchived({ remoteSource: "watching" }), false);

  const list = normalizeWatchingShelfRecords([
    {
      id: "bangumi:1",
      title: "旧更新",
      watchedEpisode: 3,
      updatedAt: "2026-12-01T10:00:00Z",
      externalIds: { bangumi: "1" },
    },
    {
      id: "bangumi:2",
      title: "新更新",
      watchedEpisode: 0,
      rating: 8.5,
      updatedAt: "2026-12-12T10:00:00Z",
      externalIds: { bangumi: "2" },
    },
    {
      id: "bangumi:3",
      title: "已删除",
      deletedAt: "2026-12-13T00:00:00Z",
      updatedAt: "2026-12-13T00:00:00Z",
    },
    {
      id: "bangumi:2",
      title: "重复条目",
      updatedAt: "2026-12-11T10:00:00Z",
    },
  ]);
  assert.deepEqual(
    list.map((entry) => entry.id),
    ["bangumi:2", "bangumi:1"],
  );
  assert.equal(list[0].watchedEpisode, 0);
  assert.equal(list[0].rating, 8.5);
  const withReview = normalizeWatchingShelfRecords([
    {
      id: "bangumi:9",
      title: "带短评在追",
      watchedEpisode: 4,
      rating: 8,
      review: "第四集节奏起飞",
      updatedAt: "2026-12-18T10:00:00Z",
    },
  ]);
  assert.equal(withReview[0].review, "第四集节奏起飞");
});

test("resolveWatchingRepoConfig reads GitHubRecordsService.getConfig() shape", () => {
  const makeService = (github) =>
    createGithubRecordsService({
      settingsStore: { get: () => ({ github }) },
    });

  const enabled = makeService({
    enabled: true,
    repositoryUrl: "https://github.com/zjsycwmrbig/MyAnimeLife.git",
    branch: "main",
    token: "secret",
  });
  const resolved = resolveWatchingRepoConfig(enabled.getConfig());
  assert.ok(resolved);
  assert.equal(resolved.repoKey, "zjsycwmrbig/MyAnimeLife@main");
  assert.equal(
    resolved.config.urls.contentsUrl,
    "https://api.github.com/repos/zjsycwmrbig/MyAnimeLife/contents",
  );

  const disabled = makeService({
    enabled: false,
    repositoryUrl: "https://github.com/zjsycwmrbig/MyAnimeLife",
    branch: "main",
  });
  assert.equal(resolveWatchingRepoConfig(disabled.getConfig()), null);

  const empty = makeService({
    enabled: true,
    repositoryUrl: "",
    branch: "main",
  });
  assert.equal(resolveWatchingRepoConfig(empty.getConfig()), null);
});

test("matchesRemoteRecordContent detects unchanged archived and watching payloads", () => {
  assert.equal(
    matchesRemoteRecordContent(
      { rating: 9, review: "  好看  ", updatedAt: "2026-12-13T04:40:00Z" },
      { rating: "9.0", review: "好看", updatedAt: "2026-12-01T00:00:00Z" },
      WATCH_MODES.ARCHIVED,
    ),
    true,
  );
  assert.equal(
    matchesRemoteRecordContent(
      { rating: 8.5, review: "改了一句" },
      { rating: 9, review: "好看" },
      WATCH_MODES.ARCHIVED,
    ),
    false,
  );
  assert.equal(
    matchesRemoteRecordContent(
      { rating: 8, review: "", watchedEpisode: 6 },
      { rating: 8, review: "", watchedEpisode: 6 },
      WATCH_MODES.WATCHING,
    ),
    true,
  );
  assert.equal(
    matchesRemoteRecordContent(
      { rating: 8, review: "", watchedEpisode: 7 },
      { rating: 8, review: "", watchedEpisode: 6 },
      WATCH_MODES.WATCHING,
    ),
    false,
  );
});

test("isPendingUnsyncedDraft distinguishes saved uncommitted drafts from blank or synced entries", () => {
  assert.equal(hasDraftContent({}), false);
  assert.equal(hasDraftContent({ rating: 0 }), true);
  assert.equal(hasDraftContent({ watchedEpisode: 0 }), true);
  assert.equal(hasDraftContent({ review: "  很好看  " }), true);

  assert.equal(
    isPendingUnsyncedDraft({ rating: null, review: "", watchedEpisode: null }),
    false,
  );
  assert.equal(
    isPendingUnsyncedDraft({ rating: 8, review: "", watchedEpisode: null }),
    true,
  );
  assert.equal(
    isPendingUnsyncedDraft({ rating: null, review: "", watchedEpisode: 0 }),
    true,
  );
  assert.equal(
    isPendingUnsyncedDraft(
      { rating: 8, review: "待提交", remoteSource: "watching" },
      { rating: 8, review: "待提交", remoteSource: "watching", syncedFromRemote: false },
    ),
    true,
  );
  assert.equal(
    isPendingUnsyncedDraft(
      { rating: 8, review: "已同步", remoteSource: "watching" },
      { rating: 8, review: "已同步", remoteSource: "watching", syncedFromRemote: true },
    ),
    false,
  );
  assert.equal(
    isPendingUnsyncedDraft({ rating: 9, review: "已归档", remoteSource: "archived" }),
    false,
  );
  assert.equal(
    isPendingUnsyncedDraft(
      { rating: null, review: "" },
      { rating: 7.5, review: "", syncedFromRemote: false },
    ),
    true,
  );
});

test("isInitialOpenDraft accepts uncommitted drafts and watching drafts while skipping archived or synced non-watching entries", () => {
  // Uncommitted draft (not synced to Git), even before typing rating/review
  assert.equal(
    isInitialOpenDraft({ rating: null, review: "", mode: "archived", syncedFromRemote: false }),
    true,
  );
  // Watching draft (even if previously synced to watching.jsonl)
  assert.equal(
    isInitialOpenDraft(
      { rating: 8, review: "追到第4集", mode: "watching", remoteSource: "watching", syncedFromRemote: true },
      { rating: 8, review: "追到第4集", mode: "watching", remoteSource: "watching", syncedFromRemote: true },
    ),
    true,
  );
  assert.equal(
    isInitialOpenDraft(
      { rating: null, review: "", mode: "watching" },
      { rating: null, review: "", mode: "watching", syncedFromRemote: true },
    ),
    true,
  );
  // Archived draft is never shown on initial open
  assert.equal(
    isInitialOpenDraft({ rating: 9, review: "已归档", remoteSource: "archived" }),
    false,
  );
  assert.equal(
    isInitialOpenDraft(
      { rating: 9, review: "已归档" },
      { rating: 9, review: "已归档", remoteSource: "archived", syncedFromRemote: true },
    ),
    false,
  );
  // Synced non-watching draft is skipped
  assert.equal(
    isInitialOpenDraft(
      { rating: 8, review: "已同步", mode: "archived", syncedFromRemote: true },
      { rating: 8, review: "已同步", mode: "archived", syncedFromRemote: true },
    ),
    false,
  );
});

test("filterWatchingShelfRecords and buildWatchingShelfPageModel filter, slice, clamp, and window pages", () => {
  const records = Array.from({ length: 12 }, (_, index) => ({
    id: `anime-${index + 1}`,
    watchedEpisode: index % 3 === 0 ? 0 : index + 1,
  }));
  assert.equal(filterWatchingShelfRecords(records, WATCHING_SHELF_FILTERS.ALL).length, 12);
  assert.equal(filterWatchingShelfRecords(records, WATCHING_SHELF_FILTERS.PLAN).length, 4);
  assert.equal(filterWatchingShelfRecords(records, WATCHING_SHELF_FILTERS.WATCHING).length, 8);

  const first = buildWatchingShelfPageModel(records, { page: 0, pageSize: 5 });
  assert.equal(first.totalPages, 3);
  assert.equal(first.start, 1);
  assert.equal(first.end, 5);
  assert.equal(first.items.length, 5);
  assert.equal(first.hasPrev, false);
  assert.equal(first.hasNext, true);
  assert.deepEqual(first.pageTokens, [0, 1, 2]);

  const clamped = buildWatchingShelfPageModel(records, { page: 99, pageSize: 5 });
  assert.equal(clamped.currentPage, 2);
  assert.equal(clamped.start, 11);
  assert.equal(clamped.end, 12);
  assert.equal(clamped.items.length, 2);
  assert.equal(clamped.hasPrev, true);
  assert.equal(clamped.hasNext, false);

  const single = buildWatchingShelfPageModel(records.slice(0, 5), { page: 0, pageSize: 5 });
  assert.equal(single.showPagination, false);
  assert.deepEqual(single.pageTokens, []);

  const many = Array.from({ length: 45 }, (_, index) => ({ id: `m-${index + 1}` }));
  assert.deepEqual(
    buildWatchingShelfPageModel(many, { page: 0, pageSize: 5 }).pageTokens,
    [0, 1, 2, 3, "ellipsis", 8],
  );
  assert.deepEqual(
    buildWatchingShelfPageModel(many, { page: 4, pageSize: 5 }).pageTokens,
    [0, "ellipsis", 3, 4, 5, "ellipsis", 8],
  );
  assert.deepEqual(
    buildWatchingShelfPageModel(many, { page: 8, pageSize: 5 }).pageTokens,
    [0, "ellipsis", 5, 6, 7, 8],
  );
});
