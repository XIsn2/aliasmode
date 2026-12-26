import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  AGENT_SYSTEM_PROMPT,
  AgentRunner,
  DEFAULT_IDENTITY_MD,
  DEFAULT_SOUL_MD,
  PERSONA_FILE_MAX_CHARS,
} from "./agent-runner.ts";

function makeRunner(root: string) {
  let capturedSystem = "";
  const runner = new AgentRunner({
    root,
    scope: () => "local",
    openTools: () => ({
      listTools: async () => [],
      callTool: async () => "ok",
      close: async () => {},
    }),
    ownChat: () => async (req) => {
      capturedSystem = req.messages.find((m) => m.role === "system")?.content ?? "";
      return { message: { role: "assistant", content: "ok" } };
    },
    trash: async () => [],
  });
  return { runner, getCapturedSystem: () => capturedSystem };
}

describe("AgentRunner IDENTITY.md and SOUL.md", () => {
  test("auto-seeds MlioNix defaults on disk and injects layered system prompt", () => {
    const root = mkdtempSync(join(tmpdir(), "mlionix-persona-"));
    try {
      const { runner } = makeRunner(root);
      const persona = runner.personaFiles();
      expect(persona.identity).toBe(DEFAULT_IDENTITY_MD);
      expect(persona.soul).toBe(DEFAULT_SOUL_MD);
      expect(persona.identityCustomized).toBe(false);
      expect(persona.soulCustomized).toBe(false);

      const idFile = join(root, "agent", "local", "IDENTITY.md");
      const soulFile = join(root, "agent", "local", "SOUL.md");
      expect(existsSync(idFile)).toBe(true);
      expect(existsSync(soulFile)).toBe(true);
      expect(readFileSync(idFile, "utf8")).toBe(DEFAULT_IDENTITY_MD);
      expect(readFileSync(soulFile, "utf8")).toBe(DEFAULT_SOUL_MD);

      const prompt = runner.buildSystemPrompt();
      expect(prompt.startsWith(AGENT_SYSTEM_PROMPT)).toBe(true);
      expect(prompt).toContain('<agent_identity file="IDENTITY.md">');
      expect(prompt).toContain("MlioNix 内置 AI 助手");
      expect(prompt).toContain('<agent_soul file="SOUL.md">');
      expect(prompt).toContain("隔离优先");
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("saves custom edits, reflects in buildSystemPrompt, and resets back to default", () => {
    const root = mkdtempSync(join(tmpdir(), "mlionix-persona-edit-"));
    try {
      const { runner } = makeRunner(root);
      const updated = runner.savePersonaFiles({
        identity: "# IDENTITY\n- **名称**：跨境店铺运营专员",
        soul: "# SOUL\n1. 先核对代理国家再操作",
      });
      expect(updated.identityCustomized).toBe(true);
      expect(updated.soulCustomized).toBe(true);

      const prompt = runner.buildSystemPrompt();
      expect(prompt).toContain(AGENT_SYSTEM_PROMPT);
      expect(prompt).toContain("跨境店铺运营专员");
      expect(prompt).toContain("先核对代理国家再操作");

      const resetId = runner.savePersonaFiles({ reset: "identity" });
      expect(resetId.identityCustomized).toBe(false);
      expect(resetId.soulCustomized).toBe(true);
      expect(resetId.identity).toBe(DEFAULT_IDENTITY_MD);

      const resetBoth = runner.resetPersonaFiles("both");
      expect(resetBoth.identityCustomized).toBe(false);
      expect(resetBoth.soulCustomized).toBe(false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  test("rejects oversized persona payloads", () => {
    const root = mkdtempSync(join(tmpdir(), "mlionix-persona-limit-"));
    try {
      const { runner } = makeRunner(root);
      expect(() =>
        runner.savePersonaFiles({ identity: "x".repeat(PERSONA_FILE_MAX_CHARS + 1) }),
      ).toThrow();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
