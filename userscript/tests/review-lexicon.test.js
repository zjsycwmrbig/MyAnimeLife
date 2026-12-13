import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_REVIEW_DIMENSIONS,
  containsJapaneseKana,
  extractCharacterAndActorEntries,
  extractInfoboxSimplifiedName,
  extractStaffEntries,
  filterSubjectTags,
  formatLexiconEntryTooltip,
  insertLexiconTerm,
  matchesLexiconFilter,
  parseBilibiliCreditsText,
  resolveReviewLexicon,
} from "../../scripts/review-lexicon-data.mjs";
import {
  buildReviewLexiconCacheKey,
  createReviewLexiconResolver,
} from "../src/core/review-lexicon-cache.js";

test("parseBilibiliCreditsText parses character/staff lines with mixed colons and separators", () => {
  const rows = parseBilibiliCreditsText(`
    芙莉莲：种崎敦美
    菲伦: 市之濑加那
    监督：斋藤圭一郎
    剧本：铃木智寻、山田太郎 / 佐藤花子
    无效行
  `);
  assert.deepEqual(rows, [
    { label: "芙莉莲", value: "种崎敦美", values: ["种崎敦美"] },
    { label: "菲伦", value: "市之濑加那", values: ["市之濑加那"] },
    { label: "监督", value: "斋藤圭一郎", values: ["斋藤圭一郎"] },
    {
      label: "剧本",
      value: "铃木智寻、山田太郎 / 佐藤花子",
      values: ["铃木智寻", "山田太郎", "佐藤花子"],
    },
  ]);
});

test("extractInfoboxSimplifiedName prefers 简体中文名 over 中文名", () => {
  assert.equal(
    extractInfoboxSimplifiedName([
      { key: "中文名", value: "葬送的芙莉蓮" },
      { key: "简体中文名", value: "葬送的芙莉莲" },
    ]),
    "葬送的芙莉莲",
  );
  assert.equal(
    extractInfoboxSimplifiedName([
      { key: "中文名", value: [{ v: "芙莉莲" }] },
    ]),
    "芙莉莲",
  );
});

test("extractStaffEntries keeps curated roles, prioritizes core roles, and merges duplicates", () => {
  const staff = extractStaffEntries([
    { id: 9, name: "无关人员", relation: "制作协力" },
    { id: 2, name: "斎藤圭一郎", relation: "分镜" },
    { id: 3, name: "MADHOUSE", relation: "动画制作" },
    { id: 1, name: "山田鐘人", relation: "原作" },
    { id: 2, name: "斎藤圭一郎", relation: "监督" },
    { id: 4, name: "Evan Call", relation: "音乐" },
  ]);
  assert.deepEqual(staff, [
    { text: "山田鐘人", original: "", roles: ["原作"] },
    { text: "斎藤圭一郎", original: "", roles: ["监督", "分镜"] },
    { text: "Evan Call", original: "", roles: ["音乐"] },
    { text: "MADHOUSE", original: "", roles: ["动画制作"] },
  ]);
});

test("extractStaffEntries falls back to parsed Bilibili staff text when Bangumi persons are empty", () => {
  const staff = extractStaffEntries(
    [],
    "原作：山田钟人\n导演：斋藤圭一郎\n出品人：某某\n动画制作：MADHOUSE",
  );
  assert.deepEqual(staff, [
    { text: "山田钟人", original: "", roles: ["原作"] },
    { text: "斋藤圭一郎", original: "", roles: ["导演"] },
    { text: "MADHOUSE", original: "", roles: ["动画制作"] },
  ]);
});

test("extractCharacterAndActorEntries sorts by relation, deduplicates actors, and matches unique Bilibili CV safely", () => {
  const { characters, actors, internalRecords } =
    extractCharacterAndActorEntries(
      [
        {
          id: 30,
          name: "ゲスト",
          relation: "客串",
          actors: [{ id: 300, name: "客串声优" }],
        },
        {
          id: 10,
          name: "フリーレン",
          relation: "主角",
          actors: [{ id: 100, name: "种崎敦美" }],
        },
        {
          id: 20,
          name: "フェルン",
          relation: "配角",
          actors: [{ id: 200, name: "市ノ瀬加那" }],
        },
        {
          id: 21,
          name: "別キャラA",
          relation: "配角",
          actors: [{ id: 200, name: "市ノ瀬加那" }],
        },
      ],
      "芙莉莲：种崎敦美\n菲伦：市ノ瀬加那",
    );

  assert.equal(characters[0].text, "芙莉莲");
  assert.equal(characters[0].original, "フリーレン");
  assert.equal(characters[0].role, "主角");
  // Dual-role CV should not cause ambiguous automatic renaming
  assert.equal(characters[1].text, "フェルン");
  assert.equal(internalRecords[1].needsChineseLookup, true);
  // Guest character is skipped for Chinese detail lookup
  assert.equal(internalRecords[3].needsChineseLookup, false);
  assert.deepEqual(
    actors.map((entry) => entry.text),
    ["种崎敦美", "市ノ瀬加那", "客串声优"],
  );
  assert.deepEqual(actors[1].characters, ["フェルン", "別キャラA"]);
});

test("filterSubjectTags drops years, formats, regions, titles, and staff duplicates", () => {
  const tags = filterSubjectTags(
    {
      tags: [
        { name: "2023年10月", count: 5000 },
        { name: "2023", count: 4000 },
        { name: "TV", count: 3500 },
        { name: "日本", count: 3000 },
        { name: "奇幻", count: 2900 },
        { name: "MADHOUSE", count: 2600 },
        { name: "葬送的芙莉莲", count: 2500 },
        { name: "治愈", count: 2200 },
        { name: "10月新番", count: 1800 },
        { name: "12345", count: 900 },
      ],
      meta_tags: ["TV", "冒险", "奇幻"],
    },
    {
      excludeTitles: ["葬送的芙莉莲"],
      excludeNames: ["MADHOUSE"],
    },
  );
  assert.deepEqual(tags, [
    { text: "奇幻", count: 2900 },
    { text: "治愈", count: 2200 },
    { text: "冒险", count: 0 },
  ]);
});

test("resolveReviewLexicon fetches Bangumi endpoints and enriches at most 8 primary characters at bounded concurrency", async () => {
  const requestedDetailIds = [];
  let inFlightDetails = 0;
  let maxInFlightDetails = 0;

  const charactersPayload = Array.from({ length: 12 }, (_, index) => ({
    id: index + 1,
    name: `キャラ${index + 1}`,
    relation: index < 4 ? "主角" : "配角",
    actors: [{ id: 1000 + index, name: `声優${index + 1}` }],
  }));

  const requestJson = async (url) => {
    if (url.endsWith("/subjects/400602")) {
      return {
        name: "葬送のフリーレン",
        name_cn: "葬送的芙莉莲",
        summary: "勇者一行打倒魔王之后的故事。\r\n\r\n\r\n新的旅途开始了。",
        tags: [
          { name: "2023年10月", count: 1000 },
          { name: "奇幻", count: 900 },
        ],
      };
    }
    if (url.endsWith("/subjects/400602/characters")) {
      return charactersPayload;
    }
    if (url.endsWith("/subjects/400602/persons")) {
      return [{ id: 50, name: "MADHOUSE", relation: "动画制作" }];
    }
    const detailMatch = url.match(/\/characters\/(\d+)$/u);
    if (detailMatch) {
      const id = Number(detailMatch[1]);
      requestedDetailIds.push(id);
      inFlightDetails += 1;
      maxInFlightDetails = Math.max(maxInFlightDetails, inFlightDetails);
      await new Promise((resolve) => setTimeout(resolve, 10));
      inFlightDetails -= 1;
      if (id === 2) {
        throw new Error("transient character error");
      }
      return {
        id,
        infobox: [{ key: "简体中文名", value: `中文角色${id}` }],
      };
    }
    throw new Error(`unexpected url: ${url}`);
  };

  const result = await resolveReviewLexicon(
    { id: "bgm-400602", sites: { bangumi: "400602" } },
    { requestJson },
  );

  assert.equal(result.conclusive, true);
  assert.equal(result.partial, false);
  assert.equal(requestedDetailIds.length, 8);
  assert.ok(maxInFlightDetails <= 3);
  assert.equal(result.info.characters[0].text, "中文角色1");
  assert.equal(result.info.characters[0].original, "キャラ1");
  assert.deepEqual(result.info.actors[0].characters, ["中文角色1"]);
  // Failed lookup gracefully keeps original name
  assert.equal(result.info.characters[1].text, "キャラ2");
  // 9th character was not queried
  assert.equal(result.info.characters[8].text, "キャラ9");
  assert.equal(
    result.info.summary,
    "勇者一行打倒魔王之后的故事。\n\n新的旅途开始了。",
  );
  assert.deepEqual(result.info.tags, [{ text: "奇幻", count: 900 }]);
});

test("resolveReviewLexicon marks partial failure cleanly and falls back to Bilibili text without Bangumi ID", async () => {
  const partialResult = await resolveReviewLexicon(
    { sites: { bangumi: "42" } },
    {
      requestJson: async (url) => {
        if (url.endsWith("/subjects/42")) {
          return { summary: "简介文本", tags: [] };
        }
        const err = new Error("gateway timeout");
        err.status = 504;
        throw err;
      },
    },
  );
  assert.equal(partialResult.conclusive, false);
  assert.equal(partialResult.partial, true);
  assert.equal(partialResult.info.summary, "简介文本");

  const biliOnly = await resolveReviewLexicon(
    { title: "无映射番剧" },
    {
      fallbackSummary: "B站简介",
      bilibiliActorsText: "主角甲：声优乙",
      bilibiliStaffText: "导演：监督丙",
    },
  );
  assert.equal(biliOnly.info.source, "bilibili");
  assert.equal(biliOnly.info.summary, "B站简介");
  assert.equal(biliOnly.info.characters[0].text, "主角甲");
  assert.equal(biliOnly.info.staff[0].text, "监督丙");
});

test("insertLexiconTerm inserts at cursor, replaces selection, and clamps bounds", () => {
  assert.deepEqual(insertLexiconTerm("很喜欢！", "芙莉莲", { start: 3, end: 3 }), {
    value: "很喜欢芙莉莲！",
    cursor: 6,
  });
  assert.deepEqual(insertLexiconTerm("喜欢旧名字的演出", "菲伦", { start: 2, end: 5 }), {
    value: "喜欢菲伦的演出",
    cursor: 4,
  });
  assert.deepEqual(insertLexiconTerm("结尾追加", "节奏", { start: 99, end: 99 }), {
    value: "结尾追加节奏",
    cursor: 6,
  });
  assert.deepEqual(insertLexiconTerm("默认", "作画"), {
    value: "默认作画",
    cursor: 4,
  });
});

test("helpers expose expected defaults, kana check, filter matching, and tooltip formatting", () => {
  assert.ok(DEFAULT_REVIEW_DIMENSIONS.includes("世界观"));
  assert.equal(containsJapaneseKana("フリーレン"), true);
  assert.equal(containsJapaneseKana("芙莉莲"), false);
  const entry = {
    text: "芙莉莲",
    original: "フリーレン",
    role: "主角",
    actor: "种崎敦美",
  };
  assert.equal(matchesLexiconFilter(entry, "フリー"), true);
  assert.equal(matchesLexiconFilter(entry, "种崎"), true);
  assert.equal(matchesLexiconFilter(entry, "菲伦"), false);
  const tooltip = formatLexiconEntryTooltip(entry, "characters");
  assert.match(tooltip, /フリーレン/u);
  assert.match(tooltip, /主角/u);
  assert.match(tooltip, /种崎敦美/u);
});

test("createReviewLexiconResolver caches 30 days persistently, deduplicates in-flight, keeps partial/errors short in memory, and supports force", async () => {
  const storage = new Map();
  let currentTime = 1_000_000;
  let calls = 0;

  let mode = "ok";
  const resolver = createReviewLexiconResolver({
    storageGet: (key, fallback) => (storage.has(key) ? storage.get(key) : fallback),
    storageSet: (key, value) => storage.set(key, value),
    now: () => currentTime,
    fetcher: async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 10));
      if (mode === "partial") {
        return {
          info: { summary: "部分简介", characters: [], actors: [], staff: [], tags: [] },
          conclusive: false,
          partial: true,
        };
      }
      if (mode === "fail") {
        throw new Error("network down");
      }
      return {
        info: { summary: `第${calls}次简介`, characters: [], actors: [], staff: [], tags: [] },
        conclusive: true,
        partial: false,
      };
    },
  });

  const item = { sites: { bangumi: "12345" } };
  assert.equal(buildReviewLexiconCacheKey(item), "bgm:12345");

  // Concurrent calls deduplicate into one request
  const [first, second] = await Promise.all([resolver(item), resolver(item)]);
  assert.equal(calls, 1);
  assert.equal(first.info.summary, "第1次简介");
  assert.equal(second.info.summary, "第1次简介");
  assert.equal(storage.size, 1);

  // Within 30 days hits persistent cache
  currentTime += 10 * 24 * 60 * 60 * 1000;
  const cached = await resolver(item);
  assert.equal(calls, 1);
  assert.equal(cached.fromCache, true);
  assert.equal(cached.info.summary, "第1次简介");

  // Force refresh bypasses cache
  const refreshed = await resolver(item, { force: true });
  assert.equal(calls, 2);
  assert.equal(refreshed.fromCache, false);
  assert.equal(refreshed.info.summary, "第2次简介");

  // Partial results stay in memory for 10 min without overwriting persistent storage
  const partialItem = { sites: { bangumi: "999" } };
  mode = "partial";
  const partialRes = await resolver(partialItem);
  assert.equal(calls, 3);
  assert.equal(partialRes.partial, true);
  assert.equal(partialRes.info.summary, "部分简介");

  const partialCached = await resolver(partialItem);
  assert.equal(calls, 3);
  assert.equal(partialCached.fromCache, true);

  currentTime += 11 * 60 * 1000;
  mode = "ok";
  const recovered = await resolver(partialItem);
  assert.equal(calls, 4);
  assert.equal(recovered.partial, false);

  // After failure, short memory TTL prevents immediate hammer unless forced
  const failItem = { sites: { bangumi: "888" } };
  mode = "fail";
  const failed = await resolver(failItem);
  assert.equal(calls, 5);
  assert.equal(failed.failed, true);
  const failedMemo = await resolver(failItem);
  assert.equal(calls, 5);
  assert.equal(failedMemo.info, null);
  mode = "ok";
  const forcedAfterFail = await resolver(failItem, { force: true });
  assert.equal(calls, 6);
  assert.equal(forcedAfterFail.info.summary, "第6次简介");
});
