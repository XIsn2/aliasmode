/**
 * Multi-Window Synchronizer backend controller (`WindowSyncController`).
 *
 * Manages the native Windows C#/.NET sidecar (`mlio-sync-engine.exe --sidecar --parent-pid <pid>`)
 * over newline-delimited UTF-8 JSON (`stdin` / `stdout`), persists `SyncConfig` in SQLite
 * (`ui_preferences` key `"windowSyncConfig"`), resolves live Chromium launches from `ProfileStore`,
 * and reconciles hooked window rosters whenever profiles stop.
 */

import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { profileDisplayNo } from "./launcher.ts";
import { proxyHostPort } from "./proxy.ts";
import type { ProfileStore } from "./store.ts";
import type { LaunchInfo, Profile } from "./types.ts";

export const WINDOW_SYNC_PREF_KEY = "windowSyncConfig";
export const UNSUPPORTED_SYNC_PLATFORM_REASON =
  "Multi-window synchronizer is currently supported on Windows only.";

export type SyncDelayRule = "Serial" | "Random";
export type SyncSortRule = "SerialAsc" | "SerialDesc" | "LaunchOrder" | "Random";
export type SyncMasterPosition = "AlwaysFirst" | "FollowSortOrder" | "FixedIndex";
export type SyncAutoTileMode = "None" | "Uniform" | "MasterLeft" | "Cascade";
export type SyncEngineStatus = "stopped" | "running" | "paused";

export interface SyncHotkeys {
  startPause: string;
  stopSync: string;
  toggleBar: string;
  showWindows: string;
}

export interface SyncAvoidRegion {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface SyncCustomLayout {
  advanced: boolean;
  followMasterMove: boolean;
  rows: number;
  cols: number;
  allowOverflowX: boolean;
  allowOverflowY: boolean;
  gapPx: number;
  gapYPx: number;
  startX: number;
  startY: number;
  width: number;
  height: number;
}

export interface SyncReceiptEvent {
  seq: number;
  phase: "sync.before" | "sync.window.after" | "sync.after";
  eventId: string;
  kind: string;
  ts: number;
  targetCount?: number;
  delayRule?: string;
  profileId?: string;
  hwnd?: number;
  ok?: boolean;
  code?: string;
  error?: string;
  elapsedMs?: number;
  okCount?: number;
  failCount?: number;
}

export interface SyncWindowHealth {
  profileId: string;
  status: "ok" | "degraded" | "gone";
  lastCode: string;
  lastError: string | null;
  lastEventId: string;
  lastAtMs: number;
  okCount: number;
  failCount: number;
}

export type SyncLayoutMode =
  | "Uniform"
  | "Cascade"
  | "MasterLeft"
  | "Custom"
  | "UnifySize"
  | "BringAllToFront";

export type SyncBatchInputMode = "Sequential" | "Same" | "RandomNumber";

export type SyncTabAction =
  | "UnifyToMaster"
  | "CloseOther"
  | "CloseCurrent"
  | "CloseBlank"
  | "OpenSameUrl"
  | "OpenDifferentUrls";

export interface SyncConfig {
  syncKeyboard: boolean;
  syncMouseClick: boolean;
  syncMouseWheel: boolean;
  syncMouseMove: boolean;
  /** Input backend mode: "Cdp" (original MlioNix CDP-only) | "Hybrid" (A + small B: main page via Win32, extension popup/side panel/Omnibox keep CDP) | "Win32" (full MoreLogin-aligned Win32). */
  inputMode: "Cdp" | "Hybrid" | "Win32";
  /** Legacy compatibility: true unless inputMode is "Cdp". */
  useWin32Input: boolean;
  /** Merge same-direction wheel events within the timeout (MoreLogin SCROLL_MERGE_TIMEOUT). */
  enableWheelMerge: boolean;
  /** Milliseconds without further wheel input before the merged event is flushed (MoreLogin: 20). */
  wheelMergeTimeoutMs: number;
  /** Do not forward Ctrl+C / Ctrl+X to slaves (MoreLogin: shared clipboard protection). */
  suppressCtrlCX: boolean;
  /** MoreLogin scroll_combination: temporary transparent windows while serial-scrolling. */
  enableScrollCombination: boolean;
  /** A: post-wheel scroll-position calibration switch (was hard-coded on). */
  enableWheelCalibration: boolean;
  /** A: delay before reading the master scroll snapshot (was hard-coded 180ms). */
  wheelCalibrationDelayMs: number;
  /** A: minimum position difference before aligning slaves (was hard-coded 2px). */
  wheelCalibrationTolerancePx: number;
  enableClickDelay: boolean;
  clickDelayMinSec: number;
  clickDelayMaxSec: number;
  delayRule: SyncDelayRule;
  enableTypeDelay: boolean;
  typeDelayMinSec: number;
  typeDelayMaxSec: number;
  sortRule: SyncSortRule;
  autoTileOnStart: SyncAutoTileMode;
  showFloatingBar: boolean;
  masterPosition: SyncMasterPosition;
  masterFixedIndex: number;
  hotkeys: SyncHotkeys;
  avoidRegion: SyncAvoidRegion;
  customLayout: SyncCustomLayout;
  displaySelectMode?: "single" | "multiple";
  selectedDisplayIds?: string[];
  mainDisplayId?: string;
  lastLayoutMethod?: string;
}

export const DEFAULT_SYNC_HOTKEYS: Readonly<SyncHotkeys> = Object.freeze({
  startPause: "Ctrl + Alt + S",
  stopSync: "Ctrl + Alt + E",
  toggleBar: "Ctrl + Alt + H",
  showWindows: "Ctrl + Alt + V",
});

export const DEFAULT_SYNC_AVOID_REGION: Readonly<SyncAvoidRegion> = Object.freeze({
  left: 0,
  top: 0,
  width: 0,
  height: 0,
});

export const DEFAULT_SYNC_CUSTOM_LAYOUT: Readonly<SyncCustomLayout> = Object.freeze({
  advanced: false,
  followMasterMove: false,
  rows: 2,
  cols: 2,
  allowOverflowX: false,
  allowOverflowY: false,
  gapPx: 0,
  gapYPx: 0,
  startX: 0,
  startY: 0,
  width: 800,
  height: 600,
});

export const DEFAULT_SYNC_CONFIG: Readonly<SyncConfig> = Object.freeze({
  syncKeyboard: true,
  syncMouseClick: true,
  syncMouseWheel: true,
  syncMouseMove: true,
  inputMode: "Hybrid",
  useWin32Input: true,
  enableWheelMerge: true,
  wheelMergeTimeoutMs: 20,
  suppressCtrlCX: true,
  enableScrollCombination: true,
  enableWheelCalibration: false,
  wheelCalibrationDelayMs: 180,
  wheelCalibrationTolerancePx: 2.0,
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
  masterPosition: "AlwaysFirst",
  masterFixedIndex: 1,
  hotkeys: DEFAULT_SYNC_HOTKEYS,
  avoidRegion: DEFAULT_SYNC_AVOID_REGION,
  customLayout: DEFAULT_SYNC_CUSTOM_LAYOUT,
  displaySelectMode: "single",
  selectedDisplayIds: [],
  mainDisplayId: "",
  lastLayoutMethod: "",
});

function cloneSyncConfig(cfg: SyncConfig): SyncConfig {
  return {
    ...cfg,
    hotkeys: { ...cfg.hotkeys },
    avoidRegion: { ...cfg.avoidRegion },
    customLayout: { ...cfg.customLayout },
    selectedDisplayIds: Array.isArray(cfg.selectedDisplayIds) ? [...cfg.selectedDisplayIds] : [],
  };
}

export interface SyncRosterEntry {
  profileId: string;
  serialNumber: number;
  displayNo: string;
  name: string;
  pid: number;
  debugPort: number;
  fpMaxWidthDip: number;
  fpMaxHeightDip: number;
}

export interface SyncRunningProfile {
  id: string;
  serial: number;
  displayNo: string;
  name: string;
  group: string;
  engine: "chromium" | "firefox";
  syncEligible: boolean;
  aiManaged?: boolean;
  pid: number;
  debugPort: number;
  proxySummary: string;
  notes: string;
}

export interface SyncStateSnapshot {
  status: SyncEngineStatus;
  masterProfileId: string | null;
  slaveProfileIds: string[];
  activeSlaveCount: number;
  floatingBarVisible: boolean;
  config: SyncConfig;
  lastError: string | null;
}

export interface SyncStatus extends SyncStateSnapshot {
  supported: boolean;
  binaryReady: boolean;
  unsupportedReason?: string;
  runningProfiles: SyncRunningProfile[];
  lastEvent?: SyncReceiptEvent | null;
  perWindowHealth?: Record<string, SyncWindowHealth>;
}

export interface SyncStartInput {
  masterProfileId: string;
  slaveProfileIds: string[];
  config?: Partial<SyncConfig>;
}

export interface SyncLayoutInput {
  mode: SyncLayoutMode;
  profileIds?: string[];
  masterProfileId?: string;
  rows?: number;
  cols?: number;
  startX?: number;
  startY?: number;
  gapX?: number;
  gapY?: number;
}

export interface SyncBatchInputEntry {
  profileId: string;
  text: string;
}

export interface SyncBatchInputRequest {
  mode: SyncBatchInputMode;
  profileIds?: string[];
  entries?: SyncBatchInputEntry[];
  sameText?: string;
  randomMin?: number;
  randomMax?: number;
  randomDecimals?: number;
  clearFirst?: boolean;
  pressEnter?: boolean;
}

export interface SyncTabsInput {
  action: SyncTabAction;
  masterProfileId?: string;
  profileIds?: string[];
  url?: string;
  urls?: string[];
}

export class WindowSyncError extends Error {
  override readonly name = "WindowSyncError";

  constructor(
    message: string,
    readonly status: number = 400,
  ) {
    super(message);
  }
}

const SYNC_LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]"]);
const SYNC_ALLOWED_ENV_KEYS = [
  "SYSTEMROOT",
  "WINDIR",
  "COMSPEC",
  "PATHEXT",
  "PATH",
  "Path",
  "TEMP",
  "TMP",
  "APPDATA",
  "LOCALAPPDATA",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "PROGRAMDATA",
  "PROGRAMFILES",
  "PROGRAMFILES(X86)",
  "COMMONPROGRAMFILES",
  "DOTNET_ROOT",
  "DOTNET_BUNDLE_EXTRACT_BASE_DIR",
  "PROCESSOR_ARCHITECTURE",
  "NUMBER_OF_PROCESSORS",
  "OS",
  "LANG",
  "LC_ALL",
] as const;

export function assertLoopbackApiBaseUrl(raw: string): string {
  const trimmed = String(raw ?? "").trim().replace(/\/+$/, "");
  if (!trimmed) {
    throw new WindowSyncError("Synchronizer API BaseUrl must not be empty", 400);
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new WindowSyncError("Synchronizer API BaseUrl is invalid", 400);
  }
  if (parsed.protocol !== "http:" || parsed.username || parsed.password) {
    throw new WindowSyncError("Synchronizer API BaseUrl must use http:// loopback without credentials", 400);
  }
  const host = parsed.hostname.toLowerCase();
  if (!SYNC_LOOPBACK_HOSTS.has(host)) {
    throw new WindowSyncError(`Synchronizer API BaseUrl must target loopback (got ${host})`, 400);
  }
  return parsed.origin;
}

function buildSyncChildEnv(includeTestMockVars: boolean, extra?: Record<string, string>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of SYNC_ALLOWED_ENV_KEYS) {
    const val = process.env[key];
    if (typeof val === "string") env[key] = val;
  }
  if (includeTestMockVars) {
    for (const [key, val] of Object.entries(process.env)) {
      if (key.startsWith("MOCK_SYNC_") && typeof val === "string") {
        env[key] = val;
      }
    }
  }
  if (extra) {
    for (const [key, val] of Object.entries(extra)) {
      env[key] = val;
    }
  }
  return env;
}

export interface WindowSyncControllerOptions {
  store: ProfileStore;
  /** Explicit path to `mlio-sync-engine.exe` (or a mock script in tests). */
  binaryPath?: string;
  /** Optional extra arguments prepended before `--sidecar --parent-pid <pid>`. */
  binaryArgs?: string[];
  /** Injectable host OS platform for cross-platform unit tests. Defaults to `process.platform`. */
  hostPlatform?: NodeJS.Platform;
  /** Parent PID forwarded via `--parent-pid`. Defaults to `process.pid`. */
  parentPid?: number;
  /** Local API origin the standalone window calls. Defaults to this process's port. */
  apiBaseUrl?: string;
  /** Handshake timeout waiting for `{"type":"event","event":"ready"}`. Defaults to 10_000 ms. */
  readyTimeoutMs?: number;
  /** Per-command response timeout. Defaults to 15_000 ms. */
  commandTimeoutMs?: number;
  /** Auto-exit idle sidecar after this many ms while stopped (default 600_000 = 10m; 0 disables). */
  idleTimeoutMs?: number;
  log?: (msg: string) => void;
}

interface PendingSidecarRequest {
  cmd: string;
  resolve: (result: { state?: SyncStateSnapshot; data?: unknown }) => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

interface SidecarProcessHandle {
  pid: number;
  stdin: {
    write(chunk: string | Uint8Array): number | Promise<number>;
    flush?(): void | Promise<void>;
    end?(): void | Promise<void>;
  };
  stdout: ReadableStream<Uint8Array>;
  stderr: ReadableStream<Uint8Array>;
  exited: Promise<number>;
  kill(signal?: number): void;
}

interface SidecarSession {
  proc: SidecarProcessHandle;
  ready: boolean;
  closing: boolean;
  pending: Map<string, PendingSidecarRequest>;
  stderrTail: string;
  rejectReady?: (error: Error) => void;
}

interface ResolvedLiveRoster {
  runningProfiles: SyncRunningProfile[];
  allById: Map<string, SyncRunningProfile>;
  eligibleRosterById: Map<string, SyncRosterEntry>;
}

const VALID_DELAY_RULES = new Set<SyncDelayRule>(["Serial", "Random"]);
const VALID_SORT_RULES = new Set<SyncSortRule>(["SerialAsc", "SerialDesc", "LaunchOrder", "Random"]);
const VALID_MASTER_POSITIONS = new Set<SyncMasterPosition>(["AlwaysFirst", "FollowSortOrder", "FixedIndex"]);
const SYNC_EVENT_RING_MAX = 500;
const MAX_SYNC_SSE_LISTENERS = 16;
const VALID_AUTO_TILE_MODES = new Set<SyncAutoTileMode>(["None", "Uniform", "MasterLeft", "Cascade"]);
const VALID_LAYOUT_MODES = new Set<SyncLayoutMode>([
  "Uniform",
  "Cascade",
  "MasterLeft",
  "Custom",
  "UnifySize",
  "BringAllToFront",
]);
const VALID_BATCH_MODES = new Set<SyncBatchInputMode>(["Sequential", "Same", "RandomNumber"]);
const VALID_TAB_ACTIONS = new Set<SyncTabAction>([
  "UnifyToMaster",
  "CloseOther",
  "CloseCurrent",
  "CloseBlank",
  "OpenSameUrl",
  "OpenDifferentUrls",
]);

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function clampDelay(value: number, max = 60): number {
  return Math.round(Math.min(max, Math.max(0, value)) * 10_000) / 10_000;
}

/** Leniently parse persisted SQLite config JSON, falling back field-by-field to defaults. */
export function parseStoredSyncConfig(raw: string | null | undefined): SyncConfig {
  const base: SyncConfig = cloneSyncConfig(DEFAULT_SYNC_CONFIG);
  if (!raw) return base;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return base;
  }
  if (!isPlainObject(parsed)) return base;

  if (typeof parsed.syncKeyboard === "boolean") base.syncKeyboard = parsed.syncKeyboard;
  if (typeof parsed.syncMouseClick === "boolean") base.syncMouseClick = parsed.syncMouseClick;
  if (typeof parsed.syncMouseWheel === "boolean") base.syncMouseWheel = parsed.syncMouseWheel;
  if (typeof parsed.syncMouseMove === "boolean") base.syncMouseMove = parsed.syncMouseMove;
  if (parsed.inputMode === "Cdp" || parsed.inputMode === "Hybrid" || parsed.inputMode === "Win32") {
    base.inputMode = parsed.inputMode;
  } else if (typeof parsed.useWin32Input === "boolean") {
    base.inputMode = parsed.useWin32Input ? "Win32" : "Cdp";
  }
  if (typeof parsed.useWin32Input === "boolean") base.useWin32Input = parsed.useWin32Input;
  if (typeof parsed.enableWheelCalibration === "boolean") base.enableWheelCalibration = parsed.enableWheelCalibration;
  if (typeof parsed.wheelCalibrationDelayMs === "number" && Number.isFinite(parsed.wheelCalibrationDelayMs)) {
    base.wheelCalibrationDelayMs = Math.round(Math.min(2000, Math.max(30, parsed.wheelCalibrationDelayMs)));
  }
  if (typeof parsed.wheelCalibrationTolerancePx === "number" && Number.isFinite(parsed.wheelCalibrationTolerancePx)) {
    base.wheelCalibrationTolerancePx = Math.min(200, Math.max(0, parsed.wheelCalibrationTolerancePx));
  }
  if (typeof parsed.enableWheelMerge === "boolean") base.enableWheelMerge = parsed.enableWheelMerge;
  if (typeof parsed.wheelMergeTimeoutMs === "number" && Number.isFinite(parsed.wheelMergeTimeoutMs)) {
    base.wheelMergeTimeoutMs = Math.round(Math.min(500, Math.max(1, parsed.wheelMergeTimeoutMs)));
  }
  if (typeof parsed.suppressCtrlCX === "boolean") base.suppressCtrlCX = parsed.suppressCtrlCX;
  if (typeof parsed.enableScrollCombination === "boolean") base.enableScrollCombination = parsed.enableScrollCombination;
  if (typeof parsed.enableClickDelay === "boolean") base.enableClickDelay = parsed.enableClickDelay;
  if (typeof parsed.clickDelayMinSec === "number" && Number.isFinite(parsed.clickDelayMinSec)) {
    base.clickDelayMinSec = clampDelay(parsed.clickDelayMinSec);
  }
  if (typeof parsed.clickDelayMaxSec === "number" && Number.isFinite(parsed.clickDelayMaxSec)) {
    base.clickDelayMaxSec = clampDelay(parsed.clickDelayMaxSec);
  }
  if (base.clickDelayMaxSec < base.clickDelayMinSec) {
    base.clickDelayMaxSec = base.clickDelayMinSec;
  }
  if (typeof parsed.delayRule === "string" && VALID_DELAY_RULES.has(parsed.delayRule as SyncDelayRule)) {
    base.delayRule = parsed.delayRule as SyncDelayRule;
  }
  if (typeof parsed.enableTypeDelay === "boolean") base.enableTypeDelay = parsed.enableTypeDelay;
  if (typeof parsed.typeDelayMinSec === "number" && Number.isFinite(parsed.typeDelayMinSec)) {
    base.typeDelayMinSec = clampDelay(parsed.typeDelayMinSec);
  }
  if (typeof parsed.typeDelayMaxSec === "number" && Number.isFinite(parsed.typeDelayMaxSec)) {
    base.typeDelayMaxSec = clampDelay(parsed.typeDelayMaxSec);
  }
  if (base.typeDelayMaxSec < base.typeDelayMinSec) {
    base.typeDelayMaxSec = base.typeDelayMinSec;
  }
  if (typeof parsed.sortRule === "string" && VALID_SORT_RULES.has(parsed.sortRule as SyncSortRule)) {
    base.sortRule = parsed.sortRule as SyncSortRule;
  }
  if (typeof parsed.autoTileOnStart === "string" && VALID_AUTO_TILE_MODES.has(parsed.autoTileOnStart as SyncAutoTileMode)) {
    base.autoTileOnStart = parsed.autoTileOnStart as SyncAutoTileMode;
  }
  if (typeof parsed.showFloatingBar === "boolean") base.showFloatingBar = parsed.showFloatingBar;
  if (typeof parsed.masterPosition === "string" && VALID_MASTER_POSITIONS.has(parsed.masterPosition as SyncMasterPosition)) {
    base.masterPosition = parsed.masterPosition as SyncMasterPosition;
  }
  if (typeof parsed.masterFixedIndex === "number" && Number.isFinite(parsed.masterFixedIndex)) {
    base.masterFixedIndex = Math.max(1, Math.trunc(parsed.masterFixedIndex));
  }
  if (isPlainObject(parsed.hotkeys)) {
    if (typeof parsed.hotkeys.startPause === "string") base.hotkeys.startPause = parsed.hotkeys.startPause;
    if (typeof parsed.hotkeys.stopSync === "string") base.hotkeys.stopSync = parsed.hotkeys.stopSync;
    if (typeof parsed.hotkeys.toggleBar === "string") base.hotkeys.toggleBar = parsed.hotkeys.toggleBar;
    if (typeof parsed.hotkeys.showWindows === "string") base.hotkeys.showWindows = parsed.hotkeys.showWindows;
  }
  if (isPlainObject(parsed.avoidRegion)) {
    if (typeof parsed.avoidRegion.left === "number" && Number.isFinite(parsed.avoidRegion.left)) base.avoidRegion.left = Math.trunc(parsed.avoidRegion.left);
    if (typeof parsed.avoidRegion.top === "number" && Number.isFinite(parsed.avoidRegion.top)) base.avoidRegion.top = Math.trunc(parsed.avoidRegion.top);
    if (typeof parsed.avoidRegion.width === "number" && Number.isFinite(parsed.avoidRegion.width)) base.avoidRegion.width = Math.max(0, Math.trunc(parsed.avoidRegion.width));
    if (typeof parsed.avoidRegion.height === "number" && Number.isFinite(parsed.avoidRegion.height)) base.avoidRegion.height = Math.max(0, Math.trunc(parsed.avoidRegion.height));
  }
  if (isPlainObject(parsed.customLayout)) {
    const cl = parsed.customLayout;
    if (typeof cl.advanced === "boolean") base.customLayout.advanced = cl.advanced;
    if (typeof cl.followMasterMove === "boolean") base.customLayout.followMasterMove = cl.followMasterMove;
    if (typeof cl.rows === "number" && Number.isFinite(cl.rows)) base.customLayout.rows = Math.max(1, Math.trunc(cl.rows));
    if (typeof cl.cols === "number" && Number.isFinite(cl.cols)) base.customLayout.cols = Math.max(1, Math.trunc(cl.cols));
    if (typeof cl.allowOverflowX === "boolean") base.customLayout.allowOverflowX = cl.allowOverflowX;
    if (typeof cl.allowOverflowY === "boolean") base.customLayout.allowOverflowY = cl.allowOverflowY;
    if (typeof cl.gapPx === "number" && Number.isFinite(cl.gapPx)) base.customLayout.gapPx = Math.max(0, Math.trunc(cl.gapPx));
    if (typeof cl.gapYPx === "number" && Number.isFinite(cl.gapYPx)) base.customLayout.gapYPx = Math.max(0, Math.trunc(cl.gapYPx));
    if (typeof cl.startX === "number" && Number.isFinite(cl.startX)) base.customLayout.startX = Math.max(0, Math.trunc(cl.startX));
    if (typeof cl.startY === "number" && Number.isFinite(cl.startY)) base.customLayout.startY = Math.max(0, Math.trunc(cl.startY));
    if (typeof cl.width === "number" && Number.isFinite(cl.width)) base.customLayout.width = Math.max(500, Math.trunc(cl.width));
    if (typeof cl.height === "number" && Number.isFinite(cl.height)) base.customLayout.height = Math.max(200, Math.trunc(cl.height));
  }
  if (parsed.displaySelectMode === "single" || parsed.displaySelectMode === "multiple") {
    base.displaySelectMode = parsed.displaySelectMode;
  }
  if (Array.isArray(parsed.selectedDisplayIds)) {
    base.selectedDisplayIds = parsed.selectedDisplayIds.filter((s): s is string => typeof s === "string" && s.trim().length > 0);
  }
  if (typeof parsed.mainDisplayId === "string") base.mainDisplayId = parsed.mainDisplayId.trim();
  if (typeof parsed.lastLayoutMethod === "string") base.lastLayoutMethod = parsed.lastLayoutMethod.trim();
  return base;
}

/** Validate and merge an incoming `Partial<SyncConfig>` patch from an API caller. */
export function mergeValidatedSyncConfig(current: SyncConfig, patch: unknown): SyncConfig {
  if (!isPlainObject(patch)) {
    throw new WindowSyncError("config must be a JSON object", 400);
  }
  const next: SyncConfig = cloneSyncConfig(current);

  const boolKeys = [
    "syncKeyboard",
    "syncMouseClick",
    "syncMouseWheel",
    "syncMouseMove",
    "useWin32Input",
    "enableWheelMerge",
    "suppressCtrlCX",
    "enableScrollCombination",
    "enableWheelCalibration",
    "enableClickDelay",
    "enableTypeDelay",
    "showFloatingBar",
  ] as const;
  for (const key of boolKeys) {
    if (patch[key] !== undefined) {
      if (typeof patch[key] !== "boolean") {
        throw new WindowSyncError(`${key} must be a boolean`, 400);
      }
      next[key] = patch[key];
    }
  }

  const numKeys = [
    "clickDelayMinSec",
    "clickDelayMaxSec",
    "typeDelayMinSec",
    "typeDelayMaxSec",
  ] as const;
  for (const key of numKeys) {
    if (patch[key] !== undefined) {
      const val = Number(patch[key]);
      if (typeof patch[key] !== "number" || !Number.isFinite(val) || val < 0 || val > 60) {
        throw new WindowSyncError(`${key} must be a number between 0 and 60`, 400);
      }
      next[key] = clampDelay(val);
    }
  }

  if (patch.clickDelayMinSec !== undefined && patch.clickDelayMaxSec !== undefined) {
    if (next.clickDelayMinSec > next.clickDelayMaxSec) {
      throw new WindowSyncError("clickDelayMinSec cannot exceed clickDelayMaxSec", 400);
    }
  } else if (patch.clickDelayMinSec !== undefined && next.clickDelayMinSec > next.clickDelayMaxSec) {
    next.clickDelayMaxSec = next.clickDelayMinSec;
  } else if (patch.clickDelayMaxSec !== undefined && next.clickDelayMaxSec < next.clickDelayMinSec) {
    next.clickDelayMinSec = next.clickDelayMaxSec;
  }

  if (patch.typeDelayMinSec !== undefined && patch.typeDelayMaxSec !== undefined) {
    if (next.typeDelayMinSec > next.typeDelayMaxSec) {
      throw new WindowSyncError("typeDelayMinSec cannot exceed typeDelayMaxSec", 400);
    }
  } else if (patch.typeDelayMinSec !== undefined && next.typeDelayMinSec > next.typeDelayMaxSec) {
    next.typeDelayMaxSec = next.typeDelayMinSec;
  } else if (patch.typeDelayMaxSec !== undefined && next.typeDelayMaxSec < next.typeDelayMinSec) {
    next.typeDelayMinSec = next.typeDelayMaxSec;
  }

  if (patch.delayRule !== undefined) {
    if (typeof patch.delayRule !== "string" || !VALID_DELAY_RULES.has(patch.delayRule as SyncDelayRule)) {
      throw new WindowSyncError('delayRule must be "Serial" or "Random"', 400);
    }
    next.delayRule = patch.delayRule as SyncDelayRule;
  }

  if (patch.inputMode !== undefined) {
    if (patch.inputMode !== "Cdp" && patch.inputMode !== "Hybrid" && patch.inputMode !== "Win32") {
      throw new WindowSyncError('inputMode must be "Cdp", "Hybrid", or "Win32"', 400);
    }
    next.inputMode = patch.inputMode;
    next.useWin32Input = patch.inputMode !== "Cdp";
  }
  if (patch.useWin32Input !== undefined && patch.inputMode === undefined) {
    next.inputMode = patch.useWin32Input ? "Win32" : "Cdp";
  }
  if (patch.wheelCalibrationDelayMs !== undefined) {
    if (typeof patch.wheelCalibrationDelayMs !== "number" || !Number.isFinite(patch.wheelCalibrationDelayMs)) {
      throw new WindowSyncError("wheelCalibrationDelayMs must be a number between 30 and 2000", 400);
    }
    next.wheelCalibrationDelayMs = Math.round(Math.min(2000, Math.max(30, patch.wheelCalibrationDelayMs)));
  }
  if (patch.wheelCalibrationTolerancePx !== undefined) {
    if (typeof patch.wheelCalibrationTolerancePx !== "number" || !Number.isFinite(patch.wheelCalibrationTolerancePx)) {
      throw new WindowSyncError("wheelCalibrationTolerancePx must be a number between 0 and 200", 400);
    }
    next.wheelCalibrationTolerancePx = Math.min(200, Math.max(0, patch.wheelCalibrationTolerancePx));
  }

  if (patch.wheelMergeTimeoutMs !== undefined) {
    if (typeof patch.wheelMergeTimeoutMs !== "number" || !Number.isFinite(patch.wheelMergeTimeoutMs)) {
      throw new WindowSyncError("wheelMergeTimeoutMs must be a number between 1 and 500", 400);
    }
    next.wheelMergeTimeoutMs = Math.round(Math.min(500, Math.max(1, patch.wheelMergeTimeoutMs)));
  }

  if (patch.sortRule !== undefined) {
    if (typeof patch.sortRule !== "string" || !VALID_SORT_RULES.has(patch.sortRule as SyncSortRule)) {
      throw new WindowSyncError('sortRule must be "SerialAsc", "SerialDesc", "LaunchOrder", or "Random"', 400);
    }
    next.sortRule = patch.sortRule as SyncSortRule;
  }

  if (patch.autoTileOnStart !== undefined) {
    if (typeof patch.autoTileOnStart !== "string" || !VALID_AUTO_TILE_MODES.has(patch.autoTileOnStart as SyncAutoTileMode)) {
      throw new WindowSyncError('autoTileOnStart must be "None", "Uniform", "MasterLeft", or "Cascade"', 400);
    }
    next.autoTileOnStart = patch.autoTileOnStart as SyncAutoTileMode;
  }

  if (patch.masterPosition !== undefined) {
    if (typeof patch.masterPosition !== "string" || !VALID_MASTER_POSITIONS.has(patch.masterPosition as SyncMasterPosition)) {
      throw new WindowSyncError('masterPosition must be "AlwaysFirst", "FollowSortOrder", or "FixedIndex"', 400);
    }
    next.masterPosition = patch.masterPosition as SyncMasterPosition;
  }

  if (patch.masterFixedIndex !== undefined) {
    if (typeof patch.masterFixedIndex !== "number" || !Number.isFinite(patch.masterFixedIndex) || patch.masterFixedIndex < 1) {
      throw new WindowSyncError("masterFixedIndex must be an integer >= 1", 400);
    }
    next.masterFixedIndex = Math.trunc(patch.masterFixedIndex);
  }

  if (patch.hotkeys !== undefined) {
    if (!isPlainObject(patch.hotkeys)) throw new WindowSyncError("hotkeys must be an object", 400);
    for (const k of ["startPause", "stopSync", "toggleBar", "showWindows"] as const) {
      if (patch.hotkeys[k] !== undefined) {
        if (typeof patch.hotkeys[k] !== "string") throw new WindowSyncError(`hotkeys.${k} must be a string`, 400);
        next.hotkeys[k] = patch.hotkeys[k];
      }
    }
  }

  if (patch.avoidRegion !== undefined) {
    if (!isPlainObject(patch.avoidRegion)) throw new WindowSyncError("avoidRegion must be an object", 400);
    for (const k of ["left", "top", "width", "height"] as const) {
      if (patch.avoidRegion[k] !== undefined) {
        const v = patch.avoidRegion[k];
        if (typeof v !== "number" || !Number.isFinite(v)) throw new WindowSyncError(`avoidRegion.${k} must be a finite number`, 400);
        next.avoidRegion[k] = (k === "width" || k === "height") ? Math.max(0, Math.trunc(v)) : Math.trunc(v);
      }
    }
  }

  if (patch.customLayout !== undefined) {
    if (!isPlainObject(patch.customLayout)) throw new WindowSyncError("customLayout must be an object", 400);
    const cl = patch.customLayout;
    for (const k of ["advanced", "followMasterMove", "allowOverflowX", "allowOverflowY"] as const) {
      if (cl[k] !== undefined) {
        if (typeof cl[k] !== "boolean") throw new WindowSyncError(`customLayout.${k} must be a boolean`, 400);
        next.customLayout[k] = cl[k];
      }
    }
    const intBounds: Record<"rows" | "cols" | "gapPx" | "gapYPx" | "startX" | "startY" | "width" | "height", number> = {
      rows: 1, cols: 1, gapPx: 0, gapYPx: 0, startX: 0, startY: 0, width: 500, height: 200,
    };
    for (const [k, minVal] of Object.entries(intBounds) as Array<[keyof typeof intBounds, number]>) {
      if (cl[k] !== undefined) {
        const v = cl[k];
        if (typeof v !== "number" || !Number.isFinite(v)) throw new WindowSyncError(`customLayout.${k} must be a finite number`, 400);
        next.customLayout[k] = Math.max(minVal, Math.trunc(v));
      }
    }
  }
  if (patch.displaySelectMode !== undefined) {
    if (patch.displaySelectMode !== "single" && patch.displaySelectMode !== "multiple") {
      throw new WindowSyncError('displaySelectMode must be "single" or "multiple"', 400);
    }
    next.displaySelectMode = patch.displaySelectMode;
  }
  if (patch.selectedDisplayIds !== undefined) {
    if (!Array.isArray(patch.selectedDisplayIds) || !patch.selectedDisplayIds.every((s) => typeof s === "string")) {
      throw new WindowSyncError("selectedDisplayIds must be an array of strings", 400);
    }
    next.selectedDisplayIds = patch.selectedDisplayIds.map((s) => s.trim()).filter((s) => s.length > 0);
  }
  if (patch.mainDisplayId !== undefined) {
    if (typeof patch.mainDisplayId !== "string") {
      throw new WindowSyncError("mainDisplayId must be a string", 400);
    }
    next.mainDisplayId = patch.mainDisplayId.trim();
  }
  if (patch.lastLayoutMethod !== undefined) {
    if (typeof patch.lastLayoutMethod !== "string") {
      throw new WindowSyncError("lastLayoutMethod must be a string", 400);
    }
    next.lastLayoutMethod = patch.lastLayoutMethod.trim();
  }

  return next;
}

function configsEqual(a: SyncConfig, b: SyncConfig): boolean {
  return (
    a.syncKeyboard === b.syncKeyboard &&
    a.syncMouseClick === b.syncMouseClick &&
    a.syncMouseWheel === b.syncMouseWheel &&
    a.syncMouseMove === b.syncMouseMove &&
    a.inputMode === b.inputMode &&
    a.useWin32Input === b.useWin32Input &&
    a.enableWheelMerge === b.enableWheelMerge &&
    a.wheelMergeTimeoutMs === b.wheelMergeTimeoutMs &&
    a.suppressCtrlCX === b.suppressCtrlCX &&
    a.enableScrollCombination === b.enableScrollCombination &&
    a.enableWheelCalibration === b.enableWheelCalibration &&
    a.wheelCalibrationDelayMs === b.wheelCalibrationDelayMs &&
    a.wheelCalibrationTolerancePx === b.wheelCalibrationTolerancePx &&
    a.enableClickDelay === b.enableClickDelay &&
    a.clickDelayMinSec === b.clickDelayMinSec &&
    a.clickDelayMaxSec === b.clickDelayMaxSec &&
    a.delayRule === b.delayRule &&
    a.enableTypeDelay === b.enableTypeDelay &&
    a.typeDelayMinSec === b.typeDelayMinSec &&
    a.typeDelayMaxSec === b.typeDelayMaxSec &&
    a.sortRule === b.sortRule &&
    a.autoTileOnStart === b.autoTileOnStart &&
    a.showFloatingBar === b.showFloatingBar &&
    a.masterPosition === b.masterPosition &&
    a.masterFixedIndex === b.masterFixedIndex &&
    a.hotkeys.startPause === b.hotkeys.startPause &&
    a.hotkeys.stopSync === b.hotkeys.stopSync &&
    a.hotkeys.toggleBar === b.hotkeys.toggleBar &&
    a.hotkeys.showWindows === b.hotkeys.showWindows &&
    a.avoidRegion.left === b.avoidRegion.left &&
    a.avoidRegion.top === b.avoidRegion.top &&
    a.avoidRegion.width === b.avoidRegion.width &&
    a.avoidRegion.height === b.avoidRegion.height &&
    a.customLayout.advanced === b.customLayout.advanced &&
    a.customLayout.followMasterMove === b.customLayout.followMasterMove &&
    a.customLayout.rows === b.customLayout.rows &&
    a.customLayout.cols === b.customLayout.cols &&
    a.customLayout.allowOverflowX === b.customLayout.allowOverflowX &&
    a.customLayout.allowOverflowY === b.customLayout.allowOverflowY &&
    a.customLayout.gapPx === b.customLayout.gapPx &&
    a.customLayout.gapYPx === b.customLayout.gapYPx &&
    a.customLayout.startX === b.customLayout.startX &&
    a.customLayout.startY === b.customLayout.startY &&
    a.customLayout.width === b.customLayout.width &&
    a.customLayout.height === b.customLayout.height &&
    (a.displaySelectMode ?? "single") === (b.displaySelectMode ?? "single") &&
    (a.mainDisplayId ?? "") === (b.mainDisplayId ?? "") &&
    (a.lastLayoutMethod ?? "") === (b.lastLayoutMethod ?? "") &&
    JSON.stringify(a.selectedDisplayIds ?? []) === JSON.stringify(b.selectedDisplayIds ?? [])
  );
}

function normalizeNavigationUrl(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) throw new WindowSyncError("URL cannot be empty", 400);
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed)) return trimmed;
  return `https://${trimmed}`;
}

function isScriptPath(filePath: string): boolean {
  return /\.(?:ts|mts|cts|js|mjs|cjs)$/i.test(filePath);
}

function rosterSignature(master: SyncRosterEntry, slaves: SyncRosterEntry[]): string {
  const fmt = (entry: SyncRosterEntry) => `${entry.profileId}:${entry.pid}:${entry.debugPort}`;
  return `${fmt(master)}|${slaves.map(fmt).join(",")}`;
}

function sortRosterEntries(entries: SyncRosterEntry[], sortRule: SyncSortRule): SyncRosterEntry[] {
  const sign = sortRule === "SerialDesc" ? -1 : 1;
  return [...entries].sort((a, b) => {
    if (a.serialNumber !== b.serialNumber) {
      return (a.serialNumber - b.serialNumber) * sign;
    }
    return a.profileId.localeCompare(b.profileId) * sign;
  });
}

export class WindowSyncController {
  private readonly store: ProfileStore;
  private readonly explicitBinaryPath?: string;
  private readonly binaryArgs: string[];
  private readonly hostPlatform: NodeJS.Platform;
  private readonly parentPid: number;
  private apiBaseUrl: string;
  private apiTokenProvider?: () => string;
  private readonly readyTimeoutMs: number;
  private readonly commandTimeoutMs: number;
  private readonly idleTimeoutMs: number;
  private readonly log: (msg: string) => void;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;

  private config: SyncConfig;
  private state: SyncStateSnapshot;
  private session: SidecarSession | null = null;
  private spawnPromise: Promise<SidecarSession> | null = null;
  private openingStandalonePromise: Promise<void> | null = null;
  private reconcilePromise: Promise<void> | null = null;
  private disposePromise: Promise<void> | null = null;
  private disposed = false;
  private requestSeq = 0;
  private eventSeq = 0;
  private readonly eventRing: SyncReceiptEvent[] = [];
  private readonly perWindowHealth = new Map<string, SyncWindowHealth>();
  private lastEvent: SyncReceiptEvent | null = null;
  private readonly eventListeners = new Set<(ev: SyncReceiptEvent) => void>();
  private lastSyncedSignature: string | null = null;
  private readonly onProcessExit: () => void;

  constructor(options: WindowSyncControllerOptions) {
    this.store = options.store;
    this.explicitBinaryPath = options.binaryPath;
    this.binaryArgs = options.binaryArgs ? [...options.binaryArgs] : [];
    this.hostPlatform = options.hostPlatform ?? process.platform;
    this.parentPid = options.parentPid ?? process.pid;
    const port = Number(process.env.MLIONIX_PORT) || 50400;
    this.apiBaseUrl = assertLoopbackApiBaseUrl(options.apiBaseUrl ?? `http://127.0.0.1:${port}`);
    this.readyTimeoutMs = options.readyTimeoutMs ?? 10_000;
    this.commandTimeoutMs = options.commandTimeoutMs ?? 15_000;
    this.idleTimeoutMs = options.idleTimeoutMs !== undefined ? Math.max(0, options.idleTimeoutMs) : 10 * 60_000;
    this.log = options.log ?? (() => {});

    this.config = this.readPersistedConfig();
    this.state = {
      status: "stopped",
      masterProfileId: null,
      slaveProfileIds: [],
      activeSlaveCount: 0,
      floatingBarVisible: false,
      config: { ...this.config },
      lastError: null,
    };

    this.onProcessExit = () => {
      if (this.session) {
        try {
          this.session.closing = true;
          this.session.proc.kill();
        } catch {}
      }
    };
    process.on("exit", this.onProcessExit);
  }

  /** Resolve the sync engine executable path using the documented priority chain. */
  resolveBinaryPath(): string | null {
    if (this.hostPlatform !== "win32") return null;
    const execDir = dirname(process.execPath);
    const rootDir = resolve(import.meta.dir);
    const candidates = [
      this.explicitBinaryPath,
      process.env.MLIONIX_SYNC_BINARY,
      join(execDir, "mlio-sync-engine.exe"),
      // NSIS lays resources next to the sidecar: {install}/sync/mlio-sync-engine.exe
      join(execDir, "sync", "mlio-sync-engine.exe"),
      join(execDir, "resources", "sync", "mlio-sync-engine.exe"),
      join(rootDir, "resources", "sync", "mlio-sync-engine.exe"),
      join(rootDir, "sync-engine", "publish", "mlio-sync-engine.exe"),
      join(rootDir, "sync-engine", "bin", "Release", "net10.0-windows", "mlio-sync-engine.exe"),
    ];
    for (const candidate of candidates) {
      const trimmed = candidate?.trim();
      if (trimmed && existsSync(trimmed)) {
        return trimmed;
      }
    }
    return null;
  }

  isSidecarAlive(): boolean {
    return this.session !== null && this.session.ready && !this.session.closing;
  }

  private readPersistedConfig(): SyncConfig {
    try {
      if (typeof this.store?.getUiPreference === "function") {
        return parseStoredSyncConfig(this.store.getUiPreference(WINDOW_SYNC_PREF_KEY));
      }
    } catch {}
    return { ...DEFAULT_SYNC_CONFIG };
  }

  private persistConfig(config: SyncConfig): void {
    this.config = { ...config };
    this.state.config = { ...config };
    try {
      if (typeof this.store?.setUiPreference === "function") {
        this.store.setUiPreference(WINDOW_SYNC_PREF_KEY, JSON.stringify(this.config));
      }
    } catch {}
  }

  private buildLiveRoster(): ResolvedLiveRoster {
    const runningProfiles: SyncRunningProfile[] = [];
    const allById = new Map<string, SyncRunningProfile>();
    const eligibleRosterById = new Map<string, SyncRosterEntry>();

    if (
      typeof this.store?.listLaunches !== "function" ||
      typeof this.store?.listProfiles !== "function"
    ) {
      return { runningProfiles, allById, eligibleRosterById };
    }

    const launches = this.store.listLaunches();
    if (launches.length === 0) {
      return { runningProfiles, allById, eligibleRosterById };
    }

    const profilesById = new Map<string, Profile>(
      this.store.listProfiles().map((p) => [p.id, p]),
    );
    const meta = typeof this.store.listProfileMeta === "function"
      ? this.store.listProfileMeta()
      : new Map<string, { serial: number; createdAt: number; lastOpenAt: number }>();
    const localNotes = typeof this.store.listLocalNotes === "function"
      ? this.store.listLocalNotes()
      : new Map<string, string>();

    for (const launch of launches) {
      const profile = profilesById.get(launch.profileId);
      if (!profile) continue;

      const storeSerial = meta.get(profile.id)?.serial ??
        (typeof this.store.getSerial === "function" ? this.store.getSerial(profile.id) : null) ??
        0;
      const customNum = profile.customNo ? Number(profile.customNo) : NaN;
      const serialNumber =
        (Number.isFinite(customNum) && customNum > 0 ? Math.trunc(customNum) : 0) ||
        storeSerial ||
        0;
      const displayNo = profileDisplayNo(profile.customNo, storeSerial || null) ?? String(serialNumber);

      const engine: "chromium" | "firefox" =
        launch.engine === "firefox" || profile.engine === "firefox" ? "firefox" : "chromium";
      const aiManaged = Boolean(launch.aiManaged);
      const syncEligible = engine !== "firefox" && !aiManaged && launch.pid > 0 && launch.debugPort > 0;

      const proxySummary = profile.proxy && !profile.proxyError
        ? `${profile.proxy.type}://${proxyHostPort(profile.proxy)}`
        : "";
      const notes = profile.notes ?? localNotes.get(profile.id) ?? "";

      const runningItem: SyncRunningProfile = {
        id: profile.id,
        serial: serialNumber,
        displayNo,
        name: profile.name,
        group: profile.group,
        engine,
        syncEligible,
        aiManaged,
        pid: launch.pid,
        debugPort: engine === "chromium" ? launch.debugPort : 0,
        proxySummary,
        notes,
      };
      runningProfiles.push(runningItem);
      allById.set(profile.id, runningItem);

      if (syncEligible) {
        eligibleRosterById.set(profile.id, {
          profileId: profile.id,
          serialNumber,
          displayNo,
          name: profile.name,
          pid: launch.pid,
          debugPort: launch.debugPort,
          fpMaxWidthDip: Math.trunc(launch.persona?.screenWidth ?? profile.screenWidth ?? 0),
          fpMaxHeightDip: Math.trunc(launch.persona?.screenHeight ?? profile.screenHeight ?? 0),
        });
      }
    }

    runningProfiles.sort((a, b) => {
      if (a.serial !== b.serial) return a.serial - b.serial;
      return a.id.localeCompare(b.id);
    });

    return { runningProfiles, allById, eligibleRosterById };
  }

  private formatStatus(runningProfiles: SyncRunningProfile[]): SyncStatus {
    const supported = this.hostPlatform === "win32";
    const binaryReady = supported && this.resolveBinaryPath() !== null;
    return {
      supported,
      binaryReady,
      ...(supported ? {} : { unsupportedReason: UNSUPPORTED_SYNC_PLATFORM_REASON }),
      status: this.state.status,
      masterProfileId: this.state.masterProfileId,
      slaveProfileIds: [...this.state.slaveProfileIds],
      activeSlaveCount: this.state.activeSlaveCount,
      floatingBarVisible: this.state.floatingBarVisible,
      config: cloneSyncConfig(this.config),
      lastError: this.state.lastError,
      runningProfiles,
      lastEvent: this.lastEvent ? { ...this.lastEvent } : null,
      perWindowHealth: this.getPerWindowHealth(),
    };
  }

  getEvents(afterSeq = 0): { events: SyncReceiptEvent[]; lastSeq: number; lastEvent: SyncReceiptEvent | null; perWindowHealth: Record<string, SyncWindowHealth> } {
    const minSeq = Number.isFinite(afterSeq) && afterSeq > 0 ? Math.trunc(afterSeq) : 0;
    const events = minSeq > 0
      ? this.eventRing.filter((e) => e.seq > minSeq)
      : [...this.eventRing];
    return {
      events,
      lastSeq: this.eventSeq,
      lastEvent: this.lastEvent ? { ...this.lastEvent } : null,
      perWindowHealth: this.getPerWindowHealth(),
    };
  }

  getPerWindowHealth(): Record<string, SyncWindowHealth> {
    const out: Record<string, SyncWindowHealth> = {};
    for (const [id, h] of this.perWindowHealth) {
      out[id] = { ...h };
    }
    return out;
  }

  subscribeEvents(listener: (ev: SyncReceiptEvent) => void): () => void {
    if (this.eventListeners.size >= MAX_SYNC_SSE_LISTENERS) {
      throw new WindowSyncError("Too many active sync event streams", 429);
    }
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  recordSyncReceiptEvent(raw: unknown): SyncReceiptEvent | null {
    if (!isPlainObject(raw)) return null;
    const phase = raw.phase;
    if (phase !== "sync.before" && phase !== "sync.window.after" && phase !== "sync.after") return null;
    const eventId = typeof raw.eventId === "string" && raw.eventId ? raw.eventId : `ev_${this.eventSeq + 1}`;
    const kind = typeof raw.kind === "string" && raw.kind ? raw.kind : "input";
    const ts = typeof raw.ts === "number" && Number.isFinite(raw.ts) ? raw.ts : Date.now();
    const ev: SyncReceiptEvent = {
      seq: ++this.eventSeq,
      phase,
      eventId,
      kind,
      ts,
      ...(typeof raw.targetCount === "number" ? { targetCount: raw.targetCount } : {}),
      ...(typeof raw.delayRule === "string" ? { delayRule: raw.delayRule } : {}),
      ...(typeof raw.profileId === "string" ? { profileId: raw.profileId } : {}),
      ...(typeof raw.hwnd === "number" ? { hwnd: raw.hwnd } : {}),
      ...(typeof raw.ok === "boolean" ? { ok: raw.ok } : {}),
      ...(typeof raw.code === "string" ? { code: raw.code } : {}),
      ...(typeof raw.error === "string" ? { error: raw.error } : {}),
      ...(typeof raw.elapsedMs === "number" ? { elapsedMs: raw.elapsedMs } : {}),
      ...(typeof raw.okCount === "number" ? { okCount: raw.okCount } : {}),
      ...(typeof raw.failCount === "number" ? { failCount: raw.failCount } : {}),
    };

    this.eventRing.push(ev);
    if (this.eventRing.length > SYNC_EVENT_RING_MAX) {
      this.eventRing.splice(0, this.eventRing.length - SYNC_EVENT_RING_MAX);
    }
    this.lastEvent = ev;

    if (ev.phase === "sync.window.after" && ev.profileId) {
      const prev = this.perWindowHealth.get(ev.profileId);
      const ok = ev.ok === true;
      const code = ev.code ?? (ok ? "OK" : "ERROR");
      const status: SyncWindowHealth["status"] = ok
        ? "ok"
        : code === "WINDOW_GONE"
          ? "gone"
          : "degraded";
      this.perWindowHealth.set(ev.profileId, {
        profileId: ev.profileId,
        status,
        lastCode: code,
        lastError: ok ? null : (ev.error ?? code),
        lastEventId: ev.eventId,
        lastAtMs: ev.ts,
        okCount: (prev?.okCount ?? 0) + (ok ? 1 : 0),
        failCount: (prev?.failCount ?? 0) + (ok ? 0 : 1),
      });
    }

    for (const listener of this.eventListeners) {
      try { listener(ev); } catch {}
    }
    return ev;
  }

  /**
   * Reconcile live launches against the active sync session.
   * If Master stopped or 0 slaves remain, stops sync immediately; if a subset of slaves stopped
   * (or PIDs/ports changed), updates the live sidecar roster via `"updateRoster"`.
   */
  async reconcile(): Promise<void> {
    if (this.reconcilePromise) {
      return this.reconcilePromise;
    }
    this.reconcilePromise = this.runReconcile().finally(() => {
      this.reconcilePromise = null;
    });
    return this.reconcilePromise;
  }

  private async runReconcile(): Promise<void> {
    if (this.state.status !== "running" && this.state.status !== "paused") {
      return;
    }

    const { eligibleRosterById } = this.buildLiveRoster();
    const masterId = this.state.masterProfileId;
    const masterEntry = masterId ? eligibleRosterById.get(masterId) ?? null : null;
    const remainingSlaves = this.state.slaveProfileIds
      .map((id) => eligibleRosterById.get(id))
      .filter((entry): entry is SyncRosterEntry => entry !== undefined);

    if (!masterEntry || remainingSlaves.length === 0) {
      this.lastSyncedSignature = null;
      if (this.isSidecarAlive()) {
        try {
          await this.sendCommand("stop", {});
        } catch {
          this.resetStoppedState(this.state.lastError);
        }
      } else {
        this.resetStoppedState(this.state.lastError);
      }
      return;
    }

    const nextSignature = rosterSignature(masterEntry, remainingSlaves);
    if (nextSignature === this.lastSyncedSignature && remainingSlaves.length === this.state.slaveProfileIds.length) {
      return;
    }

    this.lastSyncedSignature = nextSignature;
    this.state = {
      ...this.state,
      masterProfileId: masterEntry.profileId,
      slaveProfileIds: remainingSlaves.map((s) => s.profileId),
      activeSlaveCount: remainingSlaves.length,
    };

    if (this.isSidecarAlive()) {
      try {
        await this.sendCommand("updateRoster", {
          master: masterEntry,
          slaves: remainingSlaves,
        });
      } catch {
        // Crash/exit handler updates state and lastError if the sidecar died.
      }
    }
  }

  async getStatus(): Promise<SyncStatus> {
    await this.reconcile();
    const { runningProfiles } = this.buildLiveRoster();
    return this.formatStatus(runningProfiles);
  }

  private assertEligibleProfile(
    profileId: string,
    roster: ResolvedLiveRoster,
    roleLabel: string,
  ): SyncRosterEntry {
    const running = roster.allById.get(profileId);
    if (!running) {
      throw new WindowSyncError(`${roleLabel} profile "${profileId}" is not running`, 400);
    }
    if (running.engine === "firefox") {
      throw new WindowSyncError(
        `Firefox profile "${running.name || profileId}" cannot be synced (Chromium environments only)`,
        400,
      );
    }
    const entry = roster.eligibleRosterById.get(profileId);
    if (!entry) {
      throw new WindowSyncError(
        `${roleLabel} profile "${running.name || profileId}" does not have a ready CDP debug port yet`,
        400,
      );
    }
    return entry;
  }

  private resolveTargetRoster(
    profileIds: string[] | undefined,
    roster: ResolvedLiveRoster,
    options: { preserveOrder?: boolean; masterFirstId?: string | null } = {},
  ): SyncRosterEntry[] {
    if (profileIds !== undefined) {
      if (!Array.isArray(profileIds)) {
        throw new WindowSyncError("profileIds must be an array of profile IDs", 400);
      }
      const uniqueIds = [...new Set(profileIds.map((id) => String(id).trim()).filter(Boolean))];
      if (uniqueIds.length === 0) {
        return [];
      }
      const resolved = uniqueIds.map((id) => this.assertEligibleProfile(id, roster, "Target"));
      if (options.preserveOrder) return resolved;
      const ordered = sortRosterEntries(resolved, this.config.sortRule);
      if (options.masterFirstId) {
        const idx = ordered.findIndex((item) => item.profileId === options.masterFirstId);
        if (idx > 0) {
          const [master] = ordered.splice(idx, 1);
          ordered.unshift(master!);
        }
      }
      return ordered;
    }

    if (this.state.status === "running" || this.state.status === "paused") {
      const activeIds = [
        ...(this.state.masterProfileId ? [this.state.masterProfileId] : []),
        ...this.state.slaveProfileIds,
      ];
      const activeEntries = activeIds
        .map((id) => roster.eligibleRosterById.get(id))
        .filter((item): item is SyncRosterEntry => item !== undefined);
      if (activeEntries.length > 0) return activeEntries;
    }

    const allEligible = sortRosterEntries([...roster.eligibleRosterById.values()], this.config.sortRule);
    if (options.masterFirstId) {
      const idx = allEligible.findIndex((item) => item.profileId === options.masterFirstId);
      if (idx > 0) {
        const [master] = allEligible.splice(idx, 1);
        allEligible.unshift(master!);
      }
    }
    return allEligible;
  }

  async start(input: SyncStartInput): Promise<SyncStatus> {
    if (!isPlainObject(input)) {
      throw new WindowSyncError("Invalid start request", 400);
    }
    const masterProfileId = typeof input.masterProfileId === "string" ? input.masterProfileId.trim() : "";
    if (!masterProfileId) {
      throw new WindowSyncError("masterProfileId is required", 400);
    }
    if (!Array.isArray(input.slaveProfileIds)) {
      throw new WindowSyncError("slaveProfileIds must be an array", 400);
    }

    const rawSlaveIds = input.slaveProfileIds.map((id) => String(id).trim()).filter(Boolean);
    const roster = this.buildLiveRoster();
    const master = this.assertEligibleProfile(masterProfileId, roster, "Master");

    for (const slaveId of rawSlaveIds) {
      this.assertEligibleProfile(slaveId, roster, "Slave");
    }

    const uniqueSlaveIds = [...new Set(rawSlaveIds)].filter((id) => id !== masterProfileId);
    if (uniqueSlaveIds.length === 0) {
      throw new WindowSyncError("Select at least one running Chromium slave profile", 400);
    }

    if (input.config !== undefined) {
      const merged = mergeValidatedSyncConfig(this.config, input.config);
      this.persistConfig(merged);
    }

    const slaves = sortRosterEntries(
      uniqueSlaveIds.map((id) => roster.eligibleRosterById.get(id)!),
      this.config.sortRule,
    );

    const response = await this.sendActiveCommand("start", {
      master,
      slaves,
      config: { ...this.config },
    });

    if (!response.state) {
      this.state = {
        status: "running",
        masterProfileId: master.profileId,
        slaveProfileIds: slaves.map((s) => s.profileId),
        activeSlaveCount: slaves.length,
        floatingBarVisible: this.config.showFloatingBar,
        config: { ...this.config },
        lastError: null,
      };
    } else if (response.state.lastError == null) {
      this.state.lastError = null;
    }
    this.lastSyncedSignature = rosterSignature(master, slaves);

    return this.formatStatus(roster.runningProfiles);
  }

  async pause(): Promise<SyncStatus> {
    await this.reconcile();
    if (this.state.status === "stopped" || !this.isSidecarAlive()) {
      throw new WindowSyncError("Synchronizer is not currently running", 400);
    }
    const response = await this.sendCommand("pause", {});
    if (!response.state) {
      this.state.status = "paused";
    }
    return this.formatStatus(this.buildLiveRoster().runningProfiles);
  }

  async resume(): Promise<SyncStatus> {
    await this.reconcile();
    if (this.state.status === "stopped" || !this.isSidecarAlive()) {
      throw new WindowSyncError("Synchronizer is not currently paused or running", 400);
    }
    const response = await this.sendCommand("resume", {});
    if (!response.state) {
      this.state.status = "running";
    }
    return this.formatStatus(this.buildLiveRoster().runningProfiles);
  }

  async stop(): Promise<SyncStatus> {
    this.lastSyncedSignature = null;
    if (this.isSidecarAlive()) {
      const response = await this.sendCommand("stop", {});
      if (!response.state) {
        this.resetStoppedState(null);
      }
    } else {
      this.resetStoppedState(this.state.lastError);
    }
    this.refreshIdleTimer();
    return this.formatStatus(this.buildLiveRoster().runningProfiles);
  }

  async updateConfig(patch: unknown): Promise<SyncStatus> {
    const merged = mergeValidatedSyncConfig(this.config, patch);
    this.persistConfig(merged);
    if (this.isSidecarAlive()) {
      await this.sendCommand("updateConfig", { config: { ...this.config } });
    }
    return this.formatStatus(this.buildLiveRoster().runningProfiles);
  }

  async layout(input: SyncLayoutInput): Promise<SyncStatus> {
    if (!isPlainObject(input)) {
      throw new WindowSyncError("Invalid layout request", 400);
    }
    const mode = input.mode;
    if (typeof mode !== "string" || !VALID_LAYOUT_MODES.has(mode as SyncLayoutMode)) {
      throw new WindowSyncError(
        'mode must be "Uniform", "Cascade", "MasterLeft", "Custom", "UnifySize", or "BringAllToFront"',
        400,
      );
    }

    const optionalInt = (key: "rows" | "cols" | "startX" | "startY" | "gapX" | "gapY", min?: number): number | undefined => {
      const raw = input[key];
      if (raw === undefined) return undefined;
      const num = Number(raw);
      if (typeof raw !== "number" || !Number.isFinite(num) || !Number.isInteger(num) || (min !== undefined && num < min)) {
        throw new WindowSyncError(
          min !== undefined ? `${key} must be an integer >= ${min}` : `${key} must be an integer`,
          400,
        );
      }
      return num;
    };

    const rows = optionalInt("rows", 1);
    const cols = optionalInt("cols", 1);
    const startX = optionalInt("startX");
    const startY = optionalInt("startY");
    const gapX = optionalInt("gapX", 0);
    const gapY = optionalInt("gapY", 0);

    const roster = this.buildLiveRoster();
    const explicitMasterId = typeof input.masterProfileId === "string" && input.masterProfileId.trim()
      ? input.masterProfileId.trim()
      : null;
    if (explicitMasterId) {
      this.assertEligibleProfile(explicitMasterId, roster, "Master");
    }

    const preferredMasterId = explicitMasterId ?? this.state.masterProfileId;
    let targets = this.resolveTargetRoster(input.profileIds, roster, { masterFirstId: preferredMasterId });
    if (explicitMasterId && !targets.some((t) => t.profileId === explicitMasterId)) {
      targets = [roster.eligibleRosterById.get(explicitMasterId)!, ...targets];
    }
    if (targets.length === 0) {
      throw new WindowSyncError("At least one running Chromium profile is required for window layout", 400);
    }

    const effectiveMasterId =
      explicitMasterId ??
      (this.state.masterProfileId && targets.some((t) => t.profileId === this.state.masterProfileId)
        ? this.state.masterProfileId
        : targets[0]!.profileId);

    await this.sendActiveCommand("layout", {
      mode,
      targets,
      masterProfileId: effectiveMasterId,
      ...(rows !== undefined ? { rows } : {}),
      ...(cols !== undefined ? { cols } : {}),
      ...(startX !== undefined ? { startX } : {}),
      ...(startY !== undefined ? { startY } : {}),
      ...(gapX !== undefined ? { gapX } : {}),
      ...(gapY !== undefined ? { gapY } : {}),
    });

    return this.formatStatus(roster.runningProfiles);
  }

  async batchInput(input: SyncBatchInputRequest): Promise<SyncStatus> {
    if (!isPlainObject(input)) {
      throw new WindowSyncError("Invalid batch-input request", 400);
    }
    const mode = input.mode;
    if (typeof mode !== "string" || !VALID_BATCH_MODES.has(mode as SyncBatchInputMode)) {
      throw new WindowSyncError('mode must be "Sequential", "Same", or "RandomNumber"', 400);
    }

    const roster = this.buildLiveRoster();
    let normalizedEntries: SyncBatchInputEntry[] | undefined;
    if (mode === "Sequential") {
      if (!Array.isArray(input.entries) || input.entries.length === 0) {
        throw new WindowSyncError("entries are required for Sequential batch input", 400);
      }
      normalizedEntries = input.entries.map((entry) => {
        if (!isPlainObject(entry) || typeof entry.profileId !== "string" || !entry.profileId.trim()) {
          throw new WindowSyncError("Each Sequential entry requires a profileId", 400);
        }
        if (typeof entry.text !== "string") {
          throw new WindowSyncError("Each Sequential entry requires string text", 400);
        }
        const id = entry.profileId.trim();
        this.assertEligibleProfile(id, roster, "Batch input");
        return { profileId: id, text: entry.text };
      });
    }

    const effectiveProfileIds =
      input.profileIds !== undefined
        ? input.profileIds
        : normalizedEntries
          ? normalizedEntries.map((e) => e.profileId)
          : undefined;

    const targets = this.resolveTargetRoster(effectiveProfileIds, roster, { preserveOrder: true });
    if (targets.length === 0) {
      throw new WindowSyncError("At least one running Chromium profile is required for batch input", 400);
    }

    if (mode === "Same") {
      if (typeof input.sameText !== "string") {
        throw new WindowSyncError("sameText is required for Same batch input", 400);
      }
    }

    let randomMin: number | undefined;
    let randomMax: number | undefined;
    let randomDecimals: number | undefined;
    if (mode === "RandomNumber") {
      randomMin = input.randomMin !== undefined ? Number(input.randomMin) : 0;
      randomMax = input.randomMax !== undefined ? Number(input.randomMax) : 100;
      randomDecimals = input.randomDecimals !== undefined ? Number(input.randomDecimals) : 0;
      if (!Number.isFinite(randomMin) || !Number.isFinite(randomMax) || randomMin > randomMax) {
        throw new WindowSyncError("randomMin and randomMax must be finite numbers with randomMin <= randomMax", 400);
      }
      if (!Number.isInteger(randomDecimals) || randomDecimals < 0 || randomDecimals > 10) {
        throw new WindowSyncError("randomDecimals must be an integer between 0 and 10", 400);
      }
    }

    await this.sendActiveCommand("batchInput", {
      mode,
      targets,
      ...(normalizedEntries ? { entries: normalizedEntries } : {}),
      ...(typeof input.sameText === "string" ? { sameText: input.sameText } : {}),
      ...(randomMin !== undefined ? { randomMin } : {}),
      ...(randomMax !== undefined ? { randomMax } : {}),
      ...(randomDecimals !== undefined ? { randomDecimals } : {}),
      clearFirst: Boolean(input.clearFirst),
      pressEnter: Boolean(input.pressEnter),
    });

    return this.formatStatus(roster.runningProfiles);
  }

  async tabs(input: SyncTabsInput): Promise<SyncStatus> {
    if (!isPlainObject(input)) {
      throw new WindowSyncError("Invalid tabs request", 400);
    }
    const action = input.action;
    if (typeof action !== "string" || !VALID_TAB_ACTIONS.has(action as SyncTabAction)) {
      throw new WindowSyncError(
        'action must be "UnifyToMaster", "CloseOther", "CloseCurrent", "CloseBlank", "OpenSameUrl", or "OpenDifferentUrls"',
        400,
      );
    }

    const roster = this.buildLiveRoster();
    const explicitMasterId = typeof input.masterProfileId === "string" && input.masterProfileId.trim()
      ? input.masterProfileId.trim()
      : null;
    if (explicitMasterId) {
      this.assertEligibleProfile(explicitMasterId, roster, "Master");
    }

    const rawTargets = this.resolveTargetRoster(input.profileIds, roster, { preserveOrder: true });
    const masterId = explicitMasterId ?? this.state.masterProfileId ?? rawTargets[0]?.profileId ?? null;
    const masterEntry = masterId ? roster.eligibleRosterById.get(masterId) : undefined;

    if (action === "UnifyToMaster") {
      if (!masterEntry) {
        throw new WindowSyncError("A running Chromium master profile is required for UnifyToMaster", 400);
      }
      const slaveTargets = rawTargets.filter((t) => t.profileId !== masterEntry.profileId);
      if (slaveTargets.length === 0) {
        throw new WindowSyncError("Select at least one running slave profile to unify tabs to Master", 400);
      }
      await this.sendActiveCommand("tabs", {
        action,
        master: masterEntry,
        targets: slaveTargets,
      });
      return this.formatStatus(roster.runningProfiles);
    }

    if (rawTargets.length === 0) {
      throw new WindowSyncError("At least one running Chromium profile is required for tab actions", 400);
    }

    if (action === "OpenSameUrl") {
      if (typeof input.url !== "string" || !input.url.trim()) {
        throw new WindowSyncError("url is required for OpenSameUrl", 400);
      }
      const url = normalizeNavigationUrl(input.url);
      await this.sendActiveCommand("tabs", {
        action,
        ...(masterEntry ? { master: masterEntry } : {}),
        targets: rawTargets,
        url,
      });
      return this.formatStatus(roster.runningProfiles);
    }

    if (action === "OpenDifferentUrls") {
      if (!Array.isArray(input.urls)) {
        throw new WindowSyncError("urls array is required for OpenDifferentUrls", 400);
      }
      const urls = input.urls
        .map((item) => (typeof item === "string" ? item.trim() : ""))
        .filter(Boolean)
        .map(normalizeNavigationUrl);
      if (urls.length === 0) {
        throw new WindowSyncError("Provide at least one URL for OpenDifferentUrls", 400);
      }
      await this.sendActiveCommand("tabs", {
        action,
        ...(masterEntry ? { master: masterEntry } : {}),
        targets: rawTargets,
        urls,
      });
      return this.formatStatus(roster.runningProfiles);
    }

    await this.sendActiveCommand("tabs", {
      action,
      ...(masterEntry ? { master: masterEntry } : {}),
      targets: rawTargets,
    });
    return this.formatStatus(roster.runningProfiles);
  }

  async floatingBar(visible: unknown): Promise<SyncStatus> {
    if (typeof visible !== "boolean") {
      throw new WindowSyncError("visible must be true or false", 400);
    }
    const response = await this.sendActiveCommand("floatingBar", { visible });
    if (!response.state) {
      this.state.floatingBarVisible = visible;
    }
    return this.formatStatus(this.buildLiveRoster().runningProfiles);
  }

  private clearIdleTimer(): void {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
  }

  private refreshIdleTimer(): void {
    this.clearIdleTimer();
    if (this.disposed || this.idleTimeoutMs <= 0) return;
    if (!this.session || !this.session.ready || this.session.closing) return;
    if (this.state.status !== "stopped" || this.session.pending.size > 0) return;
    this.idleTimer = setTimeout(() => {
      this.idleTimer = null;
      void this.shutdownSidecarForIdle();
    }, this.idleTimeoutMs);
    this.idleTimer.unref?.();
  }

  private async shutdownSidecarForIdle(): Promise<void> {
    if (this.disposed || this.state.status !== "stopped") return;
    const session = this.session;
    if (!session || session.closing || session.pending.size > 0) return;
    this.log(`window sync sidecar idle for ${this.idleTimeoutMs}ms while stopped; shutting down to release resources`);
    await this.terminateSession(session, "Synchronizer sidecar stopped due to idle timeout");
  }

  private async terminateSession(session: SidecarSession, pendingErrorMessage: string): Promise<void> {
    if (session.closing) return;
    this.clearIdleTimer();
    session.closing = true;
    if (this.session === session) {
      this.session = null;
    }
    this.lastSyncedSignature = null;

    for (const [, pending] of session.pending) {
      clearTimeout(pending.timer);
      pending.reject(new WindowSyncError(pendingErrorMessage, 503));
    }
    session.pending.clear();

    try {
      const payload = `${JSON.stringify({ id: "shutdown", cmd: "shutdown", params: {} })}\n`;
      await session.proc.stdin.write(payload);
      await session.proc.stdin.flush?.();
      await session.proc.stdin.end?.();
    } catch {}

    let killTimer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<"timeout">((resolveTimeout) => {
      killTimer = setTimeout(() => resolveTimeout("timeout"), 1_500);
    });
    const outcome = await Promise.race([
      session.proc.exited.then(() => "exited" as const).catch(() => "exited" as const),
      timeout,
    ]);
    if (killTimer) clearTimeout(killTimer);

    if (outcome === "timeout") {
      try {
        session.proc.kill();
      } catch {}
      await Promise.race([
        session.proc.exited.catch(() => {}),
        new Promise<void>((r) => setTimeout(r, 500)),
      ]);
    }
  }

  /** Cleanly shut down the sidecar process (idempotent). */
  dispose(): Promise<void> {
    if (this.disposePromise) return this.disposePromise;
    this.disposed = true;
    this.clearIdleTimer();
    process.off("exit", this.onProcessExit);
    this.disposePromise = this.runDispose();
    return this.disposePromise;
  }

  private async runDispose(): Promise<void> {
    const activeSpawn = this.spawnPromise;
    if (activeSpawn) {
      await activeSpawn.catch(() => {});
    }
    const session = this.session;
    if (!session) {
      this.resetStoppedState(null);
      return;
    }

    await this.terminateSession(session, "Synchronizer controller disposed");
    this.resetStoppedState(null);
  }

  private resetStoppedState(lastError: string | null): void {
    this.state = {
      status: "stopped",
      masterProfileId: null,
      slaveProfileIds: [],
      activeSlaveCount: 0,
      floatingBarVisible: false,
      config: { ...this.config },
      lastError,
    };
  }

  private applySidecarSnapshot(raw: unknown, syncConfigFromSidecar: boolean): void {
    if (!isPlainObject(raw)) return;
    const status: SyncEngineStatus =
      raw.status === "running" || raw.status === "paused" || raw.status === "stopped"
        ? raw.status
        : this.state.status;
    const masterProfileId =
      raw.masterProfileId === null
        ? null
        : typeof raw.masterProfileId === "string"
          ? raw.masterProfileId
          : this.state.masterProfileId;
    const slaveProfileIds = Array.isArray(raw.slaveProfileIds)
      ? raw.slaveProfileIds.map(String)
      : this.state.slaveProfileIds;
    const activeSlaveCount =
      typeof raw.activeSlaveCount === "number" && Number.isFinite(raw.activeSlaveCount)
        ? Math.max(0, Math.trunc(raw.activeSlaveCount))
        : slaveProfileIds.length;
    const floatingBarVisible =
      typeof raw.floatingBarVisible === "boolean"
        ? raw.floatingBarVisible
        : this.state.floatingBarVisible;
    const lastError =
      raw.lastError === null
        ? null
        : typeof raw.lastError === "string"
          ? raw.lastError
          : this.state.lastError;

    if (syncConfigFromSidecar && isPlainObject(raw.config)) {
      const sidecarConfig = parseStoredSyncConfig(JSON.stringify(raw.config));
      if (!configsEqual(sidecarConfig, this.config)) {
        this.persistConfig(sidecarConfig);
      }
    }

    if (status === "stopped") {
      this.lastSyncedSignature = null;
    }

    this.state = {
      status,
      masterProfileId: status === "stopped" ? null : masterProfileId,
      slaveProfileIds: status === "stopped" ? [] : slaveProfileIds,
      activeSlaveCount: status === "stopped" ? 0 : activeSlaveCount,
      floatingBarVisible,
      config: { ...this.config },
      lastError,
    };
  }


  setApiBaseUrl(url: string): void {
    const trimmed = url.trim().replace(/\/+$/, "");
    if (trimmed) this.apiBaseUrl = assertLoopbackApiBaseUrl(trimmed);
  }

  setApiTokenProvider(provider: () => string): void {
    this.apiTokenProvider = provider;
  }

  /** Opens the synchronizer as its own window, or wakes the one already running via mlio-sync-engine's native .NET single-instance pipe. */
  async openStandaloneWindow(selectedIds?: string[]): Promise<void> {
    if (this.hostPlatform !== "win32") {
      throw new WindowSyncError(UNSUPPORTED_SYNC_PLATFORM_REASON, 400);
    }
    if (this.openingStandalonePromise) {
      return this.openingStandalonePromise;
    }

    const ids = (selectedIds ?? []).map((id) => id.trim()).filter((id) => id.length > 0);
    const task = (async () => {
      const binaryPath = this.resolveBinaryPath();
      if (!binaryPath) {
        throw new WindowSyncError("Synchronizer engine binary (mlio-sync-engine.exe) is not installed", 503);
      }
      const args = ["--api-url", this.apiBaseUrl];
      if (ids.length > 0) args.push("--select", ids.join(","));
      args.push("--parent-pid", String(this.parentPid));
      const runViaBun = isScriptPath(binaryPath);
      const includeMockVars = runViaBun || this.binaryArgs.some((a) => isScriptPath(a));
      const argv = runViaBun
        ? [process.execPath, ...this.binaryArgs, binaryPath, ...args]
        : [binaryPath, ...this.binaryArgs, ...args];
      try {
        const apiToken = this.apiTokenProvider ? this.apiTokenProvider().trim() : "";
        const proc = Bun.spawn(argv, {
          stdin: "ignore",
          stdout: "ignore",
          stderr: "ignore",
          windowsHide: false,
          env: buildSyncChildEnv(includeMockVars, {
            ...(apiToken ? { MLIONIX_LOCAL_API_TOKEN: apiToken } : {}),
            ...(runViaBun ? { BUN_BE_BUN: "1" } : {}),
          }),
        }) as { unref?: () => void };
        proc.unref?.();
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        throw new WindowSyncError(`Failed to open synchronizer window: ${detail}`, 500);
      }
    })();

    this.openingStandalonePromise = task;
    try {
      await task;
    } finally {
      if (this.openingStandalonePromise === task) {
        this.openingStandalonePromise = null;
      }
    }
  }

  private async ensureSidecar(forCmd: string): Promise<SidecarSession> {
    if (this.disposed) {
      throw new WindowSyncError("Synchronizer controller has been shut down", 503);
    }
    if (this.hostPlatform !== "win32") {
      throw new WindowSyncError(UNSUPPORTED_SYNC_PLATFORM_REASON, 400);
    }
    this.clearIdleTimer();
    if (this.session && this.session.ready && !this.session.closing) {
      return this.session;
    }
    if (this.spawnPromise) {
      return this.spawnPromise;
    }

    const binaryPath = this.resolveBinaryPath();
    if (!binaryPath) {
      throw new WindowSyncError("Synchronizer engine binary (mlio-sync-engine.exe) is not installed", 503);
    }

    const spawning = this.spawnSidecarSession(binaryPath, forCmd).finally(() => {
      if (this.spawnPromise === spawning) {
        this.spawnPromise = null;
      }
    });
    this.spawnPromise = spawning;
    return spawning;
  }

  private async spawnSidecarSession(binaryPath: string, forCmd: string): Promise<SidecarSession> {
    const runViaBun = isScriptPath(binaryPath);
    const includeMockVars = runViaBun || this.binaryArgs.some((a) => isScriptPath(a));
    const argv = runViaBun
      ? [process.execPath, ...this.binaryArgs, binaryPath, "--sidecar", "--parent-pid", String(this.parentPid)]
      : [binaryPath, ...this.binaryArgs, "--sidecar", "--parent-pid", String(this.parentPid)];

    this.log(`spawning window sync sidecar: ${argv[0]}`);

    let proc: SidecarProcessHandle;
    try {
      const apiToken = this.apiTokenProvider ? this.apiTokenProvider().trim() : "";
      proc = Bun.spawn(argv, {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        windowsHide: true,
        env: buildSyncChildEnv(includeMockVars, {
          ...(apiToken ? { MLIONIX_LOCAL_API_TOKEN: apiToken } : {}),
          ...(runViaBun ? { BUN_BE_BUN: "1" } : {}),
        }),
      }) as unknown as SidecarProcessHandle;
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      this.state.lastError = `Failed to spawn synchronizer sidecar: ${detail}`;
      throw new WindowSyncError(this.state.lastError, 500);
    }

    let readySnapshot: unknown = null;
    let resolveReady!: () => void;
    let rejectReady!: (error: Error) => void;
    const readyPromise = new Promise<void>((res, rej) => {
      resolveReady = res;
      rejectReady = rej;
    });

    const session: SidecarSession = {
      proc,
      ready: false,
      closing: false,
      pending: new Map(),
      stderrTail: "",
      rejectReady,
    };
    this.session = session;

    void this.consumeStderr(session);
    void this.consumeStdout(session, (snapshot) => {
      readySnapshot = snapshot;
      session.ready = true;
      session.rejectReady = undefined;
      resolveReady();
    });
    void this.monitorProcessExit(session);

    let readyTimer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        readyPromise,
        new Promise<never>((_, reject) => {
          readyTimer = setTimeout(() => {
            reject(new WindowSyncError(`Synchronizer sidecar did not report ready within ${this.readyTimeoutMs}ms`, 504));
          }, this.readyTimeoutMs);
        }),
      ]);
    } catch (error) {
      session.closing = true;
      if (this.session === session) {
        this.session = null;
      }
      try {
        proc.kill();
      } catch {}
      const message = error instanceof Error ? error.message : String(error);
      this.resetStoppedState(message);
      throw error instanceof WindowSyncError ? error : new WindowSyncError(message, 500);
    } finally {
      if (readyTimer) clearTimeout(readyTimer);
    }

    // Clear stale crash errors after a healthy respawn handshake.
    this.state.lastError = null;

    // If persisted SQLite config differs from the sidecar's startup defaults and the
    // caller's command isn't already carrying the full config, push it immediately.
    if (forCmd !== "start" && forCmd !== "updateConfig") {
      const sidecarInitial = isPlainObject(readySnapshot) && isPlainObject(readySnapshot.config)
        ? parseStoredSyncConfig(JSON.stringify(readySnapshot.config))
        : { ...DEFAULT_SYNC_CONFIG };
      if (!configsEqual(sidecarInitial, this.config)) {
        await this.sendCommandOnSession(session, "updateConfig", { config: { ...this.config } }).catch(() => {});
      }
    }

    return session;
  }

  private async consumeStderr(session: SidecarSession): Promise<void> {
    try {
      const reader = session.proc.stderr.getReader();
      const decoder = new TextDecoder("utf-8");
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        if (value) {
          session.stderrTail = (session.stderrTail + decoder.decode(value, { stream: true })).slice(-2048);
        }
      }
    } catch {}
  }

  private async consumeStdout(
    session: SidecarSession,
    onReady: (snapshot: unknown) => void,
  ): Promise<void> {
    const decoder = new TextDecoder("utf-8");
    let buffer = "";
    try {
      const reader = session.proc.stdout.getReader();
      while (true) {
        const { value, done } = await reader.read();
        if (done) {
          buffer += decoder.decode();
          break;
        }
        if (!value) continue;
        buffer += decoder.decode(value, { stream: true });
        let newlineIdx: number;
        while ((newlineIdx = buffer.indexOf("\n")) >= 0) {
          const line = buffer.slice(0, newlineIdx).replace(/\r$/, "").trim();
          buffer = buffer.slice(newlineIdx + 1);
          if (line) {
            this.handleSidecarLine(session, line, onReady);
          }
        }
      }
      const trailing = buffer.replace(/\r$/, "").trim();
      if (trailing) {
        this.handleSidecarLine(session, trailing, onReady);
      }
    } catch (error) {
      if (!session.closing) {
        this.log(`window sync stdout read error: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  private handleSidecarLine(
    session: SidecarSession,
    line: string,
    onReady: (snapshot: unknown) => void,
  ): void {
    if (session.closing) return;
    let msg: Record<string, unknown>;
    try {
      const parsed = JSON.parse(line);
      if (!isPlainObject(parsed)) return;
      msg = parsed;
    } catch {
      return;
    }

    if (msg.type === "event") {
      if (msg.event === "ready") {
        // Keep persisted SQLite config authoritative on initial handshake.
        this.applySidecarSnapshot(msg.state, false);
        if (!session.ready) {
          onReady(msg.state);
        }
        return;
      }
      if (msg.event === "stateChanged") {
        this.applySidecarSnapshot(msg.state, true);
        return;
      }
      if (msg.event === "syncEvent") {
        this.recordSyncReceiptEvent(msg.payload);
        return;
      }
      return;
    }

    if (msg.type === "response" && typeof msg.id === "string") {
      const ok = msg.ok === true;
      if (msg.state !== undefined) {
        this.applySidecarSnapshot(msg.state, ok);
      }
      const pending = session.pending.get(msg.id);
      if (!pending) return;
      session.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (ok) {
        pending.resolve({
          state: isPlainObject(msg.state) ? (this.state as SyncStateSnapshot) : undefined,
          data: msg.data,
        });
      } else {
        const errText = typeof msg.error === "string" && msg.error.trim()
          ? msg.error.trim()
          : `Synchronizer command "${pending.cmd}" failed`;
        this.state.lastError = errText;
        pending.reject(new WindowSyncError(errText, 400));
      }
    }
  }

  private async monitorProcessExit(session: SidecarSession): Promise<void> {
    let exitCode = -1;
    try {
      exitCode = await session.proc.exited;
    } catch {}

    if (session.closing || this.disposed) {
      return;
    }

    if (this.session === session) {
      this.session = null;
    }
    this.lastSyncedSignature = null;

    const stderrDetail = session.stderrTail.trim().split(/\r?\n/).pop()?.trim();
    const crashMessage = stderrDetail
      ? `Synchronizer sidecar exited unexpectedly (code ${exitCode}): ${stderrDetail}`
      : `Synchronizer sidecar exited unexpectedly (code ${exitCode})`;

    this.resetStoppedState(crashMessage);

    if (session.rejectReady) {
      const reject = session.rejectReady;
      session.rejectReady = undefined;
      reject(new WindowSyncError(crashMessage, 502));
    }

    for (const [, pending] of session.pending) {
      clearTimeout(pending.timer);
      pending.reject(new WindowSyncError(crashMessage, 502));
    }
    session.pending.clear();
  }

  private async sendActiveCommand(
    cmd: string,
    params: Record<string, unknown>,
  ): Promise<{ state?: SyncStateSnapshot; data?: unknown }> {
    const session = await this.ensureSidecar(cmd);
    return this.sendCommandOnSession(session, cmd, params);
  }

  private async sendCommand(
    cmd: string,
    params: Record<string, unknown>,
  ): Promise<{ state?: SyncStateSnapshot; data?: unknown }> {
    const session = this.session;
    if (!session || !session.ready || session.closing) {
      throw new WindowSyncError("Synchronizer sidecar is not running", 400);
    }
    this.clearIdleTimer();
    try {
      return await this.sendCommandOnSession(session, cmd, params);
    } finally {
      this.refreshIdleTimer();
    }
  }

  private sendCommandOnSession(
    session: SidecarSession,
    cmd: string,
    params: Record<string, unknown>,
  ): Promise<{ state?: SyncStateSnapshot; data?: unknown }> {
    const id = `req_${++this.requestSeq}`;
    return new Promise((resolveReq, rejectReq) => {
      const timer = setTimeout(() => {
        session.pending.delete(id);
        const errText = `Synchronizer command "${cmd}" timed out after ${this.commandTimeoutMs}ms`;
        this.state.lastError = errText;
        rejectReq(new WindowSyncError(errText, 504));
      }, this.commandTimeoutMs);

      session.pending.set(id, {
        cmd,
        resolve: resolveReq,
        reject: rejectReq,
        timer,
      });

      const line = `${JSON.stringify({ id, cmd, params })}\n`;
      Promise.resolve()
        .then(async () => {
          await session.proc.stdin.write(line);
          await session.proc.stdin.flush?.();
        })
        .catch((error) => {
          if (!session.pending.has(id)) return;
          session.pending.delete(id);
          clearTimeout(timer);
          const detail = error instanceof Error ? error.message : String(error);
          const errText = `Failed to write "${cmd}" to synchronizer sidecar: ${detail}`;
          this.state.lastError = errText;
          rejectReq(new WindowSyncError(errText, 502));
        });
    });
  }
}
