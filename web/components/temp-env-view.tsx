import { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import {
  closeTempEnvSession,
  convertTempEnvSession,
  createTempEnvSessions,
  fetchSavedProxies,
  listTempEnvSessions,
  runTempEnvSelfCheck,
  type SavedProxyView,
  type TempSecretMetadata,
  type UiTempEnvSelfCheckReport,
  type UiTempEnvSession,
} from "../api.ts";
import { TempSecretsView } from "../ephemeral-sessions.tsx";

type SubTab = "sessions" | "secrets";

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
  const [sessions, setSessions] = useState<UiTempEnvSession[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [createOpen, setCreateOpen] = useState(false);
  const [closeTarget, setCloseTarget] = useState<UiTempEnvSession | null>(null);
  const [convertTarget, setConvertTarget] = useState<UiTempEnvSession | null>(null);
  const [convertName, setConvertName] = useState("");
  const [convertGroup, setConvertGroup] = useState("默认分组");
  const [diagTarget, setDiagTarget] = useState<UiTempEnvSession | null>(null);

  const refreshSessions = useCallback(async () => {
    setLoading(true);
    try {
      const res = await listTempEnvSessions();
      if (res.ok && Array.isArray(res.sessions)) {
        setSessions(res.sessions);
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

  const runningCount = sessions.filter((s) => s.status === "RUNNING" || s.status === "LAUNCHING").length;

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
            一次性凭据
            {props.secrets.filter((s) => s.status === "AVAILABLE").length > 0 && (
              <span className="tenv-count">{props.secrets.filter((s) => s.status === "AVAILABLE").length}</span>
            )}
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
          ) : (
            <button type="button" className="btn primary sm" onClick={props.onOpenCreateSecret}>
              + 新增一次性凭据
            </button>
          )}
        </div>
      </div>

      {subTab === "secrets" ? (
        <TempSecretsView
          secrets={props.secrets}
          loading={props.secretsLoading}
          busyId={props.secretBusyId}
          filter={props.secretFilter}
          onOpenInjectForSecret={props.onOpenInjectForSecret}
          onDisposeNow={props.onDisposeSecretNow}
          onViewAudit={props.onViewSecretAudit}
          onOpenCreate={props.onOpenCreateSecret}
        />
      ) : (
        <div className="tenv-body">
          <div className="tenv-banner">
            <strong>临时环境（会话隔离 · 失败关闭 · 原子对齐）</strong>：不占正式环境配额、不进主列表与回收站；绑定代理时启动前先测活，不可用直接阻断绝不直连；关闭后彻底删除临时目录并读回验证，支持随时「转正」保留登录态。
          </div>

          {sessions.length === 0 ? (
            <div className="tenv-empty">
              <b>暂无临时环境会话</b>
              <p>点击右上角「一键启动临时环境」，无需命名即可快速拉起独立指纹会话（单次最多 25 个）。</p>
              <button type="button" className="btn primary sm" onClick={() => setCreateOpen(true)}>
                立即启动临时环境
              </button>
            </div>
          ) : (
            <div className="tenv-table-wrap">
              <table className="tenv-table">
                <thead>
                  <tr>
                    <th>临时会话</th>
                    <th>OS / 模式</th>
                    <th>代理与出口 GeoIP</th>
                    <th>自检对齐徽章</th>
                    <th>状态</th>
                    <th style={{ textAlign: "right" }}>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {sessions.map((s) => {
                    const st = statusBadge(s.status);
                    const al = alignBadge(s);
                    const isRunning = s.status === "RUNNING" || s.status === "LAUNCHING";
                    return (
                      <tr key={s.sessionId}>
                        <td>
                          <div className="tenv-name-cell">
                            <strong>{s.name}</strong>
                            <span className="tenv-sid">{s.sessionId}</span>
                          </div>
                        </td>
                        <td>
                          <span className="tenv-chip">{s.os.toUpperCase()}</span>
                          {s.headless && <span className="tenv-chip is-muted">无头</span>}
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
    </div>
  );
}

function CreateTempEnvModal(props: {
  onClose: () => void;
  onCreated: (sessions: UiTempEnvSession[]) => void;
  onError: (err: string) => void;
}) {
  const [os, setOs] = useState<"win" | "mac" | "linux">("win");
  const [savedProxies, setSavedProxies] = useState<SavedProxyView[]>([]);
  const [savedProxyId, setSavedProxyId] = useState("");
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
      const res = await createTempEnvSessions({
        os,
        savedProxyId: savedProxyId || undefined,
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
              <span>操作系统指纹</span>
              <select className="be-input" value={os} onChange={(e) => setOs(e.target.value as "win" | "mac" | "linux")}>
                <option value="win">Windows</option>
                <option value="mac">macOS</option>
                <option value="linux">Linux</option>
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
              {savedProxies.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.notes || p.display || `${p.host}:${p.port}`} ({p.type}://{p.host}:{p.port})
                </option>
              ))}
            </select>
          </label>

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
        <div className="cache-modal-foot">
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
