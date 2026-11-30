import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from "react";
import {
  type DirectBypassStatus,
  type DirectBypassTestResult,
  fetchDirectBypassStatus,
  importDirectBypassRules,
  saveDirectBypassConfig,
  testDirectBypassHost,
} from "./api.ts";

const METACUBEX_CN_URL =
  "https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/classical/cn.list";
const LOYALSOLDIER_DIRECT_URL =
  "https://raw.githubusercontent.com/Loyalsoldier/v2ray-rules-dat/release/direct-list.txt";

function formatUpdatedAt(ts: number): string {
  if (!ts) return "未导入";
  try {
    return new Date(ts).toLocaleString("zh-CN", { hour12: false });
  } catch {
    return new Date(ts).toISOString();
  }
}

function describeReason(result: DirectBypassTestResult): string {
  switch (result.reason) {
    case "disabled":
      return "分流总开关当前未开启，默认走环境独立 IP";
    case "custom_proxy":
      return `命中强制走独立 IP 排除规则（${result.matchedRule ?? ""}）`;
    case "custom_direct":
      return `命中自定义直连名单（${result.matchedRule ?? ""}）`;
    case "imported_direct":
      return `命中外部规则库（${result.matchedRule ?? ""}）`;
    default:
      return "未命中直连规则，走环境独立 IP 代理";
  }
}

export interface DirectBypassDraftHandle {
  save: () => Promise<void>;
  discard: () => void;
}

export const DirectBypassCard = forwardRef<
  DirectBypassDraftHandle,
  { onDirtyChange?: (dirty: boolean) => void }
>(function DirectBypassCard({ onDirtyChange }, ref) {
  const [status, setStatus] = useState<DirectBypassStatus | null>(null);
  const [draftEnabled, setDraftEnabled] = useState(false);
  const [subUrl, setSubUrl] = useState(METACUBEX_CN_URL);
  const [customDirect, setCustomDirect] = useState("");
  const [customProxy, setCustomProxy] = useState("");
  const [busy, setBusy] = useState(false);
  const [fetchBusy, setFetchBusy] = useState(false);
  const [notice, setNotice] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
  const [testHost, setTestHost] = useState("www.baidu.com");
  const [testResult, setTestResult] = useState<DirectBypassTestResult | null>(null);
  const [testBusy, setTestBusy] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const syncFromStatus = (next: DirectBypassStatus, preserveDraft = false) => {
    setStatus(next);
    if (!preserveDraft) {
      setDraftEnabled(next.enabled === true);
      setSubUrl(next.subscriptionUrl || METACUBEX_CN_URL);
      setCustomDirect(next.customDirectRules || "");
      setCustomProxy(next.customProxyRules || "");
    }
  };

  const isDirty = Boolean(
    status &&
      (draftEnabled !== (status.enabled === true) ||
        (subUrl.trim() || METACUBEX_CN_URL) !== (status.subscriptionUrl || METACUBEX_CN_URL) ||
        customDirect !== (status.customDirectRules || "") ||
        customProxy !== (status.customProxyRules || "")),
  );

  useEffect(() => {
    onDirtyChange?.(isDirty);
  }, [isDirty, onDirtyChange]);

  const reload = async (preserveDraft = false) => {
    try {
      const s = await fetchDirectBypassStatus();
      syncFromStatus(s, preserveDraft);
    } catch (e) {
      setNotice({ tone: "err", text: e instanceof Error ? e.message : String(e) });
    }
  };

  useEffect(() => {
    void reload(false);
  }, []);

  const saveDraftConfig = async () => {
    if (!status) return;
    setBusy(true);
    setNotice(null);
    try {
      const next = await saveDirectBypassConfig({
        enabled: draftEnabled,
        subscriptionUrl: subUrl.trim() || METACUBEX_CN_URL,
        customDirectRules: customDirect,
        customProxyRules: customProxy,
      });
      syncFromStatus(next, false);
      setNotice({
        tone: "ok",
        text: `配置已保存并热生效（${next.enabled ? "已开启" : "已关闭"}，自定义直连 ${next.customDirectCount} 条，强制代理排除 ${next.customProxyCount} 条）。`,
      });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setNotice({ tone: "err", text: msg });
      throw e;
    } finally {
      setBusy(false);
    }
  };

  useImperativeHandle(ref, () => ({
    save: async () => {
      if (!isDirty) return;
      await saveDraftConfig();
    },
    discard: () => {
      if (!status) return;
      syncFromStatus(status, false);
      setNotice(null);
    },
  }));

  const handleFetchSubscription = async (overrideUrl?: string) => {
    const targetUrl = (overrideUrl ?? subUrl).trim();
    if (!targetUrl) {
      setNotice({ tone: "err", text: "请先填写规则订阅链接" });
      return;
    }
    setFetchBusy(true);
    setNotice(null);
    try {
      const next = await importDirectBypassRules({ action: "fetch", url: targetUrl });
      syncFromStatus(next, true);
      setSubUrl(next.subscriptionUrl);
      setNotice({
        tone: "ok",
        text: `订阅更新成功，已载入 ${next.importedRuleCount.toLocaleString()} 条域名规则并立即生效。`,
      });
    } catch (e) {
      setNotice({ tone: "err", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setFetchBusy(false);
    }
  };

  const handleFileUpload = async (file: File | undefined) => {
    if (!file) return;
    setFetchBusy(true);
    setNotice(null);
    try {
      const content = await file.text();
      const next = await importDirectBypassRules({ action: "upload", content, filename: file.name });
      syncFromStatus(next, true);
      setNotice({
        tone: "ok",
        text: `已导入「${file.name}」，解析出 ${next.importedRuleCount.toLocaleString()} 条有效域名规则并热生效。`,
      });
    } catch (e) {
      setNotice({ tone: "err", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setFetchBusy(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleClearImported = async () => {
    setFetchBusy(true);
    setNotice(null);
    try {
      const next = await importDirectBypassRules({ action: "clear" });
      syncFromStatus(next, true);
      setNotice({ tone: "ok", text: "已清空外部规则库（自定义名单已保留）。" });
    } catch (e) {
      setNotice({ tone: "err", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setFetchBusy(false);
    }
  };

  const handleTestHost = async () => {
    const h = testHost.trim();
    if (!h) return;
    setTestBusy(true);
    try {
      const res = await testDirectBypassHost(h);
      setTestResult(res);
    } catch (e) {
      setNotice({ tone: "err", text: e instanceof Error ? e.message : String(e) });
    } finally {
      setTestBusy(false);
    }
  };

  const enabled = draftEnabled;

  return (
    <section className="settings-card direct-bypass-card">
      <header>
        <svg className="icon sm" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M16 3h5v5" />
          <path d="M4 20 21 3" />
          <path d="M21 16v5h-5" />
          <path d="M15 15l6 6" />
          <path d="M4 4l5 5" />
        </svg>
        <h2>独立 IP 智能直连分流</h2>
        <span className={`db-status-pill${enabled ? " on" : ""}`}>
          {enabled ? "已开启" : "已关闭"}
        </span>
      </header>
      <div className="card-body">
        <p>
          配置了独立 IP 的环境访问命中直连规则的域名（如国内站点）时，将不进入独立 IP 隧道而直接交由本机 / 软路由（OpenClash / TUN）直连；未命中域名照旧走环境独立 IP（零本地 DNS 泄漏）。自动混合识别 MetaCubeX、Loyalsoldier、OpenClash 与纯域名/通配符格式。
        </p>

        <label className="extchk db-master-toggle">
          <input
            type="checkbox"
            checked={enabled}
            disabled={busy || !status}
            onChange={(e) => setDraftEnabled(e.target.checked)}
          />
          <span>开启独立 IP 环境直连分流（点击底部「保存设置」后热生效）</span>
        </label>

        <div className="db-block">
          <div className="db-block-head">
            <strong>外部规则库（支持 22 万行级大名单，独立文件存储不卡界面）</strong>
            <div className="db-presets">
              <button
                type="button"
                className="btn xs"
                disabled={fetchBusy}
                onClick={() => setSubUrl(METACUBEX_CN_URL)}
              >
                MetaCubeX cn.list（推荐）
              </button>
              <button
                type="button"
                className="btn xs"
                disabled={fetchBusy}
                onClick={() => setSubUrl(LOYALSOLDIER_DIRECT_URL)}
              >
                Loyalsoldier direct-list
              </button>
            </div>
          </div>

          <div className="db-sub-row">
            <input
              type="text"
              className="mono"
              value={subUrl}
              onChange={(e) => setSubUrl(e.target.value)}
              placeholder="输入规则订阅链接（支持 MetaCubeX / Loyalsoldier / OpenClash）"
            />
            <button
              type="button"
              className="btn primary"
              disabled={fetchBusy}
              onClick={() => void handleFetchSubscription()}
            >
              {fetchBusy ? "拉取中…" : "在线拉取更新"}
            </button>
            <button
              type="button"
              className="btn"
              disabled={fetchBusy}
              onClick={() => fileInputRef.current?.click()}
            >
              导入本地文件
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept=".txt,.list,.yaml,.yml,.conf"
              style={{ display: "none" }}
              onChange={(e) => void handleFileUpload(e.target.files?.[0])}
            />
            {(status?.importedRuleCount ?? 0) > 0 && (
              <button
                type="button"
                className="btn"
                disabled={fetchBusy}
                onClick={() => void handleClearImported()}
              >
                清空规则库
              </button>
            )}
          </div>

          <div className="db-meta-bar">
            <span>
              规则库：<strong>{(status?.importedRuleCount ?? 0).toLocaleString()}</strong> 条
            </span>
            <span>更新：{formatUpdatedAt(status?.importedUpdatedAt ?? 0)}</span>
            <span>
              本次命中：直连 <strong>{status?.stats.directHits ?? 0}</strong> · 代理{" "}
              <strong>{status?.stats.proxyHits ?? 0}</strong>
            </span>
            <button type="button" className="btn xs" onClick={() => void reload(true)}>
              刷新计数
            </button>
          </div>
        </div>

        <div className="db-textarea-grid">
          <label className="fld">
            <span>
              自定义直连名单（当前 {status?.customDirectCount ?? 0} 条 · 每行一条，支持混合格式）
            </span>
            <textarea
              rows={5}
              className="mono db-textarea"
              value={customDirect}
              onChange={(e) => setCustomDirect(e.target.value)}
              placeholder={"# 示例（支持多种格式混合）：\nbaidu.com\n*.cn\nDOMAIN-SUFFIX,taobao.com\nfull:www.example.com\nkeyword:weixin"}
            />
          </label>
          <label className="fld">
            <span>
              强制走独立 IP 排除名单（当前 {status?.customProxyCount ?? 0} 条 · 优先级最高）
            </span>
            <textarea
              rows={5}
              className="mono db-textarea"
              value={customProxy}
              onChange={(e) => setCustomProxy(e.target.value)}
              placeholder={"# 即使在外部规则库中，填入此处的域名仍强制走环境独立 IP：\nip138.com\ncip.cc"}
            />
          </label>
        </div>

        <div className="db-actions-row">
          <div className="db-tester">
            <input
              type="text"
              className="mono"
              value={testHost}
              onChange={(e) => setTestHost(e.target.value)}
              onKeyDown={(e) => { if (e.key === "Enter") void handleTestHost(); }}
              placeholder="输入域名测试，如 baidu.com / google.com"
            />
            <button
              type="button"
              className="btn"
              disabled={testBusy}
              onClick={() => void handleTestHost()}
            >
              测试分流
            </button>
          </div>
          {isDirty && (
            <span className="muted" style={{ fontSize: 12 }}>
              修改已暂存草稿，点击底部「保存设置」后生效
            </span>
          )}
        </div>

        {testResult && (
          <div className={`db-test-result ${testResult.action}`}>
            <span className="db-test-tag">
              {testResult.action === "direct" ? "直连（本机 / 软路由）" : "环境独立 IP 代理"}
            </span>
            <span className="mono">{testResult.host}</span>
            <span className="db-test-reason">{describeReason(testResult)}</span>
          </div>
        )}

        {notice && (
          <div className={notice.tone === "err" ? "modal-err" : "db-notice-ok"} role={notice.tone === "err" ? "alert" : "status"}>
            {notice.text}
          </div>
        )}
      </div>
    </section>
  );
});
