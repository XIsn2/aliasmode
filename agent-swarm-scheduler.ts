import { randomBytes } from "node:crypto";
import type { AgentChat, AgentMessage, AgentTool, AgentToolSession } from "./agent-runner.ts";

export const DEFAULT_MAX_CONCURRENCY = 1;
export const MIN_CONCURRENCY = 1;
export const MAX_CONCURRENCY = 15;
export const MAX_STORED_BATCHES_PER_CONV = 20;
const MAX_STEPS_PER_ITEM = 40;
const DEFAULT_MAX_STEPS_PER_WORKER = 25;
const DEFAULT_MAX_RETRIES = 1;
const WORKER_TOOL_RESULT_MAX_CHARS = 24_000;
const WORKER_COMPACT_ABOVE_CHARS = 160_000;

export type AgentBatchItemStatus =
  | "queued"
  | "running"
  | "succeeded"
  | "needs_human"
  | "failed"
  | "cancelled";

export type AgentBatchStatus = "running" | "paused" | "completed" | "cancelled";

export interface AgentBatchStep {
  tool: string;
  summary: string;
  ok: boolean;
  durationMs: number;
  at: string;
}

export interface AgentBatchItem {
  profileId: string;
  profileNo?: string;
  profileName?: string;
  status: AgentBatchItemStatus;
  attempt: number;
  maxAttempts: number;
  currentStep?: string;
  summary?: string;
  error?: string;
  startedAt?: string;
  finishedAt?: string;
  durationMs?: number;
  steps: AgentBatchStep[];
}

export interface AgentBatchRun {
  id: string;
  conversationId: string;
  /** Tool call ID of the mlionix_dispatch_batch call that created this batch. */
  toolCallId?: string;
  taskPrompt: string;
  concurrency: number;
  keepOpenAfterDone: boolean;
  maxRetries: number;
  maxStepsPerWorker: number;
  status: AgentBatchStatus;
  createdAt: string;
  updatedAt: string;
  finishedAt?: string;
  items: AgentBatchItem[];
}

export interface AgentBatchTargetProfile {
  id: string;
  no?: string;
  name?: string;
}

export interface AgentBatchDispatchParams {
  conversationId: string;
  toolCallId?: string;
  profiles: AgentBatchTargetProfile[];
  taskPrompt: string;
  concurrency: number;
  keepOpenAfterDone: boolean;
  maxRetries?: number;
  maxStepsPerWorker?: number;
  parentSignal?: AbortSignal;
}

export interface AgentSwarmSchedulerOptions {
  openTools: (filesDir: string) => AgentToolSession;
  createWorkerChat: () => AgentChat;
  getBackgroundSession: () => boolean;
  getFilesDir: () => string;
  isToolDeniedInWorker?: (conversationId: string, toolName: string) => string | null;
  onBatchUpdate: (batch: AgentBatchRun) => void;
  log?: (message: string) => void;
  staggerLaunchMs?: number;
  rateLimitBaseDelayMs?: number;
}

export function parseMaxConcurrency(value: unknown, fallback = DEFAULT_MAX_CONCURRENCY): number {
  const n = typeof value === "number" ? value : typeof value === "string" ? Number(value.trim()) : NaN;
  if (!Number.isFinite(n)) return fallback;
  return Math.min(MAX_CONCURRENCY, Math.max(MIN_CONCURRENCY, Math.round(n)));
}

export function isRateLimitError(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error ?? "");
  return /\b429\b|rate[_\s-]?limit|too many requests|quota exceeded|throttl/i.test(text);
}

const WORKER_HIDDEN_TOOLS = new Set([
  "mlionix_dispatch_batch",
  "browser_pdf_save",
  "browser_start_tracing",
  "browser_stop_tracing",
  "browser_install",
  "browser_run_code",
]);

function summarizeToolArgs(name: string, args: Record<string, unknown>): string {
  const candidate =
    typeof args.url === "string" ? args.url
    : typeof args.selector === "string" ? args.selector
    : typeof args.element === "string" ? args.element
    : typeof args.text === "string" ? args.text
    : typeof args.profileId === "string" ? args.profileId
    : typeof args.filename === "string" ? args.filename
    : "";
  const clipped = candidate.replace(/\s+/g, " ").trim().slice(0, 72);
  return clipped ? `${name}: ${clipped}` : name;
}

function formatWorkerPrompt(item: AgentBatchItem, taskPrompt: string, filesDir: string): string {
  const labelParts = [
    item.profileNo ? `#${item.profileNo}` : "",
    item.profileName ? item.profileName : "",
    `(id: ${item.profileId})`,
  ].filter(Boolean);
  return `You are a MlioNix parallel worker agent assigned to EXACTLY ONE browser profile: ${labelParts.join(" ")}.

Rules:
- Work ONLY on profileId "${item.profileId}". NEVER list, open, select, modify, or delete any other profile.
- Start by calling mlionix_browser_open with profileId "${item.profileId}" (without startupUrls), then act using browser_navigate, browser_snapshot, and the element refs.
- Do NOT call mlionix_browser_close yourself; the scheduler handles closing or keeping the window open when you finish.
- Files you upload/download must stay inside ${filesDir}.
- If you encounter a CAPTCHA, 2FA/OTP challenge, SMS verification, expired login requiring manual credentials, or any step that requires human intervention, STOP immediately and reply starting with EXACTLY:
  NEEDS_HUMAN: <short concise reason in Chinese>
- When the task succeeds, reply with a concise 1-2 line summary of the outcome (result first).

Assigned task:
${taskPrompt}`;
}

function compactWorkerMessages(messages: AgentMessage[]): void {
  let size = 0;
  for (const m of messages) size += JSON.stringify(m).length;
  if (size <= WORKER_COMPACT_ABOVE_CHARS) return;
  let seenTools = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role !== "tool") continue;
    seenTools++;
    if (seenTools > 2) {
      m.content = "[Older tool output removed to save space.]";
    }
  }
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(timer);
      resolve();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

interface InternalBatch {
  run: AgentBatchRun;
  controller: AbortController;
  paused: boolean;
  resumeWaiters: Array<() => void>;
  activePromise: Promise<AgentBatchRun> | null;
  queueIndices: number[];
  emitPending: boolean;
  lastEmitAt: number;
  emitTimer?: ReturnType<typeof setTimeout>;
  parentCleanup?: () => void;
}

export class AgentSwarmScheduler {
  private readonly batches = new Map<string, InternalBatch>();
  private launchGate: Promise<void> = Promise.resolve();
  private lastLaunchAt = 0;
  private readonly staggerLaunchMs: number;
  private readonly rateLimitBaseDelayMs: number;

  constructor(private readonly options: AgentSwarmSchedulerOptions) {
    this.staggerLaunchMs = Math.max(0, options.staggerLaunchMs ?? 350);
    this.rateLimitBaseDelayMs = Math.max(50, options.rateLimitBaseDelayMs ?? 1000);
  }

  get(batchId: string): AgentBatchRun | undefined {
    const b = this.batches.get(batchId);
    return b ? structuredClone(b.run) : undefined;
  }

  async dispatch(params: AgentBatchDispatchParams): Promise<AgentBatchRun> {
    const seen = new Set<string>();
    const uniqueProfiles: AgentBatchTargetProfile[] = [];
    for (const p of params.profiles) {
      const id = String(p?.id ?? "").trim();
      if (!id || seen.has(id)) continue;
      seen.add(id);
      uniqueProfiles.push({
        id,
        ...(p.no ? { no: String(p.no) } : {}),
        ...(p.name ? { name: String(p.name) } : {}),
      });
    }
    if (uniqueProfiles.length === 0) {
      throw new Error("At least one valid profileId is required for batch dispatch.");
    }

    const now = new Date().toISOString();
    const maxRetries = Math.min(3, Math.max(0, Math.round(params.maxRetries ?? DEFAULT_MAX_RETRIES)));
    const maxStepsPerWorker = Math.min(60, Math.max(5, Math.round(params.maxStepsPerWorker ?? DEFAULT_MAX_STEPS_PER_WORKER)));
    const concurrency = parseMaxConcurrency(params.concurrency);

    const run: AgentBatchRun = {
      id: `batch_${randomBytes(6).toString("hex")}`,
      conversationId: params.conversationId,
      ...(params.toolCallId ? { toolCallId: params.toolCallId } : {}),
      taskPrompt: params.taskPrompt.trim(),
      concurrency,
      keepOpenAfterDone: Boolean(params.keepOpenAfterDone),
      maxRetries,
      maxStepsPerWorker,
      status: "running",
      createdAt: now,
      updatedAt: now,
      items: uniqueProfiles.map((p) => ({
        profileId: p.id,
        ...(p.no ? { profileNo: p.no } : {}),
        ...(p.name ? { profileName: p.name } : {}),
        status: "queued",
        attempt: 0,
        maxAttempts: maxRetries + 1,
        steps: [],
      })),
    };

    const controller = new AbortController();
    const internal: InternalBatch = {
      run,
      controller,
      paused: false,
      resumeWaiters: [],
      activePromise: null,
      queueIndices: run.items.map((_, idx) => idx),
      emitPending: false,
      lastEmitAt: 0,
    };

    if (params.parentSignal) {
      if (params.parentSignal.aborted) {
        controller.abort();
      } else {
        const onParentAbort = () => this.cancel(run.id);
        params.parentSignal.addEventListener("abort", onParentAbort, { once: true });
        internal.parentCleanup = () => params.parentSignal?.removeEventListener("abort", onParentAbort);
      }
    }

    this.batches.set(run.id, internal);
    this.emit(internal, true);

    return this.runPool(internal);
  }

  pause(batchId: string): AgentBatchRun | undefined {
    const internal = this.batches.get(batchId);
    if (!internal) return undefined;
    if (internal.run.status === "running") {
      internal.paused = true;
      internal.run.status = "paused";
      internal.run.updatedAt = new Date().toISOString();
      this.emit(internal, true);
    }
    return structuredClone(internal.run);
  }

  resume(batchId: string): AgentBatchRun | undefined {
    const internal = this.batches.get(batchId);
    if (!internal) return undefined;
    if (internal.paused && internal.run.status === "paused") {
      internal.paused = false;
      internal.run.status = "running";
      internal.run.updatedAt = new Date().toISOString();
      const waiters = internal.resumeWaiters.splice(0);
      for (const wake of waiters) wake();
      this.emit(internal, true);
    }
    return structuredClone(internal.run);
  }

  cancel(batchId: string): AgentBatchRun | undefined {
    const internal = this.batches.get(batchId);
    if (!internal) return undefined;
    if (internal.run.status === "completed" || internal.run.status === "cancelled") {
      return structuredClone(internal.run);
    }
    internal.paused = false;
    internal.controller.abort();
    const waiters = internal.resumeWaiters.splice(0);
    for (const wake of waiters) wake();
    const now = new Date().toISOString();
    for (const item of internal.run.items) {
      if (item.status === "queued") {
        item.status = "cancelled";
        item.finishedAt = now;
        item.currentStep = undefined;
      }
    }
    internal.run.status = "cancelled";
    internal.run.updatedAt = now;
    internal.run.finishedAt = now;
    this.emit(internal, true);
    return structuredClone(internal.run);
  }

  retryFailed(batchId: string): AgentBatchRun | undefined {
    const internal = this.batches.get(batchId);
    if (!internal) return undefined;
    if (internal.run.status === "running" || internal.run.status === "paused") {
      return structuredClone(internal.run);
    }
    const retryIndices: number[] = [];
    for (let i = 0; i < internal.run.items.length; i++) {
      const item = internal.run.items[i]!;
      if (item.status === "failed" || item.status === "cancelled") {
        item.status = "queued";
        item.attempt = 0;
        item.error = undefined;
        item.summary = undefined;
        item.currentStep = undefined;
        item.startedAt = undefined;
        item.finishedAt = undefined;
        item.durationMs = undefined;
        item.steps = [];
        retryIndices.push(i);
      }
    }
    if (retryIndices.length === 0) {
      return structuredClone(internal.run);
    }
    internal.controller = new AbortController();
    internal.paused = false;
    internal.queueIndices = retryIndices;
    internal.run.status = "running";
    internal.run.finishedAt = undefined;
    internal.run.updatedAt = new Date().toISOString();
    this.emit(internal, true);
    void this.runPool(internal).catch((err) => {
      this.options.log?.(`batch retry failed (${batchId}): ${err instanceof Error ? err.message : String(err)}`);
    });
    return structuredClone(internal.run);
  }

  cancelByConversation(conversationId: string): void {
    for (const internal of this.batches.values()) {
      if (internal.run.conversationId === conversationId && (internal.run.status === "running" || internal.run.status === "paused")) {
        this.cancel(internal.run.id);
      }
    }
  }

  async shutdown(): Promise<void> {
    const waiting: Promise<AgentBatchRun>[] = [];
    for (const internal of this.batches.values()) {
      if (internal.run.status === "running" || internal.run.status === "paused") {
        this.cancel(internal.run.id);
      }
      if (internal.activePromise) waiting.push(internal.activePromise);
    }
    await Promise.allSettled(waiting);
    for (const internal of this.batches.values()) {
      if (internal.emitTimer) clearTimeout(internal.emitTimer);
      internal.parentCleanup?.();
    }
  }

  /** Registers an already-persisted batch (e.g. loaded from disk) so UI retry/inspect works if needed. */
  hydrateBatch(run: AgentBatchRun): void {
    if (this.batches.has(run.id)) return;
    const cloned = structuredClone(run);
    const internal: InternalBatch = {
      run: cloned,
      controller: new AbortController(),
      paused: false,
      resumeWaiters: [],
      activePromise: null,
      queueIndices: [],
      emitPending: false,
      lastEmitAt: 0,
    };
    this.batches.set(cloned.id, internal);
  }

  private emit(internal: InternalBatch, immediate = false): void {
    const flush = () => {
      internal.emitPending = false;
      internal.lastEmitAt = Date.now();
      if (internal.emitTimer) {
        clearTimeout(internal.emitTimer);
        internal.emitTimer = undefined;
      }
      internal.run.updatedAt = new Date().toISOString();
      try {
        this.options.onBatchUpdate(structuredClone(internal.run));
      } catch (err) {
        this.options.log?.(`batch update listener error: ${err instanceof Error ? err.message : String(err)}`);
      }
    };
    if (immediate) {
      flush();
      return;
    }
    const elapsed = Date.now() - internal.lastEmitAt;
    if (elapsed >= 120) {
      flush();
    } else if (!internal.emitTimer) {
      internal.emitPending = true;
      internal.emitTimer = setTimeout(flush, Math.max(20, 120 - elapsed));
      if (typeof internal.emitTimer === "object" && "unref" in internal.emitTimer) {
        internal.emitTimer.unref();
      }
    }
  }

  private async waitIfPaused(internal: InternalBatch): Promise<void> {
    while (internal.paused && !internal.controller.signal.aborted) {
      await new Promise<void>((resolve) => {
        internal.resumeWaiters.push(resolve);
      });
    }
  }

  private async acquireStaggeredLaunch(signal: AbortSignal): Promise<void> {
    if (this.staggerLaunchMs <= 0) return;
    const run = async () => {
      const wait = this.staggerLaunchMs - (Date.now() - this.lastLaunchAt);
      if (wait > 0) await sleep(wait, signal);
      this.lastLaunchAt = Date.now();
    };
    const next = this.launchGate.then(run, run);
    this.launchGate = next.catch(() => {});
    await next;
  }

  private runPool(internal: InternalBatch): Promise<AgentBatchRun> {
    const promise = (async () => {
      const { run, controller } = internal;
      const slotCount = Math.min(Math.max(1, run.concurrency), Math.max(1, internal.queueIndices.length));
      const chat = this.options.createWorkerChat();
      const filesDir = this.options.getFilesDir();

      const workerSlot = async () => {
        let session: AgentToolSession | null = null;
        try {
          while (!controller.signal.aborted) {
            await this.waitIfPaused(internal);
            if (controller.signal.aborted) break;
            const itemIndex = internal.queueIndices.shift();
            if (itemIndex === undefined) break;
            const item = run.items[itemIndex];
            if (!item) continue;

            if (!session || session.exited) {
              session?.close();
              session = this.options.openTools(filesDir);
            }
            await this.executeItemWithRetries(internal, item, session, chat, filesDir, controller.signal);
          }
        } finally {
          session?.close();
        }
      };

      const slots = Array.from({ length: slotCount }, () => workerSlot());
      await Promise.allSettled(slots);

      const now = new Date().toISOString();
      if (controller.signal.aborted) {
        for (const item of run.items) {
          if (item.status === "queued" || item.status === "running") {
            item.status = "cancelled";
            item.finishedAt = now;
            item.currentStep = undefined;
          }
        }
        run.status = "cancelled";
      } else {
        run.status = "completed";
      }
      run.finishedAt = now;
      run.updatedAt = now;
      internal.parentCleanup?.();
      internal.parentCleanup = undefined;
      internal.activePromise = null;
      this.emit(internal, true);
      return structuredClone(run);
    })();

    internal.activePromise = promise;
    return promise;
  }

  private async executeItemWithRetries(
    internal: InternalBatch,
    item: AgentBatchItem,
    session: AgentToolSession,
    chat: AgentChat,
    filesDir: string,
    signal: AbortSignal,
  ): Promise<void> {
    const startMs = Date.now();
    item.startedAt = new Date(startMs).toISOString();
    item.finishedAt = undefined;
    item.error = undefined;
    item.summary = undefined;
    const attemptState = { alreadyOpen: false };

    while (item.attempt < item.maxAttempts) {
      if (signal.aborted) {
        item.status = "cancelled";
        item.currentStep = undefined;
        item.finishedAt = new Date().toISOString();
        item.durationMs = Math.max(0, Date.now() - startMs);
        this.emit(internal, true);
        return;
      }

      item.attempt++;
      item.status = "running";
      item.currentStep = item.attempt > 1 ? `第 ${item.attempt} 次重试中…` : "正在启动…";
      this.emit(internal, true);

      try {
        const outcome = await this.runSingleAttempt(internal, item, session, chat, filesDir, signal, attemptState);
        item.currentStep = undefined;
        item.finishedAt = new Date().toISOString();
        item.durationMs = Math.max(0, Date.now() - startMs);

        if (signal.aborted) {
          item.status = "cancelled";
          if (!internal.run.keepOpenAfterDone && !attemptState.alreadyOpen) {
            await this.tryCloseBrowser(session, item.profileId);
          }
          this.emit(internal, true);
          return;
        }

        if (outcome.needsHuman) {
          item.status = "needs_human";
          item.summary = outcome.text;
          // Intentionally keep the browser open so the user can inspect / take over directly.
          this.emit(internal, true);
          return;
        }

        item.status = "succeeded";
        item.summary = outcome.text;
        if (!internal.run.keepOpenAfterDone && !attemptState.alreadyOpen) {
          await this.tryCloseBrowser(session, item.profileId);
        }
        this.emit(internal, true);
        return;
      } catch (err) {
        if (signal.aborted) {
          item.status = "cancelled";
          item.currentStep = undefined;
          item.finishedAt = new Date().toISOString();
          item.durationMs = Math.max(0, Date.now() - startMs);
          if (!internal.run.keepOpenAfterDone && !attemptState.alreadyOpen) {
            await this.tryCloseBrowser(session, item.profileId);
          }
          this.emit(internal, true);
          return;
        }
        const msg = err instanceof Error ? err.message : String(err);
        if (item.attempt < item.maxAttempts) {
          item.currentStep = `失败，准备重试（${msg.slice(0, 60)}）`;
          if (!internal.run.keepOpenAfterDone && !attemptState.alreadyOpen) {
            await this.tryCloseBrowser(session, item.profileId);
          }
          this.emit(internal, true);
          await sleep(400, signal);
          continue;
        }
        item.status = "failed";
        item.error = msg;
        item.currentStep = undefined;
        item.finishedAt = new Date().toISOString();
        item.durationMs = Math.max(0, Date.now() - startMs);
        if (!internal.run.keepOpenAfterDone && !attemptState.alreadyOpen) {
          await this.tryCloseBrowser(session, item.profileId);
        }
        this.emit(internal, true);
        return;
      }
    }
  }

  private async runSingleAttempt(
    internal: InternalBatch,
    item: AgentBatchItem,
    session: AgentToolSession,
    chat: AgentChat,
    filesDir: string,
    signal: AbortSignal,
    attemptState: { alreadyOpen: boolean },
  ): Promise<{ needsHuman: boolean; text: string }> {
    const listedTools: AgentTool[] = (await session.listTools()).filter(
      (tool) => !WORKER_HIDDEN_TOOLS.has(tool.name),
    );
    const workerSystemPrompt = formatWorkerPrompt(item, internal.run.taskPrompt, filesDir);
    const messages: AgentMessage[] = [
      { role: "user", content: `Execute the assigned task on profileId "${item.profileId}".` },
    ];

    for (let step = 0; step < internal.run.maxStepsPerWorker; step++) {
      if (signal.aborted) {
        return { needsHuman: false, text: "已中止" };
      }
      compactWorkerMessages(messages);
      const result = await this.callChatWithRateLimitRetry(chat, {
        messages: [{ role: "system", content: workerSystemPrompt }, ...messages],
        tools: listedTools.map((tool) => ({
          type: "function",
          function: {
            name: tool.name,
            description: tool.description ?? "",
            parameters: tool.inputSchema ?? { type: "object", properties: {} },
          },
        })),
      }, signal);

      const calls = result.message.tool_calls?.filter((call) => call?.function?.name) ?? [];
      messages.push({
        role: "assistant",
        content: result.message.content ?? null,
        ...(calls.length
          ? {
              tool_calls: calls.map((call) => ({
                id: call.id,
                type: "function" as const,
                function: { name: call.function.name, arguments: call.function.arguments ?? "{}" },
              })),
            }
          : {}),
      });

      if (!calls.length) {
        const reply = String(result.message.content ?? "").trim();
        const needsHumanMatch = reply.match(/^NEEDS_HUMAN\s*[:：]\s*([\s\S]*)$/i);
        if (needsHumanMatch) {
          return { needsHuman: true, text: needsHumanMatch[1]!.trim() || "需要人工处理" };
        }
        return { needsHuman: false, text: reply || "已完成" };
      }

      for (const call of calls) {
        if (signal.aborted) {
          return { needsHuman: false, text: "已中止" };
        }
        let args: Record<string, unknown> = {};
        let argParseError = false;
        try {
          const parsed = JSON.parse(call.function.arguments || "{}");
          if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
            args = parsed as Record<string, unknown>;
          } else {
            argParseError = true;
          }
        } catch {
          argParseError = true;
        }

        const toolName = call.function.name;
        const summary = summarizeToolArgs(toolName, args);
        item.currentStep = summary;
        this.emit(internal);

        const toolStart = Date.now();
        let output: string;
        let ok = true;

        if (argParseError) {
          ok = false;
          output = "Error: invalid JSON arguments.";
        } else if (WORKER_HIDDEN_TOOLS.has(toolName)) {
          ok = false;
          output = `Error: tool "${toolName}" is not permitted inside a parallel worker.`;
        } else {
          const deniedReason = this.options.isToolDeniedInWorker?.(internal.run.conversationId, toolName) ?? null;
          if (deniedReason) {
            ok = false;
            output = `Error: high-risk tool "${toolName}" is blocked in autonomous parallel workers (${deniedReason}).`;
          } else {
            try {
              if (toolName === "mlionix_browser_open") {
                await this.acquireStaggeredLaunch(signal);
                if (signal.aborted) return { needsHuman: false, text: "已中止" };
                const bg = this.options.getBackgroundSession();
                output = await session.callTool(toolName, {
                  ...args,
                  profileId: item.profileId,
                  background: bg,
                });
                try {
                  const parsed = JSON.parse(output) as { alreadyOpen?: unknown } | null;
                  if (parsed && parsed.alreadyOpen === true) {
                    attemptState.alreadyOpen = true;
                  }
                } catch {
                  // non-JSON tool output
                }
              } else if (toolName === "mlionix_browser_select") {
                output = await session.callTool(toolName, { ...args, profileId: item.profileId });
              } else {
                output = await session.callTool(toolName, args);
              }
              if (output.startsWith("Tool error:")) ok = false;
              if (output.length > WORKER_TOOL_RESULT_MAX_CHARS) {
                output = `${output.slice(0, WORKER_TOOL_RESULT_MAX_CHARS)}\n[Output cut at ${WORKER_TOOL_RESULT_MAX_CHARS} characters.]`;
              }
            } catch (err) {
              ok = false;
              output = `Error: ${err instanceof Error ? err.message : String(err)}`;
            }
          }
        }

        const durationMs = Math.max(0, Date.now() - toolStart);
        item.steps.push({
          tool: toolName,
          summary,
          ok,
          durationMs,
          at: new Date().toISOString(),
        });
        if (item.steps.length > MAX_STEPS_PER_ITEM) {
          item.steps.splice(0, item.steps.length - MAX_STEPS_PER_ITEM);
        }
        messages.push({ role: "tool", tool_call_id: call.id, content: output });
        this.emit(internal);
      }
    }

    throw new Error(`达到单 Worker 最大步数上限（${internal.run.maxStepsPerWorker} 步）`);
  }

  private async callChatWithRateLimitRetry(
    chat: AgentChat,
    req: Parameters<AgentChat>[0],
    signal: AbortSignal,
  ): ReturnType<AgentChat> {
    const maxRateLimitRetries = 3;
    for (let attempt = 0; ; attempt++) {
      try {
        return await chat(req, signal);
      } catch (err) {
        if (signal.aborted || attempt >= maxRateLimitRetries || !isRateLimitError(err)) {
          throw err;
        }
        const delay = this.rateLimitBaseDelayMs * Math.pow(2, attempt);
        this.options.log?.(`worker hit rate limit (429), retrying in ${delay}ms (attempt ${attempt + 1}/${maxRateLimitRetries})`);
        await sleep(delay, signal);
      }
    }
  }

  private async tryCloseBrowser(session: AgentToolSession, profileId: string): Promise<void> {
    try {
      await session.callTool("mlionix_browser_close", { profileId });
    } catch {
      // Best-effort cleanup; browser may already be closed.
    }
  }
}
