import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmSync, rmdirSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";
import type { Launcher, EphemeralLaunchHandle } from "./launcher.ts";
import type {
  EphemeralCleanupReceipt,
  EphemeralSessionRecord,
  ProfileStore,
} from "./store.ts";
import { TempSecretBroker } from "./temp-secret-broker.ts";
import type { CookieRecord, ProxySpec } from "./types.ts";

export interface EphemeralCreateInput {
  name?: string;
  taskId?: string;
  engine?: "chromium" | "firefox";
  ttlSeconds?: number;
  deleteOnStop?: boolean;
  /** Either saved proxy ID, explicit proxy spec, or attached burn proxy secret ID. */
  savedProxyId?: string;
  proxy?: ProxySpec | null;
  proxySecretId?: string;
  cookieSecretIds?: string[];
  autoStart?: boolean;
  headless?: boolean;
  launchArgs?: string[];
  actor?: string;
  requestId?: string;
  idempotencyKey?: string;
}

export class EphemeralManagerError extends Error {
  constructor(
    public readonly errorClass:
      | "INVALID_ARGUMENT"
      | "NOT_FOUND"
      | "CONFLICT_LOCKED"
      | "CLEANUP_IN_PROGRESS"
      | "INTERNAL_ERROR",
    message: string,
    public readonly httpStatus = 400,
  ) {
    super(message);
    this.name = "EphemeralManagerError";
  }
}

const MAX_CLEANUP_RETRIES = 5;
const SAFE_SESSION_ID_RE = /^sess_[a-zA-Z0-9_-]{8,64}$/;
const EPHEMERAL_SUBDIRS = [
  "downloads",
  "screenshots",
  "upload_staging",
  "traces",
  "crash_dumps",
  "logs",
  "browser_user_data",
] as const;

const SUBDIR_DISK_NAME: Record<(typeof EPHEMERAL_SUBDIRS)[number], string> = {
  downloads: "downloads",
  screenshots: "screenshots",
  upload_staging: "upload-staging",
  traces: "traces",
  crash_dumps: "crash-dumps",
  logs: "logs",
  browser_user_data: "browser-user-data",
};

/**
 * Manages short-lived isolated browser containers (`ephemeral_sessions`),
 * directory lifecycle, `ResidualScanner`, `CleanupReceipt`, and `Janitor` orphan/TTL recovery.
 * Never creates or mutates rows in `profiles` or `launches`.
 */
export class EphemeralManager {
  readonly rootDir: string;
  private readonly runningHandles = new Map<string, EphemeralLaunchHandle>();
  private readonly cleanupInFlight = new Map<string, Promise<EphemeralCleanupReceipt>>();
  private readonly idempotencyCache = new Map<string, { createdAt: number; value: EphemeralSessionRecord }>();
  private janitorTimer: ReturnType<typeof setInterval> | null = null;
  private readonly sweepIntervalMs: number;
  private readonly log: (msg: string) => void;
  private readonly removeDirFn: (dir: string) => void;
  private readonly store: ProfileStore;
  private readonly launcher: Launcher;
  private readonly secretBroker: TempSecretBroker;

  constructor(opts: {
    store: ProfileStore;
    launcher: Launcher;
    secretBroker: TempSecretBroker;
    rootDir?: string;
    sweepIntervalMs?: number;
    log?: (msg: string) => void;
    removeDirFn?: (dir: string) => void;
  }) {
    this.store = opts.store;
    this.launcher = opts.launcher;
    this.secretBroker = opts.secretBroker;
    const rawRoot = resolve(opts.rootDir ?? join(dirname(opts.launcher.getDataRoot()), "ephemeral"));
    mkdirSync(rawRoot, { recursive: true });
    this.rootDir = realpathSync(rawRoot);
    if (lstatSync(this.rootDir).isSymbolicLink()) {
      throw new EphemeralManagerError("INVALID_ARGUMENT", "Ephemeral root directory cannot be a symbolic link", 400);
    }
    this.sweepIntervalMs = opts.sweepIntervalMs ?? 15_000;
    this.log = opts.log ?? ((m) => console.log(`[mlionix-ephemeral] ${m}`));
    this.removeDirFn = opts.removeDirFn ?? ((dir) => rmSync(dir, { recursive: true, force: true }));
  }

  /** Enforce strict CSPRNG-derived session path inside `this.rootDir` (blocks traversal & symlinks/junctions). */
  resolveSessionDir(sessionId: string): string {
    if (!SAFE_SESSION_ID_RE.test(sessionId)) {
      throw new EphemeralManagerError("INVALID_ARGUMENT", `Invalid ephemeral session id: ${sessionId}`, 400);
    }
    const resolved = resolve(join(this.rootDir, sessionId));
    const prefix = this.rootDir.endsWith(sep) ? this.rootDir : this.rootDir + sep;
    if (resolved === this.rootDir || !resolved.startsWith(prefix)) {
      throw new EphemeralManagerError("INVALID_ARGUMENT", `Ephemeral path escapes root for ${sessionId}`, 400);
    }
    if (existsSync(resolved)) {
      if (lstatSync(resolved).isSymbolicLink() || realpathSync(resolved) !== resolved) {
        throw new EphemeralManagerError("INVALID_ARGUMENT", `Symbolic link or junction detected on session directory for ${sessionId}`, 400);
      }
    }
    return resolved;
  }

  private stripReparseLinksInside(dir: string): void {
    if (!existsSync(dir)) return;
    const st = lstatSync(dir);
    if (st.isSymbolicLink()) {
      try { unlinkSync(dir); } catch { try { rmdirSync(dir); } catch {} }
      return;
    }
    if (!st.isDirectory()) return;
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const childPath = join(dir, entry.name);
      let childSt: ReturnType<typeof lstatSync>;
      try {
        childSt = lstatSync(childPath);
      } catch {
        continue;
      }
      if (childSt.isSymbolicLink()) {
        try { unlinkSync(childPath); } catch { try { rmdirSync(childPath); } catch {} }
        continue;
      }
      if (childSt.isDirectory()) {
        // Windows junctions report isDirectory() via lstat; verify realpath stays inside parent dir.
        let canonical = childPath;
        try { canonical = realpathSync(childPath); } catch {}
        if (canonical !== childPath && !canonical.startsWith(this.rootDir + sep)) {
          try { rmdirSync(childPath); } catch { try { unlinkSync(childPath); } catch {} }
          continue;
        }
        this.stripReparseLinksInside(childPath);
      }
    }
  }

  startJanitor(): void {
    if (this.janitorTimer) return;
    this.janitorTimer = setInterval(() => {
      void this.runPeriodicSweep().catch(() => {});
    }, this.sweepIntervalMs);
    this.janitorTimer.unref?.();
  }

  stopJanitor(): void {
    if (!this.janitorTimer) return;
    clearInterval(this.janitorTimer);
    this.janitorTimer = null;
  }

  listSessions(): EphemeralSessionRecord[] {
    return this.store.listEphemeralSessions();
  }

  getSession(sessionId: string): EphemeralSessionRecord | null {
    return this.store.getEphemeralSession(sessionId);
  }

  getCleanupReceipt(sessionId: string): EphemeralCleanupReceipt | null {
    return this.store.getEphemeralCleanupReceiptBySession(sessionId);
  }

  async createSession(input: EphemeralCreateInput = {}): Promise<EphemeralSessionRecord> {
    const idemKey = input.idempotencyKey?.trim() ?? "";
    if (idemKey) {
      const hit = this.idempotencyCache.get(idemKey);
      if (hit && Date.now() - hit.createdAt < 10 * 60_000) {
        return hit.value;
      }
    }

    const now = Date.now();
    const idBody = randomUUID().replace(/-/g, "").slice(0, 14);
    const sessionId = `sess_${idBody}`;
    const profileId = `ephemeral_${idBody}`;
    const ttlRaw = typeof input.ttlSeconds === "number" && Number.isFinite(input.ttlSeconds)
      ? Math.floor(input.ttlSeconds)
      : 1800;
    const ttlSeconds = Math.max(30, Math.min(86_400, ttlRaw));
    const expiresAt = now + ttlSeconds * 1000;
    const deleteOnStop = input.deleteOnStop !== false;
    const engine = input.engine === "firefox" ? "firefox" : "chromium";
    const name = input.name?.trim() || `短期环境 #${idBody.slice(0, 4).toUpperCase()}`;

    const sessionDir = this.resolveSessionDir(sessionId);
    for (const key of EPHEMERAL_SUBDIRS) {
      mkdirSync(join(sessionDir, SUBDIR_DISK_NAME[key]), { recursive: true });
    }

    // Resolve optional proxy WITHOUT persisting password anywhere in SQLite or manifest.json.
    let resolvedProxy: ProxySpec | null = input.proxy ?? null;
    let proxySecretBurnedCount = 0;
    if (!resolvedProxy && input.savedProxyId?.trim()) {
      const saved = this.store.listSavedProxies().find((p) => p.id === input.savedProxyId?.trim());
      if (!saved) {
        throw new EphemeralManagerError("NOT_FOUND", `Saved proxy not found: ${input.savedProxyId}`, 404);
      }
      resolvedProxy = {
        type: saved.type,
        host: saved.host,
        port: saved.port,
        user: saved.user ?? "",
        pass: saved.pass ?? "",
      };
    } else if (!resolvedProxy && input.proxySecretId?.trim()) {
      const consumed = this.secretBroker.consumeSecret(input.proxySecretId.trim(), {
        actor: input.actor ?? "ui",
        requestId: input.requestId,
        targetKind: "ephemeral",
        targetId: sessionId,
      });
      if (consumed.type !== "proxy_credential" || !consumed.proxy) {
        throw new EphemeralManagerError("INVALID_ARGUMENT", `Secret ${input.proxySecretId} is not a proxy credential`, 400);
      }
      resolvedProxy = consumed.proxy;
      proxySecretBurnedCount = 1;
    }

    const proxyLabel = resolvedProxy ? `${resolvedProxy.type}://${resolvedProxy.host}:${resolvedProxy.port}` : "";
    const cookieSecretIds = (input.cookieSecretIds ?? []).map((id) => id.trim()).filter(Boolean);

    const record: EphemeralSessionRecord = {
      sessionId,
      profileId,
      name,
      taskId: input.taskId?.trim() ?? "",
      engine,
      backingType: "isolated_disk",
      storageRoot: sessionDir,
      status: "CREATING",
      deleteOnStop,
      ttlSeconds,
      createdAt: now,
      expiresAt,
      stoppedAt: 0,
      purgedAt: 0,
      pid: 0,
      debugPort: 0,
      proxyLabel,
      attachedSecretCount: proxySecretBurnedCount + cookieSecretIds.length,
      retryCount: 0,
      lastError: "",
      receiptId: "",
    };

    this.writeManifest(sessionDir, record);
    this.store.upsertEphemeralSession(record);
    this.store.appendTempEnvAuditEvent({
      eventId: `evt_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
      resourceKind: "ephemeral",
      resourceId: sessionId,
      action: "created",
      actor: input.actor ?? "ui",
      requestId: input.requestId ?? "",
      idempotencyKey: idemKey,
      result: "CREATING",
      detailCode: deleteOnStop ? "delete_on_stop" : "ttl_retain",
      receiptId: "",
      createdAt: now,
    });

    if (input.autoStart !== false) {
      try {
        const started = await this.startSession(sessionId, {
          proxyOverride: resolvedProxy,
          headless: input.headless,
          launchArgs: input.launchArgs,
          cookieSecretIds,
        });
        if (idemKey) this.cacheCreated(idemKey, started);
        return started;
      } catch (error) {
        // Roll back container directory cleanly on launch failure so no orphan remains.
        const errMsg = error instanceof Error ? error.message : String(error);
        await this.completeSession(sessionId, { reason: "launch_failed_rollback", lastError: errMsg }).catch(() => {});
        throw error;
      }
    }

    const stopped = this.store.updateEphemeralSession(sessionId, { status: "STOPPED" })!;
    this.writeManifest(sessionDir, stopped);
    if (idemKey) this.cacheCreated(idemKey, stopped);
    return stopped;
  }

  async startSession(
    sessionId: string,
    opts?: {
      proxyOverride?: ProxySpec | null;
      headless?: boolean;
      launchArgs?: string[];
      cookieSecretIds?: string[];
    },
  ): Promise<EphemeralSessionRecord> {
    const existing = this.store.getEphemeralSession(sessionId);
    if (!existing) {
      throw new EphemeralManagerError("NOT_FOUND", `Ephemeral session not found: ${sessionId}`, 404);
    }
    if (existing.status === "PURGED" || existing.status === "PURGING" || existing.status === "VERIFYING") {
      throw new EphemeralManagerError("CONFLICT_LOCKED", `Ephemeral session ${sessionId} is ${existing.status}`, 409);
    }
    if (existing.expiresAt <= Date.now()) {
      await this.completeSession(sessionId, { reason: "ttl_expired_before_start" });
      throw new EphemeralManagerError("CONFLICT_LOCKED", `Ephemeral session ${sessionId} has expired`, 410);
    }
    if (this.runningHandles.has(sessionId)) {
      return existing;
    }

    const sessionDir = this.resolveSessionDir(sessionId);
    for (const key of EPHEMERAL_SUBDIRS) {
      mkdirSync(join(sessionDir, SUBDIR_DISK_NAME[key]), { recursive: true });
    }

    const handle = await this.launcher.launchEphemeralInstance({
      sessionId,
      profileId: existing.profileId,
      name: existing.name,
      engine: existing.engine,
      userDataDir: join(sessionDir, "browser-user-data"),
      downloadsDir: join(sessionDir, "downloads"),
      crashDumpsDir: join(sessionDir, "crash-dumps"),
      proxy: opts?.proxyOverride ?? null,
      headless: opts?.headless,
      launchArgs: opts?.launchArgs,
    });
    this.runningHandles.set(sessionId, handle);

    const runningRecord = this.store.updateEphemeralSession(sessionId, {
      status: "RUNNING",
      pid: handle.pid,
      debugPort: handle.port,
      lastError: "",
    })!;
    this.writeManifest(sessionDir, runningRecord);

    // Optional initial cookie secret injection
    if (opts?.cookieSecretIds?.length) {
      for (const secretId of opts.cookieSecretIds) {
        await this.injectTempSecret(sessionId, secretId);
      }
    }

    void handle.exited.then(async () => {
      if (this.runningHandles.get(sessionId) === handle) {
        this.runningHandles.delete(sessionId);
      }
      this.secretBroker.onSessionClosed(sessionId);
      const latest = this.store.getEphemeralSession(sessionId);
      if (!latest) return;
      if (latest.status === "PURGED" || latest.status === "PURGING" || latest.status === "VERIFYING" || latest.status === "STOPPING" || latest.status === "STOP_REQUESTED") {
        return;
      }
      if (latest.deleteOnStop || latest.expiresAt <= Date.now()) {
        await this.completeSession(sessionId, { reason: latest.expiresAt <= Date.now() ? "ttl_expired" : "browser_closed" }).catch(() => {});
      } else {
        const stopped = this.store.updateEphemeralSession(sessionId, {
          status: "STOPPED",
          stoppedAt: Date.now(),
          pid: 0,
          debugPort: 0,
        });
        if (stopped) this.writeManifest(sessionDir, stopped);
      }
    });

    return runningRecord;
  }

  async injectTempSecret(sessionId: string, secretId: string, actor = "ui"): Promise<void> {
    const session = this.store.getEphemeralSession(sessionId);
    if (!session) {
      throw new EphemeralManagerError("NOT_FOUND", `Ephemeral session not found: ${sessionId}`, 404);
    }
    const handle = this.runningHandles.get(sessionId);
    if (!handle || session.status !== "RUNNING") {
      throw new EphemeralManagerError("CONFLICT_LOCKED", `Ephemeral session ${sessionId} is not running`, 409);
    }

    await this.secretBroker.consumeForInjection(
      secretId,
      { targetKind: "ephemeral", targetId: sessionId },
      async (consumed) => {
        if (consumed.type !== "cookie" || !consumed.cookies?.length) {
          throw new Error(`Only cookie secrets can be injected into a running session (got ${consumed.type})`);
        }
        await handle.injectCookies(consumed.cookies);
      },
      { actor },
    );

    this.store.updateEphemeralSession(sessionId, {
      attachedSecretCount: session.attachedSecretCount + 1,
    });
  }

  /**
   * Inject cookies from a TempSecret directly into a running Main profile via `Launcher`.
   * The browser keeps running normally while the TempSecretBroker destroys the source material according to policy.
   */
  async injectTempSecretIntoMainProfile(profileId: string, secretId: string, actor = "ui"): Promise<void> {
    await this.secretBroker.consumeForInjection(
      secretId,
      { targetKind: "main", targetId: profileId },
      async (consumed) => {
        if (consumed.type !== "cookie" || !consumed.cookies?.length) {
          throw new Error(`Only cookie secrets can be injected into a running profile (got ${consumed.type})`);
        }
        await this.launcher.injectCookiesToRunningProfile(profileId, consumed.cookies as CookieRecord[]);
      },
      { actor },
    );
  }

  /**
   * Complete and purge an ephemeral session + verify zero residue + persist sanitized `CleanupReceipt`.
   * Idempotent and serialized per `sessionId`. Never reports PURGED when files/locks remain!
   */
  async completeSession(
    sessionId: string,
    opts?: { reason?: string; idempotencyKey?: string; actor?: string; requestId?: string; lastError?: string },
  ): Promise<EphemeralCleanupReceipt> {
    const existingFlight = this.cleanupInFlight.get(sessionId);
    if (existingFlight) return existingFlight;

    const existing = this.store.getEphemeralSession(sessionId);
    if (!existing) {
      throw new EphemeralManagerError("NOT_FOUND", `Ephemeral session not found: ${sessionId}`, 404);
    }
    if (existing.status === "PURGED") {
      const existingReceipt = this.store.getEphemeralCleanupReceiptBySession(sessionId);
      if (existingReceipt) return existingReceipt;
    }

    const work = this.performPurge(sessionId, existing, opts).finally(() => {
      this.cleanupInFlight.delete(sessionId);
    });
    this.cleanupInFlight.set(sessionId, work);
    return work;
  }

  private async performPurge(
    sessionId: string,
    initial: EphemeralSessionRecord,
    opts?: { reason?: string; idempotencyKey?: string; actor?: string; requestId?: string; lastError?: string },
  ): Promise<EphemeralCleanupReceipt> {
    const sessionDir = this.resolveSessionDir(sessionId);
    this.store.updateEphemeralSession(sessionId, { status: "STOP_REQUESTED" });

    // 1. Stop browser process & revoke endpoints + proxy relay.
    this.store.updateEphemeralSession(sessionId, { status: "STOPPING" });
    const handle = this.runningHandles.get(sessionId);
    if (handle) {
      this.runningHandles.delete(sessionId);
      try {
        const closed = await handle.closeGracefully();
        if (!closed) {
          await handle.forceKill();
        } else {
          await handle.reapHolders();
        }
      } catch {
        await handle.forceKill().catch(() => {});
      }
    }

    // 2. Burn any attached secrets (after_close / pending).
    const burnedSecrets = this.secretBroker.onSessionClosed(sessionId);

    // 3. Purge categories inside controlled root.
    this.store.updateEphemeralSession(sessionId, { status: "PURGING", pid: 0, debugPort: 0 });
    const deletedCategories: string[] = [];
    const failedCategories: string[] = [];
    let lastError = "";

    for (const cat of EPHEMERAL_SUBDIRS) {
      const catPath = join(sessionDir, SUBDIR_DISK_NAME[cat]);
      if (!existsSync(catPath)) {
        deletedCategories.push(cat);
        continue;
      }
      try {
        this.stripReparseLinksInside(catPath);
        this.removeDirFn(catPath);
        if (!existsSync(catPath)) {
          deletedCategories.push(cat);
        } else {
          failedCategories.push(cat);
        }
      } catch (error) {
        failedCategories.push(cat);
        lastError = error instanceof Error ? error.message : String(error);
      }
    }
    if (burnedSecrets > 0 || initial.attachedSecretCount > 0) {
      deletedCategories.push("secrets");
    }

    // Remove manifest and root directory itself.
    if (existsSync(sessionDir)) {
      try {
        this.stripReparseLinksInside(sessionDir);
        this.removeDirFn(sessionDir);
      } catch (error) {
        if (!failedCategories.includes("root")) failedCategories.push("root");
        lastError = error instanceof Error ? error.message : String(error);
      }
    }

    // 4. Verify zero residue (ResidualScanner).
    this.store.updateEphemeralSession(sessionId, { status: "VERIFYING" });
    const residualPathsCount = this.countResidualPaths(sessionDir);
    const now = Date.now();
    const clean = residualPathsCount === 0 && failedCategories.length === 0;
    const receiptId = initial.receiptId || `rcpt_eph_${randomUUID().replace(/-/g, "").slice(0, 12)}`;

    if (clean) {
      const receipt: EphemeralCleanupReceipt = {
        receiptId,
        sessionId,
        status: "purged",
        purgedAt: now,
        residueScan: "clean",
        deletedCategories,
        failedCategories: [],
        residualPathsCount: 0,
        backingType: "isolated_disk",
        createdAt: now,
      };
      this.store.saveEphemeralCleanupReceipt(receipt);
      this.store.updateEphemeralSession(sessionId, {
        status: "PURGED",
        stoppedAt: initial.stoppedAt || now,
        purgedAt: now,
        lastError: opts?.lastError ?? "",
        receiptId,
      });
      this.store.appendTempEnvAuditEvent({
        eventId: `evt_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
        resourceKind: "ephemeral",
        resourceId: sessionId,
        action: "purged",
        actor: opts?.actor ?? "ui",
        requestId: opts?.requestId ?? "",
        idempotencyKey: opts?.idempotencyKey ?? "",
        result: "PURGED",
        detailCode: opts?.reason ?? "manual_complete",
        receiptId,
        createdAt: now,
      });
      this.log(`purged ephemeral session ${sessionId} (receipt=${receiptId})`);
      return receipt;
    }

    // Never falsely claim "purged" if locks/files remain!
    const nextRetry = initial.retryCount + 1;
    const retryExhausted = nextRetry >= MAX_CLEANUP_RETRIES;
    const receiptStatus = retryExhausted ? "failed_cleanup" : "cleanup_retry";
    const receipt: EphemeralCleanupReceipt = {
      receiptId,
      sessionId,
      status: receiptStatus,
      purgedAt: 0,
      residueScan: "residual_detected",
      deletedCategories,
      failedCategories: failedCategories.length ? failedCategories : ["residual_files"],
      residualPathsCount,
      backingType: "isolated_disk",
      createdAt: now,
    };
    this.store.saveEphemeralCleanupReceipt(receipt);
    this.store.updateEphemeralSession(sessionId, {
      status: retryExhausted ? "FAILED_CLEANUP" : "CLEANUP_RETRY",
      retryCount: nextRetry,
      lastError: lastError || `${residualPathsCount} residual path(s) remain`,
      receiptId,
    });
    this.store.appendTempEnvAuditEvent({
      eventId: `evt_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
      resourceKind: "ephemeral",
      resourceId: sessionId,
      action: retryExhausted ? "cleanup_failed" : "cleanup_retry_scheduled",
      actor: opts?.actor ?? "janitor",
      requestId: opts?.requestId ?? "",
      idempotencyKey: opts?.idempotencyKey ?? "",
      result: retryExhausted ? "FAILED_CLEANUP" : "CLEANUP_RETRY",
      detailCode: `residual=${residualPathsCount}`,
      receiptId,
      createdAt: now,
    });
    return receipt;
  }

  /**
   * Startup Janitor: detects crashed/orphan directories (`ORPHAN_SUSPECTED`), expired TTLs,
   * and queued `CLEANUP_RETRY` sessions from previous boots.
   */
  async runStartupSweep(): Promise<{ purged: number; failed: number }> {
    const now = Date.now();
    let purged = 0;
    let failed = 0;

    // 1. Reconcile any DB sessions that were live when process died.
    for (const s of this.store.listEphemeralSessions(500)) {
      if (s.status === "PURGED" || s.status === "FAILED_CLEANUP") continue;
      if (!this.runningHandles.has(s.sessionId)) {
        if (s.status === "RUNNING" || s.status === "CREATING" || s.status === "STOPPING" || s.status === "PURGING" || s.status === "VERIFYING") {
          this.store.updateEphemeralSession(s.sessionId, { status: "ORPHAN_SUSPECTED" });
        }
        const rcpt = await this.completeSession(s.sessionId, { reason: "startup_orphan_sweep", actor: "janitor" });
        if (rcpt.status === "purged") purged++;
        else failed++;
      }
    }

    // 2. Sweep any untracked orphan directories under `this.rootDir` (e.g. crash before DB flush).
    if (existsSync(this.rootDir)) {
      for (const entry of readdirSync(this.rootDir, { withFileTypes: true })) {
        if (!entry.isDirectory() || !SAFE_SESSION_ID_RE.test(entry.name)) continue;
        if (!this.store.getEphemeralSession(entry.name)) {
          const orphanDir = this.resolveSessionDir(entry.name);
          this.store.upsertEphemeralSession({
            sessionId: entry.name,
            profileId: `ephemeral_${entry.name.slice(5)}`,
            name: `孤儿恢复 ${entry.name.slice(5, 11)}`,
            taskId: "",
            engine: "chromium",
            backingType: "isolated_disk",
            storageRoot: orphanDir,
            status: "ORPHAN_SUSPECTED",
            deleteOnStop: true,
            ttlSeconds: 0,
            createdAt: now,
            expiresAt: now,
            stoppedAt: 0,
            purgedAt: 0,
            pid: 0,
            debugPort: 0,
            proxyLabel: "",
            attachedSecretCount: 0,
            retryCount: 0,
            lastError: "",
            receiptId: "",
          });
          const rcpt = await this.completeSession(entry.name, { reason: "untracked_orphan_dir", actor: "janitor" });
          if (rcpt.status === "purged") purged++;
          else failed++;
        }
      }
    }

    this.secretBroker.sweepExpired(now);
    return { purged, failed };
  }

  /** Periodic Janitor: expires elapsed TTL sessions, retries locked cleanups, and sweeps secrets. */
  async runPeriodicSweep(now = Date.now()): Promise<{ purged: number; failed: number }> {
    let purged = 0;
    let failed = 0;

    for (const s of this.store.listEphemeralSessions(500)) {
      if (s.status === "PURGED" || s.status === "FAILED_CLEANUP") continue;
      const shouldExpire = (s.status === "RUNNING" || s.status === "STOPPED" || s.status === "EXPIRED") && s.expiresAt <= now;
      const shouldRetry = s.status === "CLEANUP_RETRY" || s.status === "ORPHAN_SUSPECTED";
      if (!shouldExpire && !shouldRetry) continue;

      if (shouldExpire && s.status !== "EXPIRED") {
        this.store.updateEphemeralSession(s.sessionId, { status: "EXPIRED" });
      }
      const rcpt = await this.completeSession(s.sessionId, {
        reason: shouldExpire ? "ttl_expired" : "cleanup_retry",
        actor: "janitor",
      });
      if (rcpt.status === "purged") purged++;
      else failed++;
    }

    this.secretBroker.sweepExpired(now);
    return { purged, failed };
  }

  async shutdownAll(): Promise<void> {
    this.stopJanitor();
    const activeIds = [
      ...new Set([
        ...this.runningHandles.keys(),
        ...this.store
          .listEphemeralSessions(500)
          .filter((s) => s.status !== "PURGED" && s.status !== "FAILED_CLEANUP")
          .map((s) => s.sessionId),
      ]),
    ];
    for (const id of activeIds) {
      await this.completeSession(id, { reason: "app_shutdown", actor: "system" }).catch(() => {});
    }
    this.secretBroker.dispose();
  }

  private countResidualPaths(dir: string): number {
    if (!existsSync(dir)) return 0;
    try {
      const st = lstatSync(dir);
      if (st.isSymbolicLink()) return 1;
    } catch {
      return 1;
    }
    let count = 1;
    try {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const p = join(dir, entry.name);
        if (entry.isSymbolicLink()) count += 1;
        else if (entry.isDirectory()) count += this.countResidualPaths(p);
        else count += 1;
      }
    } catch {
      /* directory unreadable still counts as 1 residual entry */
    }
    return count;
  }

  private writeManifest(sessionDir: string, record: EphemeralSessionRecord): void {
    try {
      mkdirSync(sessionDir, { recursive: true });
      writeFileSync(
        join(sessionDir, "manifest.json"),
        JSON.stringify(
          {
            session_id: record.sessionId,
            profile_id: record.profileId,
            task_id: record.taskId,
            mode: "ephemeral",
            storage_root: record.storageRoot,
            backing_type: record.backingType,
            created_at: new Date(record.createdAt).toISOString(),
            expires_at: new Date(record.expiresAt).toISOString(),
            delete_on_stop: record.deleteOnStop,
            sync_policy: "forbidden",
            export_policy: "forbidden",
            status: record.status,
          },
          null,
          2,
        ),
        "utf8",
      );
    } catch {
      /* best-effort manifest write */
    }
  }

  private cacheCreated(key: string, value: EphemeralSessionRecord): void {
    if (this.idempotencyCache.size > 300) {
      const oldest = this.idempotencyCache.keys().next().value;
      if (oldest) this.idempotencyCache.delete(oldest);
    }
    this.idempotencyCache.set(key, { createdAt: Date.now(), value });
  }
}

const defaultTempSecretBrokers = new WeakMap<ProfileStore, TempSecretBroker>();
const defaultEphemeralManagers = new WeakMap<ProfileStore, EphemeralManager>();

export function getOrCreateTempSecretBroker(
  store: ProfileStore,
  log?: (msg: string) => void,
  explicit?: TempSecretBroker,
): TempSecretBroker {
  if (explicit) return explicit;
  let broker = defaultTempSecretBrokers.get(store);
  if (!broker) {
    broker = new TempSecretBroker(store, { log });
    defaultTempSecretBrokers.set(store, broker);
  }
  return broker;
}

export function getOrCreateEphemeralManager(
  store: ProfileStore,
  launcher: Launcher,
  explicitTempSecretBroker?: TempSecretBroker,
  log?: (msg: string) => void,
  explicitManager?: EphemeralManager,
): EphemeralManager {
  if (explicitManager) return explicitManager;
  let manager = defaultEphemeralManagers.get(store);
  if (!manager) {
    const broker = getOrCreateTempSecretBroker(store, log, explicitTempSecretBroker);
    manager = new EphemeralManager({ store, launcher, secretBroker: broker, log });
    defaultEphemeralManagers.set(store, manager);
  }
  return manager;
}
