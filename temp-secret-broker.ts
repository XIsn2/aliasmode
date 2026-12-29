import { randomUUID } from "node:crypto";
import { lstatSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { resolve, sep } from "node:path";
import type {
  TempEnvAuditEvent,
  TempSecretPolicy,
  TempSecretMetadata,
  TempSecretType,
  ProfileStore,
} from "./store.ts";
import { normalizeCookies, parseCookieText, parseStrictProxy } from "./parse.ts";
import type { CookieRecord, ProxySpec } from "./types.ts";
import {
  extractVaultHandles,
  generateTotpCode,
  parseTotpPayload,
  redactVaultValues,
  type ParsedTotpConfig,
} from "./temp-env-vault.ts";

export interface SecretCreateInput {
  type: TempSecretType;
  label?: string;
  scope?: string;
  ownerTaskId?: string;
  disposePolicy?: TempSecretPolicy;
  maxReads?: number;
  expiresInSeconds?: number;
  /** Raw sensitive content: cookie text/JSON, token string, proxy string/spec, or file text/base64. Never persisted! */
  payload: unknown;
  /** Optional proxy type when payload is host:port:user:pass string. */
  proxyType?: string;
  /** Optional filename when type === "import_file". */
  fileName?: string;
  /** Optional staging file path to wipe immediately after ingesting into RAM. */
  stagedFilePath?: string;
  actor?: string;
  requestId?: string;
  idempotencyKey?: string;
}

export interface SecretConsumeResult {
  secretId: string;
  type: TempSecretType;
  label: string;
  scope: string;
  disposePolicy: TempSecretPolicy;
  status: TempSecretMetadata["status"];
  readCount: number;
  maxReads: number;
  receiptId?: string;
  payload: string;
  cookies?: CookieRecord[];
  proxy?: ProxySpec;
  fileName?: string;
}

export interface SecretBurnResult {
  ok: true;
  secretId: string;
  status: "DISPOSED";
  receiptId: string;
  alreadyDisposed: boolean;
  disposedAt: number;
}

export class TempSecretBrokerError extends Error {
  constructor(
    public readonly errorClass:
      | "INVALID_ARGUMENT"
      | "NOT_FOUND"
      | "SECRET_EXPIRED"
      | "SECRET_ALREADY_CONSUMED"
      | "SECRET_DISPOSED"
      | "SECRET_POLICY_VIOLATION"
      | "INJECT_FAILED",
    message: string,
    public readonly httpStatus = 400,
  ) {
    super(message);
    this.name = "TempSecretBrokerError";
  }
}

interface RamVaultEntry {
  payloadBuf: Buffer;
  type: TempSecretType;
  parsedCookies?: CookieRecord[];
  parsedProxy?: ProxySpec;
  totpConfig?: ParsedTotpConfig;
  fileName?: string;
}

const VALID_TYPES = new Set<TempSecretType>([
  "cookie",
  "login_token",
  "api_token",
  "proxy_credential",
  "import_file",
  "password",
  "totp",
]);

const VALID_POLICIES = new Set<TempSecretPolicy>([
  "after_read",
  "after_success",
  "after_close",
  "after_expire",
]);

/**
 * RAM-only Temporary Environment TempSecretBroker & BurnManager.
 * - Sensitive plaintext NEVER touches SQLite, disk manifests, logs, error messages, or API list responses.
 * - All buffers are overwritten via Buffer.fill(0) immediately on burn, expiry, or process exit.
 * - Read gating (max_reads=1) is enforced inside synchronous SQLite transactions to prevent concurrent races.
 */
export class TempSecretBroker {
  private readonly vault = new Map<string, RamVaultEntry>();
  private readonly idempotencyCache = new Map<string, { createdAt: number; value: unknown }>();
  private readonly consumedIdemKeys = new Map<string, { createdAt: number; secretId: string }>();
  private readonly log: (msg: string) => void;
  private readonly stagingRoot?: string;

  constructor(
    private readonly store: ProfileStore,
    opts?: { log?: (msg: string) => void; stagingRoot?: string },
  ) {
    this.log = opts?.log ?? ((m) => console.log(`[mlionix-secret] ${m}`));
    this.stagingRoot = opts?.stagingRoot;
  }

  /** On process startup, any prior unfinished secrets lost their RAM plaintext and must be marked EXPIRED. */
  reconcileOnStartup(): number {
    const now = Date.now();
    const expired = this.store.expireUnfinishedTempSecretsOnStartup(now);
    for (const meta of expired) {
      this.appendAudit("secret", meta.secretId, "startup_ram_cleared", "system", "", "", "EXPIRED", "process_restart_ram_cleared", meta.receiptId, now);
    }
    if (expired.length > 0) {
      this.log(`startup RAM clear marked ${expired.length} unfinished burn secret(s) as EXPIRED`);
    }
    return expired.length;
  }

  createSecret(input: SecretCreateInput): TempSecretMetadata {
    const idemKey = input.idempotencyKey?.trim() ?? "";
    if (idemKey) {
      const cached = this.getCachedIdempotency<TempSecretMetadata>(`create:${idemKey}`);
      if (cached) return cached;
    }

    const type = input.type;
    if (!VALID_TYPES.has(type)) {
      throw new TempSecretBrokerError("INVALID_ARGUMENT", `Unsupported secret type: ${String(type)}`, 400);
    }

    const disposePolicy: TempSecretPolicy = input.disposePolicy ?? "after_success";
    if (!VALID_POLICIES.has(disposePolicy)) {
      throw new TempSecretBrokerError("INVALID_ARGUMENT", `Unsupported burn policy: ${String(disposePolicy)}`, 400);
    }

    const maxReadsDefault = type === "totp" ? 50 : 1;
    const maxReadsRaw = typeof input.maxReads === "number" && Number.isFinite(input.maxReads)
      ? Math.floor(input.maxReads)
      : maxReadsDefault;
    const maxReadsCap = type === "totp" ? 100 : 10;
    const maxReads = Math.max(1, Math.min(maxReadsCap, maxReadsRaw));
    const ttlRaw = typeof input.expiresInSeconds === "number" && Number.isFinite(input.expiresInSeconds)
      ? Math.floor(input.expiresInSeconds)
      : type === "totp" ? 3600 : 600;
    const expiresInSeconds = Math.max(30, Math.min(86_400, ttlRaw));

    let rawText = "";
    let parsedCookies: CookieRecord[] | undefined;
    let parsedProxy: ProxySpec | undefined;
    let totpConfig: ParsedTotpConfig | undefined;
    let derivedScope = (input.scope ?? "").trim();

    if (type === "cookie") {
      if (typeof input.payload === "string") {
        const trimmed = input.payload.trim();
        if (!trimmed) throw new TempSecretBrokerError("INVALID_ARGUMENT", "Cookie payload cannot be empty", 400);
        if (trimmed.startsWith("[") || trimmed.startsWith("{")) {
          try {
            const parsed = JSON.parse(trimmed);
            const arr = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.cookies) ? parsed.cookies : [parsed];
            parsedCookies = normalizeCookies(arr).cookies;
          } catch {
            parsedCookies = parseCookieText(trimmed);
          }
        } else {
          parsedCookies = parseCookieText(trimmed);
        }
        rawText = trimmed;
      } else if (Array.isArray(input.payload)) {
        parsedCookies = normalizeCookies(input.payload).cookies;
        rawText = JSON.stringify(parsedCookies);
      } else if (input.payload && typeof input.payload === "object") {
        parsedCookies = normalizeCookies([input.payload]).cookies;
        rawText = JSON.stringify(parsedCookies);
      }
      if (!parsedCookies || parsedCookies.length === 0) {
        throw new TempSecretBrokerError("INVALID_ARGUMENT", "No valid cookies found in payload", 400);
      }
      if (!derivedScope) {
        const domains = [...new Set(parsedCookies.map((c) => c.domain).filter(Boolean))];
        derivedScope = domains.slice(0, 3).join(", ");
      }
    } else if (type === "proxy_credential") {
      if (typeof input.payload === "string") {
        const trimmed = input.payload.trim();
        if (!trimmed) throw new TempSecretBrokerError("INVALID_ARGUMENT", "Proxy payload cannot be empty", 400);
        parsedProxy = parseStrictProxy(input.proxyType ?? "http", trimmed) ?? undefined;
        rawText = trimmed;
      } else if (input.payload && typeof input.payload === "object") {
        const obj = input.payload as Record<string, unknown>;
        const host = String(obj.host ?? "").trim();
        const port = String(obj.port ?? "").trim();
        const pType = String(obj.type ?? input.proxyType ?? "http").toLowerCase();
        const user = obj.user != null ? String(obj.user) : "";
        const pass = obj.pass != null ? String(obj.pass) : "";
        if (!host || !port) {
          throw new TempSecretBrokerError("INVALID_ARGUMENT", "Proxy host and port are required", 400);
        }
        parsedProxy = parseStrictProxy(pType, `${pType}://${user ? `${encodeURIComponent(user)}:${encodeURIComponent(pass)}@` : ""}${host}:${port}`) ?? {
          type: pType === "socks5" ? "socks5" : pType === "https" ? "https" : "http",
          host,
          port,
          user,
          pass,
        };
        rawText = JSON.stringify(parsedProxy);
      }
      if (!parsedProxy) {
        throw new TempSecretBrokerError("INVALID_ARGUMENT", "Invalid proxy credential format", 400);
      }
      // Redact credentials from metadata label & scope
      if (!derivedScope) {
        derivedScope = `${parsedProxy.type}://${parsedProxy.host}:${parsedProxy.port}`;
      }
    } else if (type === "totp") {
      rawText = typeof input.payload === "string" ? input.payload : "";
      try {
        totpConfig = parseTotpPayload(rawText);
      } catch (err) {
        throw new TempSecretBrokerError(
          "INVALID_ARGUMENT",
          err instanceof Error ? err.message : "Invalid TOTP secret format",
          400,
        );
      }
      if (!derivedScope) {
        const parts = [totpConfig.issuer, totpConfig.account].filter(Boolean);
        derivedScope = parts.join(" · ");
      }
    } else {
      rawText = typeof input.payload === "string"
        ? input.payload
        : input.payload != null
          ? JSON.stringify(input.payload)
          : "";
      if (!rawText.trim()) {
        throw new TempSecretBrokerError("INVALID_ARGUMENT", "Secret payload cannot be empty", 400);
      }
    }

    // Validate stagedFilePath containment & non-symlink BEFORE mutating RAM/SQLite.
    let validatedStagedPath: string | null = null;
    if (input.stagedFilePath) {
      validatedStagedPath = this.validateStagedFilePath(input.stagedFilePath);
    }

    // If a staged import file path was provided, wipe & remove original source file immediately after loading to RAM.
    if (validatedStagedPath) {
      this.wipeAndDeleteFile(validatedStagedPath);
    }

    const now = Date.now();
    const secretId = `sec_${randomUUID().replace(/-/g, "").slice(0, 14)}`;
    const redactedDefaultLabel =
      type === "proxy_credential" && parsedProxy
        ? `${parsedProxy.type}://${parsedProxy.host}:${parsedProxy.port}`
        : type === "import_file" && input.fileName
          ? input.fileName
          : `${type}#${secretId.slice(4, 10)}`;

    const meta: TempSecretMetadata = {
      secretId,
      type,
      label: (input.label ?? "").trim() || redactedDefaultLabel,
      scope: derivedScope,
      ownerTaskId: (input.ownerTaskId ?? "").trim(),
      targetKind: "none",
      targetId: "",
      disposePolicy,
      maxReads,
      readCount: 0,
      status: "AVAILABLE",
      version: 1,
      createdAt: now,
      expiresAt: now + expiresInSeconds * 1000,
      consumedAt: 0,
      disposedAt: 0,
      disposeReason: "",
      receiptId: "",
    };

    const payloadBuf = Buffer.from(rawText, "utf8");
    rawText = "";

    this.vault.set(secretId, {
      payloadBuf,
      type,
      parsedCookies,
      parsedProxy,
      totpConfig,
      fileName: input.fileName?.trim() || undefined,
    });
    this.store.insertTempSecretMeta(meta);
    this.appendAudit("secret", secretId, "created", input.actor ?? "ui", input.requestId ?? "", idemKey, "AVAILABLE", "", "", now);
    this.log(`created secret ${secretId} (type=${type}, policy=${disposePolicy}, maxReads=${maxReads})`);

    if (idemKey) this.setCachedIdempotency(`create:${idemKey}`, meta);
    return meta;
  }

  listSecrets(): TempSecretMetadata[] {
    this.sweepExpired();
    return this.store.listTempSecretMetas();
  }

  getSecret(secretId: string): TempSecretMetadata | null {
    this.sweepExpired();
    return this.store.getTempSecretMeta(secretId);
  }

  getAudit(secretId?: string): TempEnvAuditEvent[] {
    return this.store.listTempEnvAuditEvents("secret", secretId);
  }

  /**
   * Atomically consume a secret up to `maxReads`.
   * Under concurrent requests for a `max_reads=1` object, strictly ONE wins and others receive `SECRET_ALREADY_CONSUMED`.
   */
  consumeSecret(
    secretId: string,
    opts?: {
      actor?: string;
      requestId?: string;
      idempotencyKey?: string;
      targetKind?: "main" | "ephemeral";
      targetId?: string;
    },
  ): SecretConsumeResult {
    const idemKey = opts?.idempotencyKey?.trim() ?? "";
    if (idemKey) {
      const replayKey = `consume:${secretId}:${idemKey}`;
      const recorded = this.consumedIdemKeys.get(replayKey);
      if (recorded) {
        // S-01 security rule: NEVER cache or replay sensitive SecretConsumeResult plaintext!
        const cur = this.store.getTempSecretMeta(secretId);
        if (cur?.status === "DISPOSED") {
          throw new TempSecretBrokerError("SECRET_DISPOSED", `Secret ${secretId} has already been burned`, 410);
        }
        if (cur?.status === "EXPIRED") {
          throw new TempSecretBrokerError("SECRET_EXPIRED", `Secret ${secretId} has expired`, 410);
        }
        throw new TempSecretBrokerError("SECRET_ALREADY_CONSUMED", "This idempotency key has already been used to consume this secret", 409);
      }
    }

    const now = Date.now();
    const res = this.store.reserveSecretAtomically(secretId, now);
    if (!res.ok) {
      if (res.code === "NOT_FOUND") {
        throw new TempSecretBrokerError("NOT_FOUND", `Secret not found: ${secretId}`, 404);
      }
      if (res.code === "SECRET_EXPIRED") {
        this.wipeVaultEntry(secretId);
        throw new TempSecretBrokerError("SECRET_EXPIRED", `Secret ${secretId} has expired`, 410);
      }
      if (res.code === "SECRET_DISPOSED") {
        this.wipeVaultEntry(secretId);
        throw new TempSecretBrokerError("SECRET_DISPOSED", `Secret ${secretId} has already been burned`, 410);
      }
      throw new TempSecretBrokerError("SECRET_ALREADY_CONSUMED", `Secret ${secretId} has already been consumed`, 409);
    }

    const entry = this.vault.get(secretId);
    if (!entry || entry.payloadBuf.length === 0) {
      this.store.updateTempSecretMeta(secretId, {
        status: "EXPIRED",
        disposedAt: now,
        disposeReason: "ram_entry_missing",
      });
      throw new TempSecretBrokerError("SECRET_EXPIRED", `Secret ${secretId} is no longer in RAM`, 410);
    }

    // Copy sensitive material for the authorized single caller before burning if policy === "after_read".
    const payloadCopy = entry.payloadBuf.toString("utf8");
    const cookiesCopy = entry.parsedCookies ? entry.parsedCookies.map((c) => ({ ...c })) : undefined;
    const proxyCopy = entry.parsedProxy ? { ...entry.parsedProxy } : undefined;
    const fileName = entry.fileName;

    let finalMeta = this.store.updateTempSecretMeta(secretId, {
      status: "CONSUMED",
      ...(opts?.targetKind ? { targetKind: opts.targetKind } : {}),
      ...(opts?.targetId ? { targetId: opts.targetId } : {}),
    }) ?? res.meta;

    this.appendAudit(
      "secret",
      secretId,
      "consumed",
      opts?.actor ?? "api",
      opts?.requestId ?? "",
      idemKey,
      "CONSUMED",
      "",
      "",
      now,
    );

    let receiptId: string | undefined;
    if (finalMeta.disposePolicy === "after_read") {
      const burned = this.disposeSecret(secretId, "after_read", {
        actor: opts?.actor ?? "api",
        requestId: opts?.requestId,
      });
      finalMeta = this.store.getTempSecretMeta(secretId) ?? finalMeta;
      receiptId = burned.receiptId;
    }

    const result: SecretConsumeResult = {
      secretId,
      type: finalMeta.type,
      label: finalMeta.label,
      scope: finalMeta.scope,
      disposePolicy: finalMeta.disposePolicy,
      status: finalMeta.status,
      readCount: finalMeta.readCount,
      maxReads: finalMeta.maxReads,
      ...(receiptId ? { receiptId } : {}),
      payload: payloadCopy,
      ...(cookiesCopy ? { cookies: cookiesCopy } : {}),
      ...(proxyCopy ? { proxy: proxyCopy } : {}),
      ...(fileName ? { fileName } : {}),
    };

    if (idemKey) {
      if (this.consumedIdemKeys.size > 500) {
        const oldest = this.consumedIdemKeys.keys().next().value;
        if (oldest) this.consumedIdemKeys.delete(oldest);
      }
      this.consumedIdemKeys.set(`consume:${secretId}:${idemKey}`, { createdAt: Date.now(), secretId });
    }
    return result;
  }

  /**
   * Inject a Temporary Environment Secret into a Main or Ephemeral browser target, enforcing
   * atomic consumption before delivery and executing the configured post-delivery burn policy.
   */
  async consumeForInjection(
    secretId: string,
    target: { targetKind: "main" | "ephemeral"; targetId: string },
    injector: (consumed: SecretConsumeResult) => Promise<void>,
    opts?: { actor?: string; requestId?: string; idempotencyKey?: string; burnOnFailure?: boolean },
  ): Promise<{ meta: TempSecretMetadata; receiptId?: string }> {
    const now = Date.now();
    const res = this.store.reserveSecretAtomically(secretId, now);
    if (!res.ok) {
      if (res.code === "NOT_FOUND") throw new TempSecretBrokerError("NOT_FOUND", `Secret not found: ${secretId}`, 404);
      if (res.code === "SECRET_EXPIRED") {
        this.wipeVaultEntry(secretId);
        throw new TempSecretBrokerError("SECRET_EXPIRED", `Secret ${secretId} has expired`, 410);
      }
      if (res.code === "SECRET_DISPOSED") {
        this.wipeVaultEntry(secretId);
        throw new TempSecretBrokerError("SECRET_DISPOSED", `Secret ${secretId} has already been burned`, 410);
      }
      throw new TempSecretBrokerError("SECRET_ALREADY_CONSUMED", `Secret ${secretId} has already been consumed`, 409);
    }

    const entry = this.vault.get(secretId);
    if (!entry || entry.payloadBuf.length === 0) {
      this.store.updateTempSecretMeta(secretId, { status: "EXPIRED", disposedAt: now, disposeReason: "ram_entry_missing" });
      throw new TempSecretBrokerError("SECRET_EXPIRED", `Secret ${secretId} is no longer in RAM`, 410);
    }

    const consumed: SecretConsumeResult = {
      secretId,
      type: res.meta.type,
      label: res.meta.label,
      scope: res.meta.scope,
      disposePolicy: res.meta.disposePolicy,
      status: "RESERVED",
      readCount: res.meta.readCount,
      maxReads: res.meta.maxReads,
      payload: entry.payloadBuf.toString("utf8"),
      ...(entry.parsedCookies ? { cookies: entry.parsedCookies.map((c) => ({ ...c })) } : {}),
      ...(entry.parsedProxy ? { proxy: { ...entry.parsedProxy } } : {}),
      ...(entry.fileName ? { fileName: entry.fileName } : {}),
    };

    try {
      await injector(consumed);
    } catch (error) {
      if (opts?.burnOnFailure || res.meta.disposePolicy === "after_read") {
        this.disposeSecret(secretId, "inject_failed_burn", { actor: opts?.actor ?? "ui", requestId: opts?.requestId });
      } else {
        this.store.restoreSecretOnPreDeliveryFailure(secretId);
      }
      this.appendAudit(
        "secret",
        secretId,
        "inject_failed",
        opts?.actor ?? "ui",
        opts?.requestId ?? "",
        opts?.idempotencyKey ?? "",
        "FAILED",
        "INJECT_FAILED",
        "",
        Date.now(),
      );
      const errMsg = error instanceof Error ? error.message : String(error);
      throw new TempSecretBrokerError("INJECT_FAILED", `Injection failed for ${secretId}: ${errMsg}`, 409);
    }

    const updated = this.store.updateTempSecretMeta(secretId, {
      status: "CONSUMED",
      targetKind: target.targetKind,
      targetId: target.targetId,
    }) ?? res.meta;
    this.appendAudit(
      "secret",
      secretId,
      "injected",
      opts?.actor ?? "ui",
      opts?.requestId ?? "",
      opts?.idempotencyKey ?? "",
      "CONSUMED",
      `${target.targetKind}:${target.targetId}`,
      "",
      Date.now(),
    );

    if (updated.disposePolicy === "after_read" || updated.disposePolicy === "after_success") {
      const burned = this.disposeSecret(secretId, "inject_success", {
        actor: opts?.actor ?? "ui",
        requestId: opts?.requestId,
      });
      return {
        meta: this.store.getTempSecretMeta(secretId) ?? updated,
        receiptId: burned.receiptId,
      };
    }

    // Even when disposePolicy === "after_close" for Cookie imports, purge the raw RAM copy
    // so the secret material cannot be re-extracted while bound to the running session.
    if (updated.type === "cookie" && updated.readCount >= updated.maxReads) {
      this.wipeVaultEntry(secretId);
    }

    return { meta: updated };
  }

  disposeSecret(
    secretId: string,
    reason = "manual_dispose",
    opts?: { actor?: string; requestId?: string; idempotencyKey?: string },
  ): SecretBurnResult {
    const cur = this.store.getTempSecretMeta(secretId);
    if (!cur) {
      throw new TempSecretBrokerError("NOT_FOUND", `Secret not found: ${secretId}`, 404);
    }
    if (cur.status === "DISPOSED") {
      return {
        ok: true,
        secretId,
        status: "DISPOSED",
        receiptId: cur.receiptId || `burn_${secretId}`,
        alreadyDisposed: true,
        disposedAt: cur.disposedAt,
      };
    }

    this.store.updateTempSecretMeta(secretId, { status: "DISPOSE_PENDING" });
    this.wipeVaultEntry(secretId);

    const now = Date.now();
    const receiptId = cur.receiptId || `rcpt_sec_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
    const burned = this.store.updateTempSecretMeta(secretId, {
      status: "DISPOSED",
      disposedAt: now,
      disposeReason: reason,
      receiptId,
    })!;

    this.appendAudit(
      "secret",
      secretId,
      "burned",
      opts?.actor ?? "ui",
      opts?.requestId ?? "",
      opts?.idempotencyKey ?? "",
      "DISPOSED",
      reason,
      receiptId,
      now,
    );
    this.log(`burned secret ${secretId} (reason=${reason}, receipt=${receiptId})`);

    return {
      ok: true,
      secretId,
      status: "DISPOSED",
      receiptId,
      alreadyDisposed: false,
      disposedAt: burned.disposedAt,
    };
  }

  /** Generate a live RFC 6238 TOTP code from RAM without exposing the raw seed. */
  generateTotp(
    secretId: string,
    opts?: { actor?: string; nowMs?: number },
  ): { secretId: string; code: string; remainingSeconds: number; period: number; validUntil: number } {
    this.sweepExpired();
    const meta = this.store.getTempSecretMeta(secretId);
    if (!meta) {
      throw new TempSecretBrokerError("NOT_FOUND", `Secret not found: ${secretId}`, 404);
    }
    if (meta.status === "DISPOSED" || meta.status === "DISPOSE_PENDING") {
      this.wipeVaultEntry(secretId);
      throw new TempSecretBrokerError("SECRET_DISPOSED", `Secret ${secretId} has already been burned`, 410);
    }
    if (meta.status === "EXPIRED" || meta.expiresAt <= (opts?.nowMs ?? Date.now())) {
      this.wipeVaultEntry(secretId);
      throw new TempSecretBrokerError("SECRET_EXPIRED", `Secret ${secretId} has expired`, 410);
    }
    if (meta.type !== "totp") {
      throw new TempSecretBrokerError("INVALID_ARGUMENT", `Secret ${secretId} is not a TOTP entry`, 400);
    }
    const entry = this.vault.get(secretId);
    if (!entry?.totpConfig || entry.totpConfig.secretBytes.length === 0) {
      this.store.updateTempSecretMeta(secretId, {
        status: "EXPIRED",
        disposedAt: Date.now(),
        disposeReason: "ram_entry_missing",
      });
      throw new TempSecretBrokerError("SECRET_EXPIRED", `Secret ${secretId} is no longer in RAM`, 410);
    }
    const generated = generateTotpCode(entry.totpConfig, opts?.nowMs ?? Date.now());
    this.appendAudit(
      "secret",
      secretId,
      "totp_generated",
      opts?.actor ?? "ui",
      "",
      "",
      "OK",
      "",
      "",
      Date.now(),
    );
    return { secretId, ...generated };
  }

  /**
   * Consume a text secret (password / api_token / login_token / totp) purely in RAM
   * for direct CDP insertion into a running temporary environment session.
   */
  consumeForTextInjection(
    secretId: string,
    sessionId: string,
    actor = "ui",
  ): { value: string; burned: boolean; receiptId?: string; meta: TempSecretMetadata } {
    this.sweepExpired();
    const cur = this.store.getTempSecretMeta(secretId);
    if (!cur) throw new TempSecretBrokerError("NOT_FOUND", `Secret not found: ${secretId}`, 404);
    if (cur.type === "cookie" || cur.type === "proxy_credential") {
      throw new TempSecretBrokerError("INVALID_ARGUMENT", `Secret type ${cur.type} does not support text injection`, 400);
    }

    if (cur.type === "totp") {
      const now = Date.now();
      const res = this.store.reserveSecretAtomically(secretId, now);
      if (!res.ok) {
        if (res.code === "SECRET_EXPIRED") {
          this.wipeVaultEntry(secretId);
          throw new TempSecretBrokerError("SECRET_EXPIRED", `Secret ${secretId} has expired`, 410);
        }
        if (res.code === "SECRET_DISPOSED") {
          this.wipeVaultEntry(secretId);
          throw new TempSecretBrokerError("SECRET_DISPOSED", `Secret ${secretId} has already been burned`, 410);
        }
        throw new TempSecretBrokerError("SECRET_ALREADY_CONSUMED", `Secret ${secretId} has already been consumed`, 409);
      }
      const entry = this.vault.get(secretId);
      if (!entry?.totpConfig || entry.totpConfig.secretBytes.length === 0) {
        this.store.updateTempSecretMeta(secretId, { status: "EXPIRED", disposedAt: now, disposeReason: "ram_entry_missing" });
        throw new TempSecretBrokerError("SECRET_EXPIRED", `Secret ${secretId} is no longer in RAM`, 410);
      }
      const { code } = generateTotpCode(entry.totpConfig, now);
      const updated = this.store.updateTempSecretMeta(secretId, {
        status: "CONSUMED",
        targetKind: "temp_env",
        targetId: sessionId,
      }) ?? res.meta;
      this.appendAudit("secret", secretId, "injected", actor, "", "", "CONSUMED", `temp_env:${sessionId}`, "", now);
      if (updated.disposePolicy === "after_read" || updated.disposePolicy === "after_success") {
        const burned = this.disposeSecret(secretId, "inject_success", { actor });
        return {
          value: code,
          burned: true,
          receiptId: burned.receiptId,
          meta: this.store.getTempSecretMeta(secretId) ?? updated,
        };
      }
      return { value: code, burned: false, meta: updated };
    }

    const consumed = this.consumeSecret(secretId, {
      actor,
      targetKind: "temp_env" as any,
      targetId: sessionId,
    });
    if (consumed.disposePolicy === "after_read") {
      return { value: consumed.payload, burned: true, receiptId: consumed.receiptId, meta: this.store.getTempSecretMeta(secretId) ?? cur };
    }
    if (consumed.disposePolicy === "after_success") {
      const burned = this.disposeSecret(secretId, "inject_success", { actor });
      return { value: consumed.payload, burned: true, receiptId: burned.receiptId, meta: this.store.getTempSecretMeta(secretId) ?? cur };
    }
    return { value: consumed.payload, burned: false, meta: this.store.getTempSecretMeta(secretId) ?? cur };
  }

  /** Replace `{{vault:sec_xxx}}` handles in-memory using active secret entries. */
  resolveVaultHandles(
    text: string,
    opts?: { actor?: string; sessionId?: string },
  ): { resolved: string; usedSecretIds: string[] } {
    const handles = extractVaultHandles(text);
    if (handles.length === 0) return { resolved: text, usedSecretIds: [] };
    let resolved = text;
    const usedSecretIds: string[] = [];
    for (const secretId of handles) {
      const result = this.consumeForTextInjection(secretId, opts?.sessionId ?? "", opts?.actor ?? "ui");
      resolved = resolved.split(`{{vault:${secretId}}}`).join(result.value);
      usedSecretIds.push(secretId);
    }
    return { resolved, usedSecretIds };
  }

  /** Redact any active RAM secret plaintexts from outbound logs, errors, or UI messages. */
  redactOutboundText(text: string): string {
    if (!text || this.vault.size === 0) return text;
    const values: string[] = [];
    for (const entry of this.vault.values()) {
      if (entry.payloadBuf.length > 0) {
        try { values.push(entry.payloadBuf.toString("utf8")); } catch {}
      }
      if (entry.parsedProxy?.pass) values.push(entry.parsedProxy.pass);
    }
    return redactVaultValues(text, values);
  }

  /** Burn all non-terminal secrets bound to an ephemeral or temporary environment session when closed. */
  onSessionClosed(sessionId: string): number {
    const bound = [
      ...this.store.listTempSecretsByTarget("ephemeral", sessionId),
      ...this.store.listTempSecretsByTarget("temp_env", sessionId),
    ];
    let burnedCount = 0;
    const seen = new Set<string>();
    for (const meta of bound) {
      if (seen.has(meta.secretId)) continue;
      seen.add(meta.secretId);
      if (meta.status !== "DISPOSED" && meta.status !== "EXPIRED") {
        try {
          this.disposeSecret(meta.secretId, "session_closed", { actor: "janitor" });
          burnedCount++;
        } catch {
          /* already terminal */
        }
      }
    }
    return burnedCount;
  }

  /** Burn all expired secrets whose TTL elapsed. Returns count expired/burned. */
  sweepExpired(now = Date.now()): number {
    const all = this.store.listTempSecretMetas();
    let count = 0;
    for (const meta of all) {
      if ((meta.status === "AVAILABLE" || meta.status === "RESERVED") && meta.expiresAt <= now) {
        this.wipeVaultEntry(meta.secretId);
        const receiptId = meta.receiptId || `rcpt_sec_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
        this.store.updateTempSecretMeta(meta.secretId, {
          status: meta.disposePolicy === "after_expire" ? "DISPOSED" : "EXPIRED",
          disposedAt: now,
          disposeReason: "ttl_expired",
          receiptId,
        });
        this.appendAudit(
          "secret",
          meta.secretId,
          meta.disposePolicy === "after_expire" ? "burned" : "expired",
          "janitor",
          "",
          "",
          meta.disposePolicy === "after_expire" ? "DISPOSED" : "EXPIRED",
          "ttl_expired",
          receiptId,
          now,
        );
        count++;
      }
    }
    return count;
  }

  /** True only while sensitive material still resides in process RAM. */
  hasInMemoryPayload(secretId: string): boolean {
    const entry = this.vault.get(secretId);
    return !!entry && entry.payloadBuf.length > 0;
  }

  dispose(): void {
    for (const key of [...this.vault.keys()]) {
      this.wipeVaultEntry(key);
    }
    this.vault.clear();
    this.idempotencyCache.clear();
    this.consumedIdemKeys.clear();
  }

  private wipeVaultEntry(secretId: string): void {
    const entry = this.vault.get(secretId);
    if (!entry) return;
    try {
      entry.payloadBuf.fill(0);
    } catch {
      /* ignore */
    }
    if (entry.parsedProxy) {
      entry.parsedProxy.user = "";
      entry.parsedProxy.pass = "";
      entry.parsedProxy = undefined;
    }
    if (entry.totpConfig) {
      try { entry.totpConfig.secretBytes.fill(0); } catch {}
      entry.totpConfig = undefined;
    }
    if (entry.parsedCookies) {
      for (const c of entry.parsedCookies) {
        c.value = "";
      }
      entry.parsedCookies = undefined;
    }
    this.vault.delete(secretId);
  }

  private validateStagedFilePath(filePath: string): string {
    if (!this.stagingRoot) {
      throw new TempSecretBrokerError("INVALID_ARGUMENT", "stagedFilePath requires a configured staging directory", 400);
    }
    let root: string;
    try {
      root = realpathSync(this.stagingRoot);
    } catch {
      throw new TempSecretBrokerError("INVALID_ARGUMENT", "Configured staging directory does not exist", 400);
    }
    const candidate = resolve(filePath);
    const prefix = root.endsWith(sep) ? root : `${root}${sep}`;
    if (candidate === root || !candidate.startsWith(prefix)) {
      throw new TempSecretBrokerError("INVALID_ARGUMENT", "stagedFilePath is outside the controlled staging directory", 400);
    }
    let st: ReturnType<typeof lstatSync>;
    let realCandidate: string;
    try {
      st = lstatSync(candidate);
      realCandidate = realpathSync(candidate);
    } catch {
      throw new TempSecretBrokerError("INVALID_ARGUMENT", "stagedFilePath cannot be inspected", 400);
    }
    if (!st.isFile() || st.isSymbolicLink() || realCandidate === root || !realCandidate.startsWith(prefix)) {
      throw new TempSecretBrokerError("INVALID_ARGUMENT", "stagedFilePath must be a regular non-symlink file inside stagingRoot", 400);
    }
    return realCandidate;
  }

  private wipeAndDeleteFile(filePath: string): void {
    try {
      const st = statSync(filePath);
      if (st.isFile() && st.size > 0 && st.size <= 16 * 1024 * 1024) {
        writeFileSync(filePath, Buffer.alloc(st.size, 0));
      }
      rmSync(filePath, { force: true });
    } catch {
      /* best-effort wipe of staging file */
    }
  }

  private appendAudit(
    resourceKind: "ephemeral" | "secret",
    resourceId: string,
    action: string,
    actor: string,
    requestId: string,
    idempotencyKey: string,
    result: string,
    detailCode: string,
    receiptId: string,
    createdAt: number,
  ): void {
    this.store.appendTempEnvAuditEvent({
      eventId: `evt_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
      resourceKind,
      resourceId,
      action,
      actor,
      requestId,
      idempotencyKey,
      result,
      detailCode,
      receiptId,
      createdAt,
    });
  }

  private getCachedIdempotency<T>(key: string): T | null {
    const now = Date.now();
    const hit = this.idempotencyCache.get(key);
    if (!hit) return null;
    if (now - hit.createdAt > 10 * 60_000) {
      this.idempotencyCache.delete(key);
      return null;
    }
    return hit.value as T;
  }

  private setCachedIdempotency(key: string, value: unknown): void {
    if (this.idempotencyCache.size > 500) {
      const oldest = this.idempotencyCache.keys().next().value;
      if (oldest) this.idempotencyCache.delete(oldest);
    }
    this.idempotencyCache.set(key, { createdAt: Date.now(), value });
  }
}
