// ==UserScript==
// @name         Bangumi Scout - 番剧识别助手
// @name:zh-CN   Bangumi Scout - 番剧识别助手
// @namespace    local.anime-index-userscript
// @version      0.8.4
// @description  使用本地番剧索引、正则候选、模糊搜索与 DeepSeek 辅助识别当前番剧
// @author       local
// @match        *://*/*
// @noframes
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_deleteValue
// @grant        GM_registerMenuCommand
// @grant        GM_xmlhttpRequest
// @connect      data.jsdelivr.com
// @connect      cdn.jsdelivr.net
// @connect      unpkg.com
// @connect      raw.githubusercontent.com
// @connect      gist.githubusercontent.com
// @connect      api.github.com
// @connect      api.bgm.tv
// @connect      graphql.anilist.co
// @connect      api.mangaupdates.com
// @connect      api.bilibili.com
// @connect      api.deepseek.com
// @run-at       document-idle
// ==/UserScript==


(() => {
  // ../scripts/manga-source-data.mjs
  var ANILIST_ENDPOINT = "https://graphql.anilist.co";
  var BANGUMI_API_BASE = "https://api.bgm.tv/v0";
  var MANGAUPDATES_API_BASE = "https://api.mangaupdates.com/v1";
  var ANILIST_MEDIA_QUERY = `
query ($id: Int, $idMal: Int) {
  Media(id: $id, idMal: $idMal, type: ANIME) {
    id
    idMal
    source
    title {
      native
      romaji
      english
    }
    relations {
      edges {
        relationType
        node {
          id
          idMal
          type
          format
          status
          chapters
          volumes
          title {
            native
            romaji
            english
          }
          siteUrl
          externalLinks {
            site
            url
          }
        }
      }
    }
  }
}
`.trim();
  var VALID_STATUSES = /* @__PURE__ */ new Set(["FINISHED", "RELEASING", "HIATUS", "CANCELLED"]);
  var VALID_ANILIST_MANGA_FORMATS = /* @__PURE__ */ new Set(["MANGA", "ONE_SHOT"]);
  var BANGUMI_BOOK_RELATIONS = /* @__PURE__ */ new Set(["原作", "书籍"]);
  var MANGA_SOURCE_TAGS = /* @__PURE__ */ new Set(["漫画改", "漫改"]);
  var NON_MANGA_SOURCE_TAGS = /* @__PURE__ */ new Set([
    "原创",
    "轻小说改",
    "轻改",
    "小说改",
    "游戏改",
    "gal改",
    "galgame改",
    "视觉小说改",
    "网文改",
    "广播剧改",
    "舞台剧改"
  ]);
  var MANGAUPDATES_EXCLUDED_TYPES = /* @__PURE__ */ new Set([
    "novel",
    "light novel",
    "doujinshi",
    "drama cd",
    "artbook"
  ]);
  var NON_MANGA_TITLE_PATTERN = /piano\s*score|band\s*score|music\s*collection|soundtrack|guide\s*book|fan\s*book|art\s*book|anthology|ピアノ|バンド[・\s]*スコア|ミュージック[・\s]*コレクション|サウンドトラック|楽譜|乐谱|公式ガイド|ガイドブック|ファンブック|画集|イラスト集|原画集|設定資料|设定资料|ノベライズ|小説版|小说版|^小説[\s　]|^小说[\s　]|アンソロジー|公式コミックアンソロジー/iu;
  var SPINOFF_TITLE_PATTERN = /spin-?off|film\s*comic|anime\s*comic|外伝|外传|スピンオフ|前日譚|前日谈|短編集|短篇集|総集編|总集编|フィルムコミック|アニメコミック|公式アンソロ/iu;
  var PLACEHOLDER_TEXT_PATTERN = /^(?:n\/?a|none|unknown|tba|tbd|nil|null|[-—–?？.]+)$/iu;
  var STATUS_LABELS = {
    FINISHED: "已完结",
    RELEASING: "连载中",
    HIATUS: "休刊中",
    CANCELLED: "已腰斩"
  };
  var SOURCE_LABELS = {
    bangumi: "Bangumi",
    anilist: "AniList",
    mangaupdates: "MangaUpdates"
  };
  var MAX_BANGUMI_CANDIDATES = 4;
  function parsePositiveInt(value) {
    if (typeof value === "number") {
      return Number.isInteger(value) && value > 0 ? value : null;
    }
    const text = String(value ?? "").trim();
    if (!/^\d+$/u.test(text)) {
      return null;
    }
    const parsed = Number(text);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  function parsePositiveNumber(value) {
    if (typeof value === "number") {
      if (!Number.isFinite(value) || value <= 0) {
        return null;
      }
      return Math.round(value * 100) / 100;
    }
    const text = String(value ?? "").trim();
    if (!/^\d+(?:\.\d{1,2})?$/u.test(text)) {
      return null;
    }
    const parsed = Number(text);
    return Number.isFinite(parsed) && parsed > 0 ? Math.round(parsed * 100) / 100 : null;
  }
  function formatChapterNumber(value) {
    const number = parsePositiveNumber(value);
    if (number === null) {
      return "";
    }
    return Number.isInteger(number) ? String(number) : String(number);
  }
  function safeHttpUrl(value) {
    const raw = String(value ?? "").trim();
    if (!raw) {
      return null;
    }
    try {
      const parsed = new URL(raw);
      if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
        return null;
      }
      return parsed.href;
    } catch {
      return null;
    }
  }
  function normalizeMangaTitle(value) {
    return String(value ?? "").normalize("NFKC").toLocaleLowerCase().replace(
      /[\s\-–—_·•・:：!！?？,，.。'’"“”‘`()（）[\]【】{}<>《》「」『』~～/\\|+]+/gu,
      ""
    ).trim();
  }
  function cleanText(value) {
    const text = String(value ?? "").replace(/\s+/gu, " ").trim();
    return text || null;
  }
  function decodeBasicEntities(value) {
    return String(value ?? "").replace(/&amp;/gu, "&").replace(/&lt;/gu, "<").replace(/&gt;/gu, ">").replace(/&quot;/gu, '"').replace(/&#0*39;/gu, "'");
  }
  function sanitizeAdaptationText(value, maxLength = 200) {
    const decoded = decodeBasicEntities(value).replace(/\r?\n+/gu, "；").replace(/\s+/gu, " ").replace(/^；+|；+$/gu, "").trim();
    if (!decoded || PLACEHOLDER_TEXT_PATTERN.test(decoded)) {
      return null;
    }
    return decoded.length > maxLength ? `${decoded.slice(0, maxLength - 1).trimEnd()}…` : decoded;
  }
  function normalizeStatus(value) {
    const normalized = String(value ?? "").trim().toUpperCase();
    return VALID_STATUSES.has(normalized) ? normalized : null;
  }
  function pushUniqueTitles(target, values) {
    const seen = new Set(target.map((item) => normalizeMangaTitle(item)).filter(Boolean));
    for (const value of values) {
      const cleaned = cleanText(value);
      if (!cleaned) {
        continue;
      }
      const key = normalizeMangaTitle(cleaned);
      if (!key || seen.has(key)) {
        continue;
      }
      seen.add(key);
      target.push(cleaned);
    }
  }
  function readInfoboxValue(infobox, keys) {
    if (!Array.isArray(infobox)) {
      return null;
    }
    const keySet = new Set(keys);
    for (const entry of infobox) {
      if (!entry || !keySet.has(String(entry.key ?? "").trim())) {
        continue;
      }
      if (typeof entry.value === "string") {
        const cleaned = cleanText(entry.value);
        if (cleaned) {
          return cleaned;
        }
      }
    }
    return null;
  }
  function parseInfoboxCount(infobox, keys) {
    const raw = readInfoboxValue(infobox, keys);
    if (!raw) {
      return null;
    }
    const match = raw.match(
      /^\s*(\d{1,5})(?:\s*[话話卷册冊回])?(?:\s*[（(].*)?$/u
    );
    return match ? parsePositiveInt(match[1]) : null;
  }
  function classifyBangumiSourceHint(tags) {
    const list = Array.isArray(tags) ? tags : [];
    let mangaScore = 0;
    let otherScore = 0;
    for (const tag of list) {
      const name = String(tag?.name ?? "").trim().toLocaleLowerCase();
      const count = Number(tag?.count ?? 0);
      if (!name || !Number.isFinite(count) || count <= 0) {
        continue;
      }
      if (MANGA_SOURCE_TAGS.has(name)) {
        mangaScore = Math.max(mangaScore, count);
      } else if (NON_MANGA_SOURCE_TAGS.has(name)) {
        otherScore = Math.max(otherScore, count);
      }
    }
    if (mangaScore > 0 && mangaScore > otherScore) {
      return "manga";
    }
    if (otherScore > 0 && otherScore >= mangaScore) {
      return "non-manga";
    }
    return "unknown";
  }
  function isBangumiMangaAdaptation(subject) {
    return classifyBangumiSourceHint(subject?.tags) === "manga";
  }
  function extractBangumiMangaCandidateIds(relations, options = {}) {
    if (!Array.isArray(relations)) {
      return [];
    }
    const animeId = parsePositiveInt(options.animeId);
    const normalizedAnimeTitles = (options.animeTitles ?? []).map((title) => normalizeMangaTitle(title)).filter(Boolean);
    const scored = [];
    const seenIds = /* @__PURE__ */ new Set();
    for (const entry of relations) {
      const id = parsePositiveInt(entry?.id);
      if (!id || seenIds.has(id)) {
        continue;
      }
      if (Number(entry?.type) !== 1) {
        continue;
      }
      const relation = String(entry?.relation ?? "").trim();
      if (!BANGUMI_BOOK_RELATIONS.has(relation)) {
        continue;
      }
      const titles = [cleanText(entry?.name), cleanText(entry?.name_cn)].filter(
        Boolean
      );
      if (titles.some((title) => NON_MANGA_TITLE_PATTERN.test(title))) {
        continue;
      }
      seenIds.add(id);
      let score = relation === "原作" ? 100 : 20;
      const normalizedCandidates = titles.map((title) => normalizeMangaTitle(title)).filter(Boolean);
      let titleBoost = 0;
      for (const candidateTitle of normalizedCandidates) {
        for (const animeTitle of normalizedAnimeTitles) {
          if (candidateTitle === animeTitle) {
            titleBoost = Math.max(titleBoost, 80);
          } else if (candidateTitle.length >= 2 && animeTitle.length >= 2 && (animeTitle.includes(candidateTitle) || candidateTitle.includes(animeTitle))) {
            titleBoost = Math.max(titleBoost, 35);
          }
        }
      }
      score += titleBoost;
      if (titles.some((title) => SPINOFF_TITLE_PATTERN.test(title))) {
        score -= 60;
      }
      if (animeId !== null && id < animeId) {
        score += 15;
      }
      scored.push({ id, score });
    }
    return scored.sort((left, right) => right.score - left.score || left.id - right.id).slice(0, MAX_BANGUMI_CANDIDATES).map((item) => item.id);
  }
  function extractMangaUpdatesRef(externalLinks) {
    if (!Array.isArray(externalLinks)) {
      return null;
    }
    for (const link of externalLinks) {
      const href = safeHttpUrl(link?.url);
      if (!href) {
        continue;
      }
      let parsed;
      try {
        parsed = new URL(href);
      } catch {
        continue;
      }
      const host = parsed.hostname.toLocaleLowerCase();
      if (host !== "mangaupdates.com" && !host.endsWith(".mangaupdates.com")) {
        continue;
      }
      const legacyId = parsePositiveInt(parsed.searchParams.get("id"));
      if (legacyId !== null) {
        return { id: legacyId, requireTitleMatch: false };
      }
      const slugMatch = parsed.pathname.match(/^\/series\/([a-z0-9]{4,12})(?:\/|$)/iu);
      if (slugMatch) {
        const decoded = Number.parseInt(slugMatch[1], 36);
        if (Number.isSafeInteger(decoded) && decoded > 0) {
          return { id: decoded, requireTitleMatch: true };
        }
      }
    }
    return null;
  }
  function isAllowedMangaUpdatesType(type) {
    const normalized = String(type ?? "").trim().toLocaleLowerCase();
    if (!normalized) {
      return true;
    }
    return !MANGAUPDATES_EXCLUDED_TYPES.has(normalized);
  }
  function matchesNormalizedTitles(candidateTitles, targetSet) {
    if (targetSet.size === 0) {
      return false;
    }
    for (const title of candidateTitles) {
      const normalized = normalizeMangaTitle(decodeBasicEntities(title));
      if (normalized && targetSet.has(normalized)) {
        return true;
      }
    }
    return false;
  }
  function matchMangaUpdatesCandidate(results, mangaTitles) {
    if (!Array.isArray(results) || results.length === 0) {
      return null;
    }
    const targetSet = new Set(
      (mangaTitles ?? []).map((title) => normalizeMangaTitle(title)).filter(Boolean)
    );
    if (targetSet.size === 0) {
      return null;
    }
    let associatedMatch = null;
    for (const entry of results) {
      const record = entry?.record;
      const id = parsePositiveInt(record?.series_id);
      if (!id || !isAllowedMangaUpdatesType(record?.type)) {
        continue;
      }
      if (matchesNormalizedTitles([record?.title], targetSet)) {
        return id;
      }
      if (associatedMatch === null && matchesNormalizedTitles(
        [
          entry?.hit_title,
          ...Array.isArray(record?.associated) ? record.associated.map((item) => item?.title) : []
        ],
        targetSet
      )) {
        associatedMatch = id;
      }
    }
    return associatedMatch;
  }
  function pickAniListSourceManga(media) {
    const edges = Array.isArray(media?.relations?.edges) ? media.relations.edges : [];
    const matches = edges.filter(
      (edge) => edge?.relationType === "SOURCE" && edge?.node?.type === "MANGA" && VALID_ANILIST_MANGA_FORMATS.has(edge?.node?.format)
    );
    if (matches.length === 0) {
      return null;
    }
    matches.sort((left, right) => {
      const leftRank = left.node.format === "MANGA" ? 0 : 1;
      const rightRank = right.node.format === "MANGA" ? 0 : 1;
      return leftRank - rightRank;
    });
    const node = matches[0].node;
    const id = parsePositiveInt(node.id);
    return {
      id,
      title: {
        native: cleanText(node.title?.native),
        romaji: cleanText(node.title?.romaji),
        english: cleanText(node.title?.english)
      },
      status: normalizeStatus(node.status),
      chapters: parsePositiveInt(node.chapters),
      volumes: parsePositiveInt(node.volumes),
      url: safeHttpUrl(node.siteUrl) ?? (id ? `https://anilist.co/manga/${id}` : null),
      mangaUpdatesRef: extractMangaUpdatesRef(node.externalLinks)
    };
  }
  function hasDisplayableMangaInfo(info) {
    if (!info || typeof info !== "object") {
      return false;
    }
    return parsePositiveInt(info.chapters) !== null || parsePositiveNumber(info.latestChapter) !== null || parsePositiveInt(info.volumes) !== null || Boolean(cleanText(info.animeStart)) || Boolean(cleanText(info.animeEnd));
  }
  function formatMangaSourceSummary(info) {
    if (!hasDisplayableMangaInfo(info)) {
      return null;
    }
    const status = normalizeStatus(info.status);
    const statusLabel = status ? STATUS_LABELS[status] : null;
    const chapters = parsePositiveInt(info.chapters);
    const latestChapter = parsePositiveNumber(info.latestChapter);
    const volumes = parsePositiveInt(info.volumes);
    let chapterLabel = null;
    if (status === "FINISHED" && chapters !== null) {
      chapterLabel = `全 ${formatChapterNumber(chapters)} 话`;
    } else if (latestChapter !== null) {
      chapterLabel = `更至第 ${formatChapterNumber(latestChapter)} 话`;
    } else if (chapters !== null) {
      chapterLabel = `共 ${formatChapterNumber(chapters)} 话`;
    }
    let volumeLabel = null;
    if (volumes !== null) {
      volumeLabel = status === "FINISHED" ? `全 ${volumes} 卷` : `已出 ${volumes} 卷`;
    }
    const parts = [statusLabel, chapterLabel, volumeLabel].filter(Boolean);
    const animeStart = cleanText(info.animeStart);
    const animeEnd = cleanText(info.animeEnd);
    const adaptationText = animeStart && animeEnd && animeStart !== animeEnd ? `${animeStart} → ${animeEnd}` : animeStart || animeEnd || null;
    const sources = Array.isArray(info.sources) ? info.sources : [];
    const sourceLabel2 = sources.map((key) => SOURCE_LABELS[key]).filter(Boolean).join(" / ");
    return {
      statusLabel,
      chapterLabel,
      volumeLabel,
      parts,
      summaryText: parts.join(" · "),
      adaptationText,
      sourceLabel: sourceLabel2
    };
  }
  async function defaultFetchJson(url, options = {}) {
    const controller = new AbortController();
    const timeoutMs = Number(options.timeout) > 0 ? Number(options.timeout) : 9e3;
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetch(url, {
        method: options.method ?? "GET",
        headers: options.headers,
        body: options.body,
        signal: controller.signal
      });
      if (!response.ok) {
        const error = new Error(`HTTP ${response.status}`);
        error.status = response.status;
        throw error;
      }
      return await response.json();
    } finally {
      clearTimeout(timer);
    }
  }
  async function resolveMangaSourceResult(input = {}, options = {}) {
    const requestJson2 = options.requestJson ?? defaultFetchJson;
    const bangumiHeaders = {
      Accept: "application/json",
      ...options.bangumiHeaders ?? {}
    };
    const timeout = Number(options.timeout) > 0 ? Number(options.timeout) : 9e3;
    const ids = input?.sites ?? input?.externalIds ?? input ?? {};
    const bangumiId = parsePositiveInt(ids.bangumi ?? input?.bangumiId);
    const anilistId = parsePositiveInt(
      ids.anilist ?? ids.aniList ?? input?.anilistId
    );
    const malId = parsePositiveInt(ids.mal ?? input?.malId);
    if (bangumiId === null && anilistId === null && malId === null) {
      return { info: null, conclusive: true };
    }
    const animeTitles = [];
    pushUniqueTitles(animeTitles, [
      input?.title,
      input?.displayTitle,
      ...Array.isArray(input?.titles) ? input.titles : [],
      ...Array.isArray(input?.names) ? input.names : []
    ]);
    let anyResponded = false;
    let confirmedManga = false;
    let anilistManga = null;
    let bangumiManga = null;
    let mangaUpdatesData = null;
    async function safeRequest(url, reqOptions = {}) {
      try {
        const data = await requestJson2(url, {
          timeout,
          maxAttempts: 1,
          ...reqOptions
        });
        return { ok: true, data };
      } catch (error) {
        return { ok: false, error };
      }
    }
    if (anilistId !== null || malId !== null) {
      const variables = anilistId !== null ? { id: anilistId } : { idMal: malId };
      const response = await safeRequest(ANILIST_ENDPOINT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json"
        },
        body: JSON.stringify({
          query: ANILIST_MEDIA_QUERY,
          variables
        })
      });
      const media = response.ok ? response.data?.data?.Media : null;
      if (media && typeof media === "object") {
        anyResponded = true;
        pushUniqueTitles(animeTitles, [
          media.title?.native,
          media.title?.romaji,
          media.title?.english
        ]);
        const source = String(media.source ?? "").trim().toUpperCase();
        if (source && source !== "MANGA") {
          return { info: null, conclusive: true };
        }
        if (source === "MANGA") {
          confirmedManga = true;
          anilistManga = pickAniListSourceManga(media);
        }
      } else if (response.ok && response.data?.data?.Media === null) {
        anyResponded = true;
      } else if (Number(response.error?.status) === 404) {
        anyResponded = true;
      }
    }
    if (bangumiId !== null) {
      if (!confirmedManga) {
        const subjectRes = await safeRequest(
          `${BANGUMI_API_BASE}/subjects/${bangumiId}`,
          { headers: bangumiHeaders }
        );
        if (subjectRes.ok && subjectRes.data && typeof subjectRes.data === "object") {
          anyResponded = true;
          pushUniqueTitles(animeTitles, [
            subjectRes.data.name,
            subjectRes.data.name_cn
          ]);
          if (!isBangumiMangaAdaptation(subjectRes.data)) {
            return { info: null, conclusive: true };
          }
          confirmedManga = true;
        } else if (Number(subjectRes.error?.status) === 404) {
          anyResponded = true;
        }
      }
      if (confirmedManga) {
        const relRes = await safeRequest(
          `${BANGUMI_API_BASE}/subjects/${bangumiId}/subjects`,
          { headers: bangumiHeaders }
        );
        if (relRes.ok && Array.isArray(relRes.data)) {
          anyResponded = true;
          const candidateIds = extractBangumiMangaCandidateIds(relRes.data, {
            animeId: bangumiId,
            animeTitles
          });
          for (const candidateId of candidateIds) {
            const detailRes = await safeRequest(
              `${BANGUMI_API_BASE}/subjects/${candidateId}`,
              { headers: bangumiHeaders }
            );
            if (!detailRes.ok || !detailRes.data) {
              continue;
            }
            if (String(detailRes.data.platform ?? "").trim() !== "漫画") {
              continue;
            }
            const chapters2 = parsePositiveInt(detailRes.data.eps) ?? parsePositiveInt(detailRes.data.total_episodes) ?? parseInfoboxCount(detailRes.data.infobox, ["话数", "話数"]);
            let volumes2 = parsePositiveInt(detailRes.data.volumes) ?? parseInfoboxCount(detailRes.data.infobox, [
              "册数",
              "冊数",
              "卷数",
              "单行本册数"
            ]);
            if (volumes2 === null && anilistManga?.volumes == null) {
              const subRelRes = await safeRequest(
                `${BANGUMI_API_BASE}/subjects/${candidateId}/subjects`,
                { headers: bangumiHeaders }
              );
              if (subRelRes.ok && Array.isArray(subRelRes.data)) {
                const tankobonCount = subRelRes.data.filter(
                  (entry) => String(entry?.relation ?? "").trim() === "单行本"
                ).length;
                if (tankobonCount > 0) {
                  volumes2 = tankobonCount;
                }
              }
            }
            const hasEnd = Boolean(
              readInfoboxValue(detailRes.data.infobox, [
                "结束",
                "连载结束",
                "结束连载"
              ])
            );
            const hasStart = Boolean(
              readInfoboxValue(detailRes.data.infobox, [
                "开始",
                "连载开始",
                "開始連載",
                "开始连载"
              ])
            );
            bangumiManga = {
              id: candidateId,
              nameCn: cleanText(detailRes.data.name_cn),
              name: cleanText(detailRes.data.name),
              status: hasEnd ? "FINISHED" : hasStart ? "RELEASING" : null,
              chapters: chapters2,
              volumes: volumes2,
              url: `https://bgm.tv/subject/${candidateId}`
            };
            break;
          }
        }
      }
    }
    if (!confirmedManga) {
      return { info: null, conclusive: anyResponded };
    }
    const mangaTitles = [];
    pushUniqueTitles(mangaTitles, [
      anilistManga?.title?.romaji,
      anilistManga?.title?.english,
      anilistManga?.title?.native,
      bangumiManga?.name,
      bangumiManga?.nameCn
    ]);
    const mangaTitleSet = new Set(
      mangaTitles.map((title2) => normalizeMangaTitle(title2)).filter(Boolean)
    );
    async function fetchVerifiedMangaUpdatesSeries(seriesId, requireTitleMatch) {
      const detailRes = await safeRequest(
        `${MANGAUPDATES_API_BASE}/series/${seriesId}`,
        { headers: { Accept: "application/json" } }
      );
      if (!detailRes.ok || !detailRes.data || typeof detailRes.data !== "object") {
        return null;
      }
      const record = detailRes.data;
      if (!isAllowedMangaUpdatesType(record.type)) {
        return null;
      }
      if (requireTitleMatch) {
        const recordTitles = [
          record.title,
          ...Array.isArray(record.associated) ? record.associated.map((entry) => entry?.title) : []
        ];
        if (!matchesNormalizedTitles(recordTitles, mangaTitleSet)) {
          return null;
        }
      }
      const animeStart = sanitizeAdaptationText(record.anime?.start);
      const animeEndRaw = sanitizeAdaptationText(record.anime?.end);
      return {
        id: parsePositiveInt(record.series_id) ?? seriesId,
        title: cleanText(decodeBasicEntities(record.title ?? "")),
        latestChapter: parsePositiveNumber(record.latest_chapter),
        completed: typeof record.completed === "boolean" ? record.completed : null,
        animeStart,
        animeEnd: animeEndRaw && animeEndRaw !== animeStart ? animeEndRaw : null,
        url: safeHttpUrl(record.url)
      };
    }
    if (anilistManga?.mangaUpdatesRef) {
      mangaUpdatesData = await fetchVerifiedMangaUpdatesSeries(
        anilistManga.mangaUpdatesRef.id,
        anilistManga.mangaUpdatesRef.requireTitleMatch
      );
    }
    if (!mangaUpdatesData && mangaTitles.length > 0) {
      const searchRes = await safeRequest(
        `${MANGAUPDATES_API_BASE}/series/search`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Accept: "application/json"
          },
          body: JSON.stringify({
            search: mangaTitles[0],
            perpage: 5,
            type: ["Manga", "Manhwa", "Manhua", "One-shot", "OEL"]
          })
        }
      );
      if (searchRes.ok && searchRes.data) {
        const matchedId = matchMangaUpdatesCandidate(
          searchRes.data.results,
          mangaTitles
        );
        if (matchedId !== null) {
          mangaUpdatesData = await fetchVerifiedMangaUpdatesSeries(matchedId, true);
        }
      }
    }
    const status = anilistManga?.status ?? (mangaUpdatesData?.completed === true ? "FINISHED" : null) ?? bangumiManga?.status ?? (mangaUpdatesData?.completed === false ? "RELEASING" : null);
    const chapters = anilistManga?.chapters ?? bangumiManga?.chapters ?? null;
    let latestChapter = mangaUpdatesData?.latestChapter ?? null;
    if (status === "FINISHED" && chapters !== null) {
      latestChapter = null;
    } else if (chapters !== null && latestChapter !== null && latestChapter <= chapters) {
      latestChapter = null;
    }
    const volumes = anilistManga?.volumes ?? bangumiManga?.volumes ?? null;
    const title = bangumiManga?.nameCn ?? bangumiManga?.name ?? anilistManga?.title?.native ?? anilistManga?.title?.english ?? anilistManga?.title?.romaji ?? mangaUpdatesData?.title ?? null;
    const originalCandidate = bangumiManga?.name ?? anilistManga?.title?.native ?? anilistManga?.title?.romaji ?? null;
    const originalTitle = originalCandidate && title && normalizeMangaTitle(originalCandidate) !== normalizeMangaTitle(title) ? originalCandidate : null;
    const sources = [];
    if (bangumiManga) {
      sources.push("bangumi");
    }
    if (anilistManga) {
      sources.push("anilist");
    }
    if (mangaUpdatesData) {
      sources.push("mangaupdates");
    }
    const info = {
      title,
      originalTitle,
      status,
      chapters,
      latestChapter,
      volumes,
      animeStart: mangaUpdatesData?.animeStart ?? null,
      animeEnd: mangaUpdatesData?.animeEnd ?? null,
      sources,
      links: {
        bangumi: safeHttpUrl(bangumiManga?.url),
        anilist: safeHttpUrl(anilistManga?.url),
        mangaupdates: safeHttpUrl(mangaUpdatesData?.url)
      }
    };
    return {
      info: hasDisplayableMangaInfo(info) ? info : null,
      conclusive: anyResponded
    };
  }
  var DEFAULT_MANGA_PROMPT_CONFIG = Object.freeze({
    noSpoilers: true,
    includeDifferences: true,
    includeLatestGap: true,
    includeSourceMeta: true,
    extraInstruction: "",
    watchingTemplate: "",
    completedTemplate: "",
    planToWatchTemplate: ""
  });
  var MANGA_PROMPT_PLACEHOLDERS = Object.freeze([
    "{title}",
    "{season}",
    "{progress}",
    "{watchedEpisode}",
    "{mangaTitle}",
    "{mangaSummary}",
    "{adaptationRange}",
    "{sourceMeta}",
    "{requirements}",
    "{extraInstruction}"
  ]);
  function normalizePromptText(value, maxLength, label, strict) {
    const normalized = String(value ?? "").replace(/\r\n?/gu, "\n").trim();
    if (!normalized) {
      return "";
    }
    const chars = [...normalized];
    if (chars.length > maxLength) {
      if (strict) {
        throw new Error(`${label}不能超过 ${maxLength} 个字符`);
      }
      return chars.slice(0, maxLength).join("").trim();
    }
    return normalized;
  }
  function normalizeMangaPromptConfig(value, options = {}) {
    const strict = options.strict === true;
    const input = value && typeof value === "object" ? value : {};
    const boolOrDefault = (field) => input[field] === void 0 ? DEFAULT_MANGA_PROMPT_CONFIG[field] : Boolean(input[field]);
    return {
      noSpoilers: boolOrDefault("noSpoilers"),
      includeDifferences: boolOrDefault("includeDifferences"),
      includeLatestGap: boolOrDefault("includeLatestGap"),
      includeSourceMeta: boolOrDefault("includeSourceMeta"),
      extraInstruction: normalizePromptText(
        input.extraInstruction,
        400,
        "追漫提示词补充要求",
        strict
      ),
      watchingTemplate: normalizePromptText(
        input.watchingTemplate,
        1600,
        "在追提示词模板",
        strict
      ),
      completedTemplate: normalizePromptText(
        input.completedTemplate,
        1600,
        "看完提示词模板",
        strict
      ),
      planToWatchTemplate: normalizePromptText(
        input.planToWatchTemplate,
        1600,
        "待看提示词模板",
        strict
      )
    };
  }
  function parseNonNegativeInt(value) {
    if (typeof value === "number") {
      return Number.isInteger(value) && value >= 0 ? value : null;
    }
    const text = String(value ?? "").trim();
    if (!/^\d+$/u.test(text)) {
      return null;
    }
    const parsed = Number.parseInt(text, 10);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }
  function buildMangaPrompt(context = {}, rawConfig = null) {
    const config = normalizeMangaPromptConfig(rawConfig);
    const title = cleanText(context.title) ?? "这部动画";
    const season = cleanText(context.seasonLabel ?? context.season) ?? "";
    const titleWithSeason = season && !normalizeMangaTitle(title).includes(normalizeMangaTitle(season)) ? `《${title}》（${season}）` : `《${title}》`;
    const isWatching = Boolean(context.isWatching);
    const watchedEpisode = isWatching ? parseNonNegativeInt(context.watchedEpisode) : null;
    const mode = !isWatching ? "completed" : watchedEpisode === 0 ? "plan-to-watch" : "watching";
    const progress = mode === "completed" ? "已看完" : mode === "plan-to-watch" ? "待看（第 0 集）" : watchedEpisode !== null ? `已看到第 ${watchedEpisode} 集` : "正在追番中";
    const mangaInfo = context.mangaInfo ?? context.info ?? null;
    const summary = mangaInfo ? formatMangaSourceSummary(mangaInfo) : null;
    const mangaTitle = cleanText(mangaInfo?.title) ?? title;
    const mangaSummary = summary?.summaryText ?? "";
    const adaptationRange = summary?.adaptationText ?? "";
    const metaPieces = [];
    if (mangaSummary) {
      metaPieces.push(`原作漫画《${mangaTitle}》（${mangaSummary}）`);
    }
    if (adaptationRange) {
      metaPieces.push(`公开改编参考：${adaptationRange}`);
    }
    const sourceMeta = metaPieces.length > 0 ? `参考信息：${metaPieces.join("；")}。` : "";
    const questions = [];
    if (mode === "plan-to-watch") {
      questions.push(
        "这部动画大致改编自原作漫画的哪一段区间（起止卷/话）？如果想搭配原作或直接看漫画，建议从第 1 话开始吗？"
      );
      if (config.includeDifferences) {
        questions.push(
          "动画相比原作整体改编忠实度如何，有没有公认值得补看的跳过章节、番外或重要改动？"
        );
      }
      if (config.includeLatestGap) {
        questions.push(
          "结合漫画目前的连载或完结进度，动画之外大概还有多少卷/话的内容？"
        );
      }
    } else if (mode === "watching") {
      questions.push(
        watchedEpisode !== null ? `动画第 ${watchedEpisode} 集结束后，大致对应原作漫画的第几卷、第几话？如果想从这里接着看漫画，建议从哪一话开始？` : "这部动画目前对应的原作漫画卷/话大致该如何对照？如果想衔接看漫画，建议从哪里开始？"
      );
      if (config.includeDifferences) {
        questions.push(
          "到目前这个进度为止，动画相比原作有没有跳过值得补看的章节、番外或较重要的剧情改动？"
        );
      }
      if (config.includeLatestGap) {
        questions.push(
          "结合漫画目前的连载或完结进度，我当前进度之后大概还有多少卷/话的内容？"
        );
      }
    } else {
      questions.push(
        "这部动画结局对应原作漫画的第几卷、第几话？如果想从结局接着往后看漫画，建议从哪一话开始？"
      );
      if (config.includeDifferences) {
        questions.push(
          "在动画覆盖的范围内，相比原作有没有跳过值得补看的章节、番外或较重要的剧情改动？"
        );
      }
      if (config.includeLatestGap) {
        questions.push(
          "结合漫画目前的连载或完结进度，动画结局之后大概还有多少卷/话的内容？"
        );
      }
    }
    const spoilerLine = config.noSpoilers ? mode === "plan-to-watch" ? "注意：请严格避免剧透动画和漫画的具体剧情。" : mode === "watching" ? watchedEpisode !== null ? `注意：请严格避免剧透第 ${watchedEpisode} 集之后的任何漫画剧情。` : "注意：请严格避免剧透当前观看进度之后的任何漫画剧情。" : "注意：请严格避免剧透动画结局之后的任何漫画剧情。" : "";
    const numberedQuestions = questions.map((question, index) => `${index + 1}. ${question}`).join("\n");
    const requirements = [numberedQuestions, spoilerLine].filter(Boolean).join("\n");
    const customTemplate = mode === "plan-to-watch" ? config.planToWatchTemplate : mode === "watching" ? config.watchingTemplate : config.completedTemplate;
    if (customTemplate) {
      const tokens = {
        title,
        season,
        progress,
        watchedEpisode: watchedEpisode !== null ? String(watchedEpisode) : "",
        mangaTitle,
        mangaSummary,
        adaptationRange,
        sourceMeta: config.includeSourceMeta ? sourceMeta : "",
        requirements,
        extraInstruction: config.extraInstruction
      };
      return customTemplate.replace(
        /\{([a-zA-Z]+)\}/gu,
        (match, key) => Object.hasOwn(tokens, key) ? tokens[key] : match
      ).replace(/\n{3,}/gu, "\n\n").trim();
    }
    const intro = mode === "plan-to-watch" ? `我准备开始看动画${titleWithSeason}（目前待看，第 0 集）。` : mode === "watching" ? watchedEpisode !== null ? `我正在追动画${titleWithSeason}，目前已看到第 ${watchedEpisode} 集。` : `我正在追动画${titleWithSeason}。` : `我已经看完了动画${titleWithSeason}。`;
    const lines = [intro];
    if (config.includeSourceMeta && sourceMeta) {
      lines.push(sourceMeta);
    }
    lines.push("请告诉我：");
    lines.push(numberedQuestions);
    if (spoilerLine) {
      lines.push(spoilerLine);
    }
    if (config.extraInstruction) {
      lines.push(`补充要求：${config.extraInstruction}`);
    }
    return lines.join("\n");
  }

  // src/core/network.js
  function gmRequest(details) {
    return new Promise((resolve, reject) => {
      GM_xmlhttpRequest({
        ...details,
        onload(response) {
          resolve(response);
        },
        onerror(error) {
          const requestError = new Error(
            error?.error ?? "Network request failed"
          );
          requestError.status = 0;
          reject(requestError);
        },
        ontimeout() {
          const timeoutError = new Error("Network request timed out");
          timeoutError.status = 0;
          reject(timeoutError);
        }
      });
    });
  }
  var RETRYABLE_STATUS_CODES = /* @__PURE__ */ new Set([
    408,
    425,
    429,
    500,
    502,
    503,
    504
  ]);
  var IDEMPOTENT_METHODS = /* @__PURE__ */ new Set(["GET", "HEAD"]);
  var DEFAULT_MAX_ATTEMPTS = 3;
  var DEFAULT_RETRY_BASE_DELAY_MS = 600;
  var DEFAULT_RETRY_MAX_DELAY_MS = 6e3;
  function responseSnippet(text, maxLength = 280) {
    const normalized = String(text ?? "").replace(/\s+/gu, " ").trim();
    return normalized.length > maxLength ? `${normalized.slice(0, maxLength)}...` : normalized;
  }
  function parseResponseHeaders(value) {
    const headers = /* @__PURE__ */ new Map();
    for (const line of String(value ?? "").split(/\r?\n/u)) {
      const separator = line.indexOf(":");
      if (separator <= 0) {
        continue;
      }
      headers.set(
        line.slice(0, separator).trim().toLocaleLowerCase(),
        line.slice(separator + 1).trim()
      );
    }
    return headers;
  }
  function retryAfterMs(responseHeaders, maxDelayMs) {
    const raw = responseHeaders instanceof Headers ? responseHeaders.get("retry-after") : parseResponseHeaders(responseHeaders).get("retry-after");
    if (!raw) {
      return null;
    }
    const seconds = Number(raw);
    const delay = Number.isFinite(seconds) ? seconds * 1e3 : Date.parse(raw) - Date.now();
    return Number.isFinite(delay) && delay > 0 ? Math.min(delay, maxDelayMs) : null;
  }
  function httpError(response, url, body) {
    const host = new URL(url).host;
    const detail = responseSnippet(body);
    const error = new Error(
      `HTTP ${response.status} while requesting ${host}${detail ? `: ${detail}` : ""}`
    );
    error.name = "HttpError";
    error.status = response.status;
    error.body = String(body ?? "");
    error.url = url;
    error.responseHeaders = response.responseHeaders ?? "";
    error.retryAfterMs = retryAfterMs(
      response.headers ?? response.responseHeaders,
      DEFAULT_RETRY_MAX_DELAY_MS
    );
    return error;
  }
  function isRetryableError(error) {
    if (!error) {
      return false;
    }
    if (error.status === 0 || RETRYABLE_STATUS_CODES.has(Number(error.status))) {
      return true;
    }
    return Number(error.status) === 403 && (Number(error.retryAfterMs) > 0 || /rate limit|secondary rate|abuse detection/iu.test(
      String(error.body ?? error.message ?? "")
    ));
  }
  function positiveInteger(value, fallback) {
    const number = Number(value);
    return Number.isInteger(number) && number > 0 ? number : fallback;
  }
  function nonNegativeNumber(value, fallback) {
    const number = Number(value);
    return Number.isFinite(number) && number >= 0 ? number : fallback;
  }
  async function requestTextOnce(url, details, options = {}) {
    const fetchImpl = options.fetchImpl ?? fetch;
    if (typeof GM_xmlhttpRequest === "function" && !options.fetchImpl) {
      const response = await gmRequest(details);
      if (response.status < 200 || response.status >= 300) {
        throw httpError(response, url, response.responseText);
      }
      return response.responseText;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), details.timeout);
    try {
      const response = await fetchImpl(url, {
        method: details.method,
        headers: details.headers,
        body: options.body,
        signal: controller.signal
      });
      if (!response.ok) {
        const body = await response.text();
        throw httpError(response, url, body);
      }
      return response.text();
    } catch (error) {
      if (error?.name === "AbortError" || error?.name === "TimeoutError") {
        const timeoutError = new Error("Network request timed out");
        timeoutError.status = 0;
        throw timeoutError;
      }
      if (Number.isFinite(Number(error?.status))) {
        throw error;
      }
      const networkError = new Error(error?.message || "Network request failed");
      networkError.status = 0;
      throw networkError;
    } finally {
      clearTimeout(timer);
    }
  }
  async function requestText(url, options = {}) {
    const method = String(options.method ?? "GET").toUpperCase();
    const details = {
      method,
      url,
      headers: options.headers ?? {},
      timeout: options.timeout ?? 2e4
    };
    if (options.body !== void 0) {
      details.data = options.body;
    }
    const canRetry = IDEMPOTENT_METHODS.has(method) || options.retryUnsafe;
    const maxAttempts = canRetry ? positiveInteger(options.maxAttempts, DEFAULT_MAX_ATTEMPTS) : 1;
    const retryBaseDelayMs = nonNegativeNumber(
      options.retryBaseDelayMs,
      DEFAULT_RETRY_BASE_DELAY_MS
    );
    const retryMaxDelayMs = nonNegativeNumber(
      options.retryMaxDelayMs,
      DEFAULT_RETRY_MAX_DELAY_MS
    );
    const sleep = options.sleepImpl ?? ((delay) => new Promise((resolve) => setTimeout(resolve, delay)));
    let lastError = null;
    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
      try {
        return await requestTextOnce(url, details, options);
      } catch (error) {
        lastError = error;
        if (attempt >= maxAttempts || !isRetryableError(error)) {
          break;
        }
        const exponentialDelay = Math.min(
          retryMaxDelayMs,
          retryBaseDelayMs * 2 ** (attempt - 1)
        );
        const delayMs = Number(error.retryAfterMs) > 0 ? Math.min(Number(error.retryAfterMs), retryMaxDelayMs) : exponentialDelay;
        try {
          options.onRetry?.({
            attempt,
            nextAttempt: attempt + 1,
            maxAttempts,
            delayMs,
            status: Number(error.status) || 0,
            method,
            url
          });
        } catch {
        }
        await sleep(delayMs);
      }
    }
    throw lastError;
  }
  async function requestJson(url, options = {}) {
    const text = await requestText(url, options);
    try {
      return JSON.parse(text);
    } catch {
      throw new Error("Response was not valid JSON");
    }
  }
  function toErrorMessage(error) {
    if (error instanceof Error && error.message) {
      return error.message;
    }
    return String(error ?? "未知错误");
  }

  // src/recognizers/deepseek.js
  function completionEndpoint(baseUrl) {
    const trimmed = String(baseUrl ?? "").trim().replace(/\/+$/u, "");
    if (/\/chat\/completions$/u.test(trimmed)) {
      return trimmed;
    }
    return `${trimmed}/chat/completions`;
  }
  function stripCodeFence(value) {
    return String(value ?? "").trim().replace(/^```(?:json)?\s*/iu, "").replace(/\s*```$/u, "").trim();
  }
  function parseModelJson(content) {
    const text = stripCodeFence(content);
    try {
      return JSON.parse(text);
    } catch {
      const start = text.indexOf("{");
      const end = text.lastIndexOf("}");
      if (start >= 0 && end > start) {
        return JSON.parse(text.slice(start, end + 1));
      }
      throw new Error("DeepSeek 未返回可解析的 JSON");
    }
  }
  async function requestDeepSeekJson(settings, options = {}) {
    if (options.requireRecognitionEnabled && !settings?.ai?.enabled) {
      throw new Error("AI 识别尚未启用");
    }
    const apiKey = String(settings?.ai?.apiKey ?? "").trim();
    if (!apiKey) {
      throw new Error("请先在设置中填写 DeepSeek API Key");
    }
    const baseUrl = String(settings?.ai?.baseUrl ?? "").trim() || "https://api.deepseek.com";
    const model = String(settings?.ai?.model ?? "").trim() || "deepseek-chat";
    const requestJsonImpl = options.requestJsonImpl ?? requestJson;
    const response = await requestJsonImpl(completionEndpoint(baseUrl), {
      method: "POST",
      timeout: Number.isFinite(Number(options.timeout)) ? Number(options.timeout) : 3e4,
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`
      },
      body: JSON.stringify({
        model,
        temperature: Number.isFinite(Number(options.temperature)) ? Number(options.temperature) : 0,
        max_tokens: Number.isFinite(Number(options.maxTokens)) ? Number(options.maxTokens) : 400,
        messages: Array.isArray(options.messages) ? options.messages : []
      })
    });
    const content = response?.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error("DeepSeek 返回内容为空");
    }
    return parseModelJson(content);
  }
  async function inferAnimeWithDeepSeek(settings, pageContext) {
    const maxChars = settings.ai.maxContextChars;
    const promptPayload = {
      url: pageContext.url,
      pageTitle: pageContext.documentTitle,
      openGraphTitle: pageContext.openGraphTitle,
      headings: pageContext.headings.slice(0, 4),
      structuredDataTitles: pageContext.jsonLdTitles.slice(0, 6),
      breadcrumb: pageContext.breadcrumb,
      synopsis: pageContext.summary,
      comments: pageContext.comments.slice(0, 24),
      regexMentions: pageContext.titleMentions.slice(0, 12),
      bilibiliMetadata: pageContext.bilibiliMetadata ? {
        title: pageContext.bilibiliMetadata.title,
        names: pageContext.bilibiliMetadata.names,
        synopsis: pageContext.bilibiliMetadata.summary,
        rating: pageContext.bilibiliMetadata.rating
      } : null,
      pageExcerpt: pageContext.excerpt.slice(0, maxChars)
    };
    const parsed = await requestDeepSeekJson(settings, {
      requireRecognitionEnabled: true,
      temperature: 0,
      maxTokens: 400,
      timeout: 3e4,
      messages: [
        {
          role: "system",
          content: "你是番剧识别器。根据网页上下文判断页面正在介绍、播放或讨论的具体动画系列。页面标题、结构化数据、作品简介比评论更可靠；评论可用于补充别名和线索，但评论里也可能提到其他作品。不要把集数、播放平台、清晰度、文章标题或评论者的泛称误认为作品名。只输出 JSON。"
        },
        {
          role: "user",
          content: `${JSON.stringify(promptPayload)}

输出格式：{"title":"作品主标题或null","alternateTitles":["别名"],"confidence":0到1,"reason":"简短依据"}。无法确定时 title 为 null。`
        }
      ]
    });
    const title = typeof parsed.title === "string" ? parsed.title.trim() : "";
    const alternateTitles = Array.isArray(parsed.alternateTitles) ? parsed.alternateTitles.filter((item) => typeof item === "string") : [];
    return {
      title: title || null,
      alternateTitles,
      confidence: Math.max(0, Math.min(1, Number(parsed.confidence) || 0)),
      reason: String(parsed.reason ?? "")
    };
  }

  // src/core/title-normalize.js
  var HTML_ENTITIES = {
    "&amp;": "&",
    "&apos;": "'",
    "&#39;": "'",
    "&quot;": '"',
    "&lt;": "<",
    "&gt;": ">",
    "&nbsp;": " "
  };
  var SITE_SUFFIXES = [
    /\s*[_|｜-]\s*番剧\s*[_|｜-]\s*bilibili\s*[_|｜-]\s*哔哩哔哩.*$/iu,
    /\s*[_|｜-]\s*哔哩哔哩\s*[_|｜-]\s*bilibili.*$/iu,
    /\s*[-_|｜]\s*(?:哔哩哔哩|bilibili|Bangumi|番组计划).*$/iu,
    /\s*[-_|｜]\s*(?:在线观看|免费观看|动漫|动画|番剧).*$/iu
  ];
  var NOISE_PATTERNS = [
    /[【[(（]\s*(?:独家|免费|高清|正版|完整版|在线观看|中文字幕|无修版)[^】\])）]*[】\])）]/giu,
    /(?:免费)?(?:高清)?(?:完整版)?在线观看/giu,
    /高清完整版/giu,
    /更新至\s*(?:第\s*)?\d+\s*(?:集|话|話|期)/giu,
    /全\s*\d+\s*(?:集|话|話)/giu
  ];
  var EPISODE_PATTERNS = [
    /\s*(?:第\s*)?\d+\s*(?:集|话|話|期)\s*$/iu,
    /\s*[-_ ]?S\d{1,2}E\d{1,3}\s*$/iu,
    /\s*[-_ ]?EP?\s*\d{1,4}\s*$/iu
  ];
  var SEPARATORS = /\s+[-–—|｜]\s+|\s*[|｜]\s*/u;
  var NOISE_ENTITY_TERM = "(?:[248]k|2160p|1080p|720p|480p|360p|uhd|fhd|hd|sd|bdrip|bd|dvdrip|dvd|web-?dl|webrip|hevc|avc|x264|x265|h264|h265|10bit|8bit|aac|flac|mp4|mkv|avi|hdr|sdr|60fps|120fps|超清|高清|标清|蓝光|原盘|高码|流畅|极速|臻彩|杜比|全集|合集|完结|已完结|连载中?|更新中|中字|中文字幕|双语|双语字幕|简中|繁中|简繁|内嵌|内封|外挂|无修版?|未删减版?|完整版|删减版|抢先版|国语|日语|粤语|配音|生肉|熟肉|官中|机翻|独家|免费|正版|在线观看|免费观看|第?(?:\\d+|[一二三四五六七八九十百]+)(?:集|话|話|期|季|部)|全(?:\\d+|[一二三四五六七八九十百]+)(?:集|话|話|期|季|部)|更新至(?:第)?(?:\\d+|[一二三四五六七八九十百]+)(?:集|话|話|期)|s\\d{1,2}e\\d{1,3}|ep?\\d{1,4})";
  var NOISE_ENTITY_REGEX = new RegExp(`^(?:${NOISE_ENTITY_TERM})+$`, "iu");
  function isNoiseEntity(token) {
    const value = String(token ?? "").trim();
    if (!value) {
      return true;
    }
    return NOISE_ENTITY_REGEX.test(value);
  }
  function extractTitleEntities(rawTitle) {
    const base = cleanDisplayTitle(rawTitle);
    if (!base) {
      return [];
    }
    const seen = /* @__PURE__ */ new Set();
    const entities = [];
    const tokens = base.replace(/[\p{P}\p{S}]+/gu, " ").split(/\s+/u);
    for (const token of tokens) {
      const cleaned = token.trim();
      const key = normalizeTitle(cleaned);
      if (!cleaned || key.length < 2 || isNoiseEntity(cleaned) || seen.has(key)) {
        continue;
      }
      seen.add(key);
      entities.push(cleaned);
    }
    return entities;
  }
  function replaceHtmlEntities(value) {
    return value.replace(
      /&(?:amp|apos|quot|lt|gt|nbsp|#39);/giu,
      (entity) => HTML_ENTITIES[entity.toLowerCase()] ?? entity
    );
  }
  function cleanDisplayTitle(rawTitle) {
    if (typeof rawTitle !== "string") {
      return "";
    }
    let title = replaceHtmlEntities(rawTitle).normalize("NFKC").replace(/\u00a0/g, " ").replace(/[\u200b-\u200d\u2060\ufeff]/g, "").replace(/\s+/g, " ").trim();
    for (const pattern of SITE_SUFFIXES) {
      title = title.replace(pattern, "");
    }
    for (const pattern of NOISE_PATTERNS) {
      title = title.replace(pattern, " ");
    }
    for (const pattern of EPISODE_PATTERNS) {
      title = title.replace(pattern, "");
    }
    return title.replace(/\s+/g, " ").replace(/^[\s\-–—_:：|｜]+|[\s\-–—_:：|｜]+$/g, "").trim();
  }
  function normalizeTitle(rawTitle) {
    return cleanDisplayTitle(rawTitle).toLocaleLowerCase().replace(/[\p{P}\s]+/gu, "").trim();
  }
  function extractTitleVariants(rawTitle, options = {}) {
    const maxVariants = options.maxVariants ?? 12;
    const base = cleanDisplayTitle(rawTitle);
    if (!base) {
      return [];
    }
    const variants = [];
    const add = (value) => {
      const cleaned = cleanDisplayTitle(value);
      const key = normalizeTitle(cleaned);
      if (cleaned && key && key.length >= 2 && !variants.some((item) => normalizeTitle(item) === key)) {
        variants.push(cleaned);
      }
    };
    add(base);
    const bracketMatches = base.matchAll(/[【[(（]([^】\])）]{2,80})[】\])）]/gu);
    for (const match of bracketMatches) {
      add(match[1]);
    }
    const leadingBracketSuffix = base.match(
      /^(?:[【[(（][^】\])）]{1,80}[】\])）]\s*)+(.+)$/u
    );
    if (leadingBracketSuffix?.[1]) {
      add(leadingBracketSuffix[1]);
    }
    for (const part of base.split(SEPARATORS)) {
      add(part);
    }
    const colonIndex = base.search(/[：:]/u);
    if (colonIndex > 1) {
      add(base.slice(0, colonIndex));
    }
    for (const entity of extractTitleEntities(base)) {
      add(entity);
    }
    return variants.slice(0, maxVariants);
  }
  function extractBilibiliIds(input) {
    const value = typeof input === "string" ? input : String(input?.url ?? "");
    let url;
    try {
      url = new URL(value, "https://www.bilibili.com");
    } catch {
      return {};
    }
    const mediaId = url.pathname.match(/\/bangumi\/media\/md(\d+)/iu)?.[1] ?? url.searchParams.get("media_id") ?? void 0;
    const episodeId = url.pathname.match(/\/bangumi\/play\/ep(\d+)/iu)?.[1] ?? url.searchParams.get("ep_id") ?? void 0;
    const seasonId = url.pathname.match(/\/bangumi\/play\/ss(\d+)/iu)?.[1] ?? url.searchParams.get("season_id") ?? void 0;
    return {
      ...mediaId ? { mediaId: String(mediaId) } : {},
      ...episodeId ? { episodeId: String(episodeId) } : {},
      ...seasonId ? { seasonId: String(seasonId) } : {}
    };
  }
  function uniqueByTitle(items) {
    const seen = /* @__PURE__ */ new Set();
    return items.filter((item) => {
      const key = normalizeTitle(item.title ?? "");
      if (!key || seen.has(key)) {
        return false;
      }
      seen.add(key);
      return true;
    });
  }

  // src/recognizers/page-context.js
  var MAX_TITLE_CANDIDATES = 24;
  var MENTION_PATTERNS = [
    /《([^》\n]{2,80})》/gu,
    /(?:番名|番剧名|作品名|动画名)[：:\s]*(?:是|叫|为)?\s*[「“"]([^」”"\n]{2,80})[」”"]/giu,
    /(?:番名|番剧名|作品名|动画名)[：:\s]*(?:是|叫|为)?\s*([^\s，。！？,；;]{2,50})/giu,
    /(?:这部|该部|本)(?:番|番剧|动画|作品)(?:就是|是|叫|名为)\s*[「“"]?([^」”"\n，。！？,；;]{2,50})/giu
  ];
  var GENERIC_MENTIONS = /* @__PURE__ */ new Set([
    "动画",
    "番剧",
    "本作",
    "作品",
    "这部番",
    "这个番"
  ]);
  var SCOUT_HOST_ID = "bangumi-scout-host";
  var ZERO_WIDTH_PATTERN = /[\u200B-\u200D\u2060\uFEFF]/gu;
  var REPLY_PREFIX_PATTERN = /^(?:回复\s*@[^\s:：@]{1,40}(?:\s*[:：]|\s+))+/u;
  var BRACKET_EMOJI_PATTERN = /\[[^\[\]\n]{1,20}\]/gu;
  var COMMENT_FLUFF_PATTERN = /^(?:打卡|前排|第一|第二|第三|沙发|板凳|地板|来了|来啦|签到|蹲|蹲一个|mark|插眼|好耶|awsl|yyds|nb|6+|233+|w+|哈+|呵+|嘿+|嘻+|草+|笑死|确实|赞|顶|up加油|支持|求更|催更|催更了|占楼|火前留名|留名|到此一游|先赞后看|三连|已三连|一键三连|冲|冲冲冲|泪目|好家伙|离谱|绝了|爱了|爱了爱了|期待|期待期待|完结撒花|撒花)$/iu;
  var PAGE_TEXT_BOILERPLATE_EXACT = /* @__PURE__ */ new Set([
    "回复",
    "点赞",
    "赞",
    "踩",
    "举报",
    "展开",
    "收起",
    "展开更多",
    "展开更多回复",
    "查看更多回复",
    "查看全部",
    "收起回复",
    "置顶",
    "热评",
    "按热度",
    "按时间",
    "最热",
    "最新",
    "评论",
    "全部评论",
    "UP主觉得很赞",
    "弹幕",
    "投币",
    "收藏",
    "转发",
    "分享",
    "关注",
    "已关注",
    "取消关注",
    "充电",
    "笔记",
    "听视频",
    "稍后再看",
    "相关推荐",
    "接下来播放",
    "自动连播",
    "弹幕列表",
    "选集",
    "正片",
    "预告",
    "发一条友善的评论",
    "发一条友善的弹幕见证当下",
    "发送",
    "发布",
    "登录",
    "注册",
    "立即登录",
    "登录后查看更多评论",
    "没有更多评论",
    "到底啦",
    "加载中",
    "加载中…",
    "加载中...",
    "未经作者授权，禁止转载",
    "更多",
    "详情",
    "简介"
  ]);
  var PAGE_TEXT_BOILERPLATE_PATTERNS = [
    /^共\s*\d+\s*条回复$/u,
    /^展开\s*\d+\s*条回复$/u,
    /^回复\s*\d+$/u,
    /^IP属地[：:].*$/iu,
    /^刚刚$/u,
    /^\d+\s*(?:秒|分钟|小时|天|周|个月|年)前$/u,
    /^\d{2,4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?$/u,
    /^\d{1,2}:\d{2}(?::\d{2})?$/u,
    /^\d+(?:\.\d+)?\s*[万亿wWkK]?\+?$/u,
    /^\d+(?:\.\d+)?\s*[万亿]?(?:次?播放|弹幕|点赞|投币|收藏|转发|评论|人正在看|追番|追剧|系列追番)$/u
  ];
  var LIGHT_DOM_COMMENT_SELECTORS = [
    ".reply-item .reply-content",
    ".comment-item .comment-content",
    ".bb-comment .con",
    "#comment .reply-content",
    "[class*='short-review'] [class*='content']",
    "[class*='review-item'] [class*='content']",
    ".commentList .comment",
    ".reply_content",
    ".short-content"
  ];
  var MAIN_TEXT_CONTAINER_SELECTORS = [
    "#mirror-vdcon",
    ".left-container",
    ".main-container",
    "main",
    "article"
  ];
  var SKIP_TEXT_TAGS = /* @__PURE__ */ new Set([
    "SCRIPT",
    "STYLE",
    "NOSCRIPT",
    "TEMPLATE",
    "SVG",
    "CANVAS",
    "IFRAME",
    "VIDEO",
    "AUDIO",
    "NAV",
    "HEADER",
    "FOOTER",
    "ASIDE",
    "BUTTON",
    "INPUT",
    "TEXTAREA",
    "SELECT",
    "OPTION",
    "FORM",
    "IMG"
  ]);
  var BLOCK_LEVEL_TAGS = /* @__PURE__ */ new Set([
    "ADDRESS",
    "ARTICLE",
    "ASIDE",
    "BLOCKQUOTE",
    "BR",
    "DD",
    "DIV",
    "DL",
    "DT",
    "FIELDSET",
    "FIGCAPTION",
    "FIGURE",
    "H1",
    "H2",
    "H3",
    "H4",
    "H5",
    "H6",
    "HR",
    "LI",
    "MAIN",
    "OL",
    "P",
    "PRE",
    "SECTION",
    "TABLE",
    "TR",
    "UL",
    "BILI-COMMENT-RENDERER",
    "BILI-COMMENT-REPLY-RENDERER",
    "BILI-COMMENT-THREAD-RENDERER",
    "BILI-RICH-TEXT"
  ]);
  var NOISY_CONTAINER_IDS = /* @__PURE__ */ new Set(["reco_list", "danmukuBox", "biliMainHeader"]);
  var NOISY_CONTAINER_CLASSES = /* @__PURE__ */ new Set([
    "right-container",
    "right-container-inner",
    "recommend-list-v1",
    "reco_list",
    "danmaku-box",
    "bpx-player-container",
    "bili-header",
    "video-toolbar-container",
    "arc_toolbar_report",
    "ad-report"
  ]);
  var NOISY_CONTAINER_SELECTOR = [
    ".right-container",
    ".right-container-inner",
    ".recommend-list-v1",
    ".reco_list",
    "#reco_list",
    "#danmukuBox",
    ".danmaku-box",
    ".bpx-player-container",
    ".bili-header",
    "#biliMainHeader",
    ".video-toolbar-container",
    ".arc_toolbar_report",
    ".ad-report",
    "[class*='recommend']",
    "[class*='toolbar']"
  ].join(",");
  var BILIBILI_COMMENT_ROOT_IDS = /* @__PURE__ */ new Set(["commentapp", "comment-module", "comment"]);
  function sliceByCodePoints(text, maxChars, options = {}) {
    const value = String(text ?? "");
    const limit = Math.max(0, Math.round(Number(maxChars) || 0));
    if (!value || limit <= 0) {
      return "";
    }
    const chars = [...value];
    if (chars.length <= limit) {
      return value;
    }
    if (options.ellipsis) {
      if (limit === 1) {
        return "…";
      }
      return `${chars.slice(0, limit - 1).join("").trimEnd()}…`;
    }
    return chars.slice(0, limit).join("");
  }
  function getTagName(node) {
    return typeof node?.tagName === "string" ? node.tagName.toUpperCase() : "";
  }
  function getChildList(node) {
    if (!node) {
      return [];
    }
    if (node.childNodes && node.childNodes.length > 0) {
      return Array.from(node.childNodes);
    }
    if (node.children && node.children.length > 0) {
      return Array.from(node.children);
    }
    return [];
  }
  function isHiddenOrScoutNode(node) {
    if (!node || typeof node !== "object") {
      return true;
    }
    if (node.id === SCOUT_HOST_ID) {
      return true;
    }
    if (node.hidden === true) {
      return true;
    }
    if (typeof node.getAttribute === "function") {
      const hiddenAttr = node.getAttribute("hidden");
      if (hiddenAttr !== null && hiddenAttr !== void 0) {
        return true;
      }
      if (node.getAttribute("aria-hidden") === "true") {
        return true;
      }
    }
    return false;
  }
  function isInsideScoutHost(node) {
    let current = node;
    let guard = 0;
    while (current && guard < 120) {
      if (current.id === SCOUT_HOST_ID) {
        return true;
      }
      current = current.parentElement ?? current.parentNode ?? current.host ?? null;
      guard += 1;
    }
    return false;
  }
  function isNoisyContainer(node) {
    if (!node || node.nodeType !== 1) {
      return false;
    }
    if (typeof node.id === "string" && NOISY_CONTAINER_IDS.has(node.id)) {
      return true;
    }
    const classText = typeof node.className === "string" ? node.className : "";
    if (classText) {
      const tokens = classText.split(/\s+/u).filter(Boolean);
      for (const token of tokens) {
        const lower = token.toLowerCase();
        if (NOISY_CONTAINER_CLASSES.has(token) || lower.includes("recommend") || lower.includes("toolbar")) {
          return true;
        }
      }
    }
    if (typeof node.matches === "function") {
      try {
        return Boolean(node.matches(NOISY_CONTAINER_SELECTOR));
      } catch {
        return false;
      }
    }
    return false;
  }
  function dedupeKey(text) {
    return normalizeTitle(text) || String(text ?? "").toLocaleLowerCase();
  }
  function hasSubstantiveChars(text, minCount = 2) {
    const substantive = String(text ?? "").replace(/[\p{P}\p{S}\p{Z}\d_]+/gu, "");
    return [...substantive].length >= minCount;
  }
  function cleanCommentText(rawText, maxLength = 240) {
    const collapsed = String(rawText ?? "").replace(ZERO_WIDTH_PATTERN, "").replace(/\s+/gu, " ").trim().replace(REPLY_PREFIX_PATTERN, "").trim();
    if (!collapsed) {
      return "";
    }
    const withoutEmoji = collapsed.replace(BRACKET_EMOJI_PATTERN, " ").replace(/\s+/gu, " ").trim();
    if (!withoutEmoji) {
      return "";
    }
    const compactProbe = withoutEmoji.replace(/[!！?？。，,、.~～…]+$/gu, "").trim();
    if (!compactProbe || COMMENT_FLUFF_PATTERN.test(compactProbe)) {
      return "";
    }
    if (!hasSubstantiveChars(compactProbe, 2)) {
      return "";
    }
    return sliceByCodePoints(collapsed, maxLength, { ellipsis: true });
  }
  function isBoilerplatePageLine(line) {
    if (PAGE_TEXT_BOILERPLATE_EXACT.has(line)) {
      return true;
    }
    for (const pattern of PAGE_TEXT_BOILERPLATE_PATTERNS) {
      if (pattern.test(line)) {
        return true;
      }
    }
    return !hasSubstantiveChars(line, 2);
  }
  function cleanPageText(rawText, maxChars = 2e3) {
    const budget = Math.max(0, Math.round(Number(maxChars) || 0));
    if (budget <= 0) {
      return "";
    }
    const normalized = String(rawText ?? "").replace(/\r\n?/gu, "\n").replace(ZERO_WIDTH_PATTERN, "");
    const seen = /* @__PURE__ */ new Set();
    const lines = [];
    for (const rawLine of normalized.split("\n")) {
      const line = rawLine.replace(/[ \t\f\v]+/gu, " ").trim();
      if (!line || isBoilerplatePageLine(line)) {
        continue;
      }
      const key = dedupeKey(line);
      if (!key || seen.has(key)) {
        continue;
      }
      seen.add(key);
      lines.push(line);
    }
    if (lines.length === 0) {
      return "";
    }
    return sliceByCodePoints(lines.join("\n"), budget, { ellipsis: true });
  }
  function extractRichText(element2) {
    if (!element2 || isHiddenOrScoutNode(element2)) {
      return "";
    }
    const root = element2.shadowRoot?.querySelector?.("#contents") ?? element2.shadowRoot ?? element2;
    const parts = [];
    const visited = /* @__PURE__ */ new WeakSet();
    const walk = (node) => {
      if (!node || typeof node !== "object") {
        return;
      }
      if (node.nodeType === 3) {
        if (node.nodeValue) {
          parts.push(node.nodeValue);
        }
        return;
      }
      if (visited.has(node)) {
        return;
      }
      visited.add(node);
      if (node.nodeType === 1) {
        if (isHiddenOrScoutNode(node)) {
          return;
        }
        const tag = getTagName(node);
        if (tag === "BR") {
          parts.push(" ");
          return;
        }
        if (SKIP_TEXT_TAGS.has(tag)) {
          return;
        }
      }
      if (node.shadowRoot) {
        walk(node.shadowRoot);
      }
      for (const child of getChildList(node)) {
        walk(child);
      }
    };
    walk(root);
    if (parts.length === 0 && typeof root.textContent === "string") {
      return root.textContent;
    }
    return parts.join("");
  }
  function findDirectBilibiliRichText(renderer, visitedRichTexts) {
    const queue = [];
    if (renderer.shadowRoot) {
      queue.push(renderer.shadowRoot);
    }
    queue.push(...getChildList(renderer));
    const seen = new WeakSet([renderer]);
    while (queue.length > 0) {
      const node = queue.shift();
      if (!node || typeof node !== "object" || seen.has(node)) {
        continue;
      }
      seen.add(node);
      if (node.nodeType === 1) {
        if (isHiddenOrScoutNode(node)) {
          continue;
        }
        const tag = getTagName(node);
        if (tag === "BILI-COMMENT-REPLIES-RENDERER" || tag === "BILI-COMMENT-REPLY-RENDERER" || tag === "BILI-COMMENT-RENDERER") {
          continue;
        }
        if (tag === "BILI-RICH-TEXT" && !visitedRichTexts.has(node)) {
          visitedRichTexts.add(node);
          return node;
        }
        if (SKIP_TEXT_TAGS.has(tag)) {
          continue;
        }
      }
      if (node.shadowRoot) {
        queue.push(node.shadowRoot);
      }
      for (const child of getChildList(node)) {
        queue.push(child);
      }
    }
    return null;
  }
  function isBilibiliCommentRoot(node) {
    if (!node || node.nodeType !== 1) {
      return false;
    }
    return getTagName(node) === "BILI-COMMENTS" || BILIBILI_COMMENT_ROOT_IDS.has(node.id);
  }
  function collectBilibiliShadowComments(root = typeof document !== "undefined" ? document : null, limit = 40) {
    const cap = Math.max(0, Math.round(Number(limit) || 0));
    if (!root || cap <= 0 || isInsideScoutHost(root)) {
      return [];
    }
    const containers = [];
    const seenContainers = /* @__PURE__ */ new WeakSet();
    const findVisited = /* @__PURE__ */ new WeakSet();
    const pushContainer = (node) => {
      if (!node || typeof node !== "object" || seenContainers.has(node) || isHiddenOrScoutNode(node)) {
        return;
      }
      seenContainers.add(node);
      containers.push(node);
    };
    const locateContainers = (node) => {
      if (!node || typeof node !== "object" || findVisited.has(node)) {
        return;
      }
      findVisited.add(node);
      if (node.nodeType === 1) {
        if (isHiddenOrScoutNode(node) || SKIP_TEXT_TAGS.has(getTagName(node))) {
          return;
        }
        if (isBilibiliCommentRoot(node)) {
          pushContainer(node);
          return;
        }
      }
      if (node.shadowRoot) {
        locateContainers(node.shadowRoot);
      }
      for (const child of getChildList(node)) {
        locateContainers(child);
      }
    };
    if (isBilibiliCommentRoot(root)) {
      pushContainer(root);
    } else {
      if (typeof root.querySelectorAll === "function") {
        for (const el of root.querySelectorAll("bili-comments, #commentapp, #comment-module, #comment")) {
          if (!isInsideScoutHost(el)) {
            pushContainer(el);
          }
        }
      }
      if (containers.length === 0) {
        locateContainers(root);
      }
    }
    if (containers.length === 0) {
      return [];
    }
    const primary = [];
    const replies = [];
    const visited = /* @__PURE__ */ new WeakSet();
    const visitedRichTexts = /* @__PURE__ */ new WeakSet();
    const maxRawCollect = cap * 3;
    const walk = (node, inReply) => {
      if (!node || typeof node !== "object" || visited.has(node)) {
        return;
      }
      if (primary.length >= cap && replies.length >= cap) {
        return;
      }
      if (primary.length + replies.length >= maxRawCollect) {
        return;
      }
      visited.add(node);
      let nextInReply = inReply;
      if (node.nodeType === 1) {
        if (isHiddenOrScoutNode(node) || SKIP_TEXT_TAGS.has(getTagName(node))) {
          return;
        }
        const tag = getTagName(node);
        if (tag === "BILI-COMMENT-REPLY-RENDERER" || tag === "BILI-COMMENT-REPLIES-RENDERER") {
          nextInReply = true;
        }
        if (tag === "BILI-COMMENT-RENDERER" || tag === "BILI-COMMENT-REPLY-RENDERER") {
          const richText = findDirectBilibiliRichText(node, visitedRichTexts);
          if (richText) {
            const cleaned = cleanCommentText(extractRichText(richText), 240);
            if (cleaned) {
              if (nextInReply) {
                if ([...cleaned].length >= 6) {
                  replies.push(cleaned);
                }
              } else {
                primary.push(cleaned);
              }
            }
          }
        }
      }
      if (node.shadowRoot) {
        walk(node.shadowRoot, nextInReply);
      }
      for (const child of getChildList(node)) {
        walk(child, nextInReply);
      }
    };
    for (const container of containers) {
      walk(container, false);
    }
    const seen = /* @__PURE__ */ new Set();
    const output = [];
    for (const entry of [...primary, ...replies]) {
      const key = dedupeKey(entry);
      if (!key || seen.has(key)) {
        continue;
      }
      seen.add(key);
      output.push(entry);
      if (output.length >= cap) {
        break;
      }
    }
    return output;
  }
  function collectLightDomComments(root, limit) {
    if (!root || typeof root.querySelectorAll !== "function" || limit <= 0) {
      return [];
    }
    const seen = /* @__PURE__ */ new Set();
    const output = [];
    for (const element2 of root.querySelectorAll(LIGHT_DOM_COMMENT_SELECTORS.join(","))) {
      if (isInsideScoutHost(element2) || isHiddenOrScoutNode(element2)) {
        continue;
      }
      const cleaned = cleanCommentText(textOf(element2), 240);
      const key = dedupeKey(cleaned);
      if (!cleaned || !key || seen.has(key)) {
        continue;
      }
      seen.add(key);
      output.push(cleaned);
      if (output.length >= limit) {
        break;
      }
    }
    return output;
  }
  function collectLivePageComments({
    root = typeof document !== "undefined" ? document : null,
    limit = 40
  } = {}) {
    const cap = Math.max(0, Math.round(Number(limit) || 0));
    if (!root || cap <= 0) {
      return [];
    }
    const merged = [
      ...collectBilibiliShadowComments(root, cap),
      ...collectLightDomComments(root, cap)
    ];
    const seen = /* @__PURE__ */ new Set();
    const output = [];
    for (const comment of merged) {
      const key = dedupeKey(comment);
      if (!comment || !key || seen.has(key)) {
        continue;
      }
      seen.add(key);
      output.push(comment);
      if (output.length >= cap) {
        break;
      }
    }
    return output;
  }
  function resolveMainTextRoot(explicitRoot) {
    if (explicitRoot) {
      return explicitRoot;
    }
    if (typeof document === "undefined") {
      return null;
    }
    for (const selector of MAIN_TEXT_CONTAINER_SELECTORS) {
      const matched = document.querySelector(selector);
      if (matched && !isInsideScoutHost(matched)) {
        return matched;
      }
    }
    return document.body ?? null;
  }
  function collectCleanedPageText(maxChars = 2e3, root = null) {
    const budget = Math.max(0, Math.round(Number(maxChars) || 0));
    if (budget <= 0) {
      return "";
    }
    const target = resolveMainTextRoot(root);
    if (!target || isInsideScoutHost(target)) {
      return "";
    }
    const rawLimit = Math.max(budget * 3, 1800);
    const chunks = [];
    let rawLength = 0;
    const visited = /* @__PURE__ */ new WeakSet();
    const pushChunk = (value) => {
      if (!value || rawLength >= rawLimit) {
        return;
      }
      chunks.push(value);
      rawLength += value.length;
    };
    const walk = (node) => {
      if (!node || typeof node !== "object" || rawLength >= rawLimit) {
        return;
      }
      if (node.nodeType === 3) {
        pushChunk(node.nodeValue ?? "");
        return;
      }
      if (visited.has(node)) {
        return;
      }
      visited.add(node);
      let isBlock = false;
      if (node.nodeType === 1) {
        if (isHiddenOrScoutNode(node) || isNoisyContainer(node)) {
          return;
        }
        const tag = getTagName(node);
        if (tag === "BR") {
          pushChunk("\n");
          return;
        }
        if (SKIP_TEXT_TAGS.has(tag)) {
          return;
        }
        isBlock = BLOCK_LEVEL_TAGS.has(tag);
        if (isBlock) {
          pushChunk("\n");
        }
      }
      if (node.shadowRoot) {
        walk(node.shadowRoot);
      }
      for (const child of getChildList(node)) {
        walk(child);
        if (rawLength >= rawLimit) {
          break;
        }
      }
      if (isBlock) {
        pushChunk("\n");
      }
    };
    walk(target);
    return cleanPageText(chunks.join(""), budget);
  }
  function textOf(element2) {
    return element2?.textContent?.replace(/\s+/g, " ").trim() ?? "";
  }
  function metaContent(...selectors) {
    for (const selector of selectors) {
      const element2 = document.querySelector(selector);
      const content = element2?.getAttribute("content")?.trim();
      if (content) {
        return content;
      }
    }
    return "";
  }
  function collectJsonLdValues() {
    const titles = [];
    const names = /* @__PURE__ */ new Set();
    for (const script of document.querySelectorAll(
      'script[type="application/ld+json"]'
    )) {
      try {
        const parsed = JSON.parse(script.textContent ?? "");
        const queue = Array.isArray(parsed) ? [...parsed] : Array.isArray(parsed?.["@graph"]) ? [...parsed["@graph"]] : [parsed];
        for (const node of queue) {
          if (!node || typeof node !== "object") {
            continue;
          }
          const types = Array.isArray(node["@type"]) ? node["@type"] : [node["@type"]];
          if (!types.some(
            (type) => /^(?:TVSeries|TVSeason|CreativeWork|Movie|VideoObject)$/u.test(
              String(type ?? "")
            )
          )) {
            continue;
          }
          for (const value of [
            node.name,
            node.alternateName,
            ...Array.isArray(node.alternateName) ? node.alternateName : []
          ]) {
            if (typeof value === "string") {
              const cleaned = cleanDisplayTitle(value);
              if (cleaned && !names.has(cleaned)) {
                names.add(cleaned);
                titles.push(cleaned);
              }
            }
          }
        }
      } catch {
      }
    }
    return titles.slice(0, 8);
  }
  function collectHeadingTitles() {
    return [...document.querySelectorAll("h1")].map((element2) => cleanDisplayTitle(textOf(element2))).filter(Boolean).slice(0, 4);
  }
  function collectSiteTitleSelectors() {
    const selectors = [
      ".media-title",
      ".bangumi-title",
      "[class*='media-title']",
      "[class*='bangumi-title']",
      "[class*='season-title']"
    ];
    return [...new Set(selectors)].flatMap((selector) => [...document.querySelectorAll(selector)]).map((element2) => cleanDisplayTitle(textOf(element2))).filter(Boolean).slice(0, 8);
  }
  function collectBreadcrumbText() {
    const element2 = document.querySelector("[class*='breadcrumb']") ?? document.querySelector("nav[aria-label*='breadcrumb' i]");
    return textOf(element2).slice(0, 300);
  }
  function collectPageExcerpt(maxChars) {
    const main = document.querySelector("main") ?? document.querySelector("article") ?? document.body;
    return textOf(main).slice(0, maxChars);
  }
  function collectTextBlocks(selectors, options = {}) {
    const minLength = options.minLength ?? 4;
    const maxLength = options.maxLength ?? 800;
    const limit = options.limit ?? 20;
    const seen = /* @__PURE__ */ new Set();
    const blocks = [];
    for (const element2 of document.querySelectorAll(selectors.join(","))) {
      const text = textOf(element2).slice(0, maxLength);
      const key = normalizeTitle(text);
      if (text.length < minLength || seen.has(key)) {
        continue;
      }
      seen.add(key);
      blocks.push(text);
      if (blocks.length >= limit) {
        break;
      }
    }
    return blocks;
  }
  function collectDocumentDescription() {
    return metaContent(
      'meta[name="description"]',
      'meta[property="og:description"]',
      'meta[name="twitter:description"]',
      '[itemprop="description"]'
    );
  }
  function collectSummary() {
    const siteSummary = collectTextBlocks(
      [
        "#v_desc",
        ".desc-info-text",
        ".basic-desc-info",
        ".video-desc",
        ".media-summary",
        ".bangumi-summary",
        ".summary-content",
        "[class*='media-intro']",
        "[class*='bangumi-intro']"
      ],
      { minLength: 8, maxLength: 1600, limit: 4 }
    );
    const description = collectDocumentDescription();
    return [...new Set([...siteSummary, description].filter(Boolean))].join("\n").slice(0, 2400);
  }
  function collectComments() {
    return collectLivePageComments({ limit: 24 });
  }
  function extractTitleMentions(texts) {
    const seen = /* @__PURE__ */ new Set();
    const mentions = [];
    for (const text of texts ?? []) {
      const value = String(text ?? "");
      for (const pattern of MENTION_PATTERNS) {
        pattern.lastIndex = 0;
        for (const match of value.matchAll(pattern)) {
          const title = cleanDisplayTitle(match[1]).replace(
            /^[《「“"']+|[》」”"']+$/gu,
            ""
          );
          const key = normalizeTitle(title);
          if (title.length < 2 || title.length > 80 || key.length < 2 || GENERIC_MENTIONS.has(title) || seen.has(key)) {
            continue;
          }
          seen.add(key);
          mentions.push(title);
        }
      }
    }
    return mentions.slice(0, 16);
  }
  function isBilibiliHost(hostname) {
    const host = String(hostname ?? "").toLocaleLowerCase();
    return host === "bilibili.com" || host.endsWith(".bilibili.com");
  }
  function numericId(value) {
    const id = String(value ?? "").trim();
    return /^\d+$/u.test(id) ? id : null;
  }
  function cookieUserId(cookie) {
    return String(cookie ?? "").match(/(?:^|;\s*)DedeUserID=(\d+)(?:;|$)/u)?.[1] ?? null;
  }
  function stateUserId(state) {
    return [
      state?.mid,
      state?.user?.mid,
      state?.userInfo?.mid,
      state?.profile?.mid,
      state?.space?.mid
    ].map(numericId).find(Boolean) ?? null;
  }
  function extractBilibiliFollowUid(input, options = {}) {
    let url;
    try {
      url = new URL(
        typeof input === "string" ? input : String(input?.url ?? globalThis.location?.href ?? ""),
        "https://www.bilibili.com"
      );
    } catch {
      return null;
    }
    if (!isBilibiliHost(url.hostname)) {
      return null;
    }
    const pathUid = url.pathname.match(/^\/(\d+)\/bangumi(?:\/|$)/u)?.[1];
    if (pathUid) {
      return pathUid;
    }
    if (!/^\/bangumi\/mine\/(?:follow|bangumi)(?:\/|$)/u.test(url.pathname)) {
      return null;
    }
    return cookieUserId(
      options.cookie ?? (typeof document === "undefined" ? "" : document.cookie)
    ) ?? stateUserId(
      options.initialState ?? (typeof globalThis === "undefined" ? null : globalThis.__INITIAL_STATE__)
    );
  }
  function detectPageKind(url) {
    if (isBilibiliHost(url.hostname)) {
      if (/^\/(?:\d+\/bangumi|bangumi\/mine\/(?:follow|bangumi))(?:\/|$)/iu.test(
        url.pathname
      )) {
        return "bilibili-follow";
      }
      if (/\/bangumi\/media\/md\d+/iu.test(url.pathname)) {
        return "bilibili-media";
      }
      if (/\/bangumi\/play\/(?:ep|ss)\d+/iu.test(url.pathname)) {
        return "bilibili-play";
      }
    }
    return "generic";
  }
  function createPageContext(options = {}) {
    const url = new URL(location.href);
    const maxExcerptChars = options.maxExcerptChars ?? 6e3;
    const summary = collectSummary();
    const comments = collectComments();
    const summaryMentions = extractTitleMentions([summary]);
    const commentMentions = extractTitleMentions(comments);
    return {
      url: location.href,
      host: url.hostname,
      path: url.pathname,
      pageKind: detectPageKind(url),
      documentTitle: cleanDisplayTitle(document.title),
      openGraphTitle: cleanDisplayTitle(
        metaContent(
          'meta[property="og:title"]',
          'meta[name="twitter:title"]',
          "title"
        )
      ),
      headings: collectHeadingTitles(),
      siteTitles: collectSiteTitleSelectors(),
      jsonLdTitles: collectJsonLdValues(),
      breadcrumb: collectBreadcrumbText(),
      excerpt: collectPageExcerpt(maxExcerptChars),
      summary,
      comments,
      summaryMentions,
      commentMentions,
      titleMentions: [.../* @__PURE__ */ new Set([...summaryMentions, ...commentMentions])],
      bilibiliIds: extractBilibiliIds(location.href),
      bilibiliFollowUid: extractBilibiliFollowUid(location.href)
    };
  }
  function extractTitleCandidates(context) {
    const sources = [
      {
        titles: context.jsonLdTitles,
        source: "regex:json-ld",
        confidence: 0.97
      },
      {
        titles: context.siteTitles,
        source: "regex:site-title",
        confidence: 0.93
      },
      {
        titles: [context.openGraphTitle],
        source: "regex:open-graph",
        confidence: 0.86
      },
      {
        titles: context.headings,
        source: "regex:heading",
        confidence: 0.82
      },
      {
        titles: [context.documentTitle],
        source: "regex:document-title",
        confidence: 0.74
      },
      {
        titles: context.summaryMentions,
        source: "regex:summary-mention",
        confidence: 0.7
      },
      {
        titles: context.commentMentions,
        source: "regex:comment-mention",
        confidence: 0.6
      },
      {
        titles: [...new Set(context.titleMentions)].filter(
          (title) => !context.summaryMentions.includes(title) && !context.commentMentions.includes(title)
        ),
        source: "regex:page-mention",
        confidence: 0.64
      },
      {
        titles: [context.breadcrumb],
        source: "regex:breadcrumb",
        confidence: 0.58
      },
      {
        titles: context.siteTitles.length ? [] : context.headings.length ? [] : [context.documentTitle],
        source: "regex:fallback",
        confidence: 0.5
      }
    ];
    const candidates = [];
    for (const source of sources) {
      for (const rawTitle of source.titles) {
        extractTitleVariants(rawTitle).forEach((title, variantIndex) => {
          candidates.push({
            title,
            source: source.source,
            rawTitle,
            confidence: Math.max(0.35, source.confidence - variantIndex * 0.07)
          });
        });
      }
    }
    return uniqueByTitle(candidates).sort((left, right) => right.confidence - left.confidence).slice(0, MAX_TITLE_CANDIDATES);
  }
  function collectBilibiliCards(limit = 100) {
    const cards = /* @__PURE__ */ new Map();
    const links = document.querySelectorAll(
      'a[href*="/bangumi/media/md"], a[href*="bangumi/media/md"]'
    );
    for (const link of links) {
      const match = link.getAttribute("href")?.match(/\/bangumi\/media\/md(\d+)/iu);
      const mediaId = match?.[1];
      if (!mediaId) {
        continue;
      }
      const container = link.closest(
        "li, article, [class*='card'], [class*='item'], [class*='cover']"
      );
      const titleNode = container?.querySelector(
        "h1, h2, h3, h4, [class*='title'], [title]"
      );
      const imageAlt = container?.querySelector("img[alt]")?.getAttribute("alt");
      const image = container?.querySelector("img");
      const title = cleanDisplayTitle(
        textOf(titleNode) || link.getAttribute("title") || imageAlt || textOf(link)
      ) || `Bilibili media ${mediaId}`;
      const existing = cards.get(mediaId);
      if (!existing || existing.title.startsWith("Bilibili media")) {
        cards.set(mediaId, {
          mediaId,
          title,
          coverUrl: image?.currentSrc || image?.getAttribute("src") || image?.getAttribute("data-src") || null,
          source: "bilibili-dom"
        });
      }
      if (cards.size >= limit) {
        break;
      }
    }
    return [...cards.values()];
  }

  // src/core/watching.js
  var WATCH_MODES = {
    ARCHIVED: "archived",
    WATCHING: "watching"
  };
  var MAX_WATCHED_EPISODE = 9999;
  var EPISODE_PAGE_SIZE = 24;
  var WATCHING_SHELF_PAGE_SIZE = 5;
  var WATCHING_SHELF_FILTERS = Object.freeze({
    ALL: "all",
    WATCHING: "watching",
    PLAN: "plan"
  });
  var DAY_MS = 24 * 60 * 60 * 1e3;
  var RECENT_AIRING_WINDOW_DAYS = 140;
  var ACTIVE_BROADCAST_WINDOW_DAYS = 400;
  var UPCOMING_WINDOW_DAYS = 60;
  function cleanString(value) {
    return String(value ?? "").trim();
  }
  function parseDateMs(value) {
    const text = cleanString(value);
    if (!text) {
      return null;
    }
    const timestamp2 = Date.parse(text);
    return Number.isFinite(timestamp2) ? timestamp2 : null;
  }
  function normalizeWatchMode(value, fallback = null) {
    return value === WATCH_MODES.WATCHING || value === WATCH_MODES.ARCHIVED ? value : fallback;
  }
  function isActiveRecord(record) {
    return Boolean(record && !cleanString(record.deletedAt));
  }
  function hasNumericRating(record) {
    const rating = record?.rating;
    if (rating === null || rating === void 0 || cleanString(rating) === "") {
      return false;
    }
    const numeric = Number(rating);
    return Number.isFinite(numeric) && numeric >= 0 && numeric <= 10;
  }
  function sanitizeWatchedEpisode(value, fallback = null) {
    if (value === null || value === void 0 || cleanString(value) === "") {
      return fallback;
    }
    const numeric = Number(value);
    if (!Number.isInteger(numeric) || numeric < 0 || numeric > MAX_WATCHED_EPISODE) {
      return fallback;
    }
    return numeric;
  }
  function sanitizeTotalEpisodes(value) {
    if (value === null || value === void 0 || cleanString(value) === "") {
      return null;
    }
    const numeric = Number(value);
    if (!Number.isInteger(numeric) || numeric < 1 || numeric > MAX_WATCHED_EPISODE) {
      return null;
    }
    return numeric;
  }
  function extractItemTotalEpisodes(item) {
    if (!item || typeof item !== "object") {
      return null;
    }
    return sanitizeTotalEpisodes(item.totalEpisodes) ?? sanitizeTotalEpisodes(item.total_episodes) ?? sanitizeTotalEpisodes(item.eps) ?? sanitizeTotalEpisodes(item.episodes);
  }
  function parseWatchedEpisodeInput(value) {
    if (value === null || value === void 0 || cleanString(value) === "") {
      return null;
    }
    const raw = cleanString(value);
    if (!/^\d+$/u.test(raw)) {
      throw new Error(`追番集数必须是 0 到 ${MAX_WATCHED_EPISODE} 的整数`);
    }
    const numeric = Number.parseInt(raw, 10);
    if (!Number.isInteger(numeric) || numeric < 0 || numeric > MAX_WATCHED_EPISODE) {
      throw new Error(`追番集数必须是 0 到 ${MAX_WATCHED_EPISODE} 的整数`);
    }
    return numeric;
  }
  function formatWatchedEpisode(value) {
    const episode = sanitizeWatchedEpisode(value);
    if (episode === null) {
      return "未记录";
    }
    if (episode === 0) {
      return "待看";
    }
    return `第 ${episode} 集`;
  }
  function formatWatchedEpisodeProgress(value, totalEpisodes = null) {
    const episode = sanitizeWatchedEpisode(value);
    const total = sanitizeTotalEpisodes(totalEpisodes);
    if (episode === null) {
      return total ? `未记录 / 共 ${total} 集` : "未记录";
    }
    if (episode === 0) {
      return total ? `待看 · 共 ${total} 集` : "待看";
    }
    return total ? `第 ${episode} / ${total} 集` : `第 ${episode} 集`;
  }
  function resolveLatestWatchableEpisode({
    airedEpisodes = null,
    totalEpisodes = null,
    isCompleted = false,
    isEnded = false
  } = {}) {
    const aired = sanitizeWatchedEpisode(airedEpisodes, null);
    const total = sanitizeTotalEpisodes(totalEpisodes);
    const finished = Boolean(isCompleted || isEnded);
    if (aired !== null && aired > 0) {
      return {
        episode: aired,
        status: finished || total !== null && aired >= total ? "completed" : "aired"
      };
    }
    if (aired === 0 && !finished) {
      return { episode: null, status: "unreleased" };
    }
    if (finished && total !== null) {
      return { episode: total, status: "completed" };
    }
    return { episode: null, status: "unknown" };
  }
  function episodePageForValue(episode, pageSize = EPISODE_PAGE_SIZE) {
    const size = Math.max(
      1,
      Math.min(100, Math.trunc(Number(pageSize) || EPISODE_PAGE_SIZE))
    );
    const value = sanitizeWatchedEpisode(episode, null);
    if (value === null || value <= 0) {
      return 0;
    }
    return Math.floor((value - 1) / size);
  }
  function buildEpisodePageModel({
    totalEpisodes = null,
    selectedEpisode = null,
    page = 0,
    pageSize = EPISODE_PAGE_SIZE
  } = {}) {
    const size = Math.max(
      1,
      Math.min(100, Math.trunc(Number(pageSize) || EPISODE_PAGE_SIZE))
    );
    const knownTotal = sanitizeTotalEpisodes(totalEpisodes);
    const selected = sanitizeWatchedEpisode(selectedEpisode, null);
    const maxEpisode = knownTotal !== null ? Math.min(MAX_WATCHED_EPISODE, Math.max(knownTotal, selected ?? 0)) : MAX_WATCHED_EPISODE;
    const totalPages = Math.max(1, Math.ceil(maxEpisode / size));
    const requestedPage = Math.trunc(Number(page) || 0);
    const currentPage = Math.max(0, Math.min(totalPages - 1, requestedPage));
    const start = currentPage * size + 1;
    const end = Math.min(maxEpisode, start + size - 1);
    const episodes = [];
    for (let number = start; number <= end; number += 1) {
      episodes.push(number);
    }
    const showPagination = knownTotal === null || totalPages > 1;
    const visiblePageCount = knownTotal !== null ? totalPages : Math.min(totalPages, Math.max(currentPage + 5, 8));
    const ranges = [];
    if (showPagination) {
      for (let index = 0; index < visiblePageCount; index += 1) {
        const rangeStart = index * size + 1;
        const rangeEnd = Math.min(maxEpisode, rangeStart + size - 1);
        ranges.push({
          page: index,
          start: rangeStart,
          end: rangeEnd,
          label: `${rangeStart}-${rangeEnd}`
        });
      }
    }
    return {
      knownTotal,
      maxEpisode,
      pageSize: size,
      currentPage,
      totalPages,
      start,
      end,
      episodes,
      showPagination,
      hasPrev: currentPage > 0,
      hasNext: currentPage < totalPages - 1,
      ranges
    };
  }
  function inferWatchMode(item, options = {}) {
    if (!item || typeof item !== "object") {
      return {
        mode: WATCH_MODES.ARCHIVED,
        reason: "默认按追完归档处理"
      };
    }
    const nowDate = options.now instanceof Date ? options.now : new Date(options.now ?? Date.now());
    const nowMs = Number.isFinite(nowDate.getTime()) ? nowDate.getTime() : Date.now();
    const type = cleanString(item.type).toLocaleLowerCase();
    const beginMs = parseDateMs(item.begin ?? item.season?.begin);
    const endMs = parseDateMs(item.end ?? item.season?.end);
    const hasBroadcast = Boolean(cleanString(item.broadcast));
    if (type === "movie") {
      if (beginMs !== null && beginMs > nowMs && (beginMs - nowMs) / DAY_MS <= UPCOMING_WINDOW_DAYS) {
        return {
          mode: WATCH_MODES.WATCHING,
          reason: "即将上映新片"
        };
      }
      return {
        mode: WATCH_MODES.ARCHIVED,
        reason: "剧场版默认按归档处理"
      };
    }
    if (endMs !== null) {
      if (endMs < nowMs) {
        return {
          mode: WATCH_MODES.ARCHIVED,
          reason: "索引显示已完结"
        };
      }
      if (beginMs === null || beginMs <= nowMs) {
        return {
          mode: WATCH_MODES.WATCHING,
          reason: "索引显示正在连载"
        };
      }
      if ((beginMs - nowMs) / DAY_MS <= UPCOMING_WINDOW_DAYS) {
        return {
          mode: WATCH_MODES.WATCHING,
          reason: "即将开播新番"
        };
      }
      return {
        mode: WATCH_MODES.ARCHIVED,
        reason: "尚未进入当季开播窗口"
      };
    }
    if (beginMs !== null) {
      const ageDays = (nowMs - beginMs) / DAY_MS;
      if (ageDays < 0 && Math.abs(ageDays) <= UPCOMING_WINDOW_DAYS) {
        return {
          mode: WATCH_MODES.WATCHING,
          reason: "即将开播新番"
        };
      }
      if (ageDays >= 0 && ageDays <= RECENT_AIRING_WINDOW_DAYS) {
        return {
          mode: WATCH_MODES.WATCHING,
          reason: "近期开播新番"
        };
      }
      if (hasBroadcast && ageDays > RECENT_AIRING_WINDOW_DAYS && ageDays <= ACTIVE_BROADCAST_WINDOW_DAYS) {
        return {
          mode: WATCH_MODES.WATCHING,
          reason: "索引显示近期连载中"
        };
      }
      return {
        mode: WATCH_MODES.ARCHIVED,
        reason: "非近期新番，默认归档"
      };
    }
    const year = Number(item.year ?? item.season?.year);
    if (Number.isInteger(year) && year >= 1900 && year <= 2200) {
      const currentYear = new Date(nowMs).getUTCFullYear();
      if (year >= currentYear) {
        return {
          mode: WATCH_MODES.WATCHING,
          reason: "当年作品，默认在追"
        };
      }
      return {
        mode: WATCH_MODES.ARCHIVED,
        reason: "往年作品，默认归档"
      };
    }
    return {
      mode: WATCH_MODES.ARCHIVED,
      reason: "缺少开播日期，默认归档"
    };
  }
  function isDraftAlreadyArchived(draft, storedRecord = null) {
    if (!draft || typeof draft !== "object") {
      return false;
    }
    if (normalizeWatchMode(draft.remoteSource, null) === WATCH_MODES.ARCHIVED) {
      return true;
    }
    if (storedRecord && typeof storedRecord === "object" && storedRecord.syncedFromRemote === true && normalizeWatchMode(storedRecord.remoteSource, null) === WATCH_MODES.ARCHIVED) {
      return true;
    }
    return false;
  }
  function isInitialOpenDraft(draft, storedRecord = null) {
    if (!draft || typeof draft !== "object") {
      return false;
    }
    if (isDraftAlreadyArchived(draft, storedRecord)) {
      return false;
    }
    const isWatchingDraft = normalizeWatchMode(draft.mode, null) === WATCH_MODES.WATCHING || normalizeWatchMode(draft.remoteSource, null) === WATCH_MODES.WATCHING || normalizeWatchMode(storedRecord?.mode, null) === WATCH_MODES.WATCHING || normalizeWatchMode(storedRecord?.remoteSource, null) === WATCH_MODES.WATCHING;
    if (isWatchingDraft) {
      return true;
    }
    if (storedRecord && typeof storedRecord === "object") {
      return storedRecord.syncedFromRemote !== true;
    }
    return draft.syncedFromRemote !== true;
  }
  function filterWatchingShelfRecords(records, filter = WATCHING_SHELF_FILTERS.ALL) {
    if (!Array.isArray(records) || records.length === 0) {
      return [];
    }
    if (filter === WATCHING_SHELF_FILTERS.PLAN) {
      return records.filter((record) => record?.watchedEpisode === 0);
    }
    if (filter === WATCHING_SHELF_FILTERS.WATCHING) {
      return records.filter((record) => record?.watchedEpisode !== 0);
    }
    return records;
  }
  function buildCompactPageTokens(currentPage, totalPages) {
    if (totalPages <= 5) {
      return Array.from({ length: totalPages }, (_, index) => index);
    }
    const tokens = [0];
    let windowStart = Math.max(1, currentPage - 1);
    let windowEnd = Math.min(totalPages - 2, currentPage + 1);
    if (currentPage <= 2) {
      windowStart = 1;
      windowEnd = 3;
    } else if (currentPage >= totalPages - 3) {
      windowStart = totalPages - 4;
      windowEnd = totalPages - 2;
    }
    if (windowStart > 1) {
      tokens.push("ellipsis");
    }
    for (let pageIndex = windowStart; pageIndex <= windowEnd; pageIndex += 1) {
      tokens.push(pageIndex);
    }
    if (windowEnd < totalPages - 2) {
      tokens.push("ellipsis");
    }
    tokens.push(totalPages - 1);
    return tokens;
  }
  function buildWatchingShelfPageModel(records, { page = 0, pageSize = WATCHING_SHELF_PAGE_SIZE } = {}) {
    const list = Array.isArray(records) ? records : [];
    const size = Math.max(
      1,
      Math.min(50, Math.trunc(Number(pageSize) || WATCHING_SHELF_PAGE_SIZE))
    );
    const totalItems = list.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / size));
    const requestedPage = Math.trunc(Number(page) || 0);
    const currentPage = Math.max(0, Math.min(totalPages - 1, requestedPage));
    const offset = currentPage * size;
    const items = list.slice(offset, offset + size);
    const start = totalItems === 0 ? 0 : offset + 1;
    const end = totalItems === 0 ? 0 : offset + items.length;
    return {
      items,
      totalItems,
      pageSize: size,
      currentPage,
      totalPages,
      start,
      end,
      showPagination: totalPages > 1,
      hasPrev: currentPage > 0,
      hasNext: currentPage < totalPages - 1,
      pageTokens: totalPages > 1 ? buildCompactPageTokens(currentPage, totalPages) : []
    };
  }
  function normalizeWatchingShelfRecords(records) {
    if (!Array.isArray(records)) {
      return [];
    }
    const seen = /* @__PURE__ */ new Set();
    const normalized = [];
    for (const record of records) {
      if (!isActiveRecord(record)) {
        continue;
      }
      const id = cleanString(record.id);
      const matchedTitle = cleanString(record?.match?.matchedTitle);
      const title = cleanString(record.title) || matchedTitle;
      if (!id || !title || seen.has(id)) {
        continue;
      }
      seen.add(id);
      const ext = record.externalIds && typeof record.externalIds === "object" ? record.externalIds : {};
      const externalIds = {};
      for (const key of ["bangumi", "bilibiliSeason", "bilibiliMedia", "anilist", "mal"]) {
        const value = cleanString(ext[key]);
        if (value) {
          externalIds[key] = value;
        }
      }
      const rating = hasNumericRating(record) ? Math.round(Number(record.rating) * 10) / 10 : null;
      const season = record.season && typeof record.season === "object" ? {
        ...cleanString(record.season.key) ? { key: cleanString(record.season.key) } : {},
        ...cleanString(record.season.label) ? { label: cleanString(record.season.label) } : {},
        ...cleanString(record.season.begin) ? { begin: cleanString(record.season.begin) } : {},
        ...cleanString(record.season.end) ? { end: cleanString(record.season.end) } : {},
        ...Number.isInteger(Number(record.season.year)) ? { year: Number(record.season.year) } : {}
      } : null;
      normalized.push({
        id,
        title,
        matchedTitle: matchedTitle || null,
        watchedEpisode: sanitizeWatchedEpisode(record.watchedEpisode, null),
        rating,
        review: String(record.review ?? "").slice(0, 2e4),
        coverUrl: cleanString(record.coverUrl) || null,
        externalIds,
        season: season && Object.keys(season).length ? season : null,
        updatedAt: cleanString(record.updatedAt || record.createdAt)
      });
    }
    normalized.sort(
      (left, right) => (parseDateMs(right.updatedAt) ?? 0) - (parseDateMs(left.updatedAt) ?? 0)
    );
    return normalized;
  }
  function resolveWatchingRepoConfig(config) {
    if (!config || typeof config !== "object" || !config.enabled) {
      return null;
    }
    const fullName = cleanString(config.urls?.fullName);
    const contentsUrl = cleanString(config.urls?.contentsUrl);
    if (!fullName || !contentsUrl) {
      return null;
    }
    const branch = cleanString(config.branch) || "main";
    return {
      config,
      repoKey: `${fullName}@${branch}`
    };
  }
  function normalizeComparableRating(value) {
    if (value === null || value === void 0 || String(value).trim() === "") {
      return null;
    }
    const numeric = Number(value);
    return Number.isFinite(numeric) && numeric >= 0 && numeric <= 10 ? Math.round(numeric * 10) / 10 : null;
  }
  function matchesRemoteRecordContent(localRecord, remoteRecord, remoteSource = WATCH_MODES.ARCHIVED) {
    if (!localRecord || !remoteRecord) {
      return false;
    }
    const sameRating = normalizeComparableRating(localRecord.rating) === normalizeComparableRating(remoteRecord.rating);
    const sameReview = String(localRecord.review ?? "").trim() === String(remoteRecord.review ?? "").trim();
    if (normalizeWatchMode(remoteSource, WATCH_MODES.ARCHIVED) === WATCH_MODES.ARCHIVED) {
      return sameRating && sameReview;
    }
    const sameEpisode = sanitizeWatchedEpisode(localRecord.watchedEpisode, null) === sanitizeWatchedEpisode(remoteRecord.watchedEpisode, null);
    return sameRating && sameReview && sameEpisode;
  }

  // src/core/review-ai.js
  var MIN_AI_REVIEW_PAGE_CONTEXT_CHARS = 200;
  var MAX_AI_REVIEW_PAGE_CONTEXT_CHARS = 12e3;
  var DEFAULT_AI_REVIEW_PAGE_CONTEXT_CHARS = 2e3;
  var MAX_AI_REVIEW_COMMENTS = 40;
  var COMMENT_BUDGET_SHARE_WHEN_COMBINED = 0.6;
  var MIN_TRUNCATED_COMMENT_CHARS = 18;
  var REVIEW_AI_MODES = Object.freeze({
    SUGGEST: "suggest",
    POLISH: "polish"
  });
  var REVIEW_AI_STYLES = Object.freeze({
    NATURAL: "natural",
    CONCISE: "concise",
    LITERARY: "literary",
    CRITICAL: "critical"
  });
  var REVIEW_AI_LENGTHS = Object.freeze({
    SHORT: "short",
    MEDIUM: "medium",
    LONG: "long"
  });
  var REVIEW_AI_STYLE_OPTIONS = Object.freeze([
    Object.freeze({
      id: REVIEW_AI_STYLES.NATURAL,
      label: "自然口语",
      guidance: "语气自然口语，像真实观众看完随手记下的短评，不端着、不客套"
    }),
    Object.freeze({
      id: REVIEW_AI_STYLES.CONCISE,
      label: "简短直白",
      guidance: "表达直白利落，少形容词、直奔核心感受"
    }),
    Object.freeze({
      id: REVIEW_AI_STYLES.LITERARY,
      label: "细腻书面",
      guidance: "用词偏细腻书面、有一点情绪余韵，但保持克制不矫情"
    }),
    Object.freeze({
      id: REVIEW_AI_STYLES.CRITICAL,
      label: "理性锐评",
      guidance: "偏重叙事、演出或节奏判断，观点明确克制，不情绪化吹捧"
    })
  ]);
  var REVIEW_AI_LENGTH_OPTIONS = Object.freeze([
    Object.freeze({
      id: REVIEW_AI_LENGTHS.SHORT,
      label: "短句精简（约 15–40 字）",
      shortLabel: "短句精简",
      guidance: "严格控制字数，每条约 15–40 个汉字，一句话点透即可，不要写成多句段落",
      polishGuidance: "严格保持简短，尽量贴近或短于原句字数（优先约 15–50 字），不要扩写成小作文"
    }),
    Object.freeze({
      id: REVIEW_AI_LENGTHS.MEDIUM,
      label: "适中短评（约 40–80 字）",
      shortLabel: "适中短评",
      guidance: "每条控制在约 40–80 个汉字，1–2 句话说清印象，不要啰嗦铺垫",
      polishGuidance: "保持紧凑短评篇幅（约 40–80 字），理顺衔接即可，不要大幅拉长"
    }),
    Object.freeze({
      id: REVIEW_AI_LENGTHS.LONG,
      label: "稍作展开（约 80–130 字）",
      shortLabel: "稍作展开",
      guidance: "每条控制在约 80–130 个汉字，2–3 句话兼顾亮点与保留点，避免空话",
      polishGuidance: "可在忠实原意前提下顺滑补足过渡，整体控制在约 80–130 字，避免空洞堆砌"
    })
  ]);
  var POLISH_QUICK_TWEAKS = Object.freeze([
    "更简短",
    "更口语",
    "更有文采",
    "更客观"
  ]);
  var AI_REVIEW_PLACEHOLDERS = Object.freeze([
    "{title}",
    "{season}",
    "{aliases}",
    "{progress}",
    "{rating}",
    "{summary}",
    "{characters}",
    "{actors}",
    "{staff}",
    "{tags}",
    "{comments}",
    "{pageText}",
    "{draft}",
    "{tweak}",
    "{style}",
    "{length}",
    "{count}",
    "{requirements}",
    "{extraInstruction}"
  ]);
  var DEFAULT_AI_REVIEW_SYSTEM_PROMPT = "你是克制的个人番剧短评助手。请用简短、自然、具体的中文协助用户起草或润色番剧短评。字数务必精简、不要啰嗦，也不要擅自扩写成小作文；少用“神作/天花板/视觉盛宴/扣人心弦/不容错过”等空洞套话，不使用 Markdown、序号或表情符号。涉及角色、声优或制作人员时须严格以提供的资料为准，未提供的不要编造。只输出合法 JSON。";
  var DEFAULT_AI_REVIEW_CONFIG = Object.freeze({
    enabled: true,
    autoSummarize: false,
    autoGenerateOnOpen: true,
    showSummary: true,
    style: REVIEW_AI_STYLES.NATURAL,
    length: REVIEW_AI_LENGTHS.SHORT,
    suggestionCount: 3,
    includeLexicon: true,
    includePageComments: true,
    includePageText: false,
    maxPageContextChars: DEFAULT_AI_REVIEW_PAGE_CONTEXT_CHARS,
    avoidSpoilers: true,
    extraInstruction: "",
    systemPrompt: "",
    suggestTemplate: "",
    polishTemplate: ""
  });
  var SUGGEST_JSON_CONTRACT = '仅输出合法 JSON，格式：{"summary":"一句话看点总结（不超过35字，无需总结时留空字符串）","suggestions":[{"angle":"2到6字角度标签","text":"简短评价正文"}]}';
  var POLISH_JSON_CONTRACT = '仅输出合法 JSON，格式：{"revisions":[{"label":"2到6字版本标签","text":"润色后的短评正文","note":"不超过14字的改动说明"}]}';
  function normalizePromptText2(value, maxLength) {
    const normalized = String(value ?? "").replace(/\r\n?/gu, "\n").trim();
    if (!normalized) {
      return "";
    }
    const chars = [...normalized];
    return chars.length > maxLength ? chars.slice(0, maxLength).join("").trim() : normalized;
  }
  function cleanSingleLine(value, maxLength = 120) {
    const normalized = String(value ?? "").replace(/\s+/gu, " ").trim();
    if (!normalized) {
      return "";
    }
    const chars = [...normalized];
    return chars.length > maxLength ? `${chars.slice(0, maxLength).join("").trim()}…` : normalized;
  }
  function clampSuggestionCount(value) {
    const number = Number(value);
    if (!Number.isFinite(number)) {
      return DEFAULT_AI_REVIEW_CONFIG.suggestionCount;
    }
    return Math.min(5, Math.max(2, Math.round(number)));
  }
  function clampPageContextChars(value) {
    const number = Number(value);
    if (!Number.isFinite(number) || number <= 0) {
      return DEFAULT_AI_REVIEW_PAGE_CONTEXT_CHARS;
    }
    return Math.min(
      MAX_AI_REVIEW_PAGE_CONTEXT_CHARS,
      Math.max(MIN_AI_REVIEW_PAGE_CONTEXT_CHARS, Math.round(number))
    );
  }
  function codePointLength(value) {
    return [...String(value ?? "")].length;
  }
  function contextDedupeKey(value) {
    const text = String(value ?? "").trim();
    return normalizeTitle(text) || text.toLocaleLowerCase();
  }
  function packCommentsToBudget(rawComments, budget, maxCount = MAX_AI_REVIEW_COMMENTS) {
    if (budget <= 0 || maxCount <= 0) {
      return { comments: [], chars: 0 };
    }
    const seen = /* @__PURE__ */ new Set();
    const comments = [];
    let usedChars = 0;
    for (const raw of Array.isArray(rawComments) ? rawComments : []) {
      const cleaned = cleanCommentText(raw, 240);
      const key = contextDedupeKey(cleaned);
      if (!cleaned || !key || seen.has(key)) {
        continue;
      }
      seen.add(key);
      const length = codePointLength(cleaned);
      if (usedChars + length <= budget) {
        comments.push(cleaned);
        usedChars += length;
      } else {
        const remaining = budget - usedChars;
        if (remaining >= MIN_TRUNCATED_COMMENT_CHARS) {
          const clipped = sliceByCodePoints(cleaned, remaining, { ellipsis: true });
          if (clipped) {
            comments.push(clipped);
            usedChars += codePointLength(clipped);
          }
        }
        break;
      }
      if (comments.length >= maxCount) {
        break;
      }
    }
    return { comments, chars: usedChars };
  }
  function deduplicatePageTextAgainstComments(cleanedPageText, comments, budget) {
    if (!cleanedPageText || budget <= 0) {
      return { pageText: "", chars: 0 };
    }
    const commentKeySet = /* @__PURE__ */ new Set();
    const commentKeyList = [];
    for (const comment of comments) {
      const key = contextDedupeKey(comment.replace(/…$/u, ""));
      if (key && !commentKeySet.has(key)) {
        commentKeySet.add(key);
        commentKeyList.push(key);
      }
    }
    const keptLines = [];
    for (const line of cleanedPageText.split("\n")) {
      const key = contextDedupeKey(line);
      if (!key) {
        continue;
      }
      if (commentKeySet.has(key)) {
        continue;
      }
      const overlapsComment = commentKeyList.some(
        (commentKey) => key.length >= 8 && commentKey.includes(key) || commentKey.length >= 10 && key.includes(commentKey) && key.length <= commentKey.length + 24
      );
      if (overlapsComment) {
        continue;
      }
      keptLines.push(line);
    }
    if (keptLines.length === 0) {
      return { pageText: "", chars: 0 };
    }
    const pageText = sliceByCodePoints(keptLines.join("\n"), budget, { ellipsis: true });
    return { pageText, chars: codePointLength(pageText) };
  }
  function summarizeReviewAiContext(snapshot) {
    const commentCount = Array.isArray(snapshot?.comments) ? snapshot.comments.length : 0;
    const commentChars = Number.isFinite(Number(snapshot?.commentChars)) ? Math.max(0, Math.round(Number(snapshot.commentChars))) : Array.isArray(snapshot?.comments) ? snapshot.comments.reduce((sum, entry) => sum + codePointLength(entry), 0) : 0;
    const pageTextChars = Number.isFinite(Number(snapshot?.pageTextChars)) ? Math.max(0, Math.round(Number(snapshot.pageTextChars))) : codePointLength(snapshot?.pageText ?? "");
    return {
      commentCount,
      commentChars,
      pageTextChars,
      totalChars: commentChars + pageTextChars
    };
  }
  function normalizeAiReviewConfig(value) {
    const input = value && typeof value === "object" ? value : {};
    const boolOrDefault = (key) => input[key] === void 0 ? DEFAULT_AI_REVIEW_CONFIG[key] : Boolean(input[key]);
    const style = Object.values(REVIEW_AI_STYLES).includes(input.style) ? input.style : DEFAULT_AI_REVIEW_CONFIG.style;
    const length = Object.values(REVIEW_AI_LENGTHS).includes(input.length) ? input.length : DEFAULT_AI_REVIEW_CONFIG.length;
    return {
      enabled: boolOrDefault("enabled"),
      autoSummarize: boolOrDefault("autoSummarize"),
      autoGenerateOnOpen: boolOrDefault("autoGenerateOnOpen"),
      showSummary: boolOrDefault("showSummary"),
      style,
      length,
      suggestionCount: clampSuggestionCount(input.suggestionCount),
      includeLexicon: boolOrDefault("includeLexicon"),
      includePageComments: boolOrDefault("includePageComments"),
      includePageText: boolOrDefault("includePageText"),
      maxPageContextChars: clampPageContextChars(input.maxPageContextChars),
      avoidSpoilers: boolOrDefault("avoidSpoilers"),
      extraInstruction: normalizePromptText2(input.extraInstruction, 400),
      systemPrompt: normalizePromptText2(input.systemPrompt, 1600),
      suggestTemplate: normalizePromptText2(input.suggestTemplate, 2e3),
      polishTemplate: normalizePromptText2(input.polishTemplate, 2e3)
    };
  }
  function getStyleOption(styleId) {
    return REVIEW_AI_STYLE_OPTIONS.find((option2) => option2.id === styleId) ?? REVIEW_AI_STYLE_OPTIONS[0];
  }
  function getLengthOption(lengthId) {
    return REVIEW_AI_LENGTH_OPTIONS.find((option2) => option2.id === lengthId) ?? REVIEW_AI_LENGTH_OPTIONS[0];
  }
  function hasAiReviewApiKey(settings) {
    return Boolean(String(settings?.ai?.apiKey ?? "").trim());
  }
  function isAiReviewReady(settings) {
    return Boolean(settings?.aiReview?.enabled && hasAiReviewApiKey(settings));
  }
  function uniqueTexts(values, limit, maxLength = 40) {
    const seen = /* @__PURE__ */ new Set();
    const output = [];
    for (const raw of Array.isArray(values) ? values : []) {
      const text = cleanSingleLine(raw, maxLength);
      if (!text) {
        continue;
      }
      const key = text.toLocaleLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      output.push(text);
      if (output.length >= limit) {
        break;
      }
    }
    return output;
  }
  function formatReviewProgressLabel({
    mode = WATCH_MODES.ARCHIVED,
    watchedEpisode = null,
    totalEpisodes = null
  } = {}) {
    const ep = Number.isInteger(watchedEpisode) && watchedEpisode >= 0 ? watchedEpisode : null;
    const total = Number.isInteger(totalEpisodes) && totalEpisodes > 0 ? totalEpisodes : null;
    if (mode === WATCH_MODES.WATCHING) {
      if (ep === 0) {
        return "待看（第 0 集，尚未开播或未开始看）";
      }
      if (ep !== null) {
        return total !== null ? `正在追（已看到第 ${ep} / ${total} 集）` : `正在追（已看到第 ${ep} 集）`;
      }
      return "正在追";
    }
    return total !== null ? `已看完（共 ${total} 集）` : "已看完";
  }
  function buildReviewAiContextSnapshot(item, options = {}) {
    const title = cleanSingleLine(
      options.displayTitle || item?.titleZh || item?.title || "",
      100
    );
    const season = cleanSingleLine(options.season || "", 32);
    const aliases = uniqueTexts(
      [
        item?.title,
        item?.titleZh,
        ...Array.isArray(item?.aliases) ? item.aliases : [],
        ...Array.isArray(options.extraTitles) ? options.extraTitles : []
      ].filter((entry) => cleanSingleLine(entry, 100) !== title),
      4,
      60
    );
    const mode = options.mode === WATCH_MODES.WATCHING ? WATCH_MODES.WATCHING : WATCH_MODES.ARCHIVED;
    const watchedEpisode = Number.isInteger(options.watchedEpisode) && options.watchedEpisode >= 0 ? options.watchedEpisode : null;
    const totalEpisodes = Number.isInteger(options.totalEpisodes) && options.totalEpisodes > 0 ? options.totalEpisodes : null;
    const rating = hasNumericRating({ rating: options.rating }) ? Number(options.rating) : null;
    const lexicon = options.lexicon && typeof options.lexicon === "object" ? options.lexicon : null;
    const summary = cleanSingleLine(
      options.summary || lexicon?.summary || "",
      320
    );
    const characters = uniqueTexts(
      (lexicon?.characters ?? []).map((entry) => entry?.text ?? entry),
      8,
      30
    );
    const actors = uniqueTexts(
      (lexicon?.actors ?? []).map((entry) => entry?.text ?? entry),
      6,
      30
    );
    const staff = uniqueTexts(
      (lexicon?.staff ?? []).map((entry) => {
        const name = cleanSingleLine(entry?.text ?? entry, 26);
        const role = cleanSingleLine(entry?.role ?? "", 18);
        return name && role ? `${role}:${name}` : name;
      }),
      6,
      46
    );
    const tags = uniqueTexts(
      (lexicon?.tags ?? []).map((entry) => entry?.text ?? entry),
      10,
      24
    );
    const includePageComments = options.includePageComments === void 0 ? true : Boolean(options.includePageComments);
    const includePageText = options.includePageText === void 0 ? Boolean(options.pageText) : Boolean(options.includePageText);
    const maxPageContextChars = clampPageContextChars(options.maxPageContextChars);
    const preCleanedPageText = includePageText ? cleanPageText(options.pageText ?? "", maxPageContextChars * 2) : "";
    const commentBudget = !includePageComments ? 0 : preCleanedPageText ? Math.round(maxPageContextChars * COMMENT_BUDGET_SHARE_WHEN_COMBINED) : maxPageContextChars;
    const packedComments = packCommentsToBudget(options.comments, commentBudget);
    const pageTextBudget = includePageText ? Math.max(0, maxPageContextChars - packedComments.chars) : 0;
    const packedPageText = deduplicatePageTextAgainstComments(
      preCleanedPageText,
      packedComments.comments,
      pageTextBudget
    );
    return {
      title,
      season,
      aliases,
      mode,
      watchedEpisode,
      totalEpisodes,
      progressLabel: formatReviewProgressLabel({
        mode,
        watchedEpisode,
        totalEpisodes
      }),
      rating,
      ratingLabel: rating !== null ? `${rating} / 10` : "暂未评分",
      summary,
      characters,
      actors,
      staff,
      tags,
      comments: packedComments.comments,
      pageText: packedPageText.pageText,
      commentCount: packedComments.comments.length,
      commentChars: packedComments.chars,
      pageTextChars: packedPageText.chars,
      pageContextChars: packedComments.chars + packedPageText.chars,
      maxPageContextChars
    };
  }
  function renderTemplate(template, tokens) {
    return String(template ?? "").replace(
      /\{([a-zA-Z]+)\}/gu,
      (match, key) => Object.prototype.hasOwnProperty.call(tokens, key) ? tokens[key] : match
    ).replace(/\n{3,}/gu, "\n\n").trim();
  }
  function buildContextLines(snapshot, config) {
    const lines = [];
    const titleLine = snapshot.season ? `${snapshot.title || "未命名作品"}（${snapshot.season}）` : snapshot.title || "未命名作品";
    lines.push(`作品：${titleLine}`);
    if (snapshot.aliases.length > 0) {
      lines.push(`别名：${snapshot.aliases.join(" / ")}`);
    }
    lines.push(`进度：${snapshot.progressLabel}`);
    lines.push(`我的评分：${snapshot.ratingLabel}`);
    if (config.includeLexicon) {
      if (snapshot.summary) {
        lines.push(`简介：${snapshot.summary}`);
      }
      if (snapshot.characters.length > 0) {
        lines.push(`主要角色：${snapshot.characters.join("、")}`);
      }
      if (snapshot.actors.length > 0) {
        lines.push(`声优：${snapshot.actors.join("、")}`);
      }
      if (snapshot.staff.length > 0) {
        lines.push(`核心制作：${snapshot.staff.join("、")}`);
      }
      if (snapshot.tags.length > 0) {
        lines.push(`标签：${snapshot.tags.join("、")}`);
      }
    } else if (snapshot.summary) {
      lines.push(`简介：${snapshot.summary}`);
    }
    if (config.includePageComments && snapshot.comments.length > 0) {
      lines.push(
        `页面短评氛围参考（仅供把握讨论点，勿照搬）：
${snapshot.comments.map((comment) => `- ${comment}`).join("\n")}`
      );
    }
    if (config.includePageText && snapshot.pageText) {
      lines.push(
        `页面正文与讨论摘录（已清洗，仅供把握语境，勿照搬）：
${snapshot.pageText}`
      );
    }
    return lines;
  }
  function buildTemplateTokens(snapshot, config, extra = {}) {
    const styleOption = getStyleOption(config.style);
    const lengthOption = getLengthOption(config.length);
    return {
      title: snapshot.title,
      season: snapshot.season,
      aliases: snapshot.aliases.join(" / "),
      progress: snapshot.progressLabel,
      rating: snapshot.ratingLabel,
      summary: snapshot.summary,
      characters: config.includeLexicon ? snapshot.characters.join("、") : "",
      actors: config.includeLexicon ? snapshot.actors.join("、") : "",
      staff: config.includeLexicon ? snapshot.staff.join("、") : "",
      tags: config.includeLexicon ? snapshot.tags.join("、") : "",
      comments: config.includePageComments && snapshot.comments.length > 0 ? snapshot.comments.join("；") : "",
      pageText: config.includePageText && snapshot.pageText ? snapshot.pageText : "",
      draft: String(extra.draft ?? ""),
      tweak: String(extra.tweak ?? ""),
      style: `${styleOption.label}（${styleOption.guidance}）`,
      length: `${lengthOption.label}（${extra.forPolish ? lengthOption.polishGuidance : lengthOption.guidance}）`,
      count: String(config.suggestionCount),
      requirements: String(extra.requirements ?? ""),
      extraInstruction: config.extraInstruction
    };
  }
  function ratingToneRule(rating, mode) {
    if (mode === WATCH_MODES.WATCHING && rating === null) {
      return "尚未评分且未看完，候选短评请偏向阶段性观感、初印象或观望期待，不要假装已经看完结局。";
    }
    if (rating === null) {
      return "尚未评分，候选短评请覆盖不同角度（例如整体印象、制作/角色亮点、克制的保留意见），方便我按真实感受选用。";
    }
    if (rating >= 8.5) {
      return `评分偏高（${rating}/10），语气整体肯定但保持具体、克制，避免浮夸吹捧。`;
    }
    if (rating >= 6.5) {
      return `评分中上（${rating}/10），突出喜欢的点，也可以顺带保留一点小遗憾或挑人之处。`;
    }
    if (rating >= 4.5) {
      return `评分中等偏保守（${rating}/10），客观平衡地写清亮点与不足。`;
    }
    return `评分偏低（${rating}/10），克制、直接地说出劝退点或不及预期之处，避免人身攻击。`;
  }
  function buildSuggestPrompt(settings, contextSnapshot) {
    const config = normalizeAiReviewConfig(settings?.aiReview);
    const styleOption = getStyleOption(config.style);
    const lengthOption = getLengthOption(config.length);
    const requirements = [
      config.showSummary ? "先用 summary 给出 1 句不超过 35 字的极简看点/印象总结。" : 'summary 字段请直接返回空字符串 ""。',
      `给出 ${config.suggestionCount} 条彼此角度不同的候选短评，适合直接填入个人番剧记录。`,
      `字数要求：${lengthOption.guidance}。宁短勿长，绝不凑字数。`,
      `表达风格：${styleOption.label}，${styleOption.guidance}。`,
      ratingToneRule(contextSnapshot.rating, contextSnapshot.mode),
      config.avoidSpoilers ? contextSnapshot.mode === WATCH_MODES.WATCHING ? "严格防剧透：绝对不要提及当前观看进度之后的剧情、反转或结局。" : "尽量避免剧透核心反转与结局细节。" : "",
      config.extraInstruction ? `补充偏好：${config.extraInstruction}` : ""
    ].filter(Boolean);
    const numberedRequirements = requirements.map((line, index) => `${index + 1}. ${line}`).join("\n");
    const system = config.systemPrompt || DEFAULT_AI_REVIEW_SYSTEM_PROMPT;
    const user = config.suggestTemplate ? `${renderTemplate(
      config.suggestTemplate,
      buildTemplateTokens(contextSnapshot, config, {
        requirements: numberedRequirements
      })
    )}

${SUGGEST_JSON_CONTRACT}` : `${buildContextLines(contextSnapshot, config).join("\n")}

请帮我生成初始化参考短评：
${numberedRequirements}

${SUGGEST_JSON_CONTRACT}`;
    return { system, user };
  }
  function buildPolishPrompt(settings, contextSnapshot, options = {}) {
    const draft = normalizePromptText2(options.draft, 2e3);
    if (!draft) {
      throw new Error("请先输入一点评价内容再润色");
    }
    const tweak = normalizePromptText2(options.tweak, 200);
    const config = normalizeAiReviewConfig(settings?.aiReview);
    const styleOption = getStyleOption(config.style);
    const lengthOption = getLengthOption(config.length);
    const wantsExpand = config.length === REVIEW_AI_LENGTHS.LONG || /展开|丰富|详细|扩写|多写/u.test(tweak);
    const variantRule = wantsExpand ? "给出 2 个润色版本：第 1 个标签为「贴近原意」（只修顺语病与停顿，忠实保留语气和篇幅），第 2 个标签为「略作丰满」（在绝不编造新剧情或相反立场的前提下补顺表达）。" : "给出 2 个润色版本：第 1 个标签为「贴近原意」（尽量保留我的措辞与语气，仅修顺语病、错别字与标点，不要拉长字数），第 2 个标签为「更精炼」（进一步压缩冗词，更短更利落）。";
    const requirements = [
      "严格忠实于我的原始立场、情绪与事实，不要编造我没提到的剧情、角色或评价态度。",
      variantRule,
      `字数要求：${lengthOption.polishGuidance}。默认不要把短句拉长。`,
      `表达风格：${styleOption.label}，${styleOption.guidance}。`,
      "若我把已知作品、角色、声优或制作人员名字写错/简写，可在不改变语气的前提下顺手修正。",
      config.avoidSpoilers ? "不要额外补充剧透性的后续剧情细节。" : "",
      tweak ? `本次额外微调要求（优先满足）：${tweak}` : "",
      config.extraInstruction ? `补充偏好：${config.extraInstruction}` : ""
    ].filter(Boolean);
    const numberedRequirements = requirements.map((line, index) => `${index + 1}. ${line}`).join("\n");
    const system = config.systemPrompt || DEFAULT_AI_REVIEW_SYSTEM_PROMPT;
    const user = config.polishTemplate ? `${renderTemplate(
      config.polishTemplate,
      buildTemplateTokens(contextSnapshot, config, {
        draft,
        tweak,
        forPolish: true,
        requirements: numberedRequirements
      })
    )}

${POLISH_JSON_CONTRACT}` : `${buildContextLines(contextSnapshot, config).join("\n")}

我的原始评价：
${draft}

润色要求：
${numberedRequirements}

${POLISH_JSON_CONTRACT}`;
    return { system, user };
  }
  function cleanReviewBody(value) {
    return String(value ?? "").replace(/\r\n?/gu, "\n").replace(/\n{3,}/gu, "\n\n").trim();
  }
  function parseSuggestResponse(parsed, maxCount = 5) {
    const limit = clampSuggestionCount(maxCount);
    const summary = cleanSingleLine(parsed?.summary ?? "", 80);
    const rawList = Array.isArray(parsed?.suggestions) ? parsed.suggestions : Array.isArray(parsed?.items) ? parsed.items : [];
    const seen = /* @__PURE__ */ new Set();
    const suggestions = [];
    for (const entry of rawList) {
      const text = cleanReviewBody(
        typeof entry === "string" ? entry : entry?.text ?? entry?.review ?? ""
      );
      if (!text) {
        continue;
      }
      const key = text.toLocaleLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      const angle = cleanSingleLine(
        typeof entry === "string" ? "" : entry?.angle ?? entry?.label ?? "",
        14
      ) || `角度 ${suggestions.length + 1}`;
      suggestions.push({ angle, text });
      if (suggestions.length >= limit) {
        break;
      }
    }
    if (suggestions.length === 0) {
      throw new Error("DeepSeek 未返回可用的参考评价");
    }
    return { summary, suggestions };
  }
  function parsePolishResponse(parsed) {
    const rawList = Array.isArray(parsed?.revisions) ? parsed.revisions : Array.isArray(parsed?.versions) ? parsed.versions : [];
    const seen = /* @__PURE__ */ new Set();
    const revisions = [];
    for (const entry of rawList) {
      const text = cleanReviewBody(
        typeof entry === "string" ? entry : entry?.text ?? entry?.review ?? ""
      );
      if (!text) {
        continue;
      }
      const key = text.toLocaleLowerCase();
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      const label = cleanSingleLine(
        typeof entry === "string" ? "" : entry?.label ?? entry?.style ?? "",
        14
      ) || (revisions.length === 0 ? "贴近原意" : `版本 ${revisions.length + 1}`);
      const note = cleanSingleLine(
        typeof entry === "string" ? "" : entry?.note ?? entry?.reason ?? "",
        32
      );
      revisions.push({ label, text, note });
      if (revisions.length >= 3) {
        break;
      }
    }
    if (revisions.length === 0 && typeof parsed?.text === "string") {
      const text = cleanReviewBody(parsed.text);
      if (text) {
        revisions.push({ label: "润色结果", text, note: "" });
      }
    }
    if (revisions.length === 0) {
      throw new Error("DeepSeek 未返回可用的润色结果");
    }
    return { revisions };
  }
  function applyAiReviewText(currentText, candidateText, mode = "replace") {
    const previousValue = String(currentText ?? "");
    const insertion = cleanReviewBody(candidateText);
    if (!insertion) {
      return {
        value: previousValue,
        cursor: previousValue.length,
        previousValue
      };
    }
    if (mode !== "append") {
      return {
        value: insertion,
        cursor: insertion.length,
        previousValue
      };
    }
    const base = previousValue.replace(/\s+$/u, "");
    if (!base) {
      return {
        value: insertion,
        cursor: insertion.length,
        previousValue
      };
    }
    const separator = base.includes("\n") ? "\n" : /[。！？!?…；;，,、]$/u.test(base) ? "" : "。";
    const value = `${base}${separator}${insertion}`;
    return {
      value,
      cursor: value.length,
      previousValue
    };
  }
  function hashPromptFingerprint(value) {
    const text = String(value ?? "");
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
  }
  async function generateReviewSuggestionsWithDeepSeek(settings, contextSnapshot, options = {}) {
    const config = normalizeAiReviewConfig(settings?.aiReview);
    if (!config.enabled) {
      throw new Error("AI 评价尚未启用");
    }
    const prompt = buildSuggestPrompt({ ...settings, aiReview: config }, contextSnapshot);
    const parsed = await requestDeepSeekJson(settings, {
      requestJsonImpl: options.requestJsonImpl,
      temperature: 0.65,
      maxTokens: 520,
      timeout: 3e4,
      messages: [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user }
      ]
    });
    return parseSuggestResponse(parsed, config.suggestionCount);
  }
  async function polishReviewWithDeepSeek(settings, contextSnapshot, input = {}, options = {}) {
    const config = normalizeAiReviewConfig(settings?.aiReview);
    if (!config.enabled) {
      throw new Error("AI 评价尚未启用");
    }
    const prompt = buildPolishPrompt(
      { ...settings, aiReview: config },
      contextSnapshot,
      input
    );
    const parsed = await requestDeepSeekJson(settings, {
      requestJsonImpl: options.requestJsonImpl,
      temperature: 0.45,
      maxTokens: 480,
      timeout: 3e4,
      messages: [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user }
      ]
    });
    return parsePolishResponse(parsed);
  }

  // src/core/settings.js
  var SETTINGS_KEY = "bangumi-scout.settings.v1";
  var INDEX_SOURCES = Object.freeze({
    BANGUMI_DATA: "bangumi-data",
    CUSTOM: "custom"
  });
  var UPDATE_FREQUENCIES = Object.freeze({
    STARTUP: "startup",
    DAILY: "daily",
    WEEKLY: "weekly",
    MANUAL: "manual"
  });
  var DEFAULT_SETTINGS = Object.freeze({
    index: {
      enabled: true,
      source: INDEX_SOURCES.BANGUMI_DATA,
      customIndexUrl: "",
      updateFrequency: UPDATE_FREQUENCIES.DAILY
    },
    matching: {
      fuzzyThreshold: 0.42,
      useRegexCandidates: true,
      autoAiThreshold: 0.62
    },
    ai: {
      enabled: false,
      autoFallback: false,
      apiKey: "",
      baseUrl: "https://api.deepseek.com",
      model: "deepseek-chat",
      maxContextChars: 6e3
    },
    aiReview: {
      ...DEFAULT_AI_REVIEW_CONFIG
    },
    github: {
      enabled: false,
      repositoryUrl: "",
      token: "",
      branch: "main",
      lastSyncedAt: ""
    },
    mangaPrompt: {
      ...DEFAULT_MANGA_PROMPT_CONFIG
    },
    ui: {
      launcherVisible: true,
      panelWidth: 420,
      panelHeight: 680
    }
  });
  function clone(value) {
    return JSON.parse(JSON.stringify(value));
  }
  function mergeSettings(base, incoming) {
    const result = clone(base);
    if (!incoming || typeof incoming !== "object") {
      return result;
    }
    for (const section of Object.keys(result)) {
      if (incoming[section] && typeof incoming[section] === "object" && !Array.isArray(incoming[section])) {
        Object.assign(result[section], incoming[section]);
      }
    }
    return sanitizeSettings(result);
  }
  function sanitizeSettings(input) {
    const settings = mergeRawDefaults(input);
    settings.index.enabled = Boolean(settings.index.enabled);
    settings.index.source = Object.values(INDEX_SOURCES).includes(
      settings.index.source
    ) ? settings.index.source : INDEX_SOURCES.BANGUMI_DATA;
    settings.index.customIndexUrl = String(
      settings.index.customIndexUrl ?? ""
    ).trim();
    settings.index.updateFrequency = Object.values(UPDATE_FREQUENCIES).includes(
      settings.index.updateFrequency
    ) ? settings.index.updateFrequency : UPDATE_FREQUENCIES.DAILY;
    settings.matching.fuzzyThreshold = clampNumber(
      settings.matching.fuzzyThreshold,
      0.15,
      0.8,
      0.42
    );
    settings.matching.useRegexCandidates = Boolean(
      settings.matching.useRegexCandidates
    );
    settings.matching.autoAiThreshold = clampNumber(
      settings.matching.autoAiThreshold,
      0.3,
      0.95,
      0.62
    );
    settings.ai.enabled = Boolean(settings.ai.enabled);
    settings.ai.autoFallback = Boolean(settings.ai.autoFallback);
    settings.ai.apiKey = String(settings.ai.apiKey ?? "").trim();
    settings.ai.baseUrl = String(settings.ai.baseUrl ?? "").trim() || "https://api.deepseek.com";
    settings.ai.model = String(settings.ai.model ?? "").trim() || "deepseek-chat";
    settings.ai.maxContextChars = Math.round(
      clampNumber(settings.ai.maxContextChars, 1e3, 16e3, 6e3)
    );
    settings.aiReview = normalizeAiReviewConfig(settings.aiReview);
    settings.github.enabled = Boolean(settings.github.enabled);
    settings.github.repositoryUrl = String(
      settings.github.repositoryUrl ?? ""
    ).trim();
    settings.github.token = String(settings.github.token ?? "").trim();
    settings.github.branch = String(settings.github.branch ?? "").trim() || "main";
    settings.github.lastSyncedAt = String(
      settings.github.lastSyncedAt ?? ""
    ).trim();
    settings.mangaPrompt = normalizeMangaPromptConfig(settings.mangaPrompt);
    settings.ui.launcherVisible = Boolean(settings.ui.launcherVisible);
    settings.ui.panelWidth = Math.round(
      clampNumber(settings.ui.panelWidth, 340, 1100, 420)
    );
    settings.ui.panelHeight = Math.round(
      clampNumber(settings.ui.panelHeight, 420, 1e3, 680)
    );
    return settings;
  }
  function mergeRawDefaults(input) {
    const result = clone(DEFAULT_SETTINGS);
    if (!input || typeof input !== "object") {
      return result;
    }
    for (const section of Object.keys(result)) {
      if (input[section] && typeof input[section] === "object") {
        Object.assign(result[section], input[section]);
      }
    }
    return result;
  }
  function clampNumber(value, min, max, fallback) {
    const number = Number(value);
    if (!Number.isFinite(number)) {
      return fallback;
    }
    return Math.min(max, Math.max(min, number));
  }
  function rawGet(key, fallback) {
    if (typeof GM_getValue === "function") {
      return GM_getValue(key, fallback);
    }
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  }
  function rawSet(key, value) {
    if (typeof GM_setValue === "function") {
      GM_setValue(key, value);
      return;
    }
    try {
      localStorage.setItem(key, value);
    } catch {
    }
  }
  function loadSettings() {
    const stored = rawGet(SETTINGS_KEY, "");
    if (!stored) {
      return clone(DEFAULT_SETTINGS);
    }
    try {
      const parsed = typeof stored === "string" ? JSON.parse(stored) : stored;
      return mergeSettings(DEFAULT_SETTINGS, parsed);
    } catch {
      return clone(DEFAULT_SETTINGS);
    }
  }
  function createSettingsStore() {
    let value = loadSettings();
    const listeners = /* @__PURE__ */ new Set();
    function notify() {
      for (const listener of listeners) {
        listener(clone(value));
      }
    }
    return {
      get() {
        return clone(value);
      },
      update(patch) {
        value = mergeSettings(value, patch);
        rawSet(SETTINGS_KEY, JSON.stringify(value));
        notify();
        return clone(value);
      },
      reset() {
        value = clone(DEFAULT_SETTINGS);
        rawSet(SETTINGS_KEY, JSON.stringify(value));
        notify();
        return clone(value);
      },
      subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
      }
    };
  }

  // src/core/site-allowlist.js
  var ENABLED_SITE_DOMAINS = Object.freeze([
    "bilibili.com",
    "bilibili.tv",
    "bangumi.tv",
    "bgm.tv",
    "acfun.cn",
    "iqiyi.com",
    "iq.com",
    "v.qq.com",
    "youku.com",
    "mgtv.com",
    "tv.sohu.com",
    "pptv.com",
    "1905.com",
    "le.com",
    "douban.com",
    "imdb.com",
    "themoviedb.org",
    "thetvdb.com",
    "myanimelist.net",
    "anilist.co",
    "anidb.net",
    "annict.com",
    "filmarks.com",
    "kitsu.app",
    "shikimori.one",
    "simkl.com",
    "trakt.tv",
    "crunchyroll.com",
    "netflix.com",
    "primevideo.com",
    "disneyplus.com",
    "hulu.com",
    "hulu.jp",
    "max.com",
    "hbomax.com",
    "tv.apple.com",
    "viki.com",
    "wetv.vip",
    "viu.com",
    "ani.gamer.com.tw",
    "nicovideo.jp",
    "abema.tv",
    "unext.jp",
    "animestore.docomo.ne.jp"
  ]);
  var SITE_MODES = Object.freeze({
    FLOATING: "floating",
    PASSIVE: "passive"
  });
  function normalizedHostname(value) {
    return String(value ?? "").trim().toLocaleLowerCase().replace(/\.$/u, "");
  }
  function isEnabledSite(input) {
    let url;
    try {
      url = input instanceof URL ? input : new URL(String(input ?? ""));
    } catch {
      return false;
    }
    if (!["http:", "https:"].includes(url.protocol)) {
      return false;
    }
    const hostname = normalizedHostname(url.hostname);
    return ENABLED_SITE_DOMAINS.some(
      (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
    );
  }
  function siteModeForUrl(input) {
    return isEnabledSite(input) ? SITE_MODES.FLOATING : SITE_MODES.PASSIVE;
  }

  // src/core/personal-records.js
  var RECORDS_KEY = "bangumi-scout.personal-records.v1";
  function sanitizeModeSource(value) {
    return value === "auto" || value === "manual" || value === "remote" ? value : null;
  }
  function rawGet2(key, fallback) {
    if (typeof GM_getValue === "function") {
      return GM_getValue(key, fallback);
    }
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  }
  function rawSet2(key, value) {
    if (typeof GM_setValue === "function") {
      GM_setValue(key, value);
      return;
    }
    try {
      localStorage.setItem(key, value);
    } catch {
    }
  }
  function loadRecords() {
    const stored = rawGet2(RECORDS_KEY, "");
    if (!stored) {
      return {};
    }
    try {
      const parsed = typeof stored === "string" ? JSON.parse(stored) : stored;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  function sanitizeRecord(record) {
    const rawRating = record?.rating;
    const rating = rawRating === null || rawRating === void 0 || String(rawRating).trim() === "" ? NaN : Number(rawRating);
    return {
      rating: Number.isFinite(rating) && rating >= 0 && rating <= 10 ? Math.round(rating * 10) / 10 : null,
      review: String(record?.review ?? "").slice(0, 2e4),
      mode: normalizeWatchMode(record?.mode, null),
      modeSource: sanitizeModeSource(record?.modeSource),
      watchedEpisode: sanitizeWatchedEpisode(record?.watchedEpisode, null),
      remoteSource: normalizeWatchMode(record?.remoteSource, null),
      syncedFromRemote: Boolean(record?.syncedFromRemote),
      updatedAt: String(record?.updatedAt ?? "")
    };
  }
  function createPersonalRecordStore() {
    let records = loadRecords();
    function persist() {
      try {
        rawSet2(RECORDS_KEY, JSON.stringify(records));
        return true;
      } catch {
        return false;
      }
    }
    return {
      get(itemId) {
        return sanitizeRecord(records[String(itemId ?? "")]);
      },
      save(itemId, record, options = {}) {
        const key = String(itemId ?? "");
        if (!key) {
          return null;
        }
        const requestedTimestamp = String(record?.updatedAt ?? "");
        const preservedTimestamp = options.preserveUpdatedAt && Number.isFinite(Date.parse(requestedTimestamp)) ? new Date(requestedTimestamp).toISOString() : null;
        const next = {
          ...sanitizeRecord(record),
          updatedAt: preservedTimestamp ?? (/* @__PURE__ */ new Date()).toISOString()
        };
        records = { ...records, [key]: next };
        persist();
        return next;
      },
      remove(itemId) {
        const key = String(itemId ?? "");
        if (!key || !Object.hasOwn(records, key)) {
          return false;
        }
        const next = { ...records };
        delete next[key];
        records = next;
        persist();
        return true;
      }
    };
  }

  // src/core/recognition-cache.js
  var CACHE_KEY = "bangumi-scout.recognition-drafts.v1";
  function sanitizeModeSource2(value) {
    return value === "auto" || value === "manual" || value === "remote" ? value : null;
  }
  var MAX_DRAFTS = 20;
  function rawGet3(key, fallback) {
    if (typeof GM_getValue === "function") {
      return GM_getValue(key, fallback);
    }
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  }
  function rawSet3(key, value) {
    if (typeof GM_setValue === "function") {
      GM_setValue(key, value);
      return;
    }
    try {
      localStorage.setItem(key, value);
    } catch {
    }
  }
  function pageKey(pageUrl) {
    try {
      const url = new URL(pageUrl);
      return `${url.origin}${url.pathname}`;
    } catch {
      return String(pageUrl ?? "");
    }
  }
  function loadDrafts() {
    const stored = rawGet3(CACHE_KEY, "");
    if (!stored) {
      return {};
    }
    try {
      const parsed = typeof stored === "string" ? JSON.parse(stored) : stored;
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }
  function draftTimestamp(draft) {
    const timestamp2 = Date.parse(String(draft?.updatedAt ?? ""));
    return Number.isFinite(timestamp2) ? timestamp2 : 0;
  }
  function sanitizeRecognitionResult(result) {
    if (!result || typeof result !== "object") {
      return null;
    }
    const context = result.context ?? {};
    return {
      status: String(result.status ?? "unmatched"),
      best: result.best ?? null,
      results: Array.isArray(result.results) ? result.results.slice(0, 10) : [],
      titleCandidates: Array.isArray(result.titleCandidates) ? result.titleCandidates.slice(0, 8) : [],
      aiResult: result.aiResult ?? null,
      bilibiliMetadata: result.bilibiliMetadata ?? null,
      diagnostics: Array.isArray(result.diagnostics) ? result.diagnostics.slice(0, 8) : [],
      context: {
        ...context,
        summary: String(context.summary ?? "").slice(0, 5e3),
        comments: Array.isArray(context.comments) ? context.comments.slice(0, 8) : [],
        titleMentions: Array.isArray(context.titleMentions) ? context.titleMentions.slice(0, 12) : []
      }
    };
  }
  function sanitizeDraft(draft) {
    const item = draft?.item;
    const selectedResult = draft?.selectedResult;
    if (!item?.id && !selectedResult?.item?.id) {
      return null;
    }
    const rawRating = draft?.rating;
    const rating = rawRating === null || rawRating === void 0 || String(rawRating).trim() === "" ? NaN : Number(rawRating);
    return {
      item: item?.id ? item : selectedResult.item,
      selectedResult: selectedResult?.item?.id ? selectedResult : null,
      recognitionResult: sanitizeRecognitionResult(draft?.recognitionResult),
      rating: Number.isFinite(rating) && rating >= 0 && rating <= 10 ? Math.round(rating * 10) / 10 : null,
      review: String(draft?.review ?? "").slice(0, 2e4),
      mode: normalizeWatchMode(draft?.mode, null),
      modeSource: sanitizeModeSource2(draft?.modeSource),
      watchedEpisode: sanitizeWatchedEpisode(draft?.watchedEpisode, null),
      remoteSource: normalizeWatchMode(draft?.remoteSource, null),
      syncedFromRemote: Boolean(draft?.syncedFromRemote),
      updatedAt: String(draft?.updatedAt ?? (/* @__PURE__ */ new Date()).toISOString())
    };
  }
  function createRecognitionCacheStore() {
    let drafts = loadDrafts();
    function persist() {
      const entries = Object.entries(drafts).sort(
        ([, left], [, right]) => draftTimestamp(right) - draftTimestamp(left)
      ).slice(0, MAX_DRAFTS);
      drafts = Object.fromEntries(entries);
      rawSet3(CACHE_KEY, JSON.stringify(drafts));
    }
    return {
      get(pageUrl) {
        const entry = drafts[pageKey(pageUrl)];
        return entry ? sanitizeDraft(entry) : null;
      },
      getLatest(options = {}) {
        const excludedPage = options.excludePageUrl ? pageKey(options.excludePageUrl) : null;
        const predicate = typeof options.predicate === "function" ? options.predicate : null;
        const ordered = Object.entries(drafts).filter(([key]) => key !== excludedPage).sort(
          ([, left], [, right]) => draftTimestamp(right) - draftTimestamp(left)
        );
        for (const [pageUrl, entry] of ordered) {
          const draft = sanitizeDraft(entry);
          if (!draft) {
            continue;
          }
          if (predicate && !predicate(draft, pageUrl)) {
            continue;
          }
          return { pageUrl, draft };
        }
        return null;
      },
      save(pageUrl, draft) {
        const key = pageKey(pageUrl);
        const value = sanitizeDraft({
          ...draft,
          updatedAt: draft?.updatedAt ?? (/* @__PURE__ */ new Date()).toISOString()
        });
        if (!key || !value) {
          return null;
        }
        drafts = { ...drafts, [key]: value };
        persist();
        return value;
      },
      clear(pageUrl) {
        const key = pageKey(pageUrl);
        if (!drafts[key]) {
          return false;
        }
        const next = { ...drafts };
        delete next[key];
        drafts = next;
        persist();
        return true;
      },
      clearItem(itemId) {
        const id = String(itemId ?? "");
        if (!id) {
          return false;
        }
        const next = Object.fromEntries(
          Object.entries(drafts).filter(
            ([, entry]) => String(entry?.item?.id ?? "") !== id
          )
        );
        if (Object.keys(next).length === Object.keys(drafts).length) {
          return false;
        }
        drafts = next;
        persist();
        return true;
      }
    };
  }

  // src/core/cover-url.js
  function normalizeCoverUrl(value) {
    if (typeof value !== "string") {
      return null;
    }
    const trimmed = value.trim();
    if (!trimmed) {
      return null;
    }
    const resolved = trimmed.startsWith("//") ? `https:${trimmed}` : trimmed;
    return /^(?:https?:\/\/|data:image\/)/iu.test(resolved) ? resolved : null;
  }

  // src/recognizers/bangumi.js
  var BANGUMI_USER_AGENT = "anime-index-userscript/0.8.4";
  var BANGUMI_REQUEST_TIMEOUT_MS = 12e3;
  var EPISODE_PAGE_LIMIT = 100;
  var MAX_EPISODE_PAGES = 20;
  function isIsoDate(value) {
    return /^\d{4}-\d{2}-\d{2}$/u.test(String(value ?? "").trim());
  }
  function formatLocalDateKey(now = Date.now()) {
    const date = now instanceof Date ? now : new Date(now);
    const safe = Number.isFinite(date.getTime()) ? date : /* @__PURE__ */ new Date();
    const year = String(safe.getFullYear()).padStart(4, "0");
    const month = String(safe.getMonth() + 1).padStart(2, "0");
    const day = String(safe.getDate()).padStart(2, "0");
    return `${year}-${month}-${day}`;
  }
  function extractBangumiCoverUrl(subject) {
    return [
      subject?.images?.large,
      subject?.images?.common,
      subject?.images?.medium,
      subject?.images?.small,
      subject?.images?.grid,
      subject?.image
    ].map(normalizeCoverUrl).find(Boolean) ?? null;
  }
  function extractBangumiTotalEpisodes(subject) {
    return sanitizeTotalEpisodes(subject?.total_episodes) ?? sanitizeTotalEpisodes(subject?.eps) ?? null;
  }
  function extractBangumiEpisodeProgress(subject, episodes, todayDateKey = formatLocalDateKey(), options = {}) {
    const totalEpisodes = extractBangumiTotalEpisodes(subject) ?? sanitizeTotalEpisodes(options.fallbackTotalEpisodes);
    const subjectDateRaw = String(subject?.date ?? "").trim();
    const subjectDate = isIsoDate(subjectDateRaw) ? subjectDateRaw : null;
    const coverUrl = extractBangumiCoverUrl(subject);
    const eps = sanitizeTotalEpisodes(subject?.eps);
    if (!Array.isArray(episodes)) {
      return {
        coverUrl,
        totalEpisodes,
        eps,
        date: subjectDate,
        airedEpisodes: null,
        isCompleted: false,
        dateKey: todayDateKey
      };
    }
    const mainEpisodes = episodes.filter(
      (episode) => Number(episode?.type ?? 0) === 0
    );
    let airedCount = 0;
    let datedEpisodeCount = 0;
    for (const episode of mainEpisodes) {
      const airdate = String(episode?.airdate ?? "").trim();
      if (!isIsoDate(airdate)) {
        continue;
      }
      datedEpisodeCount += 1;
      if (airdate <= todayDateKey) {
        airedCount += 1;
      }
    }
    let airedEpisodes = sanitizeWatchedEpisode(airedCount, 0);
    if (airedEpisodes === 0 && totalEpisodes === 1 && subjectDate && subjectDate <= todayDateKey) {
      airedEpisodes = 1;
    } else if (datedEpisodeCount === 0 && airedEpisodes === 0) {
      if (options.ended && totalEpisodes !== null) {
        airedEpisodes = totalEpisodes;
      } else if (subjectDate && subjectDate > todayDateKey || options.upcoming) {
        airedEpisodes = 0;
      } else {
        airedEpisodes = null;
      }
    }
    const isCompleted = Boolean(
      totalEpisodes !== null && airedEpisodes !== null && airedEpisodes >= totalEpisodes
    );
    return {
      coverUrl,
      totalEpisodes,
      eps,
      date: subjectDate,
      airedEpisodes,
      isCompleted,
      dateKey: todayDateKey
    };
  }
  async function fetchBangumiSubjectInfo(subjectId) {
    const id = String(subjectId ?? "").trim();
    if (!id) {
      return { coverUrl: null, totalEpisodes: null, eps: null, date: null };
    }
    const subject = await requestJson(
      `https://api.bgm.tv/v0/subjects/${encodeURIComponent(id)}`,
      {
        timeout: BANGUMI_REQUEST_TIMEOUT_MS,
        headers: {
          Accept: "application/json",
          "User-Agent": BANGUMI_USER_AGENT
        }
      }
    );
    const rawDate = String(subject?.date ?? "").trim();
    return {
      coverUrl: extractBangumiCoverUrl(subject),
      totalEpisodes: extractBangumiTotalEpisodes(subject),
      eps: sanitizeTotalEpisodes(subject?.eps),
      date: isIsoDate(rawDate) ? rawDate : null
    };
  }
  async function fetchBangumiEpisodes(subjectId, options = {}) {
    const id = String(subjectId ?? "").trim();
    if (!id) {
      return [];
    }
    const encodedId = encodeURIComponent(id);
    const request = options.requestJson ?? requestJson;
    const episodes = [];
    for (let page = 0; page < MAX_EPISODE_PAGES; page += 1) {
      const offset = page * EPISODE_PAGE_LIMIT;
      const payload = await request(
        `https://api.bgm.tv/v0/episodes?subject_id=${encodedId}&type=0&limit=${EPISODE_PAGE_LIMIT}&offset=${offset}`,
        {
          timeout: BANGUMI_REQUEST_TIMEOUT_MS,
          headers: {
            Accept: "application/json",
            "User-Agent": BANGUMI_USER_AGENT
          }
        }
      );
      const batch = Array.isArray(payload?.data) ? payload.data : [];
      episodes.push(...batch);
      const total = Number(payload?.total) || 0;
      if (!batch.length || batch.length < EPISODE_PAGE_LIMIT || total > 0 && offset + batch.length >= total) {
        break;
      }
    }
    return episodes;
  }
  async function fetchBangumiEpisodeProgress(subjectId, options = {}) {
    const id = String(subjectId ?? "").trim();
    const todayDateKey = formatLocalDateKey(options.now ?? Date.now());
    const fallbackTotal = sanitizeTotalEpisodes(options.fallbackTotalEpisodes);
    if (!id) {
      return {
        coverUrl: null,
        totalEpisodes: fallbackTotal,
        eps: null,
        date: null,
        airedEpisodes: null,
        isCompleted: false,
        dateKey: todayDateKey,
        airedError: false
      };
    }
    const shouldFetchSubject = fallbackTotal === null || fallbackTotal <= 1;
    const [subjectResult, episodesResult] = await Promise.allSettled([
      shouldFetchSubject ? fetchBangumiSubjectInfo(id) : Promise.resolve({
        coverUrl: null,
        totalEpisodes: fallbackTotal,
        eps: null,
        date: null
      }),
      fetchBangumiEpisodes(id)
    ]);
    const subjectOk = subjectResult.status === "fulfilled";
    const episodesOk = episodesResult.status === "fulfilled";
    if ((!shouldFetchSubject || !subjectOk) && !episodesOk) {
      throw episodesResult.reason;
    }
    const subject = subjectOk ? {
      total_episodes: subjectResult.value?.totalEpisodes,
      eps: subjectResult.value?.eps,
      date: subjectResult.value?.date,
      image: subjectResult.value?.coverUrl
    } : null;
    const progress = extractBangumiEpisodeProgress(
      subject,
      episodesOk ? episodesResult.value : null,
      todayDateKey,
      {
        fallbackTotalEpisodes: fallbackTotal,
        ended: Boolean(options.ended),
        upcoming: Boolean(options.upcoming)
      }
    );
    return {
      ...progress,
      airedError: !episodesOk
    };
  }
  async function fetchBangumiCover(subjectId) {
    const info = await fetchBangumiSubjectInfo(subjectId);
    return info.coverUrl;
  }

  // src/core/cover-cache.js
  var COVER_CACHE_KEY = "bangumi-scout.cover-cache.v1";
  var CACHE_LIMIT = 600;
  var MAX_CACHE_AGE = 90 * 24 * 60 * 60 * 1e3;
  function rawGet4(key, fallback) {
    if (typeof GM_getValue === "function") {
      return GM_getValue(key, fallback);
    }
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  }
  function rawSet4(key, value) {
    if (typeof GM_setValue === "function") {
      GM_setValue(key, value);
      return;
    }
    try {
      localStorage.setItem(key, value);
    } catch {
    }
  }
  function loadCache() {
    const stored = rawGet4(COVER_CACHE_KEY, "");
    if (!stored) {
      return {};
    }
    try {
      const parsed = typeof stored === "string" ? JSON.parse(stored) : stored;
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }
  function recentCachedUrl(entry) {
    const url = normalizeCoverUrl(entry?.url);
    const updatedAt = Number(entry?.updatedAt);
    return url && Number.isFinite(updatedAt) && Date.now() - updatedAt < MAX_CACHE_AGE ? url : null;
  }
  function trimCache(cache) {
    return Object.fromEntries(
      Object.entries(cache).sort(
        (left, right) => Number(right[1]?.updatedAt ?? 0) - Number(left[1]?.updatedAt ?? 0)
      ).slice(0, CACHE_LIMIT)
    );
  }
  function createCoverResolver() {
    let cache = loadCache();
    const pending = /* @__PURE__ */ new Map();
    async function persistCover(subjectId) {
      try {
        const url = await fetchBangumiCover(subjectId);
        if (!url) {
          return null;
        }
        cache = trimCache({
          ...cache,
          [subjectId]: { url, updatedAt: Date.now() }
        });
        rawSet4(COVER_CACHE_KEY, JSON.stringify(cache));
        return url;
      } catch {
        return null;
      }
    }
    return function resolveCover(item) {
      const directUrl = normalizeCoverUrl(item?.coverUrl) ?? normalizeCoverUrl(item?.images?.large) ?? normalizeCoverUrl(item?.images?.common);
      if (directUrl) {
        return Promise.resolve(directUrl);
      }
      const subjectId = String(item?.sites?.bangumi ?? "").trim();
      if (!subjectId) {
        return Promise.resolve(null);
      }
      const cachedUrl = recentCachedUrl(cache[subjectId]);
      if (cachedUrl) {
        return Promise.resolve(cachedUrl);
      }
      if (!pending.has(subjectId)) {
        pending.set(
          subjectId,
          persistCover(subjectId).finally(() => pending.delete(subjectId))
        );
      }
      return pending.get(subjectId);
    };
  }

  // src/core/episode-cache.js
  var EPISODE_CACHE_KEY = "bangumi-scout.episode-cache.v2";
  var CACHE_LIMIT2 = 600;
  var ENDED_CACHE_AGE = 30 * 24 * 60 * 60 * 1e3;
  var ONGOING_CACHE_AGE = 30 * 60 * 1e3;
  function defaultRawGet(key, fallback) {
    if (typeof GM_getValue === "function") {
      return GM_getValue(key, fallback);
    }
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  }
  function defaultRawSet(key, value) {
    if (typeof GM_setValue === "function") {
      GM_setValue(key, value);
      return;
    }
    try {
      localStorage.setItem(key, value);
    } catch {
    }
  }
  function isEndedItem(item, nowMs) {
    const raw = String(item?.end ?? item?.season?.end ?? "").trim();
    if (!raw) {
      return false;
    }
    const endMs = Date.parse(raw);
    return Number.isFinite(endMs) && endMs < nowMs;
  }
  function isUpcomingItem(item, nowMs) {
    const raw = String(item?.begin ?? item?.season?.begin ?? "").trim();
    if (!raw) {
      return false;
    }
    const beginMs = Date.parse(raw);
    return Number.isFinite(beginMs) && beginMs > nowMs;
  }
  function trimCache2(cache) {
    return Object.fromEntries(
      Object.entries(cache).sort(
        (left, right) => Number(right[1]?.updatedAt ?? 0) - Number(left[1]?.updatedAt ?? 0)
      ).slice(0, CACHE_LIMIT2)
    );
  }
  function createEpisodeCountResolver(options = {}) {
    const usingLegacyFetcher = Boolean(options.fetcher && !options.progressFetcher);
    const fetcher = options.fetcher ?? fetchBangumiSubjectInfo;
    const progressFetcher = options.progressFetcher ?? fetchBangumiEpisodeProgress;
    const rawGet5 = options.storageGet ?? defaultRawGet;
    const rawSet5 = options.storageSet ?? defaultRawSet;
    const now = options.now ?? (() => Date.now());
    function loadCache2() {
      const stored = rawGet5(EPISODE_CACHE_KEY, "");
      if (!stored) {
        return {};
      }
      try {
        const parsed = typeof stored === "string" ? JSON.parse(stored) : stored;
        return parsed && typeof parsed === "object" ? parsed : {};
      } catch {
        return {};
      }
    }
    let cache = loadCache2();
    const pending = /* @__PURE__ */ new Map();
    function buildEndedIndexResult(direct) {
      return {
        totalEpisodes: direct,
        airedEpisodes: direct,
        isCompleted: true,
        source: "index",
        airedSource: "index-ended",
        cached: true
      };
    }
    function readFreshEntry(subjectId, item, directTotal) {
      const entry = cache[subjectId];
      if (!entry || typeof entry !== "object") {
        return null;
      }
      const updatedAt = Number(entry.updatedAt);
      if (!Number.isFinite(updatedAt)) {
        return null;
      }
      const nowMs = now();
      const todayDateKey = formatLocalDateKey(nowMs);
      const totalEpisodes = directTotal ?? sanitizeTotalEpisodes(entry.totalEpisodes);
      const airedEpisodes = sanitizeWatchedEpisode(entry.airedEpisodes, null);
      const ended = isEndedItem(item, nowMs);
      const isCompleted = Boolean(
        entry.isCompleted || totalEpisodes !== null && airedEpisodes !== null && airedEpisodes >= totalEpisodes || usingLegacyFetcher && totalEpisodes !== null && ended
      );
      if (isCompleted) {
        if (nowMs - updatedAt >= ENDED_CACHE_AGE) {
          return null;
        }
      } else {
        if (!usingLegacyFetcher && entry.dateKey && entry.dateKey !== todayDateKey) {
          return null;
        }
        if (nowMs - updatedAt >= ONGOING_CACHE_AGE) {
          return null;
        }
      }
      return {
        totalEpisodes,
        airedEpisodes: airedEpisodes ?? (ended && totalEpisodes !== null ? totalEpisodes : null),
        isCompleted,
        source: directTotal !== null ? "index" : totalEpisodes !== null ? "bangumi" : "empty",
        airedSource: airedEpisodes !== null ? "bangumi" : ended && totalEpisodes !== null ? "index-ended" : "empty",
        cached: true
      };
    }
    function peek(item) {
      const nowMs = now();
      const direct = extractItemTotalEpisodes(item);
      const ended = isEndedItem(item, nowMs);
      if (direct !== null && ended) {
        return buildEndedIndexResult(direct);
      }
      if (usingLegacyFetcher && direct !== null) {
        return {
          totalEpisodes: direct,
          airedEpisodes: null,
          isCompleted: false,
          source: "index",
          airedSource: "none",
          cached: true
        };
      }
      const subjectId = String(item?.sites?.bangumi ?? "").trim();
      if (!subjectId) {
        return {
          totalEpisodes: direct,
          airedEpisodes: isUpcomingItem(item, nowMs) ? 0 : null,
          isCompleted: false,
          source: direct !== null ? "index" : "none",
          airedSource: "none",
          cached: true
        };
      }
      const fresh = readFreshEntry(subjectId, item, direct);
      if (fresh) {
        return fresh;
      }
      if (direct !== null) {
        return {
          totalEpisodes: direct,
          airedEpisodes: null,
          isCompleted: false,
          source: "index",
          airedSource: "idle",
          cached: false
        };
      }
      return null;
    }
    async function persistEpisodeProgress(subjectId, item, directTotal) {
      const nowMs = now();
      const todayDateKey = formatLocalDateKey(nowMs);
      const ended = isEndedItem(item, nowMs);
      const upcoming = isUpcomingItem(item, nowMs);
      try {
        const info = usingLegacyFetcher ? await fetcher(subjectId) : await progressFetcher(subjectId, {
          now: nowMs,
          fallbackTotalEpisodes: directTotal,
          ended,
          upcoming
        });
        const fetchedTotal = sanitizeTotalEpisodes(info?.totalEpisodes ?? info?.eps);
        const totalEpisodes = directTotal ?? fetchedTotal;
        const airedError = Boolean(info?.airedError);
        const airedEpisodes = airedError ? null : sanitizeWatchedEpisode(info?.airedEpisodes, null);
        const isCompleted = Boolean(
          !airedError && (info?.isCompleted || totalEpisodes !== null && airedEpisodes !== null && airedEpisodes >= totalEpisodes)
        );
        if (!airedError) {
          cache = trimCache2({
            ...cache,
            [subjectId]: {
              totalEpisodes: fetchedTotal ?? totalEpisodes,
              airedEpisodes,
              isCompleted,
              dateKey: info?.dateKey || todayDateKey,
              updatedAt: nowMs
            }
          });
          rawSet5(EPISODE_CACHE_KEY, JSON.stringify(cache));
        }
        return {
          totalEpisodes,
          airedEpisodes: airedEpisodes ?? (!airedError && ended && totalEpisodes !== null ? totalEpisodes : null),
          isCompleted,
          source: directTotal !== null ? "index" : totalEpisodes !== null ? "bangumi" : "empty",
          airedSource: airedError ? "error" : airedEpisodes !== null ? "bangumi" : ended && totalEpisodes !== null ? "index-ended" : "empty",
          cached: false
        };
      } catch {
        return {
          totalEpisodes: directTotal,
          airedEpisodes: null,
          isCompleted: false,
          source: directTotal !== null ? "index" : "error",
          airedSource: "error",
          cached: false
        };
      }
    }
    function resolveEpisodeCount(item, resolveOptions = {}) {
      const nowMs = now();
      const direct = extractItemTotalEpisodes(item);
      const ended = isEndedItem(item, nowMs);
      if (direct !== null && ended) {
        return Promise.resolve(buildEndedIndexResult(direct));
      }
      if (usingLegacyFetcher && direct !== null) {
        return Promise.resolve({
          totalEpisodes: direct,
          airedEpisodes: null,
          isCompleted: false,
          source: "index",
          airedSource: "none",
          cached: true
        });
      }
      const subjectId = String(item?.sites?.bangumi ?? "").trim();
      if (!subjectId) {
        return Promise.resolve({
          totalEpisodes: direct,
          airedEpisodes: isUpcomingItem(item, nowMs) ? 0 : null,
          isCompleted: false,
          source: direct !== null ? "index" : "none",
          airedSource: "none",
          cached: true
        });
      }
      if (!resolveOptions.force) {
        const cached = readFreshEntry(subjectId, item, direct);
        if (cached) {
          return Promise.resolve(cached);
        }
      }
      const pendingKey = resolveOptions.force ? `${subjectId}:force` : subjectId;
      if (!pending.has(pendingKey)) {
        pending.set(
          pendingKey,
          persistEpisodeProgress(subjectId, item, direct).finally(
            () => pending.delete(pendingKey)
          )
        );
      }
      return pending.get(pendingKey);
    }
    resolveEpisodeCount.peek = peek;
    return resolveEpisodeCount;
  }

  // src/core/manga-cache.js
  var MANGA_CACHE_KEY = "bangumi-scout.manga-source-cache.v1";
  var CACHE_LIMIT3 = 400;
  var FINISHED_CACHE_AGE = 14 * 24 * 60 * 60 * 1e3;
  var DEFAULT_CACHE_AGE = 24 * 60 * 60 * 1e3;
  var INCONCLUSIVE_MEMORY_AGE = 10 * 60 * 1e3;
  function defaultRawGet2(key, fallback) {
    if (typeof GM_getValue === "function") {
      return GM_getValue(key, fallback);
    }
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  }
  function defaultRawSet2(key, value) {
    if (typeof GM_setValue === "function") {
      GM_setValue(key, value);
      return;
    }
    try {
      localStorage.setItem(key, value);
    } catch {
    }
  }
  function trimCache3(cache) {
    return Object.fromEntries(
      Object.entries(cache).sort(
        (left, right) => Number(right[1]?.updatedAt ?? 0) - Number(left[1]?.updatedAt ?? 0)
      ).slice(0, CACHE_LIMIT3)
    );
  }
  function buildMangaCacheKey(item) {
    const sites = item?.sites ?? item?.externalIds ?? {};
    const bangumiId = parsePositiveInt(sites.bangumi ?? item?.bangumiId);
    const anilistId = parsePositiveInt(
      sites.anilist ?? sites.aniList ?? item?.anilistId
    );
    const malId = parsePositiveInt(sites.mal ?? item?.malId);
    if (bangumiId === null && anilistId === null && malId === null) {
      return null;
    }
    return `bgm:${bangumiId ?? ""}|al:${anilistId ?? ""}|mal:${malId ?? ""}`;
  }
  function defaultResolver(item) {
    return resolveMangaSourceResult(item, {
      requestJson,
      bangumiHeaders: {
        "User-Agent": "anime-index-userscript/0.5"
      },
      timeout: 9e3
    });
  }
  function createMangaSourceResolver(options = {}) {
    const fetcher = options.fetcher ?? defaultResolver;
    const rawGet5 = options.storageGet ?? defaultRawGet2;
    const rawSet5 = options.storageSet ?? defaultRawSet2;
    const now = options.now ?? (() => Date.now());
    function loadCache2() {
      const stored = rawGet5(MANGA_CACHE_KEY, "");
      if (!stored) {
        return {};
      }
      try {
        const parsed = typeof stored === "string" ? JSON.parse(stored) : stored;
        return parsed && typeof parsed === "object" ? parsed : {};
      } catch {
        return {};
      }
    }
    let cache = loadCache2();
    const inconclusiveAt = /* @__PURE__ */ new Map();
    const pending = /* @__PURE__ */ new Map();
    function persistCache() {
      cache = trimCache3(cache);
      rawSet5(MANGA_CACHE_KEY, JSON.stringify(cache));
    }
    function readFreshEntry(key) {
      const nowMs = now();
      const entry = cache[key];
      if (entry && typeof entry === "object") {
        const updatedAt = Number(entry.updatedAt);
        if (Number.isFinite(updatedAt)) {
          const info = hasDisplayableMangaInfo(entry.info) ? entry.info : null;
          const maxAge = info && info.status === "FINISHED" && parsePositiveInt(info.chapters) !== null ? FINISHED_CACHE_AGE : DEFAULT_CACHE_AGE;
          if (nowMs - updatedAt < maxAge) {
            return { hit: true, info };
          }
        }
      }
      const failedAt = inconclusiveAt.get(key);
      if (failedAt !== void 0 && nowMs - failedAt < INCONCLUSIVE_MEMORY_AGE) {
        return { hit: true, info: null };
      }
      return { hit: false, info: null };
    }
    async function resolve(item) {
      const key = buildMangaCacheKey(item);
      if (!key) {
        return null;
      }
      const fresh = readFreshEntry(key);
      if (fresh.hit) {
        return fresh.info;
      }
      if (pending.has(key)) {
        return pending.get(key);
      }
      const request = Promise.resolve().then(() => fetcher(item)).then((raw) => {
        const result = raw && typeof raw === "object" && "conclusive" in raw ? raw : { info: raw ?? null, conclusive: true };
        const info = hasDisplayableMangaInfo(result.info) ? result.info : null;
        const timestamp2 = now();
        if (info || result.conclusive) {
          inconclusiveAt.delete(key);
          cache[key] = { info, updatedAt: timestamp2 };
          persistCache();
        } else {
          inconclusiveAt.set(key, timestamp2);
        }
        return info;
      }).catch(() => {
        inconclusiveAt.set(key, now());
        return null;
      }).finally(() => {
        pending.delete(key);
      });
      pending.set(key, request);
      return request;
    }
    resolve.peek = (item) => {
      const key = buildMangaCacheKey(item);
      if (!key) {
        return { hit: true, info: null };
      }
      return readFreshEntry(key);
    };
    return resolve;
  }

  // ../scripts/review-lexicon-data.mjs
  var BANGUMI_API_BASE2 = "https://api.bgm.tv/v0";
  var LEXICON_CATEGORIES = Object.freeze([
    Object.freeze({ id: "all", label: "全部" }),
    Object.freeze({ id: "characters", label: "角色" }),
    Object.freeze({ id: "actors", label: "声优" }),
    Object.freeze({ id: "staff", label: "制作" }),
    Object.freeze({ id: "tags", label: "标签" }),
    Object.freeze({ id: "dimensions", label: "维度" }),
    Object.freeze({ id: "summary", label: "简介" })
  ]);
  var ALL_TAB_LIMITS = Object.freeze({
    characters: 6,
    actors: 6,
    staff: 5,
    tags: 6,
    dimensions: 8
  });
  var CATEGORY_INITIAL_LIMIT = 20;
  var DEFAULT_REVIEW_DIMENSIONS = Object.freeze([
    "剧情",
    "世界观",
    "人物塑造",
    "感情线",
    "节奏",
    "作画",
    "分镜",
    "演出",
    "音乐",
    "配乐",
    "配音",
    "氛围感",
    "伏笔",
    "转折",
    "高潮",
    "结局",
    "收尾",
    "OP/ED",
    "台词",
    "制作精良"
  ]);
  var CHARACTER_RELATION_PRIORITY = /* @__PURE__ */ new Map([
    ["主角", 1],
    ["配角", 2],
    ["客串", 3],
    ["闲角", 4],
    ["旁白", 5]
  ]);
  var STAFF_ROLE_PRIORITY = /* @__PURE__ */ new Map([
    ["原作", 1],
    ["总导演", 2],
    ["总监督", 2],
    ["总監督", 2],
    ["导演", 3],
    ["监督", 3],
    ["監督", 3],
    ["系列构成", 4],
    ["系列構成", 4],
    ["人物设定", 5],
    ["人物設定", 5],
    ["角色设计", 5],
    ["角色設計", 5],
    ["音乐", 6],
    ["音樂", 6],
    ["动画制作", 7],
    ["動畫製作", 7],
    ["人物原案", 8],
    ["角色原案", 8],
    ["脚本", 10],
    ["剧本", 10],
    ["劇本", 10],
    ["分镜", 11],
    ["分鏡", 11],
    ["演出", 12],
    ["总作画监督", 13],
    ["美术监督", 14],
    ["美術監督", 14],
    ["音响监督", 15],
    ["音響監督", 15],
    ["摄影监督", 16],
    ["色彩设计", 17]
  ]);
  var NOISE_TAGS = new Set(
    [
      "tv",
      "tva",
      "web",
      "ova",
      "oad",
      "sp",
      "movie",
      "剧场版",
      "劇場版",
      "剧场",
      "电影",
      "番剧",
      "新番",
      "动画",
      "動畫",
      "动漫",
      "日本",
      "日本动画",
      "日漫",
      "国产",
      "国漫",
      "中国",
      "中国动画",
      "欧美",
      "美国",
      "泡面番",
      "短片",
      "连载",
      "完结",
      "特典",
      "未确定"
    ].map((tag) => normalizeLexiconKey(tag))
  );
  var MAX_STORED_CHARACTERS = 60;
  var MAX_STORED_ACTORS = 60;
  var MAX_STORED_STAFF = 40;
  var MAX_STORED_TAGS = 40;
  var MAX_ACTOR_CHARACTERS = 3;
  function parsePositiveInt2(value) {
    if (typeof value === "number") {
      return Number.isInteger(value) && value > 0 ? value : null;
    }
    const text = String(value ?? "").trim();
    if (!/^\d+$/u.test(text)) {
      return null;
    }
    const parsed = Number.parseInt(text, 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
  }
  function cleanLexiconText(value) {
    return String(value ?? "").replace(/\s+/gu, " ").trim();
  }
  function cleanLexiconSummary(value) {
    return String(value ?? "").replace(/\r\n?/gu, "\n").split("\n").map((line) => line.replace(/[ \t]+$/gu, "")).join("\n").replace(/\n{3,}/gu, "\n\n").trim();
  }
  function normalizeLexiconKey(value) {
    return cleanLexiconText(value).toLowerCase().replace(/[\s·・•．.、,，:：;；/／()（）「」『』【】[\]'"“”‘’\-—–]+/gu, "");
  }
  function containsJapaneseKana(text) {
    return /[\u3040-\u309f\u30a0-\u30ff\uff66-\uff9f]/u.test(String(text ?? ""));
  }
  function isPureLatinName(text) {
    const cleaned = cleanLexiconText(text);
    return Boolean(cleaned) && /^[A-Za-z0-9\s.'\-]+$/u.test(cleaned);
  }
  function extractInfoboxSimplifiedName(infobox) {
    if (!Array.isArray(infobox)) {
      return "";
    }
    for (const preferredKey of ["简体中文名", "中文名"]) {
      const matched = infobox.find(
        (entry) => cleanLexiconText(entry?.key) === preferredKey
      );
      if (!matched) {
        continue;
      }
      if (typeof matched.value === "string") {
        const cleaned = cleanLexiconText(matched.value);
        if (cleaned) {
          return cleaned;
        }
      } else if (Array.isArray(matched.value)) {
        for (const item of matched.value) {
          const cleaned = cleanLexiconText(item?.v ?? item);
          if (cleaned) {
            return cleaned;
          }
        }
      }
    }
    return "";
  }
  function parseBilibiliCreditsText(text) {
    const raw = String(text ?? "").replace(/\r\n?/gu, "\n");
    const rows = [];
    for (const line of raw.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed) {
        continue;
      }
      const separatorIndex = trimmed.search(/[：:]/u);
      if (separatorIndex <= 0) {
        continue;
      }
      const label = cleanLexiconText(trimmed.slice(0, separatorIndex));
      const value = cleanLexiconText(trimmed.slice(separatorIndex + 1));
      if (!label || !value) {
        continue;
      }
      const values = value.split(/[、，,/／]+/u).map(cleanLexiconText).filter(Boolean);
      if (values.length === 0) {
        continue;
      }
      rows.push({ label, value, values });
    }
    return rows;
  }
  function resolveEntityChineseName(entity) {
    const direct = cleanLexiconText(entity?.name_cn ?? entity?.nameCn);
    if (direct) {
      return direct;
    }
    return extractInfoboxSimplifiedName(entity?.infobox);
  }
  function extractStaffEntries(persons, bilibiliStaffText = "") {
    const merged = /* @__PURE__ */ new Map();
    let order = 0;
    const upsertPerson = ({ key, text, original, role, priority }) => {
      const cleanedText = cleanLexiconText(text);
      if (!cleanedText) {
        return;
      }
      const cleanedOriginal = original && normalizeLexiconKey(original) !== normalizeLexiconKey(cleanedText) ? cleanLexiconText(original) : "";
      const existing = merged.get(key);
      if (!existing) {
        merged.set(key, {
          text: cleanedText,
          original: cleanedOriginal,
          roles: [{ role, priority }],
          bestPriority: priority,
          order: order++
        });
        return;
      }
      if (!existing.original && cleanedOriginal) {
        existing.original = cleanedOriginal;
      }
      if (!existing.roles.some((item) => item.role === role)) {
        existing.roles.push({ role, priority });
      }
      if (priority < existing.bestPriority) {
        existing.bestPriority = priority;
      }
    };
    if (Array.isArray(persons)) {
      for (const person of persons) {
        const role = cleanLexiconText(person?.relation);
        const priority = STAFF_ROLE_PRIORITY.get(role);
        if (priority === void 0) {
          continue;
        }
        const rawName = cleanLexiconText(person?.name);
        const zhName = resolveEntityChineseName(person);
        const displayName = zhName || rawName;
        if (!displayName) {
          continue;
        }
        const personId = parsePositiveInt2(person?.id);
        const key = personId !== null ? `id:${personId}` : `name:${normalizeLexiconKey(displayName)}`;
        upsertPerson({
          key,
          text: displayName,
          original: rawName,
          role,
          priority
        });
      }
    }
    if (merged.size === 0 && bilibiliStaffText) {
      for (const row of parseBilibiliCreditsText(bilibiliStaffText)) {
        const priority = STAFF_ROLE_PRIORITY.get(row.label);
        if (priority === void 0) {
          continue;
        }
        for (const name of row.values) {
          const normalized = normalizeLexiconKey(name);
          if (!normalized) {
            continue;
          }
          upsertPerson({
            key: `name:${normalized}`,
            text: name,
            original: "",
            role: row.label,
            priority
          });
        }
      }
    }
    return [...merged.values()].sort((left, right) => {
      if (left.bestPriority !== right.bestPriority) {
        return left.bestPriority - right.bestPriority;
      }
      if (right.roles.length !== left.roles.length) {
        return right.roles.length - left.roles.length;
      }
      return left.order - right.order;
    }).slice(0, MAX_STORED_STAFF).map((entry) => ({
      text: entry.text,
      original: entry.original,
      roles: entry.roles.sort((left, right) => left.priority - right.priority).map((item) => item.role)
    }));
  }
  function buildBilibiliActorIndex(bilibiliActorsText) {
    const rows = parseBilibiliCreditsText(bilibiliActorsText);
    const byCharKey = /* @__PURE__ */ new Map();
    const byActorKey = /* @__PURE__ */ new Map();
    for (const row of rows) {
      const charName = row.label;
      const actorName = row.values[0] ?? "";
      const charKey = normalizeLexiconKey(charName);
      const actorKey = normalizeLexiconKey(actorName);
      if (charKey && !byCharKey.has(charKey)) {
        byCharKey.set(charKey, { character: charName, actor: actorName });
      }
      if (actorKey) {
        const list = byActorKey.get(actorKey) ?? [];
        list.push({ character: charName, actor: actorName });
        byActorKey.set(actorKey, list);
      }
    }
    return { rows, byCharKey, byActorKey };
  }
  function buildActorEntriesFromCharacters(characterRecords) {
    const actorMap = /* @__PURE__ */ new Map();
    for (const record of characterRecords) {
      for (const actor of record.actors) {
        const existing = actorMap.get(actor.key);
        if (!existing) {
          actorMap.set(actor.key, {
            text: actor.text,
            original: actor.original,
            characters: record.text ? [record.text] : []
          });
          continue;
        }
        if (record.text && existing.characters.length < MAX_ACTOR_CHARACTERS && !existing.characters.includes(record.text)) {
          existing.characters.push(record.text);
        }
      }
    }
    return [...actorMap.values()].slice(0, MAX_STORED_ACTORS);
  }
  function extractCharacterAndActorEntries(characters, bilibiliActorsText = "") {
    const bili = buildBilibiliActorIndex(bilibiliActorsText);
    const internalRecords = [];
    const seenCharKeys = /* @__PURE__ */ new Set();
    if (Array.isArray(characters) && characters.length > 0) {
      const sorted = characters.map((entry, index) => {
        const role = cleanLexiconText(entry?.relation);
        return {
          entry,
          role,
          priority: CHARACTER_RELATION_PRIORITY.get(role) ?? 6,
          index
        };
      }).sort((left, right) => {
        if (left.priority !== right.priority) {
          return left.priority - right.priority;
        }
        return left.index - right.index;
      });
      const bangumiActorCounts = /* @__PURE__ */ new Map();
      for (const { entry } of sorted) {
        const firstActor = Array.isArray(entry?.actors) ? entry.actors[0] : null;
        const actorName = cleanLexiconText(
          resolveEntityChineseName(firstActor) || firstActor?.name
        );
        const actorKey = normalizeLexiconKey(actorName);
        if (actorKey) {
          bangumiActorCounts.set(
            actorKey,
            (bangumiActorCounts.get(actorKey) ?? 0) + 1
          );
        }
      }
      for (const { entry, role, priority } of sorted) {
        const id = parsePositiveInt2(entry?.id);
        const rawName = cleanLexiconText(entry?.name);
        const directZh = resolveEntityChineseName(entry);
        const baseName = directZh || rawName;
        if (!baseName) {
          continue;
        }
        const dedupeKey2 = id !== null ? `id:${id}` : `name:${normalizeLexiconKey(baseName)}`;
        if (seenCharKeys.has(dedupeKey2)) {
          continue;
        }
        seenCharKeys.add(dedupeKey2);
        const rawActors = Array.isArray(entry?.actors) ? entry.actors : [];
        const parsedActors = [];
        const seenEntryActors = /* @__PURE__ */ new Set();
        for (const actor of rawActors) {
          const actorRawName = cleanLexiconText(actor?.name);
          const actorZhName = resolveEntityChineseName(actor);
          const actorText = actorZhName || actorRawName;
          if (!actorText) {
            continue;
          }
          const actorId = parsePositiveInt2(actor?.id);
          const actorKey = actorId !== null ? `id:${actorId}` : `name:${normalizeLexiconKey(actorText)}`;
          if (seenEntryActors.has(actorKey)) {
            continue;
          }
          seenEntryActors.add(actorKey);
          parsedActors.push({
            key: actorKey,
            text: actorText,
            original: actorRawName && normalizeLexiconKey(actorRawName) !== normalizeLexiconKey(actorText) ? actorRawName : ""
          });
        }
        let matchedZh = directZh;
        if (!matchedZh) {
          const byChar = bili.byCharKey.get(normalizeLexiconKey(rawName));
          if (byChar?.character) {
            matchedZh = byChar.character;
          } else if (parsedActors.length > 0) {
            const primaryActorKey = normalizeLexiconKey(parsedActors[0].text);
            const biliMatches = bili.byActorKey.get(primaryActorKey);
            if (biliMatches?.length === 1 && bangumiActorCounts.get(primaryActorKey) === 1) {
              matchedZh = biliMatches[0].character;
            }
          }
        }
        const displayName = matchedZh || rawName;
        const original = rawName && normalizeLexiconKey(rawName) !== normalizeLexiconKey(displayName) ? rawName : "";
        const needsChineseLookup = id !== null && !matchedZh && priority <= 2 && (containsJapaneseKana(displayName) || isPureLatinName(displayName));
        internalRecords.push({
          id,
          text: displayName,
          original,
          role,
          priority,
          actors: parsedActors,
          needsChineseLookup
        });
      }
    } else if (bili.rows.length > 0) {
      for (const row of bili.rows) {
        const charKey = normalizeLexiconKey(row.label);
        if (!charKey || seenCharKeys.has(`name:${charKey}`)) {
          continue;
        }
        seenCharKeys.add(`name:${charKey}`);
        const actors = row.values.map((actorName) => {
          const actorKey = normalizeLexiconKey(actorName);
          return actorKey ? { key: `name:${actorKey}`, text: actorName, original: "" } : null;
        }).filter(Boolean);
        internalRecords.push({
          id: null,
          text: row.label,
          original: "",
          role: "",
          priority: 6,
          actors,
          needsChineseLookup: false
        });
      }
    }
    return {
      internalRecords,
      characters: internalRecords.slice(0, MAX_STORED_CHARACTERS).map((record) => ({
        text: record.text,
        original: record.original,
        role: record.role,
        actor: record.actors[0]?.text ?? ""
      })),
      actors: buildActorEntriesFromCharacters(internalRecords)
    };
  }
  function isNoiseTag(tag, excludedKeys) {
    const cleaned = cleanLexiconText(tag);
    if (!cleaned || cleaned.length > 24) {
      return true;
    }
    if (/^\d+$/u.test(cleaned)) {
      return true;
    }
    if (/^(19|20)\d{2}(年(\d{1,2}月|[春夏秋冬])?)?$/u.test(cleaned)) {
      return true;
    }
    if (/^\d{1,2}月(新番|番)?$/u.test(cleaned)) {
      return true;
    }
    const key = normalizeLexiconKey(cleaned);
    if (!key || NOISE_TAGS.has(key) || excludedKeys.has(key)) {
      return true;
    }
    return false;
  }
  function filterSubjectTags(subject, options = {}) {
    const excludedKeys = /* @__PURE__ */ new Set();
    for (const raw of [
      ...options.excludeTitles ?? [],
      ...options.excludeNames ?? []
    ]) {
      const key = normalizeLexiconKey(raw);
      if (key) {
        excludedKeys.add(key);
      }
    }
    const candidates = [];
    if (Array.isArray(subject?.tags)) {
      const sortedTags = [...subject.tags].sort(
        (left, right) => Number(right?.count ?? 0) - Number(left?.count ?? 0)
      );
      for (const tag of sortedTags) {
        const text = cleanLexiconText(tag?.name ?? tag);
        const count = Number.isFinite(Number(tag?.count)) ? Math.max(0, Math.round(Number(tag.count))) : 0;
        if (text) {
          candidates.push({ text, count });
        }
      }
    }
    if (Array.isArray(subject?.meta_tags)) {
      for (const tag of subject.meta_tags) {
        const text = cleanLexiconText(tag);
        if (text) {
          candidates.push({ text, count: 0 });
        }
      }
    }
    const seen = /* @__PURE__ */ new Set();
    const result = [];
    for (const candidate of candidates) {
      if (isNoiseTag(candidate.text, excludedKeys)) {
        continue;
      }
      const key = normalizeLexiconKey(candidate.text);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      result.push(candidate);
      if (result.length >= MAX_STORED_TAGS) {
        break;
      }
    }
    return result;
  }
  function hasReviewLexiconData(info) {
    if (!info || typeof info !== "object") {
      return false;
    }
    return Array.isArray(info.characters) && info.characters.length > 0 || Array.isArray(info.actors) && info.actors.length > 0 || Array.isArray(info.staff) && info.staff.length > 0 || Array.isArray(info.tags) && info.tags.length > 0 || Boolean(cleanLexiconSummary(info.summary));
  }
  function insertLexiconTerm(currentText, term, range = null) {
    const base = String(currentText ?? "");
    const snippet = String(term ?? "");
    const fallbackPos = base.length;
    const rawStart = Number.isInteger(range?.start) ? range.start : fallbackPos;
    const rawEnd = Number.isInteger(range?.end) ? range.end : rawStart;
    const clampedStart = Math.max(0, Math.min(base.length, rawStart));
    const clampedEnd = Math.max(0, Math.min(base.length, rawEnd));
    const start = Math.min(clampedStart, clampedEnd);
    const end = Math.max(clampedStart, clampedEnd);
    return {
      value: `${base.slice(0, start)}${snippet}${base.slice(end)}`,
      cursor: start + snippet.length
    };
  }
  function matchesLexiconFilter(entry, query) {
    const needle = cleanLexiconText(query).toLowerCase();
    if (!needle) {
      return true;
    }
    const haystack = [
      entry?.text,
      entry?.original,
      entry?.role,
      entry?.actor,
      ...Array.isArray(entry?.characters) ? entry.characters : [],
      ...Array.isArray(entry?.roles) ? entry.roles : []
    ].filter(Boolean).join(" ").toLowerCase();
    return haystack.includes(needle);
  }
  function formatLexiconEntryTooltip(entry, category) {
    const parts = [];
    if (entry?.original) {
      parts.push(`原名：${entry.original}`);
    }
    if (category === "characters") {
      if (entry?.role) {
        parts.push(entry.role);
      }
      if (entry?.actor) {
        parts.push(`CV：${entry.actor}`);
      }
    } else if (category === "actors") {
      if (Array.isArray(entry?.characters) && entry.characters.length > 0) {
        parts.push(`配音：${entry.characters.join(" / ")}`);
      }
    } else if (category === "staff") {
      if (Array.isArray(entry?.roles) && entry.roles.length > 0) {
        parts.push(entry.roles.join(" / "));
      }
    } else if (category === "tags") {
      if (Number(entry?.count) > 0) {
        parts.push(`${entry.count} 人标记`);
      }
    } else if (category === "dimensions") {
      parts.push("常用评价维度");
    }
    const detail = parts.join(" · ");
    const hint = "点击插入，Alt+点击复制";
    return detail ? `${detail}（${hint}）` : hint;
  }
  async function mapWithConcurrency(items, concurrency, worker) {
    if (items.length === 0) {
      return;
    }
    const limit = Math.max(1, Math.min(concurrency, items.length));
    let cursor = 0;
    await Promise.all(
      Array.from({ length: limit }, async () => {
        while (cursor < items.length) {
          const index = cursor++;
          await worker(items[index], index);
        }
      })
    );
  }
  function isNotFoundError(reason) {
    return Number(reason?.status) === 404;
  }
  async function resolveReviewLexicon(item, options = {}) {
    const requestJson2 = options.requestJson;
    const bangumiHeaders = {
      Accept: "application/json",
      ...options.bangumiHeaders ?? {}
    };
    const timeout = Number(options.timeout) || 9e3;
    const maxCharacterDetailLookups = options.maxCharacterDetailLookups === void 0 ? 8 : Math.max(0, Number(options.maxCharacterDetailLookups) || 0);
    const characterDetailConcurrency = Math.max(1, Number(options.characterDetailConcurrency) || 3);
    const fallbackSummary = cleanLexiconSummary(options.fallbackSummary);
    const bilibiliActorsText = String(options.bilibiliActorsText ?? "");
    const bilibiliStaffText = String(options.bilibiliStaffText ?? "");
    const sites = item?.sites ?? item?.externalIds ?? {};
    const bangumiId = parsePositiveInt2(sites.bangumi ?? item?.bangumiId);
    const excludeTitles = [
      item?.title,
      item?.titleZh,
      item?.titleNative,
      item?.name,
      item?.name_cn,
      ...Array.isArray(item?.aliases) ? item.aliases : [],
      ...Array.isArray(item?.names) ? item.names : [],
      ...Array.isArray(options.extraTitles) ? options.extraTitles : []
    ].filter(Boolean);
    if (bangumiId === null || typeof requestJson2 !== "function") {
      const staff2 = extractStaffEntries([], bilibiliStaffText);
      const { characters: characters2, actors: actors2 } = extractCharacterAndActorEntries(
        [],
        bilibiliActorsText
      );
      const info2 = {
        bangumiId,
        source: "bilibili",
        summary: fallbackSummary,
        characters: characters2,
        actors: actors2,
        staff: staff2,
        tags: []
      };
      return {
        info: hasReviewLexiconData(info2) ? info2 : null,
        conclusive: false,
        partial: false
      };
    }
    const fetchBangumi = (path) => requestJson2(`${BANGUMI_API_BASE2}${path}`, {
      timeout,
      headers: bangumiHeaders
    });
    const [subjectResult, charactersResult, personsResult] = await Promise.allSettled([
      fetchBangumi(`/subjects/${bangumiId}`),
      fetchBangumi(`/subjects/${bangumiId}/characters`),
      fetchBangumi(`/subjects/${bangumiId}/persons`)
    ]);
    const settled = [subjectResult, charactersResult, personsResult];
    const anyFulfilled = settled.some((entry) => entry.status === "fulfilled");
    const rejected = settled.filter((entry) => entry.status === "rejected");
    const allNotFound = rejected.length === settled.length && rejected.every((entry) => isNotFoundError(entry.reason));
    const hasTransientError = rejected.some(
      (entry) => !isNotFoundError(entry.reason)
    );
    const subject = subjectResult.status === "fulfilled" ? subjectResult.value : null;
    const rawCharacters = charactersResult.status === "fulfilled" && Array.isArray(charactersResult.value) ? charactersResult.value : [];
    const rawPersons = personsResult.status === "fulfilled" && Array.isArray(personsResult.value) ? personsResult.value : [];
    if (subject) {
      excludeTitles.push(
        subject.name,
        subject.name_cn,
        extractInfoboxSimplifiedName(subject.infobox)
      );
    }
    const staff = extractStaffEntries(rawPersons, bilibiliStaffText);
    const extracted = extractCharacterAndActorEntries(
      rawCharacters,
      bilibiliActorsText
    );
    const lookupTargets = extracted.internalRecords.filter((record) => record.needsChineseLookup).slice(0, maxCharacterDetailLookups);
    await mapWithConcurrency(
      lookupTargets,
      characterDetailConcurrency,
      async (record) => {
        try {
          const detail = await fetchBangumi(`/characters/${record.id}`);
          const zhName = resolveEntityChineseName(detail);
          if (zhName && normalizeLexiconKey(zhName) !== normalizeLexiconKey(record.text)) {
            record.original = record.original || record.text;
            record.text = zhName;
          }
        } catch {
        }
      }
    );
    const characters = extracted.internalRecords.slice(0, MAX_STORED_CHARACTERS).map((record) => ({
      text: record.text,
      original: record.original,
      role: record.role,
      actor: record.actors[0]?.text ?? ""
    }));
    const actors = buildActorEntriesFromCharacters(extracted.internalRecords);
    const staffNames = staff.flatMap((entry) => [entry.text, entry.original]);
    const tags = subject ? filterSubjectTags(subject, {
      excludeTitles,
      excludeNames: staffNames
    }) : [];
    const summary = cleanLexiconSummary(subject?.summary) || fallbackSummary;
    const info = {
      bangumiId,
      source: anyFulfilled ? "bangumi" : "bilibili",
      summary,
      characters,
      actors,
      staff,
      tags
    };
    return {
      info: hasReviewLexiconData(info) ? info : null,
      conclusive: anyFulfilled && !hasTransientError || allNotFound,
      partial: anyFulfilled && hasTransientError
    };
  }

  // src/core/review-lexicon-cache.js
  var REVIEW_LEXICON_CACHE_KEY = "bangumi-scout.review-lexicon-cache.v1";
  var CACHE_LIMIT4 = 250;
  var DEFAULT_CACHE_AGE2 = 30 * 24 * 60 * 60 * 1e3;
  var SOFT_MEMORY_AGE = 10 * 60 * 1e3;
  var BANGUMI_USER_AGENT2 = "anime-index-userscript/0.8.4";
  function defaultRawGet3(key, fallback) {
    if (typeof GM_getValue === "function") {
      return GM_getValue(key, fallback);
    }
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  }
  function defaultRawSet3(key, value) {
    if (typeof GM_setValue === "function") {
      GM_setValue(key, value);
      return;
    }
    try {
      localStorage.setItem(key, value);
    } catch {
    }
  }
  function trimCache4(cache, limit) {
    return Object.fromEntries(
      Object.entries(cache).sort(
        (left, right) => Number(right[1]?.updatedAt ?? 0) - Number(left[1]?.updatedAt ?? 0)
      ).slice(0, limit)
    );
  }
  function buildReviewLexiconCacheKey(item) {
    const sites = item?.sites ?? item?.externalIds ?? {};
    const bangumiId = parsePositiveInt2(sites.bangumi ?? item?.bangumiId);
    return bangumiId !== null ? `bgm:${bangumiId}` : null;
  }
  function defaultFetcher(item, context = {}) {
    return resolveReviewLexicon(item, {
      requestJson,
      bangumiHeaders: {
        "User-Agent": BANGUMI_USER_AGENT2
      },
      timeout: 9e3,
      fallbackSummary: context.fallbackSummary,
      bilibiliActorsText: context.bilibiliActorsText,
      bilibiliStaffText: context.bilibiliStaffText,
      extraTitles: context.extraTitles
    });
  }
  function createReviewLexiconResolver(options = {}) {
    const fetcher = options.fetcher ?? defaultFetcher;
    const rawGet5 = options.storageGet ?? defaultRawGet3;
    const rawSet5 = options.storageSet ?? defaultRawSet3;
    const now = options.now ?? (() => Date.now());
    const cacheLimit = Number(options.cacheLimit) || CACHE_LIMIT4;
    function loadCache2() {
      const stored = rawGet5(REVIEW_LEXICON_CACHE_KEY, "");
      if (!stored) {
        return {};
      }
      try {
        const parsed = typeof stored === "string" ? JSON.parse(stored) : stored;
        return parsed && typeof parsed === "object" ? parsed : {};
      } catch {
        return {};
      }
    }
    let cache = loadCache2();
    const softMemory = /* @__PURE__ */ new Map();
    const pending = /* @__PURE__ */ new Map();
    function persistCache() {
      cache = trimCache4(cache, cacheLimit);
      rawSet5(REVIEW_LEXICON_CACHE_KEY, JSON.stringify(cache));
    }
    function readFreshEntry(key) {
      const nowMs = now();
      const entry = cache[key];
      if (entry && typeof entry === "object") {
        const updatedAt = Number(entry.updatedAt);
        if (Number.isFinite(updatedAt) && nowMs - updatedAt < DEFAULT_CACHE_AGE2) {
          return {
            hit: true,
            info: hasReviewLexiconData(entry.info) ? entry.info : null,
            partial: false,
            fromCache: true
          };
        }
      }
      const transient = softMemory.get(key);
      if (transient && nowMs - transient.updatedAt < SOFT_MEMORY_AGE) {
        return {
          hit: true,
          info: hasReviewLexiconData(transient.info) ? transient.info : null,
          partial: Boolean(transient.partial),
          fromCache: true
        };
      }
      return { hit: false, info: null, partial: false, fromCache: false };
    }
    async function resolve(item, callOptions = {}) {
      const force = Boolean(callOptions.force);
      const key = buildReviewLexiconCacheKey(item);
      if (!key) {
        try {
          const raw = await fetcher(item, callOptions);
          const info = hasReviewLexiconData(raw?.info ?? raw) ? raw?.info ?? raw : null;
          return { info, partial: false, fromCache: false, failed: false };
        } catch {
          return { info: null, partial: false, fromCache: false, failed: true };
        }
      }
      if (!force) {
        const fresh = readFreshEntry(key);
        if (fresh.hit) {
          return {
            info: fresh.info,
            partial: fresh.partial,
            fromCache: true,
            failed: false
          };
        }
        if (pending.has(key)) {
          return pending.get(key);
        }
      } else {
        softMemory.delete(key);
        if (pending.has(key)) {
          return pending.get(key);
        }
      }
      const request = Promise.resolve().then(() => fetcher(item, callOptions)).then((raw) => {
        const result = raw && typeof raw === "object" && "conclusive" in raw ? raw : { info: raw ?? null, conclusive: true, partial: false };
        const info = hasReviewLexiconData(result.info) ? result.info : null;
        const partial = Boolean(result.partial && info);
        const timestamp2 = now();
        if (result.conclusive && !partial) {
          softMemory.delete(key);
          cache[key] = { info, updatedAt: timestamp2 };
          persistCache();
        } else {
          softMemory.set(key, { info, partial, updatedAt: timestamp2 });
        }
        return {
          info,
          partial,
          fromCache: false,
          failed: !info && !result.conclusive
        };
      }).catch(() => {
        softMemory.set(key, { info: null, partial: false, updatedAt: now() });
        return { info: null, partial: false, fromCache: false, failed: true };
      }).finally(() => {
        if (pending.get(key) === request) {
          pending.delete(key);
        }
      });
      pending.set(key, request);
      return request;
    }
    resolve.peek = (item) => {
      const key = buildReviewLexiconCacheKey(item);
      if (!key) {
        return { hit: false, info: null, partial: false, fromCache: false };
      }
      return readFreshEntry(key);
    };
    return resolve;
  }

  // src/core/review-ai-cache.js
  var REVIEW_AI_CACHE_KEY = "bangumi-scout.review-ai-cache.v1";
  var CACHE_LIMIT5 = 100;
  var DEFAULT_CACHE_AGE3 = 7 * 24 * 60 * 60 * 1e3;
  function defaultRawGet4(key, fallback) {
    if (typeof GM_getValue === "function") {
      return GM_getValue(key, fallback);
    }
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  }
  function defaultRawSet4(key, value) {
    if (typeof GM_setValue === "function") {
      GM_setValue(key, value);
      return;
    }
    try {
      localStorage.setItem(key, value);
    } catch {
    }
  }
  function trimCache5(cache, limit) {
    return Object.fromEntries(
      Object.entries(cache).sort(
        (left, right) => Number(right[1]?.updatedAt ?? 0) - Number(left[1]?.updatedAt ?? 0)
      ).slice(0, limit)
    );
  }
  function hasValidSuggestData(data) {
    return Boolean(
      data && typeof data === "object" && Array.isArray(data.suggestions) && data.suggestions.length > 0
    );
  }
  function normalizeContextMeta(meta) {
    if (!meta || typeof meta !== "object") {
      return null;
    }
    const commentCount = Math.max(0, Math.round(Number(meta.commentCount) || 0));
    const commentChars = Math.max(0, Math.round(Number(meta.commentChars) || 0));
    const pageTextChars = Math.max(0, Math.round(Number(meta.pageTextChars) || 0));
    return {
      commentCount,
      commentChars,
      pageTextChars,
      totalChars: commentChars + pageTextChars
    };
  }
  function buildReviewAiCacheKey(item, settings, snapshot) {
    const sites = item?.sites ?? item?.externalIds ?? {};
    const itemKey = sites.bangumi ? `bgm:${sites.bangumi}` : item?.id ? `id:${item.id}` : null;
    if (!itemKey) {
      return null;
    }
    const config = normalizeAiReviewConfig(settings?.aiReview);
    const fingerprint = hashPromptFingerprint(
      JSON.stringify({
        baseUrl: String(settings?.ai?.baseUrl ?? "").trim(),
        model: String(settings?.ai?.model ?? "").trim(),
        mode: snapshot?.mode ?? "archived",
        watchedEpisode: snapshot?.watchedEpisode ?? null,
        rating: snapshot?.rating ?? null,
        showSummary: config.showSummary,
        style: config.style,
        length: config.length,
        suggestionCount: config.suggestionCount,
        includeLexicon: config.includeLexicon,
        includePageComments: config.includePageComments,
        includePageText: config.includePageText,
        maxPageContextChars: config.maxPageContextChars,
        avoidSpoilers: config.avoidSpoilers,
        extraInstruction: config.extraInstruction,
        systemPrompt: config.systemPrompt,
        suggestTemplate: config.suggestTemplate
      })
    );
    return `${itemKey}:${fingerprint}`;
  }
  function createReviewAiService(options = {}) {
    const suggestFetcher = options.suggestFetcher ?? generateReviewSuggestionsWithDeepSeek;
    const polishFetcher = options.polishFetcher ?? polishReviewWithDeepSeek;
    const rawGet5 = options.storageGet ?? defaultRawGet4;
    const rawSet5 = options.storageSet ?? defaultRawSet4;
    const now = options.now ?? (() => Date.now());
    const cacheLimit = Number(options.cacheLimit) || CACHE_LIMIT5;
    const cacheAge = Number(options.cacheAge) || DEFAULT_CACHE_AGE3;
    function loadCache2() {
      const stored = rawGet5(REVIEW_AI_CACHE_KEY, "");
      if (!stored) {
        return {};
      }
      try {
        const parsed = typeof stored === "string" ? JSON.parse(stored) : stored;
        return parsed && typeof parsed === "object" ? parsed : {};
      } catch {
        return {};
      }
    }
    let cache = loadCache2();
    const pending = /* @__PURE__ */ new Map();
    function persistCache() {
      cache = trimCache5(cache, cacheLimit);
      rawSet5(REVIEW_AI_CACHE_KEY, JSON.stringify(cache));
    }
    function readFreshEntry(key) {
      if (!key) {
        return { hit: false, data: null, updatedAt: 0, contextMeta: null };
      }
      const entry = cache[key];
      if (!entry || typeof entry !== "object") {
        return { hit: false, data: null, updatedAt: 0, contextMeta: null };
      }
      const updatedAt = Number(entry.updatedAt);
      if (!Number.isFinite(updatedAt) || now() - updatedAt >= cacheAge || !hasValidSuggestData(entry.data)) {
        return { hit: false, data: null, updatedAt: 0, contextMeta: null };
      }
      return {
        hit: true,
        data: entry.data,
        updatedAt,
        contextMeta: normalizeContextMeta(entry.contextMeta)
      };
    }
    function peekSuggestions(item, settings, snapshot) {
      const key = buildReviewAiCacheKey(item, settings, snapshot);
      const fresh = readFreshEntry(key);
      return {
        key,
        hit: fresh.hit,
        data: fresh.data,
        fromCache: fresh.hit,
        updatedAt: fresh.updatedAt,
        contextMeta: fresh.contextMeta
      };
    }
    async function resolveSuggestions(item, settings, snapshot, callOptions = {}) {
      const force = Boolean(callOptions.force);
      const key = buildReviewAiCacheKey(item, settings, snapshot);
      if (!force && key) {
        const fresh = readFreshEntry(key);
        if (fresh.hit) {
          return {
            key,
            data: fresh.data,
            fromCache: true,
            updatedAt: fresh.updatedAt,
            contextMeta: fresh.contextMeta
          };
        }
        if (pending.has(key)) {
          return pending.get(key);
        }
      }
      const contextMeta = summarizeReviewAiContext(snapshot);
      const request = Promise.resolve().then(() => suggestFetcher(settings, snapshot, callOptions)).then((data) => {
        const updatedAt = now();
        if (key && hasValidSuggestData(data)) {
          cache[key] = { data, updatedAt, contextMeta };
          persistCache();
        }
        return {
          key,
          data,
          fromCache: false,
          updatedAt,
          contextMeta
        };
      }).finally(() => {
        if (key && pending.get(key) === request) {
          pending.delete(key);
        }
      });
      if (key) {
        pending.set(key, request);
      }
      return request;
    }
    async function polish(settings, snapshot, input = {}, callOptions = {}) {
      return polishFetcher(settings, snapshot, input, callOptions);
    }
    function clear() {
      cache = {};
      persistCache();
    }
    return {
      peekSuggestions,
      resolveSuggestions,
      polish,
      clear
    };
  }

  // src/core/season.js
  var CHINESE_DIGITS = {
    零: 0,
    "〇": 0,
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9
  };
  var ROMAN_NUMERALS = {
    i: 1,
    ii: 2,
    iii: 3,
    iv: 4,
    v: 5,
    vi: 6,
    vii: 7,
    viii: 8,
    ix: 9,
    x: 10
  };
  var SEASON_PATTERNS = [
    {
      pattern: /第\s*([0-9一二两三四五六七八九十百零〇]+)\s*[季期部篇]/iu,
      number: (value) => parsePositiveInteger(value)
    },
    {
      pattern: /\bseason\s*0*([0-9]{1,2})\b/iu,
      number: (value) => parsePositiveInteger(value)
    },
    {
      pattern: /\b0*([0-9]{1,2})(?:st|nd|rd|th)\s+season\b/iu,
      number: (value) => parsePositiveInteger(value)
    },
    {
      pattern: /\bpart\s*0*([0-9]{1,2})\b/iu,
      number: (value) => parsePositiveInteger(value)
    },
    {
      pattern: /\bs0*([1-9][0-9]?)\b/iu,
      number: (value) => parsePositiveInteger(value)
    },
    {
      pattern: /(?:^|[\s:：·\-])([ivx]{1,8})(?=\s*(?:season|part)\b|$)/iu,
      number: (value) => ROMAN_NUMERALS[value.toLocaleLowerCase()] ?? null
    }
  ];
  function parsePositiveInteger(value) {
    const number = Number(value);
    return Number.isInteger(number) && number >= 1 && number <= 99 ? number : null;
  }
  function parseChineseNumber(value) {
    const text = String(value ?? "").trim();
    if (!text) {
      return null;
    }
    if (/^\d+$/u.test(text)) {
      return parsePositiveInteger(text);
    }
    let total = 0;
    let current = 0;
    for (const character of text) {
      if (Object.hasOwn(CHINESE_DIGITS, character)) {
        current = CHINESE_DIGITS[character];
        continue;
      }
      if (character === "十") {
        total += (current || 1) * 10;
        current = 0;
        continue;
      }
      if (character === "百") {
        total += (current || 1) * 100;
        current = 0;
        continue;
      }
      return null;
    }
    const number = total + current;
    return Number.isInteger(number) && number >= 1 && number <= 99 ? number : null;
  }
  function parseSeasonLabel(value) {
    const text = String(value ?? "").normalize("NFKC").trim();
    if (!text) {
      return { number: null, label: null };
    }
    for (const candidate of SEASON_PATTERNS) {
      const match = text.match(candidate.pattern);
      if (!match) {
        continue;
      }
      const raw = match[1];
      const number = /^[0-9]+$/u.test(raw) ? parsePositiveInteger(raw) : candidate.number(raw) ?? parseChineseNumber(raw);
      if (number) {
        return {
          number,
          label: `第${number}季`
        };
      }
    }
    return { number: null, label: null };
  }
  function coerceYear(value) {
    const match = String(value ?? "").match(/^(\d{4})/u);
    return match ? Number(match[1]) : null;
  }
  function coerceSeasonNumber(value) {
    const number = Number(value);
    return Number.isInteger(number) && number >= 1 && number <= 99 ? number : null;
  }
  function createSeasonDescriptor({
    key,
    title,
    names = [],
    begin = null,
    year = null,
    season = null
  } = {}) {
    const explicitNumber = coerceSeasonNumber(season?.number);
    const parsed = [title, ...names].map(parseSeasonLabel).find((candidate) => candidate.number);
    const number = explicitNumber ?? parsed?.number ?? null;
    const label = String(season?.label ?? "").trim() || parsed?.label || (number ? `第${number}季` : null);
    const cleanKey = String(key ?? season?.key ?? "").trim() || null;
    return {
      key: cleanKey,
      number,
      label,
      year: coerceYear(year) ?? coerceYear(begin)
    };
  }
  function seasonLabelFromItem(item) {
    if (item?.season?.label) {
      return String(item.season.label);
    }
    if (item?.season?.number) {
      return `第${item.season.number}季`;
    }
    return parseSeasonLabel(
      [item?.displayTitle, item?.title, ...item?.names ?? []].filter(Boolean).join(" ")
    ).label;
  }

  // src/core/record-jsonl.js
  var ANIME_JSONL_PATH = "data/anime.jsonl";
  var ANIME_INDEX_JSONL_PATH = "data/anime-index.jsonl";
  var WATCHING_JSONL_PATH = "data/watching.jsonl";
  var BACKUP_DIRECTORY = "data/backups";
  var MAX_BACKUP_SNAPSHOTS = 5;
  function cleanString2(value) {
    return String(value ?? "").trim();
  }
  function timestamp(value) {
    const parsed = new Date(value).getTime();
    return Number.isFinite(parsed) ? parsed : 0;
  }
  function uniqueStrings(values) {
    const seen = /* @__PURE__ */ new Set();
    const result = [];
    for (const value of values) {
      const cleaned = cleanString2(value);
      const key = cleaned.toLocaleLowerCase();
      if (!cleaned || seen.has(key)) {
        continue;
      }
      seen.add(key);
      result.push(cleaned);
    }
    return result;
  }
  function parseJsonl(text, label = "JSONL") {
    const records = [];
    const lines = String(text ?? "").split(/\r?\n/u);
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index].trim();
      if (!line) {
        continue;
      }
      let record;
      try {
        record = JSON.parse(line);
      } catch (error) {
        throw new Error(`${label} 第 ${index + 1} 行不是有效 JSON: ${error.message}`);
      }
      if (!record || typeof record !== "object" || Array.isArray(record)) {
        throw new Error(`${label} 第 ${index + 1} 行必须是 JSON 对象`);
      }
      records.push(record);
    }
    return records;
  }
  function serializeJsonl(records) {
    const lines = (records ?? []).map((record) => JSON.stringify(record));
    return lines.length ? `${lines.join("\n")}
` : "";
  }
  function sortRecordsById(records) {
    return [...records ?? []].sort(
      (left, right) => cleanString2(left?.id).localeCompare(cleanString2(right?.id), "zh-CN")
    );
  }
  function chooseLatestRecord(existing, incoming) {
    if (!existing) {
      return incoming;
    }
    if (!incoming) {
      return existing;
    }
    return timestamp(incoming.updatedAt) >= timestamp(existing.updatedAt) ? incoming : existing;
  }
  function upsertRecord(records, incoming) {
    const next = [];
    let replaced = false;
    for (const record of records ?? []) {
      if (cleanString2(record?.id) !== cleanString2(incoming?.id)) {
        next.push(record);
        continue;
      }
      next.push(chooseLatestRecord(record, incoming));
      replaced = true;
    }
    if (!replaced) {
      next.push(incoming);
    }
    return sortRecordsById(next);
  }
  function removeRecordsById(records, recordIds) {
    const targets = new Set(
      (recordIds ?? []).map((id) => cleanString2(id)).filter(Boolean)
    );
    if (!targets.size) {
      return {
        records: sortRecordsById(records ?? []),
        removed: []
      };
    }
    const remaining = [];
    const removed = [];
    for (const record of records ?? []) {
      if (targets.has(cleanString2(record?.id))) {
        removed.push(record);
      } else {
        remaining.push(record);
      }
    }
    return {
      records: sortRecordsById(remaining),
      removed
    };
  }
  function reviewExcerpt(review) {
    return cleanString2(review).replace(/[`*_>#~\[\]()]/gu, " ").replace(/\s+/gu, " ").trim().slice(0, 180);
  }
  function indexRecordFromRecord(record) {
    return {
      schemaVersion: 1,
      id: cleanString2(record.id),
      title: cleanString2(record.title),
      aliases: uniqueStrings([
        record.match?.matchedTitle,
        ...Array.isArray(record.names) ? record.names : []
      ]),
      rating: record.rating === null || record.rating === void 0 ? null : Number(record.rating),
      reviewExcerpt: reviewExcerpt(record.review),
      coverUrl: record.coverUrl ?? null,
      externalIds: record.externalIds ?? {},
      season: record.season ?? null,
      match: {
        status: record.match?.status ?? "unmatched",
        method: record.match?.method ?? "manual",
        confidence: Number(record.match?.confidence) || 0,
        matchedTitle: record.match?.matchedTitle ?? null
      },
      createdAt: record.createdAt ?? null,
      updatedAt: record.updatedAt ?? null,
      deletedAt: record.deletedAt ?? null
    };
  }
  function buildAnimeIndex(records) {
    return sortRecordsById(records ?? []).map(indexRecordFromRecord).sort((left, right) => left.id.localeCompare(right.id, "zh-CN"));
  }
  function createBackupSnapshot({
    animeText = "",
    indexText = "",
    watchingText = void 0,
    createdAt = (/* @__PURE__ */ new Date()).toISOString()
  } = {}) {
    const snapshot = {
      schemaVersion: 1,
      kind: "anime-library-backup",
      createdAt,
      animeText,
      indexText
    };
    if (watchingText !== void 0) {
      snapshot.watchingText = String(watchingText ?? "");
    }
    return snapshot;
  }

  // src/core/github-records.js
  var TEMPLATE_REPOSITORY = "zjsycwmrbig/MyAnimeLife";
  var TEMPLATE_GENERATE_URL = `https://github.com/${TEMPLATE_REPOSITORY}/generate`;
  var TEMPLATE_REPOSITORY_API_URL = `https://api.github.com/repos/${TEMPLATE_REPOSITORY}`;
  var FINE_GRAINED_TOKEN_URL = "https://github.com/settings/personal-access-tokens/new";
  var GITHUB_PAGES_DOCS_URL = "https://docs.github.com/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site";
  var API_ROOT = "https://api.github.com";
  var MAX_REVIEW_LENGTH = 2e4;
  var LIBRARY_CACHE_MS = 5 * 60 * 1e3;
  var DUPLICATE_SCORE_THRESHOLD = 0.72;
  var MAX_PUBLISH_ATTEMPTS = 3;
  var RETRYABLE_GITHUB_STATUS_CODES = /* @__PURE__ */ new Set([
    408,
    425,
    429,
    500,
    502,
    503,
    504
  ]);
  var DuplicateRecordError = class extends Error {
    constructor(duplicates, scannedCount = 0, options = {}) {
      super(`发现 ${duplicates.length} 条疑似重复记录，请确认如何处理`);
      this.name = "DuplicateRecordError";
      this.code = "DUPLICATE_RECORDS";
      this.duplicates = duplicates;
      this.scannedCount = scannedCount;
      if (options.archiveFromWatching) {
        this.archiveFromWatching = true;
      }
      if (options.watchingRecordId) {
        this.watchingRecordId = cleanString3(options.watchingRecordId) || null;
      }
    }
  };
  var AlreadyArchivedError = class extends Error {
    constructor(existingRecord) {
      const title = cleanString3(existingRecord?.title) || "该番剧";
      const scoreHint = hasNumericRating(existingRecord) ? `（当前评分 ${existingRecord.rating}/10）` : "（已归档）";
      super(`《${title}》已在已评分档案库中${scoreHint}，无法重复加入正在追`);
      this.name = "AlreadyArchivedError";
      this.code = "ALREADY_ARCHIVED";
      this.existingRecord = existingRecord ?? null;
    }
  };
  function cleanString3(value) {
    return String(value ?? "").trim();
  }
  function commitTitle(value) {
    return cleanString3(value).replace(/\s+/gu, " ").slice(0, 48);
  }
  function commitTitleSummary(records, limit = 5) {
    const titles = [...new Set(
      (records ?? []).map((record) => commitTitle(record?.title)).filter(Boolean)
    )];
    if (!titles.length) {
      return "";
    }
    const visible = titles.slice(0, limit);
    const suffix = titles.length > visible.length ? ` 等 ${titles.length} 部` : "";
    return `${visible.join("、")}${suffix}`;
  }
  function fnv1a(text) {
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
  }
  function createDuplicateRecordId(baseId, records, now) {
    const occupiedIds = new Set(
      (records ?? []).map((record) => cleanString3(record?.id)).filter(Boolean)
    );
    const compactTimestamp = cleanString3(now).replace(/[^0-9a-z]/giu, "").toLocaleLowerCase().slice(0, 20) || fnv1a(now);
    let counter = 1;
    while (counter < 1e3) {
      const suffix = `-copy-${compactTimestamp}${counter > 1 ? `-${counter}` : ""}`;
      const prefix = (cleanString3(baseId) || "anime").slice(
        0,
        Math.max(3, 64 - suffix.length)
      );
      const candidate = `${prefix}${suffix}`;
      if (!occupiedIds.has(candidate)) {
        return candidate;
      }
      counter += 1;
    }
    throw new Error("无法为重复番剧生成新的记录 ID");
  }
  function itemDisplayTitle(item) {
    const chineseName = item?.names?.find(
      (name) => /[\u3400-\u9fff]/u.test(String(name ?? ""))
    );
    return item?.displayTitle || chineseName || item?.title || "";
  }
  function manuallyNormalizeItemId(text) {
    return cleanString3(text).normalize("NFKC").toLocaleLowerCase().replace(/[^a-z0-9\u3400-\u9fff]+/gu, "-").replace(/^-+|-+$/gu, "").slice(0, 46);
  }
  function parseGithubRepository(repositoryUrl) {
    const raw = cleanString3(repositoryUrl);
    if (!raw) {
      throw new Error("请填写 GitHub 仓库地址");
    }
    let owner;
    let repo;
    if (/^[a-z0-9_.-]+\/[a-z0-9_.-]+(?:\.git)?$/iu.test(raw)) {
      [owner, repo] = raw.split("/");
      repo = repo.replace(/\.git$/iu, "");
    } else {
      let parsed;
      try {
        parsed = new URL(raw);
      } catch {
        throw new Error("GitHub 仓库地址格式不正确");
      }
      if (parsed.protocol !== "https:" || !["github.com", "www.github.com"].includes(
        parsed.hostname.toLocaleLowerCase()
      )) {
        throw new Error("仓库地址必须来自 github.com");
      }
      const parts = parsed.pathname.replace(/\.git$/iu, "").split("/").filter(Boolean);
      if (parts.length !== 2) {
        throw new Error("请填写 GitHub 仓库主页地址，例如 owner/repo");
      }
      [owner, repo] = parts;
    }
    if (!/^[a-z0-9_.-]+$/iu.test(owner ?? "") || !/^[a-z0-9_.-]+$/iu.test(repo ?? "")) {
      throw new Error("GitHub 仓库地址格式不正确");
    }
    return {
      owner,
      repo: repo.replace(/\.git$/iu, ""),
      fullName: `${owner}/${repo.replace(/\.git$/iu, "")}`,
      webUrl: `https://github.com/${owner}/${repo.replace(/\.git$/iu, "")}`
    };
  }
  function deriveGithubUrls(repositoryUrl, branch = "main") {
    const repository = parseGithubRepository(repositoryUrl);
    const safeBranch = cleanString3(branch) || "main";
    const pagesBaseUrl = repository.repo.toLocaleLowerCase() === `${repository.owner.toLocaleLowerCase()}.github.io` ? `https://${repository.owner}.github.io/` : `https://${repository.owner}.github.io/${repository.repo}/`;
    return {
      ...repository,
      branch: safeBranch,
      apiUrl: `${API_ROOT}/repos/${encodeURIComponent(
        repository.owner
      )}/${encodeURIComponent(repository.repo)}`,
      pagesBaseUrl,
      pagesLibraryUrl: `${pagesBaseUrl}data/library.json`,
      rawLibraryUrl: `https://raw.githubusercontent.com/${repository.owner}/${repository.repo}/${safeBranch.split("/").map(encodeURIComponent).join("/")}/dist/data/library.json`,
      contentsUrl: `${API_ROOT}/repos/${encodeURIComponent(
        repository.owner
      )}/${encodeURIComponent(repository.repo)}/contents`
    };
  }
  function externalIdsForItem(item, selectedResult = null) {
    const sites = item?.sites ?? {};
    const candidateSites = selectedResult?.item?.sites ?? {};
    const result = {};
    const bangumi = cleanString3(sites.bangumi ?? candidateSites.bangumi);
    const bilibiliMedia = cleanString3(
      sites.bilibili ?? candidateSites.bilibili
    );
    const anilist = cleanString3(
      sites.aniList ?? sites.anilist ?? candidateSites.aniList ?? candidateSites.anilist
    );
    const mal = cleanString3(sites.mal ?? candidateSites.mal);
    const bilibiliSeason = cleanString3(
      selectedResult?.bilibiliMetadata?.seasonId ?? selectedResult?.seasonId ?? item?.season?.bilibiliSeason
    );
    if (bangumi) {
      result.bangumi = bangumi;
    }
    if (bilibiliMedia) {
      result.bilibiliMedia = bilibiliMedia;
    }
    if (bilibiliSeason) {
      result.bilibiliSeason = bilibiliSeason;
    }
    if (anilist) {
      result.anilist = anilist;
    }
    if (mal) {
      result.mal = mal;
    }
    return result;
  }
  function recordIdsForItem(item, selectedResult = null) {
    const externalIds = externalIdsForItem(item, selectedResult);
    const ids = [
      externalIds.bilibiliSeason ? `bili-ss${externalIds.bilibiliSeason}` : null,
      externalIds.bilibiliMedia ? `bili-${externalIds.bilibiliMedia}` : null,
      externalIds.bangumi ? `bgm-${externalIds.bangumi}` : null,
      externalIds.anilist ? `anilist-${externalIds.anilist}` : null,
      externalIds.mal ? `mal-${externalIds.mal}` : null
    ].filter(Boolean);
    if (!ids.length) {
      const title = itemDisplayTitle(item) || "untitled";
      const slug = manuallyNormalizeItemId(title) || "untitled";
      ids.push(`manual-${slug}-${fnv1a(title)}`.slice(0, 64));
    }
    return [...new Set(ids)];
  }
  function recordIdentityTokens(record) {
    const externalIds = record?.externalIds ?? {};
    return [
      cleanString3(record?.id),
      cleanString3(externalIds.bilibiliSeason) ? `bili-ss${cleanString3(externalIds.bilibiliSeason)}` : "",
      cleanString3(externalIds.bilibiliMedia) ? `bili-${cleanString3(externalIds.bilibiliMedia)}` : "",
      cleanString3(externalIds.bangumi) ? `bgm-${cleanString3(externalIds.bangumi)}` : "",
      cleanString3(externalIds.anilist) ? `anilist-${cleanString3(externalIds.anilist)}` : "",
      cleanString3(externalIds.mal) ? `mal-${cleanString3(externalIds.mal)}` : ""
    ].filter(Boolean);
  }
  function findActiveRecordMatches(records, ids, preferredId = null) {
    const active = (records ?? []).filter(isActiveRecord);
    const preferred = cleanString3(preferredId);
    const idSet = new Set((ids ?? []).map(cleanString3).filter(Boolean));
    const matches = [];
    const seen = /* @__PURE__ */ new Set();
    const pushMatch = (entry) => {
      const key = cleanString3(entry?.id);
      if (!entry || key && seen.has(key)) {
        return;
      }
      if (key) {
        seen.add(key);
      }
      matches.push(entry);
    };
    if (preferred) {
      for (const entry of active) {
        if (cleanString3(entry.id) === preferred) {
          pushMatch(entry);
        }
      }
    }
    for (const entry of active) {
      if (idSet.has(cleanString3(entry.id))) {
        pushMatch(entry);
      }
    }
    for (const entry of active) {
      if (recordIdentityTokens(entry).some((token) => idSet.has(token))) {
        pushMatch(entry);
      }
    }
    return matches;
  }
  function findActiveRecordMatch(records, ids, preferredId = null) {
    return findActiveRecordMatches(records, ids, preferredId)[0] ?? null;
  }
  function seasonKeyFromExternalIds(externalIds = {}) {
    for (const [source, id] of Object.entries(externalIds)) {
      if (cleanString3(id)) {
        return `${source}:${cleanString3(id)}`;
      }
    }
    return null;
  }
  function seasonForItem(item, selectedResult = null) {
    if (!item) {
      return null;
    }
    const externalIds = externalIdsForItem(item, selectedResult);
    const bilibiliMetadata = selectedResult?.bilibiliMetadata ?? null;
    return createSeasonDescriptor({
      key: cleanString3(item.season?.key) || cleanString3(item.id) || seasonKeyFromExternalIds(externalIds),
      title: itemDisplayTitle(item),
      names: [
        item.title,
        ...Array.isArray(item.names) ? item.names : [],
        bilibiliMetadata?.seasonTitle,
        bilibiliMetadata?.title
      ].filter(Boolean),
      begin: item.begin,
      year: item.year,
      season: item.season
    });
  }
  function seasonForRecord(record) {
    if (!record) {
      return null;
    }
    return createSeasonDescriptor({
      key: cleanString3(record.season?.key) || cleanString3(record.id) || seasonKeyFromExternalIds(record.externalIds),
      title: record.title,
      names: [record.match?.matchedTitle].filter(Boolean),
      begin: record.season?.begin ?? record.begin,
      year: record.season?.year,
      season: record.season
    });
  }
  function sanitizeRating(value, fallback = null) {
    if (value === null || value === void 0 || cleanString3(value) === "") {
      return fallback;
    }
    const rating = Number(value);
    return Number.isFinite(rating) && rating >= 0 && rating <= 10 ? Math.round(rating * 10) / 10 : fallback;
  }
  function nextRecordTimestamp(previous, now) {
    const currentTime = new Date(now).getTime();
    const previousTime = new Date(previous).getTime();
    if (Number.isFinite(currentTime) && Number.isFinite(previousTime) && currentTime <= previousTime) {
      return new Date(previousTime + 1).toISOString();
    }
    return now;
  }
  function matchMethod(selectedResult, aiResult) {
    if (selectedResult?.manualSelection) {
      return "manual";
    }
    const matchedBy = Array.isArray(selectedResult?.matchedBy) ? selectedResult.matchedBy : [];
    if (matchedBy.some(
      (method) => ["bilibili-id", "bilibili-api-id", "site-id"].includes(method)
    )) {
      return "site-id";
    }
    if (matchedBy.includes("exact")) {
      return "title-exact";
    }
    if (matchedBy.some((method) => ["fuzzy", "substring"].includes(method))) {
      return "title-fuzzy";
    }
    return aiResult ? "ai" : "manual";
  }
  function createAnimeRecord({
    item,
    selectedResult = null,
    aiResult = null,
    id,
    rating,
    review,
    now = (/* @__PURE__ */ new Date()).toISOString()
  }) {
    const title = itemDisplayTitle(item).slice(0, 200);
    if (!title) {
      throw new Error("无法为没有标题的番剧创建 GitHub 记录");
    }
    const manual = Boolean(selectedResult?.manualSelection);
    const externalIds = externalIdsForItem(item, selectedResult);
    return {
      $schema: "../../schemas/anime.schema.json",
      schemaVersion: 1,
      id,
      title,
      rating: sanitizeRating(rating),
      review: cleanString3(review).slice(0, MAX_REVIEW_LENGTH),
      coverUrl: normalizeCoverUrl(item?.coverUrl),
      note: "",
      externalIds,
      season: seasonForItem(item, selectedResult),
      match: {
        status: manual ? "manual" : "matched",
        method: matchMethod(selectedResult, aiResult),
        source: "bangumi-data",
        confidence: Math.max(
          0,
          Math.min(1, Number(selectedResult?.confidence) || (manual ? 1 : 0))
        ),
        matchedTitle: cleanString3(item?.title) || null,
        matchedAt: now
      },
      createdAt: now,
      updatedAt: now
    };
  }
  function mergeAnimeRecord(existingRecord, {
    item,
    selectedResult = null,
    aiResult = null,
    id,
    rating,
    review,
    now = (/* @__PURE__ */ new Date()).toISOString()
  }) {
    if (!existingRecord) {
      return createAnimeRecord({
        item,
        selectedResult,
        aiResult,
        id,
        rating,
        review,
        now
      });
    }
    const updated = {
      ...existingRecord,
      $schema: "../../schemas/anime.schema.json",
      id: cleanString3(existingRecord.id) || id,
      rating: sanitizeRating(rating),
      review: cleanString3(review).slice(0, MAX_REVIEW_LENGTH),
      updatedAt: nextRecordTimestamp(existingRecord.updatedAt, now)
    };
    delete updated.watchedEpisode;
    delete updated.deletedAt;
    const season = seasonForItem(item, selectedResult);
    if (season) {
      updated.season = season;
    }
    return updated;
  }
  function createWatchingRecord({
    item,
    selectedResult = null,
    aiResult = null,
    id,
    rating,
    review,
    watchedEpisode = null,
    now = (/* @__PURE__ */ new Date()).toISOString()
  }) {
    const base = createAnimeRecord({
      item,
      selectedResult,
      aiResult,
      id,
      rating,
      review,
      now
    });
    return {
      ...base,
      $schema: "../../schemas/watching.schema.json",
      watchedEpisode: sanitizeWatchedEpisode(watchedEpisode, null)
    };
  }
  function mergeWatchingRecord(existingRecord, {
    item,
    selectedResult = null,
    aiResult = null,
    id,
    rating,
    review,
    watchedEpisode = null,
    now = (/* @__PURE__ */ new Date()).toISOString()
  }) {
    if (!existingRecord) {
      return createWatchingRecord({
        item,
        selectedResult,
        aiResult,
        id,
        rating,
        review,
        watchedEpisode,
        now
      });
    }
    const incomingExternalIds = externalIdsForItem(item, selectedResult);
    const mergedExternalIds = {
      ...existingRecord.externalIds ?? {},
      ...incomingExternalIds
    };
    const updated = {
      ...existingRecord,
      $schema: "../../schemas/watching.schema.json",
      id: cleanString3(existingRecord.id) || id,
      rating: sanitizeRating(rating),
      review: cleanString3(review).slice(0, MAX_REVIEW_LENGTH),
      watchedEpisode: sanitizeWatchedEpisode(watchedEpisode, null),
      coverUrl: normalizeCoverUrl(existingRecord.coverUrl) || normalizeCoverUrl(item?.coverUrl),
      externalIds: mergedExternalIds,
      updatedAt: nextRecordTimestamp(existingRecord.updatedAt, now)
    };
    delete updated.deletedAt;
    const season = seasonForItem(item, selectedResult);
    if (season) {
      updated.season = season;
    }
    return updated;
  }
  function normalizeComparable(value) {
    return normalizeTitle(value);
  }
  function titleSimilarity(left, right) {
    const a = normalizeComparable(left);
    const b = normalizeComparable(right);
    if (!a || !b) {
      return 0;
    }
    if (a === b) {
      return 1;
    }
    const shorter = a.length <= b.length ? a : b;
    const longer = a.length > b.length ? a : b;
    if (shorter.length >= 4 && longer.includes(shorter)) {
      return 0.92;
    }
    const leftPairs = /* @__PURE__ */ new Map();
    for (let index = 0; index < a.length - 1; index += 1) {
      const pair = a.slice(index, index + 2);
      leftPairs.set(pair, (leftPairs.get(pair) ?? 0) + 1);
    }
    let overlap = 0;
    for (let index = 0; index < b.length - 1; index += 1) {
      const pair = b.slice(index, index + 2);
      const count = leftPairs.get(pair) ?? 0;
      if (count) {
        overlap += 1;
        leftPairs.set(pair, count - 1);
      }
    }
    const total = Math.max(0, a.length - 1) + Math.max(0, b.length - 1);
    return total ? overlap * 2 / total : 0;
  }
  function bestTitleSimilarity(incomingTitles, existingTitles) {
    let best = 0;
    for (const incoming of incomingTitles) {
      for (const existing of existingTitles) {
        best = Math.max(best, titleSimilarity(incoming, existing));
      }
    }
    return best;
  }
  function duplicateCandidate(incoming, existing, score, reason, titleScore, kind = "similar") {
    return {
      kind,
      id: cleanString3(existing.id) || null,
      title: itemDisplayTitle(existing) || cleanString3(existing.title),
      season: seasonForRecord(existing),
      score: Math.round(score * 100) / 100,
      reason,
      titleScore: Math.round(titleScore * 100) / 100,
      updatedAt: cleanString3(existing.updatedAt) || null
    };
  }
  function compareRecordDuplicate({
    item,
    selectedResult,
    aiResult,
    existing
  }) {
    const incomingIds = recordIdsForItem(item, selectedResult);
    const existingIdentityTokens = new Set(recordIdentityTokens(existing));
    const matchingIds = incomingIds.filter(
      (id) => existingIdentityTokens.has(cleanString3(id))
    );
    if (matchingIds.length) {
      return duplicateCandidate(
        item,
        existing,
        1,
        `个人仓库中已存在同一番剧：${matchingIds.join("、")}`,
        1,
        "existing"
      );
    }
    const incomingSeason = seasonForItem(item, selectedResult);
    const existingSeason = seasonForRecord(existing);
    if (incomingSeason?.number && existingSeason?.number && incomingSeason.number !== existingSeason.number) {
      return null;
    }
    if (incomingSeason?.year && existingSeason?.year && incomingSeason.year !== existingSeason.year) {
      return null;
    }
    const incomingExternalIds = externalIdsForItem(item, selectedResult);
    const existingExternalIds = existing?.externalIds ?? {};
    const sharedExternalIds = Object.entries(incomingExternalIds).filter(
      ([source, id]) => cleanString3(id) && cleanString3(existingExternalIds[source]) === cleanString3(id)
    );
    if (sharedExternalIds.length) {
      return duplicateCandidate(
        item,
        existing,
        1,
        `相同站点索引：${sharedExternalIds.map(([source, id]) => `${source}:${id}`).join("、")}`,
        1,
        "existing"
      );
    }
    const incomingTitles = [
      itemDisplayTitle(item),
      item?.title,
      ...item?.names ?? [],
      aiResult?.title,
      ...aiResult?.alternateTitles ?? []
    ].map(cleanString3).filter(Boolean);
    const existingTitles = [
      existing?.title,
      existing?.match?.matchedTitle,
      ...existing?.aliases ?? []
    ].map(cleanString3).filter(Boolean);
    const titleScore = bestTitleSimilarity(incomingTitles, existingTitles);
    let score = 0;
    let reason = "";
    if (incomingSeason?.key && existingSeason?.key && incomingSeason.key === existingSeason.key) {
      score = 0.98;
      reason = "相同季度身份";
    } else if (incomingSeason?.number && existingSeason?.number && incomingSeason.number === existingSeason.number && titleScore >= 0.86) {
      score = 0.94;
      reason = `同一季度：第${incomingSeason.number}季`;
    } else if (titleScore === 1) {
      score = 0.86;
      reason = "标题完全一致，季度信息不足以区分";
    } else if (titleScore >= 0.9) {
      score = 0.79;
      reason = "标题高度相似，季度信息不足以区分";
    } else if (titleScore >= 0.82) {
      score = 0.73;
      reason = "标题较相似，建议人工确认";
    }
    return score >= DUPLICATE_SCORE_THRESHOLD ? duplicateCandidate(item, existing, score, reason, titleScore) : null;
  }
  function encodeBase64Utf8(text) {
    const bytes = new TextEncoder().encode(text);
    let binary = "";
    for (const byte of bytes) {
      binary += String.fromCharCode(byte);
    }
    return btoa(binary);
  }
  function decodeBase64Utf8(value) {
    const binary = atob(String(value ?? "").replace(/\s+/gu, ""));
    const bytes = Uint8Array.from(
      binary,
      (character) => character.charCodeAt(0)
    );
    return new TextDecoder().decode(bytes);
  }
  function githubHeaders(token, includeContentType = false) {
    const headers = {
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28"
    };
    if (includeContentType) {
      headers["Content-Type"] = "application/json; charset=utf-8";
    }
    if (cleanString3(token)) {
      headers.Authorization = `Bearer ${cleanString3(token)}`;
    }
    return headers;
  }
  function isNotFound(error) {
    if (Number(error?.status) === 404) {
      return true;
    }
    return /^HTTP 404\b/u.test(toErrorMessage(error));
  }
  function isConflict(error) {
    return [409, 422].includes(Number(error?.status));
  }
  function isRetryableGithubError(error) {
    if (!error) {
      return false;
    }
    if (Number(error.status) === 0 || RETRYABLE_GITHUB_STATUS_CODES.has(Number(error.status))) {
      return true;
    }
    return Number(error.status) === 403 && (Number(error.retryAfterMs) > 0 || /rate limit|secondary rate|abuse detection/iu.test(
      String(error.body ?? error.message ?? "")
    ));
  }
  function encodePath(value) {
    return String(value).split("/").map((segment) => encodeURIComponent(segment)).join("/");
  }
  function reportProgress(options, phase, message, detail = {}) {
    try {
      options?.onProgress?.({
        phase,
        message,
        at: (/* @__PURE__ */ new Date()).toISOString(),
        ...detail
      });
    } catch {
    }
  }
  function progressRetryHandler(options, phase, label) {
    return (retry) => {
      const seconds = Math.max(1, Math.ceil(Number(retry.delayMs) / 1e3));
      reportProgress(
        options,
        "retry",
        `${label}遇到临时网络问题，${seconds} 秒后自动重试（${retry.nextAttempt}/${retry.maxAttempts}）`,
        {
          attempt: retry.attempt,
          nextAttempt: retry.nextAttempt,
          maxAttempts: retry.maxAttempts,
          delayMs: retry.delayMs,
          status: retry.status,
          networkRetry: true
        }
      );
    };
  }
  function parseContentResponse(payload, path) {
    if (!payload || typeof payload !== "object") {
      throw new Error("GitHub 返回了无效的文件内容");
    }
    const file = payload.content && typeof payload.content === "object" ? payload.content : payload;
    if (!Object.hasOwn(file, "content")) {
      return {
        text: "",
        sha: cleanString3(file.sha),
        htmlUrl: cleanString3(file.html_url),
        path: cleanString3(file.path) || path,
        exists: false
      };
    }
    const text = file.encoding === "base64" ? decodeBase64Utf8(file.content) : String(file.content ?? "");
    return {
      text,
      sha: cleanString3(file.sha),
      htmlUrl: cleanString3(file.html_url),
      path: cleanString3(file.path) || path,
      exists: true
    };
  }
  var GitHubRecordsService = class {
    constructor({
      settingsStore = null,
      requestJsonImpl = requestJson,
      now = () => (/* @__PURE__ */ new Date()).toISOString(),
      sleepImpl = (delay) => new Promise((resolve) => setTimeout(resolve, delay)),
      retryBaseDelayMs = 700
    } = {}) {
      this.settingsStore = settingsStore;
      this.requestJson = requestJsonImpl;
      this.now = now;
      this.sleep = sleepImpl;
      this.retryBaseDelayMs = Math.max(0, Number(retryBaseDelayMs) || 0);
      this.fileCache = /* @__PURE__ */ new Map();
    }
    getConfig(override = null) {
      const settings = override ?? this.settingsStore?.get?.()?.github ?? {};
      const repositoryUrl = cleanString3(settings.repositoryUrl);
      const branch = cleanString3(settings.branch) || "main";
      return {
        enabled: Boolean(settings.enabled),
        token: cleanString3(settings.token),
        branch,
        repositoryUrl,
        urls: repositoryUrl ? deriveGithubUrls(repositoryUrl, branch) : null
      };
    }
    assertConfigured(override = null) {
      const config = this.getConfig(override);
      if (!config.enabled) {
        throw new Error("GitHub 同步尚未启用");
      }
      if (!config.urls) {
        throw new Error("请先填写 GitHub 仓库地址");
      }
      return config;
    }
    fileCacheKey(config, filePath) {
      return `${config.urls.fullName}:${config.branch}:${filePath}`;
    }
    contentUrl(config, filePath) {
      return `${config.urls.contentsUrl}/${filePath.split("/").map(encodeURIComponent).join("/")}`;
    }
    async getContentFile(config, filePath, options = {}) {
      const key = this.fileCacheKey(config, filePath);
      const cached = this.fileCache.get(key);
      if (!options.force && cached && Date.now() - cached.cachedAt < LIBRARY_CACHE_MS) {
        return cached.file;
      }
      const ref = cleanString3(options.ref) || config.branch;
      const url = `${this.contentUrl(config, filePath)}?ref=${encodeURIComponent(
        ref
      )}`;
      try {
        const payload = await this.requestJson(url, {
          headers: githubHeaders(config.token),
          timeout: 2e4,
          onRetry: progressRetryHandler(
            options,
            "load",
            `读取 ${filePath}`
          )
        });
        const file = parseContentResponse(payload, filePath);
        this.fileCache.set(key, { file, cachedAt: Date.now() });
        return file;
      } catch (error) {
        if (isNotFound(error)) {
          const file = {
            text: "",
            sha: null,
            htmlUrl: "",
            path: filePath,
            exists: false
          };
          this.fileCache.set(key, { file, cachedAt: Date.now() });
          return file;
        }
        throw error;
      }
    }
    async getIndexRecords(config, options = {}) {
      const indexFile = await this.getContentFile(
        config,
        ANIME_INDEX_JSONL_PATH,
        options
      );
      if (indexFile.exists) {
        return parseJsonl(indexFile.text, ANIME_INDEX_JSONL_PATH);
      }
      const library = await this.loadLibrary(config, options);
      return buildAnimeIndex(library.records);
    }
    async loadLibrary(config, options = {}) {
      const [animeFile, indexFile] = await Promise.all([
        this.getContentFile(config, ANIME_JSONL_PATH, options),
        this.getContentFile(config, ANIME_INDEX_JSONL_PATH, options)
      ]);
      const records = parseJsonl(animeFile.text, ANIME_JSONL_PATH);
      const index = indexFile.exists ? parseJsonl(indexFile.text, ANIME_INDEX_JSONL_PATH) : buildAnimeIndex(records);
      return {
        records,
        index,
        animeFile,
        indexFile
      };
    }
    async loadWatching(config, options = {}) {
      const watchingFile = await this.getContentFile(
        config,
        WATCHING_JSONL_PATH,
        options
      );
      const records = watchingFile.exists ? parseJsonl(watchingFile.text, WATCHING_JSONL_PATH) : [];
      return {
        records,
        watchingFile
      };
    }
    async listDirectoryFiles(config, directory, options = {}) {
      const ref = cleanString3(options.ref) || config.branch;
      const url = `${this.contentUrl(config, directory)}?ref=${encodeURIComponent(
        ref
      )}`;
      let payload;
      try {
        payload = await this.requestJson(url, {
          headers: githubHeaders(config.token),
          timeout: 2e4,
          onRetry: progressRetryHandler(
            options,
            "load",
            `读取目录 ${directory}`
          )
        });
      } catch (error) {
        if (isNotFound(error)) {
          return [];
        }
        throw error;
      }
      if (!Array.isArray(payload)) {
        throw new Error(`GitHub 目录 ${directory} 返回了无效内容`);
      }
      return payload.filter(
        (entry) => entry?.type === "file" && (!options.extension || String(entry?.name ?? "").toLocaleLowerCase().endsWith(
          options.extension.toLocaleLowerCase()
        ))
      ).map((entry) => ({
        name: String(entry.name),
        path: cleanString3(entry.path),
        sha: cleanString3(entry.sha)
      })).filter((entry) => entry.name && entry.path);
    }
    async listRecords(config, options = {}) {
      const library = await this.loadLibrary(config, options);
      return library.records;
    }
    inspectDuplicateRecords(records, { item, selectedResult, aiResult, excludeIds }) {
      const excluded = new Set(
        (excludeIds ?? []).map((id) => cleanString3(id)).filter(Boolean)
      );
      const activeRecords = (records ?? []).filter(isActiveRecord);
      const duplicates = activeRecords.filter(({ id }) => !excluded.has(cleanString3(id))).map(
        (record) => compareRecordDuplicate({
          item,
          selectedResult,
          aiResult,
          existing: record
        })
      ).filter(Boolean).sort((left, right) => right.score - left.score).slice(0, 8);
      return {
        duplicates,
        scannedCount: activeRecords.length
      };
    }
    async inspectDuplicates({
      item,
      selectedResult = null,
      aiResult = null,
      excludeIds = []
    }) {
      const config = this.assertConfigured();
      if (!item) {
        return { duplicates: [], scannedCount: 0 };
      }
      const records = await this.getIndexRecords(config);
      return this.inspectDuplicateRecords(records, {
        item,
        selectedResult,
        aiResult,
        excludeIds
      });
    }
    async findRecord(item, selectedResult = null) {
      const config = this.assertConfigured();
      const ids = recordIdsForItem(item, selectedResult);
      const [library, watching] = await Promise.all([
        this.loadLibrary(config),
        this.loadWatching(config)
      ]);
      const archivedRecord = findActiveRecordMatch(library.records, ids);
      if (archivedRecord) {
        return {
          id: cleanString3(archivedRecord.id),
          record: archivedRecord,
          sha: library.animeFile.sha,
          htmlUrl: library.animeFile.htmlUrl,
          path: library.animeFile.path || ANIME_JSONL_PATH,
          source: WATCH_MODES.ARCHIVED
        };
      }
      const watchingRecord = findActiveRecordMatch(watching.records, ids);
      if (watchingRecord) {
        return {
          id: cleanString3(watchingRecord.id),
          record: watchingRecord,
          sha: watching.watchingFile.sha,
          htmlUrl: watching.watchingFile.htmlUrl,
          path: watching.watchingFile.path || WATCHING_JSONL_PATH,
          source: WATCH_MODES.WATCHING
        };
      }
      return null;
    }
    async loadForItem(item, selectedResult = null) {
      if (!item) {
        return null;
      }
      try {
        return await this.findRecord(item, selectedResult);
      } catch (error) {
        if (Number(error?.status) === 401 || Number(error?.status) === 403) {
          throw new Error(
            "GitHub 读取失败，请检查 Token 是否仍有效以及 Contents 权限"
          );
        }
        throw error;
      }
    }
    async requestGit(config, path, options = {}) {
      const { onProgress, progressLabel, retryUnsafe = false } = options;
      const requestOptions = {
        method: options.method ?? "GET",
        headers: githubHeaders(
          config.token,
          options.body !== void 0
        ),
        timeout: options.timeout ?? 3e4,
        retryUnsafe,
        maxAttempts: options.maxAttempts ?? 3,
        onRetry: progressRetryHandler(
          { onProgress },
          options.phase ?? "request",
          progressLabel ?? "GitHub 请求"
        )
      };
      if (options.body !== void 0) {
        requestOptions.body = JSON.stringify(options.body);
      }
      return this.requestJson(`${config.urls.apiUrl}${path}`, requestOptions);
    }
    async getBranchHead(config, options = {}) {
      const payload = await this.requestGit(
        config,
        `/git/ref/heads/${encodePath(config.branch)}`,
        {
          ...options,
          progressLabel: "读取远端分支"
        }
      );
      const sha = cleanString3(payload?.object?.sha);
      if (!sha) {
        throw new Error(`找不到 GitHub 分支 ${config.branch}`);
      }
      return sha;
    }
    async loadPublishSnapshot(config, options = {}) {
      reportProgress(
        options,
        "load",
        `正在读取个人仓库最新版本（第 ${options.attempt ?? 1} 次尝试）`,
        {
          attempt: options.attempt ?? 1,
          maxAttempts: MAX_PUBLISH_ATTEMPTS,
          percent: 6
        }
      );
      const headSha = await this.getBranchHead(config, options);
      const commit = await this.requestGit(
        config,
        `/git/commits/${encodeURIComponent(headSha)}`,
        {
          ...options,
          progressLabel: "读取远端提交"
        }
      );
      const baseTreeSha = cleanString3(commit?.tree?.sha);
      if (!baseTreeSha) {
        throw new Error("无法读取远端分支的 Git Tree");
      }
      const [library, watching] = await Promise.all([
        this.loadLibrary(config, {
          force: true,
          ref: headSha,
          onProgress: options.onProgress
        }),
        this.loadWatching(config, {
          force: true,
          ref: headSha,
          onProgress: options.onProgress
        })
      ]);
      reportProgress(
        options,
        "loaded",
        `已读取 ${library.records.length} 条个人记录，正在准备提交`,
        {
          attempt: options.attempt ?? 1,
          maxAttempts: MAX_PUBLISH_ATTEMPTS,
          percent: 18,
          recordCount: library.records.length,
          watchingCount: watching.records.length
        }
      );
      return {
        ...library,
        watchingRecords: watching.records,
        watchingFile: watching.watchingFile,
        headSha,
        baseTreeSha
      };
    }
    async createGitBlob(config, text, options = {}) {
      const payload = await this.requestGit(config, "/git/blobs", {
        method: "POST",
        body: {
          content: encodeBase64Utf8(text),
          encoding: "base64"
        },
        phase: options.phase ?? "data",
        progressLabel: options.progressLabel ?? "上传 Git Blob",
        retryUnsafe: true,
        onProgress: options.onProgress
      });
      const sha = cleanString3(payload?.sha);
      if (!sha) {
        throw new Error("GitHub 没有返回 Git Blob SHA");
      }
      return sha;
    }
    async publishLibrary(config, {
      library,
      records = void 0,
      index = void 0,
      watchingRecords = void 0,
      message,
      onProgress = null
    }) {
      const includeAnime = records !== void 0;
      const animeText = includeAnime ? serializeJsonl(records) : null;
      const indexText = includeAnime ? serializeJsonl(index ?? buildAnimeIndex(records)) : null;
      const prevWatchingText = library.watchingFile?.text ?? "";
      const candidateWatchingText = watchingRecords !== void 0 ? serializeJsonl(watchingRecords) : null;
      const includeWatching = candidateWatchingText !== null && candidateWatchingText !== prevWatchingText;
      const watchingText = includeWatching ? candidateWatchingText : null;
      const prevAnimeText = library.animeFile?.text ?? "";
      const prevIndexText = library.indexFile?.text ?? "";
      const includeWatchingInBackup = Boolean(prevWatchingText) || includeWatching;
      const hasPreviousData = Boolean(
        prevAnimeText || prevIndexText || prevWatchingText
      );
      let backupPath = null;
      let backupText = null;
      let staleBackups = [];
      if (hasPreviousData) {
        const createdAt = this.now();
        const safeTime = cleanString3(createdAt).replace(/[:.]/gu, "-").replace(/[^0-9A-Za-z_-]/gu, "");
        const hashInput = includeWatchingInBackup ? `${prevAnimeText}
${prevIndexText}
${prevWatchingText}` : `${prevAnimeText}
${prevIndexText}`;
        const suffix = fnv1a(hashInput);
        backupPath = `${BACKUP_DIRECTORY}/library-${safeTime}-${suffix}.json`;
        backupText = `${JSON.stringify(
          createBackupSnapshot({
            animeText: prevAnimeText,
            indexText: prevIndexText,
            watchingText: includeWatchingInBackup ? prevWatchingText : void 0,
            createdAt
          }),
          null,
          2
        )}
`;
        reportProgress(
          { onProgress },
          "backup",
          "正在把当前远端数据加入同一个提交的备份",
          { percent: 24 }
        );
      }
      reportProgress(
        { onProgress },
        includeAnime && includeWatching ? "watching" : includeAnime ? "data" : "watching",
        includeAnime && includeWatching ? "正在并行上传已看完档案、索引、在追列表与备份" : includeAnime ? "正在并行上传数据文件、索引与备份" : "正在并行上传正在追数据与备份",
        { percent: 38 }
      );
      const [backupsResult, animeBlob, indexBlob, watchingBlob, backupBlob] = await Promise.all([
        hasPreviousData ? this.listDirectoryFiles(config, BACKUP_DIRECTORY, {
          extension: ".json",
          ref: library.headSha,
          onProgress
        }) : Promise.resolve([]),
        includeAnime ? this.createGitBlob(config, animeText, {
          onProgress,
          phase: "data",
          progressLabel: "上传 anime.jsonl"
        }) : Promise.resolve(null),
        includeAnime ? this.createGitBlob(config, indexText, {
          onProgress,
          phase: "index",
          progressLabel: "上传 anime-index.jsonl"
        }) : Promise.resolve(null),
        includeWatching ? this.createGitBlob(config, watchingText, {
          onProgress,
          phase: "watching",
          progressLabel: "上传 watching.jsonl"
        }) : Promise.resolve(null),
        backupText ? this.createGitBlob(config, backupText, {
          onProgress,
          phase: "backup",
          progressLabel: "上传备份快照"
        }) : Promise.resolve(null)
      ]);
      if (hasPreviousData && backupPath) {
        const backups = [...backupsResult].sort(
          (left, right) => right.name.localeCompare(left.name, "en")
        );
        const backupName = backupPath.split("/").at(-1);
        staleBackups = [
          backupName,
          ...backups.map((backup) => backup.name).filter((name) => name !== backupName)
        ].sort((left, right) => right.localeCompare(left, "en")).slice(MAX_BACKUP_SNAPSHOTS).filter((name) => name !== backupName).map((name) => `${BACKUP_DIRECTORY}/${name}`);
      }
      const treeEntries = [];
      if (includeAnime) {
        treeEntries.push(
          {
            path: ANIME_JSONL_PATH,
            mode: "100644",
            type: "blob",
            sha: animeBlob
          },
          {
            path: ANIME_INDEX_JSONL_PATH,
            mode: "100644",
            type: "blob",
            sha: indexBlob
          }
        );
      }
      if (includeWatching) {
        treeEntries.push({
          path: WATCHING_JSONL_PATH,
          mode: "100644",
          type: "blob",
          sha: watchingBlob
        });
      }
      if (backupPath && backupBlob) {
        treeEntries.push({
          path: backupPath,
          mode: "100644",
          type: "blob",
          sha: backupBlob
        });
      }
      for (const stalePath of staleBackups) {
        treeEntries.push({
          path: stalePath,
          mode: "100644",
          type: "blob",
          sha: null
        });
      }
      reportProgress(
        { onProgress },
        "tree",
        "正在构建数据、索引与备份的原子文件树",
        { percent: 64 }
      );
      const tree = await this.requestGit(config, "/git/trees", {
        method: "POST",
        body: {
          base_tree: library.baseTreeSha,
          tree: treeEntries
        },
        phase: "tree",
        progressLabel: "创建 Git Tree",
        retryUnsafe: true,
        onProgress
      });
      const treeSha = cleanString3(tree?.sha);
      if (!treeSha) {
        throw new Error("GitHub 没有返回新的 Git Tree SHA");
      }
      reportProgress(
        { onProgress },
        "commit",
        "正在创建包含数据、索引和备份的单一提交",
        { percent: 76 }
      );
      const commit = await this.requestGit(config, "/git/commits", {
        method: "POST",
        body: {
          message,
          tree: treeSha,
          parents: [library.headSha]
        },
        phase: "commit",
        progressLabel: "创建 Git Commit",
        retryUnsafe: true,
        onProgress
      });
      const commitSha = cleanString3(commit?.sha);
      if (!commitSha) {
        throw new Error("GitHub 没有返回新的提交 SHA");
      }
      reportProgress(
        { onProgress },
        "publish",
        `正在发布提交 ${commitSha.slice(0, 7)} 到 ${config.branch}`,
        {
          percent: 90,
          commit: commitSha,
          branch: config.branch
        }
      );
      try {
        await this.requestGit(
          config,
          `/git/refs/heads/${encodePath(config.branch)}`,
          {
            method: "PATCH",
            body: { sha: commitSha, force: false },
            phase: "publish",
            progressLabel: "发布远端分支",
            retryUnsafe: false,
            maxAttempts: 1,
            onProgress
          }
        );
      } catch (error) {
        if (isRetryableGithubError(error)) {
          reportProgress(
            { onProgress },
            "verify",
            "发布响应中断，正在核对远端分支是否已经更新",
            { percent: 94 }
          );
          try {
            const currentHead = await this.getBranchHead(config, {
              onProgress
            });
            if (currentHead === commitSha) {
              return {
                commitSha,
                animeText,
                indexText,
                watchingText,
                animeBlob,
                indexBlob,
                watchingBlob,
                backupPath,
                backupBlob
              };
            }
          } catch {
          }
        }
        throw error;
      }
      return {
        commitSha,
        animeText,
        indexText,
        watchingText,
        animeBlob,
        indexBlob,
        watchingBlob,
        backupPath,
        backupBlob
      };
    }
    cachePublishedLibrary(config, published) {
      const htmlBase = `${config.urls.webUrl}/blob/${config.branch}`;
      if (published.animeBlob) {
        this.cacheWrittenFile(
          config,
          ANIME_JSONL_PATH,
          published.animeText,
          {
            content: {
              sha: published.animeBlob,
              path: ANIME_JSONL_PATH,
              html_url: `${htmlBase}/${ANIME_JSONL_PATH}`
            }
          }
        );
      }
      if (published.indexBlob) {
        this.cacheWrittenFile(
          config,
          ANIME_INDEX_JSONL_PATH,
          published.indexText,
          {
            content: {
              sha: published.indexBlob,
              path: ANIME_INDEX_JSONL_PATH,
              html_url: `${htmlBase}/${ANIME_INDEX_JSONL_PATH}`
            }
          }
        );
      }
      if (published.watchingBlob) {
        this.cacheWrittenFile(
          config,
          WATCHING_JSONL_PATH,
          published.watchingText,
          {
            content: {
              sha: published.watchingBlob,
              path: WATCHING_JSONL_PATH,
              html_url: `${htmlBase}/${WATCHING_JSONL_PATH}`
            }
          }
        );
      }
    }
    async waitBeforePublishRetry(options, attempt, error, actionLabel = "保存") {
      const delayMs = Math.min(
        6e3,
        Math.max(1, this.retryBaseDelayMs) * 2 ** (attempt - 1)
      );
      const reason = isConflict(error) ? `远端在${actionLabel}期间出现了新提交` : "GitHub 暂时不可用";
      reportProgress(
        options,
        "retry",
        `${reason}，${Math.max(1, Math.ceil(delayMs / 1e3))} 秒后自动重新读取并重试（${attempt + 1}/${MAX_PUBLISH_ATTEMPTS}）`,
        {
          attempt,
          nextAttempt: attempt + 1,
          maxAttempts: MAX_PUBLISH_ATTEMPTS,
          delayMs,
          status: Number(error?.status) || 0,
          percent: 8
        }
      );
      await this.sleep(delayMs);
    }
    async saveRecord({
      item,
      selectedResult = null,
      aiResult = null,
      rating,
      review,
      allowDuplicates = false,
      replaceExisting = false,
      archiveFromWatching = false,
      watchingRecordId = null,
      onProgress = null
    }) {
      const config = this.assertConfigured();
      const ids = recordIdsForItem(item, selectedResult);
      const requestedAt = this.now();
      const progressOptions = { onProgress };
      for (let attempt = 1; attempt <= MAX_PUBLISH_ATTEMPTS; attempt += 1) {
        try {
          const library = await this.loadPublishSnapshot(config, {
            ...progressOptions,
            attempt
          });
          const idSet = new Set(ids);
          let existing = library.records.find(
            (record) => idSet.has(cleanString3(record.id))
          ) ?? null;
          let existingId = cleanString3(existing?.id) || null;
          const matchedWatching = findActiveRecordMatches(
            library.watchingRecords,
            ids,
            watchingRecordId
          );
          const primaryWatching = matchedWatching[0] ?? null;
          const removedWatchingIds = matchedWatching.map((entry) => cleanString3(entry.id)).filter(Boolean);
          const removedWatchingSet = new Set(removedWatchingIds);
          const nextWatchingRecords = removedWatchingIds.length ? (library.watchingRecords ?? []).filter(
            (entry) => !removedWatchingSet.has(cleanString3(entry.id))
          ) : void 0;
          if (!allowDuplicates || replaceExisting) {
            reportProgress(
              progressOptions,
              "duplicates",
              `正在检查 ${library.index.length} 条索引中的重复项`,
              { percent: 22 }
            );
            const inspection = this.inspectDuplicateRecords(library.index, {
              item,
              selectedResult,
              aiResult
            });
            if (replaceExisting) {
              const exactDuplicate = inspection.duplicates.find(
                (duplicate) => duplicate.kind === "existing"
              );
              if (!exactDuplicate?.id) {
                throw new Error(
                  "未找到可替换的精确番剧记录，请重新识别后再试"
                );
              }
              existing = library.records.find(
                (record) => cleanString3(record.id) === exactDuplicate.id
              ) ?? null;
              existingId = cleanString3(existing?.id) || null;
              if (!existing) {
                throw new Error(
                  "要替换的番剧记录已发生变化，请重新识别后再试"
                );
              }
            } else if (inspection.duplicates.length) {
              throw new DuplicateRecordError(
                inspection.duplicates,
                inspection.scannedCount,
                {
                  archiveFromWatching: Boolean(
                    archiveFromWatching || primaryWatching
                  ),
                  watchingRecordId: cleanString3(watchingRecordId || primaryWatching?.id) || null
                }
              );
            }
          }
          const appendedDuplicate = Boolean(
            allowDuplicates && !replaceExisting && existing
          );
          const replacedExisting = Boolean(replaceExisting && existing);
          const preferredArchivedId = archiveFromWatching && primaryWatching && cleanString3(primaryWatching.id) && String(ids[0] ?? "").startsWith("manual-") ? cleanString3(primaryWatching.id) : ids[0];
          const id = appendedDuplicate ? createDuplicateRecordId(
            existingId ?? preferredArchivedId,
            library.records,
            requestedAt
          ) : existingId ?? preferredArchivedId;
          const merged = appendedDuplicate ? createAnimeRecord({
            item,
            selectedResult,
            aiResult,
            id,
            rating,
            review,
            now: requestedAt
          }) : mergeAnimeRecord(existing, {
            item,
            selectedResult,
            aiResult,
            id,
            rating,
            review,
            now: requestedAt
          });
          if (archiveFromWatching && primaryWatching && !existing) {
            if (cleanString3(primaryWatching.createdAt)) {
              merged.createdAt = primaryWatching.createdAt;
            }
            if (cleanString3(primaryWatching.note) && !cleanString3(merged.note)) {
              merged.note = primaryWatching.note;
            }
            if (!merged.coverUrl && primaryWatching.coverUrl) {
              merged.coverUrl = normalizeCoverUrl(primaryWatching.coverUrl);
            }
            merged.externalIds = {
              ...primaryWatching.externalIds ?? {},
              ...merged.externalIds ?? {}
            };
            merged.updatedAt = nextRecordTimestamp(
              primaryWatching.updatedAt,
              requestedAt
            );
          }
          delete merged.watchedEpisode;
          const archivedFromWatching = Boolean(removedWatchingIds.length);
          const nextRecords = upsertRecord(library.records, merged);
          const nextIndex = buildAnimeIndex(nextRecords);
          const published = await this.publishLibrary(config, {
            library,
            records: nextRecords,
            index: nextIndex,
            watchingRecords: nextWatchingRecords,
            message: `chore(data): ${replacedExisting ? "replace review" : appendedDuplicate ? "append duplicate" : archivedFromWatching ? "archive" : "save"} ${commitTitle(merged.title)} (${id})

Anime: ${commitTitle(merged.title)}
Record-Id: ${id}
Rating: ${merged.rating ?? "unrated"}
` + (archivedFromWatching ? `Archived-From: ${WATCHING_JSONL_PATH}
Removed-Watching-Ids: ${removedWatchingIds.join(", ")}
` : "") + `Source: Tampermonkey userscript`,
            onProgress
          });
          this.cachePublishedLibrary(config, published);
          reportProgress(
            progressOptions,
            "complete",
            `同步完成：提交 ${published.commitSha.slice(0, 7)} 已发布`,
            {
              percent: 100,
              commit: published.commitSha
            }
          );
          return {
            id,
            record: merged,
            source: WATCH_MODES.ARCHIVED,
            appendedDuplicate,
            replacedExisting,
            archivedFromWatching,
            removedWatchingIds,
            commit: published.commitSha,
            sha: published.animeBlob,
            htmlUrl: `${config.urls.webUrl}/blob/${config.branch}/${ANIME_JSONL_PATH}`,
            path: ANIME_JSONL_PATH
          };
        } catch (error) {
          if (attempt >= MAX_PUBLISH_ATTEMPTS || !isConflict(error) && !isRetryableGithubError(error)) {
            throw error;
          }
          await this.waitBeforePublishRetry(
            progressOptions,
            attempt,
            error
          );
        }
      }
      throw new Error("GitHub 记录写入失败，请稍后重试");
    }
    async saveWatchingRecord({
      item,
      selectedResult = null,
      aiResult = null,
      rating = null,
      review = "",
      watchedEpisode = null,
      onProgress = null
    }) {
      const config = this.assertConfigured();
      const normalizedEpisode = parseWatchedEpisodeInput(watchedEpisode);
      const ids = recordIdsForItem(item, selectedResult);
      const requestedAt = this.now();
      const progressOptions = { onProgress };
      for (let attempt = 1; attempt <= MAX_PUBLISH_ATTEMPTS; attempt += 1) {
        try {
          const library = await this.loadPublishSnapshot(config, {
            ...progressOptions,
            attempt
          });
          const archivedConflict = findActiveRecordMatch(library.records, ids);
          if (archivedConflict) {
            throw new AlreadyArchivedError(archivedConflict);
          }
          const existingWatching = findActiveRecordMatch(
            library.watchingRecords,
            ids
          );
          const id = cleanString3(existingWatching?.id) || ids[0];
          const merged = mergeWatchingRecord(existingWatching, {
            item,
            selectedResult,
            aiResult,
            id,
            rating,
            review,
            watchedEpisode: normalizedEpisode,
            now: requestedAt
          });
          const updatedExisting = Boolean(existingWatching);
          const nextWatchingRecords = upsertRecord(
            library.watchingRecords,
            merged
          );
          const published = await this.publishLibrary(config, {
            library,
            watchingRecords: nextWatchingRecords,
            message: `chore(data): ${updatedExisting ? "update watching" : "add watching"} ${commitTitle(merged.title)} (${id})

Anime: ${commitTitle(merged.title)}
Record-Id: ${id}
Rating: ${merged.rating ?? "unrated"}
Watched-Episode: ${merged.watchedEpisode ?? "unset"}
Source: Tampermonkey userscript`,
            onProgress
          });
          this.cachePublishedLibrary(config, published);
          reportProgress(
            progressOptions,
            "complete",
            `同步完成：提交 ${published.commitSha.slice(0, 7)} 已发布`,
            {
              percent: 100,
              commit: published.commitSha
            }
          );
          return {
            id,
            record: merged,
            source: WATCH_MODES.WATCHING,
            updatedExisting,
            commit: published.commitSha,
            sha: published.watchingBlob,
            htmlUrl: `${config.urls.webUrl}/blob/${config.branch}/${WATCHING_JSONL_PATH}`,
            path: WATCHING_JSONL_PATH
          };
        } catch (error) {
          if (attempt >= MAX_PUBLISH_ATTEMPTS || !isConflict(error) && !isRetryableGithubError(error)) {
            throw error;
          }
          await this.waitBeforePublishRetry(
            progressOptions,
            attempt,
            error
          );
        }
      }
      throw new Error("GitHub 在追记录写入失败，请稍后重试");
    }
    async archiveWatchingRecord(params) {
      return this.saveRecord({
        ...params,
        archiveFromWatching: true
      });
    }
    async deleteRecord({
      item = null,
      selectedResult = null,
      recordId = null,
      onProgress = null
    } = {}) {
      const config = this.assertConfigured();
      if (!config.token) {
        throw new Error("请先在设置中填写具备 Contents 写权限的 GitHub Token");
      }
      const preferredId = cleanString3(recordId);
      const ids = item ? recordIdsForItem(item, selectedResult) : [];
      if (!preferredId && !ids.length) {
        throw new Error("缺少要删除的番剧记录标识");
      }
      const progressOptions = { onProgress };
      const htmlBase = `${config.urls.webUrl}/blob/${config.branch}`;
      const resolveNextRemote = (animeRecords, animeSha, watchingRecords, watchingSha) => {
        if (!ids.length) {
          return null;
        }
        const nextArchived = findActiveRecordMatch(animeRecords, ids);
        if (nextArchived) {
          return {
            id: cleanString3(nextArchived.id),
            record: nextArchived,
            sha: animeSha ?? null,
            htmlUrl: `${htmlBase}/${ANIME_JSONL_PATH}`,
            path: ANIME_JSONL_PATH,
            source: WATCH_MODES.ARCHIVED
          };
        }
        const nextWatching = findActiveRecordMatch(watchingRecords, ids);
        if (nextWatching) {
          return {
            id: cleanString3(nextWatching.id),
            record: nextWatching,
            sha: watchingSha ?? null,
            htmlUrl: `${htmlBase}/${WATCHING_JSONL_PATH}`,
            path: WATCHING_JSONL_PATH,
            source: WATCH_MODES.WATCHING
          };
        }
        return null;
      };
      for (let attempt = 1; attempt <= MAX_PUBLISH_ATTEMPTS; attempt += 1) {
        try {
          const library = await this.loadPublishSnapshot(config, {
            ...progressOptions,
            attempt
          });
          const activeRecords = (library.records ?? []).filter(isActiveRecord);
          const target = preferredId ? activeRecords.find(
            (entry) => cleanString3(entry?.id) === preferredId
          ) ?? null : findActiveRecordMatch(activeRecords, ids);
          if (!target) {
            const nextRemote2 = resolveNextRemote(
              library.records,
              library.animeFile?.sha,
              library.watchingRecords,
              library.watchingFile?.sha
            );
            reportProgress(
              progressOptions,
              "complete",
              "远端已评分档案中已不存在该记录",
              { percent: 100 }
            );
            return {
              deleted: false,
              alreadyDeleted: true,
              id: preferredId || ids[0] || null,
              deletedRecord: null,
              deletedAt: null,
              remainingCount: activeRecords.length,
              nextRemote: nextRemote2,
              commit: null,
              sha: library.animeFile?.sha ?? null,
              backupPath: null,
              htmlUrl: `${htmlBase}/${ANIME_JSONL_PATH}`,
              path: ANIME_JSONL_PATH
            };
          }
          const targetId = cleanString3(target.id);
          const targetTitle = commitTitle(
            target.title || item?.displayTitle || item?.title || targetId
          );
          const { records: nextRecords } = removeRecordsById(library.records, [
            targetId
          ]);
          const nextIndex = buildAnimeIndex(nextRecords);
          const deletedAt = this.now();
          const published = await this.publishLibrary(config, {
            library,
            records: nextRecords,
            index: nextIndex,
            message: `chore(data): delete ${targetTitle} (${targetId})

Anime: ${targetTitle}
Record-Id: ${targetId}
Rating: ${target.rating ?? "unrated"}
Action: delete
Source: Tampermonkey userscript`,
            onProgress
          });
          this.cachePublishedLibrary(config, published);
          const nextRemote = resolveNextRemote(
            nextRecords,
            published.animeBlob,
            library.watchingRecords,
            library.watchingFile?.sha
          );
          reportProgress(
            progressOptions,
            "complete",
            `删除完成：提交 ${published.commitSha.slice(0, 7)} 已发布`,
            {
              percent: 100,
              commit: published.commitSha
            }
          );
          return {
            deleted: true,
            alreadyDeleted: false,
            id: targetId,
            deletedRecord: target,
            deletedAt,
            remainingCount: nextRecords.filter(isActiveRecord).length,
            nextRemote,
            commit: published.commitSha,
            sha: published.animeBlob,
            backupPath: published.backupPath,
            htmlUrl: `${htmlBase}/${ANIME_JSONL_PATH}`,
            path: ANIME_JSONL_PATH
          };
        } catch (error) {
          if (attempt >= MAX_PUBLISH_ATTEMPTS || !isConflict(error) && !isRetryableGithubError(error)) {
            if (Number(error?.status) === 401 || Number(error?.status) === 403) {
              throw new Error(
                "GitHub 删除失败，请检查 Token 是否仍有效以及 Contents 写权限"
              );
            }
            throw error;
          }
          await this.waitBeforePublishRetry(
            progressOptions,
            attempt,
            error,
            "删除"
          );
        }
      }
      throw new Error("GitHub 档案删除失败，请稍后重试");
    }
    async saveRecordsBatch({
      entries = [],
      now = this.now(),
      onProgress = null
    } = {}) {
      const config = this.assertConfigured();
      const progressOptions = { onProgress };
      const queued = [];
      const queuedIds = /* @__PURE__ */ new Set();
      let inputDuplicateCount = 0;
      for (const entry of entries) {
        if (!entry?.item) {
          continue;
        }
        const selectedResult = entry.selectedResult ?? null;
        const ids = recordIdsForItem(entry.item, selectedResult);
        if (ids.some((id) => queuedIds.has(id))) {
          inputDuplicateCount += 1;
          continue;
        }
        for (const id of ids) {
          queuedIds.add(id);
        }
        queued.push({
          item: entry.item,
          selectedResult,
          ids,
          id: ids[0]
        });
      }
      if (!queued.length) {
        return {
          imported: [],
          skippedCount: inputDuplicateCount,
          scannedCount: 0
        };
      }
      for (let attempt = 1; attempt <= MAX_PUBLISH_ATTEMPTS; attempt += 1) {
        try {
          const library = await this.loadPublishSnapshot(config, {
            ...progressOptions,
            attempt
          });
          const existingTokens = /* @__PURE__ */ new Set([
            ...library.records.filter(isActiveRecord).flatMap((record) => recordIdentityTokens(record)),
            ...(library.watchingRecords ?? []).filter(isActiveRecord).flatMap((record) => recordIdentityTokens(record))
          ]);
          const added = [];
          let nextRecords = library.records;
          for (const entry of queued) {
            if (entry.ids.some((id) => existingTokens.has(id))) {
              continue;
            }
            const record = createAnimeRecord({
              item: entry.item,
              selectedResult: entry.selectedResult,
              id: entry.id,
              rating: null,
              review: "",
              now
            });
            nextRecords = upsertRecord(nextRecords, record);
            entry.ids.forEach((id) => existingTokens.add(id));
            added.push(record);
          }
          const nextIndex = buildAnimeIndex(nextRecords);
          const animeText = serializeJsonl(nextRecords);
          const indexText = serializeJsonl(nextIndex);
          const changed = animeText !== (library.animeFile.text ?? "") || indexText !== (library.indexFile.text ?? "");
          if (!changed) {
            reportProgress(
              progressOptions,
              "complete",
              "检查完成：选中记录均已存在，没有需要写入的数据",
              { percent: 100 }
            );
            return {
              imported: [],
              skippedCount: queued.length + inputDuplicateCount,
              scannedCount: library.records.length,
              records: nextRecords,
              path: ANIME_JSONL_PATH,
              htmlUrl: library.animeFile.htmlUrl,
              sha: library.animeFile.sha
            };
          }
          const summary = commitTitleSummary(added) || "待处理番剧";
          reportProgress(
            progressOptions,
            "prepare",
            `已识别 ${added.length} 条新增记录，正在准备原子提交`,
            {
              percent: 22,
              addedCount: added.length,
              skippedCount: queued.length - added.length
            }
          );
          const published = await this.publishLibrary(config, {
            library,
            records: nextRecords,
            index: nextIndex,
            message: `chore(data): import ${added.length || queued.length} Bilibili anime

Anime: ${summary}
Added-Count: ${added.length}
Source: Bilibili follow page in Tampermonkey`,
            onProgress
          });
          this.cachePublishedLibrary(config, published);
          const imported = added.map((record) => ({
            id: record.id,
            title: record.title,
            mediaId: cleanString3(record.externalIds?.bilibiliMedia)
          }));
          reportProgress(
            progressOptions,
            "complete",
            `同步完成：新增 ${imported.length} 条，跳过 ${queued.length - imported.length} 条`,
            {
              percent: 100,
              commit: published.commitSha,
              importedCount: imported.length,
              skippedCount: queued.length - imported.length
            }
          );
          return {
            imported,
            skippedCount: queued.length - imported.length + inputDuplicateCount,
            scannedCount: nextRecords.length,
            records: nextRecords,
            path: ANIME_JSONL_PATH,
            htmlUrl: `${config.urls.webUrl}/blob/${config.branch}/${ANIME_JSONL_PATH}`,
            sha: published.animeBlob,
            commit: published.commitSha
          };
        } catch (error) {
          if (attempt >= MAX_PUBLISH_ATTEMPTS || !isConflict(error) && !isRetryableGithubError(error)) {
            throw error;
          }
          await this.waitBeforePublishRetry(
            progressOptions,
            attempt,
            error
          );
        }
      }
      throw new Error("GitHub 批量记录写入失败，请稍后重试");
    }
    cacheWrittenFile(config, filePath, text, payload) {
      const parsed = parseContentResponse(payload, filePath);
      this.fileCache.set(this.fileCacheKey(config, filePath), {
        file: {
          ...parsed,
          text,
          exists: true
        },
        cachedAt: Date.now()
      });
    }
    async checkConnection(override = null) {
      const config = this.getConfig(override);
      if (!config.urls) {
        throw new Error("请先填写 GitHub 仓库地址");
      }
      const repository = await this.requestJson(config.urls.apiUrl, {
        headers: githubHeaders(config.token),
        timeout: 2e4
      });
      const permissions = repository.permissions ?? null;
      const canWrite = typeof permissions?.push === "boolean" ? permissions.push : null;
      return {
        fullName: cleanString3(repository.full_name) || config.urls.fullName,
        defaultBranch: cleanString3(repository.default_branch) || "main",
        private: Boolean(repository.private),
        permissions,
        canWrite,
        hasToken: Boolean(config.token),
        pagesLibraryUrl: config.urls.pagesLibraryUrl,
        pagesSetupUrl: `${config.urls.webUrl}/settings/pages`
      };
    }
    async checkTemplateRepository() {
      const repository = await this.requestJson(TEMPLATE_REPOSITORY_API_URL, {
        timeout: 2e4
      });
      const fullName = cleanString3(repository.full_name);
      const publicRepository = repository.private === false;
      const templateEnabled = repository.is_template === true;
      return {
        fullName: fullName || TEMPLATE_REPOSITORY,
        private: !publicRepository,
        isTemplate: templateEnabled,
        defaultBranch: cleanString3(repository.default_branch) || "main",
        ready: publicRepository && templateEnabled,
        webUrl: cleanString3(repository.html_url) || `https://github.com/${TEMPLATE_REPOSITORY}`
      };
    }
  };
  function createGithubRecordsService(options = {}) {
    return new GitHubRecordsService(options);
  }

  // src/core/indexed-db.js
  var DB_NAME = "bangumi-scout-index";
  var DB_VERSION = 1;
  var STORE_NAME = "snapshots";
  var SNAPSHOT_KEY = "current";
  var memorySnapshot = null;
  function openDatabase() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === "undefined") {
        reject(new Error("IndexedDB is unavailable"));
        return;
      }
      const request = indexedDB.open(DB_NAME, DB_VERSION);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(STORE_NAME)) {
          database.createObjectStore(STORE_NAME);
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error ?? new Error("Failed to open IndexedDB"));
    });
  }
  async function readIndexSnapshot() {
    if (memorySnapshot) {
      return memorySnapshot;
    }
    try {
      const database = await openDatabase();
      return await new Promise((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, "readonly");
        const request = transaction.objectStore(STORE_NAME).get(SNAPSHOT_KEY);
        request.onsuccess = () => resolve(request.result ?? null);
        request.onerror = () => reject(request.error ?? new Error("Failed to read index cache"));
        transaction.oncomplete = () => database.close();
      });
    } catch {
      return null;
    }
  }
  async function writeIndexSnapshot(snapshot) {
    memorySnapshot = snapshot;
    try {
      const database = await openDatabase();
      await new Promise((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, "readwrite");
        transaction.objectStore(STORE_NAME).put(snapshot, SNAPSHOT_KEY);
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error ?? new Error("Failed to write index cache"));
      });
      database.close();
    } catch {
    }
  }
  async function clearIndexSnapshot() {
    memorySnapshot = null;
    try {
      const database = await openDatabase();
      await new Promise((resolve, reject) => {
        const transaction = database.transaction(STORE_NAME, "readwrite");
        transaction.objectStore(STORE_NAME).delete(SNAPSHOT_KEY);
        transaction.oncomplete = resolve;
        transaction.onerror = () => reject(transaction.error ?? new Error("Failed to clear index cache"));
      });
      database.close();
    } catch {
    }
  }

  // src/index/build-index.js
  var INDEX_SCHEMA_VERSION = 1;
  var TRACKED_SITES = /* @__PURE__ */ new Set([
    "bilibili",
    "bangumi",
    "mal",
    "aniList",
    "anidb",
    "mikan",
    "tmdb"
  ]);
  var LANGUAGE_ORDER = ["zh-Hans", "zh-Hant", "zh", "ja", "en"];
  var DISPLAY_TITLE_LANGUAGES = ["zh-Hans", "zh-Hant", "zh"];
  function uniqueStrings2(values) {
    const seen = /* @__PURE__ */ new Set();
    const result = [];
    for (const value of values) {
      if (typeof value !== "string") {
        continue;
      }
      const cleaned = value.trim();
      const key = cleaned.toLocaleLowerCase();
      if (cleaned && !seen.has(key)) {
        seen.add(key);
        result.push(cleaned);
      }
    }
    return result;
  }
  function collectNames(item) {
    const translations = item.titleTranslate ?? {};
    const translatedNames = [];
    const languageKeys = [
      ...LANGUAGE_ORDER,
      ...Object.keys(translations).filter(
        (language) => !LANGUAGE_ORDER.includes(language)
      )
    ];
    for (const language of languageKeys) {
      const values = translations[language];
      if (Array.isArray(values)) {
        translatedNames.push(...values);
      } else if (typeof values === "string") {
        translatedNames.push(values);
      }
    }
    return uniqueStrings2([item.title, ...translatedNames]);
  }
  function collectDisplayTitle(item, names) {
    const translations = item.titleTranslate ?? {};
    for (const language of DISPLAY_TITLE_LANGUAGES) {
      const values = translations[language];
      const candidates = Array.isArray(values) ? values : [values];
      const translated = uniqueStrings2(candidates)[0];
      if (translated) {
        return translated;
      }
    }
    return names[0] ?? String(item.title ?? "").trim();
  }
  function collectCoverUrl(item) {
    const candidates = [
      item?.coverUrl,
      item?.cover,
      item?.image,
      item?.images?.large,
      item?.images?.common,
      item?.images?.medium
    ];
    return candidates.map(normalizeCoverUrl).find(Boolean) ?? null;
  }
  function collectSites(sites) {
    const result = {};
    if (!Array.isArray(sites)) {
      return result;
    }
    for (const site of sites) {
      const name = String(site?.site ?? "");
      const id = String(site?.id ?? "");
      if (name && id && TRACKED_SITES.has(name) && !result[name]) {
        result[name] = id;
      }
    }
    return result;
  }
  function stableItemId(title, names, sites, year) {
    const preferredSite = ["bangumi", "aniList", "mal", "bilibili"].find(
      (site) => sites[site]
    );
    if (preferredSite) {
      return `${preferredSite}:${sites[preferredSite]}`;
    }
    return `title:${normalizeTitle(names[0] ?? title)}:${year || "unknown"}`;
  }
  function coerceYear2(begin) {
    const match = String(begin ?? "").match(/^(\d{4})/u);
    return match ? Number(match[1]) : null;
  }
  function buildSlimIndex(raw, metadata = {}) {
    if (!raw || !Array.isArray(raw.items)) {
      throw new Error("Index source must contain an items array");
    }
    const items = raw.items.map((item) => {
      const title = String(item?.title ?? "").trim();
      const names = collectNames(item);
      if (!title || names.length === 0) {
        return null;
      }
      const sites = collectSites(item.sites);
      const begin = String(item.begin ?? "") || null;
      const end = String(item.end ?? "") || null;
      const broadcast = String(item.broadcast ?? "") || null;
      const year = coerceYear2(begin);
      const totalEpisodes = extractItemTotalEpisodes(item);
      const id = stableItemId(title, names, sites, year);
      return {
        id,
        title,
        displayTitle: collectDisplayTitle(item, names),
        names,
        normalizedNames: uniqueStrings2(names.map(normalizeTitle)),
        searchText: names.join(" "),
        type: String(item.type ?? "unknown"),
        begin,
        end,
        broadcast,
        year,
        ...totalEpisodes ? { totalEpisodes } : {},
        sites,
        season: createSeasonDescriptor({
          key: id,
          title,
          names,
          begin,
          year,
          season: item.season
        }),
        coverUrl: collectCoverUrl(item)
      };
    }).filter(Boolean);
    return {
      schemaVersion: INDEX_SCHEMA_VERSION,
      source: {
        id: metadata.sourceId ?? metadata.sourceName ?? "bangumi-data",
        name: metadata.sourceName ?? "bangumi-data",
        version: String(metadata.sourceVersion ?? "unknown"),
        fetchedAt: metadata.fetchedAt ?? (/* @__PURE__ */ new Date()).toISOString(),
        lastCheckedAt: metadata.lastCheckedAt ?? null,
        license: metadata.license ?? "CC BY 4.0",
        contentHash: metadata.contentHash ?? null,
        sourceUrl: metadata.sourceUrl ?? null
      },
      builtAt: (/* @__PURE__ */ new Date()).toISOString(),
      itemCount: items.length,
      items
    };
  }
  function normalizeIndexPayload(payload, metadata = {}) {
    if (Array.isArray(payload?.items) && indexItemsHaveSearchFields(payload.items)) {
      return {
        ...payload,
        schemaVersion: INDEX_SCHEMA_VERSION,
        items: payload.items.map((item) => {
          const totalEpisodes = extractItemTotalEpisodes(item);
          const needsTotal = Boolean(totalEpisodes && item.totalEpisodes !== totalEpisodes);
          const needsSeason = !item.season?.key;
          if (!needsTotal && !needsSeason) {
            return item;
          }
          return {
            ...item,
            ...needsTotal ? { totalEpisodes } : {},
            ...needsSeason ? {
              season: createSeasonDescriptor({
                key: item.id,
                title: item.displayTitle || item.title,
                names: item.names,
                begin: item.begin,
                year: item.year
              })
            } : {}
          };
        }),
        source: {
          ...payload.source,
          ...metadata
        },
        itemCount: payload.items.length
      };
    }
    return buildSlimIndex(payload, metadata);
  }
  function indexItemsHaveSearchFields(items) {
    return Array.isArray(items) && items.every(
      (item) => typeof item?.id === "string" && typeof item?.title === "string" && Array.isArray(item?.names) && item?.sites && typeof item.sites === "object"
    );
  }

  // node_modules/fuse.js/dist/fuse.mjs
  function isArray(value) {
    return !Array.isArray ? getTag(value) === "[object Array]" : Array.isArray(value);
  }
  function baseToString(value) {
    if (typeof value == "string") return value;
    if (typeof value === "bigint") return value.toString();
    const result = value + "";
    return result == "0" && 1 / value == -Infinity ? "-0" : result;
  }
  function toString(value) {
    return value == null ? "" : baseToString(value);
  }
  function isString(value) {
    return typeof value === "string";
  }
  function isNumber(value) {
    return typeof value === "number";
  }
  function isBoolean(value) {
    return value === true || value === false || isObjectLike(value) && getTag(value) == "[object Boolean]";
  }
  function isObject(value) {
    return typeof value === "object";
  }
  function isObjectLike(value) {
    return isObject(value) && value !== null;
  }
  function isDefined(value) {
    return value !== void 0 && value !== null;
  }
  function isBlank(value) {
    return !value.trim().length;
  }
  function getTag(value) {
    return value == null ? value === void 0 ? "[object Undefined]" : "[object Null]" : Object.prototype.toString.call(value);
  }
  var INCORRECT_INDEX_TYPE = "Incorrect 'index' type";
  var INVALID_DOC_INDEX = "Invalid doc index: must be a non-negative integer within the bounds of the docs array";
  var LOGICAL_SEARCH_INVALID_QUERY_FOR_KEY = (key) => `Invalid value for key ${key}`;
  var PATTERN_LENGTH_TOO_LARGE = (max) => `Pattern length exceeds max of ${max}.`;
  var MISSING_KEY_PROPERTY = (name) => `Missing ${name} property in key`;
  var INVALID_KEY_WEIGHT_VALUE = (key) => `Property 'weight' in key '${key}' must be a positive integer`;
  var FUSE_MATCH_TOKEN_SEARCH_UNSUPPORTED = "Fuse.match does not support useTokenSearch: token search requires corpus-level statistics (df, fieldCount) that a one-off string comparison does not have. Use new Fuse(...).search(...) instead.";
  var hasOwn = Object.prototype.hasOwnProperty;
  var KeyStore = class {
    constructor(keys) {
      this._keys = [];
      this._keyMap = {};
      let totalWeight = 0;
      keys.forEach((key) => {
        const obj = createKey(key);
        this._keys.push(obj);
        this._keyMap[obj.id] = obj;
        totalWeight += obj.weight;
      });
      this._keys.forEach((key) => {
        key.weight /= totalWeight;
      });
    }
    get(keyId) {
      return this._keyMap[keyId];
    }
    keys() {
      return this._keys;
    }
    toJSON() {
      return JSON.stringify(this._keys);
    }
  };
  function createKey(key) {
    let path = null;
    let id = null;
    let src = null;
    let weight = 1;
    let getFn = null;
    if (isString(key) || isArray(key)) {
      src = key;
      path = createKeyPath(key);
      id = createKeyId(key);
    } else {
      if (!hasOwn.call(key, "name")) throw new Error(MISSING_KEY_PROPERTY("name"));
      const name = key.name;
      src = name;
      if (hasOwn.call(key, "weight") && key.weight !== void 0) {
        weight = key.weight;
        if (weight <= 0) throw new Error(INVALID_KEY_WEIGHT_VALUE(createKeyId(name)));
      }
      path = createKeyPath(name);
      id = createKeyId(name);
      getFn = key.getFn ?? null;
    }
    return {
      path,
      id,
      weight,
      src,
      getFn
    };
  }
  function createKeyPath(key) {
    return isArray(key) ? key : key.split(".");
  }
  function createKeyId(key) {
    return isArray(key) ? key.join(".") : key;
  }
  function get(obj, path) {
    const list = [];
    let arr = false;
    const deepGet = (obj2, path2, index, arrayIndex) => {
      if (!isDefined(obj2)) return;
      if (!path2[index]) list.push(arrayIndex !== void 0 ? {
        v: obj2,
        i: arrayIndex
      } : obj2);
      else {
        const value = obj2[path2[index]];
        if (!isDefined(value)) return;
        if (index === path2.length - 1 && (isString(value) || isNumber(value) || isBoolean(value) || typeof value === "bigint")) list.push(arrayIndex !== void 0 ? {
          v: toString(value),
          i: arrayIndex
        } : toString(value));
        else if (isArray(value)) {
          arr = true;
          for (let i = 0, len = value.length; i < len; i += 1) deepGet(value[i], path2, index + 1, i);
        } else if (path2.length) deepGet(value, path2, index + 1, arrayIndex);
      }
    };
    deepGet(obj, isString(path) ? path.split(".") : path, 0);
    return arr ? list : list[0];
  }
  var MatchOptions = {
    includeMatches: false,
    findAllMatches: false,
    minMatchCharLength: 1
  };
  var BasicOptions = {
    isCaseSensitive: false,
    ignoreDiacritics: false,
    includeScore: false,
    keys: [],
    shouldSort: true,
    sortFn: (a, b) => a.score === b.score ? a.idx < b.idx ? -1 : 1 : a.score < b.score ? -1 : 1
  };
  var FuzzyOptions = {
    location: 0,
    threshold: 0.6,
    distance: 100
  };
  var AdvancedOptions = {
    useExtendedSearch: false,
    useTokenSearch: false,
    tokenize: void 0,
    tokenMatch: "any",
    getFn: get,
    ignoreLocation: false,
    ignoreFieldNorm: false,
    fieldNormWeight: 1
  };
  var Config = Object.freeze({
    ...BasicOptions,
    ...MatchOptions,
    ...FuzzyOptions,
    ...AdvancedOptions
  });
  function isWordSeparator(code) {
    return code >= 9 && code <= 13 || code === 32 || code === 160;
  }
  function norm(weight = 1, mantissa = 3) {
    const cache = /* @__PURE__ */ new Map();
    const m = Math.pow(10, mantissa);
    return {
      get(value) {
        let numTokens = 0;
        let inWord = false;
        for (let i = 0; i < value.length; i++) if (!isWordSeparator(value.charCodeAt(i))) {
          if (!inWord) {
            numTokens++;
            inWord = true;
          }
        } else inWord = false;
        if (numTokens === 0) numTokens = 1;
        if (cache.has(numTokens)) return cache.get(numTokens);
        const n = Math.round(m / Math.pow(numTokens, 0.5 * weight)) / m;
        cache.set(numTokens, n);
        return n;
      },
      clear() {
        cache.clear();
      }
    };
  }
  var FuseIndex = class {
    constructor({ getFn = Config.getFn, fieldNormWeight = Config.fieldNormWeight } = {}) {
      this.norm = norm(fieldNormWeight, 3);
      this.getFn = getFn;
      this.isCreated = false;
      this.docs = [];
      this.keys = [];
      this._keysMap = {};
      this.setIndexRecords();
    }
    setSources(docs = []) {
      this.docs = docs;
    }
    setIndexRecords(records = []) {
      this.records = records;
    }
    setKeys(keys = []) {
      this.keys = keys;
      this._keysMap = {};
      keys.forEach((key, idx) => {
        this._keysMap[key.id] = idx;
      });
    }
    create() {
      if (this.isCreated || !this.docs.length) return;
      this.isCreated = true;
      const len = this.docs.length;
      this.records = new Array(len);
      let recordCount = 0;
      if (isString(this.docs[0])) for (let i = 0; i < len; i++) {
        const record = this._createStringRecord(this.docs[i], i);
        if (record) this.records[recordCount++] = record;
      }
      else for (let i = 0; i < len; i++) this.records[recordCount++] = this._createObjectRecord(this.docs[i], i);
      this.records.length = recordCount;
      this.norm.clear();
    }
    add(doc, docIndex) {
      if (!Number.isInteger(docIndex) || docIndex < 0) throw new Error(INVALID_DOC_INDEX);
      if (isString(doc)) {
        const record2 = this._createStringRecord(doc, docIndex);
        if (record2) this.records.push(record2);
        return record2;
      }
      const record = this._createObjectRecord(doc, docIndex);
      this.records.push(record);
      return record;
    }
    removeAt(idx) {
      if (!Number.isInteger(idx) || idx < 0) throw new Error(INVALID_DOC_INDEX);
      for (let i = 0, len = this.records.length; i < len; i += 1) if (this.records[i].i === idx) {
        this.records.splice(i, 1);
        break;
      }
      for (let i = 0, len = this.records.length; i < len; i += 1) if (this.records[i].i > idx) this.records[i].i -= 1;
    }
    removeAll(indices) {
      const toRemove = /* @__PURE__ */ new Set();
      for (const v of indices) if (Number.isInteger(v) && v >= 0) toRemove.add(v);
      if (toRemove.size === 0) return;
      this.records = this.records.filter((r) => !toRemove.has(r.i));
      const sorted = Array.from(toRemove).sort((a, b) => a - b);
      for (const record of this.records) {
        let lo = 0;
        let hi = sorted.length;
        while (lo < hi) {
          const mid = lo + hi >>> 1;
          if (sorted[mid] < record.i) lo = mid + 1;
          else hi = mid;
        }
        record.i -= lo;
      }
    }
    getValueForItemAtKeyId(item, keyId) {
      return item[this._keysMap[keyId]];
    }
    size() {
      return this.records.length;
    }
    _createStringRecord(doc, docIndex) {
      if (!isDefined(doc) || isBlank(doc)) return null;
      return {
        v: doc,
        i: docIndex,
        n: this.norm.get(doc)
      };
    }
    _createObjectRecord(doc, docIndex) {
      const record = {
        i: docIndex,
        $: {}
      };
      for (let keyIndex = 0, keyLen = this.keys.length; keyIndex < keyLen; keyIndex++) {
        const key = this.keys[keyIndex];
        const value = key.getFn ? key.getFn(doc) : this.getFn(doc, key.path);
        if (!isDefined(value)) continue;
        if (isArray(value)) {
          const subRecords = [];
          for (let i = 0, len = value.length; i < len; i += 1) {
            const item = value[i];
            if (!isDefined(item)) continue;
            if (isString(item)) {
              if (!isBlank(item)) {
                const subRecord = {
                  v: item,
                  i,
                  n: this.norm.get(item)
                };
                subRecords.push(subRecord);
              }
            } else if (isDefined(item.v)) {
              const text = isString(item.v) ? item.v : toString(item.v);
              if (!isBlank(text)) {
                const subRecord = {
                  v: text,
                  i: item.i,
                  n: this.norm.get(text)
                };
                subRecords.push(subRecord);
              }
            }
          }
          record.$[keyIndex] = subRecords;
        } else if (isString(value) && !isBlank(value)) {
          const subRecord = {
            v: value,
            n: this.norm.get(value)
          };
          record.$[keyIndex] = subRecord;
        }
      }
      return record;
    }
    toJSON() {
      return {
        keys: this.keys.map(({ getFn, ...key }) => key),
        records: this.records
      };
    }
  };
  function createIndex(keys, docs, { getFn = Config.getFn, fieldNormWeight = Config.fieldNormWeight } = {}) {
    const myIndex = new FuseIndex({
      getFn,
      fieldNormWeight
    });
    myIndex.setKeys(keys.map(createKey));
    myIndex.setSources(docs);
    myIndex.create();
    return myIndex;
  }
  function parseIndex(data, { getFn = Config.getFn, fieldNormWeight = Config.fieldNormWeight } = {}) {
    const { keys, records } = data;
    const myIndex = new FuseIndex({
      getFn,
      fieldNormWeight
    });
    myIndex.setKeys(keys);
    myIndex.setIndexRecords(records);
    return myIndex;
  }
  function convertMaskToIndices(matchmask = [], minMatchCharLength = Config.minMatchCharLength) {
    const indices = [];
    let start = -1;
    let end = -1;
    let i = 0;
    for (let len = matchmask.length; i < len; i += 1) {
      const match = matchmask[i];
      if (match && start === -1) start = i;
      else if (!match && start !== -1) {
        end = i - 1;
        if (end - start + 1 >= minMatchCharLength) indices.push([start, end]);
        start = -1;
      }
    }
    if (matchmask[i - 1] && i - start >= minMatchCharLength) indices.push([start, i - 1]);
    return indices;
  }
  function search(text, pattern, patternAlphabet, { location: location2 = Config.location, distance = Config.distance, threshold = Config.threshold, findAllMatches = Config.findAllMatches, minMatchCharLength = Config.minMatchCharLength, includeMatches = Config.includeMatches, ignoreLocation = Config.ignoreLocation } = {}) {
    if (pattern.length > 32) throw new Error(PATTERN_LENGTH_TOO_LARGE(32));
    const patternLen = pattern.length;
    const textLen = text.length;
    const expectedLocation = Math.max(0, Math.min(location2, textLen));
    let currentThreshold = threshold;
    let bestLocation = expectedLocation;
    const calcScore = (errors, currentLocation) => {
      const accuracy = errors / patternLen;
      if (ignoreLocation) return accuracy;
      const proximity = Math.abs(expectedLocation - currentLocation);
      if (!distance) return proximity ? 1 : accuracy;
      return accuracy + proximity / distance;
    };
    const computeMatches = minMatchCharLength > 1 || includeMatches;
    const matchMask = computeMatches ? Array(textLen) : [];
    let index;
    while ((index = text.indexOf(pattern, bestLocation)) > -1) {
      const score = calcScore(0, index);
      currentThreshold = Math.min(score, currentThreshold);
      bestLocation = index + patternLen;
      if (computeMatches) {
        let i = 0;
        while (i < patternLen) {
          matchMask[index + i] = 1;
          i += 1;
        }
      }
    }
    bestLocation = -1;
    let lastBitArr = [];
    let finalScore = 1;
    let bestErrors = 0;
    let binMax = patternLen + textLen;
    const mask = 1 << patternLen - 1;
    for (let i = 0; i < patternLen; i += 1) {
      let binMin = 0;
      let binMid = binMax;
      while (binMin < binMid) {
        if (calcScore(i, expectedLocation + binMid) <= currentThreshold) binMin = binMid;
        else binMax = binMid;
        binMid = Math.floor((binMax - binMin) / 2 + binMin);
      }
      binMax = binMid;
      let start = Math.max(1, expectedLocation - binMid + 1);
      const finish = findAllMatches ? textLen : Math.min(expectedLocation + binMid, textLen) + patternLen;
      const bitArr = Array(finish + 2);
      bitArr[finish + 1] = (1 << i) - 1;
      for (let j = finish; j >= start; j -= 1) {
        const currentLocation = j - 1;
        const charMatch = patternAlphabet[text[currentLocation]];
        bitArr[j] = (bitArr[j + 1] << 1 | 1) & charMatch;
        if (i) bitArr[j] |= (lastBitArr[j + 1] | lastBitArr[j]) << 1 | 1 | lastBitArr[j + 1];
        if (bitArr[j] & mask) {
          finalScore = calcScore(i, currentLocation);
          if (finalScore <= currentThreshold) {
            currentThreshold = finalScore;
            bestLocation = currentLocation;
            bestErrors = i;
            if (bestLocation <= expectedLocation) break;
            start = Math.max(1, 2 * expectedLocation - bestLocation);
          }
        }
      }
      if (calcScore(i + 1, expectedLocation) > currentThreshold) break;
      lastBitArr = bitArr;
    }
    if (computeMatches && bestLocation >= 0) {
      const matchEnd = Math.min(textLen - 1, bestLocation + patternLen - 1 + bestErrors);
      for (let k = bestLocation; k <= matchEnd; k += 1) if (patternAlphabet[text[k]]) matchMask[k] = 1;
    }
    const result = {
      isMatch: bestLocation >= 0,
      score: Math.max(1e-3, finalScore)
    };
    if (computeMatches) {
      const indices = convertMaskToIndices(matchMask, minMatchCharLength);
      if (!indices.length) result.isMatch = false;
      else if (includeMatches) result.indices = indices;
    }
    return result;
  }
  function createPatternAlphabet(pattern) {
    const mask = {};
    for (let i = 0, len = pattern.length; i < len; i += 1) {
      const char = pattern.charAt(i);
      mask[char] = (mask[char] || 0) | 1 << len - i - 1;
    }
    return mask;
  }
  function mergeIndices(indices) {
    if (indices.length <= 1) return indices;
    indices.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
    const merged = [indices[0]];
    for (let i = 1, len = indices.length; i < len; i += 1) {
      const last = merged[merged.length - 1];
      const curr = indices[i];
      if (curr[0] <= last[1] + 1) last[1] = Math.max(last[1], curr[1]);
      else merged.push(curr);
    }
    return merged;
  }
  var NON_DECOMPOSABLE_MAP = {
    "ł": "l",
    "Ł": "L",
    "đ": "d",
    "Đ": "D",
    "ø": "o",
    "Ø": "O",
    "ħ": "h",
    "Ħ": "H",
    "ŧ": "t",
    "Ŧ": "T",
    "ı": "i",
    "ß": "ss"
  };
  var NON_DECOMPOSABLE_RE = new RegExp("[" + Object.keys(NON_DECOMPOSABLE_MAP).join("") + "]", "g");
  var stripDiacritics = typeof String.prototype.normalize === "function" ? (str) => str.normalize("NFD").replace(/[\u0300-\u036F\u0483-\u0489\u0591-\u05BD\u05BF\u05C1\u05C2\u05C4\u05C5\u05C7\u0610-\u061A\u064B-\u065F\u0670\u06D6-\u06DC\u06DF-\u06E4\u06E7\u06E8\u06EA-\u06ED\u0711\u0730-\u074A\u07A6-\u07B0\u07EB-\u07F3\u07FD\u0816-\u0819\u081B-\u0823\u0825-\u0827\u0829-\u082D\u0859-\u085B\u08D3-\u08E1\u08E3-\u0903\u093A-\u093C\u093E-\u094F\u0951-\u0957\u0962\u0963\u0981-\u0983\u09BC\u09BE-\u09C4\u09C7\u09C8\u09CB-\u09CD\u09D7\u09E2\u09E3\u09FE\u0A01-\u0A03\u0A3C\u0A3E-\u0A42\u0A47\u0A48\u0A4B-\u0A4D\u0A51\u0A70\u0A71\u0A75\u0A81-\u0A83\u0ABC\u0ABE-\u0AC5\u0AC7-\u0AC9\u0ACB-\u0ACD\u0AE2\u0AE3\u0AFA-\u0AFF\u0B01-\u0B03\u0B3C\u0B3E-\u0B44\u0B47\u0B48\u0B4B-\u0B4D\u0B56\u0B57\u0B62\u0B63\u0B82\u0BBE-\u0BC2\u0BC6-\u0BC8\u0BCA-\u0BCD\u0BD7\u0C00-\u0C04\u0C3E-\u0C44\u0C46-\u0C48\u0C4A-\u0C4D\u0C55\u0C56\u0C62\u0C63\u0C81-\u0C83\u0CBC\u0CBE-\u0CC4\u0CC6-\u0CC8\u0CCA-\u0CCD\u0CD5\u0CD6\u0CE2\u0CE3\u0D00-\u0D03\u0D3B\u0D3C\u0D3E-\u0D44\u0D46-\u0D48\u0D4A-\u0D4D\u0D57\u0D62\u0D63\u0D82\u0D83\u0DCA\u0DCF-\u0DD4\u0DD6\u0DD8-\u0DDF\u0DF2\u0DF3\u0E31\u0E34-\u0E3A\u0E47-\u0E4E\u0EB1\u0EB4-\u0EB9\u0EBB\u0EBC\u0EC8-\u0ECD\u0F18\u0F19\u0F35\u0F37\u0F39\u0F3E\u0F3F\u0F71-\u0F84\u0F86\u0F87\u0F8D-\u0F97\u0F99-\u0FBC\u0FC6\u102B-\u103E\u1056-\u1059\u105E-\u1060\u1062-\u1064\u1067-\u106D\u1071-\u1074\u1082-\u108D\u108F\u109A-\u109D\u135D-\u135F\u1712-\u1714\u1732-\u1734\u1752\u1753\u1772\u1773\u17B4-\u17D3\u17DD\u180B-\u180D\u1885\u1886\u18A9\u1920-\u192B\u1930-\u193B\u1A17-\u1A1B\u1A55-\u1A5E\u1A60-\u1A7C\u1A7F\u1AB0-\u1ABE\u1B00-\u1B04\u1B34-\u1B44\u1B6B-\u1B73\u1B80-\u1B82\u1BA1-\u1BAD\u1BE6-\u1BF3\u1C24-\u1C37\u1CD0-\u1CD2\u1CD4-\u1CE8\u1CED\u1CF2-\u1CF4\u1CF7-\u1CF9\u1DC0-\u1DF9\u1DFB-\u1DFF\u20D0-\u20F0\u2CEF-\u2CF1\u2D7F\u2DE0-\u2DFF\u302A-\u302F\u3099\u309A\uA66F-\uA672\uA674-\uA67D\uA69E\uA69F\uA6F0\uA6F1\uA802\uA806\uA80B\uA823-\uA827\uA880\uA881\uA8B4-\uA8C5\uA8E0-\uA8F1\uA8FF\uA926-\uA92D\uA947-\uA953\uA980-\uA983\uA9B3-\uA9C0\uA9E5\uAA29-\uAA36\uAA43\uAA4C\uAA4D\uAA7B-\uAA7D\uAAB0\uAAB2-\uAAB4\uAAB7\uAAB8\uAABE\uAABF\uAAC1\uAAEB-\uAAEF\uAAF5\uAAF6\uABE3-\uABEA\uABEC\uABED\uFB1E\uFE00-\uFE0F\uFE20-\uFE2F]/g, "").replace(NON_DECOMPOSABLE_RE, (ch) => NON_DECOMPOSABLE_MAP[ch]) : (str) => str;
  var BitapSearch = class {
    constructor(pattern, { location: location2 = Config.location, threshold = Config.threshold, distance = Config.distance, includeMatches = Config.includeMatches, findAllMatches = Config.findAllMatches, minMatchCharLength = Config.minMatchCharLength, isCaseSensitive = Config.isCaseSensitive, ignoreDiacritics = Config.ignoreDiacritics, ignoreLocation = Config.ignoreLocation } = {}) {
      this.options = {
        location: location2,
        threshold,
        distance,
        includeMatches,
        findAllMatches,
        minMatchCharLength,
        isCaseSensitive,
        ignoreDiacritics,
        ignoreLocation
      };
      pattern = isCaseSensitive ? pattern : pattern.toLowerCase();
      pattern = ignoreDiacritics ? stripDiacritics(pattern) : pattern;
      this.pattern = pattern;
      this.chunks = [];
      if (!this.pattern.length) return;
      const addChunk = (pattern2, startIndex) => {
        this.chunks.push({
          pattern: pattern2,
          alphabet: createPatternAlphabet(pattern2),
          startIndex
        });
      };
      const len = this.pattern.length;
      if (len > 32) {
        let i = 0;
        const remainder = len % 32;
        const end = len - remainder;
        while (i < end) {
          addChunk(this.pattern.substr(i, 32), i);
          i += 32;
        }
        if (remainder) {
          const startIndex = len - 32;
          addChunk(this.pattern.substr(startIndex), startIndex);
        }
      } else addChunk(this.pattern, 0);
    }
    searchIn(text) {
      const { isCaseSensitive, ignoreDiacritics, includeMatches } = this.options;
      text = isCaseSensitive ? text : text.toLowerCase();
      text = ignoreDiacritics ? stripDiacritics(text) : text;
      if (this.pattern === text) {
        if (text.length < this.options.minMatchCharLength) return {
          isMatch: false,
          score: 1
        };
        const result2 = {
          isMatch: true,
          score: 0
        };
        if (includeMatches) result2.indices = [[0, text.length - 1]];
        return result2;
      }
      const { location: location2, distance, threshold, findAllMatches, minMatchCharLength, ignoreLocation } = this.options;
      const allIndices = [];
      let totalScore = 0;
      let hasMatches = false;
      this.chunks.forEach(({ pattern, alphabet, startIndex }) => {
        const { isMatch, score, indices } = search(text, pattern, alphabet, {
          location: location2 + startIndex,
          distance,
          threshold,
          findAllMatches,
          minMatchCharLength,
          includeMatches,
          ignoreLocation
        });
        if (isMatch) hasMatches = true;
        totalScore += score;
        if (isMatch && indices) allIndices.push(...indices);
      });
      const result = {
        isMatch: hasMatches,
        score: hasMatches ? totalScore / this.chunks.length : 1
      };
      if (hasMatches && includeMatches) result.indices = mergeIndices(allIndices);
      return result;
    }
  };
  var MULTI_MATCH_TYPES = /* @__PURE__ */ new Set(["fuzzy", "include"]);
  function isInverse(type) {
    return type.startsWith("inverse");
  }
  var matchers = [
    {
      type: "exact",
      multiRegex: /^="(.*)"$/,
      singleRegex: /^=(.*)$/,
      create: (pattern) => ({
        type: "exact",
        search(text) {
          const isMatch = text === pattern;
          return {
            isMatch,
            score: isMatch ? 0 : 1,
            indices: [0, pattern.length - 1]
          };
        }
      })
    },
    {
      type: "include",
      multiRegex: /^'"(.*)"$/,
      singleRegex: /^'(.*)$/,
      create: (pattern) => ({
        type: "include",
        search(text) {
          let location2 = 0;
          let index;
          const indices = [];
          const patternLen = pattern.length;
          while ((index = text.indexOf(pattern, location2)) > -1) {
            location2 = index + patternLen;
            indices.push([index, location2 - 1]);
          }
          const isMatch = !!indices.length;
          return {
            isMatch,
            score: isMatch ? 0 : 1,
            indices
          };
        }
      })
    },
    {
      type: "prefix-exact",
      multiRegex: /^\^"(.*)"$/,
      singleRegex: /^\^(.*)$/,
      create: (pattern) => ({
        type: "prefix-exact",
        search(text) {
          const isMatch = text.startsWith(pattern);
          return {
            isMatch,
            score: isMatch ? 0 : 1,
            indices: [0, pattern.length - 1]
          };
        }
      })
    },
    {
      type: "inverse-prefix-exact",
      multiRegex: /^!\^"(.*)"$/,
      singleRegex: /^!\^(.*)$/,
      create: (pattern) => ({
        type: "inverse-prefix-exact",
        search(text) {
          const isMatch = !text.startsWith(pattern);
          return {
            isMatch,
            score: isMatch ? 0 : 1,
            indices: [0, text.length - 1]
          };
        }
      })
    },
    {
      type: "inverse-suffix-exact",
      multiRegex: /^!"(.*)"\$$/,
      singleRegex: /^!(.*)\$$/,
      create: (pattern) => ({
        type: "inverse-suffix-exact",
        search(text) {
          const isMatch = !text.endsWith(pattern);
          return {
            isMatch,
            score: isMatch ? 0 : 1,
            indices: [0, text.length - 1]
          };
        }
      })
    },
    {
      type: "suffix-exact",
      multiRegex: /^"(.*)"\$$/,
      singleRegex: /^(.*)\$$/,
      create: (pattern) => ({
        type: "suffix-exact",
        search(text) {
          const isMatch = text.endsWith(pattern);
          return {
            isMatch,
            score: isMatch ? 0 : 1,
            indices: [text.length - pattern.length, text.length - 1]
          };
        }
      })
    },
    {
      type: "inverse-exact",
      multiRegex: /^!"(.*)"$/,
      singleRegex: /^!(.*)$/,
      create: (pattern) => ({
        type: "inverse-exact",
        search(text) {
          const isMatch = text.indexOf(pattern) === -1;
          return {
            isMatch,
            score: isMatch ? 0 : 1,
            indices: [0, text.length - 1]
          };
        }
      })
    },
    {
      type: "fuzzy",
      multiRegex: /^"(.*)"$/,
      singleRegex: /^(.*)$/,
      create: (pattern, options = {}) => {
        const bitap = new BitapSearch(pattern, {
          location: options.location ?? Config.location,
          threshold: options.threshold ?? Config.threshold,
          distance: options.distance ?? Config.distance,
          includeMatches: options.includeMatches ?? Config.includeMatches,
          findAllMatches: options.findAllMatches ?? Config.findAllMatches,
          minMatchCharLength: options.minMatchCharLength ?? Config.minMatchCharLength,
          isCaseSensitive: options.isCaseSensitive ?? Config.isCaseSensitive,
          ignoreDiacritics: options.ignoreDiacritics ?? Config.ignoreDiacritics,
          ignoreLocation: options.ignoreLocation ?? Config.ignoreLocation
        });
        return {
          type: "fuzzy",
          search(text) {
            return bitap.searchIn(text);
          }
        };
      }
    }
  ];
  var matchersLen = matchers.length;
  var ESCAPED_PIPE = "\0";
  var OR_TOKEN = "|";
  function tokenize(pattern) {
    const tokens = [];
    const len = pattern.length;
    let i = 0;
    while (i < len) {
      while (i < len && pattern[i] === " ") i++;
      if (i >= len) break;
      let j = i;
      while (j < len && pattern[j] !== " " && pattern[j] !== '"') j++;
      if (j < len && pattern[j] === '"') {
        j++;
        while (j < len) {
          if (pattern[j] === '"') {
            const next = j + 1;
            if (next >= len || pattern[next] === " ") {
              j++;
              break;
            }
            if (pattern[next] === "$" && (next + 1 >= len || pattern[next + 1] === " ")) {
              j += 2;
              break;
            }
          }
          j++;
        }
        tokens.push(pattern.substring(i, j));
        i = j;
      } else {
        while (j < len && pattern[j] !== " ") j++;
        tokens.push(pattern.substring(i, j));
        i = j;
      }
    }
    return tokens;
  }
  function getMatch(pattern, exp) {
    const matches = pattern.match(exp);
    return matches ? matches[1] : null;
  }
  function parseQuery(pattern, options = {}) {
    return pattern.replace(/\\\|/g, ESCAPED_PIPE).split(OR_TOKEN).map((item) => {
      const query = tokenize(item.replace(/\u0000/g, "|").trim()).filter((item2) => item2 && !!item2.trim());
      const results = [];
      for (let i = 0, len = query.length; i < len; i += 1) {
        const queryItem = query[i];
        let found = false;
        let idx = -1;
        while (!found && ++idx < matchersLen) {
          const def = matchers[idx];
          const token = getMatch(queryItem, def.multiRegex);
          if (token) {
            results.push(def.create(token, options));
            found = true;
          }
        }
        if (found) continue;
        idx = -1;
        while (++idx < matchersLen) {
          const def = matchers[idx];
          const token = getMatch(queryItem, def.singleRegex);
          if (token) {
            results.push(def.create(token, options));
            break;
          }
        }
      }
      return results;
    });
  }
  var ExtendedSearch = class {
    constructor(pattern, { isCaseSensitive = Config.isCaseSensitive, ignoreDiacritics = Config.ignoreDiacritics, includeMatches = Config.includeMatches, minMatchCharLength = Config.minMatchCharLength, ignoreLocation = Config.ignoreLocation, findAllMatches = Config.findAllMatches, location: location2 = Config.location, threshold = Config.threshold, distance = Config.distance } = {}) {
      this.query = null;
      this.options = {
        isCaseSensitive,
        ignoreDiacritics,
        includeMatches,
        minMatchCharLength,
        findAllMatches,
        ignoreLocation,
        location: location2,
        threshold,
        distance
      };
      pattern = isCaseSensitive ? pattern : pattern.toLowerCase();
      pattern = ignoreDiacritics ? stripDiacritics(pattern) : pattern;
      this.pattern = pattern;
      this.query = parseQuery(this.pattern, this.options);
    }
    static condition(_, options) {
      return options.useExtendedSearch;
    }
    searchIn(text) {
      const query = this.query;
      if (!query) return {
        isMatch: false,
        score: 1
      };
      const { includeMatches, isCaseSensitive, ignoreDiacritics } = this.options;
      text = isCaseSensitive ? text : text.toLowerCase();
      text = ignoreDiacritics ? stripDiacritics(text) : text;
      let numMatches = 0;
      const allIndices = [];
      let totalScore = 0;
      let hasInverse = false;
      for (let i = 0, qLen = query.length; i < qLen; i += 1) {
        const searchers = query[i];
        allIndices.length = 0;
        numMatches = 0;
        hasInverse = false;
        for (let j = 0, pLen = searchers.length; j < pLen; j += 1) {
          const matcher = searchers[j];
          const { isMatch, indices, score } = matcher.search(text);
          if (isMatch) {
            numMatches += 1;
            totalScore += score;
            if (isInverse(matcher.type)) hasInverse = true;
            if (includeMatches) if (MULTI_MATCH_TYPES.has(matcher.type)) allIndices.push(...indices);
            else allIndices.push(indices);
          } else {
            totalScore = 0;
            numMatches = 0;
            allIndices.length = 0;
            hasInverse = false;
            break;
          }
        }
        if (numMatches) {
          const result = {
            isMatch: true,
            score: totalScore / numMatches
          };
          if (hasInverse) result.hasInverse = true;
          if (includeMatches) result.indices = mergeIndices(allIndices);
          return result;
        }
      }
      return {
        isMatch: false,
        score: 1
      };
    }
  };
  var registeredSearchers = [];
  function register(...args) {
    registeredSearchers.push(...args);
  }
  function createSearcher(pattern, options) {
    for (let i = 0, len = registeredSearchers.length; i < len; i += 1) {
      const searcherClass = registeredSearchers[i];
      if (searcherClass.condition(pattern, options)) return new searcherClass(pattern, options);
    }
    return new BitapSearch(pattern, options);
  }
  var LogicalOperator = {
    AND: "$and",
    OR: "$or"
  };
  var KeyType = {
    PATH: "$path",
    PATTERN: "$val"
  };
  var isExpression = (query) => !!(query[LogicalOperator.AND] || query[LogicalOperator.OR]);
  var isPath = (query) => !!query[KeyType.PATH];
  var isLeaf = (query) => !isArray(query) && isObject(query) && !isExpression(query);
  var convertToExplicit = (query) => ({ [LogicalOperator.AND]: Object.keys(query).map((key) => ({ [key]: query[key] })) });
  function parse(query, options, { auto = true } = {}) {
    const next = (query2) => {
      if (isString(query2)) {
        const obj = {
          keyId: null,
          pattern: query2
        };
        if (auto) obj.searcher = createSearcher(query2, options);
        return obj;
      }
      const keys = Object.keys(query2);
      const isQueryPath = isPath(query2);
      if (!isQueryPath && keys.length > 1 && !isExpression(query2)) return next(convertToExplicit(query2));
      if (isLeaf(query2)) {
        const key = isQueryPath ? query2[KeyType.PATH] : keys[0];
        const pattern = isQueryPath ? query2[KeyType.PATTERN] : query2[key];
        if (!isString(pattern)) throw new Error(LOGICAL_SEARCH_INVALID_QUERY_FOR_KEY(key));
        const obj = {
          keyId: createKeyId(key),
          pattern
        };
        if (auto) obj.searcher = createSearcher(pattern, options);
        return obj;
      }
      const node = {
        children: [],
        operator: keys[0]
      };
      keys.forEach((key) => {
        const value = query2[key];
        if (isArray(value)) value.forEach((item) => {
          node.children.push(next(item));
        });
      });
      return node;
    };
    if (!isExpression(query)) query = convertToExplicit(query);
    return next(query);
  }
  function computeScoreSingle(matches, { ignoreFieldNorm = Config.ignoreFieldNorm }) {
    let totalScore = 1;
    matches.forEach(({ key, norm: norm2, score }) => {
      const weight = key ? key.weight : null;
      totalScore *= Math.pow(score === 0 && weight ? Number.EPSILON : score, (weight || 1) * (ignoreFieldNorm ? 1 : norm2));
    });
    return totalScore;
  }
  function computeScore(results, { ignoreFieldNorm = Config.ignoreFieldNorm }) {
    results.forEach((result) => {
      result.score = computeScoreSingle(result.matches, { ignoreFieldNorm });
    });
  }
  var MaxHeap = class {
    constructor(limit, comparator) {
      this.limit = limit;
      this.heap = [];
      this.comparator = comparator;
    }
    get size() {
      return this.heap.length;
    }
    insert(item) {
      if (this.size < this.limit) {
        this.heap.push(item);
        this._bubbleUp(this.size - 1);
      } else if (this.comparator(item, this.heap[0]) < 0) {
        this.heap[0] = item;
        this._sinkDown(0);
      }
    }
    extractSorted() {
      return this.heap.sort(this.comparator);
    }
    _bubbleUp(i) {
      const heap = this.heap;
      while (i > 0) {
        const parent = i - 1 >> 1;
        if (this.comparator(heap[i], heap[parent]) <= 0) break;
        const tmp = heap[i];
        heap[i] = heap[parent];
        heap[parent] = tmp;
        i = parent;
      }
    }
    _sinkDown(i) {
      const heap = this.heap;
      const len = heap.length;
      let largest = i;
      do {
        i = largest;
        const left = 2 * i + 1;
        const right = 2 * i + 2;
        if (left < len && this.comparator(heap[left], heap[largest]) > 0) largest = left;
        if (right < len && this.comparator(heap[right], heap[largest]) > 0) largest = right;
        if (largest !== i) {
          const tmp = heap[i];
          heap[i] = heap[largest];
          heap[largest] = tmp;
        }
      } while (largest !== i);
    }
  };
  function formatMatches(result) {
    const matches = [];
    result.matches.forEach((match) => {
      if (!isDefined(match.indices) || !match.indices.length) return;
      const obj = {
        indices: match.indices,
        value: match.value
      };
      if (match.key) obj.key = match.key.id;
      if (match.idx > -1) obj.refIndex = match.idx;
      matches.push(obj);
    });
    return matches;
  }
  function format(results, docs, { includeMatches = Config.includeMatches, includeScore = Config.includeScore } = {}) {
    return results.map((result) => {
      const { idx } = result;
      const data = {
        item: docs[idx],
        refIndex: idx
      };
      if (includeMatches) data.matches = formatMatches(result);
      if (includeScore) data.score = result.score;
      return data;
    });
  }
  var DEFAULT_TOKEN = /[\p{L}\p{M}\p{N}_]+/gu;
  var warned = /* @__PURE__ */ new WeakSet();
  function warnNonGlobal(regex) {
    if (!warned.has(regex)) {
      warned.add(regex);
      console.warn(`[Fuse] tokenize regex ${regex} lacks the global flag; only the first match per text will be returned. Add the 'g' flag.`);
    }
  }
  function resolveTokenize(tokenize2) {
    if (typeof tokenize2 === "function") {
      let validated = false;
      return (text) => {
        const result = tokenize2(text);
        if (!validated) {
          validated = true;
          if (!Array.isArray(result) || result.some((t) => typeof t !== "string")) throw new Error(`[Fuse] tokenize function must return string[]; received ${Array.isArray(result) ? "array containing non-strings" : typeof result}.`);
        }
        return result;
      };
    }
    if (tokenize2 instanceof RegExp) {
      if (!tokenize2.global) warnNonGlobal(tokenize2);
      return (text) => text.match(tokenize2) || [];
    }
    return (text) => text.match(DEFAULT_TOKEN) || [];
  }
  function createAnalyzer({ isCaseSensitive = false, ignoreDiacritics = false, tokenize: tokenize2 } = {}) {
    const tokenizeFn = resolveTokenize(tokenize2);
    return { tokenize(text) {
      if (!isCaseSensitive) text = text.toLowerCase();
      if (ignoreDiacritics) text = stripDiacritics(text);
      return tokenizeFn(text);
    } };
  }
  var TokenSearch = class {
    static condition(_, options) {
      return options.useTokenSearch;
    }
    constructor(pattern, options) {
      this.options = options;
      this.analyzer = createAnalyzer({
        isCaseSensitive: options.isCaseSensitive,
        ignoreDiacritics: options.ignoreDiacritics,
        tokenize: options.tokenize
      });
      const queryTerms = this.analyzer.tokenize(pattern);
      const { df, fieldCount } = options._invertedIndex;
      this.termSearchers = [];
      this.idfWeights = [];
      for (const term of queryTerms) {
        this.termSearchers.push(new BitapSearch(term, {
          location: options.location,
          threshold: options.threshold,
          distance: options.distance,
          includeMatches: options.includeMatches,
          findAllMatches: options.findAllMatches,
          minMatchCharLength: options.minMatchCharLength,
          isCaseSensitive: options.isCaseSensitive,
          ignoreDiacritics: options.ignoreDiacritics,
          ignoreLocation: true
        }));
        const docFreq = df.get(term) || 0;
        const idf = Math.log(1 + (fieldCount - docFreq + 0.5) / (docFreq + 0.5));
        this.idfWeights.push(idf);
      }
      this.combineAll = options.tokenMatch === "all";
      this.numTerms = this.termSearchers.length;
      this.useMask = this.numTerms <= 31;
    }
    searchIn(text) {
      if (!this.termSearchers.length) return {
        isMatch: false,
        score: 1
      };
      const allIndices = [];
      let weightedScore = 0;
      let maxPossibleScore = 0;
      let matchedCount = 0;
      let matchedMask = 0;
      const matchedTerms = this.combineAll && !this.useMask ? /* @__PURE__ */ new Set() : null;
      for (let i = 0; i < this.termSearchers.length; i++) {
        const result = this.termSearchers[i].searchIn(text);
        const idf = this.idfWeights[i];
        maxPossibleScore += idf;
        if (result.isMatch) {
          matchedCount++;
          weightedScore += idf * (1 - result.score);
          if (result.indices) allIndices.push(...result.indices);
          if (this.combineAll) if (this.useMask) matchedMask |= 1 << i;
          else matchedTerms.add(i);
        }
      }
      if (matchedCount === 0) return {
        isMatch: false,
        score: 1
      };
      const normalized = maxPossibleScore > 0 ? 1 - weightedScore / maxPossibleScore : 0;
      const searchResult = {
        isMatch: true,
        score: Math.max(1e-3, normalized)
      };
      if (this.options.includeMatches && allIndices.length) searchResult.indices = mergeIndices(allIndices);
      if (this.combineAll) {
        if (this.useMask) searchResult.matchedMask = matchedMask;
        else searchResult.matchedTerms = matchedTerms;
        searchResult.termCount = this.numTerms;
      }
      return searchResult;
    }
  };
  function addField(index, text, docIdx, analyzer) {
    const tokens = analyzer.tokenize(text);
    if (!tokens.length) return;
    index.fieldCount++;
    index.docFieldCount.set(docIdx, (index.docFieldCount.get(docIdx) || 0) + 1);
    const distinctTerms = new Set(tokens);
    let perDocTerms = index.docTermFieldHits.get(docIdx);
    if (!perDocTerms) {
      perDocTerms = /* @__PURE__ */ new Map();
      index.docTermFieldHits.set(docIdx, perDocTerms);
    }
    for (const term of distinctTerms) {
      perDocTerms.set(term, (perDocTerms.get(term) || 0) + 1);
      index.df.set(term, (index.df.get(term) || 0) + 1);
    }
  }
  function ingestRecord(index, record, keyCount, analyzer) {
    const { i: docIdx, v, $: fields } = record;
    if (v !== void 0) {
      addField(index, v, docIdx, analyzer);
      return;
    }
    if (!fields) return;
    for (let keyIdx = 0; keyIdx < keyCount; keyIdx++) {
      const value = fields[keyIdx];
      if (!value) continue;
      if (Array.isArray(value)) for (const sub of value) addField(index, sub.v, docIdx, analyzer);
      else addField(index, value.v, docIdx, analyzer);
    }
  }
  function buildInvertedIndex(records, keyCount, analyzer) {
    const index = {
      fieldCount: 0,
      df: /* @__PURE__ */ new Map(),
      docFieldCount: /* @__PURE__ */ new Map(),
      docTermFieldHits: /* @__PURE__ */ new Map()
    };
    for (const record of records) ingestRecord(index, record, keyCount, analyzer);
    return index;
  }
  function addToInvertedIndex(index, record, keyCount, analyzer) {
    ingestRecord(index, record, keyCount, analyzer);
  }
  function removeFromInvertedIndex(index, docIdx) {
    const fieldCount = index.docFieldCount.get(docIdx);
    if (fieldCount === void 0) return;
    index.fieldCount -= fieldCount;
    index.docFieldCount.delete(docIdx);
    const perDocTerms = index.docTermFieldHits.get(docIdx);
    if (!perDocTerms) return;
    for (const [term, hits] of perDocTerms) {
      const next = (index.df.get(term) || 0) - hits;
      if (next <= 0) index.df.delete(term);
      else index.df.set(term, next);
    }
    index.docTermFieldHits.delete(docIdx);
  }
  function removeAndShiftInvertedIndex(index, removedIndices) {
    if (removedIndices.length === 0) return;
    const sorted = Array.from(new Set(removedIndices)).sort((a, b) => a - b);
    for (const idx of sorted) removeFromInvertedIndex(index, idx);
    const shift = (oldIdx) => {
      let lo = 0;
      let hi = sorted.length;
      while (lo < hi) {
        const mid = lo + hi >>> 1;
        if (sorted[mid] < oldIdx) lo = mid + 1;
        else hi = mid;
      }
      return oldIdx - lo;
    };
    const firstRemoved = sorted[0];
    const shiftedDocFieldCount = /* @__PURE__ */ new Map();
    for (const [oldKey, count] of index.docFieldCount) shiftedDocFieldCount.set(oldKey > firstRemoved ? shift(oldKey) : oldKey, count);
    index.docFieldCount = shiftedDocFieldCount;
    const shiftedDocTermFieldHits = /* @__PURE__ */ new Map();
    for (const [oldKey, terms] of index.docTermFieldHits) shiftedDocTermFieldHits.set(oldKey > firstRemoved ? shift(oldKey) : oldKey, terms);
    index.docTermFieldHits = shiftedDocTermFieldHits;
  }
  var Fuse = class {
    constructor(docs, options, index) {
      this.options = {
        ...Config,
        ...options
      };
      if (this.options.useExtendedSearch && false) ;
      if (this.options.useTokenSearch && false) ;
      this._keyStore = new KeyStore(this.options.keys);
      this._docs = docs;
      this._myIndex = null;
      this._invertedIndex = null;
      this.setCollection(docs, index);
      this._lastQuery = null;
      this._lastSearcher = null;
    }
    _getSearcher(query) {
      if (this._lastQuery === query) return this._lastSearcher;
      const searcher = createSearcher(query, this._invertedIndex ? {
        ...this.options,
        _invertedIndex: this._invertedIndex
      } : this.options);
      this._lastQuery = query;
      this._lastSearcher = searcher;
      return searcher;
    }
    setCollection(docs, index) {
      this._docs = docs;
      if (index && !(index instanceof FuseIndex)) throw new Error(INCORRECT_INDEX_TYPE);
      this._myIndex = index || createIndex(this.options.keys, this._docs, {
        getFn: this.options.getFn,
        fieldNormWeight: this.options.fieldNormWeight
      });
      if (this.options.useTokenSearch) {
        const analyzer = createAnalyzer({
          isCaseSensitive: this.options.isCaseSensitive,
          ignoreDiacritics: this.options.ignoreDiacritics,
          tokenize: this.options.tokenize
        });
        this._invertedIndex = buildInvertedIndex(this._myIndex.records, this._myIndex.keys.length, analyzer);
      }
      this._invalidateSearcherCache();
    }
    add(doc) {
      if (!isDefined(doc)) return;
      this._docs.push(doc);
      const record = this._myIndex.add(doc, this._docs.length - 1);
      if (this._invertedIndex && record) {
        const analyzer = createAnalyzer({
          isCaseSensitive: this.options.isCaseSensitive,
          ignoreDiacritics: this.options.ignoreDiacritics,
          tokenize: this.options.tokenize
        });
        addToInvertedIndex(this._invertedIndex, record, this._myIndex.keys.length, analyzer);
      }
      this._invalidateSearcherCache();
    }
    remove(predicate = () => false) {
      const results = [];
      const indicesToRemove = [];
      for (let i = 0, len = this._docs.length; i < len; i += 1) if (predicate(this._docs[i], i)) {
        results.push(this._docs[i]);
        indicesToRemove.push(i);
      }
      if (indicesToRemove.length) {
        if (this._invertedIndex) removeAndShiftInvertedIndex(this._invertedIndex, indicesToRemove);
        const toRemove = new Set(indicesToRemove);
        this._docs = this._docs.filter((_, i) => !toRemove.has(i));
        this._myIndex.removeAll(indicesToRemove);
        this._invalidateSearcherCache();
      }
      return results;
    }
    removeAt(idx) {
      if (!Number.isInteger(idx) || idx < 0 || idx >= this._docs.length) throw new Error(INVALID_DOC_INDEX);
      if (this._invertedIndex) removeAndShiftInvertedIndex(this._invertedIndex, [idx]);
      const doc = this._docs.splice(idx, 1)[0];
      this._myIndex.removeAt(idx);
      this._invalidateSearcherCache();
      return doc;
    }
    _invalidateSearcherCache() {
      this._lastQuery = null;
      this._lastSearcher = null;
    }
    getIndex() {
      return this._myIndex;
    }
    _normalizedKeys() {
      return this._myIndex.keys.map((key) => this._keyStore.get(key.id) || key);
    }
    search(query, options) {
      const { limit = -1 } = options || {};
      const { includeMatches, includeScore, shouldSort, sortFn, ignoreFieldNorm } = this.options;
      if (isString(query) && !query.trim()) {
        let docs = this._docs.map((item, idx) => ({
          item,
          refIndex: idx
        }));
        if (isNumber(limit) && limit > -1) docs = docs.slice(0, limit);
        return docs;
      }
      const useHeap = shouldSort && isNumber(limit) && limit > 0 && isString(query);
      const comparator = sortFn;
      const stable = (a, b) => comparator(a, b) || a.idx - b.idx;
      let results;
      if (useHeap) {
        const heap = new MaxHeap(limit, stable);
        if (isString(this._docs[0])) this._searchStringList(query, {
          heap,
          ignoreFieldNorm
        });
        else this._searchObjectList(query, {
          heap,
          ignoreFieldNorm
        });
        results = heap.extractSorted();
      } else {
        results = isString(query) ? isString(this._docs[0]) ? this._searchStringList(query) : this._searchObjectList(query) : this._searchLogical(query);
        computeScore(results, { ignoreFieldNorm });
        if (shouldSort) results.sort(isString(query) ? stable : comparator);
        if (isNumber(limit) && limit > -1) results = results.slice(0, limit);
      }
      return format(results, this._docs, {
        includeMatches,
        includeScore
      });
    }
    _searchStringList(query, { heap, ignoreFieldNorm } = {}) {
      const searcher = this._getSearcher(query);
      const requireAllTokens = this.options.useTokenSearch && this.options.tokenMatch === "all";
      const { records } = this._myIndex;
      const results = heap ? null : [];
      records.forEach(({ v: text, i: idx, n: norm2 }) => {
        if (!isDefined(text)) return;
        const searchResult = searcher.searchIn(text);
        if (searchResult.isMatch) {
          const match = {
            score: searchResult.score,
            value: text,
            norm: norm2,
            indices: searchResult.indices
          };
          if (requireAllTokens) {
            match.matchedMask = searchResult.matchedMask;
            match.matchedTerms = searchResult.matchedTerms;
            match.termCount = searchResult.termCount;
          }
          const matches = [match];
          if (!requireAllTokens || this._coversAllTokens(matches)) {
            const result = {
              item: text,
              idx,
              matches
            };
            if (heap) {
              result.score = computeScoreSingle(result.matches, { ignoreFieldNorm });
              heap.insert(result);
            } else results.push(result);
          }
        }
      });
      return results;
    }
    _searchLogical(query) {
      const expression = parse(query, this.options);
      const keys = this._normalizedKeys();
      const evaluate = (node, item, idx) => {
        if (!("children" in node)) {
          const { keyId, searcher } = node;
          let matches;
          if (keyId === null) {
            matches = [];
            keys.forEach((key, keyIndex) => {
              matches.push(...this._findMatches({
                key,
                value: item[keyIndex],
                searcher
              }));
            });
          } else matches = this._findMatches({
            key: this._keyStore.get(keyId),
            value: this._myIndex.getValueForItemAtKeyId(item, keyId),
            searcher
          });
          if (matches && matches.length) return [{
            idx,
            item,
            matches
          }];
          return [];
        }
        const { children, operator } = node;
        const res = [];
        for (let i = 0, len = children.length; i < len; i += 1) {
          const child = children[i];
          const result = evaluate(child, item, idx);
          if (result.length) res.push(...result);
          else if (operator === LogicalOperator.AND) return [];
        }
        return res;
      };
      const records = this._myIndex.records;
      const resultMap = /* @__PURE__ */ new Map();
      const results = [];
      records.forEach(({ $: item, i: idx }) => {
        if (isDefined(item)) {
          const expResults = evaluate(expression, item, idx);
          if (expResults.length) {
            if (!resultMap.has(idx)) {
              resultMap.set(idx, {
                idx,
                item,
                matches: []
              });
              results.push(resultMap.get(idx));
            }
            expResults.forEach(({ matches }) => {
              resultMap.get(idx).matches.push(...matches);
            });
          }
        }
      });
      return results;
    }
    _searchObjectList(query, { heap, ignoreFieldNorm } = {}) {
      const searcher = this._getSearcher(query);
      const requireAllTokens = this.options.useTokenSearch && this.options.tokenMatch === "all";
      const { records } = this._myIndex;
      const keys = this._normalizedKeys();
      const results = heap ? null : [];
      records.forEach(({ $: item, i: idx }) => {
        if (!isDefined(item)) return;
        const matches = [];
        let anyKeyFailed = false;
        let hasInverse = false;
        keys.forEach((key, keyIndex) => {
          const keyMatches = this._findMatches({
            key,
            value: item[keyIndex],
            searcher
          });
          if (keyMatches.length) {
            matches.push(...keyMatches);
            if (keyMatches[0].hasInverse) hasInverse = true;
          } else anyKeyFailed = true;
        });
        if (hasInverse && anyKeyFailed) return;
        if (matches.length && (!requireAllTokens || this._coversAllTokens(matches))) {
          const result = {
            idx,
            item,
            matches
          };
          if (heap) {
            result.score = computeScoreSingle(result.matches, { ignoreFieldNorm });
            heap.insert(result);
          } else results.push(result);
        }
      });
      return results;
    }
    _findMatches({ key, value, searcher }) {
      if (!isDefined(value)) return [];
      const matches = [];
      if (isArray(value)) value.forEach(({ v: text, i: idx, n: norm2 }) => {
        if (!isDefined(text)) return;
        const searchResult = searcher.searchIn(text);
        if (searchResult.isMatch) {
          const match = {
            score: searchResult.score,
            key,
            value: text,
            idx,
            norm: norm2,
            indices: searchResult.indices,
            hasInverse: searchResult.hasInverse
          };
          if (searchResult.termCount !== void 0) {
            match.matchedMask = searchResult.matchedMask;
            match.matchedTerms = searchResult.matchedTerms;
            match.termCount = searchResult.termCount;
          }
          matches.push(match);
        }
      });
      else {
        const { v: text, n: norm2 } = value;
        const searchResult = searcher.searchIn(text);
        if (searchResult.isMatch) {
          const match = {
            score: searchResult.score,
            key,
            value: text,
            norm: norm2,
            indices: searchResult.indices,
            hasInverse: searchResult.hasInverse
          };
          if (searchResult.termCount !== void 0) {
            match.matchedMask = searchResult.matchedMask;
            match.matchedTerms = searchResult.matchedTerms;
            match.termCount = searchResult.termCount;
          }
          matches.push(match);
        }
      }
      return matches;
    }
    _coversAllTokens(matches) {
      const termCount = matches.length ? matches[0].termCount : void 0;
      if (termCount === void 0) return true;
      if (termCount <= 31) {
        let coverage2 = 0;
        for (let i = 0; i < matches.length; i++) coverage2 |= matches[i].matchedMask || 0;
        return coverage2 === 2 ** termCount - 1;
      }
      const coverage = /* @__PURE__ */ new Set();
      for (let i = 0; i < matches.length; i++) {
        const terms = matches[i].matchedTerms;
        if (terms) for (const t of terms) coverage.add(t);
      }
      return coverage.size === termCount;
    }
  };
  Fuse.version = "7.5.0";
  Fuse.createIndex = createIndex;
  Fuse.parseIndex = parseIndex;
  Fuse.config = Config;
  Fuse.match = function(pattern, text, options) {
    if (options && options.useTokenSearch) throw new Error(FUSE_MATCH_TOKEN_SEARCH_UNSUPPORTED);
    return createSearcher(pattern, {
      ...Config,
      ...options
    }).searchIn(text);
  };
  Fuse.parseQuery = parse;
  register(ExtendedSearch);
  register(TokenSearch);
  Fuse.use = function(...plugins) {
    plugins.forEach((plugin) => register(plugin));
  };
  var entry_default = Fuse;

  // src/search/fuzzy-search.js
  function makeExactIndex(items) {
    const index = /* @__PURE__ */ new Map();
    for (const item of items) {
      const keys = [
        item.title,
        ...item.names ?? [],
        ...item.normalizedNames ?? []
      ];
      for (const key of keys) {
        const normalized = normalizeTitle(key);
        if (!normalized) {
          continue;
        }
        const bucket = index.get(normalized) ?? [];
        if (!bucket.some((candidate) => candidate.id === item.id)) {
          bucket.push(item);
        }
        index.set(normalized, bucket);
      }
    }
    return index;
  }
  function makeInitialIndex(items) {
    const index = /* @__PURE__ */ new Map();
    for (const item of items) {
      const initials = new Set(
        (item.normalizedNames ?? []).map((name) => String(name ?? "").slice(0, 1)).filter(Boolean)
      );
      for (const initial of initials) {
        const bucket = index.get(initial) ?? [];
        bucket.push(item);
        index.set(initial, bucket);
      }
    }
    return index;
  }
  function makeResult(item, score, matchedBy) {
    return {
      item,
      score,
      confidence: Math.max(0, Math.min(1, 1 - score)),
      matchedBy
    };
  }
  var LocalAnimeSearch = class {
    constructor(items, options = {}) {
      this.items = Array.isArray(items) ? items : [];
      this.threshold = options.threshold ?? 0.42;
      this.exactIndex = makeExactIndex(this.items);
      this.initialIndex = makeInitialIndex(this.items);
      this.siteIndex = makeSiteIndex(this.items);
      this.fuse = null;
      this.fuseOptions = {
        includeScore: true,
        ignoreLocation: true,
        minMatchCharLength: 2,
        threshold: this.threshold,
        keys: [
          { name: "title", weight: 0.35 },
          { name: "names", weight: 0.4 },
          { name: "normalizedNames", weight: 0.2 },
          { name: "searchText", weight: 0.05 }
        ]
      };
    }
    setThreshold(threshold) {
      this.threshold = threshold;
      if (this.fuse) {
        this.fuse.options.threshold = threshold;
      }
    }
    getFuse() {
      if (!this.fuse) {
        this.fuse = new entry_default(this.items, {
          ...this.fuseOptions,
          threshold: this.threshold
        });
      }
      return this.fuse;
    }
    search(query, options = {}) {
      const originalQuery = String(query ?? "").trim();
      const normalizedQuery = normalizeTitle(originalQuery);
      if (!normalizedQuery) {
        return [];
      }
      const limit = options.limit ?? 10;
      const threshold = options.threshold ?? this.threshold;
      const results = /* @__PURE__ */ new Map();
      const exactMatches = this.exactIndex.get(normalizedQuery) ?? [];
      for (const item of exactMatches) {
        results.set(item.id, makeResult(item, 0, "exact"));
      }
      if (normalizedQuery.length >= 2) {
        const candidates = this.initialIndex.get(normalizedQuery.slice(0, 1)) ?? this.items;
        for (const item of candidates) {
          const keys = item.normalizedNames ?? [];
          if (keys.some(
            (key) => key.length >= normalizedQuery.length && (key.startsWith(normalizedQuery) || key.includes(normalizedQuery))
          )) {
            if (!results.has(item.id)) {
              results.set(item.id, makeResult(item, 0.12, "substring"));
            }
          }
        }
      }
      if (options.fuzzy !== false) {
        const fuse = this.getFuse();
        if (fuse.options.threshold !== threshold) {
          fuse.options.threshold = threshold;
        }
        for (const result of fuse.search(originalQuery, { limit: limit * 2 })) {
          const existing = results.get(result.item.id);
          if (!existing || result.score < existing.score) {
            results.set(
              result.item.id,
              makeResult(result.item, result.score ?? 1, "fuzzy")
            );
          }
        }
      }
      return [...results.values()].sort((left, right) => left.score - right.score).slice(0, limit);
    }
    findBySiteId(site, id) {
      const expected = String(id ?? "");
      if (!site || !expected) {
        return null;
      }
      return this.siteIndex.get(site)?.get(expected) ?? null;
    }
  };
  function makeSiteIndex(items) {
    const index = /* @__PURE__ */ new Map();
    for (const item of items) {
      for (const [site, id] of Object.entries(item.sites ?? {})) {
        const expected = String(id ?? "");
        if (!site || !expected) {
          continue;
        }
        const siteEntries = index.get(site) ?? /* @__PURE__ */ new Map();
        if (!siteEntries.has(expected)) {
          siteEntries.set(expected, item);
        }
        index.set(site, siteEntries);
      }
    }
    return index;
  }

  // src/index/index-service.js
  var PACKAGE_META_URL = "https://data.jsdelivr.com/v1/package/npm/bangumi-data";
  var NPM_LATEST_URL = "https://registry.npmjs.org/bangumi-data/latest";
  var CHECK_INTERVAL_MS = {
    [UPDATE_FREQUENCIES.STARTUP]: 15 * 60 * 1e3,
    [UPDATE_FREQUENCIES.DAILY]: 24 * 60 * 60 * 1e3,
    [UPDATE_FREQUENCIES.WEEKLY]: 7 * 24 * 60 * 60 * 1e3
  };
  var INDEX_STATES = Object.freeze({
    DISABLED: "disabled",
    LOADING: "loading",
    EMPTY: "empty",
    READY: "ready",
    CHECKING: "checking",
    UPDATING: "updating",
    ERROR: "error"
  });
  function sourceIdForSettings(settings) {
    if (settings.index.source === INDEX_SOURCES.CUSTOM) {
      return `custom:${settings.index.customIndexUrl}`;
    }
    return INDEX_SOURCES.BANGUMI_DATA;
  }
  function sourceMatchesSettings(snapshot, settings) {
    return snapshot?.schemaVersion === INDEX_SCHEMA_VERSION && snapshot?.source?.id === sourceIdForSettings(settings) && indexItemsHaveSearchFields(snapshot.items) && (settings.index.source !== INDEX_SOURCES.BANGUMI_DATA || snapshot.items.every(
      (item) => typeof item.displayTitle === "string" && item.displayTitle.trim()
    ));
  }
  function fnv1a2(text) {
    let hash = 2166136261;
    for (let index = 0; index < text.length; index += 1) {
      hash ^= text.charCodeAt(index);
      hash = Math.imul(hash, 16777619);
    }
    return (hash >>> 0).toString(16).padStart(8, "0");
  }
  function isCheckDue(snapshot, frequency) {
    if (frequency === UPDATE_FREQUENCIES.MANUAL) {
      return false;
    }
    const interval = CHECK_INTERVAL_MS[frequency];
    const lastChecked = Date.parse(snapshot?.source?.lastCheckedAt ?? "");
    return !Number.isFinite(lastChecked) || Date.now() - lastChecked >= interval;
  }
  var AnimeIndexService = class {
    constructor({ settingsStore, searchOptions = {} }) {
      this.settingsStore = settingsStore;
      this.searchOptions = searchOptions;
      this.snapshot = null;
      this.search = new LocalAnimeSearch([], this.searchOptions);
      this.state = {
        status: INDEX_STATES.EMPTY,
        message: "索引尚未加载",
        itemCount: 0,
        sourceVersion: null,
        lastCheckedAt: null
      };
      this.listeners = /* @__PURE__ */ new Set();
      this.updatePromise = null;
    }
    subscribe(listener) {
      this.listeners.add(listener);
      listener(this.getState());
      return () => this.listeners.delete(listener);
    }
    getState() {
      return { ...this.state };
    }
    getSearch() {
      return this.search;
    }
    emit(patch) {
      this.state = {
        ...this.state,
        ...patch,
        itemCount: this.snapshot?.itemCount ?? 0,
        sourceVersion: this.snapshot?.source?.version ?? null,
        lastCheckedAt: this.snapshot?.source?.lastCheckedAt ?? null
      };
      for (const listener of this.listeners) {
        listener(this.getState());
      }
    }
    rebuildSearch() {
      const threshold = this.settingsStore.get().matching.fuzzyThreshold ?? this.searchOptions.threshold;
      this.search = new LocalAnimeSearch(this.snapshot?.items ?? [], {
        ...this.searchOptions,
        threshold
      });
    }
    async initialize() {
      const settings = this.settingsStore.get();
      if (!settings.index.enabled) {
        this.snapshot = null;
        this.rebuildSearch();
        this.emit({
          status: INDEX_STATES.DISABLED,
          message: "番剧索引已关闭"
        });
        return;
      }
      this.emit({ status: INDEX_STATES.LOADING, message: "正在读取本地索引" });
      const cached = await readIndexSnapshot();
      if (sourceMatchesSettings(cached, settings)) {
        this.snapshot = cached;
        this.rebuildSearch();
        this.emit({
          status: INDEX_STATES.READY,
          message: `已加载 ${cached.itemCount.toLocaleString("zh-CN")} 条番剧`
        });
      } else {
        this.snapshot = null;
        this.rebuildSearch();
        this.emit({
          status: INDEX_STATES.EMPTY,
          message: "本地暂无可用索引"
        });
      }
      if (isCheckDue(this.snapshot, settings.index.updateFrequency)) {
        const update = this.checkForUpdates({ automatic: true });
        if (this.snapshot) {
          update.catch(() => {
          });
        } else {
          await update.catch(() => {
          });
        }
      }
    }
    async checkForUpdates(options = {}) {
      if (this.updatePromise) {
        return this.updatePromise;
      }
      const settings = this.settingsStore.get();
      if (!settings.index.enabled) {
        return false;
      }
      if (!options.force && !isCheckDue(this.snapshot, settings.index.updateFrequency)) {
        return false;
      }
      this.updatePromise = this.runUpdate(settings, options);
      try {
        return await this.updatePromise;
      } finally {
        this.updatePromise = null;
      }
    }
    async runUpdate(settings, options) {
      this.emit({ status: INDEX_STATES.CHECKING, message: "正在检查索引更新" });
      try {
        const updated = settings.index.source === INDEX_SOURCES.CUSTOM ? await this.updateFromCustomSource(settings) : await this.updateFromBangumiData(settings);
        this.rebuildSearch();
        const message = updated ? `索引已更新至 ${this.snapshot?.source?.version ?? "新版本"}` : options.force ? "索引已是最新版本" : "索引检查完成";
        this.emit({ status: INDEX_STATES.READY, message });
        return updated;
      } catch (error) {
        this.emit({
          status: this.snapshot ? INDEX_STATES.READY : INDEX_STATES.ERROR,
          message: this.snapshot ? `更新失败，继续使用本地索引：${toErrorMessage(error)}` : `索引下载失败：${toErrorMessage(error)}`
        });
        throw error;
      }
    }
    async updateFromBangumiData(settings) {
      const version = await this.fetchLatestBangumiDataVersion();
      const now = (/* @__PURE__ */ new Date()).toISOString();
      if (this.snapshot?.source?.version === version) {
        this.snapshot = {
          ...this.snapshot,
          source: { ...this.snapshot.source, lastCheckedAt: now }
        };
        await writeIndexSnapshot(this.snapshot);
        return false;
      }
      this.emit({
        status: INDEX_STATES.UPDATING,
        message: `正在下载 bangumi-data ${version}`
      });
      const sourceUrl = `https://cdn.jsdelivr.net/npm/bangumi-data@${encodeURIComponent(version)}/dist/data.json`;
      let raw;
      try {
        raw = await requestJson(sourceUrl, { timeout: 6e4 });
      } catch {
        raw = await requestJson(
          `https://unpkg.com/bangumi-data@${encodeURIComponent(version)}/dist/data.json`,
          { timeout: 6e4 }
        );
      }
      this.snapshot = buildSlimIndex(raw, {
        sourceId: INDEX_SOURCES.BANGUMI_DATA,
        sourceName: "bangumi-data",
        sourceVersion: version,
        sourceUrl,
        fetchedAt: now,
        lastCheckedAt: now,
        license: "CC BY 4.0"
      });
      await writeIndexSnapshot(this.snapshot);
      return true;
    }
    async fetchLatestBangumiDataVersion() {
      try {
        const metadata = await requestJson(PACKAGE_META_URL, { timeout: 15e3 });
        const version = metadata?.tags?.latest;
        if (version) {
          return String(version);
        }
      } catch {
      }
      const latest = await requestJson(NPM_LATEST_URL, { timeout: 15e3 });
      if (!latest?.version) {
        throw new Error("无法取得 bangumi-data 最新版本号");
      }
      return String(latest.version);
    }
    async updateFromCustomSource(settings) {
      const sourceUrl = settings.index.customIndexUrl;
      if (!/^https?:\/\//iu.test(sourceUrl)) {
        throw new Error("请先填写有效的自定义索引 URL");
      }
      this.emit({
        status: INDEX_STATES.UPDATING,
        message: "正在检查自定义索引"
      });
      const text = await requestText(sourceUrl, {
        timeout: 6e4,
        headers: { "Cache-Control": "no-cache" }
      });
      let raw;
      try {
        raw = JSON.parse(text);
      } catch {
        throw new Error("自定义索引不是有效 JSON");
      }
      const contentHash = fnv1a2(text);
      if (this.snapshot?.source?.contentHash === contentHash && this.snapshot?.source?.id === `custom:${sourceUrl}`) {
        this.snapshot = {
          ...this.snapshot,
          source: {
            ...this.snapshot.source,
            lastCheckedAt: (/* @__PURE__ */ new Date()).toISOString()
          }
        };
        await writeIndexSnapshot(this.snapshot);
        return false;
      }
      const now = (/* @__PURE__ */ new Date()).toISOString();
      this.snapshot = normalizeIndexPayload(raw, {
        id: `custom:${sourceUrl}`,
        sourceId: `custom:${sourceUrl}`,
        sourceName: raw?.source?.name ?? "custom-index",
        sourceVersion: raw?.source?.version ?? (/* @__PURE__ */ new Date()).toISOString().slice(0, 10),
        sourceUrl,
        fetchedAt: now,
        lastCheckedAt: now,
        license: raw?.source?.license ?? "unknown",
        contentHash
      });
      if (!indexItemsHaveSearchFields(this.snapshot.items)) {
        throw new Error("自定义索引数据格式不正确");
      }
      await writeIndexSnapshot(this.snapshot);
      return true;
    }
    async forceUpdate() {
      return this.checkForUpdates({ force: true });
    }
    async clearCache() {
      await clearIndexSnapshot();
      this.snapshot = null;
      this.rebuildSearch();
      this.emit({ status: INDEX_STATES.EMPTY, message: "本地索引已清除" });
    }
    onSettingsChanged() {
      const settings = this.settingsStore.get();
      this.search.setThreshold(settings.matching.fuzzyThreshold);
      if (!settings.index.enabled) {
        this.snapshot = null;
        this.rebuildSearch();
        this.emit({
          status: INDEX_STATES.DISABLED,
          message: "番剧索引已关闭"
        });
        return;
      }
      if (!sourceMatchesSettings(this.snapshot, settings)) {
        this.initialize();
        return;
      }
      if (isCheckDue(this.snapshot, settings.index.updateFrequency)) {
        this.checkForUpdates({ automatic: true }).catch(() => {
        });
      }
    }
  };

  // src/recognizers/bilibili.js
  var FOLLOW_PAGE_SIZE = 30;
  var MAX_FOLLOW_ITEMS = 2e3;
  var MAX_FOLLOW_PAGES = 100;
  async function fetchBilibiliSeasonMetadata(ids) {
    const queryKey = ids.episodeId ? "ep_id" : ids.seasonId ? "season_id" : null;
    if (!queryKey) {
      return null;
    }
    const endpoint = new URL("https://api.bilibili.com/pgc/view/web/season");
    endpoint.searchParams.set(queryKey, ids.episodeId ?? ids.seasonId);
    const response = await requestJson(endpoint.toString(), {
      timeout: 15e3,
      headers: {
        Accept: "application/json",
        Referer: "https://www.bilibili.com/"
      }
    });
    if (response?.code !== 0 || !response?.result) {
      throw new Error(response?.message ?? "Bilibili PGC 接口未返回数据");
    }
    const result = response.result;
    const aliases = String(result.alias ?? "").split(/[、,，/]/u).map(cleanDisplayTitle).filter(Boolean);
    const primaryTitle = cleanDisplayTitle(
      result.title || result.season_title || aliases[0]
    );
    const names = [
      primaryTitle,
      cleanDisplayTitle(result.season_title),
      ...aliases
    ].filter(Boolean);
    return {
      mediaId: result.media_id ? String(result.media_id) : null,
      seasonId: result.season_id ? String(result.season_id) : null,
      title: primaryTitle,
      names: [...new Set(names)],
      titleVariants: names.flatMap((title) => extractTitleVariants(title)),
      summary: String(result.evaluate ?? ""),
      actors: String(result.actors ?? ""),
      staff: String(result.staff ?? ""),
      coverUrl: normalizeCoverUrl(result.cover),
      rating: Number.isFinite(Number(result.rating?.score)) ? Number(result.rating.score) : null,
      ratingCount: Number(result.rating?.count ?? 0) || null,
      publish: result.publish ?? null
    };
  }
  function parseBilibiliShortComments(payload, limit = 12) {
    const comments = Array.isArray(payload?.data?.list) ? payload.data.list : [];
    const seen = /* @__PURE__ */ new Set();
    return comments.map((comment) => ({
      text: String(comment?.content ?? "").replace(/\s+/gu, " ").trim().slice(0, 500),
      score: Number(comment?.score) || null,
      progress: String(comment?.progress ?? "").trim(),
      author: String(comment?.author?.uname ?? "").trim(),
      source: "bilibili:short-review"
    })).filter((comment) => {
      if (comment.text.length < 2 || seen.has(comment.text)) {
        return false;
      }
      seen.add(comment.text);
      return true;
    }).slice(0, limit);
  }
  async function fetchBilibiliShortComments(mediaId, options = {}) {
    const id = String(mediaId ?? "").trim();
    if (!id) {
      return [];
    }
    const endpoint = new URL(
      "https://api.bilibili.com/pgc/review/short/list"
    );
    endpoint.searchParams.set("media_id", id);
    endpoint.searchParams.set("ps", String(options.limit ?? 12));
    endpoint.searchParams.set("sort", "0");
    const response = await requestJson(endpoint.toString(), {
      timeout: 12e3,
      headers: {
        Accept: "application/json",
        Referer: "https://www.bilibili.com/"
      }
    });
    if (response?.code !== 0) {
      throw new Error(response?.message ?? "Bilibili 短评接口未返回数据");
    }
    return parseBilibiliShortComments(response, options.limit ?? 12);
  }
  function parseBilibiliFollowPage(payload) {
    const data = payload?.data ?? {};
    const rawItems = Array.isArray(data.list) ? data.list : [];
    const items = rawItems.map((item) => {
      const mediaId = String(item?.media_id ?? "").trim();
      const seasonId = String(item?.season_id ?? "").trim();
      const title = cleanDisplayTitle(
        item?.title ?? item?.season_title ?? item?.name
      );
      if (!mediaId) {
        return null;
      }
      return {
        mediaId,
        seasonId: seasonId || null,
        title: title || `Bilibili media ${mediaId}`,
        coverUrl: normalizeCoverUrl(item?.cover),
        source: "bilibili-follow-api"
      };
    }).filter(Boolean);
    return {
      items,
      page: Math.max(1, Number(data.pn) || 1),
      pageSize: Math.max(1, Number(data.ps) || rawItems.length || FOLLOW_PAGE_SIZE),
      total: Math.max(0, Number(data.total) || 0)
    };
  }
  async function fetchBilibiliFollowList(uid, options = {}) {
    const vmid = String(uid ?? "").trim();
    if (!/^\d+$/u.test(vmid)) {
      throw new Error("无法从当前追番页识别用户 UID");
    }
    const request = options.requestJsonImpl ?? requestJson;
    const maxItems = Math.max(
      1,
      Math.min(MAX_FOLLOW_ITEMS, Number(options.maxItems) || MAX_FOLLOW_ITEMS)
    );
    const maxPages = Math.max(
      1,
      Math.min(MAX_FOLLOW_PAGES, Number(options.maxPages) || MAX_FOLLOW_PAGES)
    );
    const concurrency = Math.max(
      1,
      Math.min(4, Number(options.concurrency) || 3)
    );
    const cards = [];
    const seen = /* @__PURE__ */ new Set();
    let total = 0;
    let reachedEnd = false;
    let fetchedPages = 0;
    const fetchPage = async (page) => {
      const endpoint = new URL(
        "https://api.bilibili.com/x/space/bangumi/follow/list"
      );
      endpoint.searchParams.set("type", "1");
      endpoint.searchParams.set("follow_status", "0");
      endpoint.searchParams.set("pn", String(page));
      endpoint.searchParams.set("ps", String(FOLLOW_PAGE_SIZE));
      endpoint.searchParams.set("vmid", vmid);
      endpoint.searchParams.set("order", "0");
      const response = await request(endpoint.toString(), {
        timeout: 2e4,
        headers: {
          Accept: "application/json",
          Referer: `https://space.bilibili.com/${vmid}/bangumi`
        }
      });
      if (response?.code !== 0) {
        throw new Error(response?.message ?? "Bilibili 追番接口未返回数据");
      }
      fetchedPages = Math.max(fetchedPages, page);
      return parseBilibiliFollowPage(response);
    };
    const appendPage = (parsed) => {
      total = Math.max(total, parsed.total);
      for (const card of parsed.items) {
        if (!seen.has(card.mediaId)) {
          seen.add(card.mediaId);
          cards.push(card);
        }
        if (cards.length >= maxItems) {
          break;
        }
      }
      if (total > 0 && seen.size >= total) {
        reachedEnd = true;
      }
      if (parsed.items.length < parsed.pageSize) {
        reachedEnd = true;
      }
      options.onProgress?.({
        phase: "fetch",
        fetchedPages,
        page: parsed.page,
        itemCount: cards.length,
        total
      });
      return parsed;
    };
    const firstPage = appendPage(await fetchPage(1));
    let expectedPages = total ? Math.ceil(total / firstPage.pageSize) : firstPage.items.length >= firstPage.pageSize ? maxPages : 1;
    expectedPages = Math.min(expectedPages, maxPages);
    let nextPage = 2;
    while (nextPage <= expectedPages && cards.length < maxItems && !reachedEnd) {
      const pageNumbers = [];
      for (let page = nextPage; page <= expectedPages && page < nextPage + concurrency && cards.length < maxItems; page += 1) {
        pageNumbers.push(page);
      }
      const parsedPages = await Promise.all(pageNumbers.map(fetchPage));
      for (const parsed of parsedPages) {
        appendPage(parsed);
        if (!parsed.items.length) {
          expectedPages = Math.min(expectedPages, parsed.page);
          reachedEnd = true;
          break;
        }
        if (cards.length >= maxItems) {
          break;
        }
      }
      nextPage += pageNumbers.length;
    }
    const truncated = total > 0 ? cards.length < total : !reachedEnd;
    return {
      cards,
      total,
      truncated,
      fetchedPages
    };
  }

  // src/recognizers/recognizer.js
  var MAX_REGEX_INDEX_QUERIES = 12;
  var BATCH_MATCH_CHUNK_SIZE = 40;
  function yieldToEventLoop() {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }
  function mergeResult(results, result, extra) {
    const existing = results.get(result.item.id);
    if (!existing) {
      results.set(result.item.id, {
        item: result.item,
        confidence: extra.confidence,
        searchConfidence: result.confidence,
        matchedBy: /* @__PURE__ */ new Set([result.matchedBy]),
        candidates: [
          {
            title: extra.title,
            source: extra.source,
            confidence: extra.sourceConfidence
          }
        ]
      });
      return;
    }
    existing.matchedBy.add(result.matchedBy);
    existing.candidates.push({
      title: extra.title,
      source: extra.source,
      confidence: extra.sourceConfidence
    });
    if (extra.confidence > existing.confidence) {
      existing.confidence = extra.confidence;
      existing.searchConfidence = result.confidence;
    }
  }
  function finalizeResults(results) {
    return [...results.values()].map((result) => ({
      ...result,
      matchedBy: [...result.matchedBy],
      candidates: result.candidates.sort((left, right) => right.confidence - left.confidence).slice(0, 4)
    })).sort((left, right) => right.confidence - left.confidence);
  }
  function statusForResults(results, context) {
    if (results.some((result) => result.matchedBy.includes("bilibili-id"))) {
      return "matched";
    }
    if (!results.length) {
      return "unmatched";
    }
    const best = results[0];
    const second = results[1];
    if (best.confidence >= 0.72 && (!second || best.confidence - second.confidence >= 0.04)) {
      return "matched";
    }
    if (best.confidence >= 0.48 || context.pageKind !== "generic") {
      return "ambiguous";
    }
    return "unmatched";
  }
  var AnimeRecognizer = class {
    constructor({ settingsStore, indexService }) {
      this.settingsStore = settingsStore;
      this.indexService = indexService;
    }
    async recognize(options = {}) {
      const settings = this.settingsStore.get();
      let context = createPageContext({
        maxExcerptChars: settings.ai.maxContextChars
      });
      const indexSearch = this.indexService.getSearch();
      const results = /* @__PURE__ */ new Map();
      const diagnostics = [];
      const mediaId = context.bilibiliIds.mediaId;
      if (mediaId) {
        const exactItem = indexSearch.findBySiteId("bilibili", mediaId);
        if (exactItem) {
          results.set(exactItem.id, {
            item: exactItem,
            confidence: 1,
            searchConfidence: 1,
            matchedBy: /* @__PURE__ */ new Set(["bilibili-id"]),
            candidates: [
              {
                title: exactItem.title,
                source: "bilibili:media-id",
                confidence: 1
              }
            ]
          });
        }
      }
      let bilibiliMetadata = null;
      if (options.includeBilibiliApi !== false) {
        try {
          bilibiliMetadata = await fetchBilibiliSeasonMetadata(
            context.bilibiliIds
          );
          if (bilibiliMetadata?.mediaId) {
            const exactItem = indexSearch.findBySiteId(
              "bilibili",
              bilibiliMetadata.mediaId
            );
            if (exactItem) {
              mergeResult(
                results,
                {
                  item: exactItem,
                  confidence: 1,
                  matchedBy: "bilibili-api-id"
                },
                {
                  title: exactItem.title,
                  source: "bilibili:pgc-api",
                  sourceConfidence: 1,
                  confidence: 1
                }
              );
            }
          }
        } catch (error) {
          diagnostics.push(`Bilibili API：${error.message}`);
        }
      }
      if (options.includeBilibiliApi !== false) {
        const mediaId2 = context.bilibiliIds.mediaId ?? bilibiliMetadata?.mediaId ?? null;
        if (mediaId2) {
          try {
            const apiComments = await fetchBilibiliShortComments(mediaId2, {
              limit: 12
            });
            const comments = [
              ...context.comments,
              ...apiComments.map((comment) => comment.text)
            ];
            const summary = [
              bilibiliMetadata?.summary,
              context.summary
            ].filter(Boolean).join("\n").slice(0, 2400);
            const summaryMentions = extractTitleMentions([summary]);
            const commentMentions = extractTitleMentions(comments);
            context = {
              ...context,
              summary,
              comments,
              summaryMentions,
              commentMentions,
              titleMentions: [
                .../* @__PURE__ */ new Set([...summaryMentions, ...commentMentions])
              ],
              bilibiliMetadata
            };
            diagnostics.push(`Bilibili 评论：已读取 ${apiComments.length} 条`);
          } catch (error) {
            diagnostics.push(`Bilibili 评论：${error.message}`);
          }
        }
      }
      const titleCandidates = extractTitleCandidates(context);
      const hasExactSiteMatch = results.size > 0;
      if (settings.matching.useRegexCandidates && !hasExactSiteMatch) {
        for (const candidate of titleCandidates.slice(0, MAX_REGEX_INDEX_QUERIES)) {
          for (const result of indexSearch.search(candidate.title, { limit: 3 })) {
            const confidence = result.confidence * 0.82 + candidate.confidence * 0.18;
            mergeResult(
              results,
              result,
              {
                title: candidate.title,
                source: candidate.source,
                sourceConfidence: candidate.confidence,
                confidence
              }
            );
          }
        }
      }
      if (bilibiliMetadata && !hasExactSiteMatch) {
        for (const title of bilibiliMetadata.titleVariants) {
          for (const result of indexSearch.search(title, { limit: 3 })) {
            mergeResult(results, result, {
              title,
              source: "bilibili:title",
              sourceConfidence: 0.98,
              confidence: result.confidence * 0.82 + 0.98 * 0.18
            });
          }
        }
      }
      let currentResults = finalizeResults(results);
      const indexState = this.indexService.getState();
      const indexReadyForAutoAi = !settings.index.enabled || indexState.status === "ready";
      const shouldUseAi = options.ai === "force" || settings.ai.enabled && settings.ai.autoFallback && indexReadyForAutoAi && (!currentResults.length || currentResults[0].confidence < settings.matching.autoAiThreshold);
      let aiResult = null;
      if (shouldUseAi) {
        try {
          aiResult = await inferAnimeWithDeepSeek(settings, context);
          const aiTitles = [
            aiResult.title,
            ...aiResult.alternateTitles
          ].filter(Boolean);
          for (const title of aiTitles) {
            for (const result of indexSearch.search(title, { limit: 4 })) {
              mergeResult(results, result, {
                title,
                source: "deepseek",
                sourceConfidence: aiResult.confidence,
                confidence: result.confidence * 0.72 + aiResult.confidence * 0.28
              });
            }
          }
          diagnostics.push(`AI：${aiResult.reason || "已返回标题建议"}`);
        } catch (error) {
          diagnostics.push(`AI 识别失败：${error.message}`);
        }
        currentResults = finalizeResults(results);
      }
      const status = statusForResults(currentResults, context);
      return {
        status,
        context,
        titleCandidates,
        bilibiliMetadata,
        aiResult,
        diagnostics,
        results: currentResults.slice(0, 10),
        best: currentResults[0] ?? null,
        indexState: this.indexService.getState()
      };
    }
    search(query, options = {}) {
      return this.indexService.getSearch().search(query, options);
    }
    async scanBilibiliCards(limit = 2e3, options = {}) {
      const diagnostics = [];
      const domCards = collectBilibiliCards(limit);
      const followUid = extractBilibiliFollowUid(location.href);
      let apiResult = null;
      const reportProgress2 = (progress) => {
        try {
          options.onProgress?.(progress);
        } catch {
        }
      };
      if (followUid && options.includeBilibiliApi !== false) {
        try {
          apiResult = await fetchBilibiliFollowList(followUid, {
            maxItems: limit,
            requestJsonImpl: options.requestJsonImpl,
            onProgress: (progress) => reportProgress2({
              ...progress,
              phase: "fetch"
            })
          });
          diagnostics.push(
            `Bilibili 追番：读取 ${apiResult.cards.length}/${apiResult.total} 部`
          );
          if (apiResult.truncated) {
            diagnostics.push(
              `追番数量超过单次上限，仅载入前 ${apiResult.cards.length} 部`
            );
          }
        } catch (error) {
          diagnostics.push(`Bilibili 追番接口：${error.message}，已改用页面扫描`);
        }
      } else if (!followUid) {
        diagnostics.push("未取得 Bilibili UID，已使用当前页面已加载的追番卡片");
      }
      const cards = /* @__PURE__ */ new Map();
      for (const card of apiResult?.cards ?? []) {
        cards.set(card.mediaId, card);
      }
      for (const card of domCards) {
        if (!cards.has(card.mediaId)) {
          cards.set(card.mediaId, card);
        }
      }
      const search2 = this.indexService.getSearch();
      const sourceCards = [...cards.values()].slice(0, limit);
      const processedCards = [];
      let matchedCount = 0;
      reportProgress2({
        phase: "matching",
        processed: 0,
        totalItems: sourceCards.length,
        matched: 0,
        cards: []
      });
      for (let index = 0; index < sourceCards.length; index += 1) {
        const card = sourceCards[index];
        const exactItem = search2.findBySiteId("bilibili", card.mediaId);
        let processedCard = null;
        if (exactItem) {
          const item = {
            ...exactItem,
            coverUrl: exactItem.coverUrl || card.coverUrl || null
          };
          processedCard = {
            ...card,
            item,
            confidence: 1,
            selectedResult: {
              item,
              confidence: 1,
              matchedBy: [
                card.source === "bilibili-follow-api" ? "bilibili-api-id" : "bilibili-id"
              ],
              bilibiliMetadata: {
                mediaId: card.mediaId,
                seasonId: card.seasonId,
                title: card.title,
                names: [card.title],
                coverUrl: card.coverUrl || null
              }
            }
          };
        } else {
          const titleMatch = search2.search(card.title, {
            limit: 1,
            fuzzy: false
          })[0];
          if (titleMatch?.confidence >= 0.7) {
            const item = {
              ...titleMatch.item,
              coverUrl: titleMatch.item.coverUrl || card.coverUrl || null
            };
            processedCard = {
              ...card,
              item,
              confidence: titleMatch.confidence,
              selectedResult: {
                ...titleMatch,
                item,
                bilibiliMetadata: {
                  mediaId: card.mediaId,
                  seasonId: card.seasonId,
                  title: card.title,
                  names: [card.title],
                  coverUrl: card.coverUrl || null
                }
              }
            };
          } else {
            processedCard = {
              ...card,
              item: null,
              confidence: 0,
              selectedResult: null
            };
          }
        }
        processedCards.push(processedCard);
        if (processedCard.selectedResult) {
          matchedCount += 1;
        }
        const processed = index + 1;
        if (processed % BATCH_MATCH_CHUNK_SIZE === 0 || processed === sourceCards.length) {
          reportProgress2({
            phase: "matching",
            processed,
            totalItems: sourceCards.length,
            matched: matchedCount,
            cards: processedCards.slice()
          });
          if (processed < sourceCards.length) {
            await yieldToEventLoop();
          }
        }
      }
      return {
        cards: processedCards,
        diagnostics,
        source: apiResult ? "bilibili-follow-api" : "bilibili-dom",
        total: apiResult?.total ?? domCards.length,
        truncated: Boolean(apiResult?.truncated)
      };
    }
  };

  // node_modules/lucide/dist/esm/createElement.js
  var createElement = (tag, attrs, children = []) => {
    const element2 = document.createElementNS("http://www.w3.org/2000/svg", tag);
    Object.keys(attrs).forEach((name) => {
      element2.setAttribute(name, String(attrs[name]));
    });
    if (children.length) {
      children.forEach((child) => {
        const childElement = createElement(...child);
        element2.appendChild(childElement);
      });
    }
    return element2;
  };
  var createElement$1 = ([tag, attrs, children]) => createElement(tag, attrs, children);

  // node_modules/lucide/dist/esm/defaultAttributes.js
  var defaultAttributes = {
    xmlns: "http://www.w3.org/2000/svg",
    width: 24,
    height: 24,
    viewBox: "0 0 24 24",
    fill: "none",
    stroke: "currentColor",
    "stroke-width": 2,
    "stroke-linecap": "round",
    "stroke-linejoin": "round"
  };

  // node_modules/lucide/dist/esm/icons/book-open.js
  var BookOpen = [
    "svg",
    defaultAttributes,
    [
      ["path", { d: "M12 7v14" }],
      [
        "path",
        {
          d: "M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z"
        }
      ]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/bot.js
  var Bot = [
    "svg",
    defaultAttributes,
    [
      ["path", { d: "M12 8V4H8" }],
      ["rect", { width: "16", height: "12", x: "4", y: "8", rx: "2" }],
      ["path", { d: "M2 14h2" }],
      ["path", { d: "M20 14h2" }],
      ["path", { d: "M15 13v2" }],
      ["path", { d: "M9 13v2" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/check.js
  var Check = ["svg", defaultAttributes, [["path", { d: "M20 6 9 17l-5-5" }]]];

  // node_modules/lucide/dist/esm/icons/chevron-down.js
  var ChevronDown = ["svg", defaultAttributes, [["path", { d: "m6 9 6 6 6-6" }]]];

  // node_modules/lucide/dist/esm/icons/chevron-left.js
  var ChevronLeft = ["svg", defaultAttributes, [["path", { d: "m15 18-6-6 6-6" }]]];

  // node_modules/lucide/dist/esm/icons/chevron-right.js
  var ChevronRight = ["svg", defaultAttributes, [["path", { d: "m9 18 6-6-6-6" }]]];

  // node_modules/lucide/dist/esm/icons/circle-alert.js
  var CircleAlert = [
    "svg",
    defaultAttributes,
    [
      ["circle", { cx: "12", cy: "12", r: "10" }],
      ["line", { x1: "12", x2: "12", y1: "8", y2: "12" }],
      ["line", { x1: "12", x2: "12.01", y1: "16", y2: "16" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/circle-check.js
  var CircleCheck = [
    "svg",
    defaultAttributes,
    [
      ["circle", { cx: "12", cy: "12", r: "10" }],
      ["path", { d: "m9 12 2 2 4-4" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/circle-help.js
  var CircleHelp = [
    "svg",
    defaultAttributes,
    [
      ["circle", { cx: "12", cy: "12", r: "10" }],
      ["path", { d: "M9.09 9a3 3 0 0 1 5.83 1c0 2-3 3-3 3" }],
      ["path", { d: "M12 17h.01" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/cloud-download.js
  var CloudDownload = [
    "svg",
    defaultAttributes,
    [
      ["path", { d: "M12 13v8l-4-4" }],
      ["path", { d: "m12 21 4-4" }],
      ["path", { d: "M4.393 15.269A7 7 0 1 1 15.71 8h1.79a4.5 4.5 0 0 1 2.436 8.284" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/copy.js
  var Copy = [
    "svg",
    defaultAttributes,
    [
      ["rect", { width: "14", height: "14", x: "8", y: "8", rx: "2", ry: "2" }],
      ["path", { d: "M4 16c-1.1 0-2-.9-2-2V4c0-1.1.9-2 2-2h10c1.1 0 2 .9 2 2" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/database.js
  var Database = [
    "svg",
    defaultAttributes,
    [
      ["ellipse", { cx: "12", cy: "5", rx: "9", ry: "3" }],
      ["path", { d: "M3 5V19A9 3 0 0 0 21 19V5" }],
      ["path", { d: "M3 12A9 3 0 0 0 21 12" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/external-link.js
  var ExternalLink = [
    "svg",
    defaultAttributes,
    [
      ["path", { d: "M15 3h6v6" }],
      ["path", { d: "M10 14 21 3" }],
      ["path", { d: "M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/fast-forward.js
  var FastForward = [
    "svg",
    defaultAttributes,
    [
      ["polygon", { points: "13 19 22 12 13 5 13 19" }],
      ["polygon", { points: "2 19 11 12 2 5 2 19" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/git-branch.js
  var GitBranch = [
    "svg",
    defaultAttributes,
    [
      ["line", { x1: "6", x2: "6", y1: "3", y2: "15" }],
      ["circle", { cx: "18", cy: "6", r: "3" }],
      ["circle", { cx: "6", cy: "18", r: "3" }],
      ["path", { d: "M18 9a9 9 0 0 1-9 9" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/git-fork.js
  var GitFork = [
    "svg",
    defaultAttributes,
    [
      ["circle", { cx: "12", cy: "18", r: "3" }],
      ["circle", { cx: "6", cy: "6", r: "3" }],
      ["circle", { cx: "18", cy: "6", r: "3" }],
      ["path", { d: "M18 9v2c0 .6-.4 1-1 1H7c-.6 0-1-.4-1-1V9" }],
      ["path", { d: "M12 12v3" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/github.js
  var Github = [
    "svg",
    defaultAttributes,
    [
      [
        "path",
        {
          d: "M15 22v-4a4.8 4.8 0 0 0-1-3.5c3 0 6-2 6-5.5.08-1.25-.27-2.48-1-3.5.28-1.15.28-2.35 0-3.5 0 0-1 0-3 1.5-2.64-.5-5.36-.5-8 0C6 2 5 2 5 2c-.3 1.15-.3 2.35 0 3.5A5.403 5.403 0 0 0 4 9c0 3.5 3 5.5 6 5.5-.39.49-.68 1.05-.85 1.65-.17.6-.22 1.23-.15 1.85v4"
        }
      ],
      ["path", { d: "M9 18c-4.51 2-5-2-7-2" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/grip-horizontal.js
  var GripHorizontal = [
    "svg",
    defaultAttributes,
    [
      ["circle", { cx: "12", cy: "9", r: "1" }],
      ["circle", { cx: "19", cy: "9", r: "1" }],
      ["circle", { cx: "5", cy: "9", r: "1" }],
      ["circle", { cx: "12", cy: "15", r: "1" }],
      ["circle", { cx: "19", cy: "15", r: "1" }],
      ["circle", { cx: "5", cy: "15", r: "1" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/info.js
  var Info = [
    "svg",
    defaultAttributes,
    [
      ["circle", { cx: "12", cy: "12", r: "10" }],
      ["path", { d: "M12 16v-4" }],
      ["path", { d: "M12 8h.01" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/key-round.js
  var KeyRound = [
    "svg",
    defaultAttributes,
    [
      [
        "path",
        {
          d: "M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"
        }
      ],
      ["circle", { cx: "16.5", cy: "7.5", r: ".5", fill: "currentColor" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/list.js
  var List = [
    "svg",
    defaultAttributes,
    [
      ["path", { d: "M3 12h.01" }],
      ["path", { d: "M3 18h.01" }],
      ["path", { d: "M3 6h.01" }],
      ["path", { d: "M8 12h13" }],
      ["path", { d: "M8 18h13" }],
      ["path", { d: "M8 6h13" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/loader-circle.js
  var LoaderCircle = [
    "svg",
    defaultAttributes,
    [["path", { d: "M21 12a9 9 0 1 1-6.219-8.56" }]]
  ];

  // node_modules/lucide/dist/esm/icons/message-square-text.js
  var MessageSquareText = [
    "svg",
    defaultAttributes,
    [
      ["path", { d: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" }],
      ["path", { d: "M13 8H7" }],
      ["path", { d: "M17 12H7" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/minus.js
  var Minus = ["svg", defaultAttributes, [["path", { d: "M5 12h14" }]]];

  // node_modules/lucide/dist/esm/icons/panel-right-close.js
  var PanelRightClose = [
    "svg",
    defaultAttributes,
    [
      ["rect", { width: "18", height: "18", x: "3", y: "3", rx: "2" }],
      ["path", { d: "M15 3v18" }],
      ["path", { d: "m8 9 3 3-3 3" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/refresh-cw.js
  var RefreshCw = [
    "svg",
    defaultAttributes,
    [
      ["path", { d: "M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" }],
      ["path", { d: "M21 3v5h-5" }],
      ["path", { d: "M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" }],
      ["path", { d: "M8 16H3v5" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/rotate-ccw.js
  var RotateCcw = [
    "svg",
    defaultAttributes,
    [
      ["path", { d: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8" }],
      ["path", { d: "M3 3v5h5" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/save.js
  var Save = [
    "svg",
    defaultAttributes,
    [
      [
        "path",
        {
          d: "M15.2 3a2 2 0 0 1 1.4.6l3.8 3.8a2 2 0 0 1 .6 1.4V19a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2z"
        }
      ],
      ["path", { d: "M17 21v-7a1 1 0 0 0-1-1H8a1 1 0 0 0-1 1v7" }],
      ["path", { d: "M7 3v4a1 1 0 0 0 1 1h7" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/scan-search.js
  var ScanSearch = [
    "svg",
    defaultAttributes,
    [
      ["path", { d: "M3 7V5a2 2 0 0 1 2-2h2" }],
      ["path", { d: "M17 3h2a2 2 0 0 1 2 2v2" }],
      ["path", { d: "M21 17v2a2 2 0 0 1-2 2h-2" }],
      ["path", { d: "M7 21H5a2 2 0 0 1-2-2v-2" }],
      ["circle", { cx: "12", cy: "12", r: "3" }],
      ["path", { d: "m16 16-1.9-1.9" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/search.js
  var Search = [
    "svg",
    defaultAttributes,
    [
      ["circle", { cx: "11", cy: "11", r: "8" }],
      ["path", { d: "m21 21-4.3-4.3" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/settings-2.js
  var Settings2 = [
    "svg",
    defaultAttributes,
    [
      ["path", { d: "M20 7h-9" }],
      ["path", { d: "M14 17H5" }],
      ["circle", { cx: "17", cy: "17", r: "3" }],
      ["circle", { cx: "7", cy: "7", r: "3" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/shield-check.js
  var ShieldCheck = [
    "svg",
    defaultAttributes,
    [
      [
        "path",
        {
          d: "M20 13c0 5-3.5 7.5-7.66 8.95a1 1 0 0 1-.67-.01C7.5 20.5 4 18 4 13V6a1 1 0 0 1 1-1c2 0 4.5-1.2 6.24-2.72a1.17 1.17 0 0 1 1.52 0C14.51 3.81 17 5 19 5a1 1 0 0 1 1 1z"
        }
      ],
      ["path", { d: "m9 12 2 2 4-4" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/sliders-horizontal.js
  var SlidersHorizontal = [
    "svg",
    defaultAttributes,
    [
      ["line", { x1: "21", x2: "14", y1: "4", y2: "4" }],
      ["line", { x1: "10", x2: "3", y1: "4", y2: "4" }],
      ["line", { x1: "21", x2: "12", y1: "12", y2: "12" }],
      ["line", { x1: "8", x2: "3", y1: "12", y2: "12" }],
      ["line", { x1: "21", x2: "16", y1: "20", y2: "20" }],
      ["line", { x1: "12", x2: "3", y1: "20", y2: "20" }],
      ["line", { x1: "14", x2: "14", y1: "2", y2: "6" }],
      ["line", { x1: "8", x2: "8", y1: "10", y2: "14" }],
      ["line", { x1: "16", x2: "16", y1: "18", y2: "22" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/sparkles.js
  var Sparkles = [
    "svg",
    defaultAttributes,
    [
      [
        "path",
        {
          d: "M9.937 15.5A2 2 0 0 0 8.5 14.063l-6.135-1.582a.5.5 0 0 1 0-.962L8.5 9.936A2 2 0 0 0 9.937 8.5l1.582-6.135a.5.5 0 0 1 .963 0L14.063 8.5A2 2 0 0 0 15.5 9.937l6.135 1.581a.5.5 0 0 1 0 .964L15.5 14.063a2 2 0 0 0-1.437 1.437l-1.582 6.135a.5.5 0 0 1-.963 0z"
        }
      ],
      ["path", { d: "M20 3v4" }],
      ["path", { d: "M22 5h-4" }],
      ["path", { d: "M4 17v2" }],
      ["path", { d: "M5 18H3" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/star.js
  var Star = [
    "svg",
    defaultAttributes,
    [
      [
        "path",
        {
          d: "M11.525 2.295a.53.53 0 0 1 .95 0l2.31 4.679a2.123 2.123 0 0 0 1.595 1.16l5.166.756a.53.53 0 0 1 .294.904l-3.736 3.638a2.123 2.123 0 0 0-.611 1.878l.882 5.14a.53.53 0 0 1-.771.56l-4.618-2.428a2.122 2.122 0 0 0-1.973 0L6.396 21.01a.53.53 0 0 1-.77-.56l.881-5.139a2.122 2.122 0 0 0-.611-1.879L2.16 9.795a.53.53 0 0 1 .294-.906l5.165-.755a2.122 2.122 0 0 0 1.597-1.16z"
        }
      ]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/trash-2.js
  var Trash2 = [
    "svg",
    defaultAttributes,
    [
      ["path", { d: "M3 6h18" }],
      ["path", { d: "M19 6v14c0 1-1 2-2 2H7c-1 0-2-1-2-2V6" }],
      ["path", { d: "M8 6V4c0-1 1-2 2-2h4c1 0 2 1 2 2v2" }],
      ["line", { x1: "10", x2: "10", y1: "11", y2: "17" }],
      ["line", { x1: "14", x2: "14", y1: "11", y2: "17" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/tv.js
  var Tv = [
    "svg",
    defaultAttributes,
    [
      ["rect", { width: "20", height: "15", x: "2", y: "7", rx: "2", ry: "2" }],
      ["polyline", { points: "17 2 12 7 7 2" }]
    ]
  ];

  // node_modules/lucide/dist/esm/icons/x.js
  var X = [
    "svg",
    defaultAttributes,
    [
      ["path", { d: "M18 6 6 18" }],
      ["path", { d: "m6 6 12 12" }]
    ]
  ];

  // src/ui/panel.css
  var panel_default = ':host {\n  all: initial;\n  --scout-bg: #f7f7f4;\n  --scout-panel: #ffffff;\n  --scout-ink: #161917;\n  --scout-muted: #66706a;\n  --scout-line: #dfe3df;\n  --scout-accent: #2563eb;\n  --scout-accent-soft: #e8efff;\n  --scout-good: #16845b;\n  --scout-warn: #b66a16;\n  --scout-bad: #c13c3c;\n  --scout-shadow: 0 18px 48px rgb(18 25 21 / 18%);\n  color: var(--scout-ink);\n  font-family:\n    Inter, "SF Pro Text", "PingFang SC", "Microsoft YaHei", system-ui,\n    sans-serif;\n  font-size: 14px;\n  line-height: 1.5;\n}\n\n.scout-launcher[data-page-kind="bilibili-follow"],\n.scout-panel[data-page-kind="bilibili-follow"] {\n  --scout-accent: #e45886;\n  --scout-accent-soft: #fff0f5;\n  --scout-good: #be3e6a;\n}\n\n* {\n  box-sizing: border-box;\n}\n\nbutton,\ninput,\nselect,\ntextarea {\n  font: inherit;\n}\n\nbutton {\n  color: inherit;\n  -webkit-tap-highlight-color: transparent;\n}\n\n.scout-root {\n  position: fixed;\n  right: 20px;\n  bottom: 20px;\n  z-index: 2147483646;\n}\n\n.scout-launcher {\n  position: fixed;\n  right: 20px;\n  bottom: 20px;\n  display: grid;\n  width: 44px;\n  height: 44px;\n  padding: 0;\n  border: 1px solid rgb(255 255 255 / 22%);\n  border-radius: 9px;\n  background: #17201b;\n  color: #fff;\n  box-shadow: 0 8px 26px rgb(10 15 12 / 28%);\n  cursor: grab;\n  place-items: center;\n  touch-action: none;\n  user-select: none;\n  transition:\n    transform 140ms ease,\n    background 140ms ease,\n    width 140ms ease,\n    height 140ms ease,\n    border-radius 140ms ease;\n}\n\n.scout-launcher:hover {\n  background: #25312a;\n  transform: translateY(-1px);\n}\n\n.scout-launcher[data-page-kind="bilibili-follow"] {\n  border-color: rgb(255 255 255 / 42%);\n  background: #9f2f58;\n  box-shadow: 0 9px 28px rgb(133 31 70 / 34%);\n}\n\n.scout-launcher[data-page-kind="bilibili-follow"]:hover {\n  background: #b43a67;\n}\n\n.scout-launcher:active {\n  transform: translateY(1px) scale(0.98);\n}\n\n.scout-launcher.is-dragging {\n  cursor: grabbing;\n  transform: none;\n  transition: none;\n}\n\n.scout-launcher-label {\n  display: none;\n  font-size: 10px;\n  font-weight: 700;\n  letter-spacing: 0;\n  line-height: 1;\n  writing-mode: vertical-rl;\n}\n\n.scout-launcher.is-side-docked {\n  display: flex;\n  width: 24px;\n  height: 64px;\n  flex-direction: column;\n  gap: 4px;\n  padding: 5px 2px;\n}\n\n.scout-launcher[data-site-mode="passive"] {\n  width: 21px;\n  height: 56px;\n  border-color: rgb(255 255 255 / 16%);\n  border-radius: 7px 0 0 7px;\n  opacity: 0.62;\n  transform: translateX(3px);\n}\n\n.scout-launcher[data-site-mode="passive"]:hover,\n.scout-launcher[data-site-mode="passive"]:focus-visible {\n  opacity: 1;\n  transform: translateX(0);\n}\n\n.scout-launcher.is-side-docked .lucide {\n  width: 14px;\n  height: 14px;\n  flex: 0 0 auto;\n}\n\n.scout-launcher.is-side-docked .scout-launcher-label {\n  display: block;\n  font-size: 9px;\n}\n\n.scout-launcher.is-docked-left {\n  border-radius: 0 8px 8px 0;\n}\n\n.scout-launcher.is-docked-right {\n  border-radius: 8px 0 0 8px;\n}\n\n.scout-launcher.is-side-docked .scout-launcher-dot {\n  top: 3px;\n  right: 2px;\n  width: 8px;\n  height: 8px;\n}\n\n.scout-root button:focus-visible,\n.scout-root input:focus-visible,\n.scout-root select:focus-visible,\n.scout-root textarea:focus-visible {\n  outline: 2px solid var(--scout-accent);\n  outline-offset: 2px;\n}\n\n.scout-launcher .lucide {\n  width: 21px;\n  height: 21px;\n}\n\n.scout-launcher-dot {\n  position: absolute;\n  top: -3px;\n  right: -3px;\n  width: 10px;\n  height: 10px;\n  border: 2px solid #fff;\n  border-radius: 999px;\n  background: var(--scout-muted);\n}\n\n.scout-launcher-dot[data-tone="good"] {\n  background: var(--scout-good);\n}\n\n.scout-launcher-dot[data-tone="warn"] {\n  background: var(--scout-warn);\n}\n\n.scout-launcher-dot[data-tone="bad"] {\n  background: var(--scout-bad);\n}\n\n.scout-panel {\n  position: fixed;\n  right: 20px;\n  bottom: 64px;\n  display: flex;\n  overflow: hidden;\n  width: min(420px, calc(100vw - 24px));\n  height: min(680px, calc(100vh - 96px));\n  min-width: 340px;\n  min-height: 420px;\n  max-width: calc(100vw - 24px);\n  max-height: calc(100vh - 24px);\n  flex-direction: column;\n  border: 1px solid var(--scout-line);\n  border-radius: 12px;\n  background: var(--scout-panel);\n  box-shadow: var(--scout-shadow);\n  container-name: scout-panel;\n  container-type: inline-size;\n}\n\n.scout-panel-header {\n  cursor: grab;\n  touch-action: none;\n}\n\n.scout-panel.is-dragging,\n.scout-panel.is-dragging .scout-panel-header {\n  cursor: grabbing;\n  user-select: none;\n}\n\n.scout-panel.is-dragging .scout-panel-header {\n  background: var(--scout-bg);\n}\n\n.scout-panel.is-resizing,\n.scout-panel.is-resizing * {\n  cursor: nwse-resize !important;\n  user-select: none;\n}\n\n.scout-resize-handle {\n  position: absolute;\n  right: 2px;\n  bottom: 2px;\n  z-index: 5;\n  width: 25px;\n  height: 25px;\n  padding: 0;\n  border: 0;\n  background: transparent;\n  cursor: nwse-resize;\n  touch-action: none;\n}\n\n.scout-resize-handle::before,\n.scout-resize-handle::after {\n  position: absolute;\n  right: 5px;\n  bottom: 5px;\n  width: 10px;\n  height: 10px;\n  border-right: 2px solid #9aa39d;\n  border-bottom: 2px solid #9aa39d;\n  content: "";\n}\n\n.scout-resize-handle::after {\n  right: 9px;\n  bottom: 9px;\n  width: 5px;\n  height: 5px;\n  opacity: 0.55;\n}\n\n.scout-drag-indicator {\n  display: inline-grid;\n  width: 24px;\n  height: 30px;\n  flex: 0 0 auto;\n  color: #98a09b;\n  place-items: center;\n}\n\n.scout-drag-indicator .lucide {\n  width: 16px;\n  height: 16px;\n}\n\n.scout-dock-button:hover {\n  color: var(--scout-accent);\n}\n\n.scout-settings-backdrop {\n  position: fixed;\n  z-index: 2147483645;\n  inset: 0;\n  background: rgb(12 18 14 / 24%);\n}\n\n.scout-cover-viewer {\n  position: fixed;\n  z-index: 2147483647;\n  display: grid;\n  padding: 28px;\n  background: rgb(7 11 9 / 88%);\n  cursor: zoom-out;\n  inset: 0;\n  place-items: center;\n}\n\n.scout-cover-viewer-image {\n  display: block;\n  width: auto;\n  max-width: min(92vw, 900px);\n  height: auto;\n  max-height: min(84vh, 1100px);\n  border: 1px solid rgb(255 255 255 / 24%);\n  border-radius: 10px;\n  object-fit: contain;\n  box-shadow: 0 30px 90px rgb(0 0 0 / 50%);\n  cursor: default;\n}\n\n.scout-cover-viewer-title {\n  position: absolute;\n  right: 28px;\n  bottom: 18px;\n  left: 28px;\n  margin: 0;\n  color: rgb(255 255 255 / 72%);\n  font-size: 12px;\n  text-align: center;\n}\n\n.scout-cover-viewer-close {\n  position: absolute;\n  top: 18px;\n  right: 18px;\n  border-color: rgb(255 255 255 / 28%);\n  background: rgb(15 22 18 / 76%);\n  color: #fff;\n  cursor: pointer;\n}\n\n.scout-settings-window {\n  position: fixed;\n  top: 50%;\n  left: 50%;\n  z-index: 2147483647;\n  display: flex;\n  overflow: hidden;\n  width: min(430px, calc(100vw - 24px));\n  max-height: min(780px, calc(100vh - 48px));\n  flex-direction: column;\n  border: 1px solid var(--scout-line);\n  border-radius: 12px;\n  background: var(--scout-panel);\n  box-shadow: var(--scout-shadow);\n  transform: translate(-50%, -50%);\n}\n\n.scout-panel[hidden],\n.scout-settings-window[hidden],\n.scout-settings-backdrop[hidden],\n.scout-view[hidden],\n[hidden] {\n  display: none !important;\n}\n\n.scout-header {\n  display: flex;\n  min-height: 54px;\n  align-items: center;\n  gap: 10px;\n  padding: 10px 12px;\n  border-bottom: 1px solid var(--scout-line);\n}\n\n.scout-brand-mark {\n  display: grid;\n  width: 30px;\n  height: 30px;\n  flex: 0 0 auto;\n  border-radius: 7px;\n  background: #17201b;\n  color: #fff;\n  place-items: center;\n}\n\n.scout-panel[data-page-kind="bilibili-follow"] .scout-brand-mark {\n  background: #9f2f58;\n}\n\n.scout-panel[data-page-kind="bilibili-follow"] .scout-section-title .lucide {\n  color: #c74574;\n}\n\n.scout-brand-mark .lucide {\n  width: 17px;\n  height: 17px;\n}\n\n.scout-brand {\n  min-width: 0;\n  flex: 1;\n}\n\n.scout-brand-title {\n  overflow: hidden;\n  margin: 0;\n  font-size: 14px;\n  font-weight: 700;\n  letter-spacing: 0;\n  line-height: 1.25;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.scout-brand-state {\n  overflow: hidden;\n  margin: 2px 0 0;\n  color: var(--scout-muted);\n  font-size: 11px;\n  line-height: 1.3;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.scout-icon-button {\n  display: inline-grid;\n  width: 30px;\n  height: 30px;\n  padding: 0;\n  flex: 0 0 auto;\n  border: 1px solid transparent;\n  border-radius: 7px;\n  background: transparent;\n  cursor: pointer;\n  place-items: center;\n}\n\n.scout-icon-button:hover {\n  border-color: var(--scout-line);\n  background: var(--scout-bg);\n}\n\n.scout-icon-button .lucide {\n  width: 16px;\n  height: 16px;\n}\n\n.scout-body {\n  overflow: auto;\n  min-height: 0;\n  flex: 1;\n  overscroll-behavior: contain;\n}\n\n.scout-view {\n  padding: 14px;\n}\n\n.scout-result-head {\n  padding: 4px 2px 13px;\n  border-bottom: 1px solid var(--scout-line);\n}\n\n.scout-result-head.has-cover {\n  display: grid;\n  grid-template-columns: clamp(96px, 29%, 148px) minmax(0, 1fr);\n  gap: 14px;\n  align-items: start;\n}\n\n.scout-result-copy {\n  min-width: 0;\n}\n\n.scout-cover {\n  display: block;\n  overflow: hidden;\n  width: 100%;\n  padding: 0;\n  aspect-ratio: 3 / 4;\n  border: 1px solid var(--scout-line);\n  border-radius: 8px;\n  background: var(--scout-bg);\n  cursor: zoom-in;\n  box-shadow: 0 8px 20px rgb(19 28 23 / 12%);\n  transition:\n    transform 140ms ease,\n    box-shadow 140ms ease;\n}\n\n.scout-cover:hover:not(:disabled) {\n  transform: translateY(-1px);\n  box-shadow: 0 12px 26px rgb(19 28 23 / 18%);\n}\n\n.scout-cover-image {\n  display: block;\n  width: 100%;\n  height: 100%;\n  object-fit: cover;\n}\n\n.scout-eyebrow {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  margin-bottom: 7px;\n  color: var(--scout-muted);\n  font-size: 11px;\n  font-weight: 700;\n  letter-spacing: 0.02em;\n}\n\n.scout-confidence {\n  display: inline-flex;\n  align-items: center;\n  min-height: 19px;\n  padding: 1px 6px;\n  border-radius: 4px;\n  background: var(--scout-accent-soft);\n  color: #1d4ed8;\n  font-size: 10px;\n  font-weight: 700;\n  letter-spacing: 0;\n}\n\n.scout-confidence[data-tone="good"] {\n  background: #e5f5ed;\n  color: #116b49;\n}\n\n.scout-confidence[data-tone="warn"] {\n  background: #fff1df;\n  color: #8a4c0a;\n}\n\n.scout-title {\n  margin: 0;\n  font-size: 23px;\n  font-weight: 760;\n  letter-spacing: 0;\n  line-height: 1.2;\n  overflow-wrap: anywhere;\n}\n\n.scout-subtitle {\n  margin: 7px 0 0;\n  color: var(--scout-muted);\n  font-size: 12px;\n  overflow-wrap: anywhere;\n}\n\n.scout-actions {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 7px;\n  margin-top: 12px;\n}\n\n.scout-button {\n  display: inline-flex;\n  min-height: 32px;\n  align-items: center;\n  justify-content: center;\n  gap: 6px;\n  padding: 5px 10px;\n  border: 1px solid var(--scout-line);\n  border-radius: 6px;\n  background: var(--scout-panel);\n  color: var(--scout-ink);\n  font-size: 12px;\n  font-weight: 650;\n  text-decoration: none;\n  cursor: pointer;\n  transition:\n    transform 110ms ease,\n    border-color 110ms ease,\n    background 110ms ease,\n    box-shadow 110ms ease;\n}\n\n.scout-button:hover {\n  background: var(--scout-bg);\n}\n\n.scout-button:active:not(:disabled) {\n  transform: translateY(1px) scale(0.98);\n}\n\n.scout-button.is-confirmed {\n  animation: scout-confirm 420ms ease;\n}\n\n.scout-button[data-variant="primary"] {\n  border-color: var(--scout-accent);\n  background: var(--scout-accent);\n  color: #fff;\n}\n\n.scout-button[data-variant="primary"]:hover {\n  background: #1d4fd0;\n}\n\n.scout-button[data-variant="danger"] {\n  border-color: var(--scout-bad);\n  background: var(--scout-bad);\n  color: #fff;\n}\n\n.scout-button[data-variant="danger"]:hover:not(:disabled) {\n  border-color: #a62f2f;\n  background: #a62f2f;\n}\n\n.scout-button:disabled {\n  cursor: not-allowed;\n  opacity: 0.48;\n}\n\n.scout-button .lucide {\n  width: 14px;\n  height: 14px;\n}\n\n.scout-spin {\n  animation: scout-spin 900ms linear infinite;\n}\n\n.scout-button.is-loading .lucide {\n  animation: scout-spin 900ms linear infinite;\n}\n\n@keyframes scout-confirm {\n  0% {\n    box-shadow: 0 0 0 0 rgb(37 99 235 / 32%);\n  }\n\n  100% {\n    box-shadow: 0 0 0 8px rgb(37 99 235 / 0%);\n  }\n}\n\n@keyframes scout-spin {\n  to {\n    transform: rotate(360deg);\n  }\n}\n\n.scout-search {\n  display: flex;\n  align-items: center;\n  gap: 8px;\n  margin-top: 12px;\n}\n\n.scout-search-field {\n  position: relative;\n  flex: 1;\n  min-width: 0;\n}\n\n.scout-search-field > .lucide {\n  position: absolute;\n  top: 50%;\n  left: 10px;\n  width: 15px;\n  height: 15px;\n  color: var(--scout-muted);\n  pointer-events: none;\n  transform: translateY(-50%);\n}\n\n.scout-search .scout-button {\n  flex-shrink: 0;\n  min-height: 34px;\n}\n\n.scout-search input,\n.scout-field input,\n.scout-field select,\n.scout-review {\n  width: 100%;\n  min-height: 34px;\n  border: 1px solid var(--scout-line);\n  border-radius: 6px;\n  background: #fff;\n  color: var(--scout-ink);\n}\n\n.scout-search input {\n  padding: 6px 9px 6px 32px;\n}\n\n.scout-field input,\n.scout-field select {\n  padding: 6px 9px;\n}\n\n.scout-field input::placeholder {\n  color: #929a95;\n}\n\n.scout-review {\n  min-height: 82px;\n  margin-top: 10px;\n  padding: 8px 9px;\n  line-height: 1.5;\n  resize: vertical;\n}\n\n.scout-review:disabled {\n  cursor: not-allowed;\n  opacity: 0.6;\n}\n\n.scout-evidence {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 5px;\n  margin-top: 9px;\n}\n\n.scout-evidence-item {\n  display: inline-flex;\n  min-height: 22px;\n  align-items: center;\n  gap: 4px;\n  padding: 2px 6px;\n  border: 1px solid var(--scout-line);\n  border-radius: 4px;\n  background: var(--scout-bg);\n  color: #4e5752;\n  font-size: 10px;\n  font-weight: 650;\n}\n\n.scout-evidence-item .lucide {\n  width: 12px;\n  height: 12px;\n  color: var(--scout-muted);\n}\n\n.scout-section {\n  padding: 14px 0;\n  border-top: 1px solid var(--scout-line);\n}\n\n.scout-section:first-child {\n  padding-top: 0;\n  border-top: 0;\n}\n\n.scout-section-title {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  margin: 0 0 10px;\n  font-size: 12px;\n  font-weight: 750;\n  letter-spacing: 0;\n}\n\n.scout-section-title .lucide {\n  width: 15px;\n  height: 15px;\n  color: var(--scout-muted);\n}\n\n.scout-list {\n  display: grid;\n  gap: 0;\n  margin: 7px 0 0;\n}\n\n.scout-list-row {\n  display: grid;\n  width: 100%;\n  min-height: 48px;\n  grid-template-columns: minmax(0, 1fr) auto;\n  gap: 10px;\n  align-items: center;\n  padding: 8px 7px;\n  border: 0;\n  border-top: 1px solid var(--scout-line);\n  border-radius: 0;\n  background: transparent;\n  color: var(--scout-ink);\n  font: inherit;\n  text-align: left;\n  transition:\n    transform 100ms ease,\n    background 120ms ease,\n    box-shadow 120ms ease;\n}\n\n.scout-list-row:first-child {\n  border-top: 0;\n}\n\nbutton.scout-list-row {\n  cursor: pointer;\n}\n\nbutton.scout-list-row:hover {\n  border-radius: 6px;\n  background: #f3f6f4;\n  box-shadow: inset 0 0 0 1px var(--scout-line);\n}\n\nbutton.scout-list-row:active {\n  transform: scale(0.988);\n  background: var(--scout-accent-soft);\n}\n\n.scout-list-row.is-selected {\n  border-radius: 6px;\n  background: var(--scout-accent-soft);\n  box-shadow: inset 0 0 0 1px #b9caf6;\n}\n\n.scout-list-copy {\n  min-width: 0;\n}\n\n.scout-list-title {\n  overflow: hidden;\n  font-size: 12px;\n  font-weight: 650;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.scout-list-meta {\n  overflow: hidden;\n  margin-top: 2px;\n  color: var(--scout-muted);\n  font-size: 10px;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.scout-score {\n  color: var(--scout-muted);\n  font-size: 10px;\n  font-variant-numeric: tabular-nums;\n}\n\n.scout-row-tail {\n  display: inline-flex;\n  min-width: 48px;\n  align-items: center;\n  justify-content: flex-end;\n  gap: 4px;\n}\n\n.scout-row-check {\n  display: inline-grid;\n  width: 17px;\n  height: 17px;\n  border-radius: 999px;\n  background: var(--scout-accent);\n  color: #fff;\n  opacity: 0;\n  place-items: center;\n  transform: scale(0.7);\n  transition:\n    opacity 120ms ease,\n    transform 120ms ease;\n}\n\n.scout-row-check .lucide {\n  width: 11px;\n  height: 11px;\n  stroke-width: 3;\n}\n\n.scout-list-row.is-selected .scout-row-check {\n  opacity: 1;\n  transform: scale(1);\n}\n\n.scout-batch-heading {\n  display: flex;\n  min-width: 0;\n  align-items: baseline;\n  justify-content: space-between;\n  gap: 10px;\n}\n\n.scout-batch-heading .scout-section-title {\n  min-width: 0;\n  margin-bottom: 0;\n}\n\n.scout-batch-heading .scout-section-title span {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.scout-batch-summary {\n  flex: 0 0 auto;\n  color: var(--scout-muted);\n  font-size: 10px;\n  font-variant-numeric: tabular-nums;\n}\n\n.scout-batch-progress {\n  margin-top: 9px;\n  padding: 8px 9px;\n  border: 1px solid var(--scout-line);\n  border-radius: 6px;\n  background: #fafbfa;\n}\n\n.scout-batch-progress-copy {\n  display: flex;\n  min-width: 0;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  color: var(--scout-muted);\n  font-size: 10px;\n}\n\n.scout-batch-progress-label {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.scout-batch-progress-value {\n  flex: 0 0 auto;\n  color: var(--scout-ink);\n  font-variant-numeric: tabular-nums;\n}\n\n.scout-batch-progress-bar {\n  position: relative;\n  overflow: hidden;\n  height: 4px;\n  margin-top: 7px;\n  border-radius: 999px;\n  background: #e7ebe8;\n}\n\n.scout-batch-progress-fill {\n  display: block;\n  height: 100%;\n  border-radius: inherit;\n  background: var(--scout-accent);\n  transition: width 160ms ease;\n}\n\n.scout-batch-progress-bar[data-mode="indeterminate"]\n  .scout-batch-progress-fill {\n  width: 38%;\n  animation: scout-progress-indeterminate 1.15s ease-in-out infinite;\n}\n\n.scout-batch-list {\n  margin-top: 8px;\n}\n\n.scout-batch-skeleton {\n  display: grid;\n}\n\n.scout-batch-skeleton-row {\n  display: grid;\n  min-height: 48px;\n  grid-template-columns: 18px minmax(0, 1fr) 42px;\n  gap: 9px;\n  align-items: center;\n  padding: 8px 7px;\n  border-top: 1px solid var(--scout-line);\n}\n\n.scout-batch-skeleton-row:first-child {\n  border-top: 0;\n}\n\n.scout-batch-skeleton-check,\n.scout-batch-skeleton-title,\n.scout-batch-skeleton-meta,\n.scout-batch-skeleton-tail {\n  display: block;\n  border-radius: 4px;\n  background: #e7ebe8;\n  animation: scout-skeleton-pulse 1.1s ease-in-out infinite alternate;\n}\n\n.scout-batch-skeleton-check {\n  width: 15px;\n  height: 15px;\n  border-radius: 4px;\n}\n\n.scout-batch-skeleton-copy {\n  display: grid;\n  gap: 5px;\n}\n\n.scout-batch-skeleton-title {\n  width: min(76%, 180px);\n  height: 9px;\n}\n\n.scout-batch-skeleton-meta {\n  width: min(48%, 120px);\n  height: 7px;\n}\n\n.scout-batch-skeleton-tail {\n  width: 40px;\n  height: 7px;\n}\n\n@keyframes scout-progress-indeterminate {\n  from {\n    transform: translateX(-105%);\n  }\n\n  to {\n    transform: translateX(270%);\n  }\n}\n\n@keyframes scout-skeleton-pulse {\n  from {\n    opacity: 0.5;\n  }\n\n  to {\n    opacity: 0.95;\n  }\n}\n\n.scout-batch-row {\n  display: grid;\n  width: 100%;\n  min-height: 48px;\n  grid-template-columns: 18px minmax(0, 1fr) auto;\n  gap: 9px;\n  align-items: center;\n  padding: 8px 7px;\n  border-top: 1px solid var(--scout-line);\n  border-radius: 0;\n  color: var(--scout-ink);\n  cursor: pointer;\n  transition:\n    background 120ms ease,\n    box-shadow 120ms ease;\n}\n\n.scout-batch-row:first-child {\n  border-top: 0;\n}\n\n.scout-batch-row:hover {\n  border-radius: 6px;\n  background: #f3f6f4;\n  box-shadow: inset 0 0 0 1px var(--scout-line);\n}\n\n.scout-batch-row.is-selected {\n  border-radius: 6px;\n  background: var(--scout-accent-soft);\n  box-shadow: inset 0 0 0 1px #e1a7ba;\n  box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--scout-accent) 35%, white);\n}\n\n.scout-batch-row.is-unmatched {\n  cursor: default;\n  opacity: 0.62;\n}\n\n.scout-batch-checkbox {\n  width: 16px;\n  height: 16px;\n  margin: 0;\n  accent-color: var(--scout-accent);\n  cursor: pointer;\n}\n\n.scout-batch-checkbox:disabled {\n  cursor: not-allowed;\n}\n\n.scout-batch-message {\n  margin: 0;\n  padding: 15px 6px 10px;\n  color: var(--scout-muted);\n  font-size: 11px;\n  line-height: 1.5;\n  text-align: center;\n}\n\n.scout-batch-status {\n  position: relative;\n  margin: 9px 0 0;\n  padding: 8px 9px 8px 26px;\n  border: 1px solid var(--scout-line);\n  border-radius: 6px;\n  background: #f6f8f6;\n  color: var(--scout-muted);\n  font-size: 10px;\n  line-height: 1.5;\n  overflow-wrap: anywhere;\n}\n\n.scout-batch-status::before {\n  position: absolute;\n  top: 9px;\n  left: 9px;\n  width: 9px;\n  height: 9px;\n  border: 2px solid currentColor;\n  border-radius: 999px;\n  content: "";\n}\n\n.scout-batch-status[data-tone="success"] {\n  border-color: #9ed4bf;\n  background: #eff9f4;\n  color: #126b4c;\n}\n\n.scout-batch-status[data-tone="progress"] {\n  border-color: #a9bee9;\n  background: #f0f5ff;\n  color: #2452a8;\n}\n\n.scout-batch-status[data-tone="progress"]::before {\n  border-color: #2452a8;\n  border-right-color: transparent;\n  animation: scout-spin 900ms linear infinite;\n}\n\n.scout-batch-status[data-tone="warning"] {\n  border-color: #e4c477;\n  background: #fff9eb;\n  color: #7d5516;\n}\n\n.scout-batch-status[data-tone="error"] {\n  border-color: #e4a1a8;\n  background: #fff3f4;\n  color: #a32f3d;\n}\n\n.scout-batch-status[hidden] {\n  display: none;\n}\n\n.scout-batch-note {\n  margin: 6px 0 0;\n  color: var(--scout-muted);\n  font-size: 10px;\n  line-height: 1.45;\n}\n\n.scout-batch-note[data-tone="warn"] {\n  color: #92631d;\n}\n\n.scout-batch-toolbar {\n  display: flex;\n  flex-wrap: wrap;\n  justify-content: flex-end;\n  gap: 6px;\n  margin-top: 9px;\n}\n\n.scout-batch-toolbar .scout-button {\n  min-height: 30px;\n  padding: 5px 9px;\n  font-size: 11px;\n}\n\n.scout-batch-load-more {\n  width: 100%;\n  min-height: 34px;\n  margin-top: 6px;\n  border: 1px dashed var(--scout-line);\n  border-radius: 5px;\n  background: #fff;\n  color: var(--scout-muted);\n  cursor: pointer;\n  font: inherit;\n  font-size: 10px;\n}\n\n.scout-batch-load-more:hover {\n  border-color: #9eb7ee;\n  background: var(--scout-accent-soft);\n  color: #1d4ed8;\n}\n\n.scout-suggestions {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 6px;\n}\n\n.scout-suggestion {\n  display: inline-flex;\n  min-height: 28px;\n  max-width: 100%;\n  align-items: center;\n  gap: 6px;\n  padding: 3px 7px;\n  border: 1px solid var(--scout-line);\n  border-radius: 5px;\n  background: #fff;\n  color: var(--scout-ink);\n  cursor: pointer;\n  transition:\n    transform 100ms ease,\n    border-color 120ms ease,\n    background 120ms ease;\n}\n\n.scout-suggestion:hover {\n  border-color: #bdc7c0;\n  background: var(--scout-bg);\n}\n\n.scout-suggestion:active {\n  transform: translateY(1px) scale(0.985);\n  background: var(--scout-accent-soft);\n}\n\n.scout-suggestion-title {\n  overflow: hidden;\n  max-width: 215px;\n  font-size: 11px;\n  font-weight: 650;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.scout-suggestion-source {\n  flex: 0 0 auto;\n  color: var(--scout-muted);\n  font-size: 9px;\n}\n\n.scout-record-head {\n  display: flex;\n  min-width: 0;\n  align-items: baseline;\n  justify-content: space-between;\n  gap: 10px;\n}\n\n.scout-record-head .scout-section-title {\n  flex: 0 0 auto;\n  margin-bottom: 0;\n}\n\n.scout-record-context {\n  display: flex;\n  min-width: 0;\n  align-items: center;\n  justify-content: flex-end;\n  gap: 8px;\n}\n\n.scout-record-item {\n  min-width: 0;\n  overflow: hidden;\n  color: var(--scout-muted);\n  font-size: 10px;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.scout-reselect {\n  display: inline-flex;\n  min-height: 24px;\n  flex: 0 0 auto;\n  align-items: center;\n  gap: 4px;\n  padding: 2px 6px;\n  border: 1px solid var(--scout-line);\n  border-radius: 5px;\n  background: #fff;\n  color: var(--scout-muted);\n  cursor: pointer;\n  font-size: 10px;\n  font-weight: 650;\n  transition:\n    transform 100ms ease,\n    border-color 120ms ease,\n    background 120ms ease,\n    color 120ms ease;\n}\n\n.scout-reselect:hover {\n  border-color: #b9caf6;\n  background: var(--scout-accent-soft);\n  color: #1d4ed8;\n}\n\n.scout-reselect:active {\n  transform: scale(0.96);\n}\n\n.scout-reselect .lucide {\n  width: 12px;\n  height: 12px;\n}\n\n.scout-record:focus {\n  outline: none;\n}\n\n.scout-record-rating-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  margin-top: 0;\n}\n\n.scout-record-value {\n  color: var(--scout-muted);\n  font-size: 10px;\n  font-variant-numeric: tabular-nums;\n}\n\n.scout-rating-options {\n  display: grid;\n  grid-template-columns: repeat(10, minmax(0, 1fr));\n  gap: 3px;\n  margin-top: 6px;\n}\n\n.scout-rating-option {\n  display: grid;\n  min-width: 0;\n  height: 29px;\n  padding: 0;\n  border: 1px solid var(--scout-line);\n  border-radius: 4px;\n  background: #fff;\n  color: var(--scout-muted);\n  cursor: pointer;\n  font-size: 10px;\n  font-variant-numeric: tabular-nums;\n  place-items: center;\n  transition:\n    transform 100ms ease,\n    border-color 120ms ease,\n    background 120ms ease,\n    color 120ms ease;\n}\n\n.scout-review {\n  flex: 1;\n  min-height: 112px;\n  margin-top: 10px;\n  padding: 10px 11px;\n  line-height: 1.65;\n  resize: vertical;\n}\n\n.scout-review-display {\n  position: relative;\n  display: block;\n  flex: 1;\n  min-height: 112px;\n  margin: 10px 0 0;\n  padding: 17px 16px 14px 28px;\n  border: 1px solid #d9e2dc;\n  border-left: 3px solid var(--scout-accent);\n  border-radius: 7px;\n  outline: 0;\n  background: linear-gradient(135deg, #f8faf8, #f2f5f2);\n  color: #26312c;\n  cursor: text;\n}\n\n.scout-review-display:hover,\n.scout-review-display:focus-visible {\n  border-color: #b9c9bf;\n  box-shadow: inset 0 0 0 1px rgb(37 99 235 / 8%);\n}\n\n.scout-review-display-mark {\n  position: absolute;\n  top: 1px;\n  left: 9px;\n  color: color-mix(in srgb, var(--scout-accent) 54%, white);\n  font-family: Georgia, "Songti SC", serif;\n  font-size: 32px;\n  line-height: 1;\n}\n\n.scout-review-display-text {\n  display: block;\n  overflow-wrap: anywhere;\n  font-family: Georgia, "Songti SC", "Noto Serif CJK SC", serif;\n  font-size: 15px;\n  font-weight: 500;\n  line-height: 1.72;\n  white-space: pre-wrap;\n}\n\n.scout-rating-option:hover:not(:disabled) {\n  border-color: #9eb7ee;\n  background: var(--scout-accent-soft);\n  color: #1d4ed8;\n}\n\n.scout-rating-option:active:not(:disabled) {\n  transform: scale(0.94);\n}\n\n.scout-rating-option.is-selected {\n  border-color: var(--scout-accent);\n  background: var(--scout-accent);\n  color: #fff;\n}\n\n.scout-rating-option:disabled {\n  cursor: not-allowed;\n  opacity: 0.48;\n}\n\n.scout-record-footer {\n  display: grid;\n  min-width: 0;\n  gap: 7px;\n  margin-top: 9px;\n}\n\n.scout-record-footer .scout-footer-status {\n  min-width: 0;\n  overflow: hidden;\n  padding: 4px 6px;\n  border-radius: 5px;\n  color: var(--scout-muted);\n  font-size: 9px;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.scout-record-footer .scout-footer-status[data-tone="progress"] {\n  background: #edf3ff;\n  color: #2452a8;\n}\n\n.scout-record-footer .scout-footer-status[data-tone="success"] {\n  background: #eaf7f1;\n  color: #126b4c;\n}\n\n.scout-record-footer .scout-footer-status[data-tone="warning"] {\n  background: #fff7e7;\n  color: #805713;\n}\n\n.scout-record-footer .scout-footer-status[data-tone="error"] {\n  background: #fff0f2;\n  color: #a32f3d;\n}\n\n.scout-record-actions {\n  display: flex;\n  justify-content: flex-end;\n  gap: 6px;\n}\n\n.scout-record-actions {\n  flex-wrap: wrap;\n}\n\n.scout-record-actions .scout-button {\n  min-height: 30px;\n  padding: 4px 8px;\n  font-size: 10px;\n}\n\n.scout-record-actions .scout-button-complete {\n  border-color: #b7e4d1;\n  background: #eaf7f1;\n  color: #126b4b;\n}\n\n.scout-record-actions .scout-button-complete:hover:not(:disabled) {\n  border-color: #8fd4b7;\n  background: #dcf2e8;\n  color: #0e583d;\n}\n\n@media (max-width: 520px) {\n  .scout-record-footer {\n    align-items: stretch;\n    flex-direction: column;\n  }\n\n  .scout-record-actions {\n    display: grid;\n    grid-template-columns: 1fr 1fr;\n  }\n\n  .scout-record-actions .scout-button {\n    justify-content: center;\n  }\n}\n\n.scout-record-remote-link {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  margin-top: 9px;\n  color: #1d4ed8;\n  font-size: 10px;\n  font-weight: 650;\n  text-decoration: none;\n}\n\n.scout-record-remote-link:hover {\n  text-decoration: underline;\n}\n\n.scout-record-remote-link .lucide {\n  width: 12px;\n  height: 12px;\n}\n\n.scout-record-remote-bar {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 6px 10px;\n  margin-top: 9px;\n}\n\n.scout-record-remote-bar .scout-record-remote-link {\n  margin-top: 0;\n}\n\n.scout-record-delete-link {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  margin-left: auto;\n  padding: 2px 6px;\n  border: 1px solid transparent;\n  border-radius: 5px;\n  background: transparent;\n  color: #a32f3d;\n  font-size: 10px;\n  font-weight: 650;\n  cursor: pointer;\n  transition:\n    background 120ms ease,\n    border-color 120ms ease,\n    color 120ms ease;\n}\n\n.scout-record-delete-link:hover:not(:disabled) {\n  border-color: #f0c2c7;\n  background: #fff0f2;\n  color: #87212d;\n}\n\n.scout-record-delete-link:disabled {\n  cursor: not-allowed;\n  opacity: 0.48;\n}\n\n.scout-record-delete-link .lucide {\n  width: 12px;\n  height: 12px;\n}\n\n.scout-delete-confirm {\n  margin-top: 10px;\n  padding: 10px;\n  border: 1px solid #e8b4ba;\n  border-radius: 7px;\n  background: #fff5f6;\n  color: #6e1f29;\n  box-shadow: 0 0 0 3px rgb(193 60 60 / 9%);\n}\n\n.scout-delete-heading {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  font-size: 11px;\n}\n\n.scout-delete-heading .lucide {\n  width: 14px;\n  height: 14px;\n  flex: 0 0 auto;\n  color: var(--scout-bad);\n}\n\n.scout-delete-summary {\n  margin: 6px 0 8px;\n  font-size: 10px;\n  line-height: 1.45;\n}\n\n.scout-delete-row {\n  display: grid;\n  grid-template-columns: minmax(0, 1fr) auto;\n  gap: 8px;\n  align-items: center;\n  padding-top: 6px;\n  border-top: 1px solid #f0cfd3;\n}\n\n.scout-delete-copy {\n  display: grid;\n  min-width: 0;\n  gap: 2px;\n}\n\n.scout-delete-copy strong,\n.scout-delete-copy span,\n.scout-delete-row code {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.scout-delete-copy strong {\n  font-size: 10px;\n}\n\n.scout-delete-copy span,\n.scout-delete-row code {\n  color: #8f3a45;\n  font-size: 9px;\n}\n\n.scout-delete-row code {\n  max-width: 128px;\n}\n\n.scout-delete-actions {\n  display: flex;\n  justify-content: flex-end;\n  gap: 6px;\n  margin-top: 9px;\n}\n\n.scout-duplicate-warning {\n  margin-top: 10px;\n  padding: 10px;\n  border: 1px solid #e6c77a;\n  border-radius: 7px;\n  background: #fffaf0;\n  color: #5f4917;\n}\n\n.scout-duplicate-warning[data-kind="existing"] {\n  border-color: #e49b5a;\n  background: #fff5e9;\n  box-shadow: 0 0 0 3px rgb(228 155 90 / 12%);\n}\n\n.scout-duplicate-heading {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  font-size: 11px;\n}\n\n.scout-duplicate-heading .lucide {\n  width: 14px;\n  height: 14px;\n  flex: 0 0 auto;\n}\n\n.scout-duplicate-summary {\n  margin: 6px 0 8px;\n  font-size: 10px;\n  line-height: 1.45;\n}\n\n.scout-duplicate-list {\n  display: grid;\n  gap: 6px;\n}\n\n.scout-duplicate-row {\n  display: grid;\n  grid-template-columns: minmax(0, 1fr) auto;\n  gap: 8px;\n  align-items: center;\n  padding-top: 6px;\n  border-top: 1px solid #ead9ad;\n}\n\n.scout-duplicate-copy {\n  display: grid;\n  min-width: 0;\n  gap: 2px;\n}\n\n.scout-duplicate-copy strong,\n.scout-duplicate-copy span,\n.scout-duplicate-row code {\n  overflow: hidden;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.scout-duplicate-copy strong {\n  font-size: 10px;\n}\n\n.scout-duplicate-copy span,\n.scout-duplicate-row code {\n  color: #80672e;\n  font-size: 9px;\n}\n\n.scout-duplicate-row code {\n  max-width: 110px;\n}\n\n.scout-duplicate-actions {\n  display: flex;\n  justify-content: flex-end;\n  gap: 6px;\n  margin-top: 9px;\n}\n\n.scout-empty {\n  padding: 18px 6px 10px;\n  color: var(--scout-muted);\n  font-size: 12px;\n  text-align: center;\n}\n\n.scout-diagnostics {\n  margin-top: 12px;\n  color: var(--scout-muted);\n  font-size: 11px;\n}\n\n.scout-diagnostics summary {\n  cursor: pointer;\n}\n\n.scout-diagnostics ul {\n  margin: 7px 0 0;\n  padding-left: 18px;\n}\n\n.scout-field {\n  display: grid;\n  gap: 5px;\n  margin-top: 10px;\n}\n\n.scout-field:first-child {\n  margin-top: 0;\n}\n\n.scout-field > span,\n.scout-range-label {\n  color: #3d4641;\n  font-size: 11px;\n  font-weight: 650;\n}\n\n.scout-field-grid {\n  display: grid;\n  grid-template-columns: 1fr 1fr;\n  gap: 8px;\n}\n\n.scout-switch {\n  display: flex;\n  min-height: 32px;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  padding: 3px 0;\n  font-size: 12px;\n  font-weight: 650;\n}\n\n.scout-switch input {\n  position: relative;\n  width: 34px;\n  height: 19px;\n  flex: 0 0 auto;\n  appearance: none;\n  border: 1px solid #c6ccc8;\n  border-radius: 999px;\n  background: #dfe3df;\n  cursor: pointer;\n  transition: background 120ms ease;\n}\n\n.scout-switch input::after {\n  position: absolute;\n  top: 2px;\n  left: 2px;\n  width: 13px;\n  height: 13px;\n  border-radius: 999px;\n  background: #fff;\n  box-shadow: 0 1px 2px rgb(0 0 0 / 18%);\n  content: "";\n  transition: transform 120ms ease;\n}\n\n.scout-switch input:checked {\n  border-color: var(--scout-accent);\n  background: var(--scout-accent);\n}\n\n.scout-switch input:checked::after {\n  transform: translateX(15px);\n}\n\n.scout-range-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 12px;\n  margin-top: 12px;\n}\n\n.scout-range-head output {\n  color: var(--scout-muted);\n  font-size: 11px;\n  font-variant-numeric: tabular-nums;\n}\n\n.scout-range {\n  width: 100%;\n  margin: 5px 0 0;\n  accent-color: var(--scout-accent);\n}\n\n.scout-note {\n  margin: 7px 0 0;\n  color: var(--scout-muted);\n  font-size: 10px;\n  line-height: 1.45;\n}\n\n.scout-note[data-tone="good"] {\n  color: #116b49;\n}\n\n.scout-note[data-tone="bad"] {\n  color: #a13c1d;\n}\n\n.scout-onboarding {\n  margin: 10px 0 12px;\n  padding: 10px 11px;\n  border: 1px solid #cdd9f2;\n  border-radius: 7px;\n  background: #f4f7fd;\n}\n\n.scout-onboarding h4 {\n  margin: 0;\n  color: #26334c;\n  font-size: 11px;\n  font-weight: 750;\n}\n\n.scout-onboarding h4 + * {\n  margin-top: 7px;\n}\n\n.scout-onboarding h4:not(:first-child) {\n  margin-top: 11px;\n  padding-top: 10px;\n  border-top: 1px solid #dbe4f5;\n}\n\n.scout-repo-roles {\n  display: grid;\n  grid-template-columns: repeat(2, minmax(0, 1fr));\n  gap: 6px;\n}\n\n.scout-repo-role {\n  display: grid;\n  min-width: 0;\n  gap: 3px;\n  padding: 8px;\n  border: 1px solid #d7e1f3;\n  border-radius: 6px;\n  background: #fff;\n}\n\n.scout-repo-role-own {\n  border-color: #bccef0;\n  background: #edf3ff;\n}\n\n.scout-repo-role-label {\n  color: #62708a;\n  font-size: 9px;\n  font-weight: 750;\n}\n\n.scout-repo-role strong {\n  overflow: hidden;\n  color: #25334d;\n  font-size: 10px;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.scout-repo-role small {\n  color: #657187;\n  font-size: 9px;\n  line-height: 1.4;\n}\n\n.scout-onboarding ol {\n  margin: 7px 0 9px;\n  padding-left: 18px;\n  color: #4e5c72;\n  font-size: 10px;\n  line-height: 1.55;\n}\n\n.scout-onboarding-actions {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 6px;\n}\n\n.scout-setup-checklist {\n  display: grid;\n  gap: 4px;\n  margin-top: 9px;\n  padding-top: 9px;\n  border-top: 1px solid #dbe4f5;\n}\n\n.scout-setup-step {\n  display: grid;\n  min-height: 25px;\n  grid-template-columns: 14px minmax(0, 1fr) auto;\n  gap: 6px;\n  align-items: center;\n  color: #4e5c72;\n  font-size: 10px;\n}\n\n.scout-setup-step .lucide {\n  width: 13px;\n  height: 13px;\n  color: #9aa5b8;\n}\n\n.scout-setup-state {\n  overflow: hidden;\n  max-width: 150px;\n  color: #7d879a;\n  font-size: 9px;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.scout-setup-step[data-state="ready"] .lucide,\n.scout-setup-step[data-state="ready"] .scout-setup-state {\n  color: #16845b;\n}\n\n.scout-setup-step[data-state="bad"] .lucide,\n.scout-setup-step[data-state="bad"] .scout-setup-state {\n  color: #b33245;\n}\n\n.scout-setup-step[data-state="bad"] {\n  color: #913044;\n}\n\n.scout-setup-summary {\n  margin: 2px 0 0;\n  color: #52627d;\n  font-size: 9px;\n  font-weight: 700;\n}\n\n.scout-footer {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 10px;\n  padding: 10px 14px;\n  border-top: 1px solid var(--scout-line);\n  background: var(--scout-bg);\n}\n\n.scout-footer-status {\n  overflow: hidden;\n  color: var(--scout-muted);\n  font-size: 10px;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.scout-footer-actions {\n  display: flex;\n  flex: 0 0 auto;\n  gap: 6px;\n}\n\n.scout-toast {\n  position: absolute;\n  right: 10px;\n  bottom: 10px;\n  left: 10px;\n  display: grid;\n  max-height: min(190px, calc(100% - 20px));\n  grid-template-columns: 22px minmax(0, 1fr) 22px;\n  gap: 9px;\n  align-items: start;\n  overflow: auto;\n  padding: 10px;\n  border: 1px solid rgb(255 255 255 / 18%);\n  border-radius: 8px;\n  background: #17201b;\n  color: #fff;\n  font-size: 11px;\n  box-shadow: 0 10px 28px rgb(0 0 0 / 26%);\n  animation: scout-toast-in 160ms ease-out;\n  z-index: 8;\n}\n\n.scout-toast::after {\n  position: absolute;\n  right: 0;\n  bottom: 0;\n  left: 0;\n  height: 2px;\n  background: currentColor;\n  content: "";\n  opacity: 0.42;\n  transform-origin: left;\n}\n\n.scout-toast[data-auto-dismiss="true"]::after {\n  animation: scout-toast-progress var(--scout-toast-duration) linear forwards;\n}\n\n.scout-toast[data-tone="success"] {\n  border-color: #2d9d76;\n  background: #0f3d2e;\n}\n\n.scout-toast[data-tone="warning"] {\n  border-color: #d8a441;\n  background: #49330f;\n}\n\n.scout-toast[data-tone="error"] {\n  border-color: #e16d78;\n  background: #4b1720;\n}\n\n.scout-toast[data-tone="progress"] {\n  border-color: #7295e5;\n  background: #142b55;\n}\n\n.scout-toast-icon {\n  display: grid;\n  width: 22px;\n  height: 22px;\n  border-radius: 999px;\n  background: rgb(255 255 255 / 10%);\n  place-items: center;\n}\n\n.scout-toast-icon .lucide {\n  width: 15px;\n  height: 15px;\n  stroke-width: 2.25;\n}\n\n.scout-toast-copy {\n  min-width: 0;\n}\n\n.scout-toast-title,\n.scout-toast-message {\n  display: block;\n  overflow-wrap: anywhere;\n}\n\n.scout-toast-title {\n  margin: 0 0 2px;\n  font-size: 12px;\n  line-height: 1.4;\n}\n\n.scout-toast-message {\n  margin: 0;\n  color: rgb(255 255 255 / 78%);\n  line-height: 1.55;\n  white-space: pre-wrap;\n}\n\n.scout-toast-close {\n  display: grid;\n  width: 22px;\n  height: 22px;\n  padding: 0;\n  border: 0;\n  border-radius: 5px;\n  background: transparent;\n  color: rgb(255 255 255 / 70%);\n  cursor: pointer;\n  place-items: center;\n}\n\n.scout-toast-close:hover {\n  background: rgb(255 255 255 / 12%);\n  color: #fff;\n}\n\n.scout-toast-close .lucide {\n  width: 13px;\n  height: 13px;\n}\n\n@keyframes scout-toast-in {\n  from {\n    opacity: 0;\n    transform: translateY(5px);\n  }\n\n  to {\n    opacity: 1;\n    transform: translateY(0);\n  }\n}\n\n@keyframes scout-toast-progress {\n  from {\n    transform: scaleX(1);\n  }\n\n  to {\n    transform: scaleX(0);\n  }\n}\n\n@media (max-width: 520px) {\n  .scout-root {\n    right: 12px;\n    bottom: 12px;\n  }\n\n  .scout-launcher {\n    right: 12px;\n    bottom: 12px;\n  }\n\n  .scout-launcher[data-site-mode="passive"] {\n    right: 0;\n    bottom: 0;\n  }\n\n  .scout-panel {\n    right: 12px;\n    bottom: 64px;\n    left: 12px;\n    width: auto;\n    height: min(720px, calc(100vh - 84px));\n    min-width: 0;\n    max-height: calc(100vh - 84px);\n  }\n\n  .scout-resize-handle {\n    display: none;\n  }\n\n  .scout-settings-window {\n    width: calc(100vw - 24px);\n    max-height: calc(100vh - 24px);\n  }\n\n  .scout-repo-roles {\n    grid-template-columns: 1fr;\n  }\n\n  .scout-setup-state {\n    max-width: 120px;\n  }\n}\n\n@container scout-panel (max-width: 380px) {\n  .scout-record-footer {\n    align-items: stretch;\n    flex-direction: column;\n  }\n\n  .scout-record-actions {\n    display: grid;\n    grid-template-columns: 1fr 1fr;\n  }\n\n  .scout-record-actions .scout-button {\n    justify-content: center;\n  }\n}\n\n@media (prefers-color-scheme: dark) {\n  :host {\n    --scout-bg: #eef0ed;\n    --scout-panel: #ffffff;\n    --scout-ink: #161917;\n    --scout-muted: #66706a;\n    --scout-line: #dfe3df;\n  }\n}\n\n@media (prefers-reduced-motion: reduce) {\n  * {\n    scroll-behavior: auto !important;\n    transition: none !important;\n    animation-duration: 0.01ms !important;\n    animation-iteration-count: 1 !important;\n  }\n}\n\n.scout-mode-bar {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  margin-top: 8px;\n  margin-bottom: 8px;\n}\n\n.scout-mode-switch {\n  display: inline-grid;\n  grid-template-columns: repeat(2, minmax(0, auto));\n  padding: 2px;\n  border: 1px solid var(--scout-line);\n  border-radius: 6px;\n  background: #f1f5f9;\n  gap: 2px;\n}\n\n.scout-mode-option {\n  min-height: 25px;\n  padding: 2px 10px;\n  border: 0;\n  border-radius: 4px;\n  background: transparent;\n  color: var(--scout-muted);\n  cursor: pointer;\n  font-size: 11px;\n  font-weight: 600;\n  transition:\n    background 120ms ease,\n    color 120ms ease,\n    box-shadow 120ms ease;\n}\n\n.scout-mode-option.is-selected {\n  background: #fff;\n  color: var(--scout-ink);\n  box-shadow: 0 1px 2px rgb(15 23 42 / 8%);\n}\n\n.scout-mode-option[data-mode="watching"].is-selected {\n  color: #0f766e;\n}\n\n.scout-mode-option:disabled {\n  opacity: 0.45;\n  cursor: not-allowed;\n}\n\n.scout-mode-hint {\n  color: var(--scout-muted);\n  font-size: 10px;\n  line-height: 1.3;\n  text-align: right;\n}\n\n.scout-mode-hint[data-tone="watching"] {\n  color: #0f766e;\n  font-weight: 600;\n}\n\n.scout-mode-hint[data-tone="locked"] {\n  color: #b45309;\n}\n\n.scout-episode-row {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  margin-bottom: 8px;\n  padding: 7px 10px;\n  border: 1px solid var(--scout-line);\n  border-radius: 6px;\n  background: #f8fafc;\n}\n\n.scout-episode-row.is-known-watching {\n  border-color: #99f6e4;\n  background: #f0fdfa;\n}\n\n.scout-episode-row.is-plan-to-watch {\n  border-color: #f3d17a;\n  background: #fffcf4;\n}\n\n.scout-episode-row[hidden] {\n  display: none;\n}\n\n.scout-episode-head {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  justify-content: space-between;\n  gap: 6px 8px;\n}\n\n.scout-episode-meta {\n  display: flex;\n  flex: 1 1 auto;\n  flex-direction: column;\n  gap: 2px;\n  min-width: 0;\n}\n\n.scout-episode-primary {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  min-width: 0;\n}\n\n.scout-episode-primary .lucide {\n  width: 13px;\n  height: 13px;\n  flex: 0 0 auto;\n  color: var(--scout-muted);\n}\n\n.scout-episode-row.is-known-watching .scout-episode-primary .lucide {\n  color: #0f766e;\n}\n\n.scout-episode-row.is-plan-to-watch .scout-episode-primary .lucide {\n  color: #b45309;\n}\n\n.scout-episode-label {\n  color: var(--scout-muted);\n  font-size: 11px;\n  font-weight: 600;\n  white-space: nowrap;\n}\n\n.scout-episode-row.is-known-watching .scout-episode-label {\n  color: #115e59;\n}\n\n.scout-episode-row.is-plan-to-watch .scout-episode-label {\n  color: #8a5a00;\n}\n\n.scout-episode-row.is-known-watching .scout-episode-label::after {\n  margin-left: 5px;\n  opacity: 0.55;\n  content: "·";\n}\n\n.scout-episode-value {\n  overflow: hidden;\n  color: var(--scout-ink);\n  font-variant-numeric: tabular-nums;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.scout-episode-row.is-known-watching .scout-episode-value {\n  color: #115e59;\n}\n\n.scout-episode-row.is-plan-to-watch .scout-episode-value.is-plan-to-watch {\n  display: inline-flex;\n  align-items: center;\n  padding: 1px 7px;\n  border: 1px solid #f0c969;\n  border-radius: 999px;\n  background: #fef3c7;\n  color: #8a5a00;\n  font-size: 11px;\n  font-weight: 700;\n}\n\n.scout-episode-sub {\n  padding-left: 18px;\n  overflow: hidden;\n  color: var(--scout-muted);\n  font-size: 10px;\n  line-height: 1.3;\n  font-variant-numeric: tabular-nums;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.scout-episode-row.is-known-watching .scout-episode-sub {\n  color: #0f766e;\n  opacity: 0.84;\n}\n\n.scout-episode-row.is-plan-to-watch .scout-episode-sub {\n  color: #9a6700;\n  opacity: 0.88;\n}\n\n.scout-episode-sub[hidden] {\n  display: none;\n}\n\n.scout-episode-controls {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n  flex: 0 0 auto;\n  margin-left: auto;\n}\n\n.scout-episode-controls[hidden] {\n  display: none;\n}\n\n.scout-episode-latest-icon {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n}\n\n.scout-episode-quick-next,\n.scout-episode-toggle {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 3px;\n  height: 26px;\n  padding: 0 8px;\n  border: 1px solid var(--scout-line);\n  border-radius: 5px;\n  background: #fff;\n  color: var(--scout-ink);\n  font-size: 11px;\n  font-weight: 600;\n  cursor: pointer;\n  white-space: nowrap;\n  transition: border-color 140ms ease, color 140ms ease, background 140ms ease;\n}\n\n.scout-episode-row.is-known-watching .scout-episode-quick-next:not(:disabled),\n.scout-episode-row.is-plan-to-watch .scout-episode-quick-next:not(:disabled) {\n  border-color: #0f766e;\n  background: #fff;\n  color: #0f766e;\n}\n\n.scout-episode-quick-next:hover:not(:disabled),\n.scout-episode-toggle:hover:not(:disabled),\n.scout-episode-row.is-picker-open .scout-episode-toggle {\n  border-color: #0f766e;\n  color: #0f766e;\n  background: #ccfbf1;\n}\n\n.scout-episode-quick-next:disabled,\n.scout-episode-toggle:disabled {\n  opacity: 0.45;\n  cursor: not-allowed;\n}\n\n.scout-episode-quick-next.is-caught-up:disabled {\n  border-color: #99f6e4;\n  background: #e6fffa;\n  color: #0f766e;\n  opacity: 0.86;\n}\n\n.scout-episode-quick-next .lucide,\n.scout-episode-toggle .lucide {\n  width: 12px;\n  height: 12px;\n  transition: transform 150ms ease;\n}\n\n.scout-episode-row.is-picker-open .scout-episode-toggle .lucide {\n  transform: rotate(180deg);\n}\n\n.scout-episode-picker {\n  display: flex;\n  flex-direction: column;\n  gap: 8px;\n  padding-top: 8px;\n  border-top: 1px dashed var(--scout-line);\n}\n\n.scout-episode-picker[hidden] {\n  display: none;\n}\n\n.scout-episode-picker-bar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 6px;\n  flex-wrap: wrap;\n}\n\n.scout-episode-quick-actions {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n}\n\n.scout-episode-chip {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 2px;\n  height: 24px;\n  padding: 0 7px;\n  border: 1px solid var(--scout-line);\n  border-radius: 4px;\n  background: #fff;\n  color: var(--scout-muted);\n  font-size: 11px;\n  font-weight: 500;\n  cursor: pointer;\n}\n\n.scout-episode-chip .lucide {\n  width: 11px;\n  height: 11px;\n}\n\n.scout-episode-chip:hover:not(:disabled) {\n  border-color: #0f766e;\n  color: #0f766e;\n}\n\n.scout-episode-chip.is-plan-to-watch-chip:hover:not(:disabled) {\n  border-color: #c2850c;\n  color: #8a5a00;\n  background: #fef9ec;\n}\n\n.scout-episode-chip.is-selected {\n  border-color: #0f766e;\n  background: #0f766e;\n  color: #fff;\n  font-weight: 600;\n}\n\n.scout-episode-chip.is-plan-to-watch-chip.is-selected {\n  border-color: #b7791f;\n  background: #d69e2e;\n  color: #fff;\n}\n\n.scout-episode-chip:disabled {\n  opacity: 0.4;\n  cursor: not-allowed;\n}\n\n.scout-episode-jump {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  color: var(--scout-muted);\n  font-size: 11px;\n}\n\n.scout-episode-input {\n  width: 52px;\n  height: 24px;\n  padding: 0 5px;\n  border: 1px solid var(--scout-line);\n  border-radius: 4px;\n  background: #fff;\n  color: var(--scout-ink);\n  font-size: 12px;\n  font-variant-numeric: tabular-nums;\n  text-align: center;\n  appearance: textfield;\n  -moz-appearance: textfield;\n}\n\n.scout-episode-input::-webkit-outer-spin-button,\n.scout-episode-input::-webkit-inner-spin-button {\n  -webkit-appearance: none;\n  margin: 0;\n}\n\n.scout-episode-input:focus {\n  outline: none;\n  border-color: #0f766e;\n  box-shadow: 0 0 0 2px rgb(15 118 110 / 15%);\n}\n\n.scout-episode-input[aria-invalid="true"] {\n  border-color: var(--scout-bad);\n}\n\n.scout-episode-grid {\n  display: grid;\n  grid-template-columns: repeat(6, minmax(0, 1fr));\n  gap: 5px;\n}\n\n.scout-episode-tile {\n  height: 28px;\n  padding: 0 2px;\n  border: 1px solid var(--scout-line);\n  border-radius: 5px;\n  background: #fff;\n  color: var(--scout-ink);\n  font-size: 12px;\n  font-variant-numeric: tabular-nums;\n  cursor: pointer;\n  transition: border-color 120ms ease, background 120ms ease, color 120ms ease;\n}\n\n.scout-episode-tile:hover:not(:disabled) {\n  border-color: #0f766e;\n  color: #0f766e;\n}\n\n.scout-episode-tile.is-watched {\n  border-color: #99f6e4;\n  background: #f0fdfa;\n  color: #0f766e;\n}\n\n.scout-episode-tile.is-unaired {\n  border-style: dashed;\n  color: var(--scout-muted);\n  opacity: 0.72;\n}\n\n.scout-episode-tile.is-selected {\n  border-color: #0f766e;\n  border-style: solid;\n  background: #0f766e;\n  color: #fff;\n  font-weight: 700;\n  opacity: 1;\n}\n\n.scout-episode-tile:disabled {\n  opacity: 0.45;\n  cursor: not-allowed;\n}\n\n.scout-episode-pager {\n  display: grid;\n  grid-template-columns: auto minmax(0, 1fr) auto;\n  align-items: center;\n  gap: 6px;\n}\n\n.scout-episode-pager[hidden] {\n  display: none;\n}\n\n.scout-episode-page-btn {\n  display: inline-flex;\n  align-items: center;\n  gap: 2px;\n  height: 25px;\n  padding: 0 7px;\n  border: 1px solid var(--scout-line);\n  border-radius: 4px;\n  background: #fff;\n  color: var(--scout-ink);\n  font-size: 11px;\n  cursor: pointer;\n}\n\n.scout-episode-page-btn .lucide {\n  width: 12px;\n  height: 12px;\n}\n\n.scout-episode-page-btn:hover:not(:disabled) {\n  border-color: #0f766e;\n  color: #0f766e;\n}\n\n.scout-episode-page-btn:disabled {\n  opacity: 0.4;\n  cursor: not-allowed;\n}\n\n.scout-episode-page-select {\n  height: 25px;\n  padding: 0 6px;\n  border: 1px solid var(--scout-line);\n  border-radius: 4px;\n  background: #fff;\n  color: var(--scout-ink);\n  font-size: 11px;\n  font-variant-numeric: tabular-nums;\n  text-align: center;\n}\n\n.scout-episode-source {\n  color: var(--scout-muted);\n  font-size: 11px;\n  line-height: 1.4;\n}\n\n.scout-manga-note {\n  margin-top: 10px;\n  padding: 6px 8px;\n  border: 1px solid var(--scout-line);\n  border-radius: 8px;\n  background: var(--scout-panel);\n  font-size: 12px;\n  line-height: 1.4;\n}\n\n.scout-manga-note[hidden] {\n  display: none;\n}\n\n.scout-result-head.has-cover .scout-manga-note {\n  grid-column: 1 / -1;\n  margin-top: 0;\n}\n\n.scout-manga-main {\n  display: flex;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 4px 6px;\n}\n\n.scout-manga-trigger {\n  display: inline-flex;\n  flex: 1 1 auto;\n  flex-wrap: wrap;\n  align-items: center;\n  gap: 4px 7px;\n  min-width: 0;\n  padding: 2px 5px;\n  border: 0;\n  border-radius: 6px;\n  background: transparent;\n  color: var(--scout-ink);\n  text-align: left;\n  cursor: pointer;\n  transition: background-color 140ms ease, color 140ms ease;\n}\n\n.scout-manga-trigger:hover,\n.scout-manga-trigger:focus-visible {\n  background: var(--scout-bg);\n}\n\n.scout-manga-trigger.is-copied {\n  background: rgb(22 132 91 / 10%);\n}\n\n.scout-manga-label {\n  display: inline-flex;\n  flex: 0 0 auto;\n  align-items: center;\n  gap: 4px;\n  color: var(--scout-good);\n  font-size: 11px;\n  font-weight: 600;\n}\n\n.scout-manga-label svg {\n  width: 12px;\n  height: 12px;\n}\n\n.scout-manga-summary {\n  color: var(--scout-ink);\n  font-size: 11.5px;\n  font-weight: 500;\n  font-variant-numeric: tabular-nums;\n  overflow-wrap: anywhere;\n}\n\n.scout-manga-copy-hint {\n  display: inline-flex;\n  flex: 0 0 auto;\n  align-items: center;\n  gap: 3px;\n  color: var(--scout-muted);\n  font-size: 10px;\n  font-weight: 500;\n  opacity: 0.72;\n  transition: opacity 140ms ease, color 140ms ease;\n}\n\n.scout-manga-copy-hint svg {\n  width: 10.5px;\n  height: 10.5px;\n}\n\n.scout-manga-trigger:hover .scout-manga-copy-hint,\n.scout-manga-trigger:focus-visible .scout-manga-copy-hint {\n  opacity: 1;\n  color: var(--scout-ink);\n}\n\n.scout-manga-trigger.is-copied .scout-manga-copy-hint {\n  opacity: 1;\n  color: var(--scout-good);\n}\n\n.scout-manga-links {\n  display: inline-flex;\n  flex: 0 0 auto;\n  flex-wrap: wrap;\n  gap: 4px;\n  margin-left: auto;\n}\n\n.scout-manga-links[hidden] {\n  display: none;\n}\n\n.scout-manga-link {\n  padding: 2px 6px;\n  border: 1px solid var(--scout-line);\n  border-radius: 999px;\n  background: transparent;\n  color: var(--scout-muted);\n  font-size: 10px;\n  font-weight: 500;\n  text-decoration: none;\n  transition: border-color 140ms ease, color 140ms ease;\n}\n\n.scout-manga-link:hover {\n  border-color: var(--scout-ink);\n  color: var(--scout-ink);\n}\n\n.scout-manga-range {\n  margin-top: 3px;\n  padding: 0 5px;\n  color: var(--scout-muted);\n  font-size: 10.5px;\n  overflow-wrap: anywhere;\n}\n\n.scout-manga-range[hidden] {\n  display: none;\n}\n\n.scout-textarea {\n  width: 100%;\n  min-height: 58px;\n  padding: 7px 9px;\n  border: 1px solid var(--scout-line);\n  border-radius: 6px;\n  background: var(--scout-panel);\n  color: var(--scout-ink);\n  font-size: 12px;\n  line-height: 1.5;\n  resize: vertical;\n}\n\n.scout-manga-details {\n  margin-top: 8px;\n  padding: 8px 10px;\n  border: 1px solid var(--scout-line);\n  border-radius: 7px;\n  background: var(--scout-bg);\n}\n\n.scout-manga-details > summary {\n  color: var(--scout-ink);\n  font-size: 12px;\n  font-weight: 600;\n  cursor: pointer;\n}\n\n.scout-manga-details[open] > summary {\n  margin-bottom: 8px;\n}\n\n.scout-confidence[data-tone="watching"] {\n  border-color: #99f6e4;\n  background: #f0fdfa;\n  color: #0f766e;\n}\n\n.scout-watching-overview {\n  padding-top: 12px;\n  padding-bottom: 6px;\n  border-top: 0;\n}\n\n.scout-watching-overview[hidden] {\n  display: none;\n}\n\n.scout-watching-overview-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  margin-bottom: 10px;\n}\n\n.scout-watching-head-left,\n.scout-watching-head-right {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  min-width: 0;\n}\n\n.scout-watching-heading {\n  display: inline-flex;\n  align-items: center;\n  gap: 6px;\n}\n\n.scout-watching-heading[hidden] {\n  display: none;\n}\n\n.scout-watching-heading-label {\n  color: var(--scout-muted);\n  font-size: 11.5px;\n  font-weight: 600;\n  letter-spacing: 0.01em;\n}\n\n.scout-watching-count {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 19px;\n  height: 18px;\n  padding: 0 6px;\n  border-radius: 999px;\n  background: var(--scout-bg);\n  border: 1px solid var(--scout-line);\n  color: var(--scout-ink);\n  font-size: 10.5px;\n  font-weight: 600;\n  font-variant-numeric: tabular-nums;\n}\n\n.scout-watching-filters {\n  display: inline-flex;\n  align-items: center;\n  gap: 2px;\n  padding: 2px;\n  border: 1px solid var(--scout-line);\n  border-radius: 8px;\n  background: var(--scout-bg);\n}\n\n.scout-watching-filters[hidden] {\n  display: none;\n}\n\n.scout-watching-filter-btn {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  height: 22px;\n  padding: 0 8px;\n  border: 0;\n  border-radius: 6px;\n  background: transparent;\n  color: var(--scout-muted);\n  font-size: 11px;\n  font-weight: 500;\n  line-height: 1;\n  cursor: pointer;\n  white-space: nowrap;\n  transition: background-color 140ms ease, color 140ms ease, box-shadow 140ms ease;\n}\n\n.scout-watching-filter-btn:hover:not(.is-active) {\n  color: var(--scout-ink);\n}\n\n.scout-watching-filter-btn.is-active {\n  background: var(--scout-panel);\n  color: var(--scout-ink);\n  font-weight: 600;\n  box-shadow: 0 1px 2px rgb(18 25 21 / 8%);\n}\n\n.scout-watching-filter-count {\n  color: var(--scout-muted);\n  font-size: 10px;\n  font-weight: 600;\n  font-variant-numeric: tabular-nums;\n}\n\n.scout-watching-filter-btn.is-active .scout-watching-filter-count {\n  color: var(--scout-good);\n}\n\n.scout-watching-range {\n  color: var(--scout-muted);\n  font-size: 11px;\n  font-variant-numeric: tabular-nums;\n  white-space: nowrap;\n}\n\n.scout-watching-range[hidden] {\n  display: none;\n}\n\n.scout-watching-refresh {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 26px;\n  height: 26px;\n  padding: 0;\n  border: 1px solid var(--scout-line);\n  border-radius: 7px;\n  background: var(--scout-panel);\n  color: var(--scout-muted);\n  cursor: pointer;\n  flex: 0 0 auto;\n  transition: border-color 140ms ease, color 140ms ease, background-color 140ms ease;\n}\n\n.scout-watching-refresh:hover:not(:disabled) {\n  border-color: #c4ccc6;\n  background: var(--scout-bg);\n  color: var(--scout-ink);\n}\n\n.scout-watching-refresh:disabled {\n  opacity: 0.45;\n  cursor: not-allowed;\n}\n\n.scout-watching-refresh .lucide {\n  width: 12.5px;\n  height: 12.5px;\n}\n\n.scout-watching-skeleton-list {\n  display: flex;\n  flex-direction: column;\n  gap: 7px;\n}\n\n.scout-watching-skeleton-list[hidden] {\n  display: none;\n}\n\n.scout-watching-skeleton-card {\n  display: flex;\n  align-items: center;\n  gap: 10px;\n  padding: 7px 9px 7px 7px;\n  border: 1px solid var(--scout-line);\n  border-radius: 10px;\n  background: var(--scout-panel);\n}\n\n.scout-watching-skeleton-thumb,\n.scout-watching-skeleton-line,\n.scout-watching-skeleton-action {\n  display: block;\n  background: linear-gradient(90deg, #eff1ee 25%, #e5e8e4 50%, #eff1ee 75%);\n  background-size: 200% 100%;\n  animation: scout-watching-shimmer 1.3s ease-in-out infinite;\n}\n\n.scout-watching-skeleton-thumb {\n  width: 38px;\n  height: 52px;\n  border-radius: 6px;\n  flex: 0 0 auto;\n}\n\n.scout-watching-skeleton-lines {\n  display: flex;\n  flex: 1 1 auto;\n  flex-direction: column;\n  gap: 7px;\n}\n\n.scout-watching-skeleton-line {\n  height: 11px;\n  border-radius: 4px;\n}\n\n.scout-watching-skeleton-line.is-title {\n  width: 72%;\n}\n\n.scout-watching-skeleton-line.is-meta {\n  width: 44%;\n  height: 9px;\n}\n\n.scout-watching-skeleton-action {\n  width: 24px;\n  height: 24px;\n  border-radius: 6px;\n  flex: 0 0 auto;\n}\n\n@keyframes scout-watching-shimmer {\n  0% { background-position: 200% 0; }\n  100% { background-position: -200% 0; }\n}\n\n.scout-watching-list {\n  display: flex;\n  flex-direction: column;\n  gap: 7px;\n}\n\n.scout-watching-list[hidden] {\n  display: none;\n}\n\n.scout-watching-item {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  padding: 7px 8px 7px 7px;\n  border: 1px solid var(--scout-line);\n  border-radius: 10px;\n  background: var(--scout-panel);\n  box-shadow: 0 1px 2px rgb(18 25 21 / 3%);\n  transition:\n    border-color 150ms ease,\n    background-color 150ms ease,\n    box-shadow 150ms ease,\n    transform 150ms ease;\n}\n\n.scout-watching-item:hover {\n  border-color: #c2cbc4;\n  background: #fcfcfb;\n  box-shadow: 0 4px 12px rgb(18 25 21 / 7%);\n}\n\n.scout-watching-item.is-plan-to-watch:hover {\n  border-color: #e4cfa0;\n  background: #fffdf8;\n}\n\n.scout-watching-item-main {\n  display: flex;\n  flex: 1 1 auto;\n  align-items: center;\n  gap: 11px;\n  min-width: 0;\n  padding: 0;\n  border: 0;\n  background: transparent;\n  color: inherit;\n  font: inherit;\n  text-align: left;\n  cursor: pointer;\n}\n\n.scout-watching-thumb {\n  display: flex;\n  align-items: center;\n  justify-content: center;\n  width: 38px;\n  height: 52px;\n  flex: 0 0 auto;\n  overflow: hidden;\n  border-radius: 6px;\n  background: linear-gradient(145deg, #e7f4ef 0%, #d5ebe3 100%);\n  box-shadow: inset 0 0 0 1px rgb(18 25 21 / 8%), 0 1px 2px rgb(18 25 21 / 8%);\n}\n\n.scout-watching-thumb.is-plan-to-watch {\n  background: linear-gradient(145deg, #fbf3dc 0%, #f4e4b8 100%);\n}\n\n.scout-watching-thumb img {\n  display: block;\n  width: 100%;\n  height: 100%;\n  object-fit: cover;\n}\n\n.scout-watching-thumb-fallback {\n  color: #166a4d;\n  font-size: 14px;\n  font-weight: 700;\n}\n\n.scout-watching-thumb.is-plan-to-watch .scout-watching-thumb-fallback {\n  color: #9a6510;\n}\n\n.scout-watching-item-copy {\n  display: flex;\n  flex: 1 1 auto;\n  flex-direction: column;\n  gap: 5px;\n  min-width: 0;\n}\n\n.scout-watching-item-title {\n  overflow: hidden;\n  color: var(--scout-ink);\n  font-size: 13px;\n  font-weight: 600;\n  line-height: 1.3;\n  letter-spacing: -0.005em;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.scout-watching-item-meta {\n  display: flex;\n  align-items: center;\n  gap: 5px;\n  min-width: 0;\n  overflow: hidden;\n}\n\n.scout-watching-pill {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  padding: 2px 7px;\n  border-radius: 999px;\n  background: #eaf7f1;\n  color: #126b4b;\n  font-size: 10.5px;\n  font-weight: 600;\n  font-variant-numeric: tabular-nums;\n  line-height: 1.25;\n  white-space: nowrap;\n  flex: 0 0 auto;\n}\n\n.scout-watching-pill-dot {\n  width: 5px;\n  height: 5px;\n  border-radius: 999px;\n  background: #16845b;\n  flex: 0 0 auto;\n}\n\n.scout-watching-pill.is-plan-to-watch {\n  background: #fdf4db;\n  color: #8f5c08;\n}\n\n.scout-watching-pill.is-plan-to-watch .scout-watching-pill-dot {\n  background: #d4961a;\n}\n\n.scout-watching-pill.is-empty {\n  background: var(--scout-bg);\n  color: var(--scout-muted);\n}\n\n.scout-watching-pill.is-empty .scout-watching-pill-dot {\n  background: #9aa39d;\n}\n\n.scout-watching-meta-text,\n.scout-watching-meta-sep,\n.scout-watching-rating {\n  color: var(--scout-muted);\n  font-size: 11px;\n  font-variant-numeric: tabular-nums;\n  line-height: 1.2;\n  white-space: nowrap;\n}\n\n.scout-watching-meta-text {\n  overflow: hidden;\n  text-overflow: ellipsis;\n}\n\n.scout-watching-meta-sep {\n  flex: 0 0 auto;\n  opacity: 0.55;\n}\n\n.scout-watching-rating {\n  flex: 0 0 auto;\n  color: #b4690e;\n  font-weight: 600;\n}\n\n.scout-watching-item-actions {\n  display: inline-flex;\n  align-items: center;\n  gap: 2px;\n  flex: 0 0 auto;\n}\n\n.scout-watching-complete-btn {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 28px;\n  height: 28px;\n  padding: 0;\n  border: 1px solid transparent;\n  border-radius: 7px;\n  background: transparent;\n  color: #15803d;\n  cursor: pointer;\n  transition: border-color 140ms ease, background-color 140ms ease, color 140ms ease;\n}\n\n.scout-watching-complete-btn .lucide {\n  width: 14px;\n  height: 14px;\n}\n\n.scout-watching-complete-btn:hover:not(:disabled) {\n  border-color: #b7e4d1;\n  background: #eaf7f1;\n  color: #126b4b;\n}\n\n.scout-watching-complete-btn:disabled {\n  opacity: 0.55;\n  cursor: default;\n}\n\n.scout-watching-complete-btn.is-loading {\n  border-color: #b7e4d1;\n  background: #eaf7f1;\n  color: #126b4b;\n}\n\n.scout-watching-copy-btn {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 28px;\n  height: 28px;\n  padding: 0;\n  border: 1px solid transparent;\n  border-radius: 7px;\n  background: transparent;\n  color: var(--scout-muted);\n  cursor: pointer;\n  transition: border-color 140ms ease, background-color 140ms ease, color 140ms ease;\n}\n\n.scout-watching-copy-btn .lucide {\n  width: 13.5px;\n  height: 13.5px;\n}\n\n.scout-watching-copy-btn:hover {\n  border-color: var(--scout-line);\n  background: var(--scout-bg);\n  color: var(--scout-ink);\n}\n\n.scout-watching-copy-btn.is-copied {\n  border-color: #b7e4d1;\n  background: #eaf7f1;\n  color: #126b4b;\n}\n\n.scout-watching-chevron {\n  width: 14px;\n  height: 14px;\n  color: #aeb6b0;\n  pointer-events: none;\n  transition: transform 140ms ease, color 140ms ease;\n}\n\n.scout-watching-item:hover .scout-watching-chevron {\n  color: var(--scout-muted);\n  transform: translateX(1.5px);\n}\n\n.scout-watching-pager {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 6px;\n  margin-top: 10px;\n  padding-top: 9px;\n  border-top: 1px solid var(--scout-line);\n}\n\n.scout-watching-pager[hidden] {\n  display: none;\n}\n\n.scout-watching-page-btn {\n  display: inline-flex;\n  align-items: center;\n  gap: 2px;\n  height: 26px;\n  padding: 0 8px;\n  border: 1px solid var(--scout-line);\n  border-radius: 7px;\n  background: var(--scout-panel);\n  color: var(--scout-ink);\n  font-size: 11px;\n  font-weight: 500;\n  cursor: pointer;\n  white-space: nowrap;\n  transition: border-color 130ms ease, background-color 130ms ease, color 130ms ease;\n}\n\n.scout-watching-page-btn .lucide {\n  width: 12.5px;\n  height: 12.5px;\n}\n\n.scout-watching-page-btn:hover:not(:disabled) {\n  border-color: #c2cbc4;\n  background: var(--scout-bg);\n}\n\n.scout-watching-page-btn:disabled {\n  opacity: 0.38;\n  cursor: not-allowed;\n}\n\n.scout-watching-page-numbers {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 3px;\n  min-width: 0;\n}\n\n.scout-watching-page-num {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  min-width: 24px;\n  height: 24px;\n  padding: 0 5px;\n  border: 1px solid transparent;\n  border-radius: 6px;\n  background: transparent;\n  color: var(--scout-muted);\n  font-size: 11.5px;\n  font-weight: 500;\n  font-variant-numeric: tabular-nums;\n  cursor: pointer;\n  transition: background-color 130ms ease, color 130ms ease;\n}\n\n.scout-watching-page-num:hover:not(.is-active) {\n  background: var(--scout-bg);\n  color: var(--scout-ink);\n}\n\n.scout-watching-page-num.is-active {\n  background: var(--scout-ink);\n  color: #fff;\n  font-weight: 600;\n}\n\n.scout-watching-page-ellipsis {\n  padding: 0 2px;\n  color: var(--scout-muted);\n  font-size: 11px;\n  user-select: none;\n}\n\n.scout-watching-overview-footer {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 8px;\n  margin-top: 10px;\n  padding: 7px 9px;\n  border: 1px solid #ead8ad;\n  border-radius: 8px;\n  background: #fdf9ee;\n}\n\n.scout-watching-overview-footer[hidden] {\n  display: none;\n}\n\n.scout-watching-draft-copy {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  min-width: 0;\n}\n\n.scout-watching-draft-badge {\n  flex: 0 0 auto;\n  padding: 1px 6px;\n  border-radius: 999px;\n  background: #f6e4b6;\n  color: #8a5607;\n  font-size: 10px;\n  font-weight: 700;\n  line-height: 1.4;\n}\n\n.scout-watching-draft-title {\n  overflow: hidden;\n  color: var(--scout-ink);\n  font-size: 11.5px;\n  font-weight: 500;\n  text-overflow: ellipsis;\n  white-space: nowrap;\n}\n\n.scout-watching-draft-link {\n  display: inline-flex;\n  align-items: center;\n  gap: 1px;\n  flex: 0 0 auto;\n  padding: 2px 6px;\n  border: 0;\n  border-radius: 5px;\n  background: transparent;\n  color: #8a5607;\n  font-size: 11px;\n  font-weight: 600;\n  cursor: pointer;\n  white-space: nowrap;\n  transition: background-color 130ms ease;\n}\n\n.scout-watching-draft-link .lucide {\n  width: 12px;\n  height: 12px;\n}\n\n.scout-watching-draft-link:hover {\n  background: #f6e4b6;\n}\n\n.scout-review-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  margin-top: 10px;\n}\n\n.scout-review-head + .scout-review,\n.scout-review-head + .scout-review + .scout-review-display {\n  margin-top: 5px;\n}\n\n.scout-lexicon-toggle {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  padding: 2px 8px;\n  border: 1px solid var(--scout-line);\n  border-radius: 999px;\n  background: var(--scout-panel);\n  color: var(--scout-muted);\n  font-size: 11px;\n  line-height: 1.4;\n  cursor: pointer;\n  transition: border-color 120ms ease, background-color 120ms ease, color 120ms ease;\n}\n\n.scout-lexicon-toggle .lucide {\n  width: 11.5px;\n  height: 11.5px;\n}\n\n.scout-lexicon-toggle-caret {\n  transition: transform 140ms ease;\n}\n\n.scout-lexicon-toggle:hover:not(:disabled) {\n  border-color: #c5d3f6;\n  background: var(--scout-accent-soft);\n  color: var(--scout-accent);\n}\n\n.scout-lexicon-toggle.is-open {\n  border-color: #b7caf7;\n  background: var(--scout-accent-soft);\n  color: var(--scout-accent);\n}\n\n.scout-lexicon-toggle.is-open .scout-lexicon-toggle-caret {\n  transform: rotate(180deg);\n}\n\n.scout-lexicon-toggle:disabled {\n  cursor: not-allowed;\n  opacity: 0.55;\n}\n\n.scout-lexicon {\n  margin-top: 7px;\n  padding: 8px;\n  border: 1px solid var(--scout-line);\n  border-radius: 7px;\n  background: var(--scout-bg);\n}\n\n.scout-lexicon[hidden] {\n  display: none;\n}\n\n.scout-lexicon-tabs {\n  display: flex;\n  align-items: center;\n  gap: 3px;\n  overflow-x: auto;\n  padding-bottom: 6px;\n  border-bottom: 1px solid var(--scout-line);\n  scrollbar-width: none;\n}\n\n.scout-lexicon-tabs::-webkit-scrollbar {\n  display: none;\n}\n\n.scout-lexicon-tab {\n  display: inline-flex;\n  align-items: center;\n  gap: 3px;\n  flex: 0 0 auto;\n  padding: 3px 7px;\n  border: 1px solid transparent;\n  border-radius: 5px;\n  background: transparent;\n  color: var(--scout-muted);\n  font-size: 11px;\n  line-height: 1.3;\n  cursor: pointer;\n  transition: background-color 120ms ease, color 120ms ease, border-color 120ms ease;\n}\n\n.scout-lexicon-tab:hover {\n  background: rgba(255, 255, 255, 0.75);\n  color: var(--scout-ink);\n}\n\n.scout-lexicon-tab.is-active {\n  border-color: var(--scout-line);\n  background: var(--scout-panel);\n  color: var(--scout-ink);\n  font-weight: 600;\n}\n\n.scout-lexicon-tab-count {\n  font-size: 9.5px;\n  font-weight: 500;\n  color: var(--scout-muted);\n  font-variant-numeric: tabular-nums;\n}\n\n.scout-lexicon-tab-count[hidden] {\n  display: none;\n}\n\n.scout-lexicon-toolbar {\n  display: flex;\n  align-items: center;\n  gap: 6px;\n  margin-top: 6px;\n}\n\n.scout-lexicon-toolbar[hidden] {\n  display: none;\n}\n\n.scout-lexicon-search {\n  position: relative;\n  display: flex;\n  align-items: center;\n  flex: 1;\n  min-width: 0;\n}\n\n.scout-lexicon-search .lucide {\n  position: absolute;\n  left: 7px;\n  width: 11.5px;\n  height: 11.5px;\n  color: var(--scout-muted);\n  pointer-events: none;\n}\n\n.scout-lexicon-filter {\n  width: 100%;\n  height: 25px;\n  padding: 2px 7px 2px 24px;\n  border: 1px solid var(--scout-line);\n  border-radius: 5px;\n  background: var(--scout-panel);\n  color: var(--scout-ink);\n  font-size: 11px;\n  line-height: 1.3;\n  outline: none;\n}\n\n.scout-lexicon-filter:focus {\n  border-color: var(--scout-accent);\n}\n\n.scout-lexicon-refresh {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 25px;\n  height: 25px;\n  flex: 0 0 auto;\n  padding: 0;\n  border: 1px solid var(--scout-line);\n  border-radius: 5px;\n  background: var(--scout-panel);\n  color: var(--scout-muted);\n  cursor: pointer;\n  transition: border-color 120ms ease, color 120ms ease, background-color 120ms ease;\n}\n\n.scout-lexicon-refresh .lucide {\n  width: 12px;\n  height: 12px;\n}\n\n.scout-lexicon-refresh:hover:not(:disabled) {\n  border-color: #c5d3f6;\n  color: var(--scout-accent);\n}\n\n.scout-lexicon-refresh:disabled {\n  cursor: not-allowed;\n  opacity: 0.6;\n}\n\n.scout-lexicon-refresh.is-spinning .lucide {\n  animation: scout-lexicon-spin 0.8s linear infinite;\n}\n\n@keyframes scout-lexicon-spin {\n  to {\n    transform: rotate(360deg);\n  }\n}\n\n.scout-lexicon-status {\n  margin-top: 6px;\n  font-size: 10.5px;\n  line-height: 1.4;\n  color: var(--scout-muted);\n}\n\n.scout-lexicon-status[data-tone="warn"] {\n  color: var(--scout-warn);\n}\n\n.scout-lexicon-status[data-tone="error"] {\n  color: var(--scout-bad);\n}\n\n.scout-lexicon-status[hidden] {\n  display: none;\n}\n\n.scout-lexicon-body {\n  margin-top: 7px;\n}\n\n.scout-lexicon-chips {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 5px;\n  max-height: 146px;\n  overflow-y: auto;\n  padding-right: 2px;\n}\n\n.scout-lexicon-chip {\n  display: inline-flex;\n  align-items: center;\n  max-width: 100%;\n  padding: 2.5px 7.5px;\n  border: 1px solid var(--scout-line);\n  border-radius: 999px;\n  background: var(--scout-panel);\n  color: var(--scout-ink);\n  font-size: 11px;\n  line-height: 1.35;\n  white-space: nowrap;\n  overflow: hidden;\n  text-overflow: ellipsis;\n  cursor: pointer;\n  transition: transform 80ms ease, border-color 120ms ease, background-color 120ms ease, color 120ms ease;\n}\n\n.scout-lexicon-chip[data-category="characters"] {\n  border-color: #d2e0fb;\n  background: #f1f6ff;\n  color: #1e40af;\n}\n\n.scout-lexicon-chip[data-category="actors"] {\n  border-color: #c7e9e0;\n  background: #effaf7;\n  color: #0f766e;\n}\n\n.scout-lexicon-chip[data-category="staff"] {\n  border-color: #eedbbb;\n  background: #fcf6ec;\n  color: #92400e;\n}\n\n.scout-lexicon-chip[data-category="tags"] {\n  border-color: #dfd8f6;\n  background: #f6f3fd;\n  color: #5b21b6;\n}\n\n.scout-lexicon-chip[data-category="dimensions"] {\n  border-color: #d8ddd8;\n  background: var(--scout-panel);\n  color: #3f4842;\n}\n\n.scout-lexicon-chip:hover {\n  filter: brightness(0.96);\n}\n\n.scout-lexicon-chip:active {\n  transform: scale(0.97);\n}\n\n.scout-lexicon-chip.is-inserted {\n  border-color: var(--scout-good);\n  background: var(--scout-good);\n  color: #fff;\n}\n\n.scout-lexicon-chip.is-copied {\n  border-color: #0f766e;\n  background: #0f766e;\n  color: #fff;\n}\n\n.scout-lexicon-more {\n  display: inline-flex;\n  margin-top: 6px;\n  padding: 0;\n  border: 0;\n  background: transparent;\n  color: var(--scout-accent);\n  font-size: 11px;\n  cursor: pointer;\n}\n\n.scout-lexicon-more:hover {\n  text-decoration: underline;\n  text-underline-offset: 2px;\n}\n\n.scout-lexicon-summary {\n  max-height: 132px;\n  overflow-y: auto;\n  padding: 8px 9px;\n  border: 1px solid var(--scout-line);\n  border-radius: 6px;\n  background: var(--scout-panel);\n  color: var(--scout-ink);\n  font-size: 11.5px;\n  line-height: 1.6;\n  white-space: pre-wrap;\n  word-break: break-word;\n  user-select: text;\n}\n\n.scout-lexicon-summary-footer {\n  display: flex;\n  align-items: center;\n  justify-content: flex-end;\n  gap: 6px;\n  margin-top: 6px;\n}\n\n.scout-lexicon-copy-btn {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  height: 25px;\n  padding: 0 9px;\n  border: 1px solid var(--scout-line);\n  border-radius: 5px;\n  background: var(--scout-panel);\n  color: var(--scout-ink);\n  font-size: 11px;\n  cursor: pointer;\n  transition: border-color 120ms ease, background-color 120ms ease, color 120ms ease;\n}\n\n.scout-lexicon-copy-btn .lucide {\n  width: 11.5px;\n  height: 11.5px;\n}\n\n.scout-lexicon-copy-btn:hover:not(:disabled) {\n  border-color: #0f766e;\n  background: #f0fdfa;\n  color: #0f766e;\n}\n\n.scout-lexicon-copy-btn.is-copied {\n  border-color: #0f766e;\n  background: #0f766e;\n  color: #fff;\n}\n\n.scout-lexicon-copy-btn:disabled {\n  cursor: not-allowed;\n  opacity: 0.5;\n}\n\n.scout-lexicon-empty {\n  padding: 8px 4px;\n  color: var(--scout-muted);\n  font-size: 11px;\n  text-align: center;\n}\n\n.scout-lexicon-hint {\n  margin-top: 6px;\n  padding-top: 5px;\n  border-top: 1px dashed var(--scout-line);\n  color: var(--scout-muted);\n  font-size: 10px;\n  line-height: 1.3;\n}\n\n.scout-lexicon-hint[hidden] {\n  display: none;\n}\n\n.scout-review-head-actions {\n  display: inline-flex;\n  align-items: center;\n  gap: 5px;\n}\n\n.scout-ai-review-toggle[hidden] {\n  display: none;\n}\n\n.scout-ai-review-toggle.is-loading .lucide:first-child {\n  animation: scout-spin 1.1s linear infinite;\n}\n\n.scout-ai-review-dot {\n  width: 5px;\n  height: 5px;\n  border-radius: 999px;\n  background: var(--scout-accent);\n  flex: 0 0 auto;\n}\n\n.scout-ai-review-dot[hidden] {\n  display: none;\n}\n\n.scout-ai-review-dot.is-loading {\n  opacity: 0.55;\n  animation: scout-ai-pulse 1s ease-in-out infinite;\n}\n\n@keyframes scout-ai-pulse {\n  0%, 100% { opacity: 0.35; }\n  50% { opacity: 1; }\n}\n\n.scout-ai-review {\n  display: flex;\n  flex-direction: column;\n  gap: 7px;\n}\n\n.scout-ai-review-head {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 6px;\n  padding-bottom: 6px;\n  border-bottom: 1px solid var(--scout-line);\n}\n\n.scout-ai-review-context-bar {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  flex-wrap: wrap;\n  gap: 6px 10px;\n  padding: 5px 8px;\n  border-radius: 8px;\n  background: color-mix(in srgb, var(--scout-surface-muted, rgba(127, 127, 127, 0.08)) 85%, transparent);\n  border: 1px solid var(--scout-line);\n  font-size: 11px;\n  color: var(--scout-muted);\n}\n\n.scout-ai-review-context-bar[hidden] {\n  display: none;\n}\n\n.scout-ai-review-context-toggles {\n  display: inline-flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 8px;\n}\n\n.scout-ai-review-context-label {\n  font-weight: 600;\n  color: var(--scout-muted);\n}\n\n.scout-ai-review-context-check {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  cursor: pointer;\n  color: var(--scout-text);\n  user-select: none;\n}\n\n.scout-ai-review-context-check input {\n  margin: 0;\n  width: 13px;\n  height: 13px;\n  accent-color: var(--scout-accent);\n  cursor: pointer;\n}\n\n.scout-ai-review-context-hint {\n  font-size: 10.5px;\n  color: var(--scout-muted);\n  opacity: 0.85;\n}\n\n.scout-ai-review-context-hint[hidden] {\n  display: none;\n}\n\n.scout-ai-review-context-limit {\n  appearance: none;\n  border: 0;\n  background: transparent;\n  padding: 1px 4px;\n  border-radius: 4px;\n  font: inherit;\n  font-size: 10.5px;\n  color: var(--scout-muted);\n  cursor: pointer;\n  text-decoration: underline dotted;\n  text-underline-offset: 2px;\n}\n\n.scout-ai-review-context-limit:hover {\n  color: var(--scout-accent);\n}\n\n.scout-ai-review-tabs {\n  padding-bottom: 0;\n  border-bottom: 0;\n}\n\n.scout-ai-review-tools {\n  display: inline-flex;\n  align-items: center;\n  gap: 4px;\n  flex: 0 0 auto;\n}\n\n.scout-ai-review-undo {\n  display: flex;\n  align-items: center;\n  justify-content: space-between;\n  gap: 6px;\n  padding: 5px 7px;\n  border: 1px solid #c5d3f6;\n  border-radius: 6px;\n  background: var(--scout-accent-soft);\n  color: var(--scout-text);\n  font-size: 11px;\n}\n\n.scout-ai-review-undo[hidden] {\n  display: none;\n}\n\n.scout-ai-review-undo-actions {\n  display: inline-flex;\n  align-items: center;\n  gap: 3px;\n}\n\n.scout-ai-review-dismiss {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  width: 20px;\n  height: 20px;\n  padding: 0;\n  border: 0;\n  border-radius: 4px;\n  background: transparent;\n  color: var(--scout-muted);\n  cursor: pointer;\n}\n\n.scout-ai-review-dismiss:hover {\n  background: rgba(15, 23, 42, 0.06);\n  color: var(--scout-text);\n}\n\n.scout-ai-review-dismiss .lucide {\n  width: 12px;\n  height: 12px;\n}\n\n.scout-ai-review-polish-controls {\n  display: flex;\n  flex-direction: column;\n  gap: 5px;\n}\n\n.scout-ai-review-polish-controls[hidden] {\n  display: none;\n}\n\n.scout-ai-review-polish-bar {\n  display: flex;\n  align-items: center;\n  gap: 5px;\n}\n\n.scout-ai-review-tweak-input {\n  flex: 1 1 auto;\n  min-width: 0;\n  padding: 5px 8px;\n  border: 1px solid var(--scout-line);\n  border-radius: 6px;\n  background: var(--scout-panel);\n  color: var(--scout-text);\n  font-size: 11.5px;\n  font-family: inherit;\n  outline: none;\n}\n\n.scout-ai-review-tweak-input:focus {\n  border-color: var(--scout-accent);\n}\n\n.scout-ai-review-tweaks {\n  display: flex;\n  flex-wrap: wrap;\n  gap: 4px;\n}\n\n.scout-ai-review-tweak-chip {\n  padding: 2px 7px;\n  border: 1px solid var(--scout-line);\n  border-radius: 999px;\n  background: var(--scout-panel);\n  color: var(--scout-muted);\n  font-size: 10.5px;\n  line-height: 1.4;\n  cursor: pointer;\n  transition: border-color 120ms ease, background-color 120ms ease, color 120ms ease;\n}\n\n.scout-ai-review-tweak-chip:hover,\n.scout-ai-review-tweak-chip.is-active {\n  border-color: #b7caf7;\n  background: var(--scout-accent-soft);\n  color: var(--scout-accent);\n}\n\n.scout-ai-review-body {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.scout-ai-review-status {\n  padding: 8px 4px;\n  color: var(--scout-muted);\n  font-size: 11.5px;\n  line-height: 1.5;\n  text-align: center;\n}\n\n.scout-ai-review-empty {\n  display: flex;\n  flex-direction: column;\n  align-items: flex-start;\n  gap: 6px;\n  padding: 7px 8px;\n  border: 1px dashed var(--scout-line);\n  border-radius: 6px;\n  background: var(--scout-panel);\n  color: var(--scout-muted);\n  font-size: 11.5px;\n  line-height: 1.5;\n}\n\n.scout-ai-review-empty p {\n  margin: 0;\n}\n\n.scout-ai-review-empty.is-error {\n  border-color: #f3c6c6;\n  color: #b42318;\n  background: #fff7f7;\n}\n\n.scout-ai-review-summary {\n  display: flex;\n  align-items: flex-start;\n  justify-content: space-between;\n  gap: 6px;\n  padding: 6px 8px;\n  border: 1px solid #d5e0fa;\n  border-radius: 6px;\n  background: var(--scout-accent-soft);\n  color: var(--scout-text);\n  font-size: 11.5px;\n  line-height: 1.45;\n}\n\n.scout-ai-review-summary-copy {\n  display: flex;\n  align-items: baseline;\n  gap: 5px;\n  min-width: 0;\n  word-break: break-word;\n}\n\n.scout-ai-review-summary-label {\n  flex: 0 0 auto;\n  padding: 0 5px;\n  border-radius: 4px;\n  background: var(--scout-panel);\n  color: var(--scout-accent);\n  font-size: 10.5px;\n  font-weight: 600;\n}\n\n.scout-ai-review-list {\n  display: flex;\n  flex-direction: column;\n  gap: 6px;\n}\n\n.scout-ai-review-card {\n  display: flex;\n  flex-direction: column;\n  gap: 5px;\n  padding: 7px 8px;\n  border: 1px solid var(--scout-line);\n  border-radius: 6px;\n  background: var(--scout-panel);\n}\n\n.scout-ai-review-card-head {\n  display: flex;\n  align-items: center;\n  flex-wrap: wrap;\n  gap: 5px;\n}\n\n.scout-ai-review-tag {\n  padding: 1px 6px;\n  border-radius: 4px;\n  background: var(--scout-bg);\n  border: 1px solid var(--scout-line);\n  color: var(--scout-muted);\n  font-size: 10.5px;\n  font-weight: 500;\n  line-height: 1.4;\n}\n\n.scout-ai-review-note {\n  color: var(--scout-muted);\n  font-size: 10.5px;\n  line-height: 1.4;\n}\n\n.scout-ai-review-text {\n  margin: 0;\n  color: var(--scout-text);\n  font-size: 12px;\n  line-height: 1.55;\n  white-space: pre-wrap;\n  word-break: break-word;\n}\n\n.scout-ai-review-card-actions {\n  display: flex;\n  align-items: center;\n  gap: 5px;\n}\n\n.scout-ai-review-btn {\n  display: inline-flex;\n  align-items: center;\n  justify-content: center;\n  gap: 3px;\n  padding: 3px 8px;\n  border: 1px solid var(--scout-line);\n  border-radius: 5px;\n  background: var(--scout-panel);\n  color: var(--scout-text);\n  font-size: 11px;\n  font-family: inherit;\n  line-height: 1.35;\n  cursor: pointer;\n  flex: 0 0 auto;\n  transition: border-color 120ms ease, background-color 120ms ease, color 120ms ease;\n}\n\n.scout-ai-review-btn .lucide {\n  width: 11px;\n  height: 11px;\n}\n\n.scout-ai-review-btn:hover:not(:disabled) {\n  border-color: #c5d3f6;\n  background: var(--scout-accent-soft);\n  color: var(--scout-accent);\n}\n\n.scout-ai-review-btn-primary {\n  border-color: var(--scout-accent);\n  background: var(--scout-accent);\n  color: #fff;\n}\n\n.scout-ai-review-btn-primary:hover:not(:disabled) {\n  border-color: var(--scout-accent);\n  background: var(--scout-accent);\n  color: #fff;\n  filter: brightness(0.95);\n}\n\n.scout-ai-review-btn-ghost {\n  border-color: transparent;\n  background: transparent;\n  color: var(--scout-muted);\n  padding: 2px 5px;\n}\n\n.scout-ai-review-btn-ghost:hover:not(:disabled) {\n  border-color: transparent;\n  background: rgba(15, 23, 42, 0.05);\n  color: var(--scout-text);\n}\n\n.scout-ai-review-btn.is-copied {\n  color: #0f766e;\n}\n\n.scout-ai-review-btn:disabled {\n  cursor: not-allowed;\n  opacity: 0.55;\n}\n\n.scout-ai-review-meta {\n  color: var(--scout-muted);\n  font-size: 10.5px;\n  line-height: 1.3;\n  text-align: right;\n}\n\n.scout-field-grid-3 {\n  grid-template-columns: repeat(3, minmax(0, 1fr));\n}\n';

  // src/ui/panel.js
  var WATCHING_SHELF_CACHE_KEY = "bangumi-scout.watching-shelf.v1";
  var WATCHING_SHELF_CACHE_TTL_MS = 2 * 60 * 1e3;
  function readStorageRaw(key, fallback = "") {
    if (typeof GM_getValue === "function") {
      return GM_getValue(key, fallback);
    }
    try {
      return localStorage.getItem(key) ?? fallback;
    } catch {
      return fallback;
    }
  }
  function writeStorageRaw(key, value) {
    if (typeof GM_setValue === "function") {
      GM_setValue(key, value);
      return;
    }
    try {
      localStorage.setItem(key, value);
    } catch {
    }
  }
  function watchingRecordToItem(record) {
    const sites = {};
    const ext = record?.externalIds ?? {};
    if (ext.bangumi) {
      sites.bangumi = String(ext.bangumi);
    }
    if (ext.bilibiliSeason) {
      sites.bilibili = String(ext.bilibiliSeason);
    }
    if (ext.bilibiliMedia) {
      sites.bilibiliMedia = String(ext.bilibiliMedia);
    }
    if (ext.anilist) {
      sites.anilist = String(ext.anilist);
    }
    if (ext.mal) {
      sites.mal = String(ext.mal);
    }
    const matchedTitle = String(record?.matchedTitle ?? record?.match?.matchedTitle ?? "").trim();
    const displayTitle = String(record?.title ?? "").trim() || matchedTitle;
    const names = [...new Set([displayTitle, matchedTitle].filter(Boolean))];
    return {
      id: String(record.id),
      title: matchedTitle || displayTitle,
      titleTranslate: displayTitle ? { "zh-Hans": [displayTitle] } : {},
      names,
      coverUrl: normalizeCoverUrl(record?.coverUrl),
      sites,
      season: record?.season ?? null,
      begin: record?.season?.begin ?? "",
      end: record?.season?.end ?? "",
      year: record?.season?.year ?? null,
      type: "tv"
    };
  }
  function watchingRecordMatchesItem(record, targetId, item = null) {
    const cleanedTarget = String(targetId ?? "").trim();
    if (cleanedTarget && String(record?.id ?? "") === cleanedTarget) {
      return true;
    }
    const ext = record?.externalIds ?? {};
    const sites = item?.sites ?? {};
    if (ext.bangumi && sites.bangumi && String(ext.bangumi) === String(sites.bangumi)) {
      return true;
    }
    if (ext.bilibiliSeason && sites.bilibili && String(ext.bilibiliSeason) === String(sites.bilibili)) {
      return true;
    }
    if (ext.anilist && sites.anilist && String(ext.anilist) === String(sites.anilist)) {
      return true;
    }
    if (ext.mal && sites.mal && String(ext.mal) === String(sites.mal)) {
      return true;
    }
    return false;
  }
  var TYPE_LABELS = {
    tv: "TV",
    web: "WEB",
    movie: "剧场版",
    ova: "OVA",
    oad: "OAD",
    music: "音乐",
    unknown: "番剧"
  };
  var SOURCE_LABELS2 = {
    "regex:json-ld": "结构化数据",
    "regex:site-title": "站点标题",
    "regex:open-graph": "Open Graph",
    "regex:heading": "页面标题",
    "regex:document-title": "网页标题",
    "regex:summary-mention": "简介提及",
    "regex:comment-mention": "评论提及",
    "regex:page-mention": "页面提及",
    "regex:breadcrumb": "面包屑",
    "regex:fallback": "备用标题",
    "bilibili:media-id": "B站 ID",
    "bilibili:pgc-api": "B站接口",
    "bilibili:title": "B站标题",
    deepseek: "DeepSeek"
  };
  function sourceLabel(source) {
    return SOURCE_LABELS2[source] ?? String(source ?? "页面线索");
  }
  function itemDisplayTitle2(item) {
    const chineseName = item?.names?.find(
      (name) => /[\u3400-\u9fff]/u.test(String(name ?? ""))
    );
    return item?.displayTitle || chineseName || item?.title || "";
  }
  function element(tag, options = {}, children = []) {
    const node = document.createElement(tag);
    if (options.className) {
      node.className = options.className;
    }
    if (options.text !== void 0) {
      node.textContent = String(options.text);
    }
    for (const [key, value] of Object.entries(options.attrs ?? {})) {
      if (value !== void 0 && value !== null) {
        node.setAttribute(key, String(value));
      }
    }
    for (const [key, value] of Object.entries(options.dataset ?? {})) {
      node.dataset[key] = String(value);
    }
    for (const property of [
      "type",
      "name",
      "value",
      "placeholder",
      "checked",
      "disabled",
      "autocomplete",
      "min",
      "max",
      "step",
      "rows",
      "maxLength"
    ]) {
      if (options[property] !== void 0) {
        node[property] = options[property];
      }
    }
    for (const [event, handler] of Object.entries(options.on ?? {})) {
      node.addEventListener(event, handler);
    }
    for (const child of children) {
      if (child === null || child === void 0) {
        continue;
      }
      node.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return node;
  }
  function icon(iconNode, className = "") {
    const node = createElement$1(iconNode);
    node.classList.add("lucide");
    if (className) {
      node.classList.add(className);
    }
    node.setAttribute("aria-hidden", "true");
    return node;
  }
  function iconButton(label, iconNode, handler, className = "scout-icon-button") {
    return element(
      "button",
      {
        className,
        attrs: {
          type: "button",
          title: label,
          "aria-label": label
        },
        on: { click: handler }
      },
      [icon(iconNode)]
    );
  }
  function button(label, iconNode, handler, options = {}) {
    const node = element(
      "button",
      {
        className: "scout-button",
        dataset: options.variant ? { variant: options.variant } : {},
        attrs: { type: options.type ?? "button" },
        disabled: options.disabled,
        on: { click: handler }
      },
      [iconNode ? icon(iconNode) : null, label]
    );
    if (options.iconRef) {
      options.iconRef.current = node.querySelector(".lucide");
    }
    return node;
  }
  function formatConfidence(value) {
    return `${Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 100)}%`;
  }
  function clampNumber2(value, min, max) {
    return Math.min(max, Math.max(min, value));
  }
  function recordTimestamp(record) {
    const timestamp2 = Date.parse(String(record?.updatedAt ?? ""));
    return Number.isFinite(timestamp2) ? timestamp2 : 0;
  }
  function hasRecordContent(record) {
    const rating = record?.rating;
    return rating !== null && rating !== void 0 && rating !== "" && Number.isFinite(Number(rating)) && Number(rating) >= 0 || Boolean(String(record?.review ?? "").trim()) || sanitizeWatchedEpisode(record?.watchedEpisode, null) !== null;
  }
  function formatRecordTime(value) {
    const timestamp2 = Date.parse(String(value ?? ""));
    if (!Number.isFinite(timestamp2)) {
      return "";
    }
    return new Date(timestamp2).toLocaleString("zh-CN", {
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit"
    });
  }
  function confidenceTone(value) {
    if (value >= 0.72) {
      return "good";
    }
    if (value >= 0.45) {
      return "warn";
    }
    return "bad";
  }
  function stateTone(status) {
    if (status === INDEX_STATES.READY || status === INDEX_STATES.LOADING || status === INDEX_STATES.CHECKING || status === INDEX_STATES.UPDATING) {
      if (status === INDEX_STATES.READY) {
        return "good";
      }
      return "warn";
    }
    if (status === INDEX_STATES.ERROR) {
      return "bad";
    }
    return "none";
  }
  function option(value, label, selected) {
    return element("option", { value, text: label, checked: selected });
  }
  function feedbackIcon(tone) {
    if (tone === "success") {
      return CircleCheck;
    }
    if (tone === "error") {
      return CircleAlert;
    }
    if (tone === "warning") {
      return CircleHelp;
    }
    if (tone === "progress") {
      return LoaderCircle;
    }
    return Info;
  }
  var ScoutPanel = class {
    constructor(options) {
      this.settingsStore = options.settingsStore;
      this.indexService = options.indexService;
      this.recognizer = options.recognizer;
      this.personalRecordStore = options.personalRecordStore;
      this.recognitionCache = options.recognitionCache;
      this.coverResolver = options.coverResolver;
      this.episodeCountResolver = options.episodeCountResolver;
      this.mangaSourceResolver = options.mangaSourceResolver;
      this.reviewLexiconResolver = options.reviewLexiconResolver;
      this.reviewAiService = options.reviewAiService ?? createReviewAiService();
      this.githubRecords = options.githubRecords;
      this.siteMode = options.siteMode === SITE_MODES.PASSIVE ? SITE_MODES.PASSIVE : SITE_MODES.FLOATING;
      this.onOpen = options.onOpen;
      this.onRecognize = options.onRecognize;
      this.onSettingsSaved = options.onSettingsSaved;
      this.onUpdateIndex = options.onUpdateIndex;
      this.onClearIndex = options.onClearIndex;
      this.onScanCards = options.onScanCards;
      this.indexState = this.indexService.getState();
      this.currentResult = null;
      this.selectedResult = null;
      this.recordItem = null;
      this.recognitionDraftPageUrl = null;
      this.recognitionDraftCrossPage = false;
      this.autoRestoredDraft = false;
      this.watchingOverviewRecords = [];
      this.watchingOverviewPage = 0;
      this.watchingOverviewFilter = WATCHING_SHELF_FILTERS.ALL;
      this.watchingOverviewLoading = false;
      this.watchingOverviewRequestId = 0;
      this.watchingCopyTimers = /* @__PURE__ */ new WeakMap();
      this.watchingCompletingIds = /* @__PURE__ */ new Set();
      this.pendingWatchingSeed = null;
      this.reviewSelectionRange = null;
      this.reviewLexiconOpen = false;
      this.reviewLexiconTab = "all";
      this.reviewLexiconFilter = "";
      this.reviewLexiconExpanded = /* @__PURE__ */ new Set();
      this.reviewLexiconLoading = false;
      this.reviewLexiconError = false;
      this.reviewLexiconPartial = false;
      this.reviewLexiconItemId = null;
      this.reviewLexiconData = null;
      this.reviewLexiconRequestId = 0;
      this.reviewLexiconFlashTimers = /* @__PURE__ */ new WeakMap();
      this.reviewAiOpen = false;
      this.reviewAiMode = REVIEW_AI_MODES.SUGGEST;
      this.reviewAiModeTouchedItemId = null;
      this.reviewAiItemId = null;
      this.reviewAiSuggestLoading = false;
      this.reviewAiSuggestError = "";
      this.reviewAiSuggestData = null;
      this.reviewAiSuggestFromCache = false;
      this.reviewAiSuggestContextMeta = null;
      this.reviewAiSuggestKey = null;
      this.reviewAiSuggestRequestId = 0;
      this.reviewAiAutoTriggeredItemId = null;
      this.reviewAiPolishLoading = false;
      this.reviewAiPolishError = "";
      this.reviewAiPolishData = null;
      this.reviewAiPolishContextMeta = null;
      this.reviewAiPolishTweak = "";
      this.reviewAiPolishRequestId = 0;
      this.reviewAiUndoValue = null;
      this.reviewAiCopyTimers = /* @__PURE__ */ new WeakMap();
      this.recordRemoteLoadInFlight = false;
      this.recordRating = null;
      this.recordMode = WATCH_MODES.ARCHIVED;
      this.recordModeSource = "auto";
      this.recordInferredMode = WATCH_MODES.ARCHIVED;
      this.recordInferredReason = "";
      this.recordWatchedEpisode = null;
      this.recordTotalEpisodes = null;
      this.recordTotalEpisodesSource = "idle";
      this.recordAiredEpisodes = null;
      this.recordAiredEpisodesSource = "idle";
      this.recordEpisodesCompleted = false;
      this.pendingCatchUpToLatest = false;
      this.episodeLatestIconState = "latest";
      this.episodePickerOpen = false;
      this.episodePickerPage = 0;
      this.episodeLoadRequestId = 0;
      this.recordRemoteSource = null;
      this.recordDirty = false;
      this.recordRemoteRecord = null;
      this.pendingGithubSave = null;
      this.pendingDeleteRecordId = null;
      this.draftSaveTimer = null;
      this.recordLoadRequestId = 0;
      this.recordSaving = false;
      this.recordDeleting = false;
      this.githubConnectionChecking = false;
      this.githubTemplateChecking = false;
      this.githubConnectionChecked = false;
      this.githubLastSyncedAt = "";
      this.manualSearchRows = [];
      this.candidateCollapsed = false;
      this.batchCards = [];
      this.batchRenderTimer = null;
      this.batchProgressRenderTimer = null;
      this.batchScanRequestId = 0;
      this.batchSelectedIds = /* @__PURE__ */ new Set();
      this.batchVisibleLimit = 50;
      this.batchLoading = false;
      this.batchImporting = false;
      this.batchMessage = "";
      this.batchMessageTone = "";
      this.batchDiagnostics = [];
      this.batchTotal = 0;
      this.batchProgress = null;
      this.pageKind = "generic";
      this.presentationPageKind = null;
      this.coverRequestId = 0;
      this.mangaRequestId = 0;
      this.currentMangaInfo = null;
      this.currentMangaItem = null;
      this.mangaCopyTimer = null;
      this.busy = false;
      this.searchTimer = null;
      this.dragState = null;
      this.resizeState = null;
      this.launcherDragState = null;
      this.suppressLauncherClick = false;
      this.dockedSide = null;
      this.panelHasCustomPosition = false;
      this.launcherDockPinnedBottom = false;
      this.playerFullscreenObserver = null;
      this.observedFullscreenPlayer = null;
      this.playerLookupObserver = null;
      this.fullscreenHidden = false;
      const initialUi = this.settingsStore.get().ui;
      this.panelWidth = initialUi.panelWidth;
      this.panelHeight = initialUi.panelHeight;
      this.currentCoverUrl = null;
    }
    mount() {
      const existing = document.getElementById("bangumi-scout-host");
      if (existing) {
        this.host = existing;
        this.shadow = existing.shadowRoot;
        return;
      }
      this.host = element("div", { attrs: { id: "bangumi-scout-host" } });
      this.shadow = this.host.attachShadow({ mode: "open" });
      this.shadow.append(element("style", { text: panel_default }));
      this.launcherDot = element("span", {
        className: "scout-launcher-dot",
        dataset: { tone: "none" }
      });
      this.launcherLabel = element("span", {
        className: "scout-launcher-label",
        text: "番剧"
      });
      this.launcherIconNode = icon(ScanSearch);
      this.launcher = element(
        "button",
        {
          className: "scout-launcher",
          attrs: {
            type: "button",
            title: "Bangumi Scout",
            "aria-label": "打开 Bangumi Scout",
            "aria-expanded": "false"
          },
          on: {
            click: () => {
              if (this.suppressLauncherClick) {
                this.suppressLauncherClick = false;
                return;
              }
              this.toggle();
            },
            pointerdown: (event) => this.startLauncherDrag(event),
            pointermove: (event) => this.moveLauncher(event),
            pointerup: (event) => this.finishLauncherDrag(event),
            pointercancel: (event) => this.finishLauncherDrag(event)
          }
        },
        [this.launcherIconNode, this.launcherLabel, this.launcherDot]
      );
      this.panelStatus = element("p", {
        className: "scout-brand-state",
        text: "本地索引准备中"
      });
      this.recognitionView = this.buildRecognitionView();
      this.panelBody = element("div", { className: "scout-body" }, [
        this.recognitionView
      ]);
      this.settingsView = null;
      this.settingsBody = element("div", { className: "scout-body" });
      this.brandIconNode = icon(ScanSearch);
      this.panelBrandMark = element(
        "div",
        { className: "scout-brand-mark" },
        [this.brandIconNode]
      );
      this.brandTitle = element("h1", {
        className: "scout-brand-title",
        text: "Bangumi Scout"
      });
      this.panelHeader = element(
        "header",
        {
          className: "scout-header scout-panel-header",
          attrs: { title: "拖动面板" },
          on: {
            pointerdown: (event) => this.startPanelDrag(event),
            pointermove: (event) => this.movePanel(event),
            pointerup: (event) => this.finishPanelDrag(event),
            pointercancel: (event) => this.finishPanelDrag(event)
          }
        },
        [
          this.panelBrandMark,
          element("div", { className: "scout-brand" }, [
            this.brandTitle,
            this.panelStatus
          ]),
          element(
            "span",
            {
              className: "scout-drag-indicator",
              attrs: { "aria-hidden": "true" }
            },
            [icon(GripHorizontal)]
          ),
          iconButton(
            "隐藏到侧边栏",
            PanelRightClose,
            () => this.hideToSide(),
            "scout-icon-button scout-dock-button"
          ),
          iconButton("关闭", X, () => this.close())
        ]
      );
      this.panel = element(
        "section",
        {
          className: "scout-panel",
          attrs: {
            hidden: "",
            "aria-label": "Bangumi Scout 番剧识别"
          }
        },
        [
          this.panelHeader,
          this.panelBody,
          element("button", {
            className: "scout-resize-handle",
            attrs: {
              type: "button",
              title: "拖拽调整面板大小",
              "aria-label": "拖拽调整面板大小"
            },
            on: {
              pointerdown: (event) => this.startPanelResize(event),
              pointermove: (event) => this.movePanelResize(event),
              pointerup: (event) => this.finishPanelResize(event),
              pointercancel: (event) => this.finishPanelResize(event)
            }
          })
        ]
      );
      this.settingsWindowStatus = element("p", {
        className: "scout-brand-state",
        text: "脚本设置"
      });
      this.settingsWindow = element(
        "section",
        {
          className: "scout-settings-window",
          attrs: {
            hidden: "",
            role: "dialog",
            "aria-modal": "true",
            "aria-label": "Bangumi Scout 设置"
          }
        },
        [
          element("header", { className: "scout-header" }, [
            element("div", { className: "scout-brand-mark" }, [icon(Settings2)]),
            element("div", { className: "scout-brand" }, [
              element("h2", {
                className: "scout-brand-title",
                text: "Bangumi Scout 设置"
              }),
              this.settingsWindowStatus
            ]),
            iconButton("关闭设置", X, () => this.closeSettings())
          ]),
          this.settingsBody
        ]
      );
      this.settingsBackdrop = element("div", {
        className: "scout-settings-backdrop",
        attrs: { hidden: "" },
        on: { click: () => this.closeSettings() }
      });
      this.coverViewerImage = element("img", {
        className: "scout-cover-viewer-image",
        attrs: { alt: "番剧封面大图" }
      });
      this.coverViewerTitle = element("p", {
        className: "scout-cover-viewer-title"
      });
      this.coverViewer = element(
        "div",
        {
          className: "scout-cover-viewer",
          attrs: {
            hidden: "",
            role: "dialog",
            "aria-modal": "true",
            "aria-label": "番剧封面大图"
          },
          on: {
            click: (event) => {
              if (event.target === this.coverViewer) {
                this.closeCoverViewer();
              }
            }
          }
        },
        [
          iconButton("关闭封面大图", X, () => this.closeCoverViewer(), "scout-cover-viewer-close"),
          this.coverViewerImage,
          this.coverViewerTitle
        ]
      );
      this.root = element("div", { className: "scout-root" }, [
        this.settingsBackdrop,
        this.settingsWindow,
        this.coverViewer,
        this.panel,
        this.launcher
      ]);
      this.shadow.append(this.root);
      document.documentElement.append(this.host);
      for (const eventName of ["keydown", "keypress", "keyup"]) {
        this.host.addEventListener(
          eventName,
          (event) => {
            event.stopPropagation();
          },
          true
        );
      }
      this.updatePagePresentation();
      this.applySiteMode();
      this.applyPanelSize(this.panelWidth, this.panelHeight);
      this.shadow.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          if (!this.coverViewer.hidden) {
            this.closeCoverViewer();
          } else if (!this.settingsWindow.hidden) {
            this.closeSettings();
          } else if (this.deleteConfirm && !this.deleteConfirm.hidden) {
            this.cancelDeleteArchivedConfirm();
          } else if (!this.panel.hidden) {
            this.close();
          }
        }
      });
      this.setIndexState(this.indexState);
      window.addEventListener("resize", () => this.handleViewportResize());
      this.handleDocumentPointerDown = (event) => {
        const path = event.composedPath?.() ?? [];
        if (path.includes(this.host) || this.host.contains(event.target)) {
          return;
        }
        this.collapseOpenUi();
      };
      document.addEventListener("pointerdown", this.handleDocumentPointerDown, true);
      window.addEventListener("blur", () => this.collapseOpenUi());
      document.addEventListener("visibilitychange", () => {
        if (document.visibilityState === "hidden") {
          this.collapseOpenUi();
        }
      });
      this.handleFullscreenChange = () => this.syncFullscreenState();
      document.addEventListener("fullscreenchange", this.handleFullscreenChange);
      document.addEventListener(
        "webkitfullscreenchange",
        this.handleFullscreenChange
      );
      this.observePlayerFullscreenState();
      this.syncFullscreenState();
    }
    applySiteMode() {
      this.root.dataset.siteMode = this.siteMode;
      this.launcher.dataset.siteMode = this.siteMode;
      this.panel.dataset.siteMode = this.siteMode;
      if (this.siteMode !== SITE_MODES.PASSIVE) {
        return;
      }
      this.dockedSide = "right";
      requestAnimationFrame(() => {
        this.applyLauncherDock("right", 0, 64, true);
      });
    }
    isFullscreenActive() {
      if (document.fullscreenElement ?? document.webkitFullscreenElement) {
        return true;
      }
      const player = this.observedFullscreenPlayer;
      const screen = String(player?.dataset?.screen ?? "").toLowerCase();
      return screen === "full" || screen === "web";
    }
    observePlayerFullscreenState() {
      const bilibiliHost = /(^|\.)bilibili\.com$/iu.test(location.hostname);
      if (!bilibiliHost) {
        return;
      }
      const player = document.querySelector(".bpx-player-container");
      if (!player) {
        if (!this.playerLookupObserver && document.body) {
          this.playerLookupObserver = new MutationObserver(() => {
            const nextPlayer = document.querySelector(".bpx-player-container");
            if (!nextPlayer) {
              return;
            }
            this.playerLookupObserver?.disconnect();
            this.playerLookupObserver = null;
            this.observedFullscreenPlayer = nextPlayer;
            if (!this.playerFullscreenObserver) {
              this.playerFullscreenObserver = new MutationObserver(() => {
                this.syncFullscreenState();
              });
            }
            this.playerFullscreenObserver.observe(nextPlayer, {
              attributes: true,
              attributeFilter: ["class", "data-screen"]
            });
            this.syncFullscreenState();
          });
          this.playerLookupObserver.observe(document.body, {
            childList: true,
            subtree: true
          });
        }
        return;
      }
      if (player === this.observedFullscreenPlayer) {
        this.syncFullscreenState();
        return;
      }
      this.observedFullscreenPlayer = player;
      if (!this.playerFullscreenObserver) {
        this.playerFullscreenObserver = new MutationObserver(() => {
          this.syncFullscreenState();
        });
      }
      this.playerFullscreenObserver.disconnect();
      this.playerFullscreenObserver.observe(player, {
        attributes: true,
        attributeFilter: ["class", "data-screen"]
      });
      this.syncFullscreenState();
    }
    syncFullscreenState() {
      const hidden = this.isFullscreenActive();
      if (hidden === this.fullscreenHidden) {
        return;
      }
      this.fullscreenHidden = hidden;
      if (hidden) {
        this.collapseOpenUi();
        this.host.style.setProperty("display", "none", "important");
      } else {
        this.host.style.removeProperty("display");
      }
    }
    collapseOpenUi() {
      const hasOpenUi = !this.panel.hidden || !this.settingsWindow.hidden || !this.coverViewer.hidden;
      if (!hasOpenUi) {
        return;
      }
      this.coverViewer.hidden = true;
      this.coverViewerImage.removeAttribute("src");
      this.settingsBackdrop.hidden = true;
      this.settingsWindow.hidden = true;
      this.close();
    }
    updatePagePresentation() {
      let pageKind = "generic";
      try {
        pageKind = detectPageKind(new URL(location.href));
      } catch {
      }
      this.pageKind = pageKind;
      if (this.host) {
        this.observePlayerFullscreenState();
      }
      if (pageKind === this.presentationPageKind) {
        return;
      }
      this.presentationPageKind = pageKind;
      const followPage = pageKind === "bilibili-follow";
      const nextIcon = followPage ? List : ScanSearch;
      const refreshIconNode = (node) => {
        const replacement = icon(nextIcon);
        replacement.dataset.icon = followPage ? "list" : "scan-search";
        node.replaceWith(replacement);
        return replacement;
      };
      this.launcherIconNode = refreshIconNode(this.launcherIconNode);
      this.brandIconNode = refreshIconNode(this.brandIconNode);
      this.root.dataset.pageKind = pageKind;
      this.panel.dataset.pageKind = pageKind;
      this.launcher.dataset.pageKind = pageKind;
      this.launcherLabel.textContent = followPage ? "追番" : "番剧";
      this.launcher.title = followPage ? "打开 B 站追番批量导入" : "打开 Bangumi Scout";
      this.launcher.setAttribute(
        "aria-label",
        followPage ? "打开 B 站追番批量导入" : "打开 Bangumi Scout"
      );
      this.brandTitle.textContent = followPage ? "Bangumi Scout · 追番" : "Bangumi Scout";
    }
    buildRecognitionView() {
      this.resultBadge = element("span", {
        className: "scout-confidence",
        text: "等待识别",
        dataset: { tone: "none" }
      });
      this.resultTitle = element("h2", {
        className: "scout-title",
        text: "尚未识别"
      });
      this.resultSubtitle = element("p", {
        className: "scout-subtitle",
        text: "点击入口或“重新识别”读取当前页面。"
      });
      this.evidenceStrip = element("div", { className: "scout-evidence" });
      this.coverImage = element("img", {
        className: "scout-cover-image",
        attrs: {
          alt: "番剧封面",
          loading: "eager",
          decoding: "async",
          referrerpolicy: "no-referrer"
        },
        on: {
          error: () => {
            if (this.coverImage.getAttribute("src")) {
              this.setSelectedCover(null);
            }
          }
        }
      });
      this.coverFrame = element(
        "button",
        {
          className: "scout-cover",
          attrs: {
            type: "button",
            hidden: "",
            title: "查看封面大图",
            "aria-label": "查看封面大图"
          },
          on: { click: () => this.openCoverViewer() }
        },
        [this.coverImage]
      );
      this.rescanIcon = icon(RefreshCw);
      this.rescanButton = button(
        "识别当前页",
        null,
        () => this.onRecognize({
          source: "manual",
          ignoreRecognitionCache: true
        }),
        { variant: "primary" }
      );
      this.rescanButtonTextNode = this.rescanButton.lastChild;
      this.rescanButton.prepend(this.rescanIcon);
      this.aiButton = button(
        "AI 辅助",
        Sparkles,
        () => this.requestAi()
      );
      this.manualSearchButton = button(
        "手动搜索",
        Search,
        () => this.showManualSearch()
      );
      this.watchingBackButton = button(
        "在追列表",
        Tv,
        () => {
          this.showWatchingOverview(this.watchingOverviewRecords);
        }
      );
      this.watchingBackButton.hidden = true;
      this.resultActions = element("div", { className: "scout-actions" }, [
        this.rescanButton,
        this.aiButton,
        this.manualSearchButton,
        this.watchingBackButton
      ]);
      this.siteLink = element("a", {
        className: "scout-button",
        attrs: { target: "_blank", rel: "noreferrer" }
      }, [icon(ExternalLink), "打开 B 站"]);
      this.siteLink.hidden = true;
      this.bangumiLink = element("a", {
        className: "scout-button",
        attrs: { target: "_blank", rel: "noreferrer" }
      }, [icon(ExternalLink), "打开 Bangumi"]);
      this.bangumiLink.hidden = true;
      this.resultActions.append(this.siteLink, this.bangumiLink);
      this.mangaSourceSummary = element("span", {
        className: "scout-manga-summary"
      });
      this.mangaSourceCopyBadge = element("span", {
        className: "scout-manga-copy-hint"
      }, [icon(Copy), "复制提示词"]);
      this.mangaSourceTrigger = element(
        "button",
        {
          className: "scout-manga-trigger",
          attrs: {
            type: "button",
            title: "点击复制 AI 追漫提示词"
          },
          on: {
            click: () => {
              void this.copyCurrentMangaPrompt();
            }
          }
        },
        [
          element("span", { className: "scout-manga-label" }, [
            icon(BookOpen),
            "原作"
          ]),
          this.mangaSourceSummary,
          this.mangaSourceCopyBadge
        ]
      );
      this.mangaSourceLinks = element("span", {
        className: "scout-manga-links"
      });
      this.mangaSourceRange = element("div", {
        className: "scout-manga-range"
      });
      this.mangaSourceRange.hidden = true;
      this.mangaSourceNote = element("div", { className: "scout-manga-note" }, [
        element("div", { className: "scout-manga-main" }, [
          this.mangaSourceTrigger,
          this.mangaSourceLinks
        ]),
        this.mangaSourceRange
      ]);
      this.mangaSourceNote.hidden = true;
      this.resultList = element("div", { className: "scout-list" });
      this.resultListSection = element("section", { className: "scout-section" }, [
        element("h3", { className: "scout-section-title" }, [
          icon(List),
          "候选结果"
        ]),
        this.resultList
      ]);
      this.titleCandidateList = element("div", {
        className: "scout-suggestions"
      });
      this.titleCandidateSection = element(
        "section",
        { className: "scout-section" },
        [
          element("h3", { className: "scout-section-title" }, [
            icon(Sparkles),
            "识别线索"
          ]),
          this.titleCandidateList
        ]
      );
      this.titleCandidateSection.hidden = true;
      this.searchInput = element("input", {
        type: "search",
        placeholder: "手动搜索番剧名或别名",
        autocomplete: "off",
        attrs: { "aria-label": "手动搜索番剧" },
        on: {
          keydown: (event) => {
            if (event.key === "Enter" && !event.isComposing) {
              event.preventDefault();
              this.runManualSearch();
            }
          }
        }
      });
      this.manualSearchSubmitButton = button(
        "搜索",
        Search,
        () => this.runManualSearch(),
        { variant: "primary" }
      );
      this.manualSearchResults = element("div", {
        className: "scout-list scout-manual-results"
      });
      this.manualSearchSection = element(
        "section",
        { className: "scout-section" },
        [
          element("h3", { className: "scout-section-title" }, [
            icon(Search),
            "索引搜索"
          ]),
          element("div", { className: "scout-search" }, [
            element("div", { className: "scout-search-field" }, [
              icon(Search),
              this.searchInput
            ]),
            this.manualSearchSubmitButton
          ]),
          this.manualSearchResults
        ]
      );
      this.manualSearchSection.hidden = true;
      this.batchList = element("div", {
        className: "scout-list scout-batch-list"
      });
      this.batchTitle = element("span", { text: "追番列表" });
      this.batchSelectionSummary = element("span", {
        className: "scout-batch-summary",
        text: "已选 0 项"
      });
      this.batchStatus = element("p", {
        className: "scout-batch-status",
        attrs: { role: "status", "aria-live": "polite" }
      });
      this.batchProgressLabel = element("span", {
        className: "scout-batch-progress-label",
        text: "正在准备追番列表"
      });
      this.batchProgressValue = element("span", {
        className: "scout-batch-progress-value",
        text: "0%"
      });
      this.batchProgressFill = element("span", {
        className: "scout-batch-progress-fill"
      });
      this.batchProgressBar = element(
        "div",
        {
          className: "scout-batch-progress-bar",
          dataset: { mode: "indeterminate" }
        },
        [this.batchProgressFill]
      );
      this.batchProgressPanel = element(
        "div",
        {
          className: "scout-batch-progress",
          attrs: {
            role: "progressbar",
            "aria-label": "B 站追番导入进度",
            hidden: ""
          }
        },
        [
          element("div", { className: "scout-batch-progress-copy" }, [
            this.batchProgressLabel,
            this.batchProgressValue
          ]),
          this.batchProgressBar
        ]
      );
      this.batchActionNote = element("p", {
        className: "scout-batch-note",
        text: "新记录默认未评分、无评价；已存在的番剧会自动跳过。"
      });
      this.batchSelectAllButton = button(
        "全选可导入",
        Check,
        () => this.toggleAllBatchCards()
      );
      this.batchImportButton = button(
        "导入并同步",
        CloudDownload,
        () => this.syncSelectedBatchCards(),
        { variant: "primary", disabled: true }
      );
      this.batchImportButtonTextNode = this.batchImportButton.lastChild;
      this.batchSection = element("section", { className: "scout-section" }, [
        element("div", { className: "scout-batch-heading" }, [
          element("h3", { className: "scout-section-title" }, [
            icon(ScanSearch),
            this.batchTitle
          ]),
          this.batchSelectionSummary
        ]),
        this.batchProgressPanel,
        this.batchList,
        this.batchStatus,
        this.batchActionNote,
        element("div", { className: "scout-batch-toolbar" }, [
          this.batchSelectAllButton,
          this.batchImportButton
        ])
      ]);
      this.batchSection.hidden = true;
      this.recordItemLabel = element("span", {
        className: "scout-record-item",
        text: "先选定一个候选"
      });
      this.reselectButton = element(
        "button",
        {
          className: "scout-reselect",
          attrs: {
            type: "button",
            title: "展开候选并重新选择"
          },
          on: { click: () => this.showCandidateSelection() }
        },
        [icon(Search), "重新选择"]
      );
      this.modeArchivedButton = element(
        "button",
        {
          className: "scout-mode-option is-selected",
          dataset: { mode: WATCH_MODES.ARCHIVED },
          attrs: {
            type: "button",
            role: "radio",
            "aria-checked": "true"
          },
          on: { click: () => this.selectWatchMode(WATCH_MODES.ARCHIVED) }
        },
        ["追完归档"]
      );
      this.modeWatchingButton = element(
        "button",
        {
          className: "scout-mode-option",
          dataset: { mode: WATCH_MODES.WATCHING },
          attrs: {
            type: "button",
            role: "radio",
            "aria-checked": "false"
          },
          on: { click: () => this.selectWatchMode(WATCH_MODES.WATCHING) }
        },
        ["正在追"]
      );
      this.recordModeHint = element("span", {
        className: "scout-mode-hint",
        text: ""
      });
      this.recordModeBar = element("div", { className: "scout-mode-bar" }, [
        element(
          "div",
          {
            className: "scout-mode-switch",
            attrs: {
              role: "radiogroup",
              "aria-label": "记录状态"
            }
          },
          [this.modeArchivedButton, this.modeWatchingButton]
        ),
        this.recordModeHint
      ]);
      this.episodeRowLabel = element("span", {
        className: "scout-episode-label",
        text: "追番进度"
      });
      this.episodeValue = element("span", {
        className: "scout-record-value scout-episode-value",
        text: "未记录"
      });
      this.episodeSubHint = element("span", {
        className: "scout-episode-sub",
        text: "",
        attrs: { hidden: "" }
      });
      this.episodeDecButton = element(
        "button",
        {
          className: "scout-episode-chip",
          attrs: {
            type: "button",
            "aria-label": "减少一集"
          },
          on: { click: () => this.stepWatchedEpisode(-1) }
        },
        [icon(Minus), "1"]
      );
      this.episodeLatestIcon = element(
        "span",
        { className: "scout-episode-latest-icon", attrs: { "aria-hidden": "true" } },
        [icon(FastForward)]
      );
      this.episodeLatestLabel = element("span", { text: "追至最新" });
      this.episodeLatestButton = element(
        "button",
        {
          className: "scout-episode-quick-next",
          attrs: {
            type: "button",
            "aria-label": "追至最新已播集数"
          },
          on: { click: () => this.catchUpToLatestEpisode() }
        },
        [this.episodeLatestIcon, this.episodeLatestLabel]
      );
      this.episodePickerToggleLabel = element("span", { text: "选集" });
      this.episodePickerToggleButton = element(
        "button",
        {
          className: "scout-episode-toggle",
          attrs: {
            type: "button",
            "aria-expanded": "false",
            "aria-controls": "scout-episode-picker"
          },
          on: { click: () => this.toggleEpisodePicker() }
        },
        [this.episodePickerToggleLabel, icon(ChevronDown)]
      );
      this.episodeClearButton = element(
        "button",
        {
          className: "scout-episode-chip",
          attrs: { type: "button" },
          on: { click: () => this.selectWatchedEpisode(null) }
        },
        ["未记录"]
      );
      this.episodeZeroButton = element(
        "button",
        {
          className: "scout-episode-chip is-plan-to-watch-chip",
          attrs: { type: "button", title: "记为第 0 集（待看，仍归入正在追）" },
          on: { click: () => this.selectWatchedEpisode(0) }
        },
        ["待看"]
      );
      this.episodeInput = element("input", {
        className: "scout-episode-input",
        name: "personal.watchedEpisode",
        attrs: {
          type: "number",
          inputmode: "numeric",
          min: "0",
          max: String(MAX_WATCHED_EPISODE),
          step: "1",
          placeholder: "集数",
          "aria-label": "手动输入追到集数"
        },
        on: {
          input: () => this.handleEpisodeInput()
        }
      });
      this.episodeSourceHint = element("span", {
        className: "scout-episode-source",
        text: ""
      });
      this.episodeGrid = element("div", {
        className: "scout-episode-grid",
        attrs: { role: "group", "aria-label": "选择追到集数" }
      });
      this.episodePrevPageButton = element(
        "button",
        {
          className: "scout-episode-page-btn",
          attrs: { type: "button", "aria-label": "上一页集数" },
          on: { click: () => this.setEpisodePickerPage(this.episodePickerPage - 1) }
        },
        [icon(ChevronLeft), "上一页"]
      );
      this.episodePageSelect = element("select", {
        className: "scout-episode-page-select",
        attrs: { "aria-label": "选择集数分段" },
        on: {
          change: () => this.setEpisodePickerPage(Number.parseInt(this.episodePageSelect.value, 10) || 0)
        }
      });
      this.episodeNextPageButton = element(
        "button",
        {
          className: "scout-episode-page-btn",
          attrs: { type: "button", "aria-label": "下一页集数" },
          on: { click: () => this.setEpisodePickerPage(this.episodePickerPage + 1) }
        },
        ["下一页", icon(ChevronRight)]
      );
      this.episodePager = element(
        "div",
        {
          className: "scout-episode-pager",
          attrs: { hidden: "" }
        },
        [
          this.episodePrevPageButton,
          this.episodePageSelect,
          this.episodeNextPageButton
        ]
      );
      this.episodePicker = element(
        "div",
        {
          id: "scout-episode-picker",
          className: "scout-episode-picker",
          attrs: { hidden: "" }
        },
        [
          element("div", { className: "scout-episode-picker-bar" }, [
            element("div", { className: "scout-episode-quick-actions" }, [
              this.episodeZeroButton,
              this.episodeClearButton,
              this.episodeDecButton
            ]),
            element("label", { className: "scout-episode-jump" }, [
              element("span", { text: "第" }),
              this.episodeInput,
              element("span", { text: "集" })
            ])
          ]),
          this.episodeGrid,
          this.episodePager,
          this.episodeSourceHint
        ]
      );
      this.episodeControls = element("div", { className: "scout-episode-controls" }, [
        this.episodeLatestButton,
        this.episodePickerToggleButton
      ]);
      this.episodeRow = element(
        "div",
        {
          className: "scout-episode-row",
          attrs: { hidden: "" }
        },
        [
          element("div", { className: "scout-episode-head" }, [
            element("div", { className: "scout-episode-meta" }, [
              element("div", { className: "scout-episode-primary" }, [
                icon(Tv),
                this.episodeRowLabel,
                this.episodeValue
              ]),
              this.episodeSubHint
            ]),
            this.episodeControls
          ]),
          this.episodePicker
        ]
      );
      this.recordRatingValue = element("span", {
        className: "scout-record-value",
        text: "未评分"
      });
      this.ratingButtons = [];
      const ratingOptions = element(
        "div",
        {
          className: "scout-rating-options",
          attrs: {
            role: "radiogroup",
            "aria-label": "个人评分，1 到 10 分"
          }
        },
        Array.from({ length: 10 }, (_, index) => {
          const rating = index + 1;
          const ratingButton = element(
            "button",
            {
              className: "scout-rating-option",
              dataset: { rating },
              attrs: {
                type: "button",
                role: "radio",
                "aria-checked": "false",
                "aria-label": `${rating} 分`
              },
              on: { click: () => this.selectRating(rating) }
            },
            [String(rating)]
          );
          this.ratingButtons.push(ratingButton);
          return ratingButton;
        })
      );
      this.reviewLexiconToggle = element(
        "button",
        {
          className: "scout-lexicon-toggle",
          attrs: {
            type: "button",
            "aria-expanded": "false",
            title: "展开或收起评价词盘"
          },
          on: {
            mousedown: (event) => {
              this.captureReviewSelection();
              event.preventDefault();
            },
            click: () => this.toggleReviewLexicon()
          }
        },
        [
          icon(BookOpen),
          element("span", { text: "词盘" }),
          icon(ChevronDown, "scout-lexicon-toggle-caret")
        ]
      );
      this.reviewAiToggleDot = element("span", {
        className: "scout-ai-review-dot",
        attrs: { hidden: "", "aria-hidden": "true" }
      });
      this.reviewAiToggle = element(
        "button",
        {
          className: "scout-lexicon-toggle scout-ai-review-toggle",
          attrs: {
            type: "button",
            "aria-expanded": "false",
            title: "展开或收起 AI 评价助手"
          },
          on: {
            mousedown: (event) => {
              this.captureReviewSelection();
              event.preventDefault();
            },
            click: () => this.toggleReviewAi()
          }
        },
        [
          icon(Sparkles),
          element("span", { text: "AI 评价" }),
          this.reviewAiToggleDot,
          icon(ChevronDown, "scout-lexicon-toggle-caret")
        ]
      );
      this.reviewHead = element("div", { className: "scout-review-head" }, [
        element("span", { className: "scout-range-label", text: "短评" }),
        element("div", { className: "scout-review-head-actions" }, [
          this.reviewLexiconToggle,
          this.reviewAiToggle
        ])
      ]);
      this.reviewInput = element("textarea", {
        className: "scout-review",
        name: "personal.review",
        rows: 3,
        maxLength: 2e4,
        placeholder: "写下你的评价或备注",
        attrs: { "aria-label": "个人评价" },
        on: {
          focus: () => this.enterRecordReviewEdit({ preserveSelection: true }),
          keyup: () => this.captureReviewSelection(),
          mouseup: () => this.captureReviewSelection(),
          select: () => this.captureReviewSelection(),
          blur: () => {
            this.captureReviewSelection();
            setTimeout(() => {
              if (!this.reviewLexiconOpen && !this.reviewAiOpen) {
                this.renderRecordReview();
              }
            }, 80);
          },
          input: () => {
            this.captureReviewSelection();
            this.enterRecordFocusMode();
            this.recordDirty = true;
            this.setRecordStatus("正在缓存本机草稿", "progress");
            this.clearDuplicateWarning();
            this.clearDeleteArchivedConfirm();
            if (this.reviewAiUndoValue !== null) {
              this.reviewAiUndoValue = null;
            }
            if (this.reviewAiOpen) {
              this.renderReviewAi();
            }
            this.scheduleRecognitionDraftSave();
          }
        }
      });
      this.reviewLexiconTabButtons = /* @__PURE__ */ new Map();
      this.reviewLexiconTabs = element(
        "div",
        {
          className: "scout-lexicon-tabs",
          attrs: { role: "tablist", "aria-label": "词盘分类" }
        },
        LEXICON_CATEGORIES.map((category) => {
          const countNode = element("span", {
            className: "scout-lexicon-tab-count",
            attrs: { hidden: "" }
          });
          const tabButton = element(
            "button",
            {
              className: "scout-lexicon-tab",
              dataset: { tab: category.id },
              attrs: {
                type: "button",
                role: "tab",
                "aria-selected": category.id === "all" ? "true" : "false"
              },
              on: {
                click: () => {
                  this.reviewLexiconTab = category.id;
                  this.renderReviewLexicon();
                }
              }
            },
            [category.label, countNode]
          );
          this.reviewLexiconTabButtons.set(category.id, {
            button: tabButton,
            countNode
          });
          return tabButton;
        })
      );
      this.reviewLexiconFilterInput = element("input", {
        type: "search",
        className: "scout-lexicon-filter",
        placeholder: "筛选词条…",
        autocomplete: "off",
        attrs: { "aria-label": "筛选词条" },
        on: {
          input: () => {
            this.reviewLexiconFilter = this.reviewLexiconFilterInput.value;
            this.renderReviewLexicon();
          },
          keydown: (event) => {
            if (event.key === "Escape" && this.reviewLexiconFilterInput.value) {
              event.stopPropagation();
              this.reviewLexiconFilter = "";
              this.reviewLexiconFilterInput.value = "";
              this.renderReviewLexicon();
            }
          }
        }
      });
      this.reviewLexiconRefreshButton = iconButton(
        "刷新词盘数据",
        RefreshCw,
        () => this.loadReviewLexicon({ force: true }),
        "scout-lexicon-refresh"
      );
      this.reviewLexiconToolbar = element(
        "div",
        { className: "scout-lexicon-toolbar" },
        [
          element("label", { className: "scout-lexicon-search" }, [
            icon(Search),
            this.reviewLexiconFilterInput
          ]),
          this.reviewLexiconRefreshButton
        ]
      );
      this.reviewLexiconStatus = element("div", {
        className: "scout-lexicon-status",
        attrs: { hidden: "" }
      });
      this.reviewLexiconBody = element("div", {
        className: "scout-lexicon-body"
      });
      this.reviewLexiconHint = element("div", {
        className: "scout-lexicon-hint",
        text: "点击插入光标处 · Alt/Option+点击复制"
      });
      this.reviewLexiconPanel = element(
        "div",
        {
          className: "scout-lexicon",
          attrs: {
            hidden: "",
            role: "region",
            "aria-label": "评价词盘"
          }
        },
        [
          this.reviewLexiconTabs,
          this.reviewLexiconToolbar,
          this.reviewLexiconStatus,
          this.reviewLexiconBody,
          this.reviewLexiconHint
        ]
      );
      this.reviewAiTabButtons = /* @__PURE__ */ new Map();
      this.reviewAiTabs = element(
        "div",
        {
          className: "scout-lexicon-tabs scout-ai-review-tabs",
          attrs: { role: "tablist", "aria-label": "AI 评价模式" }
        },
        [
          { id: REVIEW_AI_MODES.SUGGEST, label: "参考评价" },
          { id: REVIEW_AI_MODES.POLISH, label: "润色草稿" }
        ].map((tab) => {
          const tabButton = element(
            "button",
            {
              className: "scout-lexicon-tab",
              dataset: { aiTab: tab.id },
              attrs: {
                type: "button",
                role: "tab",
                "aria-selected": tab.id === this.reviewAiMode ? "true" : "false"
              },
              on: {
                click: () => this.setReviewAiMode(tab.id)
              }
            },
            [tab.label]
          );
          this.reviewAiTabButtons.set(tab.id, tabButton);
          return tabButton;
        })
      );
      this.reviewAiRefreshButton = iconButton(
        "重新生成参考评价",
        RefreshCw,
        () => this.loadReviewAiSuggestions({ force: true }),
        "scout-lexicon-refresh"
      );
      this.reviewAiSettingsButton = iconButton(
        "AI 评价设置",
        Settings2,
        () => this.openSettings({ focus: "aiReview" }),
        "scout-lexicon-refresh"
      );
      this.reviewAiHead = element(
        "div",
        { className: "scout-ai-review-head" },
        [
          this.reviewAiTabs,
          element("div", { className: "scout-ai-review-tools" }, [
            this.reviewAiRefreshButton,
            this.reviewAiSettingsButton
          ])
        ]
      );
      this.reviewAiQuickCommentsToggle = element("input", {
        type: "checkbox",
        attrs: { "aria-label": "附带当前页评论" },
        on: {
          change: () => this.updateAiReviewContextOption({
            includePageComments: this.reviewAiQuickCommentsToggle.checked
          })
        }
      });
      this.reviewAiQuickPageTextToggle = element("input", {
        type: "checkbox",
        attrs: { "aria-label": "附带清洗后的页面文本" },
        on: {
          change: () => this.updateAiReviewContextOption({
            includePageText: this.reviewAiQuickPageTextToggle.checked
          })
        }
      });
      this.reviewAiQuickLimitButton = element("button", {
        className: "scout-ai-review-context-limit",
        attrs: { type: "button", title: "前往设置调整页面语料上限字符数" },
        on: { click: () => this.openSettings({ focus: "aiReviewPageContext" }) }
      });
      this.reviewAiContextHint = element("span", {
        className: "scout-ai-review-context-hint",
        text: "非当前页",
        attrs: { hidden: "", title: "当前展示的是其他作品的记录，不会抓取本页 DOM 语料" }
      });
      this.reviewAiContextBar = element(
        "div",
        { className: "scout-ai-review-context-bar", attrs: { hidden: "" } },
        [
          element("div", { className: "scout-ai-review-context-toggles" }, [
            element("span", { className: "scout-ai-review-context-label", text: "语料" }),
            element(
              "label",
              {
                className: "scout-ai-review-context-check",
                attrs: { title: "附带当前页清洗后的评论（支持 B 站评论区与番剧短评）" }
              },
              [this.reviewAiQuickCommentsToggle, element("span", { text: "评论" })]
            ),
            element(
              "label",
              {
                className: "scout-ai-review-context-check",
                attrs: { title: "附带当前页清洗后的正文与讨论文本（自动跳过侧栏推荐与播放器）" }
              },
              [this.reviewAiQuickPageTextToggle, element("span", { text: "页面文本" })]
            ),
            this.reviewAiContextHint
          ]),
          this.reviewAiQuickLimitButton
        ]
      );
      this.reviewAiUndoButton = element(
        "button",
        {
          className: "scout-ai-review-btn scout-ai-review-btn-ghost",
          attrs: { type: "button" },
          on: { click: () => this.undoAiReviewApply() }
        },
        [icon(RotateCcw), element("span", { text: "撤销" })]
      );
      this.reviewAiUndoDismissButton = element(
        "button",
        {
          className: "scout-ai-review-dismiss",
          attrs: { type: "button", "aria-label": "关闭撤销提示", title: "关闭" },
          on: {
            click: () => {
              this.reviewAiUndoValue = null;
              this.renderReviewAi();
            }
          }
        },
        [icon(X)]
      );
      this.reviewAiUndoBar = element(
        "div",
        { className: "scout-ai-review-undo", attrs: { hidden: "" } },
        [
          element("span", { text: "已填入 AI 内容到短评框" }),
          element("div", { className: "scout-ai-review-undo-actions" }, [
            this.reviewAiUndoButton,
            this.reviewAiUndoDismissButton
          ])
        ]
      );
      this.reviewAiTweakInput = element("input", {
        type: "text",
        className: "scout-ai-review-tweak-input",
        maxLength: 200,
        autocomplete: "off",
        placeholder: "微调要求（可选，如：更简短、提一下配乐）",
        attrs: { "aria-label": "润色微调要求" },
        on: {
          input: () => {
            this.reviewAiPolishTweak = this.reviewAiTweakInput.value;
            this.syncReviewAiTweakChips();
          },
          keydown: (event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              this.runReviewAiPolish();
            }
          }
        }
      });
      this.reviewAiPolishRunButton = element(
        "button",
        {
          className: "scout-ai-review-btn scout-ai-review-btn-primary",
          attrs: { type: "button" },
          on: { click: () => this.runReviewAiPolish() }
        },
        [icon(Sparkles), element("span", { text: "润色" })]
      );
      this.reviewAiTweakChipButtons = POLISH_QUICK_TWEAKS.map(
        (tweak) => element("button", {
          className: "scout-ai-review-tweak-chip",
          text: tweak,
          dataset: { tweak },
          attrs: { type: "button" },
          on: {
            click: () => {
              const next = this.reviewAiPolishTweak.trim() === tweak ? "" : tweak;
              this.reviewAiPolishTweak = next;
              this.reviewAiTweakInput.value = next;
              this.syncReviewAiTweakChips();
              this.reviewAiTweakInput.focus({ preventScroll: true });
            }
          }
        })
      );
      this.reviewAiPolishControls = element(
        "div",
        { className: "scout-ai-review-polish-controls", attrs: { hidden: "" } },
        [
          element("div", { className: "scout-ai-review-polish-bar" }, [
            this.reviewAiTweakInput,
            this.reviewAiPolishRunButton
          ]),
          element("div", { className: "scout-ai-review-tweaks" }, this.reviewAiTweakChipButtons)
        ]
      );
      this.reviewAiBody = element("div", { className: "scout-ai-review-body" });
      this.reviewAiPanel = element(
        "div",
        {
          className: "scout-lexicon scout-ai-review",
          attrs: {
            hidden: "",
            role: "region",
            "aria-label": "AI 评价助手"
          }
        },
        [
          this.reviewAiHead,
          this.reviewAiContextBar,
          this.reviewAiUndoBar,
          this.reviewAiPolishControls,
          this.reviewAiBody
        ]
      );
      this.reviewDisplayText = element("span", {
        className: "scout-review-display-text"
      });
      this.reviewDisplay = element(
        "blockquote",
        {
          className: "scout-review-display",
          attrs: {
            hidden: "",
            tabindex: "0",
            role: "button",
            "aria-label": "编辑短评"
          },
          on: {
            click: () => this.enterRecordReviewEdit(),
            keydown: (event) => {
              if (event.key === "Enter" || event.key === " ") {
                event.preventDefault();
                this.enterRecordReviewEdit();
              }
            }
          }
        },
        [
          element("span", {
            className: "scout-review-display-mark",
            text: "“",
            attrs: { "aria-hidden": "true" }
          }),
          this.reviewDisplayText
        ]
      );
      this.recordStatus = element("span", {
        className: "scout-footer-status",
        text: "尚未填写"
      });
      this.markCompletedButton = button(
        "标记为已看完",
        CircleCheck,
        () => this.savePersonalRecord({ forceArchive: true })
      );
      this.markCompletedButton.classList.add("scout-button-complete");
      this.markCompletedButton.hidden = true;
      this.markCompletedButton.title = "直接移出正在追，并将当前评分与短评归档到已看完";
      this.saveRecordButton = button(
        "同步到 GitHub",
        Save,
        () => this.savePersonalRecord(),
        { variant: "primary" }
      );
      this.saveRecordButtonTextNode = this.saveRecordButton.lastChild;
      this.clearRecordButton = button(
        "清除草稿",
        Trash2,
        () => this.clearPersonalRecordDraft()
      );
      this.recordNote = element("p", {
        className: "scout-note",
        text: "当前保存为本机草稿；在扩展设置中连接 GitHub 后可写入自己的番剧仓库。"
      });
      this.recordRemoteLink = element(
        "a",
        {
          className: "scout-record-remote-link",
          attrs: {
            href: "#",
            target: "_blank",
            rel: "noreferrer",
            hidden: ""
          }
        },
        [icon(ExternalLink), "查看 GitHub 记录"]
      );
      this.deleteArchivedButton = element(
        "button",
        {
          className: "scout-record-delete-link",
          attrs: {
            type: "button",
            hidden: ""
          },
          on: { click: () => this.openDeleteArchivedConfirm() }
        },
        [icon(Trash2), "删除已评分档案"]
      );
      this.recordRemoteBar = element(
        "div",
        {
          className: "scout-record-remote-bar",
          attrs: { hidden: "" }
        },
        [this.recordRemoteLink, this.deleteArchivedButton]
      );
      this.deleteConfirmSummary = element("p", {
        className: "scout-delete-summary",
        text: "将从 data/anime.jsonl 移除该记录并重建索引，同时在同一提交中向 data/backups/ 保留备份快照。"
      });
      this.deleteConfirmTitle = element("strong");
      this.deleteConfirmMeta = element("span");
      this.deleteConfirmId = element("code");
      this.cancelDeleteButton = button(
        "取消",
        X,
        () => this.cancelDeleteArchivedConfirm()
      );
      this.confirmDeleteButton = button(
        "确认删除",
        Trash2,
        () => this.confirmDeleteArchivedRecord(),
        { variant: "danger" }
      );
      this.confirmDeleteButtonTextNode = this.confirmDeleteButton.lastChild;
      this.deleteConfirm = element(
        "div",
        {
          className: "scout-delete-confirm",
          attrs: { hidden: "", role: "alertdialog", "aria-label": "确认删除已评分档案" }
        },
        [
          element("div", { className: "scout-delete-heading" }, [
            icon(CircleAlert),
            element("strong", { text: "确认删除已评分档案" })
          ]),
          this.deleteConfirmSummary,
          element("div", { className: "scout-delete-row" }, [
            element("div", { className: "scout-delete-copy" }, [
              this.deleteConfirmTitle,
              this.deleteConfirmMeta
            ]),
            this.deleteConfirmId
          ]),
          element("div", { className: "scout-delete-actions" }, [
            this.cancelDeleteButton,
            this.confirmDeleteButton
          ])
        ]
      );
      this.duplicateWarningTitle = element("strong", {
        text: "发现疑似重复番剧"
      });
      this.duplicateWarningSummary = element("p", {
        className: "scout-duplicate-summary",
        text: "仓库中已有相似记录。继续会新增一条独立记录，不会修改原记录。"
      });
      this.duplicateWarningList = element("div", {
        className: "scout-duplicate-list"
      });
      this.cancelDuplicateButton = button(
        "取消同步",
        X,
        () => this.cancelDuplicateSync()
      );
      this.confirmDuplicateButton = button(
        "仍然添加",
        CloudDownload,
        () => this.confirmDuplicateSync()
      );
      this.replaceDuplicateButton = button(
        "替换评价",
        RefreshCw,
        () => this.replaceDuplicateSync(),
        { variant: "primary" }
      );
      this.duplicateWarning = element(
        "div",
        {
          className: "scout-duplicate-warning",
          attrs: { hidden: "", role: "alert" }
        },
        [
          element("div", { className: "scout-duplicate-heading" }, [
            icon(CircleHelp),
            this.duplicateWarningTitle
          ]),
          this.duplicateWarningSummary,
          this.duplicateWarningList,
          element("div", { className: "scout-duplicate-actions" }, [
            this.cancelDuplicateButton,
            this.confirmDuplicateButton,
            this.replaceDuplicateButton
          ])
        ]
      );
      this.recordSection = element(
        "section",
        {
          className: "scout-section scout-record",
          attrs: { tabindex: "-1" }
        },
        [
          element("div", { className: "scout-record-head" }, [
            element("h3", { className: "scout-section-title" }, [
              icon(Star),
              "我的评分与短评"
            ]),
            element("div", { className: "scout-record-context" }, [
              this.recordItemLabel,
              this.reselectButton
            ])
          ]),
          this.recordModeBar,
          this.episodeRow,
          element("div", { className: "scout-record-rating-head" }, [
            element("span", { className: "scout-range-label", text: "我的评分" }),
            this.recordRatingValue
          ]),
          ratingOptions,
          this.reviewHead,
          this.reviewInput,
          this.reviewDisplay,
          this.reviewLexiconPanel,
          this.reviewAiPanel,
          this.duplicateWarning,
          this.deleteConfirm,
          element("div", { className: "scout-record-footer" }, [
            this.recordStatus,
            element("div", { className: "scout-record-actions" }, [
              this.clearRecordButton,
              this.markCompletedButton,
              this.saveRecordButton
            ])
          ]),
          this.recordNote,
          this.recordRemoteBar
        ]
      );
      this.recordSection.hidden = true;
      this.diagnosticsList = element("ul");
      this.diagnostics = element(
        "details",
        { className: "scout-diagnostics" },
        [
          element("summary", { text: "识别详情" }),
          this.diagnosticsList
        ]
      );
      this.diagnostics.hidden = true;
      this.watchingOverviewCount = element("span", {
        className: "scout-watching-count",
        text: "0"
      });
      this.watchingOverviewHeading = element(
        "div",
        { className: "scout-watching-heading" },
        [
          element("span", { className: "scout-watching-heading-label", text: "全部在追" }),
          this.watchingOverviewCount
        ]
      );
      this.watchingFilterButtons = /* @__PURE__ */ new Map();
      this.watchingFilterBar = element(
        "div",
        {
          className: "scout-watching-filters",
          attrs: { hidden: "", role: "tablist", "aria-label": "在追列表筛选" }
        },
        [
          { id: WATCHING_SHELF_FILTERS.ALL, label: "全部" },
          { id: WATCHING_SHELF_FILTERS.WATCHING, label: "在追" },
          { id: WATCHING_SHELF_FILTERS.PLAN, label: "待看" }
        ].map((tab) => {
          const countEl = element("span", { className: "scout-watching-filter-count", text: "0" });
          const tabBtn = element(
            "button",
            {
              className: `scout-watching-filter-btn${tab.id === WATCHING_SHELF_FILTERS.ALL ? " is-active" : ""}`,
              dataset: { filter: tab.id },
              attrs: {
                type: "button",
                role: "tab",
                "aria-selected": tab.id === WATCHING_SHELF_FILTERS.ALL ? "true" : "false"
              },
              on: {
                click: () => {
                  if (this.watchingOverviewFilter === tab.id) {
                    return;
                  }
                  this.watchingOverviewFilter = tab.id;
                  this.watchingOverviewPage = 0;
                  this.renderWatchingOverviewList(this.watchingOverviewRecords);
                }
              }
            },
            [element("span", { text: tab.label }), countEl]
          );
          this.watchingFilterButtons.set(tab.id, { button: tabBtn, countEl });
          return tabBtn;
        })
      );
      this.watchingOverviewRange = element("span", {
        className: "scout-watching-range",
        attrs: { hidden: "" }
      });
      this.watchingRefreshIcon = icon(RefreshCw);
      this.watchingRefreshButton = element(
        "button",
        {
          className: "scout-watching-refresh",
          attrs: {
            type: "button",
            title: "刷新正在追列表",
            "aria-label": "刷新正在追列表"
          },
          on: {
            click: () => {
              void this.refreshWatchingOverview({ force: true, showFallbackIfEmpty: true });
            }
          }
        },
        [this.watchingRefreshIcon]
      );
      this.watchingOverviewStatus = element(
        "div",
        {
          className: "scout-watching-skeleton-list",
          attrs: { hidden: "", role: "status", "aria-label": "正在同步正在追列表" }
        },
        Array.from(
          { length: 4 },
          () => element("div", { className: "scout-watching-skeleton-card" }, [
            element("span", { className: "scout-watching-skeleton-thumb" }),
            element("div", { className: "scout-watching-skeleton-lines" }, [
              element("span", { className: "scout-watching-skeleton-line is-title" }),
              element("span", { className: "scout-watching-skeleton-line is-meta" })
            ]),
            element("span", { className: "scout-watching-skeleton-action" })
          ])
        )
      );
      this.watchingOverviewList = element("div", {
        className: "scout-watching-list",
        attrs: { role: "list", "aria-label": "正在追的番剧" }
      });
      this.watchingPagePrevButton = element(
        "button",
        {
          className: "scout-watching-page-btn",
          attrs: { type: "button", "aria-label": "上一页" },
          on: {
            click: () => this.setWatchingOverviewPage(this.watchingOverviewPage - 1)
          }
        },
        [icon(ChevronLeft), element("span", { text: "上一页" })]
      );
      this.watchingPageNumbers = element("div", {
        className: "scout-watching-page-numbers"
      });
      this.watchingPageNextButton = element(
        "button",
        {
          className: "scout-watching-page-btn",
          attrs: { type: "button", "aria-label": "下一页" },
          on: {
            click: () => this.setWatchingOverviewPage(this.watchingOverviewPage + 1)
          }
        },
        [element("span", { text: "下一页" }), icon(ChevronRight)]
      );
      this.watchingOverviewPager = element(
        "nav",
        {
          className: "scout-watching-pager",
          attrs: { hidden: "", "aria-label": "在追列表分页" }
        },
        [
          this.watchingPagePrevButton,
          this.watchingPageNumbers,
          this.watchingPageNextButton
        ]
      );
      this.watchingDraftTitleNode = element("span", {
        className: "scout-watching-draft-title"
      });
      this.watchingDraftFallbackButton = element(
        "button",
        {
          className: "scout-watching-draft-link",
          attrs: { type: "button" },
          on: {
            click: () => {
              const candidate = this.findEligibleCachedDraft({ requirePendingContent: true }) ?? this.findEligibleCachedDraft();
              this.watchingOverviewSection.hidden = true;
              if (!candidate || !this.restoreCachedRecognition({ candidate })) {
                this.showWatchingOverview(this.watchingOverviewRecords);
                this.showToast("暂无未提交的识别草稿");
              }
            }
          }
        },
        [element("span", { text: "继续编辑" }), icon(ChevronRight)]
      );
      this.watchingOverviewFooter = element(
        "div",
        { className: "scout-watching-overview-footer", attrs: { hidden: "" } },
        [
          element("div", { className: "scout-watching-draft-copy" }, [
            element("span", { className: "scout-watching-draft-badge", text: "草稿" }),
            this.watchingDraftTitleNode
          ]),
          this.watchingDraftFallbackButton
        ]
      );
      this.watchingOverviewSection = element(
        "section",
        {
          className: "scout-section scout-watching-overview",
          attrs: { hidden: "" }
        },
        [
          element("div", { className: "scout-watching-overview-head" }, [
            element("div", { className: "scout-watching-head-left" }, [
              this.watchingOverviewHeading,
              this.watchingFilterBar
            ]),
            element("div", { className: "scout-watching-head-right" }, [
              this.watchingOverviewRange,
              this.watchingRefreshButton
            ])
          ]),
          this.watchingOverviewStatus,
          this.watchingOverviewList,
          this.watchingOverviewPager,
          this.watchingOverviewFooter
        ]
      );
      this.resultHead = element("div", { className: "scout-result-head" }, [
        this.coverFrame,
        element("div", { className: "scout-result-copy" }, [
          element("div", { className: "scout-eyebrow" }, [
            this.resultBadge,
            element("span", { text: "当前页面" })
          ]),
          this.resultTitle,
          this.resultSubtitle,
          this.evidenceStrip,
          this.resultActions
        ]),
        this.mangaSourceNote
      ]);
      return element("div", {
        className: "scout-view",
        attrs: {
          "data-view": "recognition",
          role: "region",
          "aria-label": "番剧识别结果"
        }
      }, [
        this.resultHead,
        this.watchingOverviewSection,
        this.manualSearchSection,
        this.batchSection,
        this.resultListSection,
        this.titleCandidateSection,
        this.recordSection,
        this.diagnostics
      ]);
    }
    buildSettingsView() {
      const settings = this.settingsStore.get();
      this.indexEnabled = element("input", {
        type: "checkbox",
        name: "index.enabled",
        checked: settings.index.enabled,
        on: { change: () => this.syncSettingsDisabledState() }
      });
      this.indexSource = element("select", {
        name: "index.source",
        on: {
          change: () => {
            this.syncCustomUrlVisibility();
            this.syncSettingsDisabledState();
          }
        }
      }, [
        option(INDEX_SOURCES.BANGUMI_DATA, "bangumi-data（自动更新）"),
        option(INDEX_SOURCES.CUSTOM, "自定义精简索引 URL")
      ]);
      this.customIndexUrl = element("input", {
        type: "url",
        name: "index.customIndexUrl",
        placeholder: "https://raw.githubusercontent.com/...",
        autocomplete: "off"
      });
      this.customUrlField = element("label", { className: "scout-field" }, [
        element("span", { text: "自定义索引 URL" }),
        this.customIndexUrl
      ]);
      this.updateFrequency = element("select", {
        name: "index.updateFrequency"
      }, [
        option(UPDATE_FREQUENCIES.STARTUP, "每次启动（最多每 15 分钟一次）"),
        option(UPDATE_FREQUENCIES.DAILY, "每天"),
        option(UPDATE_FREQUENCIES.WEEKLY, "每周"),
        option(UPDATE_FREQUENCIES.MANUAL, "仅手动")
      ]);
      this.indexStatusLine = element("p", {
        className: "scout-note",
        text: "尚未读取索引状态。"
      });
      this.updateIndexButton = button(
        "检查更新",
        CloudDownload,
        () => this.runIndexUpdate()
      );
      this.clearIndexButton = button(
        "清除缓存",
        Trash2,
        () => this.runClearIndex()
      );
      this.regexCandidates = element("input", {
        type: "checkbox",
        name: "matching.useRegexCandidates",
        checked: settings.matching.useRegexCandidates
      });
      this.fuzzyThreshold = element("input", {
        className: "scout-range",
        type: "range",
        name: "matching.fuzzyThreshold",
        min: "0.15",
        max: "0.8",
        step: "0.01",
        value: settings.matching.fuzzyThreshold
      });
      this.fuzzyOutput = element("output", {
        text: settings.matching.fuzzyThreshold.toFixed(2)
      });
      this.fuzzyThreshold.addEventListener("input", () => {
        this.fuzzyOutput.value = Number(this.fuzzyThreshold.value).toFixed(2);
      });
      this.autoAiThreshold = element("input", {
        className: "scout-range",
        type: "range",
        name: "matching.autoAiThreshold",
        min: "0.3",
        max: "0.95",
        step: "0.01",
        value: settings.matching.autoAiThreshold
      });
      this.autoAiOutput = element("output", {
        text: settings.matching.autoAiThreshold.toFixed(2)
      });
      this.autoAiThreshold.addEventListener("input", () => {
        this.autoAiOutput.value = Number(this.autoAiThreshold.value).toFixed(2);
      });
      this.aiEnabled = element("input", {
        type: "checkbox",
        name: "ai.enabled",
        checked: settings.ai.enabled,
        on: { change: () => this.syncSettingsDisabledState() }
      });
      this.aiAutoFallback = element("input", {
        type: "checkbox",
        name: "ai.autoFallback",
        checked: settings.ai.autoFallback
      });
      this.apiKey = element("input", {
        type: "password",
        name: "ai.apiKey",
        autocomplete: "off",
        placeholder: "sk-..."
      });
      this.aiBaseUrl = element("input", {
        type: "url",
        name: "ai.baseUrl",
        autocomplete: "off"
      });
      this.aiModel = element("input", {
        type: "text",
        name: "ai.model",
        autocomplete: "off"
      });
      this.maxContextChars = element("input", {
        type: "number",
        name: "ai.maxContextChars",
        min: "1000",
        max: "16000",
        step: "500"
      });
      this.aiReviewEnabled = element("input", {
        type: "checkbox",
        name: "aiReview.enabled",
        checked: settings.aiReview.enabled,
        on: { change: () => this.syncSettingsDisabledState() }
      });
      this.aiReviewAutoSummarize = element("input", {
        type: "checkbox",
        name: "aiReview.autoSummarize",
        checked: settings.aiReview.autoSummarize
      });
      this.aiReviewAutoGenerateOnOpen = element("input", {
        type: "checkbox",
        name: "aiReview.autoGenerateOnOpen",
        checked: settings.aiReview.autoGenerateOnOpen
      });
      this.aiReviewShowSummary = element("input", {
        type: "checkbox",
        name: "aiReview.showSummary",
        checked: settings.aiReview.showSummary
      });
      this.aiReviewStyle = element(
        "select",
        { className: "scout-select", name: "aiReview.style" },
        REVIEW_AI_STYLE_OPTIONS.map(
          (option2) => element("option", { value: option2.id, text: option2.label })
        )
      );
      this.aiReviewLength = element(
        "select",
        { className: "scout-select", name: "aiReview.length" },
        REVIEW_AI_LENGTH_OPTIONS.map(
          (option2) => element("option", { value: option2.id, text: option2.label })
        )
      );
      this.aiReviewSuggestionCount = element(
        "select",
        { className: "scout-select", name: "aiReview.suggestionCount" },
        [2, 3, 4, 5].map(
          (count) => element("option", { value: String(count), text: `${count} 条` })
        )
      );
      this.aiReviewIncludeLexicon = element("input", {
        type: "checkbox",
        name: "aiReview.includeLexicon",
        checked: settings.aiReview.includeLexicon
      });
      this.aiReviewIncludePageComments = element("input", {
        type: "checkbox",
        name: "aiReview.includePageComments",
        checked: settings.aiReview.includePageComments,
        on: { change: () => this.syncSettingsDisabledState() }
      });
      this.aiReviewIncludePageText = element("input", {
        type: "checkbox",
        name: "aiReview.includePageText",
        checked: settings.aiReview.includePageText,
        on: { change: () => this.syncSettingsDisabledState() }
      });
      this.aiReviewMaxPageContextChars = element("input", {
        type: "number",
        name: "aiReview.maxPageContextChars",
        min: String(MIN_AI_REVIEW_PAGE_CONTEXT_CHARS),
        max: String(MAX_AI_REVIEW_PAGE_CONTEXT_CHARS),
        step: "100",
        value: String(settings.aiReview.maxPageContextChars)
      });
      this.aiReviewAvoidSpoilers = element("input", {
        type: "checkbox",
        name: "aiReview.avoidSpoilers",
        checked: settings.aiReview.avoidSpoilers
      });
      this.aiReviewExtraInstruction = element("textarea", {
        className: "scout-textarea",
        name: "aiReview.extraInstruction",
        attrs: {
          rows: "2",
          maxlength: "400",
          placeholder: "例如：优先聊演出和节奏，不要堆砌感叹号"
        }
      });
      this.aiReviewSystemPrompt = element("textarea", {
        className: "scout-textarea",
        name: "aiReview.systemPrompt",
        attrs: {
          rows: "3",
          maxlength: "1600",
          placeholder: "留空使用默认系统提示词（默认强调简短自然、不写套话）"
        }
      });
      this.aiReviewSuggestTemplate = element("textarea", {
        className: "scout-textarea",
        name: "aiReview.suggestTemplate",
        attrs: {
          rows: "4",
          maxlength: "2400",
          placeholder: "留空使用默认参考评价模板（默认短句精简、宁短勿长）"
        }
      });
      this.aiReviewPolishTemplate = element("textarea", {
        className: "scout-textarea",
        name: "aiReview.polishTemplate",
        attrs: {
          rows: "4",
          maxlength: "2400",
          placeholder: "留空使用默认润色模板（默认贴近原意、不主动拉长）"
        }
      });
      this.aiReviewResetButton = button(
        "恢复默认评价设置",
        RotateCcw,
        () => {
          this.populateAiReviewSettings(DEFAULT_AI_REVIEW_CONFIG);
          this.syncSettingsDisabledState();
          this.showToast("已恢复默认 AI 评价设置，点击保存后生效");
        }
      );
      this.aiReviewClearCacheButton = button(
        "清空评价缓存",
        Trash2,
        () => {
          this.reviewAiService?.clear();
          this.reviewAiSuggestData = null;
          this.reviewAiSuggestFromCache = false;
          this.reviewAiSuggestContextMeta = null;
          this.reviewAiSuggestKey = null;
          this.reviewAiSuggestError = "";
          this.reviewAiAutoTriggeredItemId = null;
          this.renderReviewAi();
          this.showToast("已清空本机 AI 评价缓存");
        }
      );
      this.githubEnabled = element("input", {
        type: "checkbox",
        name: "github.enabled",
        checked: settings.github.enabled,
        on: { change: () => this.syncGithubDisabledState() }
      });
      this.githubRepositoryUrl = element("input", {
        type: "text",
        name: "github.repositoryUrl",
        autocomplete: "off",
        placeholder: "https://github.com/你的用户名/my-anime-life",
        on: {
          input: () => {
            this.githubConnectionChecked = false;
            this.syncGithubRepositoryLinks();
            this.updateGithubSetupChecklist();
          },
          change: () => {
            this.githubConnectionChecked = false;
            this.syncGithubRepositoryLinks();
            this.updateGithubSetupChecklist();
          }
        }
      });
      this.githubBranch = element("input", {
        type: "text",
        name: "github.branch",
        autocomplete: "off",
        placeholder: "main",
        on: {
          input: () => {
            this.githubConnectionChecked = false;
            this.updateGithubSetupChecklist();
          }
        }
      });
      this.githubToken = element("input", {
        type: "password",
        name: "github.token",
        autocomplete: "off",
        placeholder: "github_pat_...",
        on: {
          input: () => {
            this.githubConnectionChecked = false;
            this.updateGithubSetupChecklist();
          }
        }
      });
      this.githubConnectionStatus = element("p", {
        className: "scout-note",
        text: "尚未检查仓库连接。"
      });
      this.githubTemplateStatus = element("p", {
        className: "scout-note",
        attrs: {
          "aria-live": "polite"
        },
        text: "模板状态尚未检查。创建个人仓库前建议先确认。"
      });
      this.githubTemplateCheckButton = button(
        "检查模板",
        RefreshCw,
        () => this.runGithubTemplateCheck()
      );
      this.githubCheckButton = button(
        "检查连接",
        RefreshCw,
        () => this.runGithubConnectionCheck()
      );
      this.githubOpenRepoLink = element(
        "a",
        {
          className: "scout-button",
          attrs: {
            href: "#",
            target: "_blank",
            rel: "noreferrer",
            hidden: ""
          }
        },
        [icon(Github), "打开仓库"]
      );
      this.githubPagesLink = element(
        "a",
        {
          className: "scout-button",
          attrs: {
            href: GITHUB_PAGES_DOCS_URL,
            target: "_blank",
            rel: "noreferrer"
          }
        },
        [icon(GitBranch), "Pages 设置说明"]
      );
      const setupStep = (label) => {
        const status = element("span", {
          className: "scout-setup-state",
          text: "待完成"
        });
        return {
          row: element("div", { className: "scout-setup-step" }, [
            icon(Check),
            element("span", { text: label }),
            status
          ]),
          status
        };
      };
      this.githubRepositoryStep = setupStep("填写个人数据仓库");
      this.githubTokenStep = setupStep("填写仓库专用 Token");
      this.githubConnectionStep = setupStep("检查仓库连接");
      this.githubSyncStep = setupStep("完成首次同步");
      this.githubSetupSummary = element("p", {
        className: "scout-setup-summary",
        text: "配置进度 0/4"
      });
      this.githubSetupChecklist = element("div", {
        className: "scout-setup-checklist",
        attrs: { "aria-label": "GitHub 配置进度" }
      }, [
        this.githubRepositoryStep.row,
        this.githubTokenStep.row,
        this.githubConnectionStep.row,
        this.githubSyncStep.row,
        this.githubSetupSummary
      ]);
      this.mangaPromptNoSpoilers = element("input", {
        type: "checkbox",
        name: "mangaPrompt.noSpoilers"
      });
      this.mangaPromptIncludeDifferences = element("input", {
        type: "checkbox",
        name: "mangaPrompt.includeDifferences"
      });
      this.mangaPromptIncludeLatestGap = element("input", {
        type: "checkbox",
        name: "mangaPrompt.includeLatestGap"
      });
      this.mangaPromptIncludeSourceMeta = element("input", {
        type: "checkbox",
        name: "mangaPrompt.includeSourceMeta"
      });
      this.mangaPromptExtraInstruction = element("textarea", {
        className: "scout-textarea",
        attrs: {
          rows: "2",
          maxlength: "400",
          placeholder: "例如：优先标注日版单行本卷号，用简短要点回答"
        }
      });
      this.mangaPromptWatchingTemplate = element("textarea", {
        className: "scout-textarea",
        attrs: {
          rows: "3",
          maxlength: "1600",
          placeholder: "留空使用默认在追提示词"
        }
      });
      this.mangaPromptCompletedTemplate = element("textarea", {
        className: "scout-textarea",
        attrs: {
          rows: "3",
          maxlength: "1600",
          placeholder: "留空使用默认已看完提示词"
        }
      });
      this.mangaPromptPlanTemplate = element("textarea", {
        className: "scout-textarea",
        attrs: {
          rows: "3",
          maxlength: "1600",
          placeholder: "留空使用默认待看提示词"
        }
      });
      this.mangaPromptResetButton = button(
        "恢复默认提示词",
        RotateCcw,
        () => {
          this.populateMangaPromptSettings(DEFAULT_MANGA_PROMPT_CONFIG);
          this.showToast("已恢复默认追漫提示词，点击保存后生效");
        }
      );
      this.settingsFooterStatus = element("span", {
        className: "scout-footer-status",
        text: "设置保存在油猴扩展中"
      });
      this.saveButton = button(
        "保存",
        Save,
        () => this.saveSettings(),
        { variant: "primary", type: "button" }
      );
      this.resetButton = button(
        "重置",
        RotateCcw,
        () => this.resetSettings()
      );
      this.settingsView = element(
        "form",
        {
          className: "scout-view",
          attrs: {
            "data-view": "settings"
          },
          on: {
            submit: (event) => {
              event.preventDefault();
              this.saveSettings();
            }
          }
        },
        [
          element("section", { className: "scout-section" }, [
            element("h3", { className: "scout-section-title" }, [
              icon(Database),
              "本地索引"
            ]),
            this.switchRow("启用番剧缓存索引", this.indexEnabled),
            this.field("索引来源", this.indexSource),
            this.customUrlField,
            this.field("更新频率", this.updateFrequency),
            element("div", { className: "scout-actions" }, [
              this.updateIndexButton,
              this.clearIndexButton
            ]),
            this.indexStatusLine
          ]),
          element("section", { className: "scout-section" }, [
            element("h3", { className: "scout-section-title" }, [
              icon(SlidersHorizontal),
              "匹配"
            ]),
            this.switchRow("启用正则标题候选", this.regexCandidates),
            element("div", { className: "scout-range-head" }, [
              element("span", { className: "scout-range-label", text: "模糊搜索阈值" }),
              this.fuzzyOutput
            ]),
            this.fuzzyThreshold,
            element("p", {
              className: "scout-note",
              text: "数值越低越严格，建议保持 0.35 至 0.5。"
            }),
            element("div", { className: "scout-range-head" }, [
              element("span", {
                className: "scout-range-label",
                text: "AI 自动兜底阈值"
              }),
              this.autoAiOutput
            ]),
            this.autoAiThreshold
          ]),
          element("section", { className: "scout-section" }, [
            element("h3", { className: "scout-section-title" }, [
              icon(KeyRound),
              "DeepSeek"
            ]),
            this.switchRow("启用 AI 识别", this.aiEnabled),
            this.switchRow("低置信度时自动调用", this.aiAutoFallback),
            this.field("API Key", this.apiKey),
            element("div", { className: "scout-field-grid" }, [
              this.field("API 地址", this.aiBaseUrl),
              this.field("模型", this.aiModel)
            ]),
            this.field("页面上下文上限（字符）", this.maxContextChars),
            element("p", {
              className: "scout-note",
              text: "密钥与模型供 AI 识别与 AI 评价共用，仅保存在本机油猴扩展存储（无扩展接口时回退浏览器 localStorage），不会写入 GitHub 仓库。"
            })
          ]),
          this.aiReviewSection = element("section", { className: "scout-section" }, [
            element("h3", { className: "scout-section-title" }, [
              icon(Sparkles),
              "AI 评价"
            ]),
            this.switchRow("启用 AI 评价（短评栏入口）", this.aiReviewEnabled),
            this.switchRow("识别到未写短评的作品时自动总结与生成", this.aiReviewAutoSummarize),
            this.switchRow("展开「AI 评价」时自动生成参考评价", this.aiReviewAutoGenerateOnOpen),
            this.switchRow("附带一句话看点总结", this.aiReviewShowSummary),
            element("div", { className: "scout-field-grid scout-field-grid-3" }, [
              this.field("表达风格", this.aiReviewStyle),
              this.field("默认篇幅", this.aiReviewLength),
              this.field("候选条数", this.aiReviewSuggestionCount)
            ]),
            this.switchRow("附带词盘上下文（简介、角色、声优、标签）", this.aiReviewIncludeLexicon),
            this.switchRow("附带当前页评论作为语境参考（支持 B 站评论区）", this.aiReviewIncludePageComments),
            this.switchRow("附带清洗后的页面正文与讨论文本", this.aiReviewIncludePageText),
            this.field("页面语料上限（字符）", this.aiReviewMaxPageContextChars),
            element("p", {
              className: "scout-note",
              text: `评论与页面文本共用此上限（${MIN_AI_REVIEW_PAGE_CONTEXT_CHARS}–${MAX_AI_REVIEW_PAGE_CONTEXT_CHARS} 字）；同时开启时优先给评论最多 60% 并自动去重，仅在生成或润色时读取当前页。`
            }),
            this.switchRow("提醒 AI 避免剧透", this.aiReviewAvoidSpoilers),
            this.field("补充要求（可选）", this.aiReviewExtraInstruction),
            element("details", { className: "scout-manga-details" }, [
              element("summary", { text: "自定义提示词（高级，留空用默认）" }),
              element("p", {
                className: "scout-note",
                text: `可用占位符：${AI_REVIEW_PLACEHOLDERS.join(" ")}。自定义模板会自动附加 JSON 输出格式约束。`
              }),
              this.field("系统提示词", this.aiReviewSystemPrompt),
              this.field("参考评价模板", this.aiReviewSuggestTemplate),
              this.field("润色草稿模板", this.aiReviewPolishTemplate)
            ]),
            element("div", { className: "scout-actions" }, [
              this.aiReviewResetButton,
              this.aiReviewClearCacheButton
            ]),
            element("p", {
              className: "scout-note",
              text: "复用上方 DeepSeek 密钥与模型，即使关闭「启用 AI 识别」也可单独使用；配置与 7 天参考评价缓存均仅保存在本机。"
            })
          ]),
          element("section", { className: "scout-section" }, [
            element("h3", { className: "scout-section-title" }, [
              icon(Github),
              "GitHub 番剧仓库"
            ]),
            element("div", { className: "scout-onboarding" }, [
              element("h4", { text: "先区分两个仓库" }),
              element("div", { className: "scout-repo-roles" }, [
                element("div", { className: "scout-repo-role" }, [
                  element("span", {
                    className: "scout-repo-role-label",
                    text: "公开模板仓库"
                  }),
                  element("strong", { text: TEMPLATE_REPOSITORY }),
                  element("small", {
                    text: "只提供代码、页面和脚本，不要填写到同步地址。"
                  })
                ]),
                element("div", {
                  className: "scout-repo-role scout-repo-role-own"
                }, [
                  element("span", {
                    className: "scout-repo-role-label",
                    text: "你的个人数据仓库"
                  }),
                  element("strong", { text: "owner/my-anime-life" }),
                  element("small", {
                    text: "评分、评价和 JSONL 记录都保存到这里。"
                  })
                ])
              ]),
              element("h4", { text: "四步完成配置" }),
              element("ol", {}, [
                element("li", {
                  text: "点击“用模板新建”，创建自己的个人数据仓库。推荐命名为 my-anime-life；不要直接 Fork 模板。"
                }),
                element("li", {
                  text: "创建 Fine-grained Token，只授权这个个人数据仓库，权限设为 Contents: Read and write；Token 不是账户密码。"
                }),
                element("li", {
                  text: "填写个人数据仓库地址、分支和 Token。Token 只保存在本机 Tampermonkey 存储中。"
                }),
                element("li", {
                  text: "点击“检查连接”，成功后保存。如果希望发布展示页，再把仓库 Pages 来源设为 GitHub Actions。"
                })
              ]),
              element("div", { className: "scout-onboarding-actions" }, [
                this.githubTemplateCheckButton,
                element(
                  "a",
                  {
                    className: "scout-button",
                    attrs: {
                      href: TEMPLATE_GENERATE_URL,
                      target: "_blank",
                      rel: "noreferrer"
                    }
                  },
                  [icon(GitFork), "用模板新建"]
                ),
                element(
                  "a",
                  {
                    className: "scout-button",
                    attrs: {
                      href: FINE_GRAINED_TOKEN_URL,
                      target: "_blank",
                      rel: "noreferrer"
                    }
                  },
                  [icon(ShieldCheck), "创建 Token"]
                ),
                element(
                  "a",
                  {
                    className: "scout-button",
                    attrs: {
                      href: GITHUB_PAGES_DOCS_URL,
                      target: "_blank",
                      rel: "noreferrer"
                    }
                  },
                  [icon(CircleHelp), "Pages 帮助"]
                )
              ]),
              this.githubTemplateStatus,
              this.githubSetupChecklist
            ]),
            this.switchRow("启用 GitHub 同步", this.githubEnabled),
            this.field("仓库地址", this.githubRepositoryUrl),
            element("div", { className: "scout-field-grid" }, [
              this.field("分支", this.githubBranch),
              this.field("细粒度 Token", this.githubToken)
            ]),
            element("div", { className: "scout-actions" }, [
              this.githubCheckButton,
              this.githubOpenRepoLink,
              this.githubPagesLink
            ]),
            this.githubConnectionStatus,
            element("p", {
              className: "scout-note",
              text: "同步地址必须填写你从模板生成的个人数据仓库，不能填写公开模板仓库。Fork 会复制公开分支和旧提交，无法只排除数据文件，因此不推荐。"
            })
          ]),
          element("section", { className: "scout-section" }, [
            element("h3", { className: "scout-section-title" }, [
              icon(BookOpen),
              "追漫提示词"
            ]),
            this.switchRow("要求严格防剧透", this.mangaPromptNoSpoilers),
            this.switchRow("询问跳过章节与改编改动", this.mangaPromptIncludeDifferences),
            this.switchRow("询问后续剩余篇幅", this.mangaPromptIncludeLatestGap),
            this.switchRow("附带已查到的漫画话卷参考", this.mangaPromptIncludeSourceMeta),
            this.field("补充要求（可选）", this.mangaPromptExtraInstruction),
            element("details", { className: "scout-manga-details" }, [
              element("summary", { text: "自定义模板（高级，留空用默认）" }),
              element("p", {
                className: "scout-note",
                text: "可用占位符：{title} {season} {progress} {watchedEpisode} {mangaTitle} {mangaSummary} {adaptationRange} {sourceMeta} {requirements} {extraInstruction}"
              }),
              this.field("正在追模板", this.mangaPromptWatchingTemplate),
              this.field("已看完模板", this.mangaPromptCompletedTemplate),
              this.field("待看（第 0 集）模板", this.mangaPromptPlanTemplate)
            ]),
            element("div", { className: "scout-actions" }, [
              this.mangaPromptResetButton
            ]),
            element("p", {
              className: "scout-note",
              text: "点击识别结果中的原作漫画进度条即可复制提示词；切换到「正在追」时会自动携带当前已选集数。"
            })
          ]),
          element("footer", { className: "scout-footer" }, [
            this.settingsFooterStatus,
            element("div", { className: "scout-footer-actions" }, [
              this.resetButton,
              this.saveButton
            ])
          ])
        ]
      );
      this.populateSettings(settings);
      return this.settingsView;
    }
    field(label, control) {
      return element("label", { className: "scout-field" }, [
        element("span", { text: label }),
        control
      ]);
    }
    switchRow(label, control) {
      return element("label", { className: "scout-switch" }, [
        element("span", { text: label }),
        control
      ]);
    }
    populateSettings(settings, options = {}) {
      const preserveGithubConnection = options.preserveGithubConnection === true && this.githubConnectionChecked;
      this.githubConnectionChecked = preserveGithubConnection;
      this.indexEnabled.checked = settings.index.enabled;
      this.indexSource.value = settings.index.source;
      this.customIndexUrl.value = settings.index.customIndexUrl;
      this.updateFrequency.value = settings.index.updateFrequency;
      this.regexCandidates.checked = settings.matching.useRegexCandidates;
      this.fuzzyThreshold.value = settings.matching.fuzzyThreshold;
      this.fuzzyOutput.value = Number(settings.matching.fuzzyThreshold).toFixed(2);
      this.autoAiThreshold.value = settings.matching.autoAiThreshold;
      this.autoAiOutput.value = Number(settings.matching.autoAiThreshold).toFixed(2);
      this.aiEnabled.checked = settings.ai.enabled;
      this.aiAutoFallback.checked = settings.ai.autoFallback;
      this.apiKey.value = settings.ai.apiKey;
      this.aiBaseUrl.value = settings.ai.baseUrl;
      this.aiModel.value = settings.ai.model;
      this.maxContextChars.value = settings.ai.maxContextChars;
      this.githubEnabled.checked = settings.github.enabled;
      this.githubRepositoryUrl.value = settings.github.repositoryUrl;
      this.githubBranch.value = settings.github.branch;
      this.githubToken.value = settings.github.token;
      this.githubLastSyncedAt = settings.github.lastSyncedAt;
      this.populateAiReviewSettings(settings.aiReview);
      this.populateMangaPromptSettings(settings.mangaPrompt);
      if (!preserveGithubConnection) {
        this.githubConnectionStatus.textContent = this.githubLastSyncedAt ? `上次 GitHub 保存：${formatRecordTime(this.githubLastSyncedAt)}` : "尚未检查仓库连接。";
        delete this.githubConnectionStatus.dataset.tone;
      }
      this.githubTemplateStatus.textContent = "模板状态尚未检查。创建个人仓库前建议先确认。";
      delete this.githubTemplateStatus.dataset.tone;
      this.syncCustomUrlVisibility();
      this.syncSettingsDisabledState();
      this.syncGithubRepositoryLinks();
      this.syncGithubDisabledState();
      this.updateGithubSetupChecklist();
    }
    syncCustomUrlVisibility() {
      this.customUrlField.hidden = this.indexSource.value !== INDEX_SOURCES.CUSTOM;
    }
    syncSettingsDisabledState() {
      const indexControlsDisabled = !this.indexEnabled.checked;
      this.indexSource.disabled = indexControlsDisabled;
      this.updateFrequency.disabled = indexControlsDisabled;
      this.clearIndexButton.disabled = indexControlsDisabled;
      this.customIndexUrl.disabled = indexControlsDisabled || this.indexSource.value !== INDEX_SOURCES.CUSTOM;
      const aiRecognitionDisabled = !this.aiEnabled.checked;
      const aiReviewDisabled = !this.aiReviewEnabled.checked;
      const deepSeekCredentialsDisabled = aiRecognitionDisabled && aiReviewDisabled;
      this.aiAutoFallback.disabled = aiRecognitionDisabled;
      this.apiKey.disabled = deepSeekCredentialsDisabled;
      this.aiBaseUrl.disabled = deepSeekCredentialsDisabled;
      this.aiModel.disabled = deepSeekCredentialsDisabled;
      this.maxContextChars.disabled = aiRecognitionDisabled;
      this.aiReviewAutoSummarize.disabled = aiReviewDisabled;
      this.aiReviewAutoGenerateOnOpen.disabled = aiReviewDisabled;
      this.aiReviewShowSummary.disabled = aiReviewDisabled;
      this.aiReviewStyle.disabled = aiReviewDisabled;
      this.aiReviewLength.disabled = aiReviewDisabled;
      this.aiReviewSuggestionCount.disabled = aiReviewDisabled;
      this.aiReviewIncludeLexicon.disabled = aiReviewDisabled;
      this.aiReviewIncludePageComments.disabled = aiReviewDisabled;
      this.aiReviewIncludePageText.disabled = aiReviewDisabled;
      this.aiReviewMaxPageContextChars.disabled = aiReviewDisabled || !this.aiReviewIncludePageComments.checked && !this.aiReviewIncludePageText.checked;
      this.aiReviewAvoidSpoilers.disabled = aiReviewDisabled;
      this.aiReviewExtraInstruction.disabled = aiReviewDisabled;
      this.aiReviewSystemPrompt.disabled = aiReviewDisabled;
      this.aiReviewSuggestTemplate.disabled = aiReviewDisabled;
      this.aiReviewPolishTemplate.disabled = aiReviewDisabled;
      this.aiButton.disabled = this.busy;
    }
    syncGithubRepositoryLinks() {
      let repository = null;
      try {
        repository = parseGithubRepository(this.githubRepositoryUrl.value);
      } catch {
        this.githubOpenRepoLink.hidden = true;
        this.githubOpenRepoLink.setAttribute("href", "#");
        this.githubPagesLink.href = GITHUB_PAGES_DOCS_URL;
        this.githubPagesLink.lastChild.textContent = "Pages 设置说明";
        return;
      }
      this.githubOpenRepoLink.hidden = false;
      this.githubOpenRepoLink.href = repository.webUrl;
      this.githubPagesLink.href = `${repository.webUrl}/settings/pages`;
      this.githubPagesLink.lastChild.textContent = "Pages 设置";
    }
    syncGithubDisabledState() {
      const githubDisabled = !this.githubEnabled.checked;
      this.githubRepositoryUrl.disabled = githubDisabled;
      this.githubBranch.disabled = githubDisabled;
      this.githubToken.disabled = githubDisabled;
      this.githubCheckButton.disabled = githubDisabled || this.githubConnectionChecking;
    }
    setGithubSetupStep(step, state, text) {
      step.row.dataset.state = state;
      step.status.textContent = text;
    }
    updateGithubSetupChecklist() {
      if (!this.githubSetupChecklist) {
        return;
      }
      let repository = null;
      let repositoryState = "pending";
      let repositoryText = "待填写";
      try {
        repository = parseGithubRepository(this.githubRepositoryUrl.value);
        if (repository.fullName.toLocaleLowerCase() === TEMPLATE_REPOSITORY.toLocaleLowerCase()) {
          repositoryState = "bad";
          repositoryText = "不能使用模板仓库";
        } else {
          repositoryState = "ready";
          repositoryText = repository.fullName;
        }
      } catch {
        repositoryText = this.githubRepositoryUrl.value.trim() ? "地址格式有误" : "待填写";
      }
      const tokenReady = Boolean(this.githubToken.value.trim());
      const connectionReady = this.githubConnectionChecked && repositoryState === "ready" && tokenReady;
      const syncReady = Boolean(this.githubLastSyncedAt);
      this.setGithubSetupStep(
        this.githubRepositoryStep,
        repositoryState,
        repositoryText
      );
      this.setGithubSetupStep(
        this.githubTokenStep,
        tokenReady ? "ready" : "pending",
        tokenReady ? "已填写" : "待填写"
      );
      this.setGithubSetupStep(
        this.githubConnectionStep,
        connectionReady ? "ready" : "pending",
        connectionReady ? "连接正常" : "待检查"
      );
      this.setGithubSetupStep(
        this.githubSyncStep,
        syncReady ? "ready" : "pending",
        syncReady ? formatRecordTime(this.githubLastSyncedAt) : "待完成"
      );
      const completed = [
        repositoryState === "ready",
        tokenReady,
        connectionReady,
        syncReady
      ].filter(Boolean).length;
      this.githubSetupSummary.textContent = `配置进度 ${completed}/4`;
      if (repositoryState === "bad") {
        this.githubSetupSummary.textContent += " · 同步地址不能是公开模板仓库";
      }
    }
    populateAiReviewSettings(aiReviewSettings = DEFAULT_AI_REVIEW_CONFIG) {
      const config = normalizeAiReviewConfig(aiReviewSettings);
      this.aiReviewEnabled.checked = config.enabled;
      this.aiReviewAutoSummarize.checked = config.autoSummarize;
      this.aiReviewAutoGenerateOnOpen.checked = config.autoGenerateOnOpen;
      this.aiReviewShowSummary.checked = config.showSummary;
      this.aiReviewStyle.value = config.style;
      this.aiReviewLength.value = config.length;
      this.aiReviewSuggestionCount.value = String(config.suggestionCount);
      this.aiReviewIncludeLexicon.checked = config.includeLexicon;
      this.aiReviewIncludePageComments.checked = config.includePageComments;
      this.aiReviewIncludePageText.checked = config.includePageText;
      this.aiReviewMaxPageContextChars.value = String(config.maxPageContextChars);
      this.aiReviewAvoidSpoilers.checked = config.avoidSpoilers;
      this.aiReviewExtraInstruction.value = config.extraInstruction;
      this.aiReviewSystemPrompt.value = config.systemPrompt;
      this.aiReviewSuggestTemplate.value = config.suggestTemplate;
      this.aiReviewPolishTemplate.value = config.polishTemplate;
    }
    collectAiReviewSettings() {
      return {
        enabled: this.aiReviewEnabled.checked,
        autoSummarize: this.aiReviewAutoSummarize.checked,
        autoGenerateOnOpen: this.aiReviewAutoGenerateOnOpen.checked,
        showSummary: this.aiReviewShowSummary.checked,
        style: this.aiReviewStyle.value,
        length: this.aiReviewLength.value,
        suggestionCount: Number(this.aiReviewSuggestionCount.value),
        includeLexicon: this.aiReviewIncludeLexicon.checked,
        includePageComments: this.aiReviewIncludePageComments.checked,
        includePageText: this.aiReviewIncludePageText.checked,
        maxPageContextChars: Number(this.aiReviewMaxPageContextChars.value),
        avoidSpoilers: this.aiReviewAvoidSpoilers.checked,
        extraInstruction: this.aiReviewExtraInstruction.value,
        systemPrompt: this.aiReviewSystemPrompt.value,
        suggestTemplate: this.aiReviewSuggestTemplate.value,
        polishTemplate: this.aiReviewPolishTemplate.value
      };
    }
    populateMangaPromptSettings(promptSettings = DEFAULT_MANGA_PROMPT_CONFIG) {
      const config = {
        ...DEFAULT_MANGA_PROMPT_CONFIG,
        ...promptSettings && typeof promptSettings === "object" ? promptSettings : {}
      };
      this.mangaPromptNoSpoilers.checked = Boolean(config.noSpoilers);
      this.mangaPromptIncludeDifferences.checked = Boolean(config.includeDifferences);
      this.mangaPromptIncludeLatestGap.checked = Boolean(config.includeLatestGap);
      this.mangaPromptIncludeSourceMeta.checked = Boolean(config.includeSourceMeta);
      this.mangaPromptExtraInstruction.value = String(config.extraInstruction ?? "");
      this.mangaPromptWatchingTemplate.value = String(config.watchingTemplate ?? "");
      this.mangaPromptCompletedTemplate.value = String(config.completedTemplate ?? "");
      this.mangaPromptPlanTemplate.value = String(config.planToWatchTemplate ?? "");
    }
    collectMangaPromptSettings() {
      return {
        noSpoilers: this.mangaPromptNoSpoilers.checked,
        includeDifferences: this.mangaPromptIncludeDifferences.checked,
        includeLatestGap: this.mangaPromptIncludeLatestGap.checked,
        includeSourceMeta: this.mangaPromptIncludeSourceMeta.checked,
        extraInstruction: this.mangaPromptExtraInstruction.value,
        watchingTemplate: this.mangaPromptWatchingTemplate.value,
        completedTemplate: this.mangaPromptCompletedTemplate.value,
        planToWatchTemplate: this.mangaPromptPlanTemplate.value
      };
    }
    async copyCurrentMangaPrompt() {
      if (!this.currentMangaInfo || !this.currentMangaItem) {
        return;
      }
      const isWatching = this.recordMode === WATCH_MODES.WATCHING;
      const watchedEpisode = isWatching ? this.recordWatchedEpisode ?? 0 : null;
      const title = itemDisplayTitle2(this.currentMangaItem);
      const prompt = buildMangaPrompt(
        {
          title,
          seasonLabel: seasonLabelFromItem(this.currentMangaItem),
          isWatching,
          watchedEpisode,
          mangaInfo: this.currentMangaInfo
        },
        this.settingsStore.get().mangaPrompt
      );
      const copied = await this.copyTextToClipboard(prompt);
      if (!copied) {
        this.showToast("复制失败，请检查剪贴板权限", { tone: "error" });
        return;
      }
      this.mangaSourceTrigger.classList.add("is-copied");
      this.mangaSourceCopyBadge.replaceChildren(icon(Check), "已复制");
      clearTimeout(this.mangaCopyTimer);
      this.mangaCopyTimer = setTimeout(() => {
        this.mangaSourceTrigger.classList.remove("is-copied");
        this.mangaSourceCopyBadge.replaceChildren(icon(Copy), "复制提示词");
      }, 1800);
      const progressSuffix = isWatching ? watchedEpisode === 0 ? "待看" : `第 ${watchedEpisode} 集` : "已看完";
      this.showToast(`已复制《${title}》（${progressSuffix}）追漫提示词`);
    }
    collectGithubSettings() {
      return {
        enabled: this.githubEnabled.checked,
        repositoryUrl: this.githubRepositoryUrl.value.trim(),
        branch: this.githubBranch.value.trim() || "main",
        token: this.githubToken.value.trim(),
        lastSyncedAt: this.githubLastSyncedAt
      };
    }
    githubRecordConfig(settings = this.settingsStore.get()) {
      const github = settings?.github ?? {};
      if (!github.enabled || !String(github.repositoryUrl ?? "").trim()) {
        return null;
      }
      try {
        parseGithubRepository(github.repositoryUrl);
        return github;
      } catch {
        return null;
      }
    }
    saveSettings(options = {}) {
      const previous = this.settingsStore.get();
      const settings = this.settingsStore.update({
        index: {
          enabled: this.indexEnabled.checked,
          source: this.indexSource.value,
          customIndexUrl: this.customIndexUrl.value,
          updateFrequency: this.updateFrequency.value
        },
        matching: {
          useRegexCandidates: this.regexCandidates.checked,
          fuzzyThreshold: Number(this.fuzzyThreshold.value),
          autoAiThreshold: Number(this.autoAiThreshold.value)
        },
        ai: {
          enabled: this.aiEnabled.checked,
          autoFallback: this.aiAutoFallback.checked,
          apiKey: this.apiKey.value,
          baseUrl: this.aiBaseUrl.value,
          model: this.aiModel.value,
          maxContextChars: Number(this.maxContextChars.value)
        },
        aiReview: this.collectAiReviewSettings(),
        github: this.collectGithubSettings(),
        mangaPrompt: this.collectMangaPromptSettings()
      });
      this.populateSettings(settings, {
        preserveGithubConnection: true
      });
      if (options.quiet !== true) {
        this.showToast("设置已保存");
      }
      if (options.notify !== false) {
        this.onSettingsSaved?.(settings, previous);
      }
      if (this.currentResult?.context?.pageKind === "bilibili-follow" && this.batchSection) {
        this.renderBatchCards();
      }
      const githubChanged = Boolean(previous?.github?.enabled) !== Boolean(settings?.github?.enabled) || String(previous?.github?.repositoryUrl ?? "").trim() !== String(settings?.github?.repositoryUrl ?? "").trim() || String(previous?.github?.branch ?? "").trim() !== String(settings?.github?.branch ?? "").trim() || String(previous?.github?.token ?? "").trim() !== String(settings?.github?.token ?? "").trim();
      if (githubChanged) {
        this.watchingOverviewRecords = [];
        this.watchingOverviewPage = 0;
        this.watchingOverviewFilter = WATCHING_SHELF_FILTERS.ALL;
        this.watchingOverviewRequestId += 1;
        if (this.watchingOverviewSection && !this.watchingOverviewSection.hidden && !this.currentResult) {
          this.prepareInitialPanelView();
        } else {
          this.syncWatchingBackButton();
        }
      }
      if (options.reloadGithub !== false && this.recordItem?.id && this.githubRecordConfig(settings)) {
        this.loadRemoteRecordForCurrentItem();
      }
      this.syncReviewAiAfterSettingsChange(settings);
      return settings;
    }
    resetSettings() {
      const previous = this.settingsStore.get();
      const settings = this.settingsStore.reset();
      this.populateSettings(settings);
      this.showToast("设置已恢复默认值");
      this.onSettingsSaved?.(settings, previous);
      this.recordLoadRequestId += 1;
      this.recordRemoteRecord = null;
      this.recordRemoteSource = null;
      this.clearDeleteArchivedConfirm();
      if (this.recordModeSource === "remote") {
        this.recordMode = this.recordInferredMode;
        this.recordModeSource = "auto";
      }
      this.setRecordRemoteLink(null);
      this.syncRecordWatchState();
      this.syncRecordGithubState();
      if (this.currentResult?.context?.pageKind === "bilibili-follow" && this.batchSection) {
        this.renderBatchCards();
      }
      this.syncReviewAiAfterSettingsChange(settings);
    }
    async runGithubTemplateCheck() {
      if (!this.githubRecords || this.githubTemplateChecking) {
        return;
      }
      this.githubTemplateChecking = true;
      this.githubTemplateCheckButton.classList.add("is-loading");
      this.githubTemplateCheckButton.disabled = true;
      this.githubTemplateStatus.textContent = "正在检查公开模板仓库…";
      delete this.githubTemplateStatus.dataset.tone;
      try {
        const result = await this.githubRecords.checkTemplateRepository();
        if (result.ready && result.defaultBranch === "main") {
          this.githubTemplateStatus.textContent = `${result.fullName} 已公开并启用 Template · 默认分支 main`;
          this.githubTemplateStatus.dataset.tone = "good";
        } else {
          const issues = [];
          if (result.private) {
            issues.push("仓库不是公开状态");
          }
          if (!result.isTemplate) {
            issues.push("尚未启用 Template repository");
          }
          if (result.defaultBranch !== "main") {
            issues.push(`默认分支为 ${result.defaultBranch}`);
          }
          this.githubTemplateStatus.textContent = `模板尚未就绪：${issues.join("；")}`;
          this.githubTemplateStatus.dataset.tone = "bad";
        }
      } catch (error) {
        this.githubTemplateStatus.textContent = `模板检查失败：${toErrorMessage(error)}`;
        this.githubTemplateStatus.dataset.tone = "bad";
      } finally {
        this.githubTemplateChecking = false;
        this.githubTemplateCheckButton.classList.remove("is-loading");
        this.githubTemplateCheckButton.disabled = false;
      }
    }
    async runGithubConnectionCheck() {
      if (!this.githubRecords || this.githubConnectionChecking) {
        return;
      }
      const token = this.githubToken.value.trim();
      if (!token) {
        this.githubConnectionChecked = false;
        this.githubConnectionStatus.textContent = "请先填写仅限个人数据仓库的细粒度 Token。未认证的 GitHub API 很容易触发限流。";
        this.githubConnectionStatus.dataset.tone = "bad";
        this.githubToken.focus();
        this.updateGithubSetupChecklist();
        return;
      }
      try {
        const repository = parseGithubRepository(
          this.githubRepositoryUrl.value
        );
        if (repository.fullName.toLocaleLowerCase() === TEMPLATE_REPOSITORY.toLocaleLowerCase()) {
          this.githubConnectionChecked = false;
          this.githubConnectionStatus.textContent = "当前填写的是公开模板仓库。请先用“用模板新建”创建个人数据仓库，再填写新仓库地址。";
          this.githubConnectionStatus.dataset.tone = "bad";
          this.updateGithubSetupChecklist();
          return;
        }
      } catch (error) {
        this.githubConnectionChecked = false;
        this.githubConnectionStatus.textContent = toErrorMessage(error);
        this.githubConnectionStatus.dataset.tone = "bad";
        this.updateGithubSetupChecklist();
        return;
      }
      this.githubConnectionChecking = true;
      this.githubCheckButton.classList.add("is-loading");
      this.githubConnectionStatus.textContent = "正在检查 GitHub 仓库…";
      delete this.githubConnectionStatus.dataset.tone;
      this.syncGithubDisabledState();
      try {
        const result = await this.githubRecords.checkConnection({
          enabled: this.githubEnabled.checked,
          repositoryUrl: this.githubRepositoryUrl.value,
          branch: this.githubBranch.value,
          token
        });
        if (result.canWrite === false) {
          this.githubConnectionChecked = false;
          this.githubConnectionStatus.textContent = "仓库可访问，但 Token 没有 Contents 写权限。请编辑 Token，将 Contents 设为 Read and write。";
          this.githubConnectionStatus.dataset.tone = "bad";
          return;
        }
        this.githubConnectionChecked = true;
        const visibility = result.private ? "私有仓库" : "公开仓库";
        const accessLabel = result.canWrite === true ? "可读写" : "可访问 · 写权限待实际同步确认";
        this.githubConnectionStatus.textContent = `${result.fullName} ${accessLabel} · ${visibility} · 默认分支 ${result.defaultBranch}`;
        this.githubConnectionStatus.dataset.tone = "good";
      } catch (error) {
        this.githubConnectionChecked = false;
        this.githubConnectionStatus.textContent = `连接失败：${toErrorMessage(error)}`;
        this.githubConnectionStatus.dataset.tone = "bad";
      } finally {
        this.githubConnectionChecking = false;
        this.githubCheckButton.classList.remove("is-loading");
        this.syncGithubDisabledState();
        this.updateGithubSetupChecklist();
      }
    }
    async runIndexUpdate() {
      this.updateIndexButton.disabled = true;
      try {
        await this.onUpdateIndex?.();
      } catch (error) {
        this.showToast(error.message);
      } finally {
        this.updateIndexButton.disabled = !this.indexEnabled.checked;
      }
    }
    async runClearIndex() {
      this.clearIndexButton.disabled = true;
      try {
        await this.onClearIndex?.();
        this.showToast("本地索引缓存已清除");
      } catch (error) {
        this.showToast(error.message);
      } finally {
        this.clearIndexButton.disabled = !this.indexEnabled.checked;
      }
    }
    setIndexState(state) {
      this.indexState = state;
      const version = state.sourceVersion ? ` · ${state.sourceVersion}` : "";
      const count = state.itemCount ? ` · ${state.itemCount.toLocaleString("zh-CN")} 条` : "";
      this.panelStatus.textContent = `${state.message}${count}${version}`;
      this.launcherDot.dataset.tone = stateTone(state.status);
      if (this.indexStatusLine) {
        this.indexStatusLine.textContent = `${state.message}${count}${version}`;
      }
      if (this.settingsFooterStatus) {
        this.settingsFooterStatus.textContent = state.status === INDEX_STATES.READY ? "设置保存在油猴扩展中" : state.message;
      }
      this.settingsWindowStatus.textContent = state.message;
      if (this.updateIndexButton) {
        this.updateIndexButton.disabled = !this.settingsStore.get().index.enabled || state.status === INDEX_STATES.UPDATING || state.status === INDEX_STATES.CHECKING;
      }
    }
    async copyTextToClipboard(text) {
      const value = String(text ?? "");
      if (!value) {
        return false;
      }
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(value);
          return true;
        } catch {
        }
      }
      try {
        const textarea = document.createElement("textarea");
        textarea.value = value;
        textarea.setAttribute("readonly", "");
        textarea.style.position = "fixed";
        textarea.style.top = "-9999px";
        document.body.append(textarea);
        textarea.focus();
        textarea.select();
        const ok = document.execCommand("copy");
        textarea.remove();
        return Boolean(ok);
      } catch {
        return false;
      }
    }
    getWatchingRepoContext() {
      try {
        return resolveWatchingRepoConfig(this.githubRecords?.getConfig?.());
      } catch {
        return null;
      }
    }
    watchingShelfRepoKey() {
      return this.getWatchingRepoContext()?.repoKey ?? "";
    }
    readWatchingShelfCache() {
      const repoKey = this.watchingShelfRepoKey();
      if (!repoKey) {
        return null;
      }
      const raw = readStorageRaw(WATCHING_SHELF_CACHE_KEY, "");
      if (!raw) {
        return null;
      }
      try {
        const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
        const entry = parsed?.[repoKey];
        if (!entry || !Array.isArray(entry.records)) {
          return null;
        }
        const updatedAt = Number(entry.updatedAt) || 0;
        return {
          records: normalizeWatchingShelfRecords(entry.records),
          updatedAt,
          fresh: Date.now() - updatedAt < WATCHING_SHELF_CACHE_TTL_MS
        };
      } catch {
        return null;
      }
    }
    writeWatchingShelfCache(records) {
      const repoKey = this.watchingShelfRepoKey();
      const normalized = normalizeWatchingShelfRecords(records);
      this.watchingOverviewRecords = normalized;
      if (!repoKey) {
        return normalized;
      }
      let store = {};
      try {
        const raw = readStorageRaw(WATCHING_SHELF_CACHE_KEY, "");
        const parsed = raw ? typeof raw === "string" ? JSON.parse(raw) : raw : {};
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          store = parsed;
        }
      } catch {
        store = {};
      }
      writeStorageRaw(
        WATCHING_SHELF_CACHE_KEY,
        JSON.stringify({
          ...store,
          [repoKey]: {
            records: normalized,
            updatedAt: Date.now()
          }
        })
      );
      return normalized;
    }
    upsertWatchingShelfRecord(record) {
      if (!record?.id) {
        return;
      }
      const existing = this.watchingOverviewRecords.length > 0 ? this.watchingOverviewRecords : this.readWatchingShelfCache()?.records ?? [];
      const filtered = existing.filter(
        (entry) => String(entry.id) !== String(record.id)
      );
      const updated = this.writeWatchingShelfCache([record, ...filtered]);
      this.syncWatchingBackButton();
      if (this.watchingOverviewSection && !this.watchingOverviewSection.hidden) {
        this.renderWatchingOverviewList(updated);
      }
    }
    removeWatchingShelfRecord(targetId, item = null) {
      const existing = this.watchingOverviewRecords.length > 0 ? this.watchingOverviewRecords : this.readWatchingShelfCache()?.records ?? [];
      const next = existing.filter(
        (entry) => !watchingRecordMatchesItem(entry, targetId, item)
      );
      if (next.length === existing.length) {
        return;
      }
      const updated = this.writeWatchingShelfCache(next);
      this.syncWatchingBackButton();
      if (this.watchingOverviewSection && !this.watchingOverviewSection.hidden) {
        if (updated.length > 0) {
          this.renderWatchingOverviewList(updated);
        } else {
          this.watchingOverviewSection.hidden = true;
          if (!this.restoreCachedRecognition()) {
            this.resetToIdleView();
          }
        }
      }
    }
    syncWatchingBackButton() {
      if (!this.watchingBackButton) {
        return;
      }
      this.watchingBackButton.hidden = !(this.watchingOverviewRecords.length > 0 && Boolean(this.currentResult) && this.watchingOverviewSection?.hidden !== false);
    }
    isArchivedDraft(draft) {
      if (!draft) {
        return false;
      }
      const itemId = String(draft?.selectedResult?.item?.id ?? draft?.item?.id ?? "").trim();
      const stored = itemId ? this.personalRecordStore?.get?.(itemId) : null;
      return isDraftAlreadyArchived(draft, stored);
    }
    isPendingDraft(draft) {
      if (!draft) {
        return false;
      }
      const itemId = String(draft?.selectedResult?.item?.id ?? draft?.item?.id ?? "").trim();
      const stored = itemId ? this.personalRecordStore?.get?.(itemId) : null;
      return isInitialOpenDraft(draft, stored);
    }
    hasCurrentPendingDraft() {
      if (!this.recordItem?.id) {
        return false;
      }
      if (this.recordDirty) {
        return true;
      }
      const stored = this.personalRecordStore?.get?.(this.recordItem.id) ?? null;
      const currentSnapshot = {
        rating: this.recordRating,
        review: this.reviewInput?.value ?? "",
        mode: this.recordMode,
        watchedEpisode: this.recordWatchedEpisode,
        remoteSource: this.recordRemoteSource,
        syncedFromRemote: stored?.syncedFromRemote === true
      };
      return isInitialOpenDraft(currentSnapshot, stored);
    }
    findEligibleCachedDraft({ requirePendingContent = false } = {}) {
      const currentPageDraft = this.recognitionCache?.get(location.href);
      if (currentPageDraft) {
        if (this.isArchivedDraft(currentPageDraft)) {
          this.recognitionCache?.clear(location.href);
          const itemId = currentPageDraft?.selectedResult?.item?.id ?? currentPageDraft?.item?.id;
          if (itemId) {
            this.recognitionCache?.clearItem(itemId);
          }
        } else if (!requirePendingContent || this.isPendingDraft(currentPageDraft)) {
          return { draft: currentPageDraft, pageUrl: null, crossPage: false };
        }
      }
      const staleIds = [];
      const latestOther = this.recognitionCache?.getLatest({
        excludePageUrl: location.href,
        predicate: (entry) => {
          if (this.isArchivedDraft(entry)) {
            const id = entry?.selectedResult?.item?.id ?? entry?.item?.id;
            if (id) {
              staleIds.push(id);
            }
            return false;
          }
          return !requirePendingContent || this.isPendingDraft(entry);
        }
      }) ?? null;
      for (const id of staleIds) {
        this.recognitionCache?.clearItem(id);
      }
      if (!latestOther) {
        return null;
      }
      return {
        draft: latestOther.draft,
        pageUrl: latestOther.pageUrl,
        crossPage: true
      };
    }
    resetToIdleView() {
      this.currentResult = null;
      this.selectedResult = null;
      this.recordItem = null;
      this.recordRemoteRecord = null;
      this.recordRemoteSource = null;
      this.recordDirty = false;
      this.recognitionDraftPageUrl = null;
      this.recognitionDraftCrossPage = false;
      this.autoRestoredDraft = false;
      this.episodePickerOpen = false;
      this.resetReviewLexicon({ close: true });
      this.resetReviewAi({ close: true });
      this.setSelectedCover(null);
      this.resultBadge.textContent = "等待识别";
      this.resultBadge.dataset.tone = "none";
      this.resultTitle.textContent = "尚未识别";
      this.resultSubtitle.textContent = "点击入口或“识别当前页”读取当前页面。";
      this.evidenceStrip.textContent = "";
      this.siteLink.hidden = true;
      this.bangumiLink.hidden = true;
      this.mangaSourceNote.hidden = true;
      this.watchingOverviewSection.hidden = true;
      this.resultListSection.hidden = true;
      this.titleCandidateSection.hidden = true;
      this.manualSearchSection.hidden = true;
      this.batchSection.hidden = true;
      this.recordSection.hidden = true;
      this.diagnostics.hidden = true;
      if (this.rescanButtonTextNode) {
        this.rescanButtonTextNode.textContent = "识别当前页";
      }
      this.syncWatchingBackButton();
    }
    setWatchingOverviewPage(nextPage) {
      const clamped = Math.max(0, Math.trunc(Number(nextPage) || 0));
      if (clamped === this.watchingOverviewPage) {
        return;
      }
      this.watchingOverviewPage = clamped;
      this.renderWatchingOverviewList(this.watchingOverviewRecords);
      this.watchingOverviewSection?.scrollIntoView?.({
        block: "nearest",
        behavior: "smooth"
      });
    }
    renderWatchingOverviewPager(pageModel) {
      if (!this.watchingOverviewPager) {
        return;
      }
      this.watchingOverviewPager.hidden = !pageModel.showPagination;
      if (!pageModel.showPagination) {
        this.watchingPageNumbers.replaceChildren();
        return;
      }
      this.watchingPagePrevButton.disabled = !pageModel.hasPrev;
      this.watchingPageNextButton.disabled = !pageModel.hasNext;
      const fragment = document.createDocumentFragment();
      for (const token of pageModel.pageTokens) {
        if (token === "ellipsis") {
          fragment.append(
            element("span", {
              className: "scout-watching-page-ellipsis",
              text: "…",
              attrs: { "aria-hidden": "true" }
            })
          );
          continue;
        }
        const isCurrent = token === pageModel.currentPage;
        fragment.append(
          element("button", {
            className: `scout-watching-page-num${isCurrent ? " is-active" : ""}`,
            text: String(token + 1),
            attrs: {
              type: "button",
              "aria-label": `第 ${token + 1} 页`,
              ...isCurrent ? { "aria-current": "page" } : {}
            },
            on: {
              click: () => this.setWatchingOverviewPage(token)
            }
          })
        );
      }
      this.watchingPageNumbers.replaceChildren(fragment);
    }
    renderWatchingOverviewList(records) {
      const list = Array.isArray(records) ? records : [];
      const watchingCount = filterWatchingShelfRecords(
        list,
        WATCHING_SHELF_FILTERS.WATCHING
      ).length;
      const planCount = filterWatchingShelfRecords(
        list,
        WATCHING_SHELF_FILTERS.PLAN
      ).length;
      const showFilters = watchingCount > 0 && planCount > 0;
      if (!showFilters && this.watchingOverviewFilter !== WATCHING_SHELF_FILTERS.ALL) {
        this.watchingOverviewFilter = WATCHING_SHELF_FILTERS.ALL;
        this.watchingOverviewPage = 0;
      }
      let filtered = showFilters ? filterWatchingShelfRecords(list, this.watchingOverviewFilter) : list;
      if (filtered.length === 0 && list.length > 0) {
        this.watchingOverviewFilter = WATCHING_SHELF_FILTERS.ALL;
        this.watchingOverviewPage = 0;
        filtered = list;
      }
      this.watchingOverviewCount.textContent = String(list.length);
      this.watchingOverviewHeading.hidden = showFilters;
      this.watchingFilterBar.hidden = !showFilters;
      if (showFilters) {
        const counts = {
          [WATCHING_SHELF_FILTERS.ALL]: list.length,
          [WATCHING_SHELF_FILTERS.WATCHING]: watchingCount,
          [WATCHING_SHELF_FILTERS.PLAN]: planCount
        };
        for (const [filterId, entry] of this.watchingFilterButtons.entries()) {
          const selected = filterId === this.watchingOverviewFilter;
          entry.button.classList.toggle("is-active", selected);
          entry.button.setAttribute("aria-selected", String(selected));
          entry.countEl.textContent = String(counts[filterId] ?? 0);
        }
      }
      const pageModel = buildWatchingShelfPageModel(filtered, {
        page: this.watchingOverviewPage,
        pageSize: WATCHING_SHELF_PAGE_SIZE
      });
      this.watchingOverviewPage = pageModel.currentPage;
      if (pageModel.showPagination) {
        this.watchingOverviewRange.textContent = `${pageModel.start}–${pageModel.end} / ${pageModel.totalItems}`;
        this.watchingOverviewRange.hidden = false;
      } else {
        this.watchingOverviewRange.hidden = true;
      }
      const settings = this.settingsStore.get();
      const canQuickComplete = Boolean(
        this.githubRecords && typeof this.githubRecords.archiveWatchingRecord === "function" && this.githubRecordConfig(settings) && String(settings.github.token ?? "").trim()
      );
      const anyCompleting = this.watchingCompletingIds.size > 0;
      const fragment = document.createDocumentFragment();
      for (const record of pageModel.items) {
        const isPlanToWatch = record.watchedEpisode === 0;
        const isEmptyEp = record.watchedEpisode === null;
        const epText = formatWatchedEpisode(record.watchedEpisode);
        const pill = element(
          "span",
          {
            className: `scout-watching-pill${isPlanToWatch ? " is-plan-to-watch" : isEmptyEp ? " is-empty" : ""}`
          },
          [
            element("span", {
              className: "scout-watching-pill-dot",
              attrs: { "aria-hidden": "true" }
            }),
            element("span", { text: epText })
          ]
        );
        const metaNodes = [pill];
        if (record.season?.label) {
          metaNodes.push(
            element("span", {
              className: "scout-watching-meta-text",
              text: record.season.label
            })
          );
        }
        if (hasNumericRating(record)) {
          if (record.season?.label) {
            metaNodes.push(
              element("span", {
                className: "scout-watching-meta-sep",
                text: "·",
                attrs: { "aria-hidden": "true" }
              })
            );
          }
          metaNodes.push(
            element("span", {
              className: "scout-watching-rating",
              text: `★ ${record.rating}`
            })
          );
        }
        const safeCover = normalizeCoverUrl(record.coverUrl);
        const fallbackChar = [...record.title][0] || "番";
        const thumb = element("div", {
          className: `scout-watching-thumb${isPlanToWatch ? " is-plan-to-watch" : ""}`
        });
        const renderFallback = () => {
          thumb.replaceChildren(
            element("span", {
              className: "scout-watching-thumb-fallback",
              text: fallbackChar
            })
          );
        };
        if (safeCover) {
          const img = element("img", {
            attrs: {
              src: safeCover,
              alt: "",
              loading: "lazy",
              decoding: "async",
              referrerpolicy: "no-referrer"
            },
            on: { error: renderFallback }
          });
          thumb.append(img);
        } else {
          renderFallback();
        }
        const mainButton = element(
          "button",
          {
            className: "scout-watching-item-main",
            attrs: {
              type: "button",
              title: `点击查看或更新《${record.title}》`
            },
            on: {
              click: () => this.openWatchingShelfRecord(record)
            }
          },
          [
            thumb,
            element("div", { className: "scout-watching-item-copy" }, [
              element("span", {
                className: "scout-watching-item-title",
                text: record.title
              }),
              element("div", { className: "scout-watching-item-meta" }, metaNodes)
            ])
          ]
        );
        const copyButton = element(
          "button",
          {
            className: "scout-watching-copy-btn",
            attrs: {
              type: "button",
              title: `复制番剧名：${record.title}`,
              "aria-label": `复制番剧名 ${record.title}`
            },
            on: {
              click: (event) => {
                event.stopPropagation();
                void this.copyWatchingTitle(record.title, copyButton);
              }
            }
          },
          [icon(Copy)]
        );
        const isCompleting = this.watchingCompletingIds.has(record.id);
        const completeButton = canQuickComplete ? element(
          "button",
          {
            className: `scout-watching-complete-btn${isCompleting ? " is-loading" : ""}`,
            attrs: {
              type: "button",
              title: isCompleting ? "正在标记为已看完…" : `直接标记《${record.title}》为已看完（移出正在追并加入已看完）`,
              "aria-label": `标记 ${record.title} 为已看完`,
              ...anyCompleting ? { disabled: "" } : {}
            },
            on: {
              click: (event) => {
                event.stopPropagation();
                void this.completeWatchingShelfRecord(record);
              }
            }
          },
          [icon(isCompleting ? LoaderCircle : CircleCheck, isCompleting ? "scout-spin" : "")]
        ) : null;
        fragment.append(
          element(
            "div",
            {
              className: `scout-watching-item${isPlanToWatch ? " is-plan-to-watch" : ""}`,
              attrs: { role: "listitem" },
              on: {
                click: (event) => {
                  if (event.target?.closest?.("button")) {
                    return;
                  }
                  this.openWatchingShelfRecord(record);
                }
              }
            },
            [
              mainButton,
              element("div", { className: "scout-watching-item-actions" }, [
                ...completeButton ? [completeButton] : [],
                copyButton,
                icon(ChevronRight, "scout-watching-chevron")
              ])
            ]
          )
        );
      }
      this.watchingOverviewList.replaceChildren(fragment);
      this.renderWatchingOverviewPager(pageModel);
      const pendingCandidate = this.findEligibleCachedDraft({
        requirePendingContent: true
      });
      if (pendingCandidate?.draft) {
        const draftItem = pendingCandidate.draft.selectedResult?.item ?? pendingCandidate.draft.item;
        const draftTitle = itemDisplayTitle2(draftItem) || "未命名作品";
        this.watchingDraftTitleNode.textContent = draftTitle;
        this.watchingDraftTitleNode.title = `未提交草稿：《${draftTitle}》`;
        this.watchingOverviewFooter.hidden = false;
      } else {
        this.watchingOverviewFooter.hidden = true;
      }
    }
    async copyWatchingTitle(title, triggerButton) {
      const copied = await this.copyTextToClipboard(title);
      if (!copied) {
        this.showToast("复制失败，请检查剪贴板权限", { tone: "error" });
        return;
      }
      if (triggerButton) {
        triggerButton.classList.add("is-copied");
        triggerButton.replaceChildren(icon(Check));
        const priorTimer = this.watchingCopyTimers.get(triggerButton);
        if (priorTimer) {
          clearTimeout(priorTimer);
        }
        const timer = setTimeout(() => {
          triggerButton.classList.remove("is-copied");
          triggerButton.replaceChildren(icon(Copy));
        }, 1600);
        this.watchingCopyTimers.set(triggerButton, timer);
      }
      this.showToast(`已复制《${title}》`, { tone: "success", duration: 1800 });
    }
    async completeWatchingShelfRecord(record) {
      if (!record?.id || this.watchingCompletingIds.size > 0 || !this.githubRecords) {
        return;
      }
      const settings = this.settingsStore.get();
      const writable = this.githubRecordConfig(settings) && Boolean(String(settings.github.token ?? "").trim());
      if (!writable) {
        this.showToast("请先在扩展设置中配置 GitHub 仓库与 Token。", {
          tone: "warning"
        });
        return;
      }
      const item = watchingRecordToItem(record);
      const selectedResult = {
        item,
        confidence: 1,
        matchedBy: ["watching-shelf"]
      };
      const title = itemDisplayTitle2(item) || record.title || "未命名作品";
      this.watchingCompletingIds.add(record.id);
      if (this.watchingOverviewSection && !this.watchingOverviewSection.hidden) {
        this.renderWatchingOverviewList(this.watchingOverviewRecords);
      }
      this.showToast(`正在将《${title}》移出正在追并加入已看完…`, {
        tone: "progress",
        title: "标记为已看完",
        duration: 0
      });
      try {
        const remote = await this.githubRecords.archiveWatchingRecord({
          item,
          selectedResult,
          rating: hasNumericRating(record) ? Number(record.rating) : null,
          review: String(record.review ?? ""),
          watchingRecordId: record.id,
          onProgress: (progress) => {
            const message = String(progress?.message ?? "").trim();
            const percent = Number(progress?.percent);
            const percentLabel = Number.isFinite(percent) ? ` · ${percent}%` : "";
            this.showToast(
              `${message || `正在同步《${title}》`}${percentLabel}`,
              {
                tone: progress?.phase === "retry" ? "warning" : "progress",
                title: progress?.phase === "retry" ? "正在自动重试" : "标记为已看完",
                duration: 0
              }
            );
          }
        });
        this.watchingCompletingIds.delete(record.id);
        this.personalRecordStore?.save(
          item.id,
          {
            rating: remote.record?.rating ?? (hasNumericRating(record) ? Number(record.rating) : null),
            review: remote.record?.review ?? String(record.review ?? ""),
            mode: WATCH_MODES.ARCHIVED,
            modeSource: "remote",
            watchedEpisode: null,
            remoteSource: WATCH_MODES.ARCHIVED,
            syncedFromRemote: true,
            updatedAt: remote.record?.updatedAt
          },
          { preserveUpdatedAt: true }
        );
        this.recognitionCache?.clearItem(item.id);
        if (remote.record?.id && remote.record.id !== item.id) {
          this.recognitionCache?.clearItem(remote.record.id);
        }
        const syncedAt = remote.record?.updatedAt || this.settingsStore.get().github.lastSyncedAt;
        const updatedSettings = this.settingsStore.update({
          github: {
            ...this.settingsStore.get().github,
            lastSyncedAt: syncedAt || (/* @__PURE__ */ new Date()).toISOString()
          }
        });
        this.githubLastSyncedAt = updatedSettings.github.lastSyncedAt;
        this.removeWatchingShelfRecord(remote.record?.id || record.id, item);
        if (this.recordItem?.id && watchingRecordMatchesItem(record, this.recordItem.id, this.recordItem)) {
          this.applyRemoteRecord(remote.record, WATCH_MODES.ARCHIVED);
        }
        const commitShort = remote.commit ? `（提交 ${String(remote.commit).slice(0, 7)}）` : "";
        this.showToast(
          `《${title}》已标记为已看完，已移出正在追并写入已看完档案${commitShort}。`,
          {
            tone: "success",
            title: "已标记为已看完"
          }
        );
      } catch (error) {
        this.watchingCompletingIds.delete(record.id);
        if (error instanceof DuplicateRecordError) {
          this.openWatchingShelfRecord(record);
          this.recordMode = WATCH_MODES.ARCHIVED;
          this.recordModeSource = "manual";
          this.syncRecordWatchState();
          this.pendingGithubSave = {
            item,
            selectedResult,
            aiResult: null,
            rating: hasNumericRating(record) ? Number(record.rating) : null,
            review: String(record.review ?? ""),
            mode: WATCH_MODES.ARCHIVED,
            watchedEpisode: null,
            archiveFromWatching: true,
            watchingRecordId: error.watchingRecordId || record.id
          };
          this.renderDuplicateWarning(error);
          this.setRecordStatus("发现已有档案记录 · 请选择替换评价或仍然添加", "warning");
          this.showToast("已看完档案中存在同一番剧，请在下方选择替换评价或仍然添加。", {
            tone: "warning",
            title: "需要确认归档方式",
            duration: 8e3
          });
          return;
        }
        if (this.watchingOverviewSection && !this.watchingOverviewSection.hidden) {
          this.renderWatchingOverviewList(this.watchingOverviewRecords);
        }
        this.showToast(`标记《${title}》为已看完失败：${toErrorMessage(error)}`, {
          tone: "error",
          title: "归档失败"
        });
      }
    }
    openWatchingShelfRecord(record) {
      const item = watchingRecordToItem(record);
      const selectedResult = {
        item,
        confidence: 1,
        matchedBy: ["watching-shelf"]
      };
      const matchingDraftEntry = this.recognitionCache?.getLatest?.({
        predicate: (entry) => {
          if (this.isArchivedDraft(entry)) {
            return false;
          }
          const entryItem = entry?.selectedResult?.item ?? entry?.item;
          return watchingRecordMatchesItem(record, entryItem?.id, entryItem);
        }
      }) ?? null;
      if (matchingDraftEntry?.pageUrl) {
        this.recognitionDraftPageUrl = matchingDraftEntry.pageUrl;
        this.recognitionDraftCrossPage = matchingDraftEntry.pageUrl !== location.href;
      } else {
        this.recognitionDraftPageUrl = null;
        this.recognitionDraftCrossPage = false;
      }
      this.pendingWatchingSeed = {
        ...record,
        itemId: item.id,
        draft: matchingDraftEntry?.draft ?? null
      };
      this.watchingOverviewSection.hidden = true;
      this.setResult(
        {
          status: "matched",
          best: selectedResult,
          results: [selectedResult],
          titleCandidates: [],
          context: {},
          diagnostics: []
        },
        {
          ignoreCachedSelection: true,
          cachedDraft: null,
          preserveDraftPageUrl: Boolean(matchingDraftEntry?.pageUrl)
        }
      );
      this.candidateCollapsed = true;
      this.resultListSection.hidden = true;
      this.titleCandidateSection.hidden = true;
      this.manualSearchSection.hidden = true;
      this.batchSection.hidden = true;
      this.recordSection.hidden = false;
      this.syncWatchingBackButton();
    }
    showWatchingOverview(records, { loading = false } = {}) {
      if (this.recordDirty && this.recordItem?.id) {
        this.persistRecognitionDraft({ silent: true });
      }
      this.currentResult = null;
      this.selectedResult = null;
      this.recordItem = null;
      this.recordRemoteRecord = null;
      this.recordRemoteSource = null;
      this.recordDirty = false;
      this.autoRestoredDraft = false;
      this.recognitionDraftPageUrl = null;
      this.recognitionDraftCrossPage = false;
      this.resetReviewLexicon({ close: true });
      this.resetReviewAi({ close: true });
      this.setSelectedCover(null);
      this.resultBadge.textContent = loading ? "正在同步" : "正在追番";
      this.resultBadge.dataset.tone = loading ? "none" : "watching";
      this.resultTitle.textContent = "在追清单";
      this.resultSubtitle.textContent = loading ? "正在同步仓库中的追番列表…" : "点条目更新进度，或直接识别当前页。";
      this.evidenceStrip.textContent = "";
      this.siteLink.hidden = true;
      this.bangumiLink.hidden = true;
      this.mangaSourceNote.hidden = true;
      this.resultListSection.hidden = true;
      this.titleCandidateSection.hidden = true;
      this.manualSearchSection.hidden = true;
      this.batchSection.hidden = true;
      this.recordSection.hidden = true;
      this.diagnostics.hidden = true;
      this.watchingOverviewSection.hidden = false;
      this.watchingOverviewStatus.hidden = !loading;
      this.watchingOverviewList.hidden = loading;
      this.watchingRefreshButton.disabled = loading;
      this.watchingRefreshIcon.classList.toggle("scout-spin", loading);
      if (!loading) {
        this.renderWatchingOverviewList(records);
      } else {
        this.watchingOverviewHeading.hidden = false;
        this.watchingFilterBar.hidden = true;
        this.watchingOverviewCount.textContent = "…";
        this.watchingOverviewRange.hidden = true;
        this.watchingOverviewPager.hidden = true;
        this.watchingOverviewFooter.hidden = true;
      }
      if (this.rescanButtonTextNode) {
        this.rescanButtonTextNode.textContent = "识别当前页";
      }
      this.syncWatchingBackButton();
    }
    async refreshWatchingOverview({
      force = false,
      showFallbackIfEmpty = false,
      preserveRestoredDraft = false
    } = {}) {
      if (!this.githubRecords || typeof this.githubRecords.loadWatching !== "function") {
        return [];
      }
      const repoContext = this.getWatchingRepoContext();
      if (!repoContext) {
        return [];
      }
      const requestId = ++this.watchingOverviewRequestId;
      this.watchingOverviewLoading = true;
      this.watchingRefreshButton.disabled = true;
      this.watchingRefreshIcon.classList.toggle("scout-spin", true);
      try {
        const result = await this.githubRecords.loadWatching(repoContext.config, { force });
        const normalized = this.writeWatchingShelfCache(result?.records ?? []);
        if (requestId !== this.watchingOverviewRequestId) {
          return normalized;
        }
        this.syncWatchingBackButton();
        const keepPendingDraft = preserveRestoredDraft || this.autoRestoredDraft && this.hasCurrentPendingDraft();
        const canReplaceCurrentView = !this.currentResult || this.autoRestoredDraft && !this.recordDirty && !keepPendingDraft;
        if (canReplaceCurrentView && !this.busy) {
          if (normalized.length > 0) {
            this.showWatchingOverview(normalized);
          } else if (showFallbackIfEmpty && !this.currentResult) {
            this.watchingOverviewSection.hidden = true;
            if (!this.restoreCachedRecognition({ requirePendingContent: true })) {
              this.resetToIdleView();
            }
          }
        }
        return normalized;
      } catch (error) {
        if (requestId !== this.watchingOverviewRequestId) {
          return this.watchingOverviewRecords;
        }
        if (force) {
          this.showToast(`刷新在追列表失败：${toErrorMessage(error)}`, {
            tone: "error"
          });
        }
        if (!this.currentResult && !this.busy && showFallbackIfEmpty) {
          if (this.watchingOverviewRecords.length > 0) {
            this.showWatchingOverview(this.watchingOverviewRecords);
          } else {
            this.watchingOverviewSection.hidden = true;
            if (!this.restoreCachedRecognition()) {
              this.resetToIdleView();
            }
          }
        }
        return this.watchingOverviewRecords;
      } finally {
        if (requestId === this.watchingOverviewRequestId) {
          this.watchingOverviewLoading = false;
          this.watchingRefreshButton.disabled = false;
          this.watchingRefreshIcon.classList.toggle("scout-spin", false);
        }
      }
    }
    prepareInitialPanelView() {
      const cached = this.readWatchingShelfCache();
      const hasRepo = Boolean(this.watchingShelfRepoKey());
      this.watchingOverviewRecords = cached?.records ?? [];
      const pendingDraft = this.findEligibleCachedDraft({
        requirePendingContent: true
      });
      if (pendingDraft) {
        const pendingItemId = pendingDraft.draft?.selectedResult?.item?.id ?? pendingDraft.draft?.item?.id ?? null;
        const alreadyShowingSameDraft = this.autoRestoredDraft && Boolean(this.currentResult) && this.watchingOverviewSection?.hidden !== false && Boolean(pendingItemId) && this.recordItem?.id === pendingItemId;
        if (alreadyShowingSameDraft || this.restoreCachedRecognition({ candidate: pendingDraft })) {
          this.syncWatchingBackButton();
          if (hasRepo && (!cached || !cached.fresh)) {
            void this.refreshWatchingOverview({
              force: false,
              showFallbackIfEmpty: false,
              preserveRestoredDraft: true
            });
          }
          return;
        }
      }
      if (cached && cached.records.length > 0) {
        this.showWatchingOverview(cached.records);
        if (!cached.fresh) {
          void this.refreshWatchingOverview({ force: false, showFallbackIfEmpty: true });
        }
        return;
      }
      if (hasRepo && (!cached || !cached.fresh)) {
        this.showWatchingOverview([], { loading: true });
        void this.refreshWatchingOverview({ force: false, showFallbackIfEmpty: true });
        return;
      }
      this.watchingOverviewSection.hidden = true;
      this.resetToIdleView();
    }
    setBusy(busy, message = "正在识别") {
      this.busy = busy;
      this.rescanButton.disabled = busy;
      this.aiButton.disabled = busy;
      this.panel.setAttribute("aria-busy", busy ? "true" : "false");
      this.rescanIcon.classList.toggle("scout-spin", busy);
      if (this.rescanButtonTextNode) {
        this.rescanButtonTextNode.textContent = busy ? "正在识别" : this.currentResult ? "重新识别" : "识别当前页";
      }
      if (busy) {
        this.watchingOverviewSection.hidden = true;
        this.autoRestoredDraft = false;
        this.resultBadge.textContent = message;
        this.resultBadge.dataset.tone = "none";
        this.syncWatchingBackButton();
      }
    }
    setResult(result, options = {}) {
      if (!options.preserveDraftPageUrl) {
        this.recognitionDraftPageUrl = null;
        this.recognitionDraftCrossPage = false;
      }
      this.autoRestoredDraft = Boolean(options.autoRestored);
      this.watchingOverviewSection.hidden = true;
      this.currentResult = result;
      const cachedDraft = Object.hasOwn(options, "cachedDraft") ? options.cachedDraft : options.ignoreCachedSelection ? null : this.recognitionCache?.get(location.href) ?? null;
      const cachedSelection = cachedDraft?.selectedResult?.item?.id ? cachedDraft.selectedResult : cachedDraft?.item?.id ? {
        item: cachedDraft.item,
        confidence: 0,
        matchedBy: ["local-cache"]
      } : null;
      this.selectedResult = cachedSelection ? {
        ...cachedSelection,
        bilibiliMetadata: result.bilibiliMetadata ?? cachedSelection.bilibiliMetadata ?? null,
        manualSelection: true,
        selectionSource: "local-cache"
      } : result.best ? {
        ...result.best,
        bilibiliMetadata: result.bilibiliMetadata ?? null,
        selectionSource: "automatic"
      } : null;
      this.recordDirty = false;
      this.candidateCollapsed = false;
      this.batchCards = [];
      this.batchSelectedIds.clear();
      this.batchVisibleLimit = 50;
      this.batchLoading = false;
      this.batchImporting = false;
      this.batchMessage = "";
      this.batchMessageTone = "";
      this.batchDiagnostics = [];
      this.batchTotal = 0;
      this.batchProgress = null;
      clearTimeout(this.batchProgressRenderTimer);
      this.batchProgressRenderTimer = null;
      this.batchScanRequestId += 1;
      this.renderRecognitionResult(result);
      if (cachedSelection) {
        this.showToast(
          this.recognitionDraftCrossPage ? "已载入最近未提交草稿" : "已恢复本机尚未同步的识别草稿"
        );
      }
      if (this.rescanButtonTextNode) {
        this.rescanButtonTextNode.textContent = "重新识别";
      }
      this.syncWatchingBackButton();
    }
    renderRecognitionResult(result) {
      this.resultListSection.hidden = false;
      this.renderSelectedResult();
      this.renderTitleCandidates(result.titleCandidates);
      this.renderEvidence(result);
      this.renderDiagnostics(result.diagnostics);
      this.scheduleBatchCards();
    }
    renderSelectedResult() {
      const result = this.currentResult ?? {
        aiResult: null,
        results: [],
        status: "unmatched",
        titleCandidates: []
      };
      const selected = this.selectedResult;
      const item = selected?.item ?? null;
      const aiTitle = result.aiResult?.title;
      const fallbackTitle = result.titleCandidates?.[0]?.title;
      const title = itemDisplayTitle2(item) || aiTitle || fallbackTitle || "未识别到番剧";
      const confidence = selected?.confidence ?? result.aiResult?.confidence ?? 0;
      const statusLabels = {
        matched: "精确匹配",
        ambiguous: "可能匹配",
        unmatched: "未找到可靠匹配"
      };
      this.resultTitle.textContent = title;
      const isFromWatchingShelf = Boolean(
        selected?.matchedBy?.includes("watching-shelf")
      );
      this.resultBadge.textContent = isFromWatchingShelf ? "正在追番" : selected?.manualSelection ? "已选定候选" : statusLabels[result.status] ?? "识别完成";
      this.resultBadge.dataset.tone = isFromWatchingShelf ? "watching" : confidenceTone(confidence);
      if (item) {
        const displayTitle = itemDisplayTitle2(item);
        const alternateNames = (Array.isArray(item.names) ? item.names : []).filter((name) => name !== displayTitle).slice(0, 3);
        const metadata = [
          seasonLabelFromItem(item),
          item.year,
          TYPE_LABELS[item.type] ?? item.type,
          alternateNames.join(" / ")
        ].filter(Boolean);
        this.resultSubtitle.textContent = metadata.join(" · ") || "已命中本地番剧索引";
      } else if (result.aiResult?.reason) {
        this.resultSubtitle.textContent = result.aiResult.reason;
      } else if (fallbackTitle) {
        this.resultSubtitle.textContent = `页面标题候选：${fallbackTitle}`;
      } else {
        this.resultSubtitle.textContent = "当前页面没有足够的番剧信息。";
      }
      const bilibiliId = item?.sites?.bilibili;
      this.siteLink.hidden = !bilibiliId;
      if (bilibiliId) {
        this.siteLink.href = `https://www.bilibili.com/bangumi/media/md${bilibiliId}`;
        this.siteLink.title = "在哔哩哔哩查看当前番剧";
      } else {
        this.siteLink.removeAttribute("href");
        this.siteLink.removeAttribute("title");
      }
      const bangumiId = String(item?.sites?.bangumi ?? "").trim();
      this.bangumiLink.hidden = !bangumiId;
      if (bangumiId) {
        this.bangumiLink.href = `https://bgm.tv/subject/${encodeURIComponent(bangumiId)}`;
        this.bangumiLink.title = "在 Bangumi 查看当前番剧条目";
      } else {
        this.bangumiLink.removeAttribute("href");
        this.bangumiLink.removeAttribute("title");
      }
      this.renderSelectedCover(item);
      this.renderMangaSource(item);
      this.renderResultRows(this.resultList, result.results, {
        emptyText: "本地索引没有返回候选，可尝试手动搜索或 AI 识别。",
        selectedId: item?.id ?? null,
        onSelect: (row) => this.selectResultRow(row, "候选结果")
      });
      this.renderPersonalRecord(item);
    }
    setSelectedCover(url) {
      const safeUrl = normalizeCoverUrl(url);
      this.currentCoverUrl = safeUrl;
      this.coverFrame.disabled = !safeUrl;
      this.coverFrame.classList.toggle("has-cover", Boolean(safeUrl));
      this.coverFrame.hidden = !safeUrl;
      this.resultHead.classList.toggle("has-cover", Boolean(safeUrl));
      if (safeUrl) {
        this.coverImage.src = safeUrl;
        this.coverImage.alt = this.recordItem ? `${itemDisplayTitle2(this.recordItem)} 封面` : "番剧封面";
      } else {
        this.coverImage.removeAttribute("src");
      }
    }
    renderSelectedCover(item) {
      const requestId = ++this.coverRequestId;
      const isCurrentPageItem = Boolean(item?.id) && this.currentResult?.best?.item?.id === item.id;
      const pageCoverUrl = isCurrentPageItem ? this.currentResult?.bilibiliMetadata?.coverUrl : null;
      const directUrl = normalizeCoverUrl(item?.coverUrl || pageCoverUrl);
      if (item && directUrl && !item.coverUrl) {
        item.coverUrl = directUrl;
      }
      this.setSelectedCover(directUrl);
      if (!item || item?.coverUrl || pageCoverUrl || !this.coverResolver) {
        return;
      }
      Promise.resolve(this.coverResolver(item)).then((url) => {
        if (requestId === this.coverRequestId && url) {
          item.coverUrl = normalizeCoverUrl(url);
          this.setSelectedCover(item.coverUrl);
        }
      }).catch(() => {
      });
    }
    setMangaSourceInfo(info, item = null) {
      const summary = info ? formatMangaSourceSummary(info) : null;
      clearTimeout(this.mangaCopyTimer);
      this.mangaSourceTrigger.classList.remove("is-copied");
      this.mangaSourceCopyBadge.replaceChildren(icon(Copy), "复制提示词");
      if (!summary) {
        this.currentMangaInfo = null;
        this.currentMangaItem = null;
        this.mangaSourceNote.hidden = true;
        this.mangaSourceSummary.textContent = "";
        this.mangaSourceLinks.replaceChildren();
        this.mangaSourceRange.textContent = "";
        this.mangaSourceRange.hidden = true;
        return;
      }
      this.currentMangaInfo = info;
      this.currentMangaItem = item;
      const animeTitle = item ? itemDisplayTitle2(item) : "";
      const showMangaTitle = Boolean(info.title) && normalizeMangaTitle(info.title) !== normalizeMangaTitle(animeTitle);
      const headlineParts = [];
      if (showMangaTitle) {
        headlineParts.push(`《${info.title}》`);
      }
      if (summary.summaryText) {
        headlineParts.push(summary.summaryText);
      }
      this.mangaSourceSummary.textContent = headlineParts.join(" · ");
      this.mangaSourceTrigger.title = summary.sourceLabel ? `点击复制 AI 追漫提示词（来源：${summary.sourceLabel}）` : "点击复制 AI 追漫提示词";
      this.mangaSourceLinks.replaceChildren();
      for (const [key, label] of [
        ["bangumi", "Bangumi"],
        ["anilist", "AniList"],
        ["mangaupdates", "MU"]
      ]) {
        const href = safeHttpUrl(info.links?.[key]);
        if (!href) {
          continue;
        }
        this.mangaSourceLinks.append(
          element(
            "a",
            {
              className: "scout-manga-link",
              attrs: {
                href,
                target: "_blank",
                rel: "noreferrer noopener"
              },
              text: label
            }
          )
        );
      }
      this.mangaSourceLinks.hidden = this.mangaSourceLinks.childElementCount === 0;
      if (summary.adaptationText) {
        this.mangaSourceRange.textContent = `动画对应：${summary.adaptationText}`;
        this.mangaSourceRange.hidden = false;
      } else {
        this.mangaSourceRange.textContent = "";
        this.mangaSourceRange.hidden = true;
      }
      this.mangaSourceNote.hidden = false;
    }
    renderMangaSource(item) {
      const requestId = ++this.mangaRequestId;
      if (!item || !this.mangaSourceResolver) {
        this.setMangaSourceInfo(null);
        return;
      }
      const peeked = this.mangaSourceResolver.peek?.(item);
      if (peeked?.hit) {
        this.setMangaSourceInfo(peeked.info, item);
        return;
      }
      this.setMangaSourceInfo(null);
      Promise.resolve(this.mangaSourceResolver(item)).then((info) => {
        if (requestId === this.mangaRequestId) {
          this.setMangaSourceInfo(info, item);
        }
      }).catch(() => {
      });
    }
    renderResultRows(container, rows, options = {}) {
      container.replaceChildren();
      if (!rows?.length) {
        container.append(
          element("div", {
            className: "scout-empty",
            text: options.emptyText ?? "没有结果"
          })
        );
        return;
      }
      for (const row of rows.slice(0, 10)) {
        const item = row.item ?? row;
        const confidence = row.confidence ?? 0;
        const methods = Array.isArray(row.matchedBy) ? row.matchedBy.join(" / ") : row.matchedBy;
        const selected = options.selectedId === item.id;
        const selectable = typeof options.onSelect === "function";
        const displayTitle = itemDisplayTitle2(item);
        const originalTitle = item.title && item.title !== displayTitle ? item.title : null;
        const content = [
          element("div", { className: "scout-list-copy" }, [
            element("div", {}, [
              element("div", {
                className: "scout-list-title",
                text: displayTitle
              }),
              element("div", {
                className: "scout-list-meta",
                text: [
                  item.year,
                  TYPE_LABELS[item.type] ?? item.type,
                  originalTitle,
                  methods
                ].filter(Boolean).join(" · ")
              })
            ])
          ]),
          element("span", { className: "scout-row-tail" }, [
            element("span", {
              className: "scout-score",
              text: options.showConfidence === false ? String(confidence) : formatConfidence(confidence)
            }),
            selectable ? element("span", {
              className: "scout-row-check",
              attrs: { "aria-hidden": "true" }
            }, [icon(Check)]) : null
          ])
        ];
        const rowNode = element(selectable ? "button" : "div", {
          className: `scout-list-row${selected ? " is-selected" : ""}`,
          dataset: { itemId: item.id },
          attrs: selectable ? {
            type: "button",
            "aria-pressed": selected ? "true" : "false"
          } : {},
          on: selectable ? { click: () => options.onSelect(row) } : {}
        }, content);
        container.append(rowNode);
      }
    }
    renderTitleCandidates(candidates) {
      const rows = (candidates ?? []).slice(0, 8);
      this.titleCandidateSection.hidden = rows.length === 0;
      this.titleCandidateList.replaceChildren();
      for (const candidate of rows) {
        this.titleCandidateList.append(
          element(
            "button",
            {
              className: "scout-suggestion",
              dataset: { source: candidate.source },
              attrs: {
                type: "button",
                title: `${candidate.title} · ${sourceLabel(candidate.source)}`
              },
              on: { click: () => this.useTitleCandidate(candidate) }
            },
            [
              element("span", {
                className: "scout-suggestion-title",
                text: candidate.title
              }),
              element("span", {
                className: "scout-suggestion-source",
                text: sourceLabel(candidate.source)
              })
            ]
          )
        );
      }
    }
    renderEvidence(result) {
      const context = result.context ?? {};
      const evidence = [];
      if (context.summary) {
        evidence.push({ icon: List, label: "简介已读取" });
      }
      if (context.comments?.length) {
        evidence.push({
          icon: MessageSquareText,
          label: `评论 ${context.comments.length} 条`
        });
      }
      if (context.titleMentions?.length) {
        evidence.push({
          icon: Sparkles,
          label: `标题线索 ${context.titleMentions.length} 条`
        });
      }
      if (result.aiResult) {
        evidence.push({ icon: Bot, label: "AI 已参与" });
      }
      this.evidenceStrip.replaceChildren();
      this.evidenceStrip.hidden = evidence.length === 0;
      for (const entry of evidence) {
        this.evidenceStrip.append(
          element("span", { className: "scout-evidence-item" }, [
            icon(entry.icon),
            entry.label
          ])
        );
      }
    }
    selectResultRow(row, selectionSource = "候选结果") {
      if (!row?.item?.id) {
        return;
      }
      this.recognitionDraftPageUrl = null;
      this.recognitionDraftCrossPage = false;
      const usesCurrentBilibiliItem = row.item.id === this.currentResult?.best?.item?.id;
      this.selectedResult = {
        ...row,
        bilibiliMetadata: usesCurrentBilibiliItem ? this.currentResult?.bilibiliMetadata ?? null : null,
        manualSelection: true,
        selectionSource
      };
      this.recordDirty = false;
      this.renderSelectedResult();
      this.renderBatchCards();
      this.renderManualSearchRows(this.manualSearchRows);
      this.collapseCandidatesForRecord();
      this.showToast(`已选择：${itemDisplayTitle2(row.item)}`);
    }
    collapseCandidatesForRecord() {
      this.candidateCollapsed = true;
      this.manualSearchSection.hidden = true;
      this.batchSection.hidden = true;
      this.resultListSection.hidden = true;
      this.titleCandidateSection.hidden = true;
      this.recordSection.hidden = false;
      requestAnimationFrame(() => {
        this.recordSection.scrollIntoView({
          block: "nearest",
          behavior: "smooth"
        });
        this.recordSection.focus({ preventScroll: true });
      });
    }
    showCandidateSelection() {
      this.candidateCollapsed = false;
      this.resultListSection.hidden = false;
      this.titleCandidateSection.hidden = this.titleCandidateList.childElementCount === 0;
      this.batchSection.hidden = this.batchList.childElementCount === 0;
      const hasManualQuery = Boolean(this.searchInput.value.trim());
      this.manualSearchSection.hidden = !hasManualQuery;
      const target = hasManualQuery ? this.manualSearchSection : this.resultListSection;
      target.scrollIntoView({ block: "nearest", behavior: "smooth" });
      if (hasManualQuery) {
        this.searchInput.focus({ preventScroll: true });
      }
    }
    useTitleCandidate(candidate) {
      const rows = this.recognizer.search(candidate.title, { limit: 10 });
      this.searchInput.value = candidate.title;
      this.manualSearchSection.hidden = false;
      this.renderManualSearchRows(rows);
      if (!rows.length) {
        this.showToast(`索引中没有找到“${candidate.title}”`);
        return;
      }
      this.selectResultRow(rows[0], "识别线索");
    }
    renderManualSearchRows(rows = this.manualSearchRows) {
      this.manualSearchRows = rows;
      this.renderResultRows(this.manualSearchResults, rows, {
        emptyText: "没有搜索到番剧。",
        selectedId: this.selectedResult?.item?.id ?? null,
        onSelect: (row) => this.selectResultRow(row, "索引搜索")
      });
    }
    scheduleRecognitionDraftSave(delay = 300) {
      clearTimeout(this.draftSaveTimer);
      if (!this.recordItem?.id) {
        return;
      }
      this.draftSaveTimer = setTimeout(() => {
        this.draftSaveTimer = null;
        this.persistRecognitionDraft();
      }, delay);
    }
    activeRecognitionDraftPageUrl() {
      return this.recognitionDraftPageUrl || location.href;
    }
    effectiveRemoteSource() {
      if (this.recordRemoteRecord?.source) {
        return normalizeWatchMode(
          this.recordRemoteRecord.source,
          WATCH_MODES.ARCHIVED
        );
      }
      if (this.recordRemoteRecord?.id) {
        return this.recordRemoteRecord.path === WATCHING_JSONL_PATH ? WATCH_MODES.WATCHING : WATCH_MODES.ARCHIVED;
      }
      return this.recordRemoteSource;
    }
    isLockedArchived() {
      return this.effectiveRemoteSource() === WATCH_MODES.ARCHIVED;
    }
    isKnownWatching() {
      return this.effectiveRemoteSource() === WATCH_MODES.WATCHING;
    }
    currentWatchingRecordId() {
      if (this.recordRemoteRecord?.id && this.isKnownWatching()) {
        return String(this.recordRemoteRecord.id);
      }
      return null;
    }
    currentArchivedRecordId() {
      if (this.recordRemoteRecord?.id && this.isLockedArchived()) {
        return String(this.recordRemoteRecord.id);
      }
      return null;
    }
    inferRecordWatchMode(item) {
      const inferred = inferWatchMode(item);
      this.recordInferredMode = inferred.mode;
      this.recordInferredReason = inferred.reason;
      return inferred;
    }
    selectWatchMode(nextMode) {
      const normalized = normalizeWatchMode(nextMode, null);
      if (!this.recordItem || this.busy || this.recordSaving || !normalized) {
        return;
      }
      if (normalized === WATCH_MODES.WATCHING && this.isLockedArchived()) {
        this.syncRecordWatchState();
        this.syncRecordGithubState();
        this.showToast("这部番剧已在已评分档案库中，无法切换为正在追。", {
          tone: "warning"
        });
        return;
      }
      if (this.recordMode === normalized && this.recordModeSource === "manual") {
        return;
      }
      this.recordMode = normalized;
      this.recordModeSource = "manual";
      this.enterRecordFocusMode();
      this.recordDirty = true;
      this.clearDuplicateWarning();
      this.clearDeleteArchivedConfirm();
      this.setRecordStatus("正在缓存本机草稿", "progress");
      if (normalized === WATCH_MODES.WATCHING) {
        this.ensureRecordTotalEpisodes(this.recordItem);
      } else {
        this.episodePickerOpen = false;
      }
      this.syncRecordWatchState();
      this.syncRecordGithubState();
      this.scheduleRecognitionDraftSave();
    }
    seedRecordTotalEpisodes(item) {
      this.episodeLoadRequestId += 1;
      this.pendingCatchUpToLatest = false;
      const direct = extractItemTotalEpisodes(item);
      const hasBangumi = Boolean(String(item?.sites?.bangumi ?? "").trim());
      const peeked = this.episodeCountResolver?.peek?.(item) ?? null;
      if (peeked) {
        this.recordTotalEpisodes = peeked.totalEpisodes ?? direct;
        this.recordTotalEpisodesSource = peeked.source ?? (this.recordTotalEpisodes !== null ? "index" : hasBangumi ? "idle" : "none");
        this.recordAiredEpisodes = sanitizeWatchedEpisode(peeked.airedEpisodes, null);
        this.recordEpisodesCompleted = Boolean(peeked.isCompleted);
        this.recordAiredEpisodesSource = peeked.airedSource ?? (hasBangumi ? "idle" : "none");
        return;
      }
      this.recordTotalEpisodes = direct;
      this.recordTotalEpisodesSource = direct !== null ? "index" : hasBangumi ? "idle" : "none";
      this.recordAiredEpisodes = null;
      this.recordEpisodesCompleted = false;
      this.recordAiredEpisodesSource = hasBangumi ? "idle" : "none";
    }
    isRecordItemEnded(item = this.recordItem) {
      if (this.recordEpisodesCompleted || this.recordAiredEpisodesSource === "index-ended") {
        return true;
      }
      const raw = String(item?.end ?? item?.season?.end ?? "").trim();
      if (!raw) {
        return false;
      }
      const endMs = Date.parse(raw);
      return Number.isFinite(endMs) && endMs < Date.now();
    }
    getLatestEpisodeState() {
      return resolveLatestWatchableEpisode({
        airedEpisodes: this.recordAiredEpisodes,
        totalEpisodes: this.recordTotalEpisodes,
        isCompleted: this.recordEpisodesCompleted,
        isEnded: this.isRecordItemEnded()
      });
    }
    applyCatchUpToLatest({ notifyUnavailable = false } = {}) {
      if (!this.recordItem || this.busy || this.recordSaving || this.recordMode !== WATCH_MODES.WATCHING) {
        return;
      }
      const latest = this.getLatestEpisodeState();
      if (latest.episode !== null) {
        if (this.recordWatchedEpisode === latest.episode) {
          this.syncRecordWatchState({ preserveInput: true });
          this.syncRecordGithubState();
          return;
        }
        this.selectWatchedEpisode(latest.episode);
        return;
      }
      if (notifyUnavailable) {
        if (latest.status === "unreleased") {
          this.showToast("Bangumi 显示该番剧暂未开播。", { tone: "info" });
        } else {
          this.showToast("暂未获取到最新已播集数，请点击「选集」手动选择。", {
            tone: "warning"
          });
        }
      }
      this.syncRecordWatchState({ preserveInput: true });
      this.syncRecordGithubState();
    }
    catchUpToLatestEpisode() {
      if (!this.recordItem || this.busy || this.recordSaving || this.recordMode !== WATCH_MODES.WATCHING) {
        return;
      }
      const latest = this.getLatestEpisodeState();
      if (latest.episode !== null) {
        this.applyCatchUpToLatest();
        return;
      }
      if (latest.status === "unreleased") {
        this.showToast("Bangumi 显示该番剧暂未开播。", { tone: "info" });
        return;
      }
      const hasBangumi = Boolean(String(this.recordItem?.sites?.bangumi ?? "").trim());
      if (hasBangumi && (this.recordAiredEpisodesSource === "idle" || this.recordAiredEpisodesSource === "error")) {
        this.pendingCatchUpToLatest = true;
        this.ensureRecordTotalEpisodes(this.recordItem, { force: true });
        return;
      }
      this.applyCatchUpToLatest({ notifyUnavailable: true });
    }
    ensureRecordTotalEpisodes(item, { force = false } = {}) {
      if (!item?.id || !this.episodeCountResolver) {
        return;
      }
      const hasBangumi = Boolean(String(item?.sites?.bangumi ?? "").trim());
      const needsTotal = this.recordTotalEpisodesSource === "idle";
      const needsAired = hasBangumi && this.recordAiredEpisodesSource === "idle";
      if (!force && !needsTotal && !needsAired) {
        return;
      }
      const requestId = ++this.episodeLoadRequestId;
      const itemId = item.id;
      if (needsTotal || force && this.recordTotalEpisodes === null) {
        this.recordTotalEpisodesSource = "loading";
      }
      if (hasBangumi && (needsAired || force)) {
        this.recordAiredEpisodesSource = "loading";
      }
      this.renderEpisodePicker();
      Promise.resolve(this.episodeCountResolver(item, { force })).then((result) => {
        if (requestId !== this.episodeLoadRequestId || this.recordItem?.id !== itemId) {
          return;
        }
        const resolvedTotal = result?.totalEpisodes ?? this.recordTotalEpisodes ?? null;
        this.recordTotalEpisodes = resolvedTotal;
        this.recordTotalEpisodesSource = result?.source ?? (resolvedTotal !== null ? "index" : "empty");
        this.recordAiredEpisodes = sanitizeWatchedEpisode(result?.airedEpisodes, null);
        this.recordEpisodesCompleted = Boolean(result?.isCompleted);
        this.recordAiredEpisodesSource = result?.airedSource ?? (this.recordAiredEpisodes !== null ? "bangumi" : "empty");
        this.episodePickerPage = episodePageForValue(this.recordWatchedEpisode);
        const shouldCatchUp = this.pendingCatchUpToLatest;
        this.pendingCatchUpToLatest = false;
        if (shouldCatchUp) {
          this.applyCatchUpToLatest({ notifyUnavailable: true });
          return;
        }
        this.syncRecordWatchState({ preserveInput: true });
        this.syncRecordGithubState();
      }).catch(() => {
        if (requestId !== this.episodeLoadRequestId || this.recordItem?.id !== itemId) {
          return;
        }
        if (this.recordTotalEpisodes === null) {
          this.recordTotalEpisodesSource = "error";
        }
        if (hasBangumi) {
          this.recordAiredEpisodesSource = "error";
        }
        const shouldCatchUp = this.pendingCatchUpToLatest;
        this.pendingCatchUpToLatest = false;
        if (shouldCatchUp) {
          this.showToast("暂未获取到最新已播集数，请点击「选集」手动选择。", {
            tone: "warning"
          });
        }
        this.syncRecordWatchState({ preserveInput: true });
        this.syncRecordGithubState();
      });
    }
    toggleEpisodePicker() {
      if (!this.recordItem || this.busy || this.recordSaving) {
        return;
      }
      this.episodePickerOpen = !this.episodePickerOpen;
      if (this.episodePickerOpen) {
        this.episodePickerPage = episodePageForValue(this.recordWatchedEpisode);
        this.ensureRecordTotalEpisodes(this.recordItem, {
          force: this.recordTotalEpisodesSource === "error" || this.recordAiredEpisodesSource === "error"
        });
      }
      this.renderEpisodePicker();
    }
    setEpisodePickerPage(nextPage) {
      const model = buildEpisodePageModel({
        totalEpisodes: this.recordTotalEpisodes,
        selectedEpisode: this.recordWatchedEpisode,
        page: nextPage
      });
      this.episodePickerPage = model.currentPage;
      this.renderEpisodePicker();
    }
    selectWatchedEpisode(nextValue) {
      if (!this.recordItem || this.busy || this.recordSaving) {
        return;
      }
      const sanitized = sanitizeWatchedEpisode(nextValue, null);
      this.recordWatchedEpisode = sanitized;
      this.episodeInput.value = sanitized === null ? "" : String(sanitized);
      this.episodePickerPage = episodePageForValue(sanitized);
      this.enterRecordFocusMode();
      this.recordDirty = true;
      this.clearDuplicateWarning();
      this.setRecordStatus("正在缓存本机草稿", "progress");
      this.syncRecordWatchState();
      this.syncRecordGithubState();
      this.scheduleRecognitionDraftSave();
    }
    episodeSourceDescription(model) {
      const isLoading = this.recordTotalEpisodesSource === "loading" || this.recordAiredEpisodesSource === "loading";
      if (isLoading) {
        return "正在从 Bangumi 获取集数与最新播映进度，当前也可直接翻页点选。";
      }
      const pageSuffix = model.showPagination ? `，共 ${model.totalPages} 页` : "";
      const latest = this.getLatestEpisodeState();
      const prefix = this.recordTotalEpisodesSource === "index" && this.recordAiredEpisodesSource === "index-ended" ? "索引" : this.recordAiredEpisodesSource === "bangumi" || this.recordTotalEpisodesSource === "bangumi" ? "Bangumi " : this.recordTotalEpisodesSource === "index" ? "索引" : "";
      if (latest.episode !== null && model.knownTotal) {
        return latest.status === "completed" && latest.episode >= model.knownTotal ? `${prefix}已完结，共 ${model.knownTotal} 集${pageSuffix}` : `${prefix}已播 ${latest.episode} / 共 ${model.knownTotal} 集${pageSuffix}`;
      }
      if (latest.episode !== null) {
        return `${prefix}已播至第 ${latest.episode} 集，总集数未知，可翻页点选或直接输入。`;
      }
      if (latest.status === "unreleased") {
        return model.knownTotal ? `${prefix}共 ${model.knownTotal} 集，暂未播出正片，可先记为待看。` : "Bangumi 显示暂未播出正片，可先记为待看。";
      }
      if (this.recordTotalEpisodesSource === "error" || this.recordAiredEpisodesSource === "error") {
        return model.knownTotal ? `共 ${model.knownTotal} 集，暂未获取到最新已播集数，可点选或点「追至最新」重试。` : "暂未获取到 Bangumi 播映进度，可翻页点选或直接输入。";
      }
      if (this.recordTotalEpisodesSource === "index" && model.knownTotal) {
        return `索引共 ${model.knownTotal} 集${pageSuffix}`;
      }
      if (this.recordTotalEpisodesSource === "bangumi" && model.knownTotal) {
        return `Bangumi 共 ${model.knownTotal} 集${pageSuffix}`;
      }
      return "索引未包含总集数，可翻页点选或直接输入集数。";
    }
    syncEpisodeLatestButton(disabled) {
      if (!this.episodeLatestButton || !this.episodeLatestLabel) {
        return;
      }
      const selected = this.recordWatchedEpisode;
      const isLoading = this.recordAiredEpisodesSource === "loading";
      const latest = this.getLatestEpisodeState();
      const hasBangumi = Boolean(String(this.recordItem?.sites?.bangumi ?? "").trim());
      const canRetry = hasBangumi && (this.recordAiredEpisodesSource === "error" || this.recordAiredEpisodesSource === "idle");
      let label = "追至最新";
      let ariaLabel = "追至最新已播集数";
      let title = "一键设为最新已播集数";
      let buttonDisabled = disabled;
      let isCaughtUp = false;
      if (isLoading) {
        label = this.pendingCatchUpToLatest ? "查询中…" : "追至最新";
        title = "正在从 Bangumi 获取最新已播集数…";
        ariaLabel = title;
        buttonDisabled = true;
      } else if (latest.episode !== null) {
        const targetText = latest.status === "completed" ? `第 ${latest.episode} 集（已完结）` : `第 ${latest.episode} 集（最新已播）`;
        if (selected !== null && selected >= latest.episode) {
          label = "已最新";
          isCaughtUp = true;
          buttonDisabled = true;
          ariaLabel = `已追至最新，${targetText}`;
          title = `当前已追至${targetText}`;
        } else {
          label = "追至最新";
          ariaLabel = `追至${targetText}`;
          title = `一键设为${targetText}`;
        }
      } else if (latest.status === "unreleased") {
        label = "暂未开播";
        buttonDisabled = true;
        ariaLabel = "Bangumi 显示暂未播出正片集数";
        title = ariaLabel;
      } else if (canRetry) {
        label = "追至最新";
        ariaLabel = "重新获取并追至最新已播集数";
        title = this.recordAiredEpisodesSource === "error" ? "上次获取播映进度失败，点击重试并追至最新" : "点击获取 Bangumi 最新已播集数";
      } else {
        label = "追至最新";
        buttonDisabled = true;
        ariaLabel = "暂未获取到最新已播集数，请手动选集";
        title = ariaLabel;
      }
      const nextIconState = isCaughtUp ? "caught-up" : "latest";
      if (this.episodeLatestIcon && this.episodeLatestIconState !== nextIconState) {
        this.episodeLatestIcon.replaceChildren(icon(isCaughtUp ? Check : FastForward));
        this.episodeLatestIconState = nextIconState;
      }
      this.episodeLatestLabel.textContent = label;
      this.episodeLatestButton.classList.toggle("is-caught-up", isCaughtUp);
      this.episodeLatestButton.disabled = buttonDisabled;
      this.episodeLatestButton.setAttribute("aria-label", ariaLabel);
      this.episodeLatestButton.title = title;
    }
    renderEpisodePicker() {
      if (!this.episodePicker || !this.episodePickerToggleButton) {
        return;
      }
      const isWatching = this.recordMode === WATCH_MODES.WATCHING;
      const isOpen = isWatching && this.episodePickerOpen;
      const disabled = !this.recordItem?.id || !this.personalRecordStore || this.recordSaving;
      const selected = this.recordWatchedEpisode;
      const isPlanToWatch = isWatching ? selected === 0 : sanitizeWatchedEpisode(
        this.recordRemoteRecord?.record?.watchedEpisode ?? selected,
        null
      ) === 0;
      this.episodeRow.classList.toggle("is-picker-open", isOpen);
      this.episodeRow.classList.toggle("is-plan-to-watch", isPlanToWatch);
      this.episodeValue.classList.toggle("is-plan-to-watch", isPlanToWatch);
      this.syncEpisodeLatestButton(disabled);
      this.episodePicker.hidden = !isOpen;
      this.episodePickerToggleButton.setAttribute(
        "aria-expanded",
        isOpen ? "true" : "false"
      );
      this.episodePickerToggleLabel.textContent = isOpen ? "收起" : "选集";
      this.episodePickerToggleButton.disabled = disabled;
      if (!isOpen) {
        return;
      }
      const model = buildEpisodePageModel({
        totalEpisodes: this.recordTotalEpisodes,
        selectedEpisode: selected,
        page: this.episodePickerPage
      });
      this.episodePickerPage = model.currentPage;
      this.episodeClearButton.classList.toggle("is-selected", selected === null);
      this.episodeClearButton.disabled = disabled;
      this.episodeZeroButton.classList.toggle("is-selected", isPlanToWatch);
      this.episodeZeroButton.disabled = disabled;
      const latest = this.getLatestEpisodeState();
      const fragment = document.createDocumentFragment();
      for (const ep of model.episodes) {
        const isSelected = selected === ep;
        const isWatched = selected !== null && selected > 0 && ep < selected;
        const tile = document.createElement("button");
        tile.type = "button";
        tile.className = "scout-episode-tile";
        const isUnaired = latest.episode !== null && latest.status === "aired" && ep > latest.episode || latest.status === "unreleased";
        if (isSelected) {
          tile.classList.add("is-selected");
        } else if (isWatched) {
          tile.classList.add("is-watched");
        }
        if (isUnaired) {
          tile.classList.add("is-unaired");
          tile.title = "暂未播出";
        } else if (latest.episode !== null && ep === latest.episode && latest.status === "aired") {
          tile.title = "最新已播";
        }
        tile.textContent = String(ep);
        tile.dataset.episode = String(ep);
        tile.disabled = disabled;
        tile.setAttribute("aria-pressed", isSelected ? "true" : "false");
        tile.setAttribute(
          "aria-label",
          isUnaired ? `第 ${ep} 集（暂未播出）` : `第 ${ep} 集`
        );
        tile.addEventListener("click", () => this.selectWatchedEpisode(ep));
        fragment.append(tile);
      }
      this.episodeGrid.replaceChildren(fragment);
      this.episodePager.hidden = !model.showPagination;
      if (model.showPagination) {
        const optionsFragment = document.createDocumentFragment();
        for (const range of model.ranges) {
          const opt = document.createElement("option");
          opt.value = String(range.page);
          opt.textContent = `第 ${range.label} 集`;
          opt.selected = range.page === model.currentPage;
          optionsFragment.append(opt);
        }
        this.episodePageSelect.replaceChildren(optionsFragment);
        this.episodePageSelect.value = String(model.currentPage);
        this.episodePageSelect.disabled = disabled;
        this.episodePrevPageButton.disabled = disabled || !model.hasPrev;
        this.episodeNextPageButton.disabled = disabled || !model.hasNext;
      }
      this.episodeSourceHint.textContent = this.episodeSourceDescription(model);
    }
    stepWatchedEpisode(delta) {
      if (!this.recordItem || this.busy || this.recordSaving) {
        return;
      }
      let current = this.recordWatchedEpisode;
      const raw = this.episodeInput?.value?.trim() ?? "";
      if (raw) {
        try {
          current = parseWatchedEpisodeInput(raw);
        } catch {
        }
      }
      const next = current === null ? delta > 0 ? 1 : 0 : clampNumber2(current + delta, 0, MAX_WATCHED_EPISODE);
      this.recordWatchedEpisode = next;
      this.episodeInput.value = String(next);
      this.episodePickerPage = episodePageForValue(next);
      this.enterRecordFocusMode();
      this.recordDirty = true;
      this.clearDuplicateWarning();
      this.setRecordStatus("正在缓存本机草稿", "progress");
      this.syncRecordWatchState();
      this.syncRecordGithubState();
      this.scheduleRecognitionDraftSave();
    }
    handleEpisodeInput() {
      if (!this.recordItem || this.recordSaving) {
        return;
      }
      const raw = this.episodeInput.value.trim();
      if (!raw) {
        this.recordWatchedEpisode = null;
      } else {
        try {
          this.recordWatchedEpisode = parseWatchedEpisodeInput(raw);
          this.episodePickerPage = episodePageForValue(this.recordWatchedEpisode);
        } catch {
        }
      }
      this.enterRecordFocusMode();
      this.recordDirty = true;
      this.clearDuplicateWarning();
      this.setRecordStatus("正在缓存本机草稿", "progress");
      this.syncRecordWatchState({ preserveInput: true });
      this.syncRecordGithubState();
      this.scheduleRecognitionDraftSave();
    }
    syncRecordWatchState(options = {}) {
      if (!this.modeArchivedButton || !this.modeWatchingButton) {
        return;
      }
      const lockedArchived = this.isLockedArchived();
      const knownWatching = this.isKnownWatching();
      if (lockedArchived) {
        this.recordMode = WATCH_MODES.ARCHIVED;
      }
      const isWatching = this.recordMode === WATCH_MODES.WATCHING;
      this.modeArchivedButton.classList.toggle("is-selected", !isWatching);
      this.modeArchivedButton.setAttribute(
        "aria-checked",
        !isWatching ? "true" : "false"
      );
      this.modeWatchingButton.classList.toggle("is-selected", isWatching);
      this.modeWatchingButton.setAttribute(
        "aria-checked",
        isWatching ? "true" : "false"
      );
      if (lockedArchived) {
        const existing = this.recordRemoteRecord?.record;
        this.recordModeHint.textContent = hasNumericRating(existing) ? `已在档案库（${existing.rating}/10），已锁定` : "已在档案库中，已锁定归档";
        this.recordModeHint.dataset.tone = "locked";
      } else if (knownWatching) {
        this.recordModeHint.textContent = isWatching ? this.recordRemoteRecord ? "仓库中 · 正在追" : "缓存记录 · 正在追" : "保存后将移出正在追并归档";
        this.recordModeHint.dataset.tone = "watching";
      } else if (this.recordModeSource === "manual") {
        this.recordModeHint.textContent = "已手动切换";
        this.recordModeHint.dataset.tone = "manual";
      } else {
        this.recordModeHint.textContent = this.recordInferredReason ? `自动判定 · ${this.recordInferredReason}` : "自动判定";
        this.recordModeHint.dataset.tone = "auto";
      }
      const showEpisodeRow = Boolean(this.recordItem?.id && (isWatching || knownWatching));
      const savedWatchingEpisode = sanitizeWatchedEpisode(
        this.recordRemoteRecord?.record?.watchedEpisode,
        null
      );
      const hasBangumi = Boolean(String(this.recordItem?.sites?.bangumi ?? "").trim());
      this.episodeRow.hidden = !showEpisodeRow;
      this.episodeRow.classList.toggle("is-known-watching", Boolean(knownWatching));
      this.episodeRow.classList.toggle(
        "is-readonly-summary",
        Boolean(knownWatching && !isWatching)
      );
      this.episodeControls.hidden = !isWatching;
      if (this.episodeRowLabel) {
        this.episodeRowLabel.textContent = knownWatching ? this.recordRemoteRecord ? "当前正在追" : "缓存正在追" : "追番进度";
      }
      if (!isWatching) {
        this.episodePickerOpen = false;
        this.pendingCatchUpToLatest = false;
      } else if (this.recordItem?.id && (this.recordTotalEpisodesSource === "idle" || hasBangumi && this.recordAiredEpisodesSource === "idle")) {
        this.ensureRecordTotalEpisodes(this.recordItem);
      }
      let displayedEpisode = this.recordWatchedEpisode;
      let inputValid = true;
      if (!isWatching && knownWatching) {
        const summaryEpisode = savedWatchingEpisode ?? this.recordWatchedEpisode;
        this.episodeValue.textContent = formatWatchedEpisodeProgress(
          summaryEpisode,
          this.recordTotalEpisodes
        );
        this.episodeInput.removeAttribute("aria-invalid");
      } else if (!options.preserveInput) {
        this.episodeInput.value = this.recordWatchedEpisode === null ? "" : String(this.recordWatchedEpisode);
        this.episodeValue.textContent = formatWatchedEpisodeProgress(
          this.recordWatchedEpisode,
          this.recordTotalEpisodes
        );
        this.episodeInput.removeAttribute("aria-invalid");
      } else {
        try {
          const parsed = parseWatchedEpisodeInput(this.episodeInput.value);
          displayedEpisode = parsed;
          this.episodeValue.textContent = formatWatchedEpisodeProgress(
            parsed,
            this.recordTotalEpisodes
          );
          this.episodeInput.removeAttribute("aria-invalid");
        } catch {
          inputValid = false;
          this.episodeValue.textContent = `请输入 0-${MAX_WATCHED_EPISODE} 整数`;
          this.episodeInput.setAttribute("aria-invalid", "true");
        }
      }
      if (this.episodeSubHint) {
        const subParts = [];
        if (isWatching) {
          const latest = this.getLatestEpisodeState();
          if (latest.episode !== null) {
            if (latest.status === "completed") {
              subParts.push(
                this.recordAiredEpisodesSource === "index-ended" ? "索引已完结" : "已完结"
              );
            } else {
              subParts.push(`已播第 ${latest.episode} 集`);
            }
          } else if (latest.status === "unreleased") {
            subParts.push("暂未开播");
          }
          if (knownWatching && savedWatchingEpisode !== null && inputValid && displayedEpisode !== savedWatchingEpisode) {
            subParts.push(`原${formatWatchedEpisode(savedWatchingEpisode)}`);
          }
        }
        this.episodeSubHint.textContent = subParts.join(" · ");
        this.episodeSubHint.hidden = subParts.length === 0;
      }
      this.renderEpisodePicker();
    }
    persistRecognitionDraft(options = {}) {
      const item = this.recordItem;
      if (!item?.id) {
        return null;
      }
      const record = {
        rating: this.recordRating,
        review: this.reviewInput.value,
        mode: this.recordMode,
        modeSource: this.recordModeSource,
        watchedEpisode: this.recordWatchedEpisode,
        remoteSource: this.effectiveRemoteSource(),
        syncedFromRemote: false
      };
      const saved = this.personalRecordStore?.save(item.id, record);
      const draft = this.recognitionCache?.save(
        this.activeRecognitionDraftPageUrl(),
        {
          item,
          selectedResult: this.selectedResult?.item?.id === item.id ? this.selectedResult : null,
          recognitionResult: this.currentResult,
          ...record
        }
      );
      this.recordDirty = false;
      if (!options.silent) {
        const savedAt = formatRecordTime(saved?.updatedAt || draft?.updatedAt);
        this.setRecordStatus(
          savedAt ? `已缓存本机 · ${savedAt}` : "已缓存本机草稿",
          "warning"
        );
      }
      return draft;
    }
    clearPersonalRecordDraft() {
      const item = this.recordItem;
      if (!item?.id) {
        return;
      }
      clearTimeout(this.draftSaveTimer);
      this.draftSaveTimer = null;
      this.personalRecordStore?.remove(item.id);
      this.recognitionCache?.clear(this.activeRecognitionDraftPageUrl());
      this.recognitionCache?.clearItem(item.id);
      this.recognitionDraftPageUrl = null;
      this.recognitionDraftCrossPage = false;
      this.recordRating = null;
      this.recordWatchedEpisode = null;
      this.pendingCatchUpToLatest = false;
      this.reviewInput.value = "";
      this.reviewAiUndoValue = null;
      this.renderRecordReview();
      this.renderReviewAi();
      this.recordDirty = false;
      if (this.recordRemoteRecord) {
        const source = normalizeWatchMode(
          this.recordRemoteRecord.source,
          this.recordRemoteRecord.path === WATCHING_JSONL_PATH ? WATCH_MODES.WATCHING : WATCH_MODES.ARCHIVED
        );
        this.recordRemoteSource = source;
        this.recordMode = source;
        this.recordModeSource = "remote";
      } else {
        this.recordRemoteSource = null;
        this.recordMode = this.recordInferredMode;
        this.recordModeSource = "auto";
      }
      this.clearDuplicateWarning();
      this.clearDeleteArchivedConfirm();
      this.syncRecordRating();
      this.syncRecordWatchState();
      this.syncRecordGithubState();
      this.setRecordStatus("本机草稿已清除");
      this.showToast("已清除当前番剧的本机草稿");
    }
    resetRecordAfterRemoteRemoval(item) {
      clearTimeout(this.draftSaveTimer);
      this.draftSaveTimer = null;
      if (item?.id) {
        this.personalRecordStore?.remove(item.id);
      }
      if (!item?.id || this.recordItem?.id !== item.id) {
        return;
      }
      this.recognitionCache?.clear(this.activeRecognitionDraftPageUrl());
      this.recognitionCache?.clearItem(item.id);
      this.recognitionDraftPageUrl = null;
      this.recognitionDraftCrossPage = false;
      this.recordRemoteRecord = null;
      this.recordRemoteSource = null;
      this.recordRating = null;
      this.recordWatchedEpisode = null;
      this.pendingCatchUpToLatest = false;
      this.episodePickerOpen = false;
      this.episodePickerPage = 0;
      this.reviewInput.value = "";
      this.reviewAiUndoValue = null;
      this.renderRecordReview();
      this.renderReviewAi();
      this.recordDirty = false;
      this.recordMode = this.recordInferredMode;
      this.recordModeSource = "auto";
      this.clearDuplicateWarning();
      this.clearDeleteArchivedConfirm();
      this.setRecordRemoteLink(null);
      this.syncRecordRating();
      this.syncRecordWatchState();
      this.syncRecordGithubState();
    }
    selectRating(rating) {
      if (!this.recordItem || this.busy || this.recordSaving) {
        return;
      }
      this.recordRating = this.recordRating === rating ? null : rating;
      this.enterRecordFocusMode();
      this.recordDirty = true;
      this.clearDuplicateWarning();
      this.clearDeleteArchivedConfirm();
      this.setRecordStatus("正在缓存本机草稿", "progress");
      this.syncRecordRating();
      this.syncReviewAiCachePreview();
      this.scheduleRecognitionDraftSave();
    }
    enterRecordFocusMode() {
      this.autoRestoredDraft = false;
      if (this.candidateCollapsed || !this.recordItem?.id) {
        return;
      }
      this.candidateCollapsed = true;
      this.resultListSection.hidden = true;
      this.titleCandidateSection.hidden = true;
      this.manualSearchSection.hidden = true;
      this.batchSection.hidden = true;
      this.recordSection.hidden = false;
    }
    captureReviewSelection() {
      if (!this.reviewInput || this.reviewInput.hidden) {
        return;
      }
      const start = this.reviewInput.selectionStart;
      const end = this.reviewInput.selectionEnd;
      if (Number.isInteger(start) && Number.isInteger(end)) {
        this.reviewSelectionRange = { start, end };
      }
    }
    enterRecordReviewEdit({ preserveSelection = false, range = null } = {}) {
      if (this.reviewInput.disabled || !this.recordItem) {
        return;
      }
      const wasHidden = this.reviewInput.hidden;
      this.reviewDisplay.hidden = true;
      this.reviewInput.hidden = false;
      if (this.shadow?.activeElement !== this.reviewInput) {
        this.reviewInput.focus({ preventScroll: true });
      }
      if (range && Number.isInteger(range.start)) {
        this.reviewInput.setSelectionRange?.(
          range.start,
          Number.isInteger(range.end) ? range.end : range.start
        );
      } else if (wasHidden || !preserveSelection) {
        const end = this.reviewInput.value.length;
        this.reviewInput.setSelectionRange?.(end, end);
      }
      this.captureReviewSelection();
    }
    renderRecordReview() {
      if ((this.reviewLexiconOpen || this.reviewAiOpen) && this.recordItem && !this.reviewInput.disabled) {
        this.reviewDisplay.hidden = true;
        this.reviewInput.hidden = false;
        return;
      }
      const text = this.reviewInput.value.trim();
      if (!text) {
        this.reviewDisplay.hidden = true;
        this.reviewInput.hidden = false;
        return;
      }
      this.reviewDisplayText.textContent = text;
      this.reviewInput.hidden = true;
      this.reviewDisplay.hidden = false;
    }
    getReviewLexiconContext(item) {
      if (!item?.id) {
        return {
          fallbackSummary: "",
          bilibiliActorsText: "",
          bilibiliStaffText: "",
          extraTitles: []
        };
      }
      const matchesSelected = this.selectedResult?.item?.id === item.id;
      const matchesCurrent = this.currentResult?.best?.item?.id === item.id;
      const bilibiliMeta = (matchesSelected ? this.selectedResult?.bilibiliMetadata : null) ?? (matchesCurrent ? this.currentResult?.bilibiliMetadata : null);
      const fallbackSummary = bilibiliMeta?.summary || (matchesCurrent ? this.currentResult?.context?.summary : "") || "";
      return {
        fallbackSummary,
        bilibiliActorsText: bilibiliMeta?.actors ?? "",
        bilibiliStaffText: bilibiliMeta?.staff ?? "",
        extraTitles: Array.isArray(bilibiliMeta?.names) ? bilibiliMeta.names : []
      };
    }
    getReviewLexiconSummary() {
      const fromData = cleanLexiconSummary(this.reviewLexiconData?.summary);
      if (fromData) {
        return fromData;
      }
      return cleanLexiconSummary(
        this.getReviewLexiconContext(this.recordItem).fallbackSummary
      );
    }
    getReviewLexiconCategoryEntries(category) {
      if (category === "dimensions") {
        return DEFAULT_REVIEW_DIMENSIONS.map((text) => ({ text }));
      }
      const list = this.reviewLexiconData?.[category];
      return Array.isArray(list) ? list : [];
    }
    resetReviewLexicon({ close = false } = {}) {
      this.reviewLexiconRequestId += 1;
      this.reviewLexiconLoading = false;
      this.reviewLexiconError = false;
      this.reviewLexiconPartial = false;
      this.reviewLexiconItemId = null;
      this.reviewLexiconData = null;
      this.reviewLexiconFilter = "";
      this.reviewLexiconExpanded.clear();
      this.reviewSelectionRange = null;
      if (this.reviewLexiconFilterInput) {
        this.reviewLexiconFilterInput.value = "";
      }
      if (close) {
        this.reviewLexiconOpen = false;
      }
      this.renderReviewLexicon();
    }
    toggleReviewLexicon(forceOpen) {
      if (!this.recordItem && forceOpen !== false) {
        return;
      }
      const nextOpen = typeof forceOpen === "boolean" ? forceOpen : !this.reviewLexiconOpen;
      this.reviewLexiconOpen = nextOpen;
      if (nextOpen) {
        if (this.reviewAiOpen) {
          this.reviewAiOpen = false;
          this.renderReviewAi();
        }
        if (this.recordItem && !this.reviewInput.disabled) {
          this.reviewDisplay.hidden = true;
          this.reviewInput.hidden = false;
        }
        const needsLoad = this.recordItem?.id !== this.reviewLexiconItemId || !this.reviewLexiconData && !this.reviewLexiconLoading && this.reviewLexiconError;
        if (needsLoad) {
          this.loadReviewLexicon();
        } else {
          this.renderReviewLexicon();
        }
        return;
      }
      this.renderReviewLexicon();
      if (this.shadow?.activeElement !== this.reviewInput) {
        this.renderRecordReview();
      }
    }
    async loadReviewLexicon({ force = false } = {}) {
      const item = this.recordItem;
      if (!item?.id || !this.reviewLexiconResolver) {
        this.reviewLexiconLoading = false;
        this.reviewLexiconItemId = item?.id ?? null;
        this.reviewLexiconData = null;
        this.renderReviewLexicon();
        return;
      }
      const requestId = ++this.reviewLexiconRequestId;
      this.reviewLexiconItemId = item.id;
      this.reviewLexiconLoading = true;
      this.reviewLexiconError = false;
      if (force) {
        this.reviewLexiconPartial = false;
      }
      this.renderReviewLexicon();
      const context = this.getReviewLexiconContext(item);
      try {
        const result = await this.reviewLexiconResolver(item, {
          ...context,
          force
        });
        if (requestId !== this.reviewLexiconRequestId || this.recordItem?.id !== item.id) {
          return;
        }
        this.reviewLexiconLoading = false;
        this.reviewLexiconData = result?.info ?? null;
        this.reviewLexiconPartial = Boolean(result?.partial);
        this.reviewLexiconError = Boolean(result?.failed);
        this.renderReviewLexicon();
      } catch {
        if (requestId !== this.reviewLexiconRequestId || this.recordItem?.id !== item.id) {
          return;
        }
        this.reviewLexiconLoading = false;
        this.reviewLexiconPartial = false;
        this.reviewLexiconError = true;
        this.renderReviewLexicon();
      }
    }
    flashReviewLexiconChip(chip, className) {
      const previous = this.reviewLexiconFlashTimers.get(chip);
      if (previous) {
        clearTimeout(previous);
      }
      chip.classList.remove("is-inserted", "is-copied");
      chip.classList.add(className);
      const timer = setTimeout(() => {
        chip.classList.remove(className);
        this.reviewLexiconFlashTimers.delete(chip);
      }, 520);
      this.reviewLexiconFlashTimers.set(chip, timer);
    }
    async handleReviewLexiconChipClick(event, word, chip) {
      if (event.altKey) {
        const copied = await this.copyTextToClipboard(word);
        if (copied) {
          this.flashReviewLexiconChip(chip, "is-copied");
          this.showToast(`已复制「${word}」`);
        } else {
          this.showToast("复制失败，请稍后重试", { tone: "error" });
        }
        return;
      }
      if (!this.recordItem || this.reviewInput.disabled) {
        return;
      }
      const isFocused = this.shadow?.activeElement === this.reviewInput;
      const range = isFocused ? {
        start: this.reviewInput.selectionStart,
        end: this.reviewInput.selectionEnd
      } : this.reviewSelectionRange;
      const next = insertLexiconTerm(this.reviewInput.value, word, range);
      this.reviewInput.value = next.value;
      this.reviewSelectionRange = { start: next.cursor, end: next.cursor };
      this.enterRecordReviewEdit({ range: this.reviewSelectionRange });
      this.enterRecordFocusMode();
      this.recordDirty = true;
      this.clearDuplicateWarning();
      this.clearDeleteArchivedConfirm();
      this.setRecordStatus("正在缓存本机草稿", "progress");
      this.scheduleRecognitionDraftSave();
      this.flashReviewLexiconChip(chip, "is-inserted");
    }
    async handleCopyReviewSummary(copyButton) {
      const summary = this.getReviewLexiconSummary();
      if (!summary) {
        return;
      }
      const copied = await this.copyTextToClipboard(summary);
      if (!copied) {
        this.showToast("复制简介失败，请稍后重试", { tone: "error" });
        return;
      }
      this.showToast("已复制作品简介");
      const previous = this.reviewLexiconFlashTimers.get(copyButton);
      if (previous) {
        clearTimeout(previous);
      }
      copyButton.classList.add("is-copied");
      const labelNode = copyButton.querySelector("span");
      if (labelNode) {
        labelNode.textContent = "已复制";
      }
      const timer = setTimeout(() => {
        copyButton.classList.remove("is-copied");
        if (labelNode) {
          labelNode.textContent = "复制简介";
        }
        this.reviewLexiconFlashTimers.delete(copyButton);
      }, 1200);
      this.reviewLexiconFlashTimers.set(copyButton, timer);
    }
    buildReviewLexiconChip(entry, category) {
      const chip = element("button", {
        className: "scout-lexicon-chip",
        text: entry.text,
        dataset: { category },
        attrs: {
          type: "button",
          title: formatLexiconEntryTooltip(entry, category)
        },
        on: {
          mousedown: (event) => {
            this.captureReviewSelection();
            event.preventDefault();
          },
          click: (event) => {
            this.handleReviewLexiconChipClick(event, entry.text, chip);
          }
        }
      });
      return chip;
    }
    renderReviewLexicon() {
      if (!this.reviewLexiconPanel || !this.reviewLexiconToggle) {
        return;
      }
      const isOpen = Boolean(this.reviewLexiconOpen && this.recordItem);
      this.reviewLexiconToggle.classList.toggle("is-open", isOpen);
      this.reviewLexiconToggle.setAttribute(
        "aria-expanded",
        isOpen ? "true" : "false"
      );
      this.reviewLexiconPanel.hidden = !isOpen;
      if (!isOpen) {
        return;
      }
      for (const category2 of LEXICON_CATEGORIES) {
        const ref = this.reviewLexiconTabButtons.get(category2.id);
        if (!ref) {
          continue;
        }
        const active = this.reviewLexiconTab === category2.id;
        ref.button.classList.toggle("is-active", active);
        ref.button.setAttribute("aria-selected", active ? "true" : "false");
        if (category2.id === "characters" || category2.id === "actors" || category2.id === "staff" || category2.id === "tags") {
          const count = this.getReviewLexiconCategoryEntries(category2.id).length;
          ref.countNode.textContent = count > 0 ? String(count) : "";
          ref.countNode.hidden = count === 0;
        } else {
          ref.countNode.hidden = true;
        }
      }
      const isSummaryTab = this.reviewLexiconTab === "summary";
      this.reviewLexiconToolbar.hidden = isSummaryTab;
      this.reviewLexiconHint.hidden = isSummaryTab;
      this.reviewLexiconRefreshButton.disabled = this.reviewLexiconLoading;
      this.reviewLexiconRefreshButton.classList.toggle(
        "is-spinning",
        this.reviewLexiconLoading
      );
      const hasBangumiId = Boolean(this.recordItem?.sites?.bangumi);
      let statusText = "";
      let statusTone = "";
      if (this.reviewLexiconLoading) {
        statusText = "正在加载角色、声优与制作词条…";
      } else if (this.reviewLexiconError) {
        statusText = "Bangumi 词条加载失败，可点右侧刷新重试，常用维度仍可直接使用。";
        statusTone = "error";
      } else if (this.reviewLexiconPartial) {
        statusText = "部分 Bangumi 分类拉取超时，已先展示可用词条，稍后可刷新补全。";
        statusTone = "warn";
      } else if (!hasBangumiId) {
        statusText = "当前条目暂无 Bangumi 映射，仅展示页面简介/演职员与常用维度。";
      }
      this.reviewLexiconStatus.textContent = statusText;
      this.reviewLexiconStatus.dataset.tone = statusTone;
      this.reviewLexiconStatus.hidden = !statusText;
      this.reviewLexiconBody.textContent = "";
      if (isSummaryTab) {
        const summary = this.getReviewLexiconSummary();
        if (summary) {
          this.reviewLexiconBody.append(
            element("div", {
              className: "scout-lexicon-summary",
              text: summary
            })
          );
        } else {
          this.reviewLexiconBody.append(
            element("div", {
              className: "scout-lexicon-empty",
              text: this.reviewLexiconLoading ? "正在加载作品简介…" : "暂未获取到这部作品的简介。"
            })
          );
        }
        const copySummaryButton = element(
          "button",
          {
            className: "scout-lexicon-copy-btn",
            disabled: !summary,
            attrs: { type: "button" },
            on: {
              click: () => this.handleCopyReviewSummary(copySummaryButton)
            }
          },
          [icon(Copy), element("span", { text: "复制简介" })]
        );
        const summaryRefresh = iconButton(
          "刷新词盘数据",
          RefreshCw,
          () => this.loadReviewLexicon({ force: true }),
          "scout-lexicon-refresh"
        );
        summaryRefresh.disabled = this.reviewLexiconLoading;
        summaryRefresh.classList.toggle("is-spinning", this.reviewLexiconLoading);
        this.reviewLexiconBody.append(
          element("div", { className: "scout-lexicon-summary-footer" }, [
            summaryRefresh,
            copySummaryButton
          ])
        );
        return;
      }
      const query = this.reviewLexiconFilter.trim();
      const chipWrap = element("div", { className: "scout-lexicon-chips" });
      if (this.reviewLexiconTab === "all") {
        const orderedCategories = [
          "characters",
          "actors",
          "staff",
          "tags",
          "dimensions"
        ];
        let totalRendered = 0;
        for (const category2 of orderedCategories) {
          const sourceEntries = this.getReviewLexiconCategoryEntries(category2);
          const filtered = query ? sourceEntries.filter((entry) => matchesLexiconFilter(entry, query)) : sourceEntries.slice(0, ALL_TAB_LIMITS[category2]);
          for (const entry of filtered) {
            chipWrap.append(this.buildReviewLexiconChip(entry, category2));
            totalRendered += 1;
          }
        }
        if (totalRendered === 0) {
          this.reviewLexiconBody.append(
            element("div", {
              className: "scout-lexicon-empty",
              text: query ? "没有匹配的词条。" : "暂无可展示词条。"
            })
          );
          return;
        }
        this.reviewLexiconBody.append(chipWrap);
        return;
      }
      const category = this.reviewLexiconTab;
      const entries = this.getReviewLexiconCategoryEntries(category).filter(
        (entry) => matchesLexiconFilter(entry, query)
      );
      if (entries.length === 0) {
        this.reviewLexiconBody.append(
          element("div", {
            className: "scout-lexicon-empty",
            text: this.reviewLexiconLoading && category !== "dimensions" ? "正在加载词条…" : query ? "没有匹配的词条。" : "暂无可展示词条。"
          })
        );
        return;
      }
      const isExpanded = Boolean(query) || this.reviewLexiconExpanded.has(category);
      const visibleEntries = isExpanded ? entries : entries.slice(0, CATEGORY_INITIAL_LIMIT);
      for (const entry of visibleEntries) {
        chipWrap.append(this.buildReviewLexiconChip(entry, category));
      }
      this.reviewLexiconBody.append(chipWrap);
      if (!query && entries.length > CATEGORY_INITIAL_LIMIT) {
        const toggleMore = element("button", {
          className: "scout-lexicon-more",
          text: isExpanded ? "收起部分词条" : `展开全部 (${entries.length})`,
          attrs: { type: "button" },
          on: {
            click: () => {
              if (isExpanded) {
                this.reviewLexiconExpanded.delete(category);
              } else {
                this.reviewLexiconExpanded.add(category);
              }
              this.renderReviewLexicon();
            }
          }
        });
        this.reviewLexiconBody.append(toggleMore);
      }
    }
    getAiReviewConfig(settings = this.settingsStore.get()) {
      return normalizeAiReviewConfig(settings?.aiReview);
    }
    isCurrentPageMatchingRecordItem(item) {
      if (!item?.id || this.currentResult?.best?.item?.id !== item.id) {
        return false;
      }
      const resultUrl = String(this.currentResult?.context?.url ?? "").split("#")[0];
      if (!resultUrl || typeof location === "undefined") {
        return true;
      }
      return resultUrl === String(location.href ?? "").split("#")[0];
    }
    getCurrentPageContextForItem(item, {
      captureLivePage = false,
      includeComments = false,
      includePageText = false,
      maxPageContextChars = DEFAULT_AI_REVIEW_CONFIG.maxPageContextChars
    } = {}) {
      if (!item?.id || this.currentResult?.best?.item?.id !== item.id) {
        return { comments: [], pageText: "", matchesPage: false };
      }
      const matchesLivePage = this.isCurrentPageMatchingRecordItem(item);
      const storedComments = Array.isArray(this.currentResult?.context?.comments) ? this.currentResult.context.comments : [];
      let comments = [];
      if (includeComments) {
        const liveComments = captureLivePage && matchesLivePage ? collectLivePageComments({ limit: 40 }) : [];
        comments = [...liveComments, ...storedComments];
      }
      let pageText = "";
      if (includePageText) {
        if (captureLivePage && matchesLivePage) {
          pageText = collectCleanedPageText(maxPageContextChars * 2);
        }
        if (!pageText && this.currentResult?.context?.excerpt) {
          pageText = cleanPageText(
            this.currentResult.context.excerpt,
            maxPageContextChars * 2
          );
        }
      }
      return { comments, pageText, matchesPage: matchesLivePage };
    }
    buildCurrentReviewAiSnapshot(item, config, lexiconData = null, options = {}) {
      const lexiconContext = this.getReviewLexiconContext(item);
      const activeLexicon = lexiconData ?? (this.reviewLexiconItemId === item?.id ? this.reviewLexiconData : null);
      const pageContext = this.getCurrentPageContextForItem(item, {
        captureLivePage: Boolean(options.captureLivePage),
        includeComments: config.includePageComments,
        includePageText: config.includePageText,
        maxPageContextChars: config.maxPageContextChars
      });
      return buildReviewAiContextSnapshot(item, {
        displayTitle: itemDisplayTitle2(item),
        season: seasonLabelFromItem(item),
        extraTitles: lexiconContext.extraTitles,
        mode: this.recordMode,
        watchedEpisode: this.recordWatchedEpisode,
        totalEpisodes: this.recordTotalEpisodes,
        rating: this.recordRating,
        summary: lexiconContext.fallbackSummary,
        lexicon: config.includeLexicon ? activeLexicon : null,
        comments: pageContext.comments,
        pageText: pageContext.pageText,
        includePageComments: config.includePageComments,
        includePageText: config.includePageText,
        maxPageContextChars: config.maxPageContextChars
      });
    }
    updateAiReviewContextOption(patch) {
      const current = this.getAiReviewConfig();
      const updatedSettings = this.settingsStore.update({
        aiReview: {
          ...current,
          ...patch
        }
      });
      const nextConfig = this.getAiReviewConfig(updatedSettings);
      if (this.aiReviewIncludePageComments) {
        this.aiReviewIncludePageComments.checked = nextConfig.includePageComments;
      }
      if (this.aiReviewIncludePageText) {
        this.aiReviewIncludePageText.checked = nextConfig.includePageText;
      }
      if (this.aiReviewMaxPageContextChars) {
        this.aiReviewMaxPageContextChars.value = String(nextConfig.maxPageContextChars);
      }
      this.syncSettingsDisabledState();
      this.syncReviewAiCachePreview();
    }
    formatReviewAiContextMeta(meta, config, { matchesPage = false, isSuggest = true } = {}) {
      if (!config.includePageComments && !config.includePageText) {
        return "未附带页面语料";
      }
      if (!meta) {
        return "";
      }
      if (meta.totalChars > 0) {
        if (meta.commentCount > 0 && meta.pageTextChars > 0) {
          return `参考 ${meta.commentCount} 条评论 + 页面文本，共 ${meta.totalChars} 字`;
        }
        if (meta.commentCount > 0) {
          return `参考 ${meta.commentCount} 条评论（${meta.totalChars} 字）`;
        }
        return `参考页面文本（${meta.totalChars} 字）`;
      }
      if (!matchesPage) {
        return "非当前页记录，未读取页面语料";
      }
      if (config.includePageComments) {
        return isSuggest ? "当前页未抓到可用评论（向下滚加载后点刷新）" : "当前页未抓到可用评论（向下滚加载后重试）";
      }
      return "当前页未抓到可用正文";
    }
    async resolveLexiconForAiReview(item, config) {
      if (!config.includeLexicon || !item?.id) {
        return null;
      }
      if (this.reviewLexiconItemId === item.id && this.reviewLexiconData) {
        return this.reviewLexiconData;
      }
      if (!this.reviewLexiconResolver) {
        return null;
      }
      try {
        const context = this.getReviewLexiconContext(item);
        const result = await this.reviewLexiconResolver(item, {
          ...context,
          force: false
        });
        const info = result?.info ?? null;
        if (info && this.recordItem?.id === item.id && !this.reviewLexiconData) {
          this.reviewLexiconItemId = item.id;
          this.reviewLexiconData = info;
          this.reviewLexiconPartial = Boolean(result?.partial);
          this.reviewLexiconError = Boolean(result?.failed);
        }
        return info;
      } catch {
        return null;
      }
    }
    resetReviewAi({ close = false } = {}) {
      this.reviewAiSuggestRequestId += 1;
      this.reviewAiPolishRequestId += 1;
      this.reviewAiItemId = this.recordItem?.id ?? null;
      this.reviewAiModeTouchedItemId = null;
      this.reviewAiSuggestLoading = false;
      this.reviewAiSuggestError = "";
      this.reviewAiSuggestData = null;
      this.reviewAiSuggestFromCache = false;
      this.reviewAiSuggestContextMeta = null;
      this.reviewAiSuggestKey = null;
      this.reviewAiAutoTriggeredItemId = null;
      this.reviewAiPolishLoading = false;
      this.reviewAiPolishError = "";
      this.reviewAiPolishData = null;
      this.reviewAiPolishContextMeta = null;
      this.reviewAiPolishTweak = "";
      this.reviewAiUndoValue = null;
      if (this.reviewAiTweakInput) {
        this.reviewAiTweakInput.value = "";
      }
      if (close) {
        this.reviewAiOpen = false;
      }
      this.renderReviewAi();
    }
    syncReviewAiCachePreview() {
      const item = this.recordItem;
      const settings = this.settingsStore.get();
      const config = this.getAiReviewConfig(settings);
      if (!item?.id || !config.enabled || !this.reviewAiService) {
        this.renderReviewAi();
        return;
      }
      const snapshot = this.buildCurrentReviewAiSnapshot(item, config);
      const cached = this.reviewAiService.peekSuggestions(item, settings, snapshot);
      if (cached.hit) {
        this.reviewAiItemId = item.id;
        this.reviewAiSuggestData = cached.data;
        this.reviewAiSuggestFromCache = true;
        this.reviewAiSuggestContextMeta = cached.contextMeta ?? null;
        this.reviewAiSuggestKey = cached.key;
        this.reviewAiSuggestError = "";
      } else if (this.reviewAiSuggestKey && cached.key && this.reviewAiSuggestKey !== cached.key && !this.reviewAiSuggestLoading) {
        this.reviewAiSuggestData = null;
        this.reviewAiSuggestFromCache = false;
        this.reviewAiSuggestContextMeta = null;
        this.reviewAiSuggestKey = null;
      }
      this.renderReviewAi();
    }
    syncReviewAiAfterSettingsChange(settings = this.settingsStore.get()) {
      const config = this.getAiReviewConfig(settings);
      if (!config.enabled && this.reviewAiOpen) {
        this.reviewAiOpen = false;
        if (this.shadow?.activeElement !== this.reviewInput) {
          this.renderRecordReview();
        }
      }
      this.reviewAiAutoTriggeredItemId = null;
      this.syncReviewAiCachePreview();
      if (config.enabled) {
        if (this.reviewAiOpen && this.reviewAiMode === REVIEW_AI_MODES.SUGGEST && config.autoGenerateOnOpen && !this.reviewAiSuggestData && !this.reviewAiSuggestLoading && isAiReviewReady(settings)) {
          this.loadReviewAiSuggestions({ force: false });
        } else {
          this.scheduleAutoSummarizeReview();
        }
      }
    }
    scheduleAutoSummarizeReview() {
      const item = this.recordItem;
      const settings = this.settingsStore.get();
      const config = this.getAiReviewConfig(settings);
      if (!item?.id || !config.enabled || !config.autoSummarize || !isAiReviewReady(settings) || this.recordRemoteLoadInFlight || this.recordRemoteSource === WATCH_MODES.ARCHIVED || this.reviewInput.disabled || this.reviewInput.value.trim() || this.reviewAiSuggestLoading || this.reviewAiAutoTriggeredItemId === item.id) {
        return;
      }
      const snapshot = this.buildCurrentReviewAiSnapshot(item, config);
      const cached = this.reviewAiService?.peekSuggestions(item, settings, snapshot);
      if (cached?.hit) {
        this.reviewAiItemId = item.id;
        this.reviewAiSuggestData = cached.data;
        this.reviewAiSuggestFromCache = true;
        this.reviewAiSuggestContextMeta = cached.contextMeta ?? null;
        this.reviewAiSuggestKey = cached.key;
        this.reviewAiSuggestError = "";
        this.reviewAiAutoTriggeredItemId = item.id;
        this.renderReviewAi();
        return;
      }
      this.reviewAiAutoTriggeredItemId = item.id;
      this.loadReviewAiSuggestions({ force: false, silent: true });
    }
    toggleReviewAi(forceOpen) {
      const item = this.recordItem;
      const config = this.getAiReviewConfig();
      if ((!item || !config.enabled) && forceOpen !== false) {
        return;
      }
      const nextOpen = typeof forceOpen === "boolean" ? forceOpen : !this.reviewAiOpen;
      this.reviewAiOpen = nextOpen;
      if (nextOpen) {
        if (this.reviewLexiconOpen) {
          this.reviewLexiconOpen = false;
          this.renderReviewLexicon();
        }
        if (item && !this.reviewInput.disabled) {
          this.reviewDisplay.hidden = true;
          this.reviewInput.hidden = false;
        }
        if (item && this.reviewAiModeTouchedItemId !== item.id) {
          this.reviewAiMode = this.reviewInput.value.trim() ? REVIEW_AI_MODES.POLISH : REVIEW_AI_MODES.SUGGEST;
        }
        this.syncReviewAiCachePreview();
        const settings = this.settingsStore.get();
        if (this.reviewAiMode === REVIEW_AI_MODES.SUGGEST && config.autoGenerateOnOpen && isAiReviewReady(settings) && !this.reviewAiSuggestLoading && (!this.reviewAiSuggestData || this.reviewAiItemId !== item.id)) {
          this.loadReviewAiSuggestions({ force: false });
        }
        return;
      }
      this.renderReviewAi();
      if (this.shadow?.activeElement !== this.reviewInput) {
        this.renderRecordReview();
      }
    }
    setReviewAiMode(mode) {
      const nextMode = mode === REVIEW_AI_MODES.POLISH ? REVIEW_AI_MODES.POLISH : REVIEW_AI_MODES.SUGGEST;
      this.reviewAiMode = nextMode;
      this.reviewAiModeTouchedItemId = this.recordItem?.id ?? null;
      this.renderReviewAi();
      const settings = this.settingsStore.get();
      const config = this.getAiReviewConfig(settings);
      if (nextMode === REVIEW_AI_MODES.SUGGEST && this.reviewAiOpen && config.autoGenerateOnOpen && isAiReviewReady(settings) && !this.reviewAiSuggestLoading && !this.reviewAiSuggestData && !this.reviewAiSuggestError) {
        this.loadReviewAiSuggestions({ force: false });
      }
    }
    async loadReviewAiSuggestions({ force = false, silent = false } = {}) {
      const item = this.recordItem;
      const settings = this.settingsStore.get();
      const config = this.getAiReviewConfig(settings);
      if (!item?.id || !this.reviewAiService || !config.enabled) {
        return;
      }
      if (!hasAiReviewApiKey(settings)) {
        this.reviewAiSuggestError = "请先在设置中填写 DeepSeek API Key。";
        this.renderReviewAi();
        return;
      }
      const requestId = ++this.reviewAiSuggestRequestId;
      this.reviewAiItemId = item.id;
      this.reviewAiSuggestLoading = true;
      this.reviewAiSuggestError = "";
      this.renderReviewAi();
      try {
        const lexicon = await this.resolveLexiconForAiReview(item, config);
        if (requestId !== this.reviewAiSuggestRequestId || this.recordItem?.id !== item.id) {
          return;
        }
        const snapshot = this.buildCurrentReviewAiSnapshot(item, config, lexicon, {
          captureLivePage: true
        });
        const result = await this.reviewAiService.resolveSuggestions(
          item,
          settings,
          snapshot,
          { force }
        );
        if (requestId !== this.reviewAiSuggestRequestId || this.recordItem?.id !== item.id) {
          return;
        }
        this.reviewAiSuggestLoading = false;
        this.reviewAiSuggestData = result?.data ?? null;
        this.reviewAiSuggestFromCache = Boolean(result?.fromCache);
        this.reviewAiSuggestContextMeta = result?.contextMeta ?? summarizeReviewAiContext(snapshot);
        this.reviewAiSuggestKey = result?.key ?? null;
        this.reviewAiSuggestError = "";
        this.renderReviewAi();
      } catch (error) {
        if (requestId !== this.reviewAiSuggestRequestId || this.recordItem?.id !== item.id) {
          return;
        }
        this.reviewAiSuggestLoading = false;
        this.reviewAiSuggestError = toErrorMessage(error);
        this.renderReviewAi();
        if (!silent) {
          this.showToast(`AI 参考评价生成失败：${this.reviewAiSuggestError}`, {
            tone: "error"
          });
        }
      }
    }
    async runReviewAiPolish() {
      const item = this.recordItem;
      const settings = this.settingsStore.get();
      const config = this.getAiReviewConfig(settings);
      if (!item?.id || !this.reviewAiService || !config.enabled || this.reviewAiPolishLoading) {
        return;
      }
      if (!hasAiReviewApiKey(settings)) {
        this.reviewAiPolishError = "请先在设置中填写 DeepSeek API Key。";
        this.renderReviewAi();
        return;
      }
      const draft = this.reviewInput.value.trim();
      if (!draft) {
        this.reviewAiPolishError = "先在上方短评框写几句想法，再来润色。";
        this.renderReviewAi();
        this.reviewInput.focus({ preventScroll: true });
        return;
      }
      const requestId = ++this.reviewAiPolishRequestId;
      this.reviewAiItemId = item.id;
      this.reviewAiPolishLoading = true;
      this.reviewAiPolishError = "";
      this.renderReviewAi();
      try {
        const lexicon = await this.resolveLexiconForAiReview(item, config);
        if (requestId !== this.reviewAiPolishRequestId || this.recordItem?.id !== item.id) {
          return;
        }
        const snapshot = this.buildCurrentReviewAiSnapshot(item, config, lexicon, {
          captureLivePage: true
        });
        const data = await this.reviewAiService.polish(settings, snapshot, {
          draft,
          tweak: this.reviewAiPolishTweak
        });
        if (requestId !== this.reviewAiPolishRequestId || this.recordItem?.id !== item.id) {
          return;
        }
        this.reviewAiPolishLoading = false;
        this.reviewAiPolishData = data;
        this.reviewAiPolishContextMeta = summarizeReviewAiContext(snapshot);
        this.reviewAiPolishError = "";
        this.renderReviewAi();
      } catch (error) {
        if (requestId !== this.reviewAiPolishRequestId || this.recordItem?.id !== item.id) {
          return;
        }
        this.reviewAiPolishLoading = false;
        this.reviewAiPolishError = toErrorMessage(error);
        this.renderReviewAi();
        this.showToast(`AI 润色失败：${this.reviewAiPolishError}`, {
          tone: "error"
        });
      }
    }
    applyAiReviewCandidate(text, mode = "replace") {
      if (!this.recordItem || this.reviewInput.disabled) {
        return;
      }
      const next = applyAiReviewText(this.reviewInput.value, text, mode);
      if (next.value === next.previousValue) {
        return;
      }
      this.reviewAiUndoValue = next.previousValue;
      this.reviewInput.value = next.value;
      this.reviewSelectionRange = { start: next.cursor, end: next.cursor };
      this.enterRecordReviewEdit({ range: this.reviewSelectionRange });
      this.enterRecordFocusMode();
      this.recordDirty = true;
      this.clearDuplicateWarning();
      this.clearDeleteArchivedConfirm();
      this.setRecordStatus("正在缓存本机草稿", "progress");
      this.scheduleRecognitionDraftSave();
      this.renderReviewAi();
    }
    undoAiReviewApply() {
      if (this.reviewAiUndoValue === null || !this.recordItem || this.reviewInput.disabled) {
        return;
      }
      const previous = this.reviewAiUndoValue;
      this.reviewAiUndoValue = null;
      this.reviewInput.value = previous;
      this.reviewSelectionRange = { start: previous.length, end: previous.length };
      this.enterRecordReviewEdit({ range: this.reviewSelectionRange });
      this.recordDirty = true;
      this.setRecordStatus("正在缓存本机草稿", "progress");
      this.scheduleRecognitionDraftSave();
      this.renderReviewAi();
      this.showToast("已恢复填入前的短评内容");
    }
    async copyAiReviewText(text, copyButton, successMessage = "已复制到剪贴板") {
      const copied = await this.copyTextToClipboard(text);
      if (!copied) {
        this.showToast("复制失败，请稍后重试", { tone: "error" });
        return;
      }
      this.showToast(successMessage);
      const previous = this.reviewAiCopyTimers.get(copyButton);
      if (previous) {
        clearTimeout(previous);
      }
      const labelNode = copyButton.querySelector("span");
      const original = labelNode?.textContent ?? "";
      if (labelNode) {
        labelNode.textContent = "已复制";
      }
      copyButton.classList.add("is-copied");
      const timer = setTimeout(() => {
        if (labelNode) {
          labelNode.textContent = original || "复制";
        }
        copyButton.classList.remove("is-copied");
        this.reviewAiCopyTimers.delete(copyButton);
      }, 1e3);
      this.reviewAiCopyTimers.set(copyButton, timer);
    }
    syncReviewAiTweakChips() {
      const active = this.reviewAiPolishTweak.trim();
      for (const chip of this.reviewAiTweakChipButtons ?? []) {
        chip.classList.toggle("is-active", chip.dataset.tweak === active);
      }
    }
    renderReviewAiToggleState() {
      if (!this.reviewAiToggle) {
        return;
      }
      const config = this.getAiReviewConfig();
      const visible = config.enabled;
      this.reviewAiToggle.hidden = !visible;
      const isOpen = visible && this.reviewAiOpen && Boolean(this.recordItem);
      this.reviewAiToggle.classList.toggle("is-open", isOpen);
      this.reviewAiToggle.classList.toggle(
        "is-loading",
        this.reviewAiSuggestLoading || this.reviewAiPolishLoading
      );
      this.reviewAiToggle.setAttribute("aria-expanded", String(isOpen));
      if (this.reviewAiToggleDot) {
        const hasReady = !isOpen && visible && (this.reviewAiSuggestLoading || this.reviewAiItemId === this.recordItem?.id && Boolean(this.reviewAiSuggestData?.suggestions?.length));
        this.reviewAiToggleDot.hidden = !hasReady;
        this.reviewAiToggleDot.classList.toggle(
          "is-loading",
          this.reviewAiSuggestLoading
        );
      }
    }
    buildReviewAiCard({ tag, note = "", text, allowAppend = false, primaryLabel = "填入" }) {
      const copyBtn = element(
        "button",
        {
          className: "scout-ai-review-btn scout-ai-review-btn-ghost",
          attrs: { type: "button" },
          on: { click: () => this.copyAiReviewText(text, copyBtn, "已复制短评") }
        },
        [icon(Copy), element("span", { text: "复制" })]
      );
      const actions = [
        element("button", {
          className: "scout-ai-review-btn scout-ai-review-btn-primary",
          text: primaryLabel,
          attrs: { type: "button", ...this.reviewInput.disabled ? { disabled: "" } : {} },
          on: { click: () => this.applyAiReviewCandidate(text, "replace") }
        })
      ];
      if (allowAppend) {
        actions.push(
          element("button", {
            className: "scout-ai-review-btn",
            text: "追加",
            attrs: { type: "button", ...this.reviewInput.disabled ? { disabled: "" } : {} },
            on: { click: () => this.applyAiReviewCandidate(text, "append") }
          })
        );
      }
      actions.push(copyBtn);
      const headChildren = [
        element("span", { className: "scout-ai-review-tag", text: tag })
      ];
      if (note) {
        headChildren.push(
          element("span", { className: "scout-ai-review-note", text: note })
        );
      }
      return element("div", { className: "scout-ai-review-card" }, [
        element("div", { className: "scout-ai-review-card-head" }, headChildren),
        element("p", { className: "scout-ai-review-text", text }),
        element("div", { className: "scout-ai-review-card-actions" }, actions)
      ]);
    }
    renderReviewAi() {
      this.renderReviewAiToggleState();
      if (!this.reviewAiPanel) {
        return;
      }
      const settings = this.settingsStore.get();
      const config = this.getAiReviewConfig(settings);
      const isOpen = config.enabled && this.reviewAiOpen && Boolean(this.recordItem);
      this.reviewAiPanel.hidden = !isOpen;
      if (!isOpen) {
        return;
      }
      const isSuggest = this.reviewAiMode === REVIEW_AI_MODES.SUGGEST;
      for (const [modeId, tabButton] of this.reviewAiTabButtons.entries()) {
        const selected = modeId === this.reviewAiMode;
        tabButton.classList.toggle("is-active", selected);
        tabButton.setAttribute("aria-selected", String(selected));
      }
      const hasKey = hasAiReviewApiKey(settings);
      const hasDraft = Boolean(this.reviewInput.value.trim());
      this.reviewAiRefreshButton.hidden = !isSuggest;
      this.reviewAiRefreshButton.disabled = this.reviewAiSuggestLoading || !hasKey;
      this.reviewAiRefreshButton.classList.toggle("is-loading", this.reviewAiSuggestLoading);
      const matchesPage = this.isCurrentPageMatchingRecordItem(this.recordItem);
      this.reviewAiContextBar.hidden = !hasKey;
      if (hasKey) {
        this.reviewAiQuickCommentsToggle.checked = config.includePageComments;
        this.reviewAiQuickPageTextToggle.checked = config.includePageText;
        this.reviewAiQuickLimitButton.textContent = `上限 ${config.maxPageContextChars} 字`;
        this.reviewAiContextHint.hidden = matchesPage;
      }
      this.reviewAiUndoBar.hidden = this.reviewAiUndoValue === null;
      this.reviewAiPolishControls.hidden = isSuggest || !hasKey;
      if (!isSuggest) {
        this.reviewAiPolishRunButton.disabled = this.reviewAiPolishLoading || !hasDraft || !hasKey || this.reviewInput.disabled;
        this.reviewAiPolishRunButton.classList.toggle("is-loading", this.reviewAiPolishLoading);
        const runLabel = this.reviewAiPolishRunButton.querySelector("span");
        if (runLabel) {
          runLabel.textContent = this.reviewAiPolishLoading ? "润色中…" : "润色";
        }
        this.syncReviewAiTweakChips();
      }
      this.reviewAiBody.replaceChildren();
      if (!hasKey) {
        this.reviewAiBody.append(
          element("div", { className: "scout-ai-review-empty" }, [
            element("p", {
              text: "尚未填写 DeepSeek API Key。配置仅保存在本机浏览器/扩展存储中，不会上传到 GitHub。"
            }),
            element(
              "button",
              {
                className: "scout-ai-review-btn scout-ai-review-btn-primary",
                attrs: { type: "button" },
                on: { click: () => this.openSettings({ focus: "apiKey" }) }
              },
              [icon(KeyRound), element("span", { text: "去填写 API Key" })]
            )
          ])
        );
        return;
      }
      if (isSuggest) {
        if (this.reviewAiSuggestLoading) {
          this.reviewAiBody.append(
            element("div", {
              className: "scout-ai-review-status",
              text: "正在结合作品信息生成简短参考评价…"
            })
          );
          return;
        }
        if (this.reviewAiSuggestError) {
          this.reviewAiBody.append(
            element("div", { className: "scout-ai-review-empty is-error" }, [
              element("p", { text: this.reviewAiSuggestError }),
              element("button", {
                className: "scout-ai-review-btn",
                text: "重试",
                attrs: { type: "button" },
                on: { click: () => this.loadReviewAiSuggestions({ force: true }) }
              })
            ])
          );
          return;
        }
        const data = this.reviewAiItemId === this.recordItem?.id ? this.reviewAiSuggestData : null;
        if (!data?.suggestions?.length) {
          this.reviewAiBody.append(
            element("div", { className: "scout-ai-review-empty" }, [
              element("p", {
                text: "根据作品进度、评分与词盘信息，快速生成几条简短参考评价。"
              }),
              element(
                "button",
                {
                  className: "scout-ai-review-btn scout-ai-review-btn-primary",
                  attrs: { type: "button" },
                  on: { click: () => this.loadReviewAiSuggestions({ force: false }) }
                },
                [icon(Sparkles), element("span", { text: "生成参考评价" })]
              )
            ])
          );
          return;
        }
        if (config.showSummary && data.summary) {
          const copySummaryBtn = element(
            "button",
            {
              className: "scout-ai-review-btn scout-ai-review-btn-ghost",
              attrs: { type: "button" },
              on: {
                click: () => this.copyAiReviewText(data.summary, copySummaryBtn, "已复制一句话看点")
              }
            },
            [icon(Copy), element("span", { text: "复制" })]
          );
          this.reviewAiBody.append(
            element("div", { className: "scout-ai-review-summary" }, [
              element("div", { className: "scout-ai-review-summary-copy" }, [
                element("span", { className: "scout-ai-review-summary-label", text: "看点" }),
                element("span", { text: data.summary })
              ]),
              copySummaryBtn
            ])
          );
        }
        const list = element(
          "div",
          { className: "scout-ai-review-list" },
          data.suggestions.map(
            (entry) => this.buildReviewAiCard({
              tag: entry.angle,
              text: entry.text,
              allowAppend: hasDraft,
              primaryLabel: hasDraft ? "替换" : "填入"
            })
          )
        );
        this.reviewAiBody.append(list);
        const lengthLabel = REVIEW_AI_LENGTH_OPTIONS.find((item) => item.id === config.length)?.label ?? "";
        const contextSummary = this.formatReviewAiContextMeta(
          this.reviewAiSuggestContextMeta,
          config,
          { matchesPage, isSuggest: true }
        );
        this.reviewAiBody.append(
          element("div", {
            className: "scout-ai-review-meta",
            text: [
              this.reviewAiSuggestFromCache ? "来自本机 7 天缓存" : "刚刚生成",
              lengthLabel,
              contextSummary
            ].filter(Boolean).join(" · ")
          })
        );
        return;
      }
      if (this.reviewAiPolishLoading) {
        this.reviewAiBody.append(
          element("div", {
            className: "scout-ai-review-status",
            text: "正在忠实原意润色短评…"
          })
        );
        return;
      }
      if (this.reviewAiPolishError) {
        this.reviewAiBody.append(
          element("div", { className: "scout-ai-review-empty is-error" }, [
            element("p", { text: this.reviewAiPolishError }),
            element("button", {
              className: "scout-ai-review-btn",
              text: "重试",
              attrs: { type: "button" },
              on: { click: () => this.runReviewAiPolish() }
            })
          ])
        );
        return;
      }
      const polishData = this.reviewAiItemId === this.recordItem?.id ? this.reviewAiPolishData : null;
      if (!polishData?.revisions?.length) {
        this.reviewAiBody.append(
          element("div", {
            className: "scout-ai-review-status",
            text: hasDraft ? "点击「润色」优化当前短评，可选填微调方向。" : "先在上方短评框写几句想法，或切到「参考评价」挑一条起步。"
          })
        );
        return;
      }
      this.reviewAiBody.append(
        element(
          "div",
          { className: "scout-ai-review-list" },
          polishData.revisions.map(
            (revision) => this.buildReviewAiCard({
              tag: revision.label,
              note: revision.note,
              text: revision.text,
              allowAppend: false,
              primaryLabel: "替换"
            })
          )
        )
      );
      const polishContextSummary = this.formatReviewAiContextMeta(
        this.reviewAiPolishContextMeta,
        config,
        { matchesPage, isSuggest: false }
      );
      if (polishContextSummary) {
        this.reviewAiBody.append(
          element("div", {
            className: "scout-ai-review-meta",
            text: polishContextSummary
          })
        );
      }
    }
    openCoverViewer() {
      if (!this.currentCoverUrl) {
        return;
      }
      this.coverViewerImage.src = this.currentCoverUrl;
      this.coverViewerTitle.textContent = this.recordItem ? itemDisplayTitle2(this.recordItem) : "";
      this.coverViewer.hidden = false;
      this.coverViewer.querySelector("button")?.focus({ preventScroll: true });
    }
    closeCoverViewer() {
      this.coverViewer.hidden = true;
      this.coverViewerImage.removeAttribute("src");
      this.coverFrame.focus({ preventScroll: true });
    }
    syncRecordRating() {
      for (const ratingButton of this.ratingButtons) {
        const selected = Number(ratingButton.dataset.rating) === this.recordRating;
        ratingButton.classList.toggle("is-selected", selected);
        ratingButton.setAttribute("aria-checked", selected ? "true" : "false");
      }
      this.recordRatingValue.textContent = this.recordRating ? `${this.recordRating} / 10` : "未评分";
    }
    renderPersonalRecord(item) {
      const recordStoreReady = Boolean(this.personalRecordStore);
      const itemChanged = this.recordItem?.id !== item?.id;
      if (itemChanged) {
        if (this.recordDirty) {
          this.persistRecognitionDraft({ silent: true });
        }
        clearTimeout(this.draftSaveTimer);
        this.draftSaveTimer = null;
        this.recordLoadRequestId += 1;
        this.clearDuplicateWarning();
        this.clearDeleteArchivedConfirm();
        this.recordItem = item ?? null;
        const watchingSeed = this.pendingWatchingSeed && item?.id && (this.pendingWatchingSeed.itemId === item.id || watchingRecordMatchesItem(this.pendingWatchingSeed, item.id, item)) ? this.pendingWatchingSeed : null;
        this.pendingWatchingSeed = null;
        this.recordRemoteRecord = watchingSeed ? {
          id: String(watchingSeed.id),
          record: watchingSeed,
          path: WATCHING_JSONL_PATH,
          htmlUrl: "",
          source: WATCH_MODES.WATCHING
        } : null;
        this.setRecordRemoteLink(this.recordRemoteRecord);
        const cachedDraft = item?.id ? this.recognitionCache?.get(this.activeRecognitionDraftPageUrl()) : null;
        const matchingDraft = watchingSeed?.draft ?? (cachedDraft?.item?.id === item?.id ? cachedDraft : null);
        const storedRecord = item?.id ? this.personalRecordStore?.get(item.id) : null;
        const hasUnsyncedStored = Boolean(
          storedRecord && storedRecord.syncedFromRemote !== true && hasRecordContent(storedRecord)
        );
        const record = matchingDraft ? matchingDraft : watchingSeed ? hasUnsyncedStored ? {
          ...storedRecord,
          mode: normalizeWatchMode(storedRecord.mode, WATCH_MODES.WATCHING),
          watchedEpisode: sanitizeWatchedEpisode(storedRecord.watchedEpisode, null) ?? sanitizeWatchedEpisode(watchingSeed.watchedEpisode, null),
          remoteSource: WATCH_MODES.WATCHING
        } : {
          rating: hasNumericRating(watchingSeed) ? Number(watchingSeed.rating) : null,
          review: String(watchingSeed.review ?? ""),
          mode: WATCH_MODES.WATCHING,
          modeSource: "remote",
          watchedEpisode: sanitizeWatchedEpisode(
            watchingSeed.watchedEpisode,
            null
          ),
          remoteSource: WATCH_MODES.WATCHING,
          syncedFromRemote: true
        } : storedRecord;
        const inferred = this.inferRecordWatchMode(item);
        this.recordRemoteSource = watchingSeed ? WATCH_MODES.WATCHING : normalizeWatchMode(record?.remoteSource, null);
        if (this.recordRemoteSource === WATCH_MODES.ARCHIVED) {
          this.recordMode = WATCH_MODES.ARCHIVED;
          this.recordModeSource = "remote";
        } else if (normalizeWatchMode(record?.mode, null)) {
          this.recordMode = record.mode;
          this.recordModeSource = record.modeSource || (this.recordRemoteSource ? "remote" : "manual");
        } else if (this.recordRemoteSource === WATCH_MODES.WATCHING) {
          this.recordMode = WATCH_MODES.WATCHING;
          this.recordModeSource = "remote";
        } else {
          this.recordMode = inferred.mode;
          this.recordModeSource = "auto";
        }
        this.recordWatchedEpisode = sanitizeWatchedEpisode(
          record?.watchedEpisode ?? watchingSeed?.watchedEpisode,
          null
        );
        this.episodePickerOpen = false;
        this.episodePickerPage = episodePageForValue(this.recordWatchedEpisode);
        this.seedRecordTotalEpisodes(item);
        this.recordRating = record?.rating ?? null;
        this.recordDirty = false;
        this.reviewInput.value = record?.review ?? "";
        this.resetReviewLexicon({ close: !item });
        this.resetReviewAi({ close: !item });
        this.renderRecordReview();
        if (this.reviewLexiconOpen && item) {
          this.loadReviewLexicon();
        }
        this.setRecordStatus(
          matchingDraft ? watchingSeed ? "已载入在追草稿" : this.recognitionDraftCrossPage ? "已载入最近未提交草稿" : "已恢复本机未同步草稿" : watchingSeed ? hasUnsyncedStored ? "已载入在追草稿" : "正在追 · 已载入追番记录" : hasRecordContent(record) || this.recordRemoteSource === WATCH_MODES.WATCHING ? this.recordRemoteSource === WATCH_MODES.WATCHING ? "已载入缓存的在追记录" : "已载入本地草稿" : "尚未填写",
          matchingDraft || watchingSeed && hasUnsyncedStored ? "warning" : ""
        );
        const skipDraftCache = this.recordRemoteSource === WATCH_MODES.ARCHIVED || this.selectedResult?.matchedBy?.includes("watching-shelf") || Boolean(record?.syncedFromRemote) && !this.recordDirty;
        if (item?.id && !matchingDraft && !skipDraftCache) {
          this.recognitionCache?.save(
            this.activeRecognitionDraftPageUrl(),
            {
              item,
              selectedResult: this.selectedResult?.item?.id === item.id ? this.selectedResult : null,
              recognitionResult: this.currentResult,
              rating: record?.rating ?? null,
              review: record?.review ?? "",
              mode: this.recordMode,
              modeSource: this.recordModeSource,
              watchedEpisode: this.recordWatchedEpisode,
              remoteSource: this.recordRemoteSource
            }
          );
        }
      }
      const enabled = Boolean(item?.id && recordStoreReady);
      const displayTitle = itemDisplayTitle2(item);
      this.recordSection.hidden = !enabled;
      this.recordItemLabel.textContent = displayTitle || "先选定一个候选";
      this.recordItemLabel.title = displayTitle;
      if (this.currentCoverUrl) {
        this.coverImage.alt = displayTitle ? `${displayTitle} 封面` : "番剧封面";
        this.coverFrame.setAttribute(
          "aria-label",
          `${displayTitle || "番剧"}封面大图`
        );
      }
      this.syncRecordRating();
      this.syncRecordWatchState();
      this.syncRecordGithubState();
      if (itemChanged && enabled) {
        if (this.githubRecordConfig(this.settingsStore.get())) {
          this.loadRemoteRecordForCurrentItem();
        } else {
          this.syncReviewAiCachePreview();
          const settings = this.settingsStore.get();
          const aiConfig = this.getAiReviewConfig(settings);
          if (this.reviewAiOpen && this.reviewAiMode === REVIEW_AI_MODES.SUGGEST && aiConfig.autoGenerateOnOpen && !this.reviewAiSuggestData && isAiReviewReady(settings)) {
            this.loadReviewAiSuggestions({ force: false });
          } else {
            this.scheduleAutoSummarizeReview();
          }
        }
      }
    }
    setRecordRemoteLink(remoteRecord) {
      if (!this.recordRemoteLink) {
        return;
      }
      let href = String(remoteRecord?.htmlUrl ?? "");
      if (!href && remoteRecord?.id) {
        try {
          const repository = parseGithubRepository(
            this.settingsStore.get().github.repositoryUrl
          );
          const branch = (this.settingsStore.get().github.branch || "main").split("/").map(encodeURIComponent).join("/");
          const fallbackPath = remoteRecord?.source === WATCH_MODES.WATCHING || remoteRecord?.path === WATCHING_JSONL_PATH ? WATCHING_JSONL_PATH : ANIME_JSONL_PATH;
          href = `${repository.webUrl}/blob/${branch}/${fallbackPath}`;
        } catch {
          href = "";
        }
      }
      this.recordRemoteLink.hidden = !href;
      if (href) {
        this.recordRemoteLink.href = href;
        this.recordRemoteLink.title = remoteRecord?.path ? `${remoteRecord.path} · ${remoteRecord.sha ?? ""}`.trim() : "查看 GitHub 记录";
      } else {
        this.recordRemoteLink.setAttribute("href", "#");
        this.recordRemoteLink.removeAttribute("title");
      }
      this.syncRecordRemoteBar();
    }
    syncRecordRemoteBar() {
      if (!this.recordRemoteBar) {
        return;
      }
      const linkHidden = !this.recordRemoteLink || this.recordRemoteLink.hidden;
      const deleteHidden = !this.deleteArchivedButton || this.deleteArchivedButton.hidden;
      this.recordRemoteBar.hidden = linkHidden && deleteHidden;
    }
    syncRecordGithubState() {
      if (!this.saveRecordButtonTextNode) {
        return;
      }
      const settings = this.settingsStore.get();
      const configured = Boolean(this.githubRecordConfig(settings));
      const writable = configured && Boolean(String(settings.github.token ?? "").trim());
      const enabled = Boolean(this.recordItem?.id && this.personalRecordStore);
      const lockedArchived = this.isLockedArchived();
      const knownWatching = this.isKnownWatching();
      const isWatching = !lockedArchived && this.recordMode === WATCH_MODES.WATCHING;
      if (!writable) {
        this.saveRecordButtonTextNode.textContent = "保存草稿";
      } else if (isWatching) {
        this.saveRecordButtonTextNode.textContent = knownWatching ? "更新追番进度" : "加入正在追";
      } else if (knownWatching) {
        this.saveRecordButtonTextNode.textContent = "归档到已评分";
      } else {
        this.saveRecordButtonTextNode.textContent = "同步到 GitHub";
      }
      this.reviewInput.disabled = !enabled || this.recordSaving;
      if (this.reviewLexiconToggle) {
        this.reviewLexiconToggle.disabled = !enabled || this.recordSaving || !this.recordItem;
      }
      if (this.reviewAiToggle) {
        this.reviewAiToggle.disabled = !enabled || this.recordSaving || !this.recordItem;
        this.renderReviewAiToggleState();
      }
      this.saveRecordButton.disabled = !enabled || this.recordSaving;
      if (this.markCompletedButton) {
        const showDirectComplete = Boolean(enabled && knownWatching && isWatching);
        this.markCompletedButton.hidden = !showDirectComplete;
        this.markCompletedButton.disabled = !showDirectComplete || this.recordSaving;
      }
      if (this.clearRecordButton) {
        this.clearRecordButton.disabled = !enabled || this.recordSaving;
      }
      if (this.modeArchivedButton) {
        this.modeArchivedButton.disabled = !enabled || this.recordSaving;
      }
      if (this.modeWatchingButton) {
        this.modeWatchingButton.disabled = !enabled || this.recordSaving || lockedArchived;
        this.modeWatchingButton.title = lockedArchived ? "该番剧已在已评分档案库中，无法加入正在追" : "";
      }
      if (this.episodeInput) {
        this.episodeInput.disabled = !enabled || this.recordSaving;
        this.episodeDecButton.disabled = !enabled || this.recordSaving || this.recordWatchedEpisode !== null && this.recordWatchedEpisode <= 0;
        this.renderEpisodePicker();
      }
      for (const ratingButton of this.ratingButtons) {
        ratingButton.disabled = !enabled || this.recordSaving;
      }
      if (this.cancelDuplicateButton) {
        this.cancelDuplicateButton.disabled = this.recordSaving;
      }
      if (this.confirmDuplicateButton) {
        this.confirmDuplicateButton.disabled = this.recordSaving;
      }
      if (this.replaceDuplicateButton) {
        this.replaceDuplicateButton.disabled = this.recordSaving || this.duplicateWarning?.dataset?.kind !== "existing";
      }
      const canDeleteArchived = Boolean(
        enabled && writable && this.currentArchivedRecordId() && typeof this.githubRecords?.deleteRecord === "function"
      );
      if (this.deleteArchivedButton) {
        this.deleteArchivedButton.hidden = !canDeleteArchived;
        this.deleteArchivedButton.disabled = !canDeleteArchived || this.recordSaving;
      }
      if (!canDeleteArchived && !this.recordDeleting) {
        this.clearDeleteArchivedConfirm();
      }
      if (this.cancelDeleteButton) {
        this.cancelDeleteButton.disabled = this.recordSaving;
      }
      if (this.confirmDeleteButton) {
        this.confirmDeleteButton.disabled = this.recordSaving || !canDeleteArchived;
      }
      this.syncRecordRemoteBar();
      if (writable && knownWatching && isWatching) {
        this.recordNote.textContent = "在追记录会写入 data/watching.jsonl；看完后可直接点「标记为已看完」，一次提交移出正在追并加入已看完。";
      } else if (writable && isWatching) {
        this.recordNote.textContent = "在追记录（含评分与追到集数）会写入 data/watching.jsonl，不影响已评分档案。";
      } else if (writable && knownWatching) {
        this.recordNote.textContent = "点击归档会把当前评分与短评写入 data/anime.jsonl，并自动移出正在追列表。";
      } else if (canDeleteArchived) {
        this.recordNote.textContent = "修改后点击同步可更新 GitHub 档案；如需移除，可点击下方“删除已评分档案”（提交时自动备份）。";
      } else if (writable) {
        this.recordNote.textContent = "评分和短评会自动缓存到本机；点击同步后才会写入 GitHub，失败时缓存保留。";
      } else if (configured) {
        this.recordNote.textContent = "评分和短评会自动缓存到本机。仓库已配置但缺少 Token，请在扩展设置中补充。";
      } else {
        this.recordNote.textContent = "评分和短评会自动缓存到本机；在扩展设置中连接 GitHub 后可同步。";
      }
    }
    applyRemoteRecord(record, source = WATCH_MODES.ARCHIVED) {
      const normalizedSource = normalizeWatchMode(source, WATCH_MODES.ARCHIVED);
      const rating = Number(record?.rating);
      this.recordRating = record?.rating !== null && record?.rating !== void 0 && record?.rating !== "" && Number.isFinite(rating) && rating >= 0 && rating <= 10 ? Math.round(rating * 10) / 10 : null;
      this.recordRemoteSource = normalizedSource;
      this.recordMode = normalizedSource;
      this.recordModeSource = "remote";
      this.recordWatchedEpisode = normalizedSource === WATCH_MODES.WATCHING ? sanitizeWatchedEpisode(record?.watchedEpisode, null) : null;
      this.reviewInput.value = String(record?.review ?? "");
      this.reviewAiUndoValue = null;
      this.renderRecordReview();
      this.syncReviewAiCachePreview();
      this.recordDirty = false;
      clearTimeout(this.draftSaveTimer);
      this.draftSaveTimer = null;
      const keepWatchingDraft = normalizedSource === WATCH_MODES.WATCHING && !this.selectedResult?.matchedBy?.includes("watching-shelf") && Boolean(this.recordItem?.id);
      if (keepWatchingDraft) {
        this.recognitionCache?.save(this.activeRecognitionDraftPageUrl(), {
          item: this.recordItem,
          selectedResult: this.selectedResult?.item?.id === this.recordItem.id ? this.selectedResult : null,
          recognitionResult: this.currentResult,
          rating: this.recordRating,
          review: this.reviewInput.value,
          mode: WATCH_MODES.WATCHING,
          modeSource: "remote",
          watchedEpisode: this.recordWatchedEpisode,
          remoteSource: WATCH_MODES.WATCHING,
          syncedFromRemote: true,
          updatedAt: record?.updatedAt
        });
      } else {
        this.recognitionCache?.clear(this.activeRecognitionDraftPageUrl());
        if (this.recordItem?.id) {
          this.recognitionCache?.clearItem(this.recordItem.id);
        }
        if (record?.id && record.id !== this.recordItem?.id) {
          this.recognitionCache?.clearItem(record.id);
        }
        this.recognitionDraftPageUrl = null;
        this.recognitionDraftCrossPage = false;
      }
      this.syncRecordRating();
      this.syncRecordWatchState();
      this.personalRecordStore?.save(
        this.recordItem.id,
        {
          rating: this.recordRating,
          review: this.reviewInput.value,
          mode: normalizedSource,
          modeSource: "remote",
          watchedEpisode: this.recordWatchedEpisode,
          remoteSource: normalizedSource,
          syncedFromRemote: true,
          updatedAt: record?.updatedAt
        },
        { preserveUpdatedAt: true }
      );
    }
    async loadRemoteRecordForCurrentItem() {
      const item = this.recordItem;
      const settings = this.settingsStore.get();
      if (!item?.id || !this.githubRecords || !this.githubRecordConfig(settings)) {
        this.recordRemoteRecord = null;
        this.setRecordRemoteLink(null);
        this.syncRecordGithubState();
        return;
      }
      const requestId = ++this.recordLoadRequestId;
      this.recordRemoteLoadInFlight = true;
      const selectedResult = this.selectedResult?.item?.id === item.id ? this.selectedResult : null;
      this.setRecordStatus("本地草稿已载入 · 正在读取 GitHub", "progress");
      try {
        const remote = await this.githubRecords.loadForItem(
          item,
          selectedResult
        );
        if (requestId !== this.recordLoadRequestId || this.recordItem?.id !== item.id) {
          return;
        }
        this.recordRemoteRecord = remote;
        this.setRecordRemoteLink(remote);
        if (!remote) {
          const local2 = this.personalRecordStore?.get(item.id);
          const previousRemoteSource = normalizeWatchMode(local2?.remoteSource, null) || this.recordRemoteSource;
          this.recordRemoteSource = null;
          this.clearDeleteArchivedConfirm();
          if (!this.recordDirty && local2?.syncedFromRemote) {
            this.resetRecordAfterRemoteRemoval(item);
            this.setRecordStatus(
              previousRemoteSource === WATCH_MODES.ARCHIVED ? "远端已评分档案已删除 · 已清理本地缓存" : "远端记录已移除 · 已清理本地缓存",
              "warning"
            );
            return;
          }
          if (previousRemoteSource && hasRecordContent(local2)) {
            this.personalRecordStore?.save(
              item.id,
              {
                ...local2,
                mode: local2.modeSource === "remote" ? this.recordInferredMode : local2.mode,
                modeSource: local2.modeSource === "remote" ? "auto" : local2.modeSource,
                remoteSource: null,
                syncedFromRemote: false
              },
              { preserveUpdatedAt: true }
            );
          }
          if (this.recordModeSource === "remote") {
            this.recordMode = this.recordInferredMode;
            this.recordModeSource = "auto";
          }
          this.setRecordStatus(
            hasRecordContent(local2) ? previousRemoteSource === WATCH_MODES.ARCHIVED ? "已载入本地草稿 · 远端档案已不存在" : "已载入本地草稿 · GitHub 尚无记录" : "尚未填写 · GitHub 尚无记录",
            "warning"
          );
          return;
        }
        const remoteSource = normalizeWatchMode(
          remote.source,
          remote.path === WATCHING_JSONL_PATH ? WATCH_MODES.WATCHING : WATCH_MODES.ARCHIVED
        );
        this.recordRemoteSource = remoteSource;
        if (remoteSource === WATCH_MODES.ARCHIVED) {
          this.recordMode = WATCH_MODES.ARCHIVED;
          this.recordModeSource = "remote";
        }
        const local = this.personalRecordStore?.get(item.id);
        if (this.recordDirty) {
          this.setRecordStatus(
            remoteSource === WATCH_MODES.WATCHING ? "仓库中正在追 · 当前编辑尚未覆盖" : "GitHub 记录已载入，当前编辑尚未覆盖",
            "warning"
          );
          return;
        }
        const remoteMatchesLocal = matchesRemoteRecordContent(
          local,
          remote.record,
          remoteSource
        );
        if (!hasRecordContent(local) || remoteMatchesLocal || recordTimestamp(remote.record) >= recordTimestamp(local)) {
          const wasAutoRestored = this.autoRestoredDraft;
          this.applyRemoteRecord(remote.record, remoteSource);
          if (wasAutoRestored && remoteSource === WATCH_MODES.ARCHIVED) {
            this.resetToIdleView();
            if (!this.restoreCachedRecognition({ requirePendingContent: true })) {
              if (this.watchingOverviewRecords.length > 0) {
                this.showWatchingOverview(this.watchingOverviewRecords);
              } else {
                this.restoreCachedRecognition();
              }
            }
            this.showToast("该番剧已在档案库中，已清理旧草稿");
            return;
          }
          const updatedAt = formatRecordTime(remote.record?.updatedAt);
          this.setRecordStatus(
            remoteSource === WATCH_MODES.WATCHING ? updatedAt ? `已载入在追记录 · ${updatedAt}` : "已载入在追记录" : updatedAt ? `已从 GitHub 载入 · ${updatedAt}` : "已从 GitHub 载入",
            "success"
          );
        } else {
          this.setRecordStatus(
            remoteSource === WATCH_MODES.WATCHING ? "本地草稿较新 · 可更新追番或直接归档" : "本地草稿较新 · 保存时将同步到 GitHub",
            "warning"
          );
        }
      } catch (error) {
        if (requestId !== this.recordLoadRequestId || this.recordItem?.id !== item.id) {
          return;
        }
        const local = this.personalRecordStore?.get(item.id);
        this.setRecordStatus(
          hasRecordContent(local) ? "本地草稿可用 · GitHub 读取失败" : "尚未填写 · GitHub 读取失败",
          "error"
        );
        this.showToast(
          hasRecordContent(local) ? `无法读取远端记录。本地草稿仍然保留。
${toErrorMessage(error)}` : `无法读取远端记录。
${toErrorMessage(error)}`,
          {
            tone: "error",
            title: "GitHub 读取失败"
          }
        );
      } finally {
        if (requestId === this.recordLoadRequestId) {
          this.recordRemoteLoadInFlight = false;
        }
        this.syncRecordWatchState();
        this.syncRecordGithubState();
        if (requestId === this.recordLoadRequestId && this.recordItem?.id === item.id) {
          this.syncReviewAiCachePreview();
          const latestSettings = this.settingsStore.get();
          const aiConfig = this.getAiReviewConfig(latestSettings);
          if (this.reviewAiOpen && this.reviewAiMode === REVIEW_AI_MODES.SUGGEST && aiConfig.autoGenerateOnOpen && !this.reviewAiSuggestData && !this.reviewAiSuggestLoading && isAiReviewReady(latestSettings)) {
            this.loadReviewAiSuggestions({ force: false });
          } else {
            this.scheduleAutoSummarizeReview();
          }
        }
      }
    }
    async savePersonalRecord(options = {}) {
      if (!this.recordItem?.id || !this.personalRecordStore) {
        return;
      }
      if (this.recordSaving) {
        return;
      }
      clearTimeout(this.draftSaveTimer);
      this.draftSaveTimer = null;
      this.clearDeleteArchivedConfirm();
      const item = this.recordItem;
      const selectedResult = this.selectedResult?.item?.id === item.id ? this.selectedResult : null;
      const lockedArchived = this.isLockedArchived();
      const targetMode = options.forceArchive || lockedArchived ? WATCH_MODES.ARCHIVED : this.recordMode;
      let watchedEpisode = this.recordWatchedEpisode;
      if (targetMode === WATCH_MODES.WATCHING) {
        try {
          watchedEpisode = parseWatchedEpisodeInput(this.episodeInput?.value);
        } catch (error) {
          this.setRecordStatus(toErrorMessage(error), "error");
          this.episodePickerOpen = true;
          this.renderEpisodePicker();
          this.episodeInput?.setAttribute("aria-invalid", "true");
          this.episodeInput?.focus();
          this.showToast(toErrorMessage(error), {
            tone: "error",
            title: "集数格式有误"
          });
          return;
        }
        this.recordWatchedEpisode = watchedEpisode;
      }
      const archiveFromWatching = Boolean(
        targetMode === WATCH_MODES.ARCHIVED && (options.forceArchive || this.isKnownWatching())
      );
      const watchingRecordId = archiveFromWatching ? this.currentWatchingRecordId() : null;
      const rating = this.recordRating;
      const review = this.reviewInput.value;
      await this.resolveItemCover(item);
      this.recordLoadRequestId += 1;
      const draftPayload = {
        rating,
        review,
        mode: targetMode,
        modeSource: this.recordModeSource,
        watchedEpisode: targetMode === WATCH_MODES.WATCHING ? watchedEpisode : this.recordWatchedEpisode,
        remoteSource: this.effectiveRemoteSource(),
        syncedFromRemote: false
      };
      const saved = this.personalRecordStore.save(item.id, draftPayload);
      if (!saved) {
        this.setRecordStatus("本机草稿保存失败", "error");
        this.showToast("无法写入浏览器本机存储，请检查脚本存储权限。", {
          tone: "error",
          title: "草稿保存失败"
        });
        return;
      }
      this.recordDirty = false;
      this.recognitionCache?.save(this.activeRecognitionDraftPageUrl(), {
        item,
        selectedResult,
        recognitionResult: this.currentResult,
        ...draftPayload,
        updatedAt: saved.updatedAt
      });
      const savedAt = new Date(
        saved.updatedAt
      ).toLocaleString("zh-CN", {
        hour: "2-digit",
        minute: "2-digit"
      });
      this.setRecordStatus(`本地草稿已保存 · ${savedAt}`, "warning");
      this.saveRecordButton.classList.add("is-confirmed");
      setTimeout(
        () => this.saveRecordButton.classList.remove("is-confirmed"),
        500
      );
      const settings = this.settingsStore.get();
      const writable = this.githubRecordConfig(settings) && Boolean(String(settings.github.token ?? "").trim());
      if (!writable || !this.githubRecords) {
        this.syncRecordWatchState();
        this.syncRecordGithubState();
        this.showToast(
          targetMode === WATCH_MODES.WATCHING ? "追番进度与评分已保存为本地草稿，刷新页面后仍可恢复。" : archiveFromWatching ? "已切换为归档草稿，配置 GitHub Token 后即可完成归档。" : "评分与短评已保存为本地草稿，刷新页面后仍可恢复。",
          {
            tone: "success",
            title: "草稿已保存"
          }
        );
        return;
      }
      const saveRequest = {
        item,
        selectedResult,
        aiResult: this.currentResult?.aiResult ?? null,
        rating,
        review,
        mode: targetMode,
        watchedEpisode: targetMode === WATCH_MODES.WATCHING ? watchedEpisode : null,
        archiveFromWatching,
        watchingRecordId
      };
      this.pendingGithubSave = saveRequest;
      await this.syncGithubRecord(saveRequest);
    }
    async syncGithubRecord(saveRequest, options = {}) {
      if (!saveRequest || !this.githubRecords) {
        return;
      }
      let latestProgress = null;
      const reportProgress2 = (progress) => {
        latestProgress = progress;
        const message = String(progress?.message ?? "").trim();
        const percent = Number(progress?.percent);
        const percentLabel = Number.isFinite(percent) ? ` · ${percent}%` : "";
        const retrying = progress?.phase === "retry";
        this.saveRecordButtonTextNode.textContent = retrying ? "自动重试" : "正在同步";
        this.setRecordStatus(
          `本地草稿已保存 · ${message || "正在同步到 GitHub"}${percentLabel}`,
          retrying ? "warning" : "progress"
        );
        this.showToast(
          `${message || "正在同步到 GitHub"}${percentLabel}`,
          {
            tone: retrying ? "warning" : "progress",
            title: retrying ? "正在自动重试" : "正在同步到 GitHub",
            duration: 0
          }
        );
      };
      this.recordSaving = true;
      this.syncRecordGithubState();
      this.saveRecordButton.classList.add("is-loading");
      this.saveRecordButtonTextNode.textContent = "正在同步";
      this.setRecordStatus(
        options.replaceExisting ? "本地草稿已保存 · 正在替换仓库中的评分与短评" : options.allowDuplicates ? "本地草稿已保存 · 已确认仍要添加，正在同步" : "本地草稿已保存 · 正在同步到 GitHub",
        "progress"
      );
      const isWatchingSave = saveRequest.mode === WATCH_MODES.WATCHING;
      const isArchiveSave = Boolean(
        !isWatchingSave && saveRequest.archiveFromWatching
      );
      try {
        const remote = isWatchingSave ? await this.githubRecords.saveWatchingRecord({
          item: saveRequest.item,
          selectedResult: saveRequest.selectedResult,
          aiResult: saveRequest.aiResult,
          rating: saveRequest.rating,
          review: saveRequest.review,
          watchedEpisode: saveRequest.watchedEpisode,
          onProgress: reportProgress2
        }) : isArchiveSave && typeof this.githubRecords.archiveWatchingRecord === "function" ? await this.githubRecords.archiveWatchingRecord({
          item: saveRequest.item,
          selectedResult: saveRequest.selectedResult,
          aiResult: saveRequest.aiResult,
          rating: saveRequest.rating,
          review: saveRequest.review,
          watchingRecordId: saveRequest.watchingRecordId,
          allowDuplicates: Boolean(options.allowDuplicates),
          replaceExisting: Boolean(options.replaceExisting),
          onProgress: reportProgress2
        }) : await this.githubRecords.saveRecord({
          item: saveRequest.item,
          selectedResult: saveRequest.selectedResult,
          aiResult: saveRequest.aiResult,
          rating: saveRequest.rating,
          review: saveRequest.review,
          archiveFromWatching: isArchiveSave,
          watchingRecordId: saveRequest.watchingRecordId,
          allowDuplicates: Boolean(options.allowDuplicates),
          replaceExisting: Boolean(options.replaceExisting),
          onProgress: reportProgress2
        });
        const resolvedSource = isWatchingSave ? WATCH_MODES.WATCHING : WATCH_MODES.ARCHIVED;
        this.recordRemoteRecord = {
          ...remote,
          source: resolvedSource
        };
        this.recordRemoteSource = resolvedSource;
        this.recordMode = resolvedSource;
        this.recordModeSource = "remote";
        this.recordWatchedEpisode = isWatchingSave ? sanitizeWatchedEpisode(remote.record?.watchedEpisode, null) : null;
        this.setRecordRemoteLink(this.recordRemoteRecord);
        this.pendingGithubSave = null;
        this.clearDuplicateWarning();
        clearTimeout(this.draftSaveTimer);
        this.draftSaveTimer = null;
        this.recognitionCache?.clear(this.activeRecognitionDraftPageUrl());
        if (saveRequest.item?.id) {
          this.recognitionCache?.clearItem(saveRequest.item.id);
        }
        this.recognitionDraftPageUrl = null;
        this.recognitionDraftCrossPage = false;
        this.autoRestoredDraft = false;
        if (saveRequest.item?.id) {
          this.personalRecordStore?.save(
            saveRequest.item.id,
            {
              rating: remote.record?.rating ?? saveRequest.rating,
              review: remote.record?.review ?? saveRequest.review,
              mode: isWatchingSave ? WATCH_MODES.WATCHING : WATCH_MODES.ARCHIVED,
              modeSource: "remote",
              watchedEpisode: isWatchingSave ? this.recordWatchedEpisode : null,
              remoteSource: isWatchingSave ? WATCH_MODES.WATCHING : WATCH_MODES.ARCHIVED,
              syncedFromRemote: true,
              updatedAt: remote.record?.updatedAt
            },
            { preserveUpdatedAt: true }
          );
        }
        if (isWatchingSave) {
          this.upsertWatchingShelfRecord(remote.record);
        } else {
          this.removeWatchingShelfRecord(
            remote.record?.id || saveRequest.item?.id,
            saveRequest.item
          );
        }
        const syncedAt = remote.record?.updatedAt || this.settingsStore.get().github.lastSyncedAt;
        const updatedSettings = this.settingsStore.update({
          github: {
            ...this.settingsStore.get().github,
            lastSyncedAt: syncedAt || (/* @__PURE__ */ new Date()).toISOString()
          }
        });
        this.githubLastSyncedAt = updatedSettings.github.lastSyncedAt;
        const syncedAtLabel = formatRecordTime(this.githubLastSyncedAt);
        const title = itemDisplayTitle2(saveRequest.item);
        if (isWatchingSave) {
          const epLabel = formatWatchedEpisode(remote.record?.watchedEpisode);
          this.setRecordStatus(
            `正在追 · ${epLabel} · ${syncedAtLabel}`,
            "success"
          );
          this.showToast(
            `《${title}》${remote.updatedExisting ? "追番进度已更新" : "已加入正在追列表"}（${epLabel}）。` + (syncedAtLabel ? `
同步时间：${syncedAtLabel}` : ""),
            {
              tone: "success",
              title: remote.updatedExisting ? "进度已更新" : "已加入正在追"
            }
          );
        } else {
          this.setRecordStatus(
            remote.archivedFromWatching ? `已归档到已评分 · ${syncedAtLabel}` : `已保存到 GitHub · ${syncedAtLabel}`,
            "success"
          );
          const archivedSuffix = remote.archivedFromWatching ? "，并已移出正在追列表" : "";
          this.showToast(
            `《${title}》的评分与短评${remote.replacedExisting ? "已替换原记录" : remote.appendedDuplicate ? "已作为新记录追加" : "已写入"}到个人数据仓库${archivedSuffix}。` + (syncedAtLabel ? `
同步时间：${syncedAtLabel}` : ""),
            {
              tone: "success",
              title: remote.archivedFromWatching ? "归档成功" : "同步成功"
            }
          );
        }
      } catch (error) {
        if (error instanceof AlreadyArchivedError) {
          const existing = error.existingRecord;
          const lockedRemote = {
            id: String(existing?.id ?? ""),
            record: existing,
            path: ANIME_JSONL_PATH,
            htmlUrl: "",
            source: WATCH_MODES.ARCHIVED
          };
          this.recordRemoteRecord = lockedRemote;
          this.recordRemoteSource = WATCH_MODES.ARCHIVED;
          this.recordMode = WATCH_MODES.ARCHIVED;
          this.recordModeSource = "remote";
          this.setRecordRemoteLink(lockedRemote);
          this.pendingGithubSave = null;
          this.clearDuplicateWarning();
          this.persistRecognitionDraft({ silent: true });
          this.setRecordStatus("已在档案库中 · 已锁定为追完归档", "warning");
          this.showToast(
            `评分与短评仍保留在本机，已切换为追完归档模式。
${error.message}`,
            {
              tone: "warning",
              title: "无法重复加入正在追",
              duration: 1e4
            }
          );
          return;
        }
        if (error instanceof DuplicateRecordError) {
          const hasExistingRecord = error.duplicates.some(
            (duplicate) => duplicate.kind === "existing"
          );
          this.pendingGithubSave = {
            ...saveRequest,
            archiveFromWatching: Boolean(
              saveRequest.archiveFromWatching || error.archiveFromWatching
            ),
            watchingRecordId: saveRequest.watchingRecordId || error.watchingRecordId || null
          };
          this.renderDuplicateWarning(error);
          this.setRecordStatus(
            hasExistingRecord ? "本地草稿已保存 · 请选择替换评价或仍然添加" : "本地草稿已保存 · 等待确认疑似重复",
            "warning"
          );
          this.showToast(
            hasExistingRecord ? "个人仓库中已有这部番剧。默认替换原记录的评分与短评；也可以仍然添加为独立记录。" : `${error.message}。请检查下方候选，确认不是同一季度后再同步。`,
            {
              tone: "warning",
              title: hasExistingRecord ? "仓库中已有该番剧" : "需要确认重复项"
            }
          );
          return;
        }
        this.pendingGithubSave = null;
        this.clearDuplicateWarning();
        const lastProgress = String(latestProgress?.message ?? "").trim();
        this.setRecordStatus(
          `本地草稿已保存 · GitHub 同步失败${lastProgress ? `（${lastProgress}）` : ""}`,
          "error"
        );
        this.showToast(
          `评分与短评仍保留在本机，修正问题后可再次点击同步。
${toErrorMessage(
            error
          )}${lastProgress ? `
最后阶段：${lastProgress}` : ""}`,
          {
            tone: "error",
            title: "GitHub 同步失败",
            duration: 12e3
          }
        );
      } finally {
        this.recordSaving = false;
        this.saveRecordButton.classList.remove("is-loading");
        this.syncRecordWatchState();
        this.syncRecordGithubState();
        if (!this.duplicateWarning.hidden) {
          const hasExistingRecord = this.duplicateWarning.dataset.kind === "existing";
          this.cancelDuplicateButton.disabled = false;
          this.confirmDuplicateButton.disabled = false;
          this.replaceDuplicateButton.disabled = !hasExistingRecord;
          if (hasExistingRecord) {
            this.replaceDuplicateButton.focus({ preventScroll: true });
          }
        }
      }
    }
    renderDuplicateWarning(error) {
      this.clearDeleteArchivedConfirm();
      const hasExistingRecord = error.duplicates.some(
        (duplicate) => duplicate.kind === "existing"
      );
      this.duplicateWarningTitle.textContent = hasExistingRecord ? "这部番剧已在个人仓库中" : "发现疑似重复番剧";
      this.duplicateWarning.dataset.kind = hasExistingRecord ? "existing" : "similar";
      const archiveNote = this.pendingGithubSave?.archiveFromWatching ? " 确认后也会自动移出正在追列表。" : "";
      this.duplicateWarningSummary.textContent = (hasExistingRecord ? `扫描 ${error.scannedCount} 条记录后发现已有记录。“替换评价”会更新原记录的评分与短评，并保留备注等资料；“仍然添加”会新增一条独立记录。` : `扫描 ${error.scannedCount} 条记录后发现 ${error.duplicates.length} 条可能重复。不同季度属于不同番剧，继续会新增一条独立记录。`) + archiveNote;
      this.confirmDuplicateButton.lastChild.textContent = "仍然添加";
      this.replaceDuplicateButton.lastChild.textContent = "替换评价";
      this.replaceDuplicateButton.hidden = !hasExistingRecord;
      this.duplicateWarningList.replaceChildren();
      for (const duplicate of error.duplicates) {
        const season = duplicate.season?.label ? ` · ${duplicate.season.label}` : "";
        this.duplicateWarningList.append(
          element("div", { className: "scout-duplicate-row" }, [
            element("div", { className: "scout-duplicate-copy" }, [
              element("strong", {
                text: `${duplicate.title || duplicate.id}${season}`
              }),
              element("span", {
                text: `${duplicate.reason} · ${formatConfidence(
                  duplicate.score
                )}`
              })
            ]),
            element("code", { text: duplicate.id })
          ])
        );
      }
      this.duplicateWarning.hidden = false;
      this.cancelDuplicateButton.disabled = this.recordSaving;
      this.confirmDuplicateButton.disabled = this.recordSaving;
      this.replaceDuplicateButton.disabled = this.recordSaving || !hasExistingRecord;
      this.duplicateWarning.scrollIntoView({
        behavior: "smooth",
        block: "center"
      });
      if (hasExistingRecord) {
        this.replaceDuplicateButton.focus({ preventScroll: true });
      }
    }
    clearDuplicateWarning() {
      if (!this.duplicateWarning) {
        return;
      }
      this.pendingGithubSave = null;
      this.duplicateWarning.hidden = true;
      delete this.duplicateWarning.dataset.kind;
      this.duplicateWarningList.replaceChildren();
      this.confirmDuplicateButton.lastChild.textContent = "仍然添加";
      this.replaceDuplicateButton.lastChild.textContent = "替换评价";
      this.replaceDuplicateButton.hidden = true;
      this.replaceDuplicateButton.disabled = false;
    }
    cancelDuplicateSync() {
      this.pendingGithubSave = null;
      this.clearDuplicateWarning();
      this.setRecordStatus(
        "本地草稿已保留 · 已取消 GitHub 同步",
        "warning"
      );
      this.showToast("没有写入 GitHub，评分与短评仍保留在本机。", {
        tone: "warning",
        title: "已取消同步"
      });
    }
    confirmDuplicateSync() {
      const pending = this.pendingGithubSave;
      if (!pending || this.recordSaving) {
        return;
      }
      this.syncGithubRecord(pending, { allowDuplicates: true });
    }
    replaceDuplicateSync() {
      const pending = this.pendingGithubSave;
      if (!pending || this.recordSaving) {
        return;
      }
      this.syncGithubRecord(pending, { replaceExisting: true });
    }
    openDeleteArchivedConfirm() {
      const recordId = this.currentArchivedRecordId();
      if (!this.recordItem?.id || !recordId || this.recordSaving || !this.deleteConfirm) {
        return;
      }
      this.clearDuplicateWarning();
      this.pendingDeleteRecordId = recordId;
      const remoteRecord = this.recordRemoteRecord?.record;
      const title = String(remoteRecord?.title ?? "").trim() || itemDisplayTitle2(this.recordItem) || recordId;
      const metaParts = [
        hasNumericRating(remoteRecord) ? `当前评分 ${remoteRecord.rating}/10` : "已归档（未评分）"
      ];
      const updatedLabel = formatRecordTime(remoteRecord?.updatedAt);
      if (updatedLabel) {
        metaParts.push(`更新于 ${updatedLabel}`);
      }
      this.deleteConfirmTitle.textContent = title;
      this.deleteConfirmMeta.textContent = metaParts.join(" · ");
      this.deleteConfirmId.textContent = recordId;
      this.deleteConfirmSummary.textContent = `确认后将把《${title}》从 GitHub 的 ${ANIME_JSONL_PATH} 移除并重建轻量索引，同时在同一提交中向 data/backups/ 保留删前备份快照。`;
      this.deleteConfirm.hidden = false;
      this.cancelDeleteButton.disabled = false;
      this.confirmDeleteButton.disabled = false;
      this.deleteConfirm.scrollIntoView({
        behavior: "smooth",
        block: "center"
      });
      this.cancelDeleteButton.focus({ preventScroll: true });
    }
    clearDeleteArchivedConfirm() {
      if (!this.deleteConfirm) {
        return;
      }
      this.pendingDeleteRecordId = null;
      this.deleteConfirm.hidden = true;
      if (this.confirmDeleteButton) {
        this.confirmDeleteButton.classList.remove("is-loading");
      }
      if (this.confirmDeleteButtonTextNode) {
        this.confirmDeleteButtonTextNode.textContent = "确认删除";
      }
    }
    cancelDeleteArchivedConfirm() {
      if (this.recordDeleting) {
        return;
      }
      this.clearDeleteArchivedConfirm();
      this.deleteArchivedButton?.focus({ preventScroll: true });
    }
    async confirmDeleteArchivedRecord() {
      const item = this.recordItem;
      const targetId = this.pendingDeleteRecordId || this.currentArchivedRecordId();
      const settings = this.settingsStore.get();
      const writable = Boolean(this.githubRecordConfig(settings)) && Boolean(String(settings.github?.token ?? "").trim());
      if (!item?.id || !targetId || !writable || !this.githubRecords?.deleteRecord || this.recordSaving) {
        return;
      }
      const selectedResult = this.selectedResult?.item?.id === item.id ? this.selectedResult : null;
      const title = String(this.recordRemoteRecord?.record?.title ?? "").trim() || itemDisplayTitle2(item) || targetId;
      let latestProgress = null;
      const reportProgress2 = (progress) => {
        latestProgress = progress;
        if (this.recordItem?.id !== item.id) {
          return;
        }
        const message = String(progress?.message ?? "").trim();
        const percent = Number(progress?.percent);
        const percentLabel = Number.isFinite(percent) ? ` · ${percent}%` : "";
        const retrying = progress?.phase === "retry";
        this.confirmDeleteButtonTextNode.textContent = retrying ? "自动重试" : "正在删除";
        this.setRecordStatus(
          `${message || "正在从 GitHub 删除档案"}${percentLabel}`,
          retrying ? "warning" : "progress"
        );
        this.showToast(`${message || "正在从 GitHub 删除档案"}${percentLabel}`, {
          tone: retrying ? "warning" : "progress",
          title: retrying ? "正在自动重试" : "正在删除已评分档案",
          duration: 0
        });
      };
      clearTimeout(this.draftSaveTimer);
      this.draftSaveTimer = null;
      this.recordLoadRequestId += 1;
      this.clearDuplicateWarning();
      this.recordSaving = true;
      this.recordDeleting = true;
      this.syncRecordGithubState();
      this.confirmDeleteButton.classList.add("is-loading");
      this.confirmDeleteButtonTextNode.textContent = "正在删除";
      this.setRecordStatus("正在从 GitHub 删除已评分档案", "progress");
      try {
        const result = await this.githubRecords.deleteRecord({
          item,
          selectedResult,
          recordId: targetId,
          onProgress: reportProgress2
        });
        if (result.deleted) {
          const updatedSettings = this.settingsStore.update({
            github: {
              ...this.settingsStore.get().github,
              lastSyncedAt: result.deletedAt || (/* @__PURE__ */ new Date()).toISOString()
            }
          });
          this.githubLastSyncedAt = updatedSettings.github.lastSyncedAt;
        }
        this.personalRecordStore?.remove(item.id);
        const isSameItem = this.recordItem?.id === item.id;
        if (isSameItem) {
          if (result.nextRemote) {
            const nextSource = normalizeWatchMode(
              result.nextRemote.source,
              result.nextRemote.path === WATCHING_JSONL_PATH ? WATCH_MODES.WATCHING : WATCH_MODES.ARCHIVED
            );
            this.clearDeleteArchivedConfirm();
            this.recordRemoteRecord = {
              ...result.nextRemote,
              source: nextSource
            };
            this.setRecordRemoteLink(this.recordRemoteRecord);
            this.applyRemoteRecord(result.nextRemote.record, nextSource);
            this.setRecordStatus(
              nextSource === WATCH_MODES.ARCHIVED ? `已移除 ${targetId} · 已载入另一条档案记录` : `已移除档案 ${targetId} · 已切换回在追记录`,
              "success"
            );
            this.showToast(
              result.alreadyDeleted ? `《${title}》的记录（${targetId}）在远端已不存在，已自动载入关联记录（${result.nextRemote.id}）。` : `已删除《${title}》的档案记录（${targetId}），并自动载入关联记录（${result.nextRemote.id}）。`,
              {
                tone: result.alreadyDeleted ? "warning" : "success",
                title: result.alreadyDeleted ? "远端记录已更新" : "删除成功"
              }
            );
          } else {
            this.resetRecordAfterRemoteRemoval(item);
            const syncedAtLabel = formatRecordTime(this.githubLastSyncedAt);
            if (result.alreadyDeleted) {
              this.setRecordStatus("远端档案已不存在 · 已清理本地状态", "warning");
              this.showToast(
                `《${title}》在 GitHub 已评分档案库中已不存在，已同步清理本地缓存。`,
                {
                  tone: "warning",
                  title: "已同步最新状态"
                }
              );
            } else {
              const commitShort = result.commit ? String(result.commit).slice(0, 7) : "";
              this.setRecordStatus(
                syncedAtLabel ? `已从档案库删除 · ${syncedAtLabel}` : "已从档案库删除",
                "success"
              );
              this.showToast(
                `《${title}》已从个人数据仓库删除，并在 data/backups/ 自动保留了备份快照。` + (commitShort ? `
提交：${commitShort}` : ""),
                {
                  tone: "success",
                  title: "删除成功"
                }
              );
            }
          }
        }
      } catch (error) {
        if (this.recordItem?.id === item.id) {
          const lastProgress = String(latestProgress?.message ?? "").trim();
          this.setRecordStatus(
            `GitHub 档案删除失败${lastProgress ? `（${lastProgress}）` : ""}`,
            "error"
          );
          this.showToast(
            `未能删除《${title}》的远端档案，原记录未受影响。
${toErrorMessage(
              error
            )}${lastProgress ? `
最后阶段：${lastProgress}` : ""}`,
            {
              tone: "error",
              title: "删除失败",
              duration: 12e3
            }
          );
        }
      } finally {
        this.recordDeleting = false;
        this.recordSaving = false;
        if (this.confirmDeleteButton) {
          this.confirmDeleteButton.classList.remove("is-loading");
        }
        if (this.confirmDeleteButtonTextNode) {
          this.confirmDeleteButtonTextNode.textContent = "确认删除";
        }
        this.syncRecordWatchState();
        this.syncRecordGithubState();
      }
    }
    renderDiagnostics(diagnostics) {
      this.diagnosticsList.replaceChildren();
      const entries = (diagnostics ?? []).filter(Boolean);
      this.diagnostics.hidden = entries.length === 0;
      for (const entry of entries) {
        this.diagnosticsList.append(element("li", { text: entry }));
      }
    }
    batchGithubWritable() {
      const settings = this.settingsStore.get();
      return Boolean(
        this.githubRecords && this.githubRecordConfig(settings) && String(settings.github?.token ?? "").trim()
      );
    }
    batchImportableCards() {
      return this.batchCards.filter((card) => card.selectedResult?.item?.id);
    }
    renderBatchProgress() {
      const progress = this.batchProgress;
      const visible = Boolean(
        (this.batchLoading || this.batchImporting) && (progress || this.batchImporting)
      );
      if (!this.batchProgressPanel) {
        return;
      }
      this.batchProgressPanel.hidden = !visible;
      if (!visible) {
        return;
      }
      let label = String(progress?.message ?? "").trim() || "正在同步到 GitHub";
      let value = "请稍候";
      let percent = Number.isFinite(Number(progress?.percent)) ? Math.max(0, Math.min(100, Number(progress.percent))) : null;
      if (!this.batchImporting && progress?.phase === "fetch") {
        const fetched = Number(progress.itemCount) || 0;
        const total = Number(progress.total) || 0;
        label = `正在读取追番列表 · 已读取 ${Number(progress.fetchedPages) || 0} 页`;
        value = total > 0 ? `${fetched}/${total}` : `${fetched} 部`;
        percent = null;
      } else if (!this.batchImporting && progress?.phase === "matching") {
        const processed = Number(progress.processed) || 0;
        const totalItems = Number(progress.totalItems) || 0;
        const matched = Number(progress.matched) || 0;
        label = `正在匹配本地索引 · 已命中 ${matched}`;
        value = totalItems > 0 ? `${processed}/${totalItems}` : "准备中";
        percent = totalItems > 0 ? Math.round(processed / totalItems * 100) : null;
      } else if (progress?.phase === "retry") {
        const attempt = Number(progress.nextAttempt) || 0;
        const maxAttempts = Number(progress.maxAttempts) || 0;
        value = attempt > 0 && maxAttempts > 0 ? `第 ${attempt}/${maxAttempts} 次尝试` : "等待自动重试";
      } else if (progress?.phase === "complete") {
        value = "已完成";
      }
      this.batchProgressPanel.setAttribute("aria-label", label);
      this.batchProgressLabel.textContent = label;
      this.batchProgressValue.textContent = percent === null ? value : `${value} · ${percent}%`;
      this.batchProgressBar.dataset.mode = percent === null ? "indeterminate" : "determinate";
      this.batchProgressFill.style.width = percent === null ? "" : `${Math.max(0, Math.min(100, percent))}%`;
      if (percent === null) {
        this.batchProgressPanel.removeAttribute("aria-valuemin");
        this.batchProgressPanel.removeAttribute("aria-valuemax");
        this.batchProgressPanel.removeAttribute("aria-valuenow");
      } else {
        this.batchProgressPanel.setAttribute("aria-valuemin", "0");
        this.batchProgressPanel.setAttribute("aria-valuemax", "100");
        this.batchProgressPanel.setAttribute("aria-valuenow", String(percent));
      }
    }
    toggleBatchCard(mediaId, checked) {
      if (checked) {
        this.batchSelectedIds.add(String(mediaId));
      } else {
        this.batchSelectedIds.delete(String(mediaId));
      }
      this.batchMessage = "";
      this.batchMessageTone = "";
      this.renderBatchCards();
    }
    toggleAllBatchCards() {
      const importableIds = this.batchImportableCards().map(
        (card) => String(card.mediaId)
      );
      const allSelected = importableIds.length > 0 && importableIds.every((id) => this.batchSelectedIds.has(id));
      this.batchSelectedIds = allSelected ? /* @__PURE__ */ new Set() : new Set(importableIds);
      this.batchMessage = "";
      this.batchMessageTone = "";
      this.renderBatchCards();
    }
    renderBatchCards() {
      if (this.currentResult?.context?.pageKind !== "bilibili-follow") {
        this.batchSection.hidden = true;
        return;
      }
      const cards = this.batchCards;
      const importable = this.batchImportableCards();
      const importableIds = new Set(importable.map((card) => String(card.mediaId)));
      for (const mediaId of [...this.batchSelectedIds]) {
        if (!importableIds.has(mediaId)) {
          this.batchSelectedIds.delete(mediaId);
        }
      }
      this.batchSection.hidden = false;
      this.batchList.replaceChildren();
      this.renderBatchProgress();
      const matched = importable.length;
      const totalSuffix = this.batchTotal > cards.length ? ` · 接口共 ${this.batchTotal} 部` : "";
      this.batchTitle.textContent = this.batchLoading ? cards.length > 0 ? `正在读取追番列表 (${cards.length}${this.batchTotal > cards.length ? `/${this.batchTotal}` : ""})` : "正在读取追番列表" : `追番列表 (${matched}/${cards.length})${totalSuffix}`;
      this.batchSelectionSummary.textContent = `已选 ${this.batchSelectedIds.size} 项 · 可导入 ${matched}`;
      if (this.batchLoading && cards.length === 0) {
        this.batchList.append(
          element(
            "div",
            {
              className: "scout-batch-skeleton",
              attrs: { "aria-hidden": "true" }
            },
            Array.from(
              { length: 4 },
              () => element("div", { className: "scout-batch-skeleton-row" }, [
                element("span", { className: "scout-batch-skeleton-check" }),
                element("span", { className: "scout-batch-skeleton-copy" }, [
                  element("span", { className: "scout-batch-skeleton-title" }),
                  element("span", { className: "scout-batch-skeleton-meta" })
                ]),
                element("span", { className: "scout-batch-skeleton-tail" })
              ])
            )
          )
        );
        this.batchList.append(
          element("p", {
            className: "scout-batch-message",
            text: "正在分批读取并匹配，列表会随进度更新。"
          })
        );
      } else if (!cards.length) {
        this.batchList.append(
          element("p", {
            className: "scout-batch-message",
            text: "没有读取到可导入的追番。"
          })
        );
      } else {
        for (const card of cards.slice(0, this.batchVisibleLimit)) {
          const mediaId = String(card.mediaId);
          const selectable = Boolean(card.selectedResult?.item?.id);
          const selected = selectable && this.batchSelectedIds.has(mediaId);
          const displayTitle = card.item ? itemDisplayTitle2(card.item) : card.title;
          const meta = card.item ? [
            card.item.year,
            seasonLabelFromItem(card.item),
            card.item.names?.find(
              (name) => name !== itemDisplayTitle2(card.item)
            )
          ].filter(Boolean).join(" · ") : `Bilibili md${card.mediaId} · 索引未命中`;
          const checkbox = element("input", {
            className: "scout-batch-checkbox",
            type: "checkbox",
            checked: selected,
            disabled: !selectable || this.batchLoading || this.batchImporting,
            attrs: {
              "aria-label": selectable ? `选择 ${displayTitle}` : `${displayTitle} 未命中本地索引`
            },
            on: {
              change: (event) => this.toggleBatchCard(mediaId, event.currentTarget.checked)
            }
          });
          this.batchList.append(
            element(
              "label",
              {
                className: `scout-batch-row${selected ? " is-selected" : ""}${selectable ? "" : " is-unmatched"}`,
                dataset: {
                  itemId: card.item?.id ?? card.mediaId,
                  mediaId
                }
              },
              [
                checkbox,
                element("div", { className: "scout-list-copy" }, [
                  element("div", {
                    className: "scout-list-title",
                    text: displayTitle
                  }),
                  element("div", {
                    className: "scout-list-meta",
                    text: meta
                  })
                ]),
                element("span", {
                  className: "scout-score",
                  text: selectable ? "可导入" : "未命中"
                })
              ]
            )
          );
        }
        if (this.batchLoading) {
          this.batchList.append(
            element("p", {
              className: "scout-batch-message",
              text: "已显示部分结果，其余追番仍在分批匹配。"
            })
          );
        }
        if (cards.length > this.batchVisibleLimit) {
          const remaining = cards.length - this.batchVisibleLimit;
          this.batchList.append(
            element(
              "button",
              {
                className: "scout-batch-load-more",
                attrs: { type: "button" },
                on: {
                  click: () => {
                    this.batchVisibleLimit += 50;
                    this.renderBatchCards();
                  }
                }
              },
              [`再显示 ${Math.min(50, remaining)} 项`]
            )
          );
        }
      }
      this.batchStatus.textContent = this.batchMessage;
      this.batchStatus.hidden = !this.batchMessage;
      if (this.batchMessageTone) {
        this.batchStatus.dataset.tone = this.batchMessageTone;
      } else {
        delete this.batchStatus.dataset.tone;
      }
      const writable = this.batchGithubWritable();
      this.batchActionNote.textContent = writable ? "新记录默认未评分、无评价；已存在的番剧会自动跳过，并一次写入当前选择。" : "批量同步需要先在设置中连接 GitHub 仓库和 Token。";
      this.batchActionNote.dataset.tone = writable ? "" : "warn";
      const allSelected = importable.length > 0 && importable.every(
        (card) => this.batchSelectedIds.has(String(card.mediaId))
      );
      this.batchSelectAllButton.disabled = this.batchLoading || this.batchImporting || importable.length === 0;
      this.batchSelectAllButton.lastChild.textContent = allSelected ? "取消全选" : "全选可导入";
      this.batchImportButton.disabled = this.batchLoading || this.batchImporting || !writable || this.batchSelectedIds.size === 0;
      this.batchImportButtonTextNode.textContent = this.batchImporting ? "正在同步" : "导入并同步";
      this.batchImportButton.classList.toggle(
        "is-loading",
        this.batchImporting
      );
    }
    async syncSelectedBatchCards() {
      if (this.batchImporting || !this.githubRecords) {
        return;
      }
      if (!this.batchGithubWritable()) {
        this.showToast("请先在设置中连接 GitHub 仓库并填写 Token。", {
          tone: "warning",
          title: "尚未配置同步仓库"
        });
        return;
      }
      const selectedCards = this.batchImportableCards().filter(
        (card) => this.batchSelectedIds.has(String(card.mediaId))
      );
      if (!selectedCards.length) {
        this.showToast("请先勾选至少一部可以导入的追番。", {
          tone: "warning",
          title: "尚未选择番剧"
        });
        return;
      }
      this.batchImporting = true;
      this.batchMessageTone = "progress";
      this.batchMessage = `正在获取封面并写入 ${selectedCards.length} 项`;
      this.batchProgress = {
        phase: "cover",
        message: `正在补齐 ${selectedCards.length} 部番剧的封面`,
        percent: 4
      };
      this.renderBatchCards();
      this.showToast(
        `正在处理 ${selectedCards.length} 部追番，请勿关闭面板。完成后会显示写入结果。`,
        {
          tone: "progress",
          title: "正在批量同步",
          duration: 0
        }
      );
      try {
        await this.resolveBatchCovers(
          selectedCards.map((card) => card.selectedResult.item)
        );
        const result = await this.githubRecords.saveRecordsBatch({
          entries: selectedCards.map((card) => ({
            item: card.selectedResult.item,
            selectedResult: card.selectedResult
          })),
          onProgress: (progress) => {
            this.batchProgress = progress;
            this.batchMessage = String(progress?.message ?? "").trim();
            this.batchMessageTone = progress?.phase === "retry" ? "warning" : "progress";
            clearTimeout(this.batchProgressRenderTimer);
            this.batchProgressRenderTimer = setTimeout(() => {
              this.batchProgressRenderTimer = null;
              if (this.batchImporting) {
                this.renderBatchCards();
              }
            }, 80);
          }
        });
        const syncedAt = (/* @__PURE__ */ new Date()).toISOString();
        const settings = this.settingsStore.get();
        const updatedSettings = this.settingsStore.update({
          github: {
            ...settings.github,
            lastSyncedAt: syncedAt
          }
        });
        this.githubLastSyncedAt = updatedSettings.github.lastSyncedAt;
        this.batchSelectedIds.clear();
        const importedCount = result.imported.length;
        const skippedCount = result.skippedCount;
        this.batchMessage = importedCount > 0 ? `已导入 ${importedCount} 条，跳过 ${skippedCount} 条` : `选中的 ${skippedCount} 条均已存在，没有重复写入`;
        this.batchMessageTone = importedCount > 0 ? "success" : "warning";
        this.showToast(
          importedCount > 0 ? `已写入个人数据仓库。
新增 ${importedCount} 条，跳过已有记录 ${skippedCount} 条。` : `这 ${skippedCount} 部追番都已在个人数据仓库中，本次没有重复写入。`,
          {
            tone: this.batchMessageTone,
            title: importedCount > 0 ? "批量同步成功" : "没有需要新增的记录"
          }
        );
        this.updateGithubSetupChecklist();
      } catch (error) {
        const detail = toErrorMessage(error);
        const lastProgress = String(this.batchProgress?.message ?? "").trim();
        this.batchMessageTone = "error";
        this.batchMessage = `批量同步失败${lastProgress ? ` · ${lastProgress}` : ""} · 请检查仓库权限、Token 与网络后重试`;
        this.showToast(
          `本次没有在远端写入新增记录。请检查仓库权限、Token 与网络后重试。
${detail}${lastProgress ? `
最后阶段：${lastProgress}` : ""}`,
          {
            tone: "error",
            title: "批量同步失败",
            duration: 12e3
          }
        );
      } finally {
        this.batchImporting = false;
        this.batchProgress = null;
        this.renderBatchCards();
      }
    }
    async resolveItemCover(item) {
      if (!item || item.coverUrl || !this.coverResolver) {
        return item?.coverUrl ?? null;
      }
      try {
        const url = await this.coverResolver(item);
        if (url) {
          item.coverUrl = normalizeCoverUrl(url);
        }
      } catch {
      }
      return item.coverUrl ?? null;
    }
    async resolveBatchCovers(items) {
      const pending = [...new Set(items ?? [])].filter(
        (item) => item && !item.coverUrl
      );
      let cursor = 0;
      const worker = async () => {
        while (cursor < pending.length) {
          const item = pending[cursor];
          cursor += 1;
          await this.resolveItemCover(item);
        }
      };
      await Promise.all(
        Array.from(
          { length: Math.min(4, pending.length) },
          () => worker()
        )
      );
    }
    scheduleBatchCards() {
      clearTimeout(this.batchRenderTimer);
      this.batchRenderTimer = null;
      clearTimeout(this.batchProgressRenderTimer);
      this.batchProgressRenderTimer = null;
      const requestId = ++this.batchScanRequestId;
      this.batchCards = [];
      this.batchSelectedIds.clear();
      this.batchVisibleLimit = 50;
      this.batchLoading = false;
      this.batchImporting = false;
      this.batchMessage = "";
      this.batchMessageTone = "";
      this.batchDiagnostics = [];
      this.batchTotal = 0;
      this.batchProgress = null;
      this.batchSection.hidden = true;
      this.batchList.replaceChildren();
      if (this.currentResult?.context?.pageKind !== "bilibili-follow") {
        return;
      }
      const result = this.currentResult;
      this.batchLoading = true;
      this.batchProgress = {
        phase: "fetch",
        fetchedPages: 0,
        itemCount: 0,
        total: 0
      };
      this.renderBatchCards();
      const scan = async () => {
        this.batchRenderTimer = null;
        if (requestId !== this.batchScanRequestId || this.currentResult !== result) {
          return;
        }
        try {
          const scanned = await this.onScanCards?.({
            onProgress: (progress) => {
              if (requestId !== this.batchScanRequestId || this.currentResult !== result) {
                return;
              }
              this.batchProgress = progress;
              if (Array.isArray(progress?.cards)) {
                this.batchCards = progress.cards;
              }
              if (Number(progress?.total) > this.batchTotal) {
                this.batchTotal = Number(progress.total);
              }
              clearTimeout(this.batchProgressRenderTimer);
              this.batchProgressRenderTimer = setTimeout(() => {
                if (requestId !== this.batchScanRequestId || this.currentResult !== result) {
                  return;
                }
                this.renderBatchCards();
              }, 80);
            }
          });
          if (requestId !== this.batchScanRequestId || this.currentResult !== result) {
            return;
          }
          const payload = Array.isArray(scanned) ? { cards: scanned, diagnostics: [], total: scanned.length } : scanned ?? {};
          this.batchCards = Array.isArray(payload.cards) ? payload.cards : [];
          this.batchTotal = Number(payload.total) || this.batchCards.length;
          this.batchDiagnostics = (payload.diagnostics ?? []).filter(Boolean);
          this.batchMessage = this.batchDiagnostics.join("；");
          this.batchMessageTone = this.batchDiagnostics.length > 0 ? "warning" : "";
          this.batchProgress = null;
        } catch (error) {
          if (requestId !== this.batchScanRequestId) {
            return;
          }
          this.batchCards = [];
          this.batchMessageTone = "error";
          this.batchMessage = `追番列表读取失败：${toErrorMessage(error)}`;
        } finally {
          if (requestId === this.batchScanRequestId && this.currentResult === result) {
            this.batchProgress = null;
            this.batchLoading = false;
            clearTimeout(this.batchProgressRenderTimer);
            this.batchProgressRenderTimer = null;
            this.renderBatchCards();
          }
        }
      };
      this.batchRenderTimer = window.setTimeout(scan, 0);
    }
    runManualSearch() {
      clearTimeout(this.searchTimer);
      const query = this.searchInput.value.trim();
      if (!query) {
        this.manualSearchRows = [];
        this.manualSearchResults.textContent = "";
        this.showToast("请输入番剧名或别名");
        this.searchInput.focus();
        return;
      }
      this.manualSearchSection.hidden = false;
      const results = this.recognizer.search(query, { limit: 10 });
      this.renderManualSearchRows(results);
    }
    showManualSearch() {
      this.candidateCollapsed = false;
      this.resultListSection.hidden = false;
      if (this.titleCandidateList.childElementCount > 0) {
        this.titleCandidateSection.hidden = false;
      }
      if (this.batchList.childElementCount > 0) {
        this.batchSection.hidden = false;
      }
      this.manualSearchSection.hidden = false;
      this.searchInput.focus();
    }
    restoreCachedRecognition(options = {}) {
      const candidate = options?.candidate ?? this.findEligibleCachedDraft({
        requirePendingContent: Boolean(options?.requirePendingContent)
      });
      const draft = candidate?.draft ?? null;
      const item = draft?.selectedResult?.item ?? draft?.item;
      if (!draft || !item?.id) {
        return false;
      }
      this.recognitionDraftPageUrl = candidate.pageUrl;
      this.recognitionDraftCrossPage = candidate.crossPage;
      const cachedResult = draft.recognitionResult ?? {};
      const selectedResult = draft.selectedResult ?? {
        item,
        confidence: 0,
        matchedBy: ["local-cache"]
      };
      this.setResult(
        {
          ...cachedResult,
          status: cachedResult.status ?? "matched",
          best: selectedResult,
          results: Array.isArray(cachedResult.results) && cachedResult.results.length ? cachedResult.results : [{ ...selectedResult, confidence: selectedResult.confidence ?? 0 }],
          titleCandidates: cachedResult.titleCandidates ?? [],
          context: cachedResult.context ?? {},
          aiResult: cachedResult.aiResult ?? null,
          bilibiliMetadata: cachedResult.bilibiliMetadata ?? selectedResult.bilibiliMetadata ?? null,
          diagnostics: cachedResult.diagnostics ?? []
        },
        {
          cachedDraft: draft,
          preserveDraftPageUrl: true,
          autoRestored: true
        }
      );
      this.candidateCollapsed = true;
      this.resultListSection.hidden = true;
      this.titleCandidateSection.hidden = true;
      this.manualSearchSection.hidden = true;
      this.batchSection.hidden = true;
      this.recordSection.hidden = false;
      if (this.rescanButtonTextNode) {
        this.rescanButtonTextNode.textContent = "重新识别";
      }
      return true;
    }
    requestAi() {
      if (!this.settingsStore.get().ai.enabled) {
        this.openSettings();
        this.showToast("请先启用并配置 DeepSeek");
        this.aiEnabled.focus();
        return;
      }
      this.onRecognize({
        source: "manual",
        ai: "force",
        ignoreRecognitionCache: true
      });
    }
    setRecordStatus(message, tone = "") {
      if (!this.recordStatus) {
        return;
      }
      this.recordStatus.textContent = message;
      if (tone) {
        this.recordStatus.dataset.tone = tone;
      } else {
        delete this.recordStatus.dataset.tone;
      }
    }
    showToast(message, options = {}) {
      const allowedTones = /* @__PURE__ */ new Set([
        "info",
        "success",
        "warning",
        "error",
        "progress"
      ]);
      const tone = allowedTones.has(options.tone) ? options.tone : "info";
      const title = String(options.title ?? "").trim();
      this.shadow.querySelector(".scout-toast")?.remove();
      const closeButton = element(
        "button",
        {
          className: "scout-toast-close",
          attrs: {
            type: "button",
            title: "关闭提示",
            "aria-label": "关闭提示"
          },
          on: {
            click: (event) => event.currentTarget.closest(".scout-toast")?.remove()
          }
        },
        [icon(X)]
      );
      const iconNode = icon(feedbackIcon(tone));
      if (tone === "progress") {
        iconNode.classList.add("scout-spin");
      }
      const toast = element("div", {
        className: "scout-toast",
        dataset: { tone },
        attrs: {
          role: tone === "error" ? "alert" : "status",
          "aria-live": tone === "error" ? "assertive" : "polite",
          "aria-atomic": "true"
        }
      }, [
        element("span", { className: "scout-toast-icon" }, [iconNode]),
        element("div", { className: "scout-toast-copy" }, [
          title ? element("strong", {
            className: "scout-toast-title",
            text: title
          }) : null,
          element("p", {
            className: "scout-toast-message",
            text: message
          })
        ]),
        closeButton
      ]);
      const defaults = {
        error: 1e4,
        success: 6500,
        warning: 7e3,
        progress: 0,
        info: 3600
      };
      const duration = Number.isFinite(options.duration) ? Math.max(0, options.duration) : defaults[tone];
      toast.dataset.autoDismiss = duration > 0 ? "true" : "false";
      toast.style.setProperty("--scout-toast-duration", `${duration || 1}ms`);
      const container = this.settingsWindow.hidden ? this.panel : this.settingsWindow;
      container.append(toast);
      if (duration > 0) {
        setTimeout(() => toast.remove(), duration);
      }
      return toast;
    }
    open(options = {}) {
      this.updatePagePresentation();
      this.closeSettings();
      if (options.recognize !== true && (!this.currentResult || this.autoRestoredDraft && !this.recordDirty && !this.busy)) {
        this.prepareInitialPanelView();
      }
      this.panel.hidden = false;
      this.launcher.hidden = true;
      this.launcher.setAttribute("aria-expanded", "true");
      requestAnimationFrame(() => this.positionPanelForOpen());
      if (typeof this.onOpen === "function") {
        Promise.resolve(this.onOpen()).catch(() => {
        });
      }
      if (options.recognize === true && !this.busy && typeof this.onRecognize === "function") {
        Promise.resolve(this.onRecognize({ source: "panel-open" })).catch(
          () => {
          }
        );
      }
    }
    close() {
      if (this.recordDirty && this.recordItem?.id) {
        clearTimeout(this.draftSaveTimer);
        this.draftSaveTimer = null;
        this.persistRecognitionDraft({ silent: true });
      }
      this.panel.hidden = true;
      this.launcher.hidden = false;
      this.launcher.setAttribute("aria-expanded", "false");
    }
    focusSettingsTarget(target) {
      if (target === "apiKey" && this.apiKey) {
        this.apiKey.scrollIntoView?.({ block: "center", behavior: "instant" });
        if (!this.apiKey.disabled) {
          this.apiKey.focus({ preventScroll: true });
        }
        return;
      }
      if (target === "aiReview" && this.aiReviewSection) {
        this.aiReviewSection.scrollIntoView?.({ block: "start", behavior: "instant" });
        this.aiReviewEnabled?.focus({ preventScroll: true });
        return;
      }
      if (target === "aiReviewPageContext" && this.aiReviewMaxPageContextChars) {
        this.aiReviewMaxPageContextChars.scrollIntoView?.({
          block: "center",
          behavior: "instant"
        });
        if (!this.aiReviewMaxPageContextChars.disabled) {
          this.aiReviewMaxPageContextChars.focus({ preventScroll: true });
          this.aiReviewMaxPageContextChars.select?.();
        } else {
          this.aiReviewIncludePageComments?.focus({ preventScroll: true });
        }
        return;
      }
      this.indexEnabled?.focus({ preventScroll: true });
    }
    openSettings(options = {}) {
      const focusTarget = options?.focus ?? null;
      this.updatePagePresentation();
      this.close();
      this.settingsBackdrop.hidden = false;
      this.settingsWindow.hidden = false;
      this.launcher.setAttribute("aria-expanded", "true");
      if (this.settingsView) {
        this.focusSettingsTarget(focusTarget);
        return;
      }
      this.settingsWindowStatus.textContent = "正在打开设置";
      requestAnimationFrame(() => {
        this.settingsView = this.buildSettingsView();
        this.settingsBody.append(this.settingsView);
        this.settingsWindowStatus.textContent = this.indexState.message;
        this.focusSettingsTarget(focusTarget);
      });
    }
    closeSettings() {
      this.settingsBackdrop.hidden = true;
      this.settingsWindow.hidden = true;
      this.launcher.setAttribute("aria-expanded", "false");
    }
    toggle() {
      if (this.panel.hidden) {
        this.open();
      } else {
        this.close();
      }
    }
    startLauncherDrag(event) {
      if (event.button !== 0) {
        return;
      }
      const rect = this.launcher.getBoundingClientRect();
      this.launcherDragState = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        top: rect.top,
        height: rect.height,
        moved: false
      };
      this.suppressLauncherClick = false;
      this.launcher.setPointerCapture?.(event.pointerId);
    }
    moveLauncher(event) {
      const drag = this.launcherDragState;
      if (!drag || event.pointerId !== drag.pointerId) {
        return;
      }
      const deltaX = event.clientX - drag.startX;
      const deltaY = event.clientY - drag.startY;
      if (!drag.moved && Math.hypot(deltaX, deltaY) < 4) {
        return;
      }
      drag.moved = true;
      this.suppressLauncherClick = true;
      this.launcher.classList.add("is-dragging");
      const side = event.clientX < window.innerWidth / 2 ? "left" : "right";
      this.dockedSide = side;
      this.applyLauncherDock(side, drag.top + deltaY, drag.height);
      event.preventDefault();
    }
    finishLauncherDrag(event) {
      const drag = this.launcherDragState;
      if (!drag || event.pointerId !== drag.pointerId) {
        return;
      }
      this.launcherDragState = null;
      this.launcher.classList.remove("is-dragging");
      if (this.launcher.hasPointerCapture?.(event.pointerId)) {
        this.launcher.releasePointerCapture(event.pointerId);
      }
      if (drag.moved && this.dockedSide) {
        this.suppressLauncherClick = true;
        this.applyLauncherDock(
          this.dockedSide,
          this.launcher.getBoundingClientRect().top,
          this.launcher.getBoundingClientRect().height
        );
      }
    }
    applyPanelSize(width, height) {
      if (window.matchMedia("(max-width: 520px)").matches) {
        this.panel.style.removeProperty("width");
        this.panel.style.removeProperty("height");
        return;
      }
      const maximumWidth = Math.max(340, window.innerWidth - 24);
      const maximumHeight = Math.max(420, window.innerHeight - 96);
      this.panelWidth = Math.round(
        clampNumber2(width, Math.min(340, maximumWidth), Math.min(1100, maximumWidth))
      );
      this.panelHeight = Math.round(
        clampNumber2(height, Math.min(420, maximumHeight), Math.min(900, maximumHeight))
      );
      this.panel.style.width = `${this.panelWidth}px`;
      this.panel.style.height = `${this.panelHeight}px`;
    }
    startPanelResize(event) {
      if (event.button !== 0 || window.matchMedia("(max-width: 520px)").matches) {
        return;
      }
      const rect = this.panel.getBoundingClientRect();
      this.resizeState = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startWidth: rect.width,
        startHeight: rect.height
      };
      this.panel.classList.add("is-resizing");
      event.currentTarget.setPointerCapture?.(event.pointerId);
      event.preventDefault();
      event.stopPropagation();
    }
    movePanelResize(event) {
      if (!this.resizeState || event.pointerId !== this.resizeState.pointerId) {
        return;
      }
      this.applyPanelSize(
        this.resizeState.startWidth + event.clientX - this.resizeState.startX,
        this.resizeState.startHeight + event.clientY - this.resizeState.startY
      );
      event.preventDefault();
      event.stopPropagation();
    }
    finishPanelResize(event) {
      if (!this.resizeState || event.pointerId !== this.resizeState.pointerId) {
        return;
      }
      const handle = event.currentTarget;
      this.resizeState = null;
      this.panel.classList.remove("is-resizing");
      if (handle.hasPointerCapture?.(event.pointerId)) {
        handle.releasePointerCapture(event.pointerId);
      }
      const settings = this.settingsStore.get();
      this.settingsStore.update({
        ui: {
          ...settings.ui,
          panelWidth: this.panelWidth,
          panelHeight: this.panelHeight
        }
      });
      this.clampPanelToViewport();
    }
    startPanelDrag(event) {
      if (event.button !== 0 || event.target?.closest?.("button") || window.matchMedia("(max-width: 520px)").matches) {
        return;
      }
      const rect = this.panel.getBoundingClientRect();
      this.dragState = {
        pointerId: event.pointerId,
        startX: event.clientX,
        startY: event.clientY,
        startLeft: rect.left,
        startTop: rect.top,
        width: rect.width,
        height: rect.height
      };
      this.panel.classList.add("is-dragging");
      this.panelHeader.setPointerCapture?.(event.pointerId);
      event.preventDefault();
    }
    movePanel(event) {
      if (!this.dragState || event.pointerId !== this.dragState.pointerId) {
        return;
      }
      const left = clampNumber2(
        this.dragState.startLeft + event.clientX - this.dragState.startX,
        8,
        Math.max(8, window.innerWidth - this.dragState.width - 8)
      );
      const top = clampNumber2(
        this.dragState.startTop + event.clientY - this.dragState.startY,
        8,
        Math.max(8, window.innerHeight - this.dragState.height - 8)
      );
      this.setPanelPosition(left, top);
      event.preventDefault();
    }
    finishPanelDrag(event) {
      if (!this.dragState || event.pointerId !== this.dragState.pointerId) {
        return;
      }
      this.panelHasCustomPosition = true;
      this.dragState = null;
      this.panel.classList.remove("is-dragging");
      if (this.panelHeader.hasPointerCapture?.(event.pointerId)) {
        this.panelHeader.releasePointerCapture(event.pointerId);
      }
    }
    setPanelPosition(left, top) {
      this.panel.style.left = `${Math.round(left)}px`;
      this.panel.style.top = `${Math.round(top)}px`;
      this.panel.style.right = "auto";
      this.panel.style.bottom = "auto";
    }
    clearPanelPosition() {
      this.panel.style.removeProperty("left");
      this.panel.style.removeProperty("top");
      this.panel.style.removeProperty("right");
      this.panel.style.removeProperty("bottom");
    }
    positionPanelForOpen() {
      if (this.panel.hidden) {
        return;
      }
      if (window.matchMedia("(max-width: 520px)").matches) {
        this.clearPanelPosition();
        return;
      }
      if (this.panelHasCustomPosition) {
        this.clampPanelToViewport();
        return;
      }
      if (this.dockedSide) {
        this.positionPanelNextToDock();
      }
    }
    clampPanelToViewport() {
      const rect = this.panel.getBoundingClientRect();
      const left = clampNumber2(
        rect.left,
        8,
        Math.max(8, window.innerWidth - rect.width - 8)
      );
      const top = clampNumber2(
        rect.top,
        8,
        Math.max(8, window.innerHeight - rect.height - 8)
      );
      this.setPanelPosition(left, top);
    }
    hideToSide() {
      const rect = this.panel.getBoundingClientRect();
      const side = rect.left + rect.width / 2 < window.innerWidth / 2 ? "left" : "right";
      const top = rect.top;
      this.dockedSide = side;
      this.panelHasCustomPosition = false;
      this.close();
      this.applyLauncherDock(side, top);
    }
    applyLauncherDock(side, top, height = 64, pinBottom = false) {
      this.launcherDockPinnedBottom = pinBottom;
      this.launcher.classList.remove("is-docked-left", "is-docked-right");
      this.launcher.classList.add("is-side-docked", `is-docked-${side}`);
      this.launcher.dataset.docked = side;
      if (pinBottom) {
        this.launcher.style.top = "auto";
        this.launcher.style.bottom = "0px";
      } else {
        this.launcher.style.top = `${Math.round(
          clampNumber2(top, 8, Math.max(8, window.innerHeight - height - 8))
        )}px`;
        this.launcher.style.bottom = "auto";
      }
      if (side === "left") {
        this.launcher.style.left = "0";
        this.launcher.style.right = "auto";
      } else {
        this.launcher.style.left = "auto";
        this.launcher.style.right = "0";
      }
    }
    positionPanelNextToDock() {
      const launcherRect = this.launcher.getBoundingClientRect();
      const panelRect = this.panel.getBoundingClientRect();
      const left = this.dockedSide === "left" ? launcherRect.width + 8 : window.innerWidth - launcherRect.width - panelRect.width - 8;
      const top = clampNumber2(
        launcherRect.top - 8,
        8,
        Math.max(8, window.innerHeight - panelRect.height - 8)
      );
      this.setPanelPosition(
        clampNumber2(
          left,
          8,
          Math.max(8, window.innerWidth - panelRect.width - 8)
        ),
        top
      );
    }
    handleViewportResize() {
      if (window.matchMedia("(max-width: 520px)").matches) {
        this.clearPanelPosition();
        this.applyPanelSize(this.panelWidth, this.panelHeight);
        return;
      }
      this.applyPanelSize(this.panelWidth, this.panelHeight);
      if (!this.panel.hidden) {
        if (this.panelHasCustomPosition) {
          this.clampPanelToViewport();
        } else if (this.dockedSide) {
          this.positionPanelNextToDock();
        }
      }
      if (this.dockedSide && !this.launcher.hidden) {
        this.applyLauncherDock(
          this.dockedSide,
          this.launcher.getBoundingClientRect().top,
          64,
          this.launcherDockPinnedBottom
        );
      }
    }
  };

  // src/main.js
  var supportedPage = ["http:", "https:"].includes(location.protocol);
  var siteMode = siteModeForUrl(location.href);
  if (supportedPage && window.top === window.self && !document.getElementById("bangumi-scout-host")) {
    bootstrap({ siteMode }).catch((error) => {
      console.error("[Bangumi Scout] bootstrap failed", error);
    });
  }
  async function bootstrap({ siteMode: siteMode2 }) {
    const settingsStore = createSettingsStore();
    const personalRecordStore = createPersonalRecordStore();
    const recognitionCache = createRecognitionCacheStore();
    const coverResolver = createCoverResolver();
    const episodeCountResolver = createEpisodeCountResolver();
    const mangaSourceResolver = createMangaSourceResolver();
    const reviewLexiconResolver = createReviewLexiconResolver();
    const reviewAiService = createReviewAiService();
    const githubRecords = createGithubRecordsService({ settingsStore });
    const initialSettings = settingsStore.get();
    const indexService = new AnimeIndexService({
      settingsStore,
      searchOptions: {
        threshold: initialSettings.matching.fuzzyThreshold
      }
    });
    const recognizer = new AnimeRecognizer({ settingsStore, indexService });
    let recognitionPromise = null;
    let indexInitializationPromise = null;
    const ensureIndexInitialized = () => {
      if (!indexInitializationPromise) {
        indexInitializationPromise = indexService.initialize().catch((error) => {
          indexInitializationPromise = null;
          throw error;
        });
      }
      return indexInitializationPromise;
    };
    const panel = new ScoutPanel({
      settingsStore,
      indexService,
      recognizer,
      personalRecordStore,
      recognitionCache,
      coverResolver,
      episodeCountResolver,
      mangaSourceResolver,
      reviewLexiconResolver,
      reviewAiService,
      githubRecords,
      siteMode: siteMode2,
      onOpen: () => {
        ensureIndexInitialized().catch((error) => {
          panel.showToast(`番剧索引加载失败：${toErrorMessage(error)}`, {
            tone: "error"
          });
        });
      },
      onRecognize: async (options = {}) => {
        if (!panel.panel.hidden) {
          panel.open({ recognize: false });
        }
        return runRecognition(options);
      },
      onSettingsSaved: async (settings) => {
        indexService.onSettingsChanged();
        if (settings.ai.enabled) {
          panel.showToast("设置已保存，可重新识别或使用 AI 辅助");
        }
      },
      onUpdateIndex: async () => {
        const updated = await indexService.forceUpdate();
        panel.showToast(
          updated ? "番剧索引已更新，点击重新识别后生效" : "番剧索引已是最新版本"
        );
      },
      onClearIndex: async () => {
        await indexService.clearCache();
      },
      onScanCards: (options = {}) => recognizer.scanBilibiliCards(2e3, options)
    });
    panel.mount();
    indexService.subscribe((state) => {
      panel.setIndexState(state);
    });
    async function runRecognition(options = {}) {
      if (recognitionPromise) {
        if (options.ai !== "force") {
          return recognitionPromise;
        }
        await recognitionPromise.catch(() => {
        });
      }
      if (options.ignoreRecognitionCache) {
        recognitionCache.clear(location.href);
      }
      await ensureIndexInitialized();
      panel.setBusy(true, options.ai === "force" ? "AI 正在推断" : "正在识别");
      recognitionPromise = recognizer.recognize({
        ai: options.ai,
        includeBilibiliApi: options.includeBilibiliApi
      }).then((result) => {
        panel.setResult(result, {
          ignoreCachedSelection: Boolean(options.ignoreRecognitionCache)
        });
        return result;
      }).catch((error) => {
        panel.showToast(`识别失败：${toErrorMessage(error)}`);
        throw error;
      }).finally(() => {
        panel.setBusy(false);
        recognitionPromise = null;
      });
      return recognitionPromise;
    }
    if (typeof GM_registerMenuCommand === "function") {
      GM_registerMenuCommand("打开 Bangumi Scout", () => {
        panel.open();
      });
      GM_registerMenuCommand("识别当前页面", () => {
        panel.open({ recognize: false });
        runRecognition({
          source: "menu",
          ignoreRecognitionCache: true
        }).catch(() => {
        });
      });
      GM_registerMenuCommand("Bangumi Scout 设置", () => panel.openSettings());
      GM_registerMenuCommand("检查番剧索引更新", () => {
        panel.openSettings();
        indexService.forceUpdate().catch((error) => {
          panel.showToast(`索引更新失败：${toErrorMessage(error)}`);
        });
      });
    }
    window.BangumiScout = {
      open: () => panel.open(),
      openSettings: () => panel.openSettings(),
      recognize: (options) => runRecognition(options),
      refreshIndex: () => indexService.forceUpdate(),
      getSettings: () => settingsStore.get(),
      getSiteMode: () => siteMode2
    };
    if (siteMode2 === SITE_MODES.FLOATING) {
      ensureIndexInitialized().catch((error) => {
        console.error("[Bangumi Scout] index initialization failed", error);
      });
    }
  }
})();
