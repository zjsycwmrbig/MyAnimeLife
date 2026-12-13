import test from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import {
  buildMimeMessage,
  extractEmailAddress,
  sendSmtpMail,
} from "../scripts/smtp-client.mjs";
import {
  buildReminderSubject,
  evaluateScheduleDue,
  evaluateWatchingCandidate,
  extractBangumiSubjectProgress,
  pruneNotifyState,
  renderWatchingEmailHtml,
  renderWatchingEmailText,
  renderWatchingIssueMarkdown,
  resolveSiteBaseUrl,
  selectReminderBatch,
} from "../scripts/watching-reminders.mjs";

test("evaluates weekly and daily schedules in the configured timezone with drift and slot dedup", () => {
  const weekly = {
    enabled: true,
    frequency: "weekly",
    weekday: 0,
    hour: 20,
    timezone: "Asia/Shanghai",
  };
  assert.equal(
    evaluateScheduleDue({ ...weekly, enabled: false }, {}, new Date("2026-12-13T12:05:00Z")).due,
    false,
  );
  // Saturday 20:05 Asia/Shanghai
  assert.equal(
    evaluateScheduleDue(weekly, {}, new Date("2026-12-12T12:05:00Z")).reason,
    "wrong-weekday",
  );
  // Sunday 19:05 Asia/Shanghai
  assert.equal(
    evaluateScheduleDue(weekly, {}, new Date("2026-12-13T11:05:00Z")).reason,
    "before-hour",
  );
  // Sunday 20:05 Asia/Shanghai
  const due = evaluateScheduleDue(weekly, {}, new Date("2026-12-13T12:05:00Z"));
  assert.equal(due.due, true);
  // Sunday 21:15 Asia/Shanghai (still due if missed at 20:05, skipped once recorded)
  const driftDue = evaluateScheduleDue(weekly, {}, new Date("2026-12-13T13:15:00Z"));
  assert.equal(driftDue.due, true);
  assert.equal(driftDue.slotKey, due.slotKey);
  assert.equal(
    evaluateScheduleDue(weekly, { lastCheckedSlot: due.slotKey }, new Date("2026-12-13T13:15:00Z")).reason,
    "already-checked",
  );

  // Daily schedule
  const daily = { enabled: true, frequency: "daily", hour: 9, timezone: "Asia/Shanghai" };
  const dailyDue = evaluateScheduleDue(daily, {}, new Date("2026-12-14T01:05:00Z"));
  assert.equal(dailyDue.due, true);
  assert.equal(
    evaluateScheduleDue(daily, { lastCheckedSlot: dailyDue.slotKey }, new Date("2026-12-14T02:05:00Z")).reason,
    "already-checked",
  );
});

test("extracts aired main episode count and completion status from Bangumi payloads", () => {
  const progress = extractBangumiSubjectProgress(
    {
      total_episodes: 3,
      rating: { score: 8.6 },
      images: { large: "http://lain.bgm.tv/pic/cover/l/demo.jpg" },
    },
    [
      { type: 0, sort: 1, name_cn: "第一话", airdate: "2026-10-01" },
      { type: 0, sort: 2, name_cn: "第二话", airdate: "2026-10-08" },
      { type: 1, sort: 1, name_cn: "特别篇", airdate: "2026-10-09" },
      { type: 0, sort: 3, name_cn: "最终话", airdate: "2026-10-15" },
    ],
    "2026-10-10",
  );
  assert.equal(progress.totalEpisodes, 3);
  assert.equal(progress.airedEpisodes, 2);
  assert.equal(progress.isCompleted, false);
  assert.equal(progress.latestEpisode.sort, 2);
  assert.equal(progress.coverUrl, "https://lain.bgm.tv/pic/cover/l/demo.jpg");

  const finished = extractBangumiSubjectProgress(
    { total_episodes: 3 },
    [
      { type: 0, sort: 1, airdate: "2026-10-01" },
      { type: 0, sort: 2, airdate: "2026-10-08" },
      { type: 0, sort: 3, airdate: "2026-10-15" },
    ],
    "2026-10-15",
  );
  assert.equal(finished.isCompleted, true);
  assert.equal(finished.airedEpisodes, 3);
});

test("evaluates trigger rules, plan-to-watch threshold guard, deduplication, and completion reset", () => {
  const baseRecord = {
    id: "bgm-42",
    title: "测试番剧",
    rating: 8.5,
    watchedEpisode: 6,
    externalIds: { bangumi: "42" },
    review: "很有意思",
  };
  const completedProgress = {
    totalEpisodes: 12,
    airedEpisodes: 12,
    isCompleted: true,
    latestEpisode: { sort: 12, nameCn: "尾声", airdate: "2026-12-06" },
    coverUrl: "https://example.test/42.jpg",
    publicScore: 8.4,
  };

  // Default completed mode notifies once, then deduplicates
  const first = evaluateWatchingCandidate(baseRecord, completedProgress, {});
  assert.equal(first.shouldNotify, true);
  assert.deepEqual(first.matchTypes, ["completed"]);
  const repeat = evaluateWatchingCandidate(baseRecord, completedProgress, {}, first.notifiedState);
  assert.equal(repeat.shouldNotify, false);
  const forced = evaluateWatchingCandidate(baseRecord, completedProgress, {}, first.notifiedState, {
    forceSend: true,
  });
  assert.equal(forced.shouldNotify, true);

  // If new episodes extend the anime later, completedNotified resets
  const extended = evaluateWatchingCandidate(
    baseRecord,
    { ...completedProgress, totalEpisodes: 24, airedEpisodes: 13, isCompleted: false },
    {},
    first.notifiedState,
  );
  assert.equal(extended.preservedState.completedNotified, false);

  // Plan-to-watch (episode 0) skips backlog threshold unless opted in, but still fires on completion
  const planRecord = { ...baseRecord, watchedEpisode: 0 };
  const ongoingProgress = { ...completedProgress, airedEpisodes: 5, isCompleted: false };
  assert.equal(
    evaluateWatchingCandidate(planRecord, ongoingProgress, {
      triggerMode: "backlog",
      backlogThreshold: 4,
      includePlanToWatch: false,
    }).shouldNotify,
    false,
  );
  assert.equal(
    evaluateWatchingCandidate(planRecord, ongoingProgress, {
      triggerMode: "backlog",
      backlogThreshold: 4,
      includePlanToWatch: true,
    }).shouldNotify,
    true,
  );
  assert.equal(
    evaluateWatchingCandidate(planRecord, completedProgress, {
      triggerMode: "completed",
      includePlanToWatch: false,
    }).shouldNotify,
    true,
  );

  // Prunes removed subjects while preserving active entries
  const pruned = pruneNotifyState(
    { subjects: { 42: first.notifiedState, 99: { completedNotified: true, lastAiredNotified: 12 } } },
    ["42"],
    {},
    { slotKey: "weekly:2026-12-13:0:20", checkedAt: "2026-12-13T12:05:00Z", sent: true },
  );
  assert.deepEqual(Object.keys(pruned.subjects), ["42"]);
});

test("renders escaped HTML email, plain text, and GitHub Issue markdown with covers", () => {
  const siteBaseUrl = resolveSiteBaseUrl({}, "Alice/my-anime-life");
  assert.equal(siteBaseUrl, "https://alice.github.io/my-anime-life/");
  assert.equal(
    resolveSiteBaseUrl({}, "Alice/Alice.github.io"),
    "https://alice.github.io/",
  );
  const item = evaluateWatchingCandidate(
    {
      id: "bgm-7",
      title: '番剧 <script>alert("x")</script>',
      rating: 9,
      watchedEpisode: 0,
      externalIds: { bangumi: "7" },
      coverUrl: "javascript:alert(1)",
      review: "准备一口气补完",
    },
    {
      totalEpisodes: 12,
      airedEpisodes: 12,
      isCompleted: true,
      latestEpisode: { sort: 12, nameCn: "终章", airdate: "2026-12-06" },
      coverUrl: "https://lain.bgm.tv/pic/cover/l/7.jpg",
      publicScore: 8.9,
    },
    { triggerMode: "completed-or-backlog", backlogThreshold: 4, includePlanToWatch: true },
    null,
    { siteBaseUrl },
  );
  const subject = buildReminderSubject([item], "我的番剧档案");
  assert.match(subject, /已完结/u);

  const html = renderWatchingEmailHtml({
    siteTitle: "我的番剧档案",
    siteBaseUrl,
    settings: { includeCover: true },
    items: [item],
    checkedDateKey: "2026-12-11",
    totalWatchingCount: 3,
  });
  assert.doesNotMatch(html, /<script>/u);
  assert.doesNotMatch(html, /javascript:/u);
  assert.match(html, /https:\/\/lain\.bgm\.tv\/pic\/cover\/l\/7\.jpg/u);
  assert.match(html, /已完结/u);
  assert.match(html, /待看/u);
  assert.match(html, /打开在追清单/u);

  const noCoverHtml = renderWatchingEmailHtml({
    siteBaseUrl,
    settings: { includeCover: false },
    items: [item],
  });
  assert.doesNotMatch(noCoverHtml, /<img /u);

  const text = renderWatchingEmailText({ siteBaseUrl, settings: {}, items: [item] });
  assert.match(text, /已播 12 \/ 12 集/u);

  const issueMd = renderWatchingIssueMarkdown({
    ownerLogin: "Alice",
    siteTitle: "我的番剧档案",
    siteBaseUrl,
    settings: { includeCover: true },
    items: [item],
    checkedDateKey: "2026-12-11",
    totalWatchingCount: 3,
  });
  assert.match(issueMd, /^@Alice\b/u);
  assert.match(issueMd, /<img src="https:\/\/lain\.bgm\.tv\/pic\/cover\/l\/7\.jpg"/u);
  assert.match(issueMd, /https:\/\/alice\.github\.io\/my-anime-life\/watching\/bgm-7\//u);
});

test("supports all mode reporting every watchable anime backlog, fresh delta, and caught-up list", () => {
  const settings = { triggerMode: "all", includePlanToWatch: false, includeCover: false };
  const showA = { id: "a", title: "甲番", watchedEpisode: 6, rating: 8, externalIds: { bangumi: "101" } };
  const showB = { id: "b", title: "乙番", watchedEpisode: 3, rating: 7.5, externalIds: { bangumi: "102" } };
  const showC = { id: "c", title: "丙番", watchedEpisode: 7, externalIds: { bangumi: "103" } };
  const showPlan = { id: "d", title: "待看番", watchedEpisode: 0, externalIds: { bangumi: "104" } };

  // First run: shows with backlog trigger without fabricating a previous delta
  const firstEvals = [
    evaluateWatchingCandidate(showA, { totalEpisodes: 12, airedEpisodes: 8, isCompleted: false }, settings),
    evaluateWatchingCandidate(showB, { totalEpisodes: 12, airedEpisodes: 4, isCompleted: false }, settings),
    evaluateWatchingCandidate(showC, { totalEpisodes: 12, airedEpisodes: 7, isCompleted: false }, settings),
    evaluateWatchingCandidate(showPlan, { totalEpisodes: 12, airedEpisodes: 5, isCompleted: false }, settings),
  ];
  const firstBatch = selectReminderBatch(firstEvals, settings);
  assert.equal(firstBatch.shouldSend, true);
  assert.deepEqual(firstBatch.items.map((item) => [item.id, item.backlog, item.newEpisodes]), [
    ["a", 2, 0],
    ["b", 1, 0],
  ]);
  assert.deepEqual(firstBatch.caughtUpItems.map((item) => item.id), ["c"]);

  const stateById = Object.fromEntries(
    [...firstBatch.items, ...firstBatch.caughtUpItems].map((item) => [item.subjectId, item.notifiedState]),
  );

  // Repeat run with zero new aired episodes stays quiet unless forced
  const quietEvals = [
    evaluateWatchingCandidate(showA, { totalEpisodes: 12, airedEpisodes: 8, isCompleted: false }, settings, stateById["101"]),
    evaluateWatchingCandidate(showB, { totalEpisodes: 12, airedEpisodes: 4, isCompleted: false }, settings, stateById["102"]),
    evaluateWatchingCandidate(showC, { totalEpisodes: 12, airedEpisodes: 7, isCompleted: false }, settings, stateById["103"]),
  ];
  assert.equal(selectReminderBatch(quietEvals, settings).shouldSend, false);
  const forcedQuiet = selectReminderBatch(quietEvals, settings, { forceSend: true });
  assert.equal(forcedQuiet.shouldSend, true);
  assert.equal(forcedQuiet.items.length, 2);

  // When only show B airs a new episode, show A (still 2 watchable) stays in the digest below fresh show B
  const nextEvals = [
    evaluateWatchingCandidate(showA, { totalEpisodes: 12, airedEpisodes: 8, isCompleted: false }, settings, stateById["101"]),
    evaluateWatchingCandidate(showB, { totalEpisodes: 12, airedEpisodes: 5, isCompleted: false }, settings, stateById["102"]),
    evaluateWatchingCandidate(showC, { totalEpisodes: 12, airedEpisodes: 7, isCompleted: false }, settings, stateById["103"]),
  ];
  const nextBatch = selectReminderBatch(nextEvals, settings);
  assert.equal(nextBatch.shouldSend, true);
  assert.deepEqual(nextBatch.items.map((item) => [item.id, item.backlog, item.newEpisodes]), [
    ["b", 2, 1],
    ["a", 2, 0],
  ]);
  assert.match(
    buildReminderSubject(nextBatch.items, "我的番剧档案", settings),
    /2 部可看共 4 集（1 部有新更）/u,
  );
  const html = renderWatchingEmailHtml({
    siteTitle: "我的番剧档案",
    settings,
    items: nextBatch.items,
    caughtUpItems: nextBatch.caughtUpItems,
    totalWatchingCount: 4,
  });
  assert.match(html, /累计可看集数/u);
  assert.match(html, /可看 2 集/u);
  assert.match(html, /新更 \+1 集/u);
  assert.match(html, /已追平 \/ 暂未开播（1 部）/u);
  assert.match(html, /丙番/u);

  const text = renderWatchingEmailText({
    siteTitle: "我的番剧档案",
    settings,
    items: nextBatch.items,
    caughtUpItems: nextBatch.caughtUpItems,
    totalWatchingCount: 4,
  });
  assert.match(text, /累计 4 集/u);
  assert.match(text, /丙番.*可看 0 集/u);

  const issueMd = renderWatchingIssueMarkdown({
    siteTitle: "我的番剧档案",
    settings,
    items: nextBatch.items,
    caughtUpItems: nextBatch.caughtUpItems,
    totalWatchingCount: 4,
  });
  assert.match(issueMd, /累计 \*\*4\*\* 集/u);
  assert.match(issueMd, /### 已追平 \/ 暂未开播（1 部）/u);

  // Delta never exceeds remaining watchable backlog after catching up partway
  const partialCatchUp = evaluateWatchingCandidate(
    { ...showB, watchedEpisode: 6 },
    { totalEpisodes: 12, airedEpisodes: 7, isCompleted: false },
    settings,
    { completedNotified: false, lastAiredNotified: 4 },
  );
  assert.equal(partialCatchUp.backlog, 1);
  assert.equal(partialCatchUp.newEpisodes, 1);

  // Opting into plan-to-watch includes episode 0 records
  const withPlan = { ...settings, includePlanToWatch: true };
  const planBatch = selectReminderBatch(
    [evaluateWatchingCandidate(showPlan, { totalEpisodes: 12, airedEpisodes: 5, isCompleted: false }, withPlan)],
    withPlan,
  );
  assert.equal(planBatch.shouldSend, true);
  assert.equal(planBatch.items[0].backlog, 5);

  // Forced run still produces a report when every watching anime is caught up
  const allCaughtUp = [
    evaluateWatchingCandidate(showC, { totalEpisodes: 12, airedEpisodes: 7, isCompleted: false }, settings, stateById["103"]),
  ];
  assert.equal(selectReminderBatch(allCaughtUp, settings).shouldSend, false);
  const forcedAllCaughtUp = selectReminderBatch(allCaughtUp, settings, { forceSend: true });
  assert.equal(forcedAllCaughtUp.shouldSend, true);
  assert.equal(forcedAllCaughtUp.items.length, 0);
  assert.equal(forcedAllCaughtUp.caughtUpItems.length, 1);
  assert.match(buildReminderSubject([], "我的番剧档案", settings), /均已追平（可看 0 集）/u);
});

test("builds valid MIME message and sends mail over SMTP AUTH LOGIN", async () => {
  assert.throws(() => extractEmailAddress("a@b.com\r\nBcc: evil@x.com"), /非法换行/u);
  const mime = buildMimeMessage({
    from: "番剧档案 <bot@example.com>",
    to: "reader@example.com",
    subject: "有 1 部番剧已完结",
    text: "纯文本正文",
    html: "<p>HTML 正文</p>",
  });
  assert.match(mime, /Subject: =\?UTF-8\?B\?/u);
  assert.match(mime, /multipart\/alternative/u);

  const transcript = [];
  let inData = false;
  let receivedData = "";
  const server = net.createServer((socket) => {
    socket.write("220 mock.smtp.local ESMTP\r\n");
    let buf = "";
    let authStep = 0;
    socket.on("data", (chunk) => {
      buf += chunk.toString("utf8");
      if (inData) {
        const endIndex = buf.indexOf("\r\n.\r\n");
        if (endIndex !== -1) {
          receivedData = buf.slice(0, endIndex);
          buf = buf.slice(endIndex + 5);
          inData = false;
          socket.write("250 2.0.0 OK queued\r\n");
        }
        return;
      }
      let idx = buf.indexOf("\r\n");
      while (idx !== -1) {
        const line = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        transcript.push(line);
        if (authStep === 1) {
          authStep = 2;
          socket.write("334 UGFzc3dvcmQ6\r\n");
        } else if (authStep === 2) {
          authStep = 0;
          socket.write("235 2.7.0 Authentication successful\r\n");
        } else if (line.startsWith("EHLO")) {
          socket.write("250-mock.smtp.local\r\n250 AUTH LOGIN PLAIN\r\n");
        } else if (line === "AUTH LOGIN") {
          authStep = 1;
          socket.write("334 VXNlcm5hbWU6\r\n");
        } else if (line.startsWith("MAIL FROM:") || line.startsWith("RCPT TO:")) {
          socket.write("250 OK\r\n");
        } else if (line === "DATA") {
          inData = true;
          socket.write("354 End data with <CR><LF>.<CR><LF>\r\n");
          break;
        } else if (line === "QUIT") {
          socket.write("221 Bye\r\n");
          socket.end();
        }
        idx = buf.indexOf("\r\n");
      }
    });
  });

  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address();
  try {
    const result = await sendSmtpMail({
      host: "127.0.0.1",
      port,
      secure: false,
      requireTls: false,
      user: "bot@example.com",
      pass: "secret-pass",
      to: "reader@example.com",
      subject: "测试提醒",
      text: "hello",
      html: "<p>hello</p>",
    });
    assert.deepEqual(result.accepted, ["reader@example.com"]);
    assert.ok(transcript.includes("AUTH LOGIN"));
    assert.ok(transcript.includes(Buffer.from("bot@example.com").toString("base64")));
    assert.ok(transcript.includes(Buffer.from("secret-pass").toString("base64")));
    assert.ok(transcript.includes("MAIL FROM:<bot@example.com>"));
    assert.ok(transcript.includes("RCPT TO:<reader@example.com>"));
    assert.match(receivedData, /Content-Type: text\/html/u);
  } finally {
    server.close();
  }
});
