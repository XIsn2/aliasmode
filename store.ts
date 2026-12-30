import type { ScheduledPlan, ScheduledPlanRun, ScheduledPlanSchedule, ScheduledPlanTargetEnv } from "./scheduled-plans.ts";
/**
 * SQLite-backed profile + runtime store for the CloakBrowser manager.
 *
 * Two concerns live here:
 *   - `profiles`: the imported identity for each AdsPower profile id. The
 *     identity columns (proxy, ua, screen, fingerprint_seed) are written once
 *     at import and read verbatim on launch.
 *   - `launches`: which profiles are currently running (pid, debug port, ws).
 *     Used for active() checks and for orphan cleanup on startup.
 */

import { Database } from "bun:sqlite";
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { folderTree } from "./folders.ts";
import type {
  CookieRecord,
  FingerprintVerdict,
  LaunchInfo,
  LaunchPersona,
  ObservedFingerprint,
  Profile,
  ProfileEngine,
  ProxySpec,
  SavedProxyRecord,
  StoredProxyCheckStatus,
  StoredWindowBounds,
} from "./types.ts";
import { completeProfileFingerprint, normalizeChromiumRuntime, normalizeProfileEngine } from "./firefox-config.ts";
import { normalizeProfileHardware } from "./fingerprint.ts";
import { normalizeProxySpec } from "./proxy.ts";
import { assertSafeProfileId } from "./profile-id.ts";
import { assertValidProfile } from "./profile-validation.ts";
import { mergeCookies } from "./parse.ts";
import { isFirefoxAddonId } from "./extensions.ts";

export type ExtensionSourceType = "chrome_store" | "amo" | "upload";
export type ExtensionScopeMode = "all" | "groups" | "platforms" | "profiles";
export type ExtensionTempScopeMode = "none" | "all" | "profiles";
export type ExtensionPinPolicy = "none" | "pin" | "unpin";
export type ExtensionEnablePolicy = "none" | "auto_enable" | "auto_disable";

export interface ExtensionRecord {
  id: string;
  name: string;
  loadDir: string;
  version: string;
  description: string;
  provider: string;
  sourceType: ExtensionSourceType;
  sourceUrl: string;
  chromiumId: string;
  enabled: boolean;
  scopeMode: ExtensionScopeMode;
  scopeValues: string[];
  tempScopeMode: ExtensionTempScopeMode;
  tempScopeValues: string[];
  pinPolicy: ExtensionPinPolicy;
  enablePolicy: ExtensionEnablePolicy;
  createdAt: number;
}

export interface ExtensionPoliciesForProfile {
  pinIds: string[];
  unpinIds: string[];
  autoEnableIds: string[];
  autoDisableIds: string[];
}

export interface ResolvedProfileExtensions {
  loadable: ExtensionRecord[];
  missingIds: string[];
  policies: ExtensionPoliciesForProfile;
}

const MAX_AUTO_BACKUPS = 5;
const AUTO_BACKUP_INTERVAL_MS = 30 * 60 * 1000;

export type EphemeralStatus =
  | "REQUESTED"
  | "CREATING"
  | "RUNNING"
  | "STOPPED"
  | "STOP_REQUESTED"
  | "STOPPING"
  | "PURGING"
  | "VERIFYING"
  | "PURGED"
  | "EXPIRED"
  | "ORPHAN_SUSPECTED"
  | "CLEANUP_RETRY"
  | "FAILED_CLEANUP";

export interface EphemeralSessionRecord {
  sessionId: string;
  profileId: string;
  name: string;
  taskId: string;
  engine: "chromium" | "firefox";
  backingType: "isolated_disk";
  storageRoot: string;
  status: EphemeralStatus;
  deleteOnStop: boolean;
  ttlSeconds: number;
  createdAt: number;
  expiresAt: number;
  stoppedAt: number;
  purgedAt: number;
  pid: number;
  debugPort: number;
  proxyLabel: string;
  attachedSecretCount: number;
  retryCount: number;
  lastError: string;
  receiptId: string;
}

export interface EphemeralCleanupReceipt {
  receiptId: string;
  sessionId: string;
  status: "purged" | "cleanup_retry" | "failed_cleanup";
  purgedAt: number;
  residueScan: "clean" | "residual_detected";
  deletedCategories: string[];
  failedCategories: string[];
  residualPathsCount: number;
  backingType: "isolated_disk";
  createdAt: number;
}

export type TempSecretType =
  | "cookie"
  | "login_token"
  | "api_token"
  | "proxy_credential"
  | "import_file"
  | "password"
  | "totp";

export type TempSecretPolicy =
  | "after_read"
  | "after_success"
  | "after_close"
  | "after_expire";

export type TempSecretStatus =
  | "AVAILABLE"
  | "RESERVED"
  | "CONSUMED"
  | "DISPOSE_PENDING"
  | "DISPOSED"
  | "EXPIRED"
  | "DISPOSE_RETRY"
  | "DISPOSE_FAILED";

export interface TempSecretMetadata {
  secretId: string;
  type: TempSecretType;
  label: string;
  scope: string;
  ownerTaskId: string;
  targetKind: "none" | "main" | "ephemeral" | "temp_env";
  targetId: string;
  disposePolicy: TempSecretPolicy;
  maxReads: number;
  readCount: number;
  status: TempSecretStatus;
  version: number;
  createdAt: number;
  expiresAt: number;
  consumedAt: number;
  disposedAt: number;
  disposeReason: string;
  receiptId: string;
}

export interface TempEnvAuditEvent {
  eventId: string;
  resourceKind: "ephemeral" | "secret" | "temp_env";
  resourceId: string;
  action: string;
  actor: string;
  requestId: string;
  idempotencyKey: string;
  result: string;
  detailCode: string;
  receiptId: string;
  createdAt: number;
}

export type TempEnvSessionStatus =
  | "LAUNCHING"
  | "RUNNING"
  | "CLOSING"
  | "PURGED"
  | "CONVERTED"
  | "CLEANUP_FAILED"
  | "LAUNCH_FAILED";

export interface TempEnvSessionRecord {
  sessionId: string;
  name: string;
  os: "win" | "mac" | "linux";
  engine: "chromium" | "firefox";
  headless: boolean;
  proxySummary: string;
  proxyJson: string;
  startupUrlsCount: number;
  userDataDir: string;
  status: TempEnvSessionStatus;
  pid: number;
  debugPort: number;
  wsUrl: string;
  pinnedFingerprintJson: string;
  geoipAlignmentJson: string;
  selfCheckJson: string;
  cleanupVerified: boolean;
  cleanupError: string;
  convertedProfileId: string;
  idleTtlMs: number;
  lastActiveAt: number;
  createdAt: number;
  closedAt: number;
}

export interface TempEnvCleanupQueueItem {
  id: string;
  sessionId: string;
  dirPath: string;
  reason: string;
  attempts: number;
  lastError: string;
  createdAt: number;
}

export interface DevIdempotencyReceipt {
  idempotencyKey: string;
  method: string;
  path: string;
  bodyHash: string;
  statusCode: number;
  responseJson: string;
  retrySafe: boolean;
  createdAt: number;
}

export interface DevAuditEvent {
  eventId: string;
  source: "local_api" | "mcp" | "cli";
  actor: string;
  action: string;
  resource: string;
  status: "ok" | "denied" | "error";
  errorCode: string;
  requestId: string;
  idempotencyKey: string;
  detailJson: string;
  createdAt: number;
}

export class ProfileStore {
  private db: Database;
  private readonly dbPath: string;
  private lastBackupAt = 0;
  /** Called after each profile save, so the app can start the downloads that profile needs. */
  onProfileSaved?: (profile: Profile) => void;

  private static isFileBackedPath(path: string): boolean {
    return path !== ":memory:" && !path.startsWith("file:");
  }

  private static backupDirFor(dbPath: string): string {
    return join(dirname(resolve(dbPath)), "backups");
  }

  private static listBackups(dbPath: string): string[] {
    const dir = ProfileStore.backupDirFor(dbPath);
    if (!existsSync(dir)) return [];
    return readdirSync(dir)
      .filter((name) => /^profiles-.*\.sqlite$/.test(name))
      .map((name) => join(dir, name))
      .sort((a, b) => {
        try { return statSync(b).mtimeMs - statSync(a).mtimeMs; } catch { return 0; }
      });
  }

  private static verifyIntegrity(db: Database): boolean {
    try {
      const row = db.query("PRAGMA quick_check;").get() as Record<string, unknown> | null;
      if (!row) return false;
      const val = Object.values(row)[0];
      return val === "ok";
    } catch {
      return false;
    }
  }

  private static openOrRecover(path: string): Database {
    const db = new Database(path, { create: true });
    if (!ProfileStore.isFileBackedPath(path)) return db;
    if (ProfileStore.verifyIntegrity(db)) return db;

    // Database failed integrity check: quarantine corrupt file and try newest valid backup.
    try { db.close(); } catch {}
    const absPath = resolve(path);
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const corruptCopy = `${absPath}.corrupt-${stamp}`;
    try { if (existsSync(absPath)) renameSync(absPath, corruptCopy); } catch {}
    try { if (existsSync(`${absPath}-wal`)) rmSync(`${absPath}-wal`, { force: true }); } catch {}
    try { if (existsSync(`${absPath}-shm`)) rmSync(`${absPath}-shm`, { force: true }); } catch {}

    for (const candidate of ProfileStore.listBackups(absPath)) {
      try {
        const probe = new Database(candidate, { readonly: true });
        const ok = ProfileStore.verifyIntegrity(probe);
        probe.close();
        if (ok) {
          copyFileSync(candidate, absPath);
          console.error(`[MlioNix] profiles.sqlite failed integrity check; restored from backup ${candidate} (corrupt copy saved to ${corruptCopy})`);
          return new Database(absPath, { create: true });
        }
      } catch {
        // Try next older backup.
      }
    }
    console.error(`[MlioNix] profiles.sqlite failed integrity check and no valid backup was found; starting fresh (corrupt copy saved to ${corruptCopy})`);
    return new Database(absPath, { create: true });
  }

  /** Create a consistent rotating SQLite backup via VACUUM INTO (throttled, best-effort). */
  maybeAutoBackup(force = false): void {
    if (!ProfileStore.isFileBackedPath(this.dbPath)) return;
    const now = Date.now();
    if (!force && now - this.lastBackupAt < AUTO_BACKUP_INTERVAL_MS) return;
    try {
      const countRow = this.db.query("SELECT COUNT(*) AS n FROM profiles").get() as { n?: number } | null;
      if (!countRow || !countRow.n) return;
      const existing = ProfileStore.listBackups(this.dbPath);
      if (force && existing.length > 0) {
        try {
          const newestMtime = statSync(existing[0]!).mtimeMs;
          if (now - newestMtime < AUTO_BACKUP_INTERVAL_MS) {
            this.lastBackupAt = newestMtime;
            return;
          }
        } catch {}
      }
      const dir = ProfileStore.backupDirFor(this.dbPath);
      mkdirSync(dir, { recursive: true });
      const stamp = new Date(now).toISOString().replace(/[:.]/g, "-");
      const target = join(dir, `profiles-${stamp}.sqlite`);
      const escaped = target.replace(/'/g, "''");
      this.db.exec(`VACUUM INTO '${escaped}';`);
      this.lastBackupAt = now;
      const all = ProfileStore.listBackups(this.dbPath);
      for (const stale of all.slice(MAX_AUTO_BACKUPS)) {
        try { rmSync(stale, { force: true }); } catch {}
      }
    } catch {
      // Backup is best-effort and must never interrupt profile operations.
    }
  }

  constructor(path = "profiles.sqlite") {
    this.dbPath = path;
    this.db = ProfileStore.openOrRecover(path);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA wal_autocheckpoint = 1000;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS profiles (
        id TEXT PRIMARY KEY,
        engine TEXT NOT NULL DEFAULT 'chromium',
        chromium_runtime TEXT NOT NULL DEFAULT '',
        chromium_version TEXT NOT NULL DEFAULT '',
        hardware_json TEXT NOT NULL DEFAULT '',
        firefox_config_json TEXT NOT NULL DEFAULT '',
        acc_id TEXT NOT NULL DEFAULT '',
        name TEXT NOT NULL DEFAULT '',
        "group" TEXT NOT NULL DEFAULT '',
        platform TEXT NOT NULL DEFAULT '',
        username TEXT NOT NULL DEFAULT '',
        password TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        email_password TEXT NOT NULL DEFAULT '',
        twofa TEXT NOT NULL DEFAULT '',
        proxy_json TEXT,
        ua TEXT NOT NULL DEFAULT '',
        timezone TEXT NOT NULL DEFAULT '',
        timezone_manual INTEGER NOT NULL DEFAULT 0,
        display_scale REAL NOT NULL DEFAULT 0,
        locale TEXT NOT NULL DEFAULT '',
        screen_width INTEGER NOT NULL DEFAULT 1920,
        screen_height INTEGER NOT NULL DEFAULT 1080,
        fingerprint_seed INTEGER NOT NULL,
        platform_os TEXT NOT NULL DEFAULT '',
        window_appearance TEXT NOT NULL DEFAULT '',
        webrtc_mode TEXT NOT NULL DEFAULT '',
        privacy_controls_json TEXT NOT NULL DEFAULT '',
        fp_observed_json TEXT NOT NULL DEFAULT '',
        fp_expected_json TEXT NOT NULL DEFAULT '',
        fp_verdict_json TEXT NOT NULL DEFAULT '',
        cookies_json TEXT NOT NULL DEFAULT '[]',
        seeded INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL DEFAULT 0,
        last_open_at INTEGER NOT NULL DEFAULT 0
      );
    `);
    try {
      this.db.exec(`ALTER TABLE profiles ADD COLUMN trashed_at INTEGER NOT NULL DEFAULT 0`);
    } catch {
      /* column already exists */
    }
    // Cookies added while the profile was closed. The next launch sets them, then clears them.
    try {
      this.db.exec(`ALTER TABLE profiles ADD COLUMN pending_cookies_json TEXT NOT NULL DEFAULT '[]'`);
    } catch {
      /* column already exists */
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS launches (
        profile_id TEXT PRIMARY KEY,
        pid INTEGER NOT NULL,
        debug_port INTEGER NOT NULL,
        ws TEXT NOT NULL,
        started_at INTEGER NOT NULL,
        relay_port INTEGER,
        session_base_version INTEGER,
        binary_path TEXT,
        user_data_dir TEXT,
        binary_sha256 TEXT,
        persona_digest TEXT,
        headless INTEGER,
        background INTEGER,
        ai_managed INTEGER,
        search_bootstrap_revision INTEGER,
        process_group_id INTEGER,
        root_start_time TEXT,
        engine TEXT,
        firefox_owner_json TEXT,
        owner_binary_path TEXT
      );
    `);
    // Migration for stores predating the proxy-auth relay (nullable: only authed-proxy launches set it).
    try {
      this.db.exec(`ALTER TABLE launches ADD COLUMN relay_port INTEGER`);
    } catch {
      /* column already exists */
    }
    // Migration for stores predating persisted optimistic-concurrency bases for survivor reattach.
    try {
      this.db.exec(`ALTER TABLE launches ADD COLUMN session_base_version INTEGER`);
    } catch {
      /* column already exists */
    }
    for (const column of [
      "binary_path TEXT",
      "user_data_dir TEXT",
      "binary_sha256 TEXT",
      "persona_digest TEXT",
      "headless INTEGER",
      "background INTEGER",
      "ai_managed INTEGER",
      "search_bootstrap_revision INTEGER",
      "process_group_id INTEGER",
      "root_start_time TEXT",
      "engine TEXT",
      "firefox_owner_json TEXT",
      "owner_binary_path TEXT",
      "persona_json TEXT",
    ]) {
      try {
        this.db.exec(`ALTER TABLE launches ADD COLUMN ${column}`);
      } catch {
        /* column already exists */
      }
    }
    // Group registry: lets a folder exist (and stay listed) with zero profiles,
    // matching AdsPower's folders. group_id == name everywhere. Backfill from any
    // labels already on profiles so pre-existing groups persist even once emptied.
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS groups (
        name TEXT PRIMARY KEY,
        extension_defaults_json TEXT NOT NULL DEFAULT '[]'
      );
    `);
    try {
      this.db.exec(`ALTER TABLE groups ADD COLUMN extension_defaults_json TEXT NOT NULL DEFAULT '[]'`);
    } catch {
      /* column already exists */
    }
    for (const column of ["parent_name TEXT", "label TEXT"]) {
      try {
        this.db.exec(`ALTER TABLE groups ADD COLUMN ${column}`);
      } catch {
        /* column already exists */
      }
    }
    this.db.exec(`INSERT OR IGNORE INTO groups (name) SELECT DISTINCT "group" FROM profiles WHERE "group" <> '' AND trashed_at = 0`);
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS agent_temporary_profiles (
        profile_id TEXT PRIMARY KEY,
        created_at INTEGER NOT NULL
      );
    `);
    // Uploaded browser extensions (files live on disk; this is the registry).
    // load_dir is the directory handed to --load-extension (has manifest.json).
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS extensions (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        load_dir TEXT NOT NULL,
        created_at INTEGER NOT NULL DEFAULT 0
      );
    `);
    for (const col of [
      "version TEXT NOT NULL DEFAULT ''",
      "description TEXT NOT NULL DEFAULT ''",
      "provider TEXT NOT NULL DEFAULT ''",
      "source_type TEXT NOT NULL DEFAULT 'upload'",
      "source_url TEXT NOT NULL DEFAULT ''",
      "chromium_id TEXT NOT NULL DEFAULT ''",
      "enabled INTEGER NOT NULL DEFAULT 1",
      "scope_mode TEXT NOT NULL DEFAULT 'profiles'",
      "scope_values_json TEXT NOT NULL DEFAULT '[]'",
      "temp_scope_mode TEXT NOT NULL DEFAULT 'none'",
      "temp_scope_values_json TEXT NOT NULL DEFAULT '[]'",
      "pin_policy TEXT NOT NULL DEFAULT 'none'",
      "enable_policy TEXT NOT NULL DEFAULT 'none'",
    ]) {
      try {
        this.db.exec(`ALTER TABLE extensions ADD COLUMN ${col}`);
      } catch {
        /* column already exists */
      }
    }
    // Migration for persisted browser-engine identity. Legacy profiles are Chromium.
    for (const col of [
      "engine TEXT NOT NULL DEFAULT 'chromium'",
      "firefox_config_json TEXT NOT NULL DEFAULT ''",
      "chromium_runtime TEXT NOT NULL DEFAULT ''",
      "chromium_version TEXT NOT NULL DEFAULT ''",
      "hardware_json TEXT NOT NULL DEFAULT ''",
      "timezone_manual INTEGER NOT NULL DEFAULT 0",
      "display_scale REAL NOT NULL DEFAULT 0",
    ]) {
      try {
        this.db.exec(`ALTER TABLE profiles ADD COLUMN ${col}`);
      } catch {
        /* column already exists */
      }
    }
    // Migration for stores created before the timezone column existed.
    try {
      this.db.exec(`UPDATE profiles SET chromium_runtime = 'mlionix' WHERE chromium_runtime = 'aliasmode'`);
    } catch {
      /* ignore if database is readonly */
    }
    try {
      this.db.exec(`ALTER TABLE profiles ADD COLUMN timezone TEXT NOT NULL DEFAULT ''`);
    } catch {
      /* column already exists */
    }
    // Migration for stores created before the platform column existed.
    try {
      this.db.exec(`ALTER TABLE profiles ADD COLUMN platform TEXT NOT NULL DEFAULT ''`);
    } catch {
      /* column already exists */
    }
    // Separate account and mailbox credentials. Older stores are upgraded in
    // place; blank defaults preserve every existing profile.
    for (const col of ["email TEXT NOT NULL DEFAULT ''", "email_password TEXT NOT NULL DEFAULT ''"]) {
      try {
        this.db.exec(`ALTER TABLE profiles ADD COLUMN ${col}`);
      } catch {
        /* column already exists */
      }
    }
    // Migration for stores created before per-profile extension assignment.
    try {
      this.db.exec(`ALTER TABLE profiles ADD COLUMN extensions_json TEXT NOT NULL DEFAULT '[]'`);
    } catch {
      /* column already exists */
    }
    // Migration for stores created before per-profile custom tags.
    try {
      this.db.exec(`ALTER TABLE profiles ADD COLUMN tags_json TEXT NOT NULL DEFAULT '[]'`);
    } catch {
      /* column already exists */
    }
    // Invalid legacy proxies are quarantined instead of making every profile
    // read fail or being silently converted into a direct/no-proxy launch.
    try {
      this.db.exec(`ALTER TABLE profiles ADD COLUMN proxy_error TEXT`);
    } catch {
      /* column already exists */
    }
    // Migration for stores predating the operator-chosen "custom NO." serial.
    try {
      this.db.exec(`ALTER TABLE profiles ADD COLUMN custom_no TEXT NOT NULL DEFAULT ''`);
    } catch {
      /* column already exists */
    }
    // Migrations for the full-fidelity identity export. platform_os makes the
    // desktop platform an explicit stored value instead of one inferred from
    // the UA (a blank UA previously meant no --fingerprint-platform flag at
    // all, so the browser silently inherited the HOST os). The fp_* columns
    // hold the measured fingerprint, the fingerprint an import claimed, and
    // the comparison between them.
    for (const col of [
      "platform_os TEXT NOT NULL DEFAULT ''",
      "window_appearance TEXT NOT NULL DEFAULT ''",
      "webrtc_mode TEXT NOT NULL DEFAULT ''",
      "privacy_controls_json TEXT NOT NULL DEFAULT ''",
      "locale TEXT NOT NULL DEFAULT ''",
      "fp_observed_json TEXT NOT NULL DEFAULT ''",
      "fp_expected_json TEXT NOT NULL DEFAULT ''",
      "fp_verdict_json TEXT NOT NULL DEFAULT ''",
      "session_json TEXT NOT NULL DEFAULT ''",
      "session_restore_pending INTEGER NOT NULL DEFAULT 0",
    ]) {
      try {
        this.db.exec(`ALTER TABLE profiles ADD COLUMN ${col}`);
      } catch {
        /* column already exists */
      }
    }
    // Migrations for stores predating the AdsPower-parity bookkeeping columns
    // (created_at: profile creation; last_open_at: most recent launch). Both
    // surface through the AdsPower /api/v1/user/list facade.
    for (const col of [
      "created_at INTEGER NOT NULL DEFAULT 0",
      "last_open_at INTEGER NOT NULL DEFAULT 0",
      "notes TEXT NOT NULL DEFAULT ''",
      "window_bounds_json TEXT NOT NULL DEFAULT ''",
      "proxy_check_json TEXT NOT NULL DEFAULT ''",
      "locale_manual INTEGER NOT NULL DEFAULT 0",
      "startup_mode TEXT NOT NULL DEFAULT ''",
      "startup_urls_json TEXT NOT NULL DEFAULT '[]'",
      "access_control_json TEXT NOT NULL DEFAULT ''",
    ]) {
      try {
        this.db.exec(`ALTER TABLE profiles ADD COLUMN ${col}`);
      } catch {
        /* column already exists */
      }
    }
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS saved_proxies (
        id TEXT PRIMARY KEY,
        type TEXT NOT NULL DEFAULT 'http',
        host TEXT NOT NULL,
        port TEXT NOT NULL,
        user TEXT NOT NULL DEFAULT '',
        pass TEXT NOT NULL DEFAULT '',
        refresh_url TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        last_status TEXT NOT NULL DEFAULT 'untested',
        last_ip TEXT NOT NULL DEFAULT '',
        last_country TEXT NOT NULL DEFAULT '',
        last_region TEXT NOT NULL DEFAULT '',
        last_city TEXT NOT NULL DEFAULT '',
        last_checked_at INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS profile_notes_local (
        profile_id TEXT PRIMARY KEY,
        notes TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS ui_preferences (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS ephemeral_sessions (
        session_id TEXT PRIMARY KEY,
        profile_id TEXT NOT NULL,
        name TEXT NOT NULL DEFAULT '',
        task_id TEXT NOT NULL DEFAULT '',
        engine TEXT NOT NULL DEFAULT 'chromium',
        backing_type TEXT NOT NULL DEFAULT 'isolated_disk',
        storage_root TEXT NOT NULL,
        status TEXT NOT NULL,
        delete_on_stop INTEGER NOT NULL DEFAULT 1,
        ttl_seconds INTEGER NOT NULL DEFAULT 1800,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        stopped_at INTEGER NOT NULL DEFAULT 0,
        purged_at INTEGER NOT NULL DEFAULT 0,
        pid INTEGER NOT NULL DEFAULT 0,
        debug_port INTEGER NOT NULL DEFAULT 0,
        proxy_label TEXT NOT NULL DEFAULT '',
        attached_secret_count INTEGER NOT NULL DEFAULT 0,
        retry_count INTEGER NOT NULL DEFAULT 0,
        last_error TEXT NOT NULL DEFAULT '',
        receipt_id TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS ephemeral_cleanup_receipts (
        receipt_id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL,
        status TEXT NOT NULL,
        purged_at INTEGER NOT NULL,
        residue_scan TEXT NOT NULL,
        deleted_categories_json TEXT NOT NULL DEFAULT '[]',
        failed_categories_json TEXT NOT NULL DEFAULT '[]',
        residual_paths_count INTEGER NOT NULL DEFAULT 0,
        backing_type TEXT NOT NULL DEFAULT 'isolated_disk',
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS temp_env_secrets (
        secret_id TEXT PRIMARY KEY,
        type TEXT NOT NULL,
        label TEXT NOT NULL DEFAULT '',
        scope TEXT NOT NULL DEFAULT '',
        owner_task_id TEXT NOT NULL DEFAULT '',
        target_kind TEXT NOT NULL DEFAULT 'none',
        target_id TEXT NOT NULL DEFAULT '',
        dispose_policy TEXT NOT NULL DEFAULT 'after_success',
        max_reads INTEGER NOT NULL DEFAULT 1,
        read_count INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'AVAILABLE',
        version INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        consumed_at INTEGER NOT NULL DEFAULT 0,
        disposed_at INTEGER NOT NULL DEFAULT 0,
        dispose_reason TEXT NOT NULL DEFAULT '',
        receipt_id TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS temp_env_audit_events (
        event_id TEXT PRIMARY KEY,
        resource_kind TEXT NOT NULL,
        resource_id TEXT NOT NULL,
        action TEXT NOT NULL,
        actor TEXT NOT NULL DEFAULT 'ui',
        request_id TEXT NOT NULL DEFAULT '',
        idempotency_key TEXT NOT NULL DEFAULT '',
        result TEXT NOT NULL,
        detail_code TEXT NOT NULL DEFAULT '',
        receipt_id TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS temp_env_sessions (
        session_id TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        os TEXT NOT NULL DEFAULT 'win',
        engine TEXT NOT NULL DEFAULT 'chromium',
        headless INTEGER NOT NULL DEFAULT 0,
        proxy_summary TEXT NOT NULL DEFAULT '',
        proxy_json TEXT NOT NULL DEFAULT '',
        startup_urls_count INTEGER NOT NULL DEFAULT 0,
        user_data_dir TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'LAUNCHING',
        pid INTEGER NOT NULL DEFAULT 0,
        debug_port INTEGER NOT NULL DEFAULT 0,
        ws_url TEXT NOT NULL DEFAULT '',
        pinned_fingerprint_json TEXT NOT NULL DEFAULT '{}',
        geoip_alignment_json TEXT NOT NULL DEFAULT '{}',
        self_check_json TEXT NOT NULL DEFAULT '{}',
        cleanup_verified INTEGER NOT NULL DEFAULT 0,
        cleanup_error TEXT NOT NULL DEFAULT '',
        converted_profile_id TEXT NOT NULL DEFAULT '',
        idle_ttl_ms INTEGER NOT NULL DEFAULT 0,
        last_active_at INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        closed_at INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS temp_env_cleanup_queue (
        id TEXT PRIMARY KEY,
        session_id TEXT NOT NULL DEFAULT '',
        dir_path TEXT NOT NULL,
        reason TEXT NOT NULL DEFAULT '',
        attempts INTEGER NOT NULL DEFAULT 0,
        last_error TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS dev_idempotency_receipts (
        idempotency_key TEXT PRIMARY KEY,
        method TEXT NOT NULL,
        path TEXT NOT NULL,
        body_hash TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        response_json TEXT NOT NULL,
        retry_safe INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS dev_audit_events (
        event_id TEXT PRIMARY KEY,
        source TEXT NOT NULL,
        actor TEXT NOT NULL DEFAULT '',
        action TEXT NOT NULL,
        resource TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL,
        error_code TEXT NOT NULL DEFAULT '',
        request_id TEXT NOT NULL DEFAULT '',
        idempotency_key TEXT NOT NULL DEFAULT '',
        detail_json TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_dev_audit_created ON dev_audit_events(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_dev_audit_source_created ON dev_audit_events(source, created_at DESC);
      CREATE TABLE IF NOT EXISTS scheduled_plans (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        definition_revision INTEGER NOT NULL DEFAULT 1,
        status TEXT NOT NULL DEFAULT 'active',
        schedule_json TEXT NOT NULL,
        run_location TEXT NOT NULL DEFAULT 'local',
        environment_mode TEXT NOT NULL DEFAULT 'local-browser',
        execution_mode TEXT NOT NULL DEFAULT 'parallel',
        target_environments_json TEXT NOT NULL DEFAULT '[]',
        instruction TEXT NOT NULL,
        missed_policy TEXT NOT NULL DEFAULT 'skip',
        timezone TEXT NOT NULL DEFAULT 'UTC',
        next_run_at_ms INTEGER,
        last_run_at_ms INTEGER,
        last_run_status TEXT NOT NULL DEFAULT '',
        last_error_code TEXT NOT NULL DEFAULT '',
        last_error_message TEXT NOT NULL DEFAULT '',
        created_at_ms INTEGER NOT NULL,
        updated_at_ms INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS scheduled_plan_runs (
        run_id TEXT PRIMARY KEY,
        plan_id TEXT NOT NULL,
        plan_name TEXT NOT NULL,
        trigger_kind TEXT NOT NULL DEFAULT 'scheduled',
        status TEXT NOT NULL DEFAULT 'running',
        started_at_ms INTEGER NOT NULL,
        completed_at_ms INTEGER,
        conversation_ids_json TEXT NOT NULL DEFAULT '[]',
        error_code TEXT NOT NULL DEFAULT '',
        error_message TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS idx_scheduled_plan_runs_plan ON scheduled_plan_runs(plan_id, started_at_ms DESC);
    `);
    for (const column of [
      "engine TEXT NOT NULL DEFAULT 'chromium'",
      "idle_ttl_ms INTEGER NOT NULL DEFAULT 0",
      "last_active_at INTEGER NOT NULL DEFAULT 0",
    ]) {
      try {
        this.db.exec(`ALTER TABLE temp_env_sessions ADD COLUMN ${column}`);
      } catch {
        /* column already exists */
      }
    }
    // Lossless SQLite migration: rename legacy burn_secrets / burn_audit_events -> temp_env_secrets / temp_env_audit_events
    try {
      const legacySecrets = this.db.query<{ name: string }, []>(
        `SELECT name FROM sqlite_master WHERE type='table' AND name='burn_secrets'`,
      ).get();
      if (legacySecrets) {
        this.db.exec(`
          INSERT OR IGNORE INTO temp_env_secrets (
            secret_id, type, label, scope, owner_task_id, target_kind, target_id,
            dispose_policy, max_reads, read_count, status, version,
            created_at, expires_at, consumed_at, disposed_at, dispose_reason, receipt_id
          )
          SELECT
            secret_id, type, label, scope, owner_task_id, target_kind, target_id,
            burn_policy, max_reads, read_count,
            CASE status
              WHEN 'BURN_PENDING' THEN 'DISPOSE_PENDING'
              WHEN 'BURNED' THEN 'DISPOSED'
              WHEN 'BURN_RETRY' THEN 'DISPOSE_RETRY'
              WHEN 'BURN_FAILED' THEN 'DISPOSE_FAILED'
              ELSE status
            END,
            version, created_at, expires_at, consumed_at, burned_at, burn_reason, receipt_id
          FROM burn_secrets;
          DROP TABLE burn_secrets;
        `);
      }
      const legacyAudit = this.db.query<{ name: string }, []>(
        `SELECT name FROM sqlite_master WHERE type='table' AND name='burn_audit_events'`,
      ).get();
      if (legacyAudit) {
        this.db.exec(`
          INSERT OR IGNORE INTO temp_env_audit_events (
            event_id, resource_kind, resource_id, action, actor, request_id,
            idempotency_key, result, detail_code, receipt_id, created_at
          )
          SELECT
            event_id, resource_kind, resource_id, action, actor, request_id,
            idempotency_key, result, detail_code, receipt_id, created_at
          FROM burn_audit_events;
          DROP TABLE burn_audit_events;
        `);
      }
    } catch {}
    for (const col of [
      "last_region TEXT NOT NULL DEFAULT ''",
      "last_city TEXT NOT NULL DEFAULT ''",
    ]) {
      try {
        this.db.exec(`ALTER TABLE saved_proxies ADD COLUMN ${col}`);
      } catch {
        /* column already exists */
      }
    }
    this.completeClosedFingerprints();
  }

  private completeClosedFingerprints(profileId?: string): void {
    this.transaction(() => {
      const rows = this.db.query<any, [string | null]>(
        `SELECT * FROM profiles WHERE (?1 IS NULL OR id = ?1)
         AND id NOT IN (SELECT profile_id FROM launches)
         AND (locale = '' OR engine = 'firefox')`,
      ).all(profileId ?? null);
      const update = this.db.query("UPDATE profiles SET locale = ?, firefox_config_json = ?, ua = ? WHERE id = ?");
      for (const row of rows) {
        // Corrupt identities must still fail when read, not prevent the whole store from opening.
        let profile: Profile;
        try { profile = completeProfileFingerprint(rowToProfile(row)); } catch { continue; }
        const firefox = profile.firefox ? JSON.stringify(profile.firefox) : "";
        // A Firefox engine update also changes the version in the user agent.
        if (profile.locale !== row.locale || firefox !== row.firefox_config_json || profile.ua !== row.ua) {
          update.run(profile.locale!, firefox, profile.ua, profile.id);
        }
      }
    })();
  }

  checkpointWal(mode: "PASSIVE" | "TRUNCATE" = "PASSIVE"): void {
    try {
      this.db.exec(`PRAGMA wal_checkpoint(${mode});`);
    } catch {
      // Best-effort WAL compaction; ignore transient busy/readonly states.
    }
    this.maybeAutoBackup(true);
  }

  close(): void {
    this.checkpointWal("TRUNCATE");
    this.db.close();
  }

  /**
   * Use this in place of bun:sqlite's db.transaction(). That API prepares
   * statements that close() never finalizes, so the database file stays open
   * after close() and Windows refuses to delete or rename it. Nested calls
   * become savepoints, as they do there.
   */
  private transaction<A extends unknown[], T>(fn: (...args: A) => T): (...args: A) => T {
    return (...args) => {
      const nested = this.db.inTransaction;
      this.db.exec(nested ? "SAVEPOINT store_tx" : "BEGIN");
      try {
        const result = fn(...args);
        this.db.exec(nested ? "RELEASE store_tx" : "COMMIT");
        return result;
      } catch (error) {
        // SQLite has already ended the transaction after some errors.
        if (this.db.inTransaction) this.db.exec(nested ? "ROLLBACK TO store_tx; RELEASE store_tx" : "ROLLBACK");
        throw error;
      }
    };
  }

  /** Insert or replace a profile's identity. Preserves the existing seeded flag. */
  upsertProfile(p: Profile): void {
    // Defense in depth for direct hub/API/remote callers that bypass the import
    // parser. Invalid full-profile JSON must never reach persistent identity.
    assertValidProfile(p);
    const existing = this.db
      .query<{ seeded: number; trashed_at: number; engine: unknown; chromium_runtime: unknown; chromium_version: unknown; hardware_json: string; locale: string }, [string]>("SELECT seeded, trashed_at, engine, chromium_runtime, chromium_version, hardware_json, locale FROM profiles WHERE id = ?")
      .get(p.id);
    if (!p.locale && existing?.locale) p = { ...p, locale: existing.locale };
    // The runtime is fixed at creation. An edit or re-import that omits it keeps it.
    const storedRuntime = existing ? normalizeChromiumRuntime(existing.chromium_runtime, storedProfileEngine(existing.engine)) : undefined;
    if (!p.chromiumRuntime && storedRuntime) p = { ...p, chromiumRuntime: storedRuntime };
    const storedVersion = existing && typeof existing.chromium_version === "string" ? existing.chromium_version.trim() : "";
    // An edit or re-import that omits stored hardware keeps it. setHardware clears it.
    const storedHardware = existing?.hardware_json || "";
    if (!p.hardware && storedHardware) p = { ...p, hardware: JSON.parse(storedHardware) };
    if (!this.getLaunch(p.id)) p = completeProfileFingerprint(p);
    const browser = normalizeProfileEngine(p.engine, p.firefox);
    if (p.proxy && p.proxyError) throw new Error("profile cannot contain both a valid proxy and a proxy quarantine error");
    const proxy = p.proxyError ? null : normalizeProxySpec(p.proxy);
    const proxyError = p.proxyError?.trim() ?? "";
    if (existing?.trashed_at) throw new Error("Profile is in Trash; restore it before importing or editing it");
    if (existing && storedProfileEngine(existing.engine) !== browser.engine) {
      throw new Error("profile engine cannot change in place");
    }
    const chromiumRuntime = normalizeChromiumRuntime(p.chromiumRuntime, browser.engine);
    if (existing && storedRuntime !== chromiumRuntime) {
      throw new Error("profile Chromium runtime cannot change in place");
    }
    const chromiumVersion = browser.engine === "chromium" && chromiumRuntime === "mlionix"
      ? (p.chromiumVersion !== undefined ? p.chromiumVersion.trim() : storedVersion)
      : "";
    const hardware = normalizeProfileHardware(p.hardware);
    const hardwareJson = hardware ? JSON.stringify(hardware) : "";
    const seeded = existing ? existing.seeded : p.seeded ? 1 : 0;
    this.db
      .query(
        `INSERT INTO profiles
           (id, engine, chromium_runtime, chromium_version, hardware_json, firefox_config_json, acc_id, name, "group", platform, username, password, email, email_password, twofa, proxy_json, proxy_error, extensions_json, tags_json, notes, custom_no, ua, timezone, timezone_manual, locale, locale_manual, startup_mode, startup_urls_json, access_control_json,
            screen_width, screen_height, fingerprint_seed, platform_os, window_appearance, webrtc_mode, privacy_controls_json, fp_observed_json, fp_expected_json, fp_verdict_json, cookies_json, seeded, created_at)
         -- fp_verdict_json is literal '': a verdict is a COMPUTED fact, written
         -- only by saveObservedFingerprint from a real measurement. If a caller
         -- could supply one, an import could hand itself a "verified" badge and
         -- the badge would mean nothing.
         VALUES ($id,$engine,$chromiumRuntime,$chromiumVersion,$hardware,$firefox,$acc,$name,$group,$platform,$user,$pass,$email,$emailPass,$twofa,$proxy,$proxyError,$ext,$tags,$notes,$customNo,$ua,$tz,$tzManual,$locale,$localeManual,$startupMode,$startupUrls,$accessControl,$w,$h,$seed,$platformOs,$windowAppearance,$webRtcMode,$privacyControls,$fpObserved,$fpExpected,'',$cookies,$seeded,$created)
         ON CONFLICT(id) DO UPDATE SET
           engine=$engine, chromium_version=$chromiumVersion, firefox_config_json=$firefox, hardware_json=$hardware, timezone_manual=$tzManual,
           locale_manual=$localeManual, startup_mode=$startupMode, startup_urls_json=$startupUrls, access_control_json=$accessControl,
           acc_id=$acc, name=$name, "group"=$group, platform=$platform, username=$user, password=$pass,
           email=$email, email_password=$emailPass, twofa=$twofa,
           -- An unrelated edit to a quarantined profile must preserve the raw
           -- legacy proxy for operator recovery. A valid replacement or an
           -- explicit clear removes the quarantine and writes the new value.
           proxy_json = CASE WHEN $proxyError <> '' THEN proxy_json ELSE $proxy END,
           proxy_error = CASE WHEN $proxyError <> '' THEN $proxyError ELSE NULL END,
           proxy_check_json = CASE
             WHEN $proxyError <> '' THEN proxy_check_json
             WHEN proxy_json IS $proxy THEN proxy_check_json
             ELSE ''
           END,
           extensions_json=$ext, tags_json=$tags, notes=$notes, custom_no=$customNo, ua=$ua,
           -- Timezone on re-import:
           --   * new lookup resolved one ($tz<>'')       -> use it
           --   * else proxy UNCHANGED                     -> keep stored value
           --     (a transient ip-api failure must not erase a still-valid tz)
           --   * else proxy changed/removed + no new tz   -> clear it
           --     (keeping it would emit --fingerprint-timezone for a proxy the
           --      profile no longer uses — a worse mismatch than the default).
           -- In ON CONFLICT DO UPDATE the bare column (proxy_json) is the OLD
           -- row value; $proxy is the incoming value. IS is null-safe.
           timezone = CASE
             WHEN $tz <> '' THEN $tz
             WHEN $proxyError <> '' THEN timezone
             WHEN proxy_json IS $proxy THEN timezone
             ELSE ''
           END,
           screen_width=$w, screen_height=$h, locale=$locale,
           fingerprint_seed=$seed, platform_os=$platformOs, window_appearance=$windowAppearance, webrtc_mode=$webRtcMode, privacy_controls_json=$privacyControls,
           -- An ordinary profile edit carries no capture. Preserving the stored
           -- one keeps a rename from erasing a measurement that is still true.
           fp_observed_json = CASE WHEN $fpObserved <> '' THEN $fpObserved ELSE fp_observed_json END,
           fp_expected_json = CASE WHEN $fpExpected <> '' THEN $fpExpected ELSE fp_expected_json END,
           -- A CHANGED expectation invalidates the verdict: one computed
           -- against the previous expectation must never be read as if it
           -- applied to this one. An unrelated edit (a rename, a group move)
           -- re-sends the same expectation and keeps its verdict. As everywhere
           -- in this clause, the bare column is the OLD row value.
           fp_verdict_json  = CASE
             WHEN $fpExpected <> '' AND $fpExpected IS NOT fp_expected_json THEN ''
             ELSE fp_verdict_json
           END,
           cookies_json=$cookies`,
      )
      .run({
        $id: p.id,
        $engine: browser.engine,
        $chromiumRuntime: chromiumRuntime ?? "",
        $chromiumVersion: chromiumVersion,
        $hardware: hardwareJson,
        $firefox: browser.firefox ? JSON.stringify(browser.firefox) : "",
        $acc: p.accId,
        $name: p.name,
        $group: p.group,
        $platform: p.platform ?? "",
        $user: p.username,
        $pass: p.password,
        $email: p.email ?? "",
        $emailPass: p.emailPassword ?? "",
        $twofa: p.twofa,
        $proxy: proxy ? JSON.stringify(proxy) : null,
        $proxyError: proxyError || null,
        $ext: JSON.stringify(p.extensions ?? []),
        $tags: JSON.stringify(p.tags ?? []),
        $notes: p.notes ?? "",
        $customNo: p.customNo ?? "",
        $ua: p.ua,
        $tz: p.timezone ?? "",
        $tzManual: p.timezoneManual ? 1 : 0,
        $locale: p.locale ?? "",
        $localeManual: p.localeManual ? 1 : 0,
        $startupMode: p.startupMode ?? "",
        $startupUrls: JSON.stringify(p.startupUrls ?? []),
        $accessControl: p.accessControl ? JSON.stringify(p.accessControl) : "",
        $w: p.screenWidth,
        $h: p.screenHeight,
        $seed: p.fingerprintSeed,
        $platformOs: p.platformOs ?? "",
        $windowAppearance: p.windowAppearance ?? "",
        $webRtcMode: p.webRtcMode ?? "",
        $privacyControls: p.privacyControls ? JSON.stringify(p.privacyControls) : "",
        $fpObserved: p.fpObserved ? JSON.stringify(p.fpObserved) : "",
        $fpExpected: p.fpExpected ? JSON.stringify(p.fpExpected) : "",
        $cookies: JSON.stringify(p.cookies),
        $seeded: seeded,
        // Set on INSERT; preserved on re-import (the ON CONFLICT clause never
        // updates created_at). New profiles get a real timestamp; rows imported
        // before this column stay 0 (creation time was never recorded then).
        $created: Date.now(),
      });
    // An edit or re-import that omits the display scale keeps it; a Cloud copy that carries one sets it.
    if (p.displayScale !== undefined) this.setDisplayScale(p.id, p.displayScale);
    if (p.group) this.registerGroup(p.group);
    this.onProfileSaved?.(p);
  }

  /** Pins the display scale a Chromium 155 profile's pages draw at. */
  setDisplayScale(id: string, scale: number): void {
    this.db.query("UPDATE profiles SET display_scale = ? WHERE id = ?").run(scale, id);
  }

  /** Explicit edits and authoritative restores may clear stored hardware; the engine then chooses. */
  setHardware(id: string, hardware: Profile["hardware"]): void {
    this.db.query("UPDATE profiles SET hardware_json = ? WHERE id = ?").run(hardware ? JSON.stringify(hardware) : "", id);
  }

  /** Explicit edits and authoritative restores may clear a saved timezone. */
  setTimezone(id: string, timezone: string): void {
    this.db.query("UPDATE profiles SET timezone = ? WHERE id = ?").run(timezone, id);
  }

  /** Explicit operator-driven batch kernel switch (Chromium 155 / CloakBrowser / Firefox). */
  setProfileKernel(
    id: string,
    next: {
      engine: ProfileEngine;
      chromiumRuntime?: Profile["chromiumRuntime"];
      chromiumVersion?: string;
      firefox?: Profile["firefox"];
      hardware?: Profile["hardware"];
      ua?: string;
    },
  ): void {
    const browser = normalizeProfileEngine(next.engine, next.firefox);
    const runtime = normalizeChromiumRuntime(next.chromiumRuntime, browser.engine) ?? "";
    const version = browser.engine === "chromium" && runtime === "mlionix" ? (next.chromiumVersion ?? "").trim() : "";
    const hw = next.hardware ? JSON.stringify(normalizeProfileHardware(next.hardware)) : "";
    const ff = browser.firefox ? JSON.stringify(browser.firefox) : "";
    this.db
      .query(
        `UPDATE profiles
            SET engine = ?, chromium_runtime = ?, chromium_version = ?, firefox_config_json = ?, hardware_json = ?,
                ua = ?, fp_observed_json = '', fp_verdict_json = ''
          WHERE id = ? AND trashed_at = 0`,
      )
      .run(browser.engine, runtime, version, ff, hw, next.ua ?? "", id);
  }

  /** Clear cached fingerprint observation/verdict after an explicit random fingerprint refresh. */
  clearObservedFingerprint(id: string): void {
    this.db
      .query(`UPDATE profiles SET fp_observed_json = '', fp_verdict_json = '' WHERE id = ?`)
      .run(id);
  }

  /** Clear cached fingerprint observations/verdicts for many profiles in a single SQLite transaction. */
  clearObservedFingerprints(ids: readonly string[]): void {
    if (!ids.length) return;
    const stmt = this.db.query(`UPDATE profiles SET fp_observed_json = '', fp_verdict_json = '' WHERE id = ?`);
    const apply = this.transaction((list: readonly string[]) => {
      for (const id of list) stmt.run(id);
    });
    apply(ids);
  }

  /** Apply a prevalidated profile batch atomically (all rows or none). */
  upsertProfiles(profiles: Profile[], sessions: ReadonlyMap<string, string> = new Map()): void {
    const apply = this.transaction((items: Profile[]) => {
      for (const profile of items) {
        this.upsertProfile(profile);
        const bundle = sessions.get(profile.id);
        if (bundle !== undefined) {
          this.saveSessionBundle(profile.id, bundle);
          this.db.query(`UPDATE profiles SET session_restore_pending = 1 WHERE id = ?`).run(profile.id);
        }
      }
    });
    apply(profiles);
  }

  getSessionBundle(id: string): string | null {
    return this.db.query<{ session_json: string }, [string]>(
      `SELECT session_json FROM profiles WHERE id = ?`,
    ).get(id)?.session_json || null;
  }

  getPendingSessionBundle(id: string): string | null {
    return this.db.query<{ session_json: string }, [string]>(
      `SELECT session_json FROM profiles WHERE id = ? AND session_restore_pending = 1`,
    ).get(id)?.session_json || null;
  }

  /** Capturing live state must never arm an import restore. */
  saveSessionBundle(id: string, bundle: string): void {
    this.db.query(`UPDATE profiles SET session_json = ? WHERE id = ?`).run(bundle, id);
  }

  markSessionRestored(id: string, bundle: string): void {
    this.db.query(`UPDATE profiles SET session_restore_pending = 0 WHERE id = ? AND session_json = ?`).run(id, bundle);
  }

  getProfile(id: string): Profile | null {
    const row = this.db
      .query<any, [string]>(`SELECT * FROM profiles WHERE id = ? AND trashed_at = 0`)
      .get(id);
    return row ? rowToProfile(row) : null;
  }

  listProfiles(): Profile[] {
    return this.db.query<any, []>(`SELECT * FROM profiles WHERE trashed_at = 0 ORDER BY id`).all().map(rowToProfile);
  }

  /** What a Cloud roster row shows from the local copy, read in one query without parsing whole profiles. */
  listRosterFields(): Map<string, Pick<Profile, "engine" | "chromiumRuntime" | "proxy" | "proxyError">> {
    const rows = this.db.query<any, []>(
      `SELECT id, engine, chromium_runtime, proxy_json, proxy_error FROM profiles WHERE trashed_at = 0`,
    ).all();
    return new Map(rows.map((row) => {
      const engine = storedProfileEngine(row.engine);
      const stored = readStoredProxy(row.proxy_json, row.proxy_error);
      return [row.id, {
        engine,
        ...(engine === "chromium" && (row.chromium_runtime === "mlionix" || row.chromium_runtime === "aliasmode")
          ? { chromiumRuntime: "mlionix" as const }
          : {}),
        proxy: stored.proxy,
        ...(stored.error ? { proxyError: stored.error } : {}),
      }];
    }));
  }

  count(): number {
    return this.db.query<{ n: number }, []>(`SELECT COUNT(*) AS n FROM profiles WHERE trashed_at = 0`).get()!.n;
  }

  isTrashed(id: string): boolean {
    return !!this.db.query(`SELECT 1 FROM profiles WHERE id = ? AND trashed_at > 0`).get(id);
  }

  listTrashed(): Array<{ id: string; name: string; group: string; trashedAt: number }> {
    return this.db.query<{ id: string; name: string; group: string; trashedAt: number }, []>(
      `SELECT id, name, "group", trashed_at AS trashedAt FROM profiles WHERE trashed_at > 0 ORDER BY trashed_at DESC, id`,
    ).all();
  }

  trashProfile(id: string): boolean {
    return this.transaction(() => {
      const changed = this.db.query(`UPDATE profiles SET trashed_at = ? WHERE id = ? AND trashed_at = 0`).run(Date.now(), id);
      if (changed.changes) this.clearAgentTemporary(id);
      return changed.changes > 0;
    })();
  }

  restoreProfile(id: string): boolean {
    return this.transaction(() => {
      const row = this.db.query<{ group: string }, [string]>(
        `SELECT "group" FROM profiles WHERE id = ? AND trashed_at > 0`,
      ).get(id);
      if (!row) return false;
      this.db.query(`UPDATE profiles SET trashed_at = 0 WHERE id = ?`).run(id);
      this.registerGroup(row.group);
      return true;
    })();
  }

  /** Cookies the next launch sets. A cookie with the same name, domain, path and partition replaces the older one. */
  addPendingCookies(id: string, cookies: CookieRecord[]): number {
    return this.transaction(() => {
      const row = this.db.query<{ pending_cookies_json: string }, [string]>(
        `SELECT pending_cookies_json FROM profiles WHERE id = ? AND trashed_at = 0`,
      ).get(id);
      if (!row) throw new Error(`Unknown profile: ${id}`);
      const merged = mergeCookies(safeParse<CookieRecord[]>(row.pending_cookies_json, []), cookies);
      this.db.query(`UPDATE profiles SET pending_cookies_json = ? WHERE id = ?`).run(JSON.stringify(merged), id);
      return merged.length;
    })();
  }

  getPendingCookies(id: string): CookieRecord[] {
    const row = this.db.query<{ pending_cookies_json: string }, [string]>(
      `SELECT pending_cookies_json FROM profiles WHERE id = ?`,
    ).get(id);
    return row ? safeParse<CookieRecord[]>(row.pending_cookies_json, []) : [];
  }

  /** Remove the pending cookies a launch set. Cookies added during that launch stay pending. */
  clearPendingCookies(id: string, applied: CookieRecord[]): void {
    this.transaction(() => {
      const done = new Set(applied.map((cookie) => JSON.stringify(cookie)));
      const left = this.getPendingCookies(id).filter((cookie) => !done.has(JSON.stringify(cookie)));
      this.db.query(`UPDATE profiles SET pending_cookies_json = ? WHERE id = ?`).run(JSON.stringify(left), id);
    })();
  }

  /** Pending cookie count per profile with any. */
  pendingCookieCounts(): Map<string, number> {
    return new Map(this.db.query<{ id: string; n: number }, []>(
      `SELECT id, json_array_length(pending_cookies_json) AS n FROM profiles WHERE pending_cookies_json <> '[]'`,
    ).all().map((row) => [row.id, row.n] as const));
  }

  markSeeded(id: string): void {
    this.db.query(`UPDATE profiles SET seeded = 1 WHERE id = ?`).run(id);
  }

  /**
   * Record a capture and, when there was something to check it against, the
   * verdict. Deliberately narrow: this is the launch path's only write, and it
   * must not be able to touch identity, credentials or the expectation.
   */
  saveObservedFingerprint(
    profileId: string,
    observed: ObservedFingerprint,
    verdict: FingerprintVerdict | null,
  ): void {
    this.db
      .query(`UPDATE profiles SET fp_observed_json = ?, fp_verdict_json = ? WHERE id = ?`)
      .run(JSON.stringify(observed), verdict ? JSON.stringify(verdict) : "", profileId);
  }

  /** Delete a profile and its launch row. Returns true if a row was removed. */
  deleteProfile(id: string): boolean {
    this.db.query(`DELETE FROM launches WHERE profile_id = ?`).run(id);
    this.db.query(`DELETE FROM agent_temporary_profiles WHERE profile_id = ?`).run(id);
    const res = this.db.query(`DELETE FROM profiles WHERE id = ?`).run(id);
    return Number(res.changes) > 0;
  }

  markAgentTemporary(profileId: string): void {
    assertSafeProfileId(profileId);
    this.db.query(
      `INSERT INTO agent_temporary_profiles (profile_id, created_at) VALUES (?, ?)
       ON CONFLICT(profile_id) DO NOTHING`,
    ).run(profileId, Date.now());
  }

  clearAgentTemporary(profileId: string): void {
    this.db.query(`DELETE FROM agent_temporary_profiles WHERE profile_id = ?`).run(profileId);
  }

  listAgentTemporary(): string[] {
    return this.db
      .query<{ profile_id: string }, []>(`SELECT profile_id FROM agent_temporary_profiles ORDER BY created_at, profile_id`)
      .all()
      .map((row) => row.profile_id);
  }

  /**
   * Reassign profiles to a group and materialize that group's extension defaults.
   * Unknown ids and profiles already in the destination are ignored.
   */
  setGroup(ids: string[], group: string): number {
    if (ids.length === 0) return 0;
    const destination = group.trim();
    const move = this.transaction((profileIds: string[]) => {
      if (destination) this.registerGroup(destination);
      let changed = 0;
      for (const id of profileIds) {
        const profile = this.getProfile(id);
        if (!profile || profile.group === destination) continue;
        const previousGroup = profile.group;
        profile.group = destination;
        this.applyGroupExtensionDefaults(profile, previousGroup, false);
        this.upsertProfile(profile);
        changed++;
      }
      return changed;
    });
    return move(ids);
  }

  /** Register a group so it persists (and stays listed) with zero profiles. */
  registerGroup(name: string): void {
    const n = name.trim();
    if (n) this.db.query(`INSERT OR IGNORE INTO groups (name) VALUES (?)`).run(n);
  }

  listFolders(): Array<{ name: string; parentName: string | null; label: string }> {
    return this.db.query<{ name: string; parentName: string | null; label: string }, []>(
      `SELECT name, parent_name AS parentName, COALESCE(label, name) AS label FROM groups ORDER BY name`,
    ).all();
  }

  createGroup(label: string, parentName: string | null = null): { name: string; parentName: string | null; label: string } {
    const value = label.trim();
    if (!value) throw new Error("group name required");
    return this.transaction(() => {
      const folders = this.listFolders();
      if (parentName !== null && !folders.some((folder) => folder.name === parentName)) throw new Error("parent folder not found");
      const name = parentName === null ? value : `${parentName}/${value}`;
      const existing = folders.find((folder) => folder.name === name);
      if (existing && (existing.parentName !== parentName || existing.label !== value)) throw new Error("folder already exists");
      if (!existing) this.db.query(`INSERT INTO groups (name, parent_name, label) VALUES (?, ?, ?)`).run(name, parentName, value);
      return { name, parentName, label: value };
    })();
  }

  private rewriteGroup(from: string, label: string, parentName?: string | null): { moved: number; name: string } {
    return this.transaction(() => {
      const folders = this.listFolders();
      const branch = folderTree(folders).filter((folder) => folder.name === from || folder.ancestors.includes(from));
      const root = branch[0];
      if (!root) throw new Error("folder not found");
      const parent = parentName === undefined ? root.parentName : parentName;
      if (!label.trim()) throw new Error("group name required");
      if (parent !== null && (!folders.some((folder) => folder.name === parent) || branch.some((folder) => folder.name === parent))) {
        throw new Error("invalid parent folder");
      }
      const names = new Map<string, string>();
      for (const folder of branch) {
        const nextParent = folder === root ? parent : names.get(folder.parentName!)!;
        const nextLabel = folder === root ? label.trim() : folder.label;
        names.set(folder.name, nextParent === null ? nextLabel : `${nextParent}/${nextLabel}`);
      }
      const targets = new Set(names.values());
      if (targets.size !== names.size || folders.some((folder) => !names.has(folder.name) && targets.has(folder.name))) throw new Error("folder already exists");
      let moved = 0;
      const temporary = new Map(branch.map((folder) => [folder.name, `folder-move-${crypto.randomUUID()}`]));
      for (const folder of branch) {
        const temp = temporary.get(folder.name)!;
        this.db.query(`UPDATE groups SET name = ? WHERE name = ?`).run(temp, folder.name);
        this.db.query(`UPDATE groups SET parent_name = ? WHERE parent_name = ?`).run(temp, folder.name);
        moved += this.db.query(`UPDATE profiles SET "group" = ? WHERE "group" = ?`).run(temp, folder.name).changes;
      }
      for (const folder of branch) {
        const name = names.get(folder.name)!;
        const temp = temporary.get(folder.name)!;
        this.db.query(`UPDATE groups SET name = ?, parent_name = ?, label = ? WHERE name = ?`)
          .run(name, folder === root ? parent : names.get(folder.parentName!)!, folder === root ? label.trim() : folder.label, temp);
        this.db.query(`UPDATE groups SET parent_name = ? WHERE parent_name = ?`).run(name, temp);
        this.db.query(`UPDATE profiles SET "group" = ? WHERE "group" = ?`).run(name, temp);
      }
      return { moved, name: names.get(from)! };
    })();
  }

  moveGroup(name: string, parentName: string | null): { name: string; parentName: string | null; label: string } {
    const folder = this.listFolders().find((item) => item.name === name);
    if (!folder) throw new Error("folder not found");
    const result = this.rewriteGroup(name, folder.label, parentName);
    return { name: result.name, parentName, label: folder.label };
  }

  getGroupExtensionDefaults(name: string): string[] {
    const n = name.trim();
    if (!n) return [];
    const row = this.db
      .query<{ extensions: string }, [string]>(
        `SELECT extension_defaults_json AS extensions FROM groups WHERE name = ?`,
      )
      .get(n);
    return normalizeExtensionIds(safeParse<string[]>(row?.extensions, []));
  }

  listGroupExtensionDefaults(): Array<{ name: string; extensions: string[] }> {
    return this.listGroups().map((name) => ({
      name,
      extensions: this.getGroupExtensionDefaults(name),
    }));
  }

  /** Replace a group's default and every current member's materialized assignment. */
  setGroupExtensionDefaults(name: string, extensionIds: string[]): number {
    const group = name.trim();
    if (!group) throw new Error("group name required");
    const defaultExtensions = normalizeExtensionIds(extensionIds);
    const apply = this.transaction(() => {
      this.registerGroup(group);
      this.db.query(`UPDATE groups SET extension_defaults_json = ? WHERE name = ?`)
        .run(JSON.stringify(defaultExtensions), group);
      let changed = 0;
      for (const profile of this.listProfiles()) {
        if (profile.group !== group) continue;
        if (sameStrings(profile.extensions ?? [], defaultExtensions)) continue;
        profile.extensions = [...defaultExtensions];
        this.upsertProfile(profile);
        changed++;
      }
      return changed;
    });
    return apply();
  }

  /** Apply a named destination's default unless assignments were explicitly supplied. */
  applyGroupExtensionDefaults(profile: Profile, previousGroup: string | null, extensionsExplicit: boolean): void {
    const destination = profile.group.trim();
    if (extensionsExplicit || !destination || previousGroup?.trim() === destination) return;
    profile.extensions = this.getGroupExtensionDefaults(destination);
  }

  /**
   * Rename a group: move every member profile from `from` to `to`, and migrate
   * its defaults. Existing flat leaf groups retain their legacy merge behavior.
   */
  renameGroup(from: string, to: string): number {
    const source = from.trim(), destination = to.trim();
    if (!source || !destination || source === destination) return 0;
    const folders = this.listFolders();
    const sourceFolder = folders.find((folder) => folder.name === source);
    if (!sourceFolder) return 0;
    const destinationFolder = folders.find((folder) => folder.name === destination);
    if (!destinationFolder || sourceFolder.parentName !== null || destinationFolder.parentName !== null ||
        folders.some((folder) => folder.parentName === source || folder.parentName === destination)) {
      return this.rewriteGroup(source, destination).moved;
    }
    const rename = this.transaction(() => {
      const destinationExists = !!this.db
        .query<{ found: number }, [string]>(`SELECT 1 AS found FROM groups WHERE name = ?`)
        .get(destination);
      if (!destinationExists) {
        this.db.query(`INSERT INTO groups (name, extension_defaults_json) VALUES (?, ?)`)
          .run(destination, JSON.stringify(this.getGroupExtensionDefaults(source)));
      }
      const res = this.db.query(`UPDATE profiles SET "group" = ? WHERE "group" = ? AND trashed_at = 0`)
        .run(destination, source);
      this.db.query(`DELETE FROM groups WHERE name = ?`).run(source);
      return Number(res.changes);
    });
    return rename();
  }

  /**
   * Delete a group. Members aren't deleted — they're moved to "ungrouped" (empty
   * group), matching AdsPower. Materialized extension assignments are preserved.
   */
  deleteGroup(name: string): number {
    const n = name.trim();
    const remove = this.transaction(() => {
      if (this.db.query(`SELECT 1 FROM groups WHERE parent_name = ?`).get(n)) throw new Error("Move or delete subfolders first.");
      const res = this.db.query(`UPDATE profiles SET "group" = '' WHERE "group" = ? AND trashed_at = 0`).run(n);
      this.db.query(`DELETE FROM groups WHERE name = ?`).run(n);
      return Number(res.changes);
    });
    return remove();
  }

  /** Distinct group names: the registry unioned with any labels live on profiles. */
  listGroups(): string[] {
    return this.db
      .query<{ name: string }, []>(
        `SELECT name FROM groups WHERE name <> ''
         UNION SELECT DISTINCT "group" FROM profiles WHERE "group" <> '' AND trashed_at = 0
         ORDER BY name`,
      )
      .all()
      .map((r) => r.name);
  }

  /** Set a profile's display name (AdsPower user/update). No-op for unknown ids. */
  rename(id: string, name: string): void {
    this.db.query(`UPDATE profiles SET name = ? WHERE id = ? AND trashed_at = 0`).run(name, id);
  }

  // --- Extensions ----------------------------------------------------------

  private rowToExtension(r: any): ExtensionRecord {
    const scopeMode = r.scope_mode === "all" || r.scope_mode === "groups" || r.scope_mode === "platforms" || r.scope_mode === "profiles"
      ? r.scope_mode
      : "profiles";
    const tempScopeMode: ExtensionTempScopeMode =
      r.temp_scope_mode === "all" || r.temp_scope_mode === "profiles" || r.temp_scope_mode === "none"
        ? r.temp_scope_mode
        : "none";
    const sourceType = r.source_type === "chrome_store" || r.source_type === "amo" || r.source_type === "upload"
      ? r.source_type
      : "upload";
    const pinPolicy = r.pin_policy === "pin" || r.pin_policy === "unpin" || r.pin_policy === "none"
      ? r.pin_policy
      : "none";
    const enablePolicy = r.enable_policy === "auto_enable" || r.enable_policy === "auto_disable" || r.enable_policy === "none"
      ? r.enable_policy
      : "none";
    return {
      id: String(r.id),
      name: String(r.name ?? ""),
      loadDir: String(r.load_dir ?? ""),
      version: String(r.version ?? ""),
      description: String(r.description ?? ""),
      provider: String(r.provider ?? ""),
      sourceType,
      sourceUrl: String(r.source_url ?? ""),
      chromiumId: String(r.chromium_id ?? ""),
      enabled: Number(r.enabled ?? 1) !== 0,
      scopeMode,
      scopeValues: normalizeExtensionIds(safeParse<string[]>(r.scope_values_json, [])),
      tempScopeMode,
      tempScopeValues: normalizeExtensionIds(safeParse<string[]>(r.temp_scope_values_json, [])),
      pinPolicy,
      enablePolicy,
      createdAt: Number(r.created_at ?? 0),
    };
  }

  /** Register (or upgrade in-place, preserving user scope/settings) an extension. */
  addExtension(ext: {
    id: string;
    name: string;
    loadDir: string;
    version?: string;
    description?: string;
    provider?: string;
    sourceType?: ExtensionSourceType;
    sourceUrl?: string;
    chromiumId?: string;
    enabled?: boolean;
    scopeMode?: ExtensionScopeMode;
    scopeValues?: string[];
    tempScopeMode?: ExtensionTempScopeMode;
    tempScopeValues?: string[];
    pinPolicy?: ExtensionPinPolicy;
    enablePolicy?: ExtensionEnablePolicy;
  }): void {
    this.db
      .query(
        `INSERT INTO extensions (
           id, name, load_dir, version, description, provider, source_type, source_url,
           chromium_id, enabled, scope_mode, scope_values_json, temp_scope_mode, temp_scope_values_json,
           pin_policy, enable_policy, created_at
         ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
         ON CONFLICT(id) DO UPDATE SET
           name=excluded.name,
           load_dir=excluded.load_dir,
           version=CASE WHEN excluded.version <> '' THEN excluded.version ELSE extensions.version END,
           description=CASE WHEN excluded.description <> '' THEN excluded.description ELSE extensions.description END,
           provider=CASE WHEN excluded.provider <> '' THEN excluded.provider ELSE extensions.provider END,
           source_type=CASE WHEN excluded.source_type <> 'upload' THEN excluded.source_type ELSE extensions.source_type END,
           source_url=CASE WHEN excluded.source_url <> '' THEN excluded.source_url ELSE extensions.source_url END,
           chromium_id=CASE WHEN excluded.chromium_id <> '' THEN excluded.chromium_id ELSE extensions.chromium_id END`,
      )
      .run(
        ext.id,
        ext.name,
        ext.loadDir,
        ext.version ?? "",
        ext.description ?? "",
        ext.provider ?? "",
        ext.sourceType ?? "upload",
        ext.sourceUrl ?? "",
        ext.chromiumId ?? "",
        ext.enabled === false ? 0 : 1,
        ext.scopeMode ?? "profiles",
        JSON.stringify(normalizeExtensionIds(ext.scopeValues ?? [])),
        ext.tempScopeMode ?? "none",
        JSON.stringify(normalizeExtensionIds(ext.tempScopeValues ?? [])),
        ext.pinPolicy ?? "none",
        ext.enablePolicy ?? "none",
        Date.now(),
      );
  }

  listExtensions(): ExtensionRecord[] {
    return this.db
      .query<any, []>(
        `SELECT id, name, load_dir, version, description, provider, source_type, source_url,
                chromium_id, enabled, scope_mode, scope_values_json, temp_scope_mode, temp_scope_values_json,
                pin_policy, enable_policy, created_at
         FROM extensions ORDER BY name COLLATE NOCASE`,
      )
      .all()
      .map((r) => this.rowToExtension(r));
  }

  getExtension(id: string): ExtensionRecord | null {
    const row = this.db
      .query<any, [string]>(
        `SELECT id, name, load_dir, version, description, provider, source_type, source_url,
                chromium_id, enabled, scope_mode, scope_values_json, temp_scope_mode, temp_scope_values_json,
                pin_policy, enable_policy, created_at
         FROM extensions WHERE id = ?`,
      )
      .get(id);
    return row ? this.rowToExtension(row) : null;
  }

  updateExtensionMetadata(
    id: string,
    patch: Partial<Pick<ExtensionRecord, "name" | "version" | "description" | "provider" | "sourceType" | "sourceUrl" | "chromiumId">>,
  ): void {
    const cur = this.getExtension(id);
    if (!cur) return;
    this.db
      .query(
        `UPDATE extensions
            SET name = ?, version = ?, description = ?, provider = ?, source_type = ?, source_url = ?, chromium_id = ?
          WHERE id = ?`,
      )
      .run(
        patch.name ?? cur.name,
        patch.version ?? cur.version,
        patch.description ?? cur.description,
        patch.provider ?? cur.provider,
        patch.sourceType ?? cur.sourceType,
        patch.sourceUrl ?? cur.sourceUrl,
        patch.chromiumId ?? cur.chromiumId,
        id,
      );
  }

  updateExtensionConfig(
    ids: string[],
    patch: Partial<Pick<ExtensionRecord, "enabled" | "scopeMode" | "scopeValues" | "tempScopeMode" | "tempScopeValues" | "pinPolicy" | "enablePolicy">>,
  ): number {
    const uniqueIds = normalizeExtensionIds(ids);
    if (!uniqueIds.length) return 0;
    let updated = 0;
    const run = this.transaction(() => {
      for (const id of uniqueIds) {
        const cur = this.getExtension(id);
        if (!cur) continue;
        const nextEnabled = patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : (cur.enabled ? 1 : 0);
        const nextScopeMode = patch.scopeMode ?? cur.scopeMode;
        const nextScopeValues = patch.scopeValues !== undefined
          ? normalizeExtensionIds(patch.scopeValues)
          : cur.scopeValues;
        const nextTempScopeMode = patch.tempScopeMode ?? cur.tempScopeMode;
        const nextTempScopeValues = patch.tempScopeValues !== undefined
          ? normalizeExtensionIds(patch.tempScopeValues)
          : cur.tempScopeValues;
        const nextPin = patch.pinPolicy ?? cur.pinPolicy;
        const nextEnable = patch.enablePolicy ?? cur.enablePolicy;
        this.db
          .query(
            `UPDATE extensions
                SET enabled = ?, scope_mode = ?, scope_values_json = ?,
                    temp_scope_mode = ?, temp_scope_values_json = ?,
                    pin_policy = ?, enable_policy = ?
              WHERE id = ?`,
          )
          .run(
            nextEnabled,
            nextScopeMode,
            JSON.stringify(nextScopeValues),
            nextTempScopeMode,
            JSON.stringify(nextTempScopeValues),
            nextPin,
            nextEnable,
            id,
          );
        if (patch.scopeMode === "profiles" && patch.scopeValues !== undefined) {
          const targetSet = new Set(nextScopeValues);
          const extEngine = isFirefoxAddonId(id) ? "firefox" : "chromium";
          for (const p of this.listProfiles()) {
            const pEngine = p.engine === "firefox" ? "firefox" : "chromium";
            const current = new Set(p.extensions ?? []);
            const shouldHave = pEngine === extEngine && targetSet.has(p.id);
            const hasNow = current.has(id);
            if (shouldHave === hasNow) continue;
            if (shouldHave) current.add(id);
            else current.delete(id);
            p.extensions = [...current];
            this.upsertProfile(p);
          }
        }
        updated++;
      }
    });
    run();
    return updated;
  }

  extensionMatchesScope(ext: ExtensionRecord, profile: Profile): boolean {
    const profileEngine = profile.engine === "firefox" ? "firefox" : "chromium";
    const extEngine = isFirefoxAddonId(ext.id) ? "firefox" : "chromium";
    if (profileEngine !== extEngine) return false;
    switch (ext.scopeMode) {
      case "all":
        return true;
      case "groups":
        return ext.scopeValues.includes(profile.group);
      case "platforms":
        return ext.scopeValues.includes(profile.platform ?? "");
      case "profiles":
      default:
        return ext.scopeValues.includes(profile.id) || (profile.extensions ?? []).includes(ext.id);
    }
  }

  countExtensionMatchedProfiles(ext: ExtensionRecord, profiles: Profile[]): number {
    let count = 0;
    for (const profile of profiles) {
      if (this.extensionMatchesScope(ext, profile)) count++;
    }
    return count;
  }

  extensionMatchesTempScope(ext: ExtensionRecord, profile: Profile): boolean {
    const profileEngine = profile.engine === "firefox" ? "firefox" : "chromium";
    const extEngine = isFirefoxAddonId(ext.id) ? "firefox" : "chromium";
    if (profileEngine !== extEngine) return false;
    if (ext.tempScopeMode === "all") return true;
    if (ext.tempScopeMode === "profiles") return ext.tempScopeValues.includes(profile.id);
    return false;
  }

  resolveTempProfileExtensions(profile: Profile): ResolvedProfileExtensions {
    const installed = this.listExtensions();
    const loadable: ExtensionRecord[] = [];
    const pinIds: string[] = [];
    const unpinIds: string[] = [];
    const autoEnableIds: string[] = [];
    const autoDisableIds: string[] = [];
    for (const ext of installed) {
      if (!this.extensionMatchesTempScope(ext, profile)) continue;
      if (!ext.enabled || ext.enablePolicy === "auto_disable") {
        if (ext.chromiumId) autoDisableIds.push(ext.chromiumId);
        continue;
      }
      loadable.push(ext);
      if (ext.chromiumId) {
        if (ext.pinPolicy === "pin") pinIds.push(ext.chromiumId);
        else if (ext.pinPolicy === "unpin") unpinIds.push(ext.chromiumId);
        if (ext.enablePolicy === "auto_enable") autoEnableIds.push(ext.chromiumId);
      }
    }
    return {
      loadable,
      missingIds: [],
      policies: {
        pinIds: normalizeExtensionIds(pinIds),
        unpinIds: normalizeExtensionIds(unpinIds),
        autoEnableIds: normalizeExtensionIds(autoEnableIds),
        autoDisableIds: normalizeExtensionIds(autoDisableIds),
      },
    };
  }

  resolveProfileExtensions(profile: Profile): ResolvedProfileExtensions {
    const installed = this.listExtensions();
    const byId = new Map(installed.map((ext) => [ext.id, ext]));
    const profileEngine = profile.engine === "firefox" ? "firefox" : "chromium";
    const missingIds: string[] = [];
    for (const id of profile.extensions ?? []) {
      const extEngine = isFirefoxAddonId(id) ? "firefox" : "chromium";
      if (extEngine === profileEngine && !byId.has(id)) missingIds.push(id);
    }
    const loadable: ExtensionRecord[] = [];
    const pinIds: string[] = [];
    const unpinIds: string[] = [];
    const autoEnableIds: string[] = [];
    const autoDisableIds: string[] = [];
    for (const ext of installed) {
      if (!this.extensionMatchesScope(ext, profile)) continue;
      if (!ext.enabled || ext.enablePolicy === "auto_disable") {
        if (ext.chromiumId) autoDisableIds.push(ext.chromiumId);
        continue;
      }
      loadable.push(ext);
      if (ext.chromiumId) {
        if (ext.pinPolicy === "pin") pinIds.push(ext.chromiumId);
        else if (ext.pinPolicy === "unpin") unpinIds.push(ext.chromiumId);
        if (ext.enablePolicy === "auto_enable") autoEnableIds.push(ext.chromiumId);
      }
    }
    return {
      loadable,
      missingIds,
      policies: {
        pinIds: normalizeExtensionIds(pinIds),
        unpinIds: normalizeExtensionIds(unpinIds),
        autoEnableIds: normalizeExtensionIds(autoEnableIds),
        autoDisableIds: normalizeExtensionIds(autoDisableIds),
      },
    };
  }

  deleteExtension(id: string): void {
    this.db.query(`DELETE FROM extensions WHERE id = ?`).run(id);
  }

  /** Remove an extension id from every profile and group default that contains it. */
  unassignExtension(id: string): void {
    const unassign = this.transaction(() => {
      for (const group of this.listGroupExtensionDefaults()) {
        if (!group.extensions.includes(id)) continue;
        this.db.query(`UPDATE groups SET extension_defaults_json = ? WHERE name = ?`)
          .run(JSON.stringify(group.extensions.filter((item) => item !== id)), group.name);
      }
      for (const profile of this.listProfiles()) {
        if (!profile.extensions?.includes(id)) continue;
        profile.extensions = profile.extensions.filter((item) => item !== id);
        this.upsertProfile(profile);
      }
    });
    unassign();
  }

  /**
   * Add or remove one extension id across many profiles (bulk assign). The
   * assignment list is treated as a set (no duplicates). Unknown profile ids are
   * skipped. Returns how many profiles changed.
   */
  assignExtension(ids: string[], extId: string, add: boolean): number {
    let changed = 0;
    for (const id of ids) {
      const p = this.getProfile(id);
      if (!p) continue;
      const set = new Set(p.extensions ?? []);
      const had = set.has(extId);
      if (add) set.add(extId);
      else set.delete(extId);
      if (set.size === (p.extensions?.length ?? 0) && had === add) continue; // no change
      p.extensions = [...set];
      this.upsertProfile(p);
      changed++;
    }
    return changed;
  }

  /**
   * Rows for the AdsPower-compatible /api/v1/user/list + group/list facade.
   * `serial` is the SQLite rowid (stable — upsert uses ON CONFLICT DO UPDATE,
   * not REPLACE), standing in for AdsPower's serial_number. Timestamps are ms.
   */
  listUserRecords(): Array<{
    id: string;
    name: string;
    group: string;
    createdAt: number;
    lastOpenAt: number;
    serial: number;
    fpVerdict: string;
    fpCapturedAt: string;
  }> {
    return this.db
      .query<any, []>(
        `SELECT id, name, "group" AS grp, created_at AS c, last_open_at AS l, rowid AS s,
                fp_verdict_json AS fpv, fp_observed_json AS fpo
           FROM profiles WHERE trashed_at = 0 ORDER BY rowid`,
      )
      .all()
      .map((r) => ({
        id: r.id,
        name: r.name ?? "",
        group: r.grp ?? "",
        createdAt: r.c ?? 0,
        lastOpenAt: r.l ?? 0,
        serial: r.s,
        fpVerdict: safeParse<{ verdict?: string }>(r.fpv, {}).verdict ?? "",
        fpCapturedAt: safeParse<{ capturedAt?: string }>(r.fpo, {}).capturedAt ?? "",
      }));
  }

  /** This profile's serial (SQLite rowid) — AdsPower's serial_number stand-in. Null if unknown. */
  getSerial(profileId: string): number | null {
    const row = this.db
      .query<{ s: number }, [string]>(`SELECT rowid AS s FROM profiles WHERE id = ?`)
      .get(profileId);
    return row ? row.s : null;
  }

  /**
   * Per-profile bookkeeping the roster shows but that does not live on Profile:
   * the serial (rowid) plus creation/last-open timestamps. One query for a whole
   * roster render rather than a lookup per row.
   */
  listProfileMeta(): Map<string, { serial: number; createdAt: number; lastOpenAt: number }> {
    return new Map(
      this.db
        .query<{ id: string; s: number; c: number; l: number }, []>(
          `SELECT id, rowid AS s, created_at AS c, last_open_at AS l FROM profiles WHERE trashed_at = 0`,
        )
        .all()
        .map((row) => [row.id, { serial: row.s, createdAt: row.c ?? 0, lastOpenAt: row.l ?? 0 }] as const),
    );
  }

  recordLaunch(info: LaunchInfo): void {
    const firefox = info as LaunchInfo & {
      engine?: "chromium" | "firefox";
      firefoxOwner?: unknown;
      ownerBinaryPath?: string;
    };
    this.db
      .query(
        `INSERT INTO launches
           (profile_id, pid, debug_port, ws, started_at, relay_port, session_base_version,
            binary_path, user_data_dir, binary_sha256, persona_digest, headless, background, ai_managed,
            search_bootstrap_revision, process_group_id, root_start_time,
            engine, firefox_owner_json, owner_binary_path, persona_json)
         VALUES ($id,$pid,$port,$ws,$at,$relay,$base,$binary,$data,$binary_sha,$persona,$headless,$background,$ai_managed,$search_bootstrap,$pgid,$root_start,
                 $engine,$firefox_owner,$owner_binary,$persona_json)
         ON CONFLICT(profile_id) DO UPDATE SET
           pid=$pid, debug_port=$port, ws=$ws, started_at=$at, relay_port=$relay,
           session_base_version=$base, binary_path=$binary, user_data_dir=$data,
           binary_sha256=$binary_sha, persona_digest=$persona, headless=$headless, background=$background,
           ai_managed=$ai_managed,
           search_bootstrap_revision=$search_bootstrap,
           process_group_id=$pgid, root_start_time=$root_start,
           engine=$engine, firefox_owner_json=$firefox_owner, owner_binary_path=$owner_binary,
           persona_json=$persona_json`,
      )
      .run({
        $id: info.profileId,
        $pid: info.pid,
        $port: info.debugPort,
        $ws: info.ws,
        $at: info.startedAt,
        $relay: info.relayPort ?? null,
        $base: info.sessionBaseVersion ?? null,
        $binary: info.binaryPath ?? null,
        $data: info.userDataDir ?? null,
        $binary_sha: info.binarySha256 ?? null,
        $persona: info.personaDigest ?? null,
        $headless: info.headless === undefined ? null : Number(info.headless),
        $background: info.background === undefined ? null : Number(info.background),
        $ai_managed: info.aiManaged === undefined ? null : Number(info.aiManaged),
        $search_bootstrap: info.searchBootstrapRevision ?? null,
        $pgid: info.processGroupId ?? null,
        $root_start: info.rootStartTime ?? null,
        $engine: firefox.engine ?? null,
        $firefox_owner: firefox.firefoxOwner === undefined ? null : JSON.stringify(firefox.firefoxOwner),
        $owner_binary: firefox.ownerBinaryPath ?? null,
        $persona_json: info.persona ? JSON.stringify(info.persona) : null,
      });
    // Mirror the launch time onto the profile so the AdsPower user/list facade
    // can report last_open_time (the launches row is deleted on stop).
    this.db.query(`UPDATE profiles SET last_open_at = ? WHERE id = ?`).run(info.startedAt, info.profileId);
  }

  /** Record the launch identity of a launch made before it was stored. */
  setLaunchPersona(profileId: string, startedAt: number, persona: LaunchPersona): void {
    this.db.query(`UPDATE launches SET persona_json = ? WHERE profile_id = ? AND started_at = ? AND persona_json IS NULL`)
      .run(JSON.stringify(persona), profileId, startedAt);
  }

  updateLaunchSessionBaseVersion(profileId: string, version: number): void {
    this.db.query(`UPDATE launches SET session_base_version = ? WHERE profile_id = ?`).run(version, profileId);
  }

  getLaunch(profileId: string): LaunchInfo | null {
    const row = this.db
      .query<any, [string]>(`SELECT * FROM launches WHERE profile_id = ?`)
      .get(profileId);
    return row ? rowToLaunch(row) : null;
  }

  listLaunches(): LaunchInfo[] {
    return this.db.query<any, []>(`SELECT * FROM launches`).all().map(rowToLaunch);
  }

  clearLaunch(profileId: string): void {
    this.transaction(() => {
      this.db.query(`DELETE FROM launches WHERE profile_id = ?`).run(profileId);
      this.completeClosedFingerprints(profileId);
    })();
  }

  // --- Window Bounds Memory (F7) -------------------------------------------

  getWindowBounds(profileId: string): StoredWindowBounds | null {
    const row = this.db
      .query<{ raw: string }, [string]>(`SELECT window_bounds_json AS raw FROM profiles WHERE id = ?`)
      .get(profileId);
    if (!row?.raw) return null;
    const parsed = safeParse<Partial<StoredWindowBounds> | null>(row.raw, null);
    if (
      !parsed ||
      typeof parsed.left !== "number" || !Number.isFinite(parsed.left) ||
      typeof parsed.top !== "number" || !Number.isFinite(parsed.top) ||
      typeof parsed.width !== "number" || !Number.isFinite(parsed.width) || parsed.width < 200 ||
      typeof parsed.height !== "number" || !Number.isFinite(parsed.height) || parsed.height < 200
    ) {
      return null;
    }
    return {
      left: Math.round(parsed.left),
      top: Math.round(parsed.top),
      width: Math.round(parsed.width),
      height: Math.round(parsed.height),
      ...(parsed.windowState === "maximized" || parsed.windowState === "normal" ? { windowState: parsed.windowState } : {}),
    };
  }

  setWindowBounds(profileId: string, bounds: StoredWindowBounds | null): void {
    this.db
      .query(`UPDATE profiles SET window_bounds_json = ? WHERE id = ?`)
      .run(bounds ? JSON.stringify(bounds) : "", profileId);
  }

  // --- Per-Profile Proxy Check Status (F4) ---------------------------------

  getProxyCheckStatus(profileId: string): StoredProxyCheckStatus | null {
    const raw = this.db
      .query<{ proxy_check_json: string }, [string]>(`SELECT proxy_check_json FROM profiles WHERE id = ?`)
      .get(profileId)?.proxy_check_json;
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as StoredProxyCheckStatus;
      if (!parsed || typeof parsed !== "object" || !["working", "unstable", "failed", "unavailable"].includes(parsed.status)) {
        return null;
      }
      return parsed;
    } catch {
      return null;
    }
  }

  setProxyCheckStatus(profileId: string, check: StoredProxyCheckStatus | null): void {
    this.db
      .query(`UPDATE profiles SET proxy_check_json = ? WHERE id = ?`)
      .run(check ? JSON.stringify(check) : "", profileId);
  }

  clearAllProxyCheckStatuses(): void {
    this.db
      .query(`UPDATE profiles SET proxy_check_json = '' WHERE proxy_check_json <> ''`)
      .run();
  }

  listProxyCheckStatuses(): Map<string, StoredProxyCheckStatus> {
    const out = new Map<string, StoredProxyCheckStatus>();
    const rows = this.db
      .query<{ id: string; proxy_check_json: string }, []>(
        `SELECT id, proxy_check_json FROM profiles WHERE proxy_check_json <> '' AND trashed_at = 0`,
      )
      .all();
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.proxy_check_json) as StoredProxyCheckStatus;
        if (parsed && ["working", "unstable", "failed", "unavailable"].includes(parsed.status)) {
          out.set(row.id, parsed);
        }
      } catch {}
    }
    return out;
  }

  // --- Cloud Local Notes Fallback (F3) -------------------------------------

  getLocalNote(profileId: string): string {
    return this.db
      .query<{ notes: string }, [string]>(`SELECT notes FROM profile_notes_local WHERE profile_id = ?`)
      .get(profileId)?.notes ?? "";
  }

  setLocalNote(profileId: string, notes: string): void {
    const trimmed = notes.trim();
    if (!trimmed) {
      this.db.query(`DELETE FROM profile_notes_local WHERE profile_id = ?`).run(profileId);
      return;
    }
    this.db
      .query(`INSERT INTO profile_notes_local (profile_id, notes) VALUES (?, ?) ON CONFLICT(profile_id) DO UPDATE SET notes = excluded.notes`)
      .run(profileId, trimmed);
  }

  listLocalNotes(): Map<string, string> {
    return new Map(
      this.db
        .query<{ profile_id: string; notes: string }, []>(`SELECT profile_id, notes FROM profile_notes_local WHERE notes <> ''`)
        .all()
        .map((r) => [r.profile_id, r.notes] as const),
    );
  }

  getUiPreference(key: string): string | null {
    return this.db
      .query<{ value: string }, [string]>(`SELECT value FROM ui_preferences WHERE key = ?`)
      .get(key)?.value ?? null;
  }

  setUiPreference(key: string, value: string): void {
    this.db
      .query(`INSERT INTO ui_preferences (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`)
      .run(key, value);
  }

  // --- Saved Proxy Library (F5) --------------------------------------------

  listSavedProxies(): SavedProxyRecord[] {
    return this.db
      .query<any, []>(`SELECT * FROM saved_proxies ORDER BY created_at DESC, rowid DESC`)
      .all()
      .map(rowToSavedProxy);
  }

  getSavedProxy(id: string): SavedProxyRecord | null {
    const row = this.db.query<any, [string]>(`SELECT * FROM saved_proxies WHERE id = ?`).get(id);
    return row ? rowToSavedProxy(row) : null;
  }

  importSavedProxies(
    items: Array<{ type: ProxySpec["type"]; host: string; port: string; user: string; pass: string; refreshUrl?: string; notes?: string }>,
    skipDuplicates = true,
  ): { imported: SavedProxyRecord[]; skippedDuplicates: number } {
    return this.transaction(() => {
      const existingKeys = new Set(
        this.listSavedProxies().map((p) => `${p.type}://${p.host.toLowerCase()}:${p.port}:${p.user}:${p.pass}`),
      );
      const imported: SavedProxyRecord[] = [];
      let skippedDuplicates = 0;
      const insert = this.db.query(
        `INSERT INTO saved_proxies (id, type, host, port, user, pass, refresh_url, notes, last_status, created_at)
         VALUES ($id, $type, $host, $port, $user, $pass, $refreshUrl, $notes, 'untested', $createdAt)`,
      );
      const now = Date.now();
      for (let idx = 0; idx < items.length; idx++) {
        const item = items[idx]!;
        const spec = normalizeProxySpec({
          type: item.type,
          host: item.host,
          port: item.port,
          user: item.user,
          pass: item.pass,
        });
        if (!spec) continue;
        const key = `${spec.type}://${spec.host.toLowerCase()}:${spec.port}:${spec.user}:${spec.pass}`;
        if (skipDuplicates && existingKeys.has(key)) {
          skippedDuplicates++;
          continue;
        }
        existingKeys.add(key);
        const id = `px_${crypto.randomUUID().replace(/-/g, "").slice(0, 12)}`;
        const createdAt = now + idx;
        insert.run({
          $id: id,
          $type: spec.type,
          $host: spec.host,
          $port: spec.port,
          $user: spec.user,
          $pass: spec.pass,
          $refreshUrl: item.refreshUrl?.trim() ?? "",
          $notes: item.notes?.trim() ?? "",
          $createdAt: createdAt,
        });
        imported.push({
          id,
          type: spec.type,
          host: spec.host,
          port: spec.port,
          user: spec.user,
          pass: spec.pass,
          ...(item.refreshUrl?.trim() ? { refreshUrl: item.refreshUrl.trim() } : {}),
          ...(item.notes?.trim() ? { notes: item.notes.trim() } : {}),
          status: "untested",
          createdAt,
        });
      }
      return { imported, skippedDuplicates };
    })();
  }

  updateSavedProxyStatus(
    id: string,
    check: {
      status: NonNullable<SavedProxyRecord["status"]>;
      ip?: string;
      country?: string;
      region?: string;
      city?: string;
      checkedAt: number;
    },
  ): void {
    this.db
      .query(
        `UPDATE saved_proxies SET last_status = ?, last_ip = ?, last_country = ?, last_region = ?, last_city = ?, last_checked_at = ? WHERE id = ?`,
      )
      .run(
        check.status,
        check.ip ?? "",
        check.country ?? "",
        check.region ?? "",
        check.city ?? "",
        check.checkedAt,
        id,
      );
  }

  deleteSavedProxies(ids: string[]): number {
    if (!ids.length) return 0;
    return this.transaction(() => {
      let deleted = 0;
      const del = this.db.query(`DELETE FROM saved_proxies WHERE id = ?`);
      for (const id of ids) {
        deleted += Number(del.run(id).changes);
      }
      return deleted;
    })();
  }

  // ---- Isolated Ephemeral Session & Temporary Environment Secret Store ----

  upsertEphemeralSession(record: EphemeralSessionRecord): void {
    this.db.query(`
      INSERT INTO ephemeral_sessions (
        session_id, profile_id, name, task_id, engine, backing_type, storage_root, status,
        delete_on_stop, ttl_seconds, created_at, expires_at, stopped_at, purged_at,
        pid, debug_port, proxy_label, attached_secret_count, retry_count, last_error, receipt_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        name = excluded.name,
        task_id = excluded.task_id,
        engine = excluded.engine,
        status = excluded.status,
        delete_on_stop = excluded.delete_on_stop,
        ttl_seconds = excluded.ttl_seconds,
        expires_at = excluded.expires_at,
        stopped_at = excluded.stopped_at,
        purged_at = excluded.purged_at,
        pid = excluded.pid,
        debug_port = excluded.debug_port,
        proxy_label = excluded.proxy_label,
        attached_secret_count = excluded.attached_secret_count,
        retry_count = excluded.retry_count,
        last_error = excluded.last_error,
        receipt_id = excluded.receipt_id
    `).run(
      record.sessionId,
      record.profileId,
      record.name,
      record.taskId,
      record.engine,
      record.backingType,
      record.storageRoot,
      record.status,
      record.deleteOnStop ? 1 : 0,
      record.ttlSeconds,
      record.createdAt,
      record.expiresAt,
      record.stoppedAt,
      record.purgedAt,
      record.pid,
      record.debugPort,
      record.proxyLabel,
      record.attachedSecretCount,
      record.retryCount,
      record.lastError,
      record.receiptId,
    );
  }

  getEphemeralSession(sessionId: string): EphemeralSessionRecord | null {
    const row = this.db.query<any, [string]>(
      `SELECT * FROM ephemeral_sessions WHERE session_id = ?`,
    ).get(sessionId);
    return row ? rowToEphemeralSession(row) : null;
  }

  listEphemeralSessions(limit = 200): EphemeralSessionRecord[] {
    return this.db.query<any, [number]>(
      `SELECT * FROM ephemeral_sessions ORDER BY created_at DESC LIMIT ?`,
    ).all(limit).map(rowToEphemeralSession);
  }

  updateEphemeralSession(
    sessionId: string,
    patch: Partial<Omit<EphemeralSessionRecord, "sessionId" | "profileId" | "storageRoot" | "backingType" | "createdAt">>,
  ): EphemeralSessionRecord | null {
    const cur = this.getEphemeralSession(sessionId);
    if (!cur) return null;
    const next: EphemeralSessionRecord = { ...cur, ...patch };
    this.upsertEphemeralSession(next);
    return next;
  }

  saveEphemeralCleanupReceipt(receipt: EphemeralCleanupReceipt): void {
    this.db.query(`
      INSERT INTO ephemeral_cleanup_receipts (
        receipt_id, session_id, status, purged_at, residue_scan,
        deleted_categories_json, failed_categories_json, residual_paths_count, backing_type, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(receipt_id) DO UPDATE SET
        status = excluded.status,
        purged_at = excluded.purged_at,
        residue_scan = excluded.residue_scan,
        deleted_categories_json = excluded.deleted_categories_json,
        failed_categories_json = excluded.failed_categories_json,
        residual_paths_count = excluded.residual_paths_count
    `).run(
      receipt.receiptId,
      receipt.sessionId,
      receipt.status,
      receipt.purgedAt,
      receipt.residueScan,
      JSON.stringify(receipt.deletedCategories),
      JSON.stringify(receipt.failedCategories),
      receipt.residualPathsCount,
      receipt.backingType,
      receipt.createdAt,
    );
  }

  getEphemeralCleanupReceiptBySession(sessionId: string): EphemeralCleanupReceipt | null {
    const row = this.db.query<any, [string]>(
      `SELECT * FROM ephemeral_cleanup_receipts WHERE session_id = ? ORDER BY created_at DESC LIMIT 1`,
    ).get(sessionId);
    return row ? rowToEphemeralReceipt(row) : null;
  }

  insertTempSecretMeta(meta: TempSecretMetadata): void {
    this.db.query(`
      INSERT INTO temp_env_secrets (
        secret_id, type, label, scope, owner_task_id, target_kind, target_id,
        dispose_policy, max_reads, read_count, status, version,
        created_at, expires_at, consumed_at, disposed_at, dispose_reason, receipt_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      meta.secretId,
      meta.type,
      meta.label,
      meta.scope,
      meta.ownerTaskId,
      meta.targetKind,
      meta.targetId,
      meta.disposePolicy,
      meta.maxReads,
      meta.readCount,
      meta.status,
      meta.version,
      meta.createdAt,
      meta.expiresAt,
      meta.consumedAt,
      meta.disposedAt,
      meta.disposeReason,
      meta.receiptId,
    );
  }

  getTempSecretMeta(secretId: string): TempSecretMetadata | null {
    const row = this.db.query<any, [string]>(
      `SELECT * FROM temp_env_secrets WHERE secret_id = ?`,
    ).get(secretId);
    return row ? rowToTempSecretMeta(row) : null;
  }

  listTempSecretMetas(limit = 200): TempSecretMetadata[] {
    return this.db.query<any, [number]>(
      `SELECT * FROM temp_env_secrets ORDER BY created_at DESC LIMIT ?`,
    ).all(limit).map(rowToTempSecretMeta);
  }

  listTempSecretsByTarget(targetKind: "main" | "ephemeral" | "temp_env", targetId: string): TempSecretMetadata[] {
    return this.db.query<any, [string, string]>(
      `SELECT * FROM temp_env_secrets WHERE target_kind = ? AND target_id = ? ORDER BY created_at DESC`,
    ).all(targetKind, targetId).map(rowToTempSecretMeta);
  }

  updateTempSecretMeta(
    secretId: string,
    patch: Partial<Omit<TempSecretMetadata, "secretId" | "type" | "createdAt">>,
  ): TempSecretMetadata | null {
    const cur = this.getTempSecretMeta(secretId);
    if (!cur) return null;
    const next: TempSecretMetadata = {
      ...cur,
      ...patch,
      version: cur.version + 1,
    };
    this.db.query(`
      UPDATE temp_env_secrets SET
        label = ?, scope = ?, owner_task_id = ?, target_kind = ?, target_id = ?,
        dispose_policy = ?, max_reads = ?, read_count = ?, status = ?, version = ?,
        expires_at = ?, consumed_at = ?, disposed_at = ?, dispose_reason = ?, receipt_id = ?
      WHERE secret_id = ?
    `).run(
      next.label,
      next.scope,
      next.ownerTaskId,
      next.targetKind,
      next.targetId,
      next.disposePolicy,
      next.maxReads,
      next.readCount,
      next.status,
      next.version,
      next.expiresAt,
      next.consumedAt,
      next.disposedAt,
      next.disposeReason,
      next.receiptId,
      secretId,
    );
    return next;
  }

  reserveSecretAtomically(
    secretId: string,
    now: number,
  ):
    | { ok: true; meta: TempSecretMetadata }
    | { ok: false; code: "NOT_FOUND" | "SECRET_EXPIRED" | "SECRET_ALREADY_CONSUMED" | "SECRET_DISPOSED" } {
    return this.transaction(() => {
      const row = this.db.query<any, [string]>(
        `SELECT * FROM temp_env_secrets WHERE secret_id = ?`,
      ).get(secretId);
      if (!row) return { ok: false as const, code: "NOT_FOUND" as const };
      const meta = rowToTempSecretMeta(row);
      if (meta.status === "DISPOSED" || meta.status === "DISPOSE_PENDING") {
        return { ok: false as const, code: "SECRET_DISPOSED" as const };
      }
      if (meta.status === "EXPIRED" || meta.expiresAt <= now) {
        if (meta.status !== "EXPIRED") {
          this.db.query(`UPDATE temp_env_secrets SET status = 'EXPIRED', version = version + 1, dispose_reason = 'expired' WHERE secret_id = ?`).run(secretId);
        }
        return { ok: false as const, code: "SECRET_EXPIRED" as const };
      }
      if ((meta.status !== "AVAILABLE" && meta.status !== "CONSUMED") || meta.readCount >= meta.maxReads) {
        return { ok: false as const, code: "SECRET_ALREADY_CONSUMED" as const };
      }
      const res = this.db.query(`
        UPDATE temp_env_secrets
        SET status = 'RESERVED',
            read_count = read_count + 1,
            version = version + 1,
            consumed_at = ?
        WHERE secret_id = ?
          AND (status = 'AVAILABLE' OR status = 'CONSUMED')
          AND read_count < max_reads
          AND expires_at > ?
          AND version = ?
      `).run(now, secretId, now, meta.version);
      if (res.changes !== 1) {
        return { ok: false as const, code: "SECRET_ALREADY_CONSUMED" as const };
      }
      const updated = this.getTempSecretMeta(secretId)!;
      return { ok: true as const, meta: updated };
    })();
  }

  restoreSecretOnPreDeliveryFailure(secretId: string): TempSecretMetadata | null {
    return this.transaction(() => {
      const cur = this.getTempSecretMeta(secretId);
      if (!cur || cur.status !== "RESERVED") return cur;
      const nextReads = Math.max(0, cur.readCount - 1);
      const nextStatus: TempSecretStatus = nextReads > 0 ? "CONSUMED" : "AVAILABLE";
      this.db.query(`
        UPDATE temp_env_secrets
        SET status = ?, read_count = ?, version = version + 1
        WHERE secret_id = ? AND status = 'RESERVED'
      `).run(nextStatus, nextReads, secretId);
      return this.getTempSecretMeta(secretId);
    })();
  }

  expireUnfinishedTempSecretsOnStartup(now: number): TempSecretMetadata[] {
    return this.transaction(() => {
      const rows = this.db.query<any, []>(
        `SELECT * FROM temp_env_secrets WHERE status IN ('AVAILABLE', 'RESERVED', 'CONSUMED', 'DISPOSE_PENDING', 'DISPOSE_RETRY')`,
      ).all().map(rowToTempSecretMeta);
      if (rows.length > 0) {
        this.db.query(`
          UPDATE temp_env_secrets
          SET status = 'EXPIRED',
              disposed_at = COALESCE(NULLIF(disposed_at, 0), ?),
              dispose_reason = 'process_restart_ram_cleared',
              version = version + 1
          WHERE status IN ('AVAILABLE', 'RESERVED', 'CONSUMED', 'DISPOSE_PENDING', 'DISPOSE_RETRY')
        `).run(now);
      }
      return rows;
    })();
  }

  appendTempEnvAuditEvent(event: TempEnvAuditEvent): void {
    this.db.query(`
      INSERT INTO temp_env_audit_events (
        event_id, resource_kind, resource_id, action, actor, request_id,
        idempotency_key, result, detail_code, receipt_id, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      event.eventId,
      event.resourceKind,
      event.resourceId,
      event.action,
      event.actor,
      event.requestId,
      event.idempotencyKey,
      event.result,
      event.detailCode,
      event.receiptId,
      event.createdAt,
    );
  }

  listTempEnvAuditEvents(resourceKind: "ephemeral" | "secret" | "temp_env", resourceId?: string, limit = 100): TempEnvAuditEvent[] {
    if (resourceId) {
      return this.db.query<any, [string, string, number]>(
        `SELECT * FROM temp_env_audit_events WHERE resource_kind = ? AND resource_id = ? ORDER BY created_at DESC LIMIT ?`,
      ).all(resourceKind, resourceId, limit).map(rowToTempEnvAuditEvent);
    }
    return this.db.query<any, [string, number]>(
      `SELECT * FROM temp_env_audit_events WHERE resource_kind = ? ORDER BY created_at DESC LIMIT ?`,
    ).all(resourceKind, limit).map(rowToTempEnvAuditEvent);
  }

  upsertTempEnvSession(rec: TempEnvSessionRecord): void {
    this.db.query(`
      INSERT INTO temp_env_sessions (
        session_id, name, os, engine, headless, proxy_summary, proxy_json, startup_urls_count,
        user_data_dir, status, pid, debug_port, ws_url, pinned_fingerprint_json,
        geoip_alignment_json, self_check_json, cleanup_verified, cleanup_error,
        converted_profile_id, idle_ttl_ms, last_active_at, created_at, closed_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(session_id) DO UPDATE SET
        name = excluded.name,
        engine = excluded.engine,
        status = excluded.status,
        pid = excluded.pid,
        debug_port = excluded.debug_port,
        ws_url = excluded.ws_url,
        pinned_fingerprint_json = excluded.pinned_fingerprint_json,
        geoip_alignment_json = excluded.geoip_alignment_json,
        self_check_json = excluded.self_check_json,
        cleanup_verified = excluded.cleanup_verified,
        cleanup_error = excluded.cleanup_error,
        converted_profile_id = excluded.converted_profile_id,
        idle_ttl_ms = excluded.idle_ttl_ms,
        last_active_at = excluded.last_active_at,
        closed_at = excluded.closed_at
    `).run(
      rec.sessionId,
      rec.name,
      rec.os,
      rec.engine ?? "chromium",
      rec.headless ? 1 : 0,
      rec.proxySummary,
      rec.proxyJson,
      rec.startupUrlsCount,
      rec.userDataDir,
      rec.status,
      rec.pid,
      rec.debugPort,
      rec.wsUrl,
      rec.pinnedFingerprintJson,
      rec.geoipAlignmentJson,
      rec.selfCheckJson,
      rec.cleanupVerified ? 1 : 0,
      rec.cleanupError,
      rec.convertedProfileId,
      rec.idleTtlMs ?? 0,
      rec.lastActiveAt ?? rec.createdAt,
      rec.createdAt,
      rec.closedAt,
    );
  }

  getTempEnvSession(sessionId: string): TempEnvSessionRecord | null {
    const row = this.db.query<any, [string]>(
      `SELECT * FROM temp_env_sessions WHERE session_id = ?`,
    ).get(sessionId);
    return row ? rowToTempEnvSession(row) : null;
  }

  listTempEnvSessions(limit = 200): TempEnvSessionRecord[] {
    return this.db.query<any, [number]>(
      `SELECT * FROM temp_env_sessions ORDER BY created_at DESC LIMIT ?`,
    ).all(limit).map(rowToTempEnvSession);
  }

  deleteTempEnvSession(sessionId: string): boolean {
    const res = this.db.query(
      `DELETE FROM temp_env_sessions WHERE session_id = ? AND status IN ('PURGED', 'CONVERTED', 'LAUNCH_FAILED')`,
    ).run(sessionId);
    return Number(res.changes ?? 0) > 0;
  }

  clearTempEnvHistory(): number {
    const res = this.db.query(
      `DELETE FROM temp_env_sessions WHERE status IN ('PURGED', 'CONVERTED', 'LAUNCH_FAILED')`,
    ).run();
    return Number(res.changes ?? 0);
  }

  pruneTempEnvHistory(olderThanMs: number): number {
    const res = this.db.query(
      `DELETE FROM temp_env_sessions WHERE status IN ('PURGED', 'CONVERTED', 'LAUNCH_FAILED') AND COALESCE(NULLIF(closed_at, 0), created_at) < ?`,
    ).run(olderThanMs);
    return Number(res.changes ?? 0);
  }

  pruneTempEnvAuditEvents(olderThanMs: number): number {
    const res = this.db.query(
      `DELETE FROM temp_env_audit_events WHERE created_at < ?`,
    ).run(olderThanMs);
    return Number(res.changes ?? 0);
  }

  enqueueTempEnvCleanup(item: TempEnvCleanupQueueItem): void {
    this.db.query(`
      INSERT INTO temp_env_cleanup_queue (id, session_id, dir_path, reason, attempts, last_error, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        attempts = excluded.attempts,
        last_error = excluded.last_error
    `).run(item.id, item.sessionId, item.dirPath, item.reason, item.attempts, item.lastError, item.createdAt);
  }

  listTempEnvCleanupQueue(): TempEnvCleanupQueueItem[] {
    return this.db.query<any, []>(
      `SELECT * FROM temp_env_cleanup_queue ORDER BY created_at ASC`,
    ).all().map((r: any): TempEnvCleanupQueueItem => ({
      id: String(r.id),
      sessionId: String(r.session_id ?? ""),
      dirPath: String(r.dir_path),
      reason: String(r.reason ?? ""),
      attempts: Number(r.attempts ?? 0),
      lastError: String(r.last_error ?? ""),
      createdAt: Number(r.created_at ?? 0),
    }));
  }

  removeTempEnvCleanupQueueItem(id: string): void {
    this.db.query(`DELETE FROM temp_env_cleanup_queue WHERE id = ?`).run(id);
  }

  getIdempotencyReceipt(key: string): DevIdempotencyReceipt | null {
    const row = this.db.query<any, [string]>(
      `SELECT * FROM dev_idempotency_receipts WHERE idempotency_key = ?`,
    ).get(key);
    return row ? rowToDevIdempotencyReceipt(row) : null;
  }

  saveIdempotencyReceipt(receipt: DevIdempotencyReceipt): void {
    this.db.query(`
      INSERT INTO dev_idempotency_receipts (
        idempotency_key, method, path, body_hash, status_code, response_json, retry_safe, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(idempotency_key) DO UPDATE SET
        status_code = excluded.status_code,
        response_json = excluded.response_json,
        retry_safe = excluded.retry_safe
    `).run(
      receipt.idempotencyKey,
      receipt.method,
      receipt.path,
      receipt.bodyHash,
      receipt.statusCode,
      receipt.responseJson,
      receipt.retrySafe ? 1 : 0,
      receipt.createdAt,
    );
  }

  pruneIdempotencyReceipts(olderThanMs: number): number {
    const res = this.db.query(`DELETE FROM dev_idempotency_receipts WHERE created_at < ?`).run(olderThanMs);
    return Number(res.changes ?? 0);
  }

  appendDevAuditEvent(event: DevAuditEvent): void {
    this.db.query(`
      INSERT INTO dev_audit_events (
        event_id, source, actor, action, resource, status, error_code,
        request_id, idempotency_key, detail_json, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      event.eventId,
      event.source,
      event.actor,
      event.action,
      event.resource,
      event.status,
      event.errorCode,
      event.requestId,
      event.idempotencyKey,
      event.detailJson,
      event.createdAt,
    );
  }

  listDevAuditEvents(opts?: { source?: string; limit?: number }): DevAuditEvent[] {
    const limit = Math.max(1, Math.min(500, opts?.limit ?? 100));
    const source = opts?.source?.trim();
    if (source && source !== "all") {
      return this.db.query<any, [string, number]>(
        `SELECT * FROM dev_audit_events WHERE source = ? ORDER BY created_at DESC LIMIT ?`,
      ).all(source, limit).map(rowToDevAuditEvent);
    }
    return this.db.query<any, [number]>(
      `SELECT * FROM dev_audit_events ORDER BY created_at DESC LIMIT ?`,
    ).all(limit).map(rowToDevAuditEvent);
  }

  // ---- Scheduled Plans ----

  listScheduledPlans(): ScheduledPlan[] {
    return this.db.query<any, []>(
      `SELECT * FROM scheduled_plans ORDER BY updated_at_ms DESC, created_at_ms DESC`,
    ).all().map(rowToScheduledPlan);
  }

  getScheduledPlan(id: string): ScheduledPlan | null {
    const row = this.db.query<any, [string]>(
      `SELECT * FROM scheduled_plans WHERE id = ?`,
    ).get(id);
    return row ? rowToScheduledPlan(row) : null;
  }

  upsertScheduledPlan(plan: ScheduledPlan): void {
    this.db.query(`
      INSERT INTO scheduled_plans (
        id, name, definition_revision, status, schedule_json,
        run_location, environment_mode, execution_mode, target_environments_json,
        instruction, missed_policy, timezone, next_run_at_ms, last_run_at_ms,
        last_run_status, last_error_code, last_error_message, created_at_ms, updated_at_ms
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name,
        definition_revision = excluded.definition_revision,
        status = excluded.status,
        schedule_json = excluded.schedule_json,
        run_location = excluded.run_location,
        environment_mode = excluded.environment_mode,
        execution_mode = excluded.execution_mode,
        target_environments_json = excluded.target_environments_json,
        instruction = excluded.instruction,
        missed_policy = excluded.missed_policy,
        timezone = excluded.timezone,
        next_run_at_ms = excluded.next_run_at_ms,
        last_run_at_ms = excluded.last_run_at_ms,
        last_run_status = excluded.last_run_status,
        last_error_code = excluded.last_error_code,
        last_error_message = excluded.last_error_message,
        updated_at_ms = excluded.updated_at_ms
    `).run(
      plan.id,
      plan.name,
      plan.definitionRevision,
      plan.status,
      JSON.stringify(plan.schedule),
      plan.runLocation,
      plan.environmentMode,
      plan.executionMode,
      JSON.stringify(plan.targetEnvironments),
      plan.instruction,
      plan.missedPolicy,
      plan.timezone,
      plan.nextRunAtMs,
      plan.lastRunAtMs,
      plan.lastRunStatus,
      plan.lastErrorCode,
      plan.lastErrorMessage,
      plan.createdAtMs,
      plan.updatedAtMs,
    );
  }

  deleteScheduledPlan(id: string): boolean {
    const res = this.db.query(`DELETE FROM scheduled_plans WHERE id = ?`).run(id);
    return Number(res.changes ?? 0) > 0;
  }

  listScheduledPlanRuns(planId?: string, limit = 50): ScheduledPlanRun[] {
    const clamped = Math.max(1, Math.min(200, limit));
    if (planId) {
      return this.db.query<any, [string, number]>(
        `SELECT * FROM scheduled_plan_runs WHERE plan_id = ? ORDER BY started_at_ms DESC LIMIT ?`,
      ).all(planId, clamped).map(rowToScheduledPlanRun);
    }
    return this.db.query<any, [number]>(
      `SELECT * FROM scheduled_plan_runs ORDER BY started_at_ms DESC LIMIT ?`,
    ).all(clamped).map(rowToScheduledPlanRun);
  }

  upsertScheduledPlanRun(run: ScheduledPlanRun): void {
    this.db.query(`
      INSERT INTO scheduled_plan_runs (
        run_id, plan_id, plan_name, trigger_kind, status,
        started_at_ms, completed_at_ms, conversation_ids_json, error_code, error_message
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(run_id) DO UPDATE SET
        plan_name = excluded.plan_name,
        status = excluded.status,
        completed_at_ms = excluded.completed_at_ms,
        conversation_ids_json = excluded.conversation_ids_json,
        error_code = excluded.error_code,
        error_message = excluded.error_message
    `).run(
      run.runId,
      run.planId,
      run.planName,
      run.triggerKind,
      run.status,
      run.startedAtMs,
      run.completedAtMs,
      JSON.stringify(run.conversationIds),
      run.errorCode,
      run.errorMessage,
    );
  }

  markInterruptedScheduledPlanRuns(nowMs: number): number {
    const res = this.db.query(`
      UPDATE scheduled_plan_runs
      SET status = 'interrupted',
          completed_at_ms = ?,
          error_code = 'runtime_interrupted',
          error_message = 'Application restarted while scheduled plan was running'
      WHERE status = 'running'
    `).run(nowMs);
    return Number(res.changes ?? 0);
  }
}

function normalizeExtensionIds(ids: string[]): string[] {
  return [...new Set(ids.map(String).map((id) => id.trim()).filter(Boolean))];
}

function sameStrings(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

/** Parse a JSON column defensively so one corrupt row can't break list/diagnose. */
function safeParse<T>(raw: unknown, fallback: T): T {
  if (typeof raw !== "string" || raw === "") return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

/**
 * Spread-friendly optional JSON column: absent (not `undefined`) when the
 * column is blank, so a profile that has never been probed does not carry
 * three explicit `undefined` keys into every comparison and serialization.
 */
function optionalJson<T>(key: string, raw: unknown): Record<string, T> {
  if (typeof raw !== "string" || raw === "") return {};
  try {
    return { [key]: JSON.parse(raw) as T };
  } catch {
    return {};
  }
}

function rowToProfile(row: any): Profile {
  const browser = normalizeProfileEngine(row.engine, readStoredFirefoxConfig(row.firefox_config_json));
  const stored = readStoredProxy(row.proxy_json, row.proxy_error);
  return {
    id: row.id,
    engine: browser.engine,
    ...(row.chromium_runtime ? { chromiumRuntime: normalizeChromiumRuntime(row.chromium_runtime, browser.engine) } : {}),
    ...(browser.engine === "chromium" && typeof row.chromium_version === "string" && row.chromium_version.trim() ? { chromiumVersion: row.chromium_version.trim() } : {}),
    ...(row.hardware_json ? { hardware: normalizeProfileHardware(JSON.parse(row.hardware_json)) } : {}),
    ...(browser.firefox ? { firefox: browser.firefox } : {}),
    accId: row.acc_id ?? "",
    name: row.name ?? "",
    group: row.group ?? "",
    platform: row.platform ?? "",
    username: row.username ?? "",
    password: row.password ?? "",
    email: row.email ?? "",
    emailPassword: row.email_password ?? "",
    twofa: row.twofa ?? "",
    proxy: stored.proxy,
    ...(stored.error ? { proxyError: stored.error } : {}),
    extensions: safeParse<string[]>(row.extensions_json, []),
    tags: safeParse<string[]>(row.tags_json, []),
    ...(typeof row.notes === "string" && row.notes ? { notes: row.notes } : {}),
    customNo: typeof row.custom_no === "string" ? row.custom_no : "",
    ua: row.ua ?? "",
    timezone: row.timezone ?? "",
    ...(row.timezone_manual ? { timezoneManual: true } : {}),
    ...(row.display_scale >= 1 ? { displayScale: row.display_scale } : {}),
    ...(row.locale ? { locale: row.locale } : {}),
    ...(row.locale_manual ? { localeManual: true } : {}),
    ...(row.startup_mode === "last" || row.startup_mode === "urls" ? { startupMode: row.startup_mode } : {}),
    ...(() => {
      const urls = safeParse<string[]>(row.startup_urls_json, []).filter((u) => typeof u === "string" && u.trim());
      return urls.length ? { startupUrls: urls } : {};
    })(),
    ...optionalJson<NonNullable<Profile["accessControl"]>>("accessControl", row.access_control_json),
    screenWidth: row.screen_width ?? 1920,
    screenHeight: row.screen_height ?? 1080,
    fingerprintSeed: row.fingerprint_seed,
    platformOs: row.platform_os ?? "",
    ...(row.window_appearance === "system" || row.window_appearance === "light" || row.window_appearance === "dark"
      ? { windowAppearance: row.window_appearance }
      : {}),
    ...(row.webrtc_mode === "proxy_ip" || row.webrtc_mode === "disable_non_proxied_udp_only" || row.webrtc_mode === "real"
      ? { webRtcMode: row.webrtc_mode }
      : {}),
    ...optionalJson<NonNullable<Profile["privacyControls"]>>("privacyControls", row.privacy_controls_json),
    ...optionalJson<ObservedFingerprint>("fpObserved", row.fp_observed_json),
    ...optionalJson<ObservedFingerprint>("fpExpected", row.fp_expected_json),
    ...optionalJson<FingerprintVerdict>("fpVerdict", row.fp_verdict_json),
    cookies: safeParse<CookieRecord[]>(row.cookies_json, []),
    seeded: Boolean(row.seeded),
  };
}

function readStoredFirefoxConfig(raw: unknown): unknown {
  if (raw == null || raw === "") return undefined;
  if (typeof raw !== "string") throw new Error("invalid stored Firefox config encoding");
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("invalid stored Firefox config JSON");
  }
}

function storedProfileEngine(value: unknown): ProfileEngine {
  if (value == null || value === "") return "chromium";
  if (value === "chromium" || value === "firefox") return value;
  throw new Error("unsupported stored profile engine");
}

function readStoredProxy(raw: unknown, quarantined: unknown): { proxy: ProxySpec | null; error?: string } {
  const priorError = typeof quarantined === "string" ? quarantined.trim() : "";
  if (priorError) return { proxy: null, error: priorError };
  if (raw == null || raw === "") return { proxy: null };
  if (typeof raw !== "string") return { proxy: null, error: "invalid stored proxy encoding" };
  let parsed: ProxySpec | null;
  try {
    parsed = JSON.parse(raw) as ProxySpec | null;
  } catch {
    return { proxy: null, error: "invalid stored proxy JSON" };
  }
  try {
    return { proxy: normalizeProxySpec(parsed) };
  } catch (error) {
    return { proxy: null, error: error instanceof Error ? error.message : String(error) };
  }
}

function rowToLaunch(row: any): LaunchInfo {
  const engine = readStoredLaunchEngine(row.engine);
  const firefoxOwner = readStoredFirefoxOwner(row.firefox_owner_json);
  return {
    profileId: row.profile_id,
    pid: row.pid,
    debugPort: row.debug_port,
    ws: row.ws,
    startedAt: row.started_at,
    relayPort: row.relay_port ?? undefined,
    sessionBaseVersion: row.session_base_version ?? undefined,
    binaryPath: row.binary_path ?? undefined,
    userDataDir: row.user_data_dir ?? undefined,
    binarySha256: row.binary_sha256 ?? undefined,
    personaDigest: row.persona_digest ?? undefined,
    headless: row.headless == null ? undefined : Boolean(row.headless),
    background: row.background == null ? undefined : Boolean(row.background),
    aiManaged: row.ai_managed == null ? undefined : Boolean(row.ai_managed),
    searchBootstrapRevision: row.search_bootstrap_revision ?? undefined,
    processGroupId: row.process_group_id ?? undefined,
    rootStartTime: row.root_start_time ?? undefined,
    ...(engine ? { engine } : {}),
    ...(firefoxOwner === undefined ? {} : { firefoxOwner }),
    ...(row.owner_binary_path ? { ownerBinaryPath: row.owner_binary_path } : {}),
    ...(row.persona_json ? { persona: JSON.parse(row.persona_json) } : {}),
  } as LaunchInfo;
}

function readStoredLaunchEngine(value: unknown): "chromium" | "firefox" | undefined {
  if (value == null || value === "") return undefined;
  if (value === "chromium" || value === "firefox") return value;
  throw new Error("unsupported stored launch engine");
}

function readStoredFirefoxOwner(raw: unknown): unknown {
  if (raw == null || raw === "") return undefined;
  if (typeof raw !== "string") throw new Error("invalid stored Firefox owner encoding");
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error("invalid stored Firefox owner JSON");
  }
}

function rowToSavedProxy(row: any): SavedProxyRecord {
  const type = row.type === "socks5" ? "socks5" : row.type === "https" ? "https" : "http";
  const status = ["working", "unstable", "failed", "unavailable", "untested"].includes(row.last_status)
    ? row.last_status
    : "untested";
  return {
    id: String(row.id),
    type,
    host: String(row.host ?? ""),
    port: String(row.port ?? ""),
    user: String(row.user ?? ""),
    pass: String(row.pass ?? ""),
    ...(row.refresh_url ? { refreshUrl: String(row.refresh_url) } : {}),
    ...(row.notes ? { notes: String(row.notes) } : {}),
    status,
    ...(row.last_ip ? { ip: String(row.last_ip) } : {}),
    ...(row.last_country ? { country: String(row.last_country) } : {}),
    ...(row.last_region ? { region: String(row.last_region) } : {}),
    ...(row.last_city ? { city: String(row.last_city) } : {}),
    ...(row.last_checked_at > 0 ? { checkedAt: Number(row.last_checked_at) } : {}),
    createdAt: Number(row.created_at ?? 0),
  };
}

function rowToEphemeralSession(row: any): EphemeralSessionRecord {
  return {
    sessionId: String(row.session_id),
    profileId: String(row.profile_id),
    name: String(row.name ?? ""),
    taskId: String(row.task_id ?? ""),
    engine: row.engine === "firefox" ? "firefox" : "chromium",
    backingType: "isolated_disk",
    storageRoot: String(row.storage_root ?? ""),
    status: String(row.status) as EphemeralStatus,
    deleteOnStop: Boolean(row.delete_on_stop),
    ttlSeconds: Number(row.ttl_seconds ?? 1800),
    createdAt: Number(row.created_at ?? 0),
    expiresAt: Number(row.expires_at ?? 0),
    stoppedAt: Number(row.stopped_at ?? 0),
    purgedAt: Number(row.purged_at ?? 0),
    pid: Number(row.pid ?? 0),
    debugPort: Number(row.debug_port ?? 0),
    proxyLabel: String(row.proxy_label ?? ""),
    attachedSecretCount: Number(row.attached_secret_count ?? 0),
    retryCount: Number(row.retry_count ?? 0),
    lastError: String(row.last_error ?? ""),
    receiptId: String(row.receipt_id ?? ""),
  };
}

function rowToEphemeralReceipt(row: any): EphemeralCleanupReceipt {
  return {
    receiptId: String(row.receipt_id),
    sessionId: String(row.session_id),
    status: (row.status === "failed_cleanup" || row.status === "cleanup_retry" ? row.status : "purged") as EphemeralCleanupReceipt["status"],
    purgedAt: Number(row.purged_at ?? 0),
    residueScan: row.residue_scan === "residual_detected" ? "residual_detected" : "clean",
    deletedCategories: safeParse<string[]>(row.deleted_categories_json, []),
    failedCategories: safeParse<string[]>(row.failed_categories_json, []),
    residualPathsCount: Number(row.residual_paths_count ?? 0),
    backingType: "isolated_disk",
    createdAt: Number(row.created_at ?? 0),
  };
}

function rowToTempSecretMeta(row: any): TempSecretMetadata {
  return {
    secretId: String(row.secret_id),
    type: String(row.type) as TempSecretType,
    label: String(row.label ?? ""),
    scope: String(row.scope ?? ""),
    ownerTaskId: String(row.owner_task_id ?? ""),
    targetKind: String(row.target_kind ?? "none") as TempSecretMetadata["targetKind"],
    targetId: String(row.target_id ?? ""),
    disposePolicy: String(row.dispose_policy ?? "after_success") as TempSecretPolicy,
    maxReads: Number(row.max_reads ?? 1),
    readCount: Number(row.read_count ?? 0),
    status: String(row.status ?? "AVAILABLE") as TempSecretStatus,
    version: Number(row.version ?? 1),
    createdAt: Number(row.created_at ?? 0),
    expiresAt: Number(row.expires_at ?? 0),
    consumedAt: Number(row.consumed_at ?? 0),
    disposedAt: Number(row.disposed_at ?? 0),
    disposeReason: String(row.dispose_reason ?? ""),
    receiptId: String(row.receipt_id ?? ""),
  };
}

function rowToTempEnvAuditEvent(row: any): TempEnvAuditEvent {
  return {
    eventId: String(row.event_id),
    resourceKind: String(row.resource_kind) as TempEnvAuditEvent["resourceKind"],
    resourceId: String(row.resource_id),
    action: String(row.action),
    actor: String(row.actor ?? "ui"),
    requestId: String(row.request_id ?? ""),
    idempotencyKey: String(row.idempotency_key ?? ""),
    result: String(row.result),
    detailCode: String(row.detail_code ?? ""),
    receiptId: String(row.receipt_id ?? ""),
    createdAt: Number(row.created_at ?? 0),
  };
}

function rowToTempEnvSession(row: any): TempEnvSessionRecord {
  const createdAt = Number(row.created_at ?? 0);
  return {
    sessionId: String(row.session_id),
    name: String(row.name ?? ""),
    os: (String(row.os || "win") as TempEnvSessionRecord["os"]),
    engine: row.engine === "firefox" ? "firefox" : "chromium",
    headless: Number(row.headless ?? 0) === 1,
    proxySummary: String(row.proxy_summary ?? ""),
    proxyJson: String(row.proxy_json ?? ""),
    startupUrlsCount: Number(row.startup_urls_count ?? 0),
    userDataDir: String(row.user_data_dir ?? ""),
    status: String(row.status ?? "LAUNCHING") as TempEnvSessionStatus,
    pid: Number(row.pid ?? 0),
    debugPort: Number(row.debug_port ?? 0),
    wsUrl: String(row.ws_url ?? ""),
    pinnedFingerprintJson: String(row.pinned_fingerprint_json ?? "{}"),
    geoipAlignmentJson: String(row.geoip_alignment_json ?? "{}"),
    selfCheckJson: String(row.self_check_json ?? "{}"),
    cleanupVerified: Number(row.cleanup_verified ?? 0) === 1,
    cleanupError: String(row.cleanup_error ?? ""),
    convertedProfileId: String(row.converted_profile_id ?? ""),
    idleTtlMs: Number(row.idle_ttl_ms ?? 0),
    lastActiveAt: Number(row.last_active_at ?? createdAt) || createdAt,
    createdAt,
    closedAt: Number(row.closed_at ?? 0),
  };
}

function rowToDevIdempotencyReceipt(row: any): DevIdempotencyReceipt {
  return {
    idempotencyKey: String(row.idempotency_key ?? ""),
    method: String(row.method ?? ""),
    path: String(row.path ?? ""),
    bodyHash: String(row.body_hash ?? ""),
    statusCode: Number(row.status_code ?? 200),
    responseJson: String(row.response_json ?? "{}"),
    retrySafe: Boolean(row.retry_safe),
    createdAt: Number(row.created_at ?? 0),
  };
}

function rowToDevAuditEvent(row: any): DevAuditEvent {
  return {
    eventId: String(row.event_id ?? ""),
    source: (row.source === "mcp" || row.source === "cli" ? row.source : "local_api"),
    actor: String(row.actor ?? ""),
    action: String(row.action ?? ""),
    resource: String(row.resource ?? ""),
    status: (row.status === "denied" || row.status === "error" ? row.status : "ok"),
    errorCode: String(row.error_code ?? ""),
    requestId: String(row.request_id ?? ""),
    idempotencyKey: String(row.idempotency_key ?? ""),
    detailJson: String(row.detail_json ?? "{}"),
    createdAt: Number(row.created_at ?? 0),
  };
}

function rowToScheduledPlan(row: any): ScheduledPlan {
  let schedule: ScheduledPlanSchedule = { frequency: "daily", hour: 9, minute: 0 };
  try {
    const parsed = JSON.parse(String(row.schedule_json ?? "{}"));
    if (parsed && typeof parsed === "object") schedule = parsed as ScheduledPlanSchedule;
  } catch { /* fallback */ }
  let targetEnvironments: ScheduledPlanTargetEnv[] = [];
  try {
    const parsed = JSON.parse(String(row.target_environments_json ?? "[]"));
    if (Array.isArray(parsed)) targetEnvironments = parsed as ScheduledPlanTargetEnv[];
  } catch { /* fallback */ }
  const status = row.status === "paused" || row.status === "completed" || row.status === "expired"
    ? row.status
    : "active";
  return {
    id: String(row.id),
    name: String(row.name ?? ""),
    definitionRevision: Number(row.definition_revision ?? 1),
    status,
    schedule,
    runLocation: "local",
    environmentMode: "local-browser",
    executionMode: row.execution_mode === "serial" ? "serial" : "parallel",
    targetEnvironments,
    instruction: String(row.instruction ?? ""),
    missedPolicy: row.missed_policy === "catch_up" ? "catch_up" : "skip",
    timezone: String(row.timezone || "UTC"),
    nextRunAtMs: row.next_run_at_ms == null ? null : Number(row.next_run_at_ms),
    lastRunAtMs: row.last_run_at_ms == null ? null : Number(row.last_run_at_ms),
    lastRunStatus: String(row.last_run_status ?? ""),
    lastErrorCode: String(row.last_error_code ?? ""),
    lastErrorMessage: String(row.last_error_message ?? ""),
    createdAtMs: Number(row.created_at_ms ?? 0),
    updatedAtMs: Number(row.updated_at_ms ?? 0),
  };
}

function rowToScheduledPlanRun(row: any): ScheduledPlanRun {
  let conversationIds: string[] = [];
  try {
    const parsed = JSON.parse(String(row.conversation_ids_json ?? "[]"));
    if (Array.isArray(parsed)) conversationIds = parsed.map(String);
  } catch { /* fallback */ }
  const triggerKind = row.trigger_kind === "manual" || row.trigger_kind === "catch_up"
    ? row.trigger_kind
    : "scheduled";
  const status = row.status === "completed" || row.status === "failed" || row.status === "interrupted"
    ? row.status
    : "running";
  return {
    runId: String(row.run_id),
    planId: String(row.plan_id),
    planName: String(row.plan_name ?? ""),
    triggerKind,
    status,
    startedAtMs: Number(row.started_at_ms ?? 0),
    completedAtMs: row.completed_at_ms == null ? null : Number(row.completed_at_ms),
    conversationIds,
    errorCode: String(row.error_code ?? ""),
    errorMessage: String(row.error_message ?? ""),
  };
}
