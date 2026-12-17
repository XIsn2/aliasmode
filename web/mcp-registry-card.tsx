import { useCallback, useEffect, useState } from "react";
import { useTranslation } from "./i18n.tsx";
import {
  createExternalMcpServer,
  deleteExternalMcpServer,
  exportExternalMcpServers,
  fetchExternalMcpServers,
  importExternalMcpServers,
  restartExternalMcpServer,
  startExternalMcpServer,
  stopExternalMcpServer,
  updateExternalMcpServer,
  validateExternalMcpServer,
  type UiExternalMcpInput,
  type UiExternalMcpServer,
  type UiMcpTransport,
  type UiMcpValidationResult,
} from "./api.ts";

function parseKvLines(text: string): Record<string, string> | undefined {
  const out: Record<string, string> = {};
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const k = line.slice(0, eq).trim();
    const v = line.slice(eq + 1).trim();
    if (k) out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function formatKvLines(map?: Record<string, string>): string {
  if (!map) return "";
  return Object.entries(map)
    .map(([k, v]) => `${k}=${v}`)
    .join("\n");
}

function parseArgsLine(text: string): string[] | undefined {
  const parts = text
    .split(/\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : undefined;
}

interface FormState {
  id?: string;
  name: string;
  transport: UiMcpTransport;
  enabled: boolean;
  command: string;
  argsText: string;
  url: string;
  envText: string;
  headersText: string;
  notes: string;
}

const EMPTY_FORM: FormState = {
  name: "",
  transport: "stdio",
  enabled: true,
  command: "",
  argsText: "",
  url: "",
  envText: "",
  headersText: "",
  notes: "",
};

export function McpRegistryCard({ onMutated }: { onMutated?: () => void }) {
  const { t } = useTranslation();
  const [servers, setServers] = useState<UiExternalMcpServer[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [expandedToolsId, setExpandedToolsId] = useState<string | null>(null);
  const [validationMap, setValidationMap] = useState<Record<string, UiMcpValidationResult>>({});
  const [ioMode, setIoMode] = useState<"none" | "import" | "export">("none");
  const [ioText, setIoText] = useState("");

  const flash = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((prev) => (prev === msg ? "" : prev)), 3000);
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetchExternalMcpServers();
      setServers(res.servers ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const openCreate = () => {
    setForm(EMPTY_FORM);
    setFormOpen(true);
    setIoMode("none");
  };

  const openEdit = (srv: UiExternalMcpServer) => {
    setForm({
      id: srv.id,
      name: srv.name,
      transport: srv.transport,
      enabled: srv.enabled,
      command: srv.command ?? "",
      argsText: (srv.args ?? []).join(" "),
      url: srv.url ?? "",
      envText: formatKvLines(srv.env),
      headersText: formatKvLines(srv.headers),
      notes: srv.notes ?? "",
    });
    setFormOpen(true);
    setIoMode("none");
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setBusyId("form");
    try {
      const payload: UiExternalMcpInput = {
        name: form.name.trim(),
        transport: form.transport,
        enabled: form.enabled,
        command: form.transport === "stdio" ? form.command.trim() : undefined,
        args: form.transport === "stdio" ? parseArgsLine(form.argsText) : undefined,
        url: form.transport === "sse" ? form.url.trim() : undefined,
        env: parseKvLines(form.envText),
        headers: form.transport === "sse" ? parseKvLines(form.headersText) : undefined,
        notes: form.notes.trim() || undefined,
      };
      if (form.id) {
        await updateExternalMcpServer(form.id, payload);
        flash(`已更新 MCP 服务「${payload.name}」`);
      } else {
        await createExternalMcpServer(payload);
        flash(`已添加 MCP 服务「${payload.name}」`);
      }
      setFormOpen(false);
      setForm(EMPTY_FORM);
      await load();
      onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const runAction = async (id: string, action: "start" | "stop" | "restart" | "validate" | "delete", name: string) => {
    setError("");
    setBusyId(id);
    try {
      if (action === "start") {
        const res = await startExternalMcpServer(id);
        setServers((prev) => prev.map((s) => (s.id === id ? res.server : s)));
        flash(res.server.status === "running" ? `「${name}」已启动` : `「${name}」启动异常：${res.server.lastError ?? "未知错误"}`);
      } else if (action === "stop") {
        const res = await stopExternalMcpServer(id);
        setServers((prev) => prev.map((s) => (s.id === id ? res.server : s)));
        flash(`「${name}」已停止`);
      } else if (action === "restart") {
        const res = await restartExternalMcpServer(id);
        setServers((prev) => prev.map((s) => (s.id === id ? res.server : s)));
        flash(`「${name}」已重启`);
      } else if (action === "validate") {
        const res = await validateExternalMcpServer(id);
        setValidationMap((prev) => ({ ...prev, [id]: res.validation }));
        flash(res.validation.valid ? `「${name}」配置体检通过` : `「${name}」存在 ${res.validation.errors.length} 项配置错误`);
      } else if (action === "delete") {
        await deleteExternalMcpServer(id);
        setServers((prev) => prev.filter((s) => s.id !== id));
        flash(`已删除「${name}」`);
      }
      onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleOpenExport = async () => {
    setError("");
    try {
      const res = await exportExternalMcpServers();
      setIoText(JSON.stringify({ mcpServers: res.mcpServers }, null, 2));
      setIoMode("export");
      setFormOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  };

  const handleImport = async () => {
    setError("");
    setBusyId("import");
    try {
      const parsed = JSON.parse(ioText);
      const res = await importExternalMcpServers(parsed);
      setServers(res.servers);
      setIoMode("none");
      setIoText("");
      flash(`导入完成：新增 ${res.imported} 项，更新 ${res.updated} 项${res.errors.length ? `，失败 ${res.errors.length} 项` : ""}`);
      if (res.errors.length) setError(res.errors.join("；"));
      onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : "JSON 格式无效");
    } finally {
      setBusyId(null);
    }
  };

  const runningCount = servers.filter((s) => s.status === "running").length;

  return (
    <section className="devhub-card">
      <div className="devhub-card-head">
        <div>
          <h3>{t("External MCP Server Registry (stdio / SSE)")}</h3>
          <p>统一管理你接入的第三方 MCP 工具服务，支持启停、配置体检、工具发现与标准 mcpServers JSON 导入导出；敏感密钥自动打码并纳入审计。</p>
        </div>
        <div className="devhub-actions-row">
          <span className={`devhub-pill ${runningCount > 0 ? "ok" : ""}`}>
            {runningCount} / {servers.length} 运行中
          </span>
          <button type="button" className="btn xs" onClick={() => { setIoText('{\n  "mcpServers": {\n    "example": {\n      "command": "npx",\n      "args": ["-y", "@modelcontextprotocol/server-memory"]\n    }\n  }\n}'); setIoMode("import"); setFormOpen(false); }}>
            {t("Import JSON")}
          </button>
          <button type="button" className="btn xs" onClick={() => void handleOpenExport()}>
            {t("Export JSON")}
          </button>
          <button type="button" className="btn xs primary" onClick={openCreate}>
            {t("+ Add MCP")}
          </button>
        </div>
      </div>

      {error && <div className="devhub-banner error">{error}</div>}
      {notice && <div className="devhub-banner ok">{notice}</div>}

      {formOpen && (
        <form className="devhub-mcp-form" onSubmit={(e) => void handleSubmit(e)}>
          <div className="devhub-mcp-form-grid">
            <label>
              <span>服务名称 *</span>
              <input
                type="text"
                required
                placeholder="例如：filesystem / feishu / memory"
                value={form.name}
                onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))}
              />
            </label>
            <label>
              <span>传输模式</span>
              <select
                value={form.transport}
                onChange={(e) => setForm((f) => ({ ...f, transport: e.target.value as UiMcpTransport }))}
              >
                <option value="stdio">stdio（本地命令）</option>
                <option value="sse">SSE（远程 HTTP/HTTPS）</option>
              </select>
            </label>
            {form.transport === "stdio" ? (
              <>
                <label>
                  <span>启动命令（command）*</span>
                  <input
                    type="text"
                    required
                    placeholder="例如：npx / node / python"
                    value={form.command}
                    onChange={(e) => setForm((f) => ({ ...f, command: e.target.value }))}
                  />
                </label>
                <label>
                  <span>启动参数（args，空格分隔）</span>
                  <input
                    type="text"
                    placeholder="例如：-y @modelcontextprotocol/server-memory"
                    value={form.argsText}
                    onChange={(e) => setForm((f) => ({ ...f, argsText: e.target.value }))}
                  />
                </label>
              </>
            ) : (
              <>
                <label>
                  <span>SSE 服务地址（url）*</span>
                  <input
                    type="url"
                    required
                    placeholder="https://example.com/mcp/sse"
                    value={form.url}
                    onChange={(e) => setForm((f) => ({ ...f, url: e.target.value }))}
                  />
                </label>
                <label>
                  <span>请求头（每行 KEY=VALUE，自动脱敏）</span>
                  <textarea
                    rows={2}
                    placeholder="Authorization=Bearer xxx"
                    value={form.headersText}
                    onChange={(e) => setForm((f) => ({ ...f, headersText: e.target.value }))}
                  />
                </label>
              </>
            )}
            <label>
              <span>环境变量（每行 KEY=VALUE，密钥自动脱敏）</span>
              <textarea
                rows={2}
                placeholder="API_KEY=sk-..."
                value={form.envText}
                onChange={(e) => setForm((f) => ({ ...f, envText: e.target.value }))}
              />
            </label>
            <label>
              <span>备注说明</span>
              <input
                type="text"
                placeholder="可选，记录用途或接入说明"
                value={form.notes}
                onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
              />
            </label>
          </div>
          <div className="devhub-mcp-form-foot">
            <label className="devhub-check-inline">
              <input
                type="checkbox"
                checked={form.enabled}
                onChange={(e) => setForm((f) => ({ ...f, enabled: e.target.checked }))}
              />
              <span>启用该服务</span>
            </label>
            <div className="devhub-actions-row">
              <button type="button" className="btn xs" onClick={() => setFormOpen(false)}>取消</button>
              <button type="submit" className="btn xs primary" disabled={busyId === "form"}>
                {form.id ? "保存修改" : "确认添加"}
              </button>
            </div>
          </div>
        </form>
      )}

      {ioMode !== "none" && (
        <div className="devhub-mcp-io">
          <div className="devhub-card-head">
            <strong>{ioMode === "import" ? "导入标准 mcpServers JSON" : "导出配置（敏感密钥已自动打码）"}</strong>
            <div className="devhub-actions-row">
              {ioMode === "export" && (
                <button
                  type="button"
                  className="btn xs primary"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(ioText);
                      flash("已复制导出 JSON");
                    } catch {}
                  }}
                >
                  复制 JSON
                </button>
              )}
              {ioMode === "import" && (
                <button type="button" className="btn xs primary" disabled={busyId === "import"} onClick={() => void handleImport()}>
                  开始导入
                </button>
              )}
              <button type="button" className="btn xs" onClick={() => setIoMode("none")}>关闭</button>
            </div>
          </div>
          <textarea
            className="devhub-mcp-io-text"
            rows={7}
            readOnly={ioMode === "export"}
            value={ioText}
            onChange={(e) => setIoText(e.target.value)}
          />
        </div>
      )}

      {loading ? (
        <div className="devhub-empty">正在加载外部 MCP 注册表…</div>
      ) : servers.length === 0 ? (
        <div className="devhub-empty">尚未添加外部 MCP Server。点击右上角「+ 新增 MCP」或「导入 JSON」即可接入第三方工具。</div>
      ) : (
        <div className="devhub-mcp-list">
          {servers.map((srv) => {
            const val = validationMap[srv.id];
            const isBusy = busyId === srv.id;
            const statusLabel = srv.status === "running" ? "运行中" : srv.status === "error" ? "异常" : "已停止";
            const statusClass = srv.status === "running" ? "ok" : srv.status === "error" ? "warn" : "";
            return (
              <div key={srv.id} className={`devhub-mcp-item${!srv.enabled ? " disabled" : ""}`}>
                <div className="devhub-mcp-item-top">
                  <div className="devhub-mcp-item-meta">
                    <strong>{srv.name}</strong>
                    <span className="devhub-pill">{srv.transport.toUpperCase()}</span>
                    <span className={`devhub-pill ${statusClass}`}>{statusLabel}</span>
                    {!srv.enabled && <span className="devhub-pill">已禁用</span>}
                    {srv.pid && <span className="devhub-muted">PID {srv.pid}</span>}
                  </div>
                  <div className="devhub-actions-row">
                    {srv.status === "running" ? (
                      <>
                        <button type="button" className="btn xs" disabled={isBusy} onClick={() => void runAction(srv.id, "restart", srv.name)}>{t("Restart")}</button>
                        <button type="button" className="btn xs" disabled={isBusy} onClick={() => void runAction(srv.id, "stop", srv.name)}>{t("Stop")}</button>
                      </>
                    ) : (
                      <button type="button" className="btn xs primary" disabled={isBusy || !srv.enabled} onClick={() => void runAction(srv.id, "start", srv.name)}>启动</button>
                    )}
                    <button type="button" className="btn xs" disabled={isBusy} onClick={() => void runAction(srv.id, "validate", srv.name)}>{t("Validate")}</button>
                    <button
                      type="button"
                      className="btn xs"
                      onClick={() => setExpandedToolsId((prev) => (prev === srv.id ? null : srv.id))}
                    >
                      工具 ({srv.tools.length})
                    </button>
                    <button type="button" className="btn xs" disabled={isBusy} onClick={() => openEdit(srv)}>编辑</button>
                    <button type="button" className="btn xs" disabled={isBusy} onClick={() => void runAction(srv.id, "delete", srv.name)}>删除</button>
                  </div>
                </div>
                <div className="devhub-mcp-item-sub">
                  <code>
                    {srv.transport === "stdio"
                      ? `${srv.command ?? ""} ${(srv.args ?? []).join(" ")}`.trim()
                      : srv.url ?? ""}
                  </code>
                  {srv.notes && <span className="devhub-muted"> · {srv.notes}</span>}
                </div>
                {srv.lastError && <div className="devhub-mcp-err">最近错误：{srv.lastError}</div>}
                {val && (
                  <div className={`devhub-mcp-val ${val.valid ? "ok" : "err"}`}>
                    {val.valid ? "配置体检通过" : `校验失败：${val.errors.join("；")}`}
                    {val.warnings.length > 0 && `（提醒：${val.warnings.join("；")}）`}
                  </div>
                )}
                {expandedToolsId === srv.id && (
                  <div className="devhub-mcp-tools">
                    {srv.tools.length === 0 ? (
                      <span className="devhub-muted">暂未发现工具（请先启动服务，或确认该 MCP Server 响应标准 tools/list）。</span>
                    ) : (
                      <div className="devhub-chip-list">
                        {srv.tools.map((t) => (
                          <span key={t.name} title={t.description ?? ""}>{t.name}</span>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}
