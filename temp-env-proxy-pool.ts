import { randomUUID } from "node:crypto";
import { checkProxy, type ProxyCheckResult } from "./proxy-check.ts";
import { lookupProxyExitLocation, type ExitLocation } from "./geoip.ts";
import { parseStrictProxy } from "./parse.ts";
import type { RelayOptions, ProxyRelayTrafficEvent } from "./proxy-relay.ts";
import type { ProfileStore } from "./store.ts";
import type { ProxySpec } from "./types.ts";

export type TempProxyStrategy = "round_robin" | "lowest_latency" | "random";

export interface TempProxySplitConfig {
  enabled: boolean;
  blockTelemetry: boolean;
  directStaticAssets: boolean;
  fallbackToProxyOnDirectFail: boolean;
  customBlockDomains: string[];
  customDirectDomains: string[];
  forceProxyDomains: string[];
}

export interface TempProxyPoolConfig {
  strategy: TempProxyStrategy;
  split: TempProxySplitConfig;
}

export interface TempProxyPoolEntry {
  id: string;
  label: string;
  type: "http" | "https" | "socks5";
  host: string;
  port: string;
  user: string;
  pass: string;
  enabled: boolean;
  status: "unknown" | "healthy" | "degraded" | "failed";
  latencyMs: number;
  countryCode: string;
  exitIp: string;
  lastCheckedAt: number;
  lastError: string;
  successCount: number;
  failCount: number;
  createdAt: number;
}

export interface TempProxyPoolEntryView {
  id: string;
  label: string;
  type: "http" | "https" | "socks5";
  host: string;
  port: string;
  user: string;
  hasAuth: boolean;
  enabled: boolean;
  status: "unknown" | "healthy" | "degraded" | "failed";
  latencyMs: number;
  countryCode: string;
  exitIp: string;
  lastCheckedAt: number;
  lastError: string;
  successCount: number;
  failCount: number;
  createdAt: number;
}

export interface TempProxyTrafficStats {
  blockedRequests: number;
  directRequests: number;
  proxiedRequests: number;
  fallbackRequests: number;
  directBytes: number;
  proxiedBytes: number;
  updatedAt: number;
}

export const DEFAULT_TELEMETRY_DOMAINS: readonly string[] = [
  "google-analytics.com",
  "googletagmanager.com",
  "doubleclick.net",
  "googlesyndication.com",
  "googleadservices.com",
  "analytics.google.com",
  "connect.facebook.net",
  "pixel.advertising.com",
  "bat.bing.com",
  "clarity.ms",
  "hotjar.com",
  "mixpanel.com",
  "segment.io",
  "segment.com",
  "amplitude.com",
  "sentry.io",
  "bugsnag.com",
  "datadoghq.com",
  "browser-intake-datadoghq.com",
  "newrelic.com",
  "nr-data.net",
  "scorecardresearch.com",
  "quantserve.com",
  "ads-twitter.com",
  "analytics.twitter.com",
  "analytics.tiktok.com",
  "hm.baidu.com",
  "cnzz.com",
  "umeng.com",
  "sensorsdata.cn",
  "growingio.com",
];

// Strictly public font/JS/CSS CDNs — never include site-identity CDNs (e.g. twimg.com, fbcdn.net).
export const DEFAULT_STATIC_CDN_DOMAINS: readonly string[] = [
  "fonts.googleapis.com",
  "fonts.gstatic.com",
  "cdnjs.cloudflare.com",
  "cdn.jsdelivr.net",
  "unpkg.com",
  "ajax.googleapis.com",
  "code.jquery.com",
  "maxcdn.bootstrapcdn.com",
  "use.fontawesome.com",
];

export const DEFAULT_FORCE_PROXY_DOMAINS: readonly string[] = [
  "google.com",
  "accounts.google.com",
  "x.com",
  "twitter.com",
  "facebook.com",
  "instagram.com",
  "tiktok.com",
  "github.com",
  "openai.com",
  "chatgpt.com",
  "claude.ai",
  "anthropic.com",
  "discord.com",
  "telegram.org",
  "browserleaks.com",
  "ipinfo.io",
  "ipify.org",
  "whoer.net",
  "creepjs.com",
  "pixelscan.net",
];

const STATIC_EXT_RE = /\.(?:woff2|woff|ttf|otf|png|jpe?g|webp|avif|gif|svg|ico|mp4|webm|mp3|zip|tar|gz|pdf|wasm|map)(?:[?#]|$)/i;

const PREF_ENTRIES = "tempEnvProxyPoolEntries";
const PREF_CONFIG = "tempEnvProxyPoolConfig";
const PREF_STATS = "tempEnvProxyTrafficStats";

export function defaultTempProxyPoolConfig(): TempProxyPoolConfig {
  return {
    strategy: "lowest_latency",
    split: {
      enabled: true,
      blockTelemetry: true,
      directStaticAssets: true,
      fallbackToProxyOnDirectFail: true,
      customBlockDomains: [],
      customDirectDomains: [],
      forceProxyDomains: [...DEFAULT_FORCE_PROXY_DOMAINS],
    },
  };
}

export function defaultTempProxyTrafficStats(): TempProxyTrafficStats {
  return {
    blockedRequests: 0,
    directRequests: 0,
    proxiedRequests: 0,
    fallbackRequests: 0,
    directBytes: 0,
    proxiedBytes: 0,
    updatedAt: Date.now(),
  };
}

function normalizeDomainList(list: unknown): string[] {
  if (!Array.isArray(list)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of list) {
    const cleaned = String(item ?? "").trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^\*\./, "").replace(/^\.+/, "");
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

function hostMatchesList(host: string, domains: readonly string[]): boolean {
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
  if (!h) return false;
  for (const d of domains) {
    const rule = d.trim().toLowerCase().replace(/^\*\./, "").replace(/^\.+/, "");
    if (!rule) continue;
    if (h === rule || h.endsWith(`.${rule}`)) return true;
  }
  return false;
}

/**
 * Classifies traffic for split-tunneling proxy relay:
 * Priority: blockTelemetry / customBlockDomains -> forceProxyDomains -> directStaticAssets -> proxy.
 */
export function classifyProxyTraffic(
  host: string,
  path: string | undefined,
  config: TempProxySplitConfig,
): "block" | "direct" | "proxy" {
  if (!config.enabled) return "proxy";

  if (config.customBlockDomains.length > 0 && hostMatchesList(host, config.customBlockDomains)) {
    return "block";
  }
  if (config.blockTelemetry && hostMatchesList(host, DEFAULT_TELEMETRY_DOMAINS)) {
    return "block";
  }

  if (config.forceProxyDomains.length > 0 && hostMatchesList(host, config.forceProxyDomains)) {
    return "proxy";
  }

  if (config.directStaticAssets) {
    if (config.customDirectDomains.length > 0 && hostMatchesList(host, config.customDirectDomains)) {
      return "direct";
    }
    if (hostMatchesList(host, DEFAULT_STATIC_CDN_DOMAINS)) {
      return "direct";
    }
    if (path && STATIC_EXT_RE.test(path)) {
      return "direct";
    }
  }

  return "proxy";
}

function toEntryView(e: TempProxyPoolEntry): TempProxyPoolEntryView {
  return {
    id: e.id,
    label: e.label,
    type: e.type,
    host: e.host,
    port: e.port,
    user: e.user,
    hasAuth: Boolean(e.user || e.pass),
    enabled: e.enabled,
    status: e.status,
    latencyMs: e.latencyMs,
    countryCode: e.countryCode,
    exitIp: e.exitIp,
    lastCheckedAt: e.lastCheckedAt,
    lastError: e.lastError,
    successCount: e.successCount,
    failCount: e.failCount,
    createdAt: e.createdAt,
  };
}

function parseJsonPref<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

export interface TempEnvProxyPoolDeps {
  checkProxyFn?: (proxy: ProxySpec) => Promise<ProxyCheckResult>;
  lookupGeoIpFn?: (proxy: ProxySpec) => Promise<ExitLocation | null>;
}

export class TempEnvProxyPool {
  private entries: TempProxyPoolEntry[] = [];
  private config: TempProxyPoolConfig;
  private stats: TempProxyTrafficStats;
  private rrCursor = 0;
  private statsDirty = false;
  private statsFlushTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly checkProxyFn: (proxy: ProxySpec) => Promise<ProxyCheckResult>;
  private readonly lookupGeoIpFn: (proxy: ProxySpec) => Promise<ExitLocation | null>;

  constructor(
    private readonly store: ProfileStore,
    private readonly log: (msg: string) => void = () => {},
    deps: TempEnvProxyPoolDeps = {},
  ) {
    this.checkProxyFn = deps.checkProxyFn ?? ((p) => checkProxy(p, { timeoutMs: 7000 }));
    this.lookupGeoIpFn = deps.lookupGeoIpFn ?? ((p) => lookupProxyExitLocation(p, { waitMs: 5000 }));

    const savedEntries = parseJsonPref<TempProxyPoolEntry[]>(store.getUiPreference(PREF_ENTRIES), []);
    this.entries = Array.isArray(savedEntries) ? savedEntries : [];

    const savedConfig = parseJsonPref<Partial<TempProxyPoolConfig>>(store.getUiPreference(PREF_CONFIG), {});
    const def = defaultTempProxyPoolConfig();
    this.config = {
      strategy: savedConfig.strategy === "round_robin" || savedConfig.strategy === "random" || savedConfig.strategy === "lowest_latency"
        ? savedConfig.strategy
        : def.strategy,
      split: {
        enabled: savedConfig.split?.enabled ?? def.split.enabled,
        blockTelemetry: savedConfig.split?.blockTelemetry ?? def.split.blockTelemetry,
        directStaticAssets: savedConfig.split?.directStaticAssets ?? def.split.directStaticAssets,
        fallbackToProxyOnDirectFail: savedConfig.split?.fallbackToProxyOnDirectFail ?? def.split.fallbackToProxyOnDirectFail,
        customBlockDomains: normalizeDomainList(savedConfig.split?.customBlockDomains ?? def.split.customBlockDomains),
        customDirectDomains: normalizeDomainList(savedConfig.split?.customDirectDomains ?? def.split.customDirectDomains),
        forceProxyDomains: Array.isArray(savedConfig.split?.forceProxyDomains)
          ? normalizeDomainList(savedConfig.split.forceProxyDomains)
          : [...def.split.forceProxyDomains],
      },
    };

    const savedStats = parseJsonPref<Partial<TempProxyTrafficStats>>(store.getUiPreference(PREF_STATS), {});
    this.stats = {
      ...defaultTempProxyTrafficStats(),
      ...(typeof savedStats.blockedRequests === "number" ? { blockedRequests: savedStats.blockedRequests } : {}),
      ...(typeof savedStats.directRequests === "number" ? { directRequests: savedStats.directRequests } : {}),
      ...(typeof savedStats.proxiedRequests === "number" ? { proxiedRequests: savedStats.proxiedRequests } : {}),
      ...(typeof savedStats.fallbackRequests === "number" ? { fallbackRequests: savedStats.fallbackRequests } : {}),
      ...(typeof savedStats.directBytes === "number" ? { directBytes: savedStats.directBytes } : {}),
      ...(typeof savedStats.proxiedBytes === "number" ? { proxiedBytes: savedStats.proxiedBytes } : {}),
      ...(typeof savedStats.updatedAt === "number" ? { updatedAt: savedStats.updatedAt } : {}),
    };
  }

  private saveEntries(): void {
    try {
      this.store.setUiPreference(PREF_ENTRIES, JSON.stringify(this.entries));
    } catch {}
  }

  private saveConfig(): void {
    try {
      this.store.setUiPreference(PREF_CONFIG, JSON.stringify(this.config));
    } catch {}
  }

  private flushStatsNow(): void {
    if (this.statsFlushTimer) {
      clearTimeout(this.statsFlushTimer);
      this.statsFlushTimer = null;
    }
    this.statsDirty = false;
    try {
      this.store.setUiPreference(PREF_STATS, JSON.stringify(this.stats));
    } catch {}
  }

  private scheduleStatsFlush(): void {
    this.statsDirty = true;
    if (this.statsFlushTimer) return;
    this.statsFlushTimer = setTimeout(() => {
      this.statsFlushTimer = null;
      if (this.statsDirty) this.flushStatsNow();
    }, 5000);
    this.statsFlushTimer.unref?.();
  }

  dispose(): void {
    if (this.statsDirty || this.statsFlushTimer) {
      this.flushStatsNow();
    }
  }

  listEntries(): TempProxyPoolEntryView[] {
    return this.entries.map(toEntryView);
  }

  getEntry(id: string): TempProxyPoolEntry | null {
    return this.entries.find((e) => e.id === id) ?? null;
  }

  toProxySpec(entry: TempProxyPoolEntry): ProxySpec {
    return {
      type: entry.type,
      host: entry.host,
      port: entry.port,
      user: entry.user,
      pass: entry.pass,
    };
  }

  addEntry(input: {
    raw?: string;
    label?: string;
    type?: string;
    host?: string;
    port?: string | number;
    user?: string;
    pass?: string;
  }): TempProxyPoolEntryView {
    let spec: ProxySpec | null = null;
    const rawStr = typeof input.raw === "string" ? input.raw.trim() : "";
    if (rawStr) {
      const legacyWithScheme = rawStr.match(/^(https?|socks5):\/\/([^/@\s]+:\d+:[^:\s]+:.*)$/i);
      spec = legacyWithScheme
        ? parseStrictProxy(legacyWithScheme[1]!.toLowerCase(), legacyWithScheme[2]!)
        : parseStrictProxy(input.type ?? "http", rawStr);
      if (!spec) {
        throw new Error("代理格式无效，支持 host:port:user:pass 或 http/socks5://user:pass@host:port");
      }
    } else {
      const host = String(input.host ?? "").trim();
      const port = String(input.port ?? "").trim();
      const type = String(input.type ?? "http").trim().toLowerCase();
      if (!host || !port) {
        throw new Error("代理主机和端口不能为空");
      }
      const normalizedType = type === "socks5" ? "socks5" : type === "https" ? "https" : "http";
      spec = {
        type: normalizedType,
        host,
        port,
        user: String(input.user ?? "").trim(),
        pass: String(input.pass ?? ""),
      };
    }

    const type: "http" | "https" | "socks5" =
      spec.type === "socks5" ? "socks5" : spec.type === "https" ? "https" : "http";

    const entry: TempProxyPoolEntry = {
      id: `tpp_${randomUUID().replace(/-/g, "").slice(0, 10)}`,
      label: input.label?.trim() || `${spec.host}:${spec.port}`,
      type,
      host: spec.host,
      port: String(spec.port),
      user: spec.user ?? "",
      pass: spec.pass ?? "",
      enabled: true,
      status: "unknown",
      latencyMs: 0,
      countryCode: "",
      exitIp: "",
      lastCheckedAt: 0,
      lastError: "",
      successCount: 0,
      failCount: 0,
      createdAt: Date.now(),
    };
    this.entries.push(entry);
    this.saveEntries();
    return toEntryView(entry);
  }

  importFromSavedProxies(ids?: string[]): { imported: number; skipped: number; entries: TempProxyPoolEntryView[] } {
    const saved = this.store.listSavedProxies();
    const idFilter = ids && ids.length > 0 ? new Set(ids) : null;
    const existingKeys = new Set(this.entries.map((e) => `${e.type}://${e.user}@${e.host}:${e.port}`));
    let imported = 0;
    let skipped = 0;

    for (const sp of saved) {
      if (idFilter && !idFilter.has(sp.id)) continue;
      const type: "http" | "https" | "socks5" =
        sp.type === "socks5" ? "socks5" : sp.type === "https" ? "https" : "http";
      const key = `${type}://${sp.user ?? ""}@${sp.host}:${sp.port}`;
      if (existingKeys.has(key)) {
        skipped++;
        continue;
      }
      existingKeys.add(key);
      this.entries.push({
        id: `tpp_${randomUUID().replace(/-/g, "").slice(0, 10)}`,
        label: sp.notes?.trim() || `${sp.host}:${sp.port}`,
        type,
        host: sp.host,
        port: String(sp.port),
        user: sp.user ?? "",
        pass: sp.pass ?? "",
        enabled: true,
        status: "unknown",
        latencyMs: 0,
        countryCode: sp.country ?? "",
        exitIp: "",
        lastCheckedAt: 0,
        lastError: "",
        successCount: 0,
        failCount: 0,
        createdAt: Date.now(),
      });
      imported++;
    }
    if (imported > 0) this.saveEntries();
    return { imported, skipped, entries: this.listEntries() };
  }

  toggleEntry(id: string, enabled: boolean): TempProxyPoolEntryView {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry) throw new Error(`代理池条目不存在：${id}`);
    entry.enabled = enabled;
    this.saveEntries();
    return toEntryView(entry);
  }

  removeEntry(id: string): boolean {
    const idx = this.entries.findIndex((e) => e.id === id);
    if (idx < 0) return false;
    this.entries.splice(idx, 1);
    this.saveEntries();
    return true;
  }

  async checkEntry(id: string): Promise<TempProxyPoolEntryView> {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry) throw new Error(`代理池条目不存在：${id}`);
    const spec = this.toProxySpec(entry);
    const t0 = Date.now();
    try {
      const probe = await this.checkProxyFn(spec);
      const elapsed = Date.now() - t0;
      entry.lastCheckedAt = Date.now();
      if (probe.status === "working") {
        entry.status = "healthy";
        entry.latencyMs = elapsed;
        entry.lastError = "";
        entry.successCount++;
      } else if (probe.status === "unstable") {
        entry.status = "degraded";
        entry.latencyMs = elapsed;
        entry.lastError = probe.reason ?? "unstable";
        entry.successCount++;
      } else {
        entry.status = "failed";
        entry.latencyMs = 0;
        entry.lastError = probe.reason ?? probe.status ?? "check_failed";
        entry.failCount++;
      }
      if (probe.ip) entry.exitIp = probe.ip;
      if (entry.status === "healthy" || entry.status === "degraded") {
        try {
          const geo = await this.lookupGeoIpFn(spec);
          if (geo?.country) entry.countryCode = geo.country;
          if (geo?.ip) entry.exitIp = geo.ip;
        } catch {}
      }
    } catch (err) {
      entry.lastCheckedAt = Date.now();
      entry.status = "failed";
      entry.latencyMs = 0;
      entry.lastError = err instanceof Error ? err.message : String(err);
      entry.failCount++;
    }
    this.saveEntries();
    return toEntryView(entry);
  }

  async checkAllEntries(): Promise<TempProxyPoolEntryView[]> {
    await Promise.all(this.entries.map((e) => this.checkEntry(e.id).catch(() => null)));
    return this.listEntries();
  }

  getConfig(): TempProxyPoolConfig {
    return {
      strategy: this.config.strategy,
      split: {
        ...this.config.split,
        customBlockDomains: [...this.config.split.customBlockDomains],
        customDirectDomains: [...this.config.split.customDirectDomains],
        forceProxyDomains: [...this.config.split.forceProxyDomains],
      },
    };
  }

  updateConfig(patch: {
    strategy?: TempProxyStrategy;
    split?: Partial<TempProxySplitConfig>;
  }): TempProxyPoolConfig {
    if (patch.strategy === "round_robin" || patch.strategy === "lowest_latency" || patch.strategy === "random") {
      this.config.strategy = patch.strategy;
    }
    if (patch.split && typeof patch.split === "object") {
      const s = patch.split;
      if (typeof s.enabled === "boolean") this.config.split.enabled = s.enabled;
      if (typeof s.blockTelemetry === "boolean") this.config.split.blockTelemetry = s.blockTelemetry;
      if (typeof s.directStaticAssets === "boolean") this.config.split.directStaticAssets = s.directStaticAssets;
      if (typeof s.fallbackToProxyOnDirectFail === "boolean") {
        this.config.split.fallbackToProxyOnDirectFail = s.fallbackToProxyOnDirectFail;
      }
      if (Array.isArray(s.customBlockDomains)) {
        this.config.split.customBlockDomains = normalizeDomainList(s.customBlockDomains);
      }
      if (Array.isArray(s.customDirectDomains)) {
        this.config.split.customDirectDomains = normalizeDomainList(s.customDirectDomains);
      }
      if (Array.isArray(s.forceProxyDomains)) {
        this.config.split.forceProxyDomains = normalizeDomainList(s.forceProxyDomains);
      }
    }
    this.saveConfig();
    return this.getConfig();
  }

  getStats(): TempProxyTrafficStats {
    return { ...this.stats };
  }

  resetStats(): TempProxyTrafficStats {
    this.stats = defaultTempProxyTrafficStats();
    this.flushStatsNow();
    return this.getStats();
  }

  pickProxy(preferredId?: string, excludeIds?: Set<string>): { entry: TempProxyPoolEntry; spec: ProxySpec } | null {
    if (preferredId) {
      const fixed = this.entries.find((e) => e.id === preferredId && e.enabled);
      return fixed ? { entry: fixed, spec: this.toProxySpec(fixed) } : null;
    }
    const candidates = this.entries.filter((e) => e.enabled && !(excludeIds?.has(e.id)));
    if (candidates.length === 0) return null;

    const healthy = candidates.filter((e) => e.status === "healthy" || e.status === "degraded");
    const pool = healthy.length > 0 ? healthy : candidates.filter((e) => e.status !== "failed");
    const active = pool.length > 0 ? pool : candidates;

    let chosen: TempProxyPoolEntry;
    if (this.config.strategy === "lowest_latency") {
      chosen = [...active].sort((a, b) => {
        const la = a.latencyMs > 0 ? a.latencyMs : Number.MAX_SAFE_INTEGER;
        const lb = b.latencyMs > 0 ? b.latencyMs : Number.MAX_SAFE_INTEGER;
        return la - lb || a.failCount - b.failCount;
      })[0]!;
    } else if (this.config.strategy === "random") {
      chosen = active[Math.floor(Math.random() * active.length)]!;
    } else {
      chosen = active[this.rrCursor % active.length]!;
      this.rrCursor = (this.rrCursor + 1) % 1_000_000;
    }
    return { entry: chosen, spec: this.toProxySpec(chosen) };
  }

  markProxyOutcome(id: string, ok: boolean, error?: string): void {
    const entry = this.entries.find((e) => e.id === id);
    if (!entry) return;
    if (ok) {
      entry.successCount++;
      if (entry.status === "unknown") entry.status = "healthy";
      entry.lastError = "";
    } else {
      entry.failCount++;
      entry.status = "failed";
      if (error) entry.lastError = error;
    }
    this.saveEntries();
  }

  recordTraffic(ev: ProxyRelayTrafficEvent): void {
    const bytes = typeof ev.bytes === "number" && ev.bytes > 0 ? Math.floor(ev.bytes) : 0;
    if (ev.kind === "blocked") {
      this.stats.blockedRequests++;
    } else if (ev.kind === "fallback") {
      this.stats.fallbackRequests++;
    } else if (ev.kind === "direct") {
      if (bytes === 0) this.stats.directRequests++;
      else this.stats.directBytes += bytes;
    } else if (ev.kind === "proxied") {
      if (bytes === 0) this.stats.proxiedRequests++;
      else this.stats.proxiedBytes += bytes;
    }
    this.stats.updatedAt = Date.now();
    this.scheduleStatsFlush();
  }

  buildRelayOptions(
    log?: (msg: string) => void,
  ): Pick<RelayOptions, "shouldBlock" | "shouldDirect" | "fallbackToUpstreamOnDirectFail" | "onTraffic"> {
    return {
      shouldBlock: (host, path) => classifyProxyTraffic(host, path, this.config.split) === "block",
      shouldDirect: (host, path) => classifyProxyTraffic(host, path, this.config.split) === "direct",
      fallbackToUpstreamOnDirectFail: this.config.split.fallbackToProxyOnDirectFail,
      onTraffic: (ev) => {
        this.recordTraffic(ev);
        if (ev.kind === "fallback") {
          (log ?? this.log)(`temp-proxy split fallback to upstream: ${ev.host}`);
        }
      },
    };
  }
}

const poolMap = new WeakMap<ProfileStore, TempEnvProxyPool>();

export function getOrCreateTempEnvProxyPool(
  store: ProfileStore,
  log?: (msg: string) => void,
  override?: TempEnvProxyPool,
): TempEnvProxyPool {
  if (override) return override;
  const existing = poolMap.get(store);
  if (existing) return existing;
  const created = new TempEnvProxyPool(store, log);
  poolMap.set(store, created);
  return created;
}
