import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "./i18n.tsx";
import {
  createScheduledPlan,
  deleteScheduledPlan,
  fetchMainProfiles,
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
import {
  compareProfilesNaturally,
  filterProfilesWithRange,
  getProfileDisplayNo,
} from "./profile-range.ts";
import {
  applyExcelSelection,
  createShiftSelectState,
  type ShiftSelectState,
} from "./shift-select.ts";

const WEEKDAY_LABELS = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"];
const FREQ_OPTIONS: Array<{ value: ScheduledPlanFrequency; label: string }> = [
  { value: "hourly", label: "每小时" },
  { value: "daily", label: "每天" },
  { value: "weekly", label: "每周" },
  { value: "monthly", label: "每月" },
  { value: "yearly", label: "每年" },
  { value: "once", label: "仅一次" },
];
const QUICK_TIMES: ReadonlyArray<{ hour: number; minute: number; label: string }> = [
  { hour: 9, minute: 0, label: "09:00" },
  { hour: 12, minute: 0, label: "12:00" },
  { hour: 18, minute: 0, label: "18:00" },
  { hour: 21, minute: 0, label: "21:00" },
];

interface PlanTemplate {
  id: string;
  label: string;
  badge: string;
  name: string;
  frequency: ScheduledPlanFrequency;
  hour: number;
  minute: number;
  instruction: string;
}

const PLAN_TEMPLATES: ReadonlyArray<PlanTemplate> = [
  {
    id: "morning-check",
    label: "每日早间巡检",
    badge: "每天 09:00",
    name: "每日早间巡检",
    frequency: "daily",
    hour: 9,
    minute: 0,
    instruction: "打开目标浏览器环境，访问后台首页并检查未读消息、待处理提醒与登录状态，完成后汇总报告给我。",
  },
  {
    id: "daily-checkin",
    label: "定时批量签到",
    badge: "每天 10:00",
    name: "定时批量签到",
    frequency: "daily",
    hour: 10,
    minute: 0,
    instruction: "打开目标浏览器环境，前往常用站点完成每日签到/状态确认，如遇验证码请暂停并提示我人工处理。",
  },
  {
    id: "hourly-watch",
    label: "每小时状态巡查",
    badge: "每小时 :00",
    name: "每小时状态巡查",
    frequency: "hourly",
    hour: 9,
    minute: 0,
    instruction: "打开目标浏览器环境，刷新目标页面确认会话仍然在线且无异常弹窗，如有异常立刻记录并汇报。",
  },
];

const MAX_SCHEDULED_TARGETS = 5000;

function pad2(n: number): string {
  return String(Math.max(0, Math.floor(n))).padStart(2, "0");
}

function getLocalTimezoneDisplay(): string {
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
    if (tz === "Asia/Shanghai" || tz === "Asia/Chongqing" || tz === "Asia/Harbin") {
      return `${tz}（北京时间）`;
    }
    return tz;
  } catch {
    return "UTC";
  }
}

function daysInMonth(year: number, month1Based: number): number {
  return new Date(year, month1Based, 0).getDate();
}

function computePreviewNextRunAtMs(schedule: ScheduledPlanSchedule, fromMs: number): number | null {
  const from = new Date(fromMs);
  const minTarget = fromMs + 1_000;

  if (schedule.frequency === "hourly") {
    const cand = new Date(from.getFullYear(), from.getMonth(), from.getDate(), from.getHours(), schedule.minute, 0, 0);
    if (cand.getTime() < minTarget) cand.setHours(cand.getHours() + 1);
    return cand.getTime();
  }

  const hour = schedule.hour ?? 0;
  const minute = schedule.minute;

  if (schedule.frequency === "daily") {
    const cand = new Date(from.getFullYear(), from.getMonth(), from.getDate(), hour, minute, 0, 0);
    if (cand.getTime() < minTarget) cand.setDate(cand.getDate() + 1);
    return cand.getTime();
  }

  if (schedule.frequency === "weekly") {
    const weekdays = new Set(schedule.weekdays ?? []);
    if (weekdays.size === 0) return null;
    for (let offset = 0; offset <= 7; offset++) {
      const cand = new Date(from.getFullYear(), from.getMonth(), from.getDate() + offset, hour, minute, 0, 0);
      if (weekdays.has(cand.getDay()) && cand.getTime() >= minTarget) return cand.getTime();
    }
    return null;
  }

  if (schedule.frequency === "monthly") {
    const days = [...new Set(schedule.days ?? [])].sort((a, b) => a - b);
    if (days.length === 0) return null;
    for (let monthOffset = 0; monthOffset <= 13; monthOffset++) {
      const probe = new Date(from.getFullYear(), from.getMonth() + monthOffset, 1);
      const y = probe.getFullYear();
      const m = probe.getMonth() + 1;
      const maxD = daysInMonth(y, m);
      for (const rawDay of days) {
        const cand = new Date(y, m - 1, Math.min(rawDay, maxD), hour, minute, 0, 0);
        if (cand.getTime() >= minTarget) return cand.getTime();
      }
    }
    return null;
  }

  if (schedule.frequency === "yearly") {
    const month = schedule.month ?? 1;
    const rawDay = schedule.day ?? 1;
    for (let yearOffset = 0; yearOffset <= 4; yearOffset++) {
      const y = from.getFullYear() + yearOffset;
      const cand = new Date(y, month - 1, Math.min(rawDay, daysInMonth(y, month)), hour, minute, 0, 0);
      if (cand.getTime() >= minTarget) return cand.getTime();
    }
    return null;
  }

  if (!schedule.year || !schedule.month || !schedule.day) return null;
  const onceTs = new Date(schedule.year, schedule.month - 1, schedule.day, hour, minute, 0, 0).getTime();
  return onceTs >= minTarget ? onceTs : null;
}

function formatRelativeNextRun(nextMs: number, nowMs: number): string {
  const next = new Date(nextMs);
  const now = new Date(nowMs);
  const hm = `${pad2(next.getHours())}:${pad2(next.getMinutes())}`;
  const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diffDays = Math.round((dayStart(next) - dayStart(now)) / 86_400_000);
  if (diffDays === 0) return `今天 ${hm}`;
  if (diffDays === 1) return `明天 ${hm}`;
  if (diffDays === 2) return `后天 ${hm}`;
  return `${next.getFullYear()}-${pad2(next.getMonth() + 1)}-${pad2(next.getDate())} ${hm}`;
}

function autoPlanName(schedule: ScheduledPlanSchedule, instruction: string): string {
  const clean = instruction.replace(/\s+/g, " ").trim();
  if (clean) {
    return clean.length > 16 ? `${clean.slice(0, 16)}…` : clean;
  }
  return `${formatScheduleSummary(schedule)} 计划`;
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
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [rangeFeedback, setRangeFeedback] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);

  const dropdownRef = useRef<HTMLDivElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const shiftSelectStateRef = useRef<ShiftSelectState>(createShiftSelectState());

  // Delete confirmation modal
  const [deletingPlan, setDeletingPlan] = useState<ScheduledPlan | null>(null);

  const loadAll = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [planList, roster] = await Promise.all([
        fetchScheduledPlans(),
        fetchMainProfiles().catch(() => ({ profiles: [] as UiProfile[] })),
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

  // Close target dropdown on outside click or Escape
  useEffect(() => {
    if (!dropdownOpen) return;
    const onDown = (ev: MouseEvent) => {
      if (dropdownRef.current && !dropdownRef.current.contains(ev.target as Node)) {
        setDropdownOpen(false);
      }
    };
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        ev.stopPropagation();
        setDropdownOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    window.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("mousedown", onDown);
      window.removeEventListener("keydown", onKey, true);
    };
  }, [dropdownOpen]);

  useEffect(() => {
    if (dropdownOpen) {
      window.setTimeout(() => searchInputRef.current?.focus(), 0);
    }
  }, [dropdownOpen]);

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

  const sortedProfiles = useMemo(
    () => [...profiles].sort(compareProfilesNaturally),
    [profiles],
  );

  const profileById = useMemo(
    () => new Map(sortedProfiles.map((p) => [p.id, p])),
    [sortedProfiles],
  );

  const { matched: filteredProfiles, isRangeQuery } = useMemo(
    () => filterProfilesWithRange(sortedProfiles, profileSearch),
    [sortedProfiles, profileSearch],
  );

  const selectedProfilesSorted = useMemo(() => {
    const idSet = new Set(form.targetIds);
    return sortedProfiles.filter((p) => idSet.has(p.id));
  }, [sortedProfiles, form.targetIds]);

  const missingSelectedIds = useMemo(
    () => form.targetIds.filter((id) => !profileById.has(id)),
    [form.targetIds, profileById],
  );

  const tzDisplay = useMemo(() => getLocalTimezoneDisplay(), []);

  const openCreate = (template?: PlanTemplate) => {
    setEditingPlan(null);
    const next = defaultFormState();
    if (template) {
      next.name = template.name;
      next.frequency = template.frequency;
      next.hour = template.hour;
      next.minute = template.minute;
      next.instruction = template.instruction;
    }
    setForm(next);
    setProfileSearch("");
    setDropdownOpen(false);
    setRangeFeedback(null);
    shiftSelectStateRef.current = createShiftSelectState();
    setFormError(null);
    setEditorOpen(true);
  };

  const openEdit = (plan: ScheduledPlan) => {
    setEditingPlan(plan);
    setForm(formStateFromPlan(plan));
    setProfileSearch("");
    setDropdownOpen(false);
    setRangeFeedback(null);
    shiftSelectStateRef.current = createShiftSelectState();
    setFormError(null);
    setEditorOpen(true);
  };

  const applyTemplate = (tpl: PlanTemplate) => {
    setForm((prev) => ({
      ...prev,
      name: tpl.name,
      frequency: tpl.frequency,
      hour: tpl.hour,
      minute: tpl.minute,
      instruction: tpl.instruction,
    }));
  };

  const buildScheduleFor = (f: FormState): ScheduledPlanSchedule => {
    switch (f.frequency) {
      case "hourly":
        return { frequency: "hourly", minute: f.minute };
      case "daily":
        return { frequency: "daily", hour: f.hour, minute: f.minute };
      case "weekly":
        return { frequency: "weekly", weekdays: f.weekdays, hour: f.hour, minute: f.minute };
      case "monthly":
        return { frequency: "monthly", days: f.days, hour: f.hour, minute: f.minute };
      case "yearly":
        return { frequency: "yearly", month: f.month, day: f.day, hour: f.hour, minute: f.minute };
      case "once":
        return {
          frequency: "once",
          year: f.year,
          month: f.month,
          day: f.day,
          hour: f.hour,
          minute: f.minute,
        };
    }
  };

  const buildSchedule = (): ScheduledPlanSchedule => buildScheduleFor(form);

  const previewInfo = useMemo(() => {
    const schedule = buildScheduleFor(form);
    const nowMs = Date.now();
    const nextMs = computePreviewNextRunAtMs(schedule, nowMs);
    const summary = formatScheduleSummary(schedule);
    if (nextMs === null) {
      return {
        ok: false,
        text: form.frequency === "once"
          ? "单次执行时间早于当前时间，请调晚后再保存。"
          : "请至少选择一个执行日期。",
      };
    }
    return {
      ok: true,
      text: `按本机时间（${tzDisplay}）${summary}执行 · 预计首次触发：${formatRelativeNextRun(nextMs, nowMs)} · 已选 ${form.targetIds.length} 个主环境 · 需保持 MlioNix 运行或在托盘驻留`,
    };
  }, [form, tzDisplay]);

  const handleSave = async (targetStatus?: "active" | "paused") => {
    setFormError(null);
    const schedule = buildSchedule();
    const instruction = form.instruction.trim();
    if (!instruction) {
      setFormError("请输入定时任务要执行的指令内容。");
      return;
    }
    const name = (form.name.trim() || autoPlanName(schedule, instruction)).slice(0, 128);
    if (form.targetIds.length === 0) {
      setFormError("请至少选择一个本地主环境。");
      return;
    }
    if (form.targetIds.length > MAX_SCHEDULED_TARGETS) {
      setFormError(`单个计划最多选择 ${MAX_SCHEDULED_TARGETS} 个环境。`);
      return;
    }

    const targetEnvironments: ScheduledPlanTargetEnv[] = form.targetIds.map((envId) => {
      const p = profileById.get(envId);
      const disp = p ? getProfileDisplayNo(p) : "";
      const label = p ? (disp ? `#${disp} ${p.name}` : p.name) : envId;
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
      schedule,
      executionMode: form.executionMode,
      missedPolicy: form.missedPolicy,
      targetEnvironments,
      instruction,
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

  const handleProfileRowClick = (id: string, shiftKey: boolean) => {
    if (shiftKey && typeof window !== "undefined") {
      window.getSelection?.()?.removeAllRanges?.();
    }
    const visibleIds = filteredProfiles.map((p) => p.id);
    const result = applyExcelSelection(
      new Set(form.targetIds),
      shiftSelectStateRef.current,
      visibleIds,
      id,
      shiftKey,
    );
    shiftSelectStateRef.current = result.state;
    setRangeFeedback(null);
    setForm((prev) => ({ ...prev, targetIds: [...result.selected] }));
  };

  const removeSelectedTarget = (id: string) => {
    setRangeFeedback(null);
    setForm((prev) => ({ ...prev, targetIds: prev.targetIds.filter((x) => x !== id) }));
  };

  const applyMatchedSelection = () => {
    if (filteredProfiles.length === 0) return;
    const next = new Set(form.targetIds);
    for (const p of filteredProfiles) next.add(p.id);
    const previewNos = filteredProfiles
      .slice(0, 6)
      .map((p) => {
        const d = getProfileDisplayNo(p);
        return d ? `#${d}` : p.name;
      })
      .join("、");
    const suffix = filteredProfiles.length > 6 ? " 等" : "";
    setForm((prev) => ({ ...prev, targetIds: [...next] }));
    setProfileSearch("");
    setRangeFeedback(`已选中 ${filteredProfiles.length} 个主环境（${previewNos}${suffix}），当前共选 ${next.size} 个`);
  };

  const selectAllFiltered = () => {
    const next = new Set(form.targetIds);
    for (const p of filteredProfiles) next.add(p.id);
    setForm((prev) => ({ ...prev, targetIds: [...next] }));
    setRangeFeedback(`已全选当前列表 ${filteredProfiles.length} 个主环境，当前共选 ${next.size} 个`);
  };

  const invertFiltered = () => {
    const next = new Set(form.targetIds);
    for (const p of filteredProfiles) {
      if (next.has(p.id)) next.delete(p.id);
      else next.add(p.id);
    }
    setForm((prev) => ({ ...prev, targetIds: [...next] }));
    setRangeFeedback(`已反选当前列表，当前共选 ${next.size} 个主环境`);
  };

  const clearAllTargets = () => {
    shiftSelectStateRef.current = createShiftSelectState();
    setRangeFeedback(null);
    setForm((prev) => ({ ...prev, targetIds: [] }));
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
          <p className="sp-subtitle">按设定时间自动调度 AI 打开主环境执行任务，无需人工盯守（需保持 MlioNix 运行或托盘驻留）。</p>
        </div>
        <div className="sp-header-actions">
          <button type="button" className="btn btn-sm" onClick={() => void loadAll()} disabled={loading}>
            刷新
          </button>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => openCreate()}>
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
          <p className="sp-empty-title">暂无符合条件的定时计划</p>
          <p className="sp-empty-desc">可直接套用下方常用模板，30 秒创建第一个自动任务：</p>
          <div className="sp-empty-templates">
            {PLAN_TEMPLATES.map((tpl) => (
              <button
                key={tpl.id}
                type="button"
                className="sp-template-chip"
                onClick={() => openCreate(tpl)}
              >
                <span className="sp-template-label">{tpl.label}</span>
                <span className="sp-template-badge">{tpl.badge}</span>
              </button>
            ))}
          </div>
          <button type="button" className="btn btn-primary btn-sm" onClick={() => openCreate()}>
            + 自定义新建计划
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

              {!editingPlan && (
                <div className="sp-templates-bar">
                  <span className="sp-templates-title">快速套用模板</span>
                  <div className="sp-templates-list">
                    {PLAN_TEMPLATES.map((tpl) => (
                      <button
                        key={tpl.id}
                        type="button"
                        className="sp-template-chip"
                        onClick={() => applyTemplate(tpl)}
                      >
                        <span className="sp-template-label">{tpl.label}</span>
                        <span className="sp-template-badge">{tpl.badge}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <section className="sp-step-card">
                <div className="sp-step-head">
                  <span className="sp-step-badge">1</span>
                  <span className="sp-step-title">什么时候执行</span>
                  <span className="sp-tz-hint">本机时区：{tzDisplay}</span>
                </div>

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

                {form.frequency !== "hourly" && (
                  <div className="sp-quick-times">
                    <span className="sp-quick-times-label">快捷时间：</span>
                    {QUICK_TIMES.map((qt) => {
                      const active = form.hour === qt.hour && form.minute === qt.minute;
                      return (
                        <button
                          key={qt.label}
                          type="button"
                          className={`sp-time-chip${active ? " active" : ""}`}
                          onClick={() => setForm((prev) => ({ ...prev, hour: qt.hour, minute: qt.minute }))}
                        >
                          {qt.label}
                        </button>
                      );
                    })}
                  </div>
                )}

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
              </section>

              <section className="sp-step-card">
                <div className="sp-step-head">
                  <span className="sp-step-badge">2</span>
                  <span className="sp-step-title">对哪些主环境执行</span>
                </div>

                <div className="sp-field">
                  <div className="sp-label-row">
                    <span className="sp-label">
                      目标本地浏览器环境（已选 {form.targetIds.length}/{sortedProfiles.length}）
                    </span>
                    {form.targetIds.length > 0 && (
                      <button type="button" className="sp-link-btn" onClick={clearAllTargets}>
                        清空已选
                      </button>
                    )}
                  </div>

                  <div className="sp-dropdown" ref={dropdownRef}>
                    <button
                      type="button"
                      className={`sp-dropdown-trigger${dropdownOpen ? " is-open" : ""}`}
                      aria-expanded={dropdownOpen}
                      aria-haspopup="listbox"
                      onClick={() => setDropdownOpen((v) => !v)}
                    >
                      {form.targetIds.length === 0 ? (
                        <span className="sp-dropdown-placeholder">
                          点击选择主环境（支持输入 11-13 范围选、Ctrl/Shift 多选）
                        </span>
                      ) : (
                        <span className="sp-selected-pills">
                          {selectedProfilesSorted.slice(0, 6).map((p) => {
                            const d = getProfileDisplayNo(p);
                            return (
                              <span key={p.id} className="sp-selected-pill">
                                <span>{d ? `#${d}` : p.name}</span>
                                <span
                                  role="button"
                                  tabIndex={-1}
                                  className="sp-selected-pill-x"
                                  aria-label={`移除 ${p.name}`}
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    removeSelectedTarget(p.id);
                                  }}
                                >
                                  ×
                                </span>
                              </span>
                            );
                          })}
                          {missingSelectedIds.slice(0, Math.max(0, 6 - selectedProfilesSorted.length)).map((id) => (
                            <span key={id} className="sp-selected-pill">
                              <span>{id}</span>
                              <span
                                role="button"
                                tabIndex={-1}
                                className="sp-selected-pill-x"
                                aria-label={`移除 ${id}`}
                                onClick={(e) => {
                                  e.stopPropagation();
                                  removeSelectedTarget(id);
                                }}
                              >
                                ×
                              </span>
                            </span>
                          ))}
                          {form.targetIds.length > 6 && (
                            <span className="sp-selected-more">+{form.targetIds.length - 6}</span>
                          )}
                        </span>
                      )}
                      <span className="sp-dropdown-caret" aria-hidden="true">{dropdownOpen ? "▴" : "▾"}</span>
                    </button>

                    {dropdownOpen && (
                      <div className="sp-dropdown-panel">
                        <div className="sp-dropdown-search">
                          <input
                            ref={searchInputRef}
                            type="text"
                            placeholder="输入 11-13、1-5,11-13 范围，或搜名称/分组/标签…"
                            value={profileSearch}
                            onChange={(e) => {
                              setProfileSearch(e.target.value);
                              setRangeFeedback(null);
                            }}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && profileSearch.trim() && filteredProfiles.length > 0) {
                                e.preventDefault();
                                applyMatchedSelection();
                              }
                            }}
                          />
                          {profileSearch.trim() && filteredProfiles.length > 0 && (
                            <button
                              type="button"
                              className="sp-dropdown-match-btn"
                              onClick={applyMatchedSelection}
                            >
                              {isRangeQuery
                                ? `回车选中 (${filteredProfiles.length})`
                                : `选中匹配 (${filteredProfiles.length})`}
                            </button>
                          )}
                        </div>

                        {rangeFeedback && (
                          <div className="sp-dropdown-feedback" role="status">{rangeFeedback}</div>
                        )}

                        <div className="sp-dropdown-toolbar">
                          <div className="sp-inline-links">
                            <button type="button" className="sp-link-btn" onClick={selectAllFiltered}>
                              全选当前 ({filteredProfiles.length})
                            </button>
                            <button type="button" className="sp-link-btn" onClick={invertFiltered}>
                              反选当前
                            </button>
                            <button type="button" className="sp-link-btn" onClick={clearAllTargets}>
                              清空已选
                            </button>
                          </div>
                          <span className="sp-dropdown-hint">Shift+点击连选 · Ctrl+点击多选</span>
                        </div>

                        <div className="sp-profile-list" role="listbox" aria-multiselectable="true">
                          {filteredProfiles.length === 0 ? (
                            <div className="sp-runs-empty">
                              {sortedProfiles.length === 0 ? "当前暂无主环境" : "未找到匹配的主环境"}
                            </div>
                          ) : (
                            filteredProfiles.map((p) => {
                              const checked = form.targetIds.includes(p.id);
                              const disp = getProfileDisplayNo(p);
                              const showName = p.name && p.name !== disp;
                              return (
                                <div
                                  key={p.id}
                                  role="option"
                                  aria-selected={checked}
                                  className={`sp-profile-item${checked ? " checked" : ""}`}
                                  onClick={(e) => handleProfileRowClick(p.id, e.shiftKey)}
                                >
                                  <input
                                    type="checkbox"
                                    readOnly
                                    tabIndex={-1}
                                    checked={checked}
                                    className="sp-profile-checkbox"
                                  />
                                  <span className="sp-profile-no">{disp ? `#${disp}` : "—"}</span>
                                  <span className="sp-profile-name">{showName ? p.name : (p.name || p.id)}</span>
                                  {p.group ? <span className="sp-profile-group">{p.group}</span> : null}
                                </div>
                              );
                            })
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              </section>

              <section className="sp-step-card">
                <div className="sp-step-head">
                  <span className="sp-step-badge">3</span>
                  <span className="sp-step-title">要让 AI 做什么</span>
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

                <label className="sp-field">
                  <span className="sp-label">
                    计划名称 <span className="sp-label-opt">（可选，留空自动生成 · {form.name.length}/128）</span>
                  </span>
                  <input
                    type="text"
                    maxLength={128}
                    value={form.name}
                    placeholder="留空将根据指令自动命名，如：每日早间店铺巡检"
                    onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
                  />
                </label>

                <div className="sp-two-col">
                  <label className="sp-field">
                    <span className="sp-label">多环境执行模式</span>
                    <select
                      value={form.executionMode}
                      onChange={(e) => setForm((prev) => ({ ...prev, executionMode: e.target.value as ScheduledPlanExecutionMode }))}
                    >
                      <option value="parallel">并行执行（同时跑多个，更快）</option>
                      <option value="serial">串行执行（逐个顺序，更稳）</option>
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
              </section>

              <div className={`sp-preview-bar${previewInfo.ok ? "" : " is-warn"}`} role="status">
                {previewInfo.text}
              </div>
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
