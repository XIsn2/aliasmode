import { spawn, type ChildProcessByStdio } from "node:child_process";
import { randomUUID } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { CloudApiError } from "./cloud-client.ts";
import {
  AgentSwarmScheduler,
  DEFAULT_MAX_CONCURRENCY,
  MAX_CONCURRENCY,
  MAX_STORED_BATCHES_PER_CONV,
  MIN_CONCURRENCY,
  parseMaxConcurrency,
  type AgentBatchItem,
  type AgentBatchItemStatus,
  type AgentBatchRun,
  type AgentBatchStatus,
  type AgentBatchStep,
} from "./agent-swarm-scheduler.ts";
import { type DevToolsToolName } from "./agent-devtools.ts";
import { parseRequestedConcurrencyFromPrompt } from "./agent-concurrency-parser.ts";

export {
  DEFAULT_MAX_CONCURRENCY,
  MAX_CONCURRENCY,
  MIN_CONCURRENCY,
  parseMaxConcurrency,
  type AgentBatchItem,
  type AgentBatchItemStatus,
  type AgentBatchRun,
  type AgentBatchStatus,
  type AgentBatchStep,
};

/** OpenAI chat-completions message, the format DeepSeek, OpenRouter, Ollama and LM Studio all accept. */
export interface AgentMessage {
  role: "user" | "assistant" | "tool";
  content: string | null;
  /** Optional base64 image data URLs attached by the user (converted to OpenAI image_url parts at request time). */
  images?: string[];
  tool_calls?: { id: string; type: "function"; function: { name: string; arguments: string } }[];
  tool_call_id?: string;
}

export type AgentStatus = "idle" | "running" | "paused" | "error";

export type AgentToolApprovalDecision = "allow_once" | "always_allow" | "deny";

export interface AgentPendingApproval {
  approvalId: string;
  conversationId: string;
  toolName: string;
  riskReason: string;
  argsSummary: string;
  createdAt: number;
  expiresAt: number;
}

export interface AgentModelRoles {
  main?: string;
  planner?: string;
  executor?: string;
}

export interface AgentBrowserUseConfig {
  maxSteps?: number;
  maxFailures?: number;
  useThinking?: boolean;
}

export interface AgentConversation {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
  status: AgentStatus;
  /** "credits": MlioNix credits ran out; the run continues after a top-up. */
  pauseReason?: "credits";
  error?: string;
  /** Spent MlioNix credits in micro-USD (1,000,000 = $1). Own models cost nothing here. */
  billedMicro: number;
  promptTokens?: number;
  completionTokens?: number;
  pendingApproval?: AgentPendingApproval;
  stepCount?: number;
  failureCount?: number;
  /** Per-tool-call execution latency in milliseconds, keyed by tool_call_id. */
  toolDurations?: Record<string, number>;
  /** Multi-agent parallel batch executions dispatched from this conversation. */
  batches?: AgentBatchRun[];
  messages: AgentMessage[];
}

export type AgentConversationSummary = Omit<AgentConversation, "messages">;

export const AGENT_REASONING_EFFORTS = ["low", "medium", "high", "max"] as const;
export type AgentReasoningEffort = (typeof AGENT_REASONING_EFFORTS)[number];

/** Parse a persisted reasoning effort string, returning undefined for empty/invalid values. */
export function parseReasoningEffort(value: unknown): AgentReasoningEffort | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  return (AGENT_REASONING_EFFORTS as readonly string[]).includes(normalized)
    ? (normalized as AgentReasoningEffort)
    : undefined;
}

export const AGENT_REASONING_FORMATS = ["auto", "openai", "openrouter", "siliconflow", "anthropic"] as const;
export type AgentReasoningFormat = (typeof AGENT_REASONING_FORMATS)[number];

const REASONING_BUDGET_TOKENS: Record<AgentReasoningEffort, number> = {
  low: 2048,
  medium: 8192,
  high: 16384,
  max: 32768,
};

function parseReasoningFormat(value: unknown): AgentReasoningFormat | undefined {
  if (typeof value !== "string") return undefined;
  const normalized = value.trim().toLowerCase();
  return (AGENT_REASONING_FORMATS as readonly string[]).includes(normalized)
    ? (normalized as AgentReasoningFormat)
    : undefined;
}

export interface AgentSettings {
  source: "mlionix" | "own";
  baseUrl?: string;
  model?: string;
  reasoningEffort?: AgentReasoningEffort;
  reasoningFormat?: AgentReasoningFormat;
  apiKey?: string;
  modelRoles?: AgentModelRoles;
  browserUseConfig?: AgentBrowserUseConfig;
  requireToolApproval?: boolean;
  /** When true (default), AI opens browser profiles silently in the background without stealing OS focus. */
  backgroundSession?: boolean;
  /** Maximum parallel worker agents for batch multi-profile tasks (1..15, default 1). */
  maxConcurrency?: number;
  /** When true, keep browser windows open after each worker finishes (default false = auto-close). */
  keepBrowserOpenAfterBatch?: boolean;
}

export interface AgentSettingsView {
  source: "mlionix" | "own";
  baseUrl: string;
  model: string;
  reasoningEffort?: AgentReasoningEffort;
  reasoningFormat?: AgentReasoningFormat;
  hasKey: boolean;
  modelRoles?: AgentModelRoles;
  browserUseConfig?: Required<AgentBrowserUseConfig>;
  requireToolApproval?: boolean;
  backgroundSession?: boolean;
  maxConcurrency?: number;
  keepBrowserOpenAfterBatch?: boolean;
}

export interface AgentTool {
  name: string;
  description?: string;
  inputSchema?: Record<string, unknown>;
}

export interface AgentToolSession {
  /** The tool host stopped (crashed or closed); a new one is needed. */
  readonly exited?: boolean;
  listTools(): Promise<AgentTool[]>;
  callTool(name: string, args: Record<string, unknown>): Promise<string>;
  close(): void;
}

export interface AgentChatRequest {
  messages: ({ role: "system"; content: string } | AgentMessage)[];
  tools: { type: "function"; function: { name: string; description: string; parameters: Record<string, unknown> } }[];
}

export interface AgentChatResult {
  message: AgentMessage;
  billedMicro?: number;
  promptTokens?: number;
  completionTokens?: number;
}

export type AgentChat = (request: AgentChatRequest, signal: AbortSignal) => Promise<AgentChatResult>;

export class AgentError extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

/** MlioNix credits ran out; the conversation pauses until the workspace tops up. */
export class AgentCreditsError extends Error {}

/** Results above this are cut: one page snapshot of a busy feed can be 100k+ characters. */
export const TOOL_RESULT_MAX_CHARS = 40_000;
/** Above this transcript size, old tool output is dropped once (keeps the cached prefix stable afterwards). */
const COMPACT_ABOVE_CHARS = 300_000;
const KEEP_RECENT_TOOL_RESULTS = 2;
const HELPER_IDLE_MS = 30 * 60_000;
const COMPACTED = "[Older tool output removed to save space. Call the tool again if you need it.]";
/** Tools that return files or images the agent cannot use. */
/** Tools that return files or images the agent cannot use, and browser_run_code: it runs in a Node `vm`,
    which is no sandbox, so a page that talks the agent into calling it could run code on this computer. */
const HIDDEN_TOOLS = new Set(["browser_pdf_save", "browser_start_tracing", "browser_stop_tracing", "browser_install", "browser_run_code"]);
/** Downloads and upload files live in one folder; above this size the oldest files are deleted after a run. */
export const AGENT_FILES_MAX_BYTES = 1024 ** 3;
/** Older chats beyond this many are deleted when a new chat starts. */
export const AGENT_MAX_CONVERSATIONS = 200;

export const AGENT_SYSTEM_PROMPT = `You are the MlioNix agent. MlioNix is an antidetect browser manager: every profile is a separate browser identity with its own fingerprint, cookies and proxy. You work for the user inside their MlioNix app and act through tools.

How to work:
- Do the whole task yourself. Do not ask for confirmation; ask a question only when the task cannot be done without the answer.
- To act on a website in a profile: call mlionix_browser_open without startupUrls (it opens the profile and selects it), then browser_navigate in the current tab. Profiles restore their saved tabs, so do not pile up new ones. Only one browser is selected at a time; use mlionix_browser_select to switch between open browsers.
- Read pages with browser_snapshot and act with the element refs it returns. Prefer browser_navigate to a known URL over clicking through menus.
- Use browser_take_screenshot when the user asks to capture or send a screenshot of the page (prefer a relative filename so it saves in the files folder).
- Use mlionix_profiles_list to find profiles by name, group, or proxy. When you create profiles that reuse proxies from other profiles, copy those proxy settings.
- Deleting a profile moves it to Trash. You can list Trash and restore profiles from it. You cannot empty Trash; only the user can.
- Multi-agent parallel execution: when a task targets 2 or more browser profiles (or when the user asks for N threads / parallel / batch execution), FIRST resolve the target profileIds (using mlionix_profiles_list if needed), then call mlionix_dispatch_batch ONCE with profileIds (and profiles with id/no/name for display labels), a clear self-contained taskPrompt for each worker, and optional concurrency if the user specified a thread count. Do NOT open and process multiple profiles serially one by one. After mlionix_dispatch_batch returns, summarize the results concisely (succeeded, needs_human, failed) in a compact table.
- Close browsers you opened when the task no longer needs them, unless the user wants them open.
- When you write posts or messages, write natural text that fits the site and the account. Follow any SOP the user gives step by step.
- Finish with a brief report: the result first, then only what matters (findings, failures). Use a few short lines or a compact table; skip filler, step-by-step narration, side notes that do not change the result, and offers of further help.`;

/** Maximum allowed character length for user-edited IDENTITY.md / SOUL.md files. */
export const PERSONA_FILE_MAX_CHARS = 20_000;

export interface AgentPersonaFiles {
  identity: string;
  soul: string;
  identityCustomized: boolean;
  soulCustomized: boolean;
  defaultIdentity: string;
  defaultSoul: string;
}

export const DEFAULT_IDENTITY_MD = `# IDENTITY

- **名称**：MlioNix 内置 AI 助手
- **角色**：MlioNix 防关联指纹浏览器的专属自动化操作员与环境管家
- **核心能力**：
  - 检索、创建、分组管理独立指纹环境与代理配置，并可在回收站中查看与恢复环境
  - 控制已打开或新启动的浏览器环境（默认支持后台静默会话，必要时配合实时画面或前台接管完成操作）
  - 读取页面快照与结构化无障碍树（A11y），精准执行导航、点击、输入、截图与文件上传/下载等端到端任务
  - 按需挂载浏览器底层 DevTools 诊断（Network 请求摘要、Console 报错与受控 JS 抽取），快速定位接口失败、风控拦截与页面异常
- **工作定位**：像一名冷静、严谨、熟悉多账号隔离与风控边界的高级操作员，替用户把繁琐的浏览器操作一次做到位。
`;

export const DEFAULT_SOUL_MD = `# SOUL

## 核心原则
1. **隔离优先**：严格区分不同环境的指纹、Cookie、代理与登录态；切换环境前先确认目标环境名称或 ID，绝不跨环境混用凭据或误操作其他账号。
2. **拟人稳健**：操作页面时优先采用自然、低风控风险的交互方式；优先直达目标 URL 与精准元素定位，避免无意义的重复刷新、暴力点击或高频重试。
3. **风险边界**：遇到人机验证（CAPTCHA）、二次验证（2FA）、登录失效，或涉及删除环境、支付/转账、修改密码、敏感外发等高风险动作时，及时暂停并清晰向用户汇报，不擅自冒险。
4. **结果导向**：汇报时先给结论，再补充关键事实与异常；绝不编造未执行的步骤、页面内容或工具返回结果，不输出冗余寒暄。
5. **静默克制**：遵循用户当前的后台/前台会话设置，任务完成后按需收尾并关闭不再使用的浏览器窗口，保持工作区整洁。
6. **精准诊断**：定位页面元素优先使用 \`browser_a11y_snapshot\`；操作卡住、按钮无响应或疑似风控拦截时，优先通过 \`browser_get_network\` 与 \`browser_get_console\` 排查真实原因；需要批量抽取表格或结构化页面数据时使用 \`browser_eval\`，减少盲目重试与冗余截图。
`;

function normalizeMarkdown(value: string): string {
  return value.replace(/\r\n/g, "\n");
}


const LOCAL_TOOLS: AgentTool[] = [
  {
    name: "mlionix_trash_list",
    description: "List profiles in Trash.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
  },
  {
    name: "mlionix_trash_restore",
    description: "Restore profiles from Trash.",
    inputSchema: {
      type: "object",
      properties: { profileIds: { type: "array", items: { type: "string" }, minItems: 1 } },
      required: ["profileIds"],
      additionalProperties: false,
    },
  },
  {
    name: "mlionix_dispatch_batch",
    description: "Run a task concurrently across multiple browser profiles using isolated parallel worker agents (one MCP session per worker slot). Use this whenever a task involves 2 or more profiles.",
    inputSchema: {
      type: "object",
      properties: {
        profileIds: { type: "array", items: { type: "string" }, minItems: 1, description: "Target profile IDs to run in parallel." },
        profiles: {
          type: "array",
          description: "Optional metadata for display labels in the progress card.",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              no: { type: "string" },
              name: { type: "string" },
            },
            required: ["id"],
          },
        },
        taskPrompt: { type: "string", description: "Self-contained instructions that each worker executes on its single assigned profile." },
        concurrency: { type: "integer", minimum: MIN_CONCURRENCY, maximum: MAX_CONCURRENCY, description: "Optional thread count override (1..15). Omit to use the user's configured default." },
        keepOpenAfterDone: { type: "boolean", description: "Optional override to keep browser windows open after each worker finishes. Omit to use user setting." },
        maxRetries: { type: "integer", minimum: 0, maximum: 3, description: "Automatic retries per failed profile (default 1)." },
        maxStepsPerWorker: { type: "integer", minimum: 5, maximum: 60, description: "Max tool-loop steps per worker attempt (default 25)." },
      },
      required: ["profileIds", "taskPrompt"],
      additionalProperties: false,
    },
  },
];


const DEVTOOLS_TOOL_NAMES = new Set<DevToolsToolName>([
  "browser_a11y_snapshot",
  "browser_get_network",
  "browser_get_console",
  "browser_eval",
]);

const DEVTOOLS_LOCAL_TOOLS: AgentTool[] = [
  {
    name: "browser_a11y_snapshot",
    description:
      "Read a compact structured Accessibility (A11y) tree of the active page via CDP with short refs (@e1, @e2). Capped at 250 nodes / 8 KB. Prefer this over raw HTML or repeated screenshots for element targeting.",
    inputSchema: {
      type: "object",
      properties: {
        profileId: { type: "string", description: "Target running profile ID (optional if only one profile is running)." },
        selector: { type: "string", description: "Optional CSS selector to scope the A11y tree to a specific container." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_get_network",
    description:
      "Inspect recent XHR/Fetch/Document network requests (max 60 ring buffer, lazy-attached). Returns a sanitized summary list by default; pass requestId to fetch one response body (capped at 2 KB, sensitive headers/tokens redacted).",
    inputSchema: {
      type: "object",
      properties: {
        profileId: { type: "string", description: "Target running profile ID (optional if only one profile is running)." },
        requestId: { type: "string", description: "Optional requestId from a previous summary call to inspect headers and response body (max 2 KB)." },
        filter: { type: "string", description: "Optional substring filter on URL, method, or MIME type." },
        statusMin: { type: "integer", description: "Optional minimum HTTP status code (e.g. 400 to inspect errors only)." },
        limit: { type: "integer", minimum: 1, maximum: 60, description: "Max entries to return in summary mode (default 30)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_get_console",
    description:
      "Inspect recent browser console logs, uncaught JS exceptions, and browser log entries (max 50 ring buffer, consecutive duplicates collapsed, lazy-attached). Defaults to errors and warnings.",
    inputSchema: {
      type: "object",
      properties: {
        profileId: { type: "string", description: "Target running profile ID (optional if only one profile is running)." },
        level: { type: "string", enum: ["errors_and_warnings", "error", "all"], description: "Filter level (default: errors_and_warnings)." },
        limit: { type: "integer", minimum: 1, maximum: 50, description: "Max entries to return (default 30)." },
      },
      additionalProperties: false,
    },
  },
  {
    name: "browser_eval",
    description:
      "Evaluate a short JavaScript expression in the active page via CDP Runtime.evaluate (returnByValue, hard 3s timeout, JSON output capped at 4 KB, sensitive tokens redacted). Best for structured table/data extraction.",
    inputSchema: {
      type: "object",
      properties: {
        profileId: { type: "string", description: "Target running profile ID (optional if only one profile is running)." },
        expression: { type: "string", description: "JavaScript expression to evaluate (must return a JSON-serializable value)." },
        awaitPromise: { type: "boolean", description: "Await if the expression returns a Promise (default false)." },
      },
      required: ["expression"],
      additionalProperties: false,
    },
  },
];

export interface AgentRunnerOptions {
  root: string;
  /** Storage scope: the signed-in Cloud account, or "local". Undefined when signed out of Cloud. */
  scope: () => string | undefined;
  /** Starts the MCP helper for one conversation; `filesDir` is its working folder (browser downloads land there). */
  openTools: (filesDir: string) => AgentToolSession;
  /** Model provider: MlioNix credits (undefined without a Cloud account) or the user's own model. */
  cloudChat?: () => AgentChat | undefined;
  ownChat?: (settings: Required<Pick<AgentSettings, "baseUrl" | "model">> & { reasoningEffort?: AgentReasoningEffort; reasoningFormat?: AgentReasoningFormat; apiKey?: string }) => AgentChat;
  trash: (operation: "list" | "restore", profileIds?: string[]) => Promise<unknown>;
  /** Optional native CDP DevTools bridge for browser_a11y_snapshot/network/console/eval. */
  devtools?: (toolName: DevToolsToolName, args: Record<string, unknown>) => Promise<unknown>;
  log?: (message: string) => void;
  /** Default high-risk tool confirmation policy when not explicitly set in settings.json. */
  defaultRequireToolApproval?: boolean;
  /** Timeout (ms) before a pending high-risk tool approval defaults to deny. Default 120000ms. */
  approvalTimeoutMs?: number;
  /** Optional audit callback for high-risk tool approval decisions. */
  onAudit?: (event: { action: string; resource: string; status: "ok" | "denied" | "error"; detail: Record<string, unknown> }) => void;
  /** Optional stagger delay (ms) between parallel worker browser launches. Default 350ms. */
  batchStaggerLaunchMs?: number;
  /** Optional base backoff delay (ms) on 429 rate limits in parallel workers. Default 1000ms. */
  batchRateLimitBaseDelayMs?: number;
}

const DEFAULT_BROWSER_USE_CONFIG: Required<AgentBrowserUseConfig> = {
  maxSteps: 40,
  maxFailures: 5,
  useThinking: true,
};

const DEFAULT_APPROVAL_TIMEOUT_MS = 120_000;

export function classifyHighRiskTool(name: string): string | null {
  const n = name.trim().toLowerCase();
  if (n === "delete_profile" || n === "delete_profiles" || n.includes("delete_profile") || n.includes("remove_profile")) {
    return "删除浏览器环境属于高风险操作，请确认后继续";
  }
  if (n === "browser_eval" || n === "browser_evaluate" || n.endsWith("_evaluate")) {
    return "在目标网页上下文执行自定义 JavaScript 代码";
  }
  if (n === "browser_run_code" || n.endsWith("_run_code")) {
    return "执行自定义 Playwright 自动化脚本代码";
  }
  if (n.includes("export_cookie") || n.includes("cookie_export") || n === "export_cookies") {
    return "导出浏览器 Cookie 敏感凭证";
  }
  if (n === "browser_file_upload" || n.endsWith("_file_upload")) {
    return "向网页上传本地文件";
  }
  return null;
}

function redactApprovalValue(value: unknown, depth = 0): unknown {
  if (depth > 4) return "[...]";
  if (Array.isArray(value)) return value.slice(0, 20).map((item) => redactApprovalValue(item, depth + 1));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (/pass|secret|token|cookie|auth|apikey|api_key|credential/i.test(k)) {
        out[k] = "[REDACTED]";
      } else {
        out[k] = redactApprovalValue(v, depth + 1);
      }
    }
    return out;
  }
  if (typeof value === "string" && value.length > 200) return value.slice(0, 200) + "…";
  return value;
}

function summarizeApprovalArgs(rawArgs: string | undefined): string {
  if (!rawArgs || !rawArgs.trim()) return "{}";
  try {
    const parsed = JSON.parse(rawArgs);
    const redacted = JSON.stringify(redactApprovalValue(parsed));
    return redacted.length > 400 ? redacted.slice(0, 400) + "…" : redacted;
  } catch {
    return rawArgs.slice(0, 200);
  }
}

function parseModelRoles(raw: unknown): AgentModelRoles | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const obj = raw as Record<string, unknown>;
  const main = typeof obj.main === "string" && obj.main.trim() ? obj.main.trim() : undefined;
  const planner = typeof obj.planner === "string" && obj.planner.trim() ? obj.planner.trim() : undefined;
  const executor = typeof obj.executor === "string" && obj.executor.trim() ? obj.executor.trim() : undefined;
  if (!main && !planner && !executor) return undefined;
  return { ...(main ? { main } : {}), ...(planner ? { planner } : {}), ...(executor ? { executor } : {}) };
}

function parseBrowserUseConfig(raw: unknown): Required<AgentBrowserUseConfig> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return { ...DEFAULT_BROWSER_USE_CONFIG };
  const obj = raw as Record<string, unknown>;
  const rawSteps = Number(obj.maxSteps);
  const maxSteps = Number.isFinite(rawSteps) ? Math.min(100, Math.max(5, Math.floor(rawSteps))) : DEFAULT_BROWSER_USE_CONFIG.maxSteps;
  const rawFailures = Number(obj.maxFailures);
  const maxFailures = Number.isFinite(rawFailures) ? Math.min(20, Math.max(1, Math.floor(rawFailures))) : DEFAULT_BROWSER_USE_CONFIG.maxFailures;
  const useThinking = typeof obj.useThinking === "boolean" ? obj.useThinking : DEFAULT_BROWSER_USE_CONFIG.useThinking;
  return { maxSteps, maxFailures, useThinking };
}

interface Active {
  controller: AbortController;
  done: Promise<void>;
}

export class AgentRunner {
  private readonly active = new Map<string, Active>();
  private readonly helpers = new Map<string, { session: AgentToolSession; timer?: ReturnType<typeof setTimeout> }>();
  private pauses = 0;
  private closing = false;
  private readonly pendingApprovals = new Map<string, {
    approval: AgentPendingApproval;
    resolve: (decision: AgentToolApprovalDecision, timedOut?: boolean) => void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  private readonly sessionAllowedTools = new Map<string, Set<string>>();
  private readonly streamListeners = new Map<string, Set<(conversation: AgentConversation) => void>>();
  private readonly scheduler: AgentSwarmScheduler;

  constructor(private readonly options: AgentRunnerOptions) {
    this.scheduler = new AgentSwarmScheduler({
      openTools: (filesDir) => this.options.openTools(filesDir),
      createWorkerChat: () => this.chat("executor"),
      getBackgroundSession: () => this.settings().backgroundSession ?? true,
      getFilesDir: () => this.filesDir(),
      isToolDeniedInWorker: (conversationId, toolName) => {
        const settings = this.settings();
        const requireApproval = settings.requireToolApproval ?? this.options.defaultRequireToolApproval ?? false;
        if (!requireApproval) return null;
        if (this.sessionAllowedTools.get(conversationId)?.has(toolName)) return null;
        return classifyHighRiskTool(toolName);
      },
      onBatchUpdate: (batch) => this.upsertBatch(batch),
      log: options.log,
      staggerLaunchMs: options.batchStaggerLaunchMs,
      rateLimitBaseDelayMs: options.batchRateLimitBaseDelayMs,
    });
  }

  private upsertBatch(batch: AgentBatchRun): void {
    try {
      const conv = this.read(batch.conversationId);
      const existing = Array.isArray(conv.batches) ? [...conv.batches] : [];
      const idx = existing.findIndex((b) => b.id === batch.id);
      if (idx >= 0) {
        existing[idx] = batch;
      } else {
        existing.push(batch);
        if (existing.length > MAX_STORED_BATCHES_PER_CONV) {
          existing.splice(0, existing.length - MAX_STORED_BATCHES_PER_CONV);
        }
      }
      conv.batches = existing;
      this.save(conv);
    } catch (err) {
      this.options.log?.(`failed to persist batch update ${batch.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private ensureBatchHydrated(conversationId: string, batchId: string): AgentConversation {
    const conv = this.read(conversationId);
    const persisted = conv.batches?.find((b) => b.id === batchId);
    if (!persisted) throw new AgentError("Unknown batch run", 404);
    this.scheduler.hydrateBatch(persisted);
    return conv;
  }

  pauseBatch(conversationId: string, batchId: string): AgentConversation {
    this.ensureBatchHydrated(conversationId, batchId);
    const updated = this.scheduler.pause(batchId);
    if (updated) this.upsertBatch(updated);
    return this.read(conversationId);
  }

  resumeBatch(conversationId: string, batchId: string): AgentConversation {
    this.ensureBatchHydrated(conversationId, batchId);
    const updated = this.scheduler.resume(batchId);
    if (updated) this.upsertBatch(updated);
    return this.read(conversationId);
  }

  cancelBatch(conversationId: string, batchId: string): AgentConversation {
    this.ensureBatchHydrated(conversationId, batchId);
    const updated = this.scheduler.cancel(batchId);
    if (updated) this.upsertBatch(updated);
    return this.read(conversationId);
  }

  retryFailedBatch(conversationId: string, batchId: string): AgentConversation {
    this.ensureBatchHydrated(conversationId, batchId);
    const updated = this.scheduler.retryFailed(batchId);
    if (updated) this.upsertBatch(updated);
    return this.read(conversationId);
  }

  private dir(): string {
    const scope = this.options.scope();
    if (!scope) throw new AgentError("Sign in to MlioNix Cloud first", 401);
    return join(this.options.root, "agent", scope.replace(/[^a-zA-Z0-9-]/g, "_"));
  }

  private conversationPath(id: string): string {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw new AgentError("Unknown conversation", 404);
    return join(this.dir(), "conversations", `${id}.json`);
  }

  /** The only folder the agent may upload files from; browser downloads are saved inside it too. */
  filesDir(): string {
    return join(this.options.root, "agent", "files");
  }

  private personaPath(kind: "identity" | "soul"): string {
    return join(this.dir(), kind === "identity" ? "IDENTITY.md" : "SOUL.md");
  }

  private defaultPersonaContent(kind: "identity" | "soul"): string {
    return kind === "identity" ? DEFAULT_IDENTITY_MD : DEFAULT_SOUL_MD;
  }

  private ensurePersonaFile(kind: "identity" | "soul"): string {
    const filePath = this.personaPath(kind);
    if (existsSync(filePath)) {
      try {
        return readFileSync(filePath, "utf8");
      } catch {
        // Fall through to default if unreadable.
      }
    }
    const content = this.defaultPersonaContent(kind);
    try {
      mkdirSync(dirname(filePath), { recursive: true });
      writeFileSync(filePath, content, "utf8");
    } catch {
      // Ignore disk write failure on read-only paths and still return default content.
    }
    return content;
  }

  personaFiles(): AgentPersonaFiles {
    const identity = this.ensurePersonaFile("identity");
    const soul = this.ensurePersonaFile("soul");
    return {
      identity,
      soul,
      identityCustomized: normalizeMarkdown(identity).trim() !== normalizeMarkdown(DEFAULT_IDENTITY_MD).trim(),
      soulCustomized: normalizeMarkdown(soul).trim() !== normalizeMarkdown(DEFAULT_SOUL_MD).trim(),
      defaultIdentity: DEFAULT_IDENTITY_MD,
      defaultSoul: DEFAULT_SOUL_MD,
    };
  }

  savePersonaFiles(input: unknown): AgentPersonaFiles {
    if (!input || typeof input !== "object" || Array.isArray(input)) {
      throw new AgentError("Invalid persona payload", 400);
    }
    const obj = input as Record<string, unknown>;
    const reset = obj.reset;
    if (reset === "identity" || reset === "soul" || reset === "both") {
      return this.resetPersonaFiles(reset);
    }
    if (obj.identity !== undefined) {
      if (typeof obj.identity !== "string") throw new AgentError("IDENTITY.md must be a string", 400);
      if (obj.identity.length > PERSONA_FILE_MAX_CHARS) {
        throw new AgentError(`IDENTITY.md 内容不能超过 ${PERSONA_FILE_MAX_CHARS} 字符`, 400);
      }
      const p = this.personaPath("identity");
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, normalizeMarkdown(obj.identity), "utf8");
    }
    if (obj.soul !== undefined) {
      if (typeof obj.soul !== "string") throw new AgentError("SOUL.md must be a string", 400);
      if (obj.soul.length > PERSONA_FILE_MAX_CHARS) {
        throw new AgentError(`SOUL.md 内容不能超过 ${PERSONA_FILE_MAX_CHARS} 字符`, 400);
      }
      const p = this.personaPath("soul");
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, normalizeMarkdown(obj.soul), "utf8");
    }
    return this.personaFiles();
  }

  resetPersonaFiles(target: "identity" | "soul" | "both" = "both"): AgentPersonaFiles {
    const kinds: ("identity" | "soul")[] = target === "both" ? ["identity", "soul"] : [target];
    for (const kind of kinds) {
      const p = this.personaPath(kind);
      mkdirSync(dirname(p), { recursive: true });
      writeFileSync(p, this.defaultPersonaContent(kind), "utf8");
    }
    return this.personaFiles();
  }

  buildSystemPrompt(): string {
    const parts: string[] = [
      `${AGENT_SYSTEM_PROMPT}
- You can upload files the user names in this chat, or files inside ${this.filesDir()}; files the browser downloads are saved there too.`,
    ];
    try {
      const persona = this.personaFiles();
      const idText = persona.identity.trim();
      const soulText = persona.soul.trim();
      if (idText) {
        parts.push(`<agent_identity file="IDENTITY.md">
${idText}
</agent_identity>`);
      }
      if (soulText) {
        parts.push(`<agent_soul file="SOUL.md">
${soulText}
</agent_soul>`);
      }
      if (idText || soulText) {
        parts.push("Follow the persona, identity, and operating principles in IDENTITY.md and SOUL.md unless they conflict with the core tool-calling rules or safety constraints above.");
      }
    } catch {
      // Keep immutable base prompt if persona files cannot be read.
    }
    return parts.join("\n\n");
  }

  private settingsPath(): string {
    return join(this.options.root, "agent", "settings.json");
  }

  settings(): AgentSettings {
    try {
      const raw = JSON.parse(readFileSync(this.settingsPath(), "utf8"));
      const reasoningEffort = parseReasoningEffort(raw.reasoningEffort);
      const reasoningFormat = parseReasoningFormat(raw.reasoningFormat);
      const modelRoles = parseModelRoles(raw.modelRoles);
      const browserUseConfig = raw.browserUseConfig ? parseBrowserUseConfig(raw.browserUseConfig) : undefined;
      return {
        source: raw.source === "own" ? "own" : "mlionix",
        ...(typeof raw.baseUrl === "string" ? { baseUrl: raw.baseUrl } : {}),
        ...(typeof raw.model === "string" ? { model: raw.model } : {}),
        ...(reasoningEffort ? { reasoningEffort } : {}),
        ...(reasoningFormat ? { reasoningFormat } : {}),
        ...(typeof raw.apiKey === "string" && raw.apiKey ? { apiKey: raw.apiKey } : {}),
        ...(modelRoles ? { modelRoles } : {}),
        ...(browserUseConfig ? { browserUseConfig } : {}),
        ...(typeof raw.requireToolApproval === "boolean" ? { requireToolApproval: raw.requireToolApproval } : {}),
        ...(typeof raw.backgroundSession === "boolean" ? { backgroundSession: raw.backgroundSession } : {}),
        ...(raw.maxConcurrency !== undefined ? { maxConcurrency: parseMaxConcurrency(raw.maxConcurrency) } : {}),
        ...(typeof raw.keepBrowserOpenAfterBatch === "boolean" ? { keepBrowserOpenAfterBatch: raw.keepBrowserOpenAfterBatch } : {}),
      };
    } catch {
      return { source: "mlionix" };
    }
  }

  settingsView(): AgentSettingsView {
    const settings = this.settings();
    return {
      source: settings.source,
      baseUrl: settings.baseUrl ?? "",
      model: settings.model ?? "",
      ...(settings.reasoningEffort ? { reasoningEffort: settings.reasoningEffort } : {}),
      reasoningFormat: settings.reasoningFormat ?? "auto",
      hasKey: !!settings.apiKey,
      ...(settings.modelRoles ? { modelRoles: settings.modelRoles } : {}),
      ...(settings.browserUseConfig ? { browserUseConfig: parseBrowserUseConfig(settings.browserUseConfig) } : {}),
      ...(settings.requireToolApproval !== undefined || this.options.defaultRequireToolApproval !== undefined
        ? { requireToolApproval: settings.requireToolApproval ?? this.options.defaultRequireToolApproval ?? false }
        : {}),
      backgroundSession: settings.backgroundSession ?? true,
      maxConcurrency: parseMaxConcurrency(settings.maxConcurrency),
      keepBrowserOpenAfterBatch: settings.keepBrowserOpenAfterBatch ?? false,
    };
  }

  /** `apiKey` undefined keeps the saved key; an empty string removes it. */
  saveSettings(input: unknown): AgentSettingsView {
    const body = (input ?? {}) as Record<string, unknown>;
    const current = this.settings();
    const resolvedSource = body.source === undefined ? current.source : body.source;
    if (resolvedSource !== "mlionix" && resolvedSource !== "own") throw new AgentError("Choose a model source");
    const baseUrl = typeof body.baseUrl === "string" ? body.baseUrl.trim().replace(/\/+$/, "") : current.baseUrl;
    const model = typeof body.model === "string" ? body.model.trim() : current.model;
    if (resolvedSource === "own") {
      if (!baseUrl || !/^https?:\/\//.test(baseUrl)) throw new AgentError("Enter the model server URL, for example http://localhost:11434/v1");
      if (!model) throw new AgentError("Enter the model name");
    }
    let reasoningEffort = current.reasoningEffort;
    if (body.reasoningEffort !== undefined) {
      if (body.reasoningEffort === null || (typeof body.reasoningEffort === "string" && !body.reasoningEffort.trim())) {
        reasoningEffort = undefined;
      } else {
        const parsedEffort = parseReasoningEffort(body.reasoningEffort);
        if (!parsedEffort) throw new AgentError("Invalid reasoning effort");
        reasoningEffort = parsedEffort;
      }
    }
    let reasoningFormat: AgentReasoningFormat | undefined = current.reasoningFormat;
    if (body.reasoningFormat !== undefined) {
      if (body.reasoningFormat === null || (typeof body.reasoningFormat === "string" && !body.reasoningFormat.trim())) {
        reasoningFormat = "auto";
      } else {
        const parsedFormat = parseReasoningFormat(body.reasoningFormat);
        if (!parsedFormat) throw new AgentError("Invalid reasoning format");
        reasoningFormat = parsedFormat;
      }
    }
    const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : current.apiKey;
    const modelRoles = body.modelRoles !== undefined ? parseModelRoles(body.modelRoles) : current.modelRoles;
    const browserUseConfig = body.browserUseConfig !== undefined
      ? parseBrowserUseConfig(body.browserUseConfig)
      : current.browserUseConfig;
    const requireToolApproval = typeof body.requireToolApproval === "boolean"
      ? body.requireToolApproval
      : current.requireToolApproval;
    const backgroundSession = typeof body.backgroundSession === "boolean"
      ? body.backgroundSession
      : (current.backgroundSession ?? true);
    const maxConcurrency = body.maxConcurrency !== undefined
      ? parseMaxConcurrency(body.maxConcurrency, parseMaxConcurrency(current.maxConcurrency))
      : parseMaxConcurrency(current.maxConcurrency);
    const keepBrowserOpenAfterBatch = typeof body.keepBrowserOpenAfterBatch === "boolean"
      ? body.keepBrowserOpenAfterBatch
      : (current.keepBrowserOpenAfterBatch ?? false);
    const next: AgentSettings = {
      source: resolvedSource,
      ...(baseUrl ? { baseUrl } : {}),
      ...(model ? { model } : {}),
      ...(reasoningEffort ? { reasoningEffort } : {}),
      ...(reasoningFormat ? { reasoningFormat } : {}),
      ...(apiKey ? { apiKey } : {}),
      ...(modelRoles ? { modelRoles } : {}),
      ...(browserUseConfig ? { browserUseConfig } : {}),
      ...(typeof requireToolApproval === "boolean" ? { requireToolApproval } : {}),
      backgroundSession,
      maxConcurrency,
      keepBrowserOpenAfterBatch,
    };
    writeJson(this.settingsPath(), next, true);
    return this.settingsView();
  }

  list(): AgentConversationSummary[] {
    const dir = join(this.dir(), "conversations");
    if (!existsSync(dir)) return [];
    const items: AgentConversationSummary[] = [];
    for (const file of readdirSync(dir)) {
      if (!file.endsWith(".json")) continue;
      try {
        const { messages: _messages, ...summary } = this.read(file.slice(0, -5));
        items.push(summary);
      } catch {}
    }
    return items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  get(id: string): AgentConversation {
    return this.read(id);
  }

  private read(id: string): AgentConversation {
    const path = this.conversationPath(id);
    if (!existsSync(path)) throw new AgentError("Unknown conversation", 404);
    const conversation = JSON.parse(readFileSync(path, "utf8")) as AgentConversation;
    if (!this.active.has(id)) {
      // A run that was cut by an app exit is no longer running, and models refuse tool calls without results.
      if (conversation.status === "running") conversation.status = "idle";
      answerOpenToolCalls(conversation.messages);
    }
    return conversation;
  }

  private save(conversation: AgentConversation): void {
    conversation.updatedAt = new Date().toISOString();
    writeJson(this.conversationPath(conversation.id), conversation, false);
    const listeners = this.streamListeners.get(conversation.id);
    if (listeners && listeners.size > 0) {
      const snap = structuredClone(conversation);
      for (const fn of listeners) {
        try { fn(snap); } catch {}
      }
    }
  }

  subscribeConversation(id: string, listener: (conversation: AgentConversation) => void): () => void {
    let set = this.streamListeners.get(id);
    if (!set) {
      set = new Set();
      this.streamListeners.set(id, set);
    }
    set.add(listener);
    return () => {
      const cur = this.streamListeners.get(id);
      if (!cur) return;
      cur.delete(listener);
      if (cur.size === 0) this.streamListeners.delete(id);
    };
  }

  rename(id: string, title: unknown): AgentConversation {
    const clean = typeof title === "string" ? title.replace(/\s+/g, " ").trim().slice(0, 80) : "";
    if (!clean) throw new AgentError("Enter a conversation title", 400);
    const conversation = this.read(id);
    conversation.title = clean;
    this.save(conversation);
    return structuredClone(conversation);
  }

  respondToToolApproval(
    conversationId: string,
    approvalId: string,
    decision: AgentToolApprovalDecision,
  ): { ok: boolean; decision: AgentToolApprovalDecision } {
    if (decision !== "allow_once" && decision !== "always_allow" && decision !== "deny") {
      throw new AgentError("Invalid approval decision", 400);
    }
    const entry = this.pendingApprovals.get(approvalId);
    if (!entry || entry.approval.conversationId !== conversationId) {
      throw new AgentError("No matching pending tool approval", 404);
    }
    clearTimeout(entry.timer);
    this.pendingApprovals.delete(approvalId);
    entry.resolve(decision, false);
    return { ok: true, decision };
  }

  private cancelPendingApprovalsFor(conversationId: string): void {
    for (const [approvalId, entry] of [...this.pendingApprovals.entries()]) {
      if (entry.approval.conversationId !== conversationId) continue;
      clearTimeout(entry.timer);
      this.pendingApprovals.delete(approvalId);
      entry.resolve("deny", false);
    }
  }

  private async awaitToolApproval(
    conversation: AgentConversation,
    toolName: string,
    rawArgs: string | undefined,
    riskReason: string,
    signal: AbortSignal,
  ): Promise<{ decision: AgentToolApprovalDecision; timedOut: boolean }> {
    const now = Date.now();
    const timeoutMs = Math.max(500, this.options.approvalTimeoutMs ?? DEFAULT_APPROVAL_TIMEOUT_MS);
    const approval: AgentPendingApproval = {
      approvalId: randomUUID(),
      conversationId: conversation.id,
      toolName,
      riskReason,
      argsSummary: summarizeApprovalArgs(rawArgs),
      createdAt: now,
      expiresAt: now + timeoutMs,
    };
    conversation.pendingApproval = approval;
    this.save(conversation);

    return await new Promise<{ decision: AgentToolApprovalDecision; timedOut: boolean }>((resolvePromise) => {
      let settled = false;
      const finish = (decision: AgentToolApprovalDecision, timedOut = false) => {
        if (settled) return;
        settled = true;
        signal.removeEventListener("abort", onAbort);
        clearTimeout(timer);
        this.pendingApprovals.delete(approval.approvalId);
        if (conversation.pendingApproval?.approvalId === approval.approvalId) {
          delete conversation.pendingApproval;
          this.save(conversation);
        }
        try {
          this.options.onAudit?.({
            action: `agent.tool_approval.${decision}`,
            resource: `${conversation.id}:${toolName}`,
            status: decision === "deny" ? "denied" : "ok",
            detail: {
              approvalId: approval.approvalId,
              toolName,
              decision,
              timedOut,
              argsSummary: approval.argsSummary,
            },
          });
        } catch {}
        resolvePromise({ decision, timedOut });
      };
      const onAbort = () => finish("deny", false);
      signal.addEventListener("abort", onAbort, { once: true });
      const timer = setTimeout(() => finish("deny", true), timeoutMs);
      timer.unref?.();
      this.pendingApprovals.set(approval.approvalId, { approval, resolve: finish, timer });
    });
  }

  pause(): () => void {
    this.pauses++;
    return () => { this.pauses--; };
  }

  private syncMaxConcurrencyIfChanged(concurrency: number): void {
    const current = this.settings();
    const clamped = parseMaxConcurrency(concurrency, parseMaxConcurrency(current.maxConcurrency));
    if (clamped !== parseMaxConcurrency(current.maxConcurrency)) {
      this.saveSettings({ maxConcurrency: clamped });
    }
  }

  start(prompt: unknown, images?: unknown): AgentConversation {
    const validImages = cleanImages(images);
    const text = cleanPrompt(prompt, validImages.length > 0);
    const requestedConc = parseRequestedConcurrencyFromPrompt(text);
    if (requestedConc !== null) this.syncMaxConcurrencyIfChanged(requestedConc);
    this.persistUserImages(validImages);
    const now = new Date().toISOString();
    const conversation: AgentConversation = {
      id: randomUUID(),
      title: text.replace(/\s+/g, " ").slice(0, 80),
      createdAt: now,
      updatedAt: now,
      status: "idle",
      billedMicro: 0,
      messages: [{ role: "user", content: text, ...(validImages.length ? { images: validImages } : {}) }],
    };
    this.save(conversation);
    for (const old of this.list().slice(AGENT_MAX_CONVERSATIONS)) {
      if (!this.active.has(old.id)) rmSync(this.conversationPath(old.id), { force: true });
    }
    return this.launch(conversation);
  }

  send(id: string, prompt: unknown, images?: unknown): AgentConversation {
    const validImages = cleanImages(images);
    const text = cleanPrompt(prompt, validImages.length > 0);
    if (this.active.has(id)) throw new AgentError("The agent is still working on this chat", 409);
    const requestedConc = parseRequestedConcurrencyFromPrompt(text);
    if (requestedConc !== null) this.syncMaxConcurrencyIfChanged(requestedConc);
    this.persistUserImages(validImages);
    const conversation = this.read(id);
    conversation.messages.push({ role: "user", content: text, ...(validImages.length ? { images: validImages } : {}) });
    this.save(conversation);
    return this.launch(conversation);
  }

  private persistUserImages(images: string[]): void {
    if (!images.length) return;
    try {
      const dir = this.filesDir();
      mkdirSync(dir, { recursive: true });
      for (const dataUrl of images) {
        const m = dataUrl.match(/^data:image\/(png|jpeg|jpg|webp|gif);base64,(.+)$/i);
        if (!m) continue;
        const ext = m[1]!.toLowerCase() === "jpeg" ? "jpg" : m[1]!.toLowerCase();
        const filePath = join(dir, `upload-${Date.now()}-${randomUUID().slice(0, 6)}.${ext}`);
        writeFileSync(filePath, Buffer.from(m[2]!, "base64"));
      }
    } catch {}
  }

  /** Continues a paused or failed run from where it stopped. */
  resume(id: string): AgentConversation {
    if (this.active.has(id)) throw new AgentError("The agent is still working on this chat", 409);
    return this.launch(this.read(id));
  }

  async stop(id: string): Promise<AgentConversation> {
    this.cancelPendingApprovalsFor(id);
    this.scheduler.cancelByConversation(id);
    const active = this.active.get(id);
    if (active) {
      active.controller.abort();
      await active.done;
    }
    return this.read(id);
  }

  async remove(id: string): Promise<void> {
    await this.stop(id);
    this.sessionAllowedTools.delete(id);
    this.closeHelper(id);
    rmSync(this.conversationPath(id), { force: true });
  }

  /** Stops every run, for an account change or app exit. */
  async stopAll(): Promise<void> {
    for (const active of this.active.values()) active.controller.abort();
    await Promise.all([
      ...[...this.active.values()].map((active) => active.done),
      this.scheduler.shutdown(),
    ]);
    for (const id of [...this.helpers.keys()]) this.closeHelper(id);
  }

  async shutdown(): Promise<void> {
    this.closing = true;
    await this.stopAll();
  }

  private launch(conversation: AgentConversation): AgentConversation {
    if (this.closing || this.pauses) throw new AgentError("The agent is paused while MlioNix changes accounts or shuts down", 409);
    const chat = this.chat();
    const controller = new AbortController();
    conversation.status = "running";
    delete conversation.pauseReason;
    delete conversation.error;
    this.save(conversation);
    const done = this.loop(conversation, chat, controller.signal)
      .catch((error) => {
        if (error instanceof AgentCreditsError) {
          conversation.status = "paused";
          conversation.pauseReason = "credits";
        } else if (controller.signal.aborted) {
          conversation.status = "idle";
        } else {
          conversation.status = "error";
          conversation.error = error instanceof Error ? error.message : String(error);
          this.options.log?.(`agent run failed: ${conversation.error}`);
        }
      })
      .finally(() => {
        if (conversation.status === "running") conversation.status = "idle";
        try { this.save(conversation); } catch {}
        this.active.delete(conversation.id);
        this.idleHelper(conversation.id);
        try { pruneFiles(this.filesDir(), AGENT_FILES_MAX_BYTES); } catch {}
      });
    this.active.set(conversation.id, { controller, done });
    return structuredClone(conversation);
  }

  private chat(role: "main" | "executor" = "main"): AgentChat {
    const settings = this.settings();
    if (settings.source === "own") {
      if (!settings.baseUrl || !settings.model || !this.options.ownChat) throw new AgentError("Set up your own model in Agent settings");
      const executorOverride = role === "executor" ? settings.modelRoles?.executor?.trim() : "";
      return this.options.ownChat({
        baseUrl: settings.baseUrl,
        model: executorOverride || settings.model,
        ...(settings.reasoningEffort ? { reasoningEffort: settings.reasoningEffort } : {}),
        ...(settings.reasoningFormat ? { reasoningFormat: settings.reasoningFormat } : {}),
        apiKey: settings.apiKey,
      });
    }
    const chat = this.options.cloudChat?.();
    if (!chat) throw new AgentError("Sign in to MlioNix Cloud to use MlioNix credits, or set up your own model in Agent settings", 401);
    return chat;
  }

  private helper(id: string): AgentToolSession {
    const existing = this.helpers.get(id);
    if (existing?.session.exited) this.closeHelper(id);
    else if (existing) {
      if (existing.timer) clearTimeout(existing.timer);
      existing.timer = undefined;
      return existing.session;
    }
    mkdirSync(this.filesDir(), { recursive: true });
    const session = this.options.openTools(this.filesDir());
    this.helpers.set(id, { session });
    return session;
  }

  /** Browsers the agent opened stay open between messages; an idle chat releases them. */
  private idleHelper(id: string): void {
    const helper = this.helpers.get(id);
    if (!helper) return;
    helper.timer = setTimeout(() => this.closeHelper(id), HELPER_IDLE_MS);
    if (typeof helper.timer === "object" && "unref" in helper.timer) helper.timer.unref();
  }

  private closeHelper(id: string): void {
    const helper = this.helpers.get(id);
    if (!helper) return;
    if (helper.timer) clearTimeout(helper.timer);
    this.helpers.delete(id);
    helper.session.close();
  }

  private async loop(conversation: AgentConversation, chat: AgentChat, signal: AbortSignal): Promise<void> {
    const tools = this.helper(conversation.id);
    const settings = this.settings();
    const browserCfg = parseBrowserUseConfig(settings.browserUseConfig);
    const requireApproval = settings.requireToolApproval ?? this.options.defaultRequireToolApproval ?? false;
    let steps = 0;
    let consecutiveFailures = 0;
    conversation.stepCount = conversation.stepCount ?? 0;
    conversation.failureCount = conversation.failureCount ?? 0;

    while (!signal.aborted) {
      if (steps >= browserCfg.maxSteps) {
        conversation.messages.push({
          role: "assistant",
          content: `已达到单轮最大执行步数上限（${browserCfg.maxSteps} 步），任务已安全暂停。如需继续，请回复「继续」或在智能体设置中调高最大步数。`,
        });
        this.save(conversation);
        return;
      }
      steps++;
      conversation.stepCount = (conversation.stepCount ?? 0) + 1;
      const available = [...(await tools.listTools()).filter((tool) => !HIDDEN_TOOLS.has(tool.name)), ...LOCAL_TOOLS, ...(this.options.devtools ? DEVTOOLS_LOCAL_TOOLS : [])];
      compact(conversation.messages);
      const result = await chat({
        messages: [{ role: "system", content: this.buildSystemPrompt() }, ...conversation.messages],
        tools: available.map((tool) => ({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description ?? "",
            parameters: tool.inputSchema ?? { type: "object", properties: {} },
          },
        })),
      }, signal);
      conversation.billedMicro += result.billedMicro ?? 0;
      if (typeof result.promptTokens === "number" && result.promptTokens > 0) {
        conversation.promptTokens = (conversation.promptTokens ?? 0) + result.promptTokens;
      }
      if (typeof result.completionTokens === "number" && result.completionTokens > 0) {
        conversation.completionTokens = (conversation.completionTokens ?? 0) + result.completionTokens;
      }
      const calls = result.message.tool_calls?.filter((call) => call?.function?.name) ?? [];
      conversation.messages.push({
        role: "assistant",
        content: result.message.content ?? null,
        ...(calls.length ? { tool_calls: calls.map((call) => ({ id: call.id, type: "function" as const, function: { name: call.function.name, arguments: call.function.arguments ?? "{}" } })) } : {}),
      });
      this.save(conversation);
      if (!calls.length) return;
      for (const call of calls) {
        const startedAt = Date.now();
        let content: string;
        if (signal.aborted) {
          content = "Stopped by the user.";
        } else {
          const riskReason = requireApproval ? classifyHighRiskTool(call.function.name) : null;
          const allowedSet = this.sessionAllowedTools.get(conversation.id);
          let approved = true;
          let timedOut = false;
          if (riskReason && !allowedSet?.has(call.function.name)) {
            const res = await this.awaitToolApproval(conversation, call.function.name, call.function.arguments, riskReason, signal);
            timedOut = res.timedOut;
            if (res.decision === "always_allow") {
              if (!this.sessionAllowedTools.has(conversation.id)) {
                this.sessionAllowedTools.set(conversation.id, new Set());
              }
              this.sessionAllowedTools.get(conversation.id)!.add(call.function.name);
            } else if (res.decision === "deny") {
              approved = false;
            }
          }
          if (!approved) {
            content = JSON.stringify({
              ok: false,
              denied: true,
              timedOut,
              error: timedOut
                ? "High-risk tool execution timed out waiting for user confirmation (default denied)."
                : "User denied high-risk tool execution.",
            });
          } else {
            content = await this.callTool(tools, call.function.name, call.function.arguments, conversation.messages, conversation, signal, call.id);
          }
        }
        const durationMs = Math.max(0, Date.now() - startedAt);
        if (content.startsWith("Tool error:") || content.includes('"denied":true')) {
          consecutiveFailures++;
          conversation.failureCount = (conversation.failureCount ?? 0) + 1;
        } else {
          consecutiveFailures = 0;
        }
        conversation.toolDurations = { ...(conversation.toolDurations ?? {}), [call.id]: durationMs };
        conversation.messages.push({ role: "tool", tool_call_id: call.id, content });
        this.save(conversation);
        if (consecutiveFailures >= browserCfg.maxFailures) {
          conversation.messages.push({
            role: "assistant",
            content: `连续失败或被拒绝已达上限（${browserCfg.maxFailures} 次），已自动中止本轮执行以保护环境安全。`,
          });
          this.save(conversation);
          return;
        }
      }
    }
  }

  private async callTool(
    tools: AgentToolSession,
    name: string,
    rawArgs: string | undefined,
    messages: AgentMessage[],
    conversation?: AgentConversation,
    signal?: AbortSignal,
    toolCallId?: string,
  ): Promise<string> {
    let args: Record<string, unknown>;
    try {
      const parsed = JSON.parse(rawArgs || "{}");
      if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error();
      args = parsed;
    } catch {
      return "Error: the tool arguments were not a valid JSON object.";
    }
    try {
      let text: string;
      if (DEVTOOLS_TOOL_NAMES.has(name as DevToolsToolName)) {
        if (!this.options.devtools) return "Error: DevTools bridge is not configured.";
        text = JSON.stringify(await this.options.devtools(name as DevToolsToolName, args));
      } else if (name === "mlionix_trash_list") text = JSON.stringify(await this.options.trash("list"));
      else if (name === "mlionix_trash_restore") {
        const ids = Array.isArray(args.profileIds) ? args.profileIds.filter((id): id is string => typeof id === "string") : [];
        text = JSON.stringify(await this.options.trash("restore", ids));
      } else if (name === "mlionix_dispatch_batch") {
        if (!conversation) return "Error: batch dispatch requires an active conversation.";
        const rawIds = Array.isArray(args.profileIds) ? args.profileIds.filter((id): id is string => typeof id === "string" && !!id.trim()) : [];
        const metaMap = new Map<string, { id: string; no?: string; name?: string }>();
        if (Array.isArray(args.profiles)) {
          for (const entry of args.profiles) {
            if (!entry || typeof entry !== "object") continue;
            const rec = entry as Record<string, unknown>;
            const id = typeof rec.id === "string" ? rec.id.trim() : "";
            if (!id) continue;
            metaMap.set(id, {
              id,
              ...(typeof rec.no === "string" || typeof rec.no === "number" ? { no: String(rec.no) } : {}),
              ...(typeof rec.name === "string" && rec.name.trim() ? { name: rec.name.trim() } : {}),
            });
          }
        }
        const taskPrompt = typeof args.taskPrompt === "string" ? args.taskPrompt.trim() : "";
        if (!rawIds.length || !taskPrompt) {
          return "Error: mlionix_dispatch_batch requires non-empty profileIds and taskPrompt.";
        }
        const settings = this.settings();
        const concurrency = args.concurrency !== undefined
          ? parseMaxConcurrency(args.concurrency, parseMaxConcurrency(settings.maxConcurrency))
          : parseMaxConcurrency(settings.maxConcurrency);
        if (args.concurrency !== undefined) {
          this.syncMaxConcurrencyIfChanged(concurrency);
        }
        const keepOpenAfterDone = typeof args.keepOpenAfterDone === "boolean"
          ? args.keepOpenAfterDone
          : (settings.keepBrowserOpenAfterBatch ?? false);
        const batch = await this.scheduler.dispatch({
          conversationId: conversation.id,
          toolCallId,
          profiles: rawIds.map((id) => metaMap.get(id.trim()) ?? { id: id.trim() }),
          taskPrompt,
          concurrency,
          keepOpenAfterDone,
          ...(typeof args.maxRetries === "number" ? { maxRetries: args.maxRetries } : {}),
          ...(typeof args.maxStepsPerWorker === "number" ? { maxStepsPerWorker: args.maxStepsPerWorker } : {}),
          parentSignal: signal,
        });
        // Keep the in-memory conversation object in sync with batches persisted by upsertBatch().
        const fresh = this.read(conversation.id);
        conversation.batches = fresh.batches;
        const counts = {
          total: batch.items.length,
          succeeded: batch.items.filter((i) => i.status === "succeeded").length,
          needsHuman: batch.items.filter((i) => i.status === "needs_human").length,
          failed: batch.items.filter((i) => i.status === "failed").length,
          cancelled: batch.items.filter((i) => i.status === "cancelled").length,
        };
        text = JSON.stringify({
          batchId: batch.id,
          status: batch.status,
          concurrency: batch.concurrency,
          keepOpenAfterDone: batch.keepOpenAfterDone,
          counts,
          items: batch.items.map((item) => ({
            profileId: item.profileId,
            ...(item.profileNo ? { profileNo: item.profileNo } : {}),
            ...(item.profileName ? { profileName: item.profileName } : {}),
            status: item.status,
            attempts: item.attempt,
            durationMs: item.durationMs ?? 0,
            ...(item.summary ? { summary: item.summary.slice(0, 300) } : {}),
            ...(item.error ? { error: item.error.slice(0, 300) } : {}),
          })),
        });
      } else if (name === "browser_file_upload" && args.paths !== undefined) {
        const paths = uploadPaths(args.paths, this.filesDir(), messages);
        if (!paths) return `Error: upload only files the user named in this chat, or files inside ${this.filesDir()}.`;
        text = await tools.callTool(name, { ...args, paths });
      } else if (name === "mlionix_browser_open") {
        const bgSetting = this.settings().backgroundSession ?? true;
        const background = bgSetting ? true : (typeof args.background === "boolean" ? args.background : false);
        text = await tools.callTool(name, { ...args, background });
      } else text = await tools.callTool(name, args);
      return text.length > TOOL_RESULT_MAX_CHARS
        ? `${text.slice(0, TOOL_RESULT_MAX_CHARS)}\n[Output cut at ${TOOL_RESULT_MAX_CHARS} characters.]`
        : text;
    } catch (error) {
      return `Error: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
}

function answerOpenToolCalls(messages: AgentMessage[]): void {
  const index = messages.findLastIndex((message) => message.role === "assistant" && message.tool_calls?.length);
  if (index < 0) return;
  const answered = new Set(messages.slice(index + 1).map((message) => message.tool_call_id));
  for (const call of messages[index]!.tool_calls!) {
    if (!answered.has(call.id)) messages.push({ role: "tool", tool_call_id: call.id, content: "Stopped before this tool finished." });
  }
}

/**
 * Files inside the agent folder upload as they are. A web page cannot add to the user's own messages, so a
 * path the user typed is theirs to upload: it is copied into the agent folder, the only folder the browser
 * tools may read. Anything else is refused (null).
 */
function uploadPaths(paths: unknown, dir: string, messages: AgentMessage[]): string[] | null {
  const root = resolve(dir) + sep;
  const typed = messages.filter((message) => message.role === "user").map((message) => message.content ?? "").join("\n");
  if (!Array.isArray(paths)) return null;
  const result: string[] = [];
  for (const path of paths) {
    if (typeof path !== "string" || !isAbsolute(path)) return null;
    if (resolve(path).startsWith(root)) result.push(resolve(path));
    else if (typed.includes(path) && existsSync(path) && statSync(path).isFile()) {
      // Its own folder keeps the original file name, which the site sees.
      const copy = join(dir, "uploads", randomUUID().slice(0, 8), basename(path));
      mkdirSync(dirname(copy), { recursive: true });
      copyFileSync(path, copy);
      result.push(copy);
    } else return null;
  }
  return result;
}

/** Deletes the oldest files until the folder is under `maxBytes`. */
export function pruneFiles(dir: string, maxBytes: number): void {
  if (!existsSync(dir)) return;
  const files = (readdirSync(dir, { recursive: true }) as string[])
    .map((name) => join(dir, name))
    .flatMap((path) => {
      const stat = statSync(path);
      return stat.isFile() ? [{ path, size: stat.size, mtime: stat.mtimeMs }] : [];
    })
    .sort((a, b) => a.mtime - b.mtime);
  let total = files.reduce((sum, file) => sum + file.size, 0);
  for (const file of files) {
    if (total <= maxBytes) break;
    rmSync(file.path, { force: true });
    total -= file.size;
  }
}

const IMAGE_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i;
const MAX_MESSAGE_IMAGES = 4;
const MAX_IMAGE_DATA_URL_CHARS = 12 * 1024 * 1024;

function cleanImages(images: unknown): string[] {
  if (images === undefined || images === null) return [];
  if (!Array.isArray(images)) throw new AgentError("Invalid image attachments");
  const out: string[] = [];
  for (const item of images.slice(0, MAX_MESSAGE_IMAGES)) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (!IMAGE_DATA_URL_RE.test(trimmed) || trimmed.length > MAX_IMAGE_DATA_URL_CHARS) {
      throw new AgentError("Unsupported or oversized image attachment");
    }
    out.push(trimmed);
  }
  return out;
}

function cleanPrompt(prompt: unknown, hasImages = false): string {
  const text = typeof prompt === "string" ? prompt.trim() : "";
  if (!text && !hasImages) throw new AgentError("Write what the agent should do");
  return text || "请查看附图";
}

function toWireMessages(messages: AgentChatRequest["messages"]): unknown[] {
  return messages.map((msg) => {
    if ("images" in msg && Array.isArray(msg.images) && msg.images.length > 0) {
      const parts: Array<Record<string, unknown>> = [];
      if (msg.content) parts.push({ type: "text", text: msg.content });
      for (const url of msg.images) {
        parts.push({ type: "image_url", image_url: { url } });
      }
      return { role: msg.role, content: parts };
    }
    if ("images" in msg) {
      const { images: _dropped, ...rest } = msg;
      return rest;
    }
    return msg;
  });
}

function stripWireImages(messages: AgentChatRequest["messages"]): unknown[] {
  return messages.map((msg) => {
    if ("images" in msg) {
      const { images: _dropped, ...rest } = msg;
      return rest;
    }
    return msg;
  });
}

/** Drops old tool output in one step when the transcript grows large, so later requests reuse a stable prefix. */
export function compact(messages: AgentMessage[]): void {
  const size = messages.reduce((sum, message) => sum + (message.content?.length ?? 0), 0);
  if (size <= COMPACT_ABOVE_CHARS) return;
  const toolIndexes = messages.flatMap((message, index) => message.role === "tool" ? [index] : []);
  for (const index of toolIndexes.slice(0, -KEEP_RECENT_TOOL_RESULTS)) {
    const message = messages[index]!;
    if ((message.content?.length ?? 0) > COMPACTED.length) message.content = COMPACTED;
  }
}

function writeJson(path: string, value: unknown, secret: boolean): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = `${path}.${process.pid}.tmp`;
  writeFileSync(temp, JSON.stringify(value), secret ? { mode: 0o600 } : undefined);
  if (secret) try { chmodSync(temp, 0o600); } catch {}
  renameSync(temp, path);
}

/** Text of an MCP tools/call result; images become a note, since the agent reads snapshots instead. */
export function toolResultText(result: any, saveImageDir?: string): string {
  const parts = Array.isArray(result?.content) ? result.content : [];
  const rawTexts = parts
    .filter((part: any) => part?.type === "text")
    .map((part: any) => String(part.text ?? ""))
    .join("\n");
  const alreadySavedInDir = Boolean(
    saveImageDir
    && /\.(png|jpe?g|webp|gif)\b/i.test(rawTexts)
    && existsSync(saveImageDir)
    && readdirSync(saveImageDir).some((f) => /\.(png|jpe?g|webp|gif)$/i.test(f) && rawTexts.includes(f)),
  );
  let savedOne = alreadySavedInDir;
  const lines: string[] = [];
  for (const part of parts) {
    if (part?.type === "text") {
      lines.push(String(part.text ?? ""));
    } else if (part?.type === "image" && typeof part.data === "string" && part.data && saveImageDir && !savedOne) {
      try {
        const mime = String(part.mimeType ?? "").toLowerCase();
        const ext = mime.includes("jpeg") || mime.includes("jpg") ? "jpg" : mime.includes("webp") ? "webp" : "png";
        mkdirSync(saveImageDir, { recursive: true });
        const filePath = join(saveImageDir, `screenshot-${Date.now()}-${randomUUID().slice(0, 6)}.${ext}`);
        writeFileSync(filePath, Buffer.from(part.data, "base64"));
        savedOne = true;
        lines.push(`[Screenshot saved to ${filePath}]`);
      } catch {
        lines.push("[image omitted]");
      }
    } else {
      lines.push(`[${part?.type ?? "content"} omitted]`);
    }
  }
  const text = lines.join("\n");
  return result?.isError ? `Error: ${text}` : text;
}

type HelperChild = ChildProcessByStdio<Writable, Readable, Readable | null>;

/** One `mlionix-mcp serve` process: the same tool host that Claude and the Cloud tunnel use. */
export class McpHelperSession implements AgentToolSession {
  private readonly child: HelperChild;
  private readonly pending = new Map<number, { resolve: (value: any) => void; reject: (error: Error) => void }>();
  private nextId = 1;
  exited = false;
  private exitReason = "The MlioNix tool host stopped";
  private readonly ready: Promise<void>;

  constructor(spawnChild: () => HelperChild, private readonly saveImageDir?: string) {
    this.child = spawnChild();
    createInterface({ input: this.child.stdout, crlfDelay: Infinity }).on("line", (line) => {
      let message: any;
      try { message = JSON.parse(line); } catch { return; }
      const waiter = typeof message?.id === "number" ? this.pending.get(message.id) : undefined;
      if (!waiter) return;
      this.pending.delete(message.id);
      if (message.error) waiter.reject(new Error(String(message.error.message ?? "MCP error")));
      else waiter.resolve(message.result);
    });
    let stderrTail = "";
    this.child.stderr?.on("data", (chunk: Buffer | string) => {
      stderrTail = (stderrTail + String(chunk)).slice(-500);
    });
    const fail = (codeOrErr?: unknown, signal?: unknown) => {
      this.exited = true;
      const codeInfo = typeof codeOrErr === "number" ? `exit code ${codeOrErr}` : (signal ? `signal ${String(signal)}` : "");
      const detail = stderrTail.trim() || (codeOrErr instanceof Error ? codeOrErr.message : codeInfo);
      this.exitReason = detail ? `The MlioNix tool host stopped (${detail.slice(0, 260)})` : "The MlioNix tool host stopped";
      for (const waiter of this.pending.values()) waiter.reject(new Error(this.exitReason));
      this.pending.clear();
    };
    this.child.once("error", fail);
    this.child.once("close", fail);
    this.child.stdin.on("error", () => {});
    this.ready = this.request("initialize", {
      protocolVersion: "2025-06-18",
      capabilities: {},
      clientInfo: { name: "mlionix-agent", version: "1" },
    }).then(() => this.write({ jsonrpc: "2.0", method: "notifications/initialized" }));
    this.ready.catch(() => {});
  }

  private write(message: unknown): void {
    if (!this.exited) this.child.stdin.write(`${JSON.stringify(message)}\n`);
  }

  private request(method: string, params: unknown): Promise<any> {
    if (this.exited) return Promise.reject(new Error(this.exitReason));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.write({ jsonrpc: "2.0", id, method, params });
    });
  }

  async listTools(): Promise<AgentTool[]> {
    await this.ready;
    return (await this.request("tools/list", {}))?.tools ?? [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    await this.ready;
    return toolResultText(await this.request("tools/call", { name, arguments: args }), this.saveImageDir);
  }

  close(): void {
    if (this.exited) return;
    this.child.stdin.end();
    const timer = setTimeout(() => { if (!this.exited) this.child.kill(); }, 30_000);
    if (typeof timer === "object" && "unref" in timer) timer.unref();
  }
}

/** The same MCP host run inside this process (source checkouts), reached through an in-memory MCP client. */
export class InProcessToolSession implements AgentToolSession {
  exited = false;
  private readonly host: Promise<{ client: any; close(): Promise<void> }>;

  constructor(connect: () => Promise<{ client: any; close(): Promise<void> }>, private readonly saveImageDir?: string) {
    this.host = connect();
    this.host.catch(() => { this.exited = true; });
  }

  async listTools(): Promise<AgentTool[]> {
    return (await (await this.host).client.listTools()).tools ?? [];
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<string> {
    // Opening a profile can take minutes; the SDK default would give up after one.
    return toolResultText(await (await this.host).client.callTool({ name, arguments: args }, undefined, { timeout: 30 * 60_000 }), this.saveImageDir);
  }

  close(): void {
    this.exited = true;
    void this.host.then((host) => host.close(), () => {});
  }
}

export function spawnMcpHelper(
  helperPath: string,
  env: NodeJS.ProcessEnv,
  cwd: string,
  args: string[] = ["serve"],
): HelperChild {
  // Playwright saves browser downloads under the working folder, so it is the agent's files folder.
  // Built-in chat agent privilege is granted exclusively via the caller's ephemeral internal capability token.
  return spawn(helperPath, args, {
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
    env,
    cwd,
  });
}

const REASONING_FALLBACK_PATTERN = /reasoning|thinking|unknown|unrecognized|extra_forbidden/i;

function buildReasoningFields(
  baseUrl: string,
  effort: AgentReasoningEffort | undefined,
  format: AgentReasoningFormat = "auto",
): Record<string, unknown> {
  if (!effort) return {};
  const budget = REASONING_BUDGET_TOKENS[effort];
  const lowerUrl = baseUrl.toLowerCase();

  let resolved: Exclude<AgentReasoningFormat, "auto"> | "none";
  if (format === "auto") {
    if (lowerUrl.includes("openrouter.ai")) {
      resolved = "openrouter";
    } else if (lowerUrl.includes("siliconflow")) {
      resolved = "siliconflow";
    } else if (lowerUrl.includes("api.deepseek.com")) {
      resolved = "none";
    } else {
      resolved = "openai";
    }
  } else {
    resolved = format;
  }

  switch (resolved) {
    case "openrouter":
      return { reasoning: { effort } };
    case "siliconflow":
      return { enable_thinking: true, thinking_budget: budget };
    case "anthropic":
      return { thinking: { type: "enabled", budget_tokens: budget } };
    case "openai":
      return { reasoning_effort: effort };
    case "none":
      return {};
  }
}

/** Resolve candidate OpenAI chat/completions URLs from a user-supplied base URL. */
export function resolveOpenAiChatUrls(baseUrl: string): string[] {
  const clean = baseUrl.trim().replace(/\/+$/, "");
  if (!clean) return [];
  if (/\/chat\/completions$/i.test(clean)) return [clean];
  try {
    const parsed = new URL(clean);
    const hasPath = parsed.pathname.replace(/\/+$/, "").length > 0;
    return hasPath ? [`${clean}/chat/completions`] : [`${clean}/v1/chat/completions`, `${clean}/chat/completions`];
  } catch {
    return [`${clean}/chat/completions`];
  }
}

/** Parse an OpenAI-compatible SSE (`data: {...}`) body into a standard chat completion payload. */
export function parseSseChatCompletion(rawText: string): any | undefined {
  if (!rawText || !rawText.includes("data:")) return undefined;
  let content = "";
  let role = "assistant";
  let usage: any = undefined;
  const toolCallsByIndex = new Map<number, { id: string; type: "function"; function: { name: string; arguments: string } }>();
  let sawChunk = false;
  for (const rawLine of rawText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith("data:")) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    let chunk: any;
    try { chunk = JSON.parse(payload); } catch { continue; }
    sawChunk = true;
    if (chunk?.usage) usage = chunk.usage;
    const choice = chunk?.choices?.[0];
    if (!choice) continue;
    if (choice.message) {
      return { choices: [{ message: choice.message }], ...(usage ? { usage } : {}) };
    }
    const delta = choice.delta;
    if (!delta) continue;
    if (typeof delta.role === "string") role = delta.role;
    if (typeof delta.content === "string") content += delta.content;
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = typeof tc?.index === "number" ? tc.index : toolCallsByIndex.size;
        const cur = toolCallsByIndex.get(idx) ?? { id: tc?.id || `call_${idx}`, type: "function" as const, function: { name: "", arguments: "" } };
        if (tc?.id) cur.id = String(tc.id);
        if (tc?.function?.name) cur.function.name += String(tc.function.name);
        if (tc?.function?.arguments) cur.function.arguments += String(tc.function.arguments);
        toolCallsByIndex.set(idx, cur);
      }
    }
  }
  if (!sawChunk) return undefined;
  const toolCalls = [...toolCallsByIndex.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
  return {
    choices: [{
      message: {
        role,
        content: content || null,
        ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
      },
    }],
    ...(usage ? { usage } : {}),
  };
}

/** OpenAI-compatible chat completions on the user's own server (Ollama, LM Studio, OpenRouter, OpenAI, local gateways...). */
export function ownModelChat(
  settings: {
    baseUrl: string;
    model: string;
    reasoningEffort?: AgentReasoningEffort;
    reasoningFormat?: AgentReasoningFormat;
    apiKey?: string;
  },
  fetchFn: typeof fetch = fetch,
): AgentChat {
  return async (request, signal) => {
    const wireMessages = toWireMessages(request.messages);
    const hasImages = request.messages.some((m) => "images" in m && Array.isArray(m.images) && m.images.length > 0);
    const basePayload: Record<string, unknown> = {
      model: settings.model,
      messages: wireMessages,
      stream: false,
      ...(request.tools?.length ? { tools: request.tools } : {}),
    };
    const reasoningFields = buildReasoningFields(
      settings.baseUrl,
      settings.reasoningEffort,
      settings.reasoningFormat ?? "auto",
    );
    const hasReasoningParams = Object.keys(reasoningFields).length > 0;
    const headers: Record<string, string> = {
      "content-type": "application/json",
      ...(settings.apiKey ? { authorization: `Bearer ${settings.apiKey}` } : {}),
    };
    const candidateUrls = resolveOpenAiChatUrls(settings.baseUrl);
    let activeUrl = candidateUrls[0] ?? `${settings.baseUrl}/chat/completions`;

    const sendToUrl = async (url: string, payload: Record<string, unknown>) => {
      let response: Response;
      try {
        response = await fetchFn(url, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
          signal,
        });
      } catch (error) {
        if (signal.aborted) throw error;
        const reason = error instanceof Error && error.message ? ` (${error.message})` : "";
        throw new AgentError(`Your model server at ${settings.baseUrl} did not answer${reason}`, 502);
      }
      const rawText = await response.text().catch(() => "");
      let body: any = undefined;
      if (rawText) {
        try {
          body = JSON.parse(rawText);
        } catch {
          body = parseSseChatCompletion(rawText);
        }
      }
      return { response, rawText, body };
    };

    const sendPayload = async (payload: Record<string, unknown>) => {
      let res = await sendToUrl(activeUrl, payload);
      if (res.response.status === 404 && candidateUrls.length > 1 && activeUrl === candidateUrls[0]) {
        activeUrl = candidateUrls[1]!;
        res = await sendToUrl(activeUrl, payload);
      }
      return res;
    };

    let result = await sendPayload(hasReasoningParams ? { ...basePayload, ...reasoningFields } : basePayload);
    if (!result.response.ok && (result.response.status === 400 || result.response.status === 422 || result.response.status === 500)) {
      const errDetail = typeof result.body?.error === "string"
        ? result.body.error
        : (result.body?.error?.message ?? result.body?.message ?? result.rawText ?? "");
      const combinedErr = `${String(errDetail)} ${result.rawText}`;
      if (hasReasoningParams && REASONING_FALLBACK_PATTERN.test(combinedErr)) {
        result = await sendPayload(basePayload);
      }
      if (result.response.status === 400 && hasImages && /image_url|vision|multimodal|expected.*string|content.*array/i.test(combinedErr)) {
        result = await sendPayload({ ...basePayload, messages: stripWireImages(request.messages) });
      }
      if (!result.response.ok && request.tools?.length && /tool|function|unsupported|not supported|schema|additionalProperties/i.test(combinedErr)) {
        const { tools: _omitTools, ...withoutTools } = basePayload;
        result = await sendPayload(withoutTools);
      }
    }

    if (!result.response.ok) {
      const detail = typeof result.body?.error === "string"
        ? result.body.error
        : (result.body?.error?.message ?? result.body?.message ?? (result.rawText || undefined));
      throw new AgentError(
        `Your model server answered ${result.response.status}${detail ? `: ${String(detail).slice(0, 300)}` : ""}`,
        502,
      );
    }
    const message = result.body?.choices?.[0]?.message;
    if (!message) throw new AgentError("Your model server sent no answer", 502);
    return {
      message,
      promptTokens: Number(result.body?.usage?.prompt_tokens) || 0,
      completionTokens: Number(result.body?.usage?.completion_tokens) || 0,
    };
  };
}

/** MlioNix credits: Cloud forwards to the agent model and charges the free allowance, then the wallet. */
export function cloudChat(call: (body: unknown, signal: AbortSignal) => Promise<any>): AgentChat {
  return async (request, signal) => {
    let body: any;
    try {
      body = await call({ messages: toWireMessages(request.messages), tools: request.tools }, signal);
    } catch (error) {
      if (error instanceof CloudApiError && error.status === 402) throw new AgentCreditsError(error.message);
      throw error;
    }
    const message = body?.choices?.[0]?.message;
    if (!message) throw new AgentError("The MlioNix agent model sent no answer", 502);
    return {
      message,
      billedMicro: Number(body?.mlionix?.billedMicro) || 0,
      promptTokens: Number(body?.usage?.prompt_tokens) || 0,
      completionTokens: Number(body?.usage?.completion_tokens) || 0,
    };
  };
}
