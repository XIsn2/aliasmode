import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { AgentRunner, classifyHighRiskTool, type AgentChat, type AgentToolSession } from "./agent-runner.ts";
import { ProfileStore } from "./store.ts";
import { handleUiRequest } from "./ui.ts";
import type { Launcher } from "./launcher.ts";

function makeTempEnv() {
  const dir = mkdtempSync(join(tmpdir(), "mlionix-commander-test-"));
  const store = new ProfileStore(join(dir, "profiles.db"));
  return {
    dir,
    store,
    cleanup: () => {
      try { store.close(); } catch {}
      try { rmSync(dir, { recursive: true, force: true }); } catch {}
    },
  };
}

describe("agent-commander (Phase 2B): high-risk approval, settings, rename & stream attach", () => {
  test("classifies high-risk tools accurately", () => {
    expect(classifyHighRiskTool("delete_profile")).toBeTruthy();
    expect(classifyHighRiskTool("browser_evaluate")).toBeTruthy();
    expect(classifyHighRiskTool("browser_run_code")).toBeTruthy();
    expect(classifyHighRiskTool("export_cookies")).toBeTruthy();
    expect(classifyHighRiskTool("mlionix_profiles_list")).toBeNull();
  });

  test("pauses on high-risk tool, supports deny without crashing, and logs redacted audit", async () => {
    const { dir, cleanup } = makeTempEnv();
    try {
      const audits: Array<{ action: string; status: string; detail: Record<string, unknown> }> = [];
      let turn = 0;
      let executedEval = 0;

      const chat: AgentChat = async () => {
        turn++;
        if (turn === 1) {
          return {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [{
                id: "call_1",
                type: "function",
                function: {
                  name: "browser_evaluate",
                  arguments: JSON.stringify({ script: "document.title", password: "secret-value" }),
                },
              }],
            },
          };
        }
        return { message: { role: "assistant", content: "Understood, I skipped running JS." } };
      };

      const tools: AgentToolSession = {
        listTools: async () => [{ name: "browser_evaluate", description: "eval js" }],
        callTool: async () => {
          executedEval++;
          return "ok";
        },
        close: () => {},
      };

      const runner = new AgentRunner({
        root: dir,
        scope: () => "local",
        openTools: () => tools,
        cloudChat: () => chat,
        trash: async () => ({}),
        defaultRequireToolApproval: true,
        approvalTimeoutMs: 10_000,
        onAudit: (ev) => audits.push({ action: ev.action, status: ev.status, detail: ev.detail }),
      });

      const conv = runner.start("Run js on page");
      // Wait for pendingApproval to appear
      let pendingId = "";
      for (let i = 0; i < 40; i++) {
        const cur = runner.get(conv.id);
        if (cur.pendingApproval) {
          pendingId = cur.pendingApproval.approvalId;
          expect(cur.pendingApproval.argsSummary).toContain("[REDACTED]");
          expect(cur.pendingApproval.argsSummary).not.toContain("secret-value");
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(pendingId).toBeTruthy();

      // Deny via respondToToolApproval
      const resp = runner.respondToToolApproval(conv.id, pendingId, "deny");
      expect(resp.ok).toBe(true);
      expect(resp.decision).toBe("deny");

      // Wait for conversation to finish cleanly
      for (let i = 0; i < 40; i++) {
        const cur = runner.get(conv.id);
        if (cur.status === "idle") break;
        await new Promise((r) => setTimeout(r, 20));
      }
      const finalConv = runner.get(conv.id);
      expect(finalConv.status).toBe("idle");
      expect(executedEval).toBe(0);
      expect(finalConv.messages.some((m) => m.role === "assistant" && (m.content ?? "").includes("skipped running JS"))).toBe(true);
      expect(audits.length).toBe(1);
      expect(audits[0]?.action).toBe("agent.tool_approval.deny");
      expect(audits[0]?.status).toBe("denied");
      await runner.shutdown();
    } finally {
      cleanup();
    }
  });

  test("supports always_allow per session, settings persistence, rename, and HTTP routes", async () => {
    const { dir, store, cleanup } = makeTempEnv();
    try {
      let turn = 0;
      let evalCalls = 0;
      const chat: AgentChat = async () => {
        turn++;
        if (turn <= 2) {
          return {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [{
                id: `call_${turn}`,
                type: "function",
                function: { name: "browser_evaluate", arguments: JSON.stringify({ n: turn }) },
              }],
            },
          };
        }
        return { message: { role: "assistant", content: "Done both evals." } };
      };
      const tools: AgentToolSession = {
        listTools: async () => [{ name: "browser_evaluate" }],
        callTool: async () => {
          evalCalls++;
          return `eval-${evalCalls}`;
        },
        close: () => {},
      };
      const runner = new AgentRunner({
        root: dir,
        scope: () => "local",
        openTools: () => tools,
        cloudChat: () => chat,
        trash: async () => ({}),
        defaultRequireToolApproval: true,
      });

      // Save extended settings
      const saved = runner.saveSettings({
        source: "mlionix",
        modelRoles: { planner: "deepseek-r1", executor: "deepseek-v3" },
        browserUseConfig: { maxSteps: 25, maxFailures: 3, useThinking: false },
        requireToolApproval: true,
      });
      expect(saved.modelRoles?.planner).toBe("deepseek-r1");
      expect(saved.browserUseConfig?.maxSteps).toBe(25);
      expect(saved.browserUseConfig?.maxFailures).toBe(3);
      expect(saved.browserUseConfig?.useThinking).toBe(false);

      const conv = runner.start("Eval twice");
      let approvalId = "";
      for (let i = 0; i < 40; i++) {
        const cur = runner.get(conv.id);
        if (cur.pendingApproval) {
          approvalId = cur.pendingApproval.approvalId;
          break;
        }
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(approvalId).toBeTruthy();

      const fakeLauncher = {} as Launcher;
      const headers = { Host: "127.0.0.1:41900", Origin: "http://127.0.0.1:41900", "Content-Type": "application/json" };

      // Approve via HTTP /ui/api/agent/tool-respond with always_allow
      const approveRes = await handleUiRequest(
        new Request("http://127.0.0.1:41900/ui/api/agent/tool-respond", {
          method: "POST",
          headers,
          body: JSON.stringify({ conversationId: conv.id, approvalId, decision: "always_allow" }),
        }),
        fakeLauncher,
        store,
        null,
        { agent: runner },
      );
      expect(approveRes?.status).toBe(200);

      // Second call should run automatically without another prompt
      for (let i = 0; i < 40; i++) {
        if (runner.get(conv.id).status === "idle") break;
        await new Promise((r) => setTimeout(r, 20));
      }
      expect(evalCalls).toBe(2);
      const toolMsgs = runner.get(conv.id).messages.filter((m) => m.role === "tool");
      expect(toolMsgs.length).toBe(2);
      const firstToolCallId = toolMsgs[0]?.tool_call_id ?? "";
      expect(typeof runner.get(conv.id).toolDurations?.[firstToolCallId]).toBe("number");

      // Rename via HTTP PATCH
      const renameRes = await handleUiRequest(
        new Request(`http://127.0.0.1:41900/ui/api/agent/conversations/${conv.id}`, {
          method: "PATCH",
          headers,
          body: JSON.stringify({ title: "Renamed Commander Chat" }),
        }),
        fakeLauncher,
        store,
        null,
        { agent: runner },
      );
      expect(renameRes?.status).toBe(200);
      expect(runner.get(conv.id).title).toBe("Renamed Commander Chat");

      // Attach via HTTP GET /ui/api/agent/streams/attach
      const attachRes = await handleUiRequest(
        new Request(`http://127.0.0.1:41900/ui/api/agent/streams/attach?conversationId=${conv.id}`, {
          headers: { Host: "127.0.0.1:41900" },
        }),
        fakeLauncher,
        store,
        null,
        { agent: runner },
      );
      expect(attachRes?.status).toBe(200);
      const attachBody = (await attachRes!.json()) as { ok: boolean; conversation: { id: string; title: string } };
      expect(attachBody.conversation.title).toBe("Renamed Commander Chat");

      await runner.shutdown();
    } finally {
      cleanup();
    }
  });
});
