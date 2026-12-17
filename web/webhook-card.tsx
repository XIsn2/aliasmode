import { useCallback, useEffect, useState } from "react";
import {
  createDevWebhook,
  deleteDevWebhook,
  fetchDevWebhooks,
  testDevWebhook,
  updateDevWebhookAllowlist,
  type UiWebhookEventType,
  type UiWebhookView,
} from "./api.ts";

const EVENT_OPTIONS: ReadonlyArray<{ id: UiWebhookEventType; label: string }> = [
  { id: "plan.completed", label: "定时计划完成" },
  { id: "plan.failed", label: "定时计划失败" },
  { id: "sync.error", label: "同步器异常" },
];

export function WebhookCard({ onMutated }: { onMutated?: () => void }) {
  const [webhooks, setWebhooks] = useState<UiWebhookView[]>([]);
  const [allowlistText, setAllowlistText] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [name, setName] = useState("");
  const [url, setUrl] = useState("http://127.0.0.1:8787/hook");
  const [secret, setSecret] = useState("");
  const [events, setEvents] = useState<UiWebhookEventType[]>(["plan.completed", "plan.failed", "sync.error"]);

  const flash = (msg: string) => {
    setNotice(msg);
    window.setTimeout(() => setNotice((prev) => (prev === msg ? "" : prev)), 3000);
  };

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const res = await fetchDevWebhooks();
      setWebhooks(res.webhooks ?? []);
      setAllowlistText((res.allowlist ?? []).join(", "));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const handleSaveAllowlist = async () => {
    setBusy(true);
    setError("");
    try {
      const domains = allowlistText.split(/[,\n\s]+/).map((s) => s.trim()).filter(Boolean);
      const res = await updateDevWebhookAllowlist(domains);
      setAllowlistText(res.allowlist.join(", "));
      flash(`域名白名单已保存（共 ${res.allowlist.length} 项）`);
      onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await createDevWebhook({ name: name.trim(), url: url.trim(), events, secret: secret.trim() || undefined });
      setName("");
      setSecret("");
      setFormOpen(false);
      flash("已添加受限 Webhook");
      await load();
      onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleTest = async (wh: UiWebhookView) => {
    setBusy(true);
    setError("");
    try {
      const res = await testDevWebhook(wh.id);
      if (res.result.ok) {
        flash(`「${wh.name}」测试推送成功（HTTP ${res.result.statusCode} · ${res.result.latencyMs}ms）`);
      } else {
        setError(`「${wh.name}」测试推送失败：${res.result.error ?? "未知错误"}`);
      }
      await load();
      onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async (wh: UiWebhookView) => {
    setBusy(true);
    setError("");
    try {
      await deleteDevWebhook(wh.id);
      setWebhooks((prev) => prev.filter((item) => item.id !== wh.id));
      flash(`已删除 Webhook「${wh.name}」`);
      onMutated?.();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="devhub-card">
      <div className="devhub-card-head">
        <div>
          <h3>受限 Webhook 回调（防 SSRF 白名单）</h3>
          <p>定时计划完成/失败或同步器异常时自动推送脱敏通知；默认仅允许 127.0.0.1 / localhost 或下方显式 HTTPS 白名单域名，严禁携带密码与 Cookie。</p>
        </div>
        <button type="button" className="btn xs primary" onClick={() => setFormOpen((o) => !o)}>
          {formOpen ? "收起表单" : "+ 新增 Webhook"}
        </button>
      </div>

      {error && <div className="devhub-banner error">{error}</div>}
      {notice && <div className="devhub-banner ok">{notice}</div>}

      <div className="devhub-kv-row">
        <span className="devhub-k">外网 HTTPS 白名单域名</span>
        <input
          type="text"
          className="input"
          style={{ flex: 1, minWidth: 220 }}
          placeholder="例如：open.feishu.cn, oapi.dingtalk.com, *.example.com"
          value={allowlistText}
          onChange={(e) => setAllowlistText(e.target.value)}
        />
        <button type="button" className="btn xs" disabled={busy} onClick={() => void handleSaveAllowlist()}>
          保存白名单
        </button>
      </div>

      {formOpen && (
        <form className="devhub-mcp-form" onSubmit={(e) => void handleCreate(e)}>
          <div className="devhub-mcp-form-grid">
            <label>
              <span>名称 *</span>
              <input type="text" required placeholder="例如：本地日志接收器 / 飞书机器人" value={name} onChange={(e) => setName(e.target.value)} />
            </label>
            <label>
              <span>回调 URL *</span>
              <input type="url" required placeholder="http://127.0.0.1:8787/hook 或白名单 https://" value={url} onChange={(e) => setUrl(e.target.value)} />
            </label>
            <label>
              <span>HMAC 签名密钥（可选）</span>
              <input type="password" placeholder="用于 X-MlioNix-Signature 验签" value={secret} onChange={(e) => setSecret(e.target.value)} />
            </label>
          </div>
          <div className="devhub-mcp-form-foot">
            <div className="devhub-actions-row">
              {EVENT_OPTIONS.map((ev) => (
                <label key={ev.id} className="devhub-check-inline">
                  <input
                    type="checkbox"
                    checked={events.includes(ev.id)}
                    onChange={(e) => {
                      setEvents((prev) =>
                        e.target.checked ? [...new Set([...prev, ev.id])] : prev.filter((x) => x !== ev.id),
                      );
                    }}
                  />
                  <span>{ev.label}</span>
                </label>
              ))}
            </div>
            <button type="submit" className="btn xs primary" disabled={busy}>确认添加</button>
          </div>
        </form>
      )}

      {loading ? (
        <div className="devhub-empty">正在加载 Webhook 列表…</div>
      ) : webhooks.length === 0 ? (
        <div className="devhub-empty">暂无 Webhook 回调。点击右上角「+ 新增 Webhook」即可接入本地脚本或白名单机器人。</div>
      ) : (
        <div className="devhub-mcp-list">
          {webhooks.map((wh) => (
            <div key={wh.id} className="devhub-mcp-item">
              <div className="devhub-mcp-item-top">
                <div className="devhub-mcp-item-meta">
                  <strong>{wh.name}</strong>
                  {wh.hasSecret && <span className="devhub-pill">HMAC</span>}
                  {wh.lastStatus && (
                    <span className={`devhub-pill ${wh.lastStatus === "ok" ? "ok" : "warn"}`}>
                      {wh.lastStatus === "ok" ? `最近成功 (${wh.lastCode ?? 200})` : `最近失败`}
                    </span>
                  )}
                </div>
                <div className="devhub-actions-row">
                  <button type="button" className="btn xs" disabled={busy} onClick={() => void handleTest(wh)}>发送测试</button>
                  <button type="button" className="btn xs" disabled={busy} onClick={() => void handleDelete(wh)}>删除</button>
                </div>
              </div>
              <div className="devhub-mcp-item-sub">
                <code>{wh.url}</code>
                <span className="devhub-muted"> · 订阅：{wh.events.join(", ")}</span>
              </div>
              {wh.lastError && <div className="devhub-mcp-err">最近错误：{wh.lastError}</div>}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
