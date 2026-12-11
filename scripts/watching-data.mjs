import { parseJsonl, serializeJsonl } from "./library-data.mjs";

export const WATCHING_JSONL_PATH = "data/watching.jsonl";
export const MAX_WATCHED_EPISODE = 9999;

function cleanString(value) {
  return String(value ?? "").trim();
}

function timestamp(value) {
  const parsed = new Date(value).getTime();
  return Number.isFinite(parsed) ? parsed : 0;
}

export function normalizeWatchedEpisode(value) {
  if (value === null || value === undefined || cleanString(value) === "") {
    return null;
  }
  const numeric = Number(value);
  if (
    !Number.isInteger(numeric) ||
    numeric < 0 ||
    numeric > MAX_WATCHED_EPISODE
  ) {
    return null;
  }
  return numeric;
}

export function formatWatchedEpisode(value) {
  const episode = normalizeWatchedEpisode(value);
  if (episode === null) {
    return "进度未填";
  }
  if (episode === 0) {
    return "待看";
  }
  return `看到第 ${episode} 集`;
}

export function formatWatchedEpisodeShort(value) {
  const episode = normalizeWatchedEpisode(value);
  if (episode === null) {
    return "追番中";
  }
  if (episode === 0) {
    return "待看";
  }
  return `EP ${episode}`;
}

export function recordIdentityTokens(record) {
  const externalIds = record?.externalIds ?? {};
  return [
    cleanString(record?.id),
    cleanString(externalIds.bilibiliSeason)
      ? `bili-ss${cleanString(externalIds.bilibiliSeason)}`
      : "",
    cleanString(externalIds.bilibiliMedia)
      ? `bili-${cleanString(externalIds.bilibiliMedia)}`
      : "",
    cleanString(externalIds.bangumi)
      ? `bgm-${cleanString(externalIds.bangumi)}`
      : "",
    cleanString(externalIds.anilist)
      ? `anilist-${cleanString(externalIds.anilist)}`
      : "",
    cleanString(externalIds.mal) ? `mal-${cleanString(externalIds.mal)}` : "",
  ].filter(Boolean);
}

export function sortWatchingRecords(records) {
  return [...(records ?? [])].sort((left, right) => {
    const byUpdatedAt = timestamp(right?.updatedAt) - timestamp(left?.updatedAt);
    const byCreatedAt = timestamp(right?.createdAt) - timestamp(left?.createdAt);
    return (
      byUpdatedAt ||
      byCreatedAt ||
      cleanString(left?.title).localeCompare(cleanString(right?.title), "zh-CN")
    );
  });
}

export function parseWatchingJsonl(text, label = WATCHING_JSONL_PATH) {
  return parseJsonl(text, label);
}

export function serializeWatchingJsonl(records) {
  return serializeJsonl(records);
}

export function calculateWatchingStats(records = []) {
  const list = Array.isArray(records) ? records : [];
  const rated = list.filter(
    (record) => record?.rating !== null && record?.rating !== undefined,
  );
  const withEpisode = list.filter(
    (record) => normalizeWatchedEpisode(record?.watchedEpisode) !== null,
  );
  const planToWatch = list.filter(
    (record) => normalizeWatchedEpisode(record?.watchedEpisode) === 0,
  );
  const average = rated.length
    ? (
        rated.reduce((sum, record) => sum + Number(record.rating), 0) /
        rated.length
      ).toFixed(1)
    : "—";
  return {
    total: list.length,
    rated: rated.length,
    withEpisode: withEpisode.length,
    planToWatch: planToWatch.length,
    averageRating: average,
  };
}
