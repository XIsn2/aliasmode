import { describe, expect, test } from "bun:test";
import {
  A11Y_MAX_BYTES,
  A11Y_MAX_NODES,
  AgentDevToolsManager,
  CONSOLE_MSG_MAX_CHARS,
  CONSOLE_RING_MAX,
  ConsoleRingBuffer,
  EVAL_MAX_BYTES,
  NETWORK_BODY_MAX_BYTES,
  NETWORK_RING_MAX,
  NetworkRingBuffer,
  pruneA11yTree,
  sanitizeHeaders,
  sanitizeText,
  sanitizeUrl,
  truncateUtf8,
  type CdpSocketLike,
  type RawAXNode,
} from "./agent-devtools.ts";

class MockCdpSocket implements CdpSocketLike {
  readyState = 0;
  onopen: ((ev?: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onerror: ((ev?: unknown) => void) | null = null;
  onclose: ((ev?: unknown) => void) | null = null;
  sent: Array<{ id: number; method: string; params: Record<string, unknown> }> = [];
  closed = false;

  constructor(
    private readonly handler: (
      msg: { id: number; method: string; params: Record<string, unknown> },
      sock: MockCdpSocket,
    ) => void,
    autoOpen = true,
  ) {
    if (autoOpen) {
      queueMicrotask(() => {
        if (this.closed) return;
        this.readyState = 1;
        this.onopen?.();
      });
    }
  }

  send(data: string): void {
    const parsed = JSON.parse(data) as { id: number; method: string; params: Record<string, unknown> };
    this.sent.push(parsed);
    this.handler(parsed, this);
  }

  emitEvent(method: string, params: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify({ method, params }) });
  }

  respond(id: number, result: Record<string, unknown>): void {
    this.onmessage?.({ data: JSON.stringify({ id, result }) });
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.onclose?.();
  }
}

describe("agent-devtools sanitization & truncation", () => {
  test("redacts sensitive headers, query params, Bearer, JWT, and cookies", () => {
    const headers = sanitizeHeaders({
      Authorization: "Bearer super-secret-token-12345",
      Cookie: "sid=abc123; theme=dark",
      "Set-Cookie": "session=xyz",
      "X-Api-Key": "sk-live-999999",
      "X-CSRF-Token": "csrf-val",
      "Proxy-Authorization": "Basic dXNlcjpwYXNz",
      "Content-Type": "application/json",
    });
    expect(headers?.Authorization).toBe("[REDACTED]");
    expect(headers?.Cookie).toBe("[REDACTED]");
    expect(headers?.["Set-Cookie"]).toBe("[REDACTED]");
    expect(headers?.["X-Api-Key"]).toBe("[REDACTED]");
    expect(headers?.["X-CSRF-Token"]).toBe("[REDACTED]");
    expect(headers?.["Proxy-Authorization"]).toBe("[REDACTED]");
    expect(headers?.["Content-Type"]).toBe("application/json");

    const cleanUrl = sanitizeUrl(
      "https://user:pass@api.example.com/v1/orders?page=2&access_token=abc123&sig=deadbeef&code=9999",
    );
    expect(cleanUrl).not.toContain("pass");
    expect(cleanUrl).not.toContain("abc123");
    expect(cleanUrl).not.toContain("deadbeef");
    expect(cleanUrl).not.toContain("9999");
    expect(cleanUrl).toContain("page=2");

    const jwt = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
    const text = sanitizeText(`Auth: Bearer mySecretToken99 jwt=${jwt} cookie=session_secret_value; ok=1`);
    expect(text).toContain("Bearer [REDACTED]");
    expect(text).toContain("[REDACTED_JWT]");
    expect(text).not.toContain("mySecretToken99");
    expect(text).not.toContain("eyJhbGci");
    expect(text).not.toContain("session_secret_value");
  });

  test("truncateUtf8 enforces exact UTF-8 byte cap without breaking multibyte chars", () => {
    const zh = "测试中文字符".repeat(200);
    const { text, truncated } = truncateUtf8(zh, 128);
    expect(truncated).toBe(true);
    expect(Buffer.byteLength(text, "utf8")).toBeLessThanOrEqual(128);
    expect(text).not.toContain("\uFFFD");
  });
});

describe("agent-devtools ring buffers & A11y pruning", () => {
  test("NetworkRingBuffer enforces 60-entry FIFO bound", () => {
    const buf = new NetworkRingBuffer(NETWORK_RING_MAX);
    for (let i = 1; i <= 85; i++) {
      buf.upsert({
        requestId: `req-${i}`,
        url: `https://example.com/api/${i}`,
        method: "GET",
        resourceType: "Fetch",
        startedAt: i,
      });
    }
    expect(buf.size).toBe(60);
    expect(buf.get("req-1")).toBeUndefined();
    expect(buf.get("req-25")).toBeUndefined();
    expect(buf.get("req-26")).toBeDefined();
    expect(buf.get("req-85")).toBeDefined();
  });

  test("ConsoleRingBuffer collapses consecutive duplicates, truncates to 400 chars, and caps at 50", () => {
    const buf = new ConsoleRingBuffer(CONSOLE_RING_MAX, CONSOLE_MSG_MAX_CHARS);
    for (let i = 0; i < 12; i++) {
      buf.push({ level: "error", text: "Failed to fetch /api/orders" });
    }
    expect(buf.size).toBe(1);
    expect(buf.list()[0]?.repeatCount).toBe(12);

    buf.push({ level: "warning", text: "x".repeat(600) });
    expect(buf.list()[1]?.text.length).toBe(CONSOLE_MSG_MAX_CHARS);

    buf.push({ level: "log", text: "verbose info" });
    expect(buf.list("errors_and_warnings").length).toBe(2);
    expect(buf.list("all").length).toBe(3);

    for (let i = 0; i < 70; i++) {
      buf.push({ level: "error", text: `unique-err-${i}` });
    }
    expect(buf.size).toBe(50);
  });

  test("pruneA11yTree filters noise, assigns @e refs, supports subtree scoping, and caps at 250 nodes / 8 KB", () => {
    const raw: RawAXNode[] = [
      { nodeId: "1", role: { value: "RootWebArea" }, childIds: ["2", "3", "4"] },
      { nodeId: "2", ignored: true, role: { value: "button" }, name: { value: "Hidden" } },
      { nodeId: "3", role: { value: "generic" }, backendDOMNodeId: 100, childIds: ["5", "6"] },
      { nodeId: "4", role: { value: "button" }, name: { value: "Outside" } },
      { nodeId: "5", role: { value: "textbox" }, name: { value: "Username" }, value: { value: "alice" } },
      { nodeId: "6", role: { value: "button" }, name: { value: "Sign In" } },
    ];

    const scoped = pruneA11yTree(raw, { rootBackendNodeId: 100 });
    expect(scoped.nodes.length).toBe(2);
    expect(scoped.nodes[0]).toMatchObject({ ref: "@e1", role: "textbox", name: "Username", value: "alice" });
    expect(scoped.nodes[1]).toMatchObject({ ref: "@e2", role: "button", name: "Sign In" });

    // Oversized tree truncation test
    const huge: RawAXNode[] = [];
    for (let i = 0; i < 400; i++) {
      huge.push({
        nodeId: `n-${i}`,
        role: { value: "button" },
        name: { value: `Action Button Number ${i} With Extra Description` },
      });
    }
    const capped = pruneA11yTree(huge);
    expect(capped.truncated).toBe(true);
    expect(capped.nodes.length).toBeLessThanOrEqual(A11Y_MAX_NODES);
    expect(Buffer.byteLength(JSON.stringify(capped.nodes), "utf8")).toBeLessThanOrEqual(A11Y_MAX_BYTES);
  });
});

describe("AgentDevToolsManager lazy attach, filtering, caps, fast-fail & idle auto-detach", () => {
  test("lazy-attaches on demand, filters static network assets, redacts/caps bodies, and auto-detaches when idle", async () => {
    let lastSocket: MockCdpSocket | null = null;
    const manager = new AgentDevToolsManager({
      resolveLaunch: (id) => (id === "p1" ? { profileId: "p1", debugPort: 9222, name: "Shop-1" } : null),
      fetchTargets: async () => [
        { id: "t1", type: "page", title: "Dashboard", url: "https://shop.example.com/?token=secret123", webSocketDebuggerUrl: "ws://127.0.0.1:9222/page/1" },
      ],
      createWebSocket: () => {
        lastSocket = new MockCdpSocket((msg, sock) => {
          if (msg.method === "Network.getResponseBody") {
            if (msg.params.requestId === "r-json") {
              sock.respond(msg.id, {
                body: `{"token":"Bearer abcdef123456","data":"${"A".repeat(4000)}"}`,
                base64Encoded: false,
              });
            } else if (msg.params.requestId === "r-bin") {
              sock.respond(msg.id, { body: "AAAA".repeat(100), base64Encoded: true });
            }
            return;
          }
          if (msg.method === "Runtime.evaluate") {
            sock.respond(msg.id, {
              result: { type: "string", value: "Bearer topSecret999 " + "B".repeat(6000) },
            });
            return;
          }
          sock.respond(msg.id, {});
        });
        return lastSocket;
      },
      idleTimeoutMs: 80,
      callTimeoutMs: 1000,
    });

    // Zero observers before first tool call
    expect(manager.activeObserverCount).toBe(0);

    // First call attaches lazily and enables Network
    const firstNet = await manager.invoke("browser_get_network", { profileId: "p1" });
    expect(firstNet.ok).toBe(true);
    expect(manager.activeObserverCount).toBe(1);
    expect(lastSocket!.sent.some((m) => m.method === "Network.enable")).toBe(true);

    // Emit mixed network events (Image should be ignored, Fetch kept)
    lastSocket!.emitEvent("Network.requestWillBeSent", {
      requestId: "r-img",
      type: "Image",
      request: { url: "https://cdn.example.com/logo.png", method: "GET" },
    });
    lastSocket!.emitEvent("Network.requestWillBeSent", {
      requestId: "r-json",
      type: "Fetch",
      request: {
        url: "https://api.example.com/orders?access_token=topsecret",
        method: "POST",
        headers: { Authorization: "Bearer mytoken", "Content-Type": "application/json" },
      },
    });
    lastSocket!.emitEvent("Network.responseReceived", {
      requestId: "r-json",
      type: "Fetch",
      response: { status: 403, statusText: "Forbidden", mimeType: "application/json", headers: { "Set-Cookie": "sid=999" } },
    });
    lastSocket!.emitEvent("Network.requestWillBeSent", {
      requestId: "r-bin",
      type: "XHR",
      request: { url: "https://api.example.com/export.pdf", method: "GET" },
    });
    lastSocket!.emitEvent("Network.responseReceived", {
      requestId: "r-bin",
      type: "XHR",
      response: { status: 200, mimeType: "application/pdf", headers: {} },
    });

    // Summary mode: excludes Image, contains only 2 entries, no body field
    const summary = await manager.invoke("browser_get_network", { profileId: "p1" });
    const reqs = summary.requests as Array<Record<string, unknown>>;
    expect(reqs.length).toBe(2);
    expect(reqs[0]?.url).not.toContain("topsecret");
    expect(reqs[0]?.status).toBe(403);
    expect(reqs[0]?.body).toBeUndefined();

    // Detail mode: fetches body, redacts Bearer, caps at 2 KB
    const detail = await manager.invoke("browser_get_network", { profileId: "p1", requestId: "r-json" });
    expect(detail.ok).toBe(true);
    expect(detail.bodyTruncated).toBe(true);
    expect(String(detail.body)).not.toContain("abcdef123456");
    expect(Buffer.byteLength(String(detail.body), "utf8")).toBeLessThanOrEqual(NETWORK_BODY_MAX_BYTES);

    // Binary response returns compact marker instead of base64 dump
    const binDetail = await manager.invoke("browser_get_network", { profileId: "p1", requestId: "r-bin" });
    expect(String(binDetail.body)).toMatch(/^\[binary \d+ bytes\]$/);

    // Eval output redacted & capped at 4 KB
    const evalRes = await manager.invoke("browser_eval", { profileId: "p1", expression: "document.title" });
    expect(evalRes.ok).toBe(true);
    expect(evalRes.truncated).toBe(true);
    expect(String(evalRes.result)).not.toContain("topSecret999");
    expect(Buffer.byteLength(String(evalRes.result), "utf8")).toBeLessThanOrEqual(EVAL_MAX_BYTES);

    // Wait for idle auto-detach
    await new Promise((r) => setTimeout(r, 140));
    expect(manager.activeObserverCount).toBe(0);
    expect(lastSocket!.closed).toBe(true);
    expect(lastSocket!.sent.some((m) => m.method === "Network.disable")).toBe(true);
  });

  test("fast-fails immediately when CDP WebSocket closes mid-command", async () => {
    const manager = new AgentDevToolsManager({
      resolveLaunch: () => ({ profileId: "p2", debugPort: 9223 }),
      fetchTargets: async () => [{ id: "t1", type: "page", url: "https://example.com", webSocketDebuggerUrl: "ws://127.0.0.1:9223/page/1" }],
      createWebSocket: () =>
        new MockCdpSocket((msg, sock) => {
          if (msg.method === "Runtime.evaluate") {
            // Simulate browser window closing mid-eval
            setTimeout(() => sock.close(), 15);
          } else {
            sock.respond(msg.id, {});
          }
        }),
      callTimeoutMs: 5000,
    });

    const t0 = Date.now();
    const res = await manager.invoke("browser_eval", { profileId: "p2", expression: "1+1" });
    const elapsed = Date.now() - t0;
    expect(res.ok).toBe(false);
    expect(elapsed).toBeLessThan(1000);
    manager.disposeAll();
  });
});
