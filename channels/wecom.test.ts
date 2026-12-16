import { describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentConversation } from "../agent-runner.ts";
import { ChannelGateway } from "./gateway.ts";
import type { WeComWebSocketLike } from "./wecom.ts";

class FakeWeComWebSocket implements WeComWebSocketLike {
  readyState = 1;
  sent: Array<Record<string, unknown>> = [];
  closed = false;
  private listeners: Record<string, Array<(ev: unknown) => void>> = {
    open: [],
    message: [],
    error: [],
    close: [],
  };
  onSend?: (frame: Record<string, unknown>, ws: FakeWeComWebSocket) => void;

  addEventListener(type: "open" | "message" | "error" | "close", listener: (ev: any) => void): void {
    this.listeners[type]!.push(listener);
  }

  send(data: string): void {
    const frame = JSON.parse(data) as Record<string, unknown>;
    this.sent.push(frame);
    this.onSend?.(frame, this);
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
  const root = mkdtempSync(join(tmpdir(), "mlionix-wecom-test-"));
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

describe("WeComChannelAdapter", () => {
  test("subscribes, pairs, streams agent response, and uploads screenshot in chunks (no-body chunk ACK)", async () => {
    const { root, filesDir } = makeTempEnv();
    let wsInstance: FakeWeComWebSocket | null = null;
    const convs = new Map<string, AgentConversation>();
    let seq = 0;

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
          messages: [{ role: "user", content: prompt } as any, { role: "assistant", content: null, tool_calls: [{ id: "tc1", type: "function", function: { name: "browser_screenshot", arguments: "{}" } }] } as any],
        };
        convs.set(id, view);
        setTimeout(() => {
          writeFileSync(join(filesDir, "shot.png"), Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]));
          convs.set(id, {
            ...view,
            status: "idle",
            messages: [
              { role: "user", content: prompt } as any,
              { role: "tool", tool_call_id: "tc1", content: "ok" } as any,
              { role: "assistant", content: "已完成截图并返回结果" } as any,
            ],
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
      progressPollMs: 25,
      createWeComWebSocket: () => {
        const ws = new FakeWeComWebSocket();
        wsInstance = ws;
        ws.onSend = (frame) => {
          const reqId = (frame.headers as any)?.req_id;
          const cmd = frame.cmd as string;
          if (cmd === "aibot_subscribe" || cmd === "ping" || cmd === "aibot_respond_msg" || cmd === "aibot_send_msg") {
            ws.emitFrame({ headers: { req_id: reqId }, errcode: 0, errmsg: "ok" });
          } else if (cmd === "aibot_upload_media_init") {
            ws.emitFrame({ headers: { req_id: reqId }, errcode: 0, errmsg: "ok", body: { upload_id: "up_123" } });
          } else if (cmd === "aibot_upload_media_chunk") {
            // Official WeCom gotcha: chunk ACK has NO `body` field!
            ws.emitFrame({ headers: { req_id: reqId }, errcode: 0, errmsg: "ok" });
          } else if (cmd === "aibot_upload_media_finish") {
            ws.emitFrame({ headers: { req_id: reqId }, errcode: 0, errmsg: "ok", body: { media_id: "media_xyz" } });
          }
        };
        setTimeout(() => ws.emitOpen(), 10);
        return ws;
      },
    });

    try {
      await gateway.saveWeComConfig({ enabled: true, botId: "bot_1", secret: "sec_1234567890" });
      await waitFor(() => gateway.wecomView().state === "running");

      const pairing = gateway.createWeComPairingCode();
      expect(pairing.code).toMatch(/^\d{6}$/);

      // 1. Pair private chat
      wsInstance!.emitFrame({
        cmd: "aibot_msg_callback",
        headers: { req_id: "req_pair" },
        body: {
          msgid: "m_pair_1",
          chattype: "single",
          from: { userid: "zhangsan" },
          msgtype: "text",
          text: { content: `/pair ${pairing.code}` },
        },
      });
      await waitFor(() => gateway.wecomView().authorizedChats.length === 1);
      expect(gateway.wecomView().authorizedChats[0]!.chatId).toBe("zhangsan");

      // 2. Send task message + duplicate msgid (must be ignored)
      const taskFrame = {
        cmd: "aibot_msg_callback",
        headers: { req_id: "req_task" },
        body: {
          msgid: "m_task_1",
          chattype: "single",
          from: { userid: "zhangsan" },
          msgtype: "text",
          text: { content: "截取当前页面" },
        },
      };
      wsInstance!.emitFrame(taskFrame);
      wsInstance!.emitFrame(taskFrame);

      await waitFor(() =>
        wsInstance!.sent.some(
          (f) => f.cmd === "aibot_send_msg" && (f.body as any)?.msgtype === "image" && (f.body as any)?.image?.media_id === "media_xyz",
        ),
      );

      // Verify stream finish=true reply was sent with echoed req_id
      const finalStream = wsInstance!.sent.find(
        (f) => f.cmd === "aibot_respond_msg" && (f.headers as any)?.req_id === "req_task" && (f.body as any)?.stream?.finish === true,
      );
      expect(finalStream).toBeDefined();
      expect((finalStream!.body as any).stream.content).toContain("已完成截图并返回结果");

      // Verify proactive test message works
      await gateway.testWeComChat("zhangsan");
      const testMsg = wsInstance!.sent.find(
        (f) => f.cmd === "aibot_send_msg" && (f.body as any)?.msgtype === "markdown" && (f.body as any)?.chat_type === 1,
      );
      expect(testMsg).toBeDefined();
    } finally {
      await gateway.shutdown();
      rmSync(root, { recursive: true, force: true });
    }
  });
});
