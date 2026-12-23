import { confirmDialog } from "./components/confirm-dialog.tsx";
import { useCallback, useEffect, useState } from "react";
import {
  createDingTalkPairingCode,
  createFeishuPairingCode,
  createTelegramPairingCode,
  createWeComPairingCode,
  fetchAgentChannels,
  revokeDingTalkChat,
  revokeFeishuChat,
  revokeTelegramChat,
  revokeWeComChat,
  saveDingTalkChannel,
  saveFeishuChannel,
  saveTelegramChannel,
  saveWeComChannel,
  sendDingTalkTestMessage,
  sendFeishuTestMessage,
  sendTelegramTestMessage,
  sendWeComTestMessage,
  type AuthorizedChat,
  type DingTalkChannelView,
  type FeishuChannelView,
  type FeishuDomain,
  type PairingCodeView,
  type TelegramChannelView,
  type WeComChannelView,
} from "./api.ts";
import telegramLogo from "./assets/bots/telegram.png";
import feishuLogo from "./assets/bots/feishu.png";
import wecomLogo from "./assets/bots/wecom.png";
import dingtalkLogo from "./assets/bots/dingtalk.png";

const PLATFORM_LOGOS: Record<PlatformTab, { src: string; alt: string }> = {
  telegram: { src: telegramLogo, alt: "Telegram" },
  feishu: { src: feishuLogo, alt: "飞书 / Lark" },
  wecom: { src: wecomLogo, alt: "企业微信" },
  dingtalk: { src: dingtalkLogo, alt: "钉钉" },
};

type PlatformTab = "telegram" | "feishu" | "wecom" | "dingtalk";

function formatBadge(enabled: boolean, state: string, connectedLabel: string): { label: string; tone: "ok" | "warn" | "err" | "muted" } {
  if (!enabled) return { label: "未启用", tone: "muted" };
  if (state === "running") return { label: connectedLabel, tone: "ok" };
  if (state === "connecting") return { label: "连接中…", tone: "warn" };
  if (state === "error") return { label: "连接异常", tone: "err" };
  return { label: "已停止", tone: "muted" };
}

function formatTime(iso: string): string {
  try {
    return new Date(iso).toLocaleString();
  } catch {
    return iso;
  }
}

function PlatformGlyph({ kind }: { kind: PlatformTab }) {
  const logo = PLATFORM_LOGOS[kind];
  return (
    <img
      className="wb-platform-logo"
      src={logo.src}
      alt={logo.alt}
      draggable={false}
    />
  );
}

function AuthorizedChatsCard({
  hasCredentials,
  activePairing,
  authorizedChats,
  pairingBusy,
  busyChatId,
  copiedCode,
  description,
  emptyHint,
  onGeneratePairing,
  onCopyCommand,
  onTest,
  onRevoke,
}: {
  hasCredentials: boolean;
  activePairing?: PairingCodeView;
  authorizedChats: AuthorizedChat[];
  pairingBusy: boolean;
  busyChatId: string | null;
  copiedCode: boolean;
  description: string;
  emptyHint: string;
  onGeneratePairing: () => void;
  onCopyCommand: (code: string) => void;
  onTest: (chat: AuthorizedChat) => void;
  onRevoke: (chat: AuthorizedChat) => void;
}) {
  return (
    <section className="devhub-card">
      <div className="devhub-card-head">
        <div>
          <h3 className="channels-subtitle">配对授权与白名单管理</h3>
          <p className="channels-desc">{description}</p>
        </div>
        <button
          type="button"
          className="btn primary sm"
          disabled={pairingBusy || !hasCredentials}
          onClick={onGeneratePairing}
        >
          {pairingBusy ? "生成中…" : "生成 6 位配对码"}
        </button>
      </div>

      {activePairing && (
        <div className="channels-pairing-box">
          <div className="channels-pairing-main">
            <span className="channels-pairing-label">在私聊或目标群中发送：</span>
            <code className="channels-pairing-code">/pair {activePairing.code}</code>
            <span className="channels-pairing-exp">
              有效期至 {formatTime(activePairing.expiresAt)}（一次性有效）
            </span>
          </div>
          <button
            type="button"
            className="btn ghost sm"
            onClick={() => onCopyCommand(activePairing.code)}
          >
            {copiedCode ? "已复制" : "复制命令"}
          </button>
        </div>
      )}

      {authorizedChats.length > 0 ? (
        <ul className="channels-chat-list">
          {authorizedChats.map((chat) => (
            <li key={chat.chatId} className="channels-chat-item">
              <div className="channels-chat-meta">
                <div className="channels-chat-title-row">
                  <span className={`channels-chat-type type-${chat.type}`}>
                    {chat.type === "private" ? "私聊" : "群聊"}
                  </span>
                  <strong>{chat.title}</strong>
                  {chat.username && <span className="channels-muted">@{chat.username}</span>}
                </div>
                <div className="channels-chat-sub">
                  <span>Chat ID: {chat.chatId}</span>
                  <span>授权时间：{formatTime(chat.pairedAt)}</span>
                  {chat.pairedBy && <span>授权人：{chat.pairedBy}</span>}
                </div>
              </div>
              <div className="channels-chat-ops">
                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={busyChatId === chat.chatId || !hasCredentials}
                  onClick={() => onTest(chat)}
                >
                  发送测试
                </button>
                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={busyChatId === chat.chatId}
                  onClick={() => onRevoke(chat)}
                >
                  解除授权
                </button>
              </div>
            </li>
          ))}
        </ul>
      ) : (
        <p className="channels-muted">{emptyHint}</p>
      )}
    </section>
  );
}

export function AgentChannelsPanel() {
  const [modalPlatform, setModalPlatform] = useState<PlatformTab | null>(null);
  const [telegram, setTelegram] = useState<TelegramChannelView | null>(null);
  const [feishu, setFeishu] = useState<FeishuChannelView | null>(null);
  const [wecom, setWecom] = useState<WeComChannelView | null>(null);
  const [dingtalk, setDingtalk] = useState<DingTalkChannelView | null>(null);

  // Telegram form state
  const [tgEnabled, setTgEnabled] = useState(false);
  const [tgToken, setTgToken] = useState("");
  const [tgProxyUrl, setTgProxyUrl] = useState("");

  // Feishu form state
  const [fsEnabled, setFsEnabled] = useState(false);
  const [fsDomain, setFsDomain] = useState<FeishuDomain>("feishu");
  const [fsAppId, setFsAppId] = useState("");
  const [fsAppSecret, setFsAppSecret] = useState("");

  // WeCom form state
  const [wcEnabled, setWcEnabled] = useState(false);
  const [wcBotId, setWcBotId] = useState("");
  const [wcSecret, setWcSecret] = useState("");
  const [wcWsUrl, setWcWsUrl] = useState("");

  // DingTalk form state
  const [dtEnabled, setDtEnabled] = useState(false);
  const [dtClientId, setDtClientId] = useState("");
  const [dtClientSecret, setDtClientSecret] = useState("");

  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [busyChatId, setBusyChatId] = useState<string | null>(null);
  const [copiedCode, setCopiedCode] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const syncTelegram = useCallback((view: TelegramChannelView, resetInputs: boolean) => {
    setTelegram(view);
    if (resetInputs) {
      setTgEnabled(view.enabled);
      setTgProxyUrl(view.proxyUrl);
    }
  }, []);

  const syncFeishu = useCallback((view: FeishuChannelView, resetInputs: boolean) => {
    setFeishu(view);
    if (resetInputs) {
      setFsEnabled(view.enabled);
      setFsDomain(view.domain);
      setFsAppId(view.appId);
    }
  }, []);

  const syncWeCom = useCallback((view: WeComChannelView, resetInputs: boolean) => {
    setWecom(view);
    if (resetInputs) {
      setWcEnabled(view.enabled);
      setWcBotId(view.botId);
      setWcWsUrl(view.wsUrl);
    }
  }, []);

  const syncDingTalk = useCallback((view: DingTalkChannelView, resetInputs: boolean) => {
    setDingtalk(view);
    if (resetInputs) {
      setDtEnabled(view.enabled);
      setDtClientId(view.clientId);
    }
  }, []);

  const load = useCallback(async (resetInputs = false) => {
    try {
      const snapshot = await fetchAgentChannels();
      syncTelegram(snapshot.telegram, resetInputs);
      syncFeishu(snapshot.feishu, resetInputs);
      syncWeCom(snapshot.wecom, resetInputs);
      syncDingTalk(snapshot.dingtalk, resetInputs);
      setError(null);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setLoading(false);
    }
  }, [syncTelegram, syncFeishu, syncWeCom, syncDingTalk]);

  useEffect(() => {
    void load(true);
  }, [load]);

  useEffect(() => {
    if (!modalPlatform) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setModalPlatform(null);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [modalPlatform]);

  const shouldPoll =
    (!!telegram && (telegram.state === "connecting" || !!telegram.activePairing))
    || (!!feishu && (feishu.state === "connecting" || !!feishu.activePairing))
    || (!!wecom && (wecom.state === "connecting" || !!wecom.activePairing))
    || (!!dingtalk && (dingtalk.state === "connecting" || !!dingtalk.activePairing));

  useEffect(() => {
    if (!shouldPoll) return;
    const timer = window.setInterval(() => {
      void load(false);
    }, 2500);
    return () => window.clearInterval(timer);
  }, [shouldPoll, load]);

  const openModal = (next: PlatformTab) => {
    setModalPlatform(next);
    setError(null);
    setNotice(null);
    setCopiedCode(false);
  };

  const handleSaveTelegram = async (overrideToken?: string) => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const tokenToSend = overrideToken !== undefined ? overrideToken : (tgToken.trim() ? tgToken.trim() : undefined);
      const next = await saveTelegramChannel({
        enabled: tgEnabled,
        ...(tokenToSend !== undefined ? { botToken: tokenToSend } : {}),
        proxyUrl: tgProxyUrl.trim(),
      });
      syncTelegram(next, true);
      setTgToken("");
      setNotice(next.enabled ? "已保存配置并启动 Telegram Bot。" : "已保存 Telegram 配置。");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveFeishu = async (overrideSecret?: string) => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const secretToSend = overrideSecret !== undefined ? overrideSecret : (fsAppSecret.trim() ? fsAppSecret.trim() : undefined);
      const next = await saveFeishuChannel({
        enabled: fsEnabled,
        domain: fsDomain,
        appId: fsAppId.trim(),
        ...(secretToSend !== undefined ? { appSecret: secretToSend } : {}),
      });
      syncFeishu(next, true);
      setFsAppSecret("");
      setNotice(next.enabled ? "已保存配置并启动飞书长连接。" : "已保存飞书配置。");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveWeCom = async (overrideSecret?: string) => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const secretToSend = overrideSecret !== undefined ? overrideSecret : (wcSecret.trim() ? wcSecret.trim() : undefined);
      const next = await saveWeComChannel({
        enabled: wcEnabled,
        botId: wcBotId.trim(),
        ...(secretToSend !== undefined ? { secret: secretToSend } : {}),
        wsUrl: wcWsUrl.trim(),
      });
      syncWeCom(next, true);
      setWcSecret("");
      setNotice(next.enabled ? "已保存配置并启动企业微信长连接。" : "已保存企业微信配置。");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  };

  const handleSaveDingTalk = async (overrideSecret?: string) => {
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const secretToSend = overrideSecret !== undefined ? overrideSecret : (dtClientSecret.trim() ? dtClientSecret.trim() : undefined);
      const next = await saveDingTalkChannel({
        enabled: dtEnabled,
        clientId: dtClientId.trim(),
        ...(secretToSend !== undefined ? { clientSecret: secretToSend } : {}),
      });
      syncDingTalk(next, true);
      setDtClientSecret("");
      setNotice(next.enabled ? "已保存配置并启动钉钉 Stream 长连接。" : "已保存钉钉配置。");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setSaving(false);
    }
  };

  const handleGeneratePairing = async (kind: PlatformTab) => {
    setPairingBusy(true);
    setError(null);
    setNotice(null);
    try {
      if (kind === "telegram") {
        const res = await createTelegramPairingCode();
        syncTelegram(res.telegram, false);
      } else if (kind === "feishu") {
        const res = await createFeishuPairingCode();
        syncFeishu(res.feishu, false);
      } else if (kind === "wecom") {
        const res = await createWeComPairingCode();
        syncWeCom(res.wecom, false);
      } else {
        const res = await createDingTalkPairingCode();
        syncDingTalk(res.dingtalk, false);
      }
      setCopiedCode(false);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setPairingBusy(false);
    }
  };

  const handleCopyCommand = async (code: string) => {
    try {
      await navigator.clipboard.writeText(`/pair ${code}`);
      setCopiedCode(true);
      window.setTimeout(() => setCopiedCode(false), 1800);
    } catch {}
  };

  const handleRevoke = async (kind: PlatformTab, chat: AuthorizedChat) => {
    if (!(await confirmDialog(`确定要解除「${chat.title}」的授权吗？解除后该聊天将无法再遥控 MlioNix 智能体。`))) return;
    setBusyChatId(chat.chatId);
    setError(null);
    setNotice(null);
    try {
      if (kind === "telegram") syncTelegram(await revokeTelegramChat(chat.chatId), false);
      else if (kind === "feishu") syncFeishu(await revokeFeishuChat(chat.chatId), false);
      else if (kind === "wecom") syncWeCom(await revokeWeComChat(chat.chatId), false);
      else syncDingTalk(await revokeDingTalkChat(chat.chatId), false);
      setNotice(`已解除「${chat.title}」的授权。`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusyChatId(null);
    }
  };

  const handleTest = async (kind: PlatformTab, chat: AuthorizedChat) => {
    setBusyChatId(chat.chatId);
    setError(null);
    setNotice(null);
    try {
      if (kind === "telegram") await sendTelegramTestMessage(chat.chatId);
      else if (kind === "feishu") await sendFeishuTestMessage(chat.chatId);
      else if (kind === "wecom") await sendWeComTestMessage(chat.chatId);
      else await sendDingTalkTestMessage(chat.chatId);
      setNotice(`测试消息已发送至「${chat.title}」。`);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    } finally {
      setBusyChatId(null);
    }
  };

  if (loading && !telegram && !feishu && !wecom && !dingtalk) {
    return (
      <div className="wb-scroll">
        <div className="wb-wrap">
          <div className="devhub-empty">正在加载远程 Bot 配置…</div>
        </div>
      </div>
    );
  }

  const tgBadge = telegram
    ? formatBadge(telegram.enabled, telegram.state, telegram.botUsername ? `已连接 @${telegram.botUsername}` : "已连接")
    : { label: "未加载", tone: "muted" as const };
  const fsBadge = feishu
    ? formatBadge(feishu.enabled, feishu.state, feishu.botName ? `已连接 · ${feishu.botName}` : "已连接")
    : { label: "未加载", tone: "muted" as const };
  const wcBadge = wecom
    ? formatBadge(wecom.enabled, wecom.state, "长连接已在线")
    : { label: "未加载", tone: "muted" as const };
  const dtBadge = dingtalk
    ? formatBadge(dingtalk.enabled, dingtalk.state, "Stream 已在线")
    : { label: "未加载", tone: "muted" as const };

  const cards: Array<{
    id: PlatformTab;
    title: string;
    desc: string;
    badge: { label: string; tone: "ok" | "warn" | "err" | "muted" };
    chats: number;
    err?: string;
    hasCred: boolean;
  }> = [
    {
      id: "telegram",
      title: "Telegram Bot",
      desc: "免公网 IP 长轮询连接，支持私聊与群聊 @机器人 指令及截图回传。",
      badge: tgBadge,
      chats: telegram?.authorizedChats.length ?? 0,
      err: telegram?.lastError,
      hasCred: !!telegram?.hasToken,
    },
    {
      id: "feishu",
      title: "飞书 / Lark",
      desc: "WebSocket 长连接模式，交互卡片实时刷新进度并自动上传截图。",
      badge: fsBadge,
      chats: feishu?.authorizedChats.length ?? 0,
      err: feishu?.lastError,
      hasCred: !!(feishu?.appId && feishu?.hasSecret),
    },
    {
      id: "wecom",
      title: "企业微信",
      desc: "官方智能机器人长连接协议，免回调域名与 IP 白名单，流式进度刷新。",
      badge: wcBadge,
      chats: wecom?.authorizedChats.length ?? 0,
      err: wecom?.lastError,
      hasCred: !!(wecom?.botId && wecom?.hasSecret),
    },
    {
      id: "dingtalk",
      title: "钉钉",
      desc: "Stream 长连接模式，支持私聊与群聊 @机器人，回传 Markdown 与截图。",
      badge: dtBadge,
      chats: dingtalk?.authorizedChats.length ?? 0,
      err: dingtalk?.lastError,
      hasCred: !!(dingtalk?.clientId && dingtalk?.hasSecret),
    },
  ];

  const modalTitle =
    modalPlatform === "telegram"
      ? "Telegram Bot 远程通道"
      : modalPlatform === "feishu"
        ? "飞书 / Lark 长连接通道"
        : modalPlatform === "wecom"
          ? "企业微信智能机器人"
          : modalPlatform === "dingtalk"
            ? "钉钉机器人（Stream 模式）"
            : "";

  return (
    <div className="wb-scroll">
      <div className="wb-wrap">
        <section className="wb-overview-banner compact">
          <div className="wb-overview-left">
            <div className="wb-overview-meta">
              <div className="wb-overview-title-row">
                <h2>远程 Bot 通道</h2>
              </div>
              <p className="wb-banner-sub">在手机或团队群通过安全配对码远程操控 MlioNix 浏览器环境。</p>
            </div>
          </div>
          <div className="wb-overview-actions">
            <button type="button" className="btn sm ghost" onClick={() => void load(false)}>
              刷新状态
            </button>
          </div>
        </section>

        {!modalPlatform && error && <div className="channels-alert err" role="alert">{error}</div>}
        {!modalPlatform && notice && <div className="channels-alert ok">{notice}</div>}

        <div className="wb-grid-2">
          {cards.map((card) => (
            <article key={card.id} className="wb-card wb-channel-card">
              <div className="wb-card-top">
                <div className="wb-card-title-row">
                  <PlatformGlyph kind={card.id} />
                  <div>
                    <h3>{card.title}</h3>
                    <span className="wb-card-hint">
                      {card.hasCred ? `已授权 ${card.chats} 个对话` : "尚未配置凭证"}
                    </span>
                  </div>
                </div>
                <span className={`channels-badge tone-${card.badge.tone}`}>{card.badge.label}</span>
              </div>

              <p className="wb-card-desc">{card.desc}</p>

              {card.err && (
                <div className="wb-inline-err" title={card.err}>
                  连接异常：{card.err}
                </div>
              )}

              <div className="wb-card-footer">
                <span className="wb-muted-inline">
                  {card.badge.tone === "ok" ? "后台长连接在线" : "免公网 IP / 回调域名"}
                </span>
                <button type="button" className="wb-link-btn blue" onClick={() => openModal(card.id)}>
                  配置与配对 →
                </button>
              </div>
            </article>
          ))}
        </div>

        {/* Configuration & Pairing Modal */}
        {modalPlatform && (
          <div
            className="wb-modal-backdrop"
            role="dialog"
            aria-modal="true"
            aria-label={modalTitle}
            onMouseDown={(e) => {
              if (e.target === e.currentTarget) setModalPlatform(null);
            }}
          >
            <div className="wb-modal wide">
              <div className="wb-modal-head">
                <div className="wb-modal-titles">
                  <h3>{modalTitle}</h3>
                  <p>配置凭证并完成 6 位一次性配对码授权后即可远程使用。</p>
                </div>
                <button type="button" className="wb-modal-close" aria-label="关闭" onClick={() => setModalPlatform(null)}>
                  ×
                </button>
              </div>
              <div className="wb-modal-body" style={{ display: "flex", flexDirection: "column", gap: 14 }}>
                {error && <div className="channels-alert err" role="alert">{error}</div>}
                {notice && <div className="channels-alert ok">{notice}</div>}

                {modalPlatform === "telegram" && (
                  <>
                    <section className="devhub-card">
                      <div className="devhub-card-head">
                        <div>
                          <h3 className="channels-subtitle">连接参数</h3>
                          <p className="channels-desc">通过长轮询连接 Telegram，无需公网 IP。</p>
                        </div>
                        <span className={`channels-badge tone-${tgBadge.tone}`}>{tgBadge.label}</span>
                      </div>
                      {telegram?.lastError && (
                        <div className="channels-alert err" role="alert">
                          连接异常：{telegram.lastError}（后台将自动重试，国内网络请检查下方代理地址）
                        </div>
                      )}
                      <form className="channels-form" onSubmit={(e) => { e.preventDefault(); void handleSaveTelegram(); }}>
                        <label className="channels-switch-row">
                          <input type="checkbox" checked={tgEnabled} onChange={(e) => setTgEnabled(e.target.checked)} />
                          <span>
                            <strong>启用 Telegram 通道</strong>
                            <small>开启后将随 MlioNix 启动自动上线，保持后台在线接收指令。</small>
                          </span>
                        </label>
                        <label className="fld">
                          <span>Bot Token（在 Telegram 找 @BotFather 创建）</span>
                          <input
                            className="input"
                            type="password"
                            autoComplete="off"
                            value={tgToken}
                            placeholder={telegram?.hasToken ? `已保存（${telegram.tokenHint}），留空则保持不变` : "例如：123456789:AAHxxxxxxxxxxxxxxxxxxxxxxxx"}
                            onChange={(e) => setTgToken(e.target.value)}
                          />
                        </label>
                        <label className="fld">
                          <span>HTTP / SOCKS5 代理地址（可选，国内直连不上 Telegram 时填写）</span>
                          <input
                            className="input"
                            type="text"
                            value={tgProxyUrl}
                            placeholder="例如：http://127.0.0.1:7890 或 socks5://127.0.0.1:7890（留空走系统/直连）"
                            onChange={(e) => setTgProxyUrl(e.target.value)}
                          />
                        </label>
                        <div className="channels-actions">
                          <button type="submit" className="btn primary sm" disabled={saving}>{saving ? "保存中…" : "保存并应用"}</button>
                          {telegram?.hasToken && (
                            <button type="button" className="btn ghost sm" disabled={saving} onClick={() => { setTgEnabled(false); void handleSaveTelegram(""); }}>
                              清除已保存 Token
                            </button>
                          )}
                          <button type="button" className="btn ghost sm" disabled={saving} onClick={() => void load(false)}>刷新状态</button>
                        </div>
                      </form>
                    </section>
                    <AuthorizedChatsCard
                      hasCredentials={!!telegram?.hasToken}
                      activePairing={telegram?.activePairing}
                      authorizedChats={telegram?.authorizedChats ?? []}
                      pairingBusy={pairingBusy}
                      busyChatId={busyChatId}
                      copiedCode={copiedCode}
                      description="只有完成配对的私聊或群聊才能操控本地浏览器。在群里完成一次 /pair 授权后，群内所有成员均可 @机器人 触发任务。"
                      emptyHint="暂无已授权的 Telegram 聊天。请先保存并启用 Bot Token，点击右上角「生成 6 位配对码」完成绑定。"
                      onGeneratePairing={() => void handleGeneratePairing("telegram")}
                      onCopyCommand={(code) => void handleCopyCommand(code)}
                      onTest={(chat) => void handleTest("telegram", chat)}
                      onRevoke={(chat) => void handleRevoke("telegram", chat)}
                    />
                  </>
                )}

                {modalPlatform === "feishu" && (
                  <>
                    <section className="devhub-card">
                      <div className="devhub-card-head">
                        <div>
                          <h3 className="channels-subtitle">连接参数</h3>
                          <p className="channels-desc">采用飞书开放平台 WebSocket 长连接模式，免公网 IP、免配回调域名。</p>
                        </div>
                        <span className={`channels-badge tone-${fsBadge.tone}`}>{fsBadge.label}</span>
                      </div>
                      {feishu?.lastError && (
                        <div className="channels-alert err" role="alert">
                          连接异常：{feishu.lastError}（后台将自动重试，请确认 App ID / App Secret 正确且已在飞书后台开启「长连接接收事件」）
                        </div>
                      )}
                      <form className="channels-form" onSubmit={(e) => { e.preventDefault(); void handleSaveFeishu(); }}>
                        <label className="channels-switch-row">
                          <input type="checkbox" checked={fsEnabled} onChange={(e) => setFsEnabled(e.target.checked)} />
                          <span>
                            <strong>启用飞书 / Lark 通道</strong>
                            <small>开启后将随 MlioNix 启动自动建立 WebSocket 长连接，保持后台在线接收消息。</small>
                          </span>
                        </label>
                        <label className="fld">
                          <span>服务区域</span>
                          <select className="input" value={fsDomain} onChange={(e) => setFsDomain(e.target.value === "lark" ? "lark" : "feishu")}>
                            <option value="feishu">飞书中国版（open.feishu.cn）</option>
                            <option value="lark">Lark 国际版（open.larksuite.com）</option>
                          </select>
                        </label>
                        <label className="fld">
                          <span>App ID（飞书开放平台 → 凭证与基础信息）</span>
                          <input className="input" type="text" value={fsAppId} placeholder="例如：cli_a1b2c3d4e5f6g7h8" onChange={(e) => setFsAppId(e.target.value)} />
                        </label>
                        <label className="fld">
                          <span>App Secret</span>
                          <input
                            className="input"
                            type="password"
                            autoComplete="off"
                            value={fsAppSecret}
                            placeholder={feishu?.hasSecret ? `已保存（${feishu.secretHint}），留空则保持不变` : "填入飞书自建应用的 App Secret"}
                            onChange={(e) => setFsAppSecret(e.target.value)}
                          />
                        </label>
                        <div className="channels-actions">
                          <button type="submit" className="btn primary sm" disabled={saving}>{saving ? "保存中…" : "保存并应用"}</button>
                          {feishu?.hasSecret && (
                            <button type="button" className="btn ghost sm" disabled={saving} onClick={() => { setFsEnabled(false); void handleSaveFeishu(""); }}>
                              清除已保存 Secret
                            </button>
                          )}
                          <button type="button" className="btn ghost sm" disabled={saving} onClick={() => void load(false)}>刷新状态</button>
                        </div>
                      </form>
                      <div className="channels-guide">
                        <strong>飞书开放平台 3 步快速配置：</strong>
                        <ol>
                          <li>创建企业自建应用 → 添加「机器人」能力，复制 App ID 与 App Secret 填入上方并点「保存并应用」。</li>
                          <li>在「权限管理」中开通：<code>im:message</code>、<code>im:message:send_as_bot</code>、<code>im:resource</code>（用于发截图）及 <code>im:chat:readonly</code>。</li>
                          <li>在「事件与回调」选择 <strong>使用长连接接收事件</strong>，添加事件 <code>im.message.receive_v1</code>，发布版本即可生效。</li>
                        </ol>
                      </div>
                    </section>
                    <AuthorizedChatsCard
                      hasCredentials={!!(feishu?.appId && feishu?.hasSecret)}
                      activePairing={feishu?.activePairing}
                      authorizedChats={feishu?.authorizedChats ?? []}
                      pairingBusy={pairingBusy}
                      busyChatId={busyChatId}
                      copiedCode={copiedCode}
                      description="只有完成配对的飞书私聊或群聊才能操控本地浏览器。在群里完成一次 /pair 授权后，群内所有成员均可 @机器人 触发任务。"
                      emptyHint="暂无已授权的飞书聊天。请先保存并启用 App ID / App Secret，点击右上角「生成 6 位配对码」完成绑定。"
                      onGeneratePairing={() => void handleGeneratePairing("feishu")}
                      onCopyCommand={(code) => void handleCopyCommand(code)}
                      onTest={(chat) => void handleTest("feishu", chat)}
                      onRevoke={(chat) => void handleRevoke("feishu", chat)}
                    />
                  </>
                )}

                {modalPlatform === "wecom" && (
                  <>
                    <section className="devhub-card">
                      <div className="devhub-card-head">
                        <div>
                          <h3 className="channels-subtitle">连接参数</h3>
                          <p className="channels-desc">采用企业微信官方智能机器人 WebSocket 长连接协议，无需公网 IP 与白名单。</p>
                        </div>
                        <span className={`channels-badge tone-${wcBadge.tone}`}>{wcBadge.label}</span>
                      </div>
                      {wecom?.lastError && (
                        <div className="channels-alert err" role="alert">
                          连接异常：{wecom.lastError}
                        </div>
                      )}
                      <form className="channels-form" onSubmit={(e) => { e.preventDefault(); void handleSaveWeCom(); }}>
                        <label className="channels-switch-row">
                          <input type="checkbox" checked={wcEnabled} onChange={(e) => setWcEnabled(e.target.checked)} />
                          <span>
                            <strong>启用企业微信通道</strong>
                            <small>开启后将随 MlioNix 启动自动连接 wss://openws.work.weixin.qq.com（同一 BotID 仅允许一个在线连接）。</small>
                          </span>
                        </label>
                        <label className="fld">
                          <span>BotID（企业微信管理后台 → 智能机器人 → 长连接）</span>
                          <input className="input" type="text" value={wcBotId} placeholder="填入智能机器人的 BotID" onChange={(e) => setWcBotId(e.target.value)} />
                        </label>
                        <label className="fld">
                          <span>Secret（长连接专用密钥，创建时仅展示一次）</span>
                          <input
                            className="input"
                            type="password"
                            autoComplete="off"
                            value={wcSecret}
                            placeholder={wecom?.hasSecret ? `已保存（${wecom.secretHint}），留空则保持不变` : "填入智能机器人长连接 Secret"}
                            onChange={(e) => setWcSecret(e.target.value)}
                          />
                        </label>
                        <label className="fld">
                          <span>自定义长连接地址（可选，私有化部署填写；公有云留空即可）</span>
                          <input className="input" type="text" value={wcWsUrl} placeholder="默认：wss://openws.work.weixin.qq.com" onChange={(e) => setWcWsUrl(e.target.value)} />
                        </label>
                        <div className="channels-actions">
                          <button type="submit" className="btn primary sm" disabled={saving}>{saving ? "保存中…" : "保存并应用"}</button>
                          {wecom?.hasSecret && (
                            <button type="button" className="btn ghost sm" disabled={saving} onClick={() => { setWcEnabled(false); void handleSaveWeCom(""); }}>
                              清除已保存 Secret
                            </button>
                          )}
                          <button type="button" className="btn ghost sm" disabled={saving} onClick={() => void load(false)}>刷新状态</button>
                        </div>
                      </form>
                      <div className="channels-guide">
                        <strong>企业微信管理后台 3 步快速配置：</strong>
                        <ol>
                          <li>登录企业微信管理后台 → <strong>应用管理 → 智能机器人</strong> → 创建机器人（或在企微客户端工作台创建）。</li>
                          <li>选择 <strong>API 模式 → 使用长连接</strong>，复制生成的 <code>BotID</code> 与 <code>Secret</code>（Secret 仅显示一次，请妥善保存）。</li>
                          <li>将凭证填入上方、勾选启用并点「保存并应用」；待状态变为「长连接已在线」后，在下方生成 6 位配对码发给机器人即可。</li>
                        </ol>
                      </div>
                    </section>
                    <AuthorizedChatsCard
                      hasCredentials={!!(wecom?.botId && wecom?.hasSecret)}
                      activePairing={wecom?.activePairing}
                      authorizedChats={wecom?.authorizedChats ?? []}
                      pairingBusy={pairingBusy}
                      busyChatId={busyChatId}
                      copiedCode={copiedCode}
                      description="只有完成配对的企微私聊或群聊才能操控本地浏览器。在群里完成一次 /pair 授权后，群内成员均可 @机器人 触发任务。"
                      emptyHint="暂无已授权的企业微信聊天。请先保存并启用 BotID / Secret，点击右上角「生成 6 位配对码」完成绑定。"
                      onGeneratePairing={() => void handleGeneratePairing("wecom")}
                      onCopyCommand={(code) => void handleCopyCommand(code)}
                      onTest={(chat) => void handleTest("wecom", chat)}
                      onRevoke={(chat) => void handleRevoke("wecom", chat)}
                    />
                  </>
                )}

                {modalPlatform === "dingtalk" && (
                  <>
                    <section className="devhub-card">
                      <div className="devhub-card-head">
                        <div>
                          <h3 className="channels-subtitle">连接参数</h3>
                          <p className="channels-desc">采用钉钉开放平台官方 Stream 模式，免公网 IP、免配回调地址。</p>
                        </div>
                        <span className={`channels-badge tone-${dtBadge.tone}`}>{dtBadge.label}</span>
                      </div>
                      {dingtalk?.lastError && (
                        <div className="channels-alert err" role="alert">
                          连接异常：{dingtalk.lastError}（后台将自动重试，请确认 Client ID / Client Secret 正确且机器人已切换为「Stream 模式」）
                        </div>
                      )}
                      <form className="channels-form" onSubmit={(e) => { e.preventDefault(); void handleSaveDingTalk(); }}>
                        <label className="channels-switch-row">
                          <input type="checkbox" checked={dtEnabled} onChange={(e) => setDtEnabled(e.target.checked)} />
                          <span>
                            <strong>启用钉钉通道</strong>
                            <small>开启后将随 MlioNix 启动自动建立钉钉 Stream WebSocket 长连接，保持后台在线接收消息。</small>
                          </span>
                        </label>
                        <label className="fld">
                          <span>Client ID / AppKey（钉钉开放平台 → 应用凭证）</span>
                          <input className="input" type="text" value={dtClientId} placeholder="例如：dingxxxxxxxxxxxxxxxx" onChange={(e) => setDtClientId(e.target.value)} />
                        </label>
                        <label className="fld">
                          <span>Client Secret / AppSecret</span>
                          <input
                            className="input"
                            type="password"
                            autoComplete="off"
                            value={dtClientSecret}
                            placeholder={dingtalk?.hasSecret ? `已保存（${dingtalk.secretHint}），留空则保持不变` : "填入钉钉企业内部应用的 Client Secret"}
                            onChange={(e) => setDtClientSecret(e.target.value)}
                          />
                        </label>
                        <div className="channels-actions">
                          <button type="submit" className="btn primary sm" disabled={saving}>{saving ? "保存中…" : "保存并应用"}</button>
                          {dingtalk?.hasSecret && (
                            <button type="button" className="btn ghost sm" disabled={saving} onClick={() => { setDtEnabled(false); void handleSaveDingTalk(""); }}>
                              清除已保存 Secret
                            </button>
                          )}
                          <button type="button" className="btn ghost sm" disabled={saving} onClick={() => void load(false)}>刷新状态</button>
                        </div>
                      </form>
                      <div className="channels-guide">
                        <strong>钉钉开放平台 3 步快速配置：</strong>
                        <ol>
                          <li>登录钉钉开放平台 → 创建「企业内部应用」→ 添加 <strong>机器人</strong> 能力，在「基础信息 → 凭证与基础信息」复制 <code>Client ID</code> 与 <code>Client Secret</code>。</li>
                          <li>在机器人配置中将「消息接收模式」设为 <strong>Stream 模式</strong>，并在「权限管理」开通机器人消息发送权限（单聊/群聊与媒体上传）。</li>
                          <li>在「版本管理与发布」发布上线，回到此处填入凭证并点「保存并应用」；待状态变为「Stream 已在线」后生成配对码绑定。</li>
                        </ol>
                      </div>
                    </section>
                    <AuthorizedChatsCard
                      hasCredentials={!!(dingtalk?.clientId && dingtalk?.hasSecret)}
                      activePairing={dingtalk?.activePairing}
                      authorizedChats={dingtalk?.authorizedChats ?? []}
                      pairingBusy={pairingBusy}
                      busyChatId={busyChatId}
                      copiedCode={copiedCode}
                      description="只有完成配对的钉钉私聊或群聊才能操控本地浏览器。在群里完成一次 /pair 授权后，群内所有成员均可 @机器人 触发任务。"
                      emptyHint="暂无已授权的钉钉聊天。请先保存并启用 Client ID / Client Secret，点击右上角「生成 6 位配对码」完成绑定。"
                      onGeneratePairing={() => void handleGeneratePairing("dingtalk")}
                      onCopyCommand={(code) => void handleCopyCommand(code)}
                      onTest={(chat) => void handleTest("dingtalk", chat)}
                      onRevoke={(chat) => void handleRevoke("dingtalk", chat)}
                    />
                  </>
                )}
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
