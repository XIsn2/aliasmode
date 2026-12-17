import { agentRequest } from "../api.ts";

// ---- Scheduled Plans ------------------------------------------------------------
export type ScheduledPlanFrequency = "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "once";
export type ScheduledPlanStatus = "active" | "paused" | "completed" | "expired";
export type ScheduledPlanExecutionMode = "parallel" | "serial";
export type ScheduledPlanMissedPolicy = "skip" | "catch_up";

export interface ScheduledPlanSchedule {
  frequency: ScheduledPlanFrequency;
  minute: number;
  hour?: number;
  weekdays?: number[];
  days?: number[];
  month?: number;
  day?: number;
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

export interface ScheduledPlanInput {
  name: string;
  schedule: ScheduledPlanSchedule;
  executionMode: ScheduledPlanExecutionMode;
  targetEnvironments: ScheduledPlanTargetEnv[];
  instruction: string;
  missedPolicy: ScheduledPlanMissedPolicy;
  status?: "active" | "paused";
}

export async function fetchScheduledPlans(): Promise<ScheduledPlan[]> {
  return (await agentRequest("/ui/api/scheduled-plans")).plans ?? [];
}

export async function createScheduledPlan(input: ScheduledPlanInput): Promise<ScheduledPlan> {
  return (await agentRequest("/ui/api/scheduled-plans", {
    method: "POST",
    body: JSON.stringify(input),
  })).plan;
}

export async function updateScheduledPlan(id: string, input: Partial<ScheduledPlanInput>): Promise<ScheduledPlan> {
  return (await agentRequest(`/ui/api/scheduled-plans/${encodeURIComponent(id)}`, {
    method: "PUT",
    body: JSON.stringify(input),
  })).plan;
}

export async function deleteScheduledPlan(id: string): Promise<void> {
  await agentRequest(`/ui/api/scheduled-plans/${encodeURIComponent(id)}`, {
    method: "DELETE",
    body: "{}",
  });
}

export async function pauseScheduledPlan(id: string): Promise<ScheduledPlan> {
  return (await agentRequest(`/ui/api/scheduled-plans/${encodeURIComponent(id)}/pause`, {
    method: "POST",
    body: "{}",
  })).plan;
}

export async function resumeScheduledPlan(id: string): Promise<ScheduledPlan> {
  return (await agentRequest(`/ui/api/scheduled-plans/${encodeURIComponent(id)}/resume`, {
    method: "POST",
    body: "{}",
  })).plan;
}

export async function runScheduledPlanNow(id: string): Promise<{ run: ScheduledPlanRun; plan: ScheduledPlan | null }> {
  const body = await agentRequest(`/ui/api/scheduled-plans/${encodeURIComponent(id)}/run-now`, {
    method: "POST",
    body: "{}",
  });
  return { run: body.run, plan: body.plan ?? null };
}

export async function fetchScheduledPlanRuns(planId?: string, limit = 30): Promise<ScheduledPlanRun[]> {
  const path = planId
    ? `/ui/api/scheduled-plans/${encodeURIComponent(planId)}/runs?limit=${limit}`
    : `/ui/api/scheduled-plans/runs?limit=${limit}`;
  return (await agentRequest(path)).runs ?? [];
}
