import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProfileStore } from "./store.ts";
import { DevGovernance } from "./dev-governance.ts";
import { MASKED_SECRET_SENTINEL, McpServerRegistry, validateMcpServerRecord } from "./mcp-registry.ts";
import { handleUiRequest } from "./ui.ts";
import type { Launcher } from "./launcher.ts";

function makeTempStore() {
  const dir = mkdtempSync(join(tmpdir(), "mlionix-mcp-reg-"));
  const store = new ProfileStore(join(dir, "profiles.db"));
  const gov = new DevGovernance({ store, port: 50412 });
  return {
    dir,
    store,
    gov,
    cleanup: () => {
      store.close();
      try { rmSync(dir, { recursive: true, force: true }); } catch {}
    },
  };
}

describe("Phase 2C: External MCP Server Registry & Dev Probe", () => {
  test("validates stdio and SSE configs and rejects shell injection / invalid schemes", () => {
    const badCmd = validateMcpServerRecord({
      name: "bad-stdio",
      transport: "stdio",
      command: "node && rm -rf /",
    });
    expect(badCmd.valid).toBe(false);
    expect(badCmd.errors.some((e) => e.includes("Shell"))).toBe(true);

    const badUrl = validateMcpServerRecord({
      name: "bad-sse",
      transport: "sse",
      url: "ftp://example.com/mcp",
    });
    expect(badUrl.valid).toBe(false);

    const warnHttp = validateMcpServerRecord({
      name: "remote-http",
      transport: "sse",
      url: "http://remote.example.com/sse",
    });
    expect(warnHttp.valid).toBe(true);
    expect(warnHttp.warnings.length).toBeGreaterThan(0);
  });

  test("supports CRUD, secret masking on view/export, and standard mcpServers JSON import/export", () => {
    const { store, gov, cleanup } = makeTempStore();
    try {
      const reg = new McpServerRegistry(store, gov);
      const created = reg.create({
        name: "memory",
        transport: "stdio",
        command: "npx",
        args: ["-y", "@modelcontextprotocol/server-memory"],
        env: { OPENAI_API_KEY: "sk-super-secret-123", LOG_LEVEL: "info" },
        notes: "Local memory store",
      });
      expect(created.id).toMatch(/^mcp_/);
      expect(created.env?.OPENAI_API_KEY).toBe(MASKED_SECRET_SENTINEL);
      expect(created.env?.LOG_LEVEL).toBe("info");

      // Partial update sending masked sentinel should preserve secret and update notes
      const updated = reg.update(created.id, {
        notes: "Updated note",
        env: { OPENAI_API_KEY: MASKED_SECRET_SENTINEL, LOG_LEVEL: "debug" },
      });
      expect(updated.notes).toBe("Updated note");
      expect(updated.env?.OPENAI_API_KEY).toBe(MASKED_SECRET_SENTINEL);
      expect(updated.env?.LOG_LEVEL).toBe("debug");

      // Export masks sensitive keys
      const exported = reg.exportJson();
      expect(exported.mcpServers.memory?.command).toBe("npx");
      expect((exported.mcpServers.memory?.env as Record<string, string>)?.OPENAI_API_KEY).toBe(MASKED_SECRET_SENTINEL);

      // Import upserts existing + adds new SSE server
      const imported = reg.importJson({
        mcpServers: {
          memory: { command: "npx", args: ["-y", "@modelcontextprotocol/server-memory", "--v2"] },
          "remote-docs": { url: "https://docs.example.com/mcp/sse", headers: { Authorization: "Bearer tok-xyz" } },
        },
      });
      expect(imported.updated).toBe(1);
      expect(imported.imported).toBe(1);
      expect(imported.errors.length).toBe(0);
      expect(imported.servers.length).toBe(2);
      const sseSrv = imported.servers.find((s) => s.name === "remote-docs");
      expect(sseSrv?.transport).toBe("sse");
      expect(sseSrv?.headers?.Authorization).toBe(MASKED_SECRET_SENTINEL);

      // Audit recorded
      const audits = gov.listAudit({ source: "mcp", limit: 20 });
      expect(audits.some((a) => a.action === "mcp_registry.create")).toBe(true);
      expect(audits.some((a) => a.action === "mcp_registry.import")).toBe(true);

      // Delete
      expect(reg.remove(created.id).deleted).toBe(true);
      expect(reg.list().length).toBe(1);
    } finally {
      cleanup();
    }
  });

  test("serves /ui/api/dev/probe and /ui/api/dev/mcp-servers/* HTTP routes", async () => {
    const { store, gov, cleanup } = makeTempStore();
    try {
      const fakeLauncher = { store } as unknown as Launcher;
      const headers = {
        "Content-Type": "application/json",
        Origin: "http://127.0.0.1:41900",
        "Sec-Fetch-Site": "same-origin",
      };
      const opts = { governance: gov };

      // Create via HTTP POST
      const createRes = await handleUiRequest(
        new Request("http://127.0.0.1:41900/ui/api/dev/mcp-servers", {
          method: "POST",
          headers,
          body: JSON.stringify({
            name: "fetch-tool",
            transport: "sse",
            url: "https://mcp.example.com/sse",
          }),
        }),
        fakeLauncher,
        store,
        undefined,
        opts,
      );
      expect(createRes?.status).toBe(201);
      const createdBody = (await createRes!.json()) as { ok: boolean; server: { id: string; name: string } };
      expect(createdBody.ok).toBe(true);
      expect(createdBody.server.name).toBe("fetch-tool");

      // Validate via HTTP POST
      const valRes = await handleUiRequest(
        new Request(`http://127.0.0.1:41900/ui/api/dev/mcp-servers/${createdBody.server.id}/validate`, {
          method: "POST",
          headers,
          body: "{}",
        }),
        fakeLauncher,
        store,
        undefined,
        opts,
      );
      expect(valRes?.status).toBe(200);
      const valBody = (await valRes!.json()) as { ok: boolean; validation: { valid: boolean } };
      expect(valBody.validation.valid).toBe(true);

      // Probe via HTTP GET
      const probeRes = await handleUiRequest(
        new Request("http://127.0.0.1:41900/ui/api/dev/probe", { method: "GET" }),
        fakeLauncher,
        store,
        undefined,
        opts,
      );
      expect(probeRes?.status).toBe(200);
      const probeBody = (await probeRes!.json()) as { ok: boolean; externalMcpCount: number; port: number };
      expect(probeBody.ok).toBe(true);
      expect(probeBody.externalMcpCount).toBe(1);
      expect(probeBody.port).toBe(41900);

      // Delete via HTTP DELETE
      const delRes = await handleUiRequest(
        new Request(`http://127.0.0.1:41900/ui/api/dev/mcp-servers/${createdBody.server.id}`, {
          method: "DELETE",
          headers,
        }),
        fakeLauncher,
        store,
        undefined,
        opts,
      );
      expect(delRes?.status).toBe(200);
      const delBody = (await delRes!.json()) as { ok: boolean; deleted: boolean };
      expect(delBody.deleted).toBe(true);
    } finally {
      cleanup();
    }
  });
});
