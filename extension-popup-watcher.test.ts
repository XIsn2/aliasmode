import { describe, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildPopupTitlePrefix,
  buildSeededPopupPlacement,
  computeTopRightPopupBounds,
  DEFAULT_POPUP_HEIGHT,
  DEFAULT_POPUP_MIN_HEIGHT,
  DEFAULT_POPUP_WIDTH,
  hasInitializedWalletExtensionStorage,
  isExtensionStartupWelcomeTab,
  watchExtensionPopups,
} from "./extension-popup-watcher.ts";
import { queryMonitorWorkAreaForRect } from "./window-bounds.ts";

describe("extension-popup-watcher helpers", () => {
  test("buildPopupTitlePrefix matches toolbar number format verbatim", () => {
    expect(buildPopupTitlePrefix(10)).toBe("10 | ");
    expect(buildPopupTitlePrefix("P-24")).toBe("P-24 | ");
    expect(buildPopupTitlePrefix("  7  ")).toBe("7 | ");
    expect(buildPopupTitlePrefix(null)).toBe("");
    expect(buildPopupTitlePrefix("")).toBe("");
  });

  test("computeTopRightPopupBounds aligns popup to top-right of normal main window", () => {
    const b = computeTopRightPopupBounds({ left: 100, top: 50, width: 1200, height: 800, windowState: "normal" });
    expect(b).toEqual({
      left: 100 + 1200 - DEFAULT_POPUP_WIDTH - 8,
      top: 58,
      width: DEFAULT_POPUP_WIDTH,
      height: DEFAULT_POPUP_HEIGHT,
      windowState: "normal",
    });
  });

  test("computeTopRightPopupBounds trims maximized Windows DWM border", () => {
    const b = computeTopRightPopupBounds({ left: -8, top: -8, width: 1936, height: 1048, windowState: "maximized" });
    expect(b.left).toBe(1920 - DEFAULT_POPUP_WIDTH - 8);
    expect(b.top).toBe(8);
    expect(b.width).toBe(DEFAULT_POPUP_WIDTH);
    expect(b.height).toBe(DEFAULT_POPUP_HEIGHT);
  });

  test("computeTopRightPopupBounds caps height for small tiled browser windows", () => {
    const b = computeTopRightPopupBounds({ left: 0, top: 0, width: 640, height: 520, windowState: "normal" });
    expect(b.width).toBe(DEFAULT_POPUP_WIDTH);
    expect(b.height).toBe(504);
    expect(b.left).toBe(640 - DEFAULT_POPUP_WIDTH - 8);
    expect(b.top).toBe(8);
  });

  test("computeTopRightPopupBounds clamps 3rd-row popup inside monitor work area bottom without overflowing", () => {
    const workArea = { left: 0, top: 0, right: 1920, bottom: 1040 };
    // Row 3 of 3 rows on 1920x1040: top=693, height=347 -> raw top+460 = 1161 > 1040
    const b = computeTopRightPopupBounds(
      { left: 384, top: 693, width: 384, height: 347, windowState: "normal" },
      {},
      workArea,
    );
    expect(b.height).toBe(DEFAULT_POPUP_MIN_HEIGHT);
    expect(b.top).toBe(1040 - DEFAULT_POPUP_MIN_HEIGHT);
    expect(b.top! + b.height).toBeLessThanOrEqual(workArea.bottom);
    expect(b.left).toBe(384 + 384 - DEFAULT_POPUP_WIDTH - 8);
    expect(b.left!).toBeGreaterThanOrEqual(workArea.left);
  });

  test("computeTopRightPopupBounds never pushes narrow leftmost window popup off left edge", () => {
    const workArea = { left: 0, top: 0, right: 1920, bottom: 1040 };
    const b = computeTopRightPopupBounds(
      { left: 0, top: 0, width: 274, height: 520, windowState: "normal" },
      {},
      workArea,
    );
    expect(b.left).toBe(0);
    expect(b.top).toBe(8);
    expect(b.left! + b.width).toBeLessThanOrEqual(workArea.right);

    // Even without workArea, narrow leftmost window does not go negative
    const noWork = computeTopRightPopupBounds({ left: 0, top: 0, width: 274, height: 520, windowState: "normal" });
    expect(noWork.left).toBe(0);
  });

  test("buildSeededPopupPlacement clamps bottom-row popup inside work_area_bottom", () => {
    const seeded = buildSeededPopupPlacement({
      left: 0,
      top: 700,
      right: 500,
      bottom: 1040,
      maximized: false,
      work_area_left: 0,
      work_area_top: 0,
      work_area_right: 1920,
      work_area_bottom: 1040,
    });
    expect(seeded.bottom).toBeLessThanOrEqual(1040);
    expect(seeded.top).toBe(1040 - DEFAULT_POPUP_MIN_HEIGHT);
    expect(seeded.left).toBeGreaterThanOrEqual(0);
  });

  test("queryMonitorWorkAreaForRect returns valid Windows work area", () => {
    if (process.platform !== "win32") return;
    const wa = queryMonitorWorkAreaForRect({ left: 10, top: 10, width: 500, height: 400 }, 1);
    expect(wa).not.toBeNull();
    expect(wa!.right).toBeGreaterThan(wa!.left);
    expect(wa!.bottom).toBeGreaterThan(wa!.top);
  });

  test("buildSeededPopupPlacement seeds Chromium Preferences popup bounds at main top-right", () => {
    const seeded = buildSeededPopupPlacement({
      left: 100,
      top: 40,
      right: 1100,
      bottom: 840,
      maximized: false,
      work_area_left: 0,
      work_area_top: 0,
      work_area_right: 1920,
      work_area_bottom: 1040,
    });
    expect(seeded.left).toBe(100 + 1000 - DEFAULT_POPUP_WIDTH - 8);
    expect(seeded.right - seeded.left).toBe(DEFAULT_POPUP_WIDTH);
    expect(seeded.bottom - seeded.top).toBe(DEFAULT_POPUP_HEIGHT);
    expect(seeded.maximized).toBe(false);
  });

  test("isExtensionStartupWelcomeTab detects OKX welcome webpage & extension onboarding tab", () => {
    expect(isExtensionStartupWelcomeTab("https://web3.okx.com/download", "Welcome to OKX Wallet | Best web3 wallet")).toBe(true);
    expect(isExtensionStartupWelcomeTab("chrome-extension://mcohilncbfahbmgdjkbpemcciiolgcge/home.html#/onboarding", "OKX Wallet")).toBe(true);
    expect(isExtensionStartupWelcomeTab("https://hub.teneo.pro/dashboard", "Teneo Hub")).toBe(false);
  });

  test("hasInitializedWalletExtensionStorage distinguishes fresh vs imported wallet profile", () => {
    const dir = mkdtempSync(join(tmpdir(), "mlionix-ext-test-"));
    try {
      expect(hasInitializedWalletExtensionStorage(dir)).toBe(false);
      const extStore = join(dir, "Default", "Local Extension Settings", "mcohilncbfahbmgdjkbpemcciiolgcge");
      mkdirSync(extStore, { recursive: true });
      writeFileSync(join(extStore, "000003.log"), "tiny-init-settings");
      expect(hasInitializedWalletExtensionStorage(dir)).toBe(false);
      writeFileSync(join(extStore, "000005.ldb"), '{"KeyringController":{"vault":"encrypted"}}');
      expect(hasInitializedWalletExtensionStorage(dir)).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("watchExtensionPopups CDP integration", () => {
  test("resizes & prefixes standalone popup fast, and suppresses startup welcome tabs when enabled", async () => {
    const setBoundsCalls: Array<{ windowId: number; bounds: any }> = [];
    const evalCalls: Array<{ sessionId?: string; expression: string }> = [];
    const detachedSessions: string[] = [];
    const closedTargets: string[] = [];

    class FakeSocket {
      readyState = 1;
      onopen?: () => void;
      onmessage?: (ev: { data: string }) => void;
      onclose?: () => void;
      onerror?: () => void;

      constructor(_url: string) {
        queueMicrotask(() => this.onopen?.());
      }

      emit(payload: unknown) {
        this.onmessage?.({ data: JSON.stringify(payload) });
      }

      send(raw: string) {
        const msg = JSON.parse(raw);
        const { id, method, params, sessionId } = msg;
        if (method === "Target.setDiscoverTargets") {
          this.emit({ id, result: {} });
          // Main page target (window 1)
          this.emit({
            method: "Target.targetCreated",
            params: { targetInfo: { targetId: "main-page", type: "page", url: "https://hub.teneo.pro/", title: "Teneo" } },
          });
          // Startup OKX welcome webpage in main window -> SHOULD BE CLOSED
          this.emit({
            method: "Target.targetCreated",
            params: { targetInfo: { targetId: "okx-web-welcome", type: "page", url: "https://web3.okx.com/welcome", title: "Welcome to OKX Wallet | Best web3" } },
          });
          // Startup OKX onboarding extension tab inside main window (window 1) -> SHOULD BE CLOSED
          this.emit({
            method: "Target.targetCreated",
            params: { targetInfo: { targetId: "ext-tab", type: "page", url: "chrome-extension://okx/home.html", title: "OKX Wallet" } },
          });
          // Standalone extension popup (window 2) -> MUST BE RESIZED + PREFIXED (NOT CLOSED!)
          this.emit({
            method: "Target.targetCreated",
            params: { targetInfo: { targetId: "ext-popup", type: "page", url: "chrome-extension://okx/notification.html", title: "OKX Wallet" } },
          });
          return;
        }
        if (method === "Browser.getWindowForTarget") {
          const map: Record<string, { windowId: number; bounds: any }> = {
            "main-page": { windowId: 1, bounds: { left: 200, top: 60, width: 1000, height: 760, windowState: "normal" } },
            "okx-web-welcome": { windowId: 1, bounds: { left: 200, top: 60, width: 1000, height: 760, windowState: "normal" } },
            "ext-tab": { windowId: 1, bounds: { left: 200, top: 60, width: 1000, height: 760, windowState: "normal" } },
            "ext-popup": { windowId: 2, bounds: { left: 100, top: 100, width: 920, height: 620, windowState: "normal" } },
          };
          this.emit({ id, result: map[params.targetId] });
          return;
        }
        if (method === "Browser.getWindowBounds") {
          if (params.windowId === 1) {
            this.emit({ id, result: { bounds: { left: 200, top: 60, width: 1000, height: 760, windowState: "normal" } } });
          } else {
            this.emit({ id, result: { bounds: { left: 100, top: 100, width: 920, height: 620, windowState: "normal" } } });
          }
          return;
        }
        if (method === "Browser.setWindowBounds") {
          setBoundsCalls.push({ windowId: params.windowId, bounds: params.bounds });
          this.emit({ id, result: {} });
          return;
        }
        if (method === "Target.closeTarget") {
          closedTargets.push(params.targetId);
          this.emit({ id, result: { success: true } });
          return;
        }
        if (method === "Target.attachToTarget") {
          this.emit({ id, result: { sessionId: `sess-${params.targetId}` } });
          return;
        }
        if (method === "Runtime.evaluate") {
          evalCalls.push({ sessionId, expression: params.expression });
          this.emit({ id, result: { result: { type: "undefined" } } });
          return;
        }
        if (method === "Target.detachFromTarget") {
          detachedSessions.push(params.sessionId);
          this.emit({ id, result: {} });
          return;
        }
        this.emit({ id, result: {} });
      }

      close() {
        this.readyState = 3;
      }
    }

    const watcher = watchExtensionPopups("ws://fake", {
      displayNo: "10",
      settleRecheckMs: 0,
      mainBoundsRefreshMs: 0,
      suppressStartupWelcomeTabs: true,
      startupWelcomeWindowMs: 5000,
      WebSocket: FakeSocket as any,
    });

    await new Promise((r) => setTimeout(r, 40));
    watcher.stop();

    expect(setBoundsCalls.length).toBeGreaterThanOrEqual(1);
    const lastBounds = setBoundsCalls[setBoundsCalls.length - 1]!;
    expect(lastBounds.windowId).toBe(2);
    expect(lastBounds.bounds).toEqual({
      left: 200 + 1000 - DEFAULT_POPUP_WIDTH - 8,
      top: 68,
      width: DEFAULT_POPUP_WIDTH,
      height: DEFAULT_POPUP_HEIGHT,
      windowState: "normal",
    });

    expect(closedTargets.sort()).toEqual(["ext-tab", "okx-web-welcome"]);
    expect(evalCalls).toHaveLength(1);
    expect(evalCalls[0]!.sessionId).toBe("sess-ext-popup");
    expect(evalCalls[0]!.expression).toContain('"10 | "');
    expect(detachedSessions).toEqual(["sess-ext-popup"]);
  });
});
