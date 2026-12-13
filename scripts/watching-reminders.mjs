import {
  formatWatchedEpisode,
  normalizeWatchedEpisode,
} from "./watching-data.mjs";
import { normalizeWatchingNotificationsConfig } from "./site-settings.mjs";

export const WATCHING_NOTIFY_STATE_PATH = "data/watching-notify-state.json";

const WEEKDAY_INDEX = new Map([
  ["Sun", 0],
  ["Mon", 1],
  ["Tue", 2],
  ["Wed", 3],
  ["Thu", 4],
  ["Fri", 5],
  ["Sat", 6],
]);

export const WEEKDAY_LABELS = [
  "周日",
  "周一",
  "周二",
  "周三",
  "周四",
  "周五",
  "周六",
];

function cleanString(value) {
  return String(value ?? "").trim();
}

function positiveIntegerOrNull(value) {
  const number = Number(value);
  return Number.isInteger(number) && number > 0 ? number : null;
}

function finiteNumberOrNull(value) {
  if (value === null || value === undefined || value === "") {
    return null;
  }
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}

function isIsoDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/u.test(cleanString(value));
}

export function safeHttpUrl(value) {
  const text = cleanString(value);
  if (!text) {
    return "";
  }
  const candidate = text.startsWith("//") ? `https:${text}` : text;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === "https:") {
      return parsed.href;
    }
    if (parsed.protocol === "http:") {
      parsed.protocol = "https:";
      return parsed.href;
    }
    return "";
  } catch {
    return "";
  }
}

export function escapeHtml(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function escapeMarkdownTableCell(value) {
  return String(value ?? "")
    .replaceAll("|", "\\|")
    .replaceAll(/\r?\n/gu, " ")
    .trim();
}

function formatExcerpt(value, maxLength = 96) {
  const plain = cleanString(value)
    .replace(/[`*_>#~[\]()]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  const chars = [...plain];
  return chars.length > maxLength ? `${chars.slice(0, maxLength - 1).join("")}…` : plain;
}

export function getZonedDateParts(now = new Date(), timezone = "Asia/Shanghai") {
  const formatter = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    weekday: "short",
    hour: "2-digit",
    hourCycle: "h23",
  });
  const map = new Map();
  for (const part of formatter.formatToParts(now)) {
    map.set(part.type, part.value);
  }
  const year = Number.parseInt(map.get("year") ?? "1970", 10);
  const month = Number.parseInt(map.get("month") ?? "1", 10);
  const day = Number.parseInt(map.get("day") ?? "1", 10);
  const hour = Number.parseInt(map.get("hour") ?? "0", 10);
  const weekday = WEEKDAY_INDEX.get(map.get("weekday") ?? "Sun") ?? 0;
  const dateKey = `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
  return { year, month, day, weekday, hour, dateKey };
}

function weekAnchorKey(parts) {
  const sundayUtc = new Date(
    Date.UTC(parts.year, parts.month - 1, parts.day - parts.weekday),
  );
  const year = sundayUtc.getUTCFullYear();
  const month = String(sundayUtc.getUTCMonth() + 1).padStart(2, "0");
  const day = String(sundayUtc.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function evaluateScheduleDue(rawSettings, state = {}, now = new Date()) {
  const settings = normalizeWatchingNotificationsConfig(rawSettings);
  const parts = getZonedDateParts(now, settings.timezone);
  if (!settings.enabled) {
    return { due: false, reason: "disabled", slotKey: "", parts };
  }
  const hourText = String(settings.hour).padStart(2, "0");
  if (settings.frequency === "daily") {
    const slotKey = `daily:${parts.dateKey}:${hourText}`;
    if (parts.hour < settings.hour) {
      return { due: false, reason: "before-hour", slotKey, parts };
    }
    if (state?.lastCheckedSlot === slotKey) {
      return { due: false, reason: "already-checked", slotKey, parts };
    }
    return { due: true, reason: "due", slotKey, parts };
  }
  const slotKey = `weekly:${weekAnchorKey(parts)}:${settings.weekday}:${hourText}`;
  if (parts.weekday !== settings.weekday) {
    return { due: false, reason: "wrong-weekday", slotKey, parts };
  }
  if (parts.hour < settings.hour) {
    return { due: false, reason: "before-hour", slotKey, parts };
  }
  if (state?.lastCheckedSlot === slotKey) {
    return { due: false, reason: "already-checked", slotKey, parts };
  }
  return { due: true, reason: "due", slotKey, parts };
}

export function resolveSiteBaseUrl(rawSettings, repositorySlug = "") {
  const settings = normalizeWatchingNotificationsConfig(rawSettings);
  if (settings.siteUrl) {
    const cleaned = settings.siteUrl.replace(/\/+$/u, "");
    return `${cleaned}/`;
  }
  const slug = cleanString(repositorySlug);
  const match = slug.match(/^([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)$/u);
  if (!match) {
    return "";
  }
  const [, owner, repo] = match;
  if (repo.toLowerCase() === `${owner.toLowerCase()}.github.io`) {
    return `https://${owner.toLowerCase()}.github.io/`;
  }
  return `https://${owner.toLowerCase()}.github.io/${encodeURIComponent(repo)}/`;
}

export function extractBangumiSubjectProgress(subject, episodes, todayDateKey) {
  const totalEpisodes =
    positiveIntegerOrNull(subject?.total_episodes) ??
    positiveIntegerOrNull(subject?.eps);
  const mainEpisodes = (Array.isArray(episodes) ? episodes : []).filter(
    (episode) => Number(episode?.type ?? 0) === 0,
  );
  let airedEpisodes = 0;
  let latestEpisode = null;
  let latestSort = Number.NEGATIVE_INFINITY;

  for (const episode of mainEpisodes) {
    const airdate = cleanString(episode?.airdate);
    if (!isIsoDate(airdate) || airdate > todayDateKey) {
      continue;
    }
    airedEpisodes += 1;
    const sortNumber = finiteNumberOrNull(episode?.sort ?? episode?.ep) ?? airedEpisodes;
    if (sortNumber >= latestSort) {
      latestSort = sortNumber;
      latestEpisode = {
        sort: sortNumber,
        name: cleanString(episode?.name),
        nameCn: cleanString(episode?.name_cn ?? episode?.nameCn),
        airdate,
      };
    }
  }

  const subjectDate = cleanString(subject?.date);
  if (
    airedEpisodes === 0 &&
    totalEpisodes === 1 &&
    isIsoDate(subjectDate) &&
    subjectDate <= todayDateKey
  ) {
    airedEpisodes = 1;
    latestEpisode = {
      sort: 1,
      name: cleanString(subject?.name),
      nameCn: cleanString(subject?.name_cn),
      airdate: subjectDate,
    };
  }

  const isCompleted =
    totalEpisodes !== null && totalEpisodes > 0 && airedEpisodes >= totalEpisodes;
  const coverUrl = safeHttpUrl(
    subject?.images?.large ??
      subject?.images?.common ??
      subject?.images?.medium,
  );
  const publicScore = finiteNumberOrNull(subject?.rating?.score);

  return {
    totalEpisodes,
    airedEpisodes,
    isCompleted,
    latestEpisode,
    coverUrl,
    publicScore,
    subjectDate: isIsoDate(subjectDate) ? subjectDate : null,
  };
}

export function describeTriggerRule(rawSettings) {
  const settings = normalizeWatchingNotificationsConfig(rawSettings);
  switch (settings.triggerMode) {
    case "all":
      return "全量更新汇报（有新更时报告各在追番可看集数）";
    case "backlog":
      return `未看积压满 ${settings.backlogThreshold} 集提醒`;
    case "completed-or-backlog":
      return `全集完结，或未看积压满 ${settings.backlogThreshold} 集提醒`;
    case "aired":
      return `已播满 ${settings.airedThreshold} 集提醒`;
    case "completed-or-aired":
      return `全集完结，或已播满 ${settings.airedThreshold} 集提醒`;
    case "completed":
    default:
      return "仅在全集更新完成时提醒";
  }
}

export function describeSchedule(rawSettings) {
  const settings = normalizeWatchingNotificationsConfig(rawSettings);
  const hourText = `${String(settings.hour).padStart(2, "0")}:00`;
  const cadence =
    settings.frequency === "daily"
      ? `每天 ${hourText}`
      : `每${WEEKDAY_LABELS[settings.weekday] ?? "周日"} ${hourText}`;
  return `${cadence}（${settings.timezone}）`;
}

export function evaluateWatchingCandidate(
  record,
  progress,
  rawSettings,
  previousEntry = null,
  options = {},
) {
  const settings = normalizeWatchingNotificationsConfig(rawSettings);
  const forceSend = Boolean(options.forceSend);
  const siteBaseUrl = cleanString(options.siteBaseUrl);
  const fallbackCoverUrl = safeHttpUrl(options.fallbackCoverUrl);
  const subjectId = cleanString(record?.externalIds?.bangumi);
  const watchedEpisode = normalizeWatchedEpisode(record?.watchedEpisode);
  const isPlanToWatch = watchedEpisode === 0;
  const watchedCount = watchedEpisode ?? 0;
  const airedEpisodes = Math.max(0, Number(progress?.airedEpisodes) || 0);
  const totalEpisodes = positiveIntegerOrNull(progress?.totalEpisodes);
  const isCompleted = Boolean(progress?.isCompleted);
  const backlog = Math.max(0, airedEpisodes - watchedCount);

  const mode = settings.triggerMode;
  const isAll = mode === "all";
  const checksCompleted =
    mode === "completed" ||
    isAll ||
    mode === "completed-or-backlog" ||
    mode === "completed-or-aired";
  const checksBacklog =
    mode === "backlog" || mode === "completed-or-backlog";
  const checksAired = mode === "aired" || mode === "completed-or-aired";
  const allowThreshold = !isPlanToWatch || settings.includePlanToWatch;

  const completedMatched = checksCompleted && isCompleted;
  const allWatchableMatched = allowThreshold && isAll && backlog > 0;
  const backlogMatched =
    allowThreshold && checksBacklog && backlog >= settings.backlogThreshold;
  const airedMatched =
    allowThreshold && checksAired && airedEpisodes >= settings.airedThreshold;

  const wasCompletedNotified = Boolean(previousEntry?.completedNotified) && isCompleted;
  const lastAiredNotified = Number.isInteger(previousEntry?.lastAiredNotified)
    ? previousEntry.lastAiredNotified
    : -1;
  const rawNewEpisodes =
    lastAiredNotified >= 0 && airedEpisodes > lastAiredNotified
      ? airedEpisodes - lastAiredNotified
      : 0;
  const newEpisodes = backlog > 0 ? Math.min(rawNewEpisodes, backlog) : 0;

  const matchTypes = [];
  const reasons = [];
  if (completedMatched) {
    matchTypes.push("completed");
    reasons.push(totalEpisodes ? `已完结（共 ${totalEpisodes} 集）` : "已完结");
  }
  if (allWatchableMatched) {
    matchTypes.push("all");
    reasons.push(
      newEpisodes > 0
        ? `可看 ${backlog} 集（新更 +${newEpisodes} 集）`
        : `可看 ${backlog} 集`,
    );
  }
  if (backlogMatched) {
    matchTypes.push("backlog");
    reasons.push(`囤了 ${backlog} 集未看`);
  }
  if (airedMatched) {
    matchTypes.push("aired");
    reasons.push(`已播至第 ${airedEpisodes} 集`);
  }

  const freshCompletion = completedMatched && !wasCompletedNotified;
  const freshThreshold =
    (allWatchableMatched || backlogMatched || airedMatched) &&
    airedEpisodes > lastAiredNotified;
  const hasFreshUpdate = freshCompletion || freshThreshold;
  const shouldNotify = forceSend
    ? matchTypes.length > 0
    : hasFreshUpdate;

  const coverUrl =
    safeHttpUrl(record?.coverUrl) ||
    safeHttpUrl(progress?.coverUrl) ||
    fallbackCoverUrl;
  const detailUrl = siteBaseUrl
    ? `${siteBaseUrl}watching/${encodeURIComponent(record.id)}/`
    : "";
  const bangumiUrl = subjectId
    ? `https://bgm.tv/subject/${encodeURIComponent(subjectId)}`
    : "";
  const watchedLabel = formatWatchedEpisode(watchedEpisode, { empty: "未记录进度" });
  const rating = finiteNumberOrNull(record?.rating);
  const publicScore = finiteNumberOrNull(progress?.publicScore);

  const preservedState = {
    completedNotified: wasCompletedNotified,
    lastAiredNotified,
    lastWatchedAtNotify: previousEntry?.lastWatchedAtNotify ?? null,
    notifiedAt: previousEntry?.notifiedAt ?? null,
  };
  const notifiedState = {
    completedNotified: wasCompletedNotified || completedMatched,
    lastAiredNotified: Math.max(lastAiredNotified, airedEpisodes),
    lastWatchedAtNotify: watchedEpisode,
    notifiedAt: options.nowIso ?? new Date().toISOString(),
  };

  return {
    id: cleanString(record?.id),
    subjectId,
    title: cleanString(record?.title) || `Bangumi #${subjectId}`,
    rating,
    publicScore,
    watchedEpisode,
    watchedCount,
    watchedLabel,
    isPlanToWatch,
    totalEpisodes,
    airedEpisodes,
    backlog,
    newEpisodes,
    isCompleted,
    latestEpisode: progress?.latestEpisode ?? null,
    reviewExcerpt: formatExcerpt(record?.review || record?.note || ""),
    coverUrl,
    detailUrl,
    bangumiUrl,
    matchTypes,
    reasons,
    hasFreshUpdate,
    shouldNotify,
    preservedState,
    notifiedState,
  };
}

export function sortReminderItems(items) {
  return [...items].sort((left, right) => {
    const isAllPair =
      left.matchTypes.includes("all") || right.matchTypes.includes("all");
    if (isAllPair) {
      const leftFresh = left.hasFreshUpdate ? 1 : 0;
      const rightFresh = right.hasFreshUpdate ? 1 : 0;
      if (rightFresh !== leftFresh) {
        return rightFresh - leftFresh;
      }
    }
    const leftCompleted = left.matchTypes.includes("completed") ? 1 : 0;
    const rightCompleted = right.matchTypes.includes("completed") ? 1 : 0;
    if (rightCompleted !== leftCompleted) {
      return rightCompleted - leftCompleted;
    }
    if (right.backlog !== left.backlog) {
      return right.backlog - left.backlog;
    }
    if ((right.rating ?? -1) !== (left.rating ?? -1)) {
      return (right.rating ?? -1) - (left.rating ?? -1);
    }
    return left.title.localeCompare(right.title, "zh-CN");
  });
}

function sortCaughtUpItems(items) {
  return [...items].sort((left, right) => {
    const leftCompleted = left.isCompleted ? 1 : 0;
    const rightCompleted = right.isCompleted ? 1 : 0;
    if (rightCompleted !== leftCompleted) {
      return rightCompleted - leftCompleted;
    }
    if (right.airedEpisodes !== left.airedEpisodes) {
      return right.airedEpisodes - left.airedEpisodes;
    }
    return left.title.localeCompare(right.title, "zh-CN");
  });
}

export function selectReminderBatch(
  evaluations,
  rawSettings,
  { forceSend = false } = {},
) {
  const settings = normalizeWatchingNotificationsConfig(rawSettings);
  const list = Array.isArray(evaluations) ? evaluations : [];
  if (settings.triggerMode !== "all") {
    const items = sortReminderItems(list.filter((item) => item.shouldNotify));
    return {
      items,
      caughtUpItems: [],
      shouldSend: items.length > 0,
    };
  }

  const hasTrigger = list.some((item) => item.shouldNotify);
  const items = sortReminderItems(
    list.filter(
      (item) =>
        item.matchTypes.includes("all") ||
        (item.matchTypes.includes("completed") &&
          (!item.preservedState?.completedNotified || forceSend)),
    ),
  );
  const includedKeys = new Set(items.map((item) => item.subjectId || item.id));
  const caughtUpItems = sortCaughtUpItems(
    list.filter(
      (item) =>
        !includedKeys.has(item.subjectId || item.id) &&
        (!item.isPlanToWatch || settings.includePlanToWatch),
    ),
  );
  return {
    items,
    caughtUpItems,
    shouldSend: forceSend
      ? items.length > 0 || caughtUpItems.length > 0
      : hasTrigger,
  };
}

export function pruneNotifyState(
  previousState,
  activeSubjectIds,
  subjectEntries,
  { slotKey = "", checkedAt = new Date().toISOString(), sent = false } = {},
) {
  const activeSet = new Set(activeSubjectIds);
  const nextSubjects = {};
  const merged = new Map(Object.entries(previousState?.subjects ?? {}));
  for (const [subjectId, entry] of Object.entries(subjectEntries ?? {})) {
    merged.set(subjectId, entry);
  }
  const sortedIds = [...merged.keys()]
    .filter((id) => activeSet.has(id))
    .sort((left, right) => left.localeCompare(right, "en", { numeric: true }));
  for (const id of sortedIds) {
    const entry = merged.get(id);
    if (entry && (entry.completedNotified || entry.lastAiredNotified >= 0)) {
      nextSubjects[id] = entry;
    }
  }
  return {
    schemaVersion: 1,
    lastCheckedAt: checkedAt,
    lastCheckedSlot: slotKey || previousState?.lastCheckedSlot || "",
    lastNotifiedAt: sent ? checkedAt : previousState?.lastNotifiedAt || null,
    subjects: nextSubjects,
  };
}

function isAllDigestMode(items, rawSettings) {
  if (rawSettings && typeof rawSettings === "object" && rawSettings.triggerMode === "all") {
    return true;
  }
  return items.some((item) => item.matchTypes.includes("all"));
}

function summarizeAllDigest(items) {
  const watchableItems = items.filter((item) => item.backlog > 0);
  const totalBacklog = watchableItems.reduce((sum, item) => sum + item.backlog, 0);
  const freshCount = items.filter((item) => item.hasFreshUpdate).length;
  const completedCount = items.filter((item) =>
    item.matchTypes.includes("completed"),
  ).length;
  return {
    watchableCount: watchableItems.length,
    totalBacklog,
    freshCount,
    completedCount,
  };
}

export function buildReminderSubject(
  items,
  siteTitle = "我的番剧档案",
  rawSettings = null,
) {
  if (isAllDigestMode(items, rawSettings)) {
    const { watchableCount, totalBacklog, freshCount, completedCount } =
      summarizeAllDigest(items);
    if (watchableCount === 0) {
      return completedCount > 0
        ? `[${siteTitle}] 追番进度汇报：${completedCount} 部已完结`
        : `[${siteTitle}] 追番进度汇报：当前在追均已追平（可看 0 集）`;
    }
    if (freshCount > 0 && freshCount < watchableCount) {
      return `[${siteTitle}] 追番进度汇报：${watchableCount} 部可看共 ${totalBacklog} 集（${freshCount} 部有新更）`;
    }
    return `[${siteTitle}] 追番进度汇报：${watchableCount} 部可看共 ${totalBacklog} 集`;
  }
  const completedCount = items.filter((item) =>
    item.matchTypes.includes("completed"),
  ).length;
  const thresholdOnlyCount = items.length - completedCount;
  if (completedCount > 0 && thresholdOnlyCount === 0) {
    return `[${siteTitle}] 有 ${completedCount} 部在追番剧已完结`;
  }
  if (completedCount === 0) {
    return `[${siteTitle}] 有 ${items.length} 部在追番剧达到提醒阈值`;
  }
  return `[${siteTitle}] 有 ${items.length} 部在追番剧可开看（${completedCount} 部完结，${thresholdOnlyCount} 部达阈值）`;
}

function formatLatestEpisodeText(latestEpisode) {
  if (!latestEpisode) {
    return "";
  }
  const epLabel = `第 ${latestEpisode.sort} 集`;
  const title = cleanString(latestEpisode.nameCn || latestEpisode.name);
  const parts = [title ? `${epLabel}「${title}」` : epLabel];
  if (latestEpisode.airdate) {
    parts.push(latestEpisode.airdate);
  }
  return parts.join(" · ");
}

function progressSummaryText(item, { includeBacklog = false } = {}) {
  const airedPart =
    item.airedEpisodes === 0
      ? item.totalEpisodes
        ? `暂未开播（共 ${item.totalEpisodes} 集）`
        : "暂未开播"
      : item.totalEpisodes
        ? `已播 ${item.airedEpisodes} / ${item.totalEpisodes} 集`
        : `已播 ${item.airedEpisodes} 集`;
  if (includeBacklog || item.matchTypes.includes("all")) {
    return `${item.watchedLabel} · ${airedPart} · 可看 ${item.backlog} 集`;
  }
  return `${item.watchedLabel} · ${airedPart}`;
}

function progressRatioPercent(item) {
  const denominator = item.totalEpisodes ?? Math.max(item.airedEpisodes, 1);
  if (denominator <= 0) {
    return 0;
  }
  return Math.max(0, Math.min(100, Math.round((item.watchedCount / denominator) * 100)));
}

function renderPill(label, background, color, border) {
  return `<span style="display:inline-block;margin:0 6px 6px 0;padding:3px 9px;border-radius:999px;background:${background};color:${color};border:1px solid ${border};font-size:11px;font-weight:700;line-height:1.4;letter-spacing:0.02em;">${escapeHtml(label)}</span>`;
}

function renderAnimeEmailCard(item, includeCover, { isAllMode = false } = {}) {
  const primaryLink = safeHttpUrl(item.detailUrl || item.bangumiUrl);
  const titleHtml = primaryLink
    ? `<a href="${escapeHtml(primaryLink)}" style="color:#22312c;text-decoration:none;">${escapeHtml(item.title)}</a>`
    : escapeHtml(item.title);
  const pills = [];
  if (item.matchTypes.includes("completed")) {
    pills.push(renderPill("已完结", "#e3f1ed", "#1f5b54", "#bedbd3"));
  }
  if (item.matchTypes.includes("all")) {
    pills.push(renderPill(`可看 ${item.backlog} 集`, "#fbeae5", "#9f412a", "#f0c7bb"));
    if (item.newEpisodes > 0) {
      pills.push(renderPill(`新更 +${item.newEpisodes} 集`, "#eaf0f6", "#2f537a", "#c8d7e6"));
    }
  } else if (isAllMode && item.backlog === 0) {
    pills.push(renderPill("已追平", "#f4ede2", "#4e5b55", "#e2d6c4"));
  }
  if (item.matchTypes.includes("backlog")) {
    pills.push(renderPill(`囤了 ${item.backlog} 集`, "#fbeae5", "#9f412a", "#f0c7bb"));
  }
  if (item.matchTypes.includes("aired")) {
    pills.push(renderPill(`已播 ${item.airedEpisodes} 集`, "#eaf0f6", "#2f537a", "#c8d7e6"));
  }
  if (item.isPlanToWatch) {
    pills.push(renderPill("待看", "#f9efe0", "#8e5b1e", "#e9d2b0"));
  }
  if (item.rating !== null) {
    pills.push(renderPill(`暂评 ${item.rating.toFixed(1)}`, "#f4ede2", "#4e5b55", "#e2d6c4"));
  } else if (item.publicScore !== null) {
    pills.push(renderPill(`BGM ${item.publicScore.toFixed(1)}`, "#f4ede2", "#4e5b55", "#e2d6c4"));
  }

  const ratio = progressRatioPercent(item);
  const barColor = item.isCompleted ? "#2f756d" : item.isPlanToWatch ? "#b4782f" : "#cf6247";
  const latestText = formatLatestEpisodeText(item.latestEpisode);
  const firstChar = [...item.title][0] || "番";
  const safeCover = includeCover ? safeHttpUrl(item.coverUrl) : "";
  const coverInner = safeCover
    ? `<img src="${escapeHtml(safeCover)}" alt="${escapeHtml(item.title)}" width="92" height="130" referrerpolicy="no-referrer" style="display:block;width:92px;height:130px;object-fit:cover;border-radius:8px;border:1px solid #e6dccd;background:#ece3d5;color:#68756f;font-size:12px;" />`
    : `<div style="width:92px;height:130px;border-radius:8px;border:1px solid #e6dccd;background:#ece3d5;color:#22312c;font-size:28px;font-weight:700;line-height:130px;text-align:center;">${escapeHtml(firstChar)}</div>`;
  const coverCell = includeCover
    ? `<td width="108" valign="top" style="width:108px;padding:0 16px 0 0;">${
        primaryLink
          ? `<a href="${escapeHtml(primaryLink)}" style="text-decoration:none;display:block;">${coverInner}</a>`
          : coverInner
      }</td>`
    : "";

  const links = [];
  if (safeHttpUrl(item.detailUrl)) {
    links.push(
      `<a href="${escapeHtml(item.detailUrl)}" style="color:#cf6247;font-size:12px;font-weight:700;text-decoration:none;margin-right:16px;">查看在追详情 &rarr;</a>`,
    );
  }
  if (safeHttpUrl(item.bangumiUrl)) {
    links.push(
      `<a href="${escapeHtml(item.bangumiUrl)}" style="color:#52615b;font-size:12px;font-weight:600;text-decoration:none;">Bangumi 条目 &rarr;</a>`,
    );
  }

  return `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 14px 0;background:#fffdf9;border:1px solid #e6dccd;border-radius:12px;">
    <tr>
      <td style="padding:18px;">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          <tr>
            ${coverCell}
            <td valign="top" style="vertical-align:top;">
              <div style="margin:0 0 4px 0;">${pills.join("")}</div>
              <h2 style="margin:0 0 8px 0;font-size:17px;line-height:1.35;color:#22312c;font-weight:700;">${titleHtml}</h2>
              <p style="margin:0 0 8px 0;font-size:13px;line-height:1.5;color:#4f5d57;font-weight:600;">${escapeHtml(progressSummaryText(item, { includeBacklog: isAllMode }))}</p>
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 10px 0;background:#ece3d5;border-radius:999px;height:6px;">
                <tr>
                  ${
                    ratio > 0
                      ? `<td width="${ratio}%" style="width:${ratio}%;height:6px;background:${barColor};border-radius:999px;font-size:0;line-height:0;">&nbsp;</td>`
                      : ""
                  }
                  <td style="height:6px;font-size:0;line-height:0;">&nbsp;</td>
                </tr>
              </table>
              ${
                latestText
                  ? `<p style="margin:0 0 8px 0;font-size:12px;line-height:1.5;color:#68756f;">最新：${escapeHtml(latestText)}</p>`
                  : ""
              }
              ${
                item.reviewExcerpt
                  ? `<p style="margin:0 0 10px 0;padding:6px 10px;border-left:2px solid #dfd3c0;background:#f9f5ee;font-size:12px;line-height:1.55;color:#5a6862;border-radius:0 6px 6px 0;">${escapeHtml(item.reviewExcerpt)}</p>`
                  : ""
              }
              ${links.length ? `<div style="margin:2px 0 0 0;">${links.join("")}</div>` : ""}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>`;
}

function renderCaughtUpEmailCard(caughtUpItems) {
  if (!caughtUpItems.length) {
    return "";
  }
  const rows = caughtUpItems
    .map((item, index) => {
      const primaryLink = safeHttpUrl(item.detailUrl || item.bangumiUrl);
      const titleHtml = primaryLink
        ? `<a href="${escapeHtml(primaryLink)}" style="color:#22312c;font-weight:600;text-decoration:none;">${escapeHtml(item.title)}</a>`
        : `<span style="color:#22312c;font-weight:600;">${escapeHtml(item.title)}</span>`;
      const borderTop = index === 0 ? "none" : "1px solid #ece3d5";
      const statusText = item.airedEpisodes === 0 ? "暂未开播" : "已追平 · 可看 0 集";
      return `
        <tr>
          <td style="padding:9px 0;border-top:${borderTop};font-size:13px;line-height:1.45;">
            ${titleHtml}
            <div style="font-size:11px;color:#68756f;margin-top:2px;">${escapeHtml(progressSummaryText(item))}</div>
          </td>
          <td align="right" valign="middle" style="padding:9px 0 9px 12px;border-top:${borderTop};font-size:11px;font-weight:600;color:#68756f;white-space:nowrap;">
            ${escapeHtml(statusText)}
          </td>
        </tr>`;
    })
    .join("");
  return `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 14px 0;background:#fffdf9;border:1px solid #e6dccd;border-radius:12px;">
    <tr>
      <td style="padding:14px 18px 10px 18px;">
        <p style="margin:0 0 6px 0;font-size:12px;font-weight:700;color:#52615b;">已追平 / 暂未开播（${caughtUpItems.length} 部）</p>
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
          ${rows}
        </table>
      </td>
    </tr>
  </table>`;
}

export function renderWatchingEmailHtml({
  siteTitle = "我的番剧档案",
  siteBrand = "ANIME LEDGER",
  siteBaseUrl = "",
  settings,
  items = [],
  caughtUpItems = [],
  checkedDateKey = "",
  totalWatchingCount = items.length + caughtUpItems.length,
}) {
  const normalized = normalizeWatchingNotificationsConfig(settings);
  const sorted = sortReminderItems(items);
  const sortedCaughtUp = sortCaughtUpItems(caughtUpItems);
  const isAllMode = isAllDigestMode(sorted, normalized);
  const { watchableCount, totalBacklog, freshCount, completedCount } =
    summarizeAllDigest(sorted);
  const thresholdCount = sorted.filter(
    (item) =>
      item.matchTypes.includes("backlog") || item.matchTypes.includes("aired"),
  ).length;
  const watchingUrl = safeHttpUrl(siteBaseUrl ? `${siteBaseUrl}watching/` : "");
  const adminUrl = safeHttpUrl(siteBaseUrl ? `${siteBaseUrl}admin/` : "");
  const heading = isAllMode
    ? watchableCount > 0
      ? `共有 ${watchableCount} 部可看（累计 ${totalBacklog} 集）`
      : completedCount > 0
        ? `有 ${completedCount} 部在追番剧已完结`
        : "当前在追番剧均已追平"
    : completedCount > 0 && completedCount === sorted.length
      ? `有 ${completedCount} 部在追番剧已完结`
      : `有 ${sorted.length} 部在追番剧值得开看`;
  const summaryStats = isAllMode
    ? [
        { label: "可看番剧", value: String(watchableCount), color: "#22312c" },
        { label: "累计可看集数", value: String(totalBacklog), color: "#cf6247" },
        { label: "本次有新更", value: String(freshCount), color: "#2f756d" },
      ]
    : [
        { label: "本次提醒", value: String(sorted.length), color: "#22312c" },
        { label: "已完结", value: String(completedCount), color: "#2f756d" },
        { label: "达到集数阈值", value: String(thresholdCount), color: "#cf6247" },
      ];
  const cardsHtml = sorted.length
    ? sorted
        .map((item) =>
          renderAnimeEmailCard(item, normalized.includeCover, { isAllMode }),
        )
        .join("\n")
    : `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 14px 0;background:#fffdf9;border:1px solid #e6dccd;border-radius:12px;"><tr><td style="padding:18px;font-size:13px;line-height:1.6;color:#52615b;">本次巡检的在追番剧均已追平或暂未开播，当前可看 0 集。</td></tr></table>`;
  const caughtUpHtml = renderCaughtUpEmailCard(sortedCaughtUp);

  const footerActions = [];
  if (watchingUrl) {
    footerActions.push(
      `<a href="${escapeHtml(watchingUrl)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#22312c;color:#fffdf9;font-size:13px;font-weight:700;text-decoration:none;margin:0 8px 8px 0;">打开在追清单</a>`,
    );
  }
  if (adminUrl) {
    footerActions.push(
      `<a href="${escapeHtml(adminUrl)}" style="display:inline-block;padding:10px 18px;border-radius:8px;background:#fffdf9;color:#22312c;border:1px solid #d7cbb8;font-size:13px;font-weight:700;text-decoration:none;margin:0 0 8px 0;">前往管理页归档 / 设置</a>`,
    );
  }

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(buildReminderSubject(sorted, siteTitle, normalized))}</title>
</head>
<body style="margin:0;padding:0;background-color:#f5f0e7;color:#22312c;font-family:-apple-system,BlinkMacSystemFont,'PingFang SC','Hiragino Sans GB','Microsoft YaHei','Segoe UI',sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f5f0e7;padding:28px 14px;">
    <tr>
      <td align="center">
        <table role="presentation" width="620" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:620px;">
          <tr>
            <td style="padding:26px 26px 22px 26px;background:#22312c;color:#f5f0e7;border-radius:14px 14px 0 0;">
              <p style="margin:0 0 8px 0;font-size:11px;font-weight:700;letter-spacing:0.14em;color:#e0b49f;text-transform:uppercase;">${escapeHtml(siteBrand || "MYANIMELIFE")} &middot; WATCHING DIGEST</p>
              <h1 style="margin:0 0 8px 0;font-size:24px;line-height:1.3;font-weight:700;color:#fffdf9;">${escapeHtml(heading)}</h1>
              <p style="margin:0;font-size:13px;line-height:1.6;color:#d2dcd7;">${escapeHtml(siteTitle)} &middot; 共巡检 ${totalWatchingCount} 部在追番剧${checkedDateKey ? ` &middot; ${escapeHtml(checkedDateKey)}` : ""}</p>
            </td>
          </tr>
          <tr>
            <td style="padding:14px 26px;background:#fffdf9;border-left:1px solid #e6dccd;border-right:1px solid #e6dccd;border-bottom:1px solid #e6dccd;border-radius:0 0 14px 14px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td width="33%" style="padding:4px 0;">
                    <span style="display:block;font-size:11px;color:#68756f;">${escapeHtml(summaryStats[0].label)}</span>
                    <strong style="font-size:20px;color:${summaryStats[0].color};">${escapeHtml(summaryStats[0].value)}</strong>
                  </td>
                  <td width="33%" style="padding:4px 0;border-left:1px solid #ece3d5;padding-left:14px;">
                    <span style="display:block;font-size:11px;color:#68756f;">${escapeHtml(summaryStats[1].label)}</span>
                    <strong style="font-size:20px;color:${summaryStats[1].color};">${escapeHtml(summaryStats[1].value)}</strong>
                  </td>
                  <td width="34%" style="padding:4px 0;border-left:1px solid #ece3d5;padding-left:14px;">
                    <span style="display:block;font-size:11px;color:#68756f;">${escapeHtml(summaryStats[2].label)}</span>
                    <strong style="font-size:20px;color:${summaryStats[2].color};">${escapeHtml(summaryStats[2].value)}</strong>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:18px 0 4px 0;">
              ${cardsHtml}
              ${caughtUpHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:14px 4px 8px 4px;text-align:center;">
              ${footerActions.join("")}
              <p style="margin:10px 0 0 0;font-size:12px;line-height:1.6;color:#68756f;">当前规则：${escapeHtml(describeTriggerRule(normalized))} &middot; ${escapeHtml(describeSchedule(normalized))}</p>
              <p style="margin:4px 0 0 0;font-size:11px;line-height:1.5;color:#86918c;">此邮件由 GitHub Actions 自动生成并发送，可在管理页「站点设置 → 追番提醒」中随时调整或关闭。</p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>
`;
}

export function renderWatchingEmailText({
  siteTitle = "我的番剧档案",
  siteBaseUrl = "",
  settings,
  items = [],
  caughtUpItems = [],
  checkedDateKey = "",
  totalWatchingCount = items.length + caughtUpItems.length,
}) {
  const normalized = normalizeWatchingNotificationsConfig(settings);
  const sorted = sortReminderItems(items);
  const sortedCaughtUp = sortCaughtUpItems(caughtUpItems);
  const isAllMode = isAllDigestMode(sorted, normalized);
  const { watchableCount, totalBacklog, freshCount } = summarizeAllDigest(sorted);
  const overviewLine = isAllMode
    ? watchableCount > 0
      ? `共巡检 ${totalWatchingCount} 部在追番剧，当前 ${watchableCount} 部可看（累计 ${totalBacklog} 集${freshCount > 0 ? `，其中 ${freshCount} 部有新更` : ""}）。`
      : `共巡检 ${totalWatchingCount} 部在追番剧，当前均已追平（可看 0 集）。`
    : `共巡检 ${totalWatchingCount} 部在追番剧，本次命中 ${sorted.length} 部。`;
  const lines = [
    `${siteTitle} - ${isAllMode ? "追番进度汇报" : "追番提醒"}${checkedDateKey ? `（${checkedDateKey}）` : ""}`,
    overviewLine,
    "",
  ];
  for (const item of sorted) {
    lines.push(`- ${item.title} [${item.reasons.join(" / ")}]`);
    lines.push(`  进度：${progressSummaryText(item, { includeBacklog: isAllMode })}`);
    const latestText = formatLatestEpisodeText(item.latestEpisode);
    if (latestText) {
      lines.push(`  最新：${latestText}`);
    }
    if (item.rating !== null) {
      lines.push(`  暂评：${item.rating.toFixed(1)}`);
    }
    if (item.detailUrl) {
      lines.push(`  详情：${item.detailUrl}`);
    }
    if (item.bangumiUrl) {
      lines.push(`  Bangumi：${item.bangumiUrl}`);
    }
    lines.push("");
  }
  if (sortedCaughtUp.length) {
    lines.push(`已追平 / 暂未开播（${sortedCaughtUp.length} 部）：`);
    for (const item of sortedCaughtUp) {
      lines.push(`- ${item.title}（${progressSummaryText(item, { includeBacklog: true })}）`);
    }
    lines.push("");
  }
  lines.push(`当前规则：${describeTriggerRule(normalized)} · ${describeSchedule(normalized)}`);
  if (siteBaseUrl) {
    lines.push(`在追清单：${siteBaseUrl}watching/`);
    lines.push(`管理设置：${siteBaseUrl}admin/`);
  }
  return `${lines.join("\n").trim()}\n`;
}

export function renderWatchingIssueMarkdown({
  ownerLogin = "",
  siteTitle = "我的番剧档案",
  siteBaseUrl = "",
  settings,
  items = [],
  caughtUpItems = [],
  checkedDateKey = "",
  totalWatchingCount = items.length + caughtUpItems.length,
}) {
  const normalized = normalizeWatchingNotificationsConfig(settings);
  const sorted = sortReminderItems(items);
  const sortedCaughtUp = sortCaughtUpItems(caughtUpItems);
  const isAllMode = isAllDigestMode(sorted, normalized);
  const validOwner = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/u.test(
    cleanString(ownerLogin),
  )
    ? cleanString(ownerLogin)
    : "";
  const { watchableCount, totalBacklog, freshCount, completedCount } =
    summarizeAllDigest(sorted);
  const lines = [];
  if (validOwner) {
    lines.push(`@${validOwner}`, "");
  }
  const quoteLine = isAllMode
    ? `> **${siteTitle}** 巡检了 ${totalWatchingCount} 部在追番剧${checkedDateKey ? `（${checkedDateKey}）` : ""}，当前 **${watchableCount}** 部可看（累计 **${totalBacklog}** 集，本次新更 **${freshCount}** 部，已完结 **${completedCount}** 部）。`
    : `> **${siteTitle}** 巡检了 ${totalWatchingCount} 部在追番剧${checkedDateKey ? `（${checkedDateKey}）` : ""}，本次命中 **${sorted.length}** 部（已完结 **${completedCount}** 部）。`;
  lines.push(quoteLine, "");
  if (sorted.length) {
    if (normalized.includeCover) {
      lines.push("| 封面 | 番剧与状态 | 进度 | 链接 |");
      lines.push("| --- | --- | --- | --- |");
    } else {
      lines.push("| 番剧与状态 | 进度 | 链接 |");
      lines.push("| --- | --- | --- |");
    }
    for (const item of sorted) {
      const safeCover = normalized.includeCover ? safeHttpUrl(item.coverUrl) : "";
      const coverCell = safeCover
        ? `<img src="${escapeHtml(safeCover)}" width="72" alt="${escapeHtml(item.title)}" />`
        : "—";
      const badges = [
        ...item.reasons.map((reason) => `\`${reason}\``),
        ...(item.isPlanToWatch ? ["`待看`"] : []),
        ...(item.rating !== null ? [`暂评 **${item.rating.toFixed(1)}**`] : []),
      ].join(" ");
      const latest = formatLatestEpisodeText(item.latestEpisode);
      const titleCell = [
        `**${escapeMarkdownTableCell(item.title)}**`,
        escapeMarkdownTableCell(badges),
        latest ? `最新：${escapeMarkdownTableCell(latest)}` : "",
      ]
        .filter(Boolean)
        .join("<br />");
      const progressCell = escapeMarkdownTableCell(
        progressSummaryText(item, { includeBacklog: isAllMode }),
      );
      const linkParts = [];
      if (safeHttpUrl(item.detailUrl)) {
        linkParts.push(`[在追详情](${item.detailUrl})`);
      }
      if (safeHttpUrl(item.bangumiUrl)) {
        linkParts.push(`[Bangumi](${item.bangumiUrl})`);
      }
      const linksCell = linkParts.join("<br />") || "—";
      lines.push(
        normalized.includeCover
          ? `| ${coverCell} | ${titleCell} | ${progressCell} | ${linksCell} |`
          : `| ${titleCell} | ${progressCell} | ${linksCell} |`,
      );
    }
    lines.push("");
  } else if (isAllMode) {
    lines.push("当前在追番剧均已追平或暂未开播（可看 0 集）。", "");
  }
  if (sortedCaughtUp.length) {
    lines.push(`### 已追平 / 暂未开播（${sortedCaughtUp.length} 部）`, "");
    for (const item of sortedCaughtUp) {
      const primaryLink = safeHttpUrl(item.detailUrl || item.bangumiUrl);
      const label = primaryLink ? `[${item.title}](${primaryLink})` : `**${item.title}**`;
      lines.push(`- ${label}：${progressSummaryText(item, { includeBacklog: true })}`);
    }
    lines.push("");
  }
  const footerLinks = [];
  if (safeHttpUrl(siteBaseUrl ? `${siteBaseUrl}watching/` : "")) {
    footerLinks.push(`[打开在追清单](${siteBaseUrl}watching/)`);
  }
  if (safeHttpUrl(siteBaseUrl ? `${siteBaseUrl}admin/` : "")) {
    footerLinks.push(`[管理页归档 / 调整规则](${siteBaseUrl}admin/)`);
  }
  lines.push(
    `当前规则：${describeTriggerRule(normalized)} · ${describeSchedule(normalized)}${footerLinks.length ? ` · ${footerLinks.join(" · ")}` : ""}`,
  );
  return `${lines.join("\n").trim()}\n`;
}
