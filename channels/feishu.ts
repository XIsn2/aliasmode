import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { AgentConversation, AgentMessage, AgentRunner } from "../agent-runner.ts";
import {
  decodeFeishuFrame,
  encodeFeishuFrame,
  getFrameHeader,
  type FeishuFrame,
} from "./feishu-proto.ts";
import type {
  AuthorizedChat,
  ChannelAdapter,
  ChannelRuntimeState,
  FeishuChannelConfig,
  FeishuDomain,
} from "./types.ts";

const FEISHU_DOMAINS: Record<FeishuDomain, string> = {
  feishu: "https://open.feishu.cn",
  lark: "https://open.larksuite.com",
};

const CARD_TEXT_LIMIT = 12_000;
const PROGRESS_MIN_EDIT_MS = 1200;
const MAX_BACKOFF_MS = 30_000;
const DEFAULT_PING_INTERVAL_SEC = 120;
const MAX_SEEN_EVENTS = 500;
const MAX_SCREENSHOTS = 4;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

export interface FeishuWebSocketLike {
  binaryType: string;
  readonly readyState: number;
  onopen: ((ev: any) => void) | null;
  onmessage: ((ev: any) => void) | null;
  onerror: ((ev: any) => void) | null;
  onclose: ((ev: any) => void) | null;
  send(data: Uint8Array | ArrayBuffer | string): void;
  close(code?: number, reason?: string): void;
}

export interface FeishuMention {
  key?: string;
  name?: string;
  id?: {
    open_id?: string;
    union_id?: string;
    user_id?: string;
  };
}

export interface FeishuMessageEvent {
  header?: {
    event_id?: string;
    event_type?: string;
  };
  event?: {
    sender?: {
      sender_type?: string;
      sender_id?: {
        open_id?: string;
        user_id?: string;
      };
    };
    message?: {
      message_id?: string;
      chat_id?: string;
      chat_type?: "p2p" | "group" | string;
      message_type?: string;
      content?: string;
      mentions?: FeishuMention[];
    };
  };
}

export interface FeishuAdapterHost {
  agent: Pick<AgentRunner, "start" | "send" | "get" | "stop" | "settingsView" | "filesDir">;
  getConfig(): FeishuChannelConfig;
  authorizeChat(chat: AuthorizedChat): void;
  updateChatConversation(chatId: string, conversationId: string | undefined): void;
  consumePairingCode(code: string): boolean;
  log?: (message: string) => void;
  fetchImpl?: typeof fetch;
  createWebSocket?: (url: string) => FeishuWebSocketLike;
  apiBaseOverride?: string;
  progressPollMs?: number;
}

export interface FeishuStatusSnapshot {
  state: ChannelRuntimeState;
  botName?: string;
  botOpenId?: string;
  lastError?: string;
}

interface PendingMultiPart {
  parts: (Uint8Array | undefined)[];
  received: number;
  createdAt: number;
}

export class FeishuChannelAdapter implements ChannelAdapter {
  readonly kind = "feishu" as const;

  private state: ChannelRuntimeState = "stopped";
  private botName?: string;
  private botOpenId?: string;
  private lastError?: string;
  private abortController?: AbortController;
  private loopPromise?: Promise<void>;
  private activeSocket?: FeishuWebSocketLike;
  private pingTimer?: ReturnType<typeof setInterval>;
  private tokenCache?: { token: string; expiresAtMs: number; key: string };
  private readonly chatQueues = new Map<string, Promise<void>>();
  private readonly seenEvents = new Set<string>();
  private readonly multiParts = new Map<string, PendingMultiPart>();
  private readonly fetchImpl: typeof fetch;
  private readonly createWebSocket: (url: string) => FeishuWebSocketLike;
  private readonly progressPollMs: number;
  private pingSeq = 1n;

  constructor(private readonly host: FeishuAdapterHost) {
    this.fetchImpl = host.fetchImpl ?? fetch;
    this.createWebSocket = host.createWebSocket ?? ((url) => new WebSocket(url) as unknown as FeishuWebSocketLike);
    this.progressPollMs = host.progressPollMs ?? 1200;
  }

  status(): FeishuStatusSnapshot {
    return {
      state: this.state,
      ...(this.botName ? { botName: this.botName } : {}),
      ...(this.botOpenId ? { botOpenId: this.botOpenId } : {}),
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  async start(): Promise<void> {
    await this.stop();
    const config = this.host.getConfig();
    if (!config.enabled || !config.appId || !config.appSecret) {
      this.state = "stopped";
      this.lastError = undefined;
      return;
    }

    const controller = new AbortController();
    this.abortController = controller;
    this.state = "connecting";
    this.lastError = undefined;

    // Fetch bot metadata (non-fatal if bot:info scope is missing, though recommended for group @mentions).
    try {
      await this.fetchBotInfo(controller.signal);
    } catch (error) {
      this.host.log?.(`[channels:feishu] bot info lookup skipped: ${sanitizeSecret(error, config.appSecret)}`);
    }

    // Attempt initial WebSocket endpoint handshake so immediate credential errors surface to UI.
    let initialEndpoint: { url: string; pingIntervalSec: number; serviceId: number } | undefined;
    try {
      initialEndpoint = await this.fetchWsEndpoint(controller.signal);
    } catch (error) {
      if (controller.signal.aborted) return;
      this.state = "error";
      this.lastError = sanitizeSecret(error, config.appSecret);
      this.host.log?.(`[channels:feishu] handshake failed: ${this.lastError}`);
    }

    this.loopPromise = this.connectionLoop(controller.signal, initialEndpoint).finally(() => {
      if (this.abortController === controller) {
        this.abortController = undefined;
      }
    });
  }

  async stop(): Promise<void> {
    const controller = this.abortController;
    const loop = this.loopPromise;
    this.abortController = undefined;
    this.loopPromise = undefined;
    this.clearPingTimer();
    if (controller) controller.abort();
    if (this.activeSocket) {
      try {
        this.activeSocket.close(1000, "shutdown");
      } catch {}
      this.activeSocket = undefined;
    }
    if (loop) {
      try {
        await loop;
      } catch {}
    }
    this.multiParts.clear();
    this.state = "stopped";
    this.lastError = undefined;
  }

  async sendTestMessage(chatId: string, text: string): Promise<void> {
    await this.sendCard(chatId, buildFeishuCard("MlioNix 远程Bot 连接测试", text, "green"));
  }

  /** Exposed for unit testing and direct binary frame injection. */
  async handleIncomingBinary(raw: Uint8Array, sendAck?: (ackBytes: Uint8Array) => void): Promise<void> {
    let frame: FeishuFrame;
    try {
      frame = decodeFeishuFrame(raw);
    } catch (error) {
      this.host.log?.(`[channels:feishu] failed to decode WS frame: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }

    // method === 0 is CONTROL (ping/pong)
    if (frame.method === 0) return;

    // method === 1 is DATA (event callback)
    if (frame.method !== 1) return;

    const msgType = getFrameHeader(frame, "type");
    if (msgType !== "event") return;

    const startMs = Date.now();
    const assembled = this.assembleFramePayload(frame);

    // Send ACK immediately so Feishu does not time out and retry.
    const ackPayload = new TextEncoder().encode(JSON.stringify({ code: 200 }));
    const ackFrame: FeishuFrame = {
      ...frame,
      headers: [...frame.headers, { key: "biz_rt", value: String(Date.now() - startMs) }],
      payload: ackPayload,
    };
    const ackBytes = encodeFeishuFrame(ackFrame);
    if (sendAck) {
      sendAck(ackBytes);
    } else if (this.activeSocket && this.activeSocket.readyState === 1) {
      try {
        this.activeSocket.send(ackBytes);
      } catch {}
    }

    if (!assembled) return;

    let payload: FeishuMessageEvent;
    try {
      payload = JSON.parse(new TextDecoder().decode(assembled)) as FeishuMessageEvent;
    } catch {
      return;
    }

    await this.handleEvent(payload);
  }

  /** Exposed for unit testing and direct event injection. */
  async handleEvent(payload: FeishuMessageEvent): Promise<void> {
    const eventType = payload.header?.event_type;
    if (eventType !== "im.message.receive_v1") return;

    const eventId = payload.header?.event_id;
    if (eventId) {
      if (this.seenEvents.has(eventId)) return;
      this.seenEvents.add(eventId);
      if (this.seenEvents.size > MAX_SEEN_EVENTS) {
        const oldest = this.seenEvents.values().next().value;
        if (oldest) this.seenEvents.delete(oldest);
      }
    }

    if (payload.event?.sender?.sender_type === "app") return;
    const msg = payload.event?.message;
    if (!msg?.chat_id || msg.message_type !== "text") return;

    const rawText = parseFeishuTextContent(msg.content);
    if (!rawText) return;

    const chatId = msg.chat_id;
    const isGroup = msg.chat_type === "group";
    const mentions = msg.mentions ?? [];
    const cleanedText = stripFeishuMentions(rawText, mentions);

    // /pair works before authorization in both private and group chats.
    const pairCode = extractFeishuPairCode(cleanedText);
    if (pairCode !== null) {
      await this.handlePairCommand(chatId, isGroup, pairCode, payload.event?.sender?.sender_id?.open_id);
      return;
    }

    const authorized = this.findAuthorizedChat(chatId);
    if (!authorized) {
      if (!isGroup) {
        await this.safeSendCard(
          chatId,
          buildFeishuCard(
            "尚未授权连接 MlioNix 智能体",
            "请先在 MlioNix 桌面端 **「智能体 → 远程Bot → 飞书」** 生成 6 位配对码，然后在这里发送：\n`/pair 配对码`",
            "orange",
          ),
        );
      }
      return;
    }

    // In group chats, only respond when the bot is explicitly @mentioned.
    if (isGroup && !isBotMentionedInGroup(mentions, rawText, this.botOpenId, this.botName)) {
      return;
    }

    const command = extractFeishuSlashCommand(cleanedText);
    if (command === "start" || command === "help") {
      await this.safeSendCard(
        chatId,
        buildFeishuCard(
          "MlioNix 智能体已连接",
          [
            isGroup ? "群聊中请 `@机器人` 后输入指令即可操控本地浏览器。" : "直接发送指令即可操控本地浏览器环境。",
            "",
            "**常用命令：**",
            "- `/new` — 开启新会话（清空上下文）",
            "- `/stop` — 停止当前正在执行的任务",
            "- `/status` — 查看当前会话与模型状态",
          ].join("\n"),
          "blue",
        ),
      );
      return;
    }

    if (command === "new") {
      this.host.updateChatConversation(chatId, undefined);
      await this.safeSendCard(chatId, buildFeishuCard("已开启新会话", "下一条消息将使用全新的上下文。", "blue"));
      return;
    }

    if (command === "stop") {
      await this.handleStopCommand(chatId);
      return;
    }

    if (command === "status") {
      await this.handleStatusCommand(chatId);
      return;
    }

    if (!cleanedText) return;

    // Serialize per-chat execution so rapid messages do not collide.
    const prev = this.chatQueues.get(chatId) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(() => this.runAgentTurn(chatId, cleanedText));
    this.chatQueues.set(chatId, next);
    await next;
  }

  private async handlePairCommand(chatId: string, isGroup: boolean, code: string, senderOpenId?: string): Promise<void> {
    if (!/^\d{6}$/.test(code)) {
      await this.safeSendCard(chatId, buildFeishuCard("配对码格式不正确", "请发送 6 位数字配对码，例如：`/pair 123456`", "orange"));
      return;
    }
    if (!this.host.consumePairingCode(code)) {
      await this.safeSendCard(chatId, buildFeishuCard("配对码无效或已过期", "请在 MlioNix 桌面端重新生成 6 位配对码。", "red"));
      return;
    }

    const title = (await this.fetchChatTitle(chatId)) || (isGroup ? `飞书群 ${chatId.slice(-6)}` : `飞书私聊 ${chatId.slice(-6)}`);
    this.host.authorizeChat({
      chatId,
      type: isGroup ? "group" : "private",
      title,
      pairedAt: new Date().toISOString(),
      ...(senderOpenId ? { pairedBy: senderOpenId } : {}),
    });

    const note = isGroup
      ? "该飞书群已授权，群内所有成员 `@机器人` 即可遥控 MlioNix 智能体。"
      : "现在可以直接在这里发消息遥控 MlioNix 智能体。";
    await this.safeSendCard(chatId, buildFeishuCard("配对成功", note, "green"));
  }

  private async handleStopCommand(chatId: string): Promise<void> {
    const chat = this.findAuthorizedChat(chatId);
    if (!chat?.conversationId) {
      await this.safeSendCard(chatId, buildFeishuCard("当前无运行中的任务", "可以直接发送新指令。", "blue"));
      return;
    }
    try {
      await this.host.agent.stop(chat.conversationId);
      await this.safeSendCard(chatId, buildFeishuCard("已停止任务", "已向正在运行的智能体发送停止指令。", "orange"));
    } catch (error) {
      await this.safeSendCard(chatId, buildFeishuCard("停止失败", error instanceof Error ? error.message : String(error), "red"));
    }
  }

  private async handleStatusCommand(chatId: string): Promise<void> {
    const chat = this.findAuthorizedChat(chatId);
    const settings = this.host.agent.settingsView();
    const modelLabel = settings.source === "own" ? (settings.model || "自有模型") : "MlioNix AI";
    let convStatus = "尚未绑定会话";
    if (chat?.conversationId) {
      try {
        const conv = this.host.agent.get(chat.conversationId);
        convStatus = `${conv.status}（共 ${conv.messages.length} 条消息）`;
      } catch {
        convStatus = "旧会话已被删除（下次发消息将自动新建）";
      }
    }
    await this.safeSendCard(
      chatId,
      buildFeishuCard("MlioNix 智能体状态", `**当前模型：** ${modelLabel}\n**会话状态：** ${convStatus}`, "blue"),
    );
  }

  private async runAgentTurn(chatId: string, prompt: string): Promise<void> {
    const chat = this.findAuthorizedChat(chatId);
    if (!chat) return;

    const filesDir = this.host.agent.filesDir();
    const beforeImages = snapshotImageFiles(filesDir);

    let cardMessageId: string | undefined;
    try {
      cardMessageId = await this.sendCard(chatId, buildFeishuCard("⏳ MlioNix 智能体正在思考…", "正在分析你的指令并准备工具调用…", "blue"));
    } catch (error) {
      this.host.log?.(`[channels:feishu] failed to send progress card: ${error instanceof Error ? error.message : String(error)}`);
    }

    let conversation: AgentConversation;
    let baselineMessageCount = 0;

    try {
      if (chat.conversationId) {
        try {
          const existing = this.host.agent.get(chat.conversationId);
          baselineMessageCount = existing.messages.length;
          conversation = this.host.agent.send(chat.conversationId, prompt);
        } catch {
          baselineMessageCount = 0;
          conversation = this.host.agent.start(prompt);
          this.host.updateChatConversation(chatId, conversation.id);
        }
      } else {
        conversation = this.host.agent.start(prompt);
        this.host.updateChatConversation(chatId, conversation.id);
      }
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      const errCard = buildFeishuCard("❌ 启动任务失败", msg, "red");
      if (cardMessageId) await this.safePatchCard(cardMessageId, errCard);
      else await this.safeSendCard(chatId, errCard);
      return;
    }

    let lastProgressText = "";
    let lastEditAt = Date.now();

    while (conversation.status === "running") {
      await sleep(this.progressPollMs, this.abortController?.signal);
      if (this.abortController?.signal.aborted) return;
      try {
        conversation = this.host.agent.get(conversation.id);
      } catch {
        break;
      }
      const nextProgress = formatProgressMarkdown(conversation.messages.slice(baselineMessageCount));
      if (cardMessageId && nextProgress !== lastProgressText && Date.now() - lastEditAt >= PROGRESS_MIN_EDIT_MS) {
        lastProgressText = nextProgress;
        lastEditAt = Date.now();
        await this.safePatchCard(cardMessageId, buildFeishuCard("⏳ MlioNix 智能体执行中…", nextProgress, "blue"));
      }
    }

    const turnMessages = conversation.messages.slice(baselineMessageCount);
    const stepCount = countToolCalls(turnMessages);
    const finalText = extractFinalReply(conversation, turnMessages);
    const chunks = splitCardText(finalText, CARD_TEXT_LIMIT);

    const headerTitle = conversation.status === "error"
      ? `❌ 执行出错${stepCount ? `（已执行 ${stepCount} 步）` : ""}`
      : conversation.status === "paused" && conversation.pauseReason === "credits"
        ? "⚠️ MlioNix AI 额度不足，任务已暂停"
        : `✅ 执行完成${stepCount ? `（共 ${stepCount} 步）` : ""}`;
    const template = conversation.status === "error"
      ? "red"
      : conversation.status === "paused"
        ? "orange"
        : "green";

    const firstCard = buildFeishuCard(headerTitle, chunks[0]!, template);
    if (cardMessageId) {
      await this.safePatchCard(cardMessageId, firstCard);
    } else {
      await this.safeSendCard(chatId, firstCard);
    }

    for (let i = 1; i < chunks.length; i++) {
      await this.safeSendCard(chatId, buildFeishuCard(`续（${i + 1}/${chunks.length}）`, chunks[i]!, template));
    }

    // Upload newly created screenshots during this turn.
    const newImages = findNewImageFiles(filesDir, beforeImages).slice(0, MAX_SCREENSHOTS);
    for (const imgPath of newImages) {
      try {
        const imageKey = await this.uploadImage(imgPath);
        await this.sendImage(chatId, imageKey);
      } catch (error) {
        this.host.log?.(`[channels:feishu] failed to upload image ${imgPath}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  private async connectionLoop(
    signal: AbortSignal,
    initialEndpoint?: { url: string; pingIntervalSec: number; serviceId: number },
  ): Promise<void> {
    let backoffMs = 2000;
    let endpoint = initialEndpoint;

    while (!signal.aborted) {
      try {
        if (!endpoint) {
          this.state = "connecting";
          endpoint = await this.fetchWsEndpoint(signal);
          if (signal.aborted) return;
        }
        await this.connectOnce(endpoint, signal);
        endpoint = undefined;
        backoffMs = 2000;
      } catch (error) {
        endpoint = undefined;
        if (signal.aborted) return;
        const secret = this.host.getConfig().appSecret;
        this.state = "error";
        this.lastError = sanitizeSecret(error, secret);
        this.host.log?.(`[channels:feishu] connection error: ${this.lastError}; retrying in ${backoffMs}ms`);
        await sleep(backoffMs, signal);
        backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
      }
    }
  }

  private connectOnce(
    endpoint: { url: string; pingIntervalSec: number; serviceId: number },
    signal: AbortSignal,
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const ws = this.createWebSocket(endpoint.url);
      ws.binaryType = "arraybuffer";
      this.activeSocket = ws;

      let settled = false;
      const cleanup = () => {
        this.clearPingTimer();
        if (this.activeSocket === ws) this.activeSocket = undefined;
        signal.removeEventListener("abort", onAbort);
      };
      const onAbort = () => {
        if (!settled) {
          settled = true;
          cleanup();
          try { ws.close(1000, "abort"); } catch {}
          resolve();
        }
      };
      signal.addEventListener("abort", onAbort, { once: true });

      ws.onopen = () => {
        if (signal.aborted) return;
        this.state = "running";
        this.lastError = undefined;
        this.host.log?.(`[channels:feishu] WebSocket connected${this.botName ? ` (${this.botName})` : ""}`);
        this.startPingTimer(ws, endpoint.serviceId, endpoint.pingIntervalSec);
      };

      ws.onmessage = (event: { data: unknown }) => {
        void toUint8Array(event.data).then((bytes) => {
          if (!bytes) return;
          return this.handleIncomingBinary(bytes);
        }).catch((error) => {
          this.host.log?.(`[channels:feishu] message dispatch error: ${error instanceof Error ? error.message : String(error)}`);
        });
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          cleanup();
          reject(new Error("Feishu WebSocket transport error"));
        }
      };

      ws.onclose = (event: { code?: number; reason?: string }) => {
        if (!settled) {
          settled = true;
          cleanup();
          if (signal.aborted) resolve();
          else reject(new Error(`Feishu WebSocket closed (code ${event?.code ?? 0}${event?.reason ? `: ${event.reason}` : ""})`));
        }
      };
    });
  }

  private startPingTimer(ws: FeishuWebSocketLike, serviceId: number, intervalSec: number): void {
    this.clearPingTimer();
    const intervalMs = Math.max(15, intervalSec || DEFAULT_PING_INTERVAL_SEC) * 1000;
    this.pingTimer = setInterval(() => {
      if (ws.readyState !== 1) return;
      const pingFrame: FeishuFrame = {
        seqId: this.pingSeq++,
        logId: 0n,
        service: serviceId,
        method: 0,
        headers: [{ key: "type", value: "ping" }],
      };
      try {
        ws.send(encodeFeishuFrame(pingFrame));
      } catch {}
    }, intervalMs);
    if (typeof this.pingTimer === "object" && "unref" in this.pingTimer) {
      this.pingTimer.unref();
    }
  }

  private clearPingTimer(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = undefined;
    }
  }

  private assembleFramePayload(frame: FeishuFrame): Uint8Array | null {
    const payload = frame.payload;
    if (!payload) return null;
    const sum = Number(getFrameHeader(frame, "sum") ?? "1");
    const seq = Number(getFrameHeader(frame, "seq") ?? "0");
    if (!Number.isFinite(sum) || sum <= 1) return payload;

    const messageId = getFrameHeader(frame, "message_id") ?? String(frame.seqId);
    let entry = this.multiParts.get(messageId);
    if (!entry) {
      entry = { parts: new Array<Uint8Array | undefined>(sum), received: 0, createdAt: Date.now() };
      this.multiParts.set(messageId, entry);
    }
    if (seq >= 0 && seq < sum && !entry.parts[seq]) {
      entry.parts[seq] = payload;
      entry.received += 1;
    }
    if (entry.received < sum) {
      // Prune stale incomplete assemblies (> 60s)
      const now = Date.now();
      for (const [k, v] of this.multiParts.entries()) {
        if (now - v.createdAt > 60_000) this.multiParts.delete(k);
      }
      return null;
    }
    this.multiParts.delete(messageId);
    const totalLen = entry.parts.reduce((acc, part) => acc + (part?.length ?? 0), 0);
    const merged = new Uint8Array(totalLen);
    let offset = 0;
    for (const part of entry.parts) {
      if (!part) continue;
      merged.set(part, offset);
      offset += part.length;
    }
    return merged;
  }

  private apiBase(): string {
    if (this.host.apiBaseOverride) return this.host.apiBaseOverride.replace(/\/+$/, "");
    const domain = this.host.getConfig().domain;
    return FEISHU_DOMAINS[domain] ?? FEISHU_DOMAINS.feishu;
  }

  private async fetchWsEndpoint(signal?: AbortSignal): Promise<{ url: string; pingIntervalSec: number; serviceId: number }> {
    const config = this.host.getConfig();
    if (!config.appId || !config.appSecret) {
      throw new Error("Feishu App ID and App Secret are required");
    }
    const response = await this.fetchImpl(`${this.apiBase()}/callback/ws/endpoint`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        locale: "zh",
      },
      body: JSON.stringify({ AppID: config.appId, AppSecret: config.appSecret }),
      ...(signal ? { signal } : {}),
    });
    const body = (await response.json().catch(() => ({}))) as {
      code?: number;
      msg?: string;
      data?: {
        URL?: string;
        ClientConfig?: { PingInterval?: number };
      };
    };
    if (!response.ok || body.code !== 0 || !body.data?.URL) {
      throw new Error(body.msg || `Feishu WS endpoint failed (HTTP ${response.status}, code ${body.code ?? "?"})`);
    }
    const wsUrl = body.data.URL;
    let serviceId = 0;
    try {
      serviceId = Number(new URL(wsUrl).searchParams.get("service_id") ?? "0") || 0;
    } catch {}
    return {
      url: wsUrl,
      pingIntervalSec: body.data.ClientConfig?.PingInterval ?? DEFAULT_PING_INTERVAL_SEC,
      serviceId,
    };
  }

  private async getTenantAccessToken(signal?: AbortSignal): Promise<string> {
    const config = this.host.getConfig();
    if (!config.appId || !config.appSecret) {
      throw new Error("Feishu App ID and App Secret are required");
    }
    const cacheKey = `${config.domain}:${config.appId}:${config.appSecret}`;
    if (this.tokenCache && this.tokenCache.key === cacheKey && Date.now() < this.tokenCache.expiresAtMs) {
      return this.tokenCache.token;
    }
    const response = await this.fetchImpl(`${this.apiBase()}/open-apis/auth/v3/tenant_access_token/internal`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ app_id: config.appId, app_secret: config.appSecret }),
      ...(signal ? { signal } : {}),
    });
    const body = (await response.json().catch(() => ({}))) as {
      code?: number;
      msg?: string;
      tenant_access_token?: string;
      expire?: number;
    };
    if (!response.ok || body.code !== 0 || !body.tenant_access_token) {
      throw new Error(body.msg || `Failed to obtain Feishu tenant_access_token (code ${body.code ?? response.status})`);
    }
    const ttlMs = Math.max(60, (body.expire ?? 7200) - 120) * 1000;
    this.tokenCache = {
      token: body.tenant_access_token,
      expiresAtMs: Date.now() + ttlMs,
      key: cacheKey,
    };
    return body.tenant_access_token;
  }

  private async fetchBotInfo(signal?: AbortSignal): Promise<void> {
    const token = await this.getTenantAccessToken(signal);
    const response = await this.fetchImpl(`${this.apiBase()}/open-apis/bot/v3/info`, {
      method: "GET",
      headers: { Authorization: `Bearer ${token}` },
      ...(signal ? { signal } : {}),
    });
    const body = (await response.json().catch(() => ({}))) as {
      code?: number;
      bot?: { app_name?: string; open_id?: string };
    };
    if (response.ok && body.code === 0 && body.bot) {
      this.botName = body.bot.app_name || this.botName;
      this.botOpenId = body.bot.open_id || this.botOpenId;
    }
  }

  private async fetchChatTitle(chatId: string): Promise<string | undefined> {
    try {
      const token = await this.getTenantAccessToken();
      const response = await this.fetchImpl(`${this.apiBase()}/open-apis/im/v1/chats/${encodeURIComponent(chatId)}`, {
        method: "GET",
        headers: { Authorization: `Bearer ${token}` },
      });
      const body = (await response.json().catch(() => ({}))) as { code?: number; data?: { name?: string } };
      if (response.ok && body.code === 0 && body.data?.name) return body.data.name;
    } catch {}
    return undefined;
  }

  private async sendCard(chatId: string, card: Record<string, unknown>): Promise<string> {
    const token = await this.getTenantAccessToken();
    const response = await this.fetchImpl(`${this.apiBase()}/open-apis/im/v1/messages?receive_id_type=chat_id`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        receive_id: chatId,
        msg_type: "interactive",
        content: JSON.stringify(card),
      }),
    });
    const body = (await response.json().catch(() => ({}))) as {
      code?: number;
      msg?: string;
      data?: { message_id?: string };
    };
    if (!response.ok || body.code !== 0 || !body.data?.message_id) {
      throw new Error(body.msg || `Feishu sendCard failed (HTTP ${response.status}, code ${body.code ?? "?"})`);
    }
    return body.data.message_id;
  }

  private async safeSendCard(chatId: string, card: Record<string, unknown>): Promise<void> {
    try {
      await this.sendCard(chatId, card);
    } catch (error) {
      this.host.log?.(`[channels:feishu] sendCard failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async safePatchCard(messageId: string, card: Record<string, unknown>): Promise<void> {
    try {
      const token = await this.getTenantAccessToken();
      await this.fetchImpl(`${this.apiBase()}/open-apis/im/v1/messages/${encodeURIComponent(messageId)}`, {
        method: "PATCH",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({ content: JSON.stringify(card) }),
      });
    } catch (error) {
      this.host.log?.(`[channels:feishu] patchCard failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async uploadImage(filePath: string): Promise<string> {
    const token = await this.getTenantAccessToken();
    const data = readFileSync(filePath);
    const form = new FormData();
    form.append("image_type", "message");
    const ext = extname(filePath).toLowerCase();
    const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
    form.append("image", new Blob([data], { type: mime }), basename(filePath));

    const response = await this.fetchImpl(`${this.apiBase()}/open-apis/im/v1/images`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
      body: form,
    });
    const body = (await response.json().catch(() => ({}))) as {
      code?: number;
      msg?: string;
      data?: { image_key?: string };
    };
    if (!response.ok || body.code !== 0 || !body.data?.image_key) {
      throw new Error(body.msg || `Feishu image upload failed (HTTP ${response.status})`);
    }
    return body.data.image_key;
  }

  private async sendImage(chatId: string, imageKey: string): Promise<void> {
    const token = await this.getTenantAccessToken();
    const response = await this.fetchImpl(`${this.apiBase()}/open-apis/im/v1/messages?receive_id_type=chat_id`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        receive_id: chatId,
        msg_type: "image",
        content: JSON.stringify({ image_key: imageKey }),
      }),
    });
    const body = (await response.json().catch(() => ({}))) as { code?: number; msg?: string };
    if (!response.ok || body.code !== 0) {
      throw new Error(body.msg || `Feishu sendImage failed (HTTP ${response.status})`);
    }
  }

  private findAuthorizedChat(chatId: string): AuthorizedChat | undefined {
    return this.host.getConfig().authorizedChats.find((item) => item.chatId === chatId);
  }
}

export function buildFeishuCard(
  title: string,
  markdownContent: string,
  template: "blue" | "green" | "orange" | "red" = "blue",
): Record<string, unknown> {
  return {
    config: {
      wide_screen_mode: true,
      update_multi: true,
    },
    header: {
      template,
      title: {
        tag: "plain_text",
        content: title,
      },
    },
    elements: [
      {
        tag: "markdown",
        content: markdownContent || "（无内容）",
      },
    ],
  };
}

export function parseFeishuTextContent(rawContent?: string): string {
  if (!rawContent) return "";
  try {
    const parsed = JSON.parse(rawContent) as { text?: string };
    return typeof parsed.text === "string" ? parsed.text.trim() : "";
  } catch {
    return rawContent.trim();
  }
}

export function stripFeishuMentions(text: string, mentions: FeishuMention[]): string {
  let out = text;
  for (const m of mentions) {
    if (m.key) out = out.split(m.key).join("");
  }
  return out.replace(/@_user_\d+/g, "").replace(/\s+/g, " ").trim();
}

export function isBotMentionedInGroup(
  mentions: FeishuMention[],
  rawText: string,
  botOpenId?: string,
  botName?: string,
): boolean {
  if (mentions.length === 0) return false;
  if (botOpenId) {
    return mentions.some((m) => m.id?.open_id === botOpenId);
  }
  if (botName) {
    const target = botName.toLowerCase();
    return mentions.some((m) => m.name?.toLowerCase() === target);
  }
  return /@_user_\d+/.test(rawText) || mentions.length > 0;
}

export function extractFeishuPairCode(text: string): string | null {
  const match = text.match(/^\/pair(?:\s+(.+))?$/i);
  if (!match) return null;
  return (match[1] ?? "").trim();
}

const FEISHU_CN_COMMAND_ALIASES: Record<string, string> = {
  "新会话": "new",
  "开启新会话": "new",
  "停止任务": "stop",
  "停止当前任务": "stop",
  "查看状态": "status",
  "状态": "status",
  "使用帮助": "help",
  "帮助": "help",
};

export function extractFeishuSlashCommand(text: string): string | null {
  const trimmed = text.trim();
  const alias = FEISHU_CN_COMMAND_ALIASES[trimmed];
  if (alias) return alias;
  const match = trimmed.match(/^\/([a-zA-Z0-9_]+)(?:\s|$)/);
  return match ? match[1]!.toLowerCase() : null;
}

function splitCardText(text: string, limit = CARD_TEXT_LIMIT): string[] {
  const clean = text.trim();
  if (!clean) return ["（无文本回复）"];
  if (clean.length <= limit) return [clean];
  const chunks: string[] = [];
  let remaining = clean;
  while (remaining.length > limit) {
    let cut = remaining.lastIndexOf("\n", limit);
    if (cut < Math.floor(limit * 0.5)) cut = limit;
    chunks.push(remaining.slice(0, cut).trimEnd());
    remaining = remaining.slice(cut).trimStart();
  }
  if (remaining) chunks.push(remaining);
  return chunks;
}

function formatToolName(name: string): string {
  const clean = name.replace(/^mlionix_/, "").replace(/^browser_/, "").replace(/_/g, " ").trim();
  return clean || name;
}

function countToolCalls(messages: AgentMessage[]): number {
  let count = 0;
  for (const msg of messages) {
    if (msg.role === "assistant" && msg.tool_calls?.length) {
      count += msg.tool_calls.length;
    }
  }
  return count;
}

function formatProgressMarkdown(turnMessages: AgentMessage[]): string {
  const completedIds = new Set(
    turnMessages.filter((m) => m.role === "tool" && m.tool_call_id).map((m) => m.tool_call_id!),
  );
  const steps: { name: string; done: boolean }[] = [];
  for (const msg of turnMessages) {
    if (msg.role === "assistant" && msg.tool_calls?.length) {
      for (const call of msg.tool_calls) {
        steps.push({ name: formatToolName(call.function.name), done: completedIds.has(call.id) });
      }
    }
  }
  if (!steps.length) return "正在分析你的指令并准备工具调用…";
  const doneCount = steps.filter((s) => s.done).length;
  const recent = steps.slice(-5).map((s) => `${s.done ? "✓" : "▸"} \`${s.name}\``);
  return `**已完成 ${doneCount}/${steps.length} 步**\n${recent.join("\n")}`;
}

function extractFinalReply(conversation: AgentConversation, turnMessages: AgentMessage[]): string {
  if (conversation.status === "paused" && conversation.pauseReason === "credits") {
    return "MlioNix AI 额度已用完，任务已暂停。请在桌面端充值或切换到自有模型后重试。";
  }
  if (conversation.status === "error") {
    return `执行失败：${conversation.error || "未知错误"}`;
  }
  for (let i = turnMessages.length - 1; i >= 0; i--) {
    const msg = turnMessages[i]!;
    if (msg.role === "assistant" && msg.content && msg.content.trim()) {
      return msg.content.trim();
    }
  }
  return "任务已完成（无额外文字输出）。";
}

function snapshotImageFiles(dir: string): Map<string, number> {
  const result = new Map<string, number>();
  if (!existsSync(dir)) return result;
  walkImages(dir, 0, result);
  return result;
}

function walkImages(dir: string, depth: number, out: Map<string, number>): void {
  if (depth > 2) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name !== "uploads") walkImages(full, depth + 1, out);
    } else if (entry.isFile() && IMAGE_EXTENSIONS.has(extname(entry.name).toLowerCase())) {
      try {
        const st = statSync(full);
        if (st.size > 0 && st.size <= MAX_PHOTO_BYTES) {
          out.set(full, st.mtimeMs);
        }
      } catch {}
    }
  }
}

function findNewImageFiles(dir: string, before: Map<string, number>): string[] {
  const after = snapshotImageFiles(dir);
  const created: { path: string; mtimeMs: number }[] = [];
  for (const [path, mtimeMs] of after.entries()) {
    const prev = before.get(path);
    if (prev === undefined || mtimeMs > prev) {
      created.push({ path, mtimeMs });
    }
  }
  created.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return created.map((item) => item.path);
}

async function toUint8Array(data: unknown): Promise<Uint8Array | null> {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (typeof Blob !== "undefined" && data instanceof Blob) {
    return new Uint8Array(await data.arrayBuffer());
  }
  return null;
}

function sanitizeSecret(error: unknown, secret?: string): string {
  let msg = error instanceof Error ? error.message : String(error);
  if (secret) msg = msg.split(secret).join("***");
  return msg;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0 || signal?.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}
