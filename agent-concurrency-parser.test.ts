import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseRequestedConcurrencyFromPrompt } from "./agent-concurrency-parser.ts";
import { AgentRunner, type AgentChat, type AgentToolSession } from "./agent-runner.ts";

function makeMockSession(): AgentToolSession {
  return {
    listTools: async () => [
      { name: "mlionix_browser_open", description: "open", inputSchema: { type: "object" } },
    ],
    callTool: async () => JSON.stringify({ ok: true }),
    close: () => {},
  };
}

const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe("parseRequestedConcurrencyFromPrompt", () => {
  test("parses Arabic numerals before thread/concurrency keywords", () => {
    expect(parseRequestedConcurrencyFromPrompt("用10线程执行这批环境")).toBe(10);
    expect(parseRequestedConcurrencyFromPrompt("开启 8 个线程跑任务")).toBe(8);
    expect(parseRequestedConcurrencyFromPrompt("请用5并发模式处理")).toBe(5);
    expect(parseRequestedConcurrencyFromPrompt("3路并行")).toBe(3);
    expect(parseRequestedConcurrencyFromPrompt("run with 4 threads")).toBe(4);
    expect(parseRequestedConcurrencyFromPrompt("use 6-thread mode")).toBe(6);
  });

  test("parses keywords before Arabic numerals", () => {
    expect(parseRequestedConcurrencyFromPrompt("把线程数改为6")).toBe(6);
    expect(parseRequestedConcurrencyFromPrompt("并发数调整为 9")).toBe(9);
    expect(parseRequestedConcurrencyFromPrompt("concurrency=12")).toBe(12);
    expect(parseRequestedConcurrencyFromPrompt("threads: 11")).toBe(11);
  });

  test("parses Chinese numerals including compound 11-15 and single/dual", () => {
    expect(parseRequestedConcurrencyFromPrompt("切到单线程")).toBe(1);
    expect(parseRequestedConcurrencyFromPrompt("使用双线程执行")).toBe(2);
    expect(parseRequestedConcurrencyFromPrompt("用五线程运行")).toBe(5);
    expect(parseRequestedConcurrencyFromPrompt("用十线程跑完")).toBe(10);
    expect(parseRequestedConcurrencyFromPrompt("用十二线程跑")).toBe(12);
    expect(parseRequestedConcurrencyFromPrompt("开启十五个线程")).toBe(15);
  });

  test("clamps positive overflow to 15 and respects negation + last mention", () => {
    expect(parseRequestedConcurrencyFromPrompt("用25线程执行")).toBe(15);
    expect(parseRequestedConcurrencyFromPrompt("不要用5线程")).toBeNull();
    expect(parseRequestedConcurrencyFromPrompt("别用3线程，改用10线程")).toBe(10);
    expect(parseRequestedConcurrencyFromPrompt("先说5线程，最终还是8线程吧")).toBe(8);
    expect(parseRequestedConcurrencyFromPrompt("不要用3线程")).toBeNull();
  });

  test("returns null when no explicit thread count is mentioned", () => {
    expect(parseRequestedConcurrencyFromPrompt("打开环境1-10")).toBeNull();
    expect(parseRequestedConcurrencyFromPrompt("执行10个环境")).toBeNull();
    expect(parseRequestedConcurrencyFromPrompt("开启多线程模式")).toBeNull();
    expect(parseRequestedConcurrencyFromPrompt("等待10秒后刷新")).toBeNull();
    expect(parseRequestedConcurrencyFromPrompt("用0线程")).toBeNull();
  });
});

describe("AgentRunner auto-syncs maxConcurrency", () => {
  test("start/send prompt and mlionix_dispatch_batch args.concurrency both persist maxConcurrency", async () => {
    const dir = mkdtempSync(join(tmpdir(), "mlionix-conc-sync-"));
    try {
      const runner = new AgentRunner({
        root: dir,
        scope: () => "local",
        openTools: () => makeMockSession(),
        ownChat: () =>
          (async (req) => {
            const sys = String(req.messages[0]?.content ?? "");
            if (sys.includes("parallel worker agent")) {
              return { message: { role: "assistant", content: "worker ok" } };
            }
            const lastUser = [...req.messages].reverse().find((m) => m.role === "user");
            const userText = String(lastUser?.content ?? "");
            const hasTool = req.messages.some((m) => m.role === "tool");
            if (userText.includes("派发7") && !hasTool) {
              return {
                message: {
                  role: "assistant",
                  content: null,
                  tool_calls: [{
                    id: "tc_7",
                    type: "function",
                    function: {
                      name: "mlionix_dispatch_batch",
                      arguments: JSON.stringify({
                        profileIds: ["p1"],
                        profiles: [{ id: "p1", no: "1", name: "Env 1" }],
                        taskPrompt: "Check",
                        concurrency: 7,
                      }),
                    },
                  }],
                },
              };
            }
            return { message: { role: "assistant", content: "ok" } };
          }) as AgentChat,
        trash: async () => ({ ok: true }),
        batchStaggerLaunchMs: 0,
      });

      runner.saveSettings({
        source: "own",
        baseUrl: "http://127.0.0.1:11434/v1",
        model: "test-model",
        maxConcurrency: 2,
      });
      expect(runner.settingsView().maxConcurrency).toBe(2);

      // 1. Prompt auto-sync on start()
      const conv = runner.start("用10线程执行这批环境");
      expect(runner.settingsView().maxConcurrency).toBe(10);
      for (let i = 0; i < 60; i++) {
        await delay(20);
        if (runner.get(conv.id).status !== "running") break;
      }

      // 2. Prompt auto-sync on send()
      runner.send(conv.id, "切到三线程");
      expect(runner.settingsView().maxConcurrency).toBe(3);
      for (let i = 0; i < 60; i++) {
        await delay(20);
        if (runner.get(conv.id).status !== "running") break;
      }

      // 3. Tool dispatch concurrency auto-sync (LLM passes concurrency: 7 without number-keyword in prompt)
      runner.send(conv.id, "派发7");
      for (let i = 0; i < 60; i++) {
        await delay(25);
        if (runner.get(conv.id).status !== "running") break;
      }
      expect(runner.settingsView().maxConcurrency).toBe(7);

      await runner.shutdown();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
