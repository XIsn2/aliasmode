import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { ProfileStore } from "./store.ts";
import { Launcher, type EphemeralLaunchHandle } from "./launcher.ts";
import { TempSecretBroker } from "./temp-secret-broker.ts";
import {
  TempEnvManager,
  TempEnvError,
  evaluateReadOnlyProbe,
  type TempEnvManagerDeps,
} from "./temp-env-manager.ts";

function makeFixture(deps: TempEnvManagerDeps = {}) {
  const base = mkdtempSync(join(tmpdir(), "mlionix-tenv-test-"));
  const dbPath = join(base, "profiles.sqlite");
  const dataRoot = join(base, "profiles");
  const tempRoot = join(base, "temp-environments");
  mkdirSync(dataRoot, { recursive: true });
  const store = new ProfileStore(dbPath);
  const launcher = new Launcher({
    store,
    dataRoot,
    headless: true,
    unsafeDisableIdentityGates: true,
  });
  const secretBroker = new TempSecretBroker(store);
  const manager = new TempEnvManager(store, launcher, secretBroker, () => {}, deps);
  return {
    base,
    dbPath,
    dataRoot,
    tempRoot,
    store,
    launcher,
    secretBroker,
    manager,
    cleanup: () => {
      try { store.close(); } catch {}
      try { rmSync(base, { recursive: true, force: true }); } catch {}
    },
  };
}

function makeFakeHandle(dir: string, pid = 42424): EphemeralLaunchHandle {
  let resolveExit!: (code: number) => void;
  const exited = new Promise<number>((r) => { resolveExit = r; });
  return {
    pid,
    port: 19222,
    ws: "ws://127.0.0.1:19222/devtools/browser/fake",
    engine: "chromium",
    userDataDir: dir,
    exited,
    injectCookies: async () => {},
    closeGracefully: async () => { resolveExit(0); return true; },
    forceKill: async () => { resolveExit(1); },
    reapHolders: async () => {},
  };
}

describe("Temporary Environments (临时环境) — P0/P1 & SQLite Migration", () => {
  test("losslessly migrates legacy burn_secrets & burn_audit_events into temp_env_* tables and drops old tables", () => {
    const base = mkdtempSync(join(tmpdir(), "mlionix-migrate-test-"));
    const dbPath = join(base, "legacy.sqlite");
    try {
      const legacy = new Database(dbPath);
      legacy.exec(`
        CREATE TABLE burn_secrets (
          secret_id TEXT PRIMARY KEY,
          type TEXT NOT NULL,
          label TEXT NOT NULL DEFAULT '',
          scope TEXT NOT NULL DEFAULT '',
          owner_task_id TEXT NOT NULL DEFAULT '',
          target_kind TEXT NOT NULL DEFAULT 'none',
          target_id TEXT NOT NULL DEFAULT '',
          burn_policy TEXT NOT NULL DEFAULT 'after_success',
          max_reads INTEGER NOT NULL DEFAULT 1,
          read_count INTEGER NOT NULL DEFAULT 0,
          status TEXT NOT NULL DEFAULT 'AVAILABLE',
          version INTEGER NOT NULL DEFAULT 1,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          consumed_at INTEGER NOT NULL DEFAULT 0,
          burned_at INTEGER NOT NULL DEFAULT 0,
          burn_reason TEXT NOT NULL DEFAULT '',
          receipt_id TEXT NOT NULL DEFAULT ''
        );
        CREATE TABLE burn_audit_events (
          event_id TEXT PRIMARY KEY,
          resource_kind TEXT NOT NULL,
          resource_id TEXT NOT NULL,
          action TEXT NOT NULL,
          actor TEXT NOT NULL DEFAULT 'system',
          request_id TEXT NOT NULL DEFAULT '',
          idempotency_key TEXT NOT NULL DEFAULT '',
          result TEXT NOT NULL DEFAULT 'ok',
          detail_code TEXT NOT NULL DEFAULT '',
          receipt_id TEXT NOT NULL DEFAULT '',
          created_at INTEGER NOT NULL
        );
      `);
      const now = Date.now();
      legacy.query(`
        INSERT INTO burn_secrets (secret_id, type, label, scope, burn_policy, max_reads, read_count, status, created_at, expires_at, burned_at, burn_reason)
        VALUES ('sec_legacy_1', 'cookie', 'Legacy Cookie', 'example.com', 'after_read', 1, 1, 'BURNED', ?, ?, ?, 'legacy_burn')
      `).run(now - 5000, now + 60000, now - 1000);
      legacy.query(`
        INSERT INTO burn_secrets (secret_id, type, label, scope, burn_policy, max_reads, read_count, status, created_at, expires_at)
        VALUES ('sec_legacy_2', 'api_token', 'Pending Token', 'api.example.com', 'after_success', 1, 0, 'BURN_PENDING', ?, ?)
      `).run(now - 5000, now + 60000);
      legacy.query(`
        INSERT INTO burn_audit_events (event_id, resource_kind, resource_id, action, actor, result, detail_code, created_at)
        VALUES ('evt_legacy_1', 'secret', 'sec_legacy_1', 'burn', 'user', 'ok', 'zeroed', ?)
      `).run(now - 1000);
      legacy.close();

      const store = new ProfileStore(dbPath);
      const m1 = store.getTempSecretMeta("sec_legacy_1");
      const m2 = store.getTempSecretMeta("sec_legacy_2");
      expect(m1?.status).toBe("DISPOSED");
      expect(m1?.disposePolicy).toBe("after_read");
      expect(m1?.disposeReason).toBe("legacy_burn");
      expect(m2?.status).toBe("DISPOSE_PENDING");

      const audits = store.listTempEnvAuditEvents("secret", "sec_legacy_1");
      expect(audits.length).toBe(1);
      expect(audits[0]?.eventId).toBe("evt_legacy_1");
      store.close();

      const verifyDb = new Database(dbPath, { readonly: true });
      const oldTables = verifyDb.query(
        "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('burn_secrets', 'burn_audit_events')",
      ).all();
      verifyDb.close();
      expect(oldTables.length).toBe(0);
    } finally {
      try { rmSync(base, { recursive: true, force: true }); } catch {}
    }
  });

  test("P1-3 Fail-Closed: unreachable proxy refuses launch (422) and never falls back to direct IP", async () => {
    let launchCalled = false;
    const fx = makeFixture({
      checkProxyFn: async () => ({
        status: "failed",
        attempts: 1,
        successes: 0,
        reason: "connection_failed",
      }),
      launchBrowserFn: async (opts) => {
        launchCalled = true;
        return makeFakeHandle(opts.userDataDir);
      },
    });
    try {
      let err: unknown = null;
      try {
        await fx.manager.createAndLaunchBatch({
          os: "win",
          proxy: { type: "socks5", host: "127.0.0.1", port: "59999", user: "", pass: "" },
          count: 1,
        });
      } catch (e) {
        err = e;
      }
      expect(err).toBeInstanceOf(TempEnvError);
      expect((err as TempEnvError).httpStatus).toBe(422);
      expect((err as TempEnvError).errorClass).toBe("TEMP_ENV_PROXY_UNAVAILABLE");
      expect(launchCalled).toBe(false);
    } finally {
      fx.cleanup();
    }
  });

  test("P1-4 GeoIP Atomic Alignment: handles aligned, unknown, and explicit-override partial conflicts", async () => {
    const fxUnknown = makeFixture({
      lookupGeoIpFn: async () => null,
    });
    try {
      const res = await fxUnknown.manager.resolvePreLaunchGeoIpAlignment(
        { type: "socks5", host: "1.2.3.4", port: "1080", user: "", pass: "" },
      );
      expect(res.status).toBe("unknown");
      expect(res.warnings.length).toBeGreaterThan(0);
    } finally {
      fxUnknown.cleanup();
    }

    const fxConflict = makeFixture({
      lookupGeoIpFn: async () => ({
        ip: "203.0.113.10",
        country: "JP",
        timezone: "Asia/Tokyo",
      }),
    });
    try {
      const res = await fxConflict.manager.resolvePreLaunchGeoIpAlignment(
        { type: "socks5", host: "203.0.113.10", port: "1080", user: "", pass: "" },
        "en-US", "America/New_York",
      );
      expect(res.status).toBe("partial");
      expect(res.resolvedTimezone).toBe("America/New_York");
      expect(res.resolvedLocale).toBe("en-US");
      expect(res.conflicts).toContain("timezone");
      expect(res.conflicts).toContain("locale");
    } finally {
      fxConflict.cleanup();
    }

    const fxAligned = makeFixture({
      lookupGeoIpFn: async () => ({
        ip: "198.51.100.22",
        country: "US",
        timezone: "America/Los_Angeles",
      }),
    });
    try {
      const res = await fxAligned.manager.resolvePreLaunchGeoIpAlignment(
        { type: "http", host: "198.51.100.22", port: "8080", user: "", pass: "" },
      );
      expect(res.status).toBe("aligned");
      expect(res.resolvedTimezone).toBe("America/Los_Angeles");
      expect(res.resolvedLocale).toBe("en-US");
      expect(res.conflicts).toEqual([]);
    } finally {
      fxAligned.cleanup();
    }
  });

  test("P1-5 Read-Only Self-Check: distinguishes aligned vs partial (timezone/WebRTC leak)", () => {
    const fp = {
      os: "win" as const,
      ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/143.0.0.0 Safari/537.36",
      resolution: "1920*1080",
      devicePixelRatio: 1,
      cpuCores: 8,
      noiseSeed: "seed1234567890ab",
      hardwareConcurrency: 8,
      deviceMemory: 8,
      webglVendor: "Google Inc. (NVIDIA)",
      webglRenderer: "ANGLE (NVIDIA, RTX 3060)",
      platform: "Win32",
    };

    const aligned = evaluateReadOnlyProbe(
      {
        language: "en-US",
        timezone: "America/Los_Angeles",
        screenWidth: 1920,
        screenHeight: 1080,
        innerWidth: 1920,
        innerHeight: 1000,
        dpr: 1,
      hardwareConcurrency: 8,
        webglVendor: "Google Inc. (NVIDIA)",
        webglRenderer: "ANGLE (NVIDIA, RTX 3060)",
        userAgent: fp.ua,
        platform: "Win32",
        webrtcPrivateIps: [],
      },
      { locale: "en-US", timezone: "America/Los_Angeles", fingerprint: fp, hasProxy: true },
    );
    expect(aligned.status).toBe("aligned");
    expect(aligned.mismatchedFields.length).toBe(0);

    const partial = evaluateReadOnlyProbe(
      {
        language: "en-US",
        timezone: "Asia/Shanghai",
        screenWidth: 1920,
        screenHeight: 1080,
        innerWidth: 1920,
        innerHeight: 1000,
        dpr: 1,
      hardwareConcurrency: 8,
        webglVendor: "Google Inc. (NVIDIA)",
        webglRenderer: "ANGLE (NVIDIA, RTX 3060)",
        userAgent: fp.ua,
        platform: "Win32",
        webrtcPrivateIps: ["192.168.1.55"],
      },
      { locale: "en-US", timezone: "America/Los_Angeles", fingerprint: fp, hasProxy: true },
    );
    expect(partial.status).toBe("partial");
    expect(partial.mismatchedFields).toContain("timezone");
    expect(partial.mismatchedFields).toContain("webrtcLeak");
  });

  test("P0-1 & P0-2: Verified destruction read-back, zero-URL audit, orphan startup sweep, and convertToRegular", async () => {
    const dirBySession = new Map<string, string>();
    const fx = makeFixture({
      checkProxyFn: async () => ({
        status: "working",
        attempts: 1,
        successes: 1,
        ip: "198.51.100.7",
      }),
      lookupGeoIpFn: async () => ({
        ip: "198.51.100.7",
        country: "US",
        timezone: "America/Los_Angeles",
      }),
      launchBrowserFn: async (opts) => {
        mkdirSync(opts.userDataDir, { recursive: true });
        writeFileSync(join(opts.userDataDir, "Local State"), "{}");
        dirBySession.set(opts.sessionId, opts.userDataDir);
        return makeFakeHandle(opts.userDataDir);
      },
      runSelfCheckFn: async () => ({
        checkedAt: Date.now(),
        status: "aligned",
        items: [],
        mismatchedFields: [],
        warnings: [],
      }),
      exportCookiesFn: async () => [
        {
          name: "sid",
          value: "tok_secret_999",
          domain: ".example.com",
          path: "/",
          expires: Math.floor(Date.now() / 1000) + 3600,
          httpOnly: true,
          secure: true,
          sameSite: "Lax",
        },
      ],
    });

    try {
      const sessions = await fx.manager.createAndLaunchBatch({
        os: "win",
        proxy: { type: "http", host: "198.51.100.7", port: "8080", user: "", pass: "" },
        startupUrls: ["https://secret-bank.example.org/private-token-xyz"],
        count: 2,
      });
      expect(sessions.length).toBe(2);
      expect(fx.store.listProfiles().length).toBe(0);
      expect(fx.store.listTrashed().length).toBe(0);

      const s1 = sessions[0]!;
      const s1Dir = dirBySession.get(s1.sessionId)!;
      expect(existsSync(s1Dir)).toBe(true);
      const closed = await fx.manager.closeSession(s1.sessionId, "test");
      expect(closed.status).toBe("PURGED");
      expect(closed.cleanupVerified).toBe(true);
      expect(existsSync(s1Dir)).toBe(false);

      const auditText = JSON.stringify(fx.store.listTempEnvAuditEvents("temp_env", s1.sessionId));
      expect(auditText).not.toContain("secret-bank.example.org");
      expect(auditText).not.toContain("private-token-xyz");

      const s2 = sessions[1]!;
      const s2Dir = dirBySession.get(s2.sessionId)!;
      const conv = await fx.manager.convertToRegular(s2.sessionId, {
        name: "Converted Main Profile",
        group: "Work",
      });
      expect(conv.profile.name).toBe("Converted Main Profile");
      expect(conv.profile.cookies.length).toBe(1);
      expect(conv.session.status).toBe("CONVERTED");
      expect(existsSync(s2Dir)).toBe(false);
      expect(fx.store.listProfiles().length).toBe(1);

      const orphanDir = join(fx.manager.getTempBaseDir(), "tmp_orphan_crash_999");
      mkdirSync(orphanDir, { recursive: true });
      writeFileSync(join(orphanDir, "Cookies"), "stale");
      expect(existsSync(orphanDir)).toBe(true);

      const swept = fx.manager.reconcileOnStartup();
      expect(swept.cleanedOrphans).toBeGreaterThanOrEqual(1);
      expect(existsSync(orphanDir)).toBe(false);
    } finally {
      fx.cleanup();
    }
  });

  test("real Launcher.launchEphemeralInstance: passes startupUrls without unsafe launch_args error and handles existing downloadsDir", async () => {
    const base = mkdtempSync(join(tmpdir(), "mlionix-tenv-real-launch-"));
    const dbPath = join(base, "profiles.sqlite");
    const dataRoot = join(base, "profiles");
    const existingDownloads = join(base, "Downloads");
    mkdirSync(dataRoot, { recursive: true });
    mkdirSync(existingDownloads, { recursive: true });
    let capturedArgs: string[] = [];
    let cdpAlive = true;
    const store = new ProfileStore(dbPath);
    const launcher = new Launcher({
      store,
      dataRoot,
      binaryPath: "/fake/chrome",
      headless: true,
      unsafeDisableIdentityGates: true,
      ensureMlionixChromium: async () => "/fake/mlionix-chrome",
      spawn: (_bin, args) => {
        capturedArgs = [...args];
        return { pid: 55123, kill: () => { cdpAlive = false; } };
      },
      fetch: async (url) => {
        if (!cdpAlive) throw new Error("ECONNREFUSED");
        const m = url.match(/127\.0\.0\.1:(\d+)\//);
        const port = m?.[1] ?? "0";
        return new Response(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/stub` }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
      isPidAlive: () => cdpAlive,
      portProbe: () => true,
      cdpReadyTimeoutMs: 3000,
    });
    const secretBroker = new TempSecretBroker(store);
    const manager = new TempEnvManager(store, launcher, secretBroker, () => {}, {
      runSelfCheckFn: async () => ({
        checkedAt: Date.now(),
        status: "aligned",
        items: [],
        mismatchedFields: [],
        warnings: [],
      }),
    });
    try {
      const sessions = await manager.createAndLaunchBatch({
        os: "win",
        startupUrls: ["baidu.com"],
        count: 1,
        headless: true,
      });
      expect(sessions.length).toBe(1);
      expect(sessions[0]!.status).toBe("RUNNING");
      expect(capturedArgs).toContain("https://baidu.com/");
      expect(capturedArgs.some((a) => a.startsWith("--lang="))).toBe(true);
      expect(capturedArgs.some((a) => a.startsWith("--crash-dumps-dir="))).toBe(true);
      const closed = await manager.closeSession(sessions[0]!.sessionId, "test");
      expect(closed.status).toBe("PURGED");
    } finally {
      try { store.close(); } catch {}
      try { rmSync(base, { recursive: true, force: true }); } catch {}
    }
  });

  test("persists dual engine (chromium/firefox) and reaps idle sessions according to idleTtlMinutes", async () => {
    const base = mkdtempSync(join(tmpdir(), "mlionix-tenv-dual-"));
    const dataRoot = join(base, "profiles");
    mkdirSync(dataRoot, { recursive: true });
    const store = new ProfileStore(join(base, "profiles.sqlite"));
    const launcher = new Launcher({ store, dataRoot, binaryPath: "/fake/chrome", unsafeDisableIdentityGates: true });
    const broker = new TempSecretBroker(store);
    const manager = new TempEnvManager(store, launcher, broker, () => {}, {
      launchBrowserFn: async ({ sessionId, userDataDir }) => ({
        pid: 12345,
        port: 9333,
        ws: `ws://127.0.0.1:9333/devtools/browser/${sessionId}`,
        engine: "firefox",
        userDataDir,
        exited: new Promise<number>(() => {}),
        injectCookies: async () => {},
        closeGracefully: async () => true,
        forceKill: async () => {},
        reapHolders: async () => {},
      }),
      runSelfCheckFn: async () => ({
        checkedAt: Date.now(),
        status: "aligned",
        items: [],
        mismatchedFields: [],
        warnings: [],
      }),
    });
    try {
      const [ff] = await manager.createAndLaunchBatch({
        os: "mac",
        engine: "firefox",
        idleTtlMinutes: 15,
        count: 1,
      });
      expect(ff!.engine).toBe("firefox");
      expect(ff!.pinnedFingerprint.ua).toContain("Firefox/");
      expect(ff!.idleTtlMs).toBe(15 * 60_000);

      // Should NOT reap before idle TTL expires
      const earlyReap = await manager.reapIdleSessions(ff!.lastActiveAt + 5 * 60_000);
      expect(earlyReap).toEqual([]);

      // Touch extends lifetime
      manager.touchSession(ff!.sessionId, ff!.lastActiveAt + 14 * 60_000);
      const touchedReap = await manager.reapIdleSessions(ff!.lastActiveAt + 20 * 60_000);
      expect(touchedReap).toEqual([]);

      // Reaps once elapsed >= idleTtlMs
      const lateReap = await manager.reapIdleSessions(ff!.lastActiveAt + 35 * 60_000);
      expect(lateReap).toEqual([ff!.sessionId]);
      expect(manager.getSession(ff!.sessionId)?.status).toBe("PURGED");
    } finally {
      manager.dispose();
      try { store.close(); } catch {}
      try { rmSync(base, { recursive: true, force: true }); } catch {}
    }
  });

  test("launchEphemeralInstance clamps --window-size to spec.resolution on 5K ultrawide host screen", async () => {
    const prevScreen = process.env.MLIONIX_HOST_SCREEN;
    const prevAvail = process.env.MLIONIX_HOST_AVAIL;
    const prevScale = process.env.MLIONIX_HOST_SCALE;
    process.env.MLIONIX_HOST_SCREEN = "5120x2160";
    process.env.MLIONIX_HOST_AVAIL = "5120x2100";
    process.env.MLIONIX_HOST_SCALE = "1.25";
    const base = mkdtempSync(join(tmpdir(), "mlionix-tenv-5k-"));
    const store = new ProfileStore(join(base, "profiles.sqlite"));
    const spawnedArgsList: string[][] = [];
    const launcher = new Launcher({
      store,
      dataRoot: join(base, "profiles"),
      binaryPath: "/fake/chrome",
      headless: false,
      hostScale: 1.25,
      unsafeDisableIdentityGates: true,
      ensureMlionixChromium: async () => "/fake/mlionix-chrome",
      spawn: (_bin, args) => {
        spawnedArgsList.push([...args]);
        return { pid: 55200, kill: () => {} };
      },
      fetch: async (url) => {
        const m = url.match(/127\.0\.0\.1:(\d+)\//);
        const port = m?.[1] ?? "0";
        return new Response(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/stub` }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
      isPidAlive: () => false,
      portProbe: () => true,
      cdpReadyTimeoutMs: 3000,
    });
    try {
      const h1 = await launcher.launchEphemeralInstance({
        sessionId: "tenv_5kwin00001",
        profileId: "tenv_5kwin00001",
        userDataDir: join(base, "u1"),
        downloadsDir: join(base, "dl"),
        crashDumpsDir: join(base, "u1", "crash-dumps"),
        resolution: "1920*1080",
      });
      await h1.forceKill();
      const args1 = spawnedArgsList[0]!;
      expect(args1).toContain("--fingerprint-screen-width=1920");
      expect(args1).toContain("--fingerprint-screen-height=1080");
      const win1 = args1.find((a) => a.startsWith("--window-size="))!.slice("--window-size=".length).split(",").map(Number);
      expect(win1[0]).toBe(1248);
      expect(win1[1]).toBe(972);
      expect(win1[0]!).toBeLessThanOrEqual(1920);
      expect(win1[1]!).toBeLessThanOrEqual(1080);

      const h2 = await launcher.launchEphemeralInstance({
        sessionId: "tenv_5kmac00002",
        profileId: "tenv_5kmac00002",
        userDataDir: join(base, "u2"),
        downloadsDir: join(base, "dl"),
        crashDumpsDir: join(base, "u2", "crash-dumps"),
        resolution: "1440*900",
      });
      await h2.forceKill();
      const args2 = spawnedArgsList[1]!;
      expect(args2).toContain("--fingerprint-screen-width=1440");
      expect(args2).toContain("--fingerprint-screen-height=900");
      const win2 = args2.find((a) => a.startsWith("--window-size="))!.slice("--window-size=".length).split(",").map(Number);
      expect(win2[0]!).toBeLessThanOrEqual(1440);
      expect(win2[1]!).toBeLessThanOrEqual(900);
    } finally {
      if (prevScreen === undefined) delete process.env.MLIONIX_HOST_SCREEN; else process.env.MLIONIX_HOST_SCREEN = prevScreen;
      if (prevAvail === undefined) delete process.env.MLIONIX_HOST_AVAIL; else process.env.MLIONIX_HOST_AVAIL = prevAvail;
      if (prevScale === undefined) delete process.env.MLIONIX_HOST_SCALE; else process.env.MLIONIX_HOST_SCALE = prevScale;
      try { store.close(); } catch {}
      try { rmSync(base, { recursive: true, force: true }); } catch {}
    }
  });

  test("launchEphemeralInstance fails fast on early process exit and respects AbortSignal", async () => {
    const base = mkdtempSync(join(tmpdir(), "mlionix-tenv-abort-"));
    const store = new ProfileStore(join(base, "profiles.sqlite"));
    let killed = 0;
    const launcher = new Launcher({
      store,
      dataRoot: join(base, "profiles"),
      binaryPath: "/fake/chrome",
      headless: true,
      unsafeDisableIdentityGates: true,
      ensureMlionixChromium: async () => "/fake/mlionix-chrome",
      spawn: () => ({
        pid: 55300,
        kill: () => { killed++; },
        spawnFailed: Promise.resolve("process_exited_code_1"),
      }),
      fetch: async () => { throw new Error("ECONNREFUSED"); },
      isPidAlive: () => false,
      portProbe: () => true,
      cdpReadyTimeoutMs: 10_000,
    });
    try {
      const t0 = Date.now();
      await expect(launcher.launchEphemeralInstance({
        sessionId: "tenv_earlyexit1",
        profileId: "tenv_earlyexit1",
        userDataDir: join(base, "u1"),
        downloadsDir: join(base, "dl"),
        crashDumpsDir: join(base, "u1", "crash-dumps"),
        resolution: "1920*1080",
      })).rejects.toThrow("browser_launch/process_spawn");
      expect(Date.now() - t0).toBeLessThan(1500);
      expect(killed).toBe(1);

      // AbortSignal stops waitForCdp immediately
      const ac = new AbortController();
      setTimeout(() => ac.abort(), 50);
      const launcherSlow = new Launcher({
        store,
        dataRoot: join(base, "profiles"),
        binaryPath: "/fake/chrome",
        headless: true,
        unsafeDisableIdentityGates: true,
        ensureMlionixChromium: async () => "/fake/mlionix-chrome",
        spawn: () => ({ pid: 55301, kill: () => { killed++; } }),
        fetch: async () => { throw new Error("ECONNREFUSED"); },
        isPidAlive: () => false,
        portProbe: () => true,
        cdpReadyTimeoutMs: 10_000,
      });
      const t1 = Date.now();
      await expect(launcherSlow.launchEphemeralInstance({
        sessionId: "tenv_abort0001",
        profileId: "tenv_abort0001",
        userDataDir: join(base, "u2"),
        downloadsDir: join(base, "dl"),
        crashDumpsDir: join(base, "u2", "crash-dumps"),
        resolution: "1920*1080",
        signal: ac.signal,
      })).rejects.toThrow("launch aborted");
      expect(Date.now() - t1).toBeLessThan(1500);
      expect(killed).toBe(2);
    } finally {
      try { store.close(); } catch {}
      try { rmSync(base, { recursive: true, force: true }); } catch {}
    }
  });

  test("closeSession aborts an in-flight LAUNCHING session cleanly without overwriting PURGED", async () => {
    const base = mkdtempSync(join(tmpdir(), "mlionix-tenv-cancel-"));
    const store = new ProfileStore(join(base, "profiles.sqlite"));
    const launcher = new Launcher({
      store,
      dataRoot: join(base, "profiles"),
      binaryPath: "/fake/chrome",
      headless: true,
      unsafeDisableIdentityGates: true,
      ensureMlionixChromium: async () => "/fake/mlionix-chrome",
      spawn: () => ({ pid: 55399, kill: () => {} }),
      fetch: async () => { throw new Error("ECONNREFUSED"); },
      isPidAlive: () => false,
      portProbe: () => true,
      cdpReadyTimeoutMs: 10_000,
    });
    const broker = new TempSecretBroker(store);
    const manager = new TempEnvManager(store, launcher, broker);
    try {
      const batchPromise = manager.createAndLaunchBatch({ os: "win", count: 1, headless: true });
      let launchingId = "";
      for (let i = 0; i < 40; i++) {
        const list = manager.listSessions();
        const found = list.find((s) => s.status === "LAUNCHING");
        if (found) { launchingId = found.sessionId; break; }
        await new Promise((r) => setTimeout(r, 25));
      }
      expect(launchingId).not.toBe("");
      const closed = await manager.closeSession(launchingId, "ui");
      expect(closed.status).toBe("PURGED");
      const created = await batchPromise;
      expect(created).toEqual([]);
      expect(manager.getSession(launchingId)?.status).toBe("PURGED");
    } finally {
      manager.dispose();
      try { store.close(); } catch {}
      try { rmSync(base, { recursive: true, force: true }); } catch {}
    }
  });

  test("M2 history lifecycle: delete single, clear terminal only, retention prune, and 30d audit prune", () => {
    const base = mkdtempSync(join(tmpdir(), "mlionix-tenv-hist-"));
    const store = new ProfileStore(join(base, "profiles.sqlite"));
    const launcher = new Launcher({ store, dataRoot: join(base, "profiles"), binaryPath: "/fake/chrome", unsafeDisableIdentityGates: true });
    const broker = new TempSecretBroker(store);
    const manager = new TempEnvManager(store, launcher, broker);
    const now = Date.now();
    const makeRec = (sessionId: string, status: any, closedAt: number) => ({
      sessionId,
      name: sessionId,
      os: "win" as const,
      engine: "chromium" as const,
      headless: false,
      proxySummary: "直连（无代理）",
      proxyJson: "",
      startupUrlsCount: 0,
      userDataDir: join(base, sessionId),
      status,
      pid: 0,
      debugPort: 0,
      wsUrl: "",
      pinnedFingerprintJson: "{}",
      geoipAlignmentJson: "{}",
      selfCheckJson: "{}",
      cleanupVerified: true,
      cleanupError: "",
      convertedProfileId: "",
      idleTtlMs: 0,
      lastActiveAt: closedAt,
      createdAt: closedAt,
      closedAt,
    });
    try {
      store.upsertTempEnvSession(makeRec("tenv_run", "RUNNING", 0));
      store.upsertTempEnvSession(makeRec("tenv_fail_clean", "CLEANUP_FAILED", now));
      store.upsertTempEnvSession(makeRec("tenv_old", "PURGED", now - 10 * 86_400_000));
      store.upsertTempEnvSession(makeRec("tenv_new", "LAUNCH_FAILED", now - 3600_000));
      store.upsertTempEnvSession(makeRec("tenv_conv", "CONVERTED", now - 7200_000));

      store.appendTempEnvAuditEvent({
        eventId: "evt_old_audit",
        resourceKind: "temp_env",
        resourceId: "tenv_old",
        action: "destroy_verified",
        actor: "test",
        requestId: "",
        idempotencyKey: "",
        result: "VERIFIED_DELETED",
        detailCode: "dir:tmp_old",
        receiptId: "rcpt_old",
        createdAt: now - 35 * 86_400_000,
      });

      // Cannot delete running or cleanup-failed sessions
      expect(() => manager.deleteHistorySession("tenv_run")).toThrow();
      expect(() => manager.deleteHistorySession("tenv_fail_clean")).toThrow();

      // Default 7d prune drops tenv_old and 35d-old audit event only
      const pruned = manager.pruneExpiredHistory(now);
      expect(pruned.historyPruned).toBe(1);
      expect(pruned.auditPruned).toBe(1);
      expect(manager.getSession("tenv_old")).toBeNull();

      // Delete single terminal record
      expect(manager.deleteHistorySession("tenv_new")).toBe(true);
      expect(manager.getSession("tenv_new")).toBeNull();

      // Clear remaining history keeps RUNNING & CLEANUP_FAILED untouched
      const cleared = manager.clearHistory();
      expect(cleared).toBe(1);
      expect(manager.getSession("tenv_run")?.status).toBe("RUNNING");
      expect(manager.getSession("tenv_fail_clean")?.status).toBe("CLEANUP_FAILED");
      expect(manager.getSession("tenv_conv")).toBeNull();
    } finally {
      manager.dispose();
      try { store.close(); } catch {}
      try { rmSync(base, { recursive: true, force: true }); } catch {}
    }
  });

  test("M2 vault: TOTP generation, handle resolution, outbound redaction, and empty proxy pool fail-closed", async () => {
    const base = mkdtempSync(join(tmpdir(), "mlionix-tenv-m2-"));
    const store = new ProfileStore(join(base, "profiles.sqlite"));
    const launcher = new Launcher({ store, dataRoot: join(base, "profiles"), binaryPath: "/fake/chrome", unsafeDisableIdentityGates: true });
    const broker = new TempSecretBroker(store);
    const manager = new TempEnvManager(store, launcher, broker);
    try {
      const totpMeta = broker.createSecret({
        type: "totp",
        label: "Test 2FA",
        disposePolicy: "after_close",
        payload: "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ",
      });
      const codeRes = broker.generateTotp(totpMeta.secretId, { nowMs: 59_000 });
      expect(codeRes.code).toBe("287082");

      const pwMeta = broker.createSecret({
        type: "password",
        label: "Login PW",
        disposePolicy: "after_success",
        payload: "UltraSecretPass!99",
      });
      expect(broker.redactOutboundText("leak UltraSecretPass!99 here")).toBe("leak [REDACTED:VAULT] here");
      const resolved = broker.resolveVaultHandles(`pw={{vault:${pwMeta.secretId}}}`, { sessionId: "tenv_s1" });
      expect(resolved.resolved).toBe("pw=UltraSecretPass!99");
      expect(broker.getSecret(pwMeta.secretId)?.status).toBe("DISPOSED");

      // Empty proxy pool fails closed
      await expect(manager.createAndLaunchBatch({ useProxyPool: true, count: 1 })).rejects.toThrow("省流代理池暂无可用代理");
    } finally {
      manager.dispose();
      broker.dispose();
      try { store.close(); } catch {}
      try { rmSync(base, { recursive: true, force: true }); } catch {}
    }
  });
});
