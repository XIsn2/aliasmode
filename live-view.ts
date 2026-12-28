/**
 * Live View / Screencast relay over raw CDP WebSocket.
 * Streams real-time JPEG frames from any running Chromium profile (including headful
 * background/minimized AI sessions) via SSE without attaching Playwright or stealing focus.
 */

export interface LiveViewFrameEvent {
  data: string; // base64 JPEG
  width: number;
  height: number;
  url: string;
  title: string;
  ts: number;
  mode: "screencast" | "snapshot";
}

export interface LiveViewStreamOptions {
  quality?: number;
  maxWidth?: number;
  maxHeight?: number;
  signal: AbortSignal;
  onFrame: (frame: LiveViewFrameEvent) => void;
  onMeta?: (meta: { url: string; title: string; windowState?: string }) => void;
  onStatus?: (status: { state: "connecting" | "live" | "ended" | "error"; message?: string }) => void;
}

export interface LiveViewActionInput {
  action: "click" | "wheel" | "navigate" | "back" | "forward" | "reload" | "minimize";
  /** Normalized 0..1 coordinates for click/wheel */
  x?: number;
  y?: number;
  deltaY?: number;
  url?: string;
}

interface CdpHandle {
  send: (method: string, params?: Record<string, unknown>, sessionId?: string, commandTimeoutMs?: number) => Promise<any>;
  on: (event: string, fn: (params: any, sessionId?: string) => void) => void;
  close: () => void;
}

function openRawCdp(browserWsUrl: string, timeoutMs = 6000): Promise<CdpHandle> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(browserWsUrl);
    let nextId = 1;
    let opened = false;
    let closed = false;
    const pending = new Map<number, { res: (v: any) => void; rej: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>();
    const listeners = new Map<string, Set<(params: any, sessionId?: string) => void>>();

    const cleanup = (err?: Error) => {
      if (closed) return;
      closed = true;
      clearTimeout(openTimer);
      for (const { rej, timer } of pending.values()) {
        clearTimeout(timer);
        rej(err ?? new Error("CDP closed"));
      }
      pending.clear();
      try { ws.close(); } catch {}
    };

    const openTimer = setTimeout(() => {
      const err = new Error("Live view CDP connection timed out");
      cleanup(err);
      if (!opened) reject(err);
    }, timeoutMs);

    ws.onerror = () => {
      const err = new Error("Live view CDP websocket error");
      cleanup(err);
      if (!opened) reject(err);
    };

    ws.onclose = () => {
      cleanup(new Error("Live view CDP closed"));
    };

    ws.onmessage = (ev) => {
      let msg: any;
      try {
        msg = JSON.parse(typeof ev.data === "string" ? ev.data : "");
      } catch {
        return;
      }
      if (!msg) return;
      if (typeof msg.id === "number" && pending.has(msg.id)) {
        const entry = pending.get(msg.id)!;
        pending.delete(msg.id);
        clearTimeout(entry.timer);
        if (msg.error) entry.rej(new Error(msg.error.message || "CDP error"));
        else entry.res(msg.result);
        return;
      }
      if (typeof msg.method === "string") {
        const set = listeners.get(msg.method);
        if (set) {
          for (const fn of set) {
            try { fn(msg.params, msg.sessionId); } catch {}
          }
        }
      }
    };

    ws.onopen = () => {
      opened = true;
      clearTimeout(openTimer);
      resolve({
        send(method: string, params?: Record<string, unknown>, sessionId?: string, commandTimeoutMs = 5000) {
          if (closed) return Promise.reject(new Error("CDP closed"));
          return new Promise((res, rej) => {
            const id = nextId++;
            const timer = setTimeout(() => {
              if (!pending.has(id)) return;
              pending.delete(id);
              rej(new Error(`CDP ${method} timed out after ${commandTimeoutMs}ms`));
            }, Math.max(200, commandTimeoutMs));
            if (typeof timer === "object" && "unref" in timer) timer.unref();
            pending.set(id, { res, rej, timer });
            const payload: Record<string, unknown> = { id, method, params: params ?? {} };
            if (sessionId) payload.sessionId = sessionId;
            try {
              ws.send(JSON.stringify(payload));
            } catch (e) {
              clearTimeout(timer);
              pending.delete(id);
              rej(e instanceof Error ? e : new Error(String(e)));
            }
          });
        },
        on(event: string, fn: (params: any, sessionId?: string) => void) {
          let set = listeners.get(event);
          if (!set) {
            set = new Set();
            listeners.set(event, set);
          }
          set.add(fn);
        },
        close() {
          cleanup();
        },
      });
    };
  });
}

async function pickPrimaryPageTarget(cdp: CdpHandle): Promise<{ targetId: string; url: string; title: string } | null> {
  const { targetInfos } = await cdp.send("Target.getTargets");
  const list: any[] = Array.isArray(targetInfos) ? targetInfos : [];
  const pages = list.filter((t) => t?.type === "page" && typeof t.targetId === "string");
  if (pages.length === 0) return null;
  // Prefer a non-extension, non-blank real web tab over about:blank or chrome-extension://
  const chosen =
    pages.find((t) => typeof t.url === "string" && /^https?:\/\//i.test(t.url) && !t.url.includes("/card?id="))
    ?? pages.find((t) => typeof t.url === "string" && !t.url.startsWith("chrome-extension://") && t.url !== "about:blank")
    ?? pages[0];
  return {
    targetId: chosen.targetId,
    url: typeof chosen.url === "string" ? chosen.url : "",
    title: typeof chosen.title === "string" ? chosen.title : "",
  };
}

/**
 * Starts a live CDP screencast session and streams frames until `signal` aborts.
 * Always cleans up Page.stopScreencast and closes the raw CDP WebSocket on abort.
 */
export async function runLiveViewSession(browserWsUrl: string, opts: LiveViewStreamOptions): Promise<void> {
  const quality = Math.max(30, Math.min(92, Math.round(opts.quality ?? 75)));
  const maxWidth = Math.max(320, Math.min(1920, Math.round(opts.maxWidth ?? 1280)));
  const maxHeight = Math.max(240, Math.min(1200, Math.round(opts.maxHeight ?? 800)));

  opts.onStatus?.({ state: "connecting" });
  let cdp: CdpHandle | null = null;
  let sessionId: string | undefined;
  let stopped = false;
  let fallbackTimer: ReturnType<typeof setInterval> | undefined;
  let metaTimer: ReturnType<typeof setInterval> | undefined;
  let lastScreencastAt = 0;
  let currentUrl = "";
  let currentTitle = "";
  let currentTargetId = "";
  let snapshotInFlight = false;

  const stop = async () => {
    if (stopped) return;
    stopped = true;
    if (fallbackTimer) clearInterval(fallbackTimer);
    if (metaTimer) clearInterval(metaTimer);
    if (cdp && sessionId) {
      await cdp.send("Page.stopScreencast", {}, sessionId).catch(() => {});
    }
    cdp?.close();
  };

  opts.signal.addEventListener("abort", () => { void stop(); }, { once: true });

  try {
    cdp = await openRawCdp(browserWsUrl, 6000);
    if (opts.signal.aborted) {
      await stop();
      return;
    }

    const target = await pickPrimaryPageTarget(cdp);
    if (!target) {
      opts.onStatus?.({ state: "error", message: "No active page target found" });
      await stop();
      return;
    }

    currentTargetId = target.targetId;
    currentUrl = target.url;
    currentTitle = target.title;

    let windowState: string | undefined;
    try {
      const win = await cdp.send("Browser.getWindowForTarget", { targetId: target.targetId });
      windowState = win?.bounds?.windowState;
    } catch {}
    opts.onMeta?.({ url: currentUrl, title: currentTitle, windowState });

    const attached = await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    sessionId = attached?.sessionId;
    if (!sessionId) {
      opts.onStatus?.({ state: "error", message: "Failed to attach to page target" });
      await stop();
      return;
    }

    // Keep Blink compositor active in background/minimized windows without activating OS window.
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId).catch(() => {});

    cdp.on("Page.screencastFrame", (params, sid) => {
      if (stopped || sid !== sessionId) return;
      const frameSessionId = params?.sessionId;
      if (typeof frameSessionId === "number") {
        void cdp?.send("Page.screencastFrameAck", { sessionId: frameSessionId }, sessionId).catch(() => {});
      }
      if (typeof params?.data === "string" && params.data.length > 0) {
        lastScreencastAt = Date.now();
        const meta = params.metadata ?? {};
        opts.onFrame({
          data: params.data,
          width: typeof meta.deviceWidth === "number" && meta.deviceWidth > 0 ? Math.round(meta.deviceWidth) : maxWidth,
          height: typeof meta.deviceHeight === "number" && meta.deviceHeight > 0 ? Math.round(meta.deviceHeight) : maxHeight,
          url: currentUrl,
          title: currentTitle,
          ts: Date.now(),
          mode: "screencast",
        });
      }
    });

    await cdp.send("Page.startScreencast", {
      format: "jpeg",
      quality,
      maxWidth,
      maxHeight,
      everyNthFrame: 1,
    }, sessionId);

    opts.onStatus?.({ state: "live" });

    // Immediate first-frame snapshot so the user sees live content in <150ms even on static pages.
    const pushSnapshot = async () => {
      if (stopped || snapshotInFlight || !cdp || !sessionId) return;
      snapshotInFlight = true;
      try {
        const res = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality }, sessionId);
        if (!stopped && typeof res?.data === "string" && res.data.length > 0) {
          let w = maxWidth;
          let h = maxHeight;
          try {
            const metrics = await cdp.send("Page.getLayoutMetrics", {}, sessionId);
            const vp = metrics?.cssVisualViewport ?? metrics?.visualViewport;
            if (vp?.clientWidth > 0 && vp?.clientHeight > 0) {
              w = Math.round(vp.clientWidth);
              h = Math.round(vp.clientHeight);
            }
          } catch {}
          opts.onFrame({
            data: res.data,
            width: w,
            height: h,
            url: currentUrl,
            title: currentTitle,
            ts: Date.now(),
            mode: "snapshot",
          });
        }
      } catch {
        // Ignore transient snapshot error during navigation
      } finally {
        snapshotInFlight = false;
      }
    };

    void pushSnapshot();

    // If page is static or minimized GPU throttles screencast, keep preview smoothly refreshed.
    fallbackTimer = setInterval(() => {
      if (stopped) return;
      if (Date.now() - lastScreencastAt >= 900) {
        void pushSnapshot();
      }
    }, 750);

    // Refresh tab URL/title/windowState periodically (every 1.5s) and detect tab switch.
    metaTimer = setInterval(async () => {
      if (stopped || !cdp) return;
      try {
        const next = await pickPrimaryPageTarget(cdp);
        if (!next) return;
        let nextWinState: string | undefined;
        try {
          const win = await cdp.send("Browser.getWindowForTarget", { targetId: next.targetId });
          nextWinState = win?.bounds?.windowState;
        } catch {}
        if (next.url !== currentUrl || next.title !== currentTitle || nextWinState !== windowState) {
          currentUrl = next.url;
          currentTitle = next.title;
          windowState = nextWinState;
          opts.onMeta?.({ url: currentUrl, title: currentTitle, windowState });
        }
        // If the primary page target changed (e.g. AI opened a new page and closed the old one), re-attach seamlessly.
        if (next.targetId !== currentTargetId && sessionId) {
          await cdp.send("Page.stopScreencast", {}, sessionId).catch(() => {});
          currentTargetId = next.targetId;
          const re = await cdp.send("Target.attachToTarget", { targetId: currentTargetId, flatten: true });
          if (re?.sessionId) {
            sessionId = re.sessionId;
            await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sessionId).catch(() => {});
            await cdp.send("Page.startScreencast", { format: "jpeg", quality, maxWidth, maxHeight, everyNthFrame: 1 }, sessionId).catch(() => {});
            void pushSnapshot();
          }
        }
      } catch {}
    }, 1500);

    // Hold open until aborted or socket disconnects
    await new Promise<void>((resolve) => {
      if (opts.signal.aborted || stopped) return resolve();
      opts.signal.addEventListener("abort", () => resolve(), { once: true });
    });
  } catch (err) {
    if (!opts.signal.aborted) {
      opts.onStatus?.({ state: "error", message: err instanceof Error ? err.message : String(err) });
    }
  } finally {
    await stop();
    opts.onStatus?.({ state: "ended" });
  }
}

export interface LiveViewSnapshot {
  data: string; // base64 JPEG
  url: string;
  title: string;
  windowState?: string;
  ts: number;
}

/**
 * Captures a single lightweight JPEG thumbnail from a running Chromium profile over raw CDP
 * without activating or stealing OS focus (safe for 6-20+ concurrent grid tiles).
 */
export async function captureLiveViewSnapshot(
  browserWsUrl: string,
  opts?: { quality?: number; signal?: AbortSignal },
): Promise<LiveViewSnapshot> {
  if (opts?.signal?.aborted) {
    throw new Error("Snapshot request aborted");
  }
  const quality = Math.max(25, Math.min(80, Math.round(opts?.quality ?? 44)));
  const cdp = await openRawCdp(browserWsUrl, 2500);
  const onAbort = () => cdp.close();
  opts?.signal?.addEventListener("abort", onAbort, { once: true });
  try {
    if (opts?.signal?.aborted) throw new Error("Snapshot request aborted");
    const target = await pickPrimaryPageTarget(cdp);
    if (!target) throw new Error("No active page target found");
    let windowState: string | undefined;
    try {
      const win = await cdp.send("Browser.getWindowForTarget", { targetId: target.targetId }, undefined, 2000);
      windowState = win?.bounds?.windowState;
    } catch {}
    const attached = await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: true }, undefined, 2000);
    const sid = attached?.sessionId;
    if (!sid) throw new Error("Failed to attach to page target");
    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sid, 2000).catch(() => {});
    const res = await cdp.send("Page.captureScreenshot", { format: "jpeg", quality }, sid, 3000);
    const data = typeof res?.data === "string" ? res.data : "";
    return {
      data,
      url: target.url,
      title: target.title,
      windowState,
      ts: Date.now(),
    };
  } finally {
    opts?.signal?.removeEventListener("abort", onAbort);
    cdp.close();
  }
}

/**
 * Performs a lightweight raw-CDP interactive action (click, wheel, navigate, back/forward/reload, minimize)
 * directly from the Live View Studio without stealing OS focus.
 */
export async function performLiveViewAction(browserWsUrl: string, input: LiveViewActionInput): Promise<void> {
  const cdp = await openRawCdp(browserWsUrl, 5000);
  try {
    const target = await pickPrimaryPageTarget(cdp);
    if (!target) throw new Error("No active page target found");

    if (input.action === "minimize") {
      const win = await cdp.send("Browser.getWindowForTarget", { targetId: target.targetId });
      if (win?.windowId != null) {
        await cdp.send("Browser.setWindowBounds", {
          windowId: win.windowId,
          bounds: { windowState: "minimized" },
        });
      }
      return;
    }

    const attached = await cdp.send("Target.attachToTarget", { targetId: target.targetId, flatten: true });
    const sid = attached?.sessionId;
    if (!sid) throw new Error("Failed to attach to target");

    await cdp.send("Emulation.setFocusEmulationEnabled", { enabled: true }, sid).catch(() => {});

    if (input.action === "reload") {
      await cdp.send("Page.reload", {}, sid);
      return;
    }
    if (input.action === "navigate" && typeof input.url === "string" && /^https?:\/\//i.test(input.url.trim())) {
      await cdp.send("Page.navigate", { url: input.url.trim() }, sid);
      return;
    }
    if (input.action === "back" || input.action === "forward") {
      const hist = await cdp.send("Page.getNavigationHistory", {}, sid);
      const entries: any[] = Array.isArray(hist?.entries) ? hist.entries : [];
      const idx = typeof hist?.currentIndex === "number" ? hist.currentIndex : -1;
      const targetIdx = input.action === "back" ? idx - 1 : idx + 1;
      if (targetIdx >= 0 && targetIdx < entries.length && typeof entries[targetIdx]?.id === "number") {
        await cdp.send("Page.navigateToHistoryEntry", { entryId: entries[targetIdx].id }, sid);
      }
      return;
    }
    if (input.action === "click" || input.action === "wheel") {
      const metrics = await cdp.send("Page.getLayoutMetrics", {}, sid);
      const vp = metrics?.cssVisualViewport ?? metrics?.visualViewport;
      const vw = typeof vp?.clientWidth === "number" && vp.clientWidth > 0 ? vp.clientWidth : 1280;
      const vh = typeof vp?.clientHeight === "number" && vp.clientHeight > 0 ? vp.clientHeight : 800;
      const cx = Math.max(1, Math.min(vw - 1, Math.round((input.x ?? 0.5) * vw)));
      const cy = Math.max(1, Math.min(vh - 1, Math.round((input.y ?? 0.5) * vh)));
      if (input.action === "click") {
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseMoved", x: cx, y: cy, button: "none", clickCount: 0 }, sid);
        await cdp.send("Input.dispatchMouseEvent", { type: "mousePressed", x: cx, y: cy, button: "left", clickCount: 1 }, sid);
        await cdp.send("Input.dispatchMouseEvent", { type: "mouseReleased", x: cx, y: cy, button: "left", clickCount: 1 }, sid);
      } else {
        await cdp.send("Input.dispatchMouseEvent", {
          type: "mouseWheel",
          x: cx,
          y: cy,
          deltaX: 0,
          deltaY: typeof input.deltaY === "number" ? input.deltaY : 240,
        }, sid);
      }
    }
  } finally {
    cdp.close();
  }
}
