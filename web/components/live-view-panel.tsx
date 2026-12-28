import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type WheelEvent } from "react";
import { createPortal } from "react-dom";
import {
  fetchLiveViewProfiles,
  fetchLiveViewSnapshot,
  liveViewStreamUrl,
  sendLiveViewAction,
  type LiveViewProfile,
  type LiveViewSnapshot,
} from "../api.ts";

type LiveViewThemeId = "vision" | "studio" | "macos" | "terminal" | "hud";

const LV_THEME_KEY = "mlionix.liveView.theme.v1";

const LV_THEMES: ReadonlyArray<{
  id: LiveViewThemeId;
  name: string;
  desc: string;
  swatch: string;
}> = [
  { id: "vision", name: "冰川亮玻", desc: "Apple Vision 浅色高透磨砂", swatch: "linear-gradient(135deg,#f8fbff 0%,#dbeafe 100%)" },
  { id: "studio", name: "极简工作室", desc: "Linear / Vercel 哑光石墨黑", swatch: "linear-gradient(135deg,#27272a 0%,#09090b 100%)" },
  { id: "macos", name: "macOS 视窗", desc: "红黄绿交通灯 · 拟物窗口卡片", swatch: "linear-gradient(135deg,#f8fafc 0%,#cbd5e1 100%)" },
  { id: "terminal", name: "量化终端", desc: "Bloomberg 纯黑直角网格", swatch: "linear-gradient(135deg,#000000 0%,#065f46 100%)" },
  { id: "hud", name: "赛博 HUD", desc: "战术瞄准角标 · 扫描线高光", swatch: "linear-gradient(135deg,#020617 0%,#0891b2 100%)" },
];

function readSavedLvTheme(): LiveViewThemeId {
  try {
    const raw = window.localStorage.getItem(LV_THEME_KEY);
    if (raw === "vision" || raw === "studio" || raw === "macos" || raw === "terminal" || raw === "hud") {
      return raw;
    }
  } catch {}
  return "vision";
}

interface LiveViewPanelProps {
  open: boolean;
  compact?: boolean;
  variant?: "dock" | "split";
  focusProfileId?: string;
  focusRequestKey?: number;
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

function formatHost(url: string): string {
  if (!url) return "加载中…";
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "http:" || parsed.protocol === "https:") {
      return parsed.hostname.replace(/^www\./, "");
    }
    return url;
  } catch {
    return url;
  }
}

export function LiveViewPanel({
  open,
  compact = false,
  variant = "split",
  focusProfileId,
  focusRequestKey,
  onClose,
  onRunningCountChange,
}: LiveViewPanelProps) {
  const [profiles, setProfiles] = useState<LiveViewProfile[]>([]);
  const [scopeFilter, setScopeFilter] = useState<"ai" | "all">("ai");
  const [selectedId, setSelectedId] = useState<string>("");
  const [viewMode, setViewMode] = useState<"grid" | "focus">("grid");
  const [pickerOpen, setPickerOpen] = useState<boolean>(false);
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
  const [snapshots, setSnapshots] = useState<Record<string, LiveViewSnapshot>>({});
  const [gridRefreshing, setGridRefreshing] = useState<boolean>(false);
  const [lvTheme, setLvTheme] = useState<LiveViewThemeId>(() => readSavedLvTheme());
  const [themePickerOpen, setThemePickerOpen] = useState<boolean>(false);
  const [themePopPos, setThemePopPos] = useState<{ top: number; right: number }>({ top: 56, right: 16 });

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const pickerRef = useRef<HTMLDivElement | null>(null);
  const themePickerRef = useRef<HTMLDivElement | null>(null);
  const themeBtnRef = useRef<HTMLButtonElement | null>(null);
  const themePopRef = useRef<HTMLDivElement | null>(null);
  const frameTimesRef = useRef<number[]>([]);
  const wheelThrottleRef = useRef<number>(0);
  const clickRippleRef = useRef<{ x: number; y: number; id: number } | null>(null);
  const prevOpenRef = useRef<boolean>(false);
  const userChoseModeRef = useRef<boolean>(false);
  const gridAbortRef = useRef<AbortController | null>(null);
  const gridInFlightRef = useRef<boolean>(false);
  const [ripple, setRipple] = useState<{ x: number; y: number; id: number } | null>(null);

  const loadProfiles = useCallback(async () => {
    try {
      const list = await fetchLiveViewProfiles();
      setProfiles((prev) =>
        prev.length === list.length &&
        prev.every(
          (p, i) =>
            p.id === list[i]?.id &&
            p.name === list[i]?.name &&
            p.serial === list[i]?.serial &&
            p.background === list[i]?.background &&
            p.headless === list[i]?.headless &&
            Boolean(p.aiManaged) === Boolean(list[i]?.aiManaged),
        )
          ? prev
          : list,
      );
      onRunningCountChange?.(list.length);
      setSelectedId((prev) => {
        if (prev && list.some((p) => p.id === prev)) return prev;
        const aiFirst = list.find((p) => p.aiManaged || p.background) ?? list[0];
        return aiFirst?.id ?? "";
      });
      if (!userChoseModeRef.current) {
        if (list.length >= 2) setViewMode("grid");
        else if (list.length === 1) setViewMode("focus");
      } else if (list.length === 1) {
        setViewMode("focus");
      }
    } catch {
      // ignore transient poll error
    }
  }, [onRunningCountChange]);

  useEffect(() => {
    void loadProfiles();
    const timer = window.setInterval(() => { void loadProfiles(); }, open ? 2500 : 5000);
    return () => window.clearInterval(timer);
  }, [open, loadProfiles]);

  // Reset auto mode selection each time the panel is freshly opened
  useEffect(() => {
    if (open && !prevOpenRef.current) {
      userChoseModeRef.current = false;
      setPickerOpen(false);
      if (profiles.length >= 2) setViewMode("grid");
      else if (profiles.length === 1) setViewMode("focus");
    }
    prevOpenRef.current = open;
  }, [open, profiles.length]);

  // Allow external callers (e.g. AgentBatchCard) to jump directly to a specific profile in focus view
  useEffect(() => {
    if (!focusProfileId || !focusRequestKey) return;
    const target = profiles.find((p) => p.id === focusProfileId);
    if (target && !target.aiManaged && !target.background) {
      setScopeFilter("all");
    }
    userChoseModeRef.current = true;
    setSelectedId(focusProfileId);
    setViewMode("focus");
    setPickerOpen(false);
  }, [focusProfileId, focusRequestKey, profiles]);

  const aiProfiles = useMemo(
    () => profiles.filter((p) => Boolean(p.aiManaged || p.background)),
    [profiles],
  );
  const manualProfiles = useMemo(
    () => profiles.filter((p) => !p.aiManaged && !p.background),
    [profiles],
  );
  const effectiveScope: "ai" | "all" = aiProfiles.length > 0 ? scopeFilter : "all";
  const visibleProfiles = useMemo(
    () => (effectiveScope === "ai" ? aiProfiles : profiles),
    [effectiveScope, aiProfiles, profiles],
  );

  useEffect(() => {
    if (visibleProfiles.length === 0) return;
    if (!selectedId || !visibleProfiles.some((p) => p.id === selectedId)) {
      setSelectedId(visibleProfiles[0]!.id);
    }
  }, [visibleProfiles, selectedId]);

  // Close profile dropdown on outside click
  useEffect(() => {
    if (!pickerOpen) return;
    const onDown = (ev: globalThis.MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(ev.target as Node)) {
        setPickerOpen(false);
      }
    };
    window.addEventListener("mousedown", onDown);
    return () => window.removeEventListener("mousedown", onDown);
  }, [pickerOpen]);

  // Close theme picker on outside click or Escape
  useEffect(() => {
    if (!themePickerOpen) return;
    const onDown = (ev: globalThis.MouseEvent) => {
      const target = ev.target as Node;
      if (themePickerRef.current?.contains(target) || themePopRef.current?.contains(target)) {
        return;
      }
      setThemePickerOpen(false);
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") setThemePickerOpen(false);
    };
    window.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey);
    };
  }, [themePickerOpen]);

  const toggleThemePicker = () => {
    if (!themePickerOpen && themeBtnRef.current) {
      const rect = themeBtnRef.current.getBoundingClientRect();
      setThemePopPos({
        top: Math.round(rect.bottom + 8),
        right: Math.max(8, Math.round(window.innerWidth - rect.right)),
      });
    }
    setThemePickerOpen((v) => !v);
  };

  const selectLvTheme = (id: LiveViewThemeId) => {
    setLvTheme(id);
    setThemePickerOpen(false);
    try { window.localStorage.setItem(LV_THEME_KEY, id); } catch {}
  };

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

  // Lightweight 2.5s thumbnail polling for Multi-Profile Grid View (concurrency capped at 2
  // so WebView2's 6-connection HTTP/1.1 pool stays responsive for roster & agent requests).
  const refreshGridSnapshots = useCallback(async (targetProfiles: LiveViewProfile[], showSpinner = false) => {
    if (targetProfiles.length === 0) return;
    if (!showSpinner && gridInFlightRef.current) return;
    if (showSpinner) {
      gridAbortRef.current?.abort();
      setGridRefreshing(true);
    }
    const ac = new AbortController();
    gridAbortRef.current = ac;
    gridInFlightRef.current = true;
    const queue = [...targetProfiles];
    const concurrency = Math.min(2, queue.length);
    try {
      const workers = Array.from({ length: concurrency }, async () => {
        while (queue.length > 0 && !ac.signal.aborted) {
          const prof = queue.shift();
          if (!prof) break;
          try {
            const snap = await fetchLiveViewSnapshot(prof.id, 44, ac.signal);
            if (!ac.signal.aborted && snap.data) {
              setSnapshots((prev) => ({ ...prev, [prof.id]: snap }));
            }
          } catch {
            // ignore transient capture/abort error
          }
        }
      });
      await Promise.all(workers);
    } finally {
      if (gridAbortRef.current === ac) {
        gridAbortRef.current = null;
        gridInFlightRef.current = false;
      }
      if (showSpinner) setGridRefreshing(false);
    }
  }, []);

  useEffect(() => {
    if (!open || viewMode !== "grid" || paused || visibleProfiles.length === 0) return;
    let alive = true;
    const tick = async () => {
      if (!alive) return;
      await refreshGridSnapshots(visibleProfiles, false);
    };
    void tick();
    const timer = window.setInterval(() => { void tick(); }, 2500);
    return () => {
      alive = false;
      gridAbortRef.current?.abort();
      window.clearInterval(timer);
    };
  }, [open, viewMode, paused, visibleProfiles, refreshGridSnapshots]);

  // Single-profile high-FPS SSE screencast in Focus mode
  useEffect(() => {
    if (!open || viewMode !== "focus" || !selectedId || paused) {
      setStreamState("idle");
      setFps(0);
      return;
    }

    setStreamState("connecting");
    setErrorText("");
    setHasFrame(false);
    frameTimesRef.current = [];

    const url = liveViewStreamUrl(selectedId, {
      quality: quality === "hd" ? 86 : 70,
      maxWidth: theater ? 1600 : variant === "split" ? 1360 : 1080,
      maxHeight: theater ? 1000 : variant === "split" ? 860 : 680,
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
  }, [open, viewMode, selectedId, quality, theater, paused, variant]);

  if (!open) return null;

  const selectedIndex = visibleProfiles.findIndex((p) => p.id === selectedId);
  const selectedProfile = selectedIndex >= 0 ? visibleProfiles[selectedIndex]! : null;

  const openFocusFor = (profileId: string) => {
    userChoseModeRef.current = true;
    setSelectedId(profileId);
    setViewMode("focus");
    setPickerOpen(false);
  };

  const openGrid = () => {
    userChoseModeRef.current = true;
    setPickerOpen(false);
    setViewMode("grid");
  };

  const stepProfile = (delta: -1 | 1) => {
    if (visibleProfiles.length < 2) return;
    const base = selectedIndex >= 0 ? selectedIndex : 0;
    const nextIdx = (base + delta + visibleProfiles.length) % visibleProfiles.length;
    setSelectedId(visibleProfiles[nextIdx]!.id);
  };

  const isProfileMinimized = (p: LiveViewProfile): boolean => {
    const snap = snapshots[p.id];
    return snap?.windowState ? snap.windowState === "minimized" : p.background;
  };

  const applyWindowStateOptimistic = (targetId: string, nextState: "normal" | "minimized") => {
    setSnapshots((prev) => {
      const existing = prev[targetId];
      if (!existing) return prev;
      return { ...prev, [targetId]: { ...existing, windowState: nextState } };
    });
    if (targetId === selectedId) {
      setMeta((prev) => ({ ...prev, windowState: nextState }));
    }
  };

  const runActionFor = async (
    targetId: string,
    action: "bringToFront" | "minimize" | "reload" | "back" | "forward",
  ) => {
    if (!targetId || actionBusy) return;
    setActionBusy(`${targetId}:${action}`);
    try {
      await sendLiveViewAction(targetId, { action });
      if (action === "bringToFront" || action === "minimize") {
        const nextState = action === "bringToFront" ? "normal" : "minimized";
        applyWindowStateOptimistic(targetId, nextState);
        window.setTimeout(() => {
          void loadProfiles();
          void fetchLiveViewSnapshot(targetId, 44)
            .then((snap) => { if (snap.data) setSnapshots((prev) => ({ ...prev, [targetId]: snap })); })
            .catch(() => {});
        }, 350);
      }
      if (action === "reload" && viewMode === "grid") {
        window.setTimeout(() => {
          void fetchLiveViewSnapshot(targetId, 44)
            .then((snap) => { if (snap.data) setSnapshots((prev) => ({ ...prev, [targetId]: snap })); })
            .catch(() => {});
        }, 650);
      }
    } catch {
      // ignore
    } finally {
      setActionBusy("");
    }
  };

  const minimizeAllForeground = async () => {
    const fgProfiles = profiles.filter((p) => (p.aiManaged || p.background) && !isProfileMinimized(p));
    if (fgProfiles.length === 0 || actionBusy) return;
    setActionBusy("__all__:minimize");
    try {
      await Promise.allSettled(
        fgProfiles.map(async (p) => {
          await sendLiveViewAction(p.id, { action: "minimize" });
          applyWindowStateOptimistic(p.id, "minimized");
        }),
      );
      window.setTimeout(() => { void loadProfiles(); }, 350);
    } finally {
      setActionBusy("");
    }
  };

  const isFocusedMinimized = meta.windowState
    ? meta.windowState === "minimized"
    : (selectedProfile?.background ?? false);
  const hasForegroundProfiles = profiles.some((p) => (p.aiManaged || p.background) && !isProfileMinimized(p));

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

  const gridColsClass =
    visibleProfiles.length <= 1
      ? "cols-1"
      : visibleProfiles.length <= 4
        ? "cols-2"
        : "cols-3";

  const body = (
    <div
      data-lv-theme={lvTheme}
      className={`lv-shell${theater ? " is-theater" : ""}${variant === "split" && !theater ? " is-split" : ""}${compact && !theater ? " is-compact" : ""}`}
    >
      <div className="lv-header">
        <div className="lv-header-left">
          {aiProfiles.length > 0 && manualProfiles.length > 0 && (
            <div className="lv-segmented" role="group" aria-label="环境范围筛选">
              <button
                type="button"
                className={effectiveScope === "ai" ? "is-active" : ""}
                onClick={() => setScopeFilter("ai")}
                title="仅显示 AI 托管 / 后台会话环境"
              >
                AI ({aiProfiles.length})
              </button>
              <button
                type="button"
                className={effectiveScope === "all" ? "is-active" : ""}
                onClick={() => setScopeFilter("all")}
                title="显示全部运行中的 Chromium 环境（含手动打开的窗口）"
              >
                全部 ({profiles.length})
              </button>
            </div>
          )}
          {viewMode === "grid" ? (
            <>
              <span className={`lv-status-pill ${paused ? "is-idle" : "is-live"}`}>
                <span className="lv-status-dot" aria-hidden="true" />
                <span>{paused ? "已暂停" : `监控墙 · ${visibleProfiles.length} 个环境`}</span>
              </span>
              <span className="lv-grid-tip">点击任意缩略图放大实控</span>
            </>
          ) : (
            <>
              {visibleProfiles.length >= 2 && (
                <button
                  type="button"
                  className="lv-back-grid-btn"
                  onClick={openGrid}
                  title="返回多宫格缩略图墙"
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="2" y="2" width="4.8" height="4.8" rx="1" />
                    <rect x="9.2" y="2" width="4.8" height="4.8" rx="1" />
                    <rect x="2" y="9.2" width="4.8" height="4.8" rx="1" />
                    <rect x="9.2" y="9.2" width="4.8" height="4.8" rx="1" />
                  </svg>
                  <span>全部 ({visibleProfiles.length})</span>
                </button>
              )}

              {selectedProfile && (
                <div className="lv-switcher" ref={pickerRef}>
                  {visibleProfiles.length >= 2 && (
                    <button
                      type="button"
                      className="lv-switch-arrow"
                      onClick={() => stepProfile(-1)}
                      title="上一个环境"
                      aria-label="上一个环境"
                    >‹</button>
                  )}
                  <button
                    type="button"
                    className={`lv-switch-trigger${pickerOpen ? " is-open" : ""}`}
                    onClick={() => visibleProfiles.length >= 2 && setPickerOpen((v) => !v)}
                    title={`${selectedProfile.name} (#${selectedProfile.serial})`}
                  >
                    <span className="lv-profile-serial">#{selectedProfile.serial}</span>
                    <span className="lv-profile-name">{selectedProfile.name}</span>
                    {selectedProfile.background && <span className="lv-bg-tag">后台</span>}
                    {visibleProfiles.length >= 2 && <span className="lv-switch-caret" aria-hidden="true">▾</span>}
                  </button>
                  {visibleProfiles.length >= 2 && (
                    <button
                      type="button"
                      className="lv-switch-arrow"
                      onClick={() => stepProfile(1)}
                      title="下一个环境"
                      aria-label="下一个环境"
                    >›</button>
                  )}

                  {pickerOpen && visibleProfiles.length >= 2 && (
                    <div className="lv-switcher-pop" role="listbox" aria-label="切换运行中的环境">
                      <div className="lv-switcher-pop-head">
                        <span>{effectiveScope === "ai" ? "AI 托管环境" : "运行中的环境"} ({visibleProfiles.length})</span>
                        <button type="button" onClick={openGrid}>宫格总览</button>
                      </div>
                      <div className="lv-switcher-pop-list">
                        {visibleProfiles.map((p) => {
                          const snap = snapshots[p.id];
                          const activeItem = p.id === selectedId;
                          return (
                            <button
                              key={p.id}
                              type="button"
                              role="option"
                              aria-selected={activeItem}
                              className={`lv-switcher-item${activeItem ? " is-active" : ""}`}
                              onClick={() => openFocusFor(p.id)}
                            >
                              <span className="lv-switcher-item-serial">#{p.serial}</span>
                              <span className="lv-switcher-item-info">
                                <strong>{p.name}</strong>
                                {snap?.url && <span>{formatHost(snap.url)}</span>}
                              </span>
                              {p.background && <span className="lv-bg-tag">后台</span>}
                              {activeItem && <span className="lv-switcher-check">✓</span>}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>
              )}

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
            </>
          )}
        </div>

        <div className="lv-header-actions">
          {viewMode === "grid" && visibleProfiles.length > 0 && (
            <>
              {hasForegroundProfiles && (
                <button
                  type="button"
                  className="lv-chip-btn is-return"
                  disabled={!!actionBusy}
                  onClick={() => void minimizeAllForeground()}
                  title="仅将 AI 托管环境的前台窗口一键缩回后台监控墙，不影响手动打开的环境"
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M10 2.5H6a1.5 1.5 0 0 0-1.5 1.5v2" />
                    <path d="M2.5 8.5h11v4a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5v-4z" />
                    <path d="M8 2.5v4.5M6.2 5.3L8 7.1l1.8-1.8" />
                  </svg>
                  <span>全部缩回后台</span>
                </button>
              )}
              <button
                type="button"
                className="lv-chip-btn"
                disabled={gridRefreshing}
                onClick={() => void refreshGridSnapshots(visibleProfiles, true)}
                title="立即刷新当前视图缩略图"
              >
                <span>{gridRefreshing ? "刷新中…" : "↻ 刷新全部"}</span>
              </button>
              <button
                type="button"
                className="lv-icon-btn"
                onClick={() => setPaused((v) => !v)}
                title={paused ? "恢复自动刷新" : "暂停自动刷新"}
                aria-label={paused ? "恢复自动刷新" : "暂停自动刷新"}
              >
                {paused ? (
                  <svg viewBox="0 0 16 16" fill="currentColor"><path d="M5 3.2l8 4.8-8 4.8V3.2z" /></svg>
                ) : (
                  <svg viewBox="0 0 16 16" fill="currentColor"><rect x="4" y="3.2" width="2.8" height="9.6" rx="0.8" /><rect x="9.2" y="3.2" width="2.8" height="9.6" rx="0.8" /></svg>
                )}
              </button>
            </>
          )}

          {viewMode === "focus" && selectedId && (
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
              {isFocusedMinimized ? (
                <button
                  type="button"
                  className="lv-chip-btn is-primary"
                  disabled={!!actionBusy}
                  onClick={() => void runActionFor(selectedId, "bringToFront")}
                  title="把此环境窗口置前到桌面由你接管"
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                    <rect x="2.5" y="4.5" width="8.5" height="9" rx="1.6" />
                    <path d="M5.5 4.5V3.4A1.4 1.4 0 0 1 6.9 2h5.7A1.4 1.4 0 0 1 14 3.4v6.7a1.4 1.4 0 0 1-1.4 1.4H11" />
                  </svg>
                  <span>前台接管</span>
                </button>
              ) : (
                <button
                  type="button"
                  className="lv-chip-btn is-return"
                  disabled={!!actionBusy}
                  onClick={() => void runActionFor(selectedId, "minimize")}
                  title="把此桌面窗口最小化缩回后台监控墙"
                >
                  <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M2.5 8.5h11v4a1.5 1.5 0 0 1-1.5 1.5H4a1.5 1.5 0 0 1-1.5-1.5v-4z" />
                    <path d="M8 2.5v4.5M6.2 5.3L8 7.1l1.8-1.8" />
                  </svg>
                  <span>缩回监控墙</span>
                </button>
              )}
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

          <div className="lv-theme-wrap" ref={themePickerRef}>
            <button
              ref={themeBtnRef}
              type="button"
              className={`lv-chip-btn lv-theme-btn${themePickerOpen ? " is-active" : ""}`}
              onClick={toggleThemePicker}
              title="切换监控墙视觉风格"
              aria-haspopup="menu"
              aria-expanded={themePickerOpen}
            >
              <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="8" cy="8" r="5.5" />
                <circle cx="6.2" cy="6.6" r="0.8" fill="currentColor" stroke="none" />
                <circle cx="9.8" cy="6.6" r="0.8" fill="currentColor" stroke="none" />
                <circle cx="6.8" cy="9.9" r="0.8" fill="currentColor" stroke="none" />
              </svg>
              <span>风格</span>
            </button>
            {themePickerOpen && createPortal(
              <div
                ref={themePopRef}
                data-lv-theme={lvTheme}
                className="lv-theme-pop is-portal"
                role="menu"
                aria-label="选择监控墙风格"
                style={{ position: "fixed", top: themePopPos.top, right: themePopPos.right, zIndex: 10050 }}
              >
                <div className="lv-theme-pop-head">监控墙视觉风格</div>
                {LV_THEMES.map((item) => {
                  const activeItem = lvTheme === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={activeItem}
                      className={`lv-theme-item${activeItem ? " is-active" : ""}`}
                      onClick={() => selectLvTheme(item.id)}
                    >
                      <span className="lv-theme-swatch" style={{ background: item.swatch }} aria-hidden="true" />
                      <span className="lv-theme-text">
                        <span className="lv-theme-name">{item.name}</span>
                        <span className="lv-theme-desc">{item.desc}</span>
                      </span>
                      {activeItem && <span className="lv-theme-check" aria-hidden="true">✓</span>}
                    </button>
                  );
                })}
              </div>,
              document.body,
            )}
          </div>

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
            title="收起实时画面"
            aria-label="收起实时画面"
          >
            <svg viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
              <path d="M4 4l8 8M12 4l-8 8" />
            </svg>
          </button>
        </div>
      </div>

      {viewMode === "focus" && selectedId && (
        <div className="lv-urlbar">
          <div className="lv-nav-btns">
            <button type="button" className="lv-nav-btn" onClick={() => void runActionFor(selectedId, "back")} title="后退">‹</button>
            <button type="button" className="lv-nav-btn" onClick={() => void runActionFor(selectedId, "forward")} title="前进">›</button>
            <button type="button" className="lv-nav-btn" onClick={() => void runActionFor(selectedId, "reload")} title="刷新页面">↻</button>
          </div>
          <button type="button" className="lv-url-pill" onClick={copyCurrentUrl} title={meta.url || "当前页面地址"}>
            <span className="lv-url-text">{copiedUrl ? "已复制链接 ✓" : (meta.url || meta.title || "正在读取页面地址…")}</span>
          </button>
          {meta.windowState && (
            <span className={`lv-winstate-tag${meta.windowState === "minimized" ? " is-bg" : ""}`}>
              {meta.windowState === "minimized" ? "后台静默" : meta.windowState === "normal" ? "桌面窗口" : meta.windowState}
            </span>
          )}
        </div>
      )}

      <div className={`lv-stage${viewMode === "grid" ? " is-grid" : ""}${interactive && viewMode === "focus" ? " is-interactive" : ""}`}>
        {visibleProfiles.length === 0 ? (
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
        ) : viewMode === "grid" ? (
          <div className={`lv-grid ${gridColsClass}`}>
            {visibleProfiles.map((p) => {
              const snap = snapshots[p.id];
              const isMinimized = isProfileMinimized(p);
              return (
                <div
                  key={p.id}
                  className={`lv-tile${p.id === selectedId ? " is-selected" : ""}`}
                  role="button"
                  tabIndex={0}
                  onClick={() => openFocusFor(p.id)}
                  onKeyDown={(ev) => {
                    if (ev.key === "Enter" || ev.key === " ") {
                      ev.preventDefault();
                      openFocusFor(p.id);
                    }
                  }}
                >
                  {lvTheme === "macos" && (
                    <div className="lv-tile-macos-bar" aria-hidden="true">
                      <span className="lv-macos-dots">
                        <i className="is-red" />
                        <i className="is-yellow" />
                        <i className="is-green" />
                      </span>
                      <span className="lv-macos-addr">{snap?.url ? formatHost(snap.url) : p.name}</span>
                      <span className="lv-macos-id">#{p.serial}</span>
                    </div>
                  )}
                  <div className="lv-tile-screen">
                    {snap?.data ? (
                      <img
                        src={`data:image/jpeg;base64,${snap.data}`}
                        alt={`${p.name} (#${p.serial})`}
                        draggable={false}
                      />
                    ) : (
                      <div className="lv-tile-placeholder">
                        <span className="lv-shimmer-ring" aria-hidden="true" />
                        <span>正在获取画面…</span>
                      </div>
                    )}
                    <div className="lv-tile-hover">
                      <span className="lv-tile-zoom-pill">放大查看</span>
                      <div className="lv-tile-hover-actions" onClick={(ev) => ev.stopPropagation()}>
                        {isMinimized ? (
                          <button
                            type="button"
                            className="lv-tile-act"
                            disabled={!!actionBusy}
                            title="把此环境置前到桌面"
                            onClick={() => void runActionFor(p.id, "bringToFront")}
                          >
                            前台接管
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="lv-tile-act is-return"
                            disabled={!!actionBusy}
                            title="把此桌面窗口最小化缩回后台监控墙"
                            onClick={() => void runActionFor(p.id, "minimize")}
                          >
                            缩回后台
                          </button>
                        )}
                        <button
                          type="button"
                          className="lv-tile-act"
                          disabled={!!actionBusy}
                          title="刷新此环境页面"
                          onClick={() => void runActionFor(p.id, "reload")}
                        >
                          ↻
                        </button>
                      </div>
                    </div>
                  </div>
                  <div className="lv-tile-meta">
                    <span className="lv-tile-serial">#{p.serial}</span>
                    <span className="lv-tile-name" title={p.name}>{p.name}</span>
                    <span className={`lv-tile-state${isMinimized ? " is-bg" : ""}`}>
                      {isMinimized ? "后台" : "前台"}
                    </span>
                    <span className="lv-tile-host" title={snap?.url || ""}>
                      {formatHost(snap?.url || "")}
                    </span>
                  </div>
                </div>
              );
            })}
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
