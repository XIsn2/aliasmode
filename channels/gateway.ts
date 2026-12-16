import { randomInt, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AgentError, type AgentRunner } from "../agent-runner.ts";
import { DingTalkChannelAdapter, type DingTalkWebSocketLike } from "./dingtalk.ts";
import { FeishuChannelAdapter, type FeishuWebSocketLike } from "./feishu.ts";
import { TelegramChannelAdapter } from "./telegram.ts";
import type {
  AuthorizedChat,
  ChannelKind,
  ChannelsSnapshot,
  DingTalkChannelConfig,
  DingTalkChannelInput,
  DingTalkChannelView,
  FeishuChannelConfig,
  FeishuChannelInput,
  FeishuChannelView,
  PairingCodeView,
  TelegramChannelConfig,
  TelegramChannelInput,
  TelegramChannelView,
  WeComChannelConfig,
  WeComChannelInput,
  WeComChannelView,
} from "./types.ts";
import { WeComChannelAdapter, type WeComWebSocketLike } from "./wecom.ts";

const PAIRING_TTL_MS = 10 * 60_000;
const VALID_PROXY_PROTOCOL = /^(https?|socks5h?):\/\//i;
const VALID_WS_PROTOCOL = /^wss?:\/\//i;

interface StoredChannelsFile {
  telegram: TelegramChannelConfig;
  feishu: FeishuChannelConfig;
  wecom: WeComChannelConfig;
  dingtalk: DingTalkChannelConfig;
}

interface ActivePairing {
  code: string;
  expiresAtMs: number;
}

export interface ChannelGatewayOptions {
  root: string;
  agent: Pick<AgentRunner, "start" | "send" | "get" | "stop" | "settingsView" | "filesDir">;
  log?: (message: string) => void;
  fetchImpl?: typeof fetch;
  createFeishuWebSocket?: (url: string) => FeishuWebSocketLike;
  createWeComWebSocket?: (url: string) => WeComWebSocketLike;
  createDingTalkWebSocket?: (url: string) => DingTalkWebSocketLike;
  apiBase?: string;
  feishuApiBase?: string;
  wecomWsUrl?: string;
  dingtalkApiBase?: string;
  dingtalkOapiBase?: string;
  pollIntervalMs?: number;
  progressPollMs?: number;
}

export class ChannelGateway {
  readonly telegram: TelegramChannelAdapter;
  readonly feishu: FeishuChannelAdapter;
  readonly wecom: WeComChannelAdapter;
  readonly dingtalk: DingTalkChannelAdapter;
  private activePairings: Partial<Record<ChannelKind, ActivePairing>> = {};

  constructor(private readonly options: ChannelGatewayOptions) {
    this.telegram = new TelegramChannelAdapter({
      agent: options.agent,
      getConfig: () => this.readConfig().telegram,
      authorizeChat: (chat) => this.upsertAuthorizedChat("telegram", chat),
      updateChatConversation: (chatId, conversationId) => this.setChatConversation("telegram", chatId, conversationId),
      consumePairingCode: (code) => this.consumePairingCode("telegram", code),
      log: options.log,
      fetchImpl: options.fetchImpl,
      apiBase: options.apiBase,
      pollIntervalMs: options.pollIntervalMs,
      progressPollMs: options.progressPollMs,
    });
    this.feishu = new FeishuChannelAdapter({
      agent: options.agent,
      getConfig: () => this.readConfig().feishu,
      authorizeChat: (chat) => this.upsertAuthorizedChat("feishu", chat),
      updateChatConversation: (chatId, conversationId) => this.setChatConversation("feishu", chatId, conversationId),
      consumePairingCode: (code) => this.consumePairingCode("feishu", code),
      log: options.log,
      fetchImpl: options.fetchImpl,
      createWebSocket: options.createFeishuWebSocket,
      apiBaseOverride: options.feishuApiBase,
      progressPollMs: options.progressPollMs,
    });
    this.wecom = new WeComChannelAdapter({
      agent: options.agent,
      getConfig: () => this.readConfig().wecom,
      authorizeChat: (chat) => this.upsertAuthorizedChat("wecom", chat),
      updateChatConversation: (chatId, conversationId) => this.setChatConversation("wecom", chatId, conversationId),
      consumePairingCode: (code) => this.consumePairingCode("wecom", code),
      log: options.log,
      createWebSocket: options.createWeComWebSocket,
      wsUrlOverride: options.wecomWsUrl,
      progressPollMs: options.progressPollMs,
    });
    this.dingtalk = new DingTalkChannelAdapter({
      agent: options.agent,
      getConfig: () => this.readConfig().dingtalk,
      authorizeChat: (chat) => this.upsertAuthorizedChat("dingtalk", chat),
      updateChatConversation: (chatId, conversationId) => this.setChatConversation("dingtalk", chatId, conversationId),
      consumePairingCode: (code) => this.consumePairingCode("dingtalk", code),
      log: options.log,
      fetchImpl: options.fetchImpl,
      createWebSocket: options.createDingTalkWebSocket,
      apiBaseOverride: options.dingtalkApiBase,
      oapiBaseOverride: options.dingtalkOapiBase,
      progressPollMs: options.progressPollMs,
    });
  }

  private configPath(): string {
    return join(this.options.root, "agent", "channels.json");
  }

  private readConfig(): StoredChannelsFile {
    try {
      const raw = JSON.parse(readFileSync(this.configPath(), "utf8")) as Partial<StoredChannelsFile>;
      const tg = raw.telegram ?? ({} as Partial<TelegramChannelConfig>);
      const fsCfg = raw.feishu ?? ({} as Partial<FeishuChannelConfig>);
      const wc = raw.wecom ?? ({} as Partial<WeComChannelConfig>);
      const dt = raw.dingtalk ?? ({} as Partial<DingTalkChannelConfig>);
      return {
        telegram: {
          enabled: tg.enabled === true,
          ...(typeof tg.botToken === "string" && tg.botToken.trim() ? { botToken: tg.botToken.trim() } : {}),
          ...(typeof tg.proxyUrl === "string" && tg.proxyUrl.trim() ? { proxyUrl: tg.proxyUrl.trim() } : {}),
          authorizedChats: Array.isArray(tg.authorizedChats) ? tg.authorizedChats.filter(isValidAuthorizedChat) : [],
        },
        feishu: {
          enabled: fsCfg.enabled === true,
          domain: fsCfg.domain === "lark" ? "lark" : "feishu",
          ...(typeof fsCfg.appId === "string" && fsCfg.appId.trim() ? { appId: fsCfg.appId.trim() } : {}),
          ...(typeof fsCfg.appSecret === "string" && fsCfg.appSecret.trim() ? { appSecret: fsCfg.appSecret.trim() } : {}),
          authorizedChats: Array.isArray(fsCfg.authorizedChats) ? fsCfg.authorizedChats.filter(isValidAuthorizedChat) : [],
        },
        wecom: {
          enabled: wc.enabled === true,
          ...(typeof wc.botId === "string" && wc.botId.trim() ? { botId: wc.botId.trim() } : {}),
          ...(typeof wc.secret === "string" && wc.secret.trim() ? { secret: wc.secret.trim() } : {}),
          ...(typeof wc.wsUrl === "string" && wc.wsUrl.trim() ? { wsUrl: wc.wsUrl.trim() } : {}),
          authorizedChats: Array.isArray(wc.authorizedChats) ? wc.authorizedChats.filter(isValidAuthorizedChat) : [],
        },
        dingtalk: {
          enabled: dt.enabled === true,
          ...(typeof dt.clientId === "string" && dt.clientId.trim() ? { clientId: dt.clientId.trim() } : {}),
          ...(typeof dt.clientSecret === "string" && dt.clientSecret.trim() ? { clientSecret: dt.clientSecret.trim() } : {}),
          authorizedChats: Array.isArray(dt.authorizedChats) ? dt.authorizedChats.filter(isValidAuthorizedChat) : [],
        },
      };
    } catch {
      return {
        telegram: { enabled: false, authorizedChats: [] },
        feishu: { enabled: false, domain: "feishu", authorizedChats: [] },
        wecom: { enabled: false, authorizedChats: [] },
        dingtalk: { enabled: false, authorizedChats: [] },
      };
    }
  }

  private writeConfig(next: StoredChannelsFile): void {
    const path = this.configPath();
    mkdirSync(dirname(path), { recursive: true });
    const temp = `${path}.${randomUUID().slice(0, 8)}.tmp`;
    writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
    renameSync(temp, path);
  }

  async start(): Promise<void> {
    const config = this.readConfig();
    const starts: Promise<void>[] = [];
    if (config.telegram.enabled && config.telegram.botToken) {
      starts.push(this.telegram.start());
    }
    if (config.feishu.enabled && config.feishu.appId && config.feishu.appSecret) {
      starts.push(this.feishu.start());
    }
    if (config.wecom.enabled && config.wecom.botId && config.wecom.secret) {
      starts.push(this.wecom.start());
    }
    if (config.dingtalk.enabled && config.dingtalk.clientId && config.dingtalk.clientSecret) {
      starts.push(this.dingtalk.start());
    }
    await Promise.all(starts);
  }

  async shutdown(): Promise<void> {
    await Promise.all([
      this.telegram.stop(),
      this.feishu.stop(),
      this.wecom.stop(),
      this.dingtalk.stop(),
    ]);
  }

  snapshot(): ChannelsSnapshot {
    return {
      telegram: this.telegramView(),
      feishu: this.feishuView(),
      wecom: this.wecomView(),
      dingtalk: this.dingtalkView(),
    };
  }

  telegramView(): TelegramChannelView {
    const config = this.readConfig().telegram;
    const runtime = this.telegram.status();
    const pairing = this.activePairingView("telegram");
    return {
      enabled: config.enabled,
      hasToken: !!config.botToken,
      tokenHint: maskSecret(config.botToken),
      proxyUrl: config.proxyUrl ?? "",
      state: runtime.state,
      ...(runtime.botUsername ? { botUsername: runtime.botUsername } : {}),
      ...(runtime.botName ? { botName: runtime.botName } : {}),
      ...(runtime.lastError ? { lastError: runtime.lastError } : {}),
      ...(pairing ? { activePairing: pairing } : {}),
      authorizedChats: config.authorizedChats,
    };
  }

  feishuView(): FeishuChannelView {
    const config = this.readConfig().feishu;
    const runtime = this.feishu.status();
    const pairing = this.activePairingView("feishu");
    return {
      enabled: config.enabled,
      domain: config.domain,
      appId: config.appId ?? "",
      hasSecret: !!config.appSecret,
      secretHint: maskSecret(config.appSecret),
      state: runtime.state,
      ...(runtime.botName ? { botName: runtime.botName } : {}),
      ...(runtime.botOpenId ? { botOpenId: runtime.botOpenId } : {}),
      ...(runtime.lastError ? { lastError: runtime.lastError } : {}),
      ...(pairing ? { activePairing: pairing } : {}),
      authorizedChats: config.authorizedChats,
    };
  }

  wecomView(): WeComChannelView {
    const config = this.readConfig().wecom;
    const runtime = this.wecom.status();
    const pairing = this.activePairingView("wecom");
    return {
      enabled: config.enabled,
      botId: config.botId ?? "",
      hasSecret: !!config.secret,
      secretHint: maskSecret(config.secret),
      wsUrl: config.wsUrl ?? "",
      state: runtime.state,
      ...(runtime.lastError ? { lastError: runtime.lastError } : {}),
      ...(pairing ? { activePairing: pairing } : {}),
      authorizedChats: config.authorizedChats,
    };
  }

  dingtalkView(): DingTalkChannelView {
    const config = this.readConfig().dingtalk;
    const runtime = this.dingtalk.status();
    const pairing = this.activePairingView("dingtalk");
    return {
      enabled: config.enabled,
      clientId: config.clientId ?? "",
      hasSecret: !!config.clientSecret,
      secretHint: maskSecret(config.clientSecret),
      state: runtime.state,
      ...(runtime.robotCode ? { robotCode: runtime.robotCode } : {}),
      ...(runtime.lastError ? { lastError: runtime.lastError } : {}),
      ...(pairing ? { activePairing: pairing } : {}),
      authorizedChats: config.authorizedChats,
    };
  }

  async saveTelegramConfig(rawInput: unknown): Promise<TelegramChannelView> {
    const input = (rawInput ?? {}) as TelegramChannelInput;
    const current = this.readConfig();
    const prev = current.telegram;

    const enabled = typeof input.enabled === "boolean" ? input.enabled : prev.enabled;
    const botToken = typeof input.botToken === "string" ? input.botToken.trim() : prev.botToken;
    const proxyUrl = typeof input.proxyUrl === "string" ? input.proxyUrl.trim() : prev.proxyUrl;

    if (proxyUrl && !VALID_PROXY_PROTOCOL.test(proxyUrl)) {
      throw new AgentError("Proxy URL must start with http://, https://, socks5://, or socks5h://");
    }
    if (enabled && !botToken) {
      throw new AgentError("Enter a Telegram Bot Token before enabling the channel");
    }

    const next: StoredChannelsFile = {
      ...current,
      telegram: {
        enabled,
        ...(botToken ? { botToken } : {}),
        ...(proxyUrl ? { proxyUrl } : {}),
        authorizedChats: prev.authorizedChats,
      },
    };
    this.writeConfig(next);

    if (next.telegram.enabled && next.telegram.botToken) {
      await this.telegram.start();
    } else {
      await this.telegram.stop();
    }
    return this.telegramView();
  }

  async saveFeishuConfig(rawInput: unknown): Promise<FeishuChannelView> {
    const input = (rawInput ?? {}) as FeishuChannelInput;
    const current = this.readConfig();
    const prev = current.feishu;

    const enabled = typeof input.enabled === "boolean" ? input.enabled : prev.enabled;
    const domain = input.domain === "lark" ? "lark" : input.domain === "feishu" ? "feishu" : prev.domain;
    const appId = typeof input.appId === "string" ? input.appId.trim() : prev.appId;
    const appSecret = typeof input.appSecret === "string" ? input.appSecret.trim() : prev.appSecret;

    if (enabled && (!appId || !appSecret)) {
      throw new AgentError("Enter both Feishu App ID and App Secret before enabling the channel");
    }

    const next: StoredChannelsFile = {
      ...current,
      feishu: {
        enabled,
        domain,
        ...(appId ? { appId } : {}),
        ...(appSecret ? { appSecret } : {}),
        authorizedChats: prev.authorizedChats,
      },
    };
    this.writeConfig(next);

    if (next.feishu.enabled && next.feishu.appId && next.feishu.appSecret) {
      await this.feishu.start();
    } else {
      await this.feishu.stop();
    }
    return this.feishuView();
  }

  async saveWeComConfig(rawInput: unknown): Promise<WeComChannelView> {
    const input = (rawInput ?? {}) as WeComChannelInput;
    const current = this.readConfig();
    const prev = current.wecom;

    const enabled = typeof input.enabled === "boolean" ? input.enabled : prev.enabled;
    const botId = typeof input.botId === "string" ? input.botId.trim() : prev.botId;
    const secret = typeof input.secret === "string" ? input.secret.trim() : prev.secret;
    const wsUrl = typeof input.wsUrl === "string" ? input.wsUrl.trim() : prev.wsUrl;

    if (wsUrl && !VALID_WS_PROTOCOL.test(wsUrl)) {
      throw new AgentError("企业微信自定义长连接地址必须以 wss:// 或 ws:// 开头");
    }
    if (enabled && (!botId || !secret)) {
      throw new AgentError("启用企业微信通道前请先填写 BotID 和 Secret");
    }

    const next: StoredChannelsFile = {
      ...current,
      wecom: {
        enabled,
        ...(botId ? { botId } : {}),
        ...(secret ? { secret } : {}),
        ...(wsUrl ? { wsUrl } : {}),
        authorizedChats: prev.authorizedChats,
      },
    };
    this.writeConfig(next);

    if (next.wecom.enabled && next.wecom.botId && next.wecom.secret) {
      await this.wecom.start();
    } else {
      await this.wecom.stop();
    }
    return this.wecomView();
  }

  async saveDingTalkConfig(rawInput: unknown): Promise<DingTalkChannelView> {
    const input = (rawInput ?? {}) as DingTalkChannelInput;
    const current = this.readConfig();
    const prev = current.dingtalk;

    const enabled = typeof input.enabled === "boolean" ? input.enabled : prev.enabled;
    const clientId = typeof input.clientId === "string" ? input.clientId.trim() : prev.clientId;
    const clientSecret = typeof input.clientSecret === "string" ? input.clientSecret.trim() : prev.clientSecret;

    if (enabled && (!clientId || !clientSecret)) {
      throw new AgentError("启用钉钉通道前请先填写 Client ID (AppKey) 和 Client Secret (AppSecret)");
    }

    const next: StoredChannelsFile = {
      ...current,
      dingtalk: {
        enabled,
        ...(clientId ? { clientId } : {}),
        ...(clientSecret ? { clientSecret } : {}),
        authorizedChats: prev.authorizedChats,
      },
    };
    this.writeConfig(next);

    if (next.dingtalk.enabled && next.dingtalk.clientId && next.dingtalk.clientSecret) {
      await this.dingtalk.start();
    } else {
      await this.dingtalk.stop();
    }
    return this.dingtalkView();
  }

  createTelegramPairingCode(): PairingCodeView {
    const config = this.readConfig().telegram;
    if (!config.botToken) {
      throw new AgentError("Save a Telegram Bot Token first before generating a pairing code");
    }
    return this.createPairing("telegram");
  }

  createFeishuPairingCode(): PairingCodeView {
    const config = this.readConfig().feishu;
    if (!config.appId || !config.appSecret) {
      throw new AgentError("Save Feishu App ID and App Secret first before generating a pairing code");
    }
    return this.createPairing("feishu");
  }

  createWeComPairingCode(): PairingCodeView {
    const config = this.readConfig().wecom;
    if (!config.botId || !config.secret) {
      throw new AgentError("请先保存企业微信 BotID 和 Secret 再生成配对码");
    }
    return this.createPairing("wecom");
  }

  createDingTalkPairingCode(): PairingCodeView {
    const config = this.readConfig().dingtalk;
    if (!config.clientId || !config.clientSecret) {
      throw new AgentError("请先保存钉钉 Client ID 和 Client Secret 再生成配对码");
    }
    return this.createPairing("dingtalk");
  }

  revokeTelegramChat(chatId: string): TelegramChannelView {
    this.revokeChat("telegram", chatId);
    return this.telegramView();
  }

  revokeFeishuChat(chatId: string): FeishuChannelView {
    this.revokeChat("feishu", chatId);
    return this.feishuView();
  }

  revokeWeComChat(chatId: string): WeComChannelView {
    this.revokeChat("wecom", chatId);
    return this.wecomView();
  }

  revokeDingTalkChat(chatId: string): DingTalkChannelView {
    this.revokeChat("dingtalk", chatId);
    return this.dingtalkView();
  }

  async testTelegramChat(chatId: string): Promise<void> {
    const target = chatId.trim();
    const config = this.readConfig().telegram;
    if (!config.authorizedChats.some((item) => item.chatId === target)) {
      throw new AgentError("Chat is not authorized", 404);
    }
    await this.telegram.sendTestMessage(target, "✅ MlioNix 智能体通道连接测试成功！");
  }

  async testFeishuChat(chatId: string): Promise<void> {
    const target = chatId.trim();
    const config = this.readConfig().feishu;
    if (!config.authorizedChats.some((item) => item.chatId === target)) {
      throw new AgentError("Chat is not authorized", 404);
    }
    await this.feishu.sendTestMessage(target, "✅ MlioNix 飞书远程Bot 连接测试成功！");
  }

  async testWeComChat(chatId: string): Promise<void> {
    const target = chatId.trim();
    const config = this.readConfig().wecom;
    if (!config.authorizedChats.some((item) => item.chatId === target)) {
      throw new AgentError("Chat is not authorized", 404);
    }
    await this.wecom.sendTestMessage(target, "✅ MlioNix 企业微信远程Bot 连接测试成功！");
  }

  async testDingTalkChat(chatId: string): Promise<void> {
    const target = chatId.trim();
    const config = this.readConfig().dingtalk;
    if (!config.authorizedChats.some((item) => item.chatId === target)) {
      throw new AgentError("Chat is not authorized", 404);
    }
    await this.dingtalk.sendTestMessage(target, "✅ MlioNix 钉钉远程Bot 连接测试成功！");
  }

  private createPairing(kind: ChannelKind): PairingCodeView {
    const code = String(randomInt(100_000, 1_000_000));
    const expiresAtMs = Date.now() + PAIRING_TTL_MS;
    this.activePairings[kind] = { code, expiresAtMs };
    return {
      code,
      expiresAt: new Date(expiresAtMs).toISOString(),
    };
  }

  private activePairingView(kind: ChannelKind): PairingCodeView | undefined {
    const active = this.activePairings[kind];
    if (!active) return undefined;
    if (Date.now() >= active.expiresAtMs) {
      delete this.activePairings[kind];
      return undefined;
    }
    return {
      code: active.code,
      expiresAt: new Date(active.expiresAtMs).toISOString(),
    };
  }

  private consumePairingCode(kind: ChannelKind, code: string): boolean {
    const active = this.activePairings[kind];
    if (!active) return false;
    if (Date.now() >= active.expiresAtMs) {
      delete this.activePairings[kind];
      return false;
    }
    if (active.code !== code) return false;
    delete this.activePairings[kind];
    return true;
  }

  private revokeChat(kind: ChannelKind, chatId: string): void {
    const target = chatId.trim();
    if (!target) throw new AgentError("Missing chat ID");
    const current = this.readConfig();
    const list = current[kind].authorizedChats;
    const filtered = list.filter((item) => item.chatId !== target);
    if (filtered.length !== list.length) {
      this.writeConfig({
        ...current,
        [kind]: {
          ...current[kind],
          authorizedChats: filtered,
        },
      });
    }
  }

  private upsertAuthorizedChat(kind: ChannelKind, chat: AuthorizedChat): void {
    const current = this.readConfig();
    const list = current[kind].authorizedChats;
    const existing = list.find((item) => item.chatId === chat.chatId);
    const merged: AuthorizedChat = {
      ...chat,
      ...(existing?.conversationId ? { conversationId: existing.conversationId } : {}),
    };
    const rest = list.filter((item) => item.chatId !== chat.chatId);
    this.writeConfig({
      ...current,
      [kind]: {
        ...current[kind],
        authorizedChats: [merged, ...rest],
      },
    });
  }

  private setChatConversation(kind: ChannelKind, chatId: string, conversationId: string | undefined): void {
    const current = this.readConfig();
    let changed = false;
    const updated = current[kind].authorizedChats.map((item) => {
      if (item.chatId !== chatId) return item;
      changed = true;
      const copy: AuthorizedChat = { ...item };
      if (conversationId) copy.conversationId = conversationId;
      else delete copy.conversationId;
      return copy;
    });
    if (changed) {
      this.writeConfig({
        ...current,
        [kind]: {
          ...current[kind],
          authorizedChats: updated,
        },
      });
    }
  }
}

function isValidAuthorizedChat(value: unknown): value is AuthorizedChat {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.chatId === "string"
    && (v.type === "private" || v.type === "group" || v.type === "supergroup")
    && typeof v.title === "string"
    && typeof v.pairedAt === "string";
}

function maskSecret(secret?: string): string {
  if (!secret) return "";
  if (secret.length <= 10) return "••••";
  return `${secret.slice(0, 6)}••••${secret.slice(-4)}`;
}
