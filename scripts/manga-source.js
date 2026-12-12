(() => {
  const CACHE_KEY = "myanimelife.manga-source-cache.v1";
  const CACHE_LIMIT = 300;
  const FINISHED_CACHE_AGE = 14 * 24 * 60 * 60 * 1000;
  const DEFAULT_CACHE_AGE = 24 * 60 * 60 * 1000;
  const INCONCLUSIVE_MEMORY_AGE = 10 * 60 * 1000;
  const CARD_FETCH_CONCURRENCY = 2;
  const CARD_FETCH_DELAY_MS = 120;
  const LINK_LABELS = [
    ["bangumi", "Bangumi 漫画"],
    ["anilist", "AniList"],
    ["mangaupdates", "MangaUpdates"],
  ];

  const detailSection = document.querySelector("[data-manga-source]");
  const cardNodes = [...document.querySelectorAll("[data-manga-card]")];
  if (!detailSection && cardNodes.length === 0) {
    return;
  }

  const moduleHost =
    detailSection?.dataset.mangaModule
      ? detailSection
      : document.querySelector("[data-manga-module]");
  const moduleEndpoint = moduleHost?.dataset.mangaModule?.trim() || "";
  if (!moduleEndpoint) {
    return;
  }

  const pendingByKey = new Map();
  const inconclusiveAt = new Map();

  function buildKey(meta) {
    if (!meta.bangumiId && !meta.anilistId && !meta.malId) {
      return null;
    }
    return `bgm:${meta.bangumiId}|al:${meta.anilistId}|mal:${meta.malId}`;
  }

  function readElementMeta(element) {
    return {
      bangumiId: element.dataset.mangaBangumiId?.trim() || "",
      anilistId: element.dataset.mangaAnilistId?.trim() || "",
      malId: element.dataset.mangaMalId?.trim() || "",
      title: element.dataset.mangaTitle?.trim() || "",
    };
  }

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
    if (entry && typeof entry === "object") {
      const updatedAt = Number(entry.updatedAt);
      if (Number.isFinite(updatedAt)) {
        const info =
          entry.info && typeof entry.info === "object" ? entry.info : null;
        const maxAge =
          info && info.status === "FINISHED" && Number.isInteger(info.chapters)
            ? FINISHED_CACHE_AGE
            : DEFAULT_CACHE_AGE;
        if (nowMs - updatedAt < maxAge) {
          return { hit: true, info };
        }
      }
    }
    const failedAt = inconclusiveAt.get(key);
    if (failedAt !== undefined && nowMs - failedAt < INCONCLUSIVE_MEMORY_AGE) {
      return { hit: true, info: null };
    }
    return { hit: false, info: null };
  }

  function setCachedEntry(key, info, nowMs) {
    const cache = readCache();
    cache[key] = { info: info ?? null, updatedAt: nowMs };
    writeCache(cache);
  }

  function resolveWithCache(key, meta, helpers) {
    const cached = getCachedEntry(key, Date.now());
    if (cached.hit) {
      return Promise.resolve(cached.info);
    }
    if (pendingByKey.has(key)) {
      return pendingByKey.get(key);
    }
    const request = helpers
      .resolveMangaSourceResult(meta)
      .then((result) => {
        const nowMs = Date.now();
        if (result.info) {
          inconclusiveAt.delete(key);
          setCachedEntry(key, result.info, nowMs);
          return result.info;
        }
        if (result.conclusive) {
          inconclusiveAt.delete(key);
          setCachedEntry(key, null, nowMs);
        } else {
          inconclusiveAt.set(key, nowMs);
        }
        return null;
      })
      .catch(() => {
        inconclusiveAt.set(key, Date.now());
        return null;
      })
      .finally(() => {
        pendingByKey.delete(key);
      });
    pendingByKey.set(key, request);
    return request;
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

  function renderDetailSection(section, info, fallbackTitle, helpers) {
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
      titleEl.textContent = info.title || fallbackTitle || "原作漫画";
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

  function renderCardBadge(card, info, helpers) {
    const badge = card.querySelector("[data-manga-badge]");
    if (!badge) {
      return;
    }
    const formatted = info ? helpers.formatMangaCardLabel(info) : null;
    if (!formatted) {
      badge.textContent = "";
      badge.removeAttribute("title");
      badge.hidden = true;
      return;
    }
    badge.textContent = formatted.label;
    if (formatted.tooltip) {
      badge.title = formatted.tooltip;
    } else {
      badge.removeAttribute("title");
    }
    badge.hidden = false;
  }

  function hydrateCards(cards, helpers) {
    const cardsByKey = new Map();
    const metaByKey = new Map();
    const queuedKeys = new Set();
    const queue = [];
    let activeCount = 0;

    function isCardVisible(card) {
      return !card.hidden && card.isConnected;
    }

    function applyKeyResult(key, info) {
      const group = cardsByKey.get(key) ?? [];
      for (const card of group) {
        card.dataset.mangaResolved = "true";
        renderCardBadge(card, info, helpers);
      }
    }

    function pumpQueue() {
      while (activeCount < CARD_FETCH_CONCURRENCY && queue.length > 0) {
        const key = queue.shift();
        queuedKeys.delete(key);
        const group = cardsByKey.get(key) ?? [];
        if (!group.some(isCardVisible)) {
          continue;
        }
        const cached = getCachedEntry(key, Date.now());
        if (cached.hit) {
          applyKeyResult(key, cached.info);
          continue;
        }
        activeCount += 1;
        resolveWithCache(key, metaByKey.get(key), helpers)
          .then((info) => {
            applyKeyResult(key, info);
          })
          .finally(() => {
            window.setTimeout(() => {
              activeCount -= 1;
              pumpQueue();
            }, CARD_FETCH_DELAY_MS);
          });
      }
    }

    function enqueueCard(card) {
      const key = card.dataset.mangaKey;
      if (!key || !isCardVisible(card)) {
        return;
      }
      const cached = getCachedEntry(key, Date.now());
      if (cached.hit) {
        applyKeyResult(key, cached.info);
        return;
      }
      if (queuedKeys.has(key) || pendingByKey.has(key)) {
        return;
      }
      queuedKeys.add(key);
      queue.push(key);
      pumpQueue();
    }

    const observer =
      "IntersectionObserver" in window
        ? new IntersectionObserver(
            (entries) => {
              for (const entry of entries) {
                if (!entry.isIntersecting) {
                  continue;
                }
                const card = entry.target;
                if (!isCardVisible(card)) {
                  continue;
                }
                observer.unobserve(card);
                enqueueCard(card);
              }
            },
            { rootMargin: "140px 0px" },
          )
        : null;

    function inspectCard(card) {
      const key = card.dataset.mangaKey;
      if (!key || card.dataset.mangaResolved === "true") {
        return;
      }
      const cached = getCachedEntry(key, Date.now());
      if (cached.hit) {
        card.dataset.mangaResolved = "true";
        renderCardBadge(card, cached.info, helpers);
        return;
      }
      if (!isCardVisible(card)) {
        return;
      }
      if (observer) {
        observer.observe(card);
      } else {
        enqueueCard(card);
      }
    }

    for (const card of cards) {
      const meta = readElementMeta(card);
      const key = buildKey(meta);
      if (!key) {
        continue;
      }
      card.dataset.mangaKey = key;
      if (!cardsByKey.has(key)) {
        cardsByKey.set(key, []);
        metaByKey.set(key, meta);
      }
      cardsByKey.get(key).push(card);
      inspectCard(card);
    }

    if ("MutationObserver" in window) {
      const containers = new Set(
        cards.map((card) => card.parentElement).filter(Boolean),
      );
      const visibilityObserver = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          if (
            mutation.type === "attributes" &&
            mutation.target instanceof HTMLElement &&
            mutation.target.hasAttribute("data-manga-card") &&
            !mutation.target.hidden
          ) {
            inspectCard(mutation.target);
          }
        }
      });
      for (const container of containers) {
        visibilityObserver.observe(container, {
          subtree: true,
          attributes: true,
          attributeFilter: ["hidden"],
        });
      }
    }
  }

  async function init() {
    const resolvedModuleUrl = new URL(moduleEndpoint, window.location.href).href;
    const helpers = await import(resolvedModuleUrl);

    if (detailSection) {
      const meta = readElementMeta(detailSection);
      const key = buildKey(meta);
      if (key) {
        const info = await resolveWithCache(key, meta, helpers);
        if (info) {
          renderDetailSection(detailSection, info, meta.title, helpers);
        }
      }
    }

    if (cardNodes.length > 0) {
      hydrateCards(cardNodes, helpers);
    }
  }

  init().catch(() => {
    if (detailSection) {
      detailSection.hidden = true;
    }
  });
})();
