import {
  BookOpen,
  Bot,
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleHelp,
  CloudDownload,
  Copy,
  Database,
  ExternalLink,
  FastForward,
  Github,
  GitBranch,
  GitFork,
  GripHorizontal,
  KeyRound,
  List,
  MessageSquareText,
  Minus,
  PanelRightClose,
  RefreshCw,
  RotateCcw,
  Save,
  ScanSearch,
  Search,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  Star,
  Trash2,
  Tv,
  LoaderCircle,
  Info,
  X,
} from "lucide";
import { createElement as createLucideElement } from "lucide";
import panelStyles from "./panel.css";
import {
  INDEX_SOURCES,
  UPDATE_FREQUENCIES,
} from "../core/settings.js";
import {
  AI_REVIEW_PLACEHOLDERS,
  DEFAULT_AI_REVIEW_CONFIG,
  MAX_AI_REVIEW_PAGE_CONTEXT_CHARS,
  MIN_AI_REVIEW_PAGE_CONTEXT_CHARS,
  POLISH_QUICK_TWEAKS,
  REVIEW_AI_LENGTH_OPTIONS,
  REVIEW_AI_MODES,
  REVIEW_AI_STYLE_OPTIONS,
  applyAiReviewText,
  buildReviewAiContextSnapshot,
  hasAiReviewApiKey,
  isAiReviewReady,
  normalizeAiReviewConfig,
  summarizeReviewAiContext,
} from "../core/review-ai.js";
import { createReviewAiService } from "../core/review-ai-cache.js";
import { normalizeCoverUrl } from "../core/cover-url.js";
import { seasonLabelFromItem } from "../core/season.js";
import {
  DEFAULT_MANGA_PROMPT_CONFIG,
  buildMangaPrompt,
  formatMangaSourceSummary,
  normalizeMangaTitle,
  safeHttpUrl,
} from "../../../scripts/manga-source-data.mjs";
import {
  ALL_TAB_LIMITS,
  CATEGORY_INITIAL_LIMIT,
  DEFAULT_REVIEW_DIMENSIONS,
  LEXICON_CATEGORIES,
  cleanLexiconSummary,
  formatLexiconEntryTooltip,
  insertLexiconTerm,
  matchesLexiconFilter,
} from "../../../scripts/review-lexicon-data.mjs";
import {
  AlreadyArchivedError,
  DuplicateRecordError,
  FINE_GRAINED_TOKEN_URL,
  GITHUB_PAGES_DOCS_URL,
  TEMPLATE_REPOSITORY,
  TEMPLATE_GENERATE_URL,
  parseGithubRepository,
} from "../core/github-records.js";
import {
  ANIME_JSONL_PATH,
  WATCHING_JSONL_PATH,
} from "../core/record-jsonl.js";
import {
  MAX_WATCHED_EPISODE,
  WATCH_MODES,
  WATCHING_SHELF_FILTERS,
  WATCHING_SHELF_PAGE_SIZE,
  buildEpisodePageModel,
  buildWatchingShelfPageModel,
  episodePageForValue,
  extractItemTotalEpisodes,
  formatWatchedEpisode,
  filterWatchingShelfRecords,
  formatWatchedEpisodeProgress,
  hasNumericRating,
  inferWatchMode,
  isDraftAlreadyArchived,
  isInitialOpenDraft,
  isPendingUnsyncedDraft,
  matchesRemoteRecordContent,
  normalizeWatchMode,
  normalizeWatchingShelfRecords,
  resolveWatchingRepoConfig,
  parseWatchedEpisodeInput,
  resolveLatestWatchableEpisode,
  sanitizeWatchedEpisode,
} from "../core/watching.js";
import { toErrorMessage } from "../core/network.js";
import { INDEX_STATES } from "../index/index-service.js";
import {
  cleanPageText,
  collectCleanedPageText,
  collectLivePageComments,
  detectPageKind,
} from "../recognizers/page-context.js";
import { SITE_MODES } from "../core/site-allowlist.js";

const WATCHING_SHELF_CACHE_KEY = "bangumi-scout.watching-shelf.v1";
const WATCHING_SHELF_CACHE_TTL_MS = 2 * 60 * 1000;

function readStorageRaw(key, fallback = "") {
  if (typeof GM_getValue === "function") {
    return GM_getValue(key, fallback);
  }
  try {
    return localStorage.getItem(key) ?? fallback;
  } catch {
    return fallback;
  }
}

function writeStorageRaw(key, value) {
  if (typeof GM_setValue === "function") {
    GM_setValue(key, value);
    return;
  }
  try {
    localStorage.setItem(key, value);
  } catch {
    // Shelf cache stays in memory when browser storage is blocked.
  }
}

function watchingRecordToItem(record) {
  const sites = {};
  const ext = record?.externalIds ?? {};
  if (ext.bangumi) {
    sites.bangumi = String(ext.bangumi);
  }
  if (ext.bilibiliSeason) {
    sites.bilibili = String(ext.bilibiliSeason);
  }
  if (ext.bilibiliMedia) {
    sites.bilibiliMedia = String(ext.bilibiliMedia);
  }
  if (ext.anilist) {
    sites.anilist = String(ext.anilist);
  }
  if (ext.mal) {
    sites.mal = String(ext.mal);
  }
  const matchedTitle = String(record?.matchedTitle ?? record?.match?.matchedTitle ?? "").trim();
  const displayTitle = String(record?.title ?? "").trim() || matchedTitle;
  const names = [...new Set([displayTitle, matchedTitle].filter(Boolean))];
  return {
    id: String(record.id),
    title: matchedTitle || displayTitle,
    titleTranslate: displayTitle ? { "zh-Hans": [displayTitle] } : {},
    names,
    coverUrl: normalizeCoverUrl(record?.coverUrl),
    sites,
    season: record?.season ?? null,
    begin: record?.season?.begin ?? "",
    end: record?.season?.end ?? "",
    year: record?.season?.year ?? null,
    type: "tv",
  };
}

function watchingRecordMatchesItem(record, targetId, item = null) {
  const cleanedTarget = String(targetId ?? "").trim();
  if (cleanedTarget && String(record?.id ?? "") === cleanedTarget) {
    return true;
  }
  const ext = record?.externalIds ?? {};
  const sites = item?.sites ?? {};
  if (ext.bangumi && sites.bangumi && String(ext.bangumi) === String(sites.bangumi)) {
    return true;
  }
  if (ext.bilibiliSeason && sites.bilibili && String(ext.bilibiliSeason) === String(sites.bilibili)) {
    return true;
  }
  if (ext.anilist && sites.anilist && String(ext.anilist) === String(sites.anilist)) {
    return true;
  }
  if (ext.mal && sites.mal && String(ext.mal) === String(sites.mal)) {
    return true;
  }
  return false;
}

const TYPE_LABELS = {
  tv: "TV",
  web: "WEB",
  movie: "剧场版",
  ova: "OVA",
  oad: "OAD",
  music: "音乐",
  unknown: "番剧",
};

const SOURCE_LABELS = {
  "regex:json-ld": "结构化数据",
  "regex:site-title": "站点标题",
  "regex:open-graph": "Open Graph",
  "regex:heading": "页面标题",
  "regex:document-title": "网页标题",
  "regex:summary-mention": "简介提及",
  "regex:comment-mention": "评论提及",
  "regex:page-mention": "页面提及",
  "regex:breadcrumb": "面包屑",
  "regex:fallback": "备用标题",
  "bilibili:media-id": "B站 ID",
  "bilibili:pgc-api": "B站接口",
  "bilibili:title": "B站标题",
  deepseek: "DeepSeek",
};

function sourceLabel(source) {
  return SOURCE_LABELS[source] ?? String(source ?? "页面线索");
}

function itemDisplayTitle(item) {
  const chineseName = item?.names?.find((name) =>
    /[\u3400-\u9fff]/u.test(String(name ?? "")),
  );
  return item?.displayTitle || chineseName || item?.title || "";
}

function element(tag, options = {}, children = []) {
  const node = document.createElement(tag);
  if (options.className) {
    node.className = options.className;
  }
  if (options.text !== undefined) {
    node.textContent = String(options.text);
  }
  for (const [key, value] of Object.entries(options.attrs ?? {})) {
    if (value !== undefined && value !== null) {
      node.setAttribute(key, String(value));
    }
  }
  for (const [key, value] of Object.entries(options.dataset ?? {})) {
    node.dataset[key] = String(value);
  }
  for (const property of [
    "type",
    "name",
    "value",
    "placeholder",
    "checked",
    "disabled",
    "autocomplete",
    "min",
    "max",
    "step",
    "rows",
    "maxLength",
  ]) {
    if (options[property] !== undefined) {
      node[property] = options[property];
    }
  }
  for (const [event, handler] of Object.entries(options.on ?? {})) {
    node.addEventListener(event, handler);
  }
  for (const child of children) {
    if (child === null || child === undefined) {
      continue;
    }
    node.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return node;
}

function icon(iconNode, className = "") {
  const node = createLucideElement(iconNode);
  node.classList.add("lucide");
  if (className) {
    node.classList.add(className);
  }
  node.setAttribute("aria-hidden", "true");
  return node;
}

function iconButton(label, iconNode, handler, className = "scout-icon-button") {
  return element(
    "button",
    {
      className,
      attrs: {
        type: "button",
        title: label,
        "aria-label": label,
      },
      on: { click: handler },
    },
    [icon(iconNode)],
  );
}

function button(label, iconNode, handler, options = {}) {
  const node = element(
    "button",
    {
      className: "scout-button",
      dataset: options.variant ? { variant: options.variant } : {},
      attrs: { type: options.type ?? "button" },
      disabled: options.disabled,
      on: { click: handler },
    },
    [iconNode ? icon(iconNode) : null, label],
  );
  if (options.iconRef) {
    options.iconRef.current = node.querySelector(".lucide");
  }
  return node;
}

function formatConfidence(value) {
  return `${Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 100)}%`;
}

function clampNumber(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

function recordTimestamp(record) {
  const timestamp = Date.parse(String(record?.updatedAt ?? ""));
  return Number.isFinite(timestamp) ? timestamp : 0;
}

function hasRecordContent(record) {
  const rating = record?.rating;
  return (
    (rating !== null &&
      rating !== undefined &&
      rating !== "" &&
      Number.isFinite(Number(rating)) &&
      Number(rating) >= 0) ||
    Boolean(String(record?.review ?? "").trim()) ||
    sanitizeWatchedEpisode(record?.watchedEpisode, null) !== null
  );
}

function formatRecordTime(value) {
  const timestamp = Date.parse(String(value ?? ""));
  if (!Number.isFinite(timestamp)) {
    return "";
  }
  return new Date(timestamp).toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function confidenceTone(value) {
  if (value >= 0.72) {
    return "good";
  }
  if (value >= 0.45) {
    return "warn";
  }
  return "bad";
}

function stateTone(status) {
  if (
    status === INDEX_STATES.READY ||
    status === INDEX_STATES.LOADING ||
    status === INDEX_STATES.CHECKING ||
    status === INDEX_STATES.UPDATING
  ) {
    if (status === INDEX_STATES.READY) {
      return "good";
    }
    return "warn";
  }
  if (status === INDEX_STATES.ERROR) {
    return "bad";
  }
  return "none";
}

function option(value, label, selected) {
  return element("option", { value, text: label, checked: selected });
}

function feedbackIcon(tone) {
  if (tone === "success") {
    return CircleCheck;
  }
  if (tone === "error") {
    return CircleAlert;
  }
  if (tone === "warning") {
    return CircleHelp;
  }
  if (tone === "progress") {
    return LoaderCircle;
  }
  return Info;
}

export class ScoutPanel {
  constructor(options) {
    this.settingsStore = options.settingsStore;
    this.indexService = options.indexService;
    this.recognizer = options.recognizer;
    this.personalRecordStore = options.personalRecordStore;
    this.recognitionCache = options.recognitionCache;
    this.coverResolver = options.coverResolver;
    this.episodeCountResolver = options.episodeCountResolver;
    this.mangaSourceResolver = options.mangaSourceResolver;
    this.reviewLexiconResolver = options.reviewLexiconResolver;
    this.reviewAiService = options.reviewAiService ?? createReviewAiService();
    this.githubRecords = options.githubRecords;
    this.siteMode =
      options.siteMode === SITE_MODES.PASSIVE
        ? SITE_MODES.PASSIVE
        : SITE_MODES.FLOATING;
    this.onOpen = options.onOpen;
    this.onRecognize = options.onRecognize;
    this.onSettingsSaved = options.onSettingsSaved;
    this.onUpdateIndex = options.onUpdateIndex;
    this.onClearIndex = options.onClearIndex;
    this.onScanCards = options.onScanCards;
    this.indexState = this.indexService.getState();
    this.currentResult = null;
    this.selectedResult = null;
    this.recordItem = null;
    this.recognitionDraftPageUrl = null;
    this.recognitionDraftCrossPage = false;
    this.autoRestoredDraft = false;
    this.watchingOverviewRecords = [];
    this.watchingOverviewPage = 0;
    this.watchingOverviewFilter = WATCHING_SHELF_FILTERS.ALL;
    this.watchingOverviewLoading = false;
    this.watchingOverviewRequestId = 0;
    this.watchingCopyTimers = new WeakMap();
    this.watchingCompletingIds = new Set();
    this.pendingWatchingSeed = null;
    this.reviewSelectionRange = null;
    this.reviewLexiconOpen = false;
    this.reviewLexiconTab = "all";
    this.reviewLexiconFilter = "";
    this.reviewLexiconExpanded = new Set();
    this.reviewLexiconLoading = false;
    this.reviewLexiconError = false;
    this.reviewLexiconPartial = false;
    this.reviewLexiconItemId = null;
    this.reviewLexiconData = null;
    this.reviewLexiconRequestId = 0;
    this.reviewLexiconFlashTimers = new WeakMap();
    this.reviewAiOpen = false;
    this.reviewAiMode = REVIEW_AI_MODES.SUGGEST;
    this.reviewAiModeTouchedItemId = null;
    this.reviewAiItemId = null;
    this.reviewAiSuggestLoading = false;
    this.reviewAiSuggestError = "";
    this.reviewAiSuggestData = null;
    this.reviewAiSuggestFromCache = false;
    this.reviewAiSuggestContextMeta = null;
    this.reviewAiSuggestKey = null;
    this.reviewAiSuggestRequestId = 0;
    this.reviewAiAutoTriggeredItemId = null;
    this.reviewAiPolishLoading = false;
    this.reviewAiPolishError = "";
    this.reviewAiPolishData = null;
    this.reviewAiPolishContextMeta = null;
    this.reviewAiPolishTweak = "";
    this.reviewAiPolishRequestId = 0;
    this.reviewAiUndoValue = null;
    this.reviewAiCopyTimers = new WeakMap();
    this.recordRemoteLoadInFlight = false;
    this.recordRating = null;
    this.recordMode = WATCH_MODES.ARCHIVED;
    this.recordModeSource = "auto";
    this.recordInferredMode = WATCH_MODES.ARCHIVED;
    this.recordInferredReason = "";
    this.recordWatchedEpisode = null;
    this.recordTotalEpisodes = null;
    this.recordTotalEpisodesSource = "idle";
    this.recordAiredEpisodes = null;
    this.recordAiredEpisodesSource = "idle";
    this.recordEpisodesCompleted = false;
    this.pendingCatchUpToLatest = false;
    this.episodeLatestIconState = "latest";
    this.episodePickerOpen = false;
    this.episodePickerPage = 0;
    this.episodeLoadRequestId = 0;
    this.recordRemoteSource = null;
    this.recordDirty = false;
    this.recordRemoteRecord = null;
    this.pendingGithubSave = null;
    this.pendingDeleteRecordId = null;
    this.draftSaveTimer = null;
    this.recordLoadRequestId = 0;
    this.recordSaving = false;
    this.recordDeleting = false;
    this.githubConnectionChecking = false;
    this.githubTemplateChecking = false;
    this.githubConnectionChecked = false;
    this.githubLastSyncedAt = "";
    this.manualSearchRows = [];
    this.candidateCollapsed = false;
    this.batchCards = [];
    this.batchRenderTimer = null;
    this.batchProgressRenderTimer = null;
    this.batchScanRequestId = 0;
    this.batchSelectedIds = new Set();
    this.batchVisibleLimit = 50;
    this.batchLoading = false;
    this.batchImporting = false;
    this.batchMessage = "";
    this.batchMessageTone = "";
    this.batchDiagnostics = [];
    this.batchTotal = 0;
    this.batchProgress = null;
    this.pageKind = "generic";
    this.presentationPageKind = null;
    this.coverRequestId = 0;
    this.mangaRequestId = 0;
    this.currentMangaInfo = null;
    this.currentMangaItem = null;
    this.mangaCopyTimer = null;
    this.busy = false;
    this.searchTimer = null;
    this.dragState = null;
    this.resizeState = null;
    this.launcherDragState = null;
    this.suppressLauncherClick = false;
    this.dockedSide = null;
    this.panelHasCustomPosition = false;
    this.launcherDockPinnedBottom = false;
    this.playerFullscreenObserver = null;
    this.observedFullscreenPlayer = null;
    this.playerLookupObserver = null;
    this.fullscreenHidden = false;
    const initialUi = this.settingsStore.get().ui;
    this.panelWidth = initialUi.panelWidth;
    this.panelHeight = initialUi.panelHeight;
    this.currentCoverUrl = null;
  }

  mount() {
    const existing = document.getElementById("bangumi-scout-host");
    if (existing) {
      this.host = existing;
      this.shadow = existing.shadowRoot;
      return;
    }

    this.host = element("div", { attrs: { id: "bangumi-scout-host" } });
    this.shadow = this.host.attachShadow({ mode: "open" });
    this.shadow.append(element("style", { text: panelStyles }));

    this.launcherDot = element("span", {
      className: "scout-launcher-dot",
      dataset: { tone: "none" },
    });
    this.launcherLabel = element("span", {
      className: "scout-launcher-label",
      text: "番剧",
    });
    this.launcherIconNode = icon(ScanSearch);
    this.launcher = element(
      "button",
      {
        className: "scout-launcher",
        attrs: {
          type: "button",
          title: "Bangumi Scout",
          "aria-label": "打开 Bangumi Scout",
          "aria-expanded": "false",
        },
        on: {
          click: () => {
            if (this.suppressLauncherClick) {
              this.suppressLauncherClick = false;
              return;
            }
            this.toggle();
          },
          pointerdown: (event) => this.startLauncherDrag(event),
          pointermove: (event) => this.moveLauncher(event),
          pointerup: (event) => this.finishLauncherDrag(event),
          pointercancel: (event) => this.finishLauncherDrag(event),
        },
      },
      [this.launcherIconNode, this.launcherLabel, this.launcherDot],
    );

    this.panelStatus = element("p", {
      className: "scout-brand-state",
      text: "本地索引准备中",
    });
    this.recognitionView = this.buildRecognitionView();
    this.panelBody = element("div", { className: "scout-body" }, [
      this.recognitionView,
    ]);
    this.settingsView = null;
    this.settingsBody = element("div", { className: "scout-body" });

    this.brandIconNode = icon(ScanSearch);
    this.panelBrandMark = element(
      "div",
      { className: "scout-brand-mark" },
      [this.brandIconNode],
    );
    this.brandTitle = element("h1", {
      className: "scout-brand-title",
      text: "Bangumi Scout",
    });
    this.panelHeader = element(
      "header",
      {
        className: "scout-header scout-panel-header",
        attrs: { title: "拖动面板" },
        on: {
          pointerdown: (event) => this.startPanelDrag(event),
          pointermove: (event) => this.movePanel(event),
          pointerup: (event) => this.finishPanelDrag(event),
          pointercancel: (event) => this.finishPanelDrag(event),
        },
      },
      [
        this.panelBrandMark,
        element("div", { className: "scout-brand" }, [
          this.brandTitle,
          this.panelStatus,
        ]),
        element(
          "span",
          {
            className: "scout-drag-indicator",
            attrs: { "aria-hidden": "true" },
          },
          [icon(GripHorizontal)],
        ),
        iconButton(
          "隐藏到侧边栏",
          PanelRightClose,
          () => this.hideToSide(),
          "scout-icon-button scout-dock-button",
        ),
        iconButton("关闭", X, () => this.close()),
      ],
    );

    this.panel = element(
      "section",
      {
        className: "scout-panel",
        attrs: {
          hidden: "",
          "aria-label": "Bangumi Scout 番剧识别",
        },
      },
      [
        this.panelHeader,
        this.panelBody,
        element("button", {
          className: "scout-resize-handle",
          attrs: {
            type: "button",
            title: "拖拽调整面板大小",
            "aria-label": "拖拽调整面板大小",
          },
          on: {
            pointerdown: (event) => this.startPanelResize(event),
            pointermove: (event) => this.movePanelResize(event),
            pointerup: (event) => this.finishPanelResize(event),
            pointercancel: (event) => this.finishPanelResize(event),
          },
        }),
      ],
    );

    this.settingsWindowStatus = element("p", {
      className: "scout-brand-state",
      text: "脚本设置",
    });
    this.settingsWindow = element(
      "section",
      {
        className: "scout-settings-window",
        attrs: {
          hidden: "",
          role: "dialog",
          "aria-modal": "true",
          "aria-label": "Bangumi Scout 设置",
        },
      },
      [
        element("header", { className: "scout-header" }, [
          element("div", { className: "scout-brand-mark" }, [icon(Settings2)]),
          element("div", { className: "scout-brand" }, [
            element("h2", {
              className: "scout-brand-title",
              text: "Bangumi Scout 设置",
            }),
            this.settingsWindowStatus,
          ]),
          iconButton("关闭设置", X, () => this.closeSettings()),
        ]),
        this.settingsBody,
      ],
    );
    this.settingsBackdrop = element("div", {
      className: "scout-settings-backdrop",
      attrs: { hidden: "" },
      on: { click: () => this.closeSettings() },
    });

    this.coverViewerImage = element("img", {
      className: "scout-cover-viewer-image",
      attrs: { alt: "番剧封面大图" },
    });
    this.coverViewerTitle = element("p", {
      className: "scout-cover-viewer-title",
    });
    this.coverViewer = element(
      "div",
      {
        className: "scout-cover-viewer",
        attrs: {
          hidden: "",
          role: "dialog",
          "aria-modal": "true",
          "aria-label": "番剧封面大图",
        },
        on: {
          click: (event) => {
            if (event.target === this.coverViewer) {
              this.closeCoverViewer();
            }
          },
        },
      },
      [
        iconButton("关闭封面大图", X, () => this.closeCoverViewer(), "scout-cover-viewer-close"),
        this.coverViewerImage,
        this.coverViewerTitle,
      ],
    );

    this.root = element("div", { className: "scout-root" }, [
      this.settingsBackdrop,
      this.settingsWindow,
      this.coverViewer,
      this.panel,
      this.launcher,
    ]);
    this.shadow.append(this.root);
    document.documentElement.append(this.host);
    for (const eventName of ["keydown", "keypress", "keyup"]) {
      this.host.addEventListener(
        eventName,
        (event) => {
          event.stopPropagation();
        },
        true,
      );
    }
    this.updatePagePresentation();
    this.applySiteMode();
    this.applyPanelSize(this.panelWidth, this.panelHeight);

    this.shadow.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        if (!this.coverViewer.hidden) {
          this.closeCoverViewer();
        } else if (!this.settingsWindow.hidden) {
          this.closeSettings();
        } else if (this.deleteConfirm && !this.deleteConfirm.hidden) {
          this.cancelDeleteArchivedConfirm();
        } else if (!this.panel.hidden) {
          this.close();
        }
      }
    });
    this.setIndexState(this.indexState);
    window.addEventListener("resize", () => this.handleViewportResize());
    this.handleDocumentPointerDown = (event) => {
      const path = event.composedPath?.() ?? [];
      if (path.includes(this.host) || this.host.contains(event.target)) {
        return;
      }
      this.collapseOpenUi();
    };
    document.addEventListener("pointerdown", this.handleDocumentPointerDown, true);
    window.addEventListener("blur", () => this.collapseOpenUi());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "hidden") {
        this.collapseOpenUi();
      }
    });
    this.handleFullscreenChange = () => this.syncFullscreenState();
    document.addEventListener("fullscreenchange", this.handleFullscreenChange);
    document.addEventListener(
      "webkitfullscreenchange",
      this.handleFullscreenChange,
    );
    this.observePlayerFullscreenState();
    this.syncFullscreenState();
  }

  applySiteMode() {
    this.root.dataset.siteMode = this.siteMode;
    this.launcher.dataset.siteMode = this.siteMode;
    this.panel.dataset.siteMode = this.siteMode;
    if (this.siteMode !== SITE_MODES.PASSIVE) {
      return;
    }
    this.dockedSide = "right";
    requestAnimationFrame(() => {
      this.applyLauncherDock("right", 0, 64, true);
    });
  }

  isFullscreenActive() {
    if (document.fullscreenElement ?? document.webkitFullscreenElement) {
      return true;
    }
    const player = this.observedFullscreenPlayer;
    const screen = String(player?.dataset?.screen ?? "").toLowerCase();
    return screen === "full" || screen === "web";
  }

  observePlayerFullscreenState() {
    const bilibiliHost = /(^|\.)bilibili\.com$/iu.test(location.hostname);
    if (!bilibiliHost) {
      return;
    }
    const player = document.querySelector(".bpx-player-container");
    if (!player) {
      if (!this.playerLookupObserver && document.body) {
        this.playerLookupObserver = new MutationObserver(() => {
          const nextPlayer = document.querySelector(".bpx-player-container");
          if (!nextPlayer) {
            return;
          }
          this.playerLookupObserver?.disconnect();
          this.playerLookupObserver = null;
          this.observedFullscreenPlayer = nextPlayer;
          if (!this.playerFullscreenObserver) {
            this.playerFullscreenObserver = new MutationObserver(() => {
              this.syncFullscreenState();
            });
          }
          this.playerFullscreenObserver.observe(nextPlayer, {
            attributes: true,
            attributeFilter: ["class", "data-screen"],
          });
          this.syncFullscreenState();
        });
        this.playerLookupObserver.observe(document.body, {
          childList: true,
          subtree: true,
        });
      }
      return;
    }
    if (player === this.observedFullscreenPlayer) {
      this.syncFullscreenState();
      return;
    }
    this.observedFullscreenPlayer = player;
    if (!this.playerFullscreenObserver) {
      this.playerFullscreenObserver = new MutationObserver(() => {
        this.syncFullscreenState();
      });
    }
    this.playerFullscreenObserver.disconnect();
    this.playerFullscreenObserver.observe(player, {
      attributes: true,
      attributeFilter: ["class", "data-screen"],
    });
    this.syncFullscreenState();
  }

  syncFullscreenState() {
    const hidden = this.isFullscreenActive();
    if (hidden === this.fullscreenHidden) {
      return;
    }
    this.fullscreenHidden = hidden;
    if (hidden) {
      this.collapseOpenUi();
      this.host.style.setProperty("display", "none", "important");
    } else {
      this.host.style.removeProperty("display");
    }
  }

  collapseOpenUi() {
    const hasOpenUi =
      !this.panel.hidden ||
      !this.settingsWindow.hidden ||
      !this.coverViewer.hidden;
    if (!hasOpenUi) {
      return;
    }
    this.coverViewer.hidden = true;
    this.coverViewerImage.removeAttribute("src");
    this.settingsBackdrop.hidden = true;
    this.settingsWindow.hidden = true;
    this.close();
  }

  updatePagePresentation() {
    let pageKind = "generic";
    try {
      pageKind = detectPageKind(new URL(location.href));
    } catch {
      // Keep the generic presentation when the page URL is unavailable.
    }
    this.pageKind = pageKind;
    if (this.host) {
      this.observePlayerFullscreenState();
    }
    if (pageKind === this.presentationPageKind) {
      return;
    }
    this.presentationPageKind = pageKind;
    const followPage = pageKind === "bilibili-follow";
    const nextIcon = followPage ? List : ScanSearch;
    const refreshIconNode = (node) => {
      const replacement = icon(nextIcon);
      replacement.dataset.icon = followPage ? "list" : "scan-search";
      node.replaceWith(replacement);
      return replacement;
    };
    this.launcherIconNode = refreshIconNode(this.launcherIconNode);
    this.brandIconNode = refreshIconNode(this.brandIconNode);
    this.root.dataset.pageKind = pageKind;
    this.panel.dataset.pageKind = pageKind;
    this.launcher.dataset.pageKind = pageKind;
    this.launcherLabel.textContent = followPage ? "追番" : "番剧";
    this.launcher.title = followPage
      ? "打开 B 站追番批量导入"
      : "打开 Bangumi Scout";
    this.launcher.setAttribute(
      "aria-label",
      followPage ? "打开 B 站追番批量导入" : "打开 Bangumi Scout",
    );
    this.brandTitle.textContent = followPage
      ? "Bangumi Scout · 追番"
      : "Bangumi Scout";
  }

  buildRecognitionView() {
    this.resultBadge = element("span", {
      className: "scout-confidence",
      text: "等待识别",
      dataset: { tone: "none" },
    });
    this.resultTitle = element("h2", {
      className: "scout-title",
      text: "尚未识别",
    });
    this.resultSubtitle = element("p", {
      className: "scout-subtitle",
      text: "点击入口或“重新识别”读取当前页面。",
    });
    this.evidenceStrip = element("div", { className: "scout-evidence" });
    this.coverImage = element("img", {
      className: "scout-cover-image",
      attrs: {
        alt: "番剧封面",
        loading: "eager",
        decoding: "async",
        referrerpolicy: "no-referrer",
      },
      on: {
        error: () => {
          if (this.coverImage.getAttribute("src")) {
            this.setSelectedCover(null);
          }
        },
      },
    });
    this.coverFrame = element(
      "button",
      {
        className: "scout-cover",
        attrs: {
          type: "button",
          hidden: "",
          title: "查看封面大图",
          "aria-label": "查看封面大图",
        },
        on: { click: () => this.openCoverViewer() },
      },
      [this.coverImage],
    );

    this.rescanIcon = icon(RefreshCw);
    this.rescanButton = button(
      "识别当前页",
      null,
      () =>
        this.onRecognize({
          source: "manual",
          ignoreRecognitionCache: true,
        }),
      { variant: "primary" },
    );
    this.rescanButtonTextNode = this.rescanButton.lastChild;
    this.rescanButton.prepend(this.rescanIcon);
    this.aiButton = button(
      "AI 辅助",
      Sparkles,
      () => this.requestAi(),
    );
    this.manualSearchButton = button(
      "手动搜索",
      Search,
      () => this.showManualSearch(),
    );
    this.watchingBackButton = button(
      "在追列表",
      Tv,
      () => {
        this.showWatchingOverview(this.watchingOverviewRecords);
      },
    );
    this.watchingBackButton.hidden = true;
    this.resultActions = element("div", { className: "scout-actions" }, [
      this.rescanButton,
      this.aiButton,
      this.manualSearchButton,
      this.watchingBackButton,
    ]);

    this.siteLink = element("a", {
      className: "scout-button",
      attrs: { target: "_blank", rel: "noreferrer" },
    }, [icon(ExternalLink), "打开 B 站"]);
    this.siteLink.hidden = true;
    this.bangumiLink = element("a", {
      className: "scout-button",
      attrs: { target: "_blank", rel: "noreferrer" },
    }, [icon(ExternalLink), "打开 Bangumi"]);
    this.bangumiLink.hidden = true;
    this.resultActions.append(this.siteLink, this.bangumiLink);

    this.mangaSourceSummary = element("span", {
      className: "scout-manga-summary",
    });
    this.mangaSourceCopyBadge = element("span", {
      className: "scout-manga-copy-hint",
    }, [icon(Copy), "复制提示词"]);
    this.mangaSourceTrigger = element(
      "button",
      {
        className: "scout-manga-trigger",
        attrs: {
          type: "button",
          title: "点击复制 AI 追漫提示词",
        },
        on: {
          click: () => {
            void this.copyCurrentMangaPrompt();
          },
        },
      },
      [
        element("span", { className: "scout-manga-label" }, [
          icon(BookOpen),
          "原作",
        ]),
        this.mangaSourceSummary,
        this.mangaSourceCopyBadge,
      ],
    );
    this.mangaSourceLinks = element("span", {
      className: "scout-manga-links",
    });
    this.mangaSourceRange = element("div", {
      className: "scout-manga-range",
    });
    this.mangaSourceRange.hidden = true;
    this.mangaSourceNote = element("div", { className: "scout-manga-note" }, [
      element("div", { className: "scout-manga-main" }, [
        this.mangaSourceTrigger,
        this.mangaSourceLinks,
      ]),
      this.mangaSourceRange,
    ]);
    this.mangaSourceNote.hidden = true;

    this.resultList = element("div", { className: "scout-list" });
    this.resultListSection = element("section", { className: "scout-section" }, [
      element("h3", { className: "scout-section-title" }, [
        icon(List),
        "候选结果",
      ]),
      this.resultList,
    ]);

    this.titleCandidateList = element("div", {
      className: "scout-suggestions",
    });
    this.titleCandidateSection = element(
      "section",
      { className: "scout-section" },
      [
        element("h3", { className: "scout-section-title" }, [
          icon(Sparkles),
          "识别线索",
        ]),
        this.titleCandidateList,
      ],
    );
    this.titleCandidateSection.hidden = true;

    this.searchInput = element("input", {
      type: "search",
      placeholder: "手动搜索番剧名或别名",
      autocomplete: "off",
      attrs: { "aria-label": "手动搜索番剧" },
      on: {
        keydown: (event) => {
          if (event.key === "Enter" && !event.isComposing) {
            event.preventDefault();
            this.runManualSearch();
          }
        },
      },
    });
    this.manualSearchSubmitButton = button(
      "搜索",
      Search,
      () => this.runManualSearch(),
      { variant: "primary" },
    );
    this.manualSearchResults = element("div", {
      className: "scout-list scout-manual-results",
    });
    this.manualSearchSection = element(
      "section",
      { className: "scout-section" },
      [
        element("h3", { className: "scout-section-title" }, [
          icon(Search),
          "索引搜索",
        ]),
        element("div", { className: "scout-search" }, [
          element("div", { className: "scout-search-field" }, [
            icon(Search),
            this.searchInput,
          ]),
          this.manualSearchSubmitButton,
        ]),
        this.manualSearchResults,
      ],
    );
    this.manualSearchSection.hidden = true;

    this.batchList = element("div", {
      className: "scout-list scout-batch-list",
    });
    this.batchTitle = element("span", { text: "追番列表" });
    this.batchSelectionSummary = element("span", {
      className: "scout-batch-summary",
      text: "已选 0 项",
    });
    this.batchStatus = element("p", {
      className: "scout-batch-status",
      attrs: { role: "status", "aria-live": "polite" },
    });
    this.batchProgressLabel = element("span", {
      className: "scout-batch-progress-label",
      text: "正在准备追番列表",
    });
    this.batchProgressValue = element("span", {
      className: "scout-batch-progress-value",
      text: "0%",
    });
    this.batchProgressFill = element("span", {
      className: "scout-batch-progress-fill",
    });
    this.batchProgressBar = element(
      "div",
      {
        className: "scout-batch-progress-bar",
        dataset: { mode: "indeterminate" },
      },
      [this.batchProgressFill],
    );
    this.batchProgressPanel = element(
      "div",
      {
        className: "scout-batch-progress",
        attrs: {
          role: "progressbar",
          "aria-label": "B 站追番导入进度",
          hidden: "",
        },
      },
      [
        element("div", { className: "scout-batch-progress-copy" }, [
          this.batchProgressLabel,
          this.batchProgressValue,
        ]),
        this.batchProgressBar,
      ],
    );
    this.batchActionNote = element("p", {
      className: "scout-batch-note",
      text: "新记录默认未评分、无评价；已存在的番剧会自动跳过。",
    });
    this.batchSelectAllButton = button(
      "全选可导入",
      Check,
      () => this.toggleAllBatchCards(),
    );
    this.batchImportButton = button(
      "导入并同步",
      CloudDownload,
      () => this.syncSelectedBatchCards(),
      { variant: "primary", disabled: true },
    );
    this.batchImportButtonTextNode = this.batchImportButton.lastChild;
    this.batchSection = element("section", { className: "scout-section" }, [
      element("div", { className: "scout-batch-heading" }, [
        element("h3", { className: "scout-section-title" }, [
          icon(ScanSearch),
          this.batchTitle,
        ]),
        this.batchSelectionSummary,
      ]),
      this.batchProgressPanel,
      this.batchList,
      this.batchStatus,
      this.batchActionNote,
      element("div", { className: "scout-batch-toolbar" }, [
        this.batchSelectAllButton,
        this.batchImportButton,
      ]),
    ]);
    this.batchSection.hidden = true;

    this.recordItemLabel = element("span", {
      className: "scout-record-item",
      text: "先选定一个候选",
    });
    this.reselectButton = element(
      "button",
      {
        className: "scout-reselect",
        attrs: {
          type: "button",
          title: "展开候选并重新选择",
        },
        on: { click: () => this.showCandidateSelection() },
      },
      [icon(Search), "重新选择"],
    );
    this.modeArchivedButton = element(
      "button",
      {
        className: "scout-mode-option is-selected",
        dataset: { mode: WATCH_MODES.ARCHIVED },
        attrs: {
          type: "button",
          role: "radio",
          "aria-checked": "true",
        },
        on: { click: () => this.selectWatchMode(WATCH_MODES.ARCHIVED) },
      },
      ["追完归档"],
    );
    this.modeWatchingButton = element(
      "button",
      {
        className: "scout-mode-option",
        dataset: { mode: WATCH_MODES.WATCHING },
        attrs: {
          type: "button",
          role: "radio",
          "aria-checked": "false",
        },
        on: { click: () => this.selectWatchMode(WATCH_MODES.WATCHING) },
      },
      ["正在追"],
    );
    this.recordModeHint = element("span", {
      className: "scout-mode-hint",
      text: "",
    });
    this.recordModeBar = element("div", { className: "scout-mode-bar" }, [
      element(
        "div",
        {
          className: "scout-mode-switch",
          attrs: {
            role: "radiogroup",
            "aria-label": "记录状态",
          },
        },
        [this.modeArchivedButton, this.modeWatchingButton],
      ),
      this.recordModeHint,
    ]);
    this.episodeRowLabel = element("span", {
      className: "scout-episode-label",
      text: "追番进度",
    });
    this.episodeValue = element("span", {
      className: "scout-record-value scout-episode-value",
      text: "未记录",
    });
    this.episodeSubHint = element("span", {
      className: "scout-episode-sub",
      text: "",
      attrs: { hidden: "" },
    });
    this.episodeDecButton = element(
      "button",
      {
        className: "scout-episode-chip",
        attrs: {
          type: "button",
          "aria-label": "减少一集",
        },
        on: { click: () => this.stepWatchedEpisode(-1) },
      },
      [icon(Minus), "1"],
    );
    this.episodeLatestIcon = element(
      "span",
      { className: "scout-episode-latest-icon", attrs: { "aria-hidden": "true" } },
      [icon(FastForward)],
    );
    this.episodeLatestLabel = element("span", { text: "追至最新" });
    this.episodeLatestButton = element(
      "button",
      {
        className: "scout-episode-quick-next",
        attrs: {
          type: "button",
          "aria-label": "追至最新已播集数",
        },
        on: { click: () => this.catchUpToLatestEpisode() },
      },
      [this.episodeLatestIcon, this.episodeLatestLabel],
    );
    this.episodePickerToggleLabel = element("span", { text: "选集" });
    this.episodePickerToggleButton = element(
      "button",
      {
        className: "scout-episode-toggle",
        attrs: {
          type: "button",
          "aria-expanded": "false",
          "aria-controls": "scout-episode-picker",
        },
        on: { click: () => this.toggleEpisodePicker() },
      },
      [this.episodePickerToggleLabel, icon(ChevronDown)],
    );
    this.episodeClearButton = element(
      "button",
      {
        className: "scout-episode-chip",
        attrs: { type: "button" },
        on: { click: () => this.selectWatchedEpisode(null) },
      },
      ["未记录"],
    );
    this.episodeZeroButton = element(
      "button",
      {
        className: "scout-episode-chip is-plan-to-watch-chip",
        attrs: { type: "button", title: "记为第 0 集（待看，仍归入正在追）" },
        on: { click: () => this.selectWatchedEpisode(0) },
      },
      ["待看"],
    );
    this.episodeInput = element("input", {
      className: "scout-episode-input",
      name: "personal.watchedEpisode",
      attrs: {
        type: "number",
        inputmode: "numeric",
        min: "0",
        max: String(MAX_WATCHED_EPISODE),
        step: "1",
        placeholder: "集数",
        "aria-label": "手动输入追到集数",
      },
      on: {
        input: () => this.handleEpisodeInput(),
      },
    });
    this.episodeSourceHint = element("span", {
      className: "scout-episode-source",
      text: "",
    });
    this.episodeGrid = element("div", {
      className: "scout-episode-grid",
      attrs: { role: "group", "aria-label": "选择追到集数" },
    });
    this.episodePrevPageButton = element(
      "button",
      {
        className: "scout-episode-page-btn",
        attrs: { type: "button", "aria-label": "上一页集数" },
        on: { click: () => this.setEpisodePickerPage(this.episodePickerPage - 1) },
      },
      [icon(ChevronLeft), "上一页"],
    );
    this.episodePageSelect = element("select", {
      className: "scout-episode-page-select",
      attrs: { "aria-label": "选择集数分段" },
      on: {
        change: () =>
          this.setEpisodePickerPage(Number.parseInt(this.episodePageSelect.value, 10) || 0),
      },
    });
    this.episodeNextPageButton = element(
      "button",
      {
        className: "scout-episode-page-btn",
        attrs: { type: "button", "aria-label": "下一页集数" },
        on: { click: () => this.setEpisodePickerPage(this.episodePickerPage + 1) },
      },
      ["下一页", icon(ChevronRight)],
    );
    this.episodePager = element(
      "div",
      {
        className: "scout-episode-pager",
        attrs: { hidden: "" },
      },
      [
        this.episodePrevPageButton,
        this.episodePageSelect,
        this.episodeNextPageButton,
      ],
    );
    this.episodePicker = element(
      "div",
      {
        id: "scout-episode-picker",
        className: "scout-episode-picker",
        attrs: { hidden: "" },
      },
      [
        element("div", { className: "scout-episode-picker-bar" }, [
          element("div", { className: "scout-episode-quick-actions" }, [
            this.episodeZeroButton,
            this.episodeClearButton,
            this.episodeDecButton,
          ]),
          element("label", { className: "scout-episode-jump" }, [
            element("span", { text: "第" }),
            this.episodeInput,
            element("span", { text: "集" }),
          ]),
        ]),
        this.episodeGrid,
        this.episodePager,
        this.episodeSourceHint,
      ],
    );
    this.episodeControls = element("div", { className: "scout-episode-controls" }, [
      this.episodeLatestButton,
      this.episodePickerToggleButton,
    ]);
    this.episodeRow = element(
      "div",
      {
        className: "scout-episode-row",
        attrs: { hidden: "" },
      },
      [
        element("div", { className: "scout-episode-head" }, [
          element("div", { className: "scout-episode-meta" }, [
            element("div", { className: "scout-episode-primary" }, [
              icon(Tv),
              this.episodeRowLabel,
              this.episodeValue,
            ]),
            this.episodeSubHint,
          ]),
          this.episodeControls,
        ]),
        this.episodePicker,
      ],
    );
    this.recordRatingValue = element("span", {
      className: "scout-record-value",
      text: "未评分",
    });
    this.ratingButtons = [];
    const ratingOptions = element(
      "div",
      {
        className: "scout-rating-options",
        attrs: {
          role: "radiogroup",
          "aria-label": "个人评分，1 到 10 分",
        },
      },
      Array.from({ length: 10 }, (_, index) => {
        const rating = index + 1;
        const ratingButton = element(
          "button",
          {
            className: "scout-rating-option",
            dataset: { rating },
            attrs: {
              type: "button",
              role: "radio",
              "aria-checked": "false",
              "aria-label": `${rating} 分`,
            },
            on: { click: () => this.selectRating(rating) },
          },
          [String(rating)],
        );
        this.ratingButtons.push(ratingButton);
        return ratingButton;
      }),
    );
    this.reviewLexiconToggle = element(
      "button",
      {
        className: "scout-lexicon-toggle",
        attrs: {
          type: "button",
          "aria-expanded": "false",
          title: "展开或收起评价词盘",
        },
        on: {
          mousedown: (event) => {
            this.captureReviewSelection();
            event.preventDefault();
          },
          click: () => this.toggleReviewLexicon(),
        },
      },
      [
        icon(BookOpen),
        element("span", { text: "词盘" }),
        icon(ChevronDown, "scout-lexicon-toggle-caret"),
      ],
    );
    this.reviewAiToggleDot = element("span", {
      className: "scout-ai-review-dot",
      attrs: { hidden: "", "aria-hidden": "true" },
    });
    this.reviewAiToggle = element(
      "button",
      {
        className: "scout-lexicon-toggle scout-ai-review-toggle",
        attrs: {
          type: "button",
          "aria-expanded": "false",
          title: "展开或收起 AI 评价助手",
        },
        on: {
          mousedown: (event) => {
            this.captureReviewSelection();
            event.preventDefault();
          },
          click: () => this.toggleReviewAi(),
        },
      },
      [
        icon(Sparkles),
        element("span", { text: "AI 评价" }),
        this.reviewAiToggleDot,
        icon(ChevronDown, "scout-lexicon-toggle-caret"),
      ],
    );
    this.reviewHead = element("div", { className: "scout-review-head" }, [
      element("span", { className: "scout-range-label", text: "短评" }),
      element("div", { className: "scout-review-head-actions" }, [
        this.reviewLexiconToggle,
        this.reviewAiToggle,
      ]),
    ]);
    this.reviewInput = element("textarea", {
      className: "scout-review",
      name: "personal.review",
      rows: 3,
      maxLength: 20000,
      placeholder: "写下你的评价或备注",
      attrs: { "aria-label": "个人评价" },
      on: {
        focus: () => this.enterRecordReviewEdit({ preserveSelection: true }),
        keyup: () => this.captureReviewSelection(),
        mouseup: () => this.captureReviewSelection(),
        select: () => this.captureReviewSelection(),
        blur: () => {
          this.captureReviewSelection();
          setTimeout(() => {
            if (!this.reviewLexiconOpen && !this.reviewAiOpen) {
              this.renderRecordReview();
            }
          }, 80);
        },
        input: () => {
          this.captureReviewSelection();
          this.enterRecordFocusMode();
          this.recordDirty = true;
          this.setRecordStatus("正在缓存本机草稿", "progress");
          this.clearDuplicateWarning();
          this.clearDeleteArchivedConfirm();
          if (this.reviewAiUndoValue !== null) {
            this.reviewAiUndoValue = null;
          }
          if (this.reviewAiOpen) {
            this.renderReviewAi();
          }
          this.scheduleRecognitionDraftSave();
        },
      },
    });
    this.reviewLexiconTabButtons = new Map();
    this.reviewLexiconTabs = element(
      "div",
      {
        className: "scout-lexicon-tabs",
        attrs: { role: "tablist", "aria-label": "词盘分类" },
      },
      LEXICON_CATEGORIES.map((category) => {
        const countNode = element("span", {
          className: "scout-lexicon-tab-count",
          attrs: { hidden: "" },
        });
        const tabButton = element(
          "button",
          {
            className: "scout-lexicon-tab",
            dataset: { tab: category.id },
            attrs: {
              type: "button",
              role: "tab",
              "aria-selected": category.id === "all" ? "true" : "false",
            },
            on: {
              click: () => {
                this.reviewLexiconTab = category.id;
                this.renderReviewLexicon();
              },
            },
          },
          [category.label, countNode],
        );
        this.reviewLexiconTabButtons.set(category.id, {
          button: tabButton,
          countNode,
        });
        return tabButton;
      }),
    );
    this.reviewLexiconFilterInput = element("input", {
      type: "search",
      className: "scout-lexicon-filter",
      placeholder: "筛选词条…",
      autocomplete: "off",
      attrs: { "aria-label": "筛选词条" },
      on: {
        input: () => {
          this.reviewLexiconFilter = this.reviewLexiconFilterInput.value;
          this.renderReviewLexicon();
        },
        keydown: (event) => {
          if (event.key === "Escape" && this.reviewLexiconFilterInput.value) {
            event.stopPropagation();
            this.reviewLexiconFilter = "";
            this.reviewLexiconFilterInput.value = "";
            this.renderReviewLexicon();
          }
        },
      },
    });
    this.reviewLexiconRefreshButton = iconButton(
      "刷新词盘数据",
      RefreshCw,
      () => this.loadReviewLexicon({ force: true }),
      "scout-lexicon-refresh",
    );
    this.reviewLexiconToolbar = element(
      "div",
      { className: "scout-lexicon-toolbar" },
      [
        element("label", { className: "scout-lexicon-search" }, [
          icon(Search),
          this.reviewLexiconFilterInput,
        ]),
        this.reviewLexiconRefreshButton,
      ],
    );
    this.reviewLexiconStatus = element("div", {
      className: "scout-lexicon-status",
      attrs: { hidden: "" },
    });
    this.reviewLexiconBody = element("div", {
      className: "scout-lexicon-body",
    });
    this.reviewLexiconHint = element("div", {
      className: "scout-lexicon-hint",
      text: "点击插入光标处 · Alt/Option+点击复制",
    });
    this.reviewLexiconPanel = element(
      "div",
      {
        className: "scout-lexicon",
        attrs: {
          hidden: "",
          role: "region",
          "aria-label": "评价词盘",
        },
      },
      [
        this.reviewLexiconTabs,
        this.reviewLexiconToolbar,
        this.reviewLexiconStatus,
        this.reviewLexiconBody,
        this.reviewLexiconHint,
      ],
    );
    this.reviewAiTabButtons = new Map();
    this.reviewAiTabs = element(
      "div",
      {
        className: "scout-lexicon-tabs scout-ai-review-tabs",
        attrs: { role: "tablist", "aria-label": "AI 评价模式" },
      },
      [
        { id: REVIEW_AI_MODES.SUGGEST, label: "参考评价" },
        { id: REVIEW_AI_MODES.POLISH, label: "润色草稿" },
      ].map((tab) => {
        const tabButton = element(
          "button",
          {
            className: "scout-lexicon-tab",
            dataset: { aiTab: tab.id },
            attrs: {
              type: "button",
              role: "tab",
              "aria-selected": tab.id === this.reviewAiMode ? "true" : "false",
            },
            on: {
              click: () => this.setReviewAiMode(tab.id),
            },
          },
          [tab.label],
        );
        this.reviewAiTabButtons.set(tab.id, tabButton);
        return tabButton;
      }),
    );
    this.reviewAiRefreshButton = iconButton(
      "重新生成参考评价",
      RefreshCw,
      () => this.loadReviewAiSuggestions({ force: true }),
      "scout-lexicon-refresh",
    );
    this.reviewAiSettingsButton = iconButton(
      "AI 评价设置",
      Settings2,
      () => this.openSettings({ focus: "aiReview" }),
      "scout-lexicon-refresh",
    );
    this.reviewAiHead = element(
      "div",
      { className: "scout-ai-review-head" },
      [
        this.reviewAiTabs,
        element("div", { className: "scout-ai-review-tools" }, [
          this.reviewAiRefreshButton,
          this.reviewAiSettingsButton,
        ]),
      ],
    );
    this.reviewAiQuickCommentsToggle = element("input", {
      type: "checkbox",
      attrs: { "aria-label": "附带当前页评论" },
      on: {
        change: () =>
          this.updateAiReviewContextOption({
            includePageComments: this.reviewAiQuickCommentsToggle.checked,
          }),
      },
    });
    this.reviewAiQuickPageTextToggle = element("input", {
      type: "checkbox",
      attrs: { "aria-label": "附带清洗后的页面文本" },
      on: {
        change: () =>
          this.updateAiReviewContextOption({
            includePageText: this.reviewAiQuickPageTextToggle.checked,
          }),
      },
    });
    this.reviewAiQuickLimitButton = element("button", {
      className: "scout-ai-review-context-limit",
      attrs: { type: "button", title: "前往设置调整页面语料上限字符数" },
      on: { click: () => this.openSettings({ focus: "aiReviewPageContext" }) },
    });
    this.reviewAiContextHint = element("span", {
      className: "scout-ai-review-context-hint",
      text: "非当前页",
      attrs: { hidden: "", title: "当前展示的是其他作品的记录，不会抓取本页 DOM 语料" },
    });
    this.reviewAiContextBar = element(
      "div",
      { className: "scout-ai-review-context-bar", attrs: { hidden: "" } },
      [
        element("div", { className: "scout-ai-review-context-toggles" }, [
          element("span", { className: "scout-ai-review-context-label", text: "语料" }),
          element(
            "label",
            {
              className: "scout-ai-review-context-check",
              attrs: { title: "附带当前页清洗后的评论（支持 B 站评论区与番剧短评）" },
            },
            [this.reviewAiQuickCommentsToggle, element("span", { text: "评论" })],
          ),
          element(
            "label",
            {
              className: "scout-ai-review-context-check",
              attrs: { title: "附带当前页清洗后的正文与讨论文本（自动跳过侧栏推荐与播放器）" },
            },
            [this.reviewAiQuickPageTextToggle, element("span", { text: "页面文本" })],
          ),
          this.reviewAiContextHint,
        ]),
        this.reviewAiQuickLimitButton,
      ],
    );
    this.reviewAiUndoButton = element(
      "button",
      {
        className: "scout-ai-review-btn scout-ai-review-btn-ghost",
        attrs: { type: "button" },
        on: { click: () => this.undoAiReviewApply() },
      },
      [icon(RotateCcw), element("span", { text: "撤销" })],
    );
    this.reviewAiUndoDismissButton = element(
      "button",
      {
        className: "scout-ai-review-dismiss",
        attrs: { type: "button", "aria-label": "关闭撤销提示", title: "关闭" },
        on: {
          click: () => {
            this.reviewAiUndoValue = null;
            this.renderReviewAi();
          },
        },
      },
      [icon(X)],
    );
    this.reviewAiUndoBar = element(
      "div",
      { className: "scout-ai-review-undo", attrs: { hidden: "" } },
      [
        element("span", { text: "已填入 AI 内容到短评框" }),
        element("div", { className: "scout-ai-review-undo-actions" }, [
          this.reviewAiUndoButton,
          this.reviewAiUndoDismissButton,
        ]),
      ],
    );
    this.reviewAiTweakInput = element("input", {
      type: "text",
      className: "scout-ai-review-tweak-input",
      maxLength: 200,
      autocomplete: "off",
      placeholder: "微调要求（可选，如：更简短、提一下配乐）",
      attrs: { "aria-label": "润色微调要求" },
      on: {
        input: () => {
          this.reviewAiPolishTweak = this.reviewAiTweakInput.value;
          this.syncReviewAiTweakChips();
        },
        keydown: (event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            this.runReviewAiPolish();
          }
        },
      },
    });
    this.reviewAiPolishRunButton = element(
      "button",
      {
        className: "scout-ai-review-btn scout-ai-review-btn-primary",
        attrs: { type: "button" },
        on: { click: () => this.runReviewAiPolish() },
      },
      [icon(Sparkles), element("span", { text: "润色" })],
    );
    this.reviewAiTweakChipButtons = POLISH_QUICK_TWEAKS.map((tweak) =>
      element("button", {
        className: "scout-ai-review-tweak-chip",
        text: tweak,
        dataset: { tweak },
        attrs: { type: "button" },
        on: {
          click: () => {
            const next = this.reviewAiPolishTweak.trim() === tweak ? "" : tweak;
            this.reviewAiPolishTweak = next;
            this.reviewAiTweakInput.value = next;
            this.syncReviewAiTweakChips();
            this.reviewAiTweakInput.focus({ preventScroll: true });
          },
        },
      }),
    );
    this.reviewAiPolishControls = element(
      "div",
      { className: "scout-ai-review-polish-controls", attrs: { hidden: "" } },
      [
        element("div", { className: "scout-ai-review-polish-bar" }, [
          this.reviewAiTweakInput,
          this.reviewAiPolishRunButton,
        ]),
        element("div", { className: "scout-ai-review-tweaks" }, this.reviewAiTweakChipButtons),
      ],
    );
    this.reviewAiBody = element("div", { className: "scout-ai-review-body" });
    this.reviewAiPanel = element(
      "div",
      {
        className: "scout-lexicon scout-ai-review",
        attrs: {
          hidden: "",
          role: "region",
          "aria-label": "AI 评价助手",
        },
      },
      [
        this.reviewAiHead,
        this.reviewAiContextBar,
        this.reviewAiUndoBar,
        this.reviewAiPolishControls,
        this.reviewAiBody,
      ],
    );
    this.reviewDisplayText = element("span", {
      className: "scout-review-display-text",
    });
    this.reviewDisplay = element(
      "blockquote",
      {
        className: "scout-review-display",
        attrs: {
          hidden: "",
          tabindex: "0",
          role: "button",
          "aria-label": "编辑短评",
        },
        on: {
          click: () => this.enterRecordReviewEdit(),
          keydown: (event) => {
            if (event.key === "Enter" || event.key === " ") {
              event.preventDefault();
              this.enterRecordReviewEdit();
            }
          },
        },
      },
      [
        element("span", {
          className: "scout-review-display-mark",
          text: "“",
          attrs: { "aria-hidden": "true" },
        }),
        this.reviewDisplayText,
      ],
    );
    this.recordStatus = element("span", {
      className: "scout-footer-status",
      text: "尚未填写",
    });
    this.markCompletedButton = button(
      "标记为已看完",
      CircleCheck,
      () => this.savePersonalRecord({ forceArchive: true }),
    );
    this.markCompletedButton.classList.add("scout-button-complete");
    this.markCompletedButton.hidden = true;
    this.markCompletedButton.title = "直接移出正在追，并将当前评分与短评归档到已看完";
    this.saveRecordButton = button(
      "同步到 GitHub",
      Save,
      () => this.savePersonalRecord(),
      { variant: "primary" },
    );
    this.saveRecordButtonTextNode = this.saveRecordButton.lastChild;
    this.clearRecordButton = button(
      "清除草稿",
      Trash2,
      () => this.clearPersonalRecordDraft(),
    );
    this.recordNote = element("p", {
      className: "scout-note",
      text: "当前保存为本机草稿；在扩展设置中连接 GitHub 后可写入自己的番剧仓库。",
    });
    this.recordRemoteLink = element(
      "a",
      {
        className: "scout-record-remote-link",
        attrs: {
          href: "#",
          target: "_blank",
          rel: "noreferrer",
          hidden: "",
        },
      },
      [icon(ExternalLink), "查看 GitHub 记录"],
    );
    this.deleteArchivedButton = element(
      "button",
      {
        className: "scout-record-delete-link",
        attrs: {
          type: "button",
          hidden: "",
        },
        on: { click: () => this.openDeleteArchivedConfirm() },
      },
      [icon(Trash2), "删除已评分档案"],
    );
    this.recordRemoteBar = element(
      "div",
      {
        className: "scout-record-remote-bar",
        attrs: { hidden: "" },
      },
      [this.recordRemoteLink, this.deleteArchivedButton],
    );
    this.deleteConfirmSummary = element("p", {
      className: "scout-delete-summary",
      text: "将从 data/anime.jsonl 移除该记录并重建索引，同时在同一提交中向 data/backups/ 保留备份快照。",
    });
    this.deleteConfirmTitle = element("strong");
    this.deleteConfirmMeta = element("span");
    this.deleteConfirmId = element("code");
    this.cancelDeleteButton = button(
      "取消",
      X,
      () => this.cancelDeleteArchivedConfirm(),
    );
    this.confirmDeleteButton = button(
      "确认删除",
      Trash2,
      () => this.confirmDeleteArchivedRecord(),
      { variant: "danger" },
    );
    this.confirmDeleteButtonTextNode = this.confirmDeleteButton.lastChild;
    this.deleteConfirm = element(
      "div",
      {
        className: "scout-delete-confirm",
        attrs: { hidden: "", role: "alertdialog", "aria-label": "确认删除已评分档案" },
      },
      [
        element("div", { className: "scout-delete-heading" }, [
          icon(CircleAlert),
          element("strong", { text: "确认删除已评分档案" }),
        ]),
        this.deleteConfirmSummary,
        element("div", { className: "scout-delete-row" }, [
          element("div", { className: "scout-delete-copy" }, [
            this.deleteConfirmTitle,
            this.deleteConfirmMeta,
          ]),
          this.deleteConfirmId,
        ]),
        element("div", { className: "scout-delete-actions" }, [
          this.cancelDeleteButton,
          this.confirmDeleteButton,
        ]),
      ],
    );
    this.duplicateWarningTitle = element("strong", {
      text: "发现疑似重复番剧",
    });
    this.duplicateWarningSummary = element("p", {
      className: "scout-duplicate-summary",
      text: "仓库中已有相似记录。继续会新增一条独立记录，不会修改原记录。",
    });
    this.duplicateWarningList = element("div", {
      className: "scout-duplicate-list",
    });
    this.cancelDuplicateButton = button(
      "取消同步",
      X,
      () => this.cancelDuplicateSync(),
    );
    this.confirmDuplicateButton = button(
      "仍然添加",
      CloudDownload,
      () => this.confirmDuplicateSync(),
    );
    this.replaceDuplicateButton = button(
      "替换评价",
      RefreshCw,
      () => this.replaceDuplicateSync(),
      { variant: "primary" },
    );
    this.duplicateWarning = element(
      "div",
      {
        className: "scout-duplicate-warning",
        attrs: { hidden: "", role: "alert" },
      },
      [
        element("div", { className: "scout-duplicate-heading" }, [
          icon(CircleHelp),
          this.duplicateWarningTitle,
        ]),
        this.duplicateWarningSummary,
        this.duplicateWarningList,
        element("div", { className: "scout-duplicate-actions" }, [
          this.cancelDuplicateButton,
          this.confirmDuplicateButton,
          this.replaceDuplicateButton,
        ]),
      ],
    );
    this.recordSection = element(
      "section",
      {
        className: "scout-section scout-record",
        attrs: { tabindex: "-1" },
      },
      [
        element("div", { className: "scout-record-head" }, [
          element("h3", { className: "scout-section-title" }, [
            icon(Star),
            "我的评分与短评",
          ]),
          element("div", { className: "scout-record-context" }, [
            this.recordItemLabel,
            this.reselectButton,
          ]),
        ]),
        this.recordModeBar,
        this.episodeRow,
        element("div", { className: "scout-record-rating-head" }, [
          element("span", { className: "scout-range-label", text: "我的评分" }),
          this.recordRatingValue,
        ]),
        ratingOptions,
        this.reviewHead,
        this.reviewInput,
        this.reviewDisplay,
        this.reviewLexiconPanel,
        this.reviewAiPanel,
        this.duplicateWarning,
        this.deleteConfirm,
        element("div", { className: "scout-record-footer" }, [
          this.recordStatus,
          element("div", { className: "scout-record-actions" }, [
            this.clearRecordButton,
            this.markCompletedButton,
            this.saveRecordButton,
          ]),
        ]),
        this.recordNote,
        this.recordRemoteBar,
      ],
    );
    this.recordSection.hidden = true;

    this.diagnosticsList = element("ul");
    this.diagnostics = element(
      "details",
      { className: "scout-diagnostics" },
      [
        element("summary", { text: "识别详情" }),
        this.diagnosticsList,
      ],
    );
    this.diagnostics.hidden = true;

    this.watchingOverviewCount = element("span", {
      className: "scout-watching-count",
      text: "0",
    });
    this.watchingOverviewHeading = element(
      "div",
      { className: "scout-watching-heading" },
      [
        element("span", { className: "scout-watching-heading-label", text: "全部在追" }),
        this.watchingOverviewCount,
      ],
    );
    this.watchingFilterButtons = new Map();
    this.watchingFilterBar = element(
      "div",
      {
        className: "scout-watching-filters",
        attrs: { hidden: "", role: "tablist", "aria-label": "在追列表筛选" },
      },
      [
        { id: WATCHING_SHELF_FILTERS.ALL, label: "全部" },
        { id: WATCHING_SHELF_FILTERS.WATCHING, label: "在追" },
        { id: WATCHING_SHELF_FILTERS.PLAN, label: "待看" },
      ].map((tab) => {
        const countEl = element("span", { className: "scout-watching-filter-count", text: "0" });
        const tabBtn = element(
          "button",
          {
            className: `scout-watching-filter-btn${tab.id === WATCHING_SHELF_FILTERS.ALL ? " is-active" : ""}`,
            dataset: { filter: tab.id },
            attrs: {
              type: "button",
              role: "tab",
              "aria-selected": tab.id === WATCHING_SHELF_FILTERS.ALL ? "true" : "false",
            },
            on: {
              click: () => {
                if (this.watchingOverviewFilter === tab.id) {
                  return;
                }
                this.watchingOverviewFilter = tab.id;
                this.watchingOverviewPage = 0;
                this.renderWatchingOverviewList(this.watchingOverviewRecords);
              },
            },
          },
          [element("span", { text: tab.label }), countEl],
        );
        this.watchingFilterButtons.set(tab.id, { button: tabBtn, countEl });
        return tabBtn;
      }),
    );
    this.watchingOverviewRange = element("span", {
      className: "scout-watching-range",
      attrs: { hidden: "" },
    });
    this.watchingRefreshIcon = icon(RefreshCw);
    this.watchingRefreshButton = element(
      "button",
      {
        className: "scout-watching-refresh",
        attrs: {
          type: "button",
          title: "刷新正在追列表",
          "aria-label": "刷新正在追列表",
        },
        on: {
          click: () => {
            void this.refreshWatchingOverview({ force: true, showFallbackIfEmpty: true });
          },
        },
      },
      [this.watchingRefreshIcon],
    );
    this.watchingOverviewStatus = element(
      "div",
      {
        className: "scout-watching-skeleton-list",
        attrs: { hidden: "", role: "status", "aria-label": "正在同步正在追列表" },
      },
      Array.from({ length: 4 }, () =>
        element("div", { className: "scout-watching-skeleton-card" }, [
          element("span", { className: "scout-watching-skeleton-thumb" }),
          element("div", { className: "scout-watching-skeleton-lines" }, [
            element("span", { className: "scout-watching-skeleton-line is-title" }),
            element("span", { className: "scout-watching-skeleton-line is-meta" }),
          ]),
          element("span", { className: "scout-watching-skeleton-action" }),
        ]),
      ),
    );
    this.watchingOverviewList = element("div", {
      className: "scout-watching-list",
      attrs: { role: "list", "aria-label": "正在追的番剧" },
    });
    this.watchingPagePrevButton = element(
      "button",
      {
        className: "scout-watching-page-btn",
        attrs: { type: "button", "aria-label": "上一页" },
        on: {
          click: () => this.setWatchingOverviewPage(this.watchingOverviewPage - 1),
        },
      },
      [icon(ChevronLeft), element("span", { text: "上一页" })],
    );
    this.watchingPageNumbers = element("div", {
      className: "scout-watching-page-numbers",
    });
    this.watchingPageNextButton = element(
      "button",
      {
        className: "scout-watching-page-btn",
        attrs: { type: "button", "aria-label": "下一页" },
        on: {
          click: () => this.setWatchingOverviewPage(this.watchingOverviewPage + 1),
        },
      },
      [element("span", { text: "下一页" }), icon(ChevronRight)],
    );
    this.watchingOverviewPager = element(
      "nav",
      {
        className: "scout-watching-pager",
        attrs: { hidden: "", "aria-label": "在追列表分页" },
      },
      [
        this.watchingPagePrevButton,
        this.watchingPageNumbers,
        this.watchingPageNextButton,
      ],
    );
    this.watchingDraftTitleNode = element("span", {
      className: "scout-watching-draft-title",
    });
    this.watchingDraftFallbackButton = element(
      "button",
      {
        className: "scout-watching-draft-link",
        attrs: { type: "button" },
        on: {
          click: () => {
            const candidate =
              this.findEligibleCachedDraft({ requirePendingContent: true }) ??
              this.findEligibleCachedDraft();
            this.watchingOverviewSection.hidden = true;
            if (!candidate || !this.restoreCachedRecognition({ candidate })) {
              this.showWatchingOverview(this.watchingOverviewRecords);
              this.showToast("暂无未提交的识别草稿");
            }
          },
        },
      },
      [element("span", { text: "继续编辑" }), icon(ChevronRight)],
    );
    this.watchingOverviewFooter = element(
      "div",
      { className: "scout-watching-overview-footer", attrs: { hidden: "" } },
      [
        element("div", { className: "scout-watching-draft-copy" }, [
          element("span", { className: "scout-watching-draft-badge", text: "草稿" }),
          this.watchingDraftTitleNode,
        ]),
        this.watchingDraftFallbackButton,
      ],
    );
    this.watchingOverviewSection = element(
      "section",
      {
        className: "scout-section scout-watching-overview",
        attrs: { hidden: "" },
      },
      [
        element("div", { className: "scout-watching-overview-head" }, [
          element("div", { className: "scout-watching-head-left" }, [
            this.watchingOverviewHeading,
            this.watchingFilterBar,
          ]),
          element("div", { className: "scout-watching-head-right" }, [
            this.watchingOverviewRange,
            this.watchingRefreshButton,
          ]),
        ]),
        this.watchingOverviewStatus,
        this.watchingOverviewList,
        this.watchingOverviewPager,
        this.watchingOverviewFooter,
      ],
    );

    this.resultHead = element("div", { className: "scout-result-head" }, [
      this.coverFrame,
      element("div", { className: "scout-result-copy" }, [
        element("div", { className: "scout-eyebrow" }, [
          this.resultBadge,
          element("span", { text: "当前页面" }),
        ]),
        this.resultTitle,
        this.resultSubtitle,
        this.evidenceStrip,
        this.resultActions,
      ]),
      this.mangaSourceNote,
    ]);

    return element("div", {
      className: "scout-view",
      attrs: {
        "data-view": "recognition",
        role: "region",
        "aria-label": "番剧识别结果",
      },
    }, [
      this.resultHead,
      this.watchingOverviewSection,
      this.manualSearchSection,
      this.batchSection,
      this.resultListSection,
      this.titleCandidateSection,
      this.recordSection,
      this.diagnostics,
    ]);
  }

  buildSettingsView() {
    const settings = this.settingsStore.get();

    this.indexEnabled = element("input", {
      type: "checkbox",
      name: "index.enabled",
      checked: settings.index.enabled,
      on: { change: () => this.syncSettingsDisabledState() },
    });
    this.indexSource = element("select", {
      name: "index.source",
      on: {
        change: () => {
          this.syncCustomUrlVisibility();
          this.syncSettingsDisabledState();
        },
      },
    }, [
      option(INDEX_SOURCES.BANGUMI_DATA, "bangumi-data（自动更新）"),
      option(INDEX_SOURCES.CUSTOM, "自定义精简索引 URL"),
    ]);
    this.customIndexUrl = element("input", {
      type: "url",
      name: "index.customIndexUrl",
      placeholder: "https://raw.githubusercontent.com/...",
      autocomplete: "off",
    });
    this.customUrlField = element("label", { className: "scout-field" }, [
      element("span", { text: "自定义索引 URL" }),
      this.customIndexUrl,
    ]);
    this.updateFrequency = element("select", {
      name: "index.updateFrequency",
    }, [
      option(UPDATE_FREQUENCIES.STARTUP, "每次启动（最多每 15 分钟一次）"),
      option(UPDATE_FREQUENCIES.DAILY, "每天"),
      option(UPDATE_FREQUENCIES.WEEKLY, "每周"),
      option(UPDATE_FREQUENCIES.MANUAL, "仅手动"),
    ]);
    this.indexStatusLine = element("p", {
      className: "scout-note",
      text: "尚未读取索引状态。",
    });
    this.updateIndexButton = button(
      "检查更新",
      CloudDownload,
      () => this.runIndexUpdate(),
    );
    this.clearIndexButton = button(
      "清除缓存",
      Trash2,
      () => this.runClearIndex(),
    );

    this.regexCandidates = element("input", {
      type: "checkbox",
      name: "matching.useRegexCandidates",
      checked: settings.matching.useRegexCandidates,
    });
    this.fuzzyThreshold = element("input", {
      className: "scout-range",
      type: "range",
      name: "matching.fuzzyThreshold",
      min: "0.15",
      max: "0.8",
      step: "0.01",
      value: settings.matching.fuzzyThreshold,
    });
    this.fuzzyOutput = element("output", {
      text: settings.matching.fuzzyThreshold.toFixed(2),
    });
    this.fuzzyThreshold.addEventListener("input", () => {
      this.fuzzyOutput.value = Number(this.fuzzyThreshold.value).toFixed(2);
    });
    this.autoAiThreshold = element("input", {
      className: "scout-range",
      type: "range",
      name: "matching.autoAiThreshold",
      min: "0.3",
      max: "0.95",
      step: "0.01",
      value: settings.matching.autoAiThreshold,
    });
    this.autoAiOutput = element("output", {
      text: settings.matching.autoAiThreshold.toFixed(2),
    });
    this.autoAiThreshold.addEventListener("input", () => {
      this.autoAiOutput.value = Number(this.autoAiThreshold.value).toFixed(2);
    });

    this.aiEnabled = element("input", {
      type: "checkbox",
      name: "ai.enabled",
      checked: settings.ai.enabled,
      on: { change: () => this.syncSettingsDisabledState() },
    });
    this.aiAutoFallback = element("input", {
      type: "checkbox",
      name: "ai.autoFallback",
      checked: settings.ai.autoFallback,
    });
    this.apiKey = element("input", {
      type: "password",
      name: "ai.apiKey",
      autocomplete: "off",
      placeholder: "sk-...",
    });
    this.aiBaseUrl = element("input", {
      type: "url",
      name: "ai.baseUrl",
      autocomplete: "off",
    });
    this.aiModel = element("input", {
      type: "text",
      name: "ai.model",
      autocomplete: "off",
    });
    this.maxContextChars = element("input", {
      type: "number",
      name: "ai.maxContextChars",
      min: "1000",
      max: "16000",
      step: "500",
    });

    this.aiReviewEnabled = element("input", {
      type: "checkbox",
      name: "aiReview.enabled",
      checked: settings.aiReview.enabled,
      on: { change: () => this.syncSettingsDisabledState() },
    });
    this.aiReviewAutoSummarize = element("input", {
      type: "checkbox",
      name: "aiReview.autoSummarize",
      checked: settings.aiReview.autoSummarize,
    });
    this.aiReviewAutoGenerateOnOpen = element("input", {
      type: "checkbox",
      name: "aiReview.autoGenerateOnOpen",
      checked: settings.aiReview.autoGenerateOnOpen,
    });
    this.aiReviewShowSummary = element("input", {
      type: "checkbox",
      name: "aiReview.showSummary",
      checked: settings.aiReview.showSummary,
    });
    this.aiReviewStyle = element(
      "select",
      { className: "scout-select", name: "aiReview.style" },
      REVIEW_AI_STYLE_OPTIONS.map((option) =>
        element("option", { value: option.id, text: option.label }),
      ),
    );
    this.aiReviewLength = element(
      "select",
      { className: "scout-select", name: "aiReview.length" },
      REVIEW_AI_LENGTH_OPTIONS.map((option) =>
        element("option", { value: option.id, text: option.label }),
      ),
    );
    this.aiReviewSuggestionCount = element(
      "select",
      { className: "scout-select", name: "aiReview.suggestionCount" },
      [2, 3, 4, 5].map((count) =>
        element("option", { value: String(count), text: `${count} 条` }),
      ),
    );
    this.aiReviewIncludeLexicon = element("input", {
      type: "checkbox",
      name: "aiReview.includeLexicon",
      checked: settings.aiReview.includeLexicon,
    });
    this.aiReviewIncludePageComments = element("input", {
      type: "checkbox",
      name: "aiReview.includePageComments",
      checked: settings.aiReview.includePageComments,
      on: { change: () => this.syncSettingsDisabledState() },
    });
    this.aiReviewIncludePageText = element("input", {
      type: "checkbox",
      name: "aiReview.includePageText",
      checked: settings.aiReview.includePageText,
      on: { change: () => this.syncSettingsDisabledState() },
    });
    this.aiReviewMaxPageContextChars = element("input", {
      type: "number",
      name: "aiReview.maxPageContextChars",
      min: String(MIN_AI_REVIEW_PAGE_CONTEXT_CHARS),
      max: String(MAX_AI_REVIEW_PAGE_CONTEXT_CHARS),
      step: "100",
      value: String(settings.aiReview.maxPageContextChars),
    });
    this.aiReviewAvoidSpoilers = element("input", {
      type: "checkbox",
      name: "aiReview.avoidSpoilers",
      checked: settings.aiReview.avoidSpoilers,
    });
    this.aiReviewExtraInstruction = element("textarea", {
      className: "scout-textarea",
      name: "aiReview.extraInstruction",
      attrs: {
        rows: "2",
        maxlength: "400",
        placeholder: "例如：优先聊演出和节奏，不要堆砌感叹号",
      },
    });
    this.aiReviewSystemPrompt = element("textarea", {
      className: "scout-textarea",
      name: "aiReview.systemPrompt",
      attrs: {
        rows: "3",
        maxlength: "1600",
        placeholder: "留空使用默认系统提示词（默认强调简短自然、不写套话）",
      },
    });
    this.aiReviewSuggestTemplate = element("textarea", {
      className: "scout-textarea",
      name: "aiReview.suggestTemplate",
      attrs: {
        rows: "4",
        maxlength: "2400",
        placeholder: "留空使用默认参考评价模板（默认短句精简、宁短勿长）",
      },
    });
    this.aiReviewPolishTemplate = element("textarea", {
      className: "scout-textarea",
      name: "aiReview.polishTemplate",
      attrs: {
        rows: "4",
        maxlength: "2400",
        placeholder: "留空使用默认润色模板（默认贴近原意、不主动拉长）",
      },
    });
    this.aiReviewResetButton = button(
      "恢复默认评价设置",
      RotateCcw,
      () => {
        this.populateAiReviewSettings(DEFAULT_AI_REVIEW_CONFIG);
        this.syncSettingsDisabledState();
        this.showToast("已恢复默认 AI 评价设置，点击保存后生效");
      },
    );
    this.aiReviewClearCacheButton = button(
      "清空评价缓存",
      Trash2,
      () => {
        this.reviewAiService?.clear();
        this.reviewAiSuggestData = null;
        this.reviewAiSuggestFromCache = false;
        this.reviewAiSuggestContextMeta = null;
        this.reviewAiSuggestKey = null;
        this.reviewAiSuggestError = "";
        this.reviewAiAutoTriggeredItemId = null;
        this.renderReviewAi();
        this.showToast("已清空本机 AI 评价缓存");
      },
    );

    this.githubEnabled = element("input", {
      type: "checkbox",
      name: "github.enabled",
      checked: settings.github.enabled,
      on: { change: () => this.syncGithubDisabledState() },
    });
    this.githubRepositoryUrl = element("input", {
      type: "text",
      name: "github.repositoryUrl",
      autocomplete: "off",
      placeholder: "https://github.com/你的用户名/my-anime-life",
      on: {
        input: () => {
          this.githubConnectionChecked = false;
          this.syncGithubRepositoryLinks();
          this.updateGithubSetupChecklist();
        },
        change: () => {
          this.githubConnectionChecked = false;
          this.syncGithubRepositoryLinks();
          this.updateGithubSetupChecklist();
        },
      },
    });
    this.githubBranch = element("input", {
      type: "text",
      name: "github.branch",
      autocomplete: "off",
      placeholder: "main",
      on: {
        input: () => {
          this.githubConnectionChecked = false;
          this.updateGithubSetupChecklist();
        },
      },
    });
    this.githubToken = element("input", {
      type: "password",
      name: "github.token",
      autocomplete: "off",
      placeholder: "github_pat_...",
      on: {
        input: () => {
          this.githubConnectionChecked = false;
          this.updateGithubSetupChecklist();
        },
      },
    });
    this.githubConnectionStatus = element("p", {
      className: "scout-note",
      text: "尚未检查仓库连接。",
    });
    this.githubTemplateStatus = element("p", {
      className: "scout-note",
      attrs: {
        "aria-live": "polite",
      },
      text: "模板状态尚未检查。创建个人仓库前建议先确认。",
    });
    this.githubTemplateCheckButton = button(
      "检查模板",
      RefreshCw,
      () => this.runGithubTemplateCheck(),
    );
    this.githubCheckButton = button(
      "检查连接",
      RefreshCw,
      () => this.runGithubConnectionCheck(),
    );
    this.githubOpenRepoLink = element(
      "a",
      {
        className: "scout-button",
        attrs: {
          href: "#",
          target: "_blank",
          rel: "noreferrer",
          hidden: "",
        },
      },
      [icon(Github), "打开仓库"],
    );
    this.githubPagesLink = element(
      "a",
      {
        className: "scout-button",
        attrs: {
          href: GITHUB_PAGES_DOCS_URL,
          target: "_blank",
          rel: "noreferrer",
        },
      },
      [icon(GitBranch), "Pages 设置说明"],
    );
    const setupStep = (label) => {
      const status = element("span", {
        className: "scout-setup-state",
        text: "待完成",
      });
      return {
        row: element("div", { className: "scout-setup-step" }, [
          icon(Check),
          element("span", { text: label }),
          status,
        ]),
        status,
      };
    };
    this.githubRepositoryStep = setupStep("填写个人数据仓库");
    this.githubTokenStep = setupStep("填写仓库专用 Token");
    this.githubConnectionStep = setupStep("检查仓库连接");
    this.githubSyncStep = setupStep("完成首次同步");
    this.githubSetupSummary = element("p", {
      className: "scout-setup-summary",
      text: "配置进度 0/4",
    });
    this.githubSetupChecklist = element("div", {
      className: "scout-setup-checklist",
      attrs: { "aria-label": "GitHub 配置进度" },
    }, [
      this.githubRepositoryStep.row,
      this.githubTokenStep.row,
      this.githubConnectionStep.row,
      this.githubSyncStep.row,
      this.githubSetupSummary,
    ]);

    this.mangaPromptNoSpoilers = element("input", {
      type: "checkbox",
      name: "mangaPrompt.noSpoilers",
    });
    this.mangaPromptIncludeDifferences = element("input", {
      type: "checkbox",
      name: "mangaPrompt.includeDifferences",
    });
    this.mangaPromptIncludeLatestGap = element("input", {
      type: "checkbox",
      name: "mangaPrompt.includeLatestGap",
    });
    this.mangaPromptIncludeSourceMeta = element("input", {
      type: "checkbox",
      name: "mangaPrompt.includeSourceMeta",
    });
    this.mangaPromptExtraInstruction = element("textarea", {
      className: "scout-textarea",
      attrs: {
        rows: "2",
        maxlength: "400",
        placeholder: "例如：优先标注日版单行本卷号，用简短要点回答",
      },
    });
    this.mangaPromptWatchingTemplate = element("textarea", {
      className: "scout-textarea",
      attrs: {
        rows: "3",
        maxlength: "1600",
        placeholder: "留空使用默认在追提示词",
      },
    });
    this.mangaPromptCompletedTemplate = element("textarea", {
      className: "scout-textarea",
      attrs: {
        rows: "3",
        maxlength: "1600",
        placeholder: "留空使用默认已看完提示词",
      },
    });
    this.mangaPromptPlanTemplate = element("textarea", {
      className: "scout-textarea",
      attrs: {
        rows: "3",
        maxlength: "1600",
        placeholder: "留空使用默认待看提示词",
      },
    });
    this.mangaPromptResetButton = button(
      "恢复默认提示词",
      RotateCcw,
      () => {
        this.populateMangaPromptSettings(DEFAULT_MANGA_PROMPT_CONFIG);
        this.showToast("已恢复默认追漫提示词，点击保存后生效");
      },
    );

    this.settingsFooterStatus = element("span", {
      className: "scout-footer-status",
      text: "设置保存在油猴扩展中",
    });
    this.saveButton = button(
      "保存",
      Save,
      () => this.saveSettings(),
      { variant: "primary", type: "button" },
    );
    this.resetButton = button(
      "重置",
      RotateCcw,
      () => this.resetSettings(),
    );

    this.settingsView = element(
      "form",
      {
        className: "scout-view",
        attrs: {
          "data-view": "settings",
        },
        on: {
          submit: (event) => {
            event.preventDefault();
            this.saveSettings();
          },
        },
      },
      [
        element("section", { className: "scout-section" }, [
          element("h3", { className: "scout-section-title" }, [
            icon(Database),
            "本地索引",
          ]),
          this.switchRow("启用番剧缓存索引", this.indexEnabled),
          this.field("索引来源", this.indexSource),
          this.customUrlField,
          this.field("更新频率", this.updateFrequency),
          element("div", { className: "scout-actions" }, [
            this.updateIndexButton,
            this.clearIndexButton,
          ]),
          this.indexStatusLine,
        ]),
        element("section", { className: "scout-section" }, [
          element("h3", { className: "scout-section-title" }, [
            icon(SlidersHorizontal),
            "匹配",
          ]),
          this.switchRow("启用正则标题候选", this.regexCandidates),
          element("div", { className: "scout-range-head" }, [
            element("span", { className: "scout-range-label", text: "模糊搜索阈值" }),
            this.fuzzyOutput,
          ]),
          this.fuzzyThreshold,
          element("p", {
            className: "scout-note",
            text: "数值越低越严格，建议保持 0.35 至 0.5。",
          }),
          element("div", { className: "scout-range-head" }, [
            element("span", {
              className: "scout-range-label",
              text: "AI 自动兜底阈值",
            }),
            this.autoAiOutput,
          ]),
          this.autoAiThreshold,
        ]),
        element("section", { className: "scout-section" }, [
          element("h3", { className: "scout-section-title" }, [
            icon(KeyRound),
            "DeepSeek",
          ]),
          this.switchRow("启用 AI 识别", this.aiEnabled),
          this.switchRow("低置信度时自动调用", this.aiAutoFallback),
          this.field("API Key", this.apiKey),
          element("div", { className: "scout-field-grid" }, [
            this.field("API 地址", this.aiBaseUrl),
            this.field("模型", this.aiModel),
          ]),
          this.field("页面上下文上限（字符）", this.maxContextChars),
          element("p", {
            className: "scout-note",
            text: "密钥与模型供 AI 识别与 AI 评价共用，仅保存在本机油猴扩展存储（无扩展接口时回退浏览器 localStorage），不会写入 GitHub 仓库。",
          }),
        ]),
        (this.aiReviewSection = element("section", { className: "scout-section" }, [
          element("h3", { className: "scout-section-title" }, [
            icon(Sparkles),
            "AI 评价",
          ]),
          this.switchRow("启用 AI 评价（短评栏入口）", this.aiReviewEnabled),
          this.switchRow("识别到未写短评的作品时自动总结与生成", this.aiReviewAutoSummarize),
          this.switchRow("展开「AI 评价」时自动生成参考评价", this.aiReviewAutoGenerateOnOpen),
          this.switchRow("附带一句话看点总结", this.aiReviewShowSummary),
          element("div", { className: "scout-field-grid scout-field-grid-3" }, [
            this.field("表达风格", this.aiReviewStyle),
            this.field("默认篇幅", this.aiReviewLength),
            this.field("候选条数", this.aiReviewSuggestionCount),
          ]),
          this.switchRow("附带词盘上下文（简介、角色、声优、标签）", this.aiReviewIncludeLexicon),
          this.switchRow("附带当前页评论作为语境参考（支持 B 站评论区）", this.aiReviewIncludePageComments),
          this.switchRow("附带清洗后的页面正文与讨论文本", this.aiReviewIncludePageText),
          this.field("页面语料上限（字符）", this.aiReviewMaxPageContextChars),
          element("p", {
            className: "scout-note",
            text: `评论与页面文本共用此上限（${MIN_AI_REVIEW_PAGE_CONTEXT_CHARS}–${MAX_AI_REVIEW_PAGE_CONTEXT_CHARS} 字）；同时开启时优先给评论最多 60% 并自动去重，仅在生成或润色时读取当前页。`,
          }),
          this.switchRow("提醒 AI 避免剧透", this.aiReviewAvoidSpoilers),
          this.field("补充要求（可选）", this.aiReviewExtraInstruction),
          element("details", { className: "scout-manga-details" }, [
            element("summary", { text: "自定义提示词（高级，留空用默认）" }),
            element("p", {
              className: "scout-note",
              text: `可用占位符：${AI_REVIEW_PLACEHOLDERS.join(" ")}。自定义模板会自动附加 JSON 输出格式约束。`,
            }),
            this.field("系统提示词", this.aiReviewSystemPrompt),
            this.field("参考评价模板", this.aiReviewSuggestTemplate),
            this.field("润色草稿模板", this.aiReviewPolishTemplate),
          ]),
          element("div", { className: "scout-actions" }, [
            this.aiReviewResetButton,
            this.aiReviewClearCacheButton,
          ]),
          element("p", {
            className: "scout-note",
            text: "复用上方 DeepSeek 密钥与模型，即使关闭「启用 AI 识别」也可单独使用；配置与 7 天参考评价缓存均仅保存在本机。",
          }),
        ])),
        element("section", { className: "scout-section" }, [
          element("h3", { className: "scout-section-title" }, [
            icon(Github),
            "GitHub 番剧仓库",
          ]),
          element("div", { className: "scout-onboarding" }, [
            element("h4", { text: "先区分两个仓库" }),
            element("div", { className: "scout-repo-roles" }, [
              element("div", { className: "scout-repo-role" }, [
                element("span", {
                  className: "scout-repo-role-label",
                  text: "公开模板仓库",
                }),
                element("strong", { text: TEMPLATE_REPOSITORY }),
                element("small", {
                  text: "只提供代码、页面和脚本，不要填写到同步地址。",
                }),
              ]),
              element("div", {
                className: "scout-repo-role scout-repo-role-own",
              }, [
                element("span", {
                  className: "scout-repo-role-label",
                  text: "你的个人数据仓库",
                }),
                element("strong", { text: "owner/my-anime-life" }),
                element("small", {
                  text: "评分、评价和 JSONL 记录都保存到这里。",
                }),
              ]),
            ]),
            element("h4", { text: "四步完成配置" }),
            element("ol", {}, [
              element("li", {
                text: "点击“用模板新建”，创建自己的个人数据仓库。推荐命名为 my-anime-life；不要直接 Fork 模板。",
              }),
              element("li", {
                text: "创建 Fine-grained Token，只授权这个个人数据仓库，权限设为 Contents: Read and write；Token 不是账户密码。",
              }),
              element("li", {
                text: "填写个人数据仓库地址、分支和 Token。Token 只保存在本机 Tampermonkey 存储中。",
              }),
              element("li", {
                text: "点击“检查连接”，成功后保存。如果希望发布展示页，再把仓库 Pages 来源设为 GitHub Actions。",
              }),
            ]),
            element("div", { className: "scout-onboarding-actions" }, [
              this.githubTemplateCheckButton,
              element(
                "a",
                {
                  className: "scout-button",
                  attrs: {
                    href: TEMPLATE_GENERATE_URL,
                    target: "_blank",
                    rel: "noreferrer",
                  },
                },
                [icon(GitFork), "用模板新建"],
              ),
              element(
                "a",
                {
                  className: "scout-button",
                  attrs: {
                    href: FINE_GRAINED_TOKEN_URL,
                    target: "_blank",
                    rel: "noreferrer",
                  },
                },
                [icon(ShieldCheck), "创建 Token"],
              ),
              element(
                "a",
                {
                  className: "scout-button",
                  attrs: {
                    href: GITHUB_PAGES_DOCS_URL,
                    target: "_blank",
                    rel: "noreferrer",
                  },
                },
                [icon(CircleHelp), "Pages 帮助"],
              ),
            ]),
            this.githubTemplateStatus,
            this.githubSetupChecklist,
          ]),
          this.switchRow("启用 GitHub 同步", this.githubEnabled),
          this.field("仓库地址", this.githubRepositoryUrl),
          element("div", { className: "scout-field-grid" }, [
            this.field("分支", this.githubBranch),
            this.field("细粒度 Token", this.githubToken),
          ]),
          element("div", { className: "scout-actions" }, [
            this.githubCheckButton,
            this.githubOpenRepoLink,
            this.githubPagesLink,
          ]),
          this.githubConnectionStatus,
          element("p", {
            className: "scout-note",
            text: "同步地址必须填写你从模板生成的个人数据仓库，不能填写公开模板仓库。Fork 会复制公开分支和旧提交，无法只排除数据文件，因此不推荐。",
          }),
        ]),
        element("section", { className: "scout-section" }, [
          element("h3", { className: "scout-section-title" }, [
            icon(BookOpen),
            "追漫提示词",
          ]),
          this.switchRow("要求严格防剧透", this.mangaPromptNoSpoilers),
          this.switchRow("询问跳过章节与改编改动", this.mangaPromptIncludeDifferences),
          this.switchRow("询问后续剩余篇幅", this.mangaPromptIncludeLatestGap),
          this.switchRow("附带已查到的漫画话卷参考", this.mangaPromptIncludeSourceMeta),
          this.field("补充要求（可选）", this.mangaPromptExtraInstruction),
          element("details", { className: "scout-manga-details" }, [
            element("summary", { text: "自定义模板（高级，留空用默认）" }),
            element("p", {
              className: "scout-note",
              text: "可用占位符：{title} {season} {progress} {watchedEpisode} {mangaTitle} {mangaSummary} {adaptationRange} {sourceMeta} {requirements} {extraInstruction}",
            }),
            this.field("正在追模板", this.mangaPromptWatchingTemplate),
            this.field("已看完模板", this.mangaPromptCompletedTemplate),
            this.field("待看（第 0 集）模板", this.mangaPromptPlanTemplate),
          ]),
          element("div", { className: "scout-actions" }, [
            this.mangaPromptResetButton,
          ]),
          element("p", {
            className: "scout-note",
            text: "点击识别结果中的原作漫画进度条即可复制提示词；切换到「正在追」时会自动携带当前已选集数。",
          }),
        ]),
        element("footer", { className: "scout-footer" }, [
          this.settingsFooterStatus,
          element("div", { className: "scout-footer-actions" }, [
            this.resetButton,
            this.saveButton,
          ]),
        ]),
      ],
    );

    this.populateSettings(settings);
    return this.settingsView;
  }

  field(label, control) {
    return element("label", { className: "scout-field" }, [
      element("span", { text: label }),
      control,
    ]);
  }

  switchRow(label, control) {
    return element("label", { className: "scout-switch" }, [
      element("span", { text: label }),
      control,
    ]);
  }

  populateSettings(settings, options = {}) {
    const preserveGithubConnection =
      options.preserveGithubConnection === true &&
      this.githubConnectionChecked;
    this.githubConnectionChecked = preserveGithubConnection;
    this.indexEnabled.checked = settings.index.enabled;
    this.indexSource.value = settings.index.source;
    this.customIndexUrl.value = settings.index.customIndexUrl;
    this.updateFrequency.value = settings.index.updateFrequency;
    this.regexCandidates.checked = settings.matching.useRegexCandidates;
    this.fuzzyThreshold.value = settings.matching.fuzzyThreshold;
    this.fuzzyOutput.value = Number(settings.matching.fuzzyThreshold).toFixed(2);
    this.autoAiThreshold.value = settings.matching.autoAiThreshold;
    this.autoAiOutput.value = Number(settings.matching.autoAiThreshold).toFixed(2);
    this.aiEnabled.checked = settings.ai.enabled;
    this.aiAutoFallback.checked = settings.ai.autoFallback;
    this.apiKey.value = settings.ai.apiKey;
    this.aiBaseUrl.value = settings.ai.baseUrl;
    this.aiModel.value = settings.ai.model;
    this.maxContextChars.value = settings.ai.maxContextChars;
    this.githubEnabled.checked = settings.github.enabled;
    this.githubRepositoryUrl.value = settings.github.repositoryUrl;
    this.githubBranch.value = settings.github.branch;
    this.githubToken.value = settings.github.token;
    this.githubLastSyncedAt = settings.github.lastSyncedAt;
    this.populateAiReviewSettings(settings.aiReview);
    this.populateMangaPromptSettings(settings.mangaPrompt);
    if (!preserveGithubConnection) {
      this.githubConnectionStatus.textContent = this.githubLastSyncedAt
        ? `上次 GitHub 保存：${formatRecordTime(this.githubLastSyncedAt)}`
        : "尚未检查仓库连接。";
      delete this.githubConnectionStatus.dataset.tone;
    }
    this.githubTemplateStatus.textContent =
      "模板状态尚未检查。创建个人仓库前建议先确认。";
    delete this.githubTemplateStatus.dataset.tone;
    this.syncCustomUrlVisibility();
    this.syncSettingsDisabledState();
    this.syncGithubRepositoryLinks();
    this.syncGithubDisabledState();
    this.updateGithubSetupChecklist();
  }

  syncCustomUrlVisibility() {
    this.customUrlField.hidden =
      this.indexSource.value !== INDEX_SOURCES.CUSTOM;
  }

  syncSettingsDisabledState() {
    const indexControlsDisabled = !this.indexEnabled.checked;
    this.indexSource.disabled = indexControlsDisabled;
    this.updateFrequency.disabled = indexControlsDisabled;
    this.clearIndexButton.disabled = indexControlsDisabled;
    this.customIndexUrl.disabled =
      indexControlsDisabled ||
      this.indexSource.value !== INDEX_SOURCES.CUSTOM;

    const aiRecognitionDisabled = !this.aiEnabled.checked;
    const aiReviewDisabled = !this.aiReviewEnabled.checked;
    const deepSeekCredentialsDisabled = aiRecognitionDisabled && aiReviewDisabled;
    this.aiAutoFallback.disabled = aiRecognitionDisabled;
    this.apiKey.disabled = deepSeekCredentialsDisabled;
    this.aiBaseUrl.disabled = deepSeekCredentialsDisabled;
    this.aiModel.disabled = deepSeekCredentialsDisabled;
    this.maxContextChars.disabled = aiRecognitionDisabled;
    this.aiReviewAutoSummarize.disabled = aiReviewDisabled;
    this.aiReviewAutoGenerateOnOpen.disabled = aiReviewDisabled;
    this.aiReviewShowSummary.disabled = aiReviewDisabled;
    this.aiReviewStyle.disabled = aiReviewDisabled;
    this.aiReviewLength.disabled = aiReviewDisabled;
    this.aiReviewSuggestionCount.disabled = aiReviewDisabled;
    this.aiReviewIncludeLexicon.disabled = aiReviewDisabled;
    this.aiReviewIncludePageComments.disabled = aiReviewDisabled;
    this.aiReviewIncludePageText.disabled = aiReviewDisabled;
    this.aiReviewMaxPageContextChars.disabled =
      aiReviewDisabled ||
      (!this.aiReviewIncludePageComments.checked &&
        !this.aiReviewIncludePageText.checked);
    this.aiReviewAvoidSpoilers.disabled = aiReviewDisabled;
    this.aiReviewExtraInstruction.disabled = aiReviewDisabled;
    this.aiReviewSystemPrompt.disabled = aiReviewDisabled;
    this.aiReviewSuggestTemplate.disabled = aiReviewDisabled;
    this.aiReviewPolishTemplate.disabled = aiReviewDisabled;
    this.aiButton.disabled = this.busy;
  }

  syncGithubRepositoryLinks() {
    let repository = null;
    try {
      repository = parseGithubRepository(this.githubRepositoryUrl.value);
    } catch {
      this.githubOpenRepoLink.hidden = true;
      this.githubOpenRepoLink.setAttribute("href", "#");
      this.githubPagesLink.href = GITHUB_PAGES_DOCS_URL;
      this.githubPagesLink.lastChild.textContent = "Pages 设置说明";
      return;
    }

    this.githubOpenRepoLink.hidden = false;
    this.githubOpenRepoLink.href = repository.webUrl;
    this.githubPagesLink.href = `${repository.webUrl}/settings/pages`;
    this.githubPagesLink.lastChild.textContent = "Pages 设置";
  }

  syncGithubDisabledState() {
    const githubDisabled = !this.githubEnabled.checked;
    this.githubRepositoryUrl.disabled = githubDisabled;
    this.githubBranch.disabled = githubDisabled;
    this.githubToken.disabled = githubDisabled;
    this.githubCheckButton.disabled =
      githubDisabled || this.githubConnectionChecking;
  }

  setGithubSetupStep(step, state, text) {
    step.row.dataset.state = state;
    step.status.textContent = text;
  }

  updateGithubSetupChecklist() {
    if (!this.githubSetupChecklist) {
      return;
    }

    let repository = null;
    let repositoryState = "pending";
    let repositoryText = "待填写";
    try {
      repository = parseGithubRepository(this.githubRepositoryUrl.value);
      if (
        repository.fullName.toLocaleLowerCase() ===
        TEMPLATE_REPOSITORY.toLocaleLowerCase()
      ) {
        repositoryState = "bad";
        repositoryText = "不能使用模板仓库";
      } else {
        repositoryState = "ready";
        repositoryText = repository.fullName;
      }
    } catch {
      repositoryText = this.githubRepositoryUrl.value.trim()
        ? "地址格式有误"
        : "待填写";
    }

    const tokenReady = Boolean(this.githubToken.value.trim());
    const connectionReady =
      this.githubConnectionChecked &&
      repositoryState === "ready" &&
      tokenReady;
    const syncReady = Boolean(this.githubLastSyncedAt);
    this.setGithubSetupStep(
      this.githubRepositoryStep,
      repositoryState,
      repositoryText,
    );
    this.setGithubSetupStep(
      this.githubTokenStep,
      tokenReady ? "ready" : "pending",
      tokenReady ? "已填写" : "待填写",
    );
    this.setGithubSetupStep(
      this.githubConnectionStep,
      connectionReady ? "ready" : "pending",
      connectionReady ? "连接正常" : "待检查",
    );
    this.setGithubSetupStep(
      this.githubSyncStep,
      syncReady ? "ready" : "pending",
      syncReady ? formatRecordTime(this.githubLastSyncedAt) : "待完成",
    );

    const completed = [
      repositoryState === "ready",
      tokenReady,
      connectionReady,
      syncReady,
    ].filter(Boolean).length;
    this.githubSetupSummary.textContent = `配置进度 ${completed}/4`;
    if (repositoryState === "bad") {
      this.githubSetupSummary.textContent += " · 同步地址不能是公开模板仓库";
    }
  }

  populateAiReviewSettings(aiReviewSettings = DEFAULT_AI_REVIEW_CONFIG) {
    const config = normalizeAiReviewConfig(aiReviewSettings);
    this.aiReviewEnabled.checked = config.enabled;
    this.aiReviewAutoSummarize.checked = config.autoSummarize;
    this.aiReviewAutoGenerateOnOpen.checked = config.autoGenerateOnOpen;
    this.aiReviewShowSummary.checked = config.showSummary;
    this.aiReviewStyle.value = config.style;
    this.aiReviewLength.value = config.length;
    this.aiReviewSuggestionCount.value = String(config.suggestionCount);
    this.aiReviewIncludeLexicon.checked = config.includeLexicon;
    this.aiReviewIncludePageComments.checked = config.includePageComments;
    this.aiReviewIncludePageText.checked = config.includePageText;
    this.aiReviewMaxPageContextChars.value = String(config.maxPageContextChars);
    this.aiReviewAvoidSpoilers.checked = config.avoidSpoilers;
    this.aiReviewExtraInstruction.value = config.extraInstruction;
    this.aiReviewSystemPrompt.value = config.systemPrompt;
    this.aiReviewSuggestTemplate.value = config.suggestTemplate;
    this.aiReviewPolishTemplate.value = config.polishTemplate;
  }

  collectAiReviewSettings() {
    return {
      enabled: this.aiReviewEnabled.checked,
      autoSummarize: this.aiReviewAutoSummarize.checked,
      autoGenerateOnOpen: this.aiReviewAutoGenerateOnOpen.checked,
      showSummary: this.aiReviewShowSummary.checked,
      style: this.aiReviewStyle.value,
      length: this.aiReviewLength.value,
      suggestionCount: Number(this.aiReviewSuggestionCount.value),
      includeLexicon: this.aiReviewIncludeLexicon.checked,
      includePageComments: this.aiReviewIncludePageComments.checked,
      includePageText: this.aiReviewIncludePageText.checked,
      maxPageContextChars: Number(this.aiReviewMaxPageContextChars.value),
      avoidSpoilers: this.aiReviewAvoidSpoilers.checked,
      extraInstruction: this.aiReviewExtraInstruction.value,
      systemPrompt: this.aiReviewSystemPrompt.value,
      suggestTemplate: this.aiReviewSuggestTemplate.value,
      polishTemplate: this.aiReviewPolishTemplate.value,
    };
  }

  populateMangaPromptSettings(promptSettings = DEFAULT_MANGA_PROMPT_CONFIG) {
    const config = {
      ...DEFAULT_MANGA_PROMPT_CONFIG,
      ...(promptSettings && typeof promptSettings === "object" ? promptSettings : {}),
    };
    this.mangaPromptNoSpoilers.checked = Boolean(config.noSpoilers);
    this.mangaPromptIncludeDifferences.checked = Boolean(config.includeDifferences);
    this.mangaPromptIncludeLatestGap.checked = Boolean(config.includeLatestGap);
    this.mangaPromptIncludeSourceMeta.checked = Boolean(config.includeSourceMeta);
    this.mangaPromptExtraInstruction.value = String(config.extraInstruction ?? "");
    this.mangaPromptWatchingTemplate.value = String(config.watchingTemplate ?? "");
    this.mangaPromptCompletedTemplate.value = String(config.completedTemplate ?? "");
    this.mangaPromptPlanTemplate.value = String(config.planToWatchTemplate ?? "");
  }

  collectMangaPromptSettings() {
    return {
      noSpoilers: this.mangaPromptNoSpoilers.checked,
      includeDifferences: this.mangaPromptIncludeDifferences.checked,
      includeLatestGap: this.mangaPromptIncludeLatestGap.checked,
      includeSourceMeta: this.mangaPromptIncludeSourceMeta.checked,
      extraInstruction: this.mangaPromptExtraInstruction.value,
      watchingTemplate: this.mangaPromptWatchingTemplate.value,
      completedTemplate: this.mangaPromptCompletedTemplate.value,
      planToWatchTemplate: this.mangaPromptPlanTemplate.value,
    };
  }

  async copyCurrentMangaPrompt() {
    if (!this.currentMangaInfo || !this.currentMangaItem) {
      return;
    }
    const isWatching = this.recordMode === WATCH_MODES.WATCHING;
    const watchedEpisode = isWatching ? (this.recordWatchedEpisode ?? 0) : null;
    const title = itemDisplayTitle(this.currentMangaItem);
    const prompt = buildMangaPrompt(
      {
        title,
        seasonLabel: seasonLabelFromItem(this.currentMangaItem),
        isWatching,
        watchedEpisode,
        mangaInfo: this.currentMangaInfo,
      },
      this.settingsStore.get().mangaPrompt,
    );
    const copied = await this.copyTextToClipboard(prompt);
    if (!copied) {
      this.showToast("复制失败，请检查剪贴板权限", { tone: "error" });
      return;
    }
    this.mangaSourceTrigger.classList.add("is-copied");
    this.mangaSourceCopyBadge.replaceChildren(icon(Check), "已复制");
    clearTimeout(this.mangaCopyTimer);
    this.mangaCopyTimer = setTimeout(() => {
      this.mangaSourceTrigger.classList.remove("is-copied");
      this.mangaSourceCopyBadge.replaceChildren(icon(Copy), "复制提示词");
    }, 1800);
    const progressSuffix = isWatching
      ? watchedEpisode === 0
        ? "待看"
        : `第 ${watchedEpisode} 集`
      : "已看完";
    this.showToast(`已复制《${title}》（${progressSuffix}）追漫提示词`);
  }

  collectGithubSettings() {
    return {
      enabled: this.githubEnabled.checked,
      repositoryUrl: this.githubRepositoryUrl.value.trim(),
      branch: this.githubBranch.value.trim() || "main",
      token: this.githubToken.value.trim(),
      lastSyncedAt: this.githubLastSyncedAt,
    };
  }

  githubRecordConfig(settings = this.settingsStore.get()) {
    const github = settings?.github ?? {};
    if (!github.enabled || !String(github.repositoryUrl ?? "").trim()) {
      return null;
    }
    try {
      parseGithubRepository(github.repositoryUrl);
      return github;
    } catch {
      return null;
    }
  }

  saveSettings(options = {}) {
    const previous = this.settingsStore.get();
    const settings = this.settingsStore.update({
      index: {
        enabled: this.indexEnabled.checked,
        source: this.indexSource.value,
        customIndexUrl: this.customIndexUrl.value,
        updateFrequency: this.updateFrequency.value,
      },
      matching: {
        useRegexCandidates: this.regexCandidates.checked,
        fuzzyThreshold: Number(this.fuzzyThreshold.value),
        autoAiThreshold: Number(this.autoAiThreshold.value),
      },
      ai: {
        enabled: this.aiEnabled.checked,
        autoFallback: this.aiAutoFallback.checked,
        apiKey: this.apiKey.value,
        baseUrl: this.aiBaseUrl.value,
        model: this.aiModel.value,
        maxContextChars: Number(this.maxContextChars.value),
      },
      aiReview: this.collectAiReviewSettings(),
      github: this.collectGithubSettings(),
      mangaPrompt: this.collectMangaPromptSettings(),
    });
    this.populateSettings(settings, {
      preserveGithubConnection: true,
    });
    if (options.quiet !== true) {
      this.showToast("设置已保存");
    }
    if (options.notify !== false) {
      this.onSettingsSaved?.(settings, previous);
    }
    if (
      this.currentResult?.context?.pageKind === "bilibili-follow" &&
      this.batchSection
    ) {
      this.renderBatchCards();
    }
    const githubChanged =
      Boolean(previous?.github?.enabled) !== Boolean(settings?.github?.enabled) ||
      String(previous?.github?.repositoryUrl ?? "").trim() !==
        String(settings?.github?.repositoryUrl ?? "").trim() ||
      String(previous?.github?.branch ?? "").trim() !==
        String(settings?.github?.branch ?? "").trim() ||
      String(previous?.github?.token ?? "").trim() !==
        String(settings?.github?.token ?? "").trim();
    if (githubChanged) {
      this.watchingOverviewRecords = [];
      this.watchingOverviewPage = 0;
      this.watchingOverviewFilter = WATCHING_SHELF_FILTERS.ALL;
      this.watchingOverviewRequestId += 1;
      if (this.watchingOverviewSection && !this.watchingOverviewSection.hidden && !this.currentResult) {
        this.prepareInitialPanelView();
      } else {
        this.syncWatchingBackButton();
      }
    }
    if (
      options.reloadGithub !== false &&
      this.recordItem?.id &&
      this.githubRecordConfig(settings)
    ) {
      this.loadRemoteRecordForCurrentItem();
    }
    this.syncReviewAiAfterSettingsChange(settings);
    return settings;
  }

  resetSettings() {
    const previous = this.settingsStore.get();
    const settings = this.settingsStore.reset();
    this.populateSettings(settings);
    this.showToast("设置已恢复默认值");
    this.onSettingsSaved?.(settings, previous);
    this.recordLoadRequestId += 1;
    this.recordRemoteRecord = null;
    this.recordRemoteSource = null;
    this.clearDeleteArchivedConfirm();
    if (this.recordModeSource === "remote") {
      this.recordMode = this.recordInferredMode;
      this.recordModeSource = "auto";
    }
    this.setRecordRemoteLink(null);
    this.syncRecordWatchState();
    this.syncRecordGithubState();
    if (
      this.currentResult?.context?.pageKind === "bilibili-follow" &&
      this.batchSection
    ) {
      this.renderBatchCards();
    }
    this.syncReviewAiAfterSettingsChange(settings);
  }

  async runGithubTemplateCheck() {
    if (!this.githubRecords || this.githubTemplateChecking) {
      return;
    }
    this.githubTemplateChecking = true;
    this.githubTemplateCheckButton.classList.add("is-loading");
    this.githubTemplateCheckButton.disabled = true;
    this.githubTemplateStatus.textContent = "正在检查公开模板仓库…";
    delete this.githubTemplateStatus.dataset.tone;
    try {
      const result = await this.githubRecords.checkTemplateRepository();
      if (result.ready && result.defaultBranch === "main") {
        this.githubTemplateStatus.textContent =
          `${result.fullName} 已公开并启用 Template · 默认分支 main`;
        this.githubTemplateStatus.dataset.tone = "good";
      } else {
        const issues = [];
        if (result.private) {
          issues.push("仓库不是公开状态");
        }
        if (!result.isTemplate) {
          issues.push("尚未启用 Template repository");
        }
        if (result.defaultBranch !== "main") {
          issues.push(`默认分支为 ${result.defaultBranch}`);
        }
        this.githubTemplateStatus.textContent =
          `模板尚未就绪：${issues.join("；")}`;
        this.githubTemplateStatus.dataset.tone = "bad";
      }
    } catch (error) {
      this.githubTemplateStatus.textContent =
        `模板检查失败：${toErrorMessage(error)}`;
      this.githubTemplateStatus.dataset.tone = "bad";
    } finally {
      this.githubTemplateChecking = false;
      this.githubTemplateCheckButton.classList.remove("is-loading");
      this.githubTemplateCheckButton.disabled = false;
    }
  }

  async runGithubConnectionCheck() {
    if (!this.githubRecords || this.githubConnectionChecking) {
      return;
    }
    const token = this.githubToken.value.trim();
    if (!token) {
      this.githubConnectionChecked = false;
      this.githubConnectionStatus.textContent =
        "请先填写仅限个人数据仓库的细粒度 Token。未认证的 GitHub API 很容易触发限流。";
      this.githubConnectionStatus.dataset.tone = "bad";
      this.githubToken.focus();
      this.updateGithubSetupChecklist();
      return;
    }
    try {
      const repository = parseGithubRepository(
        this.githubRepositoryUrl.value,
      );
      if (
        repository.fullName.toLocaleLowerCase() ===
        TEMPLATE_REPOSITORY.toLocaleLowerCase()
      ) {
        this.githubConnectionChecked = false;
        this.githubConnectionStatus.textContent =
          "当前填写的是公开模板仓库。请先用“用模板新建”创建个人数据仓库，再填写新仓库地址。";
        this.githubConnectionStatus.dataset.tone = "bad";
        this.updateGithubSetupChecklist();
        return;
      }
    } catch (error) {
      this.githubConnectionChecked = false;
      this.githubConnectionStatus.textContent = toErrorMessage(error);
      this.githubConnectionStatus.dataset.tone = "bad";
      this.updateGithubSetupChecklist();
      return;
    }

    this.githubConnectionChecking = true;
    this.githubCheckButton.classList.add("is-loading");
    this.githubConnectionStatus.textContent = "正在检查 GitHub 仓库…";
    delete this.githubConnectionStatus.dataset.tone;
    this.syncGithubDisabledState();
    try {
      const result = await this.githubRecords.checkConnection({
        enabled: this.githubEnabled.checked,
        repositoryUrl: this.githubRepositoryUrl.value,
        branch: this.githubBranch.value,
        token,
      });
      if (result.canWrite === false) {
        this.githubConnectionChecked = false;
        this.githubConnectionStatus.textContent =
          "仓库可访问，但 Token 没有 Contents 写权限。请编辑 Token，将 Contents 设为 Read and write。";
        this.githubConnectionStatus.dataset.tone = "bad";
        return;
      }
      this.githubConnectionChecked = true;
      const visibility = result.private ? "私有仓库" : "公开仓库";
      const accessLabel =
        result.canWrite === true
          ? "可读写"
          : "可访问 · 写权限待实际同步确认";
      this.githubConnectionStatus.textContent =
        `${result.fullName} ${accessLabel} · ${visibility} · 默认分支 ${result.defaultBranch}`;
      this.githubConnectionStatus.dataset.tone = "good";
    } catch (error) {
      this.githubConnectionChecked = false;
      this.githubConnectionStatus.textContent =
        `连接失败：${toErrorMessage(error)}`;
      this.githubConnectionStatus.dataset.tone = "bad";
    } finally {
      this.githubConnectionChecking = false;
      this.githubCheckButton.classList.remove("is-loading");
      this.syncGithubDisabledState();
      this.updateGithubSetupChecklist();
    }
  }

  async runIndexUpdate() {
    this.updateIndexButton.disabled = true;
    try {
      await this.onUpdateIndex?.();
    } catch (error) {
      this.showToast(error.message);
    } finally {
      this.updateIndexButton.disabled = !this.indexEnabled.checked;
    }
  }

  async runClearIndex() {
    this.clearIndexButton.disabled = true;
    try {
      await this.onClearIndex?.();
      this.showToast("本地索引缓存已清除");
    } catch (error) {
      this.showToast(error.message);
    } finally {
      this.clearIndexButton.disabled = !this.indexEnabled.checked;
    }
  }

  setIndexState(state) {
    this.indexState = state;
    const version = state.sourceVersion ? ` · ${state.sourceVersion}` : "";
    const count = state.itemCount
      ? ` · ${state.itemCount.toLocaleString("zh-CN")} 条`
      : "";
    this.panelStatus.textContent = `${state.message}${count}${version}`;
    this.launcherDot.dataset.tone = stateTone(state.status);
    if (this.indexStatusLine) {
      this.indexStatusLine.textContent = `${state.message}${count}${version}`;
    }
    if (this.settingsFooterStatus) {
      this.settingsFooterStatus.textContent =
        state.status === INDEX_STATES.READY
          ? "设置保存在油猴扩展中"
          : state.message;
    }
    this.settingsWindowStatus.textContent = state.message;
    if (this.updateIndexButton) {
      this.updateIndexButton.disabled =
        !this.settingsStore.get().index.enabled ||
        state.status === INDEX_STATES.UPDATING ||
        state.status === INDEX_STATES.CHECKING;
    }
  }

  async copyTextToClipboard(text) {
    const value = String(text ?? "");
    if (!value) {
      return false;
    }
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(value);
        return true;
      } catch {
        // Fallback to hidden textarea copy below.
      }
    }
    try {
      const textarea = document.createElement("textarea");
      textarea.value = value;
      textarea.setAttribute("readonly", "");
      textarea.style.position = "fixed";
      textarea.style.top = "-9999px";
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

  getWatchingRepoContext() {
    try {
      return resolveWatchingRepoConfig(this.githubRecords?.getConfig?.());
    } catch {
      return null;
    }
  }

  watchingShelfRepoKey() {
    return this.getWatchingRepoContext()?.repoKey ?? "";
  }

  readWatchingShelfCache() {
    const repoKey = this.watchingShelfRepoKey();
    if (!repoKey) {
      return null;
    }
    const raw = readStorageRaw(WATCHING_SHELF_CACHE_KEY, "");
    if (!raw) {
      return null;
    }
    try {
      const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
      const entry = parsed?.[repoKey];
      if (!entry || !Array.isArray(entry.records)) {
        return null;
      }
      const updatedAt = Number(entry.updatedAt) || 0;
      return {
        records: normalizeWatchingShelfRecords(entry.records),
        updatedAt,
        fresh: Date.now() - updatedAt < WATCHING_SHELF_CACHE_TTL_MS,
      };
    } catch {
      return null;
    }
  }

  writeWatchingShelfCache(records) {
    const repoKey = this.watchingShelfRepoKey();
    const normalized = normalizeWatchingShelfRecords(records);
    this.watchingOverviewRecords = normalized;
    if (!repoKey) {
      return normalized;
    }
    let store = {};
    try {
      const raw = readStorageRaw(WATCHING_SHELF_CACHE_KEY, "");
      const parsed = raw ? (typeof raw === "string" ? JSON.parse(raw) : raw) : {};
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        store = parsed;
      }
    } catch {
      store = {};
    }
    writeStorageRaw(
      WATCHING_SHELF_CACHE_KEY,
      JSON.stringify({
        ...store,
        [repoKey]: {
          records: normalized,
          updatedAt: Date.now(),
        },
      }),
    );
    return normalized;
  }

  upsertWatchingShelfRecord(record) {
    if (!record?.id) {
      return;
    }
    const existing =
      this.watchingOverviewRecords.length > 0
        ? this.watchingOverviewRecords
        : this.readWatchingShelfCache()?.records ?? [];
    const filtered = existing.filter(
      (entry) => String(entry.id) !== String(record.id),
    );
    const updated = this.writeWatchingShelfCache([record, ...filtered]);
    this.syncWatchingBackButton();
    if (this.watchingOverviewSection && !this.watchingOverviewSection.hidden) {
      this.renderWatchingOverviewList(updated);
    }
  }

  removeWatchingShelfRecord(targetId, item = null) {
    const existing =
      this.watchingOverviewRecords.length > 0
        ? this.watchingOverviewRecords
        : this.readWatchingShelfCache()?.records ?? [];
    const next = existing.filter(
      (entry) => !watchingRecordMatchesItem(entry, targetId, item),
    );
    if (next.length === existing.length) {
      return;
    }
    const updated = this.writeWatchingShelfCache(next);
    this.syncWatchingBackButton();
    if (this.watchingOverviewSection && !this.watchingOverviewSection.hidden) {
      if (updated.length > 0) {
        this.renderWatchingOverviewList(updated);
      } else {
        this.watchingOverviewSection.hidden = true;
        if (!this.restoreCachedRecognition()) {
          this.resetToIdleView();
        }
      }
    }
  }

  syncWatchingBackButton() {
    if (!this.watchingBackButton) {
      return;
    }
    this.watchingBackButton.hidden = !(
      this.watchingOverviewRecords.length > 0 &&
      Boolean(this.currentResult) &&
      this.watchingOverviewSection?.hidden !== false
    );
  }

  isArchivedDraft(draft) {
    if (!draft) {
      return false;
    }
    const itemId = String(draft?.selectedResult?.item?.id ?? draft?.item?.id ?? "").trim();
    const stored = itemId ? this.personalRecordStore?.get?.(itemId) : null;
    return isDraftAlreadyArchived(draft, stored);
  }

  isPendingDraft(draft) {
    if (!draft) {
      return false;
    }
    const itemId = String(draft?.selectedResult?.item?.id ?? draft?.item?.id ?? "").trim();
    const stored = itemId ? this.personalRecordStore?.get?.(itemId) : null;
    return isInitialOpenDraft(draft, stored);
  }

  hasCurrentPendingDraft() {
    if (!this.recordItem?.id) {
      return false;
    }
    if (this.recordDirty) {
      return true;
    }
    const stored = this.personalRecordStore?.get?.(this.recordItem.id) ?? null;
    const currentSnapshot = {
      rating: this.recordRating,
      review: this.reviewInput?.value ?? "",
      mode: this.recordMode,
      watchedEpisode: this.recordWatchedEpisode,
      remoteSource: this.recordRemoteSource,
      syncedFromRemote: stored?.syncedFromRemote === true,
    };
    return isInitialOpenDraft(currentSnapshot, stored);
  }

  findEligibleCachedDraft({ requirePendingContent = false } = {}) {
    const currentPageDraft = this.recognitionCache?.get(location.href);
    if (currentPageDraft) {
      if (this.isArchivedDraft(currentPageDraft)) {
        this.recognitionCache?.clear(location.href);
        const itemId = currentPageDraft?.selectedResult?.item?.id ?? currentPageDraft?.item?.id;
        if (itemId) {
          this.recognitionCache?.clearItem(itemId);
        }
      } else if (!requirePendingContent || this.isPendingDraft(currentPageDraft)) {
        return { draft: currentPageDraft, pageUrl: null, crossPage: false };
      }
    }
    const staleIds = [];
    const latestOther =
      this.recognitionCache?.getLatest({
        excludePageUrl: location.href,
        predicate: (entry) => {
          if (this.isArchivedDraft(entry)) {
            const id = entry?.selectedResult?.item?.id ?? entry?.item?.id;
            if (id) {
              staleIds.push(id);
            }
            return false;
          }
          return !requirePendingContent || this.isPendingDraft(entry);
        },
      }) ?? null;
    for (const id of staleIds) {
      this.recognitionCache?.clearItem(id);
    }
    if (!latestOther) {
      return null;
    }
    return {
      draft: latestOther.draft,
      pageUrl: latestOther.pageUrl,
      crossPage: true,
    };
  }

  resetToIdleView() {
    this.currentResult = null;
    this.selectedResult = null;
    this.recordItem = null;
    this.recordRemoteRecord = null;
    this.recordRemoteSource = null;
    this.recordDirty = false;
    this.recognitionDraftPageUrl = null;
    this.recognitionDraftCrossPage = false;
    this.autoRestoredDraft = false;
    this.episodePickerOpen = false;
    this.resetReviewLexicon({ close: true });
    this.resetReviewAi({ close: true });
    this.setSelectedCover(null);
    this.resultBadge.textContent = "等待识别";
    this.resultBadge.dataset.tone = "none";
    this.resultTitle.textContent = "尚未识别";
    this.resultSubtitle.textContent = "点击入口或“识别当前页”读取当前页面。";
    this.evidenceStrip.textContent = "";
    this.siteLink.hidden = true;
    this.bangumiLink.hidden = true;
    this.mangaSourceNote.hidden = true;
    this.watchingOverviewSection.hidden = true;
    this.resultListSection.hidden = true;
    this.titleCandidateSection.hidden = true;
    this.manualSearchSection.hidden = true;
    this.batchSection.hidden = true;
    this.recordSection.hidden = true;
    this.diagnostics.hidden = true;
    if (this.rescanButtonTextNode) {
      this.rescanButtonTextNode.textContent = "识别当前页";
    }
    this.syncWatchingBackButton();
  }

  setWatchingOverviewPage(nextPage) {
    const clamped = Math.max(0, Math.trunc(Number(nextPage) || 0));
    if (clamped === this.watchingOverviewPage) {
      return;
    }
    this.watchingOverviewPage = clamped;
    this.renderWatchingOverviewList(this.watchingOverviewRecords);
    this.watchingOverviewSection?.scrollIntoView?.({
      block: "nearest",
      behavior: "smooth",
    });
  }

  renderWatchingOverviewPager(pageModel) {
    if (!this.watchingOverviewPager) {
      return;
    }
    this.watchingOverviewPager.hidden = !pageModel.showPagination;
    if (!pageModel.showPagination) {
      this.watchingPageNumbers.replaceChildren();
      return;
    }
    this.watchingPagePrevButton.disabled = !pageModel.hasPrev;
    this.watchingPageNextButton.disabled = !pageModel.hasNext;
    const fragment = document.createDocumentFragment();
    for (const token of pageModel.pageTokens) {
      if (token === "ellipsis") {
        fragment.append(
          element("span", {
            className: "scout-watching-page-ellipsis",
            text: "…",
            attrs: { "aria-hidden": "true" },
          }),
        );
        continue;
      }
      const isCurrent = token === pageModel.currentPage;
      fragment.append(
        element("button", {
          className: `scout-watching-page-num${isCurrent ? " is-active" : ""}`,
          text: String(token + 1),
          attrs: {
            type: "button",
            "aria-label": `第 ${token + 1} 页`,
            ...(isCurrent ? { "aria-current": "page" } : {}),
          },
          on: {
            click: () => this.setWatchingOverviewPage(token),
          },
        }),
      );
    }
    this.watchingPageNumbers.replaceChildren(fragment);
  }

  renderWatchingOverviewList(records) {
    const list = Array.isArray(records) ? records : [];
    const watchingCount = filterWatchingShelfRecords(
      list,
      WATCHING_SHELF_FILTERS.WATCHING,
    ).length;
    const planCount = filterWatchingShelfRecords(
      list,
      WATCHING_SHELF_FILTERS.PLAN,
    ).length;
    const showFilters = watchingCount > 0 && planCount > 0;
    if (!showFilters && this.watchingOverviewFilter !== WATCHING_SHELF_FILTERS.ALL) {
      this.watchingOverviewFilter = WATCHING_SHELF_FILTERS.ALL;
      this.watchingOverviewPage = 0;
    }
    let filtered = showFilters
      ? filterWatchingShelfRecords(list, this.watchingOverviewFilter)
      : list;
    if (filtered.length === 0 && list.length > 0) {
      this.watchingOverviewFilter = WATCHING_SHELF_FILTERS.ALL;
      this.watchingOverviewPage = 0;
      filtered = list;
    }

    this.watchingOverviewCount.textContent = String(list.length);
    this.watchingOverviewHeading.hidden = showFilters;
    this.watchingFilterBar.hidden = !showFilters;
    if (showFilters) {
      const counts = {
        [WATCHING_SHELF_FILTERS.ALL]: list.length,
        [WATCHING_SHELF_FILTERS.WATCHING]: watchingCount,
        [WATCHING_SHELF_FILTERS.PLAN]: planCount,
      };
      for (const [filterId, entry] of this.watchingFilterButtons.entries()) {
        const selected = filterId === this.watchingOverviewFilter;
        entry.button.classList.toggle("is-active", selected);
        entry.button.setAttribute("aria-selected", String(selected));
        entry.countEl.textContent = String(counts[filterId] ?? 0);
      }
    }

    const pageModel = buildWatchingShelfPageModel(filtered, {
      page: this.watchingOverviewPage,
      pageSize: WATCHING_SHELF_PAGE_SIZE,
    });
    this.watchingOverviewPage = pageModel.currentPage;
    if (pageModel.showPagination) {
      this.watchingOverviewRange.textContent = `${pageModel.start}–${pageModel.end} / ${pageModel.totalItems}`;
      this.watchingOverviewRange.hidden = false;
    } else {
      this.watchingOverviewRange.hidden = true;
    }

    const settings = this.settingsStore.get();
    const canQuickComplete = Boolean(
      this.githubRecords &&
        typeof this.githubRecords.archiveWatchingRecord === "function" &&
        this.githubRecordConfig(settings) &&
        String(settings.github.token ?? "").trim(),
    );
    const anyCompleting = this.watchingCompletingIds.size > 0;

    const fragment = document.createDocumentFragment();
    for (const record of pageModel.items) {
      const isPlanToWatch = record.watchedEpisode === 0;
      const isEmptyEp = record.watchedEpisode === null;
      const epText = formatWatchedEpisode(record.watchedEpisode);
      const pill = element(
        "span",
        {
          className: `scout-watching-pill${
            isPlanToWatch
              ? " is-plan-to-watch"
              : isEmptyEp
                ? " is-empty"
                : ""
          }`,
        },
        [
          element("span", {
            className: "scout-watching-pill-dot",
            attrs: { "aria-hidden": "true" },
          }),
          element("span", { text: epText }),
        ],
      );
      const metaNodes = [pill];
      if (record.season?.label) {
        metaNodes.push(
          element("span", {
            className: "scout-watching-meta-text",
            text: record.season.label,
          }),
        );
      }
      if (hasNumericRating(record)) {
        if (record.season?.label) {
          metaNodes.push(
            element("span", {
              className: "scout-watching-meta-sep",
              text: "·",
              attrs: { "aria-hidden": "true" },
            }),
          );
        }
        metaNodes.push(
          element("span", {
            className: "scout-watching-rating",
            text: `★ ${record.rating}`,
          }),
        );
      }
      const safeCover = normalizeCoverUrl(record.coverUrl);
      const fallbackChar = [...record.title][0] || "番";
      const thumb = element("div", {
        className: `scout-watching-thumb${isPlanToWatch ? " is-plan-to-watch" : ""}`,
      });
      const renderFallback = () => {
        thumb.replaceChildren(
          element("span", {
            className: "scout-watching-thumb-fallback",
            text: fallbackChar,
          }),
        );
      };
      if (safeCover) {
        const img = element("img", {
          attrs: {
            src: safeCover,
            alt: "",
            loading: "lazy",
            decoding: "async",
            referrerpolicy: "no-referrer",
          },
          on: { error: renderFallback },
        });
        thumb.append(img);
      } else {
        renderFallback();
      }

      const mainButton = element(
        "button",
        {
          className: "scout-watching-item-main",
          attrs: {
            type: "button",
            title: `点击查看或更新《${record.title}》`,
          },
          on: {
            click: () => this.openWatchingShelfRecord(record),
          },
        },
        [
          thumb,
          element("div", { className: "scout-watching-item-copy" }, [
            element("span", {
              className: "scout-watching-item-title",
              text: record.title,
            }),
            element("div", { className: "scout-watching-item-meta" }, metaNodes),
          ]),
        ],
      );

      const copyButton = element(
        "button",
        {
          className: "scout-watching-copy-btn",
          attrs: {
            type: "button",
            title: `复制番剧名：${record.title}`,
            "aria-label": `复制番剧名 ${record.title}`,
          },
          on: {
            click: (event) => {
              event.stopPropagation();
              void this.copyWatchingTitle(record.title, copyButton);
            },
          },
        },
        [icon(Copy)],
      );

      const isCompleting = this.watchingCompletingIds.has(record.id);
      const completeButton = canQuickComplete
        ? element(
            "button",
            {
              className: `scout-watching-complete-btn${isCompleting ? " is-loading" : ""}`,
              attrs: {
                type: "button",
                title: isCompleting
                  ? "正在标记为已看完…"
                  : `直接标记《${record.title}》为已看完（移出正在追并加入已看完）`,
                "aria-label": `标记 ${record.title} 为已看完`,
                ...(anyCompleting ? { disabled: "" } : {}),
              },
              on: {
                click: (event) => {
                  event.stopPropagation();
                  void this.completeWatchingShelfRecord(record);
                },
              },
            },
            [icon(isCompleting ? LoaderCircle : CircleCheck, isCompleting ? "scout-spin" : "")],
          )
        : null;

      fragment.append(
        element(
          "div",
          {
            className: `scout-watching-item${isPlanToWatch ? " is-plan-to-watch" : ""}`,
            attrs: { role: "listitem" },
            on: {
              click: (event) => {
                if (event.target?.closest?.("button")) {
                  return;
                }
                this.openWatchingShelfRecord(record);
              },
            },
          },
          [
            mainButton,
            element("div", { className: "scout-watching-item-actions" }, [
              ...(completeButton ? [completeButton] : []),
              copyButton,
              icon(ChevronRight, "scout-watching-chevron"),
            ]),
          ],
        ),
      );
    }
    this.watchingOverviewList.replaceChildren(fragment);
    this.renderWatchingOverviewPager(pageModel);

    const pendingCandidate = this.findEligibleCachedDraft({
      requirePendingContent: true,
    });
    if (pendingCandidate?.draft) {
      const draftItem =
        pendingCandidate.draft.selectedResult?.item ?? pendingCandidate.draft.item;
      const draftTitle = itemDisplayTitle(draftItem) || "未命名作品";
      this.watchingDraftTitleNode.textContent = draftTitle;
      this.watchingDraftTitleNode.title = `未提交草稿：《${draftTitle}》`;
      this.watchingOverviewFooter.hidden = false;
    } else {
      this.watchingOverviewFooter.hidden = true;
    }
  }

  async copyWatchingTitle(title, triggerButton) {
    const copied = await this.copyTextToClipboard(title);
    if (!copied) {
      this.showToast("复制失败，请检查剪贴板权限", { tone: "error" });
      return;
    }
    if (triggerButton) {
      triggerButton.classList.add("is-copied");
      triggerButton.replaceChildren(icon(Check));
      const priorTimer = this.watchingCopyTimers.get(triggerButton);
      if (priorTimer) {
        clearTimeout(priorTimer);
      }
      const timer = setTimeout(() => {
        triggerButton.classList.remove("is-copied");
        triggerButton.replaceChildren(icon(Copy));
      }, 1600);
      this.watchingCopyTimers.set(triggerButton, timer);
    }
    this.showToast(`已复制《${title}》`, { tone: "success", duration: 1800 });
  }

  async completeWatchingShelfRecord(record) {
    if (!record?.id || this.watchingCompletingIds.size > 0 || !this.githubRecords) {
      return;
    }
    const settings = this.settingsStore.get();
    const writable =
      this.githubRecordConfig(settings) &&
      Boolean(String(settings.github.token ?? "").trim());
    if (!writable) {
      this.showToast("请先在扩展设置中配置 GitHub 仓库与 Token。", {
        tone: "warning",
      });
      return;
    }
    const item = watchingRecordToItem(record);
    const selectedResult = {
      item,
      confidence: 1,
      matchedBy: ["watching-shelf"],
    };
    const title = itemDisplayTitle(item) || record.title || "未命名作品";
    this.watchingCompletingIds.add(record.id);
    if (this.watchingOverviewSection && !this.watchingOverviewSection.hidden) {
      this.renderWatchingOverviewList(this.watchingOverviewRecords);
    }
    this.showToast(`正在将《${title}》移出正在追并加入已看完…`, {
      tone: "progress",
      title: "标记为已看完",
      duration: 0,
    });
    try {
      const remote = await this.githubRecords.archiveWatchingRecord({
        item,
        selectedResult,
        rating: hasNumericRating(record) ? Number(record.rating) : null,
        review: String(record.review ?? ""),
        watchingRecordId: record.id,
        onProgress: (progress) => {
          const message = String(progress?.message ?? "").trim();
          const percent = Number(progress?.percent);
          const percentLabel = Number.isFinite(percent) ? ` · ${percent}%` : "";
          this.showToast(
            `${message || `正在同步《${title}》`}${percentLabel}`,
            {
              tone: progress?.phase === "retry" ? "warning" : "progress",
              title: progress?.phase === "retry" ? "正在自动重试" : "标记为已看完",
              duration: 0,
            },
          );
        },
      });
      this.watchingCompletingIds.delete(record.id);
      this.personalRecordStore?.save(
        item.id,
        {
          rating: remote.record?.rating ?? (hasNumericRating(record) ? Number(record.rating) : null),
          review: remote.record?.review ?? String(record.review ?? ""),
          mode: WATCH_MODES.ARCHIVED,
          modeSource: "remote",
          watchedEpisode: null,
          remoteSource: WATCH_MODES.ARCHIVED,
          syncedFromRemote: true,
          updatedAt: remote.record?.updatedAt,
        },
        { preserveUpdatedAt: true },
      );
      this.recognitionCache?.clearItem(item.id);
      if (remote.record?.id && remote.record.id !== item.id) {
        this.recognitionCache?.clearItem(remote.record.id);
      }
      const syncedAt =
        remote.record?.updatedAt || this.settingsStore.get().github.lastSyncedAt;
      const updatedSettings = this.settingsStore.update({
        github: {
          ...this.settingsStore.get().github,
          lastSyncedAt: syncedAt || new Date().toISOString(),
        },
      });
      this.githubLastSyncedAt = updatedSettings.github.lastSyncedAt;
      this.removeWatchingShelfRecord(remote.record?.id || record.id, item);
      if (this.recordItem?.id && watchingRecordMatchesItem(record, this.recordItem.id, this.recordItem)) {
        this.applyRemoteRecord(remote.record, WATCH_MODES.ARCHIVED);
      }
      const commitShort = remote.commit ? `（提交 ${String(remote.commit).slice(0, 7)}）` : "";
      this.showToast(
        `《${title}》已标记为已看完，已移出正在追并写入已看完档案${commitShort}。`,
        {
          tone: "success",
          title: "已标记为已看完",
        },
      );
    } catch (error) {
      this.watchingCompletingIds.delete(record.id);
      if (error instanceof DuplicateRecordError) {
        this.openWatchingShelfRecord(record);
        this.recordMode = WATCH_MODES.ARCHIVED;
        this.recordModeSource = "manual";
        this.syncRecordWatchState();
        this.pendingGithubSave = {
          item,
          selectedResult,
          aiResult: null,
          rating: hasNumericRating(record) ? Number(record.rating) : null,
          review: String(record.review ?? ""),
          mode: WATCH_MODES.ARCHIVED,
          watchedEpisode: null,
          archiveFromWatching: true,
          watchingRecordId: error.watchingRecordId || record.id,
        };
        this.renderDuplicateWarning(error);
        this.setRecordStatus("发现已有档案记录 · 请选择替换评价或仍然添加", "warning");
        this.showToast("已看完档案中存在同一番剧，请在下方选择替换评价或仍然添加。", {
          tone: "warning",
          title: "需要确认归档方式",
          duration: 8000,
        });
        return;
      }
      if (this.watchingOverviewSection && !this.watchingOverviewSection.hidden) {
        this.renderWatchingOverviewList(this.watchingOverviewRecords);
      }
      this.showToast(`标记《${title}》为已看完失败：${toErrorMessage(error)}`, {
        tone: "error",
        title: "归档失败",
      });
    }
  }

  openWatchingShelfRecord(record) {
    const item = watchingRecordToItem(record);
    const selectedResult = {
      item,
      confidence: 1,
      matchedBy: ["watching-shelf"],
    };
    const matchingDraftEntry =
      this.recognitionCache?.getLatest?.({
        predicate: (entry) => {
          if (this.isArchivedDraft(entry)) {
            return false;
          }
          const entryItem = entry?.selectedResult?.item ?? entry?.item;
          return watchingRecordMatchesItem(record, entryItem?.id, entryItem);
        },
      }) ?? null;
    if (matchingDraftEntry?.pageUrl) {
      this.recognitionDraftPageUrl = matchingDraftEntry.pageUrl;
      this.recognitionDraftCrossPage =
        matchingDraftEntry.pageUrl !== location.href;
    } else {
      this.recognitionDraftPageUrl = null;
      this.recognitionDraftCrossPage = false;
    }
    this.pendingWatchingSeed = {
      ...record,
      itemId: item.id,
      draft: matchingDraftEntry?.draft ?? null,
    };
    this.watchingOverviewSection.hidden = true;
    this.setResult(
      {
        status: "matched",
        best: selectedResult,
        results: [selectedResult],
        titleCandidates: [],
        context: {},
        diagnostics: [],
      },
      {
        ignoreCachedSelection: true,
        cachedDraft: null,
        preserveDraftPageUrl: Boolean(matchingDraftEntry?.pageUrl),
      },
    );
    this.candidateCollapsed = true;
    this.resultListSection.hidden = true;
    this.titleCandidateSection.hidden = true;
    this.manualSearchSection.hidden = true;
    this.batchSection.hidden = true;
    this.recordSection.hidden = false;
    this.syncWatchingBackButton();
  }

  showWatchingOverview(records, { loading = false } = {}) {
    if (this.recordDirty && this.recordItem?.id) {
      this.persistRecognitionDraft({ silent: true });
    }
    this.currentResult = null;
    this.selectedResult = null;
    this.recordItem = null;
    this.recordRemoteRecord = null;
    this.recordRemoteSource = null;
    this.recordDirty = false;
    this.autoRestoredDraft = false;
    this.recognitionDraftPageUrl = null;
    this.recognitionDraftCrossPage = false;
    this.resetReviewLexicon({ close: true });
    this.resetReviewAi({ close: true });
    this.setSelectedCover(null);
    this.resultBadge.textContent = loading ? "正在同步" : "正在追番";
    this.resultBadge.dataset.tone = loading ? "none" : "watching";
    this.resultTitle.textContent = "在追清单";
    this.resultSubtitle.textContent = loading
      ? "正在同步仓库中的追番列表…"
      : "点条目更新进度，或直接识别当前页。";
    this.evidenceStrip.textContent = "";
    this.siteLink.hidden = true;
    this.bangumiLink.hidden = true;
    this.mangaSourceNote.hidden = true;
    this.resultListSection.hidden = true;
    this.titleCandidateSection.hidden = true;
    this.manualSearchSection.hidden = true;
    this.batchSection.hidden = true;
    this.recordSection.hidden = true;
    this.diagnostics.hidden = true;
    this.watchingOverviewSection.hidden = false;
    this.watchingOverviewStatus.hidden = !loading;
    this.watchingOverviewList.hidden = loading;
    this.watchingRefreshButton.disabled = loading;
    this.watchingRefreshIcon.classList.toggle("scout-spin", loading);
    if (!loading) {
      this.renderWatchingOverviewList(records);
    } else {
      this.watchingOverviewHeading.hidden = false;
      this.watchingFilterBar.hidden = true;
      this.watchingOverviewCount.textContent = "…";
      this.watchingOverviewRange.hidden = true;
      this.watchingOverviewPager.hidden = true;
      this.watchingOverviewFooter.hidden = true;
    }
    if (this.rescanButtonTextNode) {
      this.rescanButtonTextNode.textContent = "识别当前页";
    }
    this.syncWatchingBackButton();
  }

  async refreshWatchingOverview({
    force = false,
    showFallbackIfEmpty = false,
    preserveRestoredDraft = false,
  } = {}) {
    if (!this.githubRecords || typeof this.githubRecords.loadWatching !== "function") {
      return [];
    }
    const repoContext = this.getWatchingRepoContext();
    if (!repoContext) {
      return [];
    }
    const requestId = ++this.watchingOverviewRequestId;
    this.watchingOverviewLoading = true;
    this.watchingRefreshButton.disabled = true;
    this.watchingRefreshIcon.classList.toggle("scout-spin", true);
    try {
      const result = await this.githubRecords.loadWatching(repoContext.config, { force });
      const normalized = this.writeWatchingShelfCache(result?.records ?? []);
      if (requestId !== this.watchingOverviewRequestId) {
        return normalized;
      }
      this.syncWatchingBackButton();
      const keepPendingDraft =
        preserveRestoredDraft ||
        (this.autoRestoredDraft && this.hasCurrentPendingDraft());
      const canReplaceCurrentView =
        !this.currentResult ||
        (this.autoRestoredDraft && !this.recordDirty && !keepPendingDraft);
      if (canReplaceCurrentView && !this.busy) {
        if (normalized.length > 0) {
          this.showWatchingOverview(normalized);
        } else if (showFallbackIfEmpty && !this.currentResult) {
          this.watchingOverviewSection.hidden = true;
          if (!this.restoreCachedRecognition({ requirePendingContent: true })) {
            this.resetToIdleView();
          }
        }
      }
      return normalized;
    } catch (error) {
      if (requestId !== this.watchingOverviewRequestId) {
        return this.watchingOverviewRecords;
      }
      if (force) {
        this.showToast(`刷新在追列表失败：${toErrorMessage(error)}`, {
          tone: "error",
        });
      }
      if (!this.currentResult && !this.busy && showFallbackIfEmpty) {
        if (this.watchingOverviewRecords.length > 0) {
          this.showWatchingOverview(this.watchingOverviewRecords);
        } else {
          this.watchingOverviewSection.hidden = true;
          if (!this.restoreCachedRecognition()) {
            this.resetToIdleView();
          }
        }
      }
      return this.watchingOverviewRecords;
    } finally {
      if (requestId === this.watchingOverviewRequestId) {
        this.watchingOverviewLoading = false;
        this.watchingRefreshButton.disabled = false;
        this.watchingRefreshIcon.classList.toggle("scout-spin", false);
      }
    }
  }

  prepareInitialPanelView() {
    const cached = this.readWatchingShelfCache();
    const hasRepo = Boolean(this.watchingShelfRepoKey());
    this.watchingOverviewRecords = cached?.records ?? [];
    const pendingDraft = this.findEligibleCachedDraft({
      requirePendingContent: true,
    });
    if (pendingDraft) {
      const pendingItemId =
        pendingDraft.draft?.selectedResult?.item?.id ??
        pendingDraft.draft?.item?.id ??
        null;
      const alreadyShowingSameDraft =
        this.autoRestoredDraft &&
        Boolean(this.currentResult) &&
        this.watchingOverviewSection?.hidden !== false &&
        Boolean(pendingItemId) &&
        this.recordItem?.id === pendingItemId;
      if (
        alreadyShowingSameDraft ||
        this.restoreCachedRecognition({ candidate: pendingDraft })
      ) {
        this.syncWatchingBackButton();
        if (hasRepo && (!cached || !cached.fresh)) {
          void this.refreshWatchingOverview({
            force: false,
            showFallbackIfEmpty: false,
            preserveRestoredDraft: true,
          });
        }
        return;
      }
    }
    if (cached && cached.records.length > 0) {
      this.showWatchingOverview(cached.records);
      if (!cached.fresh) {
        void this.refreshWatchingOverview({ force: false, showFallbackIfEmpty: true });
      }
      return;
    }
    if (hasRepo && (!cached || !cached.fresh)) {
      this.showWatchingOverview([], { loading: true });
      void this.refreshWatchingOverview({ force: false, showFallbackIfEmpty: true });
      return;
    }
    this.watchingOverviewSection.hidden = true;
    this.resetToIdleView();
  }

  setBusy(busy, message = "正在识别") {
    this.busy = busy;
    this.rescanButton.disabled = busy;
    this.aiButton.disabled = busy;
    this.panel.setAttribute("aria-busy", busy ? "true" : "false");
    this.rescanIcon.classList.toggle("scout-spin", busy);
    if (this.rescanButtonTextNode) {
      this.rescanButtonTextNode.textContent = busy
        ? "正在识别"
        : this.currentResult
          ? "重新识别"
          : "识别当前页";
    }
    if (busy) {
      this.watchingOverviewSection.hidden = true;
      this.autoRestoredDraft = false;
      this.resultBadge.textContent = message;
      this.resultBadge.dataset.tone = "none";
      this.syncWatchingBackButton();
    }
  }

  setResult(result, options = {}) {
    if (!options.preserveDraftPageUrl) {
      this.recognitionDraftPageUrl = null;
      this.recognitionDraftCrossPage = false;
    }
    this.autoRestoredDraft = Boolean(options.autoRestored);
    this.watchingOverviewSection.hidden = true;
    this.currentResult = result;
    const cachedDraft = Object.hasOwn(options, "cachedDraft")
      ? options.cachedDraft
      : options.ignoreCachedSelection
        ? null
        : this.recognitionCache?.get(location.href) ?? null;
    const cachedSelection = cachedDraft?.selectedResult?.item?.id
      ? cachedDraft.selectedResult
      : cachedDraft?.item?.id
        ? {
            item: cachedDraft.item,
            confidence: 0,
            matchedBy: ["local-cache"],
          }
        : null;
    this.selectedResult = cachedSelection
      ? {
          ...cachedSelection,
          bilibiliMetadata:
            result.bilibiliMetadata ??
            cachedSelection.bilibiliMetadata ??
            null,
          manualSelection: true,
          selectionSource: "local-cache",
        }
      : result.best
      ? {
          ...result.best,
          bilibiliMetadata: result.bilibiliMetadata ?? null,
          selectionSource: "automatic",
        }
      : null;
    this.recordDirty = false;
    this.candidateCollapsed = false;
    this.batchCards = [];
    this.batchSelectedIds.clear();
    this.batchVisibleLimit = 50;
    this.batchLoading = false;
    this.batchImporting = false;
    this.batchMessage = "";
    this.batchMessageTone = "";
    this.batchDiagnostics = [];
    this.batchTotal = 0;
    this.batchProgress = null;
    clearTimeout(this.batchProgressRenderTimer);
    this.batchProgressRenderTimer = null;
    this.batchScanRequestId += 1;
    this.renderRecognitionResult(result);
    if (cachedSelection) {
      this.showToast(
        this.recognitionDraftCrossPage
          ? "已载入最近未提交草稿"
          : "已恢复本机尚未同步的识别草稿",
      );
    }
    if (this.rescanButtonTextNode) {
      this.rescanButtonTextNode.textContent = "重新识别";
    }
    this.syncWatchingBackButton();
  }

  renderRecognitionResult(result) {
    this.resultListSection.hidden = false;
    this.renderSelectedResult();
    this.renderTitleCandidates(result.titleCandidates);
    this.renderEvidence(result);
    this.renderDiagnostics(result.diagnostics);
    this.scheduleBatchCards();
  }

  renderSelectedResult() {
    const result = this.currentResult ?? {
      aiResult: null,
      results: [],
      status: "unmatched",
      titleCandidates: [],
    };
    const selected = this.selectedResult;
    const item = selected?.item ?? null;
    const aiTitle = result.aiResult?.title;
    const fallbackTitle = result.titleCandidates?.[0]?.title;
    const title =
      itemDisplayTitle(item) ||
      aiTitle ||
      fallbackTitle ||
      "未识别到番剧";
    const confidence =
      selected?.confidence ?? result.aiResult?.confidence ?? 0;
    const statusLabels = {
      matched: "精确匹配",
      ambiguous: "可能匹配",
      unmatched: "未找到可靠匹配",
    };

    this.resultTitle.textContent = title;
    const isFromWatchingShelf = Boolean(
      selected?.matchedBy?.includes("watching-shelf"),
    );
    this.resultBadge.textContent = isFromWatchingShelf
      ? "正在追番"
      : selected?.manualSelection
        ? "已选定候选"
        : statusLabels[result.status] ?? "识别完成";
    this.resultBadge.dataset.tone = isFromWatchingShelf
      ? "watching"
      : confidenceTone(confidence);

    if (item) {
      const displayTitle = itemDisplayTitle(item);
      const alternateNames = (Array.isArray(item.names) ? item.names : [])
        .filter((name) => name !== displayTitle)
        .slice(0, 3);
      const metadata = [
        seasonLabelFromItem(item),
        item.year,
        TYPE_LABELS[item.type] ?? item.type,
        alternateNames.join(" / "),
      ].filter(Boolean);
      this.resultSubtitle.textContent =
        metadata.join(" · ") || "已命中本地番剧索引";
    } else if (result.aiResult?.reason) {
      this.resultSubtitle.textContent = result.aiResult.reason;
    } else if (fallbackTitle) {
      this.resultSubtitle.textContent = `页面标题候选：${fallbackTitle}`;
    } else {
      this.resultSubtitle.textContent = "当前页面没有足够的番剧信息。";
    }

    const bilibiliId = item?.sites?.bilibili;
    this.siteLink.hidden = !bilibiliId;
    if (bilibiliId) {
      this.siteLink.href = `https://www.bilibili.com/bangumi/media/md${bilibiliId}`;
      this.siteLink.title = "在哔哩哔哩查看当前番剧";
    } else {
      this.siteLink.removeAttribute("href");
      this.siteLink.removeAttribute("title");
    }

    const bangumiId = String(item?.sites?.bangumi ?? "").trim();
    this.bangumiLink.hidden = !bangumiId;
    if (bangumiId) {
      this.bangumiLink.href = `https://bgm.tv/subject/${encodeURIComponent(bangumiId)}`;
      this.bangumiLink.title = "在 Bangumi 查看当前番剧条目";
    } else {
      this.bangumiLink.removeAttribute("href");
      this.bangumiLink.removeAttribute("title");
    }

    this.renderSelectedCover(item);
    this.renderMangaSource(item);
    this.renderResultRows(this.resultList, result.results, {
      emptyText: "本地索引没有返回候选，可尝试手动搜索或 AI 识别。",
      selectedId: item?.id ?? null,
      onSelect: (row) => this.selectResultRow(row, "候选结果"),
    });
    this.renderPersonalRecord(item);
  }

  setSelectedCover(url) {
    const safeUrl = normalizeCoverUrl(url);
    this.currentCoverUrl = safeUrl;
    this.coverFrame.disabled = !safeUrl;
    this.coverFrame.classList.toggle("has-cover", Boolean(safeUrl));
    this.coverFrame.hidden = !safeUrl;
    this.resultHead.classList.toggle("has-cover", Boolean(safeUrl));
    if (safeUrl) {
      this.coverImage.src = safeUrl;
      this.coverImage.alt = this.recordItem
        ? `${itemDisplayTitle(this.recordItem)} 封面`
        : "番剧封面";
    } else {
      this.coverImage.removeAttribute("src");
    }
  }

  renderSelectedCover(item) {
    const requestId = ++this.coverRequestId;
    const isCurrentPageItem =
      Boolean(item?.id) && this.currentResult?.best?.item?.id === item.id;
    const pageCoverUrl = isCurrentPageItem
      ? this.currentResult?.bilibiliMetadata?.coverUrl
      : null;
    const directUrl = normalizeCoverUrl(item?.coverUrl || pageCoverUrl);
    if (item && directUrl && !item.coverUrl) {
      item.coverUrl = directUrl;
    }
    this.setSelectedCover(directUrl);
    if (!item || item?.coverUrl || pageCoverUrl || !this.coverResolver) {
      return;
    }

    Promise.resolve(this.coverResolver(item))
      .then((url) => {
        if (requestId === this.coverRequestId && url) {
          item.coverUrl = normalizeCoverUrl(url);
          this.setSelectedCover(item.coverUrl);
        }
      })
      .catch(() => {
        // Cover lookup is optional and must not block recognition.
      });
  }

  setMangaSourceInfo(info, item = null) {
    const summary = info ? formatMangaSourceSummary(info) : null;
    clearTimeout(this.mangaCopyTimer);
    this.mangaSourceTrigger.classList.remove("is-copied");
    this.mangaSourceCopyBadge.replaceChildren(icon(Copy), "复制提示词");
    if (!summary) {
      this.currentMangaInfo = null;
      this.currentMangaItem = null;
      this.mangaSourceNote.hidden = true;
      this.mangaSourceSummary.textContent = "";
      this.mangaSourceLinks.replaceChildren();
      this.mangaSourceRange.textContent = "";
      this.mangaSourceRange.hidden = true;
      return;
    }
    this.currentMangaInfo = info;
    this.currentMangaItem = item;

    const animeTitle = item ? itemDisplayTitle(item) : "";
    const showMangaTitle =
      Boolean(info.title) &&
      normalizeMangaTitle(info.title) !== normalizeMangaTitle(animeTitle);
    const headlineParts = [];
    if (showMangaTitle) {
      headlineParts.push(`《${info.title}》`);
    }
    if (summary.summaryText) {
      headlineParts.push(summary.summaryText);
    }
    this.mangaSourceSummary.textContent = headlineParts.join(" · ");
    this.mangaSourceTrigger.title = summary.sourceLabel
      ? `点击复制 AI 追漫提示词（来源：${summary.sourceLabel}）`
      : "点击复制 AI 追漫提示词";

    this.mangaSourceLinks.replaceChildren();
    for (const [key, label] of [
      ["bangumi", "Bangumi"],
      ["anilist", "AniList"],
      ["mangaupdates", "MU"],
    ]) {
      const href = safeHttpUrl(info.links?.[key]);
      if (!href) {
        continue;
      }
      this.mangaSourceLinks.append(
        element(
          "a",
          {
            className: "scout-manga-link",
            attrs: {
              href,
              target: "_blank",
              rel: "noreferrer noopener",
            },
            text: label,
          },
        ),
      );
    }
    this.mangaSourceLinks.hidden = this.mangaSourceLinks.childElementCount === 0;

    if (summary.adaptationText) {
      this.mangaSourceRange.textContent = `动画对应：${summary.adaptationText}`;
      this.mangaSourceRange.hidden = false;
    } else {
      this.mangaSourceRange.textContent = "";
      this.mangaSourceRange.hidden = true;
    }

    this.mangaSourceNote.hidden = false;
  }

  renderMangaSource(item) {
    const requestId = ++this.mangaRequestId;
    if (!item || !this.mangaSourceResolver) {
      this.setMangaSourceInfo(null);
      return;
    }
    const peeked = this.mangaSourceResolver.peek?.(item);
    if (peeked?.hit) {
      this.setMangaSourceInfo(peeked.info, item);
      return;
    }
    this.setMangaSourceInfo(null);
    Promise.resolve(this.mangaSourceResolver(item))
      .then((info) => {
        if (requestId === this.mangaRequestId) {
          this.setMangaSourceInfo(info, item);
        }
      })
      .catch(() => {
        // Source manga lookup is optional and stays hidden on failure.
      });
  }

  renderResultRows(container, rows, options = {}) {
    container.replaceChildren();
    if (!rows?.length) {
      container.append(
        element("div", {
          className: "scout-empty",
          text: options.emptyText ?? "没有结果",
        }),
      );
      return;
    }

    for (const row of rows.slice(0, 10)) {
      const item = row.item ?? row;
      const confidence = row.confidence ?? 0;
      const methods = Array.isArray(row.matchedBy)
        ? row.matchedBy.join(" / ")
        : row.matchedBy;
      const selected = options.selectedId === item.id;
      const selectable = typeof options.onSelect === "function";
      const displayTitle = itemDisplayTitle(item);
      const originalTitle =
        item.title && item.title !== displayTitle ? item.title : null;
      const content = [
        element("div", { className: "scout-list-copy" }, [
          element("div", {}, [
            element("div", {
              className: "scout-list-title",
              text: displayTitle,
            }),
            element("div", {
              className: "scout-list-meta",
              text: [
                item.year,
                TYPE_LABELS[item.type] ?? item.type,
                originalTitle,
                methods,
              ]
                .filter(Boolean)
                .join(" · "),
            }),
          ]),
        ]),
        element("span", { className: "scout-row-tail" }, [
          element("span", {
            className: "scout-score",
            text: options.showConfidence === false
              ? String(confidence)
              : formatConfidence(confidence),
          }),
          selectable
            ? element("span", {
                className: "scout-row-check",
                attrs: { "aria-hidden": "true" },
              }, [icon(Check)])
            : null,
        ]),
      ];
      const rowNode = element(selectable ? "button" : "div", {
        className: `scout-list-row${selected ? " is-selected" : ""}`,
        dataset: { itemId: item.id },
        attrs: selectable
          ? {
              type: "button",
              "aria-pressed": selected ? "true" : "false",
            }
          : {},
        on: selectable
          ? { click: () => options.onSelect(row) }
          : {},
      }, content);
      container.append(rowNode);
    }
  }

  renderTitleCandidates(candidates) {
    const rows = (candidates ?? []).slice(0, 8);
    this.titleCandidateSection.hidden = rows.length === 0;
    this.titleCandidateList.replaceChildren();
    for (const candidate of rows) {
      this.titleCandidateList.append(
        element(
          "button",
          {
            className: "scout-suggestion",
            dataset: { source: candidate.source },
            attrs: {
              type: "button",
              title: `${candidate.title} · ${sourceLabel(candidate.source)}`,
            },
            on: { click: () => this.useTitleCandidate(candidate) },
          },
          [
            element("span", {
              className: "scout-suggestion-title",
              text: candidate.title,
            }),
            element("span", {
              className: "scout-suggestion-source",
              text: sourceLabel(candidate.source),
            }),
          ],
        ),
      );
    }
  }

  renderEvidence(result) {
    const context = result.context ?? {};
    const evidence = [];
    if (context.summary) {
      evidence.push({ icon: List, label: "简介已读取" });
    }
    if (context.comments?.length) {
      evidence.push({
        icon: MessageSquareText,
        label: `评论 ${context.comments.length} 条`,
      });
    }
    if (context.titleMentions?.length) {
      evidence.push({
        icon: Sparkles,
        label: `标题线索 ${context.titleMentions.length} 条`,
      });
    }
    if (result.aiResult) {
      evidence.push({ icon: Bot, label: "AI 已参与" });
    }
    this.evidenceStrip.replaceChildren();
    this.evidenceStrip.hidden = evidence.length === 0;
    for (const entry of evidence) {
      this.evidenceStrip.append(
        element("span", { className: "scout-evidence-item" }, [
          icon(entry.icon),
          entry.label,
        ]),
      );
    }
  }

  selectResultRow(row, selectionSource = "候选结果") {
    if (!row?.item?.id) {
      return;
    }
    this.recognitionDraftPageUrl = null;
    this.recognitionDraftCrossPage = false;
    const usesCurrentBilibiliItem =
      row.item.id === this.currentResult?.best?.item?.id;
    this.selectedResult = {
      ...row,
      bilibiliMetadata: usesCurrentBilibiliItem
        ? this.currentResult?.bilibiliMetadata ?? null
        : null,
      manualSelection: true,
      selectionSource,
    };
    this.recordDirty = false;
    this.renderSelectedResult();
    this.renderBatchCards();
    this.renderManualSearchRows(this.manualSearchRows);
    this.collapseCandidatesForRecord();
    this.showToast(`已选择：${itemDisplayTitle(row.item)}`);
  }

  collapseCandidatesForRecord() {
    this.candidateCollapsed = true;
    this.manualSearchSection.hidden = true;
    this.batchSection.hidden = true;
    this.resultListSection.hidden = true;
    this.titleCandidateSection.hidden = true;
    this.recordSection.hidden = false;
    requestAnimationFrame(() => {
      this.recordSection.scrollIntoView({
        block: "nearest",
        behavior: "smooth",
      });
      this.recordSection.focus({ preventScroll: true });
    });
  }

  showCandidateSelection() {
    this.candidateCollapsed = false;
    this.resultListSection.hidden = false;
    this.titleCandidateSection.hidden =
      this.titleCandidateList.childElementCount === 0;
    this.batchSection.hidden = this.batchList.childElementCount === 0;
    const hasManualQuery = Boolean(this.searchInput.value.trim());
    this.manualSearchSection.hidden = !hasManualQuery;
    const target = hasManualQuery
      ? this.manualSearchSection
      : this.resultListSection;
    target.scrollIntoView({ block: "nearest", behavior: "smooth" });
    if (hasManualQuery) {
      this.searchInput.focus({ preventScroll: true });
    }
  }

  useTitleCandidate(candidate) {
    const rows = this.recognizer.search(candidate.title, { limit: 10 });
    this.searchInput.value = candidate.title;
    this.manualSearchSection.hidden = false;
    this.renderManualSearchRows(rows);
    if (!rows.length) {
      this.showToast(`索引中没有找到“${candidate.title}”`);
      return;
    }
    this.selectResultRow(rows[0], "识别线索");
  }

  renderManualSearchRows(rows = this.manualSearchRows) {
    this.manualSearchRows = rows;
    this.renderResultRows(this.manualSearchResults, rows, {
      emptyText: "没有搜索到番剧。",
      selectedId: this.selectedResult?.item?.id ?? null,
      onSelect: (row) => this.selectResultRow(row, "索引搜索"),
    });
  }

  scheduleRecognitionDraftSave(delay = 300) {
    clearTimeout(this.draftSaveTimer);
    if (!this.recordItem?.id) {
      return;
    }
    this.draftSaveTimer = setTimeout(() => {
      this.draftSaveTimer = null;
      this.persistRecognitionDraft();
    }, delay);
  }

  activeRecognitionDraftPageUrl() {
    return this.recognitionDraftPageUrl || location.href;
  }

  effectiveRemoteSource() {
    if (this.recordRemoteRecord?.source) {
      return normalizeWatchMode(
        this.recordRemoteRecord.source,
        WATCH_MODES.ARCHIVED,
      );
    }
    if (this.recordRemoteRecord?.id) {
      return this.recordRemoteRecord.path === WATCHING_JSONL_PATH
        ? WATCH_MODES.WATCHING
        : WATCH_MODES.ARCHIVED;
    }
    return this.recordRemoteSource;
  }

  isLockedArchived() {
    return this.effectiveRemoteSource() === WATCH_MODES.ARCHIVED;
  }

  isKnownWatching() {
    return this.effectiveRemoteSource() === WATCH_MODES.WATCHING;
  }

  currentWatchingRecordId() {
    if (this.recordRemoteRecord?.id && this.isKnownWatching()) {
      return String(this.recordRemoteRecord.id);
    }
    return null;
  }

  currentArchivedRecordId() {
    if (this.recordRemoteRecord?.id && this.isLockedArchived()) {
      return String(this.recordRemoteRecord.id);
    }
    return null;
  }

  inferRecordWatchMode(item) {
    const inferred = inferWatchMode(item);
    this.recordInferredMode = inferred.mode;
    this.recordInferredReason = inferred.reason;
    return inferred;
  }

  selectWatchMode(nextMode) {
    const normalized = normalizeWatchMode(nextMode, null);
    if (!this.recordItem || this.busy || this.recordSaving || !normalized) {
      return;
    }
    if (normalized === WATCH_MODES.WATCHING && this.isLockedArchived()) {
      this.syncRecordWatchState();
      this.syncRecordGithubState();
      this.showToast("这部番剧已在已评分档案库中，无法切换为正在追。", {
        tone: "warning",
      });
      return;
    }
    if (this.recordMode === normalized && this.recordModeSource === "manual") {
      return;
    }
    this.recordMode = normalized;
    this.recordModeSource = "manual";
    this.enterRecordFocusMode();
    this.recordDirty = true;
    this.clearDuplicateWarning();
    this.clearDeleteArchivedConfirm();
    this.setRecordStatus("正在缓存本机草稿", "progress");
    if (normalized === WATCH_MODES.WATCHING) {
      this.ensureRecordTotalEpisodes(this.recordItem);
    } else {
      this.episodePickerOpen = false;
    }
    this.syncRecordWatchState();
    this.syncRecordGithubState();
    this.scheduleRecognitionDraftSave();
  }

  seedRecordTotalEpisodes(item) {
    this.episodeLoadRequestId += 1;
    this.pendingCatchUpToLatest = false;
    const direct = extractItemTotalEpisodes(item);
    const hasBangumi = Boolean(String(item?.sites?.bangumi ?? "").trim());
    const peeked = this.episodeCountResolver?.peek?.(item) ?? null;
    if (peeked) {
      this.recordTotalEpisodes = peeked.totalEpisodes ?? direct;
      this.recordTotalEpisodesSource =
        peeked.source ?? (this.recordTotalEpisodes !== null ? "index" : hasBangumi ? "idle" : "none");
      this.recordAiredEpisodes = sanitizeWatchedEpisode(peeked.airedEpisodes, null);
      this.recordEpisodesCompleted = Boolean(peeked.isCompleted);
      this.recordAiredEpisodesSource =
        peeked.airedSource ?? (hasBangumi ? "idle" : "none");
      return;
    }
    this.recordTotalEpisodes = direct;
    this.recordTotalEpisodesSource =
      direct !== null ? "index" : hasBangumi ? "idle" : "none";
    this.recordAiredEpisodes = null;
    this.recordEpisodesCompleted = false;
    this.recordAiredEpisodesSource = hasBangumi ? "idle" : "none";
  }

  isRecordItemEnded(item = this.recordItem) {
    if (this.recordEpisodesCompleted || this.recordAiredEpisodesSource === "index-ended") {
      return true;
    }
    const raw = String(item?.end ?? item?.season?.end ?? "").trim();
    if (!raw) {
      return false;
    }
    const endMs = Date.parse(raw);
    return Number.isFinite(endMs) && endMs < Date.now();
  }

  getLatestEpisodeState() {
    return resolveLatestWatchableEpisode({
      airedEpisodes: this.recordAiredEpisodes,
      totalEpisodes: this.recordTotalEpisodes,
      isCompleted: this.recordEpisodesCompleted,
      isEnded: this.isRecordItemEnded(),
    });
  }

  applyCatchUpToLatest({ notifyUnavailable = false } = {}) {
    if (
      !this.recordItem ||
      this.busy ||
      this.recordSaving ||
      this.recordMode !== WATCH_MODES.WATCHING
    ) {
      return;
    }
    const latest = this.getLatestEpisodeState();
    if (latest.episode !== null) {
      if (this.recordWatchedEpisode === latest.episode) {
        this.syncRecordWatchState({ preserveInput: true });
        this.syncRecordGithubState();
        return;
      }
      this.selectWatchedEpisode(latest.episode);
      return;
    }
    if (notifyUnavailable) {
      if (latest.status === "unreleased") {
        this.showToast("Bangumi 显示该番剧暂未开播。", { tone: "info" });
      } else {
        this.showToast("暂未获取到最新已播集数，请点击「选集」手动选择。", {
          tone: "warning",
        });
      }
    }
    this.syncRecordWatchState({ preserveInput: true });
    this.syncRecordGithubState();
  }

  catchUpToLatestEpisode() {
    if (
      !this.recordItem ||
      this.busy ||
      this.recordSaving ||
      this.recordMode !== WATCH_MODES.WATCHING
    ) {
      return;
    }
    const latest = this.getLatestEpisodeState();
    if (latest.episode !== null) {
      this.applyCatchUpToLatest();
      return;
    }
    if (latest.status === "unreleased") {
      this.showToast("Bangumi 显示该番剧暂未开播。", { tone: "info" });
      return;
    }
    const hasBangumi = Boolean(String(this.recordItem?.sites?.bangumi ?? "").trim());
    if (
      hasBangumi &&
      (this.recordAiredEpisodesSource === "idle" ||
        this.recordAiredEpisodesSource === "error")
    ) {
      this.pendingCatchUpToLatest = true;
      this.ensureRecordTotalEpisodes(this.recordItem, { force: true });
      return;
    }
    this.applyCatchUpToLatest({ notifyUnavailable: true });
  }

  ensureRecordTotalEpisodes(item, { force = false } = {}) {
    if (!item?.id || !this.episodeCountResolver) {
      return;
    }
    const hasBangumi = Boolean(String(item?.sites?.bangumi ?? "").trim());
    const needsTotal = this.recordTotalEpisodesSource === "idle";
    const needsAired = hasBangumi && this.recordAiredEpisodesSource === "idle";
    if (!force && !needsTotal && !needsAired) {
      return;
    }
    const requestId = ++this.episodeLoadRequestId;
    const itemId = item.id;
    if (needsTotal || (force && this.recordTotalEpisodes === null)) {
      this.recordTotalEpisodesSource = "loading";
    }
    if (hasBangumi && (needsAired || force)) {
      this.recordAiredEpisodesSource = "loading";
    }
    this.renderEpisodePicker();
    Promise.resolve(this.episodeCountResolver(item, { force }))
      .then((result) => {
        if (requestId !== this.episodeLoadRequestId || this.recordItem?.id !== itemId) {
          return;
        }
        const resolvedTotal = result?.totalEpisodes ?? this.recordTotalEpisodes ?? null;
        this.recordTotalEpisodes = resolvedTotal;
        this.recordTotalEpisodesSource =
          result?.source ?? (resolvedTotal !== null ? "index" : "empty");
        this.recordAiredEpisodes = sanitizeWatchedEpisode(result?.airedEpisodes, null);
        this.recordEpisodesCompleted = Boolean(result?.isCompleted);
        this.recordAiredEpisodesSource =
          result?.airedSource ?? (this.recordAiredEpisodes !== null ? "bangumi" : "empty");
        this.episodePickerPage = episodePageForValue(this.recordWatchedEpisode);
        const shouldCatchUp = this.pendingCatchUpToLatest;
        this.pendingCatchUpToLatest = false;
        if (shouldCatchUp) {
          this.applyCatchUpToLatest({ notifyUnavailable: true });
          return;
        }
        this.syncRecordWatchState({ preserveInput: true });
        this.syncRecordGithubState();
      })
      .catch(() => {
        if (requestId !== this.episodeLoadRequestId || this.recordItem?.id !== itemId) {
          return;
        }
        if (this.recordTotalEpisodes === null) {
          this.recordTotalEpisodesSource = "error";
        }
        if (hasBangumi) {
          this.recordAiredEpisodesSource = "error";
        }
        const shouldCatchUp = this.pendingCatchUpToLatest;
        this.pendingCatchUpToLatest = false;
        if (shouldCatchUp) {
          this.showToast("暂未获取到最新已播集数，请点击「选集」手动选择。", {
            tone: "warning",
          });
        }
        this.syncRecordWatchState({ preserveInput: true });
        this.syncRecordGithubState();
      });
  }

  toggleEpisodePicker() {
    if (!this.recordItem || this.busy || this.recordSaving) {
      return;
    }
    this.episodePickerOpen = !this.episodePickerOpen;
    if (this.episodePickerOpen) {
      this.episodePickerPage = episodePageForValue(this.recordWatchedEpisode);
      this.ensureRecordTotalEpisodes(this.recordItem, {
        force:
          this.recordTotalEpisodesSource === "error" ||
          this.recordAiredEpisodesSource === "error",
      });
    }
    this.renderEpisodePicker();
  }

  setEpisodePickerPage(nextPage) {
    const model = buildEpisodePageModel({
      totalEpisodes: this.recordTotalEpisodes,
      selectedEpisode: this.recordWatchedEpisode,
      page: nextPage,
    });
    this.episodePickerPage = model.currentPage;
    this.renderEpisodePicker();
  }

  selectWatchedEpisode(nextValue) {
    if (!this.recordItem || this.busy || this.recordSaving) {
      return;
    }
    const sanitized = sanitizeWatchedEpisode(nextValue, null);
    this.recordWatchedEpisode = sanitized;
    this.episodeInput.value = sanitized === null ? "" : String(sanitized);
    this.episodePickerPage = episodePageForValue(sanitized);
    this.enterRecordFocusMode();
    this.recordDirty = true;
    this.clearDuplicateWarning();
    this.setRecordStatus("正在缓存本机草稿", "progress");
    this.syncRecordWatchState();
    this.syncRecordGithubState();
    this.scheduleRecognitionDraftSave();
  }

  episodeSourceDescription(model) {
    const isLoading =
      this.recordTotalEpisodesSource === "loading" ||
      this.recordAiredEpisodesSource === "loading";
    if (isLoading) {
      return "正在从 Bangumi 获取集数与最新播映进度，当前也可直接翻页点选。";
    }
    const pageSuffix = model.showPagination ? `，共 ${model.totalPages} 页` : "";
    const latest = this.getLatestEpisodeState();
    const prefix =
      this.recordTotalEpisodesSource === "index" &&
      this.recordAiredEpisodesSource === "index-ended"
        ? "索引"
        : this.recordAiredEpisodesSource === "bangumi" ||
            this.recordTotalEpisodesSource === "bangumi"
          ? "Bangumi "
          : this.recordTotalEpisodesSource === "index"
            ? "索引"
            : "";
    if (latest.episode !== null && model.knownTotal) {
      return latest.status === "completed" && latest.episode >= model.knownTotal
        ? `${prefix}已完结，共 ${model.knownTotal} 集${pageSuffix}`
        : `${prefix}已播 ${latest.episode} / 共 ${model.knownTotal} 集${pageSuffix}`;
    }
    if (latest.episode !== null) {
      return `${prefix}已播至第 ${latest.episode} 集，总集数未知，可翻页点选或直接输入。`;
    }
    if (latest.status === "unreleased") {
      return model.knownTotal
        ? `${prefix}共 ${model.knownTotal} 集，暂未播出正片，可先记为待看。`
        : "Bangumi 显示暂未播出正片，可先记为待看。";
    }
    if (this.recordTotalEpisodesSource === "error" || this.recordAiredEpisodesSource === "error") {
      return model.knownTotal
        ? `共 ${model.knownTotal} 集，暂未获取到最新已播集数，可点选或点「追至最新」重试。`
        : "暂未获取到 Bangumi 播映进度，可翻页点选或直接输入。";
    }
    if (this.recordTotalEpisodesSource === "index" && model.knownTotal) {
      return `索引共 ${model.knownTotal} 集${pageSuffix}`;
    }
    if (this.recordTotalEpisodesSource === "bangumi" && model.knownTotal) {
      return `Bangumi 共 ${model.knownTotal} 集${pageSuffix}`;
    }
    return "索引未包含总集数，可翻页点选或直接输入集数。";
  }

  syncEpisodeLatestButton(disabled) {
    if (!this.episodeLatestButton || !this.episodeLatestLabel) {
      return;
    }
    const selected = this.recordWatchedEpisode;
    const isLoading = this.recordAiredEpisodesSource === "loading";
    const latest = this.getLatestEpisodeState();
    const hasBangumi = Boolean(String(this.recordItem?.sites?.bangumi ?? "").trim());
    const canRetry =
      hasBangumi &&
      (this.recordAiredEpisodesSource === "error" ||
        this.recordAiredEpisodesSource === "idle");

    let label = "追至最新";
    let ariaLabel = "追至最新已播集数";
    let title = "一键设为最新已播集数";
    let buttonDisabled = disabled;
    let isCaughtUp = false;

    if (isLoading) {
      label = this.pendingCatchUpToLatest ? "查询中…" : "追至最新";
      title = "正在从 Bangumi 获取最新已播集数…";
      ariaLabel = title;
      buttonDisabled = true;
    } else if (latest.episode !== null) {
      const targetText =
        latest.status === "completed"
          ? `第 ${latest.episode} 集（已完结）`
          : `第 ${latest.episode} 集（最新已播）`;
      if (selected !== null && selected >= latest.episode) {
        label = "已最新";
        isCaughtUp = true;
        buttonDisabled = true;
        ariaLabel = `已追至最新，${targetText}`;
        title = `当前已追至${targetText}`;
      } else {
        label = "追至最新";
        ariaLabel = `追至${targetText}`;
        title = `一键设为${targetText}`;
      }
    } else if (latest.status === "unreleased") {
      label = "暂未开播";
      buttonDisabled = true;
      ariaLabel = "Bangumi 显示暂未播出正片集数";
      title = ariaLabel;
    } else if (canRetry) {
      label = "追至最新";
      ariaLabel = "重新获取并追至最新已播集数";
      title =
        this.recordAiredEpisodesSource === "error"
          ? "上次获取播映进度失败，点击重试并追至最新"
          : "点击获取 Bangumi 最新已播集数";
    } else {
      label = "追至最新";
      buttonDisabled = true;
      ariaLabel = "暂未获取到最新已播集数，请手动选集";
      title = ariaLabel;
    }

    const nextIconState = isCaughtUp ? "caught-up" : "latest";
    if (this.episodeLatestIcon && this.episodeLatestIconState !== nextIconState) {
      this.episodeLatestIcon.replaceChildren(icon(isCaughtUp ? Check : FastForward));
      this.episodeLatestIconState = nextIconState;
    }
    this.episodeLatestLabel.textContent = label;
    this.episodeLatestButton.classList.toggle("is-caught-up", isCaughtUp);
    this.episodeLatestButton.disabled = buttonDisabled;
    this.episodeLatestButton.setAttribute("aria-label", ariaLabel);
    this.episodeLatestButton.title = title;
  }

  renderEpisodePicker() {
    if (!this.episodePicker || !this.episodePickerToggleButton) {
      return;
    }
    const isWatching = this.recordMode === WATCH_MODES.WATCHING;
    const isOpen = isWatching && this.episodePickerOpen;
    const disabled = !this.recordItem?.id || !this.personalRecordStore || this.recordSaving;
    const selected = this.recordWatchedEpisode;
    const isPlanToWatch = isWatching
      ? selected === 0
      : sanitizeWatchedEpisode(
          this.recordRemoteRecord?.record?.watchedEpisode ?? selected,
          null,
        ) === 0;
    this.episodeRow.classList.toggle("is-picker-open", isOpen);
    this.episodeRow.classList.toggle("is-plan-to-watch", isPlanToWatch);
    this.episodeValue.classList.toggle("is-plan-to-watch", isPlanToWatch);
    this.syncEpisodeLatestButton(disabled);
    this.episodePicker.hidden = !isOpen;
    this.episodePickerToggleButton.setAttribute(
      "aria-expanded",
      isOpen ? "true" : "false",
    );
    this.episodePickerToggleLabel.textContent = isOpen ? "收起" : "选集";
    this.episodePickerToggleButton.disabled = disabled;
    if (!isOpen) {
      return;
    }

    const model = buildEpisodePageModel({
      totalEpisodes: this.recordTotalEpisodes,
      selectedEpisode: selected,
      page: this.episodePickerPage,
    });
    this.episodePickerPage = model.currentPage;

    this.episodeClearButton.classList.toggle("is-selected", selected === null);
    this.episodeClearButton.disabled = disabled;
    this.episodeZeroButton.classList.toggle("is-selected", isPlanToWatch);
    this.episodeZeroButton.disabled = disabled;

    const latest = this.getLatestEpisodeState();
    const fragment = document.createDocumentFragment();
    for (const ep of model.episodes) {
      const isSelected = selected === ep;
      const isWatched = selected !== null && selected > 0 && ep < selected;
      const tile = document.createElement("button");
      tile.type = "button";
      tile.className = "scout-episode-tile";
      const isUnaired =
        (latest.episode !== null &&
          latest.status === "aired" &&
          ep > latest.episode) ||
        latest.status === "unreleased";
      if (isSelected) {
        tile.classList.add("is-selected");
      } else if (isWatched) {
        tile.classList.add("is-watched");
      }
      if (isUnaired) {
        tile.classList.add("is-unaired");
        tile.title = "暂未播出";
      } else if (latest.episode !== null && ep === latest.episode && latest.status === "aired") {
        tile.title = "最新已播";
      }
      tile.textContent = String(ep);
      tile.dataset.episode = String(ep);
      tile.disabled = disabled;
      tile.setAttribute("aria-pressed", isSelected ? "true" : "false");
      tile.setAttribute(
        "aria-label",
        isUnaired ? `第 ${ep} 集（暂未播出）` : `第 ${ep} 集`,
      );
      tile.addEventListener("click", () => this.selectWatchedEpisode(ep));
      fragment.append(tile);
    }
    this.episodeGrid.replaceChildren(fragment);

    this.episodePager.hidden = !model.showPagination;
    if (model.showPagination) {
      const optionsFragment = document.createDocumentFragment();
      for (const range of model.ranges) {
        const opt = document.createElement("option");
        opt.value = String(range.page);
        opt.textContent = `第 ${range.label} 集`;
        opt.selected = range.page === model.currentPage;
        optionsFragment.append(opt);
      }
      this.episodePageSelect.replaceChildren(optionsFragment);
      this.episodePageSelect.value = String(model.currentPage);
      this.episodePageSelect.disabled = disabled;
      this.episodePrevPageButton.disabled = disabled || !model.hasPrev;
      this.episodeNextPageButton.disabled = disabled || !model.hasNext;
    }

    this.episodeSourceHint.textContent = this.episodeSourceDescription(model);
  }

  stepWatchedEpisode(delta) {
    if (!this.recordItem || this.busy || this.recordSaving) {
      return;
    }
    let current = this.recordWatchedEpisode;
    const raw = this.episodeInput?.value?.trim() ?? "";
    if (raw) {
      try {
        current = parseWatchedEpisodeInput(raw);
      } catch {
        // Keep the last valid episode count when stepping from invalid text.
      }
    }
    const next =
      current === null
        ? delta > 0
          ? 1
          : 0
        : clampNumber(current + delta, 0, MAX_WATCHED_EPISODE);
    this.recordWatchedEpisode = next;
    this.episodeInput.value = String(next);
    this.episodePickerPage = episodePageForValue(next);
    this.enterRecordFocusMode();
    this.recordDirty = true;
    this.clearDuplicateWarning();
    this.setRecordStatus("正在缓存本机草稿", "progress");
    this.syncRecordWatchState();
    this.syncRecordGithubState();
    this.scheduleRecognitionDraftSave();
  }

  handleEpisodeInput() {
    if (!this.recordItem || this.recordSaving) {
      return;
    }
    const raw = this.episodeInput.value.trim();
    if (!raw) {
      this.recordWatchedEpisode = null;
    } else {
      try {
        this.recordWatchedEpisode = parseWatchedEpisodeInput(raw);
        this.episodePickerPage = episodePageForValue(this.recordWatchedEpisode);
      } catch {
        // Keep previous sanitized episode for draft persistence; validate on save.
      }
    }
    this.enterRecordFocusMode();
    this.recordDirty = true;
    this.clearDuplicateWarning();
    this.setRecordStatus("正在缓存本机草稿", "progress");
    this.syncRecordWatchState({ preserveInput: true });
    this.syncRecordGithubState();
    this.scheduleRecognitionDraftSave();
  }

  syncRecordWatchState(options = {}) {
    if (!this.modeArchivedButton || !this.modeWatchingButton) {
      return;
    }
    const lockedArchived = this.isLockedArchived();
    const knownWatching = this.isKnownWatching();
    if (lockedArchived) {
      this.recordMode = WATCH_MODES.ARCHIVED;
    }
    const isWatching = this.recordMode === WATCH_MODES.WATCHING;
    this.modeArchivedButton.classList.toggle("is-selected", !isWatching);
    this.modeArchivedButton.setAttribute(
      "aria-checked",
      !isWatching ? "true" : "false",
    );
    this.modeWatchingButton.classList.toggle("is-selected", isWatching);
    this.modeWatchingButton.setAttribute(
      "aria-checked",
      isWatching ? "true" : "false",
    );

    if (lockedArchived) {
      const existing = this.recordRemoteRecord?.record;
      this.recordModeHint.textContent = hasNumericRating(existing)
        ? `已在档案库（${existing.rating}/10），已锁定`
        : "已在档案库中，已锁定归档";
      this.recordModeHint.dataset.tone = "locked";
    } else if (knownWatching) {
      this.recordModeHint.textContent = isWatching
        ? this.recordRemoteRecord
          ? "仓库中 · 正在追"
          : "缓存记录 · 正在追"
        : "保存后将移出正在追并归档";
      this.recordModeHint.dataset.tone = "watching";
    } else if (this.recordModeSource === "manual") {
      this.recordModeHint.textContent = "已手动切换";
      this.recordModeHint.dataset.tone = "manual";
    } else {
      this.recordModeHint.textContent = this.recordInferredReason
        ? `自动判定 · ${this.recordInferredReason}`
        : "自动判定";
      this.recordModeHint.dataset.tone = "auto";
    }

    const showEpisodeRow = Boolean(this.recordItem?.id && (isWatching || knownWatching));
    const savedWatchingEpisode = sanitizeWatchedEpisode(
      this.recordRemoteRecord?.record?.watchedEpisode,
      null,
    );
    const hasBangumi = Boolean(String(this.recordItem?.sites?.bangumi ?? "").trim());
    this.episodeRow.hidden = !showEpisodeRow;
    this.episodeRow.classList.toggle("is-known-watching", Boolean(knownWatching));
    this.episodeRow.classList.toggle(
      "is-readonly-summary",
      Boolean(knownWatching && !isWatching),
    );
    this.episodeControls.hidden = !isWatching;
    if (this.episodeRowLabel) {
      this.episodeRowLabel.textContent = knownWatching
        ? this.recordRemoteRecord
          ? "当前正在追"
          : "缓存正在追"
        : "追番进度";
    }
    if (!isWatching) {
      this.episodePickerOpen = false;
      this.pendingCatchUpToLatest = false;
    } else if (
      this.recordItem?.id &&
      (this.recordTotalEpisodesSource === "idle" ||
        (hasBangumi && this.recordAiredEpisodesSource === "idle"))
    ) {
      this.ensureRecordTotalEpisodes(this.recordItem);
    }

    let displayedEpisode = this.recordWatchedEpisode;
    let inputValid = true;
    if (!isWatching && knownWatching) {
      const summaryEpisode = savedWatchingEpisode ?? this.recordWatchedEpisode;
      this.episodeValue.textContent = formatWatchedEpisodeProgress(
        summaryEpisode,
        this.recordTotalEpisodes,
      );
      this.episodeInput.removeAttribute("aria-invalid");
    } else if (!options.preserveInput) {
      this.episodeInput.value =
        this.recordWatchedEpisode === null
          ? ""
          : String(this.recordWatchedEpisode);
      this.episodeValue.textContent = formatWatchedEpisodeProgress(
        this.recordWatchedEpisode,
        this.recordTotalEpisodes,
      );
      this.episodeInput.removeAttribute("aria-invalid");
    } else {
      try {
        const parsed = parseWatchedEpisodeInput(this.episodeInput.value);
        displayedEpisode = parsed;
        this.episodeValue.textContent = formatWatchedEpisodeProgress(
          parsed,
          this.recordTotalEpisodes,
        );
        this.episodeInput.removeAttribute("aria-invalid");
      } catch {
        inputValid = false;
        this.episodeValue.textContent = `请输入 0-${MAX_WATCHED_EPISODE} 整数`;
        this.episodeInput.setAttribute("aria-invalid", "true");
      }
    }

    if (this.episodeSubHint) {
      const subParts = [];
      if (isWatching) {
        const latest = this.getLatestEpisodeState();
        if (latest.episode !== null) {
          if (latest.status === "completed") {
            subParts.push(
              this.recordAiredEpisodesSource === "index-ended" ? "索引已完结" : "已完结",
            );
          } else {
            subParts.push(`已播第 ${latest.episode} 集`);
          }
        } else if (latest.status === "unreleased") {
          subParts.push("暂未开播");
        }
        if (
          knownWatching &&
          savedWatchingEpisode !== null &&
          inputValid &&
          displayedEpisode !== savedWatchingEpisode
        ) {
          subParts.push(`原${formatWatchedEpisode(savedWatchingEpisode)}`);
        }
      }
      this.episodeSubHint.textContent = subParts.join(" · ");
      this.episodeSubHint.hidden = subParts.length === 0;
    }

    this.renderEpisodePicker();
  }

  persistRecognitionDraft(options = {}) {
    const item = this.recordItem;
    if (!item?.id) {
      return null;
    }
    const record = {
      rating: this.recordRating,
      review: this.reviewInput.value,
      mode: this.recordMode,
      modeSource: this.recordModeSource,
      watchedEpisode: this.recordWatchedEpisode,
      remoteSource: this.effectiveRemoteSource(),
      syncedFromRemote: false,
    };
    const saved = this.personalRecordStore?.save(item.id, record);
    const draft = this.recognitionCache?.save(
      this.activeRecognitionDraftPageUrl(),
      {
        item,
        selectedResult:
          this.selectedResult?.item?.id === item.id
            ? this.selectedResult
            : null,
        recognitionResult: this.currentResult,
        ...record,
      },
    );
    this.recordDirty = false;
    if (!options.silent) {
      const savedAt = formatRecordTime(saved?.updatedAt || draft?.updatedAt);
      this.setRecordStatus(
        savedAt ? `已缓存本机 · ${savedAt}` : "已缓存本机草稿",
        "warning",
      );
    }
    return draft;
  }

  clearPersonalRecordDraft() {
    const item = this.recordItem;
    if (!item?.id) {
      return;
    }
    clearTimeout(this.draftSaveTimer);
    this.draftSaveTimer = null;
    this.personalRecordStore?.remove(item.id);
    this.recognitionCache?.clear(this.activeRecognitionDraftPageUrl());
    this.recognitionCache?.clearItem(item.id);
    this.recognitionDraftPageUrl = null;
    this.recognitionDraftCrossPage = false;
    this.recordRating = null;
    this.recordWatchedEpisode = null;
    this.pendingCatchUpToLatest = false;
    this.reviewInput.value = "";
    this.reviewAiUndoValue = null;
    this.renderRecordReview();
    this.renderReviewAi();
    this.recordDirty = false;
    if (this.recordRemoteRecord) {
      const source = normalizeWatchMode(
        this.recordRemoteRecord.source,
        this.recordRemoteRecord.path === WATCHING_JSONL_PATH
          ? WATCH_MODES.WATCHING
          : WATCH_MODES.ARCHIVED,
      );
      this.recordRemoteSource = source;
      this.recordMode = source;
      this.recordModeSource = "remote";
    } else {
      this.recordRemoteSource = null;
      this.recordMode = this.recordInferredMode;
      this.recordModeSource = "auto";
    }
    this.clearDuplicateWarning();
    this.clearDeleteArchivedConfirm();
    this.syncRecordRating();
    this.syncRecordWatchState();
    this.syncRecordGithubState();
    this.setRecordStatus("本机草稿已清除");
    this.showToast("已清除当前番剧的本机草稿");
  }

  resetRecordAfterRemoteRemoval(item) {
    clearTimeout(this.draftSaveTimer);
    this.draftSaveTimer = null;
    if (item?.id) {
      this.personalRecordStore?.remove(item.id);
    }
    if (!item?.id || this.recordItem?.id !== item.id) {
      return;
    }
    this.recognitionCache?.clear(this.activeRecognitionDraftPageUrl());
    this.recognitionCache?.clearItem(item.id);
    this.recognitionDraftPageUrl = null;
    this.recognitionDraftCrossPage = false;
    this.recordRemoteRecord = null;
    this.recordRemoteSource = null;
    this.recordRating = null;
    this.recordWatchedEpisode = null;
    this.pendingCatchUpToLatest = false;
    this.episodePickerOpen = false;
    this.episodePickerPage = 0;
    this.reviewInput.value = "";
    this.reviewAiUndoValue = null;
    this.renderRecordReview();
    this.renderReviewAi();
    this.recordDirty = false;
    this.recordMode = this.recordInferredMode;
    this.recordModeSource = "auto";
    this.clearDuplicateWarning();
    this.clearDeleteArchivedConfirm();
    this.setRecordRemoteLink(null);
    this.syncRecordRating();
    this.syncRecordWatchState();
    this.syncRecordGithubState();
  }

  selectRating(rating) {
    if (!this.recordItem || this.busy || this.recordSaving) {
      return;
    }
    this.recordRating = this.recordRating === rating ? null : rating;
    this.enterRecordFocusMode();
    this.recordDirty = true;
    this.clearDuplicateWarning();
    this.clearDeleteArchivedConfirm();
    this.setRecordStatus("正在缓存本机草稿", "progress");
    this.syncRecordRating();
    this.syncReviewAiCachePreview();
    this.scheduleRecognitionDraftSave();
  }

  enterRecordFocusMode() {
    this.autoRestoredDraft = false;
    if (this.candidateCollapsed || !this.recordItem?.id) {
      return;
    }
    this.candidateCollapsed = true;
    this.resultListSection.hidden = true;
    this.titleCandidateSection.hidden = true;
    this.manualSearchSection.hidden = true;
    this.batchSection.hidden = true;
    this.recordSection.hidden = false;
  }

  captureReviewSelection() {
    if (!this.reviewInput || this.reviewInput.hidden) {
      return;
    }
    const start = this.reviewInput.selectionStart;
    const end = this.reviewInput.selectionEnd;
    if (Number.isInteger(start) && Number.isInteger(end)) {
      this.reviewSelectionRange = { start, end };
    }
  }

  enterRecordReviewEdit({ preserveSelection = false, range = null } = {}) {
    if (this.reviewInput.disabled || !this.recordItem) {
      return;
    }
    const wasHidden = this.reviewInput.hidden;
    this.reviewDisplay.hidden = true;
    this.reviewInput.hidden = false;
    if (this.shadow?.activeElement !== this.reviewInput) {
      this.reviewInput.focus({ preventScroll: true });
    }
    if (range && Number.isInteger(range.start)) {
      this.reviewInput.setSelectionRange?.(
        range.start,
        Number.isInteger(range.end) ? range.end : range.start,
      );
    } else if (wasHidden || !preserveSelection) {
      const end = this.reviewInput.value.length;
      this.reviewInput.setSelectionRange?.(end, end);
    }
    this.captureReviewSelection();
  }

  renderRecordReview() {
    if ((this.reviewLexiconOpen || this.reviewAiOpen) && this.recordItem && !this.reviewInput.disabled) {
      this.reviewDisplay.hidden = true;
      this.reviewInput.hidden = false;
      return;
    }
    const text = this.reviewInput.value.trim();
    if (!text) {
      this.reviewDisplay.hidden = true;
      this.reviewInput.hidden = false;
      return;
    }
    this.reviewDisplayText.textContent = text;
    this.reviewInput.hidden = true;
    this.reviewDisplay.hidden = false;
  }

  getReviewLexiconContext(item) {
    if (!item?.id) {
      return {
        fallbackSummary: "",
        bilibiliActorsText: "",
        bilibiliStaffText: "",
        extraTitles: [],
      };
    }
    const matchesSelected = this.selectedResult?.item?.id === item.id;
    const matchesCurrent = this.currentResult?.best?.item?.id === item.id;
    const bilibiliMeta =
      (matchesSelected ? this.selectedResult?.bilibiliMetadata : null) ??
      (matchesCurrent ? this.currentResult?.bilibiliMetadata : null);
    const fallbackSummary =
      bilibiliMeta?.summary ||
      (matchesCurrent ? this.currentResult?.context?.summary : "") ||
      "";
    return {
      fallbackSummary,
      bilibiliActorsText: bilibiliMeta?.actors ?? "",
      bilibiliStaffText: bilibiliMeta?.staff ?? "",
      extraTitles: Array.isArray(bilibiliMeta?.names) ? bilibiliMeta.names : [],
    };
  }

  getReviewLexiconSummary() {
    const fromData = cleanLexiconSummary(this.reviewLexiconData?.summary);
    if (fromData) {
      return fromData;
    }
    return cleanLexiconSummary(
      this.getReviewLexiconContext(this.recordItem).fallbackSummary,
    );
  }

  getReviewLexiconCategoryEntries(category) {
    if (category === "dimensions") {
      return DEFAULT_REVIEW_DIMENSIONS.map((text) => ({ text }));
    }
    const list = this.reviewLexiconData?.[category];
    return Array.isArray(list) ? list : [];
  }

  resetReviewLexicon({ close = false } = {}) {
    this.reviewLexiconRequestId += 1;
    this.reviewLexiconLoading = false;
    this.reviewLexiconError = false;
    this.reviewLexiconPartial = false;
    this.reviewLexiconItemId = null;
    this.reviewLexiconData = null;
    this.reviewLexiconFilter = "";
    this.reviewLexiconExpanded.clear();
    this.reviewSelectionRange = null;
    if (this.reviewLexiconFilterInput) {
      this.reviewLexiconFilterInput.value = "";
    }
    if (close) {
      this.reviewLexiconOpen = false;
    }
    this.renderReviewLexicon();
  }

  toggleReviewLexicon(forceOpen) {
    if (!this.recordItem && forceOpen !== false) {
      return;
    }
    const nextOpen =
      typeof forceOpen === "boolean" ? forceOpen : !this.reviewLexiconOpen;
    this.reviewLexiconOpen = nextOpen;
    if (nextOpen) {
      if (this.reviewAiOpen) {
        this.reviewAiOpen = false;
        this.renderReviewAi();
      }
      if (this.recordItem && !this.reviewInput.disabled) {
        this.reviewDisplay.hidden = true;
        this.reviewInput.hidden = false;
      }
      const needsLoad =
        this.recordItem?.id !== this.reviewLexiconItemId ||
        (!this.reviewLexiconData && !this.reviewLexiconLoading && this.reviewLexiconError);
      if (needsLoad) {
        this.loadReviewLexicon();
      } else {
        this.renderReviewLexicon();
      }
      return;
    }
    this.renderReviewLexicon();
    if (this.shadow?.activeElement !== this.reviewInput) {
      this.renderRecordReview();
    }
  }

  async loadReviewLexicon({ force = false } = {}) {
    const item = this.recordItem;
    if (!item?.id || !this.reviewLexiconResolver) {
      this.reviewLexiconLoading = false;
      this.reviewLexiconItemId = item?.id ?? null;
      this.reviewLexiconData = null;
      this.renderReviewLexicon();
      return;
    }
    const requestId = ++this.reviewLexiconRequestId;
    this.reviewLexiconItemId = item.id;
    this.reviewLexiconLoading = true;
    this.reviewLexiconError = false;
    if (force) {
      this.reviewLexiconPartial = false;
    }
    this.renderReviewLexicon();
    const context = this.getReviewLexiconContext(item);
    try {
      const result = await this.reviewLexiconResolver(item, {
        ...context,
        force,
      });
      if (
        requestId !== this.reviewLexiconRequestId ||
        this.recordItem?.id !== item.id
      ) {
        return;
      }
      this.reviewLexiconLoading = false;
      this.reviewLexiconData = result?.info ?? null;
      this.reviewLexiconPartial = Boolean(result?.partial);
      this.reviewLexiconError = Boolean(result?.failed);
      this.renderReviewLexicon();
    } catch {
      if (
        requestId !== this.reviewLexiconRequestId ||
        this.recordItem?.id !== item.id
      ) {
        return;
      }
      this.reviewLexiconLoading = false;
      this.reviewLexiconPartial = false;
      this.reviewLexiconError = true;
      this.renderReviewLexicon();
    }
  }

  flashReviewLexiconChip(chip, className) {
    const previous = this.reviewLexiconFlashTimers.get(chip);
    if (previous) {
      clearTimeout(previous);
    }
    chip.classList.remove("is-inserted", "is-copied");
    chip.classList.add(className);
    const timer = setTimeout(() => {
      chip.classList.remove(className);
      this.reviewLexiconFlashTimers.delete(chip);
    }, 520);
    this.reviewLexiconFlashTimers.set(chip, timer);
  }

  async handleReviewLexiconChipClick(event, word, chip) {
    if (event.altKey) {
      const copied = await this.copyTextToClipboard(word);
      if (copied) {
        this.flashReviewLexiconChip(chip, "is-copied");
        this.showToast(`已复制「${word}」`);
      } else {
        this.showToast("复制失败，请稍后重试", { tone: "error" });
      }
      return;
    }
    if (!this.recordItem || this.reviewInput.disabled) {
      return;
    }
    const isFocused = this.shadow?.activeElement === this.reviewInput;
    const range = isFocused
      ? {
          start: this.reviewInput.selectionStart,
          end: this.reviewInput.selectionEnd,
        }
      : this.reviewSelectionRange;
    const next = insertLexiconTerm(this.reviewInput.value, word, range);
    this.reviewInput.value = next.value;
    this.reviewSelectionRange = { start: next.cursor, end: next.cursor };
    this.enterRecordReviewEdit({ range: this.reviewSelectionRange });
    this.enterRecordFocusMode();
    this.recordDirty = true;
    this.clearDuplicateWarning();
    this.clearDeleteArchivedConfirm();
    this.setRecordStatus("正在缓存本机草稿", "progress");
    this.scheduleRecognitionDraftSave();
    this.flashReviewLexiconChip(chip, "is-inserted");
  }

  async handleCopyReviewSummary(copyButton) {
    const summary = this.getReviewLexiconSummary();
    if (!summary) {
      return;
    }
    const copied = await this.copyTextToClipboard(summary);
    if (!copied) {
      this.showToast("复制简介失败，请稍后重试", { tone: "error" });
      return;
    }
    this.showToast("已复制作品简介");
    const previous = this.reviewLexiconFlashTimers.get(copyButton);
    if (previous) {
      clearTimeout(previous);
    }
    copyButton.classList.add("is-copied");
    const labelNode = copyButton.querySelector("span");
    if (labelNode) {
      labelNode.textContent = "已复制";
    }
    const timer = setTimeout(() => {
      copyButton.classList.remove("is-copied");
      if (labelNode) {
        labelNode.textContent = "复制简介";
      }
      this.reviewLexiconFlashTimers.delete(copyButton);
    }, 1200);
    this.reviewLexiconFlashTimers.set(copyButton, timer);
  }

  buildReviewLexiconChip(entry, category) {
    const chip = element("button", {
      className: "scout-lexicon-chip",
      text: entry.text,
      dataset: { category },
      attrs: {
        type: "button",
        title: formatLexiconEntryTooltip(entry, category),
      },
      on: {
        mousedown: (event) => {
          this.captureReviewSelection();
          event.preventDefault();
        },
        click: (event) => {
          this.handleReviewLexiconChipClick(event, entry.text, chip);
        },
      },
    });
    return chip;
  }

  renderReviewLexicon() {
    if (!this.reviewLexiconPanel || !this.reviewLexiconToggle) {
      return;
    }
    const isOpen = Boolean(this.reviewLexiconOpen && this.recordItem);
    this.reviewLexiconToggle.classList.toggle("is-open", isOpen);
    this.reviewLexiconToggle.setAttribute(
      "aria-expanded",
      isOpen ? "true" : "false",
    );
    this.reviewLexiconPanel.hidden = !isOpen;
    if (!isOpen) {
      return;
    }

    for (const category of LEXICON_CATEGORIES) {
      const ref = this.reviewLexiconTabButtons.get(category.id);
      if (!ref) {
        continue;
      }
      const active = this.reviewLexiconTab === category.id;
      ref.button.classList.toggle("is-active", active);
      ref.button.setAttribute("aria-selected", active ? "true" : "false");
      if (
        category.id === "characters" ||
        category.id === "actors" ||
        category.id === "staff" ||
        category.id === "tags"
      ) {
        const count = this.getReviewLexiconCategoryEntries(category.id).length;
        ref.countNode.textContent = count > 0 ? String(count) : "";
        ref.countNode.hidden = count === 0;
      } else {
        ref.countNode.hidden = true;
      }
    }

    const isSummaryTab = this.reviewLexiconTab === "summary";
    this.reviewLexiconToolbar.hidden = isSummaryTab;
    this.reviewLexiconHint.hidden = isSummaryTab;
    this.reviewLexiconRefreshButton.disabled = this.reviewLexiconLoading;
    this.reviewLexiconRefreshButton.classList.toggle(
      "is-spinning",
      this.reviewLexiconLoading,
    );

    const hasBangumiId = Boolean(this.recordItem?.sites?.bangumi);
    let statusText = "";
    let statusTone = "";
    if (this.reviewLexiconLoading) {
      statusText = "正在加载角色、声优与制作词条…";
    } else if (this.reviewLexiconError) {
      statusText = "Bangumi 词条加载失败，可点右侧刷新重试，常用维度仍可直接使用。";
      statusTone = "error";
    } else if (this.reviewLexiconPartial) {
      statusText = "部分 Bangumi 分类拉取超时，已先展示可用词条，稍后可刷新补全。";
      statusTone = "warn";
    } else if (!hasBangumiId) {
      statusText = "当前条目暂无 Bangumi 映射，仅展示页面简介/演职员与常用维度。";
    }
    this.reviewLexiconStatus.textContent = statusText;
    this.reviewLexiconStatus.dataset.tone = statusTone;
    this.reviewLexiconStatus.hidden = !statusText;

    this.reviewLexiconBody.textContent = "";

    if (isSummaryTab) {
      const summary = this.getReviewLexiconSummary();
      if (summary) {
        this.reviewLexiconBody.append(
          element("div", {
            className: "scout-lexicon-summary",
            text: summary,
          }),
        );
      } else {
        this.reviewLexiconBody.append(
          element("div", {
            className: "scout-lexicon-empty",
            text: this.reviewLexiconLoading
              ? "正在加载作品简介…"
              : "暂未获取到这部作品的简介。",
          }),
        );
      }
      const copySummaryButton = element(
        "button",
        {
          className: "scout-lexicon-copy-btn",
          disabled: !summary,
          attrs: { type: "button" },
          on: {
            click: () => this.handleCopyReviewSummary(copySummaryButton),
          },
        },
        [icon(Copy), element("span", { text: "复制简介" })],
      );
      const summaryRefresh = iconButton(
        "刷新词盘数据",
        RefreshCw,
        () => this.loadReviewLexicon({ force: true }),
        "scout-lexicon-refresh",
      );
      summaryRefresh.disabled = this.reviewLexiconLoading;
      summaryRefresh.classList.toggle("is-spinning", this.reviewLexiconLoading);
      this.reviewLexiconBody.append(
        element("div", { className: "scout-lexicon-summary-footer" }, [
          summaryRefresh,
          copySummaryButton,
        ]),
      );
      return;
    }

    const query = this.reviewLexiconFilter.trim();
    const chipWrap = element("div", { className: "scout-lexicon-chips" });

    if (this.reviewLexiconTab === "all") {
      const orderedCategories = [
        "characters",
        "actors",
        "staff",
        "tags",
        "dimensions",
      ];
      let totalRendered = 0;
      for (const category of orderedCategories) {
        const sourceEntries = this.getReviewLexiconCategoryEntries(category);
        const filtered = query
          ? sourceEntries.filter((entry) => matchesLexiconFilter(entry, query))
          : sourceEntries.slice(0, ALL_TAB_LIMITS[category]);
        for (const entry of filtered) {
          chipWrap.append(this.buildReviewLexiconChip(entry, category));
          totalRendered += 1;
        }
      }
      if (totalRendered === 0) {
        this.reviewLexiconBody.append(
          element("div", {
            className: "scout-lexicon-empty",
            text: query ? "没有匹配的词条。" : "暂无可展示词条。",
          }),
        );
        return;
      }
      this.reviewLexiconBody.append(chipWrap);
      return;
    }

    const category = this.reviewLexiconTab;
    const entries = this.getReviewLexiconCategoryEntries(category).filter(
      (entry) => matchesLexiconFilter(entry, query),
    );
    if (entries.length === 0) {
      this.reviewLexiconBody.append(
        element("div", {
          className: "scout-lexicon-empty",
          text:
            this.reviewLexiconLoading && category !== "dimensions"
              ? "正在加载词条…"
              : query
                ? "没有匹配的词条。"
                : "暂无可展示词条。",
        }),
      );
      return;
    }

    const isExpanded = Boolean(query) || this.reviewLexiconExpanded.has(category);
    const visibleEntries = isExpanded
      ? entries
      : entries.slice(0, CATEGORY_INITIAL_LIMIT);
    for (const entry of visibleEntries) {
      chipWrap.append(this.buildReviewLexiconChip(entry, category));
    }
    this.reviewLexiconBody.append(chipWrap);

    if (!query && entries.length > CATEGORY_INITIAL_LIMIT) {
      const toggleMore = element("button", {
        className: "scout-lexicon-more",
        text: isExpanded ? "收起部分词条" : `展开全部 (${entries.length})`,
        attrs: { type: "button" },
        on: {
          click: () => {
            if (isExpanded) {
              this.reviewLexiconExpanded.delete(category);
            } else {
              this.reviewLexiconExpanded.add(category);
            }
            this.renderReviewLexicon();
          },
        },
      });
      this.reviewLexiconBody.append(toggleMore);
    }
  }

  getAiReviewConfig(settings = this.settingsStore.get()) {
    return normalizeAiReviewConfig(settings?.aiReview);
  }

  isCurrentPageMatchingRecordItem(item) {
    if (!item?.id || this.currentResult?.best?.item?.id !== item.id) {
      return false;
    }
    const resultUrl = String(this.currentResult?.context?.url ?? "").split("#")[0];
    if (!resultUrl || typeof location === "undefined") {
      return true;
    }
    return resultUrl === String(location.href ?? "").split("#")[0];
  }

  getCurrentPageContextForItem(
    item,
    {
      captureLivePage = false,
      includeComments = false,
      includePageText = false,
      maxPageContextChars = DEFAULT_AI_REVIEW_CONFIG.maxPageContextChars,
    } = {},
  ) {
    if (!item?.id || this.currentResult?.best?.item?.id !== item.id) {
      return { comments: [], pageText: "", matchesPage: false };
    }
    const matchesLivePage = this.isCurrentPageMatchingRecordItem(item);
    const storedComments = Array.isArray(this.currentResult?.context?.comments)
      ? this.currentResult.context.comments
      : [];
    let comments = [];
    if (includeComments) {
      const liveComments =
        captureLivePage && matchesLivePage
          ? collectLivePageComments({ limit: 40 })
          : [];
      comments = [...liveComments, ...storedComments];
    }
    let pageText = "";
    if (includePageText) {
      if (captureLivePage && matchesLivePage) {
        pageText = collectCleanedPageText(maxPageContextChars * 2);
      }
      if (!pageText && this.currentResult?.context?.excerpt) {
        pageText = cleanPageText(
          this.currentResult.context.excerpt,
          maxPageContextChars * 2,
        );
      }
    }
    return { comments, pageText, matchesPage: matchesLivePage };
  }

  buildCurrentReviewAiSnapshot(item, config, lexiconData = null, options = {}) {
    const lexiconContext = this.getReviewLexiconContext(item);
    const activeLexicon =
      lexiconData ??
      (this.reviewLexiconItemId === item?.id ? this.reviewLexiconData : null);
    const pageContext = this.getCurrentPageContextForItem(item, {
      captureLivePage: Boolean(options.captureLivePage),
      includeComments: config.includePageComments,
      includePageText: config.includePageText,
      maxPageContextChars: config.maxPageContextChars,
    });
    return buildReviewAiContextSnapshot(item, {
      displayTitle: itemDisplayTitle(item),
      season: seasonLabelFromItem(item),
      extraTitles: lexiconContext.extraTitles,
      mode: this.recordMode,
      watchedEpisode: this.recordWatchedEpisode,
      totalEpisodes: this.recordTotalEpisodes,
      rating: this.recordRating,
      summary: lexiconContext.fallbackSummary,
      lexicon: config.includeLexicon ? activeLexicon : null,
      comments: pageContext.comments,
      pageText: pageContext.pageText,
      includePageComments: config.includePageComments,
      includePageText: config.includePageText,
      maxPageContextChars: config.maxPageContextChars,
    });
  }

  updateAiReviewContextOption(patch) {
    const current = this.getAiReviewConfig();
    const updatedSettings = this.settingsStore.update({
      aiReview: {
        ...current,
        ...patch,
      },
    });
    const nextConfig = this.getAiReviewConfig(updatedSettings);
    if (this.aiReviewIncludePageComments) {
      this.aiReviewIncludePageComments.checked = nextConfig.includePageComments;
    }
    if (this.aiReviewIncludePageText) {
      this.aiReviewIncludePageText.checked = nextConfig.includePageText;
    }
    if (this.aiReviewMaxPageContextChars) {
      this.aiReviewMaxPageContextChars.value = String(nextConfig.maxPageContextChars);
    }
    this.syncSettingsDisabledState();
    this.syncReviewAiCachePreview();
  }

  formatReviewAiContextMeta(meta, config, { matchesPage = false, isSuggest = true } = {}) {
    if (!config.includePageComments && !config.includePageText) {
      return "未附带页面语料";
    }
    if (!meta) {
      return "";
    }
    if (meta.totalChars > 0) {
      if (meta.commentCount > 0 && meta.pageTextChars > 0) {
        return `参考 ${meta.commentCount} 条评论 + 页面文本，共 ${meta.totalChars} 字`;
      }
      if (meta.commentCount > 0) {
        return `参考 ${meta.commentCount} 条评论（${meta.totalChars} 字）`;
      }
      return `参考页面文本（${meta.totalChars} 字）`;
    }
    if (!matchesPage) {
      return "非当前页记录，未读取页面语料";
    }
    if (config.includePageComments) {
      return isSuggest
        ? "当前页未抓到可用评论（向下滚加载后点刷新）"
        : "当前页未抓到可用评论（向下滚加载后重试）";
    }
    return "当前页未抓到可用正文";
  }

  async resolveLexiconForAiReview(item, config) {
    if (!config.includeLexicon || !item?.id) {
      return null;
    }
    if (this.reviewLexiconItemId === item.id && this.reviewLexiconData) {
      return this.reviewLexiconData;
    }
    if (!this.reviewLexiconResolver) {
      return null;
    }
    try {
      const context = this.getReviewLexiconContext(item);
      const result = await this.reviewLexiconResolver(item, {
        ...context,
        force: false,
      });
      const info = result?.info ?? null;
      if (info && this.recordItem?.id === item.id && !this.reviewLexiconData) {
        this.reviewLexiconItemId = item.id;
        this.reviewLexiconData = info;
        this.reviewLexiconPartial = Boolean(result?.partial);
        this.reviewLexiconError = Boolean(result?.failed);
      }
      return info;
    } catch {
      return null;
    }
  }

  resetReviewAi({ close = false } = {}) {
    this.reviewAiSuggestRequestId += 1;
    this.reviewAiPolishRequestId += 1;
    this.reviewAiItemId = this.recordItem?.id ?? null;
    this.reviewAiModeTouchedItemId = null;
    this.reviewAiSuggestLoading = false;
    this.reviewAiSuggestError = "";
    this.reviewAiSuggestData = null;
    this.reviewAiSuggestFromCache = false;
    this.reviewAiSuggestContextMeta = null;
    this.reviewAiSuggestKey = null;
    this.reviewAiAutoTriggeredItemId = null;
    this.reviewAiPolishLoading = false;
    this.reviewAiPolishError = "";
    this.reviewAiPolishData = null;
    this.reviewAiPolishContextMeta = null;
    this.reviewAiPolishTweak = "";
    this.reviewAiUndoValue = null;
    if (this.reviewAiTweakInput) {
      this.reviewAiTweakInput.value = "";
    }
    if (close) {
      this.reviewAiOpen = false;
    }
    this.renderReviewAi();
  }

  syncReviewAiCachePreview() {
    const item = this.recordItem;
    const settings = this.settingsStore.get();
    const config = this.getAiReviewConfig(settings);
    if (!item?.id || !config.enabled || !this.reviewAiService) {
      this.renderReviewAi();
      return;
    }
    const snapshot = this.buildCurrentReviewAiSnapshot(item, config);
    const cached = this.reviewAiService.peekSuggestions(item, settings, snapshot);
    if (cached.hit) {
      this.reviewAiItemId = item.id;
      this.reviewAiSuggestData = cached.data;
      this.reviewAiSuggestFromCache = true;
      this.reviewAiSuggestContextMeta = cached.contextMeta ?? null;
      this.reviewAiSuggestKey = cached.key;
      this.reviewAiSuggestError = "";
    } else if (
      this.reviewAiSuggestKey &&
      cached.key &&
      this.reviewAiSuggestKey !== cached.key &&
      !this.reviewAiSuggestLoading
    ) {
      this.reviewAiSuggestData = null;
      this.reviewAiSuggestFromCache = false;
      this.reviewAiSuggestContextMeta = null;
      this.reviewAiSuggestKey = null;
    }
    this.renderReviewAi();
  }

  syncReviewAiAfterSettingsChange(settings = this.settingsStore.get()) {
    const config = this.getAiReviewConfig(settings);
    if (!config.enabled && this.reviewAiOpen) {
      this.reviewAiOpen = false;
      if (this.shadow?.activeElement !== this.reviewInput) {
        this.renderRecordReview();
      }
    }
    this.reviewAiAutoTriggeredItemId = null;
    this.syncReviewAiCachePreview();
    if (config.enabled) {
      if (
        this.reviewAiOpen &&
        this.reviewAiMode === REVIEW_AI_MODES.SUGGEST &&
        config.autoGenerateOnOpen &&
        !this.reviewAiSuggestData &&
        !this.reviewAiSuggestLoading &&
        isAiReviewReady(settings)
      ) {
        this.loadReviewAiSuggestions({ force: false });
      } else {
        this.scheduleAutoSummarizeReview();
      }
    }
  }

  scheduleAutoSummarizeReview() {
    const item = this.recordItem;
    const settings = this.settingsStore.get();
    const config = this.getAiReviewConfig(settings);
    if (
      !item?.id ||
      !config.enabled ||
      !config.autoSummarize ||
      !isAiReviewReady(settings) ||
      this.recordRemoteLoadInFlight ||
      this.recordRemoteSource === WATCH_MODES.ARCHIVED ||
      this.reviewInput.disabled ||
      this.reviewInput.value.trim() ||
      this.reviewAiSuggestLoading ||
      this.reviewAiAutoTriggeredItemId === item.id
    ) {
      return;
    }
    const snapshot = this.buildCurrentReviewAiSnapshot(item, config);
    const cached = this.reviewAiService?.peekSuggestions(item, settings, snapshot);
    if (cached?.hit) {
      this.reviewAiItemId = item.id;
      this.reviewAiSuggestData = cached.data;
      this.reviewAiSuggestFromCache = true;
      this.reviewAiSuggestContextMeta = cached.contextMeta ?? null;
      this.reviewAiSuggestKey = cached.key;
      this.reviewAiSuggestError = "";
      this.reviewAiAutoTriggeredItemId = item.id;
      this.renderReviewAi();
      return;
    }
    this.reviewAiAutoTriggeredItemId = item.id;
    this.loadReviewAiSuggestions({ force: false, silent: true });
  }

  toggleReviewAi(forceOpen) {
    const item = this.recordItem;
    const config = this.getAiReviewConfig();
    if ((!item || !config.enabled) && forceOpen !== false) {
      return;
    }
    const nextOpen =
      typeof forceOpen === "boolean" ? forceOpen : !this.reviewAiOpen;
    this.reviewAiOpen = nextOpen;
    if (nextOpen) {
      if (this.reviewLexiconOpen) {
        this.reviewLexiconOpen = false;
        this.renderReviewLexicon();
      }
      if (item && !this.reviewInput.disabled) {
        this.reviewDisplay.hidden = true;
        this.reviewInput.hidden = false;
      }
      if (item && this.reviewAiModeTouchedItemId !== item.id) {
        this.reviewAiMode = this.reviewInput.value.trim()
          ? REVIEW_AI_MODES.POLISH
          : REVIEW_AI_MODES.SUGGEST;
      }
      this.syncReviewAiCachePreview();
      const settings = this.settingsStore.get();
      if (
        this.reviewAiMode === REVIEW_AI_MODES.SUGGEST &&
        config.autoGenerateOnOpen &&
        isAiReviewReady(settings) &&
        !this.reviewAiSuggestLoading &&
        (!this.reviewAiSuggestData || this.reviewAiItemId !== item.id)
      ) {
        this.loadReviewAiSuggestions({ force: false });
      }
      return;
    }
    this.renderReviewAi();
    if (this.shadow?.activeElement !== this.reviewInput) {
      this.renderRecordReview();
    }
  }

  setReviewAiMode(mode) {
    const nextMode =
      mode === REVIEW_AI_MODES.POLISH
        ? REVIEW_AI_MODES.POLISH
        : REVIEW_AI_MODES.SUGGEST;
    this.reviewAiMode = nextMode;
    this.reviewAiModeTouchedItemId = this.recordItem?.id ?? null;
    this.renderReviewAi();
    const settings = this.settingsStore.get();
    const config = this.getAiReviewConfig(settings);
    if (
      nextMode === REVIEW_AI_MODES.SUGGEST &&
      this.reviewAiOpen &&
      config.autoGenerateOnOpen &&
      isAiReviewReady(settings) &&
      !this.reviewAiSuggestLoading &&
      !this.reviewAiSuggestData &&
      !this.reviewAiSuggestError
    ) {
      this.loadReviewAiSuggestions({ force: false });
    }
  }

  async loadReviewAiSuggestions({ force = false, silent = false } = {}) {
    const item = this.recordItem;
    const settings = this.settingsStore.get();
    const config = this.getAiReviewConfig(settings);
    if (!item?.id || !this.reviewAiService || !config.enabled) {
      return;
    }
    if (!hasAiReviewApiKey(settings)) {
      this.reviewAiSuggestError = "请先在设置中填写 DeepSeek API Key。";
      this.renderReviewAi();
      return;
    }
    const requestId = ++this.reviewAiSuggestRequestId;
    this.reviewAiItemId = item.id;
    this.reviewAiSuggestLoading = true;
    this.reviewAiSuggestError = "";
    this.renderReviewAi();
    try {
      const lexicon = await this.resolveLexiconForAiReview(item, config);
      if (
        requestId !== this.reviewAiSuggestRequestId ||
        this.recordItem?.id !== item.id
      ) {
        return;
      }
      const snapshot = this.buildCurrentReviewAiSnapshot(item, config, lexicon, {
        captureLivePage: true,
      });
      const result = await this.reviewAiService.resolveSuggestions(
        item,
        settings,
        snapshot,
        { force },
      );
      if (
        requestId !== this.reviewAiSuggestRequestId ||
        this.recordItem?.id !== item.id
      ) {
        return;
      }
      this.reviewAiSuggestLoading = false;
      this.reviewAiSuggestData = result?.data ?? null;
      this.reviewAiSuggestFromCache = Boolean(result?.fromCache);
      this.reviewAiSuggestContextMeta =
        result?.contextMeta ?? summarizeReviewAiContext(snapshot);
      this.reviewAiSuggestKey = result?.key ?? null;
      this.reviewAiSuggestError = "";
      this.renderReviewAi();
    } catch (error) {
      if (
        requestId !== this.reviewAiSuggestRequestId ||
        this.recordItem?.id !== item.id
      ) {
        return;
      }
      this.reviewAiSuggestLoading = false;
      this.reviewAiSuggestError = toErrorMessage(error);
      this.renderReviewAi();
      if (!silent) {
        this.showToast(`AI 参考评价生成失败：${this.reviewAiSuggestError}`, {
          tone: "error",
        });
      }
    }
  }

  async runReviewAiPolish() {
    const item = this.recordItem;
    const settings = this.settingsStore.get();
    const config = this.getAiReviewConfig(settings);
    if (!item?.id || !this.reviewAiService || !config.enabled || this.reviewAiPolishLoading) {
      return;
    }
    if (!hasAiReviewApiKey(settings)) {
      this.reviewAiPolishError = "请先在设置中填写 DeepSeek API Key。";
      this.renderReviewAi();
      return;
    }
    const draft = this.reviewInput.value.trim();
    if (!draft) {
      this.reviewAiPolishError = "先在上方短评框写几句想法，再来润色。";
      this.renderReviewAi();
      this.reviewInput.focus({ preventScroll: true });
      return;
    }
    const requestId = ++this.reviewAiPolishRequestId;
    this.reviewAiItemId = item.id;
    this.reviewAiPolishLoading = true;
    this.reviewAiPolishError = "";
    this.renderReviewAi();
    try {
      const lexicon = await this.resolveLexiconForAiReview(item, config);
      if (
        requestId !== this.reviewAiPolishRequestId ||
        this.recordItem?.id !== item.id
      ) {
        return;
      }
      const snapshot = this.buildCurrentReviewAiSnapshot(item, config, lexicon, {
        captureLivePage: true,
      });
      const data = await this.reviewAiService.polish(settings, snapshot, {
        draft,
        tweak: this.reviewAiPolishTweak,
      });
      if (
        requestId !== this.reviewAiPolishRequestId ||
        this.recordItem?.id !== item.id
      ) {
        return;
      }
      this.reviewAiPolishLoading = false;
      this.reviewAiPolishData = data;
      this.reviewAiPolishContextMeta = summarizeReviewAiContext(snapshot);
      this.reviewAiPolishError = "";
      this.renderReviewAi();
    } catch (error) {
      if (
        requestId !== this.reviewAiPolishRequestId ||
        this.recordItem?.id !== item.id
      ) {
        return;
      }
      this.reviewAiPolishLoading = false;
      this.reviewAiPolishError = toErrorMessage(error);
      this.renderReviewAi();
      this.showToast(`AI 润色失败：${this.reviewAiPolishError}`, {
        tone: "error",
      });
    }
  }

  applyAiReviewCandidate(text, mode = "replace") {
    if (!this.recordItem || this.reviewInput.disabled) {
      return;
    }
    const next = applyAiReviewText(this.reviewInput.value, text, mode);
    if (next.value === next.previousValue) {
      return;
    }
    this.reviewAiUndoValue = next.previousValue;
    this.reviewInput.value = next.value;
    this.reviewSelectionRange = { start: next.cursor, end: next.cursor };
    this.enterRecordReviewEdit({ range: this.reviewSelectionRange });
    this.enterRecordFocusMode();
    this.recordDirty = true;
    this.clearDuplicateWarning();
    this.clearDeleteArchivedConfirm();
    this.setRecordStatus("正在缓存本机草稿", "progress");
    this.scheduleRecognitionDraftSave();
    this.renderReviewAi();
  }

  undoAiReviewApply() {
    if (
      this.reviewAiUndoValue === null ||
      !this.recordItem ||
      this.reviewInput.disabled
    ) {
      return;
    }
    const previous = this.reviewAiUndoValue;
    this.reviewAiUndoValue = null;
    this.reviewInput.value = previous;
    this.reviewSelectionRange = { start: previous.length, end: previous.length };
    this.enterRecordReviewEdit({ range: this.reviewSelectionRange });
    this.recordDirty = true;
    this.setRecordStatus("正在缓存本机草稿", "progress");
    this.scheduleRecognitionDraftSave();
    this.renderReviewAi();
    this.showToast("已恢复填入前的短评内容");
  }

  async copyAiReviewText(text, copyButton, successMessage = "已复制到剪贴板") {
    const copied = await this.copyTextToClipboard(text);
    if (!copied) {
      this.showToast("复制失败，请稍后重试", { tone: "error" });
      return;
    }
    this.showToast(successMessage);
    const previous = this.reviewAiCopyTimers.get(copyButton);
    if (previous) {
      clearTimeout(previous);
    }
    const labelNode = copyButton.querySelector("span");
    const original = labelNode?.textContent ?? "";
    if (labelNode) {
      labelNode.textContent = "已复制";
    }
    copyButton.classList.add("is-copied");
    const timer = setTimeout(() => {
      if (labelNode) {
        labelNode.textContent = original || "复制";
      }
      copyButton.classList.remove("is-copied");
      this.reviewAiCopyTimers.delete(copyButton);
    }, 1000);
    this.reviewAiCopyTimers.set(copyButton, timer);
  }

  syncReviewAiTweakChips() {
    const active = this.reviewAiPolishTweak.trim();
    for (const chip of this.reviewAiTweakChipButtons ?? []) {
      chip.classList.toggle("is-active", chip.dataset.tweak === active);
    }
  }

  renderReviewAiToggleState() {
    if (!this.reviewAiToggle) {
      return;
    }
    const config = this.getAiReviewConfig();
    const visible = config.enabled;
    this.reviewAiToggle.hidden = !visible;
    const isOpen = visible && this.reviewAiOpen && Boolean(this.recordItem);
    this.reviewAiToggle.classList.toggle("is-open", isOpen);
    this.reviewAiToggle.classList.toggle(
      "is-loading",
      this.reviewAiSuggestLoading || this.reviewAiPolishLoading,
    );
    this.reviewAiToggle.setAttribute("aria-expanded", String(isOpen));
    if (this.reviewAiToggleDot) {
      const hasReady =
        !isOpen &&
        visible &&
        (this.reviewAiSuggestLoading ||
          (this.reviewAiItemId === this.recordItem?.id &&
            Boolean(this.reviewAiSuggestData?.suggestions?.length)));
      this.reviewAiToggleDot.hidden = !hasReady;
      this.reviewAiToggleDot.classList.toggle(
        "is-loading",
        this.reviewAiSuggestLoading,
      );
    }
  }

  buildReviewAiCard({ tag, note = "", text, allowAppend = false, primaryLabel = "填入" }) {
    const copyBtn = element(
      "button",
      {
        className: "scout-ai-review-btn scout-ai-review-btn-ghost",
        attrs: { type: "button" },
        on: { click: () => this.copyAiReviewText(text, copyBtn, "已复制短评") },
      },
      [icon(Copy), element("span", { text: "复制" })],
    );
    const actions = [
      element("button", {
        className: "scout-ai-review-btn scout-ai-review-btn-primary",
        text: primaryLabel,
        attrs: { type: "button", ...(this.reviewInput.disabled ? { disabled: "" } : {}) },
        on: { click: () => this.applyAiReviewCandidate(text, "replace") },
      }),
    ];
    if (allowAppend) {
      actions.push(
        element("button", {
          className: "scout-ai-review-btn",
          text: "追加",
          attrs: { type: "button", ...(this.reviewInput.disabled ? { disabled: "" } : {}) },
          on: { click: () => this.applyAiReviewCandidate(text, "append") },
        }),
      );
    }
    actions.push(copyBtn);
    const headChildren = [
      element("span", { className: "scout-ai-review-tag", text: tag }),
    ];
    if (note) {
      headChildren.push(
        element("span", { className: "scout-ai-review-note", text: note }),
      );
    }
    return element("div", { className: "scout-ai-review-card" }, [
      element("div", { className: "scout-ai-review-card-head" }, headChildren),
      element("p", { className: "scout-ai-review-text", text }),
      element("div", { className: "scout-ai-review-card-actions" }, actions),
    ]);
  }

  renderReviewAi() {
    this.renderReviewAiToggleState();
    if (!this.reviewAiPanel) {
      return;
    }
    const settings = this.settingsStore.get();
    const config = this.getAiReviewConfig(settings);
    const isOpen = config.enabled && this.reviewAiOpen && Boolean(this.recordItem);
    this.reviewAiPanel.hidden = !isOpen;
    if (!isOpen) {
      return;
    }

    const isSuggest = this.reviewAiMode === REVIEW_AI_MODES.SUGGEST;
    for (const [modeId, tabButton] of this.reviewAiTabButtons.entries()) {
      const selected = modeId === this.reviewAiMode;
      tabButton.classList.toggle("is-active", selected);
      tabButton.setAttribute("aria-selected", String(selected));
    }

    const hasKey = hasAiReviewApiKey(settings);
    const hasDraft = Boolean(this.reviewInput.value.trim());
    this.reviewAiRefreshButton.hidden = !isSuggest;
    this.reviewAiRefreshButton.disabled = this.reviewAiSuggestLoading || !hasKey;
    this.reviewAiRefreshButton.classList.toggle("is-loading", this.reviewAiSuggestLoading);
    const matchesPage = this.isCurrentPageMatchingRecordItem(this.recordItem);
    this.reviewAiContextBar.hidden = !hasKey;
    if (hasKey) {
      this.reviewAiQuickCommentsToggle.checked = config.includePageComments;
      this.reviewAiQuickPageTextToggle.checked = config.includePageText;
      this.reviewAiQuickLimitButton.textContent = `上限 ${config.maxPageContextChars} 字`;
      this.reviewAiContextHint.hidden = matchesPage;
    }
    this.reviewAiUndoBar.hidden = this.reviewAiUndoValue === null;
    this.reviewAiPolishControls.hidden = isSuggest || !hasKey;
    if (!isSuggest) {
      this.reviewAiPolishRunButton.disabled =
        this.reviewAiPolishLoading || !hasDraft || !hasKey || this.reviewInput.disabled;
      this.reviewAiPolishRunButton.classList.toggle("is-loading", this.reviewAiPolishLoading);
      const runLabel = this.reviewAiPolishRunButton.querySelector("span");
      if (runLabel) {
        runLabel.textContent = this.reviewAiPolishLoading ? "润色中…" : "润色";
      }
      this.syncReviewAiTweakChips();
    }

    this.reviewAiBody.replaceChildren();

    if (!hasKey) {
      this.reviewAiBody.append(
        element("div", { className: "scout-ai-review-empty" }, [
          element("p", {
            text: "尚未填写 DeepSeek API Key。配置仅保存在本机浏览器/扩展存储中，不会上传到 GitHub。",
          }),
          element(
            "button",
            {
              className: "scout-ai-review-btn scout-ai-review-btn-primary",
              attrs: { type: "button" },
              on: { click: () => this.openSettings({ focus: "apiKey" }) },
            },
            [icon(KeyRound), element("span", { text: "去填写 API Key" })],
          ),
        ]),
      );
      return;
    }

    if (isSuggest) {
      if (this.reviewAiSuggestLoading) {
        this.reviewAiBody.append(
          element("div", {
            className: "scout-ai-review-status",
            text: "正在结合作品信息生成简短参考评价…",
          }),
        );
        return;
      }
      if (this.reviewAiSuggestError) {
        this.reviewAiBody.append(
          element("div", { className: "scout-ai-review-empty is-error" }, [
            element("p", { text: this.reviewAiSuggestError }),
            element("button", {
              className: "scout-ai-review-btn",
              text: "重试",
              attrs: { type: "button" },
              on: { click: () => this.loadReviewAiSuggestions({ force: true }) },
            }),
          ]),
        );
        return;
      }
      const data =
        this.reviewAiItemId === this.recordItem?.id ? this.reviewAiSuggestData : null;
      if (!data?.suggestions?.length) {
        this.reviewAiBody.append(
          element("div", { className: "scout-ai-review-empty" }, [
            element("p", {
              text: "根据作品进度、评分与词盘信息，快速生成几条简短参考评价。",
            }),
            element(
              "button",
              {
                className: "scout-ai-review-btn scout-ai-review-btn-primary",
                attrs: { type: "button" },
                on: { click: () => this.loadReviewAiSuggestions({ force: false }) },
              },
              [icon(Sparkles), element("span", { text: "生成参考评价" })],
            ),
          ]),
        );
        return;
      }
      if (config.showSummary && data.summary) {
        const copySummaryBtn = element(
          "button",
          {
            className: "scout-ai-review-btn scout-ai-review-btn-ghost",
            attrs: { type: "button" },
            on: {
              click: () =>
                this.copyAiReviewText(data.summary, copySummaryBtn, "已复制一句话看点"),
            },
          },
          [icon(Copy), element("span", { text: "复制" })],
        );
        this.reviewAiBody.append(
          element("div", { className: "scout-ai-review-summary" }, [
            element("div", { className: "scout-ai-review-summary-copy" }, [
              element("span", { className: "scout-ai-review-summary-label", text: "看点" }),
              element("span", { text: data.summary }),
            ]),
            copySummaryBtn,
          ]),
        );
      }
      const list = element(
        "div",
        { className: "scout-ai-review-list" },
        data.suggestions.map((entry) =>
          this.buildReviewAiCard({
            tag: entry.angle,
            text: entry.text,
            allowAppend: hasDraft,
            primaryLabel: hasDraft ? "替换" : "填入",
          }),
        ),
      );
      this.reviewAiBody.append(list);
      const lengthLabel =
        REVIEW_AI_LENGTH_OPTIONS.find((item) => item.id === config.length)?.label ?? "";
      const contextSummary = this.formatReviewAiContextMeta(
        this.reviewAiSuggestContextMeta,
        config,
        { matchesPage, isSuggest: true },
      );
      this.reviewAiBody.append(
        element("div", {
          className: "scout-ai-review-meta",
          text: [
            this.reviewAiSuggestFromCache ? "来自本机 7 天缓存" : "刚刚生成",
            lengthLabel,
            contextSummary,
          ]
            .filter(Boolean)
            .join(" · "),
        }),
      );
      return;
    }

    if (this.reviewAiPolishLoading) {
      this.reviewAiBody.append(
        element("div", {
          className: "scout-ai-review-status",
          text: "正在忠实原意润色短评…",
        }),
      );
      return;
    }
    if (this.reviewAiPolishError) {
      this.reviewAiBody.append(
        element("div", { className: "scout-ai-review-empty is-error" }, [
          element("p", { text: this.reviewAiPolishError }),
          element("button", {
            className: "scout-ai-review-btn",
            text: "重试",
            attrs: { type: "button" },
            on: { click: () => this.runReviewAiPolish() },
          }),
        ]),
      );
      return;
    }
    const polishData =
      this.reviewAiItemId === this.recordItem?.id ? this.reviewAiPolishData : null;
    if (!polishData?.revisions?.length) {
      this.reviewAiBody.append(
        element("div", {
          className: "scout-ai-review-status",
          text: hasDraft
            ? "点击「润色」优化当前短评，可选填微调方向。"
            : "先在上方短评框写几句想法，或切到「参考评价」挑一条起步。",
        }),
      );
      return;
    }
    this.reviewAiBody.append(
      element(
        "div",
        { className: "scout-ai-review-list" },
        polishData.revisions.map((revision) =>
          this.buildReviewAiCard({
            tag: revision.label,
            note: revision.note,
            text: revision.text,
            allowAppend: false,
            primaryLabel: "替换",
          }),
        ),
      ),
    );
    const polishContextSummary = this.formatReviewAiContextMeta(
      this.reviewAiPolishContextMeta,
      config,
      { matchesPage, isSuggest: false },
    );
    if (polishContextSummary) {
      this.reviewAiBody.append(
        element("div", {
          className: "scout-ai-review-meta",
          text: polishContextSummary,
        }),
      );
    }
  }

  openCoverViewer() {
    if (!this.currentCoverUrl) {
      return;
    }
    this.coverViewerImage.src = this.currentCoverUrl;
    this.coverViewerTitle.textContent = this.recordItem
      ? itemDisplayTitle(this.recordItem)
      : "";
    this.coverViewer.hidden = false;
    this.coverViewer.querySelector("button")?.focus({ preventScroll: true });
  }

  closeCoverViewer() {
    this.coverViewer.hidden = true;
    this.coverViewerImage.removeAttribute("src");
    this.coverFrame.focus({ preventScroll: true });
  }

  syncRecordRating() {
    for (const ratingButton of this.ratingButtons) {
      const selected =
        Number(ratingButton.dataset.rating) === this.recordRating;
      ratingButton.classList.toggle("is-selected", selected);
      ratingButton.setAttribute("aria-checked", selected ? "true" : "false");
    }
    this.recordRatingValue.textContent = this.recordRating
      ? `${this.recordRating} / 10`
      : "未评分";
  }

  renderPersonalRecord(item) {
    const recordStoreReady = Boolean(this.personalRecordStore);
    const itemChanged = this.recordItem?.id !== item?.id;
    if (itemChanged) {
      if (this.recordDirty) {
        this.persistRecognitionDraft({ silent: true });
      }
      clearTimeout(this.draftSaveTimer);
      this.draftSaveTimer = null;
      this.recordLoadRequestId += 1;
      this.clearDuplicateWarning();
      this.clearDeleteArchivedConfirm();
      this.recordItem = item ?? null;
      const watchingSeed =
        this.pendingWatchingSeed &&
        item?.id &&
        (this.pendingWatchingSeed.itemId === item.id ||
          watchingRecordMatchesItem(this.pendingWatchingSeed, item.id, item))
          ? this.pendingWatchingSeed
          : null;
      this.pendingWatchingSeed = null;
      this.recordRemoteRecord = watchingSeed
        ? {
            id: String(watchingSeed.id),
            record: watchingSeed,
            path: WATCHING_JSONL_PATH,
            htmlUrl: "",
            source: WATCH_MODES.WATCHING,
          }
        : null;
      this.setRecordRemoteLink(this.recordRemoteRecord);
      const cachedDraft = item?.id
        ? this.recognitionCache?.get(this.activeRecognitionDraftPageUrl())
        : null;
      const matchingDraft =
        watchingSeed?.draft ??
        (cachedDraft?.item?.id === item?.id ? cachedDraft : null);
      const storedRecord = item?.id
        ? this.personalRecordStore?.get(item.id)
        : null;
      const hasUnsyncedStored = Boolean(
        storedRecord &&
          storedRecord.syncedFromRemote !== true &&
          hasRecordContent(storedRecord),
      );
      const record = matchingDraft
        ? matchingDraft
        : watchingSeed
          ? hasUnsyncedStored
            ? {
                ...storedRecord,
                mode: normalizeWatchMode(storedRecord.mode, WATCH_MODES.WATCHING),
                watchedEpisode:
                  sanitizeWatchedEpisode(storedRecord.watchedEpisode, null) ??
                  sanitizeWatchedEpisode(watchingSeed.watchedEpisode, null),
                remoteSource: WATCH_MODES.WATCHING,
              }
            : {
                rating: hasNumericRating(watchingSeed)
                  ? Number(watchingSeed.rating)
                  : null,
                review: String(watchingSeed.review ?? ""),
                mode: WATCH_MODES.WATCHING,
                modeSource: "remote",
                watchedEpisode: sanitizeWatchedEpisode(
                  watchingSeed.watchedEpisode,
                  null,
                ),
                remoteSource: WATCH_MODES.WATCHING,
                syncedFromRemote: true,
              }
          : storedRecord;
      const inferred = this.inferRecordWatchMode(item);
      this.recordRemoteSource = watchingSeed
        ? WATCH_MODES.WATCHING
        : normalizeWatchMode(record?.remoteSource, null);
      if (this.recordRemoteSource === WATCH_MODES.ARCHIVED) {
        this.recordMode = WATCH_MODES.ARCHIVED;
        this.recordModeSource = "remote";
      } else if (normalizeWatchMode(record?.mode, null)) {
        this.recordMode = record.mode;
        this.recordModeSource =
          record.modeSource || (this.recordRemoteSource ? "remote" : "manual");
      } else if (this.recordRemoteSource === WATCH_MODES.WATCHING) {
        this.recordMode = WATCH_MODES.WATCHING;
        this.recordModeSource = "remote";
      } else {
        this.recordMode = inferred.mode;
        this.recordModeSource = "auto";
      }
      this.recordWatchedEpisode = sanitizeWatchedEpisode(
        record?.watchedEpisode ?? watchingSeed?.watchedEpisode,
        null,
      );
      this.episodePickerOpen = false;
      this.episodePickerPage = episodePageForValue(this.recordWatchedEpisode);
      this.seedRecordTotalEpisodes(item);
      this.recordRating = record?.rating ?? null;
      this.recordDirty = false;
      this.reviewInput.value = record?.review ?? "";
      this.resetReviewLexicon({ close: !item });
      this.resetReviewAi({ close: !item });
      this.renderRecordReview();
      if (this.reviewLexiconOpen && item) {
        this.loadReviewLexicon();
      }
      this.setRecordStatus(
        matchingDraft
          ? watchingSeed
            ? "已载入在追草稿"
            : this.recognitionDraftCrossPage
              ? "已载入最近未提交草稿"
              : "已恢复本机未同步草稿"
          : watchingSeed
            ? hasUnsyncedStored
              ? "已载入在追草稿"
              : "正在追 · 已载入追番记录"
            : hasRecordContent(record) ||
                this.recordRemoteSource === WATCH_MODES.WATCHING
              ? this.recordRemoteSource === WATCH_MODES.WATCHING
                ? "已载入缓存的在追记录"
                : "已载入本地草稿"
              : "尚未填写",
        matchingDraft || (watchingSeed && hasUnsyncedStored) ? "warning" : "",
      );
      const skipDraftCache =
        this.recordRemoteSource === WATCH_MODES.ARCHIVED ||
        this.selectedResult?.matchedBy?.includes("watching-shelf") ||
        (Boolean(record?.syncedFromRemote) && !this.recordDirty);
      if (item?.id && !matchingDraft && !skipDraftCache) {
        this.recognitionCache?.save(
          this.activeRecognitionDraftPageUrl(),
          {
            item,
            selectedResult:
              this.selectedResult?.item?.id === item.id
                ? this.selectedResult
                : null,
            recognitionResult: this.currentResult,
            rating: record?.rating ?? null,
            review: record?.review ?? "",
            mode: this.recordMode,
            modeSource: this.recordModeSource,
            watchedEpisode: this.recordWatchedEpisode,
            remoteSource: this.recordRemoteSource,
          },
        );
      }
    }

    const enabled = Boolean(item?.id && recordStoreReady);
    const displayTitle = itemDisplayTitle(item);
    this.recordSection.hidden = !enabled;
    this.recordItemLabel.textContent = displayTitle || "先选定一个候选";
    this.recordItemLabel.title = displayTitle;
    if (this.currentCoverUrl) {
      this.coverImage.alt = displayTitle ? `${displayTitle} 封面` : "番剧封面";
      this.coverFrame.setAttribute(
        "aria-label",
        `${displayTitle || "番剧"}封面大图`,
      );
    }
    this.syncRecordRating();
    this.syncRecordWatchState();
    this.syncRecordGithubState();
    if (itemChanged && enabled) {
      if (this.githubRecordConfig(this.settingsStore.get())) {
        this.loadRemoteRecordForCurrentItem();
      } else {
        this.syncReviewAiCachePreview();
        const settings = this.settingsStore.get();
        const aiConfig = this.getAiReviewConfig(settings);
        if (
          this.reviewAiOpen &&
          this.reviewAiMode === REVIEW_AI_MODES.SUGGEST &&
          aiConfig.autoGenerateOnOpen &&
          !this.reviewAiSuggestData &&
          isAiReviewReady(settings)
        ) {
          this.loadReviewAiSuggestions({ force: false });
        } else {
          this.scheduleAutoSummarizeReview();
        }
      }
    }
  }

  setRecordRemoteLink(remoteRecord) {
    if (!this.recordRemoteLink) {
      return;
    }
    let href = String(remoteRecord?.htmlUrl ?? "");
    if (!href && remoteRecord?.id) {
      try {
        const repository = parseGithubRepository(
          this.settingsStore.get().github.repositoryUrl,
        );
        const branch = (
          this.settingsStore.get().github.branch || "main"
        )
          .split("/")
          .map(encodeURIComponent)
          .join("/");
        const fallbackPath =
          remoteRecord?.source === WATCH_MODES.WATCHING ||
          remoteRecord?.path === WATCHING_JSONL_PATH
            ? WATCHING_JSONL_PATH
            : ANIME_JSONL_PATH;
        href = `${repository.webUrl}/blob/${branch}/${fallbackPath}`;
      } catch {
        href = "";
      }
    }
    this.recordRemoteLink.hidden = !href;
    if (href) {
      this.recordRemoteLink.href = href;
      this.recordRemoteLink.title = remoteRecord?.path
        ? `${remoteRecord.path} · ${remoteRecord.sha ?? ""}`.trim()
        : "查看 GitHub 记录";
    } else {
      this.recordRemoteLink.setAttribute("href", "#");
      this.recordRemoteLink.removeAttribute("title");
    }
    this.syncRecordRemoteBar();
  }

  syncRecordRemoteBar() {
    if (!this.recordRemoteBar) {
      return;
    }
    const linkHidden = !this.recordRemoteLink || this.recordRemoteLink.hidden;
    const deleteHidden =
      !this.deleteArchivedButton || this.deleteArchivedButton.hidden;
    this.recordRemoteBar.hidden = linkHidden && deleteHidden;
  }

  syncRecordGithubState() {
    if (!this.saveRecordButtonTextNode) {
      return;
    }
    const settings = this.settingsStore.get();
    const configured = Boolean(this.githubRecordConfig(settings));
    const writable =
      configured && Boolean(String(settings.github.token ?? "").trim());
    const enabled = Boolean(this.recordItem?.id && this.personalRecordStore);
    const lockedArchived = this.isLockedArchived();
    const knownWatching = this.isKnownWatching();
    const isWatching = !lockedArchived && this.recordMode === WATCH_MODES.WATCHING;
    if (!writable) {
      this.saveRecordButtonTextNode.textContent = "保存草稿";
    } else if (isWatching) {
      this.saveRecordButtonTextNode.textContent = knownWatching
        ? "更新追番进度"
        : "加入正在追";
    } else if (knownWatching) {
      this.saveRecordButtonTextNode.textContent = "归档到已评分";
    } else {
      this.saveRecordButtonTextNode.textContent = "同步到 GitHub";
    }
    this.reviewInput.disabled = !enabled || this.recordSaving;
    if (this.reviewLexiconToggle) {
      this.reviewLexiconToggle.disabled = !enabled || this.recordSaving || !this.recordItem;
    }
    if (this.reviewAiToggle) {
      this.reviewAiToggle.disabled = !enabled || this.recordSaving || !this.recordItem;
      this.renderReviewAiToggleState();
    }
    this.saveRecordButton.disabled = !enabled || this.recordSaving;
    if (this.markCompletedButton) {
      const showDirectComplete = Boolean(enabled && knownWatching && isWatching);
      this.markCompletedButton.hidden = !showDirectComplete;
      this.markCompletedButton.disabled = !showDirectComplete || this.recordSaving;
    }
    if (this.clearRecordButton) {
      this.clearRecordButton.disabled = !enabled || this.recordSaving;
    }
    if (this.modeArchivedButton) {
      this.modeArchivedButton.disabled = !enabled || this.recordSaving;
    }
    if (this.modeWatchingButton) {
      this.modeWatchingButton.disabled =
        !enabled || this.recordSaving || lockedArchived;
      this.modeWatchingButton.title = lockedArchived
        ? "该番剧已在已评分档案库中，无法加入正在追"
        : "";
    }
    if (this.episodeInput) {
      this.episodeInput.disabled = !enabled || this.recordSaving;
      this.episodeDecButton.disabled =
        !enabled ||
        this.recordSaving ||
        (this.recordWatchedEpisode !== null && this.recordWatchedEpisode <= 0);
      this.renderEpisodePicker();
    }
    for (const ratingButton of this.ratingButtons) {
      ratingButton.disabled = !enabled || this.recordSaving;
    }
    if (this.cancelDuplicateButton) {
      this.cancelDuplicateButton.disabled = this.recordSaving;
    }
    if (this.confirmDuplicateButton) {
      this.confirmDuplicateButton.disabled = this.recordSaving;
    }
    if (this.replaceDuplicateButton) {
      this.replaceDuplicateButton.disabled =
        this.recordSaving || this.duplicateWarning?.dataset?.kind !== "existing";
    }
    const canDeleteArchived = Boolean(
      enabled &&
        writable &&
        this.currentArchivedRecordId() &&
        typeof this.githubRecords?.deleteRecord === "function",
    );
    if (this.deleteArchivedButton) {
      this.deleteArchivedButton.hidden = !canDeleteArchived;
      this.deleteArchivedButton.disabled =
        !canDeleteArchived || this.recordSaving;
    }
    if (!canDeleteArchived && !this.recordDeleting) {
      this.clearDeleteArchivedConfirm();
    }
    if (this.cancelDeleteButton) {
      this.cancelDeleteButton.disabled = this.recordSaving;
    }
    if (this.confirmDeleteButton) {
      this.confirmDeleteButton.disabled =
        this.recordSaving || !canDeleteArchived;
    }
    this.syncRecordRemoteBar();
    if (writable && knownWatching && isWatching) {
      this.recordNote.textContent =
        "在追记录会写入 data/watching.jsonl；看完后可直接点「标记为已看完」，一次提交移出正在追并加入已看完。";
    } else if (writable && isWatching) {
      this.recordNote.textContent =
        "在追记录（含评分与追到集数）会写入 data/watching.jsonl，不影响已评分档案。";
    } else if (writable && knownWatching) {
      this.recordNote.textContent =
        "点击归档会把当前评分与短评写入 data/anime.jsonl，并自动移出正在追列表。";
    } else if (canDeleteArchived) {
      this.recordNote.textContent =
        "修改后点击同步可更新 GitHub 档案；如需移除，可点击下方“删除已评分档案”（提交时自动备份）。";
    } else if (writable) {
      this.recordNote.textContent =
        "评分和短评会自动缓存到本机；点击同步后才会写入 GitHub，失败时缓存保留。";
    } else if (configured) {
      this.recordNote.textContent =
        "评分和短评会自动缓存到本机。仓库已配置但缺少 Token，请在扩展设置中补充。";
    } else {
      this.recordNote.textContent =
        "评分和短评会自动缓存到本机；在扩展设置中连接 GitHub 后可同步。";
    }
  }

  applyRemoteRecord(record, source = WATCH_MODES.ARCHIVED) {
    const normalizedSource = normalizeWatchMode(source, WATCH_MODES.ARCHIVED);
    const rating = Number(record?.rating);
    this.recordRating =
      record?.rating !== null &&
      record?.rating !== undefined &&
      record?.rating !== "" &&
      Number.isFinite(rating) &&
      rating >= 0 &&
      rating <= 10
        ? Math.round(rating * 10) / 10
        : null;
    this.recordRemoteSource = normalizedSource;
    this.recordMode = normalizedSource;
    this.recordModeSource = "remote";
    this.recordWatchedEpisode =
      normalizedSource === WATCH_MODES.WATCHING
        ? sanitizeWatchedEpisode(record?.watchedEpisode, null)
        : null;
    this.reviewInput.value = String(record?.review ?? "");
    this.reviewAiUndoValue = null;
    this.renderRecordReview();
    this.syncReviewAiCachePreview();
    this.recordDirty = false;
    clearTimeout(this.draftSaveTimer);
    this.draftSaveTimer = null;
    const keepWatchingDraft =
      normalizedSource === WATCH_MODES.WATCHING &&
      !this.selectedResult?.matchedBy?.includes("watching-shelf") &&
      Boolean(this.recordItem?.id);
    if (keepWatchingDraft) {
      this.recognitionCache?.save(this.activeRecognitionDraftPageUrl(), {
        item: this.recordItem,
        selectedResult:
          this.selectedResult?.item?.id === this.recordItem.id
            ? this.selectedResult
            : null,
        recognitionResult: this.currentResult,
        rating: this.recordRating,
        review: this.reviewInput.value,
        mode: WATCH_MODES.WATCHING,
        modeSource: "remote",
        watchedEpisode: this.recordWatchedEpisode,
        remoteSource: WATCH_MODES.WATCHING,
        syncedFromRemote: true,
        updatedAt: record?.updatedAt,
      });
    } else {
      this.recognitionCache?.clear(this.activeRecognitionDraftPageUrl());
      if (this.recordItem?.id) {
        this.recognitionCache?.clearItem(this.recordItem.id);
      }
      if (record?.id && record.id !== this.recordItem?.id) {
        this.recognitionCache?.clearItem(record.id);
      }
      this.recognitionDraftPageUrl = null;
      this.recognitionDraftCrossPage = false;
    }
    this.syncRecordRating();
    this.syncRecordWatchState();
    this.personalRecordStore?.save(
      this.recordItem.id,
      {
        rating: this.recordRating,
        review: this.reviewInput.value,
        mode: normalizedSource,
        modeSource: "remote",
        watchedEpisode: this.recordWatchedEpisode,
        remoteSource: normalizedSource,
        syncedFromRemote: true,
        updatedAt: record?.updatedAt,
      },
      { preserveUpdatedAt: true },
    );
  }

  async loadRemoteRecordForCurrentItem() {
    const item = this.recordItem;
    const settings = this.settingsStore.get();
    if (
      !item?.id ||
      !this.githubRecords ||
      !this.githubRecordConfig(settings)
    ) {
      this.recordRemoteRecord = null;
      this.setRecordRemoteLink(null);
      this.syncRecordGithubState();
      return;
    }

    const requestId = ++this.recordLoadRequestId;
    this.recordRemoteLoadInFlight = true;
    const selectedResult =
      this.selectedResult?.item?.id === item.id ? this.selectedResult : null;
    this.setRecordStatus("本地草稿已载入 · 正在读取 GitHub", "progress");
    try {
      const remote = await this.githubRecords.loadForItem(
        item,
        selectedResult,
      );
      if (requestId !== this.recordLoadRequestId || this.recordItem?.id !== item.id) {
        return;
      }
      this.recordRemoteRecord = remote;
      this.setRecordRemoteLink(remote);
      if (!remote) {
        const local = this.personalRecordStore?.get(item.id);
        const previousRemoteSource =
          normalizeWatchMode(local?.remoteSource, null) ||
          this.recordRemoteSource;
        this.recordRemoteSource = null;
        this.clearDeleteArchivedConfirm();
        if (!this.recordDirty && local?.syncedFromRemote) {
          this.resetRecordAfterRemoteRemoval(item);
          this.setRecordStatus(
            previousRemoteSource === WATCH_MODES.ARCHIVED
              ? "远端已评分档案已删除 · 已清理本地缓存"
              : "远端记录已移除 · 已清理本地缓存",
            "warning",
          );
          return;
        }
        if (previousRemoteSource && hasRecordContent(local)) {
          this.personalRecordStore?.save(
            item.id,
            {
              ...local,
              mode:
                local.modeSource === "remote"
                  ? this.recordInferredMode
                  : local.mode,
              modeSource:
                local.modeSource === "remote" ? "auto" : local.modeSource,
              remoteSource: null,
              syncedFromRemote: false,
            },
            { preserveUpdatedAt: true },
          );
        }
        if (this.recordModeSource === "remote") {
          this.recordMode = this.recordInferredMode;
          this.recordModeSource = "auto";
        }
        this.setRecordStatus(
          hasRecordContent(local)
            ? previousRemoteSource === WATCH_MODES.ARCHIVED
              ? "已载入本地草稿 · 远端档案已不存在"
              : "已载入本地草稿 · GitHub 尚无记录"
            : "尚未填写 · GitHub 尚无记录",
          "warning",
        );
        return;
      }

      const remoteSource = normalizeWatchMode(
        remote.source,
        remote.path === WATCHING_JSONL_PATH
          ? WATCH_MODES.WATCHING
          : WATCH_MODES.ARCHIVED,
      );
      this.recordRemoteSource = remoteSource;
      if (remoteSource === WATCH_MODES.ARCHIVED) {
        this.recordMode = WATCH_MODES.ARCHIVED;
        this.recordModeSource = "remote";
      }

      const local = this.personalRecordStore?.get(item.id);
      if (this.recordDirty) {
        this.setRecordStatus(
          remoteSource === WATCH_MODES.WATCHING
            ? "仓库中正在追 · 当前编辑尚未覆盖"
            : "GitHub 记录已载入，当前编辑尚未覆盖",
          "warning",
        );
        return;
      }
      const remoteMatchesLocal = matchesRemoteRecordContent(
        local,
        remote.record,
        remoteSource,
      );
      if (
        !hasRecordContent(local) ||
        remoteMatchesLocal ||
        recordTimestamp(remote.record) >= recordTimestamp(local)
      ) {
        const wasAutoRestored = this.autoRestoredDraft;
        this.applyRemoteRecord(remote.record, remoteSource);
        if (wasAutoRestored && remoteSource === WATCH_MODES.ARCHIVED) {
          this.resetToIdleView();
          if (!this.restoreCachedRecognition({ requirePendingContent: true })) {
            if (this.watchingOverviewRecords.length > 0) {
              this.showWatchingOverview(this.watchingOverviewRecords);
            } else {
              this.restoreCachedRecognition();
            }
          }
          this.showToast("该番剧已在档案库中，已清理旧草稿");
          return;
        }
        const updatedAt = formatRecordTime(remote.record?.updatedAt);
        this.setRecordStatus(
          remoteSource === WATCH_MODES.WATCHING
            ? updatedAt
              ? `已载入在追记录 · ${updatedAt}`
              : "已载入在追记录"
            : updatedAt
              ? `已从 GitHub 载入 · ${updatedAt}`
              : "已从 GitHub 载入",
          "success",
        );
      } else {
        this.setRecordStatus(
          remoteSource === WATCH_MODES.WATCHING
            ? "本地草稿较新 · 可更新追番或直接归档"
            : "本地草稿较新 · 保存时将同步到 GitHub",
          "warning",
        );
      }
    } catch (error) {
      if (requestId !== this.recordLoadRequestId || this.recordItem?.id !== item.id) {
        return;
      }
      const local = this.personalRecordStore?.get(item.id);
      this.setRecordStatus(
        hasRecordContent(local)
          ? "本地草稿可用 · GitHub 读取失败"
          : "尚未填写 · GitHub 读取失败",
        "error",
      );
      this.showToast(
        hasRecordContent(local)
          ? `无法读取远端记录。本地草稿仍然保留。\n${toErrorMessage(error)}`
          : `无法读取远端记录。\n${toErrorMessage(error)}`,
        {
          tone: "error",
          title: "GitHub 读取失败",
        },
      );
    } finally {
      if (requestId === this.recordLoadRequestId) {
        this.recordRemoteLoadInFlight = false;
      }
      this.syncRecordWatchState();
      this.syncRecordGithubState();
      if (requestId === this.recordLoadRequestId && this.recordItem?.id === item.id) {
        this.syncReviewAiCachePreview();
        const latestSettings = this.settingsStore.get();
        const aiConfig = this.getAiReviewConfig(latestSettings);
        if (
          this.reviewAiOpen &&
          this.reviewAiMode === REVIEW_AI_MODES.SUGGEST &&
          aiConfig.autoGenerateOnOpen &&
          !this.reviewAiSuggestData &&
          !this.reviewAiSuggestLoading &&
          isAiReviewReady(latestSettings)
        ) {
          this.loadReviewAiSuggestions({ force: false });
        } else {
          this.scheduleAutoSummarizeReview();
        }
      }
    }
  }

  async savePersonalRecord(options = {}) {
    if (!this.recordItem?.id || !this.personalRecordStore) {
      return;
    }
    if (this.recordSaving) {
      return;
    }
    clearTimeout(this.draftSaveTimer);
    this.draftSaveTimer = null;
    this.clearDeleteArchivedConfirm();
    const item = this.recordItem;
    const selectedResult =
      this.selectedResult?.item?.id === item.id ? this.selectedResult : null;
    const lockedArchived = this.isLockedArchived();
    const targetMode =
      options.forceArchive || lockedArchived
        ? WATCH_MODES.ARCHIVED
        : this.recordMode;
    let watchedEpisode = this.recordWatchedEpisode;
    if (targetMode === WATCH_MODES.WATCHING) {
      try {
        watchedEpisode = parseWatchedEpisodeInput(this.episodeInput?.value);
      } catch (error) {
        this.setRecordStatus(toErrorMessage(error), "error");
        this.episodePickerOpen = true;
        this.renderEpisodePicker();
        this.episodeInput?.setAttribute("aria-invalid", "true");
        this.episodeInput?.focus();
        this.showToast(toErrorMessage(error), {
          tone: "error",
          title: "集数格式有误",
        });
        return;
      }
      this.recordWatchedEpisode = watchedEpisode;
    }
    const archiveFromWatching = Boolean(
      targetMode === WATCH_MODES.ARCHIVED &&
        (options.forceArchive || this.isKnownWatching()),
    );
    const watchingRecordId = archiveFromWatching
      ? this.currentWatchingRecordId()
      : null;
    const rating = this.recordRating;
    const review = this.reviewInput.value;
    await this.resolveItemCover(item);
    this.recordLoadRequestId += 1;
    const draftPayload = {
      rating,
      review,
      mode: targetMode,
      modeSource: this.recordModeSource,
      watchedEpisode:
        targetMode === WATCH_MODES.WATCHING
          ? watchedEpisode
          : this.recordWatchedEpisode,
      remoteSource: this.effectiveRemoteSource(),
      syncedFromRemote: false,
    };
    const saved = this.personalRecordStore.save(item.id, draftPayload);
    if (!saved) {
      this.setRecordStatus("本机草稿保存失败", "error");
      this.showToast("无法写入浏览器本机存储，请检查脚本存储权限。", {
        tone: "error",
        title: "草稿保存失败",
      });
      return;
    }
    this.recordDirty = false;
    this.recognitionCache?.save(this.activeRecognitionDraftPageUrl(), {
      item,
      selectedResult,
      recognitionResult: this.currentResult,
      ...draftPayload,
      updatedAt: saved.updatedAt,
    });
    const savedAt = new Date(
      saved.updatedAt,
    ).toLocaleString("zh-CN", {
      hour: "2-digit",
      minute: "2-digit",
    });
    this.setRecordStatus(`本地草稿已保存 · ${savedAt}`, "warning");
    this.saveRecordButton.classList.add("is-confirmed");
    setTimeout(
      () => this.saveRecordButton.classList.remove("is-confirmed"),
      500,
    );

    const settings = this.settingsStore.get();
    const writable =
      this.githubRecordConfig(settings) &&
      Boolean(String(settings.github.token ?? "").trim());
    if (!writable || !this.githubRecords) {
      this.syncRecordWatchState();
      this.syncRecordGithubState();
      this.showToast(
        targetMode === WATCH_MODES.WATCHING
          ? "追番进度与评分已保存为本地草稿，刷新页面后仍可恢复。"
          : archiveFromWatching
            ? "已切换为归档草稿，配置 GitHub Token 后即可完成归档。"
            : "评分与短评已保存为本地草稿，刷新页面后仍可恢复。",
        {
          tone: "success",
          title: "草稿已保存",
        },
      );
      return;
    }

    const saveRequest = {
      item,
      selectedResult,
      aiResult: this.currentResult?.aiResult ?? null,
      rating,
      review,
      mode: targetMode,
      watchedEpisode:
        targetMode === WATCH_MODES.WATCHING ? watchedEpisode : null,
      archiveFromWatching,
      watchingRecordId,
    };
    this.pendingGithubSave = saveRequest;
    await this.syncGithubRecord(saveRequest);
  }

  async syncGithubRecord(saveRequest, options = {}) {
    if (!saveRequest || !this.githubRecords) {
      return;
    }
    let latestProgress = null;
    const reportProgress = (progress) => {
      latestProgress = progress;
      const message = String(progress?.message ?? "").trim();
      const percent = Number(progress?.percent);
      const percentLabel = Number.isFinite(percent) ? ` · ${percent}%` : "";
      const retrying = progress?.phase === "retry";
      this.saveRecordButtonTextNode.textContent = retrying
        ? "自动重试"
        : "正在同步";
      this.setRecordStatus(
        `本地草稿已保存 · ${message || "正在同步到 GitHub"}${percentLabel}`,
        retrying ? "warning" : "progress",
      );
      this.showToast(
        `${message || "正在同步到 GitHub"}${percentLabel}`,
        {
          tone: retrying ? "warning" : "progress",
          title: retrying ? "正在自动重试" : "正在同步到 GitHub",
          duration: 0,
        },
      );
    };
    this.recordSaving = true;
    this.syncRecordGithubState();
    this.saveRecordButton.classList.add("is-loading");
    this.saveRecordButtonTextNode.textContent = "正在同步";
    this.setRecordStatus(
      options.replaceExisting
        ? "本地草稿已保存 · 正在替换仓库中的评分与短评"
        : options.allowDuplicates
          ? "本地草稿已保存 · 已确认仍要添加，正在同步"
          : "本地草稿已保存 · 正在同步到 GitHub",
      "progress",
    );
    const isWatchingSave = saveRequest.mode === WATCH_MODES.WATCHING;
    const isArchiveSave = Boolean(
      !isWatchingSave && saveRequest.archiveFromWatching,
    );
    try {
      const remote = isWatchingSave
        ? await this.githubRecords.saveWatchingRecord({
            item: saveRequest.item,
            selectedResult: saveRequest.selectedResult,
            aiResult: saveRequest.aiResult,
            rating: saveRequest.rating,
            review: saveRequest.review,
            watchedEpisode: saveRequest.watchedEpisode,
            onProgress: reportProgress,
          })
        : isArchiveSave && typeof this.githubRecords.archiveWatchingRecord === "function"
          ? await this.githubRecords.archiveWatchingRecord({
              item: saveRequest.item,
              selectedResult: saveRequest.selectedResult,
              aiResult: saveRequest.aiResult,
              rating: saveRequest.rating,
              review: saveRequest.review,
              watchingRecordId: saveRequest.watchingRecordId,
              allowDuplicates: Boolean(options.allowDuplicates),
              replaceExisting: Boolean(options.replaceExisting),
              onProgress: reportProgress,
            })
          : await this.githubRecords.saveRecord({
              item: saveRequest.item,
              selectedResult: saveRequest.selectedResult,
              aiResult: saveRequest.aiResult,
              rating: saveRequest.rating,
              review: saveRequest.review,
              archiveFromWatching: isArchiveSave,
              watchingRecordId: saveRequest.watchingRecordId,
              allowDuplicates: Boolean(options.allowDuplicates),
              replaceExisting: Boolean(options.replaceExisting),
              onProgress: reportProgress,
            });
      const resolvedSource = isWatchingSave
        ? WATCH_MODES.WATCHING
        : WATCH_MODES.ARCHIVED;
      this.recordRemoteRecord = {
        ...remote,
        source: resolvedSource,
      };
      this.recordRemoteSource = resolvedSource;
      this.recordMode = resolvedSource;
      this.recordModeSource = "remote";
      this.recordWatchedEpisode = isWatchingSave
        ? sanitizeWatchedEpisode(remote.record?.watchedEpisode, null)
        : null;
      this.setRecordRemoteLink(this.recordRemoteRecord);
      this.pendingGithubSave = null;
      this.clearDuplicateWarning();
      clearTimeout(this.draftSaveTimer);
      this.draftSaveTimer = null;
      this.recognitionCache?.clear(this.activeRecognitionDraftPageUrl());
      if (saveRequest.item?.id) {
        this.recognitionCache?.clearItem(saveRequest.item.id);
      }
      this.recognitionDraftPageUrl = null;
      this.recognitionDraftCrossPage = false;
      this.autoRestoredDraft = false;
      if (saveRequest.item?.id) {
        this.personalRecordStore?.save(
          saveRequest.item.id,
          {
            rating: remote.record?.rating ?? saveRequest.rating,
            review: remote.record?.review ?? saveRequest.review,
            mode: isWatchingSave ? WATCH_MODES.WATCHING : WATCH_MODES.ARCHIVED,
            modeSource: "remote",
            watchedEpisode: isWatchingSave ? this.recordWatchedEpisode : null,
            remoteSource: isWatchingSave ? WATCH_MODES.WATCHING : WATCH_MODES.ARCHIVED,
            syncedFromRemote: true,
            updatedAt: remote.record?.updatedAt,
          },
          { preserveUpdatedAt: true },
        );
      }
      if (isWatchingSave) {
        this.upsertWatchingShelfRecord(remote.record);
      } else {
        this.removeWatchingShelfRecord(
          remote.record?.id || saveRequest.item?.id,
          saveRequest.item,
        );
      }
      const syncedAt =
        remote.record?.updatedAt || this.settingsStore.get().github.lastSyncedAt;
      const updatedSettings = this.settingsStore.update({
        github: {
          ...this.settingsStore.get().github,
          lastSyncedAt: syncedAt || new Date().toISOString(),
        },
      });
      this.githubLastSyncedAt = updatedSettings.github.lastSyncedAt;
      const syncedAtLabel = formatRecordTime(this.githubLastSyncedAt);
      const title = itemDisplayTitle(saveRequest.item);
      if (isWatchingSave) {
        const epLabel = formatWatchedEpisode(remote.record?.watchedEpisode);
        this.setRecordStatus(
          `正在追 · ${epLabel} · ${syncedAtLabel}`,
          "success",
        );
        this.showToast(
          `《${title}》${
            remote.updatedExisting ? "追番进度已更新" : "已加入正在追列表"
          }（${epLabel}）。` +
            (syncedAtLabel ? `\n同步时间：${syncedAtLabel}` : ""),
          {
            tone: "success",
            title: remote.updatedExisting ? "进度已更新" : "已加入正在追",
          },
        );
      } else {
        this.setRecordStatus(
          remote.archivedFromWatching
            ? `已归档到已评分 · ${syncedAtLabel}`
            : `已保存到 GitHub · ${syncedAtLabel}`,
          "success",
        );
        const archivedSuffix = remote.archivedFromWatching
          ? "，并已移出正在追列表"
          : "";
        this.showToast(
          `《${title}》的评分与短评${
            remote.replacedExisting
              ? "已替换原记录"
              : remote.appendedDuplicate
                ? "已作为新记录追加"
                : "已写入"
          }到个人数据仓库${archivedSuffix}。` +
            (syncedAtLabel ? `\n同步时间：${syncedAtLabel}` : ""),
          {
            tone: "success",
            title: remote.archivedFromWatching ? "归档成功" : "同步成功",
          },
        );
      }
    } catch (error) {
      if (error instanceof AlreadyArchivedError) {
        const existing = error.existingRecord;
        const lockedRemote = {
          id: String(existing?.id ?? ""),
          record: existing,
          path: ANIME_JSONL_PATH,
          htmlUrl: "",
          source: WATCH_MODES.ARCHIVED,
        };
        this.recordRemoteRecord = lockedRemote;
        this.recordRemoteSource = WATCH_MODES.ARCHIVED;
        this.recordMode = WATCH_MODES.ARCHIVED;
        this.recordModeSource = "remote";
        this.setRecordRemoteLink(lockedRemote);
        this.pendingGithubSave = null;
        this.clearDuplicateWarning();
        this.persistRecognitionDraft({ silent: true });
        this.setRecordStatus("已在档案库中 · 已锁定为追完归档", "warning");
        this.showToast(
          `评分与短评仍保留在本机，已切换为追完归档模式。\n${error.message}`,
          {
            tone: "warning",
            title: "无法重复加入正在追",
            duration: 10000,
          },
        );
        return;
      }
      if (error instanceof DuplicateRecordError) {
        const hasExistingRecord = error.duplicates.some(
          (duplicate) => duplicate.kind === "existing",
        );
        this.pendingGithubSave = {
          ...saveRequest,
          archiveFromWatching: Boolean(
            saveRequest.archiveFromWatching || error.archiveFromWatching,
          ),
          watchingRecordId:
            saveRequest.watchingRecordId || error.watchingRecordId || null,
        };
        this.renderDuplicateWarning(error);
        this.setRecordStatus(
          hasExistingRecord
            ? "本地草稿已保存 · 请选择替换评价或仍然添加"
            : "本地草稿已保存 · 等待确认疑似重复",
          "warning",
        );
        this.showToast(
          hasExistingRecord
            ? "个人仓库中已有这部番剧。默认替换原记录的评分与短评；也可以仍然添加为独立记录。"
            : `${error.message}。请检查下方候选，确认不是同一季度后再同步。`,
          {
            tone: "warning",
            title: hasExistingRecord ? "仓库中已有该番剧" : "需要确认重复项",
          },
        );
        return;
      }
      this.pendingGithubSave = null;
      this.clearDuplicateWarning();
      const lastProgress = String(latestProgress?.message ?? "").trim();
      this.setRecordStatus(
        `本地草稿已保存 · GitHub 同步失败${
          lastProgress ? `（${lastProgress}）` : ""
        }`,
        "error",
      );
      this.showToast(
        `评分与短评仍保留在本机，修正问题后可再次点击同步。\n${toErrorMessage(
          error,
        )}${lastProgress ? `\n最后阶段：${lastProgress}` : ""}`,
        {
          tone: "error",
          title: "GitHub 同步失败",
          duration: 12000,
        },
      );
    } finally {
      this.recordSaving = false;
      this.saveRecordButton.classList.remove("is-loading");
      this.syncRecordWatchState();
      this.syncRecordGithubState();
      if (!this.duplicateWarning.hidden) {
        const hasExistingRecord =
          this.duplicateWarning.dataset.kind === "existing";
        this.cancelDuplicateButton.disabled = false;
        this.confirmDuplicateButton.disabled = false;
        this.replaceDuplicateButton.disabled = !hasExistingRecord;
        if (hasExistingRecord) {
          this.replaceDuplicateButton.focus({ preventScroll: true });
        }
      }
    }
  }

  renderDuplicateWarning(error) {
    this.clearDeleteArchivedConfirm();
    const hasExistingRecord = error.duplicates.some(
      (duplicate) => duplicate.kind === "existing",
    );
    this.duplicateWarningTitle.textContent = hasExistingRecord
      ? "这部番剧已在个人仓库中"
      : "发现疑似重复番剧";
    this.duplicateWarning.dataset.kind = hasExistingRecord
      ? "existing"
      : "similar";
    const archiveNote = this.pendingGithubSave?.archiveFromWatching
      ? " 确认后也会自动移出正在追列表。"
      : "";
    this.duplicateWarningSummary.textContent =
      (hasExistingRecord
        ? `扫描 ${error.scannedCount} 条记录后发现已有记录。“替换评价”会更新原记录的评分与短评，并保留备注等资料；“仍然添加”会新增一条独立记录。`
        : `扫描 ${error.scannedCount} 条记录后发现 ${error.duplicates.length} 条可能重复。` +
          "不同季度属于不同番剧，继续会新增一条独立记录。") + archiveNote;
    this.confirmDuplicateButton.lastChild.textContent = "仍然添加";
    this.replaceDuplicateButton.lastChild.textContent = "替换评价";
    this.replaceDuplicateButton.hidden = !hasExistingRecord;
    this.duplicateWarningList.replaceChildren();
    for (const duplicate of error.duplicates) {
      const season = duplicate.season?.label
        ? ` · ${duplicate.season.label}`
        : "";
      this.duplicateWarningList.append(
        element("div", { className: "scout-duplicate-row" }, [
          element("div", { className: "scout-duplicate-copy" }, [
            element("strong", {
              text: `${duplicate.title || duplicate.id}${season}`,
            }),
            element("span", {
              text: `${duplicate.reason} · ${formatConfidence(
                duplicate.score,
              )}`,
            }),
          ]),
          element("code", { text: duplicate.id }),
        ]),
      );
    }
    this.duplicateWarning.hidden = false;
    this.cancelDuplicateButton.disabled = this.recordSaving;
    this.confirmDuplicateButton.disabled = this.recordSaving;
    this.replaceDuplicateButton.disabled =
      this.recordSaving || !hasExistingRecord;
    this.duplicateWarning.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
    if (hasExistingRecord) {
      this.replaceDuplicateButton.focus({ preventScroll: true });
    }
  }

  clearDuplicateWarning() {
    if (!this.duplicateWarning) {
      return;
    }
    this.pendingGithubSave = null;
    this.duplicateWarning.hidden = true;
    delete this.duplicateWarning.dataset.kind;
    this.duplicateWarningList.replaceChildren();
    this.confirmDuplicateButton.lastChild.textContent = "仍然添加";
    this.replaceDuplicateButton.lastChild.textContent = "替换评价";
    this.replaceDuplicateButton.hidden = true;
    this.replaceDuplicateButton.disabled = false;
  }

  cancelDuplicateSync() {
    this.pendingGithubSave = null;
    this.clearDuplicateWarning();
    this.setRecordStatus(
      "本地草稿已保留 · 已取消 GitHub 同步",
      "warning",
    );
    this.showToast("没有写入 GitHub，评分与短评仍保留在本机。", {
      tone: "warning",
      title: "已取消同步",
    });
  }

  confirmDuplicateSync() {
    const pending = this.pendingGithubSave;
    if (!pending || this.recordSaving) {
      return;
    }
    this.syncGithubRecord(pending, { allowDuplicates: true });
  }

  replaceDuplicateSync() {
    const pending = this.pendingGithubSave;
    if (!pending || this.recordSaving) {
      return;
    }
    this.syncGithubRecord(pending, { replaceExisting: true });
  }

  openDeleteArchivedConfirm() {
    const recordId = this.currentArchivedRecordId();
    if (!this.recordItem?.id || !recordId || this.recordSaving || !this.deleteConfirm) {
      return;
    }
    this.clearDuplicateWarning();
    this.pendingDeleteRecordId = recordId;
    const remoteRecord = this.recordRemoteRecord?.record;
    const title =
      String(remoteRecord?.title ?? "").trim() ||
      itemDisplayTitle(this.recordItem) ||
      recordId;
    const metaParts = [
      hasNumericRating(remoteRecord) ? `当前评分 ${remoteRecord.rating}/10` : "已归档（未评分）",
    ];
    const updatedLabel = formatRecordTime(remoteRecord?.updatedAt);
    if (updatedLabel) {
      metaParts.push(`更新于 ${updatedLabel}`);
    }
    this.deleteConfirmTitle.textContent = title;
    this.deleteConfirmMeta.textContent = metaParts.join(" · ");
    this.deleteConfirmId.textContent = recordId;
    this.deleteConfirmSummary.textContent =
      `确认后将把《${title}》从 GitHub 的 ${ANIME_JSONL_PATH} 移除并重建轻量索引，` +
      "同时在同一提交中向 data/backups/ 保留删前备份快照。";
    this.deleteConfirm.hidden = false;
    this.cancelDeleteButton.disabled = false;
    this.confirmDeleteButton.disabled = false;
    this.deleteConfirm.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
    this.cancelDeleteButton.focus({ preventScroll: true });
  }

  clearDeleteArchivedConfirm() {
    if (!this.deleteConfirm) {
      return;
    }
    this.pendingDeleteRecordId = null;
    this.deleteConfirm.hidden = true;
    if (this.confirmDeleteButton) {
      this.confirmDeleteButton.classList.remove("is-loading");
    }
    if (this.confirmDeleteButtonTextNode) {
      this.confirmDeleteButtonTextNode.textContent = "确认删除";
    }
  }

  cancelDeleteArchivedConfirm() {
    if (this.recordDeleting) {
      return;
    }
    this.clearDeleteArchivedConfirm();
    this.deleteArchivedButton?.focus({ preventScroll: true });
  }

  async confirmDeleteArchivedRecord() {
    const item = this.recordItem;
    const targetId =
      this.pendingDeleteRecordId || this.currentArchivedRecordId();
    const settings = this.settingsStore.get();
    const writable =
      Boolean(this.githubRecordConfig(settings)) &&
      Boolean(String(settings.github?.token ?? "").trim());
    if (
      !item?.id ||
      !targetId ||
      !writable ||
      !this.githubRecords?.deleteRecord ||
      this.recordSaving
    ) {
      return;
    }
    const selectedResult =
      this.selectedResult?.item?.id === item.id ? this.selectedResult : null;
    const title =
      String(this.recordRemoteRecord?.record?.title ?? "").trim() ||
      itemDisplayTitle(item) ||
      targetId;
    let latestProgress = null;
    const reportProgress = (progress) => {
      latestProgress = progress;
      if (this.recordItem?.id !== item.id) {
        return;
      }
      const message = String(progress?.message ?? "").trim();
      const percent = Number(progress?.percent);
      const percentLabel = Number.isFinite(percent) ? ` · ${percent}%` : "";
      const retrying = progress?.phase === "retry";
      this.confirmDeleteButtonTextNode.textContent = retrying
        ? "自动重试"
        : "正在删除";
      this.setRecordStatus(
        `${message || "正在从 GitHub 删除档案"}${percentLabel}`,
        retrying ? "warning" : "progress",
      );
      this.showToast(`${message || "正在从 GitHub 删除档案"}${percentLabel}`, {
        tone: retrying ? "warning" : "progress",
        title: retrying ? "正在自动重试" : "正在删除已评分档案",
        duration: 0,
      });
    };

    clearTimeout(this.draftSaveTimer);
    this.draftSaveTimer = null;
    this.recordLoadRequestId += 1;
    this.clearDuplicateWarning();
    this.recordSaving = true;
    this.recordDeleting = true;
    this.syncRecordGithubState();
    this.confirmDeleteButton.classList.add("is-loading");
    this.confirmDeleteButtonTextNode.textContent = "正在删除";
    this.setRecordStatus("正在从 GitHub 删除已评分档案", "progress");

    try {
      const result = await this.githubRecords.deleteRecord({
        item,
        selectedResult,
        recordId: targetId,
        onProgress: reportProgress,
      });
      if (result.deleted) {
        const updatedSettings = this.settingsStore.update({
          github: {
            ...this.settingsStore.get().github,
            lastSyncedAt: result.deletedAt || new Date().toISOString(),
          },
        });
        this.githubLastSyncedAt = updatedSettings.github.lastSyncedAt;
      }
      this.personalRecordStore?.remove(item.id);
      const isSameItem = this.recordItem?.id === item.id;
      if (isSameItem) {
        if (result.nextRemote) {
          const nextSource = normalizeWatchMode(
            result.nextRemote.source,
            result.nextRemote.path === WATCHING_JSONL_PATH
              ? WATCH_MODES.WATCHING
              : WATCH_MODES.ARCHIVED,
          );
          this.clearDeleteArchivedConfirm();
          this.recordRemoteRecord = {
            ...result.nextRemote,
            source: nextSource,
          };
          this.setRecordRemoteLink(this.recordRemoteRecord);
          this.applyRemoteRecord(result.nextRemote.record, nextSource);
          this.setRecordStatus(
            nextSource === WATCH_MODES.ARCHIVED
              ? `已移除 ${targetId} · 已载入另一条档案记录`
              : `已移除档案 ${targetId} · 已切换回在追记录`,
            "success",
          );
          this.showToast(
            result.alreadyDeleted
              ? `《${title}》的记录（${targetId}）在远端已不存在，已自动载入关联记录（${result.nextRemote.id}）。`
              : `已删除《${title}》的档案记录（${targetId}），并自动载入关联记录（${result.nextRemote.id}）。`,
            {
              tone: result.alreadyDeleted ? "warning" : "success",
              title: result.alreadyDeleted ? "远端记录已更新" : "删除成功",
            },
          );
        } else {
          this.resetRecordAfterRemoteRemoval(item);
          const syncedAtLabel = formatRecordTime(this.githubLastSyncedAt);
          if (result.alreadyDeleted) {
            this.setRecordStatus("远端档案已不存在 · 已清理本地状态", "warning");
            this.showToast(
              `《${title}》在 GitHub 已评分档案库中已不存在，已同步清理本地缓存。`,
              {
                tone: "warning",
                title: "已同步最新状态",
              },
            );
          } else {
            const commitShort = result.commit
              ? String(result.commit).slice(0, 7)
              : "";
            this.setRecordStatus(
              syncedAtLabel
                ? `已从档案库删除 · ${syncedAtLabel}`
                : "已从档案库删除",
              "success",
            );
            this.showToast(
              `《${title}》已从个人数据仓库删除，并在 data/backups/ 自动保留了备份快照。` +
                (commitShort ? `\n提交：${commitShort}` : ""),
              {
                tone: "success",
                title: "删除成功",
              },
            );
          }
        }
      }
    } catch (error) {
      if (this.recordItem?.id === item.id) {
        const lastProgress = String(latestProgress?.message ?? "").trim();
        this.setRecordStatus(
          `GitHub 档案删除失败${lastProgress ? `（${lastProgress}）` : ""}`,
          "error",
        );
        this.showToast(
          `未能删除《${title}》的远端档案，原记录未受影响。\n${toErrorMessage(
            error,
          )}${lastProgress ? `\n最后阶段：${lastProgress}` : ""}`,
          {
            tone: "error",
            title: "删除失败",
            duration: 12000,
          },
        );
      }
    } finally {
      this.recordDeleting = false;
      this.recordSaving = false;
      if (this.confirmDeleteButton) {
        this.confirmDeleteButton.classList.remove("is-loading");
      }
      if (this.confirmDeleteButtonTextNode) {
        this.confirmDeleteButtonTextNode.textContent = "确认删除";
      }
      this.syncRecordWatchState();
      this.syncRecordGithubState();
    }
  }

  renderDiagnostics(diagnostics) {
    this.diagnosticsList.replaceChildren();
    const entries = (diagnostics ?? []).filter(Boolean);
    this.diagnostics.hidden = entries.length === 0;
    for (const entry of entries) {
      this.diagnosticsList.append(element("li", { text: entry }));
    }
  }

  batchGithubWritable() {
    const settings = this.settingsStore.get();
    return Boolean(
      this.githubRecords &&
        this.githubRecordConfig(settings) &&
        String(settings.github?.token ?? "").trim(),
    );
  }

  batchImportableCards() {
    return this.batchCards.filter((card) => card.selectedResult?.item?.id);
  }

  renderBatchProgress() {
    const progress = this.batchProgress;
    const visible = Boolean(
      (this.batchLoading || this.batchImporting) &&
        (progress || this.batchImporting),
    );
    if (!this.batchProgressPanel) {
      return;
    }
    this.batchProgressPanel.hidden = !visible;
    if (!visible) {
      return;
    }

    let label = String(progress?.message ?? "").trim() || "正在同步到 GitHub";
    let value = "请稍候";
    let percent = Number.isFinite(Number(progress?.percent))
      ? Math.max(0, Math.min(100, Number(progress.percent)))
      : null;
    if (!this.batchImporting && progress?.phase === "fetch") {
      const fetched = Number(progress.itemCount) || 0;
      const total = Number(progress.total) || 0;
      label = `正在读取追番列表 · 已读取 ${Number(progress.fetchedPages) || 0} 页`;
      value = total > 0 ? `${fetched}/${total}` : `${fetched} 部`;
      percent = null;
    } else if (!this.batchImporting && progress?.phase === "matching") {
      const processed = Number(progress.processed) || 0;
      const totalItems = Number(progress.totalItems) || 0;
      const matched = Number(progress.matched) || 0;
      label = `正在匹配本地索引 · 已命中 ${matched}`;
      value = totalItems > 0 ? `${processed}/${totalItems}` : "准备中";
      percent =
        totalItems > 0 ? Math.round((processed / totalItems) * 100) : null;
    } else if (progress?.phase === "retry") {
      const attempt = Number(progress.nextAttempt) || 0;
      const maxAttempts = Number(progress.maxAttempts) || 0;
      value =
        attempt > 0 && maxAttempts > 0
          ? `第 ${attempt}/${maxAttempts} 次尝试`
          : "等待自动重试";
    } else if (progress?.phase === "complete") {
      value = "已完成";
    }

    this.batchProgressPanel.setAttribute("aria-label", label);
    this.batchProgressLabel.textContent = label;
    this.batchProgressValue.textContent =
      percent === null ? value : `${value} · ${percent}%`;
    this.batchProgressBar.dataset.mode =
      percent === null ? "indeterminate" : "determinate";
    this.batchProgressFill.style.width =
      percent === null ? "" : `${Math.max(0, Math.min(100, percent))}%`;
    if (percent === null) {
      this.batchProgressPanel.removeAttribute("aria-valuemin");
      this.batchProgressPanel.removeAttribute("aria-valuemax");
      this.batchProgressPanel.removeAttribute("aria-valuenow");
    } else {
      this.batchProgressPanel.setAttribute("aria-valuemin", "0");
      this.batchProgressPanel.setAttribute("aria-valuemax", "100");
      this.batchProgressPanel.setAttribute("aria-valuenow", String(percent));
    }
  }

  toggleBatchCard(mediaId, checked) {
    if (checked) {
      this.batchSelectedIds.add(String(mediaId));
    } else {
      this.batchSelectedIds.delete(String(mediaId));
    }
    this.batchMessage = "";
    this.batchMessageTone = "";
    this.renderBatchCards();
  }

  toggleAllBatchCards() {
    const importableIds = this.batchImportableCards().map((card) =>
      String(card.mediaId),
    );
    const allSelected =
      importableIds.length > 0 &&
      importableIds.every((id) => this.batchSelectedIds.has(id));
    this.batchSelectedIds = allSelected
      ? new Set()
      : new Set(importableIds);
    this.batchMessage = "";
    this.batchMessageTone = "";
    this.renderBatchCards();
  }

  renderBatchCards() {
    if (this.currentResult?.context?.pageKind !== "bilibili-follow") {
      this.batchSection.hidden = true;
      return;
    }

    const cards = this.batchCards;
    const importable = this.batchImportableCards();
    const importableIds = new Set(importable.map((card) => String(card.mediaId)));
    for (const mediaId of [...this.batchSelectedIds]) {
      if (!importableIds.has(mediaId)) {
        this.batchSelectedIds.delete(mediaId);
      }
    }

    this.batchSection.hidden = false;
    this.batchList.replaceChildren();
    this.renderBatchProgress();
    const matched = importable.length;
    const totalSuffix =
      this.batchTotal > cards.length
        ? ` · 接口共 ${this.batchTotal} 部`
        : "";
    this.batchTitle.textContent = this.batchLoading
      ? cards.length > 0
        ? `正在读取追番列表 (${cards.length}${this.batchTotal > cards.length ? `/${this.batchTotal}` : ""})`
        : "正在读取追番列表"
      : `追番列表 (${matched}/${cards.length})${totalSuffix}`;
    this.batchSelectionSummary.textContent =
      `已选 ${this.batchSelectedIds.size} 项 · 可导入 ${matched}`;

    if (this.batchLoading && cards.length === 0) {
      this.batchList.append(
        element(
          "div",
          {
            className: "scout-batch-skeleton",
            attrs: { "aria-hidden": "true" },
          },
          Array.from({ length: 4 }, () =>
            element("div", { className: "scout-batch-skeleton-row" }, [
              element("span", { className: "scout-batch-skeleton-check" }),
              element("span", { className: "scout-batch-skeleton-copy" }, [
                element("span", { className: "scout-batch-skeleton-title" }),
                element("span", { className: "scout-batch-skeleton-meta" }),
              ]),
              element("span", { className: "scout-batch-skeleton-tail" }),
            ]),
          ),
        ),
      );
      this.batchList.append(
        element("p", {
          className: "scout-batch-message",
          text: "正在分批读取并匹配，列表会随进度更新。",
        }),
      );
    } else if (!cards.length) {
      this.batchList.append(
        element("p", {
          className: "scout-batch-message",
          text: "没有读取到可导入的追番。",
        }),
      );
    } else {
      for (const card of cards.slice(0, this.batchVisibleLimit)) {
        const mediaId = String(card.mediaId);
        const selectable = Boolean(card.selectedResult?.item?.id);
        const selected = selectable && this.batchSelectedIds.has(mediaId);
        const displayTitle = card.item
          ? itemDisplayTitle(card.item)
          : card.title;
        const meta = card.item
          ? [
              card.item.year,
              seasonLabelFromItem(card.item),
              card.item.names?.find(
                (name) => name !== itemDisplayTitle(card.item),
              ),
            ]
              .filter(Boolean)
              .join(" · ")
          : `Bilibili md${card.mediaId} · 索引未命中`;
        const checkbox = element("input", {
          className: "scout-batch-checkbox",
          type: "checkbox",
          checked: selected,
          disabled:
            !selectable || this.batchLoading || this.batchImporting,
          attrs: {
            "aria-label": selectable
              ? `选择 ${displayTitle}`
              : `${displayTitle} 未命中本地索引`,
          },
          on: {
            change: (event) =>
              this.toggleBatchCard(mediaId, event.currentTarget.checked),
          },
        });
        this.batchList.append(
          element(
            "label",
            {
              className:
                `scout-batch-row${selected ? " is-selected" : ""}` +
                `${selectable ? "" : " is-unmatched"}`,
              dataset: {
                itemId: card.item?.id ?? card.mediaId,
                mediaId,
              },
            },
            [
              checkbox,
              element("div", { className: "scout-list-copy" }, [
                element("div", {
                  className: "scout-list-title",
                  text: displayTitle,
                }),
                element("div", {
                  className: "scout-list-meta",
                  text: meta,
                }),
              ]),
              element("span", {
                className: "scout-score",
                text: selectable ? "可导入" : "未命中",
              }),
            ],
          ),
        );
      }

      if (this.batchLoading) {
        this.batchList.append(
          element("p", {
            className: "scout-batch-message",
            text: "已显示部分结果，其余追番仍在分批匹配。",
          }),
        );
      }

      if (cards.length > this.batchVisibleLimit) {
        const remaining = cards.length - this.batchVisibleLimit;
        this.batchList.append(
          element(
            "button",
            {
              className: "scout-batch-load-more",
              attrs: { type: "button" },
              on: {
                click: () => {
                  this.batchVisibleLimit += 50;
                  this.renderBatchCards();
                },
              },
            },
            [`再显示 ${Math.min(50, remaining)} 项`],
          ),
        );
      }
    }

    this.batchStatus.textContent = this.batchMessage;
    this.batchStatus.hidden = !this.batchMessage;
    if (this.batchMessageTone) {
      this.batchStatus.dataset.tone = this.batchMessageTone;
    } else {
      delete this.batchStatus.dataset.tone;
    }
    const writable = this.batchGithubWritable();
    this.batchActionNote.textContent = writable
      ? "新记录默认未评分、无评价；已存在的番剧会自动跳过，并一次写入当前选择。"
      : "批量同步需要先在设置中连接 GitHub 仓库和 Token。";
    this.batchActionNote.dataset.tone = writable ? "" : "warn";
    const allSelected =
      importable.length > 0 &&
      importable.every((card) =>
        this.batchSelectedIds.has(String(card.mediaId)),
      );
    this.batchSelectAllButton.disabled =
      this.batchLoading || this.batchImporting || importable.length === 0;
    this.batchSelectAllButton.lastChild.textContent = allSelected
      ? "取消全选"
      : "全选可导入";
    this.batchImportButton.disabled =
      this.batchLoading ||
      this.batchImporting ||
      !writable ||
      this.batchSelectedIds.size === 0;
    this.batchImportButtonTextNode.textContent = this.batchImporting
      ? "正在同步"
      : "导入并同步";
    this.batchImportButton.classList.toggle(
      "is-loading",
      this.batchImporting,
    );
  }

  async syncSelectedBatchCards() {
    if (this.batchImporting || !this.githubRecords) {
      return;
    }
    if (!this.batchGithubWritable()) {
      this.showToast("请先在设置中连接 GitHub 仓库并填写 Token。", {
        tone: "warning",
        title: "尚未配置同步仓库",
      });
      return;
    }

    const selectedCards = this.batchImportableCards().filter((card) =>
      this.batchSelectedIds.has(String(card.mediaId)),
    );
    if (!selectedCards.length) {
      this.showToast("请先勾选至少一部可以导入的追番。", {
        tone: "warning",
        title: "尚未选择番剧",
      });
      return;
    }

    this.batchImporting = true;
    this.batchMessageTone = "progress";
    this.batchMessage = `正在获取封面并写入 ${selectedCards.length} 项`;
    this.batchProgress = {
      phase: "cover",
      message: `正在补齐 ${selectedCards.length} 部番剧的封面`,
      percent: 4,
    };
    this.renderBatchCards();
    this.showToast(
      `正在处理 ${selectedCards.length} 部追番，请勿关闭面板。完成后会显示写入结果。`,
      {
        tone: "progress",
        title: "正在批量同步",
        duration: 0,
      },
    );
    try {
      await this.resolveBatchCovers(
        selectedCards.map((card) => card.selectedResult.item),
      );
      const result = await this.githubRecords.saveRecordsBatch({
        entries: selectedCards.map((card) => ({
          item: card.selectedResult.item,
          selectedResult: card.selectedResult,
        })),
        onProgress: (progress) => {
          this.batchProgress = progress;
          this.batchMessage = String(progress?.message ?? "").trim();
          this.batchMessageTone =
            progress?.phase === "retry" ? "warning" : "progress";
          clearTimeout(this.batchProgressRenderTimer);
          this.batchProgressRenderTimer = setTimeout(() => {
            this.batchProgressRenderTimer = null;
            if (this.batchImporting) {
              this.renderBatchCards();
            }
          }, 80);
        },
      });
      const syncedAt = new Date().toISOString();
      const settings = this.settingsStore.get();
      const updatedSettings = this.settingsStore.update({
        github: {
          ...settings.github,
          lastSyncedAt: syncedAt,
        },
      });
      this.githubLastSyncedAt = updatedSettings.github.lastSyncedAt;
      this.batchSelectedIds.clear();
      const importedCount = result.imported.length;
      const skippedCount = result.skippedCount;
      this.batchMessage =
        importedCount > 0
          ? `已导入 ${importedCount} 条，跳过 ${skippedCount} 条`
          : `选中的 ${skippedCount} 条均已存在，没有重复写入`;
      this.batchMessageTone = importedCount > 0 ? "success" : "warning";
      this.showToast(
        importedCount > 0
          ? `已写入个人数据仓库。\n新增 ${importedCount} 条，跳过已有记录 ${skippedCount} 条。`
          : `这 ${skippedCount} 部追番都已在个人数据仓库中，本次没有重复写入。`,
        {
          tone: this.batchMessageTone,
          title:
            importedCount > 0 ? "批量同步成功" : "没有需要新增的记录",
        },
      );
      this.updateGithubSetupChecklist();
    } catch (error) {
      const detail = toErrorMessage(error);
      const lastProgress = String(this.batchProgress?.message ?? "").trim();
      this.batchMessageTone = "error";
      this.batchMessage =
        `批量同步失败${
          lastProgress ? ` · ${lastProgress}` : ""
        } · 请检查仓库权限、Token 与网络后重试`;
      this.showToast(
        `本次没有在远端写入新增记录。请检查仓库权限、Token 与网络后重试。\n${detail}${
          lastProgress ? `\n最后阶段：${lastProgress}` : ""
        }`,
        {
          tone: "error",
          title: "批量同步失败",
          duration: 12000,
        },
      );
    } finally {
      this.batchImporting = false;
      this.batchProgress = null;
      this.renderBatchCards();
    }
  }

  async resolveItemCover(item) {
    if (!item || item.coverUrl || !this.coverResolver) {
      return item?.coverUrl ?? null;
    }
    try {
      const url = await this.coverResolver(item);
      if (url) {
        item.coverUrl = normalizeCoverUrl(url);
      }
    } catch {
      // Cover lookup is optional and must not block saving the record.
    }
    return item.coverUrl ?? null;
  }

  async resolveBatchCovers(items) {
    const pending = [...new Set(items ?? [])].filter(
      (item) => item && !item.coverUrl,
    );
    let cursor = 0;
    const worker = async () => {
      while (cursor < pending.length) {
        const item = pending[cursor];
        cursor += 1;
        await this.resolveItemCover(item);
      }
    };
    await Promise.all(
      Array.from(
        { length: Math.min(4, pending.length) },
        () => worker(),
      ),
    );
  }

  scheduleBatchCards() {
    clearTimeout(this.batchRenderTimer);
    this.batchRenderTimer = null;
    clearTimeout(this.batchProgressRenderTimer);
    this.batchProgressRenderTimer = null;
    const requestId = ++this.batchScanRequestId;
    this.batchCards = [];
    this.batchSelectedIds.clear();
    this.batchVisibleLimit = 50;
    this.batchLoading = false;
    this.batchImporting = false;
    this.batchMessage = "";
    this.batchMessageTone = "";
    this.batchDiagnostics = [];
    this.batchTotal = 0;
    this.batchProgress = null;
    this.batchSection.hidden = true;
    this.batchList.replaceChildren();
    if (this.currentResult?.context?.pageKind !== "bilibili-follow") {
      return;
    }

    const result = this.currentResult;
    this.batchLoading = true;
    this.batchProgress = {
      phase: "fetch",
      fetchedPages: 0,
      itemCount: 0,
      total: 0,
    };
    this.renderBatchCards();
    const scan = async () => {
      this.batchRenderTimer = null;
      if (
        requestId !== this.batchScanRequestId ||
        this.currentResult !== result
      ) {
        return;
      }
      try {
        const scanned = await this.onScanCards?.({
          onProgress: (progress) => {
            if (
              requestId !== this.batchScanRequestId ||
              this.currentResult !== result
            ) {
              return;
            }
            this.batchProgress = progress;
            if (Array.isArray(progress?.cards)) {
              this.batchCards = progress.cards;
            }
            if (Number(progress?.total) > this.batchTotal) {
              this.batchTotal = Number(progress.total);
            }
            clearTimeout(this.batchProgressRenderTimer);
            this.batchProgressRenderTimer = setTimeout(() => {
              if (
                requestId !== this.batchScanRequestId ||
                this.currentResult !== result
              ) {
                return;
              }
              this.renderBatchCards();
            }, 80);
          },
        });
        if (
          requestId !== this.batchScanRequestId ||
          this.currentResult !== result
        ) {
          return;
        }
        const payload = Array.isArray(scanned)
          ? { cards: scanned, diagnostics: [], total: scanned.length }
          : scanned ?? {};
        this.batchCards = Array.isArray(payload.cards) ? payload.cards : [];
        this.batchTotal = Number(payload.total) || this.batchCards.length;
        this.batchDiagnostics = (payload.diagnostics ?? []).filter(Boolean);
        this.batchMessage = this.batchDiagnostics.join("；");
        this.batchMessageTone =
          this.batchDiagnostics.length > 0 ? "warning" : "";
        this.batchProgress = null;
      } catch (error) {
        if (requestId !== this.batchScanRequestId) {
          return;
        }
        this.batchCards = [];
        this.batchMessageTone = "error";
        this.batchMessage = `追番列表读取失败：${toErrorMessage(error)}`;
      } finally {
        if (
          requestId === this.batchScanRequestId &&
          this.currentResult === result
        ) {
          this.batchProgress = null;
          this.batchLoading = false;
          clearTimeout(this.batchProgressRenderTimer);
          this.batchProgressRenderTimer = null;
          this.renderBatchCards();
        }
      }
    };

    this.batchRenderTimer = window.setTimeout(scan, 0);
  }

  runManualSearch() {
    clearTimeout(this.searchTimer);
    const query = this.searchInput.value.trim();
    if (!query) {
      this.manualSearchRows = [];
      this.manualSearchResults.textContent = "";
      this.showToast("请输入番剧名或别名");
      this.searchInput.focus();
      return;
    }
    this.manualSearchSection.hidden = false;
    const results = this.recognizer.search(query, { limit: 10 });
    this.renderManualSearchRows(results);
  }

  showManualSearch() {
    this.candidateCollapsed = false;
    this.resultListSection.hidden = false;
    if (this.titleCandidateList.childElementCount > 0) {
      this.titleCandidateSection.hidden = false;
    }
    if (this.batchList.childElementCount > 0) {
      this.batchSection.hidden = false;
    }
    this.manualSearchSection.hidden = false;
    this.searchInput.focus();
  }

  restoreCachedRecognition(options = {}) {
    const candidate =
      options?.candidate ??
      this.findEligibleCachedDraft({
        requirePendingContent: Boolean(options?.requirePendingContent),
      });
    const draft = candidate?.draft ?? null;
    const item = draft?.selectedResult?.item ?? draft?.item;
    if (!draft || !item?.id) {
      return false;
    }
    this.recognitionDraftPageUrl = candidate.pageUrl;
    this.recognitionDraftCrossPage = candidate.crossPage;
    const cachedResult = draft.recognitionResult ?? {};
    const selectedResult = draft.selectedResult ?? {
      item,
      confidence: 0,
      matchedBy: ["local-cache"],
    };
    this.setResult(
      {
        ...cachedResult,
        status: cachedResult.status ?? "matched",
        best: selectedResult,
        results:
          Array.isArray(cachedResult.results) && cachedResult.results.length
            ? cachedResult.results
            : [{ ...selectedResult, confidence: selectedResult.confidence ?? 0 }],
        titleCandidates: cachedResult.titleCandidates ?? [],
        context: cachedResult.context ?? {},
        aiResult: cachedResult.aiResult ?? null,
        bilibiliMetadata:
          cachedResult.bilibiliMetadata ??
          selectedResult.bilibiliMetadata ??
          null,
        diagnostics: cachedResult.diagnostics ?? [],
      },
      {
        cachedDraft: draft,
        preserveDraftPageUrl: true,
        autoRestored: true,
      },
    );
    this.candidateCollapsed = true;
    this.resultListSection.hidden = true;
    this.titleCandidateSection.hidden = true;
    this.manualSearchSection.hidden = true;
    this.batchSection.hidden = true;
    this.recordSection.hidden = false;
    if (this.rescanButtonTextNode) {
      this.rescanButtonTextNode.textContent = "重新识别";
    }
    return true;
  }

  requestAi() {
    if (!this.settingsStore.get().ai.enabled) {
      this.openSettings();
      this.showToast("请先启用并配置 DeepSeek");
      this.aiEnabled.focus();
      return;
    }
    this.onRecognize({
      source: "manual",
      ai: "force",
      ignoreRecognitionCache: true,
    });
  }

  setRecordStatus(message, tone = "") {
    if (!this.recordStatus) {
      return;
    }
    this.recordStatus.textContent = message;
    if (tone) {
      this.recordStatus.dataset.tone = tone;
    } else {
      delete this.recordStatus.dataset.tone;
    }
  }

  showToast(message, options = {}) {
    const allowedTones = new Set([
      "info",
      "success",
      "warning",
      "error",
      "progress",
    ]);
    const tone = allowedTones.has(options.tone) ? options.tone : "info";
    const title = String(options.title ?? "").trim();
    this.shadow.querySelector(".scout-toast")?.remove();
    const closeButton = element(
      "button",
      {
        className: "scout-toast-close",
        attrs: {
          type: "button",
          title: "关闭提示",
          "aria-label": "关闭提示",
        },
        on: {
          click: (event) => event.currentTarget.closest(".scout-toast")?.remove(),
        },
      },
      [icon(X)],
    );
    const iconNode = icon(feedbackIcon(tone));
    if (tone === "progress") {
      iconNode.classList.add("scout-spin");
    }
    const toast = element("div", {
      className: "scout-toast",
      dataset: { tone },
      attrs: {
        role: tone === "error" ? "alert" : "status",
        "aria-live": tone === "error" ? "assertive" : "polite",
        "aria-atomic": "true",
      },
    }, [
      element("span", { className: "scout-toast-icon" }, [iconNode]),
      element("div", { className: "scout-toast-copy" }, [
        title
          ? element("strong", {
              className: "scout-toast-title",
              text: title,
            })
          : null,
        element("p", {
          className: "scout-toast-message",
          text: message,
        }),
      ]),
      closeButton,
    ]);
    const defaults = {
      error: 10000,
      success: 6500,
      warning: 7000,
      progress: 0,
      info: 3600,
    };
    const duration = Number.isFinite(options.duration)
      ? Math.max(0, options.duration)
      : defaults[tone];
    toast.dataset.autoDismiss = duration > 0 ? "true" : "false";
    toast.style.setProperty("--scout-toast-duration", `${duration || 1}ms`);
    const container = this.settingsWindow.hidden
      ? this.panel
      : this.settingsWindow;
    container.append(toast);
    if (duration > 0) {
      setTimeout(() => toast.remove(), duration);
    }
    return toast;
  }

  open(options = {}) {
    this.updatePagePresentation();
    this.closeSettings();
    if (
      options.recognize !== true &&
      (!this.currentResult ||
        (this.autoRestoredDraft && !this.recordDirty && !this.busy))
    ) {
      this.prepareInitialPanelView();
    }
    this.panel.hidden = false;
    this.launcher.hidden = true;
    this.launcher.setAttribute("aria-expanded", "true");
    requestAnimationFrame(() => this.positionPanelForOpen());
    if (typeof this.onOpen === "function") {
      Promise.resolve(this.onOpen()).catch(() => {});
    }

    if (
      options.recognize === true &&
      !this.busy &&
      typeof this.onRecognize === "function"
    ) {
      Promise.resolve(this.onRecognize({ source: "panel-open" })).catch(
        () => {},
      );
    }
  }

  close() {
    if (this.recordDirty && this.recordItem?.id) {
      clearTimeout(this.draftSaveTimer);
      this.draftSaveTimer = null;
      this.persistRecognitionDraft({ silent: true });
    }
    this.panel.hidden = true;
    this.launcher.hidden = false;
    this.launcher.setAttribute("aria-expanded", "false");
  }

  focusSettingsTarget(target) {
    if (target === "apiKey" && this.apiKey) {
      this.apiKey.scrollIntoView?.({ block: "center", behavior: "instant" });
      if (!this.apiKey.disabled) {
        this.apiKey.focus({ preventScroll: true });
      }
      return;
    }
    if (target === "aiReview" && this.aiReviewSection) {
      this.aiReviewSection.scrollIntoView?.({ block: "start", behavior: "instant" });
      this.aiReviewEnabled?.focus({ preventScroll: true });
      return;
    }
    if (target === "aiReviewPageContext" && this.aiReviewMaxPageContextChars) {
      this.aiReviewMaxPageContextChars.scrollIntoView?.({
        block: "center",
        behavior: "instant",
      });
      if (!this.aiReviewMaxPageContextChars.disabled) {
        this.aiReviewMaxPageContextChars.focus({ preventScroll: true });
        this.aiReviewMaxPageContextChars.select?.();
      } else {
        this.aiReviewIncludePageComments?.focus({ preventScroll: true });
      }
      return;
    }
    this.indexEnabled?.focus({ preventScroll: true });
  }

  openSettings(options = {}) {
    const focusTarget = options?.focus ?? null;
    this.updatePagePresentation();
    this.close();
    this.settingsBackdrop.hidden = false;
    this.settingsWindow.hidden = false;
    this.launcher.setAttribute("aria-expanded", "true");
    if (this.settingsView) {
      this.focusSettingsTarget(focusTarget);
      return;
    }

    this.settingsWindowStatus.textContent = "正在打开设置";
    requestAnimationFrame(() => {
      this.settingsView = this.buildSettingsView();
      this.settingsBody.append(this.settingsView);
      this.settingsWindowStatus.textContent = this.indexState.message;
      this.focusSettingsTarget(focusTarget);
    });
  }

  closeSettings() {
    this.settingsBackdrop.hidden = true;
    this.settingsWindow.hidden = true;
    this.launcher.setAttribute("aria-expanded", "false");
  }

  toggle() {
    if (this.panel.hidden) {
      this.open();
    } else {
      this.close();
    }
  }

  startLauncherDrag(event) {
    if (event.button !== 0) {
      return;
    }
    const rect = this.launcher.getBoundingClientRect();
    this.launcherDragState = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      top: rect.top,
      height: rect.height,
      moved: false,
    };
    this.suppressLauncherClick = false;
    this.launcher.setPointerCapture?.(event.pointerId);
  }

  moveLauncher(event) {
    const drag = this.launcherDragState;
    if (!drag || event.pointerId !== drag.pointerId) {
      return;
    }
    const deltaX = event.clientX - drag.startX;
    const deltaY = event.clientY - drag.startY;
    if (!drag.moved && Math.hypot(deltaX, deltaY) < 4) {
      return;
    }
    drag.moved = true;
    this.suppressLauncherClick = true;
    this.launcher.classList.add("is-dragging");
    const side =
      event.clientX < window.innerWidth / 2 ? "left" : "right";
    this.dockedSide = side;
    this.applyLauncherDock(side, drag.top + deltaY, drag.height);
    event.preventDefault();
  }

  finishLauncherDrag(event) {
    const drag = this.launcherDragState;
    if (!drag || event.pointerId !== drag.pointerId) {
      return;
    }
    this.launcherDragState = null;
    this.launcher.classList.remove("is-dragging");
    if (this.launcher.hasPointerCapture?.(event.pointerId)) {
      this.launcher.releasePointerCapture(event.pointerId);
    }
    if (drag.moved && this.dockedSide) {
      this.suppressLauncherClick = true;
      this.applyLauncherDock(
        this.dockedSide,
        this.launcher.getBoundingClientRect().top,
        this.launcher.getBoundingClientRect().height,
      );
    }
  }

  applyPanelSize(width, height) {
    if (window.matchMedia("(max-width: 520px)").matches) {
      this.panel.style.removeProperty("width");
      this.panel.style.removeProperty("height");
      return;
    }
    const maximumWidth = Math.max(340, window.innerWidth - 24);
    const maximumHeight = Math.max(420, window.innerHeight - 96);
    this.panelWidth = Math.round(
      clampNumber(width, Math.min(340, maximumWidth), Math.min(1100, maximumWidth)),
    );
    this.panelHeight = Math.round(
      clampNumber(height, Math.min(420, maximumHeight), Math.min(900, maximumHeight)),
    );
    this.panel.style.width = `${this.panelWidth}px`;
    this.panel.style.height = `${this.panelHeight}px`;
  }

  startPanelResize(event) {
    if (
      event.button !== 0 ||
      window.matchMedia("(max-width: 520px)").matches
    ) {
      return;
    }
    const rect = this.panel.getBoundingClientRect();
    this.resizeState = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startWidth: rect.width,
      startHeight: rect.height,
    };
    this.panel.classList.add("is-resizing");
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.preventDefault();
    event.stopPropagation();
  }

  movePanelResize(event) {
    if (!this.resizeState || event.pointerId !== this.resizeState.pointerId) {
      return;
    }
    this.applyPanelSize(
      this.resizeState.startWidth + event.clientX - this.resizeState.startX,
      this.resizeState.startHeight + event.clientY - this.resizeState.startY,
    );
    event.preventDefault();
    event.stopPropagation();
  }

  finishPanelResize(event) {
    if (!this.resizeState || event.pointerId !== this.resizeState.pointerId) {
      return;
    }
    const handle = event.currentTarget;
    this.resizeState = null;
    this.panel.classList.remove("is-resizing");
    if (handle.hasPointerCapture?.(event.pointerId)) {
      handle.releasePointerCapture(event.pointerId);
    }
    const settings = this.settingsStore.get();
    this.settingsStore.update({
      ui: {
        ...settings.ui,
        panelWidth: this.panelWidth,
        panelHeight: this.panelHeight,
      },
    });
    this.clampPanelToViewport();
  }

  startPanelDrag(event) {
    if (
      event.button !== 0 ||
      event.target?.closest?.("button") ||
      window.matchMedia("(max-width: 520px)").matches
    ) {
      return;
    }

    const rect = this.panel.getBoundingClientRect();
    this.dragState = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      startLeft: rect.left,
      startTop: rect.top,
      width: rect.width,
      height: rect.height,
    };
    this.panel.classList.add("is-dragging");
    this.panelHeader.setPointerCapture?.(event.pointerId);
    event.preventDefault();
  }

  movePanel(event) {
    if (!this.dragState || event.pointerId !== this.dragState.pointerId) {
      return;
    }

    const left = clampNumber(
      this.dragState.startLeft + event.clientX - this.dragState.startX,
      8,
      Math.max(8, window.innerWidth - this.dragState.width - 8),
    );
    const top = clampNumber(
      this.dragState.startTop + event.clientY - this.dragState.startY,
      8,
      Math.max(8, window.innerHeight - this.dragState.height - 8),
    );
    this.setPanelPosition(left, top);
    event.preventDefault();
  }

  finishPanelDrag(event) {
    if (!this.dragState || event.pointerId !== this.dragState.pointerId) {
      return;
    }
    this.panelHasCustomPosition = true;
    this.dragState = null;
    this.panel.classList.remove("is-dragging");
    if (this.panelHeader.hasPointerCapture?.(event.pointerId)) {
      this.panelHeader.releasePointerCapture(event.pointerId);
    }
  }

  setPanelPosition(left, top) {
    this.panel.style.left = `${Math.round(left)}px`;
    this.panel.style.top = `${Math.round(top)}px`;
    this.panel.style.right = "auto";
    this.panel.style.bottom = "auto";
  }

  clearPanelPosition() {
    this.panel.style.removeProperty("left");
    this.panel.style.removeProperty("top");
    this.panel.style.removeProperty("right");
    this.panel.style.removeProperty("bottom");
  }

  positionPanelForOpen() {
    if (this.panel.hidden) {
      return;
    }
    if (window.matchMedia("(max-width: 520px)").matches) {
      this.clearPanelPosition();
      return;
    }
    if (this.panelHasCustomPosition) {
      this.clampPanelToViewport();
      return;
    }
    if (this.dockedSide) {
      this.positionPanelNextToDock();
    }
  }

  clampPanelToViewport() {
    const rect = this.panel.getBoundingClientRect();
    const left = clampNumber(
      rect.left,
      8,
      Math.max(8, window.innerWidth - rect.width - 8),
    );
    const top = clampNumber(
      rect.top,
      8,
      Math.max(8, window.innerHeight - rect.height - 8),
    );
    this.setPanelPosition(left, top);
  }

  hideToSide() {
    const rect = this.panel.getBoundingClientRect();
    const side =
      rect.left + rect.width / 2 < window.innerWidth / 2 ? "left" : "right";
    const top = rect.top;
    this.dockedSide = side;
    this.panelHasCustomPosition = false;
    this.close();
    this.applyLauncherDock(side, top);
  }

  applyLauncherDock(side, top, height = 64, pinBottom = false) {
    this.launcherDockPinnedBottom = pinBottom;
    this.launcher.classList.remove("is-docked-left", "is-docked-right");
    this.launcher.classList.add("is-side-docked", `is-docked-${side}`);
    this.launcher.dataset.docked = side;
    if (pinBottom) {
      this.launcher.style.top = "auto";
      this.launcher.style.bottom = "0px";
    } else {
      this.launcher.style.top = `${Math.round(
        clampNumber(top, 8, Math.max(8, window.innerHeight - height - 8)),
      )}px`;
      this.launcher.style.bottom = "auto";
    }
    if (side === "left") {
      this.launcher.style.left = "0";
      this.launcher.style.right = "auto";
    } else {
      this.launcher.style.left = "auto";
      this.launcher.style.right = "0";
    }
  }

  positionPanelNextToDock() {
    const launcherRect = this.launcher.getBoundingClientRect();
    const panelRect = this.panel.getBoundingClientRect();
    const left =
      this.dockedSide === "left"
        ? launcherRect.width + 8
        : window.innerWidth - launcherRect.width - panelRect.width - 8;
    const top = clampNumber(
      launcherRect.top - 8,
      8,
      Math.max(8, window.innerHeight - panelRect.height - 8),
    );
    this.setPanelPosition(
      clampNumber(
        left,
        8,
        Math.max(8, window.innerWidth - panelRect.width - 8),
      ),
      top,
    );
  }

  handleViewportResize() {
    if (window.matchMedia("(max-width: 520px)").matches) {
      this.clearPanelPosition();
      this.applyPanelSize(this.panelWidth, this.panelHeight);
      return;
    }
    this.applyPanelSize(this.panelWidth, this.panelHeight);
    if (!this.panel.hidden) {
      if (this.panelHasCustomPosition) {
        this.clampPanelToViewport();
      } else if (this.dockedSide) {
        this.positionPanelNextToDock();
      }
    }
    if (this.dockedSide && !this.launcher.hidden) {
      this.applyLauncherDock(
        this.dockedSide,
        this.launcher.getBoundingClientRect().top,
        64,
        this.launcherDockPinnedBottom,
      );
    }
  }
}
