import { useState } from "react";
import type { AgentBatchItem, AgentBatchRun } from "../api.ts";

interface AgentBatchCardProps {
  batch: AgentBatchRun;
  busy?: boolean;
  defaultCollapsed?: boolean;
  onPause: () => void;
  onResume: () => void;
  onCancel: () => void;
  onRetryFailed: () => void;
  onInspectProfile: (profileId: string) => void;
  onRaiseProfile: (profileId: string) => void;
}

function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return "0s";
  if (ms < 1000) return `${ms}ms`;
  const sec = ms / 1000;
  if (sec < 60) return `${sec.toFixed(1)}s`;
  const min = Math.floor(sec / 60);
  const rem = Math.floor(sec % 60);
  return `${min}m${rem}s`;
}

function itemLabel(item: AgentBatchItem): string {
  const no = item.profileNo?.trim() ?? "";
  const name = item.profileName?.trim() ?? "";
  if (no && name && no !== name) return `#${no} ${name}`;
  if (no) return `#${no}`;
  if (name) return name;
  return item.profileId.slice(0, 8);
}

const ITEM_STATUS_LABELS: Record<AgentBatchItem["status"], string> = {
  queued: "排队",
  running: "运行中",
  succeeded: "成功",
  needs_human: "待人工",
  failed: "失败",
  cancelled: "已取消",
};

const BATCH_STATUS_LABELS: Record<AgentBatchRun["status"], string> = {
  running: "并发执行中",
  paused: "已暂停",
  completed: "已完成",
  cancelled: "已中止",
};

export function AgentBatchCard({
  batch,
  busy = false,
  defaultCollapsed = false,
  onPause,
  onResume,
  onCancel,
  onRetryFailed,
  onInspectProfile,
  onRaiseProfile,
}: AgentBatchCardProps) {
  const [expandedIds, setExpandedIds] = useState<Record<string, boolean>>({});
  const [collapsed, setCollapsed] = useState(Boolean(defaultCollapsed));

  const total = batch.items.length;
  let succeeded = 0;
  let running = 0;
  let needsHuman = 0;
  let failed = 0;
  let cancelled = 0;
  let queued = 0;

  for (const item of batch.items) {
    if (item.status === "succeeded") succeeded++;
    else if (item.status === "running") running++;
    else if (item.status === "needs_human") needsHuman++;
    else if (item.status === "failed") failed++;
    else if (item.status === "cancelled") cancelled++;
    else queued++;
  }

  const pct = (count: number) => (total > 0 ? `${(count / total) * 100}%` : "0%");
  const isActive = batch.status === "running" || batch.status === "paused";
  const retryableCount = failed + cancelled;

  const toggleItem = (profileId: string) => {
    setExpandedIds((prev) => ({ ...prev, [profileId]: !prev[profileId] }));
  };

  return (
    <section className={`agent-batch-card is-${batch.status}`} aria-label="多 Agent 并发任务总控卡片">
      <header className="agent-batch-head">
        <div className="agent-batch-title-row">
          <span className={`agent-batch-dot is-${batch.status}`} aria-hidden="true" />
          <strong className="agent-batch-title">多 Agent 并发任务</strong>
          <span className="agent-batch-threads" title="最大并发 Worker 线程数">
            ⚡ {batch.concurrency} 线程
          </span>
          <span className={`agent-batch-status is-${batch.status}`}>
            {BATCH_STATUS_LABELS[batch.status]}
          </span>
          {!batch.keepOpenAfterDone && (
            <span className="agent-batch-flag" title="每个环境执行完毕后自动关闭释放内存">
              完结自动关窗
            </span>
          )}
        </div>
        <div className="agent-batch-actions">
          {batch.status === "running" && (
            <button type="button" className="agent-batch-btn" disabled={busy} onClick={onPause}>
              暂停
            </button>
          )}
          {batch.status === "paused" && (
            <button type="button" className="agent-batch-btn is-primary" disabled={busy} onClick={onResume}>
              继续
            </button>
          )}
          {isActive && (
            <button type="button" className="agent-batch-btn is-danger" disabled={busy} onClick={onCancel}>
              中止
            </button>
          )}
          {!isActive && retryableCount > 0 && (
            <button type="button" className="agent-batch-btn is-primary" disabled={busy} onClick={onRetryFailed}>
              重试失败项 ({retryableCount})
            </button>
          )}
          <button
            type="button"
            className="agent-batch-btn is-ghost"
            onClick={() => setCollapsed((v) => !v)}
          >
            {collapsed ? "展开" : "收起"}
          </button>
        </div>
      </header>

      <div className="agent-batch-progress" role="progressbar" aria-valuemin={0} aria-valuemax={total} aria-valuenow={succeeded + needsHuman + failed}>
        {succeeded > 0 && <span className="seg-ok" style={{ width: pct(succeeded) }} />}
        {running > 0 && <span className="seg-run" style={{ width: pct(running) }} />}
        {needsHuman > 0 && <span className="seg-human" style={{ width: pct(needsHuman) }} />}
        {failed > 0 && <span className="seg-fail" style={{ width: pct(failed) }} />}
        {cancelled > 0 && <span className="seg-cancel" style={{ width: pct(cancelled) }} />}
      </div>

      <div className="agent-batch-counts">
        <span className="cnt-total">总计 {total}</span>
        {succeeded > 0 && <span className="cnt-ok">成功 {succeeded}</span>}
        {running > 0 && <span className="cnt-run">运行中 {running}</span>}
        {needsHuman > 0 && <span className="cnt-human">待人工 {needsHuman}</span>}
        {failed > 0 && <span className="cnt-fail">失败 {failed}</span>}
        {queued > 0 && <span className="cnt-queued">排队 {queued}</span>}
        {cancelled > 0 && <span className="cnt-cancel">已取消 {cancelled}</span>}
      </div>

      {!collapsed && (
        <div className="agent-batch-items">
          {batch.items.map((item) => {
            const expanded = Boolean(expandedIds[item.profileId]);
            const canViewLive = item.status === "running" || item.status === "needs_human";
            const detailText = item.status === "running"
              ? item.currentStep || "执行中…"
              : item.status === "failed"
                ? item.error || "执行失败"
                : item.summary || (item.status === "queued" ? "等待分配 Worker 槽位…" : "");
            return (
              <div key={item.profileId} className={`agent-batch-item is-${item.status}`}>
                <div className="agent-batch-item-row">
                  <button
                    type="button"
                    className="agent-batch-item-main"
                    onClick={() => toggleItem(item.profileId)}
                    title="点击展开/收起工具执行明细"
                  >
                    <span className={`agent-batch-pill is-${item.status}`}>
                      {ITEM_STATUS_LABELS[item.status]}
                    </span>
                    <span className="agent-batch-name">{itemLabel(item)}</span>
                    {item.attempt > 1 && (
                      <span className="agent-batch-attempt">重试 {item.attempt}/{item.maxAttempts}</span>
                    )}
                    <span className="agent-batch-desc">{detailText}</span>
                    {item.durationMs !== undefined && item.durationMs > 0 && (
                      <span className="agent-batch-dur">{formatDuration(item.durationMs)}</span>
                    )}
                    <span className="agent-batch-chev" aria-hidden="true">{expanded ? "▾" : "▸"}</span>
                  </button>
                  {canViewLive && (
                    <div className="agent-batch-item-ops">
                      <button
                        type="button"
                        className="agent-batch-op"
                        onClick={() => onInspectProfile(item.profileId)}
                      >
                        看画面
                      </button>
                      <button
                        type="button"
                        className={`agent-batch-op${item.status === "needs_human" ? " is-urgent" : ""}`}
                        onClick={() => onRaiseProfile(item.profileId)}
                      >
                        前台接管
                      </button>
                    </div>
                  )}
                </div>
                {expanded && (
                  <div className="agent-batch-steps">
                    {item.steps.length === 0 ? (
                      <div className="agent-batch-steps-empty">暂无工具调用记录</div>
                    ) : (
                      item.steps.map((s, idx) => (
                        <div key={idx} className={`agent-batch-step${s.ok ? "" : " is-err"}`}>
                          <span className="agent-batch-step-dot" aria-hidden="true">{s.ok ? "✓" : "×"}</span>
                          <code className="agent-batch-step-tool">{s.tool}</code>
                          <span className="agent-batch-step-sum">{s.summary}</span>
                          <span className="agent-batch-step-ms">{formatDuration(s.durationMs)}</span>
                        </div>
                      ))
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
