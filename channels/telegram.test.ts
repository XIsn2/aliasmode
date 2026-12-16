import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentConversation, AgentSettingsView } from "../agent-runner.ts";
import { ChannelGateway } from "./gateway.ts";
import { extractGroupPrompt, extractPairCode, splitTelegramText, type TelegramUpdate } from "./telegram.ts";

const tempDirs: string[] = [];

function makeTempRoot(): string {
  const dir = mkdtempSync(join(tmpdir(), "mlionix-channels-"));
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
  body: any;
  isMultipart: boolean;
  proxy?: string;
}

function createMockTelegramFetch(calls: RecordedApiCall[]): typeof fetch {
  let msgSeq = 100;
  return (async (input: RequestInfo | URL, init?: RequestInit & { proxy?: string }) => {
    const url = String(input);
    const method = url.split("/").pop() || "";
    const isMultipart = init?.body instanceof FormData;
    const body = isMultipart ? "[FormData]" : init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ method, body, isMultipart, proxy: init?.proxy });

    if (method === "getMe") {
      return Response.json({
        ok: true,
        result: { id: 999, is_bot: true, first_name: "MlioNix Bot", username: "mlionix_bot" },
      });
    }
    if (method === "getUpdates") {
      return Response.json({ ok: true, result: [] });
    }
    if (method === "sendMessage") {
      msgSeq += 1;
      return Response.json({ ok: true, result: { message_id: msgSeq } });
    }
    if (method === "editMessageText" || method === "sendPhoto") {
      return Response.json({ ok: true, result: { message_id: msgSeq } });
    }
    return Response.json({ ok: false, description: `Unknown mock method ${method}` }, { status: 400 });
  }) as typeof fetch;
}

function createFakeAgent(root: string, options?: { writeScreenshot?: boolean }) {
  const filesDir = join(root, "agent", "files");
  mkdirSync(filesDir, { recursive: true });
  const conversations = new Map<string, AgentConversation>();
  let seq = 0;
  let stoppedIds: string[] = [];

  const finishSoon = (conv: AgentConversation, reply: string) => {
    setTimeout(() => {
      conv.messages.push({
        role: "assistant",
        content: null,
        tool_calls: [{ id: "tc_1", type: "function", function: { name: "mlionix_browser_open", arguments: "{}" } }],
      });
    }, 10);
    setTimeout(() => {
      conv.messages.push({ role: "tool", tool_call_id: "tc_1", content: "ok" });
      if (options?.writeScreenshot) {
        writeFileSync(join(filesDir, "shot_result.png"), Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
      }
      conv.messages.push({ role: "assistant", content: reply });
      conv.status = "idle";
      conv.updatedAt = new Date().toISOString();
    }, 30);
  };

  return {
    stoppedIds,
    filesDir: () => filesDir,
    settingsView: (): AgentSettingsView => ({ source: "mlionix", baseUrl: "", model: "", hasKey: false }),
    start(prompt: unknown): AgentConversation {
      seq += 1;
      const id = `00000000-0000-4000-8000-${String(seq).padStart(12, "0")}`;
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
      finishSoon(conv, `完成：${String(prompt)}`);
      return structuredClone(conv);
    },
    send(id: string, prompt: unknown): AgentConversation {
      const conv = conversations.get(id);
      if (!conv) throw new Error("Unknown conversation");
      conv.messages.push({ role: "user", content: String(prompt) });
      conv.status = "running";
      finishSoon(conv, `继续完成：${String(prompt)}`);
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

describe("Telegram channel gateway", () => {
  test("helper parsers handle pair codes, group mentions, and long message chunking", () => {
    expect(extractPairCode("/pair 123456", "mlionix_bot")).toBe("123456");
    expect(extractPairCode("/pair@mlionix_bot 654321", "mlionix_bot")).toBe("654321");
    expect(extractPairCode("/pair@other_bot 654321", "mlionix_bot")).toBeNull();

    expect(
      extractGroupPrompt(
        { message_id: 1, chat: { id: -1001, type: "supergroup" }, text: "hello everyone" },
        "mlionix_bot",
        999,
      ),
    ).toBeNull();
    expect(
      extractGroupPrompt(
        { message_id: 2, chat: { id: -1001, type: "supergroup" }, text: "@mlionix_bot 打开环境A" },
        "mlionix_bot",
        999,
      ),
    ).toBe("打开环境A");

    const chunks = splitTelegramText("A".repeat(4500), 4000);
    expect(chunks.length).toBe(2);
    expect(chunks[0]!.length).toBe(4000);
    expect(chunks[1]!.length).toBe(500);
  });

  test("saves config with proxy, masks token, pairs private/group chats, runs agent with screenshot upload, and revokes", async () => {
    const root = makeTempRoot();
    const calls: RecordedApiCall[] = [];
    const agent = createFakeAgent(root, { writeScreenshot: true });
    const gateway = new ChannelGateway({
      root,
      agent,
      fetchImpl: createMockTelegramFetch(calls),
      pollIntervalMs: 5000,
      progressPollMs: 15,
    });

    try {
      // Rejects invalid proxy protocol
      await expect(
        gateway.saveTelegramConfig({ enabled: true, botToken: "123456789:ABCDEF1234567890", proxyUrl: "ftp://1.2.3.4" }),
      ).rejects.toThrow(/Proxy URL/);

      // Save valid config with HTTP proxy
      const view = await gateway.saveTelegramConfig({
        enabled: true,
        botToken: "123456789:ABCDEF1234567890",
        proxyUrl: "http://127.0.0.1:7890",
      });
      expect(view.enabled).toBe(true);
      expect(view.hasToken).toBe(true);
      expect(view.tokenHint).toBe("123456••••7890");
      expect(view.proxyUrl).toBe("http://127.0.0.1:7890");
      expect(view.state).toBe("running");
      expect(view.botUsername).toBe("mlionix_bot");
      expect(calls[0]?.proxy).toBe("http://127.0.0.1:7890");

      // Unauthorized private chat gets pairing hint; unauthorized group is ignored silently
      const beforeUnauth = calls.length;
      await gateway.telegram.handleUpdate({
        update_id: 1,
        message: { message_id: 10, chat: { id: -200, type: "group", title: "陌生群" }, text: "@mlionix_bot hi" },
      });
      expect(calls.length).toBe(beforeUnauth);

      await gateway.telegram.handleUpdate({
        update_id: 2,
        message: { message_id: 11, chat: { id: 42, type: "private", first_name: "Alice" }, text: "你好" },
      });
      const unauthReply = calls.findLast((c) => c.method === "sendMessage");
      expect(unauthReply?.body.text).toContain("尚未授权");

      // Pair group chat with 6-digit code
      const pairing = gateway.createTelegramPairingCode();
      expect(pairing.code).toMatch(/^\d{6}$/);

      await gateway.telegram.handleUpdate({
        update_id: 3,
        message: {
          message_id: 12,
          from: { id: 7, first_name: "Boss" },
          chat: { id: -500, type: "supergroup", title: "运营团队群" },
          text: `/pair@mlionix_bot ${pairing.code}`,
        },
      });
      expect(gateway.telegramView().authorizedChats.length).toBe(1);
      expect(gateway.telegramView().authorizedChats[0]!.chatId).toBe("-500");
      expect(gateway.telegramView().activePairing).toBeUndefined();

      // Any member in authorized group can trigger via @mlionix_bot
      const update: TelegramUpdate = {
        update_id: 4,
        message: {
          message_id: 13,
          from: { id: 88, first_name: "Teammate" },
          chat: { id: -500, type: "supergroup", title: "运营团队群" },
          text: "@mlionix_bot 帮我截个图",
        },
      };
      await gateway.telegram.handleUpdate(update);

      const sentTexts = calls.filter((c) => c.method === "sendMessage").map((c) => String(c.body.text));
      expect(sentTexts.some((t) => t.includes("完成：帮我截个图"))).toBe(true);
      const photoCalls = calls.filter((c) => c.method === "sendPhoto");
      expect(photoCalls.length).toBe(1);
      expect(photoCalls[0]?.isMultipart).toBe(true);

      // /new resets conversation binding; /stop stops active conversation
      const boundId = gateway.telegramView().authorizedChats[0]!.conversationId;
      expect(boundId).toBeTruthy();

      await gateway.telegram.handleUpdate({
        update_id: 5,
        message: {
          message_id: 14,
          from: { id: 88, first_name: "Teammate" },
          chat: { id: -500, type: "supergroup", title: "运营团队群" },
          text: "/stop@mlionix_bot",
        },
      });
      expect(agent.stoppedIds).toContain(boundId!);

      await gateway.telegram.handleUpdate({
        update_id: 6,
        message: {
          message_id: 15,
          from: { id: 88, first_name: "Teammate" },
          chat: { id: -500, type: "supergroup", title: "运营团队群" },
          text: "/new@mlionix_bot",
        },
      });
      expect(gateway.telegramView().authorizedChats[0]!.conversationId).toBeUndefined();

      // Revoke authorization
      const afterRevoke = gateway.revokeTelegramChat("-500");
      expect(afterRevoke.authorizedChats.length).toBe(0);
    } finally {
      await gateway.shutdown();
    }
  });
});
