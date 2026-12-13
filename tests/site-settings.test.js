import test from "node:test";
import assert from "node:assert/strict";
import {
  applySiteSettings,
  normalizeShareConfig,
  resolveWatchingNotificationOverrides,
  siteSettingsPayload,
} from "../scripts/site-settings.mjs";

const config = {
  site: {
    title: "我的番剧档案",
    brand: "ANIME LEDGER",
    description: "私人记录",
    language: "zh-CN",
    footer: "MyAnimeLife",
  },
  repository: { slug: "example/anime", branch: "main" },
  template: "default",
  share: { template: "default", accent: "coral" },
  dataFile: "data/anime.jsonl",
  indexFile: "data/anime-index.jsonl",
  backupDirectory: "data/backups",
  backupLimit: 5,
  outputDirectory: "dist",
};

test("normalizes share styles to an explicit template", () => {
  assert.deepEqual(normalizeShareConfig({ template: "auto", accent: "teal" }, "spotlight"), {
    template: "default",
    resolvedTemplate: "default",
    accent: "teal",
  });
  assert.equal(
    normalizeShareConfig({ template: "compact", accent: "blue" }, "default")
      .resolvedTemplate,
    "compact",
  );
});

test("updates presentation settings without touching repository or data paths", () => {
  const next = applySiteSettings(config, {
    site: {
      title: "动画日记",
      brand: "A LOG",
      description: "按季度整理的观看记录",
      footer: "由 MyAnimeLife 构建",
    },
    template: "spotlight",
    share: { template: "compact", accent: "amber" },
  });

  assert.equal(next.template, "spotlight");
  assert.deepEqual(next.share, { template: "compact", accent: "amber" });
  assert.equal(next.site.title, "动画日记");
  assert.equal(next.site.language, "zh-CN");
  assert.deepEqual(next.repository, config.repository);
  assert.equal(next.dataFile, config.dataFile);
  assert.deepEqual(siteSettingsPayload(next), {
    site: {
      title: "动画日记",
      brand: "A LOG",
      description: "按季度整理的观看记录",
      footer: "由 MyAnimeLife 构建",
    },
    template: "spotlight",
    share: {
      template: "compact",
      resolvedTemplate: "compact",
      accent: "amber",
    },
    insights: {
      tagRadar: {
        enabled: true,
        mode: "auto",
        maxAxes: 8,
        axes: [],
        excludedTags: [],
        aliasGroups: [],
      },
    },
    notifications: {
      watching: {
        enabled: false,
        channel: "smtp",
        frequency: "weekly",
        weekday: 0,
        hour: 20,
        timezone: "Asia/Shanghai",
        triggerMode: "completed",
        backlogThreshold: 4,
        airedThreshold: 12,
        includePlanToWatch: false,
        includeCover: true,
        siteUrl: "",
      },
    },
    mangaPrompt: {
      noSpoilers: true,
      includeDifferences: true,
      includeLatestGap: true,
      includeSourceMeta: true,
      extraInstruction: "",
      watchingTemplate: "",
      completedTemplate: "",
      planToWatchTemplate: "",
    },
  });
});

test("normalizes custom tag radar axes, exclusions, and aliases", () => {
  const next = applySiteSettings(config, {
    insights: {
      tagRadar: {
        enabled: true,
        mode: "manual",
        maxAxes: "6",
        axes: ["科幻", "奇幻", "悬疑", "科幻"],
        excludedTags: ["短片", "TV"],
        aliasGroups: [
          ["漫改", "漫画改"],
          "轻改=轻小说改",
          ["只有一个标签"],
        ],
      },
    },
  });

  assert.deepEqual(next.insights.tagRadar, {
    enabled: true,
    mode: "manual",
    maxAxes: 6,
    axes: ["科幻", "奇幻", "悬疑"],
    excludedTags: ["短片", "TV"],
    aliasGroups: [
      ["漫改", "漫画改"],
      ["轻改", "轻小说改"],
    ],
  });
  assert.deepEqual(siteSettingsPayload(next).insights.tagRadar, next.insights.tagRadar);
});

test("rejects unsupported templates and accents", () => {
  assert.throws(
    () => applySiteSettings(config, { template: "unknown" }),
    /展示模板不在支持范围内/u,
  );
  assert.throws(
    () =>
      applySiteSettings(config, {
        share: { template: "default", accent: "pink" },
      }),
    /分享配色不在支持范围内/u,
  );
});

test("normalizes and validates watching notification settings", () => {
  const next = applySiteSettings(config, {
    notifications: {
      watching: {
        enabled: true,
        channel: "issue",
        frequency: "daily",
        weekday: "5",
        hour: "21",
        timezone: "Asia/Tokyo",
        triggerMode: "completed-or-backlog",
        backlogThreshold: "6",
        airedThreshold: "10",
        includePlanToWatch: true,
        includeCover: false,
        siteUrl: "https://example.github.io/anime///",
      },
    },
  });

  assert.deepEqual(next.notifications.watching, {
    enabled: true,
    channel: "issue",
    frequency: "daily",
    weekday: 5,
    hour: 21,
    timezone: "Asia/Tokyo",
    triggerMode: "completed-or-backlog",
    backlogThreshold: 6,
    airedThreshold: 10,
    includePlanToWatch: true,
    includeCover: false,
    siteUrl: "https://example.github.io/anime",
  });
  const allMode = applySiteSettings(config, {
    notifications: { watching: { triggerMode: "all" } },
  });
  assert.equal(allMode.notifications.watching.triggerMode, "all");
  const overridden = resolveWatchingNotificationOverrides(next.notifications.watching, {
    channel: "smtp",
    triggerMode: "all",
    includePlanToWatch: "false",
    includeCover: "true",
    backlogThreshold: "",
  });
  assert.equal(overridden.channel, "smtp");
  assert.equal(overridden.triggerMode, "all");
  assert.equal(overridden.includePlanToWatch, false);
  assert.equal(overridden.includeCover, true);
  assert.equal(overridden.backlogThreshold, 6);
  assert.throws(
    () => resolveWatchingNotificationOverrides({}, { triggerMode: "invalid-mode" }),
    /触发条件不在支持范围内/u,
  );
  assert.throws(
    () =>
      applySiteSettings(config, {
        notifications: { watching: { channel: "sms" } },
      }),
    /提醒方式不在支持范围内/u,
  );
  assert.throws(
    () =>
      applySiteSettings(config, {
        notifications: { watching: { hour: 25 } },
      }),
    /触发小时/u,
  );
  assert.throws(
    () =>
      applySiteSettings(config, {
        notifications: { watching: { siteUrl: "javascript:alert(1)" } },
      }),
    /站点访问地址/u,
  );
});

test("normalizes and validates manga prompt settings", () => {
  const next = applySiteSettings(config, {
    mangaPrompt: {
      noSpoilers: false,
      includeDifferences: true,
      includeLatestGap: false,
      includeSourceMeta: true,
      extraInstruction: "  请附带单行本卷号  ",
      watchingTemplate: "看到{progress}",
    },
  });
  assert.deepEqual(next.mangaPrompt, {
    noSpoilers: false,
    includeDifferences: true,
    includeLatestGap: false,
    includeSourceMeta: true,
    extraInstruction: "请附带单行本卷号",
    watchingTemplate: "看到{progress}",
    completedTemplate: "",
    planToWatchTemplate: "",
  });
  assert.throws(
    () =>
      applySiteSettings(config, {
        mangaPrompt: { extraInstruction: "a".repeat(401) },
      }),
    /不能超过 400 个字符/u,
  );
});
