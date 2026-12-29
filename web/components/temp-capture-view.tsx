import { useCallback, useEffect, useMemo, useState } from "react";
import {
  clearTempCapture,
  generateTempCaptureReplay,
  listTempCaptureEntries,
  startTempCapture,
  stopTempCapture,
  tempCaptureHarExportUrl,
  tempCaptureMarkdownExportUrl,
  type TempCaptureReplayFormat,
  type UiCapturedNetworkEntry,
  type UiCaptureSessionSummary,
  type UiTempEnvSession,
} from "../api.ts";

const RESOURCE_FILTERS = ["all", "XHR", "Fetch", "Document", "Script", "Stylesheet", "Other"] as const;

function methodClass(method: string): string {
  const m = method.toUpperCase();
  if (m === "GET") return "is-get";
  if (m === "POST") return "is-post";
  if (m === "PUT" || m === "PATCH") return "is-put";
  if (m === "DELETE") return "is-del";
  return "is-other";
}

function statusTone(entry: UiCapturedNetworkEntry): string {
  if (entry.failed || entry.status >= 400) return "bad";
  if (entry.status >= 300) return "warn";
  if (entry.status >= 200) return "ok";
  return "muted";
}

function shortUrlPath(urlStr: string): string {
  try {
    const u = new URL(urlStr);
    return `${u.hostname}${u.pathname}${u.search}`.slice(0, 120);
  } catch {
    return urlStr.slice(0, 120);
  }
}

function formatBodyPretty(raw?: string): string {
  if (!raw) return "（无响应体或尚未完成加载）";
  const trimmed = raw.trim();
  if ((trimmed.startsWith("{") && trimmed.endsWith("}")) || (trimmed.startsWith("[") && trimmed.endsWith("]"))) {
    try {
      return JSON.stringify(JSON.parse(trimmed), null, 2);
    } catch {}
  }
  return raw;
}

export function TempCaptureView(props: {
  runningTempSessions: UiTempEnvSession[];
  onNotice?: (msg: string) => void;
  onError?: (msg: string) => void;
}) {
  const [sessionId, setSessionId] = useState("");
  const [status, setStatus] = useState<UiCaptureSessionSummary | null>(null);
  const [entries, setEntries] = useState<UiCapturedNetworkEntry[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detailTab, setDetailTab] = useState<"headers" | "body" | "replay">("headers");
  const [replayFmt, setReplayFmt] = useState<TempCaptureReplayFormat>("curl");
  const [replayCode, setReplayCode] = useState("");
  const [replayLoading, setReplayLoading] = useState(false);
  const [search, setSearch] = useState("");
  const [typeFilter, setTypeFilter] = useState<(typeof RESOURCE_FILTERS)[number]>("all");
  const [maskSecrets, setMaskSecrets] = useState(true);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!sessionId && props.runningTempSessions.length > 0) {
      setSessionId(props.runningTempSessions[0]!.sessionId);
    } else if (sessionId && !props.runningTempSessions.some((s) => s.sessionId === sessionId)) {
      if (!status?.entryCount) {
        setSessionId(props.runningTempSessions[0]?.sessionId ?? "");
      }
    }
  }, [props.runningTempSessions, sessionId, status?.entryCount]);

  const refreshEntries = useCallback(async () => {
    if (!sessionId) return;
    try {
      const res = await listTempCaptureEntries(sessionId, {
        search: search.trim() || undefined,
        type: typeFilter,
        limit: 500,
      });
      if (res.ok) {
        if (res.status) setStatus(res.status);
        setEntries(res.entries ?? []);
      }
    } catch {}
  }, [sessionId, search, typeFilter]);

  useEffect(() => {
    if (!sessionId) {
      setStatus(null);
      setEntries([]);
      setSelectedId(null);
      return;
    }
    void refreshEntries();
    const ms = status?.active ? 1500 : 4000;
    const timer = window.setInterval(() => void refreshEntries(), ms);
    return () => window.clearInterval(timer);
  }, [sessionId, status?.active, refreshEntries]);

  const selectedEntry = useMemo(
    () => entries.find((e) => e.id === selectedId) ?? null,
    [entries, selectedId],
  );

  useEffect(() => {
    if (!selectedEntry || detailTab !== "replay" || !sessionId) return;
    setReplayLoading(true);
    void generateTempCaptureReplay(sessionId, selectedEntry.id, replayFmt, maskSecrets)
      .then((res) => {
        if (res.ok) setReplayCode(res.code ?? "");
        else setReplayCode(`// 生成失败：${res.error || "未知错误"}`);
      })
      .catch((e) => setReplayCode(`// 生成失败：${e instanceof Error ? e.message : String(e)}`))
      .finally(() => setReplayLoading(false));
  }, [selectedEntry, detailTab, replayFmt, maskSecrets, sessionId]);

  const handleStart = async () => {
    if (!sessionId) return;
    setBusy(true);
    try {
      const res = await startTempCapture(sessionId);
      if (!res.ok) throw new Error(res.error || "开启抓包失败");
      if (res.status) setStatus(res.status);
      props.onNotice?.("已开启浏览器级 CDP 无阻塞抓包");
      await refreshEntries();
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleStop = async () => {
    if (!sessionId) return;
    setBusy(true);
    try {
      const res = await stopTempCapture(sessionId);
      if (!res.ok) throw new Error(res.error || "停止抓包失败");
      if (res.status) setStatus(res.status);
      props.onNotice?.("已停止抓包（已捕获记录保留在内存中供分析导出）");
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const handleClear = async () => {
    if (!sessionId) return;
    setBusy(true);
    try {
      const res = await clearTempCapture(sessionId);
      if (!res.ok) throw new Error(res.error || "清空失败");
      if (res.status) setStatus(res.status);
      setEntries([]);
      setSelectedId(null);
      setReplayCode("");
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };

  const copyReplay = async () => {
    if (!replayCode) return;
    try {
      await navigator.clipboard.writeText(replayCode);
      props.onNotice?.(`已复制 ${replayFmt.toUpperCase()} 回放代码`);
    } catch {
      props.onError?.("复制失败，请检查剪贴板权限");
    }
  };

  return (
    <div className="tenv-body">
      <div className="tenv-banner">
        <strong>抓包逆向（CDP 无阻塞录制 · 环形缓冲 500 条）</strong>：使用 `waitForDebuggerOnStart: false` 旁路采集页面与 Worker 网络流量，不干扰反检测守护；支持按资源类型筛选、HAR 1.2 / Markdown 报告导出及脱敏 cURL / fetch / Python httpx 回放代码生成。
      </div>

      <div className="tenv-cap-toolbar">
        <div className="tenv-cap-left">
          <select
            className="be-input tenv-select-sm"
            value={sessionId}
            onChange={(e) => { setSessionId(e.target.value); setSelectedId(null); setReplayCode(""); }}
          >
            <option value="">{props.runningTempSessions.length > 0 ? "选择运行中 Chromium 临时环境" : "暂无运行中 Chromium 临时环境"}</option>
            {props.runningTempSessions.map((s) => (
              <option key={s.sessionId} value={s.sessionId}>{s.name} ({s.os.toUpperCase()})</option>
            ))}
          </select>

          {status?.active ? (
            <button type="button" className="btn danger sm" disabled={busy} onClick={() => void handleStop()}>停止抓包</button>
          ) : (
            <button type="button" className="btn primary sm" disabled={!sessionId || busy} onClick={() => void handleStart()}>开始抓包</button>
          )}
          <button type="button" className="btn ghost sm" disabled={!sessionId || busy} onClick={() => void handleClear()}>清空</button>

          {status && (
            <span className={`tenv-status tone-${status.active ? "ok" : "muted"}`}>
              {status.active ? `录制中 · ${status.attachedTargets} 目标` : "已停止"} · {status.entryCount}/500
              {status.droppedCount > 0 ? ` (已淘汰 ${status.droppedCount})` : ""}
            </span>
          )}
        </div>

        <div className="tenv-cap-right">
          <label className="settings-cache-auto-check">
            <input type="checkbox" checked={maskSecrets} onChange={(e) => setMaskSecrets(e.target.checked)} />
            <span>导出脱敏</span>
          </label>
          {sessionId && entries.length > 0 && (
            <>
              <a className="btn ghost sm" href={tempCaptureHarExportUrl(sessionId, maskSecrets)} download={`mlionix-capture-${sessionId}.har`}>
                导出 HAR
              </a>
              <a className="btn ghost sm" href={tempCaptureMarkdownExportUrl(sessionId, maskSecrets)} download={`mlionix-capture-${sessionId}.md`}>
                导出 MD
              </a>
            </>
          )}
        </div>
      </div>

      <div className="tenv-cap-filters">
        <input
          className="be-input tenv-cap-search"
          placeholder="搜索 URL / 状态码 / MIME…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <div className="tenv-cap-pills">
          {RESOURCE_FILTERS.map((rf) => (
            <button
              key={rf}
              type="button"
              className={`tenv-cap-pill${typeFilter === rf ? " active" : ""}`}
              onClick={() => setTypeFilter(rf)}
            >
              {rf === "all" ? "全部" : rf}
            </button>
          ))}
        </div>
      </div>

      {!sessionId ? (
        <div className="tenv-empty">
          <b>请选择运行中的 Chromium 临时环境</b>
          <p>启动临时环境后回到此处点击「开始抓包」即可实时捕获 XHR / Fetch / Document 请求。</p>
        </div>
      ) : (
        <div className="tenv-cap-split">
          <div className="tenv-cap-list-pane">
            {entries.length === 0 ? (
              <div className="tenv-empty">
                <b>{status?.active ? "等待网络请求中…" : "暂无抓包数据"}</b>
                <p>在临时环境窗口中浏览页面或触发接口请求，记录会自动出现在此列表。</p>
              </div>
            ) : (
              <table className="tenv-table tenv-cap-table">
                <thead>
                  <tr>
                    <th>方法</th>
                    <th>状态</th>
                    <th>类型</th>
                    <th>URL</th>
                    <th style={{ textAlign: "right" }}>耗时</th>
                  </tr>
                </thead>
                <tbody>
                  {entries.map((entry) => (
                    <tr
                      key={entry.id}
                      className={selectedId === entry.id ? "tenv-cap-row-active" : undefined}
                      onClick={() => setSelectedId(entry.id)}
                    >
                      <td><span className={`tenv-method ${methodClass(entry.method)}`}>{entry.method}</span></td>
                      <td><span className={`tenv-status tone-${statusTone(entry)}`}>{entry.failed ? "FAIL" : entry.status || "…"}</span></td>
                      <td><span className="tenv-geo-sub">{entry.resourceType}</span></td>
                      <td className="tenv-cap-url" title={entry.url}>{shortUrlPath(entry.url)}</td>
                      <td className="tenv-mono-num" style={{ textAlign: "right" }}>{Math.round(entry.durationMs)}ms</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>

          <div className="tenv-cap-detail-pane">
            {!selectedEntry ? (
              <div className="tenv-empty" style={{ height: "100%", display: "flex", flexDirection: "column", justifyContent: "center" }}>
                <b>选择左侧任意请求查看详情</b>
                <p>可检查请求/响应头、美化 JSON 响应体，并生成脱敏回放脚本。</p>
              </div>
            ) : (
              <>
                <div className="tenv-cap-detail-head">
                  <div className="tenv-cap-detail-url" title={selectedEntry.url}>
                    <span className={`tenv-method ${methodClass(selectedEntry.method)}`}>{selectedEntry.method}</span>
                    <span className="tenv-mono-num">{selectedEntry.url}</span>
                  </div>
                  <div className="tenv-seg-group">
                    <button type="button" className={`tenv-seg-btn${detailTab === "headers" ? " active" : ""}`} onClick={() => setDetailTab("headers")}>Headers</button>
                    <button type="button" className={`tenv-seg-btn${detailTab === "body" ? " active" : ""}`} onClick={() => setDetailTab("body")}>Body</button>
                    <button type="button" className={`tenv-seg-btn${detailTab === "replay" ? " active" : ""}`} onClick={() => setDetailTab("replay")}>Replay</button>
                  </div>
                </div>

                {detailTab === "headers" && (
                  <div className="tenv-cap-detail-body">
                    <strong>请求头 ({Object.keys(selectedEntry.requestHeaders).length})</strong>
                    <pre className="tenv-code-pre">{JSON.stringify(selectedEntry.requestHeaders, null, 2)}</pre>
                    <strong>响应头 ({Object.keys(selectedEntry.responseHeaders).length})</strong>
                    <pre className="tenv-code-pre">{JSON.stringify(selectedEntry.responseHeaders, null, 2)}</pre>
                  </div>
                )}

                {detailTab === "body" && (
                  <div className="tenv-cap-detail-body">
                    {selectedEntry.requestPostData && (
                      <>
                        <strong>请求体 (POST Data)</strong>
                        <pre className="tenv-code-pre">{formatBodyPretty(selectedEntry.requestPostData)}</pre>
                      </>
                    )}
                    <strong>
                      响应体 {selectedEntry.responseBodyTruncated ? "（已截断至 128KB）" : ""}
                      {selectedEntry.responseBodyBase64 ? "（Base64）" : ""}
                    </strong>
                    <pre className="tenv-code-pre">{formatBodyPretty(selectedEntry.responseBody)}</pre>
                  </div>
                )}

                {detailTab === "replay" && (
                  <div className="tenv-cap-detail-body">
                    <div className="tenv-cap-replay-bar">
                      <div className="tenv-seg-group">
                        <button type="button" className={`tenv-seg-btn${replayFmt === "curl" ? " active" : ""}`} onClick={() => setReplayFmt("curl")}>cURL</button>
                        <button type="button" className={`tenv-seg-btn${replayFmt === "fetch" ? " active" : ""}`} onClick={() => setReplayFmt("fetch")}>fetch</button>
                        <button type="button" className={`tenv-seg-btn${replayFmt === "python" ? " active" : ""}`} onClick={() => setReplayFmt("python")}>Python httpx</button>
                      </div>
                      <button type="button" className="btn primary xs" disabled={!replayCode || replayLoading} onClick={() => void copyReplay()}>
                        复制代码
                      </button>
                    </div>
                    <pre className="tenv-code-pre">{replayLoading ? "生成中…" : replayCode}</pre>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
