import { describe, expect, test } from "bun:test";
import { mkdtempSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseMoreLoginProxy } from "./morelogin-proxy.ts";
import { ProfileStore } from "./store.ts";
import { handleUiRequest, listUiProfiles } from "./ui.ts";
import { Launcher } from "./launcher.ts";
import {
  buildNumberedIcoBuffer,
  buildTaskbarHelperArgs,
  ensureNumberedIconFile,
  ensureTaskbarHelperExe,
  expectedWindowClassForEngine,
  formatBadgeNumber,
} from "./taskbar-icon.ts";
import {
  captureCdpWindowBounds,
  isWindowBoundsVisible,
  normalizeCdpWindowBounds,
  readChromiumPrefsWindowBounds,
  restoreCdpWindowBounds,
  watchBrowserWindowBounds,
  writeChromiumPrefsWindowBounds,
} from "./window-bounds.ts";
import type { Profile } from "./types.ts";

function makeProfile(overrides: Partial<Profile> = {}): Profile {
  return {
    id: "prof01",
    accId: "",
    name: "Account 01",
    group: "Warmup",
    platform: "x.com",
    username: "user1",
    password: "pw1",
    twofa: "",
    proxy: null,
    ua: "",
    timezone: "America/New_York",
    screenWidth: 1920,
    screenHeight: 1080,
    fingerprintSeed: 12345,
    cookies: [],
    seeded: false,
    ...overrides,
  };
}

describe("F3: Notes persistence & UI API", () => {
  test("persists notes in SQLite and exposes them in roster & edit APIs without mutating legacy rows", async () => {
    const dir = mkdtempSync(join(tmpdir(), "alias-f3-"));
    const store = new ProfileStore(join(dir, "profiles.sqlite"));
    try {
      store.upsertProfile(makeProfile({ id: "p1", notes: "Main TikTok account" }));
      store.upsertProfile(makeProfile({ id: "p2" }));

      expect(store.getProfile("p1")?.notes).toBe("Main TikTok account");
      expect("notes" in (store.getProfile("p2") ?? {})).toBe(false);

      const uiRows = listUiProfiles(store);
      expect(uiRows.find((r) => r.id === "p1")?.notes).toBe("Main TikTok account");

      const launcher = new Launcher({ store, unsafeDisableIdentityGates: true });
      const res = await handleUiRequest(
        new Request("http://127.0.0.1/ui/api/profiles/p2/update", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ set: { notes: "Updated inline remark" } }),
        }),
        launcher,
        store,
      );
      expect((await res!.json()).ok).toBe(true);
      expect(store.getProfile("p2")?.notes).toBe("Updated inline remark");
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("F4 & F5: MoreLogin proxy parser, Batch Proxy Modify, and Proxy Library", () => {
  test("parses all MoreLogin proxy formats including refresh URLs and IPv6", () => {
    // Format 1: protocol://host:port:user:pass[refreshUrl]
    const p1 = parseMoreLoginProxy("socks5://isp.decodo.com:10001:myuser:my:pass[https://api.example.com/refresh?id=1]", "auto");
    expect(p1).toMatchObject({
      type: "socks5",
      host: "isp.decodo.com",
      port: "10001",
      user: "myuser",
      pass: "my:pass",
      refreshUrl: "https://api.example.com/refresh?id=1",
      legacyString: "isp.decodo.com:10001:myuser:my:pass",
    });

    // Format 2: protocol://user:pass@host:port[refreshUrl]
    const p2 = parseMoreLoginProxy("http://alice:p%40ss@1.2.3.4:8080[http://rotate.local/r]", "auto");
    expect(p2).toMatchObject({
      type: "http",
      host: "1.2.3.4",
      port: "8080",
      user: "alice",
      pass: "p@ss",
      refreshUrl: "http://rotate.local/r",
      legacyString: "1.2.3.4:8080:alice:p@ss",
    });

    // Format 3: bare host:port:user:pass defaults to SOCKS5 in auto mode (MoreLogin Rule #2)
    const p3 = parseMoreLoginProxy("192.168.0.1:8000:u:p{分组}(代理名称)", "auto");
    expect(p3).toMatchObject({
      type: "socks5",
      host: "192.168.0.1",
      port: "8000",
      user: "u",
      pass: "p",
      proxyGroup: "分组",
      proxyName: "代理名称",
      legacyString: "192.168.0.1:8000:u:p",
    });

    // Format 4: bracketed IPv6 + uppercase HTTP + [refreshURL]{group}(name)
    const p4 = parseMoreLoginProxy("HTTP://[2001:db8:2de:0:0:0:0:e13]:8000:u6:p6[https://r.example/1]{G1}(N1)", "auto");
    expect(p4).toMatchObject({
      type: "http",
      host: "2001:db8:2de:0:0:0:0:e13",
      port: "8000",
      user: "u6",
      pass: "p6",
      refreshUrl: "https://r.example/1",
      proxyGroup: "G1",
      proxyName: "N1",
      legacyString: "[2001:db8:2de:0:0:0:0:e13]:8000:u6:p6",
    });

    // Format 5: IPv6 user:pass@[host]:port[refreshURL]{group}(name)
    const p5 = parseMoreLoginProxy("socks5://user6:pass6@[2001:db8::9]:1080[http://r]{组}(名)", "auto");
    expect(p5).toMatchObject({
      type: "socks5",
      host: "2001:db8::9",
      port: "1080",
      user: "user6",
      pass: "pass6",
      refreshUrl: "http://r",
      proxyGroup: "组",
      proxyName: "名",
    });
  });

  test("checks individual profile proxies sequentially and persists status/country/city/ip across roster reloads", async () => {
    const dir = mkdtempSync(join(tmpdir(), "alias-seqcheck-"));
    const store = new ProfileStore(join(dir, "profiles.sqlite"));
    try {
      store.upsertProfile(makeProfile({
        id: "p1",
        proxy: { type: "socks5", host: "82.22.73.2", port: "7208", user: "u", pass: "p" },
      }));
      const launcher = new Launcher({ store, unsafeDisableIdentityGates: true });
      const res = await handleUiRequest(
        new Request("http://127.0.0.1/ui/api/profiles/p1/check-proxy", {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1" },
          body: "{}",
        }),
        launcher,
        store,
        null,
        {
          proxyCheck: async () => ({
            status: "working",
            attempts: 1,
            successes: 1,
            ip: "82.22.89.99",
            country: "JP",
            city: "Tokyo",
          }),
        },
      );
      const json = await res!.json();
      expect(json.ok).toBe(true);
      expect(json.result).toMatchObject({ status: "working", ip: "82.22.89.99", country: "JP", city: "Tokyo" });

      const roster = listUiProfiles(store);
      expect(roster[0]?.proxyCheck).toMatchObject({ status: "working", ip: "82.22.89.99", country: "JP", city: "Tokyo" });

      // Changing the profile's proxy automatically clears the stale check status
      store.upsertProfile(makeProfile({
        id: "p1",
        proxy: { type: "socks5", host: "99.99.99.99", port: "7208", user: "u", pass: "p" },
      }));
      expect(store.getProxyCheckStatus("p1")).toBeNull();

      // Restarting the software (clearAllProxyCheckStatuses) resets remaining statuses to unchecked
      store.setProxyCheckStatus("p1", { status: "working", ip: "1.2.3.4", checkedAt: Date.now() });
      expect(listUiProfiles(store)[0]?.proxyCheck?.status).toBe("working");
      store.clearAllProxyCheckStatuses();
      expect(listUiProfiles(store)[0]?.proxyCheck).toBeUndefined();
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("imports proxies into Proxy Library, skips duplicates, checks status, and batch-assigns to profiles", async () => {
    const dir = mkdtempSync(join(tmpdir(), "alias-f4f5-"));
    const store = new ProfileStore(join(dir, "profiles.sqlite"));
    try {
      store.upsertProfile(makeProfile({ id: "p1" }));
      store.upsertProfile(makeProfile({ id: "p2" }));
      const launcher = new Launcher({ store, unsafeDisableIdentityGates: true });

      const importRes = await handleUiRequest(
        new Request("http://127.0.0.1/ui/api/saved-proxies/import", {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1" },
          body: JSON.stringify({
            text: "http://1.1.1.1:8080:u1:p1\nsocks5://u2:p2@2.2.2.2:1080\nhttp://1.1.1.1:8080:u1:p1",
            protocol: "auto",
            skipDuplicates: true,
          }),
        }),
        launcher,
        store,
      );
      const imported = await importRes!.json();
      expect(imported).toMatchObject({ ok: true, importedCount: 2, skippedDuplicates: 1, invalidCount: 0 });

      const checkRes = await handleUiRequest(
        new Request("http://127.0.0.1/ui/api/saved-proxies/check", {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1" },
          body: JSON.stringify({ ids: imported.importedIds }),
        }),
        launcher,
        store,
        null,
        {
          proxyCheck: async (spec) => ({
            status: "working",
            attempts: 1,
            successes: 1,
            ip: spec.host,
            country: "US",
          }),
        },
      );
      expect((await checkRes!.json()).ok).toBe(true);
      expect(store.listSavedProxies()[0]?.status).toBe("working");

      const batchRes = await handleUiRequest(
        new Request("http://127.0.0.1/ui/api/profiles/batch-proxy", {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1" },
          body: JSON.stringify({
            assignments: [
              { id: "p1", proxy: "1.1.1.1:8080:u1:p1", proxyType: "http", ipChannel: "maxmind" },
              { id: "p2", proxy: "2.2.2.2:1080:u2:p2", proxyType: "socks5", ipChannel: "ip-api" },
            ],
          }),
        }),
        launcher,
        store,
        null,
        { timezoneFetch: async () => new Response("{}", { status: 500 }) },
      );
      expect(await batchRes!.json()).toMatchObject({ ok: true, updated: 2 });
      expect(store.getProfile("p1")?.proxy).toEqual({ type: "http", host: "1.1.1.1", port: "8080", user: "u1", pass: "p1" });
      expect(store.getProfile("p2")?.proxy).toEqual({ type: "socks5", host: "2.2.2.2", port: "1080", user: "u2", pass: "p2" });

      const editP1Res = await handleUiRequest(new Request("http://127.0.0.1/ui/api/profiles/p1"), launcher, store);
      const editP2Res = await handleUiRequest(new Request("http://127.0.0.1/ui/api/profiles/p2"), launcher, store);
      expect((await editP1Res!.json()).profile.ipChannel).toBe("maxmind");
      expect((await editP2Res!.json()).profile.ipChannel).toBe("ip-api");

      const appSrc = readFileSync(join(import.meta.dir, "web", "app.tsx"), "utf8");
      const cssSrc = readFileSync(join(import.meta.dir, "web", "styles.css"), "utf8");
      const zhSrc = readFileSync(join(import.meta.dir, "web", "locales", "zh-CN.json"), "utf8");
      expect(appSrc).toContain("IP_CHANNEL_OPTIONS.map");
      expect(appSrc).toContain("setBatchProxyIpChannel");
      expect(appSrc).not.toContain("IP2Location / MlioNix GeoIP");
      expect(appSrc).not.toContain("morelogin-format-guide");
      expect(appSrc).toContain("proxy-format-popover");
      expect(appSrc).toContain('hasBatchDiffProxy ? "btn primary" : "btn batch-proxy-check-empty"');
      expect(appSrc).toContain("morelogin-status-col");
      expect(appSrc).toContain("morelogin-line-spinner");
      expect(appSrc).toContain("BATCH_PROXY_MODAL_CHECK_CONCURRENCY");
      const helpBtnBlock = cssSrc.slice(cssSrc.indexOf(".proxy-help-icon-btn {"), cssSrc.indexOf(".proxy-format-popover {"));
      expect(helpBtnBlock).toContain("cursor: pointer;");
      expect(helpBtnBlock).not.toContain("cursor: help;");
      expect(cssSrc).toContain("color-mix(in srgb, var(--accent-fill) 84%, transparent)");
      expect(zhSrc).toContain("仅支持HTTP、HTTPS、SSH、SOCKS5四种代理类型");
      expect(zhSrc).toContain("1.代理类型://代理host:代理端口:代理账号:代理密码[刷新URL]");
      expect(zhSrc).toContain("2.代理类型://代理账号:代理密码@代理host:代理端口[刷新URL]");
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("F6: Numbered Windows Taskbar Icon Generator", () => {
  test("formats profile numbers like MoreLogin and builds valid multi-size .ico files", async () => {
    expect(formatBadgeNumber(1)).toBe("01");
    expect(formatBadgeNumber("5")).toBe("05");
    expect(formatBadgeNumber("26")).toBe("26");
    expect(formatBadgeNumber("150")).toBe("150");

    const ico = buildNumberedIcoBuffer("26", "chromium");
    expect(ico.readUInt16LE(0)).toBe(0); // Reserved
    expect(ico.readUInt16LE(2)).toBe(1); // Type = ICON
    expect(ico.readUInt16LE(4)).toBe(9); // 9 sizes: 16, 20, 24, 32, 40, 48, 64, 96, 128
    expect(ico.readUInt8(6)).toBe(16);
    expect(ico.readUInt8(6 + 16)).toBe(20);
    expect(ico.readUInt8(6 + 32)).toBe(24);
    expect(ico.readUInt8(6 + 48)).toBe(32);
    expect(ico.readUInt8(6 + 64)).toBe(40);
    expect(ico.readUInt8(6 + 80)).toBe(48);
    expect(ico.readUInt8(6 + 96)).toBe(64);
    expect(ico.readUInt8(6 + 112)).toBe(96);
    expect(ico.readUInt8(6 + 128)).toBe(128);

    const dir = mkdtempSync(join(tmpdir(), "alias-f6-"));
    try {
      const path = ensureNumberedIconFile(dir, 5, "chromium");
      expect(existsSync(path)).toBe(true);
      expect(readFileSync(path).length).toBe(ico.length);
      if (process.platform === "win32") {
        const helperExe = await ensureTaskbarHelperExe(dir);
        expect(helperExe).toBeTruthy();
        expect(helperExe!).toContain("mlionix-taskbar-helper-v6.exe");
        expect(existsSync(helperExe!)).toBe(true);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("binds helper args to exact binaryPath/class and passes native v6 isolation self-tests", async () => {
    expect(expectedWindowClassForEngine("chromium")).toBe("Chrome_WidgetWin_1");
    expect(expectedWindowClassForEngine("firefox")).toBe("MozillaWindowClass");

    const args = buildTaskbarHelperArgs(
      {
        profileId: "prof12",
        pid: 4321,
        displayNo: 12,
        engine: "chromium",
        cacheDir: "E:\\cache",
        binaryPath: "E:\\MlioNix\\chrome.exe",
        titleLabel: "Account 12 · #12",
      },
      "E:\\cache\\icon.ico",
    );
    expect(args).toEqual([
      "4321",
      "E:\\cache\\icon.ico",
      "MlioNix.Profile.prof12.12.v6",
      "Account 12 · #12",
      "E:\\MlioNix\\chrome.exe",
      "Chrome_WidgetWin_1",
    ]);

    if (process.platform === "win32") {
      const dir = mkdtempSync(join(tmpdir(), "alias-f6-selftest-"));
      try {
        // Ensure legacy v4/v5 artifacts in cacheDir are cleaned up on v6 compilation
        writeFileSync(join(dir, "aliasmode-taskbar-helper-v5.exe"), "stale");
        const helperExe = await ensureTaskbarHelperExe(dir);
        expect(helperExe).toBeTruthy();
        expect(existsSync(join(dir, "aliasmode-taskbar-helper-v5.exe"))).toBe(false);

        const proc = Bun.spawn([helperExe!, "--self-test"], {
          stdout: "pipe",
          stderr: "pipe",
          windowsHide: true,
        });
        const [exitCode, stderrText] = await Promise.all([
          proc.exited,
          new Response(proc.stderr).text(),
        ]);
        expect(stderrText).toBe("");
        expect(exitCode).toBe(0);
      } finally {
        rmSync(dir, { recursive: true, force: true });
      }
    }
  });
});

describe("F7: Browser Window Position & Size Memory", () => {
  test("persists window bounds per profile, reads/writes Chromium Default/Preferences, validates visibility, and passes --window-position in buildArgs", async () => {
    const dir = mkdtempSync(join(tmpdir(), "alias-f7-"));
    const store = new ProfileStore(join(dir, "profiles.sqlite"));
    try {
      const p = makeProfile({ id: "prof05" });
      store.upsertProfile(p);
      const launcher = new Launcher({ store, unsafeDisableIdentityGates: true });
      const userDir = join(dir, "u");

      // First launch without saved bounds uses default (0,0)
      const defaultArgs = launcher.buildArgs(p, 9222, userDir, []);
      expect(defaultArgs).toContain("--window-position=0,0");

      // Simulate Chromium flushing window_placement on fast native 'X' close before CDP tick
      mkdirSync(join(userDir, "Default"), { recursive: true });
      writeFileSync(
        join(userDir, "Default", "Preferences"),
        JSON.stringify({
          browser: {
            window_placement: { left: 180, top: 540, right: 1200, bottom: 1180, maximized: false },
          },
        }),
      );
      expect(readChromiumPrefsWindowBounds(userDir)).toEqual({
        left: 180,
        top: 540,
        width: 1020,
        height: 640,
        windowState: "normal",
      });

      // Next buildArgs automatically harvests Preferences bounds so it never overwrites with 0,0!
      const fromPrefsArgs = launcher.buildArgs(p, 9222, userDir, []);
      expect(fromPrefsArgs).toContain("--window-position=180,540");
      expect(fromPrefsArgs).toContain("--window-size=1020,640");

      // Save updated bottom-left position for #05 and sync back to Preferences
      store.setWindowBounds("prof05", { left: 40, top: 420, width: 1020, height: 620, windowState: "normal" });
      writeChromiumPrefsWindowBounds(userDir, { left: 40, top: 420, width: 1020, height: 620, windowState: "normal" });
      expect(readChromiumPrefsWindowBounds(userDir)).toEqual({
        left: 40,
        top: 420,
        width: 1020,
        height: 620,
        windowState: "normal",
      });

      const restoredArgs = launcher.buildArgs(p, 9222, userDir, []);
      expect(restoredArgs).toContain("--window-position=40,420");
      expect(restoredArgs).toContain("--window-size=1020,620");

      // Disconnected monitor bounds fail visibility check and fall back to (0,0)
      expect(
        isWindowBoundsVisible(
          { left: 3800, top: 100, width: 900, height: 700 },
          { left: 0, top: 0, width: 1920, height: 1080 },
        ),
      ).toBe(false);
      expect(normalizeCdpWindowBounds({ windowState: "minimized", left: 0, top: 0, width: 800, height: 600 })).toBeNull();
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("captures, watches, and restores window bounds over CDP WebSocket", async () => {
    let currentBounds = { left: 120, top: 340, width: 980, height: 700, windowState: "normal" };
    const server = Bun.serve({
      port: 0,
      fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("no", { status: 400 })),
      websocket: {
        message(ws, raw) {
          const { id, method, params } = JSON.parse(String(raw));
          if (method === "Target.getTargets") {
            ws.send(JSON.stringify({ id, result: { targetInfos: [{ targetId: "t1", type: "page" }] } }));
          } else if (method === "Browser.getWindowForTarget") {
            ws.send(JSON.stringify({ id, result: { windowId: 7 } }));
          } else if (method === "Browser.getWindowBounds") {
            ws.send(JSON.stringify({ id, result: { bounds: currentBounds } }));
          } else if (method === "Browser.setWindowBounds") {
            currentBounds = { ...currentBounds, ...params.bounds };
            ws.send(JSON.stringify({ id, result: {} }));
          }
        },
      },
    });
    const wsUrl = `ws://127.0.0.1:${server.port}/devtools/browser/mock`;
    try {
      const captured = await captureCdpWindowBounds(wsUrl);
      expect(captured).toEqual({ left: 120, top: 340, width: 980, height: 700, windowState: "normal" });

      const restored = await restoreCdpWindowBounds(wsUrl, { left: 15, top: 500, width: 900, height: 640, windowState: "normal" });
      expect(restored).toBe(true);
      expect(currentBounds).toMatchObject({ left: 15, top: 500, width: 900, height: 640 });

      const savedEvents: unknown[] = [];
      const watcher = watchBrowserWindowBounds(wsUrl, (b) => savedEvents.push(b), { intervalMs: 30 });
      await Bun.sleep(80);
      watcher.stop();
      expect(savedEvents.length).toBeGreaterThanOrEqual(1);
    } finally {
      server.stop(true);
    }
  });
});

describe("F2: Staggered Batch Launch Toolbar & Server-Side UI Preferences", () => {
  test("persists launchInterval and columnWidths via /ui/api/ui-preferences across desktop port restarts", async () => {
    const dir = mkdtempSync(join(tmpdir(), "alias-f2-"));
    const store = new ProfileStore(join(dir, "profiles.sqlite"));
    const launcher = new Launcher({ store, unsafeDisableIdentityGates: true });
    try {
      const saveRes = await handleUiRequest(
        new Request("http://127.0.0.1:43115/ui/api/ui-preferences", {
          method: "POST",
          headers: { "content-type": "application/json", origin: "http://127.0.0.1:43115" },
          body: JSON.stringify({ launchInterval: 1.5, columnWidths: { name: 280, proxy: 210 }, theme: "nord-night" }),
        }),
        launcher,
        store,
      );
      expect(await saveRes!.json()).toEqual({ ok: true });

      // Simulate restart on a brand-new loopback port (e.g., 58221)
      const loadRes = await handleUiRequest(
        new Request("http://127.0.0.1:58221/ui/api/ui-preferences"),
        launcher,
        store,
      );
      expect(await loadRes!.json()).toEqual({
        ok: true,
        launchInterval: 1.5,
        columnWidths: { name: 280, proxy: 210 },
        theme: "nord-night",
      });

      const appSrc = readFileSync(join(import.meta.dir, "web", "app.tsx"), "utf8");
      expect(appSrc).toContain('className="launch-interval-ctl"');
      expect(appSrc).toContain('t("Staggered open ({sec}s)"');
      expect(appSrc).toContain('t("Launching {current} / {total}…"');
      expect(appSrc).not.toContain('Opened {current} / {total} · Waiting {sec}s before next…');
    } finally {
      store.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("F8: Roster quick edit, Columns cleanup, Unified font, Clear Cache confirmation", () => {
  test("verifies 6-column hover pencils, removal of action from menus, Microsoft YaHei 13.5px fonts, eraser icon and delete confirm dialog", () => {
    const appSrc = readFileSync(join(import.meta.dir, "web", "app.tsx"), "utf8");
    const clearModalSrc = readFileSync(join(import.meta.dir, "web", "clear-cache-modal.tsx"), "utf8");
    const cssSrc = readFileSync(join(import.meta.dir, "web", "styles.css"), "utf8");
    const zhSrc = readFileSync(join(import.meta.dir, "web", "locales", "zh-CN.json"), "utf8");

    // 1. 6 columns have hover edit pencil & specialized editors
    for (const label of ["Edit name", "Edit platform", "Edit tags", "Edit proxy", "Edit notes", "Edit group"]) {
      expect(appSrc).toContain(`t("${label}")`);
    }
    expect(appSrc).toContain("RosterComboEditor");
    expect(appSrc).toContain("PlatformQuickPopover");
    expect(appSrc).toContain("single-proxy-modal");
    expect(zhSrc).toContain('"Enter or select tag": "输入或选择标签"');
    expect(zhSrc).toContain('"Enter or select group": "输入或选择分组"');

    // 2. Action removed from Visible columns & Search filter options, and cannot be hidden
    expect(appSrc).toContain('COLUMNS.filter((column) => column.key !== "action")');
    expect(appSrc).toContain('key !== "action"');
    expect(appSrc).toContain('key === "action" || !hiddenCols.has(key)');
    const searchOptsBlock = appSrc.slice(appSrc.indexOf("SEARCH_FILTER_OPTIONS"), appSrc.indexOf("ALL_SEARCH_FIELDS"));
    expect(searchOptsBlock).not.toContain('"action"');
    expect(searchOptsBlock).not.toContain('"操作"');

    // 3. Roster fonts unified against 编号 column
    expect(cssSrc).toContain("td.col-no, td.col-name, td.col-platform, td.col-tags, td.col-proxy, td.col-notes, td.col-group");
    expect(cssSrc).not.toContain("font-family: var(--mono); font-size: 13px;");

    // 4. Clear cache eraser icon & secondary confirm prompt
    expect(appSrc).toContain('clearCache: <><path d="m7 21-4.3-4.3');
    expect(clearModalSrc).toContain("confirmOpen");
    expect(clearModalSrc).toContain('btn solid-danger');
    expect(zhSrc).toContain("删除后历史数据将无法找回，是否确定删除？");

    // 5. Row height +10% (54px -> 60px), per-column minWidth, and overflow protection
    expect(cssSrc).toContain("height: 60px;");
    expect(cssSrc).toContain("contain-intrinsic-size: auto 60px;");
    expect(cssSrc).toContain("td.col-action { overflow: hidden; }");
    expect(appSrc).toContain("clampColumnWidth");
    expect(appSrc).not.toContain("Math.max(60, Math.round(");
    const colsBlock = appSrc.slice(appSrc.indexOf("const COLUMNS = ["), appSrc.indexOf("const COLUMN_MIN_WIDTHS"));
    expect(colsBlock.match(/minWidth:/g)?.length).toBe(8);
    expect(colsBlock).toContain('key: "no", label: "No.", sort: true, width: 76, minWidth: 40');
    expect(colsBlock).toContain('key: "name", label: "Name", sort: true, width: 220, minWidth: 63');
    expect(colsBlock).toContain('key: "platform", label: "Platform", sort: true, width: 128, minWidth: 58');
    expect(colsBlock).toContain('key: "tags", label: "Tags", sort: false, width: 140, minWidth: 58');
    expect(colsBlock).toContain('key: "notes", label: "Notes", sort: true, width: 150, minWidth: 55');
    expect(colsBlock).toContain('key: "action", label: "Action", sort: false, width: 276, minWidth: 176');
    expect(appSrc).toContain("row-action-float-tip");
    expect(appSrc).toContain("showOffer={false}");
    expect(cssSrc).toContain(".row-action-float-tip {");

    // 6. Polish: launch/close have no hover tooltip, running checkFingerprint button removed,
    // CustomLayoutDialog +10% height (616) & no switch focus ring & translucent 2-line popup,
    // and modern standalone quit-confirm window.
    expect(appSrc).not.toContain('showRowActionTip(e.currentTarget, t("Close"))');
    expect(appSrc).not.toContain('showRowActionTip(e.currentTarget, openLabel(p))');
    expect(appSrc).not.toContain('t("Check fingerprint")');

    const customXamlSrc = readFileSync(join(import.meta.dir, "sync-engine", "CustomLayoutDialog.xaml"), "utf8");
    const syncAppXamlSrc = readFileSync(join(import.meta.dir, "sync-engine", "App.xaml"), "utf8");
    const profileItemSrc = readFileSync(join(import.meta.dir, "sync-engine", "Models", "ProfileItem.cs"), "utf8");
    const watcherSrc = readFileSync(join(import.meta.dir, "sync-engine", "Services", "MasterResizeFollowWatcher.cs"), "utf8");
    const quitHtmlSrc = readFileSync(join(import.meta.dir, "src-tauri", "bootstrap", "quit-confirm.html"), "utf8");
    const shutdownRsSrc = readFileSync(join(import.meta.dir, "src-tauri", "src", "shutdown.rs"), "utf8");

    expect(customXamlSrc).toContain('Height="616"');
    expect(customXamlSrc).toContain("WindowSizeInfoPopup");
    expect(customXamlSrc).toContain("GuidePreviewThumb_MouseLeftButtonUp");
    expect(customXamlSrc).toContain("跟随主控移动");
    expect(customXamlSrc).toContain("ChkFollowMasterMove");
    expect(profileItemSrc).toContain("CustomLayoutFollowMasterMove");
    expect(watcherSrc).toContain("_onMasterMoved");
    expect(syncAppXamlSrc).toContain('<Setter Property="FocusVisualStyle" Value="{x:Null}"/>');
    expect(quitHtmlSrc).toContain("mlionix-quit://confirm");
    expect(quitHtmlSrc).not.toContain("top-accent");
    expect(quitHtmlSrc).not.toContain('id="btn-close"');
    expect(shutdownRsSrc).toContain('"quit-confirm"');
    expect(shutdownRsSrc).toContain("MessageBeep");
    expect(shutdownRsSrc).toContain(".decorations(true)");
    expect(shutdownRsSrc).toContain(".minimizable(false)");
    expect(shutdownRsSrc).not.toContain(".transparent(true)");

    // 7. No redundant native title tooltips on table cells or 6 edit pencil buttons
    expect(appSrc).not.toContain('<td className="col-name" title=');
    expect(appSrc).not.toContain('<td className="col-tags" title=');
    expect(appSrc).not.toContain('<td className="col-proxy" title=');
    expect(appSrc).not.toContain('<td className="col-notes" title=');
    expect(appSrc).not.toContain('<td className="col-group" title=');
    expect(appSrc).not.toContain('<span className="platform-pill" title=');
    expect(appSrc).not.toContain('<span className="morelogin-flag" title=');
    expect(appSrc).not.toContain('title={t("Edit name")}');
  });
});

describe("UI Polish: Bulk Toolbar, Move-Group Inline Create/Rename, Sidebar Order & Custom Checkboxes", () => {
  test("verifies bulk button removal, split launch button, inline move-group create/edit/reset, sidebar [count][...], and unified checkboxes", () => {
    const appSrc = readFileSync(join(import.meta.dir, "web", "app.tsx"), "utf8");
    const cssSrc = readFileSync(join(import.meta.dir, "web", "styles.css"), "utf8");
    const zhSrc = readFileSync(join(import.meta.dir, "web", "locales", "zh-CN.json"), "utf8");

    // 1. Bulk toolbar cleanup + Split launch interval
    const bulkToolbarSlice = appSrc.slice(
      appSrc.indexOf("{toolbarExit.shouldRender && ("),
      appSrc.indexOf('<table className="profile-table"'),
    );
    expect(bulkToolbarSlice.length).toBeGreaterThan(200);
    expect(bulkToolbarSlice).not.toContain("openWindowSync");
    expect(bulkToolbarSlice).not.toContain("askAgent(");
    expect(bulkToolbarSlice).not.toContain('t("Add cookies")');
    expect(bulkToolbarSlice).toContain('className="split-btn-wrap menuwrap"');
    expect(bulkToolbarSlice).toContain("popover below-left launch-interval-pop");
    expect(bulkToolbarSlice).toContain("launch-interval-presets");
    expect(bulkToolbarSlice).toContain("split-caret-tag");
    expect(bulkToolbarSlice).toContain("toolbar-trash-btn");
    expect(bulkToolbarSlice).toContain("toolbar-trash-svg");
    expect(bulkToolbarSlice).toContain('width="19" height="19"');
    expect(bulkToolbarSlice).toContain("trash-lid");
    expect(bulkToolbarSlice).toContain("toolbar-trash-tip");
    expect(zhSrc).toContain('"Move to Trash ({count})": "移至回收站 · {count} 个"');
    expect(cssSrc).toContain(".toolbar .iconbtn.toolbar-trash-btn");
    expect(cssSrc).toContain(".iconbtn.danger");
    expect(cssSrc).toContain('--mono: ui-monospace, "SF Mono", SFMono-Regular, "Cascadia Mono", Consolas');
    expect(cssSrc).not.toContain("-webkit-font-smoothing: auto;");
    expect(cssSrc).not.toContain('font-family: "Microsoft YaHei UI"');
    expect(cssSrc).toContain("flex-wrap: nowrap;");
    expect(appSrc).toContain("toolbar-more-btn");
    expect(appSrc).toContain("toolbar-more-menu");
    expect(appSrc).toContain("toolbarVisibleCount");
    expect(appSrc).toContain("ResizeObserver");
    expect(zhSrc).toContain('"More actions": "更多操作"');
    expect(cssSrc).toContain("--bg: #eaf1fb;");
    expect(cssSrc).toContain("--surface-sunken: #f4f8ff;");
    expect(cssSrc).toContain("--surface-hover: #edf4ff;");
    expect(cssSrc).toContain("--accent-soft: #e2ecff;");
    expect(cssSrc).toContain(".navitem:hover:not(:disabled) { background: var(--surface-hover); color: var(--accent-ink); }");
    expect(zhSrc).toContain('"Staggered open ({sec}s)": "启动 · {sec}s"');
    expect(zhSrc).toContain('"Move {folder}": "移动「{folder}」"');
    expect(zhSrc).toContain('"Parent folder": "上级分组"');
    expect(zhSrc).toContain('"Top level": "顶级（无上级）"');
    expect(zhSrc).toContain('"Move failed": "移动失败"');
    expect(cssSrc).toContain("min-width: 82px;");
    expect(cssSrc).toContain("max-width: 124px;");

    // 2. Move-to dropdown inline create/rename & reset on empty selection
    expect(appSrc).toContain("setMoveCreateOpen(false)");
    expect(appSrc).toContain("commitMoveMenuCreate");
    expect(appSrc).toContain("commitMoveMenuRename");
    expect(appSrc).toContain("move-group-inline-row");
    expect(appSrc).toContain("move-group-edit-btn");

    // 3. Sidebar group order: count badge precedes folder actions & compact menu CSS
    const folderBtnIdx = appSrc.indexOf('<button className="fname folder-select"');
    const folderCntIdx = appSrc.indexOf('<span className="cnt">{countFor(g)}</span>', folderBtnIdx);
    const folderActionsIdx = appSrc.indexOf('<span className="gactions menuwrap"', folderBtnIdx);
    expect(folderCntIdx).toBeGreaterThan(folderBtnIdx);
    expect(folderActionsIdx).toBeGreaterThan(folderCntIdx);
    expect(cssSrc).not.toContain(".folder:hover .cnt { display: none; }");
    expect(cssSrc).toContain("min-width: 132px;");

    // 4. Unified high-craft checkboxes + :indeterminate + full cell click hit area
    expect(appSrc).toContain("el.indeterminate = someVisibleSelected");
    expect(cssSrc).toContain(':where(input[type="checkbox"]:not([role="switch"]):not(.be-switch-input))');
    expect(cssSrc).toContain(":indeterminate::after");

    // 5. Pure-white page unification (Proxy / Trash / Agent / Services) & MoreLogin-style Extensions page
    const proxiesCss = readFileSync(join(__dirname, "web", "proxies.css"), "utf8");
    const agentCss = readFileSync(join(__dirname, "web", "agent.css"), "utf8");
    const devHubCss = readFileSync(join(__dirname, "web", "dev-hub.css"), "utf8");
    const servicesCss = readFileSync(join(__dirname, "web", "services.css"), "utf8");
    const extTsx = readFileSync(join(__dirname, "web", "extensions.tsx"), "utf8");

    expect(proxiesCss).toMatch(/\.workspace\.proxy-page\s*\{[^}]*background:\s*var\(--surface\);/);
    expect(agentCss).toContain("background: var(--surface);");
    expect(devHubCss).not.toContain("var(--surface-sunken)");
    expect(servicesCss).toContain("background: var(--surface);");
    expect(appSrc).toContain("<ExtensionsPage");
    expect(appSrc).toContain('import "./extensions.css"');
    expect(extTsx).toContain("Browser extensions");
    expect(extTsx).toContain("Batch enable");
    expect(extTsx).toContain("Batch disable");
    expect(extTsx).toContain("Batch update");
    expect(extTsx).toContain("Batch modify");
    expect(extTsx).toContain("Batch remove");
    expect(extTsx).toContain("Configure scope");
    expect(extTsx).toContain("Extension settings");
    expect(extTsx).toContain("Pin to toolbar");
    expect(extTsx).toContain("Auto-enable");

    // 6. Sticky profile table header stays pinned & clickable during vertical/horizontal scroll
    expect(cssSrc).toContain("position: sticky; top: 0; z-index: 12;");
    expect(cssSrc).toContain(".profile-table thead th.chk { left: 0; z-index: 14; }");
    expect(cssSrc).not.toContain(".profile-table thead th { position: relative; }");
  });

  test("Batch Launch & Synchronizer Foreground UX: launching-only progress bar & forceful Z-order wake", () => {
    const appSrc = ["app.tsx", "components/app-icons.tsx", "components/roster-editors.tsx"].map((f) => readFileSync(join(__dirname, "web", f), "utf8")).join("\n");
    const rustSrc = readFileSync(join(__dirname, "src-tauri", "src", "lib.rs"), "utf8");
    const syncCs = readFileSync(join(__dirname, "sync-engine", "MainWindow.xaml.cs"), "utf8");

    // 1. Batch launch bar always stays in Launching state without waiting-phase text, while preserving interval timer
    expect(appSrc).toContain('t("Launching {current} / {total}…"');
    expect(appSrc).not.toContain('phase: "waiting"');
    expect(appSrc).not.toContain("Opened {current} / {total} · Waiting {sec}s before next…");
    expect(appSrc).toContain("intervalSec * 1000");

    // 2. Sidebar synchronizer button grants foreground handoff + raises sync window, permitted by Tauri ACL
    const windowToml = readFileSync(join(__dirname, "src-tauri", "permissions", "window.toml"), "utf8");
    const syncTs = readFileSync(join(__dirname, "window-sync.ts"), "utf8");
    expect(windowToml).toContain('"allow_foreground_handoff"');
    expect(windowToml).toContain('"raise_sync_window"');
    expect(appSrc).toContain('"allow_foreground_handoff"');
    expect(appSrc).toContain('"raise_sync_window"');
    expect(rustSrc).toContain("fn allow_foreground_handoff()");
    expect(rustSrc).toContain("fn raise_sync_window()");
    expect(rustSrc).toContain("AllowSetForegroundWindow(ASFW_ANY)");
    expect(syncTs).toContain("socket.end(");

    // 3. WPF synchronizer forcefully moves to front with settle delay while preserving _isPinnedTop state
    expect(syncCs).toContain("BringToFrontForcefully()");
    expect(syncCs).toContain("MainWindow_ContentRendered");
    expect(syncCs).toContain("_bringToFrontSeq");
    expect(syncCs).toContain("Task.Delay(120)");
    expect(syncCs).toContain("if (!_isPinnedTop)");
    expect(syncCs).toContain("Win32.HWND_NOTOPMOST");

    // 4. Closing environments clears stale IsSelected/IsSynced & UpdateCountsAndEmptyState tracks visible selection
    expect(syncCs).toContain("p.IsSelected = false;");
    expect(syncCs).toContain("p.IsSynced = false;");
    expect(syncCs).toContain("_lockedSyncProfileIds?.Remove(p.ProfileId);");
    expect(syncCs).toContain("_shiftBaseSelected?.Remove(p.ProfileId);");
    expect(syncCs).toContain("var visibleItems = _profilesView.Cast<ProfileItem>().ToList();");
    expect(syncCs).toContain("int selectedCount = visibleItems.Count(p => p.IsSelected);");
    expect(syncCs).toContain("ChkSelectAllVisible.IsChecked = visibleItems.Count > 0 && selectedCount == visibleItems.Count;");
    expect(syncCs).toContain("p.IsRunning && (p.IsMaster || p.IsSelected)");

    // 5. Synchronizer Batch Input disk persistence, auto-stop on master/synced close, and per-row clickable proxy inputs
    const modelsCs = readFileSync(join(__dirname, "sync-engine", "Models", "ProfileItem.cs"), "utf8");
    const batchCs = readFileSync(join(__dirname, "sync-engine", "BatchInputDialog.xaml.cs"), "utf8");
    expect(modelsCs).toContain("BatchDistinctTexts");
    expect(modelsCs).toContain("BatchDistinctTexts2");
    expect(modelsCs).toContain("BatchSameText");
    expect(modelsCs).toContain("BatchRandomMin");
    expect(modelsCs).toContain("BatchRandomMax");
    expect(batchCs).toContain("SyncConfig");
    expect(batchCs).toContain("SaveToDisk()");
    expect(batchCs).toContain("LoadPersistedBatchState()");
    expect(syncCs).toContain("masterClosedDuringSync || remainingLockedRunning < 2");
    expect(syncCs).toContain("_profiles.Where(p => p.IsRunning && p.IsSelected).ToList()");
    expect(appSrc).toContain("morelogin-lines");
    expect(appSrc).toContain("morelogin-line-input");
    expect(appSrc).toContain("handleBatchDiffPaste");
    expect(appSrc).toContain('e.key === "ArrowDown"');
    expect(appSrc).toContain('e.key === "ArrowUp"');

    // 6. Web page IME double-char deduplication (am_ime_world + WH_KEYBOARD_LL vs compositionend)
    const cdpCs = readFileSync(join(__dirname, "sync-engine", "Services", "CdpController.cs"), "utf8");
    const syncSvcCs = readFileSync(join(__dirname, "sync-engine", "Services", "GlobalInputSyncService.cs"), "utf8");
    expect(cdpCs).toContain("Runtime.executionContextCreated");
    expect(cdpCs).toContain("NormalizeAndDedupeMasterImePayload");
    expect(cdpCs).toContain("window.__amSyncMasterIme('C' + tsTag(e) + ':' + String(e.data))");
    const frameNavSlice = cdpCs.slice(cdpCs.indexOf('if (method == "Page.frameNavigated"'), cdpCs.indexOf('if ((conn.IsMasterConnection || conn.DebugPort == _watchedMasterPort) &&'));
    expect(frameNavSlice).not.toContain("AttachIsolatedWorldSingleFrameAsync");
    expect(syncSvcCs).toContain("RecordDirectTypedChar");
    expect(syncSvcCs).toContain("TryConsumeRecentDirectTypedText");
    expect(syncSvcCs).toContain("TryConsumeRecentDirectTypedText(DirectKeySurface.MainWeb, committedText)");
    expect(syncSvcCs).toContain("TryConsumeRecentDirectTypedText(DirectKeySurface.ExtensionPopup, committedText)");
    expect(syncSvcCs).toContain("TryConsumeRecentDirectTypedText(DirectKeySurface.SidePanel, committedText)");

    // 7. BatchInputDialog input delay vector help badge + hover preview card & reliable overwrite clearing
    const batchXaml = readFileSync(join(__dirname, "sync-engine", "BatchInputDialog.xaml"), "utf8");
    expect(batchXaml).not.toContain("输入延迟  ⓘ");
    expect(batchXaml).toContain("BtnInputDelayHelp");
    expect(batchXaml).toContain("PopupInputDelayPreview");
    expect(batchXaml).toContain("TxtInputDelayPreviewRange");
    expect(batchCs).toContain("TxtInputDelayPreviewRange.Text");
    expect(batchCs).toContain("InputDelayMinSec");
    expect(cdpCs).toContain("userGesture");
    expect(cdpCs).toContain("getBoundingClientRect");
    expect(cdpCs).toContain("a._valueTracker.setValue");
    expect(cdpCs).toContain('await SendCommandAsync(conn, "Input.insertText"');
    expect(syncSvcCs).toContain("OmniboxAutomationHelper.TrySetOmniboxText(target.Hwnd, sanitized)");
  });
});


