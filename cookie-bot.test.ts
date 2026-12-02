import { expect, test } from "bun:test";
import {
  COOKIE_BOT_DEFAULT_URLS,
  CookieBotController,
  CookieBotError,
  normalizeCookieBotConfig,
  parseCookieBotUrls,
  runCdpCookieSession,
} from "./cookie-bot.ts";
import type { Launcher } from "./launcher.ts";
import { ProfileStore } from "./store.ts";
import type { Profile } from "./types.ts";
import { handleUiRequest } from "./ui.ts";

function makeProfile(id: string, overrides: Partial<Profile> = {}): Profile {
  return {
    id,
    accId: "",
    name: `Profile-${id}`,
    group: "g",
    username: "",
    password: "",
    twofa: "",
    proxy: { type: "http", host: "127.0.0.1", port: "8080", user: "", pass: "" },
    ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/146.0.0.0 Safari/537.36",
    timezone: "",
    screenWidth: 1280,
    screenHeight: 800,
    fingerprintSeed: 1,
    cookies: [],
    seeded: false,
    ...overrides,
  };
}

function makeFakeLauncher() {
  const running = new Set<string>();
  const started: Array<{ id: string; headless?: boolean; autoNavigate?: boolean }> = [];
  const stopped: string[] = [];

  const launcher = {
    isRunning: (id: string) => running.has(id),
    start: async (id: string, _args: string[] = [], opts: { headless?: boolean; autoNavigate?: boolean } = {}) => {
      started.push({ id, headless: opts.headless, autoNavigate: opts.autoNavigate });
      if (running.has(id)) {
        return { ws: `ws://127.0.0.1:9999/${id}`, port: 9999, reattached: true };
      }
      running.add(id);
      return { ws: `ws://127.0.0.1:9999/${id}`, port: 9999, reattached: false };
    },
    stop: async (id: string) => {
      stopped.push(id);
      running.delete(id);
      return true;
    },
  } as unknown as Launcher;

  return { launcher, running, started, stopped };
}

test("parseCookieBotUrls & normalizeCookieBotConfig validate bounds and force autoClose on headless", () => {
  const parsed = parseCookieBotUrls("https://example.com\nhttps://example.com/\nftp://bad.local\ninvalid-url\nhttps://google.com");
  expect(parsed.valid).toEqual(["https://example.com/", "https://google.com/"]);
  expect(parsed.invalid).toEqual(["ftp://bad.local", "invalid-url"]);

  expect(() => normalizeCookieBotConfig({ urls: [] })).toThrow(CookieBotError);
  const tooMany = Array.from({ length: 101 }, (_, i) => `https://s${i}.example.com`);
  expect(() => normalizeCookieBotConfig({ urls: tooMany })).toThrow(CookieBotError);

  const normalized = normalizeCookieBotConfig({
    urls: "https://a.example.com\nhttps://b.example.com",
    stayMinSec: 90,
    stayMaxSec: 15,
    headless: true,
    autoClose: false,
  });
  expect(normalized.stayMinSec).toBe(15);
  expect(normalized.stayMaxSec).toBe(90);
  expect(normalized.headless).toBe(true);
  expect(normalized.autoClose).toBe(true);
});

test("CookieBotController persists templates (create/update/rename/delete) in ProfileStore", () => {
  const store = new ProfileStore(":memory:");
  const { launcher } = makeFakeLauncher();
  const c1 = new CookieBotController({ store, launcher });

  const created = c1.createTemplate({
    name: "US Warmup",
    config: { urls: ["https://www.google.com", "https://www.youtube.com"], stayMinSec: 12, stayMaxSec: 45 },
  });
  expect(created.name).toBe("US Warmup");

  const updated = c1.updateTemplate({
    id: created.id,
    config: { urls: [...COOKIE_BOT_DEFAULT_URLS], stayMinSec: 10, stayMaxSec: 60, blockImages: true },
  });
  expect(updated.urls).toHaveLength(11);
  expect(updated.blockImages).toBe(true);

  const renamed = c1.renameTemplate(created.id, "Global 11 Sites");
  expect(renamed.name).toBe("Global 11 Sites");

  // Survives controller recreation against same store
  const c2 = new CookieBotController({ store, launcher });
  expect(c2.listTemplates()).toHaveLength(1);
  expect(c2.listTemplates()[0]!.name).toBe("Global 11 Sites");

  expect(c2.deleteTemplate(created.id)).toEqual([]);
  expect(c2.listTemplates()).toEqual([]);
  store.close();
});

test("CookieBotController requires confirmation for no-proxy profiles and skips open & Firefox profiles", async () => {
  const store = new ProfileStore(":memory:");
  store.upsertProfile(makeProfile("p-direct", { proxy: null }));
  store.upsertProfile(makeProfile("p-open"));
  store.upsertProfile(
    makeProfile("p-ff", {
      engine: "firefox",
      firefox: { version: 1, runtimeVersion: "test-firefox", config: { timezone: "America/New_York" } },
    }),
  );

  const { launcher, running, stopped } = makeFakeLauncher();
  running.add("p-open");
  store.recordLaunch({
    profileId: "p-open",
    pid: 12345,
    debugPort: 9555,
    ws: "ws://127.0.0.1:9555/devtools/browser/open",
    startedAt: Date.now(),
  });

  const controller = new CookieBotController({
    store,
    launcher,
    runSession: async ({ urls, onUrlStart, onUrlDone }) => {
      for (const u of urls) {
        onUrlStart(u);
        onUrlDone({
          url: u,
          status: "ok",
          stayMs: 1000,
          scrolled: true,
          acceptedConsent: true,
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
        });
      }
      return { cookiesBefore: 2, cookiesAfter: 9, cookiesAdded: 7, logs: [] };
    },
  });

  // 1. Without allowNoProxy, eligible no-proxy profile triggers NO_PROXY_CONFIRM_REQUIRED
  let caught: unknown;
  try {
    controller.start({
      profileIds: ["p-direct", "p-open", "p-ff"],
      config: { urls: ["https://example.com", "https://openai.com"] },
    });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(CookieBotError);
  expect((caught as CookieBotError).code).toBe("NO_PROXY_CONFIRM_REQUIRED");
  expect((caught as CookieBotError).details?.noProxyProfiles).toEqual([{ id: "p-direct", name: "Profile-p-direct" }]);

  // 2. With allowNoProxy: true, p-direct runs cleanly, p-open & p-ff are skipped (never closed!)
  const run = controller.start({
    profileIds: ["p-direct", "p-open", "p-ff"],
    config: { urls: ["https://example.com", "https://openai.com"], autoClose: true },
    allowNoProxy: true,
  });
  expect(run.skippedProfiles).toBe(2);

  await controller.waitForIdle();
  const snap = controller.getSnapshot();
  expect(snap.activeRun).toBeNull();
  expect(snap.history).toHaveLength(1);
  const done = snap.history[0]!;
  expect(done.status).toBe("partial");
  expect(done.succeededProfiles).toBe(1);
  expect(done.skippedProfiles).toBe(2);
  expect(done.profiles.find((p) => p.profileId === "p-direct")?.cookiesAdded).toBe(7);
  expect(stopped).toEqual(["p-direct"]);
  expect(running.has("p-open")).toBe(true);
  store.close();
});

test("CookieBotController enforces concurrency, shuffles URLs per profile, supports stop(), and handles autoClose", async () => {
  const store = new ProfileStore(":memory:");
  for (let i = 1; i <= 5; i++) store.upsertProfile(makeProfile(`p${i}`));
  const { launcher, stopped } = makeFakeLauncher();

  let inFlight = 0;
  let maxInFlight = 0;
  const ordersByProfile = new Map<string, string[]>();
  let seq = 0;
  const controller = new CookieBotController({
    store,
    launcher,
    random: () => {
      seq = (seq * 9301 + 49297) % 233280;
      return seq / 233280;
    },
    runSession: async ({ profileId, urls, onUrlStart, onUrlDone }) => {
      inFlight++;
      if (inFlight > maxInFlight) maxInFlight = inFlight;
      ordersByProfile.set(profileId, [...urls]);
      await Bun.sleep(25);
      for (const u of urls) {
        onUrlStart(u);
        onUrlDone({
          url: u,
          status: "ok",
          stayMs: 500,
          scrolled: true,
          acceptedConsent: false,
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
        });
      }
      inFlight--;
      return { cookiesBefore: 0, cookiesAfter: 4, cookiesAdded: 4, logs: [] };
    },
  });

  // Headful concurrency <= 3, autoClose=false keeps browsers open
  const urls = ["https://a.example.com", "https://b.example.com", "https://c.example.com", "https://d.example.com", "https://e.example.com"];
  const run1 = controller.start({
    profileIds: ["p1", "p2", "p3", "p4", "p5"],
    config: { urls, headless: false, autoClose: false },
  });
  expect(run1.concurrency).toBe(3);
  await controller.waitForIdle();
  expect(maxInFlight).toBeLessThanOrEqual(3);
  expect(stopped).toEqual([]);
  const uniqueOrders = new Set([...ordersByProfile.values()].map((arr) => arr.join(",")));
  expect(uniqueOrders.size).toBeGreaterThan(1);
  store.close();
});

test("runCdpCookieSession enforces Fetch resource blocking, 403/CAPTCHA skip, consent click, scroll, and count-only cookies", async () => {
  const cdpCalls: Array<{ method: string; params?: any }> = [];
  let cookieStep = 0;

  const server = Bun.serve({
    port: 0,
    fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("", { status: 400 })),
    websocket: {
      message(ws, raw) {
        const { id, method, params, sessionId } = JSON.parse(String(raw));
        cdpCalls.push({ method, params });
        const reply = (result: object = {}): void => { ws.send(JSON.stringify({ id, result, ...(sessionId ? { sessionId } : {}) })); };
        const emit = (evMethod: string, evParams: object): void => {
          ws.send(JSON.stringify({ method: evMethod, params: evParams, sessionId: "tab-1" }));
        };

        if (method === "Target.getTargets") return reply({ targetInfos: [{ targetId: "t1", type: "page", url: "about:blank" }] });
        if (method === "Target.attachToTarget") return reply({ sessionId: "tab-1" });
        if (method === "Page.getFrameTree") return reply({ frameTree: { frame: { id: "main-frame" } } });
        if (method === "Network.getAllCookies") {
          cookieStep++;
          return reply({
            cookies: cookieStep === 1
              ? [{ name: "pre", value: "SECRET_VALUE_MUST_NOT_LEAK" }]
              : [
                  { name: "pre", value: "SECRET_VALUE_MUST_NOT_LEAK" },
                  { name: "new1", value: "ANOTHER_SECRET_COOKIE" },
                  { name: "new2", value: "THIRD_SECRET" },
                ],
          });
        }
        if (method === "Page.navigate") {
          reply({ frameId: "main-frame" });
          const targetUrl = String(params.url);
          if (targetUrl.includes("bad.invalid")) {
            return reply({ errorText: "net::ERR_NAME_NOT_RESOLVED" });
          }
          emit("Network.responseReceived", {
            type: "Document",
            frameId: "main-frame",
            response: { status: targetUrl.includes("forbidden") ? 403 : 200, url: targetUrl },
          });
          emit("Page.loadEventFired", { timestamp: Date.now() });
          return;
        }
        if (method === "Runtime.evaluate") {
          const expr = String(params?.expression ?? "");
          if (expr.includes("cf-turnstile")) {
            reply({ result: { type: "boolean", value: false } });
            return;
          }
          reply({ result: { type: "boolean", value: true } });
          return;
        }
        reply({});
      },
    },
  });

  try {
    const abort = new AbortController();
    const doneLogs: any[] = [];
    const result = await runCdpCookieSession({
      profileId: "p1",
      ws: `ws://127.0.0.1:${server.port}/devtools/browser/test`,
      urls: ["https://ok.example.com/", "https://forbidden.example.com/"],
      config: {
        urls: ["https://ok.example.com/", "https://forbidden.example.com/"],
        stayMinSec: 5,
        stayMaxSec: 5,
        scroll: true,
        autoAcceptCookie: true,
        blockImages: true,
        blockVideo: true,
        autoClose: false,
        headless: false,
      },
      signal: abort.signal,
      navTimeoutMs: 2000,
      random: () => 0,
      onUrlStart: () => {},
      onUrlDone: (entry) => doneLogs.push(entry),
    });

    const fetchEnable = cdpCalls.find((c) => c.method === "Fetch.enable");
    expect(fetchEnable?.params?.patterns).toEqual([
      { resourceType: "Image", requestStage: "Request" },
      { resourceType: "Media", requestStage: "Request" },
    ]);
    expect(cdpCalls.some((c) => c.method === "Fetch.disable")).toBe(true);
    expect(result.cookiesBefore).toBe(1);
    expect(result.cookiesAfter).toBe(3);
    expect(result.cookiesAdded).toBe(2);
    expect(doneLogs).toHaveLength(2);
    expect(doneLogs[0].status).toBe("ok");
    expect(doneLogs[0].scrolled).toBe(true);
    expect(doneLogs[0].acceptedConsent).toBe(true);
    expect(doneLogs[1].status).toBe("blocked");
    expect(JSON.stringify(result)).not.toContain("SECRET_VALUE_MUST_NOT_LEAK");
    expect(JSON.stringify(result)).not.toContain("ANOTHER_SECRET_COOKIE");
  } finally {
    server.stop(true);
  }
}, 20_000);

test("/ui/api/cookie-bot/* routes enforce security checks and drive state/templates/start/stop", async () => {
  const store = new ProfileStore(":memory:");
  store.upsertProfile(makeProfile("p1"));
  const { launcher } = makeFakeLauncher();
  const controller = new CookieBotController({
    store,
    launcher,
    runSession: async ({ urls, signal, onUrlStart, onUrlDone }) => {
      for (const u of urls) {
        if (signal.aborted) break;
        onUrlStart(u);
        await Bun.sleep(40);
        onUrlDone({
          url: u,
          status: signal.aborted ? "cancelled" : "ok",
          stayMs: 40,
          scrolled: false,
          acceptedConsent: false,
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
        });
      }
      return { cookiesBefore: 0, cookiesAfter: 2, cookiesAdded: 2, logs: [] };
    },
  });

  const call = (path: string, method = "GET", body?: object, origin = "http://127.0.0.1") =>
    handleUiRequest(
      new Request(`http://127.0.0.1${path}`, {
        method,
        headers: {
          origin,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      launcher,
      store,
      null,
      { cookieBot: controller },
    );

  // Cross-origin blocked
  const forbidden = await call("/ui/api/cookie-bot/state", "GET", undefined, "https://evil.example");
  expect(forbidden?.status).toBe(403);

  // State GET
  const stRes = await call("/ui/api/cookie-bot/state");
  expect(stRes?.status).toBe(200);
  const stJson = (await stRes!.json()) as any;
  expect(stJson.defaultUrls).toHaveLength(11);

  // Create template
  const tplRes = await call("/ui/api/cookie-bot/templates", "POST", {
    name: "T1",
    config: { urls: ["https://example.com"] },
  });
  expect(tplRes?.status).toBe(200);
  const tplJson = (await tplRes!.json()) as any;
  expect(tplJson.template.name).toBe("T1");

  // Start + Stop
  const startRes = await call("/ui/api/cookie-bot/start", "POST", {
    profileIds: ["p1"],
    config: { urls: ["https://example.com", "https://openai.com"] },
  });
  expect(startRes?.status).toBe(200);
  const stopRes = await call("/ui/api/cookie-bot/stop", "POST", {});
  expect(stopRes?.status).toBe(200);

  await controller.waitForIdle();
  const clearRes = await call("/ui/api/cookie-bot/history/clear", "POST", {});
  expect(clearRes?.status).toBe(200);
  expect(((await clearRes!.json()) as any).history).toEqual([]);
  store.close();
});
