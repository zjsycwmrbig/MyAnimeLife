import test from "node:test";
import assert from "node:assert/strict";
import {
  MAX_WATCHED_EPISODE,
  WATCH_MODES,
  formatWatchedEpisode,
  hasNumericRating,
  inferWatchMode,
  isActiveRecord,
  normalizeWatchMode,
  parseWatchedEpisodeInput,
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
  assert.equal(formatWatchedEpisode(0), "尚未开看");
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
