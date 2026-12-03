import { useCallback, useEffect, useMemo, useState } from "react";
import {
  clearCookieBotHistory,
  CookieBotNoProxyConfirmError,
  createCookieBotTemplate,
  deleteCookieBotTemplate,
  fetchCookieBotState,
  renameCookieBotTemplate,
  startCookieBotRun,
  stopCookieBotRun,
  updateCookieBotTemplate,
  type CookieBotConfigPayload,
  type CookieBotProfileRun,
  type CookieBotRun,
  type CookieBotStateSnapshot,
  type CookieBotTemplate,
} from "./api.ts";
import { useTranslation } from "./i18n.tsx";

export interface CookieBotTargetProfile {
  id: string;
  name: string;
  no: string;
  engine: "chromium" | "firefox";
  running: boolean;
  proxy: string | null;
}

const DEFAULT_FALLBACK_URLS = [
  "https://www.aliexpress.com/",
  "https://www.amazon.com/",
  "https://www.ebay.com/",
  "https://www.fiverr.com/",
  "https://www.google.com/",
  "https://www.reddit.com/",
  "https://www.twitch.tv/",
  "https://x.com/",
  "https://www.yahoo.com/",
  "https://www.youtube.com/",
  "https://en.wikipedia.org/",
];

function analyzeUrlText(rawText: string): { valid: string[]; invalid: string[] } {
  const tokens = rawText.split(/[\r\n,\s]+/);
  const valid: string[] = [];
  const invalid: string[] = [];
  const seen = new Set<string>();
  for (const token of tokens) {
    const trimmed = token.trim();
    if (!trimmed) continue;
    try {
      const u = new URL(trimmed);
      if ((u.protocol !== "http:" && u.protocol !== "https:") || !u.hostname.includes(".")) {
        invalid.push(trimmed);
        continue;
      }
      if (!seen.has(u.href)) {
        seen.add(u.href);
        valid.push(u.href);
      }
    } catch {
      invalid.push(trimmed);
    }
  }
  return { valid, invalid };
}

function statusLabel(status: string, t: (k: string, vars?: Record<string, string | number>) => string): string {
  switch (status) {
    case "running": return t("Running");
    case "stopping": return t("Stopping…");
    case "queued": return t("Queued");
    case "succeeded":
    case "completed":
    case "ok": return t("Completed");
    case "partial": return t("Partial");
    case "skipped": return t("Skipped");
    case "timeout": return t("Timed out");
    case "blocked": return t("Blocked");
    case "cancelled": return t("Cancelled");
    case "failed": return t("Failed");
    default: return status;
  }
}

export function CookieBotModal({
  profiles,
  initialTab = "config",
  exiting,
  onClose,
  onRunStateChange,
}: {
  profiles: CookieBotTargetProfile[];
  initialTab?: "config" | "progress";
  /** Phase 2 exit: true while the closing animation plays. */
  exiting?: boolean;
  onClose: () => void;
  onRunStateChange?: (activeRun: CookieBotRun | null) => void;
}) {
  const { t } = useTranslation();
  const [tab, setTab] = useState<"config" | "progress">(initialTab);
  const [state, setState] = useState<CookieBotStateSnapshot | null>(null);
  const [selectedTemplateId, setSelectedTemplateId] = useState("");
  const [urlsText, setUrlsText] = useState("");
  const [stayMinSec, setStayMinSec] = useState(10);
  const [stayMaxSec, setStayMaxSec] = useState(60);
  const [scroll, setScroll] = useState(true);
  const [autoAcceptCookie, setAutoAcceptCookie] = useState(true);
  const [blockImages, setBlockImages] = useState(false);
  const [blockVideo, setBlockVideo] = useState(false);
  const [autoClose, setAutoClose] = useState(false);
  const [headless, setHeadless] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [hintMsg, setHintMsg] = useState<string | null>(null);

  // Template inline prompt states (avoid window.prompt/confirm which Chromium dialogs can block in Tauri)
  const [tplAction, setTplAction] = useState<
    | null
    | { kind: "create" | "rename"; value: string }
    | { kind: "update" | "delete" }
  >(null);

  // Secondary confirmation modal when eligible profiles lack a proxy
  const [noProxyConfirm, setNoProxyConfirm] = useState<Array<{ id: string; name: string }> | null>(null);

  // History inspection selection (null = activeRun or latest history)
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [expandedProfiles, setExpandedProfiles] = useState<Record<string, boolean>>({});

  const refreshState = useCallback(async () => {
    try {
      const snap = await fetchCookieBotState();
      setState(snap);
      onRunStateChange?.(snap.activeRun);
      return snap;
    } catch {
      return null;
    }
  }, [onRunStateChange]);

  useEffect(() => {
    void refreshState();
  }, [refreshState]);

  const activeRun = state?.activeRun ?? null;
  const isActive = Boolean(activeRun && (activeRun.status === "running" || activeRun.status === "stopping"));

  useEffect(() => {
    if (!isActive) return;
    const timer = window.setInterval(() => {
      void refreshState();
    }, 1000);
    return () => window.clearInterval(timer);
  }, [isActive, refreshState]);

  const templates = state?.templates ?? [];
  const defaultUrls = state?.defaultUrls?.length ? state.defaultUrls : DEFAULT_FALLBACK_URLS;
  const selectedTemplate = templates.find((item) => item.id === selectedTemplateId) ?? null;

  const { valid: validUrls, invalid: invalidUrls } = useMemo(() => analyzeUrlText(urlsText), [urlsText]);

  const eligibility = useMemo(() => {
    let eligible = 0;
    let runningCount = 0;
    let firefoxCount = 0;
    const noProxyList: Array<{ id: string; name: string }> = [];
    for (const p of profiles) {
      if (p.engine === "firefox") {
        firefoxCount++;
      } else if (p.running) {
        runningCount++;
      } else {
        eligible++;
        if (!p.proxy) noProxyList.push({ id: p.id, name: p.name });
      }
    }
    return { eligible, runningCount, firefoxCount, noProxyList };
  }, [profiles]);

  const applyTemplate = (tpl: CookieBotTemplate | null) => {
    setSelectedTemplateId(tpl?.id ?? "");
    if (!tpl) return;
    setUrlsText(tpl.urls.join("\n"));
    setStayMinSec(tpl.stayMinSec);
    setStayMaxSec(tpl.stayMaxSec);
    setScroll(tpl.scroll);
    setAutoAcceptCookie(tpl.autoAcceptCookie);
    setBlockImages(tpl.blockImages);
    setBlockVideo(tpl.blockVideo);
    setHeadless(tpl.headless);
    setAutoClose(tpl.headless ? true : tpl.autoClose);
    setError(null);
  };

  const buildConfigPayload = (): CookieBotConfigPayload => {
    const min = Math.max(5, Math.min(180, Math.round(Number(stayMinSec) || 10)));
    const max = Math.max(5, Math.min(180, Math.round(Number(stayMaxSec) || 60)));
    return {
      urls: validUrls,
      stayMinSec: Math.min(min, max),
      stayMaxSec: Math.max(min, max),
      scroll,
      autoAcceptCookie,
      blockImages,
      blockVideo,
      autoClose: headless ? true : autoClose,
      headless,
    };
  };

  const handleToggleHeadless = (next: boolean) => {
    setHeadless(next);
    if (next) setAutoClose(true);
  };

  const handleTemplateActionSubmit = async () => {
    if (!tplAction) return;
    setBusy(true);
    setError(null);
    setHintMsg(null);
    try {
      if (tplAction.kind === "create") {
        const res = await createCookieBotTemplate(tplAction.value.trim(), buildConfigPayload());
        setState(res.state);
        setSelectedTemplateId(res.template.id);
        setHintMsg(t("Template saved"));
      } else if (tplAction.kind === "update" && selectedTemplate) {
        const res = await updateCookieBotTemplate(selectedTemplate.id, buildConfigPayload());
        setState(res.state);
        setHintMsg(t("Template updated"));
      } else if (tplAction.kind === "rename" && selectedTemplate) {
        const res = await renameCookieBotTemplate(selectedTemplate.id, tplAction.value.trim());
        setState(res.state);
        setHintMsg(t("Template renamed"));
      } else if (tplAction.kind === "delete" && selectedTemplate) {
        const snap = await deleteCookieBotTemplate(selectedTemplate.id);
        setState(snap);
        setSelectedTemplateId("");
        setHintMsg(t("Template deleted"));
      }
      setTplAction(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  const launchRun = async (allowNoProxy: boolean) => {
    if (validUrls.length === 0) {
      setError(t("Please enter at least one valid http(s) URL."));
      return;
    }
    if (invalidUrls.length > 0) {
      setError(t("Fix or remove invalid URLs before starting."));
      return;
    }
    if (validUrls.length > 100) {
      setError(t("At most 100 URLs can be run in one batch."));
      return;
    }
    if (profiles.length === 0) {
      setError(t("Please select at least one profile."));
      return;
    }

    setBusy(true);
    setError(null);
    try {
      const res = await startCookieBotRun({
        profileIds: profiles.map((p) => p.id),
        config: buildConfigPayload(),
        ...(selectedTemplate ? { templateId: selectedTemplate.id, templateName: selectedTemplate.name } : {}),
        allowNoProxy,
      });
      setState(res.state);
      setNoProxyConfirm(null);
      setSelectedRunId(res.run.id);
      setTab("progress");
      onRunStateChange?.(res.state.activeRun);
    } catch (caught) {
      if (caught instanceof CookieBotNoProxyConfirmError) {
        setNoProxyConfirm(caught.noProxyProfiles);
      } else {
        setError(caught instanceof Error ? caught.message : String(caught));
      }
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    setBusy(true);
    setError(null);
    try {
      const snap = await stopCookieBotRun();
      setState(snap);
      onRunStateChange?.(snap.activeRun);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  const handleClearHistory = async () => {
    setBusy(true);
    try {
      const snap = await clearCookieBotHistory();
      setState(snap);
      if (!activeRun) setSelectedRunId(null);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught));
    } finally {
      setBusy(false);
    }
  };

  const history = state?.history ?? [];
  const displayedRun: CookieBotRun | null = useMemo(() => {
    if (activeRun && (!selectedRunId || selectedRunId === activeRun.id)) return activeRun;
    if (selectedRunId) {
      const hit = history.find((item) => item.id === selectedRunId);
      if (hit) return hit;
    }
    return activeRun ?? history[0] ?? null;
  }, [activeRun, history, selectedRunId]);

  const toggleExpandProfile = (profileId: string) => {
    setExpandedProfiles((prev) => ({ ...prev, [profileId]: !prev[profileId] }));
  };

  return (
    <div className={exiting ? "modal-backdrop is-exiting" : "modal-backdrop"}>
      <div className="modal cookie-bot-modal" role="dialog" aria-modal="true" aria-labelledby="cookie-bot-title">
        <div className="modal-head" id="cookie-bot-title">
          <div className="cb-head-left">
            <span>{t("Cookie Robot")}</span>
            <span className="cb-head-badge">{t("{count} profile(s) selected", { count: profiles.length })}</span>
          </div>
          <button type="button" className="modal-close" aria-label={t("Close")} onClick={onClose}>×</button>
        </div>

        <div className="cb-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "config"}
            className={`cb-tab${tab === "config" ? " active" : ""}`}
            onClick={() => setTab("config")}
          >
            {t("Configuration")}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "progress"}
            className={`cb-tab${tab === "progress" ? " active" : ""}`}
            onClick={() => setTab("progress")}
          >
            {t("Progress & Logs")}
            {isActive && <span className="cb-live-dot" />}
          </button>
        </div>

        <div className="modal-body cb-body">
          {tab === "config" ? (
            <>
              <div className="cb-notice">
                {t("Cookie Robot warms browser environment storage and history under each profile's fingerprint and proxy. It does not log in, bypass CAPTCHAs, or guarantee ban prevention.")}
              </div>

              {(eligibility.runningCount > 0 || eligibility.firefoxCount > 0 || eligibility.noProxyList.length > 0) && (
                <div className="cb-profile-warnings">
                  {eligibility.runningCount > 0 && (
                    <span className="cb-warn-chip">
                      {t("{count} open profile(s) will be skipped", { count: eligibility.runningCount })}
                    </span>
                  )}
                  {eligibility.firefoxCount > 0 && (
                    <span className="cb-warn-chip">
                      {t("{count} Firefox profile(s) unsupported and skipped", { count: eligibility.firefoxCount })}
                    </span>
                  )}
                  {eligibility.noProxyList.length > 0 && (
                    <span className="cb-warn-chip">
                      {t("{count} profile(s) have no proxy (requires confirmation)", { count: eligibility.noProxyList.length })}
                    </span>
                  )}
                </div>
              )}

              <div className="cb-section">
                <div className="cb-section-head">
                  <label htmlFor="cb-template-select">{t("Template")}</label>
                </div>
                <div className="cb-template-row">
                  <select
                    id="cb-template-select"
                    className="select"
                    value={selectedTemplateId}
                    disabled={busy}
                    onChange={(e) => {
                      const tpl = templates.find((item) => item.id === e.target.value) ?? null;
                      applyTemplate(tpl);
                    }}
                  >
                    <option value="">{t("Select a template")}</option>
                    {templates.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>{tpl.name} ({tpl.urls.length})</option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={busy || validUrls.length === 0 || invalidUrls.length > 0}
                    onClick={() => setTplAction({ kind: "create", value: "" })}
                  >
                    {t("Save as new")}
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={busy || !selectedTemplate || validUrls.length === 0 || invalidUrls.length > 0}
                    onClick={() => setTplAction({ kind: "update" })}
                  >
                    {t("Update template")}
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    disabled={busy || !selectedTemplate}
                    onClick={() => setTplAction({ kind: "rename", value: selectedTemplate?.name ?? "" })}
                  >
                    {t("Rename")}
                  </button>
                  <button
                    type="button"
                    className="btn sm danger-text"
                    disabled={busy || !selectedTemplate}
                    onClick={() => setTplAction({ kind: "delete" })}
                  >
                    {t("Delete")}
                  </button>
                </div>

                {tplAction && (
                  <div className="cb-tpl-confirm">
                    {(tplAction.kind === "create" || tplAction.kind === "rename") ? (
                      <>
                        <input
                          className="input"
                          autoFocus
                          placeholder={t("Template name")}
                          value={tplAction.value}
                          onChange={(e) => setTplAction({ ...tplAction, value: e.target.value })}
                        />
                        <button
                          type="button"
                          className="btn sm primary"
                          disabled={busy || !tplAction.value.trim()}
                          onClick={() => void handleTemplateActionSubmit()}
                        >
                          {t("Save")}
                        </button>
                      </>
                    ) : tplAction.kind === "update" ? (
                      <>
                        <span>{t("Overwrite template “{name}” with current settings?", { name: selectedTemplate?.name ?? "" })}</span>
                        <button type="button" className="btn sm primary" disabled={busy} onClick={() => void handleTemplateActionSubmit()}>
                          {t("Confirm")}
                        </button>
                      </>
                    ) : (
                      <>
                        <span>{t("Delete template “{name}”?", { name: selectedTemplate?.name ?? "" })}</span>
                        <button type="button" className="btn sm danger" disabled={busy} onClick={() => void handleTemplateActionSubmit()}>
                          {t("Delete")}
                        </button>
                      </>
                    )}
                    <button type="button" className="btn sm" disabled={busy} onClick={() => setTplAction(null)}>
                      {t("Cancel")}
                    </button>
                  </div>
                )}
              </div>

              <div className="cb-section">
                <div className="cb-section-head">
                  <label htmlFor="cb-urls-input">
                    {t("Target URLs")} <span className={validUrls.length > 100 ? "cb-count-err" : "muted"}>({validUrls.length} / 100)</span>
                  </label>
                  <div className="cb-url-tools">
                    <button
                      type="button"
                      className="btn ghost xs"
                      disabled={busy}
                      onClick={() => {
                        setUrlsText(defaultUrls.join("\n"));
                        setError(null);
                      }}
                    >
                      {t("Fill default list (11 sites)")}
                    </button>
                    {urlsText.trim() && (
                      <button type="button" className="btn ghost xs" disabled={busy} onClick={() => setUrlsText("")}>
                        {t("Clear")}
                      </button>
                    )}
                  </div>
                </div>
                <textarea
                  id="cb-urls-input"
                  className="input cb-textarea"
                  rows={6}
                  placeholder={t("One http(s) URL per line, up to 100 URLs")}
                  value={urlsText}
                  disabled={busy}
                  onChange={(e) => {
                    setUrlsText(e.target.value);
                    setError(null);
                  }}
                />
                {invalidUrls.length > 0 && (
                  <div className="cb-inline-err">
                    {t("Invalid URL(s): {items}", {
                      items: invalidUrls.slice(0, 3).join(", ") + (invalidUrls.length > 3 ? ` (+${invalidUrls.length - 3})` : ""),
                    })}
                  </div>
                )}
                {validUrls.length > 20 && (
                  <div className="cb-inline-warn">
                    {t("More than 20 URLs entered. Splitting large lists across multiple days and matching proxy region domains works better.")}
                  </div>
                )}
                <p className="hint cb-subhint">
                  {t("URL order and stay duration are randomized independently for each profile. Multiple targets run up to 3 in headful mode or 5 in headless mode.")}
                </p>
              </div>

              <div className="cb-section">
                <div className="cb-stay-row">
                  <span className="cb-stay-label">{t("Stay duration per site (seconds)")}</span>
                  <div className="cb-stay-inputs">
                    <input
                      type="number"
                      className="input cb-num-input"
                      min={5}
                      max={180}
                      value={stayMinSec}
                      disabled={busy}
                      onChange={(e) => setStayMinSec(Number(e.target.value))}
                    />
                    <span className="muted">–</span>
                    <input
                      type="number"
                      className="input cb-num-input"
                      min={5}
                      max={180}
                      value={stayMaxSec}
                      disabled={busy}
                      onChange={(e) => setStayMaxSec(Number(e.target.value))}
                    />
                    <span className="muted">{t("sec (5–180)")}</span>
                  </div>
                </div>
              </div>

              <div className="cb-toggle-grid">
                <label className="extchk">
                  <input type="checkbox" checked={scroll} disabled={busy} onChange={() => setScroll((v) => !v)} />
                  <span>{t("Simulate page scrolling")}</span>
                </label>
                <label className="extchk">
                  <input type="checkbox" checked={autoAcceptCookie} disabled={busy} onChange={() => setAutoAcceptCookie((v) => !v)} />
                  <span>{t("Auto-accept cookie consent banners")}</span>
                </label>
                <label className="extchk" title={t("Applies only to this run to save proxy traffic (not more stealth)")}>
                  <input type="checkbox" checked={blockImages} disabled={busy} onChange={() => setBlockImages((v) => !v)} />
                  <span>{t("Disable image loading (save proxy traffic)")}</span>
                </label>
                <label className="extchk" title={t("Applies only to this run to save proxy traffic (not more stealth)")}>
                  <input type="checkbox" checked={blockVideo} disabled={busy} onChange={() => setBlockVideo((v) => !v)} />
                  <span>{t("Disable video loading (save proxy traffic)")}</span>
                </label>
                <label className="extchk">
                  <input
                    type="checkbox"
                    checked={headless ? true : autoClose}
                    disabled={busy || headless}
                    onChange={() => setAutoClose((v) => !v)}
                  />
                  <span>
                    {t("Close browser window after completion")}
                    {headless && <em className="muted"> · {t("Required in headless mode")}</em>}
                  </span>
                </label>
                <label className="extchk">
                  <input
                    type="checkbox"
                    checked={headless}
                    disabled={busy}
                    onChange={(e) => handleToggleHeadless(e.target.checked)}
                  />
                  <span>{t("Run in headless mode")}</span>
                </label>
              </div>

              {headless && (
                <div className="cb-inline-warn">
                  {t("Headless browsers are easier to detect than headful windows. For high-value accounts, prefer headful mode on the first warm-up.")}
                </div>
              )}

              {hintMsg && <div className="cb-inline-ok">{hintMsg}</div>}
              {error && <div className="modal-err" role="alert">{error}</div>}
            </>
          ) : (
            <div className="cb-progress-panel">
              {history.length > 0 && (
                <div className="cb-history-bar">
                  <select
                    className="select"
                    value={displayedRun?.id ?? ""}
                    onChange={(e) => setSelectedRunId(e.target.value || null)}
                  >
                    {activeRun && (
                      <option value={activeRun.id}>
                        {t("Active run")} ({activeRun.completedProfiles}/{activeRun.totalProfiles})
                      </option>
                    )}
                    {history.map((item) => (
                      <option key={item.id} value={item.id}>
                        {new Date(item.startedAt).toLocaleString()} · {statusLabel(item.status, t)} ({item.succeededProfiles}/{item.totalProfiles})
                      </option>
                    ))}
                  </select>
                  {history.length > 0 && (
                    <button type="button" className="btn sm" disabled={busy || isActive} onClick={() => void handleClearHistory()}>
                      {t("Clear history")}
                    </button>
                  )}
                </div>
              )}

              {displayedRun ? (
                <>
                  <div className="cb-run-summary">
                    <span className={`cb-status-pill is-${displayedRun.status}`}>{statusLabel(displayedRun.status, t)}</span>
                    <span>
                      {t("Profiles: {done}/{total} · Concurrency: {conc} ({mode})", {
                        done: displayedRun.completedProfiles,
                        total: displayedRun.totalProfiles,
                        conc: displayedRun.concurrency,
                        mode: displayedRun.config.headless ? t("Headless") : t("Headful"),
                      })}
                    </span>
                    {displayedRun.status === "running" && activeRun?.id === displayedRun.id && (
                      <button type="button" className="btn sm danger cb-stop-btn" disabled={busy} onClick={() => void handleStop()}>
                        {t("Stop run")}
                      </button>
                    )}
                  </div>

                  <div className="cb-profile-list">
                    {displayedRun.profiles.map((pr: CookieBotProfileRun) => {
                      const open = expandedProfiles[pr.profileId] ?? (displayedRun.profiles.length <= 3 || pr.logs.length > 0);
                      return (
                        <div key={pr.profileId} className="cb-profile-card">
                          <button type="button" className="cb-profile-head" onClick={() => toggleExpandProfile(pr.profileId)}>
                            <div className="cb-profile-title">
                              <span className={`cb-status-pill is-${pr.status}`}>{statusLabel(pr.status, t)}</span>
                              <strong>{pr.profileName}</strong>
                              <span className="muted">
                                {pr.completedUrls}/{pr.totalUrls}
                                {typeof pr.cookiesAfter === "number" && (
                                  <> · {t("Cookies")}: {pr.cookiesBefore ?? 0} → {pr.cookiesAfter} (+{pr.cookiesAdded ?? 0})</>
                                )}
                              </span>
                            </div>
                            <span className="muted">{open ? "▾" : "▸"}</span>
                          </button>
                          {(pr.currentUrl || pr.reason) && (
                            <div className="cb-profile-meta">
                              {pr.currentUrl && <span>{t("Visiting")}: <code>{pr.currentUrl}</code></span>}
                              {pr.reason && <span className="cb-reason">{pr.reason}</span>}
                            </div>
                          )}
                          {open && pr.logs.length > 0 && (
                            <div className="cb-url-log-wrap">
                              <table className="cb-url-log-table">
                                <thead>
                                  <tr>
                                    <th>{t("URL")}</th>
                                    <th>{t("Status")}</th>
                                    <th>{t("Stay")}</th>
                                    <th>{t("Details")}</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {pr.logs.map((log, i) => (
                                    <tr key={`${log.url}-${i}`}>
                                      <td title={log.url}>{log.url}</td>
                                      <td><span className={`cb-status-pill is-${log.status}`}>{statusLabel(log.status, t)}</span></td>
                                      <td>{(log.stayMs / 1000).toFixed(1)}s</td>
                                      <td>
                                        {[
                                          log.scrolled ? t("Scrolled") : "",
                                          log.acceptedConsent ? t("Consent clicked") : "",
                                          log.httpStatus ? `HTTP ${log.httpStatus}` : "",
                                          log.reason ?? "",
                                        ].filter(Boolean).join(" · ") || "—"}
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              ) : (
                <div className="cb-empty-progress">
                  {t("No Cookie Robot runs recorded yet. Configure URLs on the left tab and click Start.")}
                </div>
              )}

              {error && <div className="modal-err" role="alert">{error}</div>}
            </div>
          )}
        </div>

        <div className="modal-foot">
          <button type="button" className="btn" onClick={onClose}>{t("Close")}</button>
          {tab === "config" && (
            <button
              type="button"
              className="btn primary"
              disabled={busy || isActive || profiles.length === 0 || eligibility.eligible === 0}
              onClick={() => void launchRun(false)}
            >
              {isActive ? t("Run in progress") : t("Start Cookie Robot")}
            </button>
          )}
        </div>

        {noProxyConfirm && (
          <div className="cb-confirm-overlay" role="dialog" aria-modal="true">
            <div className="cb-confirm-box">
              <h4>{t("No proxy configured on selected profile(s)")}</h4>
              <p>
                {t("Collecting cookies without a proxy and later switching to a proxy IP can trigger platform location checks. Continue using direct network on:")}
              </p>
              <ul className="cb-noproxy-list">
                {noProxyConfirm.map((item) => (
                  <li key={item.id}>{item.name}</li>
                ))}
              </ul>
              <div className="cb-confirm-actions">
                <button type="button" className="btn" disabled={busy} onClick={() => setNoProxyConfirm(null)}>
                  {t("Cancel")}
                </button>
                <button type="button" className="btn warn" disabled={busy} onClick={() => void launchRun(true)}>
                  {t("Continue anyway")}
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
