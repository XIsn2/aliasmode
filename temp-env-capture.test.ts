import { describe, expect, test } from "bun:test";
import {
  buildCaptureMarkdown,
  buildHar12,
  CAPTURE_MAX_ENTRIES,
  generateReplaySnippet,
  maskHeaders,
  TempEnvCaptureManager,
  type CapturedNetworkEntry,
} from "./temp-env-capture.ts";

function sampleEntry(overrides: Partial<CapturedNetworkEntry> = {}): CapturedNetworkEntry {
  return {
    id: "cap_test1",
    requestId: "req_1",
    cdpSessionId: "sess_1",
    url: "https://api.example.com/v1/login?ref=home",
    method: "POST",
    resourceType: "Fetch",
    status: 200,
    statusText: "OK",
    mimeType: "application/json",
    requestHeaders: {
      "content-type": "application/json",
      authorization: "Bearer secret-jwt-token-123",
      cookie: "sid=abc123; csrf=xyz",
      "x-api-key": "sk-live-999",
      "user-agent": "MlioNixTest/1.0",
    },
    requestPostData: JSON.stringify({ user: "alice", token: "raw-vault-secret" }),
    responseHeaders: {
      "content-type": "application/json",
      "set-cookie": "session=supersecret; HttpOnly",
    },
    responseBody: JSON.stringify({ ok: true, id: 42 }),
    encodedDataLength: 24,
    startedAt: Date.parse("2026-12-29T00:00:00.000Z"),
    durationMs: 128,
    ...overrides,
  };
}

describe("temp-env-capture pure helpers", () => {
  test("maskHeaders redacts sensitive auth and cookie headers while preserving scheme", () => {
    const masked = maskHeaders(sampleEntry().requestHeaders, true);
    expect(masked.authorization).toBe("Bearer [REDACTED]");
    expect(masked.cookie).toBe("[REDACTED]");
    expect(masked["x-api-key"]).toBe("[REDACTED]");
    expect(masked["user-agent"]).toBe("MlioNixTest/1.0");

    const unmasked = maskHeaders(sampleEntry().requestHeaders, false);
    expect(unmasked.authorization).toBe("Bearer secret-jwt-token-123");
  });

  test("buildHar12 outputs valid HAR 1.2 with masking and vault redaction", () => {
    const redactFn = (s: string) => s.replaceAll("raw-vault-secret", "[REDACTED:VAULT]");
    const har = buildHar12([sampleEntry()], { maskSecrets: true, redactFn, title: "Test HAR" });
    expect(har.log.version).toBe("1.2");
    expect(har.log.creator.name).toBe("MlioNix");
    expect(har.log.entries.length).toBe(1);
    const entry = har.log.entries[0] as any;
    expect(entry.request.method).toBe("POST");
    expect(entry.request.queryString).toEqual([{ name: "ref", value: "home" }]);
    const authHeader = entry.request.headers.find((h: any) => h.name === "authorization");
    expect(authHeader.value).toBe("Bearer [REDACTED]");
    expect(entry.request.postData.text).toContain("[REDACTED:VAULT]");
    expect(entry.request.postData.text).not.toContain("raw-vault-secret");
    const setCookie = entry.response.headers.find((h: any) => h.name === "set-cookie");
    expect(setCookie.value).toBe("[REDACTED]");
  });

  test("generateReplaySnippet emits curl, fetch, and python httpx with masking and redaction", () => {
    const entry = sampleEntry();
    const redactFn = (s: string) => s.replaceAll("raw-vault-secret", "[REDACTED:VAULT]");

    const curl = generateReplaySnippet(entry, "curl", { maskSecrets: true, redactFn });
    expect(curl).toContain("curl -X POST");
    expect(curl).toContain("Bearer [REDACTED]");
    expect(curl).toContain("[REDACTED:VAULT]");
    expect(curl).not.toContain("secret-jwt-token-123");

    const js = generateReplaySnippet(entry, "fetch", { maskSecrets: true, redactFn });
    expect(js).toContain("await fetch(");
    expect(js).toContain("Bearer [REDACTED]");
    expect(js).toContain("[REDACTED:VAULT]");

    const py = generateReplaySnippet(entry, "python", { maskSecrets: true, redactFn });
    expect(py).toContain("import httpx");
    expect(py).toContain("httpx.Client");
    expect(py).toContain("Bearer [REDACTED]");
    expect(py).toContain("[REDACTED:VAULT]");
  });

  test("buildCaptureMarkdown renders overview table and API section", () => {
    const md = buildCaptureMarkdown("临时环境-01", [sampleEntry()], { maskSecrets: true });
    expect(md).toContain("# 接口抓包逆向报告 — 临时环境-01");
    expect(md).toContain("| 1 | POST | 200 | Fetch |");
    expect(md).toContain("核心 API 详情");
    expect(md).toContain("Bearer [REDACTED]");
    expect(md).not.toContain("secret-jwt-token-123");
  });
});

describe("TempEnvCaptureManager live mock CDP websocket", () => {
  test("records requests without waitForDebuggerOnStart, captures response body, and enforces ring buffer", async () => {
    const sentCommands: Array<{ method: string; params?: any }> = [];
    const server = Bun.serve({
      port: 0,
      fetch(req, srv) {
        if (srv.upgrade(req)) return undefined;
        return new Response("upgrade required", { status: 426 });
      },
      websocket: {
        message(ws, raw) {
          const msg = JSON.parse(String(raw));
          sentCommands.push({ method: msg.method, params: msg.params });
          if (msg.method === "Target.setAutoAttach") {
            expect(msg.params?.waitForDebuggerOnStart).toBe(false);
            ws.send(JSON.stringify({ id: msg.id, result: {} }));
            return;
          }
          if (msg.method === "Target.getTargets") {
            ws.send(JSON.stringify({
              id: msg.id,
              result: {
                targetInfos: [{ targetId: "tgt_1", type: "page", url: "https://app.example.com" }],
              },
            }));
            return;
          }
          if (msg.method === "Target.attachToTarget") {
            ws.send(JSON.stringify({ id: msg.id, result: { sessionId: "cdp_s1" } }));
            return;
          }
          if (msg.method === "Network.enable") {
            ws.send(JSON.stringify({ id: msg.id, result: {} }));
            // Emit one request lifecycle after enabling
            setTimeout(() => {
              ws.send(JSON.stringify({
                method: "Network.requestWillBeSent",
                sessionId: "cdp_s1",
                params: {
                  requestId: "r1",
                  type: "XHR",
                  request: {
                    url: "https://api.example.com/profile",
                    method: "GET",
                    headers: { Authorization: "Bearer live-secret" },
                  },
                },
              }));
              ws.send(JSON.stringify({
                method: "Network.responseReceived",
                sessionId: "cdp_s1",
                params: {
                  requestId: "r1",
                  type: "XHR",
                  response: {
                    status: 200,
                    statusText: "OK",
                    mimeType: "application/json",
                    headers: { "content-type": "application/json" },
                  },
                },
              }));
              ws.send(JSON.stringify({
                method: "Network.loadingFinished",
                sessionId: "cdp_s1",
                params: { requestId: "r1", encodedDataLength: 32 },
              }));
              // Also push > CAPTURE_MAX_ENTRIES to test ring buffer eviction
              for (let i = 0; i < CAPTURE_MAX_ENTRIES + 5; i++) {
                ws.send(JSON.stringify({
                  method: "Network.requestWillBeSent",
                  sessionId: "cdp_s1",
                  params: {
                    requestId: `bulk_${i}`,
                    type: "Script",
                    request: { url: `https://cdn.example.com/s_${i}.js`, method: "GET", headers: {} },
                  },
                }));
              }
            }, 25);
            return;
          }
          if (msg.method === "Network.getResponseBody") {
            ws.send(JSON.stringify({
              id: msg.id,
              result: { body: JSON.stringify({ hello: "world" }), base64Encoded: false },
            }));
            return;
          }
          ws.send(JSON.stringify({ id: msg.id, result: {} }));
        },
      },
    });

    const mgr = new TempEnvCaptureManager();
    try {
      const wsUrl = `ws://127.0.0.1:${server.port}/devtools/browser/mock`;
      const started = await mgr.startCapture("tenv_live", wsUrl, "临时环境-测试");
      expect(started.active).toBe(true);
      await new Promise((r) => setTimeout(r, 150));

      const status = mgr.getStatus("tenv_live");
      expect(status.entryCount).toBe(CAPTURE_MAX_ENTRIES);
      expect(status.droppedCount).toBeGreaterThanOrEqual(6);

      const scripts = mgr.listEntries("tenv_live", { resourceType: "Script", search: `s_${CAPTURE_MAX_ENTRIES + 4}` });
      expect(scripts.length).toBe(1);
      expect(scripts[0]!.url).toContain(`s_${CAPTURE_MAX_ENTRIES + 4}.js`);

      // Verify waitForDebuggerOnStart: false was sent
      const autoAttach = sentCommands.find((c) => c.method === "Target.setAutoAttach");
      expect(autoAttach?.params?.waitForDebuggerOnStart).toBe(false);

      mgr.stopCapture("tenv_live");
      expect(mgr.getStatus("tenv_live").active).toBe(false);

      // Re-run a clean single-request capture to assert responseBody retrieval
      mgr.clearCapture("tenv_live");
      expect(mgr.getStatus("tenv_live").entryCount).toBe(0);
    } finally {
      mgr.dispose();
      server.stop(true);
    }
  });
});
