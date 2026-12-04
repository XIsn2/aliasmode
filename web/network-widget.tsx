import React, { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  checkNetworkConnection,
  fetchNetworkSettings,
  saveNetworkSettings,
  type LocalProxyConfigMode,
  type NetworkCheckResult,
  type NetworkProxySettings,
} from "./api.ts";
import { useExitTransition } from "./use-exit-transition.ts";

const DEFAULT_SETTINGS: NetworkProxySettings = {
  useLocalProxy: false,
  mode: "auto",
  host: "127.0.0.1",
  port: 0,
};

const MODE_OPTIONS: ReadonlyArray<{ value: LocalProxyConfigMode; label: string }> = [
  { value: "auto", label: "自动检测可用代理" },
  { value: "http", label: "手动配置HTTP" },
  { value: "socks5", label: "手动配置SOCKS" },
];

function signalBarsForCheck(
  checking: boolean,
  check: NetworkCheckResult | null,
): { level: 0 | 1 | 2 | 3 | 4; tone: "checking" | "good" | "fair" | "poor" | "offline" } {
  if (checking) return { level: 4, tone: "checking" };
  if (!check) return { level: 3, tone: "good" };
  if (!check.ok) return { level: 0, tone: "offline" };
  const ms = check.latencyMs ?? 500;
  if (ms <= 350) return { level: 4, tone: "good" };
  if (ms <= 900) return { level: 3, tone: "good" };
  if (ms <= 1600) return { level: 2, tone: "fair" };
  return { level: 1, tone: "poor" };
}

/** Dynamic 4-level phone-style WiFi signal icon (dot + 3 arcs). */
export function WifiSignalIcon({
  checking = false,
  level = 4,
  tone = "good",
  size = 18,
  className = "",
}: {
  checking?: boolean;
  level?: 0 | 1 | 2 | 3 | 4;
  tone?: "checking" | "good" | "fair" | "poor" | "offline";
  size?: number;
  className?: string;
}) {
  const cls = [
    "net-wifi-svg",
    checking ? "is-checking" : "",
    `tone-${tone}`,
    className,
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <svg
      className={cls}
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      {/* Bar 4 (outermost arc) */}
      <path
        className={`wifi-bar wifi-bar-4${!checking && level >= 4 ? " on" : ""}${!checking && level === 4 ? " top-active" : ""}`}
        d="M2.2 8.82a15 15 0 0 1 19.6 0"
      />
      {/* Bar 3 */}
      <path
        className={`wifi-bar wifi-bar-3${!checking && level >= 3 ? " on" : ""}${!checking && level === 3 ? " top-active" : ""}`}
        d="M5.4 12.2a10.5 10.5 0 0 1 13.2 0"
      />
      {/* Bar 2 */}
      <path
        className={`wifi-bar wifi-bar-2${!checking && level >= 2 ? " on" : ""}${!checking && level === 2 ? " top-active" : ""}`}
        d="M8.7 15.6a5.8 5.8 0 0 1 6.6 0"
      />
      {/* Bar 1 (center dot) */}
      <circle
        className={`wifi-bar wifi-bar-1${!checking && level >= 1 ? " on" : ""}${!checking && level === 1 ? " top-active" : ""}`}
        cx="12"
        cy="19.1"
        r="1.35"
        fill="currentColor"
        stroke="none"
      />
      {!checking && tone === "offline" && (
        <path className="wifi-slash" d="M4 4l16 16" strokeWidth="2" />
      )}
    </svg>
  );
}

/** Radio-tower / broadcast icon used on the "设置网络" action row (matches reference). */
function BroadcastIcon({ size = 16 }: { size?: number }) {
  return (
    <svg
      className="net-broadcast-svg"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
    >
      <path d="M4.9 16.1a10 10 0 0 1 0-10.2" />
      <path d="M19.1 5.9a10 10 0 0 1 0 10.2" />
      <path d="M8.1 13.5a5.5 5.5 0 0 1 0-5" />
      <path d="M15.9 8.5a5.5 5.5 0 0 1 0 5" />
      <circle cx="12" cy="11" r="1.4" fill="currentColor" stroke="none" />
      <path d="M12 12.4V20" />
    </svg>
  );
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below.
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function NetworkStatusWidget() {
  const [savedSettings, setSavedSettings] = useState<NetworkProxySettings>(DEFAULT_SETTINGS);
  const [tunDetected, setTunDetected] = useState(false);
  const [liveCheck, setLiveCheck] = useState<NetworkCheckResult | null>(null);
  const [liveChecking, setLiveChecking] = useState(false);

  // Hover popover state
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [hoverCopyDone, setHoverCopyDone] = useState(false);
  const leaveTimerRef = useRef<number | null>(null);
  const wrapRef = useRef<HTMLDivElement | null>(null);

  // Modal state
  const [modalOpen, setModalOpen] = useState(false);
  const [draft, setDraft] = useState<NetworkProxySettings>(DEFAULT_SETTINGS);
  const [portInput, setPortInput] = useState<string>("");
  const [modeMenuOpen, setModeMenuOpen] = useState(false);
  const [modalCheck, setModalCheck] = useState<NetworkCheckResult | null>(null);
  const [modalChecking, setModalChecking] = useState(false);
  const [modalTestedOk, setModalTestedOk] = useState(false);
  const [saving, setSaving] = useState(false);
  const [modalCopyDone, setModalCopyDone] = useState(false);
  const modeMenuRef = useRef<HTMLDivElement | null>(null);

  const popoverExit = useExitTransition(popoverOpen ? true : null, 150);
  const modalExit = useExitTransition(modalOpen ? true : null, 200);
  const modeMenuExit = useExitTransition(modeMenuOpen ? true : null, 140);

  const runLiveCheck = useCallback(async (settings?: NetworkProxySettings) => {
    setLiveChecking(true);
    try {
      const res = await checkNetworkConnection(settings);
      if (res.result) {
        setLiveCheck(res.result);
        setTunDetected(res.result.tunDetected);
      }
    } catch {
      // Keep previous check state on transient error.
    } finally {
      setLiveChecking(false);
    }
  }, []);

  // Load saved settings and trigger initial background egress check on mount.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetchNetworkSettings();
        if (cancelled) return;
        setSavedSettings(res.settings);
        setTunDetected(res.tunDetected);
        if (res.lastCheck) {
          setLiveCheck(res.lastCheck);
        } else {
          void runLiveCheck(res.settings);
        }
      } catch {
        // Ignore startup errors if backend is still booting.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [runLiveCheck]);

  // Close custom dropdown when clicking outside
  useEffect(() => {
    if (!modeMenuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (modeMenuRef.current && !modeMenuRef.current.contains(e.target as Node)) {
        setModeMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [modeMenuOpen]);

  // Close modal on Escape
  useEffect(() => {
    if (!modalOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        if (modeMenuOpen) setModeMenuOpen(false);
        else setModalOpen(false);
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [modalOpen, modeMenuOpen]);

  const cancelLeave = () => {
    if (leaveTimerRef.current !== null) {
      window.clearTimeout(leaveTimerRef.current);
      leaveTimerRef.current = null;
    }
  };

  const handleMouseEnter = () => {
    cancelLeave();
    setPopoverOpen(true);
    if (!liveCheck && !liveChecking) {
      void runLiveCheck(savedSettings);
    }
  };

  const handleMouseLeave = () => {
    cancelLeave();
    leaveTimerRef.current = window.setTimeout(() => {
      setPopoverOpen(false);
    }, 180);
  };

  const openNetworkModal = () => {
    cancelLeave();
    setPopoverOpen(false);
    setDraft({ ...savedSettings });
    setPortInput(savedSettings.port > 0 ? String(savedSettings.port) : "");
    setModeMenuOpen(false);
    setModalCheck(null);
    setModalChecking(false);
    setModalTestedOk(false);
    setModalCopyDone(false);
    setModalOpen(true);
  };

  const updateDraft = (patch: Partial<NetworkProxySettings>) => {
    setDraft((prev) => ({ ...prev, ...patch }));
    // Editing settings invalidates prior test until re-verified
    setModalTestedOk(false);
  };

  const handleModalCheck = async () => {
    if (modalChecking) return;
    setModalChecking(true);
    setModalTestedOk(false);
    try {
      const res = await checkNetworkConnection(draft);
      if (res.result) {
        setModalCheck(res.result);
        setTunDetected(res.result.tunDetected);
        setModalTestedOk(res.result.ok);
        if (res.result.detectedProxy && draft.useLocalProxy && draft.mode === "auto") {
          setDraft((prev) => ({
            ...prev,
            host: res.result!.detectedProxy!.host,
            port: res.result!.detectedProxy!.port,
          }));
          setPortInput(res.result!.detectedProxy!.port > 0 ? String(res.result!.detectedProxy!.port) : "");
        }
      } else {
        setModalCheck({
          ok: false,
          tunDetected,
          proxyInfoShort: tunDetected ? "TUN模式" : "直连",
          proxyInfoDetail: tunDetected ? "发现Tun模式-优先" : "直连",
          error: res.error || "网络检测失败",
          checkedAt: new Date().toISOString(),
          log: `[MlioNix Network Check] ${res.error || "网络检测失败"}`,
        });
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "网络检测失败";
      setModalCheck({
        ok: false,
        tunDetected,
        proxyInfoShort: tunDetected ? "TUN模式" : "直连",
        proxyInfoDetail: tunDetected ? "发现Tun模式-优先" : "直连",
        error: msg,
        checkedAt: new Date().toISOString(),
        log: `[MlioNix Network Check] ${msg}`,
      });
    } finally {
      setModalChecking(false);
    }
  };

  const handleApplySave = async () => {
    if (!modalTestedOk || saving) return;
    setSaving(true);
    try {
      const res = await saveNetworkSettings(draft);
      if (res.ok) {
        setSavedSettings(res.settings);
        if (modalCheck) {
          setLiveCheck(modalCheck);
        }
        setModalOpen(false);
      }
    } finally {
      setSaving(false);
    }
  };

  const buildFallbackLog = () =>
    [
      `[MlioNix Network Status] ${new Date().toISOString()}`,
      `IP: ${liveCheck?.ip ?? "待检测"}`,
      `地区: ${liveCheck?.location ?? "待检测"}`,
      `检测时长: ${liveCheck?.latencyMs != null ? `${liveCheck.latencyMs}ms` : "待检测"}`,
      `代理信息: ${liveCheck?.proxyInfoShort ?? (tunDetected ? "TUN模式" : "直连")}`,
    ].join("\n");

  const handleHoverCopy = async () => {
    const ok = await copyText(liveCheck?.log || buildFallbackLog());
    if (ok) {
      setHoverCopyDone(true);
      window.setTimeout(() => setHoverCopyDone(false), 1600);
    }
  };

  const handleModalCopy = async () => {
    const text = modalCheck?.log || liveCheck?.log || buildFallbackLog();
    const ok = await copyText(text);
    if (ok) {
      setModalCopyDone(true);
      window.setTimeout(() => setModalCopyDone(false), 1600);
    }
  };

  const signal = signalBarsForCheck(liveChecking, liveCheck);
  const currentModeLabel =
    MODE_OPTIONS.find((opt) => opt.value === draft.mode)?.label ?? "自动检测可用代理";
  const isManualMode = draft.mode === "http" || draft.mode === "socks5";

  return (
    <>
      <div
        className="menuwrap net-status-wrap"
        ref={wrapRef}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={handleMouseLeave}
      >
        <button
          type="button"
          className={`iconbtn net-wifi-btn${popoverOpen ? " on" : ""}${liveChecking ? " is-checking" : ""}`}
          aria-label="当前出口与网络设置"
          aria-expanded={popoverOpen}
          onClick={() => {
            setPopoverOpen((o) => !o);
            if (!liveChecking) void runLiveCheck(savedSettings);
          }}
        >
          <WifiSignalIcon
            checking={liveChecking}
            level={signal.level}
            tone={signal.tone}
            size={18}
          />
        </button>

        {popoverExit.shouldRender && (
          <div
            className={`popover below-right net-hover-card${popoverExit.isExiting ? " is-exiting" : ""}`}
            onMouseEnter={cancelLeave}
            onMouseLeave={handleMouseLeave}
          >
            <div className="net-hover-head">
              <span className="net-hover-title">当前出口</span>
              <button
                type="button"
                className={`net-copy-btn${hoverCopyDone ? " copied" : ""}`}
                onClick={() => void handleHoverCopy()}
              >
                {hoverCopyDone ? "已复制" : "复制日志"}
              </button>
            </div>
            <div className="net-hover-rows">
              <div className="net-hover-row">
                <span className="net-hover-lbl">IP</span>
                <span className="net-hover-val">
                  {liveChecking && !liveCheck?.ip ? "检测中…" : liveCheck?.ip ?? "待检测"}
                </span>
              </div>
              <div className="net-hover-row">
                <span className="net-hover-lbl">地区</span>
                <span className="net-hover-val">
                  {liveChecking && !liveCheck?.location ? "检测中…" : liveCheck?.location ?? "待检测"}
                </span>
              </div>
              <div className="net-hover-row">
                <span className="net-hover-lbl">检测时长</span>
                <span className="net-hover-val">
                  {liveChecking && liveCheck?.latencyMs == null
                    ? "检测中…"
                    : liveCheck?.latencyMs != null
                      ? `${liveCheck.latencyMs}ms`
                      : "待检测"}
                </span>
              </div>
              <div className="net-hover-row">
                <span className="net-hover-lbl">代理信息</span>
                <span className="net-hover-val">
                  {liveCheck?.proxyInfoShort ?? (tunDetected ? "TUN模式" : "直连")}
                </span>
              </div>
            </div>
            <div className="net-hover-sep" />
            <button
              type="button"
              className="net-hover-setup-btn"
              onClick={openNetworkModal}
            >
              <BroadcastIcon size={17} />
              <span>设置网络</span>
            </button>
          </div>
        )}
      </div>

      {modalExit.shouldRender && createPortal(
        <div
          className={`modal-backdrop net-modal-backdrop${modalExit.isExiting ? " is-exiting" : ""}`}
          onMouseDown={(e) => {
            if (e.target === e.currentTarget) setModalOpen(false);
          }}
        >
          <div
            className={`modal net-modal${modalExit.isExiting ? " is-exiting" : ""}`}
            role="dialog"
            aria-modal="true"
            aria-label="网络设置"
          >
            <div className="net-modal-head">
              <h2>网络设置</h2>
              <button
                type="button"
                className="net-modal-close"
                aria-label="关闭"
                onClick={() => setModalOpen(false)}
              >
                ×
              </button>
            </div>

            <div className="net-modal-body">
              <div className="net-modal-card">
                <div className="net-form-row net-toggle-row">
                  <span className="net-form-lbl">网络连接</span>
                  <div className="net-form-ctl net-switch-ctl">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={draft.useLocalProxy}
                      className={`net-switch${draft.useLocalProxy ? " on" : ""}`}
                      onClick={() => {
                        setModeMenuOpen(false);
                        updateDraft({ useLocalProxy: !draft.useLocalProxy });
                      }}
                    >
                      <span className="net-switch-thumb" />
                    </button>
                    <span className="net-switch-text">使用本地代理连接代理</span>
                  </div>
                </div>

                <div className="net-card-sep" />

                {draft.useLocalProxy && (
                  <>
                    <div className="net-form-row">
                      <span className="net-form-lbl">配置方式</span>
                      <div className="net-form-ctl net-select-wrap" ref={modeMenuRef}>
                        <button
                          type="button"
                          className={`net-select-trigger${modeMenuOpen ? " open" : ""}`}
                          aria-haspopup="listbox"
                          aria-expanded={modeMenuOpen}
                          onClick={() => setModeMenuOpen((o) => !o)}
                        >
                          <span>{currentModeLabel}</span>
                          <svg
                            className={`net-select-chev${modeMenuOpen ? " open" : ""}`}
                            width="15"
                            height="15"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth="2"
                            strokeLinecap="round"
                            strokeLinejoin="round"
                          >
                            <path d="m6 9 6 6 6-6" />
                          </svg>
                        </button>
                        {modeMenuExit.shouldRender && (
                          <div
                            className={`net-select-menu${modeMenuExit.isExiting ? " is-exiting" : ""}`}
                            role="listbox"
                          >
                            {MODE_OPTIONS.map((opt) => (
                              <button
                                key={opt.value}
                                type="button"
                                role="option"
                                aria-selected={draft.mode === opt.value}
                                className={`net-select-opt${draft.mode === opt.value ? " active" : ""}`}
                                onClick={() => {
                                  updateDraft({ mode: opt.value });
                                  setModeMenuOpen(false);
                                }}
                              >
                                {opt.label}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>

                    <div className="net-form-row">
                      <span className="net-form-lbl">代理地址</span>
                      <div className="net-form-ctl net-addr-ctl">
                        <input
                          type="text"
                          className="net-addr-host"
                          disabled={!isManualMode}
                          value={draft.host}
                          placeholder="127.0.0.1"
                          onChange={(e) => updateDraft({ host: e.target.value })}
                        />
                        <input
                          type="number"
                          className="net-addr-port"
                          disabled={!isManualMode}
                          min={0}
                          max={65535}
                          placeholder="0"
                          value={portInput}
                          onChange={(e) => {
                            const raw = e.target.value;
                            if (raw === "") {
                              setPortInput("");
                              updateDraft({ port: 0 });
                              return;
                            }
                            const n = Number(raw);
                            if (!Number.isFinite(n)) return;
                            const clamped = Math.max(0, Math.min(65535, Math.trunc(n)));
                            setPortInput(String(clamped));
                            updateDraft({ port: clamped });
                          }}
                        />
                      </div>
                    </div>
                  </>
                )}

                <div className="net-info-list">
                  <div className="net-info-row">
                    <span className="net-info-lbl">IP</span>
                    <span className="net-info-val">
                      {modalChecking ? "检测中…" : modalCheck?.ip ?? "待检测"}
                    </span>
                  </div>
                  <div className="net-info-row">
                    <span className="net-info-lbl">位置</span>
                    <span className="net-info-val">
                      {modalChecking ? "检测中…" : modalCheck?.location ?? "待检测"}
                    </span>
                  </div>
                  <div className="net-info-row">
                    <span className="net-info-lbl">检测时长</span>
                    <span className="net-info-val">
                      {modalChecking
                        ? "检测中…"
                        : modalCheck?.latencyMs != null
                          ? `${modalCheck.latencyMs} ms`
                          : "待检测"}
                    </span>
                  </div>
                  <div className="net-info-row">
                    <span className="net-info-lbl">代理信息</span>
                    <span className="net-info-val">
                      {modalCheck?.proxyInfoDetail ??
                        (tunDetected ? "发现Tun模式-优先" : "直连")}
                    </span>
                  </div>
                </div>

                <div className="net-check-row">
                  <button
                    type="button"
                    className={`net-check-btn${modalChecking ? " is-checking" : ""}`}
                    disabled={modalChecking}
                    onClick={() => void handleModalCheck()}
                  >
                    {modalChecking && (
                      <WifiSignalIcon checking level={4} tone="checking" size={15} className="net-btn-wifi" />
                    )}
                    <span>
                      {modalChecking ? "检测中…" : modalCheck ? "网络检测" : "检测网络"}
                    </span>
                  </button>
                  {!modalChecking && modalCheck && (
                    <span className={`net-check-status ${modalCheck.ok ? "ok" : "fail"}`}>
                      {modalCheck.ok ? "正常" : modalCheck.error || "异常"}
                    </span>
                  )}
                </div>
              </div>

              <div className="net-modal-note-row">
                <span className="net-modal-note">
                  注：“检测网络”正常后，方可“应用保存”此设置
                </span>
                {modalCheck && (
                  <button
                    type="button"
                    className={`net-copy-log-btn${modalCopyDone ? " copied" : ""}`}
                    onClick={() => void handleModalCopy()}
                  >
                    {modalCopyDone ? "已拷贝" : "拷贝日志"}
                  </button>
                )}
              </div>
            </div>

            <div className="net-modal-foot">
              <button
                type="button"
                className="net-apply-btn"
                disabled={!modalTestedOk || saving}
                onClick={() => void handleApplySave()}
              >
                {saving ? "保存中…" : "应用保存"}
              </button>
              <button
                type="button"
                className="net-close-btn"
                onClick={() => setModalOpen(false)}
              >
                关闭
              </button>
            </div>
          </div>
        </div>,
        document.body
      )}
    </>
  );
}
