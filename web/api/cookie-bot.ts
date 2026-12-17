import { apiJson } from "./http.ts";

// ---- Cookie Robot (/ui/api/cookie-bot/*) ------------------------------------

export interface CookieBotConfigPayload {
  urls: string[];
  stayMinSec: number;
  stayMaxSec: number;
  scroll: boolean;
  autoAcceptCookie: boolean;
  blockImages: boolean;
  blockVideo: boolean;
  autoClose: boolean;
  headless: boolean;
}

export interface CookieBotTemplate extends CookieBotConfigPayload {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
}

export interface CookieBotUrlLog {
  url: string;
  status: "ok" | "timeout" | "blocked" | "failed" | "cancelled";
  stayMs: number;
  scrolled: boolean;
  acceptedConsent: boolean;
  httpStatus?: number;
  finalHost?: string;
  reason?: string;
  startedAt: string;
  finishedAt: string;
}

export interface CookieBotProfileRun {
  profileId: string;
  profileName: string;
  hasProxy: boolean;
  status: "queued" | "running" | "succeeded" | "partial" | "failed" | "skipped" | "cancelled";
  urlOrder: string[];
  totalUrls: number;
  completedUrls: number;
  succeededUrls: number;
  failedUrls: number;
  currentUrl?: string;
  cookiesBefore?: number;
  cookiesAfter?: number;
  cookiesAdded?: number;
  reason?: string;
  startedAt?: string;
  finishedAt?: string;
  logs: CookieBotUrlLog[];
}

export interface CookieBotRun {
  id: string;
  templateId?: string;
  templateName?: string;
  config: CookieBotConfigPayload;
  status: "running" | "stopping" | "completed" | "partial" | "failed" | "cancelled";
  concurrency: number;
  startedAt: string;
  finishedAt?: string;
  totalProfiles: number;
  completedProfiles: number;
  succeededProfiles: number;
  skippedProfiles: number;
  failedProfiles: number;
  profiles: CookieBotProfileRun[];
}

export interface CookieBotStateSnapshot {
  activeRun: CookieBotRun | null;
  history: CookieBotRun[];
  templates: CookieBotTemplate[];
  defaultUrls: string[];
}

export class CookieBotNoProxyConfirmError extends Error {
  constructor(
    message: string,
    public readonly noProxyProfiles: Array<{ id: string; name: string }>,
  ) {
    super(message);
    this.name = "CookieBotNoProxyConfirmError";
  }
}

function extractCookieBotSnapshot(body: any): CookieBotStateSnapshot {
  return {
    activeRun: body?.activeRun ?? null,
    history: Array.isArray(body?.history) ? body.history : [],
    templates: Array.isArray(body?.templates) ? body.templates : [],
    defaultUrls: Array.isArray(body?.defaultUrls) ? body.defaultUrls : [],
  };
}

export async function fetchCookieBotState(): Promise<CookieBotStateSnapshot> {
  const path = "/ui/api/cookie-bot/state";
  const response = await fetch(path, { cache: "no-store" });
  const body = await apiJson(response, path);
  if (!response.ok || body?.ok !== true) {
    throw new Error(typeof body?.error === "string" && body.error ? body.error : "Could not load Cookie Robot state");
  }
  return extractCookieBotSnapshot(body);
}

export async function startCookieBotRun(input: {
  profileIds: string[];
  config: CookieBotConfigPayload;
  templateId?: string;
  templateName?: string;
  allowNoProxy?: boolean;
}): Promise<{ run: CookieBotRun; state: CookieBotStateSnapshot }> {
  const path = "/ui/api/cookie-bot/start";
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
  });
  const body = await apiJson(response, path);
  if (body?.code === "NO_PROXY_CONFIRM_REQUIRED") {
    throw new CookieBotNoProxyConfirmError(
      typeof body?.error === "string" ? body.error : "Some selected profiles have no proxy configured.",
      Array.isArray(body?.noProxyProfiles) ? body.noProxyProfiles : [],
    );
  }
  if (!response.ok || body?.ok !== true || !body?.run) {
    throw new Error(typeof body?.error === "string" && body.error ? body.error : "Could not start Cookie Robot");
  }
  return { run: body.run as CookieBotRun, state: extractCookieBotSnapshot(body) };
}

export async function stopCookieBotRun(): Promise<CookieBotStateSnapshot> {
  const path = "/ui/api/cookie-bot/stop";
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  const body = await apiJson(response, path);
  if (!response.ok || body?.ok !== true) {
    throw new Error(typeof body?.error === "string" && body.error ? body.error : "Could not stop Cookie Robot");
  }
  return extractCookieBotSnapshot(body);
}

export async function createCookieBotTemplate(
  name: string,
  config: CookieBotConfigPayload,
): Promise<{ template: CookieBotTemplate; state: CookieBotStateSnapshot }> {
  const path = "/ui/api/cookie-bot/templates";
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, config }),
  });
  const body = await apiJson(response, path);
  if (!response.ok || body?.ok !== true || !body?.template) {
    throw new Error(typeof body?.error === "string" && body.error ? body.error : "Could not save template");
  }
  return { template: body.template as CookieBotTemplate, state: extractCookieBotSnapshot(body) };
}

export async function updateCookieBotTemplate(
  id: string,
  config: CookieBotConfigPayload,
): Promise<{ template: CookieBotTemplate; state: CookieBotStateSnapshot }> {
  const path = "/ui/api/cookie-bot/templates/update";
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, config }),
  });
  const body = await apiJson(response, path);
  if (!response.ok || body?.ok !== true || !body?.template) {
    throw new Error(typeof body?.error === "string" && body.error ? body.error : "Could not update template");
  }
  return { template: body.template as CookieBotTemplate, state: extractCookieBotSnapshot(body) };
}

export async function renameCookieBotTemplate(
  id: string,
  name: string,
): Promise<{ template: CookieBotTemplate; state: CookieBotStateSnapshot }> {
  const path = "/ui/api/cookie-bot/templates/rename";
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id, name }),
  });
  const body = await apiJson(response, path);
  if (!response.ok || body?.ok !== true || !body?.template) {
    throw new Error(typeof body?.error === "string" && body.error ? body.error : "Could not rename template");
  }
  return { template: body.template as CookieBotTemplate, state: extractCookieBotSnapshot(body) };
}

export async function deleteCookieBotTemplate(id: string): Promise<CookieBotStateSnapshot> {
  const path = "/ui/api/cookie-bot/templates/delete";
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id }),
  });
  const body = await apiJson(response, path);
  if (!response.ok || body?.ok !== true) {
    throw new Error(typeof body?.error === "string" && body.error ? body.error : "Could not delete template");
  }
  return extractCookieBotSnapshot(body);
}

export async function clearCookieBotHistory(): Promise<CookieBotStateSnapshot> {
  const path = "/ui/api/cookie-bot/history/clear";
  const response = await fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: "{}",
  });
  const body = await apiJson(response, path);
  if (!response.ok || body?.ok !== true) {
    throw new Error(typeof body?.error === "string" && body.error ? body.error : "Could not clear history");
  }
  return extractCookieBotSnapshot(body);
}
