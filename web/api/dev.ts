import { apiJson } from "./http.ts";

// ---- Developer & AI Agent Governance (/ui/api/dev/*) -----------------------

export interface UiRateLimitBucket {
  bucket: "read" | "lifecycle" | "mutate" | "high_risk";
  label: string;
  limit: number;
  windowMs: number;
}

export interface UiMcpPolicy {
  readOnly: true;
  lifecycle: boolean;
  pageActions: boolean;
  highRisk: boolean;
  allowCookieExportApi: boolean;
  updatedAt: number;
}

export interface UiLocalApiAuthStatus {
  authRequired: boolean;
  legacyCompatNoAuth: boolean;
  revoked: boolean;
  hasToken: boolean;
  tokenMask: string;
  tokenFilePath: string;
}

export interface UiClientConfigPreview {
  id: "cursor" | "claude-desktop" | "claude" | "codex" | "cline" | "openclaw" | "hermes" | "generic";
  name: string;
  mode: "file" | "cli" | "snippet";
  configPath: string;
  json: string;
  commandSnippet: string;
}

export interface UiDevAuditEvent {
  eventId: string;
  source: "local_api" | "mcp" | "cli";
  actor: string;
  action: string;
  resource: string;
  status: "ok" | "denied" | "error";
  errorCode: string;
  requestId: string;
  idempotencyKey: string;
  detailJson: string;
  createdAt: number;
}

export interface UiDevOverview {
  ok: boolean;
  version: string;
  baseUrl: string;
  auth: UiLocalApiAuthStatus;
  rateLimits: UiRateLimitBucket[];
  mcpPolicy: UiMcpPolicy;
  helperPath: string;
  cliShim: {
    supported: boolean;
    path: string;
    binDir: string;
    installed: boolean;
    inPath: boolean;
  };
  clients: UiClientConfigPreview[];
  skills: { openclawSkillMd: string; hermesSkillJs: string };
  installPrompt: string;
  quickstart: { curl: string; node: string; python: string };
  openApiSpec: Record<string, unknown>;
  llmsTxt: string;
  llmsFullTxt: string;
  audit: UiDevAuditEvent[];
}

export interface UiClientInitResult {
  ok: boolean;
  result: {
    helper: string;
    dryRun: boolean;
    clients: Array<{
      client: string;
      status: "configured" | "not_installed" | "failed" | "dry_run";
      restartRequired: boolean;
      reason?: string;
      targetPath?: string;
      previewJson?: string;
    }>;
  };
}

export async function fetchDevOverview(): Promise<UiDevOverview> {
  const path = "/ui/api/dev/overview";
  return apiJson(await fetch(path), path);
}

export async function revealDevToken(): Promise<{ ok: boolean; token: string }> {
  const path = "/ui/api/dev/token/reveal";
  return apiJson(await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }), path);
}

export async function rotateDevToken(): Promise<{ ok: boolean; token: string; auth: UiLocalApiAuthStatus }> {
  const path = "/ui/api/dev/token/rotate";
  return apiJson(await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }), path);
}

export async function revokeDevToken(): Promise<{ ok: boolean; auth: UiLocalApiAuthStatus }> {
  const path = "/ui/api/dev/token/revoke";
  return apiJson(await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }), path);
}

export async function setDevAuthMode(legacyCompatNoAuth: boolean): Promise<{ ok: boolean; auth: UiLocalApiAuthStatus }> {
  const path = "/ui/api/dev/auth-mode";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ legacyCompatNoAuth }),
    }),
    path,
  );
}

export async function updateDevMcpPolicy(
  patch: Partial<Pick<UiMcpPolicy, "lifecycle" | "pageActions" | "highRisk" | "allowCookieExportApi">>,
): Promise<{ ok: boolean; mcpPolicy: UiMcpPolicy }> {
  const path = "/ui/api/dev/mcp-policy";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }),
    path,
  );
}

export async function runDevClientInit(target: string, dryRun = true): Promise<UiClientInitResult> {
  const path = "/ui/api/dev/client-init";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ target, dryRun }),
    }),
    path,
  );
}

export async function installDevCliShim(): Promise<{
  ok: boolean;
  shimPath: string;
  binDir: string;
  installed: boolean;
  inPath: boolean;
  pathUpdated: boolean;
}> {
  const path = "/ui/api/dev/cli-shim";
  return apiJson(await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }), path);
}

export async function fetchDevAudit(source = "all", limit = 40): Promise<{ ok: boolean; events: UiDevAuditEvent[] }> {
  const path = `/ui/api/dev/audit?source=${encodeURIComponent(source)}&limit=${limit}`;
  return apiJson(await fetch(path), path);
}

export interface UiDevProbeResult {
  ok: boolean;
  version: string;
  port: number;
  baseUrl: string;
  authMode: string;
  tokenConfigured: boolean;
  helperPath: string;
  helperReady: boolean;
  cliInstalled: boolean;
  externalMcpCount: number;
  runningMcpCount: number;
  docsSync?: { synced: boolean; manifestVersion?: string; openapiPathCount: number; mcpToolCount: number };
  latencyMs: number;
  checkedAt: number;
}

export type UiMcpTransport = "stdio" | "sse";
export type UiMcpStatus = "stopped" | "running" | "error";

export interface UiMcpDiscoveredTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface UiExternalMcpServer {
  id: string;
  name: string;
  transport: UiMcpTransport;
  enabled: boolean;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  notes?: string;
  createdAt: number;
  updatedAt: number;
  status: UiMcpStatus;
  pid?: number;
  startedAt?: number;
  lastCheckedAt?: number;
  lastError?: string;
  tools: UiMcpDiscoveredTool[];
}

export interface UiExternalMcpInput {
  name: string;
  transport: UiMcpTransport;
  enabled?: boolean;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  notes?: string;
}

export interface UiMcpValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export async function probeDevStatus(): Promise<UiDevProbeResult> {
  const path = "/ui/api/dev/probe";
  return apiJson(await fetch(path), path);
}

export async function fetchExternalMcpServers(): Promise<{ ok: boolean; servers: UiExternalMcpServer[] }> {
  const path = "/ui/api/dev/mcp-servers";
  return apiJson(await fetch(path), path);
}

export async function createExternalMcpServer(input: UiExternalMcpInput): Promise<{ ok: boolean; server: UiExternalMcpServer }> {
  const path = "/ui/api/dev/mcp-servers";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    path,
  );
}

export async function updateExternalMcpServer(
  id: string,
  patch: Partial<UiExternalMcpInput>,
): Promise<{ ok: boolean; server: UiExternalMcpServer }> {
  const path = `/ui/api/dev/mcp-servers/${encodeURIComponent(id)}`;
  return apiJson(
    await fetch(path, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    }),
    path,
  );
}

export async function deleteExternalMcpServer(id: string): Promise<{ ok: boolean; deleted: boolean }> {
  const path = `/ui/api/dev/mcp-servers/${encodeURIComponent(id)}`;
  return apiJson(await fetch(path, { method: "DELETE" }), path);
}

export async function startExternalMcpServer(id: string): Promise<{ ok: boolean; server: UiExternalMcpServer }> {
  const path = `/ui/api/dev/mcp-servers/${encodeURIComponent(id)}/start`;
  return apiJson(await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }), path);
}

export async function stopExternalMcpServer(id: string): Promise<{ ok: boolean; server: UiExternalMcpServer }> {
  const path = `/ui/api/dev/mcp-servers/${encodeURIComponent(id)}/stop`;
  return apiJson(await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }), path);
}

export async function restartExternalMcpServer(id: string): Promise<{ ok: boolean; server: UiExternalMcpServer }> {
  const path = `/ui/api/dev/mcp-servers/${encodeURIComponent(id)}/restart`;
  return apiJson(await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }), path);
}

export async function validateExternalMcpServer(id: string): Promise<{ ok: boolean; validation: UiMcpValidationResult }> {
  const path = `/ui/api/dev/mcp-servers/${encodeURIComponent(id)}/validate`;
  return apiJson(await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }), path);
}

export async function importExternalMcpServers(
  payload: unknown,
): Promise<{ ok: boolean; imported: number; updated: number; errors: string[]; servers: UiExternalMcpServer[] }> {
  const path = "/ui/api/dev/mcp-servers/import";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }),
    path,
  );
}

export async function exportExternalMcpServers(): Promise<{ ok: boolean; mcpServers: Record<string, unknown> }> {
  const path = "/ui/api/dev/mcp-servers/export";
  return apiJson(await fetch(path), path);
}

export type UiWebhookEventType = "plan.completed" | "plan.failed" | "sync.error" | "test";

export interface UiWebhookView {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  events: UiWebhookEventType[];
  hasSecret: boolean;
  createdAt: number;
  updatedAt: number;
  lastStatus?: "ok" | "error";
  lastCode?: number;
  lastAt?: number;
  lastError?: string;
}

export async function fetchDevWebhooks(): Promise<{ ok: boolean; webhooks: UiWebhookView[]; allowlist: string[] }> {
  const path = "/ui/api/dev/webhooks";
  return apiJson(await fetch(path), path);
}

export async function createDevWebhook(input: {
  name: string;
  url: string;
  events?: UiWebhookEventType[];
  secret?: string;
}): Promise<{ ok: boolean; webhook: UiWebhookView }> {
  const path = "/ui/api/dev/webhooks";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(input),
    }),
    path,
  );
}

export async function deleteDevWebhook(id: string): Promise<{ ok: boolean; deleted: boolean }> {
  const path = `/ui/api/dev/webhooks/${encodeURIComponent(id)}`;
  return apiJson(await fetch(path, { method: "DELETE" }), path);
}

export async function testDevWebhook(
  id: string,
): Promise<{ ok: boolean; result: { ok: boolean; statusCode?: number; latencyMs: number; error?: string } }> {
  const path = `/ui/api/dev/webhooks/${encodeURIComponent(id)}/test`;
  return apiJson(await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }), path);
}

export async function updateDevWebhookAllowlist(domains: string[]): Promise<{ ok: boolean; allowlist: string[] }> {
  const path = "/ui/api/dev/webhooks/allowlist";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ domains }),
    }),
    path,
  );
}

export function buildDevAuditExportUrl(source = "all", sinceMs = 0, limit = 200): string {
  const sp = new URLSearchParams({ source, limit: String(limit) });
  if (sinceMs > 0) sp.set("sinceMs", String(sinceMs));
  return `/ui/api/dev/audit/export?${sp.toString()}`;
}
