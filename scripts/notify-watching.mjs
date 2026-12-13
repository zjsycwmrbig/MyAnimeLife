import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ANIME_JSONL_PATH, parseJsonl } from "./library-data.mjs";
import {
  WATCHING_JSONL_PATH,
  parseWatchingJsonl,
  recordIdentityTokens,
} from "./watching-data.mjs";
import {
  normalizeWatchingNotificationsConfig,
  resolveWatchingNotificationOverrides,
} from "./site-settings.mjs";
import { PROJECT_VERSION } from "./project-version.mjs";
import { sendSmtpMail } from "./smtp-client.mjs";
import {
  WATCHING_NOTIFY_STATE_PATH,
  buildReminderSubject,
  describeTriggerRule,
  evaluateScheduleDue,
  evaluateWatchingCandidate,
  extractBangumiSubjectProgress,
  pruneNotifyState,
  renderWatchingEmailHtml,
  renderWatchingEmailText,
  renderWatchingIssueMarkdown,
  resolveSiteBaseUrl,
  selectReminderBatch,
} from "./watching-reminders.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BANGUMI_USER_AGENT = `MyAnimeLife/${PROJECT_VERSION} (+https://github.com/zjsycwmrbig/MyAnimeLife)`;
const MAX_EPISODE_PAGES = 20;
const EPISODE_PAGE_LIMIT = 100;
const REQUEST_TIMEOUT_MS = 15000;
const SUBJECT_DELAY_MS = 300;

function envBool(value) {
  return /^(?:1|true|yes|on)$/iu.test(String(value ?? "").trim());
}

async function readOptionalText(relativePath) {
  try {
    return await fs.readFile(path.join(root, relativePath), "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

async function readOptionalJson(relativePath) {
  const text = await readOptionalText(relativePath);
  if (!text || !text.trim()) {
    return null;
  }
  return JSON.parse(text);
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function fetchBangumiJson(url) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(url, {
      headers: {
        Accept: "application/json",
        "User-Agent": BANGUMI_USER_AGENT,
      },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    return response.json();
  } finally {
    clearTimeout(timer);
  }
}

async function fetchBangumiProgress(subjectId, todayDateKey) {
  const encodedId = encodeURIComponent(subjectId);
  const subject = await fetchBangumiJson(
    `https://api.bgm.tv/v0/subjects/${encodedId}`,
  );
  const episodes = [];
  for (let page = 0; page < MAX_EPISODE_PAGES; page += 1) {
    const offset = page * EPISODE_PAGE_LIMIT;
    const payload = await fetchBangumiJson(
      `https://api.bgm.tv/v0/episodes?subject_id=${encodedId}&type=0&limit=${EPISODE_PAGE_LIMIT}&offset=${offset}`,
    );
    const batch = Array.isArray(payload?.data) ? payload.data : [];
    episodes.push(...batch);
    const total = Number(payload?.total) || 0;
    if (!batch.length || batch.length < EPISODE_PAGE_LIMIT || (total > 0 && offset + batch.length >= total)) {
      break;
    }
  }
  return extractBangumiSubjectProgress(subject, episodes, todayDateKey);
}

async function sendViaResend({ apiKey, from, to, subject, text, html }) {
  const key = String(apiKey ?? "").trim();
  if (!key) {
    throw new Error("缺少 RESEND_API_KEY Secret");
  }
  const recipients = String(to ?? "")
    .split(/[,;，；\n]+/u)
    .map((item) => item.trim())
    .filter(Boolean);
  if (!recipients.length) {
    throw new Error("缺少 NOTIFY_EMAIL_TO Secret");
  }
  const sender = String(from ?? "").trim() || "MyAnimeLife <onboarding@resend.dev>";
  const response = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      "User-Agent": BANGUMI_USER_AGENT,
    },
    body: JSON.stringify({
      from: sender,
      to: recipients,
      subject,
      html,
      text,
    }),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      `Resend 发送失败（HTTP ${response.status}）：${payload?.message || response.statusText}`,
    );
  }
  return payload;
}

async function sendViaGitHubIssue({ repository, token, title, body }) {
  const cleanRepo = String(repository ?? "").trim();
  const cleanToken = String(token ?? "").trim();
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/u.test(cleanRepo)) {
    throw new Error("缺少合法的 GITHUB_REPOSITORY 环境变量");
  }
  if (!cleanToken) {
    throw new Error("缺少 GITHUB_TOKEN，无法创建提醒 Issue");
  }
  const [owner, repo] = cleanRepo.split("/");
  const endpoint = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues`;
  const postIssue = async (includeLabel) =>
    fetch(endpoint, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cleanToken}`,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "Content-Type": "application/json",
        "User-Agent": BANGUMI_USER_AGENT,
      },
      body: JSON.stringify(
        includeLabel
          ? { title, body, labels: ["watching-reminder"] }
          : { title, body },
      ),
    });

  let response = await postIssue(true);
  if (response.status === 422 || response.status === 403) {
    response = await postIssue(false);
  }
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(
      `创建 GitHub Issue 失败（HTTP ${response.status}）：${payload?.message || response.statusText}`,
    );
  }
  return payload;
}

async function appendStepSummary(markdown) {
  const summaryPath = String(process.env.GITHUB_STEP_SUMMARY ?? "").trim();
  if (!summaryPath) {
    return;
  }
  await fs.appendFile(summaryPath, `${markdown.trim()}\n\n`, "utf8");
}

function parseCliArgs(argv) {
  return {
    force: argv.includes("--force") || envBool(process.env.NOTIFY_FORCE_SEND),
    dryRun: argv.includes("--dry-run") || envBool(process.env.NOTIFY_DRY_RUN),
  };
}

async function main() {
  const { force, dryRun } = parseCliArgs(process.argv.slice(2));
  const eventName = String(process.env.GITHUB_EVENT_NAME ?? "manual").trim();
  const isScheduled = eventName === "schedule";
  const now = new Date();
  const nowIso = now.toISOString();

  const config = await readOptionalJson("config/site.json");
  if (!config || typeof config !== "object") {
    throw new Error("未找到有效的 config/site.json");
  }
  const baseSettings = normalizeWatchingNotificationsConfig(
    config.notifications?.watching,
  );
  const settings = resolveWatchingNotificationOverrides(baseSettings, {
    channel: process.env.NOTIFY_CHANNEL_OVERRIDE,
    triggerMode: process.env.NOTIFY_TRIGGER_MODE_OVERRIDE,
    backlogThreshold: process.env.NOTIFY_BACKLOG_THRESHOLD_OVERRIDE,
    airedThreshold: process.env.NOTIFY_AIRED_THRESHOLD_OVERRIDE,
    includePlanToWatch: process.env.NOTIFY_INCLUDE_PLAN_TO_WATCH_OVERRIDE,
    includeCover: process.env.NOTIFY_INCLUDE_COVER_OVERRIDE,
    siteUrl: process.env.NOTIFY_SITE_URL_OVERRIDE,
  });

  const previousState =
    (await readOptionalJson(WATCHING_NOTIFY_STATE_PATH)) ?? {
      schemaVersion: 1,
      lastCheckedAt: null,
      lastCheckedSlot: "",
      lastNotifiedAt: null,
      subjects: {},
    };

  const schedule = evaluateScheduleDue(settings, previousState, now);
  if (isScheduled && !force && !schedule.due) {
    console.log(
      `跳过定时巡检（原因：${schedule.reason}，当前 ${schedule.parts.dateKey} ${String(schedule.parts.hour).padStart(2, "0")}:00 ${settings.timezone}）。`,
    );
    return;
  }

  const animeText = (await readOptionalText(config.dataFile || ANIME_JSONL_PATH)) ?? "";
  const watchingText =
    (await readOptionalText(config.watchingFile || WATCHING_JSONL_PATH)) ?? "";
  const archivedTokens = new Set();
  for (const record of parseJsonl(animeText, config.dataFile || ANIME_JSONL_PATH)) {
    if (!record.deletedAt) {
      for (const token of recordIdentityTokens(record)) {
        archivedTokens.add(token);
      }
    }
  }
  const activeWatching = parseWatchingJsonl(
    watchingText,
    config.watchingFile || WATCHING_JSONL_PATH,
  ).filter((entry) => {
    if (entry.deletedAt) {
      return false;
    }
    return !recordIdentityTokens(entry).some((token) => archivedTokens.has(token));
  });

  if (!activeWatching.length) {
    console.log("当前没有正在追看的番剧，无需发送提醒。");
    await appendStepSummary("### 追番提醒巡检\n\n当前没有正在追看的番剧，未发送提醒。");
    return;
  }

  const publicCatalog = await readOptionalJson("admin/bangumi-public-catalog.json");
  const catalogItems = publicCatalog?.items ?? {};
  const repositorySlug = String(
    process.env.GITHUB_REPOSITORY || config.repository?.slug || "",
  ).trim();
  const ownerLogin = repositorySlug.includes("/")
    ? repositorySlug.split("/")[0]
    : "";
  const siteBaseUrl = resolveSiteBaseUrl(settings, repositorySlug);
  const siteTitle = String(config.site?.title ?? "我的番剧档案").trim();
  const siteBrand = String(config.site?.brand ?? "ANIME LEDGER").trim();

  const evaluations = [];
  const activeSubjectIds = [];
  const skipped = [];
  const warnings = [];

  for (let index = 0; index < activeWatching.length; index += 1) {
    const entry = activeWatching[index];
    const subjectId = String(entry.externalIds?.bangumi ?? "").trim();
    if (!/^\d+$/u.test(subjectId)) {
      skipped.push(entry.title || entry.id);
      continue;
    }
    activeSubjectIds.push(subjectId);
    if (index > 0) {
      await sleep(SUBJECT_DELAY_MS);
    }
    try {
      const progress = await fetchBangumiProgress(
        subjectId,
        schedule.parts.dateKey,
      );
      const catalogRow = catalogItems[subjectId];
      const fallbackCoverUrl = Array.isArray(catalogRow)
        ? catalogRow[7]
        : catalogRow?.coverUrl ?? "";
      evaluations.push(
        evaluateWatchingCandidate(
          entry,
          progress,
          settings,
          previousState.subjects?.[subjectId] ?? null,
          {
            forceSend: force,
            siteBaseUrl,
            fallbackCoverUrl,
            nowIso,
          },
        ),
      );
    } catch (error) {
      warnings.push(`${entry.title}（bgm:${subjectId}）：${error.message}`);
      console.warn(`读取 Bangumi #${subjectId} 失败: ${error.message}`);
    }
  }

  const { items: toNotify, caughtUpItems, shouldSend } = selectReminderBatch(
    evaluations,
    settings,
    { forceSend: force },
  );
  const totalBacklog = toNotify.reduce((sum, item) => sum + item.backlog, 0);
  const extraLog =
    settings.triggerMode === "all"
      ? `（累计可看 ${totalBacklog} 集，已追平/未播 ${caughtUpItems.length} 部）`
      : "";
  console.log(
    `巡检完成（规则：${settings.triggerMode}，${describeTriggerRule(settings)}）：共 ${activeWatching.length} 部在追，成功查询 ${evaluations.length} 部，跳过无 Bangumi ID ${skipped.length} 部，命中提醒 ${toNotify.length} 部${extraLog}。`,
  );

  let deliveryNote = "未发送（本次无新增命中条目）";
  const nextEntries = {};
  for (const item of evaluations) {
    nextEntries[item.subjectId] = item.preservedState;
  }

  if (shouldSend) {
    const subject = buildReminderSubject(toNotify, siteTitle, settings);
    const html = renderWatchingEmailHtml({
      siteTitle,
      siteBrand,
      siteBaseUrl,
      settings,
      items: toNotify,
      caughtUpItems,
      checkedDateKey: schedule.parts.dateKey,
      totalWatchingCount: activeWatching.length,
    });
    const text = renderWatchingEmailText({
      siteTitle,
      siteBaseUrl,
      settings,
      items: toNotify,
      caughtUpItems,
      checkedDateKey: schedule.parts.dateKey,
      totalWatchingCount: activeWatching.length,
    });
    const previewFile = String(process.env.NOTIFY_PREVIEW_FILE ?? "").trim();
    if (previewFile) {
      await fs.writeFile(path.resolve(root, previewFile), html, "utf8");
      console.log(`已写入邮件预览：${previewFile}`);
    }

    if (dryRun) {
      deliveryNote = `演练模式（dry-run），未实际发送；主题：${subject}`;
      console.log(deliveryNote);
      console.log(text);
    } else if (settings.channel === "issue") {
      const markdown = renderWatchingIssueMarkdown({
        ownerLogin,
        siteTitle,
        siteBaseUrl,
        settings,
        items: toNotify,
        caughtUpItems,
        checkedDateKey: schedule.parts.dateKey,
        totalWatchingCount: activeWatching.length,
      });
      const created = await sendViaGitHubIssue({
        repository: repositorySlug,
        token: process.env.GITHUB_TOKEN,
        title: subject,
        body: markdown,
      });
      deliveryNote = `已创建 GitHub Issue #${created.number}（${created.html_url || ""}）`;
      console.log(deliveryNote);
    } else if (settings.channel === "resend") {
      const sent = await sendViaResend({
        apiKey: process.env.RESEND_API_KEY,
        from: process.env.NOTIFY_EMAIL_FROM,
        to: process.env.NOTIFY_EMAIL_TO,
        subject,
        text,
        html,
      });
      deliveryNote = `已通过 Resend 发送邮件（id: ${sent.id || "ok"}）`;
      console.log(deliveryNote);
    } else {
      const secureEnv = String(process.env.SMTP_SECURE ?? "").trim();
      const result = await sendSmtpMail({
        host: process.env.SMTP_HOST,
        port: process.env.SMTP_PORT || "465",
        secure: secureEnv ? envBool(secureEnv) : undefined,
        user: process.env.SMTP_USER,
        pass: process.env.SMTP_PASS,
        from: process.env.NOTIFY_EMAIL_FROM || `${siteTitle} <${process.env.SMTP_USER || ""}>`,
        to: process.env.NOTIFY_EMAIL_TO,
        subject,
        text,
        html,
      });
      deliveryNote = `已通过 SMTP 发送邮件（${result.accepted.length} 位收件人）`;
      console.log(deliveryNote);
    }

    if (!dryRun) {
      for (const item of [...toNotify, ...caughtUpItems]) {
        nextEntries[item.subjectId] = item.notifiedState;
      }
    }
  }

  if (!dryRun && (shouldSend || (isScheduled && schedule.due))) {
    const nextState = pruneNotifyState(
      previousState,
      activeSubjectIds,
      nextEntries,
      {
        slotKey: isScheduled ? schedule.slotKey : previousState.lastCheckedSlot,
        checkedAt: nowIso,
        sent: shouldSend,
      },
    );
    const statePath = path.join(root, WATCHING_NOTIFY_STATE_PATH);
    await fs.mkdir(path.dirname(statePath), { recursive: true });
    await fs.writeFile(statePath, `${JSON.stringify(nextState, null, 2)}\n`, "utf8");
  }

  const summaryLines = [
    "### 追番提醒巡检结果",
    "",
    `- 渠道：\`${settings.channel}\``,
    `- 规则：\`${settings.triggerMode}\`（${describeTriggerRule(settings)}）`,
    `- 在追总数：${activeWatching.length} 部（成功查询 ${evaluations.length} 部，跳过无 Bangumi ID ${skipped.length} 部）`,
    `- 命中条目：${toNotify.length} 部`,
    `- 状态：${deliveryNote}`,
  ];
  if (toNotify.length) {
    summaryLines.push(
      "",
      ...toNotify.map(
        (item) => `- **${item.title}**：${item.reasons.join(" / ")}（${item.watchedLabel}，已播 ${item.airedEpisodes}${item.totalEpisodes ? `/${item.totalEpisodes}` : ""} 集，可看 ${item.backlog} 集）`,
      ),
    );
  }
  if (caughtUpItems.length) {
    summaryLines.push(
      "",
      `#### 已追平 / 暂未开播（${caughtUpItems.length} 部）`,
      "",
      ...caughtUpItems.map(
        (item) => `- **${item.title}**：${item.watchedLabel}，已播 ${item.airedEpisodes}${item.totalEpisodes ? `/${item.totalEpisodes}` : ""} 集，可看 0 集`,
      ),
    );
  }
  if (warnings.length) {
    summaryLines.push("", "#### 查询警告", "", ...warnings.map((w) => `- ${w}`));
  }
  await appendStepSummary(summaryLines.join("\n"));
}

main().catch((error) => {
  console.error(`追番提醒执行失败: ${error.message}`);
  process.exitCode = 1;
});
