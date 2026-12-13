export const BANGUMI_API_BASE = "https://api.bgm.tv/v0";

export const LEXICON_CATEGORIES = Object.freeze([
  Object.freeze({ id: "all", label: "全部" }),
  Object.freeze({ id: "characters", label: "角色" }),
  Object.freeze({ id: "actors", label: "声优" }),
  Object.freeze({ id: "staff", label: "制作" }),
  Object.freeze({ id: "tags", label: "标签" }),
  Object.freeze({ id: "dimensions", label: "维度" }),
  Object.freeze({ id: "summary", label: "简介" }),
]);

export const ALL_TAB_LIMITS = Object.freeze({
  characters: 6,
  actors: 6,
  staff: 5,
  tags: 6,
  dimensions: 8,
});

export const CATEGORY_INITIAL_LIMIT = 20;

export const DEFAULT_REVIEW_DIMENSIONS = Object.freeze([
  "剧情",
  "世界观",
  "人物塑造",
  "感情线",
  "节奏",
  "作画",
  "分镜",
  "演出",
  "音乐",
  "配乐",
  "配音",
  "氛围感",
  "伏笔",
  "转折",
  "高潮",
  "结局",
  "收尾",
  "OP/ED",
  "台词",
  "制作精良",
]);

const CHARACTER_RELATION_PRIORITY = new Map([
  ["主角", 1],
  ["配角", 2],
  ["客串", 3],
  ["闲角", 4],
  ["旁白", 5],
]);

const STAFF_ROLE_PRIORITY = new Map([
  ["原作", 1],
  ["总导演", 2],
  ["总监督", 2],
  ["总監督", 2],
  ["导演", 3],
  ["监督", 3],
  ["監督", 3],
  ["系列构成", 4],
  ["系列構成", 4],
  ["人物设定", 5],
  ["人物設定", 5],
  ["角色设计", 5],
  ["角色設計", 5],
  ["音乐", 6],
  ["音樂", 6],
  ["动画制作", 7],
  ["動畫製作", 7],
  ["人物原案", 8],
  ["角色原案", 8],
  ["脚本", 10],
  ["剧本", 10],
  ["劇本", 10],
  ["分镜", 11],
  ["分鏡", 11],
  ["演出", 12],
  ["总作画监督", 13],
  ["美术监督", 14],
  ["美術監督", 14],
  ["音响监督", 15],
  ["音響監督", 15],
  ["摄影监督", 16],
  ["色彩设计", 17],
]);

const NOISE_TAGS = new Set(
  [
    "tv",
    "tva",
    "web",
    "ova",
    "oad",
    "sp",
    "movie",
    "剧场版",
    "劇場版",
    "剧场",
    "电影",
    "番剧",
    "新番",
    "动画",
    "動畫",
    "动漫",
    "日本",
    "日本动画",
    "日漫",
    "国产",
    "国漫",
    "中国",
    "中国动画",
    "欧美",
    "美国",
    "泡面番",
    "短片",
    "连载",
    "完结",
    "特典",
    "未确定",
  ].map((tag) => normalizeLexiconKey(tag)),
);

const MAX_STORED_CHARACTERS = 60;
const MAX_STORED_ACTORS = 60;
const MAX_STORED_STAFF = 40;
const MAX_STORED_TAGS = 40;
const MAX_ACTOR_CHARACTERS = 3;

export function parsePositiveInt(value) {
  if (typeof value === "number") {
    return Number.isInteger(value) && value > 0 ? value : null;
  }
  const text = String(value ?? "").trim();
  if (!/^\d+$/u.test(text)) {
    return null;
  }
  const parsed = Number.parseInt(text, 10);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

export function cleanLexiconText(value) {
  return String(value ?? "")
    .replace(/\s+/gu, " ")
    .trim();
}

export function cleanLexiconSummary(value) {
  return String(value ?? "")
    .replace(/\r\n?/gu, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/gu, ""))
    .join("\n")
    .replace(/\n{3,}/gu, "\n\n")
    .trim();
}

export function normalizeLexiconKey(value) {
  return cleanLexiconText(value)
    .toLowerCase()
    .replace(/[\s·・•．.、,，:：;；/／()（）「」『』【】[\]'"“”‘’\-—–]+/gu, "");
}

export function containsJapaneseKana(text) {
  return /[\u3040-\u309f\u30a0-\u30ff\uff66-\uff9f]/u.test(String(text ?? ""));
}

function isPureLatinName(text) {
  const cleaned = cleanLexiconText(text);
  return Boolean(cleaned) && /^[A-Za-z0-9\s.'\-]+$/u.test(cleaned);
}

export function extractInfoboxSimplifiedName(infobox) {
  if (!Array.isArray(infobox)) {
    return "";
  }
  for (const preferredKey of ["简体中文名", "中文名"]) {
    const matched = infobox.find(
      (entry) => cleanLexiconText(entry?.key) === preferredKey,
    );
    if (!matched) {
      continue;
    }
    if (typeof matched.value === "string") {
      const cleaned = cleanLexiconText(matched.value);
      if (cleaned) {
        return cleaned;
      }
    } else if (Array.isArray(matched.value)) {
      for (const item of matched.value) {
        const cleaned = cleanLexiconText(item?.v ?? item);
        if (cleaned) {
          return cleaned;
        }
      }
    }
  }
  return "";
}

export function parseBilibiliCreditsText(text) {
  const raw = String(text ?? "").replace(/\r\n?/gu, "\n");
  const rows = [];
  for (const line of raw.split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) {
      continue;
    }
    const separatorIndex = trimmed.search(/[：:]/u);
    if (separatorIndex <= 0) {
      continue;
    }
    const label = cleanLexiconText(trimmed.slice(0, separatorIndex));
    const value = cleanLexiconText(trimmed.slice(separatorIndex + 1));
    if (!label || !value) {
      continue;
    }
    const values = value
      .split(/[、，,/／]+/u)
      .map(cleanLexiconText)
      .filter(Boolean);
    if (values.length === 0) {
      continue;
    }
    rows.push({ label, value, values });
  }
  return rows;
}

function resolveEntityChineseName(entity) {
  const direct = cleanLexiconText(entity?.name_cn ?? entity?.nameCn);
  if (direct) {
    return direct;
  }
  return extractInfoboxSimplifiedName(entity?.infobox);
}

export function extractStaffEntries(persons, bilibiliStaffText = "") {
  const merged = new Map();
  let order = 0;

  const upsertPerson = ({ key, text, original, role, priority }) => {
    const cleanedText = cleanLexiconText(text);
    if (!cleanedText) {
      return;
    }
    const cleanedOriginal =
      original && normalizeLexiconKey(original) !== normalizeLexiconKey(cleanedText)
        ? cleanLexiconText(original)
        : "";
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, {
        text: cleanedText,
        original: cleanedOriginal,
        roles: [{ role, priority }],
        bestPriority: priority,
        order: order++,
      });
      return;
    }
    if (!existing.original && cleanedOriginal) {
      existing.original = cleanedOriginal;
    }
    if (!existing.roles.some((item) => item.role === role)) {
      existing.roles.push({ role, priority });
    }
    if (priority < existing.bestPriority) {
      existing.bestPriority = priority;
    }
  };

  if (Array.isArray(persons)) {
    for (const person of persons) {
      const role = cleanLexiconText(person?.relation);
      const priority = STAFF_ROLE_PRIORITY.get(role);
      if (priority === undefined) {
        continue;
      }
      const rawName = cleanLexiconText(person?.name);
      const zhName = resolveEntityChineseName(person);
      const displayName = zhName || rawName;
      if (!displayName) {
        continue;
      }
      const personId = parsePositiveInt(person?.id);
      const key =
        personId !== null
          ? `id:${personId}`
          : `name:${normalizeLexiconKey(displayName)}`;
      upsertPerson({
        key,
        text: displayName,
        original: rawName,
        role,
        priority,
      });
    }
  }

  if (merged.size === 0 && bilibiliStaffText) {
    for (const row of parseBilibiliCreditsText(bilibiliStaffText)) {
      const priority = STAFF_ROLE_PRIORITY.get(row.label);
      if (priority === undefined) {
        continue;
      }
      for (const name of row.values) {
        const normalized = normalizeLexiconKey(name);
        if (!normalized) {
          continue;
        }
        upsertPerson({
          key: `name:${normalized}`,
          text: name,
          original: "",
          role: row.label,
          priority,
        });
      }
    }
  }

  return [...merged.values()]
    .sort((left, right) => {
      if (left.bestPriority !== right.bestPriority) {
        return left.bestPriority - right.bestPriority;
      }
      if (right.roles.length !== left.roles.length) {
        return right.roles.length - left.roles.length;
      }
      return left.order - right.order;
    })
    .slice(0, MAX_STORED_STAFF)
    .map((entry) => ({
      text: entry.text,
      original: entry.original,
      roles: entry.roles
        .sort((left, right) => left.priority - right.priority)
        .map((item) => item.role),
    }));
}

function buildBilibiliActorIndex(bilibiliActorsText) {
  const rows = parseBilibiliCreditsText(bilibiliActorsText);
  const byCharKey = new Map();
  const byActorKey = new Map();
  for (const row of rows) {
    const charName = row.label;
    const actorName = row.values[0] ?? "";
    const charKey = normalizeLexiconKey(charName);
    const actorKey = normalizeLexiconKey(actorName);
    if (charKey && !byCharKey.has(charKey)) {
      byCharKey.set(charKey, { character: charName, actor: actorName });
    }
    if (actorKey) {
      const list = byActorKey.get(actorKey) ?? [];
      list.push({ character: charName, actor: actorName });
      byActorKey.set(actorKey, list);
    }
  }
  return { rows, byCharKey, byActorKey };
}

function buildActorEntriesFromCharacters(characterRecords) {
  const actorMap = new Map();
  for (const record of characterRecords) {
    for (const actor of record.actors) {
      const existing = actorMap.get(actor.key);
      if (!existing) {
        actorMap.set(actor.key, {
          text: actor.text,
          original: actor.original,
          characters: record.text ? [record.text] : [],
        });
        continue;
      }
      if (
        record.text &&
        existing.characters.length < MAX_ACTOR_CHARACTERS &&
        !existing.characters.includes(record.text)
      ) {
        existing.characters.push(record.text);
      }
    }
  }
  return [...actorMap.values()].slice(0, MAX_STORED_ACTORS);
}

export function extractCharacterAndActorEntries(
  characters,
  bilibiliActorsText = "",
) {
  const bili = buildBilibiliActorIndex(bilibiliActorsText);
  const internalRecords = [];
  const seenCharKeys = new Set();

  if (Array.isArray(characters) && characters.length > 0) {
    const sorted = characters
      .map((entry, index) => {
        const role = cleanLexiconText(entry?.relation);
        return {
          entry,
          role,
          priority: CHARACTER_RELATION_PRIORITY.get(role) ?? 6,
          index,
        };
      })
      .sort((left, right) => {
        if (left.priority !== right.priority) {
          return left.priority - right.priority;
        }
        return left.index - right.index;
      });

    const bangumiActorCounts = new Map();
    for (const { entry } of sorted) {
      const firstActor = Array.isArray(entry?.actors) ? entry.actors[0] : null;
      const actorName = cleanLexiconText(
        resolveEntityChineseName(firstActor) || firstActor?.name,
      );
      const actorKey = normalizeLexiconKey(actorName);
      if (actorKey) {
        bangumiActorCounts.set(
          actorKey,
          (bangumiActorCounts.get(actorKey) ?? 0) + 1,
        );
      }
    }

    for (const { entry, role, priority } of sorted) {
      const id = parsePositiveInt(entry?.id);
      const rawName = cleanLexiconText(entry?.name);
      const directZh = resolveEntityChineseName(entry);
      const baseName = directZh || rawName;
      if (!baseName) {
        continue;
      }
      const dedupeKey =
        id !== null ? `id:${id}` : `name:${normalizeLexiconKey(baseName)}`;
      if (seenCharKeys.has(dedupeKey)) {
        continue;
      }
      seenCharKeys.add(dedupeKey);

      const rawActors = Array.isArray(entry?.actors) ? entry.actors : [];
      const parsedActors = [];
      const seenEntryActors = new Set();
      for (const actor of rawActors) {
        const actorRawName = cleanLexiconText(actor?.name);
        const actorZhName = resolveEntityChineseName(actor);
        const actorText = actorZhName || actorRawName;
        if (!actorText) {
          continue;
        }
        const actorId = parsePositiveInt(actor?.id);
        const actorKey =
          actorId !== null
            ? `id:${actorId}`
            : `name:${normalizeLexiconKey(actorText)}`;
        if (seenEntryActors.has(actorKey)) {
          continue;
        }
        seenEntryActors.add(actorKey);
        parsedActors.push({
          key: actorKey,
          text: actorText,
          original:
            actorRawName &&
            normalizeLexiconKey(actorRawName) !== normalizeLexiconKey(actorText)
              ? actorRawName
              : "",
        });
      }

      let matchedZh = directZh;
      if (!matchedZh) {
        const byChar = bili.byCharKey.get(normalizeLexiconKey(rawName));
        if (byChar?.character) {
          matchedZh = byChar.character;
        } else if (parsedActors.length > 0) {
          const primaryActorKey = normalizeLexiconKey(parsedActors[0].text);
          const biliMatches = bili.byActorKey.get(primaryActorKey);
          if (
            biliMatches?.length === 1 &&
            bangumiActorCounts.get(primaryActorKey) === 1
          ) {
            matchedZh = biliMatches[0].character;
          }
        }
      }

      const displayName = matchedZh || rawName;
      const original =
        rawName &&
        normalizeLexiconKey(rawName) !== normalizeLexiconKey(displayName)
          ? rawName
          : "";
      const needsChineseLookup =
        id !== null &&
        !matchedZh &&
        priority <= 2 &&
        (containsJapaneseKana(displayName) || isPureLatinName(displayName));

      internalRecords.push({
        id,
        text: displayName,
        original,
        role,
        priority,
        actors: parsedActors,
        needsChineseLookup,
      });
    }
  } else if (bili.rows.length > 0) {
    for (const row of bili.rows) {
      const charKey = normalizeLexiconKey(row.label);
      if (!charKey || seenCharKeys.has(`name:${charKey}`)) {
        continue;
      }
      seenCharKeys.add(`name:${charKey}`);
      const actors = row.values
        .map((actorName) => {
          const actorKey = normalizeLexiconKey(actorName);
          return actorKey
            ? { key: `name:${actorKey}`, text: actorName, original: "" }
            : null;
        })
        .filter(Boolean);
      internalRecords.push({
        id: null,
        text: row.label,
        original: "",
        role: "",
        priority: 6,
        actors,
        needsChineseLookup: false,
      });
    }
  }

  return {
    internalRecords,
    characters: internalRecords
      .slice(0, MAX_STORED_CHARACTERS)
      .map((record) => ({
        text: record.text,
        original: record.original,
        role: record.role,
        actor: record.actors[0]?.text ?? "",
      })),
    actors: buildActorEntriesFromCharacters(internalRecords),
  };
}

function isNoiseTag(tag, excludedKeys) {
  const cleaned = cleanLexiconText(tag);
  if (!cleaned || cleaned.length > 24) {
    return true;
  }
  if (/^\d+$/u.test(cleaned)) {
    return true;
  }
  if (/^(19|20)\d{2}(年(\d{1,2}月|[春夏秋冬])?)?$/u.test(cleaned)) {
    return true;
  }
  if (/^\d{1,2}月(新番|番)?$/u.test(cleaned)) {
    return true;
  }
  const key = normalizeLexiconKey(cleaned);
  if (!key || NOISE_TAGS.has(key) || excludedKeys.has(key)) {
    return true;
  }
  return false;
}

export function filterSubjectTags(subject, options = {}) {
  const excludedKeys = new Set();
  for (const raw of [
    ...(options.excludeTitles ?? []),
    ...(options.excludeNames ?? []),
  ]) {
    const key = normalizeLexiconKey(raw);
    if (key) {
      excludedKeys.add(key);
    }
  }

  const candidates = [];
  if (Array.isArray(subject?.tags)) {
    const sortedTags = [...subject.tags].sort(
      (left, right) => Number(right?.count ?? 0) - Number(left?.count ?? 0),
    );
    for (const tag of sortedTags) {
      const text = cleanLexiconText(tag?.name ?? tag);
      const count = Number.isFinite(Number(tag?.count))
        ? Math.max(0, Math.round(Number(tag.count)))
        : 0;
      if (text) {
        candidates.push({ text, count });
      }
    }
  }
  if (Array.isArray(subject?.meta_tags)) {
    for (const tag of subject.meta_tags) {
      const text = cleanLexiconText(tag);
      if (text) {
        candidates.push({ text, count: 0 });
      }
    }
  }

  const seen = new Set();
  const result = [];
  for (const candidate of candidates) {
    if (isNoiseTag(candidate.text, excludedKeys)) {
      continue;
    }
    const key = normalizeLexiconKey(candidate.text);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    result.push(candidate);
    if (result.length >= MAX_STORED_TAGS) {
      break;
    }
  }
  return result;
}

export function hasReviewLexiconData(info) {
  if (!info || typeof info !== "object") {
    return false;
  }
  return (
    (Array.isArray(info.characters) && info.characters.length > 0) ||
    (Array.isArray(info.actors) && info.actors.length > 0) ||
    (Array.isArray(info.staff) && info.staff.length > 0) ||
    (Array.isArray(info.tags) && info.tags.length > 0) ||
    Boolean(cleanLexiconSummary(info.summary))
  );
}

export function insertLexiconTerm(currentText, term, range = null) {
  const base = String(currentText ?? "");
  const snippet = String(term ?? "");
  const fallbackPos = base.length;
  const rawStart = Number.isInteger(range?.start) ? range.start : fallbackPos;
  const rawEnd = Number.isInteger(range?.end) ? range.end : rawStart;
  const clampedStart = Math.max(0, Math.min(base.length, rawStart));
  const clampedEnd = Math.max(0, Math.min(base.length, rawEnd));
  const start = Math.min(clampedStart, clampedEnd);
  const end = Math.max(clampedStart, clampedEnd);
  return {
    value: `${base.slice(0, start)}${snippet}${base.slice(end)}`,
    cursor: start + snippet.length,
  };
}

export function matchesLexiconFilter(entry, query) {
  const needle = cleanLexiconText(query).toLowerCase();
  if (!needle) {
    return true;
  }
  const haystack = [
    entry?.text,
    entry?.original,
    entry?.role,
    entry?.actor,
    ...(Array.isArray(entry?.characters) ? entry.characters : []),
    ...(Array.isArray(entry?.roles) ? entry.roles : []),
  ]
    .filter(Boolean)
    .join(" ")
    .toLowerCase();
  return haystack.includes(needle);
}

export function formatLexiconEntryTooltip(entry, category) {
  const parts = [];
  if (entry?.original) {
    parts.push(`原名：${entry.original}`);
  }
  if (category === "characters") {
    if (entry?.role) {
      parts.push(entry.role);
    }
    if (entry?.actor) {
      parts.push(`CV：${entry.actor}`);
    }
  } else if (category === "actors") {
    if (Array.isArray(entry?.characters) && entry.characters.length > 0) {
      parts.push(`配音：${entry.characters.join(" / ")}`);
    }
  } else if (category === "staff") {
    if (Array.isArray(entry?.roles) && entry.roles.length > 0) {
      parts.push(entry.roles.join(" / "));
    }
  } else if (category === "tags") {
    if (Number(entry?.count) > 0) {
      parts.push(`${entry.count} 人标记`);
    }
  } else if (category === "dimensions") {
    parts.push("常用评价维度");
  }
  const detail = parts.join(" · ");
  const hint = "点击插入，Alt+点击复制";
  return detail ? `${detail}（${hint}）` : hint;
}

async function mapWithConcurrency(items, concurrency, worker) {
  if (items.length === 0) {
    return;
  }
  const limit = Math.max(1, Math.min(concurrency, items.length));
  let cursor = 0;
  await Promise.all(
    Array.from({ length: limit }, async () => {
      while (cursor < items.length) {
        const index = cursor++;
        await worker(items[index], index);
      }
    }),
  );
}

function isNotFoundError(reason) {
  return Number(reason?.status) === 404;
}

export async function resolveReviewLexicon(item, options = {}) {
  const requestJson = options.requestJson;
  const bangumiHeaders = {
    Accept: "application/json",
    ...(options.bangumiHeaders ?? {}),
  };
  const timeout = Number(options.timeout) || 9000;
  const maxCharacterDetailLookups =
    options.maxCharacterDetailLookups === undefined
      ? 8
      : Math.max(0, Number(options.maxCharacterDetailLookups) || 0);
  const characterDetailConcurrency =
    Math.max(1, Number(options.characterDetailConcurrency) || 3);
  const fallbackSummary = cleanLexiconSummary(options.fallbackSummary);
  const bilibiliActorsText = String(options.bilibiliActorsText ?? "");
  const bilibiliStaffText = String(options.bilibiliStaffText ?? "");
  const sites = item?.sites ?? item?.externalIds ?? {};
  const bangumiId = parsePositiveInt(sites.bangumi ?? item?.bangumiId);

  const excludeTitles = [
    item?.title,
    item?.titleZh,
    item?.titleNative,
    item?.name,
    item?.name_cn,
    ...(Array.isArray(item?.aliases) ? item.aliases : []),
    ...(Array.isArray(item?.names) ? item.names : []),
    ...(Array.isArray(options.extraTitles) ? options.extraTitles : []),
  ].filter(Boolean);

  if (bangumiId === null || typeof requestJson !== "function") {
    const staff = extractStaffEntries([], bilibiliStaffText);
    const { characters, actors } = extractCharacterAndActorEntries(
      [],
      bilibiliActorsText,
    );
    const info = {
      bangumiId,
      source: "bilibili",
      summary: fallbackSummary,
      characters,
      actors,
      staff,
      tags: [],
    };
    return {
      info: hasReviewLexiconData(info) ? info : null,
      conclusive: false,
      partial: false,
    };
  }

  const fetchBangumi = (path) =>
    requestJson(`${BANGUMI_API_BASE}${path}`, {
      timeout,
      headers: bangumiHeaders,
    });

  const [subjectResult, charactersResult, personsResult] =
    await Promise.allSettled([
      fetchBangumi(`/subjects/${bangumiId}`),
      fetchBangumi(`/subjects/${bangumiId}/characters`),
      fetchBangumi(`/subjects/${bangumiId}/persons`),
    ]);

  const settled = [subjectResult, charactersResult, personsResult];
  const anyFulfilled = settled.some((entry) => entry.status === "fulfilled");
  const rejected = settled.filter((entry) => entry.status === "rejected");
  const allNotFound =
    rejected.length === settled.length &&
    rejected.every((entry) => isNotFoundError(entry.reason));
  const hasTransientError = rejected.some(
    (entry) => !isNotFoundError(entry.reason),
  );

  const subject =
    subjectResult.status === "fulfilled" ? subjectResult.value : null;
  const rawCharacters =
    charactersResult.status === "fulfilled" &&
    Array.isArray(charactersResult.value)
      ? charactersResult.value
      : [];
  const rawPersons =
    personsResult.status === "fulfilled" && Array.isArray(personsResult.value)
      ? personsResult.value
      : [];

  if (subject) {
    excludeTitles.push(
      subject.name,
      subject.name_cn,
      extractInfoboxSimplifiedName(subject.infobox),
    );
  }

  const staff = extractStaffEntries(rawPersons, bilibiliStaffText);
  const extracted = extractCharacterAndActorEntries(
    rawCharacters,
    bilibiliActorsText,
  );

  const lookupTargets = extracted.internalRecords
    .filter((record) => record.needsChineseLookup)
    .slice(0, maxCharacterDetailLookups);

  await mapWithConcurrency(
    lookupTargets,
    characterDetailConcurrency,
    async (record) => {
      try {
        const detail = await fetchBangumi(`/characters/${record.id}`);
        const zhName = resolveEntityChineseName(detail);
        if (
          zhName &&
          normalizeLexiconKey(zhName) !== normalizeLexiconKey(record.text)
        ) {
          record.original = record.original || record.text;
          record.text = zhName;
        }
      } catch {
        // Keep the original Bangumi name if the character detail lookup fails.
      }
    },
  );

  const characters = extracted.internalRecords
    .slice(0, MAX_STORED_CHARACTERS)
    .map((record) => ({
      text: record.text,
      original: record.original,
      role: record.role,
      actor: record.actors[0]?.text ?? "",
    }));
  const actors = buildActorEntriesFromCharacters(extracted.internalRecords);

  const staffNames = staff.flatMap((entry) => [entry.text, entry.original]);
  const tags = subject
    ? filterSubjectTags(subject, {
        excludeTitles,
        excludeNames: staffNames,
      })
    : [];
  const summary =
    cleanLexiconSummary(subject?.summary) || fallbackSummary;

  const info = {
    bangumiId,
    source: anyFulfilled ? "bangumi" : "bilibili",
    summary,
    characters,
    actors,
    staff,
    tags,
  };

  return {
    info: hasReviewLexiconData(info) ? info : null,
    conclusive: (anyFulfilled && !hasTransientError) || allNotFound,
    partial: anyFulfilled && hasTransientError,
  };
}
