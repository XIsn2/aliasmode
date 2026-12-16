export type ChannelKind = "telegram" | "feishu" | "wecom" | "dingtalk";

export type ChannelRuntimeState = "stopped" | "connecting" | "running" | "error";

export type FeishuDomain = "feishu" | "lark";

export interface AuthorizedChat {
  chatId: string;
  type: "private" | "group" | "supergroup";
  title: string;
  username?: string;
  pairedAt: string;
  pairedBy?: string;
  conversationId?: string;
}

export interface PairingCodeView {
  code: string;
  expiresAt: string;
}

export interface TelegramChannelConfig {
  enabled: boolean;
  botToken?: string;
  proxyUrl?: string;
  authorizedChats: AuthorizedChat[];
}

export interface TelegramChannelInput {
  enabled?: boolean;
  /** Undefined keeps the saved token; an empty string clears it. */
  botToken?: string;
  proxyUrl?: string;
}

export interface TelegramChannelView {
  enabled: boolean;
  hasToken: boolean;
  tokenHint: string;
  proxyUrl: string;
  state: ChannelRuntimeState;
  botUsername?: string;
  botName?: string;
  lastError?: string;
  activePairing?: PairingCodeView;
  authorizedChats: AuthorizedChat[];
}

export interface FeishuChannelConfig {
  enabled: boolean;
  domain: FeishuDomain;
  appId?: string;
  appSecret?: string;
  authorizedChats: AuthorizedChat[];
}

export interface FeishuChannelInput {
  enabled?: boolean;
  domain?: FeishuDomain;
  appId?: string;
  /** Undefined keeps the saved secret; an empty string clears it. */
  appSecret?: string;
}

export interface FeishuChannelView {
  enabled: boolean;
  domain: FeishuDomain;
  appId: string;
  hasSecret: boolean;
  secretHint: string;
  state: ChannelRuntimeState;
  botName?: string;
  botOpenId?: string;
  lastError?: string;
  activePairing?: PairingCodeView;
  authorizedChats: AuthorizedChat[];
}

export interface WeComChannelConfig {
  enabled: boolean;
  botId?: string;
  secret?: string;
  /** Optional custom WebSocket endpoint for private/on-premise WeCom deployments. */
  wsUrl?: string;
  authorizedChats: AuthorizedChat[];
}

export interface WeComChannelInput {
  enabled?: boolean;
  botId?: string;
  /** Undefined keeps the saved secret; an empty string clears it. */
  secret?: string;
  wsUrl?: string;
}

export interface WeComChannelView {
  enabled: boolean;
  botId: string;
  hasSecret: boolean;
  secretHint: string;
  wsUrl: string;
  state: ChannelRuntimeState;
  lastError?: string;
  activePairing?: PairingCodeView;
  authorizedChats: AuthorizedChat[];
}

export interface DingTalkChannelConfig {
  enabled: boolean;
  clientId?: string;
  clientSecret?: string;
  authorizedChats: AuthorizedChat[];
}

export interface DingTalkChannelInput {
  enabled?: boolean;
  clientId?: string;
  /** Undefined keeps the saved secret; an empty string clears it. */
  clientSecret?: string;
}

export interface DingTalkChannelView {
  enabled: boolean;
  clientId: string;
  hasSecret: boolean;
  secretHint: string;
  state: ChannelRuntimeState;
  robotCode?: string;
  lastError?: string;
  activePairing?: PairingCodeView;
  authorizedChats: AuthorizedChat[];
}

export interface ChannelsSnapshot {
  telegram: TelegramChannelView;
  feishu: FeishuChannelView;
  wecom: WeComChannelView;
  dingtalk: DingTalkChannelView;
}

export interface ChannelAdapter {
  readonly kind: ChannelKind;
  start(): Promise<void>;
  stop(): Promise<void>;
}
