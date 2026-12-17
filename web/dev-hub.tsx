import { useCallback, useEffect, useState } from "react";
import {
  buildDevAuditExportUrl,
  fetchDevAudit,
  fetchDevOverview,
  probeDevStatus,
  installDevCliShim,
  revealDevToken,
  revokeDevToken,
  rotateDevToken,
  runDevClientInit,
  setDevAuthMode,
  updateDevMcpPolicy,
  type UiClientConfigPreview,
  type UiClientInitResult,
  type UiDevAuditEvent,
  type UiDevOverview,
  type UiDevProbeResult,
} from "./api.ts";
import { McpRegistryCard } from "./mcp-registry-card.tsx";
import { WebhookCard } from "./webhook-card.tsx";
import { useTranslation } from "./i18n.tsx";

function formatAuditTime(ts: number): string {
  if (!ts) return "—";
  const d = new Date(ts);
  return `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}:${String(d.getSeconds()).padStart(2, "0")}`;
}

async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

export function AiConnectPanel() {
  const { t } = useTranslation();
  const [data, setData] = useState<UiDevOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [selectedClientId, setSelectedClientId] = useState<UiClientConfigPreview["id"]>("cursor");
  const [skillTab, setSkillTab] = useState<"prompt" | "openclaw" | "hermes">("prompt");
  const [initResult, setInitResult] = useState<UiClientInitResult["result"] | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const overview = await fetchDevOverview();
      setData(overview);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const flashNotice = (text: string) => {
    setNotice(text);
    window.setTimeout(() => setNotice((prev) => (prev === text ? "" : prev)), 2600);
  };

  const togglePolicy = async (patch: Parameters<typeof updateDevMcpPolicy>[0]) => {
    if (!data || busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await updateDevMcpPolicy(patch);
      setData((prev) => (prev ? { ...prev, mcpPolicy: res.mcpPolicy } : prev));
      const auditRes = await fetchDevAudit("mcp", 25).catch(() => null);
      if (auditRes?.ok) {
        setData((prev) => (prev ? { ...prev, audit: auditRes.events } : prev));
      }
      flashNotice("MCP 权限策略已更新并即时生效");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const runSetup = async (target: string, dryRun: boolean) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await runDevClientInit(target, dryRun);
      setInitResult(res.result);
      flashNotice(dryRun ? "已生成配置预览（未修改本地文件）" : "客户端 MCP 配置已写入");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (loading && !data) {
    return <div className="devhub-scroll"><div className="devhub-empty">正在加载 AI 智能体接入控制台…</div></div>;
  }
  if (!data) {
    return <div className="devhub-scroll"><div className="devhub-error">{error || "无法读取控制台状态"}</div></div>;
  }

  const activeClient = data.clients.find((c) => c.id === selectedClientId) ?? data.clients[0]!;
  const policy = data.mcpPolicy;
  const skillContent =
    skillTab === "openclaw"
      ? data.skills.openclawSkillMd
      : skillTab === "hermes"
        ? data.skills.hermesSkillJs
        : data.installPrompt;

  return (
    <div className="devhub-scroll">
      <div className="devhub-wrap">
        {error && <div className="devhub-banner error">{error}</div>}
        {notice && <div className="devhub-banner ok">{notice}</div>}

        {/* 0. 一键连接 Hero 卡 */}
        <section className="devhub-hero">
          <div className="devhub-hero-copy">
            <div className="devhub-hero-eyebrow">面向 AI 智能体 · 1 分钟快速接入</div>
            <h2>{t("Connect External AI to MlioNix")}</h2>
            <p>先复制下方连接提示词发给 Claude / Cursor / Codex / OpenClaw，或一键写入本地 MCP 配置；需要扩展外部工具时，可在下方注册表接入任意第三方 stdio / SSE MCP Server。</p>
          </div>
          <div className="devhub-hero-actions">
            <button
              type="button"
              className="btn primary"
              onClick={async () => {
                if (await copyText(data.installPrompt)) flashNotice("已复制通用 AI 接入提示词");
              }}
            >
              {t("Copy AI Install Prompt")}
            </button>
            <button
              type="button"
              className="btn"
              onClick={async () => {
                if (await copyText(`${data.helperPath} serve`)) flashNotice("已复制本地 Stdio MCP 启动命令");
              }}
            >
              {t("Copy MCP Command")}
            </button>
          </div>
        </section>

        {/* 1. 本地 MCP 接入卡 */}
        <section className="devhub-card">
          <div className="devhub-card-head">
            <div>
              <h3>本地 MCP 服务与客户端一键配置</h3>
              <p>本地 stdio MCP 运行在当前电脑上，仅访问回环控制面与本地浏览器；内置「对话助手」保留完整操控能力。</p>
            </div>
            <span className="devhub-pill ok">Stdio MCP 就绪</span>
          </div>

          <div className="devhub-kv-row">
            <span className="devhub-k">MCP 可执行入口</span>
            <code className="devhub-code-inline">{data.helperPath} serve</code>
            <button
              type="button"
              className="btn xs"
              onClick={async () => {
                if (await copyText(`"${data.helperPath}" serve`)) flashNotice("已复制启动命令");
              }}
            >
              复制命令
            </button>
          </div>

          <div className="devhub-tabs" role="tablist" aria-label="MCP 客户端">
            {data.clients.map((c) => (
              <button
                key={c.id}
                type="button"
                className={`devhub-tab${c.id === activeClient.id ? " active" : ""}`}
                onClick={() => setSelectedClientId(c.id)}
              >
                {c.name}
              </button>
            ))}
          </div>

          <div className="devhub-client-box">
            <div className="devhub-client-meta">
              <span>目标配置路径：<code>{activeClient.configPath}</code></span>
              <div className="devhub-actions-row">
                <button
                  type="button"
                  className="btn xs"
                  onClick={async () => {
                    if (await copyText(activeClient.json)) flashNotice(`已复制 ${activeClient.name} 配置`);
                  }}
                >
                  复制配置 JSON
                </button>
                <button
                  type="button"
                  className="btn xs"
                  onClick={async () => {
                    if (await copyText(activeClient.commandSnippet)) flashNotice(`已复制 ${activeClient.name} 命令`);
                  }}
                >
                  复制安装命令
                </button>
                {activeClient.id !== "generic" && (
                  <>
                    <button
                      type="button"
                      className="btn xs"
                      disabled={busy}
                      onClick={() => void runSetup(activeClient.id, true)}
                    >
                      Dry-Run 预览
                    </button>
                    <button
                      type="button"
                      className="btn xs primary"
                      disabled={busy}
                      onClick={() => void runSetup(activeClient.id, false)}
                    >
                      写入当前客户端
                    </button>
                  </>
                )}
              </div>
            </div>
            <pre className="devhub-pre">{activeClient.json}</pre>
          </div>

          {initResult && (
            <div className="devhub-init-result">
              <div className="devhub-init-head">
                <strong>{initResult.dryRun ? "Dry-Run 配置预览结果" : "自动写入结果"}</strong>
                <button type="button" className="btn xs ghost" onClick={() => setInitResult(null)}>收起</button>
              </div>
              {initResult.clients.map((item) => (
                <div key={item.client} className="devhub-init-row">
                  <span className="mono">{item.client}</span>
                  <span className={`devhub-pill ${item.status === "configured" ? "ok" : item.status === "dry_run" ? "accent" : "warn"}`}>
                    {item.status === "configured"
                      ? "已写入（需重启客户端）"
                      : item.status === "dry_run"
                        ? "预览就绪"
                        : item.reason === "command_not_found"
                          ? "未检测到客户端 CLI"
                          : item.status}
                  </span>
                  {item.targetPath && <code className="devhub-sub-path">{item.targetPath}</code>}
                </div>
              ))}
            </div>
          )}
        </section>

        {/* 2. 外部 MCP Server 注册表 */}
        <McpRegistryCard onMutated={() => void load()} />

        {/* 3. 安全治理与审计（折叠收纳，降低首屏压迫感） */}
        <details className="devhub-collapse">
          <summary className="devhub-collapse-summary">
            <div>
              <strong>{t("Security Governance & Audit")}</strong>
              <span>四档 MCP 权限策略（生命周期 / 页面交互 / 高危操作）与脱敏调用日志</span>
            </div>
            <div className="devhub-actions-row">
              <span className="devhub-pill ok">只读常开</span>
              <span className={`devhub-pill ${policy.lifecycle ? "ok" : ""}`}>生命周期{policy.lifecycle ? "已开" : "已关"}</span>
              <span className={`devhub-pill ${policy.highRisk ? "bad" : ""}`}>高危{policy.highRisk ? "已开" : "已关"}</span>
            </div>
          </summary>
          <div className="devhub-collapse-body">
        {/* 2. 四档权限分层与权限总览 */}
        <section className="devhub-card">
          <div className="devhub-card-head">
            <div>
              <h3>外部 MCP 四档安全权限分层</h3>
              <p>实时约束外部 AI 客户端可见和可调用的工具范围；未授权工具会在工具列表自动隐藏并在调用时拒绝执行。</p>
            </div>
          </div>

          <div className="devhub-tier-grid">
            <div className="devhub-tier-card on">
              <div className="devhub-tier-top">
                <span className="devhub-tier-title">1. 只读档</span>
                <span className="devhub-pill ok">始终开启</span>
              </div>
              <p>环境列表、精准查找、状态查询、分组/标签、代理列表（密码打码）、临时会话查询、审计记录。</p>
              <div className="devhub-chip-list">
                <span>mlionix_profiles_list</span>
                <span>mlionix_profile_find</span>
                <span>mlionix_browser_status</span>
                <span>mlionix_proxies_list</span>
                <span>mlionix_audit_query</span>
              </div>
            </div>

            <div className={`devhub-tier-card${policy.lifecycle ? " on" : ""}`}>
              <div className="devhub-tier-top">
                <span className="devhub-tier-title">2. 生命周期档</span>
                <label className="devhub-switch">
                  <input
                    type="checkbox"
                    checked={policy.lifecycle}
                    disabled={busy}
                    onChange={(e) => void togglePolicy({ lifecycle: e.target.checked })}
                  />
                  <span>{policy.lifecycle ? "已开启" : "已关闭"}</span>
                </label>
              </div>
              <p>创建/更新环境、启停浏览器、临时沙箱启停与清理，以及只读页面导航与无障碍快照观察。</p>
              <div className="devhub-chip-list">
                <span>mlionix_profile_create</span>
                <span>mlionix_browser_open</span>
                <span>mlionix_ephemeral_create</span>
                <span>browser_navigate</span>
                <span>browser_snapshot</span>
              </div>
            </div>

            <div className={`devhub-tier-card${policy.pageActions ? " on" : ""}`}>
              <div className="devhub-tier-top">
                <span className="devhub-tier-title">3. 页面动作档（默认关闭）</span>
                <label className="devhub-switch">
                  <input
                    type="checkbox"
                    checked={policy.pageActions}
                    disabled={busy}
                    onChange={(e) => void togglePolicy({ pageActions: e.target.checked })}
                  />
                  <span>{policy.pageActions ? "已开启" : "已关闭"}</span>
                </label>
              </div>
              <p>点击、输入、填表、下拉选择、键盘按键、截图等页面交互能力。建议仅在信任的本机任务开启。</p>
              <div className="devhub-chip-list">
                <span>browser_click</span>
                <span>browser_type</span>
                <span>browser_fill_form</span>
                <span>browser_press_key</span>
                <span>browser_take_screenshot</span>
              </div>
            </div>

            <div className={`devhub-tier-card danger${policy.highRisk ? " on" : ""}`}>
              <div className="devhub-tier-top">
                <span className="devhub-tier-title">4. 高风险档（默认关闭）</span>
                <label className="devhub-switch">
                  <input
                    type="checkbox"
                    checked={policy.highRisk}
                    disabled={busy}
                    onChange={(e) => void togglePolicy({ highRisk: e.target.checked })}
                  />
                  <span>{policy.highRisk ? "已开启" : "已关闭"}</span>
                </label>
              </div>
              <p>删除环境、批量替换代理、任意 JS 脚本执行 (`evaluate`)、文件上传等高破坏/高敏动作。</p>
              <div className="devhub-chip-list">
                <span>mlionix_profile_delete</span>
                <span>mlionix_profiles_replace_proxies</span>
                <span>browser_evaluate</span>
                <span>browser_file_upload</span>
              </div>
            </div>
          </div>

          <div className="devhub-summary-bar">
            <span><strong>当前外部 AI 权限总览：</strong></span>
            <span className="devhub-pill ok">可读取脱敏环境/代理</span>
            <span className={`devhub-pill ${policy.lifecycle ? "ok" : "muted"}`}>
              {policy.lifecycle ? "可启停浏览器与临时沙箱" : "禁止启停浏览器"}
            </span>
            <span className={`devhub-pill ${policy.pageActions ? "warn" : "muted"}`}>
              {policy.pageActions ? "允许页面点击与输入" : "禁止页面点击与输入"}
            </span>
            <span className={`devhub-pill ${policy.highRisk ? "bad" : "muted"}`}>
              {policy.highRisk ? "允许删除与任意 JS 执行" : "禁止删除与任意 JS 执行"}
            </span>
          </div>
        </section>

        {/* 3. 安装提示词与 Agent Skills */}
        <section className="devhub-card">
          <div className="devhub-card-head">
            <div>
              <h3>安装提示词（Install Prompt）与 Agent Skills</h3>
              <p>内置防猜测、防注入与 127.0.0.1 沙箱排障指令，可直接发给 Claude Code、Codex、Cursor、OpenClaw 或 Hermes。</p>
            </div>
            <button
              type="button"
              className="btn xs primary"
              onClick={async () => {
                if (await copyText(skillContent)) flashNotice("已复制当前模板内容");
              }}
            >
              一键复制当前内容
            </button>
          </div>
          <div className="devhub-tabs">
            <button type="button" className={`devhub-tab${skillTab === "prompt" ? " active" : ""}`} onClick={() => setSkillTab("prompt")}>
              通用安装提示词
            </button>
            <button type="button" className={`devhub-tab${skillTab === "openclaw" ? " active" : ""}`} onClick={() => setSkillTab("openclaw")}>
              OpenClaw Skill (SKILL.md)
            </button>
            <button type="button" className={`devhub-tab${skillTab === "hermes" ? " active" : ""}`} onClick={() => setSkillTab("hermes")}>
              Hermes Wrapper (.mjs)
            </button>
          </div>
          <pre className="devhub-pre">{skillContent}</pre>
        </section>

        {/* 4. 近期 AI / MCP 运行与拦截审计 */}
        <section className="devhub-card">
          <div className="devhub-card-head">
            <div>
              <h3>近期 AI / MCP 调用审计（强制脱敏）</h3>
              <p>所有凭证、Bearer Token、代理密码与 CDP 端点均已脱敏。</p>
            </div>
            <button type="button" className="btn xs" onClick={() => void load()}>刷新</button>
          </div>
          <AuditTable events={data.audit} />
        </section>
          </div>
        </details>
      </div>
    </div>
  );
}

export function DeveloperConsolePanel() {
  const { t } = useTranslation();
  const [data, setData] = useState<UiDevOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [revealedToken, setRevealedToken] = useState("");
  const [docTab, setDocTab] = useState<"curl" | "node" | "python" | "llms" | "openapi">("curl");
  const [auditSource, setAuditSource] = useState<"all" | "local_api" | "mcp" | "cli">("all");
  const [auditEvents, setAuditEvents] = useState<UiDevAuditEvent[]>([]);
  const [auditRangeHours, setAuditRangeHours] = useState<number>(0);
  const [probe, setProbe] = useState<UiDevProbeResult | null>(null);
  const [probing, setProbing] = useState(false);
  const [tokenRotatedWarn, setTokenRotatedWarn] = useState(false);

  const runProbe = useCallback(async () => {
    setProbing(true);
    try {
      const res = await probeDevStatus();
      setProbe(res);
    } catch {
      setProbe(null);
    } finally {
      setProbing(false);
    }
  }, []);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const overview = await fetchDevOverview();
      setData(overview);
      setAuditEvents(overview.audit);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); void runProbe(); }, [load, runProbe]);

  const flashNotice = (text: string) => {
    setNotice(text);
    window.setTimeout(() => setNotice((prev) => (prev === text ? "" : prev)), 2600);
  };

  const refreshAudit = async (src = auditSource) => {
    try {
      const res = await fetchDevAudit(src, 40);
      if (res.ok) setAuditEvents(res.events);
    } catch {}
  };

  const handleReveal = async () => {
    if (revealedToken) {
      setRevealedToken("");
      return;
    }
    setBusy(true);
    try {
      const res = await revealDevToken();
      setRevealedToken(res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCopyToken = async () => {
    setBusy(true);
    try {
      const tok = revealedToken || (await revealDevToken()).token;
      if (!tok) {
        setError("当前令牌已吊销，请先点击「重新生成」");
        return;
      }
      if (await copyText(tok)) flashNotice("已复制 Local API Bearer Token");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRotate = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await rotateDevToken();
      setRevealedToken(res.token);
      setData((prev) => (prev ? { ...prev, auth: res.auth } : prev));
      setTokenRotatedWarn(true);
      flashNotice("已生成新 Token，旧 Token 已立即失效");
      await refreshAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleRevoke = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await revokeDevToken();
      setRevealedToken("");
      setData((prev) => (prev ? { ...prev, auth: res.auth } : prev));
      flashNotice("Token 已吊销，外部 HTTP 调用将被拒绝直至重新生成");
      await refreshAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleAuthCompat = async (compat: boolean) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await setDevAuthMode(compat);
      setData((prev) => (prev ? { ...prev, auth: res.auth } : prev));
      flashNotice(compat ? "已切换为兼容免鉴权模式（仍保留 Origin/Host 校验）" : "已开启严格 Bearer Token 认证");
      await refreshAudit();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCookieApiToggle = async (allow: boolean) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await updateDevMcpPolicy({ allowCookieExportApi: allow });
      setData((prev) => (prev ? { ...prev, mcpPolicy: res.mcpPolicy } : prev));
      flashNotice(allow ? "已允许 Local API 导出 Cookie（高敏）" : "已关闭 Local API Cookie 导出");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleInstallShim = async () => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      const res = await installDevCliShim();
      setData((prev) => (prev ? { ...prev, cliShim: { ...prev.cliShim, ...res } } : prev));
      flashNotice("已注册 mlionix-cli 到当前用户 PATH（新开终端生效）");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (loading && !data) {
    return <div className="devhub-scroll"><div className="devhub-empty">正在加载开发者控制台…</div></div>;
  }
  if (!data) {
    return <div className="devhub-scroll"><div className="devhub-error">{error || "无法读取控制台状态"}</div></div>;
  }

  const docContent =
    docTab === "curl"
      ? data.quickstart.curl
      : docTab === "node"
        ? data.quickstart.node
        : docTab === "python"
          ? data.quickstart.python
          : docTab === "llms"
            ? data.llmsFullTxt
            : JSON.stringify(data.openApiSpec, null, 2);

  return (
    <div className="devhub-scroll">
      <div className="devhub-wrap">
        {error && <div className="devhub-banner error">{error}</div>}
        {notice && <div className="devhub-banner ok">{notice}</div>}

        {tokenRotatedWarn && (
          <div className="devhub-banner warn">
            <span>Token 已轮换，旧 Token 已立即失效。如已接入 Cursor / Claude Desktop / Codex / CLI 等外部客户端，请前往「面向 AI 智能体」重新同步配置。</span>
            <button type="button" className="btn xs" onClick={() => setTokenRotatedWarn(false)}>知道了</button>
          </div>
        )}

        {/* 0. Local API 实时状态探测条 */}
        <section className="devhub-probe-bar">
          <div className="devhub-probe-left">
            <span className={`devhub-probe-dot ${probe?.ok ? "ok" : "warn"}`} />
            <strong>{t("Local API Live Probe")}</strong>
            <code className="devhub-code-inline">{probe?.baseUrl ?? data.baseUrl}</code>
            <span className="devhub-pill">{probe ? `v${probe.version}` : `v${data.version}`}</span>
            {probe && (
              <>
                <span className={`devhub-pill ${probe.authMode === "token_required" ? "ok" : "warn"}`}>
                  {probe.authMode === "token_required" ? "Bearer 严格认证" : probe.authMode === "revoked" ? "Token 已吊销" : "兼容免鉴权"}
                </span>
                <span className="devhub-pill">外部 MCP：{probe.runningMcpCount}/{probe.externalMcpCount} 运行中</span>
                {probe.docsSync && (
                  <span className={`devhub-pill ${probe.docsSync.synced ? "ok" : "warn"}`}>
                    {probe.docsSync.synced
                      ? `文档与当前版本一致 (${probe.docsSync.openapiPathCount} API / ${probe.docsSync.mcpToolCount} MCP)`
                      : "文档待同步"}
                  </span>
                )}
                <span className="devhub-muted">响应 {probe.latencyMs}ms</span>
              </>
            )}
          </div>
          <button type="button" className="btn xs" disabled={probing} onClick={() => void runProbe()}>
            {probing ? "…" : t("Re-probe")}
          </button>
        </section>

        {/* 1. Local API 安全认证与分桶限流 */}
        <section className="devhub-card">
          <div className="devhub-card-head">
            <div>
              <h3>Local API 服务与安全治理</h3>
              <p>仅监听本地回环地址（127.0.0.1），内置 Origin/Host 防护、Bearer Token 认证、分桶限流与 Idempotency-Key 幂等回执。</p>
            </div>
            <span className="devhub-pill ok">监听中 · {data.baseUrl}</span>
          </div>

          <div className="devhub-kv-grid">
            <div className="devhub-kv-row">
              <span className="devhub-k">本地端点</span>
              <code className="devhub-code-inline">{data.baseUrl}</code>
              <button type="button" className="btn xs" onClick={async () => { if (await copyText(data.baseUrl)) flashNotice("已复制地址"); }}>复制</button>
            </div>
            <div className="devhub-kv-row">
              <span className="devhub-k">防跨站防护</span>
              <span className="devhub-pill ok">Origin / Host / Sec-Fetch-Site 强制校验</span>
            </div>
            <div className="devhub-kv-row">
              <span className="devhub-k">Bearer Token</span>
              <code className="devhub-code-inline">{revealedToken || data.auth.tokenMask}</code>
              <div className="devhub-actions-row">
                <button type="button" className="btn xs" disabled={busy || !data.auth.hasToken} onClick={() => void handleReveal()}>
                  {revealedToken ? "隐藏" : "查看"}
                </button>
                <button type="button" className="btn xs" disabled={busy || !data.auth.hasToken} onClick={() => void handleCopyToken()}>
                  复制
                </button>
                <button type="button" className="btn xs primary" disabled={busy} onClick={() => void handleRotate()}>
                  {data.auth.hasToken ? "轮换新令牌" : "重新生成"}
                </button>
                <button type="button" className="btn xs danger" disabled={busy || !data.auth.hasToken} onClick={() => void handleRevoke()}>
                  立即吊销
                </button>
              </div>
            </div>
          </div>

          <div className="devhub-toggle-list">
            <label className="devhub-toggle-item">
              <input
                type="checkbox"
                checked={data.auth.legacyCompatNoAuth}
                disabled={busy || data.auth.revoked}
                onChange={(e) => void handleAuthCompat(e.target.checked)}
              />
              <div>
                <strong>兼容免鉴权模式（不推荐）</strong>
                <p>开启后允许同机未携带 Bearer Token 的旧 AdsPower 脚本调用 Local API；关闭时默认强校验 Token（同步器不受影响）。</p>
              </div>
            </label>
            <label className="devhub-toggle-item">
              <input
                type="checkbox"
                checked={data.mcpPolicy.allowCookieExportApi}
                disabled={busy}
                onChange={(e) => void handleCookieApiToggle(e.target.checked)}
              />
              <div>
                <strong>允许通过 Local API 导出明文 Cookie（高敏）</strong>
                <p>对应 `GET /api/env/cookies/export` 与 `/api/v1/browser/cookies`，默认关闭返回 403。</p>
              </div>
            </label>
          </div>

          <div className="devhub-buckets">
            {data.rateLimits.map((b) => (
              <div key={b.bucket} className="devhub-bucket-pill">
                <span className="mono">{b.bucket}</span>
                <span>{b.label}</span>
                <b>{b.limit} 次 / {Math.round(b.windowMs / 1000)}s</b>
              </div>
            ))}
          </div>
        </section>

        {/* 2. 文档工程与 5 分钟 Quickstart */}
        <section className="devhub-card">
          <div className="devhub-card-head">
            <div>
              <h3>文档工程与 5 分钟 Quickstart</h3>
              <p>提供标准 OpenAPI 3.1（<code>{data.baseUrl}/api/openapi.json</code>）、<code>/llms.txt</code> 与多语言接入示例。</p>
            </div>
            <button
              type="button"
              className="btn xs primary"
              onClick={async () => {
                if (await copyText(docContent)) flashNotice("已复制当前文档内容");
              }}
            >
              复制当前示例 / 文档
            </button>
          </div>
          <div className="devhub-tabs">
            <button type="button" className={`devhub-tab${docTab === "curl" ? " active" : ""}`} onClick={() => setDocTab("curl")}>curl 示例</button>
            <button type="button" className={`devhub-tab${docTab === "node" ? " active" : ""}`} onClick={() => setDocTab("node")}>Node.js</button>
            <button type="button" className={`devhub-tab${docTab === "python" ? " active" : ""}`} onClick={() => setDocTab("python")}>Python</button>
            <button type="button" className={`devhub-tab${docTab === "llms" ? " active" : ""}`} onClick={() => setDocTab("llms")}>llms-full.txt</button>
            <button type="button" className={`devhub-tab${docTab === "openapi" ? " active" : ""}`} onClick={() => setDocTab("openapi")}>OpenAPI 3.1 JSON</button>
          </div>
          <pre className="devhub-pre">{docContent}</pre>
        </section>

        {/* 3. 统一 CLI 工具 */}
        <section className="devhub-card">
          <div className="devhub-card-head">
            <div>
              <h3>统一命令行工具（mlionix-cli / mlionix-mcp）</h3>
              <p>版本 v{data.version} · 默认输出紧凑 JSON，支持 `--format table`、`--quiet`、`--verbose`（脱敏诊断）与标准退出码 0/1/2。</p>
            </div>
            {data.cliShim.supported && (
              <button type="button" className="btn xs primary" disabled={busy} onClick={() => void handleInstallShim()}>
                {data.cliShim.installed ? "重新注册 mlionix-cli 到 PATH" : "一键注册 mlionix-cli 到用户 PATH"}
              </button>
            )}
          </div>
          <div className="devhub-kv-row">
            <span className="devhub-k">二进制路径</span>
            <code className="devhub-code-inline">{data.helperPath}</code>
            {data.cliShim.installed && <span className="devhub-pill ok">mlionix-cli 已安装</span>}
          </div>
          <pre className="devhub-pre">{`mlionix-cli doctor                              # 体检服务/鉴权/MCP/客户端状态
mlionix-cli status                              # 查看运行态与限流桶
mlionix-cli env find --keyword Shop             # 按名安全查找（拒绝盲猜）
mlionix-cli env open --id <profileId>           # 启动指定环境
mlionix-cli ephemeral create --ttl 1800         # 创建并启动临时沙箱
mlionix-cli group list / tag list / proxy list  # 只读列表（密码打码）
mlionix-cli agent-init --target cursor --dry-run# 预览并配置 AI 客户端`}</pre>
        </section>

        {/* 3.5 受限 Webhook 回调 */}
        <WebhookCard onMutated={() => void refreshAudit()} />

        {/* 4. 全量审计日志 */}
        <section className="devhub-card">
          <div className="devhub-card-head">
            <div>
              <h3>Local API / MCP / CLI 脱敏审计日志</h3>
              <p>追加式记录每一次调用来源、操作动作、状态与错误码。</p>
            </div>
            <div className="devhub-actions-row">
              {(["all", "local_api", "mcp", "cli"] as const).map((src) => (
                <button
                  key={src}
                  type="button"
                  className={`btn xs${auditSource === src ? " primary" : ""}`}
                  onClick={() => {
                    setAuditSource(src);
                    void refreshAudit(src);
                  }}
                >
                  {src === "all" ? "全部" : src === "local_api" ? "Local API" : src === "mcp" ? "MCP" : "CLI"}
                </button>
              ))}
            </div>
          </div>
          <div className="devhub-actions-row" style={{ marginBottom: 8 }}>
            <span className="devhub-muted">时间范围：</span>
            {([
              [0, "全部"],
              [1, "近 1 小时"],
              [24, "近 24 小时"],
              [168, "近 7 天"],
            ] as const).map(([hrs, label]) => (
              <button
                key={hrs}
                type="button"
                className={`btn xs${auditRangeHours === hrs ? " primary" : ""}`}
                onClick={() => setAuditRangeHours(hrs)}
              >
                {label}
              </button>
            ))}
            <a
              className="btn xs"
              href={buildDevAuditExportUrl(auditSource, auditRangeHours > 0 ? Date.now() - auditRangeHours * 3600_000 : 0)}
              download="mlionix-audit-redacted.csv"
            >
              导出脱敏 CSV
            </a>
          </div>
          <AuditTable events={auditRangeHours > 0 ? auditEvents.filter((ev) => ev.createdAt >= Date.now() - auditRangeHours * 3600_000) : auditEvents} />
        </section>
      </div>
    </div>
  );
}

function AuditTable({ events }: { events: UiDevAuditEvent[] }) {
  if (events.length === 0) {
    return <div className="devhub-audit-empty">暂无审计记录</div>;
  }
  return (
    <div className="devhub-tablewrap">
      <table className="devhub-table">
        <thead>
          <tr>
            <th>时间</th>
            <th>来源</th>
            <th>动作</th>
            <th>目标</th>
            <th>状态</th>
            <th>错误码</th>
          </tr>
        </thead>
        <tbody>
          {events.map((ev) => (
            <tr key={ev.eventId}>
              <td className="mono">{formatAuditTime(ev.createdAt)}</td>
              <td><span className="devhub-pill muted">{ev.source}</span></td>
              <td className="mono">{ev.action}</td>
              <td className="mono">{ev.resource || "—"}</td>
              <td>
                <span className={`devhub-pill ${ev.status === "ok" ? "ok" : ev.status === "denied" ? "warn" : "bad"}`}>
                  {ev.status === "ok" ? "成功" : ev.status === "denied" ? "已拒绝" : "异常"}
                </span>
              </td>
              <td className="mono">{ev.errorCode || "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
