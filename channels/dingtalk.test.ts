import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentConversation } from "../agent-runner.ts";
import type { DingTalkWebSocketLike } from "./dingtalk.ts";
import { ChannelGateway } from "./gateway.ts";

class FakeDingTalkWebSocket implements DingTalkWebSocketLike {
  readyState = 1;
  sent: Array<Record<string, unknown>> = [];
  closed = false;
  private listeners: Record<string, Array<(ev: unknown) => void>> = {
    open: [],
    message: [],
    error: [],
    close: [],
  };

  addEventListener(type: "open" | "message" | "error" | "close", listener: (ev: any) => void): void {
    this.listeners[type]!.push(listener);
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }

  close(code?: number, reason?: string): void {
    if (this.closed) return;
    this.closed = true;
    this.readyState = 3;
    this.emit("close", { code: code ?? 1000, reason: reason ?? "" });
  }

  emitOpen(): void {
    this.emit("open", undefined);
  }

  emitFrame(frame: Record<string, unknown>): void {
    this.emit("message", { data: JSON.stringify(frame) });
  }

  private emit(type: string, ev: unknown): void {
    for (const fn of this.listeners[type] ?? []) fn(ev);
  }
}

function makeTempEnv() {
  const root = mkdtempSync(join(tmpdir(), "mlionix-dingtalk-test-"));
  const filesDir = join(root, "files");
  mkdirSync(filesDir, { recursive: true });
  return { root, filesDir };
}

async function waitFor(cond: () => boolean, timeoutMs = 3_000): Promise<void> {
  const start = Date.now();
  while (!cond()) {
    if (Date.now() - start > timeoutMs) throw new Error("waitFor timeout");
    await new Promise((r) => setTimeout(r, 20));
  }
}

describe("DingTalkChannelAdapter", () => {
  test("handshakes Stream mode, ACKs ping/callback, pairs DM, runs agent, and uploads screenshot via OpenAPI", async () => {
    const { root, filesDir } = makeTempEnv();
    let wsInstance: FakeDingTalkWebSocket | null = null;
    let connectedUrl = "";
    const httpCalls: Array<{ url: string; body?: unknown }> = [];
    const convs = new Map<string, AgentConversation>();
    let seq = 0;

    const fakeFetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      let parsedBody: unknown = undefined;
      if (typeof init?.body === "string") {
        try { parsedBody = JSON.parse(init.body); } catch { parsedBody = init.body; }
      }
      httpCalls.push({ url, body: parsedBody });

      if (url.endsWith("/v1.0/gateway/connections/open")) {
        return new Response(JSON.stringify({ endpoint: "wss://mock.dingtalk.local/connect", ticket: "tkt_abc" }), { status: 200 });
      }
      if (url.endsWith("/v1.0/oauth2/accessToken")) {
        return new Response(JSON.stringify({ accessToken: "dt_token_999", expireIn: 7200 }), { status: 200 });
      }
      if (url.includes("/media/upload")) {
        return new Response(JSON.stringify({ errcode: 0, errmsg: "ok", media_id: "@lADP_img_001" }), { status: 200 });
      }
      if (url.startsWith("https://webhook.dingtalk.local/")) {
        return new Response(JSON.stringify({ errcode: 0, errmsg: "ok" }), { status: 200 });
      }
      if (url.endsWith("/v1.0/robot/oToMessages/batchSend") || url.endsWith("/v1.0/robot/groupMessages/send")) {
        return new Response(JSON.stringify({ processQueryKey: "pqk_1" }), { status: 200 });
      }
      return new Response("not found", { status: 404 });
    }) as typeof fetch;

    const fakeAgent = {
      start(prompt: string): AgentConversation {
        const id = `conv_${++seq}`;
        const view: AgentConversation = {
          id,
          title: prompt,
          status: "running",
          billedMicro: 0,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          messages: [{ role: "user", content: prompt } as any],
        };
        convs.set(id, view);
        setTimeout(() => {
          writeFileSync(join(filesDir, "dt-shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 9, 8, 7]));
          convs.set(id, {
            ...view,
            status: "idle",
            messages: [{ role: "user", content: prompt } as any, { role: "assistant", content: "钉钉任务执行完成！" } as any],
          });
        }, 40);
        return view;
      },
      send(id: string, prompt: string): AgentConversation {
        return this.start(`${id}:${prompt}`);
      },
      get(id: string): AgentConversation {
        return convs.get(id)!;
      },
      stop() {},
      settingsView() {
        return { source: "own", model: "gpt-test" } as any;
      },
      filesDir() {
        return filesDir;
      },
    };

    const gateway = new ChannelGateway({
      root,
      agent: fakeAgent as any,
      fetchImpl: fakeFetch,
      dingtalkApiBase: "https://api.dingtalk.local",
      dingtalkOapiBase: "https://oapi.dingtalk.local",
      progressPollMs: 25,
      createDingTalkWebSocket: (url) => {
        connectedUrl = url;
        const ws = new FakeDingTalkWebSocket();
        wsInstance = ws;
        setTimeout(() => ws.emitOpen(), 10);
        return ws;
      },
    });

    try {
      await gateway.saveDingTalkConfig({ enabled: true, clientId: "ding_app_1", clientSecret: "ding_sec_1234567890" });
      await waitFor(() => gateway.dingtalkView().state === "running");
      expect(connectedUrl).toBe("wss://mock.dingtalk.local/connect?ticket=tkt_abc");

      // 1. SYSTEM ping must be ACKed with exact opaque data
      wsInstance!.emitFrame({
        type: "SYSTEM",
        headers: { topic: "ping", messageId: "sys_ping_1" },
        data: JSON.stringify({ opaque: "op_42" }),
      });
      await waitFor(() => wsInstance!.sent.some((f) => (f.headers as any)?.messageId === "sys_ping_1"));
      const pingAck = wsInstance!.sent.find((f) => (f.headers as any)?.messageId === "sys_ping_1")!;
      expect(pingAck.code).toBe(200);
      expect(pingAck.data).toBe(JSON.stringify({ opaque: "op_42" }));

      // 2. Pair DM chat
      const pairing = gateway.createDingTalkPairingCode();
      wsInstance!.emitFrame({
        type: "CALLBACK",
        headers: { topic: "/v1.0/im/bot/messages/get", messageId: "cb_pair_1" },
        data: JSON.stringify({
          conversationId: "cid_dm_1",
          conversationType: "1",
          msgId: "dt_msg_pair",
          senderNick: "测试同学",
          senderStaffId: "staff_007",
          sessionWebhook: "https://webhook.dingtalk.local/session1",
          sessionWebhookExpiredTime: Date.now() + 60_000,
          robotCode: "ding_app_1",
          msgtype: "text",
          text: { content: `/pair ${pairing.code}` },
        }),
      });
      await waitFor(() => gateway.dingtalkView().authorizedChats.length === 1);
      expect(gateway.dingtalkView().authorizedChats[0]!.chatId).toBe("staff_007");
      expect(wsInstance!.sent.some((f) => (f.headers as any)?.messageId === "cb_pair_1" && f.code === 200)).toBe(true);

      // 3. Send task message & verify webhook reply + OpenAPI screenshot upload
      wsInstance!.emitFrame({
        type: "CALLBACK",
        headers: { topic: "/v1.0/im/bot/messages/get", messageId: "cb_task_1" },
        data: JSON.stringify({
          conversationId: "cid_dm_1",
          conversationType: "1",
          msgId: "dt_msg_task",
          senderNick: "测试同学",
          senderStaffId: "staff_007",
          sessionWebhook: "https://webhook.dingtalk.local/session1",
          sessionWebhookExpiredTime: Date.now() + 60_000,
          robotCode: "ding_app_1",
          msgtype: "text",
          text: { content: "打开首页并截图" },
        }),
      });

      await waitFor(() =>
        httpCalls.some(
          (c) =>
            c.url.endsWith("/v1.0/robot/oToMessages/batchSend")
            && (c.body as any)?.msgKey === "sampleImageMsg"
            && String((c.body as any)?.msgParam ?? "").includes("@lADP_img_001"),
        ),
      );

      expect(
        httpCalls.some(
          (c) =>
            c.url === "https://webhook.dingtalk.local/session1"
            && String((c.body as any)?.markdown?.text ?? "").includes("钉钉任务执行完成"),
        ),
      ).toBe(true);

      // 4. Proactive test message via OpenAPI
      await gateway.testDingTalkChat("staff_007");
      expect(
        httpCalls.some(
          (c) =>
            c.url.endsWith("/v1.0/robot/oToMessages/batchSend")
            && (c.body as any)?.msgKey === "sampleMarkdown"
            && Array.isArray((c.body as any)?.userIds)
            && (c.body as any).userIds[0] === "staff_007",
        ),
      ).toBe(true);
    } finally {
      await gateway.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
