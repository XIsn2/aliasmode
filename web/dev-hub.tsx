import { useCallback, useEffect, useState, type ReactNode } from "react";
import {
  buildDevAuditExportUrl,
  fetchDevAudit,
  fetchDevOverview,
  installDevCliShim,
  probeDevStatus,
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
import { AgentChannelsPanel } from "./agent-channels.tsx";
import { getHashParam, setHashParams } from "./hooks/use-hash-route.ts";
import { useTranslation } from "./i18n.tsx";
import { RobotAvatarSvg } from "./agent.tsx";

export type WorkbenchTab = "ai-connect" | "developer" | "channels";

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

/* ---- Minimal inline SVG icons (16px stroke) ---- */
function WbIcon({ name, size = 16 }: { name: "copy" | "check" | "eye" | "eyeOff" | "sparkles" | "code" | "terminal" | "shield" | "settings" | "chevronDown" | "chevronRight" | "close" | "refresh" | "puzzle" | "plug" | "doc"; size?: number }) {
  const common = { width: size, height: size, viewBox: "0 0 24 24", fill: "none", stroke: "currentColor", strokeWidth: 1.85, strokeLinecap: "round" as const, strokeLinejoin: "round" as const, "aria-hidden": true };
  switch (name) {
    case "copy":
      return <svg {...common}><rect x="9" y="9" width="11" height="11" rx="2" /><path d="M5 15V5a2 2 0 0 1 2-2h8" /></svg>;
    case "check":
      return <svg {...common}><path d="M5 12.5l4.5 4.5L19 7.5" /></svg>;
    case "eye":
      return <svg {...common}><path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></svg>;
    case "eyeOff":
      return <svg {...common}><path d="M17.94 17.94A10.94 10.94 0 0 1 12 19c-6.5 0-10-7-10-7a18.5 18.5 0 0 1 4.22-5.11M9.9 4.24A10.8 10.8 0 0 1 12 4c6.5 0 10 7 10 7a18.5 18.5 0 0 1-2.16 3.19M14.12 14.12a3 3 0 1 1-4.24-4.24" /><path d="M3 3l18 18" /></svg>;
    case "sparkles":
      return <svg {...common}><path d="M12 3l1.9 5.3L19 10l-5.1 1.7L12 17l-1.9-5.3L5 10l5.1-1.7z" /><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z" /></svg>;
    case "code":
      return <svg {...common}><path d="M16 18l6-6-6-6M8 6l-6 6 6 6" /></svg>;
    case "terminal":
      return <svg {...common}><rect x="3" y="4" width="18" height="16" rx="2.5" /><path d="M7 9l3.5 3L7 15M12.5 15h4.5" /></svg>;
    case "shield":
      return <svg {...common}><path d="M12 3l8 3v6c0 5-3.5 8-8 9-4.5-1-8-4-8-9V6z" /><path d="M9 12l2 2 4-4" /></svg>;
    case "settings":
      return <svg {...common}><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.01a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.01a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z" /></svg>;
    case "chevronDown":
      return <svg {...common}><path d="M6 9l6 6 6-6" /></svg>;
    case "chevronRight":
      return <svg {...common}><path d="M9 6l6 6-6 6" /></svg>;
    case "close":
      return <svg {...common}><path d="M18 6L6 18M6 6l12 12" /></svg>;
    case "refresh":
      return <svg {...common}><path d="M20 11a8 8 0 1 0-2.3 5.7" /><path d="M20 4v7h-7" /></svg>;
    case "puzzle":
      return <svg {...common}><path d="M19.4 13H21v6a2 2 0 0 1-2 2h-6v-1.6a1.8 1.8 0 1 0-3.6 0V21H5a2 2 0 0 1-2-2v-4.4h1.6a1.8 1.8 0 1 0 0-3.6H3V5a2 2 0 0 1 2-2h4.4v1.6a1.8 1.8 0 1 0 3.6 0V3H19a2 2 0 0 1 2 2v4.4h-1.6a1.8 1.8 0 1 0 0 3.6z" /></svg>;
    case "plug":
      return <svg {...common}><path d="M12 22v-5M9 8V2M15 8V2M18 8v5a6 6 0 0 1-12 0V8z" /></svg>;
    case "doc":
      return <svg {...common}><path d="M14 2H7a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V7z" /><path d="M14 2v5h5M9 13h6M9 17h4" /></svg>;
  }
}

export function WbModal({
  title,
  subtitle,
  wide = false,
  onClose,
  children,
}: {
  title: string;
  subtitle?: string;
  wide?: boolean;
  onClose: () => void;
  children: ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div
      className="wb-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className={`wb-modal${wide ? " wide" : ""}`}>
        <div className="wb-modal-head">
          <div className="wb-modal-titles">
            <h3>{title}</h3>
            {subtitle && <p>{subtitle}</p>}
          </div>
          <button type="button" className="wb-modal-close" aria-label="关闭" onClick={onClose}>
            <WbIcon name="close" size={16} />
          </button>
        </div>
        <div className="wb-modal-body">{children}</div>
      </div>
    </div>
  );
}

function CopyableInput({
  label,
  value,
  onCopy,
  extraActions,
  mono = true,
}: {
  label?: string;
  value: string;
  onCopy: () => void;
  extraActions?: ReactNode;
  mono?: boolean;
}) {
  return (
    <div className="wb-field">
      {label && <span className="wb-field-label">{label}</span>}
      <div className="wb-input-copy">
        <input
          type="text"
          readOnly
          value={value}
          className={mono ? "mono" : ""}
          aria-label={label || "只读内容"}
          onFocus={(e) => e.currentTarget.select()}
        />
        <div className="wb-input-actions">
          {extraActions}
          <button type="button" className="wb-icon-action" title="复制" aria-label="复制" onClick={onCopy}>
            <WbIcon name="copy" size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}

export function AiWorkbenchPage({ active }: { active: boolean }) {
  const [tab, setTab] = useState<WorkbenchTab>(() => {
    const tParam = getHashParam("tab");
    return tParam === "developer" || tParam === "channels" ? tParam : "ai-connect";
  });

  useEffect(() => {
    if (!active) return;
    setHashParams("ai-workbench", { tab }, true);
  }, [active, tab]);

  if (!active) return null;

  return (
    <div className="workspace wb-page view-in">
      <div className="wb-top-nav">
        <div className="wb-seg" role="tablist" aria-label="AI 工作台模块">
          <button
            type="button"
            role="tab"
            aria-selected={tab === "ai-connect"}
            className={`wb-seg-tab${tab === "ai-connect" ? " active" : ""}`}
            onClick={() => setTab("ai-connect")}
          >
            面向 AI 智能体
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "developer"}
            className={`wb-seg-tab${tab === "developer" ? " active" : ""}`}
            onClick={() => setTab("developer")}
          >
            开发者 API
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === "channels"}
            className={`wb-seg-tab${tab === "channels" ? " active" : ""}`}
            onClick={() => setTab("channels")}
          >
            远程 Bot
          </button>
        </div>
      </div>
      <div className="wb-page-body">
        {tab === "ai-connect" ? (
          <AiConnectPanel />
        ) : tab === "developer" ? (
          <DeveloperConsolePanel />
        ) : (
          <AgentChannelsPanel />
        )}
      </div>
    </div>
  );
}

export function AiConnectPanel() {
  const { t } = useTranslation();
  const [data, setData] = useState<UiDevOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [promptRevealed, setPromptRevealed] = useState(false);
  const [customExpanded, setCustomExpanded] = useState(false);
  const [selectedClientId, setSelectedClientId] = useState<UiClientConfigPreview["id"]>("cursor");
  const [initResult, setInitResult] = useState<UiClientInitResult["result"] | null>(null);
  const [skillModal, setSkillModal] = useState<"openclaw" | "hermes" | null>(null);
  const [mcpClientModalOpen, setMcpClientModalOpen] = useState(false);
  const [mcpAdvModalOpen, setMcpAdvModalOpen] = useState(false);
  const [mcpAdvTab, setMcpAdvTab] = useState<"policy" | "registry" | "audit">("policy");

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
    return <div className="wb-scroll"><div className="devhub-empty">正在加载 AI 智能体接入控制台…</div></div>;
  }
  if (!data) {
    return <div className="wb-scroll"><div className="devhub-error">{error || "无法读取控制台状态"}</div></div>;
  }

  const activeClient = data.clients.find((c) => c.id === selectedClientId) ?? data.clients[0]!;
  const policy = data.mcpPolicy;
  const mcpServeCmd = `${data.helperPath} serve`;
  const promptOneLine = data.installPrompt.replace(/\s+/g, " ").trim();
  const skillModalContent = skillModal === "openclaw" ? data.skills.openclawSkillMd : data.skills.hermesSkillJs;

  return (
    <div className="wb-scroll">
      <div className="wb-wrap">
        {error && <div className="devhub-banner error">{error}</div>}
        {notice && <div className="wb-toast" role="status"><WbIcon name="check" size={14} />{notice}</div>}

        {/* Centered Clean Hero */}
        <section className={`wb-hero${customExpanded ? " is-compact" : ""}`}>
          <div className="wb-hero-robot" aria-hidden="true">
            <RobotAvatarSvg idleAnim />
          </div>
          <h2>{t("Connect External AI to MlioNix") || "让智能体连接 MlioNix 浏览器"}</h2>
          <p>让 Claude Code、Cursor、Codex、OpenClaw 等外部 AI 安全操控本地浏览器。</p>

          <button
            type="button"
            className="wb-btn-indigo"
            onClick={async () => {
              setPromptRevealed(true);
              if (await copyText(data.installPrompt)) flashNotice("已复制通用 AI 连接提示词");
            }}
          >
            <WbIcon name="copy" size={15} />
            复制到 AI 客户端（Claude / Cursor / Codex / CLI）
          </button>

          {promptRevealed && (
            <div className="wb-prompt-reveal">
              <span className="wb-prompt-text" title={promptOneLine}>{promptOneLine}</span>
              <button
                type="button"
                className="wb-icon-action"
                title="再次复制"
                aria-label="再次复制提示词"
                onClick={async () => {
                  if (await copyText(data.installPrompt)) flashNotice("已复制提示词");
                }}
              >
                <WbIcon name="copy" size={14} />
              </button>
              <button
                type="button"
                className="wb-icon-action"
                title="收起"
                aria-label="收起提示词"
                onClick={() => setPromptRevealed(false)}
              >
                <WbIcon name="close" size={14} />
              </button>
            </div>
          )}
        </section>

        {/* Progressive-Disclosure Custom Bar */}
        <section className="wb-custom-section">
          <button
            type="button"
            className={`wb-custom-bar${customExpanded ? " is-open" : ""}`}
            aria-expanded={customExpanded}
            onClick={() => setCustomExpanded((prev) => !prev)}
          >
            <span>自定义</span>
            <span className="wb-custom-sub">手动配置 Skill 与本地 MCP 服务</span>
            <span className="wb-custom-chev"><WbIcon name="chevronDown" size={16} /></span>
          </button>

          <div className={`wb-custom-collapse${customExpanded ? " is-open" : ""}`} aria-hidden={!customExpanded}>
            <div className="wb-custom-collapse-inner">
              <div className="wb-custom-panel">
                <div className="wb-grid-2">
                {/* Skill Card */}
                <article className="wb-card">
                  <div className="wb-card-top">
                    <div className="wb-card-title-row">
                      <span className="wb-tile indigo"><WbIcon name="puzzle" size={18} /></span>
                      <div>
                        <h3>Skill</h3>
                        <span className="wb-card-hint">即插即用指令模板</span>
                      </div>
                    </div>
                  </div>
                  <p className="wb-card-desc">
                    内置防猜测、防注入与 127.0.0.1 沙箱排障规则，适配 OpenClaw Skill 与 Hermes Wrapper。
                  </p>
                  <div className="wb-card-cta">
                    <button
                      type="button"
                      className="wb-btn-indigo sm"
                      onClick={async () => {
                        if (await copyText(data.skills.openclawSkillMd)) flashNotice("已复制 OpenClaw Skill (SKILL.md)");
                      }}
                    >
                      <WbIcon name="copy" size={14} />
                      复制 OpenClaw Skill
                    </button>
                  </div>
                  <div className="wb-card-footer">
                    <button type="button" className="wb-link-btn" onClick={() => setSkillModal("openclaw")}>
                      查看 OpenClaw Skill <WbIcon name="chevronRight" size={13} />
                    </button>
                    <button type="button" className="wb-link-btn" onClick={() => setSkillModal("hermes")}>
                      查看 Hermes Wrapper <WbIcon name="chevronRight" size={13} />
                    </button>
                  </div>
                </article>

                {/* MCP Card */}
                <article className="wb-card">
                  <div className="wb-card-top">
                    <div className="wb-card-title-row">
                      <span className="wb-tile indigo"><WbIcon name="plug" size={18} /></span>
                      <div>
                        <h3>MCP</h3>
                        <span className="wb-card-hint">标准 Model Context Protocol</span>
                      </div>
                    </div>
                    <span className="wb-status-ok"><WbIcon name="check" size={13} /> 正常</span>
                  </div>

                  <CopyableInput
                    value={`Stdio MCP · ${mcpServeCmd}`}
                    onCopy={async () => {
                      if (await copyText(`"${data.helperPath}" serve`)) flashNotice("已复制 Stdio MCP 启动命令");
                    }}
                  />

                  <div className="wb-card-cta">
                    <button
                      type="button"
                      className="wb-btn-indigo sm"
                      onClick={() => setMcpClientModalOpen(true)}
                    >
                      配置 AI 客户端 / 复制 MCP
                    </button>
                  </div>

                  <div className="wb-card-footer">
                    <span className="wb-muted-inline">
                      已开：{policy.lifecycle ? "生命周期" : "仅只读"}{policy.pageActions ? " · 页面动作" : ""}{policy.highRisk ? " · 高危" : ""}
                    </span>
                    <button
                      type="button"
                      className="wb-link-btn"
                      onClick={() => { setMcpAdvTab("policy"); setMcpAdvModalOpen(true); }}
                    >
                      <WbIcon name="settings" size={13} /> 高级设置 <WbIcon name="chevronRight" size={13} />
                    </button>
                  </div>
                </article>
              </div>
            </div>
            </div>
          </div>
        </section>

        {/* Skill Preview Modal */}
        {skillModal && (
          <WbModal
            title={skillModal === "openclaw" ? "OpenClaw Skill (SKILL.md)" : "Hermes Wrapper (.mjs)"}
            subtitle="直接复制到对应客户端或本地技能目录即可使用。"
            wide
            onClose={() => setSkillModal(null)}
          >
            <div className="wb-modal-actions-top">
              <button
                type="button"
                className="wb-btn-indigo sm"
                onClick={async () => {
                  if (await copyText(skillModalContent)) {
                    flashNotice(skillModal === "openclaw" ? "已复制 SKILL.md" : "已复制 Hermes Wrapper");
                  }
                }}
              >
                <WbIcon name="copy" size={14} /> 一键复制全部内容
              </button>
            </div>
            <pre className="devhub-pre">{skillModalContent}</pre>
          </WbModal>
        )}

        {/* MCP Client Config Modal */}
        {mcpClientModalOpen && (
          <WbModal
            title="配置 AI 客户端 / 复制 MCP"
            subtitle="选择目标客户端，支持复制 JSON、Dry-Run 预检或一键写入并自动备份。"
            wide
            onClose={() => setMcpClientModalOpen(false)}
          >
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

            <div className="devhub-client-box" style={{ marginTop: 12 }}>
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
              <div className="devhub-init-result" style={{ marginTop: 12 }}>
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
          </WbModal>
        )}

        {/* MCP Advanced Settings Modal */}
        {mcpAdvModalOpen && (
          <WbModal
            title="MCP 高级设置"
            subtitle="管理外部 AI 客户端的四档安全权限策略、第三方 MCP Server 注册表与脱敏审计日志。"
            wide
            onClose={() => setMcpAdvModalOpen(false)}
          >
            <div className="wb-modal-tabs">
              <button type="button" className={`devhub-tab${mcpAdvTab === "policy" ? " active" : ""}`} onClick={() => setMcpAdvTab("policy")}>四档权限策略</button>
              <button type="button" className={`devhub-tab${mcpAdvTab === "registry" ? " active" : ""}`} onClick={() => setMcpAdvTab("registry")}>外部 MCP 注册表</button>
              <button type="button" className={`devhub-tab${mcpAdvTab === "audit" ? " active" : ""}`} onClick={() => setMcpAdvTab("audit")}>MCP 审计日志</button>
            </div>

            {mcpAdvTab === "policy" && (
              <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 12 }}>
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
              </div>
            )}

            {mcpAdvTab === "registry" && (
              <div style={{ marginTop: 14 }}>
                <McpRegistryCard onMutated={() => void load()} />
              </div>
            )}

            {mcpAdvTab === "audit" && (
              <div style={{ marginTop: 14, display: "flex", flexDirection: "column", gap: 10 }}>
                <div className="devhub-card-head">
                  <span className="wb-muted-inline">所有凭证、Bearer Token、代理密码与 CDP 端点均已脱敏。</span>
                  <button type="button" className="btn xs" onClick={() => void load()}>刷新</button>
                </div>
                <AuditTable events={data.audit} />
              </div>
            )}
          </WbModal>
        )}
      </div>
    </div>
  );
}

export function DeveloperConsolePanel() {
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

  const [docsModalOpen, setDocsModalOpen] = useState(false);
  const [rateModalOpen, setRateModalOpen] = useState(false);
  const [cliModalOpen, setCliModalOpen] = useState(false);
  const [webhookModalOpen, setWebhookModalOpen] = useState(false);
  const [auditModalOpen, setAuditModalOpen] = useState(false);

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
    return <div className="wb-scroll"><div className="devhub-empty">正在加载开发者控制台…</div></div>;
  }
  if (!data) {
    return <div className="wb-scroll"><div className="devhub-error">{error || "无法读取控制台状态"}</div></div>;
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

  const cliExamples = `mlionix-cli doctor                              # 体检服务/鉴权/MCP/客户端状态
mlionix-cli status                              # 查看运行态与限流桶
mlionix-cli env find --keyword Shop             # 按名安全查找（拒绝盲猜）
mlionix-cli env open --id <profileId>           # 启动指定环境
mlionix-cli ephemeral create --ttl 1800         # 创建并启动临时沙箱
mlionix-cli group list / tag list / proxy list  # 只读列表（密码打码）
mlionix-cli agent-init --target cursor --dry-run# 预览并配置 AI 客户端`;

  return (
    <div className="wb-scroll">
      <div className="wb-wrap">
        {error && <div className="devhub-banner error">{error}</div>}
        {notice && <div className="wb-toast" role="status"><WbIcon name="check" size={14} />{notice}</div>}

        {tokenRotatedWarn && (
          <div className="devhub-banner warn">
            <span>Token 已轮换，旧 Token 已立即失效。如已接入 Cursor / Claude Desktop / Codex / CLI 等外部客户端，请前往「面向 AI 智能体」重新同步配置。</span>
            <button type="button" className="btn xs" onClick={() => setTokenRotatedWarn(false)}>知道了</button>
          </div>
        )}

        {/* Top Full-Width API Overview Banner */}
        <section className="wb-overview-banner">
          <div className="wb-overview-left">
            <span className="wb-tile blue lg"><WbIcon name="code" size={20} /></span>
            <div className="wb-overview-meta">
              <div className="wb-overview-title-row">
                <h2>API 概览与配置</h2>
                <span className={`wb-status-${probe?.ok ? "ok" : "warn"}`}>
                  {probe?.ok ? <><WbIcon name="check" size={13} /> 正常 · {probe.latencyMs}ms</> : "探测中 / 异常"}
                </span>
                <span className="wb-mini-pill">v{probe?.version ?? data.version}</span>
              </div>
              <div className="wb-meta-pills">
                <span>仅监听 127.0.0.1</span>
                <span>Origin &amp; Host 防护</span>
                <span>分桶限流与幂等</span>
                {probe?.docsSync && (
                  <span>{probe.docsSync.synced ? `${probe.docsSync.openapiPathCount} API / ${probe.docsSync.mcpToolCount} MCP` : "文档待同步"}</span>
                )}
              </div>
            </div>
          </div>
          <div className="wb-overview-actions">
            <button type="button" className="btn sm ghost" disabled={probing} onClick={() => void runProbe()}>
              <WbIcon name="refresh" size={14} />
              {probing ? "探测中…" : "重新探测"}
            </button>
            <button type="button" className="wb-btn-blue sm" onClick={() => setDocsModalOpen(true)}>
              API 接口文档 <WbIcon name="chevronRight" size={14} />
            </button>
          </div>
        </section>

        {/* 3-Column Equal-Height Card Grid */}
        <section className="wb-grid-3">
          {/* Card 1: Local API */}
          <article className="wb-card">
            <div className="wb-card-top">
              <div className="wb-card-title-row">
                <span className="wb-tile blue"><WbIcon name="code" size={17} /></span>
                <h3>Local API</h3>
              </div>
              <span className={data.auth.revoked ? "wb-status-warn" : "wb-status-ok"}>
                {data.auth.revoked ? "已吊销" : <><WbIcon name="check" size={13} /> 正常</>}
              </span>
            </div>

            <CopyableInput
              label="接口地址"
              value={data.baseUrl}
              onCopy={async () => {
                if (await copyText(data.baseUrl)) flashNotice("已复制接口地址");
              }}
            />

            <CopyableInput
              label="Bearer Token"
              value={revealedToken || data.auth.tokenMask || "未生成"}
              onCopy={() => void handleCopyToken()}
              extraActions={
                <button
                  type="button"
                  className="wb-icon-action"
                  title={revealedToken ? "隐藏" : "查看"}
                  aria-label={revealedToken ? "隐藏 Token" : "查看 Token"}
                  disabled={busy || !data.auth.hasToken}
                  onClick={() => void handleReveal()}
                >
                  <WbIcon name={revealedToken ? "eyeOff" : "eye"} size={14} />
                </button>
              }
            />

            <div className="wb-inline-btns">
              <button type="button" className="btn xs" disabled={busy} onClick={() => void handleRotate()}>
                {data.auth.hasToken ? "轮换 Token" : "重新生成"}
              </button>
              <button type="button" className="btn xs danger" disabled={busy || !data.auth.hasToken} onClick={() => void handleRevoke()}>
                吊销
              </button>
            </div>

            <div className="wb-mini-toggles">
              <label className="wb-mini-toggle">
                <input
                  type="checkbox"
                  checked={data.auth.legacyCompatNoAuth}
                  disabled={busy || data.auth.revoked}
                  onChange={(e) => void handleAuthCompat(e.target.checked)}
                />
                <span>兼容免鉴权模式</span>
              </label>
              <label className="wb-mini-toggle">
                <input
                  type="checkbox"
                  checked={data.mcpPolicy.allowCookieExportApi}
                  disabled={busy}
                  onChange={(e) => void handleCookieApiToggle(e.target.checked)}
                />
                <span>允许导出明文 Cookie</span>
              </label>
            </div>

            <div className="wb-card-footer">
              <button type="button" className="wb-link-btn blue" onClick={() => setRateModalOpen(true)}>
                限流配额（{data.rateLimits.length} 桶） <WbIcon name="chevronRight" size={13} />
              </button>
            </div>
          </article>

          {/* Card 2: CLI */}
          <article className="wb-card">
            <div className="wb-card-top">
              <div className="wb-card-title-row">
                <span className="wb-tile blue"><WbIcon name="terminal" size={17} /></span>
                <h3>CLI</h3>
              </div>
              <span className="wb-status-ok"><WbIcon name="check" size={13} /> v{data.version}</span>
            </div>

            <p className="wb-card-desc">
              统一命令行工具，默认输出紧凑 JSON，支持 <code>--format table</code>、<code>--quiet</code> 与标准退出码。
            </p>

            <div className="wb-status-strip">
              <span>{data.cliShim.installed ? "mlionix-cli 已注册到 PATH" : "尚未注册到用户 PATH"}</span>
              {data.cliShim.supported && (
                <button type="button" className="btn xs primary" disabled={busy} onClick={() => void handleInstallShim()}>
                  {data.cliShim.installed ? "重新注册" : "注册到 PATH"}
                </button>
              )}
            </div>

            <CopyableInput
              label="命令 / 路径"
              value={data.helperPath}
              onCopy={async () => {
                if (await copyText(data.helperPath)) flashNotice("已复制 CLI 二进制路径");
              }}
            />

            <div className="wb-card-footer">
              <button type="button" className="wb-link-btn blue" onClick={() => setCliModalOpen(true)}>
                CLI 使用示例 <WbIcon name="chevronRight" size={13} />
              </button>
            </div>
          </article>

          {/* Card 3: Security & Extensions */}
          <article className="wb-card">
            <div className="wb-card-top">
              <div className="wb-card-title-row">
                <span className="wb-tile blue"><WbIcon name="shield" size={17} /></span>
                <h3>安全与扩展</h3>
              </div>
              <span className="wb-mini-pill">{auditEvents.length} 条记录</span>
            </div>

            <p className="wb-card-desc">
              内置跨站校验、Idempotency-Key 幂等回执、受限 Webhook 回调及脱敏调用审计日志。
            </p>

            <CopyableInput
              label="OpenAPI 3.1 端点"
              value={`${data.baseUrl}/api/openapi.json`}
              onCopy={async () => {
                if (await copyText(`${data.baseUrl}/api/openapi.json`)) flashNotice("已复制 OpenAPI 端点");
              }}
            />

            <div className="wb-summary-points">
              <span>· Origin / Host / Sec-Fetch-Site 校验</span>
              <span>· 凭证与代理密码强制脱敏记录</span>
            </div>

            <div className="wb-card-footer">
              <button type="button" className="wb-link-btn blue" onClick={() => setWebhookModalOpen(true)}>
                Webhook 回调订阅 <WbIcon name="chevronRight" size={13} />
              </button>
              <button type="button" className="wb-link-btn blue" onClick={() => setAuditModalOpen(true)}>
                脱敏审计日志 <WbIcon name="chevronRight" size={13} />
              </button>
            </div>
          </article>
        </section>

        {/* Docs Modal */}
        {docsModalOpen && (
          <WbModal
            title="API 接口文档与 Quickstart"
            subtitle={`OpenAPI 3.1：${data.baseUrl}/api/openapi.json · /llms.txt`}
            wide
            onClose={() => setDocsModalOpen(false)}
          >
            <div className="wb-modal-actions-top" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
              <div className="devhub-tabs">
                <button type="button" className={`devhub-tab${docTab === "curl" ? " active" : ""}`} onClick={() => setDocTab("curl")}>cURL</button>
                <button type="button" className={`devhub-tab${docTab === "node" ? " active" : ""}`} onClick={() => setDocTab("node")}>Node.js</button>
                <button type="button" className={`devhub-tab${docTab === "python" ? " active" : ""}`} onClick={() => setDocTab("python")}>Python</button>
                <button type="button" className={`devhub-tab${docTab === "llms" ? " active" : ""}`} onClick={() => setDocTab("llms")}>llms-full.txt</button>
                <button type="button" className={`devhub-tab${docTab === "openapi" ? " active" : ""}`} onClick={() => setDocTab("openapi")}>OpenAPI 3.1</button>
              </div>
              <button
                type="button"
                className="wb-btn-blue sm"
                onClick={async () => {
                  if (await copyText(docContent)) flashNotice("已复制当前文档内容");
                }}
              >
                <WbIcon name="copy" size={14} /> 复制当前内容
              </button>
            </div>
            <pre className="devhub-pre" style={{ maxHeight: 420 }}>{docContent}</pre>
          </WbModal>
        )}

        {/* Rate Limit Modal */}
        {rateModalOpen && (
          <WbModal
            title="Local API 分桶限流配额"
            subtitle="不同操作类型按独立令牌桶限流，避免异常脚本阻塞主进程。"
            onClose={() => setRateModalOpen(false)}
          >
            <div className="devhub-buckets" style={{ gridTemplateColumns: "repeat(2, minmax(0, 1fr))" }}>
              {data.rateLimits.map((b) => (
                <div key={b.bucket} className="devhub-bucket-pill">
                  <span className="mono">{b.bucket}</span>
                  <span>{b.label}</span>
                  <b>{b.limit} 次 / {Math.round(b.windowMs / 1000)}s</b>
                </div>
              ))}
            </div>
          </WbModal>
        )}

        {/* CLI Examples Modal */}
        {cliModalOpen && (
          <WbModal
            title="mlionix-cli 使用示例"
            subtitle={`当前版本 v${data.version} · 二进制：${data.helperPath}`}
            wide
            onClose={() => setCliModalOpen(false)}
          >
            <div className="wb-modal-actions-top">
              <button
                type="button"
                className="wb-btn-blue sm"
                onClick={async () => {
                  if (await copyText(cliExamples)) flashNotice("已复制 CLI 示例");
                }}
              >
                <WbIcon name="copy" size={14} /> 复制全部示例
              </button>
            </div>
            <pre className="devhub-pre">{cliExamples}</pre>
          </WbModal>
        )}

        {/* Webhook Modal */}
        {webhookModalOpen && (
          <WbModal
            title="Webhook 回调订阅"
            subtitle="配置受限的本地事件回调端点与签名策略。"
            wide
            onClose={() => setWebhookModalOpen(false)}
          >
            <WebhookCard onMutated={() => void refreshAudit()} />
          </WbModal>
        )}

        {/* Audit Modal */}
        {auditModalOpen && (
          <WbModal
            title="Local API / MCP / CLI 脱敏审计日志"
            subtitle="追加式记录每一次调用来源、操作动作、状态与错误码。"
            wide
            onClose={() => setAuditModalOpen(false)}
          >
            <div className="devhub-actions-row" style={{ marginBottom: 10, justifyContent: "space-between", width: "100%" }}>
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
              <div className="devhub-actions-row">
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
                  导出 CSV
                </a>
              </div>
            </div>
            <AuditTable
              events={
                auditRangeHours > 0
                  ? auditEvents.filter((ev) => ev.createdAt >= Date.now() - auditRangeHours * 3600_000)
                  : auditEvents
              }
            />
          </WbModal>
        )}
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
