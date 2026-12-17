import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProfileStore } from "./store.ts";
import { DevGovernance } from "./dev-governance.ts";
import { buildRedactedAuditCsv, validateWebhookUrl, WebhookDispatcher } from "./webhook-dispatcher.ts";
import { handleUiRequest } from "./ui.ts";
import type { Launcher } from "./launcher.ts";

function makeTempEnv() {
  const dir = mkdtempSync(join(tmpdir(), "mlionix-phase4-"));
  const store = new ProfileStore(join(dir, "profiles.db"));
  const gov = new DevGovernance({ store, port: 50420 });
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

describe("Phase 4A & 4B: Restricted Webhooks, Redacted Audit CSV, Test-Connection & Docs Sync", () => {
  test("enforces SSRF allowlist on webhook URLs", () => {
    expect(validateWebhookUrl("http://127.0.0.1:8787/hook").allowed).toBe(true);
    expect(validateWebhookUrl("http://localhost:9000/notify").allowed).toBe(true);
    expect(validateWebhookUrl("https://evil.example.com/steal", []).allowed).toBe(false);
    expect(validateWebhookUrl("http://open.feishu.cn/hook", ["open.feishu.cn"]).allowed).toBe(false); // must be HTTPS
    expect(validateWebhookUrl("https://open.feishu.cn/hook", ["open.feishu.cn"]).allowed).toBe(true);
    expect(validateWebhookUrl("https://bot.company.com/hook", ["*.company.com"]).allowed).toBe(true);
    expect(validateWebhookUrl("http://169.254.169.254/latest/meta-data", ["169.254.169.254"]).allowed).toBe(false);
  });

  test("exports redacted CSV audit with formula-injection protection and zero secrets", () => {
    const csv = buildRedactedAuditCsv([
      {
        ts: 1700000000000,
        source: "local_api",
        actor: "ui",
        action: "=SUM(A1:A2)",
        resource: "profile-1",
        status: "ok",
        detail: { token: "mlnx_local_secret_1234567890", password: "my-secret-password", ok: true },
      },
    ]);
    expect(csv).toContain("timestamp,iso_time,source,actor,action,resource,status,detail");
    expect(csv).toContain("'=SUM(A1:A2)");
    expect(csv).not.toContain("my-secret-password");
    expect(csv).not.toContain("mlnx_local_secret_1234567890");
  });

  test("handles /ui/api/dev/webhooks/*, /ui/api/dev/audit/export, and docs/public sync manifest", async () => {
    const { store, gov, cleanup } = makeTempEnv();
    try {
      const fakeLauncher = { store } as unknown as Launcher;
      const headers = {
        "Content-Type": "application/json",
        Origin: "http://127.0.0.1:41900",
        "Sec-Fetch-Site": "same-origin",
      };
      const opts = { governance: gov };

      // Reject non-allowlisted external webhook
      const badRes = await handleUiRequest(
        new Request("http://127.0.0.1:41900/ui/api/dev/webhooks", {
          method: "POST",
          headers,
          body: JSON.stringify({ name: "ext", url: "https://untrusted.example.com/hook" }),
        }),
        fakeLauncher,
        store,
        undefined,
        opts,
      );
      expect(badRes?.status).toBe(400);

      // Allow loopback webhook
      const okRes = await handleUiRequest(
        new Request("http://127.0.0.1:41900/ui/api/dev/webhooks", {
          method: "POST",
          headers,
          body: JSON.stringify({ name: "local-hook", url: "http://127.0.0.1:18999/hook", secret: "s3cr3t" }),
        }),
        fakeLauncher,
        store,
        undefined,
        opts,
      );
      expect(okRes?.status).toBe(201);
      const created = (await okRes!.json()) as { ok: boolean; webhook: { id: string; hasSecret: boolean } };
      expect(created.webhook.hasSecret).toBe(true);

      // Export redacted CSV via HTTP
      const csvRes = await handleUiRequest(
        new Request("http://127.0.0.1:41900/ui/api/dev/audit/export?source=all", { method: "GET" }),
        fakeLauncher,
        store,
        undefined,
        opts,
      );
      expect(csvRes?.status).toBe(200);
      expect(csvRes?.headers.get("content-type")).toContain("text/csv");
      const csvText = await csvRes!.text();
      expect(csvText).toContain("webhook.create");
      expect(csvText).not.toContain("s3cr3t");

      // Verify docs/public/llms.txt, API-INDEX.md, manifest.json exist and have docsSync
      const pubDir = join(import.meta.dir, "docs", "public");
      expect(existsSync(join(pubDir, "llms.txt"))).toBe(true);
      expect(existsSync(join(pubDir, "API-INDEX.md"))).toBe(true);
      const mf = JSON.parse(readFileSync(join(pubDir, "manifest.json"), "utf8")) as {
        docsSync?: { openapiPathCount: number; mcpToolCount: number };
      };
      expect((mf.docsSync?.openapiPathCount ?? 0) > 0).toBe(true);

      // Clean delete webhook
      const wh = new WebhookDispatcher(store, gov);
      expect(wh.remove(created.webhook.id).deleted).toBe(true);
    } finally {
      cleanup();
    }
  });
});
