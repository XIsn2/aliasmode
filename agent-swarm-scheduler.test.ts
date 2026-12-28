import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AgentRunner, type AgentChat, type AgentToolSession } from "./agent-runner.ts";
import { AgentSwarmScheduler, parseMaxConcurrency, type AgentBatchRun } from "./agent-swarm-scheduler.ts";

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function makeMockSession(
  onCall: (name: string, args: Record<string, unknown>) => Promise<string>,
  onClose?: () => void,
): AgentToolSession {
  return {
    listTools: async () => [
      { name: "mlionix_browser_open", description: "open", inputSchema: { type: "object" } },
      { name: "mlionix_browser_close", description: "close", inputSchema: { type: "object" } },
      { name: "browser_navigate", description: "nav", inputSchema: { type: "object" } },
    ],
    callTool: async (name, args) => onCall(name, args),
    close: () => {
      onClose?.();
    },
  };
}

describe("AgentSwarmScheduler", () => {
  test("runs up to N workers concurrently with isolated sessions and closes all sessions afterward", async () => {
    let openSessions = 0;
    let closedSessions = 0;
    let activeNow = 0;
    let peakActive = 0;
    const closedProfiles: string[] = [];

    const scheduler = new AgentSwarmScheduler({
      openTools: () => {
        openSessions++;
        return makeMockSession(
          async (name, args) => {
            if (name === "mlionix_browser_open") {
              activeNow++;
              peakActive = Math.max(peakActive, activeNow);
              await delay(40);
              return JSON.stringify({ ok: true, profileId: args.profileId });
            }
            if (name === "mlionix_browser_close") {
              activeNow--;
              closedProfiles.push(String(args.profileId));
              return JSON.stringify({ ok: true });
            }
            return JSON.stringify({ ok: true });
          },
          () => {
            closedSessions++;
          },
        );
      },
      createWorkerChat: () => {
        const callCount = new Map<string, number>();
        return async (req) => {
          const userText = String(req.messages[1]?.content ?? "");
          const idMatch = userText.match(/"([^"]+)"/);
          const pid = idMatch?.[1] ?? "unknown";
          const n = (callCount.get(pid) ?? 0) + 1;
          callCount.set(pid, n);
          if (n === 1) {
            return {
              message: {
                role: "assistant",
                content: null,
                tool_calls: [{ id: `tc_${pid}_1`, type: "function", function: { name: "mlionix_browser_open", arguments: JSON.stringify({ profileId: pid }) } }],
              },
            };
          }
          return { message: { role: "assistant", content: `done ${pid}` } };
        };
      },
      getBackgroundSession: () => true,
      getFilesDir: () => tmpdir(),
      onBatchUpdate: () => {},
      staggerLaunchMs: 0,
    });

    const batch = await scheduler.dispatch({
      conversationId: "conv-1",
      profiles: ["p1", "p2", "p3", "p4", "p5", "p6"].map((id, i) => ({ id, no: String(i + 1) })),
      taskPrompt: "Check homepage",
      concurrency: 3,
      keepOpenAfterDone: false,
      maxRetries: 0,
    });

    expect(batch.status).toBe("completed");
    expect(batch.items.every((i) => i.status === "succeeded")).toBe(true);
    expect(peakActive).toBe(3);
    expect(openSessions).toBe(3);
    expect(closedSessions).toBe(3);
    expect(closedProfiles.sort()).toEqual(["p1", "p2", "p3", "p4", "p5", "p6"]);
  });

  test("respects keepOpenAfterDone=true and does not close browsers on finish", async () => {
    const closedProfiles: string[] = [];
    const scheduler = new AgentSwarmScheduler({
      openTools: () =>
        makeMockSession(async (name, args) => {
          if (name === "mlionix_browser_close") closedProfiles.push(String(args.profileId));
          return JSON.stringify({ ok: true });
        }),
      createWorkerChat: () => async () => ({ message: { role: "assistant", content: "ok" } }),
      getBackgroundSession: () => true,
      getFilesDir: () => tmpdir(),
      onBatchUpdate: () => {},
      staggerLaunchMs: 0,
    });

    const batch = await scheduler.dispatch({
      conversationId: "conv-2",
      profiles: [{ id: "p1" }, { id: "p2" }],
      taskPrompt: "Keep open",
      concurrency: 2,
      keepOpenAfterDone: true,
    });

    expect(batch.status).toBe("completed");
    expect(closedProfiles).toEqual([]);
  });

  test("isolates failures, retries once automatically, and supports retryFailed recovery", async () => {
    const attempts = new Map<string, number>();
    let allowP2 = false;

    const scheduler = new AgentSwarmScheduler({
      openTools: () => makeMockSession(async () => JSON.stringify({ ok: true })),
      createWorkerChat: () => async (req) => {
        const userText = String(req.messages[1]?.content ?? "");
        const pid = userText.match(/"([^"]+)"/)?.[1] ?? "unknown";
        const count = (attempts.get(pid) ?? 0) + 1;
        attempts.set(pid, count);
        if (pid === "p2" && !allowP2) {
          throw new Error("transient network failure");
        }
        return { message: { role: "assistant", content: `ok ${pid}` } };
      },
      getBackgroundSession: () => true,
      getFilesDir: () => tmpdir(),
      onBatchUpdate: () => {},
      staggerLaunchMs: 0,
    });

    const first = await scheduler.dispatch({
      conversationId: "conv-3",
      profiles: [{ id: "p1" }, { id: "p2" }, { id: "p3" }],
      taskPrompt: "Run check",
      concurrency: 2,
      keepOpenAfterDone: false,
      maxRetries: 1,
    });

    expect(first.status).toBe("completed");
    expect(first.items.find((i) => i.profileId === "p1")?.status).toBe("succeeded");
    expect(first.items.find((i) => i.profileId === "p3")?.status).toBe("succeeded");
    expect(first.items.find((i) => i.profileId === "p2")?.status).toBe("failed");
    expect(attempts.get("p2")).toBe(2); // initial + 1 automatic retry

    allowP2 = true;
    scheduler.retryFailed(first.id);
    await delay(120);
    const afterRetry = scheduler.get(first.id);
    expect(afterRetry?.items.find((i) => i.profileId === "p2")?.status).toBe("succeeded");
  });

  test("marks NEEDS_HUMAN without closing its browser and does not block other profiles", async () => {
    const closedProfiles: string[] = [];
    const scheduler = new AgentSwarmScheduler({
      openTools: () =>
        makeMockSession(async (name, args) => {
          if (name === "mlionix_browser_close") closedProfiles.push(String(args.profileId));
          return JSON.stringify({ ok: true });
        }),
      createWorkerChat: () => async (req) => {
        const userText = String(req.messages[1]?.content ?? "");
        const pid = userText.match(/"([^"]+)"/)?.[1] ?? "unknown";
        if (pid === "p1") {
          return { message: { role: "assistant", content: "NEEDS_HUMAN: 遇到短信验证码" } };
        }
        return { message: { role: "assistant", content: "完成" } };
      },
      getBackgroundSession: () => true,
      getFilesDir: () => tmpdir(),
      onBatchUpdate: () => {},
      staggerLaunchMs: 0,
    });

    const batch = await scheduler.dispatch({
      conversationId: "conv-4",
      profiles: [{ id: "p1" }, { id: "p2" }, { id: "p3" }],
      taskPrompt: "Login check",
      concurrency: 1,
      keepOpenAfterDone: false,
    });

    expect(batch.status).toBe("completed");
    expect(batch.items.find((i) => i.profileId === "p1")?.status).toBe("needs_human");
    expect(batch.items.find((i) => i.profileId === "p1")?.summary).toContain("验证码");
    expect(batch.items.find((i) => i.profileId === "p2")?.status).toBe("succeeded");
    expect(batch.items.find((i) => i.profileId === "p3")?.status).toBe("succeeded");
    expect(closedProfiles).not.toContain("p1");
    expect(closedProfiles.sort()).toEqual(["p2", "p3"]);
  });

  test("supports pause/resume, cancel, and 429 exponential backoff retry", async () => {
    let chatCalls = 0;
    const snapshots: AgentBatchRun[] = [];
    const scheduler = new AgentSwarmScheduler({
      openTools: () => makeMockSession(async () => JSON.stringify({ ok: true })),
      createWorkerChat: () => async () => {
        chatCalls++;
        if (chatCalls === 1) throw new Error("HTTP 429 rate limit exceeded");
        await delay(20);
        return { message: { role: "assistant", content: "ok after retry" } };
      },
      getBackgroundSession: () => true,
      getFilesDir: () => tmpdir(),
      onBatchUpdate: (b) => snapshots.push(b),
      staggerLaunchMs: 0,
      rateLimitBaseDelayMs: 50,
    });

    const p = scheduler.dispatch({
      conversationId: "conv-5",
      profiles: [{ id: "p1" }, { id: "p2" }],
      taskPrompt: "Rate limited task",
      concurrency: 1,
      keepOpenAfterDone: false,
      maxRetries: 0,
    });
    scheduler.pause(snapshots[0]!.id);
    await delay(30);
    expect(scheduler.get(snapshots[0]!.id)?.status).toBe("paused");
    scheduler.resume(snapshots[0]!.id);
    const done = await p;
    expect(done.status).toBe("completed");
    expect(done.items.every((i) => i.status === "succeeded")).toBe(true);
    expect(chatCalls).toBe(3); // 1 failed 429 + 2 succeeded

    const cancelSnaps: AgentBatchRun[] = [];
    const cancelScheduler = new AgentSwarmScheduler({
      openTools: () => makeMockSession(async () => JSON.stringify({ ok: true })),
      createWorkerChat: () => async (_req, signal) => {
        await delay(500);
        if (signal.aborted) throw new Error("aborted");
        return { message: { role: "assistant", content: "late" } };
      },
      getBackgroundSession: () => true,
      getFilesDir: () => tmpdir(),
      onBatchUpdate: (b) => cancelSnaps.push(b),
      staggerLaunchMs: 0,
    });
    const cp = cancelScheduler.dispatch({
      conversationId: "conv-c",
      profiles: [{ id: "p1" }, { id: "p2" }, { id: "p3" }],
      taskPrompt: "Cancel me",
      concurrency: 1,
      keepOpenAfterDone: false,
    });
    await delay(20);
    cancelScheduler.cancel(cancelSnaps[0]!.id);
    const cancelled = await cp;
    expect(cancelled.status).toBe("cancelled");
  });

  test("AgentRunner clamps maxConcurrency, persists keepBrowserOpenAfterBatch, and routes Workers to modelRoles.executor", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mlionix-swarm-runner-"));
    const modelsUsed: string[] = [];
    try {
      const runner = new AgentRunner({
        root: dir,
        scope: () => "local",
        openTools: () => makeMockSession(async () => JSON.stringify({ ok: true })),
        ownChat: (cfg) => {
          modelsUsed.push(cfg.model);
          return (async (req) => {
            const sys = String(req.messages[0]?.content ?? "");
            if (sys.includes("parallel worker agent")) {
              return { message: { role: "assistant", content: `worker(${cfg.model}) ok` } };
            }
            const hasBatchToolResult = req.messages.some((m) => m.role === "tool");
            if (!hasBatchToolResult) {
              return {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [{
                    id: "tc_batch",
                    type: "function",
                    function: {
                      name: "mlionix_dispatch_batch",
                      arguments: JSON.stringify({
                        profileIds: ["p1", "p2"],
                        profiles: [{ id: "p1", no: "1", name: "Env 1" }, { id: "p2", no: "2", name: "Env 2" }],
                        taskPrompt: "Say hi",
                      }),
                    },
                  }],
                },
              };
            }
            return { message: { role: "assistant", content: "All done" } };
          }) as AgentChat;
        },
        trash: async () => ({ ok: true }),
        batchStaggerLaunchMs: 0,
      });

      expect(parseMaxConcurrency(0)).toBe(1);
      expect(parseMaxConcurrency(99)).toBe(15);
      expect(parseMaxConcurrency(12)).toBe(12);

      const saved0 = runner.saveSettings({
        source: "own",
        baseUrl: "http://127.0.0.1:11434/v1",
        model: "main-model",
        modelRoles: { executor: "fast-worker-model" },
        maxConcurrency: 99,
        keepBrowserOpenAfterBatch: true,
      });
      expect(saved0.maxConcurrency).toBe(15);
      expect(saved0.keepBrowserOpenAfterBatch).toBe(true);

      const saved1 = runner.saveSettings({ maxConcurrency: 0 });
      expect(saved1.maxConcurrency).toBe(1);

      runner.saveSettings({ maxConcurrency: 5, keepBrowserOpenAfterBatch: false });

      const started = runner.start("Run on p1 and p2");
      for (let i = 0; i < 60; i++) {
        await delay(30);
        const cur = runner.get(started.id);
        if (cur.status !== "running") break;
      }
      const finalConv = runner.get(started.id);
      expect(finalConv.status).toBe("idle");
      expect(finalConv.batches?.length).toBe(1);
      expect(finalConv.batches?.[0]?.concurrency).toBe(5);
      expect(finalConv.batches?.[0]?.status).toBe("completed");
      expect(modelsUsed).toContain("main-model");
      expect(modelsUsed).toContain("fast-worker-model");
      await runner.shutdown();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("never auto-closes user-opened browsers (alreadyOpen=true) even when keepOpenAfterDone=false", async () => {
    const closedProfiles: string[] = [];
    const attempts = new Map<string, number>();

    const scheduler = new AgentSwarmScheduler({
      openTools: () =>
        makeMockSession(async (name, args) => {
          if (name === "mlionix_browser_open") {
            const pid = String(args.profileId);
            return JSON.stringify({
              ok: true,
              profileId: pid,
              alreadyOpen: pid === "p-user",
              ws: "ws://127.0.0.1:9222/devtools/browser/test",
              port: 9222,
            });
          }
          if (name === "mlionix_browser_close") {
            closedProfiles.push(String(args.profileId));
            return JSON.stringify({ ok: true });
          }
          return JSON.stringify({ ok: true });
        }),
      createWorkerChat: () => async (req) => {
        const userText = String(req.messages[1]?.content ?? "");
        const pid = userText.match(/"([^"]+)"/)?.[1] ?? "unknown";
        const n = (attempts.get(pid) ?? 0) + 1;
        attempts.set(pid, n);
        if (n === 1) {
          return {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [{
                id: `tc_open_${pid}`,
                type: "function",
                function: {
                  name: "mlionix_browser_open",
                  arguments: JSON.stringify({ profileId: pid }),
                },
              }],
            },
          };
        }
        // Fail once on p-user after opening to ensure retry cleanup also preserves user window.
        if (pid === "p-user" && n === 2) {
          throw new Error("simulated transient error after open");
        }
        return { message: { role: "assistant", content: `done ${pid}` } };
      },
      getBackgroundSession: () => true,
      getFilesDir: () => tmpdir(),
      onBatchUpdate: () => {},
      staggerLaunchMs: 0,
    });

    const batch = await scheduler.dispatch({
      conversationId: "conv-already-open",
      profiles: [{ id: "p-user", no: "21" }, { id: "p-ai", no: "1" }],
      taskPrompt: "Inspect page",
      concurrency: 2,
      keepOpenAfterDone: false,
      maxRetries: 1,
    });

    expect(batch.status).toBe("completed");
    expect(batch.items.find((i) => i.profileId === "p-user")?.status).toBe("succeeded");
    expect(batch.items.find((i) => i.profileId === "p-ai")?.status).toBe("succeeded");
    expect(closedProfiles).not.toContain("p-user");
    expect(closedProfiles).toEqual(["p-ai"]);
  });
});
