import { useCallback, useEffect, useRef, useState, type MouseEvent, type WheelEvent } from "react";
import { createPortal } from "react-dom";
import {
  fetchLiveViewProfiles,
  liveViewStreamUrl,
  sendLiveViewAction,
  type LiveViewProfile,
} from "../api.ts";

interface LiveViewPanelProps {
  open: boolean;
  compact?: boolean;
  onClose: () => void;
  onRunningCountChange?: (count: number) => void;
}

interface FramePayload {
  data: string;
  width: number;
  height: number;
  url: string;
  title: string;
  ts: number;
  mode: "screencast" | "snapshot";
}

export function LiveViewPanel({ open, compact = false, onClose, onRunningCountChange }: LiveViewPanelProps) {
  const [profiles, setProfiles] = useState<LiveViewProfile[]>([]);
  const [selectedId, setSelectedId] = useState<string>("");
  const [theater, setTheater] = useState<boolean>(false);
  const [quality, setQuality] = useState<"smooth" | "hd">("smooth");
  const [interactive, setInteractive] = useState<boolean>(false);
  const [paused, setPaused] = useState<boolean>(false);
  const [streamState, setStreamState] = useState<"idle" | "connecting" | "live" | "error">("idle");
  const [errorText, setErrorText] = useState<string>("");
  const [meta, setMeta] = useState<{ url: string; title: string; windowState?: string }>({ url: "", title: "" });
  const [fps, setFps] = useState<number>(0);
  const [hasFrame, setHasFrame] = useState<boolean>(false);
  const [actionBusy, setActionBusy] = useState<string>("");
  const [copiedUrl, setCopiedUrl] = useState<boolean>(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const frameTimesRef = useRef<number[]>([]);
  const wheelThrottleRef = useRef<number>(0);
  const clickRippleRef = useRef<{ x: number; y: number; id: number } | null>(null);
  const [ripple, setRipple] = useState<{ x: number; y: number; id: number } | null>(null);

  const loadProfiles = useCallback(async () => {
    try {
      const list = await fetchLiveViewProfiles();
      setProfiles(list);
      onRunningCountChange?.(list.length);
      setSelectedId((prev) => {
        if (prev && list.some((p) => p.id === prev)) return prev;
        const bgFirst = list.find((p) => p.background) ?? list[0];
        return bgFirst?.id ?? "";
      });
    } catch {
      // ignore transient poll error
    }
  }, [onRunningCountChange]);

  useEffect(() => {
    void loadProfiles();
    const timer = window.setInterval(() => { void loadProfiles(); }, open ? 2500 : 6000);
    return () => window.clearInterval(timer);
  }, [open, loadProfiles]);

  useEffect(() => {
    if (!theater) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.preventDefault();
        setTheater(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [theater]);

  useEffect(() => {
    if (!open || !selectedId || paused) {
      setStreamState("idle");
      setFps(0);
      return;
    }

    setStreamState("connecting");
    setErrorText("");
    setHasFrame(false);
    frameTimesRef.current = [];

    const url = liveViewStreamUrl(selectedId, {
      quality: quality === "hd" ? 86 : 68,
      maxWidth: theater ? 1440 : 1080,
      maxHeight: theater ? 900 : 680,
    });
    const es = new EventSource(url);
    let disposed = false;
    let pendingImg: HTMLImageElement | null = null;

    es.addEventListener("status", (ev) => {
      if (disposed) return;
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as { state?: string; message?: string };
        if (parsed.state === "live") setStreamState("live");
        else if (parsed.state === "connecting") setStreamState("connecting");
        else if (parsed.state === "error") {
          setStreamState("error");
          setErrorText(parsed.message || "实时画面连接中断");
        }
      } catch {}
    });

    es.addEventListener("meta", (ev) => {
      if (disposed) return;
      try {
        const parsed = JSON.parse((ev as MessageEvent).data) as { url?: string; title?: string; windowState?: string };
        setMeta({
          url: parsed.url ?? "",
          title: parsed.title ?? "",
          windowState: parsed.windowState,
        });
      } catch {}
    });

    es.addEventListener("frame", (ev) => {
      if (disposed) return;
      try {
        const frame = JSON.parse((ev as MessageEvent).data) as FramePayload;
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
          if (ctx) {
            ctx.drawImage(img, 0, 0, w, h);
          }
          setHasFrame(true);
          setStreamState("live");
        };
        img.src = `data:image/jpeg;base64,${frame.data}`;
      } catch {}
    });

    es.onerror = () => {
      if (disposed) return;
      setStreamState("error");
      setErrorText("连接已断开，正在等待环境恢复…");
    };

    return () => {
      disposed = true;
      pendingImg = null;
      es.close();
    };
  }, [open, selectedId, quality, theater, paused]);

  if (!open) return null;

  const selectedProfile = profiles.find((p) => p.id === selectedId) ?? null;

  const runAction = async (action: "bringToFront" | "minimize" | "reload" | "back" | "forward") => {
    if (!selectedId || actionBusy) return;
    setActionBusy(action);
    try {
      await sendLiveViewAction(selectedId, { action });
      if (action === "bringToFront" || action === "minimize") {
        window.setTimeout(() => { void loadProfiles(); }, 300);
      }
    } catch {
      // ignore
    } finally {
      setActionBusy("");
    }
  };

  const onCanvasClick = async (ev: MouseEvent<HTMLCanvasElement>) => {
    if (!interactive || !selectedId) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return;
    const x = Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width));
    const y = Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height));
    const nextRipple = { x: x * 100, y: y * 100, id: Date.now() };
    clickRippleRef.current = nextRipple;
    setRipple(nextRipple);
    window.setTimeout(() => {
      if (clickRippleRef.current?.id === nextRipple.id) setRipple(null);
    }, 420);
    try {
      await sendLiveViewAction(selectedId, { action: "click", x, y });
    } catch {}
  };

  const onCanvasWheel = (ev: WheelEvent<HTMLCanvasElement>) => {
    if (!interactive || !selectedId) return;
    const now = performance.now();
    if (now - wheelThrottleRef.current < 90) return;
    wheelThrottleRef.current = now;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const rect = canvas.getBoundingClientRect();
    const x = rect.width > 0 ? Math.max(0, Math.min(1, (ev.clientX - rect.left) / rect.width)) : 0.5;
    const y = rect.height > 0 ? Math.max(0, Math.min(1, (ev.clientY - rect.top) / rect.height)) : 0.5;
    void sendLiveViewAction(selectedId, { action: "wheel", x, y, deltaY: Math.round(ev.deltaY) }).catch(() => {});
  };

  const copyCurrentUrl = () => {
    if (!meta.url) return;
    void navigator.clipboard?.writeText(meta.url).then(() => {
      setCopiedUrl(true);
      window.setTimeout(() => setCopiedUrl(false), 1400);
    }).catch(() => {});
  };

  const body = (
    <div className={`lv-shell${theater ? " is-theater" : ""}${compact && !theater ? " is-compact" : ""}`}>
      <div className="lv-header">
        <div className="lv-header-left">
          <span className={`lv-status-pill is-${streamState}`}>
            <span className="lv-status-dot" aria-hidden="true" />
            <span>
              {streamState === "live"
                ? `LIVE${fps > 0 ? ` · ${fps}fps` : ""}`
                : streamState === "connecting"
                  ? "连接中…"
                  : paused
                    ? "已暂停"
                    : "待机"}
            </span>
          </span>
          {profiles.length > 0 && (
            <div className="lv-profile-tabs" role="tablist" aria-label="运行中的环境">
              {profiles.map((p) => (
                <button
                  key={p.id}
                  type="button"
                  role="tab"
                  aria-selected={p.id === selectedId}
                  className={`lv-profile-tab${p.id === selectedId ? " is-active" : ""}`}
                  onClick={() => setSelectedId(p.id)}
                  title={`${p.name} (#${p.serial})${p.background ? " · 后台静默" : " · 前台"}`}
                >
                  <span className="lv-profile-serial">#{p.serial}</span>
                  <span className="lv-profile-name">{p.name}</span>
                  {p.background && <span className="lv-bg-tag">后台</span>}
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="lv-header-actions">
          {selectedId && (
            <>
              <div className="lv-segmented" role="group" aria-label="画质">
                <button
                  type="button"
                  className={quality === "smooth" ? "is-active" : ""}
                  onClick={() => setQuality("smooth")}
                >流畅</button>
                <button
                  type="button"
                  className={quality === "hd" ? "is-active" : ""}
                  onClick={() => setQuality("hd")}
                >高清</button>
              </div>
              <button
                type="button"
                className={`lv-chip-btn${interactive ? " is-active" : ""}`}
                onClick={() => setInteractive((v) => !v)}
                title={interactive ? "已开启画面直控：可直接点击/滚轮操作后台页面" : "开启后可直接在实时画面内点击或滚动页面"}
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <path d="M3.5 2.5l9 4.5-4 1.3-1.3 4-3.7-9.8z" />
                </svg>
                <span>{interactive ? "直控中" : "直控"}</span>
              </button>
              <button
                type="button"
                className="lv-chip-btn is-primary"
                disabled={!!actionBusy}
                onClick={() => void runAction("bringToFront")}
                title="把此环境窗口置前到桌面由你接管"
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                  <rect x="2.5" y="4.5" width="8.5" height="9" rx="1.6" />
                  <path d="M5.5 4.5V3.4A1.4 1.4 0 0 1 6.9 2h5.7A1.4 1.4 0 0 1 14 3.4v6.7a1.4 1.4 0 0 1-1.4 1.4H11" />
                </svg>
                <span>前台接管</span>
              </button>
              <button
                type="button"
                className="lv-icon-btn"
                disabled={!!actionBusy}
                onClick={() => void runAction("minimize")}
                title="退回后台最小化"
                aria-label="退回后台最小化"
              >
                <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                  <path d="M3.5 11.5h9" />
                </svg>
              </button>
              <button
                type="button"
                className="lv-icon-btn"
                onClick={() => setPaused((v) => !v)}
                title={paused ? "恢复实时画面" : "暂停实时画面（零占用）"}
                aria-label={paused ? "恢复实时画面" : "暂停实时画面"}
              >
                {paused ? (
                  <svg viewBox="0 0 16 16" fill="currentColor"><path d="M5 3.2l8 4.8-8 4.8V3.2z" /></svg>
                ) : (
                  <svg viewBox="0 0 16 16" fill="currentColor"><rect x="4" y="3.2" width="2.8" height="9.6" rx="0.8" /><rect x="9.2" y="3.2" width="2.8" height="9.6" rx="0.8" /></svg>
                )}
              </button>
            </>
          )}
          <button
            type="button"
            className="lv-icon-btn"
            onClick={() => setTheater((v) => !v)}
            title={theater ? "退出影院模式 (Esc)" : "影院全屏查看"}
            aria-label={theater ? "退出影院模式" : "影院全屏查看"}
          >
            {theater ? (
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M6 2.5v3.5H2.5M10 2.5v3.5h3.5M6 13.5V10H2.5M10 13.5V10h3.5" />
              </svg>
            ) : (
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <path d="M2.5 6V2.5H6M13.5 6V2.5H10M2.5 10v3.5H6M13.5 10v3.5H10" />
              </svg>
            )}
          </button>
          <button
            type="button"
            className="lv-icon-btn"
            onClick={() => { setTheater(false); onClose(); }}
            title="关闭实时画面"
            aria-label="关闭实时画面"
          >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
      </div>

      {selectedId && (
        <div className="lv-urlbar">
          <div className="lv-nav-btns">
            <button type="button" className="lv-nav-btn" onClick={() => void runAction("back")} title="后退">‹</button>
            <button type="button" className="lv-nav-btn" onClick={() => void runAction("forward")} title="前进">›</button>
            <button type="button" className="lv-nav-btn" onClick={() => void runAction("reload")} title="刷新页面">↻</button>
          </div>
          <button type="button" className="lv-url-pill" onClick={copyCurrentUrl} title={meta.url || "当前页面地址"}>
            <span className="lv-url-text">{copiedUrl ? "已复制链接 ✓" : (meta.url || meta.title || "正在读取页面地址…")}</span>
          </button>
          {meta.windowState && (
            <span className="lv-winstate-tag">
              {meta.windowState === "minimized" ? "后台最小化" : meta.windowState === "normal" ? "桌面窗口" : meta.windowState}
            </span>
          )}
        </div>
      )}

      <div className={`lv-stage${interactive ? " is-interactive" : ""}`}>
        {profiles.length === 0 ? (
          <div className="lv-empty">
            <div className="lv-empty-orb" aria-hidden="true">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                <rect x="2.5" y="4" width="19" height="13.5" rx="2.5" />
                <path d="M8.5 20.5h7M12 17.5v3" />
              </svg>
            </div>
            <strong>当前暂无运行中的浏览器环境</strong>
            <span>当 AI 或你打开任意 Chromium 环境后，此处会自动接入实时画面。</span>
          </div>
        ) : (
          <>
            <canvas
              ref={canvasRef}
              className={`lv-canvas${hasFrame ? " is-ready" : ""}`}
              onClick={onCanvasClick}
              onWheel={onCanvasWheel}
            />
            {ripple && (
              <span
                key={ripple.id}
                className="lv-click-ripple"
                style={{ left: `${ripple.x}%`, top: `${ripple.y}%` }}
                aria-hidden="true"
              />
            )}
            {(!hasFrame || paused || streamState === "error") && (
              <div className="lv-overlay-msg">
                {paused ? (
                  <>
                    <strong>实时预览已暂停</strong>
                    <span>当前零画面占用，点击播放按钮随时恢复</span>
                  </>
                ) : streamState === "error" ? (
                  <>
                    <strong>{errorText || "实时画面暂不可用"}</strong>
                    <span>{selectedProfile ? `环境 #${selectedProfile.serial} (${selectedProfile.name})` : ""}</span>
                  </>
                ) : (
                  <>
                    <span className="lv-shimmer-ring" aria-hidden="true" />
                    <strong>正在建立超低延迟画面通道…</strong>
                    <span>{selectedProfile ? `环境 #${selectedProfile.serial} · ${selectedProfile.name}` : ""}</span>
                  </>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );

  if (theater) {
    return createPortal(
      <div
        className="lv-theater-backdrop"
        role="dialog"
        aria-modal="true"
        aria-label="实时画面影院视图"
        onMouseDown={(ev) => { if (ev.target === ev.currentTarget) setTheater(false); }}
      >
        {body}
      </div>,
      document.body,
    );
  }

  return body;
}
