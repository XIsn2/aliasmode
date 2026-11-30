import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from "node:fs";
import { dirname, join } from "node:path";

const MAX_ERROR_LOG_BYTES = 5 * 1024 * 1024;
const ERROR_LOG_FILE_PATTERN = /^error-\d{4}-\d{2}-\d{2}(?:\.\d+)?\.log$/;

let fallbackStateRoot: string | null = null;
let cachedDir: string | null = null;

function todayDateTag(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function localTimestamp(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  const hh = String(now.getHours()).padStart(2, "0");
  const mm = String(now.getMinutes()).padStart(2, "0");
  const ss = String(now.getSeconds()).padStart(2, "0");
  const ms = String(now.getMilliseconds()).padStart(3, "0");
  return `${y}-${m}-${d} ${hh}:${mm}:${ss}.${ms}`;
}

function redactSensitiveText(text: string): string {
  return text
    .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, "Bearer [REDACTED]")
    .replace(/(https?:\/\/)([^:@/\s]+):([^@/\s]+)@/gi, "$1[REDACTED]@");
}

function defaultInstallRoot(): string {
  const envDir = process.env.MLIONIX_INSTALL_DIR?.trim();
  if (envDir) return envDir;
  const compiled = typeof ALIASMODE_COMPILED !== "undefined" && ALIASMODE_COMPILED === true;
  if (compiled) return dirname(process.execPath);
  return process.cwd();
}

export function initSystemErrorLogging(stateRoot?: string): string {
  if (stateRoot) fallbackStateRoot = stateRoot;
  cachedDir = null;
  return resolveErrorLogDir();
}

export function resolveErrorLogDir(): string {
  if (cachedDir) return cachedDir;
  const candidates = [join(defaultInstallRoot(), "logs")];
  if (fallbackStateRoot) {
    candidates.push(join(fallbackStateRoot, "logs", "errors"));
  }
  for (const dir of candidates) {
    try {
      mkdirSync(dir, { recursive: true });
      cachedDir = dir;
      return dir;
    } catch {
      // Try next writable location
    }
  }
  const fallback = candidates[candidates.length - 1]!;
  cachedDir = fallback;
  return fallback;
}

function formatErrorBody(error: unknown, detail?: string): string {
  if (error instanceof Error) {
    const base = error.stack || `${error.name}: ${error.message}`;
    return detail ? `${base}\nDetail: ${detail}` : base;
  }
  const msg = typeof error === "string" ? error : String(error);
  return detail ? `${msg}\nDetail: ${detail}` : msg;
}

export function recordSystemError(source: string, error: unknown, detail?: string): void {
  try {
    const dir = resolveErrorLogDir();
    mkdirSync(dir, { recursive: true });
    const file = join(dir, `error-${todayDateTag()}.log`);
    try {
      if (existsSync(file) && statSync(file).size > MAX_ERROR_LOG_BYTES) {
        renameSync(file, file.replace(/\.log$/, `.${Date.now()}.log`));
      }
    } catch {}
    const safeSource = redactSensitiveText(String(source || "system").trim() || "system");
    const safeBody = redactSensitiveText(formatErrorBody(error, detail)).trim();
    const entry = `[${localTimestamp()}] [${safeSource}] ${safeBody}\n`;
    appendFileSync(file, entry, "utf8");
  } catch {
    // Error logging must never crash callers.
  }
}

export interface SystemErrorLogFileInfo {
  name: string;
  size: number;
  mtimeMs: number;
}

export interface SystemErrorLogSnapshot {
  dir: string;
  files: SystemErrorLogFileInfo[];
  activeFile: string | null;
  content: string;
}

export function getSystemErrorLogsSnapshot(maxBytes = 64 * 1024): SystemErrorLogSnapshot {
  const dir = resolveErrorLogDir();
  try {
    mkdirSync(dir, { recursive: true });
  } catch {}
  let files: SystemErrorLogFileInfo[] = [];
  try {
    files = readdirSync(dir)
      .filter((name) => ERROR_LOG_FILE_PATTERN.test(name))
      .map((name) => {
        try {
          const st = statSync(join(dir, name));
          return { name, size: st.size, mtimeMs: st.mtimeMs };
        } catch {
          return { name, size: 0, mtimeMs: 0 };
        }
      })
      .sort((a, b) => b.name.localeCompare(a.name) || b.mtimeMs - a.mtimeMs);
  } catch {
    files = [];
  }

  const activeFile = files[0]?.name ?? null;
  let content = "";
  if (activeFile) {
    try {
      const full = join(dir, activeFile);
      const buf = readFileSync(full, "utf8");
      content = buf.length > maxBytes ? buf.slice(-maxBytes) : buf;
    } catch {
      content = "";
    }
  }
  return { dir, files, activeFile, content };
}
