import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Launcher } from "./launcher.ts";
import { RpaController, RpaError, runRpaCdpWorkflow } from "./rpa-engine.ts";
import { redactSensitiveText } from "./rpa-types.ts";
import { handleRequest } from "./server.ts";
import { ProfileStore } from "./store.ts";
import type { Profile } from "./types.ts";
import { handleUiRequest } from "./ui.ts";

function makeProfile(id: string, overrides: Partial<Profile> = {}): Profile {
  return {
    id,
    accId: "",
    name: `Profile-${id}`,
    group: "g",
    username: "",
    password: "",
    twofa: "",
    proxy: { type: "http", host: "127.0.0.1", port: "8080", user: "", pass: "" },
    ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/146.0.0.0 Safari/537.36",
    timezone: "",
    screenWidth: 1280,
    screenHeight: 800,
    fingerprintSeed: 1,
    cookies: [],
    seeded: false,
    ...overrides,
  };
}

function makeFakeLauncher() {
  const running = new Set<string>();
  const started: Array<{ id: string; headless?: boolean; autoNavigate?: boolean }> = [];
  const stopped: string[] = [];
  const captured: string[] = [];

  const launcher = {
    start: async (id: string, _args: string[] = [], opts: { headless?: boolean; autoNavigate?: boolean } = {}) => {
      started.push({ id, headless: opts.headless, autoNavigate: opts.autoNavigate });
      if (running.has(id)) return { ws: `ws://127.0.0.1:9999/${id}`, port: 9999, reattached: true };
      running.add(id);
      return { ws: `ws://127.0.0.1:9999/${id}`, port: 9999, reattached: false };
    },
    stop: async (id: string) => {
      stopped.push(id);
      running.delete(id);
      return true;
    },
    captureLocalSession: async (id: string) => {
      captured.push(id);
    },
    clearCache: async () => {},
  } as unknown as Launcher;

  return { launcher, running, started, stopped, captured };
}

test("Local API (/api/env/*) supports list, create, start, stop, cookie import/export (JSON & Netscape), and confirmed delete", async () => {
  const store = new ProfileStore(":memory:");
  const { launcher, stopped } = makeFakeLauncher();

  const call = (path: string, method = "GET", body?: object) =>
    handleRequest(
      new Request(`http://127.0.0.1:4555${path}`, {
        method,
        ...(body ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
      }),
      launcher,
      store,
    );

  // 1. Create
  const cRes = await call("/api/env/create", "POST", { name: "API Profile", group: "automation", engine: "chromium" });
  const cJson = (await cRes.json()) as any;
  expect(cJson.code).toBe(0);
  const pid = cJson.data.profileId as string;
  expect(pid).toBeTruthy();

  // 2. List
  const lRes = await call("/api/env/list");
  const lJson = (await lRes.json()) as any;
  expect(lJson.code).toBe(0);
  expect(lJson.data.list).toHaveLength(1);
  expect(lJson.data.list[0].profileId).toBe(pid);

  // 3. Start (returns ws_endpoint)
  const sRes = await call("/api/env/start", "POST", { profileId: pid, headless: false });
  const sJson = (await sRes.json()) as any;
  expect(sJson.code).toBe(0);
  expect(sJson.data.ws_endpoint).toContain(pid);

  // 4. Import cookies (JSON) & Export cookies (Netscape + JSON)
  const impRes = await call("/api/env/cookies/import", "POST", {
    profileId: pid,
    cookies: [{ name: "sid", value: "abc123", domain: ".example.com", path: "/", httpOnly: true, secure: true }],
  });
  const impJson = (await impRes.json()) as any;
  expect(impJson.code).toBe(0);
  expect(impJson.data.imported).toBe(1);

  const expJsonRes = await call(`/api/env/cookies/export?profileId=${pid}&format=json`);
  const expJson = (await expJsonRes.json()) as any;
  expect(expJson.code).toBe(0);
  expect(expJson.data.cookies).toHaveLength(1);

  const expNetRes = await call(`/api/env/cookies/export?profileId=${pid}&format=netscape`);
  const expNetText = await expNetRes.text();
  expect(expNetText).toContain("# Netscape HTTP Cookie File");
  expect(expNetText).toContain("#HttpOnly_.example.com");
  expect(expNetText).toContain("sid\tabc123");

  // 5. Stop & Delete confirm guard
  const stRes = await call("/api/env/stop", "POST", { profileId: pid });
  expect(((await stRes.json()) as any).code).toBe(0);
  expect(stopped).toContain(pid);

  const delDenied = await call("/api/env/delete", "POST", { profileId: pid });
  expect(((await delDenied.json()) as any).code).toBe(-1);

  const delOk = await call("/api/env/delete", "POST", { profileId: pid, confirm: true });
  expect(((await delOk.json()) as any).code).toBe(0);
  expect(store.getProfile(pid)).toBeNull();
  store.close();
});

test("RpaController supports workflow CRUD, template creation, version publish & rollback, and export/import", () => {
  const store = new ProfileStore(":memory:");
  const { launcher } = makeFakeLauncher();
  const c = new RpaController({ store, launcher, stepDelayRangeMs: [0, 0] });

  const wf = c.createFromTemplate("tpl-multi-site-warmup");
  expect(wf.version).toBe(1);
  expect(wf.status).toBe("draft");

  const pub1 = c.publishWorkflow(wf.id, "v1 release");
  expect(pub1.status).toBe("published");
  expect(pub1.versions).toHaveLength(1);

  c.updateWorkflow(wf.id, {
    name: "Updated Flow",
    description: "v2",
    steps: [{ id: "s1", type: "wait_time", minMs: 100, maxMs: 200 }],
    variables: [],
    allowedDomains: ["example.com"],
  });
  const pub2 = c.publishWorkflow(wf.id, "v2 release");
  expect(pub2.version).toBe(2);
  expect(pub2.versions).toHaveLength(2);

  const rolled = c.rollbackWorkflow(wf.id, 1);
  expect(rolled.version).toBe(1);
  expect(rolled.steps[0]?.type).toBe("loop");

  const copy = c.duplicateWorkflow(wf.id);
  expect(copy.name).toContain("(Copy)");
  expect(c.listWorkflows()).toHaveLength(2);

  c.deleteWorkflow(copy.id);
  expect(c.listWorkflows()).toHaveLength(1);
  store.close();
});

test("RpaController enforces concurrency, skips running & Firefox, requires no-proxy confirmation, redacts secrets, and reruns failed", async () => {
  const store = new ProfileStore(":memory:");
  store.upsertProfile(makeProfile("p1"));
  store.upsertProfile(makeProfile("p2", { proxy: null }));
  store.upsertProfile(makeProfile("p-open"));
  store.upsertProfile(
    makeProfile("p-ff", {
      engine: "firefox",
      firefox: { version: 1, runtimeVersion: "test-firefox", config: { timezone: "America/New_York" } },
    }),
  );
  store.recordLaunch({ profileId: "p-open", pid: 99, debugPort: 9500, ws: "ws://127.0.0.1:9500", startedAt: Date.now() });

  const { launcher, running, stopped } = makeFakeLauncher();
  running.add("p-open");
  let failP2 = true;

  const controller = new RpaController({
    store,
    launcher,
    stepDelayRangeMs: [0, 0],
    runWorkflow: async ({ profileId, workflow, onStepStart, onStepDone }) => {
      for (const s of workflow.steps) {
        onStepStart(s);
        if (profileId === "p2" && failP2) {
          const msg = redactSensitiveText("Failed with secret SUPER_SECRET_PASS", new Set(["SUPER_SECRET_PASS"]))!;
          onStepDone({
            stepId: s.id,
            stepType: s.type,
            label: s.label || s.type,
            status: "failed",
            durationMs: 12,
            error: msg,
            startedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
          });
          throw new Error(msg);
        }
        onStepDone({
          stepId: s.id,
          stepType: s.type,
          label: s.label || s.type,
          status: "ok",
          durationMs: 10,
          startedAt: new Date().toISOString(),
          finishedAt: new Date().toISOString(),
        });
      }
      return { logs: [], variables: {} };
    },
  });

  const wf = controller.createWorkflow({
    name: "Multi Test",
    description: "",
    steps: [{ id: "step-1", type: "wait_time", minMs: 100, maxMs: 100 }],
    variables: [{ name: "pass", type: "string", value: "SUPER_SECRET_PASS", sensitive: true }],
    allowedDomains: [],
  });

  // 1. No proxy prompts NO_PROXY_CONFIRM_REQUIRED
  let caught: unknown;
  try {
    controller.startRun({ workflowId: wf.id, profileIds: ["p1", "p2", "p-open", "p-ff"] });
  } catch (e) {
    caught = e;
  }
  expect(caught).toBeInstanceOf(RpaError);
  expect((caught as RpaError).code).toBe("NO_PROXY_CONFIRM_REQUIRED");

  // 2. Confirmed run finishes with p1 succeeded, p2 failed, p-open & p-ff skipped
  const r1 = controller.startRun({
    workflowId: wf.id,
    profileIds: ["p1", "p2", "p-open", "p-ff"],
    allowNoProxy: true,
    headless: true,
    threadCount: 2,
  });
  expect(r1.autoClose).toBe(true);
  await controller.waitForIdle();

  const hist = controller.listHistory();
  expect(hist[0]!.succeededProfiles).toBe(1);
  expect(hist[0]!.failedProfiles).toBe(1);
  expect(hist[0]!.skippedProfiles).toBe(2);
  expect(JSON.stringify(hist[0])).not.toContain("SUPER_SECRET_PASS");
  expect(stopped).toContain("p1");
  expect(stopped).toContain("p2");
  expect(running.has("p-open")).toBe(true);

  // 3. Rerun failed profiles
  failP2 = false;
  controller.rerunFailed(hist[0]!.id);
  await controller.waitForIdle();
  const latest = controller.listHistory()[0]!;
  expect(latest.totalProfiles).toBe(1);
  expect(latest.succeededProfiles).toBe(1);
  store.close();
});

test("runRpaCdpWorkflow executes navigate, condition, loop/break, extract, screenshot artifact, and allowlist block", async () => {
  const artifactRoot = mkdtempSync(join(tmpdir(), "mlionix-rpa-art-"));
  const server = Bun.serve({
    port: 0,
    fetch: (req, srv) => (srv.upgrade(req) ? undefined : new Response("", { status: 400 })),
    websocket: {
      message(ws, raw) {
        const { id, method, params, sessionId } = JSON.parse(String(raw));
        const reply = (result: object = {}): void => { ws.send(JSON.stringify({ id, result, ...(sessionId ? { sessionId } : {}) })); };
        const emit = (evMethod: string, evParams: object): void => {
          ws.send(JSON.stringify({ method: evMethod, params: evParams, sessionId: "tab-1" }));
        };

        if (method === "Target.getTargets") return reply({ targetInfos: [{ targetId: "t1", type: "page", url: "about:blank" }] });
        if (method === "Target.attachToTarget") return reply({ sessionId: "tab-1" });
        if (method === "Page.getFrameTree") return reply({ frameTree: { frame: { id: "f1" } } });
        if (method === "Page.navigate") {
          reply({ frameId: "f1" });
          emit("Network.responseReceived", {
            type: "Document",
            frameId: "f1",
            response: { status: 200, url: String(params.url) },
          });
          emit("Page.loadEventFired", { timestamp: Date.now() });
          return;
        }
        if (method === "Page.captureScreenshot") {
          return reply({ data: Buffer.from("fake-png-bytes").toString("base64") });
        }
        if (method === "Runtime.evaluate") {
          const expr = String(params?.expression ?? "");
          if (expr.includes("cf-turnstile")) return reply({ result: { type: "boolean", value: false } });
          if (expr === "document.title") return reply({ result: { type: "string", value: "Allowed Demo Title" } });
          return reply({ result: { type: "object", value: { found: true, x: 50, y: 40, text: "Hello", value: "", attr: "" } } });
        }
        reply({});
      },
    },
  });

  try {
    const store = new ProfileStore(":memory:");
    const { launcher } = makeFakeLauncher();
    const controller = new RpaController({ store, launcher, artifactRoot, stepDelayRangeMs: [0, 0] });
    const wf = controller.createWorkflow({
      name: "CDP Test",
      description: "",
      allowedDomains: ["allowed.example"],
      variables: [{ name: "pageTitle", type: "string", value: "" }],
      steps: [
        { id: "s1", type: "navigate", url: "https://allowed.example/home", timeoutSec: 10 },
        { id: "s2", type: "extract", field: "title", saveTo: "pageTitle" },
        {
          id: "s3",
          type: "condition",
          check: "var_contains",
          variableName: "pageTitle",
          expected: "Allowed",
          thenSteps: [{ id: "s3a", type: "screenshot", name: "matched" }],
          elseSteps: [],
        },
        {
          id: "s4",
          type: "loop",
          mode: "count",
          count: 5,
          itemVariable: "n",
          steps: [{ id: "s4a", type: "break_loop" }],
        },
        { id: "s5", type: "navigate", url: "https://blocked-outside.example/", onFailure: "continue" },
      ],
    });

    const artifacts: string[] = [];
    const res = await runRpaCdpWorkflow({
      runId: "run-1",
      profileId: "p1",
      ws: `ws://127.0.0.1:${server.port}/devtools/browser/1`,
      workflow: wf,
      steps: wf.steps,
      headless: false,
      blockImages: true,
      blockVideo: false,
      signal: new AbortController().signal,
      random: () => 0.5,
      stepDelayRangeMs: [0, 0],
      saveArtifact: (name) => {
        artifacts.push(name);
        return name;
      },
      onStepStart: () => {},
      onStepDone: () => {},
    });

    expect(res.variables.pageTitle).toBe("Allowed Demo Title");
    expect(res.blocked).toBe(true);
    expect(artifacts.length).toBeGreaterThanOrEqual(2); // matched screenshot + blocked diagnostic screenshot
    store.close();
  } finally {
    server.stop(true);
    rmSync(artifactRoot, { recursive: true, force: true });
  }
});

test("/ui/api/rpa/* enforces same-origin & drives state/workflows/runs/artifacts", async () => {
  const artifactRoot = mkdtempSync(join(tmpdir(), "mlionix-rpa-ui-"));
  const store = new ProfileStore(":memory:");
  store.upsertProfile(makeProfile("p1"));
  const { launcher } = makeFakeLauncher();
  const controller = new RpaController({
    store,
    launcher,
    artifactRoot,
    stepDelayRangeMs: [0, 0],
    runWorkflow: async ({ saveArtifact, onStepStart, onStepDone, workflow }) => {
      const step = workflow.steps[0]!;
      onStepStart(step);
      const art = saveArtifact("ok.png", new Uint8Array([137, 80, 78, 71]));
      onStepDone({
        stepId: step.id,
        stepType: step.type,
        label: "Done",
        status: "ok",
        durationMs: 5,
        artifactFile: art,
        startedAt: new Date().toISOString(),
        finishedAt: new Date().toISOString(),
      });
      return { logs: [], variables: {} };
    },
  });

  const call = (path: string, method = "GET", body?: object, origin = "http://127.0.0.1") =>
    handleUiRequest(
      new Request(`http://127.0.0.1${path}`, {
        method,
        headers: { origin, ...(body ? { "content-type": "application/json" } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}),
      }),
      launcher,
      store,
      null,
      { rpa: controller },
    );

  const cross = await call("/ui/api/rpa/state", "GET", undefined, "https://evil.test");
  expect(cross?.status).toBe(403);

  const stRes = await call("/ui/api/rpa/state");
  expect(stRes?.status).toBe(200);
  expect((((await stRes!.json()) as any).templates)).toHaveLength(4);

  const createRes = await call("/ui/api/rpa/workflows/from-template", "POST", { templateId: "tpl-google-search-browse" });
  expect(createRes?.status).toBe(200);
  const wfId = ((await createRes!.json()) as any).workflow.id as string;

  const runRes = await call("/ui/api/rpa/runs/start", "POST", { workflowId: wfId, profileIds: ["p1"] });
  expect(runRes?.status).toBe(200);
  const runId = ((await runRes!.json()) as any).run.id as string;
  await controller.waitForIdle();

  expect(existsSync(join(artifactRoot, runId, "ok.png"))).toBe(true);
  const artRes = await call(`/ui/api/rpa/artifacts/${runId}/ok.png`);
  expect(artRes?.status).toBe(200);
  expect(new Uint8Array(await artRes!.arrayBuffer())).toEqual(new Uint8Array([137, 80, 78, 71]));

  store.close();
  rmSync(artifactRoot, { recursive: true, force: true });
});
