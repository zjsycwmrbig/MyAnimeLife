(() => {
  const CACHE_KEY = "myanimelife.manga-source-cache.v1";
  const LOCAL_APPEARANCE_KEY = "myanimelife.appearance.preferences";
  const CACHE_LIMIT = 300;
  const FINISHED_CACHE_AGE = 14 * 24 * 60 * 60 * 1000;
  const DEFAULT_CACHE_AGE = 24 * 60 * 60 * 1000;
  const INCONCLUSIVE_MEMORY_AGE = 10 * 60 * 1000;
  const CARD_FETCH_CONCURRENCY = 2;
  const CARD_FETCH_DELAY_MS = 120;
  const COPIED_RESET_MS = 1800;
  const SVG_NS = "http://www.w3.org/2000/svg";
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

  const moduleHost = detailSection?.dataset.mangaModule
    ? detailSection
    : document.querySelector("[data-manga-module]");
  const moduleEndpoint = moduleHost?.dataset.mangaModule?.trim() || "";
  if (!moduleEndpoint) {
    return;
  }

  const pendingByKey = new Map();
  const inconclusiveAt = new Map();
  const copiedTimers = new WeakMap();
  let toastElement = null;
  let toastTimer = null;

  function createSvgIcon(kind, className) {
    const svg = document.createElementNS(SVG_NS, "svg");
    svg.setAttribute("viewBox", "0 0 24 24");
    svg.setAttribute("fill", "none");
    svg.setAttribute("stroke", "currentColor");
    svg.setAttribute("stroke-width", "1.8");
    svg.setAttribute("stroke-linecap", "round");
    svg.setAttribute("stroke-linejoin", "round");
    svg.setAttribute("aria-hidden", "true");
    if (className) {
      svg.setAttribute("class", className);
    }

    const add = (tag, attrs) => {
      const node = document.createElementNS(SVG_NS, tag);
      for (const [key, value] of Object.entries(attrs)) {
        node.setAttribute(key, value);
      }
      svg.append(node);
    };

    if (kind === "book") {
      add("path", { d: "M2 4h6a4 4 0 0 1 4 4v12a3 3 0 0 0-3-3H2z" });
      add("path", { d: "M22 4h-6a4 4 0 0 0-4 4v12a3 3 0 0 1 3-3h7z" });
    } else if (kind === "check") {
      add("polyline", { points: "20 6 9 17 4 12" });
    } else {
      add("rect", { x: "9", y: "9", width: "11", height: "11", rx: "2" });
      add("path", {
        d: "M15 9V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v7a2 2 0 0 0 2 2h3",
      });
    }
    return svg;
  }

  function readPromptConfig(helpers) {
    let embedded = null;
    try {
      const script = document.querySelector("#manga-prompt-config");
      if (script?.textContent) {
        embedded = JSON.parse(script.textContent);
      }
    } catch {
      embedded = null;
    }

    let localOverride = null;
    try {
      const raw = window.localStorage.getItem(LOCAL_APPEARANCE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed?.mangaPrompt && typeof parsed.mangaPrompt === "object") {
          localOverride = parsed.mangaPrompt;
        }
      }
    } catch {
      localOverride = null;
    }

    return helpers.normalizeMangaPromptConfig(localOverride ?? embedded);
  }

  async function copyText(text) {
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(text);
        return true;
      } catch {
        // Fall back to execCommand when Clipboard API is restricted.
      }
    }
    try {
      const textarea = document.createElement("textarea");
      textarea.value = text;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.top = "-9999px";
      textarea.style.opacity = "0";
      document.body.append(textarea);
      textarea.focus();
      textarea.select();
      const ok = document.execCommand("copy");
      textarea.remove();
      return Boolean(ok);
    } catch {
      return false;
    }
  }

  function showCopyToast(message) {
    if (!toastElement) {
      toastElement = document.createElement("div");
      toastElement.className = "manga-copy-toast";
      toastElement.setAttribute("role", "status");
      toastElement.setAttribute("aria-live", "polite");
      document.body.append(toastElement);
    }
    toastElement.textContent = message;
    toastElement.classList.add("is-visible");
    window.clearTimeout(toastTimer);
    toastTimer = window.setTimeout(() => {
      toastElement?.classList.remove("is-visible");
    }, 2200);
  }

  function copyFeedbackLabel(meta) {
    const title = meta.title ? `《${meta.title}》` : "";
    if (meta.isWatching) {
      if (meta.watchedEpisode === 0) {
        return `已复制${title}（待看）追漫提示词`;
      }
      if (Number.isInteger(meta.watchedEpisode) && meta.watchedEpisode > 0) {
        return `已复制${title}（第 ${meta.watchedEpisode} 集）追漫提示词`;
      }
      return `已复制${title}（正在追）追漫提示词`;
    }
    return `已复制${title}（已看完）追漫提示词`;
  }

  function flashButtonCopied(button, restore) {
    const prevTimer = copiedTimers.get(button);
    if (prevTimer) {
      window.clearTimeout(prevTimer);
    }
    button.classList.add("is-copied");
    const timer = window.setTimeout(() => {
      button.classList.remove("is-copied");
      restore();
      copiedTimers.delete(button);
    }, COPIED_RESET_MS);
    copiedTimers.set(button, timer);
  }

  function buildKey(meta) {
    if (!meta.bangumiId && !meta.anilistId && !meta.malId) {
      return null;
    }
    return `bgm:${meta.bangumiId}|al:${meta.anilistId}|mal:${meta.malId}`;
  }

  function parseOptionalEpisode(raw) {
    const text = String(raw ?? "").trim();
    if (!/^\d+$/u.test(text)) {
      return null;
    }
    const parsed = Number.parseInt(text, 10);
    return Number.isSafeInteger(parsed) && parsed >= 0 ? parsed : null;
  }

  function readElementMeta(element) {
    const isWatching = element.dataset.mangaWatching === "true";
    return {
      bangumiId: element.dataset.mangaBangumiId?.trim() || "",
      anilistId: element.dataset.mangaAnilistId?.trim() || "",
      malId: element.dataset.mangaMalId?.trim() || "",
      title: element.dataset.mangaTitle?.trim() || "",
      seasonLabel: element.dataset.mangaSeason?.trim() || "",
      isWatching,
      watchedEpisode: isWatching
        ? parseOptionalEpisode(element.dataset.mangaWatchedEpisode)
        : null,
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
              Number(right[1]?.updatedAt ?? 0) -
              Number(left[1]?.updatedAt ?? 0),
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

  function setCopyButtonContent(button, copied) {
    button.replaceChildren(
      createSvgIcon(copied ? "check" : "copy"),
      document.createTextNode(copied ? "已复制提示词" : "复制提示词"),
    );
  }

  function renderDetailSection(section, info, meta, helpers) {
    const summary = helpers.formatMangaSourceSummary(info);
    if (!summary) {
      section.hidden = true;
      return;
    }

    const titleEl = section.querySelector("[data-manga-name]");
    const originalEl = section.querySelector("[data-manga-original]");
    const factsTrigger = section.querySelector("[data-manga-facts-trigger]");
    const factsEl = section.querySelector("[data-manga-facts]");
    const rangeWrap = section.querySelector("[data-manga-range-wrap]");
    const rangeEl = section.querySelector("[data-manga-range]");
    const linksEl = section.querySelector("[data-manga-links]");
    const copyBtn = section.querySelector("[data-manga-copy-prompt]");
    const sourceEl = section.querySelector("[data-manga-attribution]");

    if (titleEl) {
      titleEl.textContent = info.title || meta.title || "原作漫画";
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
      const isEmpty = factsEl.childElementCount === 0;
      if (factsTrigger) {
        factsTrigger.hidden = isEmpty;
      } else {
        factsEl.hidden = isEmpty;
      }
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
    }

    const handleCopy = async () => {
      const prompt = helpers.buildMangaPrompt(
        {
          title: meta.title,
          seasonLabel: meta.seasonLabel,
          isWatching: meta.isWatching,
          watchedEpisode: meta.watchedEpisode,
          mangaInfo: info,
        },
        readPromptConfig(helpers),
      );
      const copied = await copyText(prompt);
      if (!copied) {
        showCopyToast("复制失败，请检查浏览器剪贴板权限");
        return;
      }
      if (copyBtn) {
        setCopyButtonContent(copyBtn, true);
        flashButtonCopied(copyBtn, () => setCopyButtonContent(copyBtn, false));
      }
      if (factsTrigger) {
        flashButtonCopied(factsTrigger, () => {});
      }
      showCopyToast(copyFeedbackLabel(meta));
    };

    if (copyBtn) {
      setCopyButtonContent(copyBtn, false);
      copyBtn.onclick = handleCopy;
    }
    if (factsTrigger) {
      factsTrigger.onclick = handleCopy;
    }

    section.hidden = false;
  }

  function populateBadgeDom(badge, text, copied) {
    const textNode = document.createElement("span");
    textNode.className = "card-manga-text";
    textNode.textContent = text;
    badge.replaceChildren(
      createSvgIcon("book", "card-manga-icon"),
      textNode,
      createSvgIcon(copied ? "check" : "copy", "card-manga-action-icon"),
    );
  }

  function renderCardBadge(card, meta, info, helpers) {
    const badge = card.querySelector("[data-manga-badge]");
    if (!badge) {
      return;
    }
    const formatted = info ? helpers.formatMangaCardLabel(info) : null;
    if (!formatted) {
      badge.replaceChildren();
      badge.removeAttribute("title");
      badge.removeAttribute("aria-label");
      badge.onclick = null;
      badge.hidden = true;
      return;
    }
    populateBadgeDom(badge, formatted.label, false);
    const fullTooltip = formatted.tooltip
      ? `${formatted.tooltip}｜点击复制追漫提示词`
      : "点击复制追漫提示词";
    badge.title = fullTooltip;
    badge.setAttribute("aria-label", `${formatted.label}，点击复制追漫提示词`);
    badge.onclick = async (event) => {
      event.preventDefault();
      event.stopPropagation();
      const prompt = helpers.buildMangaPrompt(
        {
          title: meta.title,
          seasonLabel: meta.seasonLabel,
          isWatching: meta.isWatching,
          watchedEpisode: meta.watchedEpisode,
          mangaInfo: info,
        },
        readPromptConfig(helpers),
      );
      const copied = await copyText(prompt);
      if (!copied) {
        showCopyToast("复制失败，请检查浏览器剪贴板权限");
        return;
      }
      populateBadgeDom(badge, "已复制提示词", true);
      flashButtonCopied(badge, () =>
        populateBadgeDom(badge, formatted.label, false),
      );
      showCopyToast(copyFeedbackLabel(meta));
    };
    badge.hidden = false;
  }

  function hydrateCards(cards, helpers) {
    const cardsByKey = new Map();
    const metaByCard = new WeakMap();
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
        renderCardBadge(card, metaByCard.get(card), info, helpers);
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
        renderCardBadge(card, metaByCard.get(card), cached.info, helpers);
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
      metaByCard.set(card, meta);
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
          renderDetailSection(detailSection, info, meta, helpers);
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
