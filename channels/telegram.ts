import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { basename, extname, join } from "node:path";
import type { AgentConversation, AgentMessage, AgentRunner } from "../agent-runner.ts";
import type {
  AuthorizedChat,
  ChannelAdapter,
  ChannelRuntimeState,
  TelegramChannelConfig,
} from "./types.ts";

const TELEGRAM_API_BASE = "https://api.telegram.org";
const TELEGRAM_TEXT_LIMIT = 4000;
const POLL_TIMEOUT_SEC = 25;
const MAX_BACKOFF_MS = 30_000;
const PROGRESS_MIN_EDIT_MS = 1200;
const MAX_SCREENSHOTS = 4;
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);

export interface TelegramUser {
  id: number;
  is_bot?: boolean;
  first_name?: string;
  last_name?: string;
  username?: string;
}

export interface TelegramChat {
  id: number;
  type: "private" | "group" | "supergroup" | "channel";
  title?: string;
  username?: string;
  first_name?: string;
  last_name?: string;
}

export interface TelegramMessage {
  message_id: number;
  from?: TelegramUser;
  chat: TelegramChat;
  text?: string;
  caption?: string;
  reply_to_message?: {
    message_id: number;
    from?: TelegramUser;
  };
}

export interface TelegramUpdate {
  update_id: number;
  message?: TelegramMessage;
}

export interface TelegramAdapterHost {
  agent: Pick<AgentRunner, "start" | "send" | "get" | "stop" | "settingsView" | "filesDir">;
  getConfig(): TelegramChannelConfig;
  authorizeChat(chat: AuthorizedChat): void;
  updateChatConversation(chatId: string, conversationId: string | undefined): void;
  consumePairingCode(code: string): boolean;
  log?: (message: string) => void;
  fetchImpl?: typeof fetch;
  apiBase?: string;
  pollIntervalMs?: number;
  progressPollMs?: number;
}

export interface TelegramStatusSnapshot {
  state: ChannelRuntimeState;
  botUsername?: string;
  botName?: string;
  lastError?: string;
}

export class TelegramChannelAdapter implements ChannelAdapter {
  readonly kind = "telegram" as const;

  private state: ChannelRuntimeState = "stopped";
  private botId?: number;
  private botUsername?: string;
  private botName?: string;
  private lastError?: string;
  private abortController?: AbortController;
  private loopPromise?: Promise<void>;
  private offset = 0;
  private readonly chatQueues = new Map<string, Promise<void>>();
  private readonly fetchImpl: typeof fetch;
  private readonly apiBase: string;
  private readonly pollIntervalMs: number;
  private readonly progressPollMs: number;

  constructor(private readonly host: TelegramAdapterHost) {
    this.fetchImpl = host.fetchImpl ?? fetch;
    this.apiBase = (host.apiBase ?? TELEGRAM_API_BASE).replace(/\/+$/, "");
    this.pollIntervalMs = host.pollIntervalMs ?? 500;
    this.progressPollMs = host.progressPollMs ?? 1200;
  }

  status(): TelegramStatusSnapshot {
    return {
      state: this.state,
      ...(this.botUsername ? { botUsername: this.botUsername } : {}),
      ...(this.botName ? { botName: this.botName } : {}),
      ...(this.lastError ? { lastError: this.lastError } : {}),
    };
  }

  async start(): Promise<void> {
    await this.stop();
    const config = this.host.getConfig();
    if (!config.enabled || !config.botToken) {
      this.state = "stopped";
      this.lastError = undefined;
      return;
    }

    const controller = new AbortController();
    this.abortController = controller;
    this.state = "connecting";
    this.lastError = undefined;

    try {
      const me = await this.callApi<TelegramUser>("getMe", {}, controller.signal);
      if (controller.signal.aborted) return;
      this.botId = me.id;
      this.botUsername = me.username;
      this.botName = [me.first_name, me.last_name].filter(Boolean).join(" ") || me.username || "Telegram Bot";
      this.state = "running";
      this.host.log?.(`[channels:telegram] connected as @${this.botUsername ?? this.botName}`);
    } catch (error) {
      if (controller.signal.aborted) return;
      this.state = "error";
      this.lastError = sanitizeTelegramError(error, config.botToken);
      this.host.log?.(`[channels:telegram] failed to connect: ${this.lastError}`);
      // Still keep background retry loop alive so recovery after network/proxy restore is automatic.
    }

    this.loopPromise = this.pollLoop(controller.signal).finally(() => {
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
    if (controller) controller.abort();
    if (loop) {
      try {
        await loop;
      } catch {}
    }
    this.state = "stopped";
    this.lastError = undefined;
  }

  async sendTestMessage(chatId: string, text: string): Promise<void> {
    const config = this.host.getConfig();
    if (!config.botToken) throw new Error("Telegram bot token is not configured");
    await this.sendMessage(chatId, text);
  }

  /** Exposed for unit testing and direct update injection. */
  async handleUpdate(update: TelegramUpdate): Promise<void> {
    if (update.update_id >= this.offset) {
      this.offset = update.update_id + 1;
    }
    const msg = update.message;
    if (!msg || msg.from?.is_bot) return;
    if (msg.chat.type === "channel") return;

    const rawText = (msg.text ?? msg.caption ?? "").trim();
    if (!rawText) return;

    const chatId = String(msg.chat.id);
    const isGroup = msg.chat.type === "group" || msg.chat.type === "supergroup";

    // Pairing command works before authorization in both private and group chats.
    const pairCode = extractPairCode(rawText, this.botUsername);
    if (pairCode !== null) {
      await this.handlePairCommand(msg, pairCode);
      return;
    }

    const authorized = this.findAuthorizedChat(chatId);
    if (!authorized) {
      if (!isGroup) {
        await this.safeSendMessage(
          chatId,
          "此聊天尚未授权连接 MlioNix 智能体。\n请先在 MlioNix 桌面端「智能体 → 远程Bot」生成 6 位配对码，然后在这里发送：\n/pair 配对码",
        );
      }
      return;
    }

    // In group chats, only respond when explicitly mentioned, replied to, or addressed via /command@bot.
    const parsedPrompt = isGroup ? extractGroupPrompt(msg, this.botUsername, this.botId) : rawText;
    if (parsedPrompt === null) return;

    const command = extractSlashCommand(parsedPrompt, this.botUsername);
    if (command === "start" || command === "help") {
      await this.safeSendMessage(
        chatId,
        [
          "MlioNix 智能体已连接。直接发送指令即可操控浏览器环境。",
          isGroup ? `群聊中请 @${this.botUsername ?? "机器人"} 后输入指令。` : "",
          "常用命令：",
          "/new - 开启新会话（清空当前上下文）",
          "/stop - 停止当前正在执行的任务",
          "/status - 查看当前会话与模型状态",
        ].filter(Boolean).join("\n"),
      );
      return;
    }

    if (command === "new") {
      this.host.updateChatConversation(chatId, undefined);
      await this.safeSendMessage(chatId, "已开启新会话，下一条消息将使用全新的上下文。");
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

    const prompt = parsedPrompt.trim();
    if (!prompt) return;

    // Serialize per-chat execution so rapid messages do not collide on the same conversation.
    const prev = this.chatQueues.get(chatId) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(() => this.runAgentTurn(chatId, prompt, msg.message_id));
    this.chatQueues.set(chatId, next);
    await next;
  }

  private async handlePairCommand(msg: TelegramMessage, code: string): Promise<void> {
    const chatId = String(msg.chat.id);
    if (!/^\d{6}$/.test(code)) {
      await this.safeSendMessage(chatId, "配对码格式不正确，请发送 6 位数字配对码，例如：/pair 123456");
      return;
    }
    if (!this.host.consumePairingCode(code)) {
      await this.safeSendMessage(chatId, "配对码无效或已过期，请在 MlioNix 桌面端重新生成。");
      return;
    }
    const chatType = msg.chat.type === "private" ? "private" : msg.chat.type === "supergroup" ? "supergroup" : "group";
    const title = msg.chat.title
      || [msg.chat.first_name, msg.chat.last_name].filter(Boolean).join(" ")
      || msg.chat.username
      || `Chat ${chatId}`;
    const pairedBy = msg.from
      ? ([msg.from.first_name, msg.from.last_name].filter(Boolean).join(" ") || msg.from.username || String(msg.from.id))
      : undefined;

    this.host.authorizeChat({
      chatId,
      type: chatType,
      title,
      ...(msg.chat.username ? { username: msg.chat.username } : {}),
      pairedAt: new Date().toISOString(),
      ...(pairedBy ? { pairedBy } : {}),
    });

    const scopeNote = chatType === "private"
      ? "现在可以直接在这里发消息遥控 MlioNix 智能体。"
      : `该群已授权，群内成员 @${this.botUsername ?? "机器人"} 即可遥控 MlioNix 智能体。`;
    await this.safeSendMessage(chatId, `配对成功！${scopeNote}`);
  }

  private async handleStopCommand(chatId: string): Promise<void> {
    const chat = this.findAuthorizedChat(chatId);
    if (!chat?.conversationId) {
      await this.safeSendMessage(chatId, "当前没有正在运行的任务。");
      return;
    }
    try {
      await this.host.agent.stop(chat.conversationId);
      await this.safeSendMessage(chatId, "已发送停止指令。");
    } catch (error) {
      await this.safeSendMessage(chatId, `停止失败：${error instanceof Error ? error.message : String(error)}`);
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
    await this.safeSendMessage(chatId, `当前模型：${modelLabel}\n会话状态：${convStatus}`);
  }

  private async runAgentTurn(chatId: string, prompt: string, replyToMessageId?: number): Promise<void> {
    const chat = this.findAuthorizedChat(chatId);
    if (!chat) return;

    const filesDir = this.host.agent.filesDir();
    const beforeImages = snapshotImageFiles(filesDir);

    let progressMsgId: number | undefined;
    try {
      const sent = await this.sendMessage(chatId, "⏳ 正在思考…", replyToMessageId);
      progressMsgId = sent.message_id;
    } catch (error) {
      this.host.log?.(`[channels:telegram] failed to send progress placeholder: ${error instanceof Error ? error.message : String(error)}`);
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
      if (progressMsgId) {
        await this.safeEditMessage(chatId, progressMsgId, `❌ 启动任务失败：${msg}`);
      } else {
        await this.safeSendMessage(chatId, `❌ 启动任务失败：${msg}`);
      }
      return;
    }

    let lastProgressText = "⏳ 正在思考…";
    let lastEditAt = Date.now();

    while (conversation.status === "running") {
      await sleep(this.progressPollMs, this.abortController?.signal);
      if (this.abortController?.signal.aborted) return;
      try {
        conversation = this.host.agent.get(conversation.id);
      } catch {
        break;
      }
      const nextProgress = formatProgressSummary(conversation.messages.slice(baselineMessageCount));
      if (progressMsgId && nextProgress !== lastProgressText && Date.now() - lastEditAt >= PROGRESS_MIN_EDIT_MS) {
        lastProgressText = nextProgress;
        lastEditAt = Date.now();
        await this.safeEditMessage(chatId, progressMsgId, nextProgress);
      }
    }

    const turnMessages = conversation.messages.slice(baselineMessageCount);
    const stepCount = countToolCalls(turnMessages);
    if (progressMsgId) {
      const summaryHeader = conversation.status === "error"
        ? `❌ 执行出错${stepCount ? `（已执行 ${stepCount} 步）` : ""}`
        : conversation.status === "paused" && conversation.pauseReason === "credits"
          ? "⚠️ MlioNix AI 额度不足，任务已暂停"
          : `✅ 执行完成${stepCount ? `（共 ${stepCount} 步）` : ""}`;
      await this.safeEditMessage(chatId, progressMsgId, summaryHeader);
    }

    const finalText = extractFinalReply(conversation, turnMessages);
    for (const chunk of splitTelegramText(finalText, TELEGRAM_TEXT_LIMIT)) {
      await this.safeSendMessage(chatId, chunk);
    }

    // Detect and upload any screenshots newly created/modified during this turn.
    const newImages = findNewImageFiles(filesDir, beforeImages).slice(0, MAX_SCREENSHOTS);
    for (const imgPath of newImages) {
      try {
        await this.sendPhoto(chatId, imgPath, basename(imgPath));
      } catch (error) {
        this.host.log?.(`[channels:telegram] failed to upload photo ${imgPath}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
  }

  private findAuthorizedChat(chatId: string): AuthorizedChat | undefined {
    return this.host.getConfig().authorizedChats.find((item) => item.chatId === chatId);
  }

  private async pollLoop(signal: AbortSignal): Promise<void> {
    let backoffMs = 2000;
    while (!signal.aborted) {
      try {
        if (!this.botUsername) {
          const me = await this.callApi<TelegramUser>("getMe", {}, signal);
          if (signal.aborted) return;
          this.botId = me.id;
          this.botUsername = me.username;
          this.botName = [me.first_name, me.last_name].filter(Boolean).join(" ") || me.username || "Telegram Bot";
        }

        const updates = await this.callApi<TelegramUpdate[]>(
          "getUpdates",
          {
            offset: this.offset,
            timeout: POLL_TIMEOUT_SEC,
            allowed_updates: ["message"],
          },
          signal,
        );
        if (signal.aborted) return;

        if (this.state !== "running") {
          this.state = "running";
          this.lastError = undefined;
          this.host.log?.(`[channels:telegram] reconnected as @${this.botUsername ?? this.botName}`);
        }
        backoffMs = 2000;

        for (const update of updates) {
          if (update.update_id >= this.offset) {
            this.offset = update.update_id + 1;
          }
          // Process updates asynchronously so long agent runs don't block other chats or /stop.
          void this.handleUpdate(update).catch((error) => {
            this.host.log?.(`[channels:telegram] update handler error: ${error instanceof Error ? error.message : String(error)}`);
          });
        }

        if (updates.length === 0 && this.pollIntervalMs > 0) {
          await sleep(this.pollIntervalMs, signal);
        }
      } catch (error) {
        if (signal.aborted) return;
        const token = this.host.getConfig().botToken;
        this.state = "error";
        this.lastError = sanitizeTelegramError(error, token);
        this.host.log?.(`[channels:telegram] polling error: ${this.lastError}; retrying in ${backoffMs}ms`);
        await sleep(backoffMs, signal);
        backoffMs = Math.min(backoffMs * 2, MAX_BACKOFF_MS);
      }
    }
  }

  private async sendMessage(chatId: string, text: string, replyToMessageId?: number): Promise<{ message_id: number }> {
    return this.callApi<{ message_id: number }>("sendMessage", {
      chat_id: chatId,
      text,
      ...(replyToMessageId ? { reply_to_message_id: replyToMessageId } : {}),
    });
  }

  private async safeSendMessage(chatId: string, text: string): Promise<void> {
    try {
      await this.sendMessage(chatId, text);
    } catch (error) {
      this.host.log?.(`[channels:telegram] sendMessage failed: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  private async safeEditMessage(chatId: string, messageId: number, text: string): Promise<void> {
    try {
      await this.callApi("editMessageText", {
        chat_id: chatId,
        message_id: messageId,
        text,
      });
    } catch {
      // Telegram returns 400 if text is identical or message was deleted; safe to ignore.
    }
  }

  private async sendPhoto(chatId: string, filePath: string, caption?: string): Promise<void> {
    const config = this.host.getConfig();
    if (!config.botToken) throw new Error("Telegram bot token is not configured");
    const data = readFileSync(filePath);
    const form = new FormData();
    form.append("chat_id", chatId);
    if (caption) form.append("caption", caption.slice(0, 200));
    const ext = extname(filePath).toLowerCase();
    const mime = ext === ".png" ? "image/png" : ext === ".webp" ? "image/webp" : "image/jpeg";
    form.append("photo", new Blob([data], { type: mime }), basename(filePath));

    const url = `${this.apiBase}/bot${config.botToken}/sendPhoto`;
    const init: RequestInit & { proxy?: string } = {
      method: "POST",
      body: form,
      ...(config.proxyUrl ? { proxy: config.proxyUrl } : {}),
    };
    const response = await this.fetchImpl(url, init);
    const body = (await response.json().catch(() => ({}))) as { ok?: boolean; description?: string };
    if (!response.ok || body.ok !== true) {
      throw new Error(body.description || `HTTP ${response.status}`);
    }
  }

  private async callApi<T>(method: string, payload: Record<string, unknown>, signal?: AbortSignal): Promise<T> {
    const config = this.host.getConfig();
    if (!config.botToken) throw new Error("Telegram bot token is not configured");
    const url = `${this.apiBase}/bot${config.botToken}/${method}`;
    const init: RequestInit & { proxy?: string } = {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
      ...(signal ? { signal } : {}),
      ...(config.proxyUrl ? { proxy: config.proxyUrl } : {}),
    };
    const response = await this.fetchImpl(url, init);
    const body = (await response.json().catch(() => ({}))) as { ok?: boolean; result?: T; description?: string };
    if (!response.ok || body.ok !== true) {
      throw new Error(body.description || `HTTP ${response.status}`);
    }
    return body.result as T;
  }
}

export function extractPairCode(text: string, botUsername?: string): string | null {
  const match = text.match(/^\/pair(?:@([a-zA-Z0-9_]+))?(?:\s+(.+))?$/i);
  if (!match) return null;
  const targetBot = match[1];
  if (targetBot && botUsername && targetBot.toLowerCase() !== botUsername.toLowerCase()) {
    return null;
  }
  return (match[2] ?? "").trim();
}

export function extractSlashCommand(text: string, botUsername?: string): string | null {
  const match = text.match(/^\/([a-zA-Z0-9_]+)(?:@([a-zA-Z0-9_]+))?(?:\s|$)/);
  if (!match) return null;
  const targetBot = match[2];
  if (targetBot && botUsername && targetBot.toLowerCase() !== botUsername.toLowerCase()) {
    return null;
  }
  return match[1]!.toLowerCase();
}

export function extractGroupPrompt(msg: TelegramMessage, botUsername?: string, botId?: number): string | null {
  const raw = (msg.text ?? msg.caption ?? "").trim();
  if (!raw) return null;

  if (botUsername) {
    const mentionRegex = new RegExp(`@${escapeRegExp(botUsername)}\\b`, "i");
    if (mentionRegex.test(raw)) {
      return raw.replace(new RegExp(`@${escapeRegExp(botUsername)}\\b`, "ig"), "").trim();
    }
    const cmdMention = new RegExp(`^/([a-zA-Z0-9_]+)@${escapeRegExp(botUsername)}(?:\\s|$)`, "i");
    if (cmdMention.test(raw)) {
      return raw;
    }
  }

  if (botId && msg.reply_to_message?.from?.id === botId) {
    return raw;
  }

  return null;
}

export function splitTelegramText(text: string, limit = TELEGRAM_TEXT_LIMIT): string[] {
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

export function formatProgressSummary(turnMessages: AgentMessage[]): string {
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
  if (!steps.length) return "⏳ 正在思考…";
  const doneCount = steps.filter((s) => s.done).length;
  const recent = steps.slice(-4).map((s) => `${s.done ? "✓" : "▸"} ${s.name}`);
  return `⏳ 执行中（已完成 ${doneCount}/${steps.length} 步）\n${recent.join("\n")}`;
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

function sanitizeTelegramError(error: unknown, botToken?: string): string {
  let msg = error instanceof Error ? error.message : String(error);
  if (botToken) {
    msg = msg.split(botToken).join("***");
  }
  return msg;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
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
