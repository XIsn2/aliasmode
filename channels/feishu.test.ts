import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentConversation, AgentSettingsView } from "../agent-runner.ts";
import { decodeFeishuFrame, encodeFeishuFrame, getFrameHeader } from "./feishu-proto.ts";
import {
  extractFeishuPairCode,
  isBotMentionedInGroup,
  parseFeishuTextContent,
  stripFeishuMentions,
  type FeishuWebSocketLike,
} from "./feishu.ts";
import { ChannelGateway } from "./gateway.ts";

const tempDirs: string[] = [];

function makeTempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "mlionix-feishu-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length) {
    const dir = tempDirs.pop()!;
    rmSync(dir, { recursive: true, force: true });
  }
});

interface RecordedApiCall {
  method: string;
  path: string;
  body: any;
  isMultipart: boolean;
}

function createMockFeishuFetch(calls: RecordedApiCall[]): typeof fetch {
  let msgSeq = 1;
  return (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const isMultipart = init?.body instanceof FormData;
    const body = isMultipart ? "[FormData]" : init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ method, path: url.pathname, body, isMultipart });

    if (url.pathname === "/callback/ws/endpoint") {
      return Response.json({
        code: 0,
        data: {
          URL: "wss://mock.feishu.local/ws?service_id=42",
          ClientConfig: { PingInterval: 120 },
        },
      });
    }
    if (url.pathname === "/open-apis/auth/v3/tenant_access_token/internal") {
      return Response.json({ code: 0, tenant_access_token: "t-mock-token", expire: 7200 });
    }
    if (url.pathname === "/open-apis/bot/v3/info") {
      return Response.json({ code: 0, bot: { app_name: "MlioNix 助手", open_id: "ou_bot_999" } });
    }
    if (url.pathname.startsWith("/open-apis/im/v1/chats/")) {
      return Response.json({ code: 0, data: { name: "运营飞书群" } });
    }
    if (url.pathname === "/open-apis/im/v1/images" && method === "POST") {
      return Response.json({ code: 0, data: { image_key: "img_v3_mock_001" } });
    }
    if (url.pathname === "/open-apis/im/v1/messages" && method === "POST") {
      msgSeq += 1;
      return Response.json({ code: 0, data: { message_id: `om_mock_${msgSeq}` } });
    }
    if (url.pathname.startsWith("/open-apis/im/v1/messages/") && method === "PATCH") {
      return Response.json({ code: 0, data: {} });
    }
    return Response.json({ code: 404, msg: `Unknown mock route ${method} ${url.pathname}` }, { status: 404 });
  }) as typeof fetch;
}

class MockWebSocket implements FeishuWebSocketLike {
  binaryType = "arraybuffer";
  readyState = 1;
  onopen: ((ev: any) => void) | null = null;
  onmessage: ((ev: any) => void) | null = null;
  onerror: ((ev: any) => void) | null = null;
  onclose: ((ev: any) => void) | null = null;
  sent: Uint8Array[] = [];

  constructor(public readonly url: string) {
    queueMicrotask(() => {
      this.onopen?.({});
    });
  }

  send(data: Uint8Array | ArrayBuffer | string): void {
    if (data instanceof Uint8Array) this.sent.push(data);
    else if (data instanceof ArrayBuffer) this.sent.push(new Uint8Array(data));
  }

  close(code = 1000, reason = ""): void {
    if (this.readyState === 3) return;
    this.readyState = 3;
    this.onclose?.({ code, reason });
  }
}

function createFakeAgent(root: string, options?: { writeScreenshot?: boolean }) {
  const filesDir = join(root, "agent", "files");
  mkdirSync(filesDir, { recursive: true });
  const conversations = new Map<string, AgentConversation>();
  let seq = 0;
  const stoppedIds: string[] = [];

  const finishSoon = (conv: AgentConversation, reply: string) => {
    setTimeout(() => {
      conv.messages.push({
        role: "assistant",
        content: null,
        tool_calls: [{ id: "tc_1", type: "function", function: { name: "mlionix_profiles_list", arguments: "{}" } }],
      });
    }, 10);
    setTimeout(() => {
      conv.messages.push({ role: "tool", tool_call_id: "tc_1", content: "ok" });
      if (options?.writeScreenshot) {
        writeFileSync(join(filesDir, "feishu_shot.png"), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      }
      conv.messages.push({ role: "assistant", content: reply });
      conv.status = "idle";
      conv.updatedAt = new Date().toISOString();
    }, 35);
  };

  return {
    stoppedIds,
    filesDir: () => filesDir,
    settingsView: (): AgentSettingsView => ({ source: "mlionix", baseUrl: "", model: "", hasKey: false }),
    start(prompt: unknown): AgentConversation {
      seq += 1;
      const id = `11111111-1111-4111-8111-${String(seq).padStart(12, "0")}`;
      const now = new Date().toISOString();
      const conv: AgentConversation = {
        id,
        title: String(prompt),
        createdAt: now,
        updatedAt: now,
        status: "running",
        billedMicro: 0,
        messages: [{ role: "user", content: String(prompt) }],
      };
      conversations.set(id, conv);
      finishSoon(conv, `飞书完成：${String(prompt)}`);
      return structuredClone(conv);
    },
    send(id: string, prompt: unknown): AgentConversation {
      const conv = conversations.get(id);
      if (!conv) throw new Error("Unknown conversation");
      conv.messages.push({ role: "user", content: String(prompt) });
      conv.status = "running";
      finishSoon(conv, `飞书继续完成：${String(prompt)}`);
      return structuredClone(conv);
    },
    get(id: string): AgentConversation {
      const conv = conversations.get(id);
      if (!conv) throw new Error("Unknown conversation");
      return structuredClone(conv);
    },
    async stop(id: string): Promise<AgentConversation> {
      stoppedIds.push(id);
      const conv = conversations.get(id);
      if (!conv) throw new Error("Unknown conversation");
      conv.status = "idle";
      return structuredClone(conv);
    },
  };
}

describe("Feishu channel gateway", () => {
  test("protobuf pbbp2.Frame round-trip and helper parsers work cleanly", () => {
    const payload = new TextEncoder().encode(JSON.stringify({ ok: true }));
    const encoded = encodeFeishuFrame({
      seqId: 123456n,
      logId: 9876543210n,
      service: 42,
      method: 1,
      headers: [
        { key: "type", value: "event" },
        { key: "message_id", value: "msg_1" },
      ],
      payloadEncoding: "utf-8",
      payloadType: "json",
      payload,
      logIdNew: "log_new_1",
    });
    const decoded = decodeFeishuFrame(encoded);
    expect(decoded.seqId).toBe(123456n);
    expect(decoded.logId).toBe(9876543210n);
    expect(decoded.service).toBe(42);
    expect(decoded.method).toBe(1);
    expect(getFrameHeader(decoded, "type")).toBe("event");
    expect(getFrameHeader(decoded, "message_id")).toBe("msg_1");
    expect(new TextDecoder().decode(decoded.payload)).toBe('{"ok":true}');
    expect(decoded.logIdNew).toBe("log_new_1");

    expect(parseFeishuTextContent('{"text":"@_user_1 /pair 123456"}')).toBe("@_user_1 /pair 123456");
    expect(stripFeishuMentions("@_user_1 打开环境A", [{ key: "@_user_1", name: "MlioNix 助手" }])).toBe("打开环境A");
    expect(extractFeishuPairCode("/pair 123456")).toBe("123456");
    expect(isBotMentionedInGroup([{ key: "@_user_1", id: { open_id: "ou_bot_999" } }], "@_user_1 hi", "ou_bot_999")).toBe(true);
    expect(isBotMentionedInGroup([{ key: "@_user_1", id: { open_id: "ou_other" } }], "@_user_1 hi", "ou_bot_999")).toBe(false);
  });

  test("connects WS, pairs group, ACKs binary frame, patches progress card, uploads screenshot, and handles /stop /new /revoke", async () => {
    const root = makeTempRoot();
    const calls: RecordedApiCall[] = [];
    const sockets: MockWebSocket[] = [];
    const agent = createFakeAgent(root, { writeScreenshot: true });
    const gateway = new ChannelGateway({
      root,
      agent,
      fetchImpl: createMockFeishuFetch(calls),
      createFeishuWebSocket: (url) => {
        const ws = new MockWebSocket(url);
        sockets.push(ws);
        return ws;
      },
      progressPollMs: 15,
    });

    try {
      const view = await gateway.saveFeishuConfig({
        enabled: true,
        domain: "feishu",
        appId: "cli_test_app_001",
        appSecret: "sec_1234567890abcdef",
      });
      await new Promise((r) => setTimeout(r, 15));

      expect(view.enabled).toBe(true);
      expect(view.appId).toBe("cli_test_app_001");
      expect(view.hasSecret).toBe(true);
      expect(view.secretHint).toBe("sec_12••••cdef");
      expect(gateway.feishuView().state).toBe("running");
      expect(gateway.feishuView().botName).toBe("MlioNix 助手");
      expect(gateway.feishuView().botOpenId).toBe("ou_bot_999");
      expect(sockets.length).toBe(1);

      // Pair a Feishu group via binary WebSocket DATA frame and verify ACK
      const pairing = gateway.createFeishuPairingCode();
      const pairEventBytes = new TextEncoder().encode(JSON.stringify({
        header: { event_id: "ev_pair_1", event_type: "im.message.receive_v1" },
        event: {
          sender: { sender_type: "user", sender_id: { open_id: "ou_boss" } },
          message: {
            message_id: "om_in_1",
            chat_id: "oc_group_1",
            chat_type: "group",
            message_type: "text",
            content: JSON.stringify({ text: `@_user_1 /pair ${pairing.code}` }),
            mentions: [{ key: "@_user_1", id: { open_id: "ou_bot_999" } }],
          },
        },
      }));
      const acks: Uint8Array[] = [];
      const incomingFrame = encodeFeishuFrame({
        seqId: 7n,
        logId: 88n,
        service: 42,
        method: 1,
        headers: [{ key: "type", value: "event" }, { key: "message_id", value: "m1" }],
        payload: pairEventBytes,
      });
      await gateway.feishu.handleIncomingBinary(incomingFrame, (ack) => acks.push(ack));

      expect(acks.length).toBe(1);
      const decodedAck = decodeFeishuFrame(acks[0]!);
      expect(new TextDecoder().decode(decodedAck.payload)).toBe('{"code":200}');
      expect(gateway.feishuView().authorizedChats.length).toBe(1);
      expect(gateway.feishuView().authorizedChats[0]!.title).toBe("运营飞书群");

      // Duplicate event_id is ignored
      const callCountBeforeDup = calls.length;
      await gateway.feishu.handleIncomingBinary(incomingFrame, () => {});
      expect(calls.length).toBe(callCountBeforeDup);

      // Group message without @bot is ignored
      await gateway.feishu.handleEvent({
        header: { event_id: "ev_ignore_1", event_type: "im.message.receive_v1" },
        event: {
          sender: { sender_type: "user" },
          message: {
            message_id: "om_in_2",
            chat_id: "oc_group_1",
            chat_type: "group",
            message_type: "text",
            content: JSON.stringify({ text: "大家好" }),
          },
        },
      });
      expect(calls.length).toBe(callCountBeforeDup);

      // Group message with @bot runs agent, patches interactive card, and uploads screenshot
      await gateway.feishu.handleEvent({
        header: { event_id: "ev_run_1", event_type: "im.message.receive_v1" },
        event: {
          sender: { sender_type: "user", sender_id: { open_id: "ou_member_2" } },
          message: {
            message_id: "om_in_3",
            chat_id: "oc_group_1",
            chat_type: "group",
            message_type: "text",
            content: JSON.stringify({ text: "@_user_1 帮我列出环境并截图" }),
            mentions: [{ key: "@_user_1", id: { open_id: "ou_bot_999" } }],
          },
        },
      });

      const patchCalls = calls.filter((c) => c.method === "PATCH" && c.path.startsWith("/open-apis/im/v1/messages/"));
      expect(patchCalls.length).toBeGreaterThanOrEqual(1);
      expect(patchCalls.some((c) => String(c.body.content).includes("飞书完成：帮我列出环境并截图"))).toBe(true);

      const uploadCalls = calls.filter((c) => c.method === "POST" && c.path === "/open-apis/im/v1/images");
      expect(uploadCalls.length).toBe(1);
      expect(uploadCalls[0]?.isMultipart).toBe(true);

      const imageSendCalls = calls.filter((c) => c.method === "POST" && c.path === "/open-apis/im/v1/messages" && c.body.msg_type === "image");
      expect(imageSendCalls.length).toBe(1);

      // /stop & /new & revoke
      const boundId = gateway.feishuView().authorizedChats[0]!.conversationId;
      expect(boundId).toBeTruthy();

      await gateway.feishu.handleEvent({
        header: { event_id: "ev_stop_1", event_type: "im.message.receive_v1" },
        event: {
          sender: { sender_type: "user" },
          message: {
            message_id: "om_in_4",
            chat_id: "oc_group_1",
            chat_type: "group",
            message_type: "text",
            content: JSON.stringify({ text: "@_user_1 /stop" }),
            mentions: [{ key: "@_user_1", id: { open_id: "ou_bot_999" } }],
          },
        },
      });
      expect(agent.stoppedIds).toContain(boundId!);

      await gateway.feishu.handleEvent({
        header: { event_id: "ev_new_1", event_type: "im.message.receive_v1" },
        event: {
          sender: { sender_type: "user" },
          message: {
            message_id: "om_in_5",
            chat_id: "oc_group_1",
            chat_type: "group",
            message_type: "text",
            content: JSON.stringify({ text: "@_user_1 /new" }),
            mentions: [{ key: "@_user_1", id: { open_id: "ou_bot_999" } }],
          },
        },
      });
      expect(gateway.feishuView().authorizedChats[0]!.conversationId).toBeUndefined();

      expect(gateway.revokeFeishuChat("oc_group_1").authorizedChats.length).toBe(0);
    } finally {
      await gateway.shutdown();
    }
  });
});
