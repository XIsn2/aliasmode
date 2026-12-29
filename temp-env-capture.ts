import { randomUUID } from "node:crypto";

export const CAPTURE_MAX_ENTRIES = 500;
export const CAPTURE_MAX_BODY_BYTES = 128 * 1024;

export type ReplayFormat = "curl" | "fetch" | "python";

export interface CapturedNetworkEntry {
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

export interface CaptureSessionSummary {
  sessionId: string;
  label: string;
  active: boolean;
  entryCount: number;
  droppedCount: number;
  attachedTargets: number;
  startedAt: number;
  lastError: string;
}

const SENSITIVE_HEADER_NAMES = new Set([
  "authorization",
  "proxy-authorization",
  "cookie",
  "set-cookie",
  "x-api-key",
  "x-auth-token",
  "x-csrf-token",
  "x-xsrf-token",
]);

export function maskHeaders(
  headers: Record<string, string>,
  mask: boolean,
  redactFn?: (s: string) => string,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(headers ?? {})) {
    const val = String(v ?? "");
    if (mask && SENSITIVE_HEADER_NAMES.has(k.toLowerCase())) {
      const schemeMatch = val.match(/^(Bearer|Basic|Digest)\s+/i);
      out[k] = schemeMatch ? `${schemeMatch[1]} [REDACTED]` : "[REDACTED]";
    } else {
      out[k] = redactFn ? redactFn(val) : val;
    }
  }
  return out;
}

function sanitizeText(s: string | undefined, redactFn?: (s: string) => string): string | undefined {
  if (s === undefined) return undefined;
  return redactFn ? redactFn(s) : s;
}

function toHarHeaders(headers: Record<string, string>): Array<{ name: string; value: string }> {
  return Object.entries(headers).map(([name, value]) => ({ name, value }));
}

function toHarQueryString(urlStr: string): Array<{ name: string; value: string }> {
  try {
    const u = new URL(urlStr);
    const out: Array<{ name: string; value: string }> = [];
    for (const [name, value] of u.searchParams.entries()) {
      out.push({ name, value });
    }
    return out;
  } catch {
    return [];
  }
}

export function buildHar12(
  entries: CapturedNetworkEntry[],
  opts?: { maskSecrets?: boolean; redactFn?: (s: string) => string; title?: string },
): {
  log: {
    version: "1.2";
    creator: { name: string; version: string };
    pages: Array<{ startedDateTime: string; id: string; title: string; pageTimings: { onContentLoad: number; onLoad: number } }>;
    entries: Array<Record<string, unknown>>;
  };
} {
  const mask = opts?.maskSecrets !== false;
  const redact = opts?.redactFn;
  const pageId = "page_1";
  const firstTime = entries[0]?.startedAt ?? Date.now();
  return {
    log: {
      version: "1.2",
      creator: { name: "MlioNix", version: "1.0" },
      pages: [
        {
          startedDateTime: new Date(firstTime).toISOString(),
          id: pageId,
          title: opts?.title ?? "MlioNix TempEnv Capture",
          pageTimings: { onContentLoad: -1, onLoad: -1 },
        },
      ],
      entries: entries.map((e) => {
        const reqHeaders = maskHeaders(e.requestHeaders, mask, redact);
        const resHeaders = maskHeaders(e.responseHeaders, mask, redact);
        const reqPost = sanitizeText(e.requestPostData, redact);
        const resBody = sanitizeText(e.responseBody, redact);
        const contentType = e.requestHeaders["content-type"] ?? e.requestHeaders["Content-Type"] ?? "application/octet-stream";
        return {
          pageref: pageId,
          startedDateTime: new Date(e.startedAt).toISOString(),
          time: Math.max(0, Math.round(e.durationMs)),
          request: {
            method: e.method,
            url: sanitizeText(e.url, redact) ?? e.url,
            httpVersion: "HTTP/1.1",
            cookies: [],
            headers: toHarHeaders(reqHeaders),
            queryString: toHarQueryString(e.url),
            ...(reqPost ? { postData: { mimeType: contentType, text: reqPost } } : {}),
            headersSize: -1,
            bodySize: reqPost ? Buffer.byteLength(reqPost, "utf8") : 0,
          },
          response: {
            status: e.status,
            statusText: e.statusText,
            httpVersion: "HTTP/1.1",
            cookies: [],
            headers: toHarHeaders(resHeaders),
            content: {
              size: resBody ? Buffer.byteLength(resBody, "utf8") : e.encodedDataLength,
              mimeType: e.mimeType || "application/octet-stream",
              ...(resBody !== undefined ? { text: resBody } : {}),
              ...(e.responseBodyBase64 ? { encoding: "base64" } : {}),
            },
            redirectURL: "",
            headersSize: -1,
            bodySize: e.encodedDataLength,
          },
          cache: {},
          timings: { send: 0, wait: Math.max(0, Math.round(e.durationMs)), receive: 0 },
        };
      }),
    },
  };
}

function escapeShellSingleQuote(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`;
}

const SKIP_REPLAY_HEADERS = new Set(["host", "content-length", "connection", "accept-encoding"]);

export function generateReplaySnippet(
  entry: CapturedNetworkEntry,
  format: ReplayFormat,
  opts?: { maskSecrets?: boolean; redactFn?: (s: string) => string },
): string {
  const mask = opts?.maskSecrets !== false;
  const redact = opts?.redactFn;
  const url = sanitizeText(entry.url, redact) ?? entry.url;
  const method = (entry.method || "GET").toUpperCase();
  const maskedHeaders = maskHeaders(entry.requestHeaders, mask, redact);
  const filteredHeaders: Record<string, string> = {};
  for (const [k, v] of Object.entries(maskedHeaders)) {
    if (SKIP_REPLAY_HEADERS.has(k.toLowerCase()) || k.startsWith(":")) continue;
    filteredHeaders[k] = v;
  }
  const postData = sanitizeText(entry.requestPostData, redact);

  if (format === "curl") {
    const parts = [`curl -X ${method} ${escapeShellSingleQuote(url)}`];
    for (const [k, v] of Object.entries(filteredHeaders)) {
      parts.push(`  -H ${escapeShellSingleQuote(`${k}: ${v}`)}`);
    }
    if (postData) {
      parts.push(`  --data-raw ${escapeShellSingleQuote(postData)}`);
    }
    return parts.join(" \\\n");
  }

  if (format === "fetch") {
    const init: Record<string, unknown> = { method };
    if (Object.keys(filteredHeaders).length > 0) init.headers = filteredHeaders;
    if (postData && method !== "GET" && method !== "HEAD") init.body = postData;
    return [
      `const response = await fetch(${JSON.stringify(url)}, ${JSON.stringify(init, null, 2)});`,
      `const data = await response.text();`,
      `console.log(response.status, data);`,
    ].join("\n");
  }

  // Python httpx
  const lines = ["import httpx", ""];
  lines.push(`url = ${JSON.stringify(url)}`);
  lines.push(`headers = ${JSON.stringify(filteredHeaders, null, 2)}`);
  const args = [`${JSON.stringify(method)}`, "url", "headers=headers"];
  if (postData && method !== "GET" && method !== "HEAD") {
    lines.push(`content = ${JSON.stringify(postData)}`);
    args.push("content=content");
  }
  lines.push("");
  lines.push("with httpx.Client(follow_redirects=True, timeout=15.0) as client:");
  lines.push(`    resp = client.request(${args.join(", ")})`);
  lines.push("    print(resp.status_code, resp.text[:1000])");
  return lines.join("\n");
}

export function buildCaptureMarkdown(
  sessionName: string,
  entries: CapturedNetworkEntry[],
  opts?: { maskSecrets?: boolean; redactFn?: (s: string) => string },
): string {
  const mask = opts?.maskSecrets !== false;
  const redact = opts?.redactFn;
  const lines: string[] = [
    `# 接口抓包逆向报告 — ${sessionName}`,
    "",
    `- 生成时间：${new Date().toISOString()}`,
    `- 抓包条目数：${entries.length}`,
    `- 敏感头脱敏：${mask ? "已开启" : "未开启"}`,
    "",
    "## 请求总览",
    "",
    "| # | 方法 | 状态 | 类型 | 耗时 | URL |",
    "| --- | --- | --- | --- | --- | --- |",
  ];
  entries.forEach((e, idx) => {
    const safeUrl = (sanitizeText(e.url, redact) ?? e.url).replace(/\|/g, "\\|");
    const st = e.failed ? "FAIL" : String(e.status || "-");
    lines.push(`| ${idx + 1} | ${e.method} | ${st} | ${e.resourceType || "-"} | ${Math.round(e.durationMs)}ms | \`${safeUrl.slice(0, 140)}\` |`);
  });

  const apiEntries = entries.filter((e) => e.resourceType === "XHR" || e.resourceType === "Fetch");
  if (apiEntries.length > 0) {
    lines.push("", "## 核心 API 详情（XHR / Fetch）", "");
    for (const e of apiEntries.slice(0, 30)) {
      const safeUrl = sanitizeText(e.url, redact) ?? e.url;
      lines.push(`### \`${e.method} ${safeUrl}\``);
      lines.push("");
      lines.push(`- 状态：\`${e.status} ${e.statusText}\` · 类型：\`${e.mimeType || e.resourceType}\` · 耗时：\`${Math.round(e.durationMs)}ms\``);
      const maskedReq = maskHeaders(e.requestHeaders, mask, redact);
      if (Object.keys(maskedReq).length > 0) {
        lines.push("", "**请求头**：", "```json", JSON.stringify(maskedReq, null, 2), "```");
      }
      if (e.requestPostData) {
        lines.push("", "**请求体**：", "```text", (sanitizeText(e.requestPostData, redact) ?? "").slice(0, 4000), "```");
      }
      if (e.responseBody) {
        lines.push("", "**响应体片段**：", "```text", (sanitizeText(e.responseBody, redact) ?? "").slice(0, 4000), "```");
      }
      lines.push("");
    }
  }
  return lines.join("\n");
}

function shouldFetchResponseBody(resourceType: string, mimeType: string): boolean {
  const rt = resourceType.toLowerCase();
  if (rt === "xhr" || rt === "fetch" || rt === "document" || rt === "script" || rt === "other") return true;
  const mt = mimeType.toLowerCase();
  return mt.includes("json") || mt.includes("text/") || mt.includes("javascript") || mt.includes("xml") || mt.includes("graphql");
}

function normalizeHeaders(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== "object") return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    out[k.toLowerCase()] = Array.isArray(v) ? v.join("; ") : String(v ?? "");
  }
  return out;
}

function isInternalTargetUrl(url: string): boolean {
  const u = (url ?? "").toLowerCase();
  return u.startsWith("devtools://") || u.startsWith("chrome://extensions") || u.startsWith("chrome-extension://");
}

interface CaptureSessionState {
  sessionId: string;
  label: string;
  active: boolean;
  ws: WebSocket | null;
  nextId: number;
  entries: CapturedNetworkEntry[];
  droppedCount: number;
  inFlight: Map<string, CapturedNetworkEntry>;
  attachedSessions: Set<string>;
  pending: Map<number, { resolve: (v: any) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>;
  startedAt: number;
  lastError: string;
}

export class TempEnvCaptureManager {
  private readonly sessions = new Map<string, CaptureSessionState>();

  constructor(private readonly log: (msg: string) => void = () => {}) {}

  private getOrCreateState(sessionId: string, label?: string): CaptureSessionState {
    let st = this.sessions.get(sessionId);
    if (!st) {
      st = {
        sessionId,
        label: label || sessionId,
        active: false,
        ws: null,
        nextId: 1,
        entries: [],
        droppedCount: 0,
        inFlight: new Map(),
        attachedSessions: new Set(),
        pending: new Map(),
        startedAt: 0,
        lastError: "",
      };
      this.sessions.set(sessionId, st);
    } else if (label) {
      st.label = label;
    }
    return st;
  }

  private sendCdp(
    st: CaptureSessionState,
    method: string,
    params: Record<string, unknown>,
    cdpSessionId?: string,
    timeoutMs = 5000,
  ): Promise<any> {
    if (!st.ws || st.ws.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("CDP capture websocket is not open"));
    }
    const id = st.nextId++;
    return new Promise((resolvePromise, rejectPromise) => {
      const timer = setTimeout(() => {
        st.pending.delete(id);
        rejectPromise(new Error(`CDP ${method} timeout`));
      }, timeoutMs);
      st.pending.set(id, { resolve: resolvePromise, reject: rejectPromise, timer });
      try {
        const msg: Record<string, unknown> = { id, method, params };
        if (cdpSessionId) msg.sessionId = cdpSessionId;
        st.ws!.send(JSON.stringify(msg));
      } catch (err) {
        st.pending.delete(id);
        clearTimeout(timer);
        rejectPromise(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private failAllPending(st: CaptureSessionState, err: Error): void {
    for (const entry of st.pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    st.pending.clear();
  }

  private pushEntry(st: CaptureSessionState, entry: CapturedNetworkEntry): void {
    if (st.entries.length >= CAPTURE_MAX_ENTRIES) {
      st.entries.shift();
      st.droppedCount++;
    }
    st.entries.push(entry);
  }

  private async enableNetworkOnSession(st: CaptureSessionState, cdpSessionId: string): Promise<void> {
    if (st.attachedSessions.has(cdpSessionId)) return;
    st.attachedSessions.add(cdpSessionId);
    try {
      await this.sendCdp(st, "Network.enable", { maxPostDataSize: 64 * 1024 }, cdpSessionId);
    } catch {}
  }

  private handleCdpMessage(st: CaptureSessionState, raw: string): void {
    let msg: any;
    try {
      msg = JSON.parse(raw);
    } catch {
      return;
    }
    if (typeof msg?.id === "number") {
      const pending = st.pending.get(msg.id);
      if (pending) {
        st.pending.delete(msg.id);
        clearTimeout(pending.timer);
        if (msg.error) pending.reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else pending.resolve(msg.result);
      }
      return;
    }

    const method = String(msg?.method ?? "");
    const params = msg?.params ?? {};
    const cdpSessionId = String(msg?.sessionId ?? "root");

    if (method === "Target.attachedToTarget") {
      const sid = String(params.sessionId ?? "");
      const info = params.targetInfo ?? {};
      const type = String(info.type ?? "");
      const url = String(info.url ?? "");
      if (sid && !isInternalTargetUrl(url) && (type === "page" || type === "iframe" || type === "worker" || type === "shared_worker" || type === "service_worker")) {
        void this.enableNetworkOnSession(st, sid);
      }
      return;
    }

    if (method === "Target.detachedFromTarget" && params.sessionId) {
      st.attachedSessions.delete(String(params.sessionId));
      return;
    }

    if (method === "Network.requestWillBeSent") {
      const reqId = String(params.requestId ?? "");
      const req = params.request ?? {};
      if (!reqId || !req.url) return;
      const key = `${cdpSessionId}:${reqId}`;
      const entry: CapturedNetworkEntry = {
        id: `cap_${randomUUID().replace(/-/g, "").slice(0, 10)}`,
        requestId: reqId,
        cdpSessionId,
        url: String(req.url),
        method: String(req.method ?? "GET").toUpperCase(),
        resourceType: String(params.type ?? "Other"),
        status: 0,
        statusText: "",
        mimeType: "",
        requestHeaders: normalizeHeaders(req.headers),
        ...(typeof req.postData === "string" && req.postData ? { requestPostData: req.postData } : {}),
        responseHeaders: {},
        encodedDataLength: 0,
        startedAt: Date.now(),
        durationMs: 0,
      };
      st.inFlight.set(key, entry);
      this.pushEntry(st, entry);
      return;
    }

    if (method === "Network.responseReceived") {
      const key = `${cdpSessionId}:${String(params.requestId ?? "")}`;
      const entry = st.inFlight.get(key);
      if (!entry) return;
      const resp = params.response ?? {};
      entry.status = Number(resp.status ?? 0) || 0;
      entry.statusText = String(resp.statusText ?? "");
      entry.mimeType = String(resp.mimeType ?? "");
      entry.responseHeaders = normalizeHeaders(resp.headers);
      if (params.type) entry.resourceType = String(params.type);
      entry.durationMs = Math.max(0, Date.now() - entry.startedAt);
      return;
    }

    if (method === "Network.loadingFinished") {
      const reqId = String(params.requestId ?? "");
      const key = `${cdpSessionId}:${reqId}`;
      const entry = st.inFlight.get(key);
      if (!entry) return;
      st.inFlight.delete(key);
      entry.encodedDataLength = Number(params.encodedDataLength ?? 0) || 0;
      entry.durationMs = Math.max(0, Date.now() - entry.startedAt);

      if (st.active && shouldFetchResponseBody(entry.resourceType, entry.mimeType)) {
        const sidArg = cdpSessionId === "root" ? undefined : cdpSessionId;
        void this.sendCdp(st, "Network.getResponseBody", { requestId: reqId }, sidArg, 3500)
          .then((res) => {
            if (!res || typeof res.body !== "string") return;
            const rawBody: string = res.body;
            if (rawBody.length > CAPTURE_MAX_BODY_BYTES) {
              entry.responseBody = rawBody.slice(0, CAPTURE_MAX_BODY_BYTES);
              entry.responseBodyTruncated = true;
            } else {
              entry.responseBody = rawBody;
            }
            if (res.base64Encoded) entry.responseBodyBase64 = true;
          })
          .catch(() => {});
      }
      return;
    }

    if (method === "Network.loadingFailed") {
      const key = `${cdpSessionId}:${String(params.requestId ?? "")}`;
      const entry = st.inFlight.get(key);
      if (!entry) return;
      st.inFlight.delete(key);
      entry.failed = true;
      entry.errorText = String(params.errorText ?? "loading_failed");
      entry.durationMs = Math.max(0, Date.now() - entry.startedAt);
    }
  }

  async startCapture(sessionId: string, browserWsUrl: string, label?: string): Promise<CaptureSessionSummary> {
    if (!browserWsUrl.startsWith("ws")) {
      throw new Error("当前会话不支持 CDP WebSocket 抓包");
    }
    const st = this.getOrCreateState(sessionId, label);
    if (st.active && st.ws && st.ws.readyState === WebSocket.OPEN) {
      return this.getStatus(sessionId);
    }
    // Close any stale socket cleanly before opening a new one.
    this.stopCapture(sessionId);
    st.lastError = "";

    await new Promise<void>((resolvePromise, rejectPromise) => {
      let opened = false;
      const ws = new WebSocket(browserWsUrl);
      st.ws = ws;
      const openTimer = setTimeout(() => {
        if (!opened) {
          st.lastError = "CDP capture websocket timeout";
          try { ws.close(); } catch {}
          rejectPromise(new Error(st.lastError));
        }
      }, 4500);

      ws.onopen = async () => {
        opened = true;
        clearTimeout(openTimer);
        st.active = true;
        st.startedAt = Date.now();
        try {
          await this.sendCdp(st, "Target.setAutoAttach", {
            autoAttach: true,
            waitForDebuggerOnStart: false,
            flatten: true,
          });
          const targets = await this.sendCdp(st, "Target.getTargets", {}).catch(() => null);
          const list: Array<{ targetId?: string; type?: string; url?: string }> =
            Array.isArray(targets?.targetInfos) ? targets.targetInfos : [];
          for (const t of list) {
            if (!t.targetId || isInternalTargetUrl(t.url ?? "")) continue;
            if (t.type === "page" || t.type === "iframe" || t.type === "worker" || t.type === "shared_worker" || t.type === "service_worker") {
              try {
                const attached = await this.sendCdp(st, "Target.attachToTarget", { targetId: t.targetId, flatten: true });
                const sid = String(attached?.sessionId ?? "");
                if (sid) await this.enableNetworkOnSession(st, sid);
              } catch {}
            }
          }
          // Fallback for direct page/mock CDP endpoints that don't expose Target.getTargets
          if (list.length === 0) {
            await this.sendCdp(st, "Network.enable", {}).catch(() => {});
          }
          this.log(`temp-env capture started for ${sessionId}`);
          resolvePromise();
        } catch (err) {
          st.active = false;
          st.lastError = err instanceof Error ? err.message : String(err);
          rejectPromise(err instanceof Error ? err : new Error(String(err)));
        }
      };

      ws.onmessage = (ev) => {
        this.handleCdpMessage(st, String(ev.data));
      };

      ws.onerror = () => {
        clearTimeout(openTimer);
        st.lastError = "CDP capture websocket error";
        if (!opened) rejectPromise(new Error(st.lastError));
      };

      ws.onclose = () => {
        clearTimeout(openTimer);
        st.active = false;
        st.attachedSessions.clear();
        st.inFlight.clear();
        this.failAllPending(st, new Error("CDP capture websocket closed"));
      };
    });

    return this.getStatus(sessionId);
  }

  stopCapture(sessionId: string): CaptureSessionSummary {
    const st = this.sessions.get(sessionId);
    if (!st) {
      return {
        sessionId,
        label: sessionId,
        active: false,
        entryCount: 0,
        droppedCount: 0,
        attachedTargets: 0,
        startedAt: 0,
        lastError: "",
      };
    }
    st.active = false;
    if (st.ws) {
      const ws = st.ws;
      st.ws = null;
      try { ws.close(); } catch {}
    }
    st.attachedSessions.clear();
    st.inFlight.clear();
    this.failAllPending(st, new Error("capture stopped"));
    return this.getStatus(sessionId);
  }

  clearCapture(sessionId: string): CaptureSessionSummary {
    const st = this.sessions.get(sessionId);
    if (st) {
      st.entries = [];
      st.droppedCount = 0;
      st.inFlight.clear();
    }
    return this.getStatus(sessionId);
  }

  getStatus(sessionId: string): CaptureSessionSummary {
    const st = this.sessions.get(sessionId);
    if (!st) {
      return {
        sessionId,
        label: sessionId,
        active: false,
        entryCount: 0,
        droppedCount: 0,
        attachedTargets: 0,
        startedAt: 0,
        lastError: "",
      };
    }
    return {
      sessionId: st.sessionId,
      label: st.label,
      active: st.active,
      entryCount: st.entries.length,
      droppedCount: st.droppedCount,
      attachedTargets: st.attachedSessions.size,
      startedAt: st.startedAt,
      lastError: st.lastError,
    };
  }

  listStatuses(): CaptureSessionSummary[] {
    return Array.from(this.sessions.keys()).map((id) => this.getStatus(id));
  }

  listEntries(
    sessionId: string,
    filter?: { search?: string; resourceType?: string; method?: string; limit?: number },
  ): CapturedNetworkEntry[] {
    const st = this.sessions.get(sessionId);
    if (!st) return [];
    let out = [...st.entries];
    if (filter?.resourceType && filter.resourceType !== "all") {
      const rt = filter.resourceType.toLowerCase();
      out = out.filter((e) => e.resourceType.toLowerCase() === rt);
    }
    if (filter?.method && filter.method !== "all") {
      const m = filter.method.toUpperCase();
      out = out.filter((e) => e.method === m);
    }
    if (filter?.search?.trim()) {
      const q = filter.search.trim().toLowerCase();
      out = out.filter((e) => e.url.toLowerCase().includes(q) || String(e.status).includes(q) || e.mimeType.toLowerCase().includes(q));
    }
    const limit = filter?.limit && filter.limit > 0 ? Math.min(CAPTURE_MAX_ENTRIES, filter.limit) : CAPTURE_MAX_ENTRIES;
    return out.slice(-limit).reverse();
  }

  getEntry(sessionId: string, entryId: string): CapturedNetworkEntry | null {
    const st = this.sessions.get(sessionId);
    if (!st) return null;
    return st.entries.find((e) => e.id === entryId) ?? null;
  }

  exportHar(sessionId: string, opts?: { maskSecrets?: boolean; redactFn?: (s: string) => string }) {
    const st = this.sessions.get(sessionId);
    return buildHar12(st?.entries ?? [], {
      maskSecrets: opts?.maskSecrets !== false,
      redactFn: opts?.redactFn,
      title: st?.label ?? sessionId,
    });
  }

  exportMarkdown(sessionId: string, opts?: { maskSecrets?: boolean; redactFn?: (s: string) => string }): string {
    const st = this.sessions.get(sessionId);
    return buildCaptureMarkdown(st?.label ?? sessionId, st?.entries ?? [], {
      maskSecrets: opts?.maskSecrets !== false,
      redactFn: opts?.redactFn,
    });
  }

  generateReplay(
    sessionId: string,
    entryId: string,
    format: ReplayFormat,
    opts?: { maskSecrets?: boolean; redactFn?: (s: string) => string },
  ): string {
    const entry = this.getEntry(sessionId, entryId);
    if (!entry) throw new Error(`抓包条目不存在：${entryId}`);
    return generateReplaySnippet(entry, format, {
      maskSecrets: opts?.maskSecrets !== false,
      redactFn: opts?.redactFn,
    });
  }

  dispose(): void {
    for (const sessionId of Array.from(this.sessions.keys())) {
      this.stopCapture(sessionId);
    }
    this.sessions.clear();
  }
}
