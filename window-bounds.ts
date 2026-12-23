/**
 * F7: Three-Layer Per-Profile Browser Window Position & Size Memory.
 *
 * Layer 1: Reads & writes Chromium's own `<userDataDir>/Default/Preferences`
 *          (`browser.window_placement`) so native OS window closes (`X` button)
 *          that flush Preferences at exit are never lost or overwritten by `0,0`.
 * Layer 2: Restores bounds over browser-level CDP (`Browser.setWindowBounds`)
 *          immediately on startup (and after `--restore-last-session`), and
 *          continuously watches window movements every 500ms.
 * Layer 3: Harvests final bounds on both MlioNix `stop()` and native window
 *          close (`onBrowserClosed` / orphan reconciliation), with multi-monitor
 *          visibility fallback if a secondary monitor was unplugged.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { StoredWindowBounds } from "./types.ts";

export interface ScreenVirtualBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface MonitorWorkArea {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Check whether `bounds` is reasonably visible within `screen` (at least 120x80 px
 * inside the virtual desktop so a disconnected secondary monitor falls back cleanly).
 */
export function isWindowBoundsVisible(
  bounds: StoredWindowBounds,
  screen: ScreenVirtualBounds | null,
): boolean {
  if (!Number.isFinite(bounds.left) || !Number.isFinite(bounds.top)) return false;
  if (!Number.isFinite(bounds.width) || !Number.isFinite(bounds.height)) return false;
  if (bounds.width < 200 || bounds.height < 200) return false;
  if (!screen || screen.width <= 0 || screen.height <= 0) {
    return bounds.left > -10_000 && bounds.left < 20_000 && bounds.top > -10_000 && bounds.top < 20_000;
  }
  const overlapLeft = Math.max(bounds.left, screen.left);
  const overlapTop = Math.max(bounds.top, screen.top);
  const overlapRight = Math.min(bounds.left + bounds.width, screen.left + screen.width);
  const overlapBottom = Math.min(bounds.top + bounds.height, screen.top + screen.height);
  return overlapRight - overlapLeft >= 120 && overlapBottom - overlapTop >= 80;
}

/**
 * Query Windows virtual desktop bounds across all active monitors via bun:ffi user32.dll.
 * Scales by `hostScale` when the sidecar process is DPI-unaware so high-DPI monitors
 * (e.g. 4K/5K at 125% or 150%) never clip valid bottom/right coordinates.
 */
export function queryHostVirtualScreen(hostScale = 1): ScreenVirtualBounds | null {
  if (process.platform !== "win32") return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { dlopen, FFIType } = require("bun:ffi");
    const user32 = dlopen("user32.dll", {
      GetSystemMetrics: { args: [FFIType.i32], returns: FFIType.i32 },
    });
    const left = user32.symbols.GetSystemMetrics(76) as number; // SM_XVIRTUALSCREEN
    const top = user32.symbols.GetSystemMetrics(77) as number; // SM_YVIRTUALSCREEN
    const width = user32.symbols.GetSystemMetrics(78) as number; // SM_CXVIRTUALSCREEN
    const height = user32.symbols.GetSystemMetrics(79) as number; // SM_CYVIRTUALSCREEN
    user32.close();
    if (width > 0 && height > 0) {
      const scale = Number.isFinite(hostScale) && hostScale > 1 ? hostScale : 1;
      return {
        left: Math.min(left, Math.round(left * scale)),
        top: Math.min(top, Math.round(top * scale)),
        width: Math.round(width * scale),
        height: Math.round(height * scale),
      };
    }
  } catch {}
  return null;
}

/**
 * Query the Windows monitor work area (excluding taskbar) containing `rect`,
 * returned in Chromium DIP coordinates matching `Browser.getWindowBounds` / `setWindowBounds`.
 */
export function queryMonitorWorkAreaForRect(
  rect: { left?: number; top?: number; width?: number; height?: number } | null | undefined,
  deviceScale = 1,
): MonitorWorkArea | null {
  if (process.platform !== "win32") return null;
  if (
    !rect ||
    typeof rect.left !== "number" || !Number.isFinite(rect.left) ||
    typeof rect.top !== "number" || !Number.isFinite(rect.top) ||
    typeof rect.width !== "number" || !Number.isFinite(rect.width) || rect.width <= 0 ||
    typeof rect.height !== "number" || !Number.isFinite(rect.height) || rect.height <= 0
  ) {
    return null;
  }
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const { dlopen, FFIType, ptr } = require("bun:ffi");
    const user32 = dlopen("user32.dll", {
      MonitorFromRect: { args: [FFIType.ptr, FFIType.u32], returns: FFIType.ptr },
      GetMonitorInfoW: { args: [FFIType.ptr, FFIType.ptr], returns: FFIType.i32 },
      GetThreadDpiAwarenessContext: { args: [], returns: FFIType.ptr },
      GetAwarenessFromDpiAwarenessContext: { args: [FFIType.ptr], returns: FFIType.i32 },
    });
    try {
      const ctx = user32.symbols.GetThreadDpiAwarenessContext();
      const awareness = ctx ? (user32.symbols.GetAwarenessFromDpiAwarenessContext(ctx) as number) : 0;
      const isDpiAware = awareness === 1 || awareness === 2;
      const scale = isDpiAware && Number.isFinite(deviceScale) && deviceScale > 0 ? deviceScale : 1;

      const rcBuf = new Int32Array([
        Math.round(rect.left * scale),
        Math.round(rect.top * scale),
        Math.round((rect.left + rect.width) * scale),
        Math.round((rect.top + rect.height) * scale),
      ]);
      const hMon = user32.symbols.MonitorFromRect(ptr(rcBuf), 2 /* MONITOR_DEFAULTTONEAREST */);
      if (!hMon) return null;

      const miBuf = new Int32Array(10); // sizeof(MONITORINFO) = 40 bytes
      miBuf[0] = 40;
      const ok = user32.symbols.GetMonitorInfoW(hMon, ptr(miBuf)) as number;
      if (!ok) return null;

      // rcWork is at int32 indices 5..8 (left, top, right, bottom)
      const left = Math.round(miBuf[5]! / scale);
      const top = Math.round(miBuf[6]! / scale);
      const right = Math.round(miBuf[7]! / scale);
      const bottom = Math.round(miBuf[8]! / scale);
      if (right > left && bottom > top) {
        return { left, top, right, bottom };
      }
    } finally {
      user32.close();
    }
  } catch {}
  return null;
}

/**
 * Read saved window placement from Chromium's `<userDataDir>/Default/Preferences`.
 * browser window via the native OS `X` button, even if closed within milliseconds.
 */
export function readChromiumPrefsWindowBounds(userDataDir: string): StoredWindowBounds | null {
  if (!userDataDir) return null;
  const prefPath = join(userDataDir, "Default", "Preferences");
  if (!existsSync(prefPath)) return null;
  try {
    const parsed = JSON.parse(readFileSync(prefPath, "utf8")) as {
      browser?: {
        window_placement?: {
          left?: number;
          top?: number;
          right?: number;
          bottom?: number;
          maximized?: boolean;
        };
      };
    };
    const wp = parsed?.browser?.window_placement;
    if (!wp) return null;
    const { left, top, right, bottom, maximized } = wp;
    if (
      typeof left !== "number" || !Number.isFinite(left) ||
      typeof top !== "number" || !Number.isFinite(top) ||
      typeof right !== "number" || !Number.isFinite(right) ||
      typeof bottom !== "number" || !Number.isFinite(bottom)
    ) {
      return null;
    }
    const width = Math.round(right - left);
    const height = Math.round(bottom - top);
    if (width < 200 || height < 200) return null;
    return {
      left: Math.round(left),
      top: Math.round(top),
      width,
      height,
      windowState: maximized === true ? "maximized" : "normal",
    };
  } catch {
    return null;
  }
}

/**
 * Sync `bounds` into Chromium's `<userDataDir>/Default/Preferences` before spawning
 * so `--restore-last-session` and Chromium's native frame initializer agree on the
 * exact remembered position from the very first frame.
 */
export function writeChromiumPrefsWindowBounds(userDataDir: string, bounds: StoredWindowBounds): void {
  if (!userDataDir) return;
  const defaultDir = join(userDataDir, "Default");
  const prefPath = join(defaultDir, "Preferences");
  if (!existsSync(prefPath)) return;
  const tmpPath = `${prefPath}.${process.pid}.wb.tmp`;
  try {
    const raw = readFileSync(prefPath, "utf8");
    const parsed = JSON.parse(raw) as Record<string, any>;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return;
    if (!parsed.browser || typeof parsed.browser !== "object" || Array.isArray(parsed.browser)) {
      parsed.browser = {};
    }
    const prevWp = parsed.browser.window_placement && typeof parsed.browser.window_placement === "object"
      ? parsed.browser.window_placement
      : {};
    parsed.browser.window_placement = {
      work_area_left: 0,
      work_area_top: 0,
      work_area_right: Math.max(1920, bounds.left + bounds.width + 100),
      work_area_bottom: Math.max(1080, bounds.top + bounds.height + 100),
      ...prevWp,
      left: Math.round(bounds.left),
      top: Math.round(bounds.top),
      right: Math.round(bounds.left + bounds.width),
      bottom: Math.round(bounds.top + bounds.height),
      maximized: bounds.windowState === "maximized",
    };
    mkdirSync(defaultDir, { recursive: true });
    writeFileSync(tmpPath, JSON.stringify(parsed), "utf8");
    renameSync(tmpPath, prefPath);
  } catch {
    try { rmSync(tmpPath, { force: true }); } catch {}
  }
}

/** Normalize raw CDP Browser.getWindowBounds result into a clean StoredWindowBounds, or null if minimized/fullscreen. */
export function normalizeCdpWindowBounds(raw: {
  left?: number;
  top?: number;
  width?: number;
  height?: number;
  windowState?: string;
} | null | undefined): StoredWindowBounds | null {
  if (!raw) return null;
  if (raw.windowState === "minimized" || raw.windowState === "fullscreen") return null;
  if (
    typeof raw.left !== "number" || !Number.isFinite(raw.left) ||
    typeof raw.top !== "number" || !Number.isFinite(raw.top) ||
    typeof raw.width !== "number" || !Number.isFinite(raw.width) || raw.width < 200 ||
    typeof raw.height !== "number" || !Number.isFinite(raw.height) || raw.height < 200
  ) {
    return null;
  }
  const maximized = raw.windowState === "maximized";
  const inset = maximized && raw.left < 0 && raw.left >= -16 && raw.top < 0 && raw.top >= -16
    ? Math.min(-raw.left, -raw.top)
    : 0;
  return {
    left: Math.round(raw.left + inset),
    top: Math.round(raw.top + inset),
    width: Math.round(raw.width - inset * 2),
    height: Math.round(raw.height - inset * 2),
    windowState: maximized ? "maximized" : "normal",
  };
}

/** One-shot CDP call helper over browser-level WebSocket. */
async function withCdpSocket<T>(
  wsUrl: string,
  fn: (send: (method: string, params?: Record<string, unknown>) => Promise<any>) => Promise<T>,
  timeoutMs = 2_500,
  SocketImpl: typeof WebSocket = WebSocket,
): Promise<T | null> {
  return new Promise<T | null>((resolve) => {
    let settled = false;
    let socket: WebSocket | undefined;
    const pending = new Map<number, (res: any) => void>();
    let nextId = 1;

    const finish = (val: T | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      for (const r of pending.values()) r(undefined);
      pending.clear();
      try { socket?.close(); } catch {}
      resolve(val);
    };

    const timer = setTimeout(() => finish(null), timeoutMs);
    try {
      socket = new SocketImpl(wsUrl);
    } catch {
      finish(null);
      return;
    }

    const send = (method: string, params: Record<string, unknown> = {}) =>
      new Promise<any>((res) => {
        if (settled || !socket || socket.readyState !== 1) return res(undefined);
        const id = nextId++;
        pending.set(id, res);
        try {
          socket.send(JSON.stringify({ id, method, params }));
        } catch {
          pending.delete(id);
          res(undefined);
        }
      });

    socket.addEventListener("open", () => {
      fn(send).then(finish, () => finish(null));
    });
    socket.addEventListener("message", (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        const cb = msg?.id !== undefined ? pending.get(msg.id) : undefined;
        if (cb) {
          pending.delete(msg.id);
          cb(msg.error ? undefined : msg.result);
        }
      } catch {}
    });
    socket.addEventListener("error", () => finish(null));
    socket.addEventListener("close", () => finish(null));
  });
}

/** Read the primary browser window's current bounds over CDP. */
export async function captureCdpWindowBounds(
  wsUrl: string,
  SocketImpl: typeof WebSocket = WebSocket,
): Promise<StoredWindowBounds | null> {
  return withCdpSocket(wsUrl, async (send) => {
    const targets = (await send("Target.getTargets"))?.targetInfos ?? [];
    const page = targets.find((t: any) => t.type === "page");
    if (!page?.targetId) return null;
    const win = await send("Browser.getWindowForTarget", { targetId: page.targetId });
    if (typeof win?.windowId !== "number") return null;
    const got = await send("Browser.getWindowBounds", { windowId: win.windowId });
    return normalizeCdpWindowBounds(got?.bounds);
  }, 2_000, SocketImpl);
}

/** Restore a primary browser window's bounds over CDP (waits briefly if page target is still opening). */
export async function restoreCdpWindowBounds(
  wsUrl: string,
  bounds: StoredWindowBounds,
  maxScreen?: { width: number; height: number },
  SocketImpl: typeof WebSocket = WebSocket,
): Promise<boolean> {
  const width = maxScreen ? Math.min(bounds.width, maxScreen.width) : bounds.width;
  const height = maxScreen ? Math.min(bounds.height, maxScreen.height) : bounds.height;
  const res = await withCdpSocket(wsUrl, async (send) => {
    let page: any = null;
    for (let attempt = 0; attempt < 10; attempt++) {
      const targets = (await send("Target.getTargets"))?.targetInfos ?? [];
      page = targets.find((t: any) => t.type === "page");
      if (page?.targetId) break;
      await new Promise((r) => setTimeout(r, 80));
    }
    if (!page?.targetId) return false;
    const win = await send("Browser.getWindowForTarget", { targetId: page.targetId });
    if (typeof win?.windowId !== "number") return false;
    const windowId = win.windowId;
    const cur = (await send("Browser.getWindowBounds", { windowId }))?.bounds;
    const wasMinimized = cur?.windowState === "minimized";
    if (!wasMinimized) {
      await send("Browser.setWindowBounds", { windowId, bounds: { windowState: "normal" } });
      await send("Browser.setWindowBounds", {
        windowId,
        bounds: { left: bounds.left, top: bounds.top, width, height, windowState: "normal" },
      });
      if (bounds.windowState === "maximized") {
        await send("Browser.setWindowBounds", { windowId, bounds: { windowState: "maximized" } });
      }
    }
    return true;
  }, 3_000, SocketImpl);
  return res === true;
}

/**
 * Continuously watch a running Chromium browser's window bounds every 500ms so that
 * even if the user closes the browser via the native OS 'X' button (bypassing stop()),
 * both live movements AND post-exit Preferences window_placement are captured.
 */
export function watchBrowserWindowBounds(
  wsUrl: string,
  onSave: (bounds: StoredWindowBounds) => void,
  opts: {
    intervalMs?: number;
    WebSocket?: typeof WebSocket;
    onClose?: () => void;
    /** Optional userDataDir to harvest Chromium Default/Preferences right after native close. */
    userDataDir?: string;
  } = {},
): { stop(): void } {
  const intervalMs = opts.intervalMs ?? 500;
  const SocketImpl = opts.WebSocket ?? WebSocket;
  let socket: WebSocket | undefined;
  const pending = new Map<number, (res: any) => void>();
  let nextId = 1;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let closed = false;
  let explicitStop = false;
  let lastSavedJson = "";

  const finalizeClose = (fromSocketDisconnect: boolean) => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    for (const r of pending.values()) r(undefined);
    pending.clear();
    try { socket?.close(); } catch {}
    // When the browser closed natively (socket disconnected without explicit stop()),
    // harvest Chromium's freshly flushed Default/Preferences window_placement after 250ms.
    if (fromSocketDisconnect && !explicitStop && opts.userDataDir) {
      const dir = opts.userDataDir;
      setTimeout(() => {
        const prefBounds = readChromiumPrefsWindowBounds(dir);
        if (prefBounds) {
          try { onSave(prefBounds); } catch {}
        }
      }, 250);
    }
    opts.onClose?.();
  };

  const stop = () => {
    explicitStop = true;
    finalizeClose(false);
  };

  const send = (method: string, params: Record<string, unknown> = {}) =>
    new Promise<any>((resolve) => {
      if (closed || !socket || socket.readyState !== 1) return resolve(undefined);
      const id = nextId++;
      pending.set(id, resolve);
      try {
        socket.send(JSON.stringify({ id, method, params }));
      } catch {
        pending.delete(id);
        resolve(undefined);
      }
    });

  const tick = async () => {
    const targets = (await send("Target.getTargets"))?.targetInfos ?? [];
    if (closed) return;
    const page = targets.find((t: any) => t.type === "page");
    if (!page?.targetId) return;
    const win = await send("Browser.getWindowForTarget", { targetId: page.targetId });
    if (typeof win?.windowId !== "number" || closed) return;
    const got = await send("Browser.getWindowBounds", { windowId: win.windowId });
    if (closed) return;
    const normalized = normalizeCdpWindowBounds(got?.bounds);
    if (!normalized) return;
    const serialized = JSON.stringify(normalized);
    if (serialized !== lastSavedJson) {
      lastSavedJson = serialized;
      onSave(normalized);
    }
  };

  const loop = () => {
    if (closed) return;
    tick().catch(() => {}).finally(() => {
      if (!closed) timer = setTimeout(loop, intervalMs);
    });
  };

  try {
    socket = new SocketImpl(wsUrl);
    socket.onopen = loop;
    socket.onmessage = (event) => {
      try {
        const msg = JSON.parse(String(event.data));
        const cb = msg?.id !== undefined ? pending.get(msg.id) : undefined;
        if (cb) {
          pending.delete(msg.id);
          cb(msg.error ? undefined : msg.result);
        }
      } catch {}
    };
    socket.onclose = () => finalizeClose(true);
    socket.onerror = () => finalizeClose(true);
  } catch {
    finalizeClose(false);
  }

  return { stop };
}
