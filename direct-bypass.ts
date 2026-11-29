import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { ProfileStore } from "./store.ts";

export const METACUBEX_CN_LIST_URL =
  "https://raw.githubusercontent.com/MetaCubeX/meta-rules-dat/meta/geo/geosite/classical/cn.list";
export const LOYALSOLDIER_DIRECT_LIST_URL =
  "https://raw.githubusercontent.com/Loyalsoldier/v2ray-rules-dat/release/direct-list.txt";

const PREF_KEY = "directBypassConfig";
const IMPORTED_RULES_FILENAME = "_direct-rules-imported.txt";
const MAX_IMPORT_BYTES = 25 * 1024 * 1024; // 25 MB safety cap (easily fits 220k+ lines)

export interface DirectBypassConfig {
  enabled: boolean;
  subscriptionUrl: string;
  importedSource: string;
  importedUpdatedAt: number;
  importedRuleCount: number;
  customDirectRules: string;
  customProxyRules: string;
}

export interface CompiledRuleSet {
  exact: Set<string>;
  suffix: Set<string>;
  keywords: string[];
  totalCount: number;
}

export interface DirectBypassStatus extends DirectBypassConfig {
  customDirectCount: number;
  customProxyCount: number;
  effectiveDirectCount: number;
  stats: {
    directHits: number;
    proxyHits: number;
  };
}

export interface DirectBypassTestResult {
  host: string;
  action: "direct" | "proxy";
  reason: "disabled" | "custom_proxy" | "custom_direct" | "imported_direct" | "default_proxy";
  matchedRule?: string;
}

const DEFAULT_CONFIG: DirectBypassConfig = {
  enabled: false,
  subscriptionUrl: METACUBEX_CN_LIST_URL,
  importedSource: "",
  importedUpdatedAt: 0,
  importedRuleCount: 0,
  customDirectRules: "",
  customProxyRules: "",
};

function createEmptyRuleSet(): CompiledRuleSet {
  return { exact: new Set(), suffix: new Set(), keywords: [], totalCount: 0 };
}

function normalizeDomain(raw: string): string | null {
  let s = raw.trim().toLowerCase();
  if (!s) return null;

  // Strip full URLs pasted by users (e.g. https://www.baidu.com/path -> www.baidu.com)
  if (s.includes("://")) {
    try {
      s = new URL(s).hostname.toLowerCase();
    } catch {
      return null;
    }
  } else {
    // Strip path/query/port if user pasted "baidu.com/foo" or "baidu.com:443"
    const slash = s.indexOf("/");
    if (slash >= 0) s = s.slice(0, slash);
    const colon = s.indexOf(":");
    if (colon >= 0 && !s.startsWith("[")) s = s.slice(0, colon);
  }

  // Strip wildcards / leading dots: "*.baidu.com", "+.baidu.com", ".baidu.com"
  while (s.startsWith("*.") || s.startsWith("+.") || s.startsWith(".")) {
    if (s.startsWith("*.") || s.startsWith("+.")) s = s.slice(2);
    else s = s.slice(1);
  }
  s = s.replace(/^\[|\]$/g, "").replace(/\.+$/, "").trim();
  if (!s || s.length > 255) return null;
  if (!/^[a-z0-9._:-]+$/.test(s)) return null;
  return s;
}

/**
 * Multi-format domain rule parser.
 * Automatically handles mixed formats in a single file or textarea:
 *  - MetaCubeX / Clash / OpenClash classical: DOMAIN-SUFFIX,x / DOMAIN,x / DOMAIN-KEYWORD,x / YAML `- '...'`
 *  - Loyalsoldier v2ray-rules-dat: bare suffix `baidu.com`, `domain:x`, `full:x`, `keyword:x`, optional `@cn` attrs
 *  - Wildcards & manual input: `*.baidu.com`, `+.baidu.com`, `.cn`, `https://baidu.com/...`
 * Non-domain rules (IP-CIDR, GEOIP, PROCESS-NAME, regexp:) are safely ignored to avoid local DNS leaks or ReDoS.
 */
export function parseRuleText(text: string): CompiledRuleSet {
  const exact = new Set<string>();
  const suffix = new Set<string>();
  const keywordSet = new Set<string>();

  if (!text) return { exact, suffix, keywords: [], totalCount: 0 };

  let start = 0;
  const len = text.length;

  while (start <= len) {
    let end = text.indexOf("\n", start);
    if (end === -1) end = len;
    let line = text.slice(start, end);
    start = end + 1;

    if (line.endsWith("\r")) line = line.slice(0, -1);
    line = line.trim();
    if (!line) continue;

    // Skip comments and YAML headers
    const c0 = line.charCodeAt(0);
    if (c0 === 35 /* # */ || c0 === 59 /* ; */ || line.startsWith("//")) continue;
    if (line === "payload:" || line === "rules:" || line === "---") continue;

    // Strip inline comments (` #...` or ` //...`)
    const hashIdx = line.indexOf(" #");
    if (hashIdx >= 0) line = line.slice(0, hashIdx).trim();
    const slashCommentIdx = line.indexOf(" //");
    if (slashCommentIdx >= 0) line = line.slice(0, slashCommentIdx).trim();
    if (!line) continue;

    // Strip YAML list bullet (`- ` / `- '...'` / `- "..."`)
    if (line.startsWith("- ")) line = line.slice(2).trim();
    if ((line.startsWith("'") && line.endsWith("'")) || (line.startsWith("\"") && line.endsWith("\""))) {
      line = line.slice(1, -1).trim();
    }
    if (!line) continue;

    // 1. Clash / MetaCubeX / OpenClash classical format: TYPE,VALUE[,POLICY]
    const commaIdx = line.indexOf(",");
    if (commaIdx > 0) {
      const ruleType = line.slice(0, commaIdx).trim().toUpperCase();
      const rest = line.slice(commaIdx + 1);
      const nextComma = rest.indexOf(",");
      const rawVal = (nextComma >= 0 ? rest.slice(0, nextComma) : rest).trim();

      if (ruleType === "DOMAIN-SUFFIX" || ruleType === "HOST-SUFFIX") {
        const d = normalizeDomain(rawVal);
        if (d) suffix.add(d);
        continue;
      }
      if (ruleType === "DOMAIN" || ruleType === "HOST") {
        const d = normalizeDomain(rawVal);
        if (d) exact.add(d);
        continue;
      }
      if (ruleType === "DOMAIN-KEYWORD" || ruleType === "HOST-KEYWORD") {
        const kw = rawVal.toLowerCase();
        if (kw && kw.length <= 128) keywordSet.add(kw);
        continue;
      }
      // Skip non-domain classical rules (IP-CIDR, GEOIP, PROCESS-NAME, etc.)
      if (/^[A-Z0-9_-]+$/.test(ruleType)) continue;
    }

    // 2. Loyalsoldier v2ray-rules-dat format (strip trailing `@attr` tags like `baidu.com:@cn` or `baidu.com @cn`)
    const spaceAtIdx = line.indexOf(" @");
    if (spaceAtIdx > 0) line = line.slice(0, spaceAtIdx).trim();
    const colonAtIdx = line.indexOf(":@");
    if (colonAtIdx > 0) line = line.slice(0, colonAtIdx).trim();
    if (!line) continue;

    const lower = line.toLowerCase();
    if (lower.startsWith("full:")) {
      const d = normalizeDomain(line.slice(5));
      if (d) exact.add(d);
      continue;
    }
    if (lower.startsWith("domain:")) {
      const d = normalizeDomain(line.slice(7));
      if (d) suffix.add(d);
      continue;
    }
    if (lower.startsWith("keyword:")) {
      const kw = line.slice(8).trim().toLowerCase();
      if (kw && kw.length <= 128) keywordSet.add(kw);
      continue;
    }
    if (lower.startsWith("regexp:") || lower.startsWith("include:")) {
      // Ignore regexps/includes to prevent ReDoS and guarantee O(L) performance.
      continue;
    }

    // 3. Bare domain / wildcard (`baidu.com`, `*.baidu.com`, `+.baidu.com`, `.cn`, URL)
    const d = normalizeDomain(line);
    if (d) suffix.add(d);
  }

  const keywords = [...keywordSet];
  return {
    exact,
    suffix,
    keywords,
    totalCount: exact.size + suffix.size + keywords.length,
  };
}

/**
 * O(L) domain lookup where L is the number of dot-separated labels (typically 2-4).
 * Completely independent of rule count (220,000 rules == 20 rules).
 */
export function matchHostInRuleSet(host: string, set: CompiledRuleSet): string | null {
  if (set.totalCount === 0) return null;
  const h = host.trim().toLowerCase().replace(/^\[|\]$/g, "").replace(/\.+$/, "");
  if (!h) return null;

  if (set.exact.has(h)) return `DOMAIN:${h}`;

  if (set.suffix.size > 0) {
    if (set.suffix.has(h)) return `SUFFIX:${h}`;
    let dot = h.indexOf(".");
    while (dot !== -1 && dot + 1 < h.length) {
      const parent = h.slice(dot + 1);
      if (set.suffix.has(parent)) return `SUFFIX:${parent}`;
      dot = h.indexOf(".", dot + 1);
    }
  }

  for (let i = 0; i < set.keywords.length; i++) {
    const kw = set.keywords[i]!;
    if (h.includes(kw)) return `KEYWORD:${kw}`;
  }

  return null;
}

export class DirectBypassManager {
  private readonly store: ProfileStore;
  private readonly importedFilePath: string;
  private config: DirectBypassConfig = { ...DEFAULT_CONFIG };
  private importedSet: CompiledRuleSet = createEmptyRuleSet();
  private customDirectSet: CompiledRuleSet = createEmptyRuleSet();
  private customProxySet: CompiledRuleSet = createEmptyRuleSet();
  private directHits = 0;
  private proxyHits = 0;

  constructor(store: ProfileStore, dataRoot: string) {
    this.store = store;
    this.importedFilePath = join(dataRoot, IMPORTED_RULES_FILENAME);
    this.loadFromDisk();
  }

  private loadFromDisk(): void {
    try {
      const raw = this.store.getUiPreference(PREF_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<DirectBypassConfig>;
        this.config = {
          enabled: parsed.enabled === true,
          subscriptionUrl: typeof parsed.subscriptionUrl === "string" && parsed.subscriptionUrl.trim()
            ? parsed.subscriptionUrl.trim()
            : METACUBEX_CN_LIST_URL,
          importedSource: typeof parsed.importedSource === "string" ? parsed.importedSource : "",
          importedUpdatedAt: typeof parsed.importedUpdatedAt === "number" && Number.isFinite(parsed.importedUpdatedAt)
            ? parsed.importedUpdatedAt
            : 0,
          importedRuleCount: typeof parsed.importedRuleCount === "number" && Number.isFinite(parsed.importedRuleCount)
            ? parsed.importedRuleCount
            : 0,
          customDirectRules: typeof parsed.customDirectRules === "string" ? parsed.customDirectRules : "",
          customProxyRules: typeof parsed.customProxyRules === "string" ? parsed.customProxyRules : "",
        };
      }
    } catch {
      this.config = { ...DEFAULT_CONFIG };
    }

    this.customDirectSet = parseRuleText(this.config.customDirectRules);
    this.customProxySet = parseRuleText(this.config.customProxyRules);

    if (existsSync(this.importedFilePath)) {
      try {
        const content = readFileSync(this.importedFilePath, "utf8");
        this.importedSet = parseRuleText(content);
        this.config.importedRuleCount = this.importedSet.totalCount;
      } catch {
        this.importedSet = createEmptyRuleSet();
      }
    } else {
      this.importedSet = createEmptyRuleSet();
      this.config.importedRuleCount = 0;
    }
  }

  private persistConfig(): void {
    this.store.setUiPreference(PREF_KEY, JSON.stringify(this.config));
  }

  isEnabled(): boolean {
    return this.config.enabled;
  }

  getStatus(): DirectBypassStatus {
    return {
      ...this.config,
      importedRuleCount: this.importedSet.totalCount,
      customDirectCount: this.customDirectSet.totalCount,
      customProxyCount: this.customProxySet.totalCount,
      effectiveDirectCount: this.importedSet.totalCount + this.customDirectSet.totalCount,
      stats: {
        directHits: this.directHits,
        proxyHits: this.proxyHits,
      },
    };
  }

  updateConfig(patch: Partial<Pick<DirectBypassConfig, "enabled" | "subscriptionUrl" | "customDirectRules" | "customProxyRules">>): DirectBypassStatus {
    if (typeof patch.enabled === "boolean") {
      this.config.enabled = patch.enabled;
    }
    if (typeof patch.subscriptionUrl === "string") {
      const trimmed = patch.subscriptionUrl.trim();
      if (trimmed.length <= 2048) {
        this.config.subscriptionUrl = trimmed || METACUBEX_CN_LIST_URL;
      }
    }
    if (typeof patch.customDirectRules === "string") {
      this.config.customDirectRules = patch.customDirectRules.slice(0, 512 * 1024);
      this.customDirectSet = parseRuleText(this.config.customDirectRules);
    }
    if (typeof patch.customProxyRules === "string") {
      this.config.customProxyRules = patch.customProxyRules.slice(0, 512 * 1024);
      this.customProxySet = parseRuleText(this.config.customProxyRules);
    }
    this.persistConfig();
    return this.getStatus();
  }

  importRulesContent(content: string, sourceLabel: string): DirectBypassStatus {
    if (Buffer.byteLength(content, "utf8") > MAX_IMPORT_BYTES) {
      throw new Error("规则文件过大（上限 25 MB）");
    }
    const compiled = parseRuleText(content);
    if (compiled.totalCount === 0) {
      throw new Error("未在规则内容中识别到有效的域名规则");
    }
    mkdirSync(dirname(this.importedFilePath), { recursive: true });
    writeFileSync(this.importedFilePath, content, "utf8");
    this.importedSet = compiled;
    this.config.importedSource = sourceLabel;
    this.config.importedUpdatedAt = Date.now();
    this.config.importedRuleCount = compiled.totalCount;
    this.persistConfig();
    return this.getStatus();
  }

  async fetchSubscription(urlOverride?: string): Promise<DirectBypassStatus> {
    const rawUrl = (urlOverride ?? this.config.subscriptionUrl ?? "").trim();
    if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) {
      throw new Error("请输入有效的 http:// 或 https:// 订阅链接");
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 25_000);
    try {
      const res = await fetch(rawUrl, {
        signal: controller.signal,
        headers: { "User-Agent": "MlioNix/1.0" },
        cache: "no-store",
      });
      if (!res.ok) {
        throw new Error(`拉取失败（HTTP ${res.status}）`);
      }
      const text = await res.text();
      this.config.subscriptionUrl = rawUrl;
      return this.importRulesContent(text, rawUrl);
    } catch (error) {
      if (error instanceof Error && error.name === "AbortError") {
        throw new Error("拉取超时（25 秒），请检查网络或改用本地文件导入");
      }
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  clearImportedRules(): DirectBypassStatus {
    try {
      if (existsSync(this.importedFilePath)) rmSync(this.importedFilePath, { force: true });
    } catch {}
    this.importedSet = createEmptyRuleSet();
    this.config.importedSource = "";
    this.config.importedUpdatedAt = 0;
    this.config.importedRuleCount = 0;
    this.persistConfig();
    return this.getStatus();
  }

  /** Hot-path check invoked by every running proxy relay on each CONNECT / HTTP request. */
  shouldBypassHost(host: string): boolean {
    if (!this.config.enabled) {
      this.proxyHits++;
      return false;
    }
    const decision = this.evaluateHost(host);
    if (decision.action === "direct") {
      this.directHits++;
      return true;
    }
    this.proxyHits++;
    return false;
  }

  /** Dry-run diagnostic for the Settings UI domain tester (does not mutate hit stats). */
  evaluateHost(rawHost: string): DirectBypassTestResult {
    const host = normalizeDomain(rawHost) ?? rawHost.trim().toLowerCase();
    if (!this.config.enabled) {
      return { host, action: "proxy", reason: "disabled" };
    }
    if (!host) {
      return { host, action: "proxy", reason: "default_proxy" };
    }

    // Priority 1: Forced proxy exclusion list always wins
    const proxyHit = matchHostInRuleSet(host, this.customProxySet);
    if (proxyHit) {
      return { host, action: "proxy", reason: "custom_proxy", matchedRule: proxyHit };
    }

    // Priority 2: User custom direct list
    const customDirectHit = matchHostInRuleSet(host, this.customDirectSet);
    if (customDirectHit) {
      return { host, action: "direct", reason: "custom_direct", matchedRule: customDirectHit };
    }

    // Priority 3: Imported / subscribed large ruleset (O(L) Set lookup)
    const importedHit = matchHostInRuleSet(host, this.importedSet);
    if (importedHit) {
      return { host, action: "direct", reason: "imported_direct", matchedRule: importedHit };
    }

    return { host, action: "proxy", reason: "default_proxy" };
  }
}
