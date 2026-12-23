/**
 * Dashboard + API server. Serves the Phase A web UI at "/" and routes
 * `/ui/api/*` to the dashboard API, with the AdsPower-compatible API
 * (handleRequest) as the fallback — so automation `/api/v1|v2/*` calls are
 * unaffected. The HTML import lives only here so unit tests (which import
 * server.ts / ui.ts) never trigger React bundling.
 */

import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import { MLIONIX_VERSION } from "./version.ts";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";
import index from "./web/index.html";
import { Launcher, profileDisplayNo } from "./launcher.ts";
import { parseProfileLabelMode, resolveProfileDisplayLabel } from "./profile-card-extension.ts";
import { ProfileStore } from "./store.ts";
import type { RemoteCoordinator } from "./remote.ts";
import type { AppConfigStore } from "./app-config.ts";
import type { CloudAuthRuntime } from "./cloud-auth.ts";
import type { CloudConnectionRuntime } from "./cloud-connection.ts";
import type { CloudBrowserLifecycle } from "./cloud-browser.ts";
import { helperEnvironment, type McpTunnelLifecycle } from "./mcp-tunnel.ts";
import type { PendingSyncRuntime } from "./pending-sync.ts";
import type { StatePaths } from "./paths.ts";
import {
  handleRequest,
  handleRemoteBrowserControl,
  handleCloudBrowserControl,
  handleAutomationHealthSnapshot,
  isAdsPowerBrowserControl,
  isLoopbackAddress,
  type BrowserLifecycleContext,
} from "./server.ts";
import { handleUiRequest, type UiHealthMetadata } from "./ui.ts";
import { ScriptLibrary, ScriptSupervisor, prefetchPythonFor } from "./scripts.ts";
import { AgentRunner, InProcessToolSession, McpHelperSession, cloudChat, ownModelChat, spawnMcpHelper } from "./agent-runner.ts";
import { ChannelGateway } from "./channels/gateway.ts";
import { ScheduledPlanService } from "./scheduled-plans.ts";
import { handleTrashRequest } from "./trash.ts";
import { PythonRuntime } from "./python-runtime.ts";
import { resolvePlaywrightRuntime } from "./playwright-runtime.ts";

import { exitTimezoneForEdit, handleUserApi, profileWithEdits, type ProfileRoster } from "./adspower-users.ts";
import { proxyUrl } from "./proxy.ts";
import { CloudProfileEditor } from "./cloud-profile-editor.ts";
import {
  AGENT_CONTROL_MAX_MESSAGE_BYTES,
  AGENT_CONTROL_PATH,
  AGENT_CONTROL_PROTOCOL,
  AgentControlHub,
  type AgentControlSession,
  validAgentAuthorization,
} from "./agent-control.ts";
import {
  LifecycleAdmissionController,
  dispatchWithLifecycleAdmission,
  type LifecycleAdmissionOptions,
} from "./lifecycle-admission.ts";
import { WindowSyncController } from "./window-sync.ts";
import {
  EphemeralManager,
  getOrCreateEphemeralManager,
  getOrCreateSecretBroker,
} from "./ephemeral-manager.ts";
import type { SecretBroker } from "./secret-broker.ts";
import { getOrCreateDevGovernance, isAllowedLoopbackOrigin, isStrictLoopbackHost, type DevGovernance } from "./dev-governance.ts";

export interface DashboardServerOptions {
  launcher: Launcher;
  store: ProfileStore;
  /** Fully isolated Temp Workspace store & launcher (separate DB, browser profiles dir, proxy pool, trash, folders). */
  tempStore?: ProfileStore;
  tempLauncher?: Launcher;
  /** When set, the dashboard routes profiles/open/close/import/move via the hub. */
  remote?: RemoteCoordinator | null;
  appConfig?: AppConfigStore;
  paths?: StatePaths;
  defaultCloudUrl?: string;
  cloudAuth?: CloudAuthRuntime;
  cloudConnection?: CloudConnectionRuntime;
  pendingSync?: PendingSyncRuntime;
  cloudBrowser?: CloudBrowserLifecycle;
  mcpTunnel?: McpTunnelLifecycle;
  port?: number;
  /**
   * Bind address. Loopback only by default — the dashboard and API are
   * unauthenticated and can start/stop browsers, so they must not be reachable
   * from other hosts. Remote access is Phase B (VPS behind Tailscale + auth).
   */
  hostname?: string;
  log?: (msg: string) => void;
  lifecycleAdmissionOptions?: LifecycleAdmissionOptions;
  lifecycleAdmission?: LifecycleAdmissionController;
  health?: UiHealthMetadata | null;
  /** Desktop-generated nonce used by the installed agent adapter. */
  agentNonce?: string;
  /** Desktop-generated nonce injected into the Tauri main WebView to authenticate sensitive /ui/api/* routes. */
  uiNonce?: string;
  /** Optional custom multi-window synchronizer controller; defaults to a shared per-server instance. */
  sync?: WindowSyncController;
  ephemeral?: EphemeralManager;
  secrets?: SecretBroker;
  governance?: DevGovernance;
}

type AgentSocketData = {
  session: AgentControlSession;
};

function escapeHtml(s: unknown): string {
  return String(s ?? "").replace(/[&<>"]/g, (c) => (({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }) as Record<string, string>)[c]!);
}

/**
 * AdsPower-style identity card for one profile: Name / Profile-No / Group / Platform /
 * Proxy and stored identity data only. This page never makes an egress lookup:
 * the operator can use the dashboard's explicit proxy check when needed.
 */
function renderProfileCard(store: ProfileStore, id: string): Response {
  const p = store.getProfile(id);
  if (!p) return new Response("unknown profile", { status: 404, headers: { "content-type": "text/plain" } });
  const engine = typeof p === "object" && "engine" in p && p.engine === "firefox" ? "firefox" : "chromium";
  // Named as in the dashboard.
  const browser = engine === "firefox" ? "MlioNix Firefox" : p.chromiumRuntime ? "MlioNix Chromium" : "CloakBrowser";
  const capabilities = engine === "firefox"
    ? "Native Firefox profile · Playwright, MCP, and Firefox add-ons"
    : "CDP, PDF, and Chrome extensions";
  // Same number the browser window title and identity bookmark show: the
  // operator's custom NO. first, the store serial as fallback.
  const no = profileDisplayNo(p.customNo, store.getSerial(id)) ?? "?";
  const proxy = p.proxy ? `${p.proxy.type}://${p.proxy.host}:${p.proxy.port}` : "none";
  const labelMode = parseProfileLabelMode(store.getUiPreference("profileLabelMode"));
  const title = resolveProfileDisplayLabel(p.name, no === "?" ? null : no, labelMode);
  const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title>
<style>
  body{font-family:'Segoe UI',system-ui,sans-serif;margin:0;background:#0f172a;color:#e2e8f0}
  .hero{background:linear-gradient(135deg,#1d4ed8,#2563eb);padding:26px;text-align:center}
  .browser{font-size:22px;font-weight:700;letter-spacing:.5px} .capabilities{opacity:.9;margin-top:4px}
  .card{max-width:640px;margin:22px auto;background:#1e293b;border-radius:12px;overflow:hidden;box-shadow:0 10px 30px rgba(0,0,0,.3)}
  h2{padding:16px 20px 6px;margin:0;font-size:15px;letter-spacing:.5px;opacity:.6;text-transform:uppercase}
  .row{display:flex;justify-content:space-between;gap:16px;padding:13px 20px;border-top:1px solid #334155}
  .k{opacity:.65} .v{font-weight:600;text-align:right;word-break:break-all}
</style></head>
<body>
  <div class="hero"><div class="browser">${escapeHtml(browser)}</div><div class="capabilities">${escapeHtml(capabilities)}</div></div>
  <div class="card">
    <h2>Account</h2>
    <div class="row"><span class="k">Name</span><span class="v">${escapeHtml(p.name)}</span></div>
    <div class="row"><span class="k">Profile No / ID</span><span class="v">${escapeHtml(no)} / ${escapeHtml(id)}</span></div>
    <div class="row"><span class="k">Group</span><span class="v">${escapeHtml(p.group) || "—"}</span></div>
    <div class="row"><span class="k">Platform</span><span class="v">${escapeHtml(p.platform) || "—"}</span></div>
    <div class="row"><span class="k">Browser</span><span class="v">${escapeHtml(browser)}</span></div>
    <div class="row"><span class="k">Timezone</span><span class="v">${escapeHtml(p.timezone) || "—"}</span></div>
    <div class="row"><span class="k">Proxy</span><span class="v">${escapeHtml(proxy)}</span></div>
  </div>
</body></html>`;
  return new Response(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" } });
}

function cloudAutomationError(req: Request, opts: DashboardServerOptions): Response | null {
  if (opts.appConfig?.read().mode !== "cloud" || opts.remote) return null;
  const pathname = new URL(req.url).pathname;
  if (
    opts.cloudBrowser &&
    (pathname === "/api/v1/status" || pathname === "/status" || isAdsPowerBrowserControl(pathname) ||
      isCloudProfileRoute(req))
  ) {
    return null;
  }
  return Response.json(
    { ok: false, error: "MlioNix Cloud does not expose this local API route" },
    { status: 503 },
  );
}

function automationHealthResponse(
  req: Request,
  clientAddress: string | undefined,
  remote: RemoteCoordinator | null | undefined,
): Response | Promise<Response> | null {
  if (new URL(req.url).pathname !== "/api/xactions/health-snapshot") return null;
  if (!isLoopbackAddress(clientAddress)) {
    return Response.json({ ok: false, error: "loopback access only" }, { status: 403 });
  }
  if (!remote) {
    return Response.json({ ok: false, error: "remote hub is not configured" }, { status: 503 });
  }
  return handleAutomationHealthSnapshot(req, remote);
}

/** AdsPower list/create/update routes backed by Cloud folders and profiles. */
function isCloudProfileRoute(req: Request): boolean {
  const pathname = new URL(req.url).pathname;
  return (req.method === "GET" && (pathname === "/api/v1/group/list" || pathname === "/api/v1/user/list")) ||
    (req.method === "POST" && (pathname === "/api/v1/group/create" || pathname === "/api/v1/user/create" ||
      pathname === "/api/v1/user/update"));
}

async function handleAutomationRequest(
  req: Request,
  opts: DashboardServerOptions,
  lifecycle: BrowserLifecycleContext,
): Promise<Response> {
  const { launcher, store } = opts;
  const pathname = new URL(req.url).pathname;
  const isPublicDoc =
    req.method === "GET" &&
    (pathname === "/api/openapi.json" || pathname === "/llms.txt" || pathname === "/llms-full.txt");
  if (lifecycle.governance) {
    const auth = lifecycle.governance.authorizeAndThrottle(req, { allowPublicDoc: isPublicDoc });
    if (!auth.ok) return auth.response;
  }
  if (!opts.remote && opts.cloudBrowser && isCloudProfileRoute(req)) {
    const cloudBrowser = opts.cloudBrowser;
    try {
      const listGroups = async () => {
        if (!opts.cloudConnection) throw new Error("Cloud connection is unavailable");
        const { folders } = await opts.cloudConnection.client.listFolders();
        return folders.filter((folder) => folder.archivedAt === null).map((folder) => folder.name);
      };
      const roster: ProfileRoster = {
        listProfiles: async () => (await cloudBrowser.listRoster()).profiles,
        listGroups,
        createGroup: async (name) => {
          if (!(await listGroups()).includes(name)) await opts.cloudConnection!.client.createFolder(name);
        },
        createProfile: (profile) => cloudBrowser.create(profile),
        // Same paths as the Edit dialog: a profile open on this device is edited
        // live and its session sync carries the change; a closed one is saved to Cloud.
        updateProfile: async (id, edits) => {
          if (cloudBrowser.canEditLive?.(id) === true) {
            const live = store.getProfile(id);
            if (!live) throw new Error(`no such profile: ${id}`);
            const timezone = await exitTimezoneForEdit(live, edits);
            if (!(await cloudBrowser.commitLiveEdit?.(profileWithEdits(live, edits, timezone)))) {
              throw new Error("the browser just closed; retry the update");
            }
            return;
          }
          if (!opts.cloudConnection) throw new Error("Cloud connection is unavailable");
          const editor = new CloudProfileEditor(opts.cloudConnection.client, store);
          const { expectedVersion } = await editor.get(id);
          // The Cloud editor takes the Edit dialog's proxy text and looks up the new proxy's timezone.
          const { proxy, ...set } = edits;
          await editor.save(id, expectedVersion, "proxy" in edits ? { ...set, proxy: proxy ? proxyUrl(proxy) : "" } : set);
        },
      };
      const users = await handleUserApi(req, launcher, store, null, undefined, roster);
      if (users) return users;
    } catch (error) {
      return Response.json({ code: -1, msg: error instanceof Error ? error.message : String(error), data: {} });
    }
  }
  const users = await handleUserApi(req, launcher, store, opts.remote);
  if (users) return users;
  if (opts.remote && isAdsPowerBrowserControl(pathname)) {
    return handleRemoteBrowserControl(req, opts.remote, launcher, store, lifecycle);
  }
  if (opts.cloudBrowser && isAdsPowerBrowserControl(pathname)) {
    return handleCloudBrowserControl(req, opts.cloudBrowser, launcher, store, lifecycle);
  }
  return handleRequest(req, launcher, store, lifecycle);
}

export function serveAutomationApi(opts: Omit<DashboardServerOptions, "hostname">) {
  const { port = 50400 } = opts;
  const hostname = "127.0.0.1";
  const log = opts.log ?? ((m) => console.log(`[mlionix] ${m}`));
  const admission = opts.lifecycleAdmission ?? new LifecycleAdmissionController(opts.lifecycleAdmissionOptions);
  const governance = opts.governance ?? getOrCreateDevGovernance(opts.store, {
    tokenFilePath: opts.paths ? join(opts.paths.root, ".mlionix-local-token") : undefined,
    port,
  });
  const lifecycle: BrowserLifecycleContext = { admission, governance };
  try {
    const server = Bun.serve({
      port,
      hostname,
      idleTimeout: 240,
      fetch: async (req, server) => {
        if (!isStrictLoopbackHost(req.headers.get("host"), false)) {
          return Response.json({ ok: false, error: "forbidden Host header" }, { status: 403 });
        }
        const health = automationHealthResponse(req, server.requestIP(req)?.address, opts.remote);
        if (health) return health;
        return dispatchWithLifecycleAdmission(req, admission, async () => {
          const cloudError = cloudAutomationError(req, opts);
          if (cloudError) return cloudError;
          return handleAutomationRequest(req, opts, lifecycle);
        });
      },
    });
    if (server.port) governance.setRuntimeInfo({ port: server.port });
    log(`automation API on http://${hostname}:${server.port}`);
    return server;
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    const message = `automation API could not bind to http://${hostname}:${port}: ${detail}`;
    log(message);
    throw new Error(message);
  }
}

export function serveDesktopAutomationApi(opts: Omit<DashboardServerOptions, "hostname" | "port">) {
  try {
    return serveAutomationApi({ ...opts, port: 50400 });
  } catch {
    return undefined;
  }
}

const TEMP_SCOPED_API_PREFIXES = [
  "/ui/api/profiles",
  "/ui/api/groups",
  "/ui/api/saved-proxies",
  "/ui/api/proxies",
  "/ui/api/proxy/check",
  "/ui/api/trash",
  "/ui/api/import",
  "/ui/api/export",
  "/ui/api/extensions",
  "/ui/api/sync",
  "/ui/api/cookie-bot",
  "/ui/api/rpa",
  "/ui/api/cache",
] as const;

function isTempWorkspaceScopedRoute(pathname: string): boolean {
  for (const prefix of TEMP_SCOPED_API_PREFIXES) {
    if (pathname === prefix || pathname.startsWith(prefix + "/")) return true;
  }
  return false;
}

export function serveDashboard(opts: DashboardServerOptions) {
  const { launcher, store, port = 50400, hostname = "127.0.0.1" } = opts;
  store.clearAllProxyCheckStatuses();
  const runtimeMode = opts.appConfig?.read().mode;
  const log = opts.log ?? ((m) => console.log(`[mlionix] ${m}`));
  const sync = opts.sync ?? new WindowSyncController({ store, log, apiBaseUrl: `http://127.0.0.1:${port}` });
  let tempStore = opts.tempStore;
  let tempLauncher = opts.tempLauncher;
  let tempSync: WindowSyncController | undefined = tempStore
    ? new WindowSyncController({ store: tempStore, log, apiBaseUrl: `http://127.0.0.1:${port}` })
    : undefined;
  tempStore?.clearAllProxyCheckStatuses();
  let liveServerPort = port;
  const tempPaths: StatePaths | undefined = opts.paths
    ? {
        ...opts.paths,
        database: opts.paths.tempDatabase,
        profiles: opts.paths.tempProfiles,
        extensions: opts.paths.tempExtensions,
      }
    : undefined;
  // P1-1: Lazily initialize the temporary workspace store/launcher/sync only when actually used
  // (or when a persisted tempDatabase already exists on disk), avoiding idle startup overhead.
  const ensureTempWorkspace = (createIfMissing = true): boolean => {
    if (tempStore && tempLauncher) return true;
    if (!opts.paths) return false;
    if (!createIfMissing && !existsSync(opts.paths.tempDatabase)) return false;
    mkdirSync(opts.paths.tempProfiles, { recursive: true });
    mkdirSync(opts.paths.tempExtensions, { recursive: true });
    tempStore = new ProfileStore(opts.paths.tempDatabase);
    tempStore.clearAllProxyCheckStatuses();
    tempLauncher = new Launcher({
      store: tempStore,
      extensionSourceStore: store,
      dataRoot: opts.paths.tempProfiles,
      chromiumRuntimeRoot: join(opts.paths.root, "runtimes"),
      portRange: { start: 10333, end: 10999 },
    });
    tempSync = new WindowSyncController({
      store: tempStore,
      log,
      apiBaseUrl: `http://${hostname}:${liveServerPort}`,
    });
    tempSync.setApiTokenProvider(() => governance.getRawToken());
    return true;
  };
  const secretBroker = getOrCreateSecretBroker(store, log, opts.secrets);
  const ephemeralManager = getOrCreateEphemeralManager(store, launcher, secretBroker, log, opts.ephemeral);
  const governance = opts.governance ?? getOrCreateDevGovernance(store, {
    tokenFilePath: opts.paths ? join(opts.paths.root, ".mlionix-local-token") : undefined,
    port,
  });
  sync.setApiTokenProvider(() => governance.getRawToken());
  tempSync?.setApiTokenProvider(() => governance.getRawToken());
  secretBroker.reconcileOnStartup();
  ephemeralManager.startJanitor();
  void ephemeralManager.runStartupSweep();
  const admission = opts.lifecycleAdmission ?? new LifecycleAdmissionController(opts.lifecycleAdmissionOptions);
  const lifecycle: BrowserLifecycleContext = { admission, ephemeral: ephemeralManager, secrets: secretBroker, governance };
  const agentNonce = opts.agentNonce;
  const uiNonce = opts.uiNonce ?? (typeof process.env.MLIONIX_UI_NONCE === "string" && process.env.MLIONIX_UI_NONCE.trim() ? process.env.MLIONIX_UI_NONCE.trim() : undefined);
  if ("MLIONIX_UI_NONCE" in process.env) {
    delete process.env.MLIONIX_UI_NONCE;
  }
  const internalAgentCapability = randomBytes(32).toString("hex");
  const agentControlDeps = {
    launcher,
    store,
    admission,
    remote: opts.remote,
    cloudBrowser: opts.cloudBrowser,
    cloudConnection: opts.cloudConnection,
    governance,
    ephemeral: ephemeralManager,
    secrets: secretBroker,
    internalAgentCapability,
    log,
  };
  const agentHub = agentNonce ? new AgentControlHub(agentControlDeps) : undefined;
  const library = agentNonce && opts.paths ? new ScriptLibrary(opts.paths.root, runtimeMode === "cloud", opts.cloudConnection, opts.defaultCloudUrl) : undefined;
  // The desktop app downloads Python for Python scripts; a source checkout uses python3.
  const python = library && resolvePlaywrightRuntime().kind === "packaged"
    ? new PythonRuntime(join(opts.paths!.root, "runtimes"), { log })
    : undefined;
  const scripts = library && agentNonce ? {
    library, nonce: agentNonce, python,
    runner: new ScriptSupervisor({
      root: opts.paths!.root, library, launcher, store, admission, python,
      remote: opts.remote, cloudBrowser: opts.cloudBrowser, cloudConnection: opts.cloudConnection, log,
    }),
  } : undefined;
  // The desktop app drives browsers through its packaged `mlionix-mcp` helper; a source checkout
  // runs the same MCP host inside this server.
  const playwrightRuntime = resolvePlaywrightRuntime();
  const packaged = playwrightRuntime.kind === "packaged";
  const agentControl = agentHub ?? new AgentControlHub(agentControlDeps);
  const agent = opts.paths && (!packaged || scripts) ? new AgentRunner({
    root: opts.paths.root,
    scope: () => runtimeMode === "cloud" ? opts.cloudConnection?.accountId() : "local",
    openTools: packaged
      ? (filesDir) => new McpHelperSession(() => {
        const env = { ...helperEnvironment(), MLIONIX_APP_VERSION: process.env.MLIONIX_APP_VERSION || MLIONIX_VERSION, MLIONIX_INTERNAL_CAPABILITY: internalAgentCapability };
        const bundledNode = join(playwrightRuntime.root, "node", process.platform === "win32" ? "node.exe" : "node");
        const mcpHostScript = join(playwrightRuntime.root, "agent", "mcp-host.mjs");
        if (existsSync(bundledNode) && existsSync(mcpHostScript)) {
          return spawnMcpHelper(bundledNode, env, filesDir, [mcpHostScript]);
        }
        const mcpBin = join(dirname(process.execPath), process.platform === "win32" ? "mlionix-mcp.exe" : "mlionix-mcp");
        return spawnMcpHelper(mcpBin, env, filesDir, ["serve"]);
      }, filesDir)
      // A computed path keeps the compiled sidecar from bundling the MCP host and Playwright.
      : (filesDir) => new InProcessToolSession(async () => (await import(pathToFileURL(join(import.meta.dir, "agent", "in-process-host.mjs")).href))
        .connectInProcess(agentControl.connect()), filesDir),
    cloudChat: () => {
      const client = runtimeMode === "cloud" && opts.cloudConnection?.accountId() ? opts.cloudConnection.client : undefined;
      return client ? cloudChat((body, signal) => client.aiChat(body, signal)) : undefined;
    },
    ownChat: (settings) => ownModelChat(settings),
    trash: async (operation, profileIds) => {
      const response = await handleTrashRequest(new Request(`http://127.0.0.1/ui/api/trash${operation === "restore" ? "/restore" : ""}`, {
        method: operation === "restore" ? "POST" : "GET",
        ...(operation === "restore" ? { body: JSON.stringify({ ids: profileIds ?? [] }) } : {}),
      }), store, launcher, { cloudBrowser: opts.cloudBrowser, cloudConnection: opts.cloudConnection, cloudAuth: opts.cloudAuth });
      const body = await response.json() as Record<string, unknown>;
      if (body.ok !== true) throw new Error(String(body.error ?? "Trash request failed"));
      const { ok: _ok, ...result } = body;
      return result;
    },
    log,
    defaultRequireToolApproval: true,
    onAudit: (ev) => {
      try {
        store.appendDevAuditEvent({
          eventId: `evt_${randomBytes(8).toString("hex")}`,
          source: "local_api",
          actor: "agent-commander",
          action: ev.action,
          resource: ev.resource,
          status: ev.status,
          errorCode: ev.status === "denied" ? "USER_DENIED" : "",
          requestId: "",
          idempotencyKey: "",
          detailJson: JSON.stringify(ev.detail),
          createdAt: Date.now(),
        });
      } catch {}
    },
  }) : undefined;
  const channels = agent && opts.paths ? new ChannelGateway({ root: opts.paths.root, agent, log }) : undefined;
  if (channels) {
    void channels.start().catch((error) => log(`channel gateway start failed: ${error instanceof Error ? error.message : String(error)}`));
  }
  const scheduledPlans = new ScheduledPlanService({ store, agent, log });
  scheduledPlans.start();
  if (library && python) {
    python.prune();
    // A user who already has a Python script gets the runtime before the first run.
    void library.list().then((items) => prefetchPythonFor(python, items), () => {});
  }
  const server = Bun.serve<AgentSocketData>({
    port,
    hostname,
    // Queue wait plus a complete remote restore can legitimately hold a lifecycle
    // response for several minutes while the shared transition cap does its job.
    idleTimeout: 240,
    // Development mode watches the app folder for hot reload. On Windows that
    // watcher leaks kernel memory on every database write until the host stalls.
    development: false,
    routes: { "/": index },
    websocket: {
      maxPayloadLength: AGENT_CONTROL_MAX_MESSAGE_BYTES,
      message(socket, message) {
        const raw = typeof message === "string" ? message : new Uint8Array(message);
        void socket.data.session.enqueue(raw).then((response) => {
          socket.send(JSON.stringify(response));
        });
      },
      close(socket) {
        void socket.data.session.disconnect();
      },
    },
    fetch: async (req, server) => {
      const boundToLoopback = hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1";
      if (boundToLoopback && !isStrictLoopbackHost(req.headers.get("host"), false)) {
        return Response.json({ ok: false, error: "forbidden Host header" }, { status: 403 });
      }
      const reqUrl = new URL(req.url);
      if ((reqUrl.pathname === "/ui/api/scripts" || reqUrl.pathname.startsWith("/ui/api/scripts/")
        || reqUrl.pathname === "/ui/api/agent" || reqUrl.pathname.startsWith("/ui/api/agent/")
        || reqUrl.pathname === "/ui/api/scheduled-plans" || reqUrl.pathname.startsWith("/ui/api/scheduled-plans/")
        || reqUrl.pathname === "/ui/api/dev" || reqUrl.pathname.startsWith("/ui/api/dev/")
        || reqUrl.pathname === "/api/v1/ephemeral/profiles" || reqUrl.pathname.startsWith("/api/v1/sessions/")
        || reqUrl.pathname === "/api/v1/secrets" || reqUrl.pathname.startsWith("/api/v1/secrets/"))
        && !isLoopbackAddress(server.requestIP(req)?.address)) {
        return Response.json({ ok: false, error: "loopback access only" }, { status: 403 });
      }
      if (reqUrl.pathname === AGENT_CONTROL_PATH) {
        if (!isLoopbackAddress(server.requestIP(req)?.address)) {
          return Response.json({ ok: false, error: "loopback access only" }, { status: 403 });
        }
        const wsOrigin = req.headers.get("origin");
        if (wsOrigin !== null && !isAllowedLoopbackOrigin(wsOrigin)) {
          return Response.json({ ok: false, error: "cross-origin WebSocket forbidden" }, { status: 403 });
        }
        if (!agentHub || !agentNonce) {
          return Response.json({ ok: false, error: "agent control is unavailable" }, { status: 503 });
        }
        if (req.headers.get("sec-websocket-protocol") !== AGENT_CONTROL_PROTOCOL) {
          return Response.json({ ok: false, error: "agent protocol mismatch" }, { status: 426 });
        }
        if (!validAgentAuthorization(req.headers.get("authorization"), agentNonce)) {
          return Response.json({ ok: false, error: "agent authorization failed" }, { status: 401 });
        }
        const session = agentHub.connect();
        const upgraded = server.upgrade(req, {
          data: { session },
        });
        if (!upgraded) {
          void session.disconnect();
          return Response.json({ ok: false, error: "WebSocket upgrade failed" }, { status: 400 });
        }
        return undefined;
      }
      // The automation client publishes through this local coordinator without entering the
      // browser lifecycle admission queue. Even if the dashboard is deliberately
      // bound beyond loopback, this ingestion route remains local-only.
      const health = automationHealthResponse(req, server.requestIP(req)?.address, opts.remote);
      if (health) return health;
      if (opts.cloudBrowser && req.method === "POST" && reqUrl.pathname === "/ui/api/profiles/update-file") {
        // A large batch must retain its result connection until all Cloud writes finish.
        server.timeout(req, 0);
      }

      if (reqUrl.pathname === "/ui/api/workspace-counts" && req.method === "GET") {
        const mainProfiles = store.listProfiles();
        const mainLaunches = store.listLaunches();
        if (!tempStore) ensureTempWorkspace(false);
        const tempProfiles = tempStore ? tempStore.listProfiles() : [];
        const tempLaunches = tempStore ? tempStore.listLaunches() : [];
        return Response.json(
          {
            ok: true,
            main: { total: mainProfiles.length, running: mainLaunches.length },
            temp: { total: tempProfiles.length, running: tempLaunches.length },
          },
          { headers: { "cache-control": "no-store" } },
        );
      }

      return dispatchWithLifecycleAdmission(req, admission, async () => {
        const requestedTempScope =
          req.headers.get("x-mlionix-workspace-scope") === "temp" ||
          reqUrl.searchParams.get("workspaceScope") === "temp";
        const useTempWorkspace = Boolean(
          requestedTempScope && isTempWorkspaceScopedRoute(reqUrl.pathname) && ensureTempWorkspace(true),
        );
        const ui = useTempWorkspace
          ? await handleUiRequest(req, tempLauncher!, tempStore!, null, {
              appConfig: opts.appConfig,
              paths: tempPaths,
              defaultCloudUrl: opts.defaultCloudUrl,
              cloudAuth: opts.cloudAuth,
              mcpTunnel: opts.mcpTunnel,
              health: opts.health,
              scripts,
              agent,
              channels,
              scheduledPlans,
              runtimeMode: "local",
              sync: tempSync,
              ephemeral: ephemeralManager,
              secrets: secretBroker,
              governance,
              uiNonce,
            })
          : await handleUiRequest(req, launcher, store, opts.remote, {
              appConfig: opts.appConfig,
              paths: opts.paths,
              defaultCloudUrl: opts.defaultCloudUrl,
              cloudAuth: opts.cloudAuth,
              cloudConnection: opts.cloudConnection,
              pendingSync: opts.pendingSync,
              cloudBrowser: opts.cloudBrowser,
              mcpTunnel: opts.mcpTunnel,
              health: opts.health,
              scripts,
              agent,
              channels,
              scheduledPlans,
              runtimeMode,
              sync,
              ephemeral: ephemeralManager,
              secrets: secretBroker,
              governance,
              uiNonce,
            });
        if (ui) return ui;
        const cloudError = cloudAutomationError(req, opts);
        if (cloudError) return cloudError;
        // Per-profile identity "card" (AdsPower-style landing page). Opened as a tab and
        // pointed to by the bookmark, so an operator can always see which account a window is.
        if (reqUrl.pathname === "/card") {
          const cardId = reqUrl.searchParams.get("id") ?? "";
          if (store.getProfile(cardId)) return renderProfileCard(store, cardId);
          if (!tempStore) ensureTempWorkspace(false);
          if (tempStore && tempStore.getProfile(cardId)) return renderProfileCard(tempStore, cardId);
          return renderProfileCard(store, cardId);
        }
        return handleAutomationRequest(req, opts, lifecycle);
      });
    },
  });
  if (server.port) {
    liveServerPort = server.port;
    process.env.MLIONIX_DASHBOARD_PORT = String(server.port);
    sync.setApiBaseUrl(`http://${hostname}:${server.port}`);
    tempSync?.setApiBaseUrl(`http://${hostname}:${server.port}`);
    governance.setRuntimeInfo({ port: server.port });
  }
  void agentHub?.cleanupTemporaryProfiles();
  log(`dashboard + API on http://${hostname}:${server.port}  (UI at /, MlioNix Local API under /api; AdsPower-compatible)`);
  const walMaintenanceTimer = setInterval(() => {
    store.checkpointWal("PASSIVE");
    tempStore?.checkpointWal("PASSIVE");
  }, 10 * 60_000);
  walMaintenanceTimer.unref?.();
  const originalStop = server.stop.bind(server);
  return Object.assign(server, {
    stop: (closeActiveConnections?: boolean): Promise<void> => {
      clearInterval(walMaintenanceTimer);
      scheduledPlans.stop();
      store.checkpointWal("TRUNCATE");
      tempStore?.checkpointWal("TRUNCATE");
      return Promise.all([Promise.resolve(originalStop(closeActiveConnections)), channels?.shutdown(), sync.dispose(), tempSync?.dispose(), ephemeralManager.shutdownAll()]).then(() => {});
    },
    stopScripts: () => Promise.all([scripts?.runner.shutdown(), channels?.shutdown(), agent?.shutdown(), sync.dispose(), tempSync?.dispose(), ephemeralManager.shutdownAll()]).then(() => {}),
  });
}
