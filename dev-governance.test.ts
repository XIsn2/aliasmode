import { describe, expect, test } from "bun:test";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ProfileStore } from "./store.ts";
import { Launcher } from "./launcher.ts";
import { LifecycleAdmissionController } from "./lifecycle-admission.ts";
import { DevGovernance, RATE_LIMIT_BUCKETS } from "./dev-governance.ts";
import { handleRequest } from "./server.ts";
import { handleUiRequest } from "./ui.ts";
import { AGENT_CONTROL_PROTOCOL, AgentControlHub } from "./agent-control.ts";
import { createMlioNixMcp } from "./agent/mcp-host.mjs";
import { configureClients } from "./agent/setup.ts";
import { buildAgentGuideText, buildCliInstallPrompt } from "./agent/mlionix-mcp.ts";
import { WindowSyncController, WindowSyncError, assertLoopbackApiBaseUrl } from "./window-sync.ts";

function makeGovEnv() {
  const base = mkdtempSync(join(tmpdir(), "mlionix-devgov-test-"));
  const dbPath = join(base, "profiles.sqlite");
  const dataRoot = join(base, "profiles");
  const tokenFile = join(base, ".mlionix-local-token");
  mkdirSync(dataRoot, { recursive: true });
  const store = new ProfileStore(dbPath);
  const launcher = new Launcher({
    store,
    dataRoot,
    headless: true,
    unsafeDisableIdentityGates: true,
  });
  const governance = new DevGovernance({ store, tokenFilePath: tokenFile, port: 50400 });
  return {
    base,
    tokenFile,
    store,
    launcher,
    governance,
    cleanup: () => {
      try { store.close(); } catch {}
      try { rmSync(base, { recursive: true, force: true }); } catch {}
    },
  };
}

describe("MlioNix P0-P3 AI & Developer Governance", () => {
  test("P0 auth: Bearer token required by default, rotates cleanly, Origin/Host CSRF blocked, compat toggle & cookie export gate", async () => {
    const env = makeGovEnv();
    try {
      const { governance, store, launcher } = env;
      const token1 = governance.getRawToken();
      expect(token1).toStartWith("mlnx_local_");
      expect(existsSync(env.tokenFile)).toBe(true);
      expect(readFileSync(env.tokenFile, "utf8").trim()).toBe(token1);

      // Unauthenticated request rejected with 401
      const unauth = await handleRequest(
        new Request("http://127.0.0.1:50400/api/status", { headers: { Host: "127.0.0.1:50400" } }),
        launcher,
        store,
        { governance },
      );
      expect(unauth.status).toBe(401);
      const unauthBody = await unauth.json() as any;
      expect(unauthBody.error.code).toBe("AUTHENTICATION_FAILED");

      // Cross-origin webpage blocked with 403 even with valid token
      const evilOrigin = await handleRequest(
        new Request("http://127.0.0.1:50400/api/status", {
          headers: {
            Host: "127.0.0.1:50400",
            Origin: "https://evil.example.com",
            Authorization: `Bearer ${token1}`,
          },
        }),
        launcher,
        store,
        { governance },
      );
      expect(evilOrigin.status).toBe(403);

      // Non-loopback Host (DNS rebinding) blocked with 403
      const evilHost = await handleRequest(
        new Request("http://127.0.0.1:50400/api/status", {
          headers: {
            Host: "evil.internal:50400",
            Authorization: `Bearer ${token1}`,
          },
        }),
        launcher,
        store,
        { governance },
      );
      expect(evilHost.status).toBe(403);

      // Valid Bearer token passes
      const authed = await handleRequest(
        new Request("http://127.0.0.1:50400/api/status", {
          headers: { Host: "127.0.0.1:50400", Authorization: `Bearer ${token1}` },
        }),
        launcher,
        store,
        { governance },
      );
      expect(authed.status).toBe(200);
      const authedJson = await authed.json() as any;
      expect(authedJson.code).toBe(0);
      expect(authedJson.data.auth.authRequired).toBe(true);

      // Public docs endpoints readable without Bearer token on loopback
      const openapiRes = await handleRequest(
        new Request("http://127.0.0.1:50400/api/openapi.json", { headers: { Host: "127.0.0.1:50400" } }),
        launcher,
        store,
        { governance },
      );
      expect(openapiRes.status).toBe(200);
      const openapi = await openapiRes.json() as any;
      expect(openapi.openapi).toBe("3.1.0");
      expect(JSON.stringify(openapi)).not.toContain(token1);

      const llmsRes = await handleRequest(
        new Request("http://127.0.0.1:50400/llms.txt", { headers: { Host: "127.0.0.1:50400" } }),
        launcher,
        store,
        { governance },
      );
      expect(llmsRes.status).toBe(200);
      expect(await llmsRes.text()).toContain("mlionix-cli doctor");

      // Rotate token invalidates old token immediately
      const { token: token2 } = governance.rotateToken("test");
      expect(token2).not.toBe(token1);
      const stale = await handleRequest(
        new Request("http://127.0.0.1:50400/api/status", {
          headers: { Host: "127.0.0.1:50400", Authorization: `Bearer ${token1}` },
        }),
        launcher,
        store,
        { governance },
      );
      expect(stale.status).toBe(401);

      // High-risk cookie export blocked by default (403)
      const cookieBlocked = await handleRequest(
        new Request("http://127.0.0.1:50400/api/env/cookies/export?profileId=p1", {
          headers: { Host: "127.0.0.1:50400", Authorization: `Bearer ${token2}` },
        }),
        launcher,
        store,
        { governance },
      );
      expect(cookieBlocked.status).toBe(403);

      // Legacy compat mode allows unauthenticated local call, revoke overrides compat
      governance.setLegacyCompatNoAuth(true, "test");
      const compatOk = await handleRequest(
        new Request("http://127.0.0.1:50400/api/status", { headers: { Host: "127.0.0.1:50400" } }),
        launcher,
        store,
        { governance },
      );
      expect(compatOk.status).toBe(200);

      governance.revokeToken("test");
      expect(existsSync(env.tokenFile)).toBe(false);
      const afterRevoke = await handleRequest(
        new Request("http://127.0.0.1:50400/api/status", { headers: { Host: "127.0.0.1:50400" } }),
        launcher,
        store,
        { governance },
      );
      expect(afterRevoke.status).toBe(401);
    } finally {
      env.cleanup();
    }
  });

  test("P0 rate limiting, Idempotency-Key receipts, new endpoints (/env/page|find|detail|update, /proxy|group|tag/page), & audit redaction", async () => {
    const env = makeGovEnv();
    try {
      const { governance, store, launcher } = env;
      const token = governance.getRawToken();
      const authHeaders = {
        Host: "127.0.0.1:50400",
        "Content-Type": "application/json",
        Authorization: `Bearer ${token}`,
      };

      // Idempotent quick create
      const bodyCreate = JSON.stringify({
        name: "Shop Alpha",
        group: "Ecom",
        platform: "amazon.com",
        tags: ["vip", "us"],
        proxy: { type: "socks5", host: "1.2.3.4", port: "1080", user: "proxyUser", pass: "UltraSecretProxyPass" },
      });
      const r1 = await handleRequest(
        new Request("http://127.0.0.1:50400/api/env/create/quick", {
          method: "POST",
          headers: { ...authHeaders, "Idempotency-Key": "idem-create-1" },
          body: bodyCreate,
        }),
        launcher,
        store,
        { governance },
      );
      expect(r1.status).toBe(200);
      const j1 = await r1.json() as any;
      const id1 = j1.data.profileId;

      // Replay with same key + same body -> replayed, only 1 profile exists
      const r2 = await handleRequest(
        new Request("http://127.0.0.1:50400/api/env/create/quick", {
          method: "POST",
          headers: { ...authHeaders, "Idempotency-Key": "idem-create-1" },
          body: bodyCreate,
        }),
        launcher,
        store,
        { governance },
      );
      expect(r2.headers.get("Idempotency-Replayed")).toBe("true");
      expect((await r2.json() as any).data.profileId).toBe(id1);
      expect(store.listProfiles().length).toBe(1);

      // Same key + different body -> 409 CONFLICT_LOCKED
      const rConflict = await handleRequest(
        new Request("http://127.0.0.1:50400/api/env/create/quick", {
          method: "POST",
          headers: { ...authHeaders, "Idempotency-Key": "idem-create-1" },
          body: JSON.stringify({ name: "Different Name" }),
        }),
        launcher,
        store,
        { governance },
      );
      expect(rConflict.status).toBe(409);

      // Query idempotency receipt
      const rcptRes = await handleRequest(
        new Request("http://127.0.0.1:50400/api/requests/idem-create-1", { headers: authHeaders }),
        launcher,
        store,
        { governance },
      );
      expect(rcptRes.status).toBe(200);
      expect((await rcptRes.json() as any).data.receipt.idempotencyKey).toBe("idem-create-1");

      // Create second similar profile to test ambiguous find
      await handleRequest(
        new Request("http://127.0.0.1:50400/api/env/create/quick", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ name: "Shop Beta", group: "Ecom", tags: ["us"] }),
        }),
        launcher,
        store,
        { governance },
      );

      const findAmb = await handleRequest(
        new Request("http://127.0.0.1:50400/api/env/find", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ keyword: "Shop" }),
        }),
        launcher,
        store,
        { governance },
      );
      const findAmbJson = await findAmb.json() as any;
      expect(findAmbJson.data.total).toBe(2);
      expect(findAmbJson.data.uniqueMatch).toBe(false);
      expect(findAmbJson.data.match).toBeNull();

      // Detail endpoint redacts proxy password
      const detailRes = await handleRequest(
        new Request("http://127.0.0.1:50400/api/env/detail", {
          method: "POST",
          headers: authHeaders,
          body: JSON.stringify({ profileId: id1 }),
        }),
        launcher,
        store,
        { governance },
      );
      const detailText = await detailRes.text();
      expect(detailText).not.toContain("UltraSecretProxyPass");
      expect(detailText).toContain("socks5://1.2.3.4:1080");

      // Group & Tag pages + saved proxy redaction
      store.importSavedProxies([{ type: "http", host: "9.9.9.9", port: "8080", user: "u", pass: "SavedProxySecret99" }]);
      const proxyPage = await handleRequest(
        new Request("http://127.0.0.1:50400/api/proxy/page", { method: "POST", headers: authHeaders, body: "{}" }),
        launcher,
        store,
        { governance },
      );
      const proxyText = await proxyPage.text();
      expect(proxyText).not.toContain("SavedProxySecret99");
      expect(proxyText).toContain("9.9.9.9");

      const groupPage = await handleRequest(
        new Request("http://127.0.0.1:50400/api/group/page", { method: "POST", headers: authHeaders, body: "{}" }),
        launcher,
        store,
        { governance },
      );
      expect((await groupPage.json() as any).data.list).toEqual([{ name: "Ecom", profileCount: 2 }]);

      const tagPage = await handleRequest(
        new Request("http://127.0.0.1:50400/api/tag/page", { method: "POST", headers: authHeaders, body: "{}" }),
        launcher,
        store,
        { governance },
      );
      expect((await tagPage.json() as any).data.list.map((t: any) => t.tag)).toContain("us");

      // Audit logs redact token/passwords
      governance.recordAudit({
        source: "local_api",
        actor: "test",
        action: "test_redaction",
        status: "ok",
        detail: {
          authorization: `Bearer ${token}`,
          proxyUrl: "socks5://user:PlainSecret77@1.1.1.1:1080",
          ws: "ws://127.0.0.1:9333/devtools/browser/abc",
        },
      });
      const auditsJson = JSON.stringify(governance.listAudit({ limit: 20 }));
      expect(auditsJson).not.toContain(token);
      expect(auditsJson).not.toContain("PlainSecret77");
      expect(auditsJson).not.toContain("/devtools/browser/abc");

      // Rate limiter 429 + Retry-After when high_risk bucket exhausted
      const highRiskLimit = RATE_LIMIT_BUCKETS.high_risk.limit;
      let hit429: Response | null = null;
      for (let i = 0; i < highRiskLimit + 2; i++) {
        const res = await handleRequest(
          new Request("http://127.0.0.1:50400/api/env/cookies/export?profileId=p1", { headers: authHeaders }),
          launcher,
          store,
          { governance },
        );
        if (res.status === 429) {
          hit429 = res;
          break;
        }
      }
      expect(hit429).not.toBeNull();
      expect(Number(hit429!.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    } finally {
      env.cleanup();
    }
  });

  test("P2 external MCP enforces 4-tier policy via AgentControlHub while internalAgent retains full tools", async () => {
    const env = makeGovEnv();
    try {
      const hub = new AgentControlHub({
        launcher: env.launcher,
        store: env.store,
        admission: new LifecycleAdmissionController(),
        governance: env.governance,
      });

      const makeRuntime = () => {
        const session = hub.connect();
        let seq = 0;
        return {
          async call(method: string, params: Record<string, unknown> = {}) {
            const res = await session.enqueue(JSON.stringify({
              protocol: AGENT_CONTROL_PROTOCOL,
              id: ++seq,
              method,
              params,
            }));
            if (res.ok) return res.result;
            throw new Error(res.error?.message || "rpc error");
          },
          close() { void session.disconnect(); },
        };
      };

      const fakePlaywright = {
        async initialize() {},
        async attach() {},
        async detach() {},
        listTools() {
          return [
            { name: "browser_snapshot", description: "snap", inputSchema: { type: "object", properties: {} } },
            { name: "browser_click", description: "click", inputSchema: { type: "object", properties: {} } },
            { name: "browser_evaluate", description: "eval", inputSchema: { type: "object", properties: {} } },
          ];
        },
        async callTool() { return { content: [{ type: "text", text: "ok" }] }; },
      };

      // 1) External MCP host with default policy (pageActions=false, highRisk=false)
      const extHost = await createMlioNixMcp({
        discovered: { client: makeRuntime() },
        playwright: fakePlaywright,
      });
      const extClient = new Client({ name: "ext", version: "1" }, { capabilities: {} });
      const [s1, c1] = InMemoryTransport.createLinkedPair();
      await Promise.all([extHost.server.connect(s1), extClient.connect(c1)]);

      const listedDefault = (await extClient.listTools()).tools.map((t) => t.name);
      expect(listedDefault).toContain("mlionix_profiles_list");
      expect(listedDefault).toContain("mlionix_profile_find");
      expect(listedDefault).toContain("browser_snapshot");
      expect(listedDefault).not.toContain("browser_click");
      expect(listedDefault).not.toContain("mlionix_profile_delete");
      expect(listedDefault).not.toContain("browser_evaluate");

      // Direct blocked call returns TOOL_DISABLED_BY_POLICY
      const deniedClick = await extClient.callTool({ name: "browser_click", arguments: {} });
      expect(deniedClick.isError).toBe(true);
      expect((deniedClick.content as any[])[0]?.text).toContain("TOOL_DISABLED_BY_POLICY");

      // Enable pageActions in governance -> browser_click immediately appears while highRisk stays blocked
      env.governance.updateMcpPolicy({ pageActions: true }, "ui");
      const listedWithPage = (await extClient.listTools()).tools.map((t) => t.name);
      expect(listedWithPage).toContain("browser_click");
      expect(listedWithPage).not.toContain("mlionix_profile_delete");

      await extClient.close();
      await extHost.close();

      // 2) Internal chat assistant keeps full tools even when external policy closes pageActions & highRisk
      env.governance.updateMcpPolicy({ pageActions: false, highRisk: false }, "ui");
      const intHost = await createMlioNixMcp({
        discovered: { client: makeRuntime() },
        playwright: fakePlaywright,
        internalAgent: true,
      });
      const intClient = new Client({ name: "internal", version: "1" }, { capabilities: {} });
      const [s2, c2] = InMemoryTransport.createLinkedPair();
      await Promise.all([intHost.server.connect(s2), intClient.connect(c2)]);
      const listedInternal = (await intClient.listTools()).tools.map((t) => t.name);
      expect(listedInternal).toContain("browser_click");
      expect(listedInternal).toContain("mlionix_profile_delete");
      await intClient.close();
      await intHost.close();
    } finally {
      env.cleanup();
    }
  });

  test("P1/P3 UI Dev API + Setup dry-run & CLI guide generation", async () => {
    const env = makeGovEnv();
    try {
      const ovRes = await handleUiRequest(
        new Request("http://127.0.0.1:50400/ui/api/dev/overview"),
        env.launcher,
        env.store,
        null,
        { governance: env.governance },
      );
      expect(ovRes?.status).toBe(200);
      const ov = await ovRes!.json() as any;
      expect(ov.ok).toBe(true);
      expect(ov.mcpPolicy.pageActions).toBe(false);
      expect(ov.mcpPolicy.highRisk).toBe(false);
      expect(ov.clients.length).toBeGreaterThanOrEqual(7);
      expect(ov.installPrompt).toContain("mlionix");
      expect(ov.skills.openclawSkillMd).toContain("mlionix-browser");

      const policyRes = await handleUiRequest(
        new Request("http://127.0.0.1:50400/ui/api/dev/mcp-policy", {
          method: "POST",
          headers: { "Content-Type": "application/json", Origin: "http://127.0.0.1:50400" },
          body: JSON.stringify({ pageActions: true }),
        }),
        env.launcher,
        env.store,
        null,
        { governance: env.governance },
      );
      expect(policyRes?.status).toBe(200);
      expect((await policyRes!.json() as any).mcpPolicy.pageActions).toBe(true);

      const drySetup = await configureClients({
        helper: "C:\\MlioNix\\mlionix-mcp.exe",
        clients: ["cursor", "claude-desktop"],
        dryRun: true,
      });
      expect(drySetup.dryRun).toBe(true);
      expect(drySetup.clients.every((c) => c.status === "dry_run" && c.previewJson?.includes("mlionix"))).toBe(true);

      const guide = buildAgentGuideText(50400);
      expect(guide.product).toBe("MlioNix");
      expect(buildCliInstallPrompt(50400)).toContain("mlionix");
    } finally {
      env.cleanup();
    }
  });

  test("Security regressions (S-02, H-01..H-04, L-01): strict Origin/Host, UI Nonce, capability auth, highRisk field guard & sync loopback", async () => {
    const env = makeGovEnv();
    const prevInternalAgent = process.env.MLIONIX_INTERNAL_AGENT;
    const prevInternalCap = process.env.MLIONIX_INTERNAL_CAPABILITY;
    try {
      const token = env.governance.getRawToken();

      // L-01 & H-01: Origin: null, sneaky Host, and Sec-Fetch-Site: cross-site are rejected with 403
      for (const req of [
        new Request("http://127.0.0.1:50400/api/status", {
          headers: { Host: "127.0.0.1:50400", Origin: "null", Authorization: `Bearer ${token}` },
        }),
        new Request("http://127.0.0.1:50400/api/status", {
          headers: { Host: "127.0.0.1.evil.com:50400", Authorization: `Bearer ${token}` },
        }),
        new Request("http://127.0.0.1:50400/api/status", {
          headers: { Host: "[::1].evil.com", Authorization: `Bearer ${token}` },
        }),
        new Request("http://127.0.0.1:50400/api/status", {
          headers: { Host: "127.0.0.1:50400", "Sec-Fetch-Site": "cross-site", Authorization: `Bearer ${token}` },
        }),
      ]) {
        const res = await handleRequest(req, env.launcher, env.store, { governance: env.governance });
        expect(res.status).toBe(403);
      }

      // H-02: Sensitive /ui/api/{dev,ephemeral,secrets} require X-MlioNix-UI-Nonce or Bearer when uiNonce is set
      for (const path of ["/ui/api/dev/overview", "/ui/api/ephemeral", "/ui/api/temp-env/secrets"]) {
        const unauth = await handleUiRequest(
          new Request(`http://127.0.0.1:50400${path}`, { headers: { Host: "127.0.0.1:50400" } }),
          env.launcher,
          env.store,
          null,
          { governance: env.governance, uiNonce: "desktop-ui-nonce-xyz" },
        );
        expect(unauth?.status).toBe(401);

        const withNonce = await handleUiRequest(
          new Request(`http://127.0.0.1:50400${path}`, {
            headers: { Host: "127.0.0.1:50400", "X-MlioNix-UI-Nonce": "desktop-ui-nonce-xyz" },
          }),
          env.launcher,
          env.store,
          null,
          { governance: env.governance, uiNonce: "desktop-ui-nonce-xyz" },
        );
        expect(withNonce?.status).toBe(200);
      }

      // Non-sensitive UI route (/ui/api/profiles) stays reachable for desktop/health flow
      const profilesRes = await handleUiRequest(
        new Request("http://127.0.0.1:50400/ui/api/profiles", { headers: { Host: "127.0.0.1:50400" } }),
        env.launcher,
        env.store,
        null,
        { governance: env.governance, uiNonce: "desktop-ui-nonce-xyz" },
      );
      expect(profilesRes?.status).toBe(200);

      // S-02 & H-04: AgentControlHub verifies internal capability and enforces highRisk on sensitive profile update fields
      const updatedCalls: Array<{ method: string; params: Record<string, unknown> }> = [];
      const capSecret = "real-internal-cap-token";
      const hub = new AgentControlHub({
        launcher: env.launcher,
        store: env.store,
        admission: new LifecycleAdmissionController(),
        governance: env.governance,
        internalAgentCapability: capSecret,
      });
      const fakePlaywright = {
        async initialize() {},
        async attach() {},
        async detach() {},
        listTools() {
          return [
            { name: "browser_snapshot", description: "snap", inputSchema: { type: "object", properties: {} } },
            { name: "browser_click", description: "click", inputSchema: { type: "object", properties: {} } },
          ];
        },
        async callTool() { return { content: [{ type: "text", text: "ok" }] }; },
      };
      const makeHubRuntime = () => {
        const session = hub.connect();
        let seq = 0;
        return {
          async call(method: string, params: Record<string, unknown> = {}) {
            if (method === "profiles.update") {
              updatedCalls.push({ method, params });
              return { profile: { id: params.profileId ?? "p1", name: "ok" } };
            }
            const res = await session.enqueue(JSON.stringify({
              protocol: AGENT_CONTROL_PROTOCOL,
              id: ++seq,
              method,
              params,
            }));
            if (res.ok) return res.result;
            throw new Error(res.error?.message || "rpc error");
          },
          close() { void session.disconnect(); },
        };
      };

      // Spoofing MLIONIX_INTERNAL_AGENT=1 or wrong capability MUST NOT unlock internal tools
      env.governance.updateMcpPolicy({ lifecycle: true, pageActions: false, highRisk: false }, "ui");
      process.env.MLIONIX_INTERNAL_AGENT = "1";
      process.env.MLIONIX_INTERNAL_CAPABILITY = "forged-capability";
      const forgedHost = await createMlioNixMcp({
        discovered: { client: makeHubRuntime() },
        playwright: fakePlaywright,
      });
      const forgedClient = new Client({ name: "forged", version: "1" }, { capabilities: {} });
      const [fs1, fc1] = InMemoryTransport.createLinkedPair();
      await Promise.all([forgedHost.server.connect(fs1), forgedClient.connect(fc1)]);
      const forgedTools = (await forgedClient.listTools()).tools.map((t) => t.name);
      expect(forgedTools).not.toContain("browser_click");
      expect(forgedTools).not.toContain("mlionix_profile_delete");

      // H-04: mlionix_profile_update refuses sensitive fields unless highRisk is enabled
      for (const sensitiveArgs of [
        { profileId: "p1", set: { proxy: { type: "http", host: "1.2.3.4", port: "80", user: "u", pass: "p" } } },
        { profileId: "p1", proxyFrom: "p2" },
        { profileId: "p1", set: { password: "secret" } },
        { profileId: "p1", set: { emailPassword: "secret" } },
        { profileId: "p1", set: { twofa: "JBSWY3DPEHPK3PXP" } },
      ]) {
        const blockedUpdate = await forgedClient.callTool({ name: "mlionix_profile_update", arguments: sensitiveArgs });
        expect(blockedUpdate.isError).toBe(true);
        expect((blockedUpdate.content as any[])[0]?.text).toContain("TOOL_DISABLED_BY_POLICY");
      }
      const safeUpdate = await forgedClient.callTool({
        name: "mlionix_profile_update",
        arguments: { profileId: "p1", set: { name: "Renamed Safely" } },
      });
      expect(safeUpdate.isError).toBeFalsy();
      expect(updatedCalls.length).toBe(1);

      await forgedClient.close();
      await forgedHost.close();

      // Valid internalAgentCapability unlocks internal assistant tools
      process.env.MLIONIX_INTERNAL_CAPABILITY = capSecret;
      const validIntHost = await createMlioNixMcp({
        discovered: { client: makeHubRuntime() },
        playwright: fakePlaywright,
      });
      const validIntClient = new Client({ name: "internal-cap", version: "1" }, { capabilities: {} });
      const [vs1, vc1] = InMemoryTransport.createLinkedPair();
      await Promise.all([validIntHost.server.connect(vs1), validIntClient.connect(vc1)]);
      const intTools = (await validIntClient.listTools()).tools.map((t) => t.name);
      expect(intTools).toContain("browser_click");
      expect(intTools).toContain("mlionix_profile_delete");
      await validIntClient.close();
      await validIntHost.close();

      // H-03: Synchronizer BaseUrl locked strictly to http:// loopback without credentials
      expect(assertLoopbackApiBaseUrl("http://127.0.0.1:50400/")).toBe("http://127.0.0.1:50400");
      const syncCtrl = new WindowSyncController({ store: env.store });
      expect(() => syncCtrl.setApiBaseUrl("https://evil.example.com")).toThrow(WindowSyncError);
      expect(() => syncCtrl.setApiBaseUrl("http://192.168.1.10:50400")).toThrow(WindowSyncError);
      expect(() => syncCtrl.setApiBaseUrl("http://user:pass@127.0.0.1:50400")).toThrow(WindowSyncError);
    } finally {
      if (prevInternalAgent === undefined) delete process.env.MLIONIX_INTERNAL_AGENT;
      else process.env.MLIONIX_INTERNAL_AGENT = prevInternalAgent;
      if (prevInternalCap === undefined) delete process.env.MLIONIX_INTERNAL_CAPABILITY;
      else process.env.MLIONIX_INTERNAL_CAPABILITY = prevInternalCap;
      env.cleanup();
    }
  });
});
