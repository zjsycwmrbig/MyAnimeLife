import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  compileIndexValidator,
  compileRecordValidator,
  compileWatchingValidator,
  loadLibrary,
  loadSiteConfig,
  loadWatchingLibrary,
} from "./build.mjs";
import {
  buildAnimeIndex,
  createBackupSnapshot,
  serializeJsonl,
} from "./library-data.mjs";
import { createRecordFromCatalog } from "./catalog-data.mjs";
import {
  appendCatalogRecords,
  applyLibraryChanges,
  applyWatchingChanges,
  archiveWatchingRecord,
  removeLibraryRecords,
  removeWatchingRecords,
  updateLibraryRecord,
  updateWatchingRecord,
} from "./admin-data.mjs";
import { WATCHING_JSONL_PATH } from "./watching-data.mjs";
import {
  applySiteSettings,
  siteSettingsPayload,
} from "./site-settings.mjs";
import {
  BANGUMI_CACHE_JSONL_PATH,
  bangumiCacheStatistics,
  mergeBangumiCacheEntries,
  parseBangumiCacheJsonl,
  removeBangumiCacheEntries,
  serializeBangumiCache,
  supplementBangumiCacheEntries,
} from "./bangumi-cache-data.mjs";

const execFileAsync = promisify(execFile);

function cleanString(value) {
  return String(value ?? "").trim();
}

async function writeFileAtomic(filePath, text) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  await fs.writeFile(temporaryPath, text, "utf8");
  await fs.rename(temporaryPath, filePath);
}

async function runGit(root, args) {
  try {
    const { stdout, stderr } = await execFileAsync("git", args, {
      cwd: root,
      encoding: "utf8",
      timeout: 120000,
      maxBuffer: 2 * 1024 * 1024,
    });
    return {
      stdout: stdout.trim(),
      stderr: stderr.trim(),
    };
  } catch (error) {
    const message =
      cleanString(error.stderr) ||
      cleanString(error.stdout) ||
      cleanString(error.message);
    throw new Error(`Git 命令失败: ${message}`);
  }
}

async function existingOrTrackedPaths(root, paths) {
  const relativePaths = paths.map((filePath) => path.relative(root, filePath));
  const existingPaths = [];
  for (const [index, filePath] of paths.entries()) {
    try {
      await fs.access(filePath);
      existingPaths.push(relativePaths[index]);
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error;
      }
    }
  }
  const tracked = await runGit(root, [
    "ls-files",
    "--",
    ...relativePaths,
  ]).catch(() => ({ stdout: "" }));
  return [
    ...new Set([
      ...existingPaths,
      ...tracked.stdout.split("\n").map((entry) => entry.trim()).filter(Boolean),
    ]),
  ];
}

export class LibraryAdminStore {
  constructor(root, options = {}) {
    this.root = path.resolve(root);
    this.now = options.now ?? (() => new Date().toISOString());
  }

  async context() {
    const config = await loadSiteConfig(this.root);
    const bangumiCacheFile =
      config.bangumiCacheFile ?? BANGUMI_CACHE_JSONL_PATH;
    return {
      config,
      configFile: path.join(this.root, "config", "site.json"),
      dataFile: path.join(this.root, config.dataFile),
      indexFile: path.join(this.root, config.indexFile),
      watchingFile: path.join(
        this.root,
        config.watchingFile ?? WATCHING_JSONL_PATH,
      ),
      bangumiCacheFile: path.join(this.root, bangumiCacheFile),
      backupDirectory: path.join(this.root, config.backupDirectory),
    };
  }

  async siteSettings() {
    const context = await this.context();
    return siteSettingsPayload(context.config);
  }

  async saveSiteSettings(input) {
    const context = await this.context();
    const next = applySiteSettings(context.config, input);
    await writeFileAtomic(
      context.configFile,
      `${JSON.stringify(next, null, 2)}\n`,
    );
    return {
      settings: siteSettingsPayload(next),
      file: path.relative(this.root, context.configFile),
    };
  }

  async load() {
    const context = await this.context();
    const [validator, indexValidator, watchingValidator] = await Promise.all([
      compileRecordValidator(this.root),
      compileIndexValidator(this.root),
      compileWatchingValidator(this.root),
    ]);
    const [library, watching] = await Promise.all([
      loadLibrary(this.root, {
        config: context.config,
        validator,
        indexValidator,
      }),
      loadWatchingLibrary(this.root, {
        config: context.config,
        validator: watchingValidator,
      }),
    ]);
    return {
      ...context,
      ...library,
      watchingRecords: watching.records,
      watchingText: watching.dataText,
    };
  }

  async loadBangumiCache() {
    const context = await this.context();
    let text = "";
    try {
      text = await fs.readFile(context.bangumiCacheFile, "utf8");
    } catch (error) {
      if (error.code !== "ENOENT") {
        throw error;
      }
    }
    const entries = parseBangumiCacheJsonl(
      text,
      context.config.bangumiCacheFile,
    );
    return {
      ...bangumiCacheStatistics(entries, text),
      entries,
      text,
      file: path.relative(this.root, context.bangumiCacheFile),
    };
  }

  async saveBangumiCache(input = {}) {
    const context = await this.context();
    const current = await this.loadBangumiCache();
    const mode = cleanString(input.mode) || "merge";
    let entries;
    if (mode === "remove") {
      entries = removeBangumiCacheEntries(
        current.entries,
        input.subjectIds,
      );
    } else if (mode === "replace") {
      if (!Array.isArray(input.entries)) {
        throw new Error("替换 Bangumi 缓存时缺少 entries");
      }
      entries = parseBangumiCacheJsonl(
        serializeBangumiCache(input.entries),
        "提交的 Bangumi 缓存",
      );
    } else if (mode === "merge") {
      if (!Array.isArray(input.entries)) {
        throw new Error("合并 Bangumi 缓存时缺少 entries");
      }
      entries = mergeBangumiCacheEntries(current.entries, input.entries);
    } else if (mode === "supplement") {
      if (!Array.isArray(input.entries)) {
        throw new Error("补充 Bangumi 缓存时缺少 entries");
      }
      entries = supplementBangumiCacheEntries(current.entries, input.entries);
    } else {
      throw new Error(`不支持的 Bangumi 缓存操作：${mode}`);
    }
    const text = serializeBangumiCache(entries);
    const changed = text !== current.text;
    if (changed) {
      await writeFileAtomic(context.bangumiCacheFile, text);
    }
    return {
      ...bangumiCacheStatistics(entries, text),
      entries,
      text,
      file: path.relative(this.root, context.bangumiCacheFile),
      changed,
    };
  }

  async createBackup(library, context, createdAt) {
    if (!library.dataText && !library.indexText) {
      return null;
    }
    await fs.mkdir(context.backupDirectory, { recursive: true });
    const suffix = crypto
      .createHash("sha1")
      .update(`${library.dataText}\n${library.indexText}`)
      .digest("hex")
      .slice(0, 8);
    const safeTime = createdAt.replace(/[:.]/gu, "-");
    const backupName = `library-${safeTime}-${suffix}.json`;
    const backupPath = path.join(context.backupDirectory, backupName);
    const snapshot = createBackupSnapshot({
      animeText: library.dataText,
      indexText: library.indexText,
      createdAt,
    });
    if (!(await fs.stat(backupPath).catch(() => null))) {
      await writeFileAtomic(
        backupPath,
        `${JSON.stringify(snapshot, null, 2)}\n`,
      );
    }
    const entries = await fs.readdir(context.backupDirectory, {
      withFileTypes: true,
    });
    const backups = entries
      .filter(
        (entry) => entry.isFile() && /^library-.*\.json$/u.test(entry.name),
      )
      .map((entry) => entry.name)
      .sort((left, right) => right.localeCompare(left, "en"));
    for (const stale of backups.slice(context.config.backupLimit)) {
      await fs.rm(path.join(context.backupDirectory, stale), { force: true });
    }
    return backupPath;
  }

  async writeLibrary(records, options = {}) {
    const context = await this.context();
    const validator = await compileRecordValidator(this.root);
    const indexValidator = await compileIndexValidator(this.root);
    for (const [position, record] of records.entries()) {
      validator(record, `第 ${position + 1} 条记录`);
    }
    const index = buildAnimeIndex(records);
    for (const [position, entry] of index.entries()) {
      indexValidator(entry, `第 ${position + 1} 条索引`);
    }
    const dataText = serializeJsonl(records);
    const indexText = serializeJsonl(index);
    const current = await this.load();
    const backupPath =
      options.skipBackup || (current.dataText === dataText && current.indexText === indexText)
        ? null
        : await this.createBackup(current, context, this.now());
    await writeFileAtomic(context.dataFile, dataText);
    await writeFileAtomic(context.indexFile, indexText);
    return {
      records,
      index,
      dataText,
      indexText,
      backupPath,
    };
  }

  async writeWatching(records) {
    const context = await this.context();
    const validator = await compileWatchingValidator(this.root);
    for (const [position, record] of records.entries()) {
      validator(record, `在追第 ${position + 1} 条记录`);
    }
    const dataText = serializeJsonl(records);
    await writeFileAtomic(context.watchingFile, dataText);
    return {
      watchingRecords: records,
      watchingText: dataText,
    };
  }

  async saveWatchingRecord(recordId, changes) {
    const library = await this.load();
    const updated = updateWatchingRecord(
      library.watchingRecords ?? [],
      recordId,
      changes,
      this.now(),
    );
    const saved = await this.writeWatching(updated.records);
    return {
      ...saved,
      record: updated.record,
    };
  }

  async deleteWatchingRecords(recordIds) {
    const library = await this.load();
    const result = removeWatchingRecords(
      library.watchingRecords ?? [],
      recordIds,
    );
    return this.writeWatching(result.records);
  }

  async archiveWatchingRecord(recordId, changes = {}) {
    const library = await this.load();
    const result = archiveWatchingRecord(
      library.records,
      library.watchingRecords ?? [],
      recordId,
      changes,
      this.now(),
    );
    const watchingValidator = await compileWatchingValidator(this.root);
    for (const [position, record] of result.watching.records.entries()) {
      watchingValidator(record, `在追第 ${position + 1} 条记录`);
    }
    const saved = await this.writeLibrary(result.records);
    await writeFileAtomic(library.watchingFile, result.watching.dataText);
    return {
      ...saved,
      watchingRecords: result.watching.records,
      record: result.record,
      archivedFromId: result.archivedFromId,
    };
  }

  async saveRecord(recordId, changes) {
    const library = await this.load();
    const updated = updateLibraryRecord(
      library.records,
      recordId,
      changes,
      this.now(),
    );
    const saved = await this.writeLibrary(updated.records);
    return {
      ...saved,
      record: updated.record,
    };
  }

  async addCatalogRecord(catalogItem, changes = {}) {
    const library = await this.load();
    const now = this.now();
    const record = createRecordFromCatalog(catalogItem, changes, now);
    if (library.records.some((entry) => entry.id === record.id)) {
      const error = new Error(`《${record.title}》已经在当前档案中`);
      error.status = 409;
      throw error;
    }

    const existingByExternalId = new Map();
    for (const entry of library.records) {
      for (const [source, id] of Object.entries(entry.externalIds ?? {})) {
        existingByExternalId.set(`${source}:${id}`, entry);
      }
    }
    for (const [source, id] of Object.entries(record.externalIds)) {
      const existing = existingByExternalId.get(`${source}:${id}`);
      if (existing) {
        const error = new Error(
          `该索引已存在于《${existing.title}》中，请勿重复添加`,
        );
        error.status = 409;
        throw error;
      }
    }

    const saved = await this.writeLibrary([...library.records, record]);
    return {
      ...saved,
      record,
    };
  }

  async addCatalogRecords(entries) {
    const library = await this.load();
    const result = appendCatalogRecords(
      library.records,
      entries,
      this.now(),
    );
    if (!result.addedRecords.length) {
      return {
        ...result,
        backupPath: null,
      };
    }

    const saved = await this.writeLibrary(result.records);
    return {
      ...saved,
      addedRecords: result.addedRecords,
      skipped: result.skipped,
    };
  }

  async batchUpdate(edits = [], additions = [], watchingEdits = []) {
    const library = await this.load();
    const now = this.now();
    const result = applyLibraryChanges(
      library.records,
      { edits, additions },
      now,
    );
    const watchingResult = watchingEdits.length
      ? applyWatchingChanges(library.watchingRecords ?? [], watchingEdits, now)
      : {
          records: library.watchingRecords ?? [],
          dataText: library.watchingText ?? "",
          updatedRecords: [],
        };
    const hasLibraryChanges = Boolean(
      result.updatedRecords.length || result.addedRecords.length,
    );
    const hasWatchingChanges = Boolean(watchingResult.updatedRecords.length);
    if (!hasLibraryChanges && !hasWatchingChanges) {
      return {
        ...result,
        updatedWatchingRecords: [],
        records: library.records,
        index: library.index,
        watchingRecords: library.watchingRecords ?? [],
        backupPath: null,
        changed: false,
      };
    }
    const savedLibrary = hasLibraryChanges
      ? await this.writeLibrary(result.records)
      : {
          records: library.records,
          index: library.index,
          backupPath: null,
        };
    const savedWatching = hasWatchingChanges
      ? await this.writeWatching(watchingResult.records)
      : { watchingRecords: library.watchingRecords ?? [] };
    return {
      ...savedLibrary,
      ...savedWatching,
      updatedRecords: result.updatedRecords,
      updatedWatchingRecords: watchingResult.updatedRecords,
      addedRecords: result.addedRecords,
      skipped: result.skipped,
      changed: true,
    };
  }

  async deleteRecords(recordIds) {
    const library = await this.load();
    const result = removeLibraryRecords(library.records, recordIds);
    return this.writeLibrary(result.records);
  }

  async gitStatus() {
    const context = await this.context();
    const paths = [
      context.configFile,
      context.dataFile,
      context.indexFile,
      context.watchingFile,
      context.bangumiCacheFile,
      context.backupDirectory,
    ];
    const scopedPaths = await existingOrTrackedPaths(this.root, paths);
    const [branch, remote, status] = await Promise.all([
      runGit(this.root, ["branch", "--show-current"]),
      runGit(this.root, ["remote", "get-url", "origin"]).catch(() => ({
        stdout: "",
        stderr: "",
      })),
      scopedPaths.length
        ? runGit(this.root, [
            "status",
            "--short",
            "--untracked-files=all",
            "--",
            ...scopedPaths,
          ])
        : Promise.resolve({ stdout: "", stderr: "" }),
    ]);
    return {
      branch: branch.stdout || "(detached)",
      remote: remote.stdout,
      dirty: Boolean(status.stdout),
      changes: status.stdout ? status.stdout.split("\n") : [],
    };
  }

  async sync(message = "") {
    const status = await this.gitStatus();
    if (!status.remote) {
      throw new Error("当前仓库没有配置 origin 远端");
    }
    const context = await this.context();
    const paths = [
      context.configFile,
      context.dataFile,
      context.indexFile,
      context.watchingFile,
      context.bangumiCacheFile,
      context.backupDirectory,
    ];
    const scopedPaths = await existingOrTrackedPaths(this.root, paths);
    if (!scopedPaths.length) {
      throw new Error("当前仓库没有可同步的数据文件");
    }
    await runGit(this.root, ["add", "-A", "--", ...scopedPaths]);
    const staged = await runGit(this.root, [
      "diff",
      "--cached",
      "--name-only",
      "--",
      ...scopedPaths,
    ]);
    const hasStagedChanges = Boolean(staged.stdout);
    let commit = "";
    if (hasStagedChanges) {
      const commitMessage =
        cleanString(message) ||
        `chore(data): sync anime library ${this.now().slice(0, 10)}`;
      await runGit(this.root, ["commit", "-m", commitMessage]);
      const head = await runGit(this.root, ["rev-parse", "--short", "HEAD"]);
      commit = head.stdout;
    }
    const push = await runGit(this.root, ["push"]);
    return {
      commit,
      pushed: true,
      output: [push.stdout, push.stderr].filter(Boolean).join("\n"),
      branch: status.branch,
    };
  }
}
