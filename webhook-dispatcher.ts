import { createHmac, randomUUID } from "node:crypto";
import type { ProfileStore } from "./store.ts";
import { DevGovernance, redactErrorMessage, redactSensitiveObject, redactSensitiveText } from "./dev-governance.ts";

export type WebhookEventType = "plan.completed" | "plan.failed" | "sync.error" | "test";

export interface WebhookRecord {
  id: string;
  name: string;
  url: string;
  enabled: boolean;
  events: WebhookEventType[];
  secret?: string;
  createdAt: number;
  updatedAt: number;
  lastStatus?: "ok" | "error";
  lastCode?: number;
  lastAt?: number;
  lastError?: string;
}

export interface WebhookView extends Omit<WebhookRecord, "secret"> {
  hasSecret: boolean;
}

export interface WebhookUrlCheck {
  allowed: boolean;
  reason?: string;
}

const PREF_WEBHOOKS = "dev.webhooks.v1";
const PREF_WEBHOOK_ALLOWLIST = "dev.webhook_allowlist.v1";
const VALID_EVENTS = new Set<WebhookEventType>(["plan.completed", "plan.failed", "sync.error", "test"]);

function isLoopbackHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "127.0.0.1" || h === "localhost" || h === "::1";
}

function isBlockedMetaHost(hostname: string): boolean {
  const h = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return h === "0.0.0.0" || h === "::" || h.startsWith("169.254.") || h === "metadata.google.internal";
}

/**
 * Strict SSRF-safe webhook URL validator:
 * - Always allows loopback (127.0.0.1 / localhost / ::1) over http or https.
 * - Blocks metadata/unspecified addresses.
 * - For non-loopback hosts, requires https:// AND an explicit allowlist match.
 */
export function validateWebhookUrl(rawUrl: string, allowlist: string[] = []): WebhookUrlCheck {
  const trimmed = String(rawUrl ?? "").trim();
  if (!trimmed) return { allowed: false, reason: "Webhook 地址不能为空" };
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { allowed: false, reason: "Webhook 地址格式无效" };
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    return { allowed: false, reason: "仅支持 http:// 或 https:// 协议" };
  }
  const host = parsed.hostname.toLowerCase();
  if (isBlockedMetaHost(host)) {
    return { allowed: false, reason: `禁止向保留或元数据地址发送 Webhook：${host}` };
  }
  if (isLoopbackHost(host)) {
    return { allowed: true };
  }
  if (parsed.protocol !== "https:") {
    return { allowed: false, reason: "非本机 Webhook 必须使用 HTTPS 协议" };
  }
  const normalizedList = allowlist.map((d) => d.trim().toLowerCase()).filter(Boolean);
  const matched = normalizedList.some((entry) => {
    if (entry.startsWith("*.")) {
      const suffix = entry.slice(1); // ".example.com"
      return host.endsWith(suffix) && host.length > suffix.length;
    }
    if (entry.startsWith(".")) {
      return host.endsWith(entry) && host.length > entry.length;
    }
    return host === entry;
  });
  if (!matched) {
    return {
      allowed: false,
      reason: `域名 ${host} 不在白名单中（仅允许 127.0.0.1/localhost 或显式白名单 HTTPS 域名）`,
    };
  }
  return { allowed: true };
}

function csvCell(val: unknown): string {
  const raw = redactSensitiveText(String(val ?? ""));
  // Prevent CSV formula injection in Excel
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replaceAll('"', '""')}"`;
}

export function buildRedactedAuditCsv(
  events: Array<{
    createdAt?: number; ts?: number;
    source: string;
    actor: string;
    action: string;
    resource: string;
    status: string;
    detail?: unknown; detailJson?: string;
  }>,
): string {
  const header = "timestamp,iso_time,source,actor,action,resource,status,detail";
  const rows = events.map((ev) => {
    const iso = ev.ts ? new Date(ev.createdAt ?? ev.ts ?? 0).toISOString() : "";
    const detailStr =
      (ev.detail ?? ev.detailJson) && typeof (ev.detail ?? ev.detailJson) === "object"
        ? JSON.stringify(redactSensitiveObject((ev.detail ?? ev.detailJson)))
        : String((ev.detail ?? ev.detailJson) ?? "");
    return [
      csvCell(ev.ts),
      csvCell(iso),
      csvCell(ev.source),
      csvCell(ev.actor),
      csvCell(ev.action),
      csvCell(ev.resource),
      csvCell(ev.status),
      csvCell(detailStr),
    ].join(",");
  });
  return [header, ...rows].join("\n") + "\n";
}

export class WebhookDispatcher {
  private readonly store: ProfileStore;
  private readonly gov?: DevGovernance;

  constructor(store: ProfileStore, gov?: DevGovernance) {
    this.store = store;
    this.gov = gov;
  }

  getAllowlist(): string[] {
    const raw = this.store.getUiPreference(PREF_WEBHOOK_ALLOWLIST);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.map((v) => String(v).trim().toLowerCase()).filter(Boolean) : [];
    } catch {
      return [];
    }
  }

  setAllowlist(domains: string[]): string[] {
    const clean = [...new Set(domains.map((d) => String(d).trim().toLowerCase()).filter(Boolean))];
    this.store.setUiPreference(PREF_WEBHOOK_ALLOWLIST, JSON.stringify(clean));
    this.gov?.recordAudit({
      source: "local_api",
      actor: "ui",
      action: "webhook.allowlist_update",
      resource: "allowlist",
      status: "ok",
      detail: { count: clean.length },
    });
    return clean;
  }

  private loadRecords(): WebhookRecord[] {
    const raw = this.store.getUiPreference(PREF_WEBHOOKS);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  }

  private saveRecords(records: WebhookRecord[]): void {
    this.store.setUiPreference(PREF_WEBHOOKS, JSON.stringify(records));
  }

  private toView(rec: WebhookRecord): WebhookView {
    const { secret, ...rest } = rec;
    return { ...rest, hasSecret: Boolean(secret) };
  }

  list(): WebhookView[] {
    return this.loadRecords().map((r) => this.toView(r));
  }

  create(input: {
    name: string;
    url: string;
    enabled?: boolean;
    events?: WebhookEventType[];
    secret?: string;
  }): WebhookView {
    const name = String(input.name ?? "").trim();
    if (!name) throw new Error("Webhook 名称不能为空");
    const check = validateWebhookUrl(input.url, this.getAllowlist());
    if (!check.allowed) throw new Error(check.reason || "Webhook 地址未通过白名单校验");
    const events = (input.events ?? ["plan.completed", "plan.failed", "sync.error"]).filter((e) =>
      VALID_EVENTS.has(e),
    );
    const now = Date.now();
    const rec: WebhookRecord = {
      id: `wh_${randomUUID().slice(0, 8)}`,
      name,
      url: input.url.trim(),
      enabled: input.enabled !== false,
      events: events.length ? events : ["plan.completed", "plan.failed"],
      secret: input.secret?.trim() || undefined,
      createdAt: now,
      updatedAt: now,
    };
    const records = this.loadRecords();
    records.push(rec);
    this.saveRecords(records);
    this.gov?.recordAudit({
      source: "local_api",
      actor: "ui",
      action: "webhook.create",
      resource: rec.name,
      status: "ok",
      detail: { id: rec.id, events: rec.events },
    });
    return this.toView(rec);
  }

  remove(id: string): { deleted: boolean } {
    const records = this.loadRecords();
    const idx = records.findIndex((r) => r.id === id);
    if (idx === -1) return { deleted: false };
    const [removed] = records.splice(idx, 1);
    this.saveRecords(records);
    this.gov?.recordAudit({
      source: "local_api",
      actor: "ui",
      action: "webhook.delete",
      resource: removed?.name ?? id,
      status: "ok",
      detail: { id },
    });
    return { deleted: true };
  }

  async sendOne(
    rec: WebhookRecord,
    eventType: WebhookEventType,
    payload: Record<string, unknown>,
  ): Promise<{ ok: boolean; statusCode?: number; latencyMs: number; error?: string }> {
    const t0 = Date.now();
    const check = validateWebhookUrl(rec.url, this.getAllowlist());
    if (!check.allowed) {
      return { ok: false, latencyMs: 0, error: check.reason };
    }
    const safeBody = JSON.stringify({
      event: eventType,
      timestamp: Date.now(),
      data: redactSensitiveObject(payload),
    });
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "X-MlioNix-Event": eventType,
    };
    if (rec.secret) {
      headers["X-MlioNix-Signature"] = `sha256=${createHmac("sha256", rec.secret).update(safeBody).digest("hex")}`;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    try {
      const resp = await fetch(rec.url, {
        method: "POST",
        headers,
        body: safeBody,
        signal: controller.signal,
      });
      const latencyMs = Math.max(0, Date.now() - t0);
      const ok = resp.ok;
      this.updateDeliveryStatus(rec.id, ok ? "ok" : "error", resp.status, ok ? undefined : `HTTP ${resp.status}`);
      this.gov?.recordAudit({
        source: "local_api",
        actor: "webhook",
        action: `webhook.${eventType}`,
        resource: rec.name,
        status: ok ? "ok" : "error",
        detail: { statusCode: resp.status, latencyMs },
      });
      return { ok, statusCode: resp.status, latencyMs, error: ok ? undefined : `HTTP ${resp.status}` };
    } catch (err) {
      const latencyMs = Math.max(0, Date.now() - t0);
      const msg = redactErrorMessage(err, "Webhook 发送失败");
      this.updateDeliveryStatus(rec.id, "error", undefined, msg);
      this.gov?.recordAudit({
        source: "local_api",
        actor: "webhook",
        action: `webhook.${eventType}`,
        resource: rec.name,
        status: "error",
        detail: { error: msg, latencyMs },
      });
      return { ok: false, latencyMs, error: msg };
    } finally {
      clearTimeout(timer);
    }
  }

  private updateDeliveryStatus(id: string, status: "ok" | "error", code?: number, error?: string): void {
    const records = this.loadRecords();
    const rec = records.find((r) => r.id === id);
    if (!rec) return;
    rec.lastStatus = status;
    rec.lastCode = code;
    rec.lastAt = Date.now();
    rec.lastError = error;
    this.saveRecords(records);
  }

  async sendTest(id: string): Promise<{ ok: boolean; statusCode?: number; latencyMs: number; error?: string }> {
    const rec = this.loadRecords().find((r) => r.id === id);
    if (!rec) throw new Error(`未找到 Webhook: ${id}`);
    return this.sendOne(rec, "test", {
      message: "MlioNix Webhook 连通性测试成功",
      webhookId: rec.id,
      webhookName: rec.name,
    });
  }

  async dispatch(eventType: WebhookEventType, payload: Record<string, unknown>): Promise<void> {
    const targets = this.loadRecords().filter((r) => r.enabled && r.events.includes(eventType));
    await Promise.allSettled(targets.map((rec) => this.sendOne(rec, eventType, payload)));
  }
}

const dispatchers = new WeakMap<ProfileStore, WebhookDispatcher>();

export function getOrCreateWebhookDispatcher(store: ProfileStore, gov?: DevGovernance): WebhookDispatcher {
  let d = dispatchers.get(store);
  if (!d) {
    d = new WebhookDispatcher(store, gov);
    dispatchers.set(store, d);
  }
  return d;
}
