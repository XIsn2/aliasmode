import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve, sep } from "node:path";
import type { EphemeralLaunchHandle, Launcher } from "./launcher.ts";
import { checkProxy, type ProxyCheckResult } from "./proxy-check.ts";
import { lookupProxyExitLocation, type ExitLocation } from "./geoip.ts";
import { localeForCountry, localeForTimezone } from "./profile-locale.ts";
import { parseExport } from "./parse.ts";
import type { ProfileStore, TempEnvSessionRecord, TempEnvSessionStatus } from "./store.ts";
import type { TempSecretBroker } from "./temp-secret-broker.ts";
import type { CookieRecord, Profile, ProxySpec } from "./types.ts";
import {
  TempEnvCdpStealthGuard,
  areTimezonesEquivalent,
  buildTempEnvSelfCheckJs,
  clientHintsPlatformForOs,
  deriveTempEnvNoiseSeed,
  evaluateFontConsistency,
  resolveCountryLocale,
} from "./temp-env-stealth.ts";
import { getOrCreateTempEnvProxyPool, type TempEnvProxyPool } from "./temp-env-proxy-pool.ts";
import { getOrCreateTempEnvMailbox, type TempEnvMailboxManager } from "./temp-env-mailbox.ts";
import { TempEnvCaptureManager } from "./temp-env-capture.ts";

export type TempEnvHistoryRetention = "24h" | "7d" | "30d" | "manual";
const TEMP_ENV_HISTORY_RETENTION_PREF = "tempEnvHistoryRetention";
const TEMP_ENV_AUDIT_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const RETENTION_MS_MAP: Record<TempEnvHistoryRetention, number> = {
  "24h": 24 * 60 * 60 * 1000,
  "7d": 7 * 24 * 60 * 60 * 1000,
  "30d": 30 * 24 * 60 * 60 * 1000,
  manual: 0,
};

export const TEMP_ENV_MAX_BATCH = 25;
export const TEMP_ENV_MAX_STARTUP_URLS = 10;

export class TempEnvError extends Error {
  constructor(
    message: string,
    readonly httpStatus: number = 400,
    readonly errorClass: string = "INVALID_ARGUMENT",
  ) {
    super(message);
    this.name = "TempEnvError";
  }
}

export interface TempEnvPinnedFingerprint {
  os: "win" | "mac" | "linux";
  engine?: "chromium" | "firefox";
  ua: string;
  resolution: string;
  cpuCores: number;
  webglVendor: string;
  webglRenderer: string;
  noiseSeed: string;
  clientHintsPlatform?: string;
  architecture?: string;
  bitness?: string;
}

export interface TempEnvGeoIpAlignment {
  status: "aligned" | "partial" | "unknown";
  resolvedLocale: string;
  resolvedTimezone: string;
  countryCode?: string;
  exitIp?: string;
  latitude?: number;
  longitude?: number;
  conflicts: string[];
  warnings: string[];
}

export interface TempEnvSelfCheckItem {
  field: string;
  label: string;
  expected: string;
  actual: string;
  matched: boolean;
  warning?: string;
}

export interface TempEnvSelfCheckReport {
  status: "aligned" | "partial" | "unknown";
  checkedAt: number;
  items: TempEnvSelfCheckItem[];
  mismatchedFields: string[];
  warnings: string[];
}

export interface CreateTempEnvInput {
  os?: "win" | "mac" | "linux";
  engine?: "chromium" | "firefox";
  proxy?: ProxySpec | null;
  savedProxyId?: string;
  useProxyPool?: boolean;
  proxyPoolEntryId?: string;
  enableTrafficSplit?: boolean;
  startupUrls?: string[];
  count?: number;
  headless?: boolean;
  explicitLocale?: string;
  explicitTimezone?: string;
  /** Idle auto-destroy TTL in minutes. 0 or omitted means manual close only (default). */
  idleTtlMinutes?: number;
  actor?: string;
}

export interface TempEnvSessionView {
  sessionId: string;
  name: string;
  os: "win" | "mac" | "linux";
  engine: "chromium" | "firefox";
  headless: boolean;
  proxySummary: string;
  startupUrlsCount: number;
  status: TempEnvSessionStatus;
  pid: number;
  debugPort: number;
  pinnedFingerprint: TempEnvPinnedFingerprint;
  geoipAlignment: TempEnvGeoIpAlignment;
  selfCheck: TempEnvSelfCheckReport | null;
  cleanupVerified: boolean;
  cleanupError: string;
  convertedProfileId: string;
  idleTtlMs: number;
  lastActiveAt: number;
  cdpStealthActive: boolean;
  cdpSyncedTargets: number;
  createdAt: number;
  closedAt: number;
}

export interface TempEnvDestroyResult {
  sessionId: string;
  verified: boolean;
  error?: string;
  dirName: string;
  verifiedAt: number;
}

export interface TempEnvManagerDeps {
  checkProxyFn?: (proxy: ProxySpec) => Promise<ProxyCheckResult>;
  lookupGeoIpFn?: (proxy: ProxySpec) => Promise<ExitLocation | null>;
  launchBrowserFn?: (opts: {
    sessionId: string;
    name: string;
    userDataDir: string;
    downloadsDir: string;
    crashDumpsDir: string;
    proxy: ProxySpec | null;
    headless: boolean;
    launchArgs: string[];
  }) => Promise<EphemeralLaunchHandle>;
  runSelfCheckFn?: (
    handle: EphemeralLaunchHandle,
    expected: {
      locale: string;
      timezone: string;
      fingerprint: TempEnvPinnedFingerprint;
      hasProxy: boolean;
    },
  ) => Promise<TempEnvSelfCheckReport>;
  exportCookiesFn?: (handle: EphemeralLaunchHandle) => Promise<CookieRecord[]>;
  proxyPool?: TempEnvProxyPool;
  mailbox?: TempEnvMailboxManager;
  capture?: TempEnvCaptureManager;
}

const OS_PRESETS: Record<"win" | "mac" | "linux", { ua: string; firefoxUa: string; resolution: string; webglVendor: string; webglRenderer: string; platform: string }> = {
  win: {
    ua: "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
    firefoxUa: "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:136.0) Gecko/20100101 Firefox/136.0",
    resolution: "1920*1080",
    webglVendor: "Google Inc. (NVIDIA)",
    webglRenderer: "ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0)",
    platform: "Win32",
  },
  mac: {
    ua: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
    firefoxUa: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:136.0) Gecko/20100101 Firefox/136.0",
    resolution: "1440*900",
    webglVendor: "Google Inc. (Apple)",
    webglRenderer: "ANGLE (Apple, Apple M2, OpenGL 4.1)",
    platform: "MacIntel",
  },
  linux: {
    ua: "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36",
    firefoxUa: "Mozilla/5.0 (X11; Linux x86_64; rv:136.0) Gecko/20100101 Firefox/136.0",
    resolution: "1920*1080",
    webglVendor: "Google Inc. (Mesa)",
    webglRenderer: "ANGLE (Mesa, llvmpipe (LLVM 15.0.7, 256 bits), OpenGL 4.5)",
    platform: "Linux x86_64",
  },
};

function sanitizeStartupUrls(raw?: string[]): string[] {
  if (!Array.isArray(raw)) return [];
  const out: string[] = [];
  for (const item of raw) {
    const s = String(item ?? "").trim();
    if (!s) continue;
    const candidate = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(s) ? s : `https://${s}`;
    try {
      const u = new URL(candidate);
      if (u.protocol === "http:" || u.protocol === "https:") {
        out.push(u.toString());
      }
    } catch {
      throw new TempEnvError(`无效的起始网址：${s}`, 400, "INVALID_URL");
    }
    if (out.length > TEMP_ENV_MAX_STARTUP_URLS) {
      throw new TempEnvError(`起始网址最多支持 ${TEMP_ENV_MAX_STARTUP_URLS} 个`, 400, "TOO_MANY_URLS");
    }
  }
  return out;
}

function summarizeProxy(proxy: ProxySpec | null): string {
  if (!proxy) return "直连（无代理）";
  const scheme = proxy.type || "http";
  return `${scheme}://${proxy.host}:${proxy.port}`;
}

function buildPinnedFingerprint(
  sessionId: string,
  os: "win" | "mac" | "linux",
  engine: "chromium" | "firefox" = "chromium",
  exitIp?: string,
): TempEnvPinnedFingerprint {
  const preset = OS_PRESETS[os] ?? OS_PRESETS.win;
  const seed = deriveTempEnvNoiseSeed(sessionId, exitIp);
  const coreChoices = [4, 8, 12, 16];
  const cpuCores = coreChoices[parseInt(seed.slice(0, 2), 16) % coreChoices.length] ?? 8;
  const ch = clientHintsPlatformForOs(os);
  return {
    os,
    engine,
    ua: engine === "firefox" ? preset.firefoxUa : preset.ua,
    resolution: preset.resolution,
    cpuCores,
    webglVendor: preset.webglVendor,
    webglRenderer: preset.webglRenderer,
    noiseSeed: seed,
    ...(engine === "chromium"
      ? {
          clientHintsPlatform: ch.platform,
          architecture: ch.architecture,
          bitness: ch.bitness,
        }
      : {}),
  };
}

function parseJsonSafe<T>(raw: string, fallback: T): T {
  try {
    if (!raw || raw === "{}") return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export function evaluateReadOnlyProbe(
  probe: {
    language?: string;
    languages?: string[];
    timezone?: string;
    screenWidth?: number;
    screenHeight?: number;
    availWidth?: number;
    availHeight?: number;
    innerWidth?: number;
    innerHeight?: number;
    outerWidth?: number;
    outerHeight?: number;
    dpr?: number;
    hardwareConcurrency?: number;
    webglAvailable?: boolean;
    webgl2Available?: boolean;
    webglVendor?: string;
    webglRenderer?: string;
    userAgent?: string;
    platform?: string;
    uaDataPlatform?: string;
    uaDataPlatformVersion?: string;
    uaDataArchitecture?: string;
    uaDataBitness?: string;
    uaDataBrands?: Array<{ brand: string; version: string }>;
    webrtcPrivateIps?: string[];
    detectedFonts?: string[];
  },
  expected: {
    locale: string;
    timezone: string;
    fingerprint: TempEnvPinnedFingerprint;
    hasProxy: boolean;
  },
): TempEnvSelfCheckReport {
  const items: TempEnvSelfCheckItem[] = [];
  const mismatchedFields: string[] = [];
  const warnings: string[] = [];

  const expLang = expected.locale.toLowerCase();
  const actLang = (probe.language ?? "").trim();
  const firstLangs = Array.isArray(probe.languages) && probe.languages.length > 0 ? String(probe.languages[0] ?? "").trim() : "";
  const langMatched = !!actLang && (actLang.toLowerCase() === expLang || actLang.toLowerCase().startsWith(expLang.split("-")[0]!));
  const langsFirstMatched = !firstLangs || firstLangs.toLowerCase().startsWith(expLang.split("-")[0]!);
  const overallLangMatched = langMatched && langsFirstMatched;
  items.push({
    field: "locale",
    label: "语言 (language / languages)",
    expected: expected.locale,
    actual: `${actLang || "未知"}${firstLangs ? ` [${probe.languages!.slice(0, 3).join(", ")}]` : ""}`,
    matched: overallLangMatched,
    ...(overallLangMatched ? {} : { warning: `语言不一致：期望 ${expected.locale}，实际 ${actLang || "未知"}${firstLangs ? ` / [${firstLangs}]` : ""}` }),
  });
  if (!overallLangMatched) {
    mismatchedFields.push("locale");
    warnings.push(`语言不一致：期望 ${expected.locale}，实际 ${actLang || "未知"}`);
  }

  const actTz = (probe.timezone ?? "").trim();
  const tzMatched = !!actTz && areTimezonesEquivalent(actTz, expected.timezone);
  items.push({
    field: "timezone",
    label: "时区 (Intl.DateTimeFormat)",
    expected: expected.timezone,
    actual: actTz || "未知",
    matched: tzMatched,
    ...(tzMatched ? {} : { warning: `时区不一致：期望 ${expected.timezone}，实际 ${actTz || "未知"}` }),
  });
  if (!tzMatched) {
    mismatchedFields.push("timezone");
    warnings.push(`时区不一致：期望 ${expected.timezone}，实际 ${actTz || "未知"}`);
  }

  const sw = Number(probe.screenWidth ?? 0);
  const sh = Number(probe.screenHeight ?? 0);
  const ow = Number(probe.outerWidth ?? 0);
  const oh = Number(probe.outerHeight ?? 0);
  const iw = Number(probe.innerWidth ?? 0);
  const ih = Number(probe.innerHeight ?? 0);
  const screenOk = sw > 0 && sh > 0 && ow <= sw + 32 && oh <= sh + 64 && iw <= Math.max(ow, sw) && ih <= Math.max(oh, sh);
  items.push({
    field: "screen",
    label: "屏幕/视口尺寸一致性",
    expected: `window <= screen (${expected.fingerprint.resolution})`,
    actual: `${sw}x${sh} / outer ${ow}x${oh} / inner ${iw}x${ih} (dpr=${probe.dpr ?? 1})`,
    matched: screenOk,
    ...(screenOk ? {} : { warning: "窗口或视口尺寸超出屏幕边界" }),
  });
  if (!screenOk) {
    mismatchedFields.push("screen");
    warnings.push("窗口或视口尺寸超出屏幕边界");
  }

  const actCpu = Number(probe.hardwareConcurrency ?? 0);
  const cpuOk = actCpu > 0;
  items.push({
    field: "hardwareConcurrency",
    label: "CPU 逻辑核心数",
    expected: `${expected.fingerprint.cpuCores}`,
    actual: actCpu > 0 ? String(actCpu) : "未知",
    matched: cpuOk,
  });

  const actVendor = probe.webglVendor ?? "";
  const actRenderer = probe.webglRenderer ?? "";
  const webglOk = Boolean(actVendor || actRenderer || probe.webglAvailable);
  const webglTag =
    probe.webglAvailable !== undefined || probe.webgl2Available !== undefined
      ? ` [WebGL1:${probe.webglAvailable ? "✓" : "×"} WebGL2:${probe.webgl2Available ? "✓" : "×"}]`
      : "";
  items.push({
    field: "webgl",
    label: "WebGL 显卡指纹",
    expected: `${expected.fingerprint.webglVendor}`,
    actual: webglOk ? `${actVendor} / ${actRenderer}${webglTag}`.slice(0, 110) : "未暴露",
    matched: webglOk,
  });

  const expPlatform = OS_PRESETS[expected.fingerprint.os].platform;
  const expCh = clientHintsPlatformForOs(expected.fingerprint.os);
  const actPlatform = (probe.platform ?? "").trim();
  const actChPlat = (probe.uaDataPlatform ?? "").trim();
  const actChArch = (probe.uaDataArchitecture ?? "").trim();
  const uaPlatMatched = !actPlatform || actPlatform.toLowerCase().includes(expPlatform.slice(0, 3).toLowerCase());
  const chPlatMatched = !actChPlat || actChPlat.toLowerCase() === expCh.platform.toLowerCase();
  const chArchMatched = !actChArch || actChArch.toLowerCase() === expCh.architecture.toLowerCase();
  const uaOverall = uaPlatMatched && chPlatMatched && chArchMatched;
  const chSummary = actChPlat
    ? ` (CH: ${actChPlat}${probe.uaDataPlatformVersion ? ` ${probe.uaDataPlatformVersion}` : ""}${actChArch ? ` / ${actChArch}` : ""}${probe.uaDataBitness ? `-${probe.uaDataBitness}` : ""})`
    : "";
  items.push({
    field: "uaConsistency",
    label: "UA / Platform / Client Hints 一致性",
    expected: `${expPlatform} (CH: ${expCh.platform}/${expCh.architecture})`,
    actual: `${actPlatform || "未知"}${chSummary}`,
    matched: uaOverall,
    ...(uaOverall ? {} : { warning: `平台或 Client Hints 不一致：期望 ${expPlatform} / ${expCh.platform}，实际 ${actPlatform || "未知"}${chSummary}` }),
  });
  if (!uaOverall) {
    mismatchedFields.push("uaConsistency");
    warnings.push(`平台或 Client Hints 不一致：期望 ${expPlatform} / ${expCh.platform}`);
  }

  if (Array.isArray(probe.detectedFonts) && probe.detectedFonts.length > 0) {
    const fontCheck = evaluateFontConsistency(expected.fingerprint.os, probe.detectedFonts);
    items.push({
      field: "fonts",
      label: "OS 字体白名单一致性",
      expected: `仅暴露 ${expected.fingerprint.os.toUpperCase()} 常用字体`,
      actual: fontCheck.matched
        ? `通过（已检出 ${probe.detectedFonts.length} 个匹配字体）`
        : `检测到跨系统字体：${fontCheck.crossOsFonts.join(", ")}`,
      matched: fontCheck.matched,
      ...(fontCheck.matched ? {} : { warning: `检测到跨 OS 标志字体：${fontCheck.crossOsFonts.join(", ")}` }),
    });
    if (!fontCheck.matched) {
      mismatchedFields.push("fonts");
      warnings.push(`检测到跨 OS 标志字体：${fontCheck.crossOsFonts.join(", ")}`);
    }
  }

  if (expected.hasProxy) {
    const leaked = (probe.webrtcPrivateIps ?? []).filter(Boolean);
    const webrtcOk = leaked.length === 0;
    items.push({
      field: "webrtcLeak",
      label: "WebRTC IPv4/IPv6 私网防泄漏",
      expected: "无本机私网 IP 泄漏",
      actual: webrtcOk ? "通过（未检测到私网 IPv4/IPv6）" : `检测到私网 IP：${leaked.join(", ")}`,
      matched: webrtcOk,
      ...(webrtcOk ? {} : { warning: `WebRTC 检测到私网 IP 泄漏：${leaked.join(", ")}` }),
    });
    if (!webrtcOk) {
      mismatchedFields.push("webrtcLeak");
      warnings.push(`WebRTC 检测到私网 IP 泄漏：${leaked.join(", ")}`);
    }
  }

  const status: TempEnvSelfCheckReport["status"] =
    !actLang && !actTz ? "unknown" : mismatchedFields.length === 0 ? "aligned" : "partial";

  return {
    status,
    checkedAt: Date.now(),
    items,
    mismatchedFields,
    warnings,
  };
}

async function runCdpCommand(wsUrl: string, method: string, params: Record<string, unknown> = {}, timeoutMs = 3500): Promise<any> {
  return await new Promise((resolvePromise, rejectPromise) => {
    let settled = false;
    const finish = (ok: boolean, val: unknown) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { ws.close(); } catch {}
      if (ok) resolvePromise(val);
      else rejectPromise(val);
    };
    const ws = new WebSocket(wsUrl);
    const id = Math.floor(Math.random() * 100000) + 1;
    const timer = setTimeout(() => {
      finish(false, new Error(`CDP ${method} timeout`));
    }, timeoutMs);
    ws.onopen = () => {
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        finish(false, e);
      }
    };
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.id === id) {
          if (msg.error) finish(false, new Error(msg.error.message || JSON.stringify(msg.error)));
          else finish(true, msg.result);
        }
      } catch {}
    };
    ws.onerror = () => {
      finish(false, new Error(`CDP ${method} websocket error`));
    };
    ws.onclose = () => {
      finish(false, new Error(`CDP ${method} websocket closed`));
    };
  });
}

async function findFirstPageWs(port: number): Promise<string | null> {
  try {
    const res = await fetch(`http://127.0.0.1:${port}/json/list`, { signal: AbortSignal.timeout(2500) });
    if (!res.ok) return null;
    const list = (await res.json()) as Array<{ type?: string; webSocketDebuggerUrl?: string }>;
    const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
    return page?.webSocketDebuggerUrl ?? null;
  } catch {
    return null;
  }
}

async function defaultRunSelfCheck(
  handle: EphemeralLaunchHandle,
  expected: { locale: string; timezone: string; fingerprint: TempEnvPinnedFingerprint; hasProxy: boolean },
): Promise<TempEnvSelfCheckReport> {
  const pageWs = await findFirstPageWs(handle.port);
  if (!pageWs) {
    return {
      status: "unknown",
      checkedAt: Date.now(),
      items: [],
      mismatchedFields: [],
      warnings: ["未找到可探测的页面目标，状态标记为未验证"],
    };
  }
  const expression = buildTempEnvSelfCheckJs(expected.hasProxy);
  try {
    const evalRes = await runCdpCommand(pageWs, "Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
    });
    const value = evalRes?.result?.value;
    if (!value || typeof value !== "object") {
      return {
        status: "unknown",
        checkedAt: Date.now(),
        items: [],
        mismatchedFields: [],
        warnings: ["自检探针未返回有效数据"],
      };
    }
    return evaluateReadOnlyProbe(value, expected);
  } catch (error) {
    return {
      status: "unknown",
      checkedAt: Date.now(),
      items: [],
      mismatchedFields: [],
      warnings: [`自检探针执行失败：${error instanceof Error ? error.message : String(error)}`],
    };
  }
}

async function defaultExportCookies(handle: EphemeralLaunchHandle): Promise<CookieRecord[]> {
  const pageWs = await findFirstPageWs(handle.port);
  if (!pageWs) return [];
  try {
    const res = await runCdpCommand(pageWs, "Network.getAllCookies", {});
    const cookies = Array.isArray(res?.cookies) ? res.cookies : [];
    return cookies.map((c: any): CookieRecord => ({
      name: String(c.name ?? ""),
      value: String(c.value ?? ""),
      domain: String(c.domain ?? ""),
      path: String(c.path ?? "/"),
      secure: Boolean(c.secure),
      httpOnly: Boolean(c.httpOnly),
      sameSite: c.sameSite === "Strict" || c.sameSite === "Lax" || c.sameSite === "None" ? c.sameSite : undefined,
      expires: typeof c.expires === "number" && c.expires > 0 ? c.expires : undefined,
    })).filter((c: CookieRecord) => Boolean(c.name && c.domain));
  } catch {
    return [];
  }
}

export class TempEnvManager {
  readonly proxyPool: TempEnvProxyPool;
  readonly mailbox: TempEnvMailboxManager;
  readonly capture: TempEnvCaptureManager;
  private readonly runningHandles = new Map<string, EphemeralLaunchHandle>();
  private readonly stealthGuards = new Map<string, TempEnvCdpStealthGuard>();
  private readonly launchAborters = new Map<string, AbortController>();
  private readonly tempBaseDir: string;
  private readonly preservedDownloadsDir: string;
  private readonly checkProxyFn: (proxy: ProxySpec) => Promise<ProxyCheckResult>;
  private readonly lookupGeoIpFn: (proxy: ProxySpec) => Promise<ExitLocation | null>;
  private readonly runSelfCheckFn: NonNullable<TempEnvManagerDeps["runSelfCheckFn"]>;
  private readonly exportCookiesFn: NonNullable<TempEnvManagerDeps["exportCookiesFn"]>;
  private idleReaperTimer: ReturnType<typeof setInterval> | null = null;
  private lastPruneAt = 0;

  constructor(
    private readonly store: ProfileStore,
    private readonly launcher: Launcher,
    private readonly secretBroker: TempSecretBroker,
    private readonly log: (msg: string) => void = () => {},
    private readonly deps: TempEnvManagerDeps = {},
  ) {
    const dataRoot = resolve(this.launcher.getDataRoot());
    this.tempBaseDir = join(dirname(dataRoot), "temp-environments");
    this.preservedDownloadsDir = join(homedir(), "Downloads");
    this.checkProxyFn = deps.checkProxyFn ?? ((p) => checkProxy(p, { timeoutMs: 7000 }));
    this.lookupGeoIpFn = deps.lookupGeoIpFn ?? ((p) => lookupProxyExitLocation(p, { waitMs: 5000 }));
    this.runSelfCheckFn = deps.runSelfCheckFn ?? defaultRunSelfCheck;
    this.exportCookiesFn = deps.exportCookiesFn ?? defaultExportCookies;
    this.proxyPool = getOrCreateTempEnvProxyPool(store, log, deps.proxyPool);
    this.mailbox = getOrCreateTempEnvMailbox(store, log, deps.mailbox, {
      redactFn: (s) => this.secretBroker.redactOutboundText(s),
    });
    this.capture = deps.capture ?? new TempEnvCaptureManager(log);
    this.idleReaperTimer = setInterval(() => {
      void this.reapIdleSessions();
      if (Date.now() - this.lastPruneAt >= 15 * 60_000) {
        this.pruneExpiredHistory();
      }
    }, 30_000);
    this.idleReaperTimer.unref?.();
  }

  dispose(): void {
    if (this.idleReaperTimer) {
      clearInterval(this.idleReaperTimer);
      this.idleReaperTimer = null;
    }
    for (const guard of this.stealthGuards.values()) {
      guard.close();
    }
    this.stealthGuards.clear();
    for (const ac of this.launchAborters.values()) {
      ac.abort();
    }
    this.launchAborters.clear();
    this.capture.dispose();
    this.proxyPool.dispose();
  }

  getHistoryRetention(): TempEnvHistoryRetention {
    const raw = (this.store.getUiPreference(TEMP_ENV_HISTORY_RETENTION_PREF) ?? "7d").trim();
    if (raw === "24h" || raw === "7d" || raw === "30d" || raw === "manual") return raw;
    return "7d";
  }

  setHistoryRetention(value: TempEnvHistoryRetention): { retention: TempEnvHistoryRetention; pruned: number } {
    const normalized: TempEnvHistoryRetention =
      value === "24h" || value === "7d" || value === "30d" || value === "manual" ? value : "7d";
    this.store.setUiPreference(TEMP_ENV_HISTORY_RETENTION_PREF, normalized);
    const { historyPruned } = this.pruneExpiredHistory();
    return { retention: normalized, pruned: historyPruned };
  }

  deleteHistorySession(sessionId: string): boolean {
    const rec = this.store.getTempEnvSession(sessionId);
    if (!rec) throw new TempEnvError(`临时环境不存在：${sessionId}`, 404, "NOT_FOUND");
    if (rec.status !== "PURGED" && rec.status !== "CONVERTED" && rec.status !== "LAUNCH_FAILED") {
      throw new TempEnvError("仅支持删除已结束的历史记录", 409, "INVALID_STATE");
    }
    return this.store.deleteTempEnvSession(sessionId);
  }

  clearHistory(): number {
    return this.store.clearTempEnvHistory();
  }

  pruneExpiredHistory(nowMs = Date.now()): { historyPruned: number; auditPruned: number } {
    this.lastPruneAt = nowMs;
    const retention = this.getHistoryRetention();
    const maxAgeMs = RETENTION_MS_MAP[retention];
    const historyPruned = maxAgeMs > 0 ? this.store.pruneTempEnvHistory(nowMs - maxAgeMs) : 0;
    const auditPruned = this.store.pruneTempEnvAuditEvents(nowMs - TEMP_ENV_AUDIT_RETENTION_MS);
    if (historyPruned > 0 || auditPruned > 0) {
      this.log(`temp-env history prune: retention=${retention}, history=${historyPruned}, audit=${auditPruned}`);
    }
    return { historyPruned, auditPruned };
  }

  touchSession(sessionId: string, nowMs = Date.now()): void {
    const rec = this.store.getTempEnvSession(sessionId);
    if (!rec || rec.status !== "RUNNING") return;
    this.store.upsertTempEnvSession({ ...rec, lastActiveAt: nowMs });
  }

  getRunningHandle(sessionId: string): EphemeralLaunchHandle | null {
    return this.runningHandles.get(sessionId) ?? null;
  }

  async reapIdleSessions(nowMs = Date.now()): Promise<string[]> {
    const reaped: string[] = [];
    for (const rec of this.store.listTempEnvSessions(200)) {
      if (rec.status !== "RUNNING" || rec.idleTtlMs <= 0) continue;
      const lastActive = rec.lastActiveAt > 0 ? rec.lastActiveAt : rec.createdAt;
      if (nowMs - lastActive >= rec.idleTtlMs) {
        try {
          await this.closeSession(rec.sessionId, "idle_ttl_reaper");
          reaped.push(rec.sessionId);
        } catch {}
      }
    }
    return reaped;
  }

  getTempBaseDir(): string {
    return this.tempBaseDir;
  }

  private assertContainedTempDir(dirPath: string): string {
    const base = resolve(this.tempBaseDir);
    const target = resolve(dirPath);
    const prefix = base.endsWith(sep) ? base : base + sep;
    const valid = process.platform === "win32"
      ? target.toLowerCase().startsWith(prefix.toLowerCase()) && target.toLowerCase() !== base.toLowerCase()
      : target.startsWith(prefix) && target !== base;
    if (!valid) {
      throw new TempEnvError(`拒绝删除越界目录：${basename(target)}`, 400, "PATH_GUARD_REJECTED");
    }
    return target;
  }

  /**
   * P0-1: Verified destruction with read-back check.
   * Never falsely reports success; enqueues failed deletions into startup cleanup queue;
   * writes sanitized audit trail (directory basename + timestamp + verification result, zero URLs).
   */
  destroyTempDirWithVerification(dirPath: string, sessionId: string, actor = "system"): TempEnvDestroyResult {
    const target = this.assertContainedTempDir(dirPath);
    const dirName = basename(target);
    let errorText: string | undefined;

    if (existsSync(target)) {
      try {
        rmSync(target, { recursive: true, force: true });
      } catch (error) {
        errorText = error instanceof Error ? error.message : String(error);
      }
    }

    // Read-back verification
    const stillExists = existsSync(target);
    const verified = !stillExists;
    const verifiedAt = Date.now();
    if (!verified && !errorText) {
      errorText = "读回验证失败：目录删除后仍存在（可能被进程占用）";
    }

    if (!verified) {
      this.store.enqueueTempEnvCleanup({
        id: `q_${sessionId}`,
        sessionId,
        dirPath: target,
        reason: "readback_verification_failed",
        attempts: 1,
        lastError: errorText ?? "still_exists",
        createdAt: verifiedAt,
      });
    } else {
      this.store.removeTempEnvCleanupQueueItem(`q_${sessionId}`);
    }

    // Audit trail — strictly no URLs or sensitive payloads
    this.store.appendTempEnvAuditEvent({
      eventId: `evt_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
      resourceKind: "temp_env",
      resourceId: sessionId,
      action: "destroy_verified",
      actor,
      requestId: "",
      idempotencyKey: "",
      result: verified ? "VERIFIED_DELETED" : "CLEANUP_FAILED",
      detailCode: verified ? `dir:${dirName}` : `dir:${dirName};err:${(errorText ?? "").slice(0, 80)}`,
      receiptId: `rcpt_${randomUUID().replace(/-/g, "").slice(0, 10)}`,
      createdAt: verifiedAt,
    });

    return {
      sessionId,
      verified,
      ...(errorText ? { error: errorText } : {}),
      dirName,
      verifiedAt,
    };
  }

  /**
   * P0-1: Startup scan & reconciliation — cleans crash remnants and queued failed deletions.
   */
  reconcileOnStartup(): { cleanedQueue: number; cleanedOrphans: number; failed: number } {
    let cleanedQueue = 0;
    let cleanedOrphans = 0;
    let failed = 0;

    // 1. Mark any stale RUNNING/LAUNCHING sessions from previous crash and destroy their dirs
    const sessions = this.store.listTempEnvSessions(500);
    const activeDirs = new Set<string>();
    for (const s of sessions) {
      if (s.status === "RUNNING" || s.status === "LAUNCHING" || s.status === "CLOSING") {
        if (s.userDataDir) {
          const res = this.destroyTempDirWithVerification(s.userDataDir, s.sessionId, "startup_reconcile");
          this.store.upsertTempEnvSession({
            ...s,
            status: res.verified ? "PURGED" : "CLEANUP_FAILED",
            cleanupVerified: res.verified,
            cleanupError: res.error ?? "",
            closedAt: Date.now(),
          });
          if (res.verified) cleanedOrphans++;
          else failed++;
        }
      }
    }

    // 2. Process cleanup retry queue
    for (const item of this.store.listTempEnvCleanupQueue()) {
      try {
        const res = this.destroyTempDirWithVerification(item.dirPath, item.sessionId || item.id, "startup_queue");
        if (res.verified) {
          this.store.removeTempEnvCleanupQueueItem(item.id);
          cleanedQueue++;
        } else {
          this.store.enqueueTempEnvCleanup({
            ...item,
            attempts: item.attempts + 1,
            lastError: res.error ?? "retry_failed",
          });
          failed++;
        }
      } catch {
        failed++;
      }
    }

    // 3. Scan temp-environments/ directory for any untracked orphan tmp_* folders
    if (existsSync(this.tempBaseDir)) {
      try {
        for (const entry of readdirSync(this.tempBaseDir, { withFileTypes: true })) {
          if (!entry.isDirectory() || !entry.name.startsWith("tmp_")) continue;
          const full = join(this.tempBaseDir, entry.name);
          if (activeDirs.has(full)) continue;
          const res = this.destroyTempDirWithVerification(full, `orphan_${entry.name}`, "startup_orphan_scan");
          if (res.verified) cleanedOrphans++;
          else failed++;
        }
      } catch {}
    }

    this.pruneExpiredHistory();
    if (cleanedQueue > 0 || cleanedOrphans > 0 || failed > 0) {
      this.log(`temp-env startup reconcile: queue=${cleanedQueue}, orphans=${cleanedOrphans}, failed=${failed}`);
    }
    return { cleanedQueue, cleanedOrphans, failed };
  }

  /**
   * P1-4: Pre-launch atomic GeoIP alignment.
   * Priority: explicitConfig > liveGeoIP > stableDefault.
   * Marks "unknown" when GeoIP is unavailable; marks "partial" + conflict fields when explicit config conflicts with GeoIP.
   */
  async resolvePreLaunchGeoIpAlignment(
    proxy: ProxySpec | null,
    explicitLocale?: string,
    explicitTimezone?: string,
  ): Promise<TempEnvGeoIpAlignment> {
    const expLocale = explicitLocale?.trim() || "";
    const expTz = explicitTimezone?.trim() || "";
    const conflicts: string[] = [];
    const warnings: string[] = [];

    if (!proxy) {
      const resolvedLocale = expLocale || "en-US";
      const resolvedTimezone = expTz || "America/New_York";
      return {
        status: "aligned",
        resolvedLocale,
        resolvedTimezone,
        conflicts,
        warnings,
      };
    }

    let geo: ExitLocation | null = null;
    try {
      geo = await this.lookupGeoIpFn(proxy);
    } catch {
      geo = null;
    }

    if (!geo || (!geo.timezone && !geo.country)) {
      warnings.push("无法获取代理出口 GeoIP，已明确标记为未对齐");
      return {
        status: "unknown",
        resolvedLocale: expLocale || "en-US",
        resolvedTimezone: expTz || "UTC",
        conflicts,
        warnings,
      };
    }

    const geoTz = geo.timezone || "";
    const geoLocale =
      (geo.country ? resolveCountryLocale(geo.country) : undefined) ||
      (geo.country ? localeForCountry(geo.country) : undefined) ||
      (geoTz ? localeForTimezone(geoTz) : undefined) ||
      "en-US";

    const resolvedLocale = expLocale || geoLocale;
    const resolvedTimezone = expTz || geoTz || "UTC";

    if (expLocale && geoLocale && expLocale.toLowerCase().split("-")[0] !== geoLocale.toLowerCase().split("-")[0]) {
      conflicts.push("locale");
      warnings.push(`显式语言 (${expLocale}) 与代理出口地区 (${geo.country || geoLocale}) 冲突`);
    }
    if (expTz && geoTz && expTz.toLowerCase() !== geoTz.toLowerCase()) {
      conflicts.push("timezone");
      warnings.push(`显式时区 (${expTz}) 与代理出口时区 (${geoTz}) 冲突`);
    }

    return {
      status: conflicts.length > 0 ? "partial" : "aligned",
      resolvedLocale,
      resolvedTimezone,
      ...(geo.country ? { countryCode: geo.country } : {}),
      ...(geo.ip ? { exitIp: geo.ip } : {}),
      conflicts,
      warnings,
    };
  }

  /**
   * P0-2 + P1-3 + P1-4 + P1-5: One-click batch create & launch temporary environments.
   */
  async createAndLaunchBatch(input: CreateTempEnvInput): Promise<TempEnvSessionView[]> {
    const count = Math.floor(Number(input.count ?? 1));
    if (!Number.isFinite(count) || count < 1 || count > TEMP_ENV_MAX_BATCH) {
      throw new TempEnvError(`批量数量必须在 1 到 ${TEMP_ENV_MAX_BATCH} 之间`, 400, "INVALID_COUNT");
    }
    const os: "win" | "mac" | "linux" =
      input.os === "mac" || input.os === "linux" ? input.os : "win";
    const engine: "chromium" | "firefox" = input.engine === "firefox" ? "firefox" : "chromium";
    const idleMinutesRaw = Number(input.idleTtlMinutes ?? 0);
    const idleTtlMinutes = Number.isFinite(idleMinutesRaw) && idleMinutesRaw > 0
      ? Math.min(1440, Math.round(idleMinutesRaw))
      : 0;
    const idleTtlMs = idleTtlMinutes * 60_000;
    const startupUrls = sanitizeStartupUrls(input.startupUrls);
    const headless = input.headless === true;

    const usePool = Boolean(input.useProxyPool || input.savedProxyId === "__temp_pool__");
    let proxy: ProxySpec | null = input.proxy ?? null;
    let poolEntryId = "";
    if (!proxy && usePool) {
      const picked = this.proxyPool.pickProxy(input.proxyPoolEntryId);
      if (!picked) {
        throw new TempEnvError("省流代理池暂无可用代理，请先添加或导入代理", 422, "TEMP_ENV_PROXY_POOL_EMPTY");
      }
      proxy = picked.spec;
      poolEntryId = picked.entry.id;
    } else if (!proxy && input.savedProxyId?.trim()) {
      const saved = this.store.getSavedProxy(input.savedProxyId.trim());
      if (!saved) {
        throw new TempEnvError("所选代理不存在", 404, "PROXY_NOT_FOUND");
      }
      proxy = { type: saved.type, host: saved.host, port: saved.port, user: saved.user, pass: saved.pass };
    }

    // P1-3: Fail-closed pre-launch proxy health check — NEVER fall back to direct IP
    if (proxy) {
      let probe = await this.checkProxyFn(proxy);
      if (probe.status !== "working" && probe.status !== "unstable" && usePool && poolEntryId && !input.proxyPoolEntryId) {
        this.proxyPool.markProxyOutcome(poolEntryId, false, probe.reason || probe.status || "check_failed");
        const retryPick = this.proxyPool.pickProxy(undefined, new Set([poolEntryId]));
        if (retryPick) {
          proxy = retryPick.spec;
          poolEntryId = retryPick.entry.id;
          probe = await this.checkProxyFn(proxy);
        }
      }
      if (probe.status !== "working" && probe.status !== "unstable") {
        if (poolEntryId) {
          this.proxyPool.markProxyOutcome(poolEntryId, false, probe.reason || probe.status || "check_failed");
        }
        throw new TempEnvError(
          `代理不可用，已阻断启动以防止真实 IP 泄漏：${probe.reason || probe.status || "连接失败"}`,
          422,
          "TEMP_ENV_PROXY_UNAVAILABLE",
        );
      }
      if (poolEntryId) {
        this.proxyPool.markProxyOutcome(poolEntryId, true);
      }
    }

    const splitActive = Boolean(
      proxy && (usePool || input.enableTrafficSplit !== false) && this.proxyPool.getConfig().split.enabled,
    );
    const relayOptions = splitActive ? this.proxyPool.buildRelayOptions(this.log) : undefined;
    const proxySummary = proxy ? `${summarizeProxy(proxy)}${splitActive ? " · 省流" : ""}` : summarizeProxy(null);

    // P1-4: Pre-launch atomic GeoIP alignment
    const geoipAlignment = await this.resolvePreLaunchGeoIpAlignment(
      proxy,
      input.explicitLocale,
      input.explicitTimezone,
    );

    const created: TempEnvSessionView[] = [];
    for (let i = 0; i < count; i++) {
      const sessionId = `tenv_${randomUUID().replace(/-/g, "").slice(0, 12)}`;
      const randSuffix = randomBytes(4).toString("hex");
      const name = count > 1 ? `临时环境-${String(i + 1).padStart(2, "0")}` : `临时环境-${sessionId.slice(-4)}`;
      const userDataDir = join(this.tempBaseDir, `tmp_${sessionId}_${randSuffix}`);
      const crashDumpsDir = join(userDataDir, "crash-dumps");
      if (!existsSync(userDataDir)) mkdirSync(userDataDir, { recursive: true });
      if (!existsSync(crashDumpsDir)) mkdirSync(crashDumpsDir, { recursive: true });

      const pinnedFingerprint = buildPinnedFingerprint(sessionId, os, engine, geoipAlignment.exitIp);
      const now = Date.now();
      const baseRecord: TempEnvSessionRecord = {
        sessionId,
        name,
        os,
        engine,
        headless,
        proxySummary,
        proxyJson: proxy ? JSON.stringify(proxy) : "",
        startupUrlsCount: startupUrls.length,
        userDataDir,
        status: "LAUNCHING",
        pid: 0,
        debugPort: 0,
        wsUrl: "",
        pinnedFingerprintJson: JSON.stringify(pinnedFingerprint),
        geoipAlignmentJson: JSON.stringify(geoipAlignment),
        selfCheckJson: "{}",
        cleanupVerified: false,
        cleanupError: "",
        convertedProfileId: "",
        idleTtlMs,
        lastActiveAt: now,
        createdAt: now,
        closedAt: 0,
      };
      this.store.upsertTempEnvSession(baseRecord);

      const launchArgs = [...startupUrls];

      const launchAc = new AbortController();
      this.launchAborters.set(sessionId, launchAc);
      try {
        const handle = this.deps.launchBrowserFn
          ? await this.deps.launchBrowserFn({
              sessionId,
              name,
              userDataDir,
              downloadsDir: this.preservedDownloadsDir,
              crashDumpsDir,
              proxy,
              headless,
              launchArgs,
            })
          : await this.launcher.launchEphemeralInstance({
              sessionId,
              profileId: sessionId,
              name,
              engine,
              userDataDir,
              downloadsDir: this.preservedDownloadsDir,
              crashDumpsDir,
              proxy,
              headless,
              launchArgs,
              ua: pinnedFingerprint.ua,
              resolution: pinnedFingerprint.resolution,
              language: geoipAlignment.resolvedLocale,
              timezone: geoipAlignment.resolvedTimezone,
              signal: launchAc.signal,
              ...(relayOptions ? { relayOptions } : {}),
            });
        this.launchAborters.delete(sessionId);
        if (launchAc.signal.aborted) {
          await handle.forceKill().catch(() => {});
          continue;
        }

        this.runningHandles.set(sessionId, handle);

        // Dual-CDP cross-Worker stealth guard for real Chromium sessions (aligned with jinghong).
        if (!this.deps.launchBrowserFn && engine === "chromium" && handle.ws?.startsWith("ws")) {
          const guard = new TempEnvCdpStealthGuard({
            browserWsUrl: handle.ws,
            os,
            ua: pinnedFingerprint.ua,
            locale: geoipAlignment.resolvedLocale,
            timezone: geoipAlignment.resolvedTimezone,
            hardwareConcurrency: pinnedFingerprint.cpuCores,
            log: this.log,
          });
          this.stealthGuards.set(sessionId, guard);
          void guard.start().catch((err) => {
            this.log(`temp-env ${sessionId} cdp stealth guard failed: ${err instanceof Error ? err.message : String(err)}`);
            if (this.stealthGuards.get(sessionId) === guard) {
              guard.close();
              this.stealthGuards.delete(sessionId);
            }
          });
        }

        const applyGeoWarnings = (report: TempEnvSelfCheckReport): TempEnvSelfCheckReport => {
          if (geoipAlignment.warnings.length > 0) {
            for (const w of geoipAlignment.warnings) {
              if (!report.warnings.includes(w)) report.warnings.push(w);
            }
            if (geoipAlignment.status === "unknown" && report.status === "aligned") {
              report.status = "unknown";
            } else if (geoipAlignment.status === "partial" && report.status === "aligned") {
              report.status = "partial";
            }
          }
          return report;
        };

        // P1-5: If a mock self-check is injected (tests), run synchronously;
        // in production, mark RUNNING immediately and run the read-only CDP probe in the background
        // so the UI responds as soon as the browser window appears.
        let initialSelfCheckJson = "{}";
        if (this.deps.runSelfCheckFn) {
          const selfCheck = applyGeoWarnings(await this.runSelfCheckFn(handle, {
            locale: geoipAlignment.resolvedLocale,
            timezone: geoipAlignment.resolvedTimezone,
            fingerprint: pinnedFingerprint,
            hasProxy: Boolean(proxy),
          }));
          initialSelfCheckJson = JSON.stringify(selfCheck);
        }

        const runningRecord: TempEnvSessionRecord = {
          ...baseRecord,
          status: "RUNNING",
          pid: handle.pid,
          debugPort: handle.port,
          wsUrl: handle.ws ?? "",
          selfCheckJson: initialSelfCheckJson,
        };
        this.store.upsertTempEnvSession(runningRecord);

        if (!this.deps.runSelfCheckFn) {
          void (async () => {
            try {
              const selfCheck = applyGeoWarnings(await this.runSelfCheckFn(handle, {
                locale: geoipAlignment.resolvedLocale,
                timezone: geoipAlignment.resolvedTimezone,
                fingerprint: pinnedFingerprint,
                hasProxy: Boolean(proxy),
              }));
              const cur = this.store.getTempEnvSession(sessionId);
              if (cur && cur.status === "RUNNING") {
                this.store.upsertTempEnvSession({ ...cur, selfCheckJson: JSON.stringify(selfCheck) });
              }
            } catch {}
          })();
        }

        // Auto-cleanup when user closes the browser window directly
        void handle.exited.then(async () => {
          if (this.runningHandles.get(sessionId) === handle) {
            this.runningHandles.delete(sessionId);
          }
          const latest = this.store.getTempEnvSession(sessionId);
          if (!latest || latest.status === "PURGED" || latest.status === "CONVERTED" || latest.status === "CLOSING") {
            return;
          }
          await this.finalizeSessionDestruction(sessionId, "browser_window_closed");
        });

        created.push(this.toView(runningRecord));
      } catch (error) {
        this.launchAborters.delete(sessionId);
        const aborted = launchAc.signal.aborted;
        this.log(`temp-env ${sessionId} launch ${aborted ? "aborted" : "failed"}: ${error instanceof Error ? error.message : String(error)}`);
        if (aborted) {
          continue;
        }
        // Roll back temp dir with verified destruction on launch failure
        const destroyRes = this.destroyTempDirWithVerification(userDataDir, sessionId, "launch_failed_rollback");
        this.store.upsertTempEnvSession({
          ...baseRecord,
          status: "LAUNCH_FAILED",
          cleanupVerified: destroyRes.verified,
          cleanupError: destroyRes.error ?? "",
          closedAt: Date.now(),
        });
        throw error;
      }
    }

    return created;
  }

  private async finalizeSessionDestruction(sessionId: string, actor: string): Promise<TempEnvSessionView> {
    const rec = this.store.getTempEnvSession(sessionId);
    if (!rec) throw new TempEnvError(`临时环境不存在：${sessionId}`, 404, "NOT_FOUND");
    this.capture.stopCapture(sessionId);
    this.secretBroker.onSessionClosed(sessionId);
    // Small grace window for Windows file lock release after browser exit
    await new Promise((r) => setTimeout(r, 250));
    const destroyRes = this.destroyTempDirWithVerification(rec.userDataDir, sessionId, actor);
    const updated: TempEnvSessionRecord = {
      ...rec,
      status: destroyRes.verified ? "PURGED" : "CLEANUP_FAILED",
      cleanupVerified: destroyRes.verified,
      cleanupError: destroyRes.error ?? "",
      closedAt: Date.now(),
    };
    this.store.upsertTempEnvSession(updated);
    return this.toView(updated);
  }

  async closeSession(sessionId: string, actor = "ui"): Promise<TempEnvSessionView> {
    const rec = this.store.getTempEnvSession(sessionId);
    if (!rec) throw new TempEnvError(`临时环境不存在：${sessionId}`, 404, "NOT_FOUND");
    if (rec.status === "PURGED" || rec.status === "CONVERTED") {
      return this.toView(rec);
    }
    this.store.upsertTempEnvSession({ ...rec, status: "CLOSING" });
    const launchAc = this.launchAborters.get(sessionId);
    if (launchAc) {
      this.launchAborters.delete(sessionId);
      launchAc.abort();
    }
    const guard = this.stealthGuards.get(sessionId);
    if (guard) {
      this.stealthGuards.delete(sessionId);
      guard.close();
    }
    this.capture.stopCapture(sessionId);
    const handle = this.runningHandles.get(sessionId);
    if (handle) {
      this.runningHandles.delete(sessionId);
      try {
        const ok = await handle.closeGracefully();
        if (!ok) await handle.forceKill();
      } catch {}
    }
    return await this.finalizeSessionDestruction(sessionId, actor);
  }

  /**
   * P0-2: Convert a running temporary environment into a formal profile in the main list,
   * preserving pinned hardware fingerprint + live cookies/login state, then destroying the temp dir.
   */
  async convertToRegular(
    sessionId: string,
    opts?: { name?: string; group?: string; actor?: string },
  ): Promise<{ session: TempEnvSessionView; profile: Profile }> {
    const rec = this.store.getTempEnvSession(sessionId);
    if (!rec) throw new TempEnvError(`临时环境不存在：${sessionId}`, 404, "NOT_FOUND");
    if (rec.status === "PURGED" || rec.status === "CONVERTED") {
      throw new TempEnvError("该临时环境已结束，无法转正", 409, "INVALID_STATE");
    }

    const pinned = parseJsonSafe<TempEnvPinnedFingerprint>(rec.pinnedFingerprintJson, buildPinnedFingerprint(sessionId, rec.os, rec.engine));
    const proxy = rec.proxyJson ? parseJsonSafe<ProxySpec | null>(rec.proxyJson, null) : null;
    const handle = this.runningHandles.get(sessionId);

    // Export live cookies before closing the temp browser
    const liveCookies = handle ? await this.exportCookiesFn(handle) : [];

    // Create a formal profile carrying pinned fingerprint + cookies + proxy
    const profileName = opts?.name?.trim() || `${rec.name}-已转正`;
    const profileGroup = opts?.group?.trim() || "默认分组";
    const newId = `p${randomUUID().replace(/-/g, "").slice(0, 11)}`;
    const sample = [
      `id=${newId}`,
      `name=${profileName}`,
      `group=${profileGroup}`,
      `cookie=${JSON.stringify(liveCookies)}`,
      proxy ? `proxytype=${proxy.type || "http"}` : "proxytype=noproxy",
      proxy ? `proxy=${proxy.host}:${proxy.port}${proxy.user ? `:${proxy.user}:${proxy.pass ?? ""}` : ""}` : "proxy=",
      `ua=${pinned.ua}`,
      `resolution=${pinned.resolution}`,
      "******************",
    ].join("\n");
    const parsed = parseExport(sample).profiles[0]!;
    if (proxy) parsed.proxy = proxy;
    parsed.cookies = liveCookies;
    if (rec.engine === "firefox") parsed.engine = "firefox";
    this.store.upsertProfile(parsed);

    // Stop temp browser and verify temp dir deletion
    const guard = this.stealthGuards.get(sessionId);
    if (guard) {
      this.stealthGuards.delete(sessionId);
      guard.close();
    }
    if (handle) {
      this.runningHandles.delete(sessionId);
      try {
        const ok = await handle.closeGracefully();
        if (!ok) await handle.forceKill();
      } catch {}
    }
    this.capture.stopCapture(sessionId);
    this.secretBroker.onSessionClosed(sessionId);
    await new Promise((r) => setTimeout(r, 250));
    const destroyRes = this.destroyTempDirWithVerification(rec.userDataDir, sessionId, opts?.actor ?? "convert_to_regular");

    const updated: TempEnvSessionRecord = {
      ...rec,
      status: "CONVERTED",
      cleanupVerified: destroyRes.verified,
      cleanupError: destroyRes.error ?? "",
      convertedProfileId: parsed.id,
      closedAt: Date.now(),
    };
    this.store.upsertTempEnvSession(updated);

    this.store.appendTempEnvAuditEvent({
      eventId: `evt_${randomUUID().replace(/-/g, "").slice(0, 14)}`,
      resourceKind: "temp_env",
      resourceId: sessionId,
      action: "converted_to_regular",
      actor: opts?.actor ?? "ui",
      requestId: "",
      idempotencyKey: "",
      result: "CONVERTED",
      detailCode: `profile:${parsed.id};cookies:${liveCookies.length}`,
      receiptId: "",
      createdAt: Date.now(),
    });

    return { session: this.toView(updated), profile: parsed };
  }

  async runSelfCheck(sessionId: string): Promise<TempEnvSessionView> {
    const rec = this.store.getTempEnvSession(sessionId);
    if (!rec) throw new TempEnvError(`临时环境不存在：${sessionId}`, 404, "NOT_FOUND");
    const handle = this.runningHandles.get(sessionId);
    if (!handle) throw new TempEnvError("临时环境未在运行，无法执行自检", 409, "NOT_RUNNING");

    const pinned = parseJsonSafe<TempEnvPinnedFingerprint>(rec.pinnedFingerprintJson, buildPinnedFingerprint(sessionId, rec.os));
    const geo = parseJsonSafe<TempEnvGeoIpAlignment>(rec.geoipAlignmentJson, {
      status: "unknown",
      resolvedLocale: "en-US",
      resolvedTimezone: "UTC",
      conflicts: [],
      warnings: [],
    });
    const report = await this.runSelfCheckFn(handle, {
      locale: geo.resolvedLocale,
      timezone: geo.resolvedTimezone,
      fingerprint: pinned,
      hasProxy: Boolean(rec.proxyJson),
    });
    const updated: TempEnvSessionRecord = {
      ...rec,
      selfCheckJson: JSON.stringify(report),
    };
    this.store.upsertTempEnvSession(updated);
    return this.toView(updated);
  }

  listSessions(limit = 100): TempEnvSessionView[] {
    return this.store.listTempEnvSessions(limit).map((r) => this.toView(r));
  }

  getSession(sessionId: string): TempEnvSessionView | null {
    const rec = this.store.getTempEnvSession(sessionId);
    return rec ? this.toView(rec) : null;
  }

  private toView(rec: TempEnvSessionRecord): TempEnvSessionView {
    const guardStats = this.stealthGuards.get(rec.sessionId)?.getStats();
    return {
      sessionId: rec.sessionId,
      name: rec.name,
      os: rec.os,
      engine: rec.engine ?? "chromium",
      headless: rec.headless,
      proxySummary: rec.proxySummary,
      startupUrlsCount: rec.startupUrlsCount,
      status: rec.status,
      pid: rec.pid,
      debugPort: rec.debugPort,
      pinnedFingerprint: parseJsonSafe<TempEnvPinnedFingerprint>(rec.pinnedFingerprintJson, buildPinnedFingerprint(rec.sessionId, rec.os, rec.engine)),
      geoipAlignment: parseJsonSafe<TempEnvGeoIpAlignment>(rec.geoipAlignmentJson, {
        status: "unknown",
        resolvedLocale: "en-US",
        resolvedTimezone: "UTC",
        conflicts: [],
        warnings: [],
      }),
      selfCheck: rec.selfCheckJson && rec.selfCheckJson !== "{}"
        ? parseJsonSafe<TempEnvSelfCheckReport | null>(rec.selfCheckJson, null)
        : null,
      cleanupVerified: rec.cleanupVerified,
      cleanupError: rec.cleanupError,
      convertedProfileId: rec.convertedProfileId,
      idleTtlMs: rec.idleTtlMs ?? 0,
      lastActiveAt: rec.lastActiveAt ?? rec.createdAt,
      cdpStealthActive: Boolean(guardStats?.connected),
      cdpSyncedTargets: guardStats?.attachedTargets ?? 0,
      createdAt: rec.createdAt,
      closedAt: rec.closedAt,
    };
  }
}

const tempEnvManagers = new WeakMap<ProfileStore, TempEnvManager>();

export function getOrCreateTempEnvManager(
  store: ProfileStore,
  launcher: Launcher,
  secretBroker: TempSecretBroker,
  log?: (msg: string) => void,
  override?: TempEnvManager,
): TempEnvManager {
  if (override) return override;
  const existing = tempEnvManagers.get(store);
  if (existing) return existing;
  const created = new TempEnvManager(store, launcher, secretBroker, log);
  tempEnvManagers.set(store, created);
  return created;
}
