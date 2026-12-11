export const WATCH_MODES = {
  ARCHIVED: "archived",
  WATCHING: "watching",
};

export const MAX_WATCHED_EPISODE = 9999;

const DAY_MS = 24 * 60 * 60 * 1000;
const RECENT_AIRING_WINDOW_DAYS = 140;
const ACTIVE_BROADCAST_WINDOW_DAYS = 400;
const UPCOMING_WINDOW_DAYS = 60;

function cleanString(value) {
  return String(value ?? "").trim();
}

function parseDateMs(value) {
  const text = cleanString(value);
  if (!text) {
    return null;
  }
  const timestamp = Date.parse(text);
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function normalizeWatchMode(value, fallback = null) {
  return value === WATCH_MODES.WATCHING || value === WATCH_MODES.ARCHIVED
    ? value
    : fallback;
}

export function isActiveRecord(record) {
  return Boolean(record && !cleanString(record.deletedAt));
}

export function hasNumericRating(record) {
  const rating = record?.rating;
  if (rating === null || rating === undefined || cleanString(rating) === "") {
    return false;
  }
  const numeric = Number(rating);
  return Number.isFinite(numeric) && numeric >= 0 && numeric <= 10;
}

export function sanitizeWatchedEpisode(value, fallback = null) {
  if (value === null || value === undefined || cleanString(value) === "") {
    return fallback;
  }
  const numeric = Number(value);
  if (
    !Number.isInteger(numeric) ||
    numeric < 0 ||
    numeric > MAX_WATCHED_EPISODE
  ) {
    return fallback;
  }
  return numeric;
}

export function parseWatchedEpisodeInput(value) {
  if (value === null || value === undefined || cleanString(value) === "") {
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

export function formatWatchedEpisode(value) {
  const episode = sanitizeWatchedEpisode(value);
  if (episode === null) {
    return "未记录";
  }
  if (episode === 0) {
    return "尚未开看";
  }
  return `第 ${episode} 集`;
}

export function inferWatchMode(item, options = {}) {
  if (!item || typeof item !== "object") {
    return {
      mode: WATCH_MODES.ARCHIVED,
      reason: "默认按追完归档处理",
    };
  }

  const nowDate =
    options.now instanceof Date
      ? options.now
      : new Date(options.now ?? Date.now());
  const nowMs = Number.isFinite(nowDate.getTime())
    ? nowDate.getTime()
    : Date.now();
  const type = cleanString(item.type).toLocaleLowerCase();
  const beginMs = parseDateMs(item.begin ?? item.season?.begin);
  const endMs = parseDateMs(item.end ?? item.season?.end);
  const hasBroadcast = Boolean(cleanString(item.broadcast));

  if (type === "movie") {
    if (beginMs !== null && beginMs > nowMs && (beginMs - nowMs) / DAY_MS <= UPCOMING_WINDOW_DAYS) {
      return {
        mode: WATCH_MODES.WATCHING,
        reason: "即将上映新片",
      };
    }
    return {
      mode: WATCH_MODES.ARCHIVED,
      reason: "剧场版默认按归档处理",
    };
  }

  if (endMs !== null) {
    if (endMs < nowMs) {
      return {
        mode: WATCH_MODES.ARCHIVED,
        reason: "索引显示已完结",
      };
    }
    if (beginMs === null || beginMs <= nowMs) {
      return {
        mode: WATCH_MODES.WATCHING,
        reason: "索引显示正在连载",
      };
    }
    if ((beginMs - nowMs) / DAY_MS <= UPCOMING_WINDOW_DAYS) {
      return {
        mode: WATCH_MODES.WATCHING,
        reason: "即将开播新番",
      };
    }
    return {
      mode: WATCH_MODES.ARCHIVED,
      reason: "尚未进入当季开播窗口",
    };
  }

  if (beginMs !== null) {
    const ageDays = (nowMs - beginMs) / DAY_MS;
    if (ageDays < 0 && Math.abs(ageDays) <= UPCOMING_WINDOW_DAYS) {
      return {
        mode: WATCH_MODES.WATCHING,
        reason: "即将开播新番",
      };
    }
    if (ageDays >= 0 && ageDays <= RECENT_AIRING_WINDOW_DAYS) {
      return {
        mode: WATCH_MODES.WATCHING,
        reason: "近期开播新番",
      };
    }
    if (hasBroadcast && ageDays > RECENT_AIRING_WINDOW_DAYS && ageDays <= ACTIVE_BROADCAST_WINDOW_DAYS) {
      return {
        mode: WATCH_MODES.WATCHING,
        reason: "索引显示近期连载中",
      };
    }
    return {
      mode: WATCH_MODES.ARCHIVED,
      reason: "非近期新番，默认归档",
    };
  }

  const year = Number(item.year ?? item.season?.year);
  if (Number.isInteger(year) && year >= 1900 && year <= 2200) {
    const currentYear = new Date(nowMs).getUTCFullYear();
    if (year >= currentYear) {
      return {
        mode: WATCH_MODES.WATCHING,
        reason: "当年作品，默认在追",
      };
    }
    return {
      mode: WATCH_MODES.ARCHIVED,
      reason: "往年作品，默认归档",
    };
  }

  return {
    mode: WATCH_MODES.ARCHIVED,
    reason: "缺少开播日期，默认归档",
  };
}
