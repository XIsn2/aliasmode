import { apiJson } from "./http.ts";

// ---- Ephemeral Environments & Burn-After-Reading SecretBroker ----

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

export type BurnSecretType =
  | "cookie"
  | "login_token"
  | "api_token"
  | "proxy_credential"
  | "import_file";

export type BurnPolicy =
  | "after_read"
  | "after_success"
  | "after_close"
  | "after_expire";

export type BurnSecretStatus =
  | "AVAILABLE"
  | "RESERVED"
  | "CONSUMED"
  | "BURN_PENDING"
  | "BURNED"
  | "EXPIRED"
  | "BURN_RETRY"
  | "BURN_FAILED";

export interface UiBurnSecret {
  secretId: string;
  type: BurnSecretType;
  label: string;
  scope: string;
  ownerTaskId: string;
  targetKind: "none" | "main" | "ephemeral";
  targetId: string;
  burnPolicy: BurnPolicy;
  maxReads: number;
  readCount: number;
  status: BurnSecretStatus;
  version: number;
  createdAt: number;
  expiresAt: number;
  consumedAt: number;
  burnedAt: number;
  burnReason: string;
  receiptId: string;
}

export interface UiBurnAuditEvent {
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

export async function listBurnSecrets(): Promise<{
  ok: boolean;
  secrets: UiBurnSecret[];
  availableCount: number;
}> {
  const path = "/ui/api/secrets";
  return apiJson(await fetch(path), path);
}

export async function createBurnSecret(input: {
  type: BurnSecretType;
  label?: string;
  scope?: string;
  burnPolicy: BurnPolicy;
  maxReads?: number;
  expiresInSeconds?: number;
  payload: unknown;
  proxyType?: string;
  fileName?: string;
}): Promise<{ ok: boolean; secret: UiBurnSecret; error?: string }> {
  const path = "/ui/api/secrets";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    path,
  );
}

export async function injectBurnSecret(
  secretId: string,
  targetKind: "main" | "ephemeral",
  targetId: string,
): Promise<{ ok: boolean; secret?: UiBurnSecret | null; error?: string }> {
  const path = `/ui/api/secrets/${encodeURIComponent(secretId)}/inject`;
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ targetKind, targetId }),
    }),
    path,
  );
}

export async function burnSecretNow(
  secretId: string,
): Promise<{ ok: boolean; secretId: string; status: string; receiptId: string; alreadyBurned?: boolean }> {
  const path = `/ui/api/secrets/${encodeURIComponent(secretId)}/burn`;
  return apiJson(
    await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }),
    path,
  );
}

export async function getBurnSecretAudit(
  secretId: string,
): Promise<{ ok: boolean; events: UiBurnAuditEvent[] }> {
  const path = `/ui/api/secrets/${encodeURIComponent(secretId)}/audit`;
  return apiJson(await fetch(path), path);
}
