import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Launcher } from "./launcher.ts";
import { ProfileStore } from "./store.ts";
import type { Profile } from "./types.ts";
import { handleUiRequest } from "./ui.ts";
import { serveDashboard } from "./web.ts";
import {
  DEFAULT_SYNC_CONFIG,
  UNSUPPORTED_SYNC_PLATFORM_REASON,
  WINDOW_SYNC_PREF_KEY,
  WindowSyncController,
} from "./window-sync.ts";

function makeProfile(id: string, overrides: Partial<Profile> = {}): Profile {
  return {
    id,
    accId: "",
    name: `Profile ${id}`,
    group: "SyncGroup",
    platform: "x.com",
    username: `user_${id}`,
    password: `secret_${id}`,
    twofa: "",
    proxy: {
      type: "socks5",
      host: "10.20.30.40",
      port: "1080",
      user: "proxySecretUser",
      pass: "proxySecretPass",
    },
    ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/145.0.0.0 Safari/537.36",
    timezone: "America/New_York",
    screenWidth: 1920,
    screenHeight: 1080,
    fingerprintSeed: 10001,
    cookies: [],
    seeded: false,
    ...overrides,
  };
}

function makeFirefoxProfile(id: string, overrides: Partial<Profile> = {}): Profile {
  return makeProfile(id, {
    engine: "firefox",
    firefox: {
      version: 1,
      runtimeVersion: "test-firefox",
      config: { timezone: "America/New_York" },
    },
    ...overrides,
  });
}

/**
 * Writes a lightweight mock JSON-Lines sidecar script executed by `process.execPath` (Bun).
 * Logs every spawn (`argv`, `pid`) and every received command to `logFile` as JSON lines,
 * and supports special test hooks (`__emitStateChanged`, `__crash`, `HANG_READY` env).
 */
function writeMockSidecarScript(dir: string): { scriptPath: string; logPath: string } {
  const scriptPath = join(dir, "mock-sync-sidecar.mjs");
  const logPath = join(dir, "mock-sidecar-events.jsonl");

  const source = `
import { appendFileSync } from "node:fs";

const logPath = process.env.MOCK_SYNC_LOG_PATH;
function record(entry) {
  if (!logPath) return;
  appendFileSync(logPath, JSON.stringify(entry) + "\\n", "utf8");
}

record({ kind: "spawn", pid: process.pid, argv: process.argv.slice(2) });

let state = {
  status: "stopped",
  masterProfileId: null,
  slaveProfileIds: [],
  activeSlaveCount: 0,
  floatingBarVisible: false,
  config: {
    syncKeyboard: true,
    syncMouseClick: true,
    syncMouseWheel: true,
    syncMouseMove: true,
    enableClickDelay: false,
    clickDelayMinSec: 0.05,
    clickDelayMaxSec: 0.30,
    delayRule: "Serial",
    enableTypeDelay: false,
    typeDelayMinSec: 0.02,
    typeDelayMaxSec: 0.10,
    sortRule: "SerialAsc",
    autoTileOnStart: "Uniform",
    showFloatingBar: true,
  },
  lastError: null,
};

function send(obj) {
  process.stdout.write(JSON.stringify(obj) + "\\n");
}

if (process.env.MOCK_SYNC_HANG_READY !== "1") {
  send({ type: "event", event: "ready", state });
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let idx;
  while ((idx = buffer.indexOf("\\n")) >= 0) {
    const line = buffer.slice(0, idx).replace(/\\r$/, "").trim();
    buffer = buffer.slice(idx + 1);
    if (!line) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      continue;
    }
    record({ kind: "cmd", id: msg.id, cmd: msg.cmd, params: msg.params });

    if (msg.cmd === "status") {
      send({ type: "response", id: msg.id, ok: true, state });
      continue;
    }

    if (msg.cmd === "start") {
      const { master, slaves, config } = msg.params ?? {};
      if (config) state.config = { ...state.config, ...config };
      state.status = "running";
      state.masterProfileId = master?.profileId ?? null;
      state.slaveProfileIds = Array.isArray(slaves) ? slaves.map((s) => s.profileId) : [];
      state.activeSlaveCount = state.slaveProfileIds.length;
      state.floatingBarVisible = Boolean(state.config.showFloatingBar);
      state.lastError = null;
      send({ type: "response", id: msg.id, ok: true, state });
      continue;
    }

    if (msg.cmd === "updateRoster") {
      const { master, slaves } = msg.params ?? {};
      const nextSlaves = Array.isArray(slaves) ? slaves.map((s) => s.profileId) : [];
      if (!master || nextSlaves.length === 0) {
        state.status = "stopped";
        state.masterProfileId = null;
        state.slaveProfileIds = [];
        state.activeSlaveCount = 0;
        state.floatingBarVisible = false;
      } else {
        state.masterProfileId = master.profileId;
        state.slaveProfileIds = nextSlaves;
        state.activeSlaveCount = nextSlaves.length;
      }
      send({ type: "response", id: msg.id, ok: true, state });
      continue;
    }

    if (msg.cmd === "pause") {
      state.status = "paused";
      send({ type: "response", id: msg.id, ok: true, state });
      continue;
    }

    if (msg.cmd === "resume") {
      state.status = "running";
      send({ type: "response", id: msg.id, ok: true, state });
      continue;
    }

    if (msg.cmd === "stop") {
      state.status = "stopped";
      state.masterProfileId = null;
      state.slaveProfileIds = [];
      state.activeSlaveCount = 0;
      state.floatingBarVisible = false;
      send({ type: "response", id: msg.id, ok: true, state });
      continue;
    }

    if (msg.cmd === "updateConfig") {
      if (msg.params?.config) {
        state.config = { ...state.config, ...msg.params.config };
        if (state.status !== "stopped") {
          state.floatingBarVisible = Boolean(state.config.showFloatingBar);
        }
      }
      send({ type: "response", id: msg.id, ok: true, state });
      continue;
    }

    if (msg.cmd === "layout") {
      if (msg.params?.mode === "BringAllToFront" && process.env.MOCK_SYNC_FAIL_LAYOUT === "1") {
        send({ type: "response", id: msg.id, ok: false, error: "Simulated layout error", state });
        continue;
      }
      if (process.env.MOCK_SYNC_ASYNC_EVENT_ON_LAYOUT === "1") {
        send({ type: "response", id: msg.id, ok: true, state });
        setTimeout(() => {
          state = {
            ...state,
            status: "paused",
            floatingBarVisible: false,
            config: { ...state.config, enableClickDelay: true },
          };
          send({ type: "event", event: "stateChanged", reason: "hotkey_ctrl_alt_s", state });
        }, 15);
        continue;
      }
      if (process.env.MOCK_SYNC_CRASH_ON_LAYOUT === "1") {
        process.stderr.write("Simulated native hook crash\\n");
        process.exit(42);
      }
      send({ type: "response", id: msg.id, ok: true, state });
      continue;
    }

    if (msg.cmd === "batchInput" || msg.cmd === "tabs") {
      send({ type: "response", id: msg.id, ok: true, state });
      continue;
    }

    if (msg.cmd === "floatingBar") {
      state.floatingBarVisible = Boolean(msg.params?.visible);
      send({ type: "response", id: msg.id, ok: true, state });
      continue;
    }

    if (msg.cmd === "shutdown") {
      record({ kind: "shutdown", pid: process.pid });
      send({ type: "response", id: msg.id, ok: true, state });
      process.exit(0);
    }

    send({ type: "response", id: msg.id, ok: false, error: "Unknown command: " + msg.cmd, state });
  }
});

process.stdin.on("end", () => {
  record({ kind: "stdin_eof", pid: process.pid });
  process.exit(0);
});
`;

  writeFileSync(scriptPath, source, "utf8");
  return { scriptPath, logPath };
}

function readSidecarLogs(logPath: string): Array<Record<string, any>> {
  if (!existsSync(logPath)) return [];
  return readFileSync(logPath, "utf8")
    .split(/\r?\n/)
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

function jsonPost(url: string, body: unknown, origin = "http://127.0.0.1"): Request {
  return new Request(url, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Origin: origin,
    },
    body: JSON.stringify(body),
  });
}

describe("WindowSyncController & /ui/api/sync/* routes", () => {
  let tempDir: string;
  let store: ProfileStore;
  let scriptPath: string;
  let logPath: string;
  const activeControllers: WindowSyncController[] = [];

  beforeEach(() => {
    tempDir = mkdtempSync(join(tmpdir(), "mlionix-window-sync-"));
    store = new ProfileStore(join(tempDir, "profiles.sqlite"));
    const mock = writeMockSidecarScript(tempDir);
    scriptPath = mock.scriptPath;
    logPath = mock.logPath;
    process.env.MOCK_SYNC_LOG_PATH = logPath;
    delete process.env.MOCK_SYNC_HANG_READY;
    delete process.env.MOCK_SYNC_FAIL_LAYOUT;
    delete process.env.MOCK_SYNC_ASYNC_EVENT_ON_LAYOUT;
    delete process.env.MOCK_SYNC_CRASH_ON_LAYOUT;
  });

  afterEach(async () => {
    for (const ctrl of activeControllers.splice(0)) {
      await ctrl.dispose().catch(() => {});
    }
    store.close();
    rmSync(tempDir, { recursive: true, force: true });
    delete process.env.MOCK_SYNC_LOG_PATH;
    delete process.env.MOCK_SYNC_HANG_READY;
    delete process.env.MOCK_SYNC_FAIL_LAYOUT;
    delete process.env.MOCK_SYNC_ASYNC_EVENT_ON_LAYOUT;
    delete process.env.MOCK_SYNC_CRASH_ON_LAYOUT;
  });

  function createController(overrides: Partial<ConstructorParameters<typeof WindowSyncController>[0]> = {}) {
    const controller = new WindowSyncController({
      store,
      binaryPath: process.execPath,
      binaryArgs: [scriptPath],
      hostPlatform: "win32",
      parentPid: process.pid,
      readyTimeoutMs: 5_000,
      commandTimeoutMs: 5_000,
      ...overrides,
    });
    activeControllers.push(controller);
    return controller;
  }

  test("reports supported: false on non-win32 platforms without spawning sidecar", async () => {
    store.upsertProfile(makeProfile("p1"));
    store.upsertProfile(makeProfile("p2"));
    store.recordLaunch({ profileId: "p1", pid: 1001, debugPort: 9201, ws: "ws://127.0.0.1:9201/devtools", startedAt: 1 });
    store.recordLaunch({ profileId: "p2", pid: 1002, debugPort: 9202, ws: "ws://127.0.0.1:9202/devtools", startedAt: 2 });

    const sync = createController({ hostPlatform: "darwin" });
    const status = await sync.getStatus();
    expect(status.supported).toBe(false);
    expect(status.binaryReady).toBe(false);
    expect(status.unsupportedReason).toBe(UNSUPPORTED_SYNC_PLATFORM_REASON);
    expect(status.runningProfiles).toHaveLength(2);

    const launcher = new Launcher({ store, unsafeDisableIdentityGates: true });
    const res = await handleUiRequest(
      jsonPost("http://127.0.0.1/ui/api/sync/start", {
        masterProfileId: "p1",
        slaveProfileIds: ["p2"],
      }),
      launcher,
      store,
      null,
      { sync },
    );
    expect(res!.status).toBe(400);
    const body = await res!.json();
    expect(body).toMatchObject({ ok: false, error: UNSUPPORTED_SYNC_PLATFORM_REASON });
    expect(readSidecarLogs(logPath)).toHaveLength(0);
  });

  test("spawns lazily on first active command, completes ready handshake, and drives start/pause/resume/stop", async () => {
    store.upsertProfile(makeProfile("p1", { name: "Master Alpha", customNo: "07", notes: "Main account", screenWidth: 1600, screenHeight: 900 }));
    store.upsertProfile(makeProfile("p2", { name: "Slave Beta", screenWidth: 1440, screenHeight: 900 }));
    store.upsertProfile(makeProfile("p3", { name: "Slave Gamma", customNo: "03", screenWidth: 1920, screenHeight: 1080 }));

    store.recordLaunch({
      profileId: "p1",
      pid: 2101,
      debugPort: 9301,
      ws: "ws://127.0.0.1:9301/devtools",
      startedAt: 10,
      persona: { screenWidth: 1280, screenHeight: 720 },
    });
    store.recordLaunch({ profileId: "p2", pid: 2102, debugPort: 9302, ws: "ws://127.0.0.1:9302/devtools", startedAt: 20 });
    store.recordLaunch({ profileId: "p3", pid: 2103, debugPort: 9303, ws: "ws://127.0.0.1:9303/devtools", startedAt: 30 });

    const sync = createController();
    const launcher = new Launcher({ store, unsafeDisableIdentityGates: true });

    // Passive GET /status and POST /stop must NOT spawn the sidecar.
    const initialRes = await handleUiRequest(
      new Request("http://127.0.0.1/ui/api/sync/status"),
      launcher,
      store,
      null,
      { sync },
    );
    const initialBody = await initialRes!.json();
    expect(initialBody.ok).toBe(true);
    expect(initialBody.sync).toMatchObject({
      supported: true,
      binaryReady: true,
      status: "stopped",
      masterProfileId: null,
      slaveProfileIds: [],
      activeSlaveCount: 0,
      config: DEFAULT_SYNC_CONFIG,
    });
    expect(initialBody.sync.runningProfiles).toHaveLength(3);
    // Proxy credentials must NEVER leak in runningProfiles.proxySummary!
    const rawJson = JSON.stringify(initialBody);
    expect(rawJson).not.toContain("proxySecretUser");
    expect(rawJson).not.toContain("proxySecretPass");
    expect(initialBody.sync.runningProfiles.find((p: any) => p.id === "p1")).toMatchObject({
      id: "p1",
      serial: 7,
      displayNo: "07",
      name: "Master Alpha",
      engine: "chromium",
      syncEligible: true,
      pid: 2101,
      debugPort: 9301,
      proxySummary: "socks5://10.20.30.40:1080",
      notes: "Main account",
    });

    await handleUiRequest(jsonPost("http://127.0.0.1/ui/api/sync/stop", {}), launcher, store, null, { sync });
    expect(readSidecarLogs(logPath)).toHaveLength(0);

    // First active command (`start`) spawns the sidecar once and passes `--sidecar --parent-pid <pid>`.
    const startRes = await handleUiRequest(
      jsonPost("http://127.0.0.1/ui/api/sync/start", {
        masterProfileId: "p1",
        slaveProfileIds: ["p2", "p3"],
      }),
      launcher,
      store,
      null,
      { sync },
    );
    expect(startRes!.status).toBe(200);
    const started = (await startRes!.json()).sync;
    // Default sortRule is SerialAsc: p2 has store serial 2, p3 has customNo 03 -> ["p2", "p3"].
    expect(started).toMatchObject({
      status: "running",
      masterProfileId: "p1",
      slaveProfileIds: ["p2", "p3"],
      activeSlaveCount: 2,
      floatingBarVisible: true,
    });

    const logsAfterStart = readSidecarLogs(logPath);
    const spawns = logsAfterStart.filter((e) => e.kind === "spawn");
    expect(spawns).toHaveLength(1);
    expect(spawns[0]!.argv).toEqual(["--sidecar", "--parent-pid", String(process.pid)]);

    const startCmd = logsAfterStart.find((e) => e.kind === "cmd" && e.cmd === "start")!;
    expect(startCmd.params.master).toEqual({
      profileId: "p1",
      serialNumber: 7,
      displayNo: "07",
      name: "Master Alpha",
      pid: 2101,
      debugPort: 9301,
      // Uses launch.persona screen dimensions over stored profile dimensions.
      fpMaxWidthDip: 1280,
      fpMaxHeightDip: 720,
    });
    expect(startCmd.params.slaves.map((s: any) => s.profileId)).toEqual(["p2", "p3"]);

    // Pause -> Resume -> Stop reuses the same sidecar process.
    const pauseRes = await handleUiRequest(jsonPost("http://127.0.0.1/ui/api/sync/pause", {}), launcher, store, null, { sync });
    expect((await pauseRes!.json()).sync.status).toBe("paused");

    const resumeRes = await handleUiRequest(jsonPost("http://127.0.0.1/ui/api/sync/resume", {}), launcher, store, null, { sync });
    expect((await resumeRes!.json()).sync.status).toBe("running");

    const stopRes = await handleUiRequest(jsonPost("http://127.0.0.1/ui/api/sync/stop", {}), launcher, store, null, { sync });
    expect((await stopRes!.json()).sync).toMatchObject({
      status: "stopped",
      masterProfileId: null,
      slaveProfileIds: [],
      activeSlaveCount: 0,
      floatingBarVisible: false,
    });

    expect(readSidecarLogs(logPath).filter((e) => e.kind === "spawn")).toHaveLength(1);
  });

  test("excludes Firefox profiles from sync eligibility and rejects Firefox master/slave requests", async () => {
    store.upsertProfile(makeProfile("c1", { name: "Chrome 1" }));
    store.upsertProfile(makeFirefoxProfile("ff1", { name: "Firefox 1" }));

    store.recordLaunch({ profileId: "c1", engine: "chromium", pid: 3001, debugPort: 9401, ws: "ws://127.0.0.1:9401/devtools", startedAt: 1 });
    store.recordLaunch({ profileId: "ff1", engine: "firefox", pid: 3002, debugPort: 51999, ws: "firefox://owner", startedAt: 2 });

    const sync = createController();
    const status = await sync.getStatus();
    const ffRow = status.runningProfiles.find((p) => p.id === "ff1")!;
    expect(ffRow).toMatchObject({
      id: "ff1",
      engine: "firefox",
      syncEligible: false,
      pid: 3002,
      // Private Firefox owner RPC port is never exposed as a CDP debugPort.
      debugPort: 0,
    });

    const launcher = new Launcher({ store, unsafeDisableIdentityGates: true });
    const badSlaveRes = await handleUiRequest(
      jsonPost("http://127.0.0.1/ui/api/sync/start", {
        masterProfileId: "c1",
        slaveProfileIds: ["ff1"],
      }),
      launcher,
      store,
      null,
      { sync },
    );
    expect(badSlaveRes!.status).toBe(400);
    expect((await badSlaveRes!.json()).error).toContain("Firefox");

    const badMasterRes = await handleUiRequest(
      jsonPost("http://127.0.0.1/ui/api/sync/start", {
        masterProfileId: "ff1",
        slaveProfileIds: ["c1"],
      }),
      launcher,
      store,
      null,
      { sync },
    );
    expect(badMasterRes!.status).toBe(400);
    expect((await badMasterRes!.json()).error).toContain("Firefox");
    expect(readSidecarLogs(logPath)).toHaveLength(0);
  });

  test("persists SyncConfig in SQLite ui_preferences and syncs live & cold-start config updates", async () => {
    const dbFile = join(tempDir, "persist.sqlite");
    const store1 = new ProfileStore(dbFile);
    store1.upsertProfile(makeProfile("p1"));
    store1.recordLaunch({ profileId: "p1", pid: 4001, debugPort: 9501, ws: "ws://127.0.0.1:9501/devtools", startedAt: 1 });

    const sync1 = new WindowSyncController({
      store: store1,
      binaryPath: process.execPath,
      binaryArgs: [scriptPath],
      hostPlatform: "win32",
    });
    const launcher1 = new Launcher({ store: store1, unsafeDisableIdentityGates: true });

    // Save config before sidecar is spawned (must persist to SQLite without spawning).
    const cfgRes = await handleUiRequest(
      jsonPost("http://127.0.0.1/ui/api/sync/config", {
        config: {
          syncMouseMove: false,
          enableClickDelay: true,
          clickDelayMinSec: 0.12,
          clickDelayMaxSec: 0.45,
          delayRule: "Random",
          sortRule: "SerialDesc",
          autoTileOnStart: "MasterLeft",
          showFloatingBar: false,
        },
      }),
      launcher1,
      store1,
      null,
      { sync: sync1 },
    );
    expect(cfgRes!.status).toBe(200);
    const savedConfig = (await cfgRes!.json()).sync.config;
    expect(savedConfig).toMatchObject({
      syncMouseMove: false,
      enableClickDelay: true,
      clickDelayMinSec: 0.12,
      clickDelayMaxSec: 0.45,
      delayRule: "Random",
      sortRule: "SerialDesc",
      autoTileOnStart: "MasterLeft",
      showFloatingBar: false,
    });
    expect(store1.getUiPreference(WINDOW_SYNC_PREF_KEY)).not.toBeNull();
    expect(readSidecarLogs(logPath)).toHaveLength(0);

    await sync1.dispose();
    store1.close();

    // Reopen SQLite store and verify new WindowSyncController loads persisted config,
    // then pushes it to sidecar upon first non-start active command (`layout`).
    const store2 = new ProfileStore(dbFile);
    try {
      const sync2 = new WindowSyncController({
        store: store2,
        binaryPath: process.execPath,
        binaryArgs: [scriptPath],
        hostPlatform: "win32",
      });
      activeControllers.push(sync2);

      const reloadedStatus = await sync2.getStatus();
      expect(reloadedStatus.config).toEqual(savedConfig);

      await sync2.layout({ mode: "Uniform" });
      const cmds = readSidecarLogs(logPath).filter((e) => e.kind === "cmd");
      expect(cmds.map((c) => c.cmd)).toEqual(["updateConfig", "layout"]);
      expect(cmds[0]!.params.config).toEqual(savedConfig);

      // Updating config while sidecar is alive sends `updateConfig` immediately.
      await sync2.updateConfig({ syncKeyboard: false });
      const cmdsAfter = readSidecarLogs(logPath).filter((e) => e.kind === "cmd");
      expect(cmdsAfter[cmdsAfter.length - 1]).toMatchObject({
        cmd: "updateConfig",
        params: { config: { ...savedConfig, syncKeyboard: false } },
      });
    } finally {
      store2.close();
    }
  });

  test("applies async stateChanged events from sidecar stdout immediately", async () => {
    process.env.MOCK_SYNC_ASYNC_EVENT_ON_LAYOUT = "1";
    store.upsertProfile(makeProfile("p1"));
    store.upsertProfile(makeProfile("p2"));
    store.recordLaunch({ profileId: "p1", pid: 5001, debugPort: 9601, ws: "ws://127.0.0.1:9601/devtools", startedAt: 1 });
    store.recordLaunch({ profileId: "p2", pid: 5002, debugPort: 9602, ws: "ws://127.0.0.1:9602/devtools", startedAt: 2 });

    const sync = createController();
    await sync.start({ masterProfileId: "p1", slaveProfileIds: ["p2"] });
    expect((await sync.getStatus()).status).toBe("running");

    // Trigger mock sidecar to emit an unsolicited `stateChanged` event 15ms after responding.
    await sync.layout({ mode: "Uniform" });
    await new Promise((r) => setTimeout(r, 60));

    const updated = await sync.getStatus();
    expect(updated.status).toBe("paused");
    expect(updated.floatingBarVisible).toBe(false);
    expect(updated.config.enableClickDelay).toBe(true);
    // Persisted in SQLite too when toggled from FloatingBarWindow!
    expect(JSON.parse(store.getUiPreference(WINDOW_SYNC_PREF_KEY)!).enableClickDelay).toBe(true);
  });

  test("auto-reconciles active roster when a slave or master profile stops", async () => {
    store.upsertProfile(makeProfile("p1", { name: "Master" }));
    store.upsertProfile(makeProfile("p2", { name: "Slave 1" }));
    store.upsertProfile(makeProfile("p3", { name: "Slave 2" }));
    store.recordLaunch({ profileId: "p1", pid: 6001, debugPort: 9701, ws: "ws://127.0.0.1:9701/devtools", startedAt: 1 });
    store.recordLaunch({ profileId: "p2", pid: 6002, debugPort: 9702, ws: "ws://127.0.0.1:9702/devtools", startedAt: 2 });
    store.recordLaunch({ profileId: "p3", pid: 6003, debugPort: 9703, ws: "ws://127.0.0.1:9703/devtools", startedAt: 3 });

    const sync = createController();
    const fakeLauncher = {
      captureLocalSession: async () => false,
      stop: async (id: string) => {
        store.clearLaunch(id);
        return true;
      },
    } as unknown as Launcher;

    await sync.start({ masterProfileId: "p1", slaveProfileIds: ["p2", "p3"] });
    expect((await sync.getStatus()).activeSlaveCount).toBe(2);

    // Closing one slave (`p2`) via `/ui/api/profiles/p2/close` immediately reconciles via `updateRoster`.
    const closeSlaveRes = await handleUiRequest(
      new Request("http://127.0.0.1/ui/api/profiles/p2/close", { method: "POST" }),
      fakeLauncher,
      store,
      null,
      { sync },
    );
    expect((await closeSlaveRes!.json()).ok).toBe(true);

    const afterOneClosed = await sync.getStatus();
    expect(afterOneClosed).toMatchObject({
      status: "running",
      masterProfileId: "p1",
      slaveProfileIds: ["p3"],
      activeSlaveCount: 1,
    });

    const updateRosterCmd = readSidecarLogs(logPath).find((e) => e.kind === "cmd" && e.cmd === "updateRoster");
    expect(updateRosterCmd).toBeDefined();
    expect(updateRosterCmd!.params.master.profileId).toBe("p1");
    expect(updateRosterCmd!.params.slaves.map((s: any) => s.profileId)).toEqual(["p3"]);

    // Closing Master (`p1`) automatically stops synchronization so no stale hooks remain.
    await handleUiRequest(
      new Request("http://127.0.0.1/ui/api/profiles/p1/close", { method: "POST" }),
      fakeLauncher,
      store,
      null,
      { sync },
    );
    const afterMasterClosed = await sync.getStatus();
    expect(afterMasterClosed).toMatchObject({
      status: "stopped",
      masterProfileId: null,
      slaveProfileIds: [],
      activeSlaveCount: 0,
    });
    const cmds = readSidecarLogs(logPath).filter((e) => e.kind === "cmd").map((c) => c.cmd);
    expect(cmds[cmds.length - 1]).toBe("stop");
  });

  test("forwards layout, batch-input (preserving Tab), tabs, and floating-bar commands accurately", async () => {
    store.upsertProfile(makeProfile("p1"));
    store.upsertProfile(makeProfile("p2"));
    store.recordLaunch({ profileId: "p1", pid: 7001, debugPort: 9801, ws: "ws://127.0.0.1:9801/devtools", startedAt: 1 });
    store.recordLaunch({ profileId: "p2", pid: 7002, debugPort: 9802, ws: "ws://127.0.0.1:9802/devtools", startedAt: 2 });

    const sync = createController();
    const launcher = new Launcher({ store, unsafeDisableIdentityGates: true });

    // Custom grid layout
    const layoutRes = await handleUiRequest(
      jsonPost("http://127.0.0.1/ui/api/sync/layout", {
        mode: "Custom",
        profileIds: ["p1", "p2"],
        masterProfileId: "p1",
        rows: 1,
        cols: 2,
        startX: 0,
        startY: 0,
        gapX: 8,
        gapY: 8,
      }),
      launcher,
      store,
      null,
      { sync },
    );
    expect(layoutRes!.status).toBe(200);

    // Sequential batch input with Tab character preserved verbatim
    const batchRes = await handleUiRequest(
      jsonPost("http://127.0.0.1/ui/api/sync/batch-input", {
        mode: "Sequential",
        entries: [
          { profileId: "p1", text: "alice\tsecret1" },
          { profileId: "p2", text: "bob\tsecret2" },
        ],
        clearFirst: true,
        pressEnter: true,
      }),
      launcher,
      store,
      null,
      { sync },
    );
    expect(batchRes!.status).toBe(200);

    // Multi-tab UnifyToMaster & OpenSameUrl
    const unifyRes = await handleUiRequest(
      jsonPost("http://127.0.0.1/ui/api/sync/tabs", {
        action: "UnifyToMaster",
        masterProfileId: "p1",
        profileIds: ["p1", "p2"],
      }),
      launcher,
      store,
      null,
      { sync },
    );
    expect(unifyRes!.status).toBe(200);

    const openUrlRes = await handleUiRequest(
      jsonPost("http://127.0.0.1/ui/api/sync/tabs", {
        action: "OpenSameUrl",
        profileIds: ["p1", "p2"],
        url: "example.com/login",
      }),
      launcher,
      store,
      null,
      { sync },
    );
    expect(openUrlRes!.status).toBe(200);

    // Floating bar visibility toggle
    const barRes = await handleUiRequest(
      jsonPost("http://127.0.0.1/ui/api/sync/floating-bar", { visible: true }),
      launcher,
      store,
      null,
      { sync },
    );
    expect((await barRes!.json()).sync.floatingBarVisible).toBe(true);

    const cmds = readSidecarLogs(logPath).filter((e) => e.kind === "cmd");
    expect(cmds.map((c) => c.cmd)).toEqual(["layout", "batchInput", "tabs", "tabs", "floatingBar"]);
    expect(cmds[1]!.params.entries).toEqual([
      { profileId: "p1", text: "alice\tsecret1" },
      { profileId: "p2", text: "bob\tsecret2" },
    ]);
    // UnifyToMaster excludes master from slave targets
    expect(cmds[2]!.params.master.profileId).toBe("p1");
    expect(cmds[2]!.params.targets.map((t: any) => t.profileId)).toEqual(["p2"]);
    // Bare domain normalized to https://
    expect(cmds[3]!.params.url).toBe("https://example.com/login");
  });

  test("enforces CSRF Origin and application/json Content-Type checks on sync routes", async () => {
    const sync = createController();
    const launcher = new Launcher({ store, unsafeDisableIdentityGates: true });

    const crossOriginPost = await handleUiRequest(
      jsonPost("http://127.0.0.1/ui/api/sync/config", { config: { syncKeyboard: false } }, "https://evil.example"),
      launcher,
      store,
      null,
      { sync },
    );
    expect(crossOriginPost!.status).toBe(403);

    const crossOriginGet = await handleUiRequest(
      new Request("http://127.0.0.1/ui/api/sync/status", {
        headers: { Origin: "https://evil.example" },
      }),
      launcher,
      store,
      null,
      { sync },
    );
    expect(crossOriginGet!.status).toBe(403);

    const nonJsonPost = await handleUiRequest(
      new Request("http://127.0.0.1/ui/api/sync/stop", {
        method: "POST",
        headers: { "Content-Type": "text/plain", Origin: "http://127.0.0.1" },
        body: "{}",
      }),
      launcher,
      store,
      null,
      { sync },
    );
    expect(nonJsonPost!.status).toBe(415);
  });

  test("recovers cleanly after unexpected sidecar crash and disposes cleanly on server shutdown", async () => {
    store.upsertProfile(makeProfile("p1"));
    store.upsertProfile(makeProfile("p2"));
    store.recordLaunch({ profileId: "p1", pid: 8001, debugPort: 9901, ws: "ws://127.0.0.1:9901/devtools", startedAt: 1 });
    store.recordLaunch({ profileId: "p2", pid: 8002, debugPort: 9902, ws: "ws://127.0.0.1:9902/devtools", startedAt: 2 });

    const sync = createController();
    const server = serveDashboard({
      port: 0,
      launcher: new Launcher({ store, unsafeDisableIdentityGates: true }),
      store,
      sync,
      log: () => {},
    });

    try {
      const origin = `http://127.0.0.1:${server.port}`;

      const startRes = await fetch(`${origin}/ui/api/sync/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({ masterProfileId: "p1", slaveProfileIds: ["p2"] }),
      });
      expect(startRes.status).toBe(200);
      expect((await startRes.json()).sync.status).toBe("running");

      // Trigger simulated sidecar crash on next layout command (process.exit(42)).
      // Note: env is read when sidecar spawns, so let's kill the live sidecar process directly!
      const firstSpawnPid = readSidecarLogs(logPath).find((e) => e.kind === "spawn")!.pid as number;
      process.kill(firstSpawnPid);

      // Wait briefly for exit monitor to observe crash.
      for (let i = 0; i < 40; i++) {
        const s = await sync.getStatus();
        if (s.status === "stopped" && s.lastError) break;
        await new Promise((r) => setTimeout(r, 25));
      }

      const crashedStatus = await sync.getStatus();
      expect(crashedStatus.status).toBe("stopped");
      expect(crashedStatus.masterProfileId).toBeNull();
      expect(crashedStatus.slaveProfileIds).toEqual([]);
      expect(crashedStatus.lastError).toContain("exited unexpectedly");

      // Subsequent `start` respawns a fresh sidecar, clears `lastError`, and works normally!
      const restartRes = await fetch(`${origin}/ui/api/sync/start`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Origin: origin },
        body: JSON.stringify({ masterProfileId: "p1", slaveProfileIds: ["p2"] }),
      });
      expect(restartRes.status).toBe(200);
      const recovered = (await restartRes.json()).sync;
      expect(recovered.status).toBe("running");
      expect(recovered.lastError).toBeNull();
      expect(readSidecarLogs(logPath).filter((e) => e.kind === "spawn")).toHaveLength(2);
    } finally {
      await server.stop(true);
    }

    // `server.stop()` must have disposed `sync` and sent `"shutdown"` to the second sidecar!
    const logs = readSidecarLogs(logPath);
    expect(logs.some((e) => e.kind === "shutdown")).toBe(true);
  });

  test("times out cleanly if sidecar hangs before emitting ready event", async () => {
    process.env.MOCK_SYNC_HANG_READY = "1";
    store.upsertProfile(makeProfile("p1"));
    store.recordLaunch({ profileId: "p1", pid: 9001, debugPort: 9951, ws: "ws://127.0.0.1:9951/devtools", startedAt: 1 });

    const sync = createController({ readyTimeoutMs: 150 });
    await expect(sync.floatingBar(true)).rejects.toThrow(/did not report ready/);
    const status = await sync.getStatus();
    expect(status.status).toBe("stopped");
    expect(status.lastError).toContain("did not report ready");
  });

  test("persists unified extended SyncConfig fields (sortRule 4-way, masterPosition, hotkeys, avoidRegion, customLayout) without degradation", async () => {
    const sync = createController();
    const updated = await sync.updateConfig({
      sortRule: "Random",
      masterPosition: "FixedIndex",
      masterFixedIndex: 3,
      hotkeys: { startPause: "Ctrl + Shift + S", stopSync: "Ctrl + Shift + E", toggleBar: "Ctrl + Shift + H", showWindows: "Ctrl + Shift + V" },
      avoidRegion: { left: 100, top: 20, width: 320, height: 180 },
      customLayout: { advanced: true, followMasterMove: true, rows: 3, cols: 4, allowOverflowX: true, allowOverflowY: false, gapPx: 8, gapYPx: 12, startX: 40, startY: 50, width: 960, height: 720 },
    });
    expect(updated.config.sortRule).toBe("Random");
    expect(updated.config.masterPosition).toBe("FixedIndex");
    expect(updated.config.masterFixedIndex).toBe(3);
    expect(updated.config.hotkeys.startPause).toBe("Ctrl + Shift + S");
    expect(updated.config.avoidRegion).toEqual({ left: 100, top: 20, width: 320, height: 180 });
    expect(updated.config.customLayout.cols).toBe(4);
    expect(updated.config.customLayout.width).toBe(960);

    // Reload from SQLite in a fresh controller instance and verify LaunchOrder as well.
    const reloaded = createController();
    const s1 = await reloaded.getStatus();
    expect(s1.config.sortRule).toBe("Random");
    expect(s1.config.masterPosition).toBe("FixedIndex");
    expect(s1.config.masterFixedIndex).toBe(3);
    expect(s1.config.hotkeys.toggleBar).toBe("Ctrl + Shift + H");
    expect(s1.config.customLayout.followMasterMove).toBe(true);

    const s2 = await reloaded.updateConfig({ sortRule: "LaunchOrder" });
    expect(s2.config.sortRule).toBe("LaunchOrder");
  });

  test("records syncEvent receipts in ring buffer, tracks perWindowHealth (OK / WINDOW_GONE), and serves /ui/api/sync/events", async () => {
    const sync = createController();
    const seen: number[] = [];
    const unsub = sync.subscribeEvents((ev) => seen.push(ev.seq));
    try {
      sync.recordSyncReceiptEvent({ phase: "sync.before", eventId: "ev1", kind: "mouse_click", ts: 1000, targetCount: 2, delayRule: "Serial" });
      sync.recordSyncReceiptEvent({ phase: "sync.window.after", eventId: "ev1", kind: "mouse_click", ts: 1012, profileId: "p2", hwnd: 1002, ok: true, code: "OK", elapsedMs: 12 });
      sync.recordSyncReceiptEvent({ phase: "sync.window.after", eventId: "ev1", kind: "mouse_click", ts: 1015, profileId: "p3", hwnd: 1003, ok: false, code: "WINDOW_GONE", error: "Target window is no longer valid", elapsedMs: 0 });
      sync.recordSyncReceiptEvent({ phase: "sync.after", eventId: "ev1", kind: "mouse_click", ts: 1016, okCount: 1, failCount: 1, elapsedMs: 16 });
    } finally {
      unsub();
    }

    expect(seen).toEqual([1, 2, 3, 4]);
    const replay = sync.getEvents(2);
    expect(replay.events.map((e) => e.seq)).toEqual([3, 4]);
    expect(replay.lastSeq).toBe(4);
    expect(replay.perWindowHealth.p2?.status).toBe("ok");
    expect(replay.perWindowHealth.p2?.okCount).toBe(1);
    expect(replay.perWindowHealth.p3?.status).toBe("gone");
    expect(replay.perWindowHealth.p3?.lastCode).toBe("WINDOW_GONE");
    expect(replay.perWindowHealth.p3?.failCount).toBe(1);

    const status = await sync.getStatus();
    expect(status.lastEvent?.eventId).toBe("ev1");
    expect(status.lastEvent?.phase).toBe("sync.after");
    expect(status.perWindowHealth?.p3?.status).toBe("gone");
  });

  test("persists launches.aiManaged in SQLite and excludes AI-managed profiles from syncEligible", async () => {
    const manual1 = makeProfile("m1", { name: "Manual 1", customNo: "21" });
    const manual2 = makeProfile("m2", { name: "Manual 2", customNo: "22" });
    const ai1 = makeProfile("a1", { name: "AI 1", customNo: "1" });
    store.upsertProfile(manual1);
    store.upsertProfile(manual2);
    store.upsertProfile(ai1);

    const now = Date.now();
    store.recordLaunch({
      profileId: "m1",
      pid: 1001,
      debugPort: 9221,
      ws: "ws://127.0.0.1:9221/devtools/browser/m1",
      startedAt: now,
    });
    store.recordLaunch({
      profileId: "m2",
      pid: 1002,
      debugPort: 9222,
      ws: "ws://127.0.0.1:9222/devtools/browser/m2",
      startedAt: now + 1,
      aiManaged: false,
    });
    store.recordLaunch({
      profileId: "a1",
      pid: 1003,
      debugPort: 9223,
      ws: "ws://127.0.0.1:9223/devtools/browser/a1",
      startedAt: now + 2,
      background: true,
      aiManaged: true,
    });

    expect(store.getLaunch("a1")?.aiManaged).toBe(true);
    expect(store.getLaunch("m2")?.aiManaged).toBe(false);
    expect(store.getLaunch("m1")?.aiManaged).toBeUndefined();
    expect(store.listLaunches().find((l) => l.profileId === "a1")?.aiManaged).toBe(true);

    const sync = createController();
    const status = await sync.getStatus();
    const byId = new Map(status.runningProfiles.map((p) => [p.id, p]));
    expect(byId.get("a1")?.aiManaged).toBe(true);
    expect(byId.get("a1")?.syncEligible).toBe(false);
    expect(byId.get("m1")?.aiManaged).toBe(false);
    expect(byId.get("m1")?.syncEligible).toBe(true);
    expect(byId.get("m2")?.aiManaged).toBe(false);
    expect(byId.get("m2")?.syncEligible).toBe(true);
  });
});
