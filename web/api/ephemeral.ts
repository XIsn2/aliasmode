import { apiJson } from "./http.ts";

// ---- Ephemeral Environments & Temporary Environment SecretBroker ----

export type EphemeralStatus =
  | "REQUESTED"
  | "CREATING"
  | "RUNNING"
  | "STOPPED"
  | "STOP_REQUESTED"
  | "STOPPING"
  | "PURGING"
  | "VERIFYING"
  | "PURGED"
  | "EXPIRED"
  | "ORPHAN_SUSPECTED"
  | "CLEANUP_RETRY"
  | "FAILED_CLEANUP";

export interface UiEphemeralSession {
  sessionId: string;
  profileId: string;
  name: string;
  taskId: string;
  engine: "chromium" | "firefox";
  backingType: "isolated_disk";
  storageRoot: string;
  status: EphemeralStatus;
  deleteOnStop: boolean;
  ttlSeconds: number;
  createdAt: number;
  expiresAt: number;
  stoppedAt: number;
  purgedAt: number;
  pid: number;
  debugPort: number;
  proxyLabel: string;
  attachedSecretCount: number;
  retryCount: number;
  lastError: string;
  receiptId: string;
}

export interface UiCleanupReceipt {
  receiptId: string;
  sessionId: string;
  status: "purged" | "cleanup_retry" | "failed_cleanup";
  purgedAt: number;
  residueScan: "clean" | "residual_detected";
  deletedCategories: string[];
  failedCategories: string[];
  residualPathsCount: number;
  backingType: "isolated_disk";
  createdAt: number;
}

export type TempSecretType =
  | "cookie"
  | "login_token"
  | "api_token"
  | "proxy_credential"
  | "import_file"
  | "password"
  | "totp";

export type TempSecretPolicy =
  | "after_read"
  | "after_success"
  | "after_close"
  | "after_expire";

export type TempSecretStatus =
  | "AVAILABLE"
  | "RESERVED"
  | "CONSUMED"
  | "DISPOSE_PENDING"
  | "DISPOSED"
  | "EXPIRED"
  | "DISPOSE_RETRY"
  | "DISPOSE_FAILED";

export interface TempSecretMetadata {
  secretId: string;
  type: TempSecretType;
  label: string;
  scope: string;
  ownerTaskId: string;
  targetKind: "none" | "main" | "ephemeral";
  targetId: string;
  disposePolicy: TempSecretPolicy;
  maxReads: number;
  readCount: number;
  status: TempSecretStatus;
  version: number;
  createdAt: number;
  expiresAt: number;
  consumedAt: number;
  disposedAt: number;
  disposeReason: string;
  receiptId: string;
}

export interface UiTempEnvAuditEvent {
  eventId: string;
  resourceKind: "ephemeral" | "secret";
  resourceId: string;
  action: string;
  actor: string;
  requestId: string;
  idempotencyKey: string;
  result: string;
  detailCode: string;
  receiptId: string;
  createdAt: number;
}

export async function listEphemeralSessions(): Promise<{
  ok: boolean;
  sessions: UiEphemeralSession[];
  runningCount: number;
}> {
  const path = "/ui/api/ephemeral";
  return apiJson(await fetch(path), path);
}

export async function createEphemeralSession(input: {
  name?: string;
  engine?: "chromium" | "firefox";
  ttlSeconds?: number;
  deleteOnStop?: boolean;
  savedProxyId?: string;
  proxySecretId?: string;
  cookieSecretIds?: string[];
  autoStart?: boolean;
}): Promise<{ ok: boolean; session: UiEphemeralSession; error?: string }> {
  const path = "/ui/api/ephemeral";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    path,
  );
}

export async function startEphemeralSession(
  sessionId: string,
): Promise<{ ok: boolean; session: UiEphemeralSession; error?: string }> {
  const path = `/ui/api/ephemeral/${encodeURIComponent(sessionId)}/start`;
  return apiJson(
    await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }),
    path,
  );
}

export async function completeEphemeralSession(
  sessionId: string,
): Promise<{ ok: boolean; receipt: UiCleanupReceipt; error?: string }> {
  const path = `/ui/api/ephemeral/${encodeURIComponent(sessionId)}/complete`;
  return apiJson(
    await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }),
    path,
  );
}

export async function getEphemeralReceipt(
  sessionId: string,
): Promise<{ ok: boolean; receipt: UiCleanupReceipt; error?: string }> {
  const path = `/ui/api/ephemeral/${encodeURIComponent(sessionId)}/receipt`;
  return apiJson(await fetch(path), path);
}

export async function sweepEphemeralSessions(): Promise<{
  ok: boolean;
  purged: number;
  failed: number;
}> {
  const path = "/ui/api/ephemeral/sweep";
  return apiJson(
    await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }),
    path,
  );
}

export async function listTempSecrets(): Promise<{
  ok: boolean;
  secrets: TempSecretMetadata[];
  availableCount: number;
}> {
  const path = "/ui/api/temp-env/secrets";
  return apiJson(await fetch(path), path);
}

export async function createTempSecret(input: {
  type: TempSecretType;
  label?: string;
  scope?: string;
  disposePolicy: TempSecretPolicy;
  maxReads?: number;
  expiresInSeconds?: number;
  payload: unknown;
  proxyType?: string;
  fileName?: string;
}): Promise<{ ok: boolean; secret: TempSecretMetadata; error?: string }> {
  const path = "/ui/api/temp-env/secrets";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    path,
  );
}

export async function injectTempSecret(
  secretId: string,
  targetKind: "main" | "ephemeral",
  targetId: string,
): Promise<{ ok: boolean; secret?: TempSecretMetadata | null; error?: string }> {
  const path = `/ui/api/temp-env/secrets/${encodeURIComponent(secretId)}/inject`;
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetKind, targetId }),
    }),
    path,
  );
}

export async function disposeTempSecretNow(
  secretId: string,
): Promise<{ ok: boolean; secretId: string; status: string; receiptId: string; alreadyDisposed?: boolean }> {
  const path = `/ui/api/temp-env/secrets/${encodeURIComponent(secretId)}/dispose`;
  return apiJson(
    await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }),
    path,
  );
}

export async function getTempSecretAudit(
  secretId: string,
): Promise<{ ok: boolean; events: UiTempEnvAuditEvent[] }> {
  const path = `/ui/api/temp-env/secrets/${encodeURIComponent(secretId)}/audit`;
  return apiJson(await fetch(path), path);
}


// ---- Temporary Environment Sessions (P0 + P1) ----
export interface UiTempEnvPinnedFingerprint {
  os: "win" | "mac" | "linux";
  engine?: "chromium" | "firefox";
  ua: string;
  resolution: string;
  cpuCores: number;
  webglVendor: string;
  webglRenderer: string;
  noiseSeed: string;
  clientHintsPlatform?: string;
  architecture?: string;
  bitness?: string;
}

export interface UiTempEnvGeoIpAlignment {
  status: "aligned" | "partial" | "unknown";
  resolvedLocale: string;
  resolvedTimezone: string;
  countryCode?: string;
  exitIp?: string;
  conflicts: string[];
  warnings: string[];
}

export interface UiTempEnvSelfCheckItem {
  field: string;
  label: string;
  expected: string;
  actual: string;
  matched: boolean;
  warning?: string;
}

export interface UiTempEnvSelfCheckReport {
  status: "aligned" | "partial" | "unknown";
  checkedAt: number;
  items: UiTempEnvSelfCheckItem[];
  mismatchedFields: string[];
  warnings: string[];
}

export interface UiTempEnvSession {
  sessionId: string;
  name: string;
  os: "win" | "mac" | "linux";
  engine?: "chromium" | "firefox";
  headless: boolean;
  proxySummary: string;
  startupUrlsCount: number;
  status: "LAUNCHING" | "RUNNING" | "CLOSING" | "PURGED" | "CONVERTED" | "CLEANUP_FAILED" | "LAUNCH_FAILED";
  pid: number;
  debugPort: number;
  pinnedFingerprint: UiTempEnvPinnedFingerprint;
  geoipAlignment: UiTempEnvGeoIpAlignment;
  selfCheck: UiTempEnvSelfCheckReport | null;
  cleanupVerified: boolean;
  cleanupError: string;
  convertedProfileId: string;
  idleTtlMs?: number;
  lastActiveAt?: number;
  cdpStealthActive?: boolean;
  cdpSyncedTargets?: number;
  createdAt: number;
  closedAt: number;
}

export type TempEnvHistoryRetention = "24h" | "7d" | "30d" | "manual";

export async function listTempEnvSessions(): Promise<{
  ok: boolean;
  sessions: UiTempEnvSession[];
  runningCount: number;
  activeCount?: number;
  historyCount?: number;
  historyRetention?: TempEnvHistoryRetention;
}> {
  const res = await fetch("/ui/api/temp-env/sessions", { cache: "no-store" });
  return await res.json();
}

export async function deleteTempEnvHistorySession(sessionId: string): Promise<{ ok: boolean; deleted?: boolean; error?: string }> {
  const res = await fetch(`/ui/api/temp-env/sessions/${encodeURIComponent(sessionId)}/delete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return await res.json();
}

export async function clearTempEnvHistory(): Promise<{ ok: boolean; deleted?: number; error?: string }> {
  const res = await fetch("/ui/api/temp-env/sessions/history/clear", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return await res.json();
}

export async function setTempEnvHistoryRetention(
  retention: TempEnvHistoryRetention,
): Promise<{ ok: boolean; retention?: TempEnvHistoryRetention; pruned?: number; error?: string }> {
  const res = await fetch("/ui/api/temp-env/sessions/history/retention", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ retention }),
  });
  return await res.json();
}

export async function createTempEnvSessions(input: {
  os?: "win" | "mac" | "linux";
  engine?: "chromium" | "firefox";
  savedProxyId?: string;
  useProxyPool?: boolean;
  proxyPoolEntryId?: string;
  enableTrafficSplit?: boolean;
  startupUrls?: string[];
  count?: number;
  headless?: boolean;
  explicitLocale?: string;
  explicitTimezone?: string;
  idleTtlMinutes?: number;
}): Promise<{ ok: boolean; sessions?: UiTempEnvSession[]; error?: string; code?: string }> {
  const res = await fetch("/ui/api/temp-env/sessions", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal: AbortSignal.timeout(90_000),
  });
  return await res.json();
}

export async function closeTempEnvSession(sessionId: string): Promise<{ ok: boolean; session?: UiTempEnvSession; error?: string }> {
  const res = await fetch(`/ui/api/temp-env/sessions/${encodeURIComponent(sessionId)}/close`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return await res.json();
}

export async function convertTempEnvSession(
  sessionId: string,
  opts?: { name?: string; group?: string },
): Promise<{ ok: boolean; session?: UiTempEnvSession; profile?: { id: string; name: string }; error?: string }> {
  const res = await fetch(`/ui/api/temp-env/sessions/${encodeURIComponent(sessionId)}/convert`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(opts ?? {}),
  });
  return await res.json();
}

export async function runTempEnvSelfCheck(sessionId: string): Promise<{ ok: boolean; session?: UiTempEnvSession; error?: string }> {
  const res = await fetch(`/ui/api/temp-env/sessions/${encodeURIComponent(sessionId)}/self-check`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return await res.json();
}

export function tempEnvLiveStreamUrl(
  sessionId: string,
  opts?: { quality?: number; maxWidth?: number; maxHeight?: number },
): string {
  const params = new URLSearchParams();
  if (opts?.quality) params.set("quality", String(opts.quality));
  if (opts?.maxWidth) params.set("maxWidth", String(opts.maxWidth));
  if (opts?.maxHeight) params.set("maxHeight", String(opts.maxHeight));
  const qs = params.toString();
  return `/ui/api/temp-env/sessions/${encodeURIComponent(sessionId)}/live/stream${qs ? `?${qs}` : ""}`;
}

export async function sendTempEnvLiveAction(
  sessionId: string,
  payload: {
    action: "click" | "wheel" | "navigate" | "back" | "forward" | "reload" | "minimize" | "bringToFront";
    x?: number;
    y?: number;
    deltaY?: number;
    url?: string;
  },
): Promise<{ ok: boolean; error?: string }> {
  const res = await fetch(`/ui/api/temp-env/sessions/${encodeURIComponent(sessionId)}/live/action`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  return await res.json();
}

export async function sendTempEnvClipboardText(
  sessionId: string,
  text: string,
): Promise<{ ok: boolean; usedSecretCount?: number; error?: string }> {
  const res = await fetch(`/ui/api/temp-env/sessions/${encodeURIComponent(sessionId)}/clipboard`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ text }),
  });
  return await res.json();
}

// ---- M2: Zero-Plaintext Vault TOTP / Direct Injection ----

export async function generateTempSecretTotp(secretId: string): Promise<{
  ok: boolean;
  secretId?: string;
  code?: string;
  remainingSeconds?: number;
  period?: number;
  validUntil?: number;
  error?: string;
}> {
  const res = await fetch(`/ui/api/temp-env/secrets/${encodeURIComponent(secretId)}/totp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return await res.json();
}

export async function injectTempSecretToTempEnv(
  secretId: string,
  sessionId: string,
): Promise<{ ok: boolean; secret?: TempSecretMetadata | null; burned?: boolean; error?: string }> {
  const res = await fetch(`/ui/api/temp-env/secrets/${encodeURIComponent(secretId)}/inject-temp`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ sessionId }),
  });
  return await res.json();
}

// ---- M2: Split-Tunneling Proxy Pool ----

export type TempProxyStrategy = "round_robin" | "lowest_latency" | "random";

export interface UiTempProxySplitConfig {
  enabled: boolean;
  blockTelemetry: boolean;
  directStaticAssets: boolean;
  fallbackToProxyOnDirectFail: boolean;
  customBlockDomains: string[];
  customDirectDomains: string[];
  forceProxyDomains: string[];
}

export interface UiTempProxyPoolConfig {
  strategy: TempProxyStrategy;
  split: UiTempProxySplitConfig;
}

export interface UiTempProxyPoolEntry {
  id: string;
  label: string;
  type: "http" | "https" | "socks5";
  host: string;
  port: string;
  user: string;
  hasAuth: boolean;
  enabled: boolean;
  status: "unknown" | "healthy" | "degraded" | "failed";
  latencyMs: number;
  countryCode: string;
  exitIp: string;
  lastCheckedAt: number;
  lastError: string;
  successCount: number;
  failCount: number;
  createdAt: number;
}

export interface UiTempProxyTrafficStats {
  blockedRequests: number;
  directRequests: number;
  proxiedRequests: number;
  fallbackRequests: number;
  directBytes: number;
  proxiedBytes: number;
  updatedAt: number;
}

export async function getTempProxyPool(): Promise<{
  ok: boolean;
  entries: UiTempProxyPoolEntry[];
  config: UiTempProxyPoolConfig;
  stats: UiTempProxyTrafficStats;
  error?: string;
}> {
  const res = await fetch("/ui/api/temp-env/proxy-pool", { cache: "no-store" });
  return await res.json();
}

export async function addTempProxyPoolEntry(input: {
  raw?: string;
  label?: string;
  type?: string;
  host?: string;
  port?: string | number;
  user?: string;
  pass?: string;
}): Promise<{ ok: boolean; entry?: UiTempProxyPoolEntry; error?: string }> {
  const res = await fetch("/ui/api/temp-env/proxy-pool/entries", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return await res.json();
}

export async function importSavedToTempProxyPool(ids?: string[]): Promise<{
  ok: boolean;
  imported?: number;
  skipped?: number;
  entries?: UiTempProxyPoolEntry[];
  error?: string;
}> {
  const res = await fetch("/ui/api/temp-env/proxy-pool/import-saved", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(ids ? { ids } : {}),
  });
  return await res.json();
}

export async function toggleTempProxyPoolEntry(
  id: string,
  enabled: boolean,
): Promise<{ ok: boolean; entry?: UiTempProxyPoolEntry; error?: string }> {
  const res = await fetch(`/ui/api/temp-env/proxy-pool/entries/${encodeURIComponent(id)}/toggle`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ enabled }),
  });
  return await res.json();
}

export async function checkTempProxyPoolEntry(
  id: string,
): Promise<{ ok: boolean; entry?: UiTempProxyPoolEntry; error?: string }> {
  const res = await fetch(`/ui/api/temp-env/proxy-pool/entries/${encodeURIComponent(id)}/check`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return await res.json();
}

export async function checkAllTempProxyPoolEntries(): Promise<{
  ok: boolean;
  entries?: UiTempProxyPoolEntry[];
  error?: string;
}> {
  const res = await fetch("/ui/api/temp-env/proxy-pool/check-all", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return await res.json();
}

export async function deleteTempProxyPoolEntry(id: string): Promise<{ ok: boolean; deleted?: boolean; error?: string }> {
  const res = await fetch(`/ui/api/temp-env/proxy-pool/entries/${encodeURIComponent(id)}/delete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return await res.json();
}

export async function updateTempProxyPoolConfig(patch: {
  strategy?: TempProxyStrategy;
  split?: Partial<UiTempProxySplitConfig>;
}): Promise<{ ok: boolean; config?: UiTempProxyPoolConfig; error?: string }> {
  const res = await fetch("/ui/api/temp-env/proxy-pool/config", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  return await res.json();
}

export async function resetTempProxyPoolStats(): Promise<{
  ok: boolean;
  stats?: UiTempProxyTrafficStats;
  error?: string;
}> {
  const res = await fetch("/ui/api/temp-env/proxy-pool/stats/reset", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return await res.json();
}

// ---- M3: Test Mailbox ----

export type TempMailboxEngine = "cloudflare" | "imap" | "ms_graph";

export interface UiTempMailboxAccount {
  id: string;
  label: string;
  engine: TempMailboxEngine;
  domain?: string;
  address?: string;
  apiBaseUrl?: string;
  imapHost?: string;
  imapPort?: number;
  imapTls?: boolean;
  username?: string;
  clientId?: string;
  tenantId?: string;
  hasSecret: boolean;
  enabled: boolean;
  lastTestedAt: number;
  lastStatus: "unknown" | "ok" | "error";
  lastError: string;
  createdAt: number;
}

export interface UiTempMailboxAlias {
  id: string;
  accountId: string;
  address: string;
  label: string;
  note: string;
  usedSites: string[];
  createdAt: number;
  lastCheckedAt: number;
}

export interface UiTempMailboxMessage {
  id: string;
  accountId: string;
  from: string;
  to: string;
  subject: string;
  date: string;
  timestamp: number;
  textPreview: string;
  textBody: string;
  verificationCodes: string[];
  verificationLinks: string[];
}

export async function getTempMailboxOverview(): Promise<{
  ok: boolean;
  accounts: UiTempMailboxAccount[];
  aliases: UiTempMailboxAlias[];
  error?: string;
}> {
  const res = await fetch("/ui/api/temp-env/mailbox", { cache: "no-store" });
  return await res.json();
}

export async function addTempMailboxAccount(input: {
  label: string;
  engine: TempMailboxEngine;
  domain?: string;
  address?: string;
  apiBaseUrl?: string;
  apiToken?: string;
  imapHost?: string;
  imapPort?: number;
  imapTls?: boolean;
  username?: string;
  password?: string;
  clientId?: string;
  clientSecret?: string;
  tenantId?: string;
  refreshToken?: string;
  accessToken?: string;
}): Promise<{ ok: boolean; account?: UiTempMailboxAccount; error?: string }> {
  const res = await fetch("/ui/api/temp-env/mailbox/accounts", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return await res.json();
}

export async function testTempMailboxAccount(id: string): Promise<{
  ok: boolean;
  account?: UiTempMailboxAccount;
  messageCount?: number;
  error?: string;
}> {
  const res = await fetch(`/ui/api/temp-env/mailbox/accounts/${encodeURIComponent(id)}/test`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return await res.json();
}

export async function deleteTempMailboxAccount(id: string): Promise<{ ok: boolean; deleted?: boolean; error?: string }> {
  const res = await fetch(`/ui/api/temp-env/mailbox/accounts/${encodeURIComponent(id)}/delete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return await res.json();
}

export async function generateTempMailboxAlias(input: {
  accountId: string;
  prefix?: string;
  site?: string;
  note?: string;
  customAddress?: string;
}): Promise<{ ok: boolean; alias?: UiTempMailboxAlias; error?: string }> {
  const res = await fetch("/ui/api/temp-env/mailbox/aliases", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return await res.json();
}

export async function markTempMailboxAliasSite(id: string, site: string): Promise<{ ok: boolean; alias?: UiTempMailboxAlias; error?: string }> {
  const res = await fetch(`/ui/api/temp-env/mailbox/aliases/${encodeURIComponent(id)}/mark-site`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ site }),
  });
  return await res.json();
}

export async function deleteTempMailboxAlias(id: string): Promise<{ ok: boolean; deleted?: boolean; error?: string }> {
  const res = await fetch(`/ui/api/temp-env/mailbox/aliases/${encodeURIComponent(id)}/delete`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return await res.json();
}

export async function checkTempMailboxSiteUsage(site: string): Promise<{
  ok: boolean;
  site: string;
  used: boolean;
  aliases: UiTempMailboxAlias[];
  error?: string;
}> {
  const res = await fetch(`/ui/api/temp-env/mailbox/site-check?site=${encodeURIComponent(site)}`, { cache: "no-store" });
  return await res.json();
}

export async function fetchTempMailboxMessages(input: {
  accountId: string;
  aliasAddress?: string;
  limit?: number;
}): Promise<{ ok: boolean; messages?: UiTempMailboxMessage[]; error?: string }> {
  const res = await fetch("/ui/api/temp-env/mailbox/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  return await res.json();
}

// ---- M3: Network Capture & Reverse Engineering ----

export type TempCaptureReplayFormat = "curl" | "fetch" | "python";

export interface UiCapturedNetworkEntry {
  id: string;
  requestId: string;
  cdpSessionId: string;
  url: string;
  method: string;
  resourceType: string;
  status: number;
  statusText: string;
  mimeType: string;
  requestHeaders: Record<string, string>;
  requestPostData?: string;
  responseHeaders: Record<string, string>;
  responseBody?: string;
  responseBodyTruncated?: boolean;
  responseBodyBase64?: boolean;
  encodedDataLength: number;
  startedAt: number;
  durationMs: number;
  failed?: boolean;
  errorText?: string;
}

export interface UiCaptureSessionSummary {
  sessionId: string;
  label: string;
  active: boolean;
  entryCount: number;
  droppedCount: number;
  attachedTargets: number;
  startedAt: number;
  lastError: string;
}

export async function startTempCapture(sessionId: string): Promise<{ ok: boolean; status?: UiCaptureSessionSummary; error?: string }> {
  const res = await fetch(`/ui/api/temp-env/capture/${encodeURIComponent(sessionId)}/start`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return await res.json();
}

export async function stopTempCapture(sessionId: string): Promise<{ ok: boolean; status?: UiCaptureSessionSummary; error?: string }> {
  const res = await fetch(`/ui/api/temp-env/capture/${encodeURIComponent(sessionId)}/stop`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return await res.json();
}

export async function clearTempCapture(sessionId: string): Promise<{ ok: boolean; status?: UiCaptureSessionSummary; error?: string }> {
  const res = await fetch(`/ui/api/temp-env/capture/${encodeURIComponent(sessionId)}/clear`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  return await res.json();
}

export async function listTempCaptureEntries(
  sessionId: string,
  filter?: { search?: string; type?: string; method?: string; limit?: number },
): Promise<{ ok: boolean; status?: UiCaptureSessionSummary; entries: UiCapturedNetworkEntry[]; error?: string }> {
  const sp = new URLSearchParams();
  if (filter?.search) sp.set("search", filter.search);
  if (filter?.type && filter.type !== "all") sp.set("type", filter.type);
  if (filter?.method && filter.method !== "all") sp.set("method", filter.method);
  if (filter?.limit) sp.set("limit", String(filter.limit));
  const qs = sp.toString();
  const res = await fetch(`/ui/api/temp-env/capture/${encodeURIComponent(sessionId)}/entries${qs ? `?${qs}` : ""}`, {
    cache: "no-store",
  });
  return await res.json();
}

export async function generateTempCaptureReplay(
  sessionId: string,
  entryId: string,
  format: TempCaptureReplayFormat,
  maskSecrets = true,
): Promise<{ ok: boolean; format?: TempCaptureReplayFormat; code?: string; error?: string }> {
  const res = await fetch(`/ui/api/temp-env/capture/${encodeURIComponent(sessionId)}/replay`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ entryId, format, maskSecrets }),
  });
  return await res.json();
}

export function tempCaptureHarExportUrl(sessionId: string, maskSecrets = true): string {
  return `/ui/api/temp-env/capture/${encodeURIComponent(sessionId)}/export/har?mask=${maskSecrets ? "1" : "0"}`;
}

export function tempCaptureMarkdownExportUrl(sessionId: string, maskSecrets = true): string {
  return `/ui/api/temp-env/capture/${encodeURIComponent(sessionId)}/export/markdown?mask=${maskSecrets ? "1" : "0"}`;
}
