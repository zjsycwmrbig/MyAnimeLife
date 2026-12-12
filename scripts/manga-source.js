(() => {
  const CACHE_KEY = "myanimelife.manga-source-cache.v1";
  const CACHE_LIMIT = 300;
  const FINISHED_CACHE_AGE = 14 * 24 * 60 * 60 * 1000;
  const DEFAULT_CACHE_AGE = 24 * 60 * 60 * 1000;
  const LINK_LABELS = [
    ["bangumi", "Bangumi 漫画"],
    ["anilist", "AniList"],
    ["mangaupdates", "MangaUpdates"],
  ];

  const section = document.querySelector("[data-manga-source]");
  if (!section) {
    return;
  }

  const bangumiId = section.dataset.mangaBangumiId?.trim() || "";
  const anilistId = section.dataset.mangaAnilistId?.trim() || "";
  const malId = section.dataset.mangaMalId?.trim() || "";
  const title = section.dataset.mangaTitle?.trim() || "";
  const moduleEndpoint = section.dataset.mangaModule?.trim() || "";

  if ((!bangumiId && !anilistId && !malId) || !moduleEndpoint) {
    return;
  }

  const cacheKey = `bgm:${bangumiId}|al:${anilistId}|mal:${malId}`;

  function readCache() {
    try {
      const raw = window.localStorage.getItem(CACHE_KEY);
      if (!raw) {
        return {};
      }
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : {};
    } catch {
      return {};
    }
  }

  function writeCache(cache) {
    try {
      const trimmed = Object.fromEntries(
        Object.entries(cache)
          .sort(
            (left, right) =>
              Number(right[1]?.updatedAt ?? 0) - Number(left[1]?.updatedAt ?? 0),
          )
          .slice(0, CACHE_LIMIT),
      );
      window.localStorage.setItem(CACHE_KEY, JSON.stringify(trimmed));
    } catch {
      // Ignore storage quota or privacy-mode restrictions.
    }
  }

  function getCachedEntry(key, nowMs) {
    const cache = readCache();
    const entry = cache[key];
    if (!entry || typeof entry !== "object") {
      return { hit: false, info: null };
    }
    const updatedAt = Number(entry.updatedAt);
    if (!Number.isFinite(updatedAt)) {
      return { hit: false, info: null };
    }
    const info = entry.info && typeof entry.info === "object" ? entry.info : null;
    const maxAge =
      info && info.status === "FINISHED" && Number.isInteger(info.chapters)
        ? FINISHED_CACHE_AGE
        : DEFAULT_CACHE_AGE;
    if (nowMs - updatedAt >= maxAge) {
      return { hit: false, info: null };
    }
    return { hit: true, info };
  }

  function setCachedEntry(key, info, nowMs) {
    const cache = readCache();
    cache[key] = { info: info ?? null, updatedAt: nowMs };
    writeCache(cache);
  }

  function appendFact(container, label, value) {
    const wrapper = document.createElement("div");
    const dt = document.createElement("dt");
    dt.textContent = label;
    const dd = document.createElement("dd");
    dd.textContent = value;
    wrapper.append(dt, dd);
    container.append(wrapper);
  }

  function renderMangaSource(info, helpers) {
    const summary = helpers.formatMangaSourceSummary(info);
    if (!summary) {
      section.hidden = true;
      return;
    }

    const titleEl = section.querySelector("[data-manga-name]");
    const originalEl = section.querySelector("[data-manga-original]");
    const factsEl = section.querySelector("[data-manga-facts]");
    const rangeWrap = section.querySelector("[data-manga-range-wrap]");
    const rangeEl = section.querySelector("[data-manga-range]");
    const linksEl = section.querySelector("[data-manga-links]");
    const sourceEl = section.querySelector("[data-manga-attribution]");

    if (titleEl) {
      titleEl.textContent = info.title || title || "原作漫画";
    }
    if (originalEl) {
      if (info.originalTitle) {
        originalEl.textContent = info.originalTitle;
        originalEl.hidden = false;
      } else {
        originalEl.textContent = "";
        originalEl.hidden = true;
      }
    }

    if (factsEl) {
      factsEl.replaceChildren();
      if (summary.statusLabel) {
        appendFact(factsEl, "连载状态", summary.statusLabel);
      }
      if (summary.chapterLabel) {
        appendFact(factsEl, "漫画话数", summary.chapterLabel);
      }
      if (summary.volumeLabel) {
        appendFact(factsEl, "单行本卷数", summary.volumeLabel);
      }
      factsEl.hidden = factsEl.childElementCount === 0;
    }

    if (rangeWrap && rangeEl) {
      if (summary.adaptationText) {
        rangeEl.textContent = summary.adaptationText;
        rangeWrap.hidden = false;
      } else {
        rangeEl.textContent = "";
        rangeWrap.hidden = true;
      }
    }

    if (linksEl) {
      linksEl.replaceChildren();
      for (const [key, label] of LINK_LABELS) {
        const safeUrl = helpers.safeHttpUrl(info.links?.[key]);
        if (!safeUrl) {
          continue;
        }
        const anchor = document.createElement("a");
        anchor.className = "manga-source-link";
        anchor.href = safeUrl;
        anchor.target = "_blank";
        anchor.rel = "noreferrer noopener";
        anchor.textContent = label;
        linksEl.append(anchor);
      }
      linksEl.hidden = linksEl.childElementCount === 0;
    }

    if (sourceEl) {
      sourceEl.textContent = summary.sourceLabel
        ? `数据按需获取自 ${summary.sourceLabel}`
        : "";
      sourceEl.hidden = !summary.sourceLabel;
    }

    section.hidden = false;
  }

  async function init() {
    const resolvedModuleUrl = new URL(moduleEndpoint, window.location.href).href;
    const helpers = await import(resolvedModuleUrl);
    const nowMs = Date.now();
    const cached = getCachedEntry(cacheKey, nowMs);
    if (cached.hit) {
      if (cached.info) {
        renderMangaSource(cached.info, helpers);
      }
      return;
    }

    const result = await helpers.resolveMangaSourceResult({
      bangumiId,
      anilistId,
      malId,
      title,
    });
    if (result.info) {
      setCachedEntry(cacheKey, result.info, Date.now());
      renderMangaSource(result.info, helpers);
    } else if (result.conclusive) {
      setCachedEntry(cacheKey, null, Date.now());
    }
  }

  init().catch(() => {
    section.hidden = true;
  });
})();
