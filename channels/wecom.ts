import { createHash, randomUUID } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { AgentConversation, AgentMessage, AgentRunner } from "../agent-runner.ts";
import type { AuthorizedChat, ChannelAdapter, ChannelRuntimeState, WeComChannelConfig } from "./types.ts";

export const DEFAULT_WECOM_WS_URL = "wss://openws.work.weixin.qq.com";
const WECOM_PING_INTERVAL_MS = 30_000;
const WECOM_REQ_TIMEOUT_MS = 15_000;
const WECOM_MAX_MARKDOWN_BYTES = 19_500; // Official limit is 20,480 UTF-8 bytes
const WECOM_UPLOAD_CHUNK_BYTES = 512 * 1024; // Official max 512 KB raw per chunk
const WECOM_MAX_IMAGE_BYTES = 10 * 1024 * 1024; // Official max 10 MB for images
const WECOM_MAX_CHUNKS = 100;
const PROGRESS_EDIT_THROTTLE_MS = 2_200; // Stay well within 30 msgs/min stream rate limit
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".gif"]);
const MAX_PROCESSED_MSG_IDS = 500;

export interface WeComWebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (event: { data: unknown }) => void): void;
  addEventListener(type: "error", listener: (event: unknown) => void): void;
  addEventListener(type: "close", listener: (event: { code?: number; reason?: string }) => void): void;
}

export interface WeComAdapterOptions {
  agent: Pick<AgentRunner, "start" | "send" | "get" | "stop" | "settingsView" | "filesDir">;
  getConfig: () => WeComChannelConfig;
  authorizeChat: (chat: AuthorizedChat) => void;
  updateChatConversation: (chatId: string, conversationId: string | undefined) => void;
  consumePairingCode: (code: string) => boolean;
  log?: (message: string) => void;
  createWebSocket?: (url: string) => WeComWebSocketLike;
  wsUrlOverride?: string;
  pingIntervalMs?: number;
  progressPollMs?: number;
}

export interface WeComStatus {
  state: ChannelRuntimeState;
  lastError?: string;
}

interface WeComFrame {
  cmd?: string;
  headers?: { req_id?: string };
  body?: Record<string, unknown>;
  errcode?: number;
  errmsg?: string;
}

interface WeComMsgCallbackBody {
  msgid?: string;
  aibotid?: string;
  chatid?: string;
  chattype?: "single" | "group" | string;
  from?: { userid?: string };
  msgtype?: string;
  text?: { content?: string };
  mixed?: {
    msg_item?: Array<{
      msgtype?: string;
      text?: { content?: string };
    }>;
  };
}

interface WeComEventCallbackBody {
  msgid?: string;
  aibotid?: string;
  chatid?: string;
  chattype?: "single" | "group" | string;
  from?: { userid?: string };
  event?: { eventtype?: string };
}

interface PendingRequest {
  resolve: (frame: WeComFrame) => void;
  reject: (err: Error) => void;
  timer: ReturnType<typeof setTimeout>;
}

const TOOL_LABELS: Record<string, string> = {
  profile_list: "查看浏览器环境列表",
  profile_create: "创建浏览器环境",
  profile_launch: "启动浏览器环境",
  profile_stop: "停止浏览器环境",
  profile_delete: "删除浏览器环境",
  browser_navigate: "打开网页",
  browser_click: "点击页面元素",
  browser_type: "输入文本",
  browser_snapshot: "读取页面结构",
  browser_screenshot: "截取当前画面",
  browser_take_screenshot: "截取当前画面",
  browser_evaluate: "执行页面脚本",
  browser_wait: "等待页面响应",
  browser_tabs: "切换标签页",
  http_fetch: "发起网络请求",
  shell: "执行命令",
};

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

export class WeComChannelAdapter implements ChannelAdapter {
  readonly kind = "wecom" as const;
  private state: ChannelRuntimeState = "stopped";
  private lastError?: string;
  private running = false;
  private loopPromise: Promise<void> | null = null;
  private stopSignal: (() => void) | null = null;
  private ws: WeComWebSocketLike | null = null;
  private pingTimer: ReturnType<typeof setInterval> | null = null;
  private pending = new Map<string, PendingRequest>();
  private processedMsgIds: string[] = [];
  private processedMsgSet = new Set<string>();
  private chatQueues = new Map<string, Promise<void>>();
  private activeConversationByChat = new Map<string, string>();
  private kickedByAnotherClient = false;

  constructor(private readonly options: WeComAdapterOptions) {}

  status(): WeComStatus {
    return {
      state: this.state,
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  async start(): Promise<void> {
    const config = this.options.getConfig();
    if (!config.enabled || !config.botId?.trim() || !config.secret?.trim()) {
      await this.stop();
      return;
    }
    if (this.running) {
      await this.stop();
    }
    this.running = true;
    this.lastError = undefined;
    this.state = "connecting";
    this.loopPromise = this.runConnectionLoop();
  }

  async stop(): Promise<void> {
    this.running = false;
    this.clearPingTimer();
    this.rejectAllPending("WeCom channel stopped");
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
    const chatType = chat?.type === "private" ? 1 : 2;
    if (!this.ws || this.state !== "running") {
      throw new Error("企业微信长连接尚未就绪，请先启用并等待状态变为“已连接”");
    }
    await this.sendProactiveMarkdown(chatId, chatType, text);
  }

  private async runConnectionLoop(): Promise<void> {
    let backoffMs = 2_000;
    while (this.running) {
      const config = this.options.getConfig();
      const botId = config.botId?.trim();
      const secret = config.secret?.trim();
      if (!config.enabled || !botId || !secret) {
        this.state = "stopped";
        this.running = false;
        return;
      }

      this.kickedByAnotherClient = false;
      this.state = "connecting";
      const wsUrl = this.options.wsUrlOverride?.trim() || config.wsUrl?.trim() || DEFAULT_WECOM_WS_URL;

      try {
        await this.connectAndRunOnce(wsUrl, botId, secret);
        backoffMs = 2_000;
      } catch (err) {
        if (!this.running) break;
        const msg = err instanceof Error ? err.message : String(err);
        this.lastError = msg;
        this.state = "error";
        this.options.log?.(`[wecom] connection error: ${msg}`);
      }

      if (!this.running) break;
      const delay = this.kickedByAnotherClient ? 15_000 : backoffMs;
      backoffMs = Math.min(backoffMs * 2, 30_000);
      await this.waitInterruptible(delay);
    }
    this.state = "stopped";
  }

  private async connectAndRunOnce(wsUrl: string, botId: string, secret: string): Promise<void> {
    const createWs = this.options.createWebSocket ?? ((url: string) => new WebSocket(url) as unknown as WeComWebSocketLike);
    const ws = createWs(wsUrl);
    this.ws = ws;

    await new Promise<void>((resolveClosed, rejectClosed) => {
      let settled = false;
      let subscribed = false;

      const finish = (err?: Error) => {
        if (settled) return;
        settled = true;
        this.clearPingTimer();
        this.rejectAllPending(err?.message ?? "WeCom WebSocket closed");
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
        this.sendRequest(ws, "aibot_subscribe", { bot_id: botId, secret })
          .then((resp) => {
            if ((resp.errcode ?? 0) !== 0) {
              throw new Error(`企业微信订阅鉴权失败 (${resp.errcode}): ${resp.errmsg ?? "unknown error"}`);
            }
            subscribed = true;
            this.state = "running";
            this.lastError = undefined;
            this.options.log?.(`[wecom] connected & subscribed (bot_id=${botId})`);
            this.startPingTimer(ws);
          })
          .catch((err) => {
            const error = err instanceof Error ? err : new Error(String(err));
            try { ws.close(1008, "subscribe failed"); } catch {}
            finish(error);
          });
      });

      ws.addEventListener("message", (event) => {
        const raw = typeof event.data === "string"
          ? event.data
          : event.data instanceof ArrayBuffer
            ? new TextDecoder().decode(event.data)
            : String(event.data ?? "");
        let frame: WeComFrame;
        try {
          frame = JSON.parse(raw) as WeComFrame;
        } catch {
          return;
        }
        this.handleIncomingFrame(ws, frame);
      });

      ws.addEventListener("error", (event) => {
        const detail = event && typeof event === "object" && "message" in event
          ? String((event as { message?: unknown }).message)
          : "WebSocket 传输错误";
        if (!subscribed) {
          finish(new Error(detail));
        } else {
          this.lastError = detail;
          this.options.log?.(`[wecom] ws error: ${detail}`);
        }
      });

      ws.addEventListener("close", (event) => {
        if (!this.running) {
          finish();
          return;
        }
        const reason = event.reason ? ` (${event.reason})` : "";
        finish(new Error(`WebSocket 连接已断开 [code=${event.code ?? 0}]${reason}`));
      });
    });
  }

  private startPingTimer(ws: WeComWebSocketLike): void {
    this.clearPingTimer();
    const interval = this.options.pingIntervalMs ?? WECOM_PING_INTERVAL_MS;
    this.pingTimer = setInterval(() => {
      if (!this.running || this.ws !== ws) return;
      this.sendRequest(ws, "ping").catch((err) => {
        this.options.log?.(`[wecom] ping failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    }, interval);
    this.pingTimer.unref?.();
  }

  private clearPingTimer(): void {
    if (this.pingTimer) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private sendRequest(ws: WeComWebSocketLike, cmd: string, body?: Record<string, unknown>, reqId?: string): Promise<WeComFrame> {
    const id = reqId ?? randomUUID();
    const payload: Record<string, unknown> = {
      cmd,
      headers: { req_id: id },
      ...(body !== undefined ? { body } : {}),
    };
    return new Promise<WeComFrame>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`WeCom 请求超时 (${cmd})`));
      }, WECOM_REQ_TIMEOUT_MS);
      timer.unref?.();
      this.pending.set(id, { resolve, reject, timer });
      try {
        ws.send(JSON.stringify(payload));
      } catch (err) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(err instanceof Error ? err : new Error(String(err)));
      }
    });
  }

  private rejectAllPending(reason: string): void {
    for (const [id, entry] of this.pending.entries()) {
      clearTimeout(entry.timer);
      entry.reject(new Error(reason));
      this.pending.delete(id);
    }
  }

  private handleIncomingFrame(ws: WeComWebSocketLike, frame: WeComFrame): void {
    const reqId = frame.headers?.req_id;
    // If no `cmd`, this is a response frame to one of our outgoing requests.
    if (!frame.cmd) {
      if (reqId && this.pending.has(reqId)) {
        const entry = this.pending.get(reqId)!;
        clearTimeout(entry.timer);
        this.pending.delete(reqId);
        entry.resolve(frame);
      }
      return;
    }

    if (frame.cmd === "aibot_event_callback") {
      this.handleEventCallback(ws, reqId, (frame.body ?? {}) as WeComEventCallbackBody);
      return;
    }

    if (frame.cmd === "aibot_msg_callback") {
      this.handleMsgCallback(ws, reqId, (frame.body ?? {}) as WeComMsgCallbackBody);
    }
  }

  private handleEventCallback(ws: WeComWebSocketLike, reqId: string | undefined, body: WeComEventCallbackBody): void {
    const eventType = body.event?.eventtype;
    if (eventType === "disconnected_event") {
      this.kickedByAnotherClient = true;
      this.lastError = "企业微信长连接已被另一客户端抢占（同一 BotID 仅允许单连接），15 秒后自动重试";
      this.options.log?.("[wecom] received disconnected_event");
      try { ws.close(4000, "kicked"); } catch {}
      return;
    }

    if (eventType === "enter_chat" && reqId) {
      const welcome = "你好！我是 **MlioNix 远程智能体**。\n\n首次使用请在 MlioNix 桌面端「智能体 → 远程Bot → 企业微信」生成配对码，并发送 `/pair 6位配对码` 完成绑定。";
      this.sendRequest(ws, "aibot_respond_welcome_msg", {
        msgtype: "text",
        text: { content: welcome },
      }, reqId).catch(() => {});
    }
  }

  private handleMsgCallback(ws: WeComWebSocketLike, reqId: string | undefined, body: WeComMsgCallbackBody): void {
    const msgId = body.msgid?.trim();
    if (msgId) {
      if (this.processedMsgSet.has(msgId)) return;
      this.processedMsgSet.add(msgId);
      this.processedMsgIds.push(msgId);
      if (this.processedMsgIds.length > MAX_PROCESSED_MSG_IDS) {
        const oldest = this.processedMsgIds.shift();
        if (oldest) this.processedMsgSet.delete(oldest);
      }
    }

    const isGroup = body.chattype === "group";
    const senderUserId = body.from?.userid?.trim() ?? "";
    const chatId = isGroup ? (body.chatid?.trim() ?? "") : senderUserId;
    if (!chatId || !reqId) return;

    const rawText = extractWeComText(body);
    if (!rawText) return;
    const text = cleanGroupMention(rawText, isGroup);
    if (!text) return;

    const chatType: AuthorizedChat["type"] = isGroup ? "group" : "private";
    const chatTitle = isGroup ? `企微群 (${chatId.slice(-6)})` : `企微用户 (${senderUserId})`;

    // Enqueue per chat to preserve turn ordering
    const prev = this.chatQueues.get(chatId) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(() => this.processUserMessage(ws, { reqId, chatId, chatType, chatTitle, senderUserId, text }));
    this.chatQueues.set(chatId, next);
  }

  private async processUserMessage(
    ws: WeComWebSocketLike,
    msg: {
      reqId: string;
      chatId: string;
      chatType: AuthorizedChat["type"];
      chatTitle: string;
      senderUserId: string;
      text: string;
    },
  ): Promise<void> {
    const { reqId, chatId, chatType, chatTitle, senderUserId, text } = msg;
    const pairMatch = text.match(/^\/pair\s+(\d{6})$/i);
    if (pairMatch) {
      const code = pairMatch[1]!;
      const ok = this.options.consumePairingCode(code);
      if (!ok) {
        await this.replyStreamOnce(ws, reqId, "❌ 配对码无效或已过期，请在 MlioNix 桌面端重新生成 6 位配对码。");
        return;
      }
      this.options.authorizeChat({
        chatId,
        type: chatType,
        title: chatTitle,
        ...(senderUserId ? { pairedBy: senderUserId } : {}),
        pairedAt: new Date().toISOString(),
      });
      await this.replyStreamOnce(
        ws,
        reqId,
        `✅ 配对成功！当前${chatType === "group" ? "群聊" : "私聊"}已获得 MlioNix 智能体控制权限。\n\n直接发送指令即可操控浏览器，常用命令：\`/new\` 新会话、\`/stop\` 停止任务、\`/status\` 查看状态、\`/help\` 帮助。`,
      );
      return;
    }

    const config = this.options.getConfig();
    const authorized = config.authorizedChats.find((c) => c.chatId === chatId);
    if (!authorized) {
      await this.replyStreamOnce(
        ws,
        reqId,
        "🔒 当前对话尚未授权。\n\n请在 MlioNix 桌面端「智能体 → 远程Bot → 企业微信」点击「生成 6 位配对码」，然后在这里发送 `/pair 123456` 完成绑定。",
      );
      return;
    }

    const cmd = COMMAND_ALIASES[text.toLowerCase()] ?? COMMAND_ALIASES[text];
    if (cmd === "/help") {
      await this.replyStreamOnce(
        ws,
        reqId,
        [
          "**MlioNix 远程智能体可用指令**",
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
      await this.replyStreamOnce(ws, reqId, "🆕 已开启全新会话，接下来的消息将使用干净的上下文。");
      return;
    }

    if (cmd === "/stop") {
      const runningId = this.activeConversationByChat.get(chatId) ?? authorized.conversationId;
      if (runningId) {
        try { this.options.agent.stop(runningId); } catch {}
        this.activeConversationByChat.delete(chatId);
        await this.replyStreamOnce(ws, reqId, "⏹️ 已发送停止指令，正在中止当前任务。");
      } else {
        await this.replyStreamOnce(ws, reqId, "当前没有正在执行的任务。");
      }
      return;
    }

    if (cmd === "/status") {
      const settings = this.options.agent.settingsView();
      const activeId = this.activeConversationByChat.get(chatId);
      await this.replyStreamOnce(
        ws,
        reqId,
        [
          "**MlioNix 远程Bot 状态**",
          `- 平台：企业微信（长连接已在线）`,
          `- 模型：\`${settings.source === "own" ? (settings.model || "自有模型") : "MlioNix AI"}\``,
          `- 当前会话：\`${authorized.conversationId ?? "未开始"}\``,
          `- 任务状态：${activeId ? "运行中" : "空闲"}`,
        ].join("\n"),
      );
      return;
    }

    await this.runAgentTask(ws, reqId, authorized, text);
  }

  private async runAgentTask(
    ws: WeComWebSocketLike,
    reqId: string,
    authorized: AuthorizedChat,
    prompt: string,
  ): Promise<void> {
    const streamId = `s_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    const filesDir = this.options.agent.filesDir();
    const beforeFiles = snapshotFiles(filesDir);

    let lastSentContent = "⏳ 正在思考并执行任务…";
    let lastSentAt = Date.now();
    await this.sendStreamUpdate(ws, reqId, streamId, lastSentContent, false).catch(() => {});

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
      await this.sendStreamUpdate(ws, reqId, streamId, `❌ 启动智能体失败：${message}`, true).catch(() => {});
      return;
    }

    this.activeConversationByChat.set(authorized.chatId, conv.id);
    const pollMs = this.options.progressPollMs ?? 1_200;

    try {
      let current = conv;
      while (current.status === "running") {
        await sleep(pollMs);
        current = this.options.agent.get(conv.id);
        const progress = formatProgressMarkdown(current.messages.slice(startIndex));
        const now = Date.now();
        if (progress && progress !== lastSentContent && now - lastSentAt >= PROGRESS_EDIT_THROTTLE_MS) {
          lastSentContent = progress;
          lastSentAt = now;
          await this.sendStreamUpdate(ws, reqId, streamId, truncateUtf8(progress, WECOM_MAX_MARKDOWN_BYTES), false).catch(() => {});
        }
      }

      const finalText = extractFinalReply(current, current.messages.slice(startIndex));
      await this.sendStreamUpdate(ws, reqId, streamId, truncateUtf8(finalText, WECOM_MAX_MARKDOWN_BYTES), true).catch(() => {});

      const newImages = diffNewImages(filesDir, beforeFiles);
      const chatTypeNum = authorized.type === "private" ? 1 : 2;
      for (const imgPath of newImages) {
        try {
          const mediaId = await this.uploadImageOverWs(ws, imgPath);
          await this.sendProactiveImage(authorized.chatId, chatTypeNum, mediaId);
        } catch (err) {
          this.options.log?.(`[wecom] failed to send screenshot ${basename(imgPath)}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      await this.sendStreamUpdate(ws, reqId, streamId, `❌ 执行出错：${message}`, true).catch(() => {});
    } finally {
      if (this.activeConversationByChat.get(authorized.chatId) === conv.id) {
        this.activeConversationByChat.delete(authorized.chatId);
      }
    }
  }

  private async replyStreamOnce(ws: WeComWebSocketLike, reqId: string, content: string): Promise<void> {
    const streamId = `s_${randomUUID().replace(/-/g, "").slice(0, 20)}`;
    await this.sendStreamUpdate(ws, reqId, streamId, truncateUtf8(content, WECOM_MAX_MARKDOWN_BYTES), true);
  }

  private async sendStreamUpdate(
    ws: WeComWebSocketLike,
    reqId: string,
    streamId: string,
    content: string,
    finish: boolean,
  ): Promise<void> {
    const resp = await this.sendRequest(
      ws,
      "aibot_respond_msg",
      {
        msgtype: "stream",
        stream: {
          id: streamId,
          finish,
          content,
        },
      },
      reqId,
    );
    if ((resp.errcode ?? 0) !== 0) {
      throw new Error(`aibot_respond_msg 失败 (${resp.errcode}): ${resp.errmsg ?? ""}`);
    }
  }

  private async sendProactiveMarkdown(chatId: string, chatType: 1 | 2, content: string): Promise<void> {
    const ws = this.ws;
    if (!ws) throw new Error("企业微信 WebSocket 未连接");
    const resp = await this.sendRequest(ws, "aibot_send_msg", {
      chatid: chatId,
      chat_type: chatType,
      msgtype: "markdown",
      markdown: { content: truncateUtf8(content, WECOM_MAX_MARKDOWN_BYTES) },
    });
    if ((resp.errcode ?? 0) !== 0) {
      throw new Error(`企业微信主动发送消息失败 (${resp.errcode}): ${resp.errmsg ?? ""}`);
    }
  }

  private async sendProactiveImage(chatId: string, chatType: 1 | 2, mediaId: string): Promise<void> {
    const ws = this.ws;
    if (!ws) throw new Error("企业微信 WebSocket 未连接");
    const resp = await this.sendRequest(ws, "aibot_send_msg", {
      chatid: chatId,
      chat_type: chatType,
      msgtype: "image",
      image: { media_id: mediaId },
    });
    if ((resp.errcode ?? 0) !== 0) {
      throw new Error(`企业微信发送图片失败 (${resp.errcode}): ${resp.errmsg ?? ""}`);
    }
  }

  /**
   * Official 3-step chunked upload over WeCom WebSocket:
   * 1. aibot_upload_media_init -> body.upload_id
   * 2. aibot_upload_media_chunk (<= 512 KB raw per chunk) -> ACK has NO body, validate errcode === 0 only
   * 3. aibot_upload_media_finish -> body.media_id
   */
  private async uploadImageOverWs(ws: WeComWebSocketLike, filePath: string): Promise<string> {
    const data = readFileSync(filePath);
    if (data.byteLength === 0 || data.byteLength > WECOM_MAX_IMAGE_BYTES) {
      throw new Error(`图片大小超出限制 (${data.byteLength} bytes)`);
    }
    const totalChunks = Math.ceil(data.byteLength / WECOM_UPLOAD_CHUNK_BYTES);
    if (totalChunks > WECOM_MAX_CHUNKS) {
      throw new Error(`图片分片数超出限制 (${totalChunks})`);
    }
    const md5 = createHash("md5").update(data).digest("hex");
    const initResp = await this.sendRequest(ws, "aibot_upload_media_init", {
      type: "image",
      filename: basename(filePath),
      total_size: data.byteLength,
      total_chunks: totalChunks,
      md5,
    });
    if ((initResp.errcode ?? 0) !== 0) {
      throw new Error(`upload_media_init 失败 (${initResp.errcode}): ${initResp.errmsg ?? ""}`);
    }
    const uploadId = String(initResp.body?.upload_id ?? "");
    if (!uploadId) {
      throw new Error("upload_media_init 响应缺少 upload_id");
    }

    for (let i = 0; i < totalChunks; i++) {
      const start = i * WECOM_UPLOAD_CHUNK_BYTES;
      const slice = data.subarray(start, Math.min(start + WECOM_UPLOAD_CHUNK_BYTES, data.byteLength));
      const chunkResp = await this.sendRequest(ws, "aibot_upload_media_chunk", {
        upload_id: uploadId,
        chunk_index: i,
        base64_data: slice.toString("base64"),
      });
      // Official spec: chunk ACK has no `body` field; only check errcode === 0.
      if ((chunkResp.errcode ?? 0) !== 0) {
        throw new Error(`upload_media_chunk[${i}] 失败 (${chunkResp.errcode}): ${chunkResp.errmsg ?? ""}`);
      }
    }

    const finishResp = await this.sendRequest(ws, "aibot_upload_media_finish", {
      upload_id: uploadId,
    });
    if ((finishResp.errcode ?? 0) !== 0) {
      throw new Error(`upload_media_finish 失败 (${finishResp.errcode}): ${finishResp.errmsg ?? ""}`);
    }
    const mediaId = String(finishResp.body?.media_id ?? "");
    if (!mediaId) {
      throw new Error("upload_media_finish 响应缺少 media_id");
    }
    return mediaId;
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

export function extractWeComText(body: WeComMsgCallbackBody): string {
  if (body.msgtype === "text" && typeof body.text?.content === "string") {
    return body.text.content.trim();
  }
  if (body.msgtype === "mixed" && Array.isArray(body.mixed?.msg_item)) {
    const parts = body.mixed.msg_item
      .filter((item) => item.msgtype === "text" && typeof item.text?.content === "string")
      .map((item) => item.text!.content!.trim())
      .filter(Boolean);
    return parts.join(" ").trim();
  }
  return "";
}

function cleanGroupMention(text: string, isGroup: boolean): string {
  if (!isGroup) return text.trim();
  // WeCom group mentions appear as "@机器人名 指令内容"
  return text.replace(/^(?:@[^\s\u2005]+[\s\u2005]+)+/, "").trim();
}

function formatProgressMarkdown(turnMessages: AgentMessage[]): string {
  const completedIds = new Set(
    turnMessages.filter((m) => m.role === "tool" && m.tool_call_id).map((m) => m.tool_call_id!),
  );
  const steps: string[] = [];
  for (const msg of turnMessages) {
    if (msg.role === "assistant" && msg.tool_calls?.length) {
      for (const call of msg.tool_calls) {
        const label = TOOL_LABELS[call.function.name] ?? call.function.name;
        const icon = completedIds.has(call.id) ? "✅" : "🔄";
        steps.push(`${icon} ${label}`);
      }
    }
  }
  if (steps.length === 0) return "⏳ 正在思考并执行任务…";
  return `⏳ **执行进度**\n${steps.slice(-6).join("\n")}`;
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
        if (st.size > 0 && st.size <= WECOM_MAX_IMAGE_BYTES) {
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

function truncateUtf8(text: string, maxBytes: number): string {
  const buf = Buffer.from(text, "utf8");
  if (buf.byteLength <= maxBytes) return text;
  let end = maxBytes - 20;
  while (end > 0 && (buf[end]! & 0xc0) === 0x80) end--;
  return `${buf.subarray(0, end).toString("utf8")}\n\n…（内容过长已截断）`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
