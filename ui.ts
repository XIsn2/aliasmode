/**
 * Dashboard API — the `/ui/api/*` namespace consumed by the web UI.
 *
 * Kept entirely separate from the AdsPower-compatible API (server.ts /
 * handleRequest) so the `/api/v1|v2/*` compatibility contract is never touched.
 *
 * SECURITY: responses are redacted. They expose profile metadata (proxy
 * host:port, cookie COUNT, group, etc.) but NEVER secrets — no password, 2FA,
 * cookie values, or proxy credentials. Same rule the `inspect` command follows.
 */

import { BrowserLaunchError, CacheOperationError, defaultSetCookies, launchIdentityChanged, type Launcher } from "./launcher.ts";
import {
  CacheMigrationError,
  deleteBackupDir,
  discoverBackups,
  inspectTargetDir,
  type CacheMigrationMode,
} from "./cache-migration.ts";
import { CookieBotController, CookieBotError, type CookieBotConfigInput, type CookieBotStartInput } from "./cookie-bot.ts";
import { RpaController, RpaError } from "./rpa-engine.ts";
import { captureLiveViewSnapshot, performLiveViewAction, runLiveViewSession, type LiveViewActionInput } from "./live-view.ts";
import { ScheduledPlanError, ScheduledPlanService } from "./scheduled-plans.ts";
import type { RpaStartRunInput } from "./rpa-types.ts";
import { TempSecretBroker, TempSecretBrokerError } from "./temp-secret-broker.ts";
import { getOrCreateTempEnvManager, TempEnvError, type TempEnvManager } from "./temp-env-manager.ts";
import { bringTempWindowToFront, insertTempClipboardText } from "./temp-env-stealth.ts";
import {
  EphemeralManager,
  EphemeralManagerError,
  getOrCreateEphemeralManager,
  getOrCreateTempSecretBroker,
} from "./ephemeral-manager.ts";
import {
  RATE_LIMIT_BUCKETS,
  constantTimeMatch,
  getOrCreateDevGovernance,
  isAllowedLoopbackOrigin,
  isStrictLoopbackHost,
  redactErrorMessage,
  type DevGovernance,
} from "./dev-governance.ts";
import { getOrCreateMcpRegistry, type McpServerInput } from "./mcp-registry.ts";
import { buildRedactedAuditCsv, getOrCreateWebhookDispatcher, type WebhookEventType } from "./webhook-dispatcher.ts";
import { ALL_SETUP_CLIENTS, configureClients, type SetupClient } from "./agent/setup.ts";
import { MLIONIX_VERSION } from "./version.ts";
import type {
  TempSecretPolicy,
  TempSecretType,
  ExtensionEnablePolicy,
  ExtensionPinPolicy,
  ExtensionScopeMode,
  ExtensionTempScopeMode,
  ProfileStore,
} from "./store.ts";
import type { AutomationHealthStatus } from "./remote-types.ts";
import type { RemoteCoordinator } from "./remote.ts";
import type { AppConfigStore } from "./app-config.ts";
import type { CloudAuthRuntime } from "./cloud-auth.ts";
import type { CloudConnectionRuntime } from "./cloud-connection.ts";
import type {
  CloudBrowserCloseResult,
  CloudBrowserLifecycle,
} from "./cloud-browser.ts";
import type { StoreEventType } from "./contracts/cloud-v1.ts";
import type { McpTunnelLifecycle } from "./mcp-tunnel.ts";
import { normalizeCloudDiagnostics } from "./cloud-diagnostics.ts";
import { CloudApiError, CloudRequestError } from "./cloud-client.ts";
import { EmailVerificationRequiredError, SupabaseAuthRequestError } from "./supabase-auth.ts";
import {
  CloudProfileEditor,
  cloudProfileEditorErrorStatus,
} from "./cloud-profile-editor.ts";
import type { PendingSyncRuntime } from "./pending-sync.ts";
import type { StatePaths } from "./paths.ts";
import type { ChromiumRuntime, FingerprintVerdict, Profile, CookieRecord, ProxySpec, SavedProxyRecord, StoredProxyCheckStatus } from "./types.ts";
import { checkProxy as runProxyCheck, type ProxyCheckResult } from "./proxy-check.ts";
import { fetchDirectEgress, type EgressInfo } from "./egress.ts";
import { parseMoreLoginProxy, type ProxyProtocolChoice } from "./morelogin-proxy.ts";
import { handleProxyToolsRequest } from "./proxy-tools.ts";
import { handleTrashRequest } from "./trash.ts";
import { importInbox, importBuffers, prepareImportBuffers, ProfileImportError, type ImportOverrides } from "./inbox.ts";
import { hostChromiumRuntime, supportsChromium155Host } from "./mlionix-chromium.ts";
import { deleteInstalledChromiumKernel, installChromiumKernel, listChromiumKernels, refreshKernelManifest, resolveChromiumKernel, setKernelManifestUrl, syncUaChromiumMajor } from "./chromium-kernels.ts";
import { buildNewProfile, defaultProfileEngine, defaultScreen, expandBatchProfiles, hostScreenFloor, type BatchProfileRequest, type NewProfileInput } from "./create.ts";
import { createFirefoxProfileConfig, firefoxGraphicsRenderer, normalizeChromiumRuntime } from "./firefox-config.ts";
import { attachTimezones, lookupExitLocation, lookupProxyExitLocation, type FetchLike } from "./geoip.ts";
import {
  detectTunInterface,
  parseNetworkProxySettings,
  runNetworkCheck,
  type NetworkCheckResult,
} from "./network-settings.ts";

let lastNetworkCheckResult: NetworkCheckResult | undefined;

import { localeForCountry, localeForTimezone, normalizeProfileLocale } from "./profile-locale.ts";
import { normalizePrivacyControls, sanitizeClosedLoopbackPorts, sanitizeTlsCipherBlacklist } from "./fingerprint.ts";
import {
  accessControlFromPreset,
  normalizeIpLookupChannel,
  normalizeWebRtcProxyMode,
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
  type IpLookupChannel,
} from "./settings-presets.ts";
import { parseUpdateFile, rowsToUpdates, serializeCsv, serializeAdsTxt, serializeXlsxRows, parseStrictProxy, parseStrictResolution, parseStrictPlatformOs, parseStrictWindowAppearance, parseStrictTimezone, parseStrictCustomNo, parseStrictCores, parseStrictDeviceMemory, parseStrictSeed, decodeText, parseCookieText, cookiesForEngine } from "./parse.ts";
import type { ProfileExport } from "./parse.ts";
import { writeXlsx, readXlsx } from "./xlsx.ts";
import { generateTotp } from "./totp.ts";
import {
  checkAmoUpdate,
  checkWebStoreUpdate,
  installAmoAddon,
  installExtension,
  installFirefoxAddon,
  installWebStoreExtension,
  isAmoSource,
  isFirefoxAddonId,
  parseAmoSlug,
  parseWebStoreExtensionId,
  readExtensionIcon,
  readFirefoxAddonMeta,
  readManifestMeta,
  removeExtensionFiles,
  upgradeLocalExtension,
  type ExtensionFetch,
} from "./extensions.ts";
import { decodePortableProfile } from "./portable-profile.ts";
import { isSafeProfileId, PROFILE_ID_ERROR } from "./profile-id.ts";
import { normalizeProxySpec, proxyHostPort, proxyLegacyString, type ProxyInput } from "./proxy.ts";
import {
  coherentHardwareForGpu,
  convertMobilePersonaToDesktop,
  editedProfileHardware,
  generateProfileHardware,
  hostPlatformOs,
  isMobileUserAgent,
  pickDeterministicGpu,
} from "./fingerprint.ts";
import { setFirefoxScreen, syncFirefoxTimezone } from "./firefox-config.ts";
import { join, resolve, dirname } from "node:path";
import { spawn as spawnChild } from "node:child_process";
import { existsSync, readdirSync, readFileSync, mkdirSync, writeFileSync } from "node:fs";
import { getSystemErrorLogsSnapshot, recordSystemError, resolveErrorLogDir } from "./error-log.ts";
import { validAgentAuthorization } from "./agent-control.ts";
import { AgentError, type AgentRunner } from "./agent-runner.ts";
import type { ChannelGateway } from "./channels/gateway.ts";
import { runtimeDownloads } from "./runtime-download.ts";
import {
  WindowSyncController,
  WindowSyncError,
  type SyncBatchInputRequest,
  type SyncLayoutInput,
  type SyncStartInput,
  type SyncTabsInput,
} from "./window-sync.ts";

/** Readiness metadata supplied by the desktop parent process. */
export interface UiHealthMetadata {
  version: string;
  root: string;
  instance: string;
}

/** Redacted, dashboard-safe view of a profile + its live status. */
export interface UiProfile {
  id: string;
  name: string;
  /** Browser family. Legacy profiles without a value are Chromium. */
  engine: "chromium" | "firefox";
  /** Present only for the opt-in Chromium 155 beta. */
  chromiumRuntime?: ChromiumRuntime;
  chromiumVersion?: string;
  group: string;
  /** Account platform: "x.com", "telegram.org", or "" (none). */
  platform: string;
  /** "host:port" only — never user/pass. Null when the profile has no proxy. */
  proxy: string | null;
  /** Safe validation message for a quarantined legacy proxy. */
  proxyError?: string;
  /** Last inline proxy check status persisted for this profile (F4). */
  proxyCheck?: StoredProxyCheckStatus;
  timezone: string;
  cookieCount: number;
  seeded: boolean;
  screen: string;
  mobilePersona?: boolean;
  /** Whether a 2FA secret is stored (drives the row's authenticator button). */
  has2fa: boolean;
  /** Store serial (SQLite rowid) — the roster's default "No." for this profile. */
  serial: number | null;
  /** Creation time, ms. 0 for rows imported before the column existed. */
  createdAt: number;
  /** Most recent launch, ms. 0 when this profile has never been opened here. */
  lastOpenAt: number;
  /** Operator-chosen "custom NO.", or "" when the serial is used instead. */
  customNo: string;
  /** Operator notes/remarks (F3). */
  notes?: string;
  running: boolean;
  /** True when launched by the AI Assistant / Agent control layer. */
  aiManaged?: boolean;
  /** The open browser runs with an older proxy or fingerprint than the saved one. */
  restartPending?: boolean;
  /** Cookies added while the profile was closed; the next start sets them. */
  pendingCookieCount?: number;
  debugPort?: number;
  startedAt?: number;
  healthStatus?: AutomationHealthStatus;
  healthObservedAt?: number | null;
  /**
   * Whether the last launch's measured fingerprint still matches the one an
   * import claimed. Null when nothing was imported to check against — that is
   * "unknown", not "verified", and the dashboard must render it as neither.
   */
  fpVerdict: FingerprintVerdict | null;
  /** ISO-8601 instant of the last measurement; "" if never launched. */
  fpCapturedAt: string;
}

function profileEngine(profile: unknown): "chromium" | "firefox" {
  return typeof profile === "object" && profile !== null && "engine" in profile && profile.engine === "firefox"
    ? "firefox"
    : "chromium";
}

function openResponse(
  profile: unknown,
  result: { port?: number; warning?: string },
): Response {
  const engine = profileEngine(profile);
  return Response.json({
    ok: true,
    ...(engine === "firefox"
      ? { engine, capabilities: { cdp: false, pdf: false, chromeExtensions: false } }
      : { port: result.port }),
    ...(result.warning === undefined ? {} : { warning: result.warning }),
  });
}

/**
 * Map the store into redacted UiProfiles joined with running state. Status comes
 * from the launches table, which is authoritative for every browser THIS manager
 * started — campaign-launched or dashboard-launched alike (one manager per box).
 */
export function listUiProfiles(store: ProfileStore): UiProfile[] {
  const launches = new Map(store.listLaunches().map((l) => [l.profileId, l]));
  const meta = store.listProfileMeta();
  const pendingCookies = store.pendingCookieCounts();
  const proxyChecks = store.listProxyCheckStatuses();
  return store.listProfiles().map((p) => {
    const l = launches.get(p.id);
    const proxyCheck = proxyChecks.get(p.id);
    return {
      id: p.id,
      name: p.name,
      engine: profileEngine(p),
      ...(p.chromiumRuntime ? { chromiumRuntime: p.chromiumRuntime } : {}),
      ...(p.chromiumVersion ? { chromiumVersion: p.chromiumVersion } : {}),
      group: p.group,
      platform: p.platform ?? "",
      tags: p.tags ?? [],
      proxy: p.proxy ? proxyHostPort(p.proxy) : null,
      ...(p.proxyError ? { proxyError: p.proxyError } : {}),
      ...(proxyCheck ? { proxyCheck } : {}),
      timezone: p.timezone,
      cookieCount: p.cookies.length,
      seeded: p.seeded,
      screen: `${p.screenWidth}x${p.screenHeight}`,
      has2fa: !!(p.twofa && p.twofa.trim()),
      serial: meta.get(p.id)?.serial ?? null,
      createdAt: meta.get(p.id)?.createdAt ?? 0,
      lastOpenAt: meta.get(p.id)?.lastOpenAt ?? 0,
      customNo: p.customNo ?? "",
      ...(p.notes ? { notes: p.notes } : {}),
      mobilePersona: isMobileUserAgent(p.ua),
      running: !!l,
      ...(l?.aiManaged ? { aiManaged: true } : {}),
      ...(l && launchIdentityChanged(p, l) ? { restartPending: true } : {}),
      ...(pendingCookies.get(p.id) ? { pendingCookieCount: pendingCookies.get(p.id) } : {}),
      ...(profileEngine(p) === "chromium" ? { debugPort: l?.debugPort } : {}),
      startedAt: l?.startedAt,
      // null when nothing was imported to check this profile against.
      fpVerdict: p.fpVerdict ?? null,
      fpCapturedAt: p.fpObserved?.capturedAt ?? "",
    };
  });
}

async function readLatestDiagnose(reportsRoot = "reports"): Promise<unknown | null> {
  try {
    const f = Bun.file(join(reportsRoot, "diagnose-latest.json"));
    if (!(await f.exists())) return null;
    return await f.json();
  } catch {
    return null;
  }
}

const msg = (e: unknown) => (e instanceof Error ? e.message : String(e));

let cachedDirectEgress: { value: EgressInfo | null; expiresAt: number } | null = null;
let inFlightDirectEgress: Promise<EgressInfo | null> | null = null;
async function getSharedDirectEgress(): Promise<EgressInfo | null> {
  const now = Date.now();
  if (cachedDirectEgress && cachedDirectEgress.expiresAt > now) {
    return cachedDirectEgress.value;
  }
  if (!inFlightDirectEgress) {
    inFlightDirectEgress = fetchDirectEgress({ timeoutMs: 6_000 })
      .catch(() => null)
      .then((value) => {
        cachedDirectEgress = { value, expiresAt: Date.now() + 60_000 };
        return value;
      })
      .finally(() => {
        inFlightDirectEgress = null;
      });
  }
  return inFlightDirectEgress;
}

function formatHttpsProxyUrl(spec: ProxySpec): string {
  const host = spec.host.includes(":") ? `[${spec.host}]` : spec.host;
  const auth = spec.user
    ? `${encodeURIComponent(spec.user)}:${encodeURIComponent(spec.pass)}@`
    : "";
  return `https://${auth}${host}:${spec.port}`;
}

function readProfileIpChannels(store: ProfileStore): Record<string, IpLookupChannel> {
  const raw = store.getUiPreference("profileIpChannels");
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const out: Record<string, IpLookupChannel> = {};
    for (const [k, v] of Object.entries(parsed)) {
      const ch = normalizeIpLookupChannel(v);
      if (ch) out[k] = ch;
    }
    return out;
  } catch {
    return {};
  }
}

function setProfileIpChannelOverride(store: ProfileStore, profileId: string, channelRaw: unknown): void {
  const map = readProfileIpChannels(store);
  const ch = normalizeIpLookupChannel(channelRaw);
  if (ch) map[profileId] = ch;
  else delete map[profileId];
  store.setUiPreference("profileIpChannels", JSON.stringify(map));
}

function resolveEffectiveIpChannel(store: ProfileStore, profileId?: string, explicit?: unknown): IpLookupChannel {
  const direct = normalizeIpLookupChannel(explicit);
  if (direct) return direct;
  if (profileId) {
    const override = readProfileIpChannels(store)[profileId];
    if (override) return override;
  }
  return parseIpChannelSettings(store.getUiPreference("ipChannelSettings")).channel;
}

/** Check HTTP, SOCKS5, or HTTPS proxy specs with shared direct-IP caching and IP channel selection. */
async function checkAnyProxySpec(spec: ProxySpec, channel?: IpLookupChannel): Promise<ProxyCheckResult> {
  const direct = await getSharedDirectEgress();
  if (spec.type === "https") {
    const proxyUrl = formatHttpsProxyUrl(spec);
    let authFailed = false;
    let fallbackUsed = false;
    const info = await fetchDirectEgress(
      {
        timeoutMs: 8_000,
        ...(channel ? {
          channel,
          onEndpointUsed: (_endpoint, fb) => {
            if (fb) fallbackUsed = true;
          },
        } : {}),
      },
      ((input: RequestInfo | URL, init?: RequestInit) =>
        fetch(input, { ...init, proxy: proxyUrl })) as typeof fetch,
      (failure) => {
        if (failure === "proxy_authentication_failed") authFailed = true;
      },
    ).catch(() => null);
    if (!info) {
      return {
        status: "failed",
        attempts: 1,
        successes: 0,
        reason: authFailed ? "authentication_failed" : "connection_failed",
        ...(channel ? { channel } : {}),
      };
    }
    if (direct && info.ip === direct.ip) {
      return { status: "failed", attempts: 1, successes: 0, reason: "proxy_bypassed", ...(channel ? { channel } : {}) };
    }
    return {
      status: "working",
      attempts: 1,
      successes: 1,
      ip: info.ip,
      ...(info.country ? { country: info.country } : {}),
      ...(info.region ? { region: info.region } : {}),
      ...(info.city ? { city: info.city } : {}),
      ...(channel ? { channel, ...(fallbackUsed ? { fallbackUsed: true } : {}) } : {}),
    };
  }
  return runProxyCheck(spec, { direct, timeoutMs: 8_000, ...(channel ? { channel } : {}) });
}

/**
 * Below 2 GB free Chromium gives sites no new storage and below 1 GB it evicts their data;
 * Firefox evicts the least recently used sites when the disk runs low. 5 GB warns before that.
 */
export const LOW_DISK_SPACE_BYTES = 5 * 1024 ** 3;

type CloudRestoreStage = "auth_refresh" | "cloud_status" | "lifecycle_resume";
type CloudRestoreCategory = "network" | "service" | "authentication";

interface CloudRestoreFailure {
  ok: false;
  error: string;
  stage: CloudRestoreStage;
  retryable: boolean;
  category: CloudRestoreCategory;
  code: string;
}

const PERMANENT_CLOUD_SESSION_ERRORS = new Set([
  "authentication_required",
  "email_not_verified",
  "device_revoked",
  "membership_revoked",
]);

function retryableHttpStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status < 600);
}

function cloudRestoreFailure(error: unknown, stage: CloudRestoreStage): CloudRestoreFailure {
  if (error instanceof EmailVerificationRequiredError) {
    return {
      ok: false,
      error: "Saved Cloud session is no longer valid. Sign in again.",
      stage,
      retryable: false,
      category: "authentication",
      code: "email_not_verified",
    };
  }
  if (error instanceof SupabaseAuthRequestError) {
    if (!error.failure.retryable) {
      return {
        ok: false,
        error: "Saved Cloud session is no longer valid. Sign in again.",
        stage,
        retryable: false,
        category: "authentication",
        code: "authentication_invalid",
      };
    }
    const network = error.failure.kind !== "http";
    return {
      ok: false,
      error: "Saved Cloud session could not be restored. Try again when the connection is available.",
      stage,
      retryable: true,
      category: network ? "network" : "service",
      code: network ? "network_unavailable" : "service_unavailable",
    };
  }
  if (error instanceof CloudRequestError) {
    return {
      ok: false,
      error: "Saved Cloud session could not be restored. Try again when the connection is available.",
      stage,
      retryable: true,
      category: "network",
      code: "network_unavailable",
    };
  }
  if (
    error instanceof CloudApiError
    && (error.status === 401 || PERMANENT_CLOUD_SESSION_ERRORS.has(error.code))
  ) {
    return {
      ok: false,
      error: "Saved Cloud session is no longer valid. Sign in again.",
      stage,
      retryable: false,
      category: "authentication",
      code: PERMANENT_CLOUD_SESSION_ERRORS.has(error.code) ? error.code : "authentication_invalid",
    };
  }
  if (
    error instanceof CloudApiError
    && (retryableHttpStatus(error.status) || error.code === "rate_limited" || error.code === "internal_error")
  ) {
    return {
      ok: false,
      error: "Saved Cloud session could not be restored. Try again when the connection is available.",
      stage,
      retryable: true,
      category: "service",
      code: "service_unavailable",
    };
  }
  return {
    ok: false,
    error: "Saved Cloud session could not be restored. Try again when the connection is available.",
    stage,
    retryable: true,
    category: "service",
    code: "response_invalid",
  };
}

const STORE_EVENT_TYPES = new Set<unknown>(["entry_click", "store_view", "pay_click"] satisfies StoreEventType[]);

/** A store placement slug such as `sidebar-cart`, or null. */
function storeSrc(value: unknown): string | null {
  return typeof value === "string" && /^[a-z0-9-]{1,64}$/.test(value) ? value : null;
}

function rejectUntrustedJsonMutation(req: Request): Response | null {
  if (!isStrictLoopbackHost(req.headers.get("host"), true)) {
    return Response.json({ ok: false, error: "forbidden Host header" }, { status: 403 });
  }
  const secFetchSite = (req.headers.get("sec-fetch-site") ?? "").trim().toLowerCase();
  if (secFetchSite === "cross-site") {
    return Response.json({ ok: false, error: "cross-site requests are forbidden" }, { status: 403 });
  }
  if (!req.headers.get("content-type")?.toLowerCase().startsWith("application/json")) {
    return Response.json({ ok: false, error: "application/json is required" }, { status: 415 });
  }
  const origin = req.headers.get("origin");
  if (origin !== null) {
    if (!isAllowedLoopbackOrigin(origin) || origin !== new URL(req.url).origin) {
      return Response.json({ ok: false, error: "cross-origin requests are forbidden" }, { status: 403 });
    }
  }
  return null;
}

function rejectUnauthenticatedSensitiveUi(
  req: Request,
  options: UiRuntimeOptions,
  governance?: DevGovernance,
): Response | null {
  if (!isStrictLoopbackHost(req.headers.get("host"), true)) {
    return noStoreJson({ ok: false, error: "forbidden Host header" }, 403);
  }
  const secFetchSite = (req.headers.get("sec-fetch-site") ?? "").trim().toLowerCase();
  if (secFetchSite === "cross-site") {
    return noStoreJson({ ok: false, error: "cross-site requests are forbidden" }, 403);
  }
  const origin = req.headers.get("origin");
  if (origin !== null && (!isAllowedLoopbackOrigin(origin) || origin !== new URL(req.url).origin)) {
    return noStoreJson({ ok: false, error: "cross-origin requests are forbidden" }, 403);
  }
  const expectedNonce = options.uiNonce?.trim();
  if (expectedNonce) {
    const providedNonce = req.headers.get("x-mlionix-ui-nonce")?.trim() ?? "";
    if (constantTimeMatch(providedNonce, expectedNonce)) return null;
    if (governance && !governance.isRevoked()) {
      const rawToken = governance.getRawToken();
      const providedToken = governance.extractTokenFromRequest(req);
      if (rawToken && providedToken && constantTimeMatch(providedToken, rawToken)) {
        return null;
      }
    }
    return noStoreJson({ ok: false, error: "authentication required for sensitive UI route" }, 401);
  }
  return null;
}

function normalizeCookieDomain(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const input = value.trim().toLowerCase();
  if (!input || /[\x00-\x20\x7f]/.test(input)) return null;
  const includeSubdomains = input.startsWith(".");
  const candidate = includeSubdomains ? input.slice(1) : input;
  try {
    const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate) ? candidate : `https://${candidate}`);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    const hostname = parsed.hostname.toLowerCase();
    if (!hostname) return null;
    return includeSubdomains ? `.${hostname}` : hostname;
  } catch {
    return null;
  }
}

/** One cookie from the Add cookie form, or the reason it is invalid. */
function singleCookie(body: Record<string, unknown>): CookieRecord | string {
  const name = body.name;
  const value = body.value;
  const domain = normalizeCookieDomain(body.domain);
  const path = body.path === undefined ? "/" : body.path;
  if (typeof name !== "string" || !name || /[\s\x00-\x1f\x7f;=]/.test(name)) return "cookie name is invalid";
  if (typeof value !== "string" || /[\x00-\x1f\x7f;]/.test(value)) return "cookie value is invalid";
  if (!domain) return "cookie domain is invalid";
  if (typeof path !== "string" || !path.startsWith("/")) return "cookie path must start with /";
  return {
    name,
    value,
    domain,
    path,
    expires: Math.floor(Date.now() / 1_000) + 31_536_000,
    secure: true,
    sameSite: "Lax",
  };
}

function cloudCloseResponse(result: CloudBrowserCloseResult): Response {
  if (!result.closed) {
    return Response.json(
      { ok: false, error: "browser teardown unconfirmed" },
      { status: 500 },
    );
  }
  // The dashboard shows its own translated notice for this case. A conflict keeps its message.
  if (result.captureFailed && result.sync !== "conflict") {
    return Response.json({
      ok: true,
      sync: result.sync,
      captureFailed: true,
      warning: "Browser closed, but its latest session could not be read. Cloud keeps the last saved copy, and this device saves the newer session to Cloud the next time you open the profile here.",
    });
  }
  if (result.sync === "pending") {
    return Response.json({
      ok: true,
      sync: result.sync,
      warning: "Browser closed. Saving this profile to Cloud will retry automatically.",
    });
  }
  if (result.sync === "conflict") {
    return Response.json({
      ok: true,
      sync: result.sync,
      warning: "Browser closed, but Cloud could not accept the saved session. The encrypted snapshot remains on this device.",
    });
  }
  return Response.json({ ok: true, sync: result.sync });
}

function noStoreJson(body: unknown, status = 200): Response {
  return Response.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

// Shell UI language preference. localStorage cannot persist it: the desktop
// shell serves the UI from a random loopback port each launch, and localStorage
// is origin-scoped (http://127.0.0.1:PORT), so it is wiped on every restart.
// Persist to <state-root>/shell.json instead. The value is a BCP47 language
// tag validated by pattern only, so adding a locale never needs backend changes.
const SHELL_LANGUAGE_PATTERN = /^[a-z]{2,3}(-[A-Za-z]{2,8})?$/;

function shellLanguagePath(paths?: StatePaths): string | null {
  if (!paths?.root) return null;
  return join(paths.root, "shell.json");
}

/** The saved shell language, or null when the user never chose one (the UI then follows the system language). */
export function readShellLanguage(paths?: StatePaths): string | null {
  try {
    const file = shellLanguagePath(paths);
    if (!file) return null;
    const raw = JSON.parse(readFileSync(file, "utf8")) as { language?: unknown };
    if (typeof raw.language === "string" && SHELL_LANGUAGE_PATTERN.test(raw.language)) return raw.language;
  } catch {
    // Missing or corrupt file: nothing chosen yet.
  }
  return null;
}

export function writeShellLanguage(paths: StatePaths | undefined, language: string): void {
  if (!SHELL_LANGUAGE_PATTERN.test(language)) throw new Error(`Invalid language tag: ${language}`);
  const file = shellLanguagePath(paths);
  if (!file) throw new Error("Shell language storage is unavailable");
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify({ language })}\n`, "utf8");
}

function proxyCheckView(result: ProxyCheckResult): ProxyCheckResult {
  return {
    status: result.status,
    attempts: result.attempts,
    successes: result.successes,
    ...(result.reason ? { reason: result.reason } : {}),
    ...(result.ip ? { ip: result.ip } : {}),
    ...(result.country ? { country: result.country } : {}),
    ...(result.region ? { region: result.region } : {}),
    ...(result.city ? { city: result.city } : {}),
    ...(result.rotating !== undefined ? { rotating: result.rotating } : {}),
  };
}
const APPLICATION_ROOT = resolve(import.meta.dir);

let appVersionPromise: Promise<string> | null = null;
function appVersion(): Promise<string> {
  if (!appVersionPromise) {
    appVersionPromise = (async () => {
      try {
        const file = Bun.file(join(APPLICATION_ROOT, "VERSION.txt"));
        if (!(await file.exists())) return "dev";
        return (await file.text()).trim() || "dev";
      } catch {
        return "dev";
      }
    })();
  }
  return appVersionPromise;
}

/**
 * Full editable detail for the Edit modal — UNLIKE the redacted list view, this
 * DOES include the account secrets and full proxy creds, because you can't edit
 * what you can't see. Safe only because the dashboard is loopback-only (same
 * trust boundary as the `inspect` command).
 */
/** The hardware a profile is set to report, for display. Engines choose what is absent. */
function storedHardware(p: Profile): { gpu?: string; cores?: number; deviceMemory?: number } | undefined {
  // Prefer explicitly pinned Chromium GPU renderer, otherwise Firefox's computed renderer.
  const gpu = p.hardware?.gpuRenderer ?? (p.firefox ? firefoxGraphicsRenderer(p) : undefined);
  const cores = p.hardware?.cores ?? p.firefox?.config["navigator.hardwareConcurrency"];
  const deviceMemory = p.hardware?.deviceMemory;
  const hardware = {
    ...(typeof gpu === "string" && gpu ? { gpu } : {}),
    ...(typeof cores === "number" ? { cores } : {}),
    ...(typeof deviceMemory === "number" ? { deviceMemory } : {}),
  };
  return Object.keys(hardware).length ? hardware : undefined;
}

function profileEditView(p: Profile) {
  const px = p.proxy;
  const proxy = px ? proxyLegacyString(px) : "";
  const conversion = isMobileUserAgent(p.ua) ? convertMobilePersonaToDesktop(p) : null;
  return {
    id: p.id, name: p.name, engine: profileEngine(p), ...(p.chromiumRuntime ? { chromiumRuntime: p.chromiumRuntime } : {}), ...(p.chromiumVersion ? { chromiumVersion: p.chromiumVersion } : {}),
    ...(storedHardware(p) ? { hardware: storedHardware(p) } : {}),
    group: p.group, platform: p.platform ?? "",
    proxyType: px?.type ?? "http", proxy,
    ...(p.proxyError ? { proxyError: p.proxyError } : {}),
    username: p.username, password: p.password,
    email: p.email ?? "", emailPassword: p.emailPassword ?? "", twofa: p.twofa,
    resolution: `${p.screenWidth}*${p.screenHeight}`,
    extensions: p.extensions ?? [],
    tags: (p.tags ?? []).join(", "),
    customNo: p.customNo ?? "",
    ...(p.notes ? { notes: p.notes } : {}),
    platformOs: p.platformOs ?? "",
    timezone: p.timezone,
    ...(p.timezoneManual ? { timezoneManual: true } : {}),
    locale: p.locale ?? "",
    webRtcMode: p.webRtcMode ?? "",
    cores: p.hardware ? String(p.hardware.cores) : "",
    deviceMemory: p.hardware?.deviceMemory !== undefined ? String(p.hardware.deviceMemory) : "",
    gpuVendor: p.hardware?.gpuVendor ?? "",
    gpuRenderer: p.hardware?.gpuRenderer ?? "",
    gpuAnchor: p.hardware?.gpuAnchor ?? "",
    doNotTrack: p.privacyControls?.doNotTrack === true ? "on" : "",
    tlsCipherBlacklist: p.privacyControls?.tlsCipherBlacklist ?? "",
    geolocationMode: p.privacyControls?.geolocationMode ?? "",
    geolocationCoords: p.privacyControls?.geolocation
      ? `${p.privacyControls.geolocation.lat},${p.privacyControls.geolocation.lon}`
      : "",
    portScanProtection: p.privacyControls?.portScanProtection === true ? "on" : "",
    closedLoopbackPorts: p.privacyControls?.closedLoopbackPorts ?? "",
    fingerprintSeed: String(p.fingerprintSeed),
    cookieCount: p.cookies.length, seeded: p.seeded,
    mobilePersona: !!conversion,
    ...(conversion ? {
      desktopConversion: {
        platform: conversion.platform,
        resolution: `${conversion.profile.screenWidth}*${conversion.profile.screenHeight}`,
        screenChanged: conversion.screenChanged,
      },
    } : {}),
  };
}

/** `{ restartRequired: true }` when the open browser runs with an older proxy or fingerprint than the saved one. */
function restartRequired(store: ProfileStore, id: string): { restartRequired?: true } {
  const launch = store.getLaunch(id);
  const profile = launch ? store.getProfile(id) : null;
  return profile && launchIdentityChanged(profile, launch) ? { restartRequired: true } : {};
}

/**
 * Apply a partial field set onto a profile in place. Only keys present in `set`
 * change — everything else (cookies, fingerprint seed, seeded) is preserved.
 * This is what makes single-edit and file bulk-update safe. Shared by both.
 */
function applyEdits(p: Profile, set: Record<string, unknown>): boolean {
  let proxyChanged = false;
  if ("name" in set) p.name = String(set.name ?? "");
  if ("group" in set) p.group = String(set.group ?? "");
  if ("platform" in set) p.platform = String(set.platform ?? "");
  if ("username" in set) p.username = String(set.username ?? "");
  if ("password" in set) p.password = String(set.password ?? "");
  if ("email" in set) p.email = String(set.email ?? "");
  if ("emailPassword" in set) p.emailPassword = String(set.emailPassword ?? "");
  if ("twofa" in set) p.twofa = String(set.twofa ?? "");
  if ("resolution" in set) {
    const r = parseStrictResolution(set.resolution);
    if (profileEngine(p) === "firefox" && (p.screenWidth !== r.width || p.screenHeight !== r.height)) {
      setFirefoxScreen(p, r.width, r.height);
    }
    p.screenWidth = r.width;
    p.screenHeight = r.height;
  }
  if ("platformOs" in set) {
    const platformOs = parseStrictPlatformOs(set.platformOs);
    if (profileEngine(p) === "firefox" && platformOs !== (p.platformOs ?? "")) {
      throw new Error("Firefox operating system cannot be changed");
    }
    p.platformOs = platformOs;
  }
  if ("locale" in set) p.locale = normalizeProfileLocale(set.locale) ?? p.locale;
  if ("timezone" in set) {
    p.timezone = parseStrictTimezone(set.timezone);
    // A typed timezone stays when the proxy changes and on every launch. A blank one follows the proxy.
    if (p.timezone) p.timezoneManual = true;
    else delete p.timezoneManual;
    syncFirefoxTimezone(p);
  }
  if ("fingerprintSeed" in set) p.fingerprintSeed = parseStrictSeed(set.fingerprintSeed);
  if ("cores" in set) {
    const hardware = editedProfileHardware(p, parseStrictCores(set.cores));
    if (hardware) p.hardware = hardware;
    else delete p.hardware;
  }
  if ("deviceMemory" in set) {
    const deviceMemory = parseStrictDeviceMemory(set.deviceMemory);
    if (deviceMemory === undefined) {
      // Blank clears only the memory pin; the processor count and GPU lock stay as stored.
      if (p.hardware) {
        const { deviceMemory: _cleared, ...rest } = p.hardware;
        if (rest.cores !== undefined) p.hardware = rest;
      }
    } else {
      const base = p.hardware ?? generateProfileHardware(p.fingerprintSeed);
      p.hardware = { ...base, deviceMemory };
    }
  }
  if ("gpuVendor" in set || "gpuRenderer" in set || "gpuAnchor" in set) {
    const hasVendor = "gpuVendor" in set;
    const hasRenderer = "gpuRenderer" in set;
    const hasAnchor = "gpuAnchor" in set;
    const rawVendor = (hasVendor ? String(set.gpuVendor ?? "") : (p.hardware?.gpuVendor ?? "")).trim();
    const rawRenderer = (hasRenderer ? String(set.gpuRenderer ?? "") : (p.hardware?.gpuRenderer ?? "")).trim();
    const rawAnchor = (hasAnchor ? String(set.gpuAnchor ?? "") : (p.hardware?.gpuAnchor ?? "")).trim();
    if (!rawVendor && !rawRenderer) {
      if (p.hardware) {
        const { gpuVendor: _v, gpuRenderer: _r, gpuAnchor: _a, ...rest } = p.hardware;
        if (rest.cores !== undefined) p.hardware = rest;
      }
    } else {
      if (!rawVendor || !rawRenderer) {
        throw new Error("Both GPU vendor and renderer are required when pinning a GPU");
      }
      const base = p.hardware ?? coherentHardwareForGpu(
        { vendor: rawVendor, renderer: rawRenderer, ...(rawAnchor ? { anchor: rawAnchor } : {}) },
        p.fingerprintSeed,
      );
      const { gpuAnchor: _prevAnchor, ...baseNoAnchor } = base;
      p.hardware = {
        ...baseNoAnchor,
        gpuVendor: rawVendor,
        gpuRenderer: rawRenderer,
        ...(rawAnchor ? { gpuAnchor: rawAnchor } : {}),
      };
    }
  }
  if ("proxy" in set) {
    const nextProxy = parseStrictProxy(set.proxyType ?? p.proxy?.type ?? "http", set.proxy);
    const previousProxy = p.proxy;
    proxyChanged = !!p.proxyError ||
      previousProxy?.type !== nextProxy?.type ||
      previousProxy?.host !== nextProxy?.host ||
      previousProxy?.port !== nextProxy?.port ||
      previousProxy?.user !== nextProxy?.user ||
      previousProxy?.pass !== nextProxy?.pass;
    p.proxy = nextProxy;
    delete p.proxyError;
  }
  if ("extensions" in set) {
    p.extensions = Array.isArray(set.extensions) ? set.extensions.map(String) : [];
  }
  if ("tags" in set) {
    p.tags = Array.isArray(set.tags)
      ? set.tags.map(String)
      : String(set.tags ?? "").split(",").map((t) => t.trim()).filter(Boolean);
  }
  if ("customNo" in set) p.customNo = parseStrictCustomNo(set.customNo);
  if ("webRtcMode" in set) {
    const mode = normalizeWebRtcProxyMode(set.webRtcMode);
    if (mode) p.webRtcMode = mode;
    else delete p.webRtcMode;
  }
  if (
    "doNotTrack" in set ||
    "tlsCipherBlacklist" in set ||
    "geolocationMode" in set ||
    "geolocationCoords" in set ||
    "portScanProtection" in set ||
    "closedLoopbackPorts" in set
  ) {
    const next = { ...(p.privacyControls ?? {}) };
    if ("doNotTrack" in set) {
      const v = String(set.doNotTrack ?? "").trim().toLowerCase();
      if (v === "on" || v === "true" || v === "1") next.doNotTrack = true;
      else if (v === "off" || v === "false" || v === "0") next.doNotTrack = false;
      else delete next.doNotTrack;
    }
    if ("tlsCipherBlacklist" in set) {
      const raw = String(set.tlsCipherBlacklist ?? "").trim();
      if (!raw) {
        delete next.tlsCipherBlacklist;
      } else {
        const clean = sanitizeTlsCipherBlacklist(raw);
        if (!clean) throw new Error("TLS cipher blacklist must be comma-separated 4-digit hex IDs like 0x0001,0x0002");
        next.tlsCipherBlacklist = clean;
      }
    }
    if ("geolocationMode" in set) {
      const m = String(set.geolocationMode ?? "").trim().toLowerCase();
      if (m === "prompt" || m === "block" || m === "allow") next.geolocationMode = m;
      else delete next.geolocationMode;
    }
    if ("geolocationCoords" in set) {
      const raw = String(set.geolocationCoords ?? "").trim();
      if (!raw) {
        delete next.geolocation;
      } else {
        const parts = raw.split(",").map((s) => s.trim());
        const lat = Number(parts[0]);
        const lon = Number(parts[1]);
        const acc = parts[2] !== undefined && parts[2] !== "" ? Number(parts[2]) : undefined;
        if (
          parts.length < 2 || parts.length > 3 ||
          !Number.isFinite(lat) || lat < -90 || lat > 90 ||
          !Number.isFinite(lon) || lon < -180 || lon > 180 ||
          (acc !== undefined && (!Number.isFinite(acc) || acc <= 0))
        ) {
          throw new Error("Geolocation coordinates must be lat,lon[,accuracy] (e.g. 35.6762,139.6503)");
        }
        next.geolocation = acc !== undefined ? { lat, lon, accuracy: Math.round(acc) } : { lat, lon };
      }
    }
    if ("portScanProtection" in set) {
      const v = String(set.portScanProtection ?? "").trim().toLowerCase();
      if (v === "on" || v === "true" || v === "1") next.portScanProtection = true;
      else delete next.portScanProtection;
    }
    if ("closedLoopbackPorts" in set) {
      const raw = String(set.closedLoopbackPorts ?? "").trim();
      if (!raw) {
        delete next.closedLoopbackPorts;
      } else {
        const clean = sanitizeClosedLoopbackPorts(raw);
        if (!clean) throw new Error("Closed loopback ports must be port numbers or ranges like 22,3389,5900-5910");
        next.closedLoopbackPorts = clean;
      }
    }
    const normalized = normalizePrivacyControls(next);
    if (normalized) p.privacyControls = normalized;
    else delete p.privacyControls;
  }
  if ("notes" in set) {
    const notes = String(set.notes ?? "").trim();
    if (notes) p.notes = notes;
    else delete p.notes;
  }
  return proxyChanged;
}

function legalAcceptanceIsCurrent(legal: {
  current: { terms: string; privacy: string; acceptableUse: string };
  accepted: { terms: string; privacy: string; acceptableUse: string } | null;
}): boolean {
  return !!legal.accepted &&
    legal.accepted.terms === legal.current.terms &&
    legal.accepted.privacy === legal.current.privacy &&
    legal.accepted.acceptableUse === legal.current.acceptableUse;
}

export interface UiRuntimeOptions {
  /** The in-app AI agent; desktop only, authorized like scripts. */
  agent?: AgentRunner;
  agentNonce?: string;
  /** Messaging channel gateway (Telegram, etc.) bridged to the in-app agent. */
  channels?: ChannelGateway;
  /** Local scheduled plan scheduler and run-history service. */
  scheduledPlans?: ScheduledPlanService;
  appConfig?: AppConfigStore;
  paths?: StatePaths;
  defaultCloudUrl?: string;
  cloudAuth?: CloudAuthRuntime;
  cloudConnection?: CloudConnectionRuntime;
  pendingSync?: PendingSyncRuntime;
  cloudBrowser?: CloudBrowserLifecycle;
  mcpTunnel?: McpTunnelLifecycle;
  health?: UiHealthMetadata | null;
  timezoneFetch?: FetchLike;
  proxyCheck?: (proxy: ProxySpec) => Promise<ProxyCheckResult>;
  extensionFetch?: ExtensionFetch;
  /** Sets cookies in an open browser. Defaults to Playwright's addCookies. */
  setCookies?: (ws: string, cookies: CookieRecord[]) => Promise<void>;
  /** Mode whose runtimes were wired when this process started. */
  runtimeMode?: "unconfigured" | "local" | "cloud";
  /** Multi-window synchronizer controller managing the Windows sync sidecar. */
  sync?: WindowSyncController;
  /** Automated Cookie Robot task & template controller. */
  cookieBot?: CookieBotController;
  /** Automated visual RPA workflow engine & controller. */
  rpa?: RpaController;
  /** Ephemeral isolated browser container manager. */
  ephemeral?: EphemeralManager;
  /** RAM-only Temporary Environment SecretBroker. */
  secrets?: TempSecretBroker;
  tempEnv?: TempEnvManager;
  /** Local API / MCP / CLI developer governance controller. */
  governance?: DevGovernance;
  /** Desktop-injected UI nonce protecting sensitive /ui/api/{dev,ephemeral,secrets} routes. */
  uiNonce?: string;
}

const defaultSyncControllers = new WeakMap<ProfileStore, WindowSyncController>();
const defaultCookieBotControllers = new WeakMap<ProfileStore, CookieBotController>();
const defaultRpaControllers = new WeakMap<ProfileStore, RpaController>();

function getOrCreateSyncController(
  store: ProfileStore,
  explicit?: WindowSyncController,
): WindowSyncController {
  if (explicit) return explicit;
  let controller = defaultSyncControllers.get(store);
  if (!controller) {
    controller = new WindowSyncController({ store });
    defaultSyncControllers.set(store, controller);
  }
  return controller;
}

function getOrCreateCookieBotController(
  store: ProfileStore,
  launcher: Launcher,
  explicit?: CookieBotController,
): CookieBotController {
  if (explicit) return explicit;
  let controller = defaultCookieBotControllers.get(store);
  if (!controller) {
    controller = new CookieBotController({ store, launcher });
    defaultCookieBotControllers.set(store, controller);
  }
  return controller;
}

function getOrCreateRpaController(
  store: ProfileStore,
  launcher: Launcher,
  explicit?: RpaController,
): RpaController {
  if (explicit) return explicit;
  let controller = defaultRpaControllers.get(store);
  if (!controller) {
    controller = new RpaController({ store, launcher });
    defaultRpaControllers.set(store, controller);
  }
  return controller;
}

/**
 * Handle a `/ui/api/*` request. Returns null for any other path so the caller
 * can fall through to the AdsPower API handler.
 */
export async function handleUiRequest(
  req: Request,
  launcher: Launcher,
  store: ProfileStore,
  remote?: RemoteCoordinator | null,
  options: UiRuntimeOptions = {},
): Promise<Response | null> {
  const { pathname } = new URL(req.url);
  if (!pathname.startsWith("/ui/api/")) return null;

  if (pathname === "/ui/api/scheduled-plans" || pathname.startsWith("/ui/api/scheduled-plans/")) {
    const scheduledPlans = options.scheduledPlans;
    if (!scheduledPlans) {
      return noStoreJson({
        ok: false,
        code: "SCHEDULED_PLAN_RUNTIME_UNAVAILABLE",
        error: "Scheduled plans are unavailable",
      }, 503);
    }
    if (options.agentNonce && !validAgentAuthorization(req.headers.get("authorization"), options.agentNonce)) {
      return noStoreJson({ ok: false, error: "Agent authorization failed" }, 401);
    }
    const origin = req.headers.get("origin");
    if (origin && origin !== new URL(req.url).origin) {
      return noStoreJson({ ok: false, error: "Cross-origin requests are forbidden" }, 403);
    }
    if (req.method !== "GET") {
      const rejected = rejectUntrustedJsonMutation(req);
      if (rejected) return rejected;
    }
    try {
      if (pathname === "/ui/api/scheduled-plans" && req.method === "GET") {
        return noStoreJson({ ok: true, plans: scheduledPlans.listPlans() });
      }
      if (pathname === "/ui/api/scheduled-plans" && req.method === "POST") {
        const plan = scheduledPlans.createPlan(await req.json());
        return noStoreJson({ ok: true, plan }, 201);
      }
      if (pathname === "/ui/api/scheduled-plans/runs" && req.method === "GET") {
        const limit = Number(new URL(req.url).searchParams.get("limit") ?? 50);
        return noStoreJson({ ok: true, runs: scheduledPlans.listRuns(undefined, Number.isFinite(limit) ? limit : 50) });
      }
      const planMatch = pathname.match(/^\/ui\/api\/scheduled-plans\/([^/]+)(?:\/(pause|resume|run-now|runs))?$/);
      if (planMatch) {
        const id = decodeURIComponent(planMatch[1]!);
        const action = planMatch[2];
        if (!action && req.method === "GET") {
          const plan = scheduledPlans.getPlan(id);
          if (!plan) {
            return noStoreJson({ ok: false, code: "SCHEDULED_PLAN_NOT_FOUND", error: "Scheduled plan not found" }, 404);
          }
          return noStoreJson({ ok: true, plan, runs: scheduledPlans.listRuns(id, 30) });
        }
        if (!action && req.method === "PUT") {
          const plan = scheduledPlans.updatePlan(id, await req.json());
          return noStoreJson({ ok: true, plan });
        }
        if (!action && req.method === "DELETE") {
          scheduledPlans.deletePlan(id);
          return noStoreJson({ ok: true, deleted: true });
        }
        if (action === "pause" && req.method === "POST") {
          return noStoreJson({ ok: true, plan: scheduledPlans.pausePlan(id) });
        }
        if (action === "resume" && req.method === "POST") {
          return noStoreJson({ ok: true, plan: scheduledPlans.resumePlan(id) });
        }
        if (action === "run-now" && req.method === "POST") {
          const run = await scheduledPlans.runPlanNow(id);
          return noStoreJson({ ok: true, run, plan: scheduledPlans.getPlan(id) });
        }
        if (action === "runs" && req.method === "GET") {
          const limit = Number(new URL(req.url).searchParams.get("limit") ?? 30);
          return noStoreJson({ ok: true, runs: scheduledPlans.listRuns(id, Number.isFinite(limit) ? limit : 30) });
        }
      }
      return noStoreJson({ ok: false, error: "Not found" }, 404);
    } catch (error) {
      if (error instanceof ScheduledPlanError) {
        return noStoreJson({ ok: false, code: error.code, error: error.message }, error.status);
      }
      return noStoreJson({ ok: false, error: msg(error) }, 400);
    }
  }

  if (pathname === "/ui/api/agent" || pathname.startsWith("/ui/api/agent/")) {
    const agent = options.agent;
    if (!agent) return noStoreJson({ ok: false, error: "The agent is unavailable" }, 503);
    // The desktop window holds the script capability; a source checkout has none and relies on loopback and same-origin.
    if (options.agentNonce && !validAgentAuthorization(req.headers.get("authorization"), options.agentNonce)) {
      return noStoreJson({ ok: false, error: "Agent authorization failed" }, 401);
    }
    const origin = req.headers.get("origin");
    if (origin && origin !== new URL(req.url).origin) return noStoreJson({ ok: false, error: "Cross-origin requests are forbidden" }, 403);
    if (req.method !== "GET") {
      const rejected = rejectUntrustedJsonMutation(req);
      if (rejected) return rejected;
    }
    try {
      if (pathname === "/ui/api/agent" && req.method === "GET") {
        return noStoreJson({ ok: true, settings: agent.settingsView(), conversations: agent.list() });
      }
      if (pathname === "/ui/api/agent/usage" && req.method === "GET") {
        const cloud = options.cloudBrowser ? options.cloudConnection?.client : undefined;
        if (!cloud) return noStoreJson({ ok: true, usage: null });
        try {
          return noStoreJson({ ok: true, usage: await cloud.aiUsage() });
        } catch (error) {
          // An older Cloud has no AI route yet.
          if (error instanceof CloudApiError && error.status === 404) return noStoreJson({ ok: true, usage: null });
          throw error;
        }
      }
      if (pathname === "/ui/api/agent/settings" && req.method === "POST") {
        return noStoreJson({ ok: true, settings: agent.saveSettings(await req.json()) });
      }
      if (pathname === "/ui/api/agent/persona" && req.method === "GET") {
        return noStoreJson({ ok: true, persona: agent.personaFiles() });
      }
      if (pathname === "/ui/api/agent/persona" && req.method === "POST") {
        return noStoreJson({ ok: true, persona: agent.savePersonaFiles(await req.json()) });
      }
      if (pathname === "/ui/api/agent/channels" || pathname.startsWith("/ui/api/agent/channels/")) {
        const channels = options.channels;
        if (!channels) return noStoreJson({ ok: false, error: "Messaging channels are unavailable" }, 503);
        if (pathname === "/ui/api/agent/channels" && req.method === "GET") {
          return noStoreJson({ ok: true, channels: channels.snapshot() });
        }
        if (pathname === "/ui/api/agent/channels/telegram" && req.method === "POST") {
          return noStoreJson({ ok: true, telegram: await channels.saveTelegramConfig(await req.json()) });
        }
        if (pathname === "/ui/api/agent/channels/telegram/pair" && req.method === "POST") {
          return noStoreJson({ ok: true, pairing: channels.createTelegramPairingCode(), telegram: channels.telegramView() });
        }
        if (pathname === "/ui/api/agent/channels/telegram/test" && req.method === "POST") {
          const body = (await req.json()) as { chatId?: string };
          await channels.testTelegramChat(String(body?.chatId ?? ""));
          return noStoreJson({ ok: true });
        }
        const chatMatch = pathname.match(/^\/ui\/api\/agent\/channels\/telegram\/chats\/([^/]+)$/);
        if (chatMatch && req.method === "DELETE") {
          return noStoreJson({ ok: true, telegram: channels.revokeTelegramChat(decodeURIComponent(chatMatch[1]!)) });
        }
        if (pathname === "/ui/api/agent/channels/feishu" && req.method === "POST") {
          return noStoreJson({ ok: true, feishu: await channels.saveFeishuConfig(await req.json()) });
        }
        if (pathname === "/ui/api/agent/channels/feishu/pair" && req.method === "POST") {
          return noStoreJson({ ok: true, pairing: channels.createFeishuPairingCode(), feishu: channels.feishuView() });
        }
        if (pathname === "/ui/api/agent/channels/feishu/test" && req.method === "POST") {
          const body = (await req.json()) as { chatId?: string };
          await channels.testFeishuChat(String(body?.chatId ?? ""));
          return noStoreJson({ ok: true });
        }
        const feishuChatMatch = pathname.match(/^\/ui\/api\/agent\/channels\/feishu\/chats\/([^/]+)$/);
        if (feishuChatMatch && req.method === "DELETE") {
          return noStoreJson({ ok: true, feishu: channels.revokeFeishuChat(decodeURIComponent(feishuChatMatch[1]!)) });
        }
        if (pathname === "/ui/api/agent/channels/wecom" && req.method === "POST") {
          return noStoreJson({ ok: true, wecom: await channels.saveWeComConfig(await req.json()) });
        }
        if (pathname === "/ui/api/agent/channels/wecom/pair" && req.method === "POST") {
          return noStoreJson({ ok: true, pairing: channels.createWeComPairingCode(), wecom: channels.wecomView() });
        }
        if (pathname === "/ui/api/agent/channels/wecom/test" && req.method === "POST") {
          const body = (await req.json()) as { chatId?: string };
          await channels.testWeComChat(String(body?.chatId ?? ""));
          return noStoreJson({ ok: true });
        }
        const wecomChatMatch = pathname.match(/^\/ui\/api\/agent\/channels\/wecom\/chats\/([^/]+)$/);
        if (wecomChatMatch && req.method === "DELETE") {
          return noStoreJson({ ok: true, wecom: channels.revokeWeComChat(decodeURIComponent(wecomChatMatch[1]!)) });
        }
        if (pathname === "/ui/api/agent/channels/dingtalk" && req.method === "POST") {
          return noStoreJson({ ok: true, dingtalk: await channels.saveDingTalkConfig(await req.json()) });
        }
        if (pathname === "/ui/api/agent/channels/dingtalk/pair" && req.method === "POST") {
          return noStoreJson({ ok: true, pairing: channels.createDingTalkPairingCode(), dingtalk: channels.dingtalkView() });
        }
        if (pathname === "/ui/api/agent/channels/dingtalk/test" && req.method === "POST") {
          const body = (await req.json()) as { chatId?: string };
          await channels.testDingTalkChat(String(body?.chatId ?? ""));
          return noStoreJson({ ok: true });
        }
        const dingtalkChatMatch = pathname.match(/^\/ui\/api\/agent\/channels\/dingtalk\/chats\/([^/]+)$/);
        if (dingtalkChatMatch && req.method === "DELETE") {
          return noStoreJson({ ok: true, dingtalk: channels.revokeDingTalkChat(decodeURIComponent(dingtalkChatMatch[1]!)) });
        }
        return noStoreJson({ ok: false, error: "Unknown channel operation" }, 404);
      }
      if (pathname === "/ui/api/agent/test-connection" && req.method === "POST") {
      const rejected = rejectUntrustedJsonMutation(req);
      if (rejected) return rejected;
      const body = (await req.json()) as { baseUrl?: string; model?: string; apiKey?: string };
      const rawUrl = String(body.baseUrl ?? "").trim().replace(/\/+$/, "");
      if (!rawUrl) return noStoreJson({ ok: false, error: "请先填写 Server URL" }, 400);
      let parsed: URL;
      try {
        parsed = new URL(rawUrl);
      } catch {
        return noStoreJson({ ok: false, error: "Server URL 格式无效" }, 400);
      }
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
        return noStoreJson({ ok: false, error: "仅支持 http:// 或 https:// 协议" }, 400);
      }
      const headers: Record<string, string> = { Accept: "application/json" };
      const apiKey = String(body.apiKey ?? "").trim() || (agent.settings().apiKey ?? "");
      if (apiKey) headers.Authorization = `Bearer ${apiKey}`;
      const t0 = Date.now();
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 8000);
      try {
        const stripped = rawUrl.replace(/\/chat\/completions$/i, "").replace(/\/models$/i, "");
        const hasPath = new URL(stripped).pathname.replace(/\/+$/, "").length > 0;
        const modelCandidates = rawUrl.endsWith("/models")
          ? [rawUrl]
          : hasPath
            ? [`${stripped}/models`]
            : [`${stripped}/v1/models`, `${stripped}/models`];
        let resp: Response | null = null;
        for (const candidate of modelCandidates) {
          resp = await fetch(candidate, { method: "GET", headers, signal: ctrl.signal });
          if (resp.ok || resp.status === 401 || resp.status === 403) break;
        }
        const latencyMs = Math.max(0, Date.now() - t0);
        if (resp && resp.ok) {
          let modelCount: number | undefined;
          try {
            const json = (await resp.json()) as { data?: unknown[] };
            if (Array.isArray(json?.data)) modelCount = json.data.length;
          } catch {}
          return noStoreJson({ ok: true, reachable: true, statusCode: resp.status, latencyMs, modelCount });
        }
        if (resp && (resp.status === 401 || resp.status === 403)) {
          return noStoreJson({ ok: false, reachable: true, statusCode: resp.status, latencyMs, error: `认证失败（HTTP ${resp.status}），请检查 API Key` }, 200);
        }
        const probeModel = String(body.model ?? "").trim() || agent.settings().model || "gpt-4o-mini";
        const chatUrl = /\/chat\/completions$/i.test(rawUrl)
          ? rawUrl
          : hasPath
            ? `${stripped}/chat/completions`
            : `${stripped}/v1/chat/completions`;
        const chatResp = await fetch(chatUrl, {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify({ model: probeModel, messages: [{ role: "user", content: "ping" }], max_tokens: 1, stream: false }),
          signal: ctrl.signal,
        });
        const chatLatencyMs = Math.max(0, Date.now() - t0);
        if (chatResp.ok) {
          return noStoreJson({ ok: true, reachable: true, statusCode: chatResp.status, latencyMs: chatLatencyMs });
        }
        if (chatResp.status === 401 || chatResp.status === 403) {
          return noStoreJson({ ok: false, reachable: true, statusCode: chatResp.status, latencyMs: chatLatencyMs, error: `认证失败（HTTP ${chatResp.status}），请检查 API Key` }, 200);
        }
        return noStoreJson({ ok: false, reachable: false, statusCode: chatResp.status, latencyMs: chatLatencyMs, error: `服务返回 HTTP ${chatResp.status}` }, 200);
      } catch (err) {
        const latencyMs = Math.max(0, Date.now() - t0);
        return noStoreJson({ ok: false, reachable: false, latencyMs, error: redactErrorMessage(err, "连接超时或无法访问该服务地址") }, 200);
      } finally {
        clearTimeout(timer);
      }
    }
    if (pathname === "/ui/api/agent/tool-respond" && req.method === "POST") {
        const body = (await req.json()) as {
          conversationId?: string;
          approvalId?: string;
          decision?: "allow_once" | "always_allow" | "deny";
        };
        const result = agent.respondToToolApproval(
          String(body?.conversationId ?? ""),
          String(body?.approvalId ?? ""),
          body?.decision as "allow_once" | "always_allow" | "deny",
        );
        return noStoreJson(result);
      }
      if (pathname === "/ui/api/agent/streams/attach" && req.method === "GET") {
        const params = new URL(req.url).searchParams;
        const convId = (params.get("conversationId") ?? "").trim();
        if (!convId) return noStoreJson({ ok: false, error: "conversationId is required" }, 400);
        const initial = agent.get(convId);
        const wantsSse = (req.headers.get("accept") ?? "").includes("text/event-stream") || params.get("format") === "sse";
        if (!wantsSse) {
          return noStoreJson({ ok: true, conversation: initial });
        }
        const encoder = new TextEncoder();
        let cleanup: (() => void) | null = null;
        let closed = false;
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            const doCleanup = () => {
              if (closed) return;
              closed = true;
              cleanup?.();
              cleanup = null;
            };
            const send = (eventName: string, payload: unknown) => {
              if (closed) return;
              try {
                controller.enqueue(encoder.encode(`event: ${eventName}\ndata: ${JSON.stringify(payload)}\n\n`));
              } catch {
                doCleanup();
              }
            };
            send("snapshot", { ok: true, conversation: initial });
            const unsub = agent.subscribeConversation(convId, (next) => {
              send("update", { ok: true, conversation: next });
            });
            const ping = setInterval(() => {
              if (closed) return;
              try {
                controller.enqueue(encoder.encode(": keepalive\n\n"));
              } catch {
                doCleanup();
              }
            }, 15_000);
            ping.unref?.();
            cleanup = () => {
              clearInterval(ping);
              unsub();
            };
            req.signal.addEventListener("abort", () => {
              doCleanup();
              try { controller.close(); } catch {}
            }, { once: true });
          },
          cancel() {
            if (!closed) {
              closed = true;
              cleanup?.();
              cleanup = null;
            }
          },
        });
        return new Response(stream, {
          status: 200,
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-store, no-cache",
            "Connection": "keep-alive",
          },
        });
      }
      if (pathname === "/ui/api/agent/conversations" && req.method === "POST") {
        const body = await req.json(); return noStoreJson({ ok: true, conversation: agent.start(body?.prompt, body?.images) });
      }
      const batchMatch = pathname.match(/^\/ui\/api\/agent\/batches\/([^/]+)\/(pause|resume|cancel|retry-failed)$/);
      if (batchMatch && req.method === "POST") {
        const batchId = decodeURIComponent(batchMatch[1]!);
        const batchAction = batchMatch[2]!;
        const body = (await req.json().catch(() => ({}))) as { conversationId?: string };
        const conversationId = String(body?.conversationId ?? "").trim();
        if (!conversationId) return noStoreJson({ ok: false, error: "conversationId is required" }, 400);
        const conversation = batchAction === "pause"
          ? agent.pauseBatch(conversationId, batchId)
          : batchAction === "resume"
            ? agent.resumeBatch(conversationId, batchId)
            : batchAction === "cancel"
              ? agent.cancelBatch(conversationId, batchId)
              : agent.retryFailedBatch(conversationId, batchId);
        return noStoreJson({ ok: true, conversation });
      }
      const match = pathname.match(/^\/ui\/api\/agent\/conversations\/([^/]+)(?:\/(messages|resume|stop))?$/);
      if (match) {
        const id = decodeURIComponent(match[1]!);
        const action = match[2];
        if (!action && req.method === "GET") return noStoreJson({ ok: true, conversation: agent.get(id) });
        if (!action && req.method === "PATCH") {
          const body = await req.json();
          return noStoreJson({ ok: true, conversation: agent.rename(id, body?.title) });
        }
        if (!action && req.method === "DELETE") {
          await agent.remove(id);
          return noStoreJson({ ok: true });
        }
        if (action === "messages" && req.method === "POST") {
          const body = await req.json(); return noStoreJson({ ok: true, conversation: agent.send(id, body?.prompt, body?.images) });
        }
        if (action === "resume" && req.method === "POST") return noStoreJson({ ok: true, conversation: agent.resume(id) });
        if (action === "stop" && req.method === "POST") return noStoreJson({ ok: true, conversation: await agent.stop(id) });
      }
      return noStoreJson({ ok: false, error: "Unknown agent operation" }, 404);
    } catch (error) {
      const status = error instanceof AgentError || error instanceof CloudApiError ? error.status
        : error instanceof CloudRequestError ? 502 : error instanceof SyntaxError || error instanceof URIError ? 400 : 500;
      return noStoreJson({ ok: false, error: error instanceof SyntaxError ? "Invalid JSON request" : msg(error) }, status);
    }
  }

  const reconcileSync = async (): Promise<void> => {
    const activeSync = options.sync ?? defaultSyncControllers.get(store);
    if (activeSync) {
      await activeSync.reconcile().catch(() => {});
    }
  };

  if (pathname === "/ui/api/sync" || pathname.startsWith("/ui/api/sync/")) {
    const origin = req.headers.get("origin");
    if (origin && origin !== new URL(req.url).origin) {
      return noStoreJson({ ok: false, error: "cross-origin requests are forbidden" }, 403);
    }
    const sync = getOrCreateSyncController(store, options.sync);
    if (pathname === "/ui/api/sync/status") {
      if (req.method !== "GET") {
        return noStoreJson({ ok: false, error: "GET is required" }, 405);
      }
      try {
        return noStoreJson({ ok: true, sync: await sync.getStatus() });
      } catch (error) {
        const status = error instanceof WindowSyncError ? error.status : 500;
        return noStoreJson({ ok: false, error: msg(error) }, status);
      }
    }

    if (pathname === "/ui/api/sync/events") {
      if (req.method !== "GET") {
        return noStoreJson({ ok: false, error: "GET is required" }, 405);
      }
      const reqUrl = new URL(req.url);
      const afterParam = Number(reqUrl.searchParams.get("after") ?? req.headers.get("last-event-id") ?? "0");
      const afterSeq = Number.isFinite(afterParam) && afterParam > 0 ? Math.trunc(afterParam) : 0;
      const wantsStream =
        reqUrl.searchParams.get("stream") === "1" ||
        (req.headers.get("accept") ?? "").toLowerCase().includes("text/event-stream");

      if (!wantsStream) {
        return noStoreJson({ ok: true, ...sync.getEvents(afterSeq) });
      }

      const encoder = new TextEncoder();
      let unsubscribe: (() => void) | null = null;
      let keepalive: ReturnType<typeof setInterval> | null = null;
      const cleanup = () => {
        if (keepalive) { clearInterval(keepalive); keepalive = null; }
        if (unsubscribe) { unsubscribe(); unsubscribe = null; }
      };

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          const sendEvent = (ev: { seq: number }) => {
            try {
              controller.enqueue(encoder.encode(`id: ${ev.seq}\nevent: syncEvent\ndata: ${JSON.stringify(ev)}\n\n`));
            } catch {
              cleanup();
            }
          };

          try {
            unsubscribe = sync.subscribeEvents(sendEvent);
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            controller.enqueue(encoder.encode(`event: error\ndata: ${JSON.stringify({ error: message })}\n\n`));
            controller.close();
            return;
          }

          const replay = sync.getEvents(afterSeq);
          for (const ev of replay.events) {
            sendEvent(ev);
          }

          keepalive = setInterval(() => {
            try {
              controller.enqueue(encoder.encode(": keepalive\n\n"));
            } catch {
              cleanup();
            }
          }, 15_000);

          req.signal.addEventListener("abort", () => {
            cleanup();
            try { controller.close(); } catch {}
          }, { once: true });
        },
        cancel() {
          cleanup();
        },
      });

      return new Response(stream, {
        status: 200,
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-cache, no-store, must-revalidate",
          "Connection": "keep-alive",
        },
      });
    }

    if (req.method !== "POST") {
      return noStoreJson({ ok: false, error: "POST is required" }, 405);
    }
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) {
      rejected.headers.set("Cache-Control", "no-store");
      return rejected;
    }

    let body: Record<string, unknown>;
    try {
      const raw = await req.text();
      const parsed = raw.trim() ? JSON.parse(raw) : {};
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return noStoreJson({ ok: false, error: "JSON object body is required" }, 400);
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return noStoreJson({ ok: false, error: "Invalid JSON request" }, 400);
    }

    try {
      if (pathname === "/ui/api/sync/start") {
        return noStoreJson({ ok: true, sync: await sync.start(body as unknown as SyncStartInput) });
      }
      if (pathname === "/ui/api/sync/pause") {
        return noStoreJson({ ok: true, sync: await sync.pause() });
      }
      if (pathname === "/ui/api/sync/resume") {
        return noStoreJson({ ok: true, sync: await sync.resume() });
      }
      if (pathname === "/ui/api/sync/stop") {
        return noStoreJson({ ok: true, sync: await sync.stop() });
      }
      if (pathname === "/ui/api/sync/config") {
        return noStoreJson({ ok: true, sync: await sync.updateConfig(body.config) });
      }
      if (pathname === "/ui/api/sync/layout") {
        return noStoreJson({ ok: true, sync: await sync.layout(body as unknown as SyncLayoutInput) });
      }
      if (pathname === "/ui/api/sync/batch-input") {
        return noStoreJson({ ok: true, sync: await sync.batchInput(body as unknown as SyncBatchInputRequest) });
      }
      if (pathname === "/ui/api/sync/tabs") {
        return noStoreJson({ ok: true, sync: await sync.tabs(body as unknown as SyncTabsInput) });
      }
      if (pathname === "/ui/api/sync/floating-bar") {
        return noStoreJson({ ok: true, sync: await sync.floatingBar(body.visible) });
      }
      if (pathname === "/ui/api/sync/open-window") {
        const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string") : [];
        await sync.openStandaloneWindow(ids);
        return noStoreJson({ ok: true });
      }
      if (pathname === "/ui/api/sync/window-fit") {
        launcher.setWindowFitPaused?.(Boolean(body.paused));
        return noStoreJson({ ok: true, paused: Boolean(body.paused) });
      }
      return noStoreJson({ ok: false, error: `unknown sync route: ${pathname}` }, 404);
    } catch (error) {
      const status = error instanceof WindowSyncError ? error.status : 500;
      return noStoreJson({ ok: false, error: msg(error) }, status);
    }
  }


  if (pathname === "/ui/api/live-view" || pathname.startsWith("/ui/api/live-view/")) {
    if (pathname === "/ui/api/live-view/profiles" && req.method === "GET") {
      const candidates = store.listProfiles().flatMap((prof) => {
        const launch = store.getLaunch(prof.id);
        if (!launch || !launch.ws || launch.ws.startsWith("firefox://")) return [];
        return [{ prof, launch }];
      });
      const checked = await Promise.all(
        candidates.map(async ({ prof, launch }) => {
          const active = await launcher.certifiedActive(prof.id).catch(() => false);
          if (!active) return null;
          return {
            id: prof.id,
            name: prof.name || prof.id,
            serial: store.getSerial(prof.id) ?? 0,
            background: Boolean(launch.background),
            headless: Boolean(launch.headless),
            aiManaged: Boolean(launch.aiManaged),
          };
        }),
      );
      const running = checked.filter((item): item is NonNullable<typeof item> => item !== null);
      return noStoreJson({ ok: true, profiles: running });
    }

    if (pathname === "/ui/api/live-view/snapshot" && req.method === "GET") {
      const params = new URL(req.url).searchParams;
      const profileId = (params.get("profileId") ?? "").trim();
      if (!profileId) return noStoreJson({ ok: false, error: "profileId is required" }, 400);
      const launch = store.getLaunch(profileId);
      if (!launch || !launch.ws || launch.ws.startsWith("firefox://")) {
        return noStoreJson({ ok: false, error: "Chromium profile is not running" }, 404);
      }
      const quality = Number(params.get("quality") ?? 44);
      try {
        const snap = await captureLiveViewSnapshot(launch.ws, {
          quality: Number.isFinite(quality) ? quality : 44,
          signal: req.signal,
        });
        return noStoreJson({ ok: true, ...snap });
      } catch (e) {
        return noStoreJson({ ok: false, error: msg(e) }, 500);
      }
    }

    if (pathname === "/ui/api/live-view/stream" && req.method === "GET") {
      const params = new URL(req.url).searchParams;
      const profileId = (params.get("profileId") ?? "").trim();
      if (!profileId) return noStoreJson({ ok: false, error: "profileId is required" }, 400);
      const launch = store.getLaunch(profileId);
      if (!launch || !launch.ws || launch.ws.startsWith("firefox://")) {
        return noStoreJson({ ok: false, error: "Chromium profile is not running" }, 404);
      }
      const quality = Number(params.get("quality") ?? 75);
      const maxWidth = Number(params.get("maxWidth") ?? 1280);
      const maxHeight = Number(params.get("maxHeight") ?? 800);
      const encoder = new TextEncoder();
      const ac = new AbortController();
      req.signal.addEventListener("abort", () => ac.abort(), { once: true });

      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          let closed = false;
          const emit = (event: string, data: unknown) => {
            if (closed) return;
            try {
              controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
            } catch {
              closed = true;
              ac.abort();
            }
          };
          const keepAlive = setInterval(() => {
            if (closed) return;
            try { controller.enqueue(encoder.encode(": ping\n\n")); } catch { closed = true; ac.abort(); }
          }, 15_000);

          void runLiveViewSession(launch.ws, {
            quality: Number.isFinite(quality) ? quality : 75,
            maxWidth: Number.isFinite(maxWidth) ? maxWidth : 1280,
            maxHeight: Number.isFinite(maxHeight) ? maxHeight : 800,
            signal: ac.signal,
            onFrame: (frame) => emit("frame", frame),
            onMeta: (meta) => emit("meta", meta),
            onStatus: (status) => emit("status", status),
          }).finally(() => {
            clearInterval(keepAlive);
            if (!closed) {
              closed = true;
              try { controller.close(); } catch {}
            }
          });
        },
        cancel() {
          ac.abort();
        },
      });

      return new Response(stream, {
        headers: {
          "Content-Type": "text/event-stream; charset=utf-8",
          "Cache-Control": "no-store, no-cache",
          Connection: "keep-alive",
        },
      });
    }

    if (pathname === "/ui/api/live-view/action" && req.method === "POST") {
      const origin = req.headers.get("origin");
      if (origin && origin !== new URL(req.url).origin) {
        return noStoreJson({ ok: false, error: "cross-origin requests are forbidden" }, 403);
      }
      let body: Record<string, unknown>;
      try { body = (await req.json()) as Record<string, unknown>; } catch (e) { return noStoreJson({ ok: false, error: msg(e) }, 400); }
      const profileId = typeof body.profileId === "string" ? body.profileId.trim() : "";
      const action = typeof body.action === "string" ? body.action.trim() : "";
      if (!profileId || !action) return noStoreJson({ ok: false, error: "profileId and action are required" }, 400);
      const launch = store.getLaunch(profileId);
      if (!launch || !launch.ws || launch.ws.startsWith("firefox://")) {
        return noStoreJson({ ok: false, error: "Chromium profile is not running" }, 404);
      }
      try {
        if (action === "bringToFront") {
          await launcher.bringToFront(profileId);
          return noStoreJson({ ok: true });
        }
        if (action === "minimize") {
          await launcher.minimizeToBackground(profileId);
          return noStoreJson({ ok: true });
        }
        await performLiveViewAction(launch.ws, {
          action: action as LiveViewActionInput["action"],
          x: typeof body.x === "number" ? body.x : undefined,
          y: typeof body.y === "number" ? body.y : undefined,
          deltaY: typeof body.deltaY === "number" ? body.deltaY : undefined,
          url: typeof body.url === "string" ? body.url : undefined,
        });
        return noStoreJson({ ok: true });
      } catch (e) {
        return noStoreJson({ ok: false, error: msg(e) }, 500);
      }
    }

    return noStoreJson({ ok: false, error: `unknown live-view route: ${pathname}` }, 404);
  }

  if (pathname === "/ui/api/cookie-bot" || pathname.startsWith("/ui/api/cookie-bot/")) {
    const origin = req.headers.get("origin");
    if (origin && origin !== new URL(req.url).origin) {
      return noStoreJson({ ok: false, error: "cross-origin requests are forbidden" }, 403);
    }
    const cookieBot = getOrCreateCookieBotController(store, launcher, options.cookieBot);
    if (pathname === "/ui/api/cookie-bot/state") {
      if (req.method !== "GET") {
        return noStoreJson({ ok: false, error: "GET is required" }, 405);
      }
      return noStoreJson({ ok: true, ...cookieBot.getSnapshot() });
    }

    if (req.method !== "POST") {
      return noStoreJson({ ok: false, error: "POST is required" }, 405);
    }
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) {
      rejected.headers.set("Cache-Control", "no-store");
      return rejected;
    }

    let body: Record<string, unknown>;
    try {
      const raw = await req.text();
      const parsed = raw.trim() ? JSON.parse(raw) : {};
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return noStoreJson({ ok: false, error: "JSON object body is required" }, 400);
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return noStoreJson({ ok: false, error: "Invalid JSON request" }, 400);
    }

    try {
      if (pathname === "/ui/api/cookie-bot/start") {
        const run = cookieBot.start(body as unknown as CookieBotStartInput);
        return noStoreJson({ ok: true, run, ...cookieBot.getSnapshot() });
      }
      if (pathname === "/ui/api/cookie-bot/stop") {
        const run = cookieBot.stop();
        return noStoreJson({ ok: true, run, ...cookieBot.getSnapshot() });
      }
      if (pathname === "/ui/api/cookie-bot/templates") {
        const template = cookieBot.createTemplate({
          name: String(body.name ?? ""),
          config: (body.config ?? {}) as CookieBotConfigInput,
        });
        return noStoreJson({ ok: true, template, ...cookieBot.getSnapshot() });
      }
      if (pathname === "/ui/api/cookie-bot/templates/update") {
        const template = cookieBot.updateTemplate({
          id: String(body.id ?? ""),
          ...(typeof body.name === "string" ? { name: body.name } : {}),
          config: (body.config ?? {}) as CookieBotConfigInput,
        });
        return noStoreJson({ ok: true, template, ...cookieBot.getSnapshot() });
      }
      if (pathname === "/ui/api/cookie-bot/templates/rename") {
        const template = cookieBot.renameTemplate(String(body.id ?? ""), String(body.name ?? ""));
        return noStoreJson({ ok: true, template, ...cookieBot.getSnapshot() });
      }
      if (pathname === "/ui/api/cookie-bot/templates/delete") {
        cookieBot.deleteTemplate(String(body.id ?? ""));
        return noStoreJson({ ok: true, ...cookieBot.getSnapshot() });
      }
      if (pathname === "/ui/api/cookie-bot/history/clear") {
        cookieBot.clearHistory();
        return noStoreJson({ ok: true, ...cookieBot.getSnapshot() });
      }
      return noStoreJson({ ok: false, error: `unknown cookie-bot route: ${pathname}` }, 404);
    } catch (error) {
      if (error instanceof CookieBotError) {
        return noStoreJson(
          { ok: false, code: error.code, error: error.message, ...(error.details ?? {}) },
          error.status,
        );
      }
      return noStoreJson({ ok: false, error: msg(error) }, 500);
    }
  }

  if (pathname === "/ui/api/rpa" || pathname.startsWith("/ui/api/rpa/")) {
    const origin = req.headers.get("origin");
    if (origin && origin !== new URL(req.url).origin) {
      return noStoreJson({ ok: false, error: "cross-origin requests are forbidden" }, 403);
    }
    const rpa = getOrCreateRpaController(store, launcher, options.rpa);

    if (pathname === "/ui/api/rpa/state") {
      if (req.method !== "GET") return noStoreJson({ ok: false, error: "GET is required" }, 405);
      return noStoreJson({ ok: true, ...rpa.getSnapshot() });
    }

    if (pathname.startsWith("/ui/api/rpa/artifacts/")) {
      if (req.method !== "GET") return noStoreJson({ ok: false, error: "GET is required" }, 405);
      const rest = pathname.slice("/ui/api/rpa/artifacts/".length).split("/");
      if (rest.length !== 2) return noStoreJson({ ok: false, error: "Invalid artifact URL" }, 400);
      try {
        const bytes = rpa.readArtifact(rest[0]!, rest[1]!);
        return new Response(Buffer.from(bytes), {
          status: 200,
          headers: { "Content-Type": "image/png", "Cache-Control": "no-store" },
        });
      } catch (error) {
        if (error instanceof RpaError) {
          return noStoreJson({ ok: false, code: error.code, error: error.message }, error.status);
        }
        return noStoreJson({ ok: false, error: msg(error) }, 500);
      }
    }

    if (req.method !== "POST") return noStoreJson({ ok: false, error: "POST is required" }, 405);
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) {
      rejected.headers.set("Cache-Control", "no-store");
      return rejected;
    }

    let body: Record<string, unknown>;
    try {
      const raw = await req.text();
      const parsed = raw.trim() ? JSON.parse(raw) : {};
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
        return noStoreJson({ ok: false, error: "JSON object body is required" }, 400);
      }
      body = parsed as Record<string, unknown>;
    } catch {
      return noStoreJson({ ok: false, error: "Invalid JSON request" }, 400);
    }

    try {
      if (pathname === "/ui/api/rpa/workflows") {
        const workflow = rpa.createWorkflow(body);
        return noStoreJson({ ok: true, workflow, ...rpa.getSnapshot() });
      }
      if (pathname === "/ui/api/rpa/workflows/update") {
        const workflow = rpa.updateWorkflow(String(body.id ?? ""), body);
        return noStoreJson({ ok: true, workflow, ...rpa.getSnapshot() });
      }
      if (pathname === "/ui/api/rpa/workflows/publish") {
        const workflow = rpa.publishWorkflow(String(body.id ?? ""), typeof body.note === "string" ? body.note : undefined);
        return noStoreJson({ ok: true, workflow, ...rpa.getSnapshot() });
      }
      if (pathname === "/ui/api/rpa/workflows/rollback") {
        const workflow = rpa.rollbackWorkflow(String(body.id ?? ""), Number(body.version));
        return noStoreJson({ ok: true, workflow, ...rpa.getSnapshot() });
      }
      if (pathname === "/ui/api/rpa/workflows/duplicate") {
        const workflow = rpa.duplicateWorkflow(String(body.id ?? ""));
        return noStoreJson({ ok: true, workflow, ...rpa.getSnapshot() });
      }
      if (pathname === "/ui/api/rpa/workflows/delete") {
        rpa.deleteWorkflow(String(body.id ?? ""));
        return noStoreJson({ ok: true, ...rpa.getSnapshot() });
      }
      if (pathname === "/ui/api/rpa/workflows/from-template") {
        const workflow = rpa.createFromTemplate(String(body.templateId ?? ""));
        return noStoreJson({ ok: true, workflow, ...rpa.getSnapshot() });
      }
      if (pathname === "/ui/api/rpa/workflows/import") {
        const workflow = rpa.importWorkflow(body.workflow ?? body);
        return noStoreJson({ ok: true, workflow, ...rpa.getSnapshot() });
      }
      if (pathname === "/ui/api/rpa/runs/start") {
        const run = rpa.startRun(body as unknown as RpaStartRunInput);
        return noStoreJson({ ok: true, run, ...rpa.getSnapshot() });
      }
      if (pathname === "/ui/api/rpa/runs/stop") {
        const run = rpa.stopRun();
        return noStoreJson({ ok: true, run, ...rpa.getSnapshot() });
      }
      if (pathname === "/ui/api/rpa/runs/rerun-failed") {
        const run = rpa.rerunFailed(String(body.runId ?? ""), body.allowNoProxy !== false);
        return noStoreJson({ ok: true, run, ...rpa.getSnapshot() });
      }
      if (pathname === "/ui/api/rpa/history/clear") {
        rpa.clearHistory();
        return noStoreJson({ ok: true, ...rpa.getSnapshot() });
      }
      return noStoreJson({ ok: false, error: `unknown rpa route: ${pathname}` }, 404);
    } catch (error) {
      if (error instanceof RpaError) {
        return noStoreJson(
          { ok: false, code: error.code, error: error.message, ...(error.details ?? {}) },
          error.status,
        );
      }
      return noStoreJson({ ok: false, error: msg(error) }, 500);
    }
  }

  // Dependency-free readiness probe for the Windows updater. Unlike the
  // profile roster it does not touch CDP, the process scanner, SQLite rows, or
  // the remote hub, so an upstream outage cannot masquerade as a failed update.
  if (pathname === "/ui/api/health" && req.method === "GET") {
    const logDir = options.paths ? join(options.paths.root, "logs") : undefined;
    return Response.json(options.health
      ? { ok: true, ...options.health, ...(logDir ? { logDir } : {}) }
      : { ok: true, version: await appVersion(), root: APPLICATION_ROOT, ...(logDir ? { logDir } : {}) });
  }

  // Warning only: under storage pressure both engines evict saved site data.
  if (pathname === "/ui/api/disk-space" && req.method === "GET") {
    const freeBytes = launcher.dataDriveFreeBytes();
    return noStoreJson({ ok: true, freeBytes, low: freeBytes !== null && freeBytes < LOW_DISK_SPACE_BYTES });
  }

  if (pathname === "/ui/api/logs" && req.method === "GET") {
    if (!options.paths) return Response.json({ ok: false, error: "logs are unavailable" }, { status: 503 });
    try {
      const dir = join(options.paths.root, "logs");
      const name = readdirSync(dir).filter((f) => /^(?:mlionix|mlionix)-\d{4}-\d{2}-\d{2}\.log$/.test(f)).sort().pop();
      if (!name) return Response.json({ ok: false, error: "no log file yet" });
      const content = readFileSync(join(dir, name), "utf8");
      return Response.json({ ok: true, file: name, content: content.slice(-64 * 1024) });
    } catch {
      return Response.json({ ok: false, error: "log file could not be read" });
    }
  }

  if (pathname === "/ui/api/error-logs" && req.method === "GET") {
    try {
      const snapshot = getSystemErrorLogsSnapshot();
      return noStoreJson({ ok: true, ...snapshot });
    } catch (error) {
      return noStoreJson({ ok: false, error: msg(error) }, 500);
    }
  }

  if (pathname === "/ui/api/error-logs/report" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = (await req.json().catch(() => ({}))) as {
        source?: unknown;
        message?: unknown;
        stack?: unknown;
      };
      const source = typeof body.source === "string" && body.source.trim() ? body.source.trim().slice(0, 64) : "web.ui";
      const message = typeof body.message === "string" ? body.message.trim().slice(0, 2000) : "";
      const stack = typeof body.stack === "string" ? body.stack.trim().slice(0, 4000) : "";
      if (message) {
        recordSystemError(source, stack ? `${message}\n${stack}` : message);
      }
      return noStoreJson({ ok: true });
    } catch (error) {
      return noStoreJson({ ok: false, error: msg(error) }, 400);
    }
  }

  if (pathname === "/ui/api/error-logs/open-folder" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const dir = resolveErrorLogDir();
      mkdirSync(dir, { recursive: true });
      const opener = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
      const child = spawnChild(opener, [dir], { detached: true, stdio: "ignore", windowsHide: false });
      child.unref();
      return noStoreJson({ ok: true, dir });
    } catch (error) {
      recordSystemError("ui.openErrorLogFolder", error);
      return noStoreJson({ ok: false, error: msg(error) }, 500);
    }
  }

  if (pathname === "/ui/api/diagnostics/lifecycle-timing" && req.method === "GET") {
    return noStoreJson({
      ok: true,
      start: launcher.getLifecycleTimingSummary("start"),
      stop: launcher.getLifecycleTimingSummary("stop"),
      recent: launcher.getRecentLifecycleTimings(undefined, 40),
    });
  }

  if (pathname === "/ui/api/app-mode" && req.method === "GET") {
    const config = options.appConfig?.read() ?? { version: 1 as const, mode: "local" as const, localAnalytics: false };
    return Response.json({
      ...config,
      ...(remote ? { legacyRemote: true } : {}),
      ...(options.runtimeMode ? { restartRequired: config.mode !== options.runtimeMode } : {}),
      ...(hostChromiumRuntime() ? { chromiumRuntime: hostChromiumRuntime() } : {}),
      ...(!remote && supportsChromium155Host(process.platform, process.arch) ? { defaultChromiumRuntime: "mlionix" } : {}),
      ...(!remote ? { defaultEngine: defaultProfileEngine() } : {}),
    });
  }

  if (pathname === "/ui/api/shell-language" && req.method === "GET") {
    return noStoreJson({ language: readShellLanguage(options.paths) });
  }

  if (pathname === "/ui/api/shell-language" && req.method === "POST") {
    const body = (await req.json().catch(() => ({}))) as { language?: unknown };
    const language = typeof body.language === "string" && SHELL_LANGUAGE_PATTERN.test(body.language)
      ? body.language
      : "en-US";
    try {
      writeShellLanguage(options.paths, language);
    } catch {
      return noStoreJson({ ok: false, error: "Could not save language preference" }, 500);
    }
    return noStoreJson({ ok: true, language });
  }

  if (pathname === "/ui/api/cloud-events" && req.method === "GET") {
    return Response.json(
      { events: normalizeCloudDiagnostics(options.cloudBrowser?.diagnostics?.() ?? []) },
      { headers: { "Cache-Control": "no-store" } },
    );
  }

  // Browser runtimes downloading now, so the dashboard can show their progress.
  if (pathname === "/ui/api/runtime-downloads" && req.method === "GET") {
    return noStoreJson({ downloads: runtimeDownloads() });
  }

  // Multi-version Chromium kernel registry (newest-first, MoreLogin-style selector & manifest manager).
  if (pathname === "/ui/api/chromium-kernels" && req.method === "GET") {
    return noStoreJson({ ok: true, ...listChromiumKernels(store, launcher.getChromiumRuntimeRoot()) });
  }

  // Host-servable Chromium 155/159 GPU capability cluster (cached per binary; never triggers downloads).
  if (pathname === "/ui/api/hardware/gpus" && req.method === "GET") {
    const gpus = typeof launcher.getServableGpus === "function"
      ? await launcher.getServableGpus().catch(() => [])
      : [];
    return noStoreJson({ ok: true, gpus });
  }

  if (pathname === "/ui/api/chromium-kernels/refresh" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = await req.json().catch(() => ({})) as { manifestUrl?: string };
      if (typeof body.manifestUrl === "string") {
        setKernelManifestUrl(store, body.manifestUrl);
      }
      const snapshot = await refreshKernelManifest(store, launcher.getChromiumRuntimeRoot());
      return noStoreJson({ ok: true, ...snapshot });
    } catch (error) {
      return noStoreJson({ ok: false, error: msg(error), ...listChromiumKernels(store, launcher.getChromiumRuntimeRoot()) }, 400);
    }
  }

  if (pathname === "/ui/api/chromium-kernels/install" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = await req.json().catch(() => ({})) as { id?: string };
      const id = typeof body.id === "string" ? body.id.trim() : "";
      if (!id) return noStoreJson({ ok: false, error: "缺少内核版本 ID" }, 400);
      const entry = resolveChromiumKernel(store, launcher.getChromiumRuntimeRoot(), id);
      await installChromiumKernel(launcher.getChromiumRuntimeRoot(), entry);
      return noStoreJson({ ok: true, ...listChromiumKernels(store, launcher.getChromiumRuntimeRoot()) });
    } catch (error) {
      return noStoreJson({ ok: false, error: msg(error) }, 500);
    }
  }

  if (pathname === "/ui/api/chromium-kernels/delete" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = await req.json().catch(() => ({})) as { id?: string };
      const id = typeof body.id === "string" ? body.id.trim() : "";
      if (!id) return noStoreJson({ ok: false, error: "缺少内核版本 ID" }, 400);
      const inUse = store.listLaunches().flatMap((launch) => launch.binaryPath ? [launch.binaryPath] : []);
      deleteInstalledChromiumKernel(store, launcher.getChromiumRuntimeRoot(), id, inUse);
      return noStoreJson({ ok: true, ...listChromiumKernels(store, launcher.getChromiumRuntimeRoot()) });
    } catch (error) {
      return noStoreJson({ ok: false, error: msg(error) }, 400);
    }
  }

  if (pathname === "/ui/api/cache/size" && req.method === "GET") {
    try {
      const stats = await launcher.getCacheTotalBytes();
      return noStoreJson({ ok: true, ...stats });
    } catch (error) {
      recordSystemError("ui.cacheSize", error);
      return noStoreJson({ ok: false, error: msg(error) }, 500);
    }
  }

  if (pathname === "/ui/api/cache/change-dir" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = (await req.json().catch(() => ({}))) as { cacheDir?: unknown; skipRebuildableCaches?: unknown };
      const requestedDir = typeof body.cacheDir === "string" ? body.cacheDir : "";
      const currentPrefs = parseCacheManagementSettings(store.getUiPreference("cacheSettings"), launcher.getDataRoot());
      const result = await launcher.changeDataRootWithBackup(requestedDir, {
        skipRebuildableCaches: body.skipRebuildableCaches === true,
      });
      const persistedCache = { ...currentPrefs, cacheDir: result.currentDir };
      if (result.changed) {
        store.setUiPreference("cacheSettings", JSON.stringify(persistedCache));
      }
      return noStoreJson({ ok: true, ...result, cacheSettings: persistedCache });
    } catch (error) {
      if (error instanceof CacheOperationError || error instanceof CacheMigrationError) {
        return noStoreJson({ ok: false, error: error.message, ...(error.runningCount !== undefined ? { runningCount: error.runningCount } : {}) }, error.status);
      }
      recordSystemError("ui.cacheChangeDir", error);
      return noStoreJson({ ok: false, error: msg(error) }, 500);
    }
  }

  if (pathname === "/ui/api/cache/inspect-dir" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = (await req.json().catch(() => ({}))) as { targetDir?: unknown };
      const targetDir = typeof body.targetDir === "string" ? body.targetDir : "";
      const knownProfileIds = new Set(store.listProfiles().map((p) => p.id));
      const runningTempEnvCount = store
        .listTempEnvSessions(200)
        .filter((s) => s.status === "RUNNING" || s.status === "LAUNCHING").length;
      const inspection = await inspectTargetDir({
        targetDir,
        currentDataRoot: launcher.getDataRoot(),
        knownProfileIds,
        runningProfileCount: launcher.listRunningProfileIds().length,
        runningTempEnvCount,
      });
      return noStoreJson({ ok: true, inspection });
    } catch (error) {
      recordSystemError("ui.cacheInspectDir", error);
      return noStoreJson({ ok: false, error: msg(error) }, 500);
    }
  }

  if (pathname === "/ui/api/cache/migrate/start" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = (await req.json().catch(() => ({}))) as {
        mode?: unknown;
        targetDir?: unknown;
        backupPath?: unknown;
        skipRebuildableCaches?: unknown;
        closeRunning?: unknown;
      };
      const mode: CacheMigrationMode =
        body.mode === "switch_only" || body.mode === "restore_backup" ? body.mode : "migrate";
      const knownProfileIds = new Set(store.listProfiles().map((p) => p.id));
      const tempBroker = getOrCreateTempSecretBroker(store);
      const tempEnv = getOrCreateTempEnvManager(store, launcher, tempBroker);
      const job = launcher.cacheMigration.startJob({
        mode,
        targetDir: typeof body.targetDir === "string" ? body.targetDir : undefined,
        backupPath: typeof body.backupPath === "string" ? body.backupPath : undefined,
        skipRebuildableCaches: body.skipRebuildableCaches === true,
        closeRunning: body.closeRunning === true,
        currentDataRoot: launcher.getDataRoot(),
        defaultDataRoot: launcher.getDefaultDataRoot(),
        knownProfileIds,
        getRunningCounts: () => ({
          main: launcher.listRunningProfileIds().length,
          temp: store
            .listTempEnvSessions(200)
            .filter((s) => s.status === "RUNNING" || s.status === "LAUNCHING").length,
        }),
        closeAllBrowsersFn: async () => {
          await launcher.stopAllRunningBrowsers();
          const activeTemps = store
            .listTempEnvSessions(200)
            .filter((s) => s.status === "RUNNING" || s.status === "LAUNCHING");
          await Promise.allSettled(
            activeTemps.map((t) => tempEnv.closeSession(t.sessionId, "cache_migration_close_all")),
          );
        },
        onCommit: (newRoot) => {
          launcher.setDataRoot(newRoot);
          const curPrefs = parseCacheManagementSettings(store.getUiPreference("cacheSettings"), newRoot);
          store.setUiPreference("cacheSettings", JSON.stringify({ ...curPrefs, cacheDir: newRoot }));
        },
      });
      return noStoreJson({ ok: true, job });
    } catch (error) {
      if (error instanceof CacheMigrationError || error instanceof CacheOperationError) {
        return noStoreJson({ ok: false, error: error.message, ...(error.runningCount !== undefined ? { runningCount: error.runningCount } : {}) }, error.status);
      }
      recordSystemError("ui.cacheMigrateStart", error);
      return noStoreJson({ ok: false, error: msg(error) }, 500);
    }
  }

  if (pathname === "/ui/api/cache/migrate/status" && req.method === "GET") {
    return noStoreJson({ ok: true, job: launcher.cacheMigration.getJobState() });
  }

  if (pathname === "/ui/api/cache/migrate/cancel" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    return noStoreJson({ ok: true, job: launcher.cacheMigration.cancelJob() });
  }

  if (pathname === "/ui/api/cache/backups" && req.method === "GET") {
    try {
      const knownProfileIds = new Set(store.listProfiles().map((p) => p.id));
      const backups = await discoverBackups(
        launcher.getDataRoot(),
        launcher.getDefaultDataRoot(),
        knownProfileIds,
      );
      return noStoreJson({
        ok: true,
        backups,
        currentDataRoot: launcher.getDataRoot(),
        defaultDataRoot: launcher.getDefaultDataRoot(),
      });
    } catch (error) {
      recordSystemError("ui.cacheListBackups", error);
      return noStoreJson({ ok: false, error: msg(error) }, 500);
    }
  }

  if (pathname === "/ui/api/cache/backups/delete" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = (await req.json().catch(() => ({}))) as { backupPath?: unknown };
      const backupPath = typeof body.backupPath === "string" ? body.backupPath : "";
      if (!backupPath.trim()) {
        return noStoreJson({ ok: false, error: "缺少备份路径" }, 400);
      }
      const knownProfileIds = new Set(store.listProfiles().map((p) => p.id));
      const deleted = await deleteBackupDir(
        backupPath,
        launcher.getDataRoot(),
        launcher.getDefaultDataRoot(),
        knownProfileIds,
      );
      const backups = await discoverBackups(
        launcher.getDataRoot(),
        launcher.getDefaultDataRoot(),
        knownProfileIds,
      );
      return noStoreJson({ ok: true, ...deleted, backups });
    } catch (error) {
      if (error instanceof CacheMigrationError) {
        return noStoreJson({ ok: false, error: error.message }, error.status);
      }
      recordSystemError("ui.cacheDeleteBackup", error);
      return noStoreJson({ ok: false, error: msg(error) }, 500);
    }
  }

  if (pathname === "/ui/api/cache/clean-now" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = (await req.json().catch(() => ({}))) as { closeRunning?: unknown };
      const running = launcher.listRunningProfileIds();
      if (running.length > 0 && body.closeRunning !== true) {
        return noStoreJson({ ok: false, error: "存在已打开的环境，请关闭后重试", runningCount: running.length }, 409);
      }
      if (body.closeRunning === true && running.length > 0) {
        await launcher.stopAllRunningBrowsers();
        await new Promise((r) => setTimeout(r, 500));
      }
      const result = await launcher.cleanAllClosedCaches();
      const sizeAfter = await launcher.getCacheTotalBytes();
      return noStoreJson({ ok: true, ...result, ...sizeAfter });
    } catch (error) {
      recordSystemError("ui.cacheCleanNow", error);
      return noStoreJson({ ok: false, error: msg(error) }, 500);
    }
  }

  if (pathname === "/ui/api/cache/repair-data" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const result = await launcher.repairProfileDirectories();
      return noStoreJson({ ok: true, ...result });
    } catch (error) {
      if (error instanceof CacheOperationError) {
        return noStoreJson({ ok: false, error: error.message, ...(error.runningCount !== undefined ? { runningCount: error.runningCount } : {}) }, error.status);
      }
      recordSystemError("ui.cacheRepairData", error);
      return noStoreJson({ ok: false, error: msg(error) }, 500);
    }
  }

  if (pathname === "/ui/api/cache/open-folder" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = (await req.json().catch(() => ({}))) as { dir?: unknown };
      const requested = typeof body.dir === "string" && body.dir.trim() ? body.dir.trim() : launcher.getDataRoot();
      mkdirSync(requested, { recursive: true });
      const opener = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
      const child = spawnChild(opener, [requested], { detached: true, stdio: "ignore", windowsHide: false });
      child.unref();
      return noStoreJson({ ok: true, dir: requested });
    } catch (error) {
      recordSystemError("ui.openCacheFolder", error);
      return noStoreJson({ ok: false, error: msg(error) }, 500);
    }
  }

  if (pathname === "/ui/api/cache/pick-folder" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = (await req.json().catch(() => ({}))) as { initialDir?: unknown };
      const initialDir = typeof body.initialDir === "string" && body.initialDir.trim()
        ? body.initialDir.trim()
        : launcher.getDataRoot();
      if (process.platform === "win32") {
        const safeInit = initialDir.replace(/'/g, "''");
        const script = [
          "Add-Type -AssemblyName System.Windows.Forms",
          "$dlg = New-Object System.Windows.Forms.FolderBrowserDialog",
          `$dlg.SelectedPath = '${safeInit}'`,
          "$dlg.ShowNewFolderButton = $true",
          "if ($dlg.ShowDialog() -eq [System.Windows.Forms.DialogResult]::OK) { Write-Output $dlg.SelectedPath }",
        ].join("; ");
        const proc = Bun.spawn(["powershell.exe", "-NoProfile", "-STA", "-Command", script], { stdout: "pipe", stderr: "ignore" });
        const out = (await new Response(proc.stdout).text()).trim();
        await proc.exited;
        return noStoreJson({ ok: true, ...(out ? { dir: out } : { cancelled: true }) });
      }
      return noStoreJson({ ok: false, error: "Native folder picker requires Windows desktop mode" }, 400);
    } catch (error) {
      return noStoreJson({ ok: false, error: msg(error) }, 500);
    }
  }

  if (pathname === "/ui/api/network/settings" && req.method === "GET") {
    const settings = parseNetworkProxySettings(store.getUiPreference("networkProxySettings"));
    const tun = detectTunInterface();
    return noStoreJson({
      ok: true,
      settings,
      tunDetected: tun.detected,
      ...(tun.name ? { tunName: tun.name } : {}),
      ...(lastNetworkCheckResult ? { lastCheck: lastNetworkCheckResult } : {}),
    });
  }

  if (pathname === "/ui/api/network/settings" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) {
      rejected.headers.set("Cache-Control", "no-store");
      return rejected;
    }
    try {
      const body = await req.json();
      const normalized = parseNetworkProxySettings(body);
      store.setUiPreference("networkProxySettings", JSON.stringify(normalized));
      return noStoreJson({ ok: true, settings: normalized });
    } catch {
      return noStoreJson({ ok: false, error: "Invalid network settings" }, 400);
    }
  }

  if (pathname === "/ui/api/network/check" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) {
      rejected.headers.set("Cache-Control", "no-store");
      return rejected;
    }
    try {
      const raw = await req.json().catch(() => null);
      const saved = parseNetworkProxySettings(store.getUiPreference("networkProxySettings"));
      const settings = raw && typeof raw === "object" ? parseNetworkProxySettings(raw) : saved;
      const channel = resolveEffectiveIpChannel(store, undefined, undefined);
      const result = await runNetworkCheck(settings, channel);
      lastNetworkCheckResult = result;
      return noStoreJson({ ok: true, result });
    } catch {
      return noStoreJson({ ok: false, error: "Network check failed" }, 500);
    }
  }

  if (pathname === "/ui/api/proxy/check" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) {
      rejected.headers.set("Cache-Control", "no-store");
      return rejected;
    }
    let proxy: ProxySpec;
    let explicitChannel: IpLookupChannel | undefined;
    try {
      const body = await req.json() as { proxy?: unknown; ipChannel?: unknown };
      if (!body || typeof body !== "object" || !body.proxy || typeof body.proxy !== "object" || Array.isArray(body.proxy)) {
        throw new Error("invalid proxy input");
      }
      const normalized = normalizeProxySpec(body.proxy as ProxyInput);
      if (!normalized || (normalized.type !== "http" && normalized.type !== "socks5")) {
        throw new Error("unsupported proxy input");
      }
      proxy = normalized;
      explicitChannel = normalizeIpLookupChannel(body.ipChannel);
    } catch {
      return noStoreJson({ ok: false, error: "Invalid proxy settings" }, 400);
    }
    try {
      const channel = resolveEffectiveIpChannel(store, undefined, explicitChannel);
      const result = await (options.proxyCheck
        ? options.proxyCheck(proxy)
        : runProxyCheck(proxy, { channel }));
      return noStoreJson({
        ok: true,
        ...proxyCheckView(result),
        ...(result.channel ? { channel: result.channel } : { channel }),
        ...(result.fallbackUsed ? { fallbackUsed: true } : {}),
      });
    } catch {
      return noStoreJson({ ok: false, error: "Proxy check failed" }, 500);
    }
  }

  if (pathname === "/ui/api/app-mode" && req.method === "POST") {
    if (!options.appConfig) return Response.json({ ok: false, error: "app configuration is unavailable" }, { status: 503 });
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = await req.json() as { mode?: unknown };
      if (body.mode !== "local" && body.mode !== "cloud") {
        return Response.json({ ok: false, error: "mode must be local or cloud" }, { status: 400 });
      }
      const cloudUrl = options.defaultCloudUrl;
      if (body.mode === "cloud" && !cloudUrl) {
        return Response.json(
          { ok: false, error: "MlioNix Cloud is not configured in this build" },
          { status: 503 },
        );
      }
      const config = options.appConfig.setMode(body.mode, cloudUrl);
      return Response.json({
        ok: true,
        config,
        restartRequired: options.runtimeMode ? config.mode !== options.runtimeMode : true,
      });
    } catch (error) {
      return Response.json({ ok: false, error: msg(error) }, { status: 400 });
    }
  }

  if (pathname === "/ui/api/cloud-auth" && req.method === "GET") {
    if (!options.cloudAuth) {
      return Response.json({ ok: false, error: "MlioNix Cloud authentication is unavailable" }, { status: 503 });
    }
    const state = options.cloudAuth.state();
    if (!state.authenticated || !options.cloudConnection?.accountId()) {
      return Response.json({ ok: true, ...state });
    }
    try {
      const status = await options.cloudConnection.client.status();
      return Response.json({ ok: true, ...state, workspace: status.workspace, legal: status.legal });
    } catch (error) {
      return Response.json({ ok: false, error: msg(error) }, { status: 400 });
    }
  }

  if (pathname.startsWith("/ui/api/cloud-auth/") && req.method === "POST") {
    if (!options.cloudAuth) {
      return Response.json({ ok: false, error: "MlioNix Cloud authentication is unavailable" }, { status: 503 });
    }
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    const exitsAccount = pathname === "/ui/api/cloud-auth/signout" ||
      pathname === "/ui/api/cloud-auth/forget";
    const finishAccountExit = exitsAccount ? options.cloudAuth.beginExit() : undefined;
    const resumeAgent = exitsAccount ? options.agent?.pause() : undefined;
    const authTransition = exitsAccount ? undefined : await options.cloudAuth.acquireTransition();
    const transitionCurrent = () => !authTransition || options.cloudAuth!.isTransitionCurrent(authTransition);
    try {
      if (!transitionCurrent()) {
        return Response.json({ ok: false, error: "Cloud authentication was cancelled" }, { status: 409 });
      }
      const body = await req.json() as {
        email?: unknown;
        password?: unknown;
        refreshToken?: unknown;
        deviceId?: unknown;
        deviceCredential?: unknown;
        queueKey?: unknown;
        resumeLifecycle?: unknown;
        code?: unknown;
      };
      if (exitsAccount) await options.agent?.stopAll();
      if (pathname === "/ui/api/cloud-auth/signup") {
        if (typeof body.email !== "string" || typeof body.password !== "string") {
          return Response.json({ ok: false, error: "email and password are required" }, { status: 400 });
        }
        const result = await options.cloudAuth.signUp(body.email, body.password);
        return Response.json({
          ok: true,
          verificationRequired: result.verificationRequired,
          user: { id: result.user.id, email: result.user.email },
        });
      }
      if (pathname === "/ui/api/cloud-auth/resend-signup") {
        if (typeof body.email !== "string" || !body.email) {
          return Response.json({ ok: false, error: "email is required" }, { status: 400 });
        }
        await options.cloudAuth.resendSignUpConfirmation(body.email);
        return Response.json({ ok: true });
      }
      if (pathname === "/ui/api/cloud-auth/verify-signup") {
        if (typeof body.email !== "string" || !body.email || typeof body.code !== "string" || !/^\d{6}$/.test(body.code)) {
          return Response.json({ ok: false, error: "Enter the 6-digit code from the email." }, { status: 400 });
        }
        try {
          await options.cloudAuth.verifySignUpCode(body.email, body.code);
        } catch (error) {
          // Auth answers a wrong or expired code with 403 otp_expired.
          if (error instanceof SupabaseAuthRequestError && error.failure.kind === "http" && (error.failure.status === 403 || error.failure.code === "otp_expired")) {
            return Response.json({ ok: false, error: "The code is wrong or has expired.", code: "otp_invalid" }, { status: 400 });
          }
          throw error;
        }
        return Response.json({ ok: true });
      }
      if (pathname === "/ui/api/cloud-auth/forgot-password") {
        if (typeof body.email !== "string" || !body.email) {
          return Response.json({ ok: false, error: "email is required" }, { status: 400 });
        }
        try {
          await options.cloudAuth.requestPasswordReset(body.email);
        } catch (error) {
          // Auth throttles repeat reset emails per address; keep the reply neutral.
          if (!(error instanceof SupabaseAuthRequestError && error.failure.kind === "http" && error.failure.status === 429)) throw error;
        }
        return Response.json({ ok: true });
      }
      if (pathname === "/ui/api/cloud-auth/signin") {
        if (typeof body.email !== "string" || typeof body.password !== "string") {
          return Response.json({ ok: false, error: "email and password are required" }, { status: 400 });
        }
        if (!options.cloudConnection || !options.pendingSync) {
          return Response.json({ ok: false, error: "MlioNix Cloud connection is unavailable" }, { status: 503 });
        }
        if (!options.cloudAuth.canSignIn()) {
          return Response.json(
            { ok: false, error: "Sign out before signing in to another Cloud account" },
            { status: 409 },
          );
        }
        if (body.queueKey !== undefined && (typeof body.queueKey !== "string" || !body.queueKey)) {
          return Response.json({ ok: false, error: "stored queue encryption key is invalid" }, { status: 400 });
        }
        const activeQueue = options.pendingSync.queue();
        const pending = activeQueue
          ? { queue: activeQueue, createdKey: undefined }
          : options.pendingSync.hasStoredState() || body.queueKey
            ? options.pendingSync.initialize(body.queueKey as string | undefined)
            : undefined;
        try {
          const result = await options.cloudAuth.signIn(body.email, body.password);
          if (!transitionCurrent()) {
            return Response.json({ ok: false, error: "Cloud authentication was cancelled" }, { status: 409 });
          }
          const bootstrap = await options.cloudConnection.bootstrap(transitionCurrent);
          if (!transitionCurrent()) {
            return Response.json({ ok: false, error: "Cloud authentication was cancelled" }, { status: 409 });
          }
          const initialized = pending ?? options.pendingSync.initialize();
          if (legalAcceptanceIsCurrent(bootstrap.legal)) {
            await options.cloudBrowser?.resumeAfterAuthentication(transitionCurrent);
          } else {
            await options.cloudBrowser?.secureAfterAuthentication(transitionCurrent);
          }
          if (!transitionCurrent()) {
            return Response.json({ ok: false, error: "Cloud authentication was cancelled" }, { status: 409 });
          }
          options.mcpTunnel?.refresh();
          return Response.json({
            ok: true,
            authenticated: true,
            refreshToken: result.refreshToken,
            deviceId: bootstrap.device.id,
            deviceCredential: bootstrap.deviceCredential,
            ...(initialized.createdKey ? { queueKey: initialized.createdKey } : {}),
            ...(options.pendingSync.persistsQueueKey() ? { queueKeyPersisted: true } : {}),
            expiresAt: result.expiresAt,
            legal: bootstrap.legal,
            workspace: bootstrap.workspace,
            user: { id: result.user?.id, email: result.user?.email },
          });
        } catch (error) {
          if (!transitionCurrent()) {
            return Response.json({ ok: false, error: "Cloud authentication was cancelled" }, { status: 409 });
          }
          await options.mcpTunnel?.disconnect();
          options.pendingSync.close();
          options.cloudAuth.clear();
          options.cloudConnection.clearDevice();
          throw error;
        }
      }
      if (pathname === "/ui/api/cloud-auth/restore") {
        if (typeof body.refreshToken !== "string" || !body.refreshToken) {
          return Response.json({ ok: false, error: "refresh token is required" }, { status: 400 });
        }
        if (!options.cloudConnection || typeof body.deviceCredential !== "string" || !body.deviceCredential) {
          return Response.json({ ok: false, error: "stored device credential is required" }, { status: 400 });
        }
        if (!options.pendingSync || typeof body.queueKey !== "string" || !body.queueKey) {
          return Response.json({ ok: false, error: "stored queue encryption key is required" }, { status: 400 });
        }
        if (!options.cloudAuth.canRestore(body.refreshToken)) {
          return Response.json(
            { ok: false, error: "Sign out before restoring another Cloud account" },
            { status: 409 },
          );
        }
        if (body.resumeLifecycle !== undefined && typeof body.resumeLifecycle !== "boolean") {
          return Response.json({ ok: false, error: "resumeLifecycle must be boolean" }, { status: 400 });
        }
        let stage: CloudRestoreStage = "auth_refresh";
        try {
          const queueWasInitialized = !!options.pendingSync.queue();
          if (!queueWasInitialized) options.pendingSync.initialize(body.queueKey);
          const priorAccountId = options.cloudConnection.accountId();
          const result = await options.cloudAuth.restore(body.refreshToken);
          if (!transitionCurrent()) {
            return Response.json({ ok: false, error: "Cloud authentication was cancelled" }, { status: 409 });
          }
          stage = "cloud_status";
          options.cloudConnection.restoreCredential(body.deviceCredential);
          const status = await options.cloudConnection.client.status();
          if (!transitionCurrent()) {
            return Response.json({ ok: false, error: "Cloud authentication was cancelled" }, { status: 409 });
          }
          options.cloudConnection.restoreAccount(status.account.id);
          options.cloudConnection.restoreDevice(status.device.id, body.deviceCredential);
          stage = "lifecycle_resume";
          if (
            legalAcceptanceIsCurrent(status.legal) &&
            (body.resumeLifecycle === true || !queueWasInitialized || (priorAccountId && priorAccountId !== status.account.id))
          ) {
            await options.cloudBrowser?.resumeAfterAuthentication(transitionCurrent);
          } else {
            await options.cloudBrowser?.secureAfterAuthentication(transitionCurrent);
          }
          if (!transitionCurrent()) {
            return Response.json({ ok: false, error: "Cloud authentication was cancelled" }, { status: 409 });
          }
          options.mcpTunnel?.refresh();
          return Response.json({
            ok: true,
            authenticated: true,
            refreshToken: result.refreshToken,
            deviceId: status.device.id,
            expiresAt: result.expiresAt,
            legal: status.legal,
            workspace: status.workspace,
            user: { id: result.user?.id, email: result.user?.email },
          });
        } catch (error) {
          if (!transitionCurrent()) {
            return Response.json({ ok: false, error: "Cloud authentication was cancelled" }, { status: 409 });
          }
          const failure = cloudRestoreFailure(error, stage);
          if (!failure.retryable) {
            await options.mcpTunnel?.disconnect();
            options.pendingSync.close();
            options.cloudConnection.clearDevice();
            await options.cloudAuth.clearStoredSession().catch(() => {});
          }
          return Response.json(failure, { status: failure.retryable ? 503 : 401 });
        }
      }
      if (pathname === "/ui/api/cloud-auth/accept-invitation") {
        if (!options.cloudConnection || typeof body.code !== "string" || !body.code.trim()) {
          return Response.json({ ok: false, error: "invitation code is required" }, { status: 400 });
        }
        return Response.json(await options.cloudConnection.client.acceptInvitation(body.code.trim()));
      }
      if (pathname === "/ui/api/cloud-auth/accept-legal") {
        if (!options.cloudConnection) {
          return Response.json({ ok: false, error: "MlioNix Cloud connection is unavailable" }, { status: 503 });
        }
        const status = await options.cloudConnection.client.status();
        if (!transitionCurrent()) {
          return Response.json({ ok: false, error: "Cloud authentication was cancelled" }, { status: 409 });
        }
        const accepted = await options.cloudConnection.client.acceptLegal({ versions: status.legal.current });
        if (!transitionCurrent()) {
          return Response.json({ ok: false, error: "Cloud authentication was cancelled" }, { status: 409 });
        }
        await options.cloudBrowser?.resumeAfterAuthentication(transitionCurrent);
        if (!transitionCurrent()) {
          return Response.json({ ok: false, error: "Cloud authentication was cancelled" }, { status: 409 });
        }
        options.mcpTunnel?.refresh();
        return Response.json({
          ok: true,
          legal: { current: status.legal.current, accepted: accepted.accepted },
        });
      }
      if (pathname === "/ui/api/cloud-auth/forget") {
        await options.mcpTunnel?.disconnect();
        if (options.cloudBrowser && !await options.cloudBrowser.releaseAll()) {
          options.mcpTunnel?.refresh();
          return Response.json(
            { ok: false, error: "Cloud browsers could not be closed safely" },
            { status: 409 },
          );
        }
        await reconcileSync();
        options.pendingSync?.close();
        options.cloudConnection?.clearDevice();
        await options.cloudAuth.clearStoredSession();
        return Response.json({ ok: true });
      }
      if (pathname === "/ui/api/cloud-auth/signout") {
        await options.mcpTunnel?.disconnect();
        if (options.cloudBrowser && !await options.cloudBrowser.releaseAll()) {
          options.mcpTunnel?.refresh();
          return Response.json(
            { ok: false, error: "Cloud browsers could not be closed safely" },
            { status: 409 },
          );
        }
        await reconcileSync();
        options.pendingSync?.close();
        options.cloudConnection?.clearDevice();
        await options.cloudAuth.signOut();
        return Response.json({ ok: true });
      }
      return Response.json({ ok: false, error: "unknown Cloud auth action" }, { status: 404 });
    } catch (error) {
      // Auth error codes such as email_not_confirmed let the dashboard pick the next step.
      const code = error instanceof SupabaseAuthRequestError && error.failure.kind === "http" ? error.failure.code : undefined;
      return Response.json({ ok: false, error: msg(error), ...(code ? { code } : {}) }, { status: 400 });
    } finally {
      authTransition?.release();
      finishAccountExit?.();
      resumeAgent?.();
    }
  }

  if (pathname === "/ui/api/cloud-connector" && req.method === "POST") {
    if (!options.cloudConnection) {
      return noStoreJson({ ok: false, error: "MlioNix Cloud connection is unavailable" }, 503);
    }
    if (!options.cloudConnection.accountId() || !options.cloudConnection.deviceId()) {
      return noStoreJson({ ok: false, error: "MlioNix Cloud authentication is required" }, 401);
    }
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) {
      rejected.headers.set("Cache-Control", "no-store");
      return rejected;
    }
    try {
      const body = await req.json() as { action?: unknown; connectorId?: unknown };
      const cloud = options.cloudConnection.client;
      if (body.action === "create") {
        const created = await cloud.createMcpConnector("MlioNix Settings");
        return noStoreJson({
          ok: true,
          state: "active",
          connectorId: created.connector.id,
          deviceId: created.connector.deviceId,
          url: cloud.remoteMcpUrl(created.connector.deviceId),
          token: created.token,
        });
      }
      if (body.action !== "status" && body.action !== "revoke") {
        return noStoreJson({ ok: false, error: "unknown Cloud connector action" }, 400);
      }
      if (typeof body.connectorId !== "string" || !body.connectorId) {
        return noStoreJson({ ok: false, error: "connectorId is required" }, 400);
      }
      const listed = await cloud.listMcpConnectors();
      const connector = listed.connectors.find((candidate) => candidate.id === body.connectorId);
      if (body.action === "status") {
        return noStoreJson({
          ok: true,
          state: !connector ? "missing" : connector.revokedAt === null ? "active" : "revoked",
          url: cloud.remoteMcpUrl(options.cloudConnection.deviceId()!),
        });
      }
      if (connector && connector.revokedAt === null) {
        await cloud.revokeMcpConnector(connector.id);
      }
      return noStoreJson({ ok: true, state: "disabled" });
    } catch (error) {
      const status = error instanceof CloudApiError
        ? error.status
        : error instanceof CloudRequestError ? 502 : 400;
      return noStoreJson({ ok: false, error: msg(error) }, status);
    }
  }

  if (pathname === "/ui/api/cloud-workspace" && (req.method === "GET" || req.method === "POST")) {
    if (!options.cloudConnection) return Response.json({ ok: false, error: "MlioNix Cloud connection is unavailable" }, { status: 503 });
    try {
      const cloud = options.cloudConnection.client;
      if (req.method === "GET") {
        const [status, folders, members] = await Promise.all([
          cloud.status(), cloud.listFolders(), cloud.listMembers(),
        ]);
        const invitations = status.workspace.role === "member"
          ? { invitations: [] }
          : await cloud.listInvitations();
        return Response.json({ ok: true, folders: folders.folders, members: members.members, invitations: invitations.invitations });
      }
      const rejected = rejectUntrustedJsonMutation(req);
      if (rejected) return rejected;
      const body = await req.json() as Record<string, unknown>;
      const action = String(body.action ?? "");
      if (action === "invite") return Response.json(await cloud.createInvitation(String(body.email ?? ""), body.role === "admin" ? "admin" : "member"));
      if (action === "create-folder") return Response.json(await cloud.createFolder(String(body.name ?? ""), typeof body.parentName === "string" ? body.parentName : null));
      if (action === "move-folder") return Response.json(await cloud.moveFolder(String(body.name ?? ""), typeof body.parentName === "string" ? body.parentName : null));
      if (action === "profile-grant") return Response.json(await cloud.setProfileGrant(String(body.profileId ?? ""), String(body.accountId ?? ""), body.permission === "edit" ? "edit" : "view"));
      if (action === "remove-profile-grant") return Response.json(await cloud.removeProfileGrant(String(body.profileId ?? ""), String(body.accountId ?? "")));
      if (action === "delete-folder") return Response.json(await cloud.deleteFolder(String(body.name ?? "")));
      if (action === "resend") return Response.json(await cloud.resendInvitation(String(body.id ?? "")));
      if (action === "revoke") return Response.json(await cloud.revokeInvitation(String(body.id ?? "")));
      if (action === "role") return Response.json(await cloud.changeMemberRole(String(body.accountId ?? ""), body.role === "admin" ? "admin" : "member"));
      if (action === "reset-password") return Response.json(await cloud.sendMemberPasswordReset(String(body.accountId ?? "")));
      if (action === "remove-member") return Response.json(await cloud.removeMember(String(body.accountId ?? "")));
      if (action === "grant") return Response.json(await cloud.setFolderGrant(String(body.folderName ?? ""), String(body.accountId ?? ""), body.permission === "edit" ? "edit" : "view"));
      if (action === "remove-grant") return Response.json(await cloud.removeFolderGrant(String(body.folderName ?? ""), String(body.accountId ?? "")));
      return Response.json({ ok: false, error: "unknown Cloud workspace action" }, { status: 400 });
    } catch (error) {
      const status = error instanceof CloudApiError
        ? error.status
        : error instanceof CloudRequestError ? 502 : 400;
      return Response.json({ ok: false, error: msg(error) }, { status });
    }
  }

  if (pathname === "/ui/api/cloud-store" && (req.method === "GET" || req.method === "POST")) {
    if (!options.cloudConnection) return noStoreJson({ ok: false, error: "MlioNix Cloud connection is unavailable" }, 503);
    const cloud = options.cloudConnection.client;
    try {
      if (req.method === "GET") {
        // Cloud bodies pass through unchanged. The catalog comes from NobleProxy and can be down
        // (503 partner_unavailable); the wallet and the owned proxies still show without it.
        const catalog = cloud.getProxyCatalog().then(
          (value) => ({ catalog: value }),
          () => ({ catalog: null }),
        );
        const [wallet, proxies] = await Promise.all([cloud.getWallet(), cloud.listPurchasedProxies()]);
        return noStoreJson({ ok: true, available: true, wallet, proxies, ...await catalog });
      }
      const rejected = rejectUntrustedJsonMutation(req);
      if (rejected) return rejected;
      const body = await req.json() as Record<string, unknown>;
      const text = (value: unknown) => typeof value === "string" && value ? value : null;
      const count = (value: unknown) => Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : null;
      if (body.action === "deposit") {
        const amountCents = count(body.amountCents);
        if (!amountCents || (body.method !== "card" && body.method !== "crypto")) return noStoreJson({ ok: false, error: "Enter an amount and a payment method" }, 400);
        return noStoreJson(await cloud.createDeposit({ amountCents, method: body.method }));
      }
      if (body.action === "deposit-status") {
        const depositId = text(body.depositId);
        if (!depositId) return noStoreJson({ ok: false, error: "depositId is required" }, 400);
        return noStoreJson(await cloud.getDeposit(depositId));
      }
      if (body.action === "purchase") {
        const type = text(body.type), country = text(body.country), quantity = count(body.quantity), idempotencyKey = text(body.idempotencyKey);
        if (!type || !country || !quantity || !idempotencyKey) return noStoreJson({ ok: false, error: "Choose a proxy type, country and quantity" }, 400);
        const src = storeSrc(body.src);
        try {
          return noStoreJson(await cloud.purchaseProxies({ type, country, quantity, idempotencyKey, ...(src ? { src } : {}) }));
        } catch (error) {
          // A Cloud without `src` rejects the field before it charges anything: buy again without it, same key.
          if (!src || !(error instanceof CloudApiError && error.code === "validation_failed")) throw error;
          return noStoreJson(await cloud.purchaseProxies({ type, country, quantity, idempotencyKey }));
        }
      }
      if (body.action === "store-events") {
        // Only the type, the placement slug and the time go to Cloud.
        const events = (Array.isArray(body.events) ? body.events : []).flatMap((event: any) => {
          const src = storeSrc(event?.src);
          return STORE_EVENT_TYPES.has(event?.type) && src && Number.isSafeInteger(event?.at) && event.at > 0
            ? [{ type: event.type, src, at: event.at }] : [];
        });
        if (!events.length) return noStoreJson({ ok: false, error: "events are required" }, 400);
        return noStoreJson(await cloud.postStoreEvents({ events }));
      }
      if (body.action === "auto-renew") {
        const orderId = text(body.orderId);
        if (!orderId || typeof body.enabled !== "boolean") return noStoreJson({ ok: false, error: "orderId and enabled are required" }, 400);
        return noStoreJson(await cloud.setProxyAutoRenew(orderId, body.enabled));
      }
      if (body.action === "nobleproxy-handoff") return noStoreJson(await cloud.createNobleProxyHandoff());
      return noStoreJson({ ok: false, error: "unknown Cloud store action" }, 400);
    } catch (error) {
      // An older Cloud has no wallet or store yet: the app keeps the outside offer link.
      if (req.method === "GET" && error instanceof CloudApiError && error.status === 404) return noStoreJson({ ok: true, available: false });
      const status = error instanceof CloudApiError
        ? error.status
        : error instanceof CloudRequestError ? 502 : 400;
      return noStoreJson({ ok: false, error: msg(error), ...(error instanceof CloudApiError ? { code: error.code } : {}) }, status);
    }
  }

  const supportProfileRoute = pathname === "/ui/api/cloud-support/profile" && req.method === "PATCH";
  const supportMonthlyRoute = pathname === "/ui/api/cloud-support/monthly" && req.method === "DELETE";
  if (supportProfileRoute || supportMonthlyRoute || (pathname === "/ui/api/cloud-support" && (req.method === "GET" || req.method === "POST"))) {
    if (!options.cloudConnection) return noStoreJson({ ok: false, error: "MlioNix Cloud connection is unavailable" }, 503);
    const cloud = options.cloudConnection.client;
    try {
      if (req.method === "GET") return noStoreJson({ ...await cloud.getSupport(), available: true });
      const rejected = rejectUntrustedJsonMutation(req);
      if (rejected) return rejected;
      if (supportMonthlyRoute) return noStoreJson(await cloud.cancelSupportMonthly());
      const body = await req.json() as Record<string, unknown>;
      // Only the profile fields Cloud knows, with the right types, go on; Cloud checks their lengths and URLs.
      const profile = {
        ...(typeof body.displayName === "string" ? { displayName: body.displayName } : {}),
        ...(typeof body.public === "boolean" ? { public: body.public } : {}),
        ...(typeof body.telegram === "string" ? { telegram: body.telegram } : {}),
        ...(typeof body.linkUrl === "string" ? { linkUrl: body.linkUrl } : {}),
        ...(typeof body.logoUrl === "string" ? { logoUrl: body.logoUrl } : {}),
      };
      if (supportProfileRoute) {
        const listing = body.directory as Record<string, unknown> | undefined;
        const directory = listing && typeof listing.name === "string" && typeof listing.description === "string" && typeof listing.url === "string"
          ? { directory: { name: listing.name, description: listing.description, url: listing.url } } : {};
        return noStoreJson(await cloud.updateSupportProfile({ ...profile, ...directory }));
      }
      const amountCents = Number.isSafeInteger(body.amountCents) && Number(body.amountCents) >= 100 ? Number(body.amountCents) : null;
      const method = body.method === "balance" || body.method === "card" || body.method === "crypto" ? body.method : null;
      const source = storeSrc(body.source);
      if (!amountCents || !method || !source) return noStoreJson({ ok: false, error: "Enter an amount, a payment method and a source" }, 400);
      return noStoreJson(await cloud.createSupport({ amountCents, method, source, ...profile, ...(body.monthly === true ? { monthly: true } : {}) }));
    } catch (error) {
      // An older Cloud has no support yet: the app links to mlionix.com/supporters/ instead.
      if (req.method === "GET" && error instanceof CloudApiError && error.status === 404) return noStoreJson({ ok: true, available: false });
      const status = error instanceof CloudApiError
        ? error.status
        : error instanceof CloudRequestError ? 502 : 400;
      return noStoreJson({ ok: false, error: msg(error), ...(error instanceof CloudApiError ? { code: error.code } : {}) }, status);
    }
  }

  if (options.appConfig?.read().mode === "cloud" && !remote && !options.cloudBrowser) {
    return Response.json(
      { ok: false, error: "MlioNix Cloud authentication is required" },
      { status: 503 },
    );
  }

  if (pathname.startsWith("/ui/api/proxies/")) {
    if (remote) return noStoreJson({ ok: false, error: "Bulk proxy tools are unavailable in legacy remote mode" }, 400);
    if (req.method !== "POST") return noStoreJson({ ok: false, error: "POST is required" }, 405);
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    if (options.cloudBrowser && !options.cloudConnection) return noStoreJson({ ok: false, error: "Cloud connection is unavailable" }, 503);
    return handleProxyToolsRequest(req, store, launcher, options);
  }

  if (pathname === "/ui/api/trash" || pathname.startsWith("/ui/api/trash/")) {
    if (remote) return noStoreJson({ ok: false, error: "Trash is unavailable in legacy remote mode" }, 400);
    if (req.method !== "GET") {
      const rejected = rejectUntrustedJsonMutation(req);
      if (rejected) return rejected;
    }
    if (options.cloudBrowser && !options.cloudConnection) return noStoreJson({ ok: false, error: "Cloud connection is unavailable" }, 503);
    return handleTrashRequest(req, store, launcher, options);
  }

  // --- Saved Proxy Library (F5) + Batch Proxy Modify (F4) ---
  if (pathname === "/ui/api/ui-preferences" && req.method === "GET") {
    const launchIntervalRaw = store.getUiPreference("launchInterval");
    const pageSizeRaw = store.getUiPreference("pageSize");
    const columnWidthsRaw = store.getUiPreference("columnWidths");
    const hiddenColumnsRaw = store.getUiPreference("hiddenColumns");
    const profileLabelModeRaw = store.getUiPreference("profileLabelMode");
    const themeRaw = store.getUiPreference("theme");
    const startupPreset = parseStartupPreset(store.getUiPreference("startupPreset"));
    const browserUiLocaleSettings = parseBrowserUiLocaleSettings(store.getUiPreference("browserUiLocaleSettings"));
    const translateSettings = parseTranslateSettings(store.getUiPreference("translateSettings"));
    const accessControlPreset = parseAccessControlPreset(store.getUiPreference("accessControlPreset"));
    const simulatedPasteSettings = parseSimulatedPasteSettings(store.getUiPreference("simulatedPasteSettings"));
    const ipChannelSettings = parseIpChannelSettings(store.getUiPreference("ipChannelSettings"));
    const webRtcSettings = parseWebRtcSettings(store.getUiPreference("webRtcSettings"));
    const downloadSettings = parseDownloadSettings(store.getUiPreference("downloadSettings"));
    const cacheSettings = parseCacheManagementSettings(store.getUiPreference("cacheSettings"), launcher.getDataRoot());
    const extensionShareSettings = parseExtensionShareSettings(store.getUiPreference("extensionShareSettings"));
    let columnWidths: Record<string, number> | undefined;
    if (columnWidthsRaw) {
      try {
        const parsed = JSON.parse(columnWidthsRaw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) columnWidths = parsed;
      } catch {}
    }
    let hiddenColumns: string[] | undefined;
    if (hiddenColumnsRaw !== null) {
      try {
        const parsed = JSON.parse(hiddenColumnsRaw);
        if (Array.isArray(parsed)) {
          hiddenColumns = parsed.filter((k): k is string => typeof k === "string" && k.length > 0 && k.length <= 32);
        }
      } catch {}
    }
    const profileLabelMode = profileLabelModeRaw === "number" ? "number" : "name";
    const parsedInterval = launchIntervalRaw !== null ? Number(launchIntervalRaw) : undefined;
    const parsedPageSize = pageSizeRaw !== null ? Math.trunc(Number(pageSizeRaw)) : undefined;
    return noStoreJson({
      ok: true,
      ...(parsedInterval !== undefined && Number.isFinite(parsedInterval) && parsedInterval >= 0 && parsedInterval <= 600
        ? { launchInterval: parsedInterval }
        : {}),
      ...(parsedPageSize !== undefined && Number.isFinite(parsedPageSize) && parsedPageSize >= 1 && parsedPageSize <= 5000
        ? { pageSize: parsedPageSize }
        : {}),
      ...(columnWidths ? { columnWidths } : {}),
      ...(hiddenColumns !== undefined ? { hiddenColumns } : {}),
      profileLabelMode,
      ...(themeRaw && themeRaw.length <= 32 ? { theme: themeRaw } : {}),
      startupPreset,
      browserUiLocaleSettings,
      translateSettings,
      accessControlPreset,
      simulatedPasteSettings,
      ipChannelSettings,
      webRtcSettings,
      downloadSettings,
      cacheSettings,
      extensionShareSettings,
    });
  }

  if (pathname === "/ui/api/ui-preferences" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = (await req.json()) as {
        launchInterval?: unknown;
        pageSize?: unknown;
        columnWidths?: unknown;
        hiddenColumns?: unknown;
        profileLabelMode?: unknown;
        theme?: unknown;
        startupPreset?: unknown;
        browserUiLocaleSettings?: unknown;
        translateSettings?: unknown;
        accessControlPreset?: unknown;
        simulatedPasteSettings?: unknown;
        ipChannelSettings?: unknown;
        webRtcSettings?: unknown;
        downloadSettings?: unknown;
        cacheSettings?: unknown;
        extensionShareSettings?: unknown;
      };
      if (body.launchInterval !== undefined) {
        const val = Number(body.launchInterval);
        if (Number.isFinite(val) && val >= 0 && val <= 600) {
          store.setUiPreference("launchInterval", String(val));
        }
      }
      if (body.pageSize !== undefined) {
        const val = Math.trunc(Number(body.pageSize));
        if (Number.isFinite(val) && val >= 1 && val <= 5000) {
          store.setUiPreference("pageSize", String(val));
        }
      }
      if (body.columnWidths && typeof body.columnWidths === "object" && !Array.isArray(body.columnWidths)) {
        store.setUiPreference("columnWidths", JSON.stringify(body.columnWidths));
      }
      if (Array.isArray(body.hiddenColumns)) {
        const clean = [...new Set(
          body.hiddenColumns.filter((k): k is string => typeof k === "string" && /^[a-zA-Z0-9_-]{1,32}$/.test(k)),
        )].slice(0, 32);
        store.setUiPreference("hiddenColumns", JSON.stringify(clean));
      }
      if (body.profileLabelMode === "name" || body.profileLabelMode === "number") {
        store.setUiPreference("profileLabelMode", body.profileLabelMode);
      }
      if (typeof body.theme === "string" && body.theme.length > 0 && body.theme.length <= 32 && /^[a-z0-9-]+$/.test(body.theme)) {
        store.setUiPreference("theme", body.theme);
      }
      if (body.startupPreset !== undefined && typeof body.startupPreset === "object" && body.startupPreset !== null) {
        store.setUiPreference("startupPreset", JSON.stringify(parseStartupPreset(body.startupPreset)));
      }
      if (body.browserUiLocaleSettings !== undefined && typeof body.browserUiLocaleSettings === "object" && body.browserUiLocaleSettings !== null) {
        store.setUiPreference("browserUiLocaleSettings", JSON.stringify(parseBrowserUiLocaleSettings(body.browserUiLocaleSettings)));
      }
      if (body.translateSettings !== undefined && typeof body.translateSettings === "object" && body.translateSettings !== null) {
        store.setUiPreference("translateSettings", JSON.stringify(parseTranslateSettings(body.translateSettings)));
      }
      let hotSyncAc = false;
      let nextAcForHot = accessControlFromPreset(parseAccessControlPreset(store.getUiPreference("accessControlPreset")));
      if (body.accessControlPreset !== undefined && typeof body.accessControlPreset === "object" && body.accessControlPreset !== null) {
        const parsedAc = {
          ...parseAccessControlPreset(body.accessControlPreset),
          localAccessEnabled: false,
          localAccessUrls: [],
        };
        store.setUiPreference("accessControlPreset", JSON.stringify(parsedAc));
        nextAcForHot = accessControlFromPreset(parsedAc);
        for (const existing of store.listProfiles()) {
          if (nextAcForHot) {
            store.upsertProfile({ ...existing, accessControl: { ...nextAcForHot } });
          } else if (existing.accessControl !== undefined) {
            const copy = { ...existing };
            delete copy.accessControl;
            store.upsertProfile(copy);
          }
        }
        hotSyncAc = true;
      }
      if (body.simulatedPasteSettings !== undefined && typeof body.simulatedPasteSettings === "object" && body.simulatedPasteSettings !== null) {
        store.setUiPreference("simulatedPasteSettings", JSON.stringify(parseSimulatedPasteSettings(body.simulatedPasteSettings)));
        hotSyncAc = true;
      }
      if (body.ipChannelSettings !== undefined && typeof body.ipChannelSettings === "object" && body.ipChannelSettings !== null) {
        store.setUiPreference("ipChannelSettings", JSON.stringify(parseIpChannelSettings(body.ipChannelSettings)));
      }
      if (body.webRtcSettings !== undefined && typeof body.webRtcSettings === "object" && body.webRtcSettings !== null) {
        store.setUiPreference("webRtcSettings", JSON.stringify(parseWebRtcSettings(body.webRtcSettings)));
      }
      if (body.downloadSettings !== undefined && typeof body.downloadSettings === "object" && body.downloadSettings !== null) {
        store.setUiPreference("downloadSettings", JSON.stringify(parseDownloadSettings(body.downloadSettings)));
      }
      let cacheDirChange: { changed: boolean; oldDirBackup?: string; restartRequired: boolean } | undefined;
      if (body.cacheSettings !== undefined && typeof body.cacheSettings === "object" && body.cacheSettings !== null) {
        const parsedCache = parseCacheManagementSettings(body.cacheSettings, launcher.getDataRoot());
        const changeRes = await launcher.changeDataRootWithBackup(parsedCache.cacheDir);
        const persistedCache = { ...parsedCache, cacheDir: changeRes.currentDir };
        store.setUiPreference("cacheSettings", JSON.stringify(persistedCache));
        if (changeRes.changed) {
          cacheDirChange = {
            changed: true,
            ...(changeRes.oldDirBackup ? { oldDirBackup: changeRes.oldDirBackup } : {}),
            restartRequired: changeRes.restartRequired,
          };
        }
        if (persistedCache.autoCleanEnabled) {
          void launcher.cleanAllClosedCaches({ olderThanDays: persistedCache.autoCleanDays }).catch(() => {});
        }
      }
      if (body.extensionShareSettings !== undefined && typeof body.extensionShareSettings === "object" && body.extensionShareSettings !== null) {
        store.setUiPreference("extensionShareSettings", JSON.stringify(parseExtensionShareSettings(body.extensionShareSettings)));
      }
      if (hotSyncAc) {
        await launcher.applyHotMediaControl(nextAcForHot);
      }
      return noStoreJson({ ok: true, ...(cacheDirChange ? { cacheDirChange } : {}) });
    } catch (error) {
      if (error instanceof CacheOperationError) {
        return noStoreJson({ ok: false, error: error.message, ...(error.runningCount !== undefined ? { runningCount: error.runningCount } : {}) }, error.status);
      }
      return noStoreJson({ ok: false, error: msg(error) }, 400);
    }
  }

  if (pathname === "/ui/api/direct-bypass" && req.method === "GET") {
    return noStoreJson({ ok: true, status: launcher.directBypass.getStatus() });
  }

  if (pathname === "/ui/api/direct-bypass" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = (await req.json()) as {
        enabled?: unknown;
        subscriptionUrl?: unknown;
        customDirectRules?: unknown;
        customProxyRules?: unknown;
      };
      const status = launcher.directBypass.updateConfig({
        ...(typeof body.enabled === "boolean" ? { enabled: body.enabled } : {}),
        ...(typeof body.subscriptionUrl === "string" ? { subscriptionUrl: body.subscriptionUrl } : {}),
        ...(typeof body.customDirectRules === "string" ? { customDirectRules: body.customDirectRules } : {}),
        ...(typeof body.customProxyRules === "string" ? { customProxyRules: body.customProxyRules } : {}),
      });
      return noStoreJson({ ok: true, status });
    } catch (error) {
      return noStoreJson({ ok: false, error: msg(error) }, 400);
    }
  }

  if (pathname === "/ui/api/direct-bypass/import" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = (await req.json()) as {
        action?: unknown;
        url?: unknown;
        content?: unknown;
        filename?: unknown;
      };
      if (body.action === "fetch") {
        const status = await launcher.directBypass.fetchSubscription(
          typeof body.url === "string" ? body.url : undefined,
        );
        return noStoreJson({ ok: true, status });
      }
      if (body.action === "upload") {
        if (typeof body.content !== "string") {
          return noStoreJson({ ok: false, error: "缺少规则文件内容" }, 400);
        }
        const label = typeof body.filename === "string" && body.filename.trim()
          ? `本地文件: ${body.filename.trim()}`
          : "本地导入文件";
        const status = launcher.directBypass.importRulesContent(body.content, label);
        return noStoreJson({ ok: true, status });
      }
      if (body.action === "clear") {
        const status = launcher.directBypass.clearImportedRules();
        return noStoreJson({ ok: true, status });
      }
      return noStoreJson({ ok: false, error: "不支持的操作类型" }, 400);
    } catch (error) {
      return noStoreJson({ ok: false, error: msg(error) }, 400);
    }
  }

  if (pathname === "/ui/api/direct-bypass/test" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = (await req.json()) as { host?: unknown };
      const host = typeof body.host === "string" ? body.host.trim() : "";
      if (!host) return noStoreJson({ ok: false, error: "请输入要测试的域名" }, 400);
      const result = launcher.directBypass.evaluateHost(host);
      return noStoreJson({ ok: true, result });
    } catch (error) {
      return noStoreJson({ ok: false, error: msg(error) }, 400);
    }
  }

  if (pathname === "/ui/api/saved-proxies" && req.method === "GET") {
    return noStoreJson({
      ok: true,
      proxies: store.listSavedProxies().map((item) => ({
        id: item.id,
        type: item.type,
        host: item.host,
        port: item.port,
        hasAuth: !!(item.user || item.pass),
        display: `${item.type}://${item.host.includes(":") ? `[${item.host}]` : item.host}:${item.port}`,
        legacyProxy: item.user
          ? `${item.host.includes(":") ? `[${item.host}]` : item.host}:${item.port}:${item.user}:${item.pass}`
          : `${item.host.includes(":") ? `[${item.host}]` : item.host}:${item.port}`,
        ...(item.refreshUrl ? { refreshUrl: item.refreshUrl } : {}),
        ...(item.notes ? { notes: item.notes } : {}),
        status: item.status ?? "untested",
        ...(item.ip ? { ip: item.ip } : {}),
        ...(item.country ? { country: item.country } : {}),
        ...(item.region ? { region: item.region } : {}),
        ...(item.city ? { city: item.city } : {}),
        ...(item.checkedAt ? { checkedAt: item.checkedAt } : {}),
        createdAt: item.createdAt,
      })),
    });
  }

  if (pathname === "/ui/api/saved-proxies/import" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = (await req.json()) as {
        text?: unknown;
        protocol?: unknown;
        skipDuplicates?: unknown;
      };
      const text = typeof body.text === "string" ? body.text : "";
      const protocol = (["auto", "http", "https", "socks5", "ssh"].includes(String(body.protocol))
        ? String(body.protocol)
        : "auto") as ProxyProtocolChoice;
      const skipDuplicates = body.skipDuplicates !== false;
      const lines = text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
      const valid: Array<{ type: ProxySpec["type"]; host: string; port: string; user: string; pass: string; refreshUrl?: string }> = [];
      const parseErrors: Array<{ line: number; error: string }> = [];
      const seenBatch = new Set<string>();
      let batchDuplicates = 0;

      lines.forEach((line, index) => {
        try {
          const parsed = parseMoreLoginProxy(line, protocol);
          if (skipDuplicates && seenBatch.has(parsed.dedupeKey)) {
            batchDuplicates++;
            return;
          }
          seenBatch.add(parsed.dedupeKey);
          valid.push({
            type: parsed.type,
            host: parsed.host,
            port: parsed.port,
            user: parsed.user,
            pass: parsed.pass,
            ...(parsed.refreshUrl ? { refreshUrl: parsed.refreshUrl } : {}),
          });
        } catch (err) {
          parseErrors.push({ line: index + 1, error: msg(err) });
        }
      });

      const saved = store.importSavedProxies(valid, skipDuplicates);
      return noStoreJson({
        ok: true,
        importedCount: saved.imported.length,
        importedIds: saved.imported.map((p) => p.id),
        skippedDuplicates: saved.skippedDuplicates + batchDuplicates,
        invalidCount: parseErrors.length,
        errors: parseErrors.slice(0, 20),
      });
    } catch (error) {
      return noStoreJson({ ok: false, error: msg(error) }, 400);
    }
  }

  if (pathname === "/ui/api/saved-proxies/check" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = (await req.json()) as { ids?: unknown };
      const requestedIds = Array.isArray(body.ids) ? new Set(body.ids.map(String)) : null;
      const targets = store.listSavedProxies().filter((p) => !requestedIds || requestedIds.has(p.id));
      const checker = options.proxyCheck ?? ((spec: ProxySpec) => checkAnyProxySpec(spec, resolveEffectiveIpChannel(store)));
      const results: Array<{ id: string; status: SavedProxyRecord["status"]; ip?: string; country?: string; region?: string; city?: string }> = [];
      let cursor = 0;
      const worker = async () => {
        while (cursor < targets.length) {
          const item = targets[cursor++]!;
          const checkedAt = Date.now();
          try {
            const res = await checker({ type: item.type, host: item.host, port: item.port, user: item.user, pass: item.pass });
            store.updateSavedProxyStatus(item.id, {
              status: res.status,
              ip: res.ip,
              country: res.country,
              region: res.region,
              city: res.city,
              checkedAt,
            });
            results.push({
              id: item.id,
              status: res.status,
              ...(res.ip ? { ip: res.ip } : {}),
              ...(res.country ? { country: res.country } : {}),
              ...(res.region ? { region: res.region } : {}),
              ...(res.city ? { city: res.city } : {}),
            });
          } catch {
            store.updateSavedProxyStatus(item.id, { status: "failed", checkedAt });
            results.push({ id: item.id, status: "failed" });
          }
        }
      };
      await Promise.all(Array.from({ length: Math.min(5, Math.max(1, targets.length)) }, worker));
      return noStoreJson({ ok: true, results });
    } catch (error) {
      return noStoreJson({ ok: false, error: msg(error) }, 500);
    }
  }

  if (pathname === "/ui/api/saved-proxies/delete" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = (await req.json()) as { ids?: unknown };
      const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
      return noStoreJson({ ok: true, deleted: store.deleteSavedProxies(ids) });
    } catch (error) {
      return noStoreJson({ ok: false, error: msg(error) }, 400);
    }
  }

  // ---- Ephemeral Environments (/ui/api/ephemeral*) & Temporary Environments (/ui/api/temp-env/*) ----
  if (pathname === "/ui/api/ephemeral" || pathname.startsWith("/ui/api/ephemeral/")) {
    const tokenFilePath = options.paths ? join(options.paths.root, ".mlionix-local-token") : undefined;
    const authErr = rejectUnauthenticatedSensitiveUi(
      req,
      options,
      options.governance ?? getOrCreateDevGovernance(store, { tokenFilePath }),
    );
    if (authErr) return authErr;
    const broker = getOrCreateTempSecretBroker(store, undefined, options.secrets);
    const eph = getOrCreateEphemeralManager(store, launcher, broker, undefined, options.ephemeral);
    try {
      if (pathname === "/ui/api/ephemeral" && req.method === "GET") {
        await eph.runPeriodicSweep().catch(() => {});
        const sessions = eph.listSessions();
        const runningCount = sessions.filter((s) => s.status === "RUNNING" || s.status === "CREATING").length;
        return noStoreJson({ ok: true, sessions, runningCount });
      }
      if (pathname === "/ui/api/ephemeral" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const body = (await req.json()) as Record<string, unknown>;
        const session = await eph.createSession({
          name: typeof body.name === "string" ? body.name : undefined,
          taskId: typeof body.taskId === "string" ? body.taskId : undefined,
          engine: body.engine === "firefox" ? "firefox" : "chromium",
          ttlSeconds: typeof body.ttlSeconds === "number" ? body.ttlSeconds : undefined,
          deleteOnStop: typeof body.deleteOnStop === "boolean" ? body.deleteOnStop : true,
          savedProxyId: typeof body.savedProxyId === "string" ? body.savedProxyId : undefined,
          proxySecretId: typeof body.proxySecretId === "string" ? body.proxySecretId : undefined,
          cookieSecretIds: Array.isArray(body.cookieSecretIds) ? body.cookieSecretIds.map(String) : undefined,
          autoStart: typeof body.autoStart === "boolean" ? body.autoStart : true,
          headless: typeof body.headless === "boolean" ? body.headless : undefined,
          actor: "ui",
          idempotencyKey: req.headers.get("Idempotency-Key") ?? undefined,
        });
        return noStoreJson({ ok: true, session });
      }
      if (pathname === "/ui/api/ephemeral/sweep" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const result = await eph.runPeriodicSweep();
        return noStoreJson({ ok: true, ...result });
      }
      const startMatch = pathname.match(/^\/ui\/api\/ephemeral\/([^/]+)\/start$/);
      if (startMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const sessionId = decodeURIComponent(startMatch[1]!);
        const session = await eph.startSession(sessionId);
        return noStoreJson({ ok: true, session });
      }
      const completeMatch = pathname.match(/^\/ui\/api\/ephemeral\/([^/]+)\/complete$/);
      if (completeMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const sessionId = decodeURIComponent(completeMatch[1]!);
        const receipt = await eph.completeSession(sessionId, {
          reason: "user_manual_complete",
          actor: "ui",
          idempotencyKey: req.headers.get("Idempotency-Key") ?? undefined,
        });
        return noStoreJson({ ok: true, receipt });
      }
      const receiptMatch = pathname.match(/^\/ui\/api\/ephemeral\/([^/]+)\/receipt$/);
      if (receiptMatch && req.method === "GET") {
        const sessionId = decodeURIComponent(receiptMatch[1]!);
        const receipt = eph.getCleanupReceipt(sessionId);
        if (!receipt) return noStoreJson({ ok: false, error: "清理回执尚未生成" }, 404);
        return noStoreJson({ ok: true, receipt });
      }
    } catch (error) {
      const status = error instanceof EphemeralManagerError || error instanceof TempSecretBrokerError ? error.httpStatus : 400;
      const code = error instanceof EphemeralManagerError || error instanceof TempSecretBrokerError ? error.errorClass : "INTERNAL_ERROR";
      return noStoreJson({ ok: false, code, error: redactErrorMessage(error) }, status);
    }
    return noStoreJson({ ok: false, error: `unknown ephemeral route: ${pathname}` }, 404);
  }

  if (pathname === "/ui/api/temp-env" || pathname.startsWith("/ui/api/temp-env/")) {
    const tokenFilePath = options.paths ? join(options.paths.root, ".mlionix-local-token") : undefined;
    const authErr = rejectUnauthenticatedSensitiveUi(
      req,
      options,
      options.governance ?? getOrCreateDevGovernance(store, { tokenFilePath }),
    );
    if (authErr) return authErr;
    const broker = getOrCreateTempSecretBroker(store, undefined, options.secrets);
    const eph = getOrCreateEphemeralManager(store, launcher, broker, undefined, options.ephemeral);
    const tempEnv = getOrCreateTempEnvManager(
      store,
      launcher,
      broker,
      (msg) => console.log(`[mlionix] ${msg}`),
      options.tempEnv,
    );
    try {
      // ---- Temporary Environment Sessions (P0 + P1 + M2 History) ----
      if (pathname === "/ui/api/temp-env/sessions" && req.method === "GET") {
        const sessions = tempEnv.listSessions();
        const isHistory = (st: string) => st === "PURGED" || st === "CONVERTED" || st === "LAUNCH_FAILED";
        const runningCount = sessions.filter((s) => s.status === "RUNNING" || s.status === "LAUNCHING").length;
        const activeCount = sessions.filter((s) => !isHistory(s.status)).length;
        const historyCount = sessions.filter((s) => isHistory(s.status)).length;
        return noStoreJson({
          ok: true,
          sessions,
          runningCount,
          activeCount,
          historyCount,
          historyRetention: tempEnv.getHistoryRetention(),
        });
      }
      if (pathname === "/ui/api/temp-env/sessions/history/clear" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const deleted = tempEnv.clearHistory();
        return noStoreJson({ ok: true, deleted });
      }
      if (pathname === "/ui/api/temp-env/sessions/history/retention" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const body = (await req.json().catch(() => ({}))) as { retention?: unknown };
        const raw = typeof body.retention === "string" ? body.retention : "7d";
        const retention = raw === "24h" || raw === "7d" || raw === "30d" || raw === "manual" ? raw : "7d";
        const result = tempEnv.setHistoryRetention(retention);
        return noStoreJson({ ok: true, ...result });
      }
      if (pathname === "/ui/api/temp-env/sessions" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const body = (await req.json()) as Record<string, unknown>;
        const sessions = await tempEnv.createAndLaunchBatch({
          os: body.os === "mac" || body.os === "linux" ? body.os : "win",
          engine: body.engine === "firefox" ? "firefox" : "chromium",
          proxy: body.proxy && typeof body.proxy === "object" ? (body.proxy as any) : null,
          savedProxyId: typeof body.savedProxyId === "string" ? body.savedProxyId : undefined,
          useProxyPool: body.useProxyPool === true,
          proxyPoolEntryId: typeof body.proxyPoolEntryId === "string" ? body.proxyPoolEntryId : undefined,
          enableTrafficSplit: typeof body.enableTrafficSplit === "boolean" ? body.enableTrafficSplit : undefined,
          startupUrls: Array.isArray(body.startupUrls) ? body.startupUrls.map(String) : undefined,
          count: typeof body.count === "number" ? body.count : 1,
          headless: body.headless === true,
          explicitLocale: typeof body.explicitLocale === "string" ? body.explicitLocale : undefined,
          explicitTimezone: typeof body.explicitTimezone === "string" ? body.explicitTimezone : undefined,
          idleTtlMinutes: typeof body.idleTtlMinutes === "number" ? body.idleTtlMinutes : 0,
          actor: "ui",
        });
        return noStoreJson({ ok: true, sessions });
      }
      const deleteSessionMatch = pathname.match(/^\/ui\/api\/temp-env\/sessions\/([^/]+)$/);
      if (deleteSessionMatch && req.method === "DELETE") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const sessionId = decodeURIComponent(deleteSessionMatch[1]!);
        const deleted = tempEnv.deleteHistorySession(sessionId);
        return noStoreJson({ ok: true, deleted });
      }
      const deleteSessionPostMatch = pathname.match(/^\/ui\/api\/temp-env\/sessions\/([^/]+)\/delete$/);
      if (deleteSessionPostMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const sessionId = decodeURIComponent(deleteSessionPostMatch[1]!);
        const deleted = tempEnv.deleteHistorySession(sessionId);
        return noStoreJson({ ok: true, deleted });
      }
      const closeMatch = pathname.match(/^\/ui\/api\/temp-env\/sessions\/([^/]+)\/close$/);
      if (closeMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const sessionId = decodeURIComponent(closeMatch[1]!);
        const session = await tempEnv.closeSession(sessionId, "ui");
        return noStoreJson({ ok: true, session });
      }
      const convertMatch = pathname.match(/^\/ui\/api\/temp-env\/sessions\/([^/]+)\/convert$/);
      if (convertMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const sessionId = decodeURIComponent(convertMatch[1]!);
        const body = (await req.json().catch(() => ({}))) as { name?: unknown; group?: unknown };
        const result = await tempEnv.convertToRegular(sessionId, {
          name: typeof body.name === "string" ? body.name : undefined,
          group: typeof body.group === "string" ? body.group : undefined,
          actor: "ui",
        });
        return noStoreJson({ ok: true, ...result });
      }
      const selfCheckMatch = pathname.match(/^\/ui\/api\/temp-env\/sessions\/([^/]+)\/self-check$/);
      if (selfCheckMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const sessionId = decodeURIComponent(selfCheckMatch[1]!);
        const session = await tempEnv.runSelfCheck(sessionId);
        return noStoreJson({ ok: true, session });
      }
      const liveSnapMatch = pathname.match(/^\/ui\/api\/temp-env\/sessions\/([^/]+)\/live\/snapshot$/);
      if (liveSnapMatch && req.method === "GET") {
        const sessionId = decodeURIComponent(liveSnapMatch[1]!);
        const handle = tempEnv.getRunningHandle(sessionId);
        if (!handle || handle.engine === "firefox" || !handle.ws?.startsWith("ws")) {
          return noStoreJson({ ok: false, error: "仅运行中的 Chromium 临时环境支持实时画面" }, 404);
        }
        tempEnv.touchSession(sessionId);
        const quality = Number(new URL(req.url).searchParams.get("quality") ?? 48);
        const snap = await captureLiveViewSnapshot(handle.ws, {
          quality: Number.isFinite(quality) ? quality : 48,
          signal: req.signal,
        });
        return noStoreJson({ ok: true, ...snap });
      }
      const liveStreamMatch = pathname.match(/^\/ui\/api\/temp-env\/sessions\/([^/]+)\/live\/stream$/);
      if (liveStreamMatch && req.method === "GET") {
        const sessionId = decodeURIComponent(liveStreamMatch[1]!);
        const handle = tempEnv.getRunningHandle(sessionId);
        if (!handle || handle.engine === "firefox" || !handle.ws?.startsWith("ws")) {
          return noStoreJson({ ok: false, error: "仅运行中的 Chromium 临时环境支持实时画面" }, 404);
        }
        tempEnv.touchSession(sessionId);
        const params = new URL(req.url).searchParams;
        const quality = Number(params.get("quality") ?? 72);
        const maxWidth = Number(params.get("maxWidth") ?? 1280);
        const maxHeight = Number(params.get("maxHeight") ?? 800);
        const encoder = new TextEncoder();
        const ac = new AbortController();
        req.signal.addEventListener("abort", () => ac.abort(), { once: true });
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            let closed = false;
            const emit = (event: string, data: unknown) => {
              if (closed) return;
              try {
                controller.enqueue(encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`));
              } catch {
                closed = true;
                ac.abort();
              }
            };
            const keepAlive = setInterval(() => {
              if (closed) return;
              tempEnv.touchSession(sessionId);
              try { controller.enqueue(encoder.encode(": ping\n\n")); } catch { closed = true; ac.abort(); }
            }, 15_000);
            void runLiveViewSession(handle.ws, {
              quality: Number.isFinite(quality) ? quality : 72,
              maxWidth: Number.isFinite(maxWidth) ? maxWidth : 1280,
              maxHeight: Number.isFinite(maxHeight) ? maxHeight : 800,
              signal: ac.signal,
              onFrame: (frame) => emit("frame", frame),
              onMeta: (meta) => emit("meta", meta),
              onStatus: (status) => emit("status", status),
            }).finally(() => {
              clearInterval(keepAlive);
              if (!closed) {
                closed = true;
                try { controller.close(); } catch {}
              }
            });
          },
          cancel() {
            ac.abort();
          },
        });
        return new Response(stream, {
          headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-store, no-cache",
            Connection: "keep-alive",
          },
        });
      }
      const liveActionMatch = pathname.match(/^\/ui\/api\/temp-env\/sessions\/([^/]+)\/live\/action$/);
      if (liveActionMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const sessionId = decodeURIComponent(liveActionMatch[1]!);
        const handle = tempEnv.getRunningHandle(sessionId);
        if (!handle || handle.engine === "firefox" || !handle.ws?.startsWith("ws")) {
          return noStoreJson({ ok: false, error: "仅运行中的 Chromium 临时环境支持画面直控" }, 404);
        }
        tempEnv.touchSession(sessionId);
        const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
        const action = typeof body.action === "string" ? body.action.trim() : "";
        if (!action) return noStoreJson({ ok: false, error: "action is required" }, 400);
        if (action === "bringToFront") {
          await bringTempWindowToFront(handle.ws);
          return noStoreJson({ ok: true });
        }
        await performLiveViewAction(handle.ws, {
          action: action as LiveViewActionInput["action"],
          x: typeof body.x === "number" ? body.x : undefined,
          y: typeof body.y === "number" ? body.y : undefined,
          deltaY: typeof body.deltaY === "number" ? body.deltaY : undefined,
          url: typeof body.url === "string" ? body.url : undefined,
        });
        return noStoreJson({ ok: true });
      }
      const clipboardMatch = pathname.match(/^\/ui\/api\/temp-env\/sessions\/([^/]+)\/clipboard$/);
      if (clipboardMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const sessionId = decodeURIComponent(clipboardMatch[1]!);
        const handle = tempEnv.getRunningHandle(sessionId);
        if (!handle || handle.engine === "firefox" || !handle.ws?.startsWith("ws")) {
          return noStoreJson({ ok: false, error: "仅运行中的 Chromium 临时环境支持剪贴板直输" }, 404);
        }
        tempEnv.touchSession(sessionId);
        const body = (await req.json().catch(() => ({}))) as { text?: unknown };
        const text = typeof body.text === "string" ? body.text : "";
        if (!text) return noStoreJson({ ok: false, error: "请输入要发送的文本" }, 400);
        const { resolved, usedSecretIds } = broker.resolveVaultHandles(text, { actor: "ui", sessionId });
        await insertTempClipboardText(handle.ws, resolved);
        return noStoreJson({ ok: true, usedSecretCount: usedSecretIds.length });
      }

      // ---- Temporary Environment One-Time Secrets (temp_env_secrets) ----
      if (pathname === "/ui/api/temp-env/secrets" && req.method === "GET") {
        const secrets = broker.listSecrets();
        const availableCount = secrets.filter((s) => s.status === "AVAILABLE").length;
        return noStoreJson({ ok: true, secrets, availableCount });
      }
      if (pathname === "/ui/api/temp-env/secrets" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const body = (await req.json()) as Record<string, unknown>;
        const secret = broker.createSecret({
          type: String(body.type ?? "cookie") as TempSecretType,
          label: typeof body.label === "string" ? body.label : undefined,
          scope: typeof body.scope === "string" ? body.scope : undefined,
          ownerTaskId: typeof body.ownerTaskId === "string" ? body.ownerTaskId : undefined,
          disposePolicy: (typeof body.disposePolicy === "string" ? body.disposePolicy : "after_success") as TempSecretPolicy,
          maxReads: typeof body.maxReads === "number" ? body.maxReads : 1,
          expiresInSeconds: typeof body.expiresInSeconds === "number" ? body.expiresInSeconds : 600,
          payload: body.payload,
          proxyType: typeof body.proxyType === "string" ? body.proxyType : undefined,
          fileName: typeof body.fileName === "string" ? body.fileName : undefined,
          actor: "ui",
          idempotencyKey: req.headers.get("Idempotency-Key") ?? undefined,
        });
        return noStoreJson({ ok: true, secret });
      }
      const injectMatch = pathname.match(/^\/ui\/api\/temp-env\/secrets\/([^/]+)\/inject$/);
      if (injectMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const secretId = decodeURIComponent(injectMatch[1]!);
        const body = (await req.json()) as { targetKind?: unknown; targetId?: unknown };
        const targetKind = body.targetKind === "main" ? "main" : body.targetKind === "ephemeral" ? "ephemeral" : null;
        const targetId = typeof body.targetId === "string" ? body.targetId.trim() : "";
        if (!targetKind || !targetId) {
          return noStoreJson({ ok: false, code: "INVALID_ARGUMENT", error: "targetKind and targetId are required" }, 400);
        }
        if (targetKind === "ephemeral") {
          await eph.injectTempSecret(targetId, secretId, "ui");
        } else {
          await eph.injectTempSecretIntoMainProfile(targetId, secretId, "ui");
        }
        return noStoreJson({ ok: true, secret: broker.getSecret(secretId) });
      }
      const disposeMatch = pathname.match(/^\/ui\/api\/temp-env\/secrets\/([^/]+)\/dispose$/);
      if (disposeMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const secretId = decodeURIComponent(disposeMatch[1]!);
        const res = broker.disposeSecret(secretId, "manual_dispose", {
          actor: "ui",
          idempotencyKey: req.headers.get("Idempotency-Key") ?? undefined,
        });
        return noStoreJson(res);
      }
      const auditMatch = pathname.match(/^\/ui\/api\/temp-env\/secrets\/([^/]+)\/audit$/);
      if (auditMatch && req.method === "GET") {
        const secretId = decodeURIComponent(auditMatch[1]!);
        return noStoreJson({ ok: true, events: broker.getAudit(secretId) });
      }
      const totpMatch = pathname.match(/^\/ui\/api\/temp-env\/secrets\/([^/]+)\/totp$/);
      if (totpMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const secretId = decodeURIComponent(totpMatch[1]!);
        const generated = broker.generateTotp(secretId, { actor: "ui" });
        return noStoreJson({ ok: true, ...generated });
      }
      const injectTempMatch = pathname.match(/^\/ui\/api\/temp-env\/secrets\/([^/]+)\/inject-temp$/);
      if (injectTempMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const secretId = decodeURIComponent(injectTempMatch[1]!);
        const body = (await req.json().catch(() => ({}))) as { sessionId?: unknown };
        const sessionId = typeof body.sessionId === "string" ? body.sessionId.trim() : "";
        if (!sessionId) {
          return noStoreJson({ ok: false, code: "INVALID_ARGUMENT", error: "请选择运行中的临时环境" }, 400);
        }
        const handle = tempEnv.getRunningHandle(sessionId);
        if (!handle) {
          return noStoreJson({ ok: false, code: "NOT_FOUND", error: "目标临时环境未在运行" }, 404);
        }
        const meta = broker.getSecret(secretId);
        if (!meta) {
          return noStoreJson({ ok: false, code: "NOT_FOUND", error: `Secret not found: ${secretId}` }, 404);
        }
        tempEnv.touchSession(sessionId);
        if (meta.type === "cookie") {
          const result = await broker.consumeForInjection(
            secretId,
            { targetKind: "ephemeral", targetId: sessionId },
            async (consumed) => {
              if (!consumed.cookies?.length) throw new Error("No valid cookies in secret");
              await handle.injectCookies(consumed.cookies);
            },
            { actor: "ui" },
          );
          return noStoreJson({ ok: true, secret: result.meta, burned: result.meta.status === "DISPOSED" });
        }
        if (handle.engine === "firefox" || !handle.ws?.startsWith("ws")) {
          return noStoreJson({ ok: false, error: "仅运行中的 Chromium 临时环境支持凭据直输" }, 400);
        }
        const injected = broker.consumeForTextInjection(secretId, sessionId, "ui");
        await insertTempClipboardText(handle.ws, injected.value);
        return noStoreJson({ ok: true, secret: injected.meta, burned: injected.burned });
      }

      // ---- Temporary Environment Split-Tunneling Proxy Pool (M2) ----
      const proxyPool = tempEnv.proxyPool;
      if (pathname === "/ui/api/temp-env/proxy-pool" && req.method === "GET") {
        return noStoreJson({
          ok: true,
          entries: proxyPool.listEntries(),
          config: proxyPool.getConfig(),
          stats: proxyPool.getStats(),
        });
      }
      if (pathname === "/ui/api/temp-env/proxy-pool/entries" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
        const entry = proxyPool.addEntry({
          raw: typeof body.raw === "string" ? body.raw : undefined,
          label: typeof body.label === "string" ? body.label : undefined,
          type: typeof body.type === "string" ? body.type : undefined,
          host: typeof body.host === "string" ? body.host : undefined,
          port: typeof body.port === "string" || typeof body.port === "number" ? body.port : undefined,
          user: typeof body.user === "string" ? body.user : undefined,
          pass: typeof body.pass === "string" ? body.pass : undefined,
        });
        return noStoreJson({ ok: true, entry });
      }
      if (pathname === "/ui/api/temp-env/proxy-pool/import-saved" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const body = (await req.json().catch(() => ({}))) as { ids?: unknown };
        const ids = Array.isArray(body.ids) ? body.ids.map(String).filter(Boolean) : undefined;
        const result = proxyPool.importFromSavedProxies(ids);
        return noStoreJson({ ok: true, ...result });
      }
      if (pathname === "/ui/api/temp-env/proxy-pool/check-all" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const entries = await proxyPool.checkAllEntries();
        return noStoreJson({ ok: true, entries });
      }
      if (pathname === "/ui/api/temp-env/proxy-pool/config" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
        const config = proxyPool.updateConfig({
          strategy: body.strategy === "round_robin" || body.strategy === "lowest_latency" || body.strategy === "random"
            ? body.strategy
            : undefined,
          split: body.split && typeof body.split === "object" ? (body.split as any) : undefined,
        });
        return noStoreJson({ ok: true, config });
      }
      if (pathname === "/ui/api/temp-env/proxy-pool/stats/reset" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const stats = proxyPool.resetStats();
        return noStoreJson({ ok: true, stats });
      }
      const ppToggleMatch = pathname.match(/^\/ui\/api\/temp-env\/proxy-pool\/entries\/([^/]+)\/toggle$/);
      if (ppToggleMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const id = decodeURIComponent(ppToggleMatch[1]!);
        const body = (await req.json().catch(() => ({}))) as { enabled?: unknown };
        const entry = proxyPool.toggleEntry(id, body.enabled === true);
        return noStoreJson({ ok: true, entry });
      }
      const ppCheckMatch = pathname.match(/^\/ui\/api\/temp-env\/proxy-pool\/entries\/([^/]+)\/check$/);
      if (ppCheckMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const id = decodeURIComponent(ppCheckMatch[1]!);
        const entry = await proxyPool.checkEntry(id);
        return noStoreJson({ ok: true, entry });
      }
      const ppDeletePostMatch = pathname.match(/^\/ui\/api\/temp-env\/proxy-pool\/entries\/([^/]+)\/delete$/);
      if (ppDeletePostMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const id = decodeURIComponent(ppDeletePostMatch[1]!);
        const deleted = proxyPool.removeEntry(id);
        return noStoreJson({ ok: true, deleted });
      }
      const ppDeleteMatch = pathname.match(/^\/ui\/api\/temp-env\/proxy-pool\/entries\/([^/]+)$/);
      if (ppDeleteMatch && req.method === "DELETE") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const id = decodeURIComponent(ppDeleteMatch[1]!);
        const deleted = proxyPool.removeEntry(id);
        return noStoreJson({ ok: true, deleted });
      }

      // ---- Temporary Environment Test Mailbox (M3) ----
      const mailbox = tempEnv.mailbox;
      if (pathname === "/ui/api/temp-env/mailbox" && req.method === "GET") {
        return noStoreJson({
          ok: true,
          accounts: mailbox.listAccounts(),
          aliases: mailbox.listAliases(),
        });
      }
      if (pathname === "/ui/api/temp-env/mailbox/accounts" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
        const account = mailbox.addAccount({
          label: typeof body.label === "string" ? body.label : undefined,
          engine: body.engine === "imap" || body.engine === "ms_graph" ? body.engine : "cloudflare",
          domain: typeof body.domain === "string" ? body.domain : undefined,
          address: typeof body.address === "string" ? body.address : undefined,
          apiBaseUrl: typeof body.apiBaseUrl === "string" ? body.apiBaseUrl : undefined,
          apiToken: typeof body.apiToken === "string" ? body.apiToken : undefined,
          imapHost: typeof body.imapHost === "string" ? body.imapHost : undefined,
          imapPort: typeof body.imapPort === "number" || typeof body.imapPort === "string" ? Number(body.imapPort) : undefined,
          imapTls: typeof body.imapTls === "boolean" ? body.imapTls : undefined,
          username: typeof body.username === "string" ? body.username : undefined,
          password: typeof body.password === "string" ? body.password : undefined,
          clientId: typeof body.clientId === "string" ? body.clientId : undefined,
          clientSecret: typeof body.clientSecret === "string" ? body.clientSecret : undefined,
          tenantId: typeof body.tenantId === "string" ? body.tenantId : undefined,
          refreshToken: typeof body.refreshToken === "string" ? body.refreshToken : undefined,
          accessToken: typeof body.accessToken === "string" ? body.accessToken : undefined,
        });
        return noStoreJson({ ok: true, account });
      }
      const mbTestMatch = pathname.match(/^\/ui\/api\/temp-env\/mailbox\/accounts\/([^/]+)\/test$/);
      if (mbTestMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const id = decodeURIComponent(mbTestMatch[1]!);
        const result = await mailbox.testAccount(id);
        return noStoreJson(result);
      }
      const mbAccDelPostMatch = pathname.match(/^\/ui\/api\/temp-env\/mailbox\/accounts\/([^/]+)\/delete$/);
      if (mbAccDelPostMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const id = decodeURIComponent(mbAccDelPostMatch[1]!);
        return noStoreJson({ ok: true, deleted: mailbox.removeAccount(id) });
      }
      const mbAccDelMatch = pathname.match(/^\/ui\/api\/temp-env\/mailbox\/accounts\/([^/]+)$/);
      if (mbAccDelMatch && req.method === "DELETE") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const id = decodeURIComponent(mbAccDelMatch[1]!);
        return noStoreJson({ ok: true, deleted: mailbox.removeAccount(id) });
      }
      if (pathname === "/ui/api/temp-env/mailbox/aliases" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
        const alias = mailbox.generateAlias({
          accountId: String(body.accountId ?? ""),
          prefix: typeof body.prefix === "string" ? body.prefix : undefined,
          site: typeof body.site === "string" ? body.site : undefined,
          note: typeof body.note === "string" ? body.note : undefined,
          customAddress: typeof body.customAddress === "string" ? body.customAddress : undefined,
        });
        return noStoreJson({ ok: true, alias });
      }
      const mbMarkSiteMatch = pathname.match(/^\/ui\/api\/temp-env\/mailbox\/aliases\/([^/]+)\/mark-site$/);
      if (mbMarkSiteMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const id = decodeURIComponent(mbMarkSiteMatch[1]!);
        const body = (await req.json().catch(() => ({}))) as { site?: unknown };
        const alias = mailbox.markAliasSiteUsed(id, String(body.site ?? ""));
        return noStoreJson({ ok: true, alias });
      }
      const mbAliasDelPostMatch = pathname.match(/^\/ui\/api\/temp-env\/mailbox\/aliases\/([^/]+)\/delete$/);
      if (mbAliasDelPostMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const id = decodeURIComponent(mbAliasDelPostMatch[1]!);
        return noStoreJson({ ok: true, deleted: mailbox.removeAlias(id) });
      }
      const mbAliasDelMatch = pathname.match(/^\/ui\/api\/temp-env\/mailbox\/aliases\/([^/]+)$/);
      if (mbAliasDelMatch && req.method === "DELETE") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const id = decodeURIComponent(mbAliasDelMatch[1]!);
        return noStoreJson({ ok: true, deleted: mailbox.removeAlias(id) });
      }
      if (pathname === "/ui/api/temp-env/mailbox/site-check" && req.method === "GET") {
        const site = new URL(req.url).searchParams.get("site") ?? "";
        return noStoreJson({ ok: true, ...mailbox.checkSiteUsage(site) });
      }
      if (pathname === "/ui/api/temp-env/mailbox/messages" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
        const messages = await mailbox.fetchMessages({
          accountId: String(body.accountId ?? ""),
          aliasAddress: typeof body.aliasAddress === "string" ? body.aliasAddress : undefined,
          limit: typeof body.limit === "number" ? body.limit : undefined,
        });
        return noStoreJson({ ok: true, messages });
      }

      // ---- Temporary Environment Network Capture & Reverse Engineering (M3) ----
      const capture = tempEnv.capture;
      const redactCapture = (s: string) => broker.redactOutboundText(s);
      if (pathname === "/ui/api/temp-env/capture/statuses" && req.method === "GET") {
        return noStoreJson({ ok: true, statuses: capture.listStatuses() });
      }
      const capStartMatch = pathname.match(/^\/ui\/api\/temp-env\/capture\/([^/]+)\/start$/);
      if (capStartMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const sid = decodeURIComponent(capStartMatch[1]!);
        const sess = tempEnv.getSession(sid);
        const handle = tempEnv.getRunningHandle(sid);
        if (!sess || !handle || sess.status !== "RUNNING") {
          return noStoreJson({ ok: false, error: "目标临时环境未在运行" }, 409);
        }
        if (handle.engine === "firefox" || !handle.ws?.startsWith("ws")) {
          return noStoreJson({ ok: false, error: "仅运行中的 Chromium 临时环境支持 CDP 抓包逆向" }, 400);
        }
        const status = await capture.startCapture(sid, handle.ws, sess.name);
        return noStoreJson({ ok: true, status });
      }
      const capStopMatch = pathname.match(/^\/ui\/api\/temp-env\/capture\/([^/]+)\/stop$/);
      if (capStopMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const sid = decodeURIComponent(capStopMatch[1]!);
        return noStoreJson({ ok: true, status: capture.stopCapture(sid) });
      }
      const capClearMatch = pathname.match(/^\/ui\/api\/temp-env\/capture\/([^/]+)\/clear$/);
      if (capClearMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const sid = decodeURIComponent(capClearMatch[1]!);
        return noStoreJson({ ok: true, status: capture.clearCapture(sid) });
      }
      const capEntriesMatch = pathname.match(/^\/ui\/api\/temp-env\/capture\/([^/]+)\/entries$/);
      if (capEntriesMatch && req.method === "GET") {
        const sid = decodeURIComponent(capEntriesMatch[1]!);
        const sp = new URL(req.url).searchParams;
        const entries = capture.listEntries(sid, {
          search: sp.get("search") ?? undefined,
          resourceType: sp.get("type") ?? undefined,
          method: sp.get("method") ?? undefined,
          limit: sp.get("limit") ? Number(sp.get("limit")) : undefined,
        });
        return noStoreJson({ ok: true, status: capture.getStatus(sid), entries });
      }
      const capReplayMatch = pathname.match(/^\/ui\/api\/temp-env\/capture\/([^/]+)\/replay$/);
      if (capReplayMatch && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const sid = decodeURIComponent(capReplayMatch[1]!);
        const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
        const format = body.format === "fetch" || body.format === "python" ? body.format : "curl";
        const maskSecrets = body.maskSecrets !== false;
        const code = capture.generateReplay(sid, String(body.entryId ?? ""), format, {
          maskSecrets,
          redactFn: redactCapture,
        });
        return noStoreJson({ ok: true, format, code });
      }
      const capHarMatch = pathname.match(/^\/ui\/api\/temp-env\/capture\/([^/]+)\/export\/har$/);
      if (capHarMatch && req.method === "GET") {
        const sid = decodeURIComponent(capHarMatch[1]!);
        const maskSecrets = new URL(req.url).searchParams.get("mask") !== "0";
        const har = capture.exportHar(sid, { maskSecrets, redactFn: redactCapture });
        return new Response(JSON.stringify(har, null, 2), {
          headers: {
            "Content-Type": "application/json; charset=utf-8",
            "Content-Disposition": `attachment; filename="mlionix-capture-${sid}.har"`,
            "Cache-Control": "no-store",
          },
        });
      }
      const capMdMatch = pathname.match(/^\/ui\/api\/temp-env\/capture\/([^/]+)\/export\/markdown$/);
      if (capMdMatch && req.method === "GET") {
        const sid = decodeURIComponent(capMdMatch[1]!);
        const maskSecrets = new URL(req.url).searchParams.get("mask") !== "0";
        const md = capture.exportMarkdown(sid, { maskSecrets, redactFn: redactCapture });
        return new Response(md, {
          headers: {
            "Content-Type": "text/markdown; charset=utf-8",
            "Content-Disposition": `attachment; filename="mlionix-capture-${sid}.md"`,
            "Cache-Control": "no-store",
          },
        });
      }
    } catch (error) {
      const status =
        error instanceof TempEnvError || error instanceof EphemeralManagerError || error instanceof TempSecretBrokerError
          ? error.httpStatus
          : 400;
      const code =
        error instanceof TempEnvError || error instanceof EphemeralManagerError || error instanceof TempSecretBrokerError
          ? error.errorClass
          : "INTERNAL_ERROR";
      return noStoreJson({ ok: false, code, error: broker.redactOutboundText(msg(error)) }, status);
    }
    return noStoreJson({ ok: false, error: `unknown temp-env route: ${pathname}` }, 404);
  }

  // ---- Developer & AI Agent Governance (/ui/api/dev/*) ----
  if (pathname === "/ui/api/dev" || pathname.startsWith("/ui/api/dev/")) {
    const tokenFilePath = options.paths ? join(options.paths.root, ".mlionix-local-token") : undefined;
    const gov = options.governance ?? getOrCreateDevGovernance(store, { tokenFilePath });
    const authErr = rejectUnauthenticatedSensitiveUi(req, options, gov);
    if (authErr) return authErr;
    const reqOriginUrl = new URL(req.url);
    const livePort = Number(reqOriginUrl.port || process.env.MLIONIX_DASHBOARD_PORT || gov.getPort() || 50400) || 50400;
    gov.setRuntimeInfo({ port: livePort });
    const cliBinDir = process.env.LOCALAPPDATA
      ? join(process.env.LOCALAPPDATA, "MlioNix", "bin")
      : "";
    const cliShimPath = cliBinDir ? join(cliBinDir, "mlionix-cli.cmd") : "";
    const checkCliInPath = (): boolean => {
      if (!cliBinDir) return false;
      const curPath = (process.env.PATH || "").toLowerCase();
      return curPath.includes(cliBinDir.toLowerCase());
    };

    try {
      if (pathname === "/ui/api/dev/overview" && req.method === "GET") {
        const baseUrl = gov.getBaseUrl();
        return noStoreJson({
          ok: true,
          version: MLIONIX_VERSION,
          baseUrl,
          auth: gov.getAuthStatus(),
          rateLimits: Object.values(RATE_LIMIT_BUCKETS),
          mcpPolicy: gov.getMcpPolicy(),
          helperPath: gov.getHelperPath(),
          cliShim: {
            supported: process.platform === "win32" && Boolean(cliShimPath),
            path: cliShimPath,
            binDir: cliBinDir,
            installed: Boolean(cliShimPath && existsSync(cliShimPath)),
            inPath: checkCliInPath(),
          },
          clients: gov.buildClientConfigs(),
          skills: gov.buildSkillBundles(baseUrl),
          installPrompt: gov.buildInstallPrompt(baseUrl),
          quickstart: gov.buildQuickstartSnippets(baseUrl),
          openApiSpec: gov.buildOpenApiSpec(baseUrl),
          llmsTxt: gov.buildLlmsTxt(baseUrl),
          llmsFullTxt: gov.buildLlmsFullTxt(baseUrl),
          audit: gov.listAudit({ limit: 40 }),
        });
      }
      if (pathname === "/ui/api/dev/token/reveal" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const token = gov.revealToken("ui");
        return noStoreJson({ ok: true, token });
      }
      if (pathname === "/ui/api/dev/token/rotate" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const rotated = gov.rotateToken("ui");
        return noStoreJson({ ok: true, token: rotated.token, auth: rotated.status });
      }
      if (pathname === "/ui/api/dev/token/revoke" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const auth = gov.revokeToken("ui");
        return noStoreJson({ ok: true, auth });
      }
      if (pathname === "/ui/api/dev/auth-mode" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const body = (await req.json()) as { legacyCompatNoAuth?: unknown };
        const auth = gov.setLegacyCompatNoAuth(body.legacyCompatNoAuth === true, "ui");
        return noStoreJson({ ok: true, auth });
      }
      if (pathname === "/ui/api/dev/mcp-policy" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const body = (await req.json()) as Record<string, unknown>;
        const mcpPolicy = gov.updateMcpPolicy(
          {
            ...(typeof body.lifecycle === "boolean" ? { lifecycle: body.lifecycle } : {}),
            ...(typeof body.pageActions === "boolean" ? { pageActions: body.pageActions } : {}),
            ...(typeof body.highRisk === "boolean" ? { highRisk: body.highRisk } : {}),
            ...(typeof body.allowCookieExportApi === "boolean" ? { allowCookieExportApi: body.allowCookieExportApi } : {}),
          },
          "ui",
        );
        return noStoreJson({ ok: true, mcpPolicy });
      }
      if (pathname === "/ui/api/dev/client-init" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const body = (await req.json()) as { target?: unknown; dryRun?: unknown };
        const target = typeof body.target === "string" ? body.target.trim() : "all";
        const dryRun = body.dryRun !== false;
        const clients: SetupClient[] = target === "all"
          ? ALL_SETUP_CLIENTS
          : ALL_SETUP_CLIENTS.includes(target as SetupClient)
            ? [target as SetupClient]
            : [];
        if (clients.length === 0) {
          return noStoreJson({ ok: false, error: `unsupported client target: ${target}` }, 400);
        }
        const result = await configureClients({
          helper: gov.getHelperPath(),
          clients,
          dryRun,
        });
        gov.recordAudit({
          source: "cli",
          actor: "ui",
          action: dryRun ? "client_init.dry_run" : "client_init.write",
          resource: target,
          status: result.clients.some((c) => c.status === "failed") ? "error" : "ok",
          detail: { dryRun, count: result.clients.length },
        });
        return noStoreJson({ ok: true, result });
      }
      if (pathname === "/ui/api/dev/cli-shim" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        if (process.platform !== "win32" || !cliBinDir || !cliShimPath) {
          return noStoreJson({ ok: false, error: "mlionix-cli shim installer is currently supported on Windows" }, 400);
        }
        mkdirSync(cliBinDir, { recursive: true });
        writeFileSync(cliShimPath, `@echo off\r\n"${gov.getHelperPath()}" %*\r\n`, "utf8");
        let pathUpdated = false;
        try {
          const psScript = [
            `$dir = ${JSON.stringify(cliBinDir)}`,
            `$cur = [Environment]::GetEnvironmentVariable("Path", "User")`,
            `if (-not $cur) { $cur = "" }`,
            `$parts = $cur -split ";" | Where-Object { $_ -and $_.Trim() -ne "" }`,
            `if ($parts -notcontains $dir) {`,
            `  $next = ($parts + $dir) -join ";"`,
            `  [Environment]::SetEnvironmentVariable("Path", $next, "User")`,
            `  Write-Output "ADDED"`,
            `} else {`,
            `  Write-Output "EXISTS"`,
            `}`,
          ].join("\n");
          const out = Bun.spawnSync(["powershell", "-NoProfile", "-Command", psScript]);
          pathUpdated = out.stdout.toString("utf8").includes("ADDED") || out.stdout.toString("utf8").includes("EXISTS");
          if (!process.env.PATH?.toLowerCase().includes(cliBinDir.toLowerCase())) {
            process.env.PATH = `${cliBinDir};${process.env.PATH || ""}`;
          }
        } catch {}
        gov.recordAudit({
          source: "cli",
          actor: "ui",
          action: "cli.register_shim",
          resource: cliShimPath,
          status: "ok",
          detail: { pathUpdated },
        });
        return noStoreJson({
          ok: true,
          shimPath: cliShimPath,
          binDir: cliBinDir,
          installed: true,
          inPath: true,
          pathUpdated,
        });
      }
      if (pathname === "/ui/api/dev/audit" && req.method === "GET") {
        const urlObj = new URL(req.url);
        const source = urlObj.searchParams.get("source") ?? "all";
        const limit = Number(urlObj.searchParams.get("limit") ?? 50) || 50;
        return noStoreJson({ ok: true, events: gov.listAudit({ source, limit }) });
      }
      if (pathname === "/ui/api/dev/audit/export" && req.method === "GET") {
        const urlObj = new URL(req.url);
        const source = urlObj.searchParams.get("source") ?? "all";
        const sinceMs = Number(urlObj.searchParams.get("sinceMs") ?? 0) || 0;
        const limit = Math.min(500, Math.max(1, Number(urlObj.searchParams.get("limit") ?? 200) || 200));
        let events = gov.listAudit({ source, limit });
        if (sinceMs > 0) events = events.filter((ev) => ev.createdAt >= sinceMs);
        const csv = buildRedactedAuditCsv(events);
        return new Response(csv, {
          status: 200,
          headers: {
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": 'attachment; filename="mlionix-audit-redacted.csv"',
            "Cache-Control": "no-store",
          },
        });
      }
      if (pathname === "/ui/api/dev/webhooks" && req.method === "GET") {
        const wh = getOrCreateWebhookDispatcher(store, gov);
        return noStoreJson({ ok: true, webhooks: wh.list(), allowlist: wh.getAllowlist() });
      }
      if (pathname === "/ui/api/dev/webhooks" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const body = (await req.json()) as { name: string; url: string; enabled?: boolean; events?: WebhookEventType[]; secret?: string };
        const wh = getOrCreateWebhookDispatcher(store, gov);
        return noStoreJson({ ok: true, webhook: wh.create(body) }, 201);
      }
      if (pathname === "/ui/api/dev/webhooks/allowlist" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const body = (await req.json()) as { domains?: string[] };
        const wh = getOrCreateWebhookDispatcher(store, gov);
        return noStoreJson({ ok: true, allowlist: wh.setAllowlist(Array.isArray(body.domains) ? body.domains : []) });
      }
      const whMatch = pathname.match(/^\/ui\/api\/dev\/webhooks\/([^/]+?)(?:\/(test))?$/);
      if (whMatch) {
        const whId = decodeURIComponent(whMatch[1]!);
        const whAction = whMatch[2];
        const wh = getOrCreateWebhookDispatcher(store, gov);
        if (!whAction && req.method === "DELETE") {
          const rejected = rejectUntrustedJsonMutation(req);
          if (rejected) return rejected;
          return noStoreJson({ ok: true, ...wh.remove(whId) });
        }
        if (whAction === "test" && req.method === "POST") {
          const rejected = rejectUntrustedJsonMutation(req);
          if (rejected) return rejected;
          const result = await wh.sendTest(whId);
          return noStoreJson({ ok: result.ok, result });
        }
      }
      if (pathname === "/ui/api/dev/probe" && req.method === "GET") {
        const t0 = Date.now();
        const auth = gov.getAuthStatus();
        const reg = getOrCreateMcpRegistry(store, gov);
        const servers = reg.list();
        const helperPath = gov.getHelperPath();
        return noStoreJson({
          ok: true,
          version: MLIONIX_VERSION,
          port: livePort,
          baseUrl: gov.getBaseUrl(),
          authMode: auth.legacyCompatNoAuth ? "legacy_no_auth" : auth.revoked ? "revoked" : "token_required",
          tokenConfigured: auth.hasToken,
          helperPath,
          helperReady: Boolean(helperPath && existsSync(helperPath)),
          cliInstalled: Boolean(cliShimPath && existsSync(cliShimPath)),
          externalMcpCount: servers.length,
          runningMcpCount: servers.filter((s) => s.status === "running").length,
          docsSync: (() => {
            try {
              const mp = join(process.cwd(), "docs", "public", "manifest.json");
              if (!existsSync(mp)) return { synced: false, openapiPathCount: 0, mcpToolCount: 0 };
              const mf = JSON.parse(readFileSync(mp, "utf8")) as {
                productVersion?: string;
                docsSync?: { openapiPathCount?: number; mcpToolCount?: number };
              };
              return {
                synced: Boolean(mf.docsSync?.openapiPathCount),
                manifestVersion: mf.productVersion ?? MLIONIX_VERSION,
                openapiPathCount: mf.docsSync?.openapiPathCount ?? 0,
                mcpToolCount: mf.docsSync?.mcpToolCount ?? 0,
              };
            } catch {
              return { synced: false, openapiPathCount: 0, mcpToolCount: 0 };
            }
          })(),
          latencyMs: Math.max(0, Date.now() - t0),
          checkedAt: Date.now(),
        });
      }
      if (pathname === "/ui/api/dev/mcp-servers" && req.method === "GET") {
        const reg = getOrCreateMcpRegistry(store, gov);
        return noStoreJson({ ok: true, servers: reg.list() });
      }
      if (pathname === "/ui/api/dev/mcp-servers" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const body = (await req.json()) as McpServerInput;
        const reg = getOrCreateMcpRegistry(store, gov);
        const server = reg.create(body);
        return noStoreJson({ ok: true, server }, 201);
      }
      if (pathname === "/ui/api/dev/mcp-servers/export" && req.method === "GET") {
        const reg = getOrCreateMcpRegistry(store, gov);
        return noStoreJson({ ok: true, ...reg.exportJson() });
      }
      if (pathname === "/ui/api/dev/mcp-servers/import" && req.method === "POST") {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const body = await req.json();
        const reg = getOrCreateMcpRegistry(store, gov);
        const result = reg.importJson(body);
        return noStoreJson({ ok: true, ...result });
      }
      const mcpMatch = pathname.match(/^\/ui\/api\/dev\/mcp-servers\/([^/]+?)(?:\/(start|stop|restart|validate|tools))?$/);
      if (mcpMatch) {
        const serverId = decodeURIComponent(mcpMatch[1]!);
        const action = mcpMatch[2];
        const reg = getOrCreateMcpRegistry(store, gov);
        if (!action && req.method === "GET") {
          return noStoreJson({ ok: true, server: reg.get(serverId) });
        }
        if (!action && req.method === "PATCH") {
          const rejected = rejectUntrustedJsonMutation(req);
          if (rejected) return rejected;
          const body = (await req.json()) as Partial<McpServerInput>;
          return noStoreJson({ ok: true, server: reg.update(serverId, body) });
        }
        if (!action && req.method === "DELETE") {
          const rejected = rejectUntrustedJsonMutation(req);
          if (rejected) return rejected;
          return noStoreJson({ ok: true, ...reg.remove(serverId) });
        }
        if (action === "tools" && req.method === "GET") {
          return noStoreJson({ ok: true, tools: reg.listTools(serverId) });
        }
        if (action === "validate" && req.method === "POST") {
          const rejected = rejectUntrustedJsonMutation(req);
          if (rejected) return rejected;
          return noStoreJson({ ok: true, validation: reg.validate(serverId) });
        }
        if (action === "start" && req.method === "POST") {
          const rejected = rejectUntrustedJsonMutation(req);
          if (rejected) return rejected;
          const server = await reg.start(serverId);
          return noStoreJson({ ok: true, server });
        }
        if (action === "stop" && req.method === "POST") {
          const rejected = rejectUntrustedJsonMutation(req);
          if (rejected) return rejected;
          return noStoreJson({ ok: true, server: reg.stop(serverId) });
        }
        if (action === "restart" && req.method === "POST") {
          const rejected = rejectUntrustedJsonMutation(req);
          if (rejected) return rejected;
          const server = await reg.restart(serverId);
          return noStoreJson({ ok: true, server });
        }
      }
      return noStoreJson({ ok: false, error: `unknown dev route: ${pathname}` }, 404);
    } catch (error) {
      return noStoreJson({ ok: false, error: redactErrorMessage(error) }, 400);
    }
  }

  if (pathname === "/ui/api/profiles/batch-proxy" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    if (remote) return noStoreJson({ ok: false, error: "remote mode: update via the hub" }, 400);
    try {
      const body = (await req.json()) as {
        assignments?: Array<{ id?: unknown; proxy?: unknown; proxyType?: unknown; ipChannel?: unknown }>;
      };
      const assignments = Array.isArray(body.assignments) ? body.assignments : [];
      if (!assignments.length) return noStoreJson({ ok: false, error: "no profile assignments provided" }, 400);
      let updated = 0;
      const errors: Array<{ id: string; error: string }> = [];

      const proxyKeyOf = (px: { type?: string; host?: string; port?: string | number; user?: string; pass?: string } | null | undefined) =>
        px?.host ? JSON.stringify([px.type ?? "http", px.host, String(px.port ?? ""), px.user ?? "", px.pass ?? ""]) : "";

      if (options.cloudBrowser) {
        let nextIdx = 0;
        const concurrency = Math.min(6, assignments.length);
        await Promise.all(Array.from({ length: concurrency }, async () => {
          while (nextIdx < assignments.length) {
            const item = assignments[nextIdx++]!;
            const id = String(item.id ?? "");
            if (!isSafeProfileId(id)) {
              errors.push({ id, error: PROFILE_ID_ERROR });
              continue;
            }
            const rawProxy = String(item.proxy ?? "").trim();
            const rawType = String(item.proxyType ?? "http");
            const set: Record<string, unknown> = { proxy: rawProxy, proxyType: rawType };
            try {
              if (options.cloudBrowser!.canEditLive?.(id) === true) {
                const live = store.getProfile(id);
                if (!live) { errors.push({ id, error: "no such profile" }); continue; }
                const changed = applyEdits(live, set) && !live.timezoneManual;
                if (changed && live.proxy) {
                  const location = await lookupProxyExitLocation(live.proxy, { fetchFn: options.timezoneFetch, waitMs: 6_000 }).catch(() => null);
                  if (location) live.timezone = location.timezone;
                  syncFirefoxTimezone(live);
                } else if (changed) {
                  live.timezone = "";
                  syncFirefoxTimezone(live);
                }
                await options.cloudBrowser!.commitLiveEdit?.(live);
                if (item.ipChannel !== undefined) setProfileIpChannelOverride(store, id, item.ipChannel);
                updated++;
                continue;
              }
              if (!options.cloudConnection) {
                errors.push({ id, error: "MlioNix Cloud connection is unavailable" });
                continue;
              }
              const editor = new CloudProfileEditor(options.cloudConnection.client, store, options.timezoneFetch);
              const expectedVersion = await editor.closedProfileVersion(id);
              await editor.save(id, expectedVersion, set);
              if (item.ipChannel !== undefined) setProfileIpChannelOverride(store, id, item.ipChannel);
              updated++;
            } catch (err) {
              errors.push({ id, error: msg(err) });
            }
          }
        }));
      } else {
        // Local mode: persist every proxy assignment immediately (< 50ms even for 100+ profiles),
        // then backfill exit-IP timezones asynchronously in a deduplicated parallel pool.
        const pendingTzByProxy = new Map<string, { proxy: NonNullable<Profile["proxy"]>; ids: string[] }>();

        for (const item of assignments) {
          const id = String(item.id ?? "");
          if (!isSafeProfileId(id)) {
            errors.push({ id, error: PROFILE_ID_ERROR });
            continue;
          }
          const rawProxy = String(item.proxy ?? "").trim();
          const rawType = String(item.proxyType ?? "http");
          const set: Record<string, unknown> = { proxy: rawProxy, proxyType: rawType };
          try {
            const p = store.getProfile(id);
            if (!p) { errors.push({ id, error: "no such profile" }); continue; }
            const changed = applyEdits(p, set);
            if (changed && !p.timezoneManual) {
              if (p.proxy) {
                const key = proxyKeyOf(p.proxy);
                if (key) {
                  const bucket = pendingTzByProxy.get(key);
                  if (bucket) bucket.ids.push(id);
                  else pendingTzByProxy.set(key, { proxy: { ...p.proxy }, ids: [id] });
                }
              } else {
                p.timezone = "";
                syncFirefoxTimezone(p);
              }
            }
            store.upsertProfile(p);
            if (item.ipChannel !== undefined) setProfileIpChannelOverride(store, id, item.ipChannel);
            updated++;
          } catch (err) {
            errors.push({ id, error: msg(err) });
          }
        }

        if (pendingTzByProxy.size > 0) {
          const jobs = [...pendingTzByProxy.entries()];
          void (async () => {
            let idx = 0;
            const workers = Math.min(12, jobs.length);
            await Promise.all(Array.from({ length: workers }, async () => {
              while (idx < jobs.length) {
                const [key, job] = jobs[idx++]!;
                const location = await lookupProxyExitLocation(job.proxy, {
                  fetchFn: options.timezoneFetch,
                  waitMs: 6_000,
                }).catch(() => null);
                if (!location?.timezone) continue;
                for (const id of job.ids) {
                  try {
                    const latest = store.getProfile(id);
                    if (!latest || latest.timezoneManual) continue;
                    if (proxyKeyOf(latest.proxy) !== key) continue;
                    if (latest.timezone === location.timezone) continue;
                    latest.timezone = location.timezone;
                    syncFirefoxTimezone(latest);
                    store.upsertProfile(latest);
                  } catch {
                    // Store may already be closed during shutdown/tests; ignore safely.
                  }
                }
              }
            }));
          })().catch(() => {});
        }
      }
      return noStoreJson({ ok: errors.length === 0, updated, errors });
    } catch (error) {
      return noStoreJson({ ok: false, error: msg(error) }, 400);
    }
  }

  if (pathname === "/ui/api/profiles/batch-update" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    if (remote) return noStoreJson({ ok: false, error: "remote mode: update via the hub" }, 400);
    if (options.cloudBrowser) {
      return noStoreJson({ ok: false, error: "Batch edit is only available in local mode" }, 400);
    }
    try {
      const body = (await req.json()) as {
        ids?: unknown;
        action?: Record<string, unknown>;
      };
      const rawIds = Array.isArray(body.ids) ? body.ids.map(String) : [];
      const action = body.action;
      if (!action || typeof action !== "object") {
        return noStoreJson({ ok: false, error: "missing batch update action" }, 400);
      }
      const kind = String(action.kind ?? "");
      const resolveTargets = (scopeAll = false): Profile[] => {
        if (scopeAll) return store.listProfiles();
        const out: Profile[] = [];
        for (const id of rawIds) {
          if (!isSafeProfileId(id)) continue;
          const p = store.getProfile(id);
          if (p) out.push(p);
        }
        return out;
      };

      const toPersonaOs = (raw: unknown): "windows" | "macos" | "linux" => {
        const parsed = parseStrictPlatformOs(raw);
        if (parsed === "windows" || parsed === "macos" || parsed === "linux") return parsed;
        return hostPlatformOs();
      };

      if (kind === "kernel") {
        const targets = resolveTargets(false);
        if (!targets.length) return noStoreJson({ ok: false, error: "no profiles selected" }, 400);
        const engine = action.engine === "firefox" ? "firefox" : "chromium";
        const runtimeRaw = typeof action.chromiumRuntime === "string" ? action.chromiumRuntime.trim() : "";
        const chromiumRuntime = engine === "chromium" && runtimeRaw === "mlionix" ? ("mlionix" as const) : undefined;
        const versionRaw = typeof action.chromiumVersion === "string" ? action.chromiumVersion.trim() : "";
        const resolvedKernel = chromiumRuntime === "mlionix"
          ? resolveChromiumKernel(store, launcher.getChromiumRuntimeRoot(), versionRaw)
          : null;
        let updated = 0;
        const errors: Array<{ id: string; error: string }> = [];
        for (const p of targets) {
          try {
            if (engine === "firefox") {
              const os = toPersonaOs(p.platformOs);
              const ff = createFirefoxProfileConfig(p.screenWidth, p.screenHeight, os, p.fingerprintSeed);
              const ffUa = typeof ff.config["navigator.userAgent"] === "string" ? ff.config["navigator.userAgent"] : "";
              const temp: Profile = { ...p, engine: "firefox", firefox: ff, platformOs: os, ua: ffUa };
              syncFirefoxTimezone(temp);
              store.setProfileKernel(p.id, { engine: "firefox", firefox: temp.firefox, ua: temp.ua });
            } else if (chromiumRuntime === "mlionix") {
              const syncedUa = resolvedKernel ? syncUaChromiumMajor(p.ua, resolvedKernel.major, resolvedKernel.version) : "";
              store.setProfileKernel(p.id, {
                engine: "chromium",
                chromiumRuntime: "mlionix",
                chromiumVersion: resolvedKernel?.id ?? versionRaw,
                ua: syncedUa,
              });
            } else {
              store.setProfileKernel(p.id, {
                engine: "chromium",
                hardware: p.hardware ?? generateProfileHardware(p.fingerprintSeed),
                ua: "",
              });
            }
            updated++;
          } catch (err) {
            errors.push({ id: p.id, error: msg(err) });
          }
        }
        return noStoreJson({ ok: errors.length === 0, updated, errors });
      }

      if (kind === "startup") {
        const targets = resolveTargets(false);
        if (!targets.length) return noStoreJson({ ok: false, error: "no profiles selected" }, 400);
        const startupMode = action.startupMode === "urls" ? "urls" : "last";
        let normalizedUrls: string[] = [];
        if (startupMode === "urls") {
          const rawList = Array.isArray(action.startupUrls) ? action.startupUrls : [];
          for (const raw of rawList) {
            const trimmed = String(raw ?? "").trim();
            if (!trimmed) continue;
            const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
            try {
              const parsed = new URL(candidate);
              if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
                return noStoreJson({ ok: false, error: `Invalid startup URL: ${trimmed}` }, 400);
              }
              normalizedUrls.push(parsed.toString());
            } catch {
              return noStoreJson({ ok: false, error: `Invalid startup URL: ${trimmed}` }, 400);
            }
          }
          if (!normalizedUrls.length) {
            return noStoreJson({ ok: false, error: "Please enter at least one valid startup URL" }, 400);
          }
        }
        for (const p of targets) {
          p.startupMode = startupMode;
          if (startupMode === "urls") p.startupUrls = normalizedUrls;
          else delete p.startupUrls;
        }
        store.upsertProfiles(targets);
        return noStoreJson({ ok: true, updated: targets.length, errors: [] });
      }

      if (kind === "fingerprint_random") {
        const targets = resolveTargets(false);
        if (!targets.length) return noStoreJson({ ok: false, error: "no profiles selected" }, 400);
        const servableGpus = targets.some((p) => p.chromiumRuntime) && typeof launcher.getServableGpus === "function"
          ? await launcher.getServableGpus().catch(() => [])
          : [];
        for (const p of targets) {
          const buf = new Uint32Array(1);
          crypto.getRandomValues(buf);
          const nextSeed = buf[0]! === 0 ? 1 : buf[0]!;
          const eng = profileEngine(p);
          const screen = defaultScreen(hostScreenFloor(eng, p.chromiumRuntime));
          p.fingerprintSeed = nextSeed;
          p.screenWidth = screen.width;
          p.screenHeight = screen.height;
          if (eng === "firefox") {
            const os = toPersonaOs(p.platformOs);
            p.firefox = createFirefoxProfileConfig(screen.width, screen.height, os, nextSeed);
            p.ua = typeof p.firefox.config["navigator.userAgent"] === "string" ? p.firefox.config["navigator.userAgent"] : p.ua;
            syncFirefoxTimezone(p);
          } else if (!p.chromiumRuntime) {
            p.hardware = generateProfileHardware(nextSeed);
            p.ua = "";
          } else {
            const pickedGpu = pickDeterministicGpu(servableGpus, nextSeed);
            if (pickedGpu) p.hardware = coherentHardwareForGpu(pickedGpu, nextSeed);
            p.ua = "";
          }
        }
        store.upsertProfiles(targets);
        store.clearObservedFingerprints(targets.map((p) => p.id));
        return noStoreJson({ ok: true, updated: targets.length, errors: [] });
      }

      if (kind === "fingerprint_params") {
        const targets = resolveTargets(false);
        if (!targets.length) return noStoreJson({ ok: false, error: "no profiles selected" }, 400);
        const tzCfg = action.timezone && typeof action.timezone === "object"
          ? (action.timezone as { mode?: unknown; value?: unknown })
          : null;
        const locCfg = action.locale && typeof action.locale === "object"
          ? (action.locale as { mode?: unknown; value?: unknown })
          : null;
        const webRtcParam = typeof action.webRtcMode === "string" ? action.webRtcMode.trim() : "";
        const hardwareMode = typeof action.hardwareMode === "string" ? action.hardwareMode.trim() : "";
        const hasWebRtcUpdate = webRtcParam === "inherit" || normalizeWebRtcProxyMode(webRtcParam) !== undefined;
        const hasHardwareUpdate = hardwareMode === "auto_coherent";
        if (!tzCfg && !locCfg && !hasWebRtcUpdate && !hasHardwareUpdate) {
          return noStoreJson({ ok: false, error: "Please select at least one parameter to update" }, 400);
        }

        let customTz = "";
        if (tzCfg?.mode === "custom") {
          const rawTz = String(tzCfg.value ?? "").trim();
          customTz = !rawTz || rawTz === "local"
            ? Intl.DateTimeFormat().resolvedOptions().timeZone
            : parseStrictTimezone(rawTz);
        }

        let customLocale = "";
        if (locCfg?.mode === "custom") {
          const rawLoc = String(locCfg.value ?? "").trim();
          const norm = normalizeProfileLocale(rawLoc);
          if (!norm) return noStoreJson({ ok: false, error: `Invalid language tag: ${rawLoc}` }, 400);
          customLocale = norm;
        }

        const servableGpus = hasHardwareUpdate && targets.some((p) => p.chromiumRuntime) && typeof launcher.getServableGpus === "function"
          ? await launcher.getServableGpus().catch(() => [])
          : [];

        // IP-matching is resolved live on profile launch (`launcher.ts` looks up the active exit IP
        // whenever `timezoneManual` / `localeManual` are absent), so saving 200+ profiles must NOT
        // block on synchronous proxy GeoIP probes. Reuse any already-cached proxy country locally.
        const cachedChecks = locCfg?.mode === "ip" ? store.listProxyCheckStatuses() : null;

        for (const p of targets) {
          if (tzCfg) {
            if (tzCfg.mode === "custom") {
              p.timezone = customTz;
              p.timezoneManual = true;
            } else {
              delete p.timezoneManual;
            }
            syncFirefoxTimezone(p);
          }
          if (locCfg) {
            if (locCfg.mode === "custom") {
              p.locale = customLocale;
              p.localeManual = true;
            } else {
              delete p.localeManual;
              const cachedCountry = cachedChecks?.get(p.id)?.country;
              const derived =
                (cachedCountry ? localeForCountry(cachedCountry) : undefined) ??
                (p.timezone ? localeForTimezone(p.timezone) : undefined);
              if (derived) p.locale = derived;
            }
            if (p.firefox && p.locale) {
              p.firefox.config["locale:language"] = p.locale.split("-")[0] || "en";
              const region = p.locale.split("-")[1];
              if (region) p.firefox.config["locale:region"] = region;
            }
          }
          if (hasWebRtcUpdate) {
            if (webRtcParam === "inherit") delete p.webRtcMode;
            else p.webRtcMode = normalizeWebRtcProxyMode(webRtcParam);
          }
          if (hasHardwareUpdate && p.chromiumRuntime) {
            const pickedGpu = pickDeterministicGpu(servableGpus, p.fingerprintSeed);
            if (pickedGpu) p.hardware = coherentHardwareForGpu(pickedGpu, p.fingerprintSeed);
          }
        }
        store.upsertProfiles(targets);
        store.clearObservedFingerprints(targets.map((p) => p.id));
        return noStoreJson({ ok: true, updated: targets.length, errors: [] });
      }

      if (kind === "custom_name") {
        const scopeAll = action.scope === "all";
        const targets = resolveTargets(scopeAll);
        if (!targets.length) return noStoreJson({ ok: false, error: "no profiles found" }, 400);
        const mode = String(action.mode ?? "asc");
        const prefix = String(action.prefix ?? "");
        const start = Number.isInteger(Number(action.start)) ? Number(action.start) : 1;
        const fixedValue = String(action.fixedValue ?? "").trim();
        const randLen = Math.min(16, Math.max(4, Number.isInteger(Number(action.randomLength)) ? Number(action.randomLength) : 6));
        const chars = "abcdefghijklmnopqrstuvwxyz0123456789";

        for (let i = 0; i < targets.length; i++) {
          const p = targets[i]!;
          let nextName = "";
          if (mode === "fixed") {
            nextName = fixedValue;
          } else if (mode === "desc") {
            nextName = `${prefix}${Math.max(0, start - i)}`;
          } else if (mode === "random") {
            const bytes = crypto.getRandomValues(new Uint8Array(randLen));
            const rand = Array.from(bytes, (b) => chars[b % chars.length]).join("");
            nextName = `${prefix}${rand}`;
          } else {
            nextName = `${prefix}${start + i}`;
          }
          if (!nextName.trim()) {
            return noStoreJson({ ok: false, error: "Profile name cannot be empty" }, 400);
          }
          p.name = nextName.trim();
        }
        store.upsertProfiles(targets);
        return noStoreJson({ ok: true, updated: targets.length, errors: [] });
      }

      if (kind === "access_control") {
        const targets = resolveTargets(false);
        if (!targets.length) return noStoreJson({ ok: false, error: "no profiles selected" }, 400);
        const muteAudio = action.muteAudio === true;
        const blockVideo = action.blockVideo === true;
        const rawKb = Number(action.blockImagesOverKb ?? 0);
        const blockImagesOverKb = Number.isFinite(rawKb) && rawKb > 0 ? Math.min(100_000, Math.round(rawKb)) : 0;

        for (const p of targets) {
          if (!muteAudio && !blockVideo && blockImagesOverKb <= 0) {
            delete p.accessControl;
          } else {
            p.accessControl = {
              ...(muteAudio ? { muteAudio: true } : {}),
              ...(blockVideo ? { blockVideo: true } : {}),
              ...(blockImagesOverKb > 0 ? { blockImagesOverKb } : {}),
            };
          }
        }
        store.upsertProfiles(targets);
        return noStoreJson({ ok: true, updated: targets.length, errors: [] });
      }

      if (kind === "os") {
        const targets = resolveTargets(false);
        if (!targets.length) return noStoreJson({ ok: false, error: "no profiles selected" }, 400);
        const parsedOs = parseStrictPlatformOs(action.platformOs);
        if (parsedOs !== "windows" && parsedOs !== "macos" && parsedOs !== "linux") {
          return noStoreJson({ ok: false, error: "Invalid operating system" }, 400);
        }
        const nextOs = parsedOs;
        for (const p of targets) {
          p.platformOs = nextOs;
          if (profileEngine(p) === "firefox") {
            p.firefox = createFirefoxProfileConfig(p.screenWidth, p.screenHeight, nextOs, p.fingerprintSeed);
            p.ua = typeof p.firefox.config["navigator.userAgent"] === "string" ? p.firefox.config["navigator.userAgent"] : p.ua;
            syncFirefoxTimezone(p);
          } else {
            p.ua = "";
          }
        }
        store.upsertProfiles(targets);
        store.clearObservedFingerprints(targets.map((p) => p.id));
        return noStoreJson({ ok: true, updated: targets.length, errors: [] });
      }

      if (kind === "window_appearance") {
        const targets = resolveTargets(false);
        if (!targets.length) return noStoreJson({ ok: false, error: "no profiles selected" }, 400);
        const windowAppearance = parseStrictWindowAppearance(action.windowAppearance);
        for (const p of targets) {
          p.windowAppearance = windowAppearance;
        }
        store.upsertProfiles(targets);
        return noStoreJson({ ok: true, updated: targets.length, errors: [] });
      }

      return noStoreJson({ ok: false, error: `Unsupported batch update action: ${kind}` }, 400);
    } catch (error) {
      return noStoreJson({ ok: false, error: msg(error) }, 400);
    }
  }

  const cloudLifecycleRoute =
    (pathname === "/ui/api/ui-preferences" && (req.method === "GET" || req.method === "POST")) ||
    (pathname === "/ui/api/profiles" && (req.method === "GET" || req.method === "POST")) ||
    (pathname === "/ui/api/profiles/batch" && req.method === "POST") ||
    (pathname === "/ui/api/profiles/move" && req.method === "POST") ||
    (pathname === "/ui/api/profiles/delete" && req.method === "POST") ||
    (pathname === "/ui/api/profiles/export" && req.method === "POST") ||
    (pathname === "/ui/api/profiles/update-file" && req.method === "POST") ||
    (pathname === "/ui/api/import/upload" && req.method === "POST") ||
    (pathname === "/ui/api/groups/rename" && req.method === "POST") ||
    (req.method === "POST" &&
      /^\/ui\/api\/profiles\/[^/]+\/(open|close|clear-cache|raise|cookies|restore-session|check-fingerprint|check-proxy)$/.test(pathname)) ||
    (pathname === "/ui/api/profiles/cookies" && req.method === "POST");
  const cloudEditorRoute =
    (req.method === "GET" && /^\/ui\/api\/profiles\/[^/]+$/.test(pathname)) ||
    (req.method === "POST" && /^\/ui\/api\/profiles\/[^/]+\/update$/.test(pathname));
  // The extension registry stores files on this device. Cloud profiles and
  // folders sync assignment ids, then resolve matching local installs at launch.
  const cloudExtensionRoute =
    (pathname === "/ui/api/extensions" && req.method === "GET") ||
    (req.method === "GET" && /^\/ui\/api\/extensions\/[^/]+\/icon$/.test(pathname)) ||
    (pathname === "/ui/api/extensions/web-store" && req.method === "POST") ||
    (pathname === "/ui/api/extensions/upload" && req.method === "POST") ||
    (pathname === "/ui/api/extensions/config" && req.method === "POST") ||
    (pathname === "/ui/api/extensions/check-update" && req.method === "POST") ||
    (pathname === "/ui/api/extensions/upgrade" && req.method === "POST") ||
    (pathname === "/ui/api/extensions/delete" && req.method === "POST") ||
    (pathname === "/ui/api/groups/extensions" && (req.method === "GET" || req.method === "POST"));
  if (
    options.appConfig?.read().mode === "cloud" &&
    options.cloudBrowser &&
    !remote &&
    !cloudLifecycleRoute &&
    !cloudEditorRoute &&
    !cloudExtensionRoute &&
    pathname !== "/ui/api/ephemeral" &&
    !pathname.startsWith("/ui/api/ephemeral/") &&
    pathname !== "/ui/api/temp-env/secrets" &&
    !pathname.startsWith("/ui/api/temp-env/secrets/") &&
    pathname !== "/ui/api/temp-env/sessions" &&
    !pathname.startsWith("/ui/api/temp-env/sessions/") &&
    pathname !== "/ui/api/temp-env/proxy-pool" &&
    !pathname.startsWith("/ui/api/temp-env/proxy-pool/") &&
    pathname !== "/ui/api/temp-env/mailbox" &&
    !pathname.startsWith("/ui/api/temp-env/mailbox/") &&
    pathname !== "/ui/api/temp-env/capture" &&
    !pathname.startsWith("/ui/api/temp-env/capture/") &&
    pathname !== "/ui/api/dev" &&
    !pathname.startsWith("/ui/api/dev/")
  ) {
    return Response.json(
      { ok: false, error: "This Cloud profile operation is not available yet" },
      { status: 501 },
    );
  }

  if (pathname === "/ui/api/profiles" && req.method === "GET") {
    try {
      if (options.cloudBrowser) {
        const roster = await options.cloudBrowser.listRoster();
        const localNotes = store.listLocalNotes();
        const proxyChecks = store.listProxyCheckStatuses();
        return Response.json({
          ...roster,
          profiles: roster.profiles.map((p: any) => {
            const note = localNotes.get(p.id);
            const proxyCheck = proxyChecks.get(p.id);
            return {
              ...p,
              ...(note ? { notes: note } : {}),
              ...(proxyCheck ? { proxyCheck } : {}),
            };
          }),
        });
      }
      if (remote) {
        // Remote mode: the roster is the hub's (with lock + session status); layer
        // on this machine's local running state. Probe live CDP ports first and drop
        // launch rows for browsers the user closed manually (or that crashed) — else
        // the row lingers and the profile shows "running" with a stale Close button.
        // remote.listRoster() then releases the now-orphaned hub lock for those.
        await launcher.reconcileOrphans();
        const roster = await remote.listRoster();
        const profiles = roster.profiles.map((p) => {
          const { debugPort: _debugPort, ...profile } = p as typeof p & { debugPort?: number };
          const l = store.getLaunch(p.id);
          const engine = profileEngine(p);
          return { ...profile, engine, running: !!l, ...(l?.aiManaged ? { aiManaged: true } : {}), ...(engine === "chromium" ? { debugPort: l?.debugPort } : {}) };
        });
        return Response.json({ profiles, healthSources: roster.healthSources });
      }
      // Probe live CDP ports and clear stale launch rows first: a crash or an
      // external debug-port teardown leaves the row in SQLite, which would
      // otherwise show "running" forever and hide the Open action. reconcileOrphans
      // probes active() per launch and drops dead rows (it never kills processes).
      await launcher.reconcileOrphans();
      return Response.json({ profiles: listUiProfiles(store), healthSources: [], groups: store.listGroups(), folders: store.listFolders() });
    } catch (error) {
      // Bun renders an uncaught route exception as an HTML 500 page. The React
      // client then cannot expose the actual hub/reconciliation error and only
      // sees "Unexpected token '<'". Keep this API JSON-shaped even on failure.
      return Response.json(
        { ok: false, error: `profile roster failed: ${msg(error)}` },
        { status: remote || options.cloudBrowser ? 502 : 500 },
      );
    }
  }

  if (pathname === "/ui/api/profiles/batch" && req.method === "POST") {
    const ids: string[] = [];
    let built: Profile[] = [];
    try {
      const inputs = expandBatchProfiles((await req.json()) as BatchProfileRequest);
      if (remote) {
        if (inputs.some((input) => input.chromiumRuntime)) {
          throw new Error("MlioNix Chromium is unavailable in legacy Remote mode");
        }
        for (const input of inputs) ids.push((await remote.createProfile(input)).id);
        return Response.json({ ok: true, created: ids.length, ids });
      }
      const defaultAccessControl = accessControlFromPreset(parseAccessControlPreset(store.getUiPreference("accessControlPreset")));
      const servableGpus = inputs.some((input) => input.chromiumRuntime) && typeof launcher.getServableGpus === "function"
        ? await launcher.getServableGpus().catch(() => [])
        : [];
      const pending = new Set<string>();
      built = inputs.map((input) => {
        const profile = buildNewProfile(input, (id) => pending.has(id) || !!store.getProfile(id));
        if (profile.chromiumRuntime && !profile.hardware && servableGpus.length > 0) {
          const pickedGpu = pickDeterministicGpu(servableGpus, profile.fingerprintSeed);
          if (pickedGpu) profile.hardware = coherentHardwareForGpu(pickedGpu, profile.fingerprintSeed);
        }
        if (!profile.accessControl && defaultAccessControl) profile.accessControl = { ...defaultAccessControl };
        if (!options.cloudBrowser) store.applyGroupExtensionDefaults(profile, null, false);
        pending.add(profile.id);
        return profile;
      });
      const sameProxy = (a: Profile["proxy"], b: Profile["proxy"]) =>
        !!a && !!b && a.type === b.type && a.host === b.host && a.port === b.port && a.user === b.user && a.pass === b.pass;
      const samples: Profile[] = [];
      for (const profile of built) {
        if (profile.proxy && !samples.some((sample) => sameProxy(sample.proxy, profile.proxy))) samples.push(profile);
      }
      if (samples.length) {
        await attachTimezones(samples, options.timezoneFetch, true).catch(() => {});
        for (const profile of built) {
          if (!profile.proxy) continue;
          const sample = samples.find((item) => sameProxy(item.proxy, profile.proxy));
          if (sample && sample !== profile) {
            profile.timezone = sample.timezone;
            if (sample.locale) profile.locale = sample.locale;
          }
          syncFirefoxTimezone(profile);
        }
      }
      for (const profile of built) {
        if (options.cloudBrowser) ids.push((await options.cloudBrowser.create(profile)).id);
        else {
          store.upsertProfile(profile);
          ids.push(profile.id);
        }
      }
      launcher.prefetchFirefoxFontPacks?.(built);
      return Response.json({ ok: true, created: ids.length, ids });
    } catch (error) {
      return Response.json(
        { ok: false, error: msg(error), ...(ids.length ? { created: ids.length, ids } : {}) },
        { status: 400 },
      );
    }
  }

  if (pathname === "/ui/api/profiles" && req.method === "POST") {
    // Create a new profile: unique id → unique seed → unique fingerprint/UA.
    try {
      const input = (await req.json()) as NewProfileInput;
      if (remote && input.chromiumRuntime) throw new Error("MlioNix Chromium is unavailable in legacy Remote mode");
      if (remote) {
        const { id } = await remote.createProfile(input);
        return Response.json({ ok: true, id });
      }
      const profile = buildNewProfile(input, (id) => !!store.getProfile(id));
      if (profile.chromiumRuntime && !profile.hardware && typeof launcher.getServableGpus === "function") {
        const servableGpus = await launcher.getServableGpus(profile.chromiumVersion).catch(() => []);
        const pickedGpu = pickDeterministicGpu(servableGpus, profile.fingerprintSeed);
        if (pickedGpu) profile.hardware = coherentHardwareForGpu(pickedGpu, profile.fingerprintSeed);
      }
      if (!profile.accessControl) {
        const defaultAccessControl = accessControlFromPreset(parseAccessControlPreset(store.getUiPreference("accessControlPreset")));
        if (defaultAccessControl) profile.accessControl = { ...defaultAccessControl };
      }
      if (!options.cloudBrowser) store.applyGroupExtensionDefaults(profile, null, false);
      // Best-effort: match the browser clock to the proxy's exit location. A
      // failed lookup keeps the host timezone.
      if (profile.proxy) {
        await attachTimezones([profile], options.timezoneFetch, true).catch(() => {});
        syncFirefoxTimezone(profile);
      }
      const created = options.cloudBrowser ? await options.cloudBrowser.create(profile) : undefined;
      if (!created) store.upsertProfile(profile);
      launcher.prefetchFirefoxFontPacks?.([profile]);
      return Response.json({ ok: true, ...(created ?? { id: profile.id }) });
    } catch (e) {
      return Response.json({ ok: false, error: msg(e) }, { status: 400 });
    }
  }

  if (pathname === "/ui/api/profiles/move" && req.method === "POST") {
    try {
      const body = (await req.json()) as { ids?: unknown; group?: unknown };
      const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
      const group = typeof body.group === "string" ? body.group.trim() : "";
      if (ids.length === 0) return Response.json({ ok: false, error: "no profiles selected" }, { status: 400 });
      if (options.cloudBrowser) {
        const summaries = (await options.cloudConnection!.client.listProfiles()).profiles;
        for (const id of ids) {
          const profile = summaries.find((item) => item.id === id);
          if (!profile) return Response.json({ ok: false, error: `profile ${id} was not found` }, { status: 404 });
          await options.cloudConnection!.client.moveProfile(id, { destination: group, expectedVersion: profile.version });
        }
        return Response.json({ ok: true, moved: ids.length, group });
      }
      const moved = remote ? await remote.move(ids, group) : store.setGroup(ids, group);
      return Response.json({ ok: true, moved, group });
    } catch (e) {
      return Response.json({ ok: false, error: msg(e) }, { status: 500 });
    }
  }

  if (pathname === "/ui/api/profiles/delete" && req.method === "POST") {
    try {
      const body = (await req.json()) as { ids?: unknown };
      const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
      if (ids.length === 0) return Response.json({ ok: false, error: "no profiles selected" }, { status: 400 });
      if (options.cloudBrowser) {
        const cloud = options.cloudConnection!.client;
        const transition = await options.cloudAuth?.acquireTransition();
        try {
          const accountId = options.cloudConnection!.accountId();
          const current = () => !req.signal.aborted && (!transition || options.cloudAuth!.isTransitionCurrent(transition)) &&
            options.cloudConnection!.accountId() === accountId;
          if (!current()) return noStoreJson({ ok: false, error: "Account changed; reload profiles" }, 409);
          const summaries = new Map((await cloud.listProfiles()).profiles.map((profile) => [profile.id, profile]));
          const uniqueIds = [...new Set(ids)];
          const outcomes: Array<"deleted" | "locked" | "failed"> = [];
          let cursor = 0;
          const worker = async () => {
            while (cursor < uniqueIds.length) {
              const index = cursor++, id = uniqueIds[index]!;
              outcomes[index] = "failed";
              if (!current()) continue;
              const profile = summaries.get(id);
              if (!profile || profile.trashedAt !== null || profile.permission !== "edit" || !isSafeProfileId(id)) continue;
              await launcher.cacheCleanupSettled(id);
              if (profile.activeOpens.length || launcher.profileDeletionBlocked(id)) { outcomes[index] = "locked"; continue; }
              try {
                await cloud.trashProfile(id, { expectedVersion: profile.version });
                outcomes[index] = "deleted";
              } catch (error) {
                if (error instanceof CloudApiError && error.status === 409 && error.code === "profile_open") outcomes[index] = "locked";
              }
            }
          };
          await Promise.all(Array.from({ length: Math.min(4, uniqueIds.length) }, worker));
          if (!current()) return noStoreJson({ ok: false, error: "Operation interrupted; reload profiles before retrying" }, 409);
          return noStoreJson({
            ok: true, deleted: outcomes.filter((outcome) => outcome === "deleted").length,
            locked: uniqueIds.filter((_, index) => outcomes[index] === "locked"),
            failed: uniqueIds.filter((_, index) => outcomes[index] === "failed"),
          });
        } finally { transition?.release(); }
      }
      if (remote) {
        const r = await remote.deleteProfiles(ids);
        return Response.json({ ok: true, ...r });
      }
      // Standalone deletion never closes a browser implicitly. Preflight the
      // full selection before mutation so a mixed open/closed batch is atomic.
      const existing = ids.filter((id) => store.getProfile(id));
      await Promise.all(existing.map((id) => launcher.cacheCleanupSettled(id)));
      const locked = existing.filter((id) => launcher.profileDeletionBlocked(id));
      if (locked.length > 0) {
        return Response.json({
          ok: false,
          error: "close open profiles before deleting them",
          deleted: 0,
          locked,
        }, { status: 409 });
      }
      let deleted = 0;
      for (const id of existing) {
        if (store.trashProfile(id)) deleted++;
      }
      return Response.json({ ok: true, deleted, locked: [] });
    } catch (e) {
      return Response.json({ ok: false, error: msg(e) }, { status: 500 });
    }
  }

  if (pathname === "/ui/api/import" && req.method === "POST") {
    // In remote mode the local inbox isn't the source of truth — importing there
    // would write to the local launch-cache, never reaching the hub roster.
    if (remote) return Response.json({ ok: false, error: "remote mode: import via the hub (upload in the dashboard)" }, { status: 400 });
    try {
      const r = await importInbox(store, options.paths?.inbox);
      launcher.prefetchFirefoxFontPacks?.(store.listProfiles());
      return Response.json({ ok: true, ...r });
    } catch (e) {
      return Response.json({ ok: false, error: msg(e) }, { status: 500 });
    }
  }

  if (pathname === "/ui/api/import/upload" && req.method === "POST") {
    try {
      const form = await req.formData();
      const uploads: { name: string; bytes: Uint8Array }[] = [];
      const override = importOverridesFromForm(form);
      if (options.cloudBrowser && !override.group) {
        return Response.json({ ok: false, error: "a Cloud destination folder is required" }, { status: 400 });
      }
      for (const [, value] of form) {
        if (value instanceof File) uploads.push({ name: value.name, bytes: new Uint8Array(await value.arrayBuffer()) });
      }
      if (uploads.length === 0) return Response.json({ ok: false, error: "no files uploaded" }, { status: 400 });
      if (options.cloudBrowser) {
        const prepared = await prepareImportBuffers(uploads, console.log, override, undefined, options.timezoneFetch);
        await options.cloudBrowser.importProfiles(override.group!, prepared.imports.map(({ profile, sessionBundle }) => ({ ...profile, sessionBundle })));
        launcher.prefetchFirefoxFontPacks?.(prepared.imports.map(({ profile }) => profile));
        return Response.json({ ok: true, ...prepared.result });
      }
      if (remote) {
        const result = await remote.importToHub(uploads, override);
        if (result.profiles === 0) {
          return Response.json(
            { ok: false, error: "the hub found no profiles in the uploaded export" },
            { status: 400 },
          );
        }
        return Response.json({ ok: true, ...result });
      }
      const imported = await importBuffers(store, uploads, console.log, override, undefined, options.timezoneFetch);
      launcher.prefetchFirefoxFontPacks?.(store.listProfiles());
      return Response.json({ ok: true, ...imported });
    } catch (error) {
      const status = error instanceof ProfileImportError
        ? error.status
        : error instanceof CloudApiError ? error.status
        : error instanceof CloudRequestError ? 502
        : 500;
      return Response.json({ ok: false, error: msg(error) }, { status });
    }
  }

  if (pathname === "/ui/api/export" && req.method === "POST") {
    if (remote) {
      return Response.json({ ok: false, error: "remote mode: export from the hub, not this launch cache" }, { status: 400 });
    }
    return Response.json({ ok: false, error: "export is not available" }, { status: 404 });
  }

  if (pathname === "/ui/api/diagnose/latest" && req.method === "GET") {
    return Response.json({ report: await readLatestDiagnose(options.paths?.reports) });
  }

  // Cloud exports fan out this many concurrent profile fetches. Big enough to
  // keep a 1,600-profile export moving, small enough not to open hundreds of
  // Cloud connections at once.
  const CLOUD_EXPORT_BATCH = 16;

  if (pathname === "/ui/api/profiles/export" && req.method === "POST") {
    // Export selected profiles for offline editing. Replies with the finished
    // file directly (not JSON) so the browser saves it; the dashboard opts into
    // `stream: true` for newline-delimited progress + file records instead.
    // Both formats carry `id` so the file can be re-uploaded through
    // /ui/api/profiles/update-file.
    let body: { ids?: unknown; format?: unknown; stream?: unknown };
    try {
      body = (await req.json()) as { ids?: unknown; format?: unknown; stream?: unknown };
    } catch (error) {
      return Response.json({ ok: false, error: msg(error) }, { status: 400 });
    }
    const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
    if (ids.length === 0) {
      return Response.json({ ok: false, error: "select at least one profile to export" }, { status: 400 });
    }
    if (ids.some((id) => !isSafeProfileId(id))) {
      return Response.json({ ok: false, error: PROFILE_ID_ERROR }, { status: 400 });
    }
    if (body.format !== "txt" && body.format !== "xlsx" && body.format !== "csv") {
      return Response.json({ ok: false, error: "format must be csv, txt, or xlsx" }, { status: 400 });
    }
    const format = body.format;
    // .txt and .xlsx are the full-fidelity forms: they carry cookies and the
    // user-agent, so they need the profile's secrets. .csv is the trimmed
    // credential view.
    const full = format !== "csv";
    if (options.cloudBrowser && !options.cloudConnection && !remote) {
      return Response.json(
        { ok: false, error: "MlioNix Cloud connection is unavailable" },
        { status: 503 },
      );
    }
    try {
      // Collect the export rows from whichever store owns the profile. The
      // optional hooks exist for the streaming response below: `onProgress`
      // reports how many selected profiles are fully processed, and `aborted`
      // (a disconnected client) stops further batches instead of fetching a
      // file nobody is left to receive.
      const collectProfiles = async (
        onProgress: (completed: number) => void,
        aborted: () => boolean,
      ): Promise<ProfileExport[]> => {
        if (remote) {
          // The local store is only a launch cache in remote mode; the hub
          // reader keeps its own bounded fan-out and reports between batches.
          return remote.getProfiles(ids, full, (completed) => onProgress(completed));
        }
        if (options.cloudBrowser) {
          const profiles: ProfileExport[] = [];
          for (let i = 0; i < ids.length; i += CLOUD_EXPORT_BATCH) {
            if (aborted()) return profiles;
            const batch = await Promise.all(ids.slice(i, i + CLOUD_EXPORT_BATCH).map(async (id) => {
              const authoritative = await options.cloudConnection!.client.getProfile(id);
              const { profile, sessionBundle } = decodePortableProfile(authoritative.payload);
              if (profile.id !== id) throw new Error("Cloud returned a mismatched profile payload");
              const local = store.getProfile(id);
              if (local?.fpObserved) profile.fpObserved = { ...local.fpObserved };
              if (local?.fpExpected) profile.fpExpected = { ...local.fpExpected };
              return { ...profile, sessionBundle, sessionSource: "cloud" as const };
            }));
            profiles.push(...batch);
            onProgress(Math.min(i + CLOUD_EXPORT_BATCH, ids.length));
          }
          return profiles;
        }
        const profiles: ProfileExport[] = [];
        let processed = 0;
        for (const id of ids) {
          if (aborted()) return profiles;
          const fresh = full && await launcher.captureLocalSession(id);
          const profile = store.getProfile(id);
          if (profile) {
            const sessionBundle = full ? store.getSessionBundle(id) ?? undefined : undefined;
            profiles.push({ ...profile, sessionBundle, sessionSource: fresh ? "live" : sessionBundle ? "saved" : "stored-cookies" });
          }
          onProgress(++processed);
        }
        return profiles;
      };

      const buildExportFile = async (profiles: ProfileExport[]): Promise<{ mime: string; bytes: Uint8Array }> => {
        if (format === "xlsx") {
          const { headers, rows } = serializeXlsxRows(profiles);
          return {
            mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
            bytes: await writeXlsx(headers, rows),
          };
        }
        const text = format === "txt" ? serializeAdsTxt(profiles) : serializeCsv(profiles);
        return { mime: `${format === "txt" ? "text/plain" : "text/csv"}; charset=utf-8`, bytes: new TextEncoder().encode(text) };
      };

      if (body.stream !== true) {
        // Legacy single-response export: build everything, then reply with the
        // finished file in one piece.
        const { mime, bytes } = await buildExportFile(await collectProfiles(() => {}, () => false));
        return new Response(bytes as unknown as BodyInit, {
          headers: {
            "content-type": mime,
            "content-disposition": `attachment; filename=mlionix-export.${format}`,
            "cache-control": "no-store",
          },
        });
      }

      // Streaming export (dashboard): newline-delimited JSON records keep the
      // HTTP response alive while profiles are fetched — a 1,600-profile Cloud
      // export can run for minutes — then one file record delivers the bytes.
      // The connection staying active also sidesteps idle-timeout failure of a
      // single long-silent response.
      let clientGone = false;
      req.signal.addEventListener("abort", () => { clientGone = true; });
      const encoder = new TextEncoder();
      const records = new ReadableStream<Uint8Array>({
        async start(controller) {
          const send = (record: unknown) => {
            if (clientGone) return;
            try {
              controller.enqueue(encoder.encode(JSON.stringify(record) + "\n"));
            } catch {
              clientGone = true; // the client aborted between batches
            }
          };
          try {
            send({ type: "progress", completed: 0, total: ids.length });
            const profiles = await collectProfiles(
              (completed) => send({ type: "progress", completed, total: ids.length }),
              () => clientGone,
            );
            if (clientGone) return;
            const { mime, bytes } = await buildExportFile(profiles);
            send({ type: "file", mime, data: Buffer.from(bytes).toString("base64") });
          } catch (error) {
            send({ type: "error", error: msg(error) });
          } finally {
            try { controller.close(); } catch { /* already closed by cancel() */ }
          }
        },
        cancel() { clientGone = true; },
      });
      return new Response(records, {
        headers: {
          "content-type": "application/x-ndjson; charset=utf-8",
          "cache-control": "no-store",
        },
      });
    } catch (error) {
      const status = error instanceof CloudApiError
        ? error.status
        : error instanceof CloudRequestError || options.cloudBrowser ? 502 : 500;
      return Response.json({ ok: false, error: msg(error) }, { status });
    }
  }

  if (pathname === "/ui/api/profiles/update-file" && req.method === "POST") {
    // File-based bulk update (AdsPower "Update profile"): re-upload an edited
    // export. Rows matched to existing profiles by `id`; only columns present in
    // the file change. Unknown ids reported, never created.
    if (remote) return Response.json({ ok: false, error: "remote mode: update via the hub" }, { status: 400 });
    try {
      const form = await req.formData();
      let updated = 0, skipped = 0;
      const notFound: string[] = [];
      const errors: Array<{ id: string; error: string }> = [];
      const pending = new Map<string, Profile>();
      const cloudPending = new Map<string, Record<string, string>>();
      const proxyChanged = new Set<string>();
      const applied: Array<{ id: string; set: Record<string, string> }> = [];
      for (const [, value] of form) {
        if (!(value instanceof File)) continue;
        const bytes = new Uint8Array(await value.arrayBuffer());
        // An .xlsx is a ZIP, so it is binary and starts "PK" — decoding it as
        // text would turn a spreadsheet into mojibake with no usable `id`
        // column and report the whole upload as zero rows changed.
        const isWorkbook = bytes[0] === 0x50 && bytes[1] === 0x4b;
        const summary = isWorkbook
          ? rowsToUpdates(await readXlsx(bytes))
          : parseUpdateFile(decodeText(bytes));
        skipped += summary.skipped;
        for (const u of summary.updates) {
          if (!isSafeProfileId(u.id)) {
            errors.push({ id: u.id, error: PROFILE_ID_ERROR });
            continue;
          }
          if (options.cloudBrowser) {
            const set = { ...cloudPending.get(u.id), ...u.set };
            delete set.customNo;
            cloudPending.set(u.id, set);
            continue;
          }
          const p = pending.get(u.id) ?? store.getProfile(u.id);
          if (!p) { notFound.push(u.id); continue; }
          try {
            const previousGroup = p.group;
            if (applyEdits(p, u.set)) proxyChanged.add(u.id);
            store.applyGroupExtensionDefaults(p, previousGroup, "extensions" in u.set);
            pending.set(u.id, p);
            applied.push(u);
          } catch (error) {
            errors.push({ id: u.id, error: msg(error) });
          }
        }
      }
      // Validate the entire upload before opening a transaction. A bad row
      // reports its id and leaves every otherwise-valid row untouched.
      if (errors.length) {
        return Response.json({ ok: false, updated: 0, skipped, notFound, errors }, { status: 400 });
      }
      if (options.cloudBrowser) {
        if (!options.cloudConnection) {
          return Response.json({ ok: false, error: "MlioNix Cloud connection is unavailable" }, { status: 503 });
        }
        const editor = new CloudProfileEditor(options.cloudConnection.client, store, options.timezoneFetch);
        // Cloud writes are separate versioned requests, not a Local transaction.
        for (const [id, set] of cloudPending) {
          try {
            const expectedVersion = await editor.closedProfileVersion(id);
            await editor.save(id, expectedVersion, set);
            updated++;
          } catch (error) {
            if (error instanceof CloudApiError && error.code === "profile_not_found") notFound.push(id);
            else errors.push({ id, error: msg(error) });
          }
        }
        return Response.json({ ok: errors.length === 0, updated, skipped, notFound, errors });
      }
      // Open profiles change too. Their browsers keep the identity they launched with until the next start.
      // A new proxy gets its exit timezone. A failed lookup keeps the saved one.
      const located = [...proxyChanged]
        .map((id) => pending.get(id))
        .filter((profile): profile is Profile => !!profile?.proxy && !profile.timezoneManual)
        .map((profile) => ({ ...profile, timezone: "" }));
      if (located.length > 0) {
        await attachTimezones(located, options.timezoneFetch).catch(() => {});
        // Apply the rows again to current copies, so changes saved during the lookups are kept.
        pending.clear();
        for (const { id, set } of applied) {
          const p = pending.get(id) ?? store.getProfile(id);
          if (!p) continue;
          const previousGroup = p.group;
          applyEdits(p, set);
          store.applyGroupExtensionDefaults(p, previousGroup, "extensions" in set);
          pending.set(id, p);
        }
        for (const { id, timezone } of located) {
          const p = pending.get(id);
          if (p && timezone) {
            p.timezone = timezone;
            syncFirefoxTimezone(p);
          }
        }
      }
      store.upsertProfiles([...pending.values()]);
      updated = pending.size;
      return Response.json({ ok: true, updated, skipped, notFound, errors: [] });
    } catch (e) {
      return Response.json({ ok: false, error: msg(e) }, { status: 500 });
    }
  }

  if (pathname === "/ui/api/groups/create" && req.method === "POST") {
    if (remote) return Response.json({ ok: false, error: "remote mode: not supported" }, { status: 400 });
    try {
      const body = (await req.json()) as { name?: unknown; parentName?: unknown };
      const name = String(body.name ?? "").trim();
      if (!name) return Response.json({ ok: false, error: "group name required" }, { status: 400 });
      if (name === "all") return Response.json({ ok: false, error: "group name is reserved" }, { status: 400 });
      const folder = store.createGroup(name, typeof body.parentName === "string" ? body.parentName : null);
      return Response.json({ ok: true, name: folder.name, folder });
    } catch (e) {
      return Response.json({ ok: false, error: msg(e) }, { status: 500 });
    }
  }

  if (pathname === "/ui/api/groups/rename" && req.method === "POST") {
    if (remote) return Response.json({ ok: false, error: "remote mode: not supported" }, { status: 400 });
    try {
      const body = (await req.json()) as { from?: unknown; to?: unknown };
      const from = String(body.from ?? "").trim(), to = String(body.to ?? "").trim();
      if (!from || !to) return Response.json({ ok: false, error: "from and to group names required" }, { status: 400 });
      if (options.cloudBrowser) {
        const renamed = await options.cloudConnection!.client.renameFolder(from, to);
        return Response.json({ ok: true, moved: 0, folder: renamed.folder });
      }
      const source = store.listFolders().find((folder) => folder.name === from);
      const moved = store.renameGroup(from, to);
      const name = source?.parentName ? `${source.parentName}/${to}` : to;
      return Response.json({ ok: true, moved, folder: store.listFolders().find((folder) => folder.name === name) });
    } catch (e) {
      return Response.json({ ok: false, error: msg(e) }, { status: 500 });
    }
  }

  if (pathname === "/ui/api/groups/move" && req.method === "POST") {
    if (remote) return Response.json({ ok: false, error: "remote mode: not supported" }, { status: 400 });
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    try {
      const body = await req.json() as { name?: unknown; parentName?: unknown };
      if (typeof body.name !== "string" || (body.parentName !== null && typeof body.parentName !== "string")) {
        return Response.json({ ok: false, error: "name and parentName are required" }, { status: 400 });
      }
      return Response.json({ ok: true, folder: store.moveGroup(body.name, body.parentName) });
    } catch (error) {
      return Response.json({ ok: false, error: msg(error) }, { status: 400 });
    }
  }

  if (pathname === "/ui/api/groups/delete" && req.method === "POST") {
    if (remote) return Response.json({ ok: false, error: "remote mode: not supported" }, { status: 400 });
    try {
      const body = (await req.json()) as { name?: unknown };
      const name = String(body.name ?? "").trim();
      if (!name) return Response.json({ ok: false, error: "group name required" }, { status: 400 });
      return Response.json({ ok: true, ungrouped: store.deleteGroup(name) });
    } catch (e) {
      return Response.json({ ok: false, error: msg(e) }, { status: 500 });
    }
  }

  if (pathname === "/ui/api/groups/extensions" && (req.method === "GET" || req.method === "POST")) {
    if (remote) return Response.json({ ok: false, error: "remote mode: not supported" }, { status: 400 });
    try {
      if (req.method === "GET") {
        if (options.cloudBrowser) {
          const folders = (await options.cloudConnection!.client.listFolders()).folders;
          return Response.json({
            ok: true,
            groups: folders
              .filter((folder) => !folder.archivedAt)
              .map((folder) => ({
                name: folder.name,
                extensions: folder.extensionDefaults ?? [],
                permission: folder.permission,
              })),
          });
        }
        return Response.json({
          ok: true,
          groups: store.listGroupExtensionDefaults().map((group) => ({ ...group, permission: "edit" as const })),
        });
      }

      const rejected = rejectUntrustedJsonMutation(req);
      if (rejected) return rejected;
      const body = (await req.json()) as { group?: unknown; extensions?: unknown };
      const group = String(body.group ?? "").trim();
      const extensions = Array.isArray(body.extensions) ? body.extensions.map(String) : null;
      if (!group || !extensions) {
        return Response.json({ ok: false, error: "group and extensions are required" }, { status: 400 });
      }
      if (options.cloudBrowser) {
        return Response.json(await options.cloudConnection!.client.setFolderExtensionDefaults(group, extensions));
      }
      return Response.json({ ok: true, updatedCount: store.setGroupExtensionDefaults(group, extensions) });
    } catch (error) {
      const status = error instanceof CloudApiError
        ? error.status
        : error instanceof CloudRequestError ? 502 : 500;
      return Response.json({ ok: false, error: msg(error) }, { status });
    }
  }

  // --- Extensions registry (list / icon / install / upload / config / upgrade / delete) ---
  if (pathname === "/ui/api/extensions" && req.method === "GET") {
    const profiles = store.listProfiles();
    const list = await Promise.all(
      store.listExtensions().map(async (e) => {
        const firefox = isFirefoxAddonId(e.id);
        let name = e.name;
        let version = e.version;
        let description = e.description;
        let chromiumId = e.chromiumId;
        if (e.loadDir && existsSync(e.loadDir) && (!version || (!firefox && !chromiumId))) {
          if (firefox) {
            const meta = await readFirefoxAddonMeta(e.loadDir, name || e.id);
            name = name || meta.name;
            version = version || meta.version;
            description = description || meta.description;
          } else {
            const meta = readManifestMeta(e.loadDir, name || e.id);
            name = name || meta.name;
            version = version || meta.version;
            description = description || meta.description;
            chromiumId = chromiumId || meta.chromiumId || "";
          }
          if (version !== e.version || description !== e.description || chromiumId !== e.chromiumId) {
            store.updateExtensionMetadata(e.id, { name, version, description, chromiumId });
          }
        }
        const icon = await readExtensionIcon(e.loadDir, firefox);
        const defaultProvider = e.sourceType === "chrome_store"
          ? "Chrome Web Store"
          : e.sourceType === "amo"
            ? "Firefox Add-ons"
            : firefox
              ? "Firefox Add-ons"
              : "本地安装包";
        return {
          id: e.id,
          name,
          engine: firefox ? ("firefox" as const) : ("chromium" as const),
          version,
          description,
          provider: e.provider || defaultProvider,
          sourceType: e.sourceType,
          sourceUrl: e.sourceUrl,
          chromiumId,
          enabled: e.enabled,
          scopeMode: e.scopeMode,
          scopeValues: e.scopeValues,
          tempScopeMode: e.tempScopeMode,
          tempScopeValues: e.tempScopeValues,
          pinPolicy: e.pinPolicy,
          enablePolicy: e.enablePolicy,
          hasIcon: !!icon,
          iconUrl: icon ? `/ui/api/extensions/${encodeURIComponent(e.id)}/icon?v=${encodeURIComponent(version || String(e.createdAt))}` : "",
          matchedCount: store.countExtensionMatchedProfiles(e, profiles),
          createdAt: e.createdAt,
        };
      }),
    );
    return Response.json({ ok: true, extensions: list });
  }

  const extIconMatch = pathname.match(/^\/ui\/api\/extensions\/([^/]+)\/icon$/);
  if (extIconMatch && req.method === "GET") {
    const id = decodeURIComponent(extIconMatch[1]!);
    const ext = store.getExtension(id);
    if (!ext) return new Response("Not Found", { status: 404 });
    const icon = await readExtensionIcon(ext.loadDir, isFirefoxAddonId(id));
    if (!icon) return new Response("Not Found", { status: 404 });
    return new Response(new Blob([new Uint8Array(icon.bytes)], { type: icon.mime }), {
      status: 200,
      headers: {
        "Content-Type": icon.mime,
        "Cache-Control": "no-cache",
      },
    });
  }

  if (pathname === "/ui/api/extensions/web-store" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    if (remote) return Response.json({ ok: false, error: "remote mode: not supported" }, { status: 400 });
    let source: string;
    let id: string;
    let amo = false;
    try {
      const body = (await req.json()) as { source?: unknown };
      source = String(body.source ?? "").trim();
      amo = isAmoSource(source);
      id = amo ? "" : parseWebStoreExtensionId(source);
      if (!id) parseAmoSlug(source);
    } catch (error) {
      return Response.json({ ok: false, error: msg(error) }, { status: 400 });
    }
    const existing = id ? store.getExtension(id) : null;
    if (existing) {
      return Response.json({
        ok: true,
        installed: { id: existing.id, name: existing.name },
        alreadyInstalled: true,
      });
    }
    try {
      // An addons.mozilla.org link names a slug; its add-on ID is known only after the lookup.
      const installed = id
        ? await installWebStoreExtension(source, options.paths?.extensions, options.extensionFetch)
        : await installAmoAddon(source, options.paths?.extensions, options.extensionFetch);
      const alreadyInstalled = !id && !!store.getExtension(installed.id);
      id = installed.id;
      try {
        store.addExtension({
          id,
          name: installed.name,
          loadDir: installed.loadDir,
          version: installed.version ?? "",
          description: installed.description ?? "",
          provider: amo ? "Firefox Add-ons" : "Chrome Web Store",
          sourceType: amo ? "amo" : "chrome_store",
          sourceUrl: source,
          chromiumId: installed.chromiumId ?? (amo ? "" : id),
          enabled: true,
          scopeMode: "all",
        });
      } catch (error) {
        removeExtensionFiles(id, options.paths?.extensions);
        throw error;
      }
      return Response.json({
        ok: true,
        installed: { id, name: installed.name, version: installed.version ?? "" },
        alreadyInstalled,
      });
    } catch (error) {
      return Response.json({ ok: false, error: msg(error) }, { status: 500 });
    }
  }

  if (pathname === "/ui/api/extensions/upload" && req.method === "POST") {
    // A page on another site can post a form here without a preflight; an add-on names its own ID.
    const origin = req.headers.get("origin");
    if (origin && origin !== new URL(req.url).origin) {
      return Response.json({ ok: false, error: "cross-origin requests are forbidden" }, { status: 403 });
    }
    if (remote) return Response.json({ ok: false, error: "remote mode: not supported" }, { status: 400 });
    try {
      const form = await req.formData();
      const upgradeId = String(form.get("upgradeId") ?? "").trim();
      if (upgradeId) {
        const existing = store.getExtension(upgradeId);
        if (!existing) return Response.json({ ok: false, error: "unknown extension" }, { status: 404 });
        let uploadedFile: File | null = null;
        for (const [, value] of form) {
          if (value instanceof File) { uploadedFile = value; break; }
        }
        if (!uploadedFile) return Response.json({ ok: false, error: "no files uploaded" }, { status: 400 });
        const bytes = new Uint8Array(await uploadedFile.arrayBuffer());
        const fallback = uploadedFile.name.replace(/\.(zip|crx|xpi)$/i, "");
        const expectFirefox = isFirefoxAddonId(upgradeId);
        const isXpi = /\.xpi$/i.test(uploadedFile.name);
        if (expectFirefox !== isXpi) {
          return Response.json(
            { ok: false, error: expectFirefox ? "please upload a .xpi Firefox add-on package" : "please upload a .zip or .crx Chrome extension package" },
            { status: 400 },
          );
        }
        const upgraded = await upgradeLocalExtension(upgradeId, bytes, fallback, expectFirefox, options.paths?.extensions);
        store.addExtension({
          id: upgradeId,
          name: upgraded.name,
          loadDir: upgraded.loadDir,
          version: upgraded.version ?? "",
          description: upgraded.description ?? "",
          chromiumId: upgraded.chromiumId ?? existing.chromiumId,
        });
        return Response.json({
          ok: true,
          upgraded: { id: upgradeId, name: upgraded.name, version: upgraded.version ?? "" },
        });
      }
      const installed: Array<{ id: string; name: string }> = [];
      for (const [, value] of form) {
        if (!(value instanceof File)) continue;
        const bytes = new Uint8Array(await value.arrayBuffer());
        const fallback = value.name.replace(/\.(zip|crx|xpi)$/i, "");
        const chromeId = "ext" + crypto.randomUUID().replace(/-/g, "").slice(0, 12);
        const isXpi = /\.xpi$/i.test(value.name);
        const res = isXpi
          ? await installFirefoxAddon(bytes, fallback, options.paths?.extensions)
          : { id: chromeId, ...await installExtension(bytes, chromeId, fallback, options.paths?.extensions) };
        store.addExtension({
          id: res.id,
          name: res.name,
          loadDir: res.loadDir,
          version: res.version ?? "",
          description: res.description ?? "",
          provider: isXpi ? "Firefox Add-ons" : "本地安装包",
          sourceType: "upload",
          chromiumId: res.chromiumId ?? "",
          enabled: true,
          scopeMode: "all",
        });
        installed.push({ id: res.id, name: res.name });
      }
      if (!installed.length) return Response.json({ ok: false, error: "no files uploaded" }, { status: 400 });
      return Response.json({ ok: true, installed });
    } catch (e) {
      return Response.json({ ok: false, error: msg(e) }, { status: 500 });
    }
  }

  if (pathname === "/ui/api/extensions/config" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    if (remote) return Response.json({ ok: false, error: "remote mode: not supported" }, { status: 400 });
    try {
      const body = (await req.json()) as {
        id?: unknown;
        ids?: unknown;
        enabled?: unknown;
        scopeMode?: unknown;
        scopeValues?: unknown;
        tempScopeMode?: unknown;
        tempScopeValues?: unknown;
        pinPolicy?: unknown;
        enablePolicy?: unknown;
      };
      const targetIds = Array.isArray(body.ids)
        ? body.ids.map(String).map((s) => s.trim()).filter(Boolean)
        : body.id
          ? [String(body.id).trim()]
          : [];
      if (!targetIds.length) return Response.json({ ok: false, error: "extension id required" }, { status: 400 });
      const patch: {
        enabled?: boolean;
        scopeMode?: ExtensionScopeMode;
        scopeValues?: string[];
        tempScopeMode?: ExtensionTempScopeMode;
        tempScopeValues?: string[];
        pinPolicy?: ExtensionPinPolicy;
        enablePolicy?: ExtensionEnablePolicy;
      } = {};
      if (typeof body.enabled === "boolean") patch.enabled = body.enabled;
      if (body.scopeMode !== undefined) {
        if (body.scopeMode !== "all" && body.scopeMode !== "groups" && body.scopeMode !== "platforms" && body.scopeMode !== "profiles") {
          return Response.json({ ok: false, error: "invalid scopeMode" }, { status: 400 });
        }
        patch.scopeMode = body.scopeMode;
      }
      if (body.scopeValues !== undefined) {
        if (!Array.isArray(body.scopeValues)) return Response.json({ ok: false, error: "scopeValues must be an array" }, { status: 400 });
        patch.scopeValues = body.scopeValues.map(String);
      }
      if (body.tempScopeMode !== undefined) {
        if (body.tempScopeMode !== "none" && body.tempScopeMode !== "all" && body.tempScopeMode !== "profiles") {
          return Response.json({ ok: false, error: "invalid tempScopeMode" }, { status: 400 });
        }
        patch.tempScopeMode = body.tempScopeMode;
      }
      if (body.tempScopeValues !== undefined) {
        if (!Array.isArray(body.tempScopeValues)) return Response.json({ ok: false, error: "tempScopeValues must be an array" }, { status: 400 });
        patch.tempScopeValues = body.tempScopeValues.map(String);
      }
      if (body.pinPolicy !== undefined) {
        if (body.pinPolicy !== "none" && body.pinPolicy !== "pin" && body.pinPolicy !== "unpin") {
          return Response.json({ ok: false, error: "invalid pinPolicy" }, { status: 400 });
        }
        patch.pinPolicy = body.pinPolicy;
      }
      if (body.enablePolicy !== undefined) {
        if (body.enablePolicy !== "none" && body.enablePolicy !== "auto_enable" && body.enablePolicy !== "auto_disable") {
          return Response.json({ ok: false, error: "invalid enablePolicy" }, { status: 400 });
        }
        patch.enablePolicy = body.enablePolicy;
      }
      const updated = store.updateExtensionConfig(targetIds, patch);
      return Response.json({ ok: true, updated });
    } catch (e) {
      return Response.json({ ok: false, error: msg(e) }, { status: 500 });
    }
  }

  if (pathname === "/ui/api/extensions/check-update" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    if (remote) return Response.json({ ok: false, error: "remote mode: not supported" }, { status: 400 });
    try {
      const body = (await req.json()) as { id?: unknown };
      const id = String(body.id ?? "").trim();
      if (!id) return Response.json({ ok: false, error: "extension id required" }, { status: 400 });
      const ext = store.getExtension(id);
      if (!ext) return Response.json({ ok: false, error: "unknown extension" }, { status: 404 });
      if (ext.sourceType === "upload") {
        return Response.json({
          ok: true,
          id: ext.id,
          sourceType: "upload",
          currentVersion: ext.version,
          latestVersion: "",
          hasUpdate: false,
        });
      }
      const check = ext.sourceType === "amo" || isFirefoxAddonId(ext.id)
        ? await checkAmoUpdate(ext.sourceUrl || ext.id, ext.version, options.extensionFetch)
        : await checkWebStoreUpdate(ext.id, ext.version, options.extensionFetch);
      return Response.json({ ok: true, id: ext.id, sourceType: ext.sourceType, ...check });
    } catch (e) {
      return Response.json({ ok: false, error: msg(e) }, { status: 500 });
    }
  }

  if (pathname === "/ui/api/extensions/upgrade" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    if (remote) return Response.json({ ok: false, error: "remote mode: not supported" }, { status: 400 });
    try {
      const body = (await req.json()) as { id?: unknown; ids?: unknown };
      const targetIds = Array.isArray(body.ids)
        ? body.ids.map(String).map((s) => s.trim()).filter(Boolean)
        : body.id
          ? [String(body.id).trim()]
          : [];
      if (!targetIds.length) return Response.json({ ok: false, error: "extension id required" }, { status: 400 });
      const results: Array<{
        id: string;
        name: string;
        status: "upgraded" | "up_to_date" | "skipped_local" | "failed";
        previousVersion?: string;
        version?: string;
        error?: string;
      }> = [];
      for (const id of targetIds) {
        const ext = store.getExtension(id);
        if (!ext) {
          results.push({ id, name: id, status: "failed", error: "unknown extension" });
          continue;
        }
        if (ext.sourceType === "upload") {
          results.push({ id, name: ext.name, status: "skipped_local", previousVersion: ext.version, version: ext.version });
          continue;
        }
        try {
          const isAmo = ext.sourceType === "amo" || isFirefoxAddonId(ext.id);
          const check = isAmo
            ? await checkAmoUpdate(ext.sourceUrl || ext.id, ext.version, options.extensionFetch)
            : await checkWebStoreUpdate(ext.id, ext.version, options.extensionFetch);
          if (!check.hasUpdate && ext.version) {
            results.push({ id, name: ext.name, status: "up_to_date", previousVersion: ext.version, version: check.latestVersion });
            continue;
          }
          const installed = isAmo
            ? await installAmoAddon(ext.sourceUrl || `https://addons.mozilla.org/en-US/firefox/addon/${encodeURIComponent(ext.id)}/`, options.paths?.extensions, options.extensionFetch)
            : await installWebStoreExtension(ext.id, options.paths?.extensions, options.extensionFetch);
          store.addExtension({
            id: ext.id,
            name: installed.name,
            loadDir: installed.loadDir,
            version: installed.version ?? check.latestVersion,
            description: installed.description ?? ext.description,
            chromiumId: installed.chromiumId ?? ext.chromiumId,
          });
          results.push({
            id,
            name: installed.name,
            status: "upgraded",
            previousVersion: ext.version,
            version: installed.version ?? check.latestVersion,
          });
        } catch (err) {
          results.push({ id, name: ext.name, status: "failed", previousVersion: ext.version, error: msg(err) });
        }
      }
      return Response.json({ ok: true, results });
    } catch (e) {
      return Response.json({ ok: false, error: msg(e) }, { status: 500 });
    }
  }

  if (pathname === "/ui/api/extensions/delete" && req.method === "POST") {
    if (remote) return Response.json({ ok: false, error: "remote mode: not supported" }, { status: 400 });
    try {
      const body = (await req.json()) as { id?: unknown; ids?: unknown };
      const targetIds = Array.isArray(body.ids)
        ? body.ids.map(String).map((s) => s.trim()).filter(Boolean)
        : body.id
          ? [String(body.id).trim()]
          : [];
      if (!targetIds.length) return Response.json({ ok: false, error: "extension id required" }, { status: 400 });
      const targetSet = new Set(targetIds);
      const liveIds = store.listProfiles()
        .filter((profile) => {
          if (!store.getLaunch(profile.id)) return false;
          if ((profile.extensions ?? []).some((eid) => targetSet.has(eid))) return true;
          const resolved = store.resolveProfileExtensions(profile);
          return resolved.loadable.some((ext) => targetSet.has(ext.id));
        })
        .map((profile) => profile.id);
      if (liveIds.length > 0) {
        return Response.json(
          { ok: false, error: `extension is assigned to open profile(s) ${liveIds.join(", ")}; close them before deleting it` },
          { status: 409 },
        );
      }
      for (const id of targetIds) {
        store.unassignExtension(id); // drop it from any profile that had it
        store.deleteExtension(id);
        removeExtensionFiles(id, options.paths?.extensions);
      }
      return Response.json({ ok: true, deleted: targetIds.length });
    } catch (e) {
      return Response.json({ ok: false, error: msg(e) }, { status: 500 });
    }
  }

  // Bulk assign / unassign one extension across many selected profiles.
  if (pathname === "/ui/api/profiles/extensions" && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    if (remote) return Response.json({ ok: false, error: "remote mode: not supported" }, { status: 400 });
    try {
      const body = (await req.json()) as { ids?: unknown; extensionId?: unknown; op?: unknown };
      const ids = Array.isArray(body.ids) ? body.ids.map(String) : [];
      const extId = String(body.extensionId ?? "").trim();
      const add = body.op !== "remove";
      if (!ids.length || !extId) return Response.json({ ok: false, error: "ids and extensionId required" }, { status: 400 });
      if (add && !store.getExtension(extId)) return Response.json({ ok: false, error: "unknown extension" }, { status: 404 });
      // A Chrome extension goes only to Chromium profiles and a Firefox add-on only to Firefox profiles.
      const engine = isFirefoxAddonId(extId) ? "firefox" : "chromium";
      const targets = add ? ids.filter((id) => profileEngine(store.getProfile(id)) === engine) : ids;
      // An open browser loads the change at its next start.
      return Response.json({ ok: true, updated: store.assignExtension(targets, extId, add) });
    } catch (e) {
      return Response.json({ ok: false, error: msg(e) }, { status: 500 });
    }
  }

  const timezoneRoute = pathname.match(/^\/ui\/api\/profiles\/([^/]+)\/timezone$/);
  if (timezoneRoute && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    if (remote || options.cloudBrowser) {
      return Response.json({ ok: false, error: "timezone lookup is available for Local profiles only" }, { status: 400 });
    }
    try {
      const id = decodeURIComponent(timezoneRoute[1]!);
      if (!isSafeProfileId(id)) return Response.json({ ok: false, error: PROFILE_ID_ERROR }, { status: 400 });
      const profile = store.getProfile(id);
      if (!profile) return Response.json({ ok: false, error: "no such profile" }, { status: 404 });
      if (profile.proxyError) return Response.json({ ok: false, error: "Fix or remove the invalid proxy before setting the timezone." }, { status: 400 });
      const location = await lookupExitLocation(profile.proxy, options.timezoneFetch);
      if (!location) return Response.json({ ok: false, error: "Could not determine the connection timezone. The saved timezone is unchanged." }, { status: 502 });
      const current = store.getProfile(id);
      if (!current || current.proxyError || JSON.stringify(current.proxy) !== JSON.stringify(profile.proxy)) {
        return Response.json({ ok: false, error: "Profile connection changed. Reopen Edit and try again." }, { status: 409 });
      }
      current.timezone = location.timezone;
      delete current.timezoneManual;
      current.locale = localeForCountry(location.country) ?? localeForTimezone(location.timezone);
      syncFirefoxTimezone(current);
      store.upsertProfile(current);
      return Response.json({ ok: true, timezone: current.timezone, locale: current.locale, ...restartRequired(store, id) });
    } catch (error) {
      return Response.json({ ok: false, error: msg(error) }, { status: 500 });
    }
  }

  // Add cookies to one profile (/profiles/<id>/cookies) or to the selected ones (/profiles/cookies).
  // An open browser gets them now. A closed profile keeps them and its next start sets them before
  // the first page opens: a Local profile in its pending list, a Cloud profile in its Cloud session.
  const cookieRoute = pathname.match(/^\/ui\/api\/profiles\/([^/]+)\/cookies$/);
  if ((cookieRoute || pathname === "/ui/api/profiles/cookies") && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;

    let body: Record<string, unknown>;
    try {
      const parsed = await req.json();
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      body = parsed as Record<string, unknown>;
    } catch {
      return Response.json({ ok: false, error: "invalid cookie request" }, { status: 400 });
    }
    let ids: string[];
    try {
      ids = cookieRoute ? [decodeURIComponent(cookieRoute[1]!)] : Array.isArray(body.ids) ? [...new Set(body.ids.map(String))] : [];
    } catch {
      return Response.json({ ok: false, error: PROFILE_ID_ERROR }, { status: 400 });
    }
    if (!ids.length) return Response.json({ ok: false, error: "no profiles selected" }, { status: 400 });
    if (!ids.every(isSafeProfileId)) return Response.json({ ok: false, error: PROFILE_ID_ERROR }, { status: 400 });

    let cookies: CookieRecord[];
    if (typeof body.text === "string") {
      try {
        cookies = parseCookieText(body.text);
      } catch (error) {
        return Response.json({ ok: false, error: msg(error) }, { status: 400 });
      }
    } else {
      const cookie = singleCookie(body);
      if (typeof cookie === "string") return Response.json({ ok: false, error: cookie }, { status: 400 });
      cookies = [cookie];
    }

    const setCookies = options.setCookies ?? defaultSetCookies;
    let live = 0;
    let nextStart = 0;
    const errors: Array<{ id: string; error: string; status: number }> = [];
    for (const id of ids) {
      try {
        const launch = store.getLaunch(id);
        if (launch) {
          if (!await launcher.certifiedActive(id).catch(() => false) || !store.getLaunch(id)?.ws) {
            errors.push({ id, error: "profile browser is not open", status: 409 });
            continue;
          }
          const engine = launch.engine === "firefox" || profileEngine(store.getProfile(id)) === "firefox" ? "firefox" : "chromium";
          try {
            await setCookies(store.getLaunch(id)!.ws, cookiesForEngine(cookies, engine));
          } catch {
            // The worker error can quote the cookie value.
            errors.push({ id, error: "cookie could not be added", status: 500 });
            continue;
          }
          live++;
        } else if (options.cloudBrowser) {
          if (!options.cloudConnection) {
            errors.push({ id, error: "MlioNix Cloud connection is unavailable", status: 503 });
            continue;
          }
          // A newer session this device still has to upload would be replaced by the Cloud copy.
          if (options.cloudBrowser.sessionSettled?.(id) === false) {
            errors.push({ id, error: "This device has a newer session of this profile that is not in Cloud yet. Open the profile once, then add the cookies.", status: 409 });
            continue;
          }
          await new CloudProfileEditor(options.cloudConnection.client, store, options.timezoneFetch).addSessionCookies(id, cookies);
          nextStart++;
        } else if (remote) {
          errors.push({ id, error: "profile browser is not open", status: 409 });
        } else {
          if (!store.getProfile(id)) {
            errors.push({ id, error: "no such profile", status: 404 });
            continue;
          }
          store.addPendingCookies(id, cookies);
          nextStart++;
        }
      } catch (error) {
        errors.push({ id, error: msg(error), status: options.cloudBrowser ? cloudProfileEditorErrorStatus(error) : 500 });
      }
    }
    if (cookieRoute) {
      const error = errors[0];
      if (error) return Response.json({ ok: false, error: error.error }, { status: error.status });
      return Response.json(live ? { ok: true, applied: "now", count: cookies.length } : { ok: true, applied: "next-start", count: cookies.length });
    }
    return Response.json({
      ok: errors.length === 0, count: cookies.length, live, nextStart,
      errors: errors.map(({ id, error }) => ({ id, error })),
    });
  }

  // Cookies a closed Local profile sets at its next start: list them (domain and name only) or remove them.
  const pendingCookieRoute = pathname.match(/^\/ui\/api\/profiles\/([^/]+)\/pending-cookies(\/clear)?$/);
  if (pendingCookieRoute && (pendingCookieRoute[2] ? req.method === "POST" : req.method === "GET")) {
    if (req.method === "POST") {
      const rejected = rejectUntrustedJsonMutation(req);
      if (rejected) return rejected;
    }
    let id: string;
    try {
      id = decodeURIComponent(pendingCookieRoute[1]!);
    } catch {
      return Response.json({ ok: false, error: PROFILE_ID_ERROR }, { status: 400 });
    }
    if (!isSafeProfileId(id)) return Response.json({ ok: false, error: PROFILE_ID_ERROR }, { status: 400 });
    if (!store.getProfile(id)) return Response.json({ ok: false, error: "no such profile" }, { status: 404 });
    const pending = store.getPendingCookies(id);
    if (pendingCookieRoute[2]) {
      store.clearPendingCookies(id, pending);
      return Response.json({ ok: true, removed: pending.length });
    }
    return noStoreJson({ ok: true, cookies: pending.map(({ domain, name }) => ({ domain, name })) });
  }

  // Check a single profile's stored proxy (with full stored credentials) sequentially for Batch Check (F4).
  const singleProxyCheck = pathname.match(/^\/ui\/api\/profiles\/([^/]+)\/check-proxy$/);
  if (singleProxyCheck && req.method === "POST") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    let id: string;
    try {
      id = decodeURIComponent(singleProxyCheck[1]!);
    } catch {
      return noStoreJson({ ok: false, error: PROFILE_ID_ERROR }, 400);
    }
    if (!isSafeProfileId(id)) return noStoreJson({ ok: false, error: PROFILE_ID_ERROR }, 400);

    let p = store.getProfile(id);
    if (!p && options.cloudBrowser && options.cloudConnection) {
      try {
        const editor = new CloudProfileEditor(options.cloudConnection.client, store, options.timezoneFetch);
        const detail = await editor.get(id);
        if (detail.proxy) {
          const parsed = parseMoreLoginProxy(`${detail.proxyType || "http"}://${detail.proxy}`, "auto");
          p = { proxy: { type: parsed.type, host: parsed.host, port: parsed.port, user: parsed.user, pass: parsed.pass } } as Profile;
        } else {
          p = { proxy: null, ...(detail.proxyError ? { proxyError: detail.proxyError } : {}) } as Profile;
        }
      } catch (error) {
        return noStoreJson({ ok: false, error: msg(error) }, cloudProfileEditorErrorStatus(error));
      }
    }
    if (!p) return noStoreJson({ ok: false, error: "no such profile" }, 404);
    const checkedAt = Date.now();
    if (p.proxyError) {
      const result: StoredProxyCheckStatus = { status: "failed", reason: "invalid_proxy", checkedAt };
      store.setProxyCheckStatus(id, result);
      return noStoreJson({ ok: true, result });
    }
    if (!p.proxy) {
      store.setProxyCheckStatus(id, null);
      return noStoreJson({ ok: true, missing: true });
    }
    try {
      const body = (await req.json().catch(() => ({}))) as { ipChannel?: unknown };
      const channel = resolveEffectiveIpChannel(store, id, body.ipChannel);
      const checker = options.proxyCheck ?? ((spec: ProxySpec) => checkAnyProxySpec(spec, channel));
      const res = await checker(p.proxy);
      const result: StoredProxyCheckStatus = {
        status: res.status,
        ...(res.ip ? { ip: res.ip } : {}),
        ...(res.country ? { country: res.country } : {}),
        ...(res.region ? { region: res.region } : {}),
        ...(res.city ? { city: res.city } : {}),
        ...(res.reason ? { reason: res.reason } : {}),
        checkedAt: Date.now(),
      };
      store.setProxyCheckStatus(id, result);
      return noStoreJson({ ok: true, result });
    } catch (error) {
      const result: StoredProxyCheckStatus = { status: "failed", reason: "connection_failed", checkedAt: Date.now() };
      store.setProxyCheckStatus(id, result);
      return noStoreJson({ ok: true, result, detail: msg(error) });
    }
  }

  // Open the MlioNix fingerprint test in a new tab of a running profile. Only these pages can be opened.
  const fingerprintCheck = pathname.match(/^\/ui\/api\/profiles\/([^/]+)\/check-fingerprint$/);
  if (fingerprintCheck && req.method === "POST") {
    const id = decodeURIComponent(fingerprintCheck[1]!);
    const body = await req.json().catch(() => ({})) as { page?: unknown };
    const pages: Record<string, string> = {
      en: "https://mlionix.com/check/",
      ru: "https://mlionix.com/ru/fingerprint-test/",
      "zh-cn": "https://mlionix.com/zh-cn/fingerprint-test/",
    };
    const url = pages[typeof body.page === "string" ? body.page : "en"] ?? pages.en!;
    if (!await launcher.certifiedActive(id).catch(() => false)) {
      return Response.json({ ok: false, error: "profile browser is not open" }, { status: 409 });
    }
    const launch = store.getLaunch(id);
    if (!launch?.ws) {
      return Response.json({ ok: false, error: "profile browser is not open" }, { status: 409 });
    }
    try {
      await launcher.navigate(launch.ws, [url], false);
      return Response.json({ ok: true });
    } catch (e) {
      return Response.json({ ok: false, error: msg(e) }, { status: 500 });
    }
  }

  // Bring a running profile's browser window to the foreground.
  const raise = pathname.match(/^\/ui\/api\/profiles\/([^/]+)\/raise$/);
  if (raise && req.method === "POST") {
    // Raising the window is a purely LOCAL operation (the browser runs on this operator in both
    // modes; bringToFront uses the local launch record + CDP), so it works in remote mode too.
    try {
      return Response.json({ ok: true, ...await launcher.bringToFront(decodeURIComponent(raise[1]!)) });
    } catch (e) {
      return Response.json({ ok: false, error: msg(e) }, { status: 500 });
    }
  }

  // Live 2FA code (TOTP) for a profile — the authenticator. Returns only the
  // current code (never the secret), so the redacted list can offer quick-copy.
  const totp = pathname.match(/^\/ui\/api\/profiles\/([^/]+)\/totp$/);
  if (totp && req.method === "GET") {
    const p = store.getProfile(decodeURIComponent(totp[1]!));
    if (!p) return Response.json({ ok: false, error: "no such profile" }, { status: 404 });
    const r = generateTotp(p.twofa ?? "");
    if (!r) return Response.json({ ok: true, code: null });
    return Response.json({ ok: true, code: r.code, secondsRemaining: r.secondsRemaining, period: r.period });
  }

  // Single-profile edit detail (WITH secrets) for the Edit modal.
  const single = pathname.match(/^\/ui\/api\/profiles\/([^/]+)$/);
  if (single && req.method === "GET") {
    const id = decodeURIComponent(single[1]!);
    if (options.cloudBrowser) {
      // A profile open on THIS device is edited live: its decrypted copy in the
      // local cache is the session writer's source of truth, and the checkpoint
      // and close syncs push the whole profile — edited fields included — back
      // to Cloud. No expectedVersion handshake applies on this path, and no
      // Cloud connection is needed — so this branch stays ahead of that guard.
      if (options.cloudBrowser.canEditLive?.(id) === true) {
        const live = store.getProfile(id);
        if (!live) return Response.json({ ok: false, error: "no such profile" }, { status: 404 });
        const localNote = store.getLocalNote(id);
        return Response.json({ ok: true, profile: { ...profileEditView(live), ...(localNote ? { notes: localNote } : {}), liveEdit: true } });
      }
      if (!options.cloudConnection) {
        return Response.json({ ok: false, error: "MlioNix Cloud connection is unavailable" }, { status: 503 });
      }
      try {
        const editor = new CloudProfileEditor(options.cloudConnection.client, store, options.timezoneFetch);
        const detail = await editor.get(id);
        const localNote = store.getLocalNote(id);
        return Response.json({ ok: true, profile: localNote ? { ...detail, notes: localNote } : detail });
      } catch (error) {
        return Response.json(
          { ok: false, error: msg(error) },
          { status: cloudProfileEditorErrorStatus(error) },
        );
      }
    }
    const p = remote
      ? await remote.getProfile(id).catch(() => null)
      : store.getProfile(id);
    if (!p) return Response.json({ ok: false, error: "no such profile" }, { status: 404 });
    const ipChannel = readProfileIpChannels(store)[p.id] ?? "";
    return Response.json({ ok: true, profile: { ...profileEditView(p), ipChannel } });
  }

  // Apply edits to one profile (Edit modal save).
  const upd = pathname.match(/^\/ui\/api\/profiles\/([^/]+)\/update$/);
  if (upd && req.method === "POST") {
    try {
      const id = decodeURIComponent(upd[1]!);
      if (!isSafeProfileId(id)) return Response.json({ ok: false, error: PROFILE_ID_ERROR }, { status: 400 });
      if (options.cloudBrowser) {
        const rejected = rejectUntrustedJsonMutation(req);
        if (rejected) return rejected;
        const body = (await req.json()) as { expectedVersion?: unknown; set?: unknown };
        const set = body.set && typeof body.set === "object" && !Array.isArray(body.set)
          ? body.set as Record<string, unknown>
          : {};
        if ("notes" in set) {
          store.setLocalNote(id, String(set.notes ?? ""));
          delete set.notes;
          if (Object.keys(set).length === 0) return Response.json({ ok: true });
        }
        // Open on this device → live edit of the local cached copy; the running
        // session's checkpoint/close sync carries the change to Cloud. The
        // coordinator commits through the same transition fence as close.
        if (options.cloudBrowser.canEditLive?.(id) === true) {
          const live = store.getProfile(id);
          if (!live) return Response.json({ ok: false, error: "no such profile" }, { status: 404 });
          // The portable-profile contract carries no custom NO., so accepting
          // one here would only survive until the next open erased it. Ignore
          // it, like the closed-profile Cloud editor does.
          delete set.customNo;
          // The open browser keeps its launch identity; a changed proxy or fingerprint applies at its next start.
          const liveProxyChanged = applyEdits(live, set) && !live.timezoneManual;
          if (liveProxyChanged && live.proxy && !("timezone" in set)) {
            const location = await lookupExitLocation(live.proxy, options.timezoneFetch);
            if (location) live.timezone = location.timezone;
            syncFirefoxTimezone(live);
          } else if (liveProxyChanged && !("timezone" in set)) {
            live.timezone = "";
            syncFirefoxTimezone(live);
          }
          const committed = await (options.cloudBrowser.commitLiveEdit?.(live) ?? Promise.resolve(false));
          if (!committed) {
            return Response.json(
              { ok: false, error: "the browser just closed; reopen Edit before saving" },
              { status: 409 },
            );
          }
          return Response.json({ ok: true, ...restartRequired(store, id) });
        }
        if (body.expectedVersion === undefined) {
          // The dialog was opened against a running profile that has since
          // finished closing — its live-edit path is gone and there is no
          // version to hand the Cloud editor.
          return Response.json(
            { ok: false, error: "the browser just closed; reopen Edit before saving" },
            { status: 409 },
          );
        }
        if (!options.cloudConnection) {
          return Response.json({ ok: false, error: "MlioNix Cloud connection is unavailable" }, { status: 503 });
        }
        const editor = new CloudProfileEditor(options.cloudConnection.client, store, options.timezoneFetch);
        await editor.save(id, body.expectedVersion as number, set);
        return Response.json({ ok: true });
      }
      const body = (await req.json()) as { set?: unknown };
      const set = body.set && typeof body.set === "object" ? (body.set as Record<string, unknown>) : {};
      // Every field saves now, also while the browser is open. That browser keeps the identity it
      // launched with; a changed proxy or fingerprint applies at its next start.
      let p = remote ? await remote.getProfile(id).catch(() => null) : store.getProfile(id);
      if (!p) return Response.json({ ok: false, error: "no such profile" }, { status: 404 });
      let previousGroup = p.group;
      const proxyChanged = applyEdits(p, set);
      // A new proxy gets its exit timezone, like a Cloud edit. A failed lookup keeps the saved one.
      if (!remote && proxyChanged && p.proxy && !("timezone" in set) && !p.timezoneManual) {
        const location = await lookupExitLocation(p.proxy, options.timezoneFetch);
        // Apply the edit to the current copy, so changes saved during the lookup are kept.
        p = store.getProfile(id);
        if (!p) return Response.json({ ok: false, error: "no such profile" }, { status: 404 });
        previousGroup = p.group;
        applyEdits(p, set);
        if (location) {
          p.timezone = location.timezone;
          syncFirefoxTimezone(p);
        }
      }
      if (!remote) store.applyGroupExtensionDefaults(p, previousGroup, "extensions" in set);
      if (remote) await remote.saveProfile(p);
      else {
        store.upsertProfile(p);
        if ("ipChannel" in set) setProfileIpChannelOverride(store, id, set.ipChannel);
        if ("timezone" in set) store.setTimezone(id, p.timezone);
        if ("cores" in set) store.setHardware(id, p.hardware);
      }
      return Response.json({ ok: true, ...(remote ? {} : restartRequired(store, id)) });
    } catch (e) {
      return Response.json(
        { ok: false, error: msg(e) },
        { status: options.cloudBrowser ? cloudProfileEditorErrorStatus(e) : 500 },
      );
    }
  }

  // Explicit one-time migration for imported mobile personas. MlioNix cannot
  // reproduce a phone/tablet coherently with its desktop kernel, but the
  // account/session data remains useful. Preserve it while replacing only the
  // impossible device claim with the closest stable desktop persona.
  const convertMobile = pathname.match(/^\/ui\/api\/profiles\/([^/]+)\/convert-mobile$/);
  if (convertMobile && req.method === "POST") {
    try {
      const id = decodeURIComponent(convertMobile[1]!);
      if (!isSafeProfileId(id)) return Response.json({ ok: false, error: PROFILE_ID_ERROR }, { status: 400 });
      const p = remote ? await remote.getProfile(id).catch(() => null) : store.getProfile(id);
      if (!p) return Response.json({ ok: false, error: "no such profile" }, { status: 404 });
      if (!isMobileUserAgent(p.ua)) {
        return Response.json({ ok: true, changed: false });
      }
      if (!remote && store.getLaunch(id)) {
        return Response.json(
          { ok: false, error: "profile is currently open; close it before converting its device persona" },
          { status: 409 },
        );
      }
      const conversion = convertMobilePersonaToDesktop(p);
      if (remote) await remote.saveProfile(conversion.profile);
      else store.upsertProfile(conversion.profile);
      return Response.json({
        ok: true,
        changed: true,
        platform: conversion.platform,
        resolution: `${conversion.profile.screenWidth}x${conversion.profile.screenHeight}`,
        screenChanged: conversion.screenChanged,
      });
    } catch (e) {
      const error = msg(e);
      const status = /currently open|in use/i.test(error) ? 409 : 500;
      return Response.json({ ok: false, error }, { status });
    }
  }

  const restore = pathname.match(/^\/ui\/api\/profiles\/([^/]+)\/restore-session$/);
  if (restore && req.method === "POST") {
    if (!options.cloudBrowser) {
      return Response.json({ ok: false, error: "Saved sessions are a Cloud feature" }, { status: 400 });
    }
    try {
      const result = await options.cloudBrowser.restoreParkedSession(decodeURIComponent(restore[1]!));
      return result.ok
        ? Response.json({ ok: true, version: result.version })
        : Response.json({ ok: false, error: result.error }, { status: 409 });
    } catch (error) {
      return Response.json({ ok: false, error: msg(error) }, { status: 500 });
    }
  }

  if (req.method === "POST" && pathname === "/ui/api/profiles/clear-cache") {
    const rejected = rejectUntrustedJsonMutation(req);
    if (rejected) return rejected;
    let body: { ids?: unknown; types?: Record<string, boolean> };
    try {
      body = await req.json() as { ids?: unknown; types?: Record<string, boolean> };
    } catch {
      return Response.json({ ok: false, error: "Invalid JSON request" }, { status: 400 });
    }
    const ids = Array.isArray(body.ids) ? body.ids.filter((id): id is string => typeof id === "string" && id.length > 0) : [];
    const types = body.types && typeof body.types === "object" ? body.types : {};
    const results: Record<string, boolean> = {};
    for (const id of ids) {
      const cleared = await launcher.clearProfileData(id, types);
      results[id] = cleared.cleared;
    }
    return Response.json({ ok: true, results });
  }

  const action = pathname.match(/^\/ui\/api\/profiles\/([^/]+)\/(open|close|clear-cache)$/);
  if (action && req.method === "POST") {
    const id = decodeURIComponent(action[1]!);
    if (options.cloudBrowser) {
      try {
        if (action[2] === "open") {
          const result = await options.cloudBrowser.open(id);
          return result.ok
            ? openResponse(store.getProfile(id), result)
            : Response.json({ ok: false, error: result.error ?? "open failed" }, { status: 500 });
        }
        if (action[2] === "close") {
          const result = await options.cloudBrowser.close(id);
          if (result.closed) await reconcileSync();
          return cloudCloseResponse(result);
        }
        return Response.json({ ok: true });
      } catch (error) {
        return Response.json({ ok: false, error: msg(error) }, { status: 500 });
      }
    }
    if (remote) {
      try {
        if (action[2] === "open") {
          const force = new URL(req.url).searchParams.get("force") === "1";
          const profile = remote.getProfile
            ? await remote.getProfile(id).catch(() => null)
            : null;
          const r = await remote.open(id, [], force);
          if (r.ok) return openResponse(profile, r);
          return Response.json(
            { ok: false, error: r.lockedBy ? `in use by ${r.lockedBy}` : (r.error ?? "open failed"), lockedBy: r.lockedBy },
            { status: r.lockedBy ? 409 : 500 },
          );
        }
        if (action[2] === "close") {
          const closed = await remote.close(id);
          if (closed) await reconcileSync();
          return closed
            ? Response.json({ ok: true })
            : Response.json({ ok: false, error: "browser teardown unconfirmed" }, { status: 500 });
        }
        return Response.json({ ok: true }); // clear-cache: not applicable in remote mode
      } catch (e) {
        return Response.json({ ok: false, error: msg(e) }, { status: 500 });
      }
    }
    const profile = store.getProfile(id);
    if (!profile) return Response.json({ ok: false, error: "no such profile" }, { status: 404 });
    try {
      if (action[2] === "open") {
        const r = await launcher.start(id);
        return openResponse(profile, r);
      }
      if (action[2] === "close") {
        const launch = store.getLaunch(id);
        await launcher.captureLocalSession(id);
        const stopped = await launcher.stop(id, launch ?? undefined);
        if (stopped) await reconcileSync();
        return stopped
          ? Response.json({ ok: true })
          : Response.json({ ok: false, error: "browser teardown unconfirmed" }, { status: 500 });
      }
      const r = await launcher.clearCache(id);
      return Response.json({ ok: true, cleared: r.cleared });
    } catch (e) {
      // A preflight refusal says what happened and what to do instead of its bare code.
      return Response.json({ ok: false, error: e instanceof BrowserLaunchError && e.guidance ? e.guidance : msg(e) }, { status: 500 });
    }
  }

  return Response.json({ error: `unknown ui route: ${pathname}` }, { status: 404 });
}

function importOverridesFromForm(form: FormData): ImportOverrides {
  const override: ImportOverrides = {};
  const group = form.get("group");
  if (typeof group === "string" && group.trim()) override.group = group.trim();
  const platform = form.get("platform");
  if (typeof platform === "string" && platform.trim()) override.platform = platform.trim();
  return override;
}
