import test from "node:test";
import assert from "node:assert/strict";
import {
  appendCatalogRecords,
  applyLibraryChanges,
  buildLibraryData,
  applyWatchingChanges,
  archiveWatchingRecord,
  removeLibraryRecords,
  removeWatchingRecords,
  updateLibraryRecord,
  updateWatchingRecord,
} from "../scripts/admin-data.mjs";

const baseRecord = {
  $schema: "../../schemas/anime.schema.json",
  schemaVersion: 1,
  id: "manual-shared-test",
  title: "共享模块测试",
  rating: null,
  review: "",
  coverUrl: null,
  note: "",
  externalIds: {},
  match: {
    status: "manual",
    method: "manual",
    source: "manual",
    confidence: 1,
    matchedTitle: "共享模块测试",
    matchedAt: "2026-10-25T12:00:00Z",
  },
  createdAt: "2026-10-25T12:00:00Z",
  updatedAt: "2026-10-25T12:00:00Z",
};

const catalogItem = {
  id: "bangumi:400602",
  title: "葬送のフリーレン",
  displayTitle: "葬送的芙莉莲",
  names: ["葬送のフリーレン", "葬送的芙莉莲"],
  type: "tv",
  begin: "2023-09-29T15:00:00.000Z",
  year: 2023,
  sites: {
    bangumi: "400602",
    bilibiliMedia: "292073015",
  },
  season: {
    key: "bangumi:400602",
    number: 1,
    label: "第1季",
    year: 2023,
  },
  coverUrl: null,
};

test("shared record updates rebuild the lightweight index", () => {
  const result = updateLibraryRecord(
    [baseRecord],
    baseRecord.id,
    {
      title: "  修改后的标题  ",
      rating: "9.26",
      review: "新的评价",
      note: "新的备注",
    },
    "2026-10-25T12:00:00.000Z",
  );

  assert.equal(result.record.title, "修改后的标题");
  assert.equal(result.record.rating, 9.3);
  assert.equal(result.record.updatedAt, "2026-10-25T12:00:00.001Z");
  assert.equal(result.index[0].reviewExcerpt, "新的评价");
  assert.match(result.dataText, /\n$/u);
  assert.match(result.indexText, /\n$/u);
});

test("shared batch append skips duplicate catalog and external identities", () => {
  const existing = {
    ...baseRecord,
    id: "existing-library-record",
    title: "已有作品",
    externalIds: { mal: "99" },
  };
  const result = appendCatalogRecords(
    [existing],
    [
      {
        item: catalogItem,
        rating: 9.1,
        review: "第一条",
        coverUrl: "https://images.example.test/frieren.jpg",
      },
      { item: catalogItem, rating: 8.8 },
      {
        item: {
          ...catalogItem,
          id: "bangumi:alternate",
          sites: { mal: "99" },
        },
      },
    ],
    "2026-10-25T13:00:00.000Z",
  );

  assert.equal(result.addedRecords.length, 1);
  assert.equal(result.addedRecords[0].id, "bgm-400602");
  assert.equal(result.addedRecords[0].title, "葬送的芙莉莲");
  assert.equal(
    result.addedRecords[0].coverUrl,
    "https://images.example.test/frieren.jpg",
  );
  assert.deepEqual(
    result.skipped.map((entry) => entry.reason),
    ["batch-duplicate", "existing-external-id"],
  );
});

test("shared batch changes apply edits before additions and rebuild one index", () => {
  const result = applyLibraryChanges(
    [baseRecord],
    {
      edits: [
        {
          id: baseRecord.id,
          changes: { rating: 9.4, review: "批量修改后的评价" },
        },
      ],
      additions: [{ item: catalogItem, rating: 8.7, review: "批量新增" }],
    },
    "2026-10-25T14:00:00.000Z",
  );

  assert.equal(result.updatedRecords.length, 1);
  assert.equal(result.addedRecords.length, 1);
  assert.equal(result.records.length, 2);
  assert.equal(result.index.length, 2);
  assert.equal(
    result.index.find((entry) => entry.id === baseRecord.id)?.rating,
    9.4,
  );
  assert.equal(
    result.index.find((entry) => entry.id === "bgm-400602")?.reviewExcerpt,
    "批量新增",
  );
});

test("shared removal keeps unrelated records and validates empty operations", () => {
  const second = {
    ...baseRecord,
    id: "manual-second-record",
    title: "保留作品",
  };
  const result = removeLibraryRecords([baseRecord, second], [baseRecord.id]);

  assert.deepEqual(
    result.records.map((record) => record.id),
    [second.id],
  );
  assert.equal(result.index.length, 1);
  assert.throws(() => removeLibraryRecords([], []), /没有选择/u);
  assert.deepEqual(buildLibraryData([]).records, []);
});

test("updates, batch-updates, removes, and archives watching records cleanly", () => {
  const watching = {
    ...baseRecord,
    $schema: "../../schemas/watching.schema.json",
    id: "bgm-99001",
    title: "新番测试",
    rating: null,
    watchedEpisode: 0,
    season: null,
    externalIds: { bangumi: "99001" },
  };
  const updated = updateWatchingRecord(
    [watching],
    watching.id,
    { watchedEpisode: 8, rating: 8.5, review: "节奏稳健" },
    "2026-12-10T10:00:00.000Z",
  );
  assert.equal(updated.record.watchedEpisode, 8);
  assert.equal(updated.record.rating, 8.5);
  assert.throws(
    () => updateWatchingRecord([watching], watching.id, { watchedEpisode: -1 }),
    /整数/u,
  );

  const batched = applyWatchingChanges(
    updated.records,
    [{ id: watching.id, changes: { watchedEpisode: 12 } }],
    "2026-12-11T10:00:00.000Z",
  );
  assert.equal(batched.updatedRecords.length, 1);
  assert.equal(batched.records[0].watchedEpisode, 12);

  const archived = archiveWatchingRecord(
    [baseRecord],
    batched.records,
    watching.id,
    { rating: 9, review: "完结撒花" },
    "2026-12-12T10:00:00.000Z",
  );
  assert.equal(archived.watching.records.length, 0);
  assert.equal(archived.records.length, 2);
  assert.equal("watchedEpisode" in archived.record, false);
  assert.equal("season" in archived.record, false);
  assert.equal(archived.record.$schema, "../../schemas/anime.schema.json");
  assert.equal(archived.record.rating, 9);

  assert.throws(
    () => archiveWatchingRecord(archived.records, batched.records, watching.id, {}),
    (error) => error.status === 409,
  );

  const removed = removeWatchingRecords(batched.records, [watching.id]);
  assert.equal(removed.records.length, 0);
});
