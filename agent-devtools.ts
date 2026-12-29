/**
 * Native Chrome DevTools Protocol (CDP) bridge for MlioNix built-in AI assistant.
 *
 * Design priorities:
 * 1. Stability first: lazy-attach on first tool call, 5-minute idle auto-detach,
 *    3s-5s hard timeouts, and ws.onclose fast-fail so probes never stall or crash tasks.
 * 2. Anti-token-bloat: strict ring-buffer caps (network <= 60, console <= 50 with
 *    consecutive dedupe), A11y pruning (<= 250 nodes / 8 KB), response body (<= 2 KB),
 *    eval output (<= 4 KB).
 * 3. Security & privacy: redacts sensitive headers, URL query params, Bearer tokens,
 *    JWTs, and cookie fragments before returning payloads to the LLM.
 */

export const A11Y_MAX_NODES = 250;
export const A11Y_MAX_BYTES = 8 * 1024;
export const NETWORK_RING_MAX = 60;
export const NETWORK_BODY_MAX_BYTES = 2 * 1024;
export const CONSOLE_RING_MAX = 50;
export const CONSOLE_MSG_MAX_CHARS = 400;
export const EVAL_MAX_BYTES = 4 * 1024;
export const EVAL_CDP_TIMEOUT_MS = 3_000;
export const CDP_CALL_TIMEOUT_MS = 5_000;
export const CDP_CONNECT_TIMEOUT_MS = 3_000;
export const IDLE_DETACH_MS = 5 * 60 * 1000;

const SENSITIVE_HEADER_KEYS = new Set([
  "authorization",
  "cookie",
  "set-cookie",
  "proxy-authorization",
  "x-api-key",
  "x-auth-token",
  "x-csrf-token",
  "x-xsrf-token",
  "x-access-token",
  "api-key",
  "apikey",
]);

const SENSITIVE_QUERY_KEYS = new Set([
  "token",
  "access_token",
  "id_token",
  "refresh_token",
  "key",
  "api_key",
  "apikey",
  "secret",
  "client_secret",
  "password",
  "passwd",
  "pwd",
  "session",
  "session_id",
  "sid",
  "sig",
  "signature",
  "code",
  "auth",
  "jwt",
  "credential",
  "csrf",
]);

const ALLOWED_NETWORK_TYPES = new Set(["xhr", "fetch", "document"]);

const BINARY_MIME_PREFIXES = [
  "image/",
  "audio/",
  "video/",
  "font/",
  "application/octet-stream",
  "application/pdf",
  "application/zip",
  "application/gzip",
  "application/wasm",
];

const INTERACTIVE_A11Y_ROLES = new Set([
  "button",
  "link",
  "textbox",
  "searchbox",
  "combobox",
  "listbox",
  "option",
  "checkbox",
  "radio",
  "switch",
  "tab",
  "menuitem",
  "menuitemcheckbox",
  "menuitemradio",
  "slider",
  "spinbutton",
  "treeitem",
]);

const SEMANTIC_A11Y_ROLES = new Set([
  "heading",
  "alert",
  "status",
  "dialog",
  "alertdialog",
  "navigation",
  "main",
  "form",
  "table",
  "columnheader",
  "rowheader",
  "img",
  "StaticText",
]);

export type DevToolsToolName =
  | "browser_a11y_snapshot"
  | "browser_get_network"
  | "browser_get_console"
  | "browser_eval";

export interface CdpTargetInfo {
  id: string;
  type: string;
  title?: string;
  url?: string;
  webSocketDebuggerUrl?: string;
}

export interface CdpSocketLike {
  readyState: number;
  send(data: string): void;
  close(): void;
  onopen: ((ev?: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onerror: ((ev?: unknown) => void) | null;
  onclose: ((ev?: unknown) => void) | null;
}

export interface ProfileLaunchTarget {
  profileId: string;
  debugPort: number;
  name?: string;
}

export interface AgentDevToolsManagerOptions {
  /** Resolves a running profile's CDP debugPort (or null if not running). */
  resolveLaunch: (profileId: string) => ProfileLaunchTarget | null;
  /** Lists all currently running profiles (used when profileId is omitted). */
  listRunningLaunches?: () => ProfileLaunchTarget[];
  /** Optional custom target fetcher for tests. */
  fetchTargets?: (debugPort: number) => Promise<CdpTargetInfo[]>;
  /** Optional custom WebSocket factory for tests. */
  createWebSocket?: (url: string) => CdpSocketLike;
  /** Idle auto-detach timeout in ms (default 5 minutes). */
  idleTimeoutMs?: number;
  /** CDP command timeout in ms (default 5000ms). */
  callTimeoutMs?: number;
  /** Optional logger. */
  log?: (message: string) => void;
}

export interface PrunedA11yNode {
  ref?: string;
  role: string;
  name?: string;
  value?: string;
  checked?: boolean | string;
  disabled?: boolean;
  expanded?: boolean;
  selected?: boolean;
  level?: number;
}

export interface NetworkEntry {
  requestId: string;
  url: string;
  method: string;
  resourceType: string;
  status?: number;
  statusText?: string;
  mimeType?: string;
  failed?: boolean;
  errorText?: string;
  startedAt: number;
  durationMs?: number;
  requestHeaders?: Record<string, string>;
  responseHeaders?: Record<string, string>;
}

export interface ConsoleEntry {
  level: "error" | "warning" | "info" | "log" | "debug";
  text: string;
  source?: string;
  url?: string;
  lineNumber?: number;
  timestamp: number;
  lastTimestamp: number;
  repeatCount: number;
}

// ---------------------------------------------------------------------------
// Sanitization & Truncation Pipeline
// ---------------------------------------------------------------------------

export function truncateUtf8(input: string, maxBytes: number): { text: string; truncated: boolean } {
  if (Buffer.byteLength(input, "utf8") <= maxBytes) {
    return { text: input, truncated: false };
  }
  const suffix = `\n...[truncated to ${maxBytes} bytes]`;
  const budget = Math.max(0, maxBytes - Buffer.byteLength(suffix, "utf8"));
  const buf = Buffer.from(input, "utf8");
  let end = budget;
  // Avoid splitting a multi-byte UTF-8 character in the middle.
  while (end > 0 && ((buf[end] ?? 0) & 0xc0) === 0x80) {
    end--;
  }
  return {
    text: buf.subarray(0, end).toString("utf8") + suffix,
    truncated: true,
  };
}

export function sanitizeUrl(rawUrl: string): string {
  if (!rawUrl || typeof rawUrl !== "string") return "";
  try {
    const u = new URL(rawUrl);
    if (u.username || u.password) {
      u.username = "[REDACTED]";
      u.password = "[REDACTED]";
    }
    const keys = [...u.searchParams.keys()];
    for (const key of keys) {
      const lower = key.toLowerCase();
      if (
        SENSITIVE_QUERY_KEYS.has(lower) ||
        lower.endsWith("_token") ||
        lower.endsWith("_secret") ||
        lower.endsWith("_key") ||
        lower.includes("password")
      ) {
        u.searchParams.set(key, "[REDACTED]");
      }
    }
    return u.toString();
  } catch {
    return sanitizeText(rawUrl);
  }
}

export function sanitizeHeaders(headers: Record<string, unknown> | undefined): Record<string, string> | undefined {
  if (!headers || typeof headers !== "object") return undefined;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers)) {
    const lower = k.toLowerCase();
    if (SENSITIVE_HEADER_KEYS.has(lower) || lower.includes("token") || lower.includes("secret") || lower.includes("cookie")) {
      out[k] = "[REDACTED]";
    } else {
      const strVal = typeof v === "string" ? v : String(v ?? "");
      out[k] = sanitizeText(strVal).slice(0, 300);
    }
  }
  return out;
}

export function sanitizeText(input: string): string {
  if (!input) return "";
  let out = input;
  // 1. Bearer tokens
  out = out.replace(/\b(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, "$1[REDACTED]");
  // 2. JWTs (header.payload.signature starting with eyJ)
  out = out.replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, "[REDACTED_JWT]");
  // 3. Inline cookie=... / set-cookie: ... fragments
  out = out.replace(/((?:^|[\s;,"'])(?:set-)?cookie\s*[=:]\s*)([^;\r\n"']+)/gi, "$1[REDACTED]");
  // 4. Inline sensitive key=value or "key":"value" pairs
  out = out.replace(
    /(\b(?:access_token|refresh_token|id_token|api_key|apikey|client_secret|authorization|x-api-key|x-auth-token)\b\s*["']?\s*[:=]\s*["']?)([^\s"',;}\]]{6,})/gi,
    "$1[REDACTED]",
  );
  return out;
}

export function sanitizeDevToolsPayload<T>(value: T, depth = 0): T {
  if (depth > 8 || value === null || value === undefined) return value;
  if (typeof value === "string") {
    return sanitizeText(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeDevToolsPayload(item, depth + 1)) as unknown as T;
  }
  if (typeof value === "object") {
    const rec = value as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(rec)) {
      const lower = k.toLowerCase();
      if (lower === "requestheaders" || lower === "responseheaders" || lower === "headers") {
        out[k] = sanitizeHeaders(v as Record<string, unknown>);
      } else if (lower === "url" && typeof v === "string") {
        out[k] = sanitizeUrl(v);
      } else if (SENSITIVE_HEADER_KEYS.has(lower)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = sanitizeDevToolsPayload(v, depth + 1);
      }
    }
    return out as T;
  }
  return value;
}

// ---------------------------------------------------------------------------
// Ring Buffers
// ---------------------------------------------------------------------------

export class NetworkRingBuffer {
  private readonly items: NetworkEntry[] = [];
  private readonly byId = new Map<string, NetworkEntry>();

  constructor(private readonly maxEntries = NETWORK_RING_MAX) {}

  upsert(entry: NetworkEntry): void {
    const existing = this.byId.get(entry.requestId);
    if (existing) {
      Object.assign(existing, entry);
      return;
    }
    this.items.push(entry);
    this.byId.set(entry.requestId, entry);
    while (this.items.length > this.maxEntries) {
      const evicted = this.items.shift();
      if (evicted) this.byId.delete(evicted.requestId);
    }
  }

  get(requestId: string): NetworkEntry | undefined {
    return this.byId.get(requestId);
  }

  list(): NetworkEntry[] {
    return [...this.items];
  }

  clear(): void {
    this.items.length = 0;
    this.byId.clear();
  }

  get size(): number {
    return this.items.length;
  }
}

export class ConsoleRingBuffer {
  private readonly items: ConsoleEntry[] = [];

  constructor(
    private readonly maxEntries = CONSOLE_RING_MAX,
    private readonly maxChars = CONSOLE_MSG_MAX_CHARS,
  ) {}

  push(raw: {
    level: ConsoleEntry["level"];
    text: string;
    source?: string;
    url?: string;
    lineNumber?: number;
    timestamp?: number;
  }): void {
    const ts = raw.timestamp ?? Date.now();
    const sanitized = sanitizeText(raw.text).trim();
    if (!sanitized) return;
    const text =
      sanitized.length > this.maxChars
        ? sanitized.slice(0, this.maxChars - 1) + "…"
        : sanitized;
    const cleanUrl = raw.url ? sanitizeUrl(raw.url) : undefined;

    const last = this.items[this.items.length - 1];
    if (last && last.level === raw.level && last.text === text) {
      last.repeatCount += 1;
      last.lastTimestamp = ts;
      return;
    }

    this.items.push({
      level: raw.level,
      text,
      ...(raw.source ? { source: raw.source } : {}),
      ...(cleanUrl ? { url: cleanUrl } : {}),
      ...(typeof raw.lineNumber === "number" ? { lineNumber: raw.lineNumber } : {}),
      timestamp: ts,
      lastTimestamp: ts,
      repeatCount: 1,
    });

    while (this.items.length > this.maxEntries) {
      this.items.shift();
    }
  }

  list(levelFilter: "errors_and_warnings" | "error" | "all" = "errors_and_warnings"): ConsoleEntry[] {
    if (levelFilter === "all") return [...this.items];
    if (levelFilter === "error") return this.items.filter((i) => i.level === "error");
    return this.items.filter((i) => i.level === "error" || i.level === "warning");
  }

  clear(): void {
    this.items.length = 0;
  }

  get size(): number {
    return this.items.length;
  }
}

// ---------------------------------------------------------------------------
// A11y Tree Pruning
// ---------------------------------------------------------------------------

interface RawAXValue {
  type?: string;
  value?: unknown;
}

interface RawAXProperty {
  name: string;
  value?: RawAXValue;
}

export interface RawAXNode {
  nodeId: string;
  ignored?: boolean;
  role?: RawAXValue;
  name?: RawAXValue;
  value?: RawAXValue;
  properties?: RawAXProperty[];
  childIds?: string[];
  backendDOMNodeId?: number;
}

export function pruneA11yTree(
  rawNodes: RawAXNode[],
  opts?: {
    rootBackendNodeId?: number;
    maxNodes?: number;
    maxBytes?: number;
  },
): { nodes: PrunedA11yNode[]; totalSeen: number; truncated: boolean } {
  const maxNodes = opts?.maxNodes ?? A11Y_MAX_NODES;
  const maxBytes = opts?.maxBytes ?? A11Y_MAX_BYTES;

  // If scoped to a specific DOM subtree, collect descendant nodeIds first.
  let allowedIds: Set<string> | null = null;
  if (typeof opts?.rootBackendNodeId === "number") {
    const byId = new Map<string, RawAXNode>();
    let rootNode: RawAXNode | undefined;
    for (const n of rawNodes) {
      byId.set(n.nodeId, n);
      if (n.backendDOMNodeId === opts.rootBackendNodeId) {
        rootNode = n;
      }
    }
    if (rootNode) {
      allowedIds = new Set<string>();
      const queue = [rootNode.nodeId];
      while (queue.length > 0) {
        const id = queue.shift()!;
        if (allowedIds.has(id)) continue;
        allowedIds.add(id);
        const node = byId.get(id);
        if (node?.childIds) {
          for (const cid of node.childIds) queue.push(cid);
        }
      }
    }
  }

  const pruned: PrunedA11yNode[] = [];
  let refSeq = 0;
  let totalSeen = 0;
  let truncated = false;
  let byteEstimate = 2; // "[]"
  let lastStaticText = "";

  for (const node of rawNodes) {
    if (allowedIds && !allowedIds.has(node.nodeId)) continue;
    if (node.ignored) continue;

    const role = typeof node.role?.value === "string" ? node.role.value : "";
    if (!role || role === "none" || role === "generic" || role === "RootWebArea" || role === "InlineTextBox") {
      continue;
    }

    const isInteractive = INTERACTIVE_A11Y_ROLES.has(role);
    const isSemantic = SEMANTIC_A11Y_ROLES.has(role);
    if (!isInteractive && !isSemantic) continue;

    const rawName = typeof node.name?.value === "string" ? node.name.value.trim() : "";
    const cleanName = rawName ? sanitizeText(rawName).slice(0, 160) : "";

    // Drop empty semantic containers or duplicate StaticText immediately repeating a button/link label.
    if (!isInteractive && !cleanName) continue;
    if (role === "StaticText" && cleanName === lastStaticText) continue;

    const item: PrunedA11yNode = { role };
    if (isInteractive) {
      refSeq += 1;
      item.ref = `@e${refSeq}`;
    }
    if (cleanName) {
      item.name = cleanName;
      lastStaticText = cleanName;
    }

    if (node.value?.value !== undefined && node.value.value !== null && String(node.value.value).trim()) {
      item.value = sanitizeText(String(node.value.value)).slice(0, 120);
    }

    if (Array.isArray(node.properties)) {
      for (const prop of node.properties) {
        if (prop.name === "checked" && prop.value?.value !== undefined) {
          item.checked = prop.value.value as boolean | string;
        } else if (prop.name === "disabled" && prop.value?.value === true) {
          item.disabled = true;
        } else if (prop.name === "expanded" && typeof prop.value?.value === "boolean") {
          item.expanded = prop.value.value;
        } else if (prop.name === "selected" && prop.value?.value === true) {
          item.selected = true;
        } else if (prop.name === "level" && typeof prop.value?.value === "number") {
          item.level = prop.value.value;
        }
      }
    }

    totalSeen += 1;
    if (pruned.length >= maxNodes) {
      truncated = true;
      continue;
    }

    const itemBytes = Buffer.byteLength(JSON.stringify(item), "utf8") + 1;
    if (byteEstimate + itemBytes > maxBytes) {
      truncated = true;
      continue;
    }

    byteEstimate += itemBytes;
    pruned.push(item);
  }

  return { nodes: pruned, totalSeen, truncated };
}

// ---------------------------------------------------------------------------
// Per-Profile Lazy CDP Observer
// ---------------------------------------------------------------------------

interface PendingCdpCommand {
  resolve: (result: Record<string, unknown>) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class DevToolsObserver {
  private ws: CdpSocketLike | null = null;
  private connectPromise: Promise<void> | null = null;
  private cmdSeq = 0;
  private readonly pending = new Map<number, PendingCdpCommand>();
  private networkEnabled = false;
  private consoleEnabled = false;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private targetUrl = "";
  private targetTitle = "";
  private disposed = false;

  readonly network = new NetworkRingBuffer(NETWORK_RING_MAX);
  readonly console = new ConsoleRingBuffer(CONSOLE_RING_MAX, CONSOLE_MSG_MAX_CHARS);

  constructor(
    readonly profileId: string,
    readonly debugPort: number,
    private readonly opts: {
      fetchTargets: (debugPort: number) => Promise<CdpTargetInfo[]>;
      createWebSocket: (url: string) => CdpSocketLike;
      idleTimeoutMs: number;
      callTimeoutMs: number;
      onIdleDispose: () => void;
      log?: (message: string) => void;
    },
  ) {}

  get isConnected(): boolean {
    return this.ws !== null && this.ws.readyState === 1;
  }

  get pageMeta(): { url: string; title: string } {
    return { url: sanitizeUrl(this.targetUrl), title: this.targetTitle };
  }

  touch(): void {
    if (this.disposed) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.opts.log?.(`[devtools] idle auto-detach profile=${this.profileId}`);
      this.dispose();
      this.opts.onIdleDispose();
    }, this.opts.idleTimeoutMs);
    this.idleTimer.unref?.();
  }

  async ensureConnected(): Promise<void> {
    if (this.disposed) throw new Error("DevTools observer has been disposed.");
    this.touch();
    if (this.ws && this.ws.readyState === 1) return;
    if (this.connectPromise) return this.connectPromise;

    this.connectPromise = this.openConnection().finally(() => {
      this.connectPromise = null;
    });
    return this.connectPromise;
  }

  private async openConnection(): Promise<void> {
    const targets = await this.opts.fetchTargets(this.debugPort);
    const pages = targets.filter((t) => t.type === "page" && t.webSocketDebuggerUrl);
    if (!pages.length) {
      throw new Error(`No inspectable page target found on CDP port ${this.debugPort}.`);
    }
    const preferred =
      pages.find((p) => p.url && /^https?:\/\//i.test(p.url)) ??
      pages.find((p) => p.url && !p.url.startsWith("devtools://") && !p.url.startsWith("chrome-extension://")) ??
      pages[0]!;

    this.targetUrl = preferred.url ?? "";
    this.targetTitle = preferred.title ?? "";
    const wsUrl = preferred.webSocketDebuggerUrl!;

    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const ws = this.opts.createWebSocket(wsUrl);
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try { ws.close(); } catch {}
        reject(new Error(`CDP WebSocket connect timed out after ${CDP_CONNECT_TIMEOUT_MS}ms.`));
      }, CDP_CONNECT_TIMEOUT_MS);
      timer.unref?.();

      ws.onopen = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.ws = ws;
        this.networkEnabled = false;
        this.consoleEnabled = false;
        resolve();
      };

      ws.onmessage = (ev) => {
        this.handleMessage(typeof ev.data === "string" ? ev.data : String(ev.data ?? ""));
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error("CDP WebSocket connection error."));
        }
        this.failAllPending("CDP WebSocket error");
        if (this.ws === ws) this.ws = null;
      };

      ws.onclose = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          reject(new Error("CDP WebSocket closed before opening."));
        }
        this.failAllPending("CDP WebSocket closed");
        if (this.ws === ws) {
          this.ws = null;
          this.networkEnabled = false;
          this.consoleEnabled = false;
        }
      };
    });
  }

  private failAllPending(reason: string): void {
    for (const [id, cmd] of this.pending.entries()) {
      clearTimeout(cmd.timer);
      cmd.reject(new Error(reason));
      this.pending.delete(id);
    }
  }

  sendCommand(
    method: string,
    params: Record<string, unknown> = {},
    timeoutMs = this.opts.callTimeoutMs,
  ): Promise<Record<string, unknown>> {
    this.touch();
    if (!this.ws || this.ws.readyState !== 1) {
      return Promise.reject(new Error("CDP WebSocket is not connected."));
    }
    const id = ++this.cmdSeq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP command ${method} timed out after ${timeoutMs}ms.`));
      }, timeoutMs);
      timer.unref?.();

      this.pending.set(id, { resolve, reject, timer });
      try {
        this.ws!.send(JSON.stringify({ id, method, params }));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  async ensureNetworkEnabled(): Promise<void> {
    await this.ensureConnected();
    if (this.networkEnabled) return;
    await this.sendCommand("Network.enable", {
      maxTotalBufferSize: 10_000_000,
      maxResourceBufferSize: 2_000_000,
    });
    this.networkEnabled = true;
  }

  async ensureConsoleEnabled(): Promise<void> {
    await this.ensureConnected();
    if (this.consoleEnabled) return;
    await Promise.all([
      this.sendCommand("Runtime.enable", {}),
      this.sendCommand("Log.enable", {}).catch(() => ({})),
    ]);
    this.consoleEnabled = true;
  }

  private handleMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }

    if (typeof msg.id === "number") {
      const pending = this.pending.get(msg.id);
      if (!pending) return;
      this.pending.delete(msg.id);
      clearTimeout(pending.timer);
      if (msg.error && typeof msg.error === "object") {
        const errObj = msg.error as Record<string, unknown>;
        pending.reject(new Error(String(errObj.message ?? "CDP command error")));
      } else {
        pending.resolve((msg.result as Record<string, unknown>) ?? {});
      }
      return;
    }

    const method = typeof msg.method === "string" ? msg.method : "";
    const params = (msg.params as Record<string, unknown>) ?? {};
    if (method) this.handleEvent(method, params);
  }

  private handleEvent(method: string, params: Record<string, unknown>): void {
    if (method === "Network.requestWillBeSent") {
      const resourceType = String(params.type ?? "");
      if (!ALLOWED_NETWORK_TYPES.has(resourceType.toLowerCase())) return;
      const requestId = String(params.requestId ?? "");
      const req = (params.request as Record<string, unknown>) ?? {};
      if (!requestId || !req.url) return;
      this.network.upsert({
        requestId,
        url: sanitizeUrl(String(req.url)),
        method: String(req.method ?? "GET").toUpperCase(),
        resourceType,
        startedAt: Date.now(),
        requestHeaders: sanitizeHeaders(req.headers as Record<string, unknown> | undefined),
      });
      return;
    }

    if (method === "Network.responseReceived") {
      const requestId = String(params.requestId ?? "");
      const existing = this.network.get(requestId);
      const resourceType = String(params.type ?? existing?.resourceType ?? "");
      if (!existing && !ALLOWED_NETWORK_TYPES.has(resourceType.toLowerCase())) return;
      const res = (params.response as Record<string, unknown>) ?? {};
      const now = Date.now();
      this.network.upsert({
        requestId,
        url: existing?.url ?? sanitizeUrl(String(res.url ?? "")),
        method: existing?.method ?? "GET",
        resourceType: existing?.resourceType ?? resourceType,
        startedAt: existing?.startedAt ?? now,
        durationMs: existing ? Math.max(0, now - existing.startedAt) : undefined,
        status: typeof res.status === "number" ? res.status : undefined,
        statusText: typeof res.statusText === "string" ? res.statusText : undefined,
        mimeType: typeof res.mimeType === "string" ? res.mimeType : undefined,
        requestHeaders: existing?.requestHeaders,
        responseHeaders: sanitizeHeaders(res.headers as Record<string, unknown> | undefined),
      });
      return;
    }

    if (method === "Network.loadingFailed") {
      const requestId = String(params.requestId ?? "");
      const existing = this.network.get(requestId);
      if (!existing) return;
      this.network.upsert({
        ...existing,
        failed: true,
        errorText: sanitizeText(String(params.errorText ?? "Request failed")).slice(0, 200),
        durationMs: Math.max(0, Date.now() - existing.startedAt),
      });
      return;
    }

    if (method === "Runtime.consoleAPICalled") {
      const rawType = String(params.type ?? "log").toLowerCase();
      const level: ConsoleEntry["level"] =
        rawType === "error" || rawType === "assert"
          ? "error"
          : rawType === "warning" || rawType === "warn"
            ? "warning"
            : rawType === "info"
              ? "info"
              : rawType === "debug"
                ? "debug"
                : "log";
      const args = Array.isArray(params.args) ? (params.args as Array<Record<string, unknown>>) : [];
      const text = args
        .map((a) => {
          if (typeof a.value === "string") return a.value;
          if (a.value !== undefined && a.value !== null) {
            try { return JSON.stringify(a.value); } catch { return String(a.value); }
          }
          if (typeof a.description === "string") return a.description;
          return String(a.type ?? "");
        })
        .filter(Boolean)
        .join(" ");
      this.console.push({ level, text, source: "console" });
      return;
    }

    if (method === "Runtime.exceptionThrown") {
      const details = (params.exceptionDetails as Record<string, unknown>) ?? {};
      const exception = (details.exception as Record<string, unknown>) ?? {};
      const msg =
        (typeof exception.description === "string" && exception.description) ||
        (typeof details.text === "string" && details.text) ||
        "Uncaught exception";
      this.console.push({
        level: "error",
        text: msg,
        source: "exception",
        url: typeof details.url === "string" ? details.url : undefined,
        lineNumber: typeof details.lineNumber === "number" ? details.lineNumber : undefined,
      });
      return;
    }

    if (method === "Log.entryAdded") {
      const entry = (params.entry as Record<string, unknown>) ?? {};
      const rawLevel = String(entry.level ?? "info").toLowerCase();
      const level: ConsoleEntry["level"] =
        rawLevel === "error"
          ? "error"
          : rawLevel === "warning"
            ? "warning"
            : rawLevel === "verbose"
              ? "debug"
              : "info";
      this.console.push({
        level,
        text: String(entry.text ?? ""),
        source: typeof entry.source === "string" ? entry.source : "log",
        url: typeof entry.url === "string" ? entry.url : undefined,
        lineNumber: typeof entry.lineNumber === "number" ? entry.lineNumber : undefined,
      });
    }
  }

  dispose(): void {
    this.disposed = true;
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    this.failAllPending("DevTools observer disposed");
    if (this.ws) {
      if (this.ws.readyState === 1) {
        try {
          if (this.networkEnabled) this.ws.send(JSON.stringify({ id: ++this.cmdSeq, method: "Network.disable", params: {} }));
          if (this.consoleEnabled) {
            this.ws.send(JSON.stringify({ id: ++this.cmdSeq, method: "Runtime.disable", params: {} }));
            this.ws.send(JSON.stringify({ id: ++this.cmdSeq, method: "Log.disable", params: {} }));
          }
        } catch {}
      }
      try { this.ws.close(); } catch {}
      this.ws = null;
    }
    this.networkEnabled = false;
    this.consoleEnabled = false;
    this.network.clear();
    this.console.clear();
  }
}

// ---------------------------------------------------------------------------
// Manager + 4 AI Tool Entrypoints
// ---------------------------------------------------------------------------

async function defaultFetchTargets(debugPort: number): Promise<CdpTargetInfo[]> {
  const res = await fetch(`http://127.0.0.1:${debugPort}/json/list`, {
    signal: AbortSignal.timeout(CDP_CONNECT_TIMEOUT_MS),
  });
  if (!res.ok) {
    throw new Error(`CDP target discovery failed with HTTP ${res.status}`);
  }
  const data = await res.json();
  return Array.isArray(data) ? (data as CdpTargetInfo[]) : [];
}

function defaultCreateWebSocket(url: string): CdpSocketLike {
  return new WebSocket(url) as unknown as CdpSocketLike;
}

export class AgentDevToolsManager {
  private readonly observers = new Map<string, DevToolsObserver>();
  private readonly fetchTargets: (debugPort: number) => Promise<CdpTargetInfo[]>;
  private readonly createWebSocket: (url: string) => CdpSocketLike;
  private readonly idleTimeoutMs: number;
  private readonly callTimeoutMs: number;

  constructor(private readonly opts: AgentDevToolsManagerOptions) {
    this.fetchTargets = opts.fetchTargets ?? defaultFetchTargets;
    this.createWebSocket = opts.createWebSocket ?? defaultCreateWebSocket;
    this.idleTimeoutMs = opts.idleTimeoutMs ?? IDLE_DETACH_MS;
    this.callTimeoutMs = opts.callTimeoutMs ?? CDP_CALL_TIMEOUT_MS;
  }

  get activeObserverCount(): number {
    return this.observers.size;
  }

  hasObserver(profileId: string): boolean {
    return this.observers.has(profileId);
  }

  detach(profileId: string): void {
    const obs = this.observers.get(profileId);
    if (!obs) return;
    this.observers.delete(profileId);
    obs.dispose();
  }

  disposeAll(): void {
    for (const obs of this.observers.values()) {
      obs.dispose();
    }
    this.observers.clear();
  }

  private resolveTarget(profileIdArg: unknown): { target?: ProfileLaunchTarget; error?: Record<string, unknown> } {
    const requestedId = typeof profileIdArg === "string" ? profileIdArg.trim() : "";
    if (requestedId) {
      const target = this.opts.resolveLaunch(requestedId);
      if (!target || !target.debugPort) {
        this.detach(requestedId);
        return {
          error: {
            ok: false,
            code: "PROFILE_NOT_RUNNING",
            error: `Profile "${requestedId}" is not currently running or has no CDP debug port.`,
          },
        };
      }
      return { target };
    }

    const running = this.opts.listRunningLaunches?.().filter((l) => l.debugPort > 0) ?? [];
    if (running.length === 1) {
      return { target: running[0] };
    }
    if (running.length === 0) {
      return {
        error: {
          ok: false,
          code: "NO_RUNNING_PROFILE",
          error: "No running browser profile found. Open a profile first before calling DevTools tools.",
        },
      };
    }
    return {
      error: {
        ok: false,
        code: "PROFILE_ID_REQUIRED",
        error: "Multiple profiles are running. Specify profileId explicitly.",
        runningProfiles: running.map((r) => ({ profileId: r.profileId, ...(r.name ? { name: r.name } : {}) })),
      },
    };
  }

  private getOrCreateObserver(target: ProfileLaunchTarget): DevToolsObserver {
    const existing = this.observers.get(target.profileId);
    if (existing && existing.debugPort === target.debugPort) {
      existing.touch();
      return existing;
    }
    if (existing) {
      existing.dispose();
      this.observers.delete(target.profileId);
    }
    const obs = new DevToolsObserver(target.profileId, target.debugPort, {
      fetchTargets: this.fetchTargets,
      createWebSocket: this.createWebSocket,
      idleTimeoutMs: this.idleTimeoutMs,
      callTimeoutMs: this.callTimeoutMs,
      onIdleDispose: () => {
        if (this.observers.get(target.profileId) === obs) {
          this.observers.delete(target.profileId);
        }
      },
      log: this.opts.log,
    });
    this.observers.set(target.profileId, obs);
    return obs;
  }

  async invoke(toolName: DevToolsToolName, args: Record<string, unknown>): Promise<Record<string, unknown>> {
    try {
      const { target, error } = this.resolveTarget(args.profileId);
      if (error || !target) return error!;
      const obs = this.getOrCreateObserver(target);

      switch (toolName) {
        case "browser_a11y_snapshot":
          return await this.runA11ySnapshot(obs, args);
        case "browser_get_network":
          return await this.runGetNetwork(obs, args);
        case "browser_get_console":
          return await this.runGetConsole(obs, args);
        case "browser_eval":
          return await this.runEval(obs, args);
        default:
          return { ok: false, error: `Unknown DevTools tool: ${String(toolName)}` };
      }
    } catch (err) {
      return {
        ok: false,
        code: "DEVTOOLS_PROBE_ERROR",
        error: sanitizeText(err instanceof Error ? err.message : String(err)),
      };
    }
  }

  private async runA11ySnapshot(
    obs: DevToolsObserver,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    await obs.ensureConnected();
    const selector = typeof args.selector === "string" ? args.selector.trim() : "";
    let rootBackendNodeId: number | undefined;

    if (selector) {
      const doc = await obs.sendCommand("DOM.getDocument", { depth: 0 });
      const root = (doc.root as Record<string, unknown>) ?? {};
      const rootNodeId = typeof root.nodeId === "number" ? root.nodeId : 0;
      if (!rootNodeId) {
        return { ok: false, code: "DOM_UNAVAILABLE", error: "Could not read document root for selector." };
      }
      const q = await obs.sendCommand("DOM.querySelector", { nodeId: rootNodeId, selector });
      const matchedNodeId = typeof q.nodeId === "number" ? q.nodeId : 0;
      if (!matchedNodeId) {
        return { ok: false, code: "SELECTOR_NOT_FOUND", error: `Selector not found: ${selector}` };
      }
      const desc = await obs.sendCommand("DOM.describeNode", { nodeId: matchedNodeId, depth: 0 });
      const node = (desc.node as Record<string, unknown>) ?? {};
      if (typeof node.backendNodeId === "number") {
        rootBackendNodeId = node.backendNodeId;
      }
    }

    const res = await obs.sendCommand("Accessibility.getFullAXTree", {});
    const rawNodes = Array.isArray(res.nodes) ? (res.nodes as RawAXNode[]) : [];
    const pruned = pruneA11yTree(rawNodes, {
      rootBackendNodeId,
      maxNodes: A11Y_MAX_NODES,
      maxBytes: A11Y_MAX_BYTES,
    });

    return {
      ok: true,
      profileId: obs.profileId,
      page: obs.pageMeta,
      ...(selector ? { selector } : {}),
      nodeCount: pruned.nodes.length,
      totalMatchedNodes: pruned.totalSeen,
      truncated: pruned.truncated,
      nodes: pruned.nodes,
    };
  }

  private async runGetNetwork(
    obs: DevToolsObserver,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    await obs.ensureNetworkEnabled();

    // Mode 1: On-demand single request detail + sanitized body (capped at 2 KB)
    const requestId = typeof args.requestId === "string" ? args.requestId.trim() : "";
    if (requestId) {
      const entry = obs.network.get(requestId);
      if (!entry) {
        return {
          ok: false,
          code: "REQUEST_NOT_FOUND",
          error: `Request "${requestId}" not found in the recent ${NETWORK_RING_MAX}-entry buffer.`,
        };
      }
      const isBinaryMime =
        typeof entry.mimeType === "string" &&
        BINARY_MIME_PREFIXES.some((prefix) => entry.mimeType!.toLowerCase().startsWith(prefix));

      let bodyText: string | undefined;
      let bodyTruncated = false;
      let bodyError: string | undefined;

      try {
        const bodyRes = await obs.sendCommand("Network.getResponseBody", { requestId }, 3_000);
        const rawBody = typeof bodyRes.body === "string" ? bodyRes.body : "";
        const base64Encoded = bodyRes.base64Encoded === true;
        if (base64Encoded || isBinaryMime) {
          const approxBytes = base64Encoded ? Math.floor((rawBody.length * 3) / 4) : Buffer.byteLength(rawBody, "utf8");
          bodyText = `[binary ${approxBytes} bytes]`;
        } else {
          const clean = sanitizeText(rawBody);
          const cut = truncateUtf8(clean, NETWORK_BODY_MAX_BYTES);
          bodyText = cut.text;
          bodyTruncated = cut.truncated;
        }
      } catch (err) {
        bodyError = sanitizeText(err instanceof Error ? err.message : String(err));
      }

      return sanitizeDevToolsPayload({
        ok: true,
        profileId: obs.profileId,
        request: entry,
        ...(bodyText !== undefined ? { body: bodyText, bodyTruncated } : {}),
        ...(bodyError ? { bodyError } : {}),
      });
    }

    // Mode 2: Summary list only (no bodies)
    const filter = typeof args.filter === "string" ? args.filter.trim().toLowerCase() : "";
    const statusMin = typeof args.statusMin === "number" ? args.statusMin : undefined;
    const limit = typeof args.limit === "number" ? Math.max(1, Math.min(NETWORK_RING_MAX, Math.floor(args.limit))) : 30;

    let entries = obs.network.list();
    if (filter) {
      entries = entries.filter(
        (e) =>
          e.url.toLowerCase().includes(filter) ||
          e.method.toLowerCase().includes(filter) ||
          (e.mimeType?.toLowerCase().includes(filter) ?? false),
      );
    }
    if (statusMin !== undefined) {
      entries = entries.filter((e) => (e.status ?? 0) >= statusMin || e.failed);
    }

    const sliced = entries.slice(-limit).map((e) => ({
      requestId: e.requestId,
      method: e.method,
      url: e.url,
      resourceType: e.resourceType,
      ...(e.status !== undefined ? { status: e.status } : {}),
      ...(e.mimeType ? { mimeType: e.mimeType } : {}),
      ...(e.durationMs !== undefined ? { durationMs: e.durationMs } : {}),
      ...(e.failed ? { failed: true, errorText: e.errorText } : {}),
    }));

    return {
      ok: true,
      profileId: obs.profileId,
      page: obs.pageMeta,
      bufferedCount: obs.network.size,
      returnedCount: sliced.length,
      note:
        obs.network.size === 0
          ? "Network listener just attached (lazy mode). Trigger the page action and call browser_get_network again to inspect new XHR/Fetch/Document traffic."
          : "Summary only. Pass requestId to inspect headers and response body (capped at 2 KB).",
      requests: sliced,
    };
  }

  private async runGetConsole(
    obs: DevToolsObserver,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    await obs.ensureConsoleEnabled();
    const rawLevel = typeof args.level === "string" ? args.level.trim().toLowerCase() : "errors_and_warnings";
    const level: "errors_and_warnings" | "error" | "all" =
      rawLevel === "all" ? "all" : rawLevel === "error" ? "error" : "errors_and_warnings";
    const limit = typeof args.limit === "number" ? Math.max(1, Math.min(CONSOLE_RING_MAX, Math.floor(args.limit))) : 30;

    const list = obs.console.list(level).slice(-limit);
    return {
      ok: true,
      profileId: obs.profileId,
      page: obs.pageMeta,
      level,
      bufferedCount: obs.console.size,
      returnedCount: list.length,
      ...(obs.console.size === 0
        ? {
            note: "Console listener just attached (lazy mode). New errors/warnings will be captured automatically.",
          }
        : {}),
      entries: list,
    };
  }

  private async runEval(
    obs: DevToolsObserver,
    args: Record<string, unknown>,
  ): Promise<Record<string, unknown>> {
    const expression = typeof args.expression === "string" ? args.expression.trim() : "";
    if (!expression) {
      return { ok: false, code: "EMPTY_EXPRESSION", error: "expression is required." };
    }
    await obs.ensureConnected();

    const awaitPromise = args.awaitPromise === true;
    const res = await obs.sendCommand(
      "Runtime.evaluate",
      {
        expression,
        returnByValue: true,
        awaitPromise,
        timeout: EVAL_CDP_TIMEOUT_MS,
      },
      EVAL_CDP_TIMEOUT_MS + 1_500,
    );

    if (res.exceptionDetails) {
      const details = res.exceptionDetails as Record<string, unknown>;
      const ex = (details.exception as Record<string, unknown>) ?? {};
      const errMsg = sanitizeText(String(ex.description ?? details.text ?? "JavaScript evaluation threw an exception"));
      return {
        ok: false,
        code: "EVAL_EXCEPTION",
        profileId: obs.profileId,
        error: truncateUtf8(errMsg, 1024).text,
      };
    }

    const resultObj = (res.result as Record<string, unknown>) ?? {};
    const value = resultObj.value;
    let serialized: string;
    if (value === undefined) {
      serialized = String(resultObj.description ?? resultObj.type ?? "undefined");
    } else if (typeof value === "string") {
      serialized = value;
    } else {
      try {
        serialized = JSON.stringify(sanitizeDevToolsPayload(value));
      } catch {
        serialized = String(value);
      }
    }

    const cleaned = sanitizeText(serialized);
    const cut = truncateUtf8(cleaned, EVAL_MAX_BYTES);
    return {
      ok: true,
      profileId: obs.profileId,
      type: String(resultObj.type ?? typeof value),
      truncated: cut.truncated,
      result: cut.text,
    };
  }
}
