import { test, expect } from "bun:test";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProfileStore } from "./store.ts";
import {
  DEFAULT_ACCESS_CONTROL_PRESET,
  DEFAULT_BROWSER_UI_LOCALE_SETTINGS,
  DEFAULT_CACHE_MANAGEMENT_SETTINGS,
  DEFAULT_DOWNLOAD_SETTINGS,
  DEFAULT_IP_CHANNEL_SETTINGS,
  DEFAULT_SIMULATED_PASTE_SETTINGS,
  DEFAULT_STARTUP_PRESET,
  DEFAULT_TRANSLATE_SETTINGS,
  DEFAULT_WEBRTC_SETTINGS,
  acceptLanguagesForLocale,
  accessControlFromPreset,
  matchesLocalAccessRule,
  normalizeBrowserUiLocale,
  normalizeLocalAccessEntries,
  normalizeStartupUrl,
  normalizeWebRtcProxyMode,
  parseAccessControlPreset,
  parseBrowserUiLocaleSettings,
  parseCacheManagementSettings,
  parseDownloadSettings,
  parseIpChannelSettings,
  parseSimulatedPasteSettings,
  parseStartupPreset,
  parseTranslateSettings,
  parseWebRtcSettings,
} from "./settings-presets.ts";
import { handleUiRequest } from "./ui.ts";
import { Launcher } from "./launcher.ts";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { syncAccessControlExtension } from "./access-control-extension.ts";
import {
  connectImageFetchMonitor,
  measureResponseBodyBytes,
  parseContentLengthHeader,
  shouldBlockImageResponse,
} from "./media-fetch-guard.ts";

test("settings-presets parses startup, translate, and access control safely", () => {
  expect(normalizeStartupUrl("google.com")).toBe("https://google.com/");
  expect(normalizeStartupUrl("javascript:alert(1)")).toBeNull();
  expect(parseStartupPreset(null)).toEqual(DEFAULT_STARTUP_PRESET);
  expect(parseStartupPreset(JSON.stringify({
    startupMode: "urls",
    startupUrls: ["example.com", "https://foo.test/a"],
    openAccountPlatformPage: true,
    stayOnDetectionPage: false,
    skipDetectionPage: true,
  }))).toEqual({
    startupMode: "urls",
    startupUrls: ["https://example.com/", "https://foo.test/a"],
    openAccountPlatformPage: true,
    stayOnDetectionPage: false,
    skipDetectionPage: true,
  });

  expect(parseTranslateSettings(null)).toEqual(DEFAULT_TRANSLATE_SETTINGS);
  expect(parseTranslateSettings({ googleTranslatePrompt: false })).toEqual({ googleTranslatePrompt: false });

  expect(parseAccessControlPreset(null)).toEqual(DEFAULT_ACCESS_CONTROL_PRESET);
  expect(normalizeLocalAccessEntries(["https://intranet.local:8443/app", " *.corp.local ", "192.168.1.0/24"])).toEqual([
    "intranet.local",
    "*.corp.local",
    "192.168.1.0/24",
  ]);

  const acPreset = parseAccessControlPreset({
    localAccessEnabled: true,
    localAccessUrls: ["localhost", "*.internal.net", "192.168.10.0/24"],
    muteAudio: true,
    blockVideo: true,
    blockImagesOverKbEnabled: true,
    blockImagesOverKb: 25,
  });
  expect(accessControlFromPreset(acPreset)).toEqual({
    muteAudio: true,
    blockVideo: true,
    blockImagesOverKb: 25,
  });
  expect(matchesLocalAccessRule("localhost", acPreset.localAccessUrls)).toBe(true);
  expect(matchesLocalAccessRule("app.internal.net", acPreset.localAccessUrls)).toBe(true);
  expect(matchesLocalAccessRule("192.168.10.55", acPreset.localAccessUrls)).toBe(true);
  expect(matchesLocalAccessRule("google.com", acPreset.localAccessUrls)).toBe(false);
});

test("UI preferences API persists presets, syncs existing profiles immediately, and applies to new profiles", async () => {
  const store = new ProfileStore(":memory:");
  const dataRoot = join(tmpdir(), `mlionix-ui-presets-${crypto.randomUUID()}`);
  const launcher = new Launcher({ store, dataRoot, binaryPath: "/fake/cloak", unsafeDisableIdentityGates: true });
  const call = (path: string, method = "GET", body?: unknown) =>
    handleUiRequest(
      new Request(`http://127.0.0.1:50400${path}`, {
        method,
        headers: {
          Host: "127.0.0.1:50400",
          ...(body !== undefined ? { "Content-Type": "application/json", Origin: "http://127.0.0.1:50400" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      launcher,
      store,
    );

  // Create an existing profile before updating global media resource control
  const preRes = await call("/ui/api/profiles", "POST", { name: "existing-profile" });
  const preJson = await preRes?.json() as any;
  expect(preJson.ok).toBe(true);
  expect(store.getProfile(preJson.id)?.accessControl).toBeUndefined();

  const saveRes = await call("/ui/api/ui-preferences", "POST", {
    startupPreset: {
      startupMode: "urls",
      startupUrls: ["https://news.ycombinator.com"],
      openAccountPlatformPage: true,
      stayOnDetectionPage: false,
      skipDetectionPage: false,
    },
    translateSettings: { googleTranslatePrompt: false },
    browserUiLocaleSettings: { mode: "fixed", locale: "zh-TW" },
    accessControlPreset: {
      localAccessEnabled: true,
      localAccessUrls: ["10.0.0.0/8", "*.lan"],
      muteAudio: true,
      blockVideo: false,
      blockImagesOverKbEnabled: true,
      blockImagesOverKb: 16,
    },
  });
  expect(saveRes?.status).toBe(200);

  // Existing profile updated immediately + localAccess forced disabled
  expect(store.getProfile(preJson.id)?.accessControl).toEqual({ muteAudio: true, blockImagesOverKb: 16 });

  const getRes = await call("/ui/api/ui-preferences", "GET");
  const getJson = await getRes?.json() as any;
  expect(getJson.ok).toBe(true);
  expect(getJson.startupPreset.startupMode).toBe("urls");
  expect(getJson.startupPreset.startupUrls).toEqual(["https://news.ycombinator.com/"]);
  expect(getJson.translateSettings).toEqual({ googleTranslatePrompt: false });
  expect(getJson.browserUiLocaleSettings).toEqual({ mode: "fixed", locale: "zh-TW" });
  expect(getJson.accessControlPreset.localAccessEnabled).toBe(false);
  expect(getJson.accessControlPreset.muteAudio).toBe(true);
  expect(getJson.accessControlPreset.blockImagesOverKb).toBe(16);

  const createRes = await call("/ui/api/profiles", "POST", { name: "preset-profile" });
  const createJson = await createRes?.json() as any;
  expect(createJson.ok).toBe(true);
  const created = store.getProfile(createJson.id);
  expect(created?.accessControl).toEqual({ muteAudio: true, blockImagesOverKb: 16 });

  // Disabling all media resource rules clears accessControl across all existing profiles immediately
  await call("/ui/api/ui-preferences", "POST", {
    accessControlPreset: {
      muteAudio: false,
      blockVideo: false,
      blockImagesOverKbEnabled: false,
      blockImagesOverKb: 10,
    },
  });
  expect(store.getProfile(preJson.id)?.accessControl).toBeUndefined();
  expect(store.getProfile(createJson.id)?.accessControl).toBeUndefined();
  store.close();
});

test("simulatedPasteSettings parses ranges, persists via /ui/api/ui-preferences, and builds extension assets", async () => {
  expect(parseSimulatedPasteSettings(null)).toEqual(DEFAULT_SIMULATED_PASTE_SETTINGS);
  expect(parseSimulatedPasteSettings({ enabled: true, minDelayMs: 180, maxDelayMs: 90 })).toEqual({
    enabled: true,
    minDelayMs: 180,
    maxDelayMs: 180,
  });

  const store = new ProfileStore(":memory:");
  const dataRoot = join(tmpdir(), `mlionix-sim-paste-${crypto.randomUUID()}`);
  const launcher = new Launcher({ store, dataRoot, binaryPath: "/fake/cloak", unsafeDisableIdentityGates: true });
  const call = (path: string, method = "GET", body?: unknown) =>
    handleUiRequest(
      new Request(`http://127.0.0.1:50400${path}`, {
        method,
        headers: {
          Host: "127.0.0.1:50400",
          ...(body !== undefined ? { "Content-Type": "application/json", Origin: "http://127.0.0.1:50400" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      launcher,
      store,
    );

  const postRes = await call("/ui/api/ui-preferences", "POST", {
    simulatedPasteSettings: { enabled: true, minDelayMs: 60, maxDelayMs: 240 },
  });
  expect(postRes?.status).toBe(200);

  const getRes = await call("/ui/api/ui-preferences", "GET");
  const getJson = await getRes?.json() as any;
  expect(getJson.simulatedPasteSettings).toEqual({ enabled: true, minDelayMs: 60, maxDelayMs: 240 });

  const extRoot = mkdtempSync(join(tmpdir(), "sim-paste-ext-"));
  try {
    const dir = syncAccessControlExtension(extRoot, undefined, {
      simulatedPaste: getJson.simulatedPasteSettings,
    });
    expect(dir).toBeTruthy();
    const manifest = JSON.parse(readFileSync(join(dir!, "manifest.json"), "utf8"));
    expect(manifest.permissions).toContain("contextMenus");
    expect(manifest.permissions).toContain("offscreen");
    expect(manifest.permissions).toContain("clipboardRead");
    expect(existsSync(join(dir!, "offscreen.html"))).toBe(true);
    expect(existsSync(join(dir!, "offscreen.js"))).toBe(true);
    const guardJs = readFileSync(join(dir!, "guard.js"), "utf8");
    expect(guardJs).toContain("execCommand");
    expect(guardJs).toContain("setNativeInputValue");
    expect(guardJs).toContain("isContentEditable");
  } finally {
    rmSync(extRoot, { recursive: true, force: true });
  }
  store.close();
});

test("media-fetch-guard intercepts oversized images over CDP Fetch including chunked bodies", async () => {
  expect(parseContentLengthHeader([{ name: "Content-Length", value: "20480" }])).toBe(20480);
  expect(shouldBlockImageResponse(15 * 1024, 200, [{ name: "content-length", value: "20480" }], "Image")).toBe("block");
  expect(shouldBlockImageResponse(15 * 1024, 200, [{ name: "content-length", value: "8192" }], "Image")).toBe("allow");
  expect(shouldBlockImageResponse(15 * 1024, 304, [], "Image")).toBe("allow");
  expect(shouldBlockImageResponse(15 * 1024, 200, [], "Image")).toBe("inspect_body");

  const smallB64 = Buffer.alloc(1024, 1).toString("base64");
  const bigB64 = Buffer.alloc(20 * 1024, 2).toString("base64");
  expect(measureResponseBodyBytes(bigB64, true)).toBe(20 * 1024);

  const actions: Array<{ id: number; method: string; params?: any; sessionId?: string }> = [];
  const server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      if (srv.upgrade(req)) return;
      return new Response("ok");
    },
    websocket: {
      message(ws, raw) {
        const msg = JSON.parse(String(raw));
        actions.push(msg);
        if (msg.method === "Target.setAutoAttach") {
          ws.send(JSON.stringify({ id: msg.id, result: {} }));
        } else if (msg.method === "Target.getTargets") {
          ws.send(JSON.stringify({
            id: msg.id,
            result: { targetInfos: [{ targetId: "page-1", type: "page", url: "https://bizhi99.com/" }] },
          }));
        } else if (msg.method === "Target.attachToTarget") {
          ws.send(JSON.stringify({ id: msg.id, result: { sessionId: "sess-1" } }));
        } else if (msg.method === "Fetch.enable") {
          ws.send(JSON.stringify({ id: msg.id, result: {} }));
          // Simulate: 1) CDN image with Content-Length > 15KB, 2) small icon <= 15KB, 3) chunked image > 15KB
          ws.send(JSON.stringify({
            method: "Fetch.requestPaused",
            sessionId: "sess-1",
            params: {
              requestId: "req-big-cl",
              resourceType: "Image",
              responseStatusCode: 200,
              responseHeaders: [{ name: "Content-Length", value: String(150 * 1024) }],
            },
          }));
          ws.send(JSON.stringify({
            method: "Fetch.requestPaused",
            sessionId: "sess-1",
            params: {
              requestId: "req-small-cl",
              resourceType: "Image",
              responseStatusCode: 200,
              responseHeaders: [{ name: "Content-Length", value: String(4 * 1024) }],
            },
          }));
          ws.send(JSON.stringify({
            method: "Fetch.requestPaused",
            sessionId: "sess-1",
            params: {
              requestId: "req-chunked-big",
              resourceType: "Image",
              responseStatusCode: 200,
              responseHeaders: [],
            },
          }));
        } else if (msg.method === "Fetch.getResponseBody") {
          ws.send(JSON.stringify({
            id: msg.id,
            result: { body: msg.params.requestId === "req-chunked-big" ? bigB64 : smallB64, base64Encoded: true },
          }));
        } else {
          ws.send(JSON.stringify({ id: msg.id, result: {} }));
        }
      },
    },
  });

  try {
    const monitor = await connectImageFetchMonitor(`ws://127.0.0.1:${server.port}`, 15 * 1024);
    await Bun.sleep(60);
    const failIds = actions.filter((a) => a.method === "Fetch.failRequest").map((a) => a.params?.requestId);
    const allowIds = actions.filter((a) => a.method === "Fetch.continueResponse").map((a) => a.params?.requestId);
    expect(failIds).toContain("req-big-cl");
    expect(failIds).toContain("req-chunked-big");
    expect(allowIds).toContain("req-small-cl");
    await monitor.setMaxBytes(0);
    expect(actions.some((a) => a.method === "Fetch.disable")).toBe(true);
    monitor.stop();
  } finally {
    server.stop(true);
  }
});

test("IP channel, download prompt, and cache management presets & APIs persist and execute cleanly", async () => {
  expect(parseIpChannelSettings(null)).toEqual(DEFAULT_IP_CHANNEL_SETTINGS);
  expect(parseIpChannelSettings({ channel: "maxmind" })).toEqual({ channel: "maxmind" });
  expect(parseIpChannelSettings({ channel: "invalid" })).toEqual({ channel: "ip2location" });

  expect(parseDownloadSettings(null)).toEqual(DEFAULT_DOWNLOAD_SETTINGS);
  expect(parseDownloadSettings({ askBeforeDownload: true })).toEqual({ askBeforeDownload: true });

  expect(parseCacheManagementSettings(null, "D:\\MlioNix\\profiles")).toEqual({
    ...DEFAULT_CACHE_MANAGEMENT_SETTINGS,
    cacheDir: "D:\\MlioNix\\profiles",
  });
  expect(parseCacheManagementSettings({ cacheDir: "", autoCleanEnabled: true, autoCleanDays: 99999 }, "D:\\Default")).toEqual({
    cacheDir: "D:\\Default",
    autoCleanEnabled: true,
    autoCleanDays: 30,
  });

  const store = new ProfileStore(":memory:");
  const dataRoot = mkdtempSync(join(tmpdir(), "mlionix-cache-api-"));
  const launcher = new Launcher({ store, dataRoot, binaryPath: "/fake/cloak", unsafeDisableIdentityGates: true });
  const call = (path: string, method = "GET", body?: unknown) =>
    handleUiRequest(
      new Request(`http://127.0.0.1:50400${path}`, {
        method,
        headers: {
          Host: "127.0.0.1:50400",
          ...(body !== undefined ? { "Content-Type": "application/json", Origin: "http://127.0.0.1:50400" } : {}),
        },
        ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      }),
      launcher,
      store,
    );

  try {
    const initialPrefsRes = await call("/ui/api/ui-preferences", "GET");
    const initialPrefs = await initialPrefsRes?.json() as any;
    expect(initialPrefs.ipChannelSettings).toEqual({ channel: "ip2location" });
    expect(initialPrefs.downloadSettings).toEqual({ askBeforeDownload: false });
    expect(initialPrefs.cacheSettings.cacheDir).toBe(dataRoot);

    const nextCacheDir = `${dataRoot}-custom-cache`;
    const saveRes = await call("/ui/api/ui-preferences", "POST", {
      pageSize: 200,
      ipChannelSettings: { channel: "db-ip" },
      webRtcSettings: { mode: "disable_non_proxied_udp_only" },
      downloadSettings: { askBeforeDownload: true },
      cacheSettings: { cacheDir: nextCacheDir, autoCleanEnabled: true, autoCleanDays: 14 },
    });
    expect(saveRes?.status).toBe(200);
    expect(launcher.getDataRoot()).toBe(nextCacheDir);

    const savedPrefsRes = await call("/ui/api/ui-preferences", "GET");
    const savedPrefs = await savedPrefsRes?.json() as any;
    expect(savedPrefs.pageSize).toBe(200);
    expect(savedPrefs.ipChannelSettings).toEqual({ channel: "db-ip" });
    expect(savedPrefs.webRtcSettings).toEqual({ mode: "disable_non_proxied_udp_only" });
    expect(savedPrefs.downloadSettings).toEqual({ askBeforeDownload: true });
    expect(savedPrefs.cacheSettings).toEqual({
      cacheDir: nextCacheDir,
      autoCleanEnabled: true,
      autoCleanDays: 14,
    });

    const createdRes = await call("/ui/api/profiles", "POST", { name: "proxy-override-test" });
    const created = await createdRes?.json() as any;
    const updRes = await call(`/ui/api/profiles/${created.id}/update`, "POST", {
      set: { ipChannel: "ip-api", webRtcMode: "proxy_ip" },
    });
    expect(updRes?.status).toBe(200);
    const editRes = await call(`/ui/api/profiles/${created.id}`, "GET");
    const editJson = await editRes?.json() as any;
    expect(editJson.profile.ipChannel).toBe("ip-api");
    expect(editJson.profile.webRtcMode).toBe("proxy_ip");

    const clearRes = await call(`/ui/api/profiles/${created.id}/update`, "POST", {
      set: { webRtcMode: "" },
    });
    expect(clearRes?.status).toBe(200);
    const clearedEditRes = await call(`/ui/api/profiles/${created.id}`, "GET");
    expect(((await clearedEditRes?.json()) as any).profile.webRtcMode).toBe("");

    const legacyDir = join(nextCacheDir, created.id);
    mkdirSync(legacyDir, { recursive: true });

    const repairRes = await call("/ui/api/cache/repair-data", "POST", {});
    const repairJson = await repairRes?.json() as any;
    expect(repairJson.ok).toBe(true);
    expect(repairJson.repaired).toBeGreaterThanOrEqual(1);
    expect(existsSync(join(legacyDir, "Default", "Preferences"))).toBe(true);

    mkdirSync(join(legacyDir, "Default", "Cache"), { recursive: true });
    writeFileSync(join(legacyDir, "Default", "Cache", "data_0"), "x".repeat(2048));

    const cleanRes = await call("/ui/api/cache/clean-now", "POST", {});
    const cleanJson = await cleanRes?.json() as any;
    expect(cleanJson.ok).toBe(true);
    expect(cleanJson.cleanedProfiles).toBeGreaterThanOrEqual(1);
    expect(cleanJson.freedBytes).toBeGreaterThanOrEqual(2048);
  } finally {
    store.close();
    rmSync(dataRoot, { recursive: true, force: true });
    rmSync(`${dataRoot}-custom-cache`, { recursive: true, force: true });
  }
});

test("parseWebRtcSettings normalizes global default and per-profile overrides", () => {
  expect(DEFAULT_WEBRTC_SETTINGS).toEqual({ mode: "disable_non_proxied_udp_only" });
  expect(parseWebRtcSettings(null)).toEqual({ mode: "disable_non_proxied_udp_only" });
  expect(parseWebRtcSettings("{bad json")).toEqual({ mode: "disable_non_proxied_udp_only" });
  expect(parseWebRtcSettings({ mode: "unknown" })).toEqual({ mode: "disable_non_proxied_udp_only" });
  expect(parseWebRtcSettings(JSON.stringify({ mode: "proxy_ip" }))).toEqual({
    mode: "proxy_ip",
  });
  expect(parseWebRtcSettings(JSON.stringify({ mode: "real" }))).toEqual({
    mode: "real",
  });
  expect(normalizeWebRtcProxyMode("proxy_ip")).toBe("proxy_ip");
  expect(normalizeWebRtcProxyMode("disable_non_proxied_udp_only")).toBe("disable_non_proxied_udp_only");
  expect(normalizeWebRtcProxyMode("real")).toBe("real");
  expect(normalizeWebRtcProxyMode("")).toBeUndefined();
});

test("parseBrowserUiLocaleSettings defaults to fixed zh-CN and normalizes locales and Accept-Language", () => {
  expect(DEFAULT_BROWSER_UI_LOCALE_SETTINGS).toEqual({ mode: "fixed", locale: "zh-CN" });
  expect(parseBrowserUiLocaleSettings(null)).toEqual({ mode: "fixed", locale: "zh-CN" });
  expect(parseBrowserUiLocaleSettings("{bad json")).toEqual({ mode: "fixed", locale: "zh-CN" });
  expect(parseBrowserUiLocaleSettings({ mode: "fixed", locale: "zh_tw" })).toEqual({ mode: "fixed", locale: "zh-TW" });
  expect(parseBrowserUiLocaleSettings(JSON.stringify({ mode: "follow_fingerprint", locale: "ja-JP" }))).toEqual({
    mode: "follow_fingerprint",
    locale: "ja",
  });
  expect(normalizeBrowserUiLocale("bad!locale")).toBe("zh-CN");
  expect(normalizeBrowserUiLocale("fr-CH")).toBe("fr-CH");

  expect(acceptLanguagesForLocale("en-US")).toBe("en-US,en");
  expect(acceptLanguagesForLocale("zh-CN")).toBe("zh-CN,zh");
  expect(acceptLanguagesForLocale("en")).toBe("en");
  expect(acceptLanguagesForLocale("   ")).toBe("");
});
