import { useCallback, useEffect, useState } from "react";
import {
  addTempProxyPoolEntry,
  checkAllTempProxyPoolEntries,
  checkTempProxyPoolEntry,
  deleteTempProxyPoolEntry,
  getTempProxyPool,
  importSavedToTempProxyPool,
  resetTempProxyPoolStats,
  toggleTempProxyPoolEntry,
  updateTempProxyPoolConfig,
  type TempProxyStrategy,
  type UiTempProxyPoolConfig,
  type UiTempProxyPoolEntry,
  type UiTempProxyTrafficStats,
} from "../api.ts";

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

function statusMeta(st: UiTempProxyPoolEntry["status"]): { text: string; tone: "ok" | "warn" | "bad" | "muted" } {
  switch (st) {
    case "healthy": return { text: "可用", tone: "ok" };
    case "degraded": return { text: "波动", tone: "warn" };
    case "failed": return { text: "不可用", tone: "bad" };
    default: return { text: "未测活", tone: "muted" };
  }
}

export function TempProxyPoolView(props: {
  onNotice?: (msg: string) => void;
  onError?: (msg: string) => void;
}) {
  const [entries, setEntries] = useState<UiTempProxyPoolEntry[]>([]);
  const [config, setConfig] = useState<UiTempProxyPoolConfig | null>(null);
  const [stats, setStats] = useState<UiTempProxyTrafficStats | null>(null);
  const [loading, setLoading] = useState(false);
  const [checkingAll, setCheckingAll] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [addRaw, setAddRaw] = useState("");
  const [addLabel, setAddLabel] = useState("");
  const [addType, setAddType] = useState<"http" | "socks5">("http");
  const [adding, setAdding] = useState(false);
  const [customBlockText, setCustomBlockText] = useState("");
  const [customDirectText, setCustomDirectText] = useState("");
  const [forceProxyText, setForceProxyText] = useState("");

  const syncRuleTexts = (cfg: UiTempProxyPoolConfig) => {
    setCustomBlockText(cfg.split.customBlockDomains.join("\n"));
    setCustomDirectText(cfg.split.customDirectDomains.join("\n"));
    setForceProxyText(cfg.split.forceProxyDomains.join("\n"));
  };

  const refresh = useCallback(async (syncTexts = false) => {
    setLoading(true);
    try {
      const res = await getTempProxyPool();
      if (!res.ok) throw new Error(res.error || "加载省流代理池失败");
      setEntries(res.entries ?? []);
      setConfig(res.config);
      setStats(res.stats);
      if (syncTexts) syncRuleTexts(res.config);
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  }, [props]);

  useEffect(() => {
    void refresh(true);
  }, [refresh]);

  const handleAdd = async () => {
    if (!addRaw.trim() || adding) return;
    setAdding(true);
    try {
      const res = await addTempProxyPoolEntry({
        raw: addRaw.trim(),
        label: addLabel.trim() || undefined,
        type: addType,
      });
      if (!res.ok) throw new Error(res.error || "添加代理失败");
      setAddRaw("");
      setAddLabel("");
      props.onNotice?.("已加入临时环境省流代理池");
      await refresh();
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setAdding(false);
    }
  };

  const handleImportSaved = async () => {
    setLoading(true);
    try {
      const res = await importSavedToTempProxyPool();
      if (!res.ok) throw new Error(res.error || "导入失败");
      props.onNotice?.(`已从主代理库导入 ${res.imported ?? 0} 条代理（跳过重复 ${res.skipped ?? 0} 条）`);
      await refresh();
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  const handleCheckAll = async () => {
    if (checkingAll || entries.length === 0) return;
    setCheckingAll(true);
    try {
      const res = await checkAllTempProxyPoolEntries();
      if (!res.ok) throw new Error(res.error || "批量测活失败");
      setEntries(res.entries ?? []);
      props.onNotice?.("已完成代理池全量测活与出口探测");
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setCheckingAll(false);
    }
  };

  const handleToggle = async (entry: UiTempProxyPoolEntry) => {
    setBusyId(entry.id);
    try {
      const res = await toggleTempProxyPoolEntry(entry.id, !entry.enabled);
      if (!res.ok) throw new Error(res.error || "切换失败");
      await refresh();
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleCheckOne = async (entry: UiTempProxyPoolEntry) => {
    setBusyId(entry.id);
    try {
      const res = await checkTempProxyPoolEntry(entry.id);
      if (!res.ok) throw new Error(res.error || "测活失败");
      await refresh();
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (entry: UiTempProxyPoolEntry) => {
    setBusyId(entry.id);
    try {
      const res = await deleteTempProxyPoolEntry(entry.id);
      if (!res.ok) throw new Error(res.error || "删除失败");
      await refresh();
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    } finally {
      setBusyId(null);
    }
  };

  const patchConfig = async (patch: { strategy?: TempProxyStrategy; split?: Partial<UiTempProxyPoolConfig["split"]> }) => {
    try {
      const res = await updateTempProxyPoolConfig(patch);
      if (!res.ok || !res.config) throw new Error(res.error || "保存分流策略失败");
      setConfig(res.config);
      syncRuleTexts(res.config);
      props.onNotice?.("省流分流配置已更新（新启动会话生效）");
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    }
  };

  const handleSaveDomainRules = async () => {
    const parseLines = (t: string) => t.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    await patchConfig({
      split: {
        customBlockDomains: parseLines(customBlockText),
        customDirectDomains: parseLines(customDirectText),
        forceProxyDomains: parseLines(forceProxyText),
      },
    });
  };

  const handleResetStats = async () => {
    try {
      const res = await resetTempProxyPoolStats();
      if (!res.ok || !res.stats) throw new Error(res.error || "重置失败");
      setStats(res.stats);
      props.onNotice?.("省流流量统计已清零");
    } catch (e) {
      props.onError?.(e instanceof Error ? e.message : String(e));
    }
  };

  const directBytes = stats?.directBytes ?? 0;
  const proxiedBytes = stats?.proxiedBytes ?? 0;
  const totalBytes = directBytes + proxiedBytes;
  const savedPct = totalBytes > 0 ? ((directBytes / totalBytes) * 100).toFixed(1) : "0.0";

  return (
    <div className="tenv-body">
      <div className="tenv-banner">
        <strong>省流分流代理池（原生网关 · 失败关闭）</strong>：拦截埋点与遥测请求、将公共字体/JS/CSS CDN 与静态资源分流直连（直连失败自动回退代理），核心身份站点强制走代理保护指纹一致。
      </div>

      <div className="tenv-kpi-grid">
        <div className="tenv-kpi-card">
          <span className="tenv-kpi-label">已省直连流量</span>
          <strong className="tenv-kpi-value is-ok">{formatBytes(directBytes)}</strong>
          <span className="tenv-kpi-sub">{stats?.directRequests ?? 0} 次直连请求</span>
        </div>
        <div className="tenv-kpi-card">
          <span className="tenv-kpi-label">代理通道流量</span>
          <strong className="tenv-kpi-value">{formatBytes(proxiedBytes)}</strong>
          <span className="tenv-kpi-sub">{stats?.proxiedRequests ?? 0} 次代理请求</span>
        </div>
        <div className="tenv-kpi-card">
          <span className="tenv-kpi-label">省流比例</span>
          <strong className="tenv-kpi-value is-accent">{savedPct}%</strong>
          <span className="tenv-kpi-sub">总计 {formatBytes(totalBytes)}</span>
        </div>
        <div className="tenv-kpi-card">
          <div className="tenv-kpi-head-row">
            <span className="tenv-kpi-label">拦截遥测 / 自动回退</span>
            <button type="button" className="btn xs ghost" onClick={() => void handleResetStats()}>重置统计</button>
          </div>
          <strong className="tenv-kpi-value">{stats?.blockedRequests ?? 0} / {stats?.fallbackRequests ?? 0}</strong>
          <span className="tenv-kpi-sub">遥测阻断 / 直连失败回退代理</span>
        </div>
      </div>

      {config && (
        <section className="tenv-pool-card">
          <div className="tenv-pool-card-head">
            <strong>分流与调度策略</strong>
            <div className="tenv-pool-controls">
              <label className="tenv-inline-label">
                <span>调度算法</span>
                <select
                  className="be-input tenv-select-sm"
                  value={config.strategy}
                  onChange={(e) => void patchConfig({ strategy: e.target.value as TempProxyStrategy })}
                >
                  <option value="lowest_latency">最低延迟优先</option>
                  <option value="round_robin">顺序轮询</option>
                  <option value="random">随机均衡</option>
                </select>
              </label>
            </div>
          </div>

          <div className="tenv-toggle-grid">
            <label className="settings-cache-auto-check">
              <input
                type="checkbox"
                checked={config.split.enabled}
                onChange={(e) => void patchConfig({ split: { enabled: e.target.checked } })}
              />
              <span>启用省流分流网关总开关</span>
            </label>
            <label className="settings-cache-auto-check">
              <input
                type="checkbox"
                checked={config.split.blockTelemetry}
                onChange={(e) => void patchConfig({ split: { blockTelemetry: e.target.checked } })}
              />
              <span>拦截常见埋点 / 广告 / 遥测域名</span>
            </label>
            <label className="settings-cache-auto-check">
              <input
                type="checkbox"
                checked={config.split.directStaticAssets}
                onChange={(e) => void patchConfig({ split: { directStaticAssets: e.target.checked } })}
              />
              <span>公共 CDN 与静态资源扩展名直连</span>
            </label>
            <label className="settings-cache-auto-check">
              <input
                type="checkbox"
                checked={config.split.fallbackToProxyOnDirectFail}
                onChange={(e) => void patchConfig({ split: { fallbackToProxyOnDirectFail: e.target.checked } })}
              />
              <span>直连失败时自动回退代理（防白屏）</span>
            </label>
          </div>

          <details className="tenv-adv">
            <summary>自定义域名规则（强制走代理 / 直连白名单 / 拦截黑名单）</summary>
            <div className="tenv-rules-grid">
              <label className="tenv-field">
                <span>强制走代理域名（最高优先级，防指纹关联）</span>
                <textarea className="be-input tenv-textarea" rows={4} value={forceProxyText} onChange={(e) => setForceProxyText(e.target.value)} />
              </label>
              <label className="tenv-field">
                <span>自定义直连域名（每行一个）</span>
                <textarea className="be-input tenv-textarea" rows={4} value={customDirectText} onChange={(e) => setCustomDirectText(e.target.value)} />
              </label>
              <label className="tenv-field">
                <span>自定义拦截域名（每行一个）</span>
                <textarea className="be-input tenv-textarea" rows={4} value={customBlockText} onChange={(e) => setCustomBlockText(e.target.value)} />
              </label>
            </div>
            <div className="tenv-rules-foot">
              <span className="tenv-geo-sub">注意：社交平台自身 CDN（如 twimg.com / fbcdn.net）不要放入直连列表，避免暴露真实出口 IP。</span>
              <button type="button" className="btn primary xs" onClick={() => void handleSaveDomainRules()}>保存规则</button>
            </div>
          </details>
        </section>
      )}

      <section className="tenv-pool-card">
        <div className="tenv-pool-card-head">
          <strong>临时环境代理池（{entries.length}）</strong>
          <div className="tenv-row-actions">
            <button type="button" className="btn ghost sm" disabled={loading} onClick={() => void handleImportSaved()}>
              从主代理库导入
            </button>
            <button type="button" className="btn ghost sm" disabled={checkingAll || entries.length === 0} onClick={() => void handleCheckAll()}>
              {checkingAll ? "测活中…" : "全部测活"}
            </button>
            <button type="button" className="btn ghost sm" disabled={loading} onClick={() => void refresh()}>
              刷新
            </button>
          </div>
        </div>

        <div className="tenv-pool-add-row">
          <select className="be-input tenv-select-sm" value={addType} onChange={(e) => setAddType(e.target.value as "http" | "socks5")}>
            <option value="http">HTTP</option>
            <option value="socks5">SOCKS5</option>
          </select>
          <input
            className="be-input tenv-pool-input"
            placeholder="host:port:user:pass 或 http/socks5://user:pass@host:port"
            value={addRaw}
            onChange={(e) => setAddRaw(e.target.value)}
            onKeyDown={(e) => { if (e.key === "Enter") void handleAdd(); }}
          />
          <input
            className="be-input tenv-pool-label"
            placeholder="备注（可选）"
            value={addLabel}
            onChange={(e) => setAddLabel(e.target.value)}
          />
          <button type="button" className="btn primary sm" disabled={adding || !addRaw.trim()} onClick={() => void handleAdd()}>
            {adding ? "添加中…" : "加入代理池"}
          </button>
        </div>

        {entries.length === 0 ? (
          <div className="tenv-empty">
            <b>代理池为空</b>
            <p>可直接粘贴代理地址加入，或点击「从主代理库导入」一键同步；启动临时环境时选择「省流代理池自动调度」即可自动测活并分流省流。</p>
          </div>
        ) : (
          <div className="tenv-table-wrap">
            <table className="tenv-table">
              <thead>
                <tr>
                  <th>备注 / 端点</th>
                  <th>出口国家 / IP</th>
                  <th>延迟</th>
                  <th>成功 / 失败</th>
                  <th>状态</th>
                  <th style={{ textAlign: "right" }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {entries.map((entry) => {
                  const st = statusMeta(entry.status);
                  const isBusy = busyId === entry.id;
                  return (
                    <tr key={entry.id} style={entry.enabled ? undefined : { opacity: 0.55 }}>
                      <td>
                        <div className="tenv-name-cell">
                          <strong>{entry.label}</strong>
                          <span className="tenv-sid">
                            {entry.type}://{entry.host}:{entry.port}{entry.hasAuth ? " (已认证)" : ""}
                          </span>
                        </div>
                      </td>
                      <td>
                        <span className="tenv-geo-sub">
                          {entry.countryCode || "—"} {entry.exitIp ? `· ${entry.exitIp}` : ""}
                        </span>
                      </td>
                      <td className="tenv-mono-num">{entry.latencyMs > 0 ? `${entry.latencyMs}ms` : "—"}</td>
                      <td className="tenv-mono-num">{entry.successCount} / {entry.failCount}</td>
                      <td>
                        <span className={`tenv-status tone-${st.tone}`} title={entry.lastError || undefined}>
                          {entry.enabled ? st.text : "已停用"}
                        </span>
                      </td>
                      <td style={{ textAlign: "right" }}>
                        <div className="tenv-row-actions">
                          <button type="button" className="btn ghost xs" disabled={isBusy} onClick={() => void handleCheckOne(entry)}>测活</button>
                          <button type="button" className="btn ghost xs" disabled={isBusy} onClick={() => void handleToggle(entry)}>
                            {entry.enabled ? "停用" : "启用"}
                          </button>
                          <button type="button" className="btn danger xs" disabled={isBusy} onClick={() => void handleDelete(entry)}>删除</button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
