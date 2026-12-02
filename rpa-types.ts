import { randomUUID } from "node:crypto";

export const RPA_WORKFLOWS_PREF_KEY = "rpaWorkflows";
export const RPA_HISTORY_PREF_KEY = "rpaRunHistory";
export const RPA_MAX_HISTORY = 30;
export const RPA_MAX_STEPS = 200;
export const RPA_MAX_LOOP_ITERATIONS = 100;
export const RPA_DEFAULT_STEP_TIMEOUT_SEC = 10;
export const RPA_DEFAULT_NAV_TIMEOUT_SEC = 30;
export const RPA_DEFAULT_THREAD_COUNT = 5;
export const RPA_MAX_THREAD_COUNT = 10;

export type RpaLocatorStrategy =
  | "testid"
  | "role"
  | "label"
  | "text"
  | "css"
  | "xpath"
  | "coordinate";

export interface RpaLocator {
  strategy: RpaLocatorStrategy;
  value: string;
  /** Optional ARIA role hint when strategy === "role" (e.g. button, textbox, link). */
  role?: string;
  /** Viewport X/Y when strategy === "coordinate". */
  x?: number;
  y?: number;
  /** Optional same-origin CSS selector of an iframe containing the target element. */
  frameSelector?: string;
}

export type RpaFailurePolicy = "stop" | "continue" | "skip_rest";

export type RpaConditionKind =
  | "element_exists"
  | "text_contains"
  | "url_contains"
  | "var_equals"
  | "var_contains";

export type RpaStepType =
  | "navigate"
  | "new_tab"
  | "switch_tab"
  | "close_tab"
  | "reload"
  | "go_back"
  | "click"
  | "hover"
  | "scroll"
  | "fill"
  | "press"
  | "select_option"
  | "wait_time"
  | "wait_element"
  | "extract"
  | "set_variable"
  | "http_request"
  | "evaluate"
  | "screenshot"
  | "accept_cookie"
  | "condition"
  | "loop"
  | "break_loop";

export interface RpaStepBase {
  id: string;
  type: RpaStepType;
  label?: string;
  disabled?: boolean;
  onFailure?: RpaFailurePolicy;
}

export interface RpaNavigateStep extends RpaStepBase {
  type: "navigate";
  url: string;
  timeoutSec?: number;
}

export interface RpaNewTabStep extends RpaStepBase {
  type: "new_tab";
  url?: string;
}

export interface RpaSwitchTabStep extends RpaStepBase {
  type: "switch_tab";
  index: number;
}

export interface RpaCloseTabStep extends RpaStepBase {
  type: "close_tab";
}

export interface RpaReloadStep extends RpaStepBase {
  type: "reload";
  timeoutSec?: number;
}

export interface RpaGoBackStep extends RpaStepBase {
  type: "go_back";
  timeoutSec?: number;
}

export interface RpaClickStep extends RpaStepBase {
  type: "click";
  locator: RpaLocator;
  clickType?: "single" | "double" | "right";
  timeoutSec?: number;
}

export interface RpaHoverStep extends RpaStepBase {
  type: "hover";
  locator: RpaLocator;
  timeoutSec?: number;
}

export interface RpaScrollStep extends RpaStepBase {
  type: "scroll";
  deltaY: number;
  times?: number;
  pauseMs?: number;
}

export interface RpaFillStep extends RpaStepBase {
  type: "fill";
  locator: RpaLocator;
  value: string;
  clearFirst?: boolean;
  humanType?: boolean;
  minDelayMs?: number;
  maxDelayMs?: number;
  timeoutSec?: number;
}

export interface RpaPressStep extends RpaStepBase {
  type: "press";
  key: string;
}

export interface RpaSelectOptionStep extends RpaStepBase {
  type: "select_option";
  locator: RpaLocator;
  value: string;
  timeoutSec?: number;
}

export interface RpaWaitTimeStep extends RpaStepBase {
  type: "wait_time";
  minMs: number;
  maxMs?: number;
}

export interface RpaWaitElementStep extends RpaStepBase {
  type: "wait_element";
  locator: RpaLocator;
  timeoutSec?: number;
}

export interface RpaExtractStep extends RpaStepBase {
  type: "extract";
  locator?: RpaLocator;
  field: "text" | "value" | "attribute" | "url" | "title";
  attributeName?: string;
  saveTo: string;
  timeoutSec?: number;
}

export interface RpaSetVariableStep extends RpaStepBase {
  type: "set_variable";
  name: string;
  value: string;
}

export interface RpaHttpRequestStep extends RpaStepBase {
  type: "http_request";
  method: "GET" | "POST" | "PUT" | "DELETE";
  url: string;
  headersJson?: string;
  body?: string;
  saveTo?: string;
  timeoutSec?: number;
}

export interface RpaEvaluateStep extends RpaStepBase {
  type: "evaluate";
  script: string;
  saveTo?: string;
  timeoutSec?: number;
}

export interface RpaScreenshotStep extends RpaStepBase {
  type: "screenshot";
  name?: string;
  fullPage?: boolean;
}

export interface RpaAcceptCookieStep extends RpaStepBase {
  type: "accept_cookie";
}

export interface RpaConditionStep extends RpaStepBase {
  type: "condition";
  check: RpaConditionKind;
  locator?: RpaLocator;
  variableName?: string;
  expected: string;
  timeoutSec?: number;
  thenSteps: RpaStep[];
  elseSteps: RpaStep[];
}

export interface RpaLoopStep extends RpaStepBase {
  type: "loop";
  mode: "count" | "list";
  count?: number;
  listVariable?: string;
  itemVariable?: string;
  maxIterations?: number;
  steps: RpaStep[];
}

export interface RpaBreakLoopStep extends RpaStepBase {
  type: "break_loop";
}

export type RpaStep =
  | RpaNavigateStep
  | RpaNewTabStep
  | RpaSwitchTabStep
  | RpaCloseTabStep
  | RpaReloadStep
  | RpaGoBackStep
  | RpaClickStep
  | RpaHoverStep
  | RpaScrollStep
  | RpaFillStep
  | RpaPressStep
  | RpaSelectOptionStep
  | RpaWaitTimeStep
  | RpaWaitElementStep
  | RpaExtractStep
  | RpaSetVariableStep
  | RpaHttpRequestStep
  | RpaEvaluateStep
  | RpaScreenshotStep
  | RpaAcceptCookieStep
  | RpaConditionStep
  | RpaLoopStep
  | RpaBreakLoopStep;

export interface RpaVariableDef {
  name: string;
  type: "string" | "number" | "list";
  value: string;
  sensitive?: boolean;
}

export interface RpaWorkflowVersion {
  version: number;
  steps: RpaStep[];
  variables: RpaVariableDef[];
  allowedDomains: string[];
  note?: string;
  publishedAt: string;
}

export interface RpaWorkflow {
  id: string;
  name: string;
  description: string;
  version: number;
  steps: RpaStep[];
  variables: RpaVariableDef[];
  allowedDomains: string[];
  status: "draft" | "published";
  versions: RpaWorkflowVersion[];
  runCount: number;
  lastRunAt?: string;
  lastRunStatus?: RpaRunStatus;
  createdAt: string;
  updatedAt: string;
}

export type RpaStepLogStatus = "ok" | "failed" | "blocked" | "skipped" | "cancelled";
export type RpaProfileRunStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "partial"
  | "failed"
  | "skipped"
  | "cancelled";
export type RpaRunStatus =
  | "running"
  | "stopping"
  | "completed"
  | "partial"
  | "failed"
  | "cancelled";

export interface RpaStepLog {
  stepId: string;
  stepType: RpaStepType;
  label: string;
  status: RpaStepLogStatus;
  durationMs: number;
  detail?: string;
  error?: string;
  artifactFile?: string;
  startedAt: string;
  finishedAt: string;
}

export interface RpaProfileRun {
  profileId: string;
  profileName: string;
  hasProxy: boolean;
  status: RpaProfileRunStatus;
  totalSteps: number;
  completedSteps: number;
  currentStepId?: string;
  currentStepLabel?: string;
  reason?: string;
  startedAt?: string;
  finishedAt?: string;
  logs: RpaStepLog[];
}

export interface RpaRun {
  id: string;
  workflowId: string;
  workflowName: string;
  workflowVersion: number;
  status: RpaRunStatus;
  threadCount: number;
  headless: boolean;
  autoClose: boolean;
  blockImages: boolean;
  blockVideo: boolean;
  shuffleProfiles: boolean;
  startFromStepId?: string;
  startedAt: string;
  finishedAt?: string;
  totalProfiles: number;
  completedProfiles: number;
  succeededProfiles: number;
  skippedProfiles: number;
  failedProfiles: number;
  profiles: RpaProfileRun[];
}

export interface RpaBuiltinTemplate {
  id: string;
  name: string;
  category: string;
  description: string;
  steps: RpaStep[];
  variables: RpaVariableDef[];
  allowedDomains: string[];
}

export interface RpaStateSnapshot {
  workflows: RpaWorkflow[];
  templates: RpaBuiltinTemplate[];
  activeRun: RpaRun | null;
  history: RpaRun[];
}

export interface RpaStartRunInput {
  workflowId: string;
  profileIds: string[];
  threadCount?: number;
  headless?: boolean;
  autoClose?: boolean;
  blockImages?: boolean;
  blockVideo?: boolean;
  shuffleProfiles?: boolean;
  startFromStepId?: string;
  allowNoProxy?: boolean;
  /** Optional debug/runtime variable overrides applied on top of saved workflow variables. */
  variablesOverride?: Record<string, string>;
}

const VALID_STRATEGIES = new Set<RpaLocatorStrategy>([
  "testid",
  "role",
  "label",
  "text",
  "css",
  "xpath",
  "coordinate",
]);

const VALID_STEP_TYPES = new Set<RpaStepType>([
  "navigate",
  "new_tab",
  "switch_tab",
  "close_tab",
  "reload",
  "go_back",
  "click",
  "hover",
  "scroll",
  "fill",
  "press",
  "select_option",
  "wait_time",
  "wait_element",
  "extract",
  "set_variable",
  "http_request",
  "evaluate",
  "screenshot",
  "accept_cookie",
  "condition",
  "loop",
  "break_loop",
]);

function clampNum(val: unknown, fallback: number, min: number, max: number): number {
  if (typeof val !== "number" || !Number.isFinite(val)) return fallback;
  return Math.max(min, Math.min(max, Math.round(val)));
}

function normalizeLocator(raw: unknown, allowEmpty = false): RpaLocator {
  if (!raw || typeof raw !== "object") {
    if (allowEmpty) return { strategy: "css", value: "body" };
    throw new Error("Step locator is required.");
  }
  const obj = raw as Record<string, unknown>;
  const strategy = VALID_STRATEGIES.has(obj.strategy as RpaLocatorStrategy)
    ? (obj.strategy as RpaLocatorStrategy)
    : "css";
  const value = String(obj.value ?? "").trim();
  if (!allowEmpty && strategy !== "coordinate" && !value) {
    throw new Error("Locator selector value cannot be empty.");
  }
  const loc: RpaLocator = { strategy, value };
  if (typeof obj.role === "string" && obj.role.trim()) loc.role = obj.role.trim();
  if (typeof obj.x === "number" && Number.isFinite(obj.x)) loc.x = Math.round(obj.x);
  if (typeof obj.y === "number" && Number.isFinite(obj.y)) loc.y = Math.round(obj.y);
  if (typeof obj.frameSelector === "string" && obj.frameSelector.trim()) loc.frameSelector = obj.frameSelector.trim();
  return loc;
}

export function normalizeRpaStepTree(rawSteps: unknown, counter = { total: 0 }): RpaStep[] {
  if (!Array.isArray(rawSteps)) throw new Error("Workflow steps must be an array.");
  const out: RpaStep[] = [];
  for (const item of rawSteps) {
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      throw new Error("Invalid workflow step object.");
    }
    counter.total++;
    if (counter.total > RPA_MAX_STEPS) {
      throw new Error(`Workflow exceeds maximum of ${RPA_MAX_STEPS} steps.`);
    }
    const s = item as Record<string, unknown>;
    const type = s.type as RpaStepType;
    if (!VALID_STEP_TYPES.has(type)) {
      throw new Error(`Unsupported step type: ${String(type)}`);
    }
    const base: RpaStepBase = {
      id: typeof s.id === "string" && s.id.trim() ? s.id.trim() : `step-${randomUUID().slice(0, 8)}`,
      type,
      ...(typeof s.label === "string" && s.label.trim() ? { label: s.label.trim() } : {}),
      ...(s.disabled ? { disabled: true } : {}),
      ...(s.onFailure === "continue" || s.onFailure === "skip_rest" || s.onFailure === "stop"
        ? { onFailure: s.onFailure }
        : {}),
    };

    switch (type) {
      case "navigate": {
        const url = String(s.url ?? "").trim();
        if (!url) throw new Error("Navigate step requires a URL.");
        out.push({ ...base, type, url, timeoutSec: clampNum(s.timeoutSec, RPA_DEFAULT_NAV_TIMEOUT_SEC, 3, 120) });
        break;
      }
      case "new_tab":
        out.push({ ...base, type, ...(typeof s.url === "string" && s.url.trim() ? { url: s.url.trim() } : {}) });
        break;
      case "switch_tab":
        out.push({ ...base, type, index: clampNum(s.index, 0, 0, 100) });
        break;
      case "close_tab":
      case "go_back":
      case "reload":
        out.push({
          ...base,
          type,
          ...(type !== "close_tab" ? { timeoutSec: clampNum(s.timeoutSec, RPA_DEFAULT_NAV_TIMEOUT_SEC, 3, 120) } : {}),
        } as RpaStep);
        break;
      case "click":
        out.push({
          ...base,
          type,
          locator: normalizeLocator(s.locator),
          clickType: s.clickType === "double" || s.clickType === "right" ? s.clickType : "single",
          timeoutSec: clampNum(s.timeoutSec, RPA_DEFAULT_STEP_TIMEOUT_SEC, 1, 60),
        });
        break;
      case "hover":
        out.push({
          ...base,
          type,
          locator: normalizeLocator(s.locator),
          timeoutSec: clampNum(s.timeoutSec, RPA_DEFAULT_STEP_TIMEOUT_SEC, 1, 60),
        });
        break;
      case "scroll":
        out.push({
          ...base,
          type,
          deltaY: clampNum(s.deltaY, 600, -10000, 10000),
          times: clampNum(s.times, 1, 1, 20),
          pauseMs: clampNum(s.pauseMs, 500, 50, 10000),
        });
        break;
      case "fill":
        out.push({
          ...base,
          type,
          locator: normalizeLocator(s.locator),
          value: String(s.value ?? ""),
          clearFirst: s.clearFirst === undefined ? true : Boolean(s.clearFirst),
          humanType: Boolean(s.humanType),
          minDelayMs: clampNum(s.minDelayMs, 40, 0, 1000),
          maxDelayMs: clampNum(s.maxDelayMs, 120, 0, 2000),
          timeoutSec: clampNum(s.timeoutSec, RPA_DEFAULT_STEP_TIMEOUT_SEC, 1, 60),
        });
        break;
      case "press":
        out.push({ ...base, type, key: String(s.key ?? "Enter").trim() || "Enter" });
        break;
      case "select_option":
        out.push({
          ...base,
          type,
          locator: normalizeLocator(s.locator),
          value: String(s.value ?? ""),
          timeoutSec: clampNum(s.timeoutSec, RPA_DEFAULT_STEP_TIMEOUT_SEC, 1, 60),
        });
        break;
      case "wait_time": {
        const minMs = clampNum(s.minMs, 1000, 50, 180_000);
        const maxMs = clampNum(s.maxMs, minMs, minMs, 180_000);
        out.push({ ...base, type, minMs, maxMs });
        break;
      }
      case "wait_element":
        out.push({
          ...base,
          type,
          locator: normalizeLocator(s.locator),
          timeoutSec: clampNum(s.timeoutSec, RPA_DEFAULT_STEP_TIMEOUT_SEC, 1, 120),
        });
        break;
      case "extract": {
        const saveTo = String(s.saveTo ?? "").trim();
        if (!saveTo) throw new Error("Extract step requires a target variable name.");
        const field = (["text", "value", "attribute", "url", "title"] as const).includes(s.field as any)
          ? (s.field as RpaExtractStep["field"])
          : "text";
        out.push({
          ...base,
          type,
          field,
          saveTo,
          ...(field === "url" || field === "title"
            ? {}
            : { locator: normalizeLocator(s.locator) }),
          ...(typeof s.attributeName === "string" && s.attributeName.trim()
            ? { attributeName: s.attributeName.trim() }
            : {}),
          timeoutSec: clampNum(s.timeoutSec, RPA_DEFAULT_STEP_TIMEOUT_SEC, 1, 60),
        });
        break;
      }
      case "set_variable": {
        const name = String(s.name ?? "").trim();
        if (!name) throw new Error("Set-variable step requires a variable name.");
        out.push({ ...base, type, name, value: String(s.value ?? "") });
        break;
      }
      case "http_request": {
        const url = String(s.url ?? "").trim();
        if (!url) throw new Error("HTTP request step requires a URL.");
        const method = (["GET", "POST", "PUT", "DELETE"] as const).includes(s.method as any)
          ? (s.method as RpaHttpRequestStep["method"])
          : "GET";
        out.push({
          ...base,
          type,
          method,
          url,
          ...(typeof s.headersJson === "string" && s.headersJson.trim() ? { headersJson: s.headersJson } : {}),
          ...(typeof s.body === "string" ? { body: s.body } : {}),
          ...(typeof s.saveTo === "string" && s.saveTo.trim() ? { saveTo: s.saveTo.trim() } : {}),
          timeoutSec: clampNum(s.timeoutSec, 15, 1, 60),
        });
        break;
      }
      case "evaluate": {
        const script = String(s.script ?? "");
        if (!script.trim()) throw new Error("Evaluate step requires JavaScript code.");
        out.push({
          ...base,
          type,
          script,
          ...(typeof s.saveTo === "string" && s.saveTo.trim() ? { saveTo: s.saveTo.trim() } : {}),
          timeoutSec: clampNum(s.timeoutSec, 5, 1, 15),
        });
        break;
      }
      case "screenshot":
        out.push({
          ...base,
          type,
          ...(typeof s.name === "string" && s.name.trim() ? { name: s.name.trim() } : {}),
          fullPage: Boolean(s.fullPage),
        });
        break;
      case "accept_cookie":
      case "break_loop":
        out.push({ ...base, type } as RpaStep);
        break;
      case "condition": {
        const check: RpaConditionKind = (
          ["element_exists", "text_contains", "url_contains", "var_equals", "var_contains"] as const
        ).includes(s.check as any)
          ? (s.check as RpaConditionKind)
          : "element_exists";
        out.push({
          ...base,
          type,
          check,
          ...(check === "element_exists" ? { locator: normalizeLocator(s.locator) } : {}),
          ...(check === "var_equals" || check === "var_contains"
            ? { variableName: String(s.variableName ?? "").trim() }
            : {}),
          expected: String(s.expected ?? ""),
          timeoutSec: clampNum(s.timeoutSec, 3, 1, 30),
          thenSteps: normalizeRpaStepTree(s.thenSteps ?? [], counter),
          elseSteps: normalizeRpaStepTree(s.elseSteps ?? [], counter),
        });
        break;
      }
      case "loop": {
        const mode = s.mode === "list" ? "list" : "count";
        out.push({
          ...base,
          type,
          mode,
          count: clampNum(s.count, 3, 1, RPA_MAX_LOOP_ITERATIONS),
          ...(typeof s.listVariable === "string" && s.listVariable.trim()
            ? { listVariable: s.listVariable.trim() }
            : {}),
          itemVariable: typeof s.itemVariable === "string" && s.itemVariable.trim()
            ? s.itemVariable.trim()
            : "item",
          maxIterations: clampNum(s.maxIterations, 20, 1, RPA_MAX_LOOP_ITERATIONS),
          steps: normalizeRpaStepTree(s.steps ?? [], counter),
        });
        break;
      }
    }
  }
  return out;
}

export function normalizeRpaVariables(raw: unknown): RpaVariableDef[] {
  if (!Array.isArray(raw)) return [];
  const out: RpaVariableDef[] = [];
  const seen = new Set<string>();
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    const name = String(obj.name ?? "").trim();
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const type = obj.type === "number" || obj.type === "list" ? obj.type : "string";
    out.push({
      name,
      type,
      value: String(obj.value ?? ""),
      sensitive: Boolean(obj.sensitive),
    });
  }
  return out;
}

export function normalizeAllowedDomains(raw: unknown): string[] {
  const items = Array.isArray(raw)
    ? raw.map(String)
    : typeof raw === "string"
      ? raw.split(/[\r\n,\s]+/)
      : [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of items) {
    const clean = entry.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/:\d+$/, "");
    if (!clean || !clean.includes(".")) continue;
    if (!seen.has(clean)) {
      seen.add(clean);
      out.push(clean);
    }
  }
  return out;
}

export function isDomainAllowed(rawUrl: string, allowedDomains: readonly string[]): boolean {
  if (!allowedDomains.length) return true;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    const host = parsed.hostname.toLowerCase();
    return allowedDomains.some((dom) => {
      const bare = dom.startsWith("*.") ? dom.slice(2) : dom;
      return host === bare || host.endsWith(`.${bare}`);
    });
  } catch {
    return false;
  }
}

export function validateRpaWorkflowInput(raw: unknown): {
  name: string;
  description: string;
  steps: RpaStep[];
  variables: RpaVariableDef[];
  allowedDomains: string[];
} {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("Workflow payload must be a JSON object.");
  }
  const obj = raw as Record<string, unknown>;
  const name = String(obj.name ?? "").trim();
  if (!name) throw new Error("Workflow name is required.");
  const description = String(obj.description ?? "").trim();
  const steps = normalizeRpaStepTree(obj.steps ?? []);
  const variables = normalizeRpaVariables(obj.variables ?? []);
  const allowedDomains = normalizeAllowedDomains(obj.allowedDomains ?? []);
  return { name, description, steps, variables, allowedDomains };
}

export function countExecutableSteps(steps: readonly RpaStep[]): number {
  let total = 0;
  for (const s of steps) {
    if (s.disabled) continue;
    total++;
    if (s.type === "condition") {
      total += countExecutableSteps(s.thenSteps) + countExecutableSteps(s.elseSteps);
    } else if (s.type === "loop") {
      total += countExecutableSteps(s.steps);
    }
  }
  return total;
}

export function interpolateTemplateString(
  template: string,
  variables: ReadonlyMap<string, string>,
): string {
  if (!template.includes("${")) return template;
  return template.replace(/\$\{([a-zA-Z0-9_.-]+)\}/g, (full, key: string) => {
    return variables.has(key) ? variables.get(key)! : full;
  });
}

export function redactSensitiveText(
  text: string | undefined,
  sensitiveValues: ReadonlySet<string>,
): string | undefined {
  if (!text) return text;
  let out = text;
  for (const secret of sensitiveValues) {
    if (secret && secret.length >= 2) {
      out = out.split(secret).join("[REDACTED]");
    }
  }
  return out;
}

export const RPA_BUILTIN_TEMPLATES: RpaBuiltinTemplate[] = [
  {
    id: "tpl-multi-site-warmup",
    name: "多站点自然浏览预热",
    category: "环境预热",
    description: "按变量列表循环访问常用公共站点，自动点 Cookie 同意弹窗并分段向下滚动，帮助新建环境沉淀自然浏览记录。",
    allowedDomains: [],
    variables: [
      {
        name: "sites",
        type: "list",
        value: "https://www.google.com/\nhttps://www.youtube.com/\nhttps://en.wikipedia.org/\nhttps://www.reddit.com/",
      },
    ],
    steps: [
      {
        id: "tpl1-loop",
        type: "loop",
        label: "遍历站点列表",
        mode: "list",
        listVariable: "sites",
        itemVariable: "siteUrl",
        maxIterations: 20,
        onFailure: "continue",
        steps: [
          {
            id: "tpl1-nav",
            type: "navigate",
            label: "打开站点",
            url: "${siteUrl}",
            timeoutSec: 30,
            onFailure: "continue",
          },
          {
            id: "tpl1-consent",
            type: "accept_cookie",
            label: "尝试同意 Cookie 弹窗",
            onFailure: "continue",
          },
          {
            id: "tpl1-scroll",
            type: "scroll",
            label: "自然向下浏览滚动",
            deltaY: 520,
            times: 4,
            pauseMs: 1200,
          },
          {
            id: "tpl1-wait",
            type: "wait_time",
            label: "随机停留 3-8 秒",
            minMs: 3000,
            maxMs: 8000,
          },
        ],
      },
    ],
  },
  {
    id: "tpl-google-search-browse",
    name: "Google 搜索与结果页浏览",
    category: "日常活跃",
    description: "打开 Google 搜索关键词、提取页面标题到变量并顺滑向下滚动，模拟真实信息检索行为。",
    allowedDomains: ["google.com"],
    variables: [
      { name: "keyword", type: "string", value: "browser privacy guide" },
      { name: "pageTitle", type: "string", value: "" },
    ],
    steps: [
      {
        id: "tpl2-nav",
        type: "navigate",
        label: "打开 Google",
        url: "https://www.google.com/",
        timeoutSec: 30,
      },
      {
        id: "tpl2-consent",
        type: "accept_cookie",
        label: "处理 Cookie 弹窗",
        onFailure: "continue",
      },
      {
        id: "tpl2-fill",
        type: "fill",
        label: "输入搜索词",
        locator: { strategy: "css", value: "textarea[name='q'], input[name='q']" },
        value: "${keyword}",
        clearFirst: true,
        humanType: true,
        minDelayMs: 45,
        maxDelayMs: 130,
        timeoutSec: 10,
      },
      {
        id: "tpl2-enter",
        type: "press",
        label: "按回车提交搜索",
        key: "Enter",
      },
      {
        id: "tpl2-wait",
        type: "wait_time",
        label: "等待搜索结果展示",
        minMs: 2000,
        maxMs: 4000,
      },
      {
        id: "tpl2-extract",
        type: "extract",
        label: "记录结果页标题",
        field: "title",
        saveTo: "pageTitle",
      },
      {
        id: "tpl2-scroll",
        type: "scroll",
        label: "浏览结果页",
        deltaY: 480,
        times: 3,
        pauseMs: 1000,
      },
    ],
  },
  {
    id: "tpl-ecommerce-browse",
    name: "电商平台公开页浏览与采集",
    category: "跨境电商",
    description: "访问目标电商首页（支持按账号区域改域名），自动同意弹窗、检查搜索框是否存在、输入商品关键词并保存页面快照。",
    allowedDomains: [],
    variables: [
      { name: "shopUrl", type: "string", value: "https://www.amazon.com/" },
      { name: "query", type: "string", value: "wireless mouse" },
      { name: "currentUrl", type: "string", value: "" },
    ],
    steps: [
      {
        id: "tpl3-nav",
        type: "navigate",
        label: "打开电商首页",
        url: "${shopUrl}",
        timeoutSec: 30,
      },
      {
        id: "tpl3-consent",
        type: "accept_cookie",
        label: "关闭 Cookie 提示",
        onFailure: "continue",
      },
      {
        id: "tpl3-cond",
        type: "condition",
        label: "检查搜索框是否存在",
        check: "element_exists",
        locator: { strategy: "css", value: "#twotabsearchtextbox, input[type='search']" },
        expected: "",
        timeoutSec: 5,
        thenSteps: [
          {
            id: "tpl3-fill",
            type: "fill",
            label: "输入商品词",
            locator: { strategy: "css", value: "#twotabsearchtextbox, input[type='search']" },
            value: "${query}",
            humanType: true,
            minDelayMs: 50,
            maxDelayMs: 140,
          },
          {
            id: "tpl3-press",
            type: "press",
            label: "回车搜索",
            key: "Enter",
          },
          {
            id: "tpl3-scroll",
            type: "scroll",
            label: "浏览商品列表",
            deltaY: 560,
            times: 3,
            pauseMs: 1100,
          },
        ],
        elseSteps: [
          {
            id: "tpl3-fallback-scroll",
            type: "scroll",
            label: "直接浏览当前首页",
            deltaY: 450,
            times: 2,
            pauseMs: 900,
          },
        ],
      },
      {
        id: "tpl3-url",
        type: "extract",
        label: "提取当前 URL",
        field: "url",
        saveTo: "currentUrl",
      },
      {
        id: "tpl3-shot",
        type: "screenshot",
        label: "保存结果截图",
        name: "shop-result",
        fullPage: false,
      },
    ],
  },
  {
    id: "tpl-social-feed-patrol",
    name: "社媒公开内容巡检与截图留存",
    category: "社媒运营",
    description: "打开已登录或公开的社媒页面，等待主体内容渲染后多段滚动停留并保存截图，用于日常状态巡检。",
    allowedDomains: [],
    variables: [
      { name: "targetUrl", type: "string", value: "https://en.wikipedia.org/wiki/Main_Page" },
      { name: "headline", type: "string", value: "" },
    ],
    steps: [
      {
        id: "tpl4-nav",
        type: "navigate",
        label: "打开目标页",
        url: "${targetUrl}",
        timeoutSec: 30,
      },
      {
        id: "tpl4-wait",
        type: "wait_time",
        label: "等待内容稳定",
        minMs: 1500,
        maxMs: 3000,
      },
      {
        id: "tpl4-extract",
        type: "extract",
        label: "提取页面标题",
        field: "title",
        saveTo: "headline",
      },
      {
        id: "tpl4-loop",
        type: "loop",
        label: "分 3 次滚动停留",
        mode: "count",
        count: 3,
        itemVariable: "round",
        maxIterations: 10,
        steps: [
          {
            id: "tpl4-sc",
            type: "scroll",
            label: "向下滚动",
            deltaY: 460,
            times: 1,
            pauseMs: 600,
          },
          {
            id: "tpl4-pause",
            type: "wait_time",
            label: "随机停留 2-4 秒",
            minMs: 2000,
            maxMs: 4000,
          },
        ],
      },
      {
        id: "tpl4-shot",
        type: "screenshot",
        label: "截图留存",
        name: "patrol-end",
        fullPage: false,
      },
    ],
  },
];
