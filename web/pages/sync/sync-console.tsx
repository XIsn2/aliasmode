import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  applySyncLayout,
  applySyncTabs,
  fetchSyncEvents,
  fetchSyncStatus,
  pauseSync,
  resumeSync,
  sendSyncBatchInput,
  setSyncFloatingBar,
  startSync,
  stopSync,
  updateSyncConfig,
  type SyncAutoTileMode,
  type SyncBatchInputMode,
  type SyncConfig,
  type SyncDelayRule,
  type SyncHotkeys,
  type SyncLayoutMode,
  type SyncMasterPosition,
  type SyncReceiptEvent,
  type SyncSortRule,
  type SyncStatus,
  type SyncWindowHealth,
} from "../../api.ts";
import { getHashParam, setHashParams } from "../../hooks/use-hash-route.ts";
import { useTranslation } from "../../i18n.tsx";

export type SyncConsoleTab = "control" | "settings" | "batch-input" | "events";

const DEFAULT_HOTKEYS: SyncHotkeys = {
  startPause: "Ctrl+Alt+S",
  stopSync: "Ctrl+Alt+X",
  toggleBar: "Ctrl+Alt+B",
  showWindows: "Ctrl+Alt+W",
};

/** Pure helper: detect duplicate non-empty hotkey bindings. */
export function detectHotkeyConflicts(hotkeys?: Partial<SyncHotkeys>): string[] {
  if (!hotkeys) return [];
  const seen = new Map<string, string[]>();
  const labels: Record<keyof SyncHotkeys, string> = {
    startPause: "开始/暂停",
    stopSync: "停止同步",
    toggleBar: "显示/隐藏悬浮条",
    showWindows: "前置全部窗口",
  };
  for (const key of Object.keys(labels) as Array<keyof SyncHotkeys>) {
    const raw = (hotkeys[key] ?? "").trim().toLowerCase();
    if (!raw) continue;
    const list = seen.get(raw) ?? [];
    list.push(labels[key]);
    seen.set(raw, list);
  }
  const conflicts: string[] = [];
  for (const [combo, owners] of seen.entries()) {
    if (owners.length > 1) {
      conflicts.push(`快捷键「${combo}」冲突：${owners.join(" / ")}`);
    }
  }
  return conflicts;
}

function formatTime(ts: number): string {
  if (!ts) return "—";
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

export function SyncConsolePage() {
  const { t } = useTranslation();
  const [tab, setTab] = useState<SyncConsoleTab>(() => {
    const t = getHashParam("tab");
    return t === "settings" || t === "batch-input" || t === "events" ? t : "control";
  });
  const [sync, setSync] = useState<SyncStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  // Selection state for starting sync
  const [masterId, setMasterId] = useState<string>("");
  const [slaveIds, setSlaveIds] = useState<string[]>([]);
  const [tabUrl, setTabUrl] = useState("");

  // Settings draft
  const [cfgDraft, setCfgDraft] = useState<SyncConfig | null>(null);

  // Batch input state
  const [batchMode, setBatchMode] = useState<SyncBatchInputMode>("Sequential");
  const [batchLines, setBatchLines] = useState("");
  const [sameText, setSameText] = useState("");
  const [randomMin, setRandomMin] = useState(1);
  const [randomMax, setRandomMax] = useState(100);
  const [randomDecimals, setRandomDecimals] = useState(0);
  const [clearFirst, setClearFirst] = useState(false);
  const [pressEnter, setPressEnter] = useState(false);

  // Live SSE receipts & health
  const [events, setEvents] = useState<SyncReceiptEvent[]>([]);
  const [healthMap, setHealthMap] = useState<Record<string, SyncWindowHealth>>({});
  const [sseConnected, setSseConnected] = useState(false);
  const [streamPaused, setStreamPaused] = useState(false);
  const streamPausedRef = useRef(false);
  streamPausedRef.current = streamPaused;

  useEffect(() => {
    setHashParams("sync", { tab }, true);
  }, [tab]);

  const flash = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((prev) => (prev === msg ? "" : prev)), 2800);
  };

  const applyStatus = useCallback((next: SyncStatus) => {
    setSync(next);
    setCfgDraft(next.config);
    if (next.perWindowHealth) setHealthMap(next.perWindowHealth);
    const eligible = next.runningProfiles.filter((p) => p.syncEligible);
    setMasterId((prev) => {
      if (next.masterProfileId) return next.masterProfileId;
      if (prev && eligible.some((p) => p.id === prev)) return prev;
      return eligible[0]?.id ?? "";
    });
    setSlaveIds((prev) => {
      if (next.status !== "stopped" && next.slaveProfileIds.length > 0) return next.slaveProfileIds;
      const valid = prev.filter((id) => eligible.some((p) => p.id === id));
      if (valid.length > 0) return valid;
      const mId = next.masterProfileId || eligible[0]?.id;
      return eligible.filter((p) => p.id !== mId).map((p) => p.id);
    });
  }, []);

  const refresh = useCallback(async () => {
    setError("");
    try {
      const [statusRes, evRes] = await Promise.all([
        fetchSyncStatus(),
        fetchSyncEvents(0).catch(() => null),
      ]);
      applyStatus(statusRes);
      if (evRes) {
        setEvents(evRes.events.slice(-120).reverse());
        if (evRes.perWindowHealth) setHealthMap(evRes.perWindowHealth);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [applyStatus]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  // Subscribe to live /ui/api/sync/events SSE stream
  useEffect(() => {
    if (typeof EventSource === "undefined") return;
    const es = new EventSource("/ui/api/sync/events?stream=1");
    es.onopen = () => setSseConnected(true);
    es.onerror = () => setSseConnected(false);
    const onSyncEvent = (raw: MessageEvent) => {
      if (streamPausedRef.current) return;
      try {
        const ev = JSON.parse(raw.data) as SyncReceiptEvent;
        setEvents((prev) => [ev, ...prev].slice(0, 150));
        if (ev.phase === "sync.window.after" && ev.profileId) {
          setHealthMap((prev) => {
            const cur = prev[ev.profileId!] ?? {
              profileId: ev.profileId!,
              status: "ok" as const,
              lastCode: "",
              lastError: null,
              lastEventId: "",
              lastAtMs: 0,
              okCount: 0,
              failCount: 0,
            };
            const ok = ev.ok !== false;
            return {
              ...prev,
              [ev.profileId!]: {
                ...cur,
                status: ok ? "ok" : ev.code === "HANDLE_GONE" ? "gone" : "degraded",
                lastCode: ev.code ?? (ok ? "OK" : "ERROR"),
                lastError: ok ? null : ev.error ?? ev.code ?? "同步失败",
                lastEventId: ev.eventId,
                lastAtMs: ev.ts,
                okCount: cur.okCount + (ok ? 1 : 0),
                failCount: cur.failCount + (ok ? 0 : 1),
              },
            };
          });
        }
      } catch {}
    };
    es.addEventListener("syncEvent", onSyncEvent as EventListener);
    return () => {
      es.removeEventListener("syncEvent", onSyncEvent as EventListener);
      es.close();
      setSseConnected(false);
    };
  }, []);

  const hotkeyConflicts = useMemo(() => detectHotkeyConflicts(cfgDraft?.hotkeys), [cfgDraft?.hotkeys]);
  const eligibleProfiles = useMemo(
    () => (sync?.runningProfiles ?? []).filter((p) => p.syncEligible),
    [sync?.runningProfiles],
  );
  const aiExcludedProfiles = useMemo(
    () => (sync?.runningProfiles ?? []).filter((p) => p.aiManaged),
    [sync?.runningProfiles],
  );
  const profileNameMap = useMemo(() => {
    const m = new Map<string, string>();
    for (const p of sync?.runningProfiles ?? []) {
      m.set(p.id, `${p.displayNo} · ${p.name}`);
    }
    return m;
  }, [sync?.runningProfiles]);

  const runSyncAction = async (fn: () => Promise<SyncStatus>, okMsg: string) => {
    setBusy(true);
    setError("");
    try {
      const next = await fn();
      applyStatus(next);
      flash(okMsg);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStart = () => {
    if (!masterId) {
      setError("请先选择一个主控窗口");
      return;
    }
    const cleanSlaves = slaveIds.filter((id) => id !== masterId);
    if (cleanSlaves.length === 0) {
      setError("请至少勾选一个从控窗口");
      return;
    }
    void runSyncAction(
      () => startSync({ masterProfileId: masterId, slaveProfileIds: cleanSlaves, config: cfgDraft ?? undefined }),
      `已启动同步（1 主控 + ${cleanSlaves.length} 从控）`,
    );
  };

  const handleSaveConfig = () => {
    if (!cfgDraft) return;
    if (hotkeyConflicts.length > 0) {
      setError(hotkeyConflicts.join("；"));
      return;
    }
    void runSyncAction(() => updateSyncConfig(cfgDraft), "同步器配置已保存并同步到引擎");
  };

  const handleLayout = (mode: SyncLayoutMode) => {
    const ids = [masterId, ...slaveIds.filter((id) => id !== masterId)].filter(Boolean);
    void runSyncAction(
      () =>
        applySyncLayout({
          mode,
          profileIds: ids.length ? ids : undefined,
          masterProfileId: masterId || undefined,
          rows: cfgDraft?.customLayout?.rows,
          cols: cfgDraft?.customLayout?.cols,
          startX: cfgDraft?.customLayout?.startX,
          startY: cfgDraft?.customLayout?.startY,
          gapX: cfgDraft?.customLayout?.gapPx,
          gapY: cfgDraft?.customLayout?.gapYPx,
        }),
      `已执行窗口排版：${mode}`,
    );
  };

  const handleBatchSend = () => {
    const targets = [masterId, ...slaveIds.filter((id) => id !== masterId)].filter(Boolean);
    if (targets.length === 0) {
      setError("没有可分发的运行中窗口");
      return;
    }
    if (batchMode === "Sequential") {
      const lines = batchLines.split(/\r?\n/).filter((l) => l.length > 0);
      if (lines.length === 0) {
        setError("请输入至少一行待分发文本");
        return;
      }
      const entries = targets.map((pid, idx) => ({
        profileId: pid,
        text: lines[idx % lines.length] ?? "",
      }));
      void runSyncAction(
        () => sendSyncBatchInput({ mode: "Sequential", profileIds: targets, entries, clearFirst, pressEnter }),
        `已按行向 ${entries.length} 个窗口分发文本`,
      );
    } else if (batchMode === "Same") {
      if (!sameText) {
        setError("请输入要分发的文本内容");
        return;
      }
      void runSyncAction(
        () => sendSyncBatchInput({ mode: "Same", profileIds: targets, sameText, clearFirst, pressEnter }),
        `已向 ${targets.length} 个窗口发送相同文本`,
      );
    } else {
      void runSyncAction(
        () =>
          sendSyncBatchInput({
            mode: "RandomNumber",
            profileIds: targets,
            randomMin,
            randomMax,
            randomDecimals,
            clearFirst,
            pressEnter,
          }),
        `已向 ${targets.length} 个窗口分发随机数字`,
      );
    }
  };

  const statusText =
    sync?.status === "running" ? t("Sync Running") : sync?.status === "paused" ? t("Sync Paused") : t("Sync Stopped");
  const statusCls = sync?.status === "running" ? "ok" : sync?.status === "paused" ? "warn" : "";

  return (
    <div className="sync-page view-in">
      <div className="sync-wrap">
        <header className="sync-header">
          <div>
            <h2>{t("Multi-Window Synchronizer Console")}</h2>
            <p>统一读写 TS 单一事实源配置，实时订阅逐窗口回执事件流；C# 侧保留悬浮条兜底开关。</p>
          </div>
          <div className="sync-header-actions">
            <span className={`sync-pill ${statusCls}`}>{statusText}</span>
            <span className={`sync-pill ${sseConnected ? "ok" : ""}`}>
              {sseConnected ? "SSE 实时回执已连" : "SSE 离线"}
            </span>
            {sync?.status === "stopped" ? (
              <button type="button" className="btn primary" disabled={busy || !sync?.supported} onClick={handleStart}>
                {t("Start Sync")}
              </button>
            ) : (
              <>
                {sync?.status === "running" ? (
                  <button type="button" className="btn" disabled={busy} onClick={() => void runSyncAction(pauseSync, "已暂停同步")}>
                    {t("Pause")}
                  </button>
                ) : (
                  <button type="button" className="btn primary" disabled={busy} onClick={() => void runSyncAction(resumeSync, "已恢复同步")}>
                    {t("Resume")}
                  </button>
                )}
                <button type="button" className="btn danger" disabled={busy} onClick={() => void runSyncAction(stopSync, "已停止同步")}>
                  {t("Stop")}
                </button>
              </>
            )}
            <button
              type="button"
              className="btn"
              disabled={busy || !sync}
              onClick={() =>
                void runSyncAction(
                  () => setSyncFloatingBar(!(sync?.floatingBarVisible ?? false)),
                  sync?.floatingBarVisible ? "已隐藏 C# 悬浮条" : "已显示 C# 悬浮条",
                )
              }
            >
              {sync?.floatingBarVisible ? t("Hide Floating Bar") : t("Show Floating Bar")}
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void refresh()}>
              {t("Refresh")}
            </button>
          </div>
        </header>

        {!loading && sync && !sync.supported && (
          <div className="sync-banner warn">{sync.unsupportedReason || "当前平台暂不支持原生窗口同步器（仅支持 Windows）。"}</div>
        )}
        {sync?.lastError && <div className="sync-banner err">引擎最近错误：{sync.lastError}</div>}
        {error && <div className="sync-banner err">{error}</div>}
        {notice && <div className="sync-banner ok">{notice}</div>}

        <nav className="sync-tabs" role="tablist">
          {(
            [
              ["control", t("Window Orchestration")],
              ["settings", t("Unified Settings")],
              ["batch-input", t("Batch Text Input")],
              ["events", `${t("Live Event Receipts")} (${events.length})`],
            ] as const
          ).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={tab === id}
              className={`sync-tab${tab === id ? " active" : ""}`}
              onClick={() => setTab(id)}
            >
              {label}
            </button>
          ))}
        </nav>

        {loading ? (
          <div className="sync-empty">正在读取同步器状态…</div>
        ) : tab === "control" ? (
          <div className="sync-grid">
            <section className="sync-card">
              <div className="sync-card-head">
                <div>
                  <h3>运行中窗口（{eligibleProfiles.length} 个可同步）</h3>
                  <p>指定 1 个主控窗口，勾选需要跟随操作的从控窗口。</p>
                </div>
                <div className="sync-btn-row">
                  <button
                    type="button"
                    className="btn xs"
                    onClick={() => setSlaveIds(eligibleProfiles.filter((p) => p.id !== masterId).map((p) => p.id))}
                  >
                    全选从控
                  </button>
                  <button type="button" className="btn xs" onClick={() => setSlaveIds([])}>
                    清空从控
                  </button>
                </div>
              </div>

              {aiExcludedProfiles.length > 0 && (
                <div className="sync-ai-excluded-note" role="status">
                  已自动排除 {aiExcludedProfiles.length} 个 AI 托管环境（{aiExcludedProfiles.slice(0, 6).map((p) => `#${p.displayNo}`).join("、")}{aiExcludedProfiles.length > 6 ? " 等" : ""}），手动同步不会干扰 AI 任务。
                </div>
              )}

              {eligibleProfiles.length === 0 ? (
                <div className="sync-empty">
                  {aiExcludedProfiles.length > 0
                    ? "当前仅有 AI 托管环境在运行；请先手动启动至少 2 个手动环境再开启同步。"
                    : "当前没有运行中的 Chromium 窗口。请先在「环境列表」启动至少 2 个窗口。"}
                </div>
              ) : (
                <div className="sync-window-list">
                  {eligibleProfiles.map((p) => {
                    const isMaster = p.id === masterId;
                    const isSlave = !isMaster && slaveIds.includes(p.id);
                    const health = healthMap[p.id];
                    return (
                      <div key={p.id} className={`sync-window-row${isMaster ? " master" : isSlave ? " slave" : ""}`}>
                        <div className="sync-window-info">
                          <strong>{p.displayNo} · {p.name}</strong>
                          <span className="sync-muted">
                            {p.group || "未分组"} · PID {p.pid}
                            {p.proxySummary ? ` · ${p.proxySummary}` : ""}
                          </span>
                          {health && (
                            <span className={`sync-pill ${health.status === "ok" ? "ok" : "err"}`}>
                              {health.status === "ok" ? "正常" : health.status === "gone" ? "句柄失效" : "异常"} ({health.okCount}✓/{health.failCount}✗)
                            </span>
                          )}
                        </div>
                        <div className="sync-btn-row">
                          <button
                            type="button"
                            className={`btn xs ${isMaster ? "primary" : ""}`}
                            onClick={() => {
                              setMasterId(p.id);
                              setSlaveIds((prev) => prev.filter((id) => id !== p.id));
                            }}
                          >
                            {isMaster ? "当前主控" : "设为主控"}
                          </button>
                          <label className="sync-check">
                            <input
                              type="checkbox"
                              disabled={isMaster}
                              checked={isSlave}
                              onChange={(e) => {
                                if (e.target.checked) {
                                  setSlaveIds((prev) => [...new Set([...prev, p.id])]);
                                } else {
                                  setSlaveIds((prev) => prev.filter((id) => id !== p.id));
                                }
                              }}
                            />
                            <span>从控</span>
                          </label>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>

            <section className="sync-card">
              <div className="sync-card-head">
                <div>
                  <h3>窗口一键排版与标签同步</h3>
                  <p>按主控与从控顺序排列桌面窗口，或向所有选中窗口批量操作标签页。</p>
                </div>
              </div>
              <div className="sync-btn-row wrap">
                {(
                  [
                    ["Uniform", "均匀网格平铺"],
                    ["MasterLeft", "主左从右布局"],
                    ["Cascade", "层叠排列"],
                    ["Custom", "自定义网格"],
                    ["UnifySize", "统一窗口尺寸"],
                    ["BringAllToFront", "全部窗口前置"],
                  ] as const
                ).map(([mode, label]) => (
                  <button key={mode} type="button" className="btn xs" disabled={busy} onClick={() => handleLayout(mode)}>
                    {label}
                  </button>
                ))}
              </div>

              <div className="sync-tab-bar">
                <input
                  type="url"
                  placeholder="输入网址（如 https://example.com）批量在选中窗口打开"
                  value={tabUrl}
                  onChange={(e) => setTabUrl(e.target.value)}
                />
                <button
                  type="button"
                  className="btn xs primary"
                  disabled={busy || !tabUrl.trim()}
                  onClick={() => {
                    const targets = [masterId, ...slaveIds.filter((id) => id !== masterId)].filter(Boolean);
                    void runSyncAction(
                      () => applySyncTabs({ action: "OpenSameUrl", url: tabUrl.trim(), profileIds: targets, masterProfileId: masterId || undefined }),
                      "已向选中窗口下发打开网址指令",
                    );
                  }}
                >
                  全部打开
                </button>
                <button
                  type="button"
                  className="btn xs"
                  disabled={busy}
                  onClick={() => {
                    const targets = [masterId, ...slaveIds.filter((id) => id !== masterId)].filter(Boolean);
                    void runSyncAction(
                      () => applySyncTabs({ action: "CloseOther", profileIds: targets, masterProfileId: masterId || undefined }),
                      "已关闭其他多余标签页",
                    );
                  }}
                >
                  仅保留当前页
                </button>
              </div>
            </section>
          </div>
        ) : tab === "settings" && cfgDraft ? (
          <section className="sync-card">
            <div className="sync-card-head">
              <div>
                <h3>统一同步器配置（TS 单一事实源）</h3>
                <p>保存后立即持久化到 SQLite 并下发给 C# 同步引擎，避免双端配置漂移。</p>
              </div>
              <button type="button" className="btn primary" disabled={busy || hotkeyConflicts.length > 0} onClick={handleSaveConfig}>
                {t("Save Config")}
              </button>
            </div>

            {hotkeyConflicts.length > 0 && (
              <div className="sync-banner err">{hotkeyConflicts.join("；")}</div>
            )}

            <div className="sync-settings-grid">
              <div className="sync-field-group">
                <h4>事件同步范围</h4>
                {(
                  [
                    ["syncMouseClick", "同步鼠标点击"],
                    ["syncMouseWheel", "同步鼠标滚轮"],
                    ["syncMouseMove", "同步鼠标移动轨迹"],
                    ["syncKeyboard", "同步键盘输入"],
                    ["showFloatingBar", "启动时显示 C# 置顶悬浮条"],
                  ] as const
                ).map(([k, label]) => (
                  <label key={k} className="sync-check">
                    <input
                      type="checkbox"
                      checked={Boolean(cfgDraft[k])}
                      onChange={(e) => setCfgDraft({ ...cfgDraft, [k]: e.target.checked })}
                    />
                    <span>{label}</span>
                  </label>
                ))}
              </div>

              <div className="sync-field-group">
                <h4>主控位置与排序策略</h4>
                <label className="sync-input-row">
                  <span>窗口排序规则</span>
                  <select
                    value={cfgDraft.sortRule}
                    onChange={(e) => setCfgDraft({ ...cfgDraft, sortRule: e.target.value as SyncSortRule })}
                  >
                    <option value="SerialAsc">按编号升序</option>
                    <option value="SerialDesc">按编号降序</option>
                    <option value="LaunchOrder">按启动顺序</option>
                    <option value="Random">随机排序</option>
                  </select>
                </label>
                <label className="sync-input-row">
                  <span>主控窗口位置</span>
                  <select
                    value={cfgDraft.masterPosition ?? "AlwaysFirst"}
                    onChange={(e) => setCfgDraft({ ...cfgDraft, masterPosition: e.target.value as SyncMasterPosition })}
                  >
                    <option value="AlwaysFirst">始终排在第一位</option>
                    <option value="FollowSortOrder">跟随排序规则</option>
                    <option value="FixedIndex">固定序号位置</option>
                  </select>
                </label>
                {(cfgDraft.masterPosition ?? "AlwaysFirst") === "FixedIndex" && (
                  <label className="sync-input-row">
                    <span>主控固定序号（从 1 开始）</span>
                    <input
                      type="number"
                      min={1}
                      value={cfgDraft.masterFixedIndex ?? 1}
                      onChange={(e) => setCfgDraft({ ...cfgDraft, masterFixedIndex: Math.max(1, Number(e.target.value) || 1) })}
                    />
                  </label>
                )}
                <label className="sync-input-row">
                  <span>启动同步时自动平铺</span>
                  <select
                    value={cfgDraft.autoTileOnStart}
                    onChange={(e) => setCfgDraft({ ...cfgDraft, autoTileOnStart: e.target.value as SyncAutoTileMode })}
                  >
                    <option value="None">不自动平铺</option>
                    <option value="Uniform">均匀网格</option>
                    <option value="MasterLeft">主左从右</option>
                    <option value="Cascade">层叠排列</option>
                  </select>
                </label>
              </div>

              <div className="sync-field-group">
                <h4>拟人化延迟与随机抖动</h4>
                <label className="sync-check">
                  <input
                    type="checkbox"
                    checked={cfgDraft.enableClickDelay}
                    onChange={(e) => setCfgDraft({ ...cfgDraft, enableClickDelay: e.target.checked })}
                  />
                  <span>启用点击延迟（秒）</span>
                </label>
                <div className="sync-pair">
                  <input
                    type="number"
                    step="0.05"
                    min={0}
                    value={cfgDraft.clickDelayMinSec}
                    onChange={(e) => setCfgDraft({ ...cfgDraft, clickDelayMinSec: Number(e.target.value) || 0 })}
                  />
                  <span>~</span>
                  <input
                    type="number"
                    step="0.05"
                    min={0}
                    value={cfgDraft.clickDelayMaxSec}
                    onChange={(e) => setCfgDraft({ ...cfgDraft, clickDelayMaxSec: Number(e.target.value) || 0 })}
                  />
                </div>
                <label className="sync-input-row">
                  <span>延迟分发顺序</span>
                  <select
                    value={cfgDraft.delayRule}
                    onChange={(e) => setCfgDraft({ ...cfgDraft, delayRule: e.target.value as SyncDelayRule })}
                  >
                    <option value="Serial">按窗口顺序递增</option>
                    <option value="Random">随机顺序</option>
                  </select>
                </label>
                <label className="sync-check">
                  <input
                    type="checkbox"
                    checked={cfgDraft.enableTypeDelay}
                    onChange={(e) => setCfgDraft({ ...cfgDraft, enableTypeDelay: e.target.checked })}
                  />
                  <span>启用打字延迟（秒）</span>
                </label>
                <div className="sync-pair">
                  <input
                    type="number"
                    step="0.02"
                    min={0}
                    value={cfgDraft.typeDelayMinSec}
                    onChange={(e) => setCfgDraft({ ...cfgDraft, typeDelayMinSec: Number(e.target.value) || 0 })}
                  />
                  <span>~</span>
                  <input
                    type="number"
                    step="0.02"
                    min={0}
                    value={cfgDraft.typeDelayMaxSec}
                    onChange={(e) => setCfgDraft({ ...cfgDraft, typeDelayMaxSec: Number(e.target.value) || 0 })}
                  />
                </div>
              </div>

              <div className="sync-field-group">
                <h4>全局快捷键（自动冲突检测）</h4>
                {(
                  [
                    ["startPause", "开始 / 暂停同步"],
                    ["stopSync", "停止同步"],
                    ["toggleBar", "显示 / 隐藏悬浮条"],
                    ["showWindows", "前置全部窗口"],
                  ] as const
                ).map(([key, label]) => (
                  <label key={key} className="sync-input-row">
                    <span>{label}</span>
                    <input
                      type="text"
                      value={cfgDraft.hotkeys?.[key] ?? DEFAULT_HOTKEYS[key]}
                      onChange={(e) =>
                        setCfgDraft({
                          ...cfgDraft,
                          hotkeys: { ...DEFAULT_HOTKEYS, ...(cfgDraft.hotkeys ?? {}), [key]: e.target.value },
                        })
                      }
                    />
                  </label>
                ))}
              </div>
            </div>
          </section>
        ) : tab === "batch-input" ? (
          <section className="sync-card">
            <div className="sync-card-head">
              <div>
                <h3>批量文本分发（Batch Input）</h3>
                <p>将不同账号、评论或随机数字一次性分发到各个选中窗口的当前焦点输入框。</p>
              </div>
              <button type="button" className="btn primary" disabled={busy} onClick={handleBatchSend}>
                {t("Send Now")}
              </button>
            </div>

            <div className="sync-btn-row">
              {(
                [
                  ["Sequential", "按行逐窗分发"],
                  ["Same", "全部相同文本"],
                  ["RandomNumber", "随机数字"],
                ] as const
              ).map(([m, label]) => (
                <button
                  key={m}
                  type="button"
                  className={`btn xs ${batchMode === m ? "primary" : ""}`}
                  onClick={() => setBatchMode(m)}
                >
                  {label}
                </button>
              ))}
            </div>

            {batchMode === "Sequential" ? (
              <textarea
                className="sync-textarea"
                rows={7}
                placeholder="每行一条文本，第 1 行发给第 1 个窗口，第 2 行发给第 2 个窗口…"
                value={batchLines}
                onChange={(e) => setBatchLines(e.target.value)}
              />
            ) : batchMode === "Same" ? (
              <textarea
                className="sync-textarea"
                rows={4}
                placeholder="输入要同时发送到全部选中窗口的文本…"
                value={sameText}
                onChange={(e) => setSameText(e.target.value)}
              />
            ) : (
              <div className="sync-pair">
                <label>最小值 <input type="number" value={randomMin} onChange={(e) => setRandomMin(Number(e.target.value) || 0)} /></label>
                <label>最大值 <input type="number" value={randomMax} onChange={(e) => setRandomMax(Number(e.target.value) || 0)} /></label>
                <label>小数位 <input type="number" min={0} max={6} value={randomDecimals} onChange={(e) => setRandomDecimals(Math.max(0, Number(e.target.value) || 0))} /></label>
              </div>
            )}

            <div className="sync-btn-row">
              <label className="sync-check">
                <input type="checkbox" checked={clearFirst} onChange={(e) => setClearFirst(e.target.checked)} />
                <span>输入前清空原内容（Ctrl+A → Backspace）</span>
              </label>
              <label className="sync-check">
                <input type="checkbox" checked={pressEnter} onChange={(e) => setPressEnter(e.target.checked)} />
                <span>输入完成后自动按回车</span>
              </label>
            </div>
          </section>
        ) : (
          <section className="sync-card">
            <div className="sync-card-head">
              <div>
                <h3>实时事件回执流（SSE）</h3>
                <p>实时记录每一次主控操作分发到各从控窗口的执行结果、耗时与错误码。</p>
              </div>
              <div className="sync-btn-row">
                <button type="button" className="btn xs" onClick={() => setStreamPaused((p) => !p)}>
                  {streamPaused ? "继续接收" : "暂停滚动"}
                </button>
                <button type="button" className="btn xs" onClick={() => setEvents([])}>
                  清空列表
                </button>
              </div>
            </div>

            {Object.keys(healthMap).length > 0 && (
              <div className="sync-health-strip">
                {Object.values(healthMap).map((h) => (
                  <div key={h.profileId} className={`sync-health-chip ${h.status}`}>
                    <strong>{profileNameMap.get(h.profileId) ?? h.profileId}</strong>
                    <span>{h.okCount}✓ / {h.failCount}✗</span>
                    {h.lastError && <span className="sync-muted">· {h.lastError}</span>}
                  </div>
                ))}
              </div>
            )}

            {events.length === 0 ? (
              <div className="sync-empty">暂无回执事件。启动同步并在主控窗口操作后，这里会实时显示逐窗口回执。</div>
            ) : (
              <div className="sync-table-wrap">
                <table className="sync-table">
                  <thead>
                    <tr>
                      <th>#</th>
                      <th>时间</th>
                      <th>阶段</th>
                      <th>动作</th>
                      <th>窗口</th>
                      <th>结果 / 耗时</th>
                    </tr>
                  </thead>
                  <tbody>
                    {events.map((ev) => (
                      <tr key={`${ev.seq}-${ev.eventId}-${ev.profileId ?? ""}`}>
                        <td>{ev.seq}</td>
                        <td>{formatTime(ev.ts)}</td>
                        <td><code>{ev.phase}</code></td>
                        <td>{ev.kind}</td>
                        <td>{ev.profileId ? (profileNameMap.get(ev.profileId) ?? ev.profileId) : `共 ${ev.targetCount ?? 0} 窗`}</td>
                        <td>
                          {ev.phase === "sync.window.after" ? (
                            <span className={`sync-pill ${ev.ok !== false ? "ok" : "err"}`}>
                              {ev.ok !== false ? "成功" : ev.error || ev.code || "失败"}
                              {typeof ev.elapsedMs === "number" ? ` · ${ev.elapsedMs}ms` : ""}
                            </span>
                          ) : ev.phase === "sync.after" ? (
                            <span>{ev.okCount ?? 0} 成功 / {ev.failCount ?? 0} 失败</span>
                          ) : (
                            <span className="sync-muted">已下发</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
