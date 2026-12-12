import test from "node:test";
import assert from "node:assert/strict";
import { createPersonalRecordStore } from "../src/core/personal-records.js";

test("preserves a remote timestamp when caching a GitHub record locally", () => {
  const memory = new Map();
  globalThis.GM_getValue = (key, fallback) =>
    memory.has(key) ? memory.get(key) : fallback;
  globalThis.GM_setValue = (key, value) => memory.set(key, value);

  const store = createPersonalRecordStore();
  const saved = store.save(
    "bangumi:525565",
    {
      rating: 8,
      review: "远端评价",
      updatedAt: "2026-10-25T08:00:00.000Z",
    },
    { preserveUpdatedAt: true },
  );

  assert.equal(saved.updatedAt, "2026-10-25T08:00:00.000Z");
  assert.deepEqual(store.get("bangumi:525565"), saved);

  const edited = store.save("bangumi:525565", {
    rating: 9,
    review: "本地编辑",
  });
  assert.notEqual(edited.updatedAt, "2026-10-25T08:00:00.000Z");
  assert.equal(store.remove("bangumi:525565"), true);
  assert.equal(store.get("bangumi:525565").rating, null);
});

test("stores optional watching mode fields and stays compatible with legacy payloads", () => {
  const memory = new Map();
  memory.set(
    "bangumi-scout.personal-records.v1",
    JSON.stringify({
      "bangumi:legacy": {
        rating: 7,
        review: "旧格式",
        updatedAt: "2026-09-01T00:00:00.000Z",
      },
    }),
  );
  globalThis.GM_getValue = (key, fallback) =>
    memory.has(key) ? memory.get(key) : fallback;
  globalThis.GM_setValue = (key, value) => memory.set(key, value);

  const store = createPersonalRecordStore();
  const legacy = store.get("bangumi:legacy");
  assert.equal(legacy.rating, 7);
  assert.equal(legacy.mode, null);
  assert.equal(legacy.watchedEpisode, null);
  assert.equal(legacy.remoteSource, null);

  const watching = store.save("bangumi:new", {
    rating: 0,
    review: "刚开看",
    mode: "watching",
    modeSource: "manual",
    watchedEpisode: 4,
    remoteSource: "watching",
  });
  assert.equal(watching.rating, 0);
  assert.equal(watching.mode, "watching");
  assert.equal(watching.modeSource, "manual");
  assert.equal(watching.watchedEpisode, 4);
  assert.equal(watching.remoteSource, "watching");

  const emptyRating = store.save("bangumi:empty", {
    rating: null,
    watchedEpisode: -5,
    mode: "invalid",
  });
  assert.equal(emptyRating.rating, null);
  assert.equal(emptyRating.watchedEpisode, null);
  assert.equal(emptyRating.mode, null);
});

test("tracks syncedFromRemote flag for clearing stale remotely deleted caches", () => {
  const memory = new Map();
  globalThis.GM_getValue = (key, fallback) =>
    memory.has(key) ? memory.get(key) : fallback;
  globalThis.GM_setValue = (key, value) => memory.set(key, value);

  const store = createPersonalRecordStore();
  assert.equal(store.get("bangumi:missing").syncedFromRemote, false);

  const mirrored = store.save(
    "bangumi:1",
    {
      rating: 9,
      review: "已归档评价",
      mode: "archived",
      modeSource: "remote",
      remoteSource: "archived",
      syncedFromRemote: true,
      updatedAt: "2026-10-25T08:00:00.000Z",
    },
    { preserveUpdatedAt: true },
  );
  assert.equal(mirrored.syncedFromRemote, true);
  assert.equal(store.get("bangumi:1").syncedFromRemote, true);

  const localDraft = store.save("bangumi:1", {
    rating: 10,
    review: "本地新修改",
    mode: "archived",
    modeSource: "remote",
    remoteSource: "archived",
    syncedFromRemote: false,
  });
  assert.equal(localDraft.syncedFromRemote, false);
});
