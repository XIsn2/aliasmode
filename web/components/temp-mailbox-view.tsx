import { useCallback, useEffect, useState } from "react";
import {
  addTempMailboxAccount,
  checkTempMailboxSiteUsage,
  deleteTempMailboxAccount,
  deleteTempMailboxAlias,
  fetchTempMailboxMessages,
  generateTempMailboxAlias,
  getTempMailboxOverview,
  sendTempEnvClipboardText,
  sendTempEnvLiveAction,
  testTempMailboxAccount,
  type TempMailboxEngine,
  type UiTempEnvSession,
  type UiTempMailboxAccount,
  type UiTempMailboxAlias,
  type UiTempMailboxMessage,
} from "../api.ts";

function engineLabel(engine: TempMailboxEngine): string {
  switch (engine) {
    case "cloudflare": return "Cloudflare Worker";
    case "imap": return "IMAP (iCloud/通用)";
    case "ms_graph": return "Microsoft Graph";
  }
}

function formatTime(ts: number): string {
  if (!ts) return "—";
  try {
    return new Date(ts).toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
  } catch {
    return "—";
  }
}

export function TempMailboxView(props: {
  runningTempSessions: UiTempEnvSession[];
  onNotice?: (msg: string) => void;
  onError?: (msg: string) => void;
}) {
  const [accounts, setAccounts] = useState<UiTempMailboxAccount[]>([]);
  const [aliases, setAliases] = useState<UiTempMailboxAlias[]>([]);
  const [messages, setMessages] = useState<UiTempMailboxMessage[]>([]);
  const [selectedAccountId, setSelectedAccountId] = useState("");
  const [selectedAliasAddr, setSelectedAliasAddr] = useState("");
  const [targetSessionId, setTargetSessionId] = useState("");
  const [loading, setLoading] = useState(false);
  const [fetchingMsgs, setFetchingMsgs] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [showAddForm, setShowAddForm] = useState(false);
  const [expandedMsgId, setExpandedMsgId] = useState<string | null>(null);

  // Add account form
  const [engine, setEngine] = useState<TempMailboxEngine>("cloudflare");
  const [label, setLabel] = useState("");
  const [domain, setDomain] = useState("");
  const [address, setAddress] = useState("");
  const [apiBaseUrl, setApiBaseUrl] = useState("");
  const [apiToken, setApiToken] = useState("");
  const [imapHost, setImapHost] = useState("imap.mail.me.com");
  const [imapPort, setImapPort] = useState(993);
  const [imapTls, setImapTls] = useState(true);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [tenantId, setTenantId] = useState("common");
  const [refreshToken, setRefreshToken] = useState("");
  const [accessToken, setAccessToken] = useState("");

  // Generate alias form
  const [aliasPrefix, setAliasPrefix] = useState("");
  const [aliasSite, setAliasSite] = useState("");
  const [aliasCustomAddr, setAliasCustomAddr] = useState("");
  const [aliasNote, setAliasNote] = useState("");
  const [siteWarn, setSiteWarn] = useState<UiTempMailboxAlias[]>([]);

  const refresh = useCallback(async () => {
    setLoading(true);
    try {
      const res = await getTempMailboxOverview();
      if (!res.ok) throw new Error(res.error || "加载测试邮箱失败");
      setAccounts(res.accounts ?? []);
      setAliases(res.aliases ?? []);
      setSelectedAccountId((prev) => prev || res.accounts?.[0]?.id || "");
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [props]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (!targetSessionId && props.runningTempSessions.length > 0) {
      setTargetSessionId(props.runningTempSessions[0]!.sessionId);
    } else if (targetSessionId && !props.runningTempSessions.some((s) => s.sessionId === targetSessionId)) {
      setTargetSessionId(props.runningTempSessions[0]?.sessionId ?? "");
    }
  }, [props.runningTempSessions, targetSessionId]);

  useEffect(() => {
    const q = aliasSite.trim();
    if (!q) {
      setSiteWarn([]);
      return;
    }
    const timer = window.setTimeout(() => {
      void checkTempMailboxSiteUsage(q)
        .then((res) => { if (res.ok) setSiteWarn(res.aliases ?? []); })
        .catch(() => {});
    }, 260);
    return () => window.clearTimeout(timer);
  }, [aliasSite]);

  const copyText = async (text: string, hint: string) => {
    try {
      await navigator.clipboard.writeText(text);
      props.onNotice?.(hint);
    } catch {
      props.onError?.("复制失败，请检查剪贴板权限");
    }
  };

  const directInsert = async (text: string, hint: string) => {
    if (!targetSessionId) {
      props.onError?.("请先选择一个运行中的 Chromium 临时环境");
      return;
    }
    try {
      const res = await sendTempEnvClipboardText(targetSessionId, text);
      if (!res.ok) throw new Error(res.error || "直输失败");
      props.onNotice?.(hint);
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    }
  };

  const openLinkInTempEnv = async (url: string) => {
    if (!targetSessionId) {
      props.onError?.("请先选择一个运行中的 Chromium 临时环境");
      return;
    }
    try {
      const res = await sendTempEnvLiveAction(targetSessionId, { action: "navigate", url });
      if (!res.ok) throw new Error(res.error || "打开链接失败");
      props.onNotice?.("已在目标临时环境中打开验证链接");
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    }
  };

  const handleAddAccount = async () => {
    if (!label.trim()) {
      props.onError?.("请填写邮箱备注名称");
      return;
    }
    setBusyId("add_account");
    try {
      const res = await addTempMailboxAccount({
        label: label.trim(),
        engine,
        domain: domain.trim() || undefined,
        address: address.trim() || undefined,
        apiBaseUrl: apiBaseUrl.trim() || undefined,
        apiToken: apiToken.trim() || undefined,
        imapHost: imapHost.trim() || undefined,
        imapPort,
        imapTls,
        username: username.trim() || undefined,
        password: password || undefined,
        clientId: clientId.trim() || undefined,
        clientSecret: clientSecret.trim() || undefined,
        tenantId: tenantId.trim() || undefined,
        refreshToken: refreshToken.trim() || undefined,
        accessToken: accessToken.trim() || undefined,
      });
      if (!res.ok || !res.account) throw new Error(res.error || "添加邮箱失败");
      setShowAddForm(false);
      setLabel("");
      setApiToken("");
      setPassword("");
      setClientSecret("");
      setRefreshToken("");
      setAccessToken("");
      setSelectedAccountId(res.account.id);
      props.onNotice?.(`已添加测试邮箱「${res.account.label}」`);
      await refresh();
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleTestAccount = async (id: string) => {
    setBusyId(id);
    try {
      const res = await testTempMailboxAccount(id);
      if (res.ok) props.onNotice?.(`连接测试通过，当前拉取到 ${res.messageCount ?? 0} 封邮件`);
      else props.onError?.(`连接测试失败：${res.error || "未知错误"}`);
      await refresh();
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteAccount = async (id: string) => {
    setBusyId(id);
    try {
      const res = await deleteTempMailboxAccount(id);
      if (!res.ok) throw new Error(res.error || "删除邮箱失败");
      if (selectedAccountId === id) {
        setSelectedAccountId("");
        setSelectedAliasAddr("");
        setMessages([]);
      }
      await refresh();
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleGenerateAlias = async () => {
    if (!selectedAccountId) {
      props.onError?.("请先添加并选择一个邮箱账号");
      return;
    }
    setBusyId("gen_alias");
    try {
      const res = await generateTempMailboxAlias({
        accountId: selectedAccountId,
        prefix: aliasPrefix.trim() || undefined,
        site: aliasSite.trim() || undefined,
        note: aliasNote.trim() || undefined,
        customAddress: aliasCustomAddr.trim() || undefined,
      });
      if (!res.ok || !res.alias) throw new Error(res.error || "生成别名失败");
      setAliasCustomAddr("");
      setAliasNote("");
      setSelectedAliasAddr(res.alias.address);
      props.onNotice?.(`已生成防重复别名：${res.alias.address}`);
      await refresh();
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteAlias = async (id: string) => {
    setBusyId(id);
    try {
      const res = await deleteTempMailboxAlias(id);
      if (!res.ok) throw new Error(res.error || "删除别名失败");
      await refresh();
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleFetchMessages = async (accountId: string, aliasAddress?: string) => {
    if (!accountId) return;
    setFetchingMsgs(true);
    setSelectedAccountId(accountId);
    setSelectedAliasAddr(aliasAddress ?? "");
    try {
      const res = await fetchTempMailboxMessages({
        accountId,
        aliasAddress: aliasAddress || undefined,
        limit: 20,
      });
      if (!res.ok) throw new Error(res.error || "收取邮件失败");
      setMessages(res.messages ?? []);
      props.onNotice?.(`已收取 ${res.messages?.length ?? 0} 封邮件`);
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setFetchingMsgs(false);
    }
  };

  const filteredAliases = selectedAccountId ? aliases.filter((a) => a.accountId === selectedAccountId) : aliases;

  return (
    <div className="tenv-body">
      <div className="tenv-banner">
        <strong>三引擎测试邮箱（Cloudflare Worker / 原生 IMAP / Microsoft Graph）</strong>：支持别名站点去重台账、中英文验证码与验证链接智能提取，以及向运行中的 Chromium 临时环境一键直输或打开验证链接；所有令牌与授权码仅在本地保存且永不回显。
      </div>

      <div className="tenv-mail-toolbar">
        <label className="tenv-inline-label">
          <span>直输/跳转目标</span>
          <select
            className="be-input tenv-select-sm"
            value={targetSessionId}
            onChange={(e) => setTargetSessionId(e.target.value)}
          >
            <option value="">{props.runningTempSessions.length > 0 ? "选择运行中临时环境" : "暂无运行中 Chromium 临时环境"}</option>
            {props.runningTempSessions.map((s) => (
              <option key={s.sessionId} value={s.sessionId}>{s.name} ({s.os.toUpperCase()})</option>
            ))}
          </select>
        </label>
        <div className="tenv-row-actions">
          <button type="button" className="btn ghost sm" disabled={loading} onClick={() => void refresh()}>
            {loading ? "刷新中…" : "刷新"}
          </button>
          <button type="button" className="btn primary sm" onClick={() => setShowAddForm((v) => !v)}>
            {showAddForm ? "收起表单" : "+ 添加邮箱账号"}
          </button>
        </div>
      </div>

      {showAddForm && (
        <section className="tenv-pool-card">
          <div className="tenv-pool-card-head">
            <strong>添加测试邮箱引擎</strong>
            <select className="be-input tenv-select-sm" value={engine} onChange={(e) => setEngine(e.target.value as TempMailboxEngine)}>
              <option value="cloudflare">Cloudflare Worker Mail API</option>
              <option value="imap">IMAP（iCloud 隐藏邮箱 / Gmail / 通用）</option>
              <option value="ms_graph">Microsoft Graph（OAuth2 / Bearer）</option>
            </select>
          </div>
          <div className="tenv-grid-2">
            <label className="tenv-field">
              <span>备注名称</span>
              <input className="be-input" placeholder="例如：主域名 CF / iCloud 隐藏邮箱" value={label} onChange={(e) => setLabel(e.target.value)} />
            </label>
            <label className="tenv-field">
              <span>{engine === "cloudflare" ? "收信域名" : "基础邮箱地址"}</span>
              {engine === "cloudflare" ? (
                <input className="be-input" placeholder="example.com" value={domain} onChange={(e) => setDomain(e.target.value)} />
              ) : (
                <input className="be-input" placeholder="name@icloud.com / user@outlook.com" value={address} onChange={(e) => setAddress(e.target.value)} />
              )}
            </label>
          </div>

          {engine === "cloudflare" && (
            <div className="tenv-grid-2">
              <label className="tenv-field">
                <span>Worker API Base URL</span>
                <input className="be-input" placeholder="https://mail-api.example.com" value={apiBaseUrl} onChange={(e) => setApiBaseUrl(e.target.value)} />
              </label>
              <label className="tenv-field">
                <span>API Token / Admin Auth（可选）</span>
                <input className="be-input" type="password" placeholder="保存后不回显" value={apiToken} onChange={(e) => setApiToken(e.target.value)} />
              </label>
            </div>
          )}

          {engine === "imap" && (
            <>
              <div className="tenv-grid-2">
                <label className="tenv-field">
                  <span>IMAP 服务器</span>
                  <input className="be-input" placeholder="imap.mail.me.com" value={imapHost} onChange={(e) => setImapHost(e.target.value)} />
                </label>
                <div className="tenv-grid-2">
                  <label className="tenv-field">
                    <span>端口</span>
                    <input className="be-input" type="number" value={imapPort} onChange={(e) => setImapPort(Number(e.target.value) || 993)} />
                  </label>
                  <label className="settings-cache-auto-check" style={{ alignSelf: "end", paddingBottom: 6 }}>
                    <input type="checkbox" checked={imapTls} onChange={(e) => setImapTls(e.target.checked)} />
                    <span>启用 TLS</span>
                  </label>
                </div>
              </div>
              <div className="tenv-grid-2">
                <label className="tenv-field">
                  <span>登录账号（默认同邮箱）</span>
                  <input className="be-input" placeholder="留空则使用上方基础邮箱" value={username} onChange={(e) => setUsername(e.target.value)} />
                </label>
                <label className="tenv-field">
                  <span>App 专用密码 / 授权码</span>
                  <input className="be-input" type="password" placeholder="保存后不回显" value={password} onChange={(e) => setPassword(e.target.value)} />
                </label>
              </div>
            </>
          )}

          {engine === "ms_graph" && (
            <>
              <div className="tenv-grid-2">
                <label className="tenv-field">
                  <span>Client ID（OAuth2 刷新用）</span>
                  <input className="be-input" placeholder="xxxxxxxx-xxxx-..." value={clientId} onChange={(e) => setClientId(e.target.value)} />
                </label>
                <label className="tenv-field">
                  <span>Tenant ID</span>
                  <input className="be-input" placeholder="common" value={tenantId} onChange={(e) => setTenantId(e.target.value)} />
                </label>
              </div>
              <div className="tenv-grid-2">
                <label className="tenv-field">
                  <span>Refresh Token（推荐）</span>
                  <input className="be-input" type="password" placeholder="保存后不回显" value={refreshToken} onChange={(e) => setRefreshToken(e.target.value)} />
                </label>
                <label className="tenv-field">
                  <span>Client Secret（可选）</span>
                  <input className="be-input" type="password" placeholder="保存后不回显" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} />
                </label>
              </div>
              <label className="tenv-field">
                <span>或直接填入 Access Token（短期有效）</span>
                <input className="be-input" type="password" placeholder="eyJ..." value={accessToken} onChange={(e) => setAccessToken(e.target.value)} />
              </label>
            </>
          )}

          <div className="tenv-rules-foot">
            <span className="tenv-geo-sub">凭据仅存储在本机配置中，接口响应绝不回传明文密码或令牌。</span>
            <button type="button" className="btn primary sm" disabled={busyId === "add_account"} onClick={() => void handleAddAccount()}>
              {busyId === "add_account" ? "保存中…" : "保存邮箱账号"}
            </button>
          </div>
        </section>
      )}

      <div className="tenv-mail-grid">
        <section className="tenv-pool-card">
          <div className="tenv-pool-card-head">
            <strong>邮箱账号（{accounts.length}）</strong>
          </div>
          {accounts.length === 0 ? (
            <div className="tenv-empty">
              <b>尚未配置测试邮箱</b>
              <p>点击右上角「+ 添加邮箱账号」接入 Cloudflare Worker、IMAP 或 Microsoft Graph。</p>
            </div>
          ) : (
            <div className="tenv-mail-list">
              {accounts.map((acc) => {
                const active = selectedAccountId === acc.id;
                const statusTone = acc.lastStatus === "ok" ? "ok" : acc.lastStatus === "error" ? "bad" : "muted";
                return (
                  <div
                    key={acc.id}
                    className={`tenv-mail-acc-item${active ? " active" : ""}`}
                    onClick={() => setSelectedAccountId(acc.id)}
                  >
                    <div className="tenv-mail-acc-top">
                      <strong>{acc.label}</strong>
                      <span className={`tenv-status tone-${statusTone}`}>
                        {acc.lastStatus === "ok" ? "正常" : acc.lastStatus === "error" ? "异常" : "未测"}
                      </span>
                    </div>
                    <div className="tenv-geo-sub">
                      {engineLabel(acc.engine)} · {acc.address || acc.domain || acc.apiBaseUrl || "—"}
                    </div>
                    {acc.lastError && <div className="tenv-mail-err">{acc.lastError}</div>}
                    <div className="tenv-row-actions" style={{ marginTop: 6 }}>
                      <button type="button" className="btn ghost xs" disabled={busyId === acc.id} onClick={(e) => { e.stopPropagation(); void handleTestAccount(acc.id); }}>测连</button>
                      <button type="button" className="btn primary xs" disabled={fetchingMsgs} onClick={(e) => { e.stopPropagation(); void handleFetchMessages(acc.id); }}>收件</button>
                      <button type="button" className="btn danger xs" disabled={busyId === acc.id} onClick={(e) => { e.stopPropagation(); void handleDeleteAccount(acc.id); }}>删除</button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>

        <section className="tenv-pool-card">
          <div className="tenv-pool-card-head">
            <strong>别名与站点去重台账（{filteredAliases.length}）</strong>
          </div>
          <div className="tenv-mail-gen">
            <input className="be-input" placeholder="前缀（可选）" value={aliasPrefix} onChange={(e) => setAliasPrefix(e.target.value)} />
            <input className="be-input" placeholder="目标站点（用于防重，如 github.com）" value={aliasSite} onChange={(e) => setAliasSite(e.target.value)} />
            <input className="be-input" placeholder="自定义别名（iCloud 隐藏邮箱可直填）" value={aliasCustomAddr} onChange={(e) => setAliasCustomAddr(e.target.value)} />
            <input className="be-input" placeholder="备注（可选）" value={aliasNote} onChange={(e) => setAliasNote(e.target.value)} />
            <button type="button" className="btn primary sm" disabled={!selectedAccountId || busyId === "gen_alias"} onClick={() => void handleGenerateAlias()}>
              {busyId === "gen_alias" ? "生成中…" : "生成别名"}
            </button>
          </div>
          {siteWarn.length > 0 && (
            <div className="tenv-mail-site-warn">
              站点去重提醒：<strong>{aliasSite}</strong> 已被 {siteWarn.length} 个别名登记使用（{siteWarn.slice(0, 3).map((a) => a.address).join("、")}）
            </div>
          )}

          {filteredAliases.length === 0 ? (
            <div className="tenv-empty">
              <b>暂无别名记录</b>
              <p>选择左侧邮箱账号后即可生成带站点去重保护的专属测试别名。</p>
            </div>
          ) : (
            <div className="tenv-mail-list">
              {filteredAliases.map((al) => (
                <div key={al.id} className={`tenv-mail-alias-item${selectedAliasAddr === al.address ? " active" : ""}`}>
                  <div className="tenv-mail-acc-top">
                    <strong className="tenv-mono-num">{al.address}</strong>
                    <div className="tenv-row-actions">
                      <button type="button" className="btn ghost xs" onClick={() => void copyText(al.address, "已复制别名邮箱")}>复制</button>
                      <button type="button" className="btn ghost xs" disabled={!targetSessionId} onClick={() => void directInsert(al.address, "已直输别名邮箱到目标窗口")}>直输</button>
                      <button type="button" className="btn primary xs" disabled={fetchingMsgs} onClick={() => void handleFetchMessages(al.accountId, al.address)}>收信</button>
                      <button type="button" className="btn danger xs" disabled={busyId === al.id} onClick={() => void handleDeleteAlias(al.id)}>删</button>
                    </div>
                  </div>
                  <div className="tenv-chip-group" style={{ marginTop: 4 }}>
                    {al.usedSites.length > 0 ? al.usedSites.map((s) => (
                      <span key={s} className="tenv-chip is-accent">{s}</span>
                    )) : <span className="tenv-geo-sub">未绑定站点</span>}
                    {al.note && <span className="tenv-geo-sub">· {al.note}</span>}
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      <section className="tenv-pool-card">
        <div className="tenv-pool-card-head">
          <strong>收件箱与验证码提取（{messages.length}）{selectedAliasAddr ? ` · 筛选：${selectedAliasAddr}` : ""}</strong>
          <div className="tenv-row-actions">
            {selectedAliasAddr && (
              <button type="button" className="btn ghost xs" onClick={() => void handleFetchMessages(selectedAccountId)}>查看全部</button>
            )}
            <button type="button" className="btn ghost sm" disabled={!selectedAccountId || fetchingMsgs} onClick={() => void handleFetchMessages(selectedAccountId, selectedAliasAddr || undefined)}>
              {fetchingMsgs ? "收取中…" : "立即收信"}
            </button>
          </div>
        </div>

        {messages.length === 0 ? (
          <div className="tenv-empty">
            <b>暂无邮件</b>
            <p>点击邮箱或别名旁的「收信」拉取最新邮件，将自动提取中英文 OTP 验证码与验证链接。</p>
          </div>
        ) : (
          <div className="tenv-mail-list">
            {messages.map((m) => {
              const expanded = expandedMsgId === m.id;
              return (
                <div key={m.id} className="tenv-mail-msg-card">
                  <div className="tenv-mail-acc-top">
                    <button
                      type="button"
                      className="tenv-mail-msg-title"
                      onClick={() => setExpandedMsgId(expanded ? null : m.id)}
                    >
                      {m.subject || "(无主题)"}
                    </button>
                    <span className="tenv-geo-sub tenv-mono-num">{formatTime(m.timestamp)}</span>
                  </div>
                  <div className="tenv-geo-sub">发件：{m.from || "—"} {m.to ? `→ 收件：${m.to}` : ""}</div>
                  {(m.verificationCodes.length > 0 || m.verificationLinks.length > 0) && (
                    <div className="tenv-mail-artifacts">
                      {m.verificationCodes.map((code) => (
                        <div key={code} className="tenv-otp-badge">
                          <span>OTP</span>
                          <strong className="tenv-mono-num">{code}</strong>
                          <button type="button" className="btn ghost xs" onClick={() => void copyText(code, `已复制验证码 ${code}`)}>复制</button>
                          <button type="button" className="btn primary xs" disabled={!targetSessionId} onClick={() => void directInsert(code, `已直输验证码 ${code}`)}>直输</button>
                        </div>
                      ))}
                      {m.verificationLinks.slice(0, 3).map((link, idx) => (
                        <div key={link} className="tenv-link-badge">
                          <span className="tenv-geo-sub">验证链接 #{idx + 1}</span>
                          <button type="button" className="btn ghost xs" onClick={() => void copyText(link, "已复制验证链接")}>复制</button>
                          <button type="button" className="btn primary xs" disabled={!targetSessionId} onClick={() => void openLinkInTempEnv(link)}>在临时环境打开</button>
                        </div>
                      ))}
                    </div>
                  )}
                  <div className="tenv-mail-preview">{expanded ? m.textBody : m.textPreview}</div>
                </div>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
