/**
 * Keeps standalone browser-extension popup windows (e.g. OKX Wallet, MetaMask,
 * Phantom, Rabby confirmation popups created via `chrome.windows.create({ type: 'popup' })`)
 * at a consistent vertical wallet-card size aligned to the top-right corner of
 * their parent profile's main browser window, and prefixes their native window
 * title with the profile's toolbar number (`<no> | <original title>`).
 *
 * Also suppresses repetitive `chrome.runtime.onInstalled` welcome/onboarding tabs
 * (e.g. "Welcome to OKX Wallet" + extension onboarding tab) during the first few
 * seconds after launch once the profile already has persisted wallet storage.
 *
 * Operates strictly over the browser's local CDP WebSocket and detaches
 * immediately after injecting the title guard, leaving web pages and browser
 * fingerprints completely untouched.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

export interface BrowserBounds {
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  windowState?: string;
}

export interface PopupBoundsSpec {
  width?: number;
  height?: number;
  marginRight?: number;
  marginTop?: number;
}

export interface WorkAreaBounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

export interface ExtensionPopupWatcherOptions {
  /** Exact profile number rendered in the toolbar (same source as `--mlionix-toolbar-no`). */
  displayNo?: string | number | null;
  /** Target outer popup dimensions in DIP (defaults to 376x640 -> ~360x600 client viewport). */
  popupSpec?: PopupBoundsSpec;
  /** Optional resolver for the monitor work area (in DIP) containing the main browser window. */
  getWorkArea?: (mainBounds: BrowserBounds) => WorkAreaBounds | null;
  /** Delay before one follow-up bounds check in case an extension resizes itself on mount. */
  settleRecheckMs?: number;
  /** Background refresh interval for cached main browser window bounds (0 disables timer). */
  mainBoundsRefreshMs?: number;
  /** When true, auto-close extension `onInstalled` welcome/onboarding tabs during startup. */
  suppressStartupWelcomeTabs?: boolean;
  /** Duration (ms) after watcher start during which startup welcome tabs are auto-closed. */
  startupWelcomeWindowMs?: number;
  log?: (msg: string) => void;
  onClose?: () => void;
  WebSocket?: typeof WebSocket;
}

export const DEFAULT_POPUP_WIDTH = 376;
export const DEFAULT_POPUP_HEIGHT = 640;
export const DEFAULT_POPUP_MIN_HEIGHT = 460;
export const DEFAULT_POPUP_MARGIN_RIGHT = 8;
export const DEFAULT_POPUP_MARGIN_TOP = 8;
export const DEFAULT_STARTUP_WELCOME_WINDOW_MS = 8_000;

/**
 * Exact prefix matching `--mlionix-toolbar-no` (the number shown between Reload and LocationBar).
 * Example: `10` -> `"10 | "`.
 */
export function buildPopupTitlePrefix(displayNo: string | number | null | undefined): string {
  const cleanNo = displayNo != null ? String(displayNo).trim() : "";
  return cleanNo ? `${cleanNo} | ` : "";
}

/**
 * Idempotent script injected into standalone `chrome-extension://` popup documents
 * so their native Windows title bar always leads with `<displayNo> | <title>`.
 */
export function buildPopupTitleScript(prefix: string): string {
  const P = JSON.stringify(prefix);
  return `(() => { try {
    var P = ${P};
    if (!P) return;
    if (window.__mlionixPopupTitlePrefix === P) return;
    window.__mlionixPopupTitlePrefix = P;
    var apply = function() {
      try {
        var t = document.title || "";
        if (!t.trim()) return;
        if (t.indexOf(P) !== 0) document.title = P + t;
      } catch (e) {}
    };
    apply();
    var obs = new MutationObserver(apply);
    var root = document.querySelector("title") || document.head || document.documentElement;
    if (root) obs.observe(root, { subtree: true, childList: true, characterData: true });
    if (document.readyState === "loading") {
      document.addEventListener("DOMContentLoaded", apply, { once: true });
    }
    setInterval(apply, 800);
  } catch (e) {} })();`;
}

function maximizedBorder({ left = 0, top = 0 }: BrowserBounds): number {
  const insets = [-left, -top].filter((inset) => inset > 0 && inset <= 16);
  return insets.length ? Math.min(...insets) : 0;
}

/**
 * Computes consistent vertical popup bounds anchored to the top-right corner
 * of the profile's main browser window, clamped inside the monitor work area
 * so bottom-row popups never overflow off-screen and leftmost narrow windows
 * never push popups past the left edge.
 */
export function computeTopRightPopupBounds(
  mainBounds: BrowserBounds | null | undefined,
  spec: PopupBoundsSpec = {},
  workArea?: WorkAreaBounds | null,
): { left?: number; top?: number; width: number; height: number; windowState: "normal" } {
  const targetW = spec.width ?? DEFAULT_POPUP_WIDTH;
  const desiredH = spec.height ?? DEFAULT_POPUP_HEIGHT;
  const marginRight = spec.marginRight ?? DEFAULT_POPUP_MARGIN_RIGHT;
  const marginTop = spec.marginTop ?? DEFAULT_POPUP_MARGIN_TOP;

  if (
    !mainBounds ||
    mainBounds.left === undefined ||
    mainBounds.top === undefined ||
    mainBounds.width === undefined ||
    mainBounds.height === undefined ||
    mainBounds.width <= 0 ||
    mainBounds.height <= 0
  ) {
    return { width: targetW, height: desiredH, windowState: "normal" };
  }

  const maximized = mainBounds.windowState === "maximized";
  const border = maximized ? maximizedBorder(mainBounds) : 0;
  const visLeft = mainBounds.left + border;
  const visTop = mainBounds.top + border;
  const visW = Math.max(100, mainBounds.width - 2 * border);
  const visH = Math.max(100, mainBounds.height - 2 * border);

  const hasWorkArea =
    !!workArea &&
    Number.isFinite(workArea.left) &&
    Number.isFinite(workArea.top) &&
    Number.isFinite(workArea.right) &&
    Number.isFinite(workArea.bottom) &&
    workArea.right > workArea.left &&
    workArea.bottom > workArea.top;

  let width = targetW;
  let height = Math.min(desiredH, Math.max(DEFAULT_POPUP_MIN_HEIGHT, visH - marginTop * 2));
  if (hasWorkArea) {
    const workW = Math.max(200, workArea!.right - workArea!.left);
    const workH = Math.max(200, workArea!.bottom - workArea!.top);
    width = Math.min(width, workW);
    height = Math.min(height, workH);
  }

  const rawLeft = visLeft + visW - width - marginRight;
  let left = visW >= width + marginRight
    ? Math.max(visLeft, rawLeft)
    : Math.max(visLeft, visLeft + visW - width);
  let top = visTop + marginTop;

  if (hasWorkArea) {
    const maxLeft = Math.max(workArea!.left, workArea!.right - width);
    const maxTop = Math.max(workArea!.top, workArea!.bottom - height);
    left = Math.min(Math.max(workArea!.left, rawLeft), maxLeft);
    top = Math.min(Math.max(workArea!.top, top), maxTop);
  }

  return {
    left: Math.round(left),
    top: Math.round(top),
    width: Math.round(width),
    height: Math.round(height),
    windowState: "normal",
  };
}

/**
 * Builds a Chromium `Default/Preferences` -> `browser.window_placement_popup` object
 * anchored to the top-right corner of the profile's remembered main window bounds
 * so newly created extension popups start at the right size with minimal/no flash.
 */
export function buildSeededPopupPlacement(
  mainPlacement: Record<string, any> | null | undefined,
  spec: PopupBoundsSpec = {},
): Record<string, any> {
  let mainBounds: BrowserBounds | null = null;
  if (
    mainPlacement &&
    typeof mainPlacement.left === "number" &&
    typeof mainPlacement.top === "number" &&
    typeof mainPlacement.right === "number" &&
    typeof mainPlacement.bottom === "number"
  ) {
    mainBounds = {
      left: mainPlacement.left,
      top: mainPlacement.top,
      width: mainPlacement.right - mainPlacement.left,
      height: mainPlacement.bottom - mainPlacement.top,
      windowState: mainPlacement.maximized ? "maximized" : "normal",
    };
  }
  const hasSeedWorkArea =
    typeof mainPlacement?.work_area_left === "number" &&
    typeof mainPlacement?.work_area_top === "number" &&
    typeof mainPlacement?.work_area_right === "number" &&
    typeof mainPlacement?.work_area_bottom === "number" &&
    mainPlacement.work_area_right > mainPlacement.work_area_left &&
    mainPlacement.work_area_bottom > mainPlacement.work_area_top;
  const seedWorkArea: WorkAreaBounds | null = hasSeedWorkArea
    ? {
        left: mainPlacement!.work_area_left,
        top: mainPlacement!.work_area_top,
        right: mainPlacement!.work_area_right,
        bottom: mainPlacement!.work_area_bottom,
      }
    : null;
  const desired = computeTopRightPopupBounds(mainBounds, spec, seedWorkArea);
  const left = desired.left ?? 100;
  const top = desired.top ?? 60;
  const workLeft = typeof mainPlacement?.work_area_left === "number" ? mainPlacement.work_area_left : 0;
  const workTop = typeof mainPlacement?.work_area_top === "number" ? mainPlacement.work_area_top : 0;
  const workRight = typeof mainPlacement?.work_area_right === "number" ? mainPlacement.work_area_right : Math.max(1920, left + desired.width);
  const workBottom = typeof mainPlacement?.work_area_bottom === "number" ? mainPlacement.work_area_bottom : Math.max(1040, top + desired.height);
  return {
    left,
    top,
    right: left + desired.width,
    bottom: top + desired.height,
    maximized: false,
    work_area_left: workLeft,
    work_area_top: workTop,
    work_area_right: workRight,
    work_area_bottom: workBottom,
  };
}

const WALLET_STORAGE_MARKERS = [
  "KeyringController",
  "keyring",
  "vault",
  "mnemonic",
  "walletList",
  "encryptedVault",
  "seedPhrase",
  "privateKey",
];

/**
 * Detects whether a Chromium profile already has persisted wallet extension storage
 * (i.e. a wallet has been imported/created) by checking `Default/Local Extension Settings`
 * and `Default/IndexedDB/chrome-extension_*`. Never logs or decrypts any contents.
 */
export function hasInitializedWalletExtensionStorage(userDataDir: string): boolean {
  try {
    const defDir = join(userDataDir, "Default");
    if (!existsSync(defDir)) return false;

    const candidateDirs: string[] = [];
    const lesDir = join(defDir, "Local Extension Settings");
    if (existsSync(lesDir)) {
      for (const entry of readdirSync(lesDir, { withFileTypes: true })) {
        if (entry.isDirectory()) candidateDirs.push(join(lesDir, entry.name));
      }
    }
    const idbDir = join(defDir, "IndexedDB");
    if (existsSync(idbDir)) {
      for (const entry of readdirSync(idbDir, { withFileTypes: true })) {
        if (entry.isDirectory() && entry.name.startsWith("chrome-extension_")) {
          candidateDirs.push(join(idbDir, entry.name));
        }
      }
    }

    for (const dir of candidateDirs) {
      let dataBytes = 0;
      let files: string[];
      try {
        files = readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of files) {
        if (!name.endsWith(".ldb") && !name.endsWith(".log")) continue;
        const full = join(dir, name);
        let st;
        try {
          st = statSync(full);
        } catch {
          continue;
        }
        if (!st.isFile() || st.size <= 0) continue;
        dataBytes += st.size;
        // Scan up to 256 KB per file for standard wallet keyring/vault keys.
        try {
          const buf = readFileSync(full);
          const slice = buf.length > 262_144 ? buf.subarray(0, 262_144) : buf;
          const text = slice.toString("latin1");
          for (const marker of WALLET_STORAGE_MARKERS) {
            if (text.includes(marker)) return true;
          }
        } catch {
          /* ignore locked/unreadable file */
        }
      }
      // Fallback: substantial persisted extension DB (>= 48 KB) indicates an initialized extension.
      if (dataBytes >= 49_152) return true;
    }
  } catch {
    /* best-effort */
  }
  return false;
}

/**
 * Matches extension `onInstalled` welcome / onboarding tabs that open automatically
 * on browser startup (e.g. "Welcome to OKX Wallet" + OKX onboarding extension tab).
 */
export function isExtensionStartupWelcomeTab(url: string, title: string): boolean {
  const u = (url || "").trim().toLowerCase();
  const t = (title || "").trim().toLowerCase();

  if (t.startsWith("welcome to okx wallet")) return true;

  if (
    (u.includes("okx.com/web3") || u.includes("web3.okx.com")) &&
    (u.includes("welcome") || u.includes("download") || u.includes("extension") || u.includes("utm_") || t.includes("welcome"))
  ) {
    return true;
  }

  if (
    u.includes("metamask.io/welcome") ||
    u.includes("phantom.app/welcome") ||
    u.includes("rabby.io/welcome")
  ) {
    return true;
  }

  if (u.startsWith("chrome-extension://")) {
    const afterHost = u.slice("chrome-extension://".length);
    const slash = afterHost.indexOf("/");
    const pathAndQuery = slash >= 0 ? afterHost.slice(slash + 1) : "";
    if (
      pathAndQuery.includes("home.html") ||
      pathAndQuery.includes("onboarding") ||
      pathAndQuery.includes("welcome") ||
      pathAndQuery.includes("initialize") ||
      pathAndQuery.includes("notification.html") ||
      pathAndQuery.startsWith("index.html")
    ) {
      return true;
    }
  }

  return false;
}

interface TrackedTarget {
  targetId: string;
  type: string;
  url: string;
  title: string;
}

function isExtensionPageUrl(url: string | undefined): boolean {
  return typeof url === "string" && url.startsWith("chrome-extension://");
}

/**
 * Watches a Chromium browser CDP WebSocket for standalone `chrome-extension://`
 * popup windows and automatically normalizes their size, top-right placement,
 * and `<displayNo> | ` title prefix. Uses pre-cached main window ID & bounds so
 * popup resizing fires in a single CDP round-trip with minimal visual flash.
 */
export function watchExtensionPopups(
  ws: string,
  opts: ExtensionPopupWatcherOptions = {},
): { stop(): void } {
  const Socket = opts.WebSocket ?? WebSocket;
  const socket = new Socket(ws);
  const prefix = buildPopupTitlePrefix(opts.displayNo);
  const settleRecheckMs = opts.settleRecheckMs ?? 250;
  const mainBoundsRefreshMs = opts.mainBoundsRefreshMs ?? 1_500;
  const suppressStartupWelcomeTabs = opts.suppressStartupWelcomeTabs ?? false;
  const startupWelcomeDeadline = suppressStartupWelcomeTabs
    ? Date.now() + (opts.startupWelcomeWindowMs ?? DEFAULT_STARTUP_WELCOME_WINDOW_MS)
    : 0;

  const pending = new Map<number, (result: any) => void>();
  const targets = new Map<string, TrackedTarget>();
  const handledWindows = new Set<number>();
  const closingWelcomeTargets = new Set<string>();
  const prefixedTargets = new Map<string, string>(); // targetId -> last url prefixed
  const timers = new Set<ReturnType<typeof setTimeout>>();

  let nextId = 1;
  let closed = false;
  let cachedMainWindowId: number | null = null;
  let cachedMainBounds: BrowserBounds | null = null;
  let mainRefreshTimer: ReturnType<typeof setInterval> | null = null;

  const send = (method: string, params: Record<string, unknown> = {}, sessionId?: string) =>
    new Promise<any>((resolve) => {
      if (closed || (typeof socket.readyState === "number" && socket.readyState !== 1)) {
        return resolve(undefined);
      }
      const id = nextId++;
      pending.set(id, resolve);
      const payload: Record<string, unknown> = { id, method, params };
      if (sessionId) payload.sessionId = sessionId;
      try {
        socket.send(JSON.stringify(payload));
      } catch {
        pending.delete(id);
        resolve(undefined);
      }
    });

  const schedule = (fn: () => void, ms: number) => {
    if (closed) return;
    const t = setTimeout(() => {
      timers.delete(t);
      if (!closed) fn();
    }, ms);
    timers.add(t);
  };

  const stop = () => {
    if (closed) return;
    closed = true;
    if (mainRefreshTimer) {
      clearInterval(mainRefreshTimer);
      mainRefreshTimer = null;
    }
    for (const t of timers) clearTimeout(t);
    timers.clear();
    for (const resolve of pending.values()) resolve(undefined);
    pending.clear();
    try { socket.close(); } catch {}
    opts.onClose?.();
  };

  const refreshMainWindowCache = async (preferredTargetId?: string): Promise<number | null> => {
    if (closed) return cachedMainWindowId;
    if (preferredTargetId) {
      const res = await send("Browser.getWindowForTarget", { targetId: preferredTargetId });
      if (typeof res?.windowId === "number") {
        cachedMainWindowId = res.windowId;
        if (res.bounds) cachedMainBounds = res.bounds as BrowserBounds;
        return cachedMainWindowId;
      }
    }
    if (cachedMainWindowId !== null) {
      const bRes = await send("Browser.getWindowBounds", { windowId: cachedMainWindowId });
      if (bRes?.bounds) {
        cachedMainBounds = bRes.bounds as BrowserBounds;
        return cachedMainWindowId;
      }
      cachedMainWindowId = null;
    }
    for (const t of targets.values()) {
      if (t.type !== "page" || isExtensionPageUrl(t.url)) continue;
      if (isExtensionStartupWelcomeTab(t.url, t.title)) continue;
      const res = await send("Browser.getWindowForTarget", { targetId: t.targetId });
      if (typeof res?.windowId === "number") {
        cachedMainWindowId = res.windowId;
        if (res.bounds) cachedMainBounds = res.bounds as BrowserBounds;
        return cachedMainWindowId;
      }
    }
    return cachedMainWindowId;
  };

  const applyTitlePrefix = async (targetId: string, url: string) => {
    if (!prefix || closed) return;
    if (prefixedTargets.get(targetId) === url) return;
    prefixedTargets.set(targetId, url);
    const attached = await send("Target.attachToTarget", { targetId, flatten: true });
    const sessionId = typeof attached?.sessionId === "string" ? attached.sessionId : "";
    if (!sessionId) {
      prefixedTargets.delete(targetId);
      return;
    }
    try {
      await send(
        "Runtime.evaluate",
        { expression: buildPopupTitleScript(prefix), returnByValue: false },
        sessionId,
      );
    } finally {
      await send("Target.detachFromTarget", { sessionId });
    }
  };

  const resolveWorkArea = (bounds: BrowserBounds | null | undefined): WorkAreaBounds | null => {
    if (!bounds || !opts.getWorkArea) return null;
    try { return opts.getWorkArea(bounds); } catch { return null; }
  };

  const applyPopupBoundsFast = async (windowId: number, initialPopupBounds?: BrowserBounds) => {
    if (closed || handledWindows.has(windowId)) return;
    handledWindows.add(windowId);

    // Fast path: immediately resize using pre-cached mainBounds (0 extra round-trips!).
    const desiredImmediate = computeTopRightPopupBounds(cachedMainBounds, opts.popupSpec, resolveWorkArea(cachedMainBounds));
    if (initialPopupBounds?.windowState === "maximized") {
      await send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
    }
    await send("Browser.setWindowBounds", { windowId, bounds: desiredImmediate });

    // Background accuracy check: refresh live mainBounds once in case user dragged the main window recently.
    const liveMainId = await refreshMainWindowCache();
    if (closed) return;
    const liveBounds = liveMainId !== null ? cachedMainBounds : null;
    const desiredLive = computeTopRightPopupBounds(
      liveBounds,
      opts.popupSpec,
      resolveWorkArea(liveBounds),
    );
    if (
      desiredLive.left !== desiredImmediate.left ||
      desiredLive.top !== desiredImmediate.top ||
      desiredLive.width !== desiredImmediate.width ||
      desiredLive.height !== desiredImmediate.height
    ) {
      await send("Browser.setWindowBounds", { windowId, bounds: desiredLive });
    }

    // One gentle follow-up check in case the extension itself calls chrome.windows.update right after mount.
    if (settleRecheckMs > 0) {
      schedule(() => {
        void (async () => {
          if (closed) return;
          const after = (await send("Browser.getWindowBounds", { windowId }))?.bounds as BrowserBounds | undefined;
          if (closed || !after) return;
          const widthDrift = Math.abs((after.width ?? 0) - desiredLive.width);
          const heightDrift = Math.abs((after.height ?? 0) - desiredLive.height);
          const leftDrift = desiredLive.left !== undefined ? Math.abs((after.left ?? 0) - desiredLive.left) : 0;
          const topDrift = desiredLive.top !== undefined ? Math.abs((after.top ?? 0) - desiredLive.top) : 0;
          if (after.windowState === "maximized" || widthDrift > 20 || heightDrift > 40 || leftDrift > 24 || topDrift > 24) {
            if (after.windowState === "maximized") {
              await send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
            }
            await send("Browser.setWindowBounds", { windowId, bounds: desiredLive });
          }
        })().catch(() => {});
      }, settleRecheckMs);
    }
  };

  const trySuppressStartupWelcomeTab = async (entry: TrackedTarget): Promise<boolean> => {
    if (!suppressStartupWelcomeTabs || Date.now() > startupWelcomeDeadline) return false;
    if (entry.type !== "page") return false;
    if (!isExtensionStartupWelcomeTab(entry.url, entry.title)) return false;
    if (closingWelcomeTargets.has(entry.targetId)) return true;

    // For chrome-extension:// tabs, only close if living inside the main browser window (never close standalone popups).
    if (isExtensionPageUrl(entry.url)) {
      const winRes = await send("Browser.getWindowForTarget", { targetId: entry.targetId });
      if (closed || typeof winRes?.windowId !== "number") return false;
      const mainId = cachedMainWindowId ?? (await refreshMainWindowCache());
      if (mainId !== null && winRes.windowId !== mainId) return false;
    }

    closingWelcomeTargets.add(entry.targetId);

    // Safety guard: ensure at least 1 normal tab remains so closing welcome tabs never exits the browser.
    let remainingNormalTabs = 0;
    for (const other of targets.values()) {
      if (other.targetId === entry.targetId || other.type !== "page") continue;
      if (closingWelcomeTargets.has(other.targetId)) continue;
      if (isExtensionStartupWelcomeTab(other.url, other.title)) continue;
      remainingNormalTabs++;
    }
    if (remainingNormalTabs === 0) {
      await send("Target.createTarget", { url: "about:blank" });
    }
    await send("Target.closeTarget", { targetId: entry.targetId });
    opts.log?.(`auto-closed startup extension welcome tab: ${entry.title || entry.url}`);
    return true;
  };

  const inspectExtensionTarget = async (targetId: string) => {
    if (closed) return;
    const t = targets.get(targetId);
    if (!t || t.type !== "page" || !isExtensionPageUrl(t.url)) return;

    // Single CDP call returns BOTH windowId and initial bounds!
    const winRes = await send("Browser.getWindowForTarget", { targetId });
    if (closed || typeof winRes?.windowId !== "number") return;
    const windowId: number = winRes.windowId;

    const mainWindowId = cachedMainWindowId ?? (await refreshMainWindowCache());
    if (closed) return;

    // If inside the main browser window: check startup welcome-tab suppression, never resize as popup.
    if (mainWindowId !== null && windowId === mainWindowId) {
      await trySuppressStartupWelcomeTab(t);
      return;
    }

    await Promise.all([
      applyPopupBoundsFast(windowId, winRes.bounds as BrowserBounds | undefined),
      applyTitlePrefix(targetId, t.url),
    ]);
  };

  socket.onopen = () => {
    void send("Target.setDiscoverTargets", { discover: true }).catch(() => {});
    if (mainBoundsRefreshMs > 0) {
      mainRefreshTimer = setInterval(() => {
        if (!closed && cachedMainWindowId !== null) {
          void refreshMainWindowCache().catch(() => {});
        }
      }, mainBoundsRefreshMs);
    }
  };

  socket.onmessage = (event) => {
    let msg: any;
    try { msg = JSON.parse(String(event.data)); } catch { return; }

    if (msg?.id !== undefined) {
      const resolve = pending.get(msg.id);
      if (!resolve) return;
      pending.delete(msg.id);
      resolve(msg.error ? undefined : msg.result);
      return;
    }

    const method = msg?.method;
    const params = msg?.params;
    if (method === "Target.targetCreated" || method === "Target.targetInfoChanged") {
      const info = params?.targetInfo;
      if (!info?.targetId) return;
      const entry: TrackedTarget = {
        targetId: String(info.targetId),
        type: String(info.type ?? ""),
        url: String(info.url ?? ""),
        title: String(info.title ?? ""),
      };
      targets.set(entry.targetId, entry);

      if (entry.type === "page") {
        if (isExtensionPageUrl(entry.url)) {
          void inspectExtensionTarget(entry.targetId).catch(() => {});
        } else if (suppressStartupWelcomeTabs && Date.now() <= startupWelcomeDeadline && isExtensionStartupWelcomeTab(entry.url, entry.title)) {
          void trySuppressStartupWelcomeTab(entry).catch(() => {});
        } else if (cachedMainWindowId === null) {
          void refreshMainWindowCache(entry.targetId).catch(() => {});
        }
      }
    } else if (method === "Target.targetDestroyed") {
      const targetId = params?.targetId ? String(params.targetId) : "";
      if (targetId) {
        targets.delete(targetId);
        prefixedTargets.delete(targetId);
        closingWelcomeTargets.delete(targetId);
      }
    }
  };

  socket.onclose = stop;
  socket.onerror = stop;
  return { stop };
}
