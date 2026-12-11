import { normalizeCoverUrl } from "../core/cover-url.js";
import { requestJson } from "../core/network.js";
import { sanitizeTotalEpisodes } from "../core/watching.js";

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

export async function fetchBangumiSubjectInfo(subjectId) {
  const id = String(subjectId ?? "").trim();
  if (!id) {
    return { coverUrl: null, totalEpisodes: null, eps: null };
  }

  const subject = await requestJson(
    `https://api.bgm.tv/v0/subjects/${encodeURIComponent(id)}`,
    {
      timeout: 12000,
      headers: {
        Accept: "application/json",
        "User-Agent": "anime-index-userscript/0.3",
      },
    },
  );
  return {
    coverUrl: extractBangumiCoverUrl(subject),
    totalEpisodes: extractBangumiTotalEpisodes(subject),
    eps: sanitizeTotalEpisodes(subject?.eps),
  };
}

export async function fetchBangumiCover(subjectId) {
  const info = await fetchBangumiSubjectInfo(subjectId);
  return info.coverUrl;
}
