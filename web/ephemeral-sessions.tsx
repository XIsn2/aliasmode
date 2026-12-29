import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import {
  fetchSavedProxies,
  generateTempSecretTotp,
  type TempSecretPolicy,
  type TempSecretType,
  type EphemeralStatus,
  type SavedProxyView,
  type UiTempEnvAuditEvent,
  type TempSecretMetadata,
  type UiCleanupReceipt,
  type UiEphemeralSession,
  type UiProfile,
  type UiTempEnvSession,
} from "./api.ts";

function formatCountdown(expiresAt: number, now: number, terminal: boolean): string {
  if (terminal) return "—";
  const diffSec = Math.max(0, Math.floor((expiresAt - now) / 1000));
  if (diffSec === 0) return "已到期";
  const h = Math.floor(diffSec / 3600);
  const m = Math.floor((diffSec % 3600) / 60);
  const s = diffSec % 60;
  if (h > 0) return `${h}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

function formatDateTime(ts: number): string {
  if (!ts) return "—";
  const d = new Date(ts);
  return `${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

function ephemeralStatusMeta(status: EphemeralStatus): { text: string; tone: "ok" | "warn" | "bad" | "muted" | "accent" } {
  switch (status) {
    case "RUNNING": return { text: "运行中", tone: "ok" };
    case "CREATING":
    case "REQUESTED": return { text: "启动中", tone: "accent" };
    case "STOPPED": return { text: "已停止（待销毁）", tone: "warn" };
    case "STOP_REQUESTED":
    case "STOPPING":
    case "PURGING":
    case "VERIFYING": return { text: "正在清理", tone: "accent" };
    case "PURGED": return { text: "已销毁", tone: "muted" };
    case "EXPIRED": return { text: "TTL 到期", tone: "warn" };
    case "ORPHAN_SUSPECTED":
    case "CLEANUP_RETRY": return { text: "清理重试中", tone: "warn" };
    case "FAILED_CLEANUP": return { text: "清理失败", tone: "bad" };
    default: return { text: status, tone: "muted" };
  }
}

function tempSecretStatusMeta(status: TempSecretMetadata["status"]): { text: string; tone: "ok" | "warn" | "bad" | "muted" | "accent" } {
  switch (status) {
    case "AVAILABLE": return { text: "可用", tone: "ok" };
    case "RESERVED": return { text: "锁定消费中", tone: "accent" };
    case "CONSUMED": return { text: "已消费（待终态）", tone: "warn" };
    case "DISPOSE_PENDING": return { text: "清理中", tone: "warn" };
    case "DISPOSED": return { text: "已销毁", tone: "muted" };
    case "EXPIRED": return { text: "已过期作废", tone: "muted" };
    case "DISPOSE_RETRY": return { text: "销毁重试", tone: "warn" };
    case "DISPOSE_FAILED": return { text: "销毁异常", tone: "bad" };
    default: return { text: status, tone: "muted" };
  }
}

const SECRET_TYPE_LABELS: Record<TempSecretType, string> = {
  cookie: "一次性 Cookie",
  login_token: "登录 Token",
  api_token: "API Token",
  proxy_credential: "代理凭证",
  import_file: "一次性导入文件",
  password: "账号密码（零明文）",
  totp: "2FA 验证码（TOTP）",
};

const DISPOSE_POLICY_LABELS: Record<TempSecretPolicy, string> = {
  after_read: "首次读取后销毁",
  after_success: "使用/注入后销毁",
  after_close: "关闭窗口后销毁",
  after_expire: "超时自动销毁",
};

const CATEGORY_LABELS: Record<string, string> = {
  browser_user_data: "浏览器用户数据目录",
  downloads: "下载文件",
  screenshots: "截图文件",
  upload_staging: "上传暂存",
  traces: "Trace 记录",
  crash_dumps: "崩溃转储",
  logs: "运行日志",
  secrets: "绑定临时凭证",
  root: "会话根目录",
  residual_files: "残留文件",
};

export function EphemeralRosterView(props: {
  sessions: UiEphemeralSession[];
  loading: boolean;
  busyId: string | null;
  filter: "all" | "running" | "purged" | "error";
  onStart: (sessionId: string) => void;
  onComplete: (sessionId: string) => void;
  onViewReceipt: (sessionId: string) => void;
  onOpenInjectForSession: (session: UiEphemeralSession) => void;
  onOpenCreate: () => void;
}) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, []);

  const visible = useMemo(() => {
    return props.sessions.filter((s) => {
      if (props.filter === "running") return s.status === "RUNNING" || s.status === "CREATING" || s.status === "STOPPED";
      if (props.filter === "purged") return s.status === "PURGED";
      if (props.filter === "error") return s.status === "CLEANUP_RETRY" || s.status === "FAILED_CLEANUP" || s.status === "ORPHAN_SUSPECTED";
      return true;
    });
  }, [props.sessions, props.filter]);

  const runningCount = props.sessions.filter((s) => s.status === "RUNNING").length;
  const purgedCount = props.sessions.filter((s) => s.status === "PURGED").length;

  return (
    <>
      <div className="ephemeral-notice-bar">
        <span className="ephemeral-notice-dot" aria-hidden="true" />
        <span>
          <strong>隔离磁盘沙箱</strong>：每个短期环境拥有独立数据目录、下载区与崩溃转储；默认关闭即毁，永不进入回收站、不触发云同步、不出现在同步器（承诺受控范围内的逻辑销毁）。
        </span>
      </div>
      <div className="tablewrap">
        <table className="profile-table ephemeral-table">
          <thead>
            <tr>
              <th style={{ minWidth: 190 }}>环境名称 / 会话 ID</th>
              <th style={{ minWidth: 120 }}>状态</th>
              <th style={{ minWidth: 100 }}>存储介质</th>
              <th style={{ minWidth: 105 }}>剩余 TTL</th>
              <th style={{ minWidth: 120 }}>退出策略</th>
              <th style={{ minWidth: 145 }}>代理</th>
              <th style={{ minWidth: 250 }}>操作</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((s) => {
              const st = s.status === "PURGED" && s.lastError
                ? { text: "启动失败（已回滚）", tone: "bad" as const }
                : ephemeralStatusMeta(s.status);
              const isTerminal = s.status === "PURGED" || s.status === "FAILED_CLEANUP";
              const isBusy = props.busyId === s.sessionId;
              return (
                <tr key={s.sessionId}>
                  <td>
                    <div className="eph-name-main">
                      <span>{s.name || "短期环境"}</span>
                      <span className="eph-engine-tag">{s.engine === "firefox" ? "Firefox" : "Chromium"}</span>
                    </div>
                    <div className="eph-sub-id">{s.sessionId}</div>
                  </td>
                  <td>
                    <span className={`eph-badge ${st.tone}`}>{st.text}</span>
                    {s.status === "PURGED" && s.lastError && (
                      <div className="eph-sub-warn">{s.lastError}</div>
                    )}
                    {s.retryCount > 0 && s.status !== "PURGED" && (
                      <div className="eph-sub-warn">重试 {s.retryCount} 次</div>
                    )}
                  </td>
                  <td>
                    <span className="eph-backing-pill">隔离磁盘</span>
                  </td>
                  <td className="mono">
                    {formatCountdown(s.expiresAt, now, isTerminal || s.status === "PURGING" || s.status === "VERIFYING")}
                  </td>
                  <td>
                    <span className="eph-policy-txt">{s.deleteOnStop ? "关闭浏览器即毁" : "TTL 内可重开"}</span>
                  </td>
                  <td className="mono">{s.proxyLabel || "直连（无代理）"}</td>
                  <td>
                    <div className="eph-actions">
                      {s.status === "STOPPED" && (
                        <button
                          type="button"
                          className="btn xs primary"
                          disabled={isBusy}
                          onClick={() => props.onStart(s.sessionId)}
                        >
                          启动
                        </button>
                      )}
                      {s.status === "RUNNING" && (
                        <button
                          type="button"
                          className="btn xs"
                          disabled={isBusy}
                          onClick={() => props.onOpenInjectForSession(s)}
                        >
                          注入凭证
                        </button>
                      )}
                      {s.status !== "PURGED" && (
                        <button
                          type="button"
                          className="btn xs danger"
                          disabled={isBusy}
                          onClick={() => props.onComplete(s.sessionId)}
                        >
                          {isBusy ? "清理中…" : "结束并销毁"}
                        </button>
                      )}
                      {(s.receiptId || s.status === "PURGED" || s.status === "FAILED_CLEANUP" || s.status === "CLEANUP_RETRY") && (
                        <button
                          type="button"
                          className="btn xs ghost"
                          onClick={() => props.onViewReceipt(s.sessionId)}
                        >
                          清理回执
                        </button>
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {!props.loading && visible.length === 0 && (
              <tr>
                <td colSpan={7} className="empty">
                  <div className="emptystate">
                    <b>暂无短期环境会话</b>
                    <p>短期环境用于一次性测试、高风险浏览或自动化任务，结束或到期后会自动彻底清除本地会话目录与残留。</p>
                    <button type="button" className="btn primary" onClick={props.onOpenCreate}>
                      + 创建短期环境
                    </button>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <footer className="statusbar">
        <span className="stat"><b className="stat-num">{props.sessions.length}</b> 条短期记录</span>
        <span className="stat"><b className="stat-num">{runningCount}</b> 运行中</span>
        <span className="stat"><b className="stat-num">{purgedCount}</b> 已彻底销毁</span>
      </footer>
    </>
  );
}

export function TempSecretsView(props: {
  secrets: TempSecretMetadata[];
  loading: boolean;
  busyId: string | null;
  filter: "all" | "available" | "disposed";
  runningTempSessions?: UiTempEnvSession[];
  onInjectToTempEnv?: (secret: TempSecretMetadata, sessionId: string) => Promise<void>;
  onOpenInjectForSecret: (secret: TempSecretMetadata) => void;
  onDisposeNow: (secretId: string) => void;
  onViewAudit: (secret: TempSecretMetadata) => void;
  onOpenCreate: () => void;
  onNotice?: (msg: string) => void;
  onError?: (msg: string) => void;
}) {
  const [now, setNow] = useState(Date.now());
  const [totpReveals, setTotpReveals] = useState<Record<string, { code: string; hideAt: number; validUntil: number; period: number }>>({});
  const [injectPickerId, setInjectPickerId] = useState<string | null>(null);

  useEffect(() => {
    const id = window.setInterval(() => {
      const ts = Date.now();
      setNow(ts);
      setTotpReveals((prev) => {
        let changed = false;
        const next: typeof prev = {};
        for (const [k, v] of Object.entries(prev)) {
          if (v.hideAt <= ts) changed = true;
          else next[k] = v;
        }
        return changed ? next : prev;
      });
    }, 500);
    return () => window.clearInterval(id);
  }, []);

  const handleRevealTotp = async (secretId: string) => {
    try {
      const res = await generateTempSecretTotp(secretId);
      if (!res.ok || !res.code) throw new Error(res.error || "生成验证码失败");
      const hideAt = Date.now() + 8000;
      setTotpReveals((prev) => ({
        ...prev,
        [secretId]: {
          code: res.code!,
          hideAt,
          validUntil: res.validUntil ?? (Date.now() + 30_000),
          period: res.period ?? 30,
        },
      }));
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    }
  };

  const copyText = (text: string, label: string) => {
    void navigator.clipboard?.writeText(text).then(
      () => props.onNotice?.(`已复制 ${label}`),
      () => props.onError?.(`复制 ${label} 失败`),
    );
  };

  const runningChromiumTemps = (props.runningTempSessions ?? []).filter(
    (s) => s.status === "RUNNING" && (s.engine ?? "chromium") === "chromium",
  );

  const visible = useMemo(() => {
    return props.secrets.filter((s) => {
      if (props.filter === "available") return s.status === "AVAILABLE" || s.status === "RESERVED" || s.status === "CONSUMED";
      if (props.filter === "disposed") return s.status === "DISPOSED" || s.status === "EXPIRED";
      return true;
    });
  }, [props.secrets, props.filter]);

  const availCount = props.secrets.filter((s) => s.status === "AVAILABLE").length;
  const disposedCount = props.secrets.filter((s) => s.status === "DISPOSED").length;

  return (
    <>
      <div className="ephemeral-notice-bar secret">
        <span className="ephemeral-notice-dot secret" aria-hidden="true" />
        <span>
          <strong>零明文内存保险箱（SecretBroker + TOTP）</strong>：敏感原文与 2FA 密钥仅驻留进程内存，界面仅暴露 <code>{"{{vault:id}}"}</code> 句柄；验证码 8 秒自动隐匿，消费或销毁瞬间覆写清零。
        </span>
      </div>
      <div className="tablewrap">
        <table className="profile-table ephemeral-table">
          <thead>
            <tr>
              <th style={{ minWidth: 205 }}>名称 / 句柄</th>
              <th style={{ minWidth: 135 }}>对象类型</th>
              <th style={{ minWidth: 135 }}>作用域 / 标签</th>
              <th style={{ minWidth: 120 }}>销毁策略</th>
              <th style={{ minWidth: 80 }}>读取次数</th>
              <th style={{ minWidth: 90 }}>过期倒计时</th>
              <th style={{ minWidth: 95 }}>状态</th>
              <th style={{ minWidth: 260 }}>操作</th>
            </tr>
          </thead>
          <tbody>
            {visible.map((sec) => {
              const st = tempSecretStatusMeta(sec.status);
              const isBusy = props.busyId === sec.secretId;
              const isTerminal = sec.status === "DISPOSED" || sec.status === "EXPIRED";
              const canInjectCookie = !isTerminal && sec.status === "AVAILABLE" && sec.type === "cookie";
              const canInjectText = !isTerminal && (sec.type === "password" || sec.type === "api_token" || sec.type === "login_token" || sec.type === "totp");
              const handleStr = `{{vault:${sec.secretId}}}`;
              const revealed = totpReveals[sec.secretId];
              const hideInSec = revealed ? Math.max(1, Math.ceil((revealed.hideAt - now) / 1000)) : 0;
              const validInSec = revealed ? Math.max(0, Math.ceil((revealed.validUntil - now) / 1000)) : 0;
              return (
                <tr key={sec.secretId}>
                  <td>
                    <div className="eph-name-main">
                      <span>{sec.label || sec.secretId}</span>
                    </div>
                    <button
                      type="button"
                      className="tenv-handle-chip"
                      title="点击复制零明文引用句柄（可粘贴到实时画面直输框）"
                      onClick={() => copyText(handleStr, "零明文句柄")}
                    >
                      {handleStr}
                    </button>
                  </td>
                  <td>
                    <span className="eph-backing-pill">{SECRET_TYPE_LABELS[sec.type] ?? sec.type}</span>
                  </td>
                  <td className="mono">{sec.scope || "—"}</td>
                  <td>
                    <span className="eph-policy-txt">{DISPOSE_POLICY_LABELS[sec.disposePolicy] ?? sec.disposePolicy}</span>
                  </td>
                  <td className="mono">
                    {sec.readCount} / {sec.maxReads}
                  </td>
                  <td className="mono">
                    {formatCountdown(sec.expiresAt, now, isTerminal)}
                  </td>
                  <td>
                    <span className={`eph-badge ${st.tone}`}>{st.text}</span>
                  </td>
                  <td>
                    <div className="eph-actions">
                      {!isTerminal && sec.type === "totp" && (
                        revealed ? (
                          <span className="tenv-totp-pill">
                            <strong>{revealed.code}</strong>
                            <span className="tenv-totp-meta">有效{validInSec}s · {hideInSec}s隐</span>
                            <button type="button" className="btn xs ghost" onClick={() => copyText(revealed.code, "2FA 验证码")}>复制</button>
                          </span>
                        ) : (
                          <button type="button" className="btn xs ghost" disabled={isBusy} onClick={() => void handleRevealTotp(sec.secretId)}>
                            显示验证码
                          </button>
                        )
                      )}
                      {canInjectCookie && (
                        <button
                          type="button"
                          className="btn xs primary"
                          disabled={isBusy}
                          onClick={() => props.onOpenInjectForSecret(sec)}
                        >
                          注入环境
                        </button>
                      )}
                      {canInjectText && props.onInjectToTempEnv && runningChromiumTemps.length > 0 && (
                        injectPickerId === sec.secretId && runningChromiumTemps.length > 1 ? (
                          <select
                            className="be-input tenv-select-sm"
                            defaultValue=""
                            onChange={(e) => {
                              const sid = e.target.value;
                              setInjectPickerId(null);
                              if (sid) void props.onInjectToTempEnv?.(sec, sid);
                            }}
                            onBlur={() => setInjectPickerId(null)}
                          >
                            <option value="">选目标窗口…</option>
                            {runningChromiumTemps.map((s) => (
                              <option key={s.sessionId} value={s.sessionId}>{s.name}</option>
                            ))}
                          </select>
                        ) : (
                          <button
                            type="button"
                            className="btn xs primary"
                            disabled={isBusy}
                            onClick={() => {
                              if (runningChromiumTemps.length === 1) {
                                void props.onInjectToTempEnv?.(sec, runningChromiumTemps[0]!.sessionId);
                              } else {
                                setInjectPickerId(sec.secretId);
                              }
                            }}
                          >
                            直输临时环境
                          </button>
                        )
                      )}
                      {!isTerminal && (
                        <button
                          type="button"
                          className="btn xs danger"
                          disabled={isBusy}
                          onClick={() => props.onDisposeNow(sec.secretId)}
                        >
                          {isBusy ? "清理中…" : "立即销毁"}
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn xs ghost"
                        onClick={() => props.onViewAudit(sec)}
                      >
                        审计
                      </button>
                    </div>
                  </td>
                </tr>
              );
            })}
            {!props.loading && visible.length === 0 && (
              <tr>
                <td colSpan={8} className="empty">
                  <div className="emptystate">
                    <b>暂无零明文凭据对象</b>
                    <p>可存放密码、TOTP 2FA 密钥、一次性 Cookie、Token 或代理凭证，支持句柄引用与 8 秒自动隐匿。</p>
                    <button type="button" className="btn primary" onClick={props.onOpenCreate}>
                      + 新增零明文凭据
                    </button>
                  </div>
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <footer className="statusbar">
        <span className="stat"><b className="stat-num">{props.secrets.length}</b> 条凭证记录</span>
        <span className="stat"><b className="stat-num">{availCount}</b> 可消费</span>
        <span className="stat"><b className="stat-num">{disposedCount}</b> 已销毁</span>
      </footer>
    </>
  );
}

export function CreateEphemeralModal(props: {
  open: boolean;
  tempSecrets: TempSecretMetadata[];
  onClose: () => void;
  onCreate: (input: {
    name?: string;
    engine: "chromium" | "firefox";
    ttlSeconds: number;
    deleteOnStop: boolean;
    savedProxyId?: string;
    proxySecretId?: string;
    cookieSecretIds?: string[];
    autoStart: boolean;
  }) => Promise<void>;
}) {
  const [name, setName] = useState("");
  const [engine, setEngine] = useState<"chromium" | "firefox">("chromium");
  const [ttlMinutes, setTtlMinutes] = useState(30);
  const [deleteOnStop, setDeleteOnStop] = useState(true);
  const [autoStart, setAutoStart] = useState(true);
  const [proxyMode, setProxyMode] = useState<"none" | "saved" | "temp">("none");
  const [savedProxies, setSavedProxies] = useState<SavedProxyView[]>([]);
  const [savedProxyId, setSavedProxyId] = useState("");
  const [proxySecretId, setProxySecretId] = useState("");
  const [selectedCookies, setSelectedCookies] = useState<Set<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!props.open) return;
    setErr("");
    void fetchSavedProxies()
      .then((list) => setSavedProxies(list))
      .catch(() => setSavedProxies([]));
  }, [props.open]);

  if (!props.open) return null;

  const availableProxySecrets = props.tempSecrets.filter(
    (s) => s.type === "proxy_credential" && s.status === "AVAILABLE",
  );
  const availableCookieSecrets = props.tempSecrets.filter(
    (s) => s.type === "cookie" && s.status === "AVAILABLE",
  );

  const submit = async () => {
    if (busy) return;
    setErr("");
    setBusy(true);
    try {
      await props.onCreate({
        ...(name.trim() ? { name: name.trim() } : {}),
        engine,
        ttlSeconds: Math.max(1, Math.min(1440, ttlMinutes)) * 60,
        deleteOnStop,
        autoStart,
        ...(proxyMode === "saved" && savedProxyId ? { savedProxyId } : {}),
        ...(proxyMode === "temp" && proxySecretId ? { proxySecretId } : {}),
        ...(selectedCookies.size > 0 ? { cookieSecretIds: [...selectedCookies] } : {}),
      });
      setName("");
      setSelectedCookies(new Set());
      props.onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="modal-backdrop" onClick={() => !busy && props.onClose()}>
      <div className="modal eph-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <span>创建短期环境</span>
          <button type="button" className="modal-close" aria-label="关闭" onClick={() => !busy && props.onClose()}>✕</button>
        </div>
        <div className="modal-body">
          {err && <div className="modal-err">{err}</div>}
          <label className="fld">
            <span>环境名称 <span className="muted">（可选，留空自动生成随机名称）</span></span>
            <input className="input" placeholder="如：短期测试任务 #1" value={name} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="eph-form-row">
            <label className="fld" style={{ flex: 1 }}>
              <span>浏览器内核</span>
              <select className="select" value={engine} onChange={(e) => setEngine(e.target.value as "chromium" | "firefox")}>
                <option value="chromium">MlioNix Chromium（推荐）</option>
                <option value="firefox">Firefox 内核</option>
              </select>
            </label>
            <label className="fld" style={{ flex: 1 }}>
              <span>生命周期 TTL（分钟）</span>
              <div className="eph-ttl-picks">
                {[15, 30, 60, 240].map((m) => (
                  <button
                    key={m}
                    type="button"
                    className={`btn xs${ttlMinutes === m ? " primary" : ""}`}
                    onClick={() => setTtlMinutes(m)}
                  >
                    {m >= 60 ? `${m / 60}h` : `${m}m`}
                  </button>
                ))}
                <input
                  className="input eph-ttl-custom"
                  type="number"
                  min={1}
                  max={1440}
                  value={ttlMinutes}
                  onChange={(e) => setTtlMinutes(Math.max(1, Math.min(1440, Number(e.target.value) || 30)))}
                />
              </div>
            </label>
          </div>
          <div className="fld">
            <span>代理配置</span>
            <div className="eph-radio-row">
              <label><input type="radio" checked={proxyMode === "none"} onChange={() => setProxyMode("none")} /> 不使用代理</label>
              <label><input type="radio" checked={proxyMode === "saved"} onChange={() => setProxyMode("saved")} /> 代理库选择</label>
              <label><input type="radio" checked={proxyMode === "temp"} onChange={() => setProxyMode("temp")} /> 使用临时代理凭证（{availableProxySecrets.length}）</label>
            </div>
            {proxyMode === "saved" && (
              <select className="select" value={savedProxyId} onChange={(e) => setSavedProxyId(e.target.value)}>
                <option value="">请选择代理…</option>
                {savedProxies.map((p) => (
                  <option key={p.id} value={p.id}>{`${p.type}://${p.host}:${p.port}${p.country ? ` (${p.country})` : ""}`}</option>
                ))}
              </select>
            )}
            {proxyMode === "temp" && (
              <select className="select" value={proxySecretId} onChange={(e) => setProxySecretId(e.target.value)}>
                <option value="">请选择一次性代理凭证…</option>
                {availableProxySecrets.map((s) => (
                  <option key={s.secretId} value={s.secretId}>{`${s.label} (${s.scope || s.secretId})`}</option>
                ))}
              </select>
            )}
          </div>
          {availableCookieSecrets.length > 0 && (
            <div className="fld">
              <span>挂载「临时环境」一次性 Cookie <span className="muted">（启动后自动注入并按策略销毁）</span></span>
              <div className="eph-cookie-list">
                {availableCookieSecrets.map((c) => {
                  const checked = selectedCookies.has(c.secretId);
                  return (
                    <label key={c.secretId} className="eph-cookie-item">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => {
                          setSelectedCookies((prev) => {
                            const next = new Set(prev);
                            if (next.has(c.secretId)) next.delete(c.secretId);
                            else next.add(c.secretId);
                            return next;
                          });
                        }}
                      />
                      <span>{c.label}</span>
                      <span className="muted">{c.scope}</span>
                    </label>
                  );
                })}
              </div>
            </div>
          )}
          <div className="eph-checks">
            <label className="eph-check-item">
              <input type="checkbox" checked={deleteOnStop} onChange={(e) => setDeleteOnStop(e.target.checked)} />
              <span>关闭浏览器窗口时立即彻底销毁目录与旁路数据（推荐）</span>
            </label>
            <label className="eph-check-item">
              <input type="checkbox" checked={autoStart} onChange={(e) => setAutoStart(e.target.checked)} />
              <span>创建后立即启动短期环境浏览器</span>
            </label>
          </div>
        </div>
        <div className="modal-foot">
          <span className="muted" style={{ fontSize: 12 }}>目录隔离 · 不入回收站 · 不同步云端</span>
          <span className="spacer" />
          <button type="button" className="btn ghost" disabled={busy} onClick={props.onClose}>取消</button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void submit()}>
            {busy ? "创建中…" : autoStart ? "创建并启动" : "确认创建"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function CreateTempSecretModal(props: {
  open: boolean;
  onClose: () => void;
  onCreate: (input: {
    type: TempSecretType;
    label?: string;
    scope?: string;
    disposePolicy: TempSecretPolicy;
    maxReads: number;
    expiresInSeconds: number;
    payload: string;
    fileName?: string;
  }) => Promise<void>;
}) {
  const [type, setType] = useState<TempSecretType>("cookie");
  const [label, setLabel] = useState("");
  const [scope, setScope] = useState("");
  const [disposePolicy, setTempSecretPolicy] = useState<TempSecretPolicy>("after_success");
  const [maxReads, setMaxReads] = useState(1);
  const [ttlMinutes, setTtlMinutes] = useState(10);
  const [payload, setPayload] = useState("");
  const [fileName, setFileName] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  if (!props.open) return null;

  const onFilePick = async (file: File | null) => {
    if (!file) return;
    setFileName(file.name);
    if (!label.trim()) setLabel(file.name);
    const text = await file.text();
    setPayload(text);
  };

  const submit = async () => {
    if (busy) return;
    setErr("");
    if (!payload.trim()) {
      setErr("请输入或导入敏感内容后再提交");
      return;
    }
    setBusy(true);
    try {
      await props.onCreate({
        type,
        ...(label.trim() ? { label: label.trim() } : {}),
        ...(scope.trim() ? { scope: scope.trim() } : {}),
        disposePolicy,
        maxReads,
        expiresInSeconds: Math.max(1, Math.min(1440, ttlMinutes)) * 60,
        payload,
        ...(fileName ? { fileName } : {}),
      });
      // Immediately clear sensitive inputs in React state.
      setPayload("");
      setLabel("");
      setScope("");
      setFileName("");
      props.onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="modal-backdrop" onClick={() => !busy && props.onClose()}>
      <div className="modal eph-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <span>新增「临时环境」敏感对象</span>
          <button type="button" className="modal-close" aria-label="关闭" onClick={() => !busy && props.onClose()}>✕</button>
        </div>
        <div className="modal-body">
          {err && <div className="modal-err">{err}</div>}
          <div className="eph-form-row">
            <label className="fld" style={{ flex: 1 }}>
              <span>对象类型</span>
              <select
                className="select"
                value={type}
                onChange={(e) => {
                  const nextType = e.target.value as TempSecretType;
                  setType(nextType);
                  if (nextType === "totp") {
                    setMaxReads(50);
                    setTtlMinutes(60);
                    setTempSecretPolicy("after_close");
                  } else if (type === "totp") {
                    setMaxReads(1);
                    setTtlMinutes(10);
                    setTempSecretPolicy("after_success");
                  }
                }}
              >
                <option value="cookie">一次性 Cookie（JSON / Netscape）</option>
                <option value="password">账号密码（零明文 · 遮蔽输入）</option>
                <option value="totp">2FA 验证码密钥（TOTP / Base32 / otpauth://）</option>
                <option value="login_token">登录 Token / 授权码</option>
                <option value="api_token">API Token</option>
                <option value="proxy_credential">一次性代理凭证</option>
                <option value="import_file">一次性导入文件</option>
              </select>
            </label>
            <label className="fld" style={{ flex: 1 }}>
              <span>销毁策略</span>
              <select className="select" value={disposePolicy} onChange={(e) => setTempSecretPolicy(e.target.value as TempSecretPolicy)}>
                <option value="after_success">使用 / 注入成功后销毁（推荐）</option>
                <option value="after_read">首次读取后立即销毁</option>
                <option value="after_close">绑定窗口关闭后销毁</option>
                <option value="after_expire">超时后自动销毁</option>
              </select>
            </label>
          </div>
          <div className="eph-form-row">
            <label className="fld" style={{ flex: 1 }}>
              <span>脱敏显示名称</span>
              <input className="input" placeholder="如：X 账号临时 2FA（勿填原文）" value={label} onChange={(e) => setLabel(e.target.value)} />
            </label>
            <label className="fld" style={{ flex: 1 }}>
              <span>作用域 / 域名 <span className="muted">（可选）</span></span>
              <input className="input" placeholder="如：.x.com" value={scope} onChange={(e) => setScope(e.target.value)} />
            </label>
          </div>
          <div className="eph-form-row">
            <label className="fld" style={{ flex: 1 }}>
              <span>最大允许读取次数</span>
              <input
                className="input"
                type="number"
                min={1}
                max={type === "totp" ? 100 : 10}
                value={maxReads}
                onChange={(e) => setMaxReads(Math.max(1, Math.min(type === "totp" ? 100 : 10, Number(e.target.value) || 1)))}
              />
            </label>
            <label className="fld" style={{ flex: 1 }}>
              <span>有效期（分钟）</span>
              <div className="eph-ttl-picks">
                {[10, 30, 60].map((m) => (
                  <button key={m} type="button" className={`btn xs${ttlMinutes === m ? " primary" : ""}`} onClick={() => setTtlMinutes(m)}>
                    {m}m
                  </button>
                ))}
                <input
                  className="input eph-ttl-custom"
                  type="number"
                  min={1}
                  max={1440}
                  value={ttlMinutes}
                  onChange={(e) => setTtlMinutes(Math.max(1, Math.min(1440, Number(e.target.value) || 10)))}
                />
              </div>
            </label>
          </div>
          {type === "import_file" && (
            <label className="fld">
              <span>选择一次性文件 <span className="muted">（仅读取内容进进程内存，提交后清空输入框）</span></span>
              <input
                type="file"
                onChange={(e) => void onFilePick(e.target.files?.[0] ?? null)}
              />
            </label>
          )}
          <label className="fld">
            <span>敏感原文内容 <span className="muted">（仅驻留进程 RAM，绝不写入 SQLite 或日志）</span></span>
            {type === "password" ? (
              <input
                type="password"
                autoComplete="new-password"
                className="input"
                placeholder="输入登录密码（自动遮蔽，提交后生成 {{vault:id}} 句柄）"
                value={payload}
                onChange={(e) => setPayload(e.target.value)}
              />
            ) : (
              <textarea
                className="input eph-secret-textarea"
                rows={5}
                placeholder={
                  type === "cookie"
                    ? "粘贴 JSON Cookie 数组或 Netscape Cookie 文本…"
                    : type === "totp"
                      ? "粘贴 Base32 密钥（如 JBSWY3DPEHPK3PXP）或 otpauth://totp/... URI"
                      : type === "proxy_credential"
                        ? "如：http://user:pass@1.2.3.4:8080 或 socks5://1.2.3.4:1080:user:pass"
                        : "输入仅限单次使用的敏感 Token / 凭证文本…"
                }
                value={payload}
                onChange={(e) => setPayload(e.target.value)}
              />
            )}
          </label>
        </div>
        <div className="modal-foot">
          <span className="muted" style={{ fontSize: 12 }}>提交后仅在内存保管 · MlioNix 重启自动作废</span>
          <span className="spacer" />
          <button type="button" className="btn ghost" disabled={busy} onClick={props.onClose}>取消</button>
          <button type="button" className="btn primary" disabled={busy} onClick={() => void submit()}>
            {busy ? "录入中…" : "存入内存保险箱"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function InjectSecretModal(props: {
  state: { mode: "bySecret"; secret: TempSecretMetadata } | { mode: "bySession"; session: UiEphemeralSession } | null;
  runningMainProfiles: UiProfile[];
  runningEphemerals: UiEphemeralSession[];
  availableCookieSecrets: TempSecretMetadata[];
  onClose: () => void;
  onInject: (secretId: string, targetKind: "main" | "ephemeral", targetId: string) => Promise<void>;
}) {
  const [targetKind, setTargetKind] = useState<"ephemeral" | "main">("ephemeral");
  const [targetId, setTargetId] = useState("");
  const [selectedSecretId, setSelectedSecretId] = useState("");
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");

  useEffect(() => {
    if (!props.state) return;
    setErr("");
    if (props.state.mode === "bySecret") {
      if (props.runningEphemerals.length > 0) {
        setTargetKind("ephemeral");
        setTargetId(props.runningEphemerals[0]!.sessionId);
      } else {
        setTargetKind("main");
        setTargetId(props.runningMainProfiles[0]?.id ?? "");
      }
    } else {
      setTargetKind("ephemeral");
      setTargetId(props.state.session.sessionId);
      setSelectedSecretId(props.availableCookieSecrets[0]?.secretId ?? "");
    }
  }, [props.state]);

  if (!props.state) return null;

  const secretIdToUse = props.state.mode === "bySecret" ? props.state.secret.secretId : selectedSecretId;

  const submit = async () => {
    if (busy || !secretIdToUse || !targetId) return;
    setErr("");
    setBusy(true);
    try {
      await props.onInject(secretIdToUse, targetKind, targetId);
      props.onClose();
    } catch (error) {
      setErr(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  return createPortal(
    <div className="modal-backdrop" onClick={() => !busy && props.onClose()}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <span>安全注入临时 Cookie</span>
          <button type="button" className="modal-close" aria-label="关闭" onClick={() => !busy && props.onClose()}>✕</button>
        </div>
        <div className="modal-body">
          {err && <div className="modal-err">{err}</div>}
          {props.state.mode === "bySecret" ? (
            <>
              <div className="fld">
                <span>待注入临时凭证</span>
                <div className="eph-picked-card">
                  <strong>{props.state.secret.label}</strong>
                  <span className="muted">{DISPOSE_POLICY_LABELS[props.state.secret.disposePolicy]} · {props.state.secret.scope || props.state.secret.secretId}</span>
                </div>
              </div>
              <div className="fld">
                <span>目标浏览器环境</span>
                <div className="eph-radio-row">
                  <label><input type="radio" checked={targetKind === "ephemeral"} onChange={() => { setTargetKind("ephemeral"); setTargetId(props.runningEphemerals[0]?.sessionId ?? ""); }} /> 运行中短期环境（{props.runningEphemerals.length}）</label>
                  <label><input type="radio" checked={targetKind === "main"} onChange={() => { setTargetKind("main"); setTargetId(props.runningMainProfiles[0]?.id ?? ""); }} /> 运行中主环境（{props.runningMainProfiles.length}）</label>
                </div>
                <select className="select" value={targetId} onChange={(e) => setTargetId(e.target.value)}>
                  <option value="">请选择运行中的目标环境…</option>
                  {targetKind === "ephemeral"
                    ? props.runningEphemerals.map((s) => <option key={s.sessionId} value={s.sessionId}>{s.name} ({s.sessionId})</option>)
                    : props.runningMainProfiles.map((p) => <option key={p.id} value={p.id}>{p.name} (#{p.customNo || p.serial || p.id})</option>)}
                </select>
              </div>
            </>
          ) : (
            <label className="fld">
              <span>选择可用的「临时环境 Cookie」注入到 {props.state.session.name}</span>
              <select className="select" value={selectedSecretId} onChange={(e) => setSelectedSecretId(e.target.value)}>
                <option value="">请选择临时 Cookie…</option>
                {props.availableCookieSecrets.map((s) => (
                  <option key={s.secretId} value={s.secretId}>{s.label} ({s.scope || s.secretId})</option>
                ))}
              </select>
            </label>
          )}
        </div>
        <div className="modal-foot">
          <span className="spacer" />
          <button type="button" className="btn ghost" disabled={busy} onClick={props.onClose}>取消</button>
          <button type="button" className="btn primary" disabled={busy || !secretIdToUse || !targetId} onClick={() => void submit()}>
            {busy ? "注入中…" : "确认注入并销毁凭证"}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function CleanupReceiptModal(props: {
  receipt: UiCleanupReceipt | null;
  onClose: () => void;
}) {
  if (!props.receipt) return null;
  const r = props.receipt;
  return createPortal(
    <div className="modal-backdrop" onClick={props.onClose}>
      <div className="modal eph-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <span>短期环境清理回执</span>
          <button type="button" className="modal-close" aria-label="关闭" onClick={props.onClose}>✕</button>
        </div>
        <div className="modal-body">
          <div className="receipt-grid">
            <div><span className="muted">回执 ID</span><strong className="mono">{r.receiptId}</strong></div>
            <div><span className="muted">会话 ID</span><strong className="mono">{r.sessionId}</strong></div>
            <div><span className="muted">清理结果</span><span className={`eph-badge ${r.status === "purged" ? "ok" : "bad"}`}>{r.status === "purged" ? "已彻底清理 (PURGED)" : r.status}</span></div>
            <div><span className="muted">残留扫描</span><span className={`eph-badge ${r.residueScan === "clean" ? "ok" : "bad"}`}>{r.residueScan === "clean" ? "clean（零残留）" : `检测到 ${r.residualPathsCount} 个残留`}</span></div>
            <div><span className="muted">存储介质</span><span>隔离磁盘 ({r.backingType})</span></div>
            <div><span className="muted">完成时间</span><span className="mono">{formatDateTime(r.purgedAt || r.createdAt)}</span></div>
          </div>
          <div className="fld">
            <span>已清理数据类别</span>
            <div className="receipt-chips">
              {r.deletedCategories.map((c) => (
                <span key={c} className="receipt-chip ok">✓ {CATEGORY_LABELS[c] ?? c}</span>
              ))}
            </div>
          </div>
          {r.failedCategories.length > 0 && (
            <div className="fld">
              <span>未清理 / 失败类别</span>
              <div className="receipt-chips">
                {r.failedCategories.map((c) => (
                  <span key={c} className="receipt-chip bad">✕ {CATEGORY_LABELS[c] ?? c}</span>
                ))}
              </div>
            </div>
          )}
          <div className="muted" style={{ fontSize: 12 }}>
            说明：本回执证明 MlioNix 受控范围内的目录、浏览器本地数据、下载与运行日志已完成逻辑销毁；不包含外部网站服务端留存。
          </div>
        </div>
        <div className="modal-foot">
          <span className="spacer" />
          <button type="button" className="btn primary" onClick={props.onClose}>关闭</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

export function SecretAuditModal(props: {
  secret: TempSecretMetadata | null;
  events: UiTempEnvAuditEvent[];
  onClose: () => void;
}) {
  if (!props.secret) return null;
  return createPortal(
    <div className="modal-backdrop" onClick={props.onClose}>
      <div className="modal eph-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <span>脱敏审计记录 · {props.secret.label}</span>
          <button type="button" className="modal-close" aria-label="关闭" onClick={props.onClose}>✕</button>
        </div>
        <div className="modal-body">
          <div className="audit-list">
            {props.events.map((ev) => (
              <div key={ev.eventId} className="audit-row">
                <div className="audit-main">
                  <strong>{ev.action}</strong>
                  <span className="eph-badge muted">{ev.result}</span>
                  {ev.detailCode && <span className="mono muted">{ev.detailCode}</span>}
                </div>
                <div className="audit-sub mono muted">
                  {formatDateTime(ev.createdAt)} · actor={ev.actor}{ev.receiptId ? ` · ${ev.receiptId}` : ""}
                </div>
              </div>
            ))}
            {props.events.length === 0 && <div className="muted">暂无审计事件</div>}
          </div>
        </div>
        <div className="modal-foot">
          <span className="spacer" />
          <button type="button" className="btn primary" onClick={props.onClose}>关闭</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
