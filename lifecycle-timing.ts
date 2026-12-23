import { appendFile, mkdir, rename, stat } from "node:fs/promises";
import { join } from "node:path";
import { resolveErrorLogDir } from "./error-log.ts";

const DEFAULT_MAX_LOG_BYTES = 5 * 1024 * 1024;
const DEFAULT_RING_LIMIT = 500;
const TIMING_LOG_FILENAME = "lifecycle-timing.jsonl";
const TIMING_LOG_BACKUP_FILENAME = "lifecycle-timing.1.jsonl";

export type LifecycleOp = "start" | "stop";

export interface LifecycleTimingEvent {
  ts: string;
  profileId: string;
  op: LifecycleOp;
  phase: string;
  elapsedMs: number;
  ok: boolean;
  errorCode?: string;
}

export interface LifecyclePhaseSummary {
  phase: string;
  count: number;
  okCount: number;
  errorCount: number;
  p50Ms: number;
  p90Ms: number;
  maxMs: number;
}

export interface LifecycleTimingRecorderOptions {
  /** Override log directory (defaults to resolveErrorLogDir()). */
  logDir?: string;
  /** When false, keeps in-memory ring buffer without touching disk. */
  enabled?: boolean;
  /** Rotate JSONL log file once it reaches this many bytes (default 5MB). */
  maxBytes?: number;
  /** Maximum number of recent events retained in memory (default 500). */
  ringLimit?: number;
}

/**
 * Bounded FIFO async semaphore used by Launcher to cap concurrent starts and stops
 * without introducing unbounded CPU/IO spikes or deadlocking single-profile coalescing.
 */
export class AsyncSemaphore {
  readonly maxConcurrent: number;
  private active = 0;
  private readonly waiters: Array<() => void> = [];

  constructor(maxConcurrent: number) {
    const normalized = Number.isFinite(maxConcurrent) ? Math.floor(maxConcurrent) : 1;
    this.maxConcurrent = Math.min(8, Math.max(1, normalized));
  }

  get activeCount(): number {
    return this.active;
  }

  get pendingCount(): number {
    return this.waiters.length;
  }

  async acquire(): Promise<void> {
    if (this.active < this.maxConcurrent) {
      this.active++;
      return;
    }
    await new Promise<void>((resolve) => {
      this.waiters.push(resolve);
    });
    this.active++;
  }

  release(): void {
    if (this.active > 0) this.active--;
    const next = this.waiters.shift();
    if (next) next();
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    await this.acquire();
    try {
      return await fn();
    } finally {
      this.release();
    }
  }
}

function sanitizeErrorCode(code: string | undefined): string | undefined {
  if (!code) return undefined;
  const cleaned = code
    .replace(/[\r\n\t]+/g, " ")
    .replace(/Bearer\s+\S+/gi, "[REDACTED]")
    .replace(/https?:\/\/\S+/gi, "[URL]")
    .trim();
  if (!cleaned) return undefined;
  return cleaned.length > 64 ? cleaned.slice(0, 64) : cleaned;
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p) - 1));
  return sorted[idx]!;
}

/**
 * Non-blocking structured lifecycle timing recorder.
 * Records start/stop phase durations into an in-memory ring buffer and asynchronously
 * appends sanitized JSONL lines to logs/lifecycle-timing.jsonl with 5MB rotation.
 */
export class LifecycleTimingRecorder {
  private readonly logDirOverride?: string;
  private readonly enabled: boolean;
  private readonly maxBytes: number;
  private readonly ringLimit: number;
  private readonly ring: LifecycleTimingEvent[] = [];
  private writeQueue: Promise<void> = Promise.resolve();
  private dirEnsured = false;

  constructor(options: LifecycleTimingRecorderOptions = {}) {
    this.logDirOverride = options.logDir;
    this.enabled = options.enabled ?? true;
    this.maxBytes = Math.max(1024, options.maxBytes ?? DEFAULT_MAX_LOG_BYTES);
    this.ringLimit = Math.max(10, options.ringLimit ?? DEFAULT_RING_LIMIT);
  }

  record(input: Omit<LifecycleTimingEvent, "ts"> & { ts?: string }): void {
    const event: LifecycleTimingEvent = {
      ts: input.ts ?? new Date().toISOString(),
      profileId: input.profileId,
      op: input.op,
      phase: input.phase,
      elapsedMs: Math.max(0, Math.round(input.elapsedMs)),
      ok: input.ok,
      ...(input.errorCode ? { errorCode: sanitizeErrorCode(input.errorCode) } : {}),
    };

    this.ring.push(event);
    if (this.ring.length > this.ringLimit) {
      this.ring.splice(0, this.ring.length - this.ringLimit);
    }

    if (!this.enabled) return;

    const line = `${JSON.stringify(event)}\n`;
    this.writeQueue = this.writeQueue
      .then(() => this.appendLine(line))
      .catch(() => {
        // Timing telemetry must never affect browser lifecycle stability.
      });
  }

  summarize(op?: LifecycleOp, limit = 200): LifecyclePhaseSummary[] {
    const filtered = op ? this.ring.filter((e) => e.op === op) : this.ring;
    const recent = limit > 0 && filtered.length > limit ? filtered.slice(-limit) : filtered;
    const byPhase = new Map<string, LifecycleTimingEvent[]>();
    for (const ev of recent) {
      let list = byPhase.get(ev.phase);
      if (!list) {
        list = [];
        byPhase.set(ev.phase, list);
      }
      list.push(ev);
    }

    const out: LifecyclePhaseSummary[] = [];
    for (const [phase, items] of byPhase.entries()) {
      const sorted = items.map((i) => i.elapsedMs).sort((a, b) => a - b);
      let okCount = 0;
      for (const i of items) {
        if (i.ok) okCount++;
      }
      out.push({
        phase,
        count: items.length,
        okCount,
        errorCount: items.length - okCount,
        p50Ms: percentile(sorted, 0.5),
        p90Ms: percentile(sorted, 0.9),
        maxMs: sorted[sorted.length - 1] ?? 0,
      });
    }
    return out;
  }

  recentEvents(op?: LifecycleOp, limit = 100): LifecycleTimingEvent[] {
    const filtered = op ? this.ring.filter((e) => e.op === op) : this.ring;
    return limit > 0 && filtered.length > limit ? filtered.slice(-limit) : [...filtered];
  }

  async flush(): Promise<void> {
    await this.writeQueue;
  }

  private async appendLine(line: string): Promise<void> {
    const dir = this.logDirOverride ?? resolveErrorLogDir();
    if (!this.dirEnsured) {
      await mkdir(dir, { recursive: true });
      this.dirEnsured = true;
    }
    const target = join(dir, TIMING_LOG_FILENAME);
    try {
      const st = await stat(target);
      if (st.size >= this.maxBytes) {
        const backup = join(dir, TIMING_LOG_BACKUP_FILENAME);
        await rename(target, backup).catch(() => {});
      }
    } catch {
      // File does not exist yet.
    }
    await appendFile(target, line, "utf8");
  }
}
