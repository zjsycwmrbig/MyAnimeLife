const ANILIST_ENDPOINT = "https://graphql.anilist.co";
const BANGUMI_API_BASE = "https://api.bgm.tv/v0";
const MANGAUPDATES_API_BASE = "https://api.mangaupdates.com/v1";

const ANILIST_MEDIA_QUERY = `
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

const VALID_STATUSES = new Set(["FINISHED", "RELEASING", "HIATUS", "CANCELLED"]);
const VALID_ANILIST_MANGA_FORMATS = new Set(["MANGA", "ONE_SHOT"]);
const BANGUMI_BOOK_RELATIONS = new Set(["原作", "书籍"]);
const MANGA_SOURCE_TAGS = new Set(["漫画改", "漫改"]);
const NON_MANGA_SOURCE_TAGS = new Set([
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
  "舞台剧改",
]);
const MANGAUPDATES_EXCLUDED_TYPES = new Set([
  "novel",
  "light novel",
  "doujinshi",
  "drama cd",
  "artbook",
]);
const NON_MANGA_TITLE_PATTERN =
  /piano\s*score|band\s*score|music\s*collection|soundtrack|guide\s*book|fan\s*book|art\s*book|anthology|ピアノ|バンド[・\s]*スコア|ミュージック[・\s]*コレクション|サウンドトラック|楽譜|乐谱|公式ガイド|ガイドブック|ファンブック|画集|イラスト集|原画集|設定資料|设定资料|ノベライズ|小説版|小说版|^小説[\s　]|^小说[\s　]|アンソロジー|公式コミックアンソロジー/iu;
const SPINOFF_TITLE_PATTERN =
  /spin-?off|film\s*comic|anime\s*comic|外伝|外传|スピンオフ|前日譚|前日谈|短編集|短篇集|総集編|总集编|フィルムコミック|アニメコミック|公式アンソロ/iu;
const PLACEHOLDER_TEXT_PATTERN = /^(?:n\/?a|none|unknown|tba|tbd|nil|null|[-—–?？.]+)$/iu;

const STATUS_LABELS = {
  FINISHED: "已完结",
  RELEASING: "连载中",
  HIATUS: "休刊中",
  CANCELLED: "已腰斩",
};

const SOURCE_LABELS = {
  bangumi: "Bangumi",
  anilist: "AniList",
  mangaupdates: "MangaUpdates",
};

const MAX_BANGUMI_CANDIDATES = 4;

export function parsePositiveInt(value) {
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

export function parsePositiveNumber(value) {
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
  return Number.isFinite(parsed) && parsed > 0
    ? Math.round(parsed * 100) / 100
    : null;
}

export function formatChapterNumber(value) {
  const number = parsePositiveNumber(value);
  if (number === null) {
    return "";
  }
  return Number.isInteger(number) ? String(number) : String(number);
}

export function safeHttpUrl(value) {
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

export function normalizeMangaTitle(value) {
  return String(value ?? "")
    .normalize("NFKC")
    .toLocaleLowerCase()
    .replace(
      /[\s\-–—_·•・:：!！?？,，.。'’"“”‘`()（）[\]【】{}<>《》「」『』~～/\\|+]+/gu,
      "",
    )
    .trim();
}

function cleanText(value) {
  const text = String(value ?? "")
    .replace(/\s+/gu, " ")
    .trim();
  return text || null;
}

function decodeBasicEntities(value) {
  return String(value ?? "")
    .replace(/&amp;/gu, "&")
    .replace(/&lt;/gu, "<")
    .replace(/&gt;/gu, ">")
    .replace(/&quot;/gu, '"')
    .replace(/&#0*39;/gu, "'");
}

function sanitizeAdaptationText(value, maxLength = 200) {
  const decoded = decodeBasicEntities(value)
    .replace(/\r?\n+/gu, "；")
    .replace(/\s+/gu, " ")
    .replace(/^；+|；+$/gu, "")
    .trim();
  if (!decoded || PLACEHOLDER_TEXT_PATTERN.test(decoded)) {
    return null;
  }
  return decoded.length > maxLength
    ? `${decoded.slice(0, maxLength - 1).trimEnd()}…`
    : decoded;
}

function normalizeStatus(value) {
  const normalized = String(value ?? "")
    .trim()
    .toUpperCase();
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
    /^\s*(\d{1,5})(?:\s*[话話卷册冊回])?(?:\s*[（(].*)?$/u,
  );
  return match ? parsePositiveInt(match[1]) : null;
}

export function classifyBangumiSourceHint(tags) {
  const list = Array.isArray(tags) ? tags : [];
  let mangaScore = 0;
  let otherScore = 0;
  for (const tag of list) {
    const name = String(tag?.name ?? "")
      .trim()
      .toLocaleLowerCase();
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

export function isBangumiMangaAdaptation(subject) {
  return classifyBangumiSourceHint(subject?.tags) === "manga";
}

export function extractBangumiMangaCandidateIds(relations, options = {}) {
  if (!Array.isArray(relations)) {
    return [];
  }
  const animeId = parsePositiveInt(options.animeId);
  const normalizedAnimeTitles = (options.animeTitles ?? [])
    .map((title) => normalizeMangaTitle(title))
    .filter(Boolean);
  const scored = [];
  const seenIds = new Set();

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
      Boolean,
    );
    if (titles.some((title) => NON_MANGA_TITLE_PATTERN.test(title))) {
      continue;
    }
    seenIds.add(id);

    let score = relation === "原作" ? 100 : 20;
    const normalizedCandidates = titles
      .map((title) => normalizeMangaTitle(title))
      .filter(Boolean);

    let titleBoost = 0;
    for (const candidateTitle of normalizedCandidates) {
      for (const animeTitle of normalizedAnimeTitles) {
        if (candidateTitle === animeTitle) {
          titleBoost = Math.max(titleBoost, 80);
        } else if (
          candidateTitle.length >= 2 &&
          animeTitle.length >= 2 &&
          (animeTitle.includes(candidateTitle) ||
            candidateTitle.includes(animeTitle))
        ) {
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

  return scored
    .sort((left, right) => right.score - left.score || left.id - right.id)
    .slice(0, MAX_BANGUMI_CANDIDATES)
    .map((item) => item.id);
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
  const normalized = String(type ?? "")
    .trim()
    .toLocaleLowerCase();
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

export function matchMangaUpdatesCandidate(results, mangaTitles) {
  if (!Array.isArray(results) || results.length === 0) {
    return null;
  }
  const targetSet = new Set(
    (mangaTitles ?? []).map((title) => normalizeMangaTitle(title)).filter(Boolean),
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
    if (
      associatedMatch === null &&
      matchesNormalizedTitles(
        [
          entry?.hit_title,
          ...(Array.isArray(record?.associated)
            ? record.associated.map((item) => item?.title)
            : []),
        ],
        targetSet,
      )
    ) {
      associatedMatch = id;
    }
  }
  return associatedMatch;
}

function pickAniListSourceManga(media) {
  const edges = Array.isArray(media?.relations?.edges)
    ? media.relations.edges
    : [];
  const matches = edges.filter(
    (edge) =>
      edge?.relationType === "SOURCE" &&
      edge?.node?.type === "MANGA" &&
      VALID_ANILIST_MANGA_FORMATS.has(edge?.node?.format),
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
      english: cleanText(node.title?.english),
    },
    status: normalizeStatus(node.status),
    chapters: parsePositiveInt(node.chapters),
    volumes: parsePositiveInt(node.volumes),
    url:
      safeHttpUrl(node.siteUrl) ??
      (id ? `https://anilist.co/manga/${id}` : null),
    mangaUpdatesRef: extractMangaUpdatesRef(node.externalLinks),
  };
}

export function hasDisplayableMangaInfo(info) {
  if (!info || typeof info !== "object") {
    return false;
  }
  return (
    parsePositiveInt(info.chapters) !== null ||
    parsePositiveNumber(info.latestChapter) !== null ||
    parsePositiveInt(info.volumes) !== null ||
    Boolean(cleanText(info.animeStart)) ||
    Boolean(cleanText(info.animeEnd))
  );
}

export function formatMangaSourceSummary(info) {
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
  const adaptationText =
    animeStart && animeEnd && animeStart !== animeEnd
      ? `${animeStart} → ${animeEnd}`
      : animeStart || animeEnd || null;

  const sources = Array.isArray(info.sources) ? info.sources : [];
  const sourceLabel = sources
    .map((key) => SOURCE_LABELS[key])
    .filter(Boolean)
    .join(" / ");

  return {
    statusLabel,
    chapterLabel,
    volumeLabel,
    parts,
    summaryText: parts.join(" · "),
    adaptationText,
    sourceLabel,
  };
}

export function formatMangaCardLabel(info) {
  const summary = formatMangaSourceSummary(info);
  if (!summary) {
    return null;
  }
  const status = normalizeStatus(info.status);
  const chapters = parsePositiveInt(info.chapters);
  const latestChapter = parsePositiveNumber(info.latestChapter);
  const volumes = parsePositiveInt(info.volumes);

  const parts = [];
  if (status === "FINISHED") {
    parts.push("完结");
    if (chapters !== null) {
      parts.push(`全${formatChapterNumber(chapters)}话`);
    }
    if (volumes !== null) {
      parts.push(chapters === null ? `全${volumes}卷` : `${volumes}卷`);
    }
  } else if (status === "HIATUS" || status === "CANCELLED") {
    parts.push(status === "HIATUS" ? "休刊" : "腰斩");
    if (latestChapter !== null) {
      parts.push(`更至${formatChapterNumber(latestChapter)}话`);
    } else if (chapters !== null) {
      parts.push(`${formatChapterNumber(chapters)}话`);
    }
    if (volumes !== null) {
      parts.push(`${volumes}卷`);
    }
  } else if (latestChapter !== null) {
    parts.push(`更至${formatChapterNumber(latestChapter)}话`);
    if (volumes !== null) {
      parts.push(`${volumes}卷`);
    }
  } else if (chapters !== null) {
    parts.push(`共${formatChapterNumber(chapters)}话`);
    if (volumes !== null) {
      parts.push(`${volumes}卷`);
    }
  } else if (volumes !== null) {
    parts.push(status === "RELEASING" ? "连载" : "原作");
    parts.push(`${volumes}卷`);
  }

  const label =
    parts.length > 0
      ? parts.join(" · ")
      : summary.adaptationText
        ? `对应 ${summary.adaptationText}`
        : null;
  if (!label) {
    return null;
  }

  const title = cleanText(info.title);
  const tooltipParts = [title ? `原作漫画《${title}》` : "原作漫画"];
  if (summary.summaryText) {
    tooltipParts.push(summary.summaryText);
  }
  const primaryLine = tooltipParts.join(" · ");
  const extraParts = [];
  if (summary.adaptationText) {
    extraParts.push(`动画对应：${summary.adaptationText}`);
  }
  if (summary.sourceLabel) {
    extraParts.push(`来源：${summary.sourceLabel}`);
  }
  return {
    label,
    tooltip:
      extraParts.length > 0
        ? `${primaryLine}｜${extraParts.join(" · ")}`
        : primaryLine,
  };
}

export async function defaultFetchJson(url, options = {}) {
  const controller = new AbortController();
  const timeoutMs = Number(options.timeout) > 0 ? Number(options.timeout) : 9000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(url, {
      method: options.method ?? "GET",
      headers: options.headers,
      body: options.body,
      signal: controller.signal,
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

export async function resolveMangaSourceResult(input = {}, options = {}) {
  const requestJson = options.requestJson ?? defaultFetchJson;
  const bangumiHeaders = {
    Accept: "application/json",
    ...(options.bangumiHeaders ?? {}),
  };
  const timeout = Number(options.timeout) > 0 ? Number(options.timeout) : 9000;

  const ids = input?.sites ?? input?.externalIds ?? input ?? {};
  const bangumiId = parsePositiveInt(ids.bangumi ?? input?.bangumiId);
  const anilistId = parsePositiveInt(
    ids.anilist ?? ids.aniList ?? input?.anilistId,
  );
  const malId = parsePositiveInt(ids.mal ?? input?.malId);

  if (bangumiId === null && anilistId === null && malId === null) {
    return { info: null, conclusive: true };
  }

  const animeTitles = [];
  pushUniqueTitles(animeTitles, [
    input?.title,
    input?.displayTitle,
    ...(Array.isArray(input?.titles) ? input.titles : []),
    ...(Array.isArray(input?.names) ? input.names : []),
  ]);

  let anyResponded = false;
  let confirmedManga = false;
  let anilistManga = null;
  let bangumiManga = null;
  let mangaUpdatesData = null;

  async function safeRequest(url, reqOptions = {}) {
    try {
      const data = await requestJson(url, {
        timeout,
        maxAttempts: 1,
        ...reqOptions,
      });
      return { ok: true, data };
    } catch (error) {
      return { ok: false, error };
    }
  }

  // 1. Check AniList GraphQL first when AniList or MAL ID is available.
  if (anilistId !== null || malId !== null) {
    const variables = anilistId !== null ? { id: anilistId } : { idMal: malId };
    const response = await safeRequest(ANILIST_ENDPOINT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        query: ANILIST_MEDIA_QUERY,
        variables,
      }),
    });
    const media = response.ok ? response.data?.data?.Media : null;
    if (media && typeof media === "object") {
      anyResponded = true;
      pushUniqueTitles(animeTitles, [
        media.title?.native,
        media.title?.romaji,
        media.title?.english,
      ]);
      const source = String(media.source ?? "")
        .trim()
        .toUpperCase();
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

  // 2. Check Bangumi API v0 (guards against tie-in manga and non-manga books).
  if (bangumiId !== null) {
    if (!confirmedManga) {
      const subjectRes = await safeRequest(
        `${BANGUMI_API_BASE}/subjects/${bangumiId}`,
        { headers: bangumiHeaders },
      );
      if (subjectRes.ok && subjectRes.data && typeof subjectRes.data === "object") {
        anyResponded = true;
        pushUniqueTitles(animeTitles, [
          subjectRes.data.name,
          subjectRes.data.name_cn,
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
        { headers: bangumiHeaders },
      );
      if (relRes.ok && Array.isArray(relRes.data)) {
        anyResponded = true;
        const candidateIds = extractBangumiMangaCandidateIds(relRes.data, {
          animeId: bangumiId,
          animeTitles,
        });
        for (const candidateId of candidateIds) {
          const detailRes = await safeRequest(
            `${BANGUMI_API_BASE}/subjects/${candidateId}`,
            { headers: bangumiHeaders },
          );
          if (!detailRes.ok || !detailRes.data) {
            continue;
          }
          if (String(detailRes.data.platform ?? "").trim() !== "漫画") {
            continue;
          }
          const chapters =
            parsePositiveInt(detailRes.data.eps) ??
            parsePositiveInt(detailRes.data.total_episodes) ??
            parseInfoboxCount(detailRes.data.infobox, ["话数", "話数"]);
          let volumes =
            parsePositiveInt(detailRes.data.volumes) ??
            parseInfoboxCount(detailRes.data.infobox, [
              "册数",
              "冊数",
              "卷数",
              "单行本册数",
            ]);
          if (volumes === null && anilistManga?.volumes == null) {
            const subRelRes = await safeRequest(
              `${BANGUMI_API_BASE}/subjects/${candidateId}/subjects`,
              { headers: bangumiHeaders },
            );
            if (subRelRes.ok && Array.isArray(subRelRes.data)) {
              const tankobonCount = subRelRes.data.filter(
                (entry) => String(entry?.relation ?? "").trim() === "单行本",
              ).length;
              if (tankobonCount > 0) {
                volumes = tankobonCount;
              }
            }
          }
          const hasEnd = Boolean(
            readInfoboxValue(detailRes.data.infobox, [
              "结束",
              "连载结束",
              "结束连载",
            ]),
          );
          const hasStart = Boolean(
            readInfoboxValue(detailRes.data.infobox, [
              "开始",
              "连载开始",
              "開始連載",
              "开始连载",
            ]),
          );
          bangumiManga = {
            id: candidateId,
            nameCn: cleanText(detailRes.data.name_cn),
            name: cleanText(detailRes.data.name),
            status: hasEnd ? "FINISHED" : hasStart ? "RELEASING" : null,
            chapters,
            volumes,
            url: `https://bgm.tv/subject/${candidateId}`,
          };
          break;
        }
      }
    }
  }

  if (!confirmedManga) {
    return { info: null, conclusive: anyResponded };
  }

  // 3. Enrich ongoing latest chapter and anime start/end range via MangaUpdates.
  const mangaTitles = [];
  pushUniqueTitles(mangaTitles, [
    anilistManga?.title?.romaji,
    anilistManga?.title?.english,
    anilistManga?.title?.native,
    bangumiManga?.name,
    bangumiManga?.nameCn,
  ]);
  const mangaTitleSet = new Set(
    mangaTitles.map((title) => normalizeMangaTitle(title)).filter(Boolean),
  );

  async function fetchVerifiedMangaUpdatesSeries(seriesId, requireTitleMatch) {
    const detailRes = await safeRequest(
      `${MANGAUPDATES_API_BASE}/series/${seriesId}`,
      { headers: { Accept: "application/json" } },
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
        ...(Array.isArray(record.associated)
          ? record.associated.map((entry) => entry?.title)
          : []),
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
      completed:
        typeof record.completed === "boolean" ? record.completed : null,
      animeStart,
      animeEnd: animeEndRaw && animeEndRaw !== animeStart ? animeEndRaw : null,
      url: safeHttpUrl(record.url),
    };
  }

  if (anilistManga?.mangaUpdatesRef) {
    mangaUpdatesData = await fetchVerifiedMangaUpdatesSeries(
      anilistManga.mangaUpdatesRef.id,
      anilistManga.mangaUpdatesRef.requireTitleMatch,
    );
  }
  if (!mangaUpdatesData && mangaTitles.length > 0) {
    const searchRes = await safeRequest(
      `${MANGAUPDATES_API_BASE}/series/search`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          search: mangaTitles[0],
          perpage: 5,
          type: ["Manga", "Manhwa", "Manhua", "One-shot", "OEL"],
        }),
      },
    );
    if (searchRes.ok && searchRes.data) {
      const matchedId = matchMangaUpdatesCandidate(
        searchRes.data.results,
        mangaTitles,
      );
      if (matchedId !== null) {
        mangaUpdatesData = await fetchVerifiedMangaUpdatesSeries(matchedId, true);
      }
    }
  }

  // 4. Merge fields and enforce strict display visibility gate.
  const status =
    anilistManga?.status ??
    (mangaUpdatesData?.completed === true ? "FINISHED" : null) ??
    bangumiManga?.status ??
    (mangaUpdatesData?.completed === false ? "RELEASING" : null);

  const chapters = anilistManga?.chapters ?? bangumiManga?.chapters ?? null;
  let latestChapter = mangaUpdatesData?.latestChapter ?? null;
  if (status === "FINISHED" && chapters !== null) {
    latestChapter = null;
  } else if (
    chapters !== null &&
    latestChapter !== null &&
    latestChapter <= chapters
  ) {
    latestChapter = null;
  }

  const volumes = anilistManga?.volumes ?? bangumiManga?.volumes ?? null;
  const title =
    bangumiManga?.nameCn ??
    bangumiManga?.name ??
    anilistManga?.title?.native ??
    anilistManga?.title?.english ??
    anilistManga?.title?.romaji ??
    mangaUpdatesData?.title ??
    null;
  const originalCandidate =
    bangumiManga?.name ??
    anilistManga?.title?.native ??
    anilistManga?.title?.romaji ??
    null;
  const originalTitle =
    originalCandidate &&
    title &&
    normalizeMangaTitle(originalCandidate) !== normalizeMangaTitle(title)
      ? originalCandidate
      : null;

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
      mangaupdates: safeHttpUrl(mangaUpdatesData?.url),
    },
  };

  return {
    info: hasDisplayableMangaInfo(info) ? info : null,
    conclusive: anyResponded,
  };
}

export async function resolveMangaSourceInfo(input = {}, options = {}) {
  const result = await resolveMangaSourceResult(input, options);
  return result.info;
}

export const DEFAULT_MANGA_PROMPT_CONFIG = Object.freeze({
  noSpoilers: true,
  includeDifferences: true,
  includeLatestGap: true,
  includeSourceMeta: true,
  extraInstruction: "",
  watchingTemplate: "",
  completedTemplate: "",
  planToWatchTemplate: "",
});

export const MANGA_PROMPT_PLACEHOLDERS = Object.freeze([
  "{title}",
  "{season}",
  "{progress}",
  "{watchedEpisode}",
  "{mangaTitle}",
  "{mangaSummary}",
  "{adaptationRange}",
  "{sourceMeta}",
  "{requirements}",
  "{extraInstruction}",
]);

function normalizePromptText(value, maxLength, label, strict) {
  const normalized = String(value ?? "")
    .replace(/\r\n?/gu, "\n")
    .trim();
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

export function normalizeMangaPromptConfig(value, options = {}) {
  const strict = options.strict === true;
  const input = value && typeof value === "object" ? value : {};
  const boolOrDefault = (field) =>
    input[field] === undefined
      ? DEFAULT_MANGA_PROMPT_CONFIG[field]
      : Boolean(input[field]);

  return {
    noSpoilers: boolOrDefault("noSpoilers"),
    includeDifferences: boolOrDefault("includeDifferences"),
    includeLatestGap: boolOrDefault("includeLatestGap"),
    includeSourceMeta: boolOrDefault("includeSourceMeta"),
    extraInstruction: normalizePromptText(
      input.extraInstruction,
      400,
      "追漫提示词补充要求",
      strict,
    ),
    watchingTemplate: normalizePromptText(
      input.watchingTemplate,
      1600,
      "在追提示词模板",
      strict,
    ),
    completedTemplate: normalizePromptText(
      input.completedTemplate,
      1600,
      "看完提示词模板",
      strict,
    ),
    planToWatchTemplate: normalizePromptText(
      input.planToWatchTemplate,
      1600,
      "待看提示词模板",
      strict,
    ),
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

export function buildMangaPrompt(context = {}, rawConfig = null) {
  const config = normalizeMangaPromptConfig(rawConfig);
  const title = cleanText(context.title) ?? "这部动画";
  const season = cleanText(context.seasonLabel ?? context.season) ?? "";
  const titleWithSeason =
    season && !normalizeMangaTitle(title).includes(normalizeMangaTitle(season))
      ? `《${title}》（${season}）`
      : `《${title}》`;

  const isWatching = Boolean(context.isWatching);
  const watchedEpisode = isWatching
    ? parseNonNegativeInt(context.watchedEpisode)
    : null;
  const mode = !isWatching
    ? "completed"
    : watchedEpisode === 0
      ? "plan-to-watch"
      : "watching";

  const progress =
    mode === "completed"
      ? "已看完"
      : mode === "plan-to-watch"
        ? "待看（第 0 集）"
        : watchedEpisode !== null
          ? `已看到第 ${watchedEpisode} 集`
          : "正在追番中";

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
  const sourceMeta =
    metaPieces.length > 0 ? `参考信息：${metaPieces.join("；")}。` : "";

  const questions = [];
  if (mode === "plan-to-watch") {
    questions.push(
      "这部动画大致改编自原作漫画的哪一段区间（起止卷/话）？如果想搭配原作或直接看漫画，建议从第 1 话开始吗？",
    );
    if (config.includeDifferences) {
      questions.push(
        "动画相比原作整体改编忠实度如何，有没有公认值得补看的跳过章节、番外或重要改动？",
      );
    }
    if (config.includeLatestGap) {
      questions.push(
        "结合漫画目前的连载或完结进度，动画之外大概还有多少卷/话的内容？",
      );
    }
  } else if (mode === "watching") {
    questions.push(
      watchedEpisode !== null
        ? `动画第 ${watchedEpisode} 集结束后，大致对应原作漫画的第几卷、第几话？如果想从这里接着看漫画，建议从哪一话开始？`
        : "这部动画目前对应的原作漫画卷/话大致该如何对照？如果想衔接看漫画，建议从哪里开始？",
    );
    if (config.includeDifferences) {
      questions.push(
        "到目前这个进度为止，动画相比原作有没有跳过值得补看的章节、番外或较重要的剧情改动？",
      );
    }
    if (config.includeLatestGap) {
      questions.push(
        "结合漫画目前的连载或完结进度，我当前进度之后大概还有多少卷/话的内容？",
      );
    }
  } else {
    questions.push(
      "这部动画结局对应原作漫画的第几卷、第几话？如果想从结局接着往后看漫画，建议从哪一话开始？",
    );
    if (config.includeDifferences) {
      questions.push(
        "在动画覆盖的范围内，相比原作有没有跳过值得补看的章节、番外或较重要的剧情改动？",
      );
    }
    if (config.includeLatestGap) {
      questions.push(
        "结合漫画目前的连载或完结进度，动画结局之后大概还有多少卷/话的内容？",
      );
    }
  }

  const spoilerLine = config.noSpoilers
    ? mode === "plan-to-watch"
      ? "注意：请严格避免剧透动画和漫画的具体剧情。"
      : mode === "watching"
        ? watchedEpisode !== null
          ? `注意：请严格避免剧透第 ${watchedEpisode} 集之后的任何漫画剧情。`
          : "注意：请严格避免剧透当前观看进度之后的任何漫画剧情。"
        : "注意：请严格避免剧透动画结局之后的任何漫画剧情。"
    : "";

  const numberedQuestions = questions
    .map((question, index) => `${index + 1}. ${question}`)
    .join("\n");
  const requirements = [numberedQuestions, spoilerLine]
    .filter(Boolean)
    .join("\n");

  const customTemplate =
    mode === "plan-to-watch"
      ? config.planToWatchTemplate
      : mode === "watching"
        ? config.watchingTemplate
        : config.completedTemplate;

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
      extraInstruction: config.extraInstruction,
    };
    return customTemplate
      .replace(/\{([a-zA-Z]+)\}/gu, (match, key) =>
        Object.hasOwn(tokens, key) ? tokens[key] : match,
      )
      .replace(/\n{3,}/gu, "\n\n")
      .trim();
  }

  const intro =
    mode === "plan-to-watch"
      ? `我准备开始看动画${titleWithSeason}（目前待看，第 0 集）。`
      : mode === "watching"
        ? watchedEpisode !== null
          ? `我正在追动画${titleWithSeason}，目前已看到第 ${watchedEpisode} 集。`
          : `我正在追动画${titleWithSeason}。`
        : `我已经看完了动画${titleWithSeason}。`;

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
