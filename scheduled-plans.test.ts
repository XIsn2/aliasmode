import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { ProfileStore } from "./store.ts";
import {
  ScheduledPlanError,
  ScheduledPlanService,
  computeNextRunAtMs,
  validateSchedule,
} from "./scheduled-plans.ts";
import { handleUiRequest } from "./ui.ts";
import type { Launcher } from "./launcher.ts";

function makeTempStore(): { store: ProfileStore; cleanup: () => void } {
  const dir = mkdtempSync(join(tmpdir(), "mlionix-sp-test-"));
  const store = new ProfileStore(join(dir, "profiles.db"));
  return {
    store,
    cleanup: () => {
      try { store.close(); } catch {}
      try { rmSync(dir, { recursive: true, force: true }); } catch {}
    },
  };
}

describe("scheduled-plans: schedule validation & 6 frequencies", () => {
  test("computes nextRunAtMs for hourly, daily, weekly, monthly, yearly, and once", () => {
    // 2026-06-15 10:20:00 local time (Monday)
    const base = new Date(2026, 5, 15, 10, 20, 0, 0).getTime();

    const hourly = computeNextRunAtMs({ frequency: "hourly", minute: 15 }, base);
    expect(hourly).toBe(new Date(2026, 5, 15, 11, 15, 0, 0).getTime());

    const daily = computeNextRunAtMs({ frequency: "daily", hour: 9, minute: 30 }, base);
    expect(daily).toBe(new Date(2026, 5, 16, 9, 30, 0, 0).getTime());

    // Wednesday = 3 -> 2026-06-17
    const weekly = computeNextRunAtMs({ frequency: "weekly", weekdays: [3], hour: 8, minute: 0 }, base);
    expect(weekly).toBe(new Date(2026, 5, 17, 8, 0, 0, 0).getTime());

    // Monthly 31st in February clamps to Feb 28 (non-leap 2026)
    const febBase = new Date(2026, 1, 1, 8, 0, 0, 0).getTime();
    const monthly = computeNextRunAtMs({ frequency: "monthly", days: [31], hour: 9, minute: 0 }, febBase);
    expect(monthly).toBe(new Date(2026, 1, 28, 9, 0, 0, 0).getTime());

    const yearly = computeNextRunAtMs({ frequency: "yearly", month: 1, day: 1, hour: 0, minute: 0 }, base);
    expect(yearly).toBe(new Date(2027, 0, 1, 0, 0, 0, 0).getTime());

    const onceFuture = computeNextRunAtMs({ frequency: "once", year: 2026, month: 6, day: 20, hour: 14, minute: 0 }, base);
    expect(onceFuture).toBe(new Date(2026, 5, 20, 14, 0, 0, 0).getTime());

    const oncePast = computeNextRunAtMs({ frequency: "once", year: 2026, month: 6, day: 10, hour: 14, minute: 0 }, base);
    expect(oncePast).toBeNull();
  });

  test("rejects past one-time schedule and invalid inputs", () => {
    const base = new Date(2026, 5, 15, 10, 20, 0, 0).getTime();
    expect(() =>
      validateSchedule({ frequency: "once", year: 2026, month: 6, day: 15, hour: 10, minute: 0 }, base, true),
    ).toThrow(ScheduledPlanError);
    expect(() => validateSchedule({ frequency: "hourly", minute: 75 }, base, true)).toThrow(ScheduledPlanError);
    expect(() => validateSchedule({ frequency: "weekly", weekdays: [], hour: 9, minute: 0 }, base, true)).toThrow(
      ScheduledPlanError,
    );
  });
});

describe("scheduled-plans: service lifecycle, locks, crash recovery & timezone", () => {
  test("CRUD, deduplicates targets, enforces run lock, and supports pause/resume", async () => {
    const { store, cleanup } = makeTempStore();
    try {
      let nowMs = new Date(2026, 5, 15, 10, 0, 0, 0).getTime();
      let releaseRun!: () => void;
      const runGate = new Promise<void>((resolve) => {
        releaseRun = resolve;
      });
      let startedCalls = 0;

      const svc = new ScheduledPlanService({
        store,
        now: () => nowMs,
        getTimezone: () => "Asia/Shanghai",
        executeTarget: async (_plan, target) => {
          startedCalls++;
          await runGate;
          return { conversationId: `conv-${target?.envId ?? "default"}` };
        },
      });

      const created = svc.createPlan({
        name: "Daily check",
        schedule: { frequency: "daily", hour: 11, minute: 0 },
        executionMode: "parallel",
        missedPolicy: "skip",
        targetEnvironments: [
          { id: "p1", label: "Env 1", environmentKind: "browser", envId: "p1" },
          { id: "p1", label: "Env 1 dup", environmentKind: "browser", envId: "p1" },
          { id: "p2", label: "Env 2", environmentKind: "browser", envId: "p2" },
        ],
        instruction: "Check dashboard",
      });
      expect(created.targetEnvironments.length).toBe(2);
      expect(created.status).toBe("active");
      expect(created.nextRunAtMs).toBe(new Date(2026, 5, 15, 11, 0, 0, 0).getTime());

      // Start manual run and verify concurrent run is blocked by per-plan lock
      const runPromise = svc.runPlanNow(created.id);
      await new Promise((r) => setTimeout(r, 15));
      expect(startedCalls).toBe(2);

      let lockErr: unknown = null;
      try {
        await svc.runPlanNow(created.id);
      } catch (err) {
        lockErr = err;
      }
      expect(lockErr).toBeInstanceOf(ScheduledPlanError);
      expect((lockErr as ScheduledPlanError).code).toBe("SCHEDULED_PLAN_ALREADY_RUNNING");

      releaseRun();
      const finishedRun = await runPromise;
      expect(finishedRun.status).toBe("completed");
      expect(finishedRun.conversationIds).toEqual(["conv-p1", "conv-p2"]);

      // Pause & resume
      const paused = svc.pausePlan(created.id);
      expect(paused.status).toBe("paused");
      const resumed = svc.resumePlan(created.id);
      expect(resumed.status).toBe("active");

      // Timezone recomputation
      const tzCount = svc.recomputeForTimezoneChange("America/Los_Angeles");
      expect(tzCount).toBe(1);
      expect(svc.getPlan(created.id)?.timezone).toBe("America/Los_Angeles");

      svc.stop();
    } finally {
      cleanup();
    }
  });

  test("marks running runs as runtime_interrupted on startup recovery and skips missed occurrence", () => {
    const { store, cleanup } = makeTempStore();
    try {
      const startMs = new Date(2026, 5, 15, 8, 0, 0, 0).getTime();
      const svc1 = new ScheduledPlanService({
        store,
        now: () => startMs,
        getTimezone: () => "UTC",
      });
      const plan = svc1.createPlan({
        name: "Hourly sync",
        schedule: { frequency: "hourly", minute: 30 },
        executionMode: "serial",
        missedPolicy: "skip",
        targetEnvironments: [{ id: "p1", label: "Env 1", environmentKind: "browser", envId: "p1" }],
        instruction: "Sync status",
      });
      // Simulate an in-flight run persisted before crash
      store.upsertScheduledPlanRun({
        runId: "run-crashed-1",
        planId: plan.id,
        planName: plan.name,
        triggerKind: "scheduled",
        status: "running",
        startedAtMs: startMs,
        completedAtMs: null,
        conversationIds: [],
        errorCode: "",
        errorMessage: "",
      });

      // Restart 3 hours later
      const restartMs = startMs + 3 * 3600_000;
      const svc2 = new ScheduledPlanService({
        store,
        now: () => restartMs,
        getTimezone: () => "UTC",
      });
      svc2.recoverPersistedState();

      const runs = svc2.listRuns(plan.id);
      expect(runs[0]?.status).toBe("interrupted");
      expect(runs[0]?.errorCode).toBe("runtime_interrupted");

      const refreshed = svc2.getPlan(plan.id)!;
      expect(refreshed.lastErrorCode).toBe("missed_late");
      expect(refreshed.nextRunAtMs).toBeGreaterThan(restartMs);
      svc2.stop();
    } finally {
      cleanup();
    }
  });

  test("HTTP /ui/api/scheduled-plans CRUD routes work end-to-end", async () => {
    const { store, cleanup } = makeTempStore();
    try {
      const svc = new ScheduledPlanService({
        store,
        now: () => new Date(2026, 5, 15, 10, 0, 0, 0).getTime(),
        getTimezone: () => "UTC",
        executeTarget: async () => ({ conversationId: "conv-http-1" }),
      });
      const fakeLauncher = {} as Launcher;
      const baseHeaders = {
        Host: "127.0.0.1:41900",
        Origin: "http://127.0.0.1:41900",
        "Content-Type": "application/json",
      };

      // POST create
      const createRes = await handleUiRequest(
        new Request("http://127.0.0.1:41900/ui/api/scheduled-plans", {
          method: "POST",
          headers: baseHeaders,
          body: JSON.stringify({
            name: "HTTP Plan",
            schedule: { frequency: "daily", hour: 12, minute: 0 },
            executionMode: "parallel",
            missedPolicy: "skip",
            targetEnvironments: [{ id: "p1", label: "Env 1", environmentKind: "browser", envId: "p1" }],
            instruction: "Run HTTP check",
          }),
        }),
        fakeLauncher,
        store,
        null,
        { scheduledPlans: svc },
      );
      expect(createRes?.status).toBe(201);
      const createdBody = (await createRes!.json()) as { ok: boolean; plan: { id: string; name: string } };
      expect(createdBody.ok).toBe(true);
      const id = createdBody.plan.id;

      // GET list
      const listRes = await handleUiRequest(
        new Request("http://127.0.0.1:41900/ui/api/scheduled-plans", { headers: { Host: "127.0.0.1:41900" } }),
        fakeLauncher,
        store,
        null,
        { scheduledPlans: svc },
      );
      expect(listRes?.status).toBe(200);
      const listBody = (await listRes!.json()) as { ok: boolean; plans: Array<{ id: string }> };
      expect(listBody.plans.some((p) => p.id === id)).toBe(true);

      // POST run-now
      const runRes = await handleUiRequest(
        new Request(`http://127.0.0.1:41900/ui/api/scheduled-plans/${id}/run-now`, {
          method: "POST",
          headers: baseHeaders,
          body: "{}",
        }),
        fakeLauncher,
        store,
        null,
        { scheduledPlans: svc },
      );
      expect(runRes?.status).toBe(200);
      const runBody = (await runRes!.json()) as { ok: boolean; run: { conversationIds: string[] } };
      expect(runBody.run.conversationIds).toEqual(["conv-http-1"]);

      // DELETE
      const delRes = await handleUiRequest(
        new Request(`http://127.0.0.1:41900/ui/api/scheduled-plans/${id}`, {
          method: "DELETE",
          headers: baseHeaders,
          body: "{}",
        }),
        fakeLauncher,
        store,
        null,
        { scheduledPlans: svc },
      );
      expect(delRes?.status).toBe(200);
      expect(svc.getPlan(id)).toBeNull();
      svc.stop();
    } finally {
      cleanup();
    }
  });

  test("accepts more than 100 target environments (up to 5000)", () => {
    const { store, cleanup } = makeTempStore();
    try {
      const svc = new ScheduledPlanService({
        store,
        now: () => new Date(2026, 5, 15, 10, 0, 0, 0).getTime(),
        getTimezone: () => "Asia/Shanghai",
      });
      const targetEnvironments = Array.from({ length: 150 }, (_, i) => ({
        id: `p${i + 1}`,
        label: `#${i + 1} Env ${i + 1}`,
        environmentKind: "browser" as const,
        envId: `p${i + 1}`,
      }));
      const created = svc.createPlan({
        name: "Large Batch Plan",
        schedule: { frequency: "daily", hour: 9, minute: 0 },
        executionMode: "parallel",
        missedPolicy: "skip",
        targetEnvironments,
        instruction: "Run across 150 main profiles",
      });
      expect(created.targetEnvironments.length).toBe(150);
      expect(svc.getPlan(created.id)?.targetEnvironments.length).toBe(150);
      svc.stop();
    } finally {
      cleanup();
    }
  });
});
