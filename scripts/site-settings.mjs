import {
  DEFAULT_MANGA_PROMPT_CONFIG,
  normalizeMangaPromptConfig,
} from "./manga-source-data.mjs";

export { DEFAULT_MANGA_PROMPT_CONFIG, normalizeMangaPromptConfig };
export const DISPLAY_TEMPLATE_IDS = ["default", "compact", "spotlight"];
export const SHARE_TEMPLATE_IDS = DISPLAY_TEMPLATE_IDS;
export const SHARE_ACCENT_IDS = ["coral", "teal", "blue", "amber"];
export const TAG_RADAR_MODES = ["auto", "manual"];
export const WATCHING_NOTIFICATION_CHANNELS = ["smtp", "resend", "issue"];
export const WATCHING_NOTIFICATION_FREQUENCIES = ["weekly", "daily"];
export const WATCHING_NOTIFICATION_TRIGGER_MODES = [
  "completed",
  "all",
  "backlog",
  "completed-or-backlog",
  "aired",
  "completed-or-aired",
];
export const WATCHING_NOTIFICATION_TIMEZONES = [
  "Asia/Shanghai",
  "Asia/Hong_Kong",
  "Asia/Taipei",
  "Asia/Tokyo",
  "Asia/Singapore",
  "UTC",
  "America/Los_Angeles",
  "America/New_York",
  "Europe/London",
];

export const SHARE_ACCENTS = {
  coral: {
    accent: "#cf6247",
    accentDark: "#8f3f2c",
    ink: "#22312c",
    muted: "#68756f",
    paper: "#f5f0e7",
    soft: "#e8ded1",
  },
  teal: {
    accent: "#2f756d",
    accentDark: "#1f504b",
    ink: "#17312e",
    muted: "#647a75",
    paper: "#edf4ef",
    soft: "#d9e7df",
  },
  blue: {
    accent: "#456f9d",
    accentDark: "#2e4d70",
    ink: "#1d2b39",
    muted: "#68798a",
    paper: "#f1f2ef",
    soft: "#dfe5e8",
  },
  amber: {
    accent: "#b4782f",
    accentDark: "#7e511e",
    ink: "#2e2b23",
    muted: "#78705f",
    paper: "#f6f1e5",
    soft: "#eadfca",
  },
};

function cleanString(value) {
  return String(value ?? "").trim();
}

function normalizeNameList(value, maximumItems = 48, maximumLength = 40) {
  const candidates = Array.isArray(value)
    ? value
    : typeof value === "string"
      ? value.split(/[\n,，、]+/u)
      : [];
  const seen = new Set();
  const result = [];
  for (const candidate of candidates) {
    const name = cleanString(candidate)
      .replace(/\s+/gu, " ")
      .slice(0, maximumLength);
    const key = name.toLocaleLowerCase("zh-CN");
    if (!name || seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(name);
    if (result.length >= maximumItems) {
      break;
    }
  }
  return result;
}

function normalizeAliasGroups(value) {
  const groups = Array.isArray(value) ? value : [];
  return groups
    .map((group) => {
      const names = normalizeNameList(
        Array.isArray(group)
          ? group
          : cleanString(group).split(/[=＝/]+/u),
        12,
        30,
      );
      return names.length >= 2 ? names : null;
    })
    .filter(Boolean)
    .slice(0, 20);
}

function requireChoice(value, choices, label) {
  const candidate = cleanString(value);
  if (!choices.includes(candidate)) {
    throw new Error(`${label}不在支持范围内`);
  }
  return candidate;
}

function requireText(value, label, maximumLength, fallback = "") {
  const candidate = cleanString(value ?? fallback);
  if (!candidate) {
    throw new Error(`${label}不能为空`);
  }
  if ([...candidate].length > maximumLength) {
    throw new Error(`${label}不能超过 ${maximumLength} 个字符`);
  }
  return candidate;
}

export function normalizeShareConfig(value, displayTemplate = "default") {
  const share = value && typeof value === "object" ? value : {};
  const requestedTemplate = cleanString(share.template);
  const template = SHARE_TEMPLATE_IDS.includes(requestedTemplate)
    ? requestedTemplate
    : "default";
  const accent = SHARE_ACCENT_IDS.includes(cleanString(share.accent))
    ? cleanString(share.accent)
    : "coral";
  return {
    template,
    resolvedTemplate: template,
    accent,
  };
}

export function normalizeTagRadarConfig(value) {
  const radar = value && typeof value === "object" ? value : {};
  const requestedMaxAxes = Number(radar.maxAxes);
  return {
    enabled: radar.enabled === undefined ? true : Boolean(radar.enabled),
    mode: TAG_RADAR_MODES.includes(cleanString(radar.mode))
      ? cleanString(radar.mode)
      : "auto",
    maxAxes:
      Number.isInteger(requestedMaxAxes) &&
      requestedMaxAxes >= 3 &&
      requestedMaxAxes <= 12
        ? requestedMaxAxes
        : 8,
    axes: normalizeNameList(radar.axes, 12, 40),
    excludedTags: normalizeNameList(radar.excludedTags, 60, 40),
    aliasGroups: normalizeAliasGroups(radar.aliasGroups),
  };
}

function isValidTimeZone(value) {
  const candidate = cleanString(value);
  if (!candidate || candidate.length > 64) {
    return false;
  }
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: candidate });
    return true;
  } catch {
    return false;
  }
}

function normalizeOptionalSiteUrl(value, { strict = false } = {}) {
  const candidate = cleanString(value);
  if (!candidate) {
    return "";
  }
  if (candidate.length > 240) {
    if (strict) {
      throw new Error("站点访问地址不能超过 240 个字符");
    }
    return "";
  }
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
      throw new Error("invalid protocol");
    }
    parsed.hash = "";
    parsed.search = "";
    return parsed.href.replace(/\/+$/u, "");
  } catch {
    if (strict) {
      throw new Error("站点访问地址需要是有效的 http:// 或 https:// 链接");
    }
    return "";
  }
}

function requireIntegerInRange(value, min, max, label, fallback) {
  const raw = value === undefined || value === null || value === "" ? fallback : value;
  const parsed = Number(raw);
  if (!Number.isInteger(parsed) || parsed < min || parsed > max) {
    throw new Error(`${label}必须是 ${min} 到 ${max} 之间的整数`);
  }
  return parsed;
}

export function normalizeWatchingNotificationsConfig(value) {
  const input = value && typeof value === "object" ? value : {};
  const channel = WATCHING_NOTIFICATION_CHANNELS.includes(cleanString(input.channel))
    ? cleanString(input.channel)
    : "smtp";
  const frequency = WATCHING_NOTIFICATION_FREQUENCIES.includes(
    cleanString(input.frequency),
  )
    ? cleanString(input.frequency)
    : "weekly";
  const rawWeekday = Number(input.weekday);
  const weekday =
    Number.isInteger(rawWeekday) && rawWeekday >= 0 && rawWeekday <= 6
      ? rawWeekday
      : 0;
  const rawHour = Number(input.hour);
  const hour =
    Number.isInteger(rawHour) && rawHour >= 0 && rawHour <= 23 ? rawHour : 20;
  const timezone = isValidTimeZone(input.timezone)
    ? cleanString(input.timezone)
    : "Asia/Shanghai";
  const triggerMode = WATCHING_NOTIFICATION_TRIGGER_MODES.includes(
    cleanString(input.triggerMode),
  )
    ? cleanString(input.triggerMode)
    : "completed";
  const rawBacklog = Number(input.backlogThreshold);
  const backlogThreshold =
    Number.isInteger(rawBacklog) && rawBacklog >= 1 && rawBacklog <= 200
      ? rawBacklog
      : 4;
  const rawAired = Number(input.airedThreshold);
  const airedThreshold =
    Number.isInteger(rawAired) && rawAired >= 1 && rawAired <= 500
      ? rawAired
      : 12;
  return {
    enabled: Boolean(input.enabled),
    channel,
    frequency,
    weekday,
    hour,
    timezone,
    triggerMode,
    backlogThreshold,
    airedThreshold,
    includePlanToWatch: Boolean(input.includePlanToWatch),
    includeCover: input.includeCover === undefined ? true : Boolean(input.includeCover),
    siteUrl: normalizeOptionalSiteUrl(input.siteUrl, { strict: false }),
  };
}

function validateWatchingNotificationsInput(input, current) {
  const base = normalizeWatchingNotificationsConfig(current);
  if (!input || typeof input !== "object") {
    return base;
  }
  const channel = requireChoice(
    input.channel ?? base.channel,
    WATCHING_NOTIFICATION_CHANNELS,
    "提醒方式",
  );
  const frequency = requireChoice(
    input.frequency ?? base.frequency,
    WATCHING_NOTIFICATION_FREQUENCIES,
    "检查频率",
  );
  const weekday = requireIntegerInRange(
    input.weekday,
    0,
    6,
    "触发星期",
    base.weekday,
  );
  const hour = requireIntegerInRange(
    input.hour,
    0,
    23,
    "触发小时",
    base.hour,
  );
  const timezoneCandidate = cleanString(input.timezone ?? base.timezone);
  if (!isValidTimeZone(timezoneCandidate)) {
    throw new Error("提醒时区无效");
  }
  const triggerMode = requireChoice(
    input.triggerMode ?? base.triggerMode,
    WATCHING_NOTIFICATION_TRIGGER_MODES,
    "触发条件",
  );
  const backlogThreshold = requireIntegerInRange(
    input.backlogThreshold,
    1,
    200,
    "未看积压阈值",
    base.backlogThreshold,
  );
  const airedThreshold = requireIntegerInRange(
    input.airedThreshold,
    1,
    500,
    "已播集数阈值",
    base.airedThreshold,
  );
  const siteUrl =
    input.siteUrl === undefined
      ? base.siteUrl
      : normalizeOptionalSiteUrl(input.siteUrl, { strict: true });
  return {
    enabled: input.enabled === undefined ? base.enabled : Boolean(input.enabled),
    channel,
    frequency,
    weekday,
    hour,
    timezone: timezoneCandidate,
    triggerMode,
    backlogThreshold,
    airedThreshold,
    includePlanToWatch:
      input.includePlanToWatch === undefined
        ? base.includePlanToWatch
        : Boolean(input.includePlanToWatch),
    includeCover:
      input.includeCover === undefined
        ? base.includeCover
        : Boolean(input.includeCover),
    siteUrl,
  };
}

function parseOptionalBooleanOverride(value, label) {
  if (value === undefined || value === null || value === "") {
    return undefined;
  }
  if (typeof value === "boolean") {
    return value;
  }
  const text = cleanString(value).toLowerCase();
  if (text === "true" || text === "1" || text === "yes" || text === "on") {
    return true;
  }
  if (text === "false" || text === "0" || text === "no" || text === "off") {
    return false;
  }
  throw new Error(`${label}必须是 true 或 false`);
}

export function resolveWatchingNotificationOverrides(current, overrides = {}) {
  const base = normalizeWatchingNotificationsConfig(current);
  if (!overrides || typeof overrides !== "object") {
    return base;
  }
  const patch = {};
  const channel = cleanString(overrides.channel);
  if (channel) {
    patch.channel = channel;
  }
  const triggerMode = cleanString(overrides.triggerMode);
  if (triggerMode) {
    patch.triggerMode = triggerMode;
  }
  if (
    overrides.backlogThreshold !== undefined &&
    overrides.backlogThreshold !== null &&
    String(overrides.backlogThreshold).trim() !== ""
  ) {
    patch.backlogThreshold = Number(overrides.backlogThreshold);
  }
  if (
    overrides.airedThreshold !== undefined &&
    overrides.airedThreshold !== null &&
    String(overrides.airedThreshold).trim() !== ""
  ) {
    patch.airedThreshold = Number(overrides.airedThreshold);
  }
  const includePlanToWatch = parseOptionalBooleanOverride(
    overrides.includePlanToWatch,
    "待看开关",
  );
  if (includePlanToWatch !== undefined) {
    patch.includePlanToWatch = includePlanToWatch;
  }
  const includeCover = parseOptionalBooleanOverride(
    overrides.includeCover,
    "封面图开关",
  );
  if (includeCover !== undefined) {
    patch.includeCover = includeCover;
  }
  const siteUrl = cleanString(overrides.siteUrl);
  if (siteUrl) {
    patch.siteUrl = siteUrl;
  }
  return validateWatchingNotificationsInput(patch, base);
}

export function siteSettingsPayload(config) {
  return {
    site: {
      title: config.site.title,
      brand: config.site.brand ?? "",
      description: config.site.description,
      footer: config.site.footer ?? "",
    },
    template: config.template,
    share: normalizeShareConfig(config.share, config.template),
    insights: {
      tagRadar: normalizeTagRadarConfig(config.insights?.tagRadar),
    },
    notifications: {
      watching: normalizeWatchingNotificationsConfig(config.notifications?.watching),
    },
    mangaPrompt: normalizeMangaPromptConfig(config.mangaPrompt),
  };
}

export function applySiteSettings(config, input) {
  if (!config || typeof config !== "object") {
    throw new Error("当前站点配置无效");
  }
  if (!input || typeof input !== "object") {
    throw new Error("站点设置内容无效");
  }
  const siteInput = input.site && typeof input.site === "object" ? input.site : {};
  const currentSite = config.site ?? {};
  const template = requireChoice(
    input.template ?? config.template,
    DISPLAY_TEMPLATE_IDS,
    "展示模板",
  );
  const shareInput =
    input.share && typeof input.share === "object" ? input.share : config.share ?? {};
  const share = {
    template: requireChoice(
      shareInput.template === "auto"
        ? "default"
        : shareInput.template ?? "default",
      SHARE_TEMPLATE_IDS,
      "分享模板",
    ),
    accent: requireChoice(
      shareInput.accent ?? "coral",
      SHARE_ACCENT_IDS,
      "分享配色",
    ),
  };
  const insightsInput =
    input.insights && typeof input.insights === "object"
      ? input.insights
      : {};
  const tagRadar = normalizeTagRadarConfig(
    insightsInput.tagRadar ?? config.insights?.tagRadar,
  );
  const notificationsInput =
    input.notifications && typeof input.notifications === "object"
      ? input.notifications
      : {};
  const watchingNotifications = validateWatchingNotificationsInput(
    notificationsInput.watching,
    config.notifications?.watching,
  );
  const mangaPrompt =
    input.mangaPrompt === undefined
      ? normalizeMangaPromptConfig(config.mangaPrompt)
      : normalizeMangaPromptConfig(
          {
            ...normalizeMangaPromptConfig(config.mangaPrompt),
            ...(input.mangaPrompt && typeof input.mangaPrompt === "object"
              ? input.mangaPrompt
              : {}),
          },
          { strict: true },
        );

  const next = {
    ...config,
    site: {
      ...currentSite,
      title: requireText(
        siteInput.title,
        "站点标题",
        80,
        currentSite.title,
      ),
      brand: requireText(
        siteInput.brand,
        "站点标识",
        40,
        currentSite.brand ?? "ANIME LEDGER",
      ),
      description: requireText(
        siteInput.description,
        "站点简介",
        240,
        currentSite.description,
      ),
      footer: cleanString(siteInput.footer ?? currentSite.footer),
    },
    template,
    share,
    insights: {
      ...(config.insights ?? {}),
      tagRadar,
    },
    notifications: {
      ...(config.notifications ?? {}),
      watching: watchingNotifications,
    },
    mangaPrompt,
  };
  return next;
}
