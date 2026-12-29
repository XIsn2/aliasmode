import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProfileStore } from "./store.ts";
import { parseExport } from "./parse.ts";
import {
  CACHE_DIR_MAX_LENGTH,
  CLEANABLE_CACHE_SUBDIRS,
  CacheOperationError,
  Launcher,
  PROTECTED_PROFILE_DATA_SUBDIRS,
  SKIPPABLE_REBUILDABLE_CACHE_SUBDIRS,
  checkExtensionShareEligible,
  parseChromiumMajorVersion,
} from "./launcher.ts";
import {
  CacheMigrationError,
  CacheMigrationManager,
  deleteBackupDir,
  discoverBackups,
  inspectTargetDir,
} from "./cache-migration.ts";
import { handleUiRequest } from "./ui.ts";
import {
  DEFAULT_EXTENSION_SHARE_SETTINGS,
  parseCacheManagementSettings,
  parseExtensionShareSettings,
} from "./settings-presets.ts";

function makeProfile(id: string, name: string, extra?: { engine?: "chromium" | "firefox"; chromiumVersion?: string; ua?: string }) {
  const sample = [
    `id=${id}`,
    `name=${name}`,
    "group=g",
    "cookie=[]",
    "proxytype=noproxy",
    "proxy=",
    `ua=${extra?.ua ?? "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/143.0.0.0 Safari/537.36"}`,
    "resolution=1680*1050",
    "******************",
  ].join("\n");
  const p = parseExport(sample).profiles[0]!;
  if (extra?.engine) p.engine = extra.engine;
  if (extra?.chromiumVersion) p.chromiumVersion = extra.chromiumVersion;
  return p;
}

function setupEnv() {
  const root = mkdtempSync(join(tmpdir(), "mlionix-cache-ext-"));
  const dbPath = join(root, "mlionix.db");
  const dataRoot = join(root, "profiles");
  mkdirSync(dataRoot, { recursive: true });
  const store = new ProfileStore(dbPath);
  const launcher = new Launcher({
    store,
    dataRoot,
    unsafeDisableIdentityGates: true,
    hostPlatform: "win32",
    log: () => {},
  });
  return { root, dataRoot, store, launcher };
}

describe("Cache management (A1-A4)", () => {
  test("changeDataRootWithBackup blocks when profiles are running (409), rejects >184 chars, and backs up old dir", async () => {
    const { root, dataRoot, store, launcher } = setupEnv();
    try {
      const profile = makeProfile("p0000001", "p1");
      store.upsertProfile(profile);
      writeFileSync(join(dataRoot, "marker.txt"), "keep", "utf8");

      // Simulate running profile
      store.recordLaunch({
        profileId: profile.id,
        pid: 999999,
        debugPort: 19222,
        ws: "ws://127.0.0.1:19222/devtools/browser/test",
        startedAt: Date.now(),
      });

      const blockedRes = await handleUiRequest(
        new Request("http://127.0.0.1/ui/api/cache/change-dir", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cacheDir: join(root, "profiles-new") }),
        }),
        launcher,
        store,
        null,
      );
      expect(blockedRes?.status).toBe(409);

      // Also blocked via /ui/api/ui-preferences
      const blockedPref = await handleUiRequest(
        new Request("http://127.0.0.1/ui/api/ui-preferences", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cacheSettings: { cacheDir: join(root, "profiles-new"), autoCleanEnabled: false, autoCleanDays: 30 } }),
        }),
        launcher,
        store,
        null,
      );
      expect(blockedPref?.status).toBe(409);

      // Clear running state
      store.clearLaunch(profile.id);

      // Seed realistic nested browser extension cache & login state inside profile folder
      const extDir = join(dataRoot, profile.id, "Default", "Local Extension Settings", "nkbihfbeogaeaoehlefnkodbefgpgknn");
      const idbDir = join(dataRoot, profile.id, "Default", "IndexedDB");
      mkdirSync(extDir, { recursive: true });
      mkdirSync(idbDir, { recursive: true });
      writeFileSync(join(extDir, "000003.log"), "extension-vault-payload-12345", "utf8");
      writeFileSync(join(idbDir, "ext.ldb"), "indexeddb-binary-state", "utf8");
      writeFileSync(join(dataRoot, profile.id, "Default", "Cookies"), "cookie-db-bytes", "utf8");

      // Path > 184 chars rejected
      await expect(launcher.changeDataRootWithBackup(join(root, "a".repeat(CACHE_DIR_MAX_LENGTH + 10)))).rejects.toThrow(CacheOperationError);

      // Nested parent/child directories rejected
      await expect(launcher.changeDataRootWithBackup(join(dataRoot, "nested-child"))).rejects.toThrow(CacheOperationError);
      await expect(launcher.changeDataRootWithBackup(root)).rejects.toThrow(CacheOperationError);

      // Non-empty target directory rejected (409) without touching source
      const nonEmptyTarget = join(root, "occupied-dir");
      mkdirSync(nonEmptyTarget, { recursive: true });
      writeFileSync(join(nonEmptyTarget, "existing.txt"), "do-not-overwrite", "utf8");
      const occupiedRes = await handleUiRequest(
        new Request("http://127.0.0.1/ui/api/cache/change-dir", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cacheDir: nonEmptyTarget }),
        }),
        launcher,
        store,
        null,
      );
      expect(occupiedRes?.status).toBe(409);

      // Same path -> unchanged
      const sameRes = await launcher.changeDataRootWithBackup(dataRoot);
      expect(sameRes.changed).toBe(false);
      expect(sameRes.restartRequired).toBe(false);

      // Valid new empty path -> lossless verified copy of all extension caches + old dir backed up
      const nextDir = join(root, "profiles-v2");
      const okRes = await handleUiRequest(
        new Request("http://127.0.0.1/ui/api/cache/change-dir", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ cacheDir: nextDir }),
        }),
        launcher,
        store,
        null,
      );
      expect(okRes?.status).toBe(200);
      const body = (await okRes!.json()) as any;
      expect(body.ok).toBe(true);
      expect(body.changed).toBe(true);
      expect(body.restartRequired).toBe(true);
      expect(body.migratedFiles).toBe(4);
      expect(body.migratedBytes).toBeGreaterThan(50);
      expect(typeof body.oldDirBackup).toBe("string");
      expect(existsSync(body.oldDirBackup)).toBe(true);
      expect(existsSync(join(body.oldDirBackup, "marker.txt"))).toBe(true);
      expect(existsSync(nextDir)).toBe(true);
      expect(existsSync(join(nextDir, "marker.txt"))).toBe(true);
      expect(readFileSync(join(nextDir, profile.id, "Default", "Local Extension Settings", "nkbihfbeogaeaoehlefnkodbefgpgknn", "000003.log"), "utf8")).toBe("extension-vault-payload-12345");
      expect(readFileSync(join(nextDir, profile.id, "Default", "IndexedDB", "ext.ldb"), "utf8")).toBe("indexeddb-binary-state");
      expect(readFileSync(join(nextDir, profile.id, "Default", "Cookies"), "utf8")).toBe("cookie-db-bytes");

      const savedPref = parseCacheManagementSettings(store.getUiPreference("cacheSettings"));
      expect(savedPref.cacheDir).toBe(nextDir);
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("repairProfileDirectories recognizes legacy dirs, backs up conflicts, and reports unmatched items", async () => {
    const { root, dataRoot, store, launcher } = setupEnv();
    try {
      const p1 = makeProfile("p0000011", "c1");
      const p2 = makeProfile("p0000022", "f2");
      store.upsertProfile(p1);
      store.upsertProfile(p2);

      // Empty directory -> totalFound = 0
      const emptyRes = await launcher.repairProfileDirectories();
      expect(emptyRes.totalFound).toBe(0);
      expect(emptyRes.message).toContain("未识别到旧版本的缓存数据");

      // Seed legacy dirs: p1 (with conflict), p2 (clean), and an unknown ID
      mkdirSync(join(dataRoot, `Chromium_${p1.id}`), { recursive: true });
      writeFileSync(join(dataRoot, `Chromium_${p1.id}`, "legacy.txt"), "from-old", "utf8");
      mkdirSync(join(dataRoot, p1.id), { recursive: true });
      writeFileSync(join(dataRoot, p1.id, "existing.txt"), "conflict", "utf8");

      mkdirSync(join(dataRoot, `Firefox_${p2.id}`), { recursive: true });
      writeFileSync(join(dataRoot, `Firefox_${p2.id}`, "ff.txt"), "ok", "utf8");

      mkdirSync(join(dataRoot, "Chromium_nonexistent999"), { recursive: true });

      const res = await launcher.repairProfileDirectories();
      expect(res.totalFound).toBe(3);
      expect(res.succeeded).toBe(2);
      expect(res.failed).toBe(1);
      expect(existsSync(join(dataRoot, p1.id, "legacy.txt"))).toBe(true);
      expect(existsSync(join(dataRoot, p2.id, "ff.txt"))).toBe(true);

      // Conflict backup exists for p1
      const entries = readdirSync(dataRoot);
      const conflictBackup = entries.find((name) => name.startsWith(`${p1.id}_`));
      expect(conflictBackup).toBeTruthy();
      expect(existsSync(join(dataRoot, conflictBackup!, "existing.txt"))).toBe(true);

      const failedItem = res.items.find((i) => i.oldName === "Chromium_nonexistent999");
      expect(failedItem?.status).toBe("failed");
      expect(res.healthSummary?.inspectedProfiles).toBe(2);
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("CLEANABLE_CACHE_SUBDIRS and SKIPPABLE_REBUILDABLE_CACHE_SUBDIRS have zero overlap with PROTECTED_PROFILE_DATA_SUBDIRS", () => {
    const protLower = PROTECTED_PROFILE_DATA_SUBDIRS.map((p) => p.toLowerCase());
    for (const list of [CLEANABLE_CACHE_SUBDIRS, SKIPPABLE_REBUILDABLE_CACHE_SUBDIRS]) {
      for (const item of list) {
        const low = item.toLowerCase();
        for (const p of protLower) {
          expect(low === p || low.startsWith(`${p}/`) || p.startsWith(`${low}/`)).toBe(false);
        }
      }
    }
  });

  test("async migrate job with skipRebuildableCaches preserves 100% of extension/wallet assets and verifies SHA-256", async () => {
    const { root, dataRoot, store, launcher } = setupEnv();
    try {
      const p1 = makeProfile("p0000101", "wallet1");
      store.upsertProfile(p1);
      const profDir = join(dataRoot, p1.id);
      mkdirSync(join(profDir, "Default", "Local Extension Settings", "mcohilncbfahbmgdjkbpemcciiolgcge"), { recursive: true });
      mkdirSync(join(profDir, "Default", "IndexedDB"), { recursive: true });
      mkdirSync(join(profDir, "Default", "Local Storage", "leveldb"), { recursive: true });
      mkdirSync(join(profDir, "Default", "Cache", "Cache_Data"), { recursive: true });
      mkdirSync(join(profDir, "Default", "GPUCache"), { recursive: true });
      writeFileSync(join(profDir, "Default", "Local Extension Settings", "mcohilncbfahbmgdjkbpemcciiolgcge", "000005.log"), "okx-wallet-vault", "utf8");
      writeFileSync(join(profDir, "Default", "IndexedDB", "000001.ldb"), "idb-data", "utf8");
      writeFileSync(join(profDir, "Default", "Local Storage", "leveldb", "000001.log"), "ls-data", "utf8");
      writeFileSync(join(profDir, "Default", "Cookies"), "cookie-bytes", "utf8");
      writeFileSync(join(profDir, "Default", "Preferences"), JSON.stringify({ profile: { name: "wallet1" } }), "utf8");
      writeFileSync(join(profDir, "Local State"), JSON.stringify({ os_crypt: { encrypted_key: "abc" } }), "utf8");
      writeFileSync(join(profDir, "Default", "Cache", "Cache_Data", "f_0001"), "disposable-cache", "utf8");
      writeFileSync(join(profDir, "Default", "GPUCache", "data_0"), "disposable-gpu", "utf8");

      const targetDir = join(root, "new-target-empty");
      const insp = await inspectTargetDir({ targetDir, currentDataRoot: dataRoot, knownProfileIds: new Set([p1.id]) });
      expect(insp.canMigrate).toBe(true);
      expect(insp.sourceProfileCount).toBe(1);
      expect(insp.sourceExtensionProfileCount).toBe(1);
      expect(insp.sourceSkippableCacheBytes).toBeGreaterThan(0);

      const mgr = new CacheMigrationManager();
      mgr.startJob({
        mode: "migrate",
        targetDir,
        skipRebuildableCaches: true,
        currentDataRoot: dataRoot,
        defaultDataRoot: dataRoot,
        knownProfileIds: new Set([p1.id]),
        onCommit: (nextRoot) => {
          launcher.setDataRoot(nextRoot);
          store.setUiPreference("cacheSettings", JSON.stringify({ cacheDir: nextRoot, autoCleanEnabled: false, autoCleanDays: 30 }));
        },
      });
      while (mgr.getJobState()?.active) {
        await new Promise((r) => setTimeout(r, 20));
      }
      const done = mgr.getJobState()!;
      expect(done.phase).toBe("completed");
      expect(done.result?.assetSummary.verifiedProfiles).toBe(1);
      expect(done.result?.assetSummary.profilesWithExtensionData).toBe(1);
      expect(done.result?.assetSummary.sha256CheckedFiles).toBeGreaterThanOrEqual(3);
      expect(done.result?.skippedCacheFiles).toBe(2);
      expect(existsSync(join(targetDir, p1.id, "Default", "Cache", "Cache_Data", "f_0001"))).toBe(false);
      expect(existsSync(join(targetDir, p1.id, "Default", "GPUCache", "data_0"))).toBe(false);
      expect(readFileSync(join(targetDir, p1.id, "Default", "Local Extension Settings", "mcohilncbfahbmgdjkbpemcciiolgcge", "000005.log"), "utf8")).toBe("okx-wallet-vault");
      expect(readFileSync(join(targetDir, p1.id, "Default", "Cookies"), "utf8")).toBe("cookie-bytes");
      expect(done.result?.oldDirBackup && existsSync(done.result.oldDirBackup)).toBe(true);
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("switch_only, discoverBackups, restore_backup, and deleteBackupDir enforce safety guards", async () => {
    const { root, dataRoot, store, launcher } = setupEnv();
    try {
      const p1 = makeProfile("p0000202", "existing");
      store.upsertProfile(p1);
      // Create a current dir with empty/fresh data
      mkdirSync(join(dataRoot, p1.id, "Default"), { recursive: true });
      writeFileSync(join(dataRoot, p1.id, "Default", "Preferences"), JSON.stringify({ state: "fresh-empty" }), "utf8");

      // Create a sibling timestamped backup holding the real extension wallet data
      const backupDir = join(root, "profiles.20261228235224");
      mkdirSync(join(backupDir, p1.id, "Default", "Local Extension Settings", "ext1"), { recursive: true });
      writeFileSync(join(backupDir, p1.id, "Default", "Local Extension Settings", "ext1", "000003.log"), "real-wallet-data", "utf8");
      writeFileSync(join(backupDir, p1.id, "Default", "Preferences"), JSON.stringify({ state: "real-backup" }), "utf8");

      const backups = await discoverBackups(dataRoot, dataRoot, new Set([p1.id]));
      expect(backups.length).toBe(1);
      expect(backups[0]!.path).toBe(backupDir);
      expect(backups[0]!.profileCount).toBe(1);
      expect(backups[0]!.extensionProfileCount).toBe(1);

      // Cannot delete active or arbitrary dir
      await expect(deleteBackupDir(dataRoot, dataRoot, dataRoot)).rejects.toThrow(CacheMigrationError);
      const arbitraryDir = join(root, "random-folder");
      mkdirSync(arbitraryDir, { recursive: true });
      await expect(deleteBackupDir(arbitraryDir, dataRoot, dataRoot)).rejects.toThrow(CacheMigrationError);

      // Restore backup into current dataRoot -> archives current dir as .pre-restore.<ts>
      const mgr = new CacheMigrationManager();
      mgr.startJob({
        mode: "restore_backup",
        backupPath: backupDir,
        currentDataRoot: dataRoot,
        defaultDataRoot: dataRoot,
        knownProfileIds: new Set([p1.id]),
        onCommit: (nextRoot) => { launcher.setDataRoot(nextRoot); },
      });
      while (mgr.getJobState()?.active) {
        await new Promise((r) => setTimeout(r, 20));
      }
      const done = mgr.getJobState()!;
      expect(done.phase).toBe("completed");
      expect(done.result?.oldDirBackup).toContain(".pre-restore.");
      expect(existsSync(done.result!.oldDirBackup!)).toBe(true);
      expect(readFileSync(join(dataRoot, p1.id, "Default", "Local Extension Settings", "ext1", "000003.log"), "utf8")).toBe("real-wallet-data");
      expect(existsSync(backupDir)).toBe(true); // backup kept intact!

      // switch_only onto backupDir leaves both dirs intact
      const insp = await inspectTargetDir({ targetDir: backupDir, currentDataRoot: dataRoot, knownProfileIds: new Set([p1.id]) });
      expect(insp.canSwitchDirect).toBe(true);
      expect(insp.canMigrate).toBe(false);
      mgr.startJob({
        mode: "switch_only",
        targetDir: backupDir,
        currentDataRoot: dataRoot,
        defaultDataRoot: dataRoot,
        knownProfileIds: new Set([p1.id]),
        onCommit: (nextRoot) => { launcher.setDataRoot(nextRoot); },
      });
      while (mgr.getJobState()?.active) {
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(mgr.getJobState()?.phase).toBe("completed");
      expect(launcher.getDataRoot()).toBe(backupDir);

      // Switch back to dataRoot and delete backupDir safely
      launcher.setDataRoot(dataRoot);
      const del = await deleteBackupDir(backupDir, dataRoot, dataRoot, new Set([p1.id]));
      expect(del.deleted).toBe(true);
      expect(existsSync(backupDir)).toBe(false);
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("cancelJob during copy rolls back cleanly without harming source", async () => {
    const { root, dataRoot, store } = setupEnv();
    try {
      const p1 = makeProfile("p0000303", "canceltest");
      store.upsertProfile(p1);
      mkdirSync(join(dataRoot, p1.id, "Default"), { recursive: true });
      for (let i = 0; i < 40; i++) {
        writeFileSync(join(dataRoot, p1.id, "Default", `f_${i}.bin`), Buffer.alloc(128 * 1024, i));
      }
      const targetDir = join(root, "cancel-target");
      const mgr = new CacheMigrationManager();
      mgr.startJob({
        mode: "migrate",
        targetDir,
        currentDataRoot: dataRoot,
        defaultDataRoot: dataRoot,
        knownProfileIds: new Set([p1.id]),
      });
      mgr.cancelJob();
      while (mgr.getJobState()?.active) {
        await new Promise((r) => setTimeout(r, 15));
      }
      const st = mgr.getJobState()!;
      expect(st.phase).toBe("cancelled");
      expect(existsSync(join(dataRoot, p1.id, "Default", "f_0.bin"))).toBe(true);
      expect(existsSync(join(targetDir, p1.id))).toBe(false);
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("Extension sharing (B1-B3)", () => {
  test("settings parser defaults to off and clears secureCheck when disabled", () => {
    expect(parseExtensionShareSettings(null)).toEqual(DEFAULT_EXTENSION_SHARE_SETTINGS);
    expect(parseExtensionShareSettings({ enabled: false, secureCheck: true })).toEqual({
      enabled: false,
      secureCheck: false,
    });
    expect(parseExtensionShareSettings({ enabled: true, secureCheck: true })).toEqual({
      enabled: true,
      secureCheck: true,
    });
  });

  test("version gate requires Chrome >= 132 and Chromium engine", () => {
    expect(parseChromiumMajorVersion("155.0.7000.1")).toBe(155);
    expect(parseChromiumMajorVersion("Mozilla/5.0 Chrome/131.0.6778.85 Safari/537.36")).toBe(131);
    expect(checkExtensionShareEligible(155, true, "chromium")).toBe(true);
    expect(checkExtensionShareEligible(132, true, "chromium")).toBe(true);
    expect(checkExtensionShareEligible(131, true, "chromium")).toBe(false);
    expect(checkExtensionShareEligible(155, false, "chromium")).toBe(false);
    expect(checkExtensionShareEligible(155, true, "firefox")).toBe(false);
  });

  test("buildArgs respects extension share toggle, version gate, and secureCheck", () => {
    const { root, store, launcher } = setupEnv();
    try {
      const extDir = join(root, "ext-demo");
      mkdirSync(extDir, { recursive: true });
      writeFileSync(join(extDir, "manifest.json"), JSON.stringify({ manifest_version: 3, name: "Demo", version: "1.0.0" }), "utf8");

      const p155 = makeProfile("p0000155", "c155", { chromiumVersion: "155.0.0.0" });
      const p131 = makeProfile("p0000131", "c131", { chromiumVersion: "131.0.0.0" });
      store.upsertProfile(p155);
      store.upsertProfile(p131);

      (store as any).resolveProfileExtensions = () => ({
        loadable: [{ id: "demo-ext", version: "1.0.0", loadDir: extDir }],
        missingIds: [],
        policies: { pinIds: [], unpinIds: [], autoEnableIds: [], autoDisableIds: [] },
      });

      // Default off: loads extension via --load-extension without share mode
      expect(launcher.isExtensionShareActive(p155)).toBe(false);
      const argsOff = launcher.buildArgs(p155, 19333, join(root, "u155"), []);
      expect(argsOff.some((a) => a.startsWith("--load-extension=") && a.includes(extDir))).toBe(true);

      // Enable share + secureCheck
      store.setUiPreference("extensionShareSettings", JSON.stringify({ enabled: true, secureCheck: true }));
      expect(launcher.isExtensionShareActive(p155)).toBe(true);
      expect(launcher.isExtensionShareActive(p131)).toBe(false);

      const argsOn = launcher.buildArgs(p155, 19333, join(root, "u155"), []);
      expect(argsOn.some((a) => a.startsWith("--load-extension=") && a.includes(extDir))).toBe(true);

      // Corrupt manifest -> secureCheck throws for Chrome 155, but Chrome 131 (<132) is not gated by share secureCheck
      writeFileSync(join(extDir, "manifest.json"), "{ invalid json", "utf8");
      expect(() => launcher.buildArgs(p155, 19333, join(root, "u155"), [])).toThrow("扩展共享安全校验失败");
      expect(() => launcher.buildArgs(p131, 19334, join(root, "u131"), [])).not.toThrow();
    } finally {
      store.close();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
