import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import type { ProfileStore } from "./store.ts";
import { DevGovernance, redactErrorMessage, redactSensitiveText } from "./dev-governance.ts";

export type McpTransportType = "stdio" | "sse";
export type McpServerStatus = "stopped" | "running" | "error";

export interface McpDiscoveredTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface McpServerRecord {
  id: string;
  name: string;
  transport: McpTransportType;
  enabled: boolean;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  notes?: string;
  createdAt: number;
  updatedAt: number;
}

export interface McpServerView {
  id: string;
  name: string;
  transport: McpTransportType;
  enabled: boolean;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  notes?: string;
  createdAt: number;
  updatedAt: number;
  status: McpServerStatus;
  pid?: number;
  startedAt?: number;
  lastCheckedAt?: number;
  lastError?: string;
  tools: McpDiscoveredTool[];
}

export interface McpValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export interface McpServerInput {
  name: string;
  transport: McpTransportType;
  enabled?: boolean;
  command?: string;
  args?: string[];
  url?: string;
  env?: Record<string, string>;
  headers?: Record<string, string>;
  notes?: string;
}

const PREF_MCP_SERVERS = "dev.external_mcp_servers.v1";
export const MASKED_SECRET_SENTINEL = "••••••";
const SENSITIVE_KEY_RE = /(key|token|secret|password|passwd|auth|cookie|bearer|credential)/i;

function isSensitiveKey(key: string): boolean {
  return SENSITIVE_KEY_RE.test(key);
}

export function maskRecordSecrets(record?: Record<string, string>): Record<string, string> | undefined {
  if (!record || Object.keys(record).length === 0) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(record)) {
    out[k] = isSensitiveKey(k) && v ? MASKED_SECRET_SENTINEL : v;
  }
  return out;
}

function mergeSecretRecord(
  existing: Record<string, string> | undefined,
  incoming: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!incoming) return existing;
  const out: Record<string, string> = {};
  for (const [rawKey, rawVal] of Object.entries(incoming)) {
    const k = rawKey.trim();
    if (!k) continue;
    const v = String(rawVal ?? "");
    if (v === MASKED_SECRET_SENTINEL && existing && existing[k] !== undefined) {
      out[k] = existing[k]!;
    } else {
      out[k] = v;
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeStringArray(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const cleaned = value.map((v) => String(v ?? "").trim()).filter((v) => v.length > 0);
  return cleaned.length > 0 ? cleaned : undefined;
}

function normalizeStringMap(value: unknown): Record<string, string> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    const key = k.trim();
    if (!key) continue;
    out[key] = String(v ?? "");
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

export function validateMcpServerRecord(rec: Pick<McpServerRecord, "name" | "transport" | "command" | "args" | "url" | "env" | "headers">): McpValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  if (!rec.name || !rec.name.trim()) {
    errors.push("服务名称不能为空");
  }
  if (rec.transport !== "stdio" && rec.transport !== "sse") {
    errors.push("传输类型必须为 stdio 或 sse");
  }
  if (rec.transport === "stdio") {
    const cmd = (rec.command ?? "").trim();
    if (!cmd) {
      errors.push("stdio 模式必须填写启动命令（command）");
    } else {
      if (/[;&|`$<>]/.test(cmd)) {
        errors.push("启动命令包含非法 Shell 元字符，请将参数拆分到 args 中");
      }
      if ((cmd.includes("/") || cmd.includes("\\")) && !existsSync(cmd)) {
        warnings.push(`未在本地路径找到可执行文件：${cmd}`);
      }
    }
  } else if (rec.transport === "sse") {
    const rawUrl = (rec.url ?? "").trim();
    if (!rawUrl) {
      errors.push("SSE 模式必须填写服务地址（url）");
    } else {
      try {
        const parsed = new URL(rawUrl);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
          errors.push("SSE 地址仅支持 http:// 或 https:// 协议");
        } else if (
          parsed.protocol === "http:" &&
          parsed.hostname !== "127.0.0.1" &&
          parsed.hostname !== "localhost" &&
          parsed.hostname !== "::1"
        ) {
          warnings.push("远程 SSE 地址使用明文 HTTP，建议改用 HTTPS");
        }
      } catch {
        errors.push("SSE 地址格式无效");
      }
    }
  }
  return { valid: errors.length === 0, errors, warnings };
}

interface RuntimeEntry {
  status: McpServerStatus;
  proc?: ReturnType<typeof Bun.spawn>;
  pid?: number;
  startedAt?: number;
  lastCheckedAt?: number;
  lastError?: string;
  tools: McpDiscoveredTool[];
}

export class McpServerRegistry {
  private readonly store: ProfileStore;
  private readonly gov?: DevGovernance;
  private readonly runtime = new Map<string, RuntimeEntry>();

  constructor(store: ProfileStore, gov?: DevGovernance) {
    this.store = store;
    this.gov = gov;
  }

  private loadRecords(): McpServerRecord[] {
    const raw = this.store.getUiPreference(PREF_MCP_SERVERS);
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      return parsed.filter((item): item is McpServerRecord => Boolean(item && typeof item === "object" && typeof item.id === "string"));
    } catch {
      return [];
    }
  }

  private saveRecords(records: McpServerRecord[]): void {
    this.store.setUiPreference(PREF_MCP_SERVERS, JSON.stringify(records));
  }

  private audit(action: string, resource: string, status: "ok" | "error" | "denied", detail?: Record<string, unknown>): void {
    this.gov?.recordAudit({
      source: "mcp",
      actor: "ui",
      action,
      resource,
      status,
      detail,
    });
  }

  private toView(rec: McpServerRecord): McpServerView {
    const rt = this.runtime.get(rec.id);
    return {
      id: rec.id,
      name: rec.name,
      transport: rec.transport,
      enabled: rec.enabled,
      command: rec.command,
      args: rec.args,
      url: rec.url,
      env: maskRecordSecrets(rec.env),
      headers: maskRecordSecrets(rec.headers),
      notes: rec.notes,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
      status: rt?.status ?? "stopped",
      pid: rt?.pid,
      startedAt: rt?.startedAt,
      lastCheckedAt: rt?.lastCheckedAt,
      lastError: rt?.lastError,
      tools: rt?.tools ?? [],
    };
  }

  list(): McpServerView[] {
    return this.loadRecords().map((r) => this.toView(r));
  }

  get(id: string): McpServerView {
    const rec = this.loadRecords().find((r) => r.id === id);
    if (!rec) throw new Error(`未找到 MCP 服务: ${id}`);
    return this.toView(rec);
  }

  create(input: McpServerInput): McpServerView {
    const name = String(input.name ?? "").trim();
    const transport: McpTransportType = input.transport === "sse" ? "sse" : "stdio";
    const now = Date.now();
    const rec: McpServerRecord = {
      id: `mcp_${randomUUID().slice(0, 8)}`,
      name,
      transport,
      enabled: input.enabled !== false,
      command: transport === "stdio" ? String(input.command ?? "").trim() : undefined,
      args: transport === "stdio" ? normalizeStringArray(input.args) : undefined,
      url: transport === "sse" ? String(input.url ?? "").trim() : undefined,
      env: normalizeStringMap(input.env),
      headers: transport === "sse" ? normalizeStringMap(input.headers) : undefined,
      notes: input.notes ? String(input.notes).trim() : undefined,
      createdAt: now,
      updatedAt: now,
    };
    const check = validateMcpServerRecord(rec);
    if (!check.valid) {
      this.audit("mcp_registry.create", name || "(unnamed)", "error", { errors: check.errors });
      throw new Error(check.errors.join("；"));
    }
    const records = this.loadRecords();
    if (records.some((r) => r.name.toLowerCase() === rec.name.toLowerCase())) {
      throw new Error(`已存在同名 MCP 服务：${rec.name}`);
    }
    records.push(rec);
    this.saveRecords(records);
    this.audit("mcp_registry.create", rec.name, "ok", { id: rec.id, transport: rec.transport });
    return this.toView(rec);
  }

  update(id: string, patch: Partial<McpServerInput>): McpServerView {
    const records = this.loadRecords();
    const idx = records.findIndex((r) => r.id === id);
    if (idx === -1) throw new Error(`未找到 MCP 服务: ${id}`);
    const prev = records[idx]!;
    const transport: McpTransportType =
      patch.transport === "sse" || patch.transport === "stdio" ? patch.transport : prev.transport;
    const next: McpServerRecord = {
      ...prev,
      name: patch.name !== undefined ? String(patch.name).trim() : prev.name,
      transport,
      enabled: patch.enabled !== undefined ? Boolean(patch.enabled) : prev.enabled,
      command:
        transport === "stdio"
          ? patch.command !== undefined
            ? String(patch.command).trim()
            : prev.command
          : undefined,
      args:
        transport === "stdio"
          ? patch.args !== undefined
            ? normalizeStringArray(patch.args)
            : prev.args
          : undefined,
      url:
        transport === "sse"
          ? patch.url !== undefined
            ? String(patch.url).trim()
            : prev.url
          : undefined,
      env: patch.env !== undefined ? mergeSecretRecord(prev.env, normalizeStringMap(patch.env)) : prev.env,
      headers:
        transport === "sse"
          ? patch.headers !== undefined
            ? mergeSecretRecord(prev.headers, normalizeStringMap(patch.headers))
            : prev.headers
          : undefined,
      notes: patch.notes !== undefined ? String(patch.notes).trim() || undefined : prev.notes,
      updatedAt: Date.now(),
    };
    const check = validateMcpServerRecord(next);
    if (!check.valid) {
      throw new Error(check.errors.join("；"));
    }
    if (records.some((r, i) => i !== idx && r.name.toLowerCase() === next.name.toLowerCase())) {
      throw new Error(`已存在同名 MCP 服务：${next.name}`);
    }
    records[idx] = next;
    this.saveRecords(records);
    if (!next.enabled) {
      this.stop(id);
    }
    this.audit("mcp_registry.update", next.name, "ok", { id: next.id, enabled: next.enabled });
    return this.toView(next);
  }

  remove(id: string): { deleted: boolean } {
    const records = this.loadRecords();
    const idx = records.findIndex((r) => r.id === id);
    if (idx === -1) return { deleted: false };
    const removed = records[idx]!;
    this.stop(id);
    this.runtime.delete(id);
    records.splice(idx, 1);
    this.saveRecords(records);
    this.audit("mcp_registry.delete", removed.name, "ok", { id });
    return { deleted: true };
  }

  validate(id: string): McpValidationResult {
    const rec = this.loadRecords().find((r) => r.id === id);
    if (!rec) throw new Error(`未找到 MCP 服务: ${id}`);
    const res = validateMcpServerRecord(rec);
    const rt = this.runtime.get(id) ?? { status: "stopped", tools: [] };
    rt.lastCheckedAt = Date.now();
    if (!res.valid) rt.lastError = res.errors.join("；");
    this.runtime.set(id, rt);
    this.audit("mcp_registry.validate", rec.name, res.valid ? "ok" : "error", {
      valid: res.valid,
      warnings: res.warnings.length,
    });
    return res;
  }

  async start(id: string): Promise<McpServerView> {
    const rec = this.loadRecords().find((r) => r.id === id);
    if (!rec) throw new Error(`未找到 MCP 服务: ${id}`);
    if (!rec.enabled) {
      throw new Error("该 MCP 服务已禁用，请先启用后再启动");
    }
    const check = validateMcpServerRecord(rec);
    if (!check.valid) {
      throw new Error(check.errors.join("；"));
    }

    // Stop any previous process first
    this.stopInternal(id);

    const now = Date.now();
    if (rec.transport === "sse") {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 3500);
        try {
          const resp = await fetch(rec.url!, {
            method: "GET",
            headers: { Accept: "text/event-stream, application/json", ...(rec.headers ?? {}) },
            signal: controller.signal,
          });
          clearTimeout(timer);
          if (!resp.ok && resp.status >= 500) {
            throw new Error(`HTTP ${resp.status}`);
          }
          try { await resp.body?.cancel(); } catch {}
        } finally {
          clearTimeout(timer);
        }
        this.runtime.set(id, {
          status: "running",
          startedAt: now,
          lastCheckedAt: now,
          tools: this.runtime.get(id)?.tools ?? [],
        });
        this.audit("mcp_registry.start", rec.name, "ok", { transport: "sse" });
      } catch (err) {
        const msg = redactErrorMessage(err, "SSE 端点连接失败");
        this.runtime.set(id, {
          status: "error",
          lastCheckedAt: now,
          lastError: msg,
          tools: [],
        });
        this.audit("mcp_registry.start", rec.name, "error", { transport: "sse", error: msg });
      }
      return this.toView(rec);
    }

    // stdio transport
    try {
      const cmd = [rec.command!, ...(rec.args ?? [])];
      const proc = Bun.spawn(cmd, {
        stdin: "pipe",
        stdout: "pipe",
        stderr: "pipe",
        env: { ...process.env, ...(rec.env ?? {}) },
      });
      const entry: RuntimeEntry = {
        status: "running",
        proc,
        pid: proc.pid,
        startedAt: now,
        lastCheckedAt: now,
        tools: [],
      };
      this.runtime.set(id, entry);

      // Watch unexpected exit
      void proc.exited.then((code) => {
        const cur = this.runtime.get(id);
        if (cur && cur.proc === proc && cur.status === "running") {
          cur.status = code === 0 ? "stopped" : "error";
          if (code !== 0) cur.lastError = `进程异常退出（exit code ${code}）`;
          cur.proc = undefined;
          cur.pid = undefined;
        }
      });

      // Best-effort JSON-RPC initialize + tools/list probe (non-fatal if server uses custom framing)
      try {
        const discovered = await this.probeStdioTools(proc, 2500);
        if (discovered.length > 0) entry.tools = discovered;
      } catch {
        // Keep running even if tool discovery timed out
      }

      this.audit("mcp_registry.start", rec.name, "ok", {
        transport: "stdio",
        pid: proc.pid,
        toolsCount: entry.tools.length,
      });
    } catch (err) {
      const msg = redactErrorMessage(err, "启动 stdio MCP 进程失败");
      this.runtime.set(id, {
        status: "error",
        lastCheckedAt: now,
        lastError: msg,
        tools: [],
      });
      this.audit("mcp_registry.start", rec.name, "error", { transport: "stdio", error: msg });
    }
    return this.toView(rec);
  }

  private async probeStdioTools(proc: ReturnType<typeof Bun.spawn>, timeoutMs: number): Promise<McpDiscoveredTool[]> {
    if (!proc.stdin || typeof proc.stdin === "number" || !proc.stdout || typeof proc.stdout === "number") {
      return [];
    }
    const initReq =
      JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2024-11-05",
          capabilities: {},
          clientInfo: { name: "MlioNix", version: "1.0.0" },
        },
      }) + "\n";
    const listReq =
      JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      }) + "\n";
    proc.stdin.write(initReq);
    proc.stdin.write(listReq);

    const reader = proc.stdout.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    const deadline = Date.now() + timeoutMs;
    try {
      while (Date.now() < deadline) {
        const remaining = Math.max(50, deadline - Date.now());
        const chunk = await Promise.race([
          reader.read(),
          new Promise<{ done: true; value: undefined }>((resolve) =>
            setTimeout(() => resolve({ done: true, value: undefined }), remaining),
          ),
        ]);
        if (chunk.done || !chunk.value) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        const lines = buffer.split(/\r?\n/);
        buffer = lines.pop() ?? "";
        for (const line of lines) {
          const trimmed = line.trim();
          if (!trimmed.startsWith("{")) continue;
          try {
            const msg = JSON.parse(trimmed) as { id?: number; result?: { tools?: McpDiscoveredTool[] } };
            if (msg.id === 2 && Array.isArray(msg.result?.tools)) {
              return msg.result.tools
                .filter((t) => t && typeof t.name === "string")
                .map((t) => ({
                  name: t.name,
                  description: typeof t.description === "string" ? redactSensitiveText(t.description) : undefined,
                  inputSchema: t.inputSchema,
                }));
            }
          } catch {}
        }
      }
    } finally {
      try { reader.releaseLock(); } catch {}
    }
    return [];
  }

  private stopInternal(id: string): void {
    const rt = this.runtime.get(id);
    if (!rt) return;
    if (rt.proc) {
      try { rt.proc.kill(); } catch {}
      rt.proc = undefined;
    }
    rt.pid = undefined;
    rt.status = "stopped";
  }

  stop(id: string): McpServerView {
    const rec = this.loadRecords().find((r) => r.id === id);
    this.stopInternal(id);
    if (rec) {
      this.audit("mcp_registry.stop", rec.name, "ok", { id });
      return this.toView(rec);
    }
    throw new Error(`未找到 MCP 服务: ${id}`);
  }

  async restart(id: string): Promise<McpServerView> {
    this.stopInternal(id);
    return this.start(id);
  }

  listTools(id: string): McpDiscoveredTool[] {
    const rec = this.loadRecords().find((r) => r.id === id);
    if (!rec) throw new Error(`未找到 MCP 服务: ${id}`);
    return this.runtime.get(id)?.tools ?? [];
  }

  importJson(payload: unknown): { imported: number; updated: number; errors: string[]; servers: McpServerView[] } {
    const errors: string[] = [];
    let imported = 0;
    let updated = 0;
    const candidates: McpServerInput[] = [];

    if (payload && typeof payload === "object" && !Array.isArray(payload)) {
      const obj = payload as Record<string, unknown>;
      if (obj.mcpServers && typeof obj.mcpServers === "object" && !Array.isArray(obj.mcpServers)) {
        for (const [name, rawCfg] of Object.entries(obj.mcpServers as Record<string, unknown>)) {
          if (!rawCfg || typeof rawCfg !== "object") continue;
          const cfg = rawCfg as Record<string, unknown>;
          const transport: McpTransportType = cfg.url ? "sse" : "stdio";
          candidates.push({
            name,
            transport,
            enabled: cfg.disabled === true ? false : true,
            command: typeof cfg.command === "string" ? cfg.command : undefined,
            args: Array.isArray(cfg.args) ? cfg.args.map(String) : undefined,
            url: typeof cfg.url === "string" ? cfg.url : undefined,
            env: normalizeStringMap(cfg.env),
            headers: normalizeStringMap(cfg.headers),
            notes: typeof cfg.notes === "string" ? cfg.notes : undefined,
          });
        }
      } else if (Array.isArray(obj.servers)) {
        for (const rawCfg of obj.servers) {
          if (!rawCfg || typeof rawCfg !== "object") continue;
          const cfg = rawCfg as Record<string, unknown>;
          const transport: McpTransportType = cfg.transport === "sse" || cfg.url ? "sse" : "stdio";
          candidates.push({
            name: String(cfg.name ?? ""),
            transport,
            enabled: cfg.enabled !== false,
            command: typeof cfg.command === "string" ? cfg.command : undefined,
            args: Array.isArray(cfg.args) ? cfg.args.map(String) : undefined,
            url: typeof cfg.url === "string" ? cfg.url : undefined,
            env: normalizeStringMap(cfg.env),
            headers: normalizeStringMap(cfg.headers),
            notes: typeof cfg.notes === "string" ? cfg.notes : undefined,
          });
        }
      }
    }

    if (candidates.length === 0) {
      throw new Error("未在 JSON 中找到有效的 mcpServers 或 servers 配置");
    }

    for (const item of candidates) {
      try {
        const existing = this.loadRecords().find((r) => r.name.toLowerCase() === item.name.trim().toLowerCase());
        if (existing) {
          this.update(existing.id, item);
          updated++;
        } else {
          this.create(item);
          imported++;
        }
      } catch (err) {
        errors.push(`${item.name || "(未命名)"}: ${redactErrorMessage(err)}`);
      }
    }
    this.audit("mcp_registry.import", "batch", errors.length === 0 ? "ok" : "error", {
      imported,
      updated,
      errorsCount: errors.length,
    });
    return { imported, updated, errors, servers: this.list() };
  }

  exportJson(): { mcpServers: Record<string, Record<string, unknown>> } {
    const mcpServers: Record<string, Record<string, unknown>> = {};
    for (const rec of this.loadRecords()) {
      const entry: Record<string, unknown> = {};
      if (rec.transport === "stdio") {
        entry.command = rec.command ?? "";
        if (rec.args?.length) entry.args = rec.args;
      } else {
        entry.url = rec.url ?? "";
        const maskedHeaders = maskRecordSecrets(rec.headers);
        if (maskedHeaders) entry.headers = maskedHeaders;
      }
      const maskedEnv = maskRecordSecrets(rec.env);
      if (maskedEnv) entry.env = maskedEnv;
      if (!rec.enabled) entry.disabled = true;
      if (rec.notes) entry.notes = rec.notes;
      mcpServers[rec.name] = entry;
    }
    this.audit("mcp_registry.export", "batch", "ok", { count: Object.keys(mcpServers).length });
    return { mcpServers };
  }

  disposeAll(): void {
    for (const id of [...this.runtime.keys()]) {
      this.stopInternal(id);
    }
    this.runtime.clear();
  }
}

const registries = new WeakMap<ProfileStore, McpServerRegistry>();

export function getOrCreateMcpRegistry(store: ProfileStore, gov?: DevGovernance): McpServerRegistry {
  let reg = registries.get(store);
  if (!reg) {
    reg = new McpServerRegistry(store, gov);
    registries.set(store, reg);
  }
  return reg;
}
