import { apiJson } from "./http.ts";

// ---- Visual RPA Automation (/ui/api/rpa/*) ---------------------------------

export type {
  RpaBuiltinTemplate,
  RpaConditionKind,
  RpaConditionStep,
  RpaFailurePolicy,
  RpaLocator,
  RpaLocatorStrategy,
  RpaLoopStep,
  RpaProfileRun,
  RpaRun,
  RpaStartRunInput,
  RpaStateSnapshot,
  RpaStep,
  RpaStepLog,
  RpaStepType,
  RpaVariableDef,
  RpaWorkflow,
  RpaWorkflowVersion,
} from "../../rpa-types.ts";
import type { RpaRun, RpaStartRunInput, RpaStateSnapshot, RpaStep, RpaVariableDef, RpaWorkflow } from "../../rpa-types.ts";

export class RpaNoProxyConfirmError extends Error {
  constructor(
    message: string,
    public readonly noProxyProfiles: Array<{ id: string; name: string }>,
  ) {
    super(message);
    this.name = "RpaNoProxyConfirmError";
  }
}

function extractRpaSnapshot(body: any): RpaStateSnapshot {
  return {
    workflows: Array.isArray(body?.workflows) ? body.workflows : [],
    templates: Array.isArray(body?.templates) ? body.templates : [],
    activeRun: body?.activeRun ?? null,
    history: Array.isArray(body?.history) ? body.history : [],
  };
}

export function rpaArtifactUrl(runId: string, fileName: string): string {
  return `/ui/api/rpa/artifacts/${encodeURIComponent(runId)}/${encodeURIComponent(fileName)}`;
}

export async function fetchRpaState(): Promise<RpaStateSnapshot> {
  const path = "/ui/api/rpa/state";
  const response = await fetch(path, { cache: "no-store" });
  const body = await apiJson(response, path);
  if (!response.ok || body?.ok !== true) {
    throw new Error(typeof body?.error === "string" && body.error ? body.error : "Could not load RPA state");
  }
  return extractRpaSnapshot(body);
}

async function postRpaMutation(path: string, payload: unknown, fallbackErr: string): Promise<{ body: any; state: RpaStateSnapshot }> {
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload ?? {}),
  });
  const body = await apiJson(response, path);
  if (body?.code === "NO_PROXY_CONFIRM_REQUIRED") {
    throw new RpaNoProxyConfirmError(
      typeof body?.error === "string" ? body.error : "Some selected profiles have no proxy configured.",
      Array.isArray(body?.noProxyProfiles) ? body.noProxyProfiles : [],
    );
  }
  if (!response.ok || body?.ok !== true) {
    throw new Error(typeof body?.error === "string" && body.error ? body.error : fallbackErr);
  }
  return { body, state: extractRpaSnapshot(body) };
}

export interface RpaWorkflowSavePayload {
  id?: string;
  name: string;
  description: string;
  steps: RpaStep[];
  variables: RpaVariableDef[];
  allowedDomains: string[];
}

export async function createRpaWorkflow(payload: RpaWorkflowSavePayload): Promise<{ workflow: RpaWorkflow; state: RpaStateSnapshot }> {
  const { body, state } = await postRpaMutation("/ui/api/rpa/workflows", payload, "Could not create workflow");
  return { workflow: body.workflow as RpaWorkflow, state };
}

export async function updateRpaWorkflow(payload: RpaWorkflowSavePayload & { id: string }): Promise<{ workflow: RpaWorkflow; state: RpaStateSnapshot }> {
  const { body, state } = await postRpaMutation("/ui/api/rpa/workflows/update", payload, "Could not update workflow");
  return { workflow: body.workflow as RpaWorkflow, state };
}

export async function publishRpaWorkflow(id: string, note?: string): Promise<{ workflow: RpaWorkflow; state: RpaStateSnapshot }> {
  const { body, state } = await postRpaMutation("/ui/api/rpa/workflows/publish", { id, note }, "Could not publish workflow");
  return { workflow: body.workflow as RpaWorkflow, state };
}

export async function rollbackRpaWorkflow(id: string, version: number): Promise<{ workflow: RpaWorkflow; state: RpaStateSnapshot }> {
  const { body, state } = await postRpaMutation("/ui/api/rpa/workflows/rollback", { id, version }, "Could not rollback workflow");
  return { workflow: body.workflow as RpaWorkflow, state };
}

export async function duplicateRpaWorkflow(id: string): Promise<{ workflow: RpaWorkflow; state: RpaStateSnapshot }> {
  const { body, state } = await postRpaMutation("/ui/api/rpa/workflows/duplicate", { id }, "Could not duplicate workflow");
  return { workflow: body.workflow as RpaWorkflow, state };
}

export async function deleteRpaWorkflow(id: string): Promise<RpaStateSnapshot> {
  const { state } = await postRpaMutation("/ui/api/rpa/workflows/delete", { id }, "Could not delete workflow");
  return state;
}

export async function createRpaFromTemplate(templateId: string): Promise<{ workflow: RpaWorkflow; state: RpaStateSnapshot }> {
  const { body, state } = await postRpaMutation("/ui/api/rpa/workflows/from-template", { templateId }, "Could not create workflow from template");
  return { workflow: body.workflow as RpaWorkflow, state };
}

export async function importRpaWorkflow(workflow: unknown): Promise<{ workflow: RpaWorkflow; state: RpaStateSnapshot }> {
  const { body, state } = await postRpaMutation("/ui/api/rpa/workflows/import", { workflow }, "Could not import workflow");
  return { workflow: body.workflow as RpaWorkflow, state };
}

export async function startRpaRun(input: RpaStartRunInput): Promise<{ run: RpaRun; state: RpaStateSnapshot }> {
  const { body, state } = await postRpaMutation("/ui/api/rpa/runs/start", input, "Could not start RPA run");
  return { run: body.run as RpaRun, state };
}

export async function stopRpaRun(): Promise<RpaStateSnapshot> {
  const { state } = await postRpaMutation("/ui/api/rpa/runs/stop", {}, "Could not stop RPA run");
  return state;
}

export async function rerunFailedRpaRun(runId: string, allowNoProxy = true): Promise<{ run: RpaRun; state: RpaStateSnapshot }> {
  const { body, state } = await postRpaMutation("/ui/api/rpa/runs/rerun-failed", { runId, allowNoProxy }, "Could not rerun failed profiles");
  return { run: body.run as RpaRun, state };
}

export async function clearRpaHistory(): Promise<RpaStateSnapshot> {
  const { state } = await postRpaMutation("/ui/api/rpa/history/clear", {}, "Could not clear RPA history");
  return state;
}

export type LocalProxyConfigMode = "auto" | "http" | "socks5";

export interface NetworkProxySettings {
  useLocalProxy: boolean;
  mode: LocalProxyConfigMode;
  host: string;
  port: number;
}

export interface NetworkCheckResult {
  ok: boolean;
  ip?: string;
  location?: string;
  country?: string;
  region?: string;
  city?: string;
  latencyMs?: number;
  tunDetected: boolean;
  tunName?: string;
  detectedProxy?: { type: "http" | "socks5"; host: string; port: number };
  proxyInfoShort: string;
  proxyInfoDetail: string;
  error?: string;
  checkedAt: string;
  log: string;
}

export async function fetchNetworkSettings(): Promise<{
  ok: boolean;
  settings: NetworkProxySettings;
  tunDetected: boolean;
  tunName?: string;
  lastCheck?: NetworkCheckResult;
}> {
  const path = "/ui/api/network/settings";
  return apiJson(await fetch(path), path);
}

export async function saveNetworkSettings(
  settings: NetworkProxySettings,
): Promise<{ ok: boolean; settings: NetworkProxySettings; error?: string }> {
  const path = "/ui/api/network/settings";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settings),
    }),
    path,
  );
}

export async function checkNetworkConnection(
  settings?: NetworkProxySettings,
): Promise<{ ok: boolean; result?: NetworkCheckResult; error?: string }> {
  const path = "/ui/api/network/check";
  return apiJson(
    await fetch(path, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(settings ?? {}),
    }),
    path,
  );
}
