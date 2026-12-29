import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, renameSync, rmSync, statfsSync, writeFileSync } from "node:fs";
import { copyFile, lstat, mkdir, readFile, readdir, rm, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";

export const CACHE_DIR_MAX_LENGTH = 184;
export const MIGRATION_COPY_CONCURRENCY = 6;
export const MIGRATION_MARKER_FILE = ".mlionix-migration-in-progress.json";
export const DISK_SAFETY_MARGIN_BYTES = 128 * 1024 * 1024;

export const OS_METADATA_NOISE = new Set(["desktop.ini", "thumbs.db", ".ds_store"]);
export const TRANSIENT_PROCESS_LOCKS = new Set([
  "SingletonLock",
  "SingletonCookie",
  "SingletonSocket",
  "lockfile",
  ".parentlock",
]);

/**
 * Critical profile subdirectories and files that carry login sessions, browser
 * extensions, wallets, IndexedDB, Local Storage, cookies, and Chromium prefs.
 * These MUST NEVER be skipped during migration or deleted by cache cleanup.
 */
export const PROTECTED_PROFILE_DATA_SUBDIRS: readonly string[] = [
  "Default/Local Extension Settings",
  "Default/Sync Extension Settings",
  "Default/Extension State",
  "Default/Extension Rules",
  "Default/IndexedDB",
  "Default/Local Storage",
  "Default/Network",
  "Default/Cookies",
  "Default/Preferences",
  "Default/Secure Preferences",
  "Local State",
];

/**
 * Rebuildable browser web/shader/crash caches that MAY optionally be skipped
 * during directory migration when the user explicitly opts in for speed.
 * Strictly disjoint from PROTECTED_PROFILE_DATA_SUBDIRS.
 */
export const SKIPPABLE_REBUILDABLE_CACHE_SUBDIRS: readonly string[] = [
  "Default/Cache",
  "Default/Code Cache",
  "Default/GPUCache",
  "Default/GrShaderCache",
  "Default/DawnGraphiteCache",
  "Default/DawnWebGPUCache",
  "Default/DawnCache",
  "ShaderCache",
  "GrShaderCache",
  "GraphiteDawnCache",
  "Crashpad",
  "BrowserMetrics",
  "component_crx_cache",
  "cache2",
  "startupCache",
  "shader-cache",
];

const SKIPPABLE_CACHE_SET = new Set(SKIPPABLE_REBUILDABLE_CACHE_SUBDIRS.map((p) => p.toLowerCase()));
const HASH_EXACT_RELPATHS = new Set(["local state", "default/preferences"]);
const BACKUP_NAME_PATTERNS: readonly RegExp[] = [
  /^profiles\.\d{8,14}$/i,
  /\.backup\.\d+$/i,
  /\.pre-restore\.\d+$/i,
  /^mlionix-profiles\.\d+/i,
];

export type CacheMigrationMode = "migrate" | "switch_only" | "restore_backup";
export type CacheMigrationPhase =
  | "idle"
  | "closing_browsers"
  | "scanning"
  | "copying"
  | "verifying"
  | "switching"
  | "rolling_back"
  | "completed"
  | "failed"
  | "cancelled";

export interface CacheCriticalAssetSummary {
  verifiedProfiles: number;
  profilesWithExtensionData: number;
  verifiedAssetFiles: number;
  sha256CheckedFiles: number;
  mismatches: string[];
}

export interface CacheDirInspection {
  targetDir: string;
  previousDir: string;
  exists: boolean;
  writable: boolean;
  isEmpty: boolean;
  looksLikeProfileRoot: boolean;
  targetProfileCount: number;
  targetExtensionProfileCount: number;
  sourceProfileCount: number;
  sourceExtensionProfileCount: number;
  sourceFiles: number;
  sourceBytes: number;
  sourceSkippableCacheBytes: number;
  targetFreeBytes: number | null;
  runningProfileCount: number;
  runningTempEnvCount: number;
  canMigrate: boolean;
  canSwitchDirect: boolean;
  warnings: string[];
  error?: string;
}

export interface CacheBackupEntry {
  path: string;
  name: string;
  parentDir: string;
  kind: "backup" | "pre_restore" | "default_root";
  profileCount: number;
  extensionProfileCount: number;
  totalBytes: number;
  createdAt: number;
}

export interface CacheMigrationResult {
  mode: CacheMigrationMode;
  changed: boolean;
  previousDir: string;
  currentDir: string;
  oldDirBackup?: string;
  restoredFromBackup?: string;
  migratedFiles: number;
  migratedBytes: number;
  skippedCacheFiles: number;
  skippedCacheBytes: number;
  assetSummary: CacheCriticalAssetSummary;
  restartRequired: boolean;
}

export interface CacheMigrationJobState {
  jobId: string;
  mode: CacheMigrationMode;
  phase: CacheMigrationPhase;
  active: boolean;
  sourceDir: string;
  targetDir: string;
  skipRebuildableCaches: boolean;
  totalFiles: number;
  copiedFiles: number;
  skippedFiles: number;
  totalBytes: number;
  copiedBytes: number;
  percent: number;
  speedBytesPerSec: number;
  currentProfile: string;
  startedAt: number;
  updatedAt: number;
  finishedAt: number;
  error?: string;
  result?: CacheMigrationResult;
}

export class CacheMigrationError extends Error {
  constructor(
    message: string,
    readonly status: number = 400,
    readonly runningCount?: number,
  ) {
    super(message);
    this.name = "CacheMigrationError";
  }
}

export function formatMigrationTimestamp(now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
}

function normPath(p: string): string {
  const r = resolve(p);
  return process.platform === "win32" ? r.toLowerCase() : r;
}

function eqPath(a: string, b: string): boolean {
  return normPath(a) === normPath(b);
}

function startsWithPath(child: string, parent: string): boolean {
  const rChild = resolve(child);
  const rParent = resolve(parent);
  const prefix = rParent.endsWith(sep) ? rParent : rParent + sep;
  return process.platform === "win32"
    ? rChild.toLowerCase().startsWith(prefix.toLowerCase())
    : rChild.startsWith(prefix);
}

function toPosixRel(from: string, to: string): string {
  return relative(from, to).split(sep).join("/");
}

function isSkippableCachePath(relFromRoot: string): boolean {
  const parts = relFromRoot.split("/");
  if (parts.length < 2) return false;
  // Relative to the top-level profile directory: e.g. "<profileId>/Default/Cache/..."
  const subParts = parts.slice(1);
  for (let i = 1; i <= subParts.length; i++) {
    const candidate = subParts.slice(0, i).join("/").toLowerCase();
    if (SKIPPABLE_CACHE_SET.has(candidate)) {
      return true;
    }
  }
  return false;
}

function isProtectedAssetPath(relFromProfile: string): boolean {
  const lower = relFromProfile.toLowerCase();
  for (const prot of PROTECTED_PROFILE_DATA_SUBDIRS) {
    const p = prot.toLowerCase();
    if (lower === p || lower.startsWith(`${p}/`)) return true;
  }
  return false;
}

function dirHasNonEmptyFiles(dir: string): boolean {
  if (!existsSync(dir)) return false;
  try {
    const entries = readdirSync(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (TRANSIENT_PROCESS_LOCKS.has(entry.name) || OS_METADATA_NOISE.has(entry.name.toLowerCase())) continue;
      const full = join(dir, entry.name);
      if (entry.isFile()) return true;
      if (entry.isDirectory() && dirHasNonEmptyFiles(full)) return true;
    }
  } catch {
    return false;
  }
  return false;
}

export function profileDirHasExtensionData(profileDir: string): boolean {
  return (
    dirHasNonEmptyFiles(join(profileDir, "Default", "Local Extension Settings")) ||
    dirHasNonEmptyFiles(join(profileDir, "Default", "Sync Extension Settings")) ||
    dirHasNonEmptyFiles(join(profileDir, "Default", "IndexedDB"))
  );
}

export function isLikelyProfileDir(dirPath: string): boolean {
  if (!existsSync(dirPath)) return false;
  return (
    existsSync(join(dirPath, "Default", "Preferences")) ||
    existsSync(join(dirPath, "Default", "Cookies")) ||
    existsSync(join(dirPath, "Default", "Network", "Cookies")) ||
    existsSync(join(dirPath, "Default", "Local Extension Settings")) ||
    existsSync(join(dirPath, "Local State")) ||
    existsSync(join(dirPath, "prefs.js"))
  );
}

function countProfileDirsSync(
  rootDir: string,
  knownProfileIds?: ReadonlySet<string>,
): { profileCount: number; extensionProfileCount: number } {
  if (!existsSync(rootDir)) return { profileCount: 0, extensionProfileCount: 0 };
  let profileCount = 0;
  let extensionProfileCount = 0;
  try {
    for (const entry of readdirSync(rootDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      if (entry.name.startsWith("_") || entry.name.startsWith(".")) continue;
      const full = join(rootDir, entry.name);
      const matchesKnown = knownProfileIds ? knownProfileIds.has(entry.name) : false;
      if (matchesKnown || isLikelyProfileDir(full)) {
        profileCount++;
        if (profileDirHasExtensionData(full)) extensionProfileCount++;
      }
    }
  } catch {}
  return { profileCount, extensionProfileCount };
}

async function sha256File(filePath: string): Promise<string> {
  const hash = createHash("sha256");
  hash.update(await readFile(filePath));
  return hash.digest("hex");
}

function isTransientFsError(err: unknown): boolean {
  const code = (err as { code?: string } | null)?.code ?? "";
  return code === "EBUSY" || code === "EAGAIN" || code === "EMFILE" || code === "ENFILE" || code === "EPERM";
}

async function sleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

async function copyFileWithRetry(src: string, dst: string, expectedSize: number, signal?: AbortSignal): Promise<void> {
  const maxAttempts = 3;
  let lastErr: unknown;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (signal?.aborted) throw new Error("操作已取消");
    try {
      await copyFile(src, dst);
      const dstSt = await stat(dst);
      if (dstSt.size !== expectedSize) {
        throw new Error(`文件校验失败（大小不一致）：${basename(src)} (${dstSt.size} != ${expectedSize})`);
      }
      return;
    } catch (err) {
      lastErr = err;
      if (attempt < maxAttempts && isTransientFsError(err) && !signal?.aborted) {
        await sleep(150 * attempt);
        continue;
      }
      break;
    }
  }
  const msg = lastErr instanceof Error ? lastErr.message : String(lastErr);
  throw new Error(`复制文件失败：${src} -> ${dst}（${msg}）`);
}

interface ScannedFile {
  srcFull: string;
  relPath: string;
  size: number;
  profileName: string;
}

export interface TreeScanStats {
  files: ScannedFile[];
  totalBytes: number;
  skippedCacheFiles: number;
  skippedCacheBytes: number;
  topLevelEntries: string[];
  profileDirs: string[];
  profileExtensionFlags: Map<string, boolean>;
}

export async function scanProfileTree(
  rootDir: string,
  opts?: {
    skipRebuildableCaches?: boolean;
    signal?: AbortSignal;
    log?: (msg: string) => void;
  },
): Promise<TreeScanStats> {
  const files: ScannedFile[] = [];
  const topLevelEntries: string[] = [];
  const profileDirs: string[] = [];
  const profileExtensionFlags = new Map<string, boolean>();
  let totalBytes = 0;
  let skippedCacheFiles = 0;
  let skippedCacheBytes = 0;
  const skipCaches = opts?.skipRebuildableCaches === true;
  const resolvedRoot = resolve(rootDir);

  if (!existsSync(resolvedRoot)) {
    return {
      files,
      totalBytes,
      skippedCacheFiles,
      skippedCacheBytes,
      topLevelEntries,
      profileDirs,
      profileExtensionFlags,
    };
  }

  const walk = async (dir: string, profileName: string) => {
    if (opts?.signal?.aborted) throw new Error("操作已取消");
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (opts?.signal?.aborted) throw new Error("操作已取消");
      if (entry.name === MIGRATION_MARKER_FILE || TRANSIENT_PROCESS_LOCKS.has(entry.name)) continue;
      const full = join(dir, entry.name);
      const rel = toPosixRel(resolvedRoot, full);
      const st = await lstat(full);

      if (st.isSymbolicLink()) {
        opts?.log?.(`cache-migration: skipping symlink/junction ${rel}`);
        continue;
      }

      if (st.isDirectory()) {
        if (skipCaches && isSkippableCachePath(rel)) {
          // Count skipped cache bytes best-effort without risking protected data
          const relFromProf = rel.split("/").slice(1).join("/");
          if (!isProtectedAssetPath(relFromProf)) {
            await countSkippedDir(full);
            continue;
          }
        }
        await walk(full, profileName);
      } else if (st.isFile()) {
        if (skipCaches && isSkippableCachePath(rel)) {
          const relFromProf = rel.split("/").slice(1).join("/");
          if (!isProtectedAssetPath(relFromProf)) {
            skippedCacheFiles += 1;
            skippedCacheBytes += st.size;
            continue;
          }
        }
        files.push({ srcFull: full, relPath: rel, size: st.size, profileName });
        totalBytes += st.size;
      }
    }
  };

  const countSkippedDir = async (dir: string) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      try {
        const st = await lstat(full);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) await countSkippedDir(full);
        else if (st.isFile()) {
          skippedCacheFiles += 1;
          skippedCacheBytes += st.size;
        }
      } catch {}
    }
  };

  const topEntries = await readdir(resolvedRoot, { withFileTypes: true });
  for (const entry of topEntries) {
    if (entry.name === MIGRATION_MARKER_FILE || TRANSIENT_PROCESS_LOCKS.has(entry.name)) continue;
    const full = join(resolvedRoot, entry.name);
    const st = await lstat(full);
    if (st.isSymbolicLink()) {
      opts?.log?.(`cache-migration: skipping top-level symlink ${entry.name}`);
      continue;
    }
    topLevelEntries.push(entry.name);
    if (st.isDirectory()) {
      if (!entry.name.startsWith("_") && !entry.name.startsWith(".") && isLikelyProfileDir(full)) {
        profileDirs.push(entry.name);
        profileExtensionFlags.set(entry.name, profileDirHasExtensionData(full));
      }
      await walk(full, entry.name);
    } else if (st.isFile()) {
      files.push({ srcFull: full, relPath: entry.name, size: st.size, profileName: "" });
      totalBytes += st.size;
    }
  }

  return {
    files,
    totalBytes,
    skippedCacheFiles,
    skippedCacheBytes,
    topLevelEntries,
    profileDirs,
    profileExtensionFlags,
  };
}

export async function verifyCriticalAssets(
  srcRoot: string,
  dstRoot: string,
  scan: TreeScanStats,
  opts?: { signal?: AbortSignal },
): Promise<CacheCriticalAssetSummary> {
  const mismatches: string[] = [];
  let verifiedAssetFiles = 0;
  let sha256CheckedFiles = 0;
  let profilesWithExtensionData = 0;

  // Group Local Extension Settings files per profile so we SHA-256 check first & largest per profile
  const extFilesByProfile = new Map<string, ScannedFile[]>();
  const exactHashFiles: ScannedFile[] = [];

  for (const f of scan.files) {
    if (opts?.signal?.aborted) throw new Error("操作已取消");
    const slash = f.relPath.indexOf("/");
    const relFromProf = slash >= 0 ? f.relPath.slice(slash + 1) : f.relPath;
    if (!isProtectedAssetPath(relFromProf)) continue;

    const dstFull = join(dstRoot, ...f.relPath.split("/"));
    try {
      const dstSt = await stat(dstFull);
      if (dstSt.size !== f.size) {
        mismatches.push(`大小不一致: ${f.relPath} (${dstSt.size} != ${f.size})`);
      } else {
        verifiedAssetFiles += 1;
      }
    } catch {
      mismatches.push(`目标缺失关键文件: ${f.relPath}`);
      continue;
    }

    const lowerRelFromProf = relFromProf.toLowerCase();
    if (HASH_EXACT_RELPATHS.has(lowerRelFromProf)) {
      exactHashFiles.push(f);
    } else if (lowerRelFromProf.startsWith("default/local extension settings/")) {
      const arr = extFilesByProfile.get(f.profileName) ?? [];
      arr.push(f);
      extFilesByProfile.set(f.profileName, arr);
    }
  }

  for (const prof of scan.profileDirs) {
    if (scan.profileExtensionFlags.get(prof)) profilesWithExtensionData += 1;
  }

  const hashTargets: ScannedFile[] = [...exactHashFiles];
  for (const arr of extFilesByProfile.values()) {
    if (arr.length === 0) continue;
    hashTargets.push(arr[0]!);
    if (arr.length > 1) {
      let largest = arr[0]!;
      for (const item of arr) {
        if (item.size > largest.size) largest = item;
      }
      if (largest !== arr[0]) hashTargets.push(largest);
    }
  }

  for (const f of hashTargets) {
    if (opts?.signal?.aborted) throw new Error("操作已取消");
    const dstFull = join(dstRoot, ...f.relPath.split("/"));
    try {
      const [h1, h2] = await Promise.all([sha256File(f.srcFull), sha256File(dstFull)]);
      if (h1 !== h2) {
        mismatches.push(`SHA-256 校验失败: ${f.relPath}`);
      } else {
        sha256CheckedFiles += 1;
      }
    } catch (err) {
      mismatches.push(`SHA-256 读取失败: ${f.relPath} (${err instanceof Error ? err.message : String(err)})`);
    }
  }

  return {
    verifiedProfiles: scan.profileDirs.length,
    profilesWithExtensionData,
    verifiedAssetFiles,
    sha256CheckedFiles,
    mismatches,
  };
}

export async function copyTreeVerified(
  srcDir: string,
  dstDir: string,
  opts?: {
    skipRebuildableCaches?: boolean;
    concurrency?: number;
    signal?: AbortSignal;
    log?: (msg: string) => void;
    onScanComplete?: (scan: TreeScanStats) => void;
    onProgress?: (p: {
      copiedFiles: number;
      totalFiles: number;
      copiedBytes: number;
      totalBytes: number;
      currentProfile: string;
      speedBytesPerSec: number;
    }) => void;
    onPhase?: (phase: "scanning" | "copying" | "verifying") => void;
  },
): Promise<{
  scan: TreeScanStats;
  copiedFiles: number;
  copiedBytes: number;
  assetSummary: CacheCriticalAssetSummary;
  createdTopLevel: string[];
}> {
  const srcRoot = resolve(srcDir);
  const dstRoot = resolve(dstDir);
  mkdirSync(dstRoot, { recursive: true });

  opts?.onPhase?.("scanning");
  const scan = await scanProfileTree(srcRoot, {
    skipRebuildableCaches: opts?.skipRebuildableCaches,
    signal: opts?.signal,
    log: opts?.log,
  });
  opts?.onScanComplete?.(scan);

  const createdTopLevel = [...scan.topLevelEntries];
  const markerPath = join(dstRoot, MIGRATION_MARKER_FILE);
  try {
    writeFileSync(
      markerPath,
      JSON.stringify({ source: srcRoot, target: dstRoot, startedAt: Date.now(), expectedFiles: scan.files.length }),
      "utf8",
    );
  } catch {}

  const startedAt = Date.now();
  let copiedFiles = 0;
  let copiedBytes = 0;
  let nextIdx = 0;
  let firstError: Error | null = null;
  const madeDirs = new Set<string>();
  const ensureDir = async (dir: string) => {
    if (madeDirs.has(dir)) return;
    await mkdir(dir, { recursive: true });
    madeDirs.add(dir);
  };

  try {
    // Ensure top-level directories exist even if they happen to be empty
    for (const top of scan.topLevelEntries) {
      const st = await lstat(join(srcRoot, top)).catch(() => null);
      if (st?.isDirectory()) await ensureDir(join(dstRoot, top));
    }

    opts?.onPhase?.("copying");
    const workerCount = Math.max(1, Math.min(opts?.concurrency ?? MIGRATION_COPY_CONCURRENCY, Math.max(1, scan.files.length)));
    let lastEmit = 0;
    const emitProgress = (currentProfile: string, force = false) => {
      const now = Date.now();
      if (!force && now - lastEmit < 120) return;
      lastEmit = now;
      const elapsedSec = Math.max(0.05, (now - startedAt) / 1000);
      opts?.onProgress?.({
        copiedFiles,
        totalFiles: scan.files.length,
        copiedBytes,
        totalBytes: scan.totalBytes,
        currentProfile,
        speedBytesPerSec: copiedBytes / elapsedSec,
      });
    };

    const workers = Array.from({ length: workerCount }, async () => {
      while (true) {
        if (firstError || opts?.signal?.aborted) return;
        const idx = nextIdx++;
        if (idx >= scan.files.length) return;
        const file = scan.files[idx]!;
        const dstFull = join(dstRoot, ...file.relPath.split("/"));
        try {
          await ensureDir(dirname(dstFull));
          await copyFileWithRetry(file.srcFull, dstFull, file.size, opts?.signal);
          copiedFiles += 1;
          copiedBytes += file.size;
          emitProgress(file.profileName);
        } catch (err) {
          if (!firstError) {
            firstError = err instanceof Error ? err : new Error(String(err));
          }
          return;
        }
      }
    });

    await Promise.all(workers);
    if (opts?.signal?.aborted) throw new Error("操作已取消");
    if (firstError) throw firstError;
    emitProgress("", true);

    try {
      rmSync(markerPath, { force: true });
    } catch {}

    opts?.onPhase?.("verifying");
    for (const top of scan.topLevelEntries) {
      if (!existsSync(join(dstRoot, top))) {
        throw new Error(`迁移后读回校验失败，目标目录缺少：${top}`);
      }
    }
    if (copiedFiles !== scan.files.length || copiedBytes !== scan.totalBytes) {
      throw new Error(
        `迁移后总量校验不一致（预期 ${scan.files.length} 个文件 / ${scan.totalBytes} B，实际 ${copiedFiles} 个文件 / ${copiedBytes} B）`,
      );
    }

    const assetSummary = await verifyCriticalAssets(srcRoot, dstRoot, scan, { signal: opts?.signal });
    if (assetSummary.mismatches.length > 0) {
      throw new Error(`关键资产（插件/钱包/登录态）校验未通过：${assetSummary.mismatches.slice(0, 3).join("；")}`);
    }

    return { scan, copiedFiles, copiedBytes, assetSummary, createdTopLevel };
  } catch (err) {
    try { rmSync(markerPath, { force: true }); } catch {}
    throw err;
  }
}

async function computeDirSizeAsync(rootDir: string): Promise<number> {
  if (!existsSync(rootDir)) return 0;
  let total = 0;
  const walk = async (dir: string) => {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry.name);
      try {
        const st = await lstat(full);
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) await walk(full);
        else if (st.isFile()) total += st.size;
      } catch {}
    }
  };
  await walk(rootDir);
  return total;
}

export async function discoverBackups(
  currentDataRoot: string,
  defaultDataRoot: string,
  knownProfileIds?: ReadonlySet<string>,
): Promise<CacheBackupEntry[]> {
  const cur = resolve(currentDataRoot);
  const def = resolve(defaultDataRoot);
  const parents = new Set<string>([dirname(cur), dirname(def)]);
  const seen = new Set<string>();
  const results: CacheBackupEntry[] = [];

  const consider = async (fullPath: string, kind: CacheBackupEntry["kind"]) => {
    const resolved = resolve(fullPath);
    const key = normPath(resolved);
    if (seen.has(key) || eqPath(resolved, cur) || !existsSync(resolved)) return;
    seen.add(key);
    const { profileCount, extensionProfileCount } = countProfileDirsSync(resolved, knownProfileIds);
    const topItems = (() => {
      try {
        return readdirSync(resolved).filter((n) => !OS_METADATA_NOISE.has(n.toLowerCase()));
      } catch {
        return [];
      }
    })();
    if (topItems.length === 0) return;
    if (profileCount === 0 && kind === "default_root") return;
    const st = await stat(resolved).catch(() => null);
    const totalBytes = await computeDirSizeAsync(resolved);
    results.push({
      path: resolved,
      name: basename(resolved),
      parentDir: dirname(resolved),
      kind,
      profileCount,
      extensionProfileCount,
      totalBytes,
      createdAt: st ? Math.floor(st.mtimeMs) : Date.now(),
    });
  };

  for (const parent of parents) {
    if (!existsSync(parent)) continue;
    let entries;
    try {
      entries = readdirSync(parent, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (!BACKUP_NAME_PATTERNS.some((re) => re.test(entry.name))) continue;
      const full = join(parent, entry.name);
      const kind: CacheBackupEntry["kind"] = /\.pre-restore\.\d+$/i.test(entry.name) ? "pre_restore" : "backup";
      await consider(full, kind);
    }
  }

  if (!eqPath(cur, def) && existsSync(def)) {
    await consider(def, "default_root");
  }

  results.sort((a, b) => b.createdAt - a.createdAt);
  return results;
}

export async function deleteBackupDir(
  backupPath: string,
  currentDataRoot: string,
  defaultDataRoot: string,
  knownProfileIds?: ReadonlySet<string>,
): Promise<{ deleted: boolean; path: string }> {
  const target = resolve(backupPath);
  if (eqPath(target, currentDataRoot) || eqPath(target, defaultDataRoot)) {
    throw new CacheMigrationError("拒绝删除当前正在使用或默认的系统环境目录", 403);
  }
  const backups = await discoverBackups(currentDataRoot, defaultDataRoot, knownProfileIds);
  const matched = backups.find((b) => eqPath(b.path, target));
  if (!matched) {
    throw new CacheMigrationError("该目录不在已识别的安全备份列表中，已拒绝删除", 403);
  }
  await rm(matched.path, { recursive: true, force: true });
  if (existsSync(matched.path)) {
    throw new CacheMigrationError("删除后读回验证失败，目录可能被其他程序占用，请关闭占用后重试", 409);
  }
  return { deleted: true, path: matched.path };
}

export async function inspectTargetDir(opts: {
  targetDir: string;
  currentDataRoot: string;
  knownProfileIds?: ReadonlySet<string>;
  runningProfileCount?: number;
  runningTempEnvCount?: number;
}): Promise<CacheDirInspection> {
  const trimmed = opts.targetDir.trim();
  const previousDir = resolve(opts.currentDataRoot);
  const runningProfileCount = opts.runningProfileCount ?? 0;
  const runningTempEnvCount = opts.runningTempEnvCount ?? 0;
  const warnings: string[] = [];

  const base: CacheDirInspection = {
    targetDir: trimmed ? resolve(trimmed) : "",
    previousDir,
    exists: false,
    writable: false,
    isEmpty: false,
    looksLikeProfileRoot: false,
    targetProfileCount: 0,
    targetExtensionProfileCount: 0,
    sourceProfileCount: 0,
    sourceExtensionProfileCount: 0,
    sourceFiles: 0,
    sourceBytes: 0,
    sourceSkippableCacheBytes: 0,
    targetFreeBytes: null,
    runningProfileCount,
    runningTempEnvCount,
    canMigrate: false,
    canSwitchDirect: false,
    warnings,
  };

  if (!trimmed) {
    return { ...base, error: "缓存目录不能为空" };
  }
  if (trimmed.length > CACHE_DIR_MAX_LENGTH) {
    return { ...base, error: `路径长度超过 ${CACHE_DIR_MAX_LENGTH} 个字符，请重新选择更短的目录` };
  }
  const target = resolve(trimmed);
  base.targetDir = target;

  if (dirname(target) === target) {
    return {
      ...base,
      error: "不能直接选择磁盘根目录作为环境保存位置，请在盘内新建专用子文件夹（例如 F:\\MlioNix-profiles）",
    };
  }
  if (eqPath(target, previousDir)) {
    return { ...base, exists: true, writable: true, error: "选择的目录与当前保存目录一致，无需变更" };
  }
  if (startsWithPath(target, previousDir)) {
    return { ...base, error: "新目录不能位于原目录内部，请选择其他路径" };
  }
  if (startsWithPath(previousDir, target)) {
    return { ...base, error: "新目录不能包含原目录，请选择独立的文件夹" };
  }

  // Probe write access
  try {
    base.exists = existsSync(target);
    if (!base.exists) mkdirSync(target, { recursive: true });
    const probe = join(target, `.mlionix-write-probe-${Date.now()}`);
    writeFileSync(probe, "ok", "utf8");
    rmSync(probe, { force: true });
    base.writable = true;
    // If we created a fresh empty dir just for probing, keep it only if it's the target
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    return {
      ...base,
      error: /EACCES|EPERM|permission denied|not permitted|read-only/i.test(msg)
        ? "此路径无写入权限，请选择其他路径"
        : `无法创建或写入目标目录：${msg}`,
    };
  }

  const targetEntries = readdirSync(target).filter((name) => !OS_METADATA_NOISE.has(name.toLowerCase()));
  base.isEmpty = targetEntries.length === 0;
  if (!base.isEmpty) {
    const tc = countProfileDirsSync(target, opts.knownProfileIds);
    base.targetProfileCount = tc.profileCount;
    base.targetExtensionProfileCount = tc.extensionProfileCount;
    base.looksLikeProfileRoot = tc.profileCount > 0;
  }

  // Scan source summary (including skippable cache bytes for informed choice)
  if (existsSync(previousDir)) {
    const srcCounts = countProfileDirsSync(previousDir, opts.knownProfileIds);
    base.sourceProfileCount = srcCounts.profileCount;
    base.sourceExtensionProfileCount = srcCounts.extensionProfileCount;
    const scan = await scanProfileTree(previousDir, { skipRebuildableCaches: true });
    base.sourceFiles = scan.files.length + scan.skippedCacheFiles;
    base.sourceBytes = scan.totalBytes + scan.skippedCacheBytes;
    base.sourceSkippableCacheBytes = scan.skippedCacheBytes;
  }

  try {
    const fsInfo = statfsSync(target);
    const free = Number(fsInfo.bavail) * Number(fsInfo.bsize);
    if (Number.isFinite(free)) base.targetFreeBytes = free;
  } catch {}

  if (runningProfileCount > 0 || runningTempEnvCount > 0) {
    warnings.push(`检测到 ${runningProfileCount} 个主环境与 ${runningTempEnvCount} 个临时环境正在运行，迁移或切换前需先安全关闭`);
  }

  if (base.isEmpty) {
    const needed = base.sourceBytes + DISK_SAFETY_MARGIN_BYTES;
    if (base.targetFreeBytes !== null && base.sourceBytes > 0 && base.targetFreeBytes < needed) {
      const freeMb = Math.floor(base.targetFreeBytes / 1_048_576);
      const reqMb = Math.ceil(needed / 1_048_576);
      return {
        ...base,
        error: `目标磁盘可用空间不足（至少需 ${reqMb} MB，当前仅剩 ${freeMb} MB）`,
      };
    }
    base.canMigrate = true;
  } else if (base.looksLikeProfileRoot) {
    base.canSwitchDirect = true;
    warnings.push(`目标目录已有 ${base.targetProfileCount} 个环境目录（含 ${base.targetExtensionProfileCount} 个插件/钱包数据环境），可选择「直接切换指向该目录（不覆盖）」`);
  } else {
    return {
      ...base,
      error: "目标目录非空且未识别到 MlioNix 环境数据，请选择一个空文件夹以避免覆盖已有文件",
    };
  }

  return base;
}

export interface StartCacheMigrationOptions {
  mode: CacheMigrationMode;
  targetDir?: string;
  backupPath?: string;
  skipRebuildableCaches?: boolean;
  closeRunning?: boolean;
  currentDataRoot: string;
  defaultDataRoot: string;
  knownProfileIds?: ReadonlySet<string>;
  getRunningCounts?: () => { main: number; temp: number };
  closeAllBrowsersFn?: () => Promise<void>;
  onCommit?: (newDataRoot: string) => void | Promise<void>;
}

export class CacheMigrationManager {
  private job: CacheMigrationJobState | null = null;
  private abortController: AbortController | null = null;

  constructor(private readonly log: (msg: string) => void = () => {}) {}

  getJobState(): CacheMigrationJobState | null {
    return this.job ? { ...this.job } : null;
  }

  cancelJob(): CacheMigrationJobState | null {
    if (this.abortController && this.job?.active) {
      this.abortController.abort();
      this.job.phase = "rolling_back";
      this.job.updatedAt = Date.now();
    }
    return this.getJobState();
  }

  startJob(opts: StartCacheMigrationOptions): CacheMigrationJobState {
    if (this.job?.active) {
      throw new CacheMigrationError("已有正在进行的缓存迁移或恢复任务，请等待完成或先取消", 409);
    }

    const mode = opts.mode;
    const previous = resolve(opts.currentDataRoot);
    const target = mode === "restore_backup"
      ? previous
      : resolve((opts.targetDir ?? "").trim());
    const sourceDir = mode === "restore_backup"
      ? resolve((opts.backupPath ?? "").trim())
      : previous;

    const ac = new AbortController();
    this.abortController = ac;
    const now = Date.now();
    const state: CacheMigrationJobState = {
      jobId: `cm_${randomUUID().replace(/-/g, "").slice(0, 10)}`,
      mode,
      phase: "scanning",
      active: true,
      sourceDir,
      targetDir: target,
      skipRebuildableCaches: opts.skipRebuildableCaches === true,
      totalFiles: 0,
      copiedFiles: 0,
      skippedFiles: 0,
      totalBytes: 0,
      copiedBytes: 0,
      percent: 0,
      speedBytesPerSec: 0,
      currentProfile: "",
      startedAt: now,
      updatedAt: now,
      finishedAt: 0,
    };
    this.job = state;

    void this.runJob(state, opts, ac.signal).finally(() => {
      if (this.abortController === ac) this.abortController = null;
    });

    return { ...state };
  }

  private async runJob(
    state: CacheMigrationJobState,
    opts: StartCacheMigrationOptions,
    signal: AbortSignal,
  ): Promise<void> {
    const update = (patch: Partial<CacheMigrationJobState>) => {
      Object.assign(state, patch, { updatedAt: Date.now() });
    };

    try {
      const counts = opts.getRunningCounts?.() ?? { main: 0, temp: 0 };
      if (counts.main > 0 || counts.temp > 0) {
        if (!opts.closeRunning) {
          throw new CacheMigrationError("存在已打开的环境，请关闭后重试（或勾选一键安全关闭全部环境）", 409, counts.main + counts.temp);
        }
        update({ phase: "closing_browsers" });
        await opts.closeAllBrowsersFn?.();
        await sleep(600);
      }

      if (signal.aborted) throw new Error("操作已取消");

      if (state.mode === "switch_only") {
        const insp = await inspectTargetDir({
          targetDir: state.targetDir,
          currentDataRoot: opts.currentDataRoot,
          knownProfileIds: opts.knownProfileIds,
          runningProfileCount: 0,
          runningTempEnvCount: 0,
        });
        if (!insp.canSwitchDirect) {
          throw new CacheMigrationError(insp.error ?? "目标目录不支持直接切换", 400);
        }
        update({ phase: "verifying" });
        const scan = await scanProfileTree(state.targetDir, { signal, log: this.log });
        const assetSummary: CacheCriticalAssetSummary = {
          verifiedProfiles: scan.profileDirs.length,
          profilesWithExtensionData: scan.profileDirs.filter((p) => scan.profileExtensionFlags.get(p)).length,
          verifiedAssetFiles: scan.files.length,
          sha256CheckedFiles: 0,
          mismatches: [],
        };
        update({ phase: "switching" });
        await opts.onCommit?.(state.targetDir);
        const result: CacheMigrationResult = {
          mode: "switch_only",
          changed: true,
          previousDir: resolve(opts.currentDataRoot),
          currentDir: state.targetDir,
          migratedFiles: 0,
          migratedBytes: 0,
          skippedCacheFiles: 0,
          skippedCacheBytes: 0,
          assetSummary,
          restartRequired: true,
        };
        update({ phase: "completed", active: false, percent: 100, finishedAt: Date.now(), result });
        return;
      }

      if (state.mode === "migrate") {
        const insp = await inspectTargetDir({
          targetDir: state.targetDir,
          currentDataRoot: opts.currentDataRoot,
          knownProfileIds: opts.knownProfileIds,
          runningProfileCount: 0,
          runningTempEnvCount: 0,
        });
        if (!insp.canMigrate) {
          throw new CacheMigrationError(insp.error ?? "目标目录不满足迁移条件", insp.isEmpty ? 400 : 409);
        }

        const previous = resolve(opts.currentDataRoot);
        const target = state.targetDir;
        let createdTopLevel: string[] = [];

        try {
          const copied = await copyTreeVerified(previous, target, {
            skipRebuildableCaches: state.skipRebuildableCaches,
            signal,
            log: this.log,
            onPhase: (phase) => update({ phase }),
            onScanComplete: (scan) => {
              createdTopLevel = [...scan.topLevelEntries];
              update({
                totalFiles: scan.files.length,
                totalBytes: scan.totalBytes,
                skippedFiles: scan.skippedCacheFiles,
              });
            },
            onProgress: (p) => {
              const pct = p.totalBytes > 0
                ? Math.min(99, Math.round((p.copiedBytes / p.totalBytes) * 100))
                : p.totalFiles > 0
                  ? Math.min(99, Math.round((p.copiedFiles / p.totalFiles) * 100))
                  : 100;
              update({
                copiedFiles: p.copiedFiles,
                copiedBytes: p.copiedBytes,
                currentProfile: p.currentProfile,
                speedBytesPerSec: p.speedBytesPerSec,
                percent: pct,
              });
            },
          });

          // Rename old dir to timestamped safety backup only AFTER 100% verified copy
          let oldDirBackup: string | undefined;
          update({ phase: "switching" });
          if (existsSync(previous)) {
            const stamp = formatMigrationTimestamp();
            let candidate = `${previous}.${stamp}`;
            if (existsSync(candidate)) candidate = `${previous}.${Date.now()}`;
            renameSync(previous, candidate);
            oldDirBackup = candidate;
          }

          await opts.onCommit?.(target);
          const result: CacheMigrationResult = {
            mode: "migrate",
            changed: true,
            previousDir: previous,
            currentDir: target,
            ...(oldDirBackup ? { oldDirBackup } : {}),
            migratedFiles: copied.copiedFiles,
            migratedBytes: copied.copiedBytes,
            skippedCacheFiles: copied.scan.skippedCacheFiles,
            skippedCacheBytes: copied.scan.skippedCacheBytes,
            assetSummary: copied.assetSummary,
            restartRequired: true,
          };
          update({ phase: "completed", active: false, percent: 100, finishedAt: Date.now(), result });
          return;
        } catch (err) {
          update({ phase: "rolling_back" });
          for (const name of createdTopLevel) {
            await rm(join(target, name), { recursive: true, force: true }).catch(() => {});
          }
          await rm(join(target, MIGRATION_MARKER_FILE), { force: true }).catch(() => {});
          throw err;
        }
      }

      // mode === "restore_backup"
      const backupPath = state.sourceDir;
      const backups = await discoverBackups(opts.currentDataRoot, opts.defaultDataRoot, opts.knownProfileIds);
      const validBackup = backups.find((b) => eqPath(b.path, backupPath));
      if (!validBackup) {
        throw new CacheMigrationError("所选备份目录不存在或未通过安全校验", 404);
      }

      const currentRoot = resolve(opts.currentDataRoot);
      const freeInfo = (() => {
        try {
          const fsInfo = statfsSync(existsSync(currentRoot) ? currentRoot : dirname(currentRoot));
          return Number(fsInfo.bavail) * Number(fsInfo.bsize);
        } catch {
          return null;
        }
      })();
      if (freeInfo !== null && freeInfo < validBackup.totalBytes + DISK_SAFETY_MARGIN_BYTES) {
        throw new CacheMigrationError(
          `当前磁盘可用空间不足以安全恢复备份（备份约 ${Math.ceil(validBackup.totalBytes / 1_048_576)} MB，剩余 ${Math.floor(freeInfo / 1_048_576)} MB）`,
          507,
        );
      }

      let preRestoreBackup: string | undefined;
      if (existsSync(currentRoot)) {
        const curEntries = readdirSync(currentRoot).filter((n) => !OS_METADATA_NOISE.has(n.toLowerCase()));
        if (curEntries.length > 0) {
          const stamp = formatMigrationTimestamp();
          let candidate = `${currentRoot}.pre-restore.${stamp}`;
          if (existsSync(candidate)) candidate = `${currentRoot}.pre-restore.${Date.now()}`;
          renameSync(currentRoot, candidate);
          preRestoreBackup = candidate;
        }
      }

      try {
        mkdirSync(currentRoot, { recursive: true });
        const copied = await copyTreeVerified(validBackup.path, currentRoot, {
          skipRebuildableCaches: state.skipRebuildableCaches,
          signal,
          log: this.log,
          onPhase: (phase) => update({ phase }),
          onScanComplete: (scan) => {
            update({
              totalFiles: scan.files.length,
              totalBytes: scan.totalBytes,
              skippedFiles: scan.skippedCacheFiles,
            });
          },
          onProgress: (p) => {
            const pct = p.totalBytes > 0
              ? Math.min(99, Math.round((p.copiedBytes / p.totalBytes) * 100))
              : p.totalFiles > 0
                ? Math.min(99, Math.round((p.copiedFiles / p.totalFiles) * 100))
                : 100;
            update({
              copiedFiles: p.copiedFiles,
              copiedBytes: p.copiedBytes,
              currentProfile: p.currentProfile,
              speedBytesPerSec: p.speedBytesPerSec,
              percent: pct,
            });
          },
        });

        update({ phase: "switching" });
        await opts.onCommit?.(currentRoot);
        const result: CacheMigrationResult = {
          mode: "restore_backup",
          changed: true,
          previousDir: currentRoot,
          currentDir: currentRoot,
          ...(preRestoreBackup ? { oldDirBackup: preRestoreBackup } : {}),
          restoredFromBackup: validBackup.path,
          migratedFiles: copied.copiedFiles,
          migratedBytes: copied.copiedBytes,
          skippedCacheFiles: copied.scan.skippedCacheFiles,
          skippedCacheBytes: copied.scan.skippedCacheBytes,
          assetSummary: copied.assetSummary,
          restartRequired: true,
        };
        update({ phase: "completed", active: false, percent: 100, finishedAt: Date.now(), result });
      } catch (err) {
        update({ phase: "rolling_back" });
        if (preRestoreBackup && existsSync(preRestoreBackup)) {
          await rm(currentRoot, { recursive: true, force: true }).catch(() => {});
          try {
            renameSync(preRestoreBackup, currentRoot);
          } catch (restoreErr) {
            this.log(`cache-migration rollback warning: failed to restore ${preRestoreBackup} -> ${currentRoot}: ${restoreErr}`);
          }
        }
        throw err;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      const isCancelled = signal.aborted || msg === "操作已取消";
      update({
        phase: isCancelled ? "cancelled" : "failed",
        active: false,
        finishedAt: Date.now(),
        error: isCancelled ? "已取消并安全回滚，原数据未受影响" : msg,
      });
    }
  }
}
