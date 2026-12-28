import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database } from "bun:sqlite";
import { ProfileStore } from "./store.ts";
import { Launcher } from "./launcher.ts";
import { TempSecretBroker, TempSecretBrokerError } from "./temp-secret-broker.ts";
import { EphemeralManager } from "./ephemeral-manager.ts";
import { handleUiRequest } from "./ui.ts";
import { handleRequest } from "./server.ts";

function makeTempEnv() {
  const base = mkdtempSync(join(tmpdir(), "mlionix-eph-test-"));
  const dbPath = join(base, "profiles.sqlite");
  const dataRoot = join(base, "profiles");
  const ephemeralRoot = join(base, "ephemeral");
  mkdirSync(dataRoot, { recursive: true });
  const store = new ProfileStore(dbPath);
  const launcher = new Launcher({
    store,
    dataRoot,
    headless: true,
    unsafeDisableIdentityGates: true,
  });
  return {
    base,
    dbPath,
    ephemeralRoot,
    store,
    launcher,
    cleanup: () => {
      try { store.close(); } catch {}
      try { rmSync(base, { recursive: true, force: true }); } catch {}
    },
  };
}

describe("Ephemeral Profiles & Temporary Environment SecretBroker", () => {
  test("isolates ephemeral directories from main roster/trash and purges all bypass artifacts cleanly", async () => {
    const env = makeTempEnv();
    try {
      const broker = new TempSecretBroker(env.store);
      const mgr = new EphemeralManager({
        store: env.store,
        launcher: env.launcher,
        secretBroker: broker,
        rootDir: env.ephemeralRoot,
      });

      const s1 = await mgr.createSession({ name: "Test A", ttlSeconds: 1800, autoStart: false });
      const s2 = await mgr.createSession({ name: "Test B", ttlSeconds: 1800, autoStart: false });

      expect(s1.sessionId).not.toBe(s2.sessionId);
      expect(s1.storageRoot).not.toBe(s2.storageRoot);
      expect(s1.backingType).toBe("isolated_disk");
      expect(existsSync(join(s1.storageRoot, "manifest.json"))).toBe(true);

      // Must NOT pollute Main profiles or Trash
      expect(env.store.listProfiles().length).toBe(0);
      expect(env.store.listTrashed().length).toBe(0);

      // Path traversal must be rejected
      expect(() => mgr.resolveSessionDir("../outside")).toThrow();
      expect(() => mgr.resolveSessionDir("sess_../escape")).toThrow();

      // Seed bypass artifacts inside every controlled category
      writeFileSync(join(s1.storageRoot, "downloads", "report.pdf"), "pdf-bytes");
      writeFileSync(join(s1.storageRoot, "screenshots", "snap.png"), "png-bytes");
      writeFileSync(join(s1.storageRoot, "upload-staging", "temp.csv"), "csv-bytes");
      writeFileSync(join(s1.storageRoot, "logs", "debug.log"), "log-lines");
      writeFileSync(join(s1.storageRoot, "crash-dumps", "minidump.dmp"), "dmp-bytes");
      writeFileSync(join(s1.storageRoot, "traces", "net.trace"), "trace-bytes");
      writeFileSync(join(s1.storageRoot, "browser-user-data", "Cookies"), "sqlite-cookies");

      const rcpt1 = await mgr.completeSession(s1.sessionId, { reason: "test_done" });
      expect(rcpt1.status).toBe("purged");
      expect(rcpt1.residueScan).toBe("clean");
      expect(rcpt1.residualPathsCount).toBe(0);
      expect(rcpt1.failedCategories).toEqual([]);
      expect(rcpt1.deletedCategories).toContain("downloads");
      expect(rcpt1.deletedCategories).toContain("screenshots");
      expect(rcpt1.deletedCategories).toContain("upload_staging");
      expect(rcpt1.deletedCategories).toContain("logs");
      expect(rcpt1.deletedCategories).toContain("crash_dumps");
      expect(rcpt1.deletedCategories).toContain("traces");
      expect(rcpt1.deletedCategories).toContain("browser_user_data");
      expect(existsSync(s1.storageRoot)).toBe(false);

      // Idempotent second complete returns identical receipt without throwing
      const rcpt2 = await mgr.completeSession(s1.sessionId);
      expect(rcpt2.receiptId).toBe(rcpt1.receiptId);
      expect(rcpt2.status).toBe("purged");

      broker.dispose();
    } finally {
      env.cleanup();
    }
  });

  test("file lock causes CLEANUP_RETRY instead of false PURGED and recovers on sweep", async () => {
    const env = makeTempEnv();
    try {
      let locked = true;
      const broker = new TempSecretBroker(env.store);
      const mgr = new EphemeralManager({
        store: env.store,
        launcher: env.launcher,
        secretBroker: broker,
        rootDir: env.ephemeralRoot,
        removeDirFn: (dir) => {
          if (locked) {
            const err = new Error("EBUSY: resource busy or locked") as Error & { code?: string };
            err.code = "EBUSY";
            throw err;
          }
          rmSync(dir, { recursive: true, force: true });
        },
      });

      const session = await mgr.createSession({ name: "Locked", ttlSeconds: 600, autoStart: false });
      const retryRcpt = await mgr.completeSession(session.sessionId);
      expect(retryRcpt.status).toBe("cleanup_retry");
      expect(retryRcpt.residueScan).toBe("residual_detected");
      expect(env.store.getEphemeralSession(session.sessionId)?.status).toBe("CLEANUP_RETRY");
      expect(existsSync(session.storageRoot)).toBe(true);

      // Unlock and let Janitor sweep
      locked = false;
      const sweepRes = await mgr.runPeriodicSweep();
      expect(sweepRes.purged).toBe(1);
      expect(existsSync(session.storageRoot)).toBe(false);
      expect(env.store.getEphemeralSession(session.sessionId)?.status).toBe("PURGED");

      broker.dispose();
    } finally {
      env.cleanup();
    }
  });

  test("startup Janitor sweeps crashed RUNNING rows and untracked orphan folders + TTL expiry", async () => {
    const env = makeTempEnv();
    try {
      const broker = new TempSecretBroker(env.store);
      const mgr = new EphemeralManager({
        store: env.store,
        launcher: env.launcher,
        secretBroker: broker,
        rootDir: env.ephemeralRoot,
      });

      // Simulated crashed RUNNING record
      const s = await mgr.createSession({ name: "Crashed", ttlSeconds: 600, autoStart: false });
      env.store.updateEphemeralSession(s.sessionId, { status: "RUNNING", pid: 999999 });

      // Simulated untracked orphan directory left on disk
      const orphanDir = join(env.ephemeralRoot, "sess_orphancrash01");
      mkdirSync(join(orphanDir, "downloads"), { recursive: true });
      writeFileSync(join(orphanDir, "downloads", "secret.zip"), "zip");

      const sweep = await mgr.runStartupSweep();
      expect(sweep.purged).toBe(2);
      expect(existsSync(s.storageRoot)).toBe(false);
      expect(existsSync(orphanDir)).toBe(false);
      expect(env.store.getEphemeralSession(s.sessionId)?.status).toBe("PURGED");
      expect(env.store.getEphemeralSession("sess_orphancrash01")?.status).toBe("PURGED");

      // Expired TTL sweep
      const sTtl = await mgr.createSession({ name: "ShortTTL", ttlSeconds: 30, autoStart: false });
      const futureSweep = await mgr.runPeriodicSweep(Date.now() + 60_000);
      expect(futureSweep.purged).toBe(1);
      expect(env.store.getEphemeralSession(sTtl.sessionId)?.status).toBe("PURGED");

      broker.dispose();
    } finally {
      env.cleanup();
    }
  });

  test("SecretBroker guarantees atomic max_reads=1 under concurrent consume, RAM wiping, and zero SQLite plaintext", async () => {
    const env = makeTempEnv();
    try {
      const broker = new TempSecretBroker(env.store);
      const secretTokenValue = "tok_live_ultra_sensitive_99887766";
      const proxyPassValue = "SuperSecretProxyPass!42";

      const meta = broker.createSecret({
        type: "api_token",
        label: "One-shot API Token",
        scope: "api.example.com",
        disposePolicy: "after_read",
        maxReads: 1,
        expiresInSeconds: 300,
        payload: secretTokenValue,
      });

      const proxyMeta = broker.createSecret({
        type: "proxy_credential",
        disposePolicy: "after_close",
        maxReads: 1,
        expiresInSeconds: 300,
        payload: `http://proxyUser:${proxyPassValue}@127.0.0.1:8888`,
      });

      // Sensitive values must NEVER exist anywhere in SQLite database files!
      const rawDb = new Database(env.dbPath, { readonly: true });
      const allSecretRows = JSON.stringify(rawDb.query("SELECT * FROM temp_env_secrets").all());
      const allAuditRows = JSON.stringify(rawDb.query("SELECT * FROM temp_env_audit_events").all());
      rawDb.close();
      expect(allSecretRows).not.toContain(secretTokenValue);
      expect(allSecretRows).not.toContain(proxyPassValue);
      expect(allSecretRows).not.toContain("proxyUser");
      expect(allAuditRows).not.toContain(secretTokenValue);
      expect(allAuditRows).not.toContain(proxyPassValue);
      expect(proxyMeta.label).toBe("http://127.0.0.1:8888");

      // Concurrent race on max_reads=1: strictly 1 succeeds, 1 rejected
      const outcomes = await Promise.allSettled([
        Promise.resolve().then(() => broker.consumeSecret(meta.secretId, { actor: "worker-1" })),
        Promise.resolve().then(() => broker.consumeSecret(meta.secretId, { actor: "worker-2" })),
      ]);
      const fulfilled = outcomes.filter((o) => o.status === "fulfilled");
      const rejected = outcomes.filter((o) => o.status === "rejected");
      expect(fulfilled.length).toBe(1);
      expect(rejected.length).toBe(1);
      expect((fulfilled[0] as PromiseFulfilledResult<any>).value.payload).toBe(secretTokenValue);

      // after_read automatically burned RAM vault
      expect(broker.hasInMemoryPayload(meta.secretId)).toBe(false);
      expect(() => broker.consumeSecret(meta.secretId)).toThrow(TempSecretBrokerError);

      // Startup simulation marks unfinished RAM secrets as EXPIRED
      const restartPending = broker.createSecret({
        type: "login_token",
        label: "Before Restart",
        disposePolicy: "after_success",
        payload: "ephemeral_token_before_restart",
      });
      const brokerAfterRestart = new TempSecretBroker(env.store);
      const clearedCount = brokerAfterRestart.reconcileOnStartup();
      expect(clearedCount).toBeGreaterThanOrEqual(2);
      expect(env.store.getTempSecretMeta(restartPending.secretId)?.status).toBe("EXPIRED");

      // Idempotent burn
      const b1 = broker.disposeSecret(meta.secretId, "double_check");
      expect(b1.alreadyDisposed).toBe(true);

      broker.dispose();
      brokerAfterRestart.dispose();
    } finally {
      env.cleanup();
    }
  });

  test("UI API & Local API endpoints + UI 3-segment switcher contracts hold end-to-end", async () => {
    const env = makeTempEnv();
    try {
      const secretPayload = JSON.stringify([
        { name: "auth_token", value: "top_secret_cookie_val", domain: ".x.com", path: "/" },
      ]);

      // 1. Local API: create burn secret
      const createSecReq = new Request("http://127.0.0.1/api/v1/temp-env/secrets", {
        method: "POST",
        headers: { "Content-Type": "application/json", "Idempotency-Key": "idem-sec-1" },
        body: JSON.stringify({
          type: "cookie",
          label: "X Temp Cookie",
          dispose_policy: "after_read",
          max_reads: 1,
          expires_in_seconds: 300,
          payload: secretPayload,
        }),
      });
      const secRes = await handleRequest(createSecReq, env.launcher, env.store);
      expect(secRes.status).toBe(201);
      const secJson = await secRes.json() as { secret_id: string; status: string };
      expect(secJson.secret_id).toStartWith("sec_");
      expect(secJson.status).toBe("AVAILABLE");

      // 2. Local API: consume once & reject second consume
      const c1 = await handleRequest(
        new Request(`http://127.0.0.1/api/v1/temp-env/secrets/${secJson.secret_id}/consume`, { method: "POST" }),
        env.launcher,
        env.store,
      );
      expect(c1.status).toBe(200);
      const c1Body = await c1.json() as { payload: string; status: string };
      expect(c1Body.payload).toContain("top_secret_cookie_val");
      expect(c1Body.status).toBe("DISPOSED");

      const c2 = await handleRequest(
        new Request(`http://127.0.0.1/api/v1/temp-env/secrets/${secJson.secret_id}/consume`, { method: "POST" }),
        env.launcher,
        env.store,
      );
      expect(c2.status).toBe(410);

      // 3. UI API: create ephemeral container (autoStart=false) + complete + fetch receipt
      const ephCreateRes = await handleUiRequest(
        new Request("http://127.0.0.1/ui/api/ephemeral", {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1" },
          body: JSON.stringify({ name: "UI Eph Check", ttlSeconds: 600, autoStart: false }),
        }),
        env.launcher,
        env.store,
      );
      expect(ephCreateRes?.status).toBe(200);
      const ephJson = await ephCreateRes!.json() as { ok: boolean; session: { sessionId: string } };
      expect(ephJson.ok).toBe(true);

      const ephCompleteRes = await handleUiRequest(
        new Request(`http://127.0.0.1/ui/api/ephemeral/${ephJson.session.sessionId}/complete`, {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1" },
          body: "{}",
        }),
        env.launcher,
        env.store,
      );
      expect(ephCompleteRes?.status).toBe(200);
      const completeBody = await ephCompleteRes!.json() as { ok: boolean; receipt: { status: string; residueScan: string } };
      expect(completeBody.receipt.status).toBe("purged");
      expect(completeBody.receipt.residueScan).toBe("clean");

      // 4. Verify Main roster stays completely empty
      const rosterRes = await handleUiRequest(
        new Request("http://127.0.0.1/ui/api/profiles"),
        env.launcher,
        env.store,
      );
      const rosterJson = await rosterRes!.json() as { profiles: unknown[] };
      expect(rosterJson.profiles.length).toBe(0);

      // 5. Verify Web UI 3-segment switcher and contextual button source
      const appSrc = readFileSync(join(import.meta.dir, "web", "app.tsx"), "utf8");
      const ephSrc = readFileSync(join(import.meta.dir, "web", "ephemeral-sessions.tsx"), "utf8");
      const cssSrc = readFileSync(join(import.meta.dir, "web", "styles.css"), "utf8");
      expect(appSrc).toContain("roster-scope-tabs");
      expect(appSrc).toContain("主环境");
      expect(appSrc).toContain("短期环境");
      expect(appSrc).toContain("临时环境");
      expect(appSrc).toContain("新建短期环境");
      expect(ephSrc).toContain("创建短期环境");
      expect(appSrc).toContain("新增临时凭证");
      expect(cssSrc).toContain(".roster-scope-tabs");
    } finally {
      env.cleanup();
    }
  });

  test("6. real Launcher.launchEphemeralInstance: --crash-dumps-dir passes buildArgs and CDP keeps session RUNNING even if stub PID exits", async () => {
    const base = mkdtempSync(join(tmpdir(), "mlionix-eph-real-launch-"));
    const dbPath = join(base, "profiles.sqlite");
    const dataRoot = join(base, "profiles");
    const ephemeralRoot = join(base, "ephemeral");
    mkdirSync(dataRoot, { recursive: true });
    const store = new ProfileStore(dbPath);
    let spawnArgs: string[] = [];
    let cdpAlive = true;

    const launcher = new Launcher({
      store,
      dataRoot,
      binaryPath: "/fake/chrome",
      unsafeDisableIdentityGates: true,
      ensureMlionixChromium: async () => "/fake/mlionix-chrome",
      spawn: (_binary, args) => {
        spawnArgs = [...args];
        return { pid: 99991, kill: () => {} };
      },
      fetch: async (url) => {
        if (!cdpAlive) {
          throw new Error("ECONNREFUSED");
        }
        const m = url.match(/127\.0\.0\.1:(\d+)\//);
        const port = m?.[1] ?? "0";
        return new Response(JSON.stringify({ webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/test` }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      },
      isPidAlive: () => false,
      portProbe: () => true,
      cdpReadyTimeoutMs: 3000,
    });
    const broker = new TempSecretBroker(store);
    const mgr = new EphemeralManager({
      store,
      launcher,
      secretBroker: broker,
      rootDir: ephemeralRoot,
    });

    try {
      const created = await mgr.createSession({
        name: "Real Launch Test",
        engine: "chromium",
        autoStart: true,
        deleteOnStop: true,
      });
      expect(spawnArgs.some((a) => a.startsWith("--crash-dumps-dir=") && a.includes(created.sessionId))).toBe(true);
      expect(created.status).toBe("RUNNING");
      expect(created.debugPort).toBeGreaterThan(0);

      // Even though stub PID returns false, CDP is alive so session stays RUNNING past poll tick.
      await new Promise((r) => setTimeout(r, 1300));
      expect(mgr.getSession(created.sessionId)?.status).toBe("RUNNING");

      // Once CDP drops, consecutive misses settle exit and deleteOnStop purges cleanly.
      cdpAlive = false;
      const deadline = Date.now() + 3500;
      while (Date.now() < deadline) {
        if (mgr.getSession(created.sessionId)?.status === "PURGED") break;
        await new Promise((r) => setTimeout(r, 150));
      }
      expect(mgr.getSession(created.sessionId)?.status).toBe("PURGED");
      expect(mgr.getCleanupReceipt(created.sessionId)?.status).toBe("purged");
      expect(existsSync(created.storageRoot)).toBe(false);
    } finally {
      broker.dispose();
      try { store.close(); } catch {}
      try { rmSync(base, { recursive: true, force: true }); } catch {}
    }
  });

  test("7. Security regression (S-01 / M-01 / M-02): no plaintext idempotency replay, stagingRoot containment, and junction/symlink unlink", async () => {
    const env = makeTempEnv();
    const stagingRoot = join(env.base, "staging");
    const victimDir = join(env.base, "victim-outside");
    mkdirSync(stagingRoot, { recursive: true });
    mkdirSync(victimDir, { recursive: true });
    const outsideFile = join(victimDir, "keep-me.txt");
    writeFileSync(outsideFile, "MUST_SURVIVE", "utf8");

    const broker = new TempSecretBroker(env.store, { stagingRoot });
    const eph = new EphemeralManager({
      store: env.store,
      launcher: env.launcher,
      secretBroker: broker,
      rootDir: env.ephemeralRoot,
    });
    try {
      // S-01: idempotent replay of consumeSecret MUST NOT return cached plaintext payload
      const sec = broker.createSecret({
        type: "api_token",
        label: "one-time-token",
        disposePolicy: "after_read",
        maxReads: 1,
        payload: "super-secret-once",
      });
      const first = broker.consumeSecret(sec.secretId, {
        actor: "test",
        idempotencyKey: "replay-check-1",
      });
      expect(first.payload).toBe("super-secret-once");
      expect(() =>
        broker.consumeSecret(sec.secretId, {
          actor: "test",
          idempotencyKey: "replay-check-1",
        })
      ).toThrow();

      // M-02: reject stagedFilePath outside stagingRoot AND via junction escape without deleting outsideFile
      expect(() =>
        broker.createSecret({
          type: "import_file",
          disposePolicy: "after_read",
          payload: "hello",
          stagedFilePath: outsideFile,
        })
      ).toThrow();
      expect(existsSync(outsideFile)).toBe(true);

      const junctionPath = join(stagingRoot, "escape-link");
      symlinkSync(victimDir, junctionPath, process.platform === "win32" ? "junction" : "dir");
      expect(() =>
        broker.createSecret({
          type: "import_file",
          disposePolicy: "after_read",
          payload: "hello",
          stagedFilePath: join(junctionPath, "keep-me.txt"),
        })
      ).toThrow();
      expect(existsSync(outsideFile)).toBe(true);

      const validStaged = join(stagingRoot, "temp-upload.txt");
      writeFileSync(validStaged, "sensitive-upload", "utf8");
      const stagedSec = broker.createSecret({
        type: "import_file",
        disposePolicy: "after_read",
        payload: "sensitive-upload",
        stagedFilePath: validStaged,
      });
      broker.disposeSecret(stagedSec.secretId, "test");
      expect(existsSync(validStaged)).toBe(false);

      // M-01: symlink/junction inside ephemeral session dir is unlinked safely; outside victim target stays intact
      const session = await eph.createSession({
        name: "Junction Safety Test",
        ttlSeconds: 600,
        autoStart: false,
        deleteOnStop: true,
      });
      const sessionJunction = join(session.storageRoot, "downloads", "outside-link");
      symlinkSync(victimDir, sessionJunction, process.platform === "win32" ? "junction" : "dir");
      const receipt = await eph.completeSession(session.sessionId, { actor: "test" });
      expect(receipt.status).toBe("purged");
      expect(existsSync(outsideFile)).toBe(true);
      expect(readFileSync(outsideFile, "utf8")).toBe("MUST_SURVIVE");
    } finally {
      await eph.shutdownAll().catch(() => {});
      broker.dispose();
      env.cleanup();
    }
  });
});
