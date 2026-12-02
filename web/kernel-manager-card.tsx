import React, { useEffect, useState } from "react";
import {
  deleteChromiumKernelById,
  fetchChromiumKernels,
  installChromiumKernelById,
  refreshChromiumKernels,
  type ChromiumKernelEntry,
} from "./api.ts";

export function KernelManagerCard() {
  const [kernels, setKernels] = useState<ChromiumKernelEntry[]>([]);
  const [manifestUrl, setManifestUrl] = useState("");
  const [runtimeRoot, setRuntimeRoot] = useState("");
  const [lastCheckedAt, setLastCheckedAt] = useState(0);
  const [loading, setLoading] = useState(true);
  const [checking, setChecking] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [statusMsg, setStatusMsg] = useState<string | null>(null);
  const [errMsg, setErrMsg] = useState<string | null>(null);
  const [helpOpen, setHelpOpen] = useState(false);

  const load = async () => {
    setLoading(true);
    try {
      const snap = await fetchChromiumKernels();
      setKernels(snap.kernels);
      setManifestUrl(snap.manifestUrl);
      setRuntimeRoot(snap.runtimeRoot);
      setLastCheckedAt(snap.lastCheckedAt);
      setErrMsg(snap.lastError ?? null);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
  }, []);

  const handleRefresh = async () => {
    setChecking(true);
    setErrMsg(null);
    setStatusMsg(null);
    try {
      const snap = await refreshChromiumKernels(manifestUrl.trim());
      setKernels(snap.kernels);
      setManifestUrl(snap.manifestUrl);
      if (snap.runtimeRoot) setRuntimeRoot(snap.runtimeRoot);
      setLastCheckedAt(snap.lastCheckedAt);
      setStatusMsg(
        manifestUrl.trim()
          ? `已刷新内核清单，当前共发现 ${snap.kernels.length} 个版本（按新到老排序）`
          : `已保存清单配置并扫描本地内核（当前 ${snap.kernels.length} 个版本）`,
      );
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setChecking(false);
    }
  };

  const handleInstall = async (k: ChromiumKernelEntry) => {
    setBusyId(k.id);
    setErrMsg(null);
    setStatusMsg(null);
    try {
      const snap = await installChromiumKernelById(k.id);
      setKernels(snap.kernels);
      setStatusMsg(`内核 ${k.label} (${k.version}) 已下载并校验完成`);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (k: ChromiumKernelEntry) => {
    setBusyId(k.id);
    setErrMsg(null);
    setStatusMsg(null);
    try {
      const snap = await deleteChromiumKernelById(k.id);
      setKernels(snap.kernels);
      setStatusMsg(`已删除旧版内核 ${k.label} (${k.version})`);
    } catch (e) {
      setErrMsg(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const installedCount = kernels.filter((k) => k.installed).length;
  const dirDisplay = runtimeRoot || "%APPDATA%\\com.aliasmode.plus\\runtimes";

  return (
    <section className="settings-card">
      <header>
        <h2>浏览器内核管理（多版本 · 新到老排序）</h2>
      </header>
      <div className="card-body">
        <p className="muted" style={{ marginBottom: 12 }}>
          新内核发布后会自动排在列表最上方。已有环境默认锁定当前版本，不会强行升级；需要升级时可在单环境编辑或「批量修改 → 修改内核」中手动更换，并自动智能匹配 UA 版本。
        </p>

        <div className="fld" style={{ marginBottom: 12 }}>
          <span style={{ display: "inline-flex", alignItems: "center", gap: 6, position: "relative" }}>
            <span>内核清单地址（静态 JSON，可选）</span>
            <span
              role="img"
              aria-label="本地内核目录说明"
              onMouseEnter={() => setHelpOpen(true)}
              onMouseLeave={() => setHelpOpen(false)}
              style={{
                display: "inline-flex",
                alignItems: "center",
                justifyContent: "center",
                width: 16,
                height: 16,
                borderRadius: "50%",
                fontSize: 11,
                fontWeight: 700,
                cursor: "help",
                border: "1px solid currentColor",
                opacity: 0.72,
                userSelect: "none",
              }}
            >
              ?
            </span>
            {helpOpen && (
              <div
                role="tooltip"
                style={{
                  position: "absolute",
                  left: 0,
                  top: "calc(100% + 6px)",
                  zIndex: 50,
                  width: 440,
                  maxWidth: "min(440px, 80vw)",
                  padding: "10px 12px",
                  borderRadius: 10,
                  background: "var(--surface-elevated, #1e293b)",
                  color: "var(--text-on-dark, #f8fafc)",
                  border: "1px solid rgba(148,163,184,0.28)",
                  boxShadow: "0 10px 28px rgba(0,0,0,0.28)",
                  fontSize: 12,
                  lineHeight: 1.55,
                  fontWeight: 400,
                  pointerEvents: "none",
                }}
              >
                <div style={{ fontWeight: 600, marginBottom: 4 }}>本地手动放置新内核目录</div>
                <div className="mono" style={{ wordBreak: "break-all", padding: "4px 6px", borderRadius: 6, background: "rgba(255,255,255,0.08)", marginBottom: 6 }}>
                  {dirDisplay}
                </div>
                <div>
                  留空清单地址时仅扫描该目录：将新内核解压到以 <code style={{ color: "#93c5fd" }}>chromium-</code> 开头的子目录（如 <code style={{ color: "#93c5fd" }}>chromium-156.0.xxxx.xx\chrome.exe</code>），再点击「检查新内核」即可自动识别。
                </div>
              </div>
            )}
          </span>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <input
              type="text"
              value={manifestUrl}
              onChange={(e) => setManifestUrl(e.target.value)}
              placeholder="留空则仅使用内置与本地 runtimes 目录扫描"
              style={{ flex: 1 }}
            />
            <button
              type="button"
              className="btn"
              disabled={checking || busyId !== null}
              onClick={() => void handleRefresh()}
            >
              {checking ? "检查中…" : "检查新内核"}
            </button>
          </div>
          {lastCheckedAt > 0 && (
            <small className="muted">
              上次检查：{new Date(lastCheckedAt).toLocaleString()}
            </small>
          )}
        </div>

        {statusMsg && (
          <div style={{ marginBottom: 10, color: "#059669", fontSize: 13 }} role="status">
            {statusMsg}
          </div>
        )}
        {errMsg && (
          <div className="modal-err" style={{ marginBottom: 10 }} role="alert">
            {errMsg}
          </div>
        )}

        {loading ? (
          <p className="muted">正在扫描已安装的 Chromium 内核…</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {kernels.map((k) => (
              <div
                key={k.id}
                style={{
                  display: "flex",
                  alignItems: "center",
                  justifyContent: "space-between",
                  gap: 12,
                  padding: "10px 12px",
                  borderRadius: 10,
                  border: "1px solid var(--border, rgba(128,128,128,0.22))",
                }}
              >
                <div style={{ minWidth: 0 }}>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 600 }}>
                    <span>{k.label}</span>
                    <span className="mono" style={{ fontSize: 12, opacity: 0.75 }}>{k.version}</span>
                    {k.isLatest && (
                      <span style={{ fontSize: 11, padding: "1px 6px", borderRadius: 999, background: "rgba(37,99,235,0.14)", color: "#2563eb" }}>
                        最新
                      </span>
                    )}
                    <span
                      style={{
                        fontSize: 11,
                        padding: "1px 6px",
                        borderRadius: 999,
                        background: k.installed ? "rgba(16,185,129,0.14)" : "rgba(100,116,139,0.16)",
                        color: k.installed ? "#059669" : "var(--muted, #64748b)",
                      }}
                    >
                      {k.installed ? "已安装" : "未下载"}
                    </span>
                  </div>
                  {k.notes && (
                    <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                      {k.notes}
                    </div>
                  )}
                </div>
                <div style={{ display: "flex", gap: 8, flexShrink: 0 }}>
                  {!k.installed && k.url && (
                    <button
                      type="button"
                      className="btn xs primary"
                      disabled={busyId !== null}
                      onClick={() => void handleInstall(k)}
                    >
                      {busyId === k.id ? "下载中…" : "下载安装"}
                    </button>
                  )}
                  {k.installed && installedCount > 1 && (
                    <button
                      type="button"
                      className="btn xs"
                      disabled={busyId !== null}
                      onClick={() => void handleDelete(k)}
                    >
                      {busyId === k.id ? "处理中…" : "删除旧版"}
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
