/** Typed client for the dashboard's /ui/api/* endpoints. */

function getDesktopUiNonce(): string {
  try {
    const v = (globalThis as unknown as { __MLIONIX_UI_NONCE__?: unknown }).__MLIONIX_UI_NONCE__;
    return typeof v === "string" ? v.trim() : "";
  } catch {
    return "";
  }
}

let activeWorkspaceScope: "main" | "temp" = "main";

export function getActiveWorkspaceScope(): "main" | "temp" {
  return activeWorkspaceScope;
}

export function setActiveWorkspaceScope(scope: "main" | "temp"): void {
  activeWorkspaceScope = scope;
}

if (typeof globalThis.fetch === "function" && !(globalThis.fetch as { __mlionixUiNonceWrapped?: boolean }).__mlionixUiNonceWrapped) {
  const nativeFetch = globalThis.fetch.bind(globalThis);
  const wrappedFetch = ((input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const nonce = getDesktopUiNonce();
    const scope = activeWorkspaceScope;
    if (!nonce && scope === "main") return nativeFetch(input, init);
    const urlStr = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    let pathname = "";
    try {
      const origin = typeof globalThis.location?.origin === "string" ? globalThis.location.origin : "http://127.0.0.1";
      pathname = new URL(urlStr, origin).pathname;
    } catch {
      pathname = urlStr;
    }
    if (!pathname.startsWith("/ui/api/")) return nativeFetch(input, init);
    const headers = new Headers(input instanceof Request ? input.headers : undefined);
    if (init?.headers) {
      new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    }
    if (nonce && !headers.has("X-MlioNix-UI-Nonce")) {
      headers.set("X-MlioNix-UI-Nonce", nonce);
    }
    if (scope === "temp" && !headers.has("X-MlioNix-Workspace-Scope")) {
      headers.set("X-MlioNix-Workspace-Scope", "temp");
    }
    return nativeFetch(input, { ...init, headers });
  }) as typeof globalThis.fetch & { __mlionixUiNonceWrapped?: boolean };
  wrappedFetch.__mlionixUiNonceWrapped = true;
  globalThis.fetch = wrappedFetch;
}

export interface WorkspaceCountsResponse {
  ok: boolean;
  main: { total: number; running: number };
  temp: { total: number; running: number };
}

export async function fetchWorkspaceCounts(): Promise<WorkspaceCountsResponse> {
  const res = await fetch("/ui/api/workspace-counts", { cache: "no-store" });
  if (!res.ok) throw new Error(`workspace-counts failed (${res.status})`);
  return (await res.json()) as WorkspaceCountsResponse;
}

import type {
  AiUsageResponse,
  CreateSupportRequest,
  CreateSupportResponse,
  Supporter,
  SupportTier,
  UpdateSupportProfileRequest,
} from "../contracts/cloud-v1.ts";
import type {
  AgentBatchItem,
  AgentBatchItemStatus,
  AgentBatchRun,
  AgentBatchStatus,
  AgentBatchStep,
  AgentBrowserUseConfig,
  AgentConversation,
  AgentConversationSummary,
  AgentMessage,
  AgentModelRoles,
  AgentPendingApproval,
  AgentReasoningEffort,
  AgentReasoningFormat,
  AgentSettingsView,
  AgentToolApprovalDecision,
} from "../agent-runner.ts";
import type { AuthorizedChat, ChannelsSnapshot, DingTalkChannelInput, DingTalkChannelView, FeishuChannelInput, FeishuChannelView, FeishuDomain, PairingCodeView, TelegramChannelInput, TelegramChannelView, WeComChannelInput, WeComChannelView } from "../channels/types.ts";
import type { RuntimeDownload } from "../runtime-download.ts";
import type { FolderInfo } from "../folders.ts";
import {
  CLOUD_DIAGNOSTIC_TYPES,
  type CloudDiagnosticEvent,
} from "../cloud-diagnostics.ts";
import {
  parseAccessControlPreset,
  parseBrowserUiLocaleSettings,
  parseCacheManagementSettings,
  parseExtensionShareSettings,
  parseDownloadSettings,
  parseIpChannelSettings,
  parseSimulatedPasteSettings,
  parseStartupPreset,
  parseTranslateSettings,
  parseWebRtcSettings,
  type AccessControlPresetSettings,
  type BrowserUiLocaleSettings,
  type CacheManagementSettings,
  type ExtensionShareSettings,
  type DownloadSettings,
  type IpChannelSettings,
  type IpLookupChannel,
  type SimulatedPasteSettings,
  type StartupPresetSettings,
  type TranslateSettings,
  type WebRtcProxyMode,
  type WebRtcSettings,
} from "../settings-presets.ts";

export type { CloudDiagnosticEvent } from "../cloud-diagnostics.ts";
export type { RuntimeDownload } from "../runtime-download.ts";

export type HealthStatus = "suspended" | "alive" | "no_data";

export interface UiProfileProxyCheck {
  status: "working" | "unstable" | "failed" | "unavailable";
  ip?: string;
  country?: string;
  region?: string;
  city?: string;
  reason?: string;
  checkedAt: number;
}

export interface UiProfile {
  id: string;
  name: string;
  /** Browser family. Legacy profiles without a value are Chromium. */
  engine: "chromium" | "firefox";
  /** "mlionix" is the opt-in Chromium 155 beta; absent is CloakBrowser. */
  chromiumRuntime?: "mlionix";
  group: string;
  /** Canonical account platform domain, or "" (none). */
  platform: string;
  /** Free-form custom tags. */
  tags: string[];
  proxy: string | null;
  proxyError?: string;
  /** Persisted result of the most recent inline proxy check on this profile (F4). */
  proxyCheck?: UiProfileProxyCheck;
  timezone: string;
  cookieCount: number;
  seeded: boolean;
  screen: string;
  mobilePersona?: boolean;
  has2fa: boolean;
  /** Store serial (SQLite rowid). Absent in Cloud mode, where the roster is remote. */
  serial?: number | null;
  /** Creation time, ms. 0 or absent when unknown. */
  createdAt?: number;
  /** Most recent launch, ms. 0 or absent when never opened here. */
  lastOpenAt?: number;
  /** Operator-chosen "custom NO."; "" when the serial is used instead. */
  customNo?: string;
  /** Operator notes/remarks (F3). */
  notes?: string;
  running: boolean;
  /** True when launched by the AI Assistant / Agent control layer. */
  aiManaged?: boolean;
  /** The open browser runs with an older proxy or fingerprint than the saved one. */
  restartPending?: boolean;
  /** Local mode: cookies added while closed; the next start sets them. */
  pendingCookieCount?: number;
  debugPort?: number;
  startedAt?: number;
  /** Remote (hub) mode only: who currently has it open elsewhere, if anyone. */
  lockedBy?: string | null;
  permission?: "view" | "edit";
  version?: number;
  hasSession?: boolean;
  /** Cloud mode: a session Cloud refused that is still recoverable from this device. */
  parkedSession?: { savedAt: number; reason: string | null };
  /** Cloud mode: since when Cloud holds an older copy (uploads keep failing, or it closed without its final capture). */
  cloudUnsavedSince?: number;
  healthStatus?: HealthStatus;
  healthObservedAt?: number | null;
  /**
   * Whether the last launch's measured fingerprint still matches the one an
   * import claimed. Null when nothing was imported to check against — that is
   * "unknown", not "verified".
   */
  fpVerdict?: FingerprintVerdict | null;
  /** ISO-8601 instant of the last measurement; "" if never launched. */
  fpCapturedAt?: string;
}

export interface FingerprintDifference {
  field: string;
  expected: string;
  observed: string;
}

export interface FingerprintVerdict {
  verdict: "match" | "mismatch";
  differences: FingerprintDifference[];
}

export interface HealthSource {
  sourceId: string;
  lastSnapshotAt: number;
  stale: boolean;
}

export interface UiRoster {
  profiles: UiProfile[];
  healthSources: HealthSource[];
  groups: string[];
  folders?: FolderInfo[];
}

export interface DiagnoseReport {
  generatedAt: number;
  analysis: { verdicts: string[] };
}

export interface HealthResult { ok: boolean; version: string; root: string; logDir?: string; }

export interface AppModeConfig {
  version: 1;
  mode: "unconfigured" | "local" | "cloud";
  cloudUrl?: string;
  localAnalytics: boolean;
  /** The user hid the Services page from the sidebar. */
  restartRequired?: boolean;
  legacyRemote?: boolean;
  /** Set when this host runs every Chromium profile on one runtime, so there is no version to choose. */
  chromiumRuntime?: "mlionix";
  /** Set when this computer can run Chromium 155: the New profile dialog then starts on it. */
  defaultChromiumRuntime?: "mlionix";
  /** The engine of new profiles on this computer: Chromium on Windows, Firefox on macOS and Linux. Absent in legacy Remote mode. */
  defaultEngine?: "chromium" | "firefox";
}

export async function fetchAppMode(): Promise<AppModeConfig> {
  const path = "/ui/api/app-mode";
  const response = await fetch(path);
  const body = await apiJson(response, path);
  if (body.mode !== "unconfigured" && body.mode !== "local" && body.mode !== "cloud") {
    throw new Error(body.error || "MlioNix returned an invalid application mode");
  }
  return body as AppModeConfig;
}

/** Shell UI language (BCP47 tag), persisted server-side: localStorage is
 *  origin-scoped and the desktop shell serves the UI from a random loopback
 *  port each launch. */
export async function fetchShellLanguage(): Promise<string | null> {
  const path = "/ui/api/shell-language";
  const response = await fetch(path);
  const body = await apiJson(response, path);
  return typeof body.language === "string" && body.language.length > 0 ? body.language : null;
}

export async function saveShellLanguage(language: string): Promise<void> {
  const path = "/ui/api/shell-language";
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ language }),
  });
  const body = await apiJson(response, path);
  if (!response.ok || body.ok !== true) throw new Error(body.error || "Could not save language preference");
}

export async function selectAppMode(mode: "local" | "cloud"): Promise<any> {
  const path = "/ui/api/app-mode";
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ mode }),
  });
  const body = await apiJson(response, path);
  if (!response.ok || body.ok !== true) throw new Error(body.error || "Could not save MlioNix mode");
  return body;
}

export async function fetchCloudEvents(): Promise<CloudDiagnosticEvent[]> {
  const path = "/ui/api/cloud-events";
  const response = await fetch(path);
  const body = await apiJson(response, path);
  if (!response.ok || !Array.isArray(body.events)) {
    throw new Error("Cloud diagnostics are unavailable");
  }
  const knownTypes = new Set<string>(CLOUD_DIAGNOSTIC_TYPES);
  return body.events.map((event: unknown) => {
    if (!event || typeof event !== "object") throw new Error("Cloud diagnostics returned invalid data");
    const keys = Object.keys(event as object).sort();
    const timestamp = (event as any).timestamp;
    const type = (event as any).type;
    if (
      keys.join(",") !== "timestamp,type" ||
      !Number.isFinite(timestamp) ||
      !Number.isFinite(new Date(timestamp).getTime()) ||
      !knownTypes.has(type)
    ) {
      throw new Error("Cloud diagnostics returned invalid data");
    }
    return { timestamp, type } as CloudDiagnosticEvent;
  });
}

/** Browser runtimes downloading now, with the bytes received so far. */
export interface ChromiumKernelEntry {
  id: string;
  major: number;
  version: string;
  label: string;
  dir: string;
  url: string;
  size: number;
  releasedAt: string;
  notes: string;
  source: "builtin" | "manifest" | "local";
  installed: boolean;
  isLatest: boolean;
}

export interface ChromiumKernelRegistrySnapshot {
  manifestUrl: string;
  runtimeRoot: string;
  lastCheckedAt: number;
  lastError?: string;
  kernels: ChromiumKernelEntry[];
}

export async function fetchChromiumKernels(): Promise<ChromiumKernelRegistrySnapshot> {
  const res = await fetch("/ui/api/chromium-kernels", { cache: "no-store" });
  const body = await res.json();
  if (!res.ok || body.ok === false) throw new Error(body.error || "获取内核列表失败");
  return {
    manifestUrl: typeof body.manifestUrl === "string" ? body.manifestUrl : "",
    runtimeRoot: typeof body.runtimeRoot === "string" ? body.runtimeRoot : "",
    lastCheckedAt: typeof body.lastCheckedAt === "number" ? body.lastCheckedAt : 0,
    ...(typeof body.lastError === "string" && body.lastError ? { lastError: body.lastError } : {}),
    kernels: Array.isArray(body.kernels) ? body.kernels : [],
  };
}

export async function refreshChromiumKernels(manifestUrl?: string): Promise<ChromiumKernelRegistrySnapshot> {
  const res = await fetch("/ui/api/chromium-kernels/refresh", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(manifestUrl !== undefined ? { manifestUrl } : {}),
  });
  const body = await res.json();
  if (!res.ok || body.ok === false) throw new Error(body.error || "刷新内核清单失败");
  return {
    manifestUrl: typeof body.manifestUrl === "string" ? body.manifestUrl : "",
    runtimeRoot: typeof body.runtimeRoot === "string" ? body.runtimeRoot : "",
    lastCheckedAt: typeof body.lastCheckedAt === "number" ? body.lastCheckedAt : 0,
    ...(typeof body.lastError === "string" && body.lastError ? { lastError: body.lastError } : {}),
    kernels: Array.isArray(body.kernels) ? body.kernels : [],
  };
}

export async function installChromiumKernelById(id: string): Promise<ChromiumKernelRegistrySnapshot> {
  const res = await fetch("/ui/api/chromium-kernels/install", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  const body = await res.json();
  if (!res.ok || body.ok === false) throw new Error(body.error || "下载内核失败");
  return {
    manifestUrl: typeof body.manifestUrl === "string" ? body.manifestUrl : "",
    runtimeRoot: typeof body.runtimeRoot === "string" ? body.runtimeRoot : "",
    lastCheckedAt: typeof body.lastCheckedAt === "number" ? body.lastCheckedAt : 0,
    kernels: Array.isArray(body.kernels) ? body.kernels : [],
  };
}

export async function deleteChromiumKernelById(id: string): Promise<ChromiumKernelRegistrySnapshot> {
  const res = await fetch("/ui/api/chromium-kernels/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  const body = await res.json();
  if (!res.ok || body.ok === false) throw new Error(body.error || "删除内核失败");
  return {
    manifestUrl: typeof body.manifestUrl === "string" ? body.manifestUrl : "",
    runtimeRoot: typeof body.runtimeRoot === "string" ? body.runtimeRoot : "",
    lastCheckedAt: typeof body.lastCheckedAt === "number" ? body.lastCheckedAt : 0,
    kernels: Array.isArray(body.kernels) ? body.kernels : [],
  };
}

export async function fetchRuntimeDownloads(): Promise<RuntimeDownload[]> {
  const path = "/ui/api/runtime-downloads";
  const response = await fetch(path);
  const body = await apiJson(response, path);
  if (!response.ok || !Array.isArray(body.downloads)) throw new Error("Browser downloads returned invalid data");
  return body.downloads as RuntimeDownload[];
}

export interface CloudLegalState {
  current: { terms: string; privacy: string; acceptableUse: string };
  accepted: ({ terms: string; privacy: string; acceptableUse: string; acceptedAt: number }) | null;
}

export interface CloudAuthState {
  authenticated: boolean;
  expiresAt?: number;
  user?: { id: string; email?: string };
  workspace?: { id: string; name: string; ownerAccountId: string; role: "owner" | "admin" | "member" };
  legal?: CloudLegalState;
}

export function cloudSessionContextReady(state: CloudAuthState): boolean {
  return state.authenticated && !!state.workspace && !!state.legal;
}

export function cloudWorkspaceReady(state: CloudAuthState | null): boolean {
  const legal = state?.legal;
  return state?.authenticated === true && !!legal?.accepted &&
    legal.accepted.terms === legal.current.terms &&
    legal.accepted.privacy === legal.current.privacy &&
    legal.accepted.acceptableUse === legal.current.acceptableUse;
}

export async function fetchCloudAuth(): Promise<CloudAuthState> {
  const path = "/ui/api/cloud-auth";
  const response = await fetch(path);
  const body = await apiJson(response, path);
  if (!response.ok || body.ok !== true) throw new Error(body.error || "Cloud authentication is unavailable");
  return {
    authenticated: body.authenticated === true,
    expiresAt: body.expiresAt,
    user: body.user,
    workspace: body.workspace,
    legal: body.legal,
  };
}

export type CloudRestoreStage = "auth_refresh" | "cloud_status" | "lifecycle_resume";
export type CloudRestoreCategory = "network" | "service" | "authentication";
export type CloudRestoreCode =
  | "network_unavailable"
  | "service_unavailable"
  | "authentication_invalid"
  | "authentication_required"
  | "email_not_verified"
  | "device_revoked"
  | "membership_revoked"
  | "response_invalid";

export class CloudSessionRestoreError extends Error {
  constructor(
    message: string,
    readonly stage: CloudRestoreStage,
    readonly retryable: boolean,
    readonly category: CloudRestoreCategory,
    readonly code: CloudRestoreCode,
  ) {
    super(message);
    this.name = "CloudSessionRestoreError";
  }
}

const CLOUD_RESTORE_STAGES = new Set<CloudRestoreStage>(["auth_refresh", "cloud_status", "lifecycle_resume"]);
const CLOUD_RESTORE_CATEGORIES = new Set<CloudRestoreCategory>(["network", "service", "authentication"]);
const CLOUD_RESTORE_CODES = new Set<CloudRestoreCode>([
  "network_unavailable",
  "service_unavailable",
  "authentication_invalid",
  "authentication_required",
  "email_not_verified",
  "device_revoked",
  "membership_revoked",
  "response_invalid",
]);

async function cloudAuthAction(action: string, input: Record<string, string | boolean>): Promise<any> {
  const path = `/ui/api/cloud-auth/${action}`;
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const body = await apiJson(response, path);
  if (!response.ok || body.ok !== true) {
    if (
      action === "restore"
      && typeof body.error === "string"
      && CLOUD_RESTORE_STAGES.has(body.stage)
      && typeof body.retryable === "boolean"
      && CLOUD_RESTORE_CATEGORIES.has(body.category)
      && CLOUD_RESTORE_CODES.has(body.code)
    ) {
      throw new CloudSessionRestoreError(body.error, body.stage, body.retryable, body.category, body.code);
    }
    throw new CloudAuthError(body.error || "Cloud authentication failed", typeof body.code === "string" ? body.code : undefined);
  }
  return body;
}

/** A failed Cloud auth action; `code` is the Auth error code, such as email_not_confirmed. */
export class CloudAuthError extends Error {
  constructor(message: string, readonly code?: string) {
    super(message);
    this.name = "CloudAuthError";
  }
}

export const signUpCloud = (email: string, password: string) =>
  cloudAuthAction("signup", { email, password });
export const resendCloudSignUp = (email: string) => cloudAuthAction("resend-signup", { email });
export const verifyCloudSignUp = (email: string, code: string) => cloudAuthAction("verify-signup", { email, code });
export const requestCloudPasswordReset = (email: string) => cloudAuthAction("forgot-password", { email });
export const signInCloud = (email: string, password: string, queueKey?: string) =>
  cloudAuthAction("signin", { email, password, ...(queueKey ? { queueKey } : {}) });
export const restoreCloudSession = (
  refreshToken: string,
  deviceCredential: string,
  queueKey: string,
  resumeLifecycle = false,
) => cloudAuthAction("restore", {
  refreshToken,
  deviceCredential,
  queueKey,
  ...(resumeLifecycle ? { resumeLifecycle: true } : {}),
});
export const forgetCloudSession = () => cloudAuthAction("forget", {});
export const signOutCloud = () => cloudAuthAction("signout", {});
export const acceptCloudLegal = () => cloudAuthAction("accept-legal", {});
export const acceptCloudInvitation = (code: string) => cloudAuthAction("accept-invitation", { code });

export type CloudConnectorState = "active" | "revoked" | "missing" | "disabled";

export interface CloudConnectorResult {
  ok: true;
  state: CloudConnectorState;
  connectorId?: string;
  deviceId?: string;
  url?: string;
  token?: string;
}

async function cloudConnectorAction(
  action: "create" | "status" | "revoke",
  connectorId?: string,
): Promise<CloudConnectorResult> {
  const path = "/ui/api/cloud-connector";
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...(connectorId ? { connectorId } : {}) }),
  });
  const body = await apiJson(response, path);
  if (!response.ok || body.ok !== true) throw new Error(body.error || "Remote MCP settings are unavailable");
  return body as CloudConnectorResult;
}

export const createCloudConnector = () => cloudConnectorAction("create");
export const fetchCloudConnector = (connectorId: string) => cloudConnectorAction("status", connectorId);
export const revokeCloudConnector = (connectorId: string) => cloudConnectorAction("revoke", connectorId);

export interface CloudTeamState {
  folders: Array<FolderInfo & {
    archivedAt: number | null;
    permission: "view" | "edit";
    extensionDefaults: string[];
  }>;
  members: Array<{
    accountId: string; email: string; role: "owner" | "admin" | "member"; joinedAt: number;
    grants: Array<{ folderName: string; accountId: string; permission: "view" | "edit" }>;
    profileGrants?: Array<{ profileId: string; accountId: string; permission: "view" | "edit" }>;
  }>;
  invitations: Array<{
    id: string; email: string; role: "admin" | "member"; expiresAt: number;
    acceptedAt: number | null; revokedAt: number | null; createdAt: number;
  }>;
}

export async function fetchCloudTeam(): Promise<CloudTeamState> {
  const path = "/ui/api/cloud-workspace";
  const response = await fetch(path);
  const body = await apiJson(response, path);
  if (!response.ok || body.ok !== true) throw new Error(body.error || "Cloud team is unavailable");
  return { folders: body.folders, members: body.members, invitations: body.invitations };
}

export async function cloudWorkspaceAction(action: string, input: Record<string, string | null>): Promise<any> {
  const path = "/ui/api/cloud-workspace";
  const response = await fetch(path, {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, ...input }),
  });
  const body = await apiJson(response, path);
  if (!response.ok || body.ok !== true) throw new Error(body.error || "Cloud workspace action failed");
  return body;
}

/** `available: false`: this MlioNix Cloud has no support yet. */
export type SupportStatus =
  | { available: false }
  | { available: true; tiers: SupportTier[]; supporter: Supporter | null; canMonthly: boolean };

/** A failed support request: the Cloud error code (for example `insufficient_balance`) and the HTTP status. */
export class SupportRequestError extends Error {
  constructor(message: string, readonly code: string | undefined, readonly status: number) { super(message); }
}

async function supportRequest(path: string, init?: RequestInit): Promise<any> {
  let response: Response;
  try {
    response = await fetch(path, init ?? { cache: "no-store" });
  } catch {
    throw new SupportRequestError("MlioNix Cloud could not be reached", "network", 0);
  }
  let body: any = null;
  try { body = await response.json(); } catch {}
  if (!response.ok || body?.ok !== true) throw new SupportRequestError(body?.error || "Support request failed", body?.code, response.status);
  return body;
}

export async function fetchSupport(): Promise<SupportStatus> {
  const body = await supportRequest("/ui/api/cloud-support");
  if (body.available !== true || !Array.isArray(body.tiers)) return { available: false };
  return { available: true, tiers: body.tiers, supporter: body.supporter ?? null, canMonthly: body.canMonthly === true };
}

export async function createSupport(request: CreateSupportRequest): Promise<CreateSupportResponse> {
  return supportRequest("/ui/api/cloud-support", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request),
  });
}

export async function updateSupportProfile(fields: UpdateSupportProfileRequest): Promise<Supporter> {
  const body = await supportRequest("/ui/api/cloud-support/profile", {
    method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify(fields),
  });
  return body.supporter;
}

/** Cancels monthly support; the perks stay until they lapse. */
export async function cancelSupportMonthly(): Promise<Supporter> {
  const body = await supportRequest("/ui/api/cloud-support/monthly", {
    method: "DELETE", headers: { "Content-Type": "application/json" }, body: "{}",
  });
  return body.supporter;
}

export async function fetchLogs(): Promise<{ file: string; content: string }> {
  const path = "/ui/api/logs";
  const response = await fetch(path);
  const body = await apiJson(response, path);
  if (body.ok !== true) throw new Error(body.error || "logs are unavailable");
  return { file: String(body.file), content: String(body.content ?? "") };
}

export interface SystemErrorLogFile {
  name: string;
  size: number;
  mtimeMs: number;
}

export interface SystemErrorLogSnapshot {
  dir: string;
  files: SystemErrorLogFile[];
  activeFile: string | null;
  content: string;
}

export async function fetchErrorLogs(): Promise<SystemErrorLogSnapshot> {
  const path = "/ui/api/error-logs";
  const response = await fetch(path, { cache: "no-store" });
  const body = await apiJson(response, path);
  if (!response.ok || body?.ok !== true) {
    throw new Error(typeof body?.error === "string" && body.error ? body.error : "系统错误日志读取失败");
  }
  return {
    dir: String(body.dir ?? ""),
    files: Array.isArray(body.files) ? (body.files as SystemErrorLogFile[]) : [],
    activeFile: typeof body.activeFile === "string" ? body.activeFile : null,
    content: String(body.content ?? ""),
  };
}

export function reportSystemErrorToServer(source: string, message: string, stack?: string): void {
  try {
    void fetch("/ui/api/error-logs/report", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ source, message, stack }),
    }).catch(() => {});
  } catch {}
}

export async function openErrorLogFolder(): Promise<{ dir: string }> {
  const path = "/ui/api/error-logs/open-folder";
  const response = await fetch(path, { method: "POST" });
  const body = await apiJson(response, path);
  if (!response.ok || body?.ok !== true) {
    throw new Error(typeof body?.error === "string" && body.error ? body.error : "无法打开日志文件夹");
  }
  return { dir: String(body.dir ?? "") };
}

export async function fetchHealth(): Promise<HealthResult> {
  const path = "/ui/api/health";
  const response = await fetch(path);
  const body = await apiJson(response, path);
  if (body.ok !== true) throw new Error(body.error || "MlioNix health check failed");
  return { ok: true, version: String(body.version ?? "unknown"), root: String(body.root ?? ""), ...(typeof body.logDir === "string" ? { logDir: body.logDir } : {}) };
}

export interface DiskSpace { freeBytes: number | null; low: boolean }

export async function fetchDiskSpace(): Promise<DiskSpace> {
  const path = "/ui/api/disk-space";
  const body = await apiJson(await fetch(path), path);
  return { freeBytes: typeof body.freeBytes === "number" ? body.freeBytes : null, low: body.low === true };
}

import { apiJson } from "./api/http.ts";
export { apiJson } from "./api/http.ts";

async function post(path: string): Promise<any> {
  const r = await fetch(path, { method: "POST" });
  return apiJson(r, path);
}

export async function fetchProfiles(): Promise<UiRoster> {
  return fetchProfilesAt("/ui/api/profiles");
}

export async function fetchMainProfiles(): Promise<UiRoster> {
  return fetchProfilesAt("/ui/api/profiles?workspaceScope=main");
}

async function fetchProfilesAt(path: string): Promise<UiRoster> {
  const init: RequestInit | undefined =
    typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? { signal: AbortSignal.timeout(20_000) }
      : undefined;
  const r = await fetch(path, init);
  const body = await apiJson(r, path);
  if (!Array.isArray(body.profiles)) throw new Error(body.error || "MlioNix API returned no profile roster");
  return {
    profiles: body.profiles.map((profile: UiProfile) => {
      const engine = profile.engine === "firefox" ? "firefox" : "chromium";
      if (engine === "firefox") {
        const { debugPort: _debugPort, ...firefoxProfile } = profile;
        return { ...firefoxProfile, engine };
      }
      return { ...profile, engine };
    }),
    healthSources: Array.isArray(body.healthSources) ? body.healthSources : [],
    groups: Array.isArray(body.groups) ? body.groups.filter((name: unknown) => typeof name === "string") : [],
    ...(Array.isArray(body.folders) ? { folders: body.folders } : {}),
  };
}

/** Runs `run` one call at a time. `load` resolves after a run that started
 *  after the call (callers waiting meanwhile share one follow-up run), so an
 *  action still sees its own result; `poll` skips while a run is in flight. */
export function serialLoader(
  run: () => Promise<void>,
  timeoutMs = 15_000,
): { load: () => Promise<void>; poll: () => void } {
  let active: { running: Promise<void>; next: Promise<void> | null } | null = null;
  const load = (): Promise<void> => {
    if (active) return active.next ??= active.running.then(load, load);
    let timer: ReturnType<typeof setTimeout> | null = null;
    const guarded = timeoutMs > 0
      ? Promise.race([
          run(),
          new Promise<void>((_, reject) => {
            timer = setTimeout(() => reject(new Error("Request timed out")), timeoutMs);
          }),
        ])
      : run();
    const entry: { running: Promise<void>; next: Promise<void> | null } = {
      running: null as unknown as Promise<void>,
      next: null,
    };
    const running = guarded.finally(() => {
      if (timer !== null) clearTimeout(timer);
      if (active === entry) active = null;
    });
    entry.running = running;
    active = entry;
    return running;
  };
  return { load, poll: () => { if (!active) void load().catch(() => {}); } };
}

export interface ProfileCookieInput {
  name: string;
  value: string;
  domain: string;
  path: string;
}

/**
 * Add one cookie, or pasted cookies (`text`: JSON export or cookies.txt), to profiles. Open
 * browsers get them now; closed profiles get them at their next start.
 */
export async function addProfileCookies(
  ids: string[],
  input: ProfileCookieInput | { text: string },
): Promise<{ ok: boolean; count?: number; live?: number; nextStart?: number; error?: string; errors?: Array<{ id: string; error: string }> }> {
  const path = "/ui/api/profiles/cookies";
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids, ...input }),
  });
  return apiJson(response, path);
}

/** Local mode: the cookies a closed profile sets at its next start (domain and name only). */
export async function fetchPendingCookies(id: string): Promise<{ ok: boolean; cookies?: Array<{ domain: string; name: string }>; error?: string }> {
  const path = `/ui/api/profiles/${encodeURIComponent(id)}/pending-cookies`;
  return apiJson(await fetch(path), path);
}

export async function clearPendingCookies(id: string): Promise<{ ok: boolean; removed?: number; error?: string }> {
  const path = `/ui/api/profiles/${encodeURIComponent(id)}/pending-cookies/clear`;
  return apiJson(await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }), path);
}

export const openProfile = (id: string, force = false) =>
  post(`/ui/api/profiles/${encodeURIComponent(id)}/open${force ? "?force=1" : ""}`);
export const closeProfile = (id: string) => post(`/ui/api/profiles/${encodeURIComponent(id)}/close`);
/** Close and open again, so saved proxy and fingerprint changes apply. */
export async function restartProfile(id: string): Promise<any> {
  const closed = await closeProfile(id);
  if (closed?.ok === false) return closed;
  const opened = await openProfile(id);
  return opened?.ok === false || opened?.warning ? opened : closed;
}
export const raiseProfile = (id: string) => post(`/ui/api/profiles/${encodeURIComponent(id)}/raise`);
/** Opens the MlioNix fingerprint test (`page`: en, ru or zh-cn) in a new tab of a running profile. */
export async function checkFingerprint(id: string, page: string): Promise<any> {
  const path = `/ui/api/profiles/${encodeURIComponent(id)}/check-fingerprint`;
  const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ page }) });
  return apiJson(response, path);
}
export const restoreParkedSession = (id: string) =>
  post(`/ui/api/profiles/${encodeURIComponent(id)}/restore-session`);
export const importInbox = () => post("/ui/api/import");

// ---- Extensions registry ----------------------------------------------------
export type ExtensionSourceType = "chrome_store" | "amo" | "upload";
export type ExtensionScopeMode = "all" | "groups" | "platforms" | "profiles";
export type ExtensionTempScopeMode = "none" | "all" | "profiles";
export type ExtensionPinPolicy = "none" | "pin" | "unpin";
export type ExtensionEnablePolicy = "none" | "auto_enable" | "auto_disable";

export interface Extension {
  id: string;
  name: string;
  engine: "chromium" | "firefox";
  version?: string;
  description?: string;
  provider?: string;
  sourceType?: ExtensionSourceType;
  sourceUrl?: string;
  chromiumId?: string;
  enabled?: boolean;
  scopeMode?: ExtensionScopeMode;
  scopeValues?: string[];
  tempScopeMode?: ExtensionTempScopeMode;
  tempScopeValues?: string[];
  pinPolicy?: ExtensionPinPolicy;
  enablePolicy?: ExtensionEnablePolicy;
  hasIcon?: boolean;
  iconUrl?: string;
  matchedCount?: number;
  createdAt?: number;
}

export interface ExtensionUpdateCheckResult {
  ok: boolean;
  id?: string;
  sourceType?: ExtensionSourceType;
  currentVersion?: string;
  latestVersion?: string;
  hasUpdate?: boolean;
  error?: string;
}

export interface ExtensionUpgradeItemResult {
  id: string;
  name: string;
  status: "upgraded" | "up_to_date" | "skipped_local" | "failed";
  previousVersion?: string;
  version?: string;
  error?: string;
}

/** Firefox add-on IDs are `name@domain` or `{uuid}`; Chrome IDs never contain `@` or braces. */
export const extensionEngine = (id: string): Extension["engine"] => /@|^\{.*\}$/.test(id) ? "firefox" : "chromium";
export async function fetchExtensions(): Promise<Extension[]> {
  const path = "/ui/api/extensions";
  const r = await fetch(path);
  const b = await apiJson(r, path);
  return b.ok ? b.extensions : [];
}
export async function installWebStoreExtension(source: string): Promise<any> {
  const path = "/ui/api/extensions/web-store";
  const r = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ source }),
  });
  return apiJson(r, path);
}
export async function uploadExtensions(files: FileList | File[]): Promise<any> {
  const form = new FormData();
  for (const f of Array.from(files)) form.append("files", f);
  const path = "/ui/api/extensions/upload";
  const r = await fetch(path, { method: "POST", body: form });
  return apiJson(r, path);
}
export async function uploadExtensionUpgrade(upgradeId: string, file: File): Promise<any> {
  const form = new FormData();
  form.append("upgradeId", upgradeId);
  form.append("files", file);
  const path = "/ui/api/extensions/upload";
  const r = await fetch(path, { method: "POST", body: form });
  return apiJson(r, path);
}
export async function fetchTempProfiles(): Promise<UiProfile[]> {
  const path = "/ui/api/profiles?workspaceScope=temp";
  const r = await fetch(path, { headers: { "X-MlioNix-Workspace-Scope": "temp" } });
  const b = await apiJson(r, path);
  return Array.isArray(b?.profiles) ? b.profiles : [];
}

export async function updateExtensionsConfig(
  ids: string[],
  patch: {
    enabled?: boolean;
    scopeMode?: ExtensionScopeMode;
    scopeValues?: string[];
    tempScopeMode?: ExtensionTempScopeMode;
    tempScopeValues?: string[];
    pinPolicy?: ExtensionPinPolicy;
    enablePolicy?: ExtensionEnablePolicy;
  },
): Promise<any> {
  const path = "/ui/api/extensions/config";
  const r = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids, ...patch }),
  });
  return apiJson(r, path);
}
export async function checkExtensionUpdate(id: string): Promise<ExtensionUpdateCheckResult> {
  const path = "/ui/api/extensions/check-update";
  const r = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  return apiJson(r, path);
}
export async function upgradeExtensions(ids: string[]): Promise<{ ok: boolean; results?: ExtensionUpgradeItemResult[]; error?: string }> {
  const path = "/ui/api/extensions/upgrade";
  const r = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  return apiJson(r, path);
}
export async function removeExtension(id: string): Promise<any> {
  const r = await fetch("/ui/api/extensions/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  return apiJson(r, "/ui/api/extensions/delete");
}
export async function removeExtensions(ids: string[]): Promise<any> {
  const r = await fetch("/ui/api/extensions/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  return apiJson(r, "/ui/api/extensions/delete");
}

/** Bulk add/remove one extension across the selected profiles. */
export async function assignExtensionBulk(ids: string[], extensionId: string, op: "add" | "remove"): Promise<any> {
  const r = await fetch("/ui/api/profiles/extensions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids, extensionId, op }),
  });
  return apiJson(r, "/ui/api/profiles/extensions");
}

export interface GroupExtensionDefaults {
  name: string;
  extensions: string[];
  permission: "view" | "edit";
}

export async function fetchGroupExtensionDefaults(): Promise<GroupExtensionDefaults[]> {
  const path = "/ui/api/groups/extensions";
  const response = await fetch(path);
  const body = await apiJson(response, path);
  if (!response.ok || body.ok !== true || !Array.isArray(body.groups)) {
    throw new Error(body.error || "group extension defaults are unavailable");
  }
  return body.groups;
}

export async function setGroupExtensionDefaults(group: string, extensions: string[]): Promise<any> {
  const path = "/ui/api/groups/extensions";
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ group, extensions }),
  });
  return apiJson(response, path);
}

export async function uploadExports(
  files: FileList | File[],
  assign?: { group?: string; platform?: string },
): Promise<any> {
  const form = new FormData();
  for (const f of Array.from(files)) form.append("files", f);
  if (assign?.group) form.append("group", assign.group);
  if (assign?.platform) form.append("platform", assign.platform);
  const path = "/ui/api/import/upload";
  const r = await fetch(path, { method: "POST", body: form });
  return apiJson(r, path);
}

export async function moveProfiles(ids: string[], group: string): Promise<any> {
  const r = await fetch("/ui/api/profiles/move", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids, group }),
  });
  return apiJson(r, "/ui/api/profiles/move");
}

export async function deleteProfiles(ids: string[]): Promise<any> {
  const r = await fetch("/ui/api/profiles/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids }),
  });
  return apiJson(r, "/ui/api/profiles/delete");
}

export interface ProxyCheckInput {
  type?: string;
  host: string;
  port: string;
  user?: string;
  pass?: string;
}

export type ProxyCheckStatus = "working" | "unstable" | "failed" | "unavailable";
export type ProxyCheckReason =
  | "authentication_failed"
  | "timeout"
  | "dns_failed"
  | "unreachable"
  | "connection_failed"
  | "intermittent"
  | "proxy_bypassed"
  | "check_unavailable";

export interface ProxyCheckResult {
  status: ProxyCheckStatus;
  attempts: number;
  successes: number;
  reason?: ProxyCheckReason;
  ip?: string;
  country?: string;
  region?: string;
  city?: string;
  rotating?: boolean;
  channel?: IpLookupChannel;
  fallbackUsed?: boolean;
}

const PROXY_CHECK_STATUSES = new Set<ProxyCheckStatus>(["working", "unstable", "failed", "unavailable"]);
const PROXY_CHECK_REASONS = new Set<ProxyCheckReason>([
  "authentication_failed",
  "timeout",
  "dns_failed",
  "unreachable",
  "connection_failed",
  "intermittent",
  "proxy_bypassed",
  "check_unavailable",
]);

function proxyCheckResult(body: any): ProxyCheckResult {
  if (
    !PROXY_CHECK_STATUSES.has(body?.status)
    || !Number.isInteger(body?.attempts)
    || body.attempts < 1
    || !Number.isInteger(body?.successes)
    || body.successes < 0
    || body.successes > body.attempts
    || (body.reason !== undefined && !PROXY_CHECK_REASONS.has(body.reason))
    || ["ip", "country", "region", "city"].some((field) => body[field] !== undefined && typeof body[field] !== "string")
    || (body.rotating !== undefined && typeof body.rotating !== "boolean")
  ) {
    throw new Error("Proxy check returned invalid data");
  }
  return {
    status: body.status,
    attempts: body.attempts,
    successes: body.successes,
    ...(body.reason ? { reason: body.reason } : {}),
    ...(body.ip ? { ip: body.ip } : {}),
    ...(body.country ? { country: body.country } : {}),
    ...(body.region ? { region: body.region } : {}),
    ...(body.city ? { city: body.city } : {}),
    ...(body.rotating !== undefined ? { rotating: body.rotating } : {}),
    ...(body.channel ? { channel: body.channel } : {}),
    ...(body.fallbackUsed ? { fallbackUsed: true } : {}),
  };
}

export class ProxyCheckError extends Error {
  constructor(readonly kind: "invalid" | "unavailable") {
    super("Proxy check failed");
    this.name = "ProxyCheckError";
  }
}

export async function checkProxy(proxy: ProxyCheckInput, ipChannel?: IpLookupChannel | ""): Promise<ProxyCheckResult> {
  const path = "/ui/api/proxy/check";
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ proxy, ...(ipChannel ? { ipChannel } : {}) }),
  });
  const body = await apiJson(response, path);
  if (!response.ok || body.ok !== true) {
    throw new ProxyCheckError(response.status === 400 ? "invalid" : "unavailable");
  }
  return proxyCheckResult(body);
}

export interface NewProfileInput {
  name?: string;
  /** Browser family selected for a new Local profile. */
  engine?: "chromium" | "firefox";
  /** Chromium runtime of a new Chromium profile: Chromium 155 or CloakBrowser. */
  chromiumRuntime?: "mlionix" | "cloakbrowser";
  group?: string;
  platform?: string;
  proxy?: ProxyCheckInput | null;
  screen?: string;
  /** Fingerprint OS override: "windows" | "macos" | "linux". Omitted → host OS. */
  platformOs?: string;
  /** Operator-chosen serial shown in the roster and the browser window title. */
  customNo?: string;
  /** Operator notes/remarks (F3). */
  notes?: string;
  username?: string;
  password?: string;
  email?: string;
  emailPassword?: string;
  twofa?: string;
}

export async function createProfile(input: NewProfileInput): Promise<any> {
  const r = await fetch("/ui/api/profiles", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return apiJson(r, "/ui/api/profiles");
}

export interface BatchProfileInput {
  count: number;
  namePrefix?: string;
  startNumber?: number;
  engine?: NewProfileInput["engine"];
  chromiumRuntime?: NewProfileInput["chromiumRuntime"];
  group?: string;
  platform?: string;
  proxy?: ProxyCheckInput | null;
  /** Parsed proxies in profile order. A shorter list uses `proxy` for the rest. */
  proxies?: Array<ProxyCheckInput | null>;
  screen?: string;
  platformOs?: string;
  customNo?: string;
  notes?: string;
}

export async function createProfilesBatch(input: BatchProfileInput): Promise<any> {
  const path = "/ui/api/profiles/batch";
  const r = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return apiJson(r, path);
}

export async function fetchDiagnose(): Promise<DiagnoseReport | null> {
  const path = "/ui/api/diagnose/latest";
  const r = await fetch(path);
  return (await apiJson(r, path)).report;
}

export interface ServableGpuEntry {
  vendor: string;
  renderer: string;
  label: string;
  tier: "entry" | "mid" | "high";
  anchor?: string;
}

export async function listServableGpus(): Promise<ServableGpuEntry[]> {
  const path = "/ui/api/hardware/gpus";
  const r = await fetch(path);
  const body = await apiJson(r, path);
  if (!r.ok || !body?.ok || !Array.isArray(body.gpus)) return [];
  return body.gpus as ServableGpuEntry[];
}

// ---- Edit one profile (full detail, incl. secrets — loopback-only) ----------
export interface EditProfile {
  id: string;
  name: string;
  engine: "chromium" | "firefox";
  chromiumRuntime?: "mlionix";
  /** Hardware the profile is set to report on every computer. Absent values are chosen by the engine. */
  hardware?: { gpu?: string; cores?: number; deviceMemory?: number };
  group: string;
  platform: string;
  proxyType: string;
  /** Full "host:port[:user:pass]". */
  proxy: string;
  proxyError?: string;
  username: string;
  password: string;
  email: string;
  emailPassword: string;
  twofa: string;
  /** "1920*1080". */
  resolution: string;
  /** Fingerprint OS: "windows" | "macos" | "linux", or "" for automatic. */
  platformOs: string;
  /** Ids of extensions assigned to this profile. */
  extensions: string[];
  /** Comma-separated custom tags. */
  tags: string;
  /** Operator-chosen "custom NO."; "" falls back to the store serial. Local mode only. */
  customNo?: string;
  /** Operator notes/remarks (F3). */
  notes?: string;
  /** Stored timezone; blank uses the browser default. */
  timezone: string;
  /** Stored language tag, e.g. "en-GB"; blank when unset. */
  locale?: string;
  /** The user typed the timezone; launches keep it. */
  timezoneManual?: boolean;
  /** Processor count the profile reports, or "" when the engine chooses. */
  cores?: string;
  /** Device memory bucket (GiB) the profile reports: "2"|"4"|"8"|"16"|"32", or "" when not pinned. */
  deviceMemory?: string;
  gpuVendor?: string;
  gpuRenderer?: string;
  gpuAnchor?: string;
  doNotTrack?: string;
  tlsCipherBlacklist?: string;
  geolocationMode?: string;
  geolocationCoords?: string;
  portScanProtection?: string;
  closedLoopbackPorts?: string;
  ipChannel?: IpLookupChannel | "";
  webRtcMode?: WebRtcProxyMode | "";
  fingerprintSeed?: string;

  cookieCount: number;
  seeded: boolean;
  mobilePersona: boolean;
  desktopConversion?: {
    platform: "windows" | "macos";
    resolution: string;
    screenChanged: boolean;
  };
  /** Present only for Cloud profiles and required for optimistic saves. */
  expectedVersion?: number;
  /** Cloud profile open on THIS device: edits apply to the local cached copy
      and sync to Cloud with the running session (no expectedVersion needed). */
  liveEdit?: boolean;
}

// ---- 2FA authenticator: current TOTP code (never the secret) ----------------
export interface TotpResult { code: string | null; secondsRemaining?: number; period?: number; }
export async function fetchTotp(id: string): Promise<TotpResult> {
  const path = `/ui/api/profiles/${encodeURIComponent(id)}/totp`;
  const r = await fetch(path);
  const body = await apiJson(r, path);
  if (!body.ok) throw new Error(body.error || "2FA failed");
  return { code: body.code, secondsRemaining: body.secondsRemaining, period: body.period };
}

export async function fetchProfileEdit(id: string): Promise<EditProfile> {
  const path = `/ui/api/profiles/${encodeURIComponent(id)}`;
  const r = await fetch(path);
  const body = await apiJson(r, path);
  if (!body.ok) throw new Error(body.error || "load failed");
  return body.profile;
}

export async function updateProfile(id: string, set: Record<string, unknown>, expectedVersion?: number): Promise<any> {
  const r = await fetch(`/ui/api/profiles/${encodeURIComponent(id)}/update`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ set, ...(expectedVersion === undefined ? {} : { expectedVersion }) }),
  });
  const body = await apiJson(r, `/ui/api/profiles/${encodeURIComponent(id)}/update`);
  return { ...body, status: r.status };
}

export async function refreshProfileTimezone(id: string): Promise<{ timezone: string; locale: string }> {
  const path = `/ui/api/profiles/${encodeURIComponent(id)}/timezone`;
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  const body = await apiJson(response, path);
  if (!response.ok || body.ok !== true || typeof body.timezone !== "string") {
    throw new Error(body.error || "timezone lookup failed");
  }
  return { timezone: body.timezone, locale: typeof body.locale === "string" ? body.locale : "" };
}

export async function convertMobileProfile(id: string): Promise<any> {
  return post(`/ui/api/profiles/${encodeURIComponent(id)}/convert-mobile`);
}

export type ExportFormat = "csv" | "txt" | "xlsx";
export interface ExportProgress { completed: number; total: number; }

// ---- Export selected → download a CSV / .txt / Excel workbook ----------------
export async function exportProfiles(
  ids: string[], format: ExportFormat, onProgress?: (progress: ExportProgress) => void,
): Promise<void> {
  const path = "/ui/api/profiles/export";
  const r = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ ids, format, stream: true }),
  });
  if (!r.ok) {
    const body = await apiJson(r, path);
    throw new Error(body.error || "export failed");
  }
  let blob: Blob | undefined;
  if (r.headers.get("content-type")?.includes("application/x-ndjson")) {
    const reader = r.body!.getReader();
    const decoder = new TextDecoder();
    let pending = "";
    try {
      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        pending += decoder.decode(value, { stream: true });
        let end: number;
        while ((end = pending.indexOf("\n")) !== -1) {
          const record = JSON.parse(pending.slice(0, end));
          pending = pending.slice(end + 1);
          if (record.type === "error") throw new Error(record.error);
          if (record.type === "progress") onProgress?.({ completed: record.completed, total: record.total });
          if (record.type === "file") {
            blob = new Blob([Uint8Array.from(atob(record.data), (char) => char.charCodeAt(0))], { type: record.mime });
          }
        }
      }
      if (!blob || pending.trim()) throw new Error("Export interrupted before the file was complete. Please try again.");
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  } else {
    blob = await r.blob();
  }
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `mlionix-export.${format}`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

// ---- File-based bulk update (re-upload an edited export) ---------------------
export async function updateFromFile(files: FileList | File[]): Promise<any> {
  const form = new FormData();
  for (const f of Array.from(files)) form.append("files", f);
  const path = "/ui/api/profiles/update-file";
  const r = await fetch(path, { method: "POST", body: form });
  return apiJson(r, path);
}

// ---- Group create / rename / delete -----------------------------------------
export async function createGroup(name: string, parentName?: string | null): Promise<any> {
  const r = await fetch("/ui/api/groups/create", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, parentName }),
  });
  return apiJson(r, "/ui/api/groups/create");
}

export async function renameGroup(from: string, to: string): Promise<any> {
  const r = await fetch("/ui/api/groups/rename", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ from, to }),
  });
  return apiJson(r, "/ui/api/groups/rename");
}

export async function moveGroup(name: string, parentName: string | null): Promise<any> {
  const path = "/ui/api/groups/move";
  const r = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, parentName }),
  });
  return apiJson(r, path);
}

export async function deleteGroup(name: string): Promise<any> {
  const r = await fetch("/ui/api/groups/delete", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
  });
  return apiJson(r, "/ui/api/groups/delete");
}

// ---- Desktop capability ------------------------------------------------------------
type ScriptInvoke = (command: string, args?: Record<string, unknown>) => Promise<unknown>;

export function scriptsDesktopAvailable(): boolean {
  return typeof window !== "undefined" &&
    typeof (window as any).__TAURI_INTERNALS__?.invoke === "function";
}

async function scriptRequest(path: string, init: RequestInit = {}, feature = "Scripts"): Promise<any> {
  const invoke = (window as any).__TAURI_INTERNALS__?.invoke as ScriptInvoke | undefined;
  if (!invoke) throw new Error(`${feature} require the desktop app.`);
  const capability = await invoke("script_capability");
  if (typeof capability !== "string" || !capability) throw new Error(`${feature} are unavailable in this desktop app.`);
  const headers = new Headers(init.headers);
  headers.set("Authorization", `Bearer ${capability}`);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(path, { ...init, headers });
  const body = await apiJson(response, path);
  if (!response.ok || body.ok !== true) throw new Error(body.error || `${feature} request failed`);
  return body;
}


// ---- AI agent -------------------------------------------------------------------
export type {
  AgentBatchItem,
  AgentBatchItemStatus,
  AgentBatchRun,
  AgentBatchStatus,
  AgentBatchStep,
  AgentBrowserUseConfig,
  AgentConversation,
  AgentConversationSummary,
  AgentMessage,
  AgentModelRoles,
  AgentPendingApproval,
  AgentReasoningEffort,
  AgentReasoningFormat,
  AgentSettingsView,
  AgentToolApprovalDecision,
};

/** The desktop window sends its script capability; the dashboard in a browser (source checkout) needs none. */
export async function agentRequest(path: string, init: RequestInit = {}): Promise<any> {
  if (scriptsDesktopAvailable()) return scriptRequest(path, init, "Agent features");
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(path, { ...init, headers });
  const body = await apiJson(response, path);
  if (!response.ok || body.ok !== true) throw new Error(body.error || "Agent request failed");
  return body;
}


export async function testAgentConnection(input: {
  baseUrl: string;
  model?: string;
  apiKey?: string;
}): Promise<{ ok: boolean; reachable?: boolean; statusCode?: number; latencyMs?: number; modelCount?: number; error?: string }> {
  const path = "/ui/api/agent/test-connection";
  const headers = new Headers({ "Content-Type": "application/json" });
  if (scriptsDesktopAvailable()) {
    const invoke = (window as any).__TAURI_INTERNALS__?.invoke as ScriptInvoke | undefined;
    const capability = invoke ? await invoke("script_capability") : undefined;
    if (typeof capability === "string" && capability) {
      headers.set("Authorization", `Bearer ${capability}`);
    }
  }
  const response = await fetch(path, {
    method: "POST",
    headers,
    body: JSON.stringify(input),
  });
  return apiJson(response, path);
}

export async function fetchAgent(): Promise<{ settings: AgentSettingsView; conversations: AgentConversationSummary[] }> {
  const body = await agentRequest("/ui/api/agent");
  return { settings: body.settings, conversations: body.conversations };
}

/** Free allowance and wallet for MlioNix credits; null in Local mode or on an older Cloud. */
export async function fetchAgentUsage(): Promise<AiUsageResponse | null> {
  return (await agentRequest("/ui/api/agent/usage")).usage ?? null;
}

export async function saveAgentSettings(input: {
  source?: "mlionix" | "own";
  baseUrl?: string;
  model?: string;
  reasoningEffort?: AgentReasoningEffort | "";
  reasoningFormat?: AgentReasoningFormat;
  apiKey?: string;
  modelRoles?: AgentModelRoles;
  browserUseConfig?: AgentBrowserUseConfig;
  requireToolApproval?: boolean;
  backgroundSession?: boolean;
  maxConcurrency?: number;
  keepBrowserOpenAfterBatch?: boolean;
}): Promise<AgentSettingsView> {
  return (await agentRequest("/ui/api/agent/settings", { method: "POST", body: JSON.stringify(input) })).settings;
}

export interface AgentPersonaFiles {
  identity: string;
  soul: string;
  identityCustomized: boolean;
  soulCustomized: boolean;
  defaultIdentity: string;
  defaultSoul: string;
}

export async function fetchAgentPersona(): Promise<AgentPersonaFiles> {
  return (await agentRequest("/ui/api/agent/persona")).persona;
}

export async function saveAgentPersona(input: { identity?: string; soul?: string }): Promise<AgentPersonaFiles> {
  return (await agentRequest("/ui/api/agent/persona", { method: "POST", body: JSON.stringify(input) })).persona;
}

export async function resetAgentPersona(target: "identity" | "soul" | "both"): Promise<AgentPersonaFiles> {
  return (await agentRequest("/ui/api/agent/persona", { method: "POST", body: JSON.stringify({ reset: target }) })).persona;
}

export async function startAgentConversation(prompt: string, images?: string[]): Promise<AgentConversation> {
  return (await agentRequest("/ui/api/agent/conversations", { method: "POST", body: JSON.stringify({ prompt, ...(images?.length ? { images } : {}) }) })).conversation;
}

export async function fetchAgentConversation(id: string): Promise<AgentConversation> {
  return (await agentRequest(`/ui/api/agent/conversations/${encodeURIComponent(id)}`)).conversation;
}

export async function sendAgentMessage(id: string, prompt: string, images?: string[]): Promise<AgentConversation> {
  return (await agentRequest(`/ui/api/agent/conversations/${encodeURIComponent(id)}/messages`, { method: "POST", body: JSON.stringify({ prompt, ...(images?.length ? { images } : {}) }) })).conversation;
}

export async function resumeAgentConversation(id: string): Promise<AgentConversation> {
  return (await agentRequest(`/ui/api/agent/conversations/${encodeURIComponent(id)}/resume`, { method: "POST", body: "{}" })).conversation;
}

export async function renameAgentConversation(id: string, title: string): Promise<AgentConversation> {
  return (await agentRequest(`/ui/api/agent/conversations/${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: JSON.stringify({ title }),
  })).conversation;
}

export async function respondAgentToolApproval(
  conversationId: string,
  approvalId: string,
  decision: AgentToolApprovalDecision,
): Promise<{ ok: boolean; decision: AgentToolApprovalDecision }> {
  return await agentRequest("/ui/api/agent/tool-respond", {
    method: "POST",
    body: JSON.stringify({ conversationId, approvalId, decision }),
  });
}

export async function attachAgentConversation(conversationId: string): Promise<AgentConversation> {
  return (await agentRequest(`/ui/api/agent/streams/attach?conversationId=${encodeURIComponent(conversationId)}`)).conversation;
}

export async function controlAgentBatch(
  batchId: string,
  action: "pause" | "resume" | "cancel" | "retry-failed",
  conversationId: string,
): Promise<AgentConversation> {
  return (await agentRequest(`/ui/api/agent/batches/${encodeURIComponent(batchId)}/${action}`, {
    method: "POST",
    body: JSON.stringify({ conversationId }),
  })).conversation;
}

export async function stopAgentConversation(id: string): Promise<AgentConversation> {
  return (await agentRequest(`/ui/api/agent/conversations/${encodeURIComponent(id)}/stop`, { method: "POST", body: "{}" })).conversation;
}

export async function deleteAgentConversation(id: string): Promise<void> {
  await agentRequest(`/ui/api/agent/conversations/${encodeURIComponent(id)}`, { method: "DELETE", body: "{}" });
}

export type { AuthorizedChat, ChannelsSnapshot, DingTalkChannelInput, DingTalkChannelView, FeishuChannelInput, FeishuChannelView, FeishuDomain, PairingCodeView, TelegramChannelInput, TelegramChannelView, WeComChannelInput, WeComChannelView };

export async function fetchAgentChannels(): Promise<ChannelsSnapshot> {
  return (await agentRequest("/ui/api/agent/channels")).channels;
}

export async function saveTelegramChannel(input: TelegramChannelInput): Promise<TelegramChannelView> {
  return (await agentRequest("/ui/api/agent/channels/telegram", { method: "POST", body: JSON.stringify(input) })).telegram;
}

export async function createTelegramPairingCode(): Promise<{ pairing: PairingCodeView; telegram: TelegramChannelView }> {
  const body = await agentRequest("/ui/api/agent/channels/telegram/pair", { method: "POST", body: "{}" });
  return { pairing: body.pairing, telegram: body.telegram };
}

export async function revokeTelegramChat(chatId: string): Promise<TelegramChannelView> {
  return (await agentRequest(`/ui/api/agent/channels/telegram/chats/${encodeURIComponent(chatId)}`, { method: "DELETE", body: "{}" })).telegram;
}

export async function sendTelegramTestMessage(chatId: string): Promise<void> {
  await agentRequest("/ui/api/agent/channels/telegram/test", { method: "POST", body: JSON.stringify({ chatId }) });
}

export async function saveFeishuChannel(input: FeishuChannelInput): Promise<FeishuChannelView> {
  return (await agentRequest("/ui/api/agent/channels/feishu", { method: "POST", body: JSON.stringify(input) })).feishu;
}

export async function createFeishuPairingCode(): Promise<{ pairing: PairingCodeView; feishu: FeishuChannelView }> {
  const body = await agentRequest("/ui/api/agent/channels/feishu/pair", { method: "POST", body: "{}" });
  return { pairing: body.pairing, feishu: body.feishu };
}

export async function revokeFeishuChat(chatId: string): Promise<FeishuChannelView> {
  return (await agentRequest(`/ui/api/agent/channels/feishu/chats/${encodeURIComponent(chatId)}`, { method: "DELETE", body: "{}" })).feishu;
}

export async function sendFeishuTestMessage(chatId: string): Promise<void> {
  await agentRequest("/ui/api/agent/channels/feishu/test", { method: "POST", body: JSON.stringify({ chatId }) });
}

export async function saveWeComChannel(input: WeComChannelInput): Promise<WeComChannelView> {
  return (await agentRequest("/ui/api/agent/channels/wecom", { method: "POST", body: JSON.stringify(input) })).wecom;
}

export async function createWeComPairingCode(): Promise<{ pairing: PairingCodeView; wecom: WeComChannelView }> {
  const body = await agentRequest("/ui/api/agent/channels/wecom/pair", { method: "POST", body: "{}" });
  return { pairing: body.pairing, wecom: body.wecom };
}

export async function revokeWeComChat(chatId: string): Promise<WeComChannelView> {
  return (await agentRequest(`/ui/api/agent/channels/wecom/chats/${encodeURIComponent(chatId)}`, { method: "DELETE", body: "{}" })).wecom;
}

export async function sendWeComTestMessage(chatId: string): Promise<void> {
  await agentRequest("/ui/api/agent/channels/wecom/test", { method: "POST", body: JSON.stringify({ chatId }) });
}

export async function saveDingTalkChannel(input: DingTalkChannelInput): Promise<DingTalkChannelView> {
  return (await agentRequest("/ui/api/agent/channels/dingtalk", { method: "POST", body: JSON.stringify(input) })).dingtalk;
}

export async function createDingTalkPairingCode(): Promise<{ pairing: PairingCodeView; dingtalk: DingTalkChannelView }> {
  const body = await agentRequest("/ui/api/agent/channels/dingtalk/pair", { method: "POST", body: "{}" });
  return { pairing: body.pairing, dingtalk: body.dingtalk };
}

export async function revokeDingTalkChat(chatId: string): Promise<DingTalkChannelView> {
  return (await agentRequest(`/ui/api/agent/channels/dingtalk/chats/${encodeURIComponent(chatId)}`, { method: "DELETE", body: "{}" })).dingtalk;
}

export async function sendDingTalkTestMessage(chatId: string): Promise<void> {
  await agentRequest("/ui/api/agent/channels/dingtalk/test", { method: "POST", body: JSON.stringify({ chatId }) });
}

// ---- Saved Proxy Library (F5) + Batch Proxy Modify (F4) --------------------

export interface SavedProxyView {
  id: string;
  type: "http" | "https" | "socks5";
  host: string;
  port: string;
  hasAuth: boolean;
  display: string;
  legacyProxy: string;
  refreshUrl?: string;
  notes?: string;
  status: "working" | "unstable" | "failed" | "unavailable" | "untested";
  ip?: string;
  country?: string;
  region?: string;
  city?: string;
  checkedAt?: number;
  createdAt: number;
}

export async function fetchSavedProxies(): Promise<SavedProxyView[]> {
  const path = "/ui/api/saved-proxies";
  const body = await apiJson(await fetch(path, { cache: "no-store" }), path);
  if (body.ok !== true || !Array.isArray(body.proxies)) return [];
  return body.proxies as SavedProxyView[];
}

export async function importSavedProxies(input: {
  text: string;
  protocol: "auto" | "http" | "https" | "socks5" | "ssh";
  skipDuplicates: boolean;
}): Promise<{
  ok: boolean;
  importedCount: number;
  importedIds: string[];
  skippedDuplicates: number;
  invalidCount: number;
  errors: Array<{ line: number; error: string }>;
  error?: string;
}> {
  const path = "/ui/api/saved-proxies/import";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    path,
  );
}

export async function checkSavedProxies(ids?: string[]): Promise<{
  ok: boolean;
  results?: Array<{ id: string; status: SavedProxyView["status"]; ip?: string; country?: string }>;
  error?: string;
}> {
  const path = "/ui/api/saved-proxies/check";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(ids ? { ids } : {}),
    }),
    path,
  );
}

export async function deleteSavedProxies(ids: string[]): Promise<{ ok: boolean; deleted?: number; error?: string }> {
  const path = "/ui/api/saved-proxies/delete";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ ids }),
    }),
    path,
  );
}

export async function batchModifyProfileProxies(
  assignments: Array<{ id: string; proxy: string; proxyType: string; ipChannel?: IpLookupChannel }>,
): Promise<{ ok: boolean; updated?: number; errors?: Array<{ id: string; error: string }>; error?: string }> {
  const path = "/ui/api/profiles/batch-proxy";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ assignments }),
    }),
    path,
  );
}

export async function checkProfileProxy(
  id: string,
  signal?: AbortSignal,
  ipChannel?: IpLookupChannel | "",
): Promise<{ ok: boolean; missing?: boolean; result?: UiProfileProxyCheck; error?: string }> {
  const path = `/ui/api/profiles/${encodeURIComponent(id)}/check-proxy`;
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(ipChannel ? { ipChannel } : {}),
      signal,
    }),
    path,
  );
}

export async function fetchUiPreferences(): Promise<{
  launchInterval?: number;
  pageSize?: number;
  columnWidths?: Record<string, number>;
  hiddenColumns?: string[];
  profileLabelMode?: "name" | "number";
  theme?: string;
  startupPreset?: StartupPresetSettings;
  browserUiLocaleSettings?: BrowserUiLocaleSettings;
  translateSettings?: TranslateSettings;
  accessControlPreset?: AccessControlPresetSettings;
  simulatedPasteSettings?: SimulatedPasteSettings;
  ipChannelSettings?: IpChannelSettings;
  webRtcSettings?: WebRtcSettings;
  downloadSettings?: DownloadSettings;
  cacheSettings?: CacheManagementSettings;
  extensionShareSettings?: ExtensionShareSettings;
}> {
  const path = "/ui/api/ui-preferences";
  const body = await apiJson(await fetch(path, { cache: "no-store" }), path);
  if (body?.ok !== true) return {};
  return {
    ...(typeof body.launchInterval === "number" ? { launchInterval: body.launchInterval } : {}),
    ...(typeof body.pageSize === "number" ? { pageSize: body.pageSize } : {}),
    ...(body.columnWidths && typeof body.columnWidths === "object" ? { columnWidths: body.columnWidths } : {}),
    ...(Array.isArray(body.hiddenColumns) ? { hiddenColumns: body.hiddenColumns } : {}),
    ...(body.profileLabelMode === "name" || body.profileLabelMode === "number" ? { profileLabelMode: body.profileLabelMode } : {}),
    ...(typeof body.theme === "string" && body.theme ? { theme: body.theme } : {}),
    ...(body.startupPreset ? { startupPreset: parseStartupPreset(body.startupPreset) } : {}),
    ...(body.browserUiLocaleSettings ? { browserUiLocaleSettings: parseBrowserUiLocaleSettings(body.browserUiLocaleSettings) } : {}),
    ...(body.translateSettings ? { translateSettings: parseTranslateSettings(body.translateSettings) } : {}),
    ...(body.accessControlPreset ? { accessControlPreset: parseAccessControlPreset(body.accessControlPreset) } : {}),
    ...(body.simulatedPasteSettings ? { simulatedPasteSettings: parseSimulatedPasteSettings(body.simulatedPasteSettings) } : {}),
    ...(body.ipChannelSettings ? { ipChannelSettings: parseIpChannelSettings(body.ipChannelSettings) } : {}),
    ...(body.webRtcSettings ? { webRtcSettings: parseWebRtcSettings(body.webRtcSettings) } : {}),
    ...(body.downloadSettings ? { downloadSettings: parseDownloadSettings(body.downloadSettings) } : {}),
    ...(body.cacheSettings ? { cacheSettings: parseCacheManagementSettings(body.cacheSettings) } : {}),
    ...(body.extensionShareSettings ? { extensionShareSettings: parseExtensionShareSettings(body.extensionShareSettings) } : {}),
  };
}

export async function saveUiPreferences(prefs: {
  launchInterval?: number;
  pageSize?: number;
  columnWidths?: Record<string, number>;
  hiddenColumns?: string[];
  profileLabelMode?: "name" | "number";
  theme?: string;
  startupPreset?: StartupPresetSettings;
  browserUiLocaleSettings?: BrowserUiLocaleSettings;
  translateSettings?: TranslateSettings;
  accessControlPreset?: AccessControlPresetSettings;
  simulatedPasteSettings?: SimulatedPasteSettings;
  ipChannelSettings?: IpChannelSettings;
  webRtcSettings?: WebRtcSettings;
  downloadSettings?: DownloadSettings;
  cacheSettings?: CacheManagementSettings;
  extensionShareSettings?: ExtensionShareSettings;
}): Promise<boolean> {
  try {
    const res = await fetch("/ui/api/ui-preferences", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(prefs),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export interface CacheSizeResponse {
  ok: boolean;
  totalBytes?: number;
  totalMb?: number;
  runningCount?: number;
  dataRoot?: string;
  error?: string;
}

export async function fetchCacheSize(): Promise<CacheSizeResponse> {
  const path = "/ui/api/cache/size";
  return apiJson(await fetch(path, { cache: "no-store" }), path);
}

export interface CacheCriticalAssetSummary {
  verifiedProfiles: number;
  profilesWithExtensionData: number;
  verifiedAssetFiles: number;
  sha256CheckedFiles: number;
  mismatches: string[];
}

export type CacheMigrationMode = "migrate" | "switch_only" | "restore_backup";
export type CacheMigrationPhase =
  | "idle"
  | "closing_browsers"
  | "scanning"
  | "copying"
  | "verifying"
  | "switching"
  | "rolling_back"
  | "completed"
  | "failed"
  | "cancelled";

export interface CacheDirInspection {
  targetDir: string;
  previousDir: string;
  exists: boolean;
  writable: boolean;
  isEmpty: boolean;
  looksLikeProfileRoot: boolean;
  targetProfileCount: number;
  targetExtensionProfileCount: number;
  sourceProfileCount: number;
  sourceExtensionProfileCount: number;
  sourceFiles: number;
  sourceBytes: number;
  sourceSkippableCacheBytes: number;
  targetFreeBytes: number | null;
  runningProfileCount: number;
  runningTempEnvCount: number;
  canMigrate: boolean;
  canSwitchDirect: boolean;
  warnings: string[];
  error?: string;
}

export interface CacheBackupEntry {
  path: string;
  name: string;
  parentDir: string;
  kind: "backup" | "pre_restore" | "default_root";
  profileCount: number;
  extensionProfileCount: number;
  totalBytes: number;
  createdAt: number;
}

export interface CacheMigrationResult {
  mode: CacheMigrationMode;
  changed: boolean;
  previousDir: string;
  currentDir: string;
  oldDirBackup?: string;
  restoredFromBackup?: string;
  migratedFiles: number;
  migratedBytes: number;
  skippedCacheFiles: number;
  skippedCacheBytes: number;
  assetSummary: CacheCriticalAssetSummary;
  restartRequired: boolean;
}

export interface CacheMigrationJobState {
  jobId: string;
  mode: CacheMigrationMode;
  phase: CacheMigrationPhase;
  active: boolean;
  sourceDir: string;
  targetDir: string;
  skipRebuildableCaches: boolean;
  totalFiles: number;
  copiedFiles: number;
  skippedFiles: number;
  totalBytes: number;
  copiedBytes: number;
  percent: number;
  speedBytesPerSec: number;
  currentProfile: string;
  startedAt: number;
  updatedAt: number;
  finishedAt: number;
  error?: string;
  result?: CacheMigrationResult;
}

export interface ChangeCacheDirResponse {
  ok: boolean;
  changed?: boolean;
  previousDir?: string;
  currentDir?: string;
  oldDirBackup?: string;
  migratedFiles?: number;
  migratedBytes?: number;
  assetSummary?: CacheCriticalAssetSummary;
  restartRequired?: boolean;
  runningCount?: number;
  cacheSettings?: CacheManagementSettings;
  error?: string;
}

export async function inspectCacheDir(targetDir: string): Promise<{
  ok: boolean;
  inspection?: CacheDirInspection;
  error?: string;
}> {
  const path = "/ui/api/cache/inspect-dir";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetDir }),
    }),
    path,
  );
}

export async function startCacheMigration(input: {
  mode: CacheMigrationMode;
  targetDir?: string;
  backupPath?: string;
  skipRebuildableCaches?: boolean;
  closeRunning?: boolean;
}): Promise<{ ok: boolean; job?: CacheMigrationJobState; error?: string; runningCount?: number }> {
  const path = "/ui/api/cache/migrate/start";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    path,
  );
}

export async function getCacheMigrationStatus(): Promise<{
  ok: boolean;
  job: CacheMigrationJobState | null;
  error?: string;
}> {
  const path = "/ui/api/cache/migrate/status";
  return apiJson(await fetch(path, { cache: "no-store" }), path);
}

export async function cancelCacheMigration(): Promise<{
  ok: boolean;
  job: CacheMigrationJobState | null;
  error?: string;
}> {
  const path = "/ui/api/cache/migrate/cancel";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }),
    path,
  );
}

export async function listCacheBackups(): Promise<{
  ok: boolean;
  backups: CacheBackupEntry[];
  currentDataRoot: string;
  defaultDataRoot: string;
  error?: string;
}> {
  const path = "/ui/api/cache/backups";
  return apiJson(await fetch(path, { cache: "no-store" }), path);
}

export async function deleteCacheBackup(backupPath: string): Promise<{
  ok: boolean;
  deleted?: boolean;
  backups?: CacheBackupEntry[];
  error?: string;
}> {
  const path = "/ui/api/cache/backups/delete";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ backupPath }),
    }),
    path,
  );
}

export async function changeCacheDir(cacheDir: string): Promise<ChangeCacheDirResponse> {
  const path = "/ui/api/cache/change-dir";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cacheDir }),
    }),
    path,
  );
}

export async function cleanCacheNow(opts?: { closeRunning?: boolean }): Promise<{
  ok: boolean;
  cleanedProfiles?: number;
  skippedRunning?: number;
  freedBytes?: number;
  totalBytes?: number;
  totalMb?: number;
  runningCount?: number;
  error?: string;
}> {
  const path = "/ui/api/cache/clean-now";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(opts ?? {}),
    }),
    path,
  );
}

export interface RepairCacheItem {
  oldName: string;
  newName?: string;
  backupName?: string;
  status: "succeeded" | "failed";
  error?: string;
}

export interface RepairHealthSummary {
  inspectedProfiles: number;
  repairedPrefs: number;
  cleanedLocks: number;
  profilesWithExtensionData: number;
}

export interface RepairCacheResponse {
  ok: boolean;
  inspected?: number;
  repaired?: number;
  skippedRunning?: number;
  totalFound?: number;
  succeeded?: number;
  failed?: number;
  items?: RepairCacheItem[];
  healthSummary?: RepairHealthSummary;
  message?: string;
  runningCount?: number;
  error?: string;
}

export async function repairCacheData(): Promise<RepairCacheResponse> {
  const path = "/ui/api/cache/repair-data";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "{}",
    }),
    path,
  );
}

export async function openCacheFolder(dir?: string): Promise<{ ok: boolean; dir?: string; error?: string }> {
  const path = "/ui/api/cache/open-folder";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dir ? { dir } : {}),
    }),
    path,
  );
}

export async function pickCacheFolderFallback(initialDir?: string): Promise<{ ok: boolean; dir?: string; cancelled?: boolean; error?: string }> {
  const path = "/ui/api/cache/pick-folder";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(initialDir ? { initialDir } : {}),
    }),
    path,
  );
}

export interface DirectBypassStatus {
  enabled: boolean;
  subscriptionUrl: string;
  importedSource: string;
  importedUpdatedAt: number;
  importedRuleCount: number;
  customDirectRules: string;
  customProxyRules: string;
  customDirectCount: number;
  customProxyCount: number;
  effectiveDirectCount: number;
  stats: {
    directHits: number;
    proxyHits: number;
  };
}

export interface DirectBypassTestResult {
  host: string;
  action: "direct" | "proxy";
  reason: "disabled" | "custom_proxy" | "custom_direct" | "imported_direct" | "default_proxy";
  matchedRule?: string;
}

export async function fetchDirectBypassStatus(): Promise<DirectBypassStatus> {
  const path = "/ui/api/direct-bypass";
  const body = await apiJson(await fetch(path, { cache: "no-store" }), path);
  if (body?.ok !== true || !body.status) throw new Error(body?.error || "Failed to load direct bypass rules");
  return body.status as DirectBypassStatus;
}

export async function saveDirectBypassConfig(patch: {
  enabled?: boolean;
  subscriptionUrl?: string;
  customDirectRules?: string;
  customProxyRules?: string;
}): Promise<DirectBypassStatus> {
  const path = "/ui/api/direct-bypass";
  const body = await apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }),
    path,
  );
  if (body?.ok !== true || !body.status) throw new Error(body?.error || "Failed to save direct bypass rules");
  return body.status as DirectBypassStatus;
}

export async function importDirectBypassRules(
  payload:
    | { action: "fetch"; url?: string }
    | { action: "upload"; content: string; filename?: string }
    | { action: "clear" },
): Promise<DirectBypassStatus> {
  const path = "/ui/api/direct-bypass/import";
  const body = await apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
    path,
  );
  if (body?.ok !== true || !body.status) throw new Error(body?.error || "Failed to import rules");
  return body.status as DirectBypassStatus;
}

export async function testDirectBypassHost(host: string): Promise<DirectBypassTestResult> {
  const path = "/ui/api/direct-bypass/test";
  const body = await apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ host }),
    }),
    path,
  );
  if (body?.ok !== true || !body.result) throw new Error(body?.error || "Failed to test domain");
  return body.result as DirectBypassTestResult;
}

// ---- Domain API re-exports (Phase 3C modular split) -------------------------
export * from "./api/sync.ts";
export * from "./api/cookie-bot.ts";
export * from "./api/rpa.ts";
export * from "./api/ephemeral.ts";
export * from "./api/dev.ts";
export * from "./api/scheduled-plans.ts";


export interface LiveViewProfile {
  id: string;
  name: string;
  serial: number;
  background: boolean;
  headless: boolean;
  aiManaged?: boolean;
}

export async function fetchLiveViewProfiles(): Promise<LiveViewProfile[]> {
  const signal =
    typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(5_000)
      : undefined;
  const res = await fetch("/ui/api/live-view/profiles", { cache: "no-store", ...(signal ? { signal } : {}) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`);
  return Array.isArray(body.profiles) ? body.profiles : [];
}

export interface LiveViewSnapshot {
  data: string;
  url: string;
  title: string;
  windowState?: string;
  ts: number;
}

export async function fetchLiveViewSnapshot(
  profileId: string,
  quality = 44,
  signal?: AbortSignal,
): Promise<LiveViewSnapshot> {
  const q = new URLSearchParams({ profileId, quality: String(quality) });
  const timeoutSignal =
    typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
      ? AbortSignal.timeout(4_500)
      : undefined;
  const combinedSignal =
    signal && timeoutSignal && typeof AbortSignal.any === "function"
      ? AbortSignal.any([signal, timeoutSignal])
      : signal ?? timeoutSignal;
  const res = await fetch(`/ui/api/live-view/snapshot?${q.toString()}`, {
    cache: "no-store",
    ...(combinedSignal ? { signal: combinedSignal } : {}),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`);
  return {
    data: typeof body.data === "string" ? body.data : "",
    url: typeof body.url === "string" ? body.url : "",
    title: typeof body.title === "string" ? body.title : "",
    windowState: typeof body.windowState === "string" ? body.windowState : undefined,
    ts: typeof body.ts === "number" ? body.ts : Date.now(),
  };
}

export function liveViewStreamUrl(
  profileId: string,
  opts?: { quality?: number; maxWidth?: number; maxHeight?: number },
): string {
  const q = new URLSearchParams({ profileId });
  if (opts?.quality) q.set("quality", String(opts.quality));
  if (opts?.maxWidth) q.set("maxWidth", String(opts.maxWidth));
  if (opts?.maxHeight) q.set("maxHeight", String(opts.maxHeight));
  return `/ui/api/live-view/stream?${q.toString()}`;
}

export async function sendLiveViewAction(
  profileId: string,
  input: {
    action: "bringToFront" | "minimize" | "click" | "wheel" | "navigate" | "back" | "forward" | "reload";
    x?: number;
    y?: number;
    deltaY?: number;
    url?: string;
  },
): Promise<void> {
  const res = await fetch("/ui/api/live-view/action", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ profileId, ...input }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || body.ok === false) throw new Error(body.error || `HTTP ${res.status}`);
}
