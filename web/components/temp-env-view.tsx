import { useCallback, useEffect, useRef, useState, type MouseEvent, type WheelEvent } from "react";
import { createPortal } from "react-dom";
import {
  clearTempEnvHistory,
  closeTempEnvSession,
  convertTempEnvSession,
  createTempEnvSessions,
  deleteTempEnvHistorySession,
  fetchSavedProxies,
  injectTempSecretToTempEnv,
  listTempEnvSessions,
  runTempEnvSelfCheck,
  sendTempEnvClipboardText,
  sendTempEnvLiveAction,
  setTempEnvHistoryRetention,
  tempEnvLiveStreamUrl,
  type SavedProxyView,
  type TempEnvHistoryRetention,
  type TempSecretMetadata,
  type UiTempEnvSelfCheckReport,
  type UiTempEnvSession,
} from "../api.ts";
import { TempSecretsView } from "../ephemeral-sessions.tsx";
import { TempProxyPoolView } from "./temp-proxy-pool-view.tsx";
import { TempMailboxView } from "./temp-mailbox-view.tsx";
import { TempCaptureView } from "./temp-capture-view.tsx";

type SubTab = "sessions" | "secrets" | "proxy_pool" | "mailbox" | "capture";
type SessionViewMode = "active" | "history";

function isHistorySession(status: UiTempEnvSession["status"]): boolean {
  return status === "PURGED" || status === "CONVERTED" || status === "LAUNCH_FAILED";
}

function statusBadge(status: UiTempEnvSession["status"]): { text: string; tone: "ok" | "warn" | "bad" | "muted" | "accent" } {
  switch (status) {
    case "RUNNING": return { text: "运行中", tone: "ok" };
    case "LAUNCHING": return { text: "启动中", tone: "accent" };
    case "CLOSING": return { text: "销毁中", tone: "warn" };
    case "PURGED": return { text: "已销毁（读回已验证）", tone: "muted" };
    case "CONVERTED": return { text: "已转正", tone: "accent" };
    case "CLEANUP_FAILED": return { text: "清理失败（已入重启队列）", tone: "bad" };
    case "LAUNCH_FAILED": return { text: "启动失败", tone: "bad" };
    default: return { text: status, tone: "muted" };
  }
}

function alignBadge(session: UiTempEnvSession): { text: string; tone: "ok" | "warn" | "muted" } {
  if (session.status === "LAUNCH_FAILED") return { text: "未启动", tone: "muted" };
  if (session.status === "LAUNCHING") return { text: "检测中…", tone: "muted" };
  const st = session.selfCheck?.status ?? session.geoipAlignment?.status ?? "unknown";
  if (st === "aligned") return { text: "已对齐 aligned", tone: "ok" };
  if (st === "partial") return { text: "部分不一致 partial", tone: "warn" };
  return { text: "未验证 unknown", tone: "muted" };
}

export function TempEnvView(props: {
  secrets: TempSecretMetadata[];
  secretsLoading: boolean;
  secretBusyId: string | null;
  secretFilter: "all" | "available" | "disposed";
  onOpenInjectForSecret: (secret: TempSecretMetadata) => void;
  onDisposeSecretNow: (secretId: string) => void;
  onViewSecretAudit: (secret: TempSecretMetadata) => void;
  onOpenCreateSecret: () => void;
  onConvertedProfile?: () => void;
  onNotice?: (msg: string) => void;
  onError?: (msg: string) => void;
}) {
  const [subTab, setSubTab] = useState<SubTab>("sessions");
  const [sessionMode, setSessionMode] = useState<SessionViewMode>("active");
  const [sessions, setSessions] = useState<UiTempEnvSession[]>([]);
  const [historyRetention, setHistoryRetention] = useState<TempEnvHistoryRetention>("7d");
  const [clearHistoryOpen, setClearHistoryOpen] = useState(false);
  const [clearingHistory, setClearingHistory] = useState(false);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [closeTarget, setCloseTarget] = useState<UiTempEnvSession | null>(null);
  const [convertTarget, setConvertTarget] = useState<UiTempEnvSession | null>(null);
  const [convertName, setConvertName] = useState("");
  const [convertGroup, setConvertGroup] = useState("默认分组");
  const [diagTarget, setDiagTarget] = useState<UiTempEnvSession | null>(null);
  const [liveTarget, setLiveTarget] = useState<UiTempEnvSession | null>(null);

  const refreshSessions = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listTempEnvSessions();
      if (res.ok && Array.isArray(res.sessions)) {
        setSessions(res.sessions);
        if (res.historyRetention) setHistoryRetention(res.historyRetention);
      }
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [props]);

  useEffect(() => {
    void refreshSessions();
    const timer = window.setInterval(() => void refreshSessions(), 4500);
    return () => window.clearInterval(timer);
  }, [refreshSessions]);

  const handleConfirmClose = async (session: UiTempEnvSession) => {
    setBusyId(session.sessionId);
    try {
      const res = await closeTempEnvSession(session.sessionId);
      if (!res.ok) throw new Error(res.error || "关闭临时环境失败");
      setCloseTarget(null);
      if (res.session?.cleanupVerified) {
        props.onNotice?.(`临时环境 ${session.name} 已关闭，目录销毁已通过读回验证`);
      } else {
        props.onError?.(`临时环境 ${session.name} 销毁读回验证失败：${res.session?.cleanupError || "已加入重启清理队列"}`);
      }
      await refreshSessions();
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmConvert = async () => {
    if (!convertTarget) return;
    setBusyId(convertTarget.sessionId);
    try {
      const res = await convertTempEnvSession(convertTarget.sessionId, {
        name: convertName.trim() || undefined,
        group: convertGroup.trim() || undefined,
      });
      if (!res.ok) throw new Error(res.error || "转正失败");
      setConvertTarget(null);
      setCloseTarget(null);
      props.onNotice?.(`已转正为正式环境「${res.profile?.name ?? convertName}」，Cookie 与指纹已保留`);
      props.onConvertedProfile?.();
      await refreshSessions();
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleRerunSelfCheck = async (session: UiTempEnvSession) => {
    setBusyId(session.sessionId);
    try {
      const res = await runTempEnvSelfCheck(session.sessionId);
      if (!res.ok) throw new Error(res.error || "自检失败");
      if (res.session) setDiagTarget(res.session);
      await refreshSessions();
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleDeleteHistoryOne = async (sessionId: string) => {
    setBusyId(sessionId);
    try {
      const res = await deleteTempEnvHistorySession(sessionId);
      if (!res.ok) throw new Error(res.error || "删除历史记录失败");
      setSessions((prev) => prev.filter((s) => s.sessionId !== sessionId));
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmClearHistory = async () => {
    if (clearingHistory) return;
    setClearingHistory(true);
    try {
      const res = await clearTempEnvHistory();
      if (!res.ok) throw new Error(res.error || "清空历史失败");
      setClearHistoryOpen(false);
      props.onNotice?.(`已清空 ${res.deleted ?? 0} 条历史记录（保留无敏审计回执 30 天）`);
      await refreshSessions();
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setClearingHistory(false);
    }
  };

  const handleRetentionChange = async (val: TempEnvHistoryRetention) => {
    setHistoryRetention(val);
    try {
      const res = await setTempEnvHistoryRetention(val);
      if (!res.ok) throw new Error(res.error || "保存保留策略失败");
      if ((res.pruned ?? 0) > 0) {
        props.onNotice?.(`已更新保留策略并自动清理 ${res.pruned} 条过期记录`);
        await refreshSessions();
      } else {
        props.onNotice?.("历史记录保留策略已更新");
      }
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    }
  };

  const handleInjectToTempEnv = async (secret: TempSecretMetadata, sessionId: string) => {
    try {
      const res = await injectTempSecretToTempEnv(secret.secretId, sessionId);
      if (!res.ok) throw new Error(res.error || "直输失败");
      props.onNotice?.(res.burned ? "凭据已直输到目标窗口并立即销毁" : "凭据已直输到目标窗口焦点框");
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    }
  };

  const runningCount = sessions.filter((s) => s.status === "RUNNING" || s.status === "LAUNCHING").length;
  const activeSessions = sessions.filter((s) => !isHistorySession(s.status));
  const historySessions = sessions.filter((s) => isHistorySession(s.status));
  const visibleSessions = sessionMode === "active" ? activeSessions : historySessions;

  return (
    <div className="tenv-root">
      <div className="tenv-topbar">
        <div className="tenv-subtabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "sessions"}
            className={`tenv-subtab${subTab === "sessions" ? " active" : ""}`}
            onClick={() => setSubTab("sessions")}
          >
            临时会话
            {runningCount > 0 && <span className="tenv-count">{runningCount}</span>}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "secrets"}
            className={`tenv-subtab${subTab === "secrets" ? " active" : ""}`}
            onClick={() => setSubTab("secrets")}
          >
            零明文凭据
            {props.secrets.filter((s) => s.status === "AVAILABLE").length > 0 && (
              <span className="tenv-count">{props.secrets.filter((s) => s.status === "AVAILABLE").length}</span>
            )}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "proxy_pool"}
            className={`tenv-subtab${subTab === "proxy_pool" ? " active" : ""}`}
            onClick={() => setSubTab("proxy_pool")}
          >
            省流代理
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "mailbox"}
            className={`tenv-subtab${subTab === "mailbox" ? " active" : ""}`}
            onClick={() => setSubTab("mailbox")}
          >
            测试邮箱
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "capture"}
            className={`tenv-subtab${subTab === "capture" ? " active" : ""}`}
            onClick={() => setSubTab("capture")}
          >
            抓包逆向
          </button>
        </div>

        <div className="tenv-topbar-actions">
          {subTab === "sessions" ? (
            <>
              <button type="button" className="btn ghost sm" disabled={loading} onClick={() => void refreshSessions()}>
                {loading ? "刷新中…" : "刷新"}
              </button>
              <button type="button" className="btn primary sm" onClick={() => setCreateOpen(true)}>
                + 一键启动临时环境
              </button>
            </>
          ) : subTab === "secrets" ? (
            <button type="button" className="btn primary sm" onClick={props.onOpenCreateSecret}>
              + 新增零明文凭据
            </button>
          ) : null}
        </div>
      </div>

      {subTab === "capture" ? (
        <TempCaptureView
          runningTempSessions={activeSessions.filter((s) => s.status === "RUNNING" && (s.engine ?? "chromium") === "chromium")}
          onNotice={props.onNotice}
          onError={props.onError}
        />
      ) : subTab === "mailbox" ? (
        <TempMailboxView
          runningTempSessions={activeSessions.filter((s) => s.status === "RUNNING" && (s.engine ?? "chromium") === "chromium")}
          onNotice={props.onNotice}
          onError={props.onError}
        />
      ) : subTab === "proxy_pool" ? (
        <TempProxyPoolView onNotice={props.onNotice} onError={props.onError} />
      ) : subTab === "secrets" ? (
        <TempSecretsView
          secrets={props.secrets}
          loading={props.secretsLoading}
          busyId={props.secretBusyId}
          filter={props.secretFilter}
          runningTempSessions={activeSessions}
          onInjectToTempEnv={handleInjectToTempEnv}
          onOpenInjectForSecret={props.onOpenInjectForSecret}
          onDisposeNow={props.onDisposeSecretNow}
          onViewAudit={props.onViewSecretAudit}
          onOpenCreate={props.onOpenCreateSecret}
          onNotice={props.onNotice}
          onError={props.onError}
        />
      ) : (
        <div className="tenv-body">
          <div className="tenv-banner">
            <strong>临时环境（会话隔离 · 失败关闭 · 原子对齐）</strong>：不占正式环境配额、不进主列表与回收站；绑定代理时启动前先测活，不可用直接阻断绝不直连；关闭后彻底删除临时目录并读回验证，支持随时「转正」保留登录态。
          </div>

          <div className="tenv-filter-bar">
            <div className="tenv-seg-group" role="tablist" aria-label="会话视图切换">
              <button
                type="button"
                role="tab"
                aria-selected={sessionMode === "active"}
                className={`tenv-seg-btn${sessionMode === "active" ? " active" : ""}`}
                onClick={() => setSessionMode("active")}
              >
                运行中 / 异常 <span className="tenv-seg-num">{activeSessions.length}</span>
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={sessionMode === "history"}
                className={`tenv-seg-btn${sessionMode === "history" ? " active" : ""}`}
                onClick={() => setSessionMode("history")}
              >
                历史记录 <span className="tenv-seg-num">{historySessions.length}</span>
              </button>
            </div>

            {sessionMode === "history" && (
              <div className="tenv-filter-right">
                <label className="tenv-inline-label">
                  <span>自动过期</span>
                  <select
                    className="be-input tenv-select-sm"
                    value={historyRetention}
                    onChange={(e) => void handleRetentionChange(e.target.value as TempEnvHistoryRetention)}
                  >
                    <option value="24h">24 小时</option>
                    <option value="7d">7 天（默认）</option>
                    <option value="30d">30 天</option>
                    <option value="manual">仅手动清理</option>
                  </select>
                </label>
                <button
                  type="button"
                  className="btn ghost sm"
                  disabled={historySessions.length === 0 || clearingHistory}
                  onClick={() => setClearHistoryOpen(true)}
                >
                  一键清空历史
                </button>
              </div>
            )}
          </div>

          {visibleSessions.length === 0 ? (
            <div className="tenv-empty">
              <b>{sessionMode === "active" ? "当前无运行中的临时环境" : "暂无历史记录"}</b>
              <p>
                {sessionMode === "active"
                  ? "点击右上角「一键启动临时环境」，无需命名即可快速拉起独立指纹会话（单次最多 25 个）。"
                  : "已销毁、已转正与启动失败的记录会在此保留，支持一键清空或按周期自动过期。"}
              </p>
              {sessionMode === "active" && (
                <button type="button" className="btn primary sm" onClick={() => setCreateOpen(true)}>
                  立即启动临时环境
                </button>
              )}
            </div>
          ) : (
            <div className="tenv-table-wrap">
              <table className="tenv-table">
                <thead>
                  <tr>
                    <th>临时会话</th>
                    <th>引擎 / OS / 策略</th>
                    <th>代理与出口 GeoIP</th>
                    <th>自检对齐徽章</th>
                    <th>状态</th>
                    <th style={{ textAlign: "right" }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleSessions.map((s) => {
                    const st = statusBadge(s.status);
                    const al = alignBadge(s);
                    const isRunning = s.status === "RUNNING" || s.status === "LAUNCHING";
                    const engine = s.engine === "firefox" ? "firefox" : "chromium";
                    const idleMinutes = s.idleTtlMs && s.idleTtlMs > 0 ? Math.round(s.idleTtlMs / 60_000) : 0;
                    return (
                      <tr key={s.sessionId}>
                        <td>
                          <div className="tenv-name-cell">
                            <strong>{s.name}</strong>
                            <span className="tenv-sid">{s.sessionId}</span>
                          </div>
                        </td>
                        <td>
                          <div className="tenv-chip-group">
                            <span className={`tenv-chip ${engine === "firefox" ? "is-warn" : "is-accent"}`}>
                              {engine === "firefox" ? "Firefox" : "Chromium"}
                            </span>
                            <span className="tenv-chip is-muted">{s.os.toUpperCase()}</span>
                            {s.headless && <span className="tenv-chip is-muted">无头</span>}
                            {s.cdpStealthActive && (
                              <span className="tenv-chip is-ok" title={`双 CDP 跨 Worker 同步已激活（已同步 ${s.cdpSyncedTargets ?? 0} 个目标）`}>
                                Worker 同步
                              </span>
                            )}
                            {idleMinutes > 0 && (
                              <span className="tenv-chip is-muted" title="连续无操作超过此时长将自动关闭并销毁">
                                空闲 {idleMinutes}m 回收
                              </span>
                            )}
                          </div>
                        </td>
                        <td>
                          <div className="tenv-proxy-cell">
                            <span>{s.proxySummary}</span>
                            {s.geoipAlignment?.countryCode && (
                              <span className="tenv-geo-sub">
                                {s.geoipAlignment.countryCode} · {s.geoipAlignment.resolvedTimezone} · {s.geoipAlignment.resolvedLocale}
                              </span>
                            )}
                          </div>
                        </td>
                        <td>
                          <button
                            type="button"
                            className={`tenv-align-badge tone-${al.tone}`}
                            title="点击查看只读自检逐项对照报告"
                            onClick={() => setDiagTarget(s)}
                          >
                            {al.text}
                          </button>
                        </td>
                        <td>
                          <span className={`tenv-status tone-${st.tone}`}>{st.text}</span>
                        </td>
                        <td style={{ textAlign: "right" }}>
                          <div className="tenv-row-actions">
                            {isRunning && (
                              <>
                                {engine === "chromium" && s.status === "RUNNING" && (
                                  <button
                                    type="button"
                                    className="btn ghost sm"
                                    disabled={busyId === s.sessionId}
                                    onClick={() => setLiveTarget(s)}
                                  >
                                    实时画面
                                  </button>
                                )}
                                <button
                                  type="button"
                                  className="btn ghost sm"
                                  disabled={busyId === s.sessionId}
                                  onClick={() => {
                                    setConvertTarget(s);
                                    setConvertName(`${s.name}-已转正`);
                                    setConvertGroup("默认分组");
                                  }}
                                >
                                  转正
                                </button>
                                <button
                                  type="button"
                                  className="btn danger sm"
                                  disabled={busyId === s.sessionId}
                                  onClick={() => setCloseTarget(s)}
                                >
                                  关闭并销毁
                                </button>
                              </>
                            )}
                            {!isRunning && s.convertedProfileId && (
                              <span className="tenv-converted-tag">正式 ID: {s.convertedProfileId}</span>
                            )}
                            {isHistorySession(s.status) && (
                              <button
                                type="button"
                                className="btn ghost xs"
                                disabled={busyId === s.sessionId}
                                onClick={() => void handleDeleteHistoryOne(s.sessionId)}
                              >
                                删除
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {clearHistoryOpen && createPortal(
        <div className="cache-modal-backdrop" role="dialog" aria-modal="true" onMouseDown={(e) => { if (e.target === e.currentTarget && !clearingHistory) setClearHistoryOpen(false); }}>
          <div className="cache-modal-card" style={{ width: "min(440px, 92vw)" }}>
            <div className="cache-modal-head">
              <h3>清空历史记录</h3>
              <button type="button" className="cache-modal-x" disabled={clearingHistory} onClick={() => setClearHistoryOpen(false)}>×</button>
            </div>
            <div className="cache-modal-body">
              <p className="cache-modal-desc">
                将删除 <strong>{historySessions.length}</strong> 条已结束记录（已销毁 / 已转正 / 启动失败），不会影响运行中或清理异常会话；底层无敏销毁审计回执将继续保留 30 天。
              </p>
            </div>
            <div className="cache-modal-foot">
              <button type="button" className="btn ghost sm" disabled={clearingHistory} onClick={() => setClearHistoryOpen(false)}>取消</button>
              <button type="button" className="btn primary sm" disabled={clearingHistory} onClick={() => void handleConfirmClearHistory()}>
                {clearingHistory ? "清空中…" : "确认清空"}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {createOpen && (
        <CreateTempEnvModal
          onClose={() => setCreateOpen(false)}
          onCreated={async (createdList) => {
            setCreateOpen(false);
            props.onNotice?.(`已成功启动 ${createdList.length} 个临时环境`);
            await refreshSessions();
          }}
          onError={(err) => props.onError?.(err)}
        />
      )}

      {closeTarget && createPortal(
        <div className="cache-modal-backdrop" role="dialog" aria-modal="true" onMouseDown={(e) => { if (e.target === e.currentTarget && !busyId) setCloseTarget(null); }}>
          <div className="cache-modal-card">
            <div className="cache-modal-head">
              <h3>关闭并销毁临时环境</h3>
              <button type="button" className="cache-modal-x" disabled={!!busyId} onClick={() => setCloseTarget(null)}>×</button>
            </div>
            <div className="cache-modal-body">
              <p className="cache-modal-lead">
                确定要关闭 <strong>{closeTarget.name}</strong> 吗？
              </p>
              <div className="cache-modal-warn">
                <p><strong>不可恢复</strong>：关闭后将立即彻底删除临时数据目录、Cookie 与浏览记录并执行读回验证，<strong>不进入回收站</strong>。</p>
                <p style={{ margin: 0 }}>浏览器下载到系统「下载」文件夹的文件将被保留。如需保留当前登录态，请点击下方「转为正式环境」。</p>
              </div>
            </div>
            <div className="cache-modal-foot">
              <button type="button" className="btn ghost sm" disabled={!!busyId} onClick={() => setCloseTarget(null)}>取消</button>
              <button
                type="button"
                className="btn ghost sm"
                disabled={!!busyId}
                onClick={() => {
                  const target = closeTarget;
                  setCloseTarget(null);
                  setConvertTarget(target);
                  setConvertName(`${target.name}-已转正`);
                  setConvertGroup("默认分组");
                }}
              >
                转为正式环境
              </button>
              <button
                type="button"
                className="btn primary sm"
                disabled={!!busyId}
                onClick={() => void handleConfirmClose(closeTarget)}
              >
                {busyId === closeTarget.sessionId ? "正在销毁并验证…" : "确认销毁"}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {convertTarget && createPortal(
        <div className="cache-modal-backdrop" role="dialog" aria-modal="true" onMouseDown={(e) => { if (e.target === e.currentTarget && !busyId) setConvertTarget(null); }}>
          <div className="cache-modal-card">
            <div className="cache-modal-head">
              <h3>转为正式环境</h3>
              <button type="button" className="cache-modal-x" disabled={!!busyId} onClick={() => setConvertTarget(null)}>×</button>
            </div>
            <div className="cache-modal-body">
              <p className="cache-modal-desc">
                将把 <strong>{convertTarget.name}</strong> 的钉死硬件指纹（OS、UA、分辨率、噪声种子）、代理配置及实时 Cookie / 登录态迁移至「主环境」列表，并清理临时目录。
              </p>
              <label className="tenv-field">
                <span>正式环境名称</span>
                <input className="be-input" value={convertName} onChange={(e) => setConvertName(e.target.value)} />
              </label>
              <label className="tenv-field">
                <span>目标分组</span>
                <input className="be-input" value={convertGroup} onChange={(e) => setConvertGroup(e.target.value)} />
              </label>
            </div>
            <div className="cache-modal-foot">
              <button type="button" className="btn ghost sm" disabled={!!busyId} onClick={() => setConvertTarget(null)}>取消</button>
              <button type="button" className="btn primary sm" disabled={!!busyId} onClick={() => void handleConfirmConvert()}>
                {busyId === convertTarget.sessionId ? "正在转正…" : "确认转正"}
              </button>
            </div>
          </div>
        </div>,
        document.body,
      )}

      {diagTarget && (
        <SelfCheckModal
          session={diagTarget}
          busy={busyId === diagTarget.sessionId}
          onClose={() => setDiagTarget(null)}
          onRerun={() => void handleRerunSelfCheck(diagTarget)}
        />
      )}

      {liveTarget && (
        <TempEnvLiveModal
          session={liveTarget}
          onClose={() => setLiveTarget(null)}
          onNotice={props.onNotice}
          onError={props.onError}
        />
      )}
    </div>
  );
}

function CreateTempEnvModal(props: {
  onClose: () => void;
  onCreated: (sessions: UiTempEnvSession[]) => void;
  onError: (err: string) => void;
}) {
  const [os, setOs] = useState<"win" | "mac" | "linux">("win");
  const [engine, setEngine] = useState<"chromium" | "firefox">("chromium");
  const [idleTtlMinutes, setIdleTtlMinutes] = useState(0);
  const [savedProxies, setSavedProxies] = useState<SavedProxyView[]>([]);
  const [savedProxyId, setSavedProxyId] = useState("");
  const [enableTrafficSplit, setEnableTrafficSplit] = useState(true);
  const [urlsText, setUrlsText] = useState("");
  const [count, setCount] = useState(1);
  const [headless, setHeadless] = useState(false);
  const [explicitLocale, setExplicitLocale] = useState("");
  const [explicitTimezone, setExplicitTimezone] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [localErr, setLocalErr] = useState<string | null>(null);

  useEffect(() => {
    void fetchSavedProxies()
      .then((res) => { if (Array.isArray(res)) setSavedProxies(res); })
      .catch(() => {});
  }, []);

  const handleSubmit = async () => {
    setLocalErr(null);
    const urls = urlsText
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (urls.length > 10) {
      setLocalErr("起始网址最多支持 10 个");
      return;
    }
    setSubmitting(true);
    try {
      const usePool = savedProxyId === "__temp_pool__";
      const res = await createTempEnvSessions({
        os,
        engine,
        idleTtlMinutes,
        ...(usePool ? { useProxyPool: true } : savedProxyId ? { savedProxyId } : {}),
        ...(savedProxyId ? { enableTrafficSplit } : {}),
        startupUrls: urls,
        count: Math.max(1, Math.min(25, Math.round(count || 1))),
        headless,
        explicitLocale: explicitLocale.trim() || undefined,
        explicitTimezone: explicitTimezone.trim() || undefined,
      });
      if (!res.ok) throw new Error(res.error || "启动临时环境失败");
      props.onCreated(res.sessions ?? []);
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setLocalErr(msg);
      props.onError(msg);
    } finally {
      setSubmitting(false);
    }
  };

  return createPortal(
    <div className="cache-modal-backdrop" role="dialog" aria-modal="true" onMouseDown={(e) => { if (e.target === e.currentTarget && !submitting) props.onClose(); }}>
      <div className="cache-modal-card">
        <div className="cache-modal-head">
          <h3>一键启动临时环境</h3>
          <button type="button" className="cache-modal-x" disabled={submitting} onClick={props.onClose}>×</button>
        </div>
        <div className="cache-modal-body">
          <div className="tenv-grid-2">
            <label className="tenv-field">
              <span>浏览器引擎</span>
              <select className="be-input" value={engine} onChange={(e) => setEngine(e.target.value as "chromium" | "firefox")}>
                <option value="chromium">Chromium（双 CDP 跨 Worker 防护）</option>
                <option value="firefox">Firefox（独立引擎隔离）</option>
              </select>
            </label>
            <label className="tenv-field">
              <span>操作系统指纹</span>
              <select className="be-input" value={os} onChange={(e) => setOs(e.target.value as "win" | "mac" | "linux")}>
                <option value="win">Windows</option>
                <option value="mac">macOS</option>
                <option value="linux">Linux</option>
              </select>
            </label>
          </div>

          <div className="tenv-grid-2">
            <label className="tenv-field">
              <span>空闲自动回收（Idle TTL）</span>
              <select className="be-input" value={idleTtlMinutes} onChange={(e) => setIdleTtlMinutes(Number(e.target.value) || 0)}>
                <option value={0}>手动关闭才销毁（默认）</option>
                <option value={15}>15 分钟无操作自动销毁</option>
                <option value={30}>30 分钟无操作自动销毁</option>
                <option value={60}>60 分钟无操作自动销毁</option>
              </select>
            </label>
            <label className="tenv-field">
              <span>启动数量（1–25）</span>
              <input
                className="be-input"
                type="number"
                min={1}
                max={25}
                value={count}
                onChange={(e) => setCount(Math.max(1, Math.min(25, Number(e.target.value) || 1)))}
              />
            </label>
          </div>

          <label className="tenv-field">
            <span>绑定代理（可选 · 失败关闭禁止直连）</span>
            <select className="be-input" value={savedProxyId} onChange={(e) => setSavedProxyId(e.target.value)}>
              <option value="">直连（不绑定代理）</option>
              <option value="__temp_pool__">⚡ 省流代理池自动调度（分流省流 · 失败关闭）</option>
              {savedProxies.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.notes || p.display || `${p.host}:${p.port}`} ({p.type}://{p.host}:{p.port})
                </option>
              ))}
            </select>
          </label>
          {savedProxyId && (
            <label className="settings-cache-auto-check">
              <input
                type="checkbox"
                checked={enableTrafficSplit}
                onChange={(e) => setEnableTrafficSplit(e.target.checked)}
              />
              <span>启用省流分流网关（拦截遥测 + 公共静态直连回退）</span>
            </label>
          )}

          <label className="tenv-field">
            <span>起始网址（每行一个，最多 10 个，可选）</span>
            <textarea
              className="be-input tenv-textarea"
              rows={3}
              placeholder="https://browserleaks.com/ip"
              value={urlsText}
              onChange={(e) => setUrlsText(e.target.value)}
            />
          </label>

          <label className="settings-cache-auto-check">
            <input type="checkbox" checked={headless} onChange={(e) => setHeadless(e.target.checked)} />
            <span>无头模式启动（Headless）</span>
          </label>

          <details className="tenv-adv">
            <summary>高级：显式指定语言 / 时区（与代理 GeoIP 冲突时将自动警告并标红）</summary>
            <div className="tenv-grid-2" style={{ marginTop: 8 }}>
              <label className="tenv-field">
                <span>显式语言（如 zh-CN / en-US）</span>
                <input className="be-input" placeholder="留空自动按代理 GeoIP 对齐" value={explicitLocale} onChange={(e) => setExplicitLocale(e.target.value)} />
              </label>
              <label className="tenv-field">
                <span>显式时区（如 America/New_York）</span>
                <input className="be-input" placeholder="留空自动按代理 GeoIP 对齐" value={explicitTimezone} onChange={(e) => setExplicitTimezone(e.target.value)} />
              </label>
            </div>
          </details>

          {localErr && <div className="persona-error" style={{ margin: 0 }}>{localErr}</div>}
        </div>
        <div className="cache-modal-foot">
          <button type="button" className="btn ghost sm" disabled={submitting} onClick={props.onClose}>取消</button>
          <button type="button" className="btn primary sm" disabled={submitting} onClick={() => void handleSubmit()}>
            {submitting ? "测活对齐并启动中…" : `启动 ${count} 个临时环境`}
          </button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function SelfCheckModal(props: {
  session: UiTempEnvSession;
  busy: boolean;
  onClose: () => void;
  onRerun: () => void;
}) {
  const report: UiTempEnvSelfCheckReport | null = props.session.selfCheck;
  const al = alignBadge(props.session);
  const warnings = [
    ...(props.session.geoipAlignment?.warnings ?? []),
    ...(report?.warnings ?? []),
  ];
  const uniqueWarnings = [...new Set(warnings)];

  return createPortal(
    <div className="cache-modal-backdrop" role="dialog" aria-modal="true" onMouseDown={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <div className="cache-modal-card" style={{ width: "min(680px, 94vw)" }}>
        <div className="cache-modal-head">
          <h3>只读自检诊断 · {props.session.name}</h3>
          <button type="button" className="cache-modal-x" onClick={props.onClose}>×</button>
        </div>
        <div className="cache-modal-body">
          <div className="tenv-diag-summary">
            <span className={`tenv-align-badge tone-${al.tone}`}>{al.text}</span>
            <span className="cache-modal-desc">
              出口：{props.session.geoipAlignment?.countryCode || "未探测"} · 期望语言 {props.session.geoipAlignment?.resolvedLocale} · 期望时区 {props.session.geoipAlignment?.resolvedTimezone}
              {props.session.cdpStealthActive ? ` · 双 CDP Worker 同步中（${props.session.cdpSyncedTargets ?? 0} 目标）` : ""}
            </span>
          </div>

          {uniqueWarnings.length > 0 && (
            <div className="cache-modal-warn">
              {uniqueWarnings.map((w, i) => <p key={i} style={{ margin: i === uniqueWarnings.length - 1 ? 0 : "0 0 4px" }}>⚠ {w}</p>)}
            </div>
          )}

          {report && report.items.length > 0 ? (
            <div className="tenv-diag-table-wrap">
              <table className="tenv-table">
                <thead>
                  <tr>
                    <th>检查项</th>
                    <th>期望值</th>
                    <th>浏览器实际暴露值</th>
                    <th>结果</th>
                  </tr>
                </thead>
                <tbody>
                  {report.items.map((item) => (
                    <tr key={item.field}>
                      <td><strong>{item.label}</strong></td>
                      <td><code>{item.expected}</code></td>
                      <td><code>{item.actual}</code></td>
                      <td>
                        <span className={`tenv-status ${item.matched ? "tone-ok" : "tone-warn"}`}>
                          {item.matched ? "一致" : "不一致"}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <p className="cache-modal-desc">暂无探针项（浏览器未完成自检或已关闭）。</p>
          )}
        </div>
        <div className="modal-foot">
          {props.session.status === "RUNNING" && (
            <button type="button" className="btn ghost sm" disabled={props.busy} onClick={props.onRerun}>
              {props.busy ? "自检中…" : "重新只读自检"}
            </button>
          )}
          <button type="button" className="btn primary sm" onClick={props.onClose}>关闭</button>
        </div>
      </div>
    </div>,
    document.body,
  );
}

function TempEnvLiveModal(props: {
  session: UiTempEnvSession;
  onClose: () => void;
  onNotice?: (msg: string) => void;
  onError?: (msg: string) => void;
}) {
  const [quality, setQuality] = useState<"smooth" | "hd">("smooth");
  const [interactive, setInteractive] = useState(true);
  const [paused, setPaused] = useState(false);
  const [streamState, setStreamState] = useState<"connecting" | "live" | "error" | "idle">("connecting");
  const [fps, setFps] = useState(0);
  const [meta, setMeta] = useState<{ url: string; title: string }>({ url: "", title: "" });
  const [clipText, setClipText] = useState("");
  const [clipBusy, setClipBusy] = useState(false);
  const [errorText, setErrorText] = useState("");
  const [ripple, setRipple] = useState<{ x: number; y: number; id: number } | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameTimesRef = useRef<number[]>([]);
  const wheelThrottleRef = useRef(0);

  useEffect(() => {
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") props.onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [props]);

  useEffect(() => {
    if (paused) {
      setStreamState("idle");
      setFps(0);
      return;
    }
    setStreamState("connecting");
    setErrorText("");
    frameTimesRef.current = [];
    const url = tempEnvLiveStreamUrl(props.session.sessionId, {
      quality: quality === "hd" ? 86 : 70,
      maxWidth: 1360,
      maxHeight: 860,
    });
    const es = new EventSource(url);
    let disposed = false;
    let pendingImg: HTMLImageElement | null = null;

    es.addEventListener("status", (ev) => {
      if (disposed) return;
      try {
        const p = JSON.parse((ev as MessageEvent).data) as { state?: string; message?: string };
        if (p.state === "live") setStreamState("live");
        else if (p.state === "connecting") setStreamState("connecting");
        else if (p.state === "error") {
          setStreamState("error");
          setErrorText(p.message || "实时画面连接中断");
        }
      } catch {}
    });

    es.addEventListener("meta", (ev) => {
      if (disposed) return;
      try {
        const p = JSON.parse((ev as MessageEvent).data) as { url?: string; title?: string };
        setMeta({ url: p.url ?? "", title: p.title ?? "" });
      } catch {}
    });

    es.addEventListener("frame", (ev) => {
      if (disposed) return;
      try {
        const frame = JSON.parse((ev as MessageEvent).data) as { data?: string; width?: number; height?: number };
        if (!frame.data) return;
        const now = performance.now();
        const times = frameTimesRef.current;
        times.push(now);
        while (times.length > 0 && now - times[0]! > 1200) times.shift();
        setFps(Math.max(1, Math.round((times.length * 1000) / Math.max(250, now - (times[0] ?? now) + 100))));
        const img = new Image();
        pendingImg = img;
        img.onload = () => {
          if (disposed || pendingImg !== img) return;
          const canvas = canvasRef.current;
          if (!canvas) return;
          const w = img.naturalWidth || frame.width || 1280;
          const h = img.naturalHeight || frame.height || 800;
          if (canvas.width !== w || canvas.height !== h) {
            canvas.width = w;
            canvas.height = h;
          }
          const ctx = canvas.getContext("2d");
          if (ctx) ctx.drawImage(img, 0, 0, w, h);
          setStreamState("live");
        };
        img.src = `data:image/jpeg;base64,${frame.data}`;
      } catch {}
    });

    es.onerror = () => {
      if (disposed) return;
      setStreamState("error");
      setErrorText("连接已断开，请确认临时环境仍在运行");
    };

    return () => {
      disposed = true;
      pendingImg = null;
      es.close();
    };
  }, [props.session.sessionId, quality, paused]);

  const sendAction = async (
    action: "back" | "forward" | "reload" | "minimize" | "bringToFront",
  ) => {
    try {
      const res = await sendTempEnvLiveAction(props.session.sessionId, { action });
      if (!res.ok) props.onError?.(res.error || "操作失败");
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    }
  };

  const handleCanvasClick = async (ev: MouseEvent<HTMLCanvasElement>) => {
    if (!interactive) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
    const id = Date.now();
    setRipple({ x: x * 100, y: y * 100, id });
    window.setTimeout(() => setRipple((prev) => (prev?.id === id ? null : prev)), 400);
    await sendTempEnvLiveAction(props.session.sessionId, { action: "click", x, y }).catch(() => {});
  };

  const handleCanvasWheel = (ev: WheelEvent<HTMLCanvasElement>) => {
    if (!interactive) return;
    const now = performance.now();
    if (now - wheelThrottleRef.current < 90) return;
    wheelThrottleRef.current = now;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = rect.width > 0 ? Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)) : 0.5;
    const y = rect.height > 0 ? Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height)) : 0.5;
    void sendTempEnvLiveAction(props.session.sessionId, { action: "wheel", x, y, deltaY: Math.round(ev.deltaY) }).catch(() => {});
  };

  const handleSendClipboard = async () => {
    const text = clipText;
    if (!text || clipBusy) return;
    setClipBusy(true);
    try {
      const res = await sendTempEnvClipboardText(props.session.sessionId, text);
      if (!res.ok) throw new Error(res.error || "发送失败");
      setClipText("");
      props.onNotice?.("已将文本直输到临时环境当前焦点输入框");
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setClipBusy(false);
    }
  };

  return createPortal(
    <div className="cache-modal-backdrop" role="dialog" aria-modal="true" aria-label="临时环境实时画面" onMouseDown={(e) => { if (e.target === e.currentTarget) props.onClose(); }}>
      <div className="tenv-live-modal">
        <div className="tenv-live-head">
          <div className="tenv-live-title">
            <strong>{props.session.name}</strong>
            <span className={`tenv-chip ${streamState === "live" ? "is-ok" : streamState === "error" ? "is-bad" : "is-muted"}`}>
              {streamState === "live" ? `LIVE${fps > 0 ? ` · ${fps}fps` : ""}` : streamState === "connecting" ? "连接中…" : paused ? "已暂停" : "异常"}
            </span>
            {props.session.geoipAlignment?.countryCode && (
              <span className="tenv-chip is-muted">{props.session.geoipAlignment.countryCode}</span>
            )}
          </div>
          <div className="tenv-live-actions">
            <button type="button" className={`btn xs${quality === "smooth" ? " primary" : " ghost"}`} onClick={() => setQuality("smooth")}>流畅</button>
            <button type="button" className={`btn xs${quality === "hd" ? " primary" : " ghost"}`} onClick={() => setQuality("hd")}>高清</button>
            <button type="button" className={`btn xs${interactive ? " primary" : " ghost"}`} onClick={() => setInteractive((v) => !v)}>{interactive ? "直控中" : "已锁定"}</button>
            <button type="button" className="btn xs ghost" onClick={() => setPaused((v) => !v)}>{paused ? "恢复" : "暂停"}</button>
            <button type="button" className="btn xs ghost" onClick={() => void sendAction("bringToFront")}>前台接管</button>
            <button type="button" className="btn xs ghost" onClick={() => void sendAction("minimize")}>缩回后台</button>
            <button type="button" className="cache-modal-x" onClick={props.onClose} aria-label="关闭">×</button>
          </div>
        </div>

        <div className="tenv-live-bar">
          <button type="button" className="btn xs ghost" onClick={() => void sendAction("back")} title="后退">‹</button>
          <button type="button" className="btn xs ghost" onClick={() => void sendAction("forward")} title="前进">›</button>
          <button type="button" className="btn xs ghost" onClick={() => void sendAction("reload")} title="刷新">↻</button>
          <span className="tenv-live-url" title={meta.url}>{meta.url || meta.title || "正在读取页面地址…"}</span>
          <div className="tenv-live-clip">
            <input
              type="text"
              className="be-input tenv-clip-input"
              placeholder="直输文本，支持 {{vault:sec_xxx}} 句柄"
              value={clipText}
              onChange={(e) => setClipText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  void handleSendClipboard();
                }
              }}
            />
            <button type="button" className="btn xs primary" disabled={!clipText || clipBusy} onClick={() => void handleSendClipboard()}>
              {clipBusy ? "发送中…" : "直输"}
            </button>
          </div>
        </div>

        <div className={`tenv-live-stage${interactive ? " is-interactive" : ""}`}>
          <canvas
            ref={canvasRef}
            className="tenv-live-canvas"
            onClick={handleCanvasClick}
            onWheel={handleCanvasWheel}
          />
          {ripple && (
            <span
              key={ripple.id}
              className="tenv-live-ripple"
              style={{ left: `${ripple.x}%`, top: `${ripple.y}%` }}
              aria-hidden="true"
            />
          )}
          {(streamState === "error" || paused) && (
            <div className="tenv-live-overlay">
              <strong>{paused ? "实时画面已暂停（零占用）" : (errorText || "暂不可用")}</strong>
            </div>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
}
