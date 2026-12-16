import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "./i18n.tsx";
import {
  createScheduledPlan,
  deleteScheduledPlan,
  fetchProfiles,
  fetchScheduledPlanRuns,
  fetchScheduledPlans,
  pauseScheduledPlan,
  resumeScheduledPlan,
  runScheduledPlanNow,
  updateScheduledPlan,
  type ScheduledPlan,
  type ScheduledPlanExecutionMode,
  type ScheduledPlanFrequency,
  type ScheduledPlanInput,
  type ScheduledPlanMissedPolicy,
  type ScheduledPlanRun,
  type ScheduledPlanSchedule,
  type ScheduledPlanTargetEnv,
  type UiProfile,
} from "./api.ts";

const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const FREQ_OPTIONS: Array<{ value: ScheduledPlanFrequency; label: string }> = [
  { value: "hourly", label: "每小时" },
  { value: "daily", label: "每天" },
  { value: "weekly", label: "每周" },
  { value: "monthly", label: "每月" },
  { value: "yearly", label: "每年" },
  { value: "once", label: "仅一次" },
];

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, "0");
}

function formatTs(ms: number | null | undefined): string {
  if (!ms) return "—";
  try {
    const d = new Date(ms);
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  } catch {
    return "—";
  }
}

function formatScheduleSummary(s: ScheduledPlanSchedule): string {
  const hm = `${pad2(s.hour ?? 0)}:${pad2(s.minute)}`;
  switch (s.frequency) {
    case "hourly":
      return `每小时第 ${pad2(s.minute)} 分`;
    case "daily":
      return `每天 ${hm}`;
    case "weekly": {
      const days = (s.weekdays ?? []).map((d) => WEEKDAY_LABELS[d] ?? `周${d}`).join("、");
      return `每周 ${days || "未选"} ${hm}`;
    }
    case "monthly": {
      const days = (s.days ?? []).map((d) => `${d}日`).join("、");
      return `每月 ${days || "未选"} ${hm}`;
    }
    case "yearly":
      return `每年 ${s.month ?? 1}月${s.day ?? 1}日 ${hm}`;
    case "once":
      return `单次 ${s.year ?? 2026}-${pad2(s.month ?? 1)}-${pad2(s.day ?? 1)} ${hm}`;
  }
}

function mapFriendlyError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err ?? "");
  const code = typeof err === "object" && err !== null && "code" in err ? String((err as { code?: unknown }).code ?? "") : "";
  if (code === "SCHEDULED_PLAN_ALREADY_RUNNING" || raw.includes("already running")) {
    return "该计划正在执行中，请等待当前任务完成后再试。";
  }
  if (code === "SCHEDULED_PLAN_RUNTIME_UNAVAILABLE" || raw.includes("unavailable")) {
    return "智能体运行时当前不可用，请确认已配置可用模型后再试。";
  }
  if (code === "SCHEDULED_PLAN_NOT_FOUND" || raw.includes("not found")) {
    return "该定时计划不存在或已被删除，已刷新列表。";
  }
  if (raw.includes("must be in the future")) {
    return "单次执行时间必须晚于当前时间。";
  }
  if (raw.includes("at least one target")) {
    return "请至少选择一个本地浏览器环境。";
  }
  if (raw.includes("Instruction is required")) {
    return "请输入定时任务要执行的自然语言指令。";
  }
  if (raw.includes("name is required")) {
    return "请输入计划名称。";
  }
  return raw || "操作失败，请稍后重试。";
}

function statusBadgeLabel(plan: ScheduledPlan): { text: string; tone: string } {
  if (plan.isRunning) return { text: "执行中", tone: "running" };
  switch (plan.status) {
    case "active":
      return { text: "已开启", tone: "active" };
    case "paused":
      return { text: "已暂停", tone: "paused" };
    case "completed":
      return { text: "已完成", tone: "completed" };
    case "expired":
      return { text: "已过期", tone: "expired" };
  }
}

function runStatusLabel(status: ScheduledPlanRun["status"]): { text: string; tone: string } {
  switch (status) {
    case "running":
      return { text: "执行中", tone: "running" };
    case "completed":
      return { text: "成功", tone: "active" };
    case "failed":
      return { text: "失败", tone: "failed" };
    case "interrupted":
      return { text: "已中断", tone: "paused" };
  }
}

interface FormState {
  name: string;
  frequency: ScheduledPlanFrequency;
  minute: number;
  hour: number;
  weekdays: number[];
  days: number[];
  month: number;
  day: number;
  year: number;
  executionMode: ScheduledPlanExecutionMode;
  missedPolicy: ScheduledPlanMissedPolicy;
  targetIds: string[];
  instruction: string;
}

function defaultFormState(): FormState {
  const future = new Date(Date.now() + 3600_000);
  return {
    name: "",
    frequency: "daily",
    minute: 0,
    hour: 9,
    weekdays: [1, 2, 3, 4, 5],
    days: [1],
    month: future.getMonth() + 1,
    day: future.getDate(),
    year: future.getFullYear(),
    executionMode: "parallel",
    missedPolicy: "skip",
    targetIds: [],
    instruction: "",
  };
}

function formStateFromPlan(plan: ScheduledPlan): FormState {
  const future = new Date(Date.now() + 3600_000);
  return {
    name: plan.name,
    frequency: plan.schedule.frequency,
    minute: plan.schedule.minute ?? 0,
    hour: plan.schedule.hour ?? 9,
    weekdays: plan.schedule.weekdays?.length ? [...plan.schedule.weekdays] : [1, 2, 3, 4, 5],
    days: plan.schedule.days?.length ? [...plan.schedule.days] : [1],
    month: plan.schedule.month ?? future.getMonth() + 1,
    day: plan.schedule.day ?? future.getDate(),
    year: plan.schedule.year ?? future.getFullYear(),
    executionMode: plan.executionMode,
    missedPolicy: plan.missedPolicy,
    targetIds: plan.targetEnvironments.map((e) => e.envId),
    instruction: plan.instruction,
  };
}

export function ScheduledPlansPanel({
  onOpenConversation,
}: {
  onOpenConversation: (conversationId: string) => void;
}) {
  const { t } = useTranslation();
  const [plans, setPlans] = useState<ScheduledPlan[]>([]);
  const [profiles, setProfiles] = useState<UiProfile[]>([]);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [bannerError, setBannerError] = useState<string | null>(null);
  const [filter, setFilter] = useState<"all" | "active" | "paused" | "ended">("all");

  // Run history drawer per plan
  const [expandedPlanId, setExpandedPlanId] = useState<string | null>(null);
  const [runsByPlan, setRunsByPlan] = useState<Record<string, ScheduledPlanRun[]>>({});
  const [runsLoading, setRunsLoading] = useState(false);

  // Editor modal
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingPlan, setEditingPlan] = useState<ScheduledPlan | null>(null);
  const [form, setForm] = useState<FormState>(() => defaultFormState());
  const [profileSearch, setProfileSearch] = useState("");
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  // Delete confirmation modal
  const [deletingPlan, setDeletingPlan] = useState<ScheduledPlan | null>(null);

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [planList, roster] = await Promise.all([
        fetchScheduledPlans(),
        fetchProfiles().catch(() => ({ profiles: [] as UiProfile[] })),
      ]);
      setPlans(planList);
      setProfiles(roster.profiles ?? []);
      setBannerError(null);
    } catch (err) {
      setBannerError(mapFriendlyError(err));
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadAll();
    const timer = window.setInterval(() => void loadAll(true), 8_000);
    return () => window.clearInterval(timer);
  }, [loadAll]);

  const loadRuns = useCallback(async (planId: string) => {
    setRunsLoading(true);
    try {
      const runs = await fetchScheduledPlanRuns(planId, 30);
      setRunsByPlan((prev) => ({ ...prev, [planId]: runs }));
    } catch (err) {
      setBannerError(mapFriendlyError(err));
    } finally {
      setRunsLoading(false);
    }
  }, []);

  const filteredPlans = useMemo(() => {
    return plans.filter((p) => {
      if (filter === "active") return p.status === "active";
      if (filter === "paused") return p.status === "paused";
      if (filter === "ended") return p.status === "completed" || p.status === "expired";
      return true;
    });
  }, [plans, filter]);

  const filteredProfiles = useMemo(() => {
    const q = profileSearch.trim().toLowerCase();
    if (!q) return profiles;
    return profiles.filter((p) => {
      const hay = `${p.name} ${p.id} ${p.serial ?? ""}`.toLowerCase();
      return hay.includes(q);
    });
  }, [profiles, profileSearch]);

  const openCreate = () => {
    setEditingPlan(null);
    setForm(defaultFormState());
    setProfileSearch("");
    setFormError(null);
    setEditorOpen(true);
  };

  const openEdit = (plan: ScheduledPlan) => {
    setEditingPlan(plan);
    setForm(formStateFromPlan(plan));
    setProfileSearch("");
    setFormError(null);
    setEditorOpen(true);
  };

  const buildSchedule = (): ScheduledPlanSchedule => {
    switch (form.frequency) {
      case "hourly":
        return { frequency: "hourly", minute: form.minute };
      case "daily":
        return { frequency: "daily", hour: form.hour, minute: form.minute };
      case "weekly":
        return { frequency: "weekly", weekdays: form.weekdays, hour: form.hour, minute: form.minute };
      case "monthly":
        return { frequency: "monthly", days: form.days, hour: form.hour, minute: form.minute };
      case "yearly":
        return { frequency: "yearly", month: form.month, day: form.day, hour: form.hour, minute: form.minute };
      case "once":
        return {
          frequency: "once",
          year: form.year,
          month: form.month,
          day: form.day,
          hour: form.hour,
          minute: form.minute,
        };
    }
  };

  const handleSave = async (targetStatus?: "active" | "paused") => {
    setFormError(null);
    const name = form.name.trim();
    if (!name) {
      setFormError("请输入计划名称。");
      return;
    }
    if (name.length > 128) {
      setFormError("计划名称不能超过 128 个字符。");
      return;
    }
    if (!form.instruction.trim()) {
      setFormError("请输入定时任务要执行的指令内容。");
      return;
    }
    if (form.targetIds.length === 0) {
      setFormError("请至少选择一个本地浏览器环境。");
      return;
    }
    if (form.targetIds.length > 100) {
      setFormError("单个计划最多选择 100 个环境。");
      return;
    }

    const profileMap = new Map(profiles.map((p) => [p.id, p]));
    const targetEnvironments: ScheduledPlanTargetEnv[] = form.targetIds.map((envId) => {
      const p = profileMap.get(envId);
      const label = p ? (p.serial ? `#${p.serial} ${p.name}` : p.name) : envId;
      return {
        id: envId,
        label,
        environmentKind: "browser",
        envId,
        envName: p?.name ?? envId,
      };
    });

    const payload: ScheduledPlanInput = {
      name,
      schedule: buildSchedule(),
      executionMode: form.executionMode,
      missedPolicy: form.missedPolicy,
      targetEnvironments,
      instruction: form.instruction.trim(),
      ...(targetStatus ? { status: targetStatus } : {}),
    };

    setSaving(true);
    try {
      if (editingPlan) {
        await updateScheduledPlan(editingPlan.id, payload);
      } else {
        await createScheduledPlan(payload);
      }
      setEditorOpen(false);
      await loadAll(true);
    } catch (err) {
      setFormError(mapFriendlyError(err));
    } finally {
      setSaving(false);
    }
  };

  const handleTogglePause = async (plan: ScheduledPlan) => {
    setBusyId(plan.id);
    setBannerError(null);
    try {
      if (plan.status === "active") {
        await pauseScheduledPlan(plan.id);
      } else {
        await resumeScheduledPlan(plan.id);
      }
      await loadAll(true);
    } catch (err) {
      setBannerError(mapFriendlyError(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleRunNow = async (plan: ScheduledPlan) => {
    setBusyId(plan.id);
    setBannerError(null);
    try {
      await runScheduledPlanNow(plan.id);
      await loadAll(true);
      if (expandedPlanId === plan.id) {
        await loadRuns(plan.id);
      }
    } catch (err) {
      setBannerError(mapFriendlyError(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingPlan) return;
    const id = deletingPlan.id;
    setBusyId(id);
    setBannerError(null);
    try {
      await deleteScheduledPlan(id);
      setDeletingPlan(null);
      if (expandedPlanId === id) setExpandedPlanId(null);
      await loadAll(true);
    } catch (err) {
      setBannerError(mapFriendlyError(err));
    } finally {
      setBusyId(null);
    }
  };

  const toggleExpandRuns = (planId: string) => {
    if (expandedPlanId === planId) {
      setExpandedPlanId(null);
      return;
    }
    setExpandedPlanId(planId);
    void loadRuns(planId);
  };

  const toggleTarget = (id: string) => {
    setForm((prev) => {
      const exists = prev.targetIds.includes(id);
      return {
        ...prev,
        targetIds: exists ? prev.targetIds.filter((x) => x !== id) : [...prev.targetIds, id],
      };
    });
  };

  const toggleWeekday = (wd: number) => {
    setForm((prev) => {
      const exists = prev.weekdays.includes(wd);
      const next = exists ? prev.weekdays.filter((x) => x !== wd) : [...prev.weekdays, wd].sort((a, b) => a - b);
      return { ...prev, weekdays: next };
    });
  };

  const toggleMonthDay = (d: number) => {
    setForm((prev) => {
      const exists = prev.days.includes(d);
      const next = exists ? prev.days.filter((x) => x !== d) : [...prev.days, d].sort((a, b) => a - b);
      return { ...prev, days: next };
    });
  };

  return (
    <div className="sp-panel">
      <div className="sp-header">
        <div>
          <h2 className="sp-title">{t("Scheduled plans")}</h2>
          <p className="sp-subtitle">本地定时调度器 · 支持 6 种周期、每计划独立运行锁，删除计划后历史会话仍会保留。</p>
        </div>
        <div className="sp-header-actions">
          <button type="button" className="btn btn-sm" onClick={() => void loadAll()} disabled={loading}>
            刷新
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={openCreate}>
            + 新建计划
          </button>
        </div>
      </div>

      <div className="sp-filters" role="tablist">
        {(
          [
            ["all", `全部 (${plans.length})`],
            ["active", `已开启 (${plans.filter((p) => p.status === "active").length})`],
            ["paused", `已暂停 (${plans.filter((p) => p.status === "paused").length})`],
            ["ended", `已完成/过期 (${plans.filter((p) => p.status === "completed" || p.status === "expired").length})`],
          ] as const
        ).map(([key, label]) => (
          <button
            key={key}
            type="button"
            role="tab"
            aria-selected={filter === key}
            className={`sp-filter-pill${filter === key ? " active" : ""}`}
            onClick={() => setFilter(key)}
          >
            {label}
          </button>
        ))}
      </div>

      {bannerError && (
        <div className="sp-alert" role="alert">
          <span>{bannerError}</span>
          <button type="button" className="sp-alert-close" onClick={() => setBannerError(null)} aria-label="关闭">
            ×
          </button>
        </div>
      )}

      {loading ? (
        <div className="sp-empty">正在加载定时计划…</div>
      ) : filteredPlans.length === 0 ? (
        <div className="sp-empty">
          <p>暂无符合条件的定时计划</p>
          <button type="button" className="btn btn-primary btn-sm" onClick={openCreate}>
            创建第一个定时计划
          </button>
        </div>
      ) : (
        <div className="sp-list">
          {filteredPlans.map((plan) => {
            const badge = statusBadgeLabel(plan);
            const isExpanded = expandedPlanId === plan.id;
            const runs = runsByPlan[plan.id] ?? [];
            const isBusy = busyId === plan.id;
            return (
              <article key={plan.id} className="sp-card">
                <div className="sp-card-top">
                  <div className="sp-card-title-row">
                    <h3 className="sp-card-name">{plan.name}</h3>
                    <span className={`sp-badge sp-badge-${badge.tone}`}>{badge.text}</span>
                    <span className="sp-chip">{formatScheduleSummary(plan.schedule)}</span>
                    <span className="sp-chip">
                      {plan.executionMode === "parallel" ? "并行 (最多3并发)" : "串行"}
                    </span>
                    <span className="sp-chip">{plan.targetEnvironments.length} 个环境</span>
                    <span className="sp-chip">{plan.missedPolicy === "catch_up" ? "错过补跑" : "错过跳过"}</span>
                  </div>
                  <div className="sp-card-actions">
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={isBusy || !!plan.isRunning}
                      onClick={() => void handleRunNow(plan)}
                    >
                      {plan.isRunning ? "执行中…" : "立即执行"}
                    </button>
                    {plan.status === "active" || plan.status === "paused" ? (
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={isBusy}
                        onClick={() => void handleTogglePause(plan)}
                      >
                        {plan.status === "active" ? "暂停" : "开启"}
                      </button>
                    ) : null}
                    <button type="button" className="btn btn-sm" disabled={isBusy} onClick={() => openEdit(plan)}>
                      编辑
                    </button>
                    <button
                      type="button"
                      className={`btn btn-sm${isExpanded ? " active" : ""}`}
                      onClick={() => toggleExpandRuns(plan.id)}
                    >
                      {isExpanded ? "收起记录" : "执行记录"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm sp-btn-danger"
                      disabled={isBusy}
                      onClick={() => setDeletingPlan(plan)}
                    >
                      删除
                    </button>
                  </div>
                </div>

                <p className="sp-card-instruction">{plan.instruction}</p>

                <div className="sp-card-meta">
                  <span>下次执行：{formatTs(plan.nextRunAtMs)} ({plan.timezone})</span>
                  <span>上次执行：{formatTs(plan.lastRunAtMs)}</span>
                  {plan.lastErrorMessage ? (
                    <span className="sp-meta-err" title={plan.lastErrorCode}>
                      上次提示：{plan.lastErrorMessage}
                    </span>
                  ) : null}
                </div>

                {isExpanded && (
                  <div className="sp-runs-box">
                    <div className="sp-runs-head">
                      <span>最近执行记录</span>
                      <button type="button" className="sp-link-btn" onClick={() => void loadRuns(plan.id)}>
                        刷新记录
                      </button>
                    </div>
                    {runsLoading && runs.length === 0 ? (
                      <p className="sp-runs-empty">加载中…</p>
                    ) : runs.length === 0 ? (
                      <p className="sp-runs-empty">暂无执行记录</p>
                    ) : (
                      <ul className="sp-runs-list">
                        {runs.map((run) => {
                          const rBadge = runStatusLabel(run.status);
                          return (
                            <li key={run.runId} className="sp-run-row">
                              <span className={`sp-badge sp-badge-${rBadge.tone}`}>{rBadge.text}</span>
                              <span className="sp-run-trigger">
                                {run.triggerKind === "manual"
                                  ? "手动触发"
                                  : run.triggerKind === "catch_up"
                                    ? "错过补跑"
                                    : "定时触发"}
                              </span>
                              <span className="sp-run-time">{formatTs(run.startedAtMs)}</span>
                              {run.conversationIds.length > 0 ? (
                                <span className="sp-run-convs">
                                  {run.conversationIds.map((cid, idx) => (
                                    <button
                                      key={cid}
                                      type="button"
                                      className="sp-link-btn"
                                      onClick={() => onOpenConversation(cid)}
                                    >
                                      查看会话 #{idx + 1}
                                    </button>
                                  ))}
                                </span>
                              ) : null}
                              {run.errorMessage ? <span className="sp-meta-err">{run.errorMessage}</span> : null}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}

      {editorOpen && (
        <div className="sp-modal-backdrop" role="dialog" aria-modal="true" aria-label={editingPlan ? "编辑定时计划" : "新建定时计划"}>
          <div className="sp-modal">
            <div className="sp-modal-head">
              <h3>{editingPlan ? "编辑定时计划" : "新建定时计划"}</h3>
              <button type="button" className="sp-alert-close" onClick={() => setEditorOpen(false)} aria-label="关闭">
                ×
              </button>
            </div>

            <div className="sp-modal-body">
              {formError && <div className="sp-alert">{formError}</div>}

              <label className="sp-field">
                <span className="sp-label">计划名称 ({form.name.length}/128)</span>
                <input
                  type="text"
                  maxLength={128}
                  value={form.name}
                  placeholder="例如：每日早间店铺巡检"
                  onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                />
              </label>

              <div className="sp-field">
                <span className="sp-label">执行周期</span>
                <div className="sp-freq-tabs">
                  {FREQ_OPTIONS.map((opt) => (
                    <button
                      key={opt.value}
                      type="button"
                      className={`sp-freq-btn${form.frequency === opt.value ? " active" : ""}`}
                      onClick={() => setForm((prev) => ({ ...prev, frequency: opt.value }))}
                    >
                      {opt.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="sp-schedule-grid">
                {form.frequency === "once" && (
                  <>
                    <label className="sp-field">
                      <span className="sp-label">年份</span>
                      <input
                        type="number"
                        min={2024}
                        max={2100}
                        value={form.year}
                        onChange={(e) => setForm((prev) => ({ ...prev, year: Number(e.target.value) || 2026 }))}
                      />
                    </label>
                    <label className="sp-field">
                      <span className="sp-label">月份 (1-12)</span>
                      <input
                        type="number"
                        min={1}
                        max={12}
                        value={form.month}
                        onChange={(e) => setForm((prev) => ({ ...prev, month: Number(e.target.value) || 1 }))}
                      />
                    </label>
                    <label className="sp-field">
                      <span className="sp-label">日期 (1-31)</span>
                      <input
                        type="number"
                        min={1}
                        max={31}
                        value={form.day}
                        onChange={(e) => setForm((prev) => ({ ...prev, day: Number(e.target.value) || 1 }))}
                      />
                    </label>
                  </>
                )}

                {form.frequency === "yearly" && (
                  <>
                    <label className="sp-field">
                      <span className="sp-label">月份 (1-12)</span>
                      <input
                        type="number"
                        min={1}
                        max={12}
                        value={form.month}
                        onChange={(e) => setForm((prev) => ({ ...prev, month: Number(e.target.value) || 1 }))}
                      />
                    </label>
                    <label className="sp-field">
                      <span className="sp-label">日期 (1-31)</span>
                      <input
                        type="number"
                        min={1}
                        max={31}
                        value={form.day}
                        onChange={(e) => setForm((prev) => ({ ...prev, day: Number(e.target.value) || 1 }))}
                      />
                    </label>
                  </>
                )}

                {form.frequency !== "hourly" && (
                  <label className="sp-field">
                    <span className="sp-label">小时 (0-23)</span>
                    <input
                      type="number"
                      min={0}
                      max={23}
                      value={form.hour}
                      onChange={(e) => setForm((prev) => ({ ...prev, hour: Math.min(23, Math.max(0, Number(e.target.value) || 0)) }))}
                    />
                  </label>
                )}

                <label className="sp-field">
                  <span className="sp-label">分钟 (0-59)</span>
                  <input
                    type="number"
                    min={0}
                    max={59}
                    value={form.minute}
                    onChange={(e) => setForm((prev) => ({ ...prev, minute: Math.min(59, Math.max(0, Number(e.target.value) || 0)) }))}
                  />
                </label>
              </div>

              {form.frequency === "weekly" && (
                <div className="sp-field">
                  <span className="sp-label">选择星期</span>
                  <div className="sp-day-chips">
                    {WEEKDAY_LABELS.map((label, idx) => (
                      <button
                        key={idx}
                        type="button"
                        className={`sp-day-chip${form.weekdays.includes(idx) ? " active" : ""}`}
                        onClick={() => toggleWeekday(idx)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {form.frequency === "monthly" && (
                <div className="sp-field">
                  <span className="sp-label">选择每月日期 (1-31)</span>
                  <div className="sp-day-chips sp-month-grid">
                    {Array.from({ length: 31 }, (_, i) => i + 1).map((d) => (
                      <button
                        key={d}
                        type="button"
                        className={`sp-day-chip${form.days.includes(d) ? " active" : ""}`}
                        onClick={() => toggleMonthDay(d)}
                      >
                        {d}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="sp-two-col">
                <label className="sp-field">
                  <span className="sp-label">多环境执行模式</span>
                  <select
                    value={form.executionMode}
                    onChange={(e) => setForm((prev) => ({ ...prev, executionMode: e.target.value as ScheduledPlanExecutionMode }))}
                  >
                    <option value="parallel">并行执行（最多 3 并发）</option>
                    <option value="serial">串行执行（逐个顺序）</option>
                  </select>
                </label>
                <label className="sp-field">
                  <span className="sp-label">错过触发策略（如电脑休眠）</span>
                  <select
                    value={form.missedPolicy}
                    onChange={(e) => setForm((prev) => ({ ...prev, missedPolicy: e.target.value as ScheduledPlanMissedPolicy }))}
                  >
                    <option value="skip">跳过本次，等待下一次</option>
                    <option value="catch_up">恢复后自动补跑一次</option>
                  </select>
                </label>
              </div>

              <div className="sp-field">
                <div className="sp-label-row">
                  <span className="sp-label">目标本地浏览器环境（已选 {form.targetIds.length}/100）</span>
                  <div className="sp-inline-links">
                    <button
                      type="button"
                      className="sp-link-btn"
                      onClick={() => setForm((prev) => ({ ...prev, targetIds: filteredProfiles.slice(0, 100).map((p) => p.id) }))}
                    >
                      全选当前
                    </button>
                    <button
                      type="button"
                      className="sp-link-btn"
                      onClick={() => setForm((prev) => ({ ...prev, targetIds: [] }))}
                    >
                      清空
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  placeholder="搜索环境名称或序号…"
                  value={profileSearch}
                  onChange={(e) => setProfileSearch(e.target.value)}
                />
                <div className="sp-profile-list">
                  {filteredProfiles.length === 0 ? (
                    <div className="sp-runs-empty">未找到本地浏览器环境</div>
                  ) : (
                    filteredProfiles.map((p) => {
                      const checked = form.targetIds.includes(p.id);
                      return (
                        <label key={p.id} className={`sp-profile-item${checked ? " checked" : ""}`}>
                          <input type="checkbox" checked={checked} onChange={() => toggleTarget(p.id)} />
                          <span className="sp-profile-no">{p.serial ? `#${p.serial}` : ""}</span>
                          <span className="sp-profile-name">{p.name}</span>
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              <label className="sp-field">
                <span className="sp-label">任务指令（发送给智能体执行）</span>
                <textarea
                  rows={4}
                  value={form.instruction}
                  placeholder="例如：打开目标浏览器环境，访问后台首页并检查未读消息数量，汇总报告给我。"
                  onChange={(e) => setForm((prev) => ({ ...prev, instruction: e.target.value }))}
                />
              </label>
            </div>

            <div className="sp-modal-foot">
              <button type="button" className="btn btn-sm" onClick={() => setEditorOpen(false)} disabled={saving}>
                取消
              </button>
              {editingPlan && editingPlan.status === "paused" ? (
                <>
                  <button type="button" className="btn btn-sm" onClick={() => void handleSave("paused")} disabled={saving}>
                    {saving ? "保存中…" : "仅保存"}
                  </button>
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void handleSave("active")}
                    disabled={saving}
                  >
                    {saving ? "保存中…" : "保存并开启"}
                  </button>
                </>
              ) : (
                <button type="button" className="btn btn-primary btn-sm" onClick={() => void handleSave()} disabled={saving}>
                  {saving ? "保存中…" : editingPlan ? "保存修改" : "创建并开启"}
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {deletingPlan && (
        <div className="sp-modal-backdrop" role="dialog" aria-modal="true" aria-label="确认删除定时计划">
          <div className="sp-modal sp-modal-sm">
            <div className="sp-modal-head">
              <h3>确认删除计划</h3>
              <button type="button" className="sp-alert-close" onClick={() => setDeletingPlan(null)} aria-label="关闭">
                ×
              </button>
            </div>
            <div className="sp-modal-body">
              <p className="sp-delete-title">确定要删除「{deletingPlan.name}」吗？</p>
              <p className="sp-delete-notice">删除后不再触发新任务，已经产生的会话仍会保留。</p>
            </div>
            <div className="sp-modal-foot">
              <button type="button" className="btn btn-sm" onClick={() => setDeletingPlan(null)}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-sm sp-btn-danger-solid"
                disabled={busyId === deletingPlan.id}
                onClick={() => void handleConfirmDelete()}
              >
                {busyId === deletingPlan.id ? "删除中…" : "确认删除"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
