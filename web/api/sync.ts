import { apiJson } from "./http.ts";

// ---- Multi-Window Synchronizer (/ui/api/sync/*) -----------------------------

export type SyncDelayRule = "Serial" | "Random";
export type SyncSortRule = "SerialAsc" | "SerialDesc" | "LaunchOrder" | "Random";
export type SyncMasterPosition = "AlwaysFirst" | "FollowSortOrder" | "FixedIndex";
export type SyncAutoTileMode = "None" | "Uniform" | "MasterLeft" | "Cascade";
export type SyncLayoutMode = "Uniform" | "Cascade" | "MasterLeft" | "Custom" | "UnifySize" | "BringAllToFront";
export type SyncBatchInputMode = "Sequential" | "Same" | "RandomNumber";
export type SyncTabAction = "UnifyToMaster" | "CloseOther" | "CloseCurrent" | "CloseBlank" | "OpenSameUrl" | "OpenDifferentUrls";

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

export interface SyncConfig {
  syncKeyboard: boolean;
  syncMouseClick: boolean;
  syncMouseWheel: boolean;
  syncMouseMove: boolean;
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
  masterPosition?: SyncMasterPosition;
  masterFixedIndex?: number;
  hotkeys?: SyncHotkeys;
  avoidRegion?: SyncAvoidRegion;
  customLayout?: SyncCustomLayout;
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

export interface SyncStatus {
  supported: boolean;
  binaryReady: boolean;
  unsupportedReason?: string;
  status: "stopped" | "running" | "paused";
  masterProfileId: string | null;
  slaveProfileIds: string[];
  activeSlaveCount: number;
  floatingBarVisible: boolean;
  config: SyncConfig;
  lastError: string | null;
  runningProfiles: SyncRunningProfile[];
  lastEvent?: SyncReceiptEvent | null;
  perWindowHealth?: Record<string, SyncWindowHealth>;
}

async function syncRequest(path: string, init?: RequestInit): Promise<SyncStatus> {
  const response = await fetch(path, init);
  const body = await apiJson(response, path);
  if (!response.ok || body?.ok !== true || !body?.sync) {
    throw new Error(typeof body?.error === "string" && body.error ? body.error : "Window synchronizer request failed");
  }
  return body.sync as SyncStatus;
}

export function fetchSyncStatus(signal?: AbortSignal): Promise<SyncStatus> {
  return syncRequest("/ui/api/sync/status", { cache: "no-store", signal });
}

export async function fetchSyncEvents(afterSeq = 0, signal?: AbortSignal): Promise<{
  events: SyncReceiptEvent[];
  lastSeq: number;
  lastEvent: SyncReceiptEvent | null;
  perWindowHealth: Record<string, SyncWindowHealth>;
}> {
  const path = afterSeq > 0 ? `/ui/api/sync/events?after=${Math.trunc(afterSeq)}` : "/ui/api/sync/events";
  const response = await fetch(path, { cache: "no-store", signal });
  const body = await apiJson(response, path);
  if (!response.ok || body?.ok !== true) {
    throw new Error(typeof body?.error === "string" && body.error ? body.error : "Failed to fetch sync events");
  }
  return {
    events: Array.isArray(body.events) ? body.events : [],
    lastSeq: typeof body.lastSeq === "number" ? body.lastSeq : 0,
    lastEvent: body.lastEvent ?? null,
    perWindowHealth: body.perWindowHealth ?? {},
  };
}

export function startSync(input: {
  masterProfileId: string;
  slaveProfileIds: string[];
  config?: Partial<SyncConfig>;
}): Promise<SyncStatus> {
  return syncRequest("/ui/api/sync/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function pauseSync(): Promise<SyncStatus> {
  return syncRequest("/ui/api/sync/pause", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
}

export function resumeSync(): Promise<SyncStatus> {
  return syncRequest("/ui/api/sync/resume", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
}

export function stopSync(): Promise<SyncStatus> {
  return syncRequest("/ui/api/sync/stop", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
}

export function updateSyncConfig(config: Partial<SyncConfig>): Promise<SyncStatus> {
  return syncRequest("/ui/api/sync/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ config }),
  });
}

export function applySyncLayout(input: {
  mode: SyncLayoutMode;
  profileIds?: string[];
  masterProfileId?: string;
  rows?: number;
  cols?: number;
  startX?: number;
  startY?: number;
  gapX?: number;
  gapY?: number;
}): Promise<SyncStatus> {
  return syncRequest("/ui/api/sync/layout", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function sendSyncBatchInput(input: {
  mode: SyncBatchInputMode;
  profileIds?: string[];
  entries?: Array<{ profileId: string; text: string }>;
  sameText?: string;
  randomMin?: number;
  randomMax?: number;
  randomDecimals?: number;
  clearFirst?: boolean;
  pressEnter?: boolean;
}): Promise<SyncStatus> {
  return syncRequest("/ui/api/sync/batch-input", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function applySyncTabs(input: {
  action: SyncTabAction;
  masterProfileId?: string;
  profileIds?: string[];
  url?: string;
  urls?: string[];
}): Promise<SyncStatus> {
  return syncRequest("/ui/api/sync/tabs", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
}

export function setSyncFloatingBar(visible: boolean): Promise<SyncStatus> {
  return syncRequest("/ui/api/sync/floating-bar", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ visible }),
  });
}


export interface ClearCacheTypes {
  localStorage?: boolean;
  indexedDB?: boolean;
  extensions?: boolean;
  extensionData?: boolean;
  cookie?: boolean;
}

export async function clearProfilesCache(ids: string[], types: ClearCacheTypes): Promise<{ results: Record<string, boolean> }> {
  const path = "/ui/api/profiles/clear-cache";
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids, types }),
  });
  const body = await apiJson(response, path);
  if (!response.ok || body?.ok !== true || !body.results || typeof body.results !== "object") {
    throw new Error(typeof body?.error === "string" && body.error ? body.error : "Could not clear profile cache");
  }
  return { results: body.results as Record<string, boolean> };
}

export async function openSyncPopupWindow(ids?: string[]): Promise<void> {
  const path = "/ui/api/sync/open-window";
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids: ids ?? [] }),
  });
  const body = await apiJson(response, path);
  if (!response.ok || body?.ok !== true) {
    throw new Error(typeof body?.error === "string" && body.error ? body.error : "Could not open the window synchronizer");
  }
}

export type BatchUpdateAction =
  | { kind: "kernel"; engine: "chromium" | "firefox"; chromiumRuntime?: "mlionix" | ""; chromiumVersion?: string }
  | { kind: "startup"; startupMode: "last" | "urls"; startupUrls?: string[] }
  | { kind: "fingerprint_random" }
  | {
      kind: "fingerprint_params";
      timezone?: { mode: "ip" | "custom"; value?: string };
      locale?: { mode: "ip" | "custom"; value?: string };
      webRtcMode?: "inherit" | "disable_non_proxied_udp_only" | "proxy_ip" | "real";
      hardwareMode?: "keep" | "auto_coherent";
    }
  | {
      kind: "custom_name";
      scope: "selected" | "all";
      mode: "asc" | "desc" | "fixed" | "random";
      prefix?: string;
      start?: number;
      fixedValue?: string;
      randomLength?: number;
    }
  | {
      kind: "access_control";
      muteAudio: boolean;
      blockVideo: boolean;
      blockImagesOverKb: number;
    }
  | { kind: "os"; platformOs: "windows" | "macos" | "linux" }
  | { kind: "window_appearance"; windowAppearance: "system" | "light" | "dark" };

export async function batchUpdateProfiles(
  ids: string[],
  action: BatchUpdateAction,
): Promise<{ ok: boolean; updated: number; errors: Array<{ id: string; error: string }> }> {
  const path = "/ui/api/profiles/batch-update";
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids, action }),
  });
  const body = await apiJson(response, path);
  if (!response.ok || body?.ok === false) {
    throw new Error(typeof body?.error === "string" && body.error ? body.error : "批量修改失败");
  }
  return {
    ok: body.ok !== false,
    updated: Number(body.updated ?? 0),
    errors: Array.isArray(body.errors) ? body.errors : [],
  };
}
