/**
 * Persistent Chromium extension installer (MoreLogin-style):
 *
 * Instead of passing user extensions through `--load-extension=...` on every launch
 * (which makes Chromium treat them as freshly installed `kCommandLine` extensions and
 * re-fire `chrome.runtime.onInstalled` on every single startup), this module installs
 * keyed Chromium extensions persistently into each profile:
 *
 *   1. Links `<userDataDir>/Default/Extensions/<extId>/<version>_0` to the shared
 *      unpacked extension directory via an NTFS directory junction on Windows (or
 *      symlink on POSIX) — zero extra disk space across hundreds of profiles.
 *   2. Registers the extension in `<userDataDir>/Default/Secure Preferences` as a
 *      standard internal Web Store installation (`location: 1`, `from_webstore: true`)
 *      with valid Chromium `PrefHashCalculator` HMAC-SHA256 signatures (`macs` + `super_mac`).
 *   3. Tracks MlioNix-managed IDs in `<userDataDir>/Default/mlionix-persistent-extensions.json`
 *      so unassigning or upgrading an extension cleanly updates or removes its junction
 *      and `Secure Preferences` entry without touching user-installed extensions.
 */

import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve, sep } from "node:path";
import { computeChromiumExtensionIdFromKey, isFirefoxAddonId } from "./extensions.ts";

export interface PersistentExtensionCandidate {
  id: string;
  loadDir: string;
  chromiumId?: string;
  version?: string;
}

export interface PersistentExtensionPolicies {
  pinIds?: string[];
  unpinIds?: string[];
  autoEnableIds?: string[];
  autoDisableIds?: string[];
}

export interface SyncPersistentExtensionsOptions {
  userDataDir: string;
  extensions: PersistentExtensionCandidate[];
  policies?: PersistentExtensionPolicies;
  platform?: NodeJS.Platform;
  /** Override Windows SID prefix (e.g. `S-1-5-21-...`) for deterministic unit tests. */
  deviceId?: string;
  /** Chromium PrefHashCalculator seed (empty string in open-source Chromium builds). */
  hmacSeed?: string;
  log?: (msg: string) => void;
}

export interface SyncPersistentExtensionsResult {
  /** 32-char Chromium extension IDs now installed persistently in `Default/Extensions`. */
  persistentIds: string[];
  /** Unpacked dirs that could not be installed persistently (e.g. local dev extensions without `manifest.key`). */
  fallbackCommandLineDirs: string[];
}

const VALID_CHROMIUM_ID_RE = /^[a-p]{32}$/;
const MANAGED_MANIFEST_FILE = "mlionix-persistent-extensions.json";

let cachedWinSidPrefix: string | null = null;

/**
 * Resolves the Windows machine SID prefix used by Chromium's `PrefHashCalculator`:
 * full user SID (`S-1-5-21-a-b-c-1001`) with the trailing `-<RID>` stripped -> `S-1-5-21-a-b-c`.
 */
export function getWindowsMachineSidPrefix(platform: NodeJS.Platform = process.platform): string {
  if (platform !== "win32") return "";
  if (cachedWinSidPrefix !== null) return cachedWinSidPrefix;
  try {
    const out = execFileSync("whoami", ["/user", "/fo", "csv", "/nh"], {
      encoding: "utf8",
      timeout: 5_000,
      windowsHide: true,
    });
    const m = /S-1-5-21-\d+-\d+-\d+-\d+/.exec(out);
    if (m) {
      const fullSid = m[0];
      const lastDash = fullSid.lastIndexOf("-");
      cachedWinSidPrefix = lastDash > 0 ? fullSid.slice(0, lastDash) : fullSid;
      return cachedWinSidPrefix;
    }
  } catch {
    /* ignore */
  }
  cachedWinSidPrefix = "";
  return "";
}

/**
 * Recursively prunes empty objects and empty arrays inside dictionaries, matching
 * Chromium's `PrefHashCalculator` canonical value normalization before HMAC.
 */
function pruneEmpty(value: unknown): unknown {
  if (Array.isArray(value)) {
    const next = value.map(pruneEmpty).filter((v) => v !== undefined);
    return next.length > 0 ? next : undefined;
  }
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    const keys = Object.keys(value as Record<string, unknown>).sort();
    for (const k of keys) {
      const pruned = pruneEmpty((value as Record<string, unknown>)[k]);
      if (pruned !== undefined) out[k] = pruned;
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return value;
}

/**
 * Serializes a JSON value the exact way Chromium's `base::JSONWriter::Write` does
 * for `PrefHashCalculator`: lexicographically sorted keys, compact (no spaces),
 * empty nested dicts/arrays pruned, and `<` escaped as `\u003C`.
 */
export function canonicalChromiumJson(value: unknown): string {
  const pruned = pruneEmpty(value);
  if (pruned === undefined) return "{}";
  return JSON.stringify(pruned).replace(/</g, "\\u003C");
}

/** Computes a single Chromium `Secure Preferences` preference HMAC-SHA256 (uppercase hex). */
export function computeChromiumPrefMac(
  deviceId: string,
  prefPath: string,
  value: unknown,
  seed = "",
): string {
  const payload = `${deviceId}${prefPath}${canonicalChromiumJson(value)}`;
  return createHmac("sha256", Buffer.from(seed, "utf8")).update(payload, "utf8").digest("hex").toUpperCase();
}

/** Computes Chromium's `protection.super_mac` over the `protection.macs` dictionary (uppercase hex). */
export function computeChromiumSuperMac(
  deviceId: string,
  macs: Record<string, unknown>,
  seed = "",
): string {
  const payload = `${deviceId}${canonicalChromiumJson(macs)}`;
  return createHmac("sha256", Buffer.from(seed, "utf8")).update(payload, "utf8").digest("hex").toUpperCase();
}

/** Chrome WebKit timestamp string: microseconds since 1601-01-01T00:00:00Z. */
function chromeWebKitTimestamp(nowMs = Date.now()): string {
  const EPOCH_DELTA_US = 11_644_473_600_000_000n;
  return (BigInt(Math.floor(nowMs)) * 1000n + EPOCH_DELTA_US).toString();
}

function writeJsonAtomicSync(filePath: string, data: unknown): void {
  const tmp = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  writeFileSync(tmp, JSON.stringify(data), "utf8");
  renameSync(tmp, filePath);
}

function normalizePathForCompare(p: string, platform: NodeJS.Platform): string {
  const abs = resolve(p).replace(/[\\/]+$/, "");
  return platform === "win32" ? abs.toLowerCase() : abs;
}

/**
 * Links `<userDataDir>/Default/Extensions/<extId>/<version>_0` to `sourceLoadDir`
 * via NTFS directory junction on Windows (or symlink on POSIX). Idempotent.
 */
export function ensureExtensionVersionLink(
  extRootDir: string,
  versionFolderName: string,
  sourceLoadDir: string,
  platform: NodeJS.Platform = process.platform,
): void {
  mkdirSync(extRootDir, { recursive: true });
  const targetDir = join(extRootDir, versionFolderName);
  const absSource = resolve(sourceLoadDir);

  // Clean up any other version links left behind from previous upgrades of this extension.
  try {
    for (const entry of readdirSync(extRootDir)) {
      if (entry === versionFolderName) continue;
      const oldPath = join(extRootDir, entry);
      try {
        rmSync(oldPath, { recursive: true, force: true });
      } catch {
        /* best-effort */
      }
    }
  } catch {
    /* ignore */
  }

  if (existsSync(targetDir)) {
    try {
      const st = lstatSync(targetDir);
      if (st.isSymbolicLink()) {
        const currentTarget = readlinkSync(targetDir);
        if (normalizePathForCompare(currentTarget, platform) === normalizePathForCompare(absSource, platform)) {
          return;
        }
      }
      rmSync(targetDir, { recursive: true, force: true });
    } catch {
      try { rmSync(targetDir, { recursive: true, force: true }); } catch {}
    }
  }

  symlinkSync(absSource, targetDir, platform === "win32" ? "junction" : "dir");
}

function extractManifestPermissions(manifest: Record<string, any>): {
  api: string[];
  explicit_host: string[];
  manifest_permissions: string[];
  scriptable_host: string[];
} {
  const api = new Set<string>();
  const explicitHost = new Set<string>();
  const scriptableHost = new Set<string>();

  const rawPerms = Array.isArray(manifest.permissions) ? manifest.permissions : [];
  for (const p of rawPerms) {
    if (typeof p !== "string" || !p.trim()) continue;
    if (p.includes("://") || p === "<all_urls>") explicitHost.add(p);
    else api.add(p);
  }
  const rawHostPerms = Array.isArray(manifest.host_permissions) ? manifest.host_permissions : [];
  for (const h of rawHostPerms) {
    if (typeof h === "string" && h.trim()) explicitHost.add(h);
  }
  const rawContentScripts = Array.isArray(manifest.content_scripts) ? manifest.content_scripts : [];
  for (const cs of rawContentScripts) {
    if (cs && Array.isArray(cs.matches)) {
      for (const m of cs.matches) {
        if (typeof m === "string" && m.trim()) scriptableHost.add(m);
      }
    }
  }

  return {
    api: [...api].sort(),
    explicit_host: [...explicitHost].sort(),
    manifest_permissions: [],
    scriptable_host: [...scriptableHost].sort(),
  };
}

/**
 * Persistently installs assigned keyed Chromium extensions into `<userDataDir>/Default/Extensions/`
 * and registers + signs them in `<userDataDir>/Default/Secure Preferences` (`location: 1`, `from_webstore: true`).
 *
 * Returns the persistent IDs plus any fallback dirs (unpacked dev extensions without `manifest.key`)
 * that must still be passed via `--load-extension`.
 */
export function syncPersistentChromiumExtensions(
  opts: SyncPersistentExtensionsOptions,
): SyncPersistentExtensionsResult {
  const platform = opts.platform ?? process.platform;
  const defaultDir = join(opts.userDataDir, "Default");
  const extensionsRoot = join(defaultDir, "Extensions");
  const securePrefsPath = join(defaultDir, "Secure Preferences");
  const managedListPath = join(defaultDir, MANAGED_MANIFEST_FILE);

  const persistentIds: string[] = [];
  const fallbackCommandLineDirs: string[] = [];

  // Read previously managed persistent extension IDs so unassigned ones can be cleaned up.
  let previouslyManaged: string[] = [];
  if (existsSync(managedListPath)) {
    try {
      const parsed = JSON.parse(readFileSync(managedListPath, "utf8"));
      if (Array.isArray(parsed)) {
        previouslyManaged = parsed.filter((x): x is string => typeof x === "string" && VALID_CHROMIUM_ID_RE.test(x));
      }
    } catch {
      previouslyManaged = [];
    }
  }

  const toInstall: Array<{
    extId: string;
    loadDir: string;
    versionFolder: string;
    manifest: Record<string, any>;
  }> = [];

  for (const ext of opts.extensions) {
    if (isFirefoxAddonId(ext.id)) continue;
    const manifestPath = join(ext.loadDir, "manifest.json");
    if (!existsSync(manifestPath)) continue;

    let manifest: Record<string, any>;
    try {
      manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
    } catch {
      fallbackCommandLineDirs.push(ext.loadDir);
      continue;
    }

    // Only persistently install extensions that carry a stable `manifest.key` (Web Store / signed CRX).
    // Local unsigned unpacked dev extensions without `manifest.key` stay on `--load-extension`
    // so their path-derived ID and storage never change.
    const keyStr = typeof manifest.key === "string" ? manifest.key.trim() : "";
    const derivedId = keyStr ? computeChromiumExtensionIdFromKey(keyStr) : "";
    const extId = VALID_CHROMIUM_ID_RE.test(derivedId)
      ? derivedId
      : (keyStr && ext.chromiumId && VALID_CHROMIUM_ID_RE.test(ext.chromiumId) ? ext.chromiumId : "");

    if (!extId) {
      fallbackCommandLineDirs.push(ext.loadDir);
      continue;
    }

    const rawVer = (typeof manifest.version === "string" && manifest.version.trim())
      ? manifest.version.trim()
      : (ext.version?.trim() || "1.0.0");
    const safeVer = rawVer.replace(/[^0-9A-Za-z._-]/g, "_") || "1.0.0";
    const versionFolder = `${safeVer}_0`;

    toInstall.push({ extId, loadDir: ext.loadDir, versionFolder, manifest });
  }

  const nextManagedSet = new Set(toInstall.map((e) => e.extId));
  const removedManagedIds = previouslyManaged.filter((id) => !nextManagedSet.has(id));

  // Nothing to install and nothing to remove -> skip touching Secure Preferences.
  if (toInstall.length === 0 && removedManagedIds.length === 0) {
    return { persistentIds, fallbackCommandLineDirs };
  }

  mkdirSync(defaultDir, { recursive: true });

  // Load existing Secure Preferences (preserving all non-managed entries & existing MACs).
  let secPrefs: Record<string, any> = {};
  if (existsSync(securePrefsPath)) {
    try {
      const parsed = JSON.parse(readFileSync(securePrefsPath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        secPrefs = parsed;
      }
    } catch {
      secPrefs = {};
    }
  }

  if (!secPrefs.extensions || typeof secPrefs.extensions !== "object" || Array.isArray(secPrefs.extensions)) {
    secPrefs.extensions = {};
  }
  if (!secPrefs.extensions.settings || typeof secPrefs.extensions.settings !== "object" || Array.isArray(secPrefs.extensions.settings)) {
    secPrefs.extensions.settings = {};
  }
  if (!secPrefs.protection || typeof secPrefs.protection !== "object" || Array.isArray(secPrefs.protection)) {
    secPrefs.protection = {};
  }
  if (!secPrefs.protection.macs || typeof secPrefs.protection.macs !== "object" || Array.isArray(secPrefs.protection.macs)) {
    secPrefs.protection.macs = {};
  }
  if (!secPrefs.protection.macs.extensions || typeof secPrefs.protection.macs.extensions !== "object") {
    secPrefs.protection.macs.extensions = {};
  }
  if (!secPrefs.protection.macs.extensions.settings || typeof secPrefs.protection.macs.extensions.settings !== "object") {
    secPrefs.protection.macs.extensions.settings = {};
  }

  const deviceId = opts.deviceId !== undefined ? opts.deviceId : getWindowsMachineSidPrefix(platform);
  const seed = opts.hmacSeed ?? "";
  const autoDisableSet = new Set(opts.policies?.autoDisableIds ?? []);
  const autoEnableSet = new Set(opts.policies?.autoEnableIds ?? []);
  const nowTs = chromeWebKitTimestamp();
  const pathSep = platform === "win32" ? "\\" : "/";

  let secPrefsDirty = false;

  // 1) Remove previously MlioNix-managed extensions that were unassigned from this profile.
  for (const oldId of removedManagedIds) {
    try {
      rmSync(join(extensionsRoot, oldId), { recursive: true, force: true });
    } catch {
      /* best-effort */
    }
    if (oldId in secPrefs.extensions.settings) {
      delete secPrefs.extensions.settings[oldId];
      secPrefsDirty = true;
    }
    if (oldId in secPrefs.protection.macs.extensions.settings) {
      delete secPrefs.protection.macs.extensions.settings[oldId];
      secPrefsDirty = true;
    }
  }

  // 2) Link & register each active keyed extension.
  for (const item of toInstall) {
    try {
      ensureExtensionVersionLink(join(extensionsRoot, item.extId), item.versionFolder, item.loadDir, platform);
    } catch (err) {
      opts.log?.(`persistent link failed for ${item.extId}, falling back to --load-extension: ${err instanceof Error ? err.message : err}`);
      fallbackCommandLineDirs.push(item.loadDir);
      continue;
    }

    const relPath = `${item.extId}${pathSep}${item.versionFolder}`;
    const existing = secPrefs.extensions.settings[item.extId];
    const hasExisting = existing && typeof existing === "object" && !Array.isArray(existing);
    const perms = extractManifestPermissions(item.manifest);

    const desiredState = autoDisableSet.has(item.extId)
      ? 0
      : autoEnableSet.has(item.extId)
        ? 1
        : (hasExisting && typeof existing.state === "number" ? existing.state : 1);

    const nextEntry: Record<string, any> = hasExisting
      ? {
          ...existing,
          from_webstore: true,
          location: 1,
          manifest: item.manifest,
          path: relPath,
          state: desiredState,
        }
      : {
          active_permissions: perms,
          creation_flags: 38,
          first_install_time: nowTs,
          from_webstore: true,
          granted_permissions: perms,
          install_time: nowTs,
          location: 1,
          manifest: item.manifest,
          path: relPath,
          state: desiredState,
          was_installed_by_default: false,
          was_installed_by_oem: false,
          withholding_permissions: false,
        };

    // Preserve/update entry and sign its MAC.
    const prevJson = hasExisting ? JSON.stringify(existing) : "";
    const nextJson = JSON.stringify(nextEntry);
    const macKey = `extensions.settings.${item.extId}`;
    const expectedMac = computeChromiumPrefMac(deviceId, macKey, nextEntry, seed);

    if (prevJson !== nextJson || secPrefs.protection.macs.extensions.settings[item.extId] !== expectedMac) {
      secPrefs.extensions.settings[item.extId] = nextEntry;
      secPrefs.protection.macs.extensions.settings[item.extId] = expectedMac;
      secPrefsDirty = true;
    }

    persistentIds.push(item.extId);
  }

  // 3) Recompute super_mac whenever Secure Preferences changed.
  if (secPrefsDirty) {
    secPrefs.protection.super_mac = computeChromiumSuperMac(deviceId, secPrefs.protection.macs, seed);
    writeJsonAtomicSync(securePrefsPath, secPrefs);
  }

  // 4) Persist managed list for clean future unassignment.
  writeJsonAtomicSync(managedListPath, persistentIds);

  return { persistentIds, fallbackCommandLineDirs };
}

/**
 * Cleans up any MlioNix-managed junctions previously placed in `Default/Extensions/<extId>`
 * by an earlier experimental persistent-install build so `--load-extension` loads cleanly
 * without conflicting with a rejected `Secure Preferences` entry.
 */
export function cleanupManagedPersistentExtensions(userDataDir: string): void {
  try {
    const defaultDir = join(userDataDir, "Default");
    const managedListPath = join(defaultDir, MANAGED_MANIFEST_FILE);
    if (!existsSync(managedListPath)) return;
    let ids: string[] = [];
    try {
      const parsed = JSON.parse(readFileSync(managedListPath, "utf8"));
      if (Array.isArray(parsed)) {
        ids = parsed.filter((x): x is string => typeof x === "string" && VALID_CHROMIUM_ID_RE.test(x));
      }
    } catch {}
    const extensionsRoot = join(defaultDir, "Extensions");
    for (const id of ids) {
      try {
        rmSync(join(extensionsRoot, id), { recursive: true, force: true });
      } catch {}
    }
    try {
      rmSync(managedListPath, { force: true });
    } catch {}
  } catch {
    /* best-effort */
  }
}
