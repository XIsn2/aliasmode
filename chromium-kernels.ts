/**
 * Multi-version Chromium kernel registry, manifest fetcher, local runtime scanner,
 * on-demand installer, and UA smart-matching utilities.
 *
 * Mirrors MoreLogin's UX: newest Chromium major versions appear at the top of the
 * selector list (descending order); existing profiles stay pinned to their chosen
 * kernel version and only upgrade when the operator explicitly switches them
 * (single profile or batch).
 */
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, realpathSync, rmSync, statSync } from "node:fs";
import { cp, readdir, rename, rm } from "node:fs/promises";
import { dirname, isAbsolute, join, relative } from "node:path";
import {
  MLIONIX_CHROMIUM_ARCHIVE_SHA256,
  MLIONIX_CHROMIUM_ARCHIVE_URL,
  MLIONIX_CHROMIUM_EXECUTABLE_SHA256,
  mlionixChromiumExecutable,
} from "./mlionix-chromium.ts";
import { sha256File, windowsSystemTool } from "./browser-install.ts";
import { trackRuntimeDownload } from "./runtime-download.ts";
import type { ProfileStore } from "./store.ts";

export const KERNEL_MANIFEST_URL_PREF = "chromiumKernelManifestUrl";
export const KERNEL_MANIFEST_CACHE_PREF = "chromiumKernelManifestCache";

export interface ChromiumKernelManifestItem {
  id: string;
  major: number;
  version: string;
  label?: string;
  dir?: string;
  root?: string;
  executable?: string;
  url: string;
  archiveSha256?: string;
  executableSha256?: string;
  size?: number;
  releasedAt?: string;
  notes?: string;
}

export interface ChromiumKernelManifest {
  updatedAt?: string;
  runtimes: ChromiumKernelManifestItem[];
}

export interface ChromiumKernelEntry {
  id: string;
  major: number;
  version: string;
  label: string;
  dir: string;
  root: string;
  executable: string;
  url: string;
  archiveSha256: string;
  executableSha256: string;
  size: number;
  releasedAt: string;
  notes: string;
  source: "builtin" | "manifest" | "local";
  installed: boolean;
  isLatest: boolean;
  executablePath?: string;
}

export interface ChromiumKernelRegistrySnapshot {
  manifestUrl: string;
  runtimeRoot: string;
  lastCheckedAt: number;
  lastError?: string;
  kernels: ChromiumKernelEntry[];
}

const BUILTIN_VERSION = "155.0.8059.85";
const BUILTIN_RELEASE = "mlionix.5";
export const BUILTIN_CHROMIUM_KERNEL_ID = `${BUILTIN_VERSION}-${BUILTIN_RELEASE}`;

function defaultExecutableForPlatform(platform: NodeJS.Platform): string {
  if (platform === "darwin") return "Chromium.app/Contents/MacOS/Chromium";
  if (platform === "linux") return "chrome";
  return "chrome.exe";
}

function parseVersionParts(version: string): number[] {
  return version
    .split(/[^0-9]+/)
    .filter(Boolean)
    .map((n) => Number.parseInt(n, 10))
    .filter((n) => Number.isFinite(n));
}

/** Descending version comparator: newer major/minor/build versions sort FIRST (top of list). */
export function compareKernelVersionDesc(
  a: { major: number; version: string; id: string },
  b: { major: number; version: string; id: string },
): number {
  if (b.major !== a.major) return b.major - a.major;
  const ap = parseVersionParts(a.version);
  const bp = parseVersionParts(b.version);
  const len = Math.max(ap.length, bp.length);
  for (let i = 0; i < len; i++) {
    const diff = (bp[i] ?? 0) - (ap[i] ?? 0);
    if (diff !== 0) return diff;
  }
  return b.id.localeCompare(a.id);
}

/**
 * Smart-match the Chrome/<major> token inside a custom User-Agent string when
 * switching a profile's Chromium kernel version. Leaves empty UA empty so the
 * kernel emits its own native UA (which always matches 100%).
 */
export function syncUaChromiumMajor(ua: string | undefined, targetMajor: number, targetFullVersion?: string): string {
  const trimmed = (ua ?? "").trim();
  if (!trimmed || !Number.isInteger(targetMajor) || targetMajor < 50) return trimmed;
  const replacement = targetFullVersion && /^\d+\.\d+\.\d+\.\d+$/.test(targetFullVersion)
    ? `Chrome/${targetFullVersion}`
    : `Chrome/${targetMajor}.0.0.0`;
  if (/\bChrome\/\d+(?:\.\d+){0,3}\b/.test(trimmed)) {
    return trimmed.replace(/\bChrome\/\d+(?:\.\d+){0,3}\b/g, replacement);
  }
  return trimmed;
}

export function extractMajorFromKernelId(idOrVersion: string): number {
  const m = idOrVersion.trim().match(/^(\d{2,4})/);
  return m ? Number.parseInt(m[1]!, 10) : 0;
}

export function builtinKernelEntry(platform: NodeJS.Platform = process.platform): ChromiumKernelEntry {
  const dir = `chromium-${BUILTIN_CHROMIUM_KERNEL_ID}`;
  return {
    id: BUILTIN_CHROMIUM_KERNEL_ID,
    major: 155,
    version: BUILTIN_VERSION,
    label: "Chromium 155",
    dir,
    root: `mlionix-chromium-${BUILTIN_VERSION}-${platform === "darwin" ? "macos-arm64" : platform === "linux" ? "linux-x64" : "windows-x64"}`,
    executable: defaultExecutableForPlatform(platform),
    url: MLIONIX_CHROMIUM_ARCHIVE_URL,
    archiveSha256: MLIONIX_CHROMIUM_ARCHIVE_SHA256,
    executableSha256: MLIONIX_CHROMIUM_EXECUTABLE_SHA256,
    size: 203517665,
    releasedAt: "2026-11-30",
    notes: "MlioNix 内置定制内核（含原生工具栏编号与 WebRTC 补丁）",
    source: "builtin",
    installed: false,
    isLatest: true,
  };
}

/** Scan local runtimes/ directory for any installed `chromium-*` runtime folders. */
export function scanLocalChromiumKernels(
  runtimeRoot: string,
  platform: NodeJS.Platform = process.platform,
): ChromiumKernelEntry[] {
  if (!runtimeRoot || !existsSync(runtimeRoot)) return [];
  const exeRel = defaultExecutableForPlatform(platform);
  const found: ChromiumKernelEntry[] = [];
  let entries: string[];
  try {
    entries = readdirSync(runtimeRoot);
  } catch {
    return [];
  }
  for (const name of entries) {
    if (!name.startsWith("chromium-") || name.startsWith(".")) continue;
    const fullDir = join(runtimeRoot, name);
    const exePath = join(fullDir, exeRel);
    try {
      if (!statSync(fullDir).isDirectory() || !existsSync(exePath)) continue;
    } catch {
      continue;
    }
    const id = name.slice("chromium-".length).trim();
    if (!id) continue;
    const versionMatch = id.match(/^(\d+\.\d+\.\d+\.\d+)/);
    const version = versionMatch ? versionMatch[1]! : id;
    const major = extractMajorFromKernelId(version);
    if (major < 50) continue;
    found.push({
      id,
      major,
      version,
      label: `Chromium ${major}`,
      dir: name,
      root: "",
      executable: exeRel,
      url: "",
      archiveSha256: "",
      executableSha256: "",
      size: 0,
      releasedAt: "",
      notes: "本地已安装内核",
      source: "local",
      installed: true,
      isLatest: false,
      executablePath: exePath,
    });
  }
  return found;
}

const BUILTIN_UPGRADE_PATTERN = /^155\.0\.8059\.85-mlionix\.(\d+)$/;

/**
 * Return the highest locally installed Chromium 155 revision newer than the pinned
 * `.5` release (e.g. `155.0.8059.85-mlionix.6`), or `null` if none exists on disk.
 */
export function findPreferredLocalBuiltinKernel(
  runtimeRoot: string,
  platform: NodeJS.Platform = process.platform,
): ChromiumKernelEntry | null {
  let best: { rev: number; entry: ChromiumKernelEntry } | null = null;
  for (const entry of scanLocalChromiumKernels(runtimeRoot, platform)) {
    const match = BUILTIN_UPGRADE_PATTERN.exec(entry.id);
    if (!match) continue;
    const rev = Number.parseInt(match[1]!, 10);
    if (!Number.isInteger(rev) || rev <= 5) continue;
    if (!best || rev > best.rev) {
      best = { rev, entry };
    }
  }
  return best?.entry ?? null;
}

interface StoredManifestCache {
  checkedAt: number;
  lastError?: string;
  runtimes: ChromiumKernelManifestItem[];
}

function readManifestCache(store: ProfileStore): StoredManifestCache {
  const raw = store.getUiPreference(KERNEL_MANIFEST_CACHE_PREF);
  if (!raw) return { checkedAt: 0, runtimes: [] };
  try {
    const parsed = JSON.parse(raw) as Partial<StoredManifestCache>;
    const runtimes = Array.isArray(parsed.runtimes) ? parsed.runtimes.filter(isValidManifestItem) : [];
    return {
      checkedAt: typeof parsed.checkedAt === "number" ? parsed.checkedAt : 0,
      ...(typeof parsed.lastError === "string" && parsed.lastError ? { lastError: parsed.lastError } : {}),
      runtimes,
    };
  } catch {
    return { checkedAt: 0, runtimes: [] };
  }
}

function isValidManifestItem(raw: unknown): raw is ChromiumKernelManifestItem {
  if (!raw || typeof raw !== "object") return false;
  const item = raw as Record<string, unknown>;
  if (typeof item.id !== "string" || !item.id.trim()) return false;
  if (typeof item.version !== "string" || !item.version.trim()) return false;
  if (typeof item.url !== "string" || !/^https?:\/\//i.test(item.url.trim())) return false;
  const major = typeof item.major === "number" ? item.major : extractMajorFromKernelId(item.version);
  return Number.isInteger(major) && major >= 50;
}

export function getKernelManifestUrl(store: ProfileStore): string {
  return (store.getUiPreference(KERNEL_MANIFEST_URL_PREF) ?? "").trim();
}

export function setKernelManifestUrl(store: ProfileStore, url: string): string {
  const clean = url.trim();
  if (clean && !/^https?:\/\//i.test(clean)) {
    throw new Error("内核清单地址必须以 http:// 或 https:// 开头");
  }
  store.setUiPreference(KERNEL_MANIFEST_URL_PREF, clean);
  return clean;
}

/**
 * Fetch remote static JSON manifest (e.g. from Cloudflare R2 `https://dl.mlkaka.shop/chromium-kernels.json`)
 * and persist it into SQLite ui_preferences cache.
 */
export async function refreshKernelManifest(
  store: ProfileStore,
  runtimeRoot: string,
  overrideUrl?: string,
  platform: NodeJS.Platform = process.platform,
): Promise<ChromiumKernelRegistrySnapshot> {
  const url = (overrideUrl !== undefined ? overrideUrl : getKernelManifestUrl(store)).trim();
  if (!url) {
    return listChromiumKernels(store, runtimeRoot, platform);
  }
  if (!/^https?:\/\//i.test(url)) {
    throw new Error("内核清单地址必须以 http:// 或 https:// 开头");
  }
  const cache = readManifestCache(store);
  try {
    const res = await fetch(url, {
      headers: { Accept: "application/json", "Cache-Control": "no-cache" },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as Partial<ChromiumKernelManifest>;
    const items = Array.isArray(body?.runtimes) ? body.runtimes.filter(isValidManifestItem) : [];
    const nextCache: StoredManifestCache = {
      checkedAt: Date.now(),
      runtimes: items,
    };
    store.setUiPreference(KERNEL_MANIFEST_CACHE_PREF, JSON.stringify(nextCache));
  } catch (error) {
    const errMsg = error instanceof Error ? error.message : String(error);
    const nextCache: StoredManifestCache = {
      checkedAt: Date.now(),
      lastError: errMsg,
      runtimes: cache.runtimes,
    };
    store.setUiPreference(KERNEL_MANIFEST_CACHE_PREF, JSON.stringify(nextCache));
    throw new Error(`拉取内核清单失败：${errMsg}`);
  }
  return listChromiumKernels(store, runtimeRoot, platform);
}

/**
 * Merge builtin + cached remote manifest + local `runtimes/chromium-*` directories,
 * sorted newest-first (descending by major, version, id).
 */
export function listChromiumKernels(
  store: ProfileStore,
  runtimeRoot: string,
  platform: NodeJS.Platform = process.platform,
): ChromiumKernelRegistrySnapshot {
  const byId = new Map<string, ChromiumKernelEntry>();
  const exeRel = defaultExecutableForPlatform(platform);

  // 1. Builtin baseline (Chromium 155)
  const builtin = builtinKernelEntry(platform);
  const preferredLocal155 = findPreferredLocalBuiltinKernel(runtimeRoot, platform);
  const builtinExePath = mlionixChromiumExecutable(runtimeRoot, platform);
  if (preferredLocal155) {
    builtin.dir = preferredLocal155.dir;
    builtin.executable = preferredLocal155.executable;
    builtin.executablePath = preferredLocal155.executablePath;
    builtin.executableSha256 = "";
    builtin.installed = true;
    builtin.notes = "MlioNix 本机定制内核（零 AliasMode、工具栏编号与零泄露界面语言解耦）";
  } else if (existsSync(builtinExePath)) {
    builtin.installed = true;
    builtin.executablePath = builtinExePath;
  }
  byId.set(builtin.id, builtin);

  // 2. Remote manifest items
  const cache = readManifestCache(store);
  for (const item of cache.runtimes) {
    const id = item.id.trim();
    if (preferredLocal155 && BUILTIN_UPGRADE_PATTERN.test(id) && id !== BUILTIN_CHROMIUM_KERNEL_ID) {
      continue;
    }
    const version = item.version.trim();
    const major = typeof item.major === "number" && item.major >= 50 ? item.major : extractMajorFromKernelId(version);
    const dir = (item.dir?.trim() || `chromium-${id}`).replace(/[\\/]/g, "");
    const exe = item.executable?.trim() || exeRel;
    const exePath = join(runtimeRoot, dir, exe);
    const installed = existsSync(exePath);
    const existing = byId.get(id);
    byId.set(id, {
      id,
      major,
      version,
      label: item.label?.trim() || `Chromium ${major}`,
      dir,
      root: item.root?.trim() || "",
      executable: exe,
      url: item.url.trim(),
      archiveSha256: (item.archiveSha256 ?? "").trim().toLowerCase(),
      executableSha256: (item.executableSha256 ?? "").trim().toLowerCase(),
      size: typeof item.size === "number" && item.size > 0 ? item.size : existing?.size ?? 0,
      releasedAt: item.releasedAt?.trim() || existing?.releasedAt || "",
      notes: item.notes?.trim() || existing?.notes || "",
      source: existing?.source === "builtin" ? "builtin" : "manifest",
      installed,
      isLatest: false,
      ...(installed ? { executablePath: exePath } : {}),
    });
  }

  // 3. Local runtimes/ directory scan
  for (const local of scanLocalChromiumKernels(runtimeRoot, platform)) {
    if (preferredLocal155 && BUILTIN_UPGRADE_PATTERN.test(local.id)) {
      const merged = byId.get(BUILTIN_CHROMIUM_KERNEL_ID);
      if (merged) {
        merged.dir = preferredLocal155.dir;
        merged.executable = preferredLocal155.executable;
        merged.executablePath = preferredLocal155.executablePath;
        merged.executableSha256 = "";
        merged.installed = true;
        merged.notes = "MlioNix 本机定制内核（零 AliasMode、工具栏编号与零泄露界面语言解耦）";
      }
      continue;
    }
    const existing = byId.get(local.id);
    if (existing) {
      existing.installed = true;
      existing.executablePath = local.executablePath;
    } else {
      byId.set(local.id, local);
    }
  }

  const kernels = [...byId.values()].sort(compareKernelVersionDesc);
  for (let i = 0; i < kernels.length; i++) {
    kernels[i]!.isLatest = i === 0;
  }

  return {
    manifestUrl: getKernelManifestUrl(store),
    runtimeRoot,
    lastCheckedAt: cache.checkedAt,
    ...(cache.lastError ? { lastError: cache.lastError } : {}),
    kernels,
  };
}

/** Find a kernel entry by exact id (e.g. "155.0.8059.85-mlionix.5") or major string (e.g. "155"). */
export function resolveChromiumKernel(
  store: ProfileStore,
  runtimeRoot: string,
  versionOrId: string | undefined,
  platform: NodeJS.Platform = process.platform,
): ChromiumKernelEntry {
  const snapshot = listChromiumKernels(store, runtimeRoot, platform);
  const rawQuery = (versionOrId ?? "").trim();
  const query = BUILTIN_UPGRADE_PATTERN.test(rawQuery) ? BUILTIN_CHROMIUM_KERNEL_ID : rawQuery;
  if (query) {
    const exact = snapshot.kernels.find((k) => k.id === query || k.version === query);
    if (exact) return exact;
    const majorNum = Number.parseInt(query, 10);
    if (Number.isInteger(majorNum) && String(majorNum) === query) {
      const byMajor = snapshot.kernels.find((k) => k.major === majorNum);
      if (byMajor) return byMajor;
    }
  }
  return snapshot.kernels[0] ?? builtinKernelEntry(platform);
}

async function runCmd(command: string[]): Promise<void> {
  const proc = Bun.spawn(command, { stdout: "ignore", stderr: "pipe", windowsHide: true });
  const stderr = await new Response(proc.stderr).text();
  const exit = await proc.exited;
  if (exit !== 0) {
    throw new Error(`${command[0]} exited with ${exit}${stderr.trim() ? `: ${stderr.trim()}` : ""}`);
  }
}

/** Download and install a specific Chromium kernel entry into `<runtimeRoot>/<entry.dir>`. */
export async function installChromiumKernel(
  runtimeRoot: string,
  entry: ChromiumKernelEntry,
  platform: NodeJS.Platform = process.platform,
): Promise<string> {
  const targetDir = join(runtimeRoot, entry.dir);
  const targetExe = join(targetDir, entry.executable);
  if (existsSync(targetExe)) {
    if (!entry.executableSha256 || (await sha256File(targetExe)) === entry.executableSha256) {
      return targetExe;
    }
  }
  if (!entry.url) {
    throw new Error(`内核 ${entry.label} (${entry.id}) 没有可用的下载地址`);
  }

  mkdirSync(runtimeRoot, { recursive: true });
  const ext = entry.url.endsWith(".tar.zst") ? ".tar.zst" : entry.url.endsWith(".tar.gz") ? ".tar.gz" : ".zip";
  const partial = join(runtimeRoot, `.${entry.dir}${ext}.part`);
  const staging = join(runtimeRoot, `.${entry.dir}-${randomUUID()}`);

  try {
    await trackRuntimeDownload(
      "mlionix",
      partial,
      entry.size,
      async () => {
        const curl = platform === "win32" ? windowsSystemTool("curl.exe") : "curl";
        await runCmd([curl, "-fsSL", "-C", "-", "--retry", "3", "--connect-timeout", "30", "-o", partial, entry.url]);
      },
    );

    if (entry.archiveSha256 && (await sha256File(partial)) !== entry.archiveSha256) {
      await rm(partial, { force: true });
      throw new Error(`内核 ${entry.label} 压缩包 SHA-256 校验不匹配`);
    }

    mkdirSync(staging, { recursive: true });
    if (ext === ".tar.zst") {
      await runCmd(["tar", "--zstd", "-xf", partial, "-C", staging]);
    } else if (ext === ".tar.gz") {
      await runCmd(["tar", "-xzf", partial, "-C", staging]);
    } else if (platform === "win32") {
      await runCmd([windowsSystemTool("tar.exe"), "-xf", partial, "-C", staging]);
    } else {
      await runCmd(["unzip", "-q", "-o", partial, "-d", staging]);
    }

    // Locate extracted root containing executable
    let extractedRoot = staging;
    if (entry.root && existsSync(join(staging, entry.root, entry.executable))) {
      extractedRoot = join(staging, entry.root);
    } else if (!existsSync(join(staging, entry.executable))) {
      const subdirs = await readdir(staging);
      for (const sub of subdirs) {
        if (existsSync(join(staging, sub, entry.executable))) {
          extractedRoot = join(staging, sub);
          break;
        }
      }
    }

    const stagedExe = join(extractedRoot, entry.executable);
    if (!existsSync(stagedExe)) {
      throw new Error(`解压内核 ${entry.label} 后未找到可执行文件 ${entry.executable}`);
    }
    if (entry.executableSha256 && (await sha256File(stagedExe)) !== entry.executableSha256) {
      throw new Error(`内核 ${entry.label} 可执行文件 SHA-256 校验不匹配`);
    }

    await rm(targetDir, { recursive: true, force: true });
    try {
      await rename(extractedRoot, targetDir);
    } catch {
      await cp(extractedRoot, targetDir, { recursive: true });
    }
    await rm(partial, { force: true });
    return targetExe;
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

function isWithin(directory: string, target: string): boolean {
  const rel = relative(directory, target);
  return rel !== "" && !rel.startsWith("..") && !isAbsolute(rel);
}

/** Delete an installed Chromium kernel directory if it is not currently running. */
export function deleteInstalledChromiumKernel(
  store: ProfileStore,
  runtimeRoot: string,
  kernelId: string,
  inUseExecutables: readonly string[],
  platform: NodeJS.Platform = process.platform,
): void {
  const snapshot = listChromiumKernels(store, runtimeRoot, platform);
  const entry = snapshot.kernels.find((k) => k.id === kernelId);
  if (!entry || !entry.installed) {
    throw new Error(`未找到已安装的内核：${kernelId}`);
  }
  const installedCount = snapshot.kernels.filter((k) => k.installed).length;
  if (installedCount <= 1) {
    throw new Error("至少需保留一个已安装的 Chromium 内核");
  }
  const targetDir = join(runtimeRoot, entry.dir);
  const realTarget = existsSync(targetDir) ? realpathSync(targetDir) : targetDir;
  if (inUseExecutables.some((exe) => {
    try {
      return isWithin(realTarget, realpathSync(exe));
    } catch {
      return isWithin(realTarget, exe);
    }
  })) {
    throw new Error("该内核正被运行中的环境使用，请先关闭相关环境后再删除");
  }
  rmSync(realTarget, { recursive: true, force: true });
}
