import { normalizeCoverUrl } from "../core/cover-url.js";
import { requestJson } from "../core/network.js";
import {
  sanitizeTotalEpisodes,
  sanitizeWatchedEpisode,
} from "../core/watching.js";

const BANGUMI_USER_AGENT = "anime-index-userscript/0.8.4";
const BANGUMI_REQUEST_TIMEOUT_MS = 12000;
const EPISODE_PAGE_LIMIT = 100;
const MAX_EPISODE_PAGES = 20;

function isIsoDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/u.test(String(value ?? "").trim());
}

export function formatLocalDateKey(now = Date.now()) {
  const date = now instanceof Date ? now : new Date(now);
  const safe = Number.isFinite(date.getTime()) ? date : new Date();
  const year = String(safe.getFullYear()).padStart(4, "0");
  const month = String(safe.getMonth() + 1).padStart(2, "0");
  const day = String(safe.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function extractBangumiCoverUrl(subject) {
  return (
    [
      subject?.images?.large,
      subject?.images?.common,
      subject?.images?.medium,
      subject?.images?.small,
      subject?.images?.grid,
      subject?.image,
    ]
      .map(normalizeCoverUrl)
      .find(Boolean) ?? null
  );
}

export function extractBangumiTotalEpisodes(subject) {
  return (
    sanitizeTotalEpisodes(subject?.total_episodes) ??
    sanitizeTotalEpisodes(subject?.eps) ??
    null
  );
}

export function extractBangumiEpisodeProgress(
  subject,
  episodes,
  todayDateKey = formatLocalDateKey(),
  options = {},
) {
  const totalEpisodes =
    extractBangumiTotalEpisodes(subject) ??
    sanitizeTotalEpisodes(options.fallbackTotalEpisodes);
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
      dateKey: todayDateKey,
    };
  }

  const mainEpisodes = episodes.filter(
    (episode) => Number(episode?.type ?? 0) === 0,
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

  if (
    airedEpisodes === 0 &&
    totalEpisodes === 1 &&
    subjectDate &&
    subjectDate <= todayDateKey
  ) {
    airedEpisodes = 1;
  } else if (datedEpisodeCount === 0 && airedEpisodes === 0) {
    if (options.ended && totalEpisodes !== null) {
      airedEpisodes = totalEpisodes;
    } else if (
      (subjectDate && subjectDate > todayDateKey) ||
      options.upcoming
    ) {
      airedEpisodes = 0;
    } else {
      airedEpisodes = null;
    }
  }

  const isCompleted = Boolean(
    totalEpisodes !== null &&
      airedEpisodes !== null &&
      airedEpisodes >= totalEpisodes,
  );

  return {
    coverUrl,
    totalEpisodes,
    eps,
    date: subjectDate,
    airedEpisodes,
    isCompleted,
    dateKey: todayDateKey,
  };
}

export async function fetchBangumiSubjectInfo(subjectId) {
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
        "User-Agent": BANGUMI_USER_AGENT,
      },
    },
  );
  const rawDate = String(subject?.date ?? "").trim();
  return {
    coverUrl: extractBangumiCoverUrl(subject),
    totalEpisodes: extractBangumiTotalEpisodes(subject),
    eps: sanitizeTotalEpisodes(subject?.eps),
    date: isIsoDate(rawDate) ? rawDate : null,
  };
}

export async function fetchBangumiEpisodes(subjectId, options = {}) {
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
          "User-Agent": BANGUMI_USER_AGENT,
        },
      },
    );
    const batch = Array.isArray(payload?.data) ? payload.data : [];
    episodes.push(...batch);
    const total = Number(payload?.total) || 0;
    if (
      !batch.length ||
      batch.length < EPISODE_PAGE_LIMIT ||
      (total > 0 && offset + batch.length >= total)
    ) {
      break;
    }
  }

  return episodes;
}

export async function fetchBangumiEpisodeProgress(subjectId, options = {}) {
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
      airedError: false,
    };
  }

  const shouldFetchSubject = fallbackTotal === null || fallbackTotal <= 1;
  const [subjectResult, episodesResult] = await Promise.allSettled([
    shouldFetchSubject
      ? fetchBangumiSubjectInfo(id)
      : Promise.resolve({
          coverUrl: null,
          totalEpisodes: fallbackTotal,
          eps: null,
          date: null,
        }),
    fetchBangumiEpisodes(id),
  ]);

  const subjectOk = subjectResult.status === "fulfilled";
  const episodesOk = episodesResult.status === "fulfilled";
  if ((!shouldFetchSubject || !subjectOk) && !episodesOk) {
    throw episodesResult.reason;
  }

  const subject = subjectOk
    ? {
        total_episodes: subjectResult.value?.totalEpisodes,
        eps: subjectResult.value?.eps,
        date: subjectResult.value?.date,
        image: subjectResult.value?.coverUrl,
      }
    : null;
  const progress = extractBangumiEpisodeProgress(
    subject,
    episodesOk ? episodesResult.value : null,
    todayDateKey,
    {
      fallbackTotalEpisodes: fallbackTotal,
      ended: Boolean(options.ended),
      upcoming: Boolean(options.upcoming),
    },
  );

  return {
    ...progress,
    airedError: !episodesOk,
  };
}

export async function fetchBangumiCover(subjectId) {
  const info = await fetchBangumiSubjectInfo(subjectId);
  return info.coverUrl;
}
