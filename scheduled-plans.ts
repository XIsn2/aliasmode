import { randomUUID } from "node:crypto";
import type { AgentRunner } from "./agent-runner.ts";
import type { ProfileStore } from "./store.ts";

export type ScheduledPlanFrequency = "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "once";
export type ScheduledPlanStatus = "active" | "paused" | "completed" | "expired";
export type ScheduledPlanExecutionMode = "parallel" | "serial";
export type ScheduledPlanMissedPolicy = "skip" | "catch_up";

export interface ScheduledPlanSchedule {
  frequency: ScheduledPlanFrequency;
  minute: number;
  hour?: number;
  weekdays?: number[]; // 0 (Sun) - 6 (Sat)
  days?: number[]; // 1 - 31
  month?: number; // 1 - 12
  day?: number; // 1 - 31
  year?: number;
}

export interface ScheduledPlanTargetEnv {
  id: string;
  label: string;
  environmentKind: "browser";
  envId: string;
  envName?: string;
}

export interface ScheduledPlan {
  id: string;
  name: string;
  definitionRevision: number;
  status: ScheduledPlanStatus;
  schedule: ScheduledPlanSchedule;
  runLocation: "local";
  environmentMode: "local-browser";
  executionMode: ScheduledPlanExecutionMode;
  targetEnvironments: ScheduledPlanTargetEnv[];
  instruction: string;
  missedPolicy: ScheduledPlanMissedPolicy;
  timezone: string;
  nextRunAtMs: number | null;
  lastRunAtMs: number | null;
  lastRunStatus: string;
  lastErrorCode: string;
  lastErrorMessage: string;
  createdAtMs: number;
  updatedAtMs: number;
  isRunning?: boolean;
}

export interface ScheduledPlanRun {
  runId: string;
  planId: string;
  planName: string;
  triggerKind: "scheduled" | "manual" | "catch_up";
  status: "running" | "completed" | "failed" | "interrupted";
  startedAtMs: number;
  completedAtMs: number | null;
  conversationIds: string[];
  errorCode: string;
  errorMessage: string;
}

export type ScheduledPlanErrorCode =
  | "SCHEDULED_PLAN_INVALID_INPUT"
  | "SCHEDULED_PLAN_ALREADY_RUNNING"
  | "SCHEDULED_PLAN_RUNTIME_UNAVAILABLE"
  | "SCHEDULED_PLAN_NOT_FOUND";

export class ScheduledPlanError extends Error {
  override readonly name = "ScheduledPlanError";
  constructor(
    readonly code: ScheduledPlanErrorCode,
    message: string,
    readonly status: number = 400,
  ) {
    super(message);
  }
}

export const SCHEDULED_PLAN_MAX_NAME_LEN = 128;
export const SCHEDULED_PLAN_MAX_TARGETS = 5000;
const MAX_PARALLEL_TARGETS = 3;
const RECONCILE_INTERVAL_MS = 60_000;
const MISSED_LATE_GRACE_MS = 90_000;
const AGENT_WAIT_POLL_MS = 500;
const AGENT_WAIT_TIMEOUT_MS = 15 * 60_000;

export function currentSystemTimezone(): string {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  } catch {
    return "UTC";
  }
}

function daysInMonth(year: number, month1Based: number): number {
  return new Date(year, month1Based, 0).getDate();
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Validate and normalize a schedule object. */
export function validateSchedule(raw: unknown, nowMs = Date.now(), requireFutureOnce = true): ScheduledPlanSchedule {
  if (!isPlainObject(raw)) {
    throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "Schedule configuration is required");
  }
  const freq = raw.frequency;
  if (
    freq !== "hourly" &&
    freq !== "daily" &&
    freq !== "weekly" &&
    freq !== "monthly" &&
    freq !== "yearly" &&
    freq !== "once"
  ) {
    throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "Invalid schedule frequency");
  }

  const minute = Number(raw.minute);
  if (!Number.isInteger(minute) || minute < 0 || minute > 59) {
    throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "Minute must be an integer between 0 and 59");
  }

  if (freq === "hourly") {
    return { frequency: "hourly", minute };
  }

  const hour = Number(raw.hour);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) {
    throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "Hour must be an integer between 0 and 23");
  }

  if (freq === "daily") {
    return { frequency: "daily", hour, minute };
  }

  if (freq === "weekly") {
    if (!Array.isArray(raw.weekdays) || raw.weekdays.length === 0) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "Select at least one weekday");
    }
    const weekdays = [...new Set(raw.weekdays.map((d) => Number(d)))].sort((a, b) => a - b);
    if (weekdays.some((d) => !Number.isInteger(d) || d < 0 || d > 6)) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "Weekdays must be integers 0–6");
    }
    return { frequency: "weekly", weekdays, hour, minute };
  }

  if (freq === "monthly") {
    if (!Array.isArray(raw.days) || raw.days.length === 0) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "Select at least one day of the month");
    }
    const days = [...new Set(raw.days.map((d) => Number(d)))].sort((a, b) => a - b);
    if (days.some((d) => !Number.isInteger(d) || d < 1 || d > 31)) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "Days of month must be integers 1–31");
    }
    return { frequency: "monthly", days, hour, minute };
  }

  if (freq === "yearly") {
    const month = Number(raw.month);
    const day = Number(raw.day);
    if (!Number.isInteger(month) || month < 1 || month > 12) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "Month must be an integer 1–12");
    }
    if (!Number.isInteger(day) || day < 1 || day > 31) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "Day must be an integer 1–31");
    }
    return { frequency: "yearly", month, day, hour, minute };
  }

  // once
  const year = Number(raw.year);
  const month = Number(raw.month);
  const day = Number(raw.day);
  if (!Number.isInteger(year) || year < 2020 || year > 2100) {
    throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "Year must be between 2020 and 2100");
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "Month must be 1–12");
  }
  const maxDay = daysInMonth(year, month);
  if (!Number.isInteger(day) || day < 1 || day > maxDay) {
    throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", `Day must be 1–${maxDay} for ${year}-${month}`);
  }
  const ts = new Date(year, month - 1, day, hour, minute, 0, 0).getTime();
  if (requireFutureOnce && ts <= nowMs) {
    throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "One-time execution time must be in the future");
  }
  return { frequency: "once", year, month, day, hour, minute };
}

/**
 * Compute the next local-time trigger timestamp strictly greater than `fromMs`.
 * Returns `null` for a one-time schedule already in the past.
 */
export function computeNextRunAtMs(schedule: ScheduledPlanSchedule, fromMs: number): number | null {
  const from = new Date(fromMs);
  const minTarget = fromMs + 1_000;

  if (schedule.frequency === "hourly") {
    const cand = new Date(from.getFullYear(), from.getMonth(), from.getDate(), from.getHours(), schedule.minute, 0, 0);
    if (cand.getTime() < minTarget) {
      cand.setHours(cand.getHours() + 1);
    }
    return cand.getTime();
  }

  const hour = schedule.hour ?? 0;
  const minute = schedule.minute;

  if (schedule.frequency === "daily") {
    const cand = new Date(from.getFullYear(), from.getMonth(), from.getDate(), hour, minute, 0, 0);
    if (cand.getTime() < minTarget) {
      cand.setDate(cand.getDate() + 1);
    }
    return cand.getTime();
  }

  if (schedule.frequency === "weekly") {
    const weekdays = new Set(schedule.weekdays ?? []);
    if (weekdays.size === 0) return null;
    for (let offset = 0; offset <= 7; offset++) {
      const cand = new Date(from.getFullYear(), from.getMonth(), from.getDate() + offset, hour, minute, 0, 0);
      if (weekdays.has(cand.getDay()) && cand.getTime() >= minTarget) {
        return cand.getTime();
      }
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
        const clampedDay = Math.min(rawDay, maxD);
        const cand = new Date(y, m - 1, clampedDay, hour, minute, 0, 0);
        if (cand.getTime() >= minTarget) {
          return cand.getTime();
        }
      }
    }
    return null;
  }

  if (schedule.frequency === "yearly") {
    const month = schedule.month ?? 1;
    const rawDay = schedule.day ?? 1;
    for (let yearOffset = 0; yearOffset <= 4; yearOffset++) {
      const y = from.getFullYear() + yearOffset;
      const clampedDay = Math.min(rawDay, daysInMonth(y, month));
      const cand = new Date(y, month - 1, clampedDay, hour, minute, 0, 0);
      if (cand.getTime() >= minTarget) {
        return cand.getTime();
      }
    }
    return null;
  }

  // once
  if (!schedule.year || !schedule.month || !schedule.day) return null;
  const onceTs = new Date(schedule.year, schedule.month - 1, schedule.day, hour, minute, 0, 0).getTime();
  return onceTs >= minTarget ? onceTs : null;
}

function validateTargets(raw: unknown): ScheduledPlanTargetEnv[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "targetEnvironments must be an array");
  }
  const seen = new Set<string>();
  const out: ScheduledPlanTargetEnv[] = [];
  for (const item of raw) {
    if (!isPlainObject(item)) continue;
    const envId = String(item.envId ?? item.id ?? "").trim();
    if (!envId) continue;
    const dedupeKey = `browser:${envId}`;
    if (seen.has(dedupeKey)) continue;
    seen.add(dedupeKey);
    const envName = typeof item.envName === "string" && item.envName.trim() ? item.envName.trim() : undefined;
    const label = typeof item.label === "string" && item.label.trim() ? item.label.trim() : (envName ?? envId);
    out.push({
      id: envId,
      label,
      environmentKind: "browser",
      envId,
      ...(envName ? { envName } : {}),
    });
  }
  if (out.length > SCHEDULED_PLAN_MAX_TARGETS) {
    throw new ScheduledPlanError(
      "SCHEDULED_PLAN_INVALID_INPUT",
      `At most ${SCHEDULED_PLAN_MAX_TARGETS} target environments are allowed`,
    );
  }
  return out;
}

export interface ScheduledPlanServiceOptions {
  store: ProfileStore;
  agent?: AgentRunner;
  now?: () => number;
  getTimezone?: () => string;
  executeTarget?: (plan: ScheduledPlan, target: ScheduledPlanTargetEnv | null) => Promise<{ conversationId?: string }>;
  log?: (msg: string) => void;
}

export class ScheduledPlanService {
  private readonly store: ProfileStore;
  private readonly agent?: AgentRunner;
  private readonly now: () => number;
  private readonly getTimezone: () => string;
  private readonly executeTargetFn?: (plan: ScheduledPlan, target: ScheduledPlanTargetEnv | null) => Promise<{ conversationId?: string }>;
  private readonly log: (msg: string) => void;

  private readonly activePlanLocks = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private dueTimer: ReturnType<typeof setTimeout> | null = null;
  private reconcileTimer: ReturnType<typeof setInterval> | null = null;
  private lastTimezone: string;
  private started = false;

  constructor(options: ScheduledPlanServiceOptions) {
    this.store = options.store;
    this.agent = options.agent;
    this.now = options.now ?? (() => Date.now());
    this.getTimezone = options.getTimezone ?? currentSystemTimezone;
    this.executeTargetFn = options.executeTarget;
    this.log = options.log ?? (() => {});
    this.lastTimezone = this.getTimezone();
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.recoverPersistedState();
    this.armNextTimer();
    this.reconcileTimer = setInterval(() => {
      this.handlePeriodicReconcile();
    }, RECONCILE_INTERVAL_MS);
    this.reconcileTimer.unref?.();
  }

  stop(): void {
    this.started = false;
    if (this.dueTimer) {
      clearTimeout(this.dueTimer);
      this.dueTimer = null;
    }
    if (this.reconcileTimer) {
      clearInterval(this.reconcileTimer);
      this.reconcileTimer = null;
    }
  }

  onPlansChanged(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  private notifyChanged(): void {
    for (const fn of this.listeners) {
      try { fn(); } catch {}
    }
  }

  /** Recover interrupted runs on startup and reconcile missed occurrences. */
  recoverPersistedState(): void {
    const nowMs = this.now();
    const interrupted = this.store.markInterruptedScheduledPlanRuns(nowMs);
    if (interrupted > 0) {
      this.log(`[scheduled-plans] marked ${interrupted} interrupted run(s) after restart`);
    }
    const tz = this.getTimezone();
    this.lastTimezone = tz;
    const plans = this.store.listScheduledPlans();
    for (const plan of plans) {
      if (plan.status !== "active") continue;
      if (plan.timezone && plan.timezone !== tz) {
        this.recomputeSinglePlan(plan, nowMs, tz);
        continue;
      }
      if (plan.nextRunAtMs !== null && plan.nextRunAtMs < nowMs - MISSED_LATE_GRACE_MS) {
        if (plan.missedPolicy === "catch_up") {
          const nextAfter = computeNextRunAtMs(plan.schedule, nowMs);
          plan.nextRunAtMs = nextAfter;
          if (plan.schedule.frequency === "once") plan.status = "completed";
          plan.updatedAtMs = nowMs;
          this.store.upsertScheduledPlan(plan);
          void this.dispatchPlanRun(plan, "catch_up");
        } else {
          const nextAfter = computeNextRunAtMs(plan.schedule, nowMs);
          plan.nextRunAtMs = nextAfter;
          plan.lastErrorCode = "missed_late";
          plan.lastErrorMessage = "Missed scheduled window while offline; skipped to next occurrence";
          if (plan.schedule.frequency === "once" && nextAfter === null) {
            plan.status = "expired";
          }
          plan.updatedAtMs = nowMs;
          this.store.upsertScheduledPlan(plan);
        }
      } else if (plan.nextRunAtMs === null) {
        const nextAfter = computeNextRunAtMs(plan.schedule, nowMs);
        plan.nextRunAtMs = nextAfter;
        if (nextAfter === null) plan.status = "expired";
        plan.updatedAtMs = nowMs;
        this.store.upsertScheduledPlan(plan);
      }
    }
  }

  recomputeForTimezoneChange(newTz = this.getTimezone()): number {
    const nowMs = this.now();
    this.lastTimezone = newTz;
    let updated = 0;
    for (const plan of this.store.listScheduledPlans()) {
      if (plan.status !== "active") continue;
      if (this.activePlanLocks.has(plan.id) && plan.schedule.frequency === "once") continue;
      this.recomputeSinglePlan(plan, nowMs, newTz);
      updated++;
    }
    this.armNextTimer();
    if (updated > 0) this.notifyChanged();
    return updated;
  }

  private recomputeSinglePlan(plan: ScheduledPlan, nowMs: number, tz: string): void {
    const next = computeNextRunAtMs(plan.schedule, nowMs);
    plan.timezone = tz;
    plan.nextRunAtMs = next;
    if (next === null && plan.schedule.frequency === "once") {
      plan.status = "expired";
    }
    plan.updatedAtMs = nowMs;
    this.store.upsertScheduledPlan(plan);
  }

  handlePeriodicReconcile(): void {
    const tz = this.getTimezone();
    if (tz !== this.lastTimezone) {
      this.log(`[scheduled-plans] timezone changed ${this.lastTimezone} -> ${tz}, recomputing schedules`);
      this.recomputeForTimezoneChange(tz);
    }
    this.reconcileDuePlans();
    this.armNextTimer();
  }

  reconcileDuePlans(): void {
    const nowMs = this.now();
    const plans = this.store.listScheduledPlans();
    let changed = false;
    for (const plan of plans) {
      if (plan.status !== "active" || plan.nextRunAtMs === null) continue;
      if (plan.nextRunAtMs > nowMs) continue;

      const isLate = nowMs - plan.nextRunAtMs > MISSED_LATE_GRACE_MS;
      const next = computeNextRunAtMs(plan.schedule, nowMs);
      plan.nextRunAtMs = next;
      if (plan.schedule.frequency === "once") {
        plan.status = isLate && plan.missedPolicy === "skip" ? "expired" : "completed";
      }
      plan.updatedAtMs = nowMs;

      if (isLate && plan.missedPolicy === "skip") {
        plan.lastErrorCode = "missed_late";
        plan.lastErrorMessage = "Skipped missed occurrence";
        this.store.upsertScheduledPlan(plan);
        changed = true;
        continue;
      }

      if (this.activePlanLocks.has(plan.id)) {
        plan.lastErrorCode = "plan_locked";
        plan.lastErrorMessage = "Skipped trigger because previous run is still active";
        this.store.upsertScheduledPlan(plan);
        changed = true;
        continue;
      }

      this.store.upsertScheduledPlan(plan);
      changed = true;
      void this.dispatchPlanRun(plan, isLate ? "catch_up" : "scheduled");
    }
    if (changed) this.notifyChanged();
  }

  private armNextTimer(): void {
    if (this.dueTimer) {
      clearTimeout(this.dueTimer);
      this.dueTimer = null;
    }
    if (!this.started) return;
    const nowMs = this.now();
    let earliest: number | null = null;
    for (const plan of this.store.listScheduledPlans()) {
      if (plan.status !== "active" || plan.nextRunAtMs === null) continue;
      if (earliest === null || plan.nextRunAtMs < earliest) {
        earliest = plan.nextRunAtMs;
      }
    }
    if (earliest === null) return;
    const delayMs = Math.min(Math.max(250, earliest - nowMs), 2_147_483_000);
    this.dueTimer = setTimeout(() => {
      this.dueTimer = null;
      this.reconcileDuePlans();
      this.armNextTimer();
    }, delayMs);
    this.dueTimer.unref?.();
  }

  listPlans(): ScheduledPlan[] {
    return this.store.listScheduledPlans().map((p) => ({
      ...p,
      isRunning: this.activePlanLocks.has(p.id),
    }));
  }

  getPlan(id: string): ScheduledPlan | null {
    const p = this.store.getScheduledPlan(id);
    if (!p) return null;
    return { ...p, isRunning: this.activePlanLocks.has(p.id) };
  }

  listRuns(planId?: string, limit = 50): ScheduledPlanRun[] {
    return this.store.listScheduledPlanRuns(planId, limit);
  }

  createPlan(input: unknown): ScheduledPlan {
    if (!isPlainObject(input)) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "Request body must be an object");
    }
    const name = String(input.name ?? "").trim();
    if (!name || name.length > SCHEDULED_PLAN_MAX_NAME_LEN) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", `Plan name is required (max ${SCHEDULED_PLAN_MAX_NAME_LEN} chars)`);
    }
    const instruction = String(input.instruction ?? "").trim();
    if (!instruction) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "Instruction cannot be empty");
    }
    const nowMs = this.now();
    const schedule = validateSchedule(input.schedule, nowMs, true);
    const executionMode: ScheduledPlanExecutionMode = input.executionMode === "parallel" ? "parallel" : "serial";
    const missedPolicy: ScheduledPlanMissedPolicy = input.missedPolicy === "catch_up" ? "catch_up" : "skip";
    const targetEnvironments = validateTargets(input.targetEnvironments);
    const status: ScheduledPlanStatus = input.status === "paused" ? "paused" : "active";
    const tz = this.getTimezone();
    const nextRunAtMs = status === "active" ? computeNextRunAtMs(schedule, nowMs) : null;

    const plan: ScheduledPlan = {
      id: `plan_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
      name,
      definitionRevision: 1,
      status,
      schedule,
      runLocation: "local",
      environmentMode: "local-browser",
      executionMode,
      targetEnvironments,
      instruction,
      missedPolicy,
      timezone: tz,
      nextRunAtMs,
      lastRunAtMs: null,
      lastRunStatus: "",
      lastErrorCode: "",
      lastErrorMessage: "",
      createdAtMs: nowMs,
      updatedAtMs: nowMs,
    };

    this.store.upsertScheduledPlan(plan);
    this.armNextTimer();
    this.notifyChanged();
    return { ...plan, isRunning: false };
  }

  updatePlan(id: string, input: unknown, opts: { activate?: boolean } = {}): ScheduledPlan {
    const existing = this.store.getScheduledPlan(id);
    if (!existing) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_NOT_FOUND", "Scheduled plan not found", 404);
    }
    if (this.activePlanLocks.has(id)) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_ALREADY_RUNNING", "This plan is currently running; try again shortly", 409);
    }
    if (!isPlainObject(input)) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "Request body must be an object");
    }

    const nowMs = this.now();
    const name = input.name !== undefined ? String(input.name).trim() : existing.name;
    if (!name || name.length > SCHEDULED_PLAN_MAX_NAME_LEN) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", `Plan name is required (max ${SCHEDULED_PLAN_MAX_NAME_LEN} chars)`);
    }
    const instruction = input.instruction !== undefined ? String(input.instruction).trim() : existing.instruction;
    if (!instruction) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "Instruction cannot be empty");
    }

    const willBeActive = opts.activate === true ? true : existing.status === "active";
    const schedule = input.schedule !== undefined
      ? validateSchedule(input.schedule, nowMs, willBeActive)
      : existing.schedule;
    const executionMode: ScheduledPlanExecutionMode =
      input.executionMode !== undefined
        ? (input.executionMode === "parallel" ? "parallel" : "serial")
        : existing.executionMode;
    const missedPolicy: ScheduledPlanMissedPolicy =
      input.missedPolicy !== undefined
        ? (input.missedPolicy === "catch_up" ? "catch_up" : "skip")
        : existing.missedPolicy;
    const targetEnvironments = input.targetEnvironments !== undefined
      ? validateTargets(input.targetEnvironments)
      : existing.targetEnvironments;

    const tz = this.getTimezone();
    const nextStatus: ScheduledPlanStatus = willBeActive ? "active" : existing.status;
    const nextRunAtMs = nextStatus === "active" ? computeNextRunAtMs(schedule, nowMs) : null;
    if (nextStatus === "active" && nextRunAtMs === null) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "One-time execution time must be in the future");
    }

    const updated: ScheduledPlan = {
      ...existing,
      name,
      definitionRevision: existing.definitionRevision + 1,
      status: nextStatus,
      schedule,
      executionMode,
      targetEnvironments,
      instruction,
      missedPolicy,
      timezone: tz,
      nextRunAtMs,
      updatedAtMs: nowMs,
    };

    this.store.upsertScheduledPlan(updated);
    this.armNextTimer();
    this.notifyChanged();
    return { ...updated, isRunning: false };
  }

  pausePlan(id: string): ScheduledPlan {
    const existing = this.store.getScheduledPlan(id);
    if (!existing) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_NOT_FOUND", "Scheduled plan not found", 404);
    }
    existing.status = "paused";
    existing.nextRunAtMs = null;
    existing.updatedAtMs = this.now();
    this.store.upsertScheduledPlan(existing);
    this.armNextTimer();
    this.notifyChanged();
    return { ...existing, isRunning: this.activePlanLocks.has(id) };
  }

  resumePlan(id: string): ScheduledPlan {
    const existing = this.store.getScheduledPlan(id);
    if (!existing) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_NOT_FOUND", "Scheduled plan not found", 404);
    }
    const nowMs = this.now();
    const next = computeNextRunAtMs(existing.schedule, nowMs);
    if (next === null) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_INVALID_INPUT", "One-time execution time is already in the past; edit time before resuming");
    }
    existing.status = "active";
    existing.timezone = this.getTimezone();
    existing.nextRunAtMs = next;
    existing.updatedAtMs = nowMs;
    this.store.upsertScheduledPlan(existing);
    this.armNextTimer();
    this.notifyChanged();
    return { ...existing, isRunning: this.activePlanLocks.has(id) };
  }

  deletePlan(id: string): void {
    const existing = this.store.getScheduledPlan(id);
    if (!existing) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_NOT_FOUND", "Scheduled plan not found", 404);
    }
    if (this.activePlanLocks.has(id)) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_ALREADY_RUNNING", "This plan is currently running; try again shortly", 409);
    }
    this.store.deleteScheduledPlan(id);
    this.armNextTimer();
    this.notifyChanged();
  }

  async runPlanNow(id: string): Promise<ScheduledPlanRun> {
    const plan = this.store.getScheduledPlan(id);
    if (!plan) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_NOT_FOUND", "Scheduled plan not found", 404);
    }
    if (this.activePlanLocks.has(id)) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_ALREADY_RUNNING", "This plan is currently running; try again shortly", 409);
    }
    if (!this.executeTargetFn && !this.agent) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_RUNTIME_UNAVAILABLE", "Local execution service is temporarily unavailable", 503);
    }
    return await this.dispatchPlanRun(plan, "manual");
  }

  private async dispatchPlanRun(
    plan: ScheduledPlan,
    triggerKind: "scheduled" | "manual" | "catch_up",
  ): Promise<ScheduledPlanRun> {
    if (this.activePlanLocks.has(plan.id)) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_ALREADY_RUNNING", "This plan is currently running; try again shortly", 409);
    }
    this.activePlanLocks.add(plan.id);
    const startedAtMs = this.now();
    const run: ScheduledPlanRun = {
      runId: `run_${randomUUID().replace(/-/g, "").slice(0, 12)}`,
      planId: plan.id,
      planName: plan.name,
      triggerKind,
      status: "running",
      startedAtMs,
      completedAtMs: null,
      conversationIds: [],
      errorCode: "",
      errorMessage: "",
    };
    this.store.upsertScheduledPlanRun(run);
    this.notifyChanged();

    const targets: Array<ScheduledPlanTargetEnv | null> =
      plan.targetEnvironments.length > 0 ? plan.targetEnvironments : [null];

    const failures: string[] = [];
    const runOne = async (target: ScheduledPlanTargetEnv | null) => {
      try {
        const res = await this.executeSingleTarget(plan, target);
        if (res.conversationId) {
          run.conversationIds.push(res.conversationId);
        }
      } catch (err) {
        const prefix = target ? `[${target.label}] ` : "";
        failures.push(`${prefix}${err instanceof Error ? err.message : String(err)}`);
      }
    };

    try {
      if (plan.executionMode === "parallel" && targets.length > 1) {
        let idx = 0;
        const workers = Math.min(MAX_PARALLEL_TARGETS, targets.length);
        await Promise.all(
          Array.from({ length: workers }, async () => {
            while (idx < targets.length) {
              await runOne(targets[idx++]!);
            }
          }),
        );
      } else {
        for (const target of targets) {
          await runOne(target);
        }
      }

      run.completedAtMs = this.now();
      if (failures.length > 0) {
        run.status = "failed";
        run.errorCode = "EXECUTION_ERROR";
        run.errorMessage = failures.join("; ").slice(0, 600);
      } else {
        run.status = "completed";
      }
      this.store.upsertScheduledPlanRun(run);

      const fresh = this.store.getScheduledPlan(plan.id);
      if (fresh) {
        fresh.lastRunAtMs = startedAtMs;
        fresh.lastRunStatus = run.status;
        fresh.lastErrorCode = run.errorCode;
        fresh.lastErrorMessage = run.errorMessage;
        fresh.updatedAtMs = run.completedAtMs;
        this.store.upsertScheduledPlan(fresh);
      }
      return run;
    } finally {
      this.activePlanLocks.delete(plan.id);
      this.notifyChanged();
    }
  }

  private async executeSingleTarget(
    plan: ScheduledPlan,
    target: ScheduledPlanTargetEnv | null,
  ): Promise<{ conversationId?: string }> {
    if (this.executeTargetFn) {
      return await this.executeTargetFn(plan, target);
    }
    if (!this.agent) {
      throw new ScheduledPlanError("SCHEDULED_PLAN_RUNTIME_UNAVAILABLE", "Local execution service is temporarily unavailable", 503);
    }
    const header = target
      ? `[定时计划: ${plan.name}] 目标环境: ${target.label} (Profile ID: ${target.envId})`
      : `[定时计划: ${plan.name}]`;
    const prompt = `${header}\n${plan.instruction}`;
    const conv = this.agent.start(prompt);
    const deadline = this.now() + AGENT_WAIT_TIMEOUT_MS;
    while (this.now() < deadline) {
      const latest = this.agent.get(conv.id);
      if (!latest || latest.status !== "running") {
        if (latest?.status === "error" && latest.error) {
          throw new Error(latest.error);
        }
        return { conversationId: conv.id };
      }
      await new Promise((r) => setTimeout(r, AGENT_WAIT_POLL_MS));
    }
    return { conversationId: conv.id };
  }
}
