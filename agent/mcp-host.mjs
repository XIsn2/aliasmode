import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { discoverRuntime } from "./runtime-client.mjs";
import { PlaywrightToolProxy } from "./playwright-proxy.mjs";

const VERSION = process.env.MLIONIX_APP_VERSION || "0.1.0-beta.32";
const EMPTY_SCHEMA = { type: "object", properties: {}, additionalProperties: false };
const FIREFOX_FILTERED_TOOLS = new Set(["browser_close", "browser_install", "browser_pdf_save"]);

function firefoxTools(tools) {
  return tools.filter((tool) => !FIREFOX_FILTERED_TOOLS.has(tool.name) && !/pdf/i.test(tool.name));
}

function safeBrowserResult(value) {
  if (value?.engine !== "firefox") return value;
  const {
    profileId, running, state, engine, capabilities, headless, alreadyOpen,
    ownedByConnection, attachedExisting, selected, closed, sync, deleted, detached,
  } = value;
  return {
    ...(profileId !== undefined ? { profileId } : {}),
    ...(running !== undefined ? { running } : {}),
    ...(state !== undefined ? { state } : {}),
    engine,
    ...(capabilities !== undefined ? { capabilities } : {}),
    ...(headless !== undefined ? { headless } : {}),
    ...(alreadyOpen !== undefined ? { alreadyOpen } : {}),
    ...(ownedByConnection !== undefined ? { ownedByConnection } : {}),
    ...(attachedExisting !== undefined ? { attachedExisting } : {}),
    ...(selected !== undefined ? { selected } : {}),
    ...(closed !== undefined ? { closed } : {}),
    ...(sync !== undefined ? { sync } : {}),
    ...(deleted !== undefined ? { deleted } : {}),
    ...(detached !== undefined ? { detached } : {}),
  };
}
const PROFILE_ID = { type: "string", minLength: 1 };
const PROXY_REPLACEMENT_ROW = {
  type: "object",
  properties: {
    profileId: PROFILE_ID,
    username: { type: "string", minLength: 1, maxLength: 255 },
    expectedVersion: { type: "integer", minimum: 1 },
    proxy: {
      type: "object",
      properties: {
        type: { type: "string", enum: ["http", "https", "socks5"] },
        host: { type: "string" },
        port: { type: "string" },
        user: { type: "string" },
        pass: { type: "string" },
      },
      required: ["type", "host", "port", "user", "pass"],
      additionalProperties: false,
    },
  },
  required: ["proxy"],
  oneOf: [
    { required: ["profileId"], not: { required: ["username"] } },
    { required: ["username"], not: { required: ["profileId"] } },
  ],
  additionalProperties: false,
};

function diagnose(message) {
  if (process.env.MLIONIX_MCP_DIAGNOSTICS === "1") {
    process.stderr.write(`[mlionix-mcp-host] ${message}\n`);
  }
}

function toolAnnotations(title, { readOnly = false, destructive = false, openWorld = false } = {}) {
  return {
    title,
    readOnlyHint: readOnly,
    destructiveHint: destructive,
    openWorldHint: openWorld,
  };
}

const ALIAS_TOOLS = [
  {
    name: "mlionix_profiles_list",
    description: "List MlioNix profiles, their proxy host:port (never credentials) and current browser state. Cloud profiles include expectedVersion and permission for editing.",
    annotations: toolAnnotations("List MlioNix profiles"),
    inputSchema: EMPTY_SCHEMA,
  },
  {
    name: "mlionix_profile_find",
    description: "Find MlioNix profiles by keyword, name, or ID. Always check uniqueMatch before acting on a profile by name.",
    annotations: toolAnnotations("Find MlioNix profiles", { readOnly: true }),
    inputSchema: {
      type: "object",
      properties: { keyword: { type: "string", minLength: 1 } },
      required: ["keyword"],
      additionalProperties: false,
    },
  },
  {
    name: "mlionix_profile_get",
    description: "Get sanitized details for a single MlioNix profile by ID (never returns passwords or cookies).",
    annotations: toolAnnotations("Get MlioNix profile detail", { readOnly: true }),
    inputSchema: {
      type: "object",
      properties: { profileId: PROFILE_ID },
      required: ["profileId"],
      additionalProperties: false,
    },
  },
  {
    name: "mlionix_groups_list",
    description: "List MlioNix profile groups with profile counts.",
    annotations: toolAnnotations("List MlioNix groups", { readOnly: true }),
    inputSchema: EMPTY_SCHEMA,
  },
  {
    name: "mlionix_tags_list",
    description: "List tags used across MlioNix profiles.",
    annotations: toolAnnotations("List MlioNix tags", { readOnly: true }),
    inputSchema: EMPTY_SCHEMA,
  },
  {
    name: "mlionix_proxies_list",
    description: "List saved proxies in MlioNix proxy library (credentials masked).",
    annotations: toolAnnotations("List MlioNix saved proxies", { readOnly: true }),
    inputSchema: EMPTY_SCHEMA,
  },
  {
    name: "mlionix_ephemeral_list",
    description: "List isolated single-use MlioNix ephemeral browser sessions.",
    annotations: toolAnnotations("List ephemeral sessions", { readOnly: true }),
    inputSchema: EMPTY_SCHEMA,
  },
  {
    name: "mlionix_ephemeral_create",
    description: "Create and launch an isolated MlioNix ephemeral browser container with TTL and automatic purge.",
    annotations: toolAnnotations("Create ephemeral session", { destructive: true, openWorld: true }),
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        engine: { type: "string", enum: ["chromium", "firefox"] },
        ttlSeconds: { type: "integer", minimum: 30, maximum: 86400 },
        deleteOnStop: { type: "boolean", default: true },
        autoStart: { type: "boolean", default: true },
        headless: { type: "boolean", default: false },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mlionix_ephemeral_complete",
    description: "Stop and purge an isolated ephemeral session directory and return its cleanup receipt.",
    annotations: toolAnnotations("Complete and purge ephemeral session", { destructive: true }),
    inputSchema: {
      type: "object",
      properties: { sessionId: { type: "string", minLength: 1 } },
      required: ["sessionId"],
      additionalProperties: false,
    },
  },
  {
    name: "mlionix_audit_query",
    description: "Query recent redacted MlioNix developer and MCP audit events.",
    annotations: toolAnnotations("Query MlioNix audit log", { readOnly: true }),
    inputSchema: {
      type: "object",
      properties: { limit: { type: "integer", minimum: 1, maximum: 50 } },
      additionalProperties: false,
    },
  },
  {
    name: "mlionix_profiles_replace_proxies",
    description: "Dry-run or apply bulk proxy replacements to closed MlioNix Cloud profiles. Apply always preflights first.",
    annotations: toolAnnotations("Replace MlioNix profile proxies", { destructive: true }),
    inputSchema: {
      type: "object",
      properties: {
        dryRun: { type: "boolean", default: true },
        replacements: {
          type: "array",
          minItems: 1,
          items: PROXY_REPLACEMENT_ROW,
        },
        csv: { type: "string", minLength: 1 },
      },
      oneOf: [
        { required: ["replacements"], not: { required: ["csv"] } },
        { required: ["csv"], not: { required: ["replacements"] } },
      ],
      additionalProperties: false,
    },
  },
  {
    name: "mlionix_profile_create",
    description: "Create a persistent MlioNix profile, or an explicit temporary profile. Without engine, Windows creates an MlioNix Chromium profile, and macOS and Linux create an MlioNix Firefox profile.",
    annotations: toolAnnotations("Create an MlioNix profile"),
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string" },
        group: { type: "string" },
        platform: { type: "string" },
        engine: { type: "string", enum: ["chromium", "firefox"] },
        chromiumRuntime: {
          type: "string",
          enum: ["mlionix", "cloakbrowser"],
          description: "Chromium profiles only. mlionix (MlioNix Chromium 155) is the default where this computer can run it. CloakBrowser profiles on one computer can be linked to each other.",
        },
        screen: { type: "string" },
        proxy: {
          anyOf: [
            { type: "null" },
            {
              type: "object",
              properties: {
                type: { type: "string", enum: ["http", "https", "socks5"] },
                host: { type: "string" },
                port: { type: "string" },
                user: { type: "string" },
                pass: { type: "string" },
              },
              additionalProperties: false,
            },
          ],
        },
        proxyFrom: { ...PROFILE_ID, description: "Copy the proxy of this profile ID (credentials included) instead of passing proxy" },
        temporary: { type: "boolean", default: false },
      },
      additionalProperties: false,
    },
  },
  {
    name: "mlionix_profile_update",
    description: "Edit a closed MlioNix profile by ID. Cloud profiles need expectedVersion from mlionix_profiles_list. Only supplied fields change; empty strings clear fields. Sessions and cookies are preserved. Returns confirmation, not credentials.",
    annotations: toolAnnotations("Edit an MlioNix profile", { destructive: true }),
    inputSchema: {
      type: "object",
      properties: {
        profileId: PROFILE_ID,
        proxyFrom: { ...PROFILE_ID, description: "Copy the proxy of this profile ID (credentials included) instead of set.proxy" },
        expectedVersion: { type: "integer", minimum: 0 },
        set: {
          type: "object",
          properties: {
            name: { type: "string" },
            group: { type: "string" },
            platform: { type: "string" },
            username: { type: "string" },
            password: { type: "string" },
            email: { type: "string" },
            emailPassword: { type: "string" },
            twofa: { type: "string" },
            proxy: { type: "string", description: "host:port:user:pass, or an empty string to remove the proxy" },
            proxyType: { type: "string" },
            resolution: { type: "string", description: "WIDTH*HEIGHT" },
            extensions: { type: "array", items: { type: "string" } },
            tags: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
          },
          additionalProperties: false,
        },
      },
      required: ["profileId"],
      additionalProperties: false,
    },
  },
  {
    name: "mlionix_profile_delete",
    description: "Move a closed MlioNix profile to Trash. Only the user can empty Trash.",
    annotations: toolAnnotations("Delete an MlioNix profile", { destructive: true }),
    inputSchema: {
      type: "object",
      properties: { profileId: PROFILE_ID },
      required: ["profileId"],
      additionalProperties: false,
    },
  },
  {
    name: "mlionix_browser_open",
    description: "Open an MlioNix browser and select it for Playwright actions.",
    annotations: toolAnnotations("Open an MlioNix browser", { destructive: true, openWorld: true }),
    inputSchema: {
      type: "object",
      properties: {
        profileId: PROFILE_ID,
        headless: { type: "boolean", default: false },
        background: { type: "boolean", default: true },
        startupUrls: {
          type: "array",
          items: { type: "string", pattern: "^https?://" },
        },
        select: { type: "boolean", default: true },
      },
      required: ["profileId"],
      additionalProperties: false,
    },
  },
  {
    name: "mlionix_browser_select",
    description: "Select an open MlioNix browser for subsequent Playwright actions.",
    annotations: toolAnnotations("Select an MlioNix browser", { destructive: true }),
    inputSchema: {
      type: "object",
      properties: { profileId: PROFILE_ID },
      required: ["profileId"],
      additionalProperties: false,
    },
  },
  {
    name: "mlionix_browser_status",
    description: "Get the selected browser state, or the state of one profile.",
    annotations: toolAnnotations("Get MlioNix browser status", { destructive: true }),
    inputSchema: {
      type: "object",
      properties: { profileId: PROFILE_ID },
      additionalProperties: false,
    },
  },
  {
    name: "mlionix_browser_close",
    description: "Safely capture and close one MlioNix browser.",
    annotations: toolAnnotations("Close an MlioNix browser", { destructive: true }),
    inputSchema: {
      type: "object",
      properties: { profileId: PROFILE_ID },
      additionalProperties: false,
    },
  },
  {
    name: "browser_close",
    description: "Safely capture and close the selected MlioNix browser.",
    annotations: toolAnnotations("Close the selected MlioNix browser", { destructive: true }),
    inputSchema: EMPTY_SCHEMA,
  },
];

const READ_TIER_TOOLS = new Set([
  "mlionix_profiles_list",
  "mlionix_profile_find",
  "mlionix_profile_get",
  "mlionix_browser_status",
  "mlionix_groups_list",
  "mlionix_tags_list",
  "mlionix_proxies_list",
  "mlionix_ephemeral_list",
  "mlionix_audit_query",
]);

const LIFECYCLE_TIER_TOOLS = new Set([
  "mlionix_profile_create",
  "mlionix_profile_update",
  "mlionix_browser_open",
  "mlionix_browser_select",
  "mlionix_browser_close",
  "browser_close",
  "mlionix_ephemeral_create",
  "mlionix_ephemeral_complete",
  "browser_navigate",
  "browser_navigate_back",
  "browser_snapshot",
  "browser_wait_for",
  "browser_console_messages",
  "browser_network_requests",
  "browser_tabs",
]);

const HIGH_RISK_TIER_TOOLS = new Set([
  "mlionix_profile_delete",
  "mlionix_profiles_replace_proxies",
  "browser_evaluate",
  "browser_run_code",
  "browser_file_upload",
  "browser_install",
]);

export function classifyToolTier(name) {
  if (READ_TIER_TOOLS.has(name)) return "read";
  if (LIFECYCLE_TIER_TOOLS.has(name)) return "lifecycle";
  if (HIGH_RISK_TIER_TOOLS.has(name)) return "high_risk";
  return "page_actions";
}

function isTierAllowed(tier, policy) {
  if (!policy) return true;
  if (tier === "read") return true;
  if (tier === "lifecycle") return policy.lifecycle !== false;
  if (tier === "page_actions") return policy.pageActions === true;
  if (tier === "high_risk") return policy.highRisk === true;
  return false;
}

const MAX_LIST_ITEMS = 120;
function compactToolValue(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const listKey = ["profiles", "matches", "groups", "tags", "proxies", "sessions", "events"].find(
    (k) => Array.isArray(value[k]) && value[k].length > MAX_LIST_ITEMS,
  );
  if (!listKey) return value;
  const total = value[listKey].length;
  return {
    ...value,
    [listKey]: value[listKey].slice(0, MAX_LIST_ITEMS),
    truncated: true,
    omittedCount: total - MAX_LIST_ITEMS,
  };
}

function toolResult(value) {
  const compacted = compactToolValue(value);
  return {
    content: [{ type: "text", text: JSON.stringify(compacted) }],
    structuredContent: compacted,
  };
}

function safeError(error) {
  const message = error instanceof Error ? error.message : "MlioNix operation failed";
  return message.replace(/wss?:\/\/\S+/gi, "CDP endpoint").slice(0, 500);
}

function errorResult(error, code) {
  const payload = code
    ? JSON.stringify({ error: { code, message: safeError(error) } })
    : safeError(error);
  return {
    isError: true,
    content: [{ type: "text", text: payload }],
  };
}

function profileInput(args) {
  const { temporary = false, proxyFrom, ...input } = args;
  return { input, temporary, ...(proxyFrom === undefined ? {} : { proxyFrom }) };
}

export async function createMlioNixMcp(options = {}) {
  const inProcessInternal = options.internalAgent === true;
  const rawInternalCapability = typeof process.env.MLIONIX_INTERNAL_CAPABILITY === "string"
    ? process.env.MLIONIX_INTERNAL_CAPABILITY.trim()
    : "";
  if ("MLIONIX_INTERNAL_CAPABILITY" in process.env) {
    delete process.env.MLIONIX_INTERNAL_CAPABILITY;
  }
  const playwright = options.playwright ?? new PlaywrightToolProxy(VERSION);
  await playwright.initialize();
  const discovered = options.discovered ?? await discoverRuntime(options.runtime);
  const runtime = discovered.client;
  const server = new Server(
    { name: "mlionix", version: VERSION },
    { capabilities: { tools: {} } },
  );
  let selectedProfileId;
  let selectedEngine;
  let selectedFirefoxTools = [];
  const ownedProfileIds = new Set();
  let closing;
  let supportsGovernance = false;
  let verifiedInternal = inProcessInternal;

  const resolvePolicy = async () => {
    if (inProcessInternal) {
      verifiedInternal = true;
      return { readOnly: true, lifecycle: true, pageActions: true, highRisk: true };
    }
    if (options.policy) {
      supportsGovernance = true;
      return options.policy;
    }
    try {
      const policy = await runtime.call("dev.policy.get", rawInternalCapability ? { capability: rawInternalCapability } : {});
      if (policy && typeof policy === "object") {
        supportsGovernance = true;
        verifiedInternal = policy.internalVerified === true;
        return policy;
      }
    } catch (error) {
      const msg = String(error?.message ?? "");
      if (!options.enforcePolicy && (msg.includes("unexpected runtime method") || msg.includes("unknown agent method"))) {
        return null;
      }
    }
    verifiedInternal = false;
    return { readOnly: true, lifecycle: true, pageActions: false, highRisk: false };
  };

  const logMcpAudit = (action, resource, status, errorCode = "") => {
    if (verifiedInternal || !supportsGovernance) return;
    void runtime.call("dev.audit.log", {
      actor: "mcp_client",
      action,
      resource: String(resource ?? ""),
      status,
      errorCode,
    }).catch(() => {});
  };

  const selectedTools = () => selectedEngine === "firefox" ? selectedFirefoxTools : playwright.listTools();

  const selectBrowser = async (profileId, knownStatus) => {
    const status = knownStatus ?? await runtime.call("browser.status", { profileId });
    if (!status.running) throw new Error("open this MlioNix profile before selecting it");
    const wasChromium = selectedEngine === "chromium";
    selectedProfileId = undefined;
    selectedEngine = undefined;
    selectedFirefoxTools = [];
    if (wasChromium) await playwright.detach();
    if (status.engine === "firefox") {
      const result = await runtime.call("firefox.tools.list", { profileId });
      selectedFirefoxTools = firefoxTools(result.tools ?? []);
      selectedProfileId = profileId;
      selectedEngine = "firefox";
      return safeBrowserResult({ ...status, selected: true });
    }
    if (!status.ws) throw new Error("open this MlioNix profile before selecting it");
    await playwright.attach(status.ws);
    selectedProfileId = profileId;
    selectedEngine = "chromium";
    return {
      profileId,
      selected: true,
      running: true,
      port: status.port,
      headless: status.headless,
      background: status.background ?? false,
    };
  };

  const closeBrowser = async (profileId) => {
    const target = profileId || selectedProfileId;
    if (!target) throw new Error("select an open MlioNix browser first");
    const selected = target === selectedProfileId;
    const engine = selectedEngine;
    if (selected) await playwright.detach();
    try {
      const result = await runtime.call("browser.close", { profileId: target });
      ownedProfileIds.delete(target);
      if (selected) {
        selectedProfileId = undefined;
        selectedEngine = undefined;
        selectedFirefoxTools = [];
      }
      return safeBrowserResult(result);
    } catch (error) {
      if (selected) {
        const status = await runtime.call("browser.status", { profileId: target }).catch(() => undefined);
        if (status?.running) {
          if (engine === "firefox") await selectBrowser(target, status).catch(() => {});
          else if (status.ws) await playwright.attach(status.ws).catch(() => {});
        }
      }
      throw error;
    }
  };

  server.setRequestHandler(ListToolsRequestSchema, async () => {
    const policy = await resolvePolicy();
    const all = [...ALIAS_TOOLS, ...selectedTools()];
    return {
      tools: policy ? all.filter((t) => isTierAllowed(classifyToolTier(t.name), policy)) : all,
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const name = request.params.name;
    const args = request.params.arguments ?? {};
    const resourceHint = args.profileId || args.sessionId || args.keyword || selectedProfileId || "";
    try {
      const policy = await resolvePolicy();
      const tier = classifyToolTier(name);
      if (policy && !isTierAllowed(tier, policy)) {
        logMcpAudit(name, resourceHint, "denied", "TOOL_DISABLED_BY_POLICY");
        return errorResult(
          new Error(`Tool "${name}" (tier=${tier}) is disabled by MlioNix MCP security policy. Enable it in MlioNix Agent -> AI Connect.`),
          "TOOL_DISABLED_BY_POLICY",
        );
      }

      if (name === "mlionix_profiles_list") {
        const res = await runtime.call("profiles.list");
        logMcpAudit(name, resourceHint, "ok");
        return toolResult(res);
      }
      if (name === "mlionix_profile_find") {
        const res = await runtime.call("profiles.find", { keyword: args.keyword });
        logMcpAudit(name, resourceHint, "ok");
        return toolResult(res);
      }
      if (name === "mlionix_profile_get") {
        const res = await runtime.call("profiles.get", { profileId: args.profileId });
        logMcpAudit(name, resourceHint, "ok");
        return toolResult(res);
      }
      if (name === "mlionix_groups_list") {
        const res = await runtime.call("groups.list");
        logMcpAudit(name, resourceHint, "ok");
        return toolResult(res);
      }
      if (name === "mlionix_tags_list") {
        const res = await runtime.call("tags.list");
        logMcpAudit(name, resourceHint, "ok");
        return toolResult(res);
      }
      if (name === "mlionix_proxies_list") {
        const res = await runtime.call("proxies.list");
        logMcpAudit(name, resourceHint, "ok");
        return toolResult(res);
      }
      if (name === "mlionix_ephemeral_list") {
        const res = await runtime.call("ephemeral.list");
        logMcpAudit(name, resourceHint, "ok");
        return toolResult(res);
      }
      if (name === "mlionix_ephemeral_create") {
        const res = await runtime.call("ephemeral.create", args);
        logMcpAudit(name, res?.session?.sessionId || resourceHint, "ok");
        return toolResult(res);
      }
      if (name === "mlionix_ephemeral_complete") {
        const res = await runtime.call("ephemeral.complete", { sessionId: args.sessionId });
        logMcpAudit(name, args.sessionId, "ok");
        return toolResult(res);
      }
      if (name === "mlionix_audit_query") {
        const res = await runtime.call("dev.audit.query", { limit: args.limit });
        return toolResult(res);
      }
      if (name === "mlionix_profiles_replace_proxies") {
        const res = await runtime.call("profiles.replaceProxies", args);
        logMcpAudit(name, "bulk_proxies", "ok");
        return toolResult(res);
      }
      if (name === "mlionix_profile_create") {
        const res = await runtime.call("profiles.create", profileInput(args));
        logMcpAudit(name, res?.id || resourceHint, "ok");
        return toolResult(res);
      }
      if (name === "mlionix_profile_update") {
        // H-04: prevent tier-2 lifecycle profile update from mutating proxy/credentials when highRisk is OFF.
        if (policy && !policy.highRisk) {
          const setFields = args.set && typeof args.set === "object" && !Array.isArray(args.set) ? args.set : {};
          const blockedKeys = ["proxy", "proxyType", "password", "emailPassword", "twofa"].filter((k) => k in setFields);
          if (args.proxyFrom !== undefined || blockedKeys.length > 0) {
            logMcpAudit(name, args.profileId, "denied", "TOOL_DISABLED_BY_POLICY");
            return errorResult(
              new Error(`Updating proxy or credential fields (${[...(args.proxyFrom !== undefined ? ["proxyFrom"] : []), ...blockedKeys].join(", ")}) requires highRisk MCP permission.`),
              "TOOL_DISABLED_BY_POLICY",
            );
          }
        }
        const res = await runtime.call("profiles.update", args);
        logMcpAudit(name, args.profileId, "ok");
        return toolResult(res);
      }
      if (name === "mlionix_profile_delete") {
        const res = await runtime.call("profiles.delete", { profileId: args.profileId });
        logMcpAudit(name, args.profileId, "ok");
        return toolResult(res);
      }
      if (name === "mlionix_browser_open") {
        const opened = await runtime.call("browser.open", {
          profileId: args.profileId,
          ...(args.headless !== undefined ? { headless: args.headless } : {}),
          background: args.background !== undefined ? args.background : true,
          ...(args.startupUrls ? { startupUrls: args.startupUrls } : {}),
        });
        if (opened.ownedByConnection) ownedProfileIds.add(args.profileId);
        if (args.select !== false) {
          try {
            await selectBrowser(args.profileId, {
              running: true,
              ...(opened.engine === "firefox"
                ? { engine: "firefox", capabilities: opened.capabilities, headless: opened.headless }
                : { ws: opened.ws, port: opened.port, headless: opened.headless, background: opened.background }),
            });
          } catch (error) {
            if (opened.ownedByConnection) {
              const closed = await runtime.call("browser.close", { profileId: args.profileId })
                .then(() => true, () => false);
              if (closed) ownedProfileIds.delete(args.profileId);
            }
            throw error;
          }
        }
        logMcpAudit(name, args.profileId, "ok");
        return toolResult(safeBrowserResult({
          profileId: opened.profileId,
          ...(opened.engine === "firefox"
            ? { engine: "firefox", capabilities: opened.capabilities }
            : { port: opened.port }),
          headless: opened.headless,
          alreadyOpen: opened.alreadyOpen,
          selected: args.select !== false,
        }));
      }
      if (name === "mlionix_browser_select") {
        const res = await selectBrowser(args.profileId);
        logMcpAudit(name, args.profileId, "ok");
        return toolResult(res);
      }
      if (name === "mlionix_browser_status") {
        const profileId = args.profileId || selectedProfileId;
        if (!profileId) throw new Error("select an open MlioNix browser first");
        const status = await runtime.call("browser.status", { profileId });
        const { ws: _ws, firefoxOwner: _firefoxOwner, ...safeStatus } = safeBrowserResult(status);
        return toolResult({ ...safeStatus, selected: profileId === selectedProfileId });
      }
      if (name === "mlionix_browser_close" || name === "browser_close") {
        const res = await closeBrowser(args.profileId);
        logMcpAudit(name, args.profileId || selectedProfileId, "ok");
        return toolResult(res);
      }
      if (!selectedProfileId) throw new Error("select an open MlioNix browser first");
      if (!selectedTools().some((tool) => tool.name === name)) {
        throw new Error(`unknown MlioNix tool: ${name}`);
      }
      if (selectedEngine === "firefox") {
        const res = await runtime.call("firefox.tools.call", {
          profileId: selectedProfileId,
          name,
          arguments: args,
        });
        logMcpAudit(name, selectedProfileId, "ok");
        return res;
      }
      const res = await playwright.callTool(name, args);
      logMcpAudit(name, selectedProfileId, "ok");
      return res;
    } catch (error) {
      logMcpAudit(name, resourceHint, "error", String(error?.code || "INTERNAL_ERROR"));
      return errorResult(error);
    }
  });

  const close = async () => {
    if (closing) return closing;
    closing = (async () => {
      diagnose("close started");
      await playwright.detach();
      diagnose("playwright detached");
      for (const profileId of [...ownedProfileIds]) {
        diagnose("owned browser close started");
        const closed = await runtime.call("browser.close", { profileId })
          .then(() => true, () => false);
        diagnose(`owned browser close finished closed=${closed}`);
        if (closed) ownedProfileIds.delete(profileId);
      }
      runtime.close();
      diagnose("runtime closed");
    })();
    return closing;
  };
  server.onclose = () => { void close(); };
  return { server, close };
}

export function sanitizeEnvironment(env = process.env) {
  const allowed = new Set([
    "APPDATA", "HOME", "HOMEDRIVE", "HOMEPATH", "LOCALAPPDATA", "PATH",
    "MLIONIX_APP_VERSION", "MLIONIX_DESKTOP_EXE", "MLIONIX_MCP_DIAGNOSTICS",
    "MLIONIX_RUNTIME_DESCRIPTOR", "MLIONIX_INTERNAL_CAPABILITY",
    "SYSTEMDRIVE", "SYSTEMROOT", "TEMP", "TMP", "USERPROFILE",
    // Linux: the app that the host may start needs the desktop session, and the data folder.
    "DBUS_SESSION_BUS_ADDRESS", "DISPLAY", "WAYLAND_DISPLAY", "XAUTHORITY", "XDG_DATA_HOME", "XDG_RUNTIME_DIR",
  ]);
  for (const key of Object.keys(env)) {
    if (!allowed.has(key.toUpperCase())) delete env[key];
  }
}

async function main() {
  sanitizeEnvironment();
  const desktopExecutable = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    // macOS: Contents/Resources -> Contents/MacOS; Linux: lib/<app> -> bin.
    ...(process.platform === "darwin" ? ["..", "MacOS", "mlionix"]
      : process.platform === "linux" ? ["..", "..", "bin", "mlionix"] : ["MlioNix.exe"]),
  );
  const host = await createMlioNixMcp({ runtime: { desktopExecutable } });
  let shuttingDown = false;
  const shutdown = (event = "signal") => {
    if (shuttingDown) return;
    shuttingDown = true;
    diagnose(`shutdown requested event=${event}`);
    void host.close().finally(() => {
      diagnose("shutdown complete");
      process.exit(0);
    });
  };
  process.once("SIGINT", () => shutdown("SIGINT"));
  process.once("SIGTERM", () => shutdown("SIGTERM"));
  process.stdin.once("end", () => shutdown("stdin-end"));
  process.stdin.once("close", () => shutdown("stdin-close"));
  await host.server.connect(new StdioServerTransport());
}

const isDirectEntry = Boolean(
  process.argv[1] &&
  (import.meta.url === pathToFileURL(process.argv[1]).href ||
    (process.platform === "win32" &&
      fileURLToPath(import.meta.url).toLowerCase() === fileURLToPath(pathToFileURL(process.argv[1]).href).toLowerCase()))
);
if (isDirectEntry) {
  main().catch((error) => {
    console.error(`MlioNix MCP could not start: ${safeError(error)}`);
    console.error("Run MlioNix setup again or open the app once.");
    process.exit(1);
  });
}
