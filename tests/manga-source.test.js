import assert from "node:assert/strict";
import test from "node:test";
import {
  buildMangaPrompt,
  classifyBangumiSourceHint,
  extractBangumiMangaCandidateIds,
  formatMangaCardLabel,
  formatMangaSourceSummary,
  hasDisplayableMangaInfo,
  isBangumiMangaAdaptation,
  matchMangaUpdatesCandidate,
  resolveMangaSourceInfo,
  resolveMangaSourceResult,
} from "../scripts/manga-source-data.mjs";

test("merges finished AniList manga with Bangumi Chinese title and suppresses redundant latest chapter", async () => {
  const requests = [];
  const info = await resolveMangaSourceInfo(
    {
      title: "钢之炼金术师 FULLMETAL ALCHEMIST",
      sites: { bangumi: "1428", aniList: "5114" },
    },
    {
      async requestJson(url, options = {}) {
        requests.push({ url, method: options.method ?? "GET" });
        if (url === "https://graphql.anilist.co") {
          return {
            data: {
              Media: {
                id: 5114,
                idMal: 5114,
                source: "MANGA",
                title: {
                  native: "鋼の錬金術師 FULLMETAL ALCHEMIST",
                  romaji: "Hagane no Renkinjutsushi: FULLMETAL ALCHEMIST",
                  english: "Fullmetal Alchemist: Brotherhood",
                },
                relations: {
                  edges: [
                    {
                      relationType: "SOURCE",
                      node: {
                        id: 30025,
                        type: "MANGA",
                        format: "MANGA",
                        status: "FINISHED",
                        chapters: 116,
                        volumes: 27,
                        title: {
                          native: "鋼の錬金術師",
                          romaji: "Hagane no Renkinjutsushi",
                          english: "Fullmetal Alchemist",
                        },
                        siteUrl: "https://anilist.co/manga/30025",
                        externalLinks: [
                          {
                            site: "MangaUpdates",
                            url: "https://www.mangaupdates.com/series.html?id=412",
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            },
          };
        }
        if (url === "https://api.bgm.tv/v0/subjects/1428/subjects") {
          return [
            { id: 4923, type: 1, relation: "书籍", name: "鋼の錬金術師", name_cn: "钢之炼金术师" },
          ];
        }
        if (url === "https://api.bgm.tv/v0/subjects/4923") {
          return {
            id: 4923,
            platform: "漫画",
            name: "鋼の錬金術師",
            name_cn: "钢之炼金术师",
            eps: 108,
            volumes: 27,
            infobox: [
              { key: "开始", value: "2001-07-12" },
              { key: "结束", value: "2010-06-12" },
            ],
          };
        }
        if (url === "https://api.mangaupdates.com/v1/series/412") {
          return {
            series_id: 412,
            title: "Fullmetal Alchemist",
            type: "Manga",
            latest_chapter: 116,
            completed: true,
            anime: {
              start: "Vol 1, Chap 1",
              end: "Vol 27, Chap 108",
            },
            url: "https://www.mangaupdates.com/series/abc1234/fullmetal-alchemist",
          };
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    },
  );

  assert.equal(info.title, "钢之炼金术师");
  assert.equal(info.originalTitle, "鋼の錬金術師");
  assert.equal(info.status, "FINISHED");
  assert.equal(info.chapters, 116);
  assert.equal(info.latestChapter, null);
  assert.equal(info.volumes, 27);
  assert.equal(info.animeStart, "Vol 1, Chap 1");
  assert.equal(info.animeEnd, "Vol 27, Chap 108");
  assert.deepEqual(info.sources, ["bangumi", "anilist", "mangaupdates"]);
  assert.equal(info.links.bangumi, "https://bgm.tv/subject/4923");
  assert.equal(info.links.anilist, "https://anilist.co/manga/30025");

  const summary = formatMangaSourceSummary(info);
  assert.equal(summary.summaryText, "已完结 · 全 116 话 · 全 27 卷");
  assert.equal(summary.adaptationText, "Vol 1, Chap 1 → Vol 27, Chap 108");
  assert.equal(
    requests.some((entry) => entry.url === "https://api.bgm.tv/v0/subjects/1428"),
    false,
  );
});

test("falls back to Bangumi tags, skips piano scores/novels, counts tankobon volumes, and enriches from MangaUpdates", async () => {
  const info = await resolveMangaSourceInfo(
    {
      title: "葬送的芙莉莲",
      externalIds: { bangumi: "400602", anilist: "154587" },
    },
    {
      async requestJson(url) {
        if (url === "https://graphql.anilist.co") {
          throw new Error("AniList unavailable");
        }
        if (url === "https://api.bgm.tv/v0/subjects/400602") {
          return {
            id: 400602,
            name: "葬送のフリーレン",
            name_cn: "葬送的芙莉莲",
            tags: [
              { name: "奇幻", count: 9000 },
              { name: "漫画改", count: 8200 },
            ],
          };
        }
        if (url === "https://api.bgm.tv/v0/subjects/400602/subjects") {
          return [
            {
              id: 660333,
              type: 1,
              relation: "书籍",
              name: "葬送のフリーレン／ミュージック・コレクション",
              name_cn: "",
            },
            {
              id: 535646,
              type: 1,
              relation: "书籍",
              name: "小説 アニメ 葬送のフリーレン",
              name_cn: "",
            },
            {
              id: 200001,
              type: 1,
              relation: "书籍",
              name: "葬送のフリーレン 特別冊子",
              name_cn: "",
            },
            {
              id: 305429,
              type: 1,
              relation: "书籍",
              name: "葬送のフリーレン",
              name_cn: "葬送的芙莉莲",
            },
          ];
        }
        if (url === "https://api.bgm.tv/v0/subjects/200001") {
          return { id: 200001, platform: "其他", name: "葬送のフリーレン 特別冊子" };
        }
        if (url === "https://api.bgm.tv/v0/subjects/305429") {
          return {
            id: 305429,
            platform: "漫画",
            name: "葬送のフリーレン",
            name_cn: "葬送的芙莉莲",
            eps: 0,
            total_episodes: 0,
            volumes: 0,
            infobox: [{ key: "开始", value: "2020-04-28 (2020年22/23号)" }],
          };
        }
        if (url === "https://api.bgm.tv/v0/subjects/305429/subjects") {
          return [
            ...Array.from({ length: 15 }, (_, idx) => ({
              id: 700000 + idx,
              relation: "单行本",
            })),
            { id: 799999, relation: "画集" },
          ];
        }
        if (url === "https://api.mangaupdates.com/v1/series/search") {
          return {
            results: [
              {
                hit_title: "葬送のフリーレン",
                record: {
                  series_id: 998877,
                  title: "Sousou no Frieren",
                  type: "Manga",
                },
              },
            ],
          };
        }
        if (url === "https://api.mangaupdates.com/v1/series/998877") {
          return {
            series_id: 998877,
            title: "Sousou no Frieren",
            type: "Manga",
            latest_chapter: 147,
            completed: false,
            associated: [{ title: "葬送のフリーレン" }],
            anime: {
              start: "Vol 1, Chap 1 &amp; Prologue",
              end: "Vol 7, Chap 60",
            },
            url: "https://www.mangaupdates.com/series/xyz789/sousou-no-frieren",
          };
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    },
  );

  assert.equal(info.title, "葬送的芙莉莲");
  assert.equal(info.status, "RELEASING");
  assert.equal(info.chapters, null);
  assert.equal(info.latestChapter, 147);
  assert.equal(info.volumes, 15);
  assert.equal(info.animeStart, "Vol 1, Chap 1 & Prologue");
  assert.equal(info.animeEnd, "Vol 7, Chap 60");
  assert.equal(
    formatMangaSourceSummary(info).summaryText,
    "连载中 · 更至第 147 话 · 已出 15 卷",
  );
});

test("returns null immediately when AniList reports non-manga source even with Bangumi tie-in manga", async () => {
  let bangumiCalled = false;
  const result = await resolveMangaSourceResult(
    { sites: { bangumi: "364450", aniList: "143270" } },
    {
      async requestJson(url) {
        if (url === "https://graphql.anilist.co") {
          return {
            data: {
              Media: {
                id: 143270,
                source: "ORIGINAL",
                title: { native: "リコリス・リコイル" },
                relations: { edges: [] },
              },
            },
          };
        }
        bangumiCalled = true;
        throw new Error("Should not hit Bangumi");
      },
    },
  );

  assert.equal(result.info, null);
  assert.equal(result.conclusive, true);
  assert.equal(bangumiCalled, false);
});

test("rejects original and light-novel adaptations in Bangumi fallback check", () => {
  assert.equal(
    isBangumiMangaAdaptation({
      tags: [
        { name: "原创", count: 5200 },
        { name: "漫画改", count: 12 },
      ],
    }),
    false,
  );
  assert.equal(
    isBangumiMangaAdaptation({
      tags: [
        { name: "轻小说改", count: 4800 },
        { name: "奇幻", count: 3100 },
      ],
    }),
    false,
  );
  assert.equal(
    isBangumiMangaAdaptation({
      tags: [{ name: "漫画改", count: 3600 }],
    }),
    true,
  );
});

test("filters non-manga books and ranks exact match / 原作 first", () => {
  const ids = extractBangumiMangaCandidateIds(
    [
      { id: 546121, type: 1, relation: "书籍", name: "バンド・スコア ぼっち・ざ・ろっく！" },
      { id: 546116, type: 1, relation: "书籍", name: "Piano Score ぼっち・ざ・ろっく！" },
      { id: 241099, type: 1, relation: "书籍", name: "ぼっち・ざ・ろっく！外伝 廣井きくりの深酒日記" },
      { id: 241088, type: 1, relation: "书籍", name: "ぼっち・ざ・ろっく！" },
    ],
    { animeId: 328609, animeTitles: ["ぼっち・ざ・ろっく！"] },
  );
  assert.deepEqual(ids, [241088, 241099]);
});

test("rejects loose MangaUpdates title mismatches and novel records", () => {
  assert.equal(
    matchMangaUpdatesCandidate(
      [
        {
          record: {
            series_id: 111,
            title: "Sousou no Frieren (Novel)",
            type: "Novel",
          },
        },
        {
          record: {
            series_id: 222,
            title: "Completely Different Manga",
            type: "Manga",
          },
        },
      ],
      ["Sousou no Frieren", "葬送のフリーレン"],
    ),
    null,
  );
});

test("marks total network outage as inconclusive and hides manga with zero progress fields", async () => {
  const outage = await resolveMangaSourceResult(
    { sites: { bangumi: "400602", aniList: "154587" } },
    {
      async requestJson() {
        throw new Error("Network down");
      },
    },
  );
  assert.equal(outage.info, null);
  assert.equal(outage.conclusive, false);

  assert.equal(
    hasDisplayableMangaInfo({
      title: "某漫画",
      status: "RELEASING",
      chapters: null,
      latestChapter: null,
      volumes: null,
      animeStart: null,
      animeEnd: null,
    }),
    false,
  );

  const unsafeLinks = await resolveMangaSourceInfo(
    { sites: { aniList: "123" } },
    {
      async requestJson(url) {
        if (url === "https://graphql.anilist.co") {
          return {
            data: {
              Media: {
                id: 123,
                source: "MANGA",
                relations: {
                  edges: [
                    {
                      relationType: "SOURCE",
                      node: {
                        id: 456,
                        type: "MANGA",
                        format: "MANGA",
                        status: "FINISHED",
                        chapters: 12,
                        volumes: 2,
                        title: { native: "テスト" },
                        siteUrl: "javascript:alert(1)",
                        externalLinks: [],
                      },
                    },
                  ],
                },
              },
            },
          };
        }
        throw new Error("skip");
      },
    },
  );
  assert.equal(unsafeLinks.links.anilist, "https://anilist.co/manga/456");
});

test("classifies Bangumi source hints and formats compact card badges", () => {
  assert.equal(classifyBangumiSourceHint([{ name: "漫画改", count: 500 }]), "manga");
  assert.equal(
    classifyBangumiSourceHint([
      { name: "原创", count: 800 },
      { name: "漫画改", count: 10 },
    ]),
    "non-manga",
  );
  assert.equal(classifyBangumiSourceHint([{ name: "奇幻", count: 400 }]), "unknown");

  const finished = formatMangaCardLabel({
    title: "钢之炼金术师",
    status: "FINISHED",
    chapters: 108,
    latestChapter: null,
    volumes: 27,
    animeStart: "Vol 1, Chap 1",
    animeEnd: "Vol 27, Chap 108",
    sources: ["bangumi"],
  });
  assert.equal(finished.label, "完结 · 全108话 · 27卷");
  assert.match(finished.tooltip, /原作漫画《钢之炼金术师》/u);
  assert.match(finished.tooltip, /Vol 1, Chap 1 → Vol 27, Chap 108/u);

  const ongoingLatest = formatMangaCardLabel({
    title: "葬送的芙莉莲",
    status: "RELEASING",
    chapters: null,
    latestChapter: 147,
    volumes: 15,
    sources: ["bangumi", "mangaupdates"],
  });
  assert.equal(ongoingLatest.label, "更至147话 · 15卷");

  const ongoingVolumesOnly = formatMangaCardLabel({
    title: "孤独摇滚！",
    status: "RELEASING",
    chapters: null,
    latestChapter: null,
    volumes: 8,
    sources: ["bangumi"],
  });
  assert.equal(ongoingVolumesOnly.label, "连载 · 8卷");
});

test("builds watching, plan-to-watch, completed, and custom LLM manga prompts", () => {
  const sampleManga = {
    title: "葬送的芙莉莲",
    status: "RELEASING",
    latestChapter: 147,
    volumes: 15,
    animeStart: "Vol 1, Chap 1",
    animeEnd: "Vol 7, Chap 60",
  };

  const watchingPrompt = buildMangaPrompt({
    title: "葬送的芙莉莲",
    seasonLabel: "第 1 季",
    isWatching: true,
    watchedEpisode: 12,
    mangaInfo: sampleManga,
  });
  assert.match(watchingPrompt, /我正在追动画《葬送的芙莉莲》（第 1 季），目前已看到第 12 集。/u);
  assert.match(watchingPrompt, /第 12 集结束后/u);
  assert.match(watchingPrompt, /严格避免剧透第 12 集之后/u);
  assert.match(watchingPrompt, /更至第 147 话/u);

  const planPrompt = buildMangaPrompt({
    title: "葬送的芙莉莲",
    isWatching: true,
    watchedEpisode: 0,
    mangaInfo: sampleManga,
  });
  assert.match(planPrompt, /目前待看，第 0 集/u);
  assert.match(planPrompt, /严格避免剧透动画和漫画的具体剧情/u);

  const completedPrompt = buildMangaPrompt(
    {
      title: "钢之炼金术师",
      isWatching: false,
      mangaInfo: {
        title: "钢之炼金术师",
        status: "FINISHED",
        chapters: 108,
        volumes: 27,
      },
    },
    {
      noSpoilers: false,
      includeDifferences: false,
      includeLatestGap: true,
      includeSourceMeta: false,
      extraInstruction: "请用表格回答",
    },
  );
  assert.match(completedPrompt, /我已经看完了动画《钢之炼金术师》。/u);
  assert.doesNotMatch(completedPrompt, /参考信息：/u);
  assert.doesNotMatch(completedPrompt, /跳过值得补看/u);
  assert.doesNotMatch(completedPrompt, /剧透/u);
  assert.match(completedPrompt, /补充要求：请用表格回答/u);

  // Single-pass interpolation ensures literal brace tokens inside title are not re-expanded.
  const customPrompt = buildMangaPrompt(
    {
      title: "测试{progress}",
      isWatching: true,
      watchedEpisode: 5,
      mangaInfo: sampleManga,
    },
    {
      watchingTemplate: "作品：{title}｜进度：{progress}｜第{watchedEpisode}集",
    },
  );
  assert.equal(customPrompt, "作品：测试{progress}｜进度：已看到第 5 集｜第5集");
});
