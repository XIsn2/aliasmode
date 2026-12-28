import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProfileStore } from "./store.ts";
import { parseExport } from "./parse.ts";
import {
  CACHE_DIR_MAX_LENGTH,
  CacheOperationError,
  Launcher,
  checkExtensionShareEligible,
  parseChromiumMajorVersion,
} from "./launcher.ts";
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

      // Path > 184 chars rejected
      expect(() => launcher.changeDataRootWithBackup(join(root, "a".repeat(CACHE_DIR_MAX_LENGTH + 10)))).toThrow(CacheOperationError);

      // Same path -> unchanged
      const sameRes = launcher.changeDataRootWithBackup(dataRoot);
      expect(sameRes.changed).toBe(false);
      expect(sameRes.restartRequired).toBe(false);

      // Valid new path -> old dir renamed to <old>.<timestamp>, preference saved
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
      expect(typeof body.oldDirBackup).toBe("string");
      expect(existsSync(body.oldDirBackup)).toBe(true);
      expect(existsSync(join(body.oldDirBackup, "marker.txt"))).toBe(true);
      expect(existsSync(nextDir)).toBe(true);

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
