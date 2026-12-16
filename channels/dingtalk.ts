import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { AgentConversation, AgentMessage, AgentRunner } from "../agent-runner.ts";
import type { AuthorizedChat, ChannelAdapter, ChannelRuntimeState, DingTalkChannelConfig } from "./types.ts";

export const DINGTALK_API_BASE = "https://api.dingtalk.com";
export const DINGTALK_OAPI_BASE = "https://oapi.dingtalk.com";
const DINGTALK_BOT_TOPIC = "/v1.0/im/bot/messages/get";
const DINGTALK_MAX_MARKDOWN_CHARS = 18_000;
const DINGTALK_MAX_IMAGE_BYTES = 10 * 1024 * 1024;
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif"]);
const MAX_PROCESSED_MSG_IDS = 500;

export interface DingTalkWebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
  addEventListener(type: "close", listener: (event: { code?: number; reason?: string }) => void): void;
}

export interface DingTalkAdapterOptions {
  agent: Pick<AgentRunner, "start" | "send" | "get" | "stop" | "settingsView" | "filesDir">;
  getConfig: () => DingTalkChannelConfig;
  authorizeChat: (chat: AuthorizedChat) => void;
  updateChatConversation: (chatId: string, conversationId: string | undefined) => void;
  consumePairingCode: (code: string) => boolean;
  log?: (message: string) => void;
  fetchImpl?: typeof fetch;
  createWebSocket?: (url: string) => DingTalkWebSocketLike;
  apiBaseOverride?: string;
  oapiBaseOverride?: string;
  progressPollMs?: number;
}

export interface DingTalkStatus {
  state: ChannelRuntimeState;
  robotCode?: string;
  lastError?: string;
}

interface DingTalkStreamFrame {
  specVersion?: string;
  type?: string;
  headers?: {
    appId?: string;
    connectionId?: string;
    contentType?: string;
    messageId?: string;
    time?: string;
    topic?: string;
  };
  data?: string;
}

interface DingTalkBotMessage {
  conversationId?: string;
  conversationType?: "1" | "2" | string;
  conversationTitle?: string;
  msgId?: string;
  senderNick?: string;
  senderStaffId?: string;
  senderId?: string;
  isInAtList?: boolean;
  sessionWebhook?: string;
  sessionWebhookExpiredTime?: number;
  robotCode?: string;
  msgtype?: string;
  text?: { content?: string };
  content?: {
    richText?: Array<{ text?: string }>;
  };
}

const COMMAND_ALIASES: Record<string, "/new" | "/stop" | "/status" | "/help"> = {
  "/new": "/new",
  "新会话": "/new",
  "开启新会话": "/new",
  "重置会话": "/new",
  "/stop": "/stop",
  "停止任务": "/stop",
  "停止当前任务": "/stop",
  "停止": "/stop",
  "/status": "/status",
  "查看状态": "/status",
  "状态": "/status",
  "/help": "/help",
  "使用帮助": "/help",
  "帮助": "/help",
};

export class DingTalkChannelAdapter implements ChannelAdapter {
  readonly kind = "dingtalk" as const;
  private state: ChannelRuntimeState = "stopped";
  private robotCode?: string;
  private lastError?: string;
  private running = false;
  private loopPromise: Promise<void> | null = null;
  private stopSignal: (() => void) | null = null;
  private ws: DingTalkWebSocketLike | null = null;
  private serverRequestedDisconnect = false;
  private tokenCache: { token: string; expiresAtMs: number; clientId: string } | null = null;
  private processedMsgIds: string[] = [];
  private processedMsgSet = new Set<string>();
  private chatQueues = new Map<string, Promise<void>>();
  private activeConversationByChat = new Map<string, string>();

  constructor(private readonly options: DingTalkAdapterOptions) {}

  status(): DingTalkStatus {
    return {
      state: this.state,
      ...(this.robotCode ? { robotCode: this.robotCode } : {}),
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  async start(): Promise<void> {
    const config = this.options.getConfig();
    if (!config.enabled || !config.clientId?.trim() || !config.clientSecret?.trim()) {
      await this.stop();
      return;
    }
    if (this.running) {
      await this.stop();
    }
    this.running = true;
    this.lastError = undefined;
    this.robotCode = config.clientId.trim();
    this.state = "connecting";
    this.loopPromise = this.runConnectionLoop();
  }

  async stop(): Promise<void> {
    this.running = false;
    try {
      this.ws?.close(1000, "shutdown");
    } catch {}
    this.ws = null;
    this.stopSignal?.();
    this.stopSignal = null;
    if (this.loopPromise) {
      await this.loopPromise.catch(() => {});
      this.loopPromise = null;
    }
    this.state = "stopped";
  }

  async sendTestMessage(chatId: string, text: string): Promise<void> {
    const config = this.options.getConfig();
    const chat = config.authorizedChats.find((c) => c.chatId === chatId);
    const isGroup = chat ? chat.type !== "private" : false;
    await this.sendOpenApiMarkdown(chatId, isGroup, "MlioNix 连接测试", text);
  }

  private apiBase(): string {
    return (this.options.apiBaseOverride || DINGTALK_API_BASE).replace(/\/+$/, "");
  }

  private oapiBase(): string {
    return (this.options.oapiBaseOverride || DINGTALK_OAPI_BASE).replace(/\/+$/, "");
  }

  private fetchFn(): typeof fetch {
    return this.options.fetchImpl ?? fetch;
  }

  private async runConnectionLoop(): Promise<void> {
    let backoffMs = 2_000;
    while (this.running) {
      const config = this.options.getConfig();
      const clientId = config.clientId?.trim();
      const clientSecret = config.clientSecret?.trim();
      if (!config.enabled || !clientId || !clientSecret) {
        this.state = "stopped";
        this.running = false;
        return;
      }

      this.serverRequestedDisconnect = false;
      this.state = "connecting";

      try {
        const { endpoint, ticket } = await this.openStreamConnection(clientId, clientSecret);
        if (!this.running) break;
        const sep = endpoint.includes("?") ? "&" : "?";
        const wsUrl = `${endpoint}${sep}ticket=${encodeURIComponent(ticket)}`;
        await this.connectAndRunOnce(wsUrl, clientId);
        backoffMs = 2_000;
      } catch (err) {
        if (!this.running) break;
        const msg = err instanceof Error ? err.message : String(err);
        this.lastError = msg;
        this.state = "error";
        this.options.log?.(`[dingtalk] connection error: ${msg}`);
      }

      if (!this.running) break;
      const delay = this.serverRequestedDisconnect ? 1_000 : backoffMs;
      backoffMs = Math.min(backoffMs * 2, 30_000);
      await this.waitInterruptible(delay);
    }
    this.state = "stopped";
  }

  private async openStreamConnection(clientId: string, clientSecret: string): Promise<{ endpoint: string; ticket: string }> {
    const res = await this.fetchFn()(`${this.apiBase()}/v1.0/gateway/connections/open`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
      },
      body: JSON.stringify({
        clientId,
        clientSecret,
        subscriptions: [{ type: "CALLBACK", topic: DINGTALK_BOT_TOPIC }],
        ua: "mlionix-dingtalk/1.0.0",
      }),
    });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {}
    if (!res.ok) {
      const errMsg = typeof data.message === "string" ? data.message : text || `HTTP ${res.status}`;
      throw new Error(`钉钉 Stream 握手失败 (${res.status}): ${errMsg}`);
    }
    const endpoint = typeof data.endpoint === "string" ? data.endpoint.trim() : "";
    const ticket = typeof data.ticket === "string" ? data.ticket.trim() : "";
    if (!endpoint || !ticket) {
      throw new Error("钉钉 Stream 握手响应缺少 endpoint 或 ticket");
    }
    return { endpoint, ticket };
  }

  private async connectAndRunOnce(wsUrl: string, clientId: string): Promise<void> {
    const createWs = this.options.createWebSocket ?? ((url: string) => new WebSocket(url) as unknown as DingTalkWebSocketLike);
    const ws = createWs(wsUrl);
    this.ws = ws;

    await new Promise<void>((resolveClosed, rejectClosed) => {
      let settled = false;
      let opened = false;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        if (this.ws === ws) this.ws = null;
        if (err) rejectClosed(err);
        else resolveClosed();
      };

      ws.addEventListener("open", () => {
        if (!this.running) {
          try { ws.close(1000, "shutdown"); } catch {}
          finish();
          return;
        }
        opened = true;
        this.state = "running";
        this.lastError = undefined;
        this.options.log?.(`[dingtalk] stream connected (clientId=${clientId})`);
      });

      ws.addEventListener("message", (event) => {
        const raw = typeof event.data === "string"
          ? event.data
          : event.data instanceof ArrayBuffer
            ? new TextDecoder().decode(event.data)
            : String(event.data ?? "");
        let frame: DingTalkStreamFrame;
        try {
          frame = JSON.parse(raw) as DingTalkStreamFrame;
        } catch {
          return;
        }
        this.handleIncomingFrame(ws, frame);
      });

      ws.addEventListener("error", (event) => {
        const detail = event && typeof event === "object" && "message" in event
          ? String((event as { message?: unknown }).message)
          : "WebSocket 传输错误";
        if (!opened) {
          finish(new Error(detail));
        } else {
          this.lastError = detail;
          this.options.log?.(`[dingtalk] ws error: ${detail}`);
        }
      });

      ws.addEventListener("close", (event) => {
        if (!this.running || this.serverRequestedDisconnect) {
          finish();
          return;
        }
        const reason = event.reason ? ` (${event.reason})` : "";
        finish(new Error(`钉钉 Stream 连接已断开 [code=${event.code ?? 0}]${reason}`));
      });
    });
  }

  private handleIncomingFrame(ws: DingTalkWebSocketLike, frame: DingTalkStreamFrame): void {
    const messageId = frame.headers?.messageId;
    const topic = frame.headers?.topic;

    if (frame.type === "SYSTEM") {
      if (topic === "ping" && messageId) {
        try {
          ws.send(JSON.stringify({
            code: 200,
            headers: {
              contentType: "application/json",
              messageId,
            },
            message: "OK",
            data: frame.data ?? "{}",
          }));
        } catch {}
        return;
      }
      if (topic === "disconnect") {
        this.serverRequestedDisconnect = true;
        this.options.log?.("[dingtalk] server requested disconnect, reconnecting cleanly");
        try { ws.close(1000, "server disconnect"); } catch {}
        return;
      }
      return;
    }

    if (frame.type === "CALLBACK" && topic === DINGTALK_BOT_TOPIC) {
      // Immediately ACK per official Stream protocol
      if (messageId) {
        try {
          ws.send(JSON.stringify({
            code: 200,
            headers: {
              contentType: "application/json",
              messageId,
            },
            message: "OK",
            data: JSON.stringify({ response: null }),
          }));
        } catch {}
      }

      if (!frame.data) return;
      let payload: DingTalkBotMessage;
      try {
        payload = JSON.parse(frame.data) as DingTalkBotMessage;
      } catch {
        return;
      }
      this.handleBotMessage(payload);
    }
  }

  private handleBotMessage(payload: DingTalkBotMessage): void {
    const msgId = payload.msgId?.trim();
    if (msgId) {
      if (this.processedMsgSet.has(msgId)) return;
      this.processedMsgSet.add(msgId);
      this.processedMsgIds.push(msgId);
      if (this.processedMsgIds.length > MAX_PROCESSED_MSG_IDS) {
        const oldest = this.processedMsgIds.shift();
        if (oldest) this.processedMsgSet.delete(oldest);
      }
    }

    if (payload.robotCode?.trim()) {
      this.robotCode = payload.robotCode.trim();
    }

    const isGroup = payload.conversationType === "2";
    const senderStaffId = payload.senderStaffId?.trim() || payload.senderId?.trim() || "";
    const chatId = isGroup
      ? (payload.conversationId?.trim() ?? "")
      : (senderStaffId || payload.conversationId?.trim() || "");
    if (!chatId) return;

    const rawText = extractDingTalkText(payload);
    if (!rawText) return;
    const text = cleanGroupMention(rawText, isGroup);
    if (!text) return;

    const chatType: AuthorizedChat["type"] = isGroup ? "group" : "private";
    const chatTitle = isGroup
      ? (payload.conversationTitle?.trim() || `钉钉群 (${chatId.slice(-6)})`)
      : (payload.senderNick?.trim() || `钉钉用户 (${chatId})`);

    const replyCtx: ReplyContext = {
      chatId,
      isGroup,
      sessionWebhook: payload.sessionWebhook?.trim(),
      sessionWebhookExpiredTime: payload.sessionWebhookExpiredTime,
    };

    const prev = this.chatQueues.get(chatId) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(() => this.processUserMessage({
        chatId,
        chatType,
        chatTitle,
        senderName: payload.senderNick?.trim() || senderStaffId,
        text,
        replyCtx,
      }));
    this.chatQueues.set(chatId, next);
  }

  private async processUserMessage(msg: {
    chatId: string;
    chatType: AuthorizedChat["type"];
    chatTitle: string;
    senderName: string;
    text: string;
    replyCtx: ReplyContext;
  }): Promise<void> {
    const { chatId, chatType, chatTitle, senderName, text, replyCtx } = msg;

    const pairMatch = text.match(/^\/pair\s+(\d{6})$/i);
    if (pairMatch) {
      const code = pairMatch[1]!;
      const ok = this.options.consumePairingCode(code);
      if (!ok) {
        await this.replyMarkdown(replyCtx, "配对失败", "❌ 配对码无效或已过期，请在 MlioNix 桌面端重新生成 6 位配对码。");
        return;
      }
      this.options.authorizeChat({
        chatId,
        type: chatType,
        title: chatTitle,
        ...(senderName ? { pairedBy: senderName } : {}),
        pairedAt: new Date().toISOString(),
      });
      await this.replyMarkdown(
        replyCtx,
        "配对成功",
        `✅ 配对成功！当前${chatType === "group" ? "群聊" : "私聊"}已获得 MlioNix 智能体控制权限。\n\n直接发送指令即可操控浏览器，常用命令：\`/new\` 新会话、\`/stop\` 停止任务、\`/status\` 查看状态、\`/help\` 帮助。`,
      );
      return;
    }

    const config = this.options.getConfig();
    const authorized = config.authorizedChats.find((c) => c.chatId === chatId);
    if (!authorized) {
      await this.replyMarkdown(
        replyCtx,
        "尚未授权",
        "🔒 当前对话尚未授权。\n\n请在 MlioNix 桌面端「智能体 → 远程Bot → 钉钉」点击「生成 6 位配对码」，然后在这里发送 `/pair 123456` 完成绑定。",
      );
      return;
    }

    const cmd = COMMAND_ALIASES[text.toLowerCase()] ?? COMMAND_ALIASES[text];
    if (cmd === "/help") {
      await this.replyMarkdown(
        replyCtx,
        "MlioNix 使用帮助",
        [
          "### MlioNix 远程智能体可用指令",
          "- 直接发送任意任务描述，例如：`查看环境`、`打开 google.com 并截图`",
          "- `/new` 或 `新会话`：清空上下文并开启新会话",
          "- `/stop` 或 `停止任务`：立即中止当前执行中的任务",
          "- `/status` 或 `查看状态`：查看当前连接与模型状态",
          "- `/help` 或 `帮助`：查看本帮助信息",
        ].join("\n"),
      );
      return;
    }

    if (cmd === "/new") {
      const runningId = this.activeConversationByChat.get(chatId);
      if (runningId) {
        try { this.options.agent.stop(runningId); } catch {}
        this.activeConversationByChat.delete(chatId);
      }
      this.options.updateChatConversation(chatId, undefined);
      await this.replyMarkdown(replyCtx, "新会话", "🆕 已开启全新会话，接下来的消息将使用干净的上下文。");
      return;
    }

    if (cmd === "/stop") {
      const runningId = this.activeConversationByChat.get(chatId) ?? authorized.conversationId;
      if (runningId) {
        try { this.options.agent.stop(runningId); } catch {}
        this.activeConversationByChat.delete(chatId);
        await this.replyMarkdown(replyCtx, "停止任务", "⏹️ 已发送停止指令，正在中止当前任务。");
      } else {
        await this.replyMarkdown(replyCtx, "停止任务", "当前没有正在执行的任务。");
      }
      return;
    }

    if (cmd === "/status") {
      const settings = this.options.agent.settingsView();
      const activeId = this.activeConversationByChat.get(chatId);
      await this.replyMarkdown(
        replyCtx,
        "MlioNix 状态",
        [
          "### MlioNix 远程Bot 状态",
          `- 平台：钉钉（Stream 长连接已在线）`,
          `- 模型：\`${settings.source === "own" ? (settings.model || "自有模型") : "MlioNix AI"}\``,
          `- 当前会话：\`${authorized.conversationId ?? "未开始"}\``,
          `- 任务状态：${activeId ? "运行中" : "空闲"}`,
        ].join("\n"),
      );
      return;
    }

    await this.runAgentTask(replyCtx, authorized, text);
  }

  private async runAgentTask(replyCtx: ReplyContext, authorized: AuthorizedChat, prompt: string): Promise<void> {
    const filesDir = this.options.agent.filesDir();
    const beforeFiles = snapshotFiles(filesDir);

    await this.replyMarkdown(replyCtx, "正在执行", "⏳ 已收到指令，MlioNix 智能体正在思考并执行任务…").catch(() => {});

    let conv: AgentConversation;
    let startIndex = 0;
    try {
      if (authorized.conversationId) {
        try {
          const prevConv = this.options.agent.get(authorized.conversationId);
          startIndex = prevConv.messages.length;
          conv = this.options.agent.send(authorized.conversationId, prompt);
        } catch {
          startIndex = 0;
          conv = this.options.agent.start(prompt);
          this.options.updateChatConversation(authorized.chatId, conv.id);
        }
      } else {
        startIndex = 0;
        conv = this.options.agent.start(prompt);
        this.options.updateChatConversation(authorized.chatId, conv.id);
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.replyMarkdown(replyCtx, "启动失败", `❌ 启动智能体失败：${message}`).catch(() => {});
      return;
    }

    this.activeConversationByChat.set(authorized.chatId, conv.id);
    const pollMs = this.options.progressPollMs ?? 1_200;

    try {
      let current = conv;
      while (current.status === "running") {
        await sleep(pollMs);
        current = this.options.agent.get(conv.id);
      }

      const finalText = extractFinalReply(current, current.messages.slice(startIndex));
      await this.replyMarkdown(replyCtx, "MlioNix 回复", finalText).catch((err) => {
        this.options.log?.(`[dingtalk] failed to send final reply: ${err instanceof Error ? err.message : String(err)}`);
      });

      const newImages = diffNewImages(filesDir, beforeFiles);
      for (const imgPath of newImages) {
        try {
          const mediaId = await this.uploadImage(imgPath);
          await this.sendOpenApiImage(authorized.chatId, authorized.type !== "private", mediaId);
        } catch (err) {
          this.options.log?.(`[dingtalk] failed to send screenshot ${basename(imgPath)}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.replyMarkdown(replyCtx, "执行出错", `❌ 执行出错：${message}`).catch(() => {});
    } finally {
      if (this.activeConversationByChat.get(authorized.chatId) === conv.id) {
        this.activeConversationByChat.delete(authorized.chatId);
      }
    }
  }

  private async replyMarkdown(ctx: ReplyContext, title: string, text: string): Promise<void> {
    const safeText = truncateText(text, DINGTALK_MAX_MARKDOWN_CHARS);
    const canUseWebhook = !!ctx.sessionWebhook
      && (!ctx.sessionWebhookExpiredTime || Date.now() < ctx.sessionWebhookExpiredTime - 5_000);

    if (canUseWebhook && ctx.sessionWebhook) {
      try {
        const res = await this.fetchFn()(ctx.sessionWebhook, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            msgtype: "markdown",
            markdown: { title, text: safeText },
          }),
        });
        if (res.ok) return;
      } catch {}
    }

    await this.sendOpenApiMarkdown(ctx.chatId, ctx.isGroup, title, safeText);
  }

  private async getAccessToken(): Promise<string> {
    const config = this.options.getConfig();
    const clientId = config.clientId?.trim();
    const clientSecret = config.clientSecret?.trim();
    if (!clientId || !clientSecret) {
      throw new Error("未配置钉钉 Client ID / Client Secret");
    }
    if (this.tokenCache && this.tokenCache.clientId === clientId && Date.now() < this.tokenCache.expiresAtMs) {
      return this.tokenCache.token;
    }

    const res = await this.fetchFn()(`${this.apiBase()}/v1.0/oauth2/accessToken`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appKey: clientId, appSecret: clientSecret }),
    });
    const text = await res.text();
    let data: Record<string, unknown> = {};
    try {
      data = JSON.parse(text) as Record<string, unknown>;
    } catch {}
    if (!res.ok || typeof data.accessToken !== "string" || !data.accessToken) {
      const errMsg = typeof data.message === "string" ? data.message : text || `HTTP ${res.status}`;
      throw new Error(`获取钉钉 accessToken 失败: ${errMsg}`);
    }
    const expireInSec = typeof data.expireIn === "number" ? data.expireIn : 7200;
    this.tokenCache = {
      token: data.accessToken,
      expiresAtMs: Date.now() + Math.max(60, expireInSec - 120) * 1_000,
      clientId,
    };
    return data.accessToken;
  }

  private async sendOpenApiMarkdown(chatId: string, isGroup: boolean, title: string, text: string): Promise<void> {
    await this.sendOpenApiMessage(chatId, isGroup, "sampleMarkdown", {
      title,
      text: truncateText(text, DINGTALK_MAX_MARKDOWN_CHARS),
    });
  }

  private async sendOpenApiImage(chatId: string, isGroup: boolean, mediaId: string): Promise<void> {
    await this.sendOpenApiMessage(chatId, isGroup, "sampleImageMsg", {
      photoURL: mediaId,
    });
  }

  private async sendOpenApiMessage(
    chatId: string,
    isGroup: boolean,
    msgKey: "sampleMarkdown" | "sampleImageMsg",
    msgParamObj: Record<string, string>,
  ): Promise<void> {
    const config = this.options.getConfig();
    const robotCode = this.robotCode || config.clientId?.trim();
    if (!robotCode) throw new Error("缺少钉钉 robotCode / Client ID");
    const token = await this.getAccessToken();

    const url = isGroup
      ? `${this.apiBase()}/v1.0/robot/groupMessages/send`
      : `${this.apiBase()}/v1.0/robot/oToMessages/batchSend`;
    const body = isGroup
      ? {
          robotCode,
          openConversationId: chatId,
          msgKey,
          msgParam: JSON.stringify(msgParamObj),
        }
      : {
          robotCode,
          userIds: [chatId],
          msgKey,
          msgParam: JSON.stringify(msgParamObj),
        };

    const res = await this.fetchFn()(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-acs-dingtalk-access-token": token,
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      throw new Error(`钉钉发送消息失败 (${res.status}): ${errText || "unknown error"}`);
    }
  }

  private async uploadImage(filePath: string): Promise<string> {
    const data = readFileSync(filePath);
    if (data.byteLength === 0 || data.byteLength > DINGTALK_MAX_IMAGE_BYTES) {
      throw new Error(`图片大小超出限制 (${data.byteLength} bytes)`);
    }
    const token = await this.getAccessToken();
    const form = new FormData();
    const mime = extToMime(extname(filePath).toLowerCase());
    form.append("media", new Blob([data], { type: mime }), basename(filePath));

    const url = `${this.oapiBase()}/media/upload?access_token=${encodeURIComponent(token)}&type=image`;
    const res = await this.fetchFn()(url, {
      method: "POST",
      body: form,
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = JSON.parse(text) as Record<string, unknown>;
    } catch {}
    if (!res.ok || (typeof json.errcode === "number" && json.errcode !== 0) || typeof json.media_id !== "string") {
      const errMsg = typeof json.errmsg === "string" ? json.errmsg : text || `HTTP ${res.status}`;
      throw new Error(`钉钉上传图片失败: ${errMsg}`);
    }
    return json.media_id;
  }

  private waitInterruptible(ms: number): Promise<void> {
    return new Promise<void>((resolve) => {
      const timer = setTimeout(() => {
        this.stopSignal = null;
        resolve();
      }, ms);
      this.stopSignal = () => {
        clearTimeout(timer);
        resolve();
      };
    });
  }
}

interface ReplyContext {
  chatId: string;
  isGroup: boolean;
  sessionWebhook?: string;
  sessionWebhookExpiredTime?: number;
}

export function extractDingTalkText(payload: DingTalkBotMessage): string {
  if (typeof payload.text?.content === "string" && payload.text.content.trim()) {
    return payload.text.content.trim();
  }
  if (Array.isArray(payload.content?.richText)) {
    const parts = payload.content.richText
      .map((item) => (typeof item.text === "string" ? item.text.trim() : ""))
      .filter(Boolean);
    return parts.join(" ").trim();
  }
  return "";
}

function cleanGroupMention(text: string, isGroup: boolean): string {
  if (!isGroup) return text.trim();
  return text.replace(/^(?:@[^\s\u2005]+[\s\u2005]+)+/, "").trim();
}

function extractFinalReply(conv: AgentConversation, turnMessages: AgentMessage[]): string {
  if (conv.status === "paused" && conv.pauseReason === "credits") {
    return "⚠️ MlioNix AI 额度已用完，任务已暂停。请在桌面端充值或切换到自有模型后重试。";
  }
  if (conv.status === "error") {
    return `❌ 任务执行失败：${conv.error || "未知错误"}`;
  }
  for (let i = turnMessages.length - 1; i >= 0; i--) {
    const msg = turnMessages[i];
    if (msg && msg.role === "assistant" && msg.content && msg.content.trim()) {
      return msg.content.trim();
    }
  }
  return "✅ 任务已完成。";
}

function walkImages(dir: string, depth: number, out: Map<string, number>): void {
  if (depth > 2 || !existsSync(dir)) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) {
      walkImages(full, depth + 1, out);
    } else if (entry.isFile()) {
      const ext = extname(entry.name).toLowerCase();
      if (!IMAGE_EXTENSIONS.has(ext)) continue;
      try {
        const st = statSync(full);
        if (st.size > 0 && st.size <= DINGTALK_MAX_IMAGE_BYTES) {
          out.set(full, st.mtimeMs);
        }
      } catch {}
    }
  }
}

function snapshotFiles(dir: string): Map<string, number> {
  const map = new Map<string, number>();
  walkImages(dir, 0, map);
  return map;
}

function diffNewImages(dir: string, before: Map<string, number>): string[] {
  const after = snapshotFiles(dir);
  const created: string[] = [];
  for (const [full, mtime] of after.entries()) {
    const prev = before.get(full);
    if (prev === undefined || mtime > prev) created.push(full);
  }
  return created.sort();
}

function extToMime(ext: string): string {
  if (ext === ".jpg" || ext === ".jpeg") return "image/jpeg";
  if (ext === ".gif") return "image/gif";
  return "image/png";
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  return `${text.slice(0, maxChars)}\n\n…（内容过长已截断）`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
