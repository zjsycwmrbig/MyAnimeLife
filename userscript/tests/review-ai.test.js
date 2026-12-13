import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_AI_REVIEW_CONFIG,
  REVIEW_AI_LENGTHS,
  REVIEW_AI_STYLES,
  applyAiReviewText,
  buildPolishPrompt,
  buildReviewAiContextSnapshot,
  buildSuggestPrompt,
  generateReviewSuggestionsWithDeepSeek,
  normalizeAiReviewConfig,
  parsePolishResponse,
  parseSuggestResponse,
  polishReviewWithDeepSeek,
} from "../src/core/review-ai.js";
import { createReviewAiService } from "../src/core/review-ai-cache.js";
import { sanitizeSettings } from "../src/core/settings.js";
import { requestDeepSeekJson } from "../src/recognizers/deepseek.js";

const sampleItem = {
  id: "bgm-525565",
  title: "正反対な君と僕",
  titleZh: "相反的你和我",
  aliases: ["正相反的你与我"],
  sites: { bangumi: "525565" },
};

const sampleLexicon = {
  summary: "性格反差很大的两名高中生慢慢靠近的校园恋爱日常。",
  characters: [{ text: "铃木" }, { text: "谷" }],
  actors: [{ text: "声优A" }],
  staff: [{ text: "监督A", role: "导演" }],
  tags: [{ text: "校园" }, { text: "恋爱" }],
};

test("normalizeAiReviewConfig defaults to short, opt-in autoSummarize, and clamps values", () => {
  const defaults = normalizeAiReviewConfig({});
  assert.deepEqual(defaults, DEFAULT_AI_REVIEW_CONFIG);
  assert.equal(defaults.enabled, true);
  assert.equal(defaults.autoSummarize, false);
  assert.equal(defaults.autoGenerateOnOpen, true);
  assert.equal(defaults.length, REVIEW_AI_LENGTHS.SHORT);
  assert.equal(defaults.style, REVIEW_AI_STYLES.NATURAL);
  assert.equal(defaults.suggestionCount, 3);

  const clamped = normalizeAiReviewConfig({
    enabled: false,
    autoSummarize: true,
    style: "invalid",
    length: "huge",
    suggestionCount: 99,
    extraInstruction: "  少用感叹号\r\n",
  });
  assert.equal(clamped.enabled, false);
  assert.equal(clamped.autoSummarize, true);
  assert.equal(clamped.style, REVIEW_AI_STYLES.NATURAL);
  assert.equal(clamped.length, REVIEW_AI_LENGTHS.SHORT);
  assert.equal(clamped.suggestionCount, 5);
  assert.equal(clamped.extraInstruction, "少用感叹号");

  const lowCount = normalizeAiReviewConfig({ suggestionCount: 0 });
  assert.equal(lowCount.suggestionCount, 2);
});

test("sanitizeSettings keeps aiReview normalized without altering ai config", () => {
  const settings = sanitizeSettings({
    ai: { enabled: false, apiKey: "sk-test", model: "deepseek-chat" },
    aiReview: { autoSummarize: true, suggestionCount: 4, length: "medium" },
  });
  assert.equal(settings.ai.enabled, false);
  assert.equal(settings.ai.apiKey, "sk-test");
  assert.equal(settings.aiReview.enabled, true);
  assert.equal(settings.aiReview.autoSummarize, true);
  assert.equal(settings.aiReview.suggestionCount, 4);
  assert.equal(settings.aiReview.length, "medium");
});

test("buildSuggestPrompt emphasizes brevity by default and respects context switches", () => {
  const snapshot = buildReviewAiContextSnapshot(sampleItem, {
    season: "第1季",
    mode: "watching",
    watchedEpisode: 4,
    totalEpisodes: 12,
    rating: 8.5,
    lexicon: sampleLexicon,
    comments: ["氛围特别舒服", "节奏轻快"],
  });
  const settings = sanitizeSettings({
    aiReview: {
      showSummary: true,
      includeLexicon: true,
      includePageComments: true,
      avoidSpoilers: true,
      extraInstruction: "不要用感叹号",
    },
  });
  const prompt = buildSuggestPrompt(settings, snapshot);
  assert.match(prompt.system, /精简|不要啰嗦/u);
  assert.match(prompt.user, /15–40 个汉字/u);
  assert.match(prompt.user, /宁短勿长/u);
  assert.match(prompt.user, /相反的你和我（第1季）/u);
  assert.match(prompt.user, /已看到第 4 \/ 12 集/u);
  assert.match(prompt.user, /8\.5 \/ 10/u);
  assert.match(prompt.user, /铃木、谷/u);
  assert.match(prompt.user, /导演:监督A/u);
  assert.match(prompt.user, /氛围特别舒服/u);
  assert.match(prompt.user, /严格防剧透/u);
  assert.match(prompt.user, /不要用感叹号/u);

  const stripped = buildSuggestPrompt(
    sanitizeSettings({
      aiReview: {
        showSummary: false,
        includeLexicon: false,
        includePageComments: false,
      },
    }),
    snapshot,
  );
  assert.match(stripped.user, /直接返回空字符串/u);
  assert.doesNotMatch(stripped.user, /铃木/u);
  assert.doesNotMatch(stripped.user, /氛围特别舒服/u);
});

test("buildSuggestPrompt and buildPolishPrompt apply custom templates with placeholders and JSON contract", () => {
  const snapshot = buildReviewAiContextSnapshot(sampleItem, {
    rating: 9,
    lexicon: sampleLexicon,
  });
  const settings = sanitizeSettings({
    aiReview: {
      systemPrompt: "只用冷幽默风格回复。",
      suggestTemplate: "给《{title}》（{rating}，角色：{characters}）写 {count} 条极短评。",
      polishTemplate: "润色《{title}》原句：{draft}。微调：{tweak}。",
      suggestionCount: 2,
    },
  });

  const suggest = buildSuggestPrompt(settings, snapshot);
  assert.equal(suggest.system, "只用冷幽默风格回复。");
  assert.match(suggest.user, /^给《相反的你和我》（9 \/ 10，角色：铃木、谷）写 2 条极短评。/u);
  assert.match(suggest.user, /"suggestions"/u);

  const polish = buildPolishPrompt(settings, snapshot, {
    draft: "很好看但是结局太赶了",
    tweak: "更简短",
  });
  assert.equal(polish.system, "只用冷幽默风格回复。");
  assert.match(polish.user, /^润色《相反的你和我》原句：很好看但是结局太赶了。微调：更简短。/u);
  assert.match(polish.user, /"revisions"/u);

  assert.throws(
    () => buildPolishPrompt(settings, snapshot, { draft: "   " }),
    /请先输入一点评价内容再润色/u,
  );
});

test("parseSuggestResponse and parsePolishResponse sanitize, deduplicate, and reject empty output", () => {
  const suggested = parseSuggestResponse(
    {
      summary: "  轻松反差恋爱日常。  ",
      suggestions: [
        { angle: "整体", text: "轻快舒服。" },
        { angle: "重复", text: "轻快舒服。" },
        { angle: "", text: "   " },
        { text: "人物讨喜，节奏利落。" },
        { angle: "多余", text: "第三条超出上限。" },
      ],
    },
    2,
  );
  assert.equal(suggested.summary, "轻松反差恋爱日常。");
  assert.deepEqual(suggested.suggestions, [
    { angle: "整体", text: "轻快舒服。" },
    { angle: "角度 2", text: "人物讨喜，节奏利落。" },
  ]);
  assert.throws(() => parseSuggestResponse({ suggestions: [] }));

  const polished = parsePolishResponse({
    revisions: [
      { label: "贴近原意", text: "节奏轻快，角色讨喜。", note: "修顺停顿" },
      { label: "重复", text: "节奏轻快，角色讨喜。" },
      { label: "更精炼", text: "轻快讨喜。", note: "压缩字数" },
    ],
  });
  assert.equal(polished.revisions.length, 2);
  assert.equal(polished.revisions[1].text, "轻快讨喜。");
  assert.throws(() => parsePolishResponse({ revisions: [] }));
});

test("applyAiReviewText handles replace and smart append punctuation", () => {
  assert.deepEqual(applyAiReviewText("旧草稿", "新评价", "replace"), {
    value: "新评价",
    cursor: 3,
    previousValue: "旧草稿",
  });
  assert.equal(applyAiReviewText("", "新评价", "append").value, "新评价");
  assert.equal(
    applyAiReviewText("作画很稳", "节奏也利落。", "append").value,
    "作画很稳。节奏也利落。",
  );
  assert.equal(
    applyAiReviewText("作画很稳！", "节奏也利落。", "append").value,
    "作画很稳！节奏也利落。",
  );
  assert.equal(
    applyAiReviewText("第一行\n第二行", "第三行", "append").value,
    "第一行\n第二行\n第三行",
  );
});

test("AI review works with API key even when AI recognition toggle is disabled", async () => {
  const settings = sanitizeSettings({
    ai: { enabled: false, apiKey: "sk-local", baseUrl: "https://api.deepseek.com/" },
    aiReview: { enabled: true },
  });
  const snapshot = buildReviewAiContextSnapshot(sampleItem, { lexicon: sampleLexicon });
  let capturedUrl = "";
  let capturedAuth = "";
  const mockRequestJson = async (url, init) => {
    capturedUrl = url;
    capturedAuth = init.headers.Authorization;
    const payload = JSON.parse(init.body);
    if (payload.messages[1].content.includes('"revisions"')) {
      return {
        choices: [
          {
            message: {
              content: '```json\n{"revisions":[{"label":"更精炼","text":"轻快好追。","note":"压短"}]}\n```',
            },
          },
        ],
      };
    }
    return {
      choices: [
        {
          message: {
            content: JSON.stringify({
              summary: "轻松校园恋爱日常。",
              suggestions: [{ angle: "整体", text: "节奏舒服，互动自然。" }],
            }),
          },
        },
      ],
    };
  };

  await assert.rejects(
    () =>
      requestDeepSeekJson(settings, {
        requireRecognitionEnabled: true,
        requestJsonImpl: mockRequestJson,
      }),
    /AI 识别尚未启用/u,
  );

  const suggestResult = await generateReviewSuggestionsWithDeepSeek(
    settings,
    snapshot,
    { requestJsonImpl: mockRequestJson },
  );
  assert.equal(capturedUrl, "https://api.deepseek.com/chat/completions");
  assert.equal(capturedAuth, "Bearer sk-local");
  assert.equal(suggestResult.suggestions[0].text, "节奏舒服，互动自然。");

  const polishResult = await polishReviewWithDeepSeek(
    settings,
    snapshot,
    { draft: "感觉挺轻快的很好追" },
    { requestJsonImpl: mockRequestJson },
  );
  assert.equal(polishResult.revisions[0].text, "轻快好追。");
});

test("createReviewAiService caches suggestions, deduplicates in-flight calls, and invalidates on settings change", async () => {
  const storage = new Map();
  let calls = 0;
  let clock = 1_000_000;
  const service = createReviewAiService({
    storageGet: (key, fallback) => (storage.has(key) ? storage.get(key) : fallback),
    storageSet: (key, value) => storage.set(key, value),
    now: () => clock,
    suggestFetcher: async (_settings, snapshot) => {
      calls += 1;
      return {
        summary: `summary-${calls}`,
        suggestions: [{ angle: "整体", text: `评语-${calls}-${snapshot.rating ?? "none"}` }],
      };
    },
  });

  const settings = sanitizeSettings({
    ai: { apiKey: "sk-local" },
    aiReview: { enabled: true },
  });
  const snapshot = buildReviewAiContextSnapshot(sampleItem, { rating: 8 });

  const [first, second] = await Promise.all([
    service.resolveSuggestions(sampleItem, settings, snapshot),
    service.resolveSuggestions(sampleItem, settings, snapshot),
  ]);
  assert.equal(calls, 1);
  assert.equal(first.data.summary, "summary-1");
  assert.equal(second.data.summary, "summary-1");

  const cached = await service.resolveSuggestions(sampleItem, settings, snapshot);
  assert.equal(calls, 1);
  assert.equal(cached.fromCache, true);
  assert.equal(service.peekSuggestions(sampleItem, settings, snapshot).hit, true);

  const changedRating = buildReviewAiContextSnapshot(sampleItem, { rating: 6 });
  assert.equal(service.peekSuggestions(sampleItem, settings, changedRating).hit, false);
  await service.resolveSuggestions(sampleItem, settings, changedRating);
  assert.equal(calls, 2);

  const forced = await service.resolveSuggestions(sampleItem, settings, snapshot, {
    force: true,
  });
  assert.equal(calls, 3);
  assert.equal(forced.fromCache, false);

  const customPromptSettings = sanitizeSettings({
    ai: { apiKey: "sk-local" },
    aiReview: { enabled: true, suggestTemplate: "自定义 {title}" },
  });
  assert.equal(service.peekSuggestions(sampleItem, customPromptSettings, snapshot).hit, false);

  service.clear();
  assert.equal(service.peekSuggestions(sampleItem, settings, snapshot).hit, false);

  // Expiry check
  await service.resolveSuggestions(sampleItem, settings, snapshot);
  assert.equal(service.peekSuggestions(sampleItem, settings, snapshot).hit, true);
  clock += 8 * 24 * 60 * 60 * 1000;
  assert.equal(service.peekSuggestions(sampleItem, settings, snapshot).hit, false);
});
