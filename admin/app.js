import {
  api,
  getRuntime,
  refreshRuntimeLibrary,
} from "./runtime.js";
import {
  getPaginationState,
  renderPagination,
} from "./pagination.js";
import { replaceChildrenSafe } from "./dom.js";
import { queryLibraryRecords } from "./library-query.js";
import { createRatingControl } from "./rating-control.js";
import {
  MAX_WATCHED_EPISODE,
  formatWatchedEpisode,
  normalizeWatchedEpisode,
} from "../scripts/watching-data.mjs";
import {
  clearPendingDrafts,
  commitPendingDrafts,
  pendingCount,
  readPendingDrafts,
  writePendingDrafts,
} from "./draft-store.js";

const state = {
  archivedRecords: [],
  watchingRecords: [],
  records: [],
  index: [],
  selectedId: null,
  selectedIds: new Set(),
  collection: "all",
  query: "",
  status: "all",
  ratingMin: "",
  ratingMax: "",
  yearMin: "",
  yearMax: "",
  createdFrom: "",
  createdTo: "",
  sort: "created-desc",
  page: 1,
  pageSize: 30,
  layout: "list",
  dirty: false,
  pendingDrafts: { edits: [], additions: [] },
  backupLimit: 5,
  git: null,
  busy: false,
};

const elements = {
  repoStatus: document.querySelector("#repoStatus"),
  refreshButton: document.querySelector("#refreshButton"),
  syncButton: document.querySelector("#syncButton"),
  recordCount: document.querySelector("#recordCount"),
  searchInput: document.querySelector("#searchInput"),
  librarySort: document.querySelector("#librarySort"),
  libraryStatusFilter: document.querySelector("#libraryStatusFilter"),
  libraryRatingMin: document.querySelector("#libraryRatingMin"),
  libraryRatingMax: document.querySelector("#libraryRatingMax"),
  libraryYearMin: document.querySelector("#libraryYearMin"),
  libraryYearMax: document.querySelector("#libraryYearMax"),
  libraryCreatedFrom: document.querySelector("#libraryCreatedFrom"),
  libraryCreatedTo: document.querySelector("#libraryCreatedTo"),
  libraryFilterReset: document.querySelector("#libraryFilterReset"),
  libraryResultLabel: document.querySelector("#libraryResultLabel"),
  selectAll: document.querySelector("#selectAll"),
  selectionLabel: document.querySelector("#selectionLabel"),
  deleteButton: document.querySelector("#deleteButton"),
  libraryTable: document.querySelector("#libraryTable"),
  recordRows: document.querySelector("#recordRows"),
  recordCards: document.querySelector("#recordCards"),
  emptyState: document.querySelector("#emptyState"),
  editorEmpty: document.querySelector("#editorEmpty"),
  editorForm: document.querySelector("#editorForm"),
  editorTitle: document.querySelector("#editorTitle"),
  editorBadge: document.querySelector("#editorBadge"),
  titleInput: document.querySelector("#titleInput"),
  ratingControlMount: document.querySelector("#ratingControl"),
  recordId: document.querySelector("#recordId"),
  watchingEpisodeField: document.querySelector("#watchingEpisodeField"),
  watchingEpisodeStatus: document.querySelector("#watchingEpisodeStatus"),
  watchedEpisodeInput: document.querySelector("#watchedEpisodeInput"),
  watchedEpisodeDec: document.querySelector("#watchedEpisodeDec"),
  watchedEpisodeInc: document.querySelector("#watchedEpisodeInc"),
  watchedEpisodeZero: document.querySelector("#watchedEpisodeZero"),
  watchedEpisodeClear: document.querySelector("#watchedEpisodeClear"),
  reviewInput: document.querySelector("#reviewInput"),
  noteInput: document.querySelector("#noteInput"),
  seasonLabel: document.querySelector("#seasonLabel"),
  backupLabel: document.querySelector("#backupLabel"),
  saveButton: document.querySelector("#saveButton"),
  archiveWatchingButton: document.querySelector("#archiveWatchingButton"),
  pendingPanel: document.querySelector("#pendingPanel"),
  pendingList: document.querySelector("#pendingList"),
  pendingCount: document.querySelector("#pendingCount"),
  pendingClear: document.querySelector("#pendingClear"),
  libraryPagination: document.querySelector("#libraryPagination"),
  libraryPageSummary: document.querySelector("#libraryPageSummary"),
  libraryPageButtons: document.querySelector("#libraryPageButtons"),
  libraryPageSize: document.querySelector("#libraryPageSize"),
  libraryPageSizeCustom: document.querySelector("#libraryPageSizeCustom"),
  libraryPreviousPage: document.querySelector("#libraryPreviousPage"),
  libraryNextPage: document.querySelector("#libraryNextPage"),
  toast: document.querySelector("#toast"),
};

let toastTimer = null;
const recordDateFormatter = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const ratingControl = createRatingControl({
  disabled: !getRuntime().writable,
  onChange: () => scheduleCurrentDraft(),
});
elements.ratingControlMount.append(ratingControl.element);

function refreshPendingDrafts() {
  state.pendingDrafts = readPendingDrafts();
  return state.pendingDrafts;
}

function recordCollection(recordOrCollection) {
  if (typeof recordOrCollection === "string") {
    return recordOrCollection === "watching" ? "watching" : "archived";
  }
  return recordOrCollection?.isWatching || recordOrCollection?.collection === "watching"
    ? "watching"
    : "archived";
}

function recordKey(record) {
  return `${recordCollection(record)}:${record.id}`;
}

function parseRecordKey(key) {
  const value = String(key ?? "");
  if (value.startsWith("watching:")) {
    return { collection: "watching", id: value.slice("watching:".length) };
  }
  if (value.startsWith("archived:")) {
    return { collection: "archived", id: value.slice("archived:".length) };
  }
  return { collection: null, id: value };
}

function entryKey(entry) {
  return `${recordCollection(entry?.collection)}:${entry.id}`;
}

function findRecord(ref, preferredCollection = null) {
  if (!ref) {
    return null;
  }
  const parsed = parseRecordKey(ref);
  const collection = preferredCollection
    ? recordCollection(preferredCollection)
    : parsed.collection;
  if (collection) {
    return (
      state.records.find(
        (record) =>
          record.id === parsed.id && recordCollection(record) === collection,
      ) ?? null
    );
  }
  return (
    state.records.find(
      (record) => record.id === parsed.id && !record.isWatching,
    ) ??
    state.records.find((record) => record.id === parsed.id) ??
    null
  );
}

function rebuildCombinedRecords() {
  const archived = (state.archivedRecords ?? []).map((record) => ({
    ...record,
    collection: "archived",
    isWatching: false,
  }));
  const watching = (state.watchingRecords ?? [])
    .filter((record) => !String(record?.deletedAt ?? "").trim())
    .map((record) => ({
      ...record,
      collection: "watching",
      isWatching: true,
      watchedEpisode: normalizeWatchedEpisode(record.watchedEpisode),
    }));
  state.records = [...watching, ...archived];
  updateScopeButtonLabels(archived.length, watching.length);
}

function updateScopeButtonLabels(archivedCount, watchingCount) {
  const labels = {
    all: `全部 (${archivedCount + watchingCount})`,
    archived: `已归档 (${archivedCount})`,
    watching: `正在追 (${watchingCount})`,
  };
  for (const button of document.querySelectorAll('[data-scope-target="library"]')) {
    const scope = button.dataset.scope;
    if (labels[scope]) {
      button.textContent = labels[scope];
    }
    const active = state.collection === scope;
    button.classList.toggle("is-active", active);
    button.setAttribute("aria-pressed", String(active));
  }
}

function watchingBadgeText(record) {
  const episode = normalizeWatchedEpisode(record?.watchedEpisode);
  if (episode === 0) {
    return "正在追 · 待看";
  }
  if (episode !== null) {
    return `正在追 · 第 ${episode} 集`;
  }
  return "正在追";
}

function createWatchingBadge(record) {
  const episode = normalizeWatchedEpisode(record?.watchedEpisode);
  const badge = document.createElement("span");
  badge.className = "record-watching-label";
  if (episode === 0) {
    badge.classList.add("is-plan-to-watch");
  }
  badge.textContent = watchingBadgeText(record);
  return badge;
}

function readWatchedEpisodeInput() {
  const raw = String(elements.watchedEpisodeInput?.value ?? "").trim();
  if (!raw) {
    return { valid: true, value: null };
  }
  if (!/^\d+$/u.test(raw)) {
    return { valid: false, value: null };
  }
  const numeric = Number.parseInt(raw, 10);
  if (!Number.isInteger(numeric) || numeric < 0 || numeric > MAX_WATCHED_EPISODE) {
    return { valid: false, value: null };
  }
  return { valid: true, value: numeric };
}

function updateWatchingEpisodeStatus(value, valid = true) {
  if (!elements.watchingEpisodeStatus) {
    return;
  }
  if (!valid) {
    elements.watchingEpisodeStatus.textContent = `请输入 0-${MAX_WATCHED_EPISODE} 整数`;
    elements.watchingEpisodeStatus.classList.remove("is-plan-to-watch");
    elements.watchedEpisodeInput?.setAttribute("aria-invalid", "true");
    elements.watchedEpisodeZero?.classList.remove("is-active");
    return;
  }
  elements.watchedEpisodeInput?.removeAttribute("aria-invalid");
  const normalized = normalizeWatchedEpisode(value);
  const isPlanToWatch = normalized === 0;
  elements.watchingEpisodeStatus.textContent = isPlanToWatch
    ? "待看（在追）"
    : formatWatchedEpisode(normalized);
  elements.watchingEpisodeStatus.classList.toggle("is-plan-to-watch", isPlanToWatch);
  elements.watchedEpisodeZero?.classList.toggle("is-active", isPlanToWatch);
  if (elements.watchedEpisodeInc) {
    elements.watchedEpisodeInc.textContent = isPlanToWatch ? "第 1 集" : "+1";
  }
}

function pendingEdit(recordOrKey) {
  const key =
    typeof recordOrKey === "string" ? recordOrKey : recordKey(recordOrKey);
  return (
    state.pendingDrafts.edits.find((entry) => entryKey(entry) === key) ?? null
  );
}

function hasPendingEdit(recordOrKey) {
  return Boolean(pendingEdit(recordOrKey));
}

function scheduleCurrentDraft() {
  if (queueCurrentRecordDraft()) {
    updatePendingSummary();
    renderRows();
    renderPendingListOnly();
    setDirty(true);
  }
}

function flushCurrentDraft() {
  if (queueCurrentRecordDraft()) {
    updatePendingSummary();
    replaceChildrenSafe("待提交记录", elements.pendingList, ...pendingRows());
  }
}

function showToast(message, options = {}) {
  clearTimeout(toastTimer);
  elements.toast.textContent = message;
  elements.toast.classList.toggle("is-error", Boolean(options.error));
  elements.toast.classList.add("is-visible");
  toastTimer = setTimeout(
    () => elements.toast.classList.remove("is-visible"),
    options.duration ?? 3600,
  );
}

function seasonText(record) {
  if (record.season?.label) {
    return record.season.label;
  }
  if (record.season?.number) {
    return `第${record.season.number}季`;
  }
  return "";
}

function animeDateText(record) {
  return [
    record.season?.year ? String(record.season.year) : "",
    seasonText(record),
  ]
    .filter(Boolean)
    .join(" · ");
}

function sourceText(record) {
  const ids = Object.entries(record.externalIds ?? {});
  return ids.length ? ids.map(([source, id]) => `${source}:${id}`).join(" · ") : "无站点索引";
}

function excerpt(value) {
  return String(value ?? "").replace(/\s+/gu, " ").trim();
}

function recordDateText(record) {
  const date = new Date(record?.createdAt);
  if (Number.isNaN(date.getTime())) {
    return "";
  }
  return `收录 ${recordDateFormatter.format(date)}`;
}

function filteredRecords() {
  return queryLibraryRecords(state.records.map(effectiveRecord), state);
}

function currentPageRecords(records = filteredRecords()) {
  const info = getPaginationState(
    records.length,
    state.pageSize,
    state.page,
  );
  state.page = info.page;
  return records.slice(info.offset, info.end);
}

function currentRecord() {
  return findRecord(state.selectedId);
}

function setBusy(busy) {
  state.busy = busy;
  const writable = getRuntime().writable;
  ratingControl.setDisabled(busy || !writable);
  for (const button of [elements.refreshButton, elements.syncButton]) {
    button.classList.toggle("is-loading", busy);
    button.disabled = busy;
  }
  elements.saveButton.classList.toggle("is-loading", busy);
  elements.deleteButton.classList.toggle("is-loading", busy);
  elements.archiveWatchingButton?.classList.toggle("is-loading", busy);
  elements.saveButton.disabled = busy || !writable;
  if (elements.archiveWatchingButton) {
    elements.archiveWatchingButton.disabled =
      busy || !writable || !currentRecord()?.isWatching;
  }
  for (const control of [
    elements.watchedEpisodeInput,
    elements.watchedEpisodeDec,
    elements.watchedEpisodeInc,
    elements.watchedEpisodeZero,
    elements.watchedEpisodeClear,
  ]) {
    if (control) {
      control.disabled = busy || !writable;
    }
  }
  elements.deleteButton.disabled =
    busy || !writable || state.selectedIds.size === 0;
  renderPendingActions();
}

function renderPendingActions() {
  const count = pendingCount(state.pendingDrafts);
  const currentPending = state.selectedId && hasPendingEdit(state.selectedId);
  elements.syncButton.textContent = count
    ? `保存并推送 (${count})`
    : "同步远端";
  elements.saveButton.textContent = currentPending
    ? "更新待提交"
    : "加入待提交";
}

function pendingCover(entry) {
  const cover = document.createElement("span");
  cover.className = "catalog-row-cover pending-cover";
  const fallback = document.createElement("span");
  fallback.className = "catalog-row-fallback";
  fallback.textContent = [...(entry.title || "A")][0] ?? "A";
  cover.append(fallback);
  if (entry.coverUrl) {
    const image = document.createElement("img");
    image.src = entry.coverUrl;
    image.alt = "";
    image.loading = "lazy";
    image.decoding = "async";
    image.referrerPolicy = "no-referrer";
    image.addEventListener("error", () => image.remove(), { once: true });
    cover.append(image);
  }
  return cover;
}

function pendingRow(entry, kind) {
  const isEdit = kind === "edit";
  const item = isEdit ? null : entry.item;
  const changes = entry.changes;
  const title = changes.title || (isEdit ? entry.title : item.displayTitle);
  const row = document.createElement("article");
  row.className = "pending-row";
  row.append(pendingCover({
    title,
    coverUrl: isEdit ? entry.coverUrl : item.coverUrl,
  }));
  const copy = document.createElement("div");
  copy.className = "pending-row-copy";
  const heading = document.createElement("div");
  heading.className = "pending-row-heading";
  const isWatchingEdit = isEdit && recordCollection(entry.collection) === "watching";
  const badge = document.createElement("span");
  badge.className = `pending-kind ${isEdit ? (isWatchingEdit ? "is-edit is-watching" : "is-edit") : "is-add"}`;
  badge.textContent = isEdit ? (isWatchingEdit ? "在追修改" : "修改") : "新增";
  const strong = document.createElement("strong");
  strong.textContent = title;
  heading.append(badge, strong);
  const meta = document.createElement("span");
  meta.className = "pending-row-meta";
  meta.textContent = [
    isWatchingEdit ? formatWatchedEpisode(changes.watchedEpisode) : "",
    changes.rating === null ? "未评分" : `${changes.rating} 分`,
    excerpt(changes.review) || "未填写短评",
  ]
    .filter(Boolean)
    .join(" · ");
  copy.append(heading, meta);
  row.append(copy);

  const actions = document.createElement("div");
  actions.className = "pending-row-actions";
  if (isEdit) {
    const edit = document.createElement("button");
    edit.type = "button";
    edit.className = "text-button";
    edit.textContent = "继续编辑";
    edit.addEventListener("click", () => {
      window.dispatchEvent(
        new CustomEvent("anime-pending:open", {
          detail: { recordId: entry.id, collection: recordCollection(entry.collection) },
        }),
      );
    });
    actions.append(edit);
  }
  const remove = document.createElement("button");
  remove.type = "button";
  remove.className = "text-button pending-remove";
  remove.textContent = "移除";
  remove.addEventListener("click", () => {
    removePendingEntry(kind, entry);
  });
  actions.append(remove);
  row.append(actions);
  return row;
}

function pendingRows() {
  return [
    ...state.pendingDrafts.edits.map((entry) => pendingRow(entry, "edit")),
    ...state.pendingDrafts.additions.map((entry) => pendingRow(entry, "add")),
  ];
}

function renderPendingListOnly() {
  updatePendingSummary();
  replaceChildrenSafe("待提交记录", elements.pendingList, ...pendingRows());
}

function updatePendingSummary() {
  const count = pendingCount(state.pendingDrafts);
  elements.pendingPanel.hidden = count === 0;
  elements.pendingCount.textContent = String(count);
  elements.pendingClear.disabled = state.busy || count === 0;
  elements.editorEmpty.hidden = Boolean(currentRecord()) || count > 0;
  renderPendingActions();
}

function renderPendingPanel() {
  const pending = refreshPendingDrafts();
  updatePendingSummary();
  replaceChildrenSafe("待提交记录", elements.pendingList, ...pendingRows());
}

function removePendingEntry(kind, entry) {
  if (state.busy) {
    return;
  }
  const pending = refreshPendingDrafts();
  const targetKey = kind === "edit" ? entryKey(entry) : "";
  if (kind === "edit") {
    pending.edits = pending.edits.filter((item) => entryKey(item) !== targetKey);
  } else {
    pending.additions = pending.additions.filter(
      (item) => item.item.id !== entry.item.id,
    );
  }
  state.pendingDrafts = writePendingDrafts(pending, { source: "editor" });
  if (kind === "edit" && state.selectedId === targetKey) {
    renderEditor();
  }
  renderRows();
  renderPendingPanel();
  renderPendingActions();
  showToast("已从待提交列表移除");
}

function renderGitStatus() {
  const git = state.git;
  if (!git) {
    elements.repoStatus.textContent = "未读取 Git 状态";
    return;
  }
  if (git.mode === "github") {
    elements.repoStatus.textContent = [
      "GitHub Pages 在线管理",
      `${git.remote}@${git.branch}`,
      getRuntime().writable ? "可写入" : "只读，填写 Token 后可编辑",
    ].join(" · ");
    return;
  }
  const stateLabel = git.dirty ? "有未提交更改" : "数据已提交";
  elements.repoStatus.textContent = [
    git.branch,
    stateLabel,
    git.remote ? "origin 已连接" : "未配置 origin",
  ].join(" · ");
}

function renderSelection() {
  const count = state.selectedIds.size;
  const writable = getRuntime().writable;
  elements.selectionLabel.textContent = count ? `已选择 ${count} 条` : "未选择";
  elements.deleteButton.disabled = state.busy || !writable || count === 0;
  const visible = currentPageRecords();
  elements.selectAll.disabled = state.busy || !writable || visible.length === 0;
  const selectedVisible = visible.filter((record) =>
    state.selectedIds.has(recordKey(record)),
  ).length;
  elements.selectAll.checked = visible.length > 0 && selectedVisible === visible.length;
  elements.selectAll.indeterminate =
    selectedVisible > 0 && selectedVisible < visible.length;
}

function createRecordCard(record) {
  const key = recordKey(record);
  const card = document.createElement("article");
  card.className = "record-card";
  card.tabIndex = 0;
  card.dataset.id = record.id;
  card.dataset.collection = recordCollection(record);
  if (record.isWatching) {
    card.classList.add("is-watching");
  }
  if (key === state.selectedId) {
    card.classList.add("is-selected");
  }
  if (hasPendingEdit(key)) {
    card.classList.add("is-pending-edit");
  }

  const cover = document.createElement("div");
  cover.className = "record-card-cover";
  const fallback = document.createElement("span");
  fallback.className = "record-card-fallback";
  fallback.textContent = [...record.title][0] ?? "A";
  cover.append(fallback);
  if (record.coverUrl) {
    const image = document.createElement("img");
    image.src = record.coverUrl;
    image.alt = "";
    image.loading = "lazy";
    image.decoding = "async";
    image.referrerPolicy = "no-referrer";
    image.addEventListener("error", () => image.remove(), { once: true });
    cover.append(image);
  }
  card.append(cover);

  const body = document.createElement("div");
  body.className = "record-card-body";
  const top = document.createElement("div");
  top.className = "record-card-top";
  if (hasPendingEdit(key)) {
    const pendingLabel = document.createElement("span");
    pendingLabel.className = "record-pending-label";
    pendingLabel.textContent = "待提交修改";
    top.append(pendingLabel);
  }
  const checkbox = document.createElement("input");
  checkbox.type = "checkbox";
  checkbox.checked = state.selectedIds.has(key);
  checkbox.disabled = !getRuntime().writable;
  checkbox.setAttribute("aria-label", `选择 ${record.title}`);
  checkbox.addEventListener("click", (event) => event.stopPropagation());
  checkbox.addEventListener("change", () => {
    if (checkbox.checked) {
      state.selectedIds.add(key);
    } else {
      state.selectedIds.delete(key);
    }
    renderSelection();
    renderRows();
  });
  top.append(checkbox);
  if (record.isWatching) {
    top.append(createWatchingBadge(record));
  }
  const rating = document.createElement("span");
  rating.className = "rating-value";
  rating.textContent = record.rating === null ? "未评分" : `${Number(record.rating).toFixed(1)} 分`;
  rating.classList.toggle("is-empty", record.rating === null);
  top.append(rating);
  body.append(top);

  const title = document.createElement("h3");
  title.textContent = record.title;
  body.append(title);
  const meta = document.createElement("span");
  meta.className = "record-card-meta";
  meta.textContent = [
    recordDateText(record),
    animeDateText(record),
    sourceText(record),
  ]
    .filter(Boolean)
    .join(" · ");
  body.append(meta);

  for (const [label, value] of [["短评", record.review], ["备注", record.note]]) {
    const line = document.createElement("p");
    line.className = "record-card-copy";
    const labelElement = document.createElement("strong");
    labelElement.textContent = label;
    const text = document.createElement("span");
    text.textContent = excerpt(value) || "未填写";
    text.classList.toggle("is-empty", !excerpt(value));
    line.append(labelElement, text);
    body.append(line);
  }
  card.append(body);

  const selectRecord = () => selectRecordById(key);
  card.addEventListener("click", selectRecord);
  card.addEventListener("keydown", (event) => {
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      selectRecord();
    }
  });
  return card;
}

function renderRows() {
  const records = filteredRecords();
  const pageRecords = currentPageRecords(records);
  if (elements.libraryTable) {
    elements.libraryTable.hidden = state.layout !== "list";
  }
  if (elements.recordCards) {
    elements.recordCards.hidden = state.layout !== "cards";
  }
  replaceChildrenSafe("番剧表格", elements.recordRows);
  replaceChildrenSafe("番剧卡片", elements.recordCards);
  elements.recordCount.textContent = String(state.records.length);
  elements.libraryResultLabel.textContent =
    records.length === state.records.length
      ? `当前显示全部 ${records.length.toLocaleString("zh-CN")} 条`
      : `筛选出 ${records.length.toLocaleString("zh-CN")} / ${state.records.length.toLocaleString("zh-CN")} 条`;
  elements.emptyState.hidden = records.length > 0;

  for (const record of state.layout === "list" ? pageRecords : []) {
    const key = recordKey(record);
    const row = document.createElement("tr");
    row.className = "record-row";
    row.tabIndex = 0;
    row.dataset.id = record.id;
    row.dataset.collection = recordCollection(record);
    if (record.isWatching) {
      row.classList.add("is-watching");
    }
    if (key === state.selectedId) {
      row.classList.add("is-selected");
    }
    if (hasPendingEdit(key)) {
      row.classList.add("is-pending-edit");
    }

    const checkCell = document.createElement("td");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = state.selectedIds.has(key);
    checkbox.disabled = !getRuntime().writable;
    checkbox.setAttribute("aria-label", `选择 ${record.title}`);
    checkbox.addEventListener("click", (event) => event.stopPropagation());
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) {
        state.selectedIds.add(key);
      } else {
        state.selectedIds.delete(key);
      }
      renderSelection();
    });
    checkCell.append(checkbox);
    row.append(checkCell);

    const titleCell = document.createElement("td");
    titleCell.className = "record-title-cell";
    const title = document.createElement("span");
    title.className = "record-title";
    title.textContent = record.title;
    if (record.isWatching) {
      title.append(createWatchingBadge(record));
    }
    if (hasPendingEdit(key)) {
      const pendingLabel = document.createElement("span");
      pendingLabel.className = "record-pending-label";
      pendingLabel.textContent = "待提交修改";
      title.append(pendingLabel);
    }
    const subtitle = document.createElement("span");
    subtitle.className = "record-subtitle";
    subtitle.textContent = [
      recordDateText(record),
      animeDateText(record),
      sourceText(record),
    ]
      .filter(Boolean)
      .join(" · ");
    titleCell.append(title, subtitle);
    row.append(titleCell);

    const ratingCell = document.createElement("td");
    const rating = document.createElement("span");
    rating.className = "rating-value";
    if (record.rating === null) {
      rating.classList.add("is-empty");
      rating.textContent = "—";
    } else {
      rating.textContent = Number(record.rating).toFixed(1);
    }
    ratingCell.append(rating);
    row.append(ratingCell);

    const copyCell = document.createElement("td");
    copyCell.className = "record-copy-cell";
    const reviewLine = document.createElement("div");
    reviewLine.className = "record-copy-line";
    const reviewLabel = document.createElement("span");
    reviewLabel.className = "record-copy-label";
    reviewLabel.textContent = "短评";
    const reviewText = document.createElement("span");
    reviewText.className = "record-copy-text";
    reviewText.textContent = excerpt(record.review) || "未填写";
    reviewText.classList.toggle("is-empty", !excerpt(record.review));
    reviewLine.append(reviewLabel, reviewText);
    const noteLine = document.createElement("div");
    noteLine.className = "record-copy-line";
    const noteLabel = document.createElement("span");
    noteLabel.className = "record-copy-label";
    noteLabel.textContent = "备注";
    const noteText = document.createElement("span");
    noteText.className = "record-copy-text";
    noteText.textContent = excerpt(record.note) || "未填写";
    noteText.classList.toggle("is-empty", !excerpt(record.note));
    noteLine.append(noteLabel, noteText);
    copyCell.append(reviewLine, noteLine);
    row.append(copyCell);

    const selectRecord = () => selectRecordById(key);
    row.addEventListener("click", selectRecord);
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        selectRecord();
      }
    });
    elements.recordRows?.append(row);
  }
  if (state.layout === "cards") {
    elements.recordCards?.append(...pageRecords.map(createRecordCard));
  }
  renderPagination(
    {
      nav: elements.libraryPagination,
      summary: elements.libraryPageSummary,
      pages: elements.libraryPageButtons,
      previous: elements.libraryPreviousPage,
      next: elements.libraryNextPage,
    },
    {
      totalItems: records.length,
      pageSize: state.pageSize,
      page: state.page,
      onSelect: (page) => {
        state.page = page;
        renderRows();
      },
    },
  );
  renderSelection();
}

function setDirty(dirty) {
  state.dirty = dirty;
  renderPendingActions();
}

function effectiveRecord(record) {
  const pending = pendingEdit(recordKey(record));
  return pending ? { ...record, ...pending.changes } : record;
}

function currentEditorChanges(record = currentRecord()) {
  const base = {
    title: elements.titleInput.value,
    rating: ratingControl.getValue(),
    review: elements.reviewInput.value,
    note: elements.noteInput.value,
  };
  if (record?.isWatching) {
    const parsed = readWatchedEpisodeInput();
    base.watchedEpisode = parsed.valid
      ? parsed.value
      : normalizeWatchedEpisode(effectiveRecord(record).watchedEpisode);
  }
  return base;
}

function sameRecordChanges(record, changes) {
  const watchingEqual = !record?.isWatching
    ? true
    : normalizeWatchedEpisode(changes.watchedEpisode) ===
      normalizeWatchedEpisode(record.watchedEpisode);
  return (
    String(changes.title ?? "") === String(record.title ?? "") &&
    (changes.rating ?? null) === (record.rating ?? null) &&
    watchingEqual &&
    String(changes.review ?? "") === String(record.review ?? "") &&
    String(changes.note ?? "") === String(record.note ?? "")
  );
}

function queueCurrentRecordDraft() {
  const record = currentRecord();
  if (!record || !getRuntime().writable) {
    return false;
  }
  const key = recordKey(record);
  const collection = recordCollection(record);
  const pending = refreshPendingDrafts();
  const changes = currentEditorChanges(record);
  const existing = pending.edits.find((entry) => entryKey(entry) === key);
  if (sameRecordChanges(record, changes)) {
    pending.edits = pending.edits.filter((entry) => entryKey(entry) !== key);
  } else {
    const entry = {
      id: record.id,
      collection,
      title: record.title,
      coverUrl: record.coverUrl ?? null,
      season: record.season ?? null,
      changes,
      savedAt: new Date().toISOString(),
    };
    const position = pending.edits.findIndex((item) => entryKey(item) === key);
    if (position >= 0) {
      pending.edits[position] = entry;
    } else {
      pending.edits.push(entry);
    }
  }
  const updated = pending.edits.find((entry) => entryKey(entry) === key);
  if (
    (!existing && !updated) ||
    (existing &&
      updated &&
      JSON.stringify(existing.changes) === JSON.stringify(updated.changes))
  ) {
    return false;
  }
  state.pendingDrafts = writePendingDrafts(pending, { source: "editor" });
  return true;
}

function renderEditor() {
  const record = currentRecord();
  const writable = getRuntime().writable;
  elements.editorEmpty.hidden = Boolean(record) || pendingCount() > 0;
  elements.editorForm.hidden = !record;
  if (!record) {
    setDirty(false);
    return;
  }
  const key = recordKey(record);
  const displayed = effectiveRecord(record);
  const pending = hasPendingEdit(key);
  const isWatching = Boolean(record.isWatching);
  const episode = isWatching
    ? normalizeWatchedEpisode(displayed.watchedEpisode)
    : null;
  const isPlanToWatch = isWatching && episode === 0;
  elements.editorTitle.textContent = displayed.title;
  elements.editorBadge.textContent = pending
    ? "待保存"
    : record.deletedAt
      ? "已删除"
      : isPlanToWatch
        ? "正在追 · 待看"
        : isWatching
          ? "正在追"
          : "已收录";
  elements.editorBadge.classList.toggle("is-deleted", Boolean(record.deletedAt));
  elements.editorBadge.classList.toggle(
    "is-watching",
    !pending && !record.deletedAt && isWatching && !isPlanToWatch,
  );
  elements.editorBadge.classList.toggle(
    "is-plan-to-watch",
    !pending && !record.deletedAt && isPlanToWatch,
  );
  elements.titleInput.value = displayed.title;
  ratingControl.setValue(displayed.rating);
  elements.recordId.textContent = record.id;
  if (elements.watchingEpisodeField) {
    elements.watchingEpisodeField.hidden = !isWatching;
  }
  if (isWatching && elements.watchedEpisodeInput) {
    elements.watchedEpisodeInput.value = episode === null ? "" : String(episode);
    updateWatchingEpisodeStatus(episode, true);
  }
  if (elements.archiveWatchingButton) {
    elements.archiveWatchingButton.hidden = !isWatching;
    elements.archiveWatchingButton.disabled = state.busy || !writable || !isWatching;
  }
  elements.reviewInput.value = displayed.review ?? "";
  elements.noteInput.value = displayed.note ?? "";
  elements.seasonLabel.textContent = animeDateText(record) || "作品年代未标注";
  elements.backupLabel.textContent = isWatching
    ? "独立保存在 data/watching.jsonl"
    : `备份上限 ${state.backupLimit} 个`;
  for (const input of [
    elements.titleInput,
    elements.reviewInput,
    elements.noteInput,
    elements.watchedEpisodeInput,
    elements.watchedEpisodeDec,
    elements.watchedEpisodeInc,
    elements.watchedEpisodeZero,
    elements.watchedEpisodeClear,
  ]) {
    if (input) {
      input.disabled = state.busy || !writable;
    }
  }
  ratingControl.setDisabled(state.busy || !writable);
  elements.saveButton.disabled = state.busy || !writable;
  setDirty(pending);
}

function confirmDiscard() {
  flushCurrentDraft();
  return true;
}

function selectRecordById(recordId) {
  if (recordId === state.selectedId) {
    return;
  }
  if (!confirmDiscard()) {
    return;
  }
  state.selectedId = recordId;
  renderRows();
  renderEditor();
}

function revealRecordPage(targetKey) {
  const records = filteredRecords();
  const index = records.findIndex((record) => recordKey(record) === targetKey);
  if (index >= 0) {
    state.page = Math.floor(index / state.pageSize) + 1;
  }
}

function applyLibrary(payload) {
  state.archivedRecords = payload.records ?? [];
  state.watchingRecords = payload.watchingRecords ?? [];
  state.index = payload.index ?? [];
  state.backupLimit = payload.backupLimit ?? state.backupLimit;
  rebuildCombinedRecords();
  if (payload.git) {
    state.git = payload.git;
  }
  const validKeys = new Set(state.records.map(recordKey));
  if (state.selectedId && !validKeys.has(state.selectedId)) {
    state.selectedId = null;
  }
  for (const key of [...state.selectedIds]) {
    if (!validKeys.has(key)) {
      state.selectedIds.delete(key);
    }
  }
  renderGitStatus();
  renderRows();
  renderEditor();
}

async function loadLibrary(options = {}) {
  if (!options.quiet) {
    elements.repoStatus.textContent = "正在读取数据";
  }
  const payload = await api("/api/library");
  applyLibrary(payload);
  if (!options.quiet) {
    showToast("数据已刷新");
  }
}

function setEditorWatchedEpisode(nextValue) {
  const record = currentRecord();
  if (!record?.isWatching || state.busy || !getRuntime().writable) {
    return;
  }
  const normalized = normalizeWatchedEpisode(nextValue);
  elements.watchedEpisodeInput.value =
    normalized === null ? "" : String(normalized);
  updateWatchingEpisodeStatus(normalized, true);
  scheduleCurrentDraft();
}

function stepEditorWatchedEpisode(delta) {
  const parsed = readWatchedEpisodeInput();
  const base = parsed.valid
    ? parsed.value
    : normalizeWatchedEpisode(currentRecord()?.watchedEpisode);
  const next =
    base === null
      ? delta > 0
        ? 1
        : 0
      : Math.max(0, Math.min(MAX_WATCHED_EPISODE, base + delta));
  setEditorWatchedEpisode(next);
}

async function saveCurrentRecord() {
  const record = currentRecord();
  if (!record || state.busy) {
    return false;
  }
  if (record.isWatching && !readWatchedEpisodeInput().valid) {
    updateWatchingEpisodeStatus(null, false);
    elements.watchedEpisodeInput?.focus();
    showToast(`追番集数必须是 0 到 ${MAX_WATCHED_EPISODE} 之间的整数`, {
      error: true,
    });
    return false;
  }
  flushCurrentDraft();
  showToast("修改已加入待提交列表；点击“保存并推送”统一提交");
  return true;
}

async function archiveCurrentWatching() {
  const record = currentRecord();
  if (!record?.isWatching || state.busy) {
    return;
  }
  if (!getRuntime().writable) {
    showToast("当前为只读模式，请先连接 GitHub Token", { error: true });
    return;
  }
  const title = elements.titleInput.value.trim() || record.title;
  const modeHint =
    getRuntime().mode === "github"
      ? "并立即提交到 GitHub"
      : "（覆盖档案前会自动创建备份）";
  if (
    !window.confirm(
      `确定将《${title}》从正在追移入已归档档案吗？当前表单中的标题、评分、短评与备注会一并保存${modeHint}。`,
    )
  ) {
    return;
  }
  const oldKey = recordKey(record);
  const changes = {
    title: elements.titleInput.value,
    rating: ratingControl.getValue(),
    review: elements.reviewInput.value,
    note: elements.noteInput.value,
  };
  setBusy(true);
  try {
    const payload = await api(
      `/api/watching/${encodeURIComponent(record.id)}/archive`,
      {
        method: "POST",
        body: JSON.stringify(changes),
      },
    );
    const pending = refreshPendingDrafts();
    pending.edits = pending.edits.filter((entry) => entryKey(entry) !== oldKey);
    state.pendingDrafts = writePendingDrafts(pending);
    state.selectedIds.delete(oldKey);
    state.archivedRecords = payload.records ?? state.archivedRecords;
    state.watchingRecords = payload.watchingRecords ?? state.watchingRecords;
    state.index = payload.index ?? state.index;
    rebuildCombinedRecords();
    const nextArchived = findRecord(payload.record?.id ?? record.id, "archived");
    if (nextArchived && state.collection === "watching") {
      state.collection = "all";
      updateScopeButtonLabels(
        state.archivedRecords.length,
        state.watchingRecords.filter((item) => !String(item?.deletedAt ?? "").trim()).length,
      );
    }
    state.selectedId = nextArchived ? recordKey(nextArchived) : null;
    if (state.selectedId) {
      revealRecordPage(state.selectedId);
    }
    state.git = await api("/api/status");
    renderGitStatus();
    renderRows();
    renderEditor();
    renderPendingPanel();
    const commitHint = payload.commitShort ? `（提交 ${payload.commitShort}）` : "";
    showToast(`《${payload.record?.title ?? title}》已归档到已评分档案${commitHint}`, {
      duration: 5000,
    });
  } catch (error) {
    showToast(error.message, { error: true, duration: 6000 });
  } finally {
    setBusy(false);
  }
}

async function deleteSelected() {
  if (!state.selectedIds.size || state.busy) {
    return;
  }
  if (!getRuntime().writable) {
    showToast("当前为只读模式，请先连接 GitHub Token", { error: true });
    return;
  }
  const keys = [...state.selectedIds];
  const archivedIds = [];
  const watchingIds = [];
  for (const key of keys) {
    const parsed = parseRecordKey(key);
    if (parsed.collection === "watching") {
      watchingIds.push(parsed.id);
    } else if (parsed.id) {
      archivedIds.push(parsed.id);
    }
  }
  const summaryParts = [
    archivedIds.length ? `${archivedIds.length} 条已归档记录` : "",
    watchingIds.length ? `${watchingIds.length} 条正在追记录` : "",
  ].filter(Boolean);
  const backupHint = archivedIds.length ? "已归档数据覆盖前会创建备份。" : "";
  if (!window.confirm(`确定删除 ${summaryParts.join("和 ")} 吗？${backupHint}`)) {
    return;
  }
  setBusy(true);
  try {
    if (archivedIds.length) {
      const payload = await api("/api/records", {
        method: "DELETE",
        body: JSON.stringify({ ids: archivedIds }),
      });
      state.archivedRecords = payload.records;
      state.index = payload.index;
    }
    if (watchingIds.length) {
      const payload = await api("/api/watching", {
        method: "DELETE",
        body: JSON.stringify({ ids: watchingIds }),
      });
      state.watchingRecords = payload.watchingRecords;
    }
    const deletedKeySet = new Set(keys);
    if (deletedKeySet.has(state.selectedId)) {
      state.selectedId = null;
    }
    state.selectedIds.clear();
    rebuildCombinedRecords();
    const pending = refreshPendingDrafts();
    pending.edits = pending.edits.filter(
      (entry) => !deletedKeySet.has(entryKey(entry)),
    );
    state.pendingDrafts = writePendingDrafts(pending);
    state.git = await api("/api/status");
    renderGitStatus();
    renderRows();
    renderEditor();
    renderPendingPanel();
    showToast(
      archivedIds.length
        ? "所选记录已删除并写入备份"
        : "所选在追记录已删除",
    );
  } catch (error) {
    showToast(error.message, { error: true });
  } finally {
    setBusy(false);
  }
}

async function syncRemote() {
  if (state.busy) {
    return;
  }
  flushCurrentDraft();
  if (!getRuntime().writable) {
    showToast("当前为只读模式，请先连接 GitHub Token", { error: true });
    return;
  }
  const pending = refreshPendingDrafts();
  const count = pendingCount(pending);
  if (!count) {
    showToast("没有待提交的修改或新增记录");
    return;
  }
  setBusy(true);
  elements.syncButton.textContent = "正在同步";
  try {
    const payload = await commitPendingDrafts({
      sync: getRuntime().mode === "local",
    });
    if (!payload.changed) {
      refreshPendingDrafts();
      renderPendingPanel();
      showToast("没有可写入的修改或新增记录，草稿仍保留在浏览器中");
      return;
    }
    refreshRuntimeLibrary();
    await loadLibrary({ quiet: true });
    state.git = await api("/api/status");
    renderGitStatus();
    renderRows();
    renderEditor();
    renderPendingPanel();
    const skipped = payload.skipped ?? [];
    const updatedCount =
      (payload.updatedRecords?.length ?? 0) +
      (payload.updatedWatchingRecords?.length ?? 0);
    const detail = [
      `已提交 ${updatedCount} 条修改`,
      `新增 ${payload.addedRecords?.length ?? 0} 条`,
      skipped.length ? `跳过 ${skipped.length} 条` : "",
      payload.commit || payload.sync?.commit
        ? `提交 ${(payload.commit || payload.sync.commit).slice(0, 7)}`
        : "",
      payload.syncError ? `推送失败：${payload.syncError}` : "",
    ]
      .filter(Boolean)
      .join("；");
    showToast(
      getRuntime().mode === "github" ? `${detail}；已提交到 GitHub` : detail,
      { error: Boolean(payload.syncError), duration: 7000 },
    );
  } catch (error) {
    showToast(error.message, { error: true });
  } finally {
    setBusy(false);
    renderPendingActions();
  }
}

elements.searchInput.addEventListener("input", () => {
  state.query = elements.searchInput.value;
  state.page = 1;
  renderRows();
});

for (const [element, key] of [
  [elements.libraryStatusFilter, "status"],
  [elements.libraryRatingMin, "ratingMin"],
  [elements.libraryRatingMax, "ratingMax"],
  [elements.libraryYearMin, "yearMin"],
  [elements.libraryYearMax, "yearMax"],
  [elements.libraryCreatedFrom, "createdFrom"],
  [elements.libraryCreatedTo, "createdTo"],
  [elements.librarySort, "sort"],
]) {
  element.addEventListener("input", () => {
    state[key] = element.value;
    state.page = 1;
    renderRows();
  });
}

elements.libraryFilterReset.addEventListener("click", () => {
  const defaults = {
    collection: "all",
    query: "",
    status: "all",
    ratingMin: "",
    ratingMax: "",
    yearMin: "",
    yearMax: "",
    createdFrom: "",
    createdTo: "",
    sort: "created-desc",
  };
  Object.assign(state, defaults, { page: 1 });
  elements.searchInput.value = defaults.query;
  elements.libraryStatusFilter.value = defaults.status;
  elements.libraryRatingMin.value = defaults.ratingMin;
  elements.libraryRatingMax.value = defaults.ratingMax;
  elements.libraryYearMin.value = defaults.yearMin;
  elements.libraryYearMax.value = defaults.yearMax;
  elements.libraryCreatedFrom.value = defaults.createdFrom;
  elements.libraryCreatedTo.value = defaults.createdTo;
  elements.librarySort.value = defaults.sort;
  updateScopeButtonLabels(
    state.archivedRecords.length,
    state.watchingRecords.filter((item) => !String(item?.deletedAt ?? "").trim()).length,
  );
  renderRows();
});

elements.selectAll.addEventListener("change", () => {
  const visible = currentPageRecords();
  if (elements.selectAll.checked) {
    for (const record of visible) {
      state.selectedIds.add(recordKey(record));
    }
  } else {
    for (const record of visible) {
      state.selectedIds.delete(recordKey(record));
    }
  }
  renderRows();
});

for (const input of [
  elements.titleInput,
  elements.reviewInput,
  elements.noteInput,
]) {
  input.addEventListener("input", scheduleCurrentDraft);
  input.addEventListener("blur", flushCurrentDraft);
}

elements.libraryPageSize.addEventListener("change", () => {
  if (elements.libraryPageSize.value === "custom") {
    elements.libraryPageSizeCustom.hidden = false;
    elements.libraryPageSizeCustom.value = String(state.pageSize);
    elements.libraryPageSizeCustom.focus();
  } else {
    elements.libraryPageSizeCustom.hidden = true;
    state.pageSize = Number(elements.libraryPageSize.value);
  }
  state.page = 1;
  renderRows();
});

elements.libraryPageSizeCustom.addEventListener("change", () => {
  const pageSize = Number(elements.libraryPageSizeCustom.value);
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 200) {
    showToast("自定义每页数量必须是 1 到 200 的整数", { error: true });
    elements.libraryPageSizeCustom.value = String(state.pageSize);
    return;
  }
  state.pageSize = pageSize;
  state.page = 1;
  renderRows();
});

for (const button of document.querySelectorAll('[data-scope-target="library"]')) {
  button.addEventListener("click", () => {
    state.collection = button.dataset.scope;
    state.page = 1;
    for (const candidate of document.querySelectorAll('[data-scope-target="library"]')) {
      const active = candidate === button;
      candidate.classList.toggle("is-active", active);
      candidate.setAttribute("aria-pressed", String(active));
    }
    renderRows();
  });
}

elements.watchedEpisodeInput?.addEventListener("input", () => {
  const parsed = readWatchedEpisodeInput();
  updateWatchingEpisodeStatus(parsed.value, parsed.valid);
  if (parsed.valid) {
    scheduleCurrentDraft();
  }
});
elements.watchedEpisodeInput?.addEventListener("blur", flushCurrentDraft);
elements.watchedEpisodeDec?.addEventListener("click", () =>
  stepEditorWatchedEpisode(-1),
);
elements.watchedEpisodeInc?.addEventListener("click", () =>
  stepEditorWatchedEpisode(1),
);
elements.watchedEpisodeZero?.addEventListener("click", () =>
  setEditorWatchedEpisode(0),
);
elements.watchedEpisodeClear?.addEventListener("click", () =>
  setEditorWatchedEpisode(null),
);
elements.archiveWatchingButton?.addEventListener(
  "click",
  archiveCurrentWatching,
);

for (const button of document.querySelectorAll('[data-layout-target="library"]')) {
  button.addEventListener("click", () => {
    state.layout = button.dataset.layout;
    for (const candidate of document.querySelectorAll('[data-layout-target="library"]')) {
      candidate.classList.toggle("is-active", candidate === button);
      candidate.setAttribute("aria-pressed", String(candidate === button));
    }
    renderRows();
  });
}

elements.libraryPreviousPage.addEventListener("click", () => {
  state.page = Math.max(1, state.page - 1);
  renderRows();
});

elements.libraryNextPage.addEventListener("click", () => {
  state.page += 1;
  renderRows();
});

elements.editorForm.addEventListener("submit", (event) => {
  event.preventDefault();
  saveCurrentRecord();
});
elements.editorForm.addEventListener("change", flushCurrentDraft);
elements.editorForm.addEventListener("focusout", flushCurrentDraft);
elements.pendingClear.addEventListener("click", () => {
  if (pendingCount(state.pendingDrafts) && window.confirm("确定清空全部待提交草稿吗？")) {
    clearPendingDrafts();
    refreshPendingDrafts();
    renderPendingPanel();
    renderPendingActions();
    renderEditor();
  }
});
elements.refreshButton.addEventListener("click", async () => {
  if (!confirmDiscard()) {
    return;
  }
  setBusy(true);
  try {
    await loadLibrary();
  } catch (error) {
    showToast(error.message, { error: true });
  } finally {
    setBusy(false);
  }
});
elements.deleteButton.addEventListener("click", deleteSelected);
elements.syncButton.addEventListener("click", syncRemote);

window.addEventListener("anime-editor:request-close", (event) => {
  event.detail.allowed = confirmDiscard();
});

window.addEventListener("anime-editor:discard", () => {
  flushCurrentDraft();
  state.dirty = pendingCount() > 0;
  renderEditor();
});

window.addEventListener("anime-pending:open", (event) => {
  const target = findRecord(event.detail?.recordId, event.detail?.collection ?? null);
  if (!target) {
    return;
  }
  flushCurrentDraft();
  const key = recordKey(target);
  state.selectedId = key;
  if (state.collection !== "all" && state.collection !== recordCollection(target)) {
    state.collection = "all";
    updateScopeButtonLabels(
      state.archivedRecords.length,
      state.watchingRecords.filter((item) => !String(item?.deletedAt ?? "").trim()).length,
    );
  }
  revealRecordPage(key);
  renderRows();
  renderEditor();
});

window.addEventListener("anime-pending:committed", () => {
  refreshPendingDrafts();
  renderPendingPanel();
  renderPendingActions();
});

window.addEventListener("anime-pending:changed", (event) => {
  refreshPendingDrafts();
  updatePendingSummary();
  if (event.detail?.source !== "editor") {
    replaceChildrenSafe("待提交记录", elements.pendingList, ...pendingRows());
  }
});

window.addEventListener("anime-library:edit", (event) => {
  const target = findRecord(event.detail?.recordId, event.detail?.collection ?? null);
  if (!target) {
    return;
  }
  const key = recordKey(target);
  state.selectedId = key;
  state.dirty = false;
  if (state.collection !== "all" && state.collection !== recordCollection(target)) {
    state.collection = "all";
    updateScopeButtonLabels(
      state.archivedRecords.length,
      state.watchingRecords.filter((item) => !String(item?.deletedAt ?? "").trim()).length,
    );
  }
  revealRecordPage(key);
  renderRows();
  renderEditor();
});

window.addEventListener("anime-library:changed", async (event) => {
  try {
    refreshPendingDrafts();
    await loadLibrary({ quiet: true });
    renderPendingPanel();
    const target = findRecord(event.detail?.selectId, event.detail?.collection ?? null);
    if (target) {
      const key = recordKey(target);
      state.selectedId = key;
      state.dirty = false;
      revealRecordPage(key);
      renderRows();
      renderEditor();
    }
  } catch (error) {
    showToast(error.message, { error: true });
  }
});

window.addEventListener("anime-runtime:changed", async () => {
  refreshRuntimeLibrary();
  refreshPendingDrafts();
  renderPendingPanel();
  if (!getRuntime().writable) {
    state.selectedIds.clear();
  }
  try {
    await loadLibrary({ quiet: true });
  } catch (error) {
    showToast(error.message, { error: true, duration: 7000 });
  }
});

window.addEventListener("beforeunload", () => {
  flushCurrentDraft();
});

refreshPendingDrafts();
renderPendingPanel();
renderPendingActions();
loadLibrary({ quiet: true })
  .then(() => renderEditor())
  .catch((error) => {
    showToast(error.message, { error: true, duration: 8000 });
  });
